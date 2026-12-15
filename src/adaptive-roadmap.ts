import { addCalendarDays } from "./fsrs-practice.ts";
import { diffCalendarDays } from "./planner.ts";
import {
	COLD_CHECK_UNIT_TEU,
	DEFAULT_DAILY_COLD_CHECK_CAP,
	type AdaptiveRoadmapSnapshot,
	type PracticeTarget,
	type RoadmapExamProjection,
	type RoadmapExamStatus,
	type RoadmapOverlayState,
	type RoadmapTopicItem,
	type StrategyTriggerInfo,
	type UserPaceCalibration,
} from "./types.ts";

export { COLD_CHECK_UNIT_TEU };
export type { RoadmapTopicItem, RoadmapExamProjection, AdaptiveRoadmapSnapshot, StrategyTriggerInfo };

export const PRACTICE_UNIT_TEU = 0.30;
export const SPRINT_WINDOW_DAYS = 7;
export const MAX_EXTRA_MINUTES_PER_DAY = 720;

export interface RoadmapExamInput {
	containerId: string;
	containerName: string;
	containerColor: string;
	sourceKind: "manual" | "learning-path";
	examDate: string;
	bufferDays: number;
	dailyTarget: number;
	items: readonly RoadmapTopicItem[];
	totalWorkTEUOverride?: number;
	examYieldMultiplier?: number;
	daysSinceLastTeachActivity?: number;
	minutesPerTEU?: number;
	minutesPerTEUIsEstimated?: boolean;
}

/** Kliens-oldali What-If szimuláció bemenete (megőrzi totalWorkTEU, examYieldMultiplier, daysSinceLastTeachActivity, minutesPerTEU és minutesPerTEUIsEstimated értékeket!). */
export function buildClientWhatIfInputs(base: AdaptiveRoadmapSnapshot): RoadmapExamInput[] {
	return base.exams.map((ex) => ({
		containerId: ex.containerId,
		containerName: ex.containerName,
		containerColor: ex.containerColor,
		sourceKind: ex.sourceKind,
		examDate: ex.examDate,
		bufferDays: ex.bufferDays,
		dailyTarget: ex.dailyTarget,
		items: ex.remainingItems,
		totalWorkTEUOverride: ex.totalWorkTEU,
		examYieldMultiplier: ex.examYieldMultiplier,
		daysSinceLastTeachActivity: ex.daysSinceLastTeachActivity,
		minutesPerTEU: ex.minutesPerTEU,
		minutesPerTEUIsEstimated: ex.minutesPerTEUIsEstimated,
	}));
}

export interface SimulateMultiExamRoadmapInput {
	todayIso: string;
	exams: readonly RoadmapExamInput[];
	calibration: UserPaceCalibration;
	dailyPracticeCap: number;
	totalDueTodayCount: number;
	dailyColdCheckCap?: number;
	totalColdCheckDueTodayCount?: number;
	overrideActiveDayMinutes?: number;
	appliedOverlay?: RoadmapOverlayState | null;
	hydratingTelemetry?: boolean;
}

/** EGYETLEN EGYSÉGES KAPACITÁS-KÉPLET (motor ÉS What-If csúszka ugyanazt hívja; 0 node:* dep!). */
export function computeEffectiveDailyCapacityTEU(
	activeDayMinutes: number,
	effectiveStudyFreq: number,
	minutesPerTEU: number,
): number {
	const safeMinutes = Number.isFinite(activeDayMinutes) && activeDayMinutes > 0 ? activeDayMinutes : 0;
	const safeFreq = Number.isFinite(effectiveStudyFreq) && effectiveStudyFreq > 0 ? effectiveStudyFreq : 0.35;
	const safePerTeu = Number.isFinite(minutesPerTEU) && minutesPerTEU > 0 ? minutesPerTEU : 45;
	return Number(Math.max(0.25, (safeMinutes * safeFreq) / safePerTeu).toFixed(4));
}

function clamp(v: number, min: number, max: number): number {
	return Math.min(Math.max(v, min), max);
}

export function resolveExamStudyFreq(daysUntilExam: number, baseFreq: number): number {
	const safeBase = Number.isFinite(baseFreq) && baseFreq > 0 ? clamp(baseFreq, 0.35, 1.0) : 0.35;
	if (Number.isFinite(daysUntilExam) && daysUntilExam >= 0 && daysUntilExam <= SPRINT_WINDOW_DAYS) {
		return 1.0;
	}
	return safeBase;
}

function sanitizeMinutesPerTEU(v: unknown, fallback: number): number {
	const safeFallback =
		typeof fallback === "number" && Number.isFinite(fallback) && fallback > 0 ? clamp(fallback, 15, 180) : 45;
	return typeof v === "number" && Number.isFinite(v) && v > 0 ? clamp(v, 15, 180) : safeFallback;
}

