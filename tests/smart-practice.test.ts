import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ChatListItem, ChatRecord, GraphNode, GraphSnapshot, PluginBackendContext, PluginManifest } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { launchSmartSession, type FetchLike, type StorageLike } from "../src/session-launcher.ts";
import type { PlannerSnapshot } from "../src/types.ts";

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
