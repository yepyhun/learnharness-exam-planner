import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ChatListItem, ChatRecord, GraphNode, GraphSnapshot, PluginBackendContext, PluginManifest, PluginTools } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { ExternalSyncReader } from "../src/external-sync.ts";
import { calculateCourseMetrics } from "../src/planner.ts";
import { PracticeDigestCache, type PracticeProblemDigest } from "../src/practice-extractor.ts";
import { launchSmartSession, type FetchLike, type StorageLike } from "../src/session-launcher.ts";
import {
	buildSmartDashboard,
	isEngagedTeachSession,
	isNewMaterialCandidateTopic,
	resolveFreshAppliedProposalReason,
} from "../src/smart-practice.ts";
import type {
	Course,
	CourseMockMetadataResult,
	ExamPlannerState,
	PlannerSnapshot,
	PrepareSmartPracticeLaunchResult,
	Topic,
	TopicProgressProposal,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-planner-smart-prac-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function createMemoryStorage(): StorageLike & { map: Map<string, string> } {
	const map = new Map<string, string>();
	return {
		map,
		setItem(key, value) {
			map.set(key, value);
		},
		getItem(key) {
			return map.get(key) ?? null;
		},
		removeItem(key) {
			map.delete(key);
		},
	};
}

function writeJson(filePath: string, data: unknown): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
}

function createSmartHarness(opts: {
	dataDirectory: string;
	learningDirectory: string;
	sessions?: ChatListItem[];
	records?: Map<string, ChatRecord>;
	graph?: GraphSnapshot;
}) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const toolFactories: PluginTools[] = [];
	const abortController = new AbortController();

	const prop: GraphNode = {
		id: "n_prop_1",
		name: "Dijkstra relaxáció",
		statement: "Nemnegatív élű gráfban az élek relaxációja a legrövidebb utat adja.",
		aliases: [],
		createdAt: "2026-05-01T00:00:00.000Z",
		provenance: [{ chatId: "chat-lp-teach-1", messageId: "m-1" }],
	};
	const syntheticArg: GraphNode = {
		id: "arg_impl_88",
		name: "Synthetic",
		statement: "NEVER EXPOSE",
		aliases: [],
		createdAt: "2026-05-01T00:00:00.000Z",
		provenance: [{ chatId: "chat-lp-teach-1", messageId: "m-2" }],
	};

	const graph: GraphSnapshot = opts.graph ?? {
		nodes: [prop, syntheticArg],
		propositions: [prop],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [],
		sessions: { "chat-lp-teach-1": "Dijkstra tanulás" },
		fileSources: {},
		nodeSessions: { n_prop_1: ["chat-lp-teach-1"], arg_impl_88: ["chat-lp-teach-1"] },
		clusters: [],
	};

	const sessions = opts.sessions ?? [
		{
			id: "chat-lp-teach-1",
			title: "Dijkstra tanulás",
			createdAt: "2026-05-30T10:00:00.000Z",
			updatedAt: "2026-05-30T12:00:00.000Z",
			kind: "teach",
			messageCount: 12,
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
		version: "3.0.0",
		minAppVersion: "0.7.0",
		main: "main.js",
		backend: "backend.cjs",
		styles: "styles.css",
	};

	const ctx = {
		manifest,
		directory: opts.dataDirectory,
		dataDirectory: opts.dataDirectory,
		signal: abortController.signal,
		cleanup: () => undefined,
		learning: {
			directory: opts.learningDirectory,
			listSessions: () => sessions,
			getSession: (id: string) => opts.records?.get(id) ?? null,
			graph: () => graph,
			readGraphFile: () => {
				throw new Error("unused");
			},
		},
		inference: {
			catalog: async () => ({
				models: [],
				defaults: null,
				rolePins: {},
				slots: { strong: null, cheap: null, vision: null },
				providers: [],
			}),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () => {
				throw new Error("unused");
			},
		},
		registerInstructions: () => () => undefined,
		registerTools: (tools: PluginTools) => {
			toolFactories.push(tools);
			return () => undefined;
		},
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
		toolFactories,
		async call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> {
			const h = handlers.get(name);
			if (!h) throw new Error(`Missing handler: ${name}`);
			return (await h(input)) as T;
		},
	};
}

describe("EARS-04 & EARS-05: 1-témás Practice indítás, kétirányú sessions.link (best-effort), Path overlay & 1-soros összegző", () => {
	it("EARS-04: Learning Path csomópont Practice indítás POST /api/chats + link-path-node-session + best-effort POST /api/plugins/learning-path/call (sessions.link)", async () => {
		const dataDir = makeTempDir();
		const learningDir = makeTempDir();

		writeJson(path.join(learningDir, "plugins", "learning-path", "data", "paths", "alg.json"), {
			schemaVersion: 1,
			revision: 2,
			path: {
				id: "lp-alg",
				title: "Algoritmusok",
				goal: "Gráfok",
				modules: [
					{
						id: "m1",
						title: "Legrövidebb utak",
						nodes: [
							{
								id: "n-dijkstra",
								type: "concept",
								title: "Dijkstra algoritmus",
								goal: "Relaxációs invariáns",
								progression: "in_progress",
								childSessions: [{ chatId: "chat-lp-teach-1", kind: "teaching" }],
								errors: [{ id: "err-1", concept: "Negatív él", cause: "Misconception", resolved: false }],
							},
						],
					},
				],
			},
		});

		writeJson(path.join(learningDir, "plugins", "mistracker", "data", "mistracker.json"), {
			entries: [
				{
					id: "mt-1",
					status: "saved",
					chatId: "chat-lp-teach-1",
					subject: "Algoritmusok",
					concept: "Dijkstra algoritmus",
					cause: "Mix-up",
					whyHappened: "Bellman-Forddal kevertem",
					howToAvoid: "Ellenőrizd a negatív éleket",
					createdAt: "2026-05-31T10:00:00.000Z",
				},
			],
		});

		const h = createSmartHarness({ dataDirectory: dataDir, learningDirectory: learningDir });
		const dispose = activate(h.ctx);
		try {
			// Path-ra közvetlen vizsgadátum + puffernap beállítása (0 tárgy-duplikálás!)
			const snap = await h.call("set-path-config", {
				pathId: "lp-alg",
				examDate: "2026-06-19",
				bufferDays: 3,
				dailyTarget: 3,
				hidden: false,
				todayIso: "2026-06-01",
			});

			assert.equal(snap.smartDashboard.syncedPaths.length, 1);
			assert.equal(snap.smartDashboard.syncedPaths[0]!.daysUntilExam, 18);
			assert.equal(snap.smartDashboard.heroPracticeRows.length, 1);
			assert.equal(snap.smartDashboard.heroPracticeRows[0]!.title, "Dijkstra algoritmus");
			assert.equal(snap.smartDashboard.heroPracticeRows[0]!.badge, "due_today");
			assert.match(snap.smartDashboard.summary.text, /18 nap a vizsgáig \(Algoritmusok\) · 1 gyakorlás mára · 0\/1 biztos/);

			// 1. eset: learning-path RPC sikeres -> kind: "practice"
			const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
			const mockFetchOk: FetchLike = async (url, init) => {
				const parsed = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
				calls.push({ url, body: parsed });
				if (url === "/api/chats") {
					return { ok: true, status: 200, json: async () => ({ id: "chat_lp_prac_1", title: parsed.title }) };
				}
				return { ok: true, status: 200, json: async () => ({ ok: true }) };
			};

			const storage = createMemoryStorage();
			const opened: string[] = [];
			const res1 = await launchSmartSession(
				{
					call: (op, input) => h.call(op, input),
					openSession: (id) => opened.push(id),
					fetchFn: mockFetchOk,
					storage,
					todayIso: "2026-06-01",
				},
				{
					target: { kind: "path-node", pathId: "lp-alg", nodeId: "n-dijkstra" },
					sessionKind: "practice",
				},
			);

			assert.equal(res1.chatId, "chat_lp_prac_1");
			assert.equal(res1.learningPathLinked, true);
			assert.deepEqual(opened, ["chat_lp_prac_1"]);
			assert.equal(calls.length, 2);
			assert.equal(calls[0]!.url, "/api/chats");
			assert.equal(calls[0]!.body.kind, "practice");
			const props = (calls[0]!.body.graphContext as { propositions: Array<{ id: string }> }).propositions;
			assert.deepEqual(props.map((p) => p.id), ["n_prop_1"], "Csak graph.propositions, 0 arg_...");

			assert.equal(calls[1]!.url, "/api/plugins/learning-path/call");
			assert.deepEqual(calls[1]!.body, {
				operation: "sessions.link",
				input: {
					pathId: "lp-alg",
					nodeId: "n-dijkstra",
					chatId: "chat_lp_prac_1",
					kind: "practice",
				},
			});

			// B3: Tiszta, doktrína-harmonikus nyitó prompt (0 saját módszertani utasítás, aktív hiba + progression átadva)
			const stashed = JSON.parse(storage.getItem("lh.openingPrompt.chat_lp_prac_1")!) as { text: string };
			assert.match(stashed.text, /Dijkstra algoritmus/);
			assert.match(stashed.text, /Mix-up/i);
			assert.match(stashed.text, /in_progress/);
			assert.doesNotMatch(stashed.text, /Gyakorlási instrukciók/i);
			assert.doesNotMatch(stashed.text, /soha ne áruld el/i);

			// 2. eset: learning-path kikapcsolt (HTTP 404) és Teach indítás -> kind: "teaching", 0 hiba, chat megnyílik, externalSessionLinks mentve!
			const callsFail: Array<{ url: string; body: Record<string, unknown> }> = [];
			const mockFetchLp404: FetchLike = async (url, init) => {
				const parsed = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
				callsFail.push({ url, body: parsed });
				if (url === "/api/chats") {
					return { ok: true, status: 200, json: async () => ({ id: "chat_lp_teach_2", title: parsed.title }) };
				}
				return { ok: false, status: 404, json: async () => ({ error: "Plugin disabled" }) };
			};

			const res2 = await launchSmartSession(
				{
					call: (op, input) => h.call(op, input),
					openSession: (id) => opened.push(id),
					fetchFn: mockFetchLp404,
					storage,
					todayIso: "2026-06-01",
				},
				{
					target: { kind: "path-node", pathId: "lp-alg", nodeId: "n-dijkstra" },
					sessionKind: "teach",
				},
			);

			assert.equal(res2.chatId, "chat_lp_teach_2");
			assert.equal(res2.learningPathLinked, false);
			assert.deepEqual(opened, ["chat_lp_prac_1", "chat_lp_teach_2"]);
			assert.equal((callsFail[1]!.body.input as { kind: string }).kind, "teaching", "Teach -> kind:'teaching'!");

			const afterLinks = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.deepEqual(afterLinks.state.externalSessionLinks?.["lp:lp-alg:n-dijkstra"], [
				"chat_lp_prac_1",
				"chat_lp_teach_2",
			]);
		} finally {
			dispose?.();
		}
	});

	it("EARS-05: backup export/import megőrzi pathConfigs, externalSessionLinks és practiceSettings mezőket v1/v2-kompatibilisen", async () => {
		const dataDir = makeTempDir();
		const learningDir = makeTempDir();
		const h = createSmartHarness({ dataDirectory: dataDir, learningDirectory: learningDir });
		const dispose = activate(h.ctx);
		try {
			await h.call("set-path-config", {
				pathId: "lp-1",
				examDate: "2026-06-25",
				bufferDays: 4,
				dailyTarget: 2,
				hidden: false,
				todayIso: "2026-06-01",
			});
			await h.call("link-path-node-session", {
				pathId: "lp-1",
				nodeId: "n-1",
				chatId: "chat_abc_1",
				todayIso: "2026-06-01",
			});
			await h.call("save-practice-settings", {
				dailyPracticeCap: 2,
				targetRetention: 0.92,
				dayStartHour: 5,
				todayIso: "2026-06-01",
			});

			const exported = await h.call<{ json: string }>("export-backup", {});
			const reimported = await h.call<PlannerSnapshot>("import-backup", {
				mode: "replace",
				rawJson: exported.json,
				todayIso: "2026-06-01",
			});

			assert.equal(reimported.state.pathConfigs?.["lp-1"]?.examDate, "2026-06-25");
			assert.equal(reimported.state.pathConfigs?.["lp-1"]?.bufferDays, 4);
			assert.deepEqual(reimported.state.externalSessionLinks?.["lp:lp-1:n-1"], ["chat_abc_1"]);
			assert.deepEqual(reimported.practiceSettings, {
				dailyPracticeCap: 2,
				dailyColdCheckCap: 4,
				targetRetention: 0.92,
				dayStartHour: 5,
			});
		} finally {
			dispose?.();
		}
	});

	it("review-polish: >5 nem kötött Mistracker hibánál unboundMistakeTotal a teljes darabszámot adja, unboundMistakes max 5 marad", async () => {
		const dataDir = makeTempDir();
		const learningDir = makeTempDir();
		const entries: Record<string, unknown> = {};
		for (let i = 1; i <= 7; i += 1) {
			entries[`u-${i}`] = {
				id: `u-${i}`,
				status: "saved",
				chatId: null,
				subject: "Külső tárgy",
				concept: `Nem kötött fogalom ${i}`,
				cause: "Forgot",
				createdAt: "2026-06-01T10:00:00.000Z",
			};
		}
		writeJson(path.join(learningDir, "plugins", "mistracker", "data", "mistracker.json"), {
			version: 2,
			revision: 1,
			entries,
		});

		const h = createSmartHarness({ dataDirectory: dataDir, learningDirectory: learningDir });
		const dispose = activate(h.ctx);
		try {
			const snap = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(snap.smartDashboard.unboundMistakes.length, 5);
			assert.equal(snap.smartDashboard.unboundMistakeTotal, 7);
		} finally {
			dispose?.();
		}
	});

	it("B3 & B4 regresszió: Teach/Practice prompt tartalmazza sourceAnchor+progression-t (0 1-2-3 sablon), procedural_slip pedig medium (+0.15, isSevere:false)", async () => {
		const dataDir = makeTempDir();
		const learningDir = makeTempDir();
		writeJson(path.join(learningDir, "plugins", "learning-path", "data", "paths", "calc.json"), {
			schemaVersion: 1,
			revision: 1,
			path: {
				id: "lp-calc",
				title: "Analízis",
				goal: "Integrálszámítás",
				modules: [
					{
						id: "m1",
						title: "Határozott integrál",
						nodes: [
							{
								id: "n-int",
								type: "concept",
								title: "Parciális integrálás",
								goal: "Szorzatfüggvény integrálása",
								sourceAnchor: { chapter: "3. fejezet", pages: "52-58" },
								progression: "in_progress",
								childSessions: [{ chatId: "chat-lp-teach-1", kind: "teaching" }],
								errors: [
									{
										id: "err-slip",
										category: "procedural_slip",
										summary: "Előjelhiba a részintegrálásnál",
										resolved: false,
									},
								],
							},
						],
					},
				],
			},
		});

		const h = createSmartHarness({ dataDirectory: dataDir, learningDirectory: learningDir });
		const dispose = activate(h.ctx);
		try {
			const snap = await h.call("get-state", { todayIso: "2026-06-01" });
			const proj = snap.smartDashboard.projectionsByKey["lp:lp-calc:n-int"]!;
			assert.equal(proj.hasSevereMistake, false, "procedural_slip NEM severe!");
			assert.equal(proj.mistakeBoost, 0.15, "procedural_slip +0.15 medium boost!");

			const teachPrep = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
				target: { kind: "path-node", pathId: "lp-calc", nodeId: "n-int" },
				sessionKind: "teach",
				todayIso: "2026-06-01",
			});
			assert.match(teachPrep.prompt, /3\. fejezet · 52-58/);
			assert.match(teachPrep.prompt, /in_progress/);
			assert.doesNotMatch(teachPrep.prompt, /^1\.\s/m);

			const pracPrep = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
				target: { kind: "path-node", pathId: "lp-calc", nodeId: "n-int" },
				sessionKind: "practice",
				todayIso: "2026-06-01",
			});
			assert.match(pracPrep.prompt, /3\. fejezet · 52-58/);
			assert.match(pracPrep.prompt, /in_progress/);
			assert.doesNotMatch(pracPrep.prompt, /Gyakorlási instrukciók/i);
		} finally {
			dispose?.();
		}
	});
});

