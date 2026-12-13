import type { PluginFrontendContext } from "learnharness-plugin-api";
import { buildClientWhatIfInputs, simulateMultiExamRoadmap } from "./adaptive-roadmap.ts";
import { addCalendarDays } from "./fsrs-practice.ts";
import { diffCalendarDays, parseCalendarDate } from "./planner.ts";
import type {
	AdaptiveRoadmapSnapshot,
	PlannerSnapshot,
	PracticeTarget,
	RoadmapExamProjection,
	RoadmapTopicItem,
	StrategyPlanPreview,
} from "./types.ts";
import {
	STATIC_PLAY_SVG,
	STATIC_PLUS_SVG,
	STATIC_SPARKLES_SVG,
	STATIC_TARGET_SVG,
	createEl,
	formatDaysUntilExam,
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
}

function formatGpsBadge(ex: RoadmapExamProjection): { text: string; color: string } {
	if (ex.status === "done") {
		return { text: "Kész", color: "var(--lh-success, #22c55e)" };
	}
	if (ex.status === "expired") {
		return { text: "Lejárt", color: "var(--muted-foreground)" };
	}
	if (ex.marginDays === null) {
		return { text: "Ütemterv", color: "var(--muted-foreground)" };
	}
	if (ex.marginDays >= 2) {
		return { text: `+${ex.marginDays} nap puffer`, color: "var(--lh-success, #22c55e)" };
	}
	if (ex.marginDays >= 0) {
		return { text: "Szoros", color: "var(--lh-warning, #f59e0b)" };
	}
	const delay = Math.abs(ex.marginDays);
	const extra = ex.extraMinutesPerDayNeeded > 0 ? ` · +${ex.extraMinutesPerDayNeeded} perc/nap` : "";
	return { text: `${delay} nap csúszás${extra}`, color: "var(--lh-warning, #f59e0b)" };
}

function clampPct(v: number): number {
	return Math.max(0, Math.min(100, v));
}

