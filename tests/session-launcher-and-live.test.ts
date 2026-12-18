import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ChatListItem, GraphNode, GraphSnapshot, PluginBackendContext, PluginManifest } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import {
	launchColdCheckSession,
	launchCourseMockSession,
	launchSmartSession,
	launchTopicSession,
	type FetchLike,
	type PrepareColdCheckLaunchPayload,
	type StorageLike,
} from "../src/session-launcher.ts";
import type {
	PlannerSnapshot,
	PrepareCourseMockLaunchResult,
	PrepareSessionLaunchResult,
	PrepareSmartPracticeLaunchResult,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-planner-launch-live-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function createMemoryStorage(options: { failWrite?: boolean; corruptReadback?: boolean } = {}): StorageLike & {
	map: Map<string, string>;
} {
	const map = new Map<string, string>();
	return {
		map,
		setItem(key, value) {
			if (options.failWrite) throw new Error("QuotaExceededError");
			map.set(key, options.corruptReadback ? "corrupted" : value);
		},
		getItem(key) {
			return map.get(key) ?? null;
		},
		removeItem(key) {
			map.delete(key);
		},
	};
}

function createLiveHarness(dataDirectory: string) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const abortController = new AbortController();

	const propA: GraphNode = {
		id: "n_prop_a",
		name: "Bayes-tétel",
		statement: "Feltételes valószínűség frissítése új megfigyelés alapján.",
		aliases: [],
		createdAt: "2026-05-01T00:00:00.000Z",
		provenance: [{ chatId: "chat-teach-1", messageId: "m-1" }],
	};
	const propB: GraphNode = {
		id: "n_prop_b",
		name: "Teljes valószínűség tétele",
		statement: "Partíció szerinti valószínűség-felbontás.",
		aliases: [],
		createdAt: "2026-05-01T00:00:00.000Z",
		provenance: [{ chatId: "chat-practice-1", messageId: "m-2" }],
	};
	const syntheticArg: GraphNode = {
		id: "arg_derived_123",
		name: "Synthetic",
		statement: "Must be ignored",
		aliases: [],
		createdAt: "2026-05-01T00:00:00.000Z",
		provenance: [{ chatId: "chat-teach-1", messageId: "m-3" }],
	};

	const graph: GraphSnapshot = {
		nodes: [propA, propB, syntheticArg],
		propositions: [propA, propB],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [],
		sessions: {
			"chat-teach-1": "Bayes tanulás",
			"chat-practice-1": "Bayes gyakorlás",
		},
		fileSources: {},
		nodeSessions: {
			n_prop_a: ["chat-teach-1"],
			n_prop_b: ["chat-practice-1"],
			arg_derived_123: ["chat-teach-1"],
		},
		clusters: [],
	};

	const sessions: ChatListItem[] = [
		{
			id: "chat-teach-1",
			title: "Bayes tanulás",
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-04T10:00:00.000Z",
			kind: "teach",
			messageCount: 14,
			phase: "teach",
			pendingQuestion: true,
			pendingProblem: false,
			busy: true,
			compacting: false,
		},
		{
			id: "chat-practice-1",
			title: "Bayes gyakorlás",
			createdAt: "2026-05-02T00:00:00.000Z",
			updatedAt: "2026-05-06T15:30:00.000Z",
			kind: "practice",
			messageCount: 9,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		},
	];

	const manifest: PluginManifest = {
		apiVersion: 1,
		id: "exam-planner",
		name: "Vizsgatervező",
		version: "2.0.0",
		minAppVersion: "0.7.0",
		main: "main.js",
		backend: "backend.cjs",
		styles: "styles.css",
	};

	const ctx = {
		manifest,
		directory: dataDirectory,
		dataDirectory,
		signal: abortController.signal,
		cleanup: () => undefined,
		learning: {
			directory: dataDirectory,
			listSessions: () => sessions,
			getSession: () => null,
			graph: () => graph,
			readGraphFile: () => {
				throw new Error("unused");
			},
		},
		inference: {
			catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () => {
				throw new Error("unused");
			},
		},
		registerInstructions: () => () => undefined,
		registerTools: () => () => undefined,
		handle(name: string, handler: (input: unknown) => unknown | Promise<unknown>) {
			handlers.set(name, handler);
			return () => handlers.delete(name);
		},
		events: {
			on: () => () => undefined,
			emit: () => undefined,
		},
	} as unknown as PluginBackendContext;

	return {
		ctx,
		async call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> {
			const h = handlers.get(name);
			if (!h) throw new Error(`Missing handler: ${name}`);
			return (await h(input)) as T;
		},
	};
}