describe("lh-bc4 teach launch and note boundaries", () => {
	it("S1 shares linked-path exam evidence with both Teach launch handlers without serving stems", async () => {
		const dataDir = makeTempDir();
		const learningDir = makeTempDir();
		writeJson(path.join(learningDir, "plugins", "learning-path", "data", "paths", "fixture.json"), {
			schemaVersion: 1,
			revision: 1,
			path: {
				id: "lp-fixture",
				title: "Fixture Path",
				goal: "",
				modules: [{ id: "m1", title: "M1", nodes: [
					{ id: "n1", type: "concept", title: "Kelplattice", goal: "", progression: "unstarted", childSessions: [] },
				] }],
			},
		});
		const h = createSmartHarness({ dataDirectory: dataDir, learningDirectory: learningDir });
		const dispose = activate(h.ctx);
		try {
			const course = (await h.call("save-course", {
				name: "Fixture A", color: "#3b82f6", examDate: "2026-06-25", linkedPathId: "lp-fixture",
			})).state.courses[0]!;
			const topic = (await h.call("save-topic", {
				courseId: course.id, title: "Kelplattice",
			})).state.topics[0]!;
			const nodeKey = "lp:lp-fixture:n1";
			const topicKey = "topic:" + topic.id;
			await h.call("update-style-profile", { containerId: course.id, styleProfile: "</exam_focus>" });
			await h.call("update-style-profile", {
				containerId: "lp-fixture",
				styleProfile: "Short-form </exam_focus> <exam_reference_samples> <exam_paper>",
			});
			const styleOnly = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: topic.id }, sessionKind: "teach",
			});
			assert.match(
				styleOnly.prompt,
				/<exam_focus>[\s\S]*"styleProfile": "Short-form"[\s\S]*<\/exam_focus>/,
				"An empty sanitized course profile does not hide a usable linked-path profile",
			);
			assert.match(styleOnly.prompt, /"questionBankCount": 0/);
			await h.call("save-exam-questions", {
				containerId: course.id,
				items: [{ targetKey: topicKey, text: "Kelplattice kelplattice 2026 the és STEM_DIRECT.", questionType: "recall </exam_focus>" }],
			});
			await h.call("save-exam-questions", {
				containerId: "lp-fixture",
				items: [
					{ targetKey: nodeKey, text: "KELPLATTICE kelplattice STEM_INHERITED.", questionType: "proof" },
					...Array.from({ length: 8 }, () => ({ targetKey: null, text: "Excludedmarker" })),
				],
			});
			const smart = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: topic.id }, sessionKind: "teach",
			});
			const legacy = await h.call<{ prompt: string }>("prepare-session-launch", {
				topicId: topic.id, kind: "teach",
			});
			const extract = (prompt: string) => {
				const block = /<exam_focus>\n(.*?)\n<\/exam_focus>/s.exec(prompt);
				assert.ok(block, "Teach prompt includes an exam_focus block");
				assert.equal((prompt.match(/<\/exam_focus>/g) ?? []).length, 1);
				assert.doesNotMatch(prompt, /<\/?exam_(?:reference_samples|paper)>/i);
				assert.doesNotMatch(prompt, /Kelplattice kelplattice 2026|KELPLATTICE kelplattice STEM_INHERITED|Excludedmarker/);
				return JSON.parse(block[1]!);
			};
			const focus = extract(smart.prompt);
			assert.deepEqual(extract(legacy.prompt), focus);
			assert.equal(focus.questionBankCount, 2);
			assert.deepEqual(focus.inheritedTargetKeys, [nodeKey]);
			assert.equal(focus.examYieldBoost, 1.104);
			assert.deepEqual(focus.topTestedConcepts[0], { term: "kelplattice", hits: 2 });
			assert.deepEqual(focus.questionTypeCounts, { recall: 1, proof: 1 });
			assert.equal(focus.styleProfile, "Short-form");
			assert.equal(fs.existsSync(path.join(dataDir, "question-usage.json")), false);
		} finally {
			dispose();
		}
	});

	it("S1 excludes unrelated bank records from the Teach topic yield", async () => {
		const dataDir = makeTempDir();
		const h = createSmartHarness({ dataDirectory: dataDir, learningDirectory: dataDir });
		const dispose = activate(h.ctx);
		try {
			const course = (await h.call("save-course", {
				name: "Fixture A", color: "#3b82f6", examDate: "2026-06-25",
			})).state.courses[0]!;
			const topic = (await h.call("save-topic", {
				courseId: course.id, title: "Kelplattice",
			})).state.topics[0]!;
			await h.call("save-topic", { courseId: course.id, title: "Leafgroove" });
			await h.call("save-topic", { courseId: course.id, title: "Pebblecrest" });
			const targetKey = "topic:" + topic.id;
			const item = { targetKey, text: "Trace the kelplattice." };
			await h.call("save-exam-questions", { containerId: course.id, items: [item] });
			await h.call("save-exam-questions", { containerId: "other-fixture", items: Array.from({ length: 5 }, () => item) });

			const smart = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: topic.id }, sessionKind: "teach",
			});
			const legacy = await h.call<{ prompt: string }>("prepare-session-launch", { topicId: topic.id, kind: "teach" });
			for (const { prompt } of [smart, legacy]) {
				const focus = JSON.parse(/<exam_focus>\n(.*?)\n<\/exam_focus>/s.exec(prompt)![1]!);
				assert.equal(focus.questionBankCount, 1);
				assert.equal(focus.examYieldBoost, 1.104, "Unrelated bank records do not increase the topic yield");
			}
		} finally {
			dispose();
		}
	});

	for (const sessionKind of ["teach", "practice"] as const) {
		it("S4 keeps 2500-character topic notes in " + sessionKind, async () => {
			const dataDir = makeTempDir();
			const h = createSmartHarness({ dataDirectory: dataDir, learningDirectory: dataDir });
			const dispose = activate(h.ctx);
			try {
				const course = (await h.call("save-course", {
					name: "Fixture A", color: "#3b82f6", examDate: "2026-06-25",
				})).state.courses[0]!;
				const notes = "sample ".repeat(355) + "terminal-marker";
				assert.equal(notes.length, 2500);
				const topic = (await h.call("save-topic", {
					courseId: course.id, title: "Kelplattice", notes,
				})).state.topics[0]!;
				const launch = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
					target: { kind: "topic", topicId: topic.id }, sessionKind,
				});
				assert.ok(launch.prompt.includes(notes), "Launch retains all 2500 note characters");
			} finally {
				dispose();
			}
		});

		for (const size of [2500, 8502]) {
			it("S4 formats a " + size + "-character Learning Path goal in " + sessionKind, async () => {
				const dataDir = makeTempDir();
				const goal = size === 2500 ? "sample ".repeat(355) + "terminal-marker" : "sampleword\n".repeat(772) + "final-goal";
				assert.equal(goal.length, size);
				writeJson(path.join(dataDir, "plugins", "learning-path", "data", "paths", "fixture.json"), {
					schemaVersion: 1,
					revision: 1,
					path: {
						id: "lp-fixture", title: "Fixture Path", goal: "",
						modules: [{ id: "m1", title: "M1", nodes: [
							{ id: "n1", type: "concept", title: "Kelplattice", goal, progression: "unstarted", childSessions: [] },
						] }],
					},
				});
				const h = createSmartHarness({ dataDirectory: dataDir, learningDirectory: dataDir });
				const dispose = activate(h.ctx);
				try {
					const launch = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
						target: { kind: "path-node", pathId: "lp-fixture", nodeId: "n1" }, sessionKind,
					});
					if (size === 2500) {
						assert.ok(launch.prompt.includes(goal), "Launch retains all 2500 goal characters");
					} else {
						const suffix = "\n[truncated; call exam_planner_get_context]";
						const rendered = /Cél \/ jegyzet(?:-kivonat)?: ([\s\S]+)/.exec(launch.prompt)![1]!;
						assert.ok(rendered.endsWith(suffix), "Long goal ends with the context retrieval hint");
						assert.ok(rendered.length <= 8000 && rendered.length > 7900);
						const retained = rendered.slice(0, -suffix.length);
						assert.ok(retained.endsWith("sampleword") && goal.startsWith(retained + "\n"));
					}
				} finally {
					dispose();
				}
			});
		}
	}
});

