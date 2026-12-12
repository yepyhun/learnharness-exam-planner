import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ModelCatalogResponse, PluginFrontendContext } from "learnharness-plugin-api";
import {
	MAX_EXTRA_MINUTES_PER_DAY,
	SPRINT_WINDOW_DAYS,
	buildClientWhatIfInputs,
	detectStrategyTrigger,
	resolveExamStudyFreq,
	simulateMultiExamRoadmap,
	type RoadmapExamInput,
	type RoadmapTopicItem,
} from "../src/adaptive-roadmap.ts";
import { renderRoadmapView } from "../src/roadmap-view.ts";
import { generateStrategyPlan } from "../src/roadmap-strategist.ts";
import { computeUserPaceCalibration } from "../src/session-telemetry.ts";
import type { PlannerSnapshot } from "../src/types.ts";

function makeItems(containerId: string, count: number, overrides: Partial<RoadmapTopicItem> = {}): RoadmapTopicItem[] {
	return Array.from({ length: count }, (_, i) => ({
		targetKey: `topic:${containerId}_${i}`,
		target: { kind: "topic" as const, topicId: `${containerId}_${i}` },
		title: `Tétel ${i + 1}`,
		containerId,
		lifecycle: overrides.lifecycle ?? "unstarted",
		isSecure: overrides.isSecure ?? false,
		effortWeight: overrides.effortWeight ?? 1.0,
		remainingWorkTEU: overrides.remainingWorkTEU ?? 1.0,
		activeMinutes: overrides.activeMinutes ?? 0,
		stuckness: overrides.stuckness ?? 0,
		isBottleneck: overrides.isBottleneck ?? false,
		dueDay: overrides.dueDay ?? null,
		dueToday: overrides.dueToday ?? false,
		openRetestCount: overrides.openRetestCount ?? 0,
		activeMistakeCount: overrides.activeMistakeCount ?? 0,
		examYieldBoost: overrides.examYieldBoost ?? 1.0,
		lastTeachDay: overrides.lastTeachDay ?? null,
	}));
}

const defaultCalibration = computeUserPaceCalibration({
	dailyActiveMinutes: new Map(),
	completedTopicMinutes: [],
	todayIso: "2026-06-01",
});

