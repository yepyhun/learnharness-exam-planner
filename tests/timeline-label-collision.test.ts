import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { buildTimelineGeometry, renderRoadmapView } from "../src/roadmap-view.ts";
import { computeUserPaceCalibration } from "../src/session-telemetry.ts";
import type {
	AdaptiveRoadmapSnapshot,
	PlannerSnapshot,
	RoadmapExamProjection,
} from "../src/types.ts";
import { SVG_XMLNS } from "../src/ui-helpers.ts";

// ---------------------------------------------------------------------------
// Minimal DOM shim for inspecting rendered timeline <svg> <text> elements
// ---------------------------------------------------------------------------

class MiniEl {
	tagName: string;
	namespaceURI: string | null;
	textContent = "";
	title = "";
	value = "";
	disabled = false;
	hidden = false;
	open = false;
	selected = false;
	style: Record<string, string> = {};
	attrs = new Map<string, string>();
	children: MiniEl[] = [];
	parentNode: MiniEl | null = null;

	constructor(tagName: string, ns: string | null = null) {
		this.tagName = ns ? tagName : tagName.toLowerCase();
		this.namespaceURI = ns;
	}

	get className(): string {
		return this.attrs.get("class") ?? "";
	}
	set className(val: string) {
		this.attrs.set("class", String(val ?? ""));
	}

	get classList() {
		const self = this;
		const tokens = () => self.className.split(/\s+/).filter(Boolean);
		return {
			contains(t: string) {
				return tokens().includes(t);
			},
			add(...ts: string[]) {
				const set = new Set(tokens());
				for (const t of ts) set.add(t);
				self.className = [...set].join(" ");
			},
			remove(...ts: string[]) {
				const set = new Set(tokens());
				for (const t of ts) set.delete(t);
				self.className = [...set].join(" ");
			},
		};
	}

	setAttribute(name: string, value: string): void {
		this.attrs.set(name, String(value));
	}
	getAttribute(name: string): string | null {
		return this.attrs.get(name) ?? null;
	}
	removeAttribute(name: string): void {
		this.attrs.delete(name);
	}
	appendChild(child: MiniEl): MiniEl {
		if (child.tagName === "#text") {
			this.textContent += child.textContent;
			return child;
		}
		child.parentNode = this;
		this.children.push(child);
		return child;
	}
	append(...nodes: Array<MiniEl | string>): void {
		for (const n of nodes) {
			if (typeof n === "string") {
				this.textContent += n;
			} else {
				this.appendChild(n);
			}
		}
	}
	replaceChildren(...nodes: Array<MiniEl | string>): void {
		this.children = [];
		this.textContent = "";
		this.append(...nodes);
	}
	innerHTML = "";
	addEventListener(): void {}
	removeEventListener(): void {}
	focus(): void {}

	findAll(pred: (el: MiniEl) => boolean): MiniEl[] {
		const out: MiniEl[] = [];
		const walk = (node: MiniEl) => {
			if (pred(node)) out.push(node);
			for (const c of node.children) walk(c);
		};
		walk(this);
		return out;
	}
}

function withMiniDom<T>(fn: () => T): T {
	const prevDoc = (globalThis as Record<string, unknown>).document;
	const prevWin = (globalThis as Record<string, unknown>).window;
	const doc = {
		createElement: (tag: string) => new MiniEl(tag),
		createElementNS: (ns: string, tag: string) => new MiniEl(tag, ns),
		createTextNode: (text: string) => {
			const t = new MiniEl("#text");
			t.textContent = text;
			return t;
		},
		body: new MiniEl("body"),
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	};
	(globalThis as Record<string, unknown>).document = doc;
	(globalThis as Record<string, unknown>).window = {
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	};
	try {
		return fn();
	} finally {
		if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
		else (globalThis as Record<string, unknown>).document = prevDoc;
		if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
		else (globalThis as Record<string, unknown>).window = prevWin;
	}
}

interface RenderedSvgLabel {
	text: string;
	x: number;
	y: number;
	anchor: "start" | "middle" | "end";
	minX: number;
	maxX: number;
}

