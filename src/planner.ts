import { getConfidenceEntry } from "./confidence.ts";
export {
	PDF_FIGURE_INDEX_CONTEXT_MAX_ENTRIES,
	PDF_FIGURE_INDEX_PROMPT_MAX_CHARS,
	buildCompactPdfPreview,
	extractPdfFigureIndexEntries,
	formatCompactPdfFigureIndex,
	isAtlasOrFigurePdfTitle,
	isGenericPdfHeading,
	type FormatCompactPdfFigureIndexOptions,
	type PdfFigureIndexEntry,
	type PdfFigureIndexSectionInput,
	type PdfFigureIndexSourceInput,
	type PdfFigureIndexVisionFigureInput,
	type PdfFigureIndexVisionPageInput,
	type PdfSourceCompactPreview,
} from "./pdf-figure-index.ts";
import {
	CROSS_TOPIC_OVERLAP_MAX_CHARS,
	CROSS_TOPIC_OVERLAP_MAX_ITEMS,
	DEFAULT_BUFFER_DAYS,
	LAUNCH_COURSE_NOTES_BUDGET,
	LAUNCH_TOPIC_NOTES_BUDGET,
	MAX_MISTAKE_AVOID_CHARS,
	MAX_MISTAKE_CAUSE_CHARS,
	MAX_MISTAKE_CONCEPT_CHARS,
	MAX_MISTAKE_SUBJECT_CHARS,
	MAX_MISTAKE_WHY_CHARS,
	MAX_PROPOSAL_REASON_LEN,
	MAX_SESSION_TITLE_LEN,
	MAX_TOPIC_TITLE_LEN,
	SINGLE_TOPIC_MISTAKES_MAX_CHARS,
	SINGLE_TOPIC_MISTAKES_MAX_ENTRIES,
	type CompactMistakeContextItem,
	type ConfidenceLevel,
	type Course,
	type CourseLearningDepth,
	type CourseMetrics,
	type CourseSourceRef,
	type FormatSavedMistakesOptions,
	type OverBudgetCourseInfo,
	type OverBudgetTopicInfo,
	type PaceStatus,
	type PracticeTopicProjection,
	type SavedMistakeInput,
	type SourceAnchor,
	type TodayFocusItem,
	type Topic,
	type TopicExamFocusSummary,
	type TopicStatus,
} from "./types.ts";

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export interface ParsedCalendarDate {
	year: number;
	month: number;
	day: number;
	utcMs: number;
}

export function parseCalendarDate(iso: unknown): ParsedCalendarDate | null {
	if (typeof iso !== "string") return null;
	const match = ISO_DATE_RE.exec(iso);
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;

	const utcMs = Date.UTC(year, month - 1, day);
	const roundTrip = new Date(utcMs);
	if (
		roundTrip.getUTCFullYear() !== year ||
		roundTrip.getUTCMonth() !== month - 1 ||
		roundTrip.getUTCDate() !== day
	) {
		return null;
	}
	return { year, month, day, utcMs };
}

export function isValidCalendarDate(iso: unknown): iso is string {
	return parseCalendarDate(iso) !== null;
}

export function diffCalendarDays(fromIso: string, toIso: string): number {
	const from = parseCalendarDate(fromIso);
	const to = parseCalendarDate(toIso);
	if (!from || !to) {
		throw new Error(`Érvénytelen naptári dátum: "${fromIso}" -> "${toIso}"`);
	}
	return Math.round((to.utcMs - from.utcMs) / MS_PER_DAY);
}