describe("EARS-02 & EARS-05: Multi-Exam GPS Waterfall, Anti-Starvation, Virtuális csúszás-ETA, >180 napos horizont & What-If", () => {
	it("E1 (5 nap, 5 tétel) + E2 (18 nap, 36 tétel) dailyTarget:0 mellett mindkettő kap napi sávot (0 starvation)", () => {
		const exams: RoadmapExamInput[] = [
			{
				containerId: "e1",
				containerName: "Algoritmusok",
				containerColor: "#3b82f6",
				sourceKind: "manual",
				examDate: "2026-06-06", // 5 nap
				bufferDays: 1,
				dailyTarget: 0,
				items: makeItems("e1", 5),
			},
			{
				containerId: "e2",
				containerName: "Lineáris algebra",
				containerColor: "#22c55e",
				sourceKind: "manual",
				examDate: "2026-06-19", // 18 nap
				bufferDays: 3,
				dailyTarget: 0,
				items: makeItems("e2", 36),
			},
		];

		const res = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams,
			calibration: defaultCalibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		assert.equal(res.hasActiveExams, true);
		const p1 = res.exams.find((e) => e.containerId === "e1")!;
		const p2 = res.exams.find((e) => e.containerId === "e2")!;
		assert.ok(p1.todayAllocTEU > 0, "E1 kap kapacitást");
		assert.ok(p2.todayAllocTEU > 0, "E2 NEM éhezik ki E1 miatt!");
		assert.equal(p1.mode, "auto");
		assert.equal(p2.mode, "auto");

		// Túlterhelt E2 esetén unmetWorkAtExam > 0, determinisztikus virtuális ETA és marginDays < -bufferDays
		assert.ok(p2.unmetWorkAtExam > 0);
		assert.ok(p2.etaDate !== null && p2.etaDate > p2.examDate);
		assert.ok(p2.marginDays !== null && p2.marginDays < -p2.bufferDays);
		assert.ok(p2.extraMinutesPerDayNeeded > 0);
		assert.equal(Number.isFinite(p2.marginDays), true);
		assert.equal(Number.isFinite(p2.extraMinutesPerDayNeeded), true);
	});

	it("vegyes manual (>=1) + auto (0): manual max 80% keretet foglalhat, auto min 20% anti-starvation tartalékot kap", () => {
		const exams: RoadmapExamInput[] = [
			{
				containerId: "m1",
				containerName: "Kézi kurzus",
				containerColor: "#f59e0b",
				sourceKind: "manual",
				examDate: "2026-06-20",
				bufferDays: 2,
				dailyTarget: 10, // nagyon magas kézi cél
				items: makeItems("m1", 30),
			},
			{
				containerId: "a1",
				containerName: "Auto kurzus",
				containerColor: "#06b6d4",
				sourceKind: "manual",
				examDate: "2026-06-25",
				bufferDays: 2,
				dailyTarget: 0,
				items: makeItems("a1", 20),
			},
		];

		const res = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams,
			calibration: defaultCalibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		const pm = res.exams.find((e) => e.containerId === "m1")!;
		const pa = res.exams.find((e) => e.containerId === "a1")!;
		assert.equal(pm.mode, "manual");
		assert.equal(pa.mode, "auto");
		assert.ok(pa.todayAllocTEU >= res.newCapacityTodayTEU * 0.19, "Auto kurzus legalább ~20% keretet kap!");
	});

	it("Plan Arbiter R2 #1: >180 napos (pl. 240 napos) vizsgánál dinamikus horizont miatt van valódi etaDate (0 null)", () => {
		const exams: RoadmapExamInput[] = [
			{
				containerId: "far",
				containerName: "Év végi szigorlat",
				containerColor: "#a855f7",
				sourceKind: "manual",
				examDate: "2027-01-27", // 240 nap 2026-06-01-től
				bufferDays: 7,
				dailyTarget: 0,
				items: makeItems("far", 30),
			},
		];

		const res = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams,
			calibration: defaultCalibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		assert.ok(res.horizonDays >= 241 && res.horizonDays <= 365);
		const pFar = res.exams[0]!;
		assert.ok(pFar.etaDate !== null, ">180 napos vizsga is kap érvényes etaDate-et");
		assert.ok(pFar.marginDays !== null && pFar.marginDays > 0);
	});

	it("What-If csúszka (overrideActiveDayMinutes) javítja az ETA-t és csökkenti a csúszást", () => {
		const exams: RoadmapExamInput[] = [
			{
				containerId: "w1",
				containerName: "Analízis II.",
				containerColor: "#ef4444",
				sourceKind: "manual",
				examDate: "2026-06-15",
				bufferDays: 2,
				dailyTarget: 0,
				items: makeItems("w1", 22),
			},
		];

		const base = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams,
			calibration: defaultCalibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			overrideActiveDayMinutes: 60,
		});
		const boosted = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams,
			calibration: defaultCalibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			overrideActiveDayMinutes: 210,
		});

		assert.ok(boosted.totalDailyCapacityTEU > base.totalDailyCapacityTEU);
		assert.ok((boosted.exams[0]!.marginDays ?? -999) > (base.exams[0]!.marginDays ?? -999));
	});

	it("peremesetek: 0 vizsga, lejárt vizsga, mai vizsga és AI trigger detektor 0 NaN/Infinity hibával", () => {
		const empty = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams: [],
			calibration: defaultCalibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		assert.equal(empty.hasActiveExams, false);
		assert.deepEqual(empty.exams, []);

		const mixed = simulateMultiExamRoadmap({
			todayIso: "2026-06-10",
			exams: [
				{
					containerId: "exp",
					containerName: "Lejárt",
					containerColor: "#999999",
					sourceKind: "manual",
					examDate: "2026-06-05",
					bufferDays: 2,
					dailyTarget: 0,
					items: makeItems("exp", 5),
				},
				{
					containerId: "today",
					containerName: "Mai vizsga",
					containerColor: "#ef4444",
					sourceKind: "manual",
					examDate: "2026-06-10",
					bufferDays: 2,
					dailyTarget: 0,
					items: makeItems("today", 4, { stuckness: 0.7, isBottleneck: true }),
				},
			],
			calibration: defaultCalibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 2,
		});

		const pExp = mixed.exams.find((e) => e.containerId === "exp")!;
		assert.equal(pExp.status, "expired");
		assert.equal(pExp.etaDate, null);
		assert.equal(pExp.marginDays, null);

		const pToday = mixed.exams.find((e) => e.containerId === "today")!;
		assert.ok(pToday.unmetWorkAtExam > 0);
		assert.ok(pToday.marginDays !== null && pToday.marginDays < -2);

		const trigger = detectStrategyTrigger(mixed.exams, null);
		assert.ok(trigger !== null);
		assert.equal(trigger.dismissed, false);
	});

	it("BLOCKER 2 regresszió: client What-If alap tempón pontosan megőrzi completedPct (50%), totalWorkTEU (10), examYieldMultiplier (1.25) és ETA/status értéket", () => {
		const secure5 = makeItems("c-half", 5, {
			lifecycle: "practiced",
			isSecure: true,
			remainingWorkTEU: 0,
			effortWeight: 1.0,
		});
		const rem5 = makeItems("c-half", 5, {
			lifecycle: "unstarted",
			isSecure: false,
			remainingWorkTEU: 1.0,
			effortWeight: 1.0,
		}).map((item, idx) => ({
			...item,
			targetKey: `topic:c-half_rem_${idx}`,
			target: { kind: "topic" as const, topicId: `c-half_rem_${idx}` },
		}));

		const exams: RoadmapExamInput[] = [
			{
				containerId: "c-half",
				containerName: "Algoritmusok",
				containerColor: "#3b82f6",
				sourceKind: "manual",
				examDate: "2026-06-15",
				bufferDays: 2,
				dailyTarget: 0,
				items: [...secure5, ...rem5],
				examYieldMultiplier: 1.25,
				daysSinceLastTeachActivity: 4,
			},
			{
				containerId: "c-other",
				containerName: "Valószínűségszámítás",
				containerColor: "#22c55e",
				sourceKind: "manual",
				examDate: "2026-06-15",
				bufferDays: 2,
				dailyTarget: 0,
				items: makeItems("c-other", 10),
				examYieldMultiplier: 1.0,
				daysSinceLastTeachActivity: 0,
			},
		];

		const baseRoadmap = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams,
			calibration: defaultCalibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		const baseHalf = baseRoadmap.exams.find((e) => e.containerId === "c-half")!;
		assert.equal(baseHalf.totalWorkTEU, 10);
		assert.equal(baseHalf.completedPct, 50);

		// Kliens-oldali What-If újra-szimuláció pontosan az alap tempón -> 0 drift!
		const clientInputs = buildClientWhatIfInputs(baseRoadmap);
		const whatIfBaseline = simulateMultiExamRoadmap({
			todayIso: baseRoadmap.todayIso,
			exams: clientInputs,
			calibration: baseRoadmap.calibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			overrideActiveDayMinutes: baseRoadmap.calibration.effectiveActiveDayMinutes,
		});

		const wiHalf = whatIfBaseline.exams.find((e) => e.containerId === "c-half")!;
		assert.equal(wiHalf.totalWorkTEU, 10, "totalWorkTEU nem eshet vissza remainingWork-re!");
		assert.equal(wiHalf.completedPct, 50, "completedPct 50% marad, NEM ugrik 0%-ra!");
		assert.equal(wiHalf.examYieldMultiplier, 1.25, "examYieldMultiplier megőrződik!");
		assert.equal(wiHalf.etaDate, baseHalf.etaDate);
		assert.equal(wiHalf.marginDays, baseHalf.marginDays);
		assert.equal(wiHalf.status, baseHalf.status);
		assert.equal(wiHalf.todayAllocTEU, baseHalf.todayAllocTEU);
		assert.deepEqual(whatIfBaseline.dailyNewSlotAllocation, baseRoadmap.dailyNewSlotAllocation);
	});

	it("BLOCKER 1 regresszió: What-If slider input eseményen az <input type='range'> DOM elem stabil marad (0 replaceChildren a slideren), csak a dinamikus al-konténer frissül", () => {
		class FakeNode {
			tagName: string;
			className = "";
			textContent = "";
			title = "";
			value = "";
			hidden = false;
			style: Record<string, string> = {};
			attrs = new Map<string, string>();
			children: FakeNode[] = [];
			listeners = new Map<string, Array<() => void>>();

			constructor(tagName: string) {
				this.tagName = tagName.toLowerCase();
			}
			setAttribute(k: string, v: string) {
				this.attrs.set(k, v);
			}
			appendChild(child: FakeNode) {
				this.children.push(child);
				return child;
			}
			append(...nodes: FakeNode[]) {
				for (const n of nodes) this.children.push(n);
			}
			replaceChildren(...nodes: FakeNode[]) {
				this.children = [...nodes];
			}
			addEventListener(type: string, fn: () => void) {
				const list = this.listeners.get(type) ?? [];
				list.push(fn);
				this.listeners.set(type, list);
			}
			dispatch(type: string) {
				for (const fn of this.listeners.get(type) ?? []) fn();
			}
			findFirst(pred: (n: FakeNode) => boolean): FakeNode | null {
				if (pred(this)) return this;
				for (const c of this.children) {
					const found = c.findFirst(pred);
					if (found) return found;
				}
				return null;
			}
		}

		const prevDocument = (globalThis as { document?: unknown }).document;
		(globalThis as { document?: unknown }).document = {
			createElement: (tag: string) => new FakeNode(tag),
			createTextNode: (text: string) => {
				const n = new FakeNode("#text");
				n.textContent = text;
				return n;
			},
		};

		try {
			const baseRoadmap = simulateMultiExamRoadmap({
				todayIso: "2026-06-01",
				exams: [
					{
						containerId: "e-dom",
						containerName: "Analízis",
						containerColor: "#3b82f6",
						sourceKind: "manual",
						examDate: "2026-06-15",
						bufferDays: 2,
						dailyTarget: 0,
						items: makeItems("e-dom", 16),
					},
				],
				calibration: defaultCalibration,
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
			});

			const snap = {
				todayIso: "2026-06-01",
				practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
				smartDashboard: { totalDuePracticeCount: 0 },
				adaptiveRoadmap: baseRoadmap,
			} as unknown as PlannerSnapshot;

			const mockCtx = {
				ui: {
					mountBadge: (el: FakeNode, opts: { text: string }) => {
						el.textContent = opts.text;
						return { dispose: () => undefined, update: () => undefined };
					},
					mountButton: (el: FakeNode, opts: { label: string }) => {
						el.textContent = opts.label;
						return { dispose: () => undefined, update: () => undefined };
					},
				},
			} as unknown as PluginFrontendContext;

			const recordedMinutes: Array<number | null> = [];
			const ac = new AbortController();
			const root = renderRoadmapView(
				mockCtx,
				snap,
				{
					selectedContainerId: "e-dom",
					whatIfMinutes: null,
					strategyPreview: null,
					generatingStrategy: false,
					applyingStrategy: false,
				},
				ac.signal,
				{
					launchingKeys: new Set(),
					onSelectContainer: () => undefined,
					onChangeWhatIfMinutes: (mins) => {
						recordedMinutes.push(mins);
					},
					onGenerateStrategy: () => undefined,
					onApplyStrategy: () => undefined,
					onDismissPreview: () => undefined,
					onResetOverlay: () => undefined,
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
				},
			) as unknown as FakeNode;

			const sliderBefore = root.findFirst((n) => n.className.includes("ep-whatif-slider"));
			assert.ok(sliderBefore, "Slider elem létezik");
			const lanesBefore = root.findFirst((n) => n.className.includes("ep-gps-lanes-card"));
			assert.ok(lanesBefore, "GPS sávok kártya létezik");
			const labelBefore = root.findFirst((n) => n.className.includes("ep-whatif-label"));
			assert.ok(labelBefore);

			// Drag 1. lépés -> 200 perc
			sliderBefore.value = "200";
			sliderBefore.dispatch("input");

			const sliderAfter = root.findFirst((n) => n.className.includes("ep-whatif-slider"));
			const lanesAfter = root.findFirst((n) => n.className.includes("ep-gps-lanes-card"));
			assert.strictEqual(sliderAfter, sliderBefore, "A húzott slider DOM node referenciája NEM cserélődhet ki!");
			assert.deepEqual(recordedMinutes, [200]);
			assert.match(labelBefore.textContent, /200 perc/);
			assert.notStrictEqual(lanesAfter, lanesBefore, "A dinamikus GPS sávok al-konténere helyben frissült!");
			ac.abort();
		} finally {
			(globalThis as { document?: unknown }).document = prevDocument;
		}
	});

	it("v4.6.1 D1 (EARS-01 & EARS-03): lejárt nehéz Biokémia + új 0 perces Kommunikáció sprint -> 4.09 TEU/nap, marginDays=-3, extra=63, (becsült) UI jelző", () => {
		const cal = {
			...defaultCalibration,
			activeDaysLast14: 6,
			completedTopicsCount: 0,
			ewmaActiveDayMinutes: 220,
			effectiveActiveDayMinutes: 184,
			effectiveStudyFreq: 0.5747,
			minutesPerTEU: 45,
			effectiveDailyCapacityTEU: 2.35,
			calibrationLevel: "calibrated" as const,
			calibrationLabel: "Mért tempód alapján",
		};

		const res = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams: [
				{
					containerId: "bio",
					containerName: "Biokémia",
					containerColor: "#ef4444",
					sourceKind: "manual",
					examDate: "2026-05-25",
					bufferDays: 1,
					dailyTarget: 0,
					items: makeItems("bio", 10, { lifecycle: "practiced", isSecure: true, remainingWorkTEU: 0 }),
					minutesPerTEU: 121.67,
					minutesPerTEUIsEstimated: false,
				},
				{
					containerId: "komm",
					containerName: "Kommunikáció",
					containerColor: "#3b82f6",
					sourceKind: "manual",
					examDate: "2026-06-05", // 4 nap (sprint!)
					bufferDays: 1,
					dailyTarget: 0,
					items: makeItems("komm", 26),
					minutesPerTEU: 45,
					minutesPerTEUIsEstimated: true,
				},
			],
			calibration: cal,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		assert.equal(res.totalDailyCapacityTEU, 4.09);
		assert.equal(res.newCapacityTodayTEU, 4.09);

		const pKomm = res.exams.find((e) => e.containerId === "komm")!;
		assert.equal(pKomm.minutesPerTEU, 45);
		assert.equal(pKomm.minutesPerTEUIsEstimated, true);
		assert.equal(pKomm.unmetWorkAtExam, 5.56);
		assert.equal(pKomm.marginDays, -3);
		assert.equal(pKomm.extraMinutesPerDayNeeded, 63);
		assert.ok(pKomm.todayAllocTEU <= res.totalDailyCapacityTEU);

		const pBio = res.exams.find((e) => e.containerId === "bio")!;
		assert.equal(pBio.status, "expired");
		assert.equal(pBio.minutesPerTEU, 121.67);
		assert.equal(pBio.minutesPerTEUIsEstimated, false);
	});

	it("v4.6.1 D3 (EARS-03): resolveExamStudyFreq és sprint vs. nem-sprint kapacitás (30 nap -> 0.50, 7 nap -> 1.0, -2 nap -> 0.50)", () => {
		assert.equal(SPRINT_WINDOW_DAYS, 7);
		assert.equal(MAX_EXTRA_MINUTES_PER_DAY, 720);
		assert.equal(resolveExamStudyFreq(30, 0.5), 0.5);
		assert.equal(resolveExamStudyFreq(8, 0.5), 0.5);
		assert.equal(resolveExamStudyFreq(7, 0.5), 1.0);
		assert.equal(resolveExamStudyFreq(0, 0.5), 1.0);
		assert.equal(resolveExamStudyFreq(-2, 0.5), 0.5);

		const cal = {
			...defaultCalibration,
			effectiveActiveDayMinutes: 120,
			effectiveStudyFreq: 0.5,
			minutesPerTEU: 45,
		};

		const far30 = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams: [
				{
					containerId: "far30",
					containerName: "Történelem",
					containerColor: "#22c55e",
					sourceKind: "manual",
					examDate: "2026-07-01", // 30 nap
					bufferDays: 0,
					dailyTarget: 0,
					items: makeItems("far30", 30),
					minutesPerTEU: 45,
					minutesPerTEUIsEstimated: false,
				},
			],
			calibration: cal,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		// 120 * 0.50 / 45 = 1.3333 -> 1.33
		assert.equal(far30.totalDailyCapacityTEU, 1.33);

		const sprint7 = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams: [
				{
					containerId: "sp7",
					containerName: "Fizika",
					containerColor: "#3b82f6",
					sourceKind: "manual",
					examDate: "2026-06-08", // 7 nap -> sprint freq = 1.0
					bufferDays: 0,
					dailyTarget: 0,
					items: makeItems("sp7", 30),
					minutesPerTEU: 45,
					minutesPerTEUIsEstimated: false,
				},
			],
			calibration: cal,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		// 120 * 1.0 / 45 = 2.6667 -> 2.67; 8 nap * 2.6667 = 21.333 TEU, unmet = 8.667 TEU (390p), extra = ceil(390/7 / 1.0) = 56
		assert.equal(sprint7.totalDailyCapacityTEU, 2.67);
		assert.equal(sprint7.exams[0]!.extraMinutesPerDayNeeded, 56);
	});

	it("v4.6.1 D4 (EARS-04): heterogén A (90p/TEU) + B (30p/TEU) perc-domain waterfall -> totalDailyCapacityTEU=2.0, A=1.0, B=1.0, unmet=0, What-If 0 drift", async () => {
		const cal = {
			...defaultCalibration,
			effectiveActiveDayMinutes: 120,
			effectiveStudyFreq: 1.0,
			minutesPerTEU: 45,
		};

		const base = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams: [
				{
					containerId: "a",
					containerName: "A",
					containerColor: "#3b82f6",
					sourceKind: "manual",
					examDate: "2026-06-11", // 10 nap
					bufferDays: 0,
					dailyTarget: 0,
					items: makeItems("a", 10),
					minutesPerTEU: 90,
					minutesPerTEUIsEstimated: false,
				},
				{
					containerId: "b",
					containerName: "B",
					containerColor: "#22c55e",
					sourceKind: "manual",
					examDate: "2026-06-11", // 10 nap
					bufferDays: 0,
					dailyTarget: 0,
					items: makeItems("b", 10),
					minutesPerTEU: 30,
					minutesPerTEUIsEstimated: false,
				},
				{
					containerId: "c-done",
					containerName: "Kész tárgy",
					containerColor: "#a855f7",
					sourceKind: "manual",
					examDate: "2026-06-15",
					bufferDays: 1,
					dailyTarget: 0,
					items: makeItems("c-done", 4, { lifecycle: "practiced", isSecure: true, remainingWorkTEU: 0 }),
					minutesPerTEU: 60,
					minutesPerTEUIsEstimated: true,
				},
			],
			calibration: cal,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		assert.equal(base.totalDailyCapacityTEU, 2.0);
		const pA = base.exams.find((e) => e.containerId === "a")!;
		const pB = base.exams.find((e) => e.containerId === "b")!;
		const pDone = base.exams.find((e) => e.containerId === "c-done")!;

		assert.equal(pA.todayAllocTEU, 1.0);
		assert.equal(pB.todayAllocTEU, 1.0);
		assert.ok(pA.todayAllocTEU + pB.todayAllocTEU <= base.totalDailyCapacityTEU);
		assert.equal(pA.unmetWorkAtExam, 0);
		assert.equal(pB.unmetWorkAtExam, 0);
		assert.equal(pA.minutesPerTEU, 90);
		assert.equal(pA.minutesPerTEUIsEstimated, false);
		assert.equal(pB.minutesPerTEU, 30);
		assert.equal(pB.minutesPerTEUIsEstimated, false);
		assert.equal(pDone.status, "done");
		assert.equal(pDone.minutesPerTEU, 60);
		assert.equal(pDone.minutesPerTEUIsEstimated, true);

		// What-If 0 drift: buildClientWhatIfInputs átmásolja minutesPerTEU + minutesPerTEUIsEstimated mezőket
		const wiInputs = buildClientWhatIfInputs(base);
		assert.equal(wiInputs.find((x) => x.containerId === "a")?.minutesPerTEU, 90);
		assert.equal(wiInputs.find((x) => x.containerId === "b")?.minutesPerTEU, 30);
		assert.equal(wiInputs.find((x) => x.containerId === "c-done")?.minutesPerTEUIsEstimated, true);

		const wiRes = simulateMultiExamRoadmap({
			todayIso: base.todayIso,
			exams: wiInputs,
			calibration: base.calibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			overrideActiveDayMinutes: 120,
		});
		assert.equal(wiRes.totalDailyCapacityTEU, base.totalDailyCapacityTEU);
		assert.equal(wiRes.exams.find((e) => e.containerId === "a")!.todayAllocTEU, 1.0);
		assert.equal(wiRes.exams.find((e) => e.containerId === "b")!.todayAllocTEU, 1.0);

		// AI Stratéga compactExams tartalmazza a kurzus-specifikus minutesPerTEU mezőt
		let capturedPrompt = "";
		await generateStrategyPlan(
			{
				inference: {
					catalog: async () => ({
						models: [
							{
								provider: "test",
								id: "m1",
								name: "Test",
								reasoning: false,
								input: ["text"],
								supportedLevels: [],
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
								contextWindow: 128000,
								maxTokens: 4096,
							},
						],
						defaults: { model: { provider: "test", id: "m1" }, thinkingLevel: "high" },
						rolePins: {},
						slots: { strong: null, cheap: null, vision: null },
						providers: [{ id: "test", name: "Test", keyPresent: true }],
					} as unknown as ModelCatalogResponse),
					complete: async (req) => {
						capturedPrompt = String(req.context.messages[0]?.content ?? "");
						return {
							stopReason: "stop",
							content: [{ type: "text", text: '{"summaryHu":"OK","triageAdvice":null,"effortWeights":[]}' }],
						} as never;
					},
					stream: async function* () {
						throw new Error("unused");
					},
				},
				aiSettings: { extractorModel: null, autoStatusOnLaunch: true },
			},
			{
				baseRevision: 1,
				roadmap: base,
				validTargetKeys: new Set(base.exams.flatMap((e) => e.remainingItems.map((i) => i.targetKey))),
				topicMetaByKey: new Map(),
				simulateWithWeights: () => base,
			},
		);
		assert.ok(capturedPrompt.includes('"minutesPerTEU":90'), "compactExams tartalmazza A minutesPerTEU értékét");
		assert.ok(capturedPrompt.includes('"minutesPerTEU":30'), "compactExams tartalmazza B minutesPerTEU értékét");
	});

	it("v4.6.1 D5 (EARS-05): szanitizálás (NaN/-10/0 -> fallback 45, 9999 -> 180), 720 p/nap plafon, és csak-done formatCapacityText (0 Infinity/NaN) + laneFoot (becsült) megjelenés/eltűnés", () => {
		const resSan = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams: [
				{
					containerId: "e-nan",
					containerName: "NaN kurzus",
					containerColor: "#3b82f6",
					sourceKind: "manual",
					examDate: "2026-06-20",
					bufferDays: 1,
					dailyTarget: 0,
					items: makeItems("e-nan", 5),
					minutesPerTEU: Number.NaN,
				},
				{
					containerId: "e-neg",
					containerName: "Negatív kurzus",
					containerColor: "#22c55e",
					sourceKind: "manual",
					examDate: "2026-06-20",
					bufferDays: 1,
					dailyTarget: 0,
					items: makeItems("e-neg", 5),
					minutesPerTEU: -10,
				},
				{
					containerId: "e-zero",
					containerName: "Nulla kurzus",
					containerColor: "#f59e0b",
					sourceKind: "manual",
					examDate: "2026-06-20",
					bufferDays: 1,
					dailyTarget: 0,
					items: makeItems("e-zero", 5),
					minutesPerTEU: 0,
				},
				{
					containerId: "e-huge",
					containerName: "Óriás kurzus",
					containerColor: "#ef4444",
					sourceKind: "manual",
					examDate: "2026-06-20",
					bufferDays: 1,
					dailyTarget: 0,
					items: makeItems("e-huge", 5),
					minutesPerTEU: 9999,
				},
			],
			calibration: { ...defaultCalibration, minutesPerTEU: Number.NaN },
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		assert.equal(resSan.exams.find((e) => e.containerId === "e-nan")!.minutesPerTEU, 45);
		assert.equal(resSan.exams.find((e) => e.containerId === "e-neg")!.minutesPerTEU, 45);
		assert.equal(resSan.exams.find((e) => e.containerId === "e-zero")!.minutesPerTEU, 45);
		assert.equal(resSan.exams.find((e) => e.containerId === "e-huge")!.minutesPerTEU, 180);
		assert.equal(Number.isFinite(resSan.totalDailyCapacityTEU), true);

		// 50 tétel / 1 nap / 60p/nap -> extraMinutesPerDayNeeded = 720 plafon, 0 NaN/Infinity
		const extreme = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams: [
				{
					containerId: "cap720",
					containerName: "Extrém sprint",
					containerColor: "#ef4444",
					sourceKind: "manual",
					examDate: "2026-06-02",
					bufferDays: 0,
					dailyTarget: 0,
					items: makeItems("cap720", 50),
					minutesPerTEU: 45,
					minutesPerTEUIsEstimated: true,
				},
			],
			calibration: {
				...defaultCalibration,
				effectiveActiveDayMinutes: 60,
				effectiveStudyFreq: 1.0,
				minutesPerTEU: 45,
			},
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		const pExtreme = extreme.exams[0]!;
		assert.equal(pExtreme.extraMinutesPerDayNeeded, 720);
		assert.equal(Number.isFinite(pExtreme.marginDays), true);
		assert.equal(Number.isFinite(pExtreme.unmetWorkAtExam), true);

		// DOM ellenőrzés: laneFoot (~X p/tétel (becsült) vs. eltűnik m>=1-nél) & formatCapacityText csak-"done" + tartomány
		class MiniNode {
			tagName: string;
			className = "";
			textContent = "";
			title = "";
			value = "";
			hidden = false;
			style: Record<string, string> = {};
			attrs = new Map<string, string>();
			children: MiniNode[] = [];
			constructor(tagName: string) {
				this.tagName = tagName.toLowerCase();
			}
			setAttribute(k: string, v: string) {
				this.attrs.set(k, v);
			}
			appendChild(child: MiniNode) {
				this.children.push(child);
				return child;
			}
			append(...nodes: MiniNode[]) {
				for (const n of nodes) this.children.push(n);
			}
			replaceChildren(...nodes: MiniNode[]) {
				this.children = [...nodes];
			}
			addEventListener() {
				// noop
			}
			collectText(): string {
				return [this.textContent, ...this.children.map((c) => c.collectText())].filter(Boolean).join(" | ");
			}
		}

		const prevDocument = (globalThis as { document?: unknown }).document;
		(globalThis as { document?: unknown }).document = {
			createElement: (tag: string) => new MiniNode(tag),
			createTextNode: (text: string) => {
				const n = new MiniNode("#text");
				n.textContent = text;
				return n;
			},
		};

		const mockCtx = {
			ui: {
				mountBadge: (el: MiniNode, opts: { text: string }) => {
					el.textContent = opts.text;
					return { dispose: () => undefined, update: () => undefined };
				},
				mountButton: (el: MiniNode, opts: { label: string }) => {
					el.textContent = opts.label;
					return { dispose: () => undefined, update: () => undefined };
				},
			},
		} as unknown as PluginFrontendContext;

		const renderText = (rm: typeof extreme) => {
			const ac = new AbortController();
			const root = renderRoadmapView(
				mockCtx,
				{
					todayIso: rm.todayIso,
					practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
					smartDashboard: { totalDuePracticeCount: 0 },
					adaptiveRoadmap: rm,
				} as unknown as PlannerSnapshot,
				{
					selectedContainerId: null,
					whatIfMinutes: null,
					strategyPreview: null,
					generatingStrategy: false,
					applyingStrategy: false,
				},
				ac.signal,
				{
					launchingKeys: new Set(),
					onSelectContainer: () => undefined,
					onChangeWhatIfMinutes: () => undefined,
					onGenerateStrategy: () => undefined,
					onApplyStrategy: () => undefined,
					onDismissPreview: () => undefined,
					onResetOverlay: () => undefined,
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
				},
			) as unknown as MiniNode;
			const text = root.collectText();
			ac.abort();
			return text;
		};

		try {
			// 1. Becsült (m=0) + mért (m>=1) egymás mellett: tartomány 38–45 perc/tétel, (becsült) csak az m=0 sávon
			const hetero = simulateMultiExamRoadmap({
				todayIso: "2026-06-01",
				exams: [
					{
						containerId: "est",
						containerName: "Kommunikáció",
						containerColor: "#3b82f6",
						sourceKind: "manual",
						examDate: "2026-06-10",
						bufferDays: 1,
						dailyTarget: 0,
						items: makeItems("est", 5),
						minutesPerTEU: 45,
						minutesPerTEUIsEstimated: true,
					},
					{
						containerId: "meas",
						containerName: "Történelem",
						containerColor: "#22c55e",
						sourceKind: "manual",
						examDate: "2026-06-12",
						bufferDays: 1,
						dailyTarget: 0,
						items: makeItems("meas", 5),
						minutesPerTEU: 37.5,
						minutesPerTEUIsEstimated: false,
					},
				],
				calibration: defaultCalibration,
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
			});
			const heteroText = renderText(hetero);
			assert.ok(heteroText.includes("38–45 perc/tétel"), `Hiányzó tartomány a kapacitás-sávból: ${heteroText}`);
			assert.ok(heteroText.includes("~45 p/tétel (becsült)"), `Hiányzó becsült címke: ${heteroText}`);
			assert.ok(heteroText.includes("~38 p/tétel") && !heteroText.includes("~38 p/tétel (becsült)"), `Mért sávon nem maradhat (becsült): ${heteroText}`);

			// 2. Csak "done" vizsgák -> formatCapacityText fallback, 0 Infinity/NaN
			const onlyDone = simulateMultiExamRoadmap({
				todayIso: "2026-06-01",
				exams: [
					{
						containerId: "done-only",
						containerName: "Kész",
						containerColor: "#22c55e",
						sourceKind: "manual",
						examDate: "2026-06-10",
						bufferDays: 1,
						dailyTarget: 0,
						items: makeItems("done-only", 3, { lifecycle: "practiced", isSecure: true, remainingWorkTEU: 0 }),
					},
				],
				calibration: defaultCalibration,
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
			});
			const doneText = renderText(onlyDone);
			assert.equal(doneText.includes("Infinity"), false, `Infinity nem jelenhet meg: ${doneText}`);
			assert.equal(doneText.includes("NaN"), false, `NaN nem jelenhet meg: ${doneText}`);
			assert.ok(doneText.includes("45 perc/tétel"), `Done fallback 45 perc/tétel elvárt: ${doneText}`);
		} finally {
			(globalThis as { document?: unknown }).document = prevDocument;
		}
	});
});
