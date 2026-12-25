import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { migrateConfidenceV1ToV2 } from "./confidence.ts";
import {
	computeDefaultBufferDays,
	diffCalendarDays,
	isValidCalendarDate,
	parseBulkTopicLines,
	resolveDefaultBufferDaysForExamDate,
} from "./planner.ts";
import {
	BACKUP_FORMAT,
	COLD_CHECK_DEFAULT_MAX_ITEMS,
	COLD_CHECK_DEFAULT_TARGET_MINUTES,
	COLD_CHECK_OUTCOMES,
	CONFIDENCE_LEVELS,
	DEFAULT_AI_SETTINGS,
	DEFAULT_DAILY_COLD_CHECK_CAP,
	DEFAULT_DAILY_TARGET,
	DEFAULT_PRACTICE_SETTINGS,
	DEFAULT_TARGET_RETENTION,
	EXAM_PLANNER_STATE_VERSION,
	LEGACY_CONFIDENCE_LEVELS,
	MAX_BACKUP_BYTES,
	MAX_BUFFER_DAYS,
	MAX_CLOSED_PROPOSALS,
	MAX_COLD_CHECK_SESSIONS,
	MAX_COURSE_MOCK_SESSIONS,
	MAX_COURSE_NAME_LEN,
	MAX_COURSE_NOTES_LEN,
	MAX_COURSES,
	MAX_DAILY_COLD_CHECK_CAP,
	MAX_DAILY_MOMENTUM_BUDGET_MINUTES,
	MAX_DAILY_PRACTICE_CAP,
	MAX_DAILY_TARGET,
	MAX_EFFORT_WEIGHT,
	MAX_EXTERNAL_LINK_KEYS,
	MAX_EXTERNAL_SESSION_LINKS_PER_KEY,
	MAX_FLASHCARD_CANDIDATE_BACK_LEN,
	MAX_FLASHCARD_CANDIDATE_FRONT_LEN,
	MAX_MOMENTUM_AWAY_INTERVALS,
	MAX_MOMENTUM_DAILY_HISTORY,
	MAX_MOMENTUM_MICRO_GLANCES,
	MAX_MOMENTUM_OPENS_PER_DAY,
	MAX_MOMENTUM_PAUSES,
	MAX_MOMENTUM_SEEN_BOOT_IDS,
	MAX_PATH_CONFIGS,
	MAX_PENDING_PROPOSALS,
	MAX_PROPOSAL_CLAMPED_REASON_LEN,
	MAX_PROPOSAL_FLASHCARD_CANDIDATES,
	MAX_PROPOSAL_NOTE_APPEND_LEN,
	MAX_PROPOSAL_PRACTICE_FOCUS_LEN,
	MAX_PROPOSAL_REASON_LEN,
	MAX_ROADMAP_OVERLAY_TEXT_LEN,
	MAX_ROADMAP_OVERLAY_WEIGHTS,
	MAX_SOURCE_ANCHOR_HEADING_LEN,
	MAX_SOURCE_ANCHOR_NOTE_LEN,
	MAX_SOURCE_ANCHORS_PER_TOPIC,
	MAX_SOURCE_REL_PATH_LEN,
	MAX_SOURCE_TITLE_LEN,
	MAX_SOURCES_PER_COURSE,
	MAX_SUBJECT_ALIAS_LEN,
	MAX_SUBJECT_ALIASES,
	MAX_SYLLABUS_IMPORT_TOPICS,
	MAX_TARGET_RETENTION,
	MAX_TOPIC_DEEPENING_EXTRAS_LEN,
	MAX_TOPIC_MANDATORY_MINIMUM_LEN,
	MAX_TOPIC_NOTES_LEN,
	MAX_TOPIC_TITLE_LEN,
	MAX_TOPICS,
	MAX_TRIGGER_KEY_LEN,
	MIN_DAILY_COLD_CHECK_CAP,
	MIN_DAILY_MOMENTUM_BUDGET_MINUTES,
	MIN_DAILY_PRACTICE_CAP,
	MIN_EFFORT_WEIGHT,
	MIN_TARGET_RETENTION,
	PROPOSAL_STATUSES,
	TOPIC_STATUSES,
	type ColdCheckOutcome,
	type ColdCheckSessionLink,
	type ConfidenceLevel,
	type Course,
	type CourseLearningDepth,
	type CourseLearningPace,
	type CourseMockMistakeWindow,
	type CourseMockMode,
	type CourseMockQuestionCount,
	type CourseMockSessionLink,
	type CourseSourceKind,
	type CourseSourceRef,
	type ExamPlannerAiSettings,
	type ExamPlannerBackupPayload,
	type ExamPlannerModelRef,
	type ExamPlannerState,
	type FlashcardCandidate,
	type LegacyConfidenceLevel,
	type MomentumAwayInterval,
	type MomentumDailyRollup,
	type MomentumPauseInterval,
	type MomentumPersistedState,
	type MomentumTierId,
	type PathOverlayConfig,
	type PracticeFsrsSettings,
	type ProposalStatus,
	type RecoveryWarning,
	type RoadmapOverlayState,
	type SourceAnchor,
	type Topic,
	type TopicProgressProposal,
	type TopicStatus,
} from "./types.ts";

const STATE_FILENAME = "exam-planner.json";
const BACKUP_FILENAME = "exam-planner.json.bak";
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_SOURCE_REL_CHAR_RE = /^[A-Za-z0-9._/-]+$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const WINDOWS_RESERVED_BASENAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function isForbiddenKey(key: string): boolean {
	return FORBIDDEN_KEYS.has(key);
}
const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const MAX_JSON_DEPTH = 32;

function sleepSync(delayMs: number): void {
	if (delayMs <= 0) return;
	try {
		const sab = new SharedArrayBuffer(4);
		Atomics.wait(new Int32Array(sab), 0, 0, delayMs);
	} catch {
		const deadline = Date.now() + delayMs;
		while (Date.now() < deadline) {
			// rövid szinkron várakozás fallback
		}
	}
}

export interface RenameRetryOptions {
	maxRetries?: number;
	baseDelayMs?: number;
	renameFn?: (from: string, to: string) => void;
}

/** Windows EPERM/EBUSY/EACCES átmeneti zárolások kezelése rövid exponenciális backoff-fal. */
export function renameWithRetrySync(fromPath: string, toPath: string, options: RenameRetryOptions = {}): void {
	const maxRetries = options.maxRetries ?? 5;
	const baseDelayMs = options.baseDelayMs ?? 15;
	const renameFn = options.renameFn ?? fs.renameSync;

	for (let attempt = 0; ; attempt += 1) {
		try {
			renameFn(fromPath, toPath);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | null)?.code;
			if (code && RETRYABLE_RENAME_CODES.has(code) && attempt < maxRetries) {
				sleepSync(baseDelayMs * Math.pow(2, attempt));
				continue;
			}
			throw error;
		}
	}
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

export function assertNoForbiddenKeys(value: unknown, depth = 0): void {
	if (depth > MAX_JSON_DEPTH) {
		throw new Error("Túl mélyen beágyazott JSON adatstruktúra.");
	}
	if (Array.isArray(value)) {
		for (const item of value) assertNoForbiddenKeys(item, depth + 1);
		return;
	}
	if (typeof value === "object" && value !== null) {
		for (const key of Object.getOwnPropertyNames(value)) {
			if (FORBIDDEN_KEYS.has(key)) {
				throw new Error(`Tiltott JSON kulcs észlelve: "${key}".`);
			}
			assertNoForbiddenKeys((value as Record<string, unknown>)[key], depth + 1);
		}
	}
}

export function validateHexColor(color: unknown): string {
	if (typeof color !== "string" || !HEX_COLOR_RE.test(color)) {
		throw new Error("Érvénytelen hex színkód (elvárt formátum: #rrggbb).");
	}
	return color.toLowerCase();
}

export function validateCourseName(name: unknown): string {
	if (typeof name !== "string") throw new Error("A tantárgy neve szöveg kell legyen.");
	const trimmed = name.trim();
	if (trimmed.length < 1 || trimmed.length > MAX_COURSE_NAME_LEN) {
		throw new Error(`A tantárgy neve 1 és ${MAX_COURSE_NAME_LEN} karakter között legyen.`);
	}
	return trimmed;
}

export function validateBufferDays(value: unknown): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_BUFFER_DAYS) {
		throw new Error(`Az ismétlési puffer napok száma 0 és ${MAX_BUFFER_DAYS} közötti egész szám legyen.`);
	}
	return value;
}

export function validateDailyTarget(value: unknown): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_DAILY_TARGET) {
		throw new Error(`A napi tételcél 0 (automatikus) vagy 1 és ${MAX_DAILY_TARGET} közötti egész szám legyen.`);
	}
	return value;
}

export function validateTopicTitle(title: unknown): string {
	if (typeof title !== "string") throw new Error("A tétel címe szöveg kell legyen.");
	const trimmed = title.trim();
	if (trimmed.length < 1 || trimmed.length > MAX_TOPIC_TITLE_LEN) {
		throw new Error(`A tétel címe 1 és ${MAX_TOPIC_TITLE_LEN} karakter között legyen.`);
	}
	return trimmed;
}

export function validateTopicStatus(status: unknown): TopicStatus {
	if (typeof status !== "string" || !(TOPIC_STATUSES as readonly string[]).includes(status)) {
		throw new Error("Érvénytelen tétel státusz.");
	}
	return status as TopicStatus;
}

export function validateConfidence(confidence: unknown): ConfidenceLevel {
	if (typeof confidence !== "number" || !(CONFIDENCE_LEVELS as readonly number[]).includes(confidence)) {
		throw new Error("A magabiztosság 1 és 10 közötti egész szám legyen.");
	}
	return confidence as ConfidenceLevel;
}

export function validateLegacyConfidence1to5(confidence: unknown): LegacyConfidenceLevel {
	if (typeof confidence !== "number" || !(LEGACY_CONFIDENCE_LEVELS as readonly number[]).includes(confidence)) {
		throw new Error("A v1 magabiztosság 1 és 5 közötti egész szám legyen.");
	}
	return confidence as LegacyConfidenceLevel;
}

export function resolveConfidenceForScale(raw: unknown, scale: 5 | 10 = 10): ConfidenceLevel {
	return scale === 5 ? migrateConfidenceV1ToV2(validateLegacyConfidence1to5(raw)) : validateConfidence(raw);
}

export function validateTopicNotes(notes: unknown, options?: { allowOversized?: boolean }): string {
	if (typeof notes !== "string") throw new Error("A jegyzet szöveg kell legyen.");
	if (!options?.allowOversized && notes.length > MAX_TOPIC_NOTES_LEN) {
		throw new Error(`A jegyzet legfeljebb ${MAX_TOPIC_NOTES_LEN} karakter lehet.`);
	}
	return notes;
}

export function validateTopicMandatoryMinimum(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") {
		throw new Error("Topic mandatoryMinimum must be a string.");
	}
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	if (trimmed.length > MAX_TOPIC_MANDATORY_MINIMUM_LEN) {
		throw new Error(`Topic mandatoryMinimum must be at most ${MAX_TOPIC_MANDATORY_MINIMUM_LEN} characters.`);
	}
	return trimmed;
}

export function validateTopicDeepeningExtras(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") {
		throw new Error("Topic deepeningExtras must be a string.");
	}
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	if (trimmed.length > MAX_TOPIC_DEEPENING_EXTRAS_LEN) {
		throw new Error(`Topic deepeningExtras must be at most ${MAX_TOPIC_DEEPENING_EXTRAS_LEN} characters.`);
	}
	return trimmed;
}

export function validateCourseNotes(notes: unknown, options?: { allowOversized?: boolean }): string | undefined {
	if (notes === undefined || notes === null) return undefined;
	if (typeof notes !== "string") throw new Error("A tantárgyi irányelvek szöveg kell legyen.");
	if (!notes.trim()) return undefined;
	if (!options?.allowOversized && notes.length > MAX_COURSE_NOTES_LEN) {
		throw new Error(`A tantárgyi irányelvek legfeljebb ${MAX_COURSE_NOTES_LEN} karakter lehet.`);
	}
	return notes;
}

export function validateIdArray(value: unknown, fieldName: string): string[] {
	if (!Array.isArray(value)) throw new Error(`A(z) ${fieldName} mező tömb kell legyen.`);
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of value) {
		if (typeof item !== "string" || !item.trim() || item.length > 200) {
			throw new Error(`Érvénytelen azonosító a(z) ${fieldName} listában.`);
		}
		const trimmed = item.trim();
		if (!seen.has(trimmed)) {
			seen.add(trimmed);
			out.push(trimmed);
		}
	}
	return out;
}

function validateNonEmptyId(value: unknown, label: string, maxLen = 128): string {
	if (typeof value !== "string" || !value.trim() || value.trim().length > maxLen) {
		throw new Error(`Érvénytelen ${label} azonosító.`);
	}
	const trimmed = value.trim();
	if (isForbiddenKey(trimmed)) {
		throw new Error(`Tiltott ${label} kulcs.`);
	}
	return trimmed;
}

function validateIsoTimestamp(value: unknown, label: string): string {
	if (typeof value !== "string" || !value.trim() || value.length > 64) {
		throw new Error(`Érvénytelen ${label} időbélyeg.`);
	}
	return value;
}

export function validateSafePathSegment(value: unknown, label: string): string {
	if (typeof value !== "string" || !value.trim() || value.length > 128) {
		throw new Error(`Érvénytelen ${label} útvonalszegmens.`);
	}
	const trimmed = value.trim();
	if (
		isForbiddenKey(trimmed) ||
		trimmed === "." ||
		trimmed === ".." ||
		trimmed.endsWith(".") ||
		trimmed.endsWith(" ") ||
		!SAFE_SEGMENT_RE.test(trimmed)
	) {
		throw new Error(`Érvénytelen ${label} azonosító (tiltott útvonalkarakter).`);
	}
	const baseName = trimmed.split(".")[0] ?? trimmed;
	if (WINDOWS_RESERVED_BASENAME_RE.test(baseName)) {
		throw new Error(`Tiltott fenntartott fájlnév (${label}): "${trimmed}".`);
	}
	return trimmed;
}

export function validateSourceRelPath(value: unknown, courseId: string, label: string): string {
	if (typeof value !== "string" || value.length === 0 || value.length > MAX_SOURCE_REL_PATH_LEN) {
		throw new Error(`Érvénytelen ${label} forrás útvonal.`);
	}
	if (
		value.includes("\0") ||
		value.includes("\\") ||
		value.includes(":") ||
		value.includes("..") ||
		value.startsWith("/") ||
		value.endsWith("/") ||
		value.includes("//") ||
		!SAFE_SOURCE_REL_CHAR_RE.test(value)
	) {
		throw new Error(`Tiltott ${label} forrás útvonal (kizárólag biztonságos relatív sources/<courseId>/... engedélyezett).`);
	}
	const safeCourseId = validateSafePathSegment(courseId, "courseId");
	const segments = value.split("/");
	if (segments.length < 3 || segments[0] !== "sources" || segments[1] !== safeCourseId) {
		throw new Error(`A(z) ${label} útvonalnak a "sources/${safeCourseId}/" könyvtár alatt kell lennie.`);
	}
	for (let i = 2; i < segments.length; i += 1) {
		validateSafePathSegment(segments[i], label);
	}
	return value;
}

export function validateCourseSourceRef(raw: unknown, courseId: string): CourseSourceRef {
	if (!isPlainObject(raw)) {
		throw new Error("A forrás rekord (CourseSourceRef) objektum kell legyen.");
	}
	const id = validateSafePathSegment(raw.id, "forrás id");
	if (typeof raw.title !== "string") {
		throw new Error("A forrás címe szöveg kell legyen.");
	}
	const title = raw.title.trim();
	if (title.length < 1 || title.length > MAX_SOURCE_TITLE_LEN) {
		throw new Error(`A forrás címe 1 és ${MAX_SOURCE_TITLE_LEN} karakter között legyen.`);
	}
	if (raw.kind !== "md" && raw.kind !== "pdf") {
		throw new Error('Érvénytelen forrástípus (elvárt: "md" vagy "pdf").');
	}
	const kind: CourseSourceKind = raw.kind;
	const relPath = validateSourceRelPath(raw.relPath, courseId, "relPath");
	const expectedExt = kind === "md" ? ".md" : ".pdf";
	if (!relPath.toLowerCase().endsWith(expectedExt)) {
		throw new Error(`A forrás relPath kiterjesztése "${expectedExt}" kell legyen.`);
	}
	const indexRelPath = validateSourceRelPath(raw.indexRelPath, courseId, "indexRelPath");
	if (!indexRelPath.toLowerCase().endsWith(".index.json")) {
		throw new Error('A forrás indexRelPath végződése ".index.json" kell legyen.');
	}
	if (typeof raw.sha256 !== "string" || !SHA256_HEX_RE.test(raw.sha256)) {
		throw new Error("Érvénytelen forrás sha256 lenyomat (64 hex karakter szükséges).");
	}
	if (typeof raw.indexed !== "boolean") {
		throw new Error("A forrás indexed mezője logikai érték (boolean) kell legyen.");
	}
	const addedAt = validateIsoTimestamp(raw.addedAt, "addedAt");

	const record: CourseSourceRef = {
		id,
		title,
		relPath,
		indexRelPath,
		kind,
		sha256: raw.sha256.toLowerCase(),
		indexed: raw.indexed,
		addedAt,
	};
	if (raw.totalPages !== undefined) {
		if (typeof raw.totalPages !== "number" || !Number.isInteger(raw.totalPages) || raw.totalPages < 1) {
			throw new Error("A totalPages pozitív egész szám kell legyen.");
		}
		record.totalPages = raw.totalPages;
	}
	if (raw.sectionCount !== undefined) {
		if (typeof raw.sectionCount !== "number" || !Number.isInteger(raw.sectionCount) || raw.sectionCount < 0) {
			throw new Error("A sectionCount nemnegatív egész szám kell legyen.");
		}
		record.sectionCount = raw.sectionCount;
	}
	return record;
}

export function validateCourseSources(raw: unknown, courseId: string): CourseSourceRef[] {
	if (!Array.isArray(raw)) {
		throw new Error("A course.sources mező tömb kell legyen.");
	}
	if (raw.length > MAX_SOURCES_PER_COURSE) {
		throw new Error(`Egy tantárgyhoz legfeljebb ${MAX_SOURCES_PER_COURSE} forrás csatolható.`);
	}
	const seen = new Set<string>();
	const out: CourseSourceRef[] = [];
	for (const item of raw) {
		const source = validateCourseSourceRef(item, courseId);
		if (seen.has(source.id)) {
			throw new Error(`Duplikált forrás azonosító: "${source.id}".`);
		}
		seen.add(source.id);
		out.push(source);
	}
	return out;
}

