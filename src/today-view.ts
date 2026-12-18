import type { PluginFrontendContext } from "learnharness-plugin-api";
import { addCalendarDays } from "./fsrs-practice.ts";
import { diffCalendarDays, parseCalendarDate } from "./planner.ts";
import type {
	Course,
	NewMaterialRow,
	PlannerSnapshot,
	PracticeBadge,
	PracticeReasonTag,
	PracticeTarget,
	RoadmapExamProjection,
	SmartPracticeRow,
	TopicCardHealth,
} from "./types.ts";
import {
	STATIC_PLAY_SVG,
	STATIC_PLUS_SVG,
	STATIC_SPARKLES_SVG,
	STATIC_TARGET_SVG,
	createBookmarkSvgElement,
	createEl,
	createSprintToggleButton,
	formatDaysUntilExam,
	formatShortHuDate,
} from "./ui-helpers.ts";

export const PRACTICE_BADGE_META: Record<PracticeBadge, { label: string; color: string }> = {
	due_today: { label: "Ma esedékes", color: "var(--lh-warning, #f59e0b)" },
	tomorrow: { label: "Holnap", color: "var(--muted-foreground)" },
	ok: { label: "Rendben", color: "var(--lh-success, #22c55e)" },
};

export const PRACTICE_REASON_LABELS: Record<PracticeReasonTag, string> = {
	before_exam: "vizsga előtt",
	first_practice: "1. gyakorlás",
	recent_mistake: "friss hiba",
	due: "esedékes",
};

export interface TodayViewCallbacks {
	launchingKeys: ReadonlySet<string>;
	onLaunchSmart: (target: PracticeTarget, sessionKind: "practice" | "teach", targetKey: string) => void;
	onLaunchColdCheck?: (topicId: string, targetKey: string) => void;
	onOpenNewCourse: () => void;
	onOpenCoursesTab: () => void;
	onOpenCourseMock?: (courseId: string) => void;
	onOpenRoadmap?: () => void;
	onOpenRoadmapStrategy?: () => void;
	onDismissStrategyTrigger?: (triggerKey: string) => void;
	onOpenTopicClips?: (courseId: string, topicId: string) => void;
	onToggleCourseSprint?: (courseId: string, nextPace: "sprint" | "normal") => void;
	generatingStrategy?: boolean;
	applyingStrategy?: boolean;
	overflowExpanded?: boolean;
	onToggleOverflow?: () => void;
	coldCheckOverflowExpanded?: boolean;
	onToggleColdCheckOverflow?: () => void;
}

export function formatWobblingTooltip(cardHealth: TopicCardHealth): string {
	const lapses = cardHealth.totalLapses ?? cardHealth.lapsedCount;
	const again = cardHealth.recentAgainCount ?? 0;
	const hard = cardHealth.recentHardCount ?? 0;
	return `Kártyán billeg — ${lapses} elakadás (lapse), utóbbi 14 nap: ${again} Újra · ${hard} Nehéz`;
}

export interface CleanedPracticeTitle {
	displayTitle: string;
	metaHint: string | null;
}

const LEADING_BRACKET_RE = /^\s*\[([^\]]*)\]\s*/;
const TRAILING_PAREN_RE = /\s*\(([^()]*)\)\s*$/;
const PERCENT_TOKEN_RE = /\d+(?:[.,]\d+)?%/;
const TRAILING_META_MARKER_RE = /\||%|kiz[aá]rva|\bfix\s+\d/i;

/**
 * Purely visual title cleaner for Today Practice / New Material lists.
 * Never mutates stored topic.title!
 * Strips up to 2 leading `[...]` prefixes and trailing `(...)` ONLY when the parenthetical
 * contains real metadata markers (`|`, `%`, `kizárva`, `fix \d` — preserving legitimate parenthetical subtitles).
 */
export function formatCleanPracticeTitle(rawTitle: string): CleanedPracticeTitle {
	const trimmed = typeof rawTitle === "string" ? rawTitle.trim() : "";
	if (!trimmed) {
		return { displayTitle: "Névtelen tétel", metaHint: null };
	}

	let work = trimmed;
	let shortBracketTag: string | null = null;
	for (let i = 0; i < 2; i += 1) {
		const m = LEADING_BRACKET_RE.exec(work);
		if (!m) break;
		const inner = (m[1] ?? "").trim();
		if (!shortBracketTag && inner.length > 0 && inner.length <= 16) {
			shortBracketTag = inner;
		}
		work = work.slice(m[0].length);
	}

	let trailingPct: string | null = null;
	for (let i = 0; i < 2; i += 1) {
		const m = TRAILING_PAREN_RE.exec(work);
		if (!m) break;
		const inner = (m[1] ?? "").trim();
		if (!TRAILING_META_MARKER_RE.test(inner)) break;
		if (!trailingPct) {
			const pct = PERCENT_TOKEN_RE.exec(inner);
			if (pct) trailingPct = pct[0];
		}
		work = work.slice(0, m.index).trimEnd();
	}

	const cleaned = work.trim();
	if (!cleaned) {
		return { displayTitle: trimmed, metaHint: null };
	}
	return {
		displayTitle: cleaned,
		metaHint: trailingPct ?? shortBracketTag ?? null,
	};
}

export type PracticeUrgencyTone = "danger" | "warning" | "info" | "muted";

export interface PracticeRowUrgency {
	pillLabel: string;
	pillTone: PracticeUrgencyTone;
	metaParts: string[];
}

function safeDiffDays(fromIso: string | null | undefined, toIso: string | null | undefined): number | null {
	if (!fromIso || !toIso) return null;
	if (!parseCalendarDate(fromIso) || !parseCalendarDate(toIso)) return null;
	return diffCalendarDays(fromIso, toIso);
}

export function describePracticeRowUrgency(row: SmartPracticeRow, todayIso: string): PracticeRowUrgency {
	const { metaHint } = formatCleanPracticeTitle(row.title);
	const overdueDays = safeDiffDays(row.projection.dueDay, todayIso);
	const m = row.activeMistakeCount;
	const r = row.openRetestCount;
	const hasMistakeOrRetest = m > 0 || r > 0;
	const hasUpcomingExam = row.daysUntilExam !== null && row.daysUntilExam >= 0;

	let pillLabel: string;
	let pillTone: PracticeUrgencyTone;
	let pillShowsMistake = false;
	let examInPill = false;

	if (row.badge === "tomorrow") {
		pillLabel = "Holnap";
		pillTone = "muted";
	} else if (row.badge === "ok") {
		pillLabel = "Rendben";
		pillTone = "muted";
	} else if (hasMistakeOrRetest) {
		pillShowsMistake = true;
		if (m > 0 && r > 0) {
			pillLabel = `${m} hiba · újrateszt`;
		} else if (m > 0) {
			pillLabel = `${m} nyitott hiba`;
		} else {
			pillLabel = `${r} újrateszt`;
		}
		pillTone = row.projection.hasSevereMistake || r > 0 ? "danger" : "warning";
	} else if (overdueDays !== null && overdueDays >= 1) {
		pillLabel = `${overdueDays} napja csúszik`;
		pillTone = overdueDays >= 3 ? "danger" : "warning";
	} else if (hasUpcomingExam && (row.reasonTag === "before_exam" || row.daysUntilExam! <= 3)) {
		examInPill = true;
		const d = row.daysUntilExam!;
		if (d === 0) {
			pillLabel = "Ma a vizsga";
			pillTone = "danger";
		} else if (d === 1) {
			pillLabel = "Vizsga holnap";
			pillTone = "danger";
		} else {
			pillLabel = `Vizsga: ${d} nap`;
			pillTone = "warning";
		}
	} else if (row.reasonTag === "first_practice") {
		pillLabel = "1. gyakorlás";
		pillTone = "info";
	} else {
		pillLabel = "Ma esedékes";
		pillTone = "warning";
	}

	const metaParts: string[] = [];
	const containerLabel = row.containerName.trim();
	if (containerLabel) {
		metaParts.push(row.sourceKind === "learning-path" ? `${containerLabel} · LP` : containerLabel);
	} else if (row.sourceKind === "learning-path") {
		metaParts.push("LP");
	}
	if (metaHint) {
		metaParts.push(metaHint);
	}
	if (pillShowsMistake && overdueDays !== null && overdueDays >= 1) {
		metaParts.push(`${overdueDays} napja csúszik`);
	}

	const sincePractice = safeDiffDays(row.projection.lastPracticeDay, todayIso);
	const sinceTeach = safeDiffDays(row.projection.lastTeachDay, todayIso);
	if (sincePractice !== null && sincePractice >= 0) {
		if (sincePractice === 0) metaParts.push("ma gyakorolva");
		else if (sincePractice === 1) metaParts.push("utoljára tegnap");
		else metaParts.push(`utoljára ${sincePractice} napja`);
	} else if (sinceTeach !== null && sinceTeach >= 0) {
		if (sinceTeach === 0) metaParts.push("ma tanulva");
		else if (sinceTeach === 1) metaParts.push("1 napja vár");
		else metaParts.push(`${sinceTeach} napja vár`);
	}

	if (hasUpcomingExam && !examInPill) {
		metaParts.push(formatDaysUntilExam(row.daysUntilExam!));
	}

	return {
		pillLabel,
		pillTone,
		metaParts: metaParts.filter((p) => p.length > 0),
	};
}

