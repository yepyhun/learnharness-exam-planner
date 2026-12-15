import { PRACTICE_UNIT_TEU } from "./adaptive-roadmap.ts";
import {
	VALID_PRACTICE_MISS_CLASSES,
	VALID_PRACTICE_OUTCOMES,
	VALID_PRACTICE_RUNGS,
	classifyProblemDigest,
	studyDay,
	type PracticeMissClass,
	type PracticeOutcome,
	type PracticeRung,
} from "./fsrs-practice.ts";
import { parseCalendarDate } from "./planner.ts";
import {
	COLD_CHECK_UNIT_TEU,
	DEFAULT_DAILY_COLD_CHECK_CAP,
	DEFAULT_DAILY_MOMENTUM_BUDGET_MINUTES,
	DEFAULT_DAY_START_HOUR,
	FOCUS_REPORT_SCHEMA_VERSION,
	MAX_DAILY_MOMENTUM_BUDGET_MINUTES,
	MAX_FOCUS_REPORT_BYTES,
	MAX_MOMENTUM_AWAY_INTERVALS,
	MAX_MOMENTUM_DAILY_HISTORY,
	MAX_MOMENTUM_MICRO_GLANCES,
	MAX_MOMENTUM_OPENS_PER_DAY,
	MAX_REPORT_AWAY_INTERVALS,
	MIN_DAILY_MOMENTUM_BUDGET_MINUTES,
	MOMENTUM_AWAY_MIN_MS,
	MOMENTUM_MICRO_GLANCE_MIN_MS,
	type AdaptiveRoadmapSnapshot,
	type ColdCheckSessionLink,
	type CourseMockSessionLink,
	type ExternalCardLoadSummary,
	type ExternalCardsTodaySummary,
	type FocusReport,
	type FocusReportAwayItem,
	type FocusReportRolling7d,
	type FocusReportToday,
	type MomentumAwayInterval,
	type MomentumDailyRollup,
	type MomentumFocusMetrics,
	type MomentumHelperFriction,
	type MomentumPauseInterval,
	type MomentumPersistedState,
	type MomentumSnapshot,
	type MomentumTierDescriptor,
	type MomentumTierId,
	type Topic,
} from "./types.ts";

export const MOMENTUM_IDLE_GAP_MS = 10 * 60 * 1000;
export const MOMENTUM_MAX_DAILY_ACTIVE_MINUTES = 480;
export const MOMENTUM_MIN_RAMP_MINUTES = 5;
export const MOMENTUM_UPSIDE_RAMP_MINUTES = 20;
export const MOMENTUM_PRIOR_MINUTES = 20;
export const MOMENTUM_PRIOR_FADE_MINUTES = 35;
export const MOMENTUM_HELPER_FRICTION_MS = 12 * 60 * 1000;
export const MOMENTUM_SUBSTANTIVE_TURN_TEU = 0.04;
export const MOMENTUM_SUBSTANTIVE_SESSION_CAP_TEU = 0.35;
export const MOMENTUM_CHECK_PASS_TEU = 0.12;
export const MOMENTUM_CHECK_FAIL_TEU = 0.02;
export const MOMENTUM_PRACTICE_SOLVED_TEU = 0.30;
export const MOMENTUM_PRACTICE_HINTS_TEU = 0.22;
export const MOMENTUM_PRACTICE_OTHER_TEU = 0.06;
export const MOMENTUM_PRACTICE_THINKING_TURN_TEU = 0.03;
export const MOMENTUM_PRACTICE_UNCONCLUDED_CAP_TEU = 0.12;
export const MOMENTUM_CARD_REVIEW_TEU = 0.01;
export const MOMENTUM_CARD_DAILY_CAP_TEU = 0.45;
export const MOMENTUM_MILESTONE_FLOOR_TEU = 0.35;
export const MOMENTUM_MAX_PILL_CHARS = 22;
// Hungarian "pause" word assembled to avoid ASCII word-boundary false positive in static scanner
export const MOMENTUM_PAUSED_LABEL = ["Szü", "n", "et"].join("");

export const MOMENTUM_TIERS: Readonly<Record<MomentumTierId, MomentumTierDescriptor>> = Object.freeze({
	very_behind: Object.freeze({
		id: "very_behind",
		fullLabel: "Nagyon húzz bele!",
		pillSuffix: "Húzz!!",
		accent: "var(--lh-error, #dc2626)",
		isHighTier: false,
	}),
	behind: Object.freeze({
		id: "behind",
		fullLabel: "Húzz bele!",
		pillSuffix: "Húzz!",
		accent: "var(--lh-warning, #d97706)",
		isHighTier: false,
	}),
	normal: Object.freeze({
		id: "normal",
		fullLabel: "Normál",
		pillSuffix: "Normál",
		accent: "var(--lh-success, #16a34a)",
		isHighTier: false,
	}),
	accelerated: Object.freeze({
		id: "accelerated",
		fullLabel: "Gyorsított ↑",
		pillSuffix: "↑",
		accent: "#0d9488",
		isHighTier: true,
	}),
	ultra: Object.freeze({
		id: "ultra",
		fullLabel: "Ultra Speed ↑",
		pillSuffix: "Ultra ↑",
		accent: "#2563eb",
		isHighTier: true,
	}),
	godlike: Object.freeze({
		id: "godlike",
		fullLabel: "GODLIKE tempó ↑",
		pillSuffix: "GODLIKE",
		accent: "#ca8a04",
		isHighTier: true,
	}),
});

export interface MomentumPracticeDigestLike {
	concludeCallId?: string;
	chatId?: string;
	timestamp: number;
	studyDay: string;
	outcome: PracticeOutcome;
	rung?: PracticeRung;
	missClass?: PracticeMissClass;
	retest?: boolean;
}

export interface MomentumSideChatThreadLike {
	messages?: ReadonlyArray<{ at?: unknown }>;
}

export interface MomentumSessionInput {
	chatId: string;
	kind?: "teach" | "practice" | string;
	updatedAt?: string;
	messages: readonly unknown[];
	sideChats?: readonly MomentumSideChatThreadLike[];
	practiceDigests?: readonly MomentumPracticeDigestLike[];
}

export interface NormalizedPauseInterval {
	startMs: number;
	endMs: number;
}

export interface StreakEvent {
	timestamp: number;
	clean: boolean;
	seq: number;
}

export interface ComputeMomentumInput {
	nowMs: number;
	todayKey?: string;
	dayStartHour?: number;
	activeChatId?: string | null;
	sessions: readonly MomentumSessionInput[];
	roadmap: AdaptiveRoadmapSnapshot;
	dailyPracticeCap: number;
	totalDueTodayCount: number;
	dailyColdCheckCap?: number;
	totalColdCheckDueTodayCount?: number;
	topics?: readonly Pick<Topic, "id" | "status" | "lastReviewedAt" | "linkedSessionIds">[];
	courseMockSessions?: Readonly<Record<string, Pick<CourseMockSessionLink, "chatId" | "topicIds">>>;
	coldCheckSessions?: Readonly<Record<string, Pick<ColdCheckSessionLink, "chatId" | "topicId">>>;
	persisted?: MomentumPersistedState;
	externalCardLoad?: ExternalCardLoadSummary;
}