describe("EARS-03 & EARS-05: 1-kattintásos Teach/Practice indítás, rollback és élő haladás-jelek", () => {
	it("EARS-03: Teach/Practice indítás POST /api/chats -> lh.openingPrompt read-back -> link-topic-session (autoStatus) -> openSession", async () => {
		const dir = makeTempDir();
		const h = createLiveHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const c = await h.call("save-course", {
				name: "Valószínűségszámítás",
				color: "#3b82f6",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			const t = await h.call("save-topic", {
				courseId,
				title: "Bayes-tétel és feltételes valószínűség",
				status: "not_started",
				linkedNodeIds: ["n_prop_a", "arg_derived_123"],
				todayIso: "2026-06-01",
			});
			const topicId = t.state.topics[0]!.id;

			const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
			const mockFetch: FetchLike = async (url, init) => {
				const parsedBody = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
				fetchCalls.push({ url, body: parsedBody });
				return {
					ok: true,
					status: 200,
					json: async () => ({ id: "chat_practice_new_1", title: parsedBody.title }),
				};
			};

			const storage = createMemoryStorage();
			const opened: string[] = [];

			const res = await launchTopicSession(
				{
					call: (op, input) => h.call(op, input),
					openSession: (id) => opened.push(id),
					fetchFn: mockFetch,
					storage,
					todayIso: "2026-06-01",
				},
				{ topicId, kind: "practice" },
			);

			assert.equal(res.chatId, "chat_practice_new_1");
			assert.equal(fetchCalls.length, 1);
			assert.equal(fetchCalls[0]!.url, "/api/chats");
			assert.equal(fetchCalls[0]!.body.kind, "practice");
			const props = (fetchCalls[0]!.body.graphContext as { propositions: Array<{ id: string }> }).propositions;
			assert.deepEqual(
				props.map((p) => p.id),
				["n_prop_a"],
				"Kizárólag valódi graph.propositions adható át (0 arg_...)",
			);

			const stashed = storage.getItem("lh.openingPrompt.chat_practice_new_1");
			assert.ok(stashed);
			const parsedStash = JSON.parse(stashed) as { text: string; attempted: boolean };
			assert.equal(parsedStash.attempted, false);
			assert.match(parsedStash.text, /Bayes-tétel/);

			assert.deepEqual(opened, ["chat_practice_new_1"]);

			// autoStatusOnLaunch: not_started -> in_progress + linkedSessionIds + lastReviewedAt
			const after = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(after.state.topics[0]!.status, "in_progress");
			assert.equal(after.state.topics[0]!.lastReviewedAt, "2026-06-01");
			assert.ok(after.state.topics[0]!.linkedSessionIds.includes("chat_practice_new_1"));
		} finally {
			dispose?.();
		}
	});

	it("EARS-03 rollback: storage/read-back VAGY link-topic-session hiba esetén törli a stasht és NEM hív openSession-t", async () => {
		const prepared: PrepareSessionLaunchResult = {
			topicId: "t-1",
			courseId: "c-1",
			kind: "teach",
			title: "Algoritmusok: Gráfok",
			prompt: "Tanuljuk meg a gráfbejárásokat!",
			propositions: [],
		};

		const okFetch: FetchLike = async () => ({
			ok: true,
			status: 200,
			json: async () => ({ id: "chat_rollback_1", title: prepared.title }),
		});

		// 1. eset: read-back sikertelen -> link-topic-session NEM hívódik, openSession NEM hívódik, stash törölve
		const badStorage = createMemoryStorage({ corruptReadback: true });
		let linkCalled = false;
		const opened1: string[] = [];
		await assert.rejects(
			() =>
				launchTopicSession(
					{
						call: async <T,>(op: string) => {
							if (op === "prepare-session-launch") return prepared as unknown as T;
							if (op === "link-topic-session") linkCalled = true;
							return {} as T;
						},
						openSession: (id) => opened1.push(id),
						fetchFn: okFetch,
						storage: badStorage,
					},
					{ topicId: "t-1", kind: "teach" },
				),
			/sessionStorage|tárol|megnyit/i,
		);
		assert.equal(linkCalled, false);
		assert.deepEqual(opened1, []);
		assert.equal(badStorage.getItem("lh.openingPrompt.chat_rollback_1"), null);

		// 2. eset: link-topic-session eldob -> rollback törli a stasht és NEM hív openSession-t
		const goodStorage = createMemoryStorage();
		const opened2: string[] = [];
		await assert.rejects(
			() =>
				launchTopicSession(
					{
						call: async <T,>(op: string) => {
							if (op === "prepare-session-launch") return prepared as unknown as T;
							if (op === "link-topic-session") throw new Error("Backend link hiba");
							return {} as T;
						},
						openSession: (id) => opened2.push(id),
						fetchFn: okFetch,
						storage: goodStorage,
					},
					{ topicId: "t-1", kind: "teach" },
				),
			/Backend link hiba/i,
		);
		assert.deepEqual(opened2, []);
		assert.equal(goodStorage.getItem("lh.openingPrompt.chat_rollback_1"), null);
	});

	it("EARS-05: TopicLiveSignals és CourseLiveSummary pontos messageCount, busy, teach/practice és propositions-only lefedettséget ad", async () => {
		const dir = makeTempDir();
		const h = createLiveHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const c = await h.call("save-course", {
				name: "Valószínűségszámítás",
				color: "#22c55e",
				examDate: "2026-06-20",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;

			const t1 = await h.call("save-topic", {
				courseId,
				title: "Tétel 1 (csak tanulás, busy + pendingQuestion)",
				status: "in_progress",
				linkedSessionIds: ["chat-teach-1"],
				linkedNodeIds: ["n_prop_a", "arg_derived_123"],
				todayIso: "2026-06-01",
			});
			const t1Id = t1.state.topics[0]!.id;

			const t2 = await h.call("save-topic", {
				courseId,
				title: "Tétel 2 (tanulás + gyakorlás)",
				status: "in_progress",
				linkedSessionIds: ["chat-teach-1", "chat-practice-1"],
				todayIso: "2026-06-01",
			});
			const t2Id = t2.state.topics[1]!.id;

			const snap = await h.call("get-state", { todayIso: "2026-06-01" });
			const live1 = snap.enrichmentsByTopic[t1Id]!.live;
			assert.equal(live1.linkedSessionCount, 1);
			assert.equal(live1.teachSessionCount, 1);
			assert.equal(live1.practiceSessionCount, 0);
			assert.equal(live1.totalMessages, 14);
			assert.equal(live1.activeBusy, true);
			assert.equal(live1.hasPendingWork, true);
			assert.equal(live1.directPropositionCount, 1);
			assert.equal(live1.derivedPropositionCount, 1);
			assert.equal(live1.totalUniquePropositionCount, 1); // n_prop_a mindkettőben szerepel, arg_derived_123 kizárva!
			assert.equal(live1.needsPracticeHint, true);

			const live2 = snap.enrichmentsByTopic[t2Id]!.live;
			assert.equal(live2.teachSessionCount, 1);
			assert.equal(live2.practiceSessionCount, 1);
			assert.equal(live2.totalMessages, 23);
			assert.equal(live2.totalUniquePropositionCount, 2); // n_prop_a + n_prop_b
			assert.equal(live2.needsPracticeHint, false);
			assert.equal(live2.lastActivityAt, "2026-05-06T15:30:00.000Z");

			const courseLive = snap.liveSummaryByCourse[courseId]!;
			assert.equal(courseLive.studiedTopicsCount, 2);
			assert.equal(courseLive.practicedTopicsCount, 1);
			assert.equal(courseLive.linkedSessionCount, 2);
			assert.equal(courseLive.uniquePropositionCount, 2);
			assert.equal(courseLive.activeBusyCount, 1);
			assert.equal(courseLive.lastActivityAt, "2026-05-06T15:30:00.000Z");
		} finally {
			dispose?.();
		}
	});

	it("v4.10.4: Sprint Teach sends skipProbing: true to POST /api/chats; Normal Teach, Practice, and Course Mock NEVER send skipProbing", async () => {
		const dir = makeTempDir();
		const h = createLiveHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const cSprint = await h.call("save-course", {
				name: "Termodinamika",
				color: "#ef4444",
				examDate: "2026-06-20",
				learningPace: "sprint",
				todayIso: "2026-06-01",
			});
			const sprintCourseId = cSprint.state.courses[0]!.id;
			const tSprintSnap = await h.call("save-topic", {
				courseId: sprintCourseId,
				title: "Carnot-körfolyamat",
				status: "not_started",
				todayIso: "2026-06-01",
			});
			const sprintTopicId = tSprintSnap.state.topics[0]!.id;

			const cNormal = await h.call("save-course", {
				name: "Lineáris algebra",
				color: "#3b82f6",
				examDate: "2026-06-25",
				learningPace: "normal",
				todayIso: "2026-06-01",
			});
			const normalCourseId = cNormal.state.courses.find((c) => c.name === "Lineáris algebra")!.id;
			const tNormalSnap = await h.call("save-topic", {
				courseId: normalCourseId,
				title: "Sajátérték-probléma",
				status: "not_started",
				todayIso: "2026-06-01",
			});
			const normalTopicId = tNormalSnap.state.topics.find((t) => t.courseId === normalCourseId)!.id;

			// 1. Direct prepare-session-launch checks
			const prepSprintTeach = await h.call<PrepareSessionLaunchResult>("prepare-session-launch", {
				topicId: sprintTopicId,
				kind: "teach",
				todayIso: "2026-06-01",
			});
			assert.equal(prepSprintTeach.skipProbing, true);

			const prepSprintPractice = await h.call<PrepareSessionLaunchResult>("prepare-session-launch", {
				topicId: sprintTopicId,
				kind: "practice",
				todayIso: "2026-06-01",
			});
			assert.equal(prepSprintPractice.skipProbing, undefined);

			const prepNormalTeach = await h.call<PrepareSessionLaunchResult>("prepare-session-launch", {
				topicId: normalTopicId,
				kind: "teach",
				todayIso: "2026-06-01",
			});
			assert.equal(prepNormalTeach.skipProbing, undefined);

			// 2. End-to-end POST /api/chats body verification across launchTopicSession, launchSmartSession, launchCourseMockSession
			let seq = 0;
			const bodies: Array<{ label: string; body: Record<string, unknown> }> = [];
			let currentLabel = "";
			const mockFetch: FetchLike = async (_url, init) => {
				const parsedBody = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
				bodies.push({ label: currentLabel, body: parsedBody });
				seq += 1;
				return {
					ok: true,
					status: 200,
					json: async () => ({ id: `chat_v4104_${seq}`, title: parsedBody.title }),
				};
			};
			const storage = createMemoryStorage();
			const deps = {
				call: <T = unknown>(op: string, input?: unknown) => h.call<T>(op, input),
				openSession: () => undefined,
				fetchFn: mockFetch,
				storage,
				todayIso: "2026-06-01",
			};

			currentLabel = "topic-sprint-teach";
			await launchTopicSession(deps, { topicId: sprintTopicId, kind: "teach" });
			currentLabel = "topic-sprint-practice";
			await launchTopicSession(deps, { topicId: sprintTopicId, kind: "practice" });
			currentLabel = "topic-normal-teach";
			await launchTopicSession(deps, { topicId: normalTopicId, kind: "teach" });

			currentLabel = "smart-sprint-teach";
			await launchSmartSession(deps, { target: { kind: "topic", topicId: sprintTopicId }, sessionKind: "teach" });
			currentLabel = "smart-sprint-practice";
			await launchSmartSession(deps, { target: { kind: "topic", topicId: sprintTopicId }, sessionKind: "practice" });
			currentLabel = "smart-normal-teach";
			await launchSmartSession(deps, { target: { kind: "topic", topicId: normalTopicId }, sessionKind: "teach" });

			currentLabel = "course-mock-sprint";
			await launchCourseMockSession(deps, {
				courseId: sprintCourseId,
				topicIds: [sprintTopicId],
				mode: "learner",
				questionCount: 5,
				mistakeWindow: "off",
			});

			const byLabel = new Map(bodies.map((b) => [b.label, b.body]));
			assert.equal(byLabel.get("topic-sprint-teach")!.skipProbing, true, "Sprint Teach topic launch must send skipProbing: true");
			assert.equal(byLabel.get("topic-sprint-teach")!.kind, undefined);
			assert.equal("skipProbing" in byLabel.get("topic-sprint-practice")!, false, "Sprint Practice must NOT send skipProbing");
			assert.equal(byLabel.get("topic-sprint-practice")!.kind, "practice");
			assert.equal("skipProbing" in byLabel.get("topic-normal-teach")!, false, "Normal Teach must NOT send skipProbing");

			assert.equal(byLabel.get("smart-sprint-teach")!.skipProbing, true, "Sprint Smart Teach must send skipProbing: true");
			assert.equal("skipProbing" in byLabel.get("smart-sprint-practice")!, false, "Sprint Smart Practice must NOT send skipProbing");
			assert.equal(byLabel.get("smart-sprint-practice")!.kind, "practice");
			assert.equal("skipProbing" in byLabel.get("smart-normal-teach")!, false, "Normal Smart Teach must NOT send skipProbing");

			assert.equal("skipProbing" in byLabel.get("course-mock-sprint")!, false, "Course Mock must NEVER send skipProbing");
			assert.equal(byLabel.get("course-mock-sprint")!.kind, "practice");
		} finally {
			dispose?.();
		}
	});

	it("PR-C1a connect: end-to-end backend prepare-* -> session-launcher sends folderName across all 4 launchers + linked/standalone path-node", async () => {
		const dir = makeTempDir();
		// Seed 2 Learning Paths in the harness learning directory: one linked to a course, one standalone.
		const lpDir = path.join(dir, "plugins", "learning-path", "data", "paths");
		fs.mkdirSync(lpDir, { recursive: true });
		fs.writeFileSync(
			path.join(lpDir, "linked.json"),
			JSON.stringify({
				schemaVersion: 1,
				revision: 1,
				path: {
					id: "lp-linked",
					title: "Belső LP cím",
					goal: "Kapcsolt tanulási út",
					modules: [
						{
							id: "m-linked",
							title: "Modul 1",
							nodes: [{ id: "n-linked", type: "concept", title: "Kötött csomópont", goal: "Cél", progression: "in_progress", childSessions: [], errors: [] }],
						},
					],
				},
			}),
			"utf8",
		);
		fs.writeFileSync(
			path.join(lpDir, "standalone.json"),
			JSON.stringify({
				schemaVersion: 1,
				revision: 1,
				path: {
					id: "lp-standalone",
					title: "Önálló Algoritmusok LP",
					goal: "Önálló út",
					modules: [
						{
							id: "m-solo",
							title: "Modul 1",
							nodes: [{ id: "n-solo", type: "concept", title: "Gráfbejárások", goal: "Cél", progression: "in_progress", childSessions: [], errors: [] }],
						},
					],
				},
			}),
			"utf8",
		);

		const h = createLiveHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const c = await h.call("save-course", {
				name: "Analízis I.",
				color: "#10b981",
				examDate: "2026-06-25",
				linkedPathId: "lp-linked",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			const t = await h.call("save-topic", {
				courseId,
				title: "Taylor-sorok",
				status: "in_progress",
				todayIso: "2026-06-01",
			});
			const topicId = t.state.topics[0]!.id;

			let seq = 0;
			let currentLabel = "";
			const chatBodies = new Map<string, Record<string, unknown>>();
			const mockFetch: FetchLike = async (url, init) => {
				if (url === "/api/chats") {
					const parsed = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
					chatBodies.set(currentLabel, parsed);
					seq += 1;
					return { ok: true, status: 200, json: async () => ({ id: `chat_c1a_${seq}`, title: parsed.title }) };
				}
				return { ok: true, status: 200, json: async () => ({ ok: true }) };
			};

			const deps = {
				call: <T = unknown>(op: string, input?: unknown) => h.call<T>(op, input),
				openSession: () => undefined,
				fetchFn: mockFetch,
				storage: createMemoryStorage(),
				todayIso: "2026-06-01",
			};

			currentLabel = "topic-teach";
			await launchTopicSession(deps, { topicId, kind: "teach" });
			currentLabel = "topic-practice";
			await launchTopicSession(deps, { topicId, kind: "practice" });
			currentLabel = "smart-topic-teach";
			await launchSmartSession(deps, { target: { kind: "topic", topicId }, sessionKind: "teach" });
			currentLabel = "smart-topic-practice";
			await launchSmartSession(deps, { target: { kind: "topic", topicId }, sessionKind: "practice" });
			currentLabel = "smart-lp-linked-teach";
			await launchSmartSession(deps, { target: { kind: "path-node", pathId: "lp-linked", nodeId: "n-linked" }, sessionKind: "teach" });
			currentLabel = "smart-lp-standalone-practice";
			await launchSmartSession(deps, { target: { kind: "path-node", pathId: "lp-standalone", nodeId: "n-solo" }, sessionKind: "practice" });
			currentLabel = "course-mock";
			await launchCourseMockSession(deps, { courseId, topicIds: [topicId], mode: "learner", questionCount: 5, mistakeWindow: "off" });
			currentLabel = "cold-check";
			await launchColdCheckSession(deps, { topicId });

			assert.equal(chatBodies.get("topic-teach")!.folderName, "Analízis I.");
			assert.equal(chatBodies.get("topic-practice")!.folderName, "Analízis I.");
			assert.equal(chatBodies.get("smart-topic-teach")!.folderName, "Analízis I.");
			assert.equal(chatBodies.get("smart-topic-practice")!.folderName, "Analízis I.");
			assert.equal(chatBodies.get("smart-lp-linked-teach")!.folderName, "Analízis I.");
			assert.equal(chatBodies.get("smart-lp-standalone-practice")!.folderName, "Önálló Algoritmusok LP");
			assert.equal(chatBodies.get("course-mock")!.folderName, "Analízis I.");
			assert.equal(chatBodies.get("cold-check")!.folderName, "Analízis I.");
		} finally {
			dispose?.();
		}
	});

	it("PR-C1a connect: trims folderName on all 4 launchers and omits folderName when courseName is empty, whitespace-only, or undefined", async () => {
		const cases: Array<{ label: string; courseName: string | undefined; expected: string | undefined }> = [
			{ label: "trimmed", courseName: "  Klasszikus mechanika II. \t ", expected: "Klasszikus mechanika II." },
			{ label: "empty", courseName: "", expected: undefined },
			{ label: "whitespace", courseName: "   \t\n  ", expected: undefined },
			{ label: "missing", courseName: undefined, expected: undefined },
		];

		for (const tc of cases) {
			const captured: Array<{ launcher: string; body: Record<string, unknown> }> = [];
			let seq = 0;
			let activeLauncher = "";
			const mockFetch: FetchLike = async (url, init) => {
				if (url === "/api/chats") {
					const parsed = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
					captured.push({ launcher: activeLauncher, body: parsed });
					seq += 1;
					return { ok: true, status: 200, json: async () => ({ id: `chat_edge_${tc.label}_${seq}`, title: parsed.title }) };
				}
				return { ok: true, status: 200, json: async () => ({ ok: true }) };
			};

			const deps = {
				call: async <T = unknown>(op: string): Promise<T> => {
					if (op === "prepare-session-launch") {
						const res: PrepareSessionLaunchResult = {
							topicId: "t-1",
							courseId: "c-1",
							...(tc.courseName !== undefined ? { courseName: tc.courseName } : {}),
							kind: "teach",
							title: "Tétel",
							prompt: "Prompt",
							propositions: [],
						};
						return res as unknown as T;
					}
					if (op === "prepare-smart-practice-launch") {
						const res: PrepareSmartPracticeLaunchResult = {
							target: { kind: "topic", topicId: "t-1" },
							...(tc.courseName !== undefined ? { courseName: tc.courseName } : {}),
							sessionKind: "practice",
							title: "Tétel",
							prompt: "Prompt",
							propositions: [],
						};
						return res as unknown as T;
					}
					if (op === "prepare-course-mock-launch") {
						const res: PrepareCourseMockLaunchResult = {
							courseId: "c-1",
							courseName: tc.courseName ?? "",
							sessionKind: "practice",
							mode: "learner",
							questionCount: 5,
							mistakeWindow: "off",
							title: "Főpróba",
							prompt: "Prompt",
							propositions: [],
							selectedTopicIds: ["t-1"],
							includedMistakeCount: 0,
							includedQuestionSampleCount: 0,
						};
						return res as unknown as T;
					}
					if (op === "prepare-cold-check-launch") {
						const res: PrepareColdCheckLaunchPayload = {
							topicId: "t-1",
							courseId: "c-1",
							...(tc.courseName !== undefined ? { courseName: tc.courseName } : {}),
							title: "Hideg próba",
							prompt: "Prompt",
							propositions: [],
						};
						return res as unknown as T;
					}
					return {} as T;
				},
				openSession: () => undefined,
				fetchFn: mockFetch,
				storage: createMemoryStorage(),
			};

			activeLauncher = "launchTopicSession";
			await launchTopicSession(deps, { topicId: "t-1", kind: "teach" });
			activeLauncher = "launchSmartSession";
			await launchSmartSession(deps, { target: { kind: "topic", topicId: "t-1" }, sessionKind: "practice" });
			activeLauncher = "launchCourseMockSession";
			await launchCourseMockSession(deps, { courseId: "c-1" });
			activeLauncher = "launchColdCheckSession";
			await launchColdCheckSession(deps, { topicId: "t-1" });

			assert.equal(captured.length, 4);
			for (const entry of captured) {
				if (tc.expected === undefined) {
					assert.equal(
						"folderName" in entry.body,
						false,
						`${entry.launcher} (${tc.label}) must omit folderName to avoid HTTP 400`,
					);
				} else {
					assert.equal(
						entry.body.folderName,
						tc.expected,
						`${entry.launcher} (${tc.label}) must send trimmed folderName`,
					);
				}
			}
		}
	});
});
