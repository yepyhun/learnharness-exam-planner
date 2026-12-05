import type {
	PluginAction,
	PluginActionContext,
	PluginFrontendContext,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
	MOMENTUM_PAUSED_LABEL,
	MOMENTUM_TIERS,
	formatMultiplier,
	formatPillLabel,
} from "./momentum.ts";
import type { MomentumSnapshot } from "./types.ts";
import { createEl } from "./ui-helpers.ts";

const RING_RADIUS = 6;
const RING_CIRCUMFERENCE = Number((2 * Math.PI * RING_RADIUS).toFixed(2)); // 37.70
const GOLD_ACCENT = "#ca8a04";
const FRICTION_AMBER = "#f59e0b";
const ODOMETER_DURATION_MS = 250;

export interface ProgressRingOptions {
	isGodlike?: boolean;
	isOvercharged?: boolean;
	hasFriction?: boolean;
	paused?: boolean;
}

/**
 * Pure 16x16 bare SVG ring for top-bar action.icon (NO xmlns attribute, matching ui-helpers.ts).
 */
export function buildProgressRingSvg(
	todayRingPct: number,
	accent: string,
	options: ProgressRingOptions = {},
): string {
	const clamped = Math.min(100, Math.max(0, Number.isFinite(todayRingPct) ? Math.round(todayRingPct) : 0));
	const dashOffset = Number((RING_CIRCUMFERENCE * (1 - clamped / 100)).toFixed(2));
	const strokeColor = options.paused
		? "var(--muted-foreground)"
		: options.isGodlike || options.isOvercharged
			? GOLD_ACCENT
			: accent;
	const frictionDot = options.hasFriction
		? `<circle cx="13.5" cy="2.5" r="2" fill="${FRICTION_AMBER}"/>`
		: "";
	return (
		`<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">` +
		`<circle cx="8" cy="8" r="${RING_RADIUS}" stroke="currentColor" stroke-opacity="0.22" stroke-width="2"/>` +
		`<circle cx="8" cy="8" r="${RING_RADIUS}" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" ` +
		`stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="${dashOffset}" transform="rotate(-90 8 8)"/>` +
		frictionDot +
		`</svg>`
	);
}

export function prefersReducedMotion(): boolean {
	try {
		return (
			typeof globalThis.matchMedia === "function" &&
			globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
		);
	} catch {
		return false;
	}
}

/**
 * Opt-in ~220ms synthesized WebAudio 2-note chime (0 audio files, fail-silent when AudioContext missing).
 */
export function playMomentumChime(kind: "godlike" | "overcharge" = "overcharge"): boolean {
	try {
		const g = globalThis as unknown as {
			AudioContext?: new () => AudioContext;
			webkitAudioContext?: new () => AudioContext;
		};
		const AudioCtor = g.AudioContext ?? g.webkitAudioContext;
		if (typeof AudioCtor !== "function") return false;
		const audioCtx = new AudioCtor();
		const now = audioCtx.currentTime;
		const notes = kind === "godlike" ? [880, 1318.5] : [784, 1046.5];

		for (let i = 0; i < notes.length; i += 1) {
			const osc = audioCtx.createOscillator();
			const gain = audioCtx.createGain();
			const start = now + i * 0.085;
			const end = start + 0.135;
			osc.type = "triangle";
			osc.frequency.setValueAtTime(notes[i]!, start);
			gain.gain.setValueAtTime(0.0001, start);
			gain.gain.exponentialRampToValueAtTime(0.06, start + 0.018);
			gain.gain.exponentialRampToValueAtTime(0.0001, end);
			osc.connect(gain);
			gain.connect(audioCtx.destination);
			osc.start(start);
			osc.stop(end + 0.01);
		}

		const closeTimer = setTimeout(() => {
			try {
				void audioCtx.close?.();
			} catch {
				// fail-silent
			}
		}, 320);
		(closeTimer as { unref?: () => void }).unref?.();
		return true;
	} catch {
		return false;
	}
}