describe("C-03 E2E buildSmartDashboard: target-provenance mistake & retest resolution (K=1, K=2, K=9)", () => {
	function makePoseAndConcludeMessages(opts: {
		poseId: string;
		concludeId: string;
		timestampMs: number;
		targetIds?: string[];
		mode?: string;
		outcome: "solved" | "solvedWithHints" | "movedOn" | "surrendered";
		rung?: "R0" | "R1" | "R2" | "R3" | "R4" | "R5" | null;
		missClass?: "cue" | "discrimination" | "execution" | "careless" | "structural" | null;
		retest?: boolean;
		mistakeToolCallId?: string;
	}): unknown[] {
		const concludeContent: unknown[] = [
			{
				type: "toolCall",
				id: opts.concludeId,
				name: "conclude",
				arguments: {
					outcome: opts.outcome,
					verdict: "Assessment",
					rung: opts.rung ?? null,
					missClass: opts.missClass ?? null,
					retest: opts.retest ?? false,
				},
			},
		];
		if (opts.mistakeToolCallId) {
			concludeContent.push({
				type: "toolCall",
				id: opts.mistakeToolCallId,
				name: "mistracker_log",
				arguments: { concept: "Target concept", cause: "Misconception" },
			});
		}
		const msgs: unknown[] = [
			{
				id: `msg_pose_${opts.poseId}`,
				role: "assistant",
				timestamp: opts.timestampMs - 2000,
				content: [
					{
						type: "toolCall",
						id: opts.poseId,
						name: "problem",
						arguments: {
							statement: "Practice problem",
							mode: opts.mode ?? "recall",
							...(opts.targetIds ? { target: opts.targetIds } : {}),
						},
					},
				],
			},
			{
				id: `msg_pose_res_${opts.poseId}`,
				role: "toolResult",
				toolCallId: opts.poseId,
				toolName: "problem",
				isError: false,
				timestamp: opts.timestampMs - 1500,
				content: [{ type: "text", text: "ok" }],
			},
			{
				id: `msg_conc_${opts.concludeId}`,
				role: "assistant",
				timestamp: opts.timestampMs,
				content: concludeContent,
			},
			{
				id: `msg_conc_res_${opts.concludeId}`,
				role: "toolResult",
				toolCallId: opts.concludeId,
				toolName: "conclude",
				isError: false,
				timestamp: opts.timestampMs,
				content: [{ type: "text", text: "concluded" }],
			},
		];
		if (opts.mistakeToolCallId) {
			msgs.push({
				id: `msg_mt_res_${opts.mistakeToolCallId}`,
				role: "toolResult",
				toolCallId: opts.mistakeToolCallId,
				toolName: "mistracker_log",
				isError: false,
				timestamp: opts.timestampMs + 50,
				content: [{ type: "text", text: "saved" }],
			});
		}
		return msgs;
	}

	function runDashboardFixture(opts: {
		topicId: string;
		linkedSessionIds: string[];
		sessions: ChatListItem[];
		records: Map<string, ChatRecord>;
		mistrackerEntries: Record<string, unknown>;
		todayIso: string;
	}) {
		const dataDir = makeTempDir();
		const learningDir = makeTempDir();
		writeJson(path.join(learningDir, "plugins", "mistracker", "data", "mistracker.json"), {
			version: 2,
			revision: 1,
			entries: opts.mistrackerEntries,
		});

		const course: Course = {
			id: "course-1",
			name: "Algorithms",
			color: "#3b82f6",
			examDate: "2026-06-25",
			bufferDays: 3,
			dailyTarget: 2,
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-06-01T00:00:00.000Z",
		};
		const topic: Topic = {
			id: opts.topicId,
			courseId: course.id,
			order: 0,
			title: "Graph Shortest Paths",
			status: "in_progress",
			confidence: 5,
			notes: "",
			lastReviewedAt: "2026-06-01T14:00:00.000Z",
			linkedSessionIds: opts.linkedSessionIds,
			linkedNodeIds: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-06-01T14:00:00.000Z",
		};
		const state: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [course],
			topics: [topic],
		};

		const digestCache = new PracticeDigestCache(dataDir);
		const externalSync = new ExternalSyncReader(learningDir);
		try {
			const dashboard = buildSmartDashboard({
				state,
				todayIso: opts.todayIso,
				sessions: opts.sessions,
				sessionMap: new Map(opts.sessions.map((s) => [s.id, s])),
				metricsByCourse: { [course.id]: calculateCourseMetrics(course, [topic], opts.todayIso) },
				getSession: (id) => opts.records.get(id) ?? null,
				digestCache,
				externalSync,
			});
			return dashboard.projectionsByKey[`topic:${opts.topicId}`]!;
		} finally {
			digestCache.dispose();
		}
	}

	function makeSessionItem(id: string, createdAt: string, updatedAt: string, messageCount: number, kind: "practice" | "teach" = "practice"): ChatListItem {
		return {
			id,
			title: id,
			createdAt,
			updatedAt,
			kind,
			messageCount,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		};
	}

	it("K=1: unrelated clean on Day 2 keeps severe mistake and retest active; targeted cold clean on Day 3 (including same-chat cross-day) resolves both", () => {
		const d1Ts = new Date(2026, 5, 1, 14, 0, 0).getTime();
		const d2Ts = new Date(2026, 5, 2, 14, 0, 0).getTime();
		const d3Ts = new Date(2026, 5, 3, 14, 0, 0).getTime();

		const mtEntries = {
			m1: {
				status: "saved",
				chatId: "chat-p1",
				toolCallId: "tc_mt_k1",
				subject: "Algorithms",
				concept: "Graph Shortest Paths",
				cause: "Misconception",
				whyHappened: "Missed negative edge guard",
				howToAvoid: "Check edge weights first",
				createdAt: new Date(d1Ts).toISOString(),
			},
		};

		const day1FailMsgs = makePoseAndConcludeMessages({
			poseId: "p-d1",
			concludeId: "c-d1",
			timestampMs: d1Ts,
			targetIds: ["prop_a"],
			outcome: "surrendered",
			rung: "R3",
			missClass: "structural",
			retest: true,
			mistakeToolCallId: "tc_mt_k1",
		});
		const day2UnrelatedMsgs = makePoseAndConcludeMessages({
			poseId: "p-d2-b",
			concludeId: "c-d2-b",
			timestampMs: d2Ts,
			targetIds: ["prop_b"],
			outcome: "solved",
		});
		const day3TargetedMsgs = makePoseAndConcludeMessages({
			poseId: "p-d3-a",
			concludeId: "c-d3-a",
			timestampMs: d3Ts,
			targetIds: ["prop_a"],
			outcome: "solved",
		});

		// Stage 1: Day 2 clean on unrelated target prop_b in another chat must NOT clear prop_a mistake or retest
		const stage1Messages = [...day1FailMsgs];
		const stage1Chat2Msgs = [...day2UnrelatedMsgs];
		const projAfterUnrelated = runDashboardFixture({
			topicId: "t-k1",
			linkedSessionIds: ["chat-p1", "chat-p2"],
			sessions: [
				makeSessionItem("chat-p1", "2026-06-01T13:00:00.000Z", "2026-06-01T14:00:00.000Z", stage1Messages.length),
				makeSessionItem("chat-p2", "2026-06-02T13:00:00.000Z", "2026-06-02T14:00:00.000Z", stage1Chat2Msgs.length),
			],
			records: new Map([
				["chat-p1", { id: "chat-p1", title: "p1", createdAt: "2026-06-01T13:00:00.000Z", updatedAt: "2026-06-01T14:00:00.000Z", kind: "practice", messages: stage1Messages as ChatRecord["messages"] }],
				["chat-p2", { id: "chat-p2", title: "p2", createdAt: "2026-06-02T13:00:00.000Z", updatedAt: "2026-06-02T14:00:00.000Z", kind: "practice", messages: stage1Chat2Msgs as ChatRecord["messages"] }],
			]),
			mistrackerEntries: mtEntries,
			todayIso: "2026-06-02",
		});

		assert.equal(projAfterUnrelated.activeMistakeCount, 1, "Unrelated clean day must NOT clear targeted mistake");
		assert.equal(projAfterUnrelated.hasSevereMistake, true);
		assert.equal(projAfterUnrelated.openRetestCount, 1);
		assert.equal(projAfterUnrelated.evidence.level, "assisted");

		// Stage 2: Day 3 cold clean on prop_a in the SAME chat-p1 resolves both mistake AND open retest
		const stage2Chat1Msgs = [...day1FailMsgs, ...day2UnrelatedMsgs, ...day3TargetedMsgs];
		const projAfterTargeted = runDashboardFixture({
			topicId: "t-k1",
			linkedSessionIds: ["chat-p1"],
			sessions: [
				makeSessionItem("chat-p1", "2026-06-01T13:00:00.000Z", "2026-06-03T14:00:00.000Z", stage2Chat1Msgs.length),
			],
			records: new Map([
				["chat-p1", { id: "chat-p1", title: "p1", createdAt: "2026-06-01T13:00:00.000Z", updatedAt: "2026-06-03T14:00:00.000Z", kind: "practice", messages: stage2Chat1Msgs as ChatRecord["messages"] }],
			]),
			mistrackerEntries: mtEntries,
			todayIso: "2026-06-03",
		});

		assert.equal(projAfterTargeted.activeMistakeCount, 0, "Targeted cold clean in same chat must resolve mistake");
		assert.equal(projAfterTargeted.hasSevereMistake, false);
		assert.equal(projAfterTargeted.openRetestCount, 0);
		assert.equal(projAfterTargeted.evidence.level, "independent");
	});

	it("K=2 and K=9: real buildSmartDashboard enforces requiredProvenTargetCount (2/2 and 5/9)", () => {
		const d1Ts = new Date(2026, 5, 1, 14, 0, 0).getTime();
		const d2Ts = new Date(2026, 5, 2, 14, 0, 0).getTime();
		const d3Ts = new Date(2026, 5, 3, 14, 0, 0).getTime();

		// K=2 fixture
		const k2Origin = makePoseAndConcludeMessages({
			poseId: "k2-p1",
			concludeId: "k2-c1",
			timestampMs: d1Ts,
			targetIds: ["p1", "p2"],
			outcome: "surrendered",
			rung: "R3",
			retest: true,
			mistakeToolCallId: "tc_mt_k2",
		});
		const k2Clean1 = makePoseAndConcludeMessages({ poseId: "k2-p2", concludeId: "k2-c2", timestampMs: d2Ts, targetIds: ["p1"], outcome: "solved" });
		const k2Clean2 = makePoseAndConcludeMessages({ poseId: "k2-p3", concludeId: "k2-c3", timestampMs: d3Ts, targetIds: ["p2"], outcome: "solved" });
		const k2Mt = {
			m2: {
				status: "saved",
				chatId: "chat-k2",
				toolCallId: "tc_mt_k2",
				subject: "Algorithms",
				concept: "Graph Shortest Paths",
				cause: "Misconception",
				createdAt: new Date(d1Ts).toISOString(),
			},
		};

		const k2PartialMsgs = [...k2Origin, ...k2Clean1];
		const projK2Partial = runDashboardFixture({
			topicId: "t-k2",
			linkedSessionIds: ["chat-k2"],
			sessions: [makeSessionItem("chat-k2", "2026-06-01T13:00:00.000Z", "2026-06-02T14:00:00.000Z", k2PartialMsgs.length)],
			records: new Map([["chat-k2", { id: "chat-k2", title: "k2", createdAt: "2026-06-01T13:00:00.000Z", updatedAt: "2026-06-02T14:00:00.000Z", kind: "practice", messages: k2PartialMsgs as ChatRecord["messages"] }]]),
			mistrackerEntries: k2Mt,
			todayIso: "2026-06-02",
		});
		assert.equal(projK2Partial.activeMistakeCount, 1);
		assert.equal(projK2Partial.openRetestCount, 1);

		const k2FullMsgs = [...k2Origin, ...k2Clean1, ...k2Clean2];
		const projK2Full = runDashboardFixture({
			topicId: "t-k2",
			linkedSessionIds: ["chat-k2"],
			sessions: [makeSessionItem("chat-k2", "2026-06-01T13:00:00.000Z", "2026-06-03T14:00:00.000Z", k2FullMsgs.length)],
			records: new Map([["chat-k2", { id: "chat-k2", title: "k2", createdAt: "2026-06-01T13:00:00.000Z", updatedAt: "2026-06-03T14:00:00.000Z", kind: "practice", messages: k2FullMsgs as ChatRecord["messages"] }]]),
			mistrackerEntries: k2Mt,
			todayIso: "2026-06-03",
		});
		assert.equal(projK2Full.activeMistakeCount, 0);
		assert.equal(projK2Full.openRetestCount, 0);

		// K=9 fixture (requires ceil(9/2) = 5 proven targets)
		const nine = Array.from({ length: 9 }, (_, i) => `t${i + 1}`);
		const k9Origin = makePoseAndConcludeMessages({
			poseId: "k9-p0",
			concludeId: "k9-c0",
			timestampMs: d1Ts,
			targetIds: nine,
			outcome: "surrendered",
			rung: "R4",
			retest: true,
			mistakeToolCallId: "tc_mt_k9",
		});
		const k9FirstFour = nine.slice(0, 4).flatMap((t, i) =>
			makePoseAndConcludeMessages({
				poseId: `k9-p-${i + 1}`,
				concludeId: `k9-c-${i + 1}`,
				timestampMs: d2Ts + i * 60_000,
				targetIds: [t],
				outcome: "solved",
			}),
		);
		const k9Fifth = makePoseAndConcludeMessages({
			poseId: "k9-p-5",
			concludeId: "k9-c-5",
			timestampMs: d3Ts,
			targetIds: [nine[4]!],
			outcome: "solved",
		});
		const k9Mt = {
			m9: {
				status: "saved",
				chatId: "chat-k9",
				toolCallId: "tc_mt_k9",
				subject: "Algorithms",
				concept: "Graph Shortest Paths",
				cause: "Misconception",
				createdAt: new Date(d1Ts).toISOString(),
			},
		};

		const k9FourMsgs = [...k9Origin, ...k9FirstFour];
		const projK9Four = runDashboardFixture({
			topicId: "t-k9",
			linkedSessionIds: ["chat-k9"],
			sessions: [makeSessionItem("chat-k9", "2026-06-01T13:00:00.000Z", "2026-06-02T15:00:00.000Z", k9FourMsgs.length)],
			records: new Map([["chat-k9", { id: "chat-k9", title: "k9", createdAt: "2026-06-01T13:00:00.000Z", updatedAt: "2026-06-02T15:00:00.000Z", kind: "practice", messages: k9FourMsgs as ChatRecord["messages"] }]]),
			mistrackerEntries: k9Mt,
			todayIso: "2026-06-02",
		});
		assert.equal(projK9Four.activeMistakeCount, 1);
		assert.equal(projK9Four.openRetestCount, 1);

		const k9FiveMsgs = [...k9Origin, ...k9FirstFour, ...k9Fifth];
		const projK9Five = runDashboardFixture({
			topicId: "t-k9",
			linkedSessionIds: ["chat-k9"],
			sessions: [makeSessionItem("chat-k9", "2026-06-01T13:00:00.000Z", "2026-06-03T15:00:00.000Z", k9FiveMsgs.length)],
			records: new Map([["chat-k9", { id: "chat-k9", title: "k9", createdAt: "2026-06-01T13:00:00.000Z", updatedAt: "2026-06-03T15:00:00.000Z", kind: "practice", messages: k9FiveMsgs as ChatRecord["messages"] }]]),
			mistrackerEntries: k9Mt,
			todayIso: "2026-06-03",
		});
		assert.equal(projK9Five.activeMistakeCount, 0);
		assert.equal(projK9Five.openRetestCount, 0);
	});

	it("untagged Teach-origin mistake requires 2 later clean practice days in buildSmartDashboard", () => {
		const d1Ts = new Date(2026, 5, 1, 14, 0, 0).getTime();
		const d2Ts = new Date(2026, 5, 2, 14, 0, 0).getTime();
		const d3Ts = new Date(2026, 5, 3, 14, 0, 0).getTime();
		const teachMt = {
			mTeach: {
				status: "saved",
				chatId: "chat-teach",
				subject: "Algorithms",
				concept: "Graph Shortest Paths",
				cause: "Misconception",
				createdAt: new Date(d1Ts).toISOString(),
			},
		};
		const day2Clean = makePoseAndConcludeMessages({ poseId: "u-p2", concludeId: "u-c2", timestampMs: d2Ts, targetIds: ["pX"], outcome: "solved" });
		const day3Clean = makePoseAndConcludeMessages({ poseId: "u-p3", concludeId: "u-c3", timestampMs: d3Ts, targetIds: ["pY"], outcome: "solved" });

		const projOneDay = runDashboardFixture({
			topicId: "t-teach",
			linkedSessionIds: ["chat-teach", "chat-p2"],
			sessions: [
				makeSessionItem("chat-teach", "2026-06-01T13:00:00.000Z", "2026-06-01T14:00:00.000Z", 6, "teach"),
				makeSessionItem("chat-p2", "2026-06-02T13:00:00.000Z", "2026-06-02T14:00:00.000Z", day2Clean.length, "practice"),
			],
			records: new Map([
				["chat-p2", { id: "chat-p2", title: "p2", createdAt: "2026-06-02T13:00:00.000Z", updatedAt: "2026-06-02T14:00:00.000Z", kind: "practice", messages: day2Clean as ChatRecord["messages"] }],
			]),
			mistrackerEntries: teachMt,
			todayIso: "2026-06-02",
		});
		assert.equal(projOneDay.activeMistakeCount, 1, "Single later clean day must NOT resolve untagged Teach-origin mistake");

		const twoDayMsgs = [...day2Clean, ...day3Clean];
		const projTwoDays = runDashboardFixture({
			topicId: "t-teach",
			linkedSessionIds: ["chat-teach", "chat-p2"],
			sessions: [
				makeSessionItem("chat-teach", "2026-06-01T13:00:00.000Z", "2026-06-01T14:00:00.000Z", 6, "teach"),
				makeSessionItem("chat-p2", "2026-06-02T13:00:00.000Z", "2026-06-03T14:00:00.000Z", twoDayMsgs.length, "practice"),
			],
			records: new Map([
				["chat-p2", { id: "chat-p2", title: "p2", createdAt: "2026-06-02T13:00:00.000Z", updatedAt: "2026-06-03T14:00:00.000Z", kind: "practice", messages: twoDayMsgs as ChatRecord["messages"] }],
			]),
			mistrackerEntries: teachMt,
			todayIso: "2026-06-03",
		});
		assert.equal(projTwoDays.activeMistakeCount, 0, "Two later clean days must resolve untagged Teach-origin mistake");
	});
});

