import type { PluginFrontendContext } from "learnharness-plugin-api";
import { renderMomentumCompactBar } from "./momentum-ui.ts";
import { diffCalendarDays, parseCalendarDate } from "./planner.ts";
import type {
	NewMaterialRow,
	PlannerSnapshot,
	PracticeBadge,
	PracticeReasonTag,
	PracticeTarget,
	SmartPracticeRow,
} from "./types.ts";
import {
	STATIC_PLAY_SVG,
	STATIC_PLUS_SVG,
	STATIC_TARGET_SVG,
	createBookmarkSvgElement,
	createEl,
	formatDaysUntilExam,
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
	onOpenNewCourse: () => void;
	onOpenCoursesTab: () => void;
	onOpenCourseMock?: (courseId: string) => void;
	onOpenRoadmapStrategy?: () => void;
	onDismissStrategyTrigger?: (triggerKey: string) => void;
	onOpenTopicClips?: (courseId: string, topicId: string) => void;
	overflowExpanded?: boolean;
	onToggleOverflow?: () => void;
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

function renderPracticeRow(
	ctx: PluginFrontendContext,
	row: SmartPracticeRow,
	todayIso: string,
	signal: AbortSignal,
	callbacks: TodayViewCallbacks,
	variant: "primary" | "secondary",
	clipCountByTopic: Readonly<Record<string, number>> = {},
	topicCourseById: ReadonlyMap<string, string> = new Map(),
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

	// Kompakt napi momentum & haladás sáv (100% = vizsgakövetelt tempó)
	if (snap.momentum) {
		section.appendChild(renderMomentumCompactBar(snap.momentum));
	}

	// Opcionális, max 1-soros elrejthető AI Stratéga trigger-sáv (csak a fejléc GPS-pulzus által NEM fedett okoknál!)
	const hasHeaderPulse = Boolean(dash.summary.gpsPulseText?.includes("csúszás"));
	const trigger = snap.adaptiveRoadmap?.trigger;
	const visibleTriggerReasons =
		trigger && !trigger.dismissed ? filterRedundantTriggerReasons(trigger.reasons, hasHeaderPulse) : [];
	if (trigger && !trigger.dismissed && visibleTriggerReasons.length > 0 && callbacks.onOpenRoadmapStrategy) {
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

	// Fázis 4 (W3): Read-only kompakt 1-soros Kártyaterhelés ma sáv (image-occlusion + core flashcards)
	const cardLoad = dash.externalCardLoad;
	if (cardLoad) {
		const io = cardLoad.imageOcclusion;
		const fc = cardLoad.flashcards;
		const showIo =
			io.status === "ok" &&
			(io.totalDueToday > 0 || io.totalCards > 0 || (io.reviewedTodayCount ?? 0) > 0);
		const showFc =
			fc.status === "ok" &&
			(fc.totalDueToday > 0 || fc.totalCards > 0 || (fc.reviewedTodayCount ?? 0) > 0);
		if (showIo || showFc) {
			const loadBar = createEl("div", {
				className: "ep-card-load-bar ep-small",
				attrs: { "data-ep-card-load-bar": "true" },
			});
			loadBar.appendChild(createEl("span", { className: "ep-card-load-label", text: "Kártyaterhelés ma:" }));
			const parts: string[] = [];
			if (showIo) {
				const ioRev = io.reviewedTodayCount ?? 0;
				const ioRelearn = io.relearningCount ?? 0;
				const ioExtras: string[] = [];
				if (ioRev > 0) ioExtras.push(`${ioRev} átismételve ma`);
				if (ioRelearn > 0) ioExtras.push(`${ioRelearn} újratanulás`);
				const ioSuffix = ioExtras.length > 0 ? `, ${ioExtras.join(", ")}` : "";
				parts.push(
					`Képkitakarás: ${io.totalDueToday} (${io.dueReviewCount} ismétlés + ${io.dueNewCount} új)${ioSuffix}`,
				);
			}
			if (showFc) {
				const fcRev = fc.reviewedTodayCount ?? 0;
				const fcRelearn = fc.relearningCount ?? 0;
				const fcExtras: string[] = [];
				if (fcRev > 0) fcExtras.push(`${fcRev} átismételve ma`);
				if (fcRelearn > 0) fcExtras.push(`${fcRelearn} újratanulás`);
				const fcSuffix = fcExtras.length > 0 ? `, ${fcExtras.join(", ")}` : "";
				parts.push(
					`Flashcards: ${fc.totalDueToday} (${fc.dueReviewCount} ismétlés + ${fc.dueNewCount} új)${fcSuffix}`,
				);
			}
			loadBar.appendChild(createEl("span", { className: "ep-muted", text: parts.join(" · ") }));
			const totalReviewed = (showIo ? io.reviewedTodayCount ?? 0 : 0) + (showFc ? fc.reviewedTodayCount ?? 0 : 0);
			const totalRelearning = (showIo ? io.relearningCount ?? 0 : 0) + (showFc ? fc.relearningCount ?? 0 : 0);
			const summaryBits: string[] = [];
			if (totalReviewed > 0) summaryBits.push(`Ma: ${totalReviewed} kártya`);
			if (showIo && showFc) summaryBits.push(`Összesen: ${cardLoad.totalDueToday}`);
			if (totalRelearning > 0) summaryBits.push(`Újratanulás: ${totalRelearning}`);
			if (summaryBits.length > 0) {
				loadBar.appendChild(
					createEl("span", {
						className: "ep-meta-pill ep-card-health-pill",
						text: summaryBits.join(" · "),
					}),
				);
			}
			section.appendChild(loadBar);
		}
	}

	const nearestUpcoming = callbacks.onOpenCourseMock ? findNearestUpcomingCourse(snap) : null;
	const hasPractice = dash.heroPracticeRows.length > 0;
	const hasNewMaterial = dash.newMaterialRows.length > 0;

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
			tList.appendChild(renderPracticeRow(ctx, row, snap.todayIso, signal, callbacks, "secondary", clipCountByTopic, topicCourseById));
		}
		tomorrowBox.appendChild(tList);
		return tomorrowBox;
	};

	if (!hasPractice && hasNewMaterial) {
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
		head.appendChild(moreBtnSlot);
		newHero.appendChild(head);

		const list = createEl("div", { className: "ep-compact-list" });
		dash.newMaterialRows.forEach((row, idx) => {
			list.appendChild(renderNewMaterialRow(ctx, row, signal, callbacks, idx === 0, clipCountByTopic, topicCourseById));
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
	} else {
		// Mód "practice" vagy "empty": 1. Ma javasolt gyakorlások, 2. Új anyag tanulása, 3. Holnap esedékes
		const heroCard = createEl("div", {
			className: "ep-hero-card",
			attrs: { "data-ep-focus-mode": hasPractice ? "practice" : "empty" },
		});
		const heroHead = createEl("div", { className: "ep-hero-head" });
		heroHead.appendChild(createEl("h2", { className: "ep-hero-title", text: "Ma javasolt gyakorlások" }));
		if (hasPractice) {
			const totalDue = Math.max(dash.totalDuePracticeCount, dash.heroPracticeRows.length);
			heroHead.appendChild(
				createEl("span", {
					className: "ep-muted ep-small ep-tabular",
					text: `${dash.heroPracticeRows.length} / ${totalDue} esedékes · prioritás szerint`,
					title: dash.triageActive
						? "A legnagyobb vizsganyereséget adó tételek elöl: nyitott hibák és újratesztek, csúszás, vizsgaközelség és FSRS felejtési kockázat szerint."
						: "Prioritás szerint rendezve: nyitott hibák, csúszás, vizsgaközelség és FSRS felejtési kockázat alapján.",
				}),
			);
		}
		if (nearestUpcoming && callbacks.onOpenCourseMock) {
			const mockSlot = createEl("span", {
				className: "ep-hero-mock-trigger",
				title: `Többtémás Vizsga-főpróba indítása (${nearestUpcoming.course.name})`,
			});
			heroHead.appendChild(mockSlot);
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
				heroList.appendChild(renderPracticeRow(ctx, row, snap.todayIso, signal, callbacks, "primary", clipCountByTopic, topicCourseById));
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
					overflowList.appendChild(renderPracticeRow(ctx, row, snap.todayIso, signal, callbacks, "secondary", clipCountByTopic, topicCourseById));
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

		// 2. Kompakt „Új anyag tanulása” (kizárólag unstarted elemek a vizsgakvóta alapján)
		if (hasNewMaterial) {
			const newPanel = createEl("div", { className: "ep-new-material-panel" });
			const head = createEl("div", { className: "ep-hero-head" });
			head.appendChild(createEl("h3", { className: "ep-sub-title", text: "Új anyag tanulása" }));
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
			head.appendChild(moreBtnSlot);
			newPanel.appendChild(head);

			const list = createEl("div", { className: "ep-compact-list" });
			for (const row of dash.newMaterialRows) {
				list.appendChild(renderNewMaterialRow(ctx, row, signal, callbacks, false, clipCountByTopic, topicCourseById));
			}
			newPanel.appendChild(list);
			section.appendChild(newPanel);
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