export function validateSourceAnchor(raw: unknown): SourceAnchor {
	if (!isPlainObject(raw)) {
		throw new Error("A sourceAnchor rekord objektum kell legyen.");
	}
	const sourceId = validateNonEmptyId(raw.sourceId, "sourceAnchor.sourceId");
	if (isForbiddenKey(sourceId)) {
		throw new Error(`Tiltott sourceAnchor.sourceId: "${sourceId}".`);
	}
	const anchor: SourceAnchor = { sourceId };
	if (raw.heading !== undefined) {
		if (typeof raw.heading !== "string" || !raw.heading.trim() || raw.heading.trim().length > MAX_SOURCE_ANCHOR_HEADING_LEN) {
			throw new Error(`A sourceAnchor.heading 1 és ${MAX_SOURCE_ANCHOR_HEADING_LEN} karakter közötti szöveg legyen.`);
		}
		anchor.heading = raw.heading.trim();
	}
	if (raw.pageStart !== undefined) {
		if (typeof raw.pageStart !== "number" || !Number.isInteger(raw.pageStart) || raw.pageStart < 1) {
			throw new Error("A sourceAnchor.pageStart pozitív egész szám kell legyen.");
		}
		anchor.pageStart = raw.pageStart;
	}
	if (raw.pageEnd !== undefined) {
		if (typeof raw.pageEnd !== "number" || !Number.isInteger(raw.pageEnd) || raw.pageEnd < 1) {
			throw new Error("A sourceAnchor.pageEnd pozitív egész szám kell legyen.");
		}
		anchor.pageEnd = raw.pageEnd;
	}
	if (anchor.pageStart !== undefined && anchor.pageEnd !== undefined && anchor.pageEnd < anchor.pageStart) {
		throw new Error("A sourceAnchor.pageEnd nem lehet kisebb, mint a pageStart.");
	}
	if (raw.note !== undefined) {
		if (typeof raw.note !== "string" || raw.note.trim().length > MAX_SOURCE_ANCHOR_NOTE_LEN) {
			throw new Error(`A sourceAnchor.note legfeljebb ${MAX_SOURCE_ANCHOR_NOTE_LEN} karakter lehet.`);
		}
		const trimmedNote = raw.note.trim();
		if (trimmedNote) {
			anchor.note = trimmedNote;
		}
	}
	return anchor;
}

export function validateTopicSourceAnchors(raw: unknown): SourceAnchor[] {
	if (!Array.isArray(raw)) {
		throw new Error("A topic.sourceAnchors mező tömb kell legyen.");
	}
	if (raw.length > MAX_SOURCE_ANCHORS_PER_TOPIC) {
		throw new Error(`Egy tételhez legfeljebb ${MAX_SOURCE_ANCHORS_PER_TOPIC} forrás-horgony tartozhat.`);
	}
	return raw.map((item) => validateSourceAnchor(item));
}

export function validateLinkedPathId(raw: unknown): string | undefined {
	if (raw === undefined || raw === null || raw === "") {
		return undefined;
	}
	if (typeof raw !== "string") {
		throw new Error("A linkedPathId szöveg kell legyen.");
	}
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (trimmed.length > 128 || isForbiddenKey(trimmed) || /[\x00-\x1f\x7f]/.test(trimmed)) {
		throw new Error("Érvénytelen linkedPathId azonosító (1..128 nyomtatható karakter).");
	}
	return trimmed;
}

export function validateSubjectAliases(raw: unknown): string[] {
	if (!Array.isArray(raw)) {
		throw new Error("A subjectAliases mező szövegtömb kell legyen.");
	}
	if (raw.length > MAX_SUBJECT_ALIASES) {
		throw new Error(`Egy tantárgyhoz legfeljebb ${MAX_SUBJECT_ALIASES} alias adható meg.`);
	}
	const seenLower = new Set<string>();
	const out: string[] = [];
	for (const item of raw) {
		if (typeof item !== "string") {
			throw new Error("Minden tárgynév-alias szöveg kell legyen.");
		}
		const trimmed = item.trim();
		if (trimmed.length < 1 || trimmed.length > MAX_SUBJECT_ALIAS_LEN || /[\x00-\x1f\x7f]/.test(trimmed)) {
			throw new Error(`Minden tárgynév-alias 1 és ${MAX_SUBJECT_ALIAS_LEN} karakter között legyen.`);
		}
		const lower = trimmed.toLowerCase();
		if (!seenLower.has(lower)) {
			seenLower.add(lower);
			out.push(trimmed);
		}
	}
	return out;
}

export function validateLearningDepth(raw: unknown): CourseLearningDepth | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw !== "string") {
		throw new Error('Érvénytelen learningDepth (elvárt: "core" vagy "deep").');
	}
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (trimmed === "core" || trimmed === "deep") return trimmed;
	throw new Error('Érvénytelen learningDepth (elvárt: "core" vagy "deep").');
}

export function validateLearningPace(raw: unknown): CourseLearningPace | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw !== "string") {
		throw new Error('Érvénytelen learningPace (elvárt: "normal" vagy "sprint").');
	}
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (trimmed === "normal" || trimmed === "sprint") return trimmed;
	throw new Error('Érvénytelen learningPace (elvárt: "normal" vagy "sprint").');
}

export function validateStrictGrounding(raw: unknown): boolean | undefined {
	if (raw === undefined || raw === null || raw === false) return undefined;
	if (raw === true) return true;
	throw new Error("Érvénytelen strictGrounding (elvárt: logikai érték).");
}

export function validateCourseRecord(raw: unknown, options?: { allowOversizedNotes?: boolean }): Course {
	if (!isPlainObject(raw)) throw new Error("A tantárgy rekord objektum kell legyen.");
	const id = validateNonEmptyId(raw.id, "tantárgy");
	const name = validateCourseName(raw.name);
	const color = validateHexColor(raw.color);
	if (!isValidCalendarDate(raw.examDate)) {
		throw new Error("Érvénytelen examDate dátum (valós YYYY-MM-DD szükséges).");
	}
	const bufferDays = validateBufferDays(raw.bufferDays);
	const dailyTarget = validateDailyTarget(raw.dailyTarget);
	const createdAt = validateIsoTimestamp(raw.createdAt, "createdAt");
	const updatedAt = validateIsoTimestamp(raw.updatedAt, "updatedAt");
	const course: Course = { id, name, color, examDate: raw.examDate, bufferDays, dailyTarget, createdAt, updatedAt };
	if (raw.courseNotes !== undefined) {
		const courseNotes = validateCourseNotes(raw.courseNotes, { allowOversized: options?.allowOversizedNotes });
		if (courseNotes !== undefined) {
			course.courseNotes = courseNotes;
		}
	}
	if (raw.learningDepth !== undefined) {
		const learningDepth = validateLearningDepth(raw.learningDepth);
		if (learningDepth !== undefined) {
			course.learningDepth = learningDepth;
		}
	}
	if (raw.learningPace !== undefined) {
		const learningPace = validateLearningPace(raw.learningPace);
		if (learningPace !== undefined) {
			course.learningPace = learningPace;
		}
	}
	if (raw.strictGrounding !== undefined) {
		const strictGrounding = validateStrictGrounding(raw.strictGrounding);
		if (strictGrounding !== undefined) {
			course.strictGrounding = strictGrounding;
		}
	}
	if (raw.sources !== undefined) {
		course.sources = validateCourseSources(raw.sources, id);
	}
	if (raw.linkedPathId !== undefined) {
		const linkedPathId = validateLinkedPathId(raw.linkedPathId);
		if (linkedPathId !== undefined) {
			course.linkedPathId = linkedPathId;
		}
	}
	if (raw.subjectAliases !== undefined) {
		const aliases = validateSubjectAliases(raw.subjectAliases);
		if (aliases.length > 0) {
			course.subjectAliases = aliases;
		}
	}
	return course;
}

export function validateTopicRecord(
	raw: unknown,
	options?: { allowOversizedNotes?: boolean; confidenceScale?: 5 | 10 },
): Topic {
	if (!isPlainObject(raw)) throw new Error("A tétel rekord objektum kell legyen.");
	const id = validateNonEmptyId(raw.id, "tétel");
	const courseId = validateNonEmptyId(raw.courseId, "courseId");
	if (typeof raw.order !== "number" || !Number.isInteger(raw.order) || raw.order < 0) {
		throw new Error("A tétel sorrendje nemnegatív egész szám legyen.");
	}
	const title = validateTopicTitle(raw.title);
	const status = validateTopicStatus(raw.status);
	const confidence = resolveConfidenceForScale(raw.confidence, options?.confidenceScale ?? 10);
	const notes = validateTopicNotes(raw.notes, { allowOversized: options?.allowOversizedNotes });
	let lastReviewedAt: string | null;
	if (raw.lastReviewedAt === null) {
		lastReviewedAt = null;
	} else if (isValidCalendarDate(raw.lastReviewedAt)) {
		lastReviewedAt = raw.lastReviewedAt;
	} else {
		throw new Error("Érvénytelen lastReviewedAt dátum (null vagy valós YYYY-MM-DD szükséges).");
	}
	const linkedSessionIds = validateIdArray(raw.linkedSessionIds, "linkedSessionIds");
	const linkedNodeIds = validateIdArray(raw.linkedNodeIds, "linkedNodeIds");
	const createdAt = validateIsoTimestamp(raw.createdAt, "createdAt");
	const updatedAt = validateIsoTimestamp(raw.updatedAt, "updatedAt");
	const topic: Topic = {
		id,
		courseId,
		order: raw.order,
		title,
		status,
		confidence,
		notes,
		lastReviewedAt,
		linkedSessionIds,
		linkedNodeIds,
		createdAt,
		updatedAt,
	};
	if (raw.sourceAnchors !== undefined) {
		topic.sourceAnchors = validateTopicSourceAnchors(raw.sourceAnchors);
	}
	if (raw.mandatoryMinimum !== undefined) {
		const mandatoryMinimum = validateTopicMandatoryMinimum(raw.mandatoryMinimum);
		if (mandatoryMinimum !== undefined) {
			topic.mandatoryMinimum = mandatoryMinimum;
		}
	}
	if (raw.deepeningExtras !== undefined) {
		const deepeningExtras = validateTopicDeepeningExtras(raw.deepeningExtras);
		if (deepeningExtras !== undefined) {
			topic.deepeningExtras = deepeningExtras;
		}
	}
	if (raw.deepeningDeferred !== undefined) {
		if (typeof raw.deepeningDeferred !== "boolean") {
			throw new Error("Topic deepeningDeferred must be a boolean.");
		}
		if (raw.deepeningDeferred) {
			topic.deepeningDeferred = true;
		}
	}
	return topic;
}

export function validateCoursesAndTopics(
	rawCourses: unknown,
	rawTopics: unknown,
	options?: { allowOversizedNotes?: boolean; confidenceScale?: 5 | 10 },
): { courses: Course[]; topics: Topic[] } {
	if (!Array.isArray(rawCourses)) throw new Error("A courses mező tömb kell legyen.");
	if (!Array.isArray(rawTopics)) throw new Error("A topics mező tömb kell legyen.");
	if (rawCourses.length > MAX_COURSES) {
		throw new Error(`Túl sok tantárgy: legfeljebb ${MAX_COURSES} engedélyezett.`);
	}
	if (rawTopics.length > MAX_TOPICS) {
		throw new Error(`Túl sok tétel: legfeljebb ${MAX_TOPICS} engedélyezett.`);
	}

	const courseIds = new Set<string>();
	const linkedPathIds = new Set<string>();
	const courses: Course[] = [];
	for (const item of rawCourses) {
		const course = validateCourseRecord(item, options);
		if (courseIds.has(course.id)) {
			throw new Error(`Duplikált tantárgy azonosító: "${course.id}".`);
		}
		if (course.linkedPathId) {
			if (linkedPathIds.has(course.linkedPathId)) {
				throw new Error(`Több tantárgy nem hivatkozhat ugyanarra a linkedPathId-ra: "${course.linkedPathId}".`);
			}
			linkedPathIds.add(course.linkedPathId);
		}
		courseIds.add(course.id);
		courses.push(course);
	}

	const topicIds = new Set<string>();
	const topics: Topic[] = [];
	for (const item of rawTopics) {
		const topic = validateTopicRecord(item, options);
		if (topicIds.has(topic.id)) {
			throw new Error(`Duplikált tétel azonosító: "${topic.id}".`);
		}
		if (!courseIds.has(topic.courseId)) {
			throw new Error(`Árva tétel courseId hivatkozás: "${topic.courseId}" (tétel: "${topic.id}").`);
		}
		topicIds.add(topic.id);
		topics.push(topic);
	}

	return { courses, topics };
}

export function resolveAiSettings(state: ExamPlannerState): ExamPlannerAiSettings {
	const raw = state.aiSettings;
	if (!raw) {
		return { extractorModel: null, autoStatusOnLaunch: DEFAULT_AI_SETTINGS.autoStatusOnLaunch };
	}
	return {
		extractorModel: raw.extractorModel ? { provider: raw.extractorModel.provider, id: raw.extractorModel.id } : null,
		autoStatusOnLaunch: raw.autoStatusOnLaunch,
	};
}

export function validateModelRef(raw: unknown): ExamPlannerModelRef {
	if (!isPlainObject(raw)) {
		throw new Error("A modell hivatkozás objektum kell legyen ({ provider, id }).");
	}
	if (typeof raw.provider !== "string" || !raw.provider.trim() || raw.provider.trim().length > 100) {
		throw new Error("Érvénytelen modell provider azonosító.");
	}
	if (typeof raw.id !== "string" || !raw.id.trim() || raw.id.trim().length > 200) {
		throw new Error("Érvénytelen modell id azonosító.");
	}
	return {
		provider: raw.provider.trim(),
		id: raw.id.trim(),
	};
}

export function validateAiSettings(raw: unknown): ExamPlannerAiSettings {
	if (!isPlainObject(raw)) {
		throw new Error("Az aiSettings mező objektum kell legyen.");
	}
	const extractorModel = raw.extractorModel === null ? null : validateModelRef(raw.extractorModel);
	if (typeof raw.autoStatusOnLaunch !== "boolean") {
		throw new Error("Az autoStatusOnLaunch mező logikai érték (boolean) kell legyen.");
	}
	return {
		extractorModel,
		autoStatusOnLaunch: raw.autoStatusOnLaunch,
	};
}

export function validateProposalReason(reason: unknown): string {
	if (typeof reason !== "string") throw new Error("A javaslat indoklása szöveg kell legyen.");
	const trimmed = reason.trim();
	if (trimmed.length < 1 || trimmed.length > MAX_PROPOSAL_REASON_LEN) {
		throw new Error(`A javaslat indoklása 1 és ${MAX_PROPOSAL_REASON_LEN} karakter között legyen.`);
	}
	return trimmed;
}

export function validateProposalNoteAppend(noteAppend: unknown): string {
	if (typeof noteAppend !== "string") throw new Error("A jegyzet-kiegészítés szöveg kell legyen.");
	if (noteAppend.length > MAX_PROPOSAL_NOTE_APPEND_LEN) {
		throw new Error(`A jegyzet-kiegészítés legfeljebb ${MAX_PROPOSAL_NOTE_APPEND_LEN} karakter lehet.`);
	}
	return noteAppend;
}

export function validateProposalStatus(status: unknown): ProposalStatus {
	if (typeof status !== "string" || !(PROPOSAL_STATUSES as readonly string[]).includes(status)) {
		throw new Error("Érvénytelen javaslat státusz.");
	}
	return status as ProposalStatus;
}

export function validateColdCheckOutcome(value: unknown): ColdCheckOutcome {
	if (typeof value !== "string" || !(COLD_CHECK_OUTCOMES as readonly string[]).includes(value)) {
		throw new Error('Invalid coldCheckOutcome (expected "green", "isolated_fact_gap", or "structural_error").');
	}
	return value as ColdCheckOutcome;
}

export function validateFlashcardCandidates(raw: unknown): FlashcardCandidate[] | undefined {
	if (!Array.isArray(raw)) {
		throw new Error("Proposal flashcardCandidates must be an array.");
	}
	if (raw.length > MAX_PROPOSAL_FLASHCARD_CANDIDATES) {
		throw new Error(`Proposal flashcardCandidates accepts at most ${MAX_PROPOSAL_FLASHCARD_CANDIDATES} items.`);
	}
	const out: FlashcardCandidate[] = [];
	for (const item of raw) {
		if (!isPlainObject(item)) {
			throw new Error("Each flashcard candidate must be an object ({ front, back }).");
		}
		if (typeof item.front !== "string" || typeof item.back !== "string") {
			throw new Error("Each flashcard candidate must have string front and back fields.");
		}
		const front = item.front.trim();
		const back = item.back.trim();
		if (front.length < 1 || front.length > MAX_FLASHCARD_CANDIDATE_FRONT_LEN) {
			throw new Error(`Flashcard candidate front must be 1..${MAX_FLASHCARD_CANDIDATE_FRONT_LEN} characters.`);
		}
		if (back.length < 1 || back.length > MAX_FLASHCARD_CANDIDATE_BACK_LEN) {
			throw new Error(`Flashcard candidate back must be 1..${MAX_FLASHCARD_CANDIDATE_BACK_LEN} characters.`);
		}
		out.push({ front, back });
	}
	return out.length > 0 ? out : undefined;
}

export function sanitizeFlashcardCandidates(raw: unknown): FlashcardCandidate[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const out: FlashcardCandidate[] = [];
	for (const item of raw) {
		if (out.length >= MAX_PROPOSAL_FLASHCARD_CANDIDATES) break;
		if (!isPlainObject(item)) continue;
		if (typeof item.front !== "string" || typeof item.back !== "string") continue;
		const front = item.front.trim().slice(0, MAX_FLASHCARD_CANDIDATE_FRONT_LEN).trim();
		const back = item.back.trim().slice(0, MAX_FLASHCARD_CANDIDATE_BACK_LEN).trim();
		if (!front || !back) continue;
		out.push({ front, back });
	}
	return out.length > 0 ? out : undefined;
}

function sanitizeOptionalBoundedText(raw: unknown, maxLen: number): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim().slice(0, maxLen).trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