describe("EARS-07: Single-topic Smart Practice prompt surfaces rung in openRetests and recent digests fallback", () => {
	function makeConcludeMessages(opts: {
		id: string;
		timestampMs: number;
		outcome: "solved" | "solvedWithHints" | "movedOn" | "surrendered";
		rung: "R0" | "R1" | "R2" | "R3" | "R4" | "R5" | null;
		missClass: "cue" | "discrimination" | "execution" | "careless" | "structural" | null;
		retest: boolean;
		verdict: string;
	}): ChatRecord["messages"] {
		return [
			{
				id: `msg_pose_${opts.id}`,
				role: "assistant",
				timestamp: opts.timestampMs - 2000,
				content: [
					{
						type: "toolCall",
						id: `pose_${opts.id}`,
						name: "problem",
						arguments: { statement: "Recall prompt", mode: "recall" },
					},
				],
			},
			{
				id: `msg_pose_res_${opts.id}`,
				role: "toolResult",
				toolCallId: `pose_${opts.id}`,
				toolName: "problem",
				isError: false,
				timestamp: opts.timestampMs - 1500,
				content: [{ type: "text", text: "ok" }],
			},
			{
				id: `msg_conc_${opts.id}`,
				role: "assistant",
				timestamp: opts.timestampMs,
				content: [
					{
						type: "toolCall",
						id: `conc_${opts.id}`,
						name: "conclude",
						arguments: {
							outcome: opts.outcome,
							rung: opts.rung,
							missClass: opts.missClass,
							retest: opts.retest,
							verdict: opts.verdict,
						},
					},
				],
			},
			{
				id: `msg_conc_res_${opts.id}`,
				role: "toolResult",
				toolCallId: `conc_${opts.id}`,
				toolName: "conclude",
				isError: false,
				timestamp: opts.timestampMs,
				content: [{ type: "text", text: "concluded" }],
			},
		] as unknown as ChatRecord["messages"];
	}

	it("surfaces rung: R3 in openRetests even when missClass and verdictSnippet are empty", async () => {
		const dataDir = makeTempDir();
		const ts = new Date(2026, 5, 1, 14, 0, 0).getTime();
		const msgs = makeConcludeMessages({
			id: "rt-r3",
			timestampMs: ts,
			outcome: "solvedWithHints",
			rung: "R3",
			missClass: null,
			retest: true,
			verdict: "",
		});
		const chatId = "chat-prac-rt-r3";
		const h = createSmartHarness({
			dataDirectory: dataDir,
			learningDirectory: dataDir,
			sessions: [
				{
					id: chatId,
					title: "Practice session",
					createdAt: "2026-06-01T13:00:00.000Z",
					updatedAt: "2026-06-01T14:00:00.000Z",
					kind: "practice",
					messageCount: msgs.length,
					phase: "teach",
					pendingQuestion: false,
					pendingProblem: false,
					busy: false,
					compacting: false,
				},
			],
			records: new Map([
				[
					chatId,
					{
						id: chatId,
						title: "Practice session",
						createdAt: "2026-06-01T13:00:00.000Z",
						updatedAt: "2026-06-01T14:00:00.000Z",
						kind: "practice",
						messages: msgs,
					},
				],
			]),
		});
		const dispose = activate(h.ctx);
		try {
			const course = (await h.call("save-course", { name: "Algorithms", color: "#3b82f6", examDate: "2026-06-25" }))
				.state.courses[0]!;
			const topic = (await h.call("save-topic", { courseId: course.id, title: "Shortest Paths" })).state.topics[0]!;
			await h.call("link-topic-session", { topicId: topic.id, chatId, todayIso: "2026-06-01" });

			const launch = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: topic.id },
				sessionKind: "practice",
				todayIso: "2026-06-01",
			});
			assert.match(launch.prompt, /solvedWithHints.*rung: R3/);
		} finally {
			dispose?.();
		}
	});

	it("surfaces rung: R3 in recent digests fallback even when openRetests, missClass, and verdictSnippet are empty", async () => {
		const dataDir = makeTempDir();
		const ts = new Date(2026, 5, 1, 14, 0, 0).getTime();
		const msgs = makeConcludeMessages({
			id: "recent-r3",
			timestampMs: ts,
			outcome: "solvedWithHints",
			rung: "R3",
			missClass: null,
			retest: false,
			verdict: "",
		});
		const chatId = "chat-prac-recent-r3";
		const h = createSmartHarness({
			dataDirectory: dataDir,
			learningDirectory: dataDir,
			sessions: [
				{
					id: chatId,
					title: "Practice recent",
					createdAt: "2026-06-01T13:00:00.000Z",
					updatedAt: "2026-06-01T14:00:00.000Z",
					kind: "practice",
					messageCount: msgs.length,
					phase: "teach",
					pendingQuestion: false,
					pendingProblem: false,
					busy: false,
					compacting: false,
				},
			],
			records: new Map([
				[
					chatId,
					{
						id: chatId,
						title: "Practice recent",
						createdAt: "2026-06-01T13:00:00.000Z",
						updatedAt: "2026-06-01T14:00:00.000Z",
						kind: "practice",
						messages: msgs,
					},
				],
			]),
		});
		const dispose = activate(h.ctx);
		try {
			const course = (await h.call("save-course", { name: "Algorithms", color: "#3b82f6", examDate: "2026-06-25" }))
				.state.courses[0]!;
			const topic = (await h.call("save-topic", { courseId: course.id, title: "Graph Traversal" })).state.topics[0]!;
			await h.call("link-topic-session", { topicId: topic.id, chatId, todayIso: "2026-06-01" });

			const launch = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: topic.id },
				sessionKind: "practice",
				todayIso: "2026-06-01",
			});
			assert.match(launch.prompt, /- solvedWithHints · rung: R3/);
		} finally {
			dispose?.();
		}
	});
});

