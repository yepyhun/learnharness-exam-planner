// Selectively adapted from ts-fsrs 5.2.3 (FSRS-6), MIT, Open Spaced Repetition.
// See ../FSRS-LICENSE.txt. No Date prototype extensions or runtime dependencies.

import { diffCalendarDays, parseCalendarDate } from "./planner.ts";
import {
	DEFAULT_DAILY_COLD_CHECK_CAP,
	DEFAULT_DAY_START_HOUR,
	DEFAULT_TARGET_RETENTION,
	MAX_DAILY_COLD_CHECK_CAP,
	MAX_DAILY_PRACTICE_CAP,
	MIN_DAILY_COLD_CHECK_CAP,
	MIN_DAILY_PRACTICE_CAP,
	type ColdCheckOutcome,
	type FsrsSchedule,
	type PracticeBadge,
	type PracticeRating,
	type PracticeReasonTag,
	type TopicStatus,
} from "./types.ts";

export type PracticeOutcome = "solved" | "solvedWithHints" | "movedOn" | "surrendered";
export type PracticeRung = "R0" | "R1" | "R2" | "R3" | "R4" | "R5" | null;
export type PracticeMissClass = "cue" | "discrimination" | "execution" | "careless" | "structural" | null;
export type ProblemGrade = 1 | 2 | 3; // 1=FAIL, 2=HARD, 3=CLEAN

export interface ProblemDigestGradeInput {
	outcome: PracticeOutcome;
	rung?: PracticeRung;
	missClass?: PracticeMissClass;
	retest?: boolean;
}

export const VALID_PRACTICE_OUTCOMES: ReadonlySet<string> = new Set([
	"solved",
	"solvedWithHints",
	"movedOn",
	"surrendered",
]);
export const VALID_PRACTICE_RUNGS: ReadonlySet<string> = new Set(["R0", "R1", "R2", "R3", "R4", "R5"]);
export const VALID_PRACTICE_MISS_CLASSES: ReadonlySet<string> = new Set([
	"cue",
	"discrimination",
	"execution",
	"careless",
	"structural",
]);

export function classifyProblemDigest(d: ProblemDigestGradeInput): ProblemGrade {
	const rung: PracticeRung =
		typeof d.rung === "string" && VALID_PRACTICE_RUNGS.has(d.rung) ? (d.rung as PracticeRung) : null;
	const missClass: PracticeMissClass =
		typeof d.missClass === "string" && VALID_PRACTICE_MISS_CLASSES.has(d.missClass)
			? (d.missClass as PracticeMissClass)
			: null;
	const retest = d.retest === true;

	if (
		d.outcome === "surrendered" ||
		d.outcome === "movedOn" ||
		rung === "R3" ||
		rung === "R4" ||
		rung === "R5" ||
		missClass === "structural"
	) {
		return 1;
	}
	if (
		d.outcome === "solvedWithHints" ||
		missClass === "cue" ||
		missClass === "discrimination" ||
		missClass === "execution"
	) {
		return 2;
	}
	if (
		d.outcome === "solved" &&
		(rung === null || rung === "R0") &&
		(missClass === null || missClass === "careless") &&
		retest === false
	) {
		return 3;
	}
	return 2;
}

export const FSRS_W = Object.freeze([
	0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194,
	0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629,
	1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
] as const);

const DAY_MS = 86_400_000;
const clamp = (v: number, min: number, max: number): number => Math.min(Math.max(v, min), max);
const round8 = (v: number): number => Number(v.toFixed(8));

export const FSRS_DECAY = -FSRS_W[20];
export const FSRS_FACTOR = round8(Math.exp(Math.pow(FSRS_DECAY, -1) * Math.log(0.9)) - 1);

export interface FsrsRateOptions {
	retention?: number;
	dayStart?: number;
}

function assertTimestamp(now: number): number {
	if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) {
		throw new RangeError("Expected a finite epoch-millisecond timestamp");
	}
	return now;
}