function round2(v: number): number {
	return Number(v.toFixed(2));
}

export function detectStrategyTrigger(
	exams: readonly RoadmapExamProjection[],
	appliedOverlay: RoadmapOverlayState | null,
): StrategyTriggerInfo | null {
	const activeFuture = exams.filter((e) => e.status !== "expired" && e.status !== "done");
	if (activeFuture.length === 0) return null;

	const reasons: string[] = [];
	const behindIds: string[] = [];
	let totalBottlenecks = 0;

	for (const ex of activeFuture) {
		totalBottlenecks += ex.bottleneckCount;
		if (ex.marginDays !== null && ex.marginDays < -2) {
			behindIds.push(`${ex.containerId}:${ex.marginDays}`);
		}
	}

	if (behindIds.length > 0) {
		reasons.push(`${behindIds.length} vizsga 2 napnál nagyobb csúszásban van`);
	}
	if (totalBottlenecks >= 2) {
		reasons.push(`${totalBottlenecks} elakadási góc azonosítva`);
	}

	// Új vizsga detektálása (ha van már elfogadott overlay, de egy aktív vizsgának egyetlen tétele sincs súlyozva)
	if (appliedOverlay) {
		const weightedKeys = new Set(Object.keys(appliedOverlay.effortWeights));
		const hasNewUnweightedExam = activeFuture.some(
			(ex) => ex.remainingItems.length > 0 && !ex.remainingItems.some((item) => weightedKeys.has(item.targetKey)),
		);
		if (hasNewUnweightedExam && Object.keys(appliedOverlay.effortWeights).length > 0) {
			reasons.push("Új, még nem súlyozott vizsga jelent meg");
		}
	}

	if (reasons.length === 0) return null;

	const triggerKey = `v4:${behindIds.sort().join(",")}|bn:${totalBottlenecks}|ex:${activeFuture
		.map((e) => e.containerId)
		.sort()
		.join(",")}`;
	return {
		triggerKey,
		reasons,
		dismissed: appliedOverlay?.dismissedTriggerKey === triggerKey,
	};
}

interface SimExamState {
	input: RoadmapExamInput;
	daysUntilExam: number;
	minutesPerTEU: number;
	minutesPerTEUIsEstimated: boolean;
	totalWorkTEU: number;
	initialRemainingTEU: number;
	remainingWork: number;
	examYieldMultiplier: number;
	daysSinceLastTeachActivity: number;
	todayAllocTEU: number;
	totalAllocReceived: number;
	finishDay: number | null;
	unmetWorkAtExam: number;
	lastDayPriorityMass: number;
	todayShare: number;
	hasUnstarted: boolean;
	hasActionableNewSlotItem: boolean;
}

