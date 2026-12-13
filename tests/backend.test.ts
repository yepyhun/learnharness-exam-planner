import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import { BUNDLE_SCHEMA_VERSION, createZipBuffer } from "../src/bundle-io.ts";
import { addCalendarDays } from "../src/fsrs-practice.ts";
import { localTodayIso } from "../src/planner.ts";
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

	it("v4.7.1 D1-integration (C1 + W2): failed bundle-import-commit leaves exam-planner.json, .bak, question-bank.json, sources & assets byte-for-byte untouched", async () => {
		const dir = makeTempDir();
		const harness = createBackendHarness({ dataDirectory: dir });
		const dispose = activate(harness.ctx);
		const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
		const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

		async function importZip(zip: Buffer, mode: "merge" | "replace") {
			const begin = await harness.call<{ uploadId: string }>("bundle-import-begin", {
				totalBytes: zip.length,
				sha256: sha256(zip),
				mode,
			});
			await harness.call("bundle-import-chunk", {
				uploadId: begin.uploadId,
				seq: 0,
				base64: zip.toString("base64"),
			});
			return harness.call("bundle-import-commit", {
				uploadId: begin.uploadId,
				todayIso: "2026-06-01",
			});
		}

		try {
			// Seed Course A with question q_conflict
			const zipA = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: BUNDLE_SCHEMA_VERSION,
							bundleId: "seed-a",
							course: { id: "course-a", name: "Physics", examDate: "2026-06-25" },
						}),
						"utf8",
					),
				},
				{ path: "topics.json", data: Buffer.from(JSON.stringify([{ id: "ta-1", title: "Mechanics" }]), "utf8") },
				{
					path: "questions.json",
					data: Buffer.from(JSON.stringify([{ id: "q_conflict", text: "Course A question" }]), "utf8"),
				},
			]);
			await importZip(zipA, "merge");

			// Seed Course B with valid topic, question, source .md, and asset .png
			const zipB = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: BUNDLE_SCHEMA_VERSION,
							bundleId: "seed-b",
							course: {
								id: "course-b",
								name: "Chemistry",
								examDate: "2026-06-28",
								sources: [{ id: "src_b_keep", title: "Keep Notes", bundlePath: "sources/keep.md" }],
							},
						}),
						"utf8",
					),
				},
				{ path: "topics.json", data: Buffer.from(JSON.stringify([{ id: "tb-1", title: "Equilibrium" }]), "utf8") },
				{
					path: "questions.json",
					data: Buffer.from(JSON.stringify([{ id: "q_b_keep", text: "Course B question" }]), "utf8"),
				},
				{ path: "sources/keep.md", data: Buffer.from("# Keep\nOriginal chemistry source.", "utf8") },
				{ path: "assets/keep_diagram.png", data: VALID_PNG },
			]);
			await importZip(zipB, "merge");

			const statePath = path.join(dir, "exam-planner.json");
			const bakPath = path.join(dir, "exam-planner.json.bak");
			const qBankPath = path.join(dir, "question-bank.json");
			const srcPath = path.join(dir, "sources", "course-b", "src_b_keep.md");
			const assetPath = path.join(dir, "assets", "course-b", "keep_diagram.png");

			const stateBefore = fs.readFileSync(statePath);
			const bakBefore = fs.readFileSync(bakPath);
			const qBankBefore = fs.readFileSync(qBankPath);
			const srcBefore = fs.readFileSync(srcPath);
			const assetBefore = fs.readFileSync(assetPath);

			// Attempt replace import for Course B with duplicate cross-course question ID q_conflict
			const badReplaceZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: BUNDLE_SCHEMA_VERSION,
							bundleId: "bad-replace-b",
							course: { id: "course-b", name: "Chemistry Overwritten", examDate: "2026-06-29" },
						}),
						"utf8",
					),
				},
				{ path: "topics.json", data: Buffer.from(JSON.stringify([{ id: "tb-new", title: "New Topic" }]), "utf8") },
				{
					path: "questions.json",
					data: Buffer.from(JSON.stringify([{ id: "q_conflict", text: "Duplicate cross-course ID" }]), "utf8"),
				},
				{ path: "sources/new_src.md", data: Buffer.from("# New", "utf8") },
				{ path: "assets/new_diag.png", data: VALID_PNG },
			]);

			await assert.rejects(() => importZip(badReplaceZip, "replace"), /ütközés|duplikált/i);

			assert.deepEqual(fs.readFileSync(statePath), stateBefore, "exam-planner.json must be byte-for-byte unchanged");
			assert.deepEqual(fs.readFileSync(bakPath), bakBefore, "exam-planner.json.bak must be byte-for-byte unchanged");
			assert.deepEqual(fs.readFileSync(qBankPath), qBankBefore, "question-bank.json must be byte-for-byte unchanged");
			assert.deepEqual(fs.readFileSync(srcPath), srcBefore, "Course B source must be untouched");
			assert.deepEqual(fs.readFileSync(assetPath), assetBefore, "Course B asset must be untouched");
			assert.equal(fs.existsSync(path.join(dir, "assets", "course-b", "new_diag.png")), false, "New asset must not be written");

			// W2 (kills M05): Mid-transaction valid external edit to question-bank.json (written AFTER store.transact enters)
			// must reject right before questionBankStore.save AND preserve the external edit on disk byte-for-byte.
			const midTxZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: BUNDLE_SCHEMA_VERSION,
							bundleId: "mid-tx-ext-edit",
							course: { id: "course-b", name: "Chemistry MidTx", examDate: "2026-06-29" },
						}),
						"utf8",
					),
				},
				{ path: "topics.json", data: Buffer.from(JSON.stringify([{ id: "tb-mid", title: "Thermochemistry" }]), "utf8") },
				{ path: "questions.json", data: Buffer.from(JSON.stringify([{ id: "q_b_mid", text: "MidTx Q" }]), "utf8") },
			]);
			const midBegin = await harness.call<{ uploadId: string }>("bundle-import-begin", {
				totalBytes: midTxZip.length,
				sha256: sha256(midTxZip),
				mode: "replace",
			});
			await harness.call("bundle-import-chunk", {
				uploadId: midBegin.uploadId,
				seq: 0,
				base64: midTxZip.toString("base64"),
			});
			const parsedQBank = JSON.parse(qBankBefore.toString("utf8")) as {
				version: number;
				revision: number;
				questions: Array<Record<string, unknown>>;
				styleProfileByContainer: Record<string, string>;
			};
			const externalValidQBankBuf = Buffer.from(
				JSON.stringify(
					{
						...parsedQBank,
						revision: parsedQBank.revision + 1,
						questions: [
							...parsedQBank.questions,
							{
								id: "q_external_writer",
								containerId: "course-a",
								targetKey: null,
								text: "Written externally mid-transaction",
								questionType: "egyéb",
								difficulty: "medium",
								sourceName: null,
								createdAt: "2026-06-01T12:00:00.000Z",
							},
						],
					},
					null,
					"\t",
				) + "\n",
				"utf8",
			);
			let extWritten = false;
			const midCommitInput = {
				uploadId: midBegin.uploadId,
				get todayIso(): string {
					if (!extWritten) {
						extWritten = true;
						fs.writeFileSync(qBankPath, externalValidQBankBuf);
					}
					return "2026-06-01";
				},
			};
			await assert.rejects(
				() => harness.call("bundle-import-commit", midCommitInput),
				/Külső módosítás.*question-bank\.json/i,
			);
			assert.equal(extWritten, true, "Mid-tx external write trigger must have fired");
			assert.deepEqual(
				fs.readFileSync(qBankPath),
				externalValidQBankBuf,
				"M05: external valid edit on question-bank.json must be preserved byte-for-byte",
			);
			assert.deepEqual(fs.readFileSync(statePath), stateBefore, "exam-planner.json must stay unchanged after mid-tx abort");
			assert.deepEqual(fs.readFileSync(srcPath), srcBefore, "Course B source must survive mid-tx abort");
			assert.deepEqual(fs.readFileSync(assetPath), assetBefore, "Course B asset must survive mid-tx abort");

			// Restore clean qBank on disk & let next transact adopt it cleanly before rollback test
			fs.writeFileSync(qBankPath, qBankBefore);

			// WARNING #1 (late-commit qBank rollback): if tx.commit(applied.nextState) throws AFTER questionBankStore.save succeeds
			// (induced via non-file directory at exam-planner.json.bak -> assertSafeChildFile throws inside store.save),
			// question-bank.json must be rolled back to prevQBankState and replaced source/asset files must survive.
			const rollbackZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: BUNDLE_SCHEMA_VERSION,
							bundleId: "late-commit-rollback",
							course: { id: "course-b", name: "Chemistry Rollback", examDate: "2026-06-29" },
						}),
						"utf8",
					),
				},
				{ path: "topics.json", data: Buffer.from(JSON.stringify([{ id: "tb-rb", title: "Electrochemistry" }]), "utf8") },
				{ path: "questions.json", data: Buffer.from(JSON.stringify([{ id: "q_b_should_rollback", text: "Must roll back" }]), "utf8") },
			]);
			fs.unlinkSync(bakPath);
			fs.mkdirSync(bakPath);
			try {
				await assert.rejects(() => importZip(rollbackZip, "replace"));
				const qBankAfterRollback = JSON.parse(fs.readFileSync(qBankPath, "utf8")) as {
					questions: Array<{ id: string }>;
				};
				const qIdsAfterRollback = qBankAfterRollback.questions.map((q) => q.id).sort();
				assert.deepEqual(
					qIdsAfterRollback,
					["q_b_keep", "q_conflict"],
					"question-bank.json must be rolled back to prevQBankState when tx.commit throws",
				);
				assert.deepEqual(fs.readFileSync(statePath), stateBefore, "exam-planner.json must remain untouched on tx.commit failure");
				assert.deepEqual(fs.readFileSync(srcPath), srcBefore, "Deferred replace cleanup must NOT delete source on tx.commit failure");
				assert.deepEqual(fs.readFileSync(assetPath), assetBefore, "Deferred replace cleanup must NOT delete asset on tx.commit failure");
			} finally {
				fs.rmSync(bakPath, { recursive: true, force: true });
				fs.writeFileSync(bakPath, bakBefore);
			}

			// W2: External corrupt disk change on question-bank.json aborts BEFORE modifying/deleting Course B files
			const externalCorrupt = Buffer.from("{corrupt-json", "utf8");
			fs.writeFileSync(qBankPath, externalCorrupt);
			const validReplaceZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: BUNDLE_SCHEMA_VERSION,
							bundleId: "replace-after-ext",
							course: { id: "course-b", name: "Chemistry Updated", examDate: "2026-06-29" },
						}),
						"utf8",
					),
				},
				{ path: "topics.json", data: Buffer.from(JSON.stringify([{ id: "tb-new2", title: "Kinetics" }]), "utf8") },
				{ path: "questions.json", data: Buffer.from(JSON.stringify([{ id: "q_b_new2", text: "New Q" }]), "utf8") },
				{ path: "assets/after_ext.png", data: VALID_PNG },
			]);
			await assert.rejects(() => importZip(validReplaceZip, "replace"), /Külső|kérdésbank/i);
			assert.deepEqual(fs.readFileSync(srcPath), srcBefore, "W2: Course B source must stay untouched on external qBank change");
			assert.deepEqual(fs.readFileSync(assetPath), assetBefore, "W2: Course B asset must stay untouched on external qBank change");
			assert.equal(fs.existsSync(path.join(dir, "assets", "course-b", "after_ext.png")), false);
		} finally {
			harness.abortController.abort();
			dispose?.();
		}
	});

	it("v4.7.1 D4-integration (H2): get-state recommends not_started Topic B over manually understood Topic A in newMaterialRows", async () => {
		const dir = makeTempDir();
		const harness = createBackendHarness({ dataDirectory: dir });
		const dispose = activate(harness.ctx);
		const todayIso = "2026-06-01";
		try {
			const cRes = await harness.call("save-course", {
				name: "Calculus",
				color: "#3b82f6",
				examDate: "2026-06-15",
				bufferDays: 2,
				dailyTarget: 1,
				todayIso,
			});
			const courseId = cRes.state.courses[0]!.id;
			await harness.call("save-topic", {
				courseId,
				title: "Topic A (Understood)",
				status: "understood",
				confidence: 9,
				todayIso,
			});
			const t2 = await harness.call("save-topic", {
				courseId,
				title: "Topic B (Not Started)",
				status: "not_started",
				todayIso,
			});
			const topicBId = t2.state.topics.find((t) => t.title === "Topic B (Not Started)")!.id;

			const snap = await harness.call("get-state", { todayIso });
			assert.equal(snap.smartDashboard.newMaterialRows.length, 1);
			assert.equal(
				snap.smartDashboard.newMaterialRows[0]!.targetKey,
				`topic:${topicBId}`,
				"Backend get-state must recommend Topic B, not manually understood Topic A",
			);
		} finally {
			harness.abortController.abort();
			dispose?.();
		}
	});

	it("v4.7.1 D7-integration (H5): GPS calibration unions overlapping concurrent chats (12 min, never 16 min)", async () => {
		const dir = makeTempDir();
		const todayIso = "2026-06-15";
		const start10 = new Date(2026, 5, 15, 10, 0, 0).getTime();
		const min = 60_000;
		const sessions: ChatListItem[] = [
			{
				id: "chat-ov-1",
				title: "Overlap 1",
				createdAt: new Date(start10).toISOString(),
				updatedAt: new Date(start10 + 8 * min).toISOString(),
				messageCount: 3,
				kind: "practice",
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
			{
				id: "chat-ov-2",
				title: "Overlap 2",
				createdAt: new Date(start10 + 4 * min).toISOString(),
				updatedAt: new Date(start10 + 12 * min).toISOString(),
				messageCount: 3,
				kind: "practice",
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];
		const sessionRecords: Record<string, ChatRecord> = {
			"chat-ov-1": {
				...sessions[0]!,
				messages: [
					{ id: "m1", role: "user", content: "Start 1", timestamp: start10 },
					{ id: "m2", role: "assistant", content: [], timestamp: start10 + 4 * min },
					{ id: "m3", role: "user", content: "End 1", timestamp: start10 + 8 * min },
				],
			} as unknown as ChatRecord,
			"chat-ov-2": {
				...sessions[1]!,
				messages: [
					{ id: "n1", role: "user", content: "Start 2", timestamp: start10 + 4 * min },
					{ id: "n2", role: "assistant", content: [], timestamp: start10 + 8 * min },
					{ id: "n3", role: "user", content: "End 2", timestamp: start10 + 12 * min },
				],
			} as unknown as ChatRecord,
		};

		const harness = createBackendHarness({ dataDirectory: dir, sessions, sessionRecords });
		const dispose = activate(harness.ctx);
		try {
			const cRes = await harness.call("save-course", {
				name: "Physics",
				color: "#ef4444",
				examDate: "2026-06-30",
				bufferDays: 2,
				dailyTarget: 0,
				todayIso,
			});
			const courseId = cRes.state.courses[0]!.id;
			await harness.call("save-topic", {
				courseId,
				title: "Kinematics",
				status: "in_progress",
				confidence: 5,
				linkedSessionIds: ["chat-ov-1", "chat-ov-2"],
				todayIso,
			});

			let snap = await harness.call("get-state", { todayIso });
			for (let i = 0; i < 40 && snap.adaptiveRoadmap.hydratingTelemetry; i += 1) {
				await new Promise((r) => setTimeout(r, 10));
				snap = await harness.call("get-state", { todayIso });
			}
			assert.equal(snap.adaptiveRoadmap.hydratingTelemetry, false);
			assert.equal(
				snap.adaptiveRoadmap.calibration.ewmaActiveDayMinutes,
				12,
				"Overlapping chats (0..8m + 4..12m) must union to 12 active min in GPS calibration, never 16 min",
			);
			const item = snap.adaptiveRoadmap.exams[0]!.remainingItems[0]!;
			assert.equal(item.activeMinutes, 12, "Linked concurrent chats on same topic must union to 12 activeMinutes");
		} finally {
			harness.abortController.abort();
			dispose?.();
		}
	});

	it("v4.7.1 D8 (H7 + W4): exam_planner_get_context(scope='today') includes FSRS-due understood topic and caps todayPractice at 20 rows", async () => {
		const dir = makeTempDir();
		const todayIso = localTodayIso();
		const examDate = addCalendarDays(todayIso, 14);
		const oldDayIso = addCalendarDays(todayIso, -10);
		const oldDayTs = Date.parse(`${oldDayIso}T10:00:00.000Z`);

		const sessions: ChatListItem[] = [];
		const sessionRecords: Record<string, ChatRecord> = {};
		const makeDueChat = (chatId: string) => {
			const item: ChatListItem = {
				id: chatId,
				title: `Practice ${chatId}`,
				createdAt: `${oldDayIso}T10:00:00.000Z`,
				updatedAt: `${oldDayIso}T10:10:00.000Z`,
				messageCount: 4,
				kind: "practice",
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			};
			sessions.push(item);
			sessionRecords[chatId] = {
				...item,
				messages: [
					{
						id: `${chatId}-p`,
						role: "assistant",
						timestamp: oldDayTs,
						content: [{ type: "toolCall", id: `${chatId}-pose`, name: "problem", arguments: { statement: "Q", mode: "recall" } }],
					},
					{
						id: `${chatId}-pr`,
						role: "toolResult",
						toolCallId: `${chatId}-pose`,
						toolName: "problem",
						timestamp: oldDayTs + 10_000,
						isError: false,
						content: [{ type: "text", text: "ok" }],
					},
					{
						id: `${chatId}-cc`,
						role: "assistant",
						timestamp: oldDayTs + 50_000,
						content: [
							{
								type: "toolCall",
								id: `${chatId}-conc`,
								name: "conclude",
								arguments: { outcome: "solvedWithHints", rung: "R1", missClass: null, retest: false, verdict: "ok" },
							},
						],
					},
					{
						id: `${chatId}-c`,
						role: "toolResult",
						toolCallId: `${chatId}-conc`,
						toolName: "conclude",
						timestamp: oldDayTs + 60_000,
						isError: false,
						content: [{ type: "text", text: "ok" }],
					},
				],
			} as unknown as ChatRecord;
		};

		for (let i = 0; i < 23; i += 1) {
			makeDueChat(`due-chat-${i}`);
		}

		const harness = createBackendHarness({ dataDirectory: dir, sessions, sessionRecords });
		const dispose = activate(harness.ctx);
		try {
			const cRes = await harness.call("save-course", {
				name: "Algorithms",
				color: "#3b82f6",
				examDate,
				bufferDays: 2,
				dailyTarget: 2,
				todayIso,
			});
			const courseId = cRes.state.courses[0]!.id;
			const topicIds: string[] = [];
			for (let i = 0; i < 23; i += 1) {
				const tRes = await harness.call("save-topic", {
					courseId,
					title: `Understood Due Topic ${i + 1}`,
					status: "understood",
					confidence: 8,
					notes: `Key note ${i + 1}`,
					linkedSessionIds: [`due-chat-${i}`],
					todayIso,
				});
				topicIds.push(tRes.state.topics.find((t) => t.title === `Understood Due Topic ${i + 1}`)!.id);
			}

			const tools = harness.createTools({ chatId: "chat-other", mode: "teach" } as unknown as PluginToolContext);
			const getCtx = tools.find((t) => t.name === "exam_planner_get_context")!;
			assert.ok(getCtx);

			const res = await getCtx.execute("tc-h7", { scope: "today", includeNotes: true });
			const textBlock = res.content[0] as { type: string; text: string };
			const payload = JSON.parse(textBlock.text) as {
				todayFocus: Array<{ topicId: string; status: string; fsrsDueToday?: boolean }>;
				todayPractice?: Array<{ targetKey: string; kind: string; topicId?: string }>;
				todayPracticeTotalCount?: number;
				todayPracticeTruncated?: boolean;
			};

			assert.ok(Array.isArray(payload.todayPractice), "todayPractice must be present when FSRS-due rows exist");
			assert.equal(payload.todayPractice!.length, 20, "W4: todayPractice must be capped at 20 rows");
			assert.equal(payload.todayPracticeTotalCount, 23, "W4: todayPracticeTotalCount must report full count");
			assert.equal(payload.todayPracticeTruncated, true, "W4: todayPracticeTruncated must be true when >20 rows");
			assert.equal(payload.todayFocus.length, 20, "W4: FSRS-due understood topics merged into todayFocus must be capped at 20");
			assert.ok(
				payload.todayFocus.every((f) => f.status === "understood" && f.fsrsDueToday === true),
				"Merged FSRS-due understood topics must carry fsrsDueToday: true",
			);
			assert.ok(
				payload.todayFocus.some((f) => f.topicId === topicIds[0]),
				"FSRS-due understood topic must appear in todayFocus",
			);
		} finally {
			harness.abortController.abort();
			dispose?.();
		}
	});

	it("v4.7.1 D9 (H8): update-momentum-state preserves state.revision so apply-strategy-plan succeeds, while real planning mutations still reject stale CAS", async () => {
		const dir = makeTempDir();
		const harness = createBackendHarness({ dataDirectory: dir });
		const dispose = activate(harness.ctx);
		const todayIso = "2026-06-15";
		const nowMs = new Date(2026, 5, 15, 11, 0, 0).getTime();
		try {
			const cRes = await harness.call("save-course", {
				name: "Physics",
				color: "#3b82f6",
				examDate: "2026-06-30",
				bufferDays: 2,
				dailyTarget: 0,
				todayIso,
			});
			const courseId = cRes.state.courses[0]!.id;
			const tRes = await harness.call("save-topic", {
				courseId,
				title: "Thermodynamics",
				todayIso,
			});
			const topicId = tRes.state.topics[0]!.id;
			const baseRevision = tRes.state.revision;

			// Trigger momentum persistence (toggle-pause + record-away)
			await harness.call("update-momentum-state", {
				action: "toggle-pause",
				nowMs,
				todayIso,
			});
			await harness.call("update-momentum-state", {
				action: "record-away",
				awayIntervals: [{ startMs: nowMs - 120_000, endMs: nowMs - 60_000 }],
				todayIso,
			});

			const afterMomentum = await harness.call("get-state", { todayIso });
			assert.equal(
				afterMomentum.state.revision,
				baseRevision,
				"H8: commitMomentum must NOT increment planning state.revision",
			);
			const diskState = JSON.parse(fs.readFileSync(path.join(dir, "exam-planner.json"), "utf8")) as {
				revision: number;
				momentum?: { pauses?: unknown[] };
			};
			assert.equal(diskState.revision, baseRevision);
			assert.ok((diskState.momentum?.pauses?.length ?? 0) >= 1, "Momentum telemetry must still be persisted on disk");

			// Strategy plan with baseRevision MUST succeed!
			const applied = await harness.call("apply-strategy-plan", {
				baseRevision,
				effortWeights: { [`topic:${topicId}`]: 2.0 },
				summaryHu: "Strategy after pause",
				triageAdvice: null,
				todayIso,
			});
			assert.deepEqual(applied.state.roadmapOverlay?.effortWeights, { [`topic:${topicId}`]: 2.0 });

			// Now a real planning mutation MUST increment revision and reject stale preview!
			const revBeforeTopicEdit = applied.state.revision;
			const edited = await harness.call("save-topic", {
				id: topicId,
				courseId,
				title: "Thermodynamics Updated",
				todayIso,
			});
			assert.equal(edited.state.revision, revBeforeTopicEdit + 1);
			await assert.rejects(
				() =>
					harness.call("apply-strategy-plan", {
						baseRevision: revBeforeTopicEdit,
						effortWeights: { [`topic:${topicId}`]: 2.2 },
						summaryHu: "Stale preview",
						triageAdvice: null,
						todayIso,
					}),
				/A terv közben módosult, kérj új előnézetet\./,
			);
		} finally {
			harness.abortController.abort();
			dispose?.();
		}
	});
});