const AUDIT_CHAR_WIDTH = 7.0;
const AUDIT_MIN_GAP = 12;

function measureLabelInterval(text: string, x: number, anchor: "start" | "middle" | "end"): { minX: number; maxX: number } {
	const width = Math.max(18, text.length * AUDIT_CHAR_WIDTH);
	if (anchor === "start") return { minX: x, maxX: x + width };
	if (anchor === "end") return { minX: x - width, maxX: x };
	return { minX: x - width / 2, maxX: x + width / 2 };
}

function makeExamProjection(overrides: Partial<RoadmapExamProjection> & {
	containerId: string;
	examDate: string;
	daysUntilExam: number;
	etaDate: string | null;
}): RoadmapExamProjection {
	return {
		containerId: overrides.containerId,
		containerName: overrides.containerName ?? "Orvosi biofizika I. (Core v4)",
		containerColor: overrides.containerColor ?? "#ef4444",
		sourceKind: "manual",
		examDate: overrides.examDate,
		daysUntilExam: overrides.daysUntilExam,
		bufferDays: overrides.bufferDays ?? 1,
		dailyTarget: 2,
		mode: "auto",
		status: overrides.status ?? "on_track",
		totalWorkTEU: 10,
		remainingWorkTEU: 9,
		completedPct: overrides.completedPct ?? 10,
		examYieldMultiplier: 1,
		daysSinceLastTeachActivity: 0,
		todayAllocTEU: 1.5,
		todayNewSlots: 1,
		etaDate: overrides.etaDate,
		marginDays: overrides.marginDays ?? 3,
		unmetWorkAtExam: 0,
		extraMinutesPerDayNeeded: 0,
		bottleneckCount: 0,
		bottlenecks: [],
		remainingItems: [],
	};
}