export function simulateMultiExamRoadmap(input: SimulateMultiExamRoadmapInput): AdaptiveRoadmapSnapshot {
	const rawBaseMins =
		Number.isFinite(input.calibration.effectiveActiveDayMinutes) && input.calibration.effectiveActiveDayMinutes > 0
			? input.calibration.effectiveActiveDayMinutes
			: 0;
	const effectiveMins =
		input.overrideActiveDayMinutes !== undefined && Number.isFinite(input.overrideActiveDayMinutes)
			? Math.max(15, Math.min(480, input.overrideActiveDayMinutes))
			: rawBaseMins;

	const safeCalMinPerTeu = sanitizeMinutesPerTEU(input.calibration.minutesPerTEU, 45);
	const safeBaseFreq =
		Number.isFinite(input.calibration.effectiveStudyFreq) && input.calibration.effectiveStudyFreq > 0
			? clamp(input.calibration.effectiveStudyFreq, 0.35, 1.0)
			: 0.35;

	const totalCapacityFallback = computeEffectiveDailyCapacityTEU(
		effectiveMins,
		safeBaseFreq,
		safeCalMinPerTeu,
	);

	const states: SimExamState[] = input.exams.map((ex) => {
		const daysUntilExam = diffCalendarDays(input.todayIso, ex.examDate);
		const minutesPerTEU = sanitizeMinutesPerTEU(ex.minutesPerTEU, safeCalMinPerTeu);
		const minutesPerTEUIsEstimated = Boolean(ex.minutesPerTEUIsEstimated);
		let computedTotalWork = 0;
		let remWork = 0;
		let hasUnstarted = false;
		let hasActionableNewSlotItem = false;
		for (const item of ex.items) {
			const w = Number.isFinite(item.effortWeight) && item.effortWeight > 0 ? item.effortWeight : 1;
			computedTotalWork += w;
			const rw = Number.isFinite(item.remainingWorkTEU) && item.remainingWorkTEU > 0 ? item.remainingWorkTEU : 0;
			remWork += rw;
			if (!item.isSecure && item.lifecycle === "unstarted") hasUnstarted = true;
			if (!item.isSecure && !item.dueToday && !(item.dueDay !== null && item.dueDay > input.todayIso)) {
				hasActionableNewSlotItem = true;
			}
		}
		const totalWork =
			typeof ex.totalWorkTEUOverride === "number" &&
			Number.isFinite(ex.totalWorkTEUOverride) &&
			ex.totalWorkTEUOverride >= remWork
				? ex.totalWorkTEUOverride
				: computedTotalWork;
		const yieldMult =
			typeof ex.examYieldMultiplier === "number" && Number.isFinite(ex.examYieldMultiplier)
				? Math.max(1.0, Math.min(1.25, ex.examYieldMultiplier))
				: 1.0;
		const daysSinceTeach =
			typeof ex.daysSinceLastTeachActivity === "number" && Number.isFinite(ex.daysSinceLastTeachActivity)
				? Math.max(0, ex.daysSinceLastTeachActivity)
				: 0;
		return {
			input: ex,
			daysUntilExam,
			minutesPerTEU,
			minutesPerTEUIsEstimated,
			totalWorkTEU: totalWork,
			initialRemainingTEU: remWork,
			remainingWork: remWork,
			examYieldMultiplier: yieldMult,
			daysSinceLastTeachActivity: daysSinceTeach,
			todayAllocTEU: 0,
			totalAllocReceived: 0,
			finishDay: remWork <= 1e-6 ? 0 : null,
			unmetWorkAtExam: 0,
			lastDayPriorityMass: 0,
			todayShare: 0,
			hasUnstarted,
			hasActionableNewSlotItem,
		};
	});

	const safeDailyColdCheckCap =
		typeof input.dailyColdCheckCap === "number" && Number.isFinite(input.dailyColdCheckCap)
			? Math.max(0, input.dailyColdCheckCap)
			: DEFAULT_DAILY_COLD_CHECK_CAP;
	const coldCheckDueToday =
		typeof input.totalColdCheckDueTodayCount === "number" && Number.isFinite(input.totalColdCheckDueTodayCount)
			? Math.max(0, input.totalColdCheckDueTodayCount)
			: 0;

	const activeFutureStates = states.filter((s) => s.daysUntilExam >= 0 && s.initialRemainingTEU > 1e-6);

	if (activeFutureStates.length === 0) {
		const reviewOverhead0 = Math.min(
			totalCapacityFallback * 0.45,
			Math.min(input.dailyPracticeCap, Math.max(0, input.totalDueTodayCount)) * PRACTICE_UNIT_TEU +
				Math.min(safeDailyColdCheckCap, coldCheckDueToday) * COLD_CHECK_UNIT_TEU,
		);
		const newCap0 = Math.max(totalCapacityFallback * 0.25, totalCapacityFallback - reviewOverhead0);
		const cNewMin0 = newCap0 * safeCalMinPerTeu;
		const projections = states.map((s) => buildFinalProjection(s, input, cNewMin0, 0));
		return {
			todayIso: input.todayIso,
			hasActiveExams: false,
			horizonDays: 180,
			calibration: input.calibration,
			totalDailyCapacityTEU: round2(totalCapacityFallback),
			reviewOverheadTodayTEU: round2(reviewOverhead0),
			newCapacityTodayTEU: round2(newCap0),
			exams: projections,
			dailyNewSlotAllocation: {},
			trigger: null,
			appliedOverlay: input.appliedOverlay ?? null,
			hydratingTelemetry: Boolean(input.hydratingTelemetry),
		};
	}

	// Plan Arbiter R2 #1: Dinamikus szimulációs horizont (>180 napos vizsgákhoz is valódi etaDate!)
	const maxExamDays = activeFutureStates.reduce((acc, s) => Math.max(acc, s.daysUntilExam), 0);
	const horizonDays = Math.min(365, Math.max(180, maxExamDays + 1));

	// Precomputed dueDay counters for d >= 1 (separated into full Practice vs lightweight Cold Check pools)
	const duePracticeByDay = new Map<string, number>();
	const dueColdCheckByDay = new Map<string, number>();
	for (const s of activeFutureStates) {
		for (const item of s.input.items) {
			if (item.dueDay && !item.isSecure) {
				if (item.lifecycle === "unpracticed") {
					dueColdCheckByDay.set(item.dueDay, (dueColdCheckByDay.get(item.dueDay) ?? 0) + 1);
				} else {
					duePracticeByDay.set(item.dueDay, (duePracticeByDay.get(item.dueDay) ?? 0) + 1);
				}
			}
		}
	}

	let dayMin0 = Math.max(0.25 * safeCalMinPerTeu, effectiveMins * safeBaseFreq);
	let reviewMin0 = 0;
	let cNewMin0 = dayMin0;
	let refMin0 = safeCalMinPerTeu;

	for (let d = 0; d < horizonDays; d += 1) {
		const activeToday = activeFutureStates.filter((s) => d <= s.daysUntilExam && s.remainingWork > 1e-6);
		const sumRem = activeToday.reduce((acc, s) => acc + s.remainingWork, 0);
		const refMinD =
			sumRem > 1e-6
				? activeToday.reduce((acc, s) => acc + s.remainingWork * s.minutesPerTEU, 0) / sumRem
				: safeCalMinPerTeu;

		const dayFreqD = activeToday.some((s) => {
			const remDays = s.daysUntilExam - d;
			return remDays >= 0 && remDays <= SPRINT_WINDOW_DAYS;
		})
			? 1.0
			: safeBaseFreq;
		const dayMinD = Math.max(0.25 * refMinD, effectiveMins * dayFreqD);

		const dayIso = d === 0 ? input.todayIso : addCalendarDays(input.todayIso, d);

		let fullDueD: number;
		let coldCheckDueD: number;
		if (d === 0) {
			fullDueD = Math.max(0, input.totalDueTodayCount);
			coldCheckDueD = coldCheckDueToday;
		} else {
			let practiceCount = duePracticeByDay.get(dayIso) ?? 0;
			// Proportional daily review load for practiced topics inside exam buffer window
			for (const s of activeFutureStates) {
				const remToExam = s.daysUntilExam - d;
				if (remToExam >= 0 && remToExam <= s.input.bufferDays && s.input.bufferDays > 0) {
					const practicedCount = s.input.items.filter(
						(item) => item.lifecycle === "practiced" && !item.isSecure,
					).length;
					if (practicedCount > 0) {
						practiceCount += practicedCount / Math.max(1, s.input.bufferDays);
					}
				}
			}
			fullDueD = practiceCount;
			coldCheckDueD = dueColdCheckByDay.get(dayIso) ?? 0;
		}

		const reviewTeuD =
			Math.min(input.dailyPracticeCap, fullDueD) * PRACTICE_UNIT_TEU +
			Math.min(safeDailyColdCheckCap, coldCheckDueD) * COLD_CHECK_UNIT_TEU;
		const reviewMinD = Math.min(dayMinD * 0.45, reviewTeuD * refMinD);
		const cNewMinD = Math.max(dayMinD * 0.25, dayMinD - reviewMinD);

		if (d === 0) {
			dayMin0 = dayMinD;
			reviewMin0 = reviewMinD;
			cNewMin0 = cNewMinD;
			refMin0 = refMinD;
		}

		if (activeToday.length > 0) {
			const manualActive = activeToday.filter((s) => s.input.dailyTarget >= 1);
			const autoActive = activeToday.filter((s) => s.input.dailyTarget === 0);

			// Priority mass perc-domainben minden aktív vizsgára
			const massByExam = new Map<SimExamState, number>();
			for (const s of activeToday) {
				const daysLeft = s.daysUntilExam - d;
				const dRem =
					daysLeft <= s.input.bufferDays
						? Math.max(1, daysLeft)
						: Math.max(1, daysLeft - s.input.bufferDays);
				const rateNeededMin = (s.remainingWork * s.minutesPerTEU) / dRem;
				const urgencyBoost = daysLeft <= s.input.bufferDays ? 1.5 : daysLeft <= 7 ? 1.25 : 1.0;
				const mass = rateNeededMin * urgencyBoost * s.examYieldMultiplier;
				massByExam.set(s, mass);
				if (d === 0) s.lastDayPriorityMass = mass;
			}

			const allocMinMap = new Map<SimExamState, number>();
			let sumManualAllocMin = 0;

			// 1. kör: manuális vizsgák percben (auto mellett max 80% keret -> min 20% anti-starvation tartalék!)
			if (manualActive.length > 0) {
				const manualCapMin = autoActive.length > 0 ? cNewMinD * 0.80 : cNewMinD;
				const needs = manualActive.map((s) => ({
					s,
					needMin: Math.min(s.remainingWork, s.input.dailyTarget) * s.minutesPerTEU,
				}));
				const totalNeedMin = needs.reduce((acc, x) => acc + x.needMin, 0);
				if (totalNeedMin > 0) {
					const scale = totalNeedMin > manualCapMin ? manualCapMin / totalNeedMin : 1;
					for (const { s, needMin } of needs) {
						const allocMin = Math.min(s.remainingWork * s.minutesPerTEU, needMin * scale);
						allocMinMap.set(s, allocMin);
						sumManualAllocMin += allocMin;
					}
				}
			}

			// 2. kör: auto vizsgák iteratív vízesése percben a maradék keretből
			if (autoActive.length > 0) {
				let autoBudgetMin = Math.max(0, cNewMinD - sumManualAllocMin);
				let pool = autoActive.filter((s) => s.remainingWork * s.minutesPerTEU > 1e-6);
				for (let iter = 0; iter < 12 && autoBudgetMin > 1e-6 && pool.length > 0; iter += 1) {
					const totalMass = pool.reduce((acc, s) => acc + (massByExam.get(s) ?? 0), 0);
					if (totalMass <= 0) break;
					let spentMin = 0;
					const nextPool: SimExamState[] = [];
					for (const s of pool) {
						const currentAllocMin = allocMinMap.get(s) ?? 0;
						const capRemMin = Math.max(0, s.remainingWork * s.minutesPerTEU - currentAllocMin);
						const shareMin = autoBudgetMin * ((massByExam.get(s) ?? 0) / totalMass);
						const grantMin = Math.min(capRemMin, shareMin);
						allocMinMap.set(s, currentAllocMin + grantMin);
						spentMin += grantMin;
						if (capRemMin - grantMin > 1e-6) {
							nextPool.push(s);
						}
					}
					if (spentMin <= 1e-9) break;
					autoBudgetMin = Math.max(0, autoBudgetMin - spentMin);
					pool = nextPool;
				}
			}

			// Allokáció alkalmazása aznapra (perc -> kurzus-TEU)
			let totalAllocMinDay0 = 0;
			for (const s of activeToday) {
				const allocMin = allocMinMap.get(s) ?? 0;
				const allocTEU = allocMin / s.minutesPerTEU;
				if (d === 0) {
					s.todayAllocTEU = allocTEU;
					totalAllocMinDay0 += allocMin;
				}
				s.totalAllocReceived += allocTEU;
				s.remainingWork = Math.max(0, s.remainingWork - allocTEU);
				if (s.remainingWork <= 1e-6 && s.finishDay === null) {
					s.finishDay = d;
				}
			}
			if (d === 0 && totalAllocMinDay0 > 0) {
				for (const s of activeToday) {
					s.todayShare = (allocMinMap.get(s) ?? 0) / totalAllocMinDay0;
				}
			}
		}

		// Vizsganapi lezárás rögzítése
		for (const s of activeFutureStates) {
			if (d === s.daysUntilExam && s.remainingWork > 1e-6) {
				s.unmetWorkAtExam = s.remainingWork;
			}
		}

		// Ha minden aktív vizsga befejeződött vagy elmúlt a vizsganapja, megállhatunk
		const anyLeft = activeFutureStates.some((s) => d < s.daysUntilExam && s.remainingWork > 1e-6);
		if (!anyLeft) break;
	}

	const totalDailyCapacityToday = dayMin0 / refMin0;
	const reviewOverheadToday = reviewMin0 / refMin0;
	const newCapacityToday = cNewMin0 / refMin0;

	// Diszkrét napi UI darabszám & Deficit Round-Robin rotáció
	const totalNewSlots = Math.min(5, Math.max(1, Math.round(newCapacityToday)));
	const eligibleForSlots = activeFutureStates.filter((s) => s.hasUnstarted || s.hasActionableNewSlotItem);
	const slotMap = allocateDiscreteDailySlots(eligibleForSlots, totalNewSlots);

	const projections = states
		.map((s) => buildFinalProjection(s, input, cNewMin0, slotMap.get(s.input.containerId) ?? 0))
		.sort((a, b) => {
			if (a.status === "expired" && b.status !== "expired") return 1;
			if (a.status !== "expired" && b.status === "expired") return -1;
			return a.daysUntilExam - b.daysUntilExam || a.containerName.localeCompare(b.containerName, "hu");
		});

	const dailyNewSlotAllocation: Record<string, number> = {};
	for (const [k, v] of slotMap.entries()) {
		if (v > 0) dailyNewSlotAllocation[k] = v;
	}

	const trigger = detectStrategyTrigger(projections, input.appliedOverlay ?? null);

	return {
		todayIso: input.todayIso,
		hasActiveExams: true,
		horizonDays,
		calibration: input.calibration,
		totalDailyCapacityTEU: round2(totalDailyCapacityToday),
		reviewOverheadTodayTEU: round2(reviewOverheadToday),
		newCapacityTodayTEU: round2(newCapacityToday),
		exams: projections,
		dailyNewSlotAllocation,
		trigger,
		appliedOverlay: input.appliedOverlay ?? null,
		hydratingTelemetry: Boolean(input.hydratingTelemetry),
	};
}