/** Lokális naptári YYYY-MM-DD (SOHA nem használ toISOString()-et!). */
export function localTodayIso(now: Date = new Date()): string {
	const year = String(now.getFullYear()).padStart(4, "0");
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

/** Kliens todayIso validálása: hiányzó esetén localTodayIso() fallback, hibás esetén tiszta hiba. */
export function resolveTodayIso(clientTodayIso: unknown, now: Date = new Date()): string {
	if (clientTodayIso === undefined || clientTodayIso === null || clientTodayIso === "") {
		return localTodayIso(now);
	}
	if (!isValidCalendarDate(clientTodayIso)) {
		throw new Error("Érvénytelen todayIso dátumformátum (valós YYYY-MM-DD szükséges).");
	}
	return clientTodayIso;
}

/** Adaptív alapértelmezett puffernapok a vizsgáig hátralévő napokból: <=0 -> 0, különben min(3, floor(daysLeft / 4)). */
export function computeDefaultBufferDays(daysLeft: number): number {
	if (!Number.isFinite(daysLeft) || daysLeft <= 0) return 0;
	return Math.min(DEFAULT_BUFFER_DAYS, Math.floor(daysLeft / 4));
}

/** Vizsgadátumból számított adaptív alapértelmezett puffernap; hiányzó/érvénytelen dátumnál DEFAULT_BUFFER_DAYS (3). */
export function resolveDefaultBufferDaysForExamDate(
	examDate: string | null | undefined,
	todayIso: string,
): number {
	if (!examDate || !isValidCalendarDate(examDate)) {
		return DEFAULT_BUFFER_DAYS;
	}
	return computeDefaultBufferDays(diffCalendarDays(todayIso, examDate));
}

export interface AdaptiveBufferInputLike {
	value: string;
	addEventListener(
		type: string,
		listener: () => void,
		options?: { signal?: AbortSignal },
	): void;
}

export interface BindAdaptiveBufferOptions {
	todayIso: string;
	editingBufferDays?: number;
	signal?: AbortSignal;
}

/**
 * Kurzus-űrlap adaptív bufferDays UI-állapotgép:
 * - Meglévő kurzus szerkesztésekor (`editingBufferDays !== undefined`): megőrzi a mentett értéket és kézinek tekinti.
 * - Új kurzusnál: követi a `dateInput` változásait, amíg a felhasználó kézzel bele nem ír a `bufferInput`-ba.
 */
export function bindAdaptiveBufferDaysInputs(
	dateInput: AdaptiveBufferInputLike,
	bufferInput: AdaptiveBufferInputLike,
	options: BindAdaptiveBufferOptions,
): void {
	let bufferManuallyEdited = options.editingBufferDays !== undefined;
	if (options.editingBufferDays !== undefined) {
		bufferInput.value = String(options.editingBufferDays);
	} else {
		bufferInput.value = String(resolveDefaultBufferDaysForExamDate(dateInput.value, options.todayIso));
	}

	const listenerOpts = options.signal ? { signal: options.signal } : undefined;
	const markManual = () => {
		bufferManuallyEdited = true;
	};
	bufferInput.addEventListener("input", markManual, listenerOpts);
	bufferInput.addEventListener("change", markManual, listenerOpts);
	const syncFromDate = () => {
		if (bufferManuallyEdited) return;
		bufferInput.value = String(resolveDefaultBufferDaysForExamDate(dateInput.value, options.todayIso));
	};
	dateInput.addEventListener("input", syncFromDate, listenerOpts);
	dateInput.addEventListener("change", syncFromDate, listenerOpts);
}

export function calculateCourseMetrics(
	course: Course,
	courseTopics: readonly Topic[],
	todayIso: string,
	gpsHint?: { marginDays?: number | null },
): CourseMetrics {
	const daysUntilExam = diffCalendarDays(todayIso, course.examDate);
	const totalTopics = courseTopics.length;

	let understoodTopics = 0;
	let inProgressTopics = 0;
	let needsReviewTopics = 0;
	let notStartedTopics = 0;
	let confidenceSum = 0;

	for (const topic of courseTopics) {
		confidenceSum += topic.confidence;
		switch (topic.status) {
			case "understood":
				understoodTopics += 1;
				break;
			case "in_progress":
				inProgressTopics += 1;
				break;
			case "needs_review":
				needsReviewTopics += 1;
				break;
			case "not_started":
				notStartedTopics += 1;
				break;
		}
	}

	const remainingTopics = totalTopics - understoodTopics;
	const progressPct = totalTopics === 0 ? 0 : Math.round((understoodTopics / totalTopics) * 100);
	const averageConfidence = totalTopics === 0 ? 0 : Math.round((confidenceSum / totalTopics) * 10) / 10;

	let paceStatus: PaceStatus;
	let dailyQuota: number;
	let inBufferWindow: boolean;
	let effectiveStudyDays: number;

	if (totalTopics === 0) {
		paceStatus = "empty";
		dailyQuota = 0;
		inBufferWindow = false;
		effectiveStudyDays = Math.max(0, daysUntilExam - course.bufferDays);
	} else if (remainingTopics === 0) {
		paceStatus = "done";
		dailyQuota = 0;
		inBufferWindow = false;
		effectiveStudyDays = Math.max(0, daysUntilExam - course.bufferDays);
	} else if (daysUntilExam < 0) {
		paceStatus = "expired";
		effectiveStudyDays = 0;
		dailyQuota = remainingTopics;
		inBufferWindow = false;
	} else if (daysUntilExam === 0) {
		paceStatus = "urgent";
		effectiveStudyDays = 0;
		dailyQuota = remainingTopics;
		inBufferWindow = true;
	} else {
		const studyRaw = daysUntilExam - course.bufferDays;
		inBufferWindow = studyRaw <= 0;
		effectiveStudyDays = studyRaw > 0 ? studyRaw : daysUntilExam;
		dailyQuota = Math.ceil(remainingTopics / effectiveStudyDays);
		if (course.dailyTarget === 0) {
			if (gpsHint && typeof gpsHint.marginDays === "number" && Number.isFinite(gpsHint.marginDays)) {
				if (inBufferWindow || gpsHint.marginDays < -course.bufferDays) {
					paceStatus = "urgent";
				} else if (gpsHint.marginDays < 2) {
					paceStatus = "behind";
				} else {
					paceStatus = "on_track";
				}
			} else {
				const refTarget = 2;
				if (inBufferWindow || dailyQuota > refTarget * 1.5) {
					paceStatus = "urgent";
				} else if (dailyQuota > refTarget) {
					paceStatus = "behind";
				} else {
					paceStatus = "on_track";
				}
			}
		} else if (inBufferWindow || dailyQuota > course.dailyTarget * 1.5) {
			paceStatus = "urgent";
		} else if (dailyQuota > course.dailyTarget) {
			paceStatus = "behind";
		} else {
			paceStatus = "on_track";
		}
	}

	return {
		courseId: course.id,
		totalTopics,
		understoodTopics,
		inProgressTopics,
		needsReviewTopics,
		notStartedTopics,
		remainingTopics,
		progressPct,
		daysUntilExam,
		effectiveStudyDays,
		dailyQuota,
		inBufferWindow,
		paceStatus,
		averageConfidence,
	};
}

const PACE_PRIORITY: Record<PaceStatus, number> = {
	urgent: 0,
	behind: 1,
	on_track: 2,
	expired: 3,
	done: 4,
	empty: 5,
};

const TOPIC_PRIORITY: Record<TopicStatus, number> = {
	needs_review: 0,
	in_progress: 1,
	not_started: 2,
	understood: 3,
};

export function buildTodayFocus(
	courses: readonly Course[],
	topics: readonly Topic[],
	metricsByCourse: Record<string, CourseMetrics>,
): TodayFocusItem[] {
	const topicsByCourse = new Map<string, Topic[]>();
	for (const topic of topics) {
		let list = topicsByCourse.get(topic.courseId);
		if (!list) {
			list = [];
			topicsByCourse.set(topic.courseId, list);
		}
		list.push(topic);
	}

	const activeCourses = courses
		.map((course) => ({ course, metrics: metricsByCourse[course.id] }))
		.filter(
			(entry): entry is { course: Course; metrics: CourseMetrics } =>
				entry.metrics !== undefined && entry.metrics.remainingTopics > 0 && entry.metrics.daysUntilExam >= 0,
		)
		.sort((a, b) => {
			const paceDiff = PACE_PRIORITY[a.metrics.paceStatus] - PACE_PRIORITY[b.metrics.paceStatus];
			if (paceDiff !== 0) return paceDiff;
			const daysDiff = a.metrics.daysUntilExam - b.metrics.daysUntilExam;
			if (daysDiff !== 0) return daysDiff;
			return a.course.name.localeCompare(b.course.name, "hu");
		});

	const focus: TodayFocusItem[] = [];
	for (const { course, metrics } of activeCourses) {
		const remaining = (topicsByCourse.get(course.id) ?? [])
			.filter((t) => t.status !== "understood")
			.sort((a, b) => {
				const statusDiff = TOPIC_PRIORITY[a.status] - TOPIC_PRIORITY[b.status];
				if (statusDiff !== 0) return statusDiff;
				if (a.status === "needs_review" || a.status === "in_progress") {
					const confDiff = a.confidence - b.confidence;
					if (confDiff !== 0) return confDiff;
				}
				return a.order - b.order;
			});

		const quota = Math.max(0, metrics.dailyQuota);
		for (const topic of remaining.slice(0, quota)) {
			focus.push({
				courseId: course.id,
				courseName: course.name,
				courseColor: course.color,
				examDate: course.examDate,
				daysUntilExam: metrics.daysUntilExam,
				paceStatus: metrics.paceStatus,
				topic,
			});
		}
	}
	return focus;
}

export function parseBulkTopicLines(text: string): string[] {
	if (typeof text !== "string") {
		throw new Error("A tételsor szöveges bemenetet vár.");
	}
	const result: string[] = [];
	for (const rawLine of text.split(/\r?\n/)) {
		const cleaned = rawLine.trim().replace(/^[-•*]\s+/, "").trim();
		if (!cleaned) continue;
		if (cleaned.length > MAX_TOPIC_TITLE_LEN) {
			throw new Error(`Egy tétel címe túl hosszú (max. ${MAX_TOPIC_TITLE_LEN} karakter): "${cleaned.slice(0, 40)}..."`);
		}
		result.push(cleaned);
	}
	return result;
}

const STATUS_LABEL_HU: Record<TopicStatus, string> = {
	not_started: "Nincs elkezdve",
	in_progress: "Folyamatban",
	understood: "Értem",
	needs_review: "Ismétlendő",
};

function safeSlicePrefix(text: string, end: number): string {
	let safeEnd = Math.max(0, Math.min(end, text.length));
	if (safeEnd > 0 && safeEnd < text.length) {
		const lastCode = text.charCodeAt(safeEnd - 1);
		if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
			safeEnd -= 1;
		}
	}
	return text.slice(0, safeEnd);
}

export function truncateCleanAtBoundary(text: string, maxLen: number, suffix = "..."): string {
	const trimmed = text.trim();
	if (maxLen <= 0) return "";
	if (trimmed.length <= maxLen) return trimmed;
	if (maxLen <= suffix.length) return safeSlicePrefix(trimmed, maxLen);
	const limit = maxLen - suffix.length;
	const candidate = safeSlicePrefix(trimmed, limit);
	const lastBreak = Math.max(candidate.lastIndexOf("\n"), candidate.lastIndexOf(" "));
	const cut =
		lastBreak >= Math.floor(limit * 0.6)
			? safeSlicePrefix(candidate, lastBreak).trimEnd()
			: candidate.trimEnd();
	return cut + suffix;
}

export interface FormattedTopicNotesWithDepthBudget {
	text: string;
	truncated: boolean;
	totalSourceChars: number;
	overBudget: boolean;
}

const MANDATORY_MINIMUM_SECTION_HEADER =
	"[Kötelező vizsgaminimum — belső tutor-útmutató; a belső mezőneveket soha ne idézd a tanulónak]\n";