function createTopicClipCountButton(
	target: PracticeTarget,
	topicCourseById: ReadonlyMap<string, string>,
	clipCountByTopic: Readonly<Record<string, number>>,
	signal: AbortSignal,
	callbacks: TodayViewCallbacks,
): HTMLElement | null {
	if (target.kind !== "topic") return null;
	const count = clipCountByTopic[target.topicId] ?? 0;
	if (count <= 0) return null;
	const courseId = topicCourseById.get(target.topicId);
	if (!courseId) return null;
	const btn = createEl("button", {
		className: "ep-clip-count-btn",
		title: `Hasznos részek megnyitása (${count})`,
		attrs: {
			type: "button",
			"aria-label": `Hasznos részek megnyitása (${count})`,
		},
	});
	btn.appendChild(createBookmarkSvgElement(12));
	btn.appendChild(createEl("span", { text: String(count) }));
	btn.addEventListener(
		"click",
		() => {
			callbacks.onOpenTopicClips?.(courseId, target.topicId);
		},
		{ signal },
	);
	return btn;
}

function appendTopicRowSignalPills(
	topLine: HTMLElement,
	row: SmartPracticeRow,
	cardHealthByTopic: ReadonlyMap<string, TopicCardHealth>,
): void {
	const fullPracticeCount = row.projection.fullPracticeCount ?? row.projection.evidence?.fullPracticeCount ?? 0;
	const coldCheckCount = row.projection.coldCheckCount ?? row.projection.evidence?.coldCheckCount ?? 0;
	if (fullPracticeCount === 0 && coldCheckCount > 0) {
		topLine.appendChild(
			createEl("span", {
				className: "ep-evidence-pill ep-evidence-ok ep-cold-check-ok-pill",
				text: "Hideg próba OK",
				title: `Önálló Hideg Próba teljesítve (${coldCheckCount}×), teljes gyakorlás még nem volt.`,
				attrs: { "data-ep-cold-check-ok": "true" },
			}),
		);
	}
	if (row.projection.maxRecurrenceCount !== undefined && row.projection.maxRecurrenceCount >= 2) {
		const isChronic = row.projection.hasChronicMistake === true || row.projection.maxRecurrenceCount >= 3;
		const isReemerged = row.projection.hasReemergedMistake === true;
		const recTooltip = isReemerged
			? `Visszatérő hiba (${row.projection.maxRecurrenceCount} különböző munkamenetben, tiszta gyakorlás után újra felbukkant)`
			: `Visszatérő hiba (${row.projection.maxRecurrenceCount} különböző munkamenetben)`;
		topLine.appendChild(
			createEl("span", {
				className: `ep-recurring-mistake-pill${isChronic || isReemerged ? " ep-recurring-chronic" : ""}`,
				text: `↻ ${row.projection.maxRecurrenceCount}× visszatérő`,
				title: recTooltip,
				attrs: {
					"data-ep-recurring-mistake": String(row.projection.maxRecurrenceCount),
					...(isReemerged ? { "data-ep-reemerged": "true" } : {}),
				},
			}),
		);
	}
	if (row.target.kind === "topic") {
		const cardHealth = cardHealthByTopic.get(row.target.topicId);
		if (cardHealth?.isWobbling === true) {
			topLine.appendChild(
				createEl("span", {
					className: "ep-wobbling-pill",
					text: "Kártyán billeg",
					title: formatWobblingTooltip(cardHealth),
					attrs: { "data-ep-card-wobbling": "true" },
				}),
			);
		}
	}
}

function renderPracticeRow(
	ctx: PluginFrontendContext,
	row: SmartPracticeRow,
	todayIso: string,
	signal: AbortSignal,
	callbacks: TodayViewCallbacks,
	variant: "primary" | "secondary",
	clipCountByTopic: Readonly<Record<string, number>> = {},
	topicCourseById: ReadonlyMap<string, string> = new Map(),
	cardHealthByTopic: ReadonlyMap<string, TopicCardHealth> = new Map(),
): HTMLElement {
	const { displayTitle } = formatCleanPracticeTitle(row.title);
	const urgency = describePracticeRowUrgency(row, todayIso);

	const el = createEl("div", {
		className: `ep-hero-row${variant === "secondary" ? " ep-hero-row-subtle" : ""}`,
		attrs: { "data-ep-target-key": row.targetKey },
	});
	el.style.borderLeftColor = row.containerColor;

	const topLine = createEl("div", { className: "ep-hero-row-top" });
	topLine.appendChild(
		createEl("span", {
			className: "ep-hero-row-title",
			text: displayTitle,
			title: row.title,
		}),
	);
	topLine.appendChild(
		createEl("span", {
			className: `ep-urgency-pill ep-urgency-${urgency.pillTone}`,
			text: urgency.pillLabel,
			title: row.tooltip,
		}),
	);
	appendTopicRowSignalPills(topLine, row, cardHealthByTopic);

	const actionSlot = createEl("span", { className: "ep-hero-row-action" });
	const clipBtn = createTopicClipCountButton(row.target, topicCourseById, clipCountByTopic, signal, callbacks);
	if (clipBtn) {
		actionSlot.appendChild(clipBtn);
	}
	const isLaunching = callbacks.launchingKeys.has(row.targetKey);
	ctx.ui.mountButton(
		actionSlot,
		{
			label: isLaunching ? "Indítás..." : "Gyakorlás",
			icon: STATIC_TARGET_SVG,
			variant: variant === "primary" ? "default" : "outline",
			size: "xs",
			disabled: isLaunching,
			title: "1-témás célzott gyakorlás indítása",
			onClick: () => callbacks.onLaunchSmart(row.target, "practice", row.targetKey),
		},
		{ signal },
	);
	topLine.appendChild(actionSlot);
	el.appendChild(topLine);

	const subLine = createEl("div", { className: "ep-hero-row-sub" });
	const dot = createEl("span", { className: "ep-color-dot ep-hero-sub-dot" });
	dot.style.backgroundColor = row.containerColor;
	subLine.append(
		dot,
		createEl("span", {
			className: "ep-hero-sub-text",
			text: urgency.metaParts.join(" · "),
		}),
	);
	el.appendChild(subLine);

	return el;
}