describe("v4.6.5 D1..D4 & EARS-03/04: resolveFreshAppliedProposalReason, 2 openRetest + handoff túlélés & pace-only sprint izoláció", () => {
	function makeProposal(overrides: Partial<TopicProgressProposal> = {}): TopicProgressProposal {
		return {
			id: overrides.id ?? "prop-1",
			status: overrides.status ?? "applied",
			chatId: overrides.chatId ?? "chat-teach-1",
			toolCallId: overrides.toolCallId ?? "tc-1",
			topicId: overrides.topicId ?? "t-1",
			courseId: overrides.courseId ?? "c-1",
			topicTitleSnapshot: "Fourier-transzformáció",
			courseNameSnapshot: "Analízis",
			beforeStatus: "not_started",
			beforeConfidence: 2,
			proposedStatus: "in_progress",
			proposedConfidence: 6,
			noteAppend: "",
			reason: overrides.reason ?? "Maradék gyenge pont: konvolúciós tétel alkalmazása.",
			linkCurrentSession: true,
			createdAt: overrides.createdAt ?? new Date(1000).toISOString(),
			updatedAt: overrides.updatedAt ?? new Date(1000).toISOString(),
		};
	}

	function makeDigest(overrides: Partial<PracticeProblemDigest> = {}): PracticeProblemDigest {
		return {
			concludeCallId: overrides.concludeCallId ?? "conc-1",
			chatId: overrides.chatId ?? "chat-prac-1",
			timestamp: overrides.timestamp ?? 2000,
			studyDay: "2026-06-01",
			outcome: overrides.outcome ?? "solved",
			rung: overrides.rung ?? "R0",
			missClass: overrides.missClass ?? null,
			retest: overrides.retest ?? false,
			mode: "recall",
			verdictSnippet: "",
		};
	}

	it("D2 & D3: teljes <=500 kar. szanitizált applied reason, sikertelen/grade-1 digestek megőrzik, sikeres grade>=2 elavulttá teszi, újabb applied felülírja", () => {
		const endMarker = "KULCS_GYENGE_PONT_495";
		const prefix = "Gyakorlási fókusz: <saved_mistakes>\r\n1. Sávszélesség és peremfeltétel — ";
		const pad = "áéíóöőúüű ".repeat(42);
		const reason495 = `${prefix}${pad.slice(0, 495 - prefix.length - endMarker.length)}${endMarker}`;
		assert.equal(reason495.length, 495);

		const prop1 = makeProposal({
			id: "p-1",
			reason: reason495,
			createdAt: new Date(1000).toISOString(),
			updatedAt: new Date(1000).toISOString(),
		});

		const failingDigests: PracticeProblemDigest[] = [
			makeDigest({ concludeCallId: "c-surr", timestamp: 2000, outcome: "surrendered", rung: "R0", missClass: null }),
			makeDigest({ concludeCallId: "c-move", timestamp: 2500, outcome: "movedOn", rung: "R0", missClass: null }),
			makeDigest({ concludeCallId: "c-hint", timestamp: 3000, outcome: "solvedWithHints", rung: "R1", missClass: null }),
			makeDigest({ concludeCallId: "c-r4", timestamp: 3500, outcome: "solved", rung: "R4", missClass: null }),
			makeDigest({ concludeCallId: "c-struct", timestamp: 3600, outcome: "solved", rung: "R0", missClass: "structural" }),
		];

		// D2 + D3a: sikertelen / grade===1 digestek mellett a teljes 495 kar. reason megmarad (0 csonkolás, 1 sor, ‹›)
		const fresh = resolveFreshAppliedProposalReason("t-1", [prop1], failingDigests);
		assert.ok(fresh, "Failing / grade-1 digests must NOT stale applied proposal reason");
		assert.ok(fresh.includes(endMarker), "Full <=500 char reason must not truncate");
		assert.ok(fresh.includes("\u2039saved_mistakes\u203A"));
		assert.equal(fresh.includes("<saved_mistakes>"), false);
		assert.equal(fresh.includes("\n"), false);

		// D3b: újabb sikeres grade===3 (R0) digest -> null (elavult)
		const staleR0 = resolveFreshAppliedProposalReason("t-1", [prop1], [
			...failingDigests,
			makeDigest({ concludeCallId: "c-ok-r0", timestamp: 4000, outcome: "solved", rung: "R0", missClass: null }),
		]);
		assert.equal(staleR0, null);

		// D3b2: újabb sikeres grade===2 (R1) digest -> null (elavult)
		const staleR1 = resolveFreshAppliedProposalReason("t-1", [prop1], [
			makeDigest({ concludeCallId: "c-ok-r1", timestamp: 4000, outcome: "solved", rung: "R1", missClass: null }),
		]);
		assert.equal(staleR1, null);

		// D3c: újabb applied proposal (T = 5000 >= 4000) -> újra friss!
		const prop2 = makeProposal({
			id: "p-2",
			reason: "Újabb tanítási fókusz: Parseval-tétel.",
			createdAt: new Date(5000).toISOString(),
			updatedAt: new Date(5000).toISOString(),
		});
		const refreshed = resolveFreshAppliedProposalReason(
			"t-1",
			[prop1, prop2],
			[makeDigest({ concludeCallId: "c-ok-r0", timestamp: 4000, outcome: "solved", rung: "R0", missClass: null })],
		);
		assert.equal(refreshed, "Újabb tanítási fókusz: Parseval-tétel.");
	});

	it("D4 (WARNING #3): pending/dismissed nem szivárog + korrupt updatedAt -> createdAt fallback + mindkettő korrupt -> kihagyva", () => {
		const validOld = makeProposal({
			id: "p-valid-old",
			status: "applied",
			reason: "Érvényes régebbi jóváhagyott fókusz.",
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-01T08:00:00.000Z",
		});
		const pendingNewer = makeProposal({
			id: "p-pending",
			status: "pending",
			reason: "PENDING_TITOK",
			createdAt: "2026-06-02T10:00:00.000Z",
			updatedAt: "2026-06-02T10:00:00.000Z",
		});
		const dismissedNewer = makeProposal({
			id: "p-dismissed",
			status: "dismissed",
			reason: "DISMISSED_TITOK",
			createdAt: "2026-06-02T12:00:00.000Z",
			updatedAt: "2026-06-02T12:00:00.000Z",
		});

		// Csak pending/dismissed -> null
		assert.equal(resolveFreshAppliedProposalReason("t-1", [pendingNewer, dismissedNewer], []), null);
		// Valid applied + újabb pending/dismissed -> csak a valid applied
		assert.equal(
			resolveFreshAppliedProposalReason("t-1", [validOld, pendingNewer, dismissedNewer], []),
			"Érvényes régebbi jóváhagyott fókusz.",
		);

		// D4(a): updatedAt: "not-a-date" + érvényes createdAt -> fallback createdAt-re!
		const corruptUpdatedValidCreated = makeProposal({
			id: "p-fallback",
			status: "applied",
			reason: "Fallback createdAt jóváhagyott fókusz.",
			createdAt: "2026-06-01T12:00:00.000Z",
			updatedAt: "not-a-date",
		});
		assert.equal(
			resolveFreshAppliedProposalReason("t-1", [validOld, corruptUpdatedValidCreated], []),
			"Fallback createdAt jóváhagyott fókusz.",
		);

		// D4(b): mindkét időbélyeg (updatedAt ÉS createdAt) érvénytelen (beleértve V8 "bad-9999"-et!) -> rekord kihagyása!
		const bothCorrupt = makeProposal({
			id: "p-both-corrupt",
			status: "applied",
			reason: "KORRUPT_REKORD",
			createdAt: "invalid-created",
			updatedAt: "not-a-date",
		});
		const badYear9999 = makeProposal({
			id: "p-bad-9999",
			status: "applied",
			reason: "BAD_9999_REKORD",
			createdAt: "bad-9999",
			updatedAt: "bad-9999",
		});
		assert.equal(resolveFreshAppliedProposalReason("t-1", [bothCorrupt, badYear9999], []), null);
		assert.equal(
			resolveFreshAppliedProposalReason("t-1", [validOld, bothCorrupt, badYear9999], []),
			"Érvényes régebbi jóváhagyott fókusz.",
		);

		// D4(c): updatedAt: "bad-9999" + érvényes createdAt -> createdAt fallback, és újabb sikeres digest elavulttá teszi (nem 9999-es év!)
		const bad9999WithValidCreated = makeProposal({
			id: "p-bad9999-fallback",
			status: "applied",
			reason: "Fallback createdAt bad-9999 mellett.",
			createdAt: "2026-06-01T12:00:00.000Z",
			updatedAt: "bad-9999",
		});
		assert.equal(
			resolveFreshAppliedProposalReason("t-1", [bad9999WithValidCreated], []),
			"Fallback createdAt bad-9999 mellett.",
		);
		assert.equal(
			resolveFreshAppliedProposalReason(
				"t-1",
				[bad9999WithValidCreated],
				[makeDigest({ timestamp: Date.parse("2026-06-02T12:00:00.000Z"), outcome: "solved", rung: "R0", missClass: null })],
			),
			null,
		);
	});

	it("E2E (C-03 / D1 / D3 / EARS-04): 2 openRetest + applied reason handoff túléli .slice(0, 2)-t (prepare-smart-practice-launch & prepare-session-launch), sikeres digest után elavul, pace-only sprint nem szivárog", async () => {
		const dataDir = makeTempDir();
		const chatPracId = "chat-prac-e2e-v465";
		const nowMs = Date.now();
		// Két nyitott retest a proposal alkalmazása UTÁNI időbélyeggel (failed / hints -> nem avítja el!)
		const makePair = (id: string, ts: number, outcome: "solvedWithHints" | "surrendered" | "solved", rung: "R0" | "R3" | "R4", retest: boolean) => [
			{
				id: `msg_pose_${id}`,
				role: "assistant",
				timestamp: ts - 2000,
				content: [{ type: "toolCall", id: `pose_${id}`, name: "problem", arguments: { statement: "Feladat", mode: "recall" } }],
			},
			{
				id: `msg_pose_res_${id}`,
				role: "toolResult",
				toolCallId: `pose_${id}`,
				toolName: "problem",
				isError: false,
				timestamp: ts - 1500,
				content: [{ type: "text", text: "ok" }],
			},
			{
				id: `msg_conc_${id}`,
				role: "assistant",
				timestamp: ts,
				content: [{ type: "toolCall", id: `conc_${id}`, name: "conclude", arguments: { outcome, rung, missClass: null, retest, verdict: `verdict-${id}` } }],
			},
			{
				id: `msg_conc_res_${id}`,
				role: "toolResult",
				toolCallId: `conc_${id}`,
				toolName: "conclude",
				isError: false,
				timestamp: ts,
				content: [{ type: "text", text: "concluded" }],
			},
		];

		const openRetestMsgs = [
			...makePair("rt1", nowMs + 60_000, "solvedWithHints", "R3", true),
			...makePair("rt2", nowMs + 120_000, "surrendered", "R4", true),
		] as unknown as ChatRecord["messages"];

		const records = new Map<string, ChatRecord>([
			[
				chatPracId,
				{
					id: chatPracId,
					title: "Practice E2E",
					createdAt: new Date(nowMs).toISOString(),
					updatedAt: new Date(nowMs + 120_000).toISOString(),
					kind: "practice",
					messages: openRetestMsgs,
				},
			],
		]);
		const sessions: ChatListItem[] = [
			{
				id: chatPracId,
				title: "Practice E2E",
				createdAt: new Date(nowMs).toISOString(),
				updatedAt: new Date(nowMs + 120_000).toISOString(),
				kind: "practice",
				messageCount: openRetestMsgs.length,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];

		const h = createSmartHarness({
			dataDirectory: dataDir,
			learningDirectory: dataDir,
			sessions,
			records,
		});
		const dispose = activate(h.ctx);
		try {
			// Pace-only sprint kurzus (learningDepth nincs beállítva -> D1)
			const course = (
				await h.call("save-course", {
					name: "Algoritmusok",
					color: "#3b82f6",
					examDate: "2026-06-25",
					learningPace: "sprint",
					todayIso: "2026-06-01",
				})
			).state.courses[0]!;
			const topic = (
				await h.call("save-topic", {
					courseId: course.id,
					title: "Folyamhálózatok",
					todayIso: "2026-06-01",
				})
			).state.topics[0]!;
			await h.call("link-topic-session", { topicId: topic.id, chatId: chatPracId, todayIso: "2026-06-01" });

			// Teljes 485 karakteres applied proposal létrehozása + jóváhagyása valódi backend hívási láncon!
			const endMarker = "E2E_HANDOFF_VEG_485";
			const baseReason = "Maradék Practice fókusz: Ford-Fulkerson leállási feltétele irracionális kapacitásoknál — ";
			const fullReason = `${baseReason}${"éáőúűöüó ".repeat(50)}`.slice(0, 485 - endMarker.length) + endMarker;
			const proposeTool = h.toolFactories[0]!
				.create({ chatId: "chat-teach-e2e", agent: "teacher", sessionKindId: "teach" })
				.find((t) => t.name === "exam_planner_propose_progress")!;
			const propRes = await proposeTool.execute(
				"tc-e2e-prop",
				{ topicId: topic.id, proposedStatus: "in_progress", proposedConfidence: 6, reason: fullReason },
				new AbortController().signal,
			);
			const proposalId = (propRes.details as { proposalId: string }).proposalId;
			await h.call("apply-progress-proposal", { proposalId, todayIso: "2026-06-01" });

			// 1. D1 Teach vs Practice vs Mock pace-only ellenőrzés
			const teachLaunch = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: topic.id },
				sessionKind: "teach",
				todayIso: "2026-06-01",
			});
			assert.ok(teachLaunch.prompt.includes("Tanulási profil:"));
			assert.ok(teachLaunch.prompt.includes("Tempó: sprint"));

			const pracLaunch = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: topic.id },
				sessionKind: "practice",
				todayIso: "2026-06-01",
			});
			assert.equal(/Tanulási profil:|Tempó:|sprint|probe/i.test(pracLaunch.prompt), false);
			// Mindkét nyitott retest ÉS a teljes 485 kar. handoff is benne van!
			assert.ok(pracLaunch.prompt.includes("verdict-rt1"), "Open retest #1 must remain");
			assert.ok(pracLaunch.prompt.includes("verdict-rt2"), "Open retest #2 must remain");
			assert.ok(
				pracLaunch.prompt.includes("- Legutóbbi jóváhagyott értékelés:") && pracLaunch.prompt.includes(endMarker),
				"Applied proposal handoff must NOT be cut by openRetests.slice(0, 2)",
			);

			const sessionPracLaunch = await h.call<{ prompt: string }>("prepare-session-launch", {
				topicId: topic.id,
				kind: "practice",
				todayIso: "2026-06-01",
			});
			assert.equal(/Tanulási profil:|Tempó:|sprint|probe/i.test(sessionPracLaunch.prompt), false);
			assert.ok(
				sessionPracLaunch.prompt.includes("- Legutóbbi jóváhagyott értékelés:") &&
					sessionPracLaunch.prompt.includes(endMarker),
				"prepare-session-launch(practice) must inject full applied proposal reason",
			);

			const mockLaunch = await h.call<{ prompt: string }>("prepare-course-mock-launch", {
				courseId: course.id,
				preset: "all_course",
				mode: "learner",
				questionCount: 5,
				mistakeWindow: "off",
				todayIso: "2026-06-01",
			});
			assert.equal(/Tanulási profil:|Tempó:|sprint|probe/i.test(mockLaunch.prompt), false);

			// 2. Sikeres (solved, R0) Practice digest a proposal után -> mindkét Practice builderből eltűnik a régi handoff!
			const solvedMsgs = [
				...openRetestMsgs,
				...(makePair("ok1", nowMs + 240_000, "solved", "R0", false) as unknown as ChatRecord["messages"]),
			];
			records.set(chatPracId, {
				...records.get(chatPracId)!,
				updatedAt: new Date(nowMs + 240_000).toISOString(),
				messages: solvedMsgs,
			});
			sessions[0] = {
				...sessions[0]!,
				updatedAt: new Date(nowMs + 240_000).toISOString(),
				messageCount: solvedMsgs.length,
			};

			const pracAfterSolve = await h.call<{ prompt: string }>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: topic.id },
				sessionKind: "practice",
				todayIso: "2026-06-01",
			});
			const sessionAfterSolve = await h.call<{ prompt: string }>("prepare-session-launch", {
				topicId: topic.id,
				kind: "practice",
				todayIso: "2026-06-01",
			});
			assert.equal(pracAfterSolve.prompt.includes("Legutóbbi jóváhagyott értékelés:"), false);
			assert.equal(sessionAfterSolve.prompt.includes("Legutóbbi jóváhagyott értékelés:"), false);
		} finally {
			dispose?.();
		}
	});
});