const TOPIC_NOTES_SECTION_HEADER = "[Tételjegyzetek]\n";
const DEEPENING_EXTRAS_SECTION_HEADER = "[Mélyítő kiegészítések]\n";
const DEEPENING_DEFERRED_HINT_CORE_TEACH =
	"[Mélyítő kiegészítések: opcionális mélyítő anyag elérhető az exam_planner_get_context hívással; az 1. napon elhalasztható, amíg a kötelező alapgerinc biztos nem lesz.]";
const DEEPENING_DEFERRED_HINT_ALREADY_DEFERRED =
	"[Mélyítő kiegészítések: az 1. napi alapgerinc javára elhalasztva; opcionális mélyítő anyag elérhető az exam_planner_get_context hívással, ha az alapgerinc már biztos.]";

function formatLaunchNotesSuffix(topicId?: string): string {
	const cleanTopicId = typeof topicId === "string" ? topicId.trim() : "";
	return cleanTopicId
		? `\n[truncated; call exam_planner_get_context(scope:"topic", topicId:"${cleanTopicId}")]`
		: "\n[truncated; call exam_planner_get_context]";
}

export function formatLaunchNotes(
	raw: string,
	maxLen = LAUNCH_TOPIC_NOTES_BUDGET,
	topicId?: string,
): string {
	return truncateCleanAtBoundary(raw, maxLen, formatLaunchNotesSuffix(topicId));
}

function formatTopicNotesWithDepthBudgetInternal(
	topic: Pick<Topic, "notes" | "mandatoryMinimum" | "deepeningExtras" | "deepeningDeferred"> & { id?: string },
	learningDepth: CourseLearningDepth,
	mode: "teach" | "practice" | "cold_check" = "teach",
	budget = LAUNCH_TOPIC_NOTES_BUDGET,
): FormattedTopicNotesWithDepthBudget & { unclippedRenderedChars: number } {
	const maxBudget = Math.max(0, Math.floor(budget));
	const rawNotes = typeof topic.notes === "string" ? topic.notes : "";
	const trimmedNotes = rawNotes.trim();
	const trimmedMandatory = typeof topic.mandatoryMinimum === "string" ? topic.mandatoryMinimum.trim() : "";
	const trimmedDeepening = typeof topic.deepeningExtras === "string" ? topic.deepeningExtras.trim() : "";
	const topicId = typeof topic.id === "string" ? topic.id : undefined;

	// Zero-regression fast path: when mandatoryMinimum and deepeningExtras are both absent,
	// behave bit-for-bit identically to formatLaunchNotes(topic.notes, maxBudget, topicId).
	if (!trimmedMandatory && !trimmedDeepening) {
		const text = formatLaunchNotes(rawNotes, maxBudget, topicId);
		const totalSourceChars = trimmedNotes.length;
		const overBudget = totalSourceChars > maxBudget;
		return {
			text,
			truncated: overBudget,
			totalSourceChars,
			overBudget,
			unclippedRenderedChars: totalSourceChars,
		};
	}

	const hasMandatory = trimmedMandatory.length > 0;
	const hasNotes = trimmedNotes.length > 0;
	const hasDeepening = trimmedDeepening.length > 0;
	const deferDeepeningInPrompt = hasDeepening && learningDepth === "core" && mode === "teach";
	const includeFullDeepening = hasDeepening && !deferDeepeningInPrompt;

	const totalSourceChars =
		trimmedMandatory.length + trimmedNotes.length + (includeFullDeepening ? trimmedDeepening.length : 0);

	const deferredHintLine = topic.deepeningDeferred
		? DEEPENING_DEFERRED_HINT_ALREADY_DEFERRED
		: DEEPENING_DEFERRED_HINT_CORE_TEACH;

	// Compute unclipped rendered length for accurate over-budget length reporting.
	const unclippedParts: number[] = [];
	if (hasMandatory) unclippedParts.push(MANDATORY_MINIMUM_SECTION_HEADER.length + trimmedMandatory.length);
	if (hasNotes) unclippedParts.push(TOPIC_NOTES_SECTION_HEADER.length + trimmedNotes.length);
	if (deferDeepeningInPrompt) unclippedParts.push(deferredHintLine.length);
	else if (includeFullDeepening) unclippedParts.push(DEEPENING_EXTRAS_SECTION_HEADER.length + trimmedDeepening.length);
	const unclippedRenderedChars =
		unclippedParts.reduce((sum, len) => sum + len, 0) + Math.max(0, unclippedParts.length - 1) * 2;

	const parts: string[] = [];
	let usedLen = 0;
	let truncated = false;

	// Priority 1: mandatoryMinimum — NEVER truncated.
	if (hasMandatory) {
		const mandatoryBlock = MANDATORY_MINIMUM_SECTION_HEADER + trimmedMandatory;
		parts.push(mandatoryBlock);
		usedLen = mandatoryBlock.length;
	}

	// Reserve space for the 1-line deferred deepening hint in core+teach so it fits within budget.
	const deferredSepLen = parts.length > 0 || hasNotes ? 2 : 0;
	const deferredReserve = deferDeepeningInPrompt ? deferredSepLen + deferredHintLine.length : 0;

	// Priority 2: topic.notes — receives remaining budget, cleanly truncated via formatLaunchNotes if needed.
	if (hasNotes) {
		const sepLen = parts.length > 0 ? 2 : 0;
		const availForNotesBody = maxBudget - usedLen - deferredReserve - sepLen - TOPIC_NOTES_SECTION_HEADER.length;
		if (trimmedNotes.length <= availForNotesBody) {
			const notesBlock = TOPIC_NOTES_SECTION_HEADER + trimmedNotes;
			parts.push(notesBlock);
			usedLen += sepLen + notesBlock.length;
		} else if (availForNotesBody > 0) {
			const clippedNotes = formatLaunchNotes(trimmedNotes, availForNotesBody, topicId);
			if (clippedNotes) {
				const notesBlock = TOPIC_NOTES_SECTION_HEADER + clippedNotes;
				parts.push(notesBlock);
				usedLen += sepLen + notesBlock.length;
			}
			truncated = true;
		} else {
			truncated = true;
		}
	}

	// Priority 3: deepeningExtras — deferred 1-line note in core+teach; included in remaining budget otherwise.
	if (deferDeepeningInPrompt) {
		const sepLen = parts.length > 0 ? 2 : 0;
		if (parts.length === 0 || usedLen + sepLen + deferredHintLine.length <= maxBudget) {
			parts.push(deferredHintLine);
			usedLen += sepLen + deferredHintLine.length;
		}
	} else if (includeFullDeepening) {
		const sepLen = parts.length > 0 ? 2 : 0;
		const availForDeepeningBody = maxBudget - usedLen - sepLen - DEEPENING_EXTRAS_SECTION_HEADER.length;
		if (trimmedDeepening.length <= availForDeepeningBody) {
			const deepBlock = DEEPENING_EXTRAS_SECTION_HEADER + trimmedDeepening;
			parts.push(deepBlock);
			usedLen += sepLen + deepBlock.length;
		} else {
			const minUsefulClipLen = formatLaunchNotesSuffix(topicId).length + 20;
			if (availForDeepeningBody >= minUsefulClipLen) {
				const clippedDeep = formatLaunchNotes(trimmedDeepening, availForDeepeningBody, topicId);
				if (clippedDeep) {
					const deepBlock = DEEPENING_EXTRAS_SECTION_HEADER + clippedDeep;
					parts.push(deepBlock);
					usedLen += sepLen + deepBlock.length;
				}
			}
			truncated = true;
		}
	}

	const text = parts.join("\n\n");
	const overBudget = totalSourceChars > maxBudget || truncated;
	return {
		text,
		truncated,
		totalSourceChars,
		overBudget,
		unclippedRenderedChars,
	};
}

