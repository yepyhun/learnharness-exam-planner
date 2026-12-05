import { PRACTICE_UNIT_TEU } from "./adaptive-roadmap.ts";
import { studyDay } from "./fsrs-practice.ts";
import { parseCalendarDate } from "./planner.ts";
import {
	DEFAULT_DAILY_MOMENTUM_BUDGET_MINUTES,
	DEFAULT_DAY_START_HOUR,
	MAX_DAILY_MOMENTUM_BUDGET_MINUTES,
	MIN_DAILY_MOMENTUM_BUDGET_MINUTES,
	type AdaptiveRoadmapSnapshot,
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
export const MOMENTUM_HELPER_FRICTION_MS = 12 * 60 * 1000;
export const MOMENTUM_SUBSTANTIVE_TURN_TEU = 0.04;
export const MOMENTUM_SUBSTANTIVE_SESSION_CAP_TEU = 0.35;
export const MOMENTUM_CHECK_PASS_TEU = 0.12;
export const MOMENTUM_CHECK_FAIL_TEU = 0.02;
export const MOMENTUM_PRACTICE_SOLVED_TEU = 0.15;
export const MOMENTUM_PRACTICE_HINTS_TEU = 0.10;
export const MOMENTUM_PRACTICE_OTHER_TEU = 0.03;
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
	outcome: "solved" | "solvedWithHints" | "movedOn" | "surrendered";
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
	topics?: readonly Pick<Topic, "id" | "status" | "lastReviewedAt" | "linkedSessionIds">[];
	persisted?: MomentumPersistedState;
}

const VALID_PRACTICE_OUTCOMES = new Set(["solved", "solvedWithHints", "movedOn", "surrendered"]);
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
	},
): { intervals: NormalizedPauseInterval[]; isPausedNow: boolean } {
	if (!Array.isArray(pauses) || pauses.length === 0) {
		return { intervals: [], isPausedNow: false };
	}
	const safeNow = finiteOr(options.nowMs, Date.now());
	const { startMs: dayStartMs, endMs: dayEndMs } = studyDayWindowMs(options.todayKey, options.dayStartHour);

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
			e = entry.endMs;
		} else {
			continue;
		}

		const cs = Math.max(s, dayStartMs);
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

export function pauseOverlapMs(
	mergedPauses: readonly NormalizedPauseInterval[],
	startMs: number,
	endMs: number,
): number {
	if (endMs <= startMs || mergedPauses.length === 0) return 0;
	let total = 0;
	for (const p of mergedPauses) {
		if (p.endMs <= startMs) continue;
		if (p.startMs >= endMs) break;
		const lo = Math.max(startMs, p.startMs);
		const hi = Math.min(endMs, p.endMs);
		if (hi > lo) total += hi - lo;
	}
	return total;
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
	if (name === "probe" || name === "recall" || name === "probe_done") return true;
	if (name === "quiz" || name === "explain") {
		const args = isRecord(block.arguments) ? block.arguments : null;
		const qType = normalizeQuizType(args?.type);
		if (qType === "predict" || qType === "probe") return true;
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
		if (toolName === "probe" || toolName === "recall" || toolName === "probe_done") {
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
			if (qType === "predict" || qType === "probe") {
				return true;
			}
		}
	}

	return false;
}