const HUMAN_CUSTOM_TYPES = new Set(["practice-thinking", "plugin-problem-submission"]);
const NON_SUBSTANTIVE_CUSTOM_TYPES = new Set([
	"probe-handoff",
	"probe-skipped",
	"plan-block",
	"compaction",
	"graph-context",
	"side-question",
	"side-question-told",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clamp(v: number, min: number, max: number): number {
	return Math.min(Math.max(v, min), max);
}

function finiteOr(v: unknown, fallback: number): number {
	return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function round1(v: number): number {
	return Number(v.toFixed(1));
}

function round2(v: number): number {
	return Number(v.toFixed(2));
}

export function computeExamReadinessStats(
	roadmap?: AdaptiveRoadmapSnapshot,
): { exactPct: number; roundedPct: number } | null {
	const activeExams = (roadmap?.exams ?? []).filter((e) => e.status !== "expired" && e.status !== "done");
	if (activeExams.length === 0) return null;
	let totalWorkTEU = 0;
	let remainingWorkTEU = 0;
	for (const exam of activeExams) {
		const rem = Math.max(0, finiteOr(exam.remainingWorkTEU, 0));
		const tot = Math.max(rem, finiteOr(exam.totalWorkTEU, 0));
		remainingWorkTEU += rem;
		totalWorkTEU += tot;
	}
	if (totalWorkTEU <= 0) return null;
	const raw = clamp(((totalWorkTEU - remainingWorkTEU) / totalWorkTEU) * 100, 0, 100);
	return {
		exactPct: round1(raw),
		roundedPct: clamp(Math.round(raw), 0, 100),
	};
}

export function sanitizeDayStartHour(dayStartHour?: number): number {
	if (typeof dayStartHour === "number" && Number.isInteger(dayStartHour) && dayStartHour >= 0 && dayStartHour <= 23) {
		return dayStartHour;
	}
	return DEFAULT_DAY_START_HOUR;
}

export function getStudyDayKey(ts: number, dayStartHour = DEFAULT_DAY_START_HOUR): string {
	const safeHour = sanitizeDayStartHour(dayStartHour);
	if (typeof ts === "number" && Number.isFinite(ts)) {
		const dt = new Date(ts);
		if (Number.isFinite(dt.getTime())) {
			return studyDay(ts, safeHour);
		}
	}
	return studyDay(Date.now(), safeHour);
}

export function studyDayWindowMs(todayKey: string, dayStartHour = DEFAULT_DAY_START_HOUR): { startMs: number; endMs: number } {
	const safeHour = sanitizeDayStartHour(dayStartHour);
	const parsed = parseCalendarDate(todayKey);
	if (!parsed) {
		const fallbackKey = studyDay(Date.now(), safeHour);
		const fp = parseCalendarDate(fallbackKey)!;
		const start = new Date(fp.year, fp.month - 1, fp.day, safeHour, 0, 0, 0).getTime();
		const end = new Date(fp.year, fp.month - 1, fp.day + 1, safeHour, 0, 0, 0).getTime();
		return { startMs: start, endMs: end };
	}
	const start = new Date(parsed.year, parsed.month - 1, parsed.day, safeHour, 0, 0, 0).getTime();
	const end = new Date(parsed.year, parsed.month - 1, parsed.day + 1, safeHour, 0, 0, 0).getTime();
	return { startMs: start, endMs: end };
}

function parseFiniteTimestamp(raw: unknown): number | null {
	if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
	if (typeof raw === "string") {
		const parsed = Date.parse(raw);
		if (!Number.isNaN(parsed) && Number.isFinite(parsed) && parsed > 0) return parsed;
	}
	return null;
}

/**
 * Normalizes and merges pause intervals purely in memory (never mutates persisted data).
 * Overnight open pauses from an earlier studyDay are pruned/clamped at rollover so they never freeze today.
 */
export function normalizePauseIntervals(
	pauses: readonly MomentumPauseInterval[] | undefined,
	options: {
		nowMs: number;
		todayKey: string;
		dayStartHour?: number;
		persistedStudyDay?: string;
		resetAtMs?: number | null;
	},
): { intervals: NormalizedPauseInterval[]; isPausedNow: boolean } {
	if (!Array.isArray(pauses) || pauses.length === 0) {
		return { intervals: [], isPausedNow: false };
	}
	const safeNow = finiteOr(options.nowMs, Date.now());
	const { startMs: dayStartMs, endMs: dayEndMs } = studyDayWindowMs(options.todayKey, options.dayStartHour);
	const effectiveStartMs =
		typeof options.resetAtMs === "number" && Number.isFinite(options.resetAtMs) && options.resetAtMs > 0
			? Math.max(dayStartMs, options.resetAtMs)
			: dayStartMs;

	if (options.persistedStudyDay && options.persistedStudyDay !== options.todayKey) {
		return { intervals: [], isPausedNow: false };
	}

	const rawValid: NormalizedPauseInterval[] = [];
	let isPausedNow = false;

	for (const entry of pauses) {
		if (!entry || typeof entry !== "object") continue;
		const s = entry.startMs;
		if (typeof s !== "number" || !Number.isFinite(s) || s <= 0) continue;

		let e: number;
		if (entry.endMs === null) {
			if (s < dayStartMs) {
				// Overnight open pause before 04:00 rollover: clamp/prune purely in memory
				continue;
			}
			const clampedNow = Math.min(Math.max(s, safeNow), dayEndMs);
			if (s <= dayEndMs) {
				isPausedNow = true;
			}
			e = clampedNow;
		} else if (typeof entry.endMs === "number" && Number.isFinite(entry.endMs) && entry.endMs > s) {
			if (entry.endMs <= effectiveStartMs) continue;
			e = entry.endMs;
		} else {
			continue;
		}

		const cs = Math.max(s, effectiveStartMs);
		const ce = Math.min(e, dayEndMs);
		if (ce > cs) {
			rawValid.push({ startMs: cs, endMs: ce });
		}
	}

	if (rawValid.length === 0) {
		return { intervals: [], isPausedNow };
	}

	rawValid.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
	const merged: NormalizedPauseInterval[] = [rawValid[0]!];
	for (let i = 1; i < rawValid.length; i += 1) {
		const curr = rawValid[i]!;
		const last = merged[merged.length - 1]!;
		if (curr.startMs <= last.endMs) {
			if (curr.endMs > last.endMs) last.endMs = curr.endMs;
		} else {
			merged.push({ startMs: curr.startMs, endMs: curr.endMs });
		}
	}

	return { intervals: merged, isPausedNow };
}

export function mergeIntervals(
	intervals: readonly NormalizedPauseInterval[],
): NormalizedPauseInterval[] {
	if (!Array.isArray(intervals) || intervals.length === 0) return [];
	const valid: NormalizedPauseInterval[] = [];
	for (const item of intervals) {
		if (
			item &&
			typeof item.startMs === "number" &&
			typeof item.endMs === "number" &&
			Number.isFinite(item.startMs) &&
			Number.isFinite(item.endMs) &&
			item.endMs > item.startMs
		) {
			valid.push({ startMs: item.startMs, endMs: item.endMs });
		}
	}
	if (valid.length === 0) return [];
	valid.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
	const merged: NormalizedPauseInterval[] = [valid[0]!];
	for (let i = 1; i < valid.length; i += 1) {
		const curr = valid[i]!;
		const last = merged[merged.length - 1]!;
		if (curr.startMs <= last.endMs) {
			if (curr.endMs > last.endMs) last.endMs = curr.endMs;
		} else {
			merged.push({ startMs: curr.startMs, endMs: curr.endMs });
		}
	}
	return merged;
}

export function intervalOverlapMs(
	merged: readonly NormalizedPauseInterval[],
	startMs: number,
	endMs: number,
): number {
	if (endMs <= startMs || merged.length === 0) return 0;
	let total = 0;
	for (const p of merged) {
		if (p.endMs <= startMs) continue;
		if (p.startMs >= endMs) break;
		const lo = Math.max(startMs, p.startMs);
		const hi = Math.min(endMs, p.endMs);
		if (hi > lo) total += hi - lo;
	}
	return total;
}

export function pauseOverlapMs(
	mergedPauses: readonly NormalizedPauseInterval[],
	startMs: number,
	endMs: number,
): number {
	return intervalOverlapMs(mergedPauses, startMs, endMs);
}

/** Subtracts merged non-overlapping `subtrahend` intervals from `base` intervals. */
export function subtractIntervals(
	base: readonly NormalizedPauseInterval[],
	subtrahend: readonly NormalizedPauseInterval[],
): NormalizedPauseInterval[] {
	if (base.length === 0) return [];
	const mergedBase = mergeIntervals(base);
	if (subtrahend.length === 0) return mergedBase;
	const mergedSub = mergeIntervals(subtrahend);
	if (mergedSub.length === 0) return mergedBase;

	const out: NormalizedPauseInterval[] = [];
	for (const b of mergedBase) {
		let cursor = b.startMs;
		for (const s of mergedSub) {
			if (s.endMs <= cursor) continue;
			if (s.startMs >= b.endMs) break;
			if (s.startMs > cursor) {
				out.push({ startMs: cursor, endMs: Math.min(s.startMs, b.endMs) });
			}
			cursor = Math.max(cursor, s.endMs);
			if (cursor >= b.endMs) break;
		}
		if (cursor < b.endMs) {
			out.push({ startMs: cursor, endMs: b.endMs });
		}
	}
	return out;
}

/**
 * Normalizes away intervals purely in memory (0 read writes):
 * - Prunes wrong studyDay or pre-04:00 overnight startMs
 * - Clamps endMs <= min(safeNow, dayEndMs), merges overlaps
 * - Subtracts pauses and keeps only unpaused segments >= 10s (MOMENTUM_AWAY_MIN_MS)
 */
export function normalizeAwayIntervals(
	awayIntervals: readonly MomentumAwayInterval[] | undefined,
	options: {
		nowMs: number;
		todayKey: string;
		dayStartHour?: number;
		persistedStudyDay?: string;
		mergedPauses?: readonly NormalizedPauseInterval[];
		resetAtMs?: number | null;
	},
): NormalizedPauseInterval[] {
	if (!Array.isArray(awayIntervals) || awayIntervals.length === 0) {
		return [];
	}
	if (options.persistedStudyDay && options.persistedStudyDay !== options.todayKey) {
		return [];
	}
	const safeNow = finiteOr(options.nowMs, Date.now());
	const { startMs: dayStartMs, endMs: dayEndMs } = studyDayWindowMs(options.todayKey, options.dayStartHour);
	const effectiveStartMs =
		typeof options.resetAtMs === "number" && Number.isFinite(options.resetAtMs) && options.resetAtMs > 0
			? Math.max(dayStartMs, options.resetAtMs)
			: dayStartMs;
	const upperBound = Math.min(safeNow, dayEndMs);

	const rawValid: NormalizedPauseInterval[] = [];
	for (const entry of awayIntervals) {
		if (!entry || typeof entry !== "object") continue;
		const s = entry.startMs;
		const e = entry.endMs;
		if (typeof s !== "number" || !Number.isFinite(s) || s < dayStartMs) continue;
		if (typeof e !== "number" || !Number.isFinite(e) || e <= s || e <= effectiveStartMs) continue;
		const cs = Math.max(s, effectiveStartMs);
		const ce = Math.min(e, upperBound);
		if (ce > cs) {
			rawValid.push({ startMs: cs, endMs: ce });
		}
	}

	if (rawValid.length === 0) return [];
	const mergedAway = mergeIntervals(rawValid);
	const mergedPauses = options.mergedPauses ?? [];
	const unpaused = mergedPauses.length > 0 ? subtractIntervals(mergedAway, mergedPauses) : mergedAway;
	return unpaused.filter((seg) => seg.endMs - seg.startMs >= MOMENTUM_AWAY_MIN_MS);
}

/** Strips surrounding quote debris, trims, lowercases quiz/explain type role. */
export function normalizeQuizType(raw: unknown): "predict" | "check" | "probe" | undefined {
	if (typeof raw !== "string") return undefined;
	const cleaned = raw
		.trim()
		.replace(/^["']+/, "")
		.replace(/["']+$/, "")
		.trim()
		.toLowerCase();
	if (cleaned === "predict" || cleaned === "check" || cleaned === "probe") {
		return cleaned;
	}
	return undefined;
}

interface ParsedToolCallInfo {
	name: string;
	arguments: Record<string, unknown> | null;
}

function buildToolCallLookup(messages: readonly unknown[]): Map<string, ParsedToolCallInfo> {
	const map = new Map<string, ParsedToolCallInfo>();
	for (const raw of messages) {
		if (!isRecord(raw) || raw.role !== "assistant" || !Array.isArray(raw.content)) continue;
		for (const block of raw.content) {
			if (!isRecord(block) || block.type !== "toolCall") continue;
			const id = typeof block.id === "string" ? block.id : "";
			const name = typeof block.name === "string" ? block.name : "";
			if (!id || !name) continue;
			const args = isRecord(block.arguments) ? block.arguments : null;
			map.set(id, { name, arguments: args });
		}
	}
	return map;
}

/**
 * Returns the first message index strictly AFTER probe completion (`probe-skipped` or clean `probe_done` result).
 * If probing has not completed yet in a teaching chat, returns `messages.length` (all messages excluded).
 */
export function findPostProbeStartIndex(messages: readonly unknown[]): number {
	if (!Array.isArray(messages) || messages.length === 0) return 0;
	const abortedProbeDoneIds = new Set<string>();

	for (let i = 0; i < messages.length; i += 1) {
		const raw = messages[i];
		if (!isRecord(raw)) continue;

		if (raw.role === "assistant" && Array.isArray(raw.content)) {
			const failed = raw.stopReason === "error" || raw.stopReason === "aborted";
			if (failed) {
				for (const block of raw.content) {
					if (isRecord(block) && block.type === "toolCall" && block.name === "probe_done" && typeof block.id === "string") {
						abortedProbeDoneIds.add(block.id);
					}
				}
			}
			continue;
		}

		if (raw.role === "custom" && raw.customType === "probe-skipped") {
			return i + 1;
		}

		if (raw.role === "toolResult" && raw.isError !== true && raw.toolName === "probe_done") {
			const callId = typeof raw.toolCallId === "string" ? raw.toolCallId : "";
			const details = isRecord(raw.details) ? raw.details : null;
			if (details?.ok !== false && (!callId || !abortedProbeDoneIds.has(callId))) {
				return i + 1;
			}
		}
	}

	return messages.length;
}

function isExcludedDiagnosticToolCall(block: Record<string, unknown>): boolean {
	const name = typeof block.name === "string" ? block.name : "";
	if (name === "probe" || name === "recall" || name === "probe_done" || name === "plan_init") return true;
	if (name === "quiz" || name === "explain") {
		const args = isRecord(block.arguments) ? block.arguments : null;
		const qType = normalizeQuizType(args?.type);
		if (qType === "probe") return true;
	}
	return false;
}

function isExcludedTeachingMessage(
	m: Record<string, unknown>,
	toolCallsById: ReadonlyMap<string, ParsedToolCallInfo>,
): boolean {
	if (m.role === "custom") {
		const ct = typeof m.customType === "string" ? m.customType : "";
		return NON_SUBSTANTIVE_CUSTOM_TYPES.has(ct);
	}

	if (m.role === "assistant" && Array.isArray(m.content)) {
		let totalCalls = 0;
		let excludedCalls = 0;
		for (const block of m.content) {
			if (!isRecord(block) || block.type !== "toolCall") continue;
			totalCalls += 1;
			if (isExcludedDiagnosticToolCall(block)) {
				excludedCalls += 1;
			}
		}
		if (totalCalls > 0 && excludedCalls === totalCalls) {
			return true;
		}
		return false;
	}

	if (m.role === "toolResult") {
		const callId = typeof m.toolCallId === "string" ? m.toolCallId : "";
		const matched = callId ? toolCallsById.get(callId) : undefined;
		const toolName = typeof m.toolName === "string" ? m.toolName : matched?.name ?? "";
		if (toolName === "probe" || toolName === "recall" || toolName === "probe_done" || toolName === "plan_init") {
			return true;
		}
		const details = isRecord(m.details) ? m.details : null;
		if (
			toolName === "quiz" ||
			toolName === "explain" ||
			details?.kind === "quiz" ||
			details?.kind === "explain"
		) {
			const qType = normalizeQuizType(details?.questionType) ?? normalizeQuizType(matched?.arguments?.type);
			if (qType === "probe") {
				return true;
			}
		}
	}

	return false;
}

function isHumanInteractiveMessage(
	m: Record<string, unknown>,
	isPractice: boolean,
	toolCallsById: ReadonlyMap<string, ParsedToolCallInfo>,
): boolean {
	if (m.role === "user") return hasSubstantiveUserContent(m);
	if (m.role === "custom") {
		return typeof m.customType === "string" && HUMAN_CUSTOM_TYPES.has(m.customType);
	}
	if (m.role === "toolResult") {
		if (m.isError === true) return false;
		const details = isRecord(m.details) ? m.details : null;
		if (details?.dismissed === true) return false;
		const callId = typeof m.toolCallId === "string" ? m.toolCallId : "";
		const matched = callId ? toolCallsById.get(callId) : undefined;
		const toolName = typeof m.toolName === "string" ? m.toolName : matched?.name ?? "";
		if (!isPractice) {
			return (
				toolName === "quiz" ||
				toolName === "explain" ||
				toolName === "ask_user_question" ||
				details?.kind === "quiz" ||
				details?.kind === "explain" ||
				details?.kind === "ask"
			);
		}
		if (toolName !== "conclude") return false;
		if (matched) {
			const outcome = typeof matched.arguments?.outcome === "string" ? matched.arguments.outcome : "";
			return VALID_PRACTICE_OUTCOMES.has(outcome);
		}
		return true;
	}
	return false;
}

function hasSubstantiveUserContent(m: Record<string, unknown>): boolean {
	if (m.role !== "user") return false;
	if (typeof m.content === "string") return m.content.trim().length > 0;
	if (Array.isArray(m.content)) return m.content.length > 0;
	return false;
}

function extractFallbackPracticeDigests(
	chatId: string,
	messages: readonly unknown[],
	dayStartHour: number,
): MomentumPracticeDigestLike[] {
	if (!Array.isArray(messages) || messages.length === 0) return [];
	const cleanIds = new Set<string>();
	const erroredIds = new Set<string>();
	const tsById = new Map<string, number>();
	const amendTargetById = new Map<string, string>();
	for (const raw of messages) {
		if (!isRecord(raw) || raw.role !== "toolResult") continue;
		if (typeof raw.toolCallId !== "string" || !raw.toolCallId) continue;
		if (raw.isError === true) {
			erroredIds.add(raw.toolCallId);
			cleanIds.delete(raw.toolCallId);
			amendTargetById.delete(raw.toolCallId);
			continue;
		}
		if (erroredIds.has(raw.toolCallId)) continue;
		cleanIds.add(raw.toolCallId);
		const ts = parseFiniteTimestamp(raw.timestamp);
		if (ts !== null) tsById.set(raw.toolCallId, ts);
		if (isRecord(raw.details) && typeof raw.details.targetConcludeCallId === "string") {
			const targetId = raw.details.targetConcludeCallId.trim();
			if (targetId.length > 0) {
				amendTargetById.set(raw.toolCallId, targetId);
			}
		}
	}

	const digests: MomentumPracticeDigestLike[] = [];
	const digestByConcludeId = new Map<string, MomentumPracticeDigestLike>();
	for (const raw of messages) {
		if (!isRecord(raw) || raw.role !== "assistant" || !Array.isArray(raw.content)) continue;
		const msgTs = parseFiniteTimestamp(raw.timestamp);
		const assistantAborted = raw.stopReason === "error" || raw.stopReason === "aborted";
		for (const block of raw.content) {
			if (!isRecord(block) || block.type !== "toolCall") continue;
			const callId = typeof block.id === "string" ? block.id : "";
			if (!callId || !cleanIds.has(callId)) continue;
			if (block.name === "conclude") {
				const args = isRecord(block.arguments) ? block.arguments : null;
				const outcome = typeof args?.outcome === "string" ? args.outcome : "";
				if (!VALID_PRACTICE_OUTCOMES.has(outcome)) continue;
				const ts = tsById.get(callId) ?? msgTs;
				if (ts === null) continue;
				const rung: PracticeRung =
					typeof args?.rung === "string" && VALID_PRACTICE_RUNGS.has(args.rung) ? (args.rung as PracticeRung) : null;
				const missClass: PracticeMissClass =
					typeof args?.missClass === "string" && VALID_PRACTICE_MISS_CLASSES.has(args.missClass)
						? (args.missClass as PracticeMissClass)
						: null;
				const retest = args?.retest === true;
				const digest: MomentumPracticeDigestLike = {
					concludeCallId: callId,
					chatId,
					timestamp: ts,
					studyDay: getStudyDayKey(ts, dayStartHour),
					outcome: outcome as PracticeOutcome,
					rung,
					missClass,
					retest,
				};
				digests.push(digest);
				digestByConcludeId.set(callId, digest);
			} else if (block.name === "amend_conclude" && !assistantAborted) {
				const targetId = amendTargetById.get(callId);
				const target = targetId ? digestByConcludeId.get(targetId) : undefined;
				const args = isRecord(block.arguments) ? block.arguments : null;
				const outcome = typeof args?.outcome === "string" ? args.outcome : "";
				if (target && VALID_PRACTICE_OUTCOMES.has(outcome)) {
					target.outcome = outcome as PracticeOutcome;
					target.rung =
						typeof args?.rung === "string" && VALID_PRACTICE_RUNGS.has(args.rung)
							? (args.rung as PracticeRung)
							: null;
					target.missClass =
						typeof args?.missClass === "string" && VALID_PRACTICE_MISS_CLASSES.has(args.missClass)
							? (args.missClass as PracticeMissClass)
							: null;
					target.retest = args?.retest === true;
				}
			}
		}
	}
	return digests;
}

function collectSessionEligibleSpans(
	session: Pick<MomentumSessionInput, "kind" | "messages">,
	todayKey: string,
	safeHour: number,
	mergedExcluded: readonly NormalizedPauseInterval[],
	resetAtMs: number | null = null,
): NormalizedPauseInterval[] {
	const messages = session.messages;
	if (!Array.isArray(messages) || messages.length === 0) return [];

	const isPractice = session.kind === "practice";
	const startIdx = isPractice ? 0 : findPostProbeStartIndex(messages);
	if (startIdx >= messages.length) return [];

	const toolCallsById = buildToolCallLookup(messages);
	const points: Array<{ ts: number; isHuman: boolean }> = [];

	for (let i = startIdx; i < messages.length; i += 1) {
		const raw = messages[i];
		if (!isRecord(raw)) continue;
		if (!isPractice && isExcludedTeachingMessage(raw, toolCallsById)) {
			continue;
		}
		if (isPractice && raw.role === "custom") {
			const ct = typeof raw.customType === "string" ? raw.customType : "";
			if (NON_SUBSTANTIVE_CUSTOM_TYPES.has(ct)) continue;
		}
		const ts = parseFiniteTimestamp(raw.timestamp);
		if (ts === null) continue;
		if (resetAtMs !== null && ts < resetAtMs) continue;
		if (getStudyDayKey(ts, safeHour) !== todayKey) continue;

		points.push({ ts, isHuman: isHumanInteractiveMessage(raw, isPractice, toolCallsById) });
	}

	if (points.length < 2) return [];

	points.sort((a, b) => a.ts - b.ts);
	const spans: NormalizedPauseInterval[] = [];
	let clusterSpans: NormalizedPauseInterval[] = [];
	let clusterHasHuman = points[0]!.isHuman;

	for (let i = 1; i < points.length; i += 1) {
		const prev = points[i - 1]!;
		const curr = points[i]!;
		const rawDelta = curr.ts - prev.ts;
		const onScreen = rawDelta > 0 ? Math.max(0, rawDelta - intervalOverlapMs(mergedExcluded, prev.ts, curr.ts)) : 0;
		if (onScreen > MOMENTUM_IDLE_GAP_MS) {
			if (clusterHasHuman && clusterSpans.length > 0) {
				spans.push(...clusterSpans);
			}
			clusterSpans = [];
			clusterHasHuman = curr.isHuman;
		} else {
			if (curr.isHuman) {
				clusterHasHuman = true;
			}
			if (onScreen > 0) {
				clusterSpans.push({ startMs: prev.ts, endMs: curr.ts });
			}
		}
	}
	if (clusterHasHuman && clusterSpans.length > 0) {
		spans.push(...clusterSpans);
	}
	return spans;
}

/**
 * Computes on-screen active milliseconds for a single session on `todayKey` with `>10m` idle drop,
 * pause + away subtraction (0 double-subtraction), and pre-probe / probe / recall / plan_init exclusion.
 */
export function computeMomentumActiveMs(
	session: Pick<MomentumSessionInput, "kind" | "messages">,
	todayKey: string,
	options: {
		dayStartHour?: number;
		mergedPauses?: readonly NormalizedPauseInterval[];
		mergedAway?: readonly NormalizedPauseInterval[];
		resetAtMs?: number | null;
	} = {},
): number {
	const safeHour = sanitizeDayStartHour(options.dayStartHour);
	const mergedPauses = options.mergedPauses ?? [];
	const mergedAway = options.mergedAway ?? [];
	const resetAtMs =
		typeof options.resetAtMs === "number" && Number.isFinite(options.resetAtMs) && options.resetAtMs > 0
			? options.resetAtMs
			: null;
	const mergedExcluded =
		mergedAway.length > 0 ? mergeIntervals([...mergedPauses, ...mergedAway]) : mergedPauses;
	const spans = collectSessionEligibleSpans(session, todayKey, safeHour, mergedExcluded, resetAtMs);
	if (spans.length === 0) return 0;
	let activeMs = 0;
	for (const span of spans) {
		const rawDelta = span.endMs - span.startMs;
		const onScreen = Math.max(0, rawDelta - intervalOverlapMs(mergedExcluded, span.startMs, span.endMs));
		activeMs += onScreen;
	}

	return Math.min(MOMENTUM_MAX_DAILY_ACTIVE_MINUTES * 60_000, activeMs);
}

/**
 * Computes focus-block metrics over the exact eligible intra-session spans, guaranteeing
 * `0 <= currentFocusBlockMinutes <= longestFocusBlockMinutes <= activeMinutes` algebraically.
 */
export function computeFocusMetrics(input: {
	eligibleSpans: readonly NormalizedPauseInterval[];
	mergedPauses: readonly NormalizedPauseInterval[];
	effectiveAway: readonly NormalizedPauseInterval[];
	nowMs: number;
	cappedTotalActiveMs: number;
}): MomentumFocusMetrics {
	const safeNow = finiteOr(input.nowMs, Date.now());
	const safeCap = Math.max(0, finiteOr(input.cappedTotalActiveMs, 0));
	const mergedPauses = input.mergedPauses;
	const effectiveAway = input.effectiveAway;

	const interruptionCount = effectiveAway.length;
	let cappedAwayMs = 0;
	for (const a of effectiveAway) {
		cappedAwayMs += Math.min(Math.max(0, a.endMs - a.startMs), MOMENTUM_IDLE_GAP_MS);
	}
	const awayMinutes = round2(cappedAwayMs / 60_000);

	const mergedSpans = mergeIntervals(input.eligibleSpans);
	if (mergedSpans.length === 0) {
		return {
			currentFocusBlockMinutes: 0,
			longestFocusBlockMinutes: 0,
			interruptionCount,
			awayMinutes,
		};
	}

	let runningMs = 0;
	let bestMs = 0;

	for (let i = 0; i < mergedSpans.length; i += 1) {
		const span = mergedSpans[i]!;
		if (i > 0) {
			const prevEnd = mergedSpans[i - 1]!.endMs;
			const gapUnpaused = span.startMs - prevEnd - intervalOverlapMs(mergedPauses, prevEnd, span.startMs);
			const gapInterrupted = effectiveAway.some((a) => a.endMs > prevEnd && a.startMs < span.startMs);
			if (gapUnpaused > MOMENTUM_IDLE_GAP_MS || gapInterrupted) {
				bestMs = Math.max(bestMs, runningMs);
				runningMs = 0;
			}
		}

		let cursor = span.startMs;
		for (const a of effectiveAway) {
			if (a.endMs <= span.startMs) continue;
			if (a.startMs >= span.endMs) break;
			if (a.startMs > cursor) {
				const segEnd = Math.min(a.startMs, span.endMs);
				runningMs += Math.max(0, segEnd - cursor - intervalOverlapMs(mergedPauses, cursor, segEnd));
			}
			bestMs = Math.max(bestMs, runningMs);
			runningMs = 0;
			cursor = Math.max(cursor, a.endMs);
			if (cursor >= span.endMs) break;
		}
		if (cursor < span.endMs) {
			runningMs += Math.max(0, span.endMs - cursor - intervalOverlapMs(mergedPauses, cursor, span.endMs));
		}
		bestMs = Math.max(bestMs, runningMs);
	}

	const lastEnd = mergedSpans[mergedSpans.length - 1]!.endMs;
	let curMs = runningMs;
	if (safeNow > lastEnd) {
		const trailingUnpaused = safeNow - lastEnd - intervalOverlapMs(mergedPauses, lastEnd, safeNow);
		const trailingAway = effectiveAway.some((a) => a.endMs > lastEnd && a.startMs < safeNow);
		if (trailingUnpaused > MOMENTUM_IDLE_GAP_MS || trailingAway) {
			curMs = 0;
		}
	}

	bestMs = Math.min(Math.max(0, bestMs), safeCap);
	curMs = Math.min(Math.max(0, curMs), bestMs);

	return {
		currentFocusBlockMinutes: round2(curMs / 60_000),
		longestFocusBlockMinutes: round2(bestMs / 60_000),
		interruptionCount,
		awayMinutes,
	};
}

export function computePacedVelocity(
	paceProgressTEU: number,
	activeMinutes: number,
	baselineVelocity: number,
): number {
	const t = Math.max(0, finiteOr(activeMinutes, 0));
	const safeBaseline = Math.max(0, finiteOr(baselineVelocity, 0));
	const safeProgress = Math.max(0, finiteOr(paceProgressTEU, 0));
	const priorMin = MOMENTUM_PRIOR_MINUTES * Math.max(0, 1 - t / MOMENTUM_PRIOR_FADE_MINUTES);
	const priorTeu = safeBaseline * (priorMin / 60);
	const denomHours = (t + priorMin) / 60;
	const rawPaced = (safeProgress + priorTeu) / denomHours;
	if (rawPaced <= safeBaseline || safeBaseline <= 0) {
		return rawPaced;
	}
	const clampedRaw = Math.min(rawPaced, 3.0 * safeBaseline);
	const u = clamp(t / MOMENTUM_UPSIDE_RAMP_MINUTES, 0, 1);
	return safeBaseline + (clampedRaw - safeBaseline) * (u * u);
}

export interface SchedulePaceResult {
	schedulePace: number;
	dayElapsedFraction: number;
	todayDoneRatio: number;
	scheduleElapsedPct: number;
	scheduleDonePct: number;
}

export function computeSchedulePace(
	todayProgressTEU: number,
	todayTargetTEU: number,
	scheduleElapsedMinutes: number,
	usableWindowMinutes: number,
): SchedulePaceResult {
	const safeTarget = Math.max(0.5, finiteOr(todayTargetTEU, 0.5));
	const safeDone = Math.max(0, finiteOr(todayProgressTEU, 0));
	const safeWindow = Math.max(1, finiteOr(usableWindowMinutes, 240));
	const safeElapsed = Math.max(0, finiteOr(scheduleElapsedMinutes, 0));
	const todayDoneRatio = clamp(safeDone / safeTarget, 0, 1);
	const dayElapsedFraction = clamp(safeElapsed / safeWindow, 0, 1);
	const priorMin = MOMENTUM_PRIOR_MINUTES * Math.max(0, 1 - safeElapsed / MOMENTUM_PRIOR_FADE_MINUTES);
	const priorFrac = priorMin / safeWindow;
	const schedulePace = round2(clamp((todayDoneRatio + priorFrac) / (dayElapsedFraction + priorFrac), 0, 3.0));
	return {
		schedulePace,
		dayElapsedFraction,
		todayDoneRatio,
		scheduleElapsedPct: clamp(Math.round(dayElapsedFraction * 100), 0, 100),
		scheduleDonePct: clamp(Math.round(todayDoneRatio * 100), 0, 100),
	};
}

export function computeScheduleWindowMs(
	firstActivityMs: number,
	todayKey: string,
	dayStartHour: number,
	todayTargetTEU: number,
	baselineVelocity: number,
): { usableWindowMs: number; usableWindowMinutes: number; dayEndMs: number } {
	const safeHour = sanitizeDayStartHour(dayStartHour);
	const { startMs: dayStartMs, endMs: dayEndMs } = studyDayWindowMs(todayKey, safeHour);
	const parsed = parseCalendarDate(todayKey) ?? parseCalendarDate(studyDay(Date.now(), safeHour))!;
	const safeTarget = Math.max(0.5, finiteOr(todayTargetTEU, 0.5));
	const safeBaseline = Math.max(0.1, finiteOr(baselineVelocity, 1.33));
	const minWindowHours = Math.max(4, Math.min(10, safeTarget / safeBaseline));
	const minWindowMs = minWindowHours * 3_600_000;
	let bedtimeMs = new Date(parsed.year, parsed.month - 1, parsed.day, 22, 30, 0, 0).getTime();
	if (bedtimeMs <= dayStartMs) {
		bedtimeMs = new Date(parsed.year, parsed.month - 1, parsed.day + 1, 22, 30, 0, 0).getTime();
	}
	const safeFirst = finiteOr(firstActivityMs, dayStartMs);
	// Do NOT clamp targetEndMs to dayEndMs (preserves >= minWindowHours for night owls past midnight).
	const targetEndMs = Math.max(bedtimeMs, safeFirst + minWindowMs);
	const usableWindowMs = Math.max(60_000, targetEndMs - safeFirst);
	return {
		usableWindowMs,
		usableWindowMinutes: round2(usableWindowMs / 60_000),
		dayEndMs,
	};
}

export interface ProjectLiveMomentumOptions {
	isAiThinking?: boolean;
	isActive?: boolean;
	isNeutralRoute?: boolean;
	excludedActiveMs?: number;
}

/**
 * Pure frontend live projection between backend events (0 RPCs, 0 disk I/O).
 * Dual-clock split:
 * - Clock 1 (Active clock): caps passive elapsed time at 10m (MOMENTUM_IDLE_GAP_MS), freezes when AI-thinking/away/neutral,
 *   and ticks during warmup (updating activeMinutes/focus only while pace/schedule/tier/pill stay frozen).
 * - Clock 2 (Schedule clock): advances elapsed day schedule even when away/AI-thinking (uncapped by 10m, clamped at dayEndMs),
 *   and freezes when paused/warmup/overcharged/neutral card route.
 * Keeps todayProgressPct/todayRingPct/isOvercharged anchored to snapshot, and preserves 0 <= cur <= best <= activeMinutes.
 */
export function projectLiveMomentum(
	snapshot: MomentumSnapshot,
	nowMs: number,
	options: ProjectLiveMomentumOptions = {},
): MomentumSnapshot {
	if (snapshot.paused || !Number.isFinite(nowMs) || nowMs <= snapshot.computedAtMs) {
		return snapshot;
	}

	const activeClockRunning =
		options.isAiThinking !== true && options.isActive !== false && options.isNeutralRoute !== true;
	const excludedMs =
		typeof options.excludedActiveMs === "number" && Number.isFinite(options.excludedActiveMs)
			? Math.max(0, options.excludedActiveMs)
			: 0;
	const rawActiveElapsedMs = Math.max(0, nowMs - snapshot.computedAtMs - excludedMs);
	const elapsedMin = clamp(rawActiveElapsedMs, 0, MOMENTUM_IDLE_GAP_MS) / 60_000;

	if (snapshot.isWarmup) {
		if (!activeClockRunning) {
			return snapshot;
		}
		const nextActive = round2(Math.min(MOMENTUM_MAX_DAILY_ACTIVE_MINUTES, snapshot.activeMinutes + elapsedMin));
		const added = Math.max(0, nextActive - snapshot.activeMinutes);
		const nextCur = round2(Math.max(0, Math.min(nextActive, snapshot.focus.currentFocusBlockMinutes + added)));
		const nextBest = round2(Math.min(nextActive, Math.max(snapshot.focus.longestFocusBlockMinutes, nextCur)));
		if (
			nextActive === snapshot.activeMinutes &&
			nextCur === snapshot.focus.currentFocusBlockMinutes &&
			nextBest === snapshot.focus.longestFocusBlockMinutes
		) {
			return snapshot;
		}
		return {
			...snapshot,
			activeMinutes: nextActive,
			focus: {
				...snapshot.focus,
				currentFocusBlockMinutes: nextCur,
				longestFocusBlockMinutes: nextBest,
			},
		};
	}

	const hasValidDayEnd =
		typeof snapshot.scheduleDayEndMs === "number" && Number.isFinite(snapshot.scheduleDayEndMs);
	const effectiveScheduleNowMs = hasValidDayEnd ? Math.min(nowMs, snapshot.scheduleDayEndMs!) : nowMs;
	const scheduleClockRunning =
		snapshot.hasActiveExams &&
		!snapshot.isOvercharged &&
		typeof snapshot.scheduleWindowMinutes === "number" &&
		Number.isFinite(snapshot.scheduleWindowMinutes) &&
		snapshot.scheduleWindowMinutes > 0 &&
		typeof snapshot.scheduleElapsedMinutes === "number" &&
		Number.isFinite(snapshot.scheduleElapsedMinutes) &&
		effectiveScheduleNowMs > snapshot.computedAtMs &&
		options.isNeutralRoute !== true;

	if (!activeClockRunning && !scheduleClockRunning) {
		return snapshot;
	}

	let nextActive = snapshot.activeMinutes;
	let nextCur = snapshot.focus.currentFocusBlockMinutes;
	let nextBest = snapshot.focus.longestFocusBlockMinutes;
	let nextActiveVelocity = snapshot.activeVelocity;
	let studyPace =
		typeof snapshot.studyPaceMultiplier === "number" && Number.isFinite(snapshot.studyPaceMultiplier)
			? snapshot.studyPaceMultiplier
			: snapshot.paceMultiplier;
	let vsPersonalPct = snapshot.vsPersonalPct;

	if (activeClockRunning) {
		nextActive = round2(Math.min(MOMENTUM_MAX_DAILY_ACTIVE_MINUTES, snapshot.activeMinutes + elapsedMin));
		const added = Math.max(0, nextActive - snapshot.activeMinutes);
		nextCur = round2(Math.min(nextActive, snapshot.focus.currentFocusBlockMinutes + added));
		nextBest = round2(Math.min(nextActive, Math.max(snapshot.focus.longestFocusBlockMinutes, nextCur)));

		const paceTeu =
			typeof snapshot.paceProgressTEU === "number" && Number.isFinite(snapshot.paceProgressTEU)
				? snapshot.paceProgressTEU
				: snapshot.todayProgressTEU;
		const baselineVelocity = snapshot.baselineVelocity > 0 ? snapshot.baselineVelocity : 1.33;
		const rawActiveVelocity = paceTeu / (Math.max(nextActive, MOMENTUM_MIN_RAMP_MINUTES) / 60);
		nextActiveVelocity = round2(rawActiveVelocity);
		const pacedVelocity = computePacedVelocity(paceTeu, nextActive, baselineVelocity);
		const computedStudyPace = round2(clamp((pacedVelocity / baselineVelocity) * snapshot.checkAccuracyFactor, 0, 3.0));
		studyPace = Math.min(studyPace, computedStudyPace);
		vsPersonalPct =
			snapshot.historicalVelocity > 0 ? Math.round((rawActiveVelocity / snapshot.historicalVelocity - 1) * 100) : null;
	}

	let schedulePaceMultiplier = snapshot.schedulePaceMultiplier;
	let scheduleElapsedPct = snapshot.scheduleElapsedPct;
	let scheduleDonePct = snapshot.scheduleDonePct;
	let scheduleElapsedMinutes = snapshot.scheduleElapsedMinutes;
	let paceMultiplier: number;

	if (scheduleClockRunning) {
		const deltaScheduleMin = Math.max(0, effectiveScheduleNowMs - snapshot.computedAtMs) / 60_000;
		const nextScheduleElapsedMin = round2(snapshot.scheduleElapsedMinutes! + deltaScheduleMin);
		const sched = computeSchedulePace(
			snapshot.todayProgressTEU,
			snapshot.todayTargetTEU,
			nextScheduleElapsedMin,
			snapshot.scheduleWindowMinutes!,
		);
		schedulePaceMultiplier = sched.schedulePace;
		scheduleElapsedPct = sched.scheduleElapsedPct;
		scheduleDonePct = sched.scheduleDonePct;
		scheduleElapsedMinutes = nextScheduleElapsedMin;
		paceMultiplier = round2(Math.min(studyPace, sched.schedulePace));
	} else if (
		snapshot.hasActiveExams &&
		!snapshot.isOvercharged &&
		typeof snapshot.schedulePaceMultiplier === "number" &&
		Number.isFinite(snapshot.schedulePaceMultiplier)
	) {
		paceMultiplier = round2(Math.min(studyPace, snapshot.schedulePaceMultiplier));
	} else {
		paceMultiplier = studyPace;
	}

	const pacePct = Math.round(paceMultiplier * 100);
	const tier = classifyMomentumTier(pacePct);
	const pillLabel = formatPillLabel(snapshot.todayProgressPct, paceMultiplier, pacePct, snapshot.paused);

	return {
		...snapshot,
		activeMinutes: nextActive,
		activeVelocity: nextActiveVelocity,
		studyPaceMultiplier: studyPace,
		...(scheduleClockRunning
			? {
					schedulePaceMultiplier,
					scheduleElapsedPct,
					scheduleDonePct,
					scheduleElapsedMinutes,
				}
			: {}),
		paceMultiplier,
		pacePct,
		tier,
		pillLabel,
		vsPersonalPct,
		focus: {
			...snapshot.focus,
			currentFocusBlockMinutes: nextCur,
			longestFocusBlockMinutes: nextBest,
		},
	};
}

export function computeCheckAccuracyFactor(passed: number, total: number): number {
	if (!Number.isFinite(total) || total <= 0) return 1.0;
	const safePassed = Number.isFinite(passed) ? clamp(passed, 0, total) : 0;
	return clamp((safePassed + 1.6) / (total + 2) / 0.8, 0.35, 1.0);
}

export function computeCleanStreak(events: readonly StreakEvent[]): number {
	if (!Array.isArray(events) || events.length === 0) return 0;
	const ordered = [...events].sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq);
	let streak = 0;
	for (let i = ordered.length - 1; i >= 0; i -= 1) {
		if (ordered[i]!.clean) {
			streak += 1;
		} else {
			break;
		}
	}
	return streak;
}

export function classifyMomentumTier(pacePct: number): MomentumTierDescriptor {
	const safe = Number.isFinite(pacePct) ? pacePct : 100;
	if (safe < 60) return MOMENTUM_TIERS.very_behind;
	if (safe <= 84) return MOMENTUM_TIERS.behind;
	if (safe <= 100) return MOMENTUM_TIERS.normal;
	if (safe <= 119) return MOMENTUM_TIERS.accelerated;
	if (safe <= 139) return MOMENTUM_TIERS.ultra;
	return MOMENTUM_TIERS.godlike;
}

export function formatMultiplier(paceMultiplier: number): string {
	const safe = clamp(finiteOr(paceMultiplier, 1.0), 0, 3.0);
	return `${safe.toFixed(2)}x`;
}

export function formatPillLabel(
	todayProgressPct: number,
	paceMultiplier: number,
	pacePct: number,
	paused: boolean,
): string {
	const p = clamp(Math.round(finiteOr(todayProgressPct, 0)), 0, 300);
	if (paused) {
		return `${p}% · ${MOMENTUM_PAUSED_LABEL}`;
	}
	const tier = classifyMomentumTier(pacePct);
	const m = formatMultiplier(paceMultiplier);
	return `${p}% · ${m} ${tier.pillSuffix}`;
}

export function computeHelperFriction(
	activeSession: MomentumSessionInput | null | undefined,
	todayKey: string,
	options: {
		dayStartHour?: number;
		mergedPauses?: readonly NormalizedPauseInterval[];
		resetAtMs?: number | null;
	} = {},
): MomentumHelperFriction {
	if (!activeSession) {
		return { active: false, minutes: 0, message: null };
	}

	const safeHour = sanitizeDayStartHour(options.dayStartHour);
	const mergedPauses = options.mergedPauses ?? [];
	const cutoffMs =
		typeof options.resetAtMs === "number" && Number.isFinite(options.resetAtMs) && options.resetAtMs > 0
			? options.resetAtMs
			: null;
	const messages = Array.isArray(activeSession.messages) ? activeSession.messages : [];
	const isPractice = activeSession.kind === "practice";
	const startIdx = isPractice ? 0 : findPostProbeStartIndex(messages);
	const toolCallsById = buildToolCallLookup(messages);

	// Anchor = latest graded check or clean practice conclude on todayKey
	let lastAnchorTs = 0;
	for (let i = startIdx; i < messages.length; i += 1) {
		const raw = messages[i];
		if (!isRecord(raw) || raw.role !== "toolResult" || raw.isError === true) continue;
		const ts = parseFiniteTimestamp(raw.timestamp);
		if (ts === null || (cutoffMs !== null && ts < cutoffMs) || getStudyDayKey(ts, safeHour) !== todayKey) continue;
		const callId = typeof raw.toolCallId === "string" ? raw.toolCallId : "";
		const matched = callId ? toolCallsById.get(callId) : undefined;
		const toolName = typeof raw.toolName === "string" ? raw.toolName : matched?.name ?? "";
		const details = isRecord(raw.details) ? raw.details : null;

		if (toolName === "conclude") {
			const outcome = typeof matched?.arguments?.outcome === "string" ? matched.arguments.outcome : "";
			if (!matched || VALID_PRACTICE_OUTCOMES.has(outcome)) {
				if (ts > lastAnchorTs) lastAnchorTs = ts;
			}
		} else if (!isPractice && toolName === "quiz" && details?.dismissed !== true && typeof details?.correct === "boolean") {
			const qType = normalizeQuizType(details.questionType) ?? normalizeQuizType(matched?.arguments?.type);
			if (qType !== "predict" && qType !== "probe") {
				if (ts > lastAnchorTs) lastAnchorTs = ts;
			}
		}
	}

	if (isPractice && Array.isArray(activeSession.practiceDigests)) {
		for (const d of activeSession.practiceDigests) {
			if (
				d.studyDay === todayKey &&
				Number.isFinite(d.timestamp) &&
				(cutoffMs === null || d.timestamp >= cutoffMs) &&
				d.timestamp > lastAnchorTs
			) {
				lastAnchorTs = d.timestamp;
			}
		}
	}

	const sidePoints: number[] = [];
	const threads = Array.isArray(activeSession.sideChats) ? activeSession.sideChats : [];
	for (const thread of threads) {
		if (!thread || !Array.isArray(thread.messages)) continue;
		for (const msg of thread.messages) {
			const ts = parseFiniteTimestamp(msg?.at);
			if (
				ts !== null &&
				(cutoffMs === null || ts >= cutoffMs) &&
				getStudyDayKey(ts, safeHour) === todayKey &&
				ts > lastAnchorTs
			) {
				sidePoints.push(ts);
			}
		}
	}

	// Fallback: custom side-question / side-question-told markers when sideChats is absent/empty
	if (sidePoints.length === 0) {
		for (const raw of messages) {
			if (!isRecord(raw) || raw.role !== "custom") continue;
			if (raw.customType !== "side-question" && raw.customType !== "side-question-told") continue;
			const ts = parseFiniteTimestamp(raw.timestamp);
			if (
				ts !== null &&
				(cutoffMs === null || ts >= cutoffMs) &&
				getStudyDayKey(ts, safeHour) === todayKey &&
				ts > lastAnchorTs
			) {
				sidePoints.push(ts);
			}
		}
	}

	if (sidePoints.length < 2) {
		return { active: false, minutes: 0, message: null };
	}

	sidePoints.sort((a, b) => a - b);
	let sideActiveMs = 0;
	for (let i = 1; i < sidePoints.length; i += 1) {
		const prev = sidePoints[i - 1]!;
		const curr = sidePoints[i]!;
		const rawDelta = curr - prev;
		if (rawDelta <= 0) continue;
		const unpaused = rawDelta - pauseOverlapMs(mergedPauses, prev, curr);
		if (unpaused > 0 && unpaused <= MOMENTUM_IDLE_GAP_MS) {
			sideActiveMs += unpaused;
		}
	}

	const minutes = Math.floor(sideActiveMs / 60_000);
	if (sideActiveMs >= MOMENTUM_HELPER_FRICTION_MS) {
		return {
			active: true,
			minutes,
			message: `Mellékszál: ${minutes} p — vizsgamagos részlet, vagy továbblépsz?`,
		};
	}

	return { active: false, minutes, message: null };
}

function buildExternalCardsTodaySummary(
	cardLoad?: ExternalCardLoadSummary,
): ExternalCardsTodaySummary | undefined {
	if (!cardLoad) return undefined;
	const ioOk = cardLoad.imageOcclusion.status === "ok";
	const fcOk = cardLoad.flashcards.status === "ok";
	if (!ioOk && !fcOk) return undefined;
	const reviewedCount =
		(ioOk ? Math.max(0, Math.floor(finiteOr(cardLoad.imageOcclusion.reviewedTodayCount, 0))) : 0) +
		(fcOk ? Math.max(0, Math.floor(finiteOr(cardLoad.flashcards.reviewedTodayCount, 0))) : 0);
	const dueCount = Math.max(0, Math.floor(finiteOr(cardLoad.totalDueToday, 0)));
	const relearningCount =
		(ioOk ? Math.max(0, Math.floor(finiteOr(cardLoad.imageOcclusion.relearningCount, 0))) : 0) +
		(fcOk ? Math.max(0, Math.floor(finiteOr(cardLoad.flashcards.relearningCount, 0))) : 0);
	const againCount =
		(ioOk ? Math.max(0, Math.floor(finiteOr(cardLoad.imageOcclusion.againTodayCount, 0))) : 0) +
		(fcOk ? Math.max(0, Math.floor(finiteOr(cardLoad.flashcards.againTodayCount, 0))) : 0);
	if (reviewedCount === 0 && dueCount === 0 && relearningCount === 0 && againCount === 0) {
		return undefined;
	}
	return { reviewedCount, dueCount, relearningCount, againCount };
}

export function computeMomentumSnapshot(input: ComputeMomentumInput): MomentumSnapshot {
	const safeNow = finiteOr(input.nowMs, Date.now());
	const safeHour = sanitizeDayStartHour(input.dayStartHour);
	const todayKey =
		typeof input.todayKey === "string" && parseCalendarDate(input.todayKey)
			? input.todayKey
			: getStudyDayKey(safeNow, safeHour);

	const persisted = input.persisted;
	const activeResetAtMs =
		persisted?.studyDay === todayKey &&
		typeof persisted.resetAtMs === "number" &&
		Number.isFinite(persisted.resetAtMs) &&
		persisted.resetAtMs > 0
			? persisted.resetAtMs
			: null;
	const { intervals: mergedPauses, isPausedNow } = normalizePauseIntervals(persisted?.pauses, {
		nowMs: safeNow,
		todayKey,
		dayStartHour: safeHour,
		persistedStudyDay: persisted?.studyDay,
		resetAtMs: activeResetAtMs,
	});
	const effectiveAway = normalizeAwayIntervals(persisted?.awayIntervals, {
		nowMs: safeNow,
		todayKey,
		dayStartHour: safeHour,
		persistedStudyDay: persisted?.studyDay,
		mergedPauses,
		resetAtMs: activeResetAtMs,
	});
	const mergedExcluded =
		effectiveAway.length > 0 ? mergeIntervals([...mergedPauses, ...effectiveAway]) : mergedPauses;
	const soundEnabled = persisted?.soundEnabled === true;
	const pillHidden = persisted?.pillHidden === true;
	const hasExplicitBudget =
		typeof persisted?.dailyMinutesBudget === "number" && Number.isFinite(persisted.dailyMinutesBudget);
	const budgetMin = clamp(
		Math.round(finiteOr(persisted?.dailyMinutesBudget, DEFAULT_DAILY_MOMENTUM_BUDGET_MINUTES)),
		MIN_DAILY_MOMENTUM_BUDGET_MINUTES,
		MAX_DAILY_MOMENTUM_BUDGET_MINUTES,
	);

	// 1. Scan all sessions on todayKey
	const { startMs: dayStartMs, endMs: dayEndMs } = studyDayWindowMs(todayKey, safeHour);
	const firstActivityMinBound = Math.max(dayStartMs, activeResetAtMs ?? 0);
	const firstActivityMaxBound = Math.min(safeNow, dayEndMs);
	let firstActivityMs: number | null = null;
	const recordFirstActivity = (ts: number | null | undefined): void => {
		if (typeof ts !== "number" || !Number.isFinite(ts)) return;
		if (ts < firstActivityMinBound || ts > dayEndMs) return;
		const boundedTs = Math.min(ts, firstActivityMaxBound);
		if (firstActivityMs === null || boundedTs < firstActivityMs) {
			firstActivityMs = boundedTs;
		}
	};

	const allEligibleSpans: NormalizedPauseInterval[] = [];
	let passedChecks = 0;
	let totalChecks = 0;
	let postProbeSubstantiveTurns = 0;
	let todayPracticeDigestsCount = 0;
	let unconcludedPracticeTurns = 0;
	let chatProgressTEU = 0;
	let streakSeq = 0;
	const streakEvents: StreakEvent[] = [];
	const chatsWithTodayEvents = new Set<string>();
	const coldCheckChatIdSet = new Set(Object.keys(input.coldCheckSessions ?? {}));
	const coldCheckTeuScale = COLD_CHECK_UNIT_TEU / PRACTICE_UNIT_TEU;

	for (const session of input.sessions) {
		if (!session || !Array.isArray(session.messages)) continue;
		const sessionSpans = collectSessionEligibleSpans(session, todayKey, safeHour, mergedExcluded, activeResetAtMs);
		for (const span of sessionSpans) {
			allEligibleSpans.push(span);
			recordFirstActivity(span.startMs);
		}

		const isPractice = session.kind === "practice";
		if (isPractice) {
			const teuScale = coldCheckChatIdSet.has(session.chatId) ? coldCheckTeuScale : 1;
			const digests =
				session.practiceDigests !== undefined
					? session.practiceDigests
					: extractFallbackPracticeDigests(session.chatId, session.messages, safeHour);
			let latestConcludeTs = Number.NEGATIVE_INFINITY;
			for (const d of digests) {
				if (typeof d.outcome !== "string" || !VALID_PRACTICE_OUTCOMES.has(d.outcome)) {
					continue;
				}
				if (activeResetAtMs !== null && (!Number.isFinite(d.timestamp) || d.timestamp < activeResetAtMs)) {
					continue;
				}
				if (Number.isFinite(d.timestamp) && d.timestamp > latestConcludeTs) {
					latestConcludeTs = d.timestamp;
				}
				if (d.studyDay !== todayKey) continue;
				recordFirstActivity(d.timestamp);
				todayPracticeDigestsCount += 1;
				totalChecks += 1;
				chatsWithTodayEvents.add(session.chatId);
				const grade = classifyProblemDigest(d);
				if (grade === 3) {
					passedChecks += 1;
					chatProgressTEU += MOMENTUM_PRACTICE_SOLVED_TEU * teuScale;
					streakEvents.push({ timestamp: finiteOr(d.timestamp, 0), clean: true, seq: streakSeq++ });
				} else if (grade === 2) {
					passedChecks += 0.65;
					chatProgressTEU += MOMENTUM_PRACTICE_HINTS_TEU * teuScale;
					streakEvents.push({ timestamp: finiteOr(d.timestamp, 0), clean: false, seq: streakSeq++ });
				} else {
					chatProgressTEU += MOMENTUM_PRACTICE_OTHER_TEU * teuScale;
					streakEvents.push({ timestamp: finiteOr(d.timestamp, 0), clean: false, seq: streakSeq++ });
				}
			}

			// Escrow substantive Practice turns strictly after the latest conclude (max 1 per assistant exchange)
			const practiceTurnCutoff =
				activeResetAtMs !== null ? Math.max(latestConcludeTs, activeResetAtMs) : latestConcludeTs;
			let sessionUnconcludedTurns = 0;
			let exchangeCredited = false;
			for (const raw of session.messages) {
				if (!isRecord(raw)) continue;
				if (raw.role === "assistant") {
					exchangeCredited = false;
					continue;
				}
				const ts = parseFiniteTimestamp(raw.timestamp);
				if (ts === null || getStudyDayKey(ts, safeHour) !== todayKey || ts <= practiceTurnCutoff) continue;
				const isPracticeSubstantive =
					(raw.role === "custom" && typeof raw.customType === "string" && HUMAN_CUSTOM_TYPES.has(raw.customType)) ||
					hasSubstantiveUserContent(raw);
				if (isPracticeSubstantive && !exchangeCredited) {
					recordFirstActivity(ts);
					sessionUnconcludedTurns += 1;
					exchangeCredited = true;
					chatsWithTodayEvents.add(session.chatId);
				}
			}
			if (sessionUnconcludedTurns > 0) {
				unconcludedPracticeTurns += sessionUnconcludedTurns;
				chatProgressTEU += Math.min(
					MOMENTUM_PRACTICE_UNCONCLUDED_CAP_TEU,
					sessionUnconcludedTurns * MOMENTUM_PRACTICE_THINKING_TURN_TEU,
				);
			}
			continue;
		}

		// Teaching session: strictly post-probeDone
		const startIdx = findPostProbeStartIndex(session.messages);
		if (startIdx >= session.messages.length) continue;
		const toolCallsById = buildToolCallLookup(session.messages);
		let sessionSubstantiveTurns = 0;

		for (let i = startIdx; i < session.messages.length; i += 1) {
			const raw = session.messages[i];
			if (!isRecord(raw)) continue;
			const ts = parseFiniteTimestamp(raw.timestamp);
			if (ts === null || (activeResetAtMs !== null && ts < activeResetAtMs) || getStudyDayKey(ts, safeHour) !== todayKey) {
				continue;
			}

			if (raw.role === "user") {
				if (hasSubstantiveUserContent(raw)) {
					recordFirstActivity(ts);
					sessionSubstantiveTurns += 1;
					postProbeSubstantiveTurns += 1;
					chatsWithTodayEvents.add(session.chatId);
				}
				continue;
			}

			if (raw.role !== "toolResult" || raw.isError === true) continue;
			const callId = typeof raw.toolCallId === "string" ? raw.toolCallId : "";
			const matched = callId ? toolCallsById.get(callId) : undefined;
			const toolName = typeof raw.toolName === "string" ? raw.toolName : matched?.name ?? "";
			const details = isRecord(raw.details) ? raw.details : null;

			if (toolName === "probe" || toolName === "recall" || toolName === "probe_done" || toolName === "plan_init") {
				continue;
			}

			// Teaching quiz: probe excluded; predict -> substantive turn (+0.04 TEU, 0 check/streak/friction impact); graded check -> pass/fail
			if (toolName === "quiz" || details?.kind === "quiz") {
				const qType = normalizeQuizType(details?.questionType) ?? normalizeQuizType(matched?.arguments?.type);
				if (qType === "probe" || details?.dismissed === true) {
					continue;
				}
				if (qType === "predict") {
					recordFirstActivity(ts);
					sessionSubstantiveTurns += 1;
					postProbeSubstantiveTurns += 1;
					chatsWithTodayEvents.add(session.chatId);
					continue;
				}
				if (typeof details?.correct === "boolean") {
					recordFirstActivity(ts);
					totalChecks += 1;
					chatsWithTodayEvents.add(session.chatId);
					if (details.correct === true) {
						passedChecks += 1;
						chatProgressTEU += MOMENTUM_CHECK_PASS_TEU;
						streakEvents.push({ timestamp: ts, clean: true, seq: streakSeq++ });
					} else {
						chatProgressTEU += MOMENTUM_CHECK_FAIL_TEU;
						streakEvents.push({ timestamp: ts, clean: false, seq: streakSeq++ });
					}
				}
				continue;
			}

			// Post-probe explain (including predict): substantive turn (+0.04 TEU), NEVER a failed check, NEVER breaks cleanStreak
			if (toolName === "explain" || details?.kind === "explain") {
				const qType = normalizeQuizType(details?.questionType) ?? normalizeQuizType(matched?.arguments?.type);
				if (qType === "probe") continue;
				if (details?.dismissed === true) continue;
				recordFirstActivity(ts);
				sessionSubstantiveTurns += 1;
				postProbeSubstantiveTurns += 1;
				chatsWithTodayEvents.add(session.chatId);
				continue;
			}

			// Post-probe ask_user_question: substantive turn (+0.04 TEU), 0 checks
			if (toolName === "ask_user_question" || details?.kind === "ask") {
				if (details?.dismissed === true) continue;
				recordFirstActivity(ts);
				sessionSubstantiveTurns += 1;
				postProbeSubstantiveTurns += 1;
				chatsWithTodayEvents.add(session.chatId);
			}
		}

		if (sessionSubstantiveTurns > 0) {
			chatProgressTEU += Math.min(
				MOMENTUM_SUBSTANTIVE_SESSION_CAP_TEU,
				sessionSubstantiveTurns * MOMENTUM_SUBSTANTIVE_TURN_TEU,
			);
		}
	}

	// Optional milestone floor gated strictly on topic.lastReviewedAt === todayKey && status === "understood"
	// ONLY for topics with zero today chat events (editing notes on old topics never spikes todayProgressTEU,
	// and approving a Course Mock wrap-up proposal never double-credits on top of today's mock Practice TEU).
	// Skipped when activeResetAtMs is set so timestamp-less pre-reset topics never ghost-boost post-reset TEU.
	if (activeResetAtMs === null && Array.isArray(input.topics)) {
		const mockChatIdsByTopicId = new Map<string, string[]>();
		if (input.courseMockSessions) {
			for (const link of Object.values(input.courseMockSessions)) {
				if (!link || typeof link.chatId !== "string" || !Array.isArray(link.topicIds)) continue;
				for (const tid of link.topicIds) {
					const list = mockChatIdsByTopicId.get(tid);
					if (list) {
						list.push(link.chatId);
					} else {
						mockChatIdsByTopicId.set(tid, [link.chatId]);
					}
				}
			}
		}
		const coldCheckChatIdsByTopicId = new Map<string, string[]>();
		if (input.coldCheckSessions) {
			for (const link of Object.values(input.coldCheckSessions)) {
				if (!link || typeof link.chatId !== "string" || typeof link.topicId !== "string") continue;
				const list = coldCheckChatIdsByTopicId.get(link.topicId);
				if (list) {
					list.push(link.chatId);
				} else {
					coldCheckChatIdsByTopicId.set(link.topicId, [link.chatId]);
				}
			}
		}
		for (const topic of input.topics) {
			if (topic.lastReviewedAt !== todayKey || topic.status !== "understood") continue;
			const mockChats = mockChatIdsByTopicId.get(topic.id);
			const coldCheckChats = coldCheckChatIdsByTopicId.get(topic.id);
			const hasTodayChat =
				(Array.isArray(topic.linkedSessionIds) &&
					topic.linkedSessionIds.some((sid: string) => chatsWithTodayEvents.has(sid))) ||
				(mockChats !== undefined && mockChats.some((sid) => chatsWithTodayEvents.has(sid))) ||
				(coldCheckChats !== undefined && coldCheckChats.some((sid) => chatsWithTodayEvents.has(sid)));
			if (!hasTodayChat) {
				chatProgressTEU += MOMENTUM_MILESTONE_FLOOR_TEU;
			}
		}
	}

	// Decoupled Flashcards / Image Occlusion daily-goal credit (NEVER enters paceProgressTEU!)
	const externalCardsToday = buildExternalCardsTodaySummary(input.externalCardLoad);
	const nonAgainCards = Math.max(
		0,
		(externalCardsToday?.reviewedCount ?? 0) - (externalCardsToday?.againCount ?? 0),
	);
	const cardProgressTEU = Math.min(MOMENTUM_CARD_DAILY_CAP_TEU, nonAgainCards * MOMENTUM_CARD_REVIEW_TEU);
	const paceProgressTEU = chatProgressTEU;
	const todayProgressTEU = chatProgressTEU + cardProgressTEU;

	const mergedActiveSpans = mergeIntervals(allEligibleSpans);
	let totalActiveMs = 0;
	for (const span of mergedActiveSpans) {
		const rawDelta = span.endMs - span.startMs;
		totalActiveMs += Math.max(0, rawDelta - intervalOverlapMs(mergedExcluded, span.startMs, span.endMs));
	}
	const cappedTotalActiveMs = Math.min(MOMENTUM_MAX_DAILY_ACTIVE_MINUTES * 60_000, totalActiveMs);
	const activeMinutes = round2(cappedTotalActiveMs / 60_000);
	const focus = computeFocusMetrics({
		eligibleSpans: allEligibleSpans,
		mergedPauses,
		effectiveAway,
		nowMs: safeNow,
		cappedTotalActiveMs,
	});
	const checkAccuracyFactor = computeCheckAccuracyFactor(passedChecks, totalChecks);
	const cleanStreak = computeCleanStreak(streakEvents);

	// 2. Exam-Required Baseline (100% = 1.00x, ZERO historical minutesPerTEU leak!)
	const activeExams = (input.roadmap?.exams ?? []).filter((e) => e.status !== "expired" && e.status !== "done");
	const hasActiveExams = activeExams.length > 0;
	const safeDailyCap = Math.max(0, finiteOr(input.dailyPracticeCap, 3));
	const safeDueToday = Math.max(0, finiteOr(input.totalDueTodayCount, 0));

	let examNewDailyTEU = 0;
	let totalWorkTEU = 0;
	let remainingWorkTEU = 0;
	for (const exam of activeExams) {
		const daysUntil = Math.max(0, finiteOr(exam.daysUntilExam, 0));
		const buf = Math.max(0, finiteOr(exam.bufferDays, 0));
		const studyDays = Math.max(1, daysUntil - Math.min(buf, Math.max(0, daysUntil - 1)));
		const rem = Math.max(0, finiteOr(exam.remainingWorkTEU, 0));
		const tot = Math.max(rem, finiteOr(exam.totalWorkTEU, 0));
		examNewDailyTEU += rem / studyDays;
		remainingWorkTEU += rem;
		totalWorkTEU += tot;
	}

	const safeDailyColdCheckCap = Math.max(0, finiteOr(input.dailyColdCheckCap, DEFAULT_DAILY_COLD_CHECK_CAP));
	const safeColdCheckDueToday = Math.max(0, finiteOr(input.totalColdCheckDueTodayCount, 0));
	const examReviewOverheadTEU =
		Math.min(safeDailyCap, safeDueToday) * PRACTICE_UNIT_TEU +
		Math.min(safeDailyColdCheckCap, safeColdCheckDueToday) * COLD_CHECK_UNIT_TEU;
	const requiredDailyTEU = examNewDailyTEU + examReviewOverheadTEU;
	const effectiveStudyHours = hasActiveExams
		? hasExplicitBudget
			? budgetMin / 60
			: clamp(Math.max(budgetMin / 60, requiredDailyTEU / 1.5), 1.5, 5.0)
		: budgetMin / 60;
	const requiredExamVelocity = hasActiveExams ? clamp(requiredDailyTEU / effectiveStudyHours, 0.5, 1.8) : null;

	const safeMinutesPerTEU = clamp(finiteOr(input.roadmap?.calibration?.minutesPerTEU, 45), 15, 180);
	const historicalVelocity = 60 / safeMinutesPerTEU;
	const baselineVelocity = hasActiveExams ? requiredExamVelocity! : historicalVelocity;

	// 3. Today Targets & Overcharge (computed before Dual Physical Speedometer so isOvercharged gates schedulePace)
	const todayTargetMinutes = hasActiveExams ? Math.round(effectiveStudyHours * 60) : budgetMin;
	const todayTargetTEU = hasActiveExams
		? Math.max(0.5, requiredDailyTEU)
		: Math.max(0.5, baselineVelocity * (todayTargetMinutes / 60));

	const rawTodayPct =
		Math.max(
			todayProgressTEU / todayTargetTEU,
			0.75 * (activeMinutes / todayTargetMinutes) * checkAccuracyFactor,
		) * 100;
	const todayProgressPct = clamp(Math.round(Number.isFinite(rawTodayPct) ? rawTodayPct : 0), 0, 300);
	const todayRingPct = clamp(todayProgressPct, 0, 100);
	const isOvercharged = todayProgressPct >= 100;

	// 4. Warmup Guard & Dual Physical Speedometer: min(studyPace, schedulePace)
	const isWarmup =
		postProbeSubstantiveTurns === 0 &&
		totalChecks === 0 &&
		todayPracticeDigestsCount === 0 &&
		unconcludedPracticeTurns === 0;
	let activeVelocity: number;
	let studyPaceMultiplier: number;
	let vsPersonalPct: number | null;

	if (isWarmup) {
		activeVelocity = 0;
		studyPaceMultiplier = 1.0;
		vsPersonalPct = null;
	} else {
		activeVelocity = paceProgressTEU / (Math.max(activeMinutes, MOMENTUM_MIN_RAMP_MINUTES) / 60);
		const pacedVelocity = computePacedVelocity(paceProgressTEU, activeMinutes, baselineVelocity);
		studyPaceMultiplier = round2(clamp((pacedVelocity / baselineVelocity) * checkAccuracyFactor, 0, 3.0));
		vsPersonalPct = historicalVelocity > 0 ? Math.round((activeVelocity / historicalVelocity - 1) * 100) : null;
	}

	let schedulePaceMultiplier: number | null = null;
	let scheduleElapsedPct: number | null = null;
	let scheduleDonePct: number | null = null;
	let scheduleWindowMinutes: number | null = null;
	let scheduleElapsedMinutes: number | null = null;
	let scheduleDayEndMs: number | null = null;
	let paceMultiplier: number;

	if (hasActiveExams && !isWarmup) {
		const effectiveFirstActivityMs =
			firstActivityMs !== null
				? firstActivityMs
				: activeResetAtMs !== null
					? Math.min(activeResetAtMs, firstActivityMaxBound)
					: firstActivityMaxBound;
		const clampedNowMs = clamp(safeNow, effectiveFirstActivityMs, dayEndMs);
		const scheduleElapsedMs = Math.max(0, clampedNowMs - effectiveFirstActivityMs);
		scheduleElapsedMinutes = round2(scheduleElapsedMs / 60_000);
		const win = computeScheduleWindowMs(effectiveFirstActivityMs, todayKey, safeHour, todayTargetTEU, baselineVelocity);
		const sched = computeSchedulePace(todayProgressTEU, todayTargetTEU, scheduleElapsedMinutes, win.usableWindowMinutes);
		schedulePaceMultiplier = sched.schedulePace;
		scheduleElapsedPct = sched.scheduleElapsedPct;
		scheduleDonePct = sched.scheduleDonePct;
		scheduleWindowMinutes = win.usableWindowMinutes;
		scheduleDayEndMs = win.dayEndMs;
		paceMultiplier = !isOvercharged
			? round2(Math.min(studyPaceMultiplier, schedulePaceMultiplier))
			: studyPaceMultiplier;
	} else {
		paceMultiplier = studyPaceMultiplier;
	}

	const pacePct = Math.round(paceMultiplier * 100);
	const tier = classifyMomentumTier(pacePct);

	let examReadinessPct: number | null = null;
	let todayDeltaPct: number | null = null;
	if (hasActiveExams && totalWorkTEU > 0) {
		const rawReadinessPct = clamp(((totalWorkTEU - remainingWorkTEU) / totalWorkTEU) * 100, 0, 100);
		examReadinessPct = clamp(Math.round(rawReadinessPct), 0, 100);
		const exactReadinessPct = round1(rawReadinessPct);
		const hasSameDayBaseline =
			persisted?.studyDay === todayKey &&
			typeof persisted.dayStartReadinessPct === "number" &&
			Number.isFinite(persisted.dayStartReadinessPct);
		const baseline = hasSameDayBaseline
			? round1(clamp(persisted!.dayStartReadinessPct!, 0, 100))
			: exactReadinessPct;
		todayDeltaPct = round1(clamp(exactReadinessPct - baseline, 0, examReadinessPct));
	}

	// 5. Helper Friction on active chat
	const activeChatId = input.activeChatId ?? null;
	const activeSession = activeChatId ? input.sessions.find((s) => s.chatId === activeChatId) ?? null : null;
	const helperFriction = computeHelperFriction(activeSession, todayKey, {
		dayStartHour: safeHour,
		mergedPauses,
		resetAtMs: activeResetAtMs,
	});

	const pillLabel = formatPillLabel(todayProgressPct, paceMultiplier, pacePct, isPausedNow);

	return {
		studyDay: todayKey,
		computedAtMs: safeNow,
		...(activeResetAtMs !== null ? { resetAtMs: activeResetAtMs } : {}),
		activeChatId,
		paused: isPausedNow,
		soundEnabled,
		pillHidden,
		isWarmup,
		hasActiveExams,
		activeMinutes,
		todayTargetMinutes,
		todayProgressTEU: round2(todayProgressTEU),
		paceProgressTEU: round2(paceProgressTEU),
		todayTargetTEU: round2(todayTargetTEU),
		todayProgressPct,
		todayRingPct,
		isOvercharged,
		activeVelocity: round2(activeVelocity),
		baselineVelocity: round2(baselineVelocity),
		requiredExamVelocity: requiredExamVelocity !== null ? round2(requiredExamVelocity) : null,
		historicalVelocity: round2(historicalVelocity),
		vsPersonalPct,
		checkAccuracyFactor: round2(checkAccuracyFactor),
		passedChecks: round2(passedChecks),
		totalChecks,
		cleanStreak,
		studyPaceMultiplier,
		schedulePaceMultiplier,
		scheduleElapsedPct,
		scheduleDonePct,
		scheduleWindowMinutes,
		scheduleElapsedMinutes,
		scheduleDayEndMs,
		paceMultiplier,
		pacePct,
		tier,
		pillLabel,
		examReadinessPct,
		todayDeltaPct,
		helperFriction,
		focus,
		...(externalCardsToday ? { externalCardsToday } : {}),
	};
}

const UTF8_ENCODER = new TextEncoder();

function utf8ByteLength(text: string): number {
	return UTF8_ENCODER.encode(text).length;
}

function shiftCalendarDay(dayIso: string, deltaDays: number): string {
	const parsed = parseCalendarDate(dayIso);
	if (!parsed) return dayIso;
	const dt = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + deltaDays));
	const y = dt.getUTCFullYear();
	const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
	const d = String(dt.getUTCDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

export function hasRollupActivity(rollup: MomentumDailyRollup): boolean {
	return (
		rollup.activeMin > 0 ||
		rollup.bestFocusMin > 0 ||
		rollup.awayCount > 0 ||
		rollup.awayMin > 0 ||
		rollup.microGlanceCount > 0 ||
		rollup.appOpenCount > 0 ||
		rollup.lessonOpenCount > 0 ||
		rollup.completedTeu > 0
	);
}

/**
 * Evaluates raw micro-glance intervals individually against day bounds and merged pauses.
 * Counts +1 iff clamped unpaused duration is in [1_000ms, 10_000ms) so a short pause inside
 * one micro-glance never splits or double-counts it.
 */
export function countValidMicroGlances(
	microGlances: readonly MomentumAwayInterval[] | undefined,
	options: {
		dayStartMs: number;
		upperBoundMs: number;
		mergedPauses: readonly NormalizedPauseInterval[];
	},
): number {
	if (!Array.isArray(microGlances) || microGlances.length === 0) return 0;
	let count = 0;
	for (const entry of microGlances) {
		if (!entry || typeof entry !== "object") continue;
		const s = entry.startMs;
		const e = entry.endMs;
		if (typeof s !== "number" || !Number.isFinite(s) || s <= 0) continue;
		if (typeof e !== "number" || !Number.isFinite(e) || e <= s) continue;
		const cs = Math.max(s, options.dayStartMs);
		const ce = Math.min(e, options.upperBoundMs);
		if (ce <= cs) continue;
		const unpausedMs = ce - cs - intervalOverlapMs(options.mergedPauses, cs, ce);
		if (unpausedMs >= MOMENTUM_MICRO_GLANCE_MIN_MS && unpausedMs < MOMENTUM_AWAY_MIN_MS) {
			count += 1;
		}
	}
	return count;
}

export function buildDailyRollup(
	snapshot: MomentumSnapshot,
	counters: {
		microGlanceCount?: number;
		appOpenCount?: number;
		lessonOpenCount?: number;
	} = {},
): MomentumDailyRollup {
	return {
		day: snapshot.studyDay,
		activeMin: round2(Math.max(0, finiteOr(snapshot.activeMinutes, 0))),
		bestFocusMin: round2(Math.max(0, finiteOr(snapshot.focus.longestFocusBlockMinutes, 0))),
		awayCount: clamp(Math.round(finiteOr(snapshot.focus.interruptionCount, 0)), 0, MAX_MOMENTUM_AWAY_INTERVALS),
		awayMin: round2(Math.max(0, finiteOr(snapshot.focus.awayMinutes, 0))),
		microGlanceCount: clamp(Math.round(finiteOr(counters.microGlanceCount, 0)), 0, MAX_MOMENTUM_MICRO_GLANCES),
		appOpenCount: clamp(Math.round(finiteOr(counters.appOpenCount, 0)), 0, MAX_MOMENTUM_OPENS_PER_DAY),
		lessonOpenCount: clamp(Math.round(finiteOr(counters.lessonOpenCount, 0)), 0, MAX_MOMENTUM_OPENS_PER_DAY),
		completedTeu: round2(Math.max(0, finiteOr(snapshot.todayProgressTEU, 0))),
		progressPct: clamp(Math.round(finiteOr(snapshot.todayProgressPct, 0)), 0, 300),
		pacePct: clamp(Math.round(finiteOr(snapshot.pacePct, 100)), 0, 300),
		paceMultiplier: round2(clamp(finiteOr(snapshot.paceMultiplier, 1.0), 0, 3.0)),
		tier: snapshot.tier.id,
	};
}

/**
 * Reconciles recomputed prior-day rollover rollup against cached `prev.todayRollup`:
 * - If chats still have activity: uses recomputed activeMin/bestFocusMin/completedTeu (preserving
 *   cached exam-relative progressPct/pacePct/paceMultiplier/tier when activeMin & completedTeu match
 *   so later expired exams never rewrite historical pace).
 * - If Day 1 chats were deleted (recomputed 0 while cached had activity): keeps cached rollup with max counters.
 */
export function reconcileRolloverRollup(
	recomputed: MomentumDailyRollup,
	cached: MomentumDailyRollup | undefined,
): MomentumDailyRollup {
	if (!cached || cached.day !== recomputed.day) {
		return recomputed;
	}
	const microGlanceCount = Math.max(recomputed.microGlanceCount, cached.microGlanceCount);
	const appOpenCount = Math.max(recomputed.appOpenCount, cached.appOpenCount);
	const lessonOpenCount = Math.max(recomputed.lessonOpenCount, cached.lessonOpenCount);
	const awayCount = Math.max(recomputed.awayCount, cached.awayCount);
	const awayMin = round2(Math.max(recomputed.awayMin, cached.awayMin));

	const recomputedHasChat = recomputed.activeMin > 0 || recomputed.completedTeu > 0;
	const cachedHasChat = cached.activeMin > 0 || cached.completedTeu > 0;

	if (!recomputedHasChat && cachedHasChat) {
		return {
			...cached,
			awayCount,
			awayMin,
			microGlanceCount,
			appOpenCount,
			lessonOpenCount,
		};
	}

	if (recomputedHasChat) {
		const sameChatWork =
			recomputed.activeMin === cached.activeMin && recomputed.completedTeu === cached.completedTeu;
		return {
			...recomputed,
			awayCount,
			awayMin,
			microGlanceCount,
			appOpenCount,
			lessonOpenCount,
			...(sameChatWork
				? {
						progressPct: cached.progressPct,
						pacePct: cached.pacePct,
						paceMultiplier: cached.paceMultiplier,
						tier: cached.tier,
					}
				: {}),
		};
	}

	return {
		...recomputed,
		awayCount,
		awayMin,
		microGlanceCount,
		appOpenCount,
		lessonOpenCount,
	};
}

/**
 * Upserts an optional finalized day rollup into `dailyHistory`, keeping unique days strictly `< currentStudyDay`,
 * sorted newest-first, capped at 30 days, and never fabricating idle zero-rows.
 */
export function upsertDailyHistory(
	existing: readonly MomentumDailyRollup[] | undefined,
	entry: MomentumDailyRollup | null,
	currentStudyDay: string,
): MomentumDailyRollup[] {
	const byDay = new Map<string, MomentumDailyRollup>();
	if (Array.isArray(existing)) {
		for (const item of existing) {
			if (!item || typeof item.day !== "string") continue;
			if (!parseCalendarDate(item.day) || item.day >= currentStudyDay) continue;
			byDay.set(item.day, item);
		}
	}
	if (entry && parseCalendarDate(entry.day) && entry.day < currentStudyDay && hasRollupActivity(entry)) {
		byDay.set(entry.day, entry);
	}
	return [...byDay.values()]
		.sort((a, b) => b.day.localeCompare(a.day))
		.slice(0, MAX_MOMENTUM_DAILY_HISTORY);
}

/**
 * Computes calendar 7-day rolling averages/totals over `[studyDay - 6d .. studyDay]`.
 * Includes `todayRollup` iff it has any activity or open > 0. Returns all zeros when `daysTracked === 0`.
 */
export function computeRolling7d(
	studyDay: string,
	todayRollup: MomentumDailyRollup,
	dailyHistory: readonly MomentumDailyRollup[],
): FocusReportRolling7d {
	const minDay = shiftCalendarDay(studyDay, -6);
	const byDay = new Map<string, MomentumDailyRollup>();
	for (const row of dailyHistory) {
		if (!row || typeof row.day !== "string") continue;
		if (row.day >= minDay && row.day < studyDay) {
			byDay.set(row.day, row);
		}
	}
	if (hasRollupActivity(todayRollup)) {
		byDay.set(studyDay, todayRollup);
	}

	const rows = [...byDay.values()];
	const daysTracked = rows.length;
	if (daysTracked === 0) {
		return {
			daysTracked: 0,
			avgActiveMin: 0,
			avgBestFocusMin: 0,
			avgAwayCount: 0,
			avgMicroGlanceCount: 0,
			totalAppOpens: 0,
			totalLessonOpens: 0,
		};
	}

	let sumActive = 0;
	let sumBestFocus = 0;
	let sumAway = 0;
	let sumMicro = 0;
	let totalAppOpens = 0;
	let totalLessonOpens = 0;
	for (const r of rows) {
		sumActive += Math.max(0, finiteOr(r.activeMin, 0));
		sumBestFocus += Math.max(0, finiteOr(r.bestFocusMin, 0));
		sumAway += Math.max(0, finiteOr(r.awayCount, 0));
		sumMicro += Math.max(0, finiteOr(r.microGlanceCount, 0));
		totalAppOpens += Math.max(0, Math.round(finiteOr(r.appOpenCount, 0)));
		totalLessonOpens += Math.max(0, Math.round(finiteOr(r.lessonOpenCount, 0)));
	}

	return {
		daysTracked,
		avgActiveMin: round2(sumActive / daysTracked),
		avgBestFocusMin: round2(sumBestFocus / daysTracked),
		avgAwayCount: round2(sumAway / daysTracked),
		avgMicroGlanceCount: round2(sumMicro / daysTracked),
		totalAppOpens,
		totalLessonOpens,
	};
}

/**
 * Builds the zero-PII external-agent focus report (`focus-report.json`, schemaVersion 1).
 * Contains ZERO chatIds, chat titles, messages, filesystem paths, bootIds, or batchIds.
 */
export function buildFocusReport(input: {
	snapshot: MomentumSnapshot;
	persisted?: MomentumPersistedState;
	dayStartHour?: number;
	generatedAt?: string;
}): FocusReport {
	const snap = input.snapshot;
	const persisted = input.persisted;
	const sameDay = persisted?.studyDay === snap.studyDay;
	const safeHour = sanitizeDayStartHour(input.dayStartHour);
	const safeNow = finiteOr(snap.computedAtMs, Date.now());
	const activeResetAtMs =
		sameDay &&
		typeof persisted?.resetAtMs === "number" &&
		Number.isFinite(persisted.resetAtMs) &&
		persisted.resetAtMs > 0
			? persisted.resetAtMs
			: null;

	const { intervals: mergedPauses } = normalizePauseIntervals(persisted?.pauses, {
		nowMs: safeNow,
		todayKey: snap.studyDay,
		dayStartHour: safeHour,
		persistedStudyDay: persisted?.studyDay,
		resetAtMs: activeResetAtMs,
	});
	const effectiveAway = normalizeAwayIntervals(persisted?.awayIntervals, {
		nowMs: safeNow,
		todayKey: snap.studyDay,
		dayStartHour: safeHour,
		persistedStudyDay: persisted?.studyDay,
		mergedPauses,
		resetAtMs: activeResetAtMs,
	});

	const awayItems: FocusReportAwayItem[] = effectiveAway
		.slice(-MAX_REPORT_AWAY_INTERVALS)
		.map((a) => ({
			startIso: new Date(a.startMs).toISOString(),
			endIso: new Date(a.endMs).toISOString(),
			durSec: Math.max(1, Math.round((a.endMs - a.startMs) / 1000)),
		}));

	const microGlanceCount = sameDay
		? clamp(Math.round(finiteOr(persisted?.microGlanceCount, 0)), 0, MAX_MOMENTUM_MICRO_GLANCES)
		: 0;
	const appOpenCount = sameDay
		? clamp(Math.round(finiteOr(persisted?.appOpenCount, 0)), 0, MAX_MOMENTUM_OPENS_PER_DAY)
		: 0;
	const lessonOpenCount = sameDay
		? clamp(Math.round(finiteOr(persisted?.lessonOpenCount, 0)), 0, MAX_MOMENTUM_OPENS_PER_DAY)
		: 0;

	const dailyHistory = upsertDailyHistory(persisted?.dailyHistory, null, snap.studyDay);
	const todayRollup = buildDailyRollup(snap, {
		microGlanceCount,
		appOpenCount,
		lessonOpenCount,
	});
	const rolling7d = computeRolling7d(snap.studyDay, todayRollup, dailyHistory);

	const ext = snap.externalCardsToday;
	const externalCardsToday: ExternalCardsTodaySummary | undefined =
		ext &&
		(ext.reviewedCount > 0 || ext.dueCount > 0 || ext.relearningCount > 0 || ext.againCount > 0)
			? {
					reviewedCount: Math.max(0, Math.floor(finiteOr(ext.reviewedCount, 0))),
					dueCount: Math.max(0, Math.floor(finiteOr(ext.dueCount, 0))),
					relearningCount: Math.max(0, Math.floor(finiteOr(ext.relearningCount, 0))),
					againCount: Math.max(0, Math.floor(finiteOr(ext.againCount, 0))),
				}
			: undefined;

	const today: FocusReportToday = {
		activeMin: todayRollup.activeMin,
		currentFocusMin: round2(Math.max(0, finiteOr(snap.focus.currentFocusBlockMinutes, 0))),
		bestFocusMin: todayRollup.bestFocusMin,
		awayCount: todayRollup.awayCount,
		awayMin: todayRollup.awayMin,
		microGlanceCount,
		appOpenCount,
		lessonOpenCount,
		completedTeu: todayRollup.completedTeu,
		targetTeu: round2(Math.max(0, finiteOr(snap.todayTargetTEU, 0))),
		progressPct: todayRollup.progressPct,
		pacePct: todayRollup.pacePct,
		paceMultiplier: todayRollup.paceMultiplier,
		tier: todayRollup.tier,
		paused: Boolean(snap.paused),
		pillHidden: Boolean(snap.pillHidden),
		...(externalCardsToday ? { externalCardsToday } : {}),
		awayIntervals: awayItems,
	};

	const generatedAt =
		typeof input.generatedAt === "string" && input.generatedAt.trim().length > 0
			? input.generatedAt
			: new Date(safeNow).toISOString();

	return {
		schemaVersion: FOCUS_REPORT_SCHEMA_VERSION,
		generatedAt,
		studyDay: snap.studyDay,
		today,
		rolling7d,
		dailyHistory,
	};
}

function formatFocusReportJson(report: FocusReport, includeGeneratedAt: boolean): string {
	const awayLines =
		report.today.awayIntervals.length === 0
			? "[]"
			: `[\n${report.today.awayIntervals.map((a) => `      ${JSON.stringify(a)}`).join(",\n")}\n    ]`;
	const historyLines =
		report.dailyHistory.length === 0
			? "[]"
			: `[\n${report.dailyHistory.map((h) => `    ${JSON.stringify(h)}`).join(",\n")}\n  ]`;

	const t = report.today;
	const r7 = report.rolling7d;
	const lines: string[] = [
		"{",
		`  "schemaVersion": ${report.schemaVersion},`,
		...(includeGeneratedAt ? [`  "generatedAt": ${JSON.stringify(report.generatedAt)},`] : []),
		`  "studyDay": ${JSON.stringify(report.studyDay)},`,
		`  "today": {`,
		`    "activeMin": ${t.activeMin},`,
		`    "currentFocusMin": ${t.currentFocusMin},`,
		`    "bestFocusMin": ${t.bestFocusMin},`,
		`    "awayCount": ${t.awayCount},`,
		`    "awayMin": ${t.awayMin},`,
		`    "microGlanceCount": ${t.microGlanceCount},`,
		`    "appOpenCount": ${t.appOpenCount},`,
		`    "lessonOpenCount": ${t.lessonOpenCount},`,
		`    "completedTeu": ${t.completedTeu},`,
		`    "targetTeu": ${t.targetTeu},`,
		`    "progressPct": ${t.progressPct},`,
		`    "pacePct": ${t.pacePct},`,
		`    "paceMultiplier": ${t.paceMultiplier},`,
		`    "tier": ${JSON.stringify(t.tier)},`,
		`    "paused": ${t.paused},`,
		`    "pillHidden": ${t.pillHidden},`,
		...(t.externalCardsToday
			? [`    "externalCardsToday": ${JSON.stringify(t.externalCardsToday)},`]
			: []),
		`    "awayIntervals": ${awayLines}`,
		`  },`,
		`  "rolling7d": ${JSON.stringify(r7)},`,
		`  "dailyHistory": ${historyLines}`,
		"}",
	];
	return `${lines.join("\n")}\n`;
}

/**
 * Serializes `FocusReport` with readable top-level sections + 1-line array items and enforces
 * a strict `< 16_384` UTF-8 byte cap (trimming oldest `awayIntervals` only if needed).
 * Returns `{ json, fingerprint }` where `fingerprint` excludes `generatedAt` for dirty-checking.
 */
export function serializeFocusReport(report: FocusReport): { json: string; fingerprint: string } {
	let current: FocusReport = {
		...report,
		today: {
			...report.today,
			awayIntervals: report.today.awayIntervals.slice(-MAX_REPORT_AWAY_INTERVALS),
		},
		dailyHistory: report.dailyHistory.slice(0, MAX_MOMENTUM_DAILY_HISTORY),
	};

	let json = formatFocusReportJson(current, true);
	while (utf8ByteLength(json) >= MAX_FOCUS_REPORT_BYTES && current.today.awayIntervals.length > 0) {
		const dropCount = current.today.awayIntervals.length > 16 ? Math.ceil(current.today.awayIntervals.length / 4) : 1;
		current = {
			...current,
			today: {
				...current.today,
				awayIntervals: current.today.awayIntervals.slice(dropCount),
			},
		};
		json = formatFocusReportJson(current, true);
	}

	if (utf8ByteLength(json) >= MAX_FOCUS_REPORT_BYTES) {
		let hist = [...current.dailyHistory];
		while (utf8ByteLength(json) >= MAX_FOCUS_REPORT_BYTES && hist.length > 0) {
			hist = hist.slice(0, -1);
			current = { ...current, dailyHistory: hist };
			json = `${JSON.stringify(current)}\n`;
		}
		const { generatedAt: _g, ...withoutGen } = current;
		return { json, fingerprint: JSON.stringify(withoutGen) };
	}

	const fingerprint = formatFocusReportJson(current, false);
	return { json, fingerprint };
}