export function validateProposalRecord(
	raw: unknown,
	options?: { confidenceScale?: 5 | 10 },
): TopicProgressProposal {
	if (!isPlainObject(raw)) throw new Error("A proposal rekord objektum kell legyen.");
	const scale = options?.confidenceScale ?? 10;
	const id = validateNonEmptyId(raw.id, "proposal");
	const status = validateProposalStatus(raw.status);
	const chatId = validateNonEmptyId(raw.chatId, "chatId");
	const toolCallId = validateNonEmptyId(raw.toolCallId, "toolCallId");
	const topicId = validateNonEmptyId(raw.topicId, "topicId");
	const courseId = validateNonEmptyId(raw.courseId, "courseId");
	const topicTitleSnapshot = validateTopicTitle(raw.topicTitleSnapshot);
	const courseNameSnapshot = validateCourseName(raw.courseNameSnapshot);
	const beforeStatus = validateTopicStatus(raw.beforeStatus);
	const beforeConfidence = resolveConfidenceForScale(raw.beforeConfidence, scale);
	const proposedStatus = validateTopicStatus(raw.proposedStatus);
	const proposedConfidence = resolveConfidenceForScale(raw.proposedConfidence, scale);
	const noteAppend = validateProposalNoteAppend(raw.noteAppend);
	const reason = validateProposalReason(raw.reason);
	if (typeof raw.linkCurrentSession !== "boolean") {
		throw new Error("A linkCurrentSession mező boolean kell legyen.");
	}
	const createdAt = validateIsoTimestamp(raw.createdAt, "createdAt");
	const updatedAt = validateIsoTimestamp(raw.updatedAt, "updatedAt");

	const record: TopicProgressProposal = {
		id,
		status,
		chatId,
		toolCallId,
		topicId,
		courseId,
		topicTitleSnapshot,
		courseNameSnapshot,
		beforeStatus,
		beforeConfidence,
		proposedStatus,
		proposedConfidence,
		noteAppend,
		reason,
		linkCurrentSession: raw.linkCurrentSession,
		createdAt,
		updatedAt,
	};
	if (raw.appliedStatus !== undefined) {
		record.appliedStatus = validateTopicStatus(raw.appliedStatus);
	}
	if (raw.appliedConfidence !== undefined) {
		record.appliedConfidence = resolveConfidenceForScale(raw.appliedConfidence, scale);
	}
	if (raw.coldCheckOutcome !== undefined) {
		record.coldCheckOutcome = validateColdCheckOutcome(raw.coldCheckOutcome);
	}
	if (raw.flashcardCandidates !== undefined) {
		const candidates = validateFlashcardCandidates(raw.flashcardCandidates);
		if (candidates !== undefined) {
			record.flashcardCandidates = candidates;
		}
	}
	if (raw.practiceFocus !== undefined) {
		if (typeof raw.practiceFocus !== "string" || raw.practiceFocus.trim().length > MAX_PROPOSAL_PRACTICE_FOCUS_LEN) {
			throw new Error(`Proposal practiceFocus must be a string of at most ${MAX_PROPOSAL_PRACTICE_FOCUS_LEN} characters.`);
		}
		const trimmedFocus = raw.practiceFocus.trim();
		if (trimmedFocus) {
			record.practiceFocus = trimmedFocus;
		}
	}
	if (raw.mandatoryMinimumVerified !== undefined) {
		if (typeof raw.mandatoryMinimumVerified !== "boolean") {
			throw new Error("Proposal mandatoryMinimumVerified must be a boolean.");
		}
		record.mandatoryMinimumVerified = raw.mandatoryMinimumVerified;
	}
	if (raw.deepeningDeferred !== undefined) {
		if (typeof raw.deepeningDeferred !== "boolean") {
			throw new Error("Proposal deepeningDeferred must be a boolean.");
		}
		record.deepeningDeferred = raw.deepeningDeferred;
	}
	if (raw.clampedReason !== undefined) {
		if (typeof raw.clampedReason !== "string" || raw.clampedReason.trim().length > MAX_PROPOSAL_CLAMPED_REASON_LEN) {
			throw new Error(`Proposal clampedReason must be a string of at most ${MAX_PROPOSAL_CLAMPED_REASON_LEN} characters.`);
		}
		const trimmedClamped = raw.clampedReason.trim();
		if (trimmedClamped) {
			record.clampedReason = trimmedClamped;
		}
	}
	return record;
}

const STRICT_ISO_TS_PREFIX_RE = /^\d{4}-\d{2}-\d{2}T/;

function parseStrictIsoMs(raw: unknown): number | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (!STRICT_ISO_TS_PREFIX_RE.test(trimmed)) return null;
	const ms = Date.parse(trimmed);
	return Number.isFinite(ms) ? ms : null;
}

/** Szigorú bounded GC: legrégebbi lezártak <= 100 (aktív tételenkénti utolsó applied védett), majd legrégebbi pending <= 50. */
export function pruneProposals(
	list: readonly TopicProgressProposal[],
	activeTopicIds?: ReadonlySet<string>,
): TopicProgressProposal[] {
	const indexed = list.map((item, idx) => ({ item, idx }));
	const closed = indexed.filter((entry) => entry.item.status !== "pending");
	const pending = indexed.filter((entry) => entry.item.status === "pending");

	let keptClosed: typeof closed;
	if (closed.length <= MAX_CLOSED_PROPOSALS) {
		keptClosed = closed;
	} else {
		const sortedClosed = [...closed].sort((a, b) => {
			const msA = parseStrictIsoMs(a.item.updatedAt) ?? parseStrictIsoMs(a.item.createdAt) ?? Number.NEGATIVE_INFINITY;
			const msB = parseStrictIsoMs(b.item.updatedAt) ?? parseStrictIsoMs(b.item.createdAt) ?? Number.NEGATIVE_INFINITY;
			if (msA !== msB) return msB - msA;
			const createdA = parseStrictIsoMs(a.item.createdAt) ?? msA;
			const createdB = parseStrictIsoMs(b.item.createdAt) ?? msB;
			if (createdA !== createdB) return createdB - createdA;
			return b.item.updatedAt.localeCompare(a.item.updatedAt) || b.idx - a.idx;
		});
		const protectedByTopic = new Set<string>();
		const protectedEntries: typeof closed = [];
		const remainingEntries: typeof closed = [];
		for (const entry of sortedClosed) {
			const isProtectedApplied =
				entry.item.status === "applied" &&
				(!activeTopicIds || activeTopicIds.has(entry.item.topicId)) &&
				!protectedByTopic.has(entry.item.topicId);
			if (isProtectedApplied) {
				protectedByTopic.add(entry.item.topicId);
				protectedEntries.push(entry);
			} else {
				remainingEntries.push(entry);
			}
		}
		const extraSlots = Math.max(0, MAX_CLOSED_PROPOSALS - protectedEntries.length);
		keptClosed = [...protectedEntries, ...remainingEntries.slice(0, extraSlots)];
	}

	const keptPending =
		pending.length <= MAX_PENDING_PROPOSALS
			? pending
			: [...pending]
					.sort((a, b) => {
						const msA = parseStrictIsoMs(a.item.createdAt) ?? Number.NEGATIVE_INFINITY;
						const msB = parseStrictIsoMs(b.item.createdAt) ?? Number.NEGATIVE_INFINITY;
						if (msA !== msB) return msB - msA;
						return b.item.createdAt.localeCompare(a.item.createdAt) || b.idx - a.idx;
					})
					.slice(0, MAX_PENDING_PROPOSALS);

	return [...keptClosed, ...keptPending].sort((a, b) => a.idx - b.idx).map((entry) => entry.item);
}

export function resolvePracticeSettings(state: ExamPlannerState): PracticeFsrsSettings {
	const raw = state.practiceSettings;
	if (!raw) {
		return { ...DEFAULT_PRACTICE_SETTINGS };
	}
	return {
		dailyPracticeCap: raw.dailyPracticeCap,
		dailyColdCheckCap: raw.dailyColdCheckCap ?? DEFAULT_DAILY_COLD_CHECK_CAP,
		targetRetention: raw.targetRetention ?? DEFAULT_TARGET_RETENTION,
		dayStartHour: raw.dayStartHour,
	};
}

export function validatePracticeSettings(raw: unknown): PracticeFsrsSettings {
	if (!isPlainObject(raw)) {
		throw new Error("A practiceSettings mező objektum kell legyen.");
	}
	if (
		typeof raw.dailyPracticeCap !== "number" ||
		!Number.isInteger(raw.dailyPracticeCap) ||
		raw.dailyPracticeCap < MIN_DAILY_PRACTICE_CAP ||
		raw.dailyPracticeCap > MAX_DAILY_PRACTICE_CAP
	) {
		throw new Error(
			`A dailyPracticeCap ${MIN_DAILY_PRACTICE_CAP} és ${MAX_DAILY_PRACTICE_CAP} közötti egész szám legyen.`,
		);
	}
	let dailyColdCheckCap: number | undefined;
	if (raw.dailyColdCheckCap !== undefined) {
		if (
			typeof raw.dailyColdCheckCap !== "number" ||
			!Number.isInteger(raw.dailyColdCheckCap) ||
			raw.dailyColdCheckCap < MIN_DAILY_COLD_CHECK_CAP ||
			raw.dailyColdCheckCap > MAX_DAILY_COLD_CHECK_CAP
		) {
			throw new Error(
				`dailyColdCheckCap must be an integer between ${MIN_DAILY_COLD_CHECK_CAP} and ${MAX_DAILY_COLD_CHECK_CAP}.`,
			);
		}
		dailyColdCheckCap = raw.dailyColdCheckCap;
	}
	if (
		typeof raw.targetRetention !== "number" ||
		!Number.isFinite(raw.targetRetention) ||
		raw.targetRetention < MIN_TARGET_RETENTION ||
		raw.targetRetention > MAX_TARGET_RETENTION
	) {
		throw new Error(
			`A targetRetention ${MIN_TARGET_RETENTION} és ${MAX_TARGET_RETENTION} közötti szám legyen.`,
		);
	}
	if (
		typeof raw.dayStartHour !== "number" ||
		!Number.isInteger(raw.dayStartHour) ||
		raw.dayStartHour < 0 ||
		raw.dayStartHour > 23
	) {
		throw new Error("A dayStartHour 0 és 23 közötti egész szám legyen.");
	}
	const validated: PracticeFsrsSettings = {
		dailyPracticeCap: raw.dailyPracticeCap,
		targetRetention: Number(raw.targetRetention.toFixed(4)),
		dayStartHour: raw.dayStartHour,
	};
	if (dailyColdCheckCap !== undefined) {
		validated.dailyColdCheckCap = dailyColdCheckCap;
	}
	return validated;
}

export function validatePathOverlayConfig(raw: unknown): PathOverlayConfig {
	if (!isPlainObject(raw)) {
		throw new Error("A pathConfigs bejegyzés objektum kell legyen.");
	}
	let examDate: string | null;
	if (raw.examDate === null) {
		examDate = null;
	} else if (isValidCalendarDate(raw.examDate)) {
		examDate = raw.examDate;
	} else {
		throw new Error("Érvénytelen pathConfigs.examDate (null vagy valós YYYY-MM-DD szükséges).");
	}
	const bufferDays = validateBufferDays(raw.bufferDays);
	const dailyTarget = validateDailyTarget(raw.dailyTarget);
	if (typeof raw.hidden !== "boolean") {
		throw new Error("A pathConfigs.hidden mező logikai érték (boolean) kell legyen.");
	}
	const result: PathOverlayConfig = {
		examDate,
		bufferDays,
		dailyTarget,
		hidden: raw.hidden,
	};
	if (raw.color !== undefined) {
		result.color = validateHexColor(raw.color);
	}
	return result;
}

export function validatePathConfigs(raw: unknown): Record<string, PathOverlayConfig> {
	if (!isPlainObject(raw)) {
		throw new Error("A pathConfigs mező objektum kell legyen.");
	}
	const entries = Object.entries(raw);
	if (entries.length > MAX_PATH_CONFIGS) {
		throw new Error(`Túl sok pathConfigs bejegyzés: legfeljebb ${MAX_PATH_CONFIGS} engedélyezett.`);
	}
	const out: Record<string, PathOverlayConfig> = {};
	for (const [key, value] of entries) {
		const validKey = validateNonEmptyId(key, "pathId");
		out[validKey] = validatePathOverlayConfig(value);
	}
	return out;
}

export function validateExternalSessionLinks(raw: unknown): Record<string, string[]> {
	if (!isPlainObject(raw)) {
		throw new Error("Az externalSessionLinks mező objektum kell legyen.");
	}
	const entries = Object.entries(raw);
	if (entries.length > MAX_EXTERNAL_LINK_KEYS) {
		throw new Error(`Túl sok externalSessionLinks kulcs: legfeljebb ${MAX_EXTERNAL_LINK_KEYS} engedélyezett.`);
	}
	const out: Record<string, string[]> = {};
	for (const [key, value] of entries) {
		const trimmedKey = key.trim();
		if (!trimmedKey || trimmedKey.length > 256) {
			throw new Error("Érvénytelen externalSessionLinks kulcs.");
		}
		const ids = validateIdArray(value, `externalSessionLinks[${trimmedKey}]`);
		if (ids.length > MAX_EXTERNAL_SESSION_LINKS_PER_KEY) {
			throw new Error(
				`Túl sok session link egy csomóponton (${ids.length} > ${MAX_EXTERNAL_SESSION_LINKS_PER_KEY}).`,
			);
		}
		out[trimmedKey] = ids;
	}
	return out;
}

const VALID_MOCK_MODES = new Set<CourseMockMode>(["learner", "strict"]);
const VALID_MOCK_QUESTION_COUNTS = new Set<CourseMockQuestionCount>([5, 8, 12]);
const VALID_MOCK_MISTAKE_WINDOWS = new Set<CourseMockMistakeWindow>(["active_14d", "active_only", "off"]);

export function validateCourseMockSessionLink(raw: unknown, keyHint?: string): CourseMockSessionLink {
	if (!isPlainObject(raw)) {
		throw new Error("A courseMockSessions bejegyzés objektum kell legyen.");
	}
	const chatId = validateNonEmptyId(raw.chatId, "courseMockSessions.chatId", 200);
	if (keyHint !== undefined && keyHint !== chatId) {
		throw new Error(`A courseMockSessions kulcs ("${keyHint}") eltér a chatId mezőtől ("${chatId}").`);
	}
	const courseId = validateNonEmptyId(raw.courseId, "courseMockSessions.courseId", 128);
	const topicIds = validateIdArray(raw.topicIds, "courseMockSessions.topicIds");
	if (topicIds.length === 0) {
		throw new Error("A courseMockSessions.topicIds legalább 1 tételt kell tartalmazzon.");
	}
	if (typeof raw.mode !== "string" || !VALID_MOCK_MODES.has(raw.mode as CourseMockMode)) {
		throw new Error('Érvénytelen courseMockSessions.mode (elvárt: "learner" vagy "strict").');
	}
	if (
		typeof raw.questionCount !== "number" ||
		!VALID_MOCK_QUESTION_COUNTS.has(raw.questionCount as CourseMockQuestionCount)
	) {
		throw new Error("Érvénytelen courseMockSessions.questionCount (elvárt: 5, 8 vagy 12).");
	}
	if (
		typeof raw.mistakeWindow !== "string" ||
		!VALID_MOCK_MISTAKE_WINDOWS.has(raw.mistakeWindow as CourseMockMistakeWindow)
	) {
		throw new Error('Érvénytelen courseMockSessions.mistakeWindow (elvárt: "active_14d", "active_only" vagy "off").');
	}
	const createdAt = validateIsoTimestamp(raw.createdAt, "courseMockSessions.createdAt");
	return {
		chatId,
		courseId,
		topicIds,
		mode: raw.mode as CourseMockMode,
		questionCount: raw.questionCount as CourseMockQuestionCount,
		mistakeWindow: raw.mistakeWindow as CourseMockMistakeWindow,
		createdAt,
	};
}

