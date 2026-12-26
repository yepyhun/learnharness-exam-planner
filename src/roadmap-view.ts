import type { PluginFrontendContext } from "learnharness-plugin-api";
import { buildClientWhatIfInputs, simulateMultiExamRoadmap } from "./adaptive-roadmap.ts";
import { addCalendarDays } from "./fsrs-practice.ts";
import { diffCalendarDays, parseCalendarDate } from "./planner.ts";
import {
	MAX_DAILY_MOMENTUM_BUDGET_MINUTES,
	type AdaptiveRoadmapSnapshot,
	type EffortWeightProposal,
	type ExamEtaDiffRow,
	type PlannerSnapshot,
	type PracticeTarget,
	type RoadmapExamProjection,
	type RoadmapTopicItem,
	type StrategyPlanPreview,
} from "./types.ts";
import {
	STATIC_PLAY_SVG,
	STATIC_PLUS_SVG,
	STATIC_SPARKLES_SVG,
	STATIC_TARGET_SVG,
	createEl,
	createSparkleSvg,
	createSprintToggleButton,
	createSvgEl,
	disposeWidgetHandles,
	formatDaysUntilExam,
	formatShortHuDate,
	mountRichText,
	type DisposableWidgetHandle,
} from "./ui-helpers.ts";

export const EXAM_YIELD_BADGE_THRESHOLD = 1.15;

export interface RoadmapDayBuckets {
	today: RoadmapTopicItem[];
	tomorrow: RoadmapTopicItem[];
	later: RoadmapTopicItem[];
}

export function partitionRoadmapItemsByDay(
	exam: RoadmapExamProjection,
	todayIso: string,
): RoadmapDayBuckets {
	const items = exam.remainingItems;
	if (items.length === 0) {
		return { today: [], tomorrow: [], later: [] };
	}

	const hasValidToday = parseCalendarDate(todayIso) !== null;
	const tomorrowIso = hasValidToday ? addCalendarDays(todayIso, 1) : null;

	let todayNewQuota: number;
	let tomorrowNewQuota: number;
	if (exam.mode === "auto") {
		todayNewQuota = Number.isFinite(exam.todayNewSlots) ? Math.max(0, Math.round(exam.todayNewSlots)) : 0;
		tomorrowNewQuota =
			todayNewQuota > 0
				? todayNewQuota
				: Number.isFinite(exam.todayAllocTEU) && exam.todayAllocTEU > 0
					? Math.max(1, Math.round(exam.todayAllocTEU))
					: 1;
	} else {
		const safeDailyTarget =
			Number.isFinite(exam.dailyTarget) && exam.dailyTarget >= 1 ? Math.round(exam.dailyTarget) : 1;
		todayNewQuota =
			Number.isFinite(exam.todayNewSlots) && exam.todayNewSlots > 0
				? Math.round(exam.todayNewSlots)
				: safeDailyTarget;
		tomorrowNewQuota = safeDailyTarget;
	}

	const assigned = new Set<number>();
	const todayIdx: number[] = [];
	const tomorrowIdx: number[] = [];
	const laterIdx: number[] = [];

	// 1. fázis: ma esedékes tételek
	for (let i = 0; i < items.length; i += 1) {
		if (items[i]!.dueToday === true) {
			todayIdx.push(i);
			assigned.add(i);
		}
	}

	// 2. fázis: holnap esedékes tételek (lefoglalva holnapra, ne csússzanak fel a mai kvótába)
	if (tomorrowIso !== null) {
		for (let i = 0; i < items.length; i += 1) {
			if (!assigned.has(i) && items[i]!.dueDay === tomorrowIso) {
				tomorrowIdx.push(i);
				assigned.add(i);
			}
		}
	}

	// 2b. fázis: jövőbeli FSRS cooldown tételek (dueToday !== true && dueDay > todayIso) -> közvetlenül laterIdx-be, kvóta fogyasztása nélkül
	for (let i = 0; i < items.length; i += 1) {
		if (assigned.has(i)) continue;
		const item = items[i]!;
		if (
			item.dueToday !== true &&
			item.dueDay !== null &&
			(hasValidToday ? item.dueDay > todayIso : item.lifecycle !== "unstarted")
		) {
			laterIdx.push(i);
			assigned.add(i);
		}
	}

	// 3. fázis: fennmaradó tételek eredeti bemeneti sorrendben
	let remToday = todayNewQuota;
	let remTomorrow = tomorrowNewQuota;
	for (let i = 0; i < items.length; i += 1) {
		if (assigned.has(i)) continue;
		assigned.add(i);
		if (remToday > 0) {
			todayIdx.push(i);
			remToday -= 1;
		} else if (remTomorrow > 0) {
			tomorrowIdx.push(i);
			remTomorrow -= 1;
		} else {
			laterIdx.push(i);
		}
	}

	return {
		today: todayIdx.map((i) => items[i]!),
		tomorrow: tomorrowIdx.map((i) => items[i]!),
		later: laterIdx.map((i) => items[i]!),
	};
}

// ---------------------------------------------------------------------------
// Pure exported helpers for Timeline SVG & 2-Second AI Strategist Preview
// ---------------------------------------------------------------------------

export type TimelineTextAnchor = "start" | "middle" | "end";

export interface TimelineLabelPlacement {
	x: number;
	y: number;
	anchor: TimelineTextAnchor;
	minX: number;
	maxX: number;
}

export interface TimelineGeometryInput {
	daysUntilExam: number;
	bufferDays: number;
	etaDays: number | null;
	completedPct: number;
	maxDaySpan: number;
	todayLabel?: string;
	examLabel?: string;
	etaLabel?: string;
}

export interface TimelineGeometry {
	viewWidth: number;
	viewHeight: number;
	trackY: number;
	todayX: number;
	trackEndX: number;
	examX: number;
	bufferX: number;
	progressEndX: number;
	etaX: number | null;
	isOverdue: boolean;
	staggerEtaLabel: boolean;
	todayLabel: TimelineLabelPlacement;
	examLabel: TimelineLabelPlacement;
	etaLabel: TimelineLabelPlacement | null;
}

const TIMELINE_VIEW_WIDTH = 600;
const TIMELINE_VIEW_HEIGHT = 48;
const TIMELINE_PAD_X = 16;
const TIMELINE_TRACK_Y = 20;
const TIMELINE_TOP_LABEL_Y = 10;
const TIMELINE_BOTTOM_LABEL_Y = 41;
const TIMELINE_LABEL_EDGE_PAD = 4;
const TIMELINE_LABEL_MIN_GAP = 14;
// Conservative SVG user-unit width per character for 11px weight 500/600 labels (covers sans-serif & monospace)
const TIMELINE_CHAR_WIDTH = 7.4;
const TIMELINE_LABEL_BASE_PAD = 4;
const DEFAULT_TODAY_LABEL = "Ma";
const DEFAULT_EXAM_LABEL = "Vizsga · 2027. szept. 30.";
const DEFAULT_ETA_LABEL = "Befejezés · 2027. szept. 30.";

function clampPct(v: number): number {
	return Math.max(0, Math.min(100, v));
}

function estimateTimelineLabelWidth(label: string): number {
	return Math.max(20, Math.ceil(label.length * TIMELINE_CHAR_WIDTH + TIMELINE_LABEL_BASE_PAD));
}

function placeHorizontalLabel(
	markerX: number,
	width: number,
	viewWidth: number,
	edgePad: number,
	forcedAnchor?: TimelineTextAnchor,
): { x: number; anchor: TimelineTextAnchor; minX: number; maxX: number } {
	const half = width / 2;
	let anchor: TimelineTextAnchor = forcedAnchor ?? "middle";
	if (!forcedAnchor) {
		if (markerX + half > viewWidth - edgePad) {
			anchor = "end";
		} else if (markerX - half < edgePad) {
			anchor = "start";
		}
	}

	if (anchor === "start") {
		const maxStart = Math.max(edgePad, viewWidth - edgePad - width);
		const x = Math.max(edgePad, Math.min(maxStart, markerX));
		return { x, anchor, minX: x, maxX: x + width };
	}
	if (anchor === "end") {
		const minEnd = Math.min(viewWidth - edgePad, edgePad + width);
		const x = Math.max(minEnd, Math.min(viewWidth - edgePad, markerX));
		return { x, anchor, minX: x - width, maxX: x };
	}
	const minMid = Math.min(viewWidth / 2, edgePad + half);
	const maxMid = Math.max(viewWidth / 2, viewWidth - edgePad - half);
	const x = Math.max(minMid, Math.min(maxMid, markerX));
	return { x, anchor, minX: x - half, maxX: x + half };
}

function labelsOverlapHorizontally(
	a: { minX: number; maxX: number },
	b: { minX: number; maxX: number },
	minGap: number,
): boolean {
	return a.minX < b.maxX + minGap && b.minX < a.maxX + minGap;
}

