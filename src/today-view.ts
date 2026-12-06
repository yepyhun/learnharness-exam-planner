import type { PluginFrontendContext } from "learnharness-plugin-api";
import { renderMomentumCompactBar } from "./momentum-ui.ts";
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
}

function renderPracticeRow(
	ctx: PluginFrontendContext,
	row: SmartPracticeRow,
	signal: AbortSignal,
	callbacks: TodayViewCallbacks,
	variant: "primary" | "secondary",
): HTMLElement {
	const el = createEl("div", {
		className: `ep-hero-row${variant === "secondary" ? " ep-hero-row-subtle" : ""}`,
		title: row.tooltip,
	});
	el.style.borderLeftColor = row.containerColor;

	const info = createEl("div", { className: "ep-hero-row-info" });
	const meta = createEl("div", { className: "ep-hero-row-meta" });

	const dot = createEl("span", { className: "ep-color-dot" });
	dot.style.backgroundColor = row.containerColor;
	meta.append(dot, createEl("span", { className: "ep-course-tag-name ep-small", text: row.containerName }));

	if (row.sourceKind === "learning-path") {
		meta.appendChild(createEl("span", { className: "ep-source-tag", text: "Learning Path" }));
	}
	if (row.daysUntilExam !== null && row.daysUntilExam >= 0) {
		meta.appendChild(
			createEl("span", {
				className: "ep-muted ep-small",
				text: `· ${formatDaysUntilExam(row.daysUntilExam)}`,
			}),
		);
	}
	info.appendChild(meta);

	const titleLine = createEl("div", { className: "ep-hero-row-title-line" });
	titleLine.appendChild(createEl("span", { className: "ep-topic-title", text: row.title }));

	const badgeSlot = createEl("span", { title: row.tooltip });
	const badgeMeta = PRACTICE_BADGE_META[row.badge];
	ctx.ui.mountBadge(badgeSlot, { text: badgeMeta.label, color: badgeMeta.color }, { signal });
	titleLine.appendChild(badgeSlot);

	if (row.badge === "due_today" && row.reasonTag) {
		titleLine.appendChild(
			createEl("span", {
				className: "ep-reason-pill",
				text: PRACTICE_REASON_LABELS[row.reasonTag],
			}),
		);
	}

	info.appendChild(titleLine);

	// Technikai FSRS részletek kizárólag összecsukott részletekben (alapnézetben 0 nyers FSRS szám!)
	if (row.projection.reps > 0) {
		const details = createEl("details", { className: "ep-tech-details" });
		details.appendChild(createEl("summary", { className: "ep-tech-summary", text: "Részletek" }));
		details.appendChild(createEl("div", { className: "ep-muted ep-small ep-mono", text: row.tooltip }));
		info.appendChild(details);
	}

	el.appendChild(info);

	const actionSlot = createEl("span", { className: "ep-hero-row-action" });
	const isLaunching = callbacks.launchingKeys.has(row.targetKey);
	ctx.ui.mountButton(
		actionSlot,
		{
			label: isLaunching ? "Indítás..." : "Gyakorlás",
			icon: STATIC_TARGET_SVG,
			variant: variant === "primary" ? "default" : "outline",
			size: "sm",
			disabled: isLaunching,
			title: "1-témás célzott gyakorlás indítása",
			onClick: () => callbacks.onLaunchSmart(row.target, "practice", row.targetKey),
		},
		{ signal },
	);
	el.appendChild(actionSlot);

	return el;
}