export function pruneCourseMockSessions(
	sessions: Readonly<Record<string, CourseMockSessionLink>> | undefined,
	maxEntries = MAX_COURSE_MOCK_SESSIONS,
): Record<string, CourseMockSessionLink> | undefined {
	if (!sessions) return undefined;
	const items = Object.values(sessions);
	if (items.length === 0) return undefined;
	const cap = Math.max(1, Math.floor(maxEntries));
	const sorted =
		items.length > cap
			? [...items]
					.sort((a, b) => {
						const ta = Date.parse(a.createdAt);
						const tb = Date.parse(b.createdAt);
						const va = Number.isFinite(ta) ? ta : 0;
						const vb = Number.isFinite(tb) ? tb : 0;
						if (va !== vb) return vb - va;
						return b.chatId.localeCompare(a.chatId, "en");
					})
					.slice(0, cap)
			: items;
	const out: Record<string, CourseMockSessionLink> = {};
	for (const item of sorted) {
		if (!isForbiddenKey(item.chatId)) {
			out[item.chatId] = item;
		}
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

export function pruneCourseMockSessionsForValidRefs(
	sessions: Readonly<Record<string, CourseMockSessionLink>> | undefined,
	validCourseIds: ReadonlySet<string>,
	validTopicIds: ReadonlySet<string>,
): Record<string, CourseMockSessionLink> | undefined {
	if (!sessions) return undefined;
	const out: Record<string, CourseMockSessionLink> = {};
	for (const [key, link] of Object.entries(sessions)) {
		if (isForbiddenKey(key) || isForbiddenKey(link.chatId)) continue;
		if (!validCourseIds.has(link.courseId)) continue;
		const filteredTopics = link.topicIds.filter((tid) => validTopicIds.has(tid));
		if (filteredTopics.length === 0) continue;
		out[link.chatId] =
			filteredTopics.length === link.topicIds.length ? link : { ...link, topicIds: filteredTopics };
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

export function validateCourseMockSessions(raw: unknown): Record<string, CourseMockSessionLink> | undefined {
	if (!isPlainObject(raw)) {
		throw new Error("A courseMockSessions mező objektum kell legyen.");
	}
	const entries = Object.entries(raw);
	if (entries.length > MAX_COURSE_MOCK_SESSIONS * 2) {
		throw new Error(
			`Túl sok courseMockSessions bejegyzés (${entries.length} > ${MAX_COURSE_MOCK_SESSIONS * 2}).`,
		);
	}
	const collected: Record<string, CourseMockSessionLink> = {};
	for (const [key, value] of entries) {
		const trimmedKey = validateNonEmptyId(key, "courseMockSessions kulcs", 200);
		const validated = validateCourseMockSessionLink(value, trimmedKey);
		collected[trimmedKey] = validated;
	}
	return pruneCourseMockSessions(collected, MAX_COURSE_MOCK_SESSIONS);
}

export function validateColdCheckSessionLink(raw: unknown, keyHint?: string): ColdCheckSessionLink {
	if (!isPlainObject(raw)) {
		throw new Error("coldCheckSessions entry must be an object.");
	}
	const chatId = validateNonEmptyId(raw.chatId, "coldCheckSessions.chatId", 200);
	if (keyHint !== undefined && keyHint !== chatId) {
		throw new Error(`coldCheckSessions key ("${keyHint}") does not match chatId ("${chatId}").`);
	}
	const topicId = validateNonEmptyId(raw.topicId, "coldCheckSessions.topicId", 128);
	const courseId = validateNonEmptyId(raw.courseId, "coldCheckSessions.courseId", 128);
	const startedAt = validateIsoTimestamp(raw.startedAt, "coldCheckSessions.startedAt");
	if (typeof raw.maxItems !== "number" || !Number.isInteger(raw.maxItems) || raw.maxItems < 1 || raw.maxItems > 20) {
		throw new Error("coldCheckSessions.maxItems must be an integer between 1 and 20.");
	}
	if (
		typeof raw.targetMinutes !== "number" ||
		!Number.isInteger(raw.targetMinutes) ||
		raw.targetMinutes < 1 ||
		raw.targetMinutes > 120
	) {
		throw new Error("coldCheckSessions.targetMinutes must be an integer between 1 and 120.");
	}
	const createdAt = validateIsoTimestamp(raw.createdAt, "coldCheckSessions.createdAt");
	return {
		chatId,
		topicId,
		courseId,
		startedAt,
		maxItems: raw.maxItems,
		targetMinutes: raw.targetMinutes,
		createdAt,
	};
}

export function pruneColdCheckSessions(
	sessions: Readonly<Record<string, ColdCheckSessionLink>> | undefined,
	maxEntries = MAX_COLD_CHECK_SESSIONS,
): Record<string, ColdCheckSessionLink> | undefined {
	if (!sessions) return undefined;
	const items = Object.values(sessions);
	if (items.length === 0) return undefined;
	const cap = Math.max(1, Math.floor(maxEntries));
	const sorted =
		items.length > cap
			? [...items]
					.sort((a, b) => {
						const ta = Date.parse(a.createdAt);
						const tb = Date.parse(b.createdAt);
						const va = Number.isFinite(ta) ? ta : 0;
						const vb = Number.isFinite(tb) ? tb : 0;
						if (va !== vb) return vb - va;
						return b.chatId.localeCompare(a.chatId, "en");
					})
					.slice(0, cap)
			: items;
	const out: Record<string, ColdCheckSessionLink> = {};
	for (const item of sorted) {
		if (!isForbiddenKey(item.chatId)) {
			out[item.chatId] = item;
		}
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

export function pruneColdCheckSessionsForValidRefs(
	sessions: Readonly<Record<string, ColdCheckSessionLink>> | undefined,
	validCourseIds: ReadonlySet<string>,
	validTopicIds: ReadonlySet<string>,
	topicCourseById?: ReadonlyMap<string, string>,
): Record<string, ColdCheckSessionLink> | undefined {
	if (!sessions) return undefined;
	const out: Record<string, ColdCheckSessionLink> = {};
	for (const [key, link] of Object.entries(sessions)) {
		if (isForbiddenKey(key) || isForbiddenKey(link.chatId)) continue;
		if (!validCourseIds.has(link.courseId) || !validTopicIds.has(link.topicId)) continue;
		if (topicCourseById && topicCourseById.get(link.topicId) !== link.courseId) continue;
		out[link.chatId] = link;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

export function validateColdCheckSessions(raw: unknown): Record<string, ColdCheckSessionLink> | undefined {
	if (!isPlainObject(raw)) {
		throw new Error("coldCheckSessions must be an object.");
	}
	const entries = Object.entries(raw);
	if (entries.length > MAX_COLD_CHECK_SESSIONS * 2) {
		throw new Error(`Too many coldCheckSessions entries (${entries.length} > ${MAX_COLD_CHECK_SESSIONS * 2}).`);
	}
	const collected: Record<string, ColdCheckSessionLink> = {};
	for (const [key, value] of entries) {
		const trimmedKey = validateNonEmptyId(key, "coldCheckSessions key", 200);
		const validated = validateColdCheckSessionLink(value, trimmedKey);
		collected[trimmedKey] = validated;
	}
	return pruneColdCheckSessions(collected, MAX_COLD_CHECK_SESSIONS);
}

export function validateRoadmapOverlay(raw: unknown): RoadmapOverlayState {
	if (!isPlainObject(raw)) {
		throw new Error("A roadmapOverlay mező objektum kell legyen.");
	}
	const appliedAt = validateIsoTimestamp(raw.appliedAt, "roadmapOverlay.appliedAt");
	if (typeof raw.summaryHu !== "string" || raw.summaryHu.length > MAX_ROADMAP_OVERLAY_TEXT_LEN) {
		throw new Error(
			`A roadmapOverlay.summaryHu legfeljebb ${MAX_ROADMAP_OVERLAY_TEXT_LEN} karakteres szöveg lehet.`,
		);
	}
	let triageAdvice: string | null;
	if (raw.triageAdvice === null) {
		triageAdvice = null;
	} else if (typeof raw.triageAdvice === "string" && raw.triageAdvice.length <= MAX_ROADMAP_OVERLAY_TEXT_LEN) {
		triageAdvice = raw.triageAdvice;
	} else {
		throw new Error(
			`A roadmapOverlay.triageAdvice null vagy legfeljebb ${MAX_ROADMAP_OVERLAY_TEXT_LEN} karakteres szöveg lehet.`,
		);
	}
	if (!isPlainObject(raw.effortWeights)) {
		throw new Error("A roadmapOverlay.effortWeights mező objektum kell legyen.");
	}
	const entries = Object.entries(raw.effortWeights);
	if (entries.length > MAX_ROADMAP_OVERLAY_WEIGHTS) {
		throw new Error(
			`Túl sok roadmapOverlay.effortWeights kulcs: legfeljebb ${MAX_ROADMAP_OVERLAY_WEIGHTS} engedélyezett.`,
		);
	}
	const effortWeights: Record<string, number> = {};
	for (const [key, value] of entries) {
		const trimmedKey = key.trim();
		if (!trimmedKey || trimmedKey.length > 256) {
			throw new Error("Érvénytelen roadmapOverlay.effortWeights kulcs.");
		}
		if (
			typeof value !== "number" ||
			!Number.isFinite(value) ||
			value < MIN_EFFORT_WEIGHT ||
			value > MAX_EFFORT_WEIGHT
		) {
			throw new Error(
				`A roadmapOverlay.effortWeights["${trimmedKey}"] értéke ${MIN_EFFORT_WEIGHT} és ${MAX_EFFORT_WEIGHT} közötti véges szám kell legyen.`,
			);
		}
		effortWeights[trimmedKey] = Number(value.toFixed(2));
	}

	const result: RoadmapOverlayState = {
		appliedAt,
		summaryHu: raw.summaryHu,
		triageAdvice,
		effortWeights,
	};
	if (raw.dismissedTriggerKey !== undefined) {
		if (
			typeof raw.dismissedTriggerKey !== "string" ||
			!raw.dismissedTriggerKey.trim() ||
			raw.dismissedTriggerKey.length > MAX_TRIGGER_KEY_LEN
		) {
			throw new Error(`Érvénytelen roadmapOverlay.dismissedTriggerKey (max. ${MAX_TRIGGER_KEY_LEN} kar.).`);
		}
		result.dismissedTriggerKey = raw.dismissedTriggerKey.trim();
	}
	return result;
}

export function pruneRoadmapOverlay(
	overlay: RoadmapOverlayState | undefined,
	validTargetKeys: ReadonlySet<string>,
): RoadmapOverlayState | undefined {
	if (!overlay) return undefined;
	const kept: Record<string, number> = {};
	for (const [key, weight] of Object.entries(overlay.effortWeights)) {
		if (validTargetKeys.has(key)) {
			kept[key] = weight;
		}
	}
	return {
		...overlay,
		effortWeights: kept,
	};
}

const VALID_MOMENTUM_TIERS = new Set<MomentumTierId>([
	"very_behind",
	"behind",
	"normal",
	"accelerated",
	"ultra",
	"godlike",
]);
const OPAQUE_BOOT_ID_RE = /^[\x21-\x7e]{1,64}$/;

function validateMomentumDailyRollup(raw: unknown, label: string): MomentumDailyRollup {
	if (!isPlainObject(raw)) {
		throw new Error(`A ${label} mező objektum kell legyen.`);
	}
	if (!isValidCalendarDate(raw.day)) {
		throw new Error(`Érvénytelen ${label}.day dátum (valós YYYY-MM-DD szükséges).`);
	}
	const nonNegFinite = (val: unknown, field: string): number => {
		if (typeof val !== "number" || !Number.isFinite(val) || val < 0) {
			throw new Error(`Érvénytelen ${label}.${field} érték.`);
		}
		return Number(val.toFixed(2));
	};
	const boundedInt = (val: unknown, field: string, max: number): number => {
		if (typeof val !== "number" || !Number.isInteger(val) || val < 0 || val > max) {
			throw new Error(`Érvénytelen ${label}.${field} egész szám (0..${max}).`);
		}
		return val;
	};
	if (typeof raw.tier !== "string" || !VALID_MOMENTUM_TIERS.has(raw.tier as MomentumTierId)) {
		throw new Error(`Érvénytelen ${label}.tier érték.`);
	}
	return {
		day: raw.day,
		activeMin: nonNegFinite(raw.activeMin, "activeMin"),
		bestFocusMin: nonNegFinite(raw.bestFocusMin, "bestFocusMin"),
		awayCount: boundedInt(raw.awayCount, "awayCount", MAX_MOMENTUM_AWAY_INTERVALS),
		awayMin: nonNegFinite(raw.awayMin, "awayMin"),
		microGlanceCount: boundedInt(raw.microGlanceCount, "microGlanceCount", MAX_MOMENTUM_MICRO_GLANCES),
		appOpenCount: boundedInt(raw.appOpenCount, "appOpenCount", MAX_MOMENTUM_OPENS_PER_DAY),
		lessonOpenCount: boundedInt(raw.lessonOpenCount, "lessonOpenCount", MAX_MOMENTUM_OPENS_PER_DAY),
		completedTeu: nonNegFinite(raw.completedTeu, "completedTeu"),
		progressPct: boundedInt(raw.progressPct, "progressPct", 300),
		pacePct: boundedInt(raw.pacePct, "pacePct", 300),
		paceMultiplier: nonNegFinite(raw.paceMultiplier, "paceMultiplier"),
		tier: raw.tier as MomentumTierId,
	};
}

export function validateMomentumState(raw: unknown): MomentumPersistedState {
	if (!isPlainObject(raw)) {
		throw new Error("A momentum mező objektum kell legyen.");
	}
	if (!isValidCalendarDate(raw.studyDay)) {
		throw new Error("Érvénytelen momentum.studyDay dátum (valós YYYY-MM-DD szükséges).");
	}
	if (!Array.isArray(raw.pauses)) {
		throw new Error("A momentum.pauses mező tömb kell legyen.");
	}
	if (raw.pauses.length > MAX_MOMENTUM_PAUSES) {
		throw new Error(`Túl sok momentum pihenő-intervallum (max. ${MAX_MOMENTUM_PAUSES}).`);
	}
	const pauses: MomentumPauseInterval[] = [];
	for (const entry of raw.pauses) {
		if (!isPlainObject(entry)) {
			throw new Error("Minden momentum pihenő-intervallum objektum kell legyen.");
		}
		if (typeof entry.startMs !== "number" || !Number.isFinite(entry.startMs) || entry.startMs <= 0) {
			throw new Error("Érvénytelen momentum pihenő startMs időbélyeg.");
		}
		let endMs: number | null;
		if (entry.endMs === null) {
			endMs = null;
		} else if (typeof entry.endMs === "number" && Number.isFinite(entry.endMs) && entry.endMs >= entry.startMs) {
			endMs = entry.endMs;
		} else {
			throw new Error("Érvénytelen momentum pihenő endMs időbélyeg.");
		}
		pauses.push({ startMs: entry.startMs, endMs });
	}
	const result: MomentumPersistedState = {
		studyDay: raw.studyDay,
		pauses,
	};
	if (raw.resetAtMs !== undefined) {
		if (typeof raw.resetAtMs !== "number" || !Number.isInteger(raw.resetAtMs) || raw.resetAtMs <= 0) {
			throw new Error("A momentum.resetAtMs pozitív egész időbélyeg kell legyen.");
		}
		result.resetAtMs = raw.resetAtMs;
	}
	if (raw.dayStartReadinessPct !== undefined) {
		if (
			typeof raw.dayStartReadinessPct !== "number" ||
			!Number.isFinite(raw.dayStartReadinessPct) ||
			raw.dayStartReadinessPct < 0 ||
			raw.dayStartReadinessPct > 100
		) {
			throw new Error("A momentum.dayStartReadinessPct 0 és 100 közötti véges szám kell legyen.");
		}
		result.dayStartReadinessPct = Math.round(raw.dayStartReadinessPct * 10) / 10;
	}
	if (raw.awayIntervals !== undefined) {
		if (!Array.isArray(raw.awayIntervals)) {
			throw new Error("A momentum.awayIntervals mező tömb kell legyen.");
		}
		if (raw.awayIntervals.length > MAX_MOMENTUM_AWAY_INTERVALS) {
			throw new Error(`Túl sok momentum ablakváltás-intervallum (max. ${MAX_MOMENTUM_AWAY_INTERVALS}).`);
		}
		const awayIntervals: MomentumAwayInterval[] = [];
		for (const entry of raw.awayIntervals) {
			if (!isPlainObject(entry)) {
				throw new Error("Minden momentum ablakváltás-intervallum objektum kell legyen.");
			}
			if (typeof entry.startMs !== "number" || !Number.isFinite(entry.startMs) || entry.startMs <= 0) {
				throw new Error("Érvénytelen momentum ablakváltás startMs időbélyeg.");
			}
			if (
				typeof entry.endMs !== "number" ||
				!Number.isFinite(entry.endMs) ||
				entry.endMs <= entry.startMs
			) {
				throw new Error("Érvénytelen momentum ablakváltás endMs időbélyeg.");
			}
			awayIntervals.push({ startMs: entry.startMs, endMs: entry.endMs });
		}
		if (awayIntervals.length > 0) {
			result.awayIntervals = awayIntervals;
		}
	}
	if (raw.microGlanceCount !== undefined) {
		if (
			typeof raw.microGlanceCount !== "number" ||
			!Number.isInteger(raw.microGlanceCount) ||
			raw.microGlanceCount < 0 ||
			raw.microGlanceCount > MAX_MOMENTUM_MICRO_GLANCES
		) {
			throw new Error(
				`A momentum.microGlanceCount 0 és ${MAX_MOMENTUM_MICRO_GLANCES} közötti egész szám kell legyen.`,
			);
		}
		if (raw.microGlanceCount > 0) {
			result.microGlanceCount = raw.microGlanceCount;
		}
	}
	if (raw.appOpenCount !== undefined) {
		if (
			typeof raw.appOpenCount !== "number" ||
			!Number.isInteger(raw.appOpenCount) ||
			raw.appOpenCount < 0 ||
			raw.appOpenCount > MAX_MOMENTUM_OPENS_PER_DAY
		) {
			throw new Error(
				`A momentum.appOpenCount 0 és ${MAX_MOMENTUM_OPENS_PER_DAY} közötti egész szám kell legyen.`,
			);
		}
		if (raw.appOpenCount > 0) {
			result.appOpenCount = raw.appOpenCount;
		}
	}
	if (raw.lessonOpenCount !== undefined) {
		if (
			typeof raw.lessonOpenCount !== "number" ||
			!Number.isInteger(raw.lessonOpenCount) ||
			raw.lessonOpenCount < 0 ||
			raw.lessonOpenCount > MAX_MOMENTUM_OPENS_PER_DAY
		) {
			throw new Error(
				`A momentum.lessonOpenCount 0 és ${MAX_MOMENTUM_OPENS_PER_DAY} közötti egész szám kell legyen.`,
			);
		}
		if (raw.lessonOpenCount > 0) {
			result.lessonOpenCount = raw.lessonOpenCount;
		}
	}
	if (raw.seenBootIds !== undefined) {
		if (!Array.isArray(raw.seenBootIds)) {
			throw new Error("A momentum.seenBootIds mező tömb kell legyen.");
		}
		if (raw.seenBootIds.length > MAX_MOMENTUM_SEEN_BOOT_IDS) {
			throw new Error(`Túl sok momentum.seenBootIds elem (max. ${MAX_MOMENTUM_SEEN_BOOT_IDS}).`);
		}
		const seen = new Set<string>();
		const bootIds: string[] = [];
		for (const item of raw.seenBootIds) {
			if (typeof item !== "string" || !OPAQUE_BOOT_ID_RE.test(item)) {
				throw new Error("Érvénytelen momentum.seenBootIds azonosító.");
			}
			if (!seen.has(item)) {
				seen.add(item);
				bootIds.push(item);
			}
		}
		if (bootIds.length > 0) {
			result.seenBootIds = bootIds;
		}
	}
	if (raw.todayRollup !== undefined) {
		result.todayRollup = validateMomentumDailyRollup(raw.todayRollup, "momentum.todayRollup");
	}
	if (raw.dailyHistory !== undefined) {
		if (!Array.isArray(raw.dailyHistory)) {
			throw new Error("A momentum.dailyHistory mező tömb kell legyen.");
		}
		if (raw.dailyHistory.length > MAX_MOMENTUM_DAILY_HISTORY) {
			throw new Error(`Túl sok momentum.dailyHistory nap (max. ${MAX_MOMENTUM_DAILY_HISTORY}).`);
		}
		const seenDays = new Set<string>();
		const history: MomentumDailyRollup[] = [];
		for (const entry of raw.dailyHistory) {
			const rollup = validateMomentumDailyRollup(entry, "momentum.dailyHistory[]");
			if (rollup.day >= raw.studyDay) {
				throw new Error(`A momentum.dailyHistory nap (${rollup.day}) nem lehet >= studyDay (${raw.studyDay}).`);
			}
			if (seenDays.has(rollup.day)) {
				throw new Error(`Duplikált momentum.dailyHistory nap: ${rollup.day}.`);
			}
			seenDays.add(rollup.day);
			history.push(rollup);
		}
		history.sort((a, b) => b.day.localeCompare(a.day));
		if (history.length > 0) {
			result.dailyHistory = history;
		}
	}
	if (raw.soundEnabled !== undefined) {
		if (typeof raw.soundEnabled !== "boolean") {
			throw new Error("A momentum.soundEnabled mező boolean kell legyen.");
		}
		result.soundEnabled = raw.soundEnabled;
	}
	if (raw.pillHidden !== undefined) {
		if (typeof raw.pillHidden !== "boolean") {
			throw new Error("A momentum.pillHidden mező boolean kell legyen.");
		}
		if (raw.pillHidden) {
			result.pillHidden = true;
		}
	}
	if (raw.dailyMinutesBudget !== undefined) {
		if (
			typeof raw.dailyMinutesBudget !== "number" ||
			!Number.isFinite(raw.dailyMinutesBudget) ||
			raw.dailyMinutesBudget < MIN_DAILY_MOMENTUM_BUDGET_MINUTES ||
			raw.dailyMinutesBudget > MAX_DAILY_MOMENTUM_BUDGET_MINUTES
		) {
			throw new Error(
				`A momentum.dailyMinutesBudget ${MIN_DAILY_MOMENTUM_BUDGET_MINUTES} és ${MAX_DAILY_MOMENTUM_BUDGET_MINUTES} perc közötti szám kell legyen.`,
			);
		}
		result.dailyMinutesBudget = Math.round(raw.dailyMinutesBudget);
	}
	return result;
}

/** Központi állapot-megőrző helper: egyetlen v1 mutáció sem törli el az opcionális mezőket,
 *  és hiányuk esetén nem injektálja őket (v1 store.test.ts deepEqual 100% kompatibilis). */
export function withStatePreserved(
	prev: ExamPlannerState,
	patch: {
		revision?: number;
		courses?: Course[];
		topics?: Topic[];
		aiSettings?: ExamPlannerAiSettings;
		proposals?: TopicProgressProposal[];
		pathConfigs?: Record<string, PathOverlayConfig>;
		externalSessionLinks?: Record<string, string[]>;
		practiceSettings?: PracticeFsrsSettings;
		roadmapOverlay?: RoadmapOverlayState | null;
		momentum?: MomentumPersistedState | null;
		courseMockSessions?: Record<string, CourseMockSessionLink> | null;
		coldCheckSessions?: Record<string, ColdCheckSessionLink> | null;
	},
): ExamPlannerState {
	const next: ExamPlannerState = {
		version: EXAM_PLANNER_STATE_VERSION,
		revision: patch.revision ?? prev.revision + 1,
		courses: patch.courses ?? prev.courses,
		topics: patch.topics ?? prev.topics,
	};
	const aiSettings = patch.aiSettings !== undefined ? patch.aiSettings : prev.aiSettings;
	if (aiSettings !== undefined) {
		next.aiSettings = aiSettings;
	}
	const proposals = patch.proposals !== undefined ? patch.proposals : prev.proposals;
	if (proposals !== undefined) {
		next.proposals = proposals;
	}
	const pathConfigs = patch.pathConfigs !== undefined ? patch.pathConfigs : prev.pathConfigs;
	if (pathConfigs !== undefined) {
		next.pathConfigs = pathConfigs;
	}
	const externalSessionLinks =
		patch.externalSessionLinks !== undefined ? patch.externalSessionLinks : prev.externalSessionLinks;
	if (externalSessionLinks !== undefined) {
		next.externalSessionLinks = externalSessionLinks;
	}
	const practiceSettings = patch.practiceSettings !== undefined ? patch.practiceSettings : prev.practiceSettings;
	if (practiceSettings !== undefined) {
		next.practiceSettings = practiceSettings;
	}
	const roadmapOverlay =
		patch.roadmapOverlay === null
			? undefined
			: patch.roadmapOverlay !== undefined
				? patch.roadmapOverlay
				: prev.roadmapOverlay;
	if (roadmapOverlay !== undefined) {
		next.roadmapOverlay = roadmapOverlay;
	}
	const rawMomentum =
		patch.momentum === null
			? undefined
			: patch.momentum !== undefined
				? patch.momentum
				: prev.momentum;
	if (rawMomentum !== undefined) {
		const normalizedMomentum: MomentumPersistedState = {
			studyDay: rawMomentum.studyDay,
			...(typeof rawMomentum.resetAtMs === "number" &&
			Number.isInteger(rawMomentum.resetAtMs) &&
			rawMomentum.resetAtMs > 0
				? { resetAtMs: rawMomentum.resetAtMs }
				: {}),
			...(typeof rawMomentum.dayStartReadinessPct === "number" &&
			Number.isFinite(rawMomentum.dayStartReadinessPct)
				? {
						dayStartReadinessPct:
							Math.round(Math.min(100, Math.max(0, rawMomentum.dayStartReadinessPct)) * 10) / 10,
					}
				: {}),
			pauses: rawMomentum.pauses,
			...(rawMomentum.awayIntervals && rawMomentum.awayIntervals.length > 0
				? { awayIntervals: rawMomentum.awayIntervals }
				: {}),
			...(typeof rawMomentum.microGlanceCount === "number" && rawMomentum.microGlanceCount > 0
				? { microGlanceCount: rawMomentum.microGlanceCount }
				: {}),
			...(typeof rawMomentum.appOpenCount === "number" && rawMomentum.appOpenCount > 0
				? { appOpenCount: rawMomentum.appOpenCount }
				: {}),
			...(typeof rawMomentum.lessonOpenCount === "number" && rawMomentum.lessonOpenCount > 0
				? { lessonOpenCount: rawMomentum.lessonOpenCount }
				: {}),
			...(rawMomentum.seenBootIds && rawMomentum.seenBootIds.length > 0
				? { seenBootIds: rawMomentum.seenBootIds }
				: {}),
			...(rawMomentum.todayRollup !== undefined ? { todayRollup: rawMomentum.todayRollup } : {}),
			...(rawMomentum.dailyHistory && rawMomentum.dailyHistory.length > 0
				? { dailyHistory: rawMomentum.dailyHistory }
				: {}),
			...(rawMomentum.soundEnabled !== undefined ? { soundEnabled: rawMomentum.soundEnabled } : {}),
			...(rawMomentum.pillHidden === true ? { pillHidden: true } : {}),
			...(rawMomentum.dailyMinutesBudget !== undefined
				? { dailyMinutesBudget: rawMomentum.dailyMinutesBudget }
				: {}),
		};
		next.momentum = normalizedMomentum;
	}
	const rawCourseMockSessions =
		patch.courseMockSessions === null
			? undefined
			: patch.courseMockSessions !== undefined
				? patch.courseMockSessions
				: prev.courseMockSessions;
	if (rawCourseMockSessions !== undefined && Object.keys(rawCourseMockSessions).length > 0) {
		next.courseMockSessions = rawCourseMockSessions;
	}
	const rawColdCheckSessions =
		patch.coldCheckSessions === null
			? undefined
			: patch.coldCheckSessions !== undefined
				? patch.coldCheckSessions
				: prev.coldCheckSessions;
	if (rawColdCheckSessions !== undefined && Object.keys(rawColdCheckSessions).length > 0) {
		next.coldCheckSessions = rawColdCheckSessions;
	}
	return next;
}

export type StatePatch = Parameters<typeof withStatePreserved>[1];

export function buildPrunedStateAfterRefChange(
	prev: ExamPlannerState,
	patch: StatePatch,
	opts?: {
		collectValidTargetKeys?: (nextState: ExamPlannerState) => Set<string>;
		pruneOverlay?: boolean;
	},
): ExamPlannerState {
	const nextCourses = patch.courses ?? prev.courses;
	const nextTopics = patch.topics ?? prev.topics;
	const validCourseIds = new Set(nextCourses.map((c) => c.id));
	const validTopicIds = new Set(nextTopics.map((t) => t.id));
	const topicCourseById = new Map(nextTopics.map((t) => [t.id, t.courseId]));

	const baseProposals = patch.proposals !== undefined ? patch.proposals : prev.proposals;
	const filteredProposals =
		baseProposals !== undefined
			? baseProposals.filter((p) => validCourseIds.has(p.courseId) && validTopicIds.has(p.topicId))
			: undefined;

	const rawMocks =
		patch.courseMockSessions === null
			? undefined
			: patch.courseMockSessions !== undefined
				? patch.courseMockSessions
				: prev.courseMockSessions;
	const prunedMocks =
		rawMocks !== undefined
			? (pruneCourseMockSessionsForValidRefs(rawMocks, validCourseIds, validTopicIds) ?? null)
			: patch.courseMockSessions === null
				? null
				: undefined;

	const rawColdChecks =
		patch.coldCheckSessions === null
			? undefined
			: patch.coldCheckSessions !== undefined
				? patch.coldCheckSessions
				: prev.coldCheckSessions;
	const prunedColdChecks =
		rawColdChecks !== undefined
			? (pruneColdCheckSessionsForValidRefs(rawColdChecks, validCourseIds, validTopicIds, topicCourseById) ??
				null)
			: patch.coldCheckSessions === null
				? null
				: undefined;

	const baseNext = withStatePreserved(prev, {
		...patch,
		courses: nextCourses,
		topics: nextTopics,
		...(filteredProposals !== undefined ? { proposals: filteredProposals } : {}),
		...(prunedMocks !== undefined ? { courseMockSessions: prunedMocks } : {}),
		...(prunedColdChecks !== undefined ? { coldCheckSessions: prunedColdChecks } : {}),
	});

	const shouldPruneOverlay = opts?.pruneOverlay ?? opts?.collectValidTargetKeys !== undefined;
	if (!shouldPruneOverlay || !baseNext.roadmapOverlay) {
		return baseNext;
	}
	let validTargetKeys: Set<string>;
	if (opts?.collectValidTargetKeys) {
		validTargetKeys = opts.collectValidTargetKeys(baseNext);
	} else {
		validTargetKeys = new Set<string>();
		for (const t of baseNext.topics) {
			validTargetKeys.add(`topic:${t.id}`);
		}
		for (const key of Object.keys(baseNext.roadmapOverlay.effortWeights)) {
			if (!key.startsWith("topic:")) {
				validTargetKeys.add(key);
			}
		}
	}
	const prunedOverlay = pruneRoadmapOverlay(baseNext.roadmapOverlay, validTargetKeys);
	return prunedOverlay !== undefined
		? withStatePreserved(baseNext, { revision: baseNext.revision, roadmapOverlay: prunedOverlay })
		: baseNext;
}

export interface ValidateStateDetailedResult {
	state: ExamPlannerState;
	oversizedNoteCount: number;
	migratedFromVersion: 1 | null;
}

export function validateStateRecordsDetailed(
	raw: unknown,
	options?: { allowOversizedNotes?: boolean },
): ValidateStateDetailedResult {
	if (!isPlainObject(raw)) throw new Error("Az állapotfájl gyökere objektum kell legyen.");
	if (raw.version !== 1 && raw.version !== EXAM_PLANNER_STATE_VERSION) {
		throw new Error(`Nem támogatott állapotverzió: ${String(raw.version)}.`);
	}
	const migratedFromVersion: 1 | null = raw.version === 1 ? 1 : null;
	const confidenceScale: 5 | 10 = raw.version === 1 ? 5 : 10;
	if (typeof raw.revision !== "number" || !Number.isInteger(raw.revision) || raw.revision < 0) {
		throw new Error("Érvénytelen revision számláló.");
	}
	const { courses, topics } = validateCoursesAndTopics(raw.courses, raw.topics, {
		allowOversizedNotes: options?.allowOversizedNotes,
		confidenceScale,
	});
	const result: ExamPlannerState = {
		version: EXAM_PLANNER_STATE_VERSION,
		revision: raw.revision,
		courses,
		topics,
	};
	if (raw.aiSettings !== undefined) {
		result.aiSettings = validateAiSettings(raw.aiSettings);
	}
	if (raw.proposals !== undefined) {
		if (!Array.isArray(raw.proposals)) {
			throw new Error("A proposals mező tömb kell legyen.");
		}
		const seenProposalIds = new Set<string>();
		const validatedProposals: TopicProgressProposal[] = [];
		for (const item of raw.proposals) {
			const proposal = validateProposalRecord(item, { confidenceScale });
			if (seenProposalIds.has(proposal.id)) {
				throw new Error(`Duplikált proposal azonosító: "${proposal.id}".`);
			}
			seenProposalIds.add(proposal.id);
			validatedProposals.push(proposal);
		}
		result.proposals = validatedProposals;
	}
	if (raw.pathConfigs !== undefined) {
		result.pathConfigs = validatePathConfigs(raw.pathConfigs);
	}
	if (raw.externalSessionLinks !== undefined) {
		result.externalSessionLinks = validateExternalSessionLinks(raw.externalSessionLinks);
	}
	if (raw.practiceSettings !== undefined) {
		result.practiceSettings = validatePracticeSettings(raw.practiceSettings);
	}
	if (raw.roadmapOverlay !== undefined) {
		result.roadmapOverlay = validateRoadmapOverlay(raw.roadmapOverlay);
	}
	if (raw.momentum !== undefined) {
		result.momentum = validateMomentumState(raw.momentum);
	}
	if (raw.courseMockSessions !== undefined) {
		const validatedMocks = validateCourseMockSessions(raw.courseMockSessions);
		if (validatedMocks !== undefined) {
			result.courseMockSessions = validatedMocks;
		}
	}
	if (raw.coldCheckSessions !== undefined) {
		const validatedColdChecks = validateColdCheckSessions(raw.coldCheckSessions);
		if (validatedColdChecks !== undefined) {
			const validCourseIds = new Set(courses.map((c) => c.id));
			const validTopicIds = new Set(topics.map((t) => t.id));
			const topicCourseById = new Map(topics.map((t) => [t.id, t.courseId]));
			const prunedColdChecks = pruneColdCheckSessionsForValidRefs(
				validatedColdChecks,
				validCourseIds,
				validTopicIds,
				topicCourseById,
			);
			if (prunedColdChecks !== undefined) {
				result.coldCheckSessions = prunedColdChecks;
			}
		}
	}
	let oversizedNoteCount = 0;
	for (const course of courses) {
		if (course.courseNotes !== undefined && course.courseNotes.length > MAX_COURSE_NOTES_LEN) {
			oversizedNoteCount += 1;
		}
	}
	for (const topic of topics) {
		if (topic.notes.length > MAX_TOPIC_NOTES_LEN) {
			oversizedNoteCount += 1;
		}
	}
	return { state: result, oversizedNoteCount, migratedFromVersion };
}

export function validateStateRecords(raw: unknown): ExamPlannerState {
	return validateStateRecordsDetailed(raw).state;
}

export function validateBackupPayload(rawJson: string): ExamPlannerBackupPayload {
	if (typeof rawJson !== "string") {
		throw new Error("A backup bemenet JSON szöveg kell legyen.");
	}
	if (Buffer.byteLength(rawJson, "utf8") > MAX_BACKUP_BYTES) {
		const limitMiB = Math.round(MAX_BACKUP_BYTES / (1024 * 1024));
		throw new Error(`A backup fájl meghaladja a ${limitMiB} MiB méretkorlátot.`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		throw new Error("A backup nem érvényes JSON formátumú.");
	}
	assertNoForbiddenKeys(parsed);
	if (!isPlainObject(parsed)) {
		throw new Error("A backup gyökere egyszerű JSON objektum kell legyen.");
	}
	if (parsed.format !== BACKUP_FORMAT) {
		throw new Error(`Ismeretlen backup formátum (elvárt: "${BACKUP_FORMAT}").`);
	}
	if (parsed.version !== 1 && parsed.version !== EXAM_PLANNER_STATE_VERSION) {
		throw new Error(`Nem támogatott backup verzió: ${String(parsed.version)}.`);
	}
	const confidenceScale: 5 | 10 = parsed.version === 1 ? 5 : 10;
	const exportedAt = validateIsoTimestamp(parsed.exportedAt, "exportedAt");
	const { courses, topics } = validateCoursesAndTopics(parsed.courses, parsed.topics, { confidenceScale });
	const payload: ExamPlannerBackupPayload = {
		format: BACKUP_FORMAT,
		version: EXAM_PLANNER_STATE_VERSION,
		exportedAt,
		courses,
		topics,
	};
	if (parsed.pathConfigs !== undefined) {
		payload.pathConfigs = validatePathConfigs(parsed.pathConfigs);
	}
	if (parsed.externalSessionLinks !== undefined) {
		payload.externalSessionLinks = validateExternalSessionLinks(parsed.externalSessionLinks);
	}
	if (parsed.practiceSettings !== undefined) {
		payload.practiceSettings = validatePracticeSettings(parsed.practiceSettings);
	}
	return payload;
}

export function createEmptyState(): ExamPlannerState {
	return {
		version: EXAM_PLANNER_STATE_VERSION,
		revision: 0,
		courses: [],
		topics: [],
	};
}

export function assertNotSymlinkDirectory(dirPath: string): void {
	const stat = fs.lstatSync(dirPath, { throwIfNoEntry: false });
	if (!stat) return;
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		throw new Error(`Symlink vagy nem-könyvtár adatkönyvtár elutasítva: ${dirPath}`);
	}
}

export function assertSafeChildFile(rootDir: string, filePath: string): void {
	const resolvedRoot = path.resolve(rootDir);
	const resolvedFile = path.resolve(filePath);
	const rel = path.relative(resolvedRoot, resolvedFile);
	if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
		throw new Error(`Könyvtáron kívüli fájlelérés elutasítva: ${filePath}`);
	}
	assertNotSymlinkDirectory(resolvedRoot);
	const stat = fs.lstatSync(resolvedFile, { throwIfNoEntry: false });
	if (!stat) return;
	if (stat.isSymbolicLink() || !stat.isFile()) {
		throw new Error(`Symlink vagy nem-fájl állapotútvonal elutasítva: ${filePath}`);
	}
}

export interface FileFingerprint {
	exists: boolean;
	size: number;
	mtimeMs: number;
	sha256: string;
}

export const TRANSIENT_IO_ERROR_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ENOENT"]);

export function isTransientIoError(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | null)?.code;
	return typeof code === "string" && TRANSIENT_IO_ERROR_CODES.has(code);
}

export function fingerprintFromBuffer(buf: Buffer, mtimeMs: number): FileFingerprint {
	return {
		exists: true,
		size: buf.byteLength,
		mtimeMs,
		sha256: createHash("sha256").update(buf).digest("hex"),
	};
}

export function missingFileFingerprint(): FileFingerprint {
	return { exists: false, size: 0, mtimeMs: 0, sha256: "" };
}

export function fingerprintsEqual(a: FileFingerprint, b: FileFingerprint): boolean {
	return a.exists === b.exists && a.sha256 === b.sha256;
}

export function computeFileFingerprint(dataDirectory: string, filePath: string, maxBytes?: number): FileFingerprint {
	assertNotSymlinkDirectory(dataDirectory);
	assertSafeChildFile(dataDirectory, filePath);
	const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
	if (!stat) {
		return missingFileFingerprint();
	}
	if (maxBytes !== undefined && stat.size > maxBytes) {
		throw new Error(`A fájl meghaladja a megengedett méretkorlátot (${stat.size} > ${maxBytes}).`);
	}
	const buf = fs.readFileSync(filePath);
	return fingerprintFromBuffer(buf, stat.mtimeMs);
}

export interface StoreLoadResult {
	state: ExamPlannerState;
	recoveryWarning: RecoveryWarning | null;
}

export type StoreReloadResult =
	| { changed: false }
	| { changed: true; result: StoreLoadResult }
	| { changed: true; error: string };

function buildOversizedNotesWarning(oversizedNoteCount: number): RecoveryWarning {
	return {
		corruptBackupFile: "",
		reason: `${oversizedNoteCount} tétel vagy tantárgy jegyzete meghaladja a szerkesztési limitet (tétel: ${MAX_TOPIC_NOTES_LEN}, tantárgy: ${MAX_COURSE_NOTES_LEN} karakter). A teljes tartalom érintetlenül betöltődött; a promptok automatikusan kivonatolják.`,
		recoveredAt: new Date().toISOString(),
	};
}

export function writeFileAtomicSync(dataDirectory: string, targetPath: string, serialized: string): void {
	assertSafeChildFile(dataDirectory, targetPath);
	const tmpPath = path.join(dataDirectory, `.exam-planner.${randomUUID()}.tmp`);
	assertSafeChildFile(dataDirectory, tmpPath);

	let fd: number | null = null;
	let renamed = false;
	try {
		fd = fs.openSync(tmpPath, "wx", 0o600);
		fs.writeFileSync(fd, serialized, "utf8");
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		fd = null;
		renameWithRetrySync(tmpPath, targetPath);
		renamed = true;
	} finally {
		if (fd !== null) {
			try {
				fs.closeSync(fd);
			} catch {
				// best-effort close
			}
		}
		if (!renamed) {
			try {
				fs.unlinkSync(tmpPath);
			} catch {
				// best-effort cleanup
			}
		}
	}
}

const STALE_TMP_MAX_AGE_MS = 5 * 60 * 1000;
const STALE_TEMP_FILE_RE = /^\.exam-planner\.[^/\\]+\.tmp$/;

/** Best-effort sweep of orphaned .exam-planner.*.tmp files older than maxAgeMs; never throws. */
export function sweepStaleTempFilesSync(
	dataDirectory: string,
	maxAgeMs = STALE_TMP_MAX_AGE_MS,
	nowMs = Date.now(),
): void {
	try {
		assertNotSymlinkDirectory(dataDirectory);
		const entries = fs.readdirSync(dataDirectory);
		for (const entry of entries) {
			if (!STALE_TEMP_FILE_RE.test(entry)) continue;
			const candidatePath = path.join(dataDirectory, entry);
			try {
				const stat = fs.lstatSync(candidatePath, { throwIfNoEntry: false });
				if (!stat || stat.isSymbolicLink() || !stat.isFile()) continue;
				if (nowMs - stat.mtimeMs < maxAgeMs) continue;
				fs.unlinkSync(candidatePath);
			} catch {
				// best-effort per-file sweep (ignore locked or already-removed temp files)
			}
		}
	} catch {
		// best-effort sweep (ignore missing directory or transient I/O errors)
	}
}

function mergeTopicNotes(existingNotes: string, noteAppend: string): string {
	const trimmedAppend = noteAppend.trim();
	if (!trimmedAppend) return existingNotes;
	const trimmedExisting = existingNotes.trimEnd();
	if (!trimmedExisting) return trimmedAppend;
	return `${trimmedExisting}\n\n${trimmedAppend}`;
}

export interface CompanionSyncResult {
	adopted: boolean;
	error?: string;
}

export interface ExamPlannerStoreOptions {
	signal?: AbortSignal;
	onStateChanged?: (revision: number) => void;
	syncCompanion?: () => CompanionSyncResult;
}

export interface CreateProposalInput {
	chatId: string;
	toolCallId: string;
	topicId: string;
	proposedStatus: TopicStatus;
	proposedConfidence: ConfidenceLevel;
	reason: string;
	noteAppend: string;
	linkCurrentSession: boolean;
	coldCheckOutcome?: ColdCheckOutcome;
	flashcardCandidates?: FlashcardCandidate[];
	practiceFocus?: string;
	mandatoryMinimumVerified?: boolean;
	deepeningDeferred?: boolean;
	clampedReason?: string;
}

export interface LinkColdCheckSessionInput {
	chatId: string;
	topicId: string;
	courseId: string;
	startedAt?: string;
	maxItems?: number;
	targetMinutes?: number;
	createdAt?: string;
}

export interface StoreTransaction {
	readonly state: ExamPlannerState;
	commit(nextState: ExamPlannerState, opts?: { emitStateChanged?: boolean }): ExamPlannerState;
	emitStateChanged(): void;
	rollbackCommit(prevState: ExamPlannerState): void;
	upsertCourse(input: Record<string, unknown>, todayIso: string): Course;
	setCourseLearningPace(courseId: unknown, learningPace: unknown, todayIso: string): Course;
	deleteCourse(
		idRaw: unknown,
		opts?: { collectValidTargetKeys?: (nextState: ExamPlannerState) => Set<string> },
	): string;
	upsertTopic(
		input: Record<string, unknown>,
		todayIso: string,
		opts?: { beforeUpdateCommit?: (prevState: ExamPlannerState) => MomentumPersistedState | undefined },
	): Topic;
	bulkAddTopics(courseIdRaw: unknown, text: unknown): Topic[];
	bulkAddTopicsStructured(courseIdRaw: unknown, items: unknown): Topic[];
	deleteTopic(
		idRaw: unknown,
		opts?: { collectValidTargetKeys?: (nextState: ExamPlannerState) => Set<string> },
	): string;
	linkTopicSession(topicIdRaw: unknown, chatIdRaw: unknown, todayIso: string): Topic;
	createProposal(req: CreateProposalInput): TopicProgressProposal;
	applyProposal(
		input: Record<string, unknown>,
		todayIso: string,
		opts?: { beforeCommit?: (prevState: ExamPlannerState) => MomentumPersistedState | undefined },
	): { proposal: TopicProgressProposal; idempotentNoOp: boolean };
	dismissProposal(proposalIdRaw: unknown): { proposal: TopicProgressProposal; idempotentNoOp: boolean };
	updatePracticeSettings(input: Record<string, unknown>): PracticeFsrsSettings;
	updatePathConfig(input: Record<string, unknown>, todayIso: string): PathOverlayConfig;
	linkCourseMockSession(input: Record<string, unknown>): CourseMockSessionLink;
	linkColdCheckSession(link: ColdCheckSessionLink | LinkColdCheckSessionInput): ColdCheckSessionLink;
	importBackup(
		input: { mode: unknown; rawJson: unknown },
		opts?: {
			collectValidTargetKeys?: (nextState: ExamPlannerState) => Set<string>;
			onParsedPayload?: (payload: ExamPlannerBackupPayload) => void;
		},
	): ExamPlannerState;
}

export function validatePlannerStateForSave(state: ExamPlannerState): {
	validated: ExamPlannerState;
	serialized: string;
} {
	const validated = validateStateRecordsDetailed(state, { allowOversizedNotes: true }).state;
	assertNoForbiddenKeys(validated);
	const serialized = JSON.stringify(validated, null, "\t") + "\n";
	return { validated, serialized };
}

export class ExamPlannerStore {
	readonly dataDirectory: string;
	readonly statePath: string;
	readonly backupPath: string;
	private readonly options: ExamPlannerStoreOptions;
	private lastFingerprint: FileFingerprint | null = null;
	private currentState: ExamPlannerState = createEmptyState();
	private recoveryWarning: RecoveryWarning | null = null;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(dataDirectory: string, options: ExamPlannerStoreOptions = {}) {
		this.dataDirectory = path.resolve(dataDirectory);
		this.statePath = path.join(this.dataDirectory, STATE_FILENAME);
		this.backupPath = path.join(this.dataDirectory, BACKUP_FILENAME);
		this.options = options;
	}

	getState(): ExamPlannerState {
		return this.currentState;
	}

	getRecoveryWarning(): RecoveryWarning | null {
		return this.recoveryWarning;
	}

	dismissRecoveryWarning(): void {
		this.recoveryWarning = null;
	}

	syncFromDisk(opts: { strictOnInvalid: boolean }): boolean {
		const stateReload = this.reloadIfChangedOnDisk();
		const companion = this.options.syncCompanion?.();

		let adoptedAny = false;
		if (stateReload.changed && "result" in stateReload) {
			this.currentState = stateReload.result.state;
			if (!this.recoveryWarning || this.recoveryWarning.corruptBackupFile === "") {
				this.recoveryWarning = stateReload.result.recoveryWarning;
			}
			adoptedAny = true;
		}
		if (companion?.adopted) {
			adoptedAny = true;
		}
		if (adoptedAny && !this.options.signal?.aborted) {
			this.options.onStateChanged?.(this.currentState.revision);
		}

		if (stateReload.changed && "error" in stateReload && opts.strictOnInvalid) {
			throw new Error(
				`Külső állapotfájl-változás nem olvasható biztonságosan, a mentés megszakítva: ${stateReload.error}`,
			);
		}
		if (companion?.error && opts.strictOnInvalid) {
			const prefix = companion.error.startsWith("Külső ")
				? ""
				: "Külső kérdésbank-változás nem olvasható biztonságosan, a mentés megszakítva: ";
			throw new Error(`${prefix}${companion.error}`);
		}
		return adoptedAny;
	}

	commit(nextState: ExamPlannerState, opts?: { emitStateChanged?: boolean }): ExamPlannerState {
		if (this.options.signal?.aborted) {
			throw new Error("A plugin deaktiválva lett, a mentés megszakítva.");
		}
		if (this.hasExternalDiskChange()) {
			throw new Error(
				"Külső módosítás észlelve az exam-planner.json fájlban a mentés előtt; a felülírás megszakítva.",
			);
		}
		this.save(nextState);
		this.currentState = nextState;
		if (opts?.emitStateChanged !== false) {
			this.options.onStateChanged?.(nextState.revision);
		}
		return nextState;
	}

	emitStateChanged(): void {
		if (!this.options.signal?.aborted) {
			this.options.onStateChanged?.(this.currentState.revision);
		}
	}

	rollbackCommit(prevState: ExamPlannerState): void {
		this.save(prevState);
		this.currentState = prevState;
	}

	transact<R>(fn: (tx: StoreTransaction) => R | Promise<R>): Promise<R> {
		const next = this.queue.then(async () => {
			if (this.options.signal?.aborted) {
				throw new Error("A plugin deaktiválva lett, a művelet megszakítva.");
			}
			this.syncFromDisk({ strictOnInvalid: true });
			const tx = this.createTransaction();
			return await fn(tx);
		});
		this.queue = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	private createTransaction(): StoreTransaction {
		const store = this;
		return {
			get state(): ExamPlannerState {
				return store.currentState;
			},
			commit(nextState: ExamPlannerState, opts?: { emitStateChanged?: boolean }): ExamPlannerState {
				return store.commit(nextState, opts);
			},
			emitStateChanged(): void {
				store.emitStateChanged();
			},
			rollbackCommit(prevState: ExamPlannerState): void {
				store.rollbackCommit(prevState);
			},
			upsertCourse(input: Record<string, unknown>, todayIso: string): Course {
				const state = store.currentState;
				const name = validateCourseName(input.name);
				const color = validateHexColor(input.color);
				if (!isValidCalendarDate(input.examDate)) {
					throw new Error("Érvénytelen vizsgadátum (valós YYYY-MM-DD szükséges).");
				}
				const dailyTarget =
					input.dailyTarget === undefined ? DEFAULT_DAILY_TARGET : validateDailyTarget(input.dailyTarget);

				const nowIso = new Date().toISOString();
				const existingId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : null;
				const hasCourseNotesInput = "courseNotes" in input;
				const parsedCourseNotes = hasCourseNotesInput ? validateCourseNotes(input.courseNotes) : undefined;
				const hasLearningDepthInput = "learningDepth" in input;
				const parsedLearningDepth = hasLearningDepthInput ? validateLearningDepth(input.learningDepth) : undefined;
				const hasLearningPaceInput = "learningPace" in input;
				const parsedLearningPace = hasLearningPaceInput ? validateLearningPace(input.learningPace) : undefined;
				const hasStrictGroundingInput = "strictGrounding" in input;
				const parsedStrictGrounding = hasStrictGroundingInput
					? validateStrictGrounding(input.strictGrounding)
					: undefined;
				const hasLinkedPathInput = "linkedPathId" in input;
				const parsedLinkedPathId = hasLinkedPathInput ? validateLinkedPathId(input.linkedPathId) : undefined;
				const hasAliasesInput = "subjectAliases" in input && input.subjectAliases !== undefined;
				const parsedAliases = hasAliasesInput ? validateSubjectAliases(input.subjectAliases) : undefined;

				if (parsedLinkedPathId) {
					const conflict = state.courses.find(
						(c) => c.id !== existingId && c.linkedPathId === parsedLinkedPathId,
					);
					if (conflict) {
						throw new Error(
							`Ez a Learning Path már össze van kapcsolva a(z) „${conflict.name}” tantárggyal.`,
						);
					}
				}

				let nextCourses: Course[];
				let savedCourse: Course;
				if (existingId) {
					const idx = state.courses.findIndex((c) => c.id === existingId);
					if (idx === -1) {
						throw new Error(`Nem található tantárgy: "${existingId}".`);
					}
					const prev = state.courses[idx]!;
					const bufferDays =
						input.bufferDays === undefined ? prev.bufferDays : validateBufferDays(input.bufferDays);
					const nextCourseNotes = hasCourseNotesInput ? parsedCourseNotes : prev.courseNotes;
					const nextLearningDepth = hasLearningDepthInput ? parsedLearningDepth : prev.learningDepth;
					const nextLearningPace = hasLearningPaceInput ? parsedLearningPace : prev.learningPace;
					const nextStrictGrounding = hasStrictGroundingInput ? parsedStrictGrounding : prev.strictGrounding;
					const nextLinkedPathId = hasLinkedPathInput ? parsedLinkedPathId : prev.linkedPathId;
					const nextAliases = hasAliasesInput ? parsedAliases : prev.subjectAliases;
					const updated: Course = {
						...prev,
						name,
						color,
						examDate: input.examDate,
						bufferDays,
						dailyTarget,
						updatedAt: nowIso,
					};
					if (nextCourseNotes !== undefined) {
						updated.courseNotes = nextCourseNotes;
					} else {
						delete updated.courseNotes;
					}
					if (nextLearningDepth !== undefined) {
						updated.learningDepth = nextLearningDepth;
					} else {
						delete updated.learningDepth;
					}
					if (nextLearningPace !== undefined) {
						updated.learningPace = nextLearningPace;
					} else {
						delete updated.learningPace;
					}
					if (nextStrictGrounding !== undefined) {
						updated.strictGrounding = nextStrictGrounding;
					} else {
						delete updated.strictGrounding;
					}
					if (nextLinkedPathId !== undefined) {
						updated.linkedPathId = nextLinkedPathId;
					} else {
						delete updated.linkedPathId;
					}
					if (nextAliases && nextAliases.length > 0) {
						updated.subjectAliases = nextAliases;
					} else {
						delete updated.subjectAliases;
					}
					nextCourses = [...state.courses];
					nextCourses[idx] = updated;
					savedCourse = updated;
				} else {
					if (state.courses.length >= MAX_COURSES) {
						throw new Error(`Elérted a maximális tantárgyszámot (${MAX_COURSES}).`);
					}
					const bufferDays =
						input.bufferDays === undefined
							? computeDefaultBufferDays(diffCalendarDays(todayIso, input.examDate))
							: validateBufferDays(input.bufferDays);
					const created: Course = {
						id: `course_${randomUUID()}`,
						name,
						color,
						examDate: input.examDate,
						bufferDays,
						dailyTarget,
						...(parsedCourseNotes !== undefined ? { courseNotes: parsedCourseNotes } : {}),
						...(parsedLearningDepth !== undefined ? { learningDepth: parsedLearningDepth } : {}),
						...(parsedLearningPace !== undefined ? { learningPace: parsedLearningPace } : {}),
						...(parsedStrictGrounding !== undefined ? { strictGrounding: parsedStrictGrounding } : {}),
						...(parsedLinkedPathId !== undefined ? { linkedPathId: parsedLinkedPathId } : {}),
						...(parsedAliases && parsedAliases.length > 0 ? { subjectAliases: parsedAliases } : {}),
						createdAt: nowIso,
						updatedAt: nowIso,
					};
					nextCourses = [...state.courses, created];
					savedCourse = created;
				}

				store.commit(withStatePreserved(state, { courses: nextCourses }));
				return savedCourse;
			},

			setCourseLearningPace(courseIdRaw: unknown, learningPaceRaw: unknown, _todayIso: string): Course {
				const state = store.currentState;
				if (typeof courseIdRaw !== "string" || !courseIdRaw.trim()) {
					throw new Error("Hiányzó tantárgy azonosító.");
				}
				const courseId = courseIdRaw.trim();
				const idx = state.courses.findIndex((c) => c.id === courseId);
				if (idx === -1) {
					throw new Error(`Nem található tantárgy: "${courseId}".`);
				}
				const parsedPace = validateLearningPace(learningPaceRaw);
				const prev = state.courses[idx]!;
				const updated: Course = {
					...prev,
					updatedAt: new Date().toISOString(),
				};
				if (parsedPace !== undefined) {
					updated.learningPace = parsedPace;
				} else {
					delete updated.learningPace;
				}
				const nextCourses = [...state.courses];
				nextCourses[idx] = updated;
				store.commit(withStatePreserved(state, { courses: nextCourses }));
				return updated;
			},

			deleteCourse(
				idRaw: unknown,
				opts?: { collectValidTargetKeys?: (nextState: ExamPlannerState) => Set<string> },
			): string {
				const state = store.currentState;
				if (typeof idRaw !== "string" || !idRaw.trim()) {
					throw new Error("Hiányzó tantárgy azonosító.");
				}
				const id = idRaw.trim();
				if (!state.courses.some((c) => c.id === id)) {
					throw new Error(`Nem található tantárgy: "${id}".`);
				}
				const nextCourses = state.courses.filter((c) => c.id !== id);
				const nextTopics = state.topics.filter((t) => t.courseId !== id);
				const nextState = buildPrunedStateAfterRefChange(
					state,
					{ courses: nextCourses, topics: nextTopics },
					{ collectValidTargetKeys: opts?.collectValidTargetKeys, pruneOverlay: true },
				);
				store.commit(nextState);
				return id;
			},

			upsertTopic(
				input: Record<string, unknown>,
				todayIso: string,
				opts?: { beforeUpdateCommit?: (prevState: ExamPlannerState) => MomentumPersistedState | undefined },
			): Topic {
				const state = store.currentState;
				if (typeof input.courseId !== "string" || !input.courseId.trim()) {
					throw new Error("Hiányzó courseId.");
				}
				const courseId = input.courseId.trim();
				if (!state.courses.some((c) => c.id === courseId)) {
					throw new Error(`Nem létező tantárgy hivatkozás: "${courseId}".`);
				}

				const title = validateTopicTitle(input.title);
				const existingId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : null;
				const nowIso = new Date().toISOString();

				let nextTopics: Topic[];
				let savedTopic: Topic;
				let seededMomentum: MomentumPersistedState | undefined;
				if (existingId) {
					const idx = state.topics.findIndex((t) => t.id === existingId);
					if (idx === -1) {
						throw new Error(`Nem található tétel: "${existingId}".`);
					}
					const prev = state.topics[idx]!;
					const status = input.status === undefined ? prev.status : validateTopicStatus(input.status);
					const confidence =
						input.confidence === undefined ? prev.confidence : validateConfidence(input.confidence);
					const notes = input.notes === undefined ? prev.notes : validateTopicNotes(input.notes);
					const order =
						input.order === undefined
							? prev.order
							: (() => {
									if (typeof input.order !== "number" || !Number.isInteger(input.order) || input.order < 0) {
										throw new Error("A tétel sorrendje nemnegatív egész szám legyen.");
									}
									return input.order;
								})();

					let lastReviewedAt = prev.lastReviewedAt;
					if (input.lastReviewedAt !== undefined) {
						if (input.lastReviewedAt === null || input.lastReviewedAt === "") {
							lastReviewedAt = null;
						} else if (isValidCalendarDate(input.lastReviewedAt)) {
							lastReviewedAt = input.lastReviewedAt;
						} else {
							throw new Error("Érvénytelen lastReviewedAt dátum.");
						}
					} else if (status !== prev.status && status !== "not_started") {
						lastReviewedAt = todayIso;
					}

					const linkedSessionIds =
						input.linkedSessionIds === undefined
							? prev.linkedSessionIds
							: validateIdArray(input.linkedSessionIds, "linkedSessionIds");
					const linkedNodeIds =
						input.linkedNodeIds === undefined
							? prev.linkedNodeIds
							: validateIdArray(input.linkedNodeIds, "linkedNodeIds");
					const sourceAnchors =
						input.sourceAnchors === undefined
							? prev.sourceAnchors
							: validateTopicSourceAnchors(input.sourceAnchors);
					const hasMandatoryMinimumInput = "mandatoryMinimum" in input;
					const nextMandatoryMinimum = hasMandatoryMinimumInput
						? validateTopicMandatoryMinimum(input.mandatoryMinimum)
						: prev.mandatoryMinimum;
					const hasDeepeningExtrasInput = "deepeningExtras" in input;
					const nextDeepeningExtras = hasDeepeningExtrasInput
						? validateTopicDeepeningExtras(input.deepeningExtras)
						: prev.deepeningExtras;
					const hasDeepeningDeferredInput = "deepeningDeferred" in input;
					let nextDeepeningDeferred = prev.deepeningDeferred;
					if (hasDeepeningDeferredInput) {
						if (input.deepeningDeferred === undefined || input.deepeningDeferred === null) {
							nextDeepeningDeferred = undefined;
						} else if (typeof input.deepeningDeferred === "boolean") {
							nextDeepeningDeferred = input.deepeningDeferred ? true : undefined;
						} else {
							throw new Error("Topic deepeningDeferred must be a boolean.");
						}
					}

					const updated: Topic = {
						...prev,
						courseId,
						order,
						title,
						status,
						confidence,
						notes,
						lastReviewedAt,
						linkedSessionIds,
						linkedNodeIds,
						...(sourceAnchors !== undefined ? { sourceAnchors } : {}),
						updatedAt: nowIso,
					};
					if (nextMandatoryMinimum !== undefined) {
						updated.mandatoryMinimum = nextMandatoryMinimum;
					} else {
						delete updated.mandatoryMinimum;
					}
					if (nextDeepeningExtras !== undefined) {
						updated.deepeningExtras = nextDeepeningExtras;
					} else {
						delete updated.deepeningExtras;
					}
					if (nextDeepeningDeferred === true) {
						updated.deepeningDeferred = true;
					} else {
						delete updated.deepeningDeferred;
					}
					seededMomentum = opts?.beforeUpdateCommit?.(state);
					nextTopics = [...state.topics];
					nextTopics[idx] = updated;
					savedTopic = updated;
				} else {
					if (state.topics.length >= MAX_TOPICS) {
						throw new Error(`Elérted a maximális tételszámot (${MAX_TOPICS}).`);
					}
					const courseTopics = state.topics.filter((t) => t.courseId === courseId);
					const maxOrder = courseTopics.reduce((acc, t) => Math.max(acc, t.order), -1);
					const order =
						input.order === undefined
							? maxOrder + 1
							: (() => {
									if (typeof input.order !== "number" || !Number.isInteger(input.order) || input.order < 0) {
										throw new Error("A tétel sorrendje nemnegatív egész szám legyen.");
									}
									return input.order;
								})();
					const status = input.status === undefined ? "not_started" : validateTopicStatus(input.status);
					const confidence = input.confidence === undefined ? 1 : validateConfidence(input.confidence);
					const notes = input.notes === undefined ? "" : validateTopicNotes(input.notes);
					let lastReviewedAt: string | null = null;
					if (input.lastReviewedAt !== undefined && input.lastReviewedAt !== null && input.lastReviewedAt !== "") {
						if (!isValidCalendarDate(input.lastReviewedAt)) {
							throw new Error("Érvénytelen lastReviewedAt dátum.");
						}
						lastReviewedAt = input.lastReviewedAt;
					} else if (status !== "not_started") {
						lastReviewedAt = todayIso;
					}
					const linkedSessionIds =
						input.linkedSessionIds === undefined
							? []
							: validateIdArray(input.linkedSessionIds, "linkedSessionIds");
					const linkedNodeIds =
						input.linkedNodeIds === undefined ? [] : validateIdArray(input.linkedNodeIds, "linkedNodeIds");
					const sourceAnchors =
						input.sourceAnchors === undefined ? undefined : validateTopicSourceAnchors(input.sourceAnchors);
					const mandatoryMinimum = validateTopicMandatoryMinimum(input.mandatoryMinimum);
					const deepeningExtras = validateTopicDeepeningExtras(input.deepeningExtras);
					let deepeningDeferred: true | undefined;
					if (input.deepeningDeferred !== undefined && input.deepeningDeferred !== null) {
						if (typeof input.deepeningDeferred !== "boolean") {
							throw new Error("Topic deepeningDeferred must be a boolean.");
						}
						if (input.deepeningDeferred) {
							deepeningDeferred = true;
						}
					}

					const created: Topic = {
						id: `topic_${randomUUID()}`,
						courseId,
						order,
						title,
						status,
						confidence,
						notes,
						lastReviewedAt,
						linkedSessionIds,
						linkedNodeIds,
						...(sourceAnchors !== undefined ? { sourceAnchors } : {}),
						...(mandatoryMinimum !== undefined ? { mandatoryMinimum } : {}),
						...(deepeningExtras !== undefined ? { deepeningExtras } : {}),
						...(deepeningDeferred === true ? { deepeningDeferred: true } : {}),
						createdAt: nowIso,
						updatedAt: nowIso,
					};
					nextTopics = [...state.topics, created];
					savedTopic = created;
				}

				store.commit(
					withStatePreserved(state, {
						topics: nextTopics,
						...(seededMomentum ? { momentum: seededMomentum } : {}),
					}),
				);
				return savedTopic;
			},

			bulkAddTopics(courseIdRaw: unknown, text: unknown): Topic[] {
				const state = store.currentState;
				if (typeof courseIdRaw !== "string" || !courseIdRaw.trim()) {
					throw new Error("Hiányzó courseId.");
				}
				const courseId = courseIdRaw.trim();
				if (!state.courses.some((c) => c.id === courseId)) {
					throw new Error(`Nem létező tantárgy hivatkozás: "${courseId}".`);
				}
				const titles = parseBulkTopicLines(text as string);
				if (titles.length === 0) {
					throw new Error("Nem található egyetlen hozzáadható tétel sem a megadott szövegben.");
				}
				if (state.topics.length + titles.length > MAX_TOPICS) {
					throw new Error(
						`Túl sok tétel keletkezne (${state.topics.length + titles.length} > ${MAX_TOPICS}).`,
					);
				}

				const maxOrder = state.topics
					.filter((t) => t.courseId === courseId)
					.reduce((acc, t) => Math.max(acc, t.order), -1);
				const nowIso = new Date().toISOString();

				const created: Topic[] = titles.map((title, idx) => ({
					id: `topic_${randomUUID()}`,
					courseId,
					order: maxOrder + 1 + idx,
					title,
					status: "not_started",
					confidence: 1,
					notes: "",
					lastReviewedAt: null,
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: nowIso,
					updatedAt: nowIso,
				}));

				store.commit(withStatePreserved(state, { topics: [...state.topics, ...created] }));
				return created;
			},

			bulkAddTopicsStructured(courseIdRaw: unknown, items: unknown): Topic[] {
				const state = store.currentState;
				if (typeof courseIdRaw !== "string" || !courseIdRaw.trim()) {
					throw new Error("Hiányzó courseId.");
				}
				const courseId = courseIdRaw.trim();
				if (!state.courses.some((c) => c.id === courseId)) {
					throw new Error(`Nem létező tantárgy hivatkozás: "${courseId}".`);
				}
				if (!Array.isArray(items) || items.length === 0) {
					throw new Error("Legalább egy hozzáadható tétel szükséges.");
				}
				if (items.length > MAX_SYLLABUS_IMPORT_TOPICS) {
					throw new Error(`Egyszerre legfeljebb ${MAX_SYLLABUS_IMPORT_TOPICS} tétel menthető.`);
				}
				if (state.topics.length + items.length > MAX_TOPICS) {
					throw new Error(
						`Túl sok tétel keletkezne (${state.topics.length + items.length} > ${MAX_TOPICS}).`,
					);
				}

				const validatedItems: Array<{ title: string; notes: string }> = [];
				for (const item of items) {
					if (!isPlainObject(item)) {
						throw new Error("Minden importált tétel objektum kell legyen ({ title, notes? }).");
					}
					const title = validateTopicTitle(item.title);
					const notes = item.notes === undefined ? "" : validateTopicNotes(item.notes);
					validatedItems.push({ title, notes });
				}

				const maxOrder = state.topics
					.filter((t) => t.courseId === courseId)
					.reduce((acc, t) => Math.max(acc, t.order), -1);
				const nowIso = new Date().toISOString();

				const created: Topic[] = validatedItems.map((item, idx) => ({
					id: `topic_${randomUUID()}`,
					courseId,
					order: maxOrder + 1 + idx,
					title: item.title,
					status: "not_started",
					confidence: 1,
					notes: item.notes,
					lastReviewedAt: null,
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: nowIso,
					updatedAt: nowIso,
				}));

				store.commit(withStatePreserved(state, { topics: [...state.topics, ...created] }));
				return created;
			},

			deleteTopic(
				idRaw: unknown,
				opts?: { collectValidTargetKeys?: (nextState: ExamPlannerState) => Set<string> },
			): string {
				const state = store.currentState;
				if (typeof idRaw !== "string" || !idRaw.trim()) {
					throw new Error("Hiányzó tétel azonosító.");
				}
				const id = idRaw.trim();
				if (!state.topics.some((t) => t.id === id)) {
					throw new Error(`Nem található tétel: "${id}".`);
				}
				const nextTopics = state.topics.filter((t) => t.id !== id);
				const nextState = buildPrunedStateAfterRefChange(
					state,
					{ topics: nextTopics },
					{ collectValidTargetKeys: opts?.collectValidTargetKeys, pruneOverlay: true },
				);
				store.commit(nextState);
				return id;
			},

			linkTopicSession(topicIdRaw: unknown, chatIdRaw: unknown, todayIso: string): Topic {
				const state = store.currentState;
				if (typeof topicIdRaw !== "string" || !topicIdRaw.trim()) {
					throw new Error("Hiányzó topicId.");
				}
				if (typeof chatIdRaw !== "string" || !chatIdRaw.trim() || chatIdRaw.trim().length > 200) {
					throw new Error("Érvénytelen chatId.");
				}
				const topicId = topicIdRaw.trim();
				const chatId = chatIdRaw.trim();
				const idx = state.topics.findIndex((t) => t.id === topicId);
				if (idx === -1) {
					throw new Error(`Nem található tétel: "${topicId}".`);
				}
				const prev = state.topics[idx]!;
				const aiSettings = resolveAiSettings(state);
				const linkedSessionIds = prev.linkedSessionIds.includes(chatId)
					? prev.linkedSessionIds
					: [...prev.linkedSessionIds, chatId];

				const shouldAutoStart = aiSettings.autoStatusOnLaunch && prev.status === "not_started";
				const updated: Topic = {
					...prev,
					linkedSessionIds,
					status: shouldAutoStart ? "in_progress" : prev.status,
					lastReviewedAt: shouldAutoStart ? todayIso : prev.lastReviewedAt,
					updatedAt: new Date().toISOString(),
				};

				const nextTopics = [...state.topics];
				nextTopics[idx] = updated;
				store.commit(withStatePreserved(state, { topics: nextTopics }));
				return updated;
			},

			createProposal(req: CreateProposalInput): TopicProgressProposal {
				const state = store.currentState;
				const topic = state.topics.find((t) => t.id === req.topicId);
				if (!topic) {
					throw new Error(`Nem található tétel: "${req.topicId}".`);
				}
				const course = state.courses.find((c) => c.id === topic.courseId);
				if (!course) {
					throw new Error(`Nem található a tételhez tartozó tantárgy: "${topic.courseId}".`);
				}
				const proposedStatus = validateTopicStatus(req.proposedStatus);
				const proposedConfidence = validateConfidence(req.proposedConfidence);
				const reason = validateProposalReason(req.reason);
				const noteAppend = validateProposalNoteAppend(req.noteAppend);
				const coldCheckOutcome =
					req.coldCheckOutcome !== undefined ? validateColdCheckOutcome(req.coldCheckOutcome) : undefined;
				const flashcardCandidates =
					req.flashcardCandidates !== undefined
						? sanitizeFlashcardCandidates(req.flashcardCandidates)
						: undefined;
				const practiceFocus = sanitizeOptionalBoundedText(req.practiceFocus, MAX_PROPOSAL_PRACTICE_FOCUS_LEN);
				const clampedReason = sanitizeOptionalBoundedText(req.clampedReason, MAX_PROPOSAL_CLAMPED_REASON_LEN);
				const mandatoryMinimumVerified =
					typeof req.mandatoryMinimumVerified === "boolean" ? req.mandatoryMinimumVerified : undefined;
				const deepeningDeferred =
					typeof req.deepeningDeferred === "boolean" ? req.deepeningDeferred : undefined;
				const nowIso = new Date().toISOString();

				const proposal: TopicProgressProposal = {
					id: `prop_${randomUUID()}`,
					status: "pending",
					chatId: req.chatId,
					toolCallId: req.toolCallId,
					topicId: topic.id,
					courseId: course.id,
					topicTitleSnapshot: topic.title,
					courseNameSnapshot: course.name,
					beforeStatus: topic.status,
					beforeConfidence: topic.confidence,
					proposedStatus,
					proposedConfidence,
					noteAppend,
					reason,
					linkCurrentSession: Boolean(req.linkCurrentSession),
					...(coldCheckOutcome !== undefined ? { coldCheckOutcome } : {}),
					...(flashcardCandidates !== undefined ? { flashcardCandidates } : {}),
					...(practiceFocus !== undefined ? { practiceFocus } : {}),
					...(mandatoryMinimumVerified !== undefined ? { mandatoryMinimumVerified } : {}),
					...(deepeningDeferred !== undefined ? { deepeningDeferred } : {}),
					...(clampedReason !== undefined ? { clampedReason } : {}),
					createdAt: nowIso,
					updatedAt: nowIso,
				};

				const superseded = (state.proposals ?? []).map((p) =>
					p.status === "pending" && p.chatId === req.chatId && p.topicId === topic.id
						? { ...p, status: "dismissed" as const, updatedAt: nowIso }
						: p,
				);
				const activeTopicIds = new Set(state.topics.map((t) => t.id));
				const nextProposals = pruneProposals([...superseded, proposal], activeTopicIds);
				store.commit(withStatePreserved(state, { proposals: nextProposals }));
				return proposal;
			},

			applyProposal(
				input: Record<string, unknown>,
				todayIso: string,
				opts?: { beforeCommit?: (prevState: ExamPlannerState) => MomentumPersistedState | undefined },
			): { proposal: TopicProgressProposal; idempotentNoOp: boolean } {
				const state = store.currentState;
				if (typeof input.proposalId !== "string" || !input.proposalId.trim()) {
					throw new Error("Hiányzó proposalId.");
				}
				const proposalId = input.proposalId.trim();
				const proposals = state.proposals ?? [];
				const propIdx = proposals.findIndex((p) => p.id === proposalId);
				if (propIdx === -1) {
					throw new Error(`Nem található javaslat: "${proposalId}".`);
				}
				const proposal = proposals[propIdx]!;

				if (proposal.status === "applied") {
					return { proposal, idempotentNoOp: true };
				}
				if (proposal.status === "dismissed") {
					throw new Error("Ez a javaslat már elvetett (dismissed), ezért nem alkalmazható.");
				}

				const topicIdx = state.topics.findIndex((t) => t.id === proposal.topicId);
				if (topicIdx === -1) {
					throw new Error("A javaslathoz tartozó tétel már nem létezik.");
				}
				const prevTopic = state.topics[topicIdx]!;

				const targetStatus =
					input.status !== undefined ? validateTopicStatus(input.status) : proposal.proposedStatus;
				const targetConfidence =
					input.confidence !== undefined ? validateConfidence(input.confidence) : proposal.proposedConfidence;
				const rawNoteAppend =
					input.noteAppend !== undefined
						? validateProposalNoteAppend(input.noteAppend)
						: proposal.noteAppend;
				const linkCurrentSession =
					input.linkCurrentSession !== undefined
						? Boolean(input.linkCurrentSession)
						: proposal.linkCurrentSession;

				const mergedNotes = mergeTopicNotes(prevTopic.notes, rawNoteAppend);
				validateTopicNotes(mergedNotes);

				const isCourseMockChat = Boolean(state.courseMockSessions?.[proposal.chatId]);
				const isColdCheckChat = Boolean(state.coldCheckSessions?.[proposal.chatId]);
				const linkedSessionIds =
					linkCurrentSession &&
					!isCourseMockChat &&
					!isColdCheckChat &&
					!prevTopic.linkedSessionIds.includes(proposal.chatId)
						? [...prevTopic.linkedSessionIds, proposal.chatId]
						: prevTopic.linkedSessionIds;

				const nowIso = new Date().toISOString();
				const updatedTopic: Topic = {
					...prevTopic,
					status: targetStatus,
					confidence: targetConfidence,
					notes: mergedNotes,
					lastReviewedAt: targetStatus !== "not_started" ? todayIso : prevTopic.lastReviewedAt,
					linkedSessionIds,
					updatedAt: nowIso,
				};
				if (proposal.deepeningDeferred === false || targetConfidence >= 8) {
					delete updatedTopic.deepeningDeferred;
				} else if (proposal.deepeningDeferred === true) {
					updatedTopic.deepeningDeferred = true;
				}

				const updatedProposal: TopicProgressProposal = {
					...proposal,
					status: "applied",
					appliedStatus: targetStatus,
					appliedConfidence: targetConfidence,
					updatedAt: nowIso,
				};

				const seededMomentum = opts?.beforeCommit?.(state);

				const nextTopics = [...state.topics];
				nextTopics[topicIdx] = updatedTopic;
				const nextProposals = [...proposals];
				nextProposals[propIdx] = updatedProposal;

				store.commit(
					withStatePreserved(state, {
						topics: nextTopics,
						proposals: pruneProposals(nextProposals, new Set(nextTopics.map((t) => t.id))),
						...(seededMomentum ? { momentum: seededMomentum } : {}),
					}),
				);
				return { proposal: updatedProposal, idempotentNoOp: false };
			},

			dismissProposal(proposalIdRaw: unknown): { proposal: TopicProgressProposal; idempotentNoOp: boolean } {
				const state = store.currentState;
				if (typeof proposalIdRaw !== "string" || !proposalIdRaw.trim()) {
					throw new Error("Hiányzó proposalId.");
				}
				const proposalId = proposalIdRaw.trim();
				const proposals = state.proposals ?? [];
				const propIdx = proposals.findIndex((p) => p.id === proposalId);
				if (propIdx === -1) {
					throw new Error(`Nem található javaslat: "${proposalId}".`);
				}
				const proposal = proposals[propIdx]!;
				if (proposal.status === "applied") {
					throw new Error("A már jóváhagyott javaslat nem vethető el.");
				}
				if (proposal.status === "dismissed") {
					return { proposal, idempotentNoOp: true };
				}

				const updatedProposal: TopicProgressProposal = {
					...proposal,
					status: "dismissed",
					updatedAt: new Date().toISOString(),
				};
				const nextProposals = [...proposals];
				nextProposals[propIdx] = updatedProposal;
				store.commit(
					withStatePreserved(state, {
						proposals: pruneProposals(nextProposals, new Set(state.topics.map((t) => t.id))),
					}),
				);
				return { proposal: updatedProposal, idempotentNoOp: false };
			},

			updatePracticeSettings(input: Record<string, unknown>): PracticeFsrsSettings {
				const state = store.currentState;
				const current = resolvePracticeSettings(state);
				const nextDailyColdCheckCap =
					input.dailyColdCheckCap !== undefined
						? input.dailyColdCheckCap
						: state.practiceSettings?.dailyColdCheckCap;
				const validated = validatePracticeSettings({
					dailyPracticeCap: input.dailyPracticeCap ?? current.dailyPracticeCap,
					targetRetention: input.targetRetention ?? current.targetRetention,
					dayStartHour: input.dayStartHour ?? current.dayStartHour,
					...(nextDailyColdCheckCap !== undefined ? { dailyColdCheckCap: nextDailyColdCheckCap } : {}),
				});
				store.commit(withStatePreserved(state, { practiceSettings: validated }));
				return validated;
			},

			updatePathConfig(input: Record<string, unknown>, todayIso: string): PathOverlayConfig {
				const state = store.currentState;
				if (typeof input.pathId !== "string" || !input.pathId.trim() || input.pathId.trim().length > 128) {
					throw new Error("Érvénytelen pathId.");
				}
				const pathId = input.pathId.trim();
				const existingMap = state.pathConfigs ?? {};
				const prev = existingMap[pathId];
				if (!prev && Object.keys(existingMap).length >= MAX_PATH_CONFIGS) {
					throw new Error(`Elérted a maximális Learning Path konfigurációszámot (${MAX_PATH_CONFIGS}).`);
				}

				const examDate =
					input.examDate === undefined
						? (prev?.examDate ?? null)
						: input.examDate === null || input.examDate === ""
							? null
							: input.examDate;
				const bufferDays =
					input.bufferDays === undefined
						? (prev?.bufferDays ??
							resolveDefaultBufferDaysForExamDate(typeof examDate === "string" ? examDate : null, todayIso))
						: input.bufferDays;
				const dailyTarget =
					input.dailyTarget === undefined ? (prev?.dailyTarget ?? DEFAULT_DAILY_TARGET) : input.dailyTarget;
				const hidden = input.hidden === undefined ? (prev?.hidden ?? false) : input.hidden;
				const color = input.color === undefined ? prev?.color : input.color;

				const validated = validatePathOverlayConfig({
					examDate,
					bufferDays,
					dailyTarget,
					hidden,
					...(color !== undefined ? { color } : {}),
				});

				const nextPathConfigs: Record<string, PathOverlayConfig> = {
					...existingMap,
					[pathId]: validated,
				};
				store.commit(withStatePreserved(state, { pathConfigs: nextPathConfigs }));
				return validated;
			},

			linkCourseMockSession(input: Record<string, unknown>): CourseMockSessionLink {
				const state = store.currentState;
				if (typeof input.courseId !== "string" || !input.courseId.trim()) {
					throw new Error("Hiányzó courseId.");
				}
				const courseId = input.courseId.trim();
				if (!state.courses.some((c) => c.id === courseId)) {
					throw new Error(`Nem található tantárgy: "${courseId}".`);
				}
				if (typeof input.chatId !== "string" || !input.chatId.trim() || input.chatId.trim().length > 200) {
					throw new Error("Érvénytelen chatId.");
				}
				const chatId = input.chatId.trim();
				if (isForbiddenKey(chatId)) {
					throw new Error("Tiltott chatId kulcs.");
				}
				if (!Array.isArray(input.topicIds) || input.topicIds.some((id) => typeof id !== "string")) {
					throw new Error("A topicIds mező szöveges tétel-azonosítók tömbje kell legyen.");
				}
				const validCourseTopicIds = new Set(
					state.topics.filter((t) => t.courseId === courseId).map((t) => t.id),
				);
				const dedupedTopicIds: string[] = [];
				const seenTopicIds = new Set<string>();
				for (const rawTid of input.topicIds as string[]) {
					const tid = rawTid.trim();
					if (!tid || !validCourseTopicIds.has(tid)) {
						throw new Error(`Érvénytelen vagy más tantárgyhoz tartozó tétel: "${rawTid}".`);
					}
					if (!seenTopicIds.has(tid)) {
						seenTopicIds.add(tid);
						dedupedTopicIds.push(tid);
					}
				}
				if (dedupedTopicIds.length === 0) {
					throw new Error("Legalább 1 érvényes tételt meg kell adni a topicIds listában.");
				}
				if (input.mode !== "learner" && input.mode !== "strict") {
					throw new Error('Érvénytelen mode (elvárt: "learner" vagy "strict").');
				}
				if (input.questionCount !== 5 && input.questionCount !== 8 && input.questionCount !== 12) {
					throw new Error("Érvénytelen questionCount (elvárt: 5, 8 vagy 12).");
				}
				if (
					input.mistakeWindow !== "active_14d" &&
					input.mistakeWindow !== "active_only" &&
					input.mistakeWindow !== "off"
				) {
					throw new Error('Érvénytelen mistakeWindow (elvárt: "active_14d", "active_only" vagy "off").');
				}

				const link: CourseMockSessionLink = {
					chatId,
					courseId,
					topicIds: dedupedTopicIds,
					mode: input.mode,
					questionCount: input.questionCount,
					mistakeWindow: input.mistakeWindow,
					createdAt: new Date().toISOString(),
				};
				const merged: Record<string, CourseMockSessionLink> = {
					...(state.courseMockSessions ?? {}),
					[chatId]: link,
				};
				const pruned = pruneCourseMockSessions(merged, MAX_COURSE_MOCK_SESSIONS);
				store.commit(withStatePreserved(state, { courseMockSessions: pruned ?? null }));
				return link;
			},

			linkColdCheckSession(input: ColdCheckSessionLink | LinkColdCheckSessionInput): ColdCheckSessionLink {
				const state = store.currentState;
				const nowIso = new Date().toISOString();
				const validated = validateColdCheckSessionLink({
					chatId: input.chatId,
					topicId: input.topicId,
					courseId: input.courseId,
					startedAt: input.startedAt ?? nowIso,
					maxItems: input.maxItems ?? COLD_CHECK_DEFAULT_MAX_ITEMS,
					targetMinutes: input.targetMinutes ?? COLD_CHECK_DEFAULT_TARGET_MINUTES,
					createdAt: input.createdAt ?? nowIso,
				});
				if (!state.courses.some((c) => c.id === validated.courseId)) {
					throw new Error(`Course not found: "${validated.courseId}".`);
				}
				const topic = state.topics.find((t) => t.id === validated.topicId);
				if (!topic || topic.courseId !== validated.courseId) {
					throw new Error(`Topic not found in course "${validated.courseId}": "${validated.topicId}".`);
				}
				const merged: Record<string, ColdCheckSessionLink> = {
					...(state.coldCheckSessions ?? {}),
					[validated.chatId]: validated,
				};
				const pruned = pruneColdCheckSessions(merged, MAX_COLD_CHECK_SESSIONS);
				store.commit(withStatePreserved(state, { coldCheckSessions: pruned ?? null }));
				return validated;
			},

			importBackup(
				input: { mode: unknown; rawJson: unknown },
				opts?: {
					collectValidTargetKeys?: (nextState: ExamPlannerState) => Set<string>;
					onParsedPayload?: (payload: ExamPlannerBackupPayload) => void;
				},
			): ExamPlannerState {
				const state = store.currentState;
				const mode = input.mode;
				if (mode !== "replace" && mode !== "merge") {
					throw new Error('Érvénytelen import mód (elvárt: "replace" vagy "merge").');
				}
				if (typeof input.rawJson !== "string") {
					throw new Error("Hiányzó rawJson backup tartalom.");
				}

				const payload = validateBackupPayload(input.rawJson);

				let nextCourses: Course[];
				let nextTopics: Topic[];
				let nextPathConfigs: Record<string, PathOverlayConfig> | undefined;
				let nextExternalLinks: Record<string, string[]> | undefined;
				const nextPracticeSettings = payload.practiceSettings ?? state.practiceSettings;

				if (mode === "replace") {
					nextCourses = payload.courses;
					nextTopics = payload.topics;
					nextPathConfigs = payload.pathConfigs ?? state.pathConfigs;
					nextExternalLinks = payload.externalSessionLinks ?? state.externalSessionLinks;
				} else {
					const courseMap = new Map<string, Course>();
					for (const c of state.courses) courseMap.set(c.id, c);
					for (const c of payload.courses) courseMap.set(c.id, c);

					const topicMap = new Map<string, Topic>();
					for (const t of state.topics) topicMap.set(t.id, t);
					for (const t of payload.topics) topicMap.set(t.id, t);

					nextCourses = [...courseMap.values()];
					nextTopics = [...topicMap.values()];

					if (nextCourses.length > MAX_COURSES) {
						throw new Error(
							`Az összevont tantárgyszám meghaladja a plafont (${nextCourses.length} > ${MAX_COURSES}).`,
						);
					}
					if (nextTopics.length > MAX_TOPICS) {
						throw new Error(
							`Az összevont tételszám meghaladja a plafont (${nextTopics.length} > ${MAX_TOPICS}).`,
						);
					}
					validateCoursesAndTopics(nextCourses, nextTopics, { allowOversizedNotes: true });

					if (state.pathConfigs !== undefined || payload.pathConfigs !== undefined) {
						const mergedPaths: Record<string, PathOverlayConfig> = {
							...(state.pathConfigs ?? {}),
							...(payload.pathConfigs ?? {}),
						};
						if (Object.keys(mergedPaths).length > MAX_PATH_CONFIGS) {
							throw new Error(`Az összevont pathConfigs meghaladja a plafont (${MAX_PATH_CONFIGS}).`);
						}
						nextPathConfigs = mergedPaths;
					}

					if (state.externalSessionLinks !== undefined || payload.externalSessionLinks !== undefined) {
						const mergedLinks: Record<string, string[]> = { ...(state.externalSessionLinks ?? {}) };
						for (const [key, ids] of Object.entries(payload.externalSessionLinks ?? {})) {
							const seen = new Set<string>(mergedLinks[key] ?? []);
							for (const id of ids) seen.add(id);
							mergedLinks[key] = [...seen].slice(-MAX_EXTERNAL_SESSION_LINKS_PER_KEY);
						}
						if (Object.keys(mergedLinks).length > MAX_EXTERNAL_LINK_KEYS) {
							throw new Error(`Az összevont externalSessionLinks meghaladja a plafont (${MAX_EXTERNAL_LINK_KEYS}).`);
						}
						nextExternalLinks = mergedLinks;
					}
				}

				const nextState = buildPrunedStateAfterRefChange(
					state,
					{
						courses: nextCourses,
						topics: nextTopics,
						...(nextPathConfigs !== undefined ? { pathConfigs: nextPathConfigs } : {}),
						...(nextExternalLinks !== undefined ? { externalSessionLinks: nextExternalLinks } : {}),
						...(nextPracticeSettings !== undefined ? { practiceSettings: nextPracticeSettings } : {}),
					},
					{
						collectValidTargetKeys: mode === "replace" ? opts?.collectValidTargetKeys : undefined,
						pruneOverlay: mode === "replace",
					},
				);
				opts?.onParsedPayload?.(payload);
				return store.commit(nextState);
			},
		};
	}

	getLastFingerprint(): FileFingerprint | null {
		return this.lastFingerprint ? { ...this.lastFingerprint } : null;
	}

	hasExternalDiskChange(): boolean {
		if (!this.lastFingerprint) return false;
		try {
			const current = computeFileFingerprint(this.dataDirectory, this.statePath);
			return !fingerprintsEqual(this.lastFingerprint, current);
		} catch {
			return true;
		}
	}

	reloadIfChangedOnDisk(): StoreReloadResult {
		let stat: fs.Stats | undefined;
		let rawBuf: Buffer;
		let nextFp: FileFingerprint;
		try {
			assertNotSymlinkDirectory(this.dataDirectory);
			assertSafeChildFile(this.dataDirectory, this.statePath);
			stat = fs.lstatSync(this.statePath, { throwIfNoEntry: false });
			if (!stat) {
				if (!this.lastFingerprint || !this.lastFingerprint.exists) {
					return { changed: false };
				}
				return {
					changed: true,
					error: "Az exam-planner.json fájl külsőleg törölve lett a lemezről.",
				};
			}
			rawBuf = fs.readFileSync(this.statePath);
			nextFp = fingerprintFromBuffer(rawBuf, stat.mtimeMs);
		} catch (error) {
			if (isTransientIoError(error)) {
				return {
					changed: true,
					error:
						error instanceof Error
							? `Átmeneti lemezolvasási hiba (exam-planner.json): ${error.message}`
							: "Átmeneti lemezolvasási hiba (exam-planner.json).",
				};
			}
			throw error;
		}

		if (this.lastFingerprint && fingerprintsEqual(this.lastFingerprint, nextFp)) {
			return { changed: false };
		}

		const rawText = rawBuf.toString("utf8");
		let parsed: unknown;
		try {
			parsed = JSON.parse(rawText);
		} catch (error) {
			return {
				changed: true,
				error: error instanceof Error ? `Hibás JSON: ${error.message}` : "Hibás JSON szintaxis.",
			};
		}

		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const rawVersion = (parsed as Record<string, unknown>).version;
			if (typeof rawVersion === "number" && rawVersion > EXAM_PLANNER_STATE_VERSION) {
				return {
					changed: true,
					error: `Az adatfájl újabb verziójú (version: ${String(rawVersion)}), mint amit ez a plugin támogat (v${EXAM_PLANNER_STATE_VERSION}).`,
				};
			}
		}

		try {
			assertNoForbiddenKeys(parsed);
			const detailed = validateStateRecordsDetailed(parsed, { allowOversizedNotes: true });
			this.lastFingerprint = nextFp;
			const recoveryWarning =
				detailed.oversizedNoteCount > 0 ? buildOversizedNotesWarning(detailed.oversizedNoteCount) : null;
			return {
				changed: true,
				result: { state: detailed.state, recoveryWarning },
			};
		} catch (error) {
			return {
				changed: true,
				error: error instanceof Error ? error.message : "Érvénytelen adatstruktúra.",
			};
		}
	}

	load(): StoreLoadResult {
		assertNotSymlinkDirectory(this.dataDirectory);
		assertSafeChildFile(this.dataDirectory, this.statePath);

		const stat = fs.lstatSync(this.statePath, { throwIfNoEntry: false });
		if (!stat) {
			sweepStaleTempFilesSync(this.dataDirectory);
			const empty = createEmptyState();
			this.lastFingerprint = missingFileFingerprint();
			this.currentState = empty;
			this.recoveryWarning = null;
			return { state: empty, recoveryWarning: null };
		}

		const rawBuf = fs.readFileSync(this.statePath);
		const rawText = rawBuf.toString("utf8");
		let parsed: unknown;
		try {
			parsed = JSON.parse(rawText);
		} catch (error) {
			return this.recoverCorruptFile(
				error instanceof Error ? `Hibás JSON: ${error.message}` : "Hibás JSON szintaxis.",
			);
		}

		// KÜLÖN ÁG: version > 2 esetén fail-closed throw, 0 írás és 0 átnevezés!
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const rawVersion = (parsed as Record<string, unknown>).version;
			if (typeof rawVersion === "number" && rawVersion > EXAM_PLANNER_STATE_VERSION) {
				throw new Error(
					`Az adatfájl újabb verziójú (version: ${String(rawVersion)}), mint amit ez a plugin támogat (v${EXAM_PLANNER_STATE_VERSION}). Frissítsd a plugint; az adatfájl érintetlen maradt.`,
				);
			}
		}

		let detailed: ValidateStateDetailedResult;
		try {
			assertNoForbiddenKeys(parsed);
			detailed = validateStateRecordsDetailed(parsed, { allowOversizedNotes: true });
		} catch (error) {
			return this.recoverCorruptFile(
				error instanceof Error ? error.message : "Érvénytelen adatstruktúra.",
			);
		}

		// A v1->v2 egyszeri mentés SZIGORÚAN a recoverCorruptFile try/catch-en KÍVÜL fut,
		// így I/O vagy symlink hiba esetén fail-closed propagál 0 .corrupt-* karanténnal.
		if (detailed.migratedFromVersion === 1) {
			const v1BackupPath = path.join(this.dataDirectory, "exam-planner.v1-backup.json");
			assertSafeChildFile(this.dataDirectory, v1BackupPath);
			if (!fs.lstatSync(v1BackupPath, { throwIfNoEntry: false })) {
				writeFileAtomicSync(this.dataDirectory, v1BackupPath, rawText);
			}
			this.save(detailed.state);
		} else {
			this.lastFingerprint = fingerprintFromBuffer(rawBuf, stat.mtimeMs);
		}

		const recoveryWarning =
			detailed.oversizedNoteCount > 0 ? buildOversizedNotesWarning(detailed.oversizedNoteCount) : null;
		this.currentState = detailed.state;
		this.recoveryWarning = recoveryWarning;
		sweepStaleTempFilesSync(this.dataDirectory);
		return { state: detailed.state, recoveryWarning };
	}

	private tryLoadLastKnownGoodBackup(): ExamPlannerState | null {
		assertSafeChildFile(this.dataDirectory, this.backupPath);
		const bakStat = fs.lstatSync(this.backupPath, { throwIfNoEntry: false });
		if (!bakStat) return null;

		const rawBak = fs.readFileSync(this.backupPath, "utf8");
		let parsed: unknown;
		try {
			parsed = JSON.parse(rawBak);
		} catch {
			return null;
		}
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const rawVersion = (parsed as Record<string, unknown>).version;
			if (typeof rawVersion === "number" && rawVersion > EXAM_PLANNER_STATE_VERSION) {
				throw new Error(
					`A biztonsági .bak fájl újabb verziójú (version: ${String(rawVersion)}), mint amit ez a plugin támogat (v${EXAM_PLANNER_STATE_VERSION}).`,
				);
			}
		}
		try {
			assertNoForbiddenKeys(parsed);
			return validateStateRecordsDetailed(parsed, { allowOversizedNotes: true }).state;
		} catch {
			return null;
		}
	}

	private recoverCorruptFile(reason: string): StoreLoadResult {
		const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
		const shortId = randomUUID().slice(0, 8);
		const backupName = `exam-planner.corrupt-${timestamp}-${shortId}.json`;
		const corruptPath = path.join(this.dataDirectory, backupName);

		assertSafeChildFile(this.dataDirectory, this.statePath);
		assertSafeChildFile(this.dataDirectory, corruptPath);

		renameWithRetrySync(this.statePath, corruptPath);

		const restoredFromBak = this.tryLoadLastKnownGoodBackup();
		if (restoredFromBak) {
			this.save(restoredFromBak);
			const recoveryWarning: RecoveryWarning = {
				corruptBackupFile: backupName,
				reason: `${reason} (Visszaállítva a biztonsági .bak másolatból.)`,
				recoveredAt: new Date().toISOString(),
			};
			this.currentState = restoredFromBak;
			this.recoveryWarning = recoveryWarning;
			return {
				state: restoredFromBak,
				recoveryWarning,
			};
		}

		const fresh = createEmptyState();
		this.save(fresh);
		const recoveryWarning: RecoveryWarning = {
			corruptBackupFile: backupName,
			reason,
			recoveredAt: new Date().toISOString(),
		};
		this.currentState = fresh;
		this.recoveryWarning = recoveryWarning;
		return {
			state: fresh,
			recoveryWarning,
		};
	}

	save(state: ExamPlannerState): void {
		const { serialized } = validatePlannerStateForSave(state);
		assertNotSymlinkDirectory(this.dataDirectory);
		fs.mkdirSync(this.dataDirectory, { recursive: true });
		assertNotSymlinkDirectory(this.dataDirectory);
		assertSafeChildFile(this.dataDirectory, this.statePath);
		assertSafeChildFile(this.dataDirectory, this.backupPath);

		// 1. Ha van meglévő érvényes főfájl, mentsük előbb .bak-ba a csere alatti biztonságért
		const existingStat = fs.lstatSync(this.statePath, { throwIfNoEntry: false });
		if (existingStat) {
			try {
				const prevRaw = fs.readFileSync(this.statePath, "utf8");
				const prevParsed = JSON.parse(prevRaw);
				assertNoForbiddenKeys(prevParsed);
				validateStateRecordsDetailed(prevParsed, { allowOversizedNotes: true });
				writeFileAtomicSync(this.dataDirectory, this.backupPath, prevRaw);
			} catch {
				// Ha az előző főfájl sérült volt, ne írjuk felül vele a jó .bak-ot
			}
		}

		// 2. Atomi csere a főfájlra
		writeFileAtomicSync(this.dataDirectory, this.statePath, serialized);

		// 3. Sikeres mentés után a .bak is tartsa a legfrissebb last-known-good állapotot
		writeFileAtomicSync(this.dataDirectory, this.backupPath, serialized);

		// 4. Fingerprint frissítés szigorúan a .bak írás SIKERE után
		const savedStat = fs.lstatSync(this.statePath, { throwIfNoEntry: false });
		this.lastFingerprint = fingerprintFromBuffer(Buffer.from(serialized, "utf8"), savedStat?.mtimeMs ?? Date.now());
		sweepStaleTempFilesSync(this.dataDirectory);
	}
}