function allocateDiscreteDailySlots(
	eligible: readonly SimExamState[],
	slots: number,
): Map<string, number> {
	const result = new Map<string, number>();
	if (eligible.length === 0 || slots <= 0) return result;

	if (slots < eligible.length) {
		// Determinisztikus Deficit Round-Robin: (daysSinceLastTeachActivity + 1) * share_i
		const ranked = [...eligible].sort((a, b) => {
			const daysA = Math.max(0, a.input.daysSinceLastTeachActivity ?? 0);
			const daysB = Math.max(0, b.input.daysSinceLastTeachActivity ?? 0);
			const shareA = a.todayShare > 0 ? a.todayShare : 1 / eligible.length;
			const shareB = b.todayShare > 0 ? b.todayShare : 1 / eligible.length;
			const scoreA = (daysA + 1) * shareA;
			const scoreB = (daysB + 1) * shareB;
			if (Math.abs(scoreB - scoreA) > 1e-9) return scoreB - scoreA;
			if (Math.abs(b.lastDayPriorityMass - a.lastDayPriorityMass) > 1e-9) {
				return b.lastDayPriorityMass - a.lastDayPriorityMass;
			}
			if (a.daysUntilExam !== b.daysUntilExam) return a.daysUntilExam - b.daysUntilExam;
			return a.input.containerId.localeCompare(b.input.containerId);
		});
		for (const s of ranked.slice(0, slots)) {
			result.set(s.input.containerId, 1);
		}
		return result;
	}

	// slots >= eligible.length: minden aktív vizsga legalább 1 slotot kap, a maradék arányosan
	for (const s of eligible) {
		result.set(s.input.containerId, 1);
	}
	let extra = slots - eligible.length;
	if (extra > 0) {
		const totalAlloc = eligible.reduce((acc, s) => acc + Math.max(0.01, s.todayAllocTEU), 0);
		const remainders = eligible.map((s) => {
			const exact = (Math.max(0.01, s.todayAllocTEU) / totalAlloc) * extra;
			const floor = Math.floor(exact);
			return { s, floor, frac: exact - floor };
		});
		let distributed = 0;
		for (const r of remainders) {
			if (r.floor > 0) {
				result.set(r.s.input.containerId, (result.get(r.s.input.containerId) ?? 0) + r.floor);
				distributed += r.floor;
			}
		}
		const left = extra - distributed;
		if (left > 0) {
			remainders.sort(
				(a, b) =>
					b.frac - a.frac ||
					b.s.lastDayPriorityMass - a.s.lastDayPriorityMass ||
					a.s.daysUntilExam - b.s.daysUntilExam ||
					a.s.input.containerId.localeCompare(b.s.input.containerId),
			);
			for (const r of remainders.slice(0, left)) {
				result.set(r.s.input.containerId, (result.get(r.s.input.containerId) ?? 0) + 1);
			}
		}
	}
	return result;
}