function renderColdCheckRow(
	ctx: PluginFrontendContext,
	row: SmartPracticeRow,
	todayIso: string,
	signal: AbortSignal,
	callbacks: TodayViewCallbacks,
	variant: "primary" | "secondary",
	clipCountByTopic: Readonly<Record<string, number>> = {},
	topicCourseById: ReadonlyMap<string, string> = new Map(),
	cardHealthByTopic: ReadonlyMap<string, TopicCardHealth> = new Map(),
): HTMLElement {
	const { displayTitle } = formatCleanPracticeTitle(row.title);
	const urgency = describePracticeRowUrgency(row, todayIso);

	const el = createEl("div", {
		className: `ep-hero-row ep-cold-check-row${variant === "secondary" ? " ep-hero-row-subtle" : ""}`,
		attrs: {
			"data-ep-target-key": row.targetKey,
			"data-ep-cold-check-row": "true",
		},
	});
	el.style.borderLeftColor = row.containerColor;

	const topLine = createEl("div", { className: "ep-hero-row-top" });
	topLine.appendChild(
		createEl("span", {
			className: "ep-hero-row-title",
			text: displayTitle,
			title: row.title,
		}),
	);
	topLine.appendChild(
		createEl("span", {
			className: `ep-urgency-pill ep-urgency-${urgency.pillTone}`,
			text: urgency.pillLabel,
			title: row.tooltip,
		}),
	);
	appendTopicRowSignalPills(topLine, row, cardHealthByTopic);

	const actionSlot = createEl("span", { className: "ep-hero-row-action ep-cold-check-actions" });
	const clipBtn = createTopicClipCountButton(row.target, topicCourseById, clipCountByTopic, signal, callbacks);
	if (clipBtn) {
		actionSlot.appendChild(clipBtn);
	}
	const isLaunching = callbacks.launchingKeys.has(row.targetKey);
	if (row.target.kind === "topic") {
		const targetTopicId = row.target.topicId;
		const coldSlot = createEl("span", { attrs: { "data-ep-cold-check-btn": "true" } });
		ctx.ui.mountButton(
			coldSlot,
			{
				label: isLaunching ? "Indítás..." : "Hideg próba",
				variant: variant === "primary" ? "default" : "secondary",
				size: "xs",
				disabled: isLaunching,
				title: "Gyors (~8 perc) önálló Hideg Vizsgapróba indítása",
				onClick: () => {
					if (callbacks.onLaunchColdCheck) {
						callbacks.onLaunchColdCheck(targetTopicId, row.targetKey);
					} else {
						callbacks.onLaunchSmart(row.target, "practice", row.targetKey);
					}
				},
			},
			{ signal },
		);
		actionSlot.appendChild(coldSlot);
	}
	const pracSlot = createEl("span");
	ctx.ui.mountButton(
		pracSlot,
		{
			label: "Gyakorlás",
			icon: STATIC_TARGET_SVG,
			variant: "outline",
			size: "xs",
			disabled: isLaunching,
			title: "Teljes 1-témás célzott gyakorlás indítása",
			onClick: () => callbacks.onLaunchSmart(row.target, "practice", row.targetKey),
		},
		{ signal },
	);
	actionSlot.appendChild(pracSlot);
	topLine.appendChild(actionSlot);
	el.appendChild(topLine);

	const subLine = createEl("div", { className: "ep-hero-row-sub" });
	const dot = createEl("span", { className: "ep-color-dot ep-hero-sub-dot" });
	dot.style.backgroundColor = row.containerColor;
	subLine.append(
		dot,
		createEl("span", {
			className: "ep-hero-sub-text",
			text: urgency.metaParts.join(" · "),
		}),
	);
	el.appendChild(subLine);

	return el;
}

const SLIP_TRIGGER_REASON_RE = /csúszásban van/i;

/**
 * Kiszűri a fejléc GPS-pulzus által már jelzett csúszás-okot, hogy a Ma fülön ne duplázódjon a csúszás-figyelmeztetés.
 */
export function filterRedundantTriggerReasons(
	reasons: readonly string[],
	hasHeaderPulse: boolean,
): string[] {
	if (!hasHeaderPulse) return [...reasons];
	return reasons.filter((reason) => !SLIP_TRIGGER_REASON_RE.test(reason));
}

function findNearestUpcomingCourse(snap: PlannerSnapshot): {
	course: PlannerSnapshot["state"]["courses"][number];
	metrics: NonNullable<PlannerSnapshot["metricsByCourse"][string]>;
} | null {
	return (
		snap.state.courses
			.map((c) => ({ course: c, metrics: snap.metricsByCourse[c.id] }))
			.filter(
				(
					item,
				): item is {
					course: PlannerSnapshot["state"]["courses"][number];
					metrics: NonNullable<PlannerSnapshot["metricsByCourse"][string]>;
				} => Boolean(item.metrics && item.metrics.daysUntilExam >= 0 && item.metrics.totalTopics > 0),
			)
			.sort(
				(a, b) =>
					a.metrics.daysUntilExam - b.metrics.daysUntilExam ||
					a.course.name.localeCompare(b.course.name, "hu"),
			)[0] ?? null
	);
}

function renderNewMaterialRow(
	ctx: PluginFrontendContext,
	row: NewMaterialRow,
	signal: AbortSignal,
	callbacks: TodayViewCallbacks,
	isNextPrimary = false,
	clipCountByTopic: Readonly<Record<string, number>> = {},
	topicCourseById: ReadonlyMap<string, string> = new Map(),
	rowCourseForSprint: Course | null = null,
): HTMLElement {
	const { displayTitle } = formatCleanPracticeTitle(row.title);
	const el = createEl("div", {
		className: isNextPrimary ? "ep-compact-row ep-compact-row-next" : "ep-compact-row",
	});
	el.style.borderLeftColor = row.containerColor;

	const info = createEl("div", { className: "ep-compact-row-info" });
	const dot = createEl("span", { className: "ep-color-dot" });
	dot.style.backgroundColor = row.containerColor;
	info.append(
		dot,
		createEl("span", { className: "ep-course-tag-name ep-small", text: row.containerName }),
		createEl("span", { className: "ep-muted ep-small", text: "·" }),
		createEl("span", { className: "ep-small", text: displayTitle, title: row.title }),
	);
	el.appendChild(info);

	const btnSlot = createEl("span", { className: "ep-compact-row-actions" });
	const clipBtn = createTopicClipCountButton(row.target, topicCourseById, clipCountByTopic, signal, callbacks);
	if (clipBtn) {
		btnSlot.appendChild(clipBtn);
	}
	if (rowCourseForSprint && callbacks.onToggleCourseSprint) {
		btnSlot.appendChild(
			createSprintToggleButton({
				courseId: rowCourseForSprint.id,
				courseName: rowCourseForSprint.name,
				isSprint: rowCourseForSprint.learningPace === "sprint",
				compact: true,
				signal,
				onToggle: callbacks.onToggleCourseSprint,
			}),
		);
	}
	const isLaunching = callbacks.launchingKeys.has(row.targetKey);
	ctx.ui.mountButton(
		btnSlot,
		{
			label: isLaunching ? "Indítás..." : "Tanulás",
			icon: STATIC_PLAY_SVG,
			variant: isNextPrimary ? "default" : "secondary",
			size: "xs",
			disabled: isLaunching,
			onClick: () => callbacks.onLaunchSmart(row.target, "teach", row.targetKey),
		},
		{ signal },
	);
	el.appendChild(btnSlot);
	return el;
}

interface InlinePopoverHandle {
	open: () => void;
	close: () => void;
	toggle: () => void;
	registerExtraTrigger: (el: HTMLElement) => void;
}

function createInlinePopoverController(
	trigger: HTMLButtonElement,
	popover: HTMLElement,
	signal: AbortSignal,
	closeSiblings: () => void,
	extraTriggers: HTMLElement[] = [],
): InlinePopoverHandle {
	const allTriggers: HTMLElement[] = [trigger, ...extraTriggers];
	popover.hidden = true;
	const syncExpanded = (expanded: boolean): void => {
		const val = String(expanded);
		for (const t of allTriggers) {
			t.setAttribute("aria-expanded", val);
		}
	};
	syncExpanded(false);

	const close = (): void => {
		if (popover.hidden) return;
		popover.hidden = true;
		syncExpanded(false);
	};
	const open = (): void => {
		closeSiblings();
		popover.hidden = false;
		syncExpanded(true);
	};
	const toggle = (): void => {
		if (popover.hidden) open();
		else close();
	};
	const registerExtraTrigger = (el: HTMLElement): void => {
		if (!allTriggers.includes(el)) {
			allTriggers.push(el);
			el.setAttribute("aria-expanded", String(!popover.hidden));
		}
	};

	trigger.addEventListener(
		"click",
		(ev) => {
			ev?.stopPropagation?.();
			toggle();
		},
		{ signal },
	);
	if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
		document.addEventListener(
			"pointerdown",
			(ev) => {
				if (popover.hidden) return;
				const target = ev.target as Node | null;
				if (target && (popover.contains(target) || allTriggers.some((t) => t.contains(target)))) return;
				close();
			},
			{ capture: true, signal },
		);
		document.addEventListener(
			"keydown",
			(ev) => {
				if (popover.hidden) return;
				if ((ev as KeyboardEvent).key === "Escape") {
					close();
				}
			},
			{ signal },
		);
	}

	return { open, close, toggle, registerExtraTrigger };
}

