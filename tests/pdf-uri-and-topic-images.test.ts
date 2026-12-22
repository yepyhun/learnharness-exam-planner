import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
	ChatListItem,
	GraphSnapshot,
	PluginBackendContext,
	PluginInstructions,
	PluginManifest,
	PluginToolContext,
	PluginTools,
} from "learnharness-plugin-api";
import {
	EXAM_PLANNER_SHARED_INSTRUCTIONS,
	EXAM_PLANNER_TEACHER_INSTRUCTIONS,
	createExamPlannerTools,
} from "../src/agent-tools.ts";
import { activate } from "../src/backend.ts";
import { collectTopicImages } from "../src/question-bank.ts";
import { buildPluginPdfSourceUri } from "../src/source-store.ts";
import {
	EXAM_PLANNER_STATE_VERSION,
	type ExamPlannerState,
	type ExamQuestionItem,
	type PlannerSnapshot,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-planner-pdf-uri-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function createHarness(dataDirectory: string) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const instructions: PluginInstructions[] = [];
	const toolFactories: PluginTools[] = [];
	const ac = new AbortController();

	const sessions: ChatListItem[] = [
		{
			id: "chat-bound",
			title: "Optics Teach",
			createdAt: "2026-06-01T00:00:00.000Z",
			updatedAt: "2026-06-01T01:00:00.000Z",
			kind: "teach",
			messageCount: 4,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		},
	];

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

	const manifest: PluginManifest = {
		apiVersion: 1,
		id: "exam-planner",
		name: "Exam Planner",
		version: "4.11.0",
		minAppVersion: "0.8.0",
		main: "main.js",
		backend: "backend.cjs",
		styles: "styles.css",
	};

	const ctx = {
		manifest,
		directory: dataDirectory,
		dataDirectory,
		signal: ac.signal,
		cleanup: () => undefined,
		learning: {
			directory: dataDirectory,
			listSessions: () => sessions,
			getSession: () => null,
			graph: () => graph,
			readGraphFile: () => [],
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
		agents: {},
		workers: {},
		createBackgroundTool: () => {
			throw new Error("unused");
		},
		registerInstructions: (entry: PluginInstructions) => {
			instructions.push(entry);
			return () => undefined;
		},
		registerTools: (reg: PluginTools) => {
			toolFactories.push(reg);
			return () => undefined;
		},
		registerQuestionType: () => () => undefined,
		registerProblemType: () => () => undefined,
		handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
			handlers.set(name, fn);
			return () => {
				handlers.delete(name);
			};
		},
		events: { on: () => () => undefined, emit: () => undefined },
	} as unknown as PluginBackendContext;

	return {
		ctx,
		instructions,
		toolFactories,
		abort: () => ac.abort(),
		async call<T = PlannerSnapshot>(name: string, input: unknown): Promise<T> {
			const fn = handlers.get(name);
			assert.ok(fn, `Missing RPC handler: ${name}`);
			return (await fn(input)) as T;
		},
	};
}