export function buildTimelineGeometry(input: TimelineGeometryInput): TimelineGeometry {
	const viewWidth = TIMELINE_VIEW_WIDTH;
	const viewHeight = TIMELINE_VIEW_HEIGHT;
	const padX = TIMELINE_PAD_X;
	const trackWidth = viewWidth - padX * 2;
	const span = Math.max(14, input.maxDaySpan, input.daysUntilExam, input.etaDays ?? 0);
	const toX = (days: number): number => padX + (clampPct((Math.max(0, days) / span) * 100) / 100) * trackWidth;

	const todayX = padX;
	const examX = toX(input.daysUntilExam);
	const bufferX = toX(Math.max(0, input.daysUntilExam - Math.max(0, input.bufferDays)));
	const progressEndX = todayX + (clampPct(input.completedPct) / 100) * Math.max(0, examX - todayX);
	const etaX = input.etaDays !== null ? toX(input.etaDays) : null;
	const isOverdue = input.etaDays !== null && input.etaDays > input.daysUntilExam;

	const todayWidth = estimateTimelineLabelWidth(input.todayLabel ?? DEFAULT_TODAY_LABEL);
	const examWidth = estimateTimelineLabelWidth(input.examLabel ?? DEFAULT_EXAM_LABEL);
	const etaWidth = etaX !== null ? estimateTimelineLabelWidth(input.etaLabel ?? DEFAULT_ETA_LABEL) : 0;

	const todayH = placeHorizontalLabel(todayX, todayWidth, viewWidth, TIMELINE_LABEL_EDGE_PAD, "start");
	let examH = placeHorizontalLabel(examX, examWidth, viewWidth, TIMELINE_LABEL_EDGE_PAD);
	let etaH = etaX !== null ? placeHorizontalLabel(etaX, etaWidth, viewWidth, TIMELINE_LABEL_EDGE_PAD) : null;

	let examY = TIMELINE_BOTTOM_LABEL_Y;
	let etaY = TIMELINE_BOTTOM_LABEL_Y;

	const hitTodayExam = labelsOverlapHorizontally(todayH, examH, TIMELINE_LABEL_MIN_GAP);
	if (etaH === null || etaX === null) {
		if (hitTodayExam) {
			examY = TIMELINE_TOP_LABEL_Y;
		}
	} else {
		const hitTodayEta = labelsOverlapHorizontally(todayH, etaH, TIMELINE_LABEL_MIN_GAP);
		const hitExamEta = labelsOverlapHorizontally(examH, etaH, TIMELINE_LABEL_MIN_GAP);

		if (hitTodayExam && hitTodayEta) {
			if (!hitExamEta) {
				examY = TIMELINE_TOP_LABEL_Y;
				etaY = TIMELINE_TOP_LABEL_Y;
			} else if (etaX < examX) {
				// Place ETA (closer to today) above the track and nudge Exam clear of Ma on the bottom row
				etaY = TIMELINE_TOP_LABEL_Y;
				examH = placeHorizontalLabel(
					Math.max(examX, todayH.maxX + TIMELINE_LABEL_MIN_GAP),
					examWidth,
					viewWidth,
					TIMELINE_LABEL_EDGE_PAD,
					"start",
				);
			} else {
				// Place Exam above the track and nudge ETA clear of Ma on the bottom row
				examY = TIMELINE_TOP_LABEL_Y;
				etaH = placeHorizontalLabel(
					Math.max(etaX, todayH.maxX + TIMELINE_LABEL_MIN_GAP),
					etaWidth,
					viewWidth,
					TIMELINE_LABEL_EDGE_PAD,
					"start",
				);
			}
		} else if (hitTodayExam) {
			// Exam collides with Ma (and possibly ETA), while ETA is clear of Ma -> lift Exam above track
			examY = TIMELINE_TOP_LABEL_Y;
		} else if (hitTodayEta) {
			// ETA collides with Ma (and possibly Exam), while Exam is clear of Ma -> lift ETA above track
			etaY = TIMELINE_TOP_LABEL_Y;
		} else if (hitExamEta) {
			// Exam and ETA collide while both are clear of Ma -> lift Exam above track
			examY = TIMELINE_TOP_LABEL_Y;
		}
	}

	const todayLabel: TimelineLabelPlacement = { ...todayH, y: TIMELINE_BOTTOM_LABEL_Y };
	const examLabel: TimelineLabelPlacement = { ...examH, y: examY };
	const etaLabel: TimelineLabelPlacement | null = etaH !== null ? { ...etaH, y: etaY } : null;
	const staggerEtaLabel =
		examLabel.y !== TIMELINE_BOTTOM_LABEL_Y ||
		(etaLabel !== null && etaLabel.y !== TIMELINE_BOTTOM_LABEL_Y);

	return {
		viewWidth,
		viewHeight,
		trackY: TIMELINE_TRACK_Y,
		todayX,
		trackEndX: viewWidth - padX,
		examX,
		bufferX,
		progressEndX,
		etaX,
		isOverdue,
		staggerEtaLabel,
		todayLabel,
		examLabel,
		etaLabel,
	};
}

export function formatModelDisplayLabel(rawModelUsed: string): string {
	const trimmed = typeof rawModelUsed === "string" ? rawModelUsed.trim() : "";
	if (!trimmed) return "";
	const parenMatch = /^(.+?)\s*\([^()]+\)\s*$/.exec(trimmed);
	if (parenMatch && parenMatch[1]?.trim()) {
		return parenMatch[1].trim();
	}
	const slashIdx = trimmed.indexOf("/");
	if (slashIdx >= 0 && slashIdx < trimmed.length - 1) {
		return trimmed.slice(slashIdx + 1).trim();
	}
	return trimmed;
}

function extractFirstSentence(text: string | null | undefined, maxLen = 140): string | null {
	const trimmed = typeof text === "string" ? text.trim() : "";
	if (!trimmed) return null;
	const match = /^[^.!?]+[.!?]/.exec(trimmed);
	const sentence = (match ? match[0] : trimmed).trim();
	return sentence.length > maxLen ? `${sentence.slice(0, maxLen - 1).trimEnd()}…` : sentence;
}

export function deriveStrategyVerdict(prev: StrategyPlanPreview): {
	headline: string;
	todayAction: string | null;
} {
	const explicitHeadline = prev.strategyHeadline?.trim();
	const explicitToday = prev.todayAction?.trim();
	if (explicitHeadline) {
		return {
			headline: explicitHeadline,
			todayAction: explicitToday || null,
		};
	}
	const fallback =
		extractFirstSentence(prev.triageAdvice) ??
		extractFirstSentence(prev.summaryHu) ??
		"Nézd át a javasolt tanulási stratégiát.";
	return {
		headline: fallback,
		todayAction: explicitToday || null,
	};
}

export interface StrategyWeightChangeGroup {
	groupKey: string;
	containerId: string | null;
	containerName: string;
	containerColor: string | null;
	items: EffortWeightProposal[];
}

export interface StrategyWeightChangesSummary {
	groups: StrategyWeightChangeGroup[];
	heavier: number;
	lighter: number;
	total: number;
	weightDeltaByContainer: Map<string, number>;
}

export function collectStrategyWeightChanges(
	proposals: readonly EffortWeightProposal[],
): StrategyWeightChangesSummary {
	const groupMap = new Map<string, StrategyWeightChangeGroup>();
	const weightDeltaByContainer = new Map<string, number>();
	let heavier = 0;
	let lighter = 0;
	let total = 0;

	for (const wp of proposals) {
		if (!Number.isFinite(wp.currentWeight) || !Number.isFinite(wp.proposedWeight)) continue;
		const diff = wp.proposedWeight - wp.currentWeight;
		if (Math.abs(diff) < 1e-6) continue;

		total += 1;
		if (diff > 0) heavier += 1;
		else lighter += 1;

		const groupKey = wp.containerId || wp.containerName || "_default";
		let group = groupMap.get(groupKey);
		if (!group) {
			group = {
				groupKey,
				containerId: wp.containerId ?? null,
				containerName: wp.containerName || "Tételek",
				containerColor: wp.containerColor ?? null,
				items: [],
			};
			groupMap.set(groupKey, group);
		}
		group.items.push(wp);

		if (wp.containerId) {
			weightDeltaByContainer.set(wp.containerId, (weightDeltaByContainer.get(wp.containerId) ?? 0) + diff);
		}
		if (wp.containerName) {
			weightDeltaByContainer.set(wp.containerName, (weightDeltaByContainer.get(wp.containerName) ?? 0) + diff);
		}
	}

	return {
		groups: [...groupMap.values()],
		heavier,
		lighter,
		total,
		weightDeltaByContainer,
	};
}