function buildFinalProjection(
	s: SimExamState,
	input: SimulateMultiExamRoadmapInput,
	cNewMin0: number,
	todayNewSlots: number,
): RoadmapExamProjection {
	const mode: "auto" | "manual" = s.input.dailyTarget >= 1 ? "manual" : "auto";
	const indexed = s.input.items.map((item, idx) => ({ item, idx }));
	const bottlenecks = indexed
		.filter(({ item }) => item.isBottleneck && !item.isSecure)
		.sort(
			(a, b) =>
				b.item.stuckness - a.item.stuckness ||
				b.item.openRetestCount - a.item.openRetestCount ||
				a.idx - b.idx,
		)
		.map(({ item }) => item);
	const remainingItems = indexed
		.filter(({ item }) => !item.isSecure)
		.sort((a, b) => {
			if (a.item.isBottleneck !== b.item.isBottleneck) return a.item.isBottleneck ? -1 : 1;
			if (a.item.dueToday !== b.item.dueToday) return a.item.dueToday ? -1 : 1;
			return b.item.remainingWorkTEU - a.item.remainingWorkTEU || a.idx - b.idx;
		})
		.map(({ item }) => item);

	const completedPct =
		s.totalWorkTEU <= 0
			? 100
			: Math.max(0, Math.min(100, Math.round(((s.totalWorkTEU - s.initialRemainingTEU) / s.totalWorkTEU) * 100)));

	// 1. Lejárt vizsga
	if (s.daysUntilExam < 0) {
		return {
			containerId: s.input.containerId,
			containerName: s.input.containerName,
			containerColor: s.input.containerColor,
			sourceKind: s.input.sourceKind,
			examDate: s.input.examDate,
			daysUntilExam: s.daysUntilExam,
			bufferDays: s.input.bufferDays,
			dailyTarget: s.input.dailyTarget,
			mode,
			status: "expired",
			totalWorkTEU: round2(s.totalWorkTEU),
			remainingWorkTEU: round2(s.initialRemainingTEU),
			completedPct,
			examYieldMultiplier: s.examYieldMultiplier,
			daysSinceLastTeachActivity: s.daysSinceLastTeachActivity,
			todayAllocTEU: 0,
			todayNewSlots: 0,
			etaDate: null,
			marginDays: null,
			unmetWorkAtExam: round2(s.initialRemainingTEU),
			extraMinutesPerDayNeeded: 0,
			minutesPerTEU: round2(s.minutesPerTEU),
			minutesPerTEUIsEstimated: s.minutesPerTEUIsEstimated,
			bottleneckCount: bottlenecks.length,
			bottlenecks,
			remainingItems,
		};
	}

	// 2. Kész vizsga (W === 0)
	if (s.initialRemainingTEU <= 1e-6) {
		return {
			containerId: s.input.containerId,
			containerName: s.input.containerName,
			containerColor: s.input.containerColor,
			sourceKind: s.input.sourceKind,
			examDate: s.input.examDate,
			daysUntilExam: s.daysUntilExam,
			bufferDays: s.input.bufferDays,
			dailyTarget: s.input.dailyTarget,
			mode,
			status: "done",
			totalWorkTEU: round2(s.totalWorkTEU),
			remainingWorkTEU: 0,
			completedPct: 100,
			examYieldMultiplier: s.examYieldMultiplier,
			daysSinceLastTeachActivity: s.daysSinceLastTeachActivity,
			todayAllocTEU: 0,
			todayNewSlots: 0,
			etaDate: input.todayIso,
			marginDays: s.daysUntilExam - s.input.bufferDays,
			unmetWorkAtExam: 0,
			extraMinutesPerDayNeeded: 0,
			minutesPerTEU: round2(s.minutesPerTEU),
			minutesPerTEUIsEstimated: s.minutesPerTEUIsEstimated,
			bottleneckCount: 0,
			bottlenecks: [],
			remainingItems: [],
		};
	}

	// 3. Aktív jövőbeli / mai vizsga: valós befejezés vs. virtuális csúszás-ETA
	let etaDate: string;
	let marginDays: number;
	let unmetWorkAtExam: number;
	let extraMinutesPerDayNeeded: number;

	if (s.finishDay !== null && s.finishDay <= s.daysUntilExam && s.unmetWorkAtExam <= 1e-6) {
		unmetWorkAtExam = 0;
		etaDate = addCalendarDays(input.todayIso, s.finishDay);
		marginDays = s.daysUntilExam - s.input.bufferDays - s.finishDay;
		extraMinutesPerDayNeeded = 0;
	} else {
		// Ha a horizontnál is távolabb lenne vagy a vizsganapon maradt munka
		unmetWorkAtExam = s.unmetWorkAtExam > 1e-6 ? s.unmetWorkAtExam : s.remainingWork;
		const daysObserved = Math.max(1, s.daysUntilExam + 1);
		const avgAlloc = s.totalAllocReceived / daysObserved;
		const examFallbackDailyTEU = cNewMin0 / s.minutesPerTEU;
		const postExamRate = Math.max(0.25, avgAlloc > 0 ? avgAlloc : examFallbackDailyTEU);
		const virtualOverrunDays = Math.max(1, Math.ceil(unmetWorkAtExam / postExamRate));
		const dFinishVirtual = s.daysUntilExam + virtualOverrunDays;
		etaDate = addCalendarDays(input.todayIso, dFinishVirtual);
		marginDays = s.daysUntilExam - s.input.bufferDays - dFinishVirtual;
		const examFreq = resolveExamStudyFreq(s.daysUntilExam, input.calibration.effectiveStudyFreq);
		extraMinutesPerDayNeeded = Math.min(
			MAX_EXTRA_MINUTES_PER_DAY,
			Math.max(
				1,
				Math.ceil(
					((unmetWorkAtExam / Math.max(1, s.daysUntilExam)) * s.minutesPerTEU) / examFreq,
				),
			),
		);
	}

	let status: RoadmapExamStatus;
	if (unmetWorkAtExam > 1e-6 || marginDays < 0) {
		status = "behind";
	} else if (marginDays < 2) {
		status = "tight";
	} else {
		status = "on_track";
	}

	return {
		containerId: s.input.containerId,
		containerName: s.input.containerName,
		containerColor: s.input.containerColor,
		sourceKind: s.input.sourceKind,
		examDate: s.input.examDate,
		daysUntilExam: s.daysUntilExam,
		bufferDays: s.input.bufferDays,
		dailyTarget: s.input.dailyTarget,
		mode,
		status,
		totalWorkTEU: round2(s.totalWorkTEU),
		remainingWorkTEU: round2(s.initialRemainingTEU),
		completedPct,
		examYieldMultiplier: s.examYieldMultiplier,
		daysSinceLastTeachActivity: s.daysSinceLastTeachActivity,
		todayAllocTEU: round2(s.todayAllocTEU),
		todayNewSlots,
		etaDate,
		marginDays,
		unmetWorkAtExam: round2(unmetWorkAtExam),
		extraMinutesPerDayNeeded,
		minutesPerTEU: round2(s.minutesPerTEU),
		minutesPerTEUIsEstimated: s.minutesPerTEUIsEstimated,
		bottleneckCount: bottlenecks.length,
		bottlenecks,
		remainingItems,
	};
}

