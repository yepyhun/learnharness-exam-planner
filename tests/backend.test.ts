import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
	ChatListItem,
	ChatRecord,
	GraphNode,
	GraphSnapshot,
	PluginBackendContext,
	PluginFrontendContext,
	PluginManifest,
	PluginToolContext,
	PluginTools,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { openCourseMockDialog } from "../src/course-mock-dialog.ts";
import { launchTopicSession, type StorageLike } from "../src/session-launcher.ts";
import { registerExamPlannerSettings } from "../src/settings.ts";
import { BACKUP_FORMAT, type MomentumSnapshot, type PlannerSnapshot } from "../src/types.ts";
import { mountPlannerView } from "../src/view.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-planner-backend-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

type RegisteredTool = ReturnType<PluginTools["create"]>[number];

interface MockHarness {
	ctx: PluginBackendContext;
	handlers: Map<string, (input: unknown) => unknown | Promise<unknown>>;
	emitted: Array<{ topic: string; data: unknown }>;
	abortController: AbortController;
	call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T>;
	createTools(toolCtx: PluginToolContext): RegisteredTool[];
}

function createBackendHarness(options: {
	dataDirectory: string;
	sessions?: ChatListItem[];
	sessionRecords?: Record<string, ChatRecord>;
	graph?: GraphSnapshot;
}): MockHarness {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const toolFactories: Array<PluginTools["create"]> = [];
	const abortController = new AbortController();

	const defaultProp: GraphNode = {
		id: "n_prop1",
		name: "Spektráltétel",
		statement: "Minden valós szimmetrikus mátrix ortogonálisan diagonalizálható.",
		aliases: [],
		createdAt: "2026-05-01T00:00:00.000Z",
		provenance: [{ chatId: "chat-1", messageId: "m-1" }],
	};
	const derivedArgNode: GraphNode = {
		id: "arg_implication_99",
		name: "Derived implication",
		statement: "Derived multi-premise node — MUST NEVER APPEAR",
		aliases: [],
		createdAt: "2026-05-01T00:00:00.000Z",
		provenance: [{ chatId: "chat-1", messageId: "m-2" }],
	};

	const graph: GraphSnapshot = options.graph ?? {
		nodes: [defaultProp, derivedArgNode],
		propositions: [defaultProp],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [],
		sessions: { "chat-1": "Lineáris algebra gyakorlat" },
		fileSources: {},
		nodeSessions: {
			n_prop1: ["chat-1"],
			arg_implication_99: ["chat-1"],
		},
		clusters: [],
	};

	const sessions: ChatListItem[] = options.sessions ?? [
		{
			id: "chat-1",
			title: "Lineáris algebra gyakorlat",
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-02T10:00:00.000Z",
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
		version: "1.0.0",
		minAppVersion: "0.7.0",
		main: "main.js",
		backend: "backend.cjs",
		styles: "styles.css",
	};

	const ctx = {
		manifest,
		directory: options.dataDirectory,
		dataDirectory: options.dataDirectory,
		signal: abortController.signal,
		cleanup: () => undefined,
		learning: {
			directory: options.dataDirectory,
			listSessions: () => sessions,
			getSession: (id: string) => options.sessionRecords?.[id] ?? null,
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
		registerTools(reg: PluginTools) {
			toolFactories.push(reg.create);
			return () => {
				const idx = toolFactories.indexOf(reg.create);
				if (idx !== -1) toolFactories.splice(idx, 1);
			};
		},
		handle(name: string, handler: (input: unknown) => unknown | Promise<unknown>) {
			if (handlers.has(name)) throw new Error(`Duplicate handler ${name}`);
			handlers.set(name, handler);
			return () => {
				handlers.delete(name);
			};
		},
		events: {
			on: () => () => undefined,
			emit(topic: string, data?: unknown) {
				if (abortController.signal.aborted) return;
				emitted.push({ topic, data });
			},
		},
	} as unknown as PluginBackendContext;

	return {
		ctx,
		handlers,
		emitted,
		abortController,
		async call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> {
			const h = handlers.get(name);
			if (!h) throw new Error(`Missing handler: ${name}`);
			return (await h(input)) as T;
		},
		createTools(toolCtx: PluginToolContext): RegisteredTool[] {
			return toolFactories.flatMap((factory) => factory(toolCtx));
		},
	};
}

describe("EARS-3, EARS-4, EARS-5: Backend RPC, enqueue sorosítás, propositions-only, merge limitek", () => {
	it("65 tételes bulk-add-topics atomikusan menti a tételeket és helyes sorszámot ad", async () => {
		const dir = makeTempDir();
		const harness = createBackendHarness({ dataDirectory: dir });
		const dispose = activate(harness.ctx);
		try {
			const created = await harness.call("save-course", {
				name: "Lineáris algebra II.",
				color: "#3b82f6",
				examDate: "2026-06-25",
				bufferDays: 3,
				dailyTarget: 4,
				todayIso: "2026-06-01",
			});
			const courseId = created.state.courses[0]!.id;

			const text = Array.from({ length: 65 }, (_, i) => `${i + 1}. tétel: Algebrai fejezet ${i + 1}`).join("\n");
			const afterBulk = await harness.call("bulk-add-topics", {
				courseId,
				text,
				todayIso: "2026-06-01",
			});
			assert.equal(afterBulk.state.topics.length, 65);
			assert.equal(afterBulk.state.topics[0]!.order, 0);
			assert.equal(afterBulk.state.topics[64]!.order, 64);
			assert.equal(afterBulk.metricsByCourse[courseId]!.totalTopics, 65);
			assert.equal(harness.emitted.length, 2);
		} finally {
			dispose?.();
		}
	});

	it("bulk-add-topics negatív atomicitás: >300 kar. sor vagy 5000-es plafon túllépés esetén 0 részleges írás", async () => {
		const dir = makeTempDir();
		const harness = createBackendHarness({ dataDirectory: dir });
		const dispose = activate(harness.ctx);
		try {
			const created = await harness.call("save-course", {
				name: "Algoritmusok",
				color: "#3b82f6",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = created.state.courses[0]!.id;

			// 1. eset: vegyes érvényes + >300 karakteres sor -> teljes elutasítás, 0 tétel íródik
			const tooLongLine = "A".repeat(305);
			await assert.rejects(
				() =>
					harness.call("bulk-add-topics", {
						courseId,
						text: `Első jó tétel\n${tooLongLine}\nHarmadik jó tétel`,
						todayIso: "2026-06-01",
					}),
				/300|hosszú/i,
			);
			const afterLong = await harness.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(afterLong.state.topics.length, 0);

			// 2. eset: 4998 meglévő tétel + 5 új bulk sor -> 5003 > 5000 -> elutasítás, pontosan 4998 marad
			const courseRec = created.state.courses[0]!;
			const topics4998 = Array.from({ length: 4998 }, (_, i) => ({
				id: `t-seed-${i}`,
				courseId,
				order: i,
				title: `Tétel ${i}`,
				status: "not_started",
				confidence: 1,
				notes: "",
				lastReviewedAt: null,
				linkedSessionIds: [],
				linkedNodeIds: [],
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-05-01T00:00:00.000Z",
			}));
			await harness.call("import-backup", {
				mode: "replace",
				rawJson: JSON.stringify({
					format: BACKUP_FORMAT,
					version: 1,
					exportedAt: "2026-05-10T00:00:00.000Z",
					courses: [courseRec],
					topics: topics4998,
				}),
				todayIso: "2026-06-01",
			});

			await assert.rejects(
				() =>
					harness.call("bulk-add-topics", {
						courseId,
						text: "Új 1\nÚj 2\nÚj 3\nÚj 4\nÚj 5",
						todayIso: "2026-06-01",
					}),
				/5000|túl sok/i,
			);
			const afterCap = await harness.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(afterCap.state.topics.length, 4998);
		} finally {
			dispose?.();
		}
	});

	it("Promise.all párhuzamos save-topic hívásoknál enqueue() sorosít, 0 elveszett írás", async () => {
		const dir = makeTempDir();
		const harness = createBackendHarness({ dataDirectory: dir });
		const dispose = activate(harness.ctx);
		try {
			const created = await harness.call("save-course", {
				name: "Valószínűségszámítás",
				color: "#22c55e",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = created.state.courses[0]!.id;

			const results = await Promise.all(
				Array.from({ length: 15 }, (_, i) =>
					harness.call("save-topic", {
						courseId,
						title: `Párhuzamos tétel #${i + 1}`,
						todayIso: "2026-06-01",
					}),
				),
			);
			const finalSnap = await harness.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(finalSnap.state.topics.length, 15);
			assert.equal(finalSnap.state.revision, 16);
			const revisions = results.map((r) => r.state.revision);
			assert.deepEqual(
				revisions,
				Array.from({ length: 15 }, (_, i) => i + 2),
			);
		} finally {
			dispose?.();
		}
	});

	it("propositions-only: arg_... sosem jelenik meg; törölt session és node missing:true-val tér vissza", async () => {
		const dir = makeTempDir();
		const harness = createBackendHarness({ dataDirectory: dir });
		const dispose = activate(harness.ctx);
		try {
			const c = await harness.call("save-course", {
				name: "Lineáris algebra",
				color: "#f59e0b",
				examDate: "2026-06-20",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;

			const saved = await harness.call("save-topic", {
				courseId,
				title: "Sajátértékek és diagonalizálás",
				linkedSessionIds: ["chat-1", "deleted-chat-404"],
				linkedNodeIds: ["n_prop1", "arg_implication_99", "deleted-node-404"],
				todayIso: "2026-06-01",
			});

			assert.deepEqual(
				saved.availableNodes.map((n) => n.id),
				["n_prop1"],
			);

			const topicId = saved.state.topics[0]!.id;
			const enrichment = saved.enrichmentsByTopic[topicId]!;

			assert.deepEqual(enrichment.derivedNodeIds, ["n_prop1"]);
			assert.equal(enrichment.derivedNodeIds.includes("arg_implication_99"), false);

			assert.deepEqual(
				enrichment.resolvedSessions.map((s) => ({ id: s.id, title: s.title, missing: s.missing })),
				[
					{ id: "chat-1", title: "Lineáris algebra gyakorlat", missing: false },
					{ id: "deleted-chat-404", title: null, missing: true },
				],
			);

			assert.deepEqual(
				enrichment.resolvedNodes.map((n) => ({ id: n.id, name: n.name, missing: n.missing })),
				[
					{ id: "n_prop1", name: "Spektráltétel", missing: false },
					{ id: "arg_implication_99", name: null, missing: true },
					{ id: "deleted-node-404", name: null, missing: true },
				],
			);
		} finally {
			dispose?.();
		}
	});

	it("R2 #1: import-backup merge módban ellenőrzi az összevont 100 tantárgy plafont és az árva topicokat", async () => {
		const dir = makeTempDir();
		const harness = createBackendHarness({ dataDirectory: dir });
		const dispose = activate(harness.ctx);
		try {
			const first60 = Array.from({ length: 60 }, (_, i) => ({
				id: `c-orig-${i}`,
				name: `Tárgy ${i}`,
				color: "#3b82f6",
				examDate: "2026-06-20",
				bufferDays: 3,
				dailyTarget: 3,
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-05-01T00:00:00.000Z",
			}));
			await harness.call("import-backup", {
				mode: "replace",
				rawJson: JSON.stringify({
					format: BACKUP_FORMAT,
					version: 1,
					exportedAt: "2026-05-10T00:00:00.000Z",
					courses: first60,
					topics: [],
				}),
				todayIso: "2026-06-01",
			});

			const next45 = Array.from({ length: 45 }, (_, i) => ({
				id: `c-new-${i}`,
				name: `Új tárgy ${i}`,
				color: "#22c55e",
				examDate: "2026-06-22",
				bufferDays: 3,
				dailyTarget: 3,
				createdAt: "2026-05-02T00:00:00.000Z",
				updatedAt: "2026-05-02T00:00:00.000Z",
			}));
			await assert.rejects(
				() =>
					harness.call("import-backup", {
						mode: "merge",
						rawJson: JSON.stringify({
							format: BACKUP_FORMAT,
							version: 1,
							exportedAt: "2026-05-11T00:00:00.000Z",
							courses: next45,
							topics: [],
						}),
						todayIso: "2026-06-01",
					}),
				/100|plafon|túl sok/i,
			);

			const afterFailed = await harness.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(afterFailed.state.courses.length, 60);

			await assert.rejects(
				() =>
					harness.call("import-backup", {
						mode: "merge",
						rawJson: JSON.stringify({
							format: BACKUP_FORMAT,
							version: 1,
							exportedAt: "2026-05-11T00:00:00.000Z",
							courses: [],
							topics: [
								{
									id: "t-orphan",
									courseId: "c-orig-0",
									order: 0,
									title: "Árva a backupban",
									status: "not_started",
									confidence: 1,
									notes: "",
									lastReviewedAt: null,
									linkedSessionIds: [],
									linkedNodeIds: [],
									createdAt: "2026-05-02T00:00:00.000Z",
									updatedAt: "2026-05-02T00:00:00.000Z",
								},
							],
						}),
						todayIso: "2026-06-01",
					}),
				/árva|courseId/i,
			);
		} finally {
			dispose?.();
		}
	});

	it("R2 #2 & #3: hibás todayIso elutasítva, dismiss-recovery-warning sorosítva fut, abort után mutáció elutasít", async () => {
		const dir = makeTempDir();
		fs.writeFileSync(path.join(dir, "exam-planner.json"), "{corrupt", "utf8");
		const harness = createBackendHarness({ dataDirectory: dir });
		const dispose = activate(harness.ctx);
		try {
			const snap1 = await harness.call("get-state", {});
			assert.ok(snap1.recoveryWarning);
			assert.match(snap1.todayIso, /^\d{4}-\d{2}-\d{2}$/);

			await assert.rejects(() => harness.call("get-state", { todayIso: "2026-02-31" }), /todayIso|dátum/i);

			const [dismissed, saved] = await Promise.all([
				harness.call("dismiss-recovery-warning", { todayIso: "2026-06-01" }),
				harness.call("save-course", {
					name: "Fizika II.",
					color: "#ef4444",
					examDate: "2026-06-30",
					todayIso: "2026-06-01",
				}),
			]);
			assert.equal(dismissed.recoveryWarning, null);
			assert.equal(saved.recoveryWarning, null);
			assert.equal(saved.state.courses.length, 1);

			harness.abortController.abort();
			await assert.rejects(
				() =>
					harness.call("save-course", {
						name: "Tiltott abort után",
						color: "#3b82f6",
						examDate: "2026-06-30",
						todayIso: "2026-06-01",
					}),
				/deaktiválva|abort/i,
			);
		} finally {
			dispose?.();
		}
	});

	it("R2 #1 (topics plafon) + merge happy-path + delete-course cascade", async () => {
		const dir = makeTempDir();
		const harness = createBackendHarness({ dataDirectory: dir });
		const dispose = activate(harness.ctx);
		try {
			const courseA = {
				id: "c-a",
				name: "Tantárgy A",
				color: "#3b82f6",
				examDate: "2026-06-20",
				bufferDays: 3,
				dailyTarget: 3,
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-05-01T00:00:00.000Z",
			};
			const topics3000 = Array.from({ length: 3000 }, (_, i) => ({
				id: `t-a-${i}`,
				courseId: "c-a",
				order: i,
				title: `Tétel ${i}`,
				status: "not_started",
				confidence: 1,
				notes: "",
				lastReviewedAt: null,
				linkedSessionIds: [],
				linkedNodeIds: [],
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-05-01T00:00:00.000Z",
			}));
			await harness.call("import-backup", {
				mode: "replace",
				rawJson: JSON.stringify({
					format: BACKUP_FORMAT,
					version: 1,
					exportedAt: "2026-05-10T00:00:00.000Z",
					courses: [courseA],
					topics: topics3000,
				}),
				todayIso: "2026-06-01",
			});

			const courseB = { ...courseA, id: "c-b", name: "Tantárgy B" };
			const topics2001 = Array.from({ length: 2001 }, (_, i) => ({
				id: `t-b-${i}`,
				courseId: "c-b",
				order: i,
				title: `B tétel ${i}`,
				status: "not_started",
				confidence: 1,
				notes: "",
				lastReviewedAt: null,
				linkedSessionIds: [],
				linkedNodeIds: [],
				createdAt: "2026-05-02T00:00:00.000Z",
				updatedAt: "2026-05-02T00:00:00.000Z",
			}));
			await assert.rejects(
				() =>
					harness.call("import-backup", {
						mode: "merge",
						rawJson: JSON.stringify({
							format: BACKUP_FORMAT,
							version: 1,
							exportedAt: "2026-05-11T00:00:00.000Z",
							courses: [courseB],
							topics: topics2001,
						}),
						todayIso: "2026-06-01",
					}),
				/5000|plafon|túl sok/i,
			);

			const merged = await harness.call("import-backup", {
				mode: "merge",
				rawJson: JSON.stringify({
					format: BACKUP_FORMAT,
					version: 1,
					exportedAt: "2026-05-11T00:00:00.000Z",
					courses: [courseB],
					topics: topics2001.slice(0, 2),
				}),
				todayIso: "2026-06-01",
			});
			assert.equal(merged.state.courses.length, 2);
			assert.equal(merged.state.topics.length, 3002);

			const afterDel = await harness.call("delete-course", { id: "c-a", todayIso: "2026-06-01" });
			assert.equal(afterDel.state.courses.length, 1);
			assert.equal(afterDel.state.courses[0]!.id, "c-b");
			assert.equal(afterDel.state.topics.length, 2);
		} finally {
			dispose?.();
		}
	});

	it("v4 EARS-03: default dailyTarget:0, apply-strategy-plan CAS konfliktus, kaszkád-takarítás, reset-strategy-overlay és get-state 0 LLM hívás", async () => {
		const dir = makeTempDir();
		const harness = createBackendHarness({ dataDirectory: dir });
		let llmCalls = 0;
		harness.ctx.inference.complete = async () => {
			llmCalls += 1;
			throw new Error("get-state SOHA nem hívhat LLM-et!");
		};
		const dispose = activate(harness.ctx);
		try {
			const c = await harness.call("save-course", {
				name: "Analízis",
				color: "#3b82f6",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			assert.equal(c.state.courses[0]!.dailyTarget, 0, "Új tantárgy alapértelmezett dailyTarget értéke 0 (auto)");
			const courseId = c.state.courses[0]!.id;

			const t = await harness.call("save-topic", {
				courseId,
				title: "Határérték",
				todayIso: "2026-06-01",
			});
			const topicId = t.state.topics[0]!.id;
			const targetKey = `topic:${topicId}`;
			const rev = t.state.revision;

			// get-state 0 LLM hívás
			const snap = await harness.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(llmCalls, 0);
			assert.ok(snap.adaptiveRoadmap !== undefined);

			// Elavult baseRevision -> CAS konfliktus hiba
			await assert.rejects(
				() =>
					harness.call("apply-strategy-plan", {
						baseRevision: rev - 1,
						effortWeights: { [targetKey]: 2.0 },
						summaryHu: "Teszt terv",
						triageAdvice: null,
						todayIso: "2026-06-01",
					}),
				/módosult|előnézet|konfliktus/i,
			);

			// Érvényes CAS alkalmazás + ismeretlen kulcs kiszűrése
			const applied = await harness.call("apply-strategy-plan", {
				baseRevision: rev,
				effortWeights: { [targetKey]: 2.5, "topic:nonexistent": 3.0 },
				summaryHu: "Nehezebb tétel súlyozva.",
				triageAdvice: "Napi +15 perc javasolt.",
				todayIso: "2026-06-01",
			});
			assert.deepEqual(applied.state.roadmapOverlay?.effortWeights, { [targetKey]: 2.5 });

			// delete-topic kaszkádosan törli az elárvult kulcsot
			const afterTopicDel = await harness.call("delete-topic", { id: topicId, todayIso: "2026-06-01" });
			assert.deepEqual(afterTopicDel.state.roadmapOverlay?.effortWeights, {});

			// reset-strategy-overlay törli az overlay-t
			const afterReset = await harness.call("reset-strategy-overlay", { todayIso: "2026-06-01" });
			assert.equal(afterReset.state.roadmapOverlay, undefined);
		} finally {
			dispose?.();
		}
	});

	it("lh-bp8: export-backup v2-t és 1–10 confidence-t exportál, majd import-backup veszteségmentesen visszaállítja", async () => {
		const dir = makeTempDir();
		const harness = createBackendHarness({ dataDirectory: dir });
		const dispose = activate(harness.ctx);
		try {
			const c = await harness.call("save-course", {
				name: "Valószínűségszámítás",
				color: "#22c55e",
				examDate: "2026-06-30",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			await harness.call("save-topic", {
				courseId,
				title: "Centrális határeloszlás-tétel",
				status: "understood",
				confidence: 8,
				todayIso: "2026-06-01",
			});

			const exported = await harness.call<{ backup: { version: number; topics: Array<{ confidence: number }> }; json: string }>(
				"export-backup",
			);
			assert.equal(exported.backup.version, 2);
			assert.equal(exported.backup.topics[0]!.confidence, 8);

			const imported = await harness.call("import-backup", {
				mode: "replace",
				rawJson: exported.json,
				todayIso: "2026-06-01",
			});
			assert.equal(imported.state.version, 2);
			assert.equal(imported.state.topics[0]!.confidence, 8);
		} finally {
			dispose?.();
		}
	});
});

async function withPinnedLocalClock<T>(fixedDate: Date, fn: () => Promise<T>): Promise<T> {
	const RealDate = globalThis.Date;
	const fixedMs = fixedDate.getTime();
	class PinnedDate extends RealDate {
		constructor(...args: unknown[]) {
			if (args.length === 0) {
				super(fixedMs);
			} else {
				// @ts-expect-error forwarding variable constructor arguments to Date
				super(...args);
			}
		}
		static override now(): number {
			return fixedMs;
		}
	}
	globalThis.Date = PinnedDate as unknown as DateConstructor;
	try {
		return await fn();
	} finally {
		globalThis.Date = RealDate;
	}
}

class MinimalDomNode {
	tagName: string;
	className = "";
	textContent = "";
	value = "";
	hidden = false;
	disabled = false;
	checked = false;
	title = "";
	dataset: Record<string, string> = {};
	style: Record<string, string> = {};
	attrs: Record<string, string> = {};
	children: MinimalDomNode[] = [];
	parentNode: MinimalDomNode | null = null;

	constructor(tag: string) {
		this.tagName = tag.toLowerCase();
	}
	setAttribute(name: string, val: string): void {
		this.attrs[name] = String(val);
	}
	getAttribute(name: string): string | null {
		return this.attrs[name] ?? null;
	}
	appendChild(child: MinimalDomNode): MinimalDomNode {
		child.parentNode = this;
		this.children.push(child);
		return child;
	}
	append(...nodes: Array<MinimalDomNode | string>): void {
		for (const n of nodes) {
			if (typeof n === "string") {
				const txt = new MinimalDomNode("#text");
				txt.textContent = n;
				this.appendChild(txt);
			} else {
				this.appendChild(n);
			}
		}
	}
	replaceChildren(...nodes: Array<MinimalDomNode | string>): void {
		this.children = [];
		this.append(...nodes);
	}
	addEventListener(): void {
		// no-op for mount smoke
	}
	removeEventListener(): void {
		// no-op for mount smoke
	}
	querySelector(): null {
		return null;
	}
	querySelectorAll(): MinimalDomNode[] {
		return [];
	}
}

async function withMinimalDocument<T>(fn: () => Promise<T>): Promise<T> {
	const g = globalThis as Record<string, unknown>;
	const prevDoc = g.document;
	const prevInput = g.HTMLInputElement;
	g.HTMLInputElement = class FakeHTMLInputElement {};
	g.document = {
		createElement: (tag: string) => new MinimalDomNode(tag),
		createTextNode: (text: string) => {
			const node = new MinimalDomNode("#text");
			node.textContent = text;
			return node;
		},
		createDocumentFragment: () => new MinimalDomNode("#fragment"),
		activeElement: null,
	};
	try {
		return await fn();
	} finally {
		if (prevDoc === undefined) {
			delete g.document;
		} else {
			g.document = prevDoc;
		}
		if (prevInput === undefined) {
			delete g.HTMLInputElement;
		} else {
			g.HTMLInputElement = prevInput;
		}
	}
}

describe("P1-E1: early-morning dayStartHour study-day alignment (00:00-03:59)", () => {
	it("aligns get-momentum, get-state, and mutations on the previous study day at 01:30 with dayStartHour=4", async () => {
		const lateNight = new Date(2026, 11, 9, 1, 30, 0); // 2026-12-09 01:30 local -> studyDay 2026-12-08
		const m0 = new Date(2026, 11, 9, 0, 48, 0).getTime();
		const m1 = new Date(2026, 11, 9, 0, 50, 0).getTime();
		const m2 = new Date(2026, 11, 9, 0, 55, 0).getTime();
		const m3 = new Date(2026, 11, 9, 1, 2, 0).getTime();
		const m4 = new Date(2026, 11, 9, 1, 10, 0).getTime();

		const lateSession: ChatRecord = {
			id: "chat-late",
			title: "Late night study",
			kind: "teach",
			createdAt: new Date(m0).toISOString(),
			updatedAt: new Date(m4).toISOString(),
			messages: [
				{ id: "lm-0", role: "custom", customType: "probe-skipped", timestamp: m0 },
				{ id: "lm-1", role: "user", timestamp: m1, content: [{ type: "text", text: "Explain eigenvalues" }] },
				{ id: "lm-2", role: "assistant", timestamp: m2, content: [{ type: "text", text: "Let us derive them" }] },
				{ id: "lm-3", role: "user", timestamp: m3, content: [{ type: "text", text: "Got it, next step?" }] },
				{ id: "lm-4", role: "assistant", timestamp: m4, content: [{ type: "text", text: "Characteristic polynomial" }] },
			],
		} as unknown as ChatRecord;

		const lateSessionList: ChatListItem[] = [
			{
				id: "chat-late",
				title: "Late night study",
				createdAt: new Date(m1).toISOString(),
				updatedAt: new Date(m4).toISOString(),
				kind: "teach",
				messageCount: 4,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];

		await withPinnedLocalClock(lateNight, async () => {
			const dir = makeTempDir();
			const harness = createBackendHarness({
				dataDirectory: dir,
				sessions: lateSessionList,
				sessionRecords: { "chat-late": lateSession },
			});
			const dispose = activate(harness.ctx);
			try {
				const courseSnap = await harness.call<PlannerSnapshot>("save-course", {
					name: "Linear Algebra",
					color: "#3b82f6",
					examDate: "2026-12-09",
				});
				const courseId = courseSnap.state.courses[0]!.id;
				assert.equal(courseSnap.todayIso, "2026-12-08");
				assert.equal(courseSnap.momentum?.studyDay, "2026-12-08");

				const topicSnap = await harness.call<PlannerSnapshot>("save-topic", {
					courseId,
					title: "Eigenvalues",
					status: "in_progress",
					confidence: 5,
				});
				assert.equal(topicSnap.todayIso, "2026-12-08");
				assert.equal(topicSnap.momentum?.studyDay, "2026-12-08");
				assert.equal(topicSnap.state.topics[0]!.lastReviewedAt, "2026-12-08");

				const mom = await harness.call<MomentumSnapshot>("get-momentum", { activeChatId: "chat-late" });
				const stateSnap = await harness.call<PlannerSnapshot>("get-state", {});

				assert.equal(mom.studyDay, "2026-12-08");
				assert.ok(mom.activeMinutes > 0, `expected activeMinutes > 0 on studyDay 2026-12-08, got ${mom.activeMinutes}`);

				assert.equal(stateSnap.todayIso, "2026-12-08");
				assert.equal(stateSnap.momentum?.studyDay, "2026-12-08");
				assert.equal(stateSnap.momentum?.activeMinutes, mom.activeMinutes);
				assert.equal(stateSnap.adaptiveRoadmap.todayIso, "2026-12-08");
				assert.equal(stateSnap.metricsByCourse[courseId]!.daysUntilExam, 1);

				// Agent tool exam_planner_get_context must also resolve the 01:30 study day (2026-12-08)
				const tools = harness.createTools({ agent: "teacher", chatId: "chat-late" } as PluginToolContext);
				const getContextTool = tools.find((t) => t.name === "exam_planner_get_context");
				assert.ok(getContextTool, "exam_planner_get_context tool must be registered");
				const toolRes = await getContextTool.execute("tc-late-studyday", { scope: "overview" });
				const toolText = (toolRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "{}";
				const toolPayload = JSON.parse(toolText) as {
					todayIso?: string;
					courses?: Array<{ courseId: string; daysUntilExam: number }>;
				};
				assert.equal(toolPayload.todayIso, "2026-12-08");
				assert.equal(toolPayload.courses?.[0]?.daysUntilExam, 1);

				// Changing dayStartHour to 0 immediately moves live studyDay to calendar date 2026-12-09
				const midnightModeSnap = await harness.call<PlannerSnapshot>("save-practice-settings", {
					dayStartHour: 0,
				});
				assert.equal(midnightModeSnap.todayIso, "2026-12-09");
				assert.equal(midnightModeSnap.momentum?.studyDay, "2026-12-09");

				// Explicit todayIso override continues to work for simulations and tests
				const explicitSnap = await harness.call<PlannerSnapshot>("get-state", { todayIso: "2026-12-10" });
				assert.equal(explicitSnap.todayIso, "2026-12-10");
				assert.equal(explicitSnap.momentum?.studyDay, "2026-12-10");
			} finally {
				dispose?.();
			}
		});
	});

	it("frontend callers (view, settings, course-mock-dialog, session-launcher) omit midnight todayIso so backend dayStartHour governs live calls", async () => {
		const lateNight = new Date(2026, 11, 9, 1, 30, 0); // 2026-12-09 01:30 local -> studyDay 2026-12-08
		const m0 = new Date(2026, 11, 9, 0, 48, 0).getTime();
		const m1 = new Date(2026, 11, 9, 0, 50, 0).getTime();
		const m2 = new Date(2026, 11, 9, 0, 58, 0).getTime();

		const lateSession: ChatRecord = {
			id: "chat-late-ui",
			title: "Late night UI session",
			kind: "teach",
			createdAt: new Date(m0).toISOString(),
			updatedAt: new Date(m2).toISOString(),
			messages: [
				{ id: "p0", role: "custom", customType: "probe-skipped", timestamp: m0 },
				{ id: "u1", role: "user", timestamp: m1, content: [{ type: "text", text: "Start review" }] },
				{ id: "a1", role: "assistant", timestamp: m2, content: [{ type: "text", text: "Reviewing topic" }] },
			],
		} as unknown as ChatRecord;

		await withPinnedLocalClock(lateNight, async () => {
			await withMinimalDocument(async () => {
				const dir = makeTempDir();
				const harness = createBackendHarness({
					dataDirectory: dir,
					sessions: [
						{
							id: "chat-late-ui",
							title: "Late night UI session",
							createdAt: new Date(m1).toISOString(),
							updatedAt: new Date(m2).toISOString(),
							kind: "teach",
							messageCount: 2,
							phase: "teach",
							pendingQuestion: false,
							pendingProblem: false,
							busy: false,
							compacting: false,
						},
					],
					sessionRecords: { "chat-late-ui": lateSession },
				});
				const dispose = activate(harness.ctx);
				const rpcLog: Array<{ op: string; input: unknown; result: unknown }> = [];
				const ac = new AbortController();
				try {
					const created = await harness.call<PlannerSnapshot>("save-course", {
						name: "Calculus",
						color: "#22c55e",
						examDate: "2026-12-09",
					});
					const courseId = created.state.courses[0]!.id;
					const withTopic = await harness.call<PlannerSnapshot>("save-topic", {
						courseId,
						title: "Integrals",
						status: "in_progress",
						confidence: 6,
					});
					const topicId = withTopic.state.topics[0]!.id;

					let settingsMountFn: ((el: HTMLElement, signal: AbortSignal) => void) | null = null;
					const frontendCtx = {
						call: async <T = unknown>(op: string, input?: unknown): Promise<T> => {
							const result = await harness.call<T>(op, input);
							rpcLog.push({ op, input, result });
							return result;
						},
						onNotification: () => () => undefined,
						onResync: () => () => undefined,
						onAppEvent: () => () => undefined,
						registerSettings: (mount: (el: HTMLElement, signal: AbortSignal) => void) => {
							settingsMountFn = mount;
							return () => undefined;
						},
						app: { openSession: () => undefined, navigate: () => undefined, openSettings: () => undefined },
						ui: {
							mountBadge: () => ({ dispose: () => undefined, update: () => undefined }),
							mountButton: () => ({ dispose: () => undefined, update: () => undefined }),
							mountSettingsRows: () => ({ dispose: () => undefined, update: () => undefined }),
							openDialog: (opts: { content: (el: HTMLElement, signal: AbortSignal) => void }) => {
								const dlg = new MinimalDomNode("div");
								const dAc = new AbortController();
								opts.content(dlg as unknown as HTMLElement, dAc.signal);
								return { dispose: () => dAc.abort() };
							},
						},
					} as unknown as PluginFrontendContext;

					// 1. mountPlannerView -> get-state must match studyDay 2026-12-08
					const viewHost = new MinimalDomNode("div");
					const unmountView = mountPlannerView(frontendCtx, viewHost as unknown as HTMLElement, ac.signal);
					await new Promise((r) => setTimeout(r, 20));
					const viewStateCall = rpcLog.find((c) => c.op === "get-state");
					assert.ok(viewStateCall, "mountPlannerView must call get-state");
					assert.equal(
						(viewStateCall.input as Record<string, unknown> | undefined)?.todayIso,
						undefined,
						"mountPlannerView must omit todayIso so backend dayStartHour applies",
					);
					const viewSnap = viewStateCall.result as PlannerSnapshot;
					assert.equal(viewSnap.todayIso, "2026-12-08");
					assert.equal(viewSnap.momentum?.studyDay, "2026-12-08");
					assert.ok(
						(viewSnap.momentum?.activeMinutes ?? 0) > 0,
						`expected activeMinutes > 0 from view get-state, got ${String(viewSnap.momentum?.activeMinutes)}`,
					);
					assert.equal(viewSnap.metricsByCourse[courseId]!.daysUntilExam, 1);

					// 2. registerExamPlannerSettings -> get-state must omit todayIso
					rpcLog.length = 0;
					const disposeSettings = registerExamPlannerSettings(frontendCtx);
					assert.ok(settingsMountFn, "settings mount registered");
					const settingsHost = new MinimalDomNode("div");
					(settingsMountFn as (el: HTMLElement, signal: AbortSignal) => void)(
						settingsHost as unknown as HTMLElement,
						ac.signal,
					);
					await new Promise((r) => setTimeout(r, 20));
					const settingsStateCall = rpcLog.find((c) => c.op === "get-state");
					assert.ok(settingsStateCall, "settings panel must call get-state");
					assert.equal(
						(settingsStateCall.input as Record<string, unknown> | undefined)?.todayIso,
						undefined,
						"settings panel must omit todayIso",
					);
					disposeSettings();

					// 3. openCourseMockDialog -> get-course-mock-metadata must omit todayIso
					rpcLog.length = 0;
					openCourseMockDialog(frontendCtx, {
						snapshot: viewSnap,
						initialCourseId: courseId,
						signal: ac.signal,
						onShowInfo: () => undefined,
						onError: () => undefined,
					});
					await new Promise((r) => setTimeout(r, 20));
					const mockMetaCall = rpcLog.find((c) => c.op === "get-course-mock-metadata");
					assert.ok(mockMetaCall, "course mock dialog must call get-course-mock-metadata");
					assert.equal(
						(mockMetaCall.input as Record<string, unknown> | undefined)?.todayIso,
						undefined,
						"course mock dialog must omit todayIso",
					);

					// 4. launchTopicSession without deps.todayIso omits todayIso on RPC calls
					rpcLog.length = 0;
					const memStore = new Map<string, string>();
					const storage: StorageLike = {
						getItem: (k) => memStore.get(k) ?? null,
						setItem: (k, v) => {
							memStore.set(k, v);
						},
						removeItem: (k) => {
							memStore.delete(k);
						},
					};
					await launchTopicSession(
						{
							call: (op, inp) => frontendCtx.call(op, inp),
							openSession: () => undefined,
							fetchFn: async () => ({
								ok: true,
								status: 200,
								json: async () => ({ id: "chat-launched-1", title: "Launched" }),
							}),
							storage,
						},
						{ topicId, kind: "teach" },
					);
					const prepCall = rpcLog.find((c) => c.op === "prepare-session-launch");
					const linkCall = rpcLog.find((c) => c.op === "link-topic-session");
					assert.ok(prepCall && linkCall, "launchTopicSession must call prepare and link");
					assert.equal((prepCall.input as Record<string, unknown>).todayIso, undefined);
					assert.equal((linkCall.input as Record<string, unknown>).todayIso, undefined);

					unmountView();
				} finally {
					ac.abort();
					dispose?.();
				}
			});
		});
	});
});

describe("v4.6.1 Roadmap Calibration E2E (D1 & D2)", () => {
	it("v4.6.1 D1 & D2 E2E (EARS-01..03): per-course minutesPerTEU izoláció, lejárt kizárás globális kalibrációból, sprint freq és per-course stuckness", async () => {
		const makeTimedSession = (id: string, title: string, dayIso: string, durationMinutes: number): { item: ChatListItem; record: ChatRecord } => {
			const [y, m, d] = dayIso.split("-").map(Number);
			const baseMs = new Date(y!, m! - 1, d!, 10, 0, 0).getTime();
			const messages: Array<{ id: string; role: string; content: unknown; timestamp: number }> = [
				{ id: `${id}-m0`, role: "user", content: "Indulás", timestamp: baseMs },
			];
			let elapsed = 0;
			let idx = 1;
			while (elapsed < durationMinutes) {
				const step = Math.min(10, durationMinutes - elapsed);
				elapsed += step;
				const isLast = elapsed >= durationMinutes;
				messages.push({
					id: `${id}-m${idx}`,
					role: isLast ? "user" : idx % 2 === 1 ? "assistant" : "user",
					content: isLast ? "Kész" : [],
					timestamp: baseMs + elapsed * 60_000,
				});
				idx += 1;
			}
			const updatedAt = new Date(baseMs + durationMinutes * 60_000).toISOString();
			const createdAt = new Date(baseMs).toISOString();
			return {
				item: {
					id,
					title,
					createdAt,
					updatedAt,
					kind: "teach",
					messageCount: messages.length,
					phase: "teach",
					pendingQuestion: false,
					pendingProblem: false,
					busy: false,
					compacting: false,
				},
				record: {
					id,
					title,
					kind: "teach",
					createdAt,
					updatedAt,
					messages,
				} as unknown as ChatRecord,
			};
		};

		const waitHydrated = async (harness: MockHarness, todayIso: string): Promise<PlannerSnapshot> => {
			let snap = await harness.call<PlannerSnapshot>("get-state", { todayIso });
			for (let i = 0; i < 40 && snap.adaptiveRoadmap.hydratingTelemetry; i += 1) {
				await new Promise((r) => setTimeout(r, 15));
				snap = await harness.call<PlannerSnapshot>("get-state", { todayIso });
			}
			assert.equal(snap.adaptiveRoadmap.hydratingTelemetry, false, "Telemetria hidratálásnak be kell fejeződnie");
			return snap;
		};

		// --- D1 E2E: lejárt nehéz Biokémia (10×160p) + új 0 perces Kommunikáció (26 tétel, 4 nap, 1 puffer) ---
		{
			const dir = makeTempDir();
			const todayIso = "2026-06-15";
			const sessions: ChatListItem[] = [];
			const sessionRecords: Record<string, ChatRecord> = {};
			const bioDays = [
				"2026-06-05",
				"2026-06-06",
				"2026-06-07",
				"2026-06-08",
				"2026-06-09",
				"2026-06-10",
				"2026-06-11",
				"2026-06-12",
				"2026-06-13",
				"2026-06-14",
			];
			for (let i = 0; i < 10; i += 1) {
				const s = makeTimedSession(`bio-chat-${i}`, `Biokémia ${i + 1}`, bioDays[i]!, 160);
				sessions.push(s.item);
				sessionRecords[s.item.id] = s.record;
			}
			const harness = createBackendHarness({ dataDirectory: dir, sessions, sessionRecords });
			const dispose = activate(harness.ctx);
			try {
				const bioRes = await harness.call("save-course", {
					name: "Biokémia",
					color: "#ef4444",
					examDate: "2026-06-10", // lejárt (-5 nap)
					bufferDays: 1,
					dailyTarget: 0,
					todayIso,
				});
				const bioId = bioRes.state.courses[0]!.id;
				for (let i = 0; i < 10; i += 1) {
					await harness.call("save-topic", {
						courseId: bioId,
						title: `Biokémia tétel ${i + 1}`,
						status: "understood",
						confidence: 8,
						linkedSessionIds: [`bio-chat-${i}`],
						todayIso,
					});
				}

				const kommRes = await harness.call("save-course", {
					name: "Kommunikáció",
					color: "#3b82f6",
					examDate: "2026-06-19", // 4 nap múlva (sprint)
					bufferDays: 1,
					dailyTarget: 0,
					todayIso,
				});
				const kommId = kommRes.state.courses.find((c) => c.name === "Kommunikáció")!.id;
				await harness.call("bulk-add-topics", {
					courseId: kommId,
					text: Array.from({ length: 26 }, (_, i) => `${i + 1}. Kommunikáció tétel ${i + 1}`).join("\n"),
					todayIso,
				});

				const snap = await waitHydrated(harness, todayIso);
				assert.equal(snap.adaptiveRoadmap.calibration.minutesPerTEU, 45, "Lejárt Biokémia NEM szivároghat a globális calibration.minutesPerTEU-ba!");
				assert.equal(snap.adaptiveRoadmap.calibration.completedTopicsCount, 0);
				assert.equal(snap.adaptiveRoadmap.calibration.activeDaysLast14, 10, "Napi aktív percek továbbra is globálisak");

				const pKomm = snap.adaptiveRoadmap.exams.find((e) => e.containerId === kommId)!;
				const pBio = snap.adaptiveRoadmap.exams.find((e) => e.containerId === bioId)!;
				assert.equal(pKomm.minutesPerTEU, 45);
				assert.equal(pKomm.minutesPerTEUIsEstimated, true);
				assert.equal(pBio.status, "expired");
				assert.equal(pBio.minutesPerTEU, 121.67);
				assert.equal(pBio.minutesPerTEUIsEstimated, false);
				assert.ok(
					pKomm.extraMinutesPerDayNeeded > 0 && pKomm.extraMinutesPerDayNeeded <= 200,
					`Kommunikáció extra perce reális kell legyen (nem +1100): kapott ${pKomm.extraMinutesPerDayNeeded}`,
				);
				assert.ok(
					(pKomm.marginDays ?? -99) >= -6,
					`Kommunikáció csúszása nem lehet 26 nap: kapott ${pKomm.marginDays}`,
				);
			} finally {
				harness.abortController.abort();
				if (typeof dispose === "function") dispose();
			}
		}

		// --- D2 E2E: aktív Fizika (8×160p) + aktív Történelem (3×25p + 1×90p folyamatban) -> 0 leak + per-course stuckness ---
		{
			const dir = makeTempDir();
			const todayIso = "2026-06-15";
			const sessions: ChatListItem[] = [];
			const sessionRecords: Record<string, ChatRecord> = {};
			for (let i = 0; i < 8; i += 1) {
				const s = makeTimedSession(`fiz-chat-${i}`, `Fizika ${i + 1}`, `2026-06-${String(5 + i).padStart(2, "0")}`, 160);
				sessions.push(s.item);
				sessionRecords[s.item.id] = s.record;
			}
			for (let i = 0; i < 3; i += 1) {
				const s = makeTimedSession(`tort-chat-${i}`, `Történelem ${i + 1}`, `2026-06-${String(12 + i).padStart(2, "0")}`, 25);
				sessions.push(s.item);
				sessionRecords[s.item.id] = s.record;
			}
			const stuckSess = makeTimedSession("tort-stuck", "Történelem elakadt", "2026-06-14", 90);
			sessions.push(stuckSess.item);
			sessionRecords[stuckSess.item.id] = stuckSess.record;

			const harness = createBackendHarness({ dataDirectory: dir, sessions, sessionRecords });
			const dispose = activate(harness.ctx);
			try {
				const fizRes = await harness.call("save-course", {
					name: "Fizika",
					color: "#ef4444",
					examDate: "2026-06-30",
					bufferDays: 2,
					dailyTarget: 0,
					todayIso,
				});
				const fizId = fizRes.state.courses[0]!.id;
				for (let i = 0; i < 8; i += 1) {
					await harness.call("save-topic", {
						courseId: fizId,
						title: `Fizika tétel ${i + 1}`,
						status: "understood",
						confidence: 8,
						linkedSessionIds: [`fiz-chat-${i}`],
						todayIso,
					});
				}
				await harness.call("save-topic", {
					courseId: fizId,
					title: "Fizika hátralévő",
					status: "not_started",
					todayIso,
				});

				const tortRes = await harness.call("save-course", {
					name: "Történelem",
					color: "#22c55e",
					examDate: "2026-06-30",
					bufferDays: 2,
					dailyTarget: 0,
					todayIso,
				});
				const tortId = tortRes.state.courses.find((c) => c.name === "Történelem")!.id;
				for (let i = 0; i < 3; i += 1) {
					await harness.call("save-topic", {
						courseId: tortId,
						title: `Történelem tétel ${i + 1}`,
						status: "understood",
						confidence: 8,
						linkedSessionIds: [`tort-chat-${i}`],
						todayIso,
					});
				}
				await harness.call("save-topic", {
					courseId: tortId,
					title: "Történelem elakadt tétel",
					status: "in_progress",
					confidence: 3,
					linkedSessionIds: ["tort-stuck"],
					todayIso,
				});

				const snap = await waitHydrated(harness, todayIso);
				const pFiz = snap.adaptiveRoadmap.exams.find((e) => e.containerId === fizId)!;
				const pTort = snap.adaptiveRoadmap.exams.find((e) => e.containerId === tortId)!;

				assert.equal(pFiz.minutesPerTEU, 115.77);
				assert.equal(pFiz.minutesPerTEUIsEstimated, false);
				assert.equal(pTort.minutesPerTEU, 37.5);
				assert.equal(pTort.minutesPerTEUIsEstimated, false);

				// Per-course stuckness ellenőrzése: 90p > 1.8 * 37.5 (67.5p) -> timeOverrunScore = 0.4 -> stuckness = 0.06
				const stuckItem = pTort.remainingItems.find((i) => i.title === "Történelem elakadt tétel")!;
				assert.ok(stuckItem, "Elakadt tétel szerepel a remainingItems-ben");
				assert.equal(stuckItem.stuckness, 0.06, "computeTopicStuckness a Történelem saját 37.5 p/TEU értékével számol!");
			} finally {
				harness.abortController.abort();
				if (typeof dispose === "function") dispose();
			}
		}
	});
});
