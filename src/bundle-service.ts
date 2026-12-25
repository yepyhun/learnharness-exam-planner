import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	BUNDLE_SCHEMA_VERSION,
	BundleUploadManager,
	MAX_BUNDLE_FILE_COUNT,
	MAX_BUNDLE_RAW_BYTES,
	MAX_CHUNK_RAW_BYTES,
	UPLOAD_TTL_MS,
	createZipBuffer,
	type BundleTopicEntry,
	type BundleUploadBeginInput,
	type BundleUploadBeginResult,
	type BundleUploadChunkInput,
	type BundleUploadChunkResult,
	type BundleUploadCommitResult,
	type ExtractedBundleFile,
	type ZipWriteEntry,
} from "./bundle-io.ts";
import {
	collectOverBudgetNotes,
	computeDefaultBufferDays,
	diffCalendarDays,
	isValidCalendarDate,
	localTodayIso,
} from "./planner.ts";
import { validateQuestionBankForSave, validateQuestionImageRef, validateQuestionItem } from "./question-bank.ts";
import { SourceStore, detectImageMimeFromBuffer, isPdfBuffer } from "./source-store.ts";
import {
	assertNotSymlinkDirectory,
	buildPrunedStateAfterRefChange,
	isForbiddenKey,
	isPlainObject,
	renameWithRetrySync,
	resolveConfidenceForScale,
	validateBufferDays,
	validateCourseName,
	validateCourseNotes,
	validateDailyTarget,
	validateHexColor,
	validateLearningDepth,
	validateLearningPace,
	validatePlannerStateForSave,
	validateSafePathSegment,
	validateStrictGrounding,
	validateSourceRelPath,
	validateTopicDeepeningExtras,
	validateTopicMandatoryMinimum,
	validateTopicNotes,
	validateTopicSourceAnchors,
	validateTopicStatus,
	validateTopicTitle,
} from "./store.ts";
import {
	COURSE_COLOR_PALETTE,
	DEFAULT_DAILY_TARGET,
	MAX_COURSES,
	MAX_QUESTIONS_PER_CONTAINER,
	MAX_SOURCE_RAW_BYTES,
	MAX_SOURCE_TITLE_LEN,
	MAX_SOURCES_PER_COURSE,
	MAX_STYLE_PROFILE_LEN,
	MAX_TOPICS,
	type BundleExportBeginResult,
	type BundleExportChunkResult,
	type BundleImportCommitResult,
	type Course,
	type CourseSourceRef,
	type ExamPlannerState,
	type ExamQuestionItem,
	type QuestionBankState,
	type SourceAnchor,
	type Topic,
	type TopicStatus,
	type ConfidenceLevel,
} from "./types.ts";

interface ManifestSourceHint {
	id?: string;
	title?: string;
	bundlePath?: string;
	relPath?: string;
}

interface ParsedBundleTopic {
	id: string;
	order?: number;
	fallbackOrder: number;
	title: string;
	notes?: string;
	mandatoryMinimum?: string;
	deepeningExtras?: string;
	status?: TopicStatus;
	confidence?: ConfidenceLevel;
	sourceAnchors?: SourceAnchor[];
}

interface ActiveExportSession {
	exportId: string;
	filePath: string;
	totalBytes: number;
	sha256: string;
	chunkCount: number;
	maxChunkBytes: number;
	filename: string;
	createdAt: number;
	updatedAt: number;
}

function sha256Hex(buf: Buffer | string): string {
	return createHash("sha256").update(buf).digest("hex");
}

function slugifyAscii(input: string, maxLen = 40): string {
	const folded = input
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^A-Za-z0-9._-]+/g, "_")
		.replace(/^[_.-]+|[_.-]+$/g, "")
		.slice(0, maxLen);
	return folded || "item";
}

function sanitizeAssetSubPath(rawSubPath: string, usedLower: Set<string>): string {
	const parts = rawSubPath.split("/").filter((p) => p.length > 0);
	const lastIdx = parts.length - 1;
	const cleanParts = parts.map((seg, idx) => {
		if (idx < lastIdx) {
			return slugifyAscii(seg, 48);
		}
		const dot = seg.lastIndexOf(".");
		const stem = dot > 0 ? seg.slice(0, dot) : seg;
		const ext = dot > 0 ? seg.slice(dot).toLowerCase() : "";
		const asciiStem = slugifyAscii(stem, 64);
		const candidate = `${asciiStem}${ext}`;
		if (candidate === seg) {
			return candidate;
		}
		const hash = sha256Hex(rawSubPath.toLowerCase()).slice(0, 8);
		return `${asciiStem}_${hash}${ext}`;
	});

	let rel = cleanParts.join("/");
	if (usedLower.has(rel.toLowerCase())) {
		const dot = rel.lastIndexOf(".");
		const stem = dot > 0 ? rel.slice(0, dot) : rel;
		const ext = dot > 0 ? rel.slice(dot) : "";
		const hash = sha256Hex(rawSubPath).slice(0, 8);
		rel = `${stem}_${hash}${ext}`;
	}
	usedLower.add(rel.toLowerCase());
	return rel;
}

function deriveStableSourceId(courseId: string, bundlePath: string, hintId?: string): string {
	if (hintId) {
		return validateSafePathSegment(hintId, "manifest.course.sources[].id");
	}
	const base = path.posix.basename(bundlePath);
	const dot = base.lastIndexOf(".");
	const stem = dot > 0 ? base.slice(0, dot) : base;
	const slug = slugifyAscii(stem, 32);
	const hash = sha256Hex(`${courseId.toLowerCase()}:${bundlePath.toLowerCase()}`).slice(0, 8);
	return validateSafePathSegment(`src_${slug}_${hash}`, "sourceId");
}

function deriveSourceTitle(bundlePath: string, hintTitle?: string): string {
	if (hintTitle && hintTitle.trim()) {
		return hintTitle.trim().slice(0, 200);
	}
	const base = path.posix.basename(bundlePath);
	const dot = base.lastIndexOf(".");
	const stem = (dot > 0 ? base.slice(0, dot) : base).trim();
	return (stem || base || "Forrás").slice(0, 200);
}

function validateOptionalStyleProfile(raw: unknown, label: string): string | undefined {
	if (raw === undefined || raw === null || raw === "") return undefined;
	if (typeof raw !== "string") {
		throw new Error(`A(z) ${label} szöveg kell legyen.`);
	}
	const trimmed = raw.trim();
	if (trimmed.length > MAX_STYLE_PROFILE_LEN) {
		throw new Error(`A(z) ${label} legfeljebb ${MAX_STYLE_PROFILE_LEN} karakter lehet.`);
	}
	return trimmed || undefined;
}