describe("A2 + B2: buildPluginPdfSourceUri, pdfUri discovery, topicImages & instructions", () => {
	it("buildPluginPdfSourceUri accepts strict sources/<courseId>/<sourceId>.pdf and rejects traversal/non-PDF/invalid paths", () => {
		assert.equal(
			buildPluginPdfSourceUri("sources/course_biofizika-i-2027-01-06/src_ea01_sugarzasok.pdf"),
			"plugin-asset://exam-planner/sources/course_biofizika-i-2027-01-06/src_ea01_sugarzasok.pdf",
		);
		assert.equal(
			buildPluginPdfSourceUri("sources/course_optics/src_lecture01.PDF"),
			"plugin-asset://exam-planner/sources/course_optics/src_lecture01.PDF",
		);
		assert.equal(
			buildPluginPdfSourceUri("  sources/course_optics/src_lecture01.pdf  "),
			"plugin-asset://exam-planner/sources/course_optics/src_lecture01.pdf",
		);

		const invalidInputs: Array<string | undefined> = [
			undefined,
			"",
			"   ",
			"sources/course_optics/src_notes.md",
			"sources/course_optics/src_notes.json",
			"sources/course_optics/src_notes.index.json",
			"sources/course_optics/src_notes.pdf.json",
			"sources/course_optics/.pdf",
			"sources/../secrets/x.pdf",
			"sources/course_optics/../other.pdf",
			"sources/course_optics/foo..pdf",
			"sources/./course_optics/src_1.pdf",
			"sources/course_optics/./src_1.pdf",
			"sources\\course_optics\\src_1.pdf",
			"sources/course_optics\\src_1.pdf",
			"sources/course_optics/src_1.pdf\0",
			"sources/course_optics/src_1.pdf\n",
			"\tsources/course_optics/src_1.pdf",
			"sources/course_optics/src_\x07.pdf",
			"sources/src_only_one.pdf",
			"sources/course_optics/nested/src_1.pdf",
			"assets/course_optics/src_1.pdf",
			"/sources/course_optics/src_1.pdf",
			"C:/sources/course_optics/src_1.pdf",
			"sources//course_optics/src_1.pdf",
			"sources/course_optics//src_1.pdf",
			"sources/course_optics/con.pdf",
			"sources/nul/src_1.pdf",
			"sources/course optics/src_1.pdf",
			"sources/__proto__/src_1.pdf",
		];

		for (const bad of invalidInputs) {
			assert.equal(
				buildPluginPdfSourceUri(bad),
				undefined,
				`Expected undefined for invalid relPath: ${JSON.stringify(bad)}`,
			);
		}
	});

	it("exposes pdfUri across read_section, search_source, and get_context ONLY for PDF sources and exposes deduped spoiler-free topicImages", async () => {
		const dir = makeTempDir();
		const h = createHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const cSnap = await h.call("save-course", {
				name: "Biophysics I",
				color: "#3b82f6",
				examDate: "2027-01-06",
				todayIso: "2026-06-01",
			});
			const courseId = cSnap.state.courses[0]!.id;

			const t1Snap = await h.call("save-topic", {
				courseId,
				title: "Geometric Optics",
				status: "in_progress",
				confidence: 4,
				notes: "Snell law and lenses.",
				todayIso: "2026-06-01",
			});
			const topicWithImgId = t1Snap.state.topics[0]!.id;

			const t2Snap = await h.call("save-topic", {
				courseId,
				title: "Thermal Radiation",
				status: "not_started",
				confidence: 1,
				notes: "Planck distribution.",
				todayIso: "2026-06-01",
			});
			const topicNoImgId = t2Snap.state.topics.find((t) => t.id !== topicWithImgId)!.id;

			await h.call("link-topic-session", {
				topicId: topicWithImgId,
				chatId: "chat-bound",
				todayIso: "2026-06-01",
			});

			const pdfSnap = await h.call("save-course-source", {
				courseId,
				title: "Lecture 02 Geometric Optics",
				kind: "pdf",
				dataBase64: Buffer.from("%PDF-1.7\n% optics\n", "ascii").toString("base64"),
				markdown: [
					"--- Page 1 ---",
					"# Refraction",
					"Snell law relates incident and refracted angles across optical media with distinct refractive indices.",
				].join("\n"),
				totalPages: 1,
				todayIso: "2026-06-01",
			});
			const pdfSource = pdfSnap.state.courses[0]!.sources!.find((s) => s.kind === "pdf")!;
			const expectedPdfUri = `plugin-asset://exam-planner/sources/${courseId}/${pdfSource.id}.pdf`;

			const mdSnap = await h.call("save-course-source", {
				courseId,
				title: "Summary Notes",
				kind: "md",
				text: [
					"# Optics Summary",
					"Snell law also appears in these markdown study notes for quick conceptual review.",
				].join("\n"),
				todayIso: "2026-06-01",
			});
			const mdSource = mdSnap.state.courses[0]!.sources!.find((s) => s.kind === "md")!;

			await h.call("save-exam-questions", {
				containerId: courseId,
				items: [
					{
						targetKey: `topic:${topicWithImgId}`,
						text: "Where does light travel slower? A) Air B) SECRET_MCQ_OPTION_GLASS [Kulcs: SECRET_ANSWER_KEY_REFRACTION]",
						questionType: "figure-interpretation",
						difficulty: "medium",
						sourceName: "Figure Atlas • Page 7",
						imageRef: `${courseId}/abra_07.png`,
					},
					{
						targetKey: `topic:${topicWithImgId}`,
						text: "Duplicate question referencing the same figure [Kulcs: ANOTHER_SECRET_KEY]",
						questionType: "figure-interpretation",
						difficulty: "hard",
						sourceName: "Figure Atlas • Page 7",
						imageRef: `${courseId}/abra_07.png`,
					},
					{
						targetKey: `topic:${topicWithImgId}`,
						text: "Identify the lens focal diagram [Kulcs: REAL_INVERTED_AT_2F]",
						questionType: "MCQ",
						difficulty: "medium",
						sourceName: "Exam Lab Image (Q5679)",
						imageRef: `${courseId}/sub/bifilab_t04_lencse2f.jpg`,
					},
					{
						targetKey: `topic:${topicWithImgId}`,
						text: "State Snell law without an image.",
						questionType: "definition",
						difficulty: "easy",
					},
					{
						targetKey: `topic:${topicNoImgId}`,
						text: "State Stefan-Boltzmann law.",
						questionType: "definition",
						difficulty: "easy",
					},
				],
				todayIso: "2026-06-01",
			});

			const teacherTools = h.toolFactories[0]!.create({
				chatId: "chat-bound",
				agent: "teacher",
			} as PluginToolContext);
			const readTool = teacherTools.find((t) => t.name === "exam_planner_read_section")!;
			const searchTool = teacherTools.find((t) => t.name === "exam_planner_search_source")!;
			const getCtxTool = teacherTools.find((t) => t.name === "exam_planner_get_context")!;

			// 1. exam_planner_read_section
			const readPdfRaw = await readTool.execute("tc-r1", { sourceId: pdfSource.id, pageStart: 1, pageEnd: 1 });
			const readPdf = JSON.parse((readPdfRaw.content[0] as { text: string }).text) as Record<string, unknown>;
			assert.equal(readPdf.pdfUri, expectedPdfUri);

			const readMdRaw = await readTool.execute("tc-r2", { sourceId: mdSource.id, heading: "Optics Summary" });
			const readMd = JSON.parse((readMdRaw.content[0] as { text: string }).text) as Record<string, unknown>;
			assert.equal("pdfUri" in readMd, false, "MD read_section must omit pdfUri");

			// 2. exam_planner_search_source
			const searchRaw = await searchTool.execute("tc-s1", { containerId: courseId, query: "Snell", limit: 5 });
			const searchJson = JSON.parse((searchRaw.content[0] as { text: string }).text) as {
				hits: Array<Record<string, unknown>>;
			};
			const pdfHit = searchJson.hits.find((hit) => hit.sourceId === pdfSource.id);
			const mdHit = searchJson.hits.find((hit) => hit.sourceId === mdSource.id);
			assert.ok(pdfHit, "Expected hit from PDF source");
			assert.ok(mdHit, "Expected hit from MD source");
			assert.equal(pdfHit.pdfUri, expectedPdfUri);
			assert.equal("pdfUri" in mdHit, false, "MD search hit must omit pdfUri");

			// 3. exam_planner_get_context (scope: "linked")
			const linkedRaw = await getCtxTool.execute("tc-c1", { scope: "linked" });
			const linkedJson = JSON.parse((linkedRaw.content[0] as { text: string }).text) as {
				linkedTopics: Array<{
					topicId: string;
					courseSources?: Array<Record<string, unknown>>;
					topicImages?: Array<{ sourceName?: string; label?: string; showImageUri: string }>;
				}>;
				coursesOverview: Array<{
					courseId: string;
					sources?: Array<Record<string, unknown>>;
				}>;
			};

			const boundTopic = linkedJson.linkedTopics[0]!;
			const boundPdfSummary = boundTopic.courseSources?.find((s) => s.id === pdfSource.id);
			const boundMdSummary = boundTopic.courseSources?.find((s) => s.id === mdSource.id);
			assert.equal(boundPdfSummary?.pdfUri, expectedPdfUri);
			assert.equal(boundMdSummary && "pdfUri" in boundMdSummary, false, "MD source summary must omit pdfUri");

			const overviewPdf = linkedJson.coursesOverview[0]!.sources?.find((s) => s.id === pdfSource.id);
			const overviewMd = linkedJson.coursesOverview[0]!.sources?.find((s) => s.id === mdSource.id);
			assert.equal(overviewPdf?.pdfUri, expectedPdfUri);
			assert.equal(overviewMd && "pdfUri" in overviewMd, false, "Overview MD summary must omit pdfUri");

			assert.ok(Array.isArray(boundTopic.topicImages), "Bound topic with images must include topicImages");
			assert.equal(boundTopic.topicImages.length, 2, "Duplicate imageRef must be deduplicated by showImageUri");
			assert.deepEqual(
				boundTopic.topicImages.map((img) => img.showImageUri),
				[
					`plugin-asset://exam-planner/assets/${courseId}/abra_07.png`,
					`plugin-asset://exam-planner/assets/${courseId}/sub/bifilab_t04_lencse2f.jpg`,
				],
			);
			assert.equal(boundTopic.topicImages[0]!.sourceName, "Figure Atlas • Page 7");
			assert.equal(boundTopic.topicImages[0]!.label, "abra 07");
			assert.equal(boundTopic.topicImages[1]!.sourceName, "Exam Lab Image (Q5679)");
			assert.equal(boundTopic.topicImages[1]!.label, "bifilab t04 lencse2f");

			const topicImagesJson = JSON.stringify(boundTopic.topicImages);
			assert.equal(topicImagesJson.includes("SECRET_ANSWER_KEY_REFRACTION"), false);
			assert.equal(topicImagesJson.includes("SECRET_MCQ_OPTION_GLASS"), false);
			assert.equal(topicImagesJson.includes("REAL_INVERTED_AT_2F"), false);
			assert.equal(topicImagesJson.includes("[Kulcs:"), false);

			// 4. exam_planner_get_context (scope: "topic") -> omits topicImages when empty
			const noImgRaw = await getCtxTool.execute("tc-c2", { scope: "topic", topicId: topicNoImgId });
			const noImgJson = JSON.parse((noImgRaw.content[0] as { text: string }).text) as {
				topics: Array<Record<string, unknown>>;
			};
			assert.equal(noImgJson.topics.length, 1);
			assert.equal("topicImages" in noImgJson.topics[0]!, false, "Topic with 0 linked images must omit topicImages");

			// 5. exam_planner_get_context (scope: "course") -> summarized sources with pdfUri, no raw relPath leak
			const courseRaw = await getCtxTool.execute("tc-c3", { scope: "course", courseId });
			const courseJson = JSON.parse((courseRaw.content[0] as { text: string }).text) as {
				course: { sources?: Array<Record<string, unknown>> };
				topics: Array<Record<string, unknown>>;
			};
			const coursePdfSrc = courseJson.course.sources?.find((s) => s.id === pdfSource.id);
			const courseMdSrc = courseJson.course.sources?.find((s) => s.id === mdSource.id);
			assert.equal(coursePdfSrc?.pdfUri, expectedPdfUri);
			assert.equal(coursePdfSrc && "relPath" in coursePdfSrc, false, "course.sources must not leak raw relPath");
			assert.equal(courseMdSrc && "pdfUri" in courseMdSrc, false, "course.sources MD must omit pdfUri");
			const courseNoImgTopic = courseJson.topics.find((t) => t.topicId === topicNoImgId)!;
			assert.equal("topicImages" in courseNoImgTopic, false);
		} finally {
			h.abort();
			dispose();
		}
	});

	it("omits pdfUri on corrupt relPath and drops invalid imageRef entries safely without throwing", async () => {
		const corruptState: ExamPlannerState = {
			version: EXAM_PLANNER_STATE_VERSION,
			revision: 1,
			courses: [
				{
					id: "course_sec",
					name: "Security Test",
					color: "#ef4444",
					examDate: "2027-01-10",
					bufferDays: 2,
					dailyTarget: 2,
					createdAt: "2026-06-01T00:00:00.000Z",
					updatedAt: "2026-06-01T00:00:00.000Z",
					sources: [
						{
							id: "src_bad_traversal",
							title: "Corrupt Traversal PDF",
							relPath: "sources/course_sec/../escape.pdf",
							indexRelPath: "sources/course_sec/src_bad_traversal.index.json",
							kind: "pdf",
							sha256: "a".repeat(64),
							indexed: true,
							addedAt: "2026-06-01T00:00:00.000Z",
						},
						{
							id: "src_bad_nested",
							title: "Corrupt Nested PDF",
							relPath: "sources/course_sec/nested/deep.pdf",
							indexRelPath: "sources/course_sec/src_bad_nested.index.json",
							kind: "pdf",
							sha256: "b".repeat(64),
							indexed: true,
							addedAt: "2026-06-01T00:00:00.000Z",
						},
					],
				},
			],
			topics: [
				{
					id: "topic_sec",
					courseId: "course_sec",
					title: "Validation",
					status: "in_progress",
					confidence: 3,
					notes: "",
					order: 0,
					linkedSessionIds: ["chat-sec"],
					linkedNodeIds: [],
					lastReviewedAt: null,
					createdAt: "2026-06-01T00:00:00.000Z",
					updatedAt: "2026-06-01T00:00:00.000Z",
				},
			],
			proposals: [],
			pathConfigs: {},
			externalSessionLinks: {},
		};

		const tools = createExamPlannerTools(
			{
				getState: () => corruptState,
				learning: {
					directory: ".",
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
				createProposal: async () => {
					throw new Error("unused");
				},
			},
			{ chatId: "chat-sec", agent: "teacher" } as PluginToolContext,
		);
		const getCtx = tools.find((t) => t.name === "exam_planner_get_context")!;
		const res = await getCtx.execute("tc-sec", { scope: "linked" });
		const rawText = (res.content[0] as { text: string }).text;
		const parsed = JSON.parse(rawText) as {
			linkedTopics: Array<{ courseSources?: Array<Record<string, unknown>> }>;
		};
		for (const src of parsed.linkedTopics[0]!.courseSources ?? []) {
			assert.equal("pdfUri" in src, false, "Corrupt relPath must never produce pdfUri");
		}
		assert.equal(rawText.includes("../escape.pdf"), false, "Corrupt relPath must not leak into tool output");

		const questions: ExamQuestionItem[] = [
			{
				id: "q-bad-1",
				containerId: "course_sec",
				targetKey: "topic:topic_sec",
				text: "Bad traversal",
				questionType: "MCQ",
				difficulty: "easy",
				sourceName: "Bad",
				imageRef: "../escape.png",
				createdAt: "2026-06-01T00:00:00.000Z",
			},
			{
				id: "q-bad-2",
				containerId: "course_sec",
				targetKey: "topic:topic_sec",
				text: "Bad extension",
				questionType: "MCQ",
				difficulty: "easy",
				sourceName: "Bad ext",
				imageRef: "course_sec/notes.txt",
				createdAt: "2026-06-01T00:00:00.000Z",
			},
			{
				id: "q-good-1",
				containerId: "course_sec",
				targetKey: "topic:topic_sec",
				text: "Good image without sourceName [Kulcs: HIDE_ME]",
				questionType: "MCQ",
				difficulty: "easy",
				sourceName: null,
				imageRef: "course_sec/fig_01_cell.webp",
				createdAt: "2026-06-01T00:00:00.000Z",
			},
			{
				id: "q-good-dup",
				containerId: "course_sec",
				targetKey: "topic:topic_sec",
				text: "Duplicate good image WITH sourceName",
				questionType: "MCQ",
				difficulty: "medium",
				sourceName: "Atlas Fig 1",
				imageRef: "course_sec/fig_01_cell.webp",
				createdAt: "2026-06-01T00:00:00.000Z",
			},
		];

		const collected = collectTopicImages({
			targetKey: "topic:topic_sec",
			containerIds: ["course_sec"],
			questions,
		});
		assert.deepEqual(collected, [
			{
				sourceName: "Atlas Fig 1",
				label: "fig 01 cell",
				showImageUri: "plugin-asset://exam-planner/assets/course_sec/fig_01_cell.webp",
			},
		]);
	});

	it("updates #8 (shared pdfUri inspection) and #12 (teacher-only dynamic-motion, topicImages & visual crop) while keeping agent-scope pins intact", () => {
		const rule8Line = EXAM_PLANNER_SHARED_INSTRUCTIONS.split("\n").find((l) => l.startsWith("8.")) ?? "";
		assert.ok(rule8Line.includes("pdfUri"), "#8 must mention pdfUri");
		assert.ok(rule8Line.includes("pdf({ path: pdfUri })"), "#8 must mention pdf({ path: pdfUri })");
		assert.doesNotMatch(rule8Line, /\bvisual\b|\bdemo\b|\bshow_image\b/i, "#8 must stay free of teacher/practice-only visual/demo/show_image mentions");

		const rule12Line = EXAM_PLANNER_TEACHER_INSTRUCTIONS.split("\n").find((l) => l.startsWith("12.")) ?? "";
		assert.ok(rule12Line.includes("For exam 3D or dynamic-motion topics"), "#12 must extend to dynamic-motion topics");
		assert.ok(rule12Line.includes("topicImages"), "#12 must mention topicImages");
		assert.ok(rule12Line.includes("show_image"), "#12 must mention show_image");
		assert.ok(rule12Line.includes("showImageUri"), "#12 must mention showImageUri");
		assert.ok(rule12Line.includes("visual({ pdf: { path: pdfUri, page } })"), "#12 must mention crop-only visual PDF invocation");
		assert.match(rule12Line, /crop-only/i, "#12 must specify crop-only");

		// Preserve existing S6 pins on #12 and agent scoping across registered instructions
		assert.match(EXAM_PLANNER_TEACHER_INSTRUCTIONS, /^12\..*visual.*demo.*quiz.*YouTube/im);
		assert.match(
			EXAM_PLANNER_TEACHER_INSTRUCTIONS,
			/^12\..*Never paste raw TikZ code.*multistage 3D or biological processes.*prefer a step-by-step interactive demo over a crowded static SVG/im,
		);

		const h = createHarness(makeTempDir());
		const dispose = activate(h.ctx);
		try {
			const practiceText = h.instructions
				.filter((i) => i.agents.includes("practice"))
				.map((i) => i.text)
				.join("\n");
			const proberText = h.instructions
				.filter((i) => i.agents.includes("prober"))
				.map((i) => i.text)
				.join("\n");
			assert.doesNotMatch(practiceText, /\bplan_init\b|\bask_user_question\b|\bvisual\b|\bdemo\b/i);
			assert.doesNotMatch(proberText, /\bplan_init\b|\bask_user_question\b|\bvisual\b|\bdemo\b/i);
		} finally {
			h.abort();
			dispose();
		}
	});
});
