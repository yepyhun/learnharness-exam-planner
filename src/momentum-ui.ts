import type {
	PluginAction,
	PluginActionContext,
	PluginFrontendContext,
	PluginView,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
	MOMENTUM_IDLE_GAP_MS,
	MOMENTUM_MAX_DAILY_ACTIVE_MINUTES,
	MOMENTUM_PAUSED_LABEL,
	MOMENTUM_TIERS,
	formatMultiplier,
	formatPillLabel,
	projectLiveMomentum,
} from "./momentum.ts";
import {
	MAX_MOMENTUM_AWAY_BATCH,
	MAX_MOMENTUM_AWAY_INTERVALS,
	MOMENTUM_AWAY_MIN_MS,
	MOMENTUM_MICRO_GLANCE_MIN_MS,
	type MomentumAwayInterval,
	type MomentumFocusMetrics,
	type MomentumSnapshot,
	type MomentumSoundCue,
	type MomentumTierId,
	type ReadMomentumSoundResult,
} from "./types.ts";
import { createEl } from "./ui-helpers.ts";

export const MOMENTUM_SOUND_COOLDOWN_MS = 120_000;
const RING_RADIUS = 6;
const RING_CIRCUMFERENCE = Number((2 * Math.PI * RING_RADIUS).toFixed(2)); // 37.70
const GOLD_ACCENT = "#ca8a04";
const FRICTION_AMBER = "#f59e0b";
const ODOMETER_DURATION_MS = 250;
const LIVE_PILL_TICK_MS = 30_000;
const POPOVER_CLOCK_TICK_MS = 1_000;
const AWAY_FLUSH_DEBOUNCE_MS = 1_500;
const AWAY_SAFETY_FLUSH_MS = 60_000;
const ROUTE_POLL_FALLBACK_MS = 2_000;
const BOOT_TELEMETRY_DELAY_MS = 1_500;
const STATE_CHANGE_HYDRATE_DEBOUNCE_MS = 80;
const BOOT_ID_STORAGE_KEY = "ep_mom_boot_v1";
const OPAQUE_ID_RE = /^[\x21-\x7e]{1,64}$/;

function generateOpaqueId(): string {
	try {
		if (typeof globalThis.crypto?.randomUUID === "function") {
			return globalThis.crypto.randomUUID();
		}
	} catch {
		// fallback below
	}
	return `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export interface SessionStorageLike {
	getItem: (key: string) => string | null;
	setItem: (key: string, value: string) => void;
}

/**
 * Resolves a tab-scoped bootId from sessionStorage ("ep_mom_boot_v1") so F5 reloads / StrictMode
 * / plugin re-enables in the same tab deduplicate to 1 appOpenCount while new tabs get distinct IDs.
 * Fails silently to a per-activation UUID in Node/sandboxed WebViews where sessionStorage is absent.
 */
export function resolveTabBootId(storage?: SessionStorageLike | null): string {
	const target: SessionStorageLike | null =
		storage !== undefined
			? storage
			: (() => {
					try {
						return typeof globalThis.sessionStorage !== "undefined" ? globalThis.sessionStorage : null;
					} catch {
						return null;
					}
				})();
	if (target) {
		try {
			const existing = target.getItem(BOOT_ID_STORAGE_KEY);
			if (typeof existing === "string" && OPAQUE_ID_RE.test(existing)) {
				return existing;
			}
			const created = generateOpaqueId().slice(0, 64);
			target.setItem(BOOT_ID_STORAGE_KEY, created);
			return created;
		} catch {
			// sessionStorage blocked or quota exceeded -> fallback
		}
	}
	return generateOpaqueId().slice(0, 64);
}

const EMPTY_FOCUS: MomentumFocusMetrics = {
	currentFocusBlockMinutes: 0,
	longestFocusBlockMinutes: 0,
	interruptionCount: 0,
	awayMinutes: 0,
};

export interface SpeedometerTick {
	readonly pace: number;
	readonly deg: number;
	readonly major: boolean;
}

export const SPEEDOMETER_TICKS: readonly SpeedometerTick[] = [
	{ pace: 0, deg: -120, major: false },
	{ pace: 0.6, deg: -48, major: false },
	{ pace: 0.85, deg: -18, major: false },
	{ pace: 1.0, deg: 0, major: true },
	{ pace: 1.2, deg: 20, major: false },
	{ pace: 1.4, deg: 40, major: false },
	{ pace: 2.0, deg: 100, major: false },
];

export interface SpeedometerGaugeGeometry {
	needleDeg: number;
	paceSweepDeg: number;
	hasPaceArc: boolean;
	todayRingPct: number;
	ringDeg: number;
	paceColor: string;
	ringColor: string;
	subCaption: string;
}

function finiteOr(value: number, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clampNum(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

export function computeSpeedometerGaugeGeometry(snap: MomentumSnapshot): SpeedometerGaugeGeometry {
	const m = clampNum(finiteOr(snap.paceMultiplier, 0), 0, 3.0);
	let rawNeedleDeg: number;
	if (m <= 1.0) {
		rawNeedleDeg = -120 + m * 120;
	} else if (m <= 2.0) {
		rawNeedleDeg = (m - 1.0) * 100;
	} else {
		rawNeedleDeg = 100 + (m - 2.0) * 20;
	}
	const needleDeg = Math.round(rawNeedleDeg * 10) / 10 || 0;
	const paceSweepDeg = Math.round((needleDeg + 120) * 10) / 10 || 0;
	const hasPaceArc = !snap.paused && paceSweepDeg > 0.5;
	const todayRingPct = clampNum(Math.round(finiteOr(snap.todayRingPct, 0)), 0, 100);
	const ringDeg = Math.round(todayRingPct * 3.6 * 10) / 10 || 0;
	const isGodlike = !snap.paused && snap.tier.id === "godlike";
	const paceColor = snap.paused
		? "var(--muted-foreground)"
		: isGodlike
			? GOLD_ACCENT
			: snap.tier.accent;
	const ringColor = snap.paused
		? "var(--muted-foreground)"
		: isGodlike || snap.isOvercharged
			? GOLD_ACCENT
			: snap.tier.accent;
	const subCaption = snap.paused
		? "Pihenő"
		: snap.isWarmup
			? "Bemelegítés"
			: `Ma ${snap.todayProgressPct}%`;

	return {
		needleDeg,
		paceSweepDeg,
		hasPaceArc,
		todayRingPct,
		ringDeg,
		paceColor,
		ringColor,
		subCaption,
	};
}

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
		`<line x1="8" y1="0.8" x2="8" y2="2.6" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.2" stroke-linecap="round"/>` +
		`<circle class="ep-mom-ring-arc" cx="8" cy="8" r="${RING_RADIUS}" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" ` +
		`stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="${dashOffset}" transform="rotate(-90 8 8)"/>` +
		frictionDot +
		`</svg>`
	);
}

/**
 * Minimal neutral 16x16 bare SVG hollow ring + center dot for hidden/stealth mode (0 accent, 0 friction dot, no xmlns).
 */
