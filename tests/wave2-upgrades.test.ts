import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
	ChatListItem,
	GraphNode,
	GraphSnapshot,
	PluginBackendContext,
	PluginFrontendContext,
	PluginManifest,
	PluginTools,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { BUNDLE_SCHEMA_VERSION, createZipBuffer, extractExamBundleZip } from "../src/bundle-io.ts";
import {
	buildPracticePrompt,
	buildStudyPrompt,
	collectOverBudgetNotes,
	findCrossTopicOverlap,
	formatCourseLearningProfileLine,
	formatCrossTopicOverlapBlock,
} from "../src/planner.ts";
import { validateCourseRecord } from "../src/store.ts";
import {
	BACKUP_FORMAT,
	EXAM_PLANNER_STATE_VERSION,
	LAUNCH_COURSE_NOTES_BUDGET,
	LAUNCH_TOPIC_NOTES_BUDGET,
	type BundleExportBeginResult,
	type BundleExportChunkResult,
	type BundleImportCommitResult,
	type Course,
	type ImportBackupResult,
	type PlannerSnapshot,
	type PrepareSessionLaunchResult,
	type PrepareSmartPracticeLaunchResult,
	type Topic,
} from "../src/types.ts";
import { mountPlannerView, renderBudgetOverflowBanner } from "../src/view.ts";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");
const tempDirs: string[] = [];