function animateMultiplierOdometer(
	el: HTMLElement,
	fromVal: number,
	toVal: number,
	signal: AbortSignal,
): void {
	const finalText = formatMultiplier(toVal);
	if (
		prefersReducedMotion() ||
		typeof globalThis.requestAnimationFrame !== "function" ||
		Math.abs(toVal - fromVal) < 0.01
	) {
		el.textContent = finalText;
		return;
	}

	const startTs = typeof performance !== "undefined" ? performance.now() : Date.now();
	let rafId = 0;

	const stop = () => {
		if (rafId && typeof globalThis.cancelAnimationFrame === "function") {
			globalThis.cancelAnimationFrame(rafId);
			rafId = 0;
		}
	};
	signal.addEventListener("abort", stop, { once: true });

	const step = (nowTs: number) => {
		if (signal.aborted) return;
		const elapsed = Math.max(0, nowTs - startTs);
		const t = Math.min(1, elapsed / ODOMETER_DURATION_MS);
		const eased = 1 - Math.pow(1 - t, 3);
		const current = fromVal + (toVal - fromVal) * eased;
		el.textContent = formatMultiplier(current);
		if (t < 1) {
			rafId = globalThis.requestAnimationFrame(step);
		} else {
			el.textContent = finalText;
			signal.removeEventListener("abort", stop);
		}
	};

	rafId = globalThis.requestAnimationFrame(step);
}

function formatHuDecimal1(value: number): string {
	return (Number.isFinite(value) ? value : 0).toFixed(1).replace(".", ",");
}

function formatHuCheckCount(value: number): string {
	const rounded = Math.round(value * 100) / 100;
	if (Number.isInteger(rounded)) return String(rounded);
	return rounded.toFixed(1).replace(".", ",");
}

export function formatExamReadinessLine(snap: Pick<MomentumSnapshot, "examReadinessPct" | "todayDeltaPct">): string | null {
	if (snap.examReadinessPct === null || snap.todayDeltaPct === null) return null;
	return `Vizsgakészültség: ${snap.examReadinessPct}% (+${formatHuDecimal1(snap.todayDeltaPct)}% ma)`;
}

function createStreakBadge(cleanStreak: number): HTMLElement | null {
	if (cleanStreak < 2) return null;
	let tierClass = "ep-mom-streak";
	if (cleanStreak >= 10) {
		tierClass += " ep-mom-streak-m10";
	} else if (cleanStreak >= 5) {
		tierClass += " ep-mom-streak-m5";
	}
	return createEl("span", {
		className: tierClass,
		text: `${cleanStreak}× tiszta sorozat`,
	});
}

function buildTodayBarElement(
	snap: MomentumSnapshot,
	options: { waveHighlight?: boolean; compact?: boolean } = {},
): HTMLElement {
	const isGodlike = !snap.paused && snap.tier.id === "godlike";
	const barAccent = snap.paused
		? "var(--muted-foreground)"
		: isGodlike || snap.isOvercharged
			? GOLD_ACCENT
			: snap.tier.accent;

	const trackClasses = ["ep-mom-bar-track"];
	if (options.compact) trackClasses.push("ep-mom-bar-track-compact");
	if (snap.isOvercharged) trackClasses.push("ep-mom-bar-overcharge");
	if (options.waveHighlight) trackClasses.push("ep-mom-bar-wave");

	const track = createEl("div", {
		className: trackClasses.join(" "),
		attrs: {
			role: "progressbar",
			"aria-valuemin": "0",
			"aria-valuemax": "100",
			"aria-valuenow": String(snap.todayRingPct),
			"aria-label": `Mai cél haladás: ${snap.todayProgressPct}%`,
		},
	});

	const fillClasses = ["ep-mom-bar-fill"];
	if (isGodlike) fillClasses.push("ep-mom-bar-godlike");
	if (snap.isOvercharged) fillClasses.push("ep-mom-bar-fill-overcharge");

	const fill = createEl("div", { className: fillClasses.join(" ") });
	fill.style.width = `${snap.todayRingPct}%`;
	fill.style.backgroundColor = barAccent;
	track.appendChild(fill);
	return track;
}