export function buildStealthRingSvg(): string {
	return (
		`<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">` +
		`<circle cx="8" cy="8" r="${RING_RADIUS}" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.6"/>` +
		`<circle cx="8" cy="8" r="1.6" fill="currentColor" fill-opacity="0.55"/>` +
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

const MOMENTUM_TIER_RANK: Readonly<Record<MomentumTierId, number>> = {
	very_behind: 0,
	behind: 1,
	normal: 2,
	accelerated: 3,
	ultra: 4,
	godlike: 5,
};

const CHIME_NOTES_BY_CUE: Readonly<Record<MomentumSoundCue, readonly number[]>> = {
	very_behind: [330, 246.94],
	normal: [523.25, 659.25],
	accelerated: [587.33, 783.99],
	ultra: [659.25, 880, 1174.66],
	godlike: [783.99, 1046.5, 1318.51, 1567.98],
	overcharge: [784, 1046.5, 1318.5],
};

export function selectMomentumSoundCue(
	prev: MomentumSnapshot,
	next: MomentumSnapshot,
): MomentumSoundCue | null {
	if (!next.soundEnabled || next.paused || prev.isWarmup || next.isWarmup) {
		return null;
	}
	if (!prev.isOvercharged && next.isOvercharged) {
		return "overcharge";
	}
	const prevRank = MOMENTUM_TIER_RANK[prev.tier.id];
	const nextRank = MOMENTUM_TIER_RANK[next.tier.id];
	if (nextRank > prevRank) {
		if (
			next.tier.id === "normal" ||
			next.tier.id === "accelerated" ||
			next.tier.id === "ultra" ||
			next.tier.id === "godlike"
		) {
			return next.tier.id;
		}
	}
	if (prev.tier.id !== "very_behind" && next.tier.id === "very_behind") {
		return "very_behind";
	}
	return null;
}

/**
 * Opt-in synthesized WebAudio cue chime (0 audio files, fail-silent when AudioContext missing).
 */
export function playMomentumChime(kind: MomentumSoundCue = "overcharge"): boolean {
	try {
		const g = globalThis as unknown as {
			AudioContext?: new () => AudioContext;
			webkitAudioContext?: new () => AudioContext;
		};
		const AudioCtor = g.AudioContext ?? g.webkitAudioContext;
		if (typeof AudioCtor !== "function") return false;
		const audioCtx = new AudioCtor();
		const now = audioCtx.currentTime;
		const notes = CHIME_NOTES_BY_CUE[kind] ?? CHIME_NOTES_BY_CUE.overcharge;

		const stepSec = notes.length > 2 ? 0.055 : 0.085;
		const noteDurSec = notes.length > 2 ? 0.105 : 0.135;

		for (let i = 0; i < notes.length; i += 1) {
			const osc = audioCtx.createOscillator();
			const gain = audioCtx.createGain();
			const start = now + i * stepSec;
			const end = start + noteDurSec;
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

		const closeAfterMs = Math.ceil(((notes.length - 1) * stepSec + noteDurSec) * 1000) + 80;
		const closeTimer = setTimeout(() => {
			try {
				void Promise.resolve(audioCtx.close?.()).catch(() => undefined);
			} catch {
				// fail-silent
			}
		}, closeAfterMs);
		(closeTimer as { unref?: () => void }).unref?.();
		return true;
	} catch {
		return false;
	}
}

const soundCacheByLoader = new WeakMap<
	(cue: MomentumSoundCue) => Promise<ReadMomentumSoundResult>,
	Map<MomentumSoundCue, Promise<ReadMomentumSoundResult>>
>();

function isValidSoundPayload(val: unknown): val is { mime: string; base64: string } {
	if (!val || typeof val !== "object") return false;
	const v = val as Record<string, unknown>;
	return (
		typeof v.mime === "string" &&
		v.mime.startsWith("audio/") &&
		typeof v.base64 === "string" &&
		v.base64.length > 0
	);
}

/**
 * Plays a local custom sound pack cue via HTMLAudioElement (volume 0.85, cached per cue including null misses)
 * and falls back cleanly to the synthesized WebAudio chime when missing, unavailable, or rejected.
 */
export async function playMomentumCue(
	cue: MomentumSoundCue,
	loadSound?: (cue: MomentumSoundCue) => Promise<ReadMomentumSoundResult>,
): Promise<boolean> {
	const g = globalThis as unknown as {
		Audio?: new (src?: string) => { volume: number; play: () => Promise<void> | void };
	};
	const AudioCtor = g.Audio;
	if (typeof AudioCtor !== "function" || typeof loadSound !== "function") {
		return playMomentumChime(cue);
	}

	let cache = soundCacheByLoader.get(loadSound);
	if (!cache) {
		cache = new Map<MomentumSoundCue, Promise<ReadMomentumSoundResult>>();
		soundCacheByLoader.set(loadSound, cache);
	}

	let pending = cache.get(cue);
	if (!pending) {
		pending = Promise.resolve()
			.then(() => loadSound(cue))
			.then((raw) => (isValidSoundPayload(raw) ? { mime: raw.mime, base64: raw.base64 } : null))
			.catch(() => null);
		cache.set(cue, pending);
	}

	const payload = await pending;
	if (payload) {
		try {
			const audio = new AudioCtor(`data:${payload.mime};base64,${payload.base64}`);
			audio.volume = 0.85;
			const playRes = audio.play();
			if (playRes && typeof (playRes as Promise<void>).then === "function") {
				await playRes;
			}
			return true;
		} catch {
			// Fall back to synthesized chime on playback error/autoplay rejection
		}
	}
	return playMomentumChime(cue);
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

export function formatFocusClockMMSS(totalSeconds: number): string {
	const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
	const mins = Math.floor(safe / 60);
	const secs = safe % 60;
	return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatFocusClockHuman(totalSeconds: number): string {
	const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
	if (safe < 60) {
		return `${safe} mp`;
	}
	if (safe < 3600) {
		const mins = Math.floor(safe / 60);
		const remSecs = safe % 60;
		return `${mins} p ${String(remSecs).padStart(2, "0")} mp`;
	}
	const hours = Math.floor(safe / 3600);
	const remMins = Math.floor((safe % 3600) / 60);
	return `${hours} ó ${String(remMins).padStart(2, "0")} p`;
}

/**
 * Computes monotonic focus-block seconds from baseSnapshot + unrounded elapsed ms so the 1s popover clock
 * never stalls or skips seconds, while freezing cleanly on pause/warmup/AI-thinking/away.
 */
export function computeLiveFocusClockSeconds(
	baseSnapshot: MomentumSnapshot,
	nowMs: number,
	options: { isAiThinking: boolean; isActive: boolean },
): { totalSeconds: number; isLiveTicking: boolean } {
	const focus = baseSnapshot.focus ?? EMPTY_FOCUS;
	const baseSeconds = Math.max(0, Math.round(focus.currentFocusBlockMinutes * 60));
	const frozen =
		baseSnapshot.paused ||
		baseSnapshot.isWarmup ||
		options.isAiThinking ||
		!options.isActive;
	if (frozen || !Number.isFinite(nowMs) || nowMs <= baseSnapshot.computedAtMs) {
		return { totalSeconds: baseSeconds, isLiveTicking: !frozen };
	}
	const clampedElapsedMs = Math.min(MOMENTUM_IDLE_GAP_MS, Math.max(0, nowMs - baseSnapshot.computedAtMs));
	const elapsedSeconds = Math.floor(clampedElapsedMs / 1000);
	const maxSeconds = MOMENTUM_MAX_DAILY_ACTIVE_MINUTES * 60;
	return {
		totalSeconds: Math.min(maxSeconds, baseSeconds + elapsedSeconds),
		isLiveTicking: true,
	};
}

export function formatExamReadinessLine(snap: Pick<MomentumSnapshot, "examReadinessPct" | "todayDeltaPct">): string | null {
	if (snap.examReadinessPct === null || snap.todayDeltaPct === null) return null;
	return `Vizsgakészültség: ${snap.examReadinessPct}% (+${formatHuDecimal1(snap.todayDeltaPct)}% ma)`;
}

export function formatTodayRealityLine(
	snap: Pick<MomentumSnapshot, "todayProgressTEU" | "todayTargetTEU" | "activeVelocity" | "baselineVelocity">,
): string | null {
	if (!Number.isFinite(snap.todayTargetTEU) || snap.todayTargetTEU <= 0) return null;
	const progress = Math.max(0, Number.isFinite(snap.todayProgressTEU) ? snap.todayProgressTEU : 0);
	const target = snap.todayTargetTEU;
	const base = `Ma: ${formatHuDecimal1(progress)} / ${formatHuDecimal1(target)} tétel`;
	const remainingTeu = target - progress;
	if (remainingTeu <= 0.05) {
		return base;
	}
	const effectiveRate =
		Number.isFinite(snap.activeVelocity) && snap.activeVelocity >= 0.25
			? snap.activeVelocity
			: Math.max(0.5, Number.isFinite(snap.baselineVelocity) ? snap.baselineVelocity : 0.5);
	const estHours = remainingTeu / effectiveRate;
	const etaText = estHours > 12 ? ">12 óra" : `~${formatHuDecimal1(estHours)} óra`;
	return `${base} · ${etaText} ezen a tempón`;
}

export function formatScheduleConstraintLine(snap: MomentumSnapshot): string | null {
	if (
		snap.isWarmup ||
		snap.paused ||
		snap.isOvercharged ||
		!snap.hasActiveExams ||
		typeof snap.studyPaceMultiplier !== "number" ||
		!Number.isFinite(snap.studyPaceMultiplier) ||
		typeof snap.scheduleElapsedPct !== "number" ||
		!Number.isFinite(snap.scheduleElapsedPct) ||
		typeof snap.scheduleDonePct !== "number" ||
		!Number.isFinite(snap.scheduleDonePct) ||
		snap.studyPaceMultiplier - snap.paceMultiplier < 0.03 - 1e-9
	) {
		return null;
	}
	return `Nap ${snap.scheduleElapsedPct}%-a eltelt, ${snap.scheduleDonePct}% kész · aktív tempód: ${formatMultiplier(snap.studyPaceMultiplier)}`;
}

export function formatCompactScheduleLag(snap: MomentumSnapshot): string | null {
	if (formatScheduleConstraintLine(snap) === null) return null;
	return `Nap ${snap.scheduleElapsedPct}% · kész ${snap.scheduleDonePct}%`;
}

export function formatMomentumExternalCardsLine(
	ext: MomentumSnapshot["externalCardsToday"],
): string | null {
	if (!ext) return null;
	if (ext.reviewedCount <= 0 && ext.dueCount <= 0 && ext.relearningCount <= 0) return null;
	const parts: string[] = [];
	if (ext.reviewedCount > 0) parts.push(`${ext.reviewedCount} átismételve`);
	if (ext.dueCount > 0) parts.push(`${ext.dueCount} esedékes`);
	if (ext.relearningCount > 0) parts.push(`${ext.relearningCount} újratanulás`);
	if (ext.againCount > 0) parts.push(`${ext.againCount} újra`);
	return `Kártyák ma: ${parts.join(" · ")}`;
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

/**
 * Shared pathname parser: matches `/chat/<id>` and strictly excludes `/chat/new`.
 */
export function parseChatIdFromPathname(pathname: string): string | null {
	if (typeof pathname !== "string" || !pathname) return null;
	const match = pathname.match(/\/chat\/([^/?#]+)/);
	if (!match || !match[1]) return null;
	let decoded: string;
	try {
		decoded = decodeURIComponent(match[1]).trim();
	} catch {
		decoded = match[1].trim();
	}
	if (!decoded || decoded.toLowerCase() === "new") return null;
	return decoded;
}

export function resolveActiveChatId(
	ctx: PluginFrontendContext,
	actionCtx?: PluginActionContext,
): string | null {
	if (actionCtx && actionCtx.surface === "session" && typeof actionCtx.sessionId === "string") {
		const trimmed = actionCtx.sessionId.trim();
		if (trimmed && trimmed.toLowerCase() !== "new") {
			return trimmed;
		}
	}
	try {
		const pathname = typeof ctx.app?.pathname === "function" ? ctx.app.pathname() : "";
		return parseChatIdFromPathname(pathname);
	} catch {
		// ignore pathname read errors
	}
	return null;
}

export interface FocusTelemetryWindowLike {
	addEventListener?: (type: string, listener: () => void, options?: { signal?: AbortSignal }) => void;
	navigation?: {
		addEventListener?: (type: string, listener: () => void, options?: { signal?: AbortSignal }) => void;
	};
}

export interface FocusTelemetryDocumentLike {
	visibilityState?: string;
	hasFocus?: () => boolean;
	addEventListener?: (type: string, listener: () => void, options?: { signal?: AbortSignal }) => void;
}

export function isNeutralCardRoute(pathname: string): boolean {
	return (
		pathname === "/plugins/flashcards" ||
		pathname.startsWith("/plugins/flashcards/") ||
		pathname === "/plugins/image-occlusion" ||
		pathname.startsWith("/plugins/image-occlusion/")
	);
}

export interface FocusTelemetryBatch {
	microGlances?: MomentumAwayInterval[];
	neutralPauses?: MomentumAwayInterval[];
	appOpenDelta?: number;
	lessonOpenDelta?: number;
	bootId?: string;
	batchId: string;
}

export interface FocusTelemetryOptions {
	getPathname: () => string;
	onFlush: (intervals: MomentumAwayInterval[]) => Promise<boolean>;
	onFlushTelemetry?: (batch: FocusTelemetryBatch) => Promise<boolean>;
	onActiveChange?: (isActive: boolean, chatId: string | null) => void;
	isPaused?: () => boolean;
	bootId?: string;
	bootTelemetryDelayMs?: number;
	now?: () => number;
	windowTarget?: FocusTelemetryWindowLike | null;
	documentTarget?: FocusTelemetryDocumentLike | null;
	debounceMs?: number;
	safetyFlushMs?: number;
	routePollMs?: number;
}

export interface FocusTelemetryTracker {
	getIsActive: () => boolean;
	getIsNeutralActive: () => boolean;
	getCurrentChatId: () => string | null;
	getEngaged: () => boolean;
	getPendingCount: () => number;
	getPendingTelemetryCount: () => number;
	checkRouteNow: () => void;
	flushNow: () => Promise<boolean>;
	flushTelemetryNow: () => Promise<boolean>;
	dispose: () => void;
}

/**
 * Passive focus & window-switch telemetry tracker using native window/document events + 2s visible pathname fallback.
 * - Engages ONLY on first active lesson state (`/chat/<id>` excluding `/chat/new`, focused & visible)
 * - Once engaged, `/plugins/*` while focused & visible counts as active (0 false interruptions)
 * - `onFlush` / `getPendingCount()` stay strictly for >= 15s away intervals (`record-away`)
 * - Optional `onFlushTelemetry` batches micro-glances (1s..14.999s), appOpenDelta (bootId), and lessonOpenDelta with retry-safe batchId
 */
export function createFocusTelemetryTracker(options: FocusTelemetryOptions): FocusTelemetryTracker {
	const nowFn = options.now ?? (() => Date.now());
	const debounceMs = options.debounceMs ?? AWAY_FLUSH_DEBOUNCE_MS;
	const safetyFlushMs = options.safetyFlushMs ?? AWAY_SAFETY_FLUSH_MS;
	const routePollMs = options.routePollMs ?? ROUTE_POLL_FALLBACK_MS;
	const bootTelemetryDelayMs = options.bootTelemetryDelayMs ?? 0;

	const win: FocusTelemetryWindowLike | null =
		options.windowTarget !== undefined
			? options.windowTarget
			: typeof globalThis.window !== "undefined"
				? (globalThis.window as unknown as FocusTelemetryWindowLike)
				: null;
	const doc: FocusTelemetryDocumentLike | null =
		options.documentTarget !== undefined
			? options.documentTarget
			: typeof globalThis.document !== "undefined"
				? (globalThis.document as unknown as FocusTelemetryDocumentLike)
				: null;

	const abortController = new AbortController();
	const signal = abortController.signal;

	const safePathname = (): string => {
		try {
			return options.getPathname() ?? "";
		} catch {
			return "";
		}
	};

	let isWindowFocused = typeof doc?.hasFocus === "function" ? Boolean(doc.hasFocus()) : true;
	let isDocVisible = typeof doc?.visibilityState === "string" ? doc.visibilityState !== "hidden" : true;
	let lastPath = safePathname();
	let currentChatId = parseChatIdFromPathname(lastPath);
	let lastObservedChatId: string | null = currentChatId;
	let engagedInLesson = currentChatId !== null && isWindowFocused && isDocVisible;
	let isActive = engagedInLesson;
	let awayStartMs: number | null = null;
	let neutralStartMs: number | null = null;
	let pendingBuffer: MomentumAwayInterval[] = [];
	let pendingMicroGlances: MomentumAwayInterval[] = [];
	let pendingNeutralPauses: MomentumAwayInterval[] = [];
	let pendingAppOpenDelta = options.onFlushTelemetry && options.bootId ? 1 : 0;
	let pendingLessonOpens = options.onFlushTelemetry && currentChatId !== null ? 1 : 0;
	let pendingRetryBatch: FocusTelemetryBatch | null = null;
	let flushing = false;
	let flushingTelemetry = false;
	let debounceTimer: ReturnType<typeof setTimeout> | null = null;
	let bootTimer: ReturnType<typeof setTimeout> | null = null;
	let safetyTimer: ReturnType<typeof setInterval> | null = null;
	let routePollTimer: ReturnType<typeof setInterval> | null = null;

	function computeNextActive(path: string, chatId: string | null): boolean {
		if (!engagedInLesson) {
			if (chatId !== null && isWindowFocused && isDocVisible) {
				engagedInLesson = true;
				return true;
			}
			return false;
		}
		const onActiveRoute = chatId !== null || (path.startsWith("/plugins/") && !isNeutralCardRoute(path));
		return onActiveRoute && isWindowFocused && isDocVisible;
	}

	function enqueueInterval(interval: MomentumAwayInterval): void {
		if (interval.endMs - interval.startMs < MOMENTUM_AWAY_MIN_MS) return;
		pendingBuffer.push(interval);
		if (pendingBuffer.length > MAX_MOMENTUM_AWAY_INTERVALS) {
			pendingBuffer.splice(0, pendingBuffer.length - MAX_MOMENTUM_AWAY_INTERVALS);
		}
	}

	function enqueueMicroGlance(interval: MomentumAwayInterval): void {
		const dur = interval.endMs - interval.startMs;
		if (dur < MOMENTUM_MICRO_GLANCE_MIN_MS || dur >= MOMENTUM_AWAY_MIN_MS) return;
		if (options.isPaused?.()) return;
		pendingMicroGlances.push(interval);
		if (pendingMicroGlances.length > MAX_MOMENTUM_AWAY_BATCH) {
			pendingMicroGlances.splice(0, pendingMicroGlances.length - MAX_MOMENTUM_AWAY_BATCH);
		}
	}

	function enqueueNeutralPause(interval: MomentumAwayInterval): void {
		if (interval.endMs - interval.startMs < MOMENTUM_AWAY_MIN_MS) return;
		if (!options.onFlushTelemetry) return;
		pendingNeutralPauses.push(interval);
		if (pendingNeutralPauses.length > MAX_MOMENTUM_AWAY_BATCH) {
			pendingNeutralPauses.splice(0, pendingNeutralPauses.length - MAX_MOMENTUM_AWAY_BATCH);
		}
	}

	function getPendingTelemetryCount(): number {
		return (
			(pendingRetryBatch ? 1 : 0) +
			pendingMicroGlances.length +
			pendingNeutralPauses.length +
			pendingAppOpenDelta +
			pendingLessonOpens
		);
	}

	function clearDebounceTimer(): void {
		if (debounceTimer !== null) {
			clearTimeout(debounceTimer);
			debounceTimer = null;
		}
	}

	function clearBootTimer(): void {
		if (bootTimer !== null) {
			clearTimeout(bootTimer);
			bootTimer = null;
		}
	}

	function scheduleDebouncedFlush(): void {
		if (signal.aborted || pendingBuffer.length === 0) return;
		clearDebounceTimer();
		debounceTimer = setTimeout(() => {
			debounceTimer = null;
			if (!signal.aborted) {
				void flushNow();
			}
		}, debounceMs);
		(debounceTimer as { unref?: () => void }).unref?.();
	}

	async function flushNow(): Promise<boolean> {
		if (signal.aborted || flushing || pendingBuffer.length === 0) return false;
		clearDebounceTimer();
		flushing = true;
		const batch = pendingBuffer.splice(0, MAX_MOMENTUM_AWAY_BATCH);
		let ok = false;
		try {
			ok = await options.onFlush(batch);
		} catch {
			ok = false;
		} finally {
			flushing = false;
		}
		if (!ok) {
			pendingBuffer = [...batch, ...pendingBuffer];
			if (pendingBuffer.length > MAX_MOMENTUM_AWAY_INTERVALS) {
				pendingBuffer.splice(0, pendingBuffer.length - MAX_MOMENTUM_AWAY_INTERVALS);
			}
		} else if (pendingBuffer.length > 0 && !signal.aborted) {
			void flushNow();
		}
		return ok;
	}

	async function flushTelemetryNow(): Promise<boolean> {
		if (signal.aborted || flushingTelemetry || !options.onFlushTelemetry || getPendingTelemetryCount() === 0) {
			return false;
		}
		clearBootTimer();
		flushingTelemetry = true;

		let batch: FocusTelemetryBatch;
		if (pendingRetryBatch !== null) {
			batch = pendingRetryBatch;
			pendingRetryBatch = null;
		} else {
			const micro = pendingMicroGlances.splice(0, MAX_MOMENTUM_AWAY_BATCH);
			const neutral = pendingNeutralPauses.splice(0, MAX_MOMENTUM_AWAY_BATCH);
			const appDelta = Math.min(10, pendingAppOpenDelta);
			const lessonDelta = Math.min(MAX_MOMENTUM_AWAY_BATCH, pendingLessonOpens);
			pendingAppOpenDelta -= appDelta;
			pendingLessonOpens -= lessonDelta;
			batch = {
				batchId: generateOpaqueId().slice(0, 64),
				...(micro.length > 0 ? { microGlances: micro } : {}),
				...(neutral.length > 0 ? { neutralPauses: neutral } : {}),
				...(appDelta > 0 ? { appOpenDelta: appDelta, ...(options.bootId ? { bootId: options.bootId } : {}) } : {}),
				...(lessonDelta > 0 ? { lessonOpenDelta: lessonDelta } : {}),
			};
		}

		let ok = false;
		try {
			ok = await options.onFlushTelemetry(batch);
		} catch {
			ok = false;
		} finally {
			flushingTelemetry = false;
		}

		if (!ok) {
			pendingRetryBatch = batch;
		} else if (getPendingTelemetryCount() > 0 && !signal.aborted) {
			void flushTelemetryNow();
		}
		return ok;
	}

	function evaluateState(): void {
		if (signal.aborted) return;
		const path = safePathname();
		const nextChatId = parseChatIdFromPathname(path);
		const prevActive = isActive;
		const prevChatId = currentChatId;
		lastPath = path;
		currentChatId = nextChatId;

		if (options.onFlushTelemetry && nextChatId !== null && nextChatId !== lastObservedChatId) {
			pendingLessonOpens += 1;
		}
		lastObservedChatId = nextChatId;

		const nextActive = computeNextActive(path, nextChatId);
		isActive = nextActive;

		if (engagedInLesson) {
			const onNeutralFocused = isNeutralCardRoute(path) && isWindowFocused && isDocVisible;
			const isDistractedAway = !nextActive && !onNeutralFocused;

			if (isDistractedAway) {
				if (awayStartMs === null) {
					awayStartMs = nowFn();
				}
			} else if (awayStartMs !== null) {
				const startMs = awayStartMs;
				const endMs = nowFn();
				awayStartMs = null;
				const dur = endMs - startMs;
				if (dur >= MOMENTUM_AWAY_MIN_MS) {
					enqueueInterval({ startMs, endMs });
					scheduleDebouncedFlush();
				} else if (dur >= MOMENTUM_MICRO_GLANCE_MIN_MS) {
					enqueueMicroGlance({ startMs, endMs });
				}
			}

			if (onNeutralFocused) {
				if (neutralStartMs === null) {
					neutralStartMs = nowFn();
				}
			} else if (neutralStartMs !== null) {
				const startMs = neutralStartMs;
				const endMs = nowFn();
				neutralStartMs = null;
				if (endMs - startMs >= MOMENTUM_AWAY_MIN_MS) {
					enqueueNeutralPause({ startMs, endMs });
					void flushTelemetryNow();
				}
			}
		}

		if (prevActive !== nextActive || prevChatId !== nextChatId) {
			options.onActiveChange?.(nextActive, nextChatId);
		}
	}

	if (win && typeof win.addEventListener === "function") {
		win.addEventListener(
			"blur",
			() => {
				isWindowFocused = false;
				evaluateState();
			},
			{ signal },
		);
		win.addEventListener(
			"focus",
			() => {
				isWindowFocused = true;
				evaluateState();
			},
			{ signal },
		);
		win.addEventListener("popstate", () => evaluateState(), { signal });
		win.addEventListener("hashchange", () => evaluateState(), { signal });
		win.addEventListener(
			"pagehide",
			() => {
				if (awayStartMs !== null) {
					const startMs = awayStartMs;
					const endMs = nowFn();
					awayStartMs = null;
					const dur = endMs - startMs;
					if (dur >= MOMENTUM_AWAY_MIN_MS) {
						enqueueInterval({ startMs, endMs });
					} else if (dur >= MOMENTUM_MICRO_GLANCE_MIN_MS) {
						enqueueMicroGlance({ startMs, endMs });
					}
				}
				if (neutralStartMs !== null) {
					const startMs = neutralStartMs;
					const endMs = nowFn();
					neutralStartMs = null;
					if (endMs - startMs >= MOMENTUM_AWAY_MIN_MS) {
						enqueueNeutralPause({ startMs, endMs });
					}
				}
				if (pendingBuffer.length > 0) {
					void flushNow();
				}
				if (getPendingTelemetryCount() > 0) {
					void flushTelemetryNow();
				}
			},
			{ signal },
		);
		if (win.navigation && typeof win.navigation.addEventListener === "function") {
			win.navigation.addEventListener("navigatesuccess", () => evaluateState(), { signal });
		}
	}

	if (doc && typeof doc.addEventListener === "function") {
		doc.addEventListener(
			"visibilitychange",
			() => {
				isDocVisible = typeof doc.visibilityState === "string" ? doc.visibilityState !== "hidden" : true;
				evaluateState();
			},
			{ signal },
		);
	}

	if (routePollMs > 0) {
		routePollTimer = setInterval(() => {
			if (signal.aborted || !isDocVisible) return;
			const p = safePathname();
			if (p !== lastPath) {
				evaluateState();
			}
		}, routePollMs);
		(routePollTimer as { unref?: () => void }).unref?.();
	}

	if (safetyFlushMs > 0) {
		safetyTimer = setInterval(() => {
			if (signal.aborted) return;
			if (pendingBuffer.length > 0) {
				void flushNow();
			}
			if (getPendingTelemetryCount() > 0) {
				void flushTelemetryNow();
			}
		}, safetyFlushMs);
		(safetyTimer as { unref?: () => void }).unref?.();
	}

	if (options.onFlushTelemetry && bootTelemetryDelayMs > 0 && getPendingTelemetryCount() > 0) {
		bootTimer = setTimeout(() => {
			bootTimer = null;
			if (!signal.aborted) {
				void flushTelemetryNow();
			}
		}, bootTelemetryDelayMs);
		(bootTimer as { unref?: () => void }).unref?.();
	}

	const dispose = () => {
		abortController.abort();
		clearDebounceTimer();
		clearBootTimer();
		if (routePollTimer !== null) {
			clearInterval(routePollTimer);
			routePollTimer = null;
		}
		if (safetyTimer !== null) {
			clearInterval(safetyTimer);
			safetyTimer = null;
		}
	};

	return {
		getIsActive: () => isActive,
		getIsNeutralActive: () => isNeutralCardRoute(lastPath) && isWindowFocused && isDocVisible,
		getCurrentChatId: () => currentChatId,
		getEngaged: () => engagedInLesson,
		getPendingCount: () => pendingBuffer.length,
		getPendingTelemetryCount,
		checkRouteNow: evaluateState,
		flushNow,
		flushTelemetryNow,
		dispose,
	};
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

	const focus = snap.focus;
	if (focus) {
		wrapper.appendChild(
			createEl("div", {
				className: "ep-mom-focus-summary ep-muted ep-small ep-tabular",
				text: `Fókuszblokk: ${Math.round(focus.currentFocusBlockMinutes)} p · Legjobb ma: ${Math.round(focus.longestFocusBlockMinutes)} p · ${focus.interruptionCount} ablakváltás`,
				attrs: { "data-ep-momentum-focus-summary": "true" },
			}),
		);
	}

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
		pillHidden: false,
		isWarmup: true,
		hasActiveExams: false,
		activeMinutes: 0,
		todayTargetMinutes: 90,
		todayProgressTEU: 0,
		paceProgressTEU: 0,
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
		focus: { ...EMPTY_FOCUS },
	};
}

function popoverDisplaySignature(snap: MomentumSnapshot, busy: boolean): string {
	const f = snap.focus ?? EMPTY_FOCUS;
	const ext = snap.externalCardsToday;
	return JSON.stringify([
		snap.paused,
		snap.soundEnabled,
		snap.pillHidden,
		snap.isWarmup,
		snap.paceMultiplier,
		snap.pacePct,
		snap.tier.id,
		snap.todayProgressPct,
		snap.todayRingPct,
		snap.isOvercharged,
		Math.round(snap.activeMinutes),
		snap.todayTargetMinutes,
		formatTodayRealityLine(snap),
		formatScheduleConstraintLine(snap) ?? "",
		snap.cleanStreak,
		snap.examReadinessPct,
		snap.todayDeltaPct,
		snap.passedChecks,
		snap.totalChecks,
		snap.helperFriction.active,
		snap.helperFriction.minutes,
		snap.helperFriction.message,
		Math.round(f.longestFocusBlockMinutes),
		f.interruptionCount,
		ext?.reviewedCount ?? 0,
		ext?.dueCount ?? 0,
		ext?.relearningCount ?? 0,
		ext?.againCount ?? 0,
		busy,
	]);
}

export interface MomentumTopBarOptions {
	liveTickMs?: number;
	clockTickMs?: number;
	soundCooldownMs?: number;
	awayDebounceMs?: number;
	awaySafetyFlushMs?: number;
	routePollMs?: number;
	bootTelemetryDelayMs?: number;
	stateChangeDebounceMs?: number;
	bootId?: string;
	sessionStorageTarget?: SessionStorageLike | null;
	now?: () => number;
	windowTarget?: FocusTelemetryWindowLike | null;
	documentTarget?: FocusTelemetryDocumentLike | null;
}

function setCssVar(el: HTMLElement, name: string, value: string): void {
	if (typeof el.style?.setProperty === "function") {
		el.style.setProperty(name, value);
	} else if (el.style) {
		(el.style as unknown as Record<string, string>)[name] = value;
	}
}

type SidebarWidgetRegistrar = (widget: PluginView) => () => void;

type FrontendContextWithSidebarWidget = PluginFrontendContext & {
	registerSidebarWidget?: SidebarWidgetRegistrar;
};

interface SidebarExpandedRefs {
	card: HTMLDivElement;
	triggerBtn: HTMLButtonElement;
	pauseBtn: HTMLButtonElement;
	hideBtn: HTMLButtonElement;
	paceArc: HTMLSpanElement;
	capStart: HTMLSpanElement;
	rotor: HTMLSpanElement;
	capEnd: HTMLSpanElement;
	pointer: HTMLSpanElement;
	ring: HTMLDivElement;
	frictionDot: HTMLSpanElement;
	multEl: HTMLSpanElement;
	subEl: HTMLSpanElement;
	tierBadge: HTMLSpanElement;
	pctEl: HTMLSpanElement;
	minutesEl: HTMLSpanElement;
	barTrack: HTMLDivElement;
	barFill: HTMLDivElement;
	scheduleEl: HTMLDivElement;
	liveDot: HTMLSpanElement;
	clockEl: HTMLSpanElement;
	interruptsEl: HTMLSpanElement;
	cardsEl: HTMLDivElement;
}

export interface MomentumTopBarController {
	dispose: () => void;
	getLatestSnapshot: () => MomentumSnapshot;
}

export function registerMomentumTopBar(
	ctx: PluginFrontendContext,
	options: MomentumTopBarOptions = {},
): MomentumTopBarController {
	const nowFn = options.now ?? (() => Date.now());
	const liveTickMs = options.liveTickMs ?? LIVE_PILL_TICK_MS;
	const clockTickMs = options.clockTickMs ?? POPOVER_CLOCK_TICK_MS;
	const soundCooldownMs =
		typeof options.soundCooldownMs === "number" &&
		Number.isFinite(options.soundCooldownMs) &&
		options.soundCooldownMs >= 0
			? options.soundCooldownMs
			: MOMENTUM_SOUND_COOLDOWN_MS;
	const stateChangeDebounceMs = options.stateChangeDebounceMs ?? STATE_CHANGE_HYDRATE_DEBOUNCE_MS;

	const registerSidebarWidget = (ctx as FrontendContextWithSidebarWidget).registerSidebarWidget;
	const useSidebarWidget = typeof registerSidebarWidget === "function";

	let baseSnapshot: MomentumSnapshot = createInitialPlaceholderSnapshot();
	let displaySnapshot: MomentumSnapshot = baseSnapshot;
	let hasHydrated = false;
	let openDialogHandle: PluginWidgetHandle<unknown> | null = null;
	let openDialogContainer: HTMLElement | null = null;
	let openDialogSignal: AbortSignal | null = null;
	let openDialogRenderAbort: AbortController | null = null;
	let activeDialogChatId: string | null = null;
	let openClockEl: HTMLElement | null = null;
	let openLiveDotEl: HTMLElement | null = null;
	let openClockTimer: ReturnType<typeof setInterval> | null = null;
	let sidebarMountToken = 0;
	let sidebarContainer: HTMLElement | null = null;
	let sidebarSignal: AbortSignal | null = null;
	let sidebarRenderedMode: "expanded" | "stealth" | null = null;
	let sidebarClockTimer: ReturnType<typeof setInterval> | null = null;
	let sidebarRefs: SidebarExpandedRefs | null = null;
	let sidebarStealthBtn: HTMLButtonElement | null = null;
	let lastRenderedPopoverSig = "";
	let actionBusy = false;
	let pendingWaveHighlight = false;
	let pendingOdometerFrom: number | null = null;
	let stateChangeHydrateTimer: ReturnType<typeof setTimeout> | null = null;
	const thinkingChatIds = new Set<string>();
	const lastCuePlayedAtMs = new Map<MomentumSoundCue, number>();

	const loadMomentumSound = async (cue: MomentumSoundCue): Promise<ReadMomentumSoundResult> => {
		if (ctx.signal.aborted) return null;
		try {
			return await ctx.call<ReadMomentumSoundResult>("read-momentum-sound", { cue });
		} catch {
			return null;
		}
	};

	const safeGetPathname = (): string => {
		try {
			return typeof ctx.app?.pathname === "function" ? ctx.app.pathname() : "";
		} catch {
			return "";
		}
	};

	let activeRouteChatId: string | null = parseChatIdFromPathname(safeGetPathname());

	function isCurrentChatAiThinking(): boolean {
		const activeId = activeRouteChatId ?? activeDialogChatId ?? baseSnapshot.activeChatId;
		return activeId !== null && thinkingChatIds.has(activeId);
	}

	let pillAction: PluginAction | null = null;
	let unregisterAction: () => void = () => undefined;
	let unregisterPlacement: () => void = () => undefined;
	if (!useSidebarWidget) {
		pillAction = {
			id: "exam-planner-momentum",
			name: displaySnapshot.pillLabel,
			icon: buildProgressRingSvg(displaySnapshot.todayRingPct, displaySnapshot.tier.accent),
			run: (actionCtx) => {
				if (baseSnapshot.pillHidden) {
					void runMomentumUpdate({
						action: "toggle-hidden",
						pillHidden: false,
						activeChatId: resolveActiveChatId(ctx, actionCtx),
					});
					return;
				}
				openPopover(actionCtx);
			},
		};
		unregisterAction = ctx.registerAction(pillAction);
		unregisterPlacement = ctx.placeAction({
			id: "exam-planner-momentum-top-bar",
			actionId: "exam-planner-momentum",
			location: "top-bar",
			sessions: ["teaching", "practice"],
		});
	}

	function clearOpenClockTimer(): void {
		if (openClockTimer !== null) {
			clearInterval(openClockTimer);
			openClockTimer = null;
		}
		openClockEl = null;
		openLiveDotEl = null;
	}

	function stopSidebarClockTimer(): void {
		if (sidebarClockTimer !== null) {
			clearInterval(sidebarClockTimer);
			sidebarClockTimer = null;
		}
	}

	function clearSidebarMount(expectedToken?: number): void {
		if (expectedToken !== undefined && expectedToken !== sidebarMountToken) return;
		stopSidebarClockTimer();
		sidebarContainer = null;
		sidebarSignal = null;
		sidebarRenderedMode = null;
		sidebarRefs = null;
		sidebarStealthBtn = null;
	}

	function cancelStateChangeHydrate(): void {
		if (stateChangeHydrateTimer !== null) {
			clearTimeout(stateChangeHydrateTimer);
			stateChangeHydrateTimer = null;
		}
	}

	function updateOpenClockDom(): void {
		if (!openClockEl || !openDialogSignal || openDialogSignal.aborted) return;
		const clockState = computeLiveFocusClockSeconds(baseSnapshot, nowFn(), {
			isAiThinking: isCurrentChatAiThinking(),
			isActive: telemetry.getIsActive(),
		});
		openClockEl.textContent = formatFocusClockHuman(clockState.totalSeconds);
		if (openLiveDotEl) {
			openLiveDotEl.className = `ep-mom-live-dot${clockState.isLiveTicking ? "" : " ep-mom-live-dot-frozen"}`;
		}
	}

	function updateSidebarClockDom(): void {
		if (!sidebarRefs || !sidebarSignal || sidebarSignal.aborted || displaySnapshot.pillHidden) return;
		const clockState = computeLiveFocusClockSeconds(baseSnapshot, nowFn(), {
			isAiThinking: isCurrentChatAiThinking(),
			isActive: telemetry.getIsActive(),
		});
		sidebarRefs.clockEl.textContent = formatFocusClockMMSS(clockState.totalSeconds);
		sidebarRefs.liveDot.className = `ep-mom-live-dot${clockState.isLiveTicking ? "" : " ep-mom-live-dot-frozen"}`;
	}

	function ensureSidebarClockTimer(): void {
		if (sidebarClockTimer !== null || clockTickMs <= 0) return;
		if (!sidebarContainer || !sidebarSignal || sidebarSignal.aborted) return;
		if (displaySnapshot.pillHidden) return;
		sidebarClockTimer = setInterval(updateSidebarClockDom, clockTickMs);
		(sidebarClockTimer as { unref?: () => void }).unref?.();
	}

	function syncSidebarBusyState(): void {
		if (sidebarRefs) {
			sidebarRefs.triggerBtn.disabled = actionBusy;
			sidebarRefs.pauseBtn.disabled = actionBusy;
			sidebarRefs.hideBtn.disabled = actionBusy;
		}
		if (sidebarStealthBtn) {
			sidebarStealthBtn.disabled = actionBusy;
		}
	}

	const bootId = options.bootId ?? resolveTabBootId(options.sessionStorageTarget);
	const bootTelemetryDelayMs = options.bootTelemetryDelayMs ?? BOOT_TELEMETRY_DELAY_MS;

	const telemetry = createFocusTelemetryTracker({
		getPathname: safeGetPathname,
		now: nowFn,
		windowTarget: options.windowTarget,
		documentTarget: options.documentTarget,
		debounceMs: options.awayDebounceMs,
		safetyFlushMs: options.awaySafetyFlushMs,
		routePollMs: options.routePollMs,
		bootId,
		bootTelemetryDelayMs,
		isPaused: () => baseSnapshot.paused,
		onFlush: async (intervals) => {
			if (ctx.signal.aborted || intervals.length === 0) return false;
			try {
				const snap = await ctx.call<MomentumSnapshot>("update-momentum-state", {
					action: "record-away",
					awayIntervals: intervals,
					activeChatId: activeDialogChatId ?? activeRouteChatId ?? baseSnapshot.activeChatId,
				});
				if (!ctx.signal.aborted && isMomentumSnapshot(snap)) {
					applySnapshot(snap);
				}
				return true;
			} catch {
				return false;
			}
		},
		onFlushTelemetry: async (batch) => {
			if (ctx.signal.aborted) return false;
			try {
				const snap = await ctx.call<MomentumSnapshot>("update-momentum-state", {
					action: "record-telemetry",
					...batch,
					activeChatId: activeDialogChatId ?? activeRouteChatId ?? baseSnapshot.activeChatId,
				});
				if (!ctx.signal.aborted && isMomentumSnapshot(snap)) {
					applySnapshot(snap);
				}
				return true;
			} catch {
				return false;
			}
		},
		onActiveChange: (_nextActive, nextChatId) => {
			if (nextChatId !== activeRouteChatId && activeRouteChatId !== null) {
				thinkingChatIds.delete(activeRouteChatId);
			}
			activeRouteChatId = nextChatId;
			updateOpenClockDom();
			updateSidebarClockDom();
		},
	});

	function updatePillChrome(snap: MomentumSnapshot): void {
		if (!pillAction) return;
		if (snap.pillHidden) {
			pillAction.name = "";
			pillAction.icon = buildStealthRingSvg();
		} else {
			pillAction.name = snap.pillLabel;
			pillAction.icon = buildProgressRingSvg(snap.todayRingPct, snap.tier.accent, {
				isGodlike: !snap.paused && snap.tier.id === "godlike",
				isOvercharged: snap.isOvercharged,
				hasFriction: snap.helperFriction.active,
				paused: snap.paused,
			});
		}
		ctx.refreshActions();
	}

	function createSidebarExpandedRefs(signal: AbortSignal): SidebarExpandedRefs {
		const card = createEl("div", { className: "ep-mom-sb-card" });

		const triggerBtn = createEl("button", {
			className: "ep-mom-sb-trigger",
			attrs: {
				type: "button",
				"data-ep-momentum-sidebar": "true",
				"aria-label": "Napi tempó és haladás megnyitása",
			},
		});
		triggerBtn.addEventListener(
			"click",
			() => {
				if (actionBusy) return;
				openPopover();
			},
			{ signal },
		);

		// Hero Speedometer Dial (96x96px, pure CSS, 0 SVG)
		const gauge = createEl("div", { className: "ep-mom-sb-gauge" });

		const paceTrack = createEl("span", {
			className: "ep-mom-sb-pace-track",
			attrs: { "aria-hidden": "true" },
		});
		const paceArc = createEl("span", {
			className: "ep-mom-sb-pace-arc",
			attrs: { "aria-hidden": "true", "data-ep-momentum-sidebar-pace-arc": "true" },
		});

		const ticks = createEl("span", {
			className: "ep-mom-sb-ticks",
			attrs: { "aria-hidden": "true" },
		});
		for (const t of SPEEDOMETER_TICKS) {
			const tickEl = createEl("span", {
				className: `ep-mom-sb-tick${t.major ? " ep-mom-sb-tick-major" : ""}`,
				attrs: { "aria-hidden": "true" },
			});
			tickEl.style.transform = `rotate(${t.deg}deg)`;
			ticks.appendChild(tickEl);
		}

		const capStart = createEl("span", {
			className: "ep-mom-sb-cap-start",
			attrs: { "aria-hidden": "true" },
		});

		const rotor = createEl("span", {
			className: "ep-mom-sb-rotor",
			attrs: { "aria-hidden": "true", "data-ep-momentum-sidebar-needle": "true" },
		});
		const capEnd = createEl("span", {
			className: "ep-mom-sb-cap-end",
			attrs: { "aria-hidden": "true" },
		});
		const pointer = createEl("span", {
			className: "ep-mom-sb-pointer",
			attrs: { "aria-hidden": "true" },
		});
		rotor.append(capEnd, pointer);

		const ring = createEl("div", {
			className: "ep-mom-sb-ring",
			attrs: { "aria-hidden": "true", "data-ep-momentum-sidebar-ring": "true" },
		});

		const center = createEl("div", { className: "ep-mom-sb-center" });
		const multEl = createEl("span", {
			className: "ep-mom-sb-mult ep-tabular",
			attrs: { "data-ep-momentum-sidebar-mult": "true" },
		});
		const subEl = createEl("span", {
			className: "ep-mom-sb-sub ep-tabular",
			attrs: { "data-ep-momentum-sidebar-sub": "true" },
		});
		center.append(multEl, subEl);

		const frictionDot = createEl("span", {
			className: "ep-mom-sb-friction-dot",
			attrs: {
				"aria-hidden": "true",
				"data-ep-momentum-sidebar-friction": "true",
				"data-active": "false",
			},
		});
		frictionDot.style.display = "none";

		gauge.append(paceTrack, paceArc, ticks, capStart, rotor, ring, center, frictionDot);

		// Stacked telemetry below dial (fits cleanly at 184px min width)
		const tierRow = createEl("div", { className: "ep-mom-sb-tier-row" });
		const tierBadge = createEl("span", {
			className: "ep-mom-tier-badge ep-mom-sb-tier",
			attrs: { "data-ep-momentum-sidebar-tier": "normal" },
		});
		tierRow.appendChild(tierBadge);

		const progress = createEl("div", { className: "ep-mom-sb-progress" });
		const stat = createEl("div", { className: "ep-mom-sb-stat ep-tabular" });
		const pctEl = createEl("span", { attrs: { "data-ep-momentum-sidebar-pct": "true" } });
		const minutesEl = createEl("span", {
			className: "ep-muted",
			attrs: { "data-ep-momentum-sidebar-minutes": "true" },
		});
		stat.append(pctEl, minutesEl);

		const barTrack = createEl("div", {
			className: "ep-mom-bar-track ep-mom-bar-track-compact ep-mom-sb-bar-track",
			attrs: {
				role: "progressbar",
				"aria-valuemin": "0",
				"aria-valuemax": "100",
				"aria-valuenow": "0",
				"aria-label": "Mai cél haladás: 0%",
			},
		});
		const barFill = createEl("div", { className: "ep-mom-bar-fill" });
		barTrack.appendChild(barFill);
		progress.append(stat, barTrack);

		const scheduleEl = createEl("div", {
			className: "ep-mom-sb-schedule ep-muted ep-tabular",
			attrs: { "data-ep-momentum-sidebar-schedule": "true" },
		});
		scheduleEl.style.display = "none";

		const focusRow = createEl("div", {
			className: "ep-mom-sb-focus ep-tabular",
			attrs: { "data-ep-momentum-sidebar-focus": "true" },
		});
		const liveDot = createEl("span", {
			className: "ep-mom-live-dot",
			attrs: { "aria-hidden": "true", "data-ep-momentum-sidebar-live-dot": "true" },
		});
		const clockEl = createEl("span", {
			text: "00:00",
			attrs: { "data-ep-momentum-sidebar-clock": "true" },
		});
		const interruptsEl = createEl("span", {
			className: "ep-muted ep-mom-sb-interrupts",
			attrs: { "data-ep-momentum-sidebar-interrupts": "true" },
		});
		focusRow.append(liveDot, clockEl, interruptsEl);

		const cardsEl = createEl("div", {
			className: "ep-mom-sb-cards ep-muted ep-tabular",
			attrs: { "data-ep-momentum-sidebar-cards": "true" },
		});
		cardsEl.style.display = "none";

		triggerBtn.append(gauge, tierRow, progress, scheduleEl, focusRow, cardsEl);

		const pauseBtn = createEl("button", {
			className: "ep-mom-sb-pause",
			title: "Tempó szüneteltetése",
			attrs: {
				type: "button",
				"data-ep-momentum-sidebar-pause": "true",
				"aria-pressed": "false",
				"aria-label": "Tempó szüneteltetése",
			},
		});
		pauseBtn.appendChild(
			createEl("span", {
				className: "ep-mom-sb-pause-icon",
				attrs: { "aria-hidden": "true" },
			}),
		);
		pauseBtn.addEventListener(
			"click",
			(e) => {
				e?.stopPropagation?.();
				if (actionBusy) return;
				void runMomentumUpdate({
					action: "toggle-pause",
					activeChatId: resolveActiveChatId(ctx),
				});
			},
			{ signal },
		);

		const hideBtn = createEl("button", {
			className: "ep-mom-sb-hide",
			title: "Elrejtés",
			attrs: {
				type: "button",
				"data-ep-momentum-hide": "true",
				"aria-label": "Elrejtés",
			},
		});
		hideBtn.appendChild(
			createEl("span", {
				className: "ep-mom-sb-hide-icon",
				attrs: { "aria-hidden": "true" },
			}),
		);
		hideBtn.addEventListener(
			"click",
			(e) => {
				e?.stopPropagation?.();
				if (actionBusy) return;
				void runMomentumUpdate({
					action: "toggle-hidden",
					pillHidden: true,
					activeChatId: resolveActiveChatId(ctx),
				});
			},
			{ signal },
		);

		card.append(triggerBtn, pauseBtn, hideBtn);

		return {
			card,
			triggerBtn,
			pauseBtn,
			hideBtn,
			paceArc,
			capStart,
			rotor,
			capEnd,
			pointer,
			ring,
			frictionDot,
			multEl,
			subEl,
			tierBadge,
			pctEl,
			minutesEl,
			barTrack,
			barFill,
			scheduleEl,
			liveDot,
			clockEl,
			interruptsEl,
			cardsEl,
		};
	}

	function createSidebarStealthButton(signal: AbortSignal): HTMLButtonElement {
		const btn = createEl("button", {
			className: "ep-mom-sb-stealth",
			title: "Tanulási tempó megjelenítése",
			attrs: {
				type: "button",
				"data-ep-momentum-stealth": "true",
				"aria-label": "Tanulási tempó megjelenítése",
			},
		});
		const dial = createEl("span", {
			className: "ep-mom-sb-stealth-ring",
			attrs: { "aria-hidden": "true" },
		});
		dial.append(
			createEl("span", { className: "ep-mom-sb-stealth-notch", attrs: { "aria-hidden": "true" } }),
			createEl("span", { className: "ep-mom-sb-stealth-dot", attrs: { "aria-hidden": "true" } }),
		);
		btn.appendChild(dial);
		btn.addEventListener(
			"click",
			() => {
				if (actionBusy) return;
				void runMomentumUpdate({
					action: "toggle-hidden",
					pillHidden: false,
					activeChatId: resolveActiveChatId(ctx),
				});
			},
			{ signal },
		);
		return btn;
	}

	function syncSidebarWidget(snap: MomentumSnapshot): void {
		if (!useSidebarWidget || !sidebarContainer || !sidebarSignal || sidebarSignal.aborted) return;

		if (snap.pillHidden) {
			stopSidebarClockTimer();
			if (sidebarRenderedMode !== "stealth" || !sidebarStealthBtn) {
				const stealthBtn = createSidebarStealthButton(sidebarSignal);
				sidebarRefs = null;
				sidebarStealthBtn = stealthBtn;
				sidebarRenderedMode = "stealth";
				sidebarContainer.replaceChildren(stealthBtn);
			}
			sidebarStealthBtn.disabled = actionBusy;
			return;
		}

		if (sidebarRenderedMode !== "expanded" || !sidebarRefs) {
			const refs = createSidebarExpandedRefs(sidebarSignal);
			sidebarStealthBtn = null;
			sidebarRefs = refs;
			sidebarRenderedMode = "expanded";
			sidebarContainer.replaceChildren(refs.card);
		}

		const refs = sidebarRefs;
		const geom = computeSpeedometerGaugeGeometry(snap);
		const isGodlike = !snap.paused && snap.tier.id === "godlike";
		const isOvercharged = !snap.paused && snap.isOvercharged;

		refs.card.className = `ep-mom-sb-card${isGodlike ? " ep-mom-sb-card-godlike" : ""}${isOvercharged ? " ep-mom-sb-card-overcharged" : ""}${snap.paused ? " ep-mom-sb-card-paused" : ""}`;

		setCssVar(refs.paceArc, "--ep-pace-deg", geom.hasPaceArc ? `${geom.paceSweepDeg}deg` : "0deg");
		setCssVar(refs.paceArc, "--ep-pace-color", geom.paceColor);

		refs.capStart.style.backgroundColor = geom.paceColor;
		refs.capStart.style.opacity = geom.hasPaceArc ? "1" : "0";
		refs.capEnd.style.backgroundColor = geom.paceColor;
		refs.capEnd.style.opacity = geom.hasPaceArc ? "1" : "0";
		refs.pointer.style.backgroundColor = geom.paceColor;
		refs.rotor.style.transform = `rotate(${geom.needleDeg}deg)`;
		refs.rotor.style.opacity = snap.paused ? "0.45" : "1";

		setCssVar(refs.ring, "--ep-ring-deg", `${geom.ringDeg}deg`);
		setCssVar(refs.ring, "--ep-ring-color", geom.ringColor);

		refs.frictionDot.style.display = snap.helperFriction.active ? "" : "none";
		refs.frictionDot.setAttribute("data-active", snap.helperFriction.active ? "true" : "false");

		refs.multEl.className = `ep-mom-sb-mult ep-tabular${isGodlike ? " ep-mom-godlike-text" : ""}${snap.paused ? " ep-mom-sb-mult-paused" : ""}`;
		refs.multEl.textContent = snap.paused ? MOMENTUM_PAUSED_LABEL : formatMultiplier(snap.paceMultiplier);
		refs.multEl.style.color = snap.paused ? "var(--muted-foreground)" : geom.paceColor;
		refs.subEl.textContent = geom.subCaption;

		refs.tierBadge.className = `ep-mom-tier-badge ep-mom-sb-tier${isGodlike ? " ep-mom-tier-godlike" : ""}`;
		refs.tierBadge.textContent = snap.paused ? MOMENTUM_PAUSED_LABEL : snap.tier.fullLabel;
		refs.tierBadge.setAttribute("data-ep-momentum-sidebar-tier", snap.tier.id);
		refs.tierBadge.style.color = snap.paused ? "var(--muted-foreground)" : geom.paceColor;
		refs.tierBadge.style.borderColor = snap.paused ? "var(--border)" : geom.paceColor;

		refs.pctEl.className = snap.isOvercharged ? "ep-mom-bonus-text" : "";
		refs.pctEl.textContent = snap.isOvercharged ? `${snap.todayProgressPct}% · Bónusz` : `${snap.todayProgressPct}%`;
		refs.minutesEl.textContent = ` · ${Math.round(snap.activeMinutes)} / ${snap.todayTargetMinutes} p`;

		refs.barTrack.className = `ep-mom-bar-track ep-mom-bar-track-compact ep-mom-sb-bar-track${snap.isOvercharged ? " ep-mom-bar-overcharge" : ""}`;
		refs.barTrack.setAttribute("aria-valuenow", String(geom.todayRingPct));
		refs.barTrack.setAttribute("aria-label", `Mai cél haladás: ${snap.todayProgressPct}%`);
		refs.barFill.className = `ep-mom-bar-fill${isGodlike ? " ep-mom-bar-godlike" : ""}${snap.isOvercharged ? " ep-mom-bar-fill-overcharge" : ""}`;
		refs.barFill.style.width = `${geom.todayRingPct}%`;
		refs.barFill.style.backgroundColor = geom.ringColor;

		const fullScheduleLine = formatScheduleConstraintLine(snap);
		const compactScheduleLine = formatCompactScheduleLag(snap);
		refs.scheduleEl.textContent = compactScheduleLine ?? "";
		refs.scheduleEl.title = fullScheduleLine ?? "";
		refs.scheduleEl.style.display = compactScheduleLine ? "" : "none";

		const focus = snap.focus ?? EMPTY_FOCUS;
		refs.interruptsEl.textContent = ` · ${focus.interruptionCount} ablakváltás`;

		const externalCardsLine = formatMomentumExternalCardsLine(snap.externalCardsToday);
		refs.cardsEl.textContent = externalCardsLine ?? "";
		refs.cardsEl.title = externalCardsLine ?? "";
		refs.cardsEl.style.display = externalCardsLine ? "" : "none";

		const pauseLabel = snap.paused ? "Folytatás" : "Tempó szüneteltetése";
		refs.pauseBtn.setAttribute("aria-pressed", snap.paused ? "true" : "false");
		refs.pauseBtn.setAttribute("aria-label", pauseLabel);
		refs.pauseBtn.title = pauseLabel;
		refs.pauseBtn.className = `ep-mom-sb-pause${snap.paused ? " ep-mom-sb-pause-paused" : ""}`;

		refs.triggerBtn.disabled = actionBusy;
		refs.pauseBtn.disabled = actionBusy;
		refs.hideBtn.disabled = actionBusy;

		updateSidebarClockDom();
		ensureSidebarClockTimer();
	}

	function renderPopoverContent(animateHero: boolean): void {
		if (!openDialogContainer || !openDialogSignal || openDialogSignal.aborted) return;
		openDialogRenderAbort?.abort();
		openDialogRenderAbort = new AbortController();
		const renderSignal = openDialogRenderAbort.signal;

		const snap = displaySnapshot;
		const focus = snap.focus ?? EMPTY_FOCUS;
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

		const realityLine = formatTodayRealityLine(snap);
		if (realityLine) {
			barBlock.appendChild(
				createEl("div", {
					className: "ep-mom-reality-line ep-muted ep-small ep-tabular",
					text: realityLine,
					attrs: { "data-ep-momentum-reality": "true" },
				}),
			);
		}

		const scheduleNote = formatScheduleConstraintLine(snap);
		if (scheduleNote) {
			barBlock.appendChild(
				createEl("div", {
					className: "ep-mom-schedule-note ep-muted ep-small ep-tabular",
					text: scheduleNote,
					attrs: { "data-ep-momentum-schedule-note": "true" },
				}),
			);
		}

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

		// 1b. Dedicated Overall Exam Readiness Card (clearly separate from Today's ring/bar)
		if (snap.examReadinessPct !== null) {
			const readinessClamped = Math.max(
				0,
				Math.min(100, Number.isFinite(snap.examReadinessPct) ? snap.examReadinessPct : 0),
			);
			const readinessCard = createEl("div", {
				className: "ep-mom-readiness-card",
				attrs: { "data-ep-momentum-readiness": "true" },
			});
			const readinessHead = createEl("div", { className: "ep-mom-readiness-head" });
			readinessHead.appendChild(
				createEl("span", {
					className: "ep-mom-readiness-label",
					text: "Teljes vizsga",
				}),
			);
			const readinessValues = createEl("span", { className: "ep-mom-readiness-values ep-tabular" });
			readinessValues.appendChild(
				createEl("span", {
					className: "ep-mom-readiness-pct",
					text: `${snap.examReadinessPct}%`,
					attrs: { "data-ep-momentum-readiness-pct": "true" },
				}),
			);
			if (
				snap.todayDeltaPct !== null &&
				Number.isFinite(snap.todayDeltaPct) &&
				snap.todayDeltaPct > 0.05
			) {
				readinessValues.appendChild(
					createEl("span", {
						className: "ep-mom-readiness-delta ep-tabular",
						text: `+${formatHuDecimal1(snap.todayDeltaPct)}% ma`,
						attrs: { "data-ep-momentum-readiness-delta": "true" },
					}),
				);
			}
			readinessHead.appendChild(readinessValues);

			const readinessTrack = createEl("div", {
				className: "ep-mom-readiness-track",
				attrs: {
					role: "progressbar",
					"aria-valuemin": "0",
					"aria-valuemax": "100",
					"aria-valuenow": String(Math.round(readinessClamped)),
					"aria-label": `Teljes vizsga felkészültség: ${snap.examReadinessPct}%`,
				},
			});
			const readinessFill = createEl("div", {
				className: "ep-mom-readiness-fill",
				attrs: { "data-ep-momentum-readiness-fill": "true" },
			});
			readinessFill.style.width = `${readinessClamped}%`;
			readinessTrack.appendChild(readinessFill);

			readinessCard.append(readinessHead, readinessTrack);
			root.appendChild(readinessCard);
		}

		// 2. Subordinated Secondary Metrics (compact hairline layout)
		const metaLines: HTMLElement[] = [];

		// Live 1s focus-block line (updated in-place without DOM rebuilds)
		const clockState = computeLiveFocusClockSeconds(baseSnapshot, nowFn(), {
			isAiThinking: isCurrentChatAiThinking(),
			isActive: telemetry.getIsActive(),
		});
		const focusLine = createEl("div", {
			className: "ep-mom-meta-line ep-mom-focus-line ep-tabular",
			attrs: { "data-ep-momentum-focus-line": "true" },
		});
		const liveDot = createEl("span", {
			className: `ep-mom-live-dot${clockState.isLiveTicking ? "" : " ep-mom-live-dot-frozen"}`,
			attrs: { "aria-hidden": "true", "data-ep-momentum-live-dot": "true" },
		});
		const clockEl = createEl("span", {
			className: "ep-mom-focus-clock",
			text: formatFocusClockHuman(clockState.totalSeconds),
			attrs: { "data-ep-momentum-focus-clock": "true" },
		});
		const bestMin = Math.round(focus.longestFocusBlockMinutes);
		const focusText = createEl("span", { className: "ep-mom-focus-text" });
		focusText.append(
			createEl("span", { text: "Fókusz: " }),
			clockEl,
			createEl("span", { text: ` · Legjobb ma: ${bestMin} p · ${focus.interruptionCount} váltás` }),
		);
		focusLine.append(liveDot, focusText);
		openClockEl = clockEl;
		openLiveDotEl = liveDot;
		metaLines.push(focusLine);

		if (snap.totalChecks > 0) {
			const rawPct = Number.isFinite(snap.passedChecks) ? (snap.passedChecks / snap.totalChecks) * 100 : 0;
			const pct = Math.round(Math.max(0, Math.min(100, rawPct)));
			metaLines.push(
				createEl("div", {
					className: "ep-mom-meta-line ep-muted ep-small ep-tabular",
					text: `Ellenőrzések ma: ${snap.totalChecks} db · ${pct}%`,
					attrs: { "data-ep-momentum-checks": "true" },
				}),
			);
		}
		const externalCardsLine = formatMomentumExternalCardsLine(snap.externalCardsToday);
		if (externalCardsLine) {
			metaLines.push(
				createEl("div", {
					className: "ep-mom-meta-line ep-muted ep-small ep-tabular",
					text: externalCardsLine,
					attrs: { "data-ep-momentum-external-cards": "true" },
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
		const resetSlot = createEl("span");
		const hideSlot = createEl("span");
		const plannerSlot = createEl("span");
		actions.append(pauseSlot, soundSlot, resetSlot, hideSlot, plannerSlot);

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
				title: "Hangjelzés szintváltáskor és napi 100% elérésekor",
				onClick: () => {
					const nextSound = !snap.soundEnabled;
					if (nextSound) {
						void playMomentumCue("normal", loadMomentumSound);
					}
					void runMomentumUpdate({
						action: "set-sound",
						soundEnabled: nextSound,
						activeChatId: activeDialogChatId ?? snap.activeChatId,
					});
				},
			},
			{ signal: renderSignal },
		);

		ctx.ui.mountButton(
			resetSlot,
			{
				label: "Mai mérés nullázása",
				variant: "ghost",
				size: "sm",
				disabled: actionBusy,
				title: "Mai aktív idő és tempó nullázása ettől a pillanattól",
				onClick: () => {
					void runMomentumUpdate({
						action: "reset-today",
						activeChatId: activeDialogChatId ?? snap.activeChatId,
					});
				},
			},
			{ signal: renderSignal },
		);

		ctx.ui.mountButton(
			hideSlot,
			{
				label: "Elrejtés",
				variant: "ghost",
				size: "sm",
				disabled: actionBusy,
				title: useSidebarWidget
					? "Oldalsáv tempó kártya elrejtése (háttérmérés tovább fut)"
					: "Felső tempó jelvény elrejtése (háttérmérés tovább fut)",
				onClick: () => {
					const targetChatId = activeDialogChatId ?? snap.activeChatId;
					closePopover();
					void runMomentumUpdate({
						action: "toggle-hidden",
						pillHidden: true,
						activeChatId: targetChatId,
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
		lastRenderedPopoverSig = popoverDisplaySignature(snap, actionBusy);
		openDialogContainer.replaceChildren(root);
	}

	function closePopover(): void {
		clearOpenClockTimer();
		lastRenderedPopoverSig = "";
		openDialogRenderAbort?.abort();
		openDialogRenderAbort = null;
		const handle = openDialogHandle;
		openDialogHandle = null;
		openDialogContainer = null;
		openDialogSignal = null;
		activeDialogChatId = null;
		handle?.dispose();
	}

	function applySnapshot(next: MomentumSnapshot, opts: { isLiveProjection?: boolean } = {}): void {
		const isLiveProjection = opts.isLiveProjection === true;
		if (hasHydrated && !isLiveProjection) {
			if (next.studyDay !== baseSnapshot.studyDay || (next.isWarmup && !baseSnapshot.isWarmup)) {
				lastCuePlayedAtMs.clear();
			}
			const prevPaceTeu = baseSnapshot.paceProgressTEU ?? baseSnapshot.todayProgressTEU;
			const nextPaceTeu = next.paceProgressTEU ?? next.todayProgressTEU;
			const hasNewProgress =
				nextPaceTeu > prevPaceTeu ||
				next.totalChecks > baseSnapshot.totalChecks ||
				next.passedChecks > baseSnapshot.passedChecks;

			const displayRank = MOMENTUM_TIER_RANK[displaySnapshot.tier.id];
			const baseRank = MOMENTUM_TIER_RANK[baseSnapshot.tier.id];
			const nextRank = MOMENTUM_TIER_RANK[next.tier.id];
			const isDriftRecovery = displayRank < baseRank && nextRank > displayRank && nextRank <= baseRank;

			const crossedGodlike =
				!next.paused &&
				next.tier.id === "godlike" &&
				(baseSnapshot.tier.id !== "godlike" || (displaySnapshot.tier.id !== "godlike" && hasNewProgress));
			const crossedOvercharge = baseSnapshot.todayProgressPct < 100 && next.todayProgressPct >= 100;
			if (crossedGodlike) {
				pendingOdometerFrom = displaySnapshot.paceMultiplier;
			}
			if (crossedOvercharge) {
				pendingWaveHighlight = true;
			}

			let rawCue = selectMomentumSoundCue(displaySnapshot, next);
			if (rawCue === null && next.tier.id === "very_behind" && baseSnapshot.tier.id !== "very_behind") {
				rawCue = selectMomentumSoundCue(baseSnapshot, next);
			}
			if (
				rawCue !== null &&
				rawCue !== "overcharge" &&
				rawCue !== "very_behind" &&
				isDriftRecovery &&
				!hasNewProgress
			) {
				rawCue = null;
			}
			if (rawCue === "overcharge") {
				void playMomentumCue("overcharge", loadMomentumSound);
			} else if (rawCue !== null) {
				const nowMs = nowFn();
				const lastAt = lastCuePlayedAtMs.get(rawCue);
				if (lastAt === undefined || nowMs - lastAt >= soundCooldownMs) {
					lastCuePlayedAtMs.set(rawCue, nowMs);
					void playMomentumCue(rawCue, loadMomentumSound);
				}
			}
		}
		if (!isLiveProjection) {
			hasHydrated = true;
			baseSnapshot = next;
		}
		displaySnapshot = next;
		updatePillChrome(next);
		syncSidebarWidget(next);
		if (openDialogContainer && openDialogSignal && !openDialogSignal.aborted) {
			const nextSig = popoverDisplaySignature(next, actionBusy);
			if (
				nextSig === lastRenderedPopoverSig &&
				!pendingWaveHighlight &&
				pendingOdometerFrom === null
			) {
				updateOpenClockDom();
				return;
			}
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
		syncSidebarBusyState();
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
			syncSidebarBusyState();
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
		const targetChatId = resolveActiveChatId(ctx, actionCtx);
		activeDialogChatId = targetChatId;
		openDialogHandle = ctx.ui.openDialog(
			{
				title: "Napi tempó és haladás",
				content: (container, dialogSignal) => {
					openDialogContainer = container;
					openDialogSignal = dialogSignal;
					dialogSignal.addEventListener(
						"abort",
						() => {
							clearOpenClockTimer();
							lastRenderedPopoverSig = "";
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
					if (clockTickMs > 0) {
						openClockTimer = setInterval(updateOpenClockDom, clockTickMs);
						(openClockTimer as { unref?: () => void }).unref?.();
					}
				},
				onClose: () => {
					clearOpenClockTimer();
					lastRenderedPopoverSig = "";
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

		const hasAway = telemetry.getPendingCount() > 0;
		const hasTel = telemetry.getPendingTelemetryCount() > 0;
		if (hasAway || hasTel) {
			void Promise.all([
				hasAway ? telemetry.flushNow() : Promise.resolve(false),
				hasTel ? telemetry.flushTelemetryNow() : Promise.resolve(false),
			]).then(([awayOk, telOk]) => {
				if (!awayOk && !telOk && !ctx.signal.aborted) {
					void hydrate(targetChatId);
				}
			});
		} else {
			void hydrate(targetChatId);
		}
	}

	const unregisterSidebarWidget: () => void = useSidebarWidget
		? registerSidebarWidget.call(ctx, {
				id: "exam-planner-momentum-sidebar",
				name: "Tanulási tempó",
				mount: (container, signal) => {
					if (ctx.signal.aborted || signal.aborted) return;
					sidebarMountToken += 1;
					const myToken = sidebarMountToken;
					stopSidebarClockTimer();
					sidebarRenderedMode = null;
					sidebarRefs = null;
					sidebarStealthBtn = null;
					sidebarContainer = container;
					sidebarSignal = signal;
					signal.addEventListener(
						"abort",
						() => {
							clearSidebarMount(myToken);
						},
						{ once: true },
					);
					syncSidebarWidget(displaySnapshot);
					return () => {
						clearSidebarMount(myToken);
					};
				},
			})
		: () => undefined;

	const unsubNotif = ctx.onNotification((event) => {
		if (ctx.signal.aborted) return;
		if (event.topic === "momentum-updated" && isMomentumSnapshot(event.data)) {
			cancelStateChangeHydrate();
			applySnapshot(event.data);
		} else if (event.topic === "state-changed") {
			cancelStateChangeHydrate();
			stateChangeHydrateTimer = setTimeout(() => {
				stateChangeHydrateTimer = null;
				if (!ctx.signal.aborted) {
					void hydrate();
				}
			}, stateChangeDebounceMs);
			(stateChangeHydrateTimer as { unref?: () => void }).unref?.();
		}
	});

	const unsubAppEvent =
		typeof ctx.onAppEvent === "function"
			? ctx.onAppEvent((event) => {
					if (ctx.signal.aborted || !event || typeof event !== "object") return;
					if (event.type === "turn-started" && typeof event.chatId === "string" && event.chatId) {
						thinkingChatIds.add(event.chatId);
						updateOpenClockDom();
						updateSidebarClockDom();
					} else if (
						(event.type === "turn-settled" || event.type === "record-changed") &&
						typeof event.chatId === "string" &&
						event.chatId
					) {
						thinkingChatIds.delete(event.chatId);
						updateOpenClockDom();
						updateSidebarClockDom();
					}
				})
			: () => undefined;

	const unsubResync = ctx.onResync(() => {
		thinkingChatIds.clear();
		updateOpenClockDom();
		updateSidebarClockDom();
		void hydrate();
	});

	let liveTickTimer: ReturnType<typeof setInterval> | null = null;
	if (liveTickMs > 0) {
		liveTickTimer = setInterval(() => {
			if (ctx.signal.aborted || !hasHydrated) return;
			if (baseSnapshot.pillHidden) return;
			const projected = projectLiveMomentum(baseSnapshot, nowFn(), {
				isAiThinking: isCurrentChatAiThinking(),
				isActive: telemetry.getIsActive(),
				isNeutralRoute: telemetry.getIsNeutralActive(),
			});
			if (projected === displaySnapshot) return;
			if (
				projected.pillLabel === displaySnapshot.pillLabel &&
				projected.todayRingPct === displaySnapshot.todayRingPct &&
				projected.activeMinutes === displaySnapshot.activeMinutes &&
				projected.scheduleElapsedPct === displaySnapshot.scheduleElapsedPct &&
				projected.focus.currentFocusBlockMinutes === displaySnapshot.focus.currentFocusBlockMinutes &&
				projected.focus.longestFocusBlockMinutes === displaySnapshot.focus.longestFocusBlockMinutes
			) {
				return;
			}
			applySnapshot(projected, { isLiveProjection: true });
		}, liveTickMs);
		(liveTickTimer as { unref?: () => void }).unref?.();
	}

	void hydrate();

	const dispose = () => {
		if (liveTickTimer !== null) {
			clearInterval(liveTickTimer);
			liveTickTimer = null;
		}
		cancelStateChangeHydrate();
		clearSidebarMount();
		telemetry.dispose();
		closePopover();
		unsubAppEvent();
		unsubResync();
		unsubNotif();
		unregisterSidebarWidget();
		unregisterPlacement();
		unregisterAction();
	};

	return {
		dispose,
		getLatestSnapshot: () => displaySnapshot,
	};
}