function makeTempDir(prefix = "ep-wave2-"): string {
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

function sha256Hex(buf: Buffer | Uint8Array): string {
	return createHash("sha256").update(buf).digest("hex");
}

function makeCourse(overrides: Partial<Course> = {}): Course {
	return {
		id: overrides.id ?? "c-1",
		name: overrides.name ?? "Fizikai kémia",
		color: overrides.color ?? "#3b82f6",
		examDate: overrides.examDate ?? "2026-07-10",
		bufferDays: overrides.bufferDays ?? 3,
		dailyTarget: overrides.dailyTarget ?? 3,
		...(overrides.courseNotes !== undefined ? { courseNotes: overrides.courseNotes } : {}),
		...(overrides.learningDepth !== undefined ? { learningDepth: overrides.learningDepth } : {}),
		...(overrides.learningPace !== undefined ? { learningPace: overrides.learningPace } : {}),
		createdAt: "2026-05-01T08:00:00.000Z",
		updatedAt: "2026-05-01T08:00:00.000Z",
	};
}

function makeTopic(overrides: Partial<Topic> = {}): Topic {
	return {
		id: overrides.id ?? "t-1",
		courseId: overrides.courseId ?? "c-1",
		order: overrides.order ?? 0,
		title: overrides.title ?? "Akciós potenciál",
		status: overrides.status ?? "not_started",
		confidence: overrides.confidence ?? 1,
		notes: overrides.notes ?? "",
		lastReviewedAt: overrides.lastReviewedAt ?? null,
		linkedSessionIds: overrides.linkedSessionIds ?? [],
		linkedNodeIds: overrides.linkedNodeIds ?? [],
		createdAt: "2026-05-01T08:00:00.000Z",
		updatedAt: "2026-05-01T08:00:00.000Z",
	};
}

function createWave2Harness(opts: {
	dataDirectory: string;
	learningDirectory?: string;
	sessions?: ChatListItem[];
	graph?: GraphSnapshot;
}) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const toolFactories: PluginTools[] = [];
	const abortController = new AbortController();

	const sessions: ChatListItem[] = opts.sessions ?? [];
	const graph: GraphSnapshot = opts.graph ?? {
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

	const manifest: PluginManifest = {
		apiVersion: 1,
		id: "exam-planner",
		name: "Vizsgatervező",
		version: "4.6.0",
		minAppVersion: "0.7.0",
		main: "main.js",
		backend: "backend.cjs",
	};

	const ctx: PluginBackendContext = {
		pluginId: "exam-planner",
		manifest,
		directory: opts.dataDirectory,
		dataDirectory: opts.dataDirectory,
		signal: abortController.signal,
		cleanup: () => undefined,
		handle(name: string, fn: (input: unknown) => unknown | Promise<unknown>) {
			handlers.set(name, fn);
			return () => {
				handlers.delete(name);
			};
		},
		events: {
			on: () => () => undefined,
			emit() {},
		},
		registerInstructions() {
			return () => {};
		},
		registerTools(factory: PluginTools) {
			toolFactories.push(factory);
			return () => {};
		},
		registerHttpRoute() {
			return () => {};
		},
		learning: {
			directory: opts.learningDirectory ?? opts.dataDirectory,
			listSessions: () => sessions,
			getSession: () => null,
			graph: () => graph,
			readGraphFile: () => {
				throw new Error("unused");
			},
		},
		inference: {
			catalog: async () => ({ providers: [], defaultProvider: null, defaultModel: null }),
			complete: async () => {
				throw new Error("LLM call must NOT happen in deterministic Wave 2 flows");
			},
		} as unknown as PluginBackendContext["inference"],
		logger: {
			info() {},
			warn() {},
			error() {},
			debug() {},
		},
	} as unknown as PluginBackendContext;

	activate(ctx);

	return {
		async call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> {
			const fn = handlers.get(name);
			if (!fn) throw new Error(`Missing handler: ${name}`);
			return (await fn(input)) as T;
		},
		getTools(chatId: string, agent: "teacher" | "practice" | "prober" = "practice") {
			return toolFactories.flatMap((f) => f.create({ chatId, agent, pluginId: "exam-planner" } as never));
		},
		dispose() {
			abortController.abort();
		},
	};
}

async function importZipBundle(
	h: ReturnType<typeof createWave2Harness>,
	zipBuf: Buffer,
	mode: "merge" | "replace",
	todayIso = "2026-06-10",
): Promise<BundleImportCommitResult> {
	const begin = await h.call<{ uploadId: string }>("bundle-import-begin", {
		totalBytes: zipBuf.length,
		sha256: sha256Hex(zipBuf),
		mode,
	});
	await h.call("bundle-import-chunk", {
		uploadId: begin.uploadId,
		seq: 0,
		base64: zipBuf.toString("base64"),
	});
	return h.call<BundleImportCommitResult>("bundle-import-commit", {
		uploadId: begin.uploadId,
		mode,
		todayIso,
	});
}

async function exportZipBundle(
	h: ReturnType<typeof createWave2Harness>,
	courseId: string,
): Promise<Buffer> {
	const begin = await h.call<BundleExportBeginResult>("bundle-export-begin", {
		courseId,
		includeSources: false,
		includeAssets: false,
	});
	const chunks: Buffer[] = [];
	for (let seq = 0; seq < begin.chunkCount; seq += 1) {
		const chunk = await h.call<BundleExportChunkResult>("bundle-export-chunk", {
			exportId: begin.exportId,
			seq,
		});
		chunks.push(Buffer.from(chunk.base64, "base64"));
	}
	return Buffer.concat(chunks);
}

// Lightweight fake DOM for E2 UI assertions (mirrors card-health-softwire.test.ts)
class FakeDomNode {
	tagName: string;
	className = "";
	textContent = "";
	title = "";
	value = "";
	checked = false;
	hidden = false;
	disabled = false;
	selected = false;
	children: FakeDomNode[] = [];
	attrs = new Map<string, string>();
	style: Record<string, string> = {};
	dataset: Record<string, string> = {};
	listeners = new Map<string, Array<() => void>>();
	focus(): void {}

	constructor(tagName: string) {
		this.tagName = tagName.toLowerCase();
	}
	appendChild(child: FakeDomNode): FakeDomNode {
		this.children.push(child);
		return child;
	}
	append(...nodes: Array<FakeDomNode | string>): void {
		for (const n of nodes) {
			if (typeof n === "string") {
				const txt = new FakeDomNode("#text");
				txt.textContent = n;
				this.children.push(txt);
			} else {
				this.children.push(n);
			}
		}
	}
	replaceChildren(...nodes: Array<FakeDomNode | string>): void {
		this.children = [];
		this.append(...nodes);
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
		if (k === "title") this.title = v;
		if (k === "value") this.value = v;
	}
	getAttribute(k: string): string | null {
		if (k === "title" && this.title) return this.title;
		return this.attrs.get(k) ?? null;
	}
	addEventListener(type: string, fn: () => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	click(): void {
		for (const fn of this.listeners.get("click") ?? []) fn();
	}
	classList = {
		toggle: (cls: string, force?: boolean) => {
			const set = new Set(this.className.split(/\s+/).filter(Boolean));
			const shouldAdd = force === undefined ? !set.has(cls) : force;
			if (shouldAdd) set.add(cls);
			else set.delete(cls);
			this.className = [...set].join(" ");
		},
		add: (cls: string) => this.classList.toggle(cls, true),
		remove: (cls: string) => this.classList.toggle(cls, false),
		contains: (cls: string) => this.className.split(/\s+/).includes(cls),
	};
	get fullText(): string {
		return [this.textContent, ...this.children.map((c) => c.fullText)].filter(Boolean).join(" ");
	}
	findAll(pred: (n: FakeDomNode) => boolean): FakeDomNode[] {
		const out: FakeDomNode[] = [];
		if (pred(this)) out.push(this);
		for (const c of this.children) out.push(...c.findAll(pred));
		return out;
	}
}

async function withFakeDocument<T>(fn: () => Promise<T> | T): Promise<T> {
	const g = globalThis as Record<string, unknown>;
	const prevDoc = g.document;
	const prevInput = g.HTMLInputElement;
	const prevTextarea = g.HTMLTextAreaElement;
	const prevSelect = g.HTMLSelectElement;
	const fakeDoc = {
		activeElement: null,
		createElement: (tag: string) => new FakeDomNode(tag),
		createTextNode: (text: string) => {
			const n = new FakeDomNode("#text");
			n.textContent = text;
			return n;
		},
	};
	g.document = fakeDoc;
	g.HTMLInputElement = class FakeHTMLInputElement {};
	g.HTMLTextAreaElement = class FakeHTMLTextAreaElement {};
	g.HTMLSelectElement = class FakeHTMLSelectElement {};
	try {
		return await fn();
	} finally {
		if (prevDoc === undefined) delete g.document;
		else g.document = prevDoc;
		if (prevInput === undefined) delete g.HTMLInputElement;
		else g.HTMLInputElement = prevInput;
		if (prevTextarea === undefined) delete g.HTMLTextAreaElement;
		else g.HTMLTextAreaElement = prevTextarea;
		if (prevSelect === undefined) delete g.HTMLSelectElement;
		else g.HTMLSelectElement = prevSelect;
	}
}

describe("Wave 2 — A.4 (D1, E1, E2): Prompt-keret túllépés láthatóság", () => {
	it("D1 + E1 + WARNING #1: .zip import (merge) megőrzi a haladást, pontos túllépést jelent, és merge-nél nem ad hamis riasztást a régi adatokra", async () => {
		const dataDir = makeTempDir();
		const h = createWave2Harness({ dataDirectory: dataDir });
		try {
			// Seed existing course & live topic with progress
			const seedZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							confidenceScale: 10,
							bundleId: "b-seed",
							exportedAt: "2026-06-01T00:00:00.000Z",
							course: {
								id: "course_bio",
								name: "Biokémia",
								color: "#3b82f6",
								examDate: "2026-07-15",
								bufferDays: 3,
								dailyTarget: 2,
								courseNotes: "C".repeat(5_000),
							},
						}),
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(
						JSON.stringify([
							{ id: "t_live", courseId: "course_bio", order: 0, title: "Glikolízis", notes: "Rövid" },
							{ id: "t_old_big", courseId: "course_bio", order: 1, title: "Régi nagy tétel", notes: "O".repeat(9_200) },
						]),
					),
				},
				{ path: "questions.json", data: Buffer.from(JSON.stringify({ questions: [] })) },
			]);
			const seedRes = await importZipBundle(h, seedZip, "replace");
			assert.equal(seedRes.courseNotesOverBudget, true);
			assert.equal(seedRes.overBudgetTopics.length, 1);
			assert.equal(seedRes.overBudgetTopics[0]!.id, "t_old_big");
			assert.equal(seedRes.overBudgetTopics[0]!.length, 9_200);
			assert.equal(seedRes.overBudgetTopics[0]!.budget, LAUNCH_TOPIC_NOTES_BUDGET);

			// Update t_live with real student progress (understood, conf: 8, linkedSessionIds: ["s1"])
			await h.call("save-topic", {
				id: "t_live",
				courseId: "course_bio",
				title: "Glikolízis",
				status: "understood",
				confidence: 8,
				notes: "Rövid",
				linkedSessionIds: ["s1"],
				todayIso: "2026-06-10",
			});

			// D1: Merge .zip with 9 500-char t_live + 5 000-char courseNotes
			const d1Zip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							confidenceScale: 10,
							bundleId: "b-d1",
							exportedAt: "2026-06-10T00:00:00.000Z",
							course: {
								id: "course_bio",
								name: "Biokémia",
								color: "#3b82f6",
								examDate: "2026-07-15",
								bufferDays: 3,
								dailyTarget: 2,
								courseNotes: "N".repeat(5_000),
							},
						}),
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(
						JSON.stringify([
							{ id: "t_live", courseId: "course_bio", order: 0, title: "Glikolízis frissített", notes: "X".repeat(9_500) },
						]),
					),
				},
				{ path: "questions.json", data: Buffer.from(JSON.stringify({ questions: [] })) },
			]);
			const d1Res = await importZipBundle(h, d1Zip, "merge");
			assert.equal(d1Res.courseNotesOverBudget, true);
			assert.equal(d1Res.overBudgetTopics.length, 1);
			assert.equal(d1Res.overBudgetTopics[0]!.id, "t_live");
			assert.equal(d1Res.overBudgetTopics[0]!.length, 9_500);

			// Verify merge preserved progress on t_live
			const afterD1 = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
			const liveTopic = afterD1.state.topics.find((t) => t.id === "t_live")!;
			assert.equal(liveTopic.status, "understood");
			assert.equal(liveTopic.confidence, 8);
			assert.deepEqual(liveTopic.linkedSessionIds, ["s1"]);
			assert.equal(liveTopic.notes.length, 9_500);

			// Plan Arbiter WARNING #1: merge .zip WITHOUT courseNotes and WITH only a short topic -> 0 false alerts!
			const shortMergeZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							confidenceScale: 10,
							bundleId: "b-short-merge",
							exportedAt: "2026-06-10T00:00:00.000Z",
							course: {
								id: "course_bio",
								name: "Biokémia",
								color: "#3b82f6",
								examDate: "2026-07-15",
							},
						}),
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(
						JSON.stringify([
							{ id: "t_small_new", courseId: "course_bio", order: 2, title: "Citromsavciklus", notes: "Rövid jegyzet" },
						]),
					),
				},
				{ path: "questions.json", data: Buffer.from(JSON.stringify({ questions: [] })) },
			]);
			const shortRes = await importZipBundle(h, shortMergeZip, "merge");
			assert.equal(shortRes.courseNotesOverBudget, false, "WARNING #1: existing courseNotes fallback must NOT trigger alert");
			assert.deepEqual(shortRes.overBudgetTopics, [], "WARNING #1: pre-existing big topics must NOT trigger alert");

			// Existing courseNotes still preserved in state
			const afterShort = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
			assert.equal(afterShort.state.courses[0]!.courseNotes?.length, 5_000);
		} finally {
			h.dispose();
		}
	});

	it("D1 + E1: JSON backup merge (régi 10k + új 9.5k) csak az új payload túllépését jelenti", async () => {
		const dataDir = makeTempDir();
		const h = createWave2Harness({ dataDirectory: dataDir });
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Analitikai kémia",
				color: "#10b981",
				examDate: "2026-07-20",
				courseNotes: "R".repeat(4_500),
				todayIso: "2026-06-10",
			});
			const courseId = cSnap.state.courses[0]!.id;
			await h.call("save-topic", {
				courseId,
				title: "Régi 10k tétel",
				notes: "A".repeat(10_000),
				todayIso: "2026-06-10",
			});

			const payload = {
				format: BACKUP_FORMAT,
				version: EXAM_PLANNER_STATE_VERSION,
				exportedAt: "2026-06-10T10:00:00.000Z",
				courses: [
					makeCourse({ id: "c_new", name: "Új tantárgy", courseNotes: "Rövid irányelv" }),
				],
				topics: [
					makeTopic({ id: "t_new_big", courseId: "c_new", title: "Új 9.5k tétel", notes: "B".repeat(9_500) }),
					makeTopic({ id: "t_new_ok", courseId: "c_new", title: "Új rövid tétel", notes: "OK" }),
				],
			};

			const mergeRes = await h.call<ImportBackupResult>("import-backup", {
				mode: "merge",
				rawJson: JSON.stringify(payload),
				todayIso: "2026-06-10",
			});

			assert.equal(mergeRes.overBudgetTopics?.length, 1);
			assert.equal(mergeRes.overBudgetTopics?.[0]!.id, "t_new_big");
			assert.equal(mergeRes.overBudgetTopics?.[0]!.length, 9_500);
			assert.equal(mergeRes.overBudgetCourses?.length ?? 0, 0, "Existing course >4k must NOT be reported on merge");
		} finally {
			h.dispose();
		}
	});

	it("E2: collectOverBudgetNotes, renderBudgetOverflowBanner (0-cap & 5-title cap) és view.ts UI jelzések", async () => {
		const report = collectOverBudgetNotes(
			[
				makeCourse({ id: "c1", name: "Túl hosszú", courseNotes: " ".repeat(10) + "A".repeat(LAUNCH_COURSE_NOTES_BUDGET + 1) }),
				makeCourse({ id: "c2", name: "Határon", courseNotes: "B".repeat(LAUNCH_COURSE_NOTES_BUDGET) }),
			],
			[
				makeTopic({ id: "t1", title: "Túl nagy", notes: "Z".repeat(LAUNCH_TOPIC_NOTES_BUDGET + 1) }),
				makeTopic({ id: "t2", title: "Határon", notes: "Y".repeat(LAUNCH_TOPIC_NOTES_BUDGET) }),
			],
		);
		assert.equal(report.overBudgetCourses.length, 1);
		assert.equal(report.overBudgetCourses[0]!.id, "c1");
		assert.equal(report.overBudgetTopics.length, 1);
		assert.equal(report.overBudgetTopics[0]!.id, "t1");

		await withFakeDocument(async () => {
			// 0 overflow -> null (0 extra DOM)
			assert.equal(renderBudgetOverflowBanner({ overBudgetTopics: [], overBudgetCourses: [], courseNotesOverBudget: false }), null);

			// 7 overflowing topics -> max 5 titles + "+2 további" + exam_planner_get_context
			const sevenTopics = Array.from({ length: 7 }, (_, i) => ({
				id: `t-${i}`,
				title: `Hosszú tétel ${i + 1}`,
				length: 9_000 + i,
				budget: LAUNCH_TOPIC_NOTES_BUDGET,
			}));
			const banner = renderBudgetOverflowBanner({
				overBudgetTopics: sevenTopics,
				courseNotesOverBudget: true,
			}) as unknown as FakeDomNode | null;
			assert.ok(banner, "Banner kell túllépésnél");
			const text = banner.fullText;
			assert.ok(text.includes("exam_planner_get_context"), "Mention exam_planner_get_context");
			assert.ok(text.includes("Hosszú tétel 5"), "Should include 5th title");
			assert.ok(!text.includes("Hosszú tétel 6"), "Should cap listed titles at 5");
			assert.ok(text.includes("+2 további"), "Should indicate +2 további");
		});

		// Full mountPlannerView check: over-budget vs under-budget pills & profile pills
		const dataDir = makeTempDir();
		const h = createWave2Harness({ dataDirectory: dataDir });
		try {
			const cBig = await h.call<PlannerSnapshot>("save-course", {
				name: "Nagy kurzus",
				color: "#3b82f6",
				examDate: "2026-07-15",
				courseNotes: "I".repeat(4_500),
				learningDepth: "deep",
				learningPace: "sprint",
				todayIso: "2026-06-10",
			});
			const cBigId = cBig.state.courses[0]!.id;
			await h.call("save-topic", {
				courseId: cBigId,
				title: "Nagy tétel",
				notes: "N".repeat(8_500),
				todayIso: "2026-06-10",
			});
			await h.call("save-topic", {
				courseId: cBigId,
				title: "Kicsi tétel",
				notes: "Rövid",
				todayIso: "2026-06-10",
			});
			const snapBig = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });

			await withFakeDocument(async () => {
				const container = new FakeDomNode("div");
				const ac = new AbortController();
				const mockCtx = {
					call: async (op: string) => {
						if (op === "get-state") return snapBig;
						throw new Error(`unexpected op ${op}`);
					},
					onNotification: () => () => undefined,
					onResync: () => () => undefined,
					onAppEvent: () => () => undefined,
					app: { openSession: () => undefined, navigate: () => undefined },
					ui: {
						mountBadge: (el: FakeDomNode, o: { text: string }) => {
							el.textContent = o.text;
							return { dispose: () => undefined, update: () => undefined };
						},
						mountButton: (el: FakeDomNode, o: { label: string }) => {
							el.textContent = o.label;
							return { dispose: () => undefined, update: () => undefined };
						},
						openDialog: () => ({ dispose: () => undefined }),
					},
				} as unknown as PluginFrontendContext;

				const unmount = mountPlannerView(mockCtx, container as unknown as HTMLElement, ac.signal);
				try {
					await new Promise((r) => setTimeout(r, 15));
					const coursesTab = container.findAll((n) => n.tagName === "button" && n.textContent.startsWith("Tantárgyak"))[0];
					assert.ok(coursesTab);
					coursesTab.click();

					const budgetPills = container.findAll((n) => n.className.includes("ep-budget-pill"));
					// 1 course header pill ("Irányelvek >4k") + 1 topic row pill (">8k kar."), NOT on "Kicsi tétel"
					assert.equal(budgetPills.length, 2);
					const pillTexts = budgetPills.map((p) => p.textContent);
					assert.ok(pillTexts.includes("Irányelvek >4k"));
					assert.ok(pillTexts.includes(">8k kar."));
					for (const p of budgetPills) {
						assert.ok(p.title.includes("exam_planner_get_context"), `Tooltip must mention exam_planner_get_context, got: ${p.title}`);
					}

					const profilePills = container.findAll((n) => n.className.includes("ep-profile-pill"));
					assert.ok(profilePills.length >= 1, "Profile pill must render when learningDepth/learningPace is set");
				} finally {
					ac.abort();
					unmount();
				}
			});

			// Now verify 0 budget pills and 0 profile pills when under budget & profile undefined
			const dataDir2 = makeTempDir();
			const h2 = createWave2Harness({ dataDirectory: dataDir2 });
			try {
				const cSmall = await h2.call<PlannerSnapshot>("save-course", {
					name: "Kicsi kurzus",
					color: "#10b981",
					examDate: "2026-07-15",
					courseNotes: "Rövid",
					todayIso: "2026-06-10",
				});
				await h2.call("save-topic", {
					courseId: cSmall.state.courses[0]!.id,
					title: "Kicsi tétel",
					notes: "Rövid",
					todayIso: "2026-06-10",
				});
				const snapSmall = await h2.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
				await withFakeDocument(async () => {
					const container = new FakeDomNode("div");
					const ac = new AbortController();
					const mockCtx = {
						call: async () => snapSmall,
						onNotification: () => () => undefined,
						onResync: () => () => undefined,
						onAppEvent: () => () => undefined,
						app: { openSession: () => undefined, navigate: () => undefined },
						ui: {
							mountBadge: (el: FakeDomNode, o: { text: string }) => {
								el.textContent = o.text;
								return { dispose: () => undefined, update: () => undefined };
							},
							mountButton: (el: FakeDomNode, o: { label: string }) => {
								el.textContent = o.label;
								return { dispose: () => undefined, update: () => undefined };
							},
							openDialog: () => ({ dispose: () => undefined }),
						},
					} as unknown as PluginFrontendContext;
					const unmount = mountPlannerView(mockCtx, container as unknown as HTMLElement, ac.signal);
					try {
						await new Promise((r) => setTimeout(r, 15));
						const coursesTab = container.findAll((n) => n.tagName === "button" && n.textContent.startsWith("Tantárgyak"))[0];
						coursesTab?.click();
						assert.equal(container.findAll((n) => n.className.includes("ep-budget-pill")).length, 0);
						assert.equal(container.findAll((n) => n.className.includes("ep-profile-pill")).length, 0);
					} finally {
						ac.abort();
						unmount();
					}
				});
			} finally {
				h2.dispose();
			}
		} finally {
			h.dispose();
		}
	});
});

