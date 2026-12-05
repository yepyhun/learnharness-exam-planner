import { getConfidenceEntry } from "./confidence.ts";
import {
	DEFAULT_BUFFER_DAYS,
	LAUNCH_COURSE_NOTES_BUDGET,
	LAUNCH_TOPIC_NOTES_BUDGET,
	MAX_SESSION_TITLE_LEN,
	MAX_TOPIC_TITLE_LEN,
	type Course,
	type CourseMetrics,
	type CourseSourceRef,
	type PaceStatus,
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

export function formatLaunchNotes(
	raw: string,
	maxLen = LAUNCH_TOPIC_NOTES_BUDGET,
	topicId?: string,
): string {
	const cleanTopicId = typeof topicId === "string" ? topicId.trim() : "";
	const suffix = cleanTopicId
		? `\n[truncated; call exam_planner_get_context(scope:"topic", topicId:"${cleanTopicId}")]`
		: "\n[truncated; call exam_planner_get_context]";
	return truncateCleanAtBoundary(raw, maxLen, suffix);
}

export function formatLaunchCourseNotes(raw: string, maxLen = LAUNCH_COURSE_NOTES_BUDGET): string {
	return truncateCleanAtBoundary(raw, maxLen, '\n[truncated; call exam_planner_get_context(scope:"course")]');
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
		parts.push(meta.length > 0 ? `${title} [${meta.join(", ")}]` : title);
	}
	return truncateCleanAtBoundary(parts.join("; "), maxLen, "…");
}

export function formatExamFocusBlock(examFocus: TopicExamFocusSummary): string {
	const json = JSON.stringify(examFocus, null, 2).replace(/</g, "\\u003c");
	return "<exam_focus>\n" + json + "\n</exam_focus>";
}

export function buildStudyPrompt(
	course: Course,
	topic: Topic,
	metrics: CourseMetrics | undefined,
	examFocus?: TopicExamFocusSummary | null,
): string {
	const lines: string[] = [
		`Vizsgafelkészülés — ${course.name}`,
		`Tétel: ${topic.title}`,
		`Vizsga dátuma: ${course.examDate}${metrics ? ` (${metrics.daysUntilExam >= 0 ? `${metrics.daysUntilExam} nap van hátra` : `${Math.abs(metrics.daysUntilExam)} napja lejárt`})` : ""}`,
		`Jelenlegi állapot: ${STATUS_LABEL_HU[topic.status]}, magabiztosság: ${topic.confidence}/10 (${getConfidenceEntry(topic.confidence).label})`,
	];
	const courseNotes = course.courseNotes ? formatLaunchCourseNotes(course.courseNotes) : "";
	if (courseNotes) {
		lines.push(`Tantárgyi irányelvek: ${courseNotes}`);
	}
	const sourceAnchors = formatCompactSourceAnchors(topic.sourceAnchors, course.sources);
	if (sourceAnchors) {
		lines.push(`Forráshelyek: ${sourceAnchors}`);
	}
	const formattedNotes = formatLaunchNotes(topic.notes, LAUNCH_TOPIC_NOTES_BUDGET, topic.id);
	if (formattedNotes) {
		lines.push(`Saját jegyzetek: ${formattedNotes}`);
	}
	if (examFocus) lines.push("", formatExamFocusBlock(examFocus));
	return lines.join("\n");
}

export function buildPracticePrompt(course: Course, topic: Topic, metrics: CourseMetrics | undefined): string {
	const lines: string[] = [
		`Vizsgagyakorlás — ${course.name}`,
		`Tétel: ${topic.title}`,
		`Vizsga dátuma: ${course.examDate}${metrics ? ` (${metrics.daysUntilExam >= 0 ? `${metrics.daysUntilExam} nap van hátra` : `${Math.abs(metrics.daysUntilExam)} napja lejárt`})` : ""}`,
		`Jelenlegi állapot: ${STATUS_LABEL_HU[topic.status]}, magabiztosság: ${topic.confidence}/10 (${getConfidenceEntry(topic.confidence).label})`,
	];
	const courseNotes = course.courseNotes ? formatLaunchCourseNotes(course.courseNotes) : "";
	if (courseNotes) {
		lines.push(`Tantárgyi irányelvek: ${courseNotes}`);
	}
	const sourceAnchors = formatCompactSourceAnchors(topic.sourceAnchors, course.sources);
	if (sourceAnchors) {
		lines.push(`Forráshelyek: ${sourceAnchors}`);
	}
	const formattedNotes = formatLaunchNotes(topic.notes, LAUNCH_TOPIC_NOTES_BUDGET, topic.id);
	if (formattedNotes) {
		lines.push(`Saját jegyzetek: ${formattedNotes}`);
	}
	return lines.join("\n");
}

export function buildSessionTitle(courseName: string, topicTitle: string, maxLen = MAX_SESSION_TITLE_LEN): string {
	const cleanCourse = courseName.trim().replace(/\s+/g, " ");
	const cleanTopic = topicTitle.trim().replace(/\s+/g, " ");
	const raw = cleanCourse && cleanTopic ? `${cleanCourse}: ${cleanTopic}` : cleanTopic || cleanCourse || "Vizsgafelkészülés";
	if (raw.length <= maxLen) return raw;
	return `${raw.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}