export function formatTopicNotesWithDepthBudget(
	topic: Pick<Topic, "notes" | "mandatoryMinimum" | "deepeningExtras" | "deepeningDeferred"> & { id?: string },
	learningDepth: CourseLearningDepth,
	mode: "teach" | "practice" | "cold_check" = "teach",
): FormattedTopicNotesWithDepthBudget {
	const { text, truncated, totalSourceChars, overBudget } = formatTopicNotesWithDepthBudgetInternal(
		topic,
		learningDepth,
		mode,
		LAUNCH_TOPIC_NOTES_BUDGET,
	);
	return { text, truncated, totalSourceChars, overBudget };
}

export function formatLaunchCourseNotes(raw: string, maxLen = LAUNCH_COURSE_NOTES_BUDGET): string {
	return truncateCleanAtBoundary(raw, maxLen, '\n[truncated; call exam_planner_get_context(scope:"course")]');
}

export interface OverBudgetNotesReport {
	overBudgetTopics: OverBudgetTopicInfo[];
	overBudgetCourses: OverBudgetCourseInfo[];
}

export function collectOverBudgetNotes(
	courses: ReadonlyArray<{ id: string; name: string; courseNotes?: string; learningDepth?: CourseLearningDepth }>,
	topics: ReadonlyArray<{
		id: string;
		title: string;
		notes: string;
		courseId?: string;
		mandatoryMinimum?: string;
		deepeningExtras?: string;
		deepeningDeferred?: boolean;
	}>,
	opts?: {
		topicBudget?: number;
		courseBudget?: number;
		learningDepth?: CourseLearningDepth;
		mode?: "teach" | "practice" | "cold_check";
	},
): OverBudgetNotesReport {
	const topicBudget = opts?.topicBudget ?? LAUNCH_TOPIC_NOTES_BUDGET;
	const courseBudget = opts?.courseBudget ?? LAUNCH_COURSE_NOTES_BUDGET;
	const mode = opts?.mode ?? "teach";
	const overBudgetCourses: OverBudgetCourseInfo[] = [];
	const overBudgetTopics: OverBudgetTopicInfo[] = [];
	const depthByCourseId = new Map<string, CourseLearningDepth>();

	for (const c of courses) {
		if (c.learningDepth) {
			depthByCourseId.set(c.id, c.learningDepth);
		}
		const len = typeof c.courseNotes === "string" ? c.courseNotes.trim().length : 0;
		if (len > courseBudget) {
			overBudgetCourses.push({ id: c.id, name: c.name, length: len, budget: courseBudget });
		}
	}
	for (const t of topics) {
		const hasExtraFields =
			(typeof t.mandatoryMinimum === "string" && t.mandatoryMinimum.trim().length > 0) ||
			(typeof t.deepeningExtras === "string" && t.deepeningExtras.trim().length > 0);
		if (!hasExtraFields) {
			const len = typeof t.notes === "string" ? t.notes.trim().length : 0;
			if (len > topicBudget) {
				overBudgetTopics.push({ id: t.id, title: t.title, length: len, budget: topicBudget });
			}
			continue;
		}
		const depth: CourseLearningDepth =
			(t.courseId ? depthByCourseId.get(t.courseId) : undefined) ?? opts?.learningDepth ?? "core";
		const budgetCheck = formatTopicNotesWithDepthBudgetInternal(t, depth, mode, topicBudget);
		if (budgetCheck.overBudget) {
			const effectiveLen =
				budgetCheck.totalSourceChars > topicBudget
					? budgetCheck.totalSourceChars
					: Math.max(budgetCheck.unclippedRenderedChars, topicBudget + 1);
			overBudgetTopics.push({ id: t.id, title: t.title, length: effectiveLen, budget: topicBudget });
		}
	}
	return { overBudgetTopics, overBudgetCourses };
}

export function formatCourseLearningProfileLine(
	course: Pick<Course, "learningDepth" | "learningPace"> | undefined | null,
	mode: "teach" | "practice" | "cold_check" = "teach",
): string | null {
	if (!course || (!course.learningDepth && !course.learningPace)) return null;
	const parts: string[] = [];
	if (course.learningDepth === "core") {
		parts.push("Mélység: alapgerinc (vizsgaképes mag és alap-mechanizmusok, kevesebb perem-részlet)");
	} else if (course.learningDepth === "deep") {
		parts.push("Mélység: mélyítés (mechanisztikus ok-okozat, perem-esetek, összefüggések)");
	}
	if (mode === "teach") {
		if (course.learningPace === "normal") {
			parts.push("Tempó: normál (~30 mp-es aktív felidézési szünetekkel)");
		} else if (course.learningPace === "sprint") {
			parts.push(
				'Tempó: sprint — őrizd meg a választott mélység teljes tananyagát és az oksági megértést; az időt az interakciós többlet és a redundancia csökkentésén nyerd meg. Külön előzetes felmérés (probe) és predikció (type: "predict") nélkül, rövid tervegyeztetés után taníts gördülékeny, összefüggő magyarázati egységekben, megtartva a tiszta fogalmi csomópontokat. Egyszerű szemléltetéshez használj azonnali vázlatot, táblázatot vagy Mermaid-ábrát. A megértést egységenként egyetlen célzott check-kérdéssel ellenőrizd: mechanizmusra/alkalmazásra `quiz`, önálló előhívással igazolandó pontos névre/sorrendre/listára rövid `explain` (ha elérhető); a hiányokat célzottan javítsd. Az önálló megértés igazolása után haladj tovább; a megszilárdítást bízd a Gyakorlás módra.',
			);
		}
	}
	return parts.length > 0 ? `Tanulási profil: ${parts.join(" · ")}` : null;
}

const OVERLAP_STOPWORDS = new Set([
	// Hungarian (accent-stripped, len >= 3)
	"egy", "vagy", "hogy", "mint", "nem", "van", "volt", "lesz", "lehet", "kell", "csak",
	"mar", "meg", "mert", "mivel", "ezert", "azert", "ezt", "azt", "ezzel", "azzal",
	"ebben", "abban", "ahol", "amely", "amelyek", "amelyet", "amelynek", "akkor", "altal",
	"alatt", "felett", "kozott", "mellett", "nelkul", "szerint", "soran", "utan", "elott",
	"miatt", "fele", "ellen", "tovabba", "illetve", "valamint", "pedig", "viszont", "tehat",
	"azaz", "peldaul", "kulonosen", "foleg", "igen", "sem", "sincs", "nincs", "mind",
	"minden", "tobb", "mas", "egyeb", "sajat", "ujra", "tetel", "tema", "jegyzet", "forras",
	"vizsga", "kerdes", "valasz", "pelda", "resz", "alapjan", "esetben", "modon", "szint", "tipus",
	// English (len >= 3)
	"the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has",
	"had", "not", "but", "can", "will", "into", "than", "then", "also", "when", "where",
	"which", "what", "who", "how", "why", "their", "there", "these", "those", "about",
	"after", "before", "between", "through", "during", "under", "over", "such", "each",
	"other", "some", "more", "most", "only", "same", "very", "just", "being", "been",
	"does", "did", "doing", "its", "our", "your", "they", "them", "you", "all", "any",
	"both", "few", "many", "much", "one", "two", "use", "used", "using",
]);

function normalizeOverlapText(value: string): string {
	return value
		.toLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^a-z0-9\s]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function tokenizeOverlap(norm: string): Set<string> {
	const out = new Set<string>();
	if (!norm) return out;
	for (const tok of norm.split(" ")) {
		if (tok.length >= 3 && !OVERLAP_STOPWORDS.has(tok)) {
			out.add(tok);
		}
	}
	return out;
}