describe("Wave 2 — B.2 (D3, D4, E3, E4, WARNING #2): Cross-topic overlap", () => {
	it("D3 + E3: Na+/K+-ATPáz, membránpotenciálja, glikolízisben↔glikolízis match, <=8 sor, <=1200 kar., szanitizáció, directPropIds & arg_* kizárás", () => {
		const propAtpase: GraphNode = {
			id: "p_atpase",
			name: "Na+/K+-ATPáz",
			statement: "Aktív transzporttal fenntartja az iongradienst <script>alert(1)</script>.",
			aliases: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			provenance: [],
		};
		const propMembrane: GraphNode = {
			id: "p_membrane",
			name: "Nyugalmi membránpotenciál",
			statement: "A biológiai membránpotenciál értéke a K+ permeabilitástól függ.",
			aliases: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			provenance: [],
		};
		const propGlycolysis: GraphNode = {
			id: "p_glyco",
			name: "Glikolízis",
			statement: "A glikolízis a citoplazmában játszódik le.",
			aliases: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			provenance: [],
		};
		const propDirect: GraphNode = {
			id: "p_direct",
			name: "Glikolízis közvetlen",
			statement: "Közvetlenül kötött glikolízis állítás.",
			aliases: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			provenance: [],
		};
		const propArg: GraphNode = {
			id: "arg_synthetic_1",
			name: "Glikolízis szintetikus",
			statement: "SOHA NE JELENJEN MEG",
			aliases: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			provenance: [],
		};
		const propOtherCourse: GraphNode = {
			id: "p_other_course",
			name: "Glikolízis másik kurzus",
			statement: "Másik kurzus tétele nem keveredhet ide.",
			aliases: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			provenance: [],
		};

		const propMap = new Map<string, GraphNode>([
			[propAtpase.id, propAtpase],
			[propMembrane.id, propMembrane],
			[propGlycolysis.id, propGlycolysis],
			[propDirect.id, propDirect],
			[propArg.id, propArg],
			[propOtherCourse.id, propOtherCourse],
		]);

		const targetTopic = makeTopic({
			id: "t_target",
			courseId: "c1",
			title: "Ingerületvezetés és energiaellátás",
			notes: "A Na+/K+-ATPáz és a nyugalmi membránpotenciálja mellett a glikolízisben termelődő ATP kulcsfontosságú.",
			linkedNodeIds: ["p_direct"],
		});
		const siblingTopic = makeTopic({
			id: "t_sib",
			courseId: "c1",
			title: "Biomembrán transzport <tag>",
			linkedNodeIds: ["p_atpase", "p_membrane", "p_glyco", "p_direct", "arg_synthetic_1"],
		});
		const otherCourseTopic = makeTopic({
			id: "t_other",
			courseId: "c2",
			title: "Másik kurzus",
			linkedNodeIds: ["p_other_course"],
		});

		const overlaps = findCrossTopicOverlap({
			courseId: "c1",
			targetTopicId: "t_target",
			targetTitle: targetTopic.title,
			targetNotes: targetTopic.notes,
			directPropIds: new Set(["p_direct"]),
			courseTopics: [targetTopic, siblingTopic, otherCourseTopic],
			propositionMap: propMap,
			propIdsByChatId: new Map(),
		});

		const ids = overlaps.map((o) => o.propId);
		assert.ok(ids.includes("p_atpase"), "Na+/K+-ATPáz must match");
		assert.ok(ids.includes("p_membrane"), "membránpotenciálja <-> membránpotenciál must match");
		assert.ok(ids.includes("p_glyco"), "glikolízisben <-> glikolízis must match");
		assert.ok(!ids.includes("p_direct"), "directPropIds must be excluded");
		assert.ok(!ids.includes("arg_synthetic_1"), "arg_* must be excluded");
		assert.ok(!ids.includes("p_other_course"), "other course topics must be excluded");

		const block = formatCrossTopicOverlapBlock(overlaps, 1_200);
		assert.ok(block);
		assert.ok(block.startsWith("<cross_topic_overlap>\nPreviously encountered in other topics (encounter ≠ mastery — verify rather than assume):"));
		assert.ok(block.endsWith("</cross_topic_overlap>"));
		assert.ok(block.length <= 1_200);
		// Body must have no raw < or >
		const inner = block.slice("<cross_topic_overlap>".length, -"</cross_topic_overlap>".length);
		assert.ok(!inner.includes("<") && !inner.includes(">"), `Sanitization failed: ${inner}`);

		// 30 overlapping propositions -> <= 8 lines and <= 1200 chars
		const manyProps = new Map<string, GraphNode>();
		const manyIds: string[] = [];
		for (let i = 0; i < 30; i += 1) {
			const id = `p_many_${i}`;
			manyIds.push(id);
			manyProps.set(id, {
				id,
				name: `Glikolízis lépés ${i}`,
				statement: `A glikolízis enzimreakció részletes mechanizmusa és szabályozása ${"x".repeat(80)} (${i}).`,
				aliases: [],
				createdAt: "2026-05-01T00:00:00.000Z",
				provenance: [],
			});
		}
		const manyRes = findCrossTopicOverlap({
			courseId: "c1",
			targetTopicId: "t_target",
			targetTitle: "Glikolízis szabályozása",
			targetNotes: "Glikolízis enzimreakció",
			directPropIds: new Set(),
			courseTopics: [
				makeTopic({ id: "t_target", courseId: "c1" }),
				makeTopic({ id: "t_many", courseId: "c1", title: "Testvér", linkedNodeIds: manyIds }),
			],
			propositionMap: manyProps,
			propIdsByChatId: new Map(),
		});
		assert.ok(manyRes.length <= 8, `Expected <= 8 items, got ${manyRes.length}`);
		const manyBlock = formatCrossTopicOverlapBlock(manyRes, 1_200)!;
		assert.ok(manyBlock.length <= 1_200, `Expected <= 1200 chars, got ${manyBlock.length}`);
		const bulletLines = manyBlock.split("\n").filter((l) => l.startsWith("- "));
		assert.ok(bulletLines.length <= 8 && bulletLines.length > 0);

		// R1 WARNING #2: stopword-only prop.name ("The one") must NOT produce a false phrase-hit!
		const stopwordProp: GraphNode = {
			id: "p_stopword_only",
			name: "The one",
			statement: "Unrelated generic remark.",
			aliases: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			provenance: [],
		};
		const stopwordRes = findCrossTopicOverlap({
			courseId: "c1",
			targetTopicId: "t_target",
			targetTitle: "The one concept",
			targetNotes: "Detailed discussion of the one concept.",
			directPropIds: new Set(),
			courseTopics: [
				makeTopic({ id: "t_target", courseId: "c1" }),
				makeTopic({ id: "t_sw", courseId: "c1", title: "Sibling", linkedNodeIds: ["p_stopword_only"] }),
			],
			propositionMap: new Map([[stopwordProp.id, stopwordProp]]),
			propIdsByChatId: new Map(),
		});
		assert.deepEqual(stopwordRes, [], 'Stopword-only prop.name ("The one") must NOT match "The one concept"');
	});

	it("D4 + E4: Üres / sérült gráf (propositions:[], nem-string statement, arg_123, árva ID) -> 0 throw, [], nincs blokk", () => {
		const brokenMap = new Map<string, GraphNode>([
			["arg_123", { id: "arg_123", name: "Glikolízis", statement: "Bad", aliases: [], createdAt: "", provenance: [] }],
			["p_bad", { id: "p_bad", name: "Glikolízis", statement: 42 as unknown as string, aliases: [], createdAt: "", provenance: [] }],
		]);
		const res = findCrossTopicOverlap({
			courseId: "c1",
			targetTopicId: "t1",
			targetTitle: "Glikolízis",
			targetNotes: "Glikolízis",
			directPropIds: new Set(),
			courseTopics: [
				makeTopic({ id: "t1", courseId: "c1" }),
				makeTopic({ id: "t2", courseId: "c1", linkedNodeIds: ["orphan_id", "arg_123", "p_bad"], linkedSessionIds: ["missing_chat"] }),
			],
			propositionMap: brokenMap,
			propIdsByChatId: new Map(),
		});
		assert.deepEqual(res, []);
		assert.equal(formatCrossTopicOverlapBlock(res), null);

		const prompt = buildStudyPrompt(makeCourse(), makeTopic({ title: "Glikolízis" }), undefined, null, res);
		assert.ok(!prompt.includes("<cross_topic_overlap>"));
	});

	it("E3 + WARNING #2: prepare-session-launch & prepare-smart-practice-launch (teach+practice) beköti <cross_topic_overlap>-ot, externalSessionLinks nem marad ki, propositions tiszta", async () => {
		const dataDir = makeTempDir();
		const learningDir = makeTempDir("ep-learn-");
		const lpFile = path.join(learningDir, "plugins", "learning-path", "data", "paths", "biochem.json");
		fs.mkdirSync(path.dirname(lpFile), { recursive: true });
		fs.writeFileSync(
			lpFile,
			JSON.stringify({
				schemaVersion: 1,
				revision: 1,
				path: {
					id: "lp-biochem",
					title: "Biokémia",
					goal: "Anyagcsere",
					modules: [
						{
							id: "m1",
							title: "Energia",
							nodes: [
								{
									id: "n-oxphos",
									type: "concept",
									title: "Oxidatív foszforiláció és citromsavciklus",
									goal: "ATP szintézis",
									progression: "in_progress",
									childSessions: [],
									errors: [],
								},
							],
						},
					],
				},
			}),
			"utf8",
		);

		const propDirectExt: GraphNode = {
			id: "p_direct_ext",
			name: "Citromsavciklus",
			statement: "A citromsavciklus a mitokondrium mátrixában zajlik.",
			aliases: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			provenance: [{ chatId: "chat-ext-target", messageId: "m1" }],
		};
		const propSibling: GraphNode = {
			id: "p_sib_glyco",
			name: "Glikolízis",
			statement: "A glikolízis piruvátot termel a citoplazmában.",
			aliases: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			provenance: [{ chatId: "chat-sib", messageId: "m2" }],
		};
		const propArg: GraphNode = {
			id: "arg_bad_99",
			name: "Glikolízis arg",
			statement: "NEVER",
			aliases: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			provenance: [{ chatId: "chat-sib", messageId: "m3" }],
		};

		const sessions: ChatListItem[] = [
			{
				id: "chat-ext-target",
				title: "Target ext session",
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-06-05T10:00:00.000Z",
				kind: "teach",
				messageCount: 6,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
			{
				id: "chat-sib",
				title: "Sibling session",
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-06-05T10:00:00.000Z",
				kind: "teach",
				messageCount: 6,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];
		const graph: GraphSnapshot = {
			nodes: [propDirectExt, propSibling, propArg],
			propositions: [propDirectExt, propSibling],
			edges: [],
			logicalEdges: [],
			impLinks: [],
			chains: [],
			sessions: { "chat-ext-target": "Target", "chat-sib": "Sibling" },
			fileSources: {},
			nodeSessions: {
				p_direct_ext: ["chat-ext-target"],
				p_sib_glyco: ["chat-sib"],
				arg_bad_99: ["chat-sib"],
			},
			clusters: [],
		};

		const h = createWave2Harness({ dataDirectory: dataDir, learningDirectory: learningDir, sessions, graph });
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Biokémia",
				color: "#3b82f6",
				examDate: "2026-07-15",
				linkedPathId: "lp-biochem",
				todayIso: "2026-06-10",
			});
			const courseId = cSnap.state.courses[0]!.id;
			const t1Snap = await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Oxidatív foszforiláció és citromsavciklus",
				notes: "A glikolízisben képződő piruvát belép a citromsavciklusba.",
				todayIso: "2026-06-10",
			});
			const tTarget = t1Snap.state.topics[0]!;
			await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Szénhidrát-anyagcsere alapjai",
				notes: "Glikolízis",
				linkedSessionIds: ["chat-sib"],
				linkedNodeIds: ["p_direct_ext"], // intentionally also present on sibling to test WARNING #2 exclusion!
				todayIso: "2026-06-10",
			});

			// Link chat-ext-target ONLY via externalSessionLinks on the linked Learning Path node (tTarget.linkedSessionIds stays [])!
			await h.call("link-path-node-session", {
				pathId: "lp-biochem",
				nodeId: "n-oxphos",
				chatId: "chat-ext-target",
				todayIso: "2026-06-10",
			});

			// 1. prepare-session-launch (teach + practice)
			for (const kind of ["teach", "practice"] as const) {
				const res = await h.call<PrepareSessionLaunchResult>("prepare-session-launch", {
					topicId: tTarget.id,
					kind,
					todayIso: "2026-06-10",
				});
				// WARNING #2: p_direct_ext comes from externalSessionLinks -> MUST be in propositions AND NOT in overlap!
				assert.deepEqual(res.propositions.map((p) => p.id), ["p_direct_ext"], `${kind}: propositions must include externalSessionLinks prop and NOT sibling overlap`);
				assert.ok(res.prompt.includes("<cross_topic_overlap>"), `${kind}: prompt must include <cross_topic_overlap>`);
				assert.ok(res.prompt.includes("Glikolízis"), `${kind}: sibling overlap must include Glikolízis`);
				const overlapPart = res.prompt.slice(res.prompt.indexOf("<cross_topic_overlap>"));
				assert.ok(!overlapPart.includes("Citromsavciklus"), `${kind}: direct externalSessionLinks prop must NOT be duplicated in overlap`);
				assert.ok(!overlapPart.includes("arg_bad_99"), `${kind}: arg_* must NOT appear`);
			}

			// 2. prepare-smart-practice-launch (teach + practice)
			for (const sessionKind of ["teach", "practice"] as const) {
				const res = await h.call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
					target: { kind: "topic", topicId: tTarget.id },
					sessionKind,
					todayIso: "2026-06-10",
				});
				assert.deepEqual(res.propositions.map((p) => p.id), ["p_direct_ext"]);
				assert.ok(res.prompt.includes("<cross_topic_overlap>"), `smart-${sessionKind}: prompt must include <cross_topic_overlap>`);
				assert.ok(res.prompt.includes("Glikolízis"));
				const overlapPart = res.prompt.slice(res.prompt.indexOf("<cross_topic_overlap>"));
				assert.ok(!overlapPart.includes("Citromsavciklus"));
			}
		} finally {
			h.dispose();
		}
	});
});