function formatPaceDecimalHu(val: number): string {
	return (Number.isFinite(val) ? val : 0).toFixed(2).replace(".", ",");
}

export function renderTodayView(
	ctx: PluginFrontendContext,
	snap: PlannerSnapshot,
	signal: AbortSignal,
	callbacks: TodayViewCallbacks,
): HTMLElement {
	const section = createEl("section", { className: "ep-section ep-today-view" });
	const dash = snap.smartDashboard;
	const clipCountByTopic = snap.studyClipsSummary?.countByTopic ?? {};
	const topicCourseById = new Map(snap.state.topics.map((t) => [t.id, t.courseId]));
	const courseById = new Map(snap.state.courses.map((c) => [c.id, c]));
	const cardHealthByTopic = new Map<string, TopicCardHealth>();
	for (const [tid, enr] of Object.entries(snap.enrichmentsByTopic ?? {})) {
		const ch = enr?.live?.cardHealth;
		if (ch && ch.totalCards > 0) {
			cardHealthByTopic.set(tid, ch);
		}
	}
	const visiblePaths = dash.syncedPaths.filter((p) => !p.config.hidden);

	if (snap.state.courses.length === 0 && visiblePaths.length === 0) {
		const empty = createEl("div", { className: "ep-empty-state" });
		empty.appendChild(createEl("h3", { text: "Még nincs aktív tantárgyad vagy tanulási útvonalad" }));
		empty.appendChild(
			createEl("p", {
				className: "ep-muted",
				text: "Vegyél fel egy vizsgatárgyat, vagy készíts egy Learning Path-ot — a Vizsgatervező automatikusan összeállítja a napi gyakorlási javaslataidat.",
			}),
		);
		const btnSlot = createEl("div");
		ctx.ui.mountButton(
			btnSlot,
			{
				label: "Első tantárgy felvétele",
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

	const openPopoverClosers: Array<() => void> = [];
	const closeAllPopovers = (): void => {
		for (const fn of openPopoverClosers) fn();
	};

	const refYear = Number.parseInt(snap.todayIso.slice(0, 4), 10) || undefined;
	const activeExams: RoadmapExamProjection[] = (snap.adaptiveRoadmap?.exams ?? [])
		.filter((e) => e.status !== "expired")
		.sort((a, b) => a.daysUntilExam - b.daysUntilExam || a.containerName.localeCompare(b.containerName, "hu"));
	const nearestExam = activeExams[0] ?? null;
	const nearestSlipExam = activeExams.find((e) => e.marginDays !== null && e.marginDays < 0) ?? null;
	const nearestCourseFallback = findNearestUpcomingCourse(snap);

	const hasSlipContext = Boolean(nearestSlipExam || dash.summary.gpsPulseText?.includes("csúszás"));
	const trigger = snap.adaptiveRoadmap?.trigger;
	const visibleTriggerReasons =
		trigger && !trigger.dismissed ? filterRedundantTriggerReasons(trigger.reasons, hasSlipContext) : [];
	const showsNonSlipTriggerBar = Boolean(
		trigger && !trigger.dismissed && visibleTriggerReasons.length > 0 && callbacks.onOpenRoadmapStrategy,
	);

	// Kártyaterhelés és Momentum összefoglaló előkészítése (a Mai részletek popoverhez & stealth gombhoz)
	const cardLoad = dash.externalCardLoad;
	const io = cardLoad?.imageOcclusion;
	const fc = cardLoad?.flashcards;
	const showIo = Boolean(
		io && io.status === "ok" && (io.totalDueToday > 0 || io.totalCards > 0 || (io.reviewedTodayCount ?? 0) > 0),
	);
	const showFc = Boolean(
		fc && fc.status === "ok" && (fc.totalDueToday > 0 || fc.totalCards > 0 || (fc.reviewedTodayCount ?? 0) > 0),
	);
	const hasCardLoad = showIo || showFc;
	const totalDueCards = cardLoad?.totalDueToday ?? 0;
	const totalReviewedCards = (showIo ? io!.reviewedTodayCount ?? 0 : 0) + (showFc ? fc!.reviewedTodayCount ?? 0 : 0);
	const totalRelearningCards = (showIo ? io!.relearningCount ?? 0 : 0) + (showFc ? fc!.relearningCount ?? 0 : 0);
	const hasMomentumDetails = Boolean(snap.momentum);
	const isStealthMode = Boolean(snap.momentum?.pillHidden === true);

	// Build shared Mai részletek popover (anchored to first section header, also toggled by stealth inline button)
	let detailsPopoverHandle: InlinePopoverHandle | null = null;
	let detailsTriggerWrap: HTMLElement | null = null;

	if (hasCardLoad || hasMomentumDetails) {
		const wrap = createEl("div", { className: "ep-popover-anchor" });
		const triggerLabel = hasCardLoad && totalDueCards > 0 ? `Kártyák: ${totalDueCards} ˅` : "Mai részletek ˅";
		const triggerAttrs: Record<string, string> = {
			type: "button",
			"aria-haspopup": "dialog",
			"aria-expanded": "false",
		};
		if (hasCardLoad) {
			triggerAttrs["data-ep-card-details-trigger"] = "true";
		}
		const detailsBtn = createEl("button", {
			className: "ep-today-details-trigger ep-small",
			text: triggerLabel,
			attrs: triggerAttrs,
		});

		const detailsPop = createEl("div", {
			className: "ep-popover ep-popover-right ep-today-details-popover",
			attrs: {
				role: "dialog",
				"aria-label": "Mai részletek",
				"data-ep-today-details-popover": "true",
			},
		});
		detailsPop.appendChild(createEl("div", { className: "ep-popover-title", text: "Mai részletek" }));

		if (hasCardLoad && cardLoad) {
			const cardSection = createEl("div", { className: "ep-popover-section" });
			cardSection.appendChild(createEl("div", { className: "ep-popover-label", text: "Kártyaterhelés ma" }));
			if (showIo && io) {
				const ioRev = io.reviewedTodayCount ?? 0;
				const ioRelearn = io.relearningCount ?? 0;
				const ioExtras: string[] = [];
				if (ioRev > 0) ioExtras.push(`${ioRev} átismételve ma`);
				if (ioRelearn > 0) ioExtras.push(`${ioRelearn} újratanulás`);
				const ioSuffix = ioExtras.length > 0 ? `, ${ioExtras.join(", ")}` : "";
				cardSection.appendChild(
					createEl("div", {
						className: "ep-popover-row ep-small",
						text: `Képkitakarás: ${io.totalDueToday} (${io.dueReviewCount} ismétlés + ${io.dueNewCount} új)${ioSuffix}`,
					}),
				);
			}
			if (showFc && fc) {
				const fcRev = fc.reviewedTodayCount ?? 0;
				const fcRelearn = fc.relearningCount ?? 0;
				const fcExtras: string[] = [];
				if (fcRev > 0) fcExtras.push(`${fcRev} átismételve ma`);
				if (fcRelearn > 0) fcExtras.push(`${fcRelearn} újratanulás`);
				const fcSuffix = fcExtras.length > 0 ? `, ${fcExtras.join(", ")}` : "";
				cardSection.appendChild(
					createEl("div", {
						className: "ep-popover-row ep-small",
						text: `Flashcards: ${fc.totalDueToday} (${fc.dueReviewCount} ismétlés + ${fc.dueNewCount} új)${fcSuffix}`,
					}),
				);
			}
			const activeBreakdown = (cardLoad.activeCourseBreakdown ?? []).filter((item) => item.totalDue > 0);
			if (activeBreakdown.length > 0) {
				for (const item of activeBreakdown) {
					const courseParts: string[] = [];
					if (item.imageOcclusionDue > 0) courseParts.push(`Képkitakarás: ${item.imageOcclusionDue}`);
					if (item.flashcardsDue > 0) courseParts.push(`Flashcards: ${item.flashcardsDue}`);
					const detailSuffix = courseParts.length > 0 ? ` (${courseParts.join(" · ")})` : "";
					cardSection.appendChild(
						createEl("div", {
							className: "ep-popover-row ep-small ep-muted",
							attrs: { "data-ep-card-course-breakdown": item.courseId },
							text: `• ${item.courseName}: ${item.totalDue}${detailSuffix}`,
						}),
					);
				}
			}
			const summaryBits: string[] = [];
			if (totalReviewedCards > 0) summaryBits.push(`Ma: ${totalReviewedCards} kártya`);
			if (showIo && showFc) summaryBits.push(`Összesen esedékes: ${cardLoad.totalDueToday}`);
			if (totalRelearningCards > 0) summaryBits.push(`Újratanulás: ${totalRelearningCards}`);
			if (summaryBits.length > 0) {
				cardSection.appendChild(
					createEl("div", {
						className: "ep-popover-meta ep-small ep-muted",
						text: summaryBits.join(" · "),
					}),
				);
			}
			detailsPop.appendChild(cardSection);
		}

		if (snap.momentum) {
			const mom = snap.momentum;
			const momSection = createEl("div", { className: "ep-popover-section" });
			momSection.appendChild(createEl("div", { className: "ep-popover-label", text: "Napi fókusz és tempó" }));
			const bestFocus = Math.max(
				0,
				Math.round(mom.focus?.longestFocusBlockMinutes ?? mom.focus?.currentFocusBlockMinutes ?? 0),
			);
			const awayCount = Math.max(0, Math.round(mom.focus?.interruptionCount ?? 0));
			const todayActive = Math.max(0, Math.round(mom.activeMinutes ?? 0));
			const reqDaily = Math.max(0, Math.round(mom.todayTargetMinutes ?? 0));
			momSection.appendChild(
				createEl("div", {
					className: "ep-popover-row ep-small",
					text: `Mai tanulási idő: ${todayActive} perc${reqDaily > 0 ? ` / ${reqDaily} perc (${Math.round(mom.todayProgressPct ?? 0)}%)` : ""}`,
				}),
			);
			momSection.appendChild(
				createEl("div", {
					className: "ep-popover-row ep-small ep-muted",
					attrs: { "data-ep-momentum-focus-summary": "true" },
					text: `Fókuszblokk: ${bestFocus} perc · ${awayCount} ablakváltás`,
				}),
			);
			detailsPop.appendChild(momSection);
		}

		detailsPopoverHandle = createInlinePopoverController(detailsBtn, detailsPop, signal, closeAllPopovers);
		openPopoverClosers.push(detailsPopoverHandle.close);
		wrap.append(detailsBtn, detailsPop);
		detailsTriggerWrap = wrap;
	}

	// 1. 44px frameless Ma context strip (0 duplicate Momentum card, 0 green RENDBEN badge)
	const contextStrip = createEl("div", { className: "ep-today-context" });
	const ctxLeft = createEl("div", { className: "ep-today-context-left" });

	const examName = nearestExam?.containerName ?? nearestCourseFallback?.course.name ?? null;
	const examColor = nearestExam?.containerColor ?? nearestCourseFallback?.course.color ?? null;
	const examDays = nearestExam?.daysUntilExam ?? nearestCourseFallback?.metrics.daysUntilExam ?? null;

	if (examName) {
		if (examColor) {
			const dot = createEl("span", { className: "ep-color-dot" });
			dot.style.backgroundColor = examColor;
			ctxLeft.appendChild(dot);
		}
		ctxLeft.appendChild(createEl("span", { className: "ep-today-exam-name", text: examName }));
		if (examDays !== null) {
			ctxLeft.appendChild(
				createEl("span", { className: "ep-today-countdown ep-muted ep-small", text: formatDaysUntilExam(examDays) }),
			);
		}
	}

	// Readiness readout + anchored popover
	const totalTopicsCount = snap.state.topics.length;
	const secureTopicsCount = snap.state.topics.filter((t) => t.status === "understood").length;
	const readinessPct =
		snap.momentum?.examReadinessPct !== null && snap.momentum?.examReadinessPct !== undefined
			? Math.round(snap.momentum.examReadinessPct)
			: nearestExam
				? Math.round(nearestExam.completedPct)
				: totalTopicsCount > 0
					? Math.round((secureTopicsCount / totalTopicsCount) * 100)
					: 0;
	const todayDeltaPct = Math.round(snap.momentum?.todayDeltaPct ?? 0);

	const readinessAnchor = createEl("div", { className: "ep-popover-anchor" });
	const readinessBtn = createEl("button", {
		className: "ep-today-readiness-btn ep-small ep-tabular",
		text: `${readinessPct}% kész`,
		title: "Vizsgakészültség részletei",
		attrs: { type: "button", "aria-haspopup": "dialog", "aria-expanded": "false" },
	});
	const readinessPop = createEl("div", {
		className: "ep-popover ep-readiness-popover",
		attrs: {
			role: "dialog",
			"aria-label": "Vizsgakészültség részletei",
			"data-ep-readiness-popover": "true",
		},
	});
	readinessPop.append(
		createEl("div", { className: "ep-popover-title", text: `Vizsgakészültség: ${readinessPct}%` }),
		createEl("div", {
			className: "ep-popover-row ep-small",
			text: `Mai változás: ${todayDeltaPct >= 0 ? `+${todayDeltaPct}%` : `${todayDeltaPct}%`}`,
		}),
		createEl("div", {
			className: "ep-popover-row ep-small ep-muted",
			text: `Biztosan tudott tételek: ${secureTopicsCount}/${totalTopicsCount}`,
		}),
	);
	const readinessHandle = createInlinePopoverController(readinessBtn, readinessPop, signal, closeAllPopovers);
	openPopoverClosers.push(readinessHandle.close);
	readinessAnchor.append(readinessBtn, readinessPop);
	ctxLeft.appendChild(readinessAnchor);
	contextStrip.appendChild(ctxLeft);

	const ctxRight = createEl("div", { className: "ep-today-context-right" });

	// Stealth fallback inside the SAME 44px strip (0 extra rows!)
	if (isStealthMode && snap.momentum) {
		const paceLabel = `${formatPaceDecimalHu(snap.momentum.paceMultiplier)}×`;
		const pctLabel = `Ma ${Math.round(snap.momentum.todayProgressPct ?? 0)}%`;
		const cardsCount = totalDueCards > 0 ? totalDueCards : totalReviewedCards;
		const cardPart = cardsCount > 0 ? ` · ${cardsCount} kártya` : "";
		const stealthBtn = createEl("button", {
			className: "ep-today-stealth-btn ep-small ep-tabular",
			text: `${paceLabel} · ${pctLabel}${cardPart} ˅`,
			title: "Napi tempó és részletek megnyitása",
			attrs: { type: "button", "aria-haspopup": "dialog", "aria-expanded": "false" },
		});
		detailsPopoverHandle?.registerExtraTrigger(stealthBtn);
		stealthBtn.addEventListener(
			"click",
			(ev) => {
				ev?.stopPropagation?.();
				detailsPopoverHandle?.toggle();
			},
			{ signal },
		);
		ctxRight.appendChild(stealthBtn);
	}

	// Slip status & contextual AI Stratéga (ONLY when slipping or undismissed trigger exists)
	const showSlipControls = Boolean(hasSlipContext || (trigger && !trigger.dismissed));
	if (showSlipControls) {
		const slipAnchor = createEl("div", { className: "ep-popover-anchor" });
		const delayDays = nearestSlipExam?.marginDays !== null && nearestSlipExam?.marginDays !== undefined
			? Math.abs(nearestSlipExam.marginDays)
			: null;
		const slipBtn = createEl("button", {
			className: "ep-today-slip-btn ep-small",
			text: delayDays !== null ? `⚠ ${delayDays} nap csúszás` : "⚠ Csúszás",
			title: "Csúszás részletei",
			attrs: { type: "button", "aria-haspopup": "dialog", "aria-expanded": "false" },
		});
		const slipPop = createEl("div", {
			className: "ep-popover ep-popover-right ep-slip-popover",
			attrs: {
				role: "dialog",
				"aria-label": "Csúszás részletei",
				"data-ep-slip-popover": "true",
			},
		});
		slipPop.appendChild(createEl("div", { className: "ep-popover-title", text: "Ütemterv csúszás" }));
		if (nearestSlipExam) {
			const targetGoalIso =
				nearestSlipExam.bufferDays > 0 && parseCalendarDate(nearestSlipExam.examDate)
					? addCalendarDays(nearestSlipExam.examDate, -nearestSlipExam.bufferDays)
					: nearestSlipExam.examDate;
			slipPop.append(
				createEl("div", {
					className: "ep-popover-row ep-small",
					text: `Vizsga: ${formatShortHuDate(nearestSlipExam.examDate, refYear)} · Puffer: ${nearestSlipExam.bufferDays} nap (cél: ${formatShortHuDate(targetGoalIso, refYear)})`,
				}),
				createEl("div", {
					className: "ep-popover-row ep-small",
					text: `Várható befejezés: ${nearestSlipExam.etaDate ? formatShortHuDate(nearestSlipExam.etaDate, refYear) : "—"}`,
				}),
				createEl("div", {
					className: "ep-popover-row ep-small",
					text: `Becsült csúszás: ${Math.abs(nearestSlipExam.marginDays ?? 0)} nap`,
				}),
			);
			if (nearestSlipExam.extraMinutesPerDayNeeded > 0) {
				slipPop.appendChild(
					createEl("div", {
						className: "ep-popover-row ep-small ep-muted",
						text: `Szükséges többlet: +${nearestSlipExam.extraMinutesPerDayNeeded} perc/nap`,
					}),
				);
			}
		} else if (dash.summary.gpsPulseText) {
			slipPop.appendChild(
				createEl("div", { className: "ep-popover-row ep-small", text: dash.summary.gpsPulseText }),
			);
		}

		const slipActions = createEl("div", { className: "ep-popover-actions" });
		let hasSlipActions = false;
		if (callbacks.onOpenRoadmap) {
			const openRmBtn = createEl("button", {
				className: "ep-popover-link-btn ep-small",
				text: "Ütemterv megnyitása →",
				attrs: { type: "button" },
			});
			openRmBtn.addEventListener(
				"click",
				() => {
					slipHandle.close();
					callbacks.onOpenRoadmap?.();
				},
				{ signal },
			);
			slipActions.appendChild(openRmBtn);
			hasSlipActions = true;
		}
		if (trigger && !trigger.dismissed && callbacks.onDismissStrategyTrigger) {
			const dismissBtn = createEl("button", {
				className: "ep-popover-ghost-btn ep-small",
				text: "Figyelmeztetés elrejtése",
				attrs: { type: "button" },
			});
			dismissBtn.addEventListener(
				"click",
				() => {
					slipHandle.close();
					callbacks.onDismissStrategyTrigger?.(trigger.triggerKey);
				},
				{ signal },
			);
			slipActions.appendChild(dismissBtn);
			hasSlipActions = true;
		}
		if (hasSlipActions) {
			slipPop.appendChild(slipActions);
		}

		const slipHandle = createInlinePopoverController(slipBtn, slipPop, signal, closeAllPopovers);
		openPopoverClosers.push(slipHandle.close);
		slipAnchor.append(slipBtn, slipPop);
		ctxRight.appendChild(slipAnchor);

		if (callbacks.onOpenRoadmapStrategy && !showsNonSlipTriggerBar) {
			const aiSlot = createEl("span");
			ctx.ui.mountButton(
				aiSlot,
				{
					label: callbacks.generatingStrategy ? "Elemzés..." : "AI Stratéga",
					icon: STATIC_SPARKLES_SVG,
					variant: "secondary",
					size: "xs",
					disabled: Boolean(callbacks.generatingStrategy || callbacks.applyingStrategy),
					onClick: callbacks.onOpenRoadmapStrategy,
				},
				{ signal },
			);
			ctxRight.appendChild(aiSlot);
		}
	}

	contextStrip.appendChild(ctxRight);
	section.appendChild(contextStrip);

	// 2. Non-slip roadmap trigger bar (e.g. bottlenecks — slip deduplicated into context strip!)
	if (showsNonSlipTriggerBar && trigger && callbacks.onOpenRoadmapStrategy) {
		const bar = createEl("div", { className: "ep-strategy-trigger-bar" });
		bar.appendChild(
			createEl("span", {
				className: "ep-small",
				text: `Ütemterv jelzés: ${visibleTriggerReasons.join(" · ")}`,
			}),
		);
		const acts = createEl("div", { className: "ep-action-group" });
		const openSlot = createEl("span");
		const hideSlot = createEl("span");
		acts.append(openSlot, hideSlot);
		ctx.ui.mountButton(
			openSlot,
			{
				label: "Ütemterv → AI Stratéga",
				variant: "secondary",
				size: "xs",
				onClick: callbacks.onOpenRoadmapStrategy,
			},
			{ signal },
		);
		if (callbacks.onDismissStrategyTrigger) {
			ctx.ui.mountButton(
				hideSlot,
				{
					label: "Elrejtés",
					variant: "ghost",
					size: "xs",
					onClick: () => callbacks.onDismissStrategyTrigger?.(trigger.triggerKey),
				},
				{ signal },
			);
		}
		bar.appendChild(acts);
		section.appendChild(bar);
	}

	const nearestUpcoming = callbacks.onOpenCourseMock ? findNearestUpcomingCourse(snap) : null;
	const hasPractice = dash.heroPracticeRows.length > 0;
	const coldCheckRows = dash.heroColdCheckRows ?? [];
	const overflowColdCheckRows = dash.overflowColdCheckRows ?? [];
	const hasColdCheck = coldCheckRows.length > 0;
	const hasNewMaterial = dash.newMaterialRows.length > 0;

	// Resolve manual courses present in Új anyag tanulása for Teach-only 1-Click Sprint toggle
	const newMaterialCourseIds = new Set<string>();
	for (const row of dash.newMaterialRows) {
		if (row.target.kind === "topic") {
			const cid = topicCourseById.get(row.target.topicId);
			if (cid && courseById.has(cid)) newMaterialCourseIds.add(cid);
		}
	}
	const singleManualNewCourse: Course | null =
		newMaterialCourseIds.size === 1 ? courseById.get([...newMaterialCourseIds][0]!) ?? null : null;
	const multiManualNewCourses = newMaterialCourseIds.size > 1;

	const renderTomorrowDetails = (className: string): HTMLElement => {
		const tomorrowBox = createEl("details", { className });
		tomorrowBox.appendChild(
			createEl("summary", {
				className: "ep-subtle-summary",
				text: `Holnap esedékes (${dash.tomorrowRows.length}) — bármikor elindítható ma is`,
			}),
		);
		const tList = createEl("div", { className: "ep-hero-list ep-subtle-list" });
		for (const row of dash.tomorrowRows.slice(0, 6)) {
			tList.appendChild(
				renderPracticeRow(
					ctx,
					row,
					snap.todayIso,
					signal,
					callbacks,
					"secondary",
					clipCountByTopic,
					topicCourseById,
					cardHealthByTopic,
				),
			);
		}
		tomorrowBox.appendChild(tList);
		return tomorrowBox;
	};

	const renderColdCheckSection = (includeHeaderExtras: boolean): HTMLElement => {
		const coldCard = createEl("div", {
			className: "ep-hero-card ep-cold-check-card",
			attrs: {
				"data-ep-cold-check-section": "true",
				...(includeHeaderExtras ? { "data-ep-focus-mode": "cold-check" } : {}),
			},
		});
		const totalColdChecks = coldCheckRows.length + overflowColdCheckRows.length;
		const head = createEl("div", { className: "ep-hero-head" });
		const headLeft = createEl("div", { className: "ep-hero-head-left" });
		headLeft.append(
			createEl("h2", { className: "ep-hero-title", text: "Gyors Hideg Vizsgapróba (~8 perc)" }),
			createEl("span", {
				className: "ep-muted ep-small ep-tabular",
				text: `${coldCheckRows.length} / ${totalColdChecks} tétel · önálló visszahívás`,
				title: "Rövid, 1-témás hideg visszahívás új vagy bizonytalan tételek gyors ellenőrzésére — külön napi keret a teljes gyakorlásoktól.",
			}),
		);
		head.appendChild(headLeft);

		if (includeHeaderExtras) {
			const headRight = createEl("div", { className: "ep-action-group" });
			if (detailsTriggerWrap) {
				headRight.appendChild(detailsTriggerWrap);
			}
			if (nearestUpcoming && callbacks.onOpenCourseMock) {
				const mockSlot = createEl("span", {
					className: "ep-hero-mock-trigger",
					title: `Többtémás Vizsga-főpróba indítása (${nearestUpcoming.course.name})`,
				});
				headRight.appendChild(mockSlot);
				ctx.ui.mountButton(
					mockSlot,
					{
						label: `Vizsga-főpróba: ${nearestUpcoming.course.name}`,
						icon: STATIC_TARGET_SVG,
						variant: "secondary",
						size: "sm",
						onClick: () => callbacks.onOpenCourseMock?.(nearestUpcoming.course.id),
					},
					{ signal },
				);
			}
			head.appendChild(headRight);
		}
		coldCard.appendChild(head);

		const coldList = createEl("div", { className: "ep-hero-list" });
		for (const row of coldCheckRows) {
			coldList.appendChild(
				renderColdCheckRow(
					ctx,
					row,
					snap.todayIso,
					signal,
					callbacks,
					"primary",
					clipCountByTopic,
					topicCourseById,
					cardHealthByTopic,
				),
			);
		}
		coldCard.appendChild(coldList);

		if (overflowColdCheckRows.length > 0) {
			let expanded = Boolean(callbacks.coldCheckOverflowExpanded);
			const labelFor = (isOpen: boolean): string =>
				isOpen
					? `További ${overflowColdCheckRows.length} hideg próba elrejtése`
					: `További ${overflowColdCheckRows.length} hideg próba mutatása`;

			const toggleBtn = createEl("button", {
				className: "ep-overflow-toggle",
				text: labelFor(expanded),
				attrs: {
					type: "button",
					"aria-expanded": String(expanded),
					"data-ep-cold-check-overflow-toggle": "true",
				},
			});

			const overflowList = createEl("div", {
				className: "ep-hero-list ep-overflow-list",
				attrs: { "data-ep-cold-check-overflow-list": "true" },
			});
			for (const row of overflowColdCheckRows) {
				overflowList.appendChild(
					renderColdCheckRow(
						ctx,
						row,
						snap.todayIso,
						signal,
						callbacks,
						"secondary",
						clipCountByTopic,
						topicCourseById,
						cardHealthByTopic,
					),
				);
			}
			overflowList.hidden = !expanded;

			toggleBtn.addEventListener(
				"click",
				() => {
					if (callbacks.onToggleColdCheckOverflow) {
						callbacks.onToggleColdCheckOverflow();
					} else {
						expanded = !expanded;
						overflowList.hidden = !expanded;
						toggleBtn.setAttribute("aria-expanded", String(expanded));
						toggleBtn.textContent = labelFor(expanded);
					}
				},
				{ signal },
			);

			coldCard.append(toggleBtn, overflowList);
		}

		return coldCard;
	};

	const renderCompactNewMaterialPanel = (): HTMLElement => {
		const newPanel = createEl("div", { className: "ep-new-material-panel" });
		const head = createEl("div", { className: "ep-hero-head" });
		head.appendChild(createEl("h3", { className: "ep-sub-title", text: "Új anyag tanulása" }));
		const newHeadRight = createEl("div", { className: "ep-action-group" });
		if (singleManualNewCourse && callbacks.onToggleCourseSprint) {
			newHeadRight.appendChild(
				createSprintToggleButton({
					courseId: singleManualNewCourse.id,
					courseName: singleManualNewCourse.name,
					isSprint: singleManualNewCourse.learningPace === "sprint",
					signal,
					onToggle: callbacks.onToggleCourseSprint,
				}),
			);
		}
		const moreBtnSlot = createEl("span");
		ctx.ui.mountButton(
			moreBtnSlot,
			{
				label: "Összes tantárgy",
				variant: "ghost",
				size: "xs",
				onClick: callbacks.onOpenCoursesTab,
			},
			{ signal },
		);
		newHeadRight.appendChild(moreBtnSlot);
		head.appendChild(newHeadRight);
		newPanel.appendChild(head);

		const list = createEl("div", { className: "ep-compact-list" });
		for (const row of dash.newMaterialRows) {
			const rowCourse =
				multiManualNewCourses && row.target.kind === "topic"
					? courseById.get(topicCourseById.get(row.target.topicId) ?? "") ?? null
					: null;
			list.appendChild(
				renderNewMaterialRow(ctx, row, signal, callbacks, false, clipCountByTopic, topicCourseById, rowCourse),
			);
		}
		newPanel.appendChild(list);
		return newPanel;
	};

	if (!hasPractice && !hasColdCheck && hasNewMaterial) {
		// Mód "new-material": 1. fő akciókártya = Új anyag tanulása (1. sor primary Tanulás), alatta kompakt státusz-sáv
		const newHero = createEl("div", {
			className: "ep-hero-card ep-new-material-hero",
			attrs: { "data-ep-focus-mode": "new-material" },
		});
		const head = createEl("div", { className: "ep-hero-head" });
		const headLeft = createEl("div", { className: "ep-hero-head-left" });
		headLeft.append(
			createEl("h2", { className: "ep-hero-title", text: "Új anyag tanulása" }),
			createEl("span", { className: "ep-muted ep-small", text: "Következő lépés" }),
		);
		head.appendChild(headLeft);

		const headRight = createEl("div", { className: "ep-action-group" });
		if (singleManualNewCourse && callbacks.onToggleCourseSprint) {
			headRight.appendChild(
				createSprintToggleButton({
					courseId: singleManualNewCourse.id,
					courseName: singleManualNewCourse.name,
					isSprint: singleManualNewCourse.learningPace === "sprint",
					signal,
					onToggle: callbacks.onToggleCourseSprint,
				}),
			);
		}
		if (detailsTriggerWrap) {
			headRight.appendChild(detailsTriggerWrap);
		}
		const moreBtnSlot = createEl("span");
		ctx.ui.mountButton(
			moreBtnSlot,
			{
				label: "Összes tantárgy",
				variant: "ghost",
				size: "xs",
				onClick: callbacks.onOpenCoursesTab,
			},
			{ signal },
		);
		headRight.appendChild(moreBtnSlot);
		head.appendChild(headRight);
		newHero.appendChild(head);

		const list = createEl("div", { className: "ep-compact-list" });
		dash.newMaterialRows.forEach((row, idx) => {
			const rowCourse =
				multiManualNewCourses && row.target.kind === "topic"
					? courseById.get(topicCourseById.get(row.target.topicId) ?? "") ?? null
					: null;
			list.appendChild(
				renderNewMaterialRow(ctx, row, signal, callbacks, idx === 0, clipCountByTopic, topicCourseById, rowCourse),
			);
		});
		newHero.appendChild(list);
		section.appendChild(newHero);

		// Kompakt 1-soros státusz-sáv (Rendben + Vizsga-főpróba + opcionális Holnap kibontó)
		const statusStrip = createEl("div", {
			className: "ep-practice-status-strip",
			attrs: { "data-ep-practice-status-strip": "true" },
		});
		const statusTop = createEl("div", { className: "ep-practice-status-strip-row" });
		const statusLeft = createEl("div", { className: "ep-practice-status-strip-left" });
		const okBadgeSlot = createEl("span");
		ctx.ui.mountBadge(
			okBadgeSlot,
			{ text: PRACTICE_BADGE_META.ok.label, color: PRACTICE_BADGE_META.ok.color },
			{ signal },
		);
		statusLeft.append(
			okBadgeSlot,
			createEl("span", {
				className: "ep-muted ep-small",
				text: "Mára nincs esedékes gyakorlás",
			}),
		);
		statusTop.appendChild(statusLeft);

		if (nearestUpcoming && callbacks.onOpenCourseMock) {
			const mockSlot = createEl("span", {
				className: "ep-hero-mock-trigger",
				title: `Többtémás Vizsga-főpróba indítása (${nearestUpcoming.course.name})`,
			});
			statusTop.appendChild(mockSlot);
			ctx.ui.mountButton(
				mockSlot,
				{
					label: `Vizsga-főpróba: ${nearestUpcoming.course.name}`,
					icon: STATIC_TARGET_SVG,
					variant: "secondary",
					size: "xs",
					onClick: () => callbacks.onOpenCourseMock?.(nearestUpcoming.course.id),
				},
				{ signal },
			);
		}
		statusStrip.appendChild(statusTop);
		if (dash.tomorrowRows.length > 0) {
			statusStrip.appendChild(renderTomorrowDetails("ep-subtle-inline"));
		}
		section.appendChild(statusStrip);
	} else if (!hasPractice && hasColdCheck) {
		// Mód "cold-check": 1. Gyors Hideg Vizsgapróba (~8 perc), 2. Új anyag tanulása, 3. Holnap esedékes
		section.appendChild(renderColdCheckSection(true));
		if (hasNewMaterial) {
			section.appendChild(renderCompactNewMaterialPanel());
		}
		if (dash.tomorrowRows.length > 0) {
			section.appendChild(renderTomorrowDetails("ep-subtle-panel"));
		}
	} else {
		// Mód "practice" vagy "empty": 1. Ma javasolt gyakorlások, 2. Gyors Hideg Vizsgapróba, 3. Új anyag tanulása, 4. Holnap esedékes
		const heroCard = createEl("div", {
			className: "ep-hero-card",
			attrs: { "data-ep-focus-mode": hasPractice ? "practice" : "empty" },
		});
		const heroHead = createEl("div", { className: "ep-hero-head" });
		const heroHeadLeft = createEl("div", { className: "ep-hero-head-left" });
		heroHeadLeft.appendChild(createEl("h2", { className: "ep-hero-title", text: "Ma javasolt gyakorlások" }));
		if (hasPractice) {
			const totalDue = Math.max(dash.totalDuePracticeCount, dash.heroPracticeRows.length);
			heroHeadLeft.appendChild(
				createEl("span", {
					className: "ep-muted ep-small ep-tabular",
					text: `${dash.heroPracticeRows.length} / ${totalDue} esedékes · prioritás szerint`,
					title: dash.triageActive
						? "A legnagyobb vizsganyereséget adó tételek elöl: nyitott hibák és újratesztek, csúszás, vizsgaközelség és FSRS felejtési kockázat szerint."
						: "Prioritás szerint rendezve: nyitott hibák, csúszás, vizsgaközelség és FSRS felejtési kockázat alapján.",
				}),
			);
		}
		heroHead.appendChild(heroHeadLeft);

		const heroHeadRight = createEl("div", { className: "ep-action-group" });
		if (detailsTriggerWrap) {
			heroHeadRight.appendChild(detailsTriggerWrap);
		}
		if (nearestUpcoming && callbacks.onOpenCourseMock) {
			const mockSlot = createEl("span", {
				className: "ep-hero-mock-trigger",
				title: `Többtémás Vizsga-főpróba indítása (${nearestUpcoming.course.name})`,
			});
			heroHeadRight.appendChild(mockSlot);
			ctx.ui.mountButton(
				mockSlot,
				{
					label: `Vizsga-főpróba: ${nearestUpcoming.course.name}`,
					icon: STATIC_TARGET_SVG,
					variant: "secondary",
					size: "sm",
					onClick: () => callbacks.onOpenCourseMock?.(nearestUpcoming.course.id),
				},
				{ signal },
			);
		}
		heroHead.appendChild(heroHeadRight);
		heroCard.appendChild(heroHead);

		const overflowRows = dash.overflowPracticeRows ?? [];
		if (!hasPractice) {
			const okBox = createEl("div", { className: "ep-hero-empty" });
			const okBadgeSlot = createEl("span");
			ctx.ui.mountBadge(
				okBadgeSlot,
				{ text: PRACTICE_BADGE_META.ok.label, color: PRACTICE_BADGE_META.ok.color },
				{ signal },
			);
			okBox.append(
				okBadgeSlot,
				createEl("span", {
					className: "ep-muted ep-small",
					text: "Mára nincs esedékes gyakorlás. Ha szeretnél, a Tantárgyak fülön bármelyik tételt gyakorolhatod.",
				}),
			);
			heroCard.appendChild(okBox);
		} else {
			const heroList = createEl("div", { className: "ep-hero-list" });
			for (const row of dash.heroPracticeRows) {
				heroList.appendChild(
					renderPracticeRow(
						ctx,
						row,
						snap.todayIso,
						signal,
						callbacks,
						"primary",
						clipCountByTopic,
						topicCourseById,
						cardHealthByTopic,
					),
				);
			}
			heroCard.appendChild(heroList);

			if (overflowRows.length > 0) {
				let expanded = Boolean(callbacks.overflowExpanded);
				const labelFor = (isOpen: boolean): string =>
					isOpen
						? `További ${overflowRows.length} esedékes tétel elrejtése`
						: `További ${overflowRows.length} esedékes tétel mutatása`;

				const toggleBtn = createEl("button", {
					className: "ep-overflow-toggle",
					text: labelFor(expanded),
					attrs: {
						type: "button",
						"aria-expanded": String(expanded),
						"data-ep-overflow-toggle": "true",
					},
				});

				// W3: pre-render overflow list ONCE so local fallback toggle never re-mounts buttons or leaks listeners!
				const overflowList = createEl("div", {
					className: "ep-hero-list ep-overflow-list",
					attrs: { "data-ep-overflow-list": "true" },
				});
				for (const row of overflowRows) {
					overflowList.appendChild(
						renderPracticeRow(
							ctx,
							row,
							snap.todayIso,
							signal,
							callbacks,
							"secondary",
							clipCountByTopic,
							topicCourseById,
							cardHealthByTopic,
						),
					);
				}
				overflowList.hidden = !expanded;

				toggleBtn.addEventListener(
					"click",
					() => {
						if (callbacks.onToggleOverflow) {
							callbacks.onToggleOverflow();
						} else {
							expanded = !expanded;
							overflowList.hidden = !expanded;
							toggleBtn.setAttribute("aria-expanded", String(expanded));
							toggleBtn.textContent = labelFor(expanded);
						}
					},
					{ signal },
				);

				heroCard.append(toggleBtn, overflowList);
			}
		}
		section.appendChild(heroCard);

		// Cleanly separated Cold Check section when both full Practice and Cold Check rows exist
		if (hasColdCheck) {
			section.appendChild(renderColdCheckSection(false));
		}

		// 2. Kompakt „Új anyag tanulása” (kizárólag unstarted elemek a vizsgakvóta alapján)
		if (hasNewMaterial) {
			section.appendChild(renderCompactNewMaterialPanel());
		}

		// 3. Holnap (friss Teach utáni 1 napos hűlés vagy holnap esedékes — diszkrét másodlagos Gyakorlás gombbal!)
		if (dash.tomorrowRows.length > 0) {
			section.appendChild(renderTomorrowDetails("ep-subtle-panel"));
		}
	}

	// 4. Nem kötött Mistracker hibák — max 1-soros, alapból összecsukott kompakt sáv (0 router-hack!)
	const unboundTotal = dash.unboundMistakeTotal ?? dash.unboundMistakes.length;
	if (unboundTotal > 0 && dash.unboundMistakes.length > 0) {
		const unbound = createEl("details", { className: "ep-unbound-bar" });
		unbound.appendChild(
			createEl("summary", {
				className: "ep-unbound-summary ep-muted ep-small",
				text: `${unboundTotal} tételhez nem kötött hiba a Mistrackerben`,
			}),
		);
		const mList = createEl("ul", { className: "ep-unbound-list" });
		const shown = dash.unboundMistakes.slice(0, 5);
		for (const item of shown) {
			mList.appendChild(
				createEl("li", {
					className: "ep-small",
					text: `${item.concept} · ${item.cause}${item.subject ? ` (${item.subject})` : ""}`,
				}),
			);
		}
		if (unboundTotal > shown.length) {
			mList.appendChild(
				createEl("li", {
					className: "ep-small ep-muted",
					text: `… és további ${unboundTotal - shown.length} hiba a Mistrackerben`,
				}),
			);
		}
		unbound.appendChild(mList);
		section.appendChild(unbound);
	}

	return section;
}