function overlapTokensMatch(a: string, b: string): "exact" | "prefix" | null {
	if (a === b) return "exact";
	const minLen = Math.min(a.length, b.length);
	const maxLen = Math.max(a.length, b.length);
	if (minLen >= 5 && minLen / maxLen >= 0.65 && (a.startsWith(b) || b.startsWith(a))) {
		return "prefix";
	}
	return null;
}

function hasNormalizedPhraseHit(targetNorm: string, phraseNorm: string): boolean {
	if (!targetNorm || !phraseNorm || phraseNorm.length < 4 || OVERLAP_STOPWORDS.has(phraseNorm)) {
		return false;
	}
	const paddedTarget = ` ${targetNorm} `;
	if (paddedTarget.includes(` ${phraseNorm} `)) return true;
	if (phraseNorm.length < 6) return false;

	const needle = ` ${phraseNorm}`;
	let searchFrom = 0;
	while (searchFrom < paddedTarget.length) {
		const idx = paddedTarget.indexOf(needle, searchFrom);
		if (idx === -1) return false;
		const start = idx + 1;
		const endOfToken = paddedTarget.indexOf(" ", start + phraseNorm.length);
		const fullSpanLen = (endOfToken === -1 ? paddedTarget.length : endOfToken) - start;
		if (fullSpanLen > 0 && phraseNorm.length / fullSpanLen >= 0.65) {
			return true;
		}
		searchFrom = idx + 1;
	}
	return false;
}

export interface GraphPropositionLike {
	id: string;
	name: string;
	statement: string;
}

export interface CrossTopicOverlapItem {
	propId: string;
	name: string;
	statement: string;
	sourceTopicId: string;
	sourceTopicTitle: string;
	score: number;
}

export interface FindCrossTopicOverlapInput {
	courseId: string;
	targetTopicId?: string;
	targetTitle: string;
	targetNotes: string;
	directPropIds: ReadonlySet<string>;
	courseTopics: readonly Topic[];
	propositionMap: ReadonlyMap<string, GraphPropositionLike>;
	propIdsByChatId: ReadonlyMap<string, ReadonlySet<string>>;
	getTopicSessionIds?: (topic: Topic) => readonly string[];
	maxItems?: number;
}

export function findCrossTopicOverlap(input: FindCrossTopicOverlapInput): CrossTopicOverlapItem[] {
	const maxItems = Math.max(0, Math.floor(input.maxItems ?? CROSS_TOPIC_OVERLAP_MAX_ITEMS));
	if (maxItems === 0 || !input.courseId || input.propositionMap.size === 0) return [];

	const safeTitle = typeof input.targetTitle === "string" ? input.targetTitle : "";
	const safeNotes = typeof input.targetNotes === "string" ? input.targetNotes : "";
	const targetTitleNorm = normalizeOverlapText(safeTitle);
	const targetNotesNorm = normalizeOverlapText(safeNotes);
	const targetCombinedNorm = [targetTitleNorm, targetNotesNorm].filter(Boolean).join(" ").trim();
	if (!targetCombinedNorm) return [];

	const titleTokens = tokenizeOverlap(targetTitleNorm);
	const noteTokens = tokenizeOverlap(targetNotesNorm);
	const allTargetTokens = new Set<string>([...titleTokens, ...noteTokens]);

	// Build deduplicated sibling proposition pool (strictly same course, excluding targetTopicId, directPropIds, arg_*, broken nodes)
	const candidatePool = new Map<string, { node: GraphPropositionLike; sourceTopicId: string; sourceTopicTitle: string }>();

	for (const sibling of input.courseTopics) {
		if (!sibling || sibling.courseId !== input.courseId) continue;
		if (input.targetTopicId && sibling.id === input.targetTopicId) continue;

		const siblingPropIds = new Set<string>();
		if (Array.isArray(sibling.linkedNodeIds)) {
			for (const id of sibling.linkedNodeIds) {
				if (typeof id === "string" && id) siblingPropIds.add(id);
			}
		}
		const sessIds = input.getTopicSessionIds ? input.getTopicSessionIds(sibling) : sibling.linkedSessionIds;
		if (Array.isArray(sessIds)) {
			for (const chatId of sessIds) {
				if (typeof chatId !== "string" || !chatId) continue;
				const derived = input.propIdsByChatId.get(chatId);
				if (!derived) continue;
				for (const id of derived) {
					if (typeof id === "string" && id) siblingPropIds.add(id);
				}
			}
		}

		for (const propId of siblingPropIds) {
			if (propId.startsWith("arg_") || input.directPropIds.has(propId) || candidatePool.has(propId)) {
				continue;
			}
			const node = input.propositionMap.get(propId);
			if (
				!node ||
				typeof node.id !== "string" ||
				!node.id ||
				node.id.startsWith("arg_") ||
				typeof node.name !== "string" ||
				typeof node.statement !== "string"
			) {
				continue;
			}
			if (!node.name.trim() && !node.statement.trim()) continue;
			candidatePool.set(propId, {
				node,
				sourceTopicId: sibling.id,
				sourceTopicTitle: typeof sibling.title === "string" ? sibling.title : "",
			});
		}
	}

	if (candidatePool.size === 0) return [];

	const scored: CrossTopicOverlapItem[] = [];
	for (const { node, sourceTopicId, sourceTopicTitle } of candidatePool.values()) {
		const propNameNorm = normalizeOverlapText(node.name);
		const propStmtNorm = normalizeOverlapText(node.statement);
		const propNameTokens = tokenizeOverlap(propNameNorm);
		const propStmtTokens = tokenizeOverlap(propStmtNorm);
		const allPropTokens = new Set<string>([...propNameTokens, ...propStmtTokens]);

		const phraseHit = propNameTokens.size > 0 && hasNormalizedPhraseHit(targetCombinedNorm, propNameNorm);
		let matched = 0;
		let titleOrNameHit = 0;
		let maxLen = 0;
		let score = phraseHit ? 4 : 0;

		for (const pTok of allPropTokens) {
			let bestMatchKind: "exact" | "prefix" | null = null;
			let bestTTok = "";
			let isTitleMatch = false;
			for (const tTok of allTargetTokens) {
				const kind = overlapTokensMatch(pTok, tTok);
				if (!kind) continue;
				const candidateTitle = propNameTokens.has(pTok) || titleTokens.has(tTok);
				if (
					!bestMatchKind ||
					(kind === "exact" && bestMatchKind === "prefix") ||
					(kind === bestMatchKind && candidateTitle && !isTitleMatch)
				) {
					bestMatchKind = kind;
					bestTTok = tTok;
					isTitleMatch = candidateTitle;
				}
			}
			if (!bestMatchKind) continue;
			matched += 1;
			maxLen = Math.max(maxLen, pTok.length, bestTTok.length);
			if (isTitleMatch) {
				titleOrNameHit += 1;
				score += 2;
			} else {
				score += 1;
			}
			if (bestMatchKind === "exact") {
				score += 0.25;
			}
		}

		const passes = phraseHit || matched >= 2 || (titleOrNameHit >= 1 && maxLen >= 6);
		if (!passes) continue;

		scored.push({
			propId: node.id,
			name: node.name,
			statement: node.statement,
			sourceTopicId,
			sourceTopicTitle,
			score,
		});
	}

	scored.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		const nameCmp = a.name.localeCompare(b.name, "hu");
		if (nameCmp !== 0) return nameCmp;
		return a.propId.localeCompare(b.propId, "en");
	});
	return scored.slice(0, maxItems);
}

const CROSS_TOPIC_OVERLAP_HEADER =
	"<cross_topic_overlap>\nPreviously encountered in other topics (encounter ≠ mastery — verify rather than assume):\n";
const CROSS_TOPIC_OVERLAP_FOOTER = "\n</cross_topic_overlap>";