describe("Wave 2 — B.3 (D2, E5, WARNING #3): Tantárgyi tanulási profil (learningDepth + learningPace)", () => {
	it("D2: Hiányzó profil -> undefined & 0 sor; érvénytelen érték ('turbo') -> throw", () => {
		const legacy = validateCourseRecord({
			id: "c_legacy",
			name: "Régi v1 kurzus",
			color: "#3b82f6",
			examDate: "2026-07-01",
			bufferDays: 3,
			dailyTarget: 2,
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-01T00:00:00.000Z",
		});
		assert.equal(legacy.learningDepth, undefined);
		assert.equal(legacy.learningPace, undefined);
		assert.equal(formatCourseLearningProfileLine(legacy), null);

		const studyLegacy = buildStudyPrompt(legacy, makeTopic({ courseId: "c_legacy" }), undefined);
		const practiceLegacy = buildPracticePrompt(legacy, makeTopic({ courseId: "c_legacy" }), undefined);
		assert.ok(!studyLegacy.includes("Tanulási profil:"));
		assert.ok(!practiceLegacy.includes("Tanulási profil:"));

		assert.throws(() =>
			validateCourseRecord({
				...legacy,
				learningDepth: "turbo",
			}),
		);
		assert.throws(() =>
			validateCourseRecord({
				...legacy,
				learningPace: "turbo",
			}),
		);
	});

	it("E5 + WARNING #3: 1 Tanulási profil: sor minden promptban, save-course + .zip (schemaVersion=1) + JSON round-trip + agent-tools (inkl. active mock)", async () => {
		const dataDir = makeTempDir();
		const h = createWave2Harness({ dataDirectory: dataDir });
		try {
			// Invalid save-course rejects "turbo"
			await assert.rejects(() =>
				h.call("save-course", {
					name: "Hibás",
					color: "#3b82f6",
					examDate: "2026-07-10",
					learningPace: "turbo",
					todayIso: "2026-06-10",
				}),
			);

			// Create course with learningDepth + learningPace
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Fizikai kémia",
				color: "#3b82f6",
				examDate: "2026-07-10",
				learningDepth: "core",
				learningPace: "sprint",
				todayIso: "2026-06-10",
			});
			const course = cSnap.state.courses[0]!;
			assert.equal(course.learningDepth, "core");
			assert.equal(course.learningPace, "sprint");

			const tSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId: course.id,
				title: "Szívciklus",
				status: "in_progress",
				confidence: 4,
				linkedSessionIds: ["chat-linked-1"],
				todayIso: "2026-06-10",
			});
			const topic = tSnap.state.topics[0]!;

			// Prompts: buildStudyPrompt, buildPracticePrompt, prepare-smart-practice-launch (teach+practice), prepare-course-mock-launch
			// R1 WARNING #1: 4 independent literal assertions on formatCourseLearningProfileLine
			assert.ok(formatCourseLearningProfileLine({ learningDepth: "core" })?.includes("alapgerinc"));
			assert.ok(formatCourseLearningProfileLine({ learningDepth: "deep" })?.includes("mélyítés"));
			assert.ok(formatCourseLearningProfileLine({ learningPace: "normal" })?.includes("~30 mp"));
			const sprintLine = formatCourseLearningProfileLine({ learningPace: "sprint" });
			assert.ok(sprintLine, "Sprint profile line must be non-null");
			assert.ok(sprintLine.includes("teljes tananyagát"), "Sprint line must preserve full depth content");
			assert.ok(sprintLine.includes("oksági megértést"), "Sprint line must preserve causal understanding");
			assert.ok(sprintLine.includes("tiszta fogalmi csomópontokat"), "Sprint line must keep clean concept nodes");
			assert.ok(sprintLine.includes("táblázatot vagy Mermaid-ábrát"), "Sprint line must prefer inline table/Mermaid");
			assert.ok(sprintLine.includes("önálló előhívással"), "Sprint line must require exam-like independent recall");
			assert.ok(sprintLine.includes("Gyakorlás módra"), "Sprint line must delegate consolidation to Practice");
			assert.equal(sprintLine.includes("1–2 mondatos horgonyok"), false, "Legacy sprint anchor wording must be removed");
			assert.equal(
				/0\s+(?:külön\s+)?predict|1\s+záró|1\s+kör|3[–-]4\s*kör|(?:max(?:imum)?|legfeljebb)\s*\d+\s*(?:blokk|csomópont)|\d+\s*[–-]\s*\d+\s*(?:blokk|csomópont)/i.test(sprintLine),
				false,
				"Sprint line must not impose rigid numeric turn/block count limits",
			);

			const profileLine = formatCourseLearningProfileLine(course, "teach");
			const practiceProfileLine = formatCourseLearningProfileLine(course, "practice");
			assert.ok(profileLine && profileLine.startsWith("Tanulási profil:"));
			assert.ok(profileLine.includes("Tempó: sprint"));
			assert.ok(practiceProfileLine && practiceProfileLine.startsWith("Tanulási profil:"));
			assert.ok(practiceProfileLine.includes("Mélység: alapgerinc"));
			assert.equal(/Tempó:|sprint|probe/i.test(practiceProfileLine), false, "Practice profile line must omit learningPace");
			assert.equal(formatCourseLearningProfileLine({ learningPace: "sprint" }, "practice"), null);
			assert.equal(formatCourseLearningProfileLine({ learningPace: "normal" }, "practice"), null);

			assert.ok(buildStudyPrompt(course, topic, undefined).includes(profileLine));
			const pracPrompt = buildPracticePrompt(course, topic, undefined);
			assert.ok(pracPrompt.includes(practiceProfileLine));
			assert.equal(/Tempó:|sprint|probe/i.test(pracPrompt), false, "buildPracticePrompt must NOT leak sprint/pace");

			const smartTeach = await h.call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: topic.id },
				sessionKind: "teach",
				todayIso: "2026-06-10",
			});
			const smartPrac = await h.call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId: topic.id },
				sessionKind: "practice",
				todayIso: "2026-06-10",
			});
			assert.equal(smartTeach.prompt.split("\n").filter((l) => l.startsWith("Tanulási profil:")).length, 1);
			assert.ok(smartTeach.prompt.includes("Tempó: sprint"));
			assert.equal(smartPrac.prompt.split("\n").filter((l) => l.startsWith("Tanulási profil:")).length, 1);
			assert.equal(/Tempó:|sprint|probe/i.test(smartPrac.prompt), false, "Smart Practice prompt must NOT leak sprint/pace");

			const mockLaunch = await h.call<{ prompt: string }>("prepare-course-mock-launch", {
				courseId: course.id,
				preset: "all_course",
				mode: "learner",
				questionCount: 5,
				mistakeWindow: "off",
				todayIso: "2026-06-10",
			});
			assert.equal(mockLaunch.prompt.split("\n").filter((l) => l.startsWith("Tanulási profil:")).length, 1);
			assert.equal(/Tempó:|sprint|probe/i.test(mockLaunch.prompt), false, "Course Mock prompt must NOT leak sprint/pace");

			// Agent tools: scope:"topic", scope:"course", and Plan Arbiter WARNING #3 scope:"linked" active mock!
			await h.call("link-course-mock-session", {
				chatId: "chat-mock-1",
				courseId: course.id,
				topicIds: [topic.id],
				mode: "learner",
				questionCount: 5,
				mistakeWindow: "off",
			});

			const toolsForMock = h.getTools("chat-mock-1", "practice");
			const getCtxTool = toolsForMock.find((t) => t.name === "exam_planner_get_context")!;
			assert.ok(getCtxTool);

			const linkedMockRes = await getCtxTool.execute("tc-1", { scope: "linked" });
			const linkedMockJson = JSON.parse((linkedMockRes.content[0] as { text: string }).text);
			// Active Course Mock & Practice MUST preserve learningDepth while isolating learningPace (Teach-only knob)
			assert.equal(linkedMockJson.course.learningDepth, "core", "Active mock course must include learningDepth");
			assert.equal(linkedMockJson.course.learningPace, undefined, "Active mock course must NOT leak learningPace");

			const courseRes = await getCtxTool.execute("tc-2", { scope: "course", courseId: course.id });
			const courseJson = JSON.parse((courseRes.content[0] as { text: string }).text);
			assert.equal(courseJson.course.learningDepth, "core");
			assert.equal(courseJson.course.learningPace, undefined);

			const topicRes = await getCtxTool.execute("tc-3", { scope: "topic", topicId: topic.id });
			const topicJson = JSON.parse((topicRes.content[0] as { text: string }).text);
			assert.equal(topicJson.topics[0].learningDepth, "core");
			assert.equal(topicJson.topics[0].learningPace, undefined);

			// Non-mock agent: "teacher" MUST preserve learningPace === "sprint"
			const teacherTools = h.getTools("chat-linked-1", "teacher");
			const teacherGetCtx = teacherTools.find((t) => t.name === "exam_planner_get_context")!;
			const teacherLinkedJson = JSON.parse(
				((await teacherGetCtx.execute("tc-4", { scope: "linked" })).content[0] as { text: string }).text,
			);
			assert.equal(teacherLinkedJson.linkedTopics[0].learningDepth, "core");
			assert.equal(teacherLinkedJson.linkedTopics[0].learningPace, "sprint");
			assert.equal(teacherLinkedJson.coursesOverview[0].learningPace, "sprint");

			const teacherCourseJson = JSON.parse(
				((await teacherGetCtx.execute("tc-5", { scope: "course", courseId: course.id })).content[0] as { text: string }).text,
			);
			assert.equal(teacherCourseJson.course.learningPace, "sprint");

			// Prober agent MUST receive learningPace === undefined
			const proberTools = h.getTools("chat-linked-1", "prober");
			const proberGetCtx = proberTools.find((t) => t.name === "exam_planner_get_context")!;
			const proberLinkedJson = JSON.parse(
				((await proberGetCtx.execute("tc-6", { scope: "linked" })).content[0] as { text: string }).text,
			);
			assert.equal(proberLinkedJson.linkedTopics[0].learningPace, undefined);
			assert.equal(proberLinkedJson.coursesOverview[0].learningPace, undefined);

			// .zip export (schemaVersion === 1) + import round-trip
			const exportedZip = await exportZipBundle(h, course.id);
			const extracted = extractExamBundleZip(exportedZip);
			assert.ok(extracted.manifest, "Exported bundle must contain manifest");
			assert.equal(extracted.manifest.schemaVersion, BUNDLE_SCHEMA_VERSION);
			assert.equal(extracted.manifest.schemaVersion, 1);
			const manifestCourse = extracted.manifest.course as Record<string, unknown>;
			assert.equal(manifestCourse.learningDepth, "core");
			assert.equal(manifestCourse.learningPace, "sprint");

			// Import into fresh store
			const dataDir2 = makeTempDir();
			const h2 = createWave2Harness({ dataDirectory: dataDir2 });
			try {
				await importZipBundle(h2, exportedZip, "replace");
				const s2 = await h2.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
				assert.equal(s2.state.courses[0]!.learningDepth, "core");
				assert.equal(s2.state.courses[0]!.learningPace, "sprint");

				// Merge .zip without profile preserves existing profile
				const omitProfileZip = createZipBuffer([
					{
						path: "manifest.json",
						data: Buffer.from(
							JSON.stringify({
								schemaVersion: 1,
								confidenceScale: 10,
								bundleId: "b-keep-profile",
								exportedAt: "2026-06-10T00:00:00.000Z",
								course: { id: course.id, name: "Fizikai kémia", color: "#3b82f6", examDate: "2026-07-10" },
							}),
						),
					},
					{ path: "topics.json", data: Buffer.from("[]") },
					{ path: "questions.json", data: Buffer.from(JSON.stringify({ questions: [] })) },
				]);
				await importZipBundle(h2, omitProfileZip, "merge");
				const s2AfterMerge = await h2.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
				assert.equal(s2AfterMerge.state.courses[0]!.learningDepth, "core");
				assert.equal(s2AfterMerge.state.courses[0]!.learningPace, "sprint");
			} finally {
				h2.dispose();
			}

			// JSON export + import round-trip
			const exportedBackup = await h.call<{ json: string }>("export-backup", {});
			const dataDir3 = makeTempDir();
			const h3 = createWave2Harness({ dataDirectory: dataDir3 });
			try {
				await h3.call("import-backup", { mode: "replace", rawJson: exportedBackup.json, todayIso: "2026-06-10" });
				const s3 = await h3.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
				assert.equal(s3.state.courses[0]!.learningDepth, "core");
				assert.equal(s3.state.courses[0]!.learningPace, "sprint");
			} finally {
				h3.dispose();
			}

			// Clearing profile with "" / null returns to undefined
			const cleared = await h.call<PlannerSnapshot>("save-course", {
				id: course.id,
				name: "Fizikai kémia",
				color: "#3b82f6",
				examDate: "2026-07-10",
				learningDepth: null,
				learningPace: "",
				todayIso: "2026-06-10",
			});
			assert.equal(cleared.state.courses[0]!.learningDepth, undefined);
			assert.equal(cleared.state.courses[0]!.learningPace, undefined);
		} finally {
			h.dispose();
		}
	});

	it("v4.10.0 UI: Tantárgy dialógus sprint opció felirata tiszta 'Sprint' magyar segédszöveggel, 0 '0 predict' és 0 régi horgony-szöveg", async () => {
		const dataDir = makeTempDir();
		const h = createWave2Harness({ dataDirectory: dataDir });
		try {
			const snap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
			await withFakeDocument(async () => {
				const container = new FakeDomNode("div");
				const dialogContainer = new FakeDomNode("div");
				let openNewCourseClick: (() => void) | null = null;
				const ac = new AbortController();
				const mockCtx = {
					call: async (op: string) => {
						if (op === "get-state") return snap;
						throw new Error(`unexpected op ${op}`);
					},
					onNotification: () => () => undefined,
					onResync: () => () => undefined,
					onAppEvent: () => () => undefined,
					app: { openSession: () => undefined, navigate: () => undefined },
					ui: {
						mountBadge: (el: FakeDomNode, o: { text: string }) => {
							el.textContent = o.text;
							return { dispose: () => undefined, update: () => undefined };
						},
						mountButton: (el: FakeDomNode, o: { label: string; onClick?: () => void }) => {
							el.textContent = o.label;
							if (o.label === "+ Tárgy" && o.onClick) openNewCourseClick = o.onClick;
							return { dispose: () => undefined, update: () => undefined };
						},
						openDialog: (opts: { content: (el: HTMLElement, signal: AbortSignal) => void }) => {
							opts.content(dialogContainer as unknown as HTMLElement, ac.signal);
							return { dispose: () => undefined };
						},
					},
				} as unknown as PluginFrontendContext;

				const unmount = mountPlannerView(mockCtx, container as unknown as HTMLElement, ac.signal);
				try {
					await new Promise((r) => setTimeout(r, 15));
					assert.ok(openNewCourseClick, "+ Tárgy button must be mounted");
					(openNewCourseClick as () => void)();

					const sprintOptions = dialogContainer.findAll(
						(n) => n.tagName === "option" && n.getAttribute("value") === "sprint",
					);
					assert.equal(sprintOptions.length, 1);
					assert.equal(sprintOptions[0]!.textContent, "Sprint");
					assert.equal(dialogContainer.fullText.includes("0 predict"), false);
					assert.equal(dialogContainer.fullText.includes("1–2 mondatos horgonyok"), false);
				} finally {
					ac.abort();
					unmount();
				}
			});
		} finally {
			h.dispose();
		}
	});
});