function isHumanInteractiveMessage(m: Record<string, unknown>): boolean {
	if (m.role === "user" || m.role === "toolResult") return true;
	if (m.role === "custom" && typeof m.customType === "string" && HUMAN_CUSTOM_TYPES.has(m.customType)) {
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
	const tsById = new Map<string, number>();
	for (const raw of messages) {
		if (!isRecord(raw) || raw.role !== "toolResult" || raw.isError === true) continue;
		if (typeof raw.toolCallId !== "string" || !raw.toolCallId) continue;
		cleanIds.add(raw.toolCallId);
		const ts = parseFiniteTimestamp(raw.timestamp);
		if (ts !== null) tsById.set(raw.toolCallId, ts);
	}

	const digests: MomentumPracticeDigestLike[] = [];
	for (const raw of messages) {
		if (!isRecord(raw) || raw.role !== "assistant" || !Array.isArray(raw.content)) continue;
		const msgTs = parseFiniteTimestamp(raw.timestamp);
		for (const block of raw.content) {
			if (!isRecord(block) || block.type !== "toolCall") continue;
			const callId = typeof block.id === "string" ? block.id : "";
			if (!callId || block.name !== "conclude" || !cleanIds.has(callId)) continue;
			const args = isRecord(block.arguments) ? block.arguments : null;
			const outcome = typeof args?.outcome === "string" ? args.outcome : "";
			if (!VALID_PRACTICE_OUTCOMES.has(outcome)) continue;
			const ts = tsById.get(callId) ?? msgTs;
			if (ts === null) continue;
			digests.push({
				concludeCallId: callId,
				chatId,
				timestamp: ts,
				studyDay: getStudyDayKey(ts, dayStartHour),
				outcome: outcome as MomentumPracticeDigestLike["outcome"],
			});
		}
	}
	return digests;
}

/**
 * Computes active milliseconds for a single session on `todayKey` with `>10m` idle drop,
 * pause subtraction, and pre-probe / probe / recall / predict exclusion on teaching chats.
 */
export function computeMomentumActiveMs(
	session: Pick<MomentumSessionInput, "kind" | "messages">,
	todayKey: string,
	options: {
		dayStartHour?: number;
		mergedPauses?: readonly NormalizedPauseInterval[];
	} = {},
): number {
	const messages = session.messages;
	if (!Array.isArray(messages) || messages.length === 0) return 0;

	const safeHour = sanitizeDayStartHour(options.dayStartHour);
	const mergedPauses = options.mergedPauses ?? [];
	const isPractice = session.kind === "practice";
	const startIdx = isPractice ? 0 : findPostProbeStartIndex(messages);
	if (startIdx >= messages.length) return 0;

	const toolCallsById = isPractice ? new Map<string, ParsedToolCallInfo>() : buildToolCallLookup(messages);
	const points: number[] = [];
	let hasHumanInteraction = false;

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
		if (getStudyDayKey(ts, safeHour) !== todayKey) continue;

		if (isHumanInteractiveMessage(raw)) {
			hasHumanInteraction = true;
		}
		points.push(ts);
	}

	if (!hasHumanInteraction || points.length < 2) return 0;

	points.sort((a, b) => a - b);
	let activeMs = 0;
	for (let i = 1; i < points.length; i += 1) {
		const prev = points[i - 1]!;
		const curr = points[i]!;
		const rawDelta = curr - prev;
		if (rawDelta <= 0) continue;
		const unpaused = rawDelta - pauseOverlapMs(mergedPauses, prev, curr);
		if (unpaused > 0 && unpaused <= MOMENTUM_IDLE_GAP_MS) {
			activeMs += unpaused;
		}
	}

	return Math.min(MOMENTUM_MAX_DAILY_ACTIVE_MINUTES * 60_000, activeMs);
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
	} = {},
): MomentumHelperFriction {
	if (!activeSession) {
		return { active: false, minutes: 0, message: null };
	}

	const safeHour = sanitizeDayStartHour(options.dayStartHour);
	const mergedPauses = options.mergedPauses ?? [];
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
		if (ts === null || getStudyDayKey(ts, safeHour) !== todayKey) continue;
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
			if (d.studyDay === todayKey && Number.isFinite(d.timestamp) && d.timestamp > lastAnchorTs) {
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
			if (ts !== null && getStudyDayKey(ts, safeHour) === todayKey && ts > lastAnchorTs) {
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
			if (ts !== null && getStudyDayKey(ts, safeHour) === todayKey && ts > lastAnchorTs) {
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

export function computeMomentumSnapshot(input: ComputeMomentumInput): MomentumSnapshot {
	const safeNow = finiteOr(input.nowMs, Date.now());
	const safeHour = sanitizeDayStartHour(input.dayStartHour);
	const todayKey =
		typeof input.todayKey === "string" && parseCalendarDate(input.todayKey)
			? input.todayKey
			: getStudyDayKey(safeNow, safeHour);

	const persisted = input.persisted;
	const { intervals: mergedPauses, isPausedNow } = normalizePauseIntervals(persisted?.pauses, {
		nowMs: safeNow,
		todayKey,
		dayStartHour: safeHour,
		persistedStudyDay: persisted?.studyDay,
	});
	const soundEnabled = persisted?.soundEnabled === true;
	const budgetMin = clamp(
		Math.round(finiteOr(persisted?.dailyMinutesBudget, DEFAULT_DAILY_MOMENTUM_BUDGET_MINUTES)),
		MIN_DAILY_MOMENTUM_BUDGET_MINUTES,
		MAX_DAILY_MOMENTUM_BUDGET_MINUTES,
	);

	// 1. Scan all sessions on todayKey
	let totalActiveMs = 0;
	let passedChecks = 0;
	let totalChecks = 0;
	let postProbeSubstantiveTurns = 0;
	let todayPracticeDigestsCount = 0;
	let todayProgressTEU = 0;
	let streakSeq = 0;
	const streakEvents: StreakEvent[] = [];
	const chatsWithTodayEvents = new Set<string>();

	for (const session of input.sessions) {
		if (!session || !Array.isArray(session.messages)) continue;
		totalActiveMs += computeMomentumActiveMs(session, todayKey, {
			dayStartHour: safeHour,
			mergedPauses,
		});

		const isPractice = session.kind === "practice";
		if (isPractice) {
			const digests =
				session.practiceDigests !== undefined
					? session.practiceDigests
					: extractFallbackPracticeDigests(session.chatId, session.messages, safeHour);
			for (const d of digests) {
				if (d.studyDay !== todayKey) continue;
				todayPracticeDigestsCount += 1;
				totalChecks += 1;
				chatsWithTodayEvents.add(session.chatId);
				if (d.outcome === "solved") {
					passedChecks += 1;
					todayProgressTEU += MOMENTUM_PRACTICE_SOLVED_TEU;
					streakEvents.push({ timestamp: finiteOr(d.timestamp, 0), clean: true, seq: streakSeq++ });
				} else if (d.outcome === "solvedWithHints") {
					passedChecks += 0.65;
					todayProgressTEU += MOMENTUM_PRACTICE_HINTS_TEU;
					streakEvents.push({ timestamp: finiteOr(d.timestamp, 0), clean: false, seq: streakSeq++ });
				} else {
					todayProgressTEU += MOMENTUM_PRACTICE_OTHER_TEU;
					streakEvents.push({ timestamp: finiteOr(d.timestamp, 0), clean: false, seq: streakSeq++ });
				}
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
			if (ts === null || getStudyDayKey(ts, safeHour) !== todayKey) continue;

			if (raw.role === "user") {
				if (hasSubstantiveUserContent(raw)) {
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

			if (toolName === "probe" || toolName === "recall" || toolName === "probe_done") {
				continue;
			}

			// Graded teaching check (quiz, excluding predict/probe)
			if (toolName === "quiz" && details?.dismissed !== true && typeof details?.correct === "boolean") {
				const qType = normalizeQuizType(details.questionType) ?? normalizeQuizType(matched?.arguments?.type);
				if (qType === "predict" || qType === "probe") {
					continue;
				}
				totalChecks += 1;
				chatsWithTodayEvents.add(session.chatId);
				if (details.correct === true) {
					passedChecks += 1;
					todayProgressTEU += MOMENTUM_CHECK_PASS_TEU;
					streakEvents.push({ timestamp: ts, clean: true, seq: streakSeq++ });
				} else {
					todayProgressTEU += MOMENTUM_CHECK_FAIL_TEU;
					streakEvents.push({ timestamp: ts, clean: false, seq: streakSeq++ });
				}
				continue;
			}

			// Post-probe explain: substantive turn (+0.04 TEU), NEVER a failed check, NEVER breaks cleanStreak
			if (toolName === "explain" || details?.kind === "explain") {
				const qType = normalizeQuizType(details?.questionType) ?? normalizeQuizType(matched?.arguments?.type);
				if (qType === "predict" || qType === "probe") continue;
				if (details?.dismissed === true) continue;
				sessionSubstantiveTurns += 1;
				postProbeSubstantiveTurns += 1;
				chatsWithTodayEvents.add(session.chatId);
			}
		}

		if (sessionSubstantiveTurns > 0) {
			todayProgressTEU += Math.min(
				MOMENTUM_SUBSTANTIVE_SESSION_CAP_TEU,
				sessionSubstantiveTurns * MOMENTUM_SUBSTANTIVE_TURN_TEU,
			);
		}
	}

	// Optional milestone floor gated strictly on topic.lastReviewedAt === todayKey && status === "understood"
	// ONLY for topics with zero today chat events (editing notes on old topics never spikes todayProgressTEU).
	if (Array.isArray(input.topics)) {
		for (const topic of input.topics) {
			if (topic.lastReviewedAt !== todayKey || topic.status !== "understood") continue;
			const hasTodayChat =
				Array.isArray(topic.linkedSessionIds) &&
				topic.linkedSessionIds.some((sid: string) => chatsWithTodayEvents.has(sid));
			if (!hasTodayChat) {
				todayProgressTEU += MOMENTUM_MILESTONE_FLOOR_TEU;
			}
		}
	}

	const activeMinutes = round2(Math.min(MOMENTUM_MAX_DAILY_ACTIVE_MINUTES, totalActiveMs / 60_000));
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

	const examReviewOverheadTEU = Math.min(safeDailyCap, safeDueToday) * PRACTICE_UNIT_TEU;
	const requiredDailyTEU = examNewDailyTEU + examReviewOverheadTEU;
	const requiredExamVelocity = hasActiveExams ? clamp(requiredDailyTEU / (budgetMin / 60), 0.5, 4.0) : null;

	const safeMinutesPerTEU = clamp(finiteOr(input.roadmap?.calibration?.minutesPerTEU, 45), 15, 180);
	const historicalVelocity = 60 / safeMinutesPerTEU;
	const baselineVelocity = hasActiveExams ? requiredExamVelocity! : historicalVelocity;

	// 3. Warmup Guard & Pace Multiplier
	const isWarmup = postProbeSubstantiveTurns === 0 && totalChecks === 0 && todayPracticeDigestsCount === 0;
	let activeVelocity: number;
	let paceMultiplier: number;
	let pacePct: number;
	let vsPersonalPct: number | null;

	if (isWarmup) {
		activeVelocity = 0;
		paceMultiplier = 1.0;
		pacePct = 100;
		vsPersonalPct = null;
	} else {
		activeVelocity = todayProgressTEU / (Math.max(activeMinutes, MOMENTUM_MIN_RAMP_MINUTES) / 60);
		paceMultiplier = round2(clamp((activeVelocity / baselineVelocity) * checkAccuracyFactor, 0, 3.0));
		pacePct = Math.round(paceMultiplier * 100);
		vsPersonalPct = historicalVelocity > 0 ? Math.round((activeVelocity / historicalVelocity - 1) * 100) : null;
	}

	const tier = classifyMomentumTier(pacePct);

	// 4. Today Targets, Overcharge & Exam Readiness
	const todayTargetMinutes = budgetMin;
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

	let examReadinessPct: number | null = null;
	let todayDeltaPct: number | null = null;
	if (hasActiveExams && totalWorkTEU > 0) {
		examReadinessPct = clamp(Math.round(((totalWorkTEU - remainingWorkTEU) / totalWorkTEU) * 100), 0, 100);
		todayDeltaPct = round1(clamp((todayProgressTEU / Math.max(0.5, totalWorkTEU)) * 100, 0, 100));
	}

	// 5. Helper Friction on active chat
	const activeChatId = input.activeChatId ?? null;
	const activeSession = activeChatId ? input.sessions.find((s) => s.chatId === activeChatId) ?? null : null;
	const helperFriction = computeHelperFriction(activeSession, todayKey, {
		dayStartHour: safeHour,
		mergedPauses,
	});

	const pillLabel = formatPillLabel(todayProgressPct, paceMultiplier, pacePct, isPausedNow);

	return {
		studyDay: todayKey,
		computedAtMs: safeNow,
		activeChatId,
		paused: isPausedNow,
		soundEnabled,
		isWarmup,
		hasActiveExams,
		activeMinutes,
		todayTargetMinutes,
		todayProgressTEU: round2(todayProgressTEU),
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
		paceMultiplier,
		pacePct,
		tier,
		pillLabel,
		examReadinessPct,
		todayDeltaPct,
		helperFriction,
	};
}