function extractTopicsArray(raw: unknown): unknown[] {
	if (raw === null || raw === undefined) return [];
	if (Array.isArray(raw)) return raw;
	if (isPlainObject(raw) && Array.isArray(raw.topics)) return raw.topics;
	throw new Error("A topics.json tömb vagy { topics: [...] } objektum kell legyen.");
}

function extractQuestionsSection(raw: unknown): { items: unknown[]; styleProfile?: string } {
	if (raw === null || raw === undefined) return { items: [] };
	if (Array.isArray(raw)) return { items: raw };
	if (isPlainObject(raw) && Array.isArray(raw.questions)) {
		const styleProfile = validateOptionalStyleProfile(raw.styleProfile, "questions.json styleProfile");
		return {
			items: raw.questions,
			...(styleProfile !== undefined ? { styleProfile } : {}),
		};
	}
	throw new Error("A questions.json tömb vagy { questions: [...], styleProfile? } objektum kell legyen.");
}

function parseManifestSourceHints(rawSources: unknown): ManifestSourceHint[] {
	if (rawSources === undefined || rawSources === null) return [];
	if (!Array.isArray(rawSources)) {
		throw new Error("A manifest.course.sources mező tömb kell legyen.");
	}
	const hints: ManifestSourceHint[] = [];
	for (const item of rawSources) {
		if (!isPlainObject(item)) {
			throw new Error("A manifest.course.sources elemei objektumok kell legyenek.");
		}
		hints.push({
			...(typeof item.id === "string" && item.id.trim() ? { id: item.id.trim() } : {}),
			...(typeof item.title === "string" && item.title.trim() ? { title: item.title.trim() } : {}),
			...(typeof item.bundlePath === "string" && item.bundlePath.trim()
				? { bundlePath: item.bundlePath.trim() }
				: {}),
			...(typeof item.relPath === "string" && item.relPath.trim() ? { relPath: item.relPath.trim() } : {}),
		});
	}
	return hints;
}

function matchSourceHint(bundlePath: string, hints: readonly ManifestSourceHint[]): ManifestSourceHint | undefined {
	const lower = bundlePath.toLowerCase();
	const baseLower = path.posix.basename(bundlePath).toLowerCase();
	for (const h of hints) {
		if (h.bundlePath && h.bundlePath.toLowerCase() === lower) return h;
		if (h.relPath && h.relPath.toLowerCase() === lower) return h;
		if (h.relPath && path.posix.basename(h.relPath).toLowerCase() === baseLower) return h;
	}
	return undefined;
}

export interface ApplyImportedBundleInput {
	commitResult: BundleUploadCommitResult;
	state: ExamPlannerState;
	qBankState: QuestionBankState;
	todayIso: string;
	collectValidTargetKeys: (nextState: ExamPlannerState) => Set<string>;
	deferReplaceCleanup?: boolean;
	deferDiskCommit?: boolean;
}

export interface ApplyImportedBundleOutput {
	nextState: ExamPlannerState;
	nextQBankState: QuestionBankState;
	qBankChanged: boolean;
	commitDiskWrites: () => void;
	rollbackDiskWrites: () => void;
	cleanupReplacedFiles: () => void;
	result: BundleImportCommitResult;
}

export interface BundleExportInput {
	course: Course;
	topics: readonly Topic[];
	questions: readonly ExamQuestionItem[];
	styleProfile?: string;
	includeSources?: boolean;
	includeAssets?: boolean;
}

export interface BundleServiceOptions {
	now?: () => number;
	ttlMs?: number;
}

/**
 * ExamBundle v1 chunkolt import + bounded chunkolt export szolgáltatás (`BundleUploadManager` + `SourceStore` fölött).
 */
export class ExamBundleService {
	readonly dataDirectory: string;
	readonly exportStagingDir: string;
	readonly uploadManager: BundleUploadManager;
	readonly sourceStore: SourceStore;
	private readonly now: () => number;
	private readonly ttlMs: number;
	private readonly activeExports = new Map<string, ActiveExportSession>();

	constructor(dataDirectory: string, sourceStore: SourceStore, options?: BundleServiceOptions) {
		this.dataDirectory = path.resolve(dataDirectory);
		this.exportStagingDir = path.join(this.dataDirectory, ".bundle-exports");
		this.now = options?.now ?? (() => Date.now());
		this.ttlMs = options?.ttlMs ?? UPLOAD_TTL_MS;
		this.sourceStore = sourceStore;
		this.uploadManager = new BundleUploadManager(this.dataDirectory, {
			now: this.now,
			ttlMs: this.ttlMs,
		});
	}

	beginImport(input: BundleUploadBeginInput): BundleUploadBeginResult {
		return this.uploadManager.begin(input);
	}

	appendImportChunk(input: BundleUploadChunkInput): BundleUploadChunkResult {
		return this.uploadManager.appendChunk(input);
	}

	abortImport(uploadId: string): { aborted: boolean } {
		return this.uploadManager.abort({ uploadId });
	}

	commitUpload(uploadId: string): BundleUploadCommitResult {
		return this.uploadManager.commit({ uploadId });
	}