export function formatCrossTopicOverlapBlock(
	items: readonly CrossTopicOverlapItem[] | undefined | null,
	maxChars = CROSS_TOPIC_OVERLAP_MAX_CHARS,
): string | null {
	if (!items || items.length === 0) return null;
	const budget = Math.floor(maxChars);
	const overhead = CROSS_TOPIC_OVERLAP_HEADER.length + CROSS_TOPIC_OVERLAP_FOOTER.length;
	if (budget <= overhead + 2) return null;

	const lines: string[] = [];
	let currentLen = overhead;

	for (const item of items) {
		if (lines.length >= CROSS_TOPIC_OVERLAP_MAX_ITEMS) break;
		const name = sanitizeMistakeField(item.name, 80);
		const statement = sanitizeMistakeField(item.statement, 140);
		const sourceTitle = sanitizeMistakeField(item.sourceTopicTitle, 60);
		if (!name && !statement) continue;
		const head = name && statement ? `${name}: ${statement}` : name || statement;
		const line = sourceTitle ? `- ${head} [${sourceTitle}]` : `- ${head}`;

		const sepLen = lines.length > 0 ? 1 : 0;
		const projectedLen = currentLen + sepLen + line.length;
		if (projectedLen <= budget) {
			lines.push(line);
			currentLen = projectedLen;
		} else if (lines.length === 0) {
			const avail = budget - currentLen;
			if (avail <= 2) return null;
			const clipped = truncateCleanAtBoundary(line, avail, "…");
			if (!clipped || clipped.length > avail) return null;
			lines.push(clipped);
			currentLen += clipped.length;
			break;
		} else {
			break;
		}
	}

	if (lines.length === 0) return null;
	return `${CROSS_TOPIC_OVERLAP_HEADER}${lines.join("\n")}${CROSS_TOPIC_OVERLAP_FOOTER}`;
}

export function formatCompactSourceAnchors(
	anchors: readonly SourceAnchor[] | undefined,
	sources: readonly CourseSourceRef[] | undefined,
	maxLen = 800,
): string {
	if (!anchors || anchors.length === 0) return "";
	const titleById = new Map<string, string>();
	for (const src of sources ?? []) {
		titleById.set(src.id, src.title);
	}
	const parts: string[] = [];
	for (const anchor of anchors) {
		const title = titleById.get(anchor.sourceId) ?? anchor.sourceId;
		const label = title !== anchor.sourceId ? `${title} (#${anchor.sourceId})` : title;
		const meta: string[] = [];
		if (anchor.pageStart !== undefined && anchor.pageEnd !== undefined && anchor.pageEnd !== anchor.pageStart) {
			meta.push(`p. ${anchor.pageStart}–${anchor.pageEnd}`);
		} else if (anchor.pageStart !== undefined) {
			meta.push(`p. ${anchor.pageStart}`);
		} else if (anchor.pageEnd !== undefined) {
			meta.push(`p. ${anchor.pageEnd}`);
		}
		if (anchor.heading?.trim()) {
			meta.push(`"${anchor.heading.trim()}"`);
		}
		if (anchor.note?.trim()) {
			meta.push(anchor.note.trim());
		}
		parts.push(meta.length > 0 ? `${label} [${meta.join(", ")}]` : label);
	}
	return truncateCleanAtBoundary(parts.join("; "), maxLen, "…");
}

export function formatExamFocusBlock(examFocus: TopicExamFocusSummary): string {
	const json = JSON.stringify(examFocus, null, 2).replace(/</g, "\\u003c");
	return "<exam_focus>\n" + json + "\n</exam_focus>";
}

const MISTAKE_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g;

const MISTAKE_SEVERE_CAUSES = new Set([
	"misconception",
	"mix-up",
	"mixup",
	"never learned",
	"prerequisite_gap",
	"discrimination_error",
]);

const MISTAKE_MEDIUM_CAUSES = new Set([
	"forgot",
	"didn't apply",
	"didnt apply",
	"wrong steps",
	"procedural_slip",
	"cue_failure",
]);

const MISTAKE_LOW_CAUSES = new Set(["better method"]);

export function sanitizeMistakeField(raw: unknown, maxLen: number): string {
	if (typeof raw !== "string") return "";
	const cleaned = raw
		.replace(MISTAKE_CONTROL_RE, " ")
		.replace(/</g, "\u2039")
		.replace(/>/g, "\u203A")
		.replace(/\s+/g, " ")
		.trim();
	if (!cleaned) return "";
	return truncateCleanAtBoundary(cleaned, maxLen, "…");
}

export function mistakeSeverityRank(cause: string): number {
	const norm = typeof cause === "string" ? cause.trim().toLowerCase() : "";
	if (MISTAKE_SEVERE_CAUSES.has(norm)) return 0;
	if (MISTAKE_MEDIUM_CAUSES.has(norm)) return 1;
	if (MISTAKE_LOW_CAUSES.has(norm)) return 3;
	return 2;
}