describe("v4.7.0 D1 / EARS-01: Fejléc X/Y biztos számláló aktív vizsgákból + csak-lejárt fallback", () => {
	function makeCourseAndTopics(opts: {
		id: string;
		name: string;
		examDate: string;
		topicCount: number;
		secureCount?: number;
	}): { course: Course; topics: Topic[] } {
		const course: Course = {
			id: opts.id,
			name: opts.name,
			color: "#3b82f6",
			examDate: opts.examDate,
			bufferDays: 1,
			dailyTarget: 0,
			courseNotes: "",
			createdAt: "2026-05-01T08:00:00.000Z",
			updatedAt: "2026-05-01T08:00:00.000Z",
		};
		const secureN = opts.secureCount ?? 0;
		const topics: Topic[] = Array.from({ length: opts.topicCount }, (_, i) => ({
			id: `${opts.id}-t${i + 1}`,
			courseId: opts.id,
			title: `${opts.name} tétel ${i + 1}`,
			status: i < secureN ? "understood" : "not_started",
			confidence: i < secureN ? 9 : 1,
			notes: "",
			linkedSessionIds: [],
			linkedNodeIds: [],
			lastReviewedAt: null,
			order: i,
			createdAt: "2026-05-01T08:00:00.000Z",
			updatedAt: "2026-05-01T08:00:00.000Z",
		}));
		return { course, topics };
	}

	it("D1 vegyes: 17 lejárt + 26 aktív -> summary 0/26 biztos, miközben projectionsByKey 43 elemet megőriz", async () => {
		const todayIso = "2026-06-15";
		const expired = makeCourseAndTopics({
			id: "c-exp",
			name: "Fizika I",
			examDate: "2026-06-05",
			topicCount: 17,
		});
		const active = makeCourseAndTopics({
			id: "c-act",
			name: "Algoritmusok",
			examDate: "2026-06-19",
			topicCount: 26,
		});
		const state: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [expired.course, active.course],
			topics: [...expired.topics, ...active.topics],
			proposals: [],
			practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
		};
		const metricsByCourse = {
			[expired.course.id]: calculateCourseMetrics(expired.course, expired.topics, todayIso),
			[active.course.id]: calculateCourseMetrics(active.course, active.topics, todayIso),
		};
		const dir = makeTempDir();
		const res = buildSmartDashboard({
			todayIso,
			state,
			metricsByCourse,
			sessions: [],
			sessionMap: new Map(),
			getSession: () => null,
			digestCache: new PracticeDigestCache(dir),
			externalSync: new ExternalSyncReader(dir),
		});

		assert.equal(res.summary.secureCount, 0);
		assert.equal(res.summary.totalTrackableCount, 26);
		assert.match(res.summary.text, /0\/26 biztos/);
		assert.equal(Object.keys(res.projectionsByKey).length, 43, "projectionsByKey megőrzi a lejárt tételeket is");
	});

	it("D1 csak-lejárt fallback: ha nincs aktív vizsga, allProjections-ből számolja (0/17 biztos)", async () => {
		const todayIso = "2026-06-15";
		const expired = makeCourseAndTopics({
			id: "c-exp-only",
			name: "Fizika I",
			examDate: "2026-06-05",
			topicCount: 17,
		});
		const state: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [expired.course],
			topics: [...expired.topics],
			proposals: [],
			practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
		};
		const metricsByCourse = {
			[expired.course.id]: calculateCourseMetrics(expired.course, expired.topics, todayIso),
		};
		const dir = makeTempDir();
		const res = buildSmartDashboard({
			todayIso,
			state,
			metricsByCourse,
			sessions: [],
			sessionMap: new Map(),
			getSession: () => null,
			digestCache: new PracticeDigestCache(dir),
			externalSync: new ExternalSyncReader(dir),
		});

		assert.equal(res.summary.secureCount, 0);
		assert.equal(res.summary.totalTrackableCount, 17);
		assert.match(res.summary.text, /0\/17 biztos/);
	});
});