	applyImportedBundle(opts: ApplyImportedBundleInput): ApplyImportedBundleOutput {
		const { commitResult, state, qBankState, todayIso } = opts;
		const { mode, extracted } = commitResult;

		// 1. manifest.json szigorú validációja
		if (!extracted.manifest || !isPlainObject(extracted.manifest)) {
			throw new Error("A vizsgacsomagból hiányzik az érvényes manifest.json.");
		}
		const manifest = extracted.manifest;
		if (manifest.schemaVersion !== BUNDLE_SCHEMA_VERSION) {
			throw new Error(`Nem támogatott ExamBundle schemaVersion: ${String(manifest.schemaVersion)} (elvárt: 1).`);
		}
		let bundleConfidenceScale: 5 | 10;
		if (manifest.confidenceScale === undefined || manifest.confidenceScale === 5) {
			bundleConfidenceScale = 5;
		} else if (manifest.confidenceScale === 10) {
			bundleConfidenceScale = 10;
		} else {
			throw new Error("Érvénytelen manifest.confidenceScale (elvárt: 5 vagy 10).");
		}
		if (
			typeof manifest.bundleId !== "string" ||
			!manifest.bundleId.trim() ||
			manifest.bundleId.trim().length > 128 ||
			isForbiddenKey(manifest.bundleId.trim())
		) {
			throw new Error("Hiányzó vagy érvénytelen manifest.bundleId.");
		}
		const bundleId = manifest.bundleId.trim();

		if (!isPlainObject(manifest.course)) {
			throw new Error("Hiányzó vagy érvénytelen manifest.course objektum.");
		}
		const rawCourse = manifest.course;
		const courseId = validateSafePathSegment(rawCourse.id, "manifest.course.id");
		const courseName = validateCourseName(rawCourse.name);
		if (!isValidCalendarDate(rawCourse.examDate)) {
			throw new Error("Érvénytelen manifest.course.examDate (valós YYYY-MM-DD szükséges).");
		}
		const examDate = rawCourse.examDate;

		const existingCourse = state.courses.find((c) => c.id === courseId) ?? null;
		const color =
			rawCourse.color !== undefined
				? validateHexColor(rawCourse.color)
				: (existingCourse?.color ?? COURSE_COLOR_PALETTE[0]!);
		const bufferDays =
			rawCourse.bufferDays !== undefined
				? validateBufferDays(rawCourse.bufferDays)
				: existingCourse
					? existingCourse.bufferDays
					: computeDefaultBufferDays(diffCalendarDays(todayIso, examDate));
		const dailyTarget =
			rawCourse.dailyTarget !== undefined
				? validateDailyTarget(rawCourse.dailyTarget)
				: existingCourse
					? existingCourse.dailyTarget
					: DEFAULT_DAILY_TARGET;
		const hasManifestCourseNotes = "courseNotes" in rawCourse && rawCourse.courseNotes !== undefined;
		const manifestCourseNotes = hasManifestCourseNotes ? validateCourseNotes(rawCourse.courseNotes) : undefined;
		const nextCourseNotes = hasManifestCourseNotes
			? manifestCourseNotes
			: mode === "merge"
				? existingCourse?.courseNotes
				: undefined;
		const hasManifestLearningDepth = "learningDepth" in rawCourse && rawCourse.learningDepth !== undefined;
		const manifestLearningDepth = hasManifestLearningDepth
			? validateLearningDepth(rawCourse.learningDepth)
			: undefined;
		const nextLearningDepth = hasManifestLearningDepth
			? manifestLearningDepth
			: mode === "merge"
				? existingCourse?.learningDepth
				: undefined;
		const hasManifestLearningPace = "learningPace" in rawCourse && rawCourse.learningPace !== undefined;
		const manifestLearningPace = hasManifestLearningPace
			? validateLearningPace(rawCourse.learningPace)
			: undefined;
		const nextLearningPace = hasManifestLearningPace
			? manifestLearningPace
			: mode === "merge"
				? existingCourse?.learningPace
				: undefined;
		const hasManifestStrictGrounding = "strictGrounding" in rawCourse && rawCourse.strictGrounding !== undefined;
		const manifestStrictGrounding = hasManifestStrictGrounding
			? validateStrictGrounding(rawCourse.strictGrounding)
			: undefined;
		const nextStrictGrounding = hasManifestStrictGrounding
			? manifestStrictGrounding
			: mode === "merge"
				? existingCourse?.strictGrounding
				: undefined;
		const sourceHints = parseManifestSourceHints(rawCourse.sources);

		const manifestStyleProfile =
			validateOptionalStyleProfile(rawCourse.styleProfile, "manifest.course.styleProfile") ??
			validateOptionalStyleProfile(manifest.styleProfile, "manifest.styleProfile");

		// 2. topics.json validációja
		const rawTopics = extractTopicsArray(extracted.topics);
		const parsedTopics: ParsedBundleTopic[] = [];
		const seenTopicIds = new Set<string>();
		const existingTopicById = new Map<string, Topic>(state.topics.map((t) => [t.id, t]));

		for (let idx = 0; idx < rawTopics.length; idx += 1) {
			const raw = rawTopics[idx];
			if (!isPlainObject(raw)) {
				throw new Error(`A topics.json[${idx}] eleme objektum kell legyen.`);
			}
			if (typeof raw.id !== "string" || !raw.id.trim() || raw.id.length > 128 || isForbiddenKey(raw.id.trim())) {
				throw new Error(`Érvénytelen tétel id a topics.json[${idx}] elemben.`);
			}
			const topicId = raw.id.trim();
			if (seenTopicIds.has(topicId)) {
				throw new Error(`Duplikált tétel azonosító a vizsgacsomagban: "${topicId}".`);
			}
			seenTopicIds.add(topicId);

			const existingOwner = existingTopicById.get(topicId);
			if (existingOwner && existingOwner.courseId !== courseId) {
				throw new Error(
					`Tétel-azonosító ütközés más tantárggyal: "${topicId}" (${existingOwner.courseId} != ${courseId}).`,
				);
			}

			const title = validateTopicTitle(raw.title);
			const order =
				raw.order === undefined
					? undefined
					: (() => {
							if (typeof raw.order !== "number" || !Number.isInteger(raw.order) || raw.order < 0) {
								throw new Error(`Érvénytelen tétel order a topics.json[${idx}] elemben.`);
							}
							return raw.order;
						})();
			const notes = raw.notes === undefined ? undefined : validateTopicNotes(raw.notes);
			const mandatoryMinimum =
				raw.mandatoryMinimum === undefined ? undefined : validateTopicMandatoryMinimum(raw.mandatoryMinimum);
			const deepeningExtras =
				raw.deepeningExtras === undefined ? undefined : validateTopicDeepeningExtras(raw.deepeningExtras);
			const status = raw.status === undefined ? undefined : validateTopicStatus(raw.status);
			const confidence =
				raw.confidence === undefined ? undefined : resolveConfidenceForScale(raw.confidence, bundleConfidenceScale);
			const sourceAnchors =
				raw.sourceAnchors === undefined ? undefined : validateTopicSourceAnchors(raw.sourceAnchors);

			parsedTopics.push({
				id: topicId,
				fallbackOrder: idx,
				title,
				...(order !== undefined ? { order } : {}),
				...(notes !== undefined ? { notes } : {}),
				...(mandatoryMinimum !== undefined ? { mandatoryMinimum } : {}),
				...(deepeningExtras !== undefined ? { deepeningExtras } : {}),
				...(status !== undefined ? { status } : {}),
				...(confidence !== undefined ? { confidence } : {}),
				...(sourceAnchors !== undefined ? { sourceAnchors } : {}),
			});
		}

		// 3. assets/* útvonal-normalizálása (írás előtt, hogy question.imageRef pontosan illeszkedjen)
		const assetWrites: Array<{ subRelPath: string; canonicalRef: string; data: Buffer }> = [];
		const assetAliasToCanonical = new Map<string, string>();
		const usedAssetLower = new Set<string>();

		for (const asset of extracted.assets) {
			let sub = asset.path.slice("assets/".length);
			if (sub.toLowerCase().startsWith(`${courseId.toLowerCase()}/`)) {
				sub = sub.slice(courseId.length + 1);
			}
			if (!sub) {
				throw new Error(`Érvénytelen asset útvonal a vizsgacsomagban: ${asset.path}`);
			}
			const cleanSub = sanitizeAssetSubPath(sub, usedAssetLower);
			const canonicalRef = validateQuestionImageRef(`${courseId}/${cleanSub}`);
			if (!canonicalRef) {
				throw new Error(`Érvénytelen asset imageRef: ${asset.path}`);
			}
			assetWrites.push({ subRelPath: cleanSub, canonicalRef, data: asset.data });

			// Minden életszerű hivatkozási forma -> kanonikus `<courseId>/<cleanSub>`
			assetAliasToCanonical.set(asset.path.toLowerCase(), canonicalRef);
			assetAliasToCanonical.set(sub.toLowerCase(), canonicalRef);
			assetAliasToCanonical.set(`${courseId}/${sub}`.toLowerCase(), canonicalRef);
			assetAliasToCanonical.set(cleanSub.toLowerCase(), canonicalRef);
			assetAliasToCanonical.set(canonicalRef.toLowerCase(), canonicalRef);
		}

		// 4. questions.json validációja (`validateQuestionItem` + `validateQuestionImageRef` + `MAX_STYLE_PROFILE_LEN`)
		const { items: rawQuestions, styleProfile: qStyleProfile } = extractQuestionsSection(extracted.questions);
		const effectiveStyleProfile = qStyleProfile ?? manifestStyleProfile;

		const nowIso = new Date().toISOString();
		const parsedQuestions: ExamQuestionItem[] = [];
		const seenQuestionIds = new Set<string>();

		for (let idx = 0; idx < rawQuestions.length; idx += 1) {
			const raw = rawQuestions[idx];
			if (!isPlainObject(raw)) {
				throw new Error(`A questions.json[${idx}] eleme objektum kell legyen.`);
			}
			if (raw.containerId !== undefined && raw.containerId !== courseId) {
				throw new Error(
					`A questions.json[${idx}] containerId eltér a csomag kurzusától ("${String(raw.containerId)}" != "${courseId}").`,
				);
			}

			let targetKey = raw.targetKey;
			if ((targetKey === undefined || targetKey === null) && typeof raw.topicId === "string" && raw.topicId.trim()) {
				targetKey = `topic:${raw.topicId.trim()}`;
			}

			let imageRef = raw.imageRef;
			if (typeof imageRef === "string" && imageRef.trim()) {
				const trimmedRef = imageRef.trim();
				const mapped = assetAliasToCanonical.get(trimmedRef.toLowerCase());
				if (mapped) {
					imageRef = mapped;
				} else {
					// Még ha nem a csomagban érkezett is, szigorúan validáljuk!
					imageRef = validateQuestionImageRef(trimmedRef);
				}
			}

			const validated = validateQuestionItem({
				id: raw.id,
				containerId: courseId,
				targetKey: targetKey ?? null,
				text: raw.text,
				questionType: raw.questionType ?? "egyéb",
				difficulty: raw.difficulty ?? "medium",
				sourceName: raw.sourceName ?? null,
				...(imageRef !== undefined ? { imageRef } : {}),
				createdAt: typeof raw.createdAt === "string" && raw.createdAt.trim() ? raw.createdAt : nowIso,
			});

			if (seenQuestionIds.has(validated.id)) {
				throw new Error(`Duplikált kérdés azonosító a vizsgacsomagban: "${validated.id}".`);
			}
			seenQuestionIds.add(validated.id);
			parsedQuestions.push(validated);
		}

		// 5. sources/* párosítása (.pdf + opcionális .index.md) és elő-validációja írás előtt
		const sourceByLower = new Map<string, ExtractedBundleFile>();
		for (const src of extracted.sources) {
			sourceByLower.set(src.path.toLowerCase(), src);
		}

		const companionIndexPaths = new Set<string>();
		const plannedSources: Array<
			| { kind: "md"; sourceId: string; title: string; text: string }
			| { kind: "pdf"; sourceId: string; title: string; pdfBuffer: Buffer; companionMarkdown?: string }
		> = [];
		const plannedSourceIds = new Set<string>();

		for (const src of extracted.sources) {
			const lowerPath = src.path.toLowerCase();
			if (lowerPath.endsWith(".pdf")) {
				if (!isPdfBuffer(src.data)) {
					throw new Error(`Érvénytelen PDF fájlfejléc a vizsgacsomagban: ${src.path}`);
				}
				const stemLower = lowerPath.slice(0, -4);
				const companionLower = `${stemLower}.index.md`;
				const companion = sourceByLower.get(companionLower);
				if (companion) {
					companionIndexPaths.add(companionLower);
				}
				const hint = matchSourceHint(src.path, sourceHints);
				const sourceId = deriveStableSourceId(courseId, src.path, hint?.id);
				if (plannedSourceIds.has(sourceId)) {
					throw new Error(`Duplikált forrás azonosító a vizsgacsomagban: "${sourceId}".`);
				}
				plannedSourceIds.add(sourceId);
				plannedSources.push({
					kind: "pdf",
					sourceId,
					title: deriveSourceTitle(src.path, hint?.title),
					pdfBuffer: src.data,
					...(companion ? { companionMarkdown: companion.data.toString("utf8") } : {}),
				});
			}
		}

		for (const src of extracted.sources) {
			const lowerPath = src.path.toLowerCase();
			if (!lowerPath.endsWith(".md") || companionIndexPaths.has(lowerPath)) continue;
			const hint = matchSourceHint(src.path, sourceHints);
			const sourceId = deriveStableSourceId(courseId, src.path, hint?.id);
			if (plannedSourceIds.has(sourceId)) {
				throw new Error(`Duplikált forrás azonosító a vizsgacsomagban: "${sourceId}".`);
			}
			plannedSourceIds.add(sourceId);
			plannedSources.push({
				kind: "md",
				sourceId,
				title: deriveSourceTitle(src.path, hint?.title),
				text: src.data.toString("utf8"),
			});
		}

		// Plafon-ellenőrzések írás ELŐTT
		if (!existingCourse && state.courses.length + 1 > MAX_COURSES) {
			throw new Error(`Az összevont tantárgyszám meghaladja a plafont (${MAX_COURSES}).`);
		}

		const existingSources = existingCourse?.sources ?? [];
		const mergedSourceIdSet = new Set<string>(
			mode === "merge" ? existingSources.map((s) => s.id) : [],
		);
		for (const p of plannedSources) mergedSourceIdSet.add(p.sourceId);
		if (mergedSourceIdSet.size > MAX_SOURCES_PER_COURSE) {
			throw new Error(`Egy tantárgyhoz legfeljebb ${MAX_SOURCES_PER_COURSE} forrás tárolható.`);
		}

		// Tétel plafon-ellenőrzés írás előtt
		const otherCourseTopics = state.topics.filter((t) => t.courseId !== courseId);
		const sameCourseTopicMap = new Map<string, Topic>();
		if (mode === "merge") {
			for (const t of state.topics) {
				if (t.courseId === courseId) sameCourseTopicMap.set(t.id, t);
			}
		}
		for (const pt of parsedTopics) {
			const prev = existingTopicById.get(pt.id);
			if (mode === "merge" && prev) {
				// Idempotent merge: preserves learner progress (status, confidence, deepeningDeferred, lastReviewedAt,
				// linkedSessionIds, linkedNodeIds, createdAt) and omitted optional content fields (order, notes,
				// mandatoryMinimum, deepeningExtras, sourceAnchors).
				const updated: Topic = {
					...prev,
					order: pt.order !== undefined ? pt.order : prev.order,
					title: pt.title,
					notes: pt.notes !== undefined ? pt.notes : prev.notes,
					...(pt.mandatoryMinimum !== undefined ? { mandatoryMinimum: pt.mandatoryMinimum } : {}),
					...(pt.deepeningExtras !== undefined ? { deepeningExtras: pt.deepeningExtras } : {}),
					...(pt.sourceAnchors !== undefined ? { sourceAnchors: pt.sourceAnchors } : {}),
					updatedAt: nowIso,
				};
				sameCourseTopicMap.set(pt.id, updated);
			} else {
				const created: Topic = {
					id: pt.id,
					courseId,
					order: pt.order ?? pt.fallbackOrder,
					title: pt.title,
					status: pt.status ?? "not_started",
					confidence: pt.confidence ?? 1,
					notes: pt.notes ?? "",
					lastReviewedAt: null,
					linkedSessionIds: [],
					linkedNodeIds: [],
					...(pt.mandatoryMinimum !== undefined ? { mandatoryMinimum: pt.mandatoryMinimum } : {}),
					...(pt.deepeningExtras !== undefined ? { deepeningExtras: pt.deepeningExtras } : {}),
					...(pt.sourceAnchors !== undefined ? { sourceAnchors: pt.sourceAnchors } : {}),
					createdAt: nowIso,
					updatedAt: nowIso,
				};
				sameCourseTopicMap.set(pt.id, created);
			}
		}

		const nextTopics = [...otherCourseTopics, ...sameCourseTopicMap.values()];
		if (nextTopics.length > MAX_TOPICS) {
			throw new Error(`Az összevont tételszám meghaladja a plafont (${nextTopics.length} > ${MAX_TOPICS}).`);
		}

		// Kérdésbank plafon- és kereszt-kurzus ID ütközés ellenőrzése írás ELŐTT
		const otherCourseQuestions = qBankState.questions.filter((q) => q.containerId !== courseId);
		const otherCourseQuestionIds = new Set(otherCourseQuestions.map((q) => q.id));
		for (const pq of parsedQuestions) {
			if (otherCourseQuestionIds.has(pq.id)) {
				throw new Error(`Kérdés-azonosító ütközés más tantárggyal: "${pq.id}".`);
			}
		}
		const sameCourseQMap = new Map<string, ExamQuestionItem>();
		if (mode === "merge") {
			for (const q of qBankState.questions) {
				if (q.containerId === courseId) sameCourseQMap.set(q.id, q);
			}
		}
		for (const pq of parsedQuestions) {
			sameCourseQMap.set(pq.id, pq);
		}
		if (sameCourseQMap.size > MAX_QUESTIONS_PER_CONTAINER) {
			throw new Error(
				`Egy tantárgyhoz legfeljebb ${MAX_QUESTIONS_PER_CONTAINER} vizsgakérdés tárolható (${sameCourseQMap.size}).`,
			);
		}

		// Elő-validáció minden fájlrendszeri írás ELŐTT (források, ábrák, teljes question-bank és planner state)
		for (const plan of plannedSources) {
			const trimmedTitle = plan.title.trim();
			if (trimmedTitle.length < 1 || trimmedTitle.length > MAX_SOURCE_TITLE_LEN) {
				throw new Error(`A forrás címe 1 és ${MAX_SOURCE_TITLE_LEN} karakter között legyen.`);
			}
			if (plan.kind === "md") {
				const rawBytes = Buffer.byteLength(plan.text, "utf8");
				if (rawBytes < 1 || rawBytes > MAX_SOURCE_RAW_BYTES) {
					throw new Error(`A Markdown forrás mérete 1 bájt és ${MAX_SOURCE_RAW_BYTES} bájt között lehet.`);
				}
				validateSourceRelPath(`sources/${courseId}/${plan.sourceId}.md`, courseId, "relPath");
				validateSourceRelPath(`sources/${courseId}/${plan.sourceId}.index.json`, courseId, "indexRelPath");
			} else {
				if (
					!Buffer.isBuffer(plan.pdfBuffer) ||
					plan.pdfBuffer.length < 1 ||
					plan.pdfBuffer.length > MAX_SOURCE_RAW_BYTES
				) {
					throw new Error(`A PDF fájl mérete 1 bájt és ${MAX_SOURCE_RAW_BYTES} bájt között lehet.`);
				}
				if (!isPdfBuffer(plan.pdfBuffer)) {
					throw new Error("Érvénytelen PDF fájlfejléc (hiányzó %PDF- azonosító).");
				}
				validateSourceRelPath(`sources/${courseId}/${plan.sourceId}.pdf`, courseId, "relPath");
				validateSourceRelPath(`sources/${courseId}/${plan.sourceId}.index.json`, courseId, "indexRelPath");
				if (plan.companionMarkdown !== undefined && plan.companionMarkdown.trim().length > 0) {
					const mdBytes = Buffer.byteLength(plan.companionMarkdown, "utf8");
					if (mdBytes > MAX_SOURCE_RAW_BYTES) {
						throw new Error(`A kinyert PDF szöveg meghaladja a méretkorlátot (${MAX_SOURCE_RAW_BYTES} bájt).`);
					}
					validateSourceRelPath(`sources/${courseId}/${plan.sourceId}.index.md`, courseId, "indexRelPath");
				}
			}
		}
		for (const aw of assetWrites) {
			if (!Buffer.isBuffer(aw.data) || aw.data.length < 1 || aw.data.length > MAX_SOURCE_RAW_BYTES) {
				throw new Error(`Az ábra mérete 1 bájt és ${MAX_SOURCE_RAW_BYTES} bájt között lehet.`);
			}
			if (!detectImageMimeFromBuffer(aw.data)) {
				throw new Error(`Érvénytelen kép magic-byte fejléc: ${aw.subRelPath}`);
			}
		}

		const nextProfiles = { ...qBankState.styleProfileByContainer };
		if (effectiveStyleProfile !== undefined) {
			nextProfiles[courseId] = effectiveStyleProfile;
		} else if (mode === "replace") {
			delete nextProfiles[courseId];
		}

		const nextQuestionsList = [...otherCourseQuestions, ...sameCourseQMap.values()];
		const qBankChanged =
			parsedQuestions.length > 0 ||
			effectiveStyleProfile !== undefined ||
			(mode === "replace" &&
				(qBankState.questions.some((q) => q.containerId === courseId) ||
					courseId in qBankState.styleProfileByContainer));

		const nextQBankState: QuestionBankState = qBankChanged
			? {
					version: 1,
					revision: qBankState.revision + 1,
					questions: nextQuestionsList,
					styleProfileByContainer: nextProfiles,
				}
			: qBankState;

		if (qBankChanged) {
			validateQuestionBankForSave(nextQBankState);
		}

		const buildNextPlannerState = (courseSources: CourseSourceRef[]): ExamPlannerState => {
			const nextCourse: Course = {
				id: courseId,
				name: courseName,
				color,
				examDate,
				bufferDays,
				dailyTarget,
				...(nextCourseNotes !== undefined ? { courseNotes: nextCourseNotes } : {}),
				...(nextLearningDepth !== undefined ? { learningDepth: nextLearningDepth } : {}),
				...(nextLearningPace !== undefined ? { learningPace: nextLearningPace } : {}),
				...(nextStrictGrounding !== undefined ? { strictGrounding: nextStrictGrounding } : {}),
				...(courseSources.length > 0 ? { sources: courseSources } : {}),
				...(existingCourse?.linkedPathId !== undefined ? { linkedPathId: existingCourse.linkedPathId } : {}),
				...(existingCourse?.subjectAliases && existingCourse.subjectAliases.length > 0
					? { subjectAliases: existingCourse.subjectAliases }
					: {}),
				createdAt: existingCourse?.createdAt ?? nowIso,
				updatedAt: nowIso,
			};
			const nextCourses = existingCourse
				? state.courses.map((c) => (c.id === courseId ? nextCourse : c))
				: [...state.courses, nextCourse];
			return buildPrunedStateAfterRefChange(
				state,
				{ courses: nextCourses, topics: nextTopics },
				{
					collectValidTargetKeys: mode === "replace" ? opts.collectValidTargetKeys : undefined,
					pruneOverlay: mode === "replace",
				},
			);
		};

		validatePlannerStateForSave(buildNextPlannerState(existingSources));

		// 6. Tranzakcionális fájlrendszeri staging (források + ábrák); az élő fájlok csak commitDiskWrites() hívásnál cserélődnek!
		const importedSourceRefs: CourseSourceRef[] = [];
		const unindexedPdfSourceIds: string[] = [];
		const assetRefs: string[] = [];
		const writeBatch = this.sourceStore.beginWriteBatch();

		let nextCourseSources: CourseSourceRef[];
		const replacedAssetRefsToDelete: string[] = [];
		const replacedSourcesToDelete: CourseSourceRef[] = [];
		let nextState: ExamPlannerState;

		try {
			for (const plan of plannedSources) {
				if (plan.kind === "md") {
					const ref = writeBatch.stageMarkdownSource(courseId, {
						sourceId: plan.sourceId,
						title: plan.title,
						text: plan.text,
						addedAt: nowIso,
					});
					importedSourceRefs.push(ref);
				} else {
					const ref = writeBatch.stagePdfSource(courseId, {
						sourceId: plan.sourceId,
						title: plan.title,
						pdfBuffer: plan.pdfBuffer,
						...(plan.companionMarkdown !== undefined ? { markdown: plan.companionMarkdown } : {}),
						addedAt: nowIso,
					});
					importedSourceRefs.push(ref);
					if (!ref.indexed) {
						unindexedPdfSourceIds.push(ref.id);
					}
				}
			}

			for (const aw of assetWrites) {
				const savedRef = writeBatch.stageCourseAsset(courseId, aw.subRelPath, aw.data);
				assetRefs.push(savedRef);
			}

			if (mode === "replace") {
				const keptAssetsLower = new Set(assetRefs.map((r) => r.toLowerCase()));
				for (const existingRef of this.sourceStore.listCourseAssetRefs(courseId)) {
					if (!keptAssetsLower.has(existingRef.toLowerCase())) {
						replacedAssetRefsToDelete.push(existingRef);
					}
				}
			}

			// Forrás-lista összevonása vagy cseréje
			if (mode === "merge") {
				const byId = new Map<string, CourseSourceRef>();
				for (const s of existingSources) byId.set(s.id, s);
				for (const s of importedSourceRefs) byId.set(s.id, s);
				nextCourseSources = [...byId.values()];
			} else {
				nextCourseSources = importedSourceRefs;
				const keptIds = new Set(nextCourseSources.map((s) => s.id));
				for (const oldSrc of existingSources) {
					if (!keptIds.has(oldSrc.id)) {
						replacedSourcesToDelete.push(oldSrc);
					}
				}
			}

			// Árva proposalok, mock sessionök és (replace módban) roadmapOverlay tisztítása + végleges validáció
			nextState = buildNextPlannerState(nextCourseSources);
			validatePlannerStateForSave(nextState);

			if (opts.deferDiskCommit !== true) {
				writeBatch.commit();
			}
		} catch (err) {
			writeBatch.rollback();
			throw err;
		}

		const commitDiskWrites = (): void => {
			writeBatch.commit();
		};
		const rollbackDiskWrites = (): void => {
			writeBatch.rollback();
		};

		let cleanedUp = false;
		const cleanupReplacedFiles = (): void => {
			if (cleanedUp) return;
			cleanedUp = true;
			for (const assetRef of replacedAssetRefsToDelete) {
				this.sourceStore.deleteCourseAssetFile(courseId, assetRef);
			}
			for (const oldSrc of replacedSourcesToDelete) {
				this.sourceStore.deleteSourceFiles(courseId, oldSrc);
			}
		};
		if (opts.deferReplaceCleanup !== true && opts.deferDiskCommit !== true) {
			cleanupReplacedFiles();
		}

		const budgetReport = collectOverBudgetNotes(
			hasManifestCourseNotes ? [{ id: courseId, name: courseName, courseNotes: manifestCourseNotes }] : [],
			parsedTopics
				.filter(
					(pt) =>
						pt.notes !== undefined ||
						pt.mandatoryMinimum !== undefined ||
						pt.deepeningExtras !== undefined,
				)
				.map((pt) => {
					const merged = sameCourseTopicMap.get(pt.id);
					return {
						id: pt.id,
						title: pt.title,
						notes: pt.notes ?? merged?.notes ?? "",
						mandatoryMinimum: pt.mandatoryMinimum ?? merged?.mandatoryMinimum,
						deepeningExtras: pt.deepeningExtras ?? merged?.deepeningExtras,
					};
				}),
			{ learningDepth: nextLearningDepth ?? "core" },
		);

		return {
			nextState,
			nextQBankState,
			qBankChanged,
			commitDiskWrites,
			rollbackDiskWrites,
			cleanupReplacedFiles,
			result: {
				courseId,
				bundleId,
				topicsUpserted: parsedTopics.length,
				questionsUpserted: parsedQuestions.length,
				sourcesImported: importedSourceRefs.length,
				assetsImported: assetRefs.length,
				assetRefs,
				unindexedPdfSourceIds,
				overBudgetTopics: budgetReport.overBudgetTopics,
				courseNotesOverBudget: budgetReport.overBudgetCourses.length > 0,
			},
		};
	}

