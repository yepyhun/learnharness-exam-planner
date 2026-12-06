import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ChatListItem, GraphNode, GraphSnapshot, PluginBackendContext, PluginManifest } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { BACKUP_FORMAT, type PlannerSnapshot } from "../src/types.ts";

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

interface MockHarness {
	ctx: PluginBackendContext;
	handlers: Map<string, (input: unknown) => unknown | Promise<unknown>>;
	emitted: Array<{ topic: string; data: unknown }>;
	abortController: AbortController;
	call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T>;
}

function createBackendHarness(options: {
	dataDirectory: string;
	sessions?: ChatListItem[];
	graph?: GraphSnapshot;
}): MockHarness {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const emitted: Array<{ topic: string; data: unknown }> = [];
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
			getSession: () => null,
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