export function formatEtaImpactDelta(
	row: ExamEtaDiffRow,
	courseWeightDelta: number,
): { text: string; tone: "up" | "down" | "neutral" } {
	if (!row.beforeEtaDate || !row.afterEtaDate) {
		return { text: "Frissített időbecslés", tone: "neutral" };
	}
	if (!parseCalendarDate(row.beforeEtaDate) || !parseCalendarDate(row.afterEtaDate)) {
		return { text: "Változatlan", tone: "neutral" };
	}
	const deltaDays = diffCalendarDays(row.beforeEtaDate, row.afterEtaDate);
	if (deltaDays > 0) {
		return {
			text:
				courseWeightDelta > 0
					? `+${deltaDays} nap · Nehezebb tételekkel számolva`
					: `+${deltaDays} nap · Frissített időbecslés`,
			tone: "up",
		};
	}
	if (deltaDays < 0) {
		return {
			text: `−${Math.abs(deltaDays)} nap`,
			tone: "down",
		};
	}
	return { text: "Változatlan", tone: "neutral" };
}

const HU_WEIGHT_FORMAT = new Intl.NumberFormat("hu-HU", { maximumFractionDigits: 2 });

function formatWeightHu(weight: number): string {
	return `${HU_WEIGHT_FORMAT.format(weight)}×`;
}

// ---------------------------------------------------------------------------
// View State & Callbacks
// ---------------------------------------------------------------------------

export interface RoadmapViewState {
	selectedContainerId: string | null;
	whatIfMinutes: number | null;
	strategyPreview: StrategyPlanPreview | null;
	generatingStrategy: boolean;
	applyingStrategy: boolean;
	laterExpandedIds?: ReadonlySet<string>;
}

export interface RoadmapViewCallbacks {
	launchingKeys: ReadonlySet<string>;
	onSelectContainer: (containerId: string) => void;
	onChangeWhatIfMinutes: (minutes: number | null) => void;
	onGenerateStrategy: () => void;
	onApplyStrategy: (preview: StrategyPlanPreview) => void;
	onDismissPreview: () => void;
	onResetOverlay: () => void;
	onLaunchSmart: (target: PracticeTarget, sessionKind: "practice" | "teach", targetKey: string) => void;
	onOpenNewCourse: () => void;
	onToggleLaterExpanded?: (containerId: string, expanded: boolean) => void;
	onToggleCourseSprint?: (courseId: string, nextPace: "sprint" | "normal") => void;
}

function bindRoadmapPopover(
	trigger: HTMLButtonElement,
	popover: HTMLElement,
	signal: AbortSignal,
	closeSiblings: () => void,
): () => void {
	popover.hidden = true;
	trigger.setAttribute("aria-expanded", "false");
	const close = (): void => {
		if (popover.hidden) return;
		popover.hidden = true;
		trigger.setAttribute("aria-expanded", "false");
	};
	trigger.addEventListener(
		"click",
		(ev) => {
			ev?.stopPropagation?.();
			if (popover.hidden) {
				closeSiblings();
				popover.hidden = false;
				trigger.setAttribute("aria-expanded", "true");
			} else {
				close();
			}
		},
		{ signal },
	);
	if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
		document.addEventListener(
			"pointerdown",
			(ev) => {
				if (popover.hidden) return;
				const target = ev.target as Node | null;
				if (target && (popover.contains(target) || trigger.contains(target))) return;
				close();
			},
			{ capture: true, signal },
		);
		document.addEventListener(
			"keydown",
			(ev) => {
				if (popover.hidden) return;
				if ((ev as KeyboardEvent).key === "Escape") close();
			},
			{ signal },
		);
	}
	return close;
}

function buildExamTimelineSvg(
	ex: RoadmapExamProjection,
	todayIso: string,
	maxDaySpan: number,
	refYear: number | undefined,
): SVGElement {
	const etaDays = ex.etaDate && parseCalendarDate(ex.etaDate) && parseCalendarDate(todayIso)
		? Math.max(0, diffCalendarDays(todayIso, ex.etaDate))
		: null;
	const todayText = DEFAULT_TODAY_LABEL;
	const examText = `Vizsga · ${formatShortHuDate(ex.examDate, refYear)}`;
	const etaText = etaDays !== null && ex.etaDate ? `Befejezés · ${formatShortHuDate(ex.etaDate, refYear)}` : undefined;
	const g = buildTimelineGeometry({
		daysUntilExam: Math.max(0, ex.daysUntilExam),
		bufferDays: Math.max(0, ex.bufferDays),
		etaDays,
		completedPct: ex.completedPct,
		maxDaySpan,
		todayLabel: todayText,
		examLabel: examText,
		etaLabel: etaText,
	});

	const svg = createSvgEl("svg", {
		class: "ep-timeline-svg",
		viewBox: `0 0 ${g.viewWidth} ${g.viewHeight}`,
		role: "img",
		"aria-label": `${ex.containerName} idővonal: vizsga ${ex.examDate}${ex.etaDate ? `, várható befejezés ${ex.etaDate}` : ""}`,
	});

	// Base track
	svg.appendChild(
		createSvgEl("line", {
			class: "ep-tl-base",
			x1: g.todayX,
			y1: g.trackY,
			x2: g.trackEndX,
			y2: g.trackY,
			"stroke-width": 4,
			"stroke-linecap": "round",
		}),
	);

	// Buffer zone (subtle segment before exam)
	if (g.examX > g.bufferX + 1) {
		svg.appendChild(
			createSvgEl("line", {
				class: "ep-tl-buffer",
				x1: g.bufferX,
				y1: g.trackY,
				x2: g.examX,
				y2: g.trackY,
				"stroke-width": 4,
			}),
		);
	}

	// Progress fill up to target
	if (g.progressEndX > g.todayX + 0.5) {
		svg.appendChild(
			createSvgEl("line", {
				class: "ep-tl-progress",
				x1: g.todayX,
				y1: g.trackY,
				x2: g.progressEndX,
				y2: g.trackY,
				stroke: ex.containerColor,
				"stroke-width": 4,
				"stroke-linecap": "round",
			}),
		);
	}

	// Overdue amber segment when ETA > exam
	if (g.isOverdue && g.etaX !== null && g.etaX > g.examX + 1) {
		svg.appendChild(
			createSvgEl("line", {
				class: "ep-tl-overdue",
				x1: g.examX,
				y1: g.trackY,
				x2: g.etaX,
				y2: g.trackY,
				"stroke-width": 4,
				"stroke-linecap": "round",
			}),
		);
	}

	// Today dot marker (●)
	svg.appendChild(
		createSvgEl("circle", {
			class: "ep-tl-today-dot",
			cx: g.todayX,
			cy: g.trackY,
			r: 4,
		}),
	);
	svg.appendChild(
		createSvgEl(
			"text",
			{
				class: "ep-tl-label ep-tl-label-today",
				x: g.todayLabel.x,
				y: g.todayLabel.y,
				"text-anchor": g.todayLabel.anchor,
			},
			todayText,
		),
	);

	// Exam vertical marker (│)
	svg.appendChild(
		createSvgEl("line", {
			class: "ep-tl-exam-mark",
			x1: g.examX,
			y1: g.trackY - 7,
			x2: g.examX,
			y2: g.trackY + 7,
			"stroke-width": 2,
		}),
	);
	svg.appendChild(
		createSvgEl(
			"text",
			{
				class: "ep-tl-label ep-tl-label-exam",
				x: g.examLabel.x,
				y: g.examLabel.y,
				"text-anchor": g.examLabel.anchor,
			},
			examText,
		),
	);

	// ETA diamond marker (◆)
	if (g.etaX !== null && g.etaLabel !== null && etaText) {
		const d = 4.5;
		const pts = `${g.etaX},${g.trackY - d} ${g.etaX + d},${g.trackY} ${g.etaX},${g.trackY + d} ${g.etaX - d},${g.trackY}`;
		svg.appendChild(
			createSvgEl("polygon", {
				class: g.isOverdue ? "ep-tl-eta-diamond ep-tl-eta-overdue" : "ep-tl-eta-diamond",
				points: pts,
			}),
		);
		svg.appendChild(
			createSvgEl(
				"text",
				{
					class: g.isOverdue ? "ep-tl-label ep-tl-label-eta ep-tl-label-overdue" : "ep-tl-label ep-tl-label-eta",
					x: g.etaLabel.x,
					y: g.etaLabel.y,
					"text-anchor": g.etaLabel.anchor,
				},
				etaText,
			),
		);
	}

	return svg;
}