export function isMomentumSnapshot(data: unknown): data is MomentumSnapshot {
	if (!data || typeof data !== "object" || Array.isArray(data)) return false;
	const d = data as Record<string, unknown>;
	return (
		typeof d.studyDay === "string" &&
		typeof d.pillLabel === "string" &&
		typeof d.todayProgressPct === "number" &&
		typeof d.pacePct === "number" &&
		typeof d.tier === "object" &&
		d.tier !== null
	);
}

export function resolveActiveChatId(
	ctx: PluginFrontendContext,
	actionCtx?: PluginActionContext,
): string | null {
	if (actionCtx && actionCtx.surface === "session" && typeof actionCtx.sessionId === "string" && actionCtx.sessionId.trim()) {
		return actionCtx.sessionId.trim();
	}
	try {
		const pathname = typeof ctx.app?.pathname === "function" ? ctx.app.pathname() : "";
		const match = pathname.match(/\/chat\/([^/?#]+)/);
		if (match && match[1]) {
			return decodeURIComponent(match[1]);
		}
	} catch {
		// ignore pathname read errors
	}
	return null;
}

/**
 * Compact 1-row Momentum bar mounted inside the Planner "Ma" tab (`renderTodayView`).
 * Pure DOM (createEl/textContent only, 0 emojis, tabular-nums, theme-native tokens).
 */
export function renderMomentumCompactBar(snap: MomentumSnapshot): HTMLElement {
	const isGodlike = !snap.paused && snap.tier.id === "godlike";
	const wrapper = createEl("div", {
		className: `ep-mom-today-bar${isGodlike ? " ep-mom-today-bar-godlike" : ""}${snap.isOvercharged ? " ep-mom-today-bar-overcharge" : ""}`,
		attrs: { "data-ep-momentum-bar": "true" },
	});

	const mainRow = createEl("div", { className: "ep-mom-today-row" });

	const left = createEl("div", { className: "ep-mom-today-left" });
	left.appendChild(createEl("span", { className: "ep-mom-micro-label", text: "MAI TEMPÓ" }));
	const multEl = createEl("span", {
		className: `ep-mom-today-mult ep-tabular${isGodlike ? " ep-mom-godlike-text" : ""}`,
		text: snap.paused ? MOMENTUM_PAUSED_LABEL : formatMultiplier(snap.paceMultiplier),
	});
	multEl.style.color = snap.paused ? "var(--muted-foreground)" : snap.tier.accent;
	left.appendChild(multEl);

	const tierBadge = createEl("span", {
		className: "ep-mom-tier-badge",
		text: snap.paused ? MOMENTUM_PAUSED_LABEL : snap.tier.fullLabel,
	});
	tierBadge.style.color = snap.paused ? "var(--muted-foreground)" : snap.tier.accent;
	tierBadge.style.borderColor = snap.paused ? "var(--border)" : snap.tier.accent;
	left.appendChild(tierBadge);

	const streakBadge = createStreakBadge(snap.cleanStreak);
	if (streakBadge) left.appendChild(streakBadge);
	mainRow.appendChild(left);

	const center = createEl("div", { className: "ep-mom-today-center" });
	const pctRow = createEl("div", { className: "ep-mom-today-pct-row" });
	pctRow.appendChild(
		createEl("span", {
			className: `ep-mom-today-pct ep-tabular${snap.isOvercharged ? " ep-mom-bonus-text" : ""}`,
			text: snap.isOvercharged ? `${snap.todayProgressPct}% · Bónusz` : `${snap.todayProgressPct}%`,
		}),
	);
	pctRow.appendChild(
		createEl("span", {
			className: "ep-muted ep-small ep-tabular",
			text: `${Math.round(snap.activeMinutes)} / ${snap.todayTargetMinutes} p`,
		}),
	);
	center.append(pctRow, buildTodayBarElement(snap, { compact: true }));
	mainRow.appendChild(center);

	const readinessText = formatExamReadinessLine(snap);
	if (readinessText) {
		mainRow.appendChild(
			createEl("div", {
				className: "ep-mom-today-readiness ep-muted ep-small ep-tabular",
				text: readinessText,
			}),
		);
	}

	wrapper.appendChild(mainRow);

	if (snap.helperFriction.active && snap.helperFriction.message) {
		wrapper.appendChild(
			createEl("div", {
				className: "ep-mom-friction-line",
				text: snap.helperFriction.message,
			}),
		);
	}

	return wrapper;
}

function createInitialPlaceholderSnapshot(): MomentumSnapshot {
	return {
		studyDay: "",
		computedAtMs: Date.now(),
		activeChatId: null,
		paused: false,
		soundEnabled: false,
		isWarmup: true,
		hasActiveExams: false,
		activeMinutes: 0,
		todayTargetMinutes: 90,
		todayProgressTEU: 0,
		todayTargetTEU: 1.5,
		todayProgressPct: 0,
		todayRingPct: 0,
		isOvercharged: false,
		activeVelocity: 0,
		baselineVelocity: 1.33,
		requiredExamVelocity: null,
		historicalVelocity: 1.33,
		vsPersonalPct: null,
		checkAccuracyFactor: 1.0,
		passedChecks: 0,
		totalChecks: 0,
		cleanStreak: 0,
		paceMultiplier: 1.0,
		pacePct: 100,
		tier: MOMENTUM_TIERS.normal,
		pillLabel: formatPillLabel(0, 1.0, 100, false),
		examReadinessPct: null,
		todayDeltaPct: null,
		helperFriction: { active: false, minutes: 0, message: null },
	};
}

export interface MomentumTopBarController {
	dispose: () => void;
	getLatestSnapshot: () => MomentumSnapshot;
}

export function registerMomentumTopBar(ctx: PluginFrontendContext): MomentumTopBarController {
	let currentSnapshot: MomentumSnapshot = createInitialPlaceholderSnapshot();
	let hasHydrated = false;
	let openDialogHandle: PluginWidgetHandle<unknown> | null = null;
	let openDialogContainer: HTMLElement | null = null;
	let openDialogSignal: AbortSignal | null = null;
	let openDialogRenderAbort: AbortController | null = null;
	let activeDialogChatId: string | null = null;
	let actionBusy = false;
	let pendingWaveHighlight = false;
	let pendingOdometerFrom: number | null = null;

	const pillAction: PluginAction = {
		id: "exam-planner-momentum",
		name: currentSnapshot.pillLabel,
		icon: buildProgressRingSvg(currentSnapshot.todayRingPct, currentSnapshot.tier.accent),
		run: (actionCtx) => {
			openPopover(actionCtx);
		},
	};

	const unregisterAction = ctx.registerAction(pillAction);
	const unregisterPlacement = ctx.placeAction({
		id: "exam-planner-momentum-top-bar",
		actionId: "exam-planner-momentum",
		location: "top-bar",
		sessions: ["teaching", "practice"],
	});

	function updatePillChrome(snap: MomentumSnapshot): void {
		pillAction.name = snap.pillLabel;
		pillAction.icon = buildProgressRingSvg(snap.todayRingPct, snap.tier.accent, {
			isGodlike: !snap.paused && snap.tier.id === "godlike",
			isOvercharged: snap.isOvercharged,
			hasFriction: snap.helperFriction.active,
			paused: snap.paused,
		});
		ctx.refreshActions();
	}

	function renderPopoverContent(animateHero: boolean): void {
		if (!openDialogContainer || !openDialogSignal || openDialogSignal.aborted) return;
		openDialogRenderAbort?.abort();
		openDialogRenderAbort = new AbortController();
		const renderSignal = openDialogRenderAbort.signal;

		const snap = currentSnapshot;
		const isGodlike = !snap.paused && snap.tier.id === "godlike";
		const root = createEl("div", {
			className: "ep-mom-dialog",
			attrs: { "data-ep-momentum-popover": "true" },
		});

		// 1. Hero Section (ONE hero: multiplier + tier badge + Today-only bar)
		const hero = createEl("div", { className: "ep-mom-hero" });
		const labelRow = createEl("div", { className: "ep-mom-label-row" });
		labelRow.appendChild(
			createEl("span", {
				className: "ep-mom-micro-label",
				text: snap.paused ? "NAPI TEMPÓ · SZÜNET" : "NAPI TEMPÓ",
			}),
		);
		const streakEl = createStreakBadge(snap.cleanStreak);
		if (streakEl) labelRow.appendChild(streakEl);
		hero.appendChild(labelRow);

		const heroRow = createEl("div", { className: "ep-mom-hero-row" });
		const multEl = createEl("span", {
			className: `ep-mom-hero-mult ep-tabular${isGodlike ? " ep-mom-godlike-text" : ""}`,
			text: snap.paused ? MOMENTUM_PAUSED_LABEL : formatMultiplier(snap.paceMultiplier),
			attrs: { "data-ep-momentum-multiplier": "true" },
		});
		multEl.style.color = snap.paused ? "var(--muted-foreground)" : snap.tier.accent;
		heroRow.appendChild(multEl);

		const tierBadge = createEl("span", {
			className: `ep-mom-tier-badge ep-mom-tier-badge-lg${isGodlike ? " ep-mom-tier-godlike" : ""}`,
			text: snap.paused ? MOMENTUM_PAUSED_LABEL : snap.tier.fullLabel,
			attrs: { "data-ep-momentum-tier": snap.tier.id },
		});
		tierBadge.style.color = snap.paused ? "var(--muted-foreground)" : snap.tier.accent;
		tierBadge.style.borderColor = snap.paused ? "var(--border)" : snap.tier.accent;
		heroRow.appendChild(tierBadge);
		hero.appendChild(heroRow);

		if (!snap.paused && (animateHero || pendingOdometerFrom !== null)) {
			const startVal = pendingOdometerFrom ?? Math.max(0, snap.paceMultiplier - 0.35);
			pendingOdometerFrom = null;
			animateMultiplierOdometer(multEl, startVal, snap.paceMultiplier, renderSignal);
		}

		// Today-only progress bar
		const barBlock = createEl("div", { className: "ep-mom-bar-block" });
		const barHead = createEl("div", { className: "ep-mom-bar-head" });
		barHead.appendChild(createEl("span", { className: "ep-mom-micro-label", text: "MAI CÉL" }));

		const barStat = createEl("span", { className: "ep-mom-bar-stat ep-tabular" });
		barStat.appendChild(
			createEl("span", {
				className: snap.isOvercharged ? "ep-mom-bonus-text" : "",
				text: snap.isOvercharged ? `${snap.todayProgressPct}% · Bónusz` : `${snap.todayProgressPct}%`,
				attrs: { "data-ep-momentum-today-pct": "true" },
			}),
		);
		barStat.appendChild(
			createEl("span", {
				className: "ep-muted ep-small",
				text: ` · ${Math.round(snap.activeMinutes)} / ${snap.todayTargetMinutes} p`,
			}),
		);
		barHead.appendChild(barStat);
		barBlock.append(barHead, buildTodayBarElement(snap, { waveHighlight: pendingWaveHighlight }));
		pendingWaveHighlight = false;

		if (snap.isWarmup) {
			barBlock.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text: "Bemelegítés — az első tanulási blokk után indul az élő tempómérés.",
				}),
			);
		}
		hero.appendChild(barBlock);
		root.appendChild(hero);

		// 2. Subordinated Secondary Metrics (flat hairline layout, zero card-in-card soup)
		const metaLines: HTMLElement[] = [];
		const readinessLine = formatExamReadinessLine(snap);
		if (readinessLine) {
			metaLines.push(
				createEl("div", {
					className: "ep-mom-meta-line ep-tabular",
					text: readinessLine,
					attrs: { "data-ep-momentum-readiness": "true" },
				}),
			);
		}
		if (snap.vsPersonalPct !== null && !snap.isWarmup) {
			const sign = snap.vsPersonalPct >= 0 ? "+" : "";
			metaLines.push(
				createEl("div", {
					className: "ep-mom-meta-line ep-muted ep-tabular",
					text: `Saját átlagodhoz képest: ${sign}${snap.vsPersonalPct}%`,
				}),
			);
		}
		if (snap.totalChecks > 0) {
			metaLines.push(
				createEl("div", {
					className: "ep-mom-meta-line ep-muted ep-small ep-tabular",
					text: `Ellenőrzések ma: ${formatHuCheckCount(snap.passedChecks)}/${snap.totalChecks}`,
				}),
			);
		}
		if (snap.helperFriction.active && snap.helperFriction.message) {
			metaLines.push(
				createEl("div", {
					className: "ep-mom-friction-line",
					text: snap.helperFriction.message,
					attrs: { "data-ep-momentum-friction": "true" },
				}),
			);
		}

		if (metaLines.length > 0) {
			root.appendChild(createEl("hr", { className: "ep-mom-divider" }));
			const metaList = createEl("div", { className: "ep-mom-meta-list" });
			for (const line of metaLines) metaList.appendChild(line);
			root.appendChild(metaList);
		}

		// 3. Actions Footer
		root.appendChild(createEl("hr", { className: "ep-mom-divider" }));
		const actions = createEl("div", { className: "ep-mom-actions" });
		const pauseSlot = createEl("span");
		const soundSlot = createEl("span");
		const plannerSlot = createEl("span");
		actions.append(pauseSlot, soundSlot, plannerSlot);

		ctx.ui.mountButton(
			pauseSlot,
			{
				label: snap.paused ? "Folytatás" : `${MOMENTUM_PAUSED_LABEL} / Pihenő`,
				variant: snap.paused ? "default" : "secondary",
				size: "sm",
				disabled: actionBusy,
				onClick: () => {
					void runMomentumUpdate({
						action: "toggle-pause",
						activeChatId: activeDialogChatId ?? snap.activeChatId,
					});
				},
			},
			{ signal: renderSignal },
		);

		ctx.ui.mountButton(
			soundSlot,
			{
				label: snap.soundEnabled ? "Hang: Be" : "Hang: Ki",
				variant: "outline",
				size: "sm",
				disabled: actionBusy,
				title: "Rövid hangjelzés napi 100% vagy GODLIKE elérésekor",
				onClick: () => {
					void runMomentumUpdate({
						action: "set-sound",
						soundEnabled: !snap.soundEnabled,
						activeChatId: activeDialogChatId ?? snap.activeChatId,
					});
				},
			},
			{ signal: renderSignal },
		);

		ctx.ui.mountButton(
			plannerSlot,
			{
				label: "Vizsgatervező",
				variant: "ghost",
				size: "sm",
				onClick: () => {
					closePopover();
					ctx.app.openView("planner");
				},
			},
			{ signal: renderSignal },
		);

		root.appendChild(actions);
		openDialogContainer.replaceChildren(root);
	}

	function closePopover(): void {
		openDialogRenderAbort?.abort();
		openDialogRenderAbort = null;
		const handle = openDialogHandle;
		openDialogHandle = null;
		openDialogContainer = null;
		openDialogSignal = null;
		activeDialogChatId = null;
		handle?.dispose();
	}

	function applySnapshot(next: MomentumSnapshot): void {
		const prev = currentSnapshot;
		if (hasHydrated) {
			const crossedGodlike = prev.tier.id !== "godlike" && next.tier.id === "godlike" && !next.paused;
			const crossedOvercharge = prev.todayProgressPct < 100 && next.todayProgressPct >= 100;
			if (crossedGodlike) {
				pendingOdometerFrom = prev.paceMultiplier;
				if (next.soundEnabled) playMomentumChime("godlike");
			} else if (crossedOvercharge) {
				pendingWaveHighlight = true;
				if (next.soundEnabled) playMomentumChime("overcharge");
			}
		}
		hasHydrated = true;
		currentSnapshot = next;
		updatePillChrome(next);
		if (openDialogContainer && openDialogSignal && !openDialogSignal.aborted) {
			renderPopoverContent(false);
		}
	}

	async function hydrate(explicitChatId?: string | null): Promise<void> {
		if (ctx.signal.aborted) return;
		const chatId = explicitChatId !== undefined ? explicitChatId : resolveActiveChatId(ctx);
		try {
			const snap = await ctx.call<MomentumSnapshot>("get-momentum", { activeChatId: chatId });
			if (ctx.signal.aborted) return;
			if (isMomentumSnapshot(snap)) {
				applySnapshot(snap);
			}
		} catch {
			// Fail-silent when backend is reloading or unavailable
		}
	}

	async function runMomentumUpdate(payload: Record<string, unknown>): Promise<void> {
		if (actionBusy || ctx.signal.aborted) return;
		actionBusy = true;
		if (openDialogContainer) renderPopoverContent(false);
		try {
			const snap = await ctx.call<MomentumSnapshot>("update-momentum-state", payload);
			if (ctx.signal.aborted) return;
			if (isMomentumSnapshot(snap)) {
				applySnapshot(snap);
			}
		} catch {
			// Ignore transient RPC error; next resync will recover
		} finally {
			actionBusy = false;
			if (openDialogContainer && openDialogSignal && !openDialogSignal.aborted) {
				renderPopoverContent(false);
			}
		}
	}

	function openPopover(actionCtx?: PluginActionContext): void {
		if (ctx.signal.aborted) return;
		if (openDialogHandle) {
			closePopover();
		}
		activeDialogChatId = resolveActiveChatId(ctx, actionCtx);
		openDialogHandle = ctx.ui.openDialog(
			{
				title: "Napi tempó és haladás",
				content: (container, dialogSignal) => {
					openDialogContainer = container;
					openDialogSignal = dialogSignal;
					dialogSignal.addEventListener(
						"abort",
						() => {
							openDialogRenderAbort?.abort();
							openDialogRenderAbort = null;
							openDialogContainer = null;
							openDialogSignal = null;
							openDialogHandle = null;
							activeDialogChatId = null;
						},
						{ once: true },
					);
					renderPopoverContent(true);
				},
				onClose: () => {
					openDialogRenderAbort?.abort();
					openDialogRenderAbort = null;
					openDialogContainer = null;
					openDialogSignal = null;
					openDialogHandle = null;
					activeDialogChatId = null;
				},
			},
			{ signal: ctx.signal },
		);
		void hydrate(activeDialogChatId);
	}

	const unsubNotif = ctx.onNotification((event) => {
		if (ctx.signal.aborted) return;
		if (event.topic === "momentum-updated" && isMomentumSnapshot(event.data)) {
			applySnapshot(event.data);
		}
	});

	const unsubResync = ctx.onResync(() => {
		void hydrate();
	});

	void hydrate();

	const dispose = () => {
		closePopover();
		unsubResync();
		unsubNotif();
		unregisterPlacement();
		unregisterAction();
	};

	return {
		dispose,
		getLatestSnapshot: () => currentSnapshot,
	};
}