	private ensureSafeExportDir(): void {
		assertNotSymlinkDirectory(this.dataDirectory);
		fs.mkdirSync(this.dataDirectory, { recursive: true });
		assertNotSymlinkDirectory(this.dataDirectory);
		assertNotSymlinkDirectory(this.exportStagingDir);
		fs.mkdirSync(this.exportStagingDir, { recursive: true });
		assertNotSymlinkDirectory(this.exportStagingDir);
	}

	private tryUnlinkExport(filePath: string): void {
		try {
			fs.unlinkSync(filePath);
		} catch {
			// best-effort cleanup
		}
	}

	cleanupExpiredExports(): void {
		const nowMs = this.now();
		for (const [id, sess] of this.activeExports.entries()) {
			if (nowMs - sess.updatedAt >= this.ttlMs) {
				this.activeExports.delete(id);
				this.tryUnlinkExport(sess.filePath);
			}
		}

		try {
			const stat = fs.lstatSync(this.exportStagingDir, { throwIfNoEntry: false });
			if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return;
			const activeFiles = new Set([...this.activeExports.values()].map((s) => path.basename(s.filePath)));
			for (const name of fs.readdirSync(this.exportStagingDir)) {
				if (activeFiles.has(name) || !name.endsWith(".zip")) continue;
				const full = path.join(this.exportStagingDir, name);
				try {
					const st = fs.lstatSync(full);
					if (st.isSymbolicLink() || nowMs - st.mtimeMs >= this.ttlMs) {
						this.tryUnlinkExport(full);
					}
				} catch {
					// ignore transient races
				}
			}
		} catch {
			// ignore if staging doesn't exist
		}
	}