function renderStrategyPreviewCard(
	ctx: PluginFrontendContext,
	prev: StrategyPlanPreview,
	applyingStrategy: boolean,
	refYear: number | undefined,
	signal: AbortSignal,
	callbacks: RoadmapViewCallbacks,
	mdHandles: DisposableWidgetHandle[],
): HTMLElement {
	const card = createEl("section", {
		className: "ep-strategy-preview",
		attrs: { "aria-label": "AI Stratéga előnézet" },
	});

	// 1. Quiet header: sparkle + AI Stratéga · Előnézet + short model label
	const header = createEl("div", { className: "ep-sp-header" });
	const headerLeft = createEl("div", { className: "ep-sp-header-left" });
	headerLeft.append(
		createSparkleSvg(14),
		createEl("span", { className: "ep-sp-title", text: "AI Stratéga" }),
		createEl("span", { className: "ep-sp-subtitle ep-muted", text: "· Előnézet" }),
	);
	header.appendChild(headerLeft);
	const modelShort = formatModelDisplayLabel(prev.modelUsed);
	if (modelShort) {
		header.appendChild(
			createEl("span", {
				className: "ep-sp-model ep-muted ep-small",
				text: modelShort,
				title: prev.modelUsed,
			}),
		);
	}
	card.appendChild(header);

	// 2. Verdict (headline + todayAction)
	const verdict = deriveStrategyVerdict(prev);
	const verdictBox = createEl("div", { className: "ep-sp-verdict" });
	const headlineEl = createEl("h3", { className: "ep-sp-headline ep-rich-text" });
	mountRichText(headlineEl, verdict.headline, ctx.ui.mountMarkdown, mdHandles, signal);
	verdictBox.appendChild(headlineEl);
	if (verdict.todayAction) {
		const todayActionEl = createEl("div", { className: "ep-sp-today-action ep-muted ep-rich-text" });
		mountRichText(todayActionEl, verdict.todayAction, ctx.ui.mountMarkdown, mdHandles, signal);
		verdictBox.appendChild(todayActionEl);
	}
	card.appendChild(verdictBox);

	const weightSummary = collectStrategyWeightChanges(prev.weightProposals);

	// 3. Per-course ETA impact strip (slipping first; >2 overflow in collapsed <details>)
	if (prev.etaDiffs.length > 0) {
		const sortedDiffs = [...prev.etaDiffs].sort((a, b) => {
			const aSlip = a.afterMarginDays !== null && a.afterMarginDays < 0 ? 0 : 1;
			const bSlip = b.afterMarginDays !== null && b.afterMarginDays < 0 ? 0 : 1;
			return aSlip - bSlip || a.examDate.localeCompare(b.examDate);
		});

		const renderImpactItem = (row: ExamEtaDiffRow): HTMLLIElement => {
			const li = createEl("li", { className: "ep-sp-impact-item" });
			const rowTop = createEl("div", { className: "ep-sp-impact-top" });
			const nameWrap = createEl("span", { className: "ep-sp-impact-name" });
			const dot = createEl("span", { className: "ep-sp-dot" });
			dot.style.backgroundColor = row.containerColor;
			nameWrap.append(dot, createEl("span", { text: row.containerName }));

			const slipPart =
				row.afterMarginDays !== null && row.afterMarginDays < 0
					? ` · ${Math.abs(row.afterMarginDays)} nap csúszás`
					: "";
			const examMeta = createEl("span", {
				className: `ep-sp-impact-exam ep-small${slipPart ? " ep-sp-tone-up" : " ep-muted"}`,
				text: `Vizsga: ${formatShortHuDate(row.examDate, refYear)}${slipPart}`,
			});
			rowTop.append(nameWrap, examMeta);

			const rowBottom = createEl("div", { className: "ep-sp-impact-bottom ep-small" });
			const beforeShort = formatShortHuDate(row.beforeEtaDate, refYear);
			const afterShort = formatShortHuDate(row.afterEtaDate, refYear);
			const courseDelta =
				weightSummary.weightDeltaByContainer.get(row.containerId) ??
				weightSummary.weightDeltaByContainer.get(row.containerName) ??
				0;
			if (row.beforeEtaDate && row.afterEtaDate) {
				rowBottom.appendChild(
					createEl("span", {
						className: "ep-muted ep-tabular",
						text: `Becsült befejezés  ${beforeShort} → ${afterShort}`,
					}),
				);
				const delta = formatEtaImpactDelta(row, courseDelta);
				rowBottom.appendChild(
					createEl("span", {
						className: `ep-sp-delta ep-sp-tone-${delta.tone}`,
						text: delta.text,
					}),
				);
			} else {
				rowBottom.appendChild(
					createEl("span", {
						className: "ep-muted ep-tabular",
						text: `Becsült befejezés: ${afterShort}`,
					}),
				);
			}
			li.append(rowTop, rowBottom);
			return li;
		};

		const impactList = createEl("ul", { className: "ep-sp-impact" });
		for (const row of sortedDiffs.slice(0, 2)) {
			impactList.appendChild(renderImpactItem(row));
		}
		card.appendChild(impactList);

		if (sortedDiffs.length > 2) {
			const extraRows = sortedDiffs.slice(2);
			const extraSlipping = extraRows.filter((r) => r.afterMarginDays !== null && r.afterMarginDays < 0).length;
			const moreDetails = createEl("details", { className: "ep-sp-more-courses" });
			moreDetails.appendChild(
				createEl("summary", {
					className: "ep-small ep-muted",
					text: `További ${extraRows.length} kurzus${extraSlipping > 0 ? ` (${extraSlipping} csúszásban)` : ""}`,
				}),
			);
			const moreList = createEl("ul", { className: "ep-sp-impact" });
			for (const row of extraRows) {
				moreList.appendChild(renderImpactItem(row));
			}
			moreDetails.appendChild(moreList);
			card.appendChild(moreDetails);
		}
	}

	// 4. Action bar strictly ABOVE weight-changes disclosure!
	const explId = `ep-sp-expl-${prev.baseRevision}`;
	const explanationSection = createEl("section", {
		className: "ep-sp-explanation",
		attrs: { id: explId },
	});
	explanationSection.hidden = true;
	const summaryEl = createEl("div", { className: "ep-sp-expl-text ep-small ep-rich-text" });
	mountRichText(summaryEl, prev.summaryHu, ctx.ui.mountMarkdown, mdHandles, signal);
	explanationSection.append(
		createEl("div", { className: "ep-sp-expl-label", text: "Helyzetkép" }),
		summaryEl,
	);
	if (prev.triageAdvice) {
		const triageEl = createEl("div", { className: "ep-sp-expl-text ep-small ep-rich-text" });
		mountRichText(triageEl, prev.triageAdvice, ctx.ui.mountMarkdown, mdHandles, signal);
		explanationSection.append(
			createEl("div", { className: "ep-sp-expl-label", text: "Javasolt stratégia" }),
			triageEl,
		);
	}

	const actionsBar = createEl("div", { className: "ep-sp-actions" });
	const whyBtn = createEl("button", {
		className: "ep-sp-why-btn ep-small",
		text: "Miért ez a terv?",
		attrs: {
			type: "button",
			"aria-expanded": "false",
			"aria-controls": explId,
		},
	});
	whyBtn.addEventListener(
		"click",
		() => {
			const nextOpen = explanationSection.hidden;
			explanationSection.hidden = !nextOpen;
			whyBtn.setAttribute("aria-expanded", String(nextOpen));
		},
		{ signal },
	);
	actionsBar.appendChild(whyBtn);

	const rightBtns = createEl("div", { className: "ep-action-group" });
	const rejectSlot = createEl("span");
	const acceptSlot = createEl("span");
	rightBtns.append(rejectSlot, acceptSlot);
	ctx.ui.mountButton(
		rejectSlot,
		{
			label: "Elvetés",
			variant: "ghost",
			size: "sm",
			disabled: applyingStrategy,
			onClick: callbacks.onDismissPreview,
		},
		{ signal },
	);
	ctx.ui.mountButton(
		acceptSlot,
		{
			label: applyingStrategy ? "Alkalmazás…" : "Elfogadás",
			variant: "default",
			size: "sm",
			disabled: applyingStrategy,
			onClick: () => {
				if (applyingStrategy) return;
				callbacks.onApplyStrategy(prev);
			},
		},
		{ signal },
	);
	actionsBar.appendChild(rightBtns);
	card.append(actionsBar, explanationSection);

	// 5. Single-line collapsed <details class="ep-sp-changes"> (omitted if 0 actual weight changes)
	if (weightSummary.total > 0) {
		const changesDetails = createEl("details", { className: "ep-sp-changes" });
		const summaryEl = createEl("summary", { className: "ep-sp-changes-summary ep-small" });
		summaryEl.appendChild(
			createEl("span", {
				className: "ep-sp-changes-count",
				text: `${weightSummary.total} tétel súlya változik`,
			}),
		);
		const summaryBadges = createEl("span", { className: "ep-sp-changes-badges ep-tabular" });
		if (weightSummary.heavier > 0) {
			summaryBadges.appendChild(
				createEl("span", {
					className: "ep-sp-tone-up",
					text: `↑ ${weightSummary.heavier} nehezebb`,
				}),
			);
		}
		if (weightSummary.lighter > 0) {
			summaryBadges.appendChild(
				createEl("span", {
					className: "ep-sp-tone-down",
					text: `↓ ${weightSummary.lighter} könnyebb`,
				}),
			);
		}
		summaryEl.appendChild(summaryBadges);
		changesDetails.appendChild(summaryEl);

		const groupsBody = createEl("div", { className: "ep-sp-changes-body" });
		for (const group of weightSummary.groups) {
			const groupEl = createEl("div", { className: "ep-sp-change-group" });
			const groupHead = createEl("div", { className: "ep-sp-group-head ep-small" });
			if (group.containerColor) {
				const dot = createEl("span", { className: "ep-sp-dot" });
				dot.style.backgroundColor = group.containerColor;
				groupHead.appendChild(dot);
			}
			groupHead.appendChild(createEl("strong", { text: group.containerName }));
			groupEl.appendChild(groupHead);

			const listEl = createEl("ul", { className: "ep-sp-change-list" });
			for (const wp of group.items) {
				const rowLi = createEl("li", { className: "ep-sp-change-row ep-small" });
				const rowMain = createEl("div", { className: "ep-sp-change-main" });
				rowMain.appendChild(createEl("span", { className: "ep-sp-change-title", text: wp.title }));

				const isHeavier = wp.proposedWeight > wp.currentWeight;
				const weightWrap = createEl("span", { className: "ep-sp-weight-shift ep-tabular" });
				weightWrap.append(
					createEl("span", { className: "ep-muted", text: `${formatWeightHu(wp.currentWeight)} →` }),
					createEl("span", {
						className: `ep-sp-weight-pill ${isHeavier ? "ep-sp-tone-up" : "ep-sp-tone-down"}`,
						text: `${isHeavier ? "↑" : "↓"} ${formatWeightHu(wp.proposedWeight)}`,
					}),
				);
				rowMain.appendChild(weightWrap);
				rowLi.appendChild(rowMain);

				if (wp.reason) {
					if (wp.reason.length <= 72) {
						rowLi.appendChild(createEl("div", { className: "ep-sp-reason ep-muted", text: wp.reason }));
					} else {
						const reasonBtn = createEl("button", {
							className: "ep-sp-reason ep-sp-reason-trunc ep-muted",
							text: wp.reason,
							attrs: { type: "button", "aria-expanded": "false" },
						});
						reasonBtn.addEventListener(
							"click",
							() => {
								const expanded = reasonBtn.getAttribute("aria-expanded") === "true";
								reasonBtn.setAttribute("aria-expanded", String(!expanded));
								reasonBtn.classList.toggle("ep-sp-reason-trunc", expanded);
							},
							{ signal },
						);
						rowLi.appendChild(reasonBtn);
					}
				}
				listEl.appendChild(rowLi);
			}
			groupEl.appendChild(listEl);
			groupsBody.appendChild(groupEl);
		}
		changesDetails.appendChild(groupsBody);
		card.appendChild(changesDetails);
	}

	return card;
}

