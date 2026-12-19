import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
	ChatListItem,
	GraphSnapshot,
	PluginBackendContext,
	PluginManifest,
	PluginToolContext,
	PluginTools,
} from "learnharness-plugin-api";
import { MAX_READ_SECTION_DESCRIPTION_CHARS, createExamPlannerTools } from "../src/agent-tools.ts";
import { activate } from "../src/backend.ts";
import { createZipBuffer, extractExamBundleZip } from "../src/bundle-io.ts";
import {
	ExamPlannerStore,
	validateCourseRecord,
	validateStrictGrounding,
} from "../src/store.ts";
import type { Course, ExamPlannerState, PlannerSnapshot, Topic } from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ep-strict-ground-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function createBackendHarness(dataDirectory: string) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const toolFactories: Array<PluginTools["create"]> = [];
	const ac = new AbortController();
	const graph: GraphSnapshot = {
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
	};
	const sessions: ChatListItem[] = [];
	const ctx = {
		manifest: {
			apiVersion: 1,
			id: "exam-planner",
			name: "Exam Planner",
			version: "4.11.0",
			minAppVersion: "0.7.0",
		} as PluginManifest,
		directory: dataDirectory,
		dataDirectory,
		signal: ac.signal,
		cleanup: () => {},
		learning: {
			directory: dataDirectory,
			listSessions: () => sessions,
			getSession: () => null,
			graph: () => graph,
			readGraphFile: () => [],
		},
		inference: {
			catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: {}, providers: [] }),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () => {
				throw new Error("unused");
			},
		},
		agents: {},
		workers: {},
		createBackgroundTool: () => {
			throw new Error("unused");
		},
		registerInstructions: () => () => {},
		registerTools: (reg: PluginTools) => {
			toolFactories.push(reg.create);
			return () => {};
		},
		registerQuestionType: () => () => {},
		registerProblemType: () => () => {},
		handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
			handlers.set(name, fn);
			return () => {
				handlers.delete(name);
			};
		},
		events: { on: () => () => {}, emit: () => {} },
	} as unknown as PluginBackendContext;

	const dispose = activate(ctx);
	return {
		async call<T = unknown>(name: string, input?: unknown): Promise<T> {
			const fn = handlers.get(name);
			assert.ok(fn, `missing RPC handler: ${name}`);
			return (await fn(input)) as T;
		},
		createTools(toolCtx: PluginToolContext) {
			return toolFactories.flatMap((f) => f(toolCtx));
		},
		dispose() {
			ac.abort();
			dispose();
		},
	};
}

async function importZipViaRpc(
	h: ReturnType<typeof createBackendHarness>,
	bytes: Buffer,
	mode: "merge" | "replace",
): Promise<void> {
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	const begin = await h.call<{ uploadId: string }>("bundle-import-begin", {
		totalBytes: bytes.length,
		sha256,
		mode,
	});
	await h.call("bundle-import-chunk", {
		uploadId: begin.uploadId,
		seq: 0,
		base64: bytes.toString("base64"),
	});
	await h.call("bundle-import-commit", {
		uploadId: begin.uploadId,
		todayIso: "2026-06-01",
	});
}

async function exportZipViaRpc(h: ReturnType<typeof createBackendHarness>, courseId: string): Promise<Buffer> {
	const begin = await h.call<{ exportId: string; chunkCount: number }>("bundle-export-begin", {
		courseId,
		includeSources: false,
		includeAssets: false,
	});
	const chunks: Buffer[] = [];
	for (let seq = 0; seq < begin.chunkCount; seq += 1) {
		const chunk = await h.call<{ base64: string; done: boolean }>("bundle-export-chunk", {
			exportId: begin.exportId,
			seq,
		});
		chunks.push(Buffer.from(chunk.base64, "base64"));
		if (chunk.done) break;
	}
	return Buffer.concat(chunks);
}

function makeCourse(overrides: Partial<Course> = {}): Course {
	return {
		id: overrides.id ?? "c1",
		name: overrides.name ?? "Gráfelmélet",
		color: overrides.color ?? "#22c55e",
		examDate: overrides.examDate ?? "2026-06-25",
		bufferDays: overrides.bufferDays ?? 3,
		dailyTarget: overrides.dailyTarget ?? 2,
		...(overrides.strictGrounding !== undefined ? { strictGrounding: overrides.strictGrounding } : {}),
		...(overrides.sources !== undefined ? { sources: overrides.sources } : {}),
		createdAt: "2026-06-01T00:00:00.000Z",
		updatedAt: "2026-06-01T00:00:00.000Z",
	};
}