function renderNewMaterialRow(
	ctx: PluginFrontendContext,
	row: NewMaterialRow,
	signal: AbortSignal,
	callbacks: TodayViewCallbacks,
): HTMLElement {
	const el = createEl("div", { className: "ep-compact-row" });
	el.style.borderLeftColor = row.containerColor;

	const info = createEl("div", { className: "ep-compact-row-info" });
	const dot = createEl("span", { className: "ep-color-dot" });
	dot.style.backgroundColor = row.containerColor;
	info.append(
		dot,
		createEl("span", { className: "ep-course-tag-name ep-small", text: row.containerName }),
		createEl("span", { className: "ep-muted ep-small", text: "·" }),
		createEl("span", { className: "ep-small", text: row.title }),
	);
	el.appendChild(info);

	const btnSlot = createEl("span");
	const isLaunching = callbacks.launchingKeys.has(row.targetKey);
	ctx.ui.mountButton(
		btnSlot,
		{
			label: isLaunching ? "Indítás..." : "Tanulás",
			icon: STATIC_PLAY_SVG,
			variant: "secondary",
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

	// Opcionális, max 1-soros elrejthető AI Stratéga trigger-sáv (ha csúszás / góc aktív)
	const trigger = snap.adaptiveRoadmap?.trigger;
	if (trigger && !trigger.dismissed && callbacks.onOpenRoadmapStrategy) {
		const bar = createEl("div", { className: "ep-strategy-trigger-bar" });
		bar.appendChild(
			createEl("span", {
				className: "ep-small",
				text: `Ütemterv jelzés: ${trigger.reasons.join(" · ")}`,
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

	// 1. Hero kártya — Ma javasolt gyakorlások (1 sor = 1 konkrét téma, max dailyPracticeCap)
	const heroCard = createEl("div", { className: "ep-hero-card" });
	const heroHead = createEl("div", { className: "ep-hero-head" });
	heroHead.appendChild(createEl("h2", { className: "ep-hero-title", text: "Ma javasolt gyakorlások" }));
	if (dash.heroPracticeRows.length > 0) {
		heroHead.appendChild(
			createEl("span", {
				className: "ep-muted ep-small",
				text: `${dash.heroPracticeRows.length} téma kiválasztva`,
			}),
		);
	}
	if (callbacks.onOpenCourseMock) {
		const nearestUpcoming = snap.state.courses
			.map((c) => ({ course: c, metrics: snap.metricsByCourse[c.id] }))
			.filter(
				(item): item is { course: (typeof snap.state.courses)[number]; metrics: NonNullable<(typeof item)["metrics"]> } =>
					Boolean(item.metrics && item.metrics.daysUntilExam >= 0 && item.metrics.totalTopics > 0),
			)
			.sort(
				(a, b) =>
					a.metrics.daysUntilExam - b.metrics.daysUntilExam ||
					a.course.name.localeCompare(b.course.name, "hu"),
			)[0];
		if (nearestUpcoming) {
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
	}
	heroCard.appendChild(heroHead);

	if (dash.triageActive) {
		const hasUpcomingExam = dash.heroPracticeRows.some((r) => r.daysUntilExam !== null && r.daysUntilExam >= 0);
		heroCard.appendChild(
			createEl("p", {
				className: "ep-triage-note ep-muted ep-small",
				text: hasUpcomingExam
					? "Kevés idő maradt a vizsgáig — a legnagyobb nyereséget adó tételeket válogattam mára."
					: "Több tétel is esedékes — a legnagyobb hatásúakat válogattam mára.",
			}),
		);
	}

	if (dash.heroPracticeRows.length === 0) {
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
			heroList.appendChild(renderPracticeRow(ctx, row, signal, callbacks, "primary"));
		}
		heroCard.appendChild(heroList);
	}
	section.appendChild(heroCard);

	// 2. Holnap (friss Teach utáni 1 napos hűlés vagy holnap esedékes — diszkrét másodlagos Gyakorlás gombbal!)
	if (dash.tomorrowRows.length > 0) {
		const tomorrowBox = createEl("details", { className: "ep-subtle-panel" });
		tomorrowBox.appendChild(
			createEl("summary", {
				className: "ep-subtle-summary",
				text: `Holnap esedékes (${dash.tomorrowRows.length}) — bármikor elindítható ma is`,
			}),
		);
		const tList = createEl("div", { className: "ep-hero-list ep-subtle-list" });
		for (const row of dash.tomorrowRows.slice(0, 6)) {
			tList.appendChild(renderPracticeRow(ctx, row, signal, callbacks, "secondary"));
		}
		tomorrowBox.appendChild(tList);
		section.appendChild(tomorrowBox);
	}

	// 3. Kompakt „Új anyag tanulása” (kizárólag unstarted elemek a vizsgakvóta alapján)
	if (dash.newMaterialRows.length > 0) {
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
			list.appendChild(renderNewMaterialRow(ctx, row, signal, callbacks));
		}
		newPanel.appendChild(list);
		section.appendChild(newPanel);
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