// ---------------------------------------------------------------------------
// Main Roadmap View Renderer
// ---------------------------------------------------------------------------

export function renderRoadmapView(
	ctx: PluginFrontendContext,
	snap: PlannerSnapshot,
	viewState: RoadmapViewState,
	signal: AbortSignal,
	callbacks: RoadmapViewCallbacks,
): HTMLElement {
	const section = createEl("section", { className: "ep-section ep-roadmap-view" });
	const mdHandles: DisposableWidgetHandle[] = [];
	signal.addEventListener("abort", () => disposeWidgetHandles(mdHandles), { once: true });
	const baseRoadmap = snap.adaptiveRoadmap;
	const refYear = Number.parseInt((baseRoadmap.todayIso || snap.todayIso || "").slice(0, 4), 10) || undefined;

	const visibleExams = baseRoadmap.exams.filter((e) => e.status !== "expired");
	if (visibleExams.length === 0) {
		const empty = createEl("div", { className: "ep-empty-state" });
		empty.appendChild(createEl("h3", { text: "Még nincs aktív jövőbeli vizsgád az ütemtervhez" }));
		empty.appendChild(
			createEl("p", {
				className: "ep-muted",
				text: "Adj meg vizsgadátumot egy tantárgyhoz vagy Learning Path-hoz — a több-vizsgás GPS automatikusan megmutatja a várható készülési időpontokat.",
			}),
		);
		const btnSlot = createEl("div");
		ctx.ui.mountButton(
			btnSlot,
			{
				label: "Új tantárgy felvétele",
				icon: STATIC_PLUS_SVG,
				variant: "default",
				onClick: callbacks.onOpenNewCourse,
			},
			{ signal },
		);
		empty.appendChild(btnSlot);
		section.appendChild(empty);
		return section;
	}

	const sliderDefaultMins = Math.max(
		45,
		Math.min(MAX_DAILY_MOMENTUM_BUDGET_MINUTES, Math.round(baseRoadmap.calibration.effectiveActiveDayMinutes / 5) * 5),
	);
	let currentWhatIfMinutes: number | null = viewState.whatIfMinutes;
	let currentSelectedId: string | null = viewState.selectedContainerId;
	let compareAllExams = false;
	const localLaterExpandedIds = new Set<string>(viewState.laterExpandedIds ?? []);

	const computeActiveRoadmap = (): AdaptiveRoadmapSnapshot => {
		if (currentWhatIfMinutes === null) return baseRoadmap;
		return simulateMultiExamRoadmap({
			todayIso: baseRoadmap.todayIso,
			exams: buildClientWhatIfInputs(baseRoadmap),
			calibration: baseRoadmap.calibration,
			dailyPracticeCap: snap.practiceSettings.dailyPracticeCap,
			totalDueTodayCount: snap.smartDashboard.totalDuePracticeCount,
			overrideActiveDayMinutes: currentWhatIfMinutes,
			appliedOverlay: baseRoadmap.appliedOverlay,
			hydratingTelemetry: baseRoadmap.hydratingTelemetry,
		});
	};

	const initialActiveRoadmap = computeActiveRoadmap();
	const formatWhatIfOutput = (mins: number | null): string => `${mins ?? sliderDefaultMins} perc`;
	const formatPlainCapacity = (rm: AdaptiveRoadmapSnapshot): string => {
		const cap = Number.isFinite(rm.totalDailyCapacityTEU) ? rm.totalDailyCapacityTEU : 0;
		return `≈ ${cap.toFixed(1).replace(".", ",")} tétel/nap`;
	};
	const computePaceRangeLabel = (rm: AdaptiveRoadmapSnapshot): string => {
		const activeCourses = rm.exams.filter((e) => e.status !== "expired" && e.status !== "done");
		const visibleInRm = rm.exams.filter((e) => e.status !== "expired");
		const pool = activeCourses.length > 0 ? activeCourses : visibleInRm;
		const mins = pool
			.map((e) => e.minutesPerTEU)
			.filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
		const calMin =
			Number.isFinite(rm.calibration.minutesPerTEU) && rm.calibration.minutesPerTEU > 0
				? rm.calibration.minutesPerTEU
				: 45;
		const values = mins.length > 0 ? mins : [calMin];
		const minVal = Math.round(Math.min(...values));
		const maxVal = Math.round(Math.max(...values));
		return minVal === maxVal ? `${minVal} perc/tétel` : `${minVal}–${maxVal} perc/tétel`;
	};

	// 1. Frameless Planning Surface (Row 1: persistent What-If slider + plain capacity + ⓘ popover + AI Stratéga)
	const planningSurface = createEl("div", { className: "ep-roadmap-planning" });
	const controlsRow = createEl("div", { className: "ep-roadmap-controls" });
	const staticClosers: Array<() => void> = [];
	const closeStaticPopovers = (): void => {
		for (const fn of staticClosers) fn();
	};

	const whatIfGroup = createEl("div", { className: "ep-whatif-box" });
	whatIfGroup.appendChild(createEl("span", { className: "ep-small ep-muted", text: "Napi idő" }));

	// Persistent <input type="range" class="ep-whatif-slider"> — NEVER replaced on input!
	const slider = createEl("input", {
		className: "ep-whatif-slider",
		attrs: {
			type: "range",
			min: "45",
			max: String(MAX_DAILY_MOMENTUM_BUDGET_MINUTES),
			step: "5",
			"aria-label": "Napi aktív tanulási idő (perc)",
		},
	});
	slider.value = String(currentWhatIfMinutes ?? sliderDefaultMins);

	const whatIfLabel = createEl("output", {
		className: "ep-small ep-whatif-label ep-tabular",
		text: formatWhatIfOutput(currentWhatIfMinutes),
	});

	// Reserved-width reset button (stays mounted -> 0 horizontal shift)
	const resetWhatIfBtn = createEl("button", {
		className: "ep-whatif-reset-btn",
		text: "↺",
		title: "Visszaállítás a mért napi időre",
		attrs: {
			type: "button",
			"aria-label": "Visszaállítás az alap napi időre",
			"data-ep-whatif-reset": "true",
			"data-active": currentWhatIfMinutes !== null ? "true" : "false",
		},
	});
	resetWhatIfBtn.disabled = currentWhatIfMinutes === null;
	resetWhatIfBtn.addEventListener("click", () => applyWhatIfMinutes(null), { signal });

	whatIfGroup.append(slider, whatIfLabel, resetWhatIfBtn);
	controlsRow.appendChild(whatIfGroup);

	// Plain capacity readout + ⓘ popover (ZERO TEU on primary surface!)
	const capAnchor = createEl("div", { className: "ep-popover-anchor ep-roadmap-cap-wrap" });
	const capacityReadout = createEl("span", {
		className: "ep-small ep-muted ep-tabular ep-roadmap-cap-text",
		text: formatPlainCapacity(initialActiveRoadmap),
	});
	const capInfoBtn = createEl("button", {
		className: "ep-icon-info-btn",
		text: "ⓘ",
		title: "Kapacitás és tempó részletei",
		attrs: { type: "button", "aria-label": "Kapacitás és tempó részletei", "aria-haspopup": "dialog" },
	});
	const capPopover = createEl("div", {
		className: "ep-popover ep-capacity-popover",
		attrs: {
			role: "dialog",
			"aria-label": "Kapacitás részletei",
			"data-ep-capacity-popover": "true",
		},
	});
	const renderCapPopoverContent = (rm: AdaptiveRoadmapSnapshot): void => {
		const nodes: HTMLElement[] = [
			createEl("div", { className: "ep-popover-title", text: rm.calibration.calibrationLabel }),
			createEl("div", {
				className: "ep-popover-row ep-small ep-tabular",
				text: `Átlagos tempó: ${computePaceRangeLabel(rm)}`,
			}),
		];
		const nonExpired = rm.exams.filter((e) => e.status !== "expired");
		for (const ex of nonExpired) {
			if (typeof ex.minutesPerTEU === "number" && Number.isFinite(ex.minutesPerTEU) && ex.minutesPerTEU > 0) {
				nodes.push(
					createEl("div", {
						className: "ep-popover-row ep-small ep-muted",
						text: `${ex.containerName}: ~${Math.round(ex.minutesPerTEU)} p/tétel${ex.minutesPerTEUIsEstimated ? " (becsült)" : ""}`,
					}),
				);
			}
		}
		nodes.push(
			createEl("div", {
				className: "ep-popover-meta ep-small ep-muted",
				text: "A nehezebb vagy elakadt tételek nagyobb súllyal (1,5–3× tételnyi munka) számítanak bele a napi kapacitásba.",
			}),
		);
		capPopover.replaceChildren(...nodes);
	};
	renderCapPopoverContent(initialActiveRoadmap);
	staticClosers.push(bindRoadmapPopover(capInfoBtn, capPopover, signal, closeStaticPopovers));
	capAnchor.append(capacityReadout, capInfoBtn, capPopover);
	controlsRow.appendChild(capAnchor);

	const strategyActions = createEl("div", { className: "ep-action-group ep-roadmap-actions" });
	const aiBtnSlot = createEl("span");
	ctx.ui.mountButton(
		aiBtnSlot,
		{
			label: viewState.generatingStrategy ? "Elemzés..." : "AI Stratéga",
			icon: STATIC_SPARKLES_SVG,
			variant: "secondary",
			size: "sm",
			disabled: viewState.generatingStrategy || viewState.applyingStrategy,
			onClick: callbacks.onGenerateStrategy,
		},
		{ signal },
	);
	strategyActions.appendChild(aiBtnSlot);

	const hasAppliedOverlay =
		baseRoadmap.appliedOverlay !== null &&
		(Object.keys(baseRoadmap.appliedOverlay.effortWeights).length > 0 ||
			Boolean(baseRoadmap.appliedOverlay.summaryHu));
	if (hasAppliedOverlay) {
		const resetOverlaySlot = createEl("span");
		ctx.ui.mountButton(
			resetOverlaySlot,
			{
				label: "Visszaállítás alapra",
				variant: "ghost",
				size: "sm",
				onClick: callbacks.onResetOverlay,
			},
			{ signal },
		);
		strategyActions.appendChild(resetOverlaySlot);
	}
	controlsRow.appendChild(strategyActions);
	planningSurface.appendChild(controlsRow);
	section.appendChild(planningSurface);

	// 2. Active applied overlay strip (when applied & preview closed)
	if (hasAppliedOverlay && !viewState.strategyPreview && baseRoadmap.appliedOverlay) {
		const appliedBox = createEl("div", { className: "ep-strategy-applied-bar" });
		const appliedSummaryEl = createEl("div", { className: "ep-small ep-rich-text" });
		mountRichText(
			appliedSummaryEl,
			`Aktív AI súlyozás (${Object.keys(baseRoadmap.appliedOverlay.effortWeights).length} tétel): ${baseRoadmap.appliedOverlay.summaryHu}`,
			ctx.ui.mountMarkdown,
			mdHandles,
			signal,
		);
		appliedBox.appendChild(appliedSummaryEl);
		if (baseRoadmap.appliedOverlay.triageAdvice) {
			const appliedTriageEl = createEl("div", { className: "ep-muted ep-small ep-rich-text" });
			mountRichText(appliedTriageEl, baseRoadmap.appliedOverlay.triageAdvice, ctx.ui.mountMarkdown, mdHandles, signal);
			appliedBox.appendChild(appliedTriageEl);
		}
		section.appendChild(appliedBox);
	}

	// 3. 2-Second AI Stratéga előnézet card
	if (viewState.strategyPreview) {
		section.appendChild(
			renderStrategyPreviewCard(
				ctx,
				viewState.strategyPreview,
				viewState.applyingStrategy,
				refYear,
				signal,
				callbacks,
				mdHandles,
			),
		);
	}

	// 4. Dynamic host (Row 2 Exam Summary + Row 3 SVG Timeline inside .ep-gps-lanes-card + Focus/Buckets)
	const dynamicHost = createEl("div", { className: "ep-roadmap-dynamic" });
	section.appendChild(dynamicHost);

	let dynamicAbort: AbortController | null = null;
	signal.addEventListener(
		"abort",
		() => {
			dynamicAbort?.abort();
			dynamicAbort = null;
		},
		{ once: true },
	);

	function renderDynamicContent(activeRoadmap: AdaptiveRoadmapSnapshot): void {
		if (signal.aborted) return;
		dynamicAbort?.abort();
		dynamicAbort = new AbortController();
		const dynSignal = dynamicAbort.signal;
		const dynClosers: Array<() => void> = [];
		const closeDynPopovers = (): void => {
			closeStaticPopovers();
			for (const fn of dynClosers) fn();
		};

		const activeExams = activeRoadmap.exams.filter((e) => e.status !== "expired");
		const maxDaySpan = Math.max(
			14,
			...activeExams.map((ex) => {
				const etaDays =
					ex.etaDate && parseCalendarDate(ex.etaDate) && parseCalendarDate(activeRoadmap.todayIso)
						? diffCalendarDays(activeRoadmap.todayIso, ex.etaDate)
						: ex.daysUntilExam;
				return Math.max(ex.daysUntilExam, etaDays);
			}),
		);

		const selectedId =
			currentSelectedId && activeExams.some((e) => e.containerId === currentSelectedId)
				? currentSelectedId
				: activeExams[0]!.containerId;
		const selectedExam = activeExams.find((e) => e.containerId === selectedId) ?? activeExams[0]!;

		// Keep .ep-gps-lanes-card as outer dynamic container (preserves BLOCKER 1 test selectors!)
		const lanesCard = createEl("div", { className: "ep-gps-lanes-card ep-roadmap-summary-block" });

		// Row 2: Exam Selector & Status (32px)
		const summaryRow = createEl("div", { className: "ep-exam-summary" });
		const summaryLeft = createEl("div", { className: "ep-exam-summary-left" });

		const dot = createEl("span", { className: "ep-color-dot" });
		dot.style.backgroundColor = selectedExam.containerColor;
		summaryLeft.appendChild(dot);

		if (activeExams.length === 1) {
			summaryLeft.appendChild(createEl("strong", { className: "ep-exam-name", text: selectedExam.containerName }));
		} else {
			const selectorAnchor = createEl("div", { className: "ep-popover-anchor" });
			const selectorBtn = createEl("button", {
				className: "ep-exam-selector-btn",
				text: `${selectedExam.containerName} ˅`,
				attrs: { type: "button", "aria-haspopup": "menu", "aria-expanded": "false" },
			});
			const selectorMenu = createEl("div", {
				className: "ep-popover ep-exam-selector-menu",
				attrs: { role: "menu" },
			});
			for (const ex of activeExams) {
				const statusHint =
					ex.status === "done"
						? "Kész"
						: ex.marginDays !== null && ex.marginDays < 0
							? `${Math.abs(ex.marginDays)} nap csúszás`
							: formatShortHuDate(ex.examDate, refYear);
				const itemBtn = createEl("button", {
					className: `ep-exam-menu-item ep-small${ex.containerId === selectedExam.containerId ? " ep-exam-menu-item-active" : ""}`,
					attrs: { type: "button", role: "menuitem" },
				});
				const iDot = createEl("span", { className: "ep-color-dot" });
				iDot.style.backgroundColor = ex.containerColor;
				itemBtn.append(
					iDot,
					createEl("span", { className: "ep-exam-menu-name", text: ex.containerName }),
					createEl("span", { className: "ep-muted ep-tabular", text: statusHint }),
				);
				itemBtn.addEventListener(
					"click",
					() => {
						currentSelectedId = ex.containerId;
						compareAllExams = false;
						callbacks.onSelectContainer(ex.containerId);
						renderDynamicContent(computeActiveRoadmap());
					},
					{ signal: dynSignal },
				);
				selectorMenu.appendChild(itemBtn);
			}
			const compareMenuBtn = createEl("button", {
				className: "ep-exam-menu-compare ep-small",
				text: compareAllExams ? "Vissza az egyetlen idővonalhoz" : "Összes idővonal megtekintése →",
				attrs: { type: "button", role: "menuitem", "data-ep-compare-toggle": "true" },
			});
			compareMenuBtn.addEventListener(
				"click",
				() => {
					compareAllExams = !compareAllExams;
					renderDynamicContent(computeActiveRoadmap());
				},
				{ signal: dynSignal },
			);
			selectorMenu.appendChild(compareMenuBtn);
			dynClosers.push(bindRoadmapPopover(selectorBtn, selectorMenu, dynSignal, closeDynPopovers));
			selectorAnchor.append(selectorBtn, selectorMenu);
			summaryLeft.appendChild(selectorAnchor);
		}

		if (selectedExam.sourceKind === "learning-path") {
			summaryLeft.appendChild(createEl("span", { className: "ep-source-tag", text: "Learning Path" }));
		}

		const remCount = selectedExam.remainingItems.length;
		const remLabel =
			remCount === 0
				? "Minden tétel kész"
				: `${remCount} tétel hátra`;
		summaryLeft.appendChild(
			createEl("span", {
				className: "ep-muted ep-small ep-tabular",
				text: `${selectedExam.completedPct}% kész · ${remLabel}`,
			}),
		);
		summaryRow.appendChild(summaryLeft);

		const summaryRight = createEl("div", { className: "ep-exam-summary-right" });
		if (selectedExam.marginDays !== null && selectedExam.marginDays < 0) {
			const delay = Math.abs(selectedExam.marginDays);
			const slipAnchor = createEl("div", { className: "ep-popover-anchor" });
			const slipBtn = createEl("button", {
				className: "ep-roadmap-slip-btn ep-small ep-tabular",
				text: `${delay} nap csúszás ↗`,
				attrs: { type: "button", "aria-haspopup": "dialog", "aria-expanded": "false" },
			});
			const slipPop = createEl("div", {
				className: "ep-popover ep-popover-right ep-roadmap-slip-popover",
				attrs: { role: "dialog", "aria-label": "Csúszás részletei" },
			});
			const curDailyMins = currentWhatIfMinutes ?? Math.round(activeRoadmap.calibration.effectiveActiveDayMinutes);
			const neededDailyMins = curDailyMins + Math.max(0, selectedExam.extraMinutesPerDayNeeded);
			const targetGoalIso =
				selectedExam.bufferDays > 0 && parseCalendarDate(selectedExam.examDate)
					? addCalendarDays(selectedExam.examDate, -selectedExam.bufferDays)
					: selectedExam.examDate;
			slipPop.append(
				createEl("div", { className: "ep-popover-title", text: `${selectedExam.containerName} · ${delay} nap csúszás` }),
				createEl("div", {
					className: "ep-popover-row ep-small",
					text: `Vizsga: ${formatShortHuDate(selectedExam.examDate, refYear)} · Puffer: ${selectedExam.bufferDays} nap (cél: ${formatShortHuDate(targetGoalIso, refYear)})`,
				}),
				createEl("div", {
					className: "ep-popover-row ep-small",
					text: `Jelenlegi napi idő: ${curDailyMins} perc · Becsült szükséges idő: ${neededDailyMins} perc/nap`,
				}),
			);
			if (selectedExam.extraMinutesPerDayNeeded > 0) {
				slipPop.appendChild(
					createEl("div", {
						className: "ep-popover-row ep-small ep-muted",
						text: `Szükséges többlet: +${selectedExam.extraMinutesPerDayNeeded} perc/nap`,
					}),
				);
			}
			const stratBtn = createEl("button", {
				className: "ep-popover-link-btn ep-small",
				text: "Stratégia módosítása →",
				attrs: { type: "button" },
			});
			stratBtn.addEventListener(
				"click",
				() => {
					closeDynPopovers();
					callbacks.onGenerateStrategy();
				},
				{ signal: dynSignal },
			);
			slipPop.appendChild(createEl("div", { className: "ep-popover-actions" }, stratBtn));
			dynClosers.push(bindRoadmapPopover(slipBtn, slipPop, dynSignal, closeDynPopovers));
			slipAnchor.append(slipBtn, slipPop);
			summaryRight.appendChild(slipAnchor);
		} else if (selectedExam.marginDays !== null && selectedExam.marginDays >= 2) {
			summaryRight.appendChild(
				createEl("span", {
					className: "ep-small ep-muted ep-tabular",
					text: `+${selectedExam.marginDays} nap puffer · ${formatDaysUntilExam(selectedExam.daysUntilExam)}`,
				}),
			);
		} else if (selectedExam.status === "done") {
			summaryRight.appendChild(createEl("span", { className: "ep-small ep-muted", text: "Kész" }));
		} else {
			summaryRight.appendChild(
				createEl("span", {
					className: "ep-small ep-muted",
					text: formatDaysUntilExam(selectedExam.daysUntilExam),
				}),
			);
		}
		summaryRow.appendChild(summaryRight);
		lanesCard.appendChild(summaryRow);

		// Row 3: Self-explanatory SVG Timeline (or stacked multi-exam comparison)
		if (compareAllExams && activeExams.length > 1) {
			const compareWrap = createEl("div", { className: "ep-timeline-compare" });
			for (const ex of activeExams) {
				const rowBtn = createEl("button", {
					className: `ep-timeline-compare-row${ex.containerId === selectedExam.containerId ? " ep-timeline-compare-selected" : ""}`,
					attrs: { type: "button", "aria-pressed": String(ex.containerId === selectedExam.containerId) },
				});
				const rowLabel = createEl("div", { className: "ep-timeline-compare-head ep-small" });
				const rDot = createEl("span", { className: "ep-color-dot" });
				rDot.style.backgroundColor = ex.containerColor;
				rowLabel.append(
					rDot,
					createEl("strong", { text: ex.containerName }),
					createEl("span", {
						className: "ep-muted ep-tabular",
						text: `${ex.completedPct}% · ${ex.remainingItems.length} tétel`,
					}),
				);
				rowBtn.append(rowLabel, buildExamTimelineSvg(ex, activeRoadmap.todayIso || snap.todayIso, maxDaySpan, refYear));
				rowBtn.addEventListener(
					"click",
					() => {
						currentSelectedId = ex.containerId;
						callbacks.onSelectContainer(ex.containerId);
						renderDynamicContent(computeActiveRoadmap());
					},
					{ signal: dynSignal },
				);
				compareWrap.appendChild(rowBtn);
			}
			lanesCard.appendChild(compareWrap);
		} else {
			const timelineWrap = createEl("div", { className: "ep-timeline" });
			timelineWrap.appendChild(
				buildExamTimelineSvg(selectedExam, activeRoadmap.todayIso || snap.todayIso, maxDaySpan, refYear),
			);
			lanesCard.appendChild(timelineWrap);
		}

		// Focus & Remaining Items Card
		const detailCard = createEl("div", { className: "ep-roadmap-detail-card" });

		// Bottlenecks (Practice-only — NEVER renders Sprint toggle!)
		if (selectedExam.bottlenecks.length > 0) {
			const bnBox = createEl("div", { className: "ep-roadmap-subblock" });
			bnBox.appendChild(
				createEl("div", {
					className: "ep-small ep-bottleneck-heading",
					text: `Elakadási gócok (${selectedExam.bottlenecks.length})`,
				}),
			);
			const bnList = createEl("div", { className: "ep-compact-list" });
			for (const item of selectedExam.bottlenecks.slice(0, 6)) {
				const row = createEl("div", { className: "ep-compact-row ep-bottleneck-row" });
				const info = createEl("div", { className: "ep-compact-row-info" });
				info.append(
					createEl("span", { className: "ep-small", text: item.title }),
					createEl("span", {
						className: "ep-reason-pill",
						text: `elakadás: ${Math.round(item.stuckness * 100)}%${item.openRetestCount > 0 ? ` · ${item.openRetestCount} retest` : ""}`,
					}),
				);
				const btnSlot = createEl("span");
				const isLaunching = callbacks.launchingKeys.has(item.targetKey);
				ctx.ui.mountButton(
					btnSlot,
					{
						label: isLaunching ? "Indítás..." : "Gyakorlás",
						icon: STATIC_TARGET_SVG,
						variant: "default",
						size: "xs",
						disabled: isLaunching,
						onClick: () => callbacks.onLaunchSmart(item.target, "practice", item.targetKey),
					},
					{ signal: dynSignal },
				);
				row.append(info, btnSlot);
				bnList.appendChild(row);
			}
			bnBox.appendChild(bnList);
			detailCard.appendChild(bnBox);
		}

		const remBox = createEl("div", { className: "ep-roadmap-subblock" });
		if (selectedExam.remainingItems.length === 0) {
			remBox.appendChild(createEl("div", { className: "ep-small ep-muted", text: "Minden téma biztos állapotban van." }));
		} else {
			const buckets = partitionRoadmapItemsByDay(selectedExam, activeRoadmap.todayIso || snap.todayIso);

			const renderRoadmapTopicRow = (item: RoadmapTopicItem, isPrimaryNext: boolean): HTMLElement => {
				const row = createEl("div", {
					className: isPrimaryNext ? "ep-compact-row ep-compact-row-next" : "ep-compact-row",
				});
				row.style.borderLeftColor = selectedExam.containerColor;
				const info = createEl("div", { className: "ep-compact-row-info" });
				const hasQuietYield =
					item.examYieldBoost > 1.01 && item.examYieldBoost < EXAM_YIELD_BADGE_THRESHOLD;
				info.appendChild(
					createEl("span", {
						className: "ep-small",
						text: item.title,
						title: hasQuietYield
							? `${item.title} · vizsgasúly ×${item.examYieldBoost.toFixed(2)}`
							: item.title,
					}),
				);
				if (item.effortWeight !== 1) {
					info.appendChild(createEl("span", { className: "ep-reason-pill", text: `${item.effortWeight}× súly` }));
				}
				if (item.examYieldBoost >= EXAM_YIELD_BADGE_THRESHOLD) {
					info.appendChild(
						createEl("span", {
							className: "ep-reason-pill",
							text: `vizsgasúly ×${item.examYieldBoost.toFixed(2)}`,
						}),
					);
				}
				const btnSlot = createEl("span");
				const isLaunching = callbacks.launchingKeys.has(item.targetKey);
				const kind = item.lifecycle === "unstarted" ? "teach" : "practice";
				ctx.ui.mountButton(
					btnSlot,
					{
						label: isLaunching ? "Indítás..." : kind === "teach" ? "Tanulás" : "Gyakorlás",
						icon: kind === "teach" ? STATIC_PLAY_SVG : STATIC_TARGET_SVG,
						variant: isPrimaryNext ? "default" : "secondary",
						size: "xs",
						disabled: isLaunching,
						onClick: () => callbacks.onLaunchSmart(item.target, kind, item.targetKey),
					},
					{ signal: dynSignal },
				);
				row.append(info, btnSlot);
				return row;
			};

			// 1. Ma (N tétel) + conditional Teach-only [ϟ Sprint] toggle
			const todayBucket = createEl("div", {
				className: "ep-roadmap-bucket ep-roadmap-bucket-today",
				attrs: { "data-ep-roadmap-bucket": "today" },
			});
			const todayHead = createEl("div", { className: "ep-roadmap-bucket-heading ep-roadmap-bucket-head-row" });
			todayHead.appendChild(createEl("span", { text: `Ma (${buckets.today.length} tétel)` }));

			const manualCourse =
				selectedExam.sourceKind === "manual"
					? snap.state?.courses?.find((c) => c.id === selectedExam.containerId) ?? null
					: null;
			const todayHasTeachItem = buckets.today.some((i) => i.lifecycle === "unstarted");
			if (manualCourse && todayHasTeachItem && callbacks.onToggleCourseSprint) {
				todayHead.appendChild(
					createSprintToggleButton({
						courseId: manualCourse.id,
						courseName: manualCourse.name,
						isSprint: manualCourse.learningPace === "sprint",
						signal: dynSignal,
						onToggle: callbacks.onToggleCourseSprint,
					}),
				);
			}
			todayBucket.appendChild(todayHead);

			if (buckets.today.length === 0) {
				todayBucket.appendChild(
					createEl("div", {
						className: "ep-roadmap-bucket-empty ep-small ep-muted",
						text: "Ma más vizsgára jut a kapacitás · Holnap folytatódik",
					}),
				);
			} else {
				const todayList = createEl("div", { className: "ep-compact-list" });
				buckets.today.forEach((item, idx) => {
					todayList.appendChild(renderRoadmapTopicRow(item, idx === 0));
				});
				todayBucket.appendChild(todayList);
			}
			remBox.appendChild(todayBucket);

			// 2. Holnap (M tétel)
			if (buckets.tomorrow.length > 0) {
				const tomorrowBucket = createEl("div", {
					className: "ep-roadmap-bucket",
					attrs: { "data-ep-roadmap-bucket": "tomorrow" },
				});
				tomorrowBucket.appendChild(
					createEl("div", {
						className: "ep-roadmap-bucket-heading ep-muted",
						text: `Holnap (${buckets.tomorrow.length} tétel)`,
					}),
				);
				const tomorrowList = createEl("div", { className: "ep-compact-list" });
				for (const item of buckets.tomorrow) {
					tomorrowList.appendChild(renderRoadmapTopicRow(item, false));
				}
				tomorrowBucket.appendChild(tomorrowList);
				remBox.appendChild(tomorrowBucket);
			}

			// 3. További napok (K tétel) — 0 csonkolás, állapot-megőrző <details>
			if (buckets.later.length > 0) {
				const laterDetails = createEl("details", {
					className: "ep-roadmap-later-details",
					attrs: {
						"data-ep-roadmap-later": "true",
						"data-ep-roadmap-bucket": "later",
					},
				});
				laterDetails.open = localLaterExpandedIds.has(selectedExam.containerId);
				laterDetails.addEventListener(
					"toggle",
					() => {
						if (laterDetails.open) {
							localLaterExpandedIds.add(selectedExam.containerId);
						} else {
							localLaterExpandedIds.delete(selectedExam.containerId);
						}
						callbacks.onToggleLaterExpanded?.(selectedExam.containerId, laterDetails.open);
					},
					{ signal: dynSignal },
				);
				laterDetails.appendChild(
					createEl("summary", {
						className: "ep-roadmap-later-summary ep-small ep-muted",
						text: `További napok (${buckets.later.length} tétel)`,
					}),
				);
				const laterList = createEl("div", { className: "ep-compact-list ep-roadmap-later-list" });
				for (const item of buckets.later) {
					laterList.appendChild(renderRoadmapTopicRow(item, false));
				}
				laterDetails.appendChild(laterList);
				remBox.appendChild(laterDetails);
			}
		}
		detailCard.appendChild(remBox);

		dynamicHost.replaceChildren(lanesCard, detailCard);
	}

	function applyWhatIfMinutes(nextMinutes: number | null): void {
		currentWhatIfMinutes = nextMinutes;
		slider.value = String(nextMinutes ?? sliderDefaultMins);
		whatIfLabel.textContent = formatWhatIfOutput(nextMinutes);
		resetWhatIfBtn.setAttribute("data-active", nextMinutes !== null ? "true" : "false");
		resetWhatIfBtn.disabled = nextMinutes === null;
		const nextRoadmap = computeActiveRoadmap();
		capacityReadout.textContent = formatPlainCapacity(nextRoadmap);
		renderCapPopoverContent(nextRoadmap);
		callbacks.onChangeWhatIfMinutes(nextMinutes);
		renderDynamicContent(nextRoadmap);
	}

	slider.addEventListener(
		"input",
		() => {
			const val = Number.parseInt(slider.value, 10);
			if (Number.isFinite(val)) {
				applyWhatIfMinutes(val === sliderDefaultMins ? null : val);
			}
		},
		{ signal },
	);

	renderDynamicContent(initialActiveRoadmap);

	return section;
}