	beginExport(opts: BundleExportInput): BundleExportBeginResult {
		this.cleanupExpiredExports();
		// Bounded staging: max 1 aktív export fájl lemezen (régi elhagyott export takarítása új indításakor)
		for (const [oldId, oldSess] of this.activeExports.entries()) {
			this.activeExports.delete(oldId);
			this.tryUnlinkExport(oldSess.filePath);
		}

		const { course, topics, questions, styleProfile } = opts;
		const includeSources = opts.includeSources !== false;
		const includeAssets = opts.includeAssets !== false;
		const safeCourseId = validateSafePathSegment(course.id, "courseId");

		const entries: ZipWriteEntry[] = [];
		const manifestSources: Array<{ id: string; title: string; kind: "md" | "pdf"; bundlePath: string }> = [];

		if (includeSources && course.sources && course.sources.length > 0) {
			for (const src of course.sources) {
				const raw = this.sourceStore.readRawSource(safeCourseId, src);
				if (src.kind === "md") {
					if (!raw) continue;
					const bundlePath = `sources/${src.id}.md`;
					entries.push({ path: bundlePath, data: raw.buffer });
					manifestSources.push({ id: src.id, title: src.title, kind: "md", bundlePath });
				} else {
					if (raw) {
						const bundlePath = `sources/${src.id}.pdf`;
						entries.push({ path: bundlePath, data: raw.buffer, compress: false });
						manifestSources.push({ id: src.id, title: src.title, kind: "pdf", bundlePath });
						if (src.indexed) {
							const idxMd = this.sourceStore.readSourceIndexMarkdown(safeCourseId, src);
							if (idxMd !== null) {
								entries.push({ path: `sources/${src.id}.index.md`, data: Buffer.from(idxMd, "utf8") });
							}
						}
					} else if (src.indexed) {
						// Ha csak az indexelt Markdown szöveg létezik (pl. >15 MiB PDF), .md-ként exportáljuk
						const idxMd = this.sourceStore.readSourceIndexMarkdown(safeCourseId, src);
						if (idxMd !== null) {
							const bundlePath = `sources/${src.id}.md`;
							entries.push({ path: bundlePath, data: Buffer.from(idxMd, "utf8") });
							manifestSources.push({ id: src.id, title: src.title, kind: "md", bundlePath });
						}
					}
				}
			}
		}

		if (includeAssets) {
			const assetRefs = this.sourceStore.listCourseAssetRefs(safeCourseId);
			for (const ref of assetRefs) {
				const loaded = this.sourceStore.readCourseAssetBuffer(safeCourseId, ref);
				if (!loaded) continue;
				const sub = ref.startsWith(`${safeCourseId}/`) ? ref.slice(safeCourseId.length + 1) : ref;
				entries.push({ path: `assets/${sub}`, data: loaded.buffer, compress: false });
			}
		}

		const bundleId = `bundle_${randomUUID()}`;
		const manifestObj = {
			schemaVersion: BUNDLE_SCHEMA_VERSION,
			confidenceScale: 10 as const,
			bundleId,
			exportedAt: new Date().toISOString(),
			course: {
				id: course.id,
				name: course.name,
				color: course.color,
				examDate: course.examDate,
				bufferDays: course.bufferDays,
				dailyTarget: course.dailyTarget,
				...(course.courseNotes ? { courseNotes: course.courseNotes } : {}),
				...(course.learningDepth ? { learningDepth: course.learningDepth } : {}),
				...(course.learningPace ? { learningPace: course.learningPace } : {}),
				...(course.strictGrounding ? { strictGrounding: true } : {}),
				...(styleProfile ? { styleProfile } : {}),
				...(manifestSources.length > 0 ? { sources: manifestSources } : {}),
			},
		};

		// Shareable Course Bundle topics: emit optional mandatoryMinimum/deepeningExtras only when non-empty
		// (trimmed); never export learner progress such as deepeningDeferred.
		const exportedTopics: BundleTopicEntry[] = [...topics]
			.sort((a, b) => a.order - b.order)
			.map((t) => {
				const mandatoryMinimum = typeof t.mandatoryMinimum === "string" ? t.mandatoryMinimum.trim() : "";
				const deepeningExtras = typeof t.deepeningExtras === "string" ? t.deepeningExtras.trim() : "";
				return {
					id: t.id,
					courseId: t.courseId,
					order: t.order,
					title: t.title,
					notes: t.notes,
					...(mandatoryMinimum ? { mandatoryMinimum } : {}),
					...(deepeningExtras ? { deepeningExtras } : {}),
					...(t.sourceAnchors && t.sourceAnchors.length > 0 ? { sourceAnchors: t.sourceAnchors } : {}),
				};
			});

		const exportedQuestions = {
			...(styleProfile ? { styleProfile } : {}),
			questions: questions.map((q) => ({
				id: q.id,
				containerId: q.containerId,
				targetKey: q.targetKey,
				text: q.text,
				questionType: q.questionType,
				difficulty: q.difficulty,
				sourceName: q.sourceName,
				...(q.imageRef ? { imageRef: q.imageRef } : {}),
				createdAt: q.createdAt,
			})),
		};

		const allEntries: ZipWriteEntry[] = [
			{ path: "manifest.json", data: Buffer.from(JSON.stringify(manifestObj, null, "\t") + "\n", "utf8") },
			{ path: "topics.json", data: Buffer.from(JSON.stringify(exportedTopics, null, "\t") + "\n", "utf8") },
			{ path: "questions.json", data: Buffer.from(JSON.stringify(exportedQuestions, null, "\t") + "\n", "utf8") },
			...entries,
		];

		if (allEntries.length > MAX_BUNDLE_FILE_COUNT) {
			throw new Error(`A vizsgacsomag fájlszáma meghaladja a limitet (${allEntries.length} > ${MAX_BUNDLE_FILE_COUNT}).`);
		}

		const zipBuffer = createZipBuffer(allEntries);
		if (zipBuffer.length > MAX_BUNDLE_RAW_BYTES) {
			throw new Error(
				`Az exportált vizsgacsomag meghaladja a ${Math.floor(MAX_BUNDLE_RAW_BYTES / (1024 * 1024))} MiB méretkorlátot.`,
			);
		}

		this.ensureSafeExportDir();
		const exportId = `exp_${randomBytes(16).toString("hex")}`;
		const filePath = path.join(this.exportStagingDir, `${exportId}.zip`);
		const tmpPath = path.join(this.exportStagingDir, `.${exportId}.tmp`);

		let fd: number | null = null;
		let renamed = false;
		try {
			fd = fs.openSync(tmpPath, "wx", 0o600);
			fs.writeFileSync(fd, zipBuffer);
			fs.fsyncSync(fd);
			fs.closeSync(fd);
			fd = null;
			renameWithRetrySync(tmpPath, filePath);
			renamed = true;
		} finally {
			if (fd !== null) {
				try {
					fs.closeSync(fd);
				} catch {
					// ignore
				}
			}
			if (!renamed) {
				this.tryUnlinkExport(tmpPath);
			}
		}

		const sha256 = sha256Hex(zipBuffer);
		const totalBytes = zipBuffer.length;
		const maxChunkBytes = MAX_CHUNK_RAW_BYTES;
		const chunkCount = Math.max(1, Math.ceil(totalBytes / maxChunkBytes));
		const filename = `${slugifyAscii(course.name, 48)}-bundle-${localTodayIso()}.zip`;
		const ts = this.now();

		this.activeExports.set(exportId, {
			exportId,
			filePath,
			totalBytes,
			sha256,
			chunkCount,
			maxChunkBytes,
			filename,
			createdAt: ts,
			updatedAt: ts,
		});

		return {
			exportId,
			totalBytes,
			sha256,
			chunkCount,
			maxChunkBytes,
			filename,
		};
	}