function makeTopic(overrides: Partial<Topic> = {}): Topic {
	return {
		id: overrides.id ?? "t1",
		courseId: overrides.courseId ?? "c1",
		order: overrides.order ?? 0,
		title: overrides.title ?? "Feszítőfák és legrövidebb utak",
		status: overrides.status ?? "in_progress",
		confidence: overrides.confidence ?? 4,
		notes: overrides.notes ?? "Alapjegyzet",
		lastReviewedAt: null,
		linkedSessionIds: overrides.linkedSessionIds ?? [],
		linkedNodeIds: [],
		...(overrides.sourceAnchors !== undefined ? { sourceAnchors: overrides.sourceAnchors } : {}),
		createdAt: "2026-06-01T00:00:00.000Z",
		updatedAt: "2026-06-01T00:00:00.000Z",
	};
}

describe("P0-5: optional invisible strictGrounding course toggle", () => {
	it("validates strictGrounding strictly in store, omits when false/null/undefined in JSON, and round-trips through backup export/import", async () => {
		assert.equal(validateStrictGrounding(undefined), undefined);
		assert.equal(validateStrictGrounding(null), undefined);
		assert.equal(validateStrictGrounding(false), undefined);
		assert.equal(validateStrictGrounding(true), true);
		assert.throws(() => validateStrictGrounding("true"), /strictGrounding/i);
		assert.throws(() => validateStrictGrounding(1), /strictGrounding/i);
		assert.throws(() => validateStrictGrounding({}), /strictGrounding/i);

		const recTrue = validateCourseRecord({
			id: "c-v1",
			name: "Fizikai kémia",
			color: "#22c55e",
			examDate: "2026-06-25",
			bufferDays: 3,
			dailyTarget: 2,
			strictGrounding: true,
			createdAt: "2026-06-01T00:00:00.000Z",
			updatedAt: "2026-06-01T00:00:00.000Z",
		});
		assert.equal(recTrue.strictGrounding, true);

		const recFalse = validateCourseRecord({
			id: "c-v2",
			name: "Fizikai kémia",
			color: "#22c55e",
			examDate: "2026-06-25",
			bufferDays: 3,
			dailyTarget: 2,
			strictGrounding: false,
			createdAt: "2026-06-01T00:00:00.000Z",
			updatedAt: "2026-06-01T00:00:00.000Z",
		});
		assert.equal("strictGrounding" in recFalse, false, "false strictGrounding must not be persisted");

		const dir = makeTempDir("ep-sg-store-");
		const store = new ExamPlannerStore(dir);
		store.load();

		const createdDefault = await store.transact((tx) =>
			tx.upsertCourse(
				{ name: "Elektrodinamika", color: "#3b82f6", examDate: "2026-06-25" },
				"2026-06-01",
			),
		);
		assert.equal("strictGrounding" in createdDefault, false);

		const enabled = await store.transact((tx) =>
			tx.upsertCourse(
				{ id: createdDefault.id, name: "Elektrodinamika", color: "#3b82f6", examDate: "2026-06-25", strictGrounding: true },
				"2026-06-01",
			),
		);
		assert.equal(enabled.strictGrounding, true);
		const diskJsonEnabled = fs.readFileSync(store.statePath, "utf8");
		assert.ok(diskJsonEnabled.includes('"strictGrounding": true'));

		// Omitting strictGrounding on update preserves true
		const preserved = await store.transact((tx) =>
			tx.upsertCourse(
				{ id: createdDefault.id, name: "Elektrodinamika II.", color: "#3b82f6", examDate: "2026-06-25" },
				"2026-06-01",
			),
		);
		assert.equal(preserved.strictGrounding, true);

		// Explicit null clears it cleanly from persisted JSON
		const cleared = await store.transact((tx) =>
			tx.upsertCourse(
				{ id: createdDefault.id, name: "Elektrodinamika II.", color: "#3b82f6", examDate: "2026-06-25", strictGrounding: null },
				"2026-06-01",
			),
		);
		assert.equal("strictGrounding" in cleared, false);
		assert.equal(fs.readFileSync(store.statePath, "utf8").includes("strictGrounding"), false);

		// Backup export/import round-trip via backend RPC
		const hA = createBackendHarness(makeTempDir("ep-sg-bakA-"));
		const hB = createBackendHarness(makeTempDir("ep-sg-bakB-"));
		try {
			await hA.call<PlannerSnapshot>("save-course", {
				name: "Termodinamika",
				color: "#ef4444",
				examDate: "2026-06-28",
				strictGrounding: true,
				todayIso: "2026-06-01",
			});
			const bak = await hA.call<{ json: string }>("export-backup", {});
			assert.ok(bak.json.includes('"strictGrounding": true'));
			const imp = await hB.call<PlannerSnapshot>("import-backup", {
				mode: "replace",
				rawJson: bak.json,
				todayIso: "2026-06-01",
			});
			assert.equal(imp.state.courses[0]!.strictGrounding, true);
		} finally {
			hA.dispose();
			hB.dispose();
		}
	});

	it("exports strictGrounding in ExamBundle manifest only when true and respects merge vs replace precedence on import", async () => {
		const hA = createBackendHarness(makeTempDir("ep-sg-bA-"));
		const hB = createBackendHarness(makeTempDir("ep-sg-bB-"));
		try {
			// Export course with strictGrounding: true
			const snapTrue = await hA.call<PlannerSnapshot>("save-course", {
				name: "Elektrotechnika",
				color: "#22c55e",
				examDate: "2026-06-28",
				strictGrounding: true,
				todayIso: "2026-06-01",
			});
			const courseTrueId = snapTrue.state.courses[0]!.id;
			const zipTrue = await exportZipViaRpc(hA, courseTrueId);
			const extractedTrue = extractExamBundleZip(zipTrue);
			const manifestTrue = extractedTrue.manifest as { course: { strictGrounding?: boolean } };
			assert.equal(manifestTrue.course.strictGrounding, true);

			// Export course WITHOUT strictGrounding -> omitted from manifest
			const snapOff = await hA.call<PlannerSnapshot>("save-course", {
				name: "Etika",
				color: "#3b82f6",
				examDate: "2026-06-29",
				todayIso: "2026-06-01",
			});
			const courseOffId = snapOff.state.courses.find((c) => c.name === "Etika")!.id;
			const zipOff = await exportZipViaRpc(hA, courseOffId);
			const extractedOff = extractExamBundleZip(zipOff);
			const manifestOff = extractedOff.manifest as { course: Record<string, unknown> };
			assert.equal("strictGrounding" in manifestOff.course, false);

			// Import strictGrounding: true bundle into clean B instance
			await importZipViaRpc(hB, zipTrue, "merge");
			const afterTrue = await hB.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-01" });
			assert.equal(afterTrue.state.courses[0]!.strictGrounding, true);

			// Bundle with same courseId omitting strictGrounding:
			// - merge preserves existing strictGrounding: true
			// - replace clears strictGrounding to undefined
			const omitZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "b-omit-1",
							course: { id: courseTrueId, name: "Elektrotechnika", examDate: "2026-06-28" },
						}),
						"utf8",
					),
				},
				{ path: "topics.json", data: Buffer.from("[]", "utf8") },
			]);

			await importZipViaRpc(hB, omitZip, "merge");
			const afterMergeOmit = await hB.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-01" });
			assert.equal(
				afterMergeOmit.state.courses[0]!.strictGrounding,
				true,
				"merge mode must preserve existing strictGrounding when manifest omits it",
			);

			await importZipViaRpc(hB, omitZip, "replace");
			const afterReplaceOmit = await hB.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-01" });
			assert.equal(
				"strictGrounding" in afterReplaceOmit.state.courses[0]!,
				false,
				"replace mode must clear strictGrounding when manifest omits it",
			);
		} finally {
			hA.dispose();
			hB.dispose();
		}
	});

	it("injects strictGrounding per-turn ONLY into bound strict course chat with >=1 source (<=1600 chars, 0 dupes, 0 cross-chat leakage, 0-source no-op)", () => {
		const strictWithSources = makeCourse({
			id: "c-strict",
			name: "Gráfelmélet",
			strictGrounding: true,
			sources: [
				{
					id: "src_alg",
					title: "Algoritmusok Kézikönyv",
					relPath: "sources/c-strict/src_alg.pdf",
					indexRelPath: "sources/c-strict/src_alg.index.json",
					kind: "pdf",
					sha256: "a".repeat(64),
					indexed: true,
					addedAt: "2026-06-01T00:00:00.000Z",
				},
				{
					id: "src_notes",
					title: "Kiegészítő Jegyzet",
					relPath: "sources/c-strict/src_notes.md",
					indexRelPath: "sources/c-strict/src_notes.index.json",
					kind: "md",
					sha256: "b".repeat(64),
					indexed: true,
					addedAt: "2026-06-01T00:00:00.000Z",
				},
			],
		});
		const strictNoSources = makeCourse({
			id: "c-strict-empty",
			name: "Üres Strict Tárgy",
			strictGrounding: true,
		});
		const normalWithSources = makeCourse({
			id: "c-normal",
			name: "Analízis",
			sources: [
				{
					id: "src_anal",
					title: "Analízis Jegyzet",
					relPath: "sources/c-normal/src_anal.pdf",
					indexRelPath: "sources/c-normal/src_anal.index.json",
					kind: "pdf",
					sha256: "c".repeat(64),
					indexed: true,
					addedAt: "2026-06-01T00:00:00.000Z",
				},
			],
		});

		const tStrict = makeTopic({
			id: "t-strict",
			courseId: "c-strict",
			linkedSessionIds: ["chat-strict"],
			sourceAnchors: [{ sourceId: "src_alg", pageStart: 42, pageEnd: 45, heading: "Legrövidebb utak" }],
		});
		const tStrictEmpty = makeTopic({
			id: "t-strict-empty",
			courseId: "c-strict-empty",
			linkedSessionIds: ["chat-strict-empty"],
		});
		const tNormal = makeTopic({
			id: "t-normal",
			courseId: "c-normal",
			linkedSessionIds: ["chat-normal"],
			sourceAnchors: [{ sourceId: "src_anal", pageStart: 1, pageEnd: 3 }],
		});

		const state: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [strictWithSources, strictNoSources, normalWithSources],
			topics: [tStrict, tStrictEmpty, tNormal],
		};

		const dummyGraph: GraphSnapshot = {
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
		};

		const deps = {
			getState: () => state,
			getTodayIso: () => "2026-06-01",
			learning: {
				directory: os.tmpdir(),
				listSessions: () => [],
				getSession: () => null,
				graph: () => dummyGraph,
				readGraphFile: () => [],
			} as unknown as PluginBackendContext["learning"],
			createProposal: async () => {
				throw new Error("unused");
			},
			readSection: () => {
				throw new Error("unused");
			},
		};

		const getReadDesc = (chatId: string): string => {
			const tools = createExamPlannerTools(deps, { chatId, agent: "teacher" } as PluginToolContext);
			const readTool = tools.find((t) => t.name === "exam_planner_read_section");
			assert.ok(readTool);
			return readTool.description;
		};

		const normalDesc = getReadDesc("chat-normal");
		const unboundDesc = getReadDesc("chat-unbound");
		const strictEmptyDesc = getReadDesc("chat-strict-empty");
		const strictDesc1 = getReadDesc("chat-strict");
		const strictDesc2 = getReadDesc("chat-strict");

		// 0 bytes added on non-strict chat, unbound chat (0 cross-chat leak!), and 0-source strict course
		assert.equal(normalDesc, unboundDesc, "non-strict chat must add 0 extra bytes");
		assert.equal(strictEmptyDesc, normalDesc, "strict course with 0 sources must be a 0-byte no-op");
		assert.equal(normalDesc.includes("Forráskötött mód"), false);
		assert.equal(unboundDesc.includes("src_alg"), false, "strict sourceId must NEVER leak to unbound chat");
		assert.equal(normalDesc.includes("src_alg"), false, "strict sourceId must NEVER leak to non-strict chat");

		// Active strict chat: includes rules, anchors with (#sourceId), and remaining course sourceId
		assert.ok(strictDesc1.includes("Forráskötött mód"));
		assert.ok(strictDesc1.includes("A csatolt tananyagban erre nincs megerősítés"));
		assert.ok(strictDesc1.includes('Algoritmusok Kézikönyv (#src_alg) [p. 42–45, "Legrövidebb utak"]'));
		assert.ok(strictDesc1.includes("Kiegészítő Jegyzet (#src_notes)"));
		assert.ok(strictDesc1.length <= MAX_READ_SECTION_DESCRIPTION_CHARS);

		// 0 duplication across repeated turns/calls
		assert.equal(strictDesc1, strictDesc2);
		assert.equal((strictDesc1.match(/Forráskötött mód/g) ?? []).length, 1);

		// Cold Check & Course Mock sessions bound to strict course also receive strict grounding without leakage
		const mockColdState: ExamPlannerState = {
			...state,
			coldCheckSessions: {
				"chat-cold-strict": {
					chatId: "chat-cold-strict",
					courseId: "c-strict",
					topicId: "t-strict",
					startedAt: "2026-06-01T00:00:00.000Z",
					maxItems: 2,
					targetMinutes: 5,
					createdAt: "2026-06-01T00:00:00.000Z",
				},
			},
			courseMockSessions: {
				"chat-mock-strict": {
					chatId: "chat-mock-strict",
					courseId: "c-strict",
					topicIds: ["t-strict"],
					mode: "learner",
					questionCount: 5,
					mistakeWindow: "active_14d",
					createdAt: "2026-06-01T00:00:00.000Z",
				},
			},
		};
		for (const cid of ["chat-cold-strict", "chat-mock-strict"]) {
			const tools = createExamPlannerTools(
				{ ...deps, getState: () => mockColdState },
				{ chatId: cid, agent: "practice" } as PluginToolContext,
			);
			const desc = tools.find((t) => t.name === "exam_planner_read_section")!.description;
			assert.ok(desc.includes("Forráskötött mód"), `${cid} must activate strictGrounding`);
			assert.ok(desc.includes("src_alg"), `${cid} must include bound sourceId`);
			assert.ok(desc.length <= MAX_READ_SECTION_DESCRIPTION_CHARS);
		}

		// Stress test: 20 huge sources + 20 anchors still strictly <= 1600 chars with full rules intact
		const hugeSources = Array.from({ length: 20 }, (_, i) => ({
			id: `src_huge_${i}`,
			title: `Nagyon Hosszú Műszaki Szakkönyv Kötet ${i + 1} — Részletes Kézikönyv`,
			relPath: `sources/c-huge/src_huge_${i}.pdf`,
			indexRelPath: `sources/c-huge/src_huge_${i}.index.json`,
			kind: "pdf" as const,
			sha256: "f".repeat(64),
			indexed: true,
			addedAt: "2026-06-01T00:00:00.000Z",
		}));
		const hugeCourse = makeCourse({
			id: "c-huge",
			name: "Hatalmas Tárgy",
			strictGrounding: true,
			sources: hugeSources,
		});
		const hugeTopic = makeTopic({
			id: "t-huge",
			courseId: "c-huge",
			linkedSessionIds: ["chat-huge"],
			sourceAnchors: hugeSources.map((s, i) => ({
				sourceId: s.id,
				pageStart: i + 1,
				pageEnd: i + 10,
				heading: `Fejezet ${i + 1}: Hosszú cím leírása`,
			})),
		});
		const hugeTools = createExamPlannerTools(
			{
				...deps,
				getState: () => ({
					version: 2,
					revision: 1,
					courses: [hugeCourse],
					topics: [hugeTopic],
				}),
			},
			{ chatId: "chat-huge", agent: "teacher" } as PluginToolContext,
		);
		const hugeDesc = hugeTools.find((t) => t.name === "exam_planner_read_section")!.description;
		assert.ok(
			hugeDesc.length <= MAX_READ_SECTION_DESCRIPTION_CHARS,
			`description exceeded ${MAX_READ_SECTION_DESCRIPTION_CHARS}: ${hugeDesc.length}`,
		);
		assert.ok(hugeDesc.includes("A csatolt tananyagban erre nincs megerősítés"), "core rules must never be truncated");
	});
});