export interface NewMaterialCandidateInput {
	targetKey: string;
	target: PracticeTarget;
	title: string;
	containerId: string;
	containerName: string;
	containerColor: string;
	sourceKind: "manual" | "learning-path";
	examDate: string | null;
	daysUntilExam: number | null;
	dailyQuota: number;
	orderIdx: number;
}

/** Anti-Starvation „Új anyag tanulása” válogató: a GPS napi slot-elosztása alapján minden aktív vizsgából arányosan választ. */
export function selectAntiStarvationNewMaterialRows(
	candidates: readonly NewMaterialCandidateInput[],
	slotAllocation: Readonly<Record<string, number>>,
	maxRows = 5,
): Array<Omit<NewMaterialCandidateInput, "containerId" | "orderIdx">> {
	if (candidates.length === 0) return [];

	const byContainer = new Map<string, NewMaterialCandidateInput[]>();
	for (const c of candidates) {
		let list = byContainer.get(c.containerId);
		if (!list) {
			list = [];
			byContainer.set(c.containerId, list);
		}
		list.push(c);
	}
	for (const list of byContainer.values()) {
		list.sort((a, b) => a.orderIdx - b.orderIdx || a.title.localeCompare(b.title, "hu"));
	}

	const picked: NewMaterialCandidateInput[] = [];
	const pickedKeys = new Set<string>();

	// 1. kör: GPS napi slotok alapján konténerenként (round-robin sorrendben, hogy az első sorok több vizsgát fedjenek le)
	const containerIds = [...byContainer.keys()].sort((a, b) => {
		const slotsA = slotAllocation[a] ?? 0;
		const slotsB = slotAllocation[b] ?? 0;
		if (slotsB !== slotsA) return slotsB - slotsA;
		const daysA = byContainer.get(a)![0]!.daysUntilExam ?? Number.POSITIVE_INFINITY;
		const daysB = byContainer.get(b)![0]!.daysUntilExam ?? Number.POSITIVE_INFINITY;
		return daysA - daysB || a.localeCompare(b);
	});

	const takenPerContainer = new Map<string, number>();
	let progressed = true;
	while (picked.length < maxRows && progressed) {
		progressed = false;
		for (const cid of containerIds) {
			if (picked.length >= maxRows) break;
			const quota = slotAllocation[cid] ?? 0;
			const taken = takenPerContainer.get(cid) ?? 0;
			const list = byContainer.get(cid)!;
			if (taken < quota && taken < list.length) {
				const item = list[taken]!;
				if (!pickedKeys.has(item.targetKey)) {
					picked.push(item);
					pickedKeys.add(item.targetKey);
					takenPerContainer.set(cid, taken + 1);
					progressed = true;
				}
			}
		}
	}

	// 2. kör: fallback, ha maradt üres hely és vannak még jelöltek (pl. slotAllocation üres vagy kevesebb unstarted volt)
	if (picked.length < maxRows) {
		const rest = candidates
			.filter((c) => !pickedKeys.has(c.targetKey))
			.sort((a, b) => {
				const dA = a.daysUntilExam ?? Number.POSITIVE_INFINITY;
				const dB = b.daysUntilExam ?? Number.POSITIVE_INFINITY;
				return dA - dB || a.orderIdx - b.orderIdx || a.title.localeCompare(b.title, "hu");
			});
		for (const item of rest) {
			if (picked.length >= maxRows) break;
			picked.push(item);
			pickedKeys.add(item.targetKey);
		}
	}

	return picked.map(({ containerId: _c, orderIdx: _o, ...row }) => row);
}
