import { addCalendarDays } from "./fsrs-practice.ts";
import { diffCalendarDays } from "./planner.ts";
import type {
	AdaptiveRoadmapSnapshot,
	PracticeTarget,
	RoadmapExamProjection,
	RoadmapExamStatus,
	RoadmapOverlayState,
	RoadmapTopicItem,
	StrategyTriggerInfo,
	UserPaceCalibration,
} from "./types.ts";

export type { RoadmapTopicItem, RoadmapExamProjection, AdaptiveRoadmapSnapshot, StrategyTriggerInfo };

export const PRACTICE_UNIT_TEU = 0.30;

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
}

/** Kliens-oldali What-If szimuláció bemenete (megőrzi totalWorkTEU, examYieldMultiplier és daysSinceLastTeachActivity értékeket!). */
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
	}));
}

export interface SimulateMultiExamRoadmapInput {
	todayIso: string;
	exams: readonly RoadmapExamInput[];
	calibration: UserPaceCalibration;
	dailyPracticeCap: number;
	totalDueTodayCount: number;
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
}

export function simulateMultiExamRoadmap(input: SimulateMultiExamRoadmapInput): AdaptiveRoadmapSnapshot {
	const effectiveMins =
		input.overrideActiveDayMinutes !== undefined && Number.isFinite(input.overrideActiveDayMinutes)
			? Math.max(15, Math.min(480, input.overrideActiveDayMinutes))
			: input.calibration.effectiveActiveDayMinutes;

	const totalCapacity = computeEffectiveDailyCapacityTEU(
		effectiveMins,
		input.calibration.effectiveStudyFreq,
		input.calibration.minutesPerTEU,
	);

	const states: SimExamState[] = input.exams.map((ex) => {
		const daysUntilExam = diffCalendarDays(input.todayIso, ex.examDate);
		let computedTotalWork = 0;
		let remWork = 0;
		let hasUnstarted = false;
		for (const item of ex.items) {
			const w = Number.isFinite(item.effortWeight) && item.effortWeight > 0 ? item.effortWeight : 1;
			computedTotalWork += w;
			const rw = Number.isFinite(item.remainingWorkTEU) && item.remainingWorkTEU > 0 ? item.remainingWorkTEU : 0;
			remWork += rw;
			if (item.lifecycle === "unstarted") hasUnstarted = true;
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
		};
	});

	const activeFutureStates = states.filter((s) => s.daysUntilExam >= 0 && s.initialRemainingTEU > 1e-6);

	if (activeFutureStates.length === 0) {
		const reviewOverhead0 = Math.min(
			totalCapacity * 0.45,
			Math.min(input.dailyPracticeCap, Math.max(0, input.totalDueTodayCount)) * PRACTICE_UNIT_TEU,
		);
		const newCap0 = Math.max(totalCapacity * 0.25, totalCapacity - reviewOverhead0);
		const projections = states.map((s) => buildFinalProjection(s, input, newCap0, 0));
		return {
			todayIso: input.todayIso,
			hasActiveExams: false,
			horizonDays: 180,
			calibration: input.calibration,
			totalDailyCapacityTEU: round2(totalCapacity),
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

	// Előre kiszámolt dueDay számlálók d >= 1 napokra
	const dueCountByDay = new Map<string, number>();
	for (const s of activeFutureStates) {
		for (const item of s.input.items) {
			if (item.dueDay && !item.isSecure) {
				dueCountByDay.set(item.dueDay, (dueCountByDay.get(item.dueDay) ?? 0) + 1);
			}
		}
	}

	let reviewOverheadToday = 0;
	let newCapacityToday = totalCapacity;

	for (let d = 0; d < horizonDays; d += 1) {
		const dayIso = d === 0 ? input.todayIso : addCalendarDays(input.todayIso, d);

		let dueCountD: number;
		if (d === 0) {
			dueCountD = Math.max(0, input.totalDueTodayCount);
		} else {
			let count = dueCountByDay.get(dayIso) ?? 0;
			// Puffer-ablakban lévő gyakorolt témák napi arányos terhelése
			for (const s of activeFutureStates) {
				const remToExam = s.daysUntilExam - d;
				if (remToExam >= 0 && remToExam <= s.input.bufferDays && s.input.bufferDays > 0) {
					const practicedCount = s.input.items.filter(
						(item) => item.lifecycle === "practiced" && !item.isSecure,
					).length;
					if (practicedCount > 0) {
						count += practicedCount / Math.max(1, s.input.bufferDays);
					}
				}
			}
			dueCountD = count;
		}

		const reviewOverheadD = Math.min(
			totalCapacity * 0.45,
			Math.min(input.dailyPracticeCap, dueCountD) * PRACTICE_UNIT_TEU,
		);
		const cNewD = Math.max(totalCapacity * 0.25, totalCapacity - reviewOverheadD);

		if (d === 0) {
			reviewOverheadToday = reviewOverheadD;
			newCapacityToday = cNewD;
		}

		const activeToday = activeFutureStates.filter((s) => d <= s.daysUntilExam && s.remainingWork > 1e-6);
		if (activeToday.length > 0) {
			const manualActive = activeToday.filter((s) => s.input.dailyTarget >= 1);
			const autoActive = activeToday.filter((s) => s.input.dailyTarget === 0);

			// Priority mass kiszámítása minden aktív vizsgára
			const massByExam = new Map<SimExamState, number>();
			for (const s of activeToday) {
				const daysLeft = s.daysUntilExam - d;
				const dRem =
					daysLeft <= s.input.bufferDays
						? Math.max(1, daysLeft)
						: Math.max(1, daysLeft - s.input.bufferDays);
				const rateNeeded = s.remainingWork / dRem;
				const urgencyBoost = daysLeft <= s.input.bufferDays ? 1.5 : daysLeft <= 7 ? 1.25 : 1.0;
				const mass = rateNeeded * urgencyBoost * s.examYieldMultiplier;
				massByExam.set(s, mass);
				if (d === 0) s.lastDayPriorityMass = mass;
			}

			const allocMap = new Map<SimExamState, number>();
			let sumManualAlloc = 0;

			// 1. kör: manuális vizsgák (auto mellett max 80% keret -> min 20% anti-starvation tartalék!)
			if (manualActive.length > 0) {
				const manualCap = autoActive.length > 0 ? cNewD * 0.80 : cNewD;
				const needs = manualActive.map((s) => ({
					s,
					need: Math.min(s.remainingWork, s.input.dailyTarget),
				}));
				const totalNeed = needs.reduce((acc, x) => acc + x.need, 0);
				if (totalNeed > 0) {
					const scale = totalNeed > manualCap ? manualCap / totalNeed : 1;
					for (const { s, need } of needs) {
						const alloc = Math.min(s.remainingWork, need * scale);
						allocMap.set(s, alloc);
						sumManualAlloc += alloc;
					}
				}
			}

			// 2. kör: auto vizsgák iteratív vízesése a maradék keretből
			if (autoActive.length > 0) {
				let autoBudget = Math.max(0, cNewD - sumManualAlloc);
				let pool = autoActive.filter((s) => s.remainingWork > 1e-6);
				for (let iter = 0; iter < 12 && autoBudget > 1e-6 && pool.length > 0; iter += 1) {
					const totalMass = pool.reduce((acc, s) => acc + (massByExam.get(s) ?? 0), 0);
					if (totalMass <= 0) break;
					let spent = 0;
					const nextPool: SimExamState[] = [];
					for (const s of pool) {
						const currentAlloc = allocMap.get(s) ?? 0;
						const capRem = Math.max(0, s.remainingWork - currentAlloc);
						const share = autoBudget * ((massByExam.get(s) ?? 0) / totalMass);
						const grant = Math.min(capRem, share);
						allocMap.set(s, currentAlloc + grant);
						spent += grant;
						if (capRem - grant > 1e-6) {
							nextPool.push(s);
						}
					}
					if (spent <= 1e-9) break;
					autoBudget = Math.max(0, autoBudget - spent);
					pool = nextPool;
				}
			}

			// Allokáció alkalmazása aznapra
			let totalAllocDay0 = 0;
			for (const s of activeToday) {
				const alloc = allocMap.get(s) ?? 0;
				if (d === 0) {
					s.todayAllocTEU = alloc;
					totalAllocDay0 += alloc;
				}
				s.totalAllocReceived += alloc;
				s.remainingWork = Math.max(0, s.remainingWork - alloc);
				if (s.remainingWork <= 1e-6 && s.finishDay === null) {
					s.finishDay = d;
				}
			}
			if (d === 0 && totalAllocDay0 > 0) {
				for (const s of activeToday) {
					s.todayShare = s.todayAllocTEU / totalAllocDay0;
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

	// Diszkrét napi UI darabszám & Deficit Round-Robin rotáció
	const totalNewSlots = Math.min(5, Math.max(1, Math.round(newCapacityToday)));
	const eligibleForSlots = activeFutureStates.filter((s) => s.hasUnstarted || s.initialRemainingTEU > 1e-6);
	const slotMap = allocateDiscreteDailySlots(eligibleForSlots, totalNewSlots);

	const projections = states
		.map((s) => buildFinalProjection(s, input, newCapacityToday, slotMap.get(s.input.containerId) ?? 0))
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
		totalDailyCapacityTEU: round2(totalCapacity),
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
	cNew0: number,
	todayNewSlots: number,
): RoadmapExamProjection {
	const mode: "auto" | "manual" = s.input.dailyTarget >= 1 ? "manual" : "auto";
	const bottlenecks = s.input.items
		.filter((item) => item.isBottleneck && !item.isSecure)
		.sort((a, b) => b.stuckness - a.stuckness || b.openRetestCount - a.openRetestCount || a.title.localeCompare(b.title, "hu"));
	const remainingItems = s.input.items
		.filter((item) => !item.isSecure)
		.sort((a, b) => {
			if (a.isBottleneck !== b.isBottleneck) return a.isBottleneck ? -1 : 1;
			if (a.dueToday !== b.dueToday) return a.dueToday ? -1 : 1;
			return b.remainingWorkTEU - a.remainingWorkTEU || a.title.localeCompare(b.title, "hu");
		});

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
		const postExamRate = Math.max(0.25, avgAlloc > 0 ? avgAlloc : cNew0);
		const virtualOverrunDays = Math.max(1, Math.ceil(unmetWorkAtExam / postExamRate));
		const dFinishVirtual = s.daysUntilExam + virtualOverrunDays;
		etaDate = addCalendarDays(input.todayIso, dFinishVirtual);
		marginDays = s.daysUntilExam - s.input.bufferDays - dFinishVirtual;
		extraMinutesPerDayNeeded = Math.max(
			1,
			Math.ceil(
				((unmetWorkAtExam / Math.max(1, s.daysUntilExam)) * input.calibration.minutesPerTEU) /
					Math.max(0.35, input.calibration.effectiveStudyFreq),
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
