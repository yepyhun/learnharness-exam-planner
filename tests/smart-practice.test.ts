import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ChatListItem, ChatRecord, GraphNode, GraphSnapshot, PluginBackendContext, PluginManifest } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { ExternalSyncReader } from "../src/external-sync.ts";
import { calculateCourseMetrics } from "../src/planner.ts";
import { PracticeDigestCache } from "../src/practice-extractor.ts";
import { launchSmartSession, type FetchLike, type StorageLike } from "../src/session-launcher.ts";
import { buildSmartDashboard } from "../src/smart-practice.ts";
import type { Course, ExamPlannerState, PlannerSnapshot, Topic } from "../src/types.ts";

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