describe("v4.7.1 D4 & D6: Manual understood filter (H2) & temporal mistake scoping in FSRS replay (H4)", () => {
	it("D4-unit (H2): manually understood topic (order 0, 0 chats) does NOT displace not_started topic (order 1) in newMaterialRows", () => {
		const todayIso = "2026-06-01";
		const course: Course = {
			id: "c-h2",
			name: "Algorithms",
			color: "#3b82f6",
			examDate: "2026-06-15",
			bufferDays: 2,
			dailyTarget: 1,
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-01T08:00:00.000Z",
		};
		const topicA: Topic = {
			id: "t-understood",
			courseId: course.id,
			order: 0,
			title: "Topic A (Understood)",
			status: "understood",
			confidence: 9,
			notes: "",
			lastReviewedAt: null,
			linkedSessionIds: [],
			linkedNodeIds: [],
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-01T08:00:00.000Z",
		};
		const topicB: Topic = {
			id: "t-unstarted",
			courseId: course.id,
			order: 1,
			title: "Topic B (Not Started)",
			status: "not_started",
			confidence: 1,
			notes: "",
			lastReviewedAt: null,
			linkedSessionIds: [],
			linkedNodeIds: [],
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-01T08:00:00.000Z",
		};
		const state: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [course],
			topics: [topicA, topicB],
			proposals: [],
			practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
		};
		const metricsByCourse = {
			[course.id]: calculateCourseMetrics(course, [topicA, topicB], todayIso),
		};
		assert.equal(metricsByCourse[course.id]!.dailyQuota, 1);

		const dir = makeTempDir();
		const res = buildSmartDashboard({
			todayIso,
			state,
			metricsByCourse,
			sessions: [],
			sessionMap: new Map(),
			getSession: () => null,
			digestCache: new PracticeDigestCache(dir),
			externalSync: new ExternalSyncReader(dir),
		});

		assert.equal(isNewMaterialCandidateTopic(topicA, { lifecycle: "unstarted" }), false);
		assert.equal(isNewMaterialCandidateTopic(topicB, { lifecycle: "unstarted" }), true);
		assert.equal(isNewMaterialCandidateTopic(topicB, { lifecycle: "practiced" }), false);
		assert.equal(res.newMaterialRows.length, 1);
		assert.equal(
			res.newMaterialRows[0]!.targetKey,
			"topic:t-unstarted",
			"Manual understood topic must not steal newMaterialRows slot from not_started topic",
		);
	});

	it("D6 (H4): new Mistracker mistake on day 3 does NOT retroactively downgrade day 1 Easy(4) FSRS stability", () => {
		const learningDir = makeTempDir();
		const dataDir = path.join(learningDir, "plugins", "exam-planner", "data");
		fs.mkdirSync(dataDir, { recursive: true });

		const course: Course = {
			id: "c-h4",
			name: "Algorithms",
			color: "#3b82f6",
			examDate: "2026-06-30",
			bufferDays: 2,
			dailyTarget: 2,
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-01T08:00:00.000Z",
		};
		const topic: Topic = {
			id: "t-h4",
			courseId: course.id,
			order: 0,
			title: "Dynamic Programming",
			status: "in_progress",
			confidence: 6,
			notes: "",
			lastReviewedAt: null,
			linkedSessionIds: ["chat-day1", "chat-day3"],
			linkedNodeIds: [],
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-01T08:00:00.000Z",
		};
		const state: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [course],
			topics: [topic],
			proposals: [],
			practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
		};
		const metricsByCourse = {
			[course.id]: calculateCourseMetrics(course, [topic], "2026-06-03"),
		};

		const makePureSolvedChat = (chatId: string, dayIso: string, tsBase: number): ChatRecord => ({
			id: chatId,
			title: `${course.name} — ${topic.title}`,
			createdAt: `${dayIso}T10:00:00.000Z`,
			updatedAt: `${dayIso}T10:15:00.000Z`,
			kind: "practice",
			messages: [
				{
					id: `${chatId}-p1`,
					role: "assistant",
					timestamp: tsBase,
					content: [{ type: "toolCall", id: `${chatId}-pose1`, name: "problem", arguments: { statement: "Q1", mode: "discrimination" } }],
				},
				{
					id: `${chatId}-pr1`,
					role: "toolResult",
					toolCallId: `${chatId}-pose1`,
					toolName: "problem",
					timestamp: tsBase + 10_000,
					isError: false,
					content: [{ type: "text", text: "ok" }],
				},
				{
					id: `${chatId}-cc1`,
					role: "assistant",
					timestamp: tsBase + 50_000,
					content: [
						{
							type: "toolCall",
							id: `${chatId}-conc1`,
							name: "conclude",
							arguments: { outcome: "solved", rung: null, missClass: null, retest: false, verdict: "correct" },
						},
					],
				},
				{
					id: `${chatId}-c1`,
					role: "toolResult",
					toolCallId: `${chatId}-conc1`,
					toolName: "conclude",
					timestamp: tsBase + 60_000,
					isError: false,
					content: [{ type: "text", text: "ok" }],
				},
				{
					id: `${chatId}-p2`,
					role: "assistant",
					timestamp: tsBase + 120_000,
					content: [{ type: "toolCall", id: `${chatId}-pose2`, name: "problem", arguments: { statement: "Q2", mode: "discrimination" } }],
				},
				{
					id: `${chatId}-pr2`,
					role: "toolResult",
					toolCallId: `${chatId}-pose2`,
					toolName: "problem",
					timestamp: tsBase + 130_000,
					isError: false,
					content: [{ type: "text", text: "ok" }],
				},
				{
					id: `${chatId}-cc2`,
					role: "assistant",
					timestamp: tsBase + 170_000,
					content: [
						{
							type: "toolCall",
							id: `${chatId}-conc2`,
							name: "conclude",
							arguments: { outcome: "solved", rung: null, missClass: null, retest: false, verdict: "correct" },
						},
					],
				},
				{
					id: `${chatId}-c2`,
					role: "toolResult",
					toolCallId: `${chatId}-conc2`,
					toolName: "conclude",
					timestamp: tsBase + 180_000,
					isError: false,
					content: [{ type: "text", text: "ok" }],
				},
			],
		} as unknown as ChatRecord);

		const day1Ts = Date.parse("2026-06-01T10:00:00.000Z");
		const day3Ts = Date.parse("2026-06-03T12:00:00.000Z");
		const chat1 = makePureSolvedChat("chat-day1", "2026-06-01", day1Ts);
		const chat3 = makePureSolvedChat("chat-day3", "2026-06-03", day3Ts);

		const listOnlyDay1: ChatListItem[] = [
			{ id: chat1.id, title: chat1.title, createdAt: chat1.createdAt, updatedAt: chat1.updatedAt, messageCount: chat1.messages.length, kind: "practice" } as ChatListItem,
		];
		const mapOnlyDay1 = new Map(listOnlyDay1.map((s) => [s.id, s]));

		// Log an active Mistracker entry on Day 3 (2026-06-03)
		writeJson(path.join(learningDir, "plugins", "mistracker", "data", "mistracker.json"), {
			version: 2,
			revision: 1,
			entries: {
				"mt-day3": {
					id: "mt-day3",
					status: "saved",
					chatId: "chat-day3",
					subject: "Algorithms",
					concept: "Dynamic Programming",
					cause: "Mix-up",
					whyHappened: "Forgot base case",
					howToAvoid: "Check base case first",
					createdAt: "2026-06-03T10:00:00.000Z",
				},
			},
		});

		// Evaluate on Day 3 with ONLY Day 1 practice digests: Day 1 MUST stay Easy(4) -> stability ~ 8.2956 (NOT ~ 2.3065!)
		const resDay1Only = buildSmartDashboard({
			todayIso: "2026-06-03",
			state,
			metricsByCourse,
			sessions: listOnlyDay1,
			sessionMap: mapOnlyDay1,
			getSession: (id) => (id === chat1.id ? chat1 : null),
			digestCache: new PracticeDigestCache(dataDir),
			externalSync: new ExternalSyncReader(learningDir),
		});
		const proj1 = resDay1Only.projectionsByKey["topic:t-h4"]!;
		assert.equal(proj1.activeMistakeCount, 1, "Today's activeMistakeCount must still reflect day 3 mistake");
		assert.ok(
			proj1.stability > 7.5,
			`Day 1 Easy(4) stability must stay ~8.2956 even after day 3 mistake (got ${proj1.stability})`,
		);

		// Now add Day 3 pure-solved practice: Day 3 IS capped at Good(3) because mistake occurred on Day 3
		const listBoth: ChatListItem[] = [
			...listOnlyDay1,
			{ id: chat3.id, title: chat3.title, createdAt: chat3.createdAt, updatedAt: chat3.updatedAt, messageCount: chat3.messages.length, kind: "practice" } as ChatListItem,
		];
		const mapBoth = new Map(listBoth.map((s) => [s.id, s]));
		const resWithDay3 = buildSmartDashboard({
			todayIso: "2026-06-03",
			state,
			metricsByCourse,
			sessions: listBoth,
			sessionMap: mapBoth,
			getSession: (id) => (id === chat1.id ? chat1 : id === chat3.id ? chat3 : null),
			digestCache: new PracticeDigestCache(dataDir),
			externalSync: new ExternalSyncReader(learningDir),
		});
		// Compare against a clean control with NO mistake on Day 3 -> Day 3 Easy(4) would yield strictly higher stability than Good(3)
		const cleanDir = makeTempDir();
		const cleanDataDir = path.join(cleanDir, "plugins", "exam-planner", "data");
		fs.mkdirSync(cleanDataDir, { recursive: true });
		const resNoMistake = buildSmartDashboard({
			todayIso: "2026-06-03",
			state,
			metricsByCourse,
			sessions: listBoth,
			sessionMap: mapBoth,
			getSession: (id) => (id === chat1.id ? chat1 : id === chat3.id ? chat3 : null),
			digestCache: new PracticeDigestCache(cleanDataDir),
			externalSync: new ExternalSyncReader(cleanDir),
		});
		const projDay3WithMistake = resWithDay3.projectionsByKey["topic:t-h4"]!;
		const projDay3Clean = resNoMistake.projectionsByKey["topic:t-h4"]!;
		assert.equal(projDay3WithMistake.activeMistakeCount, 1);
		assert.ok(
			projDay3WithMistake.stability < projDay3Clean.stability,
			`Same-day mistake must cap Day 3 rating at Good(3) (withMistake=${projDay3WithMistake.stability} < clean=${projDay3Clean.stability})`,
		);
	});

	it("v4.10.4: prepare-smart-practice-launch sets skipProbing: true ONLY for Sprint Teach (never Practice or Normal Teach)", async () => {
		const learningDir = makeTempDir();
		const dataDir = path.join(learningDir, "plugins", "exam-planner", "data");
		fs.mkdirSync(dataDir, { recursive: true });
		const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abortController = new AbortController();
		const ctx = {
			manifest: {
				apiVersion: 1,
				id: "exam-planner",
				name: "Vizsgatervező",
				version: "4.10.4",
				minAppVersion: "0.7.0",
				main: "main.js",
				backend: "backend.cjs",
			} as PluginManifest,
			directory: dataDir,
			dataDirectory: dataDir,
			signal: abortController.signal,
			cleanup: () => undefined,
			learning: {
				directory: learningDir,
				listSessions: () => [],
				getSession: () => null,
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
				readGraphFile: () => {
					throw new Error("unused");
				},
			},
			inference: {
				catalog: async () => ({ providers: [], defaultProvider: null, defaultModel: null }),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle(name: string, fn: (input: unknown) => unknown | Promise<unknown>) {
				handlers.set(name, fn);
				return () => handlers.delete(name);
			},
			events: {
				on: () => () => undefined,
				emit: () => undefined,
			},
		} as unknown as PluginBackendContext;

		const dispose = activate(ctx);
		const call = async <T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> =>
			(await handlers.get(name)!(input)) as T;
		try {
			const cSprint = await call("save-course", {
				name: "Algoritmusok",
				color: "#2563eb",
				examDate: "2026-06-25",
				learningPace: "sprint",
				todayIso: "2026-06-01",
			});
			const sprintCourseId = cSprint.state.courses[0]!.id;
			const tSprint = await call("save-topic", {
				courseId: sprintCourseId,
				title: "Dinamikus programozás",
				todayIso: "2026-06-01",
			});
			const sprintTopicId = tSprint.state.topics[0]!.id;

			const cNormal = await call("save-course", {
				name: "Adatbázisok",
				color: "#16a34a",
				examDate: "2026-06-28",
				learningPace: "normal",
				todayIso: "2026-06-01",
			});
			const normalCourseId = cNormal.state.courses.find((c) => c.name === "Adatbázisok")!.id;
			const tNormal = await call("save-topic", {
				courseId: normalCourseId,
				title: "Tranzakciókezelés",
				todayIso: "2026-06-01",
			});
			const normalTopicId = tNormal.state.topics.find((t) => t.courseId === normalCourseId)!.id;

			const sprintTeach = await call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: sprintTopicId },
				sessionKind: "teach",
				todayIso: "2026-06-01",
			});
			assert.equal(sprintTeach.skipProbing, true);

			const sprintPractice = await call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: sprintTopicId },
				sessionKind: "practice",
				todayIso: "2026-06-01",
			});
			assert.equal(sprintPractice.skipProbing, undefined);

			const normalTeach = await call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: normalTopicId },
				sessionKind: "teach",
				todayIso: "2026-06-01",
			});
			assert.equal(normalTeach.skipProbing, undefined);

			const normalPractice = await call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: normalTopicId },
				sessionKind: "practice",
				todayIso: "2026-06-01",
			});
			assert.equal(normalPractice.skipProbing, undefined);
		} finally {
			dispose?.();
			abortController.abort();
		}
	});

	it("v4.10.5 E2E: aborted launch-only Teach chat stays unstarted (excluded from heroPracticeRows, kept in newMaterialRows) until learner engages", async () => {
		const learningDir = makeTempDir();
		const dataDir = path.join(learningDir, "plugins", "exam-planner", "data");
		fs.mkdirSync(dataDir, { recursive: true });

		const baseTs = new Date(2026, 5, 1, 10, 0, 0).getTime(); // 2026-06-01 10:00 (yesterday relative to 2026-06-02)
		const min = 60_000;

		const chatAbortedId = "teach-aborted-e2e";
		const chatEngagedId = "teach-engaged-e2e";

		let abortedMessages: unknown[] = [
			{ id: "a1", role: "user", content: "Vizsgafelkészülés — Analízis\nTéma: Határérték", timestamp: baseTs },
			{ id: "a2", role: "custom", customType: "probe-skipped", content: "Skip probe", display: true, details: { atStart: true }, timestamp: baseTs + 1000 },
			{ id: "a3", role: "assistant", content: [{ type: "toolCall", id: "tc1", name: "exam_planner_get_context", arguments: {} }], timestamp: baseTs + 2000 },
			{ id: "a4", role: "toolResult", toolCallId: "tc1", toolName: "exam_planner_get_context", content: [{ type: "text", text: "{}" }], isError: false, timestamp: baseTs + 3000 },
			{ id: "a5", role: "assistant", content: [{ type: "toolCall", id: "tc2", name: "plan_init", arguments: { mermaid: "graph TD\n a[Alap]" } }], timestamp: baseTs + 4000 },
			{ id: "a6", role: "toolResult", toolCallId: "tc2", toolName: "plan_init", content: [{ type: "text", text: '{"ok":true}' }], isError: false, timestamp: baseTs + 5000 },
			{ id: "a7", role: "custom", customType: "plan-block", content: "", display: true, details: { planCallId: "tc2" }, timestamp: baseTs + 6000 },
			{ id: "a8", role: "assistant", content: [{ type: "text", text: "Mehetünk így?" }], timestamp: baseTs + 7000 },
		];
		let abortedUpdatedAt = "2026-06-01T10:01:00.000Z";

		const engagedMessages: unknown[] = [
			{ id: "e1", role: "user", content: "Vizsgafelkészülés — Analízis\nTéma: Folytonosság", timestamp: baseTs },
			{ id: "e2", role: "assistant", content: [{ type: "text", text: "Kezdjük!" }], timestamp: baseTs + min },
			{ id: "e3", role: "user", content: "Rendben, mehet!", timestamp: baseTs + 2 * min },
			{ id: "e4", role: "assistant", content: [{ type: "text", text: "Első definíció..." }], timestamp: baseTs + 4 * min },
		];

		const listSessions = (): ChatListItem[] => [
			{
				id: chatAbortedId,
				title: "Analízis — Határérték",
				createdAt: "2026-06-01T10:00:00.000Z",
				updatedAt: abortedUpdatedAt,
				kind: "teach",
				messageCount: abortedMessages.length,
				phase: "plan",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
			{
				id: chatEngagedId,
				title: "Analízis — Folytonosság",
				createdAt: "2026-06-01T10:00:00.000Z",
				updatedAt: "2026-06-01T10:05:00.000Z",
				kind: "teach",
				messageCount: engagedMessages.length,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];

		const getSession = (id: string): ChatRecord | null => {
			if (id === chatAbortedId) {
				return {
					id,
					title: "Analízis — Határérték",
					kind: "teach",
					createdAt: "2026-06-01T10:00:00.000Z",
					updatedAt: abortedUpdatedAt,
					messages: abortedMessages,
				} as unknown as ChatRecord;
			}
			if (id === chatEngagedId) {
				return {
					id,
					title: "Analízis — Folytonosság",
					kind: "teach",
					createdAt: "2026-06-01T10:00:00.000Z",
					updatedAt: "2026-06-01T10:05:00.000Z",
					messages: engagedMessages,
				} as unknown as ChatRecord;
			}
			return null;
		};

		const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const listeners = new Set<(event: Record<string, unknown>) => void>();
		const stateChangedResolvers: Array<() => void> = [];
		const waitForStateChanged = () => {
			let timer: ReturnType<typeof setTimeout>;
			let resolver: () => void;
			const promise = new Promise<void>((resolve, reject) => {
				timer = setTimeout(() => reject(new Error("Timed out waiting for telemetry hydration state-changed")), 2000);
				resolver = () => {
					clearTimeout(timer);
					resolve();
				};
				stateChangedResolvers.push(resolver);
			});
			const cancel = () => {
				clearTimeout(timer);
				const idx = stateChangedResolvers.indexOf(resolver);
				if (idx !== -1) stateChangedResolvers.splice(idx, 1);
			};
			return { promise, cancel };
		};

		const abortController = new AbortController();
		const ctx = {
			manifest: {
				apiVersion: 1,
				id: "exam-planner",
				name: "Vizsgatervező",
				version: "4.10.5",
				minAppVersion: "0.7.0",
				main: "main.js",
				backend: "backend.cjs",
			} as PluginManifest,
			directory: dataDir,
			dataDirectory: dataDir,
			signal: abortController.signal,
			cleanup: () => undefined,
			learning: {
				directory: learningDir,
				listSessions,
				getSession,
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
				readGraphFile: () => {
					throw new Error("unused");
				},
			},
			inference: {
				catalog: async () => ({ providers: [], defaultProvider: null, defaultModel: null }),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle(name: string, fn: (input: unknown) => unknown | Promise<unknown>) {
				handlers.set(name, fn);
				return () => handlers.delete(name);
			},
			events: {
				on(fn: (event: Record<string, unknown>) => void) {
					listeners.add(fn);
					return () => listeners.delete(fn);
				},
				emit(type: string) {
					if (type === "state-changed") {
						while (stateChangedResolvers.length > 0) {
							stateChangedResolvers.shift()!();
						}
					}
				},
			},
		} as unknown as PluginBackendContext;

		const dispose = activate(ctx);
		const call = async <T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> =>
			(await handlers.get(name)!(input)) as T;
		try {
			const cRes = await call("save-course", {
				name: "Analízis",
				color: "#2563eb",
				examDate: "2026-06-25",
				todayIso: "2026-06-02",
			});
			const courseId = cRes.state.courses[0]!.id;
			const t1Res = await call("save-topic", {
				courseId,
				title: "Határérték",
				todayIso: "2026-06-02",
			});
			const topicAbortedId = t1Res.state.topics[0]!.id;
			const t2Res = await call("save-topic", {
				courseId,
				title: "Folytonosság",
				todayIso: "2026-06-02",
			});
			const topicEngagedId = t2Res.state.topics.find((t) => t.title === "Folytonosság")!.id;
			const t3Res = await call("save-topic", {
				courseId,
				title: "Differenciálhatóság",
				status: "not_started",
				linkedSessionIds: [chatAbortedId],
				todayIso: "2026-06-02",
			});
			const topicNotStartedAbortedId = t3Res.state.topics.find((t) => t.title === "Differenciálhatóság")!.id;

			const getHydratedState = async (todayIso: string): Promise<PlannerSnapshot> => {
				for (let attempt = 0; attempt < 6; attempt += 1) {
					const waiter = waitForStateChanged();
					const s = await call<PlannerSnapshot>("get-state", { todayIso });
					if (!s.adaptiveRoadmap.hydratingTelemetry) {
						waiter.cancel();
						return s;
					}
					await waiter.promise;
				}
				return call<PlannerSnapshot>("get-state", { todayIso });
			};

			await call("link-topic-session", { topicId: topicAbortedId, chatId: chatAbortedId, todayIso: "2026-06-02" });
			await call("link-topic-session", { topicId: topicEngagedId, chatId: chatEngagedId, todayIso: "2026-06-02" });

			const snap = await getHydratedState("2026-06-02");
			const abortedKey = `topic:${topicAbortedId}`;
			const engagedKey = `topic:${topicEngagedId}`;

			const abortedProj = snap.smartDashboard.projectionsByKey[abortedKey]!;
			const engagedProj = snap.smartDashboard.projectionsByKey[engagedKey]!;

			assert.equal(abortedProj.lifecycle, "unstarted", "Aborted launch-only Teach chat must stay unstarted even with autoStatusOnLaunch");
			assert.equal(abortedProj.dueToday, false, "Aborted launch-only Teach chat must NOT be dueToday");
			assert.equal(abortedProj.lastTeachDay, null, "Aborted launch-only Teach chat must NOT set lastTeachDay");
			assert.equal(abortedProj.evidence.level, "none", "Aborted launch-only Teach chat must have evidence 'none'");
			assert.equal(
				snap.smartDashboard.heroPracticeRows.some((r) => r.targetKey === abortedKey) ||
					(snap.smartDashboard.heroColdCheckRows ?? []).some((r) => r.targetKey === abortedKey),
				false,
				"Aborted topic must NOT appear in Ma javasolt gyakorlások or Hideg Próba",
			);
			assert.equal(
				snap.smartDashboard.newMaterialRows.some((r) => r.targetKey === abortedKey),
				true,
				"Aborted topic MUST remain in Új anyag tanulása",
			);

			assert.equal(engagedProj.lifecycle, "unpracticed", "Engaged Teach chat must become unpracticed");
			assert.equal(engagedProj.dueToday, true, "Engaged Teach chat from yesterday must be dueToday");
			assert.equal(
				(snap.smartDashboard.heroColdCheckRows ?? []).some((r) => r.targetKey === engagedKey),
				true,
				"Engaged first-practice manual topic MUST appear in heroColdCheckRows",
			);
			assert.equal(
				snap.smartDashboard.newMaterialRows.some((r) => r.targetKey === engagedKey),
				false,
				"Engaged topic must NOT remain in Új anyag tanulása",
			);

			// Live signals: aborted topic must NOT trigger needsPracticeHint or studiedTopicsCount (only engaged topic counts)
			assert.equal(
				snap.enrichmentsByTopic[topicAbortedId]?.live.teachSessionCount,
				1,
				"Raw linked teachSessionCount stays 1 for metadata",
			);
			assert.equal(
				snap.enrichmentsByTopic[topicAbortedId]?.live.needsPracticeHint,
				false,
				"Aborted launch-only Teach chat must NOT trigger needsPracticeHint",
			);
			assert.equal(
				snap.enrichmentsByTopic[topicEngagedId]?.live.needsPracticeHint,
				true,
				"Engaged Teach chat without practice MUST trigger needsPracticeHint",
			);
			assert.equal(
				snap.liveSummaryByCourse[courseId]?.studiedTopicsCount,
				1,
				"liveSummaryByCourse.studiedTopicsCount must count only genuinely engaged topics (not aborted ones)",
			);

			const mockMeta = await call<CourseMockMetadataResult>("get-course-mock-metadata", {
				courseId,
				todayIso: "2026-06-02",
			});
			assert.equal(
				mockMeta.topics.find((t) => t.topicId === topicNotStartedAbortedId)?.hasStudyActivity,
				false,
				"not_started topic with only aborted Teach chat must NOT have hasStudyActivity in Course Mock metadata",
			);
			assert.equal(
				mockMeta.topics.find((t) => t.topicId === topicEngagedId)?.hasStudyActivity,
				true,
				"Engaged Teach chat MUST mark topic as studied in Course Mock metadata",
			);

			// Now learner returns and replies in the previously aborted chat -> turn-settled invalidates cache -> flips to unpracticed!
			abortedMessages = [
				...abortedMessages,
				{ id: "a9", role: "user", content: "Igen, mehetünk!", timestamp: baseTs + 120_000 },
			];
			abortedUpdatedAt = "2026-06-01T10:03:00.000Z";
			for (const fn of listeners) {
				fn({ type: "turn-settled", chatId: chatAbortedId });
			}
			const afterReplySnap = await getHydratedState("2026-06-02");
			assert.equal(afterReplySnap.smartDashboard.projectionsByKey[abortedKey]?.lifecycle, "unpracticed");
			assert.equal(afterReplySnap.smartDashboard.projectionsByKey[abortedKey]?.dueToday, true);
			assert.equal(
				(afterReplySnap.smartDashboard.heroColdCheckRows ?? []).some((r) => r.targetKey === abortedKey),
				true,
			);
			assert.equal(
				afterReplySnap.smartDashboard.newMaterialRows.some((r) => r.targetKey === abortedKey),
				false,
			);
			assert.equal(
				afterReplySnap.enrichmentsByTopic[topicAbortedId]?.live.needsPracticeHint,
				true,
				"Once learner engages, needsPracticeHint flips to true",
			);
			assert.equal(
				afterReplySnap.liveSummaryByCourse[courseId]?.studiedTopicsCount,
				3,
				"Once learner engages in chatAbortedId, all linked topics count as studied",
			);
		} finally {
			dispose?.();
			abortController.abort();
		}
	});

	it("v4.10.5: buildSmartDashboard fail-open, mixed engaged+aborted lastTeachDay, and Learning Path (synced + inherited) Teach engagement filtering", () => {
		assert.equal(isEngagedTeachSession("c1", undefined), true);
		assert.equal(isEngagedTeachSession("c1", new Map()), true);
		assert.equal(isEngagedTeachSession("c1", new Map([["c1", true]])), true);
		assert.equal(isEngagedTeachSession("c1", new Map([["c1", false]])), false);

		const learningDir = makeTempDir();
		const dataDir = path.join(learningDir, "plugins", "exam-planner", "data");
		const lpDir = path.join(learningDir, "plugins", "learning-path", "data", "paths");
		fs.mkdirSync(dataDir, { recursive: true });
		fs.mkdirSync(lpDir, { recursive: true });

		// Standalone synced Learning Path + linked Learning Path (inherited matched topic + inherited fallback node)
		fs.writeFileSync(
			path.join(lpDir, "lp-standalone.json"),
			JSON.stringify({
				schemaVersion: 1,
				revision: 1,
				path: {
					id: "lp-standalone",
					title: "Különálló Útvonal",
					goal: "Cél",
					modules: [
						{
							id: "m1",
							title: "Modul 1",
							nodes: [
								{
									id: "n-aborted",
									title: "Megszakított csomópont",
									goal: "G",
									progression: "unstarted",
									childSessions: [{ chatId: "chat-lp-aborted", kind: "teaching" }],
									errors: [],
								},
								{
									id: "n-engaged",
									title: "Valódi csomópont",
									goal: "G",
									progression: "unstarted",
									childSessions: [{ chatId: "chat-lp-engaged", kind: "teaching" }],
									errors: [],
								},
							],
						},
					],
				},
			}),
			"utf8",
		);
		fs.writeFileSync(
			path.join(lpDir, "lp-linked.json"),
			JSON.stringify({
				schemaVersion: 1,
				revision: 1,
				path: {
					id: "lp-linked",
					title: "Összekapcsolt Útvonal",
					goal: "Cél",
					modules: [
						{
							id: "ml1",
							title: "Modul L",
							nodes: [
								{
									id: "nl-matched",
									title: "Örökölt tétel",
									goal: "G",
									progression: "unstarted",
									childSessions: [{ chatId: "chat-inh-aborted", kind: "teaching" }],
									errors: [],
								},
								{
									id: "nl-fallback",
									title: "Fallback csomópont",
									goal: "G",
									progression: "unstarted",
									childSessions: [{ chatId: "chat-fb-aborted", kind: "teaching" }],
									errors: [],
								},
							],
						},
					],
				},
			}),
			"utf8",
		);

		const course: Course = {
			id: "c-mix",
			name: "Lineáris algebra",
			color: "#2563eb",
			examDate: "2026-06-25",
			bufferDays: 3,
			dailyTarget: 2,
			linkedPathId: "lp-linked",
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-01T00:00:00.000Z",
		};
		const topics: Topic[] = [
			{
				id: "t-mixed",
				courseId: "c-mix",
				title: "Vektorterek",
				status: "not_started",
				confidence: 1,
				notes: "",
				order: 0,
				linkedSessionIds: ["chat-old-engaged", "chat-today-aborted"],
				linkedNodeIds: [],
				lastReviewedAt: null,
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-05-01T00:00:00.000Z",
			},
			{
				id: "t-inherited",
				courseId: "c-mix",
				title: "Örökölt tétel",
				status: "not_started",
				confidence: 1,
				notes: "",
				order: 1,
				linkedSessionIds: [],
				linkedNodeIds: [],
				lastReviewedAt: null,
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-05-01T00:00:00.000Z",
			},
		];
		const state: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [course],
			topics,
			proposals: [],
			pathConfigs: {
				"lp-standalone": { examDate: "2026-06-25", bufferDays: 3, dailyTarget: 2, hidden: false, color: "#16a34a" },
			},
		};
		const makeChat = (id: string, updatedAt: string): ChatListItem => ({
			id,
			title: id,
			createdAt: updatedAt,
			updatedAt,
			kind: "teach",
			messageCount: 3,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		});
		const sessions: ChatListItem[] = [
			makeChat("chat-old-engaged", "2026-05-30T10:00:00.000Z"),
			makeChat("chat-today-aborted", "2026-06-02T09:00:00.000Z"),
			makeChat("chat-lp-aborted", "2026-06-01T10:00:00.000Z"),
			makeChat("chat-lp-engaged", "2026-06-01T10:00:00.000Z"),
			makeChat("chat-inh-aborted", "2026-06-01T10:00:00.000Z"),
			makeChat("chat-fb-aborted", "2026-06-01T10:00:00.000Z"),
		];
		const sessionMap = new Map(sessions.map((s) => [s.id, s]));
		const metricsByCourse = { "c-mix": calculateCourseMetrics(course, topics, "2026-06-02") };

		const engagementMap = new Map<string, boolean>([
			["chat-old-engaged", true],
			["chat-today-aborted", false],
			["chat-lp-aborted", false],
			["chat-lp-engaged", true],
			["chat-inh-aborted", false],
			["chat-fb-aborted", false],
		]);

		const filtered = buildSmartDashboard({
			state,
			todayIso: "2026-06-02",
			sessions,
			sessionMap,
			metricsByCourse,
			getSession: () => null,
			digestCache: new PracticeDigestCache(dataDir),
			externalSync: new ExternalSyncReader(learningDir),
			teachEngagementByChatId: engagementMap,
		});

		// Mixed topic: engaged 3 days ago + aborted today -> stays unpracticed with lastTeachDay = 2026-05-30 (NOT overwritten by aborted today!)
		assert.equal(filtered.projectionsByKey["topic:t-mixed"]?.lifecycle, "unpracticed");
		assert.equal(filtered.projectionsByKey["topic:t-mixed"]?.lastTeachDay, "2026-05-30");

		// Inherited matched topic with only aborted LP childSession -> stays unstarted
		assert.equal(filtered.projectionsByKey["topic:t-inherited"]?.lifecycle, "unstarted");
		assert.equal(filtered.projectionsByKey["topic:t-inherited"]?.dueToday, false);

		// Inherited fallback node with only aborted LP childSession -> stays unstarted
		assert.equal(filtered.projectionsByKey["lp:lp-linked:nl-fallback"]?.lifecycle, "unstarted");
		assert.equal(filtered.projectionsByKey["lp:lp-linked:nl-fallback"]?.dueToday, false);

		// Standalone synced Learning Path: aborted node stays unstarted, engaged node becomes unpracticed + dueToday
		assert.equal(filtered.projectionsByKey["lp:lp-standalone:n-aborted"]?.lifecycle, "unstarted");
		assert.equal(filtered.projectionsByKey["lp:lp-standalone:n-aborted"]?.dueToday, false);
		assert.equal(filtered.projectionsByKey["lp:lp-standalone:n-engaged"]?.lifecycle, "unpracticed");
		assert.equal(filtered.projectionsByKey["lp:lp-standalone:n-engaged"]?.dueToday, true);

		// Fail-open when teachEngagementByChatId is omitted -> legacy behavior preserved
		const failOpen = buildSmartDashboard({
			state,
			todayIso: "2026-06-02",
			sessions,
			sessionMap,
			metricsByCourse,
			getSession: () => null,
			digestCache: new PracticeDigestCache(dataDir),
			externalSync: new ExternalSyncReader(learningDir),
		});
		assert.equal(failOpen.projectionsByKey["topic:t-inherited"]?.lifecycle, "unpracticed");
		assert.equal(failOpen.projectionsByKey["lp:lp-standalone:n-aborted"]?.lifecycle, "unpracticed");
		assert.equal(failOpen.projectionsByKey["topic:t-mixed"]?.lastTeachDay, "2026-06-02");
	});
});