describe("Wave 2 — E6 & E7: Verzió (4.11.0) és atomi helyi telepítő (data/ sértetlen)", () => {
	it("E6: package.json és manifest.json verzió 4.11.0", () => {
		const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
		const manifest = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "manifest.json"), "utf8"));
		assert.equal(pkg.version, "4.11.0");
		assert.equal(manifest.version, "4.11.0");
	});

	it("E7: installPluginLocal atomikusan frissíti dist/-et egy izolált plugins mappában, data/ érintetlen marad", () => {
		const fakeProject = makeTempDir("ep-proj-");
		const fakeDist = path.join(fakeProject, "dist");
		fs.mkdirSync(fakeDist, { recursive: true });
		fs.writeFileSync(
			path.join(fakeDist, "manifest.json"),
			JSON.stringify({
				apiVersion: 1,
				id: "exam-planner",
				name: "Vizsgatervező",
				version: "4.6.0",
				minAppVersion: "0.7.0",
				main: "main.js",
				backend: "backend.cjs",
				styles: "styles.css",
			}),
		);
		fs.writeFileSync(path.join(fakeDist, "main.js"), "export default {};\n");
		fs.writeFileSync(path.join(fakeDist, "backend.cjs"), "module.exports = {};\n");
		fs.writeFileSync(path.join(fakeDist, "styles.css"), "/* v4.6.0 */\n");

		const fakePluginsDir = makeTempDir("ep-plugins-");
		const existingPlugin = path.join(fakePluginsDir, "exam-planner");
		const existingData = path.join(existingPlugin, "data");
		const existingDist = path.join(existingPlugin, "dist");
		fs.mkdirSync(existingData, { recursive: true });
		fs.mkdirSync(existingDist, { recursive: true });
		fs.writeFileSync(path.join(existingData, "exam-planner.json"), '{"keep":true}\n');
		fs.writeFileSync(path.join(existingDist, "old.txt"), "stale\n");

		const stdout = execFileSync(
			process.execPath,
			[path.join(PROJECT_ROOT, "scripts", "install-plugin-local.mjs"), fakePluginsDir],
			{ cwd: fakeProject, encoding: "utf8" },
		);
		assert.ok(stdout.includes("[plugin-install] Installed:"));
		assert.equal(fs.readFileSync(path.join(existingData, "exam-planner.json"), "utf8"), '{"keep":true}\n');
		assert.equal(fs.existsSync(path.join(existingDist, "old.txt")), false);
		assert.equal(JSON.parse(fs.readFileSync(path.join(existingDist, "manifest.json"), "utf8")).version, "4.6.0");
	});
});

