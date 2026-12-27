import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import type {
	ChatListItem,
	GraphSnapshot,
	PluginBackendContext,
	PluginManifest,
	PluginTools,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { createZipBuffer } from "../src/bundle-io.ts";
import { QuestionUsageStore } from "../src/question-usage.ts";
import {
	ExamPlannerStore,
	validateCourseRecord,
	validateTopicRecord,
} from "../src/store.ts";
import {
	MAX_SOURCES_PER_COURSE,
	MAX_SOURCE_ANCHORS_PER_TOPIC,
	MAX_STYLE_PROFILE_LEN,
	type BundleExportBeginResult,
	type BundleExportChunkResult,
	type BundleImportCommitResult,
	type GetQuestionBankResult,
	type PlannerSnapshot,
	type ReadCourseAssetsBatchResult,
	type ReadCourseSourceRawResult,
} from "../src/types.ts";
import {
	downloadExamBundleZip,
	handoffCourseAssetsToImageOcclusion,
	uploadExamBundleZip,
} from "../src/view.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "exam-planner-phase3-"): string {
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

// Valódi, érvényes 1x1 PNG (IHDR + IDAT + IEND)
const VALID_PNG_1X1 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
	"base64",
);
const VALID_PDF = Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n", "utf8");

function sha256Hex(buf: Buffer | Uint8Array): string {
	return createHash("sha256").update(buf).digest("hex");
}

async function loadHostValidatePluginSchema(): Promise<((schema: unknown) => unknown) | null> {
	const envRoot = process.env.LEARNHARNESS_REPO_ROOT?.trim();
	const candidate = envRoot ? path.join(envRoot, "src", "core", "plugin-validation.ts") : null;
	if (candidate && fs.existsSync(candidate)) {
		const mod = await import(pathToFileURL(candidate).href);
		return mod.validatePluginSchema as (schema: unknown) => unknown;
	}
	return null;
}