export function renderRoadmapView(
	ctx: PluginFrontendContext,
	snap: PlannerSnapshot,
	viewState: RoadmapViewState,
	signal: AbortSignal,
	callbacks: RoadmapViewCallbacks,
): HTMLElement {
	const section = createEl("section", { className: "ep-section ep-roadmap-view" });
	const baseRoadmap = snap.adaptiveRoadmap;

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
		Math.min(240, Math.round(baseRoadmap.calibration.effectiveActiveDayMinutes / 5) * 5),
	);
	let currentWhatIfMinutes: number | null = viewState.whatIfMinutes;
	let currentSelectedId: string | null = viewState.selectedContainerId;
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
	const formatWhatIfLabelText = (mins: number | null): string => {
		const shown = mins ?? sliderDefaultMins;
		return `Mi lenne, ha…? Aktív napi idő: ${shown} perc${mins !== null ? " (szimuláció)" : ""}`;
	};
	const formatCapacityText = (rm: AdaptiveRoadmapSnapshot): string => {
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
		const paceLabel = minVal === maxVal ? `${minVal} perc/tétel` : `${minVal}–${maxVal} perc/tétel`;
		return `Kapacitás: ${rm.totalDailyCapacityTEU.toFixed(1)} TEU/nap (${paceLabel})`;
	};

	// 1. Stabil felső vezérlősáv (a slider DOM elem NEM pusztul el drag közben!)
	const toolbar = createEl("div", { className: "ep-roadmap-toolbar" });

	const calGroup = createEl("div", { className: "ep-roadmap-cal-group" });
	const calBadgeSlot = createEl("span");
	ctx.ui.mountBadge(
		calBadgeSlot,
		{
			text: baseRoadmap.calibration.calibrationLabel,
			color:
				baseRoadmap.calibration.calibrationLevel === "calibrated"
					? "var(--lh-success, #22c55e)"
					: "var(--muted-foreground)",
		},
		{ signal },
	);
	const capacityReadout = createEl("span", {
		className: "ep-muted ep-small",
		text: formatCapacityText(initialActiveRoadmap),
		title: "1 TEU = 1 átlagos tételnyi tanulási munka (az AI Stratéga vagy az elakadás alapján nehezebb tételek 1,5–3,0 TEU-t érnek).",
	});
	calGroup.append(calBadgeSlot, capacityReadout);
	toolbar.appendChild(calGroup);

	// 0-tokenes „Mi lenne, ha…?” csúszka (stabil DOM node!)
	const whatIfBox = createEl("div", { className: "ep-whatif-box" });
	const whatIfLabel = createEl("label", {
		className: "ep-small ep-whatif-label",
		text: formatWhatIfLabelText(currentWhatIfMinutes),
	});
	const slider = createEl("input", {
		className: "ep-whatif-slider",
		attrs: {
			type: "range",
			min: "45",
			max: "240",
			step: "5",
			"aria-label": "Mi lenne, ha napi aktív tanulási idő (perc)",
		},
	});
	slider.value = String(currentWhatIfMinutes ?? sliderDefaultMins);

	const resetWhatIfSlot = createEl("span");
	resetWhatIfSlot.hidden = currentWhatIfMinutes === null;
	ctx.ui.mountButton(
		resetWhatIfSlot,
		{
			label: "Alap tempó",
			variant: "ghost",
			size: "xs",
			onClick: () => applyWhatIfMinutes(null),
		},
		{ signal },
	);

	whatIfBox.append(whatIfLabel, slider, resetWhatIfSlot);
	toolbar.appendChild(whatIfBox);

	const strategyActions = createEl("div", { className: "ep-action-group" });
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
	toolbar.appendChild(strategyActions);
	section.appendChild(toolbar);

	// 2. Elfogadott AI Stratéga összefoglaló (ha van aktív overlay és nincs nyitott előnézet)
	if (hasAppliedOverlay && !viewState.strategyPreview && baseRoadmap.appliedOverlay) {
		const appliedBox = createEl("div", { className: "ep-strategy-applied-bar" });
		appliedBox.appendChild(
			createEl("div", {
				className: "ep-small",
				text: `Aktív AI súlyozás (${Object.keys(baseRoadmap.appliedOverlay.effortWeights).length} tétel): ${baseRoadmap.appliedOverlay.summaryHu}`,
			}),
		);
		if (baseRoadmap.appliedOverlay.triageAdvice) {
			appliedBox.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text: baseRoadmap.appliedOverlay.triageAdvice,
				}),
			);
		}
		section.appendChild(appliedBox);
	}

	// 3. AI Stratéga előnézet panel (csak generáláskor nyílik ki)
	if (viewState.strategyPreview) {
		const prev = viewState.strategyPreview;
		const previewCard = createEl("div", { className: "ep-strategy-preview" });
		const previewHead = createEl("div", { className: "ep-hero-head" });
		previewHead.append(
			createEl("h3", { className: "ep-sub-title", text: "AI Stratéga előnézet (még nincs elmentve)" }),
			createEl("span", { className: "ep-muted ep-small", text: prev.modelUsed }),
		);
		previewCard.appendChild(previewHead);
		previewCard.appendChild(createEl("p", { className: "ep-small", text: prev.summaryHu }));

		if (prev.triageAdvice) {
			previewCard.appendChild(
				createEl("div", {
					className: "ep-triage-note ep-small",
					text: prev.triageAdvice,
				}),
			);
		}

		if (prev.etaDiffs.length > 0) {
			const diffTable = createEl("div", { className: "ep-eta-diff-table" });
			for (const row of prev.etaDiffs) {
				const tr = createEl("div", { className: "ep-eta-diff-row ep-small" });
				const dot = createEl("span", { className: "ep-color-dot" });
				dot.style.backgroundColor = row.containerColor;
				tr.append(
					dot,
					createEl("strong", { text: row.containerName }),
					createEl("span", {
						className: "ep-muted",
						text: `Előtte: ${row.beforeEtaDate ?? "—"} → Utána: ${row.afterEtaDate ?? "—"} (vizsga: ${row.examDate})`,
					}),
				);
				diffTable.appendChild(tr);
			}
			previewCard.appendChild(diffTable);
		}

		if (prev.weightProposals.length > 0) {
			const weightsList = createEl("ul", { className: "ep-weight-proposal-list" });
			for (const wp of prev.weightProposals.slice(0, 12)) {
				weightsList.appendChild(
					createEl("li", {
						className: "ep-small",
						text: `${wp.containerName ? `${wp.containerName} · ` : ""}${wp.title}: ${wp.currentWeight}× → ${wp.proposedWeight}× (${wp.reason})`,
					}),
				);
			}
			previewCard.appendChild(weightsList);
		}

		const previewBtns = createEl("div", { className: "ep-action-group" });
		const acceptSlot = createEl("span");
		const rejectSlot = createEl("span");
		previewBtns.append(acceptSlot, rejectSlot);
		ctx.ui.mountButton(
			acceptSlot,
			{
				label: viewState.applyingStrategy ? "Mentés..." : "Elfogadás",
				variant: "default",
				size: "sm",
				disabled: viewState.applyingStrategy,
				onClick: () => callbacks.onApplyStrategy(prev),
			},
			{ signal },
		);
		ctx.ui.mountButton(
			rejectSlot,
			{
				label: "Elvetés",
				variant: "ghost",
				size: "sm",
				disabled: viewState.applyingStrategy,
				onClick: callbacks.onDismissPreview,
			},
			{ signal },
		);
		previewCard.appendChild(previewBtns);
		section.appendChild(previewCard);
	}

	// 4 & 5. Dinamikus al-konténer (kizárólag ez frissül helyben What-If húzáskor / vizsgaválasztáskor!)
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

		const activeExams = activeRoadmap.exams.filter((e) => e.status !== "expired");
		const maxDaySpan = Math.max(
			7,
			...activeExams.map((ex) => {
				const etaDays = ex.etaDate ? diffCalendarDays(activeRoadmap.todayIso, ex.etaDate) : ex.daysUntilExam;
				return Math.max(ex.daysUntilExam, etaDays);
			}),
		);

		const lanesCard = createEl("div", { className: "ep-gps-lanes-card" });
		const axisHeader = createEl("div", { className: "ep-gps-axis-header ep-muted ep-small" });
		axisHeader.append(
			createEl("span", { text: `Ma (${activeRoadmap.todayIso})` }),
			createEl("span", { text: `Időtengely: ${maxDaySpan} nap` }),
		);
		lanesCard.appendChild(axisHeader);

		const selectedId =
			currentSelectedId && activeExams.some((e) => e.containerId === currentSelectedId)
				? currentSelectedId
				: activeExams[0]!.containerId;

		for (const ex of activeExams) {
			const isSelected = ex.containerId === selectedId;
			const lane = createEl("button", {
				className: `ep-gps-lane${isSelected ? " ep-gps-lane-selected" : ""}`,
				attrs: { type: "button", "aria-pressed": String(isSelected) },
			});
			lane.style.borderLeftColor = ex.containerColor;
			lane.addEventListener(
				"click",
				() => {
					currentSelectedId = ex.containerId;
					callbacks.onSelectContainer(ex.containerId);
					renderDynamicContent(computeActiveRoadmap());
				},
				{ signal: dynSignal },
			);

			const laneHead = createEl("div", { className: "ep-gps-lane-head" });
			const titleLeft = createEl("div", { className: "ep-gps-lane-title" });
			const dot = createEl("span", { className: "ep-color-dot" });
			dot.style.backgroundColor = ex.containerColor;
			titleLeft.append(
				dot,
				createEl("strong", { text: ex.containerName }),
				createEl("span", {
					className: "ep-source-tag",
					text: ex.mode === "auto" ? `auto · ${ex.todayAllocTEU.toFixed(1)} TEU/nap` : `kézi (${ex.dailyTarget}/nap)`,
				}),
			);
			if (ex.sourceKind === "learning-path") {
				titleLeft.appendChild(createEl("span", { className: "ep-source-tag", text: "Learning Path" }));
			}
			laneHead.appendChild(titleLeft);

			const badgeSlot = createEl("span");
			const badge = formatGpsBadge(ex);
			ctx.ui.mountBadge(badgeSlot, { text: badge.text, color: badge.color }, { signal: dynSignal });
			laneHead.appendChild(badgeSlot);
			lane.appendChild(laneHead);

			const track = createEl("div", { className: "ep-gps-track" });
			const examPosPct = clampPct((ex.daysUntilExam / maxDaySpan) * 100);
			const bufferStartDays = Math.max(0, ex.daysUntilExam - ex.bufferDays);
			const bufferStartPct = clampPct((bufferStartDays / maxDaySpan) * 100);
			const bufferWidthPct = Math.max(0, examPosPct - bufferStartPct);

			if (bufferWidthPct > 0) {
				const bufZone = createEl("div", {
					className: "ep-gps-buffer-zone",
					title: `Ismétlési puffer (${ex.bufferDays} nap)`,
				});
				bufZone.style.left = `${bufferStartPct}%`;
				bufZone.style.width = `${bufferWidthPct}%`;
				track.appendChild(bufZone);
			}

			const progressFill = createEl("div", { className: "ep-gps-progress-fill" });
			progressFill.style.width = `${clampPct((ex.completedPct / 100) * examPosPct)}%`;
			progressFill.style.backgroundColor = ex.containerColor;
			track.appendChild(progressFill);

			const examMarker = createEl("div", {
				className: "ep-gps-exam-marker",
				title: `Vizsga: ${ex.examDate} (${formatDaysUntilExam(ex.daysUntilExam)})`,
			});
			examMarker.style.left = `${examPosPct}%`;
			track.appendChild(examMarker);

			if (ex.etaDate) {
				const etaDays = Math.max(0, diffCalendarDays(activeRoadmap.todayIso, ex.etaDate));
				const etaPct = clampPct((etaDays / maxDaySpan) * 100);
				const etaPin = createEl("div", {
					className: `ep-gps-eta-pin${ex.status === "behind" ? " ep-gps-eta-behind" : ""}`,
					title: `Várható készülés (GPS ETA): ${ex.etaDate}`,
				});
				etaPin.style.left = `${etaPct}%`;
				track.appendChild(etaPin);
			}

			lane.appendChild(track);

			const laneFoot = createEl("div", { className: "ep-gps-lane-foot ep-muted ep-small" });
			const paceSnippet =
				typeof ex.minutesPerTEU === "number" && Number.isFinite(ex.minutesPerTEU) && ex.minutesPerTEU > 0
					? ` · ~${Math.round(ex.minutesPerTEU)} p/tétel${ex.minutesPerTEUIsEstimated ? " (becsült)" : ""}`
					: "";
			laneFoot.append(
				createEl("span", {
					text: `Készültség: ${ex.completedPct}% · Hátralévő: ${ex.remainingWorkTEU.toFixed(1)} TEU${paceSnippet}`,
				}),
				createEl("span", {
					text: `Vizsga: ${ex.examDate} (${formatDaysUntilExam(ex.daysUntilExam)})${ex.etaDate ? ` · ETA: ${ex.etaDate}` : ""}`,
				}),
			);
			lane.appendChild(laneFoot);

			lanesCard.appendChild(lane);
		}

		const selectedExam = activeExams.find((e) => e.containerId === selectedId) ?? activeExams[0]!;
		const detailCard = createEl("div", { className: "ep-roadmap-detail-card" });
		detailCard.appendChild(
			createEl("h3", {
				className: "ep-sub-title",
				text: `${selectedExam.containerName} — fókusz és elakadások`,
			}),
		);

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
		remBox.appendChild(
			createEl("div", {
				className: "ep-small ep-muted",
				text: `Hátralévő témák (${selectedExam.remainingItems.length})`,
			}),
		);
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

			// 1. Ma (N tétel)
			const todayBucket = createEl("div", {
				className: "ep-roadmap-bucket ep-roadmap-bucket-today",
				attrs: { "data-ep-roadmap-bucket": "today" },
			});
			todayBucket.appendChild(
				createEl("div", {
					className: "ep-roadmap-bucket-heading",
					text: `Ma (${buckets.today.length} tétel)`,
				}),
			);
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
		whatIfLabel.textContent = formatWhatIfLabelText(nextMinutes);
		resetWhatIfSlot.hidden = nextMinutes === null;
		const nextRoadmap = computeActiveRoadmap();
		capacityReadout.textContent = formatCapacityText(nextRoadmap);
		callbacks.onChangeWhatIfMinutes(nextMinutes);
		renderDynamicContent(nextRoadmap);
	}

	slider.addEventListener(
		"input",
		() => {
			const val = Number.parseInt(slider.value, 10);
			if (Number.isFinite(val)) {
				applyWhatIfMinutes(val);
			}
		},
		{ signal },
	);

	renderDynamicContent(initialActiveRoadmap);
	return section;
}