	readExportChunk(opts: { exportId: string; seq: number }): BundleExportChunkResult {
		this.cleanupExpiredExports();

		const session = this.activeExports.get(opts.exportId);
		if (!session) {
			throw new Error(`Ismeretlen vagy lejárt export munkamenet: ${opts.exportId}`);
		}
		if (!Number.isInteger(opts.seq) || opts.seq < 0 || opts.seq >= session.chunkCount) {
			throw new Error(`Érvénytelen export chunk sorszám: ${String(opts.seq)} (0..${session.chunkCount - 1}).`);
		}

		const stat = fs.lstatSync(session.filePath);
		if (stat.isSymbolicLink() || !stat.isFile()) {
			throw new Error("Symlink vagy nem-fájl export staging elutasítva.");
		}
		if (stat.size !== session.totalBytes) {
			throw new Error(`Export staging méreteltérés: disk=${stat.size}, expected=${session.totalBytes}`);
		}

		const offset = opts.seq * session.maxChunkBytes;
		const length = Math.min(session.maxChunkBytes, session.totalBytes - offset);
		const slice = Buffer.alloc(length);

		let fd: number | null = null;
		try {
			fd = fs.openSync(session.filePath, "r");
			let readTotal = 0;
			while (readTotal < length) {
				const n = fs.readSync(fd, slice, readTotal, length - readTotal, offset + readTotal);
				if (n <= 0) break;
				readTotal += n;
			}
			if (readTotal !== length) {
				throw new Error(`Export chunk olvasási hiba (${readTotal} != ${length}).`);
			}
		} finally {
			if (fd !== null) {
				try {
					fs.closeSync(fd);
				} catch {
					// ignore
				}
			}
		}

		session.updatedAt = this.now();
		const done = opts.seq === session.chunkCount - 1;
		if (done) {
			this.activeExports.delete(session.exportId);
			this.tryUnlinkExport(session.filePath);
		}

		return {
			exportId: session.exportId,
			seq: opts.seq,
			base64: slice.toString("base64"),
			byteLength: slice.length,
			done,
		};
	}

	dispose(): void {
		this.uploadManager.dispose();
		for (const sess of this.activeExports.values()) {
			this.tryUnlinkExport(sess.filePath);
		}
		this.activeExports.clear();
		this.cleanupExpiredExports();
	}
}
