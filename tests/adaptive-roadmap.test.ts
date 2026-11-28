import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import {
	buildClientWhatIfInputs,
	detectStrategyTrigger,
	simulateMultiExamRoadmap,
	type RoadmapExamInput,
	type RoadmapTopicItem,
} from "../src/adaptive-roadmap.ts";
import { renderRoadmapView } from "../src/roadmap-view.ts";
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
});