function renderTimelineLabels(params: {
	todayIso: string;
	exams: RoadmapExamProjection[];
	selectedContainerId?: string;
}): { viewWidth: number; labels: RenderedSvgLabel[] } {
	return withMiniDom(() => {
		const calibration = computeUserPaceCalibration({
			dailyActiveMinutes: new Map(),
			completedTopicMinutes: [],
			todayIso: params.todayIso,
		});
		const roadmap: AdaptiveRoadmapSnapshot = {
			todayIso: params.todayIso,
			hasActiveExams: params.exams.length > 0,
			horizonDays: Math.max(14, ...params.exams.map((e) => e.daysUntilExam)),
			calibration,
			totalDailyCapacityTEU: 4,
			reviewOverheadTodayTEU: 0,
			newCapacityTodayTEU: 4,
			exams: params.exams,
			dailyNewSlotAllocation: {},
			trigger: null,
			appliedOverlay: null,
			hydratingTelemetry: false,
		};
		const snap = {
			todayIso: params.todayIso,
			practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
			smartDashboard: { totalDuePracticeCount: 0 },
			adaptiveRoadmap: roadmap,
		} as unknown as PlannerSnapshot;

		const ctx = {
			call: async () => snap,
			ui: {
				mountButton: (host: MiniEl, opts: { label?: string }) => {
					const btn = new MiniEl("button");
					btn.textContent = opts.label ?? "";
					host.appendChild(btn);
					return { dispose: () => undefined };
				},
			},
		} as unknown as PluginFrontendContext;

		const ac = new AbortController();
		const root = renderRoadmapView(
			ctx,
			snap,
			{
				selectedContainerId: params.selectedContainerId ?? params.exams[0]!.containerId,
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
		) as unknown as MiniEl;
		ac.abort();

		const svg = root.findAll((n) => n.namespaceURI === SVG_XMLNS && n.tagName === "svg" && n.classList.contains("ep-timeline-svg"))[0];
		assert.ok(svg, "Expected rendered .ep-timeline-svg");
		const vb = (svg.getAttribute("viewBox") ?? "0 0 600 48").split(/\s+/).map(Number);
		const viewWidth = vb[2] || 600;

		const textNodes = svg.findAll((n) => n.tagName === "text");
		const labels: RenderedSvgLabel[] = textNodes.map((node) => {
			const text = node.textContent;
			const x = Number(node.getAttribute("x"));
			const y = Number(node.getAttribute("y"));
			const rawAnchor = node.getAttribute("text-anchor");
			const anchor: "start" | "middle" | "end" =
				rawAnchor === "end" || rawAnchor === "middle" ? rawAnchor : "start";
			const { minX, maxX } = measureLabelInterval(text, x, anchor);
			return { text, x, y, anchor, minX, maxX };
		});

		return { viewWidth, labels };
	});
}

function assertNoLabelCollisionOrClipping(
	labels: RenderedSvgLabel[],
	viewWidth: number,
	context: string,
): void {
	for (const label of labels) {
		assert.ok(
			label.minX >= 0 && label.maxX <= viewWidth,
			`${context}: label "${label.text}" clips outside [0, ${viewWidth}] -> [${label.minX.toFixed(1)}, ${label.maxX.toFixed(1)}] (x=${label.x}, anchor=${label.anchor})`,
		);
	}
	for (let i = 0; i < labels.length; i += 1) {
		for (let j = i + 1; j < labels.length; j += 1) {
			const a = labels[i]!;
			const b = labels[j]!;
			if (Math.abs(a.y - b.y) > 4) continue;
			const gap = Math.max(a.minX - b.maxX, b.minX - a.maxX);
			assert.ok(
				gap >= AUDIT_MIN_GAP,
				`${context}: labels on same row (y=${a.y}) overlap/crowd (gap=${gap.toFixed(1)} < ${AUDIT_MIN_GAP}): "${a.text}" [${a.minX.toFixed(1)}, ${a.maxX.toFixed(1)}] vs "${b.text}" [${b.minX.toFixed(1)}, ${b.maxX.toFixed(1)}]`,
			);
		}
	}
}

describe("Timeline SVG label collision avoidance", () => {
	it("prevents collision in exact screenshot scenario (daysUntilExam=15, etaDays=12, maxDaySpan=15, 2027-01-03 vs 2027-01-06)", () => {
		const geom = buildTimelineGeometry({
			daysUntilExam: 15,
			bufferDays: 1,
			etaDays: 12,
			completedPct: 10,
			maxDaySpan: 15,
		});
		assert.equal(
			geom.staggerEtaLabel,
			true,
			"Expected staggerEtaLabel=true when exam (day 15) and ETA (day 12) labels overlap",
		);

		const { viewWidth, labels } = renderTimelineLabels({
			todayIso: "2026-12-22",
			exams: [
				makeExamProjection({
					containerId: "biofizika",
					examDate: "2027-01-06",
					daysUntilExam: 15,
					etaDate: "2027-01-03",
					marginDays: 3,
				}),
			],
		});
		assert.equal(labels.length, 3);
		assertNoLabelCollisionOrClipping(labels, viewWidth, "screenshot scenario (15d exam, 12d ETA)");
	});

	it("prevents ETA label from colliding with Ma when etaDays=1 (short and wide spans)", () => {
		// Wide span (multi-exam comparison: second exam is 30d away, so day 1 sits right on top of "Ma")
		const wide = renderTimelineLabels({
			todayIso: "2026-12-22",
			selectedContainerId: "near-eta",
			exams: [
				makeExamProjection({
					containerId: "near-eta",
					examDate: "2027-01-06",
					daysUntilExam: 15,
					etaDate: "2026-12-23",
					marginDays: 14,
				}),
				makeExamProjection({
					containerId: "far-exam",
					examDate: "2027-01-21",
					daysUntilExam: 30,
					etaDate: "2027-01-18",
					marginDays: 3,
				}),
			],
		});
		assertNoLabelCollisionOrClipping(wide.labels, wide.viewWidth, "etaDays=1 on 30d span");

		// Short span (15d): day 1 and day 2 must not overlap "Ma" or clip left edge
		for (const [etaDate, label] of [
			["2026-12-22", "etaDays=0 on 15d span"],
			["2026-12-23", "etaDays=1 on 15d span"],
			["2026-12-24", "etaDays=2 on 15d span"],
			["2026-12-25", "etaDays=3 on 15d span"],
		] as const) {
			const res = renderTimelineLabels({
				todayIso: "2026-12-22",
				exams: [
					makeExamProjection({
						containerId: "biofizika",
						examDate: "2027-01-06",
						daysUntilExam: 15,
						etaDate,
					}),
				],
			});
			assertNoLabelCollisionOrClipping(res.labels, res.viewWidth, label);
		}
	});

	it("prevents Exam label from colliding with Ma when daysUntilExam=1 (with and without ETA)", () => {
		// Exam in 1 day on a 30-day multi-exam scale (examX ≈ 34.9, directly on "Ma")
		const noEta = renderTimelineLabels({
			todayIso: "2026-12-22",
			selectedContainerId: "soon-exam",
			exams: [
				makeExamProjection({
					containerId: "soon-exam",
					examDate: "2026-12-23",
					daysUntilExam: 1,
					etaDate: null,
				}),
				makeExamProjection({
					containerId: "far-exam",
					examDate: "2027-01-21",
					daysUntilExam: 30,
					etaDate: "2027-01-18",
				}),
			],
		});
		assertNoLabelCollisionOrClipping(noEta.labels, noEta.viewWidth, "daysUntilExam=1 without ETA on 30d span");
		const examLabel = noEta.labels.find((l) => l.text.startsWith("Vizsga"));
		assert.ok(examLabel && examLabel.y < 20, "Expected exam label near Ma to stagger above track (y=10)");

		// Both exam and ETA at day 1 on a 30-day scale (triple collision zone near Ma)
		const bothAtDay1 = renderTimelineLabels({
			todayIso: "2026-12-22",
			selectedContainerId: "both-day1",
			exams: [
				makeExamProjection({
					containerId: "both-day1",
					examDate: "2026-12-23",
					daysUntilExam: 1,
					etaDate: "2026-12-23",
					marginDays: 0,
				}),
				makeExamProjection({
					containerId: "far-exam",
					examDate: "2027-01-21",
					daysUntilExam: 30,
					etaDate: "2027-01-18",
				}),
			],
		});
		assertNoLabelCollisionOrClipping(bothAtDay1.labels, bothAtDay1.viewWidth, "daysUntilExam=1 & etaDays=1 on 30d span");

		// Exam at day 0..3 on 15d scale
		for (const [days, examDate] of [
			[0, "2026-12-22"],
			[1, "2026-12-23"],
			[2, "2026-12-24"],
			[3, "2026-12-25"],
		] as const) {
			const res = renderTimelineLabels({
				todayIso: "2026-12-22",
				exams: [
					makeExamProjection({
						containerId: `exam-d${days}`,
						examDate,
						daysUntilExam: days,
						etaDate: "2027-01-01",
						status: "behind",
					}),
				],
			});
			assertNoLabelCollisionOrClipping(res.labels, res.viewWidth, `daysUntilExam=${days} with overdue ETA`);
		}
	});

	it("prevents collision in overdue scenario (etaDays=18 > daysUntilExam=15)", () => {
		const geom = buildTimelineGeometry({
			daysUntilExam: 15,
			bufferDays: 1,
			etaDays: 18,
			completedPct: 20,
			maxDaySpan: 18,
		});
		assert.equal(geom.isOverdue, true);
		assert.equal(geom.staggerEtaLabel, true);

		const { viewWidth, labels } = renderTimelineLabels({
			todayIso: "2026-12-22",
			exams: [
				makeExamProjection({
					containerId: "overdue-exam",
					examDate: "2027-01-06",
					daysUntilExam: 15,
					etaDate: "2027-01-09",
					marginDays: -3,
					status: "behind",
				}),
			],
		});
		assert.equal(labels.length, 3);
		assertNoLabelCollisionOrClipping(labels, viewWidth, "overdue scenario (15d exam, 18d ETA)");

		// Wider overdue separation (15d exam, 19d ETA on 19d scale) where |etaX - examX| > 0.18 * trackWidth still overlaps
		const widerOverdue = renderTimelineLabels({
			todayIso: "2026-12-22",
			exams: [
				makeExamProjection({
					containerId: "overdue-exam-19",
					examDate: "2027-01-06",
					daysUntilExam: 15,
					etaDate: "2027-01-10",
					marginDays: -4,
					status: "behind",
				}),
			],
		});
		assertNoLabelCollisionOrClipping(widerOverdue.labels, widerOverdue.viewWidth, "overdue scenario (15d exam, 19d ETA)");
	});

	it("keeps well-spaced labels on the bottom row without unnecessary staggering", () => {
		const geom = buildTimelineGeometry({
			daysUntilExam: 15,
			bufferDays: 1,
			etaDays: 6,
			completedPct: 40,
			maxDaySpan: 15,
		});
		assert.equal(geom.staggerEtaLabel, false);

		const { viewWidth, labels } = renderTimelineLabels({
			todayIso: "2026-12-22",
			exams: [
				makeExamProjection({
					containerId: "spaced-exam",
					examDate: "2027-01-06",
					daysUntilExam: 15,
					etaDate: "2026-12-28",
					marginDays: 9,
				}),
			],
		});
		assert.equal(labels.length, 3);
		assert.ok(labels.every((l) => l.y === 41), "All 3 well-spaced labels should stay on y=41");
		assertNoLabelCollisionOrClipping(labels, viewWidth, "well-spaced scenario (15d exam, 6d ETA)");
	});

	it("clamps anchors near viewport edges and satisfies universal non-overlap across day-span grid", () => {
		const examDayOptions = [0, 1, 2, 3, 5, 8, 12, 15, 25, 30];
		const etaDayOptions: Array<number | null> = [null, 0, 1, 2, 3, 5, 8, 12, 15, 18, 19, 25, 30];
		const spanOptions = [14, 15, 20, 30];

		for (const maxDaySpan of spanOptions) {
			for (const daysUntilExam of examDayOptions) {
				for (const etaDays of etaDayOptions) {
					for (const withExplicitLabels of [false, true]) {
						const g = buildTimelineGeometry({
							daysUntilExam,
							bufferDays: 1,
							etaDays,
							completedPct: 30,
							maxDaySpan,
							...(withExplicitLabels
								? {
										todayLabel: "Ma",
										examLabel: "Vizsga · 2027. szept. 30.",
										etaLabel: "Befejezés · 2027. szept. 30.",
									}
								: {}),
						});
						const active = [g.todayLabel, g.examLabel, ...(g.etaLabel ? [g.etaLabel] : [])];
						for (const lbl of active) {
							assert.ok(
								lbl.minX >= 0 && lbl.maxX <= g.viewWidth,
								`Clipped at exam=${daysUntilExam}, eta=${etaDays}, span=${maxDaySpan}: [${lbl.minX}, ${lbl.maxX}]`,
							);
						}
						for (let i = 0; i < active.length; i += 1) {
							for (let j = i + 1; j < active.length; j += 1) {
								const a = active[i]!;
								const b = active[j]!;
								if (Math.abs(a.y - b.y) > 4) continue;
								const gap = Math.max(a.minX - b.maxX, b.minX - a.maxX);
								assert.ok(
									gap >= 14,
									`Overlap at exam=${daysUntilExam}, eta=${etaDays}, span=${maxDaySpan} (y=${a.y}): gap=${gap.toFixed(1)}`,
								);
							}
						}
					}
				}
			}
		}

		// Right-edge anchor switching check: near x=520 with a long ETA label must anchor "end" rather than clip > 600
		const nearRightEdge = buildTimelineGeometry({
			daysUntilExam: 30,
			bufferDays: 1,
			etaDays: 27,
			completedPct: 50,
			maxDaySpan: 30,
			examLabel: "Vizsga · 2027. szept. 30.",
			etaLabel: "Befejezés · 2027. szept. 30.",
		});
		assert.ok(nearRightEdge.etaLabel !== null);
		assert.equal(nearRightEdge.etaLabel.anchor, "end");
		assert.ok(nearRightEdge.etaLabel.maxX <= nearRightEdge.viewWidth);
	});
});