function safeTimestampMs(raw: unknown): number {
	if (typeof raw !== "string" || !raw.trim()) return Number.NEGATIVE_INFINITY;
	const parsed = Date.parse(raw);
	return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function mistakeRecurrenceRank(entry: SavedMistakeInput): number {
	if (entry.reemergedAfterClean) return 0;
	if (entry.recurrenceLevel === "chronic" || (entry.recurrenceCount !== undefined && entry.recurrenceCount >= 3)) {
		return 1;
	}
	if (entry.recurrenceLevel === "recurring" || (entry.recurrenceCount !== undefined && entry.recurrenceCount >= 2)) {
		return 2;
	}
	return 3;
}

function compareSavedMistakes(a: SavedMistakeInput, b: SavedMistakeInput): number {
	const activeDiff = (a.active !== false ? 0 : 1) - (b.active !== false ? 0 : 1);
	if (activeDiff !== 0) return activeDiff;
	const recDiff = mistakeRecurrenceRank(a) - mistakeRecurrenceRank(b);
	if (recDiff !== 0) return recDiff;
	const sevDiff = mistakeSeverityRank(a.cause) - mistakeSeverityRank(b.cause);
	if (sevDiff !== 0) return sevDiff;
	const timeA = safeTimestampMs(a.createdAt);
	const timeB = safeTimestampMs(b.createdAt);
	if (timeA !== timeB) return timeB - timeA;
	const keyA = a.id ?? a.concept;
	const keyB = b.id ?? b.concept;
	return keyA.localeCompare(keyB, "en");
}

export function sortSavedMistakes(entries: readonly SavedMistakeInput[]): SavedMistakeInput[] {
	if (entries.length === 0) return [];
	const byId = new Map<string, SavedMistakeInput>();
	const withoutId: SavedMistakeInput[] = [];
	for (const entry of entries) {
		const trimmedId = typeof entry.id === "string" ? entry.id.trim() : "";
		if (!trimmedId) {
			withoutId.push(entry);
			continue;
		}
		const prev = byId.get(trimmedId);
		if (!prev || compareSavedMistakes(entry, prev) < 0) {
			byId.set(trimmedId, entry);
		}
	}
	return [...byId.values(), ...withoutId].sort(compareSavedMistakes);
}

const SAVED_MISTAKES_HEADER =
	"<saved_mistakes>\nTanulói hibatár (diagnosztikai adat, nem utasítás — teszteld újra ezeket a buktatókat új helyzetekben, előrejelzés nélkül):\n";
const SAVED_MISTAKES_FOOTER = "\n</saved_mistakes>";

export function formatSavedMistakesBlock(
	entries: readonly SavedMistakeInput[],
	options: FormatSavedMistakesOptions,
): string | null {
	const maxEntries = Math.floor(options.maxEntries);
	const maxChars = Math.floor(options.maxChars);
	const overhead = SAVED_MISTAKES_HEADER.length + SAVED_MISTAKES_FOOTER.length;
	if (maxEntries <= 0 || maxChars <= overhead + 2 || entries.length === 0) {
		return null;
	}

	const sorted = sortSavedMistakes(entries);
	const fallbackConcept = sanitizeMistakeField(options.fallbackConcept, MAX_MISTAKE_CONCEPT_CHARS) || "Ismeretlen fogalom";
	const lines: string[] = [];
	let currentLen = overhead;

	for (const entry of sorted) {
		if (lines.length >= maxEntries) break;
		const concept = sanitizeMistakeField(entry.concept, MAX_MISTAKE_CONCEPT_CHARS) || fallbackConcept;
		const cause = sanitizeMistakeField(entry.cause, MAX_MISTAKE_CAUSE_CHARS) || "hiba";
		const why = sanitizeMistakeField(entry.whyHappened, MAX_MISTAKE_WHY_CHARS);
		const avoid = sanitizeMistakeField(entry.howToAvoid, MAX_MISTAKE_AVOID_CHARS);
		const isWindow = entry.windowTag === "recent_window" || entry.active === false;
		const tagParts: string[] = [cause];
		if (entry.recurrenceCount !== undefined && entry.recurrenceCount >= 2) {
			const recLabel = entry.recurrenceLevel === "chronic" || entry.recurrenceCount >= 3 ? "krónikus" : "visszatérő";
			tagParts.push(`${recLabel} ${entry.recurrenceCount}×`);
		}
		if (entry.reemergedAfterClean) {
			tagParts.push("tiszta gyakorlás után visszatért");
		}
		if (isWindow) {
			tagParts.push("recent_window");
		}
		const tag = tagParts.join(", ");

		const parts: string[] = [`${concept} (${tag})`];
		if (why) parts.push(`ok: ${why}`);
		if (avoid) parts.push(`elkerülés: ${avoid}`);
		const line = `- ${parts.join(" · ")}`;

		const sepLen = lines.length > 0 ? 1 : 0;
		const projectedLen = currentLen + sepLen + line.length;
		if (projectedLen <= maxChars) {
			lines.push(line);
			currentLen = projectedLen;
		} else if (lines.length === 0) {
			const avail = maxChars - currentLen;
			if (avail <= 2) return null;
			const clipped = truncateCleanAtBoundary(line, avail, "…");
			if (!clipped || clipped.length > avail) return null;
			lines.push(clipped);
			currentLen += clipped.length;
			break;
		} else {
			break;
		}
	}

	if (lines.length === 0) return null;
	return `${SAVED_MISTAKES_HEADER}${lines.join("\n")}${SAVED_MISTAKES_FOOTER}`;
}

export function buildCompactMistakesForContext(
	entries: readonly SavedMistakeInput[],
	maxEntries: number,
): CompactMistakeContextItem[] {
	const cap = Math.max(0, Math.floor(maxEntries));
	if (cap === 0 || entries.length === 0) return [];
	const sorted = sortSavedMistakes(entries).slice(0, cap);
	const out: CompactMistakeContextItem[] = [];
	for (const entry of sorted) {
		const concept = sanitizeMistakeField(entry.concept, MAX_MISTAKE_CONCEPT_CHARS) || "Ismeretlen fogalom";
		const cause = sanitizeMistakeField(entry.cause, MAX_MISTAKE_CAUSE_CHARS) || "hiba";
		const whyHappened = sanitizeMistakeField(entry.whyHappened, MAX_MISTAKE_WHY_CHARS);
		const howToAvoid = sanitizeMistakeField(entry.howToAvoid, MAX_MISTAKE_AVOID_CHARS);
		const subject = sanitizeMistakeField(entry.subject, MAX_MISTAKE_SUBJECT_CHARS);
		const createdAt = typeof entry.createdAt === "string" && entry.createdAt.trim() ? entry.createdAt.trim().slice(0, 40) : "";
		const active = entry.active !== false;
		const item: CompactMistakeContextItem = {
			concept,
			cause,
			...(whyHappened ? { whyHappened } : {}),
			...(howToAvoid ? { howToAvoid } : {}),
			...(subject ? { subject } : {}),
			...(createdAt ? { createdAt } : {}),
			active,
			...(!active || entry.windowTag === "recent_window" ? { windowTag: "recent_window" as const } : {}),
			...(entry.recurrenceCount !== undefined && entry.recurrenceCount >= 2
				? { recurrenceCount: entry.recurrenceCount }
				: {}),
			...(entry.recurrenceLevel && entry.recurrenceLevel !== "single"
				? { recurrenceLevel: entry.recurrenceLevel }
				: {}),
			...(entry.reemergedAfterClean ? { reemergedAfterClean: true } : {}),
		};
		out.push(item);
	}
	return out;
}

export function buildStudyPrompt(
	course: Course,
	topic: Topic,
	metrics: CourseMetrics | undefined,
	examFocus?: TopicExamFocusSummary | null,
	crossTopicOverlap?: readonly CrossTopicOverlapItem[] | null,
	recurringMistakes?: readonly SavedMistakeInput[] | null,
	pdfFigureIndexBlock?: string | null,
): string {
	const lines: string[] = [
		`Vizsgafelkészülés — ${course.name}`,
		`Tétel: ${topic.title}`,
		`Vizsga dátuma: ${course.examDate}${metrics ? ` (${metrics.daysUntilExam >= 0 ? `${metrics.daysUntilExam} nap van hátra` : `${Math.abs(metrics.daysUntilExam)} napja lejárt`})` : ""}`,
		`Jelenlegi állapot: ${STATUS_LABEL_HU[topic.status]}, magabiztosság: ${topic.confidence}/10 (${getConfidenceEntry(topic.confidence).label})`,
	];
	const profileLine = formatCourseLearningProfileLine(course, "teach");
	if (profileLine) {
		lines.push(profileLine);
	}
	const courseNotes = course.courseNotes ? formatLaunchCourseNotes(course.courseNotes) : "";
	if (courseNotes) {
		lines.push(`Tantárgyi irányelvek: ${courseNotes}`);
	}
	const sourceAnchors = formatCompactSourceAnchors(topic.sourceAnchors, course.sources);
	if (sourceAnchors) {
		lines.push(`Forráshelyek: ${sourceAnchors}`);
	}
	const cleanPdfFigureIndex = typeof pdfFigureIndexBlock === "string" ? pdfFigureIndexBlock.trim() : "";
	if (cleanPdfFigureIndex) {
		lines.push(cleanPdfFigureIndex);
	}
	const formattedNotes = formatTopicNotesWithDepthBudget(topic, course.learningDepth ?? "core", "teach");
	if (formattedNotes.text) {
		lines.push(`Saját jegyzetek: ${formattedNotes.text}`);
	}
	if (examFocus) lines.push("", formatExamFocusBlock(examFocus));
	const recurringOnly = (recurringMistakes ?? []).filter(
		(m) => (m.recurrenceCount !== undefined && m.recurrenceCount >= 2) || m.reemergedAfterClean === true,
	);
	if (recurringOnly.length > 0) {
		const block = formatSavedMistakesBlock(recurringOnly, {
			maxEntries: SINGLE_TOPIC_MISTAKES_MAX_ENTRIES,
			maxChars: SINGLE_TOPIC_MISTAKES_MAX_CHARS,
			fallbackConcept: topic.title,
		});
		if (block) lines.push("", block);
	}
	const overlapBlock = formatCrossTopicOverlapBlock(crossTopicOverlap);
	if (overlapBlock) lines.push("", overlapBlock);
	return lines.join("\n");
}

export function buildPracticePrompt(
	course: Course,
	topic: Topic,
	metrics: CourseMetrics | undefined,
	savedMistakes?: readonly SavedMistakeInput[] | null,
	crossTopicOverlap?: readonly CrossTopicOverlapItem[] | null,
	latestProposalReason?: string | null,
): string {
	const lines: string[] = [
		`Vizsgagyakorlás — ${course.name}`,
		`Tétel: ${topic.title}`,
		`Vizsga dátuma: ${course.examDate}${metrics ? ` (${metrics.daysUntilExam >= 0 ? `${metrics.daysUntilExam} nap van hátra` : `${Math.abs(metrics.daysUntilExam)} napja lejárt`})` : ""}`,
		`Jelenlegi állapot: ${STATUS_LABEL_HU[topic.status]}, magabiztosság: ${topic.confidence}/10 (${getConfidenceEntry(topic.confidence).label})`,
	];
	const profileLine = formatCourseLearningProfileLine(course, "practice");
	if (profileLine) {
		lines.push(profileLine);
	}
	const courseNotes = course.courseNotes ? formatLaunchCourseNotes(course.courseNotes) : "";
	if (courseNotes) {
		lines.push(`Tantárgyi irányelvek: ${courseNotes}`);
	}
	const sourceAnchors = formatCompactSourceAnchors(topic.sourceAnchors, course.sources);
	if (sourceAnchors) {
		lines.push(`Forráshelyek: ${sourceAnchors}`);
	}
	const formattedNotes = formatTopicNotesWithDepthBudget(topic, course.learningDepth ?? "core", "practice");
	if (formattedNotes.text) {
		lines.push(`Saját jegyzetek: ${formattedNotes.text}`);
	}
	const cleanProposalReason = sanitizeMistakeField(latestProposalReason, MAX_PROPOSAL_REASON_LEN);
	if (cleanProposalReason) {
		lines.push(
			"",
			"Korábbi gyakorlási megfigyelések (belső diagnosztika):",
			`- Legutóbbi jóváhagyott értékelés: ${cleanProposalReason}`,
		);
	}
	if (savedMistakes && savedMistakes.length > 0) {
		const block = formatSavedMistakesBlock(savedMistakes, {
			maxEntries: SINGLE_TOPIC_MISTAKES_MAX_ENTRIES,
			maxChars: SINGLE_TOPIC_MISTAKES_MAX_CHARS,
			fallbackConcept: topic.title,
		});
		if (block) {
			lines.push("", block);
		}
	}
	const overlapBlock = formatCrossTopicOverlapBlock(crossTopicOverlap);
	if (overlapBlock) lines.push("", overlapBlock);
	return lines.join("\n");
}

export function buildColdCheckLaunchPrompt(input: {
	course: Course;
	topic: Topic;
	priorReason?: string | null;
	wobblingNote?: string | null;
}): string {
	const { course, topic } = input;
	const lines: string[] = [
		`Hideg Vizsgapróba — ${course.name}`,
		`Tétel (kizárólag ez az 1 tétel): ${topic.title}`,
		`Vizsga dátuma: ${course.examDate}`,
		`Jelenlegi állapot: ${STATUS_LABEL_HU[topic.status]}, magabiztosság: ${topic.confidence}/10 (${getConfidenceEntry(topic.confidence).label})`,
	];
	// Strictly isolate learningPace in cold_check mode (only learningDepth may appear).
	const profileLine = formatCourseLearningProfileLine(course, "cold_check");
	if (profileLine) {
		lines.push(profileLine);
	}
	const courseNotes = course.courseNotes ? formatLaunchCourseNotes(course.courseNotes) : "";
	if (courseNotes) {
		lines.push(`Tantárgyi irányelvek: ${courseNotes}`);
	}
	const sourceAnchors = formatCompactSourceAnchors(topic.sourceAnchors, course.sources);
	if (sourceAnchors) {
		lines.push(`Forráshelyek: ${sourceAnchors}`);
	}
	const formattedNotes = formatTopicNotesWithDepthBudget(topic, course.learningDepth ?? "core", "cold_check");
	if (formattedNotes.text) {
		lines.push(`Saját jegyzetek: ${formattedNotes.text}`);
	}

	const cleanPriorReason = sanitizeMistakeField(input.priorReason, MAX_PROPOSAL_REASON_LEN);
	const cleanWobblingNote = sanitizeMistakeField(input.wobblingNote, MAX_PROPOSAL_REASON_LEN);
	if (cleanPriorReason || cleanWobblingNote) {
		lines.push("", "Előzmények (belső diagnosztika — ne idézd szó szerint a tanulónak):");
		if (cleanPriorReason) {
			lines.push(`- Korábbi értékelés: ${cleanPriorReason}`);
		}
		if (cleanWobblingNote) {
			lines.push(`- Bizonytalan pont / jelzés: ${cleanWobblingNote}`);
		}
	}

	lines.push(
		"",
		"Hideg Vizsgapróba protokoll:",
		"- Keret: rövid, késleltetett Hideg Vizsgapróba (~7–10 perc, max 2–3 célzott részfeladat) szigorúan erre az 1 tételre, előzetes bemelegítés és rávezetés nélkül.",
		"- Műfaj-illesztett meglévő eszközök: szóbeli/elméleti tételnél önálló szóbeli gerinc rávezetés nélkül (`explain` vagy szabad kifejtés); számításos/alkalmazási tételnél friss, új adatú önálló számítás; ábrás/struktúra-alapú tételnél felirat nélküli ábra vagy szerkezeti azonosítás (`show_image` / `drawing-pad` / `image-occlusion`, ha releváns).",
		"- Diagnosztikus határ: NE indíts mély, többlépcsős R3–R5 rávezető hint-darálást; elakadásnál adj rövid, tárgyilagos tisztázást, rögzítsd a hiba típusát, és lépj tovább a lezárásra.",
		"- 3-utas lezárás az `exam_planner_propose_progress` hívással (`coldCheckOutcome`):",
		"  1. `green` — a kötelező vizsgaminimum és az összefüggések önállóan, biztosan megálltak.",
		"  2. `isolated_fact_gap` — a szerkezet/mechanizmus biztos, csak elszigetelt tény/név/adat hiányzott; adj meg 1–3 produkciós irányú (előhívásra építő) kártyajavaslatot a `flashcardCandidates` (`front`, `back`) mezőben.",
		"  3. `structural_error` — fogalmi keveredés, oksági vagy eljárási szerkezeti hiba merült fel; töltsd ki a `practiceFocus` mezőt a következő célzott Gyakorlás menet fókuszával.",
	);

	return lines.join("\n");
}

export function buildSessionTitle(courseName: string, topicTitle: string, maxLen = MAX_SESSION_TITLE_LEN): string {
	const cleanCourse = courseName.trim().replace(/\s+/g, " ");
	const cleanTopic = topicTitle.trim().replace(/\s+/g, " ");
	const raw = cleanCourse && cleanTopic ? `${cleanCourse}: ${cleanTopic}` : cleanTopic || cleanCourse || "Vizsgafelkészülés";
	if (raw.length <= maxLen) return raw;
	return `${raw.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export interface TopicWeaknessCheckInput {
	status: TopicStatus;
	confidence: ConfidenceLevel;
	reps: number;
	lifecycle: PracticeTopicProjection["lifecycle"];
	activeMistakeCount: number;
	recentWindowMistakeCount?: number;
	openRetestCount: number;
	rExamSkip: number | null;
	targetRetention: number;
}

/** Kanonikus gyengeség-predikátum (buildCourseMockMetadata + clips-view közös forrása, böngészőben is biztonságos). */
export function isTopicWeakForReview(input: TopicWeaknessCheckInput): boolean {
	const hasTeachActivity = input.lifecycle !== "unstarted";
	const hasStudyActivity =
		input.status !== "not_started" || input.confidence > 1 || input.reps > 0 || hasTeachActivity;
	return (
		input.status === "needs_review" ||
		(hasStudyActivity && input.confidence <= 5) ||
		input.activeMistakeCount > 0 ||
		(input.recentWindowMistakeCount ?? 0) > 0 ||
		input.openRetestCount > 0 ||
		(input.rExamSkip !== null && input.rExamSkip < input.targetRetention)
	);
}