export function dayBounds(now: number, startHour = DEFAULT_DAY_START_HOUR): { start: number; end: number } {
	assertTimestamp(now);
	if (!Number.isInteger(startHour) || startHour < 0 || startHour > 23) {
		throw new RangeError("dayStart must be an integer from 0 to 23");
	}
	const start = new Date(now);
	start.setHours(startHour, 0, 0, 0);
	if (start.getTime() > now) {
		start.setDate(start.getDate() - 1);
		start.setHours(startHour, 0, 0, 0);
	}
	const end = new Date(start);
	end.setDate(end.getDate() + 1);
	end.setHours(startHour, 0, 0, 0);
	return { start: start.getTime(), end: end.getTime() };
}

export function studyDay(now: number, startHour = DEFAULT_DAY_START_HOUR): string {
	const date = new Date(dayBounds(now, startHour).start);
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function studyDayToOrdinal(dayIso: string): number {
	const parsed = parseCalendarDate(dayIso);
	if (!parsed) {
		throw new RangeError(`Érvénytelen studyDay dátum: ${dayIso}`);
	}
	return Math.round(parsed.utcMs / DAY_MS);
}

export function studyDayToTimestamp(dayIso: string, startHour = DEFAULT_DAY_START_HOUR): number {
	const parsed = parseCalendarDate(dayIso);
	if (!parsed) {
		throw new RangeError(`Érvénytelen studyDay dátum: ${dayIso}`);
	}
	if (!Number.isInteger(startHour) || startHour < 0 || startHour > 23) {
		throw new RangeError("dayStart must be an integer from 0 to 23");
	}
	// Rollover óra + 12 óra eltolás vagy közvetlen startHour, hogy DST-váltáskor is azonos studyDay-re essen
	const dt = new Date(parsed.year, parsed.month - 1, parsed.day, startHour, 30, 0, 0);
	return dt.getTime();
}

export function addCalendarDays(dayIso: string, deltaDays: number): string {
	const parsed = parseCalendarDate(dayIso);
	if (!parsed) throw new RangeError(`Érvénytelen dátum: ${dayIso}`);
	const dt = new Date(parsed.utcMs + deltaDays * DAY_MS);
	const y = String(dt.getUTCFullYear()).padStart(4, "0");
	const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
	const d = String(dt.getUTCDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

function ordinalFromTimestamp(now: number, startHour: number): number {
	const date = new Date(dayBounds(now, startHour).start);
	return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
}

function reviewDue(now: number, days: number, dayStart: number): number {
	const date = new Date(dayBounds(now, dayStart).start);
	date.setDate(date.getDate() + days);
	date.setHours(dayStart, 0, 0, 0);
	return date.getTime();
}

function resolveOptions(opts: FsrsRateOptions = {}): { dayStart: number; modifier: number } {
	const retention = opts.retention ?? DEFAULT_TARGET_RETENTION;
	if (!Number.isFinite(retention) || retention <= 0 || retention > 1) {
		throw new RangeError("retention must be in (0, 1]");
	}
	const dayStart = opts.dayStart ?? DEFAULT_DAY_START_HOUR;
	dayBounds(0, dayStart);
	return {
		dayStart,
		modifier: round8((Math.pow(retention, 1 / FSRS_DECAY) - 1) / FSRS_FACTOR),
	};
}

export function createSchedule(now = 0): FsrsSchedule {
	return {
		due: assertTimestamp(now),
		stability: 0,
		difficulty: 0,
		elapsed_days: 0,
		scheduled_days: 0,
		reps: 0,
		lapses: 0,
		learning_steps: 0,
		state: 0,
		last_review: null,
	};
}

export function retrievability(elapsedDays: number, stability: number): number {
	if (!Number.isFinite(stability) || stability <= 0) return 0;
	if (!Number.isFinite(elapsedDays) || elapsedDays <= 0) return 1;
	return round8(Math.pow(1 + (FSRS_FACTOR * elapsedDays) / stability, FSRS_DECAY));
}

function initDifficulty(rating: PracticeRating): number {
	return round8(FSRS_W[4] - Math.exp((rating - 1) * FSRS_W[5]) + 1);
}

function nextDifficulty(difficulty: number, rating: PracticeRating): number {
	const delta = round8((-FSRS_W[6] * (rating - 3) * (10 - difficulty)) / 9);
	return clamp(round8(FSRS_W[7] * initDifficulty(4) + (1 - FSRS_W[7]) * (difficulty + delta)), 1, 10);
}

function shortStability(stability: number, rating: PracticeRating): number {
	const increase = Math.pow(stability, -FSRS_W[19]) * Math.exp(FSRS_W[17] * (rating - 3 + FSRS_W[18]));
	return round8(clamp(stability * (rating >= 3 ? Math.max(increase, 1) : increase), 0.001, 36500));
}

function reviewStability(schedule: FsrsSchedule, rating: PracticeRating, elapsed: number): number {
	const { difficulty: d, stability: s } = schedule;
	const r = round8(Math.pow(1 + (FSRS_FACTOR * elapsed) / s, FSRS_DECAY));
	if (rating === 1) {
		const forgotten = round8(
			clamp(
				FSRS_W[11] * Math.pow(d, -FSRS_W[12]) * (Math.pow(s + 1, FSRS_W[13]) - 1) * Math.exp((1 - r) * FSRS_W[14]),
				0.001,
				36500,
			),
		);
		return clamp(round8(s / Math.exp(FSRS_W[17] * FSRS_W[18])), 0.001, forgotten);
	}
	const hard = rating === 2 ? FSRS_W[15] : 1;
	const easy = rating === 4 ? FSRS_W[16] : 1;
	return round8(
		clamp(
			s * (1 + Math.exp(FSRS_W[8]) * (11 - d) * Math.pow(s, -FSRS_W[9]) * (Math.exp((1 - r) * FSRS_W[10]) - 1) * hard * easy),
			0.001,
			36500,
		),
	);
}

function intervalDays(stability: number, modifier: number): number {
	return clamp(Math.round(stability * modifier), 1, 36500);
}

/** 1. réteg — Tiszta FSRS-6 (learningSteps: [], relearningSteps: [], 0 vizsgadátum-torzítás). */
export function rate(
	schedule: FsrsSchedule,
	rating: PracticeRating,
	now = Date.now(),
	opts: FsrsRateOptions = {},
): FsrsSchedule {
	assertTimestamp(now);
	if (!Number.isInteger(rating) || rating < 1 || rating > 4) {
		throw new RangeError("rating must be 1–4");
	}
	if (!schedule || !Number.isInteger(schedule.state) || schedule.state < 0 || schedule.state > 3) {
		throw new RangeError("Invalid schedule state");
	}
	const options = resolveOptions(opts);
	const elapsed =
		schedule.state === 0 || schedule.last_review === null
			? 0
			: Math.max(0, ordinalFromTimestamp(now, options.dayStart) - ordinalFromTimestamp(schedule.last_review, options.dayStart));

	const next: FsrsSchedule = {
		...schedule,
		elapsed_days: elapsed,
		reps: schedule.reps + 1,
		last_review: now,
	};

	if (schedule.state === 0) {
		next.stability = Math.max(FSRS_W[rating - 1]!, 0.1);
		next.difficulty = clamp(initDifficulty(rating), 1, 10);
	} else {
		next.difficulty = nextDifficulty(schedule.difficulty, rating);
		next.stability =
			schedule.state === 2 ? reviewStability(schedule, rating, elapsed) : shortStability(schedule.stability, rating);
	}

	// learningSteps: [] és relearningSteps: [] -> mindig review (state: 2) és >= 1 napos intervallum!
	if (schedule.state !== 2 || rating === 1) {
		if (schedule.state === 2) next.lapses += 1;
		next.learning_steps = 0;
		next.state = 2;
		next.scheduled_days = intervalDays(next.stability, options.modifier);
		next.due = reviewDue(now, next.scheduled_days, options.dayStart);
	} else {
		const hard = Math.min(
			intervalDays(reviewStability(schedule, 2, elapsed), options.modifier),
			intervalDays(reviewStability(schedule, 3, elapsed), options.modifier),
		);
		const good = Math.max(intervalDays(reviewStability(schedule, 3, elapsed), options.modifier), hard + 1);
		const easy = Math.max(intervalDays(reviewStability(schedule, 4, elapsed), options.modifier), good + 1);
		const map: Record<2 | 3 | 4, number> = { 2: hard, 3: good, 4: easy };
		next.scheduled_days = map[rating];
		next.state = 2;
		next.learning_steps = 0;
		next.due = reviewDue(now, next.scheduled_days, options.dayStart);
	}

	next.dueDay = studyDay(next.due, options.dayStart);
	return next;
}

export interface DailyPracticeRating {
	studyDay: string;
	rating: PracticeRating;
}

/** 100% idempotens időrendi FSRS-6 fold a téma napi ratingjein. */
export function replayFsrs(
	dailyRatings: readonly DailyPracticeRating[],
	opts: FsrsRateOptions = {},
): FsrsSchedule {
	if (dailyRatings.length === 0) {
		return createSchedule(0);
	}
	const dayStart = opts.dayStart ?? DEFAULT_DAY_START_HOUR;
	const sorted = [...dailyRatings].sort((a, b) => a.studyDay.localeCompare(b.studyDay));
	let schedule = createSchedule(studyDayToTimestamp(sorted[0]!.studyDay, dayStart));
	for (const entry of sorted) {
		const ts = studyDayToTimestamp(entry.studyDay, dayStart);
		schedule = rate(schedule, entry.rating, ts, opts);
	}
	return schedule;
}

export interface TopicReadinessInput {
	schedule: FsrsSchedule;
	lastPracticeDay: string | null;
	lastTeachDay: string | null;
	hasTeachActivity: boolean;
	todayIso: string;
	examDate: string | null;
	bufferDays: number;
	targetRetention: number;
	dayStartHour: number;
	mistakeBoost: number;
	hasSevereMistake: boolean;
	activeMistakeCount: number;
}

export interface TopicReadinessOutput {
	lifecycle: "unstarted" | "unpracticed" | "practiced";
	badge: PracticeBadge | null;
	reasonTag: PracticeReasonTag | null;
	dueToday: boolean;
	isSecure: boolean;
	priorityScore: number;
	daysUntilExam: number | null;
	inBufferWindow: boolean;
	stability: number;
	difficulty: number;
	rToday: number | null;
	rExamSkip: number | null;
	deltaRExam: number;
	dueDay: string | null;
}

/** 2. réteg — Read-Only vizsgatudatos készenléti és prioritási vetület (0 S/D torzítás!). */
export function projectTopicReadiness(input: TopicReadinessInput): TopicReadinessOutput {
	const dExam = input.examDate ? diffCalendarDays(input.todayIso, input.examDate) : null;
	const futureExamDays = dExam !== null && dExam >= 0 ? dExam : null;
	const inBufferWindow = futureExamDays !== null && futureExamDays <= input.bufferDays;

	// 1. unstarted (0 Teach, 0 Practice): SOHA nem kerül Practice javaslatba!
	if (input.schedule.reps === 0 && !input.hasTeachActivity) {
		return {
			lifecycle: "unstarted",
			badge: null,
			reasonTag: null,
			dueToday: false,
			isSecure: false,
			priorityScore: 0,
			daysUntilExam: dExam,
			inBufferWindow,
			stability: 0,
			difficulty: 0,
			rToday: null,
			rExamSkip: null,
			deltaRExam: 0,
			dueDay: null,
		};
	}

	// 2. unpracticed (csak Teach-ben tanult, 0 Practice)
	if (input.schedule.reps === 0) {
		const cooledUntilTomorrow =
			input.lastTeachDay === input.todayIso &&
			(futureExamDays === null || (futureExamDays > 1 && futureExamDays > input.bufferDays));

		if (cooledUntilTomorrow) {
			return {
				lifecycle: "unpracticed",
				badge: "tomorrow",
				reasonTag: "first_practice",
				dueToday: false,
				isSecure: false,
				priorityScore: round8(0.25 + input.mistakeBoost),
				daysUntilExam: dExam,
				inBufferWindow,
				stability: 0,
				difficulty: 0,
				rToday: null,
				rExamSkip: null,
				deltaRExam: 0,
				dueDay: addCalendarDays(input.todayIso, 1),
			};
		}

		return {
			lifecycle: "unpracticed",
			badge: "due_today",
			reasonTag: "first_practice",
			dueToday: true,
			isSecure: false,
			priorityScore: round8(0.85 + input.mistakeBoost + (inBufferWindow ? 0.1 : 0)),
			daysUntilExam: dExam,
			inBufferWindow,
			stability: 0,
			difficulty: 0,
			rToday: null,
			rExamSkip: null,
			deltaRExam: 0,
			dueDay: input.todayIso,
		};
	}

	// 3. practiced (reps > 0)
	const elapsedDays = input.lastPracticeDay
		? Math.max(0, studyDayToOrdinal(input.todayIso) - studyDayToOrdinal(input.lastPracticeDay))
		: 0;
	const dueDay = input.schedule.dueDay ?? null;

	// BLOCKER #4 guard: ma már gyakorolt téma (elapsed === 0) -> deltaR_exam = 0, dueToday = false, Rendben
	if (elapsedDays === 0) {
		const rToday = 1;
		const rExamSkip = futureExamDays !== null ? retrievability(futureExamDays, input.schedule.stability) : null;
		const isSecure =
			!input.hasSevereMistake &&
			(futureExamDays !== null ? rExamSkip !== null && rExamSkip >= input.targetRetention : rToday >= input.targetRetention);
		return {
			lifecycle: "practiced",
			badge: "ok",
			reasonTag: null,
			dueToday: false,
			isSecure,
			priorityScore: 0,
			daysUntilExam: dExam,
			inBufferWindow,
			stability: input.schedule.stability,
			difficulty: input.schedule.difficulty,
			rToday,
			rExamSkip,
			deltaRExam: 0,
			dueDay,
		};
	}

	const rToday = retrievability(elapsedDays, input.schedule.stability);
	const dueBySchedule = dueDay !== null && dueDay <= input.todayIso;

	let rExamSkip: number | null = null;
	let deltaRExam = 0;
	let dueToday = false;
	let priorityScore = 0;

	if (futureExamDays !== null) {
		rExamSkip = retrievability(elapsedDays + futureExamDays, input.schedule.stability);
		const todayTs = studyDayToTimestamp(input.todayIso, input.dayStartHour);
		const sAfterGood = rate(input.schedule, 3, todayTs, {
			retention: input.targetRetention,
			dayStart: input.dayStartHour,
		}).stability;
		const rExamPractice = retrievability(futureExamDays, sAfterGood);
		deltaRExam = Math.max(0, round8(rExamPractice - rExamSkip));
		dueToday = rToday < input.targetRetention || dueBySchedule || rExamSkip < input.targetRetention;
		priorityScore = round8((1 - rExamSkip) * 0.55 + deltaRExam * 0.45 + input.mistakeBoost + (inBufferWindow ? 0.1 : 0));
	} else {
		dueToday = rToday < input.targetRetention || dueBySchedule;
		priorityScore = round8(1 - rToday + input.mistakeBoost);
	}

	let badge: PracticeBadge;
	let reasonTag: PracticeReasonTag | null = null;
	if (dueToday) {
		badge = "due_today";
		if (futureExamDays !== null && rExamSkip !== null && rExamSkip < input.targetRetention && rToday >= input.targetRetention && !dueBySchedule) {
			reasonTag = "before_exam";
		} else if (input.activeMistakeCount > 0 && input.hasSevereMistake) {
			reasonTag = "recent_mistake";
		} else if (futureExamDays !== null && inBufferWindow) {
			reasonTag = "before_exam";
		} else if (input.activeMistakeCount > 0) {
			reasonTag = "recent_mistake";
		} else {
			reasonTag = "due";
		}
	} else {
		const tomorrowIso = addCalendarDays(input.todayIso, 1);
		badge = dueDay === tomorrowIso ? "tomorrow" : "ok";
	}

	const isSecure =
		!dueToday &&
		!input.hasSevereMistake &&
		(futureExamDays !== null
			? rExamSkip !== null && rExamSkip >= input.targetRetention
			: rToday >= input.targetRetention);

	return {
		lifecycle: "practiced",
		badge,
		reasonTag,
		dueToday,
		isSecure,
		priorityScore,
		daysUntilExam: dExam,
		inBufferWindow,
		stability: input.schedule.stability,
		difficulty: input.schedule.difficulty,
		rToday,
		rExamSkip,
		deltaRExam,
		dueDay,
	};
}

export interface ColdCheckEligibilityInput {
	sourceKind: "manual" | "learning-path";
	lifecycle: "unstarted" | "unpracticed" | "practiced";
	reasonTag: PracticeReasonTag | null;
	dueToday: boolean;
	hasSevereMistake: boolean;
	openRetestCount: number;
	status?: TopicStatus;
	confidence?: number;
	lastColdCheckOutcome?: ColdCheckOutcome | null;
	fullPracticeCount?: number;
	isWobbling?: boolean;
}

/**
 * Classifies whether a manual topic belongs to the lightweight Cold Check pool
 * rather than the full Practice pool.
 */
export function isTopicColdCheckEligible(input: ColdCheckEligibilityInput): boolean {
	if (input.sourceKind !== "manual") return false;
	if (input.hasSevereMistake || input.openRetestCount > 0) return false;
	if (input.lastColdCheckOutcome === "structural_error") return false;
	if (input.reasonTag === "recent_mistake" || input.reasonTag === "before_exam") return false;

	// 1. Cooled-down first-practice topic (learned in Teach, 0 Practice/Cold Check yet)
	if (input.lifecycle === "unpracticed" && input.reasonTag === "first_practice" && input.dueToday) {
		return true;
	}

	// 2. Yellow-branch follow-up: solid spine with isolated fact gap stays in quick Cold Check pool
	if (
		input.status === "understood" &&
		typeof input.confidence === "number" &&
		input.confidence <= 6 &&
		input.lastColdCheckOutcome === "isolated_fact_gap"
	) {
		return true;
	}

	// 3. Overdue or wobbling practiced topic at confidence 6 with zero full-practice history
	if (
		input.lifecycle === "practiced" &&
		input.confidence === 6 &&
		(input.fullPracticeCount ?? 0) === 0 &&
		(input.dueToday || input.isWobbling === true)
	) {
		return true;
	}

	return false;
}

export interface RankablePracticeItem {
	targetKey: string;
	dueToday: boolean;
	priorityScore: number;
	daysUntilExam: number | null;
	title: string;
	isColdCheckEligible?: boolean;
}

function sortRankableDueItems<T extends RankablePracticeItem>(items: readonly T[]): T[] {
	return [...items].sort((a, b) => {
		if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
		const aDays = a.daysUntilExam !== null && a.daysUntilExam >= 0 ? a.daysUntilExam : Number.POSITIVE_INFINITY;
		const bDays = b.daysUntilExam !== null && b.daysUntilExam >= 0 ? b.daysUntilExam : Number.POSITIVE_INFINITY;
		if (aDays !== bDays) return aDays - bDays;
		return a.title.localeCompare(b.title, "hu");
	});
}

export function selectHeroPracticeRows<T extends RankablePracticeItem>(
	items: readonly T[],
	dailyPracticeCap: number,
): { selected: T[]; overflow: T[]; totalDueCount: number; triageActive: boolean } {
	const cap = Math.max(MIN_DAILY_PRACTICE_CAP, Math.min(MAX_DAILY_PRACTICE_CAP, Math.floor(dailyPracticeCap)));
	const due = sortRankableDueItems(items.filter((item) => item.dueToday));
	return {
		selected: due.slice(0, cap),
		overflow: due.slice(cap),
		totalDueCount: due.length,
		triageActive: due.length > cap,
	};
}

export function selectHeroColdCheckRows<T extends RankablePracticeItem>(
	items: readonly T[],
	dailyColdCheckCap = DEFAULT_DAILY_COLD_CHECK_CAP,
): { selected: T[]; overflow: T[]; totalDueCount: number; triageActive: boolean } {
	const cap = Math.max(
		MIN_DAILY_COLD_CHECK_CAP,
		Math.min(MAX_DAILY_COLD_CHECK_CAP, Math.floor(dailyColdCheckCap)),
	);
	const due = sortRankableDueItems(items.filter((item) => item.dueToday && item.isColdCheckEligible !== false));
	return {
		selected: due.slice(0, cap),
		overflow: due.slice(cap),
		totalDueCount: due.length,
		triageActive: due.length > cap,
	};
}