function createPhase3Harness(dataDirectory: string) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const toolFactories: PluginTools[] = [];
	const abortController = new AbortController();

	const sessions: ChatListItem[] = [
		{
			id: "chat-chem-1",
			title: "Szerves kémia tanulás",
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-05T12:00:00.000Z",
			kind: "teach",
			messageCount: 10,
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
		name: "Vizsgatervező",
		version: "4.0.0",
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
		registerTools(contrib: PluginTools) {
			toolFactories.push(contrib);
			return () => {
				const idx = toolFactories.indexOf(contrib);
				if (idx >= 0) toolFactories.splice(idx, 1);
			};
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

	const dispose = activate(ctx);
	return {
		ctx,
		toolFactories,
		dispose,
		async call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> {
			const h = handlers.get(name);
			if (!h) throw new Error(`Missing handler: ${name}`);
			return (await h(input)) as T;
		},
	};
}

describe("Fázis 3 bekötés (v4.1): Kanonikus források, budget-elt ágens toolok, chunkolt ExamBundle v1 & image-occlusion átadás", () => {
	it("1. Adatmodell & store.ts v1 kompatibilitás: opcionális Course.sources és Topic.sourceAnchors validáció + path/kulcs védelem", () => {
		const dir = makeTempDir();
		const store = new ExamPlannerStore(dir);

		// Régi v1 rekordok sources/sourceAnchors nélkül 100%-ban érintetlenül kerekednek
		const legacyCourse = validateCourseRecord({
			id: "course-v1",
			name: "Statisztika",
			color: "#3b82f6",
			examDate: "2026-06-20",
			bufferDays: 3,
			dailyTarget: 0,
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-01T00:00:00.000Z",
		});
		assert.equal("sources" in legacyCourse, false);

		const legacyTopic = validateTopicRecord({
			id: "topic-v1",
			courseId: "course-v1",
			order: 0,
			title: "Valószínűségi változók",
			status: "not_started",
			confidence: 1,
			notes: "",
			lastReviewedAt: null,
			linkedSessionIds: [],
			linkedNodeIds: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-01T00:00:00.000Z",
		});
		assert.equal("sourceAnchors" in legacyTopic, false);

		// Érvényes sources + sourceAnchors mentése és visszatöltése version: 2 alatt
		const validHash = "a".repeat(64);
		store.save({
			version: 2,
			revision: 1,
			courses: [
				{
					...legacyCourse,
					sources: [
						{
							id: "src_1",
							title: "Valószínűségszámítás jegyzet",
							relPath: "sources/course-v1/src_1.md",
							indexRelPath: "sources/course-v1/src_1.index.json",
							kind: "md",
							sha256: validHash,
							indexed: true,
							sectionCount: 4,
							addedAt: "2026-05-01T10:00:00.000Z",
						},
					],
				},
			],
			topics: [
				{
					...legacyTopic,
					sourceAnchors: [{ sourceId: "src_1", heading: "Bayes-tétel", pageStart: 12, pageEnd: 15, note: "Fontos" }],
				},
			],
		});

		const reloaded = store.load();
		assert.equal(reloaded.recoveryWarning, null);
		assert.equal(reloaded.state.version, 2);
		assert.equal(reloaded.state.courses[0]!.sources?.length, 1);
		assert.equal(reloaded.state.topics[0]!.sourceAnchors?.[0]?.heading, "Bayes-tétel");

		// Negatív path-traversal és kereszt-kurzus útvonal elutasítása
		for (const badPath of [
			"sources/course-v1/../other/src_1.md",
			"sources/other-course/src_1.md",
			"/etc/passwd.md",
			"C:/secret/src_1.md",
			"sources/course-v1/src_1.pdf", // kind === "md" nem egyezik
		]) {
			assert.throws(() =>
				validateCourseRecord({
					...legacyCourse,
					sources: [
						{
							id: "src_1",
							title: "Rossz",
							relPath: badPath,
							indexRelPath: "sources/course-v1/src_1.index.json",
							kind: "md",
							sha256: validHash,
							indexed: true,
							addedAt: "2026-05-01T10:00:00.000Z",
						},
					],
				}),
			);
		}

		// Tiltott kulcs / pageEnd < pageStart / túl sok forrás / túl sok horgony
		assert.throws(() =>
			validateTopicRecord({
				...legacyTopic,
				sourceAnchors: [{ sourceId: "src_1", pageStart: 10, pageEnd: 5 }],
			}),
		);
		assert.throws(() =>
			validateTopicRecord({
				...legacyTopic,
				sourceAnchors: [{ sourceId: "__proto__", heading: "X" }],
			}),
		);
		assert.throws(() =>
			validateTopicRecord({
				...legacyTopic,
				sourceAnchors: Array.from({ length: MAX_SOURCE_ANCHORS_PER_TOPIC + 1 }, (_, i) => ({
					sourceId: `s_${i}`,
				})),
			}),
		);
		assert.throws(() =>
			validateCourseRecord({
				...legacyCourse,
				sources: Array.from({ length: MAX_SOURCES_PER_COURSE + 1 }, (_, i) => ({
					id: `src_${i}`,
					title: `S ${i}`,
					relPath: `sources/course-v1/src_${i}.md`,
					indexRelPath: `sources/course-v1/src_${i}.index.json`,
					kind: "md",
					sha256: validHash,
					indexed: true,
					addedAt: "2026-05-01T10:00:00.000Z",
				})),
			}),
		);
	});

	it("2. Kanonikus forrás RPC-k (save-course-source, save-course-source-index, read-course-source-raw, delete-course-source) + .md/.pdf indexelés", async () => {
		const dir = makeTempDir();
		const h = createPhase3Harness(dir);
		try {
			const c = await h.call("save-course", {
				name: "Optika",
				color: "#06b6d4",
				examDate: "2026-07-01",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;

			// 1. Markdown forrás automatikus indexeléssel
			const mdSnap = await h.call("save-course-source", {
				courseId,
				title: "Hullámoptika jegyzet",
				kind: "md",
				text: "# Interferencia\nYoung-féle kétréses kísérlet.\n## Fáziskülönbség\nKonstruktív interferencia feltétele.\n",
				todayIso: "2026-06-01",
			});
			const mdSrc = mdSnap.state.courses[0]!.sources![0]!;
			assert.equal(mdSrc.kind, "md");
			assert.equal(mdSrc.indexed, true);
			assert.equal(mdSrc.sectionCount, 2);
			assert.equal(fs.existsSync(path.join(dir, mdSrc.relPath)), true);
			assert.equal(fs.existsSync(path.join(dir, mdSrc.indexRelPath)), true);

			// 2. PDF forrás először index nélkül -> majd read-course-source-raw + save-course-source-index
			const pdfUnindexedSnap = await h.call("save-course-source", {
				courseId,
				title: "Geometriai optika PDF",
				kind: "pdf",
				dataBase64: VALID_PDF.toString("base64"),
				todayIso: "2026-06-01",
			});
			const pdfSrc = pdfUnindexedSnap.state.courses[0]!.sources![1]!;
			assert.equal(pdfSrc.kind, "pdf");
			assert.equal(pdfSrc.indexed, false);
			assert.equal(fs.existsSync(path.join(dir, pdfSrc.relPath)), true);

			const rawPdf = await h.call<ReadCourseSourceRawResult>("read-course-source-raw", {
				courseId,
				sourceId: pdfSrc.id,
			});
			assert.equal(rawPdf.mimeType, "application/pdf");
			assert.deepEqual(Buffer.from(rawPdf.dataBase64, "base64"), VALID_PDF);

			const indexedSnap = await h.call("save-course-source-index", {
				courseId,
				sourceId: pdfSrc.id,
				markdown: "--- Page 1 ---\n# Fénytörés\nSnellius-Descartes törvény.\n\n--- Page 2 ---\n# Lencsék\nLeképzési törvény: 1/f = 1/t + 1/k.\n",
				todayIso: "2026-06-01",
			});
			const pdfAfter = indexedSnap.state.courses[0]!.sources!.find((s) => s.id === pdfSrc.id)!;
			assert.equal(pdfAfter.indexed, true);
			assert.equal(pdfAfter.totalPages, 2);
			assert.equal(pdfAfter.sectionCount, 2);

			// Tétel sourceAnchor csatolása -> delete-course-source törli a fájlokat ÉS kitisztítja az árva anchorokat
			await h.call("save-topic", {
				courseId,
				title: "Fénytörés",
				sourceAnchors: [{ sourceId: pdfSrc.id, heading: "Fénytörés", pageStart: 1, pageEnd: 1 }],
				todayIso: "2026-06-01",
			});
			const afterDel = await h.call("delete-course-source", {
				courseId,
				sourceId: pdfSrc.id,
				todayIso: "2026-06-01",
			});
			assert.equal(afterDel.state.courses[0]!.sources?.length, 1);
			assert.equal(afterDel.state.topics[0]!.sourceAnchors, undefined);
			assert.equal(fs.existsSync(path.join(dir, pdfSrc.relPath)), false);
			assert.equal(fs.existsSync(path.join(dir, pdfSrc.indexRelPath)), false);
		} finally {
			h.dispose();
		}
	});

	it("3. Budget-elt ágens toolok (exam_planner_search_source & exam_planner_read_section) minden ágensnél + valós host validatePluginSchema", async () => {
		const dir = makeTempDir();
		const h = createPhase3Harness(dir);
		try {
			const c = await h.call("save-course", {
				name: "Szerves kémia",
				color: "#22c55e",
				examDate: "2026-07-05",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;

			const longBody = `${"Kémiai mechanizmus részletes leírása. ".repeat(400)}ZÁRÓ_JELÖLŐ`;
			const srcSnap = await h.call("save-course-source", {
				courseId,
				title: "Reakciómechanizmusok",
				kind: "pdf",
				markdown: [
					"--- Page 1 ---",
					"# Nukleofil szubsztitúció",
					"Az SN1 és SN2 reakciók kinetikája és sztereokémiája.",
					"## SN2 mechanizmus",
					"Egy lépésben, hátoldali támadással és Walden-inverzióval zajlik.",
					"",
					"--- Page 2 ---",
					"# Elimináció",
					longBody,
				].join("\n"),
				todayIso: "2026-06-01",
			});
			const sourceId = srcSnap.state.courses[0]!.sources![0]!.id;

			await h.call("save-topic", {
				courseId,
				title: "SN1 és SN2 reakciók",
				linkedSessionIds: ["chat-chem-1"],
				sourceAnchors: [{ sourceId, heading: "Nukleofil szubsztitúció", pageStart: 1, pageEnd: 1 }],
				todayIso: "2026-06-01",
			});

			// Mindhárom ágens (prober, practice, teacher) megkapja a 2 read-only forrás toolt
			const validatePluginSchema = await loadHostValidatePluginSchema();
			for (const agent of ["prober", "practice", "teacher"] as const) {
				const tools = h.toolFactories[0]!.create({ chatId: "chat-chem-1", agent, sessionKindId: agent === "practice" ? "practice" : "teach" });
				const searchTool = tools.find((t) => t.name === "exam_planner_search_source");
				const readTool = tools.find((t) => t.name === "exam_planner_read_section");
				assert.ok(searchTool, `${agent} kell kapjon exam_planner_search_source toolt`);
				assert.ok(readTool, `${agent} kell kapjon exam_planner_read_section toolt`);
				if (validatePluginSchema) {
					assert.doesNotThrow(() => validatePluginSchema(searchTool!.parameters), "search_source schema invalid");
					assert.doesNotThrow(() => validatePluginSchema(readTool!.parameters), "read_section schema invalid");
				}
			}

			const practiceTools = h.toolFactories[0]!.create({ chatId: "chat-chem-1", agent: "practice", sessionKindId: "practice" });
			const getCtxTool = practiceTools.find((t) => t.name === "exam_planner_get_context")!;
			const searchTool = practiceTools.find((t) => t.name === "exam_planner_search_source")!;
			const readTool = practiceTools.find((t) => t.name === "exam_planner_read_section")!;

			// exam_planner_get_context láttatja a sourceAnchors + courseSources adatokat
			const ctxOut = await getCtxTool.execute("tc-ctx", { scope: "auto" }, new AbortController().signal);
			const ctxJson = JSON.parse((ctxOut.content[0] as { text: string }).text) as {
				linkedTopics: Array<{ sourceAnchors?: unknown[]; courseSources?: unknown[] }>;
			};
			assert.equal(ctxJson.linkedTopics[0]!.sourceAnchors?.length, 1);
			assert.equal(ctxJson.linkedTopics[0]!.courseSources?.length, 1);

			// Aktív csatolt chatben containerId/sourceId nélkül is az aktív kurzus forrásaiban keres!
			const searchOut = await searchTool.execute(
				"tc-search-1",
				{ query: "szubsztitucio Walden", limit: 5 },
				new AbortController().signal,
			);
			const searchJson = JSON.parse((searchOut.content[0] as { text: string }).text) as {
				hits: Array<{ sourceId: string; sourceTitle: string; heading: string; pageStart?: number; snippet: string }>;
			};
			assert.ok(searchJson.hits.length >= 1 && searchJson.hits.length <= 5);
			assert.equal(searchJson.hits[0]!.sourceId, sourceId);
			assert.equal(searchJson.hits[0]!.sourceTitle, "Reakciómechanizmusok");
			assert.equal(searchJson.hits[0]!.pageStart, 1);
			for (const hit of searchJson.hits) {
				assert.ok(hit.snippet.length <= 300, `Snippet túl hosszú: ${hit.snippet.length}`);
			}

			// read_section címsor alapján (alfejezettel együtt)
			const secByHeading = await readTool.execute(
				"tc-read-h",
				{ sourceId, heading: "Nukleofil szubsztitúció" },
				new AbortController().signal,
			);
			const secHeadingJson = JSON.parse((secByHeading.content[0] as { text: string }).text) as {
				content: string;
				truncated: boolean;
				pageStart?: number;
			};
			assert.match(secHeadingJson.content, /Walden-inverzióval/);
			assert.equal(secHeadingJson.truncated, false);
			assert.equal(secHeadingJson.pageStart, 1);

			// read_section oldalszám alapján + kemény 12 000 karakteres plafon (>15 000 kar. tartalomra)
			const secByPage = await readTool.execute(
				"tc-read-p",
				{ sourceId, pageStart: 2, pageEnd: 2, maxChars: 12000 },
				new AbortController().signal,
			);
			const secPageJson = JSON.parse((secByPage.content[0] as { text: string }).text) as {
				content: string;
				truncated: boolean;
				totalMatchedChars: number;
			};
			assert.equal(secPageJson.truncated, true);
			assert.ok(secPageJson.content.length <= 12000);
			assert.ok(secPageJson.totalMatchedChars > 12000);

			// Kemény limit (>20000 kérés esetén is clampelve marad <=20000)
			const secOverCap = await readTool.execute(
				"tc-read-cap",
				{ sourceId, heading: "Elimináció", maxChars: 99999 },
				new AbortController().signal,
			);
			const secOverJson = JSON.parse((secOverCap.content[0] as { text: string }).text) as { content: string };
			assert.ok(secOverJson.content.length <= 20000);
		} finally {
			h.dispose();
		}
	});

	it("4. Chunkolt ExamBundle v1 ZIP import E2E: tömbösített feltöltés, .md + pre-indexed .pdf + unindexed .pdf, assets & imageRef -> plugin-asset://, idempotens merge (FSRS/linkek/usage megőrzése), abort cleanup", async () => {
		const dir = makeTempDir();
		const h = createPhase3Harness(dir);
		try {
			const courseId = "course_chem_bundle";
			const zipV1 = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "bundle-chem-2026-v1",
							course: {
								id: courseId,
								name: "Fizikai kémia",
								color: "#f59e0b",
								examDate: "2026-07-10",
								bufferDays: 3,
								dailyTarget: 0,
							},
						}),
						"utf8",
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(
						JSON.stringify([
							{
								id: "t_thermo_1",
								order: 0,
								title: "Termodinamika I. főtétele",
								notes: "Eredeti jegyzet v1",
							},
							{
								id: "t_kinetics_2",
								order: 1,
								title: "Reakciókinetika",
								notes: "Arrhenius-egyenlet",
							},
						]),
						"utf8",
					),
				},
				{
					path: "questions.json",
					data: Buffer.from(
						JSON.stringify({
							styleProfile: "Számítási és grafikon-elemző vizsgakérdések.",
							questions: [
								{
									id: "q_thermo_1",
									topicId: "t_thermo_1",
									text: "Elemezd a Carnot-körfolyamat p-V diagramját!",
									questionType: "ábraelemzés",
									difficulty: "medium",
									imageRef: "assets/carnot_pv.png",
								},
							],
						}),
						"utf8",
					),
				},
				{
					path: "sources/termodinamika.md",
					data: Buffer.from("# Első főtétel\nBelső energia megmaradása.\n", "utf8"),
				},
				{
					path: "sources/atlas.pdf",
					data: VALID_PDF,
					compress: false,
				},
				{
					path: "sources/atlas.index.md",
					data: Buffer.from("--- Page 1 ---\n# Fázisdiagramok\nClausius-Clapeyron egyenlet.\n", "utf8"),
				},
				{
					path: "sources/raw_slides.pdf",
					data: VALID_PDF,
					compress: false,
				},
				{
					path: "assets/carnot_pv.png",
					data: VALID_PNG_1X1,
					compress: false,
				},
			]);

			// Multi-chunk feltöltés közvetlen RPC-kel (kicsi chunk-okra vágva)
			const begin = await h.call<{ uploadId: string; maxChunkBytes: number }>("bundle-import-begin", {
				totalBytes: zipV1.length,
				sha256: sha256Hex(zipV1),
				mode: "merge",
			});
			const partSize = Math.max(64, Math.ceil(zipV1.length / 3));
			let seq = 0;
			for (let offset = 0; offset < zipV1.length; offset += partSize) {
				const slice = zipV1.subarray(offset, Math.min(offset + partSize, zipV1.length));
				await h.call("bundle-import-chunk", {
					uploadId: begin.uploadId,
					seq,
					base64: slice.toString("base64"),
				});
				seq += 1;
			}
			assert.ok(seq >= 2, "Több chunkban kell feltöltődjön");

			const commitRes = await h.call<BundleImportCommitResult>("bundle-import-commit", {
				uploadId: begin.uploadId,
				todayIso: "2026-06-01",
			});

			assert.equal(commitRes.courseId, courseId);
			assert.equal(commitRes.bundleId, "bundle-chem-2026-v1");
			assert.equal(commitRes.topicsUpserted, 2);
			assert.equal(commitRes.questionsUpserted, 1);
			assert.equal(commitRes.sourcesImported, 3); // .md + pre-indexed .pdf + unindexed .pdf (companion .index.md NEM külön forrás!)
			assert.equal(commitRes.assetsImported, 1);
			assert.deepEqual(commitRes.assetRefs, [`${courseId}/carnot_pv.png`]);
			assert.equal(commitRes.unindexedPdfSourceIds.length, 1);

			// Staging mappa üres commit után
			const stagingDir = path.join(dir, ".bundle-uploads");
			const remainingParts = fs.existsSync(stagingDir)
				? fs.readdirSync(stagingDir).filter((n) => n.endsWith(".part"))
				: [];
			assert.equal(remainingParts.length, 0);

			// Kép a megfelelő <dataDir>/assets/<courseId>/ útvonalon van, és sample_questions pontos plugin-asset:// URI-t ad!
			assert.equal(fs.existsSync(path.join(dir, "assets", courseId, "carnot_pv.png")), true);
			const qb = await h.call<GetQuestionBankResult>("get-question-bank", { containerId: courseId });
			assert.equal(qb.questions[0]!.imageRef, `${courseId}/carnot_pv.png`);
			assert.equal(qb.styleProfile, "Számítási és grafikon-elemző vizsgakérdések.");

			const practiceTools = h.toolFactories[0]!.create({ chatId: "chat-chem-1", agent: "practice", sessionKindId: "practice" });
			const sampleTool = practiceTools.find((t) => t.name === "exam_planner_sample_questions")!;
			const sampled = await sampleTool.execute(
				"tc-s1",
				{ targetKey: "topic:t_thermo_1", count: 1 },
				new AbortController().signal,
			);
			const sampledJson = JSON.parse((sampled.content[0] as { text: string }).text) as {
				questions: Array<{ id: string; showImageUri?: string }>;
			};
			assert.equal(
				sampledJson.questions[0]!.showImageUri,
				`plugin-asset://exam-planner/assets/${courseId}/carnot_pv.png`,
			);

			// Pre-indexed PDF azonnal kereshető!
			const searchTool = practiceTools.find((t) => t.name === "exam_planner_search_source")!;
			const pdfHit = await searchTool.execute(
				"tc-s-pdf",
				{ containerId: courseId, query: "Clausius Clapeyron" },
				new AbortController().signal,
			);
			const pdfHitJson = JSON.parse((pdfHit.content[0] as { text: string }).text) as {
				hits: Array<{ heading: string; pageStart?: number }>;
			};
			assert.equal(pdfHitJson.hits.length, 1);
			assert.equal(pdfHitJson.hits[0]!.heading, "Fázisdiagramok");
			assert.equal(pdfHitJson.hits[0]!.pageStart, 1);

			// --- Idempotens MERGE teszt: meglévő haladás, linkedSessionIds, externalSessionLinks & question-usage.json megőrzése! ---
			await h.call("save-topic", {
				id: "t_thermo_1",
				courseId,
				title: "Termodinamika I. főtétele",
				status: "understood",
				confidence: 5,
				lastReviewedAt: "2026-06-01",
				linkedSessionIds: ["chat-chem-1"],
				todayIso: "2026-06-01",
			});
			await h.call("link-path-node-session", {
				pathId: "lp-ext",
				nodeId: "n1",
				chatId: "chat-chem-1",
				todayIso: "2026-06-01",
			});
			const usageBefore = new QuestionUsageStore(dir).load().entries["q_thermo_1"];
			assert.equal(usageBefore?.servedCount, 1);

			// Frissített csomag v2 (módosított tétel-jegyzet) újraimportálása merge módban
			const zipV2 = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "bundle-chem-2026-v2",
							course: {
								id: courseId,
								name: "Fizikai kémia (frissített)",
								examDate: "2026-07-12",
							},
						}),
						"utf8",
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(
						JSON.stringify([
							{
								id: "t_thermo_1",
								order: 0,
								title: "Termodinamika I. főtétele (bővített)",
								notes: "Frissített jegyzet v2",
								status: "not_started",
								confidence: 1,
							},
						]),
						"utf8",
					),
				},
			]);

			await uploadExamBundleZip(
				{ call: (op, inp) => h.call(op, inp), todayIso: "2026-06-02" },
				{ bytes: zipV2, mode: "merge" },
			);

			const afterMerge = await h.call("get-state", { todayIso: "2026-06-02" });
			const mergedTopic = afterMerge.state.topics.find((t) => t.id === "t_thermo_1")!;
			assert.equal(mergedTopic.title, "Termodinamika I. főtétele (bővített)");
			assert.equal(mergedTopic.notes, "Frissített jegyzet v2");
			// Megőrzött tanulási állapot!
			assert.equal(mergedTopic.status, "understood");
			assert.equal(mergedTopic.confidence, 5);
			assert.equal(mergedTopic.lastReviewedAt, "2026-06-01");
			assert.deepEqual(mergedTopic.linkedSessionIds, ["chat-chem-1"]);
			assert.deepEqual(afterMerge.state.externalSessionLinks?.["lp:lp-ext:n1"], ["chat-chem-1"]);
			assert.equal(new QuestionUsageStore(dir).load().entries["q_thermo_1"]?.servedCount, 1);

			// Negatív: styleProfile > 800 elutasítva
			const badStyleZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "b-bad-style",
							course: { id: courseId, name: "Fizikai kémia", examDate: "2026-07-12" },
						}),
						"utf8",
					),
				},
				{
					path: "questions.json",
					data: Buffer.from(
						JSON.stringify({ styleProfile: "A".repeat(MAX_STYLE_PROFILE_LEN + 1), questions: [] }),
						"utf8",
					),
				},
			]);
			await assert.rejects(
				() =>
					uploadExamBundleZip(
						{ call: (op, inp) => h.call(op, inp), todayIso: "2026-06-02" },
						{ bytes: badStyleZip, mode: "merge" },
					),
				/1000/,
			);

			// bundle-import-abort azonnal törli a staging .part fájlt
			const abortBegin = await h.call<{ uploadId: string }>("bundle-import-begin", {
				totalBytes: zipV2.length,
				sha256: sha256Hex(zipV2),
				mode: "merge",
			});
			await h.call("bundle-import-chunk", {
				uploadId: abortBegin.uploadId,
				seq: 0,
				base64: zipV2.subarray(0, 32).toString("base64"),
			});
			const abortRes = await h.call<{ aborted: boolean }>("bundle-import-abort", {
				uploadId: abortBegin.uploadId,
			});
			assert.equal(abortRes.aborted, true);
			assert.equal(
				fs.readdirSync(stagingDir).filter((n) => n.endsWith(".part")).length,
				0,
			);
		} finally {
			h.dispose();
		}
	});

	it("5. Bounded chunkolt export (bundle-export-begin/chunk) + teljes round-trip új példányba (0 dupla assets mappa) + auto cleanup", async () => {
		const dirA = makeTempDir("exam-planner-expA-");
		const dirB = makeTempDir("exam-planner-expB-");
		const hA = createPhase3Harness(dirA);
		const hB = createPhase3Harness(dirB);
		try {
			const c = await hA.call("save-course", {
				name: "Elektrodinamika",
				color: "#a855f7",
				examDate: "2026-07-15",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;

			const srcSnap = await hA.call("save-course-source", {
				courseId,
				title: "Maxwell-egyenletek PDF",
				kind: "pdf",
				dataBase64: VALID_PDF.toString("base64"),
				markdown: "--- Page 1 ---\n# Gauss-törvény\nElektromos fluxus.\n",
				todayIso: "2026-06-01",
			});
			const srcId = srcSnap.state.courses[0]!.sources![0]!.id;

			// Kép asset mentése az első példányba egy mini bundle importon keresztül
			const seedZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "seed-1",
							course: { id: courseId, name: "Elektrodinamika", examDate: "2026-07-15" },
						}),
						"utf8",
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(
						JSON.stringify([
							{
								id: "t_maxwell",
								order: 0,
								title: "Maxwell-egyenletek",
								notes: "4 alapegyenlet",
								sourceAnchors: [{ sourceId: srcId, heading: "Gauss-törvény", pageStart: 1, pageEnd: 1 }],
							},
						]),
						"utf8",
					),
				},
				{
					path: "questions.json",
					data: Buffer.from(
						JSON.stringify({
							styleProfile: "Vektoranalízis + ábraelemzés",
							questions: [
								{
									id: "q_max_1",
									topicId: "t_maxwell",
									text: "Határozd meg a fluxust az ábrán!",
									questionType: "ábraelemzés",
									difficulty: "hard",
									imageRef: "assets/field_lines.png",
								},
							],
						}),
						"utf8",
					),
				},
				{ path: "assets/field_lines.png", data: VALID_PNG_1X1, compress: false },
			]);
			await uploadExamBundleZip(
				{ call: (op, inp) => hA.call(op, inp), todayIso: "2026-06-01" },
				{ bytes: seedZip, mode: "merge" },
			);

			// Exportálás bounded chunkolt RPC-kkel (`downloadExamBundleZip`)
			const exported = await downloadExamBundleZip(
				{ call: (op, inp) => hA.call(op, inp) },
				{ courseId, includeSources: true, includeAssets: true },
			);
			assert.ok(exported.totalBytes > 100);
			assert.match(exported.filename, /\.zip$/);

			// Export staging temp ZIP automatikusan törölve az utolsó chunk után!
			const expStagingDir = path.join(dirA, ".bundle-exports");
			const leftoverZips = fs.existsSync(expStagingDir)
				? fs.readdirSync(expStagingDir).filter((n) => n.endsWith(".zip"))
				: [];
			assert.equal(leftoverZips.length, 0);

			// Visszaimportálás egy teljesen tiszta B példányba
			const reimported = await uploadExamBundleZip(
				{ call: (op, inp) => hB.call(op, inp), todayIso: "2026-06-02" },
				{ bytes: exported.bytes, mode: "merge" },
			);
			assert.equal(reimported.courseId, courseId);
			assert.equal(reimported.topicsUpserted, 1);
			assert.equal(reimported.questionsUpserted, 1);
			assert.equal(reimported.sourcesImported, 1);
			assert.equal(reimported.unindexedPdfSourceIds.length, 0, "A PDF index .index.md megmaradt export-import során!");
			assert.deepEqual(reimported.assetRefs, [`${courseId}/field_lines.png`]);

			const stateB = await hB.call("get-state", { todayIso: "2026-06-02" });
			assert.equal(stateB.state.courses[0]!.sources?.[0]?.indexed, true);
			assert.equal(stateB.state.topics[0]!.sourceAnchors?.[0]?.heading, "Gauss-törvény");
			const qbB = await hB.call<GetQuestionBankResult>("get-question-bank", { containerId: courseId });
			assert.equal(qbB.styleProfile, "Vektoranalízis + ábraelemzés");
			assert.equal(qbB.questions[0]!.imageRef, `${courseId}/field_lines.png`);

			// Meglévő JSON export-backup / import-backup továbbra is 100% ép!
			const jsonBak = await hB.call<{ json: string }>("export-backup", {});
			assert.ok(jsonBak.json.includes("Elektrodinamika"));
			const jsonImp = await hB.call("import-backup", {
				mode: "replace",
				rawJson: jsonBak.json,
				todayIso: "2026-06-02",
			});
			assert.equal(jsonImp.state.courses.length, 1);
		} finally {
			hA.dispose();
			hB.dispose();
		}
	});

	it("6. read-course-assets-batch (max 10 / max 10 MiB / kurzus-határ) & frontend image-occlusion átadás (batching + 404/403 degradáció)", async () => {
		const dir = makeTempDir();
		const h = createPhase3Harness(dir);
		try {
			const courseId = "course_diagrams";
			const assetEntries = Array.from({ length: 12 }, (_, i) => ({
				path: `assets/diagram_${String(i + 1).padStart(2, "0")}.png`,
				data: VALID_PNG_1X1,
				compress: false,
			}));
			const zip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "bundle-diagrams",
							course: { id: courseId, name: "Műszaki rajz", examDate: "2026-07-20" },
						}),
						"utf8",
					),
				},
				...assetEntries,
			]);

			const commitRes = await uploadExamBundleZip(
				{ call: (op, inp) => h.call(op, inp), todayIso: "2026-06-01" },
				{ bytes: zip, mode: "merge" },
			);
			assert.equal(commitRes.assetRefs.length, 12);

			// >10 elem elutasítva
			await assert.rejects(
				() =>
					h.call<ReadCourseAssetsBatchResult>("read-course-assets-batch", {
						courseId,
						assetRefs: commitRes.assetRefs,
					}),
				/10/,
			);

			// Kereszt-kurzus / traversal assetRef elutasítva
			await assert.rejects(
				() =>
					h.call<ReadCourseAssetsBatchResult>("read-course-assets-batch", {
						courseId,
						assetRefs: ["other_course/diagram_01.png"],
					}),
				/tartozik|érvénytelen/i,
			);

			// Frontend handoff 12 ábrával -> 2 batch (10 + 2), helyes POST /api/plugins/image-occlusion/call + operation: "cards.importBatch"
			const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
			const okResult = await handoffCourseAssetsToImageOcclusion(
				{
					call: (op, inp) => h.call(op, inp),
					fetchFn: async (url, init) => {
						const parsedBody = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
						calls.push({ url, body: parsedBody });
						const items = ((parsedBody.input as Record<string, unknown>)?.items as unknown[]) ?? [];
						return {
							ok: true,
							status: 200,
							json: async () => ({
								result: {
									deckId: "deck-1",
									createdCount: items.length,
									skippedCount: 0,
									cardIds: items.map((_, idx) => `c-${idx}`),
								},
							}),
						};
					},
				},
				{
					courseId,
					deckName: "Műszaki rajz",
					assetRefs: commitRes.assetRefs,
					cardMode: "recognition",
				},
			);

			assert.equal(okResult.status, "ok");
			assert.equal(okResult.batchesSent, 2);
			assert.equal(okResult.createdCount, 12);
			assert.equal(calls.length, 2);
			assert.equal(calls[0]!.url, "/api/plugins/image-occlusion/call");
			assert.equal(calls[0]!.body.operation, "cards.importBatch");
			const firstInput = calls[0]!.body.input as {
				deckName: string;
				cardMode: string;
				updateExisting?: boolean;
				items: Array<Record<string, unknown>>;
			};
			const secondInput = calls[1]!.body.input as { items: Array<Record<string, unknown>> };
			assert.equal(firstInput.deckName, "Műszaki rajz");
			assert.equal(firstInput.cardMode, "recognition");
			assert.equal(firstInput.updateExisting, true);
			assert.equal(firstInput.items.length, 10);
			assert.equal(secondInput.items.length, 2);
			assert.equal(firstInput.items[0]!.mimeType, "image/png");
			assert.equal(firstInput.items[0]!.dataBase64, VALID_PNG_1X1.toString("base64"));

			// Graceful degradation: 404 (nincs telepítve) és 409 (kikapcsolt plugin, host plugin-host.ts:603) -> 0 crash!
			for (const status of [404, 409]) {
				const deg = await handoffCourseAssetsToImageOcclusion(
					{
						call: (op, inp) => h.call(op, inp),
						fetchFn: async () => ({
							ok: false,
							status,
							json: async () => ({ error: status === 409 ? "Plugin disabled" : "Plugin not found" }),
						}),
					},
					{
						courseId,
						deckName: "Műszaki rajz",
						assetRefs: commitRes.assetRefs.slice(0, 2),
					},
				);
				assert.equal(deg.status, "unavailable", `HTTP ${status} -> unavailable degradáció szükséges`);
				assert.match(deg.message, /nincs telepítve|engedélyezve/i);
			}

			// Graceful degradation: hálózati hiba -> 0 crash!
			const degNet = await handoffCourseAssetsToImageOcclusion(
				{
					call: (op, inp) => h.call(op, inp),
					fetchFn: async () => {
						throw new Error("Connection refused");
					},
				},
				{
					courseId,
					deckName: "Műszaki rajz",
					assetRefs: commitRes.assetRefs.slice(0, 1),
				},
			);
			assert.equal(degNet.status, "unavailable");
			assert.match(degNet.message, /nem érhető el/i);
		} finally {
			h.dispose();
		}
	});

	it("7. Replace mód kurzus-izoláció, symlink/junction elutasítás és >10 MiB batch dinamikus darabolás", async () => {
		const dir = makeTempDir("exam-planner-sec-");
		const outsideDir = makeTempDir("exam-planner-outside-");
		const h = createPhase3Harness(dir);
		try {
			// Két kurzus: courseA (megmarad érintetlenül) + courseB (replace célpont)
			const cA = await h.call("save-course", {
				name: "Történelem",
				color: "#3b82f6",
				examDate: "2026-07-01",
				todayIso: "2026-06-01",
			});
			const courseAId = cA.state.courses[0]!.id;
			await h.call("save-topic", {
				courseId: courseAId,
				title: "Ókor",
				todayIso: "2026-06-01",
			});

			const courseBId = "course_replace_b";
			const initialZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "b-init",
							course: { id: courseBId, name: "Földrajz", examDate: "2026-07-10" },
						}),
						"utf8",
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(
						JSON.stringify([
							{ id: "tb_old", order: 0, title: "Régi tétel" },
							{ id: "tb_keep", order: 1, title: "Megmaradó tétel" },
						]),
						"utf8",
					),
				},
				{
					path: "sources/old_notes.md",
					data: Buffer.from("# Régi\nTörlendő tartalom.\n", "utf8"),
				},
				{
					path: "assets/old_diagram.png",
					data: VALID_PNG_1X1,
					compress: false,
				},
			]);
			await uploadExamBundleZip(
				{ call: (op, inp) => h.call(op, inp), todayIso: "2026-06-01" },
				{ bytes: initialZip, mode: "merge" },
			);
			// BLOCKER-2: linkedPathId + subjectAliases beállítása a meglévő kurzuson
			await h.call("save-course", {
				id: courseBId,
				name: "Földrajz",
				color: "#3b82f6",
				examDate: "2026-07-10",
				linkedPathId: "lp-geo-keep",
				subjectAliases: ["Föci", "Geo"],
				todayIso: "2026-06-01",
			});
			const beforeReplace = await h.call("get-state", { todayIso: "2026-06-01" });
			const oldSrcRelPath = beforeReplace.state.courses.find((c) => c.id === courseBId)!.sources![0]!.relPath;
			assert.equal(fs.existsSync(path.join(dir, oldSrcRelPath)), true);
			assert.equal(fs.existsSync(path.join(dir, "assets", courseBId, "old_diagram.png")), true);

			// Replace mód courseB-re: törli tb_old-ot, old_notes.md-t ÉS old_diagram.png-t (W1),
			// DE megőrzi linkedPathId + subjectAliases mezőket (BLOCKER-2) és courseA 100% érintetlen!
			const replaceZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "b-rep",
							course: { id: courseBId, name: "Földrajz v2", examDate: "2026-07-12" },
						}),
						"utf8",
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(JSON.stringify([{ id: "tb_new", order: 0, title: "Új tétel" }]), "utf8"),
				},
				{
					path: "sources/new_notes.md",
					data: Buffer.from("# Új\nFriss jegyzet.\n", "utf8"),
				},
				{
					path: "assets/new_diagram.png",
					data: VALID_PNG_1X1,
					compress: false,
				},
			]);
			await uploadExamBundleZip(
				{ call: (op, inp) => h.call(op, inp), todayIso: "2026-06-02" },
				{ bytes: replaceZip, mode: "replace" },
			);
			const afterReplace = await h.call("get-state", { todayIso: "2026-06-02" });
			assert.equal(afterReplace.state.courses.length, 2);
			assert.equal(afterReplace.state.topics.filter((t) => t.courseId === courseAId).length, 1);
			assert.deepEqual(
				afterReplace.state.topics.filter((t) => t.courseId === courseBId).map((t) => t.id),
				["tb_new"],
			);
			const updatedB = afterReplace.state.courses.find((c) => c.id === courseBId)!;
			assert.equal(updatedB.linkedPathId, "lp-geo-keep", "BLOCKER-2: linkedPathId megmarad ExamBundle import után!");
			assert.deepEqual(updatedB.subjectAliases, ["Föci", "Geo"], "BLOCKER-2: subjectAliases megmarad ExamBundle import után!");
			assert.equal(fs.existsSync(path.join(dir, oldSrcRelPath)), false, "Régi forrásfájl törölve replace-nél!");
			assert.equal(
				fs.existsSync(path.join(dir, "assets", courseBId, "old_diagram.png")),
				false,
				"W1: régi ábrafájl törölve replace-nél!",
			);
			assert.equal(fs.existsSync(path.join(dir, "assets", courseBId, "new_diagram.png")), true);

			// W2: két eltérő kurzus azonos `sources/jegyzet.md` fájlja eltérő, ütközésmentes sourceId-t kap!
			const w2Zip1 = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "w2-1",
							course: { id: "course_w2_one", name: "Kurzus 1", examDate: "2026-07-15" },
						}),
						"utf8",
					),
				},
				{ path: "sources/jegyzet.md", data: Buffer.from("# Első kurzus jegyzet\n", "utf8") },
			]);
			const w2Zip2 = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "w2-2",
							course: { id: "course_w2_two", name: "Kurzus 2", examDate: "2026-07-16" },
						}),
						"utf8",
					),
				},
				{ path: "sources/jegyzet.md", data: Buffer.from("# Második kurzus jegyzet\n", "utf8") },
			]);
			await uploadExamBundleZip({ call: (op, inp) => h.call(op, inp), todayIso: "2026-06-02" }, { bytes: w2Zip1, mode: "merge" });
			await uploadExamBundleZip({ call: (op, inp) => h.call(op, inp), todayIso: "2026-06-02" }, { bytes: w2Zip2, mode: "merge" });
			const w2State = await h.call("get-state", { todayIso: "2026-06-02" });
			const srcId1 = w2State.state.courses.find((c) => c.id === "course_w2_one")!.sources![0]!.id;
			const srcId2 = w2State.state.courses.find((c) => c.id === "course_w2_two")!.sources![0]!.id;
			assert.notEqual(srcId1, srcId2, "W2: eltérő kurzusok azonos sources/jegyzet.md fájljai nem ütközhetnek sourceId-ban!");

			// >10 MiB batch guard + frontend dinamikus felezés (2×6 MiB PNG)
			const bigPng1 = Buffer.concat([VALID_PNG_1X1, Buffer.alloc(6 * 1024 * 1024, 0x41)]);
			const bigPng2 = Buffer.concat([VALID_PNG_1X1, Buffer.alloc(6 * 1024 * 1024, 0x42)]);
			const bigAssetsDir = path.join(dir, "assets", courseBId);
			fs.mkdirSync(bigAssetsDir, { recursive: true });
			fs.writeFileSync(path.join(bigAssetsDir, "big1.png"), bigPng1);
			fs.writeFileSync(path.join(bigAssetsDir, "big2.png"), bigPng2);

			await assert.rejects(
				() =>
					h.call<ReadCourseAssetsBatchResult>("read-course-assets-batch", {
						courseId: courseBId,
						assetRefs: [`${courseBId}/big1.png`, `${courseBId}/big2.png`],
					}),
				/10 MiB/,
			);

			const splitBatches: number[] = [];
			const splitRes = await handoffCourseAssetsToImageOcclusion(
				{
					call: (op, inp) => h.call(op, inp),
					fetchFn: async (_url, init) => {
						const parsed = JSON.parse(init?.body ?? "{}") as { input: { items: unknown[] } };
						splitBatches.push(parsed.input.items.length);
						return {
							ok: true,
							status: 200,
							json: async () => ({ result: { createdCount: parsed.input.items.length, skippedCount: 0 } }),
						};
					},
				},
				{
					courseId: courseBId,
					deckName: "Földrajz v2",
					assetRefs: [`${courseBId}/big1.png`, `${courseBId}/big2.png`],
				},
			);
			assert.equal(splitRes.status, "ok");
			assert.deepEqual(splitBatches, [1, 1], "10 MiB túllépésnél dinamikusan 1+1 batchre darabol!");

			// Symlink/junction elutasítás <dataDir>/sources/<courseAId> esetén
			const sourcesRoot = path.join(dir, "sources");
			fs.mkdirSync(sourcesRoot, { recursive: true });
			const junctionPath = path.join(sourcesRoot, courseAId);
			let junctionCreated = false;
			try {
				fs.symlinkSync(outsideDir, junctionPath, process.platform === "win32" ? "junction" : "dir");
				junctionCreated = true;
			} catch {
				// Ha a környezet nem enged symlink/junction létrehozást, kihagyjuk
			}
			if (junctionCreated) {
				await assert.rejects(
					() =>
						h.call("save-course-source", {
							courseId: courseAId,
							title: "Symlink támadás",
							kind: "md",
							text: "# Nem írható\n",
							todayIso: "2026-06-02",
						}),
					/symlink|elutasítva/i,
				);
				assert.equal(fs.readdirSync(outsideDir).length, 0, "0 fájl íródhatott a junction célmappájába!");
			}
		} finally {
			h.dispose();
		}
	});
});