describe("Wave 2 — Smart Practice: Lejárt vizsga (daysUntilExam < 0) kiszűrése a Mai gyakorlásokból", () => {
	it("lejárt vizsga tételei kimaradnak a heroPracticeRows-ból és totalDuePracticeCount-ból, aktív + null examDate marad, projectionsByKey sértetlen", async () => {
		const dataDir = makeTempDir();
		const learningDir = makeTempDir("ep-expired-");

		// Vizsgadátum nélküli Learning Path (daysUntilExam === null -> maradjon aktív!)
		const lpFile = path.join(learningDir, "plugins", "learning-path", "data", "paths", "nodate.json");
		fs.mkdirSync(path.dirname(lpFile), { recursive: true });
		fs.writeFileSync(
			lpFile,
			JSON.stringify({
				schemaVersion: 1,
				revision: 1,
				path: {
					id: "lp-nodate",
					title: "Vizsga nélküli út",
					goal: "Folyamatos gyakorlás",
					modules: [
						{
							id: "m1",
							title: "Alapok",
							nodes: [
								{
									id: "n-nodate",
									type: "concept",
									title: "Folyamatos téma",
									goal: "Gyakorlás",
									progression: "in_progress",
									childSessions: [{ chatId: "chat-nodate", kind: "teaching" }],
									errors: [],
								},
							],
						},
					],
				},
			}),
			"utf8",
		);

		const sessions: ChatListItem[] = [
			{
				id: "chat-expired",
				title: "Lejárt vizsga tanulás",
				createdAt: "2026-06-01T08:00:00.000Z",
				updatedAt: "2026-06-05T10:00:00.000Z",
				kind: "teach",
				messageCount: 8,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
			{
				id: "chat-active",
				title: "Aktív vizsga tanulás",
				createdAt: "2026-06-01T08:00:00.000Z",
				updatedAt: "2026-06-05T10:00:00.000Z",
				kind: "teach",
				messageCount: 8,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
			{
				id: "chat-nodate",
				title: "Vizsga nélküli tanulás",
				createdAt: "2026-06-01T08:00:00.000Z",
				updatedAt: "2026-06-05T10:00:00.000Z",
				kind: "teach",
				messageCount: 8,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];

		const h = createWave2Harness({ dataDirectory: dataDir, learningDirectory: learningDir, sessions });
		try {
			// 1. Lejárt vizsga (3 napja lejárt: 2026-06-07 vs today 2026-06-10)
			const cExpiredSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Lejárt demonstráció",
				color: "#ef4444",
				examDate: "2026-06-07",
				todayIso: "2026-06-10",
			});
			const expiredCourseId = cExpiredSnap.state.courses[0]!.id;
			const tExpiredSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId: expiredCourseId,
				title: "Lejárt vizsga tétele",
				status: "in_progress",
				confidence: 4,
				linkedSessionIds: ["chat-expired"],
				todayIso: "2026-06-10",
			});
			const expiredTopicId = tExpiredSnap.state.topics[0]!.id;

			// 2. Aktív vizsga (today === examDate -> daysUntilExam === 0, maradjon benne!)
			const cActiveSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Mai aktív vizsga",
				color: "#3b82f6",
				examDate: "2026-06-10",
				todayIso: "2026-06-10",
			});
			const activeCourseId = cActiveSnap.state.courses.find((c) => c.name === "Mai aktív vizsga")!.id;
			const tActiveSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId: activeCourseId,
				title: "Aktív vizsga tétele",
				status: "in_progress",
				confidence: 4,
				linkedSessionIds: ["chat-active"],
				todayIso: "2026-06-10",
			});
			const activeTopicId = tActiveSnap.state.topics.find((t) => t.courseId === activeCourseId)!.id;

			const snap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
			const heroKeys = snap.smartDashboard.heroPracticeRows.map((r) => r.targetKey);
			const coldCheckKeys = (snap.smartDashboard.heroColdCheckRows ?? []).map((r) => r.targetKey);

			assert.ok(
				!heroKeys.includes(`topic:${expiredTopicId}`) && !coldCheckKeys.includes(`topic:${expiredTopicId}`),
				`Lejárt vizsga tétele nem szerepelhet heroPracticeRows-ban vagy heroColdCheckRows-ban, kapott: ${JSON.stringify({ heroKeys, coldCheckKeys })}`,
			);
			assert.ok(
				coldCheckKeys.includes(`topic:${activeTopicId}`),
				"Aktív (daysUntilExam === 0) manuális első-próbás vizsga tétele maradjon heroColdCheckRows-ban",
			);
			assert.ok(
				heroKeys.includes("lp:lp-nodate:n-nodate"),
				"Vizsgadátum nélküli (daysUntilExam === null) Learning Path maradjon heroPracticeRows-ban",
			);
			assert.equal(
				snap.smartDashboard.totalDuePracticeCount + coldCheckKeys.length,
				2,
				"Csak a 2 aktív (nem lejárt) esedékes téma szerepeljen az aktív két-pool napi sorokban",
			);

			// Must-Not-Break: projectionsByKey megőrzi a lejárt vizsga tételét is (Tantárgyak fülön látható & gyakorolható)
			const expiredProj = snap.smartDashboard.projectionsByKey[`topic:${expiredTopicId}`];
			assert.ok(expiredProj, "projectionsByKey továbbra is tartalmazza a lejárt vizsga tételét");
			assert.equal(expiredProj.daysUntilExam, -3);
		} finally {
			h.dispose();
		}
	});
});
