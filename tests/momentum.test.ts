import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type {
	ChatListItem,
	ChatRecord,
	PluginAction,
	PluginActionContext,
	PluginActionPlacement,
	PluginBackendContext,
	PluginDialogProps,
	PluginFrontendContext,
	PluginNotification,
	PluginView,
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import { activate as activateFrontend } from "../src/main.ts";
import {
	MOMENTUM_CARD_DAILY_CAP_TEU,
	MOMENTUM_CARD_REVIEW_TEU,
	MOMENTUM_IDLE_GAP_MS,
	MOMENTUM_MAX_PILL_CHARS,
	MOMENTUM_PAUSED_LABEL,
	MOMENTUM_PRACTICE_HINTS_TEU,
	MOMENTUM_PRACTICE_OTHER_TEU,
	MOMENTUM_PRACTICE_SOLVED_TEU,
	MOMENTUM_PRACTICE_THINKING_TURN_TEU,
	MOMENTUM_PRACTICE_UNCONCLUDED_CAP_TEU,
	MOMENTUM_PRIOR_FADE_MINUTES,
	MOMENTUM_PRIOR_MINUTES,
	MOMENTUM_UPSIDE_RAMP_MINUTES,
	buildDailyRollup,
	buildFocusReport,
	classifyMomentumTier,
	computeCheckAccuracyFactor,
	computeCleanStreak,
	computeExamReadinessStats,
	computeHelperFriction,
	computeMomentumActiveMs,
	computeMomentumSnapshot,
	computePacedVelocity,
	computeRolling7d,
	computeSchedulePace,
	computeScheduleWindowMs,
	countValidMicroGlances,
	formatPillLabel,
	getStudyDayKey,
	normalizeAwayIntervals,
	normalizePauseIntervals,
	projectLiveMomentum,
	reconcileRolloverRollup,
	serializeFocusReport,
	subtractIntervals,
	upsertDailyHistory,
	type MomentumSessionInput,
} from "../src/momentum.ts";
import {
	buildProgressRingSvg,
	buildStealthRingSvg,
	computeLiveFocusClockSeconds,
	createFocusTelemetryTracker,
	formatFocusClockMMSS,
	isNeutralCardRoute,
	parseChatIdFromPathname,
	playMomentumChime,
	registerMomentumTopBar,
	renderMomentumCompactBar,
	resolveTabBootId,
	type FocusTelemetryBatch,
} from "../src/momentum-ui.ts";
import { ExamPlannerStore, validateMomentumState, withStatePreserved } from "../src/store.ts";
import { renderTodayView } from "../src/today-view.ts";
import {
	FOCUS_REPORT_FILENAME,
	FOCUS_REPORT_SCHEMA_VERSION,
	MAX_FOCUS_REPORT_BYTES,
	MAX_MOMENTUM_AWAY_INTERVALS,
	MAX_MOMENTUM_DAILY_HISTORY,
	MAX_MOMENTUM_MICRO_GLANCES,
	MAX_MOMENTUM_OPENS_PER_DAY,
	MAX_MOMENTUM_SEEN_BOOT_IDS,
	MOMENTUM_AWAY_MIN_MS,
	type AdaptiveRoadmapSnapshot,
	type ExamPlannerState,
	type FocusReport,
	type MomentumAwayInterval,
	type MomentumDailyRollup,
	type MomentumSnapshot,
	type PlannerSnapshot,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "exam-planner-mom-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

/** Seeded deterministic PRNG (Mulberry32) for reproducible property-based tests. */
function makeRng(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function localMs(year: number, month: number, day: number, hour: number, minute = 0): number {
	return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function makeRoadmap(overrides: {
	todayIso?: string;
	minutesPerTEU?: number;
	effectiveActiveDayMinutes?: number;
	reviewOverheadTodayTEU?: number;
	exams?: Array<{
		containerId?: string;
		daysUntilExam: number;
		bufferDays?: number;
		totalWorkTEU: number;
		remainingWorkTEU: number;
		status?: "done" | "expired" | "on_track" | "tight" | "behind";
	}>;
} = {}): AdaptiveRoadmapSnapshot {
	const exams = (overrides.exams ?? []).map((ex, idx) => ({
		containerId: ex.containerId ?? `course-${idx + 1}`,
		containerName: `Tantárgy ${idx + 1}`,
		containerColor: "#3b82f6",
		sourceKind: "manual" as const,
		examDate: "2026-07-01",
		daysUntilExam: ex.daysUntilExam,
		bufferDays: ex.bufferDays ?? 2,
		dailyTarget: 0,
		mode: "auto" as const,
		status: ex.status ?? ("on_track" as const),
		totalWorkTEU: ex.totalWorkTEU,
		remainingWorkTEU: ex.remainingWorkTEU,
		completedPct: ex.totalWorkTEU > 0 ? Math.round(((ex.totalWorkTEU - ex.remainingWorkTEU) / ex.totalWorkTEU) * 100) : 100,
		examYieldMultiplier: 1,
		daysSinceLastTeachActivity: 0,
		todayAllocTEU: 1,
		todayNewSlots: 1,
		etaDate: "2026-06-28",
		marginDays: 2,
		unmetWorkAtExam: 0,
		extraMinutesPerDayNeeded: 0,
		bottleneckCount: 0,
		bottlenecks: [],
		remainingItems: [],
	}));
	return {
		todayIso: overrides.todayIso ?? "2026-06-15",
		hasActiveExams: exams.some((e) => e.status !== "done" && e.status !== "expired"),
		horizonDays: 180,
		calibration: {
			activeDaysLast14: 5,
			completedTopicsCount: 6,
			ewmaActiveDayMinutes: overrides.effectiveActiveDayMinutes ?? 90,
			effectiveActiveDayMinutes: overrides.effectiveActiveDayMinutes ?? 90,
			effectiveStudyFreq: 0.75,
			minutesPerTEU: overrides.minutesPerTEU ?? 45,
			effectiveDailyCapacityTEU: 1.5,
			calibrationLevel: "calibrated",
			calibrationLabel: "Mért tempód alapján",
		},
		totalDailyCapacityTEU: 1.5,
		reviewOverheadTodayTEU: overrides.reviewOverheadTodayTEU ?? 0.9,
		newCapacityTodayTEU: 0.6,
		exams,
		dailyNewSlotAllocation: {},
		trigger: null,
		appliedOverlay: null,
		hydratingTelemetry: false,
	};
}

function makeTeachingMessages(
	baseMs: number,
	events: Array<
		| { kind: "probe_skip"; offsetMin: number }
		| { kind: "probe_done"; offsetMin: number }
		| { kind: "probe_quiz"; offsetMin: number; correct: boolean }
		| { kind: "predict_quiz"; offsetMin: number; correct: boolean; quotedType?: boolean }
		| { kind: "check_quiz"; offsetMin: number; correct: boolean; dismissed?: boolean }
		| { kind: "explain"; offsetMin: number; dismissed?: boolean }
		| { kind: "user"; offsetMin: number; text?: string }
		| { kind: "assistant"; offsetMin: number; text?: string }
	>,
): unknown[] {
	const out: unknown[] = [];
	let seq = 0;
	for (const ev of events) {
		seq += 1;
		const ts = baseMs + ev.offsetMin * 60_000;
		if (ev.kind === "probe_skip") {
			out.push({ id: `m-${seq}`, role: "custom", customType: "probe-skipped", content: "", display: true, details: {}, timestamp: ts });
		} else if (ev.kind === "probe_done") {
			const callId = `pd-${seq}`;
			out.push({
				id: `m-${seq}a`,
				role: "assistant",
				timestamp: ts - 1000,
				content: [{ type: "toolCall", id: callId, name: "probe_done", arguments: {} }],
			});
			out.push({
				id: `m-${seq}r`,
				role: "toolResult",
				toolCallId: callId,
				toolName: "probe_done",
				isError: false,
				details: { ok: true },
				timestamp: ts,
			});
		} else if (ev.kind === "probe_quiz") {
			const callId = `pr-${seq}`;
			out.push({
				id: `m-${seq}a`,
				role: "assistant",
				timestamp: ts - 5000,
				content: [{ type: "toolCall", id: callId, name: "probe", arguments: { question: "q" } }],
			});
			out.push({
				id: `m-${seq}r`,
				role: "toolResult",
				toolCallId: callId,
				toolName: "probe",
				isError: false,
				details: { kind: "quiz", correct: ev.correct },
				timestamp: ts,
			});
		} else if (ev.kind === "predict_quiz") {
			const callId = `pred-${seq}`;
			const rawType = ev.quotedType ? '"predict"' : "predict";
			out.push({
				id: `m-${seq}a`,
				role: "assistant",
				timestamp: ts - 5000,
				content: [{ type: "toolCall", id: callId, name: "quiz", arguments: { type: rawType } }],
			});
			out.push({
				id: `m-${seq}r`,
				role: "toolResult",
				toolCallId: callId,
				toolName: "quiz",
				isError: false,
				details: { kind: "quiz", questionType: rawType, correct: ev.correct },
				timestamp: ts,
			});
		} else if (ev.kind === "check_quiz") {
			const callId = `chk-${seq}`;
			out.push({
				id: `m-${seq}a`,
				role: "assistant",
				timestamp: ts - 5000,
				content: [{ type: "toolCall", id: callId, name: "quiz", arguments: { type: "check" } }],
			});
			out.push({
				id: `m-${seq}r`,
				role: "toolResult",
				toolCallId: callId,
				toolName: "quiz",
				isError: false,
				details: {
					kind: "quiz",
					questionType: "check",
					correct: ev.correct,
					...(ev.dismissed ? { dismissed: true } : {}),
				},
				timestamp: ts,
			});
		} else if (ev.kind === "explain") {
			const callId = `exp-${seq}`;
			out.push({
				id: `m-${seq}a`,
				role: "assistant",
				timestamp: ts - 5000,
				content: [{ type: "toolCall", id: callId, name: "explain", arguments: { type: "check" } }],
			});
			out.push({
				id: `m-${seq}r`,
				role: "toolResult",
				toolCallId: callId,
				toolName: "explain",
				isError: false,
				details: { kind: "explain", ...(ev.dismissed ? { dismissed: true } : {}) },
				timestamp: ts,
			});
		} else if (ev.kind === "user") {
			out.push({ id: `m-${seq}`, role: "user", content: ev.text ?? "Értem, folytassuk.", timestamp: ts });
		} else {
			out.push({ id: `m-${seq}`, role: "assistant", content: [{ type: "text", text: ev.text ?? "Magyarázat." }], timestamp: ts });
		}
	}
	return out;
}

function makePracticeMessages(
	baseMs: number,
	outcomes: Array<{ offsetMin: number; outcome: "solved" | "solvedWithHints" | "movedOn" | "surrendered" }>,
): unknown[] {
	const out: unknown[] = [];
	outcomes.forEach((item, idx) => {
		const ts = baseMs + item.offsetMin * 60_000;
		const callId = `conc-${idx + 1}`;
		out.push({
			id: `pm-${idx}a`,
			role: "assistant",
			timestamp: ts - 15_000,
			content: [
				{ type: "toolCall", id: `pose-${idx + 1}`, name: "problem", arguments: { mode: "recall" } },
				{ type: "toolCall", id: callId, name: "conclude", arguments: { outcome: item.outcome } },
			],
		});
		out.push({
			id: `pm-${idx}r1`,
			role: "toolResult",
			toolCallId: `pose-${idx + 1}`,
			toolName: "problem",
			isError: false,
			timestamp: ts - 10_000,
		});
		out.push({
			id: `pm-${idx}r2`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "conclude",
			isError: false,
			timestamp: ts,
		});
	});
	return out;
}

// ─── Lightweight DOM Stub for Pure-DOM E2E Smoke ───────────────────────────

class StubNode {
	nodeName: string;
	children: StubNode[] = [];
	parentNode: StubNode | null = null;
	private _text = "";
	constructor(nodeName: string) {
		this.nodeName = nodeName;
	}
	get textContent(): string {
		if (this.children.length === 0) return this._text;
		return this.children.map((c) => c.textContent).join("");
	}
	set textContent(v: string) {
		this.children = [];
		this._text = String(v ?? "");
	}
	appendChild(child: StubNode): StubNode {
		child.parentNode = this;
		this.children.push(child);
		return child;
	}
	append(...items: Array<StubNode | string>): void {
		for (const item of items) {
			if (typeof item === "string") {
				this.appendChild(new StubTextNode(item));
			} else {
				this.appendChild(item);
			}
		}
	}
	replaceChildren(...items: Array<StubNode | string>): void {
		this.children = [];
		this._text = "";
		this.append(...items);
	}
}

class StubTextNode extends StubNode {
	constructor(text: string) {
		super("#text");
		this.textContent = text;
	}
}

class StubStyle {
	[key: string]: unknown;
	private props = new Map<string, string>();
	setProperty(name: string, value: string): void {
		this.props.set(name, String(value));
		this[name] = String(value);
	}
	getPropertyValue(name: string): string {
		return this.props.get(name) ?? (typeof this[name] === "string" ? (this[name] as string) : "");
	}
}

class StubElement extends StubNode {
	tagName: string;
	className = "";
	title = "";
	disabled = false;
	style: StubStyle = new StubStyle();
	attrs = new Map<string, string>();
	listeners = new Map<string, Array<() => void>>();

	constructor(tag: string) {
		super(tag.toUpperCase());
		this.tagName = tag.toUpperCase();
	}
	setAttribute(name: string, value: string): void {
		this.attrs.set(name, value);
	}
	getAttribute(name: string): string | null {
		return this.attrs.get(name) ?? null;
	}
	addEventListener(type: string, fn: () => void, opts?: { signal?: AbortSignal }): void {
		if (opts?.signal?.aborted) return;
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
		opts?.signal?.addEventListener("abort", () => {
			const cur = this.listeners.get(type);
			if (cur) {
				const idx = cur.indexOf(fn);
				if (idx !== -1) cur.splice(idx, 1);
			}
		}, { once: true });
	}
	click(): void {
		for (const fn of [...(this.listeners.get("click") ?? [])]) {
			fn();
		}
	}
	findAll(predicate: (el: StubElement) => boolean): StubElement[] {
		const out: StubElement[] = [];
		const walk = (node: StubNode) => {
			if (node instanceof StubElement && predicate(node)) out.push(node);
			for (const c of node.children) walk(c);
		};
		walk(this);
		return out;
	}
	findOne(predicate: (el: StubElement) => boolean): StubElement | null {
		return this.findAll(predicate)[0] ?? null;
	}
}

function withStubDocument<T>(fn: () => Promise<T> | T): Promise<T> | T {
	const prevDoc = (globalThis as { document?: unknown }).document;
	(globalThis as { document?: unknown }).document = {
		createElement: (tag: string) => new StubElement(tag),
		createTextNode: (text: string) => new StubTextNode(text),
	};
	const restore = () => {
		if (prevDoc === undefined) {
			delete (globalThis as { document?: unknown }).document;
		} else {
			(globalThis as { document?: unknown }).document = prevDoc;
		}
	};
	try {
		const res = fn();
		if (res && typeof (res as Promise<T>).then === "function") {
			return (res as Promise<T>).finally(restore);
		}
		restore();
		return res;
	} catch (err) {
		restore();
		throw err;
	}
}

const EMOJI_RE = /\p{Extended_Pictographic}/u;

describe("S1: 6-Tier Scale, Pill Budget (<=22ch), Overcharge & Zero Emojis", () => {
	it("classifies exact boundary values {0,59,60,84,85,100,101,119,120,139,140,250} with exact Hungarian labels & <=22ch pill", () => {
		const expected: Array<{ pacePct: number; mult: number; fullLabel: string; id: string }> = [
			{ pacePct: 0, mult: 0.0, fullLabel: "Nagyon húzz bele!", id: "very_behind" },
			{ pacePct: 59, mult: 0.59, fullLabel: "Nagyon húzz bele!", id: "very_behind" },
			{ pacePct: 60, mult: 0.6, fullLabel: "Húzz bele!", id: "behind" },
			{ pacePct: 84, mult: 0.84, fullLabel: "Húzz bele!", id: "behind" },
			{ pacePct: 85, mult: 0.85, fullLabel: "Normál", id: "normal" },
			{ pacePct: 100, mult: 1.0, fullLabel: "Normál", id: "normal" },
			{ pacePct: 101, mult: 1.01, fullLabel: "Gyorsított ↑", id: "accelerated" },
			{ pacePct: 119, mult: 1.19, fullLabel: "Gyorsított ↑", id: "accelerated" },
			{ pacePct: 120, mult: 1.2, fullLabel: "Ultra Speed ↑", id: "ultra" },
			{ pacePct: 139, mult: 1.39, fullLabel: "Ultra Speed ↑", id: "ultra" },
			{ pacePct: 140, mult: 1.4, fullLabel: "GODLIKE tempó ↑", id: "godlike" },
			{ pacePct: 250, mult: 2.5, fullLabel: "GODLIKE tempó ↑", id: "godlike" },
		];

		for (const tc of expected) {
			const tier = classifyMomentumTier(tc.pacePct);
			assert.equal(tier.id, tc.id, `pacePct=${tc.pacePct}`);
			assert.equal(tier.fullLabel, tc.fullLabel, `pacePct=${tc.pacePct}`);
			assert.equal(EMOJI_RE.test(tier.fullLabel), false, "zero emojis in fullLabel");

			for (const todayPct of [0, 42, 100, 112, 300]) {
				const pill = formatPillLabel(todayPct, tc.mult, tc.pacePct, false);
				assert.ok(pill.length <= MOMENTUM_MAX_PILL_CHARS, `pill "${pill}" exceeded 22ch (${pill.length})`);
				assert.equal(EMOJI_RE.test(pill), false, `zero emojis in pill "${pill}"`);
				assert.equal((pill.match(/%/g) ?? []).length, 1, `exactly one % in pill "${pill}"`);
				assert.equal((pill.match(/\d+\.\d{2}x/g) ?? []).length, 1, `exactly one multiplier x in pill "${pill}"`);
			}
		}

		const pausedPill = formatPillLabel(300, 1.85, 185, true);
		assert.equal(pausedPill, "300% · Szünet");
		assert.ok(pausedPill.length <= MOMENTUM_MAX_PILL_CHARS);
		assert.equal((pausedPill.match(/%/g) ?? []).length, 1);
	});
});

describe("S2: Exam-Required Baseline (100% = 1.00x) & Zero Historical Leak", () => {
	it("keeps pacePct < 85 when activeVelocity < 0.85*R even with 3.65h/topic slow history (minutesPerTEU=180) + due practice", () => {
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 10, 0);
		// Active exam: 10 remaining TEU, 5 days until exam, 1 buffer day -> studyDays = 4 -> 2.5 TEU/day
		// Due practice: 3 due, cap 3 -> examReviewOverheadTEU = 3 * 0.30 = 0.90 TEU
		// requiredDailyTEU = 3.40 TEU; budget = 90 min (1.5h) -> requiredExamVelocity R = 3.40 / 1.5 = 2.2667 TEU/h
		// Learner activity: 40 min active, 2 checks passed (0.24 TEU) + 3 user turns (0.12 TEU) = 0.36 TEU
		// activeVelocity = 0.36 / (40/60) = 0.54 TEU/h < 0.85 * 2.2667 (1.9267)
		// Meanwhile historicalVelocity = 60 / 180 = 0.333 TEU/h -> learner IS faster than slow personal avg (+62%)!
		const session: MomentumSessionInput = {
			chatId: "chat-econ-1",
			kind: "teach",
			messages: makeTeachingMessages(base, [
				{ kind: "probe_skip", offsetMin: 0 },
				{ kind: "user", offsetMin: 2 },
				{ kind: "assistant", offsetMin: 10 },
				{ kind: "check_quiz", offsetMin: 18, correct: true },
				{ kind: "user", offsetMin: 26 },
				{ kind: "assistant", offsetMin: 34 },
				{ kind: "check_quiz", offsetMin: 40, correct: true },
				{ kind: "user", offsetMin: 42 },
			]),
		};

		const slowHistorySnap = computeMomentumSnapshot({
			nowMs: base + 45 * 60_000,
			todayKey,
			dayStartHour: 4,
			activeChatId: "chat-econ-1",
			sessions: [session],
			roadmap: makeRoadmap({
				todayIso: todayKey,
				minutesPerTEU: 180,
				reviewOverheadTodayTEU: 0.05, // deliberately poisoned historical review overhead; must be ignored!
				exams: [{ daysUntilExam: 5, bufferDays: 1, totalWorkTEU: 20, remainingWorkTEU: 10 }],
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 3,
		});

		const fastHistorySnap = computeMomentumSnapshot({
			nowMs: base + 45 * 60_000,
			todayKey,
			dayStartHour: 4,
			activeChatId: "chat-econ-1",
			sessions: [session],
			roadmap: makeRoadmap({
				todayIso: todayKey,
				minutesPerTEU: 25,
				reviewOverheadTodayTEU: 2.5,
				exams: [{ daysUntilExam: 5, bufferDays: 1, totalWorkTEU: 20, remainingWorkTEU: 10 }],
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 3,
		});

		assert.equal(slowHistorySnap.hasActiveExams, true);
		assert.ok(slowHistorySnap.pacePct < 85, `expected pacePct < 85, got ${slowHistorySnap.pacePct}`);
		assert.equal(slowHistorySnap.pacePct, fastHistorySnap.pacePct, "minutesPerTEU must NEVER leak into exam-bound pacePct");
		assert.equal(slowHistorySnap.requiredExamVelocity, fastHistorySnap.requiredExamVelocity);
		assert.equal(slowHistorySnap.todayTargetTEU, 3.4);
		assert.ok(
			slowHistorySnap.vsPersonalPct !== null && slowHistorySnap.vsPersonalPct > 0,
			`expected positive vsPersonalPct vs slow history, got ${String(slowHistorySnap.vsPersonalPct)}`,
		);
		assert.equal(slowHistorySnap.examReadinessPct, 50);
		assert.equal(
			slowHistorySnap.todayDeltaPct,
			0,
			"without a persisted same-day baseline, todayDeltaPct must be 0 instead of leaking chat TEU",
		);

		const withBaselineSnap = computeMomentumSnapshot({
			nowMs: base + 45 * 60_000,
			todayKey,
			dayStartHour: 4,
			activeChatId: "chat-econ-1",
			sessions: [session],
			roadmap: makeRoadmap({
				todayIso: todayKey,
				minutesPerTEU: 180,
				reviewOverheadTodayTEU: 0.05,
				exams: [{ daysUntilExam: 5, bufferDays: 1, totalWorkTEU: 20, remainingWorkTEU: 10 }],
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 3,
			persisted: {
				studyDay: todayKey,
				pauses: [],
				dayStartReadinessPct: 45,
			},
		});
		assert.equal(withBaselineSnap.examReadinessPct, 50);
		assert.equal(withBaselineSnap.todayDeltaPct, 5);
	});
});

describe("S3: 7 Seeded Property-Based Invariants (>=200 generated cases each)", () => {
	const CASES = 220;

	it("Prop 1 (220 cases): monotonicity wrt progress/accuracy & exact 6-tier boundaries", () => {
		const rng = makeRng(1001);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 9, 0);
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 10, bufferDays: 2, totalWorkTEU: 16, remainingWorkTEU: 8 }],
		});

		for (let i = 0; i < CASES; i += 1) {
			const lowPassed = Math.floor(rng() * 3);
			const highPassed = lowPassed + 1 + Math.floor(rng() * 5);
			const build = (passedCount: number) => {
				const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
				for (let k = 0; k < passedCount; k += 1) {
					evs.push({ kind: "check_quiz", offsetMin: 2 + k * 2, correct: true });
				}
				evs.push({ kind: "user", offsetMin: 2 + highPassed * 2 + 2 });
				return computeMomentumSnapshot({
					nowMs: base + 60 * 60_000,
					todayKey,
					sessions: [{ chatId: "c1", kind: "teach", messages: makeTeachingMessages(base, evs) }],
					roadmap,
					dailyPracticeCap: 3,
					totalDueTodayCount: 1,
				});
			};

			const sLow = build(lowPassed);
			const sHigh = build(highPassed);
			if (!sLow.isWarmup) {
				assert.ok(
					sHigh.pacePct >= sLow.pacePct,
					`case ${i}: higher progress should not lower pacePct (${sHigh.pacePct} < ${sLow.pacePct})`,
				);
			}

			const randPct = Math.floor(rng() * 301);
			const tier = classifyMomentumTier(randPct);
			if (randPct < 60) assert.equal(tier.id, "very_behind");
			else if (randPct <= 84) assert.equal(tier.id, "behind");
			else if (randPct <= 100) assert.equal(tier.id, "normal");
			else if (randPct <= 119) assert.equal(tier.id, "accelerated");
			else if (randPct <= 139) assert.equal(tier.id, "ultra");
			else assert.equal(tier.id, "godlike");

			const accLow = computeCheckAccuracyFactor(0, 5);
			const accMid = computeCheckAccuracyFactor(2, 5);
			const accHigh = computeCheckAccuracyFactor(5, 5);
			assert.ok(accLow <= accMid && accMid <= accHigh);
		}
	});

	it("Prop 2 (220 cases): zero NaN/Infinity/negative across arbitrary timestamps, empty sessions, zero targets, messy pauses", () => {
		const rng = makeRng(2002);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 8, 0);

		for (let i = 0; i < CASES; i += 1) {
			const badHours = [-5, 0, 4, 23, 24, 99, Number.NaN, 3.5];
			const dayStartHour = badHours[Math.floor(rng() * badHours.length)]!;
			const pauses = Array.from({ length: Math.floor(rng() * 8) }, () => {
				const s = rng() < 0.15 ? Number.NaN : base + Math.floor((rng() - 0.3) * 180) * 60_000;
				const endKind = rng();
				const e =
					endKind < 0.25
						? null
						: endKind < 0.4
							? s - 60_000 // reversed!
							: endKind < 0.5
								? Number.POSITIVE_INFINITY
								: s + Math.floor(rng() * 45) * 60_000;
				return { startMs: s, endMs: e };
			});

			const sessions: MomentumSessionInput[] =
				rng() < 0.25
					? []
					: [
							{
								chatId: `c-${i}`,
								kind: rng() < 0.5 ? "teach" : "practice",
								messages: Array.from({ length: Math.floor(rng() * 12) }, (_, idx) => ({
									id: `m-${idx}`,
									role: idx % 2 === 0 ? "user" : "assistant",
									content: "x",
									timestamp: rng() < 0.2 ? Number.NaN : base + Math.floor(rng() * 300) * 60_000,
								})),
							},
						];

			const snap = computeMomentumSnapshot({
				nowMs: rng() < 0.1 ? Number.NaN : base + Math.floor(rng() * 240) * 60_000,
				todayKey,
				dayStartHour,
				sessions,
				roadmap: makeRoadmap({
					todayIso: todayKey,
					minutesPerTEU: rng() < 0.2 ? 0 : rng() * 250,
					exams:
						rng() < 0.4
							? []
							: [
									{
										daysUntilExam: Math.floor(rng() * 20) - 2,
										bufferDays: Math.floor(rng() * 10),
										totalWorkTEU: rng() < 0.2 ? 0 : rng() * 20,
										remainingWorkTEU: rng() * 10,
									},
								],
				}),
				dailyPracticeCap: Math.floor(rng() * 5),
				totalDueTodayCount: Math.floor(rng() * 10),
				persisted: {
					studyDay: todayKey,
					pauses,
					dailyMinutesBudget: rng() < 0.2 ? Number.NaN : Math.floor(rng() * 500),
				},
			});

			for (const num of [
				snap.activeMinutes,
				snap.todayTargetMinutes,
				snap.todayProgressTEU,
				snap.todayTargetTEU,
				snap.todayProgressPct,
				snap.todayRingPct,
				snap.activeVelocity,
				snap.baselineVelocity,
				snap.historicalVelocity,
				snap.checkAccuracyFactor,
				snap.passedChecks,
				snap.totalChecks,
				snap.cleanStreak,
				snap.paceMultiplier,
				snap.pacePct,
				snap.helperFriction.minutes,
			]) {
				assert.equal(Number.isFinite(num), true, `case ${i}: non-finite metric ${String(num)}`);
				assert.ok(num >= 0, `case ${i}: negative metric ${num}`);
			}
			assert.ok(snap.pillLabel.length <= MOMENTUM_MAX_PILL_CHARS);
		}
	});

	it("Prop 3a (220 cases): injecting arbitrary wrong probe/recall/quiz(probe) turns NEVER lowers pacePct or alters activeMinutes/totalChecks/cleanStreak", () => {
		const rng = makeRng(3003);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 11, 0);
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 7, bufferDays: 1, totalWorkTEU: 12, remainingWorkTEU: 6 }],
		});

		for (let i = 0; i < CASES; i += 1) {
			const cleanEvents: Parameters<typeof makeTeachingMessages>[1] = [
				{ kind: "probe_done", offsetMin: 5 },
				{ kind: "user", offsetMin: 7 },
				{ kind: "assistant", offsetMin: 9 },
				{ kind: "check_quiz", offsetMin: 12, correct: true },
				{ kind: "user", offsetMin: 15 },
				{ kind: "check_quiz", offsetMin: 18, correct: rng() > 0.3 },
			];

			const injectedEvents: Parameters<typeof makeTeachingMessages>[1] = [];
			// Pre-probe wrong turns
			const preCount = 1 + Math.floor(rng() * 4);
			for (let p = 0; p < preCount; p += 1) {
				injectedEvents.push({ kind: "probe_quiz", offsetMin: p, correct: false });
			}
			injectedEvents.push(...cleanEvents);
			// Post-probe wrong quiz(probe) turns at arbitrary timestamps
			const postCount = 1 + Math.floor(rng() * 5);
			for (let q = 0; q < postCount; q += 1) {
				const offsetMin = 6 + Math.floor(rng() * 25);
				injectedEvents.push({ kind: "probe_quiz", offsetMin, correct: false });
			}

			const baseSnap = computeMomentumSnapshot({
				nowMs: base + 40 * 60_000,
				todayKey,
				sessions: [{ chatId: "t1", kind: "teach", messages: makeTeachingMessages(base, cleanEvents) }],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 1,
			});
			const injectedSnap = computeMomentumSnapshot({
				nowMs: base + 40 * 60_000,
				todayKey,
				sessions: [{ chatId: "t1", kind: "teach", messages: makeTeachingMessages(base, injectedEvents) }],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 1,
			});

			assert.ok(
				injectedSnap.pacePct >= baseSnap.pacePct,
				`case ${i}: wrong probe lowered pacePct (${injectedSnap.pacePct} < ${baseSnap.pacePct})`,
			);
			assert.equal(injectedSnap.activeMinutes, baseSnap.activeMinutes, `case ${i}: wrong probe altered activeMinutes`);
			assert.equal(injectedSnap.totalChecks, baseSnap.totalChecks, `case ${i}: wrong probe altered totalChecks`);
			assert.equal(injectedSnap.cleanStreak, baseSnap.cleanStreak, `case ${i}: wrong probe altered cleanStreak`);
		}
	});

	it("Prop 3b (220 cases): post-probe predict_quiz (false vs true) has exact metric parity and ZERO impact on totalChecks/checkAccuracyFactor/cleanStreak", () => {
		const rng = makeRng(3004);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 11, 0);
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 7, bufferDays: 1, totalWorkTEU: 12, remainingWorkTEU: 6 }],
		});

		for (let i = 0; i < CASES; i += 1) {
			const cleanEvents: Parameters<typeof makeTeachingMessages>[1] = [
				{ kind: "probe_done", offsetMin: 5 },
				{ kind: "user", offsetMin: 7 },
				{ kind: "assistant", offsetMin: 9 },
				{ kind: "check_quiz", offsetMin: 12, correct: true },
				{ kind: "user", offsetMin: 15 },
				{ kind: "check_quiz", offsetMin: 18, correct: rng() > 0.3 },
			];

			const predCount = 1 + Math.floor(rng() * 4);
			const falseEvents: Parameters<typeof makeTeachingMessages>[1] = [...cleanEvents];
			const trueEvents: Parameters<typeof makeTeachingMessages>[1] = [...cleanEvents];
			for (let q = 0; q < predCount; q += 1) {
				const offsetMin = 8 + Math.floor(rng() * 15);
				const quotedType = rng() < 0.5;
				falseEvents.push({ kind: "predict_quiz", offsetMin, correct: false, quotedType });
				trueEvents.push({ kind: "predict_quiz", offsetMin, correct: true, quotedType });
			}

			const baseSnap = computeMomentumSnapshot({
				nowMs: base + 40 * 60_000,
				todayKey,
				sessions: [{ chatId: "t1", kind: "teach", messages: makeTeachingMessages(base, cleanEvents) }],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 1,
			});
			const snapFalse = computeMomentumSnapshot({
				nowMs: base + 40 * 60_000,
				todayKey,
				sessions: [{ chatId: "t1", kind: "teach", messages: makeTeachingMessages(base, falseEvents) }],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 1,
			});
			const snapTrue = computeMomentumSnapshot({
				nowMs: base + 40 * 60_000,
				todayKey,
				sessions: [{ chatId: "t1", kind: "teach", messages: makeTeachingMessages(base, trueEvents) }],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 1,
			});

			assert.equal(snapFalse.pacePct, snapTrue.pacePct, `case ${i}: predict false vs true differed on pacePct`);
			assert.equal(snapFalse.activeMinutes, snapTrue.activeMinutes, `case ${i}: predict false vs true differed on activeMinutes`);
			assert.equal(snapFalse.todayProgressTEU, snapTrue.todayProgressTEU, `case ${i}: predict false vs true differed on TEU`);
			assert.ok(snapFalse.todayProgressTEU > baseSnap.todayProgressTEU, `case ${i}: post-probe predict must credit substantive TEU`);
			assert.equal(snapFalse.totalChecks, baseSnap.totalChecks, `case ${i}: predict altered totalChecks`);
			assert.equal(snapFalse.checkAccuracyFactor, baseSnap.checkAccuracyFactor, `case ${i}: predict altered checkAccuracyFactor`);
			assert.equal(snapFalse.cleanStreak, baseSnap.cleanStreak, `case ${i}: predict altered cleanStreak`);
		}
	});

	it("Prop 4 (220 cases): dayStartHour=4 rollover (00:00..03:59 -> prev day, 04:00..23:59 -> curr day)", () => {
		const rng = makeRng(4004);
		for (let i = 0; i < CASES; i += 1) {
			const day = 2 + Math.floor(rng() * 26); // 02..27 in June 2026
			const hour = Math.floor(rng() * 24);
			const minute = Math.floor(rng() * 60);
			const ts = localMs(2026, 6, day, hour, minute);
			const got = getStudyDayKey(ts, 4);
			const expectedDay = hour < 4 ? day - 1 : day;
			const expected = `2026-06-${String(expectedDay).padStart(2, "0")}`;
			assert.equal(got, expected, `case ${i}: day=${day} ${hour}:${minute} -> ${got} != ${expected}`);
		}
	});

	it("Prop 5 (220 cases + explicit >=20m): inserting >10m idle gaps preserves pacePct at >=20m active and protects downside <=100% below ramp", () => {
		const rng = makeRng(5005);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 9, 0);
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 10, remainingWorkTEU: 6 }],
		});

		for (let i = 0; i < CASES; i += 1) {
			const nTurns = 3 + Math.floor(rng() * 5);
			const offsets: number[] = [0];
			for (let k = 1; k < nTurns; k += 1) {
				offsets.push(offsets[k - 1]! + 1 + Math.floor(rng() * 5));
			}
			const splitAt = 1 + Math.floor(rng() * (nTurns - 1));
			const idleGapMin = 11 + Math.floor(rng() * 90); // strictly > 10m

			const mkMsgs = (shifted: boolean) => {
				const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
				offsets.forEach((off, idx) => {
					const actual = shifted && idx >= splitAt ? off + idleGapMin : off;
					if (idx % 2 === 0) evs.push({ kind: "user", offsetMin: actual + 1 });
					else evs.push({ kind: "check_quiz", offsetMin: actual + 1, correct: true });
				});
				return makeTeachingMessages(base, evs);
			};

			const before = computeMomentumSnapshot({
				nowMs: base + 180 * 60_000,
				todayKey,
				sessions: [{ chatId: "g1", kind: "teach", messages: mkMsgs(false) }],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 1,
			});
			const after = computeMomentumSnapshot({
				nowMs: base + 180 * 60_000,
				todayKey,
				sessions: [{ chatId: "g1", kind: "teach", messages: mkMsgs(true) }],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 1,
			});

			if (after.activeMinutes >= MOMENTUM_UPSIDE_RAMP_MINUTES) {
				assert.ok(
					after.pacePct >= before.pacePct,
					`case ${i} (>=20m): inserting ${idleGapMin}m idle gap dropped pacePct (${after.pacePct} < ${before.pacePct})`,
				);
			} else {
				assert.ok(
					after.pacePct >= Math.min(100, before.pacePct),
					`case ${i} (<20m ramp): inserting ${idleGapMin}m idle gap violated downside guard (${after.pacePct} < min(100, ${before.pacePct}))`,
				);
			}
		}

		// Explicit >=20m active case so the >= MOMENTUM_UPSIDE_RAMP_MINUTES branch is guaranteed non-empty
		const longOffsets = [0, 4, 8, 12, 16, 20, 24, 28];
		const mkLong = (shifted: boolean) => {
			const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
			longOffsets.forEach((off, idx) => {
				const actual = shifted && idx >= 4 ? off + 20 : off;
				if (idx % 2 === 0) evs.push({ kind: "user", offsetMin: actual + 1 });
				else evs.push({ kind: "check_quiz", offsetMin: actual + 1, correct: true });
			});
			return makeTeachingMessages(base, evs);
		};
		const longBefore = computeMomentumSnapshot({
			nowMs: base + 180 * 60_000,
			todayKey,
			sessions: [{ chatId: "g-long", kind: "teach", messages: mkLong(false) }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		const longAfter = computeMomentumSnapshot({
			nowMs: base + 180 * 60_000,
			todayKey,
			sessions: [{ chatId: "g-long", kind: "teach", messages: mkLong(true) }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.ok(
			longAfter.activeMinutes >= MOMENTUM_UPSIDE_RAMP_MINUTES,
			`explicit >=20m case must stay >= ${MOMENTUM_UPSIDE_RAMP_MINUTES}m active, got ${longAfter.activeMinutes}`,
		);
		assert.ok(
			longAfter.pacePct >= longBefore.pacePct,
			`explicit >=20m case dropped pacePct (${longAfter.pacePct} < ${longBefore.pacePct})`,
		);
	});

	it("Prop 6 (220 cases): increasing historical minutesPerTEU NEVER inflates exam-bound pacePct", () => {
		const rng = makeRng(6006);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 13, 0);

		for (let i = 0; i < CASES; i += 1) {
			const fastMinPerTeu = 15 + Math.floor(rng() * 45);
			const slowMinPerTeu = fastMinPerTeu + 10 + Math.floor(rng() * 120);
			const rem = 1 + rng() * 15;
			const days = 1 + Math.floor(rng() * 20);
			const due = Math.floor(rng() * 5);

			const session: MomentumSessionInput = {
				chatId: "m1",
				kind: "teach",
				messages: makeTeachingMessages(base, [
					{ kind: "probe_skip", offsetMin: 0 },
					{ kind: "user", offsetMin: 2 },
					{ kind: "check_quiz", offsetMin: 6, correct: true },
					{ kind: "user", offsetMin: 10 },
				]),
			};

			const sFast = computeMomentumSnapshot({
				nowMs: base + 20 * 60_000,
				todayKey,
				sessions: [session],
				roadmap: makeRoadmap({
					todayIso: todayKey,
					minutesPerTEU: fastMinPerTeu,
					exams: [{ daysUntilExam: days, bufferDays: 1, totalWorkTEU: rem + 5, remainingWorkTEU: rem }],
				}),
				dailyPracticeCap: 3,
				totalDueTodayCount: due,
			});
			const sSlow = computeMomentumSnapshot({
				nowMs: base + 20 * 60_000,
				todayKey,
				sessions: [session],
				roadmap: makeRoadmap({
					todayIso: todayKey,
					minutesPerTEU: slowMinPerTeu,
					exams: [{ daysUntilExam: days, bufferDays: 1, totalWorkTEU: rem + 5, remainingWorkTEU: rem }],
				}),
				dailyPracticeCap: 3,
				totalDueTodayCount: due,
			});

			assert.ok(
				sSlow.pacePct <= sFast.pacePct,
				`case ${i}: slower history inflated pacePct (${sSlow.pacePct} > ${sFast.pacePct})`,
			);
			assert.equal(sSlow.pacePct, sFast.pacePct);
		}
	});

	it("Prop 7 (220 cases): probe/recall/predict (right or wrong) & post-probe explain NEVER break cleanStreak (and probe/predict never increment it)", () => {
		const rng = makeRng(7007);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 14, 0);
		const roadmap = makeRoadmap({ todayIso: todayKey });

		for (let i = 0; i < CASES; i += 1) {
			const trailingClean = 1 + Math.floor(rng() * 8);
			const baseEvents: Parameters<typeof makeTeachingMessages>[1] = [
				{ kind: "probe_skip", offsetMin: 0 },
				{ kind: "check_quiz", offsetMin: 2, correct: false },
			];
			for (let k = 0; k < trailingClean; k += 1) {
				baseEvents.push({ kind: "check_quiz", offsetMin: 5 + k * 2, correct: true });
			}

			const noiseEvents: Parameters<typeof makeTeachingMessages>[1] = [...baseEvents];
			const extraNoise = 1 + Math.floor(rng() * 6);
			for (let n = 0; n < extraNoise; n += 1) {
				const off = 5 + trailingClean * 2 + 1 + n;
				const roll = rng();
				if (roll < 0.34) {
					noiseEvents.push({ kind: "explain", offsetMin: off });
				} else if (roll < 0.67) {
					noiseEvents.push({ kind: "predict_quiz", offsetMin: off, correct: rng() < 0.5, quotedType: rng() < 0.5 });
				} else {
					noiseEvents.push({ kind: "probe_quiz", offsetMin: off, correct: rng() < 0.5 });
				}
			}

			const snapBase = computeMomentumSnapshot({
				nowMs: base + 60 * 60_000,
				todayKey,
				sessions: [{ chatId: "st1", kind: "teach", messages: makeTeachingMessages(base, baseEvents) }],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
			});
			const snapNoise = computeMomentumSnapshot({
				nowMs: base + 60 * 60_000,
				todayKey,
				sessions: [{ chatId: "st1", kind: "teach", messages: makeTeachingMessages(base, noiseEvents) }],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
			});

			assert.equal(snapBase.cleanStreak, trailingClean, `case ${i}: baseline streak`);
			assert.equal(snapNoise.cleanStreak, trailingClean, `case ${i}: explain/probe/predict changed cleanStreak`);
		}
		assert.equal(computeCleanStreak([]), 0);
	});
});

describe("S4: Helper Friction (>=12m active side-chat) & Bare SVG Ring", () => {
	it("activates at >=12m side-chat, stays false <12m or after >10m idle or check reset, and renders bare SVG dot without xmlns", () => {
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 15, 0);
		const isoAt = (min: number) => new Date(base + min * 60_000).toISOString();

		const shortSession: MomentumSessionInput = {
			chatId: "s-short",
			kind: "teach",
			messages: makeTeachingMessages(base, [{ kind: "probe_skip", offsetMin: 0 }]),
			sideChats: [{ messages: [{ at: isoAt(1) }, { at: isoAt(6) }, { at: isoAt(12) }] }], // 11 min
		};
		assert.equal(computeHelperFriction(shortSession, todayKey).active, false);

		const longSession: MomentumSessionInput = {
			chatId: "s-long",
			kind: "teach",
			messages: makeTeachingMessages(base, [{ kind: "probe_skip", offsetMin: 0 }]),
			sideChats: [{ messages: [{ at: isoAt(0) }, { at: isoAt(4) }, { at: isoAt(8) }, { at: isoAt(13) }] }], // 13 min
		};
		const longFriction = computeHelperFriction(longSession, todayKey);
		assert.equal(longFriction.active, true);
		assert.equal(longFriction.minutes, 13);
		assert.equal(longFriction.message, "Mellékszál: 13 p — vizsgamagos részlet, vagy továbblépsz?");

		// Fallback custom side-question markers when sideChats absent
		const fallbackSession: MomentumSessionInput = {
			chatId: "s-fb",
			kind: "teach",
			messages: [
				{ id: "m0", role: "custom", customType: "side-question", timestamp: base },
				{ id: "m1", role: "custom", customType: "side-question-told", timestamp: base + 6 * 60_000 },
				{ id: "m2", role: "custom", customType: "side-question", timestamp: base + 12 * 60_000 },
			],
		};
		const fbFriction = computeHelperFriction(fallbackSession, todayKey);
		assert.equal(fbFriction.active, true);
		assert.equal(fbFriction.minutes, 12);

		// Reset after graded check
		const resetSession: MomentumSessionInput = {
			chatId: "s-reset",
			kind: "teach",
			messages: makeTeachingMessages(base, [
				{ kind: "probe_skip", offsetMin: 0 },
				{ kind: "check_quiz", offsetMin: 14, correct: true },
			]),
			sideChats: [{ messages: [{ at: isoAt(0) }, { at: isoAt(6) }, { at: isoAt(13) }] }],
		};
		assert.equal(computeHelperFriction(resetSession, todayKey).active, false);

		// Bare SVG ring check: no xmlns/http, amber dot present iff hasFriction=true
		const svgWithDot = buildProgressRingSvg(72, "#0d9488", { hasFriction: true });
		const svgNoDot = buildProgressRingSvg(72, "#0d9488", { hasFriction: false });
		assert.ok(svgWithDot.startsWith("<svg "));
		assert.equal(svgWithDot.includes("xmlns"), false);
		assert.equal(svgWithDot.includes('cx="13.5" cy="2.5"'), true);
		assert.equal(svgNoDot.includes('cx="13.5" cy="2.5"'), false);
	});
});

describe("S5: Backward Compat, Zero-Write Reads & 04:00 Rollover", () => {
	it("loads legacy exam-planner.json without momentum, omits momentum in withStatePreserved, and clamps overnight pauses in memory", () => {
		const dir = makeTempDir();
		const legacyState: ExamPlannerState = {
			version: 2,
			revision: 3,
			courses: [],
			topics: [],
		};
		fs.writeFileSync(path.join(dir, "exam-planner.json"), JSON.stringify(legacyState, null, "\t") + "\n", "utf8");

		const store = new ExamPlannerStore(dir);
		const loaded = store.load();
		assert.equal(loaded.recoveryWarning, null);
		assert.equal("momentum" in loaded.state, false);

		const preserved = withStatePreserved(loaded.state, { revision: 4 });
		assert.equal("momentum" in preserved, false);

		// Overnight open pause from 2026-06-14 23:30 should clamp/prune purely in memory on 2026-06-15 09:00
		const overnightStart = localMs(2026, 6, 14, 23, 30);
		const nextMorning = localMs(2026, 6, 15, 9, 0);
		const norm = normalizePauseIntervals([{ startMs: overnightStart, endMs: null }], {
			nowMs: nextMorning,
			todayKey: "2026-06-15",
			dayStartHour: 4,
			persistedStudyDay: "2026-06-14",
		});
		assert.equal(norm.isPausedNow, false);
		assert.deepEqual(norm.intervals, []);

		// Probe-only teaching chat stays neutral warmup (1.00x / 100%)
		const probeOnlyBase = localMs(2026, 6, 15, 9, 0);
		const probeOnly = computeMomentumSnapshot({
			nowMs: probeOnlyBase + 10 * 60_000,
			todayKey: "2026-06-15",
			sessions: [
				{
					chatId: "p-only",
					kind: "teach",
					messages: makeTeachingMessages(probeOnlyBase, [
						{ kind: "probe_quiz", offsetMin: 1, correct: false },
						{ kind: "probe_quiz", offsetMin: 4, correct: false },
					]),
				},
			],
			roadmap: makeRoadmap({ todayIso: "2026-06-15" }),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		assert.equal(probeOnly.isWarmup, true);
		assert.equal(probeOnly.paceMultiplier, 1.0);
		assert.equal(probeOnly.pacePct, 100);
		assert.equal(probeOnly.activeMinutes, 0);
		assert.equal(computeMomentumActiveMs({ kind: "teach", messages: [] }, "2026-06-15"), 0);
	});
});

describe("S6: Real C-03 E2E Integration Smoke (Backend -> Debounced Event -> Main Pill -> Popover -> RPC Round-Trip -> Today View)", () => {
	it("flows real backend events to live top-bar pill mutation, pure-DOM popover, Pause & Sound persistence, and renderTodayView bar", async () => {
		await withStubDocument(async () => {
			const dataDir = makeTempDir("exam-planner-e2e-");
			const nowMs = Date.now();
			const todayKey = getStudyDayKey(nowMs, 4);
			const sessionBaseMs = nowMs - 20 * 60_000;
			const chatId = "chat-e2e-1";

			// Build an active teaching session with 2 clean checks + explain + 13m side-chat friction
			const makeChatRecord = (extraChecks: number): ChatRecord => {
				const evs: Parameters<typeof makeTeachingMessages>[1] = [
					{ kind: "probe_skip", offsetMin: 0 },
					{ kind: "user", offsetMin: 1 },
					{ kind: "check_quiz", offsetMin: 3, correct: true },
					{ kind: "explain", offsetMin: 4 },
					{ kind: "check_quiz", offsetMin: 5, correct: true },
				];
				for (let k = 0; k < extraChecks; k += 1) {
					evs.push({ kind: "check_quiz", offsetMin: 6 + k, correct: true });
				}
				const sideStart = sessionBaseMs + (7 + extraChecks) * 60_000;
				return {
					id: chatId,
					title: "Közgazdaságtan gyakorló",
					createdAt: new Date(sessionBaseMs).toISOString(),
					updatedAt: new Date(nowMs).toISOString(),
					kind: "teach",
					messages: makeTeachingMessages(sessionBaseMs, evs),
					sideChats: [
						{
							id: "sc-1",
							anchor: { messageId: "m1", partId: "m1-t0", blockIndex: 0, blockText: "x" },
							open: true,
							createdAt: new Date(sideStart).toISOString(),
							messages: [
								{ id: "sm1", role: "user", text: "q1", at: new Date(sideStart).toISOString() },
								{ id: "sm2", role: "assistant", text: "a1", at: new Date(sideStart + 4 * 60_000).toISOString() },
								{ id: "sm3", role: "user", text: "q2", at: new Date(sideStart + 8 * 60_000).toISOString() },
								{ id: "sm4", role: "assistant", text: "a2", at: new Date(sideStart + 13 * 60_000).toISOString() },
							],
						},
					],
				} as unknown as ChatRecord;
			};

			let currentRecord = makeChatRecord(0);
			const practiceRecord: ChatRecord = {
				id: "chat-prac-1",
				title: "Gyakorlás 1",
				createdAt: new Date(sessionBaseMs).toISOString(),
				updatedAt: new Date(nowMs).toISOString(),
				kind: "practice",
				messages: makePracticeMessages(sessionBaseMs, [
					{ offsetMin: 2, outcome: "solved" },
					{ offsetMin: 5, outcome: "solved" },
				]),
			} as unknown as ChatRecord;

			type BackendServerEvent = Parameters<Parameters<PluginBackendContext["events"]["on"]>[0]>[0];
			const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
			const serverEventListeners: Array<(event: BackendServerEvent) => void> = [];
			const frontendNotifListeners: Array<(event: PluginNotification) => void> = [];
			const backendAbort = new AbortController();
			const frontendAbort = new AbortController();

			const backendCtx = {
				manifest: {
					apiVersion: 1,
					id: "exam-planner",
					name: "Vizsgatervező",
					version: "4.3.0",
					minAppVersion: "0.7.0",
				},
				directory: dataDir,
				dataDirectory: dataDir,
				signal: backendAbort.signal,
				cleanup: () => undefined,
				learning: {
					directory: dataDir,
					listSessions: (): ChatListItem[] => [
						{
							id: chatId,
							title: currentRecord.title,
							kind: "teach",
							createdAt: currentRecord.createdAt,
							updatedAt: currentRecord.updatedAt,
							messageCount: currentRecord.messages.length,
							phase: "teach",
							busy: false,
							compacting: false,
							pendingQuestion: false,
							pendingProblem: false,
						} as unknown as ChatListItem,
						{
							id: practiceRecord.id,
							title: practiceRecord.title,
							kind: "practice",
							createdAt: practiceRecord.createdAt,
							updatedAt: practiceRecord.updatedAt,
							messageCount: practiceRecord.messages.length,
							phase: "practice",
							busy: false,
							compacting: false,
							pendingQuestion: false,
							pendingProblem: false,
						} as unknown as ChatListItem,
					],
					getSession: (id: string) => {
						if (id === chatId) return currentRecord;
						if (id === practiceRecord.id) return practiceRecord;
						return null;
					},
					graph: () => ({
						nodes: [],
						propositions: [],
						edges: [],
						logicalEdges: [],
						impLinks: [],
						chains: [],
						sessions: {},
						fileSources: {},
						nodeSessions: {},
						clusters: [],
					}),
				},
				inference: {
					catalog: async () => ({
						models: [],
						defaults: null,
						rolePins: {},
						slots: { strong: null, cheap: null, vision: null },
						providers: [],
					}),
					stream: async function* () {
						throw new Error("unused");
					},
					complete: async () => {
						throw new Error("unused");
					},
				},
				registerInstructions: () => () => undefined,
				registerTools: () => () => undefined,
				handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
					rpcHandlers.set(name, fn);
					return () => rpcHandlers.delete(name);
				},
				events: {
					on: (listener: (event: BackendServerEvent) => void) => {
						serverEventListeners.push(listener);
						return () => {
							const idx = serverEventListeners.indexOf(listener);
							if (idx !== -1) serverEventListeners.splice(idx, 1);
						};
					},
					emit: (topic: string, data?: unknown) => {
						const notif: PluginNotification = { pluginId: "exam-planner", topic, data };
						for (const l of [...frontendNotifListeners]) l(notif);
					},
				},
			} as unknown as PluginBackendContext;

			const disposeBackend = activateBackend(backendCtx);

			// Seed a real course & topics via backend RPC (so exam readiness & active exams exist)
			const futureExamDate = new Date(nowMs + 10 * 86_400_000).toISOString().slice(0, 10);
			const createdCourse = (await rpcHandlers.get("save-course")!({
				name: "Közgazdaságtan",
				color: "#2563eb",
				examDate: futureExamDate,
				bufferDays: 1,
				todayIso: todayKey,
			})) as PlannerSnapshot;
			const courseId = createdCourse.state.courses[0]!.id;
			await rpcHandlers.get("bulk-add-topics")!({
				courseId,
				text: "1. Mikroökonómia\n2. Makroökonómia\n3. Pénzügytan",
				todayIso: todayKey,
			});

			// Verify get-momentum read performs 0 disk writes
			const stateFilePath = path.join(dataDir, "exam-planner.json");
			const rawBeforeRead = fs.readFileSync(stateFilePath, "utf8");
			const readSnap = (await rpcHandlers.get("get-momentum")!({ activeChatId: chatId })) as MomentumSnapshot;
			assert.equal(fs.readFileSync(stateFilePath, "utf8"), rawBeforeRead, "get-momentum must NOT write to disk");
			assert.equal(readSnap.cleanStreak, 4);
			assert.equal(readSnap.helperFriction.active, true);

			// Wire real frontend activation
			const actions = new Map<string, PluginAction>();
			const placements: PluginActionPlacement[] = [];
			let refreshCount = 0;
			let openedViewId: string | null = null;
			let activeDialogContainer: StubElement | null = null;
			const getDialogContainer = (): StubElement | null => activeDialogContainer;
			let activeDialogAbort: AbortController | null = null;
			const mountedButtons: Array<{ label: string; onClick: () => void; host: StubElement }> = [];

			const frontendCtx = {
				manifest: backendCtx.manifest,
				signal: frontendAbort.signal,
				cleanup: () => undefined,
				registerView: () => () => undefined,
				registerAction: (action: PluginAction) => {
					actions.set(action.id, action);
					return () => actions.delete(action.id);
				},
				placeAction: (placement: PluginActionPlacement) => {
					placements.push(placement);
					return () => {
						const idx = placements.indexOf(placement);
						if (idx !== -1) placements.splice(idx, 1);
					};
				},
				refreshActions: () => {
					refreshCount += 1;
				},
				registerSettings: () => () => undefined,
				registerToolRenderer: () => () => undefined,
				call: async <T = unknown>(op: string, input?: unknown): Promise<T> => {
					const handler = rpcHandlers.get(op);
					assert.ok(handler, `missing RPC handler: ${op}`);
					return (await handler(input)) as T;
				},
				onNotification: (listener: (event: PluginNotification) => void) => {
					frontendNotifListeners.push(listener);
					return () => {
						const idx = frontendNotifListeners.indexOf(listener);
						if (idx !== -1) frontendNotifListeners.splice(idx, 1);
					};
				},
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: {
					pathname: () => `/chat/${chatId}`,
					openSession: () => undefined,
					openHome: () => undefined,
					openView: (id: string) => {
						openedViewId = id;
					},
					openSettings: () => undefined,
				},
				ui: {
					mountButton: (
						host: HTMLElement,
						props: { label: string; onClick: () => void },
						opts: { signal: AbortSignal },
					) => {
						const stubHost = host as unknown as StubElement;
						const btn = new StubElement("button");
						btn.textContent = props.label;
						btn.addEventListener("click", props.onClick, opts);
						stubHost.replaceChildren(btn);
						const entry = { label: props.label, onClick: props.onClick, host: stubHost };
						mountedButtons.push(entry);
						return {
							update: () => undefined,
							dispose: () => stubHost.replaceChildren(),
						};
					},
					mountBadge: (host: HTMLElement, props: { text: string }) => {
						(host as unknown as StubElement).textContent = props.text;
						return { update: () => undefined, dispose: () => undefined };
					},
					openDialog: (props: PluginDialogProps) => {
						activeDialogAbort?.abort();
						activeDialogAbort = new AbortController();
						activeDialogContainer = new StubElement("div");
						if (typeof props.content === "function") {
							props.content(activeDialogContainer as unknown as HTMLElement, activeDialogAbort.signal);
						}
						return {
							update: () => undefined,
							dispose: () => {
								activeDialogAbort?.abort();
								activeDialogContainer = null;
							},
						};
					},
				},
			} as unknown as PluginFrontendContext;

			const disposeFrontend = activateFrontend(frontendCtx);

			try {
				// Wait for initial async hydrate
				await new Promise((r) => setTimeout(r, 30));

				const topBarPlacement = placements.find((p) => p.location === "top-bar");
				assert.ok(topBarPlacement, "top-bar placement registered");
				assert.deepEqual(
					topBarPlacement.location === "top-bar" ? topBarPlacement.sessions : [],
					["teaching", "practice"],
				);

				const pillAction = actions.get("exam-planner-momentum");
				assert.ok(pillAction, "momentum action registered");
				assert.ok(pillAction.name.length <= MOMENTUM_MAX_PILL_CHARS);
				assert.ok(pillAction.icon?.startsWith("<svg "));
				assert.equal(pillAction.icon?.includes("xmlns"), false);
				assert.equal(pillAction.icon?.includes('cx="13.5" cy="2.5"'), true, "friction dot present on SVG");

				// Trigger real backend events (turn-settled + record-changed + side-chats-changed) -> 200ms debounced emit
				const refreshesBefore = refreshCount;
				currentRecord = makeChatRecord(8); // push into high-speed / overcharge!
				for (const l of serverEventListeners) {
					l({ type: "turn-settled", chatId });
					l({ type: "record-changed", chatId });
					l({ type: "side-chats-changed", chatId });
				}
				await new Promise((r) => setTimeout(r, 280));
				assert.ok(refreshCount > refreshesBefore, "debounced momentum-updated triggered refreshActions()");
				assert.ok(pillAction.name.length <= MOMENTUM_MAX_PILL_CHARS);

				// Open popover via action.run
				pillAction.run({
					placement: "top-bar",
					surface: "session",
					sessionId: chatId,
					kind: "teaching",
				} as unknown as PluginActionContext);

				await new Promise((r) => setTimeout(r, 30));
				const dialogEl = getDialogContainer();
				assert.ok(dialogEl, "popover dialog mounted");
				const dialogText = dialogEl.textContent;
				const readinessCard = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-readiness") === "true");
				assert.ok(readinessCard, `expected exam readiness card in popover, got: ${dialogText}`);
				assert.ok(readinessCard.textContent.includes("Teljes vizsga"), `expected Teljes vizsga label in readiness card, got: ${readinessCard.textContent}`);
				assert.equal(dialogText.includes("Saját átlagodhoz képest"), false, "popover must omit contradictory vsPersonalPct line");
				assert.ok(dialogText.includes("Mellékszál: 13 p"), `expected helper friction in popover, got: ${dialogText}`);
				assert.ok(dialogText.includes("tiszta sorozat"), `expected clean streak badge in popover, got: ${dialogText}`);

				// Round-trip Pause toggle via popover button
				const pauseBtn = dialogEl.findOne(
					(el) => el.tagName === "BUTTON" && el.textContent.includes("Pihenő"),
				);
				assert.ok(pauseBtn, "Pause button present in popover");
				pauseBtn.click();
				await new Promise((r) => setTimeout(r, 40));
				assert.ok(pillAction.name.endsWith("· Szünet"), `pill should show paused state, got "${pillAction.name}"`);
				const persistedAfterPause = JSON.parse(fs.readFileSync(stateFilePath, "utf8")) as ExamPlannerState;
				assert.equal(persistedAfterPause.momentum?.pauses.length, 1);
				assert.equal(persistedAfterPause.momentum?.pauses[0]?.endMs, null);

				// Round-trip Sound toggle via popover button
				const soundBtn = dialogEl.findOne(
					(el) => el.tagName === "BUTTON" && el.textContent === "Hang: Ki",
				);
				assert.ok(soundBtn, "Sound button starts OFF (Hang: Ki)");
				soundBtn.click();
				await new Promise((r) => setTimeout(r, 40));
				const soundBtnOn = dialogEl.findOne(
					(el) => el.tagName === "BUTTON" && el.textContent === "Hang: Be",
				);
				assert.ok(soundBtnOn, "Sound button toggled to Hang: Be");
				const persistedAfterSound = JSON.parse(fs.readFileSync(stateFilePath, "utf8")) as ExamPlannerState;
				assert.equal(persistedAfterSound.momentum?.soundEnabled, true);

				// Fail-silent WebAudio chime when AudioContext missing
				assert.equal(playMomentumChime("godlike"), false);

				// Click Vizsgatervező action in popover
				const openPlannerBtn = dialogEl.findOne(
					(el) => el.tagName === "BUTTON" && el.textContent === "Vizsgatervező",
				);
				assert.ok(openPlannerBtn);
				openPlannerBtn.click();
				assert.equal(openedViewId, "planner");

				// Verify renderTodayView hides duplicate momentum bar when pillHidden is false, shows readiness in .ep-today-context, and shows inline stealth summary when pillHidden is true
				const fullSnap = (await rpcHandlers.get("get-state")!({ todayIso: todayKey })) as PlannerSnapshot;
				assert.ok(fullSnap.momentum, "PlannerSnapshot includes momentum");
				const todayEl = renderTodayView(frontendCtx, fullSnap, frontendAbort.signal, {
					launchingKeys: new Set(),
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
					onOpenCoursesTab: () => undefined,
				}) as unknown as StubElement;
				const momBar = todayEl.findOne((el) => el.getAttribute("data-ep-momentum-bar") === "true");
				assert.equal(momBar, null, "renderTodayView omits duplicate momentum bar when sidebar widget is visible");
				const todayCtx = todayEl.findOne((el) => el.className.includes("ep-today-context"));
				assert.ok(todayCtx, "renderTodayView renders compact .ep-today-context strip");
				assert.ok(todayCtx.textContent.includes("% kész"));
				const stealthSnap: PlannerSnapshot = {
					...fullSnap,
					momentum: { ...fullSnap.momentum, pillHidden: true },
				};
				const stealthTodayEl = renderTodayView(frontendCtx, stealthSnap, frontendAbort.signal, {
					launchingKeys: new Set(),
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
					onOpenCoursesTab: () => undefined,
				}) as unknown as StubElement;
				const stealthBtn = stealthTodayEl.findOne((el) => el.className.includes("ep-today-stealth-btn"));
				assert.ok(stealthBtn, "Stealth mode renders compact inline summary inside .ep-today-context");

				// Also verify compact bar overcharge / Bónusz rendering directly
				const bonusBar = renderMomentumCompactBar({
					...fullSnap.momentum,
					paused: false,
					todayProgressPct: 112,
					todayRingPct: 100,
					isOvercharged: true,
					cleanStreak: 5,
				}) as unknown as StubElement;
				assert.ok(bonusBar.textContent.includes("112% · Bónusz"));
				assert.ok(bonusBar.textContent.includes("5× tiszta sorozat"));
			} finally {
				disposeFrontend();
				frontendAbort.abort();
				disposeBackend();
				backendAbort.abort();
			}
		});
	});
});

// ─── lh-7u1: Focus Blocks, Window-Switch Telemetry, Live Tick, 1s Clock & Stealth Toggle ───

class StubEventTarget {
	private map = new Map<string, Array<() => void>>();
	addEventListener(type: string, fn: () => void, opts?: { signal?: AbortSignal }): void {
		if (opts?.signal?.aborted) return;
		const list = this.map.get(type) ?? [];
		list.push(fn);
		this.map.set(type, list);
		opts?.signal?.addEventListener(
			"abort",
			() => {
				const cur = this.map.get(type);
				if (cur) {
					const idx = cur.indexOf(fn);
					if (idx !== -1) cur.splice(idx, 1);
				}
			},
			{ once: true },
		);
	}
	dispatch(type: string): void {
		for (const fn of [...(this.map.get(type) ?? [])]) {
			fn();
		}
	}
	listenerCount(type?: string): number {
		if (type) return (this.map.get(type) ?? []).length;
		let total = 0;
		for (const list of this.map.values()) total += list.length;
		return total;
	}
}

describe("lh-7u1 S1: Micro-Glance (<10s) Neutrality, Route Scope & Engagement", () => {
	it("parses /chat/<id> and excludes /chat/new, home, and plugin views", () => {
		assert.equal(parseChatIdFromPathname("/chat/lesson-42"), "lesson-42");
		assert.equal(parseChatIdFromPathname("/chat/lesson%2099?tab=1#top"), "lesson 99");
		assert.equal(parseChatIdFromPathname("/chat/new"), null);
		assert.equal(parseChatIdFromPathname("/chat/NEW?x=1"), null);
		assert.equal(parseChatIdFromPathname("/"), null);
		assert.equal(parseChatIdFromPathname("/plugins/exam-planner/planner"), null);
	});

	it("tracks blur/focus/visibility/route transitions with <10s ignore, /plugins/* active continuity, /chat/new exclusion & re-queue on failure", async () => {
		const win = new StubEventTarget() as StubEventTarget & { navigation?: StubEventTarget };
		const nav = new StubEventTarget();
		win.navigation = nav;
		const doc = new StubEventTarget() as StubEventTarget & {
			visibilityState: string;
			hasFocus: () => boolean;
		};
		doc.visibilityState = "visible";
		let focused = true;
		doc.hasFocus = () => focused;

		let currentPath = "/";
		let clock = 1_700_000_000_000;
		const flushed: MomentumAwayInterval[][] = [];
		let failNextFlush = false;

		const tracker = createFocusTelemetryTracker({
			getPathname: () => currentPath,
			now: () => clock,
			windowTarget: win,
			documentTarget: doc,
			debounceMs: 25,
			safetyFlushMs: 0,
			routePollMs: 0,
			onFlush: async (batch) => {
				if (failNextFlush) {
					failNextFlush = false;
					return false;
				}
				flushed.push(batch);
				return true;
			},
		});

		try {
			// Starting on "/" or "/chat/new" never engages lesson tracking
			assert.equal(tracker.getEngaged(), false);
			assert.equal(tracker.getIsActive(), false);
			win.dispatch("blur");
			clock += 60_000;
			win.dispatch("focus");
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(flushed.length, 0);

			currentPath = "/chat/new";
			nav.dispatch("navigatesuccess");
			assert.equal(tracker.getEngaged(), false);

			// Enter real lesson -> engaged!
			currentPath = "/chat/chat-1";
			nav.dispatch("navigatesuccess");
			assert.equal(tracker.getEngaged(), true);
			assert.equal(tracker.getIsActive(), true);

			// Micro-glance (9.999s) -> 0 RPCs
			focused = false;
			win.dispatch("blur");
			clock += 9_999;
			focused = true;
			win.dispatch("focus");
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(flushed.length, 0);

			// /chat/chat-1 -> /plugins/exam-planner/planner -> /chat/chat-2 while focused -> 0 false interruptions
			currentPath = "/plugins/exam-planner/planner";
			nav.dispatch("navigatesuccess");
			assert.equal(tracker.getIsActive(), true);
			clock += 45_000;
			currentPath = "/chat/chat-2";
			nav.dispatch("navigatesuccess");
			assert.equal(tracker.getIsActive(), true);
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(flushed.length, 0);

			// Blur while on /plugins/* for >= 10s DOES record away
			currentPath = "/plugins/exam-planner/planner";
			nav.dispatch("navigatesuccess");
			const away1Start = clock;
			focused = false;
			win.dispatch("blur");
			clock += 20_000;
			focused = true;
			win.dispatch("focus");
			await new Promise((r) => setTimeout(r, 45));
			assert.equal(flushed.length, 1);
			assert.deepEqual(flushed[0], [{ startMs: away1Start, endMs: away1Start + 20_000 }]);

			// Leaving to "/" for 30s and returning to /chat/chat-2 records away; failed flush re-queues!
			failNextFlush = true;
			const away2Start = clock;
			currentPath = "/";
			win.dispatch("popstate");
			assert.equal(tracker.getIsActive(), false);
			clock += 30_000;
			currentPath = "/chat/chat-2";
			win.dispatch("popstate");
			assert.equal(tracker.getIsActive(), true);
			await new Promise((r) => setTimeout(r, 45));
			assert.equal(flushed.length, 1, "failed flush did not push to flushed");
			assert.equal(tracker.getPendingCount(), 1, "failed flush re-queued interval");

			// Immediate flush succeeds
			const ok = await tracker.flushNow();
			assert.equal(ok, true);
			assert.equal(flushed.length, 2);
			assert.deepEqual(flushed[1], [{ startMs: away2Start, endMs: away2Start + 30_000 }]);
			assert.equal(tracker.getPendingCount(), 0);

			// Leaving to /settings and /chat/new also records away; pagehide flushes immediately
			const away3Start = clock;
			currentPath = "/settings";
			nav.dispatch("navigatesuccess");
			clock += 25_000;
			win.dispatch("pagehide");
			await new Promise((r) => setTimeout(r, 20));
			assert.equal(flushed.length, 3);
			assert.deepEqual(flushed[2], [{ startMs: away3Start, endMs: away3Start + 25_000 }]);
		} finally {
			tracker.dispose();
		}

		// All native listeners cleaned on dispose
		assert.equal(win.listenerCount(), 0);
		assert.equal(nav.listenerCount(), 0);
		assert.equal(doc.listenerCount(), 0);
	});

	it("v4.10.3 boundary: 9_999ms away stays micro-glance (no focus reset), 10_000ms away records real interruption & resets focus block", async () => {
		assert.equal(MOMENTUM_AWAY_MIN_MS, 10_000);
		const win = new StubEventTarget() as StubEventTarget & { navigation?: StubEventTarget };
		const nav = new StubEventTarget();
		win.navigation = nav;
		const doc = new StubEventTarget() as StubEventTarget & { visibilityState: string; hasFocus: () => boolean };
		doc.visibilityState = "visible";
		let focused = true;
		doc.hasFocus = () => focused;

		let currentPath = "/chat/lesson-boundary";
		let clock = 1_700_000_000_000;
		const awayFlushes: MomentumAwayInterval[][] = [];
		const telFlushes: FocusTelemetryBatch[] = [];

		const tracker = createFocusTelemetryTracker({
			getPathname: () => currentPath,
			now: () => clock,
			windowTarget: win,
			documentTarget: doc,
			debounceMs: 15,
			safetyFlushMs: 0,
			routePollMs: 0,
			onFlush: async (batch) => {
				awayFlushes.push(batch);
				return true;
			},
			onFlushTelemetry: async (batch) => {
				telFlushes.push(batch);
				return true;
			},
		});

		try {
			// 9_999ms away -> micro-glance only, 0 away flushes
			const mgStart = clock;
			focused = false;
			win.dispatch("blur");
			clock += 9_999;
			focused = true;
			win.dispatch("focus");
			await new Promise((r) => setTimeout(r, 30));
			assert.equal(awayFlushes.length, 0, "9_999ms away must NOT flush as real away");
			assert.equal(tracker.getPendingCount(), 0);
			assert.equal(await tracker.flushTelemetryNow(), true);
			assert.equal(telFlushes.length, 1);
			assert.deepEqual(telFlushes[0]!.microGlances, [{ startMs: mgStart, endMs: mgStart + 9_999 }]);

			// 10_000ms away -> real away flush, 0 micro-glances
			clock += 5_000;
			const awayStart = clock;
			focused = false;
			win.dispatch("blur");
			clock += 10_000;
			focused = true;
			win.dispatch("focus");
			await new Promise((r) => setTimeout(r, 35));
			assert.equal(awayFlushes.length, 1, "10_000ms away MUST flush as real away");
			assert.deepEqual(awayFlushes[0], [{ startMs: awayStart, endMs: awayStart + 10_000 }]);
		} finally {
			tracker.dispose();
		}

		// Backend snapshot boundary: 9_999ms preserves focus block (0 interruptions), 10_000ms resets focus block (1 interruption)
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({ todayIso: todayKey });
		const session: MomentumSessionInput = {
			chatId: "c-boundary",
			kind: "teach",
			messages: makeTeachingMessages(base, [
				{ kind: "probe_skip", offsetMin: 0 },
				{ kind: "user", offsetMin: 2 },
				{ kind: "check_quiz", offsetMin: 10, correct: true },
				{ kind: "user", offsetMin: 16 },
			]),
		};
		const snapBaseline = computeMomentumSnapshot({
			nowMs: base + 18 * 60_000,
			todayKey,
			sessions: [session],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		const snap9999 = computeMomentumSnapshot({
			nowMs: base + 18 * 60_000,
			todayKey,
			sessions: [session],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				pauses: [],
				awayIntervals: [{ startMs: base + 12 * 60_000, endMs: base + 12 * 60_000 + 9_999 }],
			},
		});
		const snap10000 = computeMomentumSnapshot({
			nowMs: base + 18 * 60_000,
			todayKey,
			sessions: [session],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				pauses: [],
				awayIntervals: [{ startMs: base + 12 * 60_000, endMs: base + 12 * 60_000 + 10_000 }],
			},
		});
		assert.equal(snap9999.focus.interruptionCount, 0, "9_999ms away must not increment interruptionCount");
		assert.equal(
			snap9999.focus.currentFocusBlockMinutes,
			snapBaseline.focus.currentFocusBlockMinutes,
			"9_999ms away must not reset Focus Block",
		);
		assert.equal(snap10000.focus.interruptionCount, 1, "10_000ms away must increment interruptionCount");
		assert.ok(
			snap10000.focus.currentFocusBlockMinutes < snapBaseline.focus.currentFocusBlockMinutes,
			"10_000ms away must split/reset Focus Block",
		);
	});
});

describe("lh-7u1 S2: Pause-Aware Away Subtraction & Focus Block Splitting", () => {
	it("subtracts pause overlap once, ignores away fully inside pause or <10s unpaused, and splits blocks cleanly", () => {
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({ todayIso: todayKey });
		const session: MomentumSessionInput = {
			chatId: "c-focus",
			kind: "teach",
			messages: makeTeachingMessages(base, [
				{ kind: "probe_skip", offsetMin: 0 },
				{ kind: "user", offsetMin: 2 },
				{ kind: "check_quiz", offsetMin: 10, correct: true },
				{ kind: "user", offsetMin: 18 },
				{ kind: "check_quiz", offsetMin: 26, correct: true },
			]),
		};

		// 1. Away completely inside pause (min 11..15 pause, min 12..14 away) -> 0 interruptions, no split
		const pausedSnap = computeMomentumSnapshot({
			nowMs: base + 28 * 60_000,
			todayKey,
			sessions: [session],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				pauses: [{ startMs: base + 11 * 60_000, endMs: base + 15 * 60_000 }],
				awayIntervals: [{ startMs: base + 12 * 60_000, endMs: base + 14 * 60_000 }],
			},
		});
		const pauseOnlySnap = computeMomentumSnapshot({
			nowMs: base + 28 * 60_000,
			todayKey,
			sessions: [session],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				pauses: [{ startMs: base + 11 * 60_000, endMs: base + 15 * 60_000 }],
			},
		});
		assert.equal(pausedSnap.focus.interruptionCount, 0);
		assert.equal(pausedSnap.activeMinutes, pauseOnlySnap.activeMinutes, "overlap must NOT be double-subtracted");
		assert.equal(pausedSnap.focus.longestFocusBlockMinutes, pausedSnap.activeMinutes);
		assert.equal(pausedSnap.focus.currentFocusBlockMinutes, pausedSnap.activeMinutes);

		// 2. Partial pause overlap leaving only 8s (<10s) unpaused -> 0 interruptions
		const partialShort = computeMomentumSnapshot({
			nowMs: base + 28 * 60_000,
			todayKey,
			sessions: [session],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				pauses: [{ startMs: base + 11 * 60_000, endMs: base + 15 * 60_000 }],
				awayIntervals: [{ startMs: base + 12 * 60_000, endMs: base + 15 * 60_000 + 8_000 }],
			},
		});
		assert.equal(partialShort.focus.interruptionCount, 0);
		assert.equal(partialShort.activeMinutes, pauseOnlySnap.activeMinutes);

		// 3. Unpaused away (min 12..14, 2 min) splits 24-min session into 10m before + 12m after (active = 22m)
		const splitSnap = computeMomentumSnapshot({
			nowMs: base + 28 * 60_000,
			todayKey,
			sessions: [session],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				pauses: [],
				awayIntervals: [{ startMs: base + 12 * 60_000, endMs: base + 14 * 60_000 }],
			},
		});
		assert.equal(splitSnap.focus.interruptionCount, 1);
		assert.equal(splitSnap.focus.awayMinutes, 2);
		assert.equal(splitSnap.activeMinutes, 22);
		assert.equal(splitSnap.focus.longestFocusBlockMinutes, 12);
		assert.equal(splitSnap.focus.currentFocusBlockMinutes, 12);

		// 4. Trailing away after last message resets currentFocusBlockMinutes to 0 while preserving longest
		const trailingAwaySnap = computeMomentumSnapshot({
			nowMs: base + 30 * 60_000,
			todayKey,
			sessions: [session],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				pauses: [],
				awayIntervals: [
					{ startMs: base + 12 * 60_000, endMs: base + 14 * 60_000 },
					{ startMs: base + 27 * 60_000, endMs: base + 28 * 60_000 },
				],
			},
		});
		assert.equal(trailingAwaySnap.focus.interruptionCount, 2);
		assert.equal(trailingAwaySnap.focus.longestFocusBlockMinutes, 12);
		assert.equal(trailingAwaySnap.focus.currentFocusBlockMinutes, 0);
	});
});

describe("lh-7u1 S3: 6 Seeded Property-Based Invariants (>=220 cases each)", () => {
	const CASES = 220;

	it("Prop A (220 cases): 0 double-subtraction across overlapping pauses + away + >10m idle gaps", () => {
		const rng = makeRng(8101);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 9, 0);

		for (let i = 0; i < CASES; i += 1) {
			const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
			let cursorMin = 1;
			const count = 4 + Math.floor(rng() * 8);
			for (let k = 0; k < count; k += 1) {
				cursorMin += rng() < 0.2 ? 12 + Math.floor(rng() * 15) : 2 + Math.floor(rng() * 6);
				evs.push(k % 2 === 0 ? { kind: "user", offsetMin: cursorMin } : { kind: "check_quiz", offsetMin: cursorMin, correct: true });
			}
			const session: MomentumSessionInput = {
				chatId: "p-nodouble",
				kind: "teach",
				messages: makeTeachingMessages(base, evs),
			};
			const endMs = base + (cursorMin + 5) * 60_000;

			const rawPauses = Array.from({ length: 1 + Math.floor(rng() * 4) }, () => {
				const s = base + Math.floor(rng() * cursorMin * 60_000);
				return { startMs: s, endMs: s + (30 + Math.floor(rng() * 300)) * 1000 };
			});
			const rawAway = Array.from({ length: 1 + Math.floor(rng() * 5) }, () => {
				const s = base + Math.floor(rng() * cursorMin * 60_000);
				return { startMs: s, endMs: s + (20 + Math.floor(rng() * 240)) * 1000 };
			});

			const { intervals: mergedPauses } = normalizePauseIntervals(rawPauses, {
				nowMs: endMs,
				todayKey,
				dayStartHour: 4,
				persistedStudyDay: todayKey,
			});
			const effectiveAway = normalizeAwayIntervals(rawAway, {
				nowMs: endMs,
				todayKey,
				dayStartHour: 4,
				persistedStudyDay: todayKey,
				mergedPauses,
			});

			// effectiveAway must be strictly disjoint from mergedPauses and every segment >= 10s
			for (const a of effectiveAway) {
				assert.ok(a.endMs - a.startMs >= MOMENTUM_AWAY_MIN_MS);
				for (const p of mergedPauses) {
					const overlap = Math.min(a.endMs, p.endMs) - Math.max(a.startMs, p.startMs);
					assert.ok(overlap <= 0, `case ${i}: effectiveAway overlaps mergedPause by ${overlap}ms`);
				}
			}

			const unpausedMs = computeMomentumActiveMs(session, todayKey, { dayStartHour: 4, mergedPauses });
			const onScreenMs = computeMomentumActiveMs(session, todayKey, {
				dayStartHour: 4,
				mergedPauses,
				mergedAway: effectiveAway,
			});
			const rawActiveMs = computeMomentumActiveMs(session, todayKey, { dayStartHour: 4 });
			assert.ok(
				onScreenMs >= 0 && onScreenMs <= unpausedMs + MOMENTUM_IDLE_GAP_MS * count,
				`case ${i}: onScreen=${onScreenMs} exceeded away-bridged bound (unpaused=${unpausedMs})`,
			);
			assert.ok(unpausedMs <= rawActiveMs + MOMENTUM_IDLE_GAP_MS * count);

			// Strict onScreenMs <= unpausedMs whenever all consecutive unpaused gaps are <= 10m
			const denseEvs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
			let denseCursor = 1;
			for (let k = 0; k < count; k += 1) {
				denseCursor += 2 + Math.floor(rng() * 6);
				denseEvs.push(k % 2 === 0 ? { kind: "user", offsetMin: denseCursor } : { kind: "check_quiz", offsetMin: denseCursor, correct: true });
			}
			const denseSession: MomentumSessionInput = {
				chatId: "p-nodouble-dense",
				kind: "teach",
				messages: makeTeachingMessages(base, denseEvs),
			};
			const denseUnpausedMs = computeMomentumActiveMs(denseSession, todayKey, { dayStartHour: 4, mergedPauses });
			const denseOnScreenMs = computeMomentumActiveMs(denseSession, todayKey, {
				dayStartHour: 4,
				mergedPauses,
				mergedAway: effectiveAway,
			});
			assert.ok(
				denseOnScreenMs >= 0 && denseOnScreenMs <= denseUnpausedMs,
				`case ${i}: dense onScreen=${denseOnScreenMs} > unpaused=${denseUnpausedMs}`,
			);

			// Passing rawAway directly vs effectiveAway must never double-subtract pause overlap
			const dupOverlapMs = computeMomentumActiveMs(session, todayKey, {
				dayStartHour: 4,
				mergedPauses,
				mergedAway: [...effectiveAway, ...mergedPauses],
			});
			assert.equal(dupOverlapMs, onScreenMs, `case ${i}: duplicate pause in mergedAway changed activeMs`);
		}
	});

	it("Prop B (220 cases): <10s away intervals are strictly neutral on all metrics", () => {
		const rng = makeRng(8202);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({ todayIso: todayKey });

		for (let i = 0; i < CASES; i += 1) {
			const session: MomentumSessionInput = {
				chatId: "p-micro",
				kind: "teach",
				messages: makeTeachingMessages(base, [
					{ kind: "probe_skip", offsetMin: 0 },
					{ kind: "user", offsetMin: 2 },
					{ kind: "check_quiz", offsetMin: 8, correct: true },
					{ kind: "user", offsetMin: 14 },
					{ kind: "check_quiz", offsetMin: 20, correct: true },
				]),
			};
			// Non-overlapping < 10s glitches spaced >= 60s apart so they don't merge into >= 10s
			const microCount = 1 + Math.floor(rng() * 6);
			const microAway: MomentumAwayInterval[] = [];
			for (let k = 0; k < microCount; k += 1) {
				const s = base + (2 + k * 3) * 60_000 + Math.floor(rng() * 10_000);
				const dur = 1 + Math.floor(rng() * 9_999);
				microAway.push({ startMs: s, endMs: s + dur });
			}

			const cleanSnap = computeMomentumSnapshot({
				nowMs: base + 22 * 60_000,
				todayKey,
				sessions: [session],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
			});
			const microSnap = computeMomentumSnapshot({
				nowMs: base + 22 * 60_000,
				todayKey,
				sessions: [session],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
				persisted: { studyDay: todayKey, pauses: [], awayIntervals: microAway },
			});

			assert.equal(microSnap.activeMinutes, cleanSnap.activeMinutes, `case ${i}`);
			assert.equal(microSnap.pacePct, cleanSnap.pacePct, `case ${i}`);
			assert.deepEqual(microSnap.focus, cleanSnap.focus, `case ${i}`);
		}
	});

	it("Prop C (220 cases): algebraic invariant 0 <= cur <= best <= activeMinutes across multi-session & 480m cap", () => {
		const rng = makeRng(8303);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 5, 0);
		const roadmap = makeRoadmap({ todayIso: todayKey });

		for (let i = 0; i < CASES; i += 1) {
			const sessionCount = 1 + Math.floor(rng() * 4);
			const sessions: MomentumSessionInput[] = [];
			for (let sIdx = 0; sIdx < sessionCount; sIdx += 1) {
				const offsetBase = Math.floor(rng() * 600);
				const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: offsetBase }];
				let c = offsetBase + 1;
				const turns = 3 + Math.floor(rng() * 20);
				for (let t = 0; t < turns; t += 1) {
					c += 1 + Math.floor(rng() * 12);
					evs.push(t % 2 === 0 ? { kind: "user", offsetMin: c } : { kind: "check_quiz", offsetMin: c, correct: rng() > 0.3 });
				}
				sessions.push({
					chatId: `ms-${sIdx}`,
					kind: rng() < 0.7 ? "teach" : "practice",
					messages: makeTeachingMessages(base, evs),
				});
			}

			const pauses = Array.from({ length: Math.floor(rng() * 6) }, () => {
				const s = base + Math.floor(rng() * 600) * 60_000;
				return { startMs: s, endMs: rng() < 0.2 ? null : s + (1 + Math.floor(rng() * 20)) * 60_000 };
			});
			const awayIntervals = Array.from({ length: Math.floor(rng() * 10) }, () => {
				const s = base + Math.floor(rng() * 600) * 60_000;
				return { startMs: s, endMs: s + (5 + Math.floor(rng() * 300)) * 1000 };
			});

			const snap = computeMomentumSnapshot({
				nowMs: base + Math.floor(rng() * 800) * 60_000,
				todayKey,
				sessions,
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 1,
				persisted: { studyDay: todayKey, pauses, awayIntervals },
			});

			const { currentFocusBlockMinutes: cur, longestFocusBlockMinutes: best, interruptionCount, awayMinutes } =
				snap.focus;
			for (const v of [cur, best, interruptionCount, awayMinutes, snap.activeMinutes]) {
				assert.equal(Number.isFinite(v), true, `case ${i}: non-finite ${String(v)}`);
				assert.ok(v >= 0, `case ${i}: negative ${v}`);
			}
			assert.ok(
				cur <= best && best <= snap.activeMinutes,
				`case ${i}: invariant broken: cur=${cur}, best=${best}, active=${snap.activeMinutes}`,
			);
		}
	});

	it("Prop D (220 cases): 04:00 rollover prunes prior-day/overnight away in memory & preserves pillHidden", () => {
		const rng = makeRng(8404);
		for (let i = 0; i < CASES; i += 1) {
			const day = 3 + Math.floor(rng() * 25);
			const todayKey = `2026-06-${String(day).padStart(2, "0")}`;
			const prevKey = `2026-06-${String(day - 1).padStart(2, "0")}`;
			const dayStartMs = localMs(2026, 6, day, 4, 0);
			const nowMs = dayStartMs + (60 + Math.floor(rng() * 600)) * 60_000;

			// Prior studyDay away intervals -> strictly pruned to []
			const priorDayRes = normalizeAwayIntervals(
				[{ startMs: dayStartMs - 120 * 60_000, endMs: dayStartMs - 110 * 60_000 }],
				{ nowMs, todayKey, dayStartHour: 4, persistedStudyDay: prevKey },
			);
			assert.deepEqual(priorDayRes, [], `case ${i}: prior studyDay not pruned`);

			// Overnight startMs < 04:00 even with same studyDay label -> strictly pruned
			const preRolloverStart = dayStartMs - (1 + Math.floor(rng() * 180)) * 60_000;
			const overnightRes = normalizeAwayIntervals(
				[{ startMs: preRolloverStart, endMs: dayStartMs + 30 * 60_000 }],
				{ nowMs, todayKey, dayStartHour: 4, persistedStudyDay: todayKey },
			);
			assert.deepEqual(overnightRes, [], `case ${i}: pre-04:00 overnight not pruned`);

			// pillHidden survives rollover in computeMomentumSnapshot
			const rolledSnap = computeMomentumSnapshot({
				nowMs,
				todayKey,
				dayStartHour: 4,
				sessions: [],
				roadmap: makeRoadmap({ todayIso: todayKey }),
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
				persisted: {
					studyDay: prevKey,
					pauses: [{ startMs: dayStartMs - 30 * 60_000, endMs: null }],
					awayIntervals: [{ startMs: dayStartMs - 60 * 60_000, endMs: dayStartMs - 50 * 60_000 }],
					pillHidden: true,
					soundEnabled: true,
				},
			});
			assert.equal(rolledSnap.pillHidden, true, `case ${i}: pillHidden lost on rollover`);
			assert.equal(rolledSnap.soundEnabled, true);
			assert.equal(rolledSnap.paused, false);
			assert.equal(rolledSnap.focus.interruptionCount, 0);
		}
	});

	it("Prop E (220 cases): subtractIntervals + record-away merge/dedupe & 200/day FIFO cap", async () => {
		const rng = makeRng(8505);
		const dataDir = makeTempDir("ep-cap-");
		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();
		const ctx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.3.0", minAppVersion: "0.7.0" },
			directory: dataDir,
			dataDirectory: dataDir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: dataDir,
				listSessions: () => [],
				getSession: () => null,
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
			},
			inference: {
				catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: {
				on: () => () => undefined,
				emit: () => undefined,
			},
		} as unknown as PluginBackendContext;

		const dispose = activateBackend(ctx);
		try {
			const todayKey = "2026-06-15";
			const dayStart = localMs(2026, 6, 15, 5, 0);
			const handler = rpcHandlers.get("update-momentum-state")!;

			// Send 240 disjoint >=20s away intervals in batches of 40 -> FIFO cap must hold at 200
			for (let b = 0; b < 6; b += 1) {
				const batch: MomentumAwayInterval[] = [];
				for (let k = 0; k < 40; k += 1) {
					const idx = b * 40 + k;
					const s = dayStart + idx * 60_000;
					batch.push({ startMs: s, endMs: s + 25_000 });
				}
				await handler({ action: "record-away", awayIntervals: batch, todayIso: todayKey });
			}

			const disk1 = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8")) as ExamPlannerState;
			assert.equal(disk1.momentum?.awayIntervals?.length, MAX_MOMENTUM_AWAY_INTERVALS);
			// Oldest 40 evicted -> first kept starts at idx 40
			assert.equal(disk1.momentum?.awayIntervals?.[0]?.startMs, dayStart + 40 * 60_000);

			// Re-sending duplicate batch performs 0 disk writes (no-op short-circuit)
			const revBefore = disk1.revision;
			const rawBefore = fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8");
			await handler({
				action: "record-away",
				awayIntervals: [disk1.momentum!.awayIntervals![0]!],
				todayIso: todayKey,
			});
			assert.equal(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8"), rawBefore);
			assert.equal(
				(JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8")) as ExamPlannerState).revision,
				revBefore,
			);

			// 220 seeded subtractIntervals disjointness & length-bounds checks
			for (let i = 0; i < CASES; i += 1) {
				const baseIv = Array.from({ length: 1 + Math.floor(rng() * 5) }, () => {
					const s = dayStart + Math.floor(rng() * 500_000);
					return { startMs: s, endMs: s + 1000 + Math.floor(rng() * 100_000) };
				});
				const subIv = Array.from({ length: 1 + Math.floor(rng() * 5) }, () => {
					const s = dayStart + Math.floor(rng() * 500_000);
					return { startMs: s, endMs: s + 1000 + Math.floor(rng() * 100_000) };
				});
				const rem = subtractIntervals(baseIv, subIv);
				for (let j = 0; j < rem.length; j += 1) {
					assert.ok(rem[j]!.endMs > rem[j]!.startMs);
					if (j > 0) assert.ok(rem[j]!.startMs > rem[j - 1]!.endMs);
					for (const s of subIv) {
						assert.ok(Math.min(rem[j]!.endMs, s.endMs) - Math.max(rem[j]!.startMs, s.startMs) <= 0);
					}
				}
			}
		} finally {
			dispose();
			abort.abort();
		}
	});

	it("Prop F (220 cases): projectLiveMomentum respects 10m cap, paused/AI/away freeze, anchored todayPct & 0<=cur<=best<=active", () => {
		const rng = makeRng(8606);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 11, 0);
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 14, remainingWorkTEU: 7 }],
		});

		for (let i = 0; i < CASES; i += 1) {
			const snap = computeMomentumSnapshot({
				nowMs: base + 20 * 60_000,
				todayKey,
				sessions: [
					{
						chatId: "pl-1",
						kind: "teach",
						messages: makeTeachingMessages(base, [
							{ kind: "probe_skip", offsetMin: 0 },
							{ kind: "user", offsetMin: 2 },
							{ kind: "check_quiz", offsetMin: 8, correct: true },
							{ kind: "user", offsetMin: 15 },
						]),
					},
				],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 1,
			});

			const elapsedMs = Math.floor(rng() * 40 * 60_000); // 0..40m
			const targetNow = snap.computedAtMs + elapsedMs;

			// Frozen cases: paused freezes both clocks; warmup freezes pace/schedule/tier/pill while advancing Clock 1 ONLY when active & non-neutral.
			// Dual-clock split: isAiThinking/isActive:false freeze Clock 1 (activeMinutes/focus/studyPace) while Clock 2 (schedule) runs unless isNeutralRoute is true.
			assert.equal(projectLiveMomentum({ ...snap, paused: true }, targetNow).activeMinutes, snap.activeMinutes);
			const warmupSnap: MomentumSnapshot = { ...snap, isWarmup: true };
			assert.equal(projectLiveMomentum(warmupSnap, targetNow, { isActive: false }), warmupSnap);
			assert.equal(projectLiveMomentum(warmupSnap, targetNow, { isAiThinking: true }), warmupSnap);
			assert.equal(projectLiveMomentum(warmupSnap, targetNow, { isNeutralRoute: true }), warmupSnap);
			const warmupLive = projectLiveMomentum(warmupSnap, targetNow, { isAiThinking: false, isActive: true });
			assert.equal(warmupLive.isWarmup, true);
			assert.equal(warmupLive.paceMultiplier, warmupSnap.paceMultiplier);
			assert.equal(warmupLive.pacePct, warmupSnap.pacePct);
			assert.equal(warmupLive.studyPaceMultiplier, warmupSnap.studyPaceMultiplier);
			assert.equal(warmupLive.schedulePaceMultiplier, warmupSnap.schedulePaceMultiplier);
			assert.equal(warmupLive.scheduleElapsedMinutes, warmupSnap.scheduleElapsedMinutes);
			assert.equal(warmupLive.tier, warmupSnap.tier);
			assert.equal(warmupLive.pillLabel, warmupSnap.pillLabel);
			assert.equal(warmupLive.todayProgressPct, warmupSnap.todayProgressPct);
			assert.equal(warmupLive.todayRingPct, warmupSnap.todayRingPct);
			assert.ok(
				warmupLive.activeMinutes >= warmupSnap.activeMinutes &&
					warmupLive.activeMinutes <= warmupSnap.activeMinutes + 10.01,
				`case ${i}: warmup activeMinutes out of bounds (${warmupLive.activeMinutes} vs ${warmupSnap.activeMinutes})`,
			);
			assert.ok(
				warmupLive.focus.currentFocusBlockMinutes >= 0 &&
					warmupLive.focus.currentFocusBlockMinutes <= warmupLive.focus.longestFocusBlockMinutes &&
					warmupLive.focus.longestFocusBlockMinutes <= warmupLive.activeMinutes,
				`case ${i}: warmup focus invariant failed`,
			);
			if (elapsedMs >= 60_000 && warmupSnap.activeMinutes < 720) {
				assert.ok(warmupLive.activeMinutes > warmupSnap.activeMinutes, `case ${i}: warmup Clock 1 must advance when active`);
			}
			const aiProj = projectLiveMomentum(snap, targetNow, { isAiThinking: true });
			assert.equal(aiProj.activeMinutes, snap.activeMinutes);
			assert.deepEqual(aiProj.focus, snap.focus);
			assert.equal(aiProj.studyPaceMultiplier, snap.studyPaceMultiplier);
			const awayProj = projectLiveMomentum(snap, targetNow, { isActive: false });
			assert.equal(awayProj.activeMinutes, snap.activeMinutes);
			assert.deepEqual(awayProj.focus, snap.focus);
			assert.equal(awayProj.studyPaceMultiplier, snap.studyPaceMultiplier);
			assert.equal(projectLiveMomentum(snap, targetNow, { isAiThinking: true, isNeutralRoute: true }), snap);
			assert.equal(projectLiveMomentum(snap, targetNow, { isActive: false, isNeutralRoute: true }), snap);
			assert.equal(projectLiveMomentum(snap, targetNow, { isActive: true, isNeutralRoute: true }), snap);

			// Live projection checks
			const live = projectLiveMomentum(snap, targetNow, { isAiThinking: false, isActive: true });
			assert.equal(live.todayProgressPct, snap.todayProgressPct, "passive lingering never inflates todayProgressPct");
			assert.equal(live.todayRingPct, snap.todayRingPct);
			assert.equal(live.isOvercharged, snap.isOvercharged);
			assert.ok(
				live.activeMinutes <= snap.activeMinutes + 10.01,
				`case ${i}: exceeded 10m live cap (${live.activeMinutes} vs ${snap.activeMinutes})`,
			);
			assert.ok(
				live.focus.currentFocusBlockMinutes >= 0 &&
					live.focus.currentFocusBlockMinutes <= live.focus.longestFocusBlockMinutes &&
					live.focus.longestFocusBlockMinutes <= live.activeMinutes,
				`case ${i}: live focus invariant failed`,
			);
			assert.ok(live.pillLabel.length <= MOMENTUM_MAX_PILL_CHARS);
		}
	});
});

describe("lh-7u1 S4: Backward Compat, Validation, Day Rollover & Non-Blocking record-away", () => {
	it("omits empty awayIntervals & false pillHidden, rejects invalid records, and preserves pillHidden across 04:00 rollover", async () => {
		const dir = makeTempDir("ep-compat-");
		const store = new ExamPlannerStore(dir);
		const legacy: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [],
			topics: [],
			momentum: { studyDay: "2026-06-14", pauses: [] },
		};
		fs.writeFileSync(path.join(dir, "exam-planner.json"), JSON.stringify(legacy, null, "\t") + "\n", "utf8");
		const loaded = store.load();
		assert.equal(loaded.recoveryWarning, null);
		assert.equal("awayIntervals" in (loaded.state.momentum ?? {}), false);
		assert.equal("pillHidden" in (loaded.state.momentum ?? {}), false);

		// withStatePreserved strips false pillHidden and empty awayIntervals
		const preserved = withStatePreserved(loaded.state, {
			momentum: { studyDay: "2026-06-15", pauses: [], awayIntervals: [], pillHidden: false },
		});
		assert.equal("awayIntervals" in (preserved.momentum ?? {}), false);
		assert.equal("pillHidden" in (preserved.momentum ?? {}), false);

		// validateMomentumState rejects bad shapes
		assert.throws(() =>
			validateMomentumState({ studyDay: "2026-06-15", pauses: [], pillHidden: "yes" }),
		);
		assert.throws(() =>
			validateMomentumState({ studyDay: "2026-06-15", pauses: [], awayIntervals: [{ startMs: 1000, endMs: 500 }] }),
		);
		assert.throws(() =>
			validateMomentumState({
				studyDay: "2026-06-15",
				pauses: [],
				awayIntervals: Array.from({ length: 201 }, (_, idx) => ({ startMs: idx * 1000 + 1, endMs: idx * 1000 + 500 })),
			}),
		);

		// Backend cross-action & rollover preservation
		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();
		const backendCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.3.0", minAppVersion: "0.7.0" },
			directory: dir,
			dataDirectory: dir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: dir,
				listSessions: () => [],
				getSession: () => null,
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
			},
			inference: {
				catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: { on: () => () => undefined, emit: () => undefined },
		} as unknown as PluginBackendContext;

		const dispose = activateBackend(backendCtx);
		try {
			const update = rpcHandlers.get("update-momentum-state")!;
			const day1Start = localMs(2026, 6, 15, 10, 0);
			await update({
				action: "record-away",
				awayIntervals: [{ startMs: day1Start, endMs: day1Start + 30_000 }],
				todayIso: "2026-06-15",
			});
			await update({ action: "toggle-hidden", pillHidden: true, todayIso: "2026-06-15" });
			// Pause and sound preserve same-day awayIntervals & pillHidden
			await update({ action: "set-sound", soundEnabled: true, todayIso: "2026-06-15" });
			const diskDay1 = JSON.parse(fs.readFileSync(path.join(dir, "exam-planner.json"), "utf8")) as ExamPlannerState;
			assert.equal(diskDay1.momentum?.awayIntervals?.length, 1);
			assert.equal(diskDay1.momentum?.pillHidden, true);
			assert.equal(diskDay1.momentum?.soundEnabled, true);

			// Next day (after 04:00 rollover): pillHidden & soundEnabled survive, awayIntervals reset
			await update({ action: "set-pause", paused: false, todayIso: "2026-06-16" });
			const diskDay2 = JSON.parse(fs.readFileSync(path.join(dir, "exam-planner.json"), "utf8")) as ExamPlannerState;
			assert.equal(diskDay2.momentum?.studyDay, "2026-06-16");
			assert.equal(diskDay2.momentum?.pillHidden, true, "pillHidden must persist across 04:00 rollover");
			assert.equal(diskDay2.momentum?.soundEnabled, true);
			assert.equal("awayIntervals" in (diskDay2.momentum ?? {}), false);
		} finally {
			dispose();
			abort.abort();
		}
	});
});

describe("lh-7u1 S5, S6 & S7: Real C-03 E2E Telemetry, 30s Live Tick, 1s Clock, Stealth Toggle & lh-5ad Polishes", () => {
	it("drives real backend+frontend E2E: telemetry -> record-away -> popover MM:SS clock -> 30s live tick -> AI continuous tick -> 1-click Elrejtés/restore -> lh-5ad polishes", async () => {
		await withStubDocument(async () => {
			const dataDir = makeTempDir("ep-lh7u1-e2e-");
			let fakeNow = Date.now();
			const todayKey = getStudyDayKey(fakeNow, 4);
			const sessionBaseMs = fakeNow - 22 * 60_000;
			const chatId = "chat-live-1";

			const chatRecord: ChatRecord = {
				id: chatId,
				title: "Statisztika gyakorló",
				createdAt: new Date(sessionBaseMs).toISOString(),
				updatedAt: new Date(fakeNow).toISOString(),
				kind: "teach",
				messages: makeTeachingMessages(sessionBaseMs, [
					{ kind: "probe_skip", offsetMin: 0 },
					{ kind: "user", offsetMin: 2 },
					{ kind: "check_quiz", offsetMin: 8, correct: true },
					{ kind: "user", offsetMin: 14 },
					{ kind: "check_quiz", offsetMin: 20, correct: true },
				]),
			} as unknown as ChatRecord;

			const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
			const frontendNotifListeners: Array<(event: PluginNotification) => void> = [];
			const appEventListeners: Array<(event: { type: string; chatId?: string }) => void> = [];
			const backendAbort = new AbortController();
			const frontendAbort = new AbortController();

			const backendCtx = {
				manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.3.0", minAppVersion: "0.7.0" },
				directory: dataDir,
				dataDirectory: dataDir,
				signal: backendAbort.signal,
				cleanup: () => undefined,
				learning: {
					directory: dataDir,
					listSessions: (): ChatListItem[] => [
						{
							id: chatId,
							title: chatRecord.title,
							kind: "teach",
							createdAt: chatRecord.createdAt,
							updatedAt: chatRecord.updatedAt,
							messageCount: chatRecord.messages.length,
							phase: "teach",
							busy: false,
							compacting: false,
							pendingQuestion: false,
							pendingProblem: false,
						} as unknown as ChatListItem,
					],
					getSession: (id: string) => (id === chatId ? chatRecord : null),
					graph: () => ({
						nodes: [],
						propositions: [],
						edges: [],
						logicalEdges: [],
						impLinks: [],
						chains: [],
						sessions: {},
						fileSources: {},
						nodeSessions: {},
						clusters: [],
					}),
				},
				inference: {
					catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
					stream: async function* () {
						throw new Error("unused");
					},
					complete: async () => {
						throw new Error("unused");
					},
				},
				registerInstructions: () => () => undefined,
				registerTools: () => () => undefined,
				handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
					rpcHandlers.set(name, fn);
					return () => rpcHandlers.delete(name);
				},
				events: {
					on: () => () => undefined,
					emit: (topic: string, data?: unknown) => {
						const notif: PluginNotification = { pluginId: "exam-planner", topic, data };
						for (const l of [...frontendNotifListeners]) l(notif);
					},
				},
			} as unknown as PluginBackendContext;

			const disposeBackend = activateBackend(backendCtx);

			// Seed active exam so velocity/pace moves smoothly on live tick
			const futureExamDate = new Date(fakeNow + 10 * 86_400_000).toISOString().slice(0, 10);
			const createdCourse = (await rpcHandlers.get("save-course")!({
				name: "Statisztika",
				color: "#2563eb",
				examDate: futureExamDate,
				bufferDays: 1,
				todayIso: todayKey,
			})) as PlannerSnapshot;
			await rpcHandlers.get("bulk-add-topics")!({
				courseId: createdCourse.state.courses[0]!.id,
				text: "1. Valószínűségszámítás\n2. Eloszlások\n3. Hipotézisvizsgálat",
				todayIso: todayKey,
			});

			const actions = new Map<string, PluginAction>();
			let refreshCount = 0;
			let activeDialogContainer: StubElement | null = null;
			const getDialogContainer = (): StubElement | null => activeDialogContainer;
			let activeDialogAbort: AbortController | null = null;
			let dialogOpenCount = 0;
			let currentPathname = `/chat/${chatId}`;
			const rpcCallLog: Array<{ op: string; input: unknown }> = [];
			let holdNextRecordAway = false;
			let releaseHeldRecordAway: (() => void) | null = null;

			const win = new StubEventTarget() as StubEventTarget & { navigation?: StubEventTarget };
			const nav = new StubEventTarget();
			win.navigation = nav;
			const doc = new StubEventTarget() as StubEventTarget & {
				visibilityState: string;
				hasFocus: () => boolean;
			};
			doc.visibilityState = "visible";
			let winFocused = true;
			doc.hasFocus = () => winFocused;

			const frontendCtx = {
				manifest: backendCtx.manifest,
				signal: frontendAbort.signal,
				cleanup: () => undefined,
				registerView: () => () => undefined,
				registerAction: (action: PluginAction) => {
					actions.set(action.id, action);
					return () => actions.delete(action.id);
				},
				placeAction: () => () => undefined,
				refreshActions: () => {
					refreshCount += 1;
				},
				registerSettings: () => () => undefined,
				registerToolRenderer: () => () => undefined,
				call: async <T = unknown>(op: string, input?: unknown): Promise<T> => {
					rpcCallLog.push({ op, input });
					if (
						holdNextRecordAway &&
						op === "update-momentum-state" &&
						input &&
						typeof input === "object" &&
						(input as Record<string, unknown>).action === "record-away"
					) {
						holdNextRecordAway = false;
						await new Promise<void>((resolve) => {
							releaseHeldRecordAway = resolve;
						});
					}
					const handler = rpcHandlers.get(op);
					assert.ok(handler, `missing RPC handler: ${op}`);
					return (await handler(input)) as T;
				},
				onNotification: (listener: (event: PluginNotification) => void) => {
					frontendNotifListeners.push(listener);
					return () => {
						const idx = frontendNotifListeners.indexOf(listener);
						if (idx !== -1) frontendNotifListeners.splice(idx, 1);
					};
				},
				onAppEvent: (listener: (event: { type: string; chatId?: string }) => void) => {
					appEventListeners.push(listener);
					return () => {
						const idx = appEventListeners.indexOf(listener);
						if (idx !== -1) appEventListeners.splice(idx, 1);
					};
				},
				onResync: () => () => undefined,
				app: {
					pathname: () => currentPathname,
					openSession: () => undefined,
					openHome: () => undefined,
					openView: () => undefined,
					openSettings: () => undefined,
				},
				ui: {
					mountButton: (
						host: HTMLElement,
						props: { label: string; onClick: () => void; disabled?: boolean },
						opts: { signal: AbortSignal },
					) => {
						const stubHost = host as unknown as StubElement;
						const btn = new StubElement("button");
						btn.textContent = props.label;
						if (props.disabled) btn.setAttribute("disabled", "true");
						btn.addEventListener("click", props.onClick, opts);
						stubHost.replaceChildren(btn);
						return { update: () => undefined, dispose: () => stubHost.replaceChildren() };
					},
					mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: (props: PluginDialogProps) => {
						dialogOpenCount += 1;
						activeDialogAbort?.abort();
						activeDialogAbort = new AbortController();
						activeDialogContainer = new StubElement("div");
						if (typeof props.content === "function") {
							props.content(activeDialogContainer as unknown as HTMLElement, activeDialogAbort.signal);
						}
						return {
							update: () => undefined,
							dispose: () => {
								activeDialogAbort?.abort();
								activeDialogContainer = null;
							},
						};
					},
				},
			} as unknown as PluginFrontendContext;

			const controller = registerMomentumTopBar(frontendCtx, {
				liveTickMs: 25,
				clockTickMs: 20,
				awayDebounceMs: 25,
				awaySafetyFlushMs: 0,
				routePollMs: 0,
				stateChangeDebounceMs: 40,
				now: () => fakeNow,
				windowTarget: win,
				documentTarget: doc,
			});

			try {
				await new Promise((r) => setTimeout(r, 35));
				const pillAction = actions.get("exam-planner-momentum")!;
				assert.ok(pillAction);
				assert.ok(pillAction.name.length <= MOMENTUM_MAX_PILL_CHARS);

				// 1. Live 30s pill tick updates pill + calls refreshActions() with 0 backend RPCs
				const rpcCountBeforeTick = rpcCallLog.length;
				const refreshesBeforeTick = refreshCount;
				fakeNow += 120_000; // +2 min live
				await new Promise((r) => setTimeout(r, 45));
				assert.equal(rpcCallLog.length, rpcCountBeforeTick, "30s live tick must perform 0 backend RPCs");
				assert.ok(refreshCount > refreshesBeforeTick, "30s live tick called refreshActions()");
				assert.ok(controller.getLatestSnapshot().activeMinutes > 18);

				// 2. Telemetry: /chat -> /plugins/exam-planner/planner -> /chat (0 away)
				currentPathname = "/plugins/exam-planner/planner";
				nav.dispatch("navigatesuccess");
				fakeNow += 40_000;
				currentPathname = `/chat/${chatId}`;
				nav.dispatch("navigatesuccess");
				await new Promise((r) => setTimeout(r, 40));
				assert.equal(controller.getLatestSnapshot().focus.interruptionCount, 0);

				// 3. Telemetry: blur/focus < 10s ignored, then visibilitychange >= 10s flushed -> record-away -> momentum-updated
				winFocused = false;
				win.dispatch("blur");
				fakeNow += 8_000;
				winFocused = true;
				win.dispatch("focus");
				await new Promise((r) => setTimeout(r, 40));
				assert.equal(controller.getLatestSnapshot().focus.interruptionCount, 0);

				// Now real >= 25s away within today's real clock window (use Date.now() - 40s .. Date.now() - 10s!)
				const realNow = Date.now();
				fakeNow = realNow - 40_000;
				doc.visibilityState = "hidden";
				doc.dispatch("visibilitychange");
				fakeNow = realNow - 10_000;
				doc.visibilityState = "visible";
				doc.dispatch("visibilitychange");
				await new Promise((r) => setTimeout(r, 60));
				assert.equal(controller.getLatestSnapshot().focus.interruptionCount, 1);

				// Route leave to "/" for 20s and return -> 2nd interruption
				fakeNow = realNow - 35_000;
				currentPathname = "/";
				win.dispatch("popstate");
				fakeNow = realNow - 5_000;
				currentPathname = `/chat/${chatId}`;
				win.dispatch("popstate");
				await new Promise((r) => setTimeout(r, 60));
				assert.ok(controller.getLatestSnapshot().focus.interruptionCount >= 1);

				// 4. Open popover -> check live 1s human focus clock updates textContent ONLY (same node!), keeps ticking on turn-started
				fakeNow = Date.now();
				pillAction.run({ placement: "top-bar", surface: "session", sessionId: chatId, kind: "teaching" } as unknown as PluginActionContext);
				await new Promise((r) => setTimeout(r, 35));
				const dialogEl = getDialogContainer();
				assert.ok(dialogEl);
				const clockNode = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-focus-clock") === "true");
				const dotNode = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-live-dot") === "true");
				assert.ok(clockNode && dotNode);
				const t0Text = clockNode.textContent;
				assert.match(t0Text, /^(\d+ mp|\d+ p \d{2} mp|\d+ ó \d{2} p)$/);
				assert.ok(dialogEl.textContent.includes("Fókusz: "));
				assert.ok(dialogEl.textContent.includes("váltás"));

				// Advance clock by +1.2s -> text node updates in-place (exact same StubElement reference!)
				fakeNow += 1_200;
				await new Promise((r) => setTimeout(r, 35));
				const sameClockNode = getDialogContainer()!.findOne((el) => el.getAttribute("data-ep-momentum-focus-clock") === "true");
				assert.equal(sameClockNode, clockNode, "1s clock must update textContent without rebuilding DOM");
				assert.notEqual(clockNode.textContent, t0Text);

				// Non-blocking record-away: while a background record-away RPC is in-flight, Pause click is NOT dropped or disabled!
				holdNextRecordAway = true;
				const bgStart = Date.now() - 25_000;
				fakeNow = bgStart;
				winFocused = false;
				win.dispatch("blur");
				fakeNow = bgStart + 20_000;
				winFocused = true;
				win.dispatch("focus");
				await new Promise((r) => setTimeout(r, 40));
				assert.ok(releaseHeldRecordAway, "background record-away RPC is in-flight");
				const soundBtnDuringFlush = getDialogContainer()!.findOne((el) => el.tagName === "BUTTON" && el.textContent === "Hang: Ki");
				assert.ok(soundBtnDuringFlush);
				assert.equal(soundBtnDuringFlush.getAttribute("disabled"), null, "background record-away must NOT disable popover buttons");
				soundBtnDuringFlush.click();
				await new Promise((r) => setTimeout(r, 40));
				assert.equal(controller.getLatestSnapshot().soundEnabled, true, "Sound click must succeed even while record-away is in-flight");
				(releaseHeldRecordAway as () => void)();
				releaseHeldRecordAway = null;
				await new Promise((r) => setTimeout(r, 35));

				// "turn-started" keeps Focus Block clock ticking smoothly (AI streaming does NOT freeze Focus Block)
				const clockAfterSound = getDialogContainer()!.findOne((el) => el.getAttribute("data-ep-momentum-focus-clock") === "true")!;
				const dotAfterSound = getDialogContainer()!.findOne((el) => el.getAttribute("data-ep-momentum-live-dot") === "true")!;
				for (const l of appEventListeners) l({ type: "turn-started", chatId });
				assert.equal(dotAfterSound.className.includes("ep-mom-live-dot-frozen"), false);
				const beforeAiText = clockAfterSound.textContent;
				fakeNow += 5_000;
				await new Promise((r) => setTimeout(r, 35));
				assert.notEqual(clockAfterSound.textContent, beforeAiText, "turn-started must keep 1s Focus Block clock ticking");

				// "turn-settled" keeps ticking with zero jump-back
				const settledBeforeText = clockAfterSound.textContent;
				for (const l of appEventListeners) l({ type: "turn-settled", chatId });
				assert.equal(dotAfterSound.className.includes("ep-mom-live-dot-frozen"), false);
				assert.equal(clockAfterSound.textContent, settledBeforeText);

				// 5. Polish #3: debounced state-changed cancelled when momentum-updated arrives first
				const getMomBefore = rpcCallLog.filter((c) => c.op === "get-momentum").length;
				for (const l of frontendNotifListeners) l({ pluginId: "exam-planner", topic: "state-changed", data: { revision: 99 } });
				for (const l of frontendNotifListeners) l({ pluginId: "exam-planner", topic: "momentum-updated", data: controller.getLatestSnapshot() });
				await new Promise((r) => setTimeout(r, 70));
				assert.equal(
					rpcCallLog.filter((c) => c.op === "get-momentum").length,
					getMomBefore,
					"momentum-updated must cancel debounced state-changed hydrate",
				);

				// 6. 1-click Elrejtés -> closes popover, persists pillHidden: true, sets name="" + stealth SVG
				const hideBtn = getDialogContainer()!.findOne((el) => el.tagName === "BUTTON" && el.textContent === "Elrejtés");
				assert.ok(hideBtn, "Elrejtés button present in popover");
				hideBtn.click();
				await new Promise((r) => setTimeout(r, 45));
				assert.equal(getDialogContainer(), null, "Elrejtés closes popover");
				assert.equal(pillAction.name, "", "hidden pill has empty name so top-bar probe shrinks to 36x36");
				assert.equal(pillAction.icon, buildStealthRingSvg());
				assert.equal(pillAction.icon?.includes("xmlns"), false);
				const diskHidden = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8")) as ExamPlannerState;
				assert.equal(diskHidden.momentum?.pillHidden, true);

				// While hidden: 30s live tick skips refreshActions(), background tracking continues!
				const refreshesWhileHidden = refreshCount;
				fakeNow += 60_000;
				await new Promise((r) => setTimeout(r, 45));
				assert.equal(refreshCount, refreshesWhileHidden, "30s live tick must skip refreshActions() while hidden");

				// 1-click direct restore via pillAction.run() -> restores pill WITHOUT opening popover!
				const opensBeforeRestore = dialogOpenCount;
				pillAction.run({ placement: "top-bar", surface: "session", sessionId: chatId, kind: "teaching" } as unknown as PluginActionContext);
				await new Promise((r) => setTimeout(r, 45));
				assert.equal(dialogOpenCount, opensBeforeRestore, "1-click restore must NOT open popover");
				assert.ok(pillAction.name.length > 0 && pillAction.name.length <= MOMENTUM_MAX_PILL_CHARS);
				const diskRestored = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8")) as ExamPlannerState;
				assert.equal("pillHidden" in (diskRestored.momentum ?? {}), false, "pillHidden omitted when restored to false");

				// 7. renderTodayView exposes compact focus summary inside Mai részletek popover (and omits duplicate momentum bar)
				const fullSnap = (await rpcHandlers.get("get-state")!({ todayIso: todayKey })) as PlannerSnapshot;
				const todayEl = renderTodayView(frontendCtx, fullSnap, frontendAbort.signal, {
					launchingKeys: new Set(),
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
					onOpenCoursesTab: () => undefined,
				}) as unknown as StubElement;
				assert.equal(todayEl.findOne((el) => el.getAttribute("data-ep-momentum-bar") === "true"), null);
				const focusSummary = todayEl.findOne((el) => el.getAttribute("data-ep-momentum-focus-summary") === "true");
				assert.ok(focusSummary, "renderTodayView exposes compact focus summary in Mai részletek popover");
				assert.ok(focusSummary.textContent.includes("Fókuszblokk:"));
				assert.ok(focusSummary.textContent.includes("ablakváltás"));
			} finally {
				controller.dispose();
				frontendAbort.abort();
				disposeBackend();
				backendAbort.abort();
			}
			assert.equal(win.listenerCount(), 0);
			assert.equal(doc.listenerCount(), 0);
		});
	});

	it("S7 polishes: simultaneous GODLIKE+Overcharge fires both visuals (1 chime), rejecting audioCtx.close() silent, unchanged hydrate preserves odometer, and styles.css has stealth + menuitem fallback", async () => {
		await withStubDocument(async () => {
			// 1. Rejecting AudioContext.close() produces 0 unhandled rejections & chime counter tracks 1 chime
			let chimeCalls = 0;
			let closeCalls = 0;
			const prevAudio = (globalThis as { AudioContext?: unknown }).AudioContext;
			const prevRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
			const prevCancelRaf = (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;

			class StubAudioContext {
				currentTime = 0;
				destination = {};
				constructor() {
					chimeCalls += 1;
				}
				createOscillator() {
					return {
						type: "",
						frequency: { setValueAtTime: () => undefined },
						connect: () => undefined,
						start: () => undefined,
						stop: () => undefined,
					};
				}
				createGain() {
					return {
						gain: {
							setValueAtTime: () => undefined,
							exponentialRampToValueAtTime: () => undefined,
						},
						connect: () => undefined,
					};
				}
				close() {
					closeCalls += 1;
					return Promise.reject(new Error("already closed"));
				}
			}
			(globalThis as { AudioContext?: unknown }).AudioContext = StubAudioContext;
			const pendingRafs: Array<(ts: number) => void> = [];
			(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (cb: (ts: number) => void) => {
				pendingRafs.push(cb);
				return pendingRafs.length;
			};
			(globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = () => undefined;

			try {
				assert.equal(playMomentumChime("godlike"), true);

				// 2. Simultaneous GODLIKE + Overcharge -> both wave + odometer fire, ONLY 1 chime
				const notifListeners: Array<(e: PluginNotification) => void> = [];
				let activeDialogContainer: StubElement | null = null;
				const abort = new AbortController();
				const baseSnap: MomentumSnapshot = {
					studyDay: "2026-06-15",
					computedAtMs: Date.now(),
					activeChatId: "c1",
					paused: false,
					soundEnabled: true,
					pillHidden: false,
					isWarmup: false,
					hasActiveExams: true,
					activeMinutes: 20,
					todayTargetMinutes: 90,
					todayProgressTEU: 0.5,
					todayTargetTEU: 1.0,
					todayProgressPct: 80,
					todayRingPct: 80,
					isOvercharged: false,
					activeVelocity: 1.5,
					baselineVelocity: 1.5,
					requiredExamVelocity: 1.5,
					historicalVelocity: 1.5,
					vsPersonalPct: 0,
					checkAccuracyFactor: 1.0,
					passedChecks: 2,
					totalChecks: 2,
					cleanStreak: 2,
					paceMultiplier: 1.0,
					pacePct: 100,
					tier: classifyMomentumTier(100),
					pillLabel: formatPillLabel(80, 1.0, 100, false),
					examReadinessPct: 50,
					todayDeltaPct: 2.5,
					helperFriction: { active: false, minutes: 0, message: null },
					focus: { currentFocusBlockMinutes: 10, longestFocusBlockMinutes: 10, interruptionCount: 0, awayMinutes: 0 },
				};
				let currentMockSnap = baseSnap;
				const actions = new Map<string, PluginAction>();

				const mockCtx = {
					manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.3.0", minAppVersion: "0.7.0" },
					signal: abort.signal,
					cleanup: () => undefined,
					registerView: () => () => undefined,
					registerAction: (a: PluginAction) => {
						actions.set(a.id, a);
						return () => actions.delete(a.id);
					},
					placeAction: () => () => undefined,
					refreshActions: () => undefined,
					registerSettings: () => () => undefined,
					registerToolRenderer: () => () => undefined,
					call: async () => currentMockSnap,
					onNotification: (l: (e: PluginNotification) => void) => {
						notifListeners.push(l);
						return () => undefined;
					},
					onAppEvent: () => () => undefined,
					onResync: () => () => undefined,
					app: { pathname: () => "/chat/c1", openSession: () => undefined, openHome: () => undefined, openView: () => undefined, openSettings: () => undefined },
					ui: {
						mountButton: (host: HTMLElement, props: { label: string }) => {
							const b = new StubElement("button");
							b.textContent = props.label;
							(host as unknown as StubElement).replaceChildren(b);
							return { update: () => undefined, dispose: () => undefined };
						},
						mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
						openDialog: (props: PluginDialogProps) => {
							const dAbort = new AbortController();
							activeDialogContainer = new StubElement("div");
							if (typeof props.content === "function") {
								props.content(activeDialogContainer as unknown as HTMLElement, dAbort.signal);
							}
							return { update: () => undefined, dispose: () => dAbort.abort() };
						},
					},
				} as unknown as PluginFrontendContext;

				const ctrl = registerMomentumTopBar(mockCtx, {
					liveTickMs: 0,
					clockTickMs: 0,
					awaySafetyFlushMs: 0,
					routePollMs: 0,
					windowTarget: null,
					documentTarget: null,
				});
				try {
					await new Promise((r) => setTimeout(r, 20));
					// Open popover -> starts odometer rAF, then unchanged hydrate arrives during active odometer -> must NOT rebuild DOM!
					actions.get("exam-planner-momentum")!.run({ placement: "top-bar", surface: "session", sessionId: "c1", kind: "teaching" } as unknown as PluginActionContext);
					const dialogRootBeforeHydrate = activeDialogContainer!.children[0];
					assert.ok(pendingRafs.length > 0, "odometer animation scheduled rAF");
					await new Promise((r) => setTimeout(r, 25));
					assert.equal(
						activeDialogContainer!.children[0],
						dialogRootBeforeHydrate,
						"unchanged hydrate during active 250ms odometer must preserve popover DOM",
					);

					// Now push simultaneous GODLIKE (150%) + Overcharge (110%)
					chimeCalls = 0;
					const godlikeOvercharge: MomentumSnapshot = {
						...baseSnap,
						todayProgressPct: 110,
						todayRingPct: 100,
						isOvercharged: true,
						paceMultiplier: 1.5,
						pacePct: 150,
						tier: classifyMomentumTier(150),
						pillLabel: formatPillLabel(110, 1.5, 150, false),
					};
					currentMockSnap = godlikeOvercharge;
					const rafsBefore = pendingRafs.length;
					for (const l of notifListeners) {
						l({ pluginId: "exam-planner", topic: "momentum-updated", data: godlikeOvercharge });
					}
					assert.equal(chimeCalls, 1, "simultaneous GODLIKE + Overcharge plays exactly 1 chime");
					assert.ok(pendingRafs.length > rafsBefore, "odometer visual fired for GODLIKE");
					const waveBar = activeDialogContainer!.findOne((el) => el.className.includes("ep-mom-bar-wave"));
					assert.ok(waveBar, "overcharge wave visual ALSO fired simultaneously with GODLIKE");
				} finally {
					ctrl.dispose();
					abort.abort();
				}

				// Wait for the 320ms close timer to verify rejecting audioCtx.close() is completely silent
				await new Promise((r) => setTimeout(r, 360));
				assert.ok(closeCalls >= 1);

				// 3. Monotonic clock helper check
				assert.equal(formatFocusClockMMSS(0), "00:00");
				assert.equal(formatFocusClockMMSS(863), "14:23");
				const clock0 = computeLiveFocusClockSeconds(baseSnap, baseSnap.computedAtMs + 1_000, { isAiThinking: false, isActive: true });
				const clock1 = computeLiveFocusClockSeconds(baseSnap, baseSnap.computedAtMs + 2_000, { isAiThinking: false, isActive: true });
				assert.equal(clock1.totalSeconds - clock0.totalSeconds, 1);

				// 4. CSS stealth square + overflow menuitem fallback check
				const cssPath = path.resolve(import.meta.dirname, "..", "src", "styles.css");
				const css = fs.readFileSync(cssPath, "utf8");
				assert.ok(css.includes('button[data-plugin-action="exam-planner/exam-planner-momentum-top-bar"]:not([role="menuitem"])[title=""]'));
				assert.ok(css.includes('button[data-plugin-action="exam-planner/exam-planner-momentum-top-bar"][role="menuitem"][title=""]::after'));
				assert.ok(css.includes('content: "Napi tempó megjelenítése"'));
			} finally {
				if (prevAudio === undefined) delete (globalThis as { AudioContext?: unknown }).AudioContext;
				else (globalThis as { AudioContext?: unknown }).AudioContext = prevAudio;
				if (prevRaf === undefined) delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
				else (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = prevRaf;
				if (prevCancelRaf === undefined) delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
				else (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = prevCancelRaf;
			}
		});
	});
});

// ─── lh-7bc: External-Agent Focus & Window-Switch Telemetry Summary (Option B) ───

describe("lh-7bc S1: Multi-Day Rollover, Post-RPC Capture, Deleted-Chat Fallback & Clock-Backwards Guard", () => {
	it("finalizes Day 1 into dailyHistory[0] on Day 3 without Day 2 zeros, captures post-RPC chats, reconciles deleted chats, and guards clock-backwards", async () => {
		const dataDir = makeTempDir("ep-lh7bc-s1-");
		const day1 = "2026-06-15";
		const day3 = "2026-06-17";
		const day1Base = localMs(2026, 6, 15, 10, 0);
		const day3Base = localMs(2026, 6, 17, 10, 0);

		let day1Msgs = makeTeachingMessages(day1Base, [
			{ kind: "probe_skip", offsetMin: 0 },
			{ kind: "user", offsetMin: 2 },
			{ kind: "check_quiz", offsetMin: 10, correct: true },
		]);
		let chatUpdatedAt = new Date(day1Base + 10 * 60_000).toISOString();
		let includeChat = true;

		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();
		const ctx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.3.0", minAppVersion: "0.7.0" },
			directory: dataDir,
			dataDirectory: dataDir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: dataDir,
				listSessions: (): ChatListItem[] =>
					includeChat
						? [
								{
									id: "chat-d1",
									title: "Makroökonómia",
									kind: "teach",
									createdAt: new Date(day1Base).toISOString(),
									updatedAt: chatUpdatedAt,
									messageCount: day1Msgs.length,
									phase: "teach",
									busy: false,
									compacting: false,
									pendingQuestion: false,
									pendingProblem: false,
								} as unknown as ChatListItem,
							]
						: [],
				getSession: (id: string) =>
					includeChat && id === "chat-d1"
						? ({
								id: "chat-d1",
								title: "Makroökonómia",
								createdAt: new Date(day1Base).toISOString(),
								updatedAt: chatUpdatedAt,
								kind: "teach",
								messages: day1Msgs,
							} as unknown as ChatRecord)
						: null,
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
			},
			inference: {
				catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: { on: () => () => undefined, emit: () => undefined },
		} as unknown as PluginBackendContext;

		const dispose = activateBackend(ctx);
		try {
			const update = rpcHandlers.get("update-momentum-state")!;

			// Day 1 telemetry: boot + lesson open + 1 micro-glance + 1 away interval
			await update({
				action: "record-telemetry",
				todayIso: day1,
				bootId: "boot-d1",
				batchId: "batch-d1-1",
				appOpenDelta: 1,
				lessonOpenDelta: 2,
				microGlances: [{ startMs: day1Base + 4 * 60_000, endMs: day1Base + 4 * 60_000 + 5_000 }],
				awayIntervals: [{ startMs: day1Base + 6 * 60_000, endMs: day1Base + 7 * 60_000 }],
			});

			// User continues studying on Day 1 AFTER the last Day 1 RPC, and ALSO edits the chat on Day 3!
			day1Msgs = makeTeachingMessages(day1Base, [
				{ kind: "probe_skip", offsetMin: 0 },
				{ kind: "user", offsetMin: 2 },
				{ kind: "check_quiz", offsetMin: 10, correct: true },
				{ kind: "user", offsetMin: 18 },
				{ kind: "check_quiz", offsetMin: 26, correct: true },
			]);
			chatUpdatedAt = new Date(day3Base + 5 * 60_000).toISOString();

			// Day 3 rollover via Day 3 record-telemetry (Day 2 skipped completely!)
			await update({
				action: "record-telemetry",
				todayIso: day3,
				bootId: "boot-d3",
				batchId: "batch-d3-1",
				appOpenDelta: 1,
				lessonOpenDelta: 1,
				microGlances: [{ startMs: day3Base + 2 * 60_000, endMs: day3Base + 2 * 60_000 + 4_000 }],
			});

			const diskDay3 = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8")) as ExamPlannerState;
			assert.equal(diskDay3.momentum?.studyDay, day3);
			assert.equal(diskDay3.momentum?.dailyHistory?.length, 1, "Day 2 idle gap must NOT fabricate a zero row");
			const d1Hist = diskDay3.momentum!.dailyHistory![0]!;
			assert.equal(d1Hist.day, day1);
			assert.ok(d1Hist.activeMin >= 20, `post-RPC Day 1 messages must be captured at rollover, got ${d1Hist.activeMin}`);
			assert.equal(d1Hist.awayCount, 1);
			assert.equal(d1Hist.microGlanceCount, 1);
			assert.equal(d1Hist.appOpenCount, 1);
			assert.equal(d1Hist.lessonOpenCount, 2);
			// Day 3's own telemetry applied AFTER rollover reset!
			assert.equal(diskDay3.momentum?.appOpenCount, 1);
			assert.equal(diskDay3.momentum?.lessonOpenCount, 1);
			assert.equal(diskDay3.momentum?.microGlanceCount, 1);
			assert.deepEqual(diskDay3.momentum?.seenBootIds, ["boot-d3"]);

			// Clock-backwards / older explicit todayIso ("2026-06-16" < "2026-06-17"):
			// 1. Stale telemetry/pause actions are read-only no-ops (0 writes)
			const rawBeforeStale = fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8");
			await update({ action: "toggle-pause", todayIso: "2026-06-16" });
			await update({
				action: "record-away",
				todayIso: "2026-06-16",
				awayIntervals: [{ startMs: localMs(2026, 6, 16, 10, 0), endMs: localMs(2026, 6, 16, 10, 2) }],
			});
			await update({
				action: "record-telemetry",
				todayIso: "2026-06-16",
				appOpenDelta: 1,
				bootId: "boot-stale",
			});
			assert.equal(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8"), rawBeforeStale, "clock-backwards telemetry/pause must be 0-write no-op");

			// 2. Preference action preserves studyDay=day3 and all Day 3 counters/history
			await update({ action: "set-sound", soundEnabled: true, todayIso: "2026-06-16" });
			const diskAfterPref = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8")) as ExamPlannerState;
			assert.equal(diskAfterPref.momentum?.studyDay, day3);
			assert.equal(diskAfterPref.momentum?.soundEnabled, true);
			assert.equal(diskAfterPref.momentum?.appOpenCount, 1);
			assert.equal(diskAfterPref.momentum?.dailyHistory?.length, 1);

			// 3. Deleted-chat fallback & historical exam-pace preservation in reconcileRolloverRollup
			const cachedRollup: MomentumDailyRollup = {
				day: day1,
				activeMin: 25,
				bestFocusMin: 18,
				awayCount: 1,
				awayMin: 1.5,
				microGlanceCount: 3,
				appOpenCount: 1,
				lessonOpenCount: 2,
				completedTeu: 0.4,
				progressPct: 80,
				pacePct: 125,
				paceMultiplier: 1.25,
				tier: "ultra",
			};
			// Chats deleted -> recomputed has 0 activeMin/completedTeu -> keeps cached with max counters
			const deletedReconciled = reconcileRolloverRollup(
				{ ...cachedRollup, activeMin: 0, bestFocusMin: 0, completedTeu: 0, progressPct: 0, pacePct: 100, paceMultiplier: 1.0, tier: "normal", microGlanceCount: 4 },
				cachedRollup,
			);
			assert.equal(deletedReconciled.activeMin, 25);
			assert.equal(deletedReconciled.pacePct, 125);
			assert.equal(deletedReconciled.microGlanceCount, 4);

			// Same chat work after exam later expired -> preserves cached exam-relative pacePct/tier
			const expiredExamReconciled = reconcileRolloverRollup(
				{ ...cachedRollup, progressPct: 40, pacePct: 75, paceMultiplier: 0.75, tier: "behind" },
				cachedRollup,
			);
			assert.equal(expiredExamReconciled.pacePct, 125);
			assert.equal(expiredExamReconciled.tier, "ultra");

			// Rollover Day 3 -> Day 4 when Day 3 chats deleted still keeps Day 3 todayRollup
			includeChat = false;
			await update({ action: "set-pause", paused: false, todayIso: "2026-06-18" });
			const diskDay4 = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8")) as ExamPlannerState;
			assert.equal(diskDay4.momentum?.dailyHistory?.length, 2);
			assert.equal(diskDay4.momentum?.dailyHistory?.[0]?.day, day3);
			assert.equal(diskDay4.momentum?.dailyHistory?.[0]?.appOpenCount, 1);
			assert.equal(diskDay4.momentum?.dailyHistory?.[1]?.day, day1);
		} finally {
			dispose();
			abort.abort();
		}
	});
});

describe("lh-7bc S2: Counters, Boot/Batch Dedup, Individual Pause Subtraction & lh-7u1 Contract", () => {
	it("deduplicates bootId & batchId, counts lesson opens accurately, buffers 1s..9.999s micro-glances without triggering away onFlush, and subtracts pauses individually", async () => {
		// 1. resolveTabBootId: reuses sessionStorage key across reloads, distinct across tabs, fail-silent when unavailable
		const tabStore = new Map<string, string>();
		const mockStorage = {
			getItem: (k: string) => tabStore.get(k) ?? null,
			setItem: (k: string, v: string) => {
				tabStore.set(k, v);
			},
		};
		const bootA1 = resolveTabBootId(mockStorage);
		const bootA2 = resolveTabBootId(mockStorage);
		assert.equal(bootA1, bootA2, "same tab reload reuses bootId");
		const bootB = resolveTabBootId({
			getItem: () => null,
			setItem: () => undefined,
		});
		assert.notEqual(bootA1, bootB, "new tab gets distinct bootId");
		const bootFallback = resolveTabBootId({
			getItem: () => {
				throw new Error("blocked");
			},
			setItem: () => {
				throw new Error("blocked");
			},
		});
		assert.ok(bootFallback.length > 0);

		// 2. countValidMicroGlances: short pause inside 1 micro-glance counts AT MOST +1 (never splits/double-counts)
		const dayStart = localMs(2026, 6, 15, 4, 0);
		const dayEnd = localMs(2026, 6, 16, 4, 0);
		const t0 = localMs(2026, 6, 15, 10, 0);
		assert.equal(
			countValidMicroGlances(
				[
					{ startMs: t0, endMs: t0 + 999 }, // <1s -> 0
					{ startMs: t0 + 20_000, endMs: t0 + 30_000 }, // 10s with 2s pause inside -> 8s unpaused -> +1 (NOT 2!)
					{ startMs: t0 + 40_000, endMs: t0 + 48_000 }, // 8s completely paused -> 0
					{ startMs: t0 + 60_000, endMs: t0 + 70_000 }, // 10s -> not a micro-glance -> 0
				],
				{
					dayStartMs: dayStart,
					upperBoundMs: dayEnd,
					mergedPauses: [
						{ startMs: t0 + 24_000, endMs: t0 + 26_000 },
						{ startMs: t0 + 39_000, endMs: t0 + 50_000 },
					],
				},
			),
			1,
		);

		// 3. Tracker contract: micro-glances never touch onFlush/getPendingCount(), lesson opens ignore /chat/new & dupes, failed retry keeps exact batchId
		const win = new StubEventTarget() as StubEventTarget & { navigation?: StubEventTarget };
		const nav = new StubEventTarget();
		win.navigation = nav;
		const doc = new StubEventTarget() as StubEventTarget & { visibilityState: string; hasFocus: () => boolean };
		doc.visibilityState = "visible";
		doc.hasFocus = () => true;

		let currentPath = "/chat/new";
		let clock = t0;
		let pausedFlag = false;
		const awayFlushes: MomentumAwayInterval[][] = [];
		const telFlushes: FocusTelemetryBatch[] = [];
		let failFirstTel = true;

		const tracker = createFocusTelemetryTracker({
			getPathname: () => currentPath,
			now: () => clock,
			windowTarget: win,
			documentTarget: doc,
			debounceMs: 25,
			safetyFlushMs: 0,
			routePollMs: 0,
			bootId: bootA1,
			bootTelemetryDelayMs: 0,
			isPaused: () => pausedFlag,
			onFlush: async (batch) => {
				awayFlushes.push(batch);
				return true;
			},
			onFlushTelemetry: async (batch) => {
				telFlushes.push(batch);
				if (failFirstTel) {
					failFirstTel = false;
					return false;
				}
				return true;
			},
		});

		try {
			// /chat/new -> 0 lesson opens
			assert.equal(tracker.getPendingCount(), 0);
			// Open /chat/a -> 1 lesson open; hashchange/blur/focus/dupe nav -> still 1
			currentPath = "/chat/a";
			nav.dispatch("navigatesuccess");
			currentPath = "/chat/a#sec2";
			win.dispatch("hashchange");
			nav.dispatch("navigatesuccess");
			// Micro-glance 5s (<10s) -> buffered in telemetry, NOT away onFlush, 0 immediate RPC!
			win.dispatch("blur");
			clock += 5_000;
			win.dispatch("focus");
			// <1s glitch -> dropped
			win.dispatch("blur");
			clock += 500;
			win.dispatch("focus");
			// Paused micro-glance -> dropped
			pausedFlag = true;
			win.dispatch("blur");
			clock += 6_000;
			win.dispatch("focus");
			pausedFlag = false;
			// Navigate /chat/a -> / -> /chat/a -> 2nd lesson open!
			currentPath = "/";
			win.dispatch("popstate");
			clock += 3_000;
			currentPath = "/chat/a";
			win.dispatch("popstate");

			await new Promise((r) => setTimeout(r, 40));
			assert.equal(awayFlushes.length, 0, "micro-glances must NEVER call away onFlush");
			assert.equal(tracker.getPendingCount(), 0, "getPendingCount stays strictly for >=10s away");
			assert.equal(telFlushes.length, 0, "micro-glances must NOT trigger immediate RPC on return");

			// Flush telemetry -> first fails, retry sends EXACT same batchId!
			assert.equal(await tracker.flushTelemetryNow(), false);
			assert.equal(await tracker.flushTelemetryNow(), true);
			assert.equal(telFlushes.length, 2);
			assert.equal(telFlushes[0]!.batchId, telFlushes[1]!.batchId, "failed retry preserves exact batchId");
			assert.equal(telFlushes[0]!.appOpenDelta, 1);
			assert.equal(telFlushes[0]!.lessonOpenDelta, 2);
			assert.equal(telFlushes[0]!.microGlances?.length, 2); // 5s blur + 3s route-away
		} finally {
			tracker.dispose();
		}

		// 4. Backend dedup of bootId & batchId + seenBootIds FIFO 32 cap
		const dataDir = makeTempDir("ep-lh7bc-dedup-");
		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();
		const backendCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.3.0", minAppVersion: "0.7.0" },
			directory: dataDir,
			dataDirectory: dataDir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: dataDir,
				listSessions: () => [],
				getSession: () => null,
				graph: () => ({ nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [] }),
			},
			inference: {
				catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: { on: () => () => undefined, emit: () => undefined },
		} as unknown as PluginBackendContext;
		const disposeBackend = activateBackend(backendCtx);
		try {
			const update = rpcHandlers.get("update-momentum-state")!;
			const dayKey = "2026-06-15";
			await update({
				action: "record-telemetry",
				todayIso: dayKey,
				bootId: "boot-same",
				batchId: "batch-dup-1",
				appOpenDelta: 1,
				lessonOpenDelta: 2,
				microGlances: [{ startMs: t0, endMs: t0 + 4_000 }],
			});
			// Retrying exact same batchId -> 0-write no-op!
			const rawAfterFirst = fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8");
			await update({
				action: "record-telemetry",
				todayIso: dayKey,
				bootId: "boot-same",
				batchId: "batch-dup-1",
				appOpenDelta: 1,
				lessonOpenDelta: 2,
				microGlances: [{ startMs: t0, endMs: t0 + 4_000 }],
			});
			assert.equal(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8"), rawAfterFirst);

			// New batchId with SAME bootId (F5 reload) -> appOpenCount stays 1!
			await update({
				action: "record-telemetry",
				todayIso: dayKey,
				bootId: "boot-same",
				batchId: "batch-reload-2",
				appOpenDelta: 1,
			});
			assert.equal(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8"), rawAfterFirst);

			// 35 distinct bootIds -> seenBootIds FIFO capped at 32
			for (let i = 0; i < 35; i += 1) {
				await update({
					action: "record-telemetry",
					todayIso: dayKey,
					bootId: `boot-tab-${i}`,
					batchId: `batch-tab-${i}`,
					appOpenDelta: 1,
				});
			}
			const disk = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8")) as ExamPlannerState;
			assert.equal(disk.momentum?.seenBootIds?.length, MAX_MOMENTUM_SEEN_BOOT_IDS);
			assert.equal(disk.momentum?.appOpenCount, 36);
		} finally {
			disposeBackend();
			abort.abort();
		}
	});
});

describe("lh-7bc S3: Seeded Property-Based Invariants (>=220 cases each)", () => {
	const CASES = 220;

	it("Prop 1..4 (220 cases): dailyHistory <=30 strictly descending, bounded counters, rolling7d exactness, and serializeFocusReport <16_384B with 0 PII", () => {
		const rng = makeRng(9701);
		const studyDay = "2026-06-30";
		const dayBase = localMs(2026, 6, 30, 5, 0);

		for (let i = 0; i < CASES; i += 1) {
			// Generate up to 40 random history rows (including duplicates, >= studyDay, and older dates)
			const rawHistory: MomentumDailyRollup[] = [];
			const rowCount = 1 + Math.floor(rng() * 40);
			for (let k = 0; k < rowCount; k += 1) {
				const offset = Math.floor(rng() * 45) - 2; // -2..42 days ago (some >= studyDay!)
				const dt = new Date(Date.UTC(2026, 5, 30 - offset));
				const day = dt.toISOString().slice(0, 10);
				rawHistory.push({
					day,
					activeMin: Number((rng() * 240).toFixed(2)),
					bestFocusMin: Number((rng() * 120).toFixed(2)),
					awayCount: Math.floor(rng() * 25),
					awayMin: Number((rng() * 40).toFixed(2)),
					microGlanceCount: Math.floor(rng() * 60),
					appOpenCount: Math.floor(rng() * 12),
					lessonOpenCount: Math.floor(rng() * 20),
					completedTeu: Number((rng() * 3).toFixed(2)),
					progressPct: Math.floor(rng() * 180),
					pacePct: Math.floor(rng() * 200),
					paceMultiplier: Number((rng() * 2.5).toFixed(2)),
					tier: classifyMomentumTier(Math.floor(rng() * 200)).id,
				});
			}

			const normalizedHist = upsertDailyHistory(rawHistory, null, studyDay);
			assert.ok(normalizedHist.length <= MAX_MOMENTUM_DAILY_HISTORY);
			for (let j = 0; j < normalizedHist.length; j += 1) {
				assert.ok(normalizedHist[j]!.day < studyDay, `case ${i}: history day >= studyDay`);
				if (j > 0) {
					assert.ok(normalizedHist[j - 1]!.day > normalizedHist[j]!.day, `case ${i}: not strictly descending`);
				}
			}

			// Generate up to 200 away intervals (worst-case 200 away + 30 history rows!)
			const awayCount = i % 10 === 0 ? MAX_MOMENTUM_AWAY_INTERVALS : Math.floor(rng() * 120);
			const awayIntervals: MomentumAwayInterval[] = [];
			for (let a = 0; a < awayCount; a += 1) {
				const s = dayBase + a * 60_000;
				awayIntervals.push({ startMs: s, endMs: s + 25_000 });
			}

			const snap = computeMomentumSnapshot({
				nowMs: dayBase + 220 * 60_000,
				todayKey: studyDay,
				activeChatId: "SECRET-CHAT-ID-XYZ",
				sessions: [],
				roadmap: makeRoadmap({ todayIso: studyDay }),
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
				persisted: {
					studyDay,
					pauses: [],
					awayIntervals,
					microGlanceCount: Math.floor(rng() * 1500), // test clamping at 1000
					appOpenCount: Math.floor(rng() * 700), // test clamping at 500
					lessonOpenCount: Math.floor(rng() * 700), // test clamping at 500
					seenBootIds: ["SECRET-BOOT-ID-123"],
					dailyHistory: normalizedHist,
				},
			});

			const rollup = buildDailyRollup(snap, {
				microGlanceCount: Math.floor(rng() * 1500),
				appOpenCount: Math.floor(rng() * 700),
				lessonOpenCount: Math.floor(rng() * 700),
			});
			assert.ok(rollup.microGlanceCount <= MAX_MOMENTUM_MICRO_GLANCES);
			assert.ok(rollup.appOpenCount <= MAX_MOMENTUM_OPENS_PER_DAY);
			assert.ok(rollup.lessonOpenCount <= MAX_MOMENTUM_OPENS_PER_DAY);

			const r7 = computeRolling7d(studyDay, rollup, normalizedHist);
			assert.ok(r7.daysTracked >= 0 && r7.daysTracked <= 7);
			for (const num of [
				r7.avgActiveMin,
				r7.avgBestFocusMin,
				r7.avgAwayCount,
				r7.avgMicroGlanceCount,
				r7.totalAppOpens,
				r7.totalLessonOpens,
			]) {
				assert.equal(Number.isFinite(num), true);
				assert.ok(num >= 0);
			}

			const report = buildFocusReport({
				snapshot: snap,
				persisted: {
					studyDay,
					pauses: [],
					awayIntervals,
					microGlanceCount: rollup.microGlanceCount,
					appOpenCount: rollup.appOpenCount,
					lessonOpenCount: rollup.lessonOpenCount,
					seenBootIds: ["SECRET-BOOT-ID-123"],
					dailyHistory: normalizedHist,
				},
			});
			const { json, fingerprint } = serializeFocusReport(report);
			const bytes = Buffer.byteLength(json, "utf8");
			assert.ok(bytes < MAX_FOCUS_REPORT_BYTES, `case ${i}: serialized focus-report ${bytes}B >= 16384B`);
			assert.equal(json.includes("SECRET-CHAT-ID-XYZ"), false);
			assert.equal(json.includes("SECRET-BOOT-ID-123"), false);
			assert.equal(fingerprint.includes("generatedAt"), false);

			const parsed = JSON.parse(json) as FocusReport;
			assert.equal(parsed.schemaVersion, FOCUS_REPORT_SCHEMA_VERSION);
			assert.equal(parsed.studyDay, studyDay);
			assert.ok(parsed.today.awayIntervals.length <= 80);
			assert.equal(parsed.today.awayCount, awayCount, "full awayCount preserved even when exported intervals trimmed");
		}
	});
});

describe("lh-7bc S4: Semantic Dirty-Check, Atomic Write Failure Resilience & Store Validation", () => {
	it("skips unchanged focus-report writes (mtime unchanged), retries after write error without breaking RPCs, and validates/omits persisted fields", async () => {
		// 1. Store validation & withStatePreserved omission
		const preserved = withStatePreserved(
			{ version: 2, revision: 1, courses: [], topics: [] },
			{
				momentum: {
					studyDay: "2026-06-15",
					pauses: [],
					microGlanceCount: 0,
					appOpenCount: 0,
					lessonOpenCount: 0,
					seenBootIds: [],
					dailyHistory: [],
				},
			},
		);
		for (const key of ["microGlanceCount", "appOpenCount", "lessonOpenCount", "seenBootIds", "dailyHistory"]) {
			assert.equal(key in (preserved.momentum ?? {}), false, `${key} should be omitted when 0/empty`);
		}
		assert.throws(() =>
			validateMomentumState({
				studyDay: "2026-06-15",
				pauses: [],
				dailyHistory: [
					{
						day: "2026-06-15", // must be strictly < studyDay!
						activeMin: 10,
						bestFocusMin: 10,
						awayCount: 0,
						awayMin: 0,
						microGlanceCount: 0,
						appOpenCount: 1,
						lessonOpenCount: 0,
						completedTeu: 0,
						progressPct: 0,
						pacePct: 100,
						paceMultiplier: 1,
						tier: "normal",
					},
				],
			}),
		);
		assert.throws(() =>
			validateMomentumState({ studyDay: "2026-06-15", pauses: [], seenBootIds: ["bad id with spaces"] }),
		);

		// 2. Dirty-check mtime + write failure resilience (never breaks RPC & retries on next event)
		const dataDir = makeTempDir("ep-lh7bc-dirty-");
		const reportPath = path.join(dataDir, FOCUS_REPORT_FILENAME);
		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();
		const backendCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.3.0", minAppVersion: "0.7.0" },
			directory: dataDir,
			dataDirectory: dataDir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: dataDir,
				listSessions: () => [],
				getSession: () => null,
				graph: () => ({ nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [] }),
			},
			inference: {
				catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: { on: () => () => undefined, emit: () => undefined },
		} as unknown as PluginBackendContext;

		const dispose = activateBackend(backendCtx);
		try {
			const update = rpcHandlers.get("update-momentum-state")!;
			const dayKey = "2026-06-15";

			// Block focus-report.json by placing a directory at its exact path -> write fails silently, RPC still succeeds!
			fs.mkdirSync(reportPath);
			const snapDuringErr = (await update({
				action: "record-telemetry",
				todayIso: dayKey,
				bootId: "boot-err-1",
				batchId: "batch-err-1",
				appOpenDelta: 1,
			})) as MomentumSnapshot;
			assert.equal(snapDuringErr.studyDay, dayKey, "focus-report write error must NEVER fail RPC");

			// Remove blocking directory -> next event with identical semantic content retries & succeeds because fingerprint was NOT updated on error!
			fs.rmSync(reportPath, { recursive: true, force: true });
			await update({ action: "set-sound", soundEnabled: false, todayIso: dayKey });
			assert.equal(fs.existsSync(reportPath), true, "failed write must retry and succeed once unblocked");
			const mtime1 = fs.statSync(reportPath).mtimeMs;

			await new Promise((r) => setTimeout(r, 30));
			// Identical soundEnabled=false commit -> semantic report unchanged -> skips disk write (mtime untouched!)
			await update({ action: "set-sound", soundEnabled: false, todayIso: dayKey });
			const mtime2 = fs.statSync(reportPath).mtimeMs;
			assert.equal(mtime2, mtime1, "unchanged semantic report must skip disk write");
		} finally {
			dispose();
			abort.abort();
		}
	});
});

describe("lh-7bc S5: Real C-03 E2E On-Disk focus-report.json Pipeline", () => {
	it("produces schema-v1 <16KB zero-PII focus-report.json with 0 .tmp files across boot, lesson open, micro-glance, away, turn-settled & Day 1->Day 3 rollover", async () => {
		await withStubDocument(async () => {
			const dataDir = makeTempDir("ep-lh7bc-e2e-");
			const reportPath = path.join(dataDir, FOCUS_REPORT_FILENAME);
			const nowMs = Date.now();
			const todayKey = getStudyDayKey(nowMs, 4);
			const sessionBaseMs = nowMs - 15 * 60_000;
			const secretChatId = "chat-secret-pii-999";
			const secretTitle = "Titkos Vizsgacím 123";
			const secretBootId = "boot-secret-tab-xyz";

			const chatRecord: ChatRecord = {
				id: secretChatId,
				title: secretTitle,
				createdAt: new Date(sessionBaseMs).toISOString(),
				updatedAt: new Date(nowMs).toISOString(),
				kind: "teach",
				messages: makeTeachingMessages(sessionBaseMs, [
					{ kind: "probe_skip", offsetMin: 0 },
					{ kind: "user", offsetMin: 2 },
					{ kind: "check_quiz", offsetMin: 6, correct: true },
					{ kind: "user", offsetMin: 10 },
					{ kind: "check_quiz", offsetMin: 13, correct: true },
				]),
			} as unknown as ChatRecord;

			type BackendServerEvent = Parameters<Parameters<PluginBackendContext["events"]["on"]>[0]>[0];
			const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
			const serverListeners: Array<(ev: BackendServerEvent) => void> = [];
			const notifListeners: Array<(ev: PluginNotification) => void> = [];
			const backendAbort = new AbortController();
			const frontendAbort = new AbortController();

			const backendCtx = {
				manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.3.0", minAppVersion: "0.7.0" },
				directory: dataDir,
				dataDirectory: dataDir,
				signal: backendAbort.signal,
				cleanup: () => undefined,
				learning: {
					directory: dataDir,
					listSessions: (): ChatListItem[] => [
						{
							id: secretChatId,
							title: secretTitle,
							kind: "teach",
							createdAt: chatRecord.createdAt,
							updatedAt: chatRecord.updatedAt,
							messageCount: chatRecord.messages.length,
							phase: "teach",
							busy: false,
							compacting: false,
							pendingQuestion: false,
							pendingProblem: false,
						} as unknown as ChatListItem,
					],
					getSession: (id: string) => (id === secretChatId ? chatRecord : null),
					graph: () => ({ nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [] }),
				},
				inference: {
					catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
					stream: async function* () {
						throw new Error("unused");
					},
					complete: async () => {
						throw new Error("unused");
					},
				},
				registerInstructions: () => () => undefined,
				registerTools: () => () => undefined,
				handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
					rpcHandlers.set(name, fn);
					return () => rpcHandlers.delete(name);
				},
				events: {
					on: (l: (ev: BackendServerEvent) => void) => {
						serverListeners.push(l);
						return () => undefined;
					},
					emit: (topic: string, data?: unknown) => {
						for (const l of [...notifListeners]) l({ pluginId: "exam-planner", topic, data });
					},
				},
			} as unknown as PluginBackendContext;

			const disposeBackend = activateBackend(backendCtx);

			const win = new StubEventTarget() as StubEventTarget & { navigation?: StubEventTarget };
			const nav = new StubEventTarget();
			win.navigation = nav;
			const doc = new StubEventTarget() as StubEventTarget & { visibilityState: string; hasFocus: () => boolean };
			doc.visibilityState = "visible";
			doc.hasFocus = () => true;

			let clock = nowMs - 45_000;
			const frontendCtx = {
				manifest: backendCtx.manifest,
				signal: frontendAbort.signal,
				cleanup: () => undefined,
				registerView: () => () => undefined,
				registerAction: () => () => undefined,
				placeAction: () => () => undefined,
				refreshActions: () => undefined,
				registerSettings: () => () => undefined,
				registerToolRenderer: () => () => undefined,
				call: async <T = unknown>(op: string, input?: unknown): Promise<T> =>
					(await rpcHandlers.get(op)!(input)) as T,
				onNotification: (l: (ev: PluginNotification) => void) => {
					notifListeners.push(l);
					return () => undefined;
				},
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: {
					pathname: () => `/chat/${secretChatId}`,
					openSession: () => undefined,
					openHome: () => undefined,
					openView: () => undefined,
					openSettings: () => undefined,
				},
				ui: {
					mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
					mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: () => ({ update: () => undefined, dispose: () => undefined }),
				},
			} as unknown as PluginFrontendContext;

			const ctrl = registerMomentumTopBar(frontendCtx, {
				liveTickMs: 0,
				clockTickMs: 0,
				awayDebounceMs: 25,
				awaySafetyFlushMs: 0,
				routePollMs: 0,
				bootTelemetryDelayMs: 25,
				bootId: secretBootId,
				now: () => clock,
				windowTarget: win,
				documentTarget: doc,
			});

			try {
				// Wait for coalesced boot telemetry (appOpen=1, lessonOpen=1)
				await new Promise((r) => setTimeout(r, 50));

				// 1. Micro-glance (4s) + real >=10s away (25s) + pagehide flush
				win.dispatch("blur");
				clock += 4_000;
				win.dispatch("focus");

				win.dispatch("blur");
				clock += 25_000;
				win.dispatch("focus");

				await new Promise((r) => setTimeout(r, 50));
				win.dispatch("pagehide");
				await new Promise((r) => setTimeout(r, 40));

				// 2. Real backend turn-settled event -> debounced 200ms emit + syncFocusReport
				for (const l of serverListeners) l({ type: "turn-settled", chatId: secretChatId });
				await new Promise((r) => setTimeout(r, 260));

				assert.equal(fs.existsSync(reportPath), true, "focus-report.json must exist on disk");
				const rawToday = fs.readFileSync(reportPath, "utf8");
				assert.ok(Buffer.byteLength(rawToday, "utf8") < MAX_FOCUS_REPORT_BYTES);
				assert.equal(rawToday.includes(secretChatId), false, "0 chatId PII in focus-report.json");
				assert.equal(rawToday.includes(secretTitle), false, "0 chat title PII in focus-report.json");
				assert.equal(rawToday.includes(secretBootId), false, "0 bootId in focus-report.json");
				assert.equal(rawToday.includes(dataDir), false, "0 filesystem path in focus-report.json");

				const parsedToday = JSON.parse(rawToday) as FocusReport;
				assert.equal(parsedToday.schemaVersion, FOCUS_REPORT_SCHEMA_VERSION);
				assert.equal(parsedToday.studyDay, todayKey);
				assert.equal(parsedToday.today.appOpenCount, 1);
				assert.equal(parsedToday.today.lessonOpenCount, 1);
				assert.equal(parsedToday.today.microGlanceCount, 1);
				assert.equal(parsedToday.today.awayCount, 1);
				assert.equal(parsedToday.today.awayIntervals.length, 1);
				assert.equal(parsedToday.rolling7d.daysTracked, 1);
				assert.equal(parsedToday.rolling7d.totalAppOpens, 1);
				assert.equal(parsedToday.rolling7d.totalLessonOpens, 1);

				// 3. Rollover Day 1 -> Day 3 updates focus-report.json with dailyHistory[0] = Day 1 & rolling7d
				const d3Dt = new Date(nowMs + 2 * 86_400_000);
				const day3Key = getStudyDayKey(d3Dt.getTime(), 4);
				await rpcHandlers.get("update-momentum-state")!({
					action: "record-telemetry",
					todayIso: day3Key,
					bootId: "boot-d3-e2e",
					batchId: "batch-d3-e2e",
					appOpenDelta: 1,
				});

				const rawDay3 = fs.readFileSync(reportPath, "utf8");
				assert.ok(Buffer.byteLength(rawDay3, "utf8") < MAX_FOCUS_REPORT_BYTES);
				const parsedDay3 = JSON.parse(rawDay3) as FocusReport;
				assert.equal(parsedDay3.studyDay, day3Key);
				assert.equal(parsedDay3.dailyHistory.length, 1);
				assert.equal(parsedDay3.dailyHistory[0]!.day, todayKey);
				assert.equal(parsedDay3.dailyHistory[0]!.awayCount, 1);
				assert.equal(parsedDay3.dailyHistory[0]!.microGlanceCount, 1);
				assert.equal(parsedDay3.rolling7d.daysTracked, 2);
				assert.equal(parsedDay3.rolling7d.totalAppOpens, 2);

				// Zero .tmp files left behind
				const leftoverTmp = fs.readdirSync(dataDir).filter((f) => f.endsWith(".tmp"));
				assert.deepEqual(leftoverTmp, [], "0 .tmp files left in dataDirectory");
			} finally {
				ctrl.dispose();
				frontendAbort.abort();
				disposeBackend();
				backendAbort.abort();
			}
		});
	});

	it("Review regressions (BLOCKER #1, BLOCKER #2, NON-BLOCKER #3): chunks >50 lesson opens without deadlock, deduplicates batchId across 04:00 rollover, and preserves newer-day focus-report on clock-backwards preference edit", async () => {
		const dataDir = makeTempDir("ep-lh7bc-rev-");
		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();
		const backendCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.3.0", minAppVersion: "0.7.0" },
			directory: dataDir,
			dataDirectory: dataDir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: dataDir,
				listSessions: () => [],
				getSession: () => null,
				graph: () => ({ nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [] }),
			},
			inference: {
				catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: { on: () => () => undefined, emit: () => undefined },
		} as unknown as PluginBackendContext;

		const disposeBackend = activateBackend(backendCtx);
		try {
			const update = rpcHandlers.get("update-momentum-state")!;
			const day1 = "2026-06-15";
			const day2 = "2026-06-16";

			// 1. BLOCKER #1: >50 queued lesson opens (63) must chunk into <=50 batches & drain cleanly with 0 backend validation errors!
			const win = new StubEventTarget() as StubEventTarget & { navigation?: StubEventTarget };
			const nav = new StubEventTarget();
			win.navigation = nav;
			const doc = new StubEventTarget() as StubEventTarget & { visibilityState: string; hasFocus: () => boolean };
			doc.visibilityState = "visible";
			doc.hasFocus = () => true;
			let currentPath = "/";
			const seenBatchSizes: number[] = [];

			const tracker = createFocusTelemetryTracker({
				getPathname: () => currentPath,
				windowTarget: win,
				documentTarget: doc,
				debounceMs: 0,
				safetyFlushMs: 0,
				routePollMs: 0,
				bootId: "boot-chunk-1",
				bootTelemetryDelayMs: 0,
				onFlush: async () => true,
				onFlushTelemetry: async (batch) => {
					if (batch.lessonOpenDelta !== undefined) {
						seenBatchSizes.push(batch.lessonOpenDelta);
					}
					await update({ action: "record-telemetry", todayIso: day1, ...batch });
					return true;
				},
			});

			try {
				for (let k = 0; k < 63; k += 1) {
					currentPath = `/chat/lesson-${k}`;
					nav.dispatch("navigatesuccess");
				}
				assert.equal(await tracker.flushTelemetryNow(), true);
				// Allow recursive drain of remaining 13 lesson opens to settle
				await new Promise((r) => setTimeout(r, 40));
				assert.deepEqual(seenBatchSizes, [50, 13], "must chunk 63 lesson opens into [50, 13]");
				assert.equal(tracker.getPendingTelemetryCount(), 0);
				const diskAfterChunk = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8")) as ExamPlannerState;
				assert.equal(diskAfterChunk.momentum?.lessonOpenCount, 63);
				assert.equal(diskAfterChunk.momentum?.appOpenCount, 1);
			} finally {
				tracker.dispose();
			}

			// 2. BLOCKER #2: batchId committed on Day 1 and retried right after 04:00 rollover on Day 2
			// -> Day 1->Day 2 rollover commits cleanly AND Day 2 counters/away remain 0!
			const day1AwayStart = localMs(2026, 6, 15, 22, 0);
			await update({
				action: "record-telemetry",
				todayIso: day1,
				bootId: "boot-rollover-1",
				batchId: "batch-cross-rollover-1",
				appOpenDelta: 1,
				lessonOpenDelta: 3,
				microGlances: [{ startMs: day1AwayStart, endMs: day1AwayStart + 5_000 }],
				awayIntervals: [{ startMs: day1AwayStart + 60_000, endMs: day1AwayStart + 120_000 }],
			});

			// Retry exact same batchId on Day 2 (e.g. client retried across 04:00 boundary)
			await update({
				action: "record-telemetry",
				todayIso: day2,
				bootId: "boot-rollover-1",
				batchId: "batch-cross-rollover-1",
				appOpenDelta: 1,
				lessonOpenDelta: 3,
				microGlances: [{ startMs: localMs(2026, 6, 16, 4, 1), endMs: localMs(2026, 6, 16, 4, 1) + 5_000 }],
				awayIntervals: [{ startMs: localMs(2026, 6, 16, 4, 2), endMs: localMs(2026, 6, 16, 4, 3) }],
			});

			const diskDay2 = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8")) as ExamPlannerState;
			assert.equal(diskDay2.momentum?.studyDay, day2, "rollover to Day 2 must commit");
			assert.equal(diskDay2.momentum?.dailyHistory?.[0]?.day, day1, "Day 1 must be finalized into dailyHistory");
			assert.equal(diskDay2.momentum?.dailyHistory?.[0]?.lessonOpenCount, 66);
			assert.equal(diskDay2.momentum?.appOpenCount ?? 0, 0, "duplicate batchId must NOT apply appOpenDelta to Day 2");
			assert.equal(diskDay2.momentum?.lessonOpenCount ?? 0, 0, "duplicate batchId must NOT apply lessonOpenDelta to Day 2");
			assert.equal(diskDay2.momentum?.microGlanceCount ?? 0, 0, "duplicate batchId must NOT apply microGlances to Day 2");
			assert.equal(diskDay2.momentum?.awayIntervals?.length ?? 0, 0, "duplicate batchId must NOT apply awayIntervals to Day 2");

			// 3. NON-BLOCKER #3: Clock-backwards preference edit preserves newer-day awayIntervals in focus-report.json
			const futureDay = "2099-06-20";
			const olderDay = "2099-06-19";
			const futureAwayStart = localMs(2099, 6, 20, 10, 0);
			await update({
				action: "record-away",
				todayIso: futureDay,
				awayIntervals: [{ startMs: futureAwayStart, endMs: futureAwayStart + 45_000 }],
			});
			// Preference action with older explicit todayIso when real Date.now() < 2099-06-20 04:00
			await update({
				action: "set-sound",
				soundEnabled: true,
				todayIso: olderDay,
			});
			const reportAfterBackwardsPref = JSON.parse(
				fs.readFileSync(path.join(dataDir, FOCUS_REPORT_FILENAME), "utf8"),
			) as FocusReport;
			assert.equal(reportAfterBackwardsPref.studyDay, futureDay);
			assert.equal(reportAfterBackwardsPref.today.awayCount, 1, "clock-backwards preference edit must NOT clip newer-day awayIntervals to 0");
			assert.equal(reportAfterBackwardsPref.today.awayIntervals.length, 1);
		} finally {
			disposeBackend();
			abort.abort();
		}
	});
});

describe("lh-it1 S3..S6: Sidebar Widget, In-Place Updates, 1-Click 36x36 Stealth, Re-Mount Continuity & Stock Fallback", () => {
	it("S3: registers sidebar widget (0 top-bar actions, 0 refreshActions), renders sibling buttons (0 nested interactives), updates ring/bar/text/friction/cards in-place, and ticks/freezes 1s clock", async () => {
		await withStubDocument(async () => {
			const dataDir = makeTempDir("ep-lhit1-s3-");
			const nowMs = Date.now();
			const chatId = "chat-lhit1-s3";
			const sessionBaseMs = nowMs - 12 * 60_000;
			const chatRecord: ChatRecord = {
				id: chatId,
				title: "Mikroökonómia",
				createdAt: new Date(sessionBaseMs).toISOString(),
				updatedAt: new Date(nowMs).toISOString(),
				kind: "teach",
				messages: makeTeachingMessages(sessionBaseMs, [
					{ kind: "probe_skip", offsetMin: 0 },
					{ kind: "user", offsetMin: 1 },
					{ kind: "check_quiz", offsetMin: 4, correct: true },
					{ kind: "user", offsetMin: 8 },
					{ kind: "check_quiz", offsetMin: 11, correct: true },
				]),
			} as unknown as ChatRecord;

			const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
			const notifListeners: Array<(ev: PluginNotification) => void> = [];
			const appEventListeners: Array<(ev: { type: string; chatId?: string }) => void> = [];
			const backendAbort = new AbortController();
			const frontendAbort = new AbortController();

			const backendCtx = {
				manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.4.0", minAppVersion: "0.7.0" },
				directory: dataDir,
				dataDirectory: dataDir,
				signal: backendAbort.signal,
				cleanup: () => undefined,
				learning: {
					directory: dataDir,
					listSessions: (): ChatListItem[] => [
						{
							id: chatId,
							title: chatRecord.title,
							kind: "teach",
							createdAt: chatRecord.createdAt,
							updatedAt: chatRecord.updatedAt,
							messageCount: chatRecord.messages.length,
							phase: "teach",
							busy: false,
							compacting: false,
							pendingQuestion: false,
							pendingProblem: false,
						} as unknown as ChatListItem,
					],
					getSession: (id: string) => (id === chatId ? chatRecord : null),
					graph: () => ({ nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [] }),
				},
				inference: {
					catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
					stream: async function* () {
						throw new Error("unused");
					},
					complete: async () => {
						throw new Error("unused");
					},
				},
				registerInstructions: () => () => undefined,
				registerTools: () => () => undefined,
				handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
					rpcHandlers.set(name, fn);
					return () => rpcHandlers.delete(name);
				},
				events: {
					on: () => () => undefined,
					emit: (topic: string, data?: unknown) => {
						for (const l of [...notifListeners]) l({ pluginId: "exam-planner", topic, data });
					},
				},
			} as unknown as PluginBackendContext;

			const disposeBackend = activateBackend(backendCtx);

			let registeredActions = 0;
			let placedActions = 0;
			let refreshCalls = 0;
			let openDialogCount = 0;
			let registeredWidget: PluginView | null = null;
			let unregisteredWidgetCount = 0;

			const win = new StubEventTarget();
			const doc = new StubEventTarget() as StubEventTarget & { visibilityState: string; hasFocus: () => boolean };
			doc.visibilityState = "visible";
			doc.hasFocus = () => true;

			let clock = nowMs;

			const frontendCtx = {
				manifest: backendCtx.manifest,
				signal: frontendAbort.signal,
				cleanup: () => undefined,
				registerView: () => () => undefined,
				registerAction: () => {
					registeredActions += 1;
					return () => undefined;
				},
				placeAction: () => {
					placedActions += 1;
					return () => undefined;
				},
				refreshActions: () => {
					refreshCalls += 1;
				},
				registerSidebarWidget: (widget: PluginView) => {
					registeredWidget = widget;
					return () => {
						unregisteredWidgetCount += 1;
					};
				},
				registerSettings: () => () => undefined,
				registerToolRenderer: () => () => undefined,
				call: async <T = unknown>(op: string, input?: unknown): Promise<T> =>
					(await rpcHandlers.get(op)!(input)) as T,
				onNotification: (l: (ev: PluginNotification) => void) => {
					notifListeners.push(l);
					return () => undefined;
				},
				onAppEvent: (l: (ev: { type: string; chatId?: string }) => void) => {
					appEventListeners.push(l);
					return () => undefined;
				},
				onResync: () => () => undefined,
				app: {
					pathname: () => `/chat/${chatId}`,
					openSession: () => undefined,
					openHome: () => undefined,
					openView: () => undefined,
					openSettings: () => undefined,
				},
				ui: {
					mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
					mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: (_props: PluginDialogProps) => {
						openDialogCount += 1;
						return { update: () => undefined, dispose: () => undefined };
					},
				},
			} as unknown as PluginFrontendContext;

			const ctrl = registerMomentumTopBar(frontendCtx, {
				liveTickMs: 0,
				clockTickMs: 25,
				awayDebounceMs: 0,
				awaySafetyFlushMs: 0,
				routePollMs: 0,
				bootTelemetryDelayMs: 0,
				now: () => clock,
				windowTarget: win,
				documentTarget: doc,
			});

			const mountAbort = new AbortController();
			const container = new StubElement("div");

			try {
				assert.equal(registeredActions, 0, "sidebar mode must skip top-bar registerAction");
				assert.equal(placedActions, 0, "sidebar mode must skip top-bar placeAction");
				assert.ok(registeredWidget !== null, "sidebar widget must be registered");
				assert.equal((registeredWidget as PluginView).id, "exam-planner-momentum-sidebar");
				assert.equal((registeredWidget as PluginView).name, "Tanulási tempó");

				// Wait for initial hydrate
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(refreshCalls, 0, "sidebar mode must never call refreshActions");

				(registeredWidget as PluginView).mount(container as unknown as HTMLElement, mountAbort.signal);

				const card = container.findOne((el) => el.className.includes("ep-mom-sb-card"));
				const triggerBtn = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar") === "true");
				const hideBtn = container.findOne((el) => el.getAttribute("data-ep-momentum-hide") === "true");
				const hero = container.findOne((el) => el.className.includes("ep-mom-sb-hero"));
				const focusBox = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-focus-box") === "true");
				assert.ok(card && triggerBtn && hideBtn && hero && focusBox, "expanded Co-Hero sidebar card + sibling trigger & hide buttons must mount");
				assert.equal(card.tagName, "ARTICLE");
				assert.equal(triggerBtn.tagName, "BUTTON");
				assert.equal(triggerBtn.getAttribute("aria-haspopup"), "dialog");
				assert.equal(hideBtn.tagName, "BUTTON");
				assert.equal(triggerBtn.parentNode, card, "trigger button must be direct child of card");
				assert.equal(hideBtn.parentNode, card, "hide button must be sibling child of card (not nested inside trigger)");
				assert.equal(
					triggerBtn.findAll((el) => el !== triggerBtn && (el.tagName === "BUTTON" || el.tagName === "A" || el.tagName === "INPUT")).length,
					0,
					"0 nested interactive controls inside trigger button",
				);
				assert.equal(hero.findAll((el) => el.tagName === "SVG").length, 0, "pure CSS pace ring hero uses 0 SVG elements");
				assert.equal(focusBox.findAll((el) => el.tagName === "SVG").length, 0, "Co-Hero focus box uses 0 SVG elements");
				assert.equal(hideBtn.findAll((el) => el.tagName === "SVG").length, 1, "hide corner button uses 1 SVG icon");

				const ring = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-ring") === "true")!;
				const frictionDot = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-friction") === "true")!;
				const multEl = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-mult") === "true")!;
				const tierBadge = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-tier") !== null)!;
				const pctEl = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-pct") === "true")!;
				const scheduleEl = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-schedule") === "true")!;
				const interruptsEl = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-interrupts") === "true")!;
				const barTrack = container.findOne((el) => el.getAttribute("role") === "progressbar")!;
				const barFill = container.findOne((el) => el.className.includes("ep-mom-bar-fill"))!;
				const clockEl = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-clock") === "true")!;
				const cardsEl = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-cards") === "true")!;

				assert.equal(frictionDot.style.display, "none");
				assert.equal(cardsEl.style.display, "none");
				assert.ok(ring.style.getPropertyValue("--ep-ring-deg").endsWith("deg"));

				// Clicking trigger opens popover (let its hydrate settle before synthetic snapshot assertions)
				triggerBtn.click();
				assert.equal(openDialogCount, 1);
				await new Promise((r) => setTimeout(r, 30));

				// In-place update: emit snapshot with overcharge (112%), friction dot, external cards -> exact same DOM nodes!
				const baseSnap = ctrl.getLatestSnapshot();
				const updatedSnap: MomentumSnapshot = {
					...baseSnap,
					computedAtMs: clock,
					isWarmup: false,
					paused: false,
					todayProgressPct: 112,
					todayRingPct: 100,
					isOvercharged: true,
					paceMultiplier: 1.45,
					pacePct: 145,
					tier: classifyMomentumTier(145),
					helperFriction: { active: true, minutes: 6, message: "Rövid ismétlés javasolt" },
					externalCardsToday: { reviewedCount: 4, dueCount: 2, relearningCount: 1, againCount: 0 },
					focus: { currentFocusBlockMinutes: 10, longestFocusBlockMinutes: 15, interruptionCount: 2, awayMinutes: 1 },
				};
				for (const l of notifListeners) l({ pluginId: "exam-planner", topic: "momentum-updated", data: updatedSnap });

				assert.equal(container.findOne((el) => el.className.includes("ep-mom-sb-card")), card, "card updated in-place without DOM rebuild");
				assert.equal(container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-ring") === "true"), ring);
				assert.equal(container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-clock") === "true"), clockEl);
				assert.equal(ring.style.getPropertyValue("--ep-ring-deg"), "360deg");
				assert.equal(ring.style.getPropertyValue("--ep-ring-color"), "#ca8a04");
				assert.equal(multEl.textContent, "1,45×");
				assert.equal(tierBadge.textContent, "GODLIKE tempó ↑");
				assert.equal(pctEl.textContent, "112% · Bónusz");
				assert.equal(scheduleEl.textContent, "Túlteljesítve");
				assert.equal(interruptsEl.textContent, "2");
				assert.equal(interruptsEl.getAttribute("data-tone"), "neutral");
				assert.equal(barTrack.getAttribute("aria-valuenow"), "100");
				assert.equal(barFill.style.width, "100%");
				assert.equal(barFill.className.includes("ep-mom-bar-godlike"), false, "sidebar bar must NOT carry infinite shimmer class");
				assert.equal(frictionDot.style.display, "");
				assert.equal(cardsEl.style.display, "");
				assert.equal(cardsEl.textContent, "Kártyák ma: 4 átismételve · 2 esedékes · 1 újratanulás");
				assert.equal(clockEl.textContent, "10:00");
				assert.equal(card.getAttribute("data-focus-tier"), "2");
				assert.equal(card.getAttribute("data-running"), "true");

				// Live 1s clock ticks in-place
				clock += 3_000;
				await new Promise((r) => setTimeout(r, 45));
				assert.equal(clockEl.textContent, "10:03");

				// AI turn-started -> turn-settled keeps sidebar Focus Block clock running smoothly (0 freeze, 0 rollback)
				for (const l of appEventListeners) l({ type: "turn-started", chatId });
				assert.equal(card.getAttribute("data-running"), "true", "turn-started must NOT freeze sidebar Focus Block running state");
				clock += 2_000;
				await new Promise((r) => setTimeout(r, 45));
				assert.equal(clockEl.textContent, "10:05");
				for (const l of appEventListeners) l({ type: "turn-settled", chatId });
				assert.equal(card.getAttribute("data-running"), "true", "turn-settled must keep sidebar running state active");
				assert.equal(clockEl.textContent, "10:05");

				// Instant freeze on window blur -> unfreeze on focus (telemetry.onActiveChange)
				win.dispatch("blur");
				assert.equal(card.getAttribute("data-running"), "false", "blur must freeze sidebar running state immediately");
				win.dispatch("focus");
				assert.equal(card.getAttribute("data-running"), "true", "focus must unfreeze sidebar running state immediately");

				// Paused state + clearing friction & external cards in-place
				const pausedSnap: MomentumSnapshot = {
					...updatedSnap,
					paused: true,
					helperFriction: { active: false, minutes: 0, message: null },
					externalCardsToday: undefined,
				};
				for (const l of notifListeners) l({ pluginId: "exam-planner", topic: "momentum-updated", data: pausedSnap });
				assert.equal(multEl.textContent, MOMENTUM_PAUSED_LABEL);
				assert.equal(tierBadge.textContent, MOMENTUM_PAUSED_LABEL);
				assert.equal(frictionDot.style.display, "none");
				assert.equal(cardsEl.style.display, "none");
				assert.equal(card.getAttribute("data-running"), "false");
				assert.equal(card.getAttribute("data-paused"), "true");
				assert.equal(refreshCalls, 0, "sidebar mode must NEVER call ctx.refreshActions");
			} finally {
				mountAbort.abort();
				ctrl.dispose();
				frontendAbort.abort();
				disposeBackend();
				backendAbort.abort();
				assert.equal(unregisteredWidgetCount, 1);
			}
		});
	});

	it("S4: 1-click sibling Hide -> 36x36 stealth square (0 text, clock stopped, telemetry active, busy synced) -> 1-click restore, unmount/re-mount continuity & stale abort guard", async () => {
		await withStubDocument(async () => {
			const dataDir = makeTempDir("ep-lhit1-s4-");
			const nowMs = Date.now();
			const chatId = "chat-lhit1-s4";
			const sessionBaseMs = nowMs - 10 * 60_000;
			const chatRecord: ChatRecord = {
				id: chatId,
				title: "Makroökonómia",
				createdAt: new Date(sessionBaseMs).toISOString(),
				updatedAt: new Date(nowMs).toISOString(),
				kind: "teach",
				messages: makeTeachingMessages(sessionBaseMs, [
					{ kind: "probe_skip", offsetMin: 0 },
					{ kind: "user", offsetMin: 1 },
					{ kind: "check_quiz", offsetMin: 5, correct: true },
					{ kind: "user", offsetMin: 10 },
				]),
			} as unknown as ChatRecord;

			const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
			const notifListeners: Array<(ev: PluginNotification) => void> = [];
			const backendAbort = new AbortController();
			const frontendAbort = new AbortController();

			const backendCtx = {
				manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.4.0", minAppVersion: "0.7.0" },
				directory: dataDir,
				dataDirectory: dataDir,
				signal: backendAbort.signal,
				cleanup: () => undefined,
				learning: {
					directory: dataDir,
					listSessions: (): ChatListItem[] => [
						{
							id: chatId,
							title: chatRecord.title,
							kind: "teach",
							createdAt: chatRecord.createdAt,
							updatedAt: chatRecord.updatedAt,
							messageCount: chatRecord.messages.length,
							phase: "teach",
							busy: false,
							compacting: false,
							pendingQuestion: false,
							pendingProblem: false,
						} as unknown as ChatListItem,
					],
					getSession: (id: string) => (id === chatId ? chatRecord : null),
					graph: () => ({ nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [] }),
				},
				inference: {
					catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
					stream: async function* () {
						throw new Error("unused");
					},
					complete: async () => {
						throw new Error("unused");
					},
				},
				registerInstructions: () => () => undefined,
				registerTools: () => () => undefined,
				handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
					rpcHandlers.set(name, fn);
					return () => rpcHandlers.delete(name);
				},
				events: {
					on: () => () => undefined,
					emit: (topic: string, data?: unknown) => {
						for (const l of [...notifListeners]) l({ pluginId: "exam-planner", topic, data });
					},
				},
			} as unknown as PluginBackendContext;

			const disposeBackend = activateBackend(backendCtx);

			let openDialogCount = 0;
			let registeredWidget: PluginView | null = null;
			const getWidget = (): PluginView => {
				assert.ok(registeredWidget !== null, "sidebar widget must be registered");
				return registeredWidget;
			};
			let gateResolve: (() => void) | null = null;
			let gateNextUpdate = false;

			const win = new StubEventTarget();
			const doc = new StubEventTarget() as StubEventTarget & { visibilityState: string; hasFocus: () => boolean };
			doc.visibilityState = "visible";
			doc.hasFocus = () => true;
			let clock = nowMs - 45_000;

			const frontendCtx = {
				manifest: backendCtx.manifest,
				signal: frontendAbort.signal,
				cleanup: () => undefined,
				registerView: () => () => undefined,
				registerAction: () => () => undefined,
				placeAction: () => () => undefined,
				refreshActions: () => undefined,
				registerSidebarWidget: (widget: PluginView) => {
					registeredWidget = widget;
					return () => undefined;
				},
				registerSettings: () => () => undefined,
				registerToolRenderer: () => () => undefined,
				call: async <T = unknown>(op: string, input?: unknown): Promise<T> => {
					if (op === "update-momentum-state" && gateNextUpdate) {
						gateNextUpdate = false;
						await new Promise<void>((resolve) => {
							gateResolve = resolve;
						});
					}
					return (await rpcHandlers.get(op)!(input)) as T;
				},
				onNotification: (l: (ev: PluginNotification) => void) => {
					notifListeners.push(l);
					return () => undefined;
				},
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: {
					pathname: () => `/chat/${chatId}`,
					openSession: () => undefined,
					openHome: () => undefined,
					openView: () => undefined,
					openSettings: () => undefined,
				},
				ui: {
					mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
					mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: () => {
						openDialogCount += 1;
						return { update: () => undefined, dispose: () => undefined };
					},
				},
			} as unknown as PluginFrontendContext;

			const ctrl = registerMomentumTopBar(frontendCtx, {
				liveTickMs: 0,
				clockTickMs: 20,
				awayDebounceMs: 20,
				awaySafetyFlushMs: 0,
				routePollMs: 0,
				bootTelemetryDelayMs: 0,
				now: () => clock,
				windowTarget: win,
				documentTarget: doc,
			});

			const mount1Abort = new AbortController();
			const mount2Abort = new AbortController();
			const mount3Abort = new AbortController();

			try {
				await new Promise((r) => setTimeout(r, 30));
				const container1 = new StubElement("div");
				getWidget().mount(container1 as unknown as HTMLElement, mount1Abort.signal);

				const triggerBtn = container1.findOne((el) => el.getAttribute("data-ep-momentum-sidebar") === "true")!;
				const hideBtn = container1.findOne((el) => el.getAttribute("data-ep-momentum-hide") === "true")!;

				// Gate RPC to verify actionBusy disabled sync on sidebar controls
				gateNextUpdate = true;
				hideBtn.click();
				assert.equal(openDialogCount, 0, "sibling Hide button must NEVER open popover");
				assert.equal(hideBtn.disabled, true, "Hide button disabled while actionBusy");
				assert.equal(triggerBtn.disabled, true, "Trigger button disabled while actionBusy");

				gateResolve!();
				await new Promise((r) => setTimeout(r, 30));

				const stealthBtn1 = container1.findOne((el) => el.getAttribute("data-ep-momentum-stealth") === "true");
				assert.ok(stealthBtn1, "container must switch to 36x36 stealth button");
				assert.equal(stealthBtn1.tagName, "BUTTON");
				assert.equal(stealthBtn1.title, "Tanulási tempó megjelenítése");
				assert.equal(stealthBtn1.textContent, "", "stealth button must have 0 digits and 0 text");
				assert.equal(stealthBtn1.disabled, false, "stealth button re-enabled after actionBusy");
				assert.equal(container1.findOne((el) => el.getAttribute("data-ep-momentum-sidebar") === "true"), null);
				assert.equal(openDialogCount, 0, "popover still never opened");

				const persistedHidden = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8")) as ExamPlannerState;
				assert.equal(persistedHidden.momentum?.pillHidden, true);

				// Telemetry MUST stay active while hidden (record >=10s away)
				win.dispatch("blur");
				clock += 20_000;
				win.dispatch("focus");
				await new Promise((r) => setTimeout(r, 60));
				assert.equal(ctrl.getLatestSnapshot().focus.interruptionCount, 1, "background telemetry keeps tracking while stealth");

				// Unmount #1 -> Re-mount #2 preserves telemetry & immediately renders latest stealth state!
				mount1Abort.abort();
				const container2 = new StubElement("div");
				getWidget().mount(container2 as unknown as HTMLElement, mount2Abort.signal);
				const stealthBtn2 = container2.findOne((el) => el.getAttribute("data-ep-momentum-stealth") === "true");
				assert.ok(stealthBtn2, "re-mount while hidden must render stealth immediately");
				assert.equal(stealthBtn2.textContent, "");

				// 1-click stealth restore (with busy sync)
				gateNextUpdate = true;
				stealthBtn2.click();
				assert.equal(stealthBtn2.disabled, true, "stealth button disabled while restoring");
				gateResolve!();
				await new Promise((r) => setTimeout(r, 30));

				const restoredCard2 = container2.findOne((el) => el.className.includes("ep-mom-sb-card"));
				const interrupts2 = container2.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-interrupts") === "true");
				assert.ok(restoredCard2, "1-click stealth click must restore expanded card");
				assert.equal(interrupts2?.textContent, "1", "away recorded during stealth appears on restore");
				assert.equal(interrupts2?.getAttribute("data-tone"), "neutral");

				// Stale abort race: Mount #3 BEFORE aborting Mount #2 -> aborting Mount #2 must NEVER clobber Mount #3!
				const container3 = new StubElement("div");
				getWidget().mount(container3 as unknown as HTMLElement, mount3Abort.signal);
				mount2Abort.abort();

				const clock3 = container3.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-clock") === "true")!;
				const mult3 = container3.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-mult") === "true")!;
				const snapForMount3: MomentumSnapshot = {
					...ctrl.getLatestSnapshot(),
					computedAtMs: clock,
					isWarmup: false,
					paused: false,
					paceMultiplier: 1.25,
					pacePct: 125,
					tier: classifyMomentumTier(125),
					focus: { currentFocusBlockMinutes: 5, longestFocusBlockMinutes: 10, interruptionCount: 1, awayMinutes: 0.3 },
				};
				for (const l of notifListeners) l({ pluginId: "exam-planner", topic: "momentum-updated", data: snapForMount3 });
				assert.equal(mult3.textContent, "1,25×", "mount #3 must keep receiving updates after stale mount #2 abort");
				assert.equal(clock3.textContent, "05:00");
				clock += 2_000;
				await new Promise((r) => setTimeout(r, 45));
				assert.equal(clock3.textContent, "05:02", "mount #3 1s clock must keep ticking after stale mount #2 abort");
			} finally {
				mount1Abort.abort();
				mount2Abort.abort();
				mount3Abort.abort();
				ctrl.dispose();
				frontendAbort.abort();
				disposeBackend();
				backendAbort.abort();
			}
		});
	});

	it("S5: stock-host fallback (no registerSidebarWidget) keeps legacy top-bar action, placement & refreshActions untouched", async () => {
		await withStubDocument(async () => {
			const dataDir = makeTempDir("ep-lhit1-s5-");
			const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
			const backendAbort = new AbortController();
			const frontendAbort = new AbortController();

			const backendCtx = {
				manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.4.0", minAppVersion: "0.7.0" },
				directory: dataDir,
				dataDirectory: dataDir,
				signal: backendAbort.signal,
				cleanup: () => undefined,
				learning: {
					directory: dataDir,
					listSessions: () => [],
					getSession: () => null,
					graph: () => ({ nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [] }),
				},
				inference: {
					catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
					stream: async function* () {
						throw new Error("unused");
					},
					complete: async () => {
						throw new Error("unused");
					},
				},
				registerInstructions: () => () => undefined,
				registerTools: () => () => undefined,
				handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
					rpcHandlers.set(name, fn);
					return () => rpcHandlers.delete(name);
				},
				events: { on: () => () => undefined, emit: () => undefined },
			} as unknown as PluginBackendContext;

			const disposeBackend = activateBackend(backendCtx);

			let registeredAction: PluginAction | null = null;
			let registeredPlacement: PluginActionPlacement | null = null;
			let refreshCalls = 0;
			let openDialogCount = 0;

			const frontendCtx = {
				manifest: backendCtx.manifest,
				signal: frontendAbort.signal,
				cleanup: () => undefined,
				registerView: () => () => undefined,
				registerAction: (action: PluginAction) => {
					registeredAction = action;
					return () => undefined;
				},
				placeAction: (placement: PluginActionPlacement) => {
					registeredPlacement = placement;
					return () => undefined;
				},
				refreshActions: () => {
					refreshCalls += 1;
				},
				registerSettings: () => () => undefined,
				registerToolRenderer: () => () => undefined,
				call: async <T = unknown>(op: string, input?: unknown): Promise<T> =>
					(await rpcHandlers.get(op)!(input)) as T,
				onNotification: () => () => undefined,
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: {
					pathname: () => "/chat/stock-1",
					openSession: () => undefined,
					openHome: () => undefined,
					openView: () => undefined,
					openSettings: () => undefined,
				},
				ui: {
					mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
					mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: () => {
						openDialogCount += 1;
						return { update: () => undefined, dispose: () => undefined };
					},
				},
			} as unknown as PluginFrontendContext;

			const ctrl = registerMomentumTopBar(frontendCtx, {
				liveTickMs: 0,
				clockTickMs: 0,
				awayDebounceMs: 0,
				awaySafetyFlushMs: 0,
				routePollMs: 0,
				bootTelemetryDelayMs: 0,
			});

			try {
				await new Promise((r) => setTimeout(r, 30));
				assert.ok(registeredAction !== null, "stock host must register legacy top-bar action");
				assert.equal((registeredAction as PluginAction).id, "exam-planner-momentum");
				assert.ok(registeredPlacement !== null, "stock host must place legacy top-bar action");
				const placement = registeredPlacement as PluginActionPlacement;
				assert.equal(placement.location, "top-bar");
				if (placement.location === "top-bar") {
					assert.deepEqual(placement.sessions, ["teaching", "practice"]);
				}
				assert.ok(refreshCalls >= 1, "stock host must refreshActions on hydrate");
				assert.ok(String((registeredAction as PluginAction).icon).includes("<svg"));

				(registeredAction as PluginAction).run({ surface: "session", sessionId: "stock-1" } as unknown as PluginActionContext);
				assert.equal(openDialogCount, 1, "clicking stock top-bar pill opens popover");
			} finally {
				ctrl.dispose();
				frontendAbort.abort();
				disposeBackend();
				backendAbort.abort();
			}
		});
	});
});

describe("lh-v82: Fair Decaying Prior Momentum, Practice Escrow & Decoupled Card Review", () => {
	it("finite-horizon decaying prior: 2026-12-06 live scenario (11m, 1 solvedWithHints, winnable crunch baseline=1.8) gives ~0.80x amber, 30s live tick has 0 jump, raw activeVelocity/vsPersonalPct preserved, 35m+ slacking gives <0.10x red", () => {
		const todayKey = "2026-12-06";
		const base = localMs(2026, 12, 6, 10, 0);
		// Exam requiring winnable crunch cap baselineVelocity = 1.8 TEU/h (10 TEU/day / 5.0h -> capped at 1.8)
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			minutesPerTEU: 45, // historicalVelocity = 1.333 TEU/h
			exams: [{ daysUntilExam: 2, bufferDays: 0, totalWorkTEU: 30, remainingWorkTEU: 20 }],
		});

		const session11m: MomentumSessionInput = {
			chatId: "prac-live-11m",
			kind: "practice",
			messages: [
				{ id: "m1", role: "user", content: "Kezdjük", timestamp: base },
				{ id: "m2", role: "assistant", content: "Feladat 1", timestamp: base + 5 * 60_000 },
				{ id: "m3", role: "custom", customType: "practice-thinking", content: "Próbálom", timestamp: base + 9 * 60_000 },
				{
					id: "m4a",
					role: "assistant",
					timestamp: base + 11 * 60_000 - 1000,
					content: [{ type: "toolCall", id: "c-live-1", name: "conclude", arguments: { outcome: "solvedWithHints" } }],
				},
				{
					id: "m4r",
					role: "toolResult",
					toolCallId: "c-live-1",
					toolName: "conclude",
					isError: false,
					timestamp: base + 11 * 60_000,
				},
			],
		};

		const snap = computeMomentumSnapshot({
			nowMs: base + 11 * 60_000,
			todayKey,
			dayStartHour: 4,
			activeChatId: "prac-live-11m",
			sessions: [session11m],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		assert.equal(snap.isWarmup, false);
		assert.equal(snap.activeMinutes, 11);
		assert.equal(snap.baselineVelocity, 1.8);
		assert.equal(snap.todayTargetMinutes, 300);
		assert.equal(snap.todayProgressTEU, 0.22);
		// Raw activeVelocity = 0.22 / (11/60) = 1.20 TEU/h (NOT vPaced!)
		assert.equal(snap.activeVelocity, 1.2);
		// vsPersonalPct computed from raw activeVelocity (1.20 / 1.3333 - 1 = -10%), NOT vPaced!
		assert.ok(snap.vsPersonalPct !== null && snap.vsPersonalPct <= 0, `expected raw negative vsPersonalPct, got ${String(snap.vsPersonalPct)}`);
		// Decaying prior paceMultiplier ~0.80x -> amber ("behind"), NOT 0.13x red!
		assert.ok(snap.paceMultiplier >= 0.75 && snap.paceMultiplier <= 0.84, `expected ~0.80x amber, got ${snap.paceMultiplier}x`);
		assert.equal(snap.tier.id, "behind");

		// 30s live tick must match computePacedVelocity smoothly without jumping
		const live30s = projectLiveMomentum(snap, snap.computedAtMs + 30_000, { isActive: true, isAiThinking: false });
		assert.ok(
			Math.abs(live30s.paceMultiplier - snap.paceMultiplier) <= 0.03,
			`30s live tick jumped from ${snap.paceMultiplier}x to ${live30s.paceMultiplier}x`,
		);

		// Genuine slacking at 35m+ with 0.08 TEU -> prior completely faded (0m), pace < 0.10x red!
		assert.equal(MOMENTUM_PRIOR_MINUTES, 20);
		assert.equal(MOMENTUM_PRIOR_FADE_MINUTES, 35);
		assert.equal(MOMENTUM_PRACTICE_SOLVED_TEU, 0.30);
		assert.equal(MOMENTUM_PRACTICE_HINTS_TEU, 0.22);
		assert.equal(MOMENTUM_PRACTICE_OTHER_TEU, 0.06);
		assert.equal(MOMENTUM_PRACTICE_THINKING_TURN_TEU, 0.03);
		assert.equal(MOMENTUM_PRACTICE_UNCONCLUDED_CAP_TEU, 0.12);
		assert.equal(MOMENTUM_CARD_REVIEW_TEU, 0.01);
		assert.equal(MOMENTUM_CARD_DAILY_CAP_TEU, 0.45);
		const vSlack = computePacedVelocity(0.08, 35, 1.8);
		const slackMult = Number((vSlack / 1.8).toFixed(2));
		assert.ok(slackMult < 0.10, `expected genuine 35m slacking < 0.10x red, got ${slackMult}x`);
		assert.equal(classifyMomentumTier(Math.round(slackMult * 100)).id, "very_behind");
	});

	it("Practice escrow: unconcluded turns credit up to 0.12 TEU (max 1/exchange), exit warmup, subsume cleanly on solved (0.30) and roll back on surrendered (0.06)", () => {
		const todayKey = "2026-12-06";
		const base = localMs(2026, 12, 6, 11, 0);
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 10, bufferDays: 1, totalWorkTEU: 15, remainingWorkTEU: 8 }],
		});

		// 1) Consecutive spam without assistant response counts max 1 (+0.03), exits warmup
		const spamSession: MomentumSessionInput = {
			chatId: "prac-escrow",
			kind: "practice",
			messages: [
				{ id: "a0", role: "assistant", content: "Feladat 1", timestamp: base },
				{ id: "u1", role: "custom", customType: "practice-thinking", content: "1", timestamp: base + 60_000 },
				{ id: "u2", role: "user", content: "2", timestamp: base + 120_000 },
				{ id: "u3", role: "custom", customType: "plugin-problem-submission", content: "3", timestamp: base + 180_000 },
			],
		};
		const spamSnap = computeMomentumSnapshot({
			nowMs: base + 180_000,
			todayKey,
			sessions: [spamSession],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		assert.equal(spamSnap.isWarmup, false, "unconcluded Practice turn must exit warmup");
		assert.equal(spamSnap.todayProgressTEU, 0.03, "multiple turns in one exchange count max 1 (0.03 TEU)");

		// 2) 5 exchanges with unconcluded turns hit cap 0.12 TEU
		const fiveExchangeMsgs: unknown[] = [];
		for (let i = 0; i < 5; i += 1) {
			fiveExchangeMsgs.push({ id: `a-${i}`, role: "assistant", content: `Prompt ${i}`, timestamp: base + i * 2 * 60_000 });
			fiveExchangeMsgs.push({
				id: `t-${i}`,
				role: i % 2 === 0 ? "custom" : "user",
				...(i % 2 === 0 ? { customType: "practice-thinking" } : {}),
				content: `Attempt ${i}`,
				timestamp: base + (i * 2 + 1) * 60_000,
			});
		}
		const cappedSnap = computeMomentumSnapshot({
			nowMs: base + 10 * 60_000,
			todayKey,
			sessions: [{ chatId: "prac-escrow", kind: "practice", messages: fiveExchangeMsgs }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		assert.equal(cappedSnap.todayProgressTEU, 0.12, "unconcluded turns capped at 0.12 TEU");

		// 3) Conclude "solved" subsumes escrow cleanly -> exact 0.30 TEU (0 double-counting!)
		const solvedMsgs = [
			...fiveExchangeMsgs,
			{
				id: "ca",
				role: "assistant",
				timestamp: base + 11 * 60_000 - 1000,
				content: [{ type: "toolCall", id: "c-sol", name: "conclude", arguments: { outcome: "solved" } }],
			},
			{
				id: "cr",
				role: "toolResult",
				toolCallId: "c-sol",
				toolName: "conclude",
				isError: false,
				timestamp: base + 11 * 60_000,
			},
		];
		const solvedSnap = computeMomentumSnapshot({
			nowMs: base + 11 * 60_000,
			todayKey,
			sessions: [{ chatId: "prac-escrow", kind: "practice", messages: solvedMsgs }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		assert.equal(solvedSnap.todayProgressTEU, 0.30, "solved must subsume escrow cleanly to exact 0.30 TEU");

		// 4) Conclude "surrendered" rolls back 0.12 -> 0.06 TEU honestly!
		const surrenderedMsgs = [
			...fiveExchangeMsgs,
			{
				id: "sa",
				role: "assistant",
				timestamp: base + 11 * 60_000 - 1000,
				content: [{ type: "toolCall", id: "c-sur", name: "conclude", arguments: { outcome: "surrendered" } }],
			},
			{
				id: "sr",
				role: "toolResult",
				toolCallId: "c-sur",
				toolName: "conclude",
				isError: false,
				timestamp: base + 11 * 60_000,
			},
		];
		const surrenderedSnap = computeMomentumSnapshot({
			nowMs: base + 11 * 60_000,
			todayKey,
			sessions: [{ chatId: "prac-escrow", kind: "practice", messages: surrenderedMsgs }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		assert.equal(surrenderedSnap.todayProgressTEU, 0.06, "surrendered must roll back 0.12 escrow to 0.06 TEU");
	});

	it("Flashcards / Image Occlusion: 50 Again -> 0 TEU; 45 passed -> +0.45 daily-goal TEU (capped) while paceMultiplier & live projection stay 100% immune", () => {
		const todayKey = "2026-12-06";
		const base = localMs(2026, 12, 6, 12, 0);
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 10, bufferDays: 1, totalWorkTEU: 15, remainingWorkTEU: 9 }],
		});
		const teachSession: MomentumSessionInput = {
			chatId: "teach-cards",
			kind: "teach",
			messages: makeTeachingMessages(base, [
				{ kind: "probe_skip", offsetMin: 0 },
				{ kind: "user", offsetMin: 2 },
				{ kind: "check_quiz", offsetMin: 8, correct: true },
				{ kind: "user", offsetMin: 15 },
			]),
		};

		const baseSnap = computeMomentumSnapshot({
			nowMs: base + 15 * 60_000,
			todayKey,
			sessions: [teachSession],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		const makeCardLoad = (reviewedTodayCount: number, againTodayCount: number) => ({
			imageOcclusion: {
				status: "ok" as const,
				dueReviewCount: 0,
				dueNewCount: 0,
				totalDueToday: 0,
				totalCards: 0,
				warnings: [],
				reviewedTodayCount: 0,
				againTodayCount: 0,
				relearningCount: 0,
				lapsedCardCount: 0,
				strongCount: 0,
				totalActiveCards: 0,
			},
			flashcards: {
				status: "ok" as const,
				dueReviewCount: 10,
				dueNewCount: 0,
				totalDueToday: 10,
				totalCards: 120,
				warnings: [],
				reviewedTodayCount,
				againTodayCount,
				relearningCount: 0,
				lapsedCardCount: 0,
				strongCount: 80,
				totalActiveCards: 120,
			},
			totalDueToday: 10,
		});

		// 50 Again clicks -> 0 card TEU
		const againSpamSnap = computeMomentumSnapshot({
			nowMs: base + 15 * 60_000,
			todayKey,
			sessions: [teachSession],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			externalCardLoad: makeCardLoad(50, 50),
		});
		assert.equal(againSpamSnap.todayProgressTEU, baseSnap.todayProgressTEU, "50 Again clicks must yield 0 TEU");
		assert.equal(againSpamSnap.paceMultiplier, baseSnap.paceMultiplier);

		// 45 passed cards (50 reviewed, 5 again) -> +0.45 daily-goal TEU, paceMultiplier UNCHANGED!
		const passed45Snap = computeMomentumSnapshot({
			nowMs: base + 15 * 60_000,
			todayKey,
			sessions: [teachSession],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			externalCardLoad: makeCardLoad(50, 5),
		});
		assert.equal(
			Number((passed45Snap.todayProgressTEU - baseSnap.todayProgressTEU).toFixed(2)),
			0.45,
			"45 non-Again cards must add +0.45 daily-goal TEU",
		);
		assert.ok(passed45Snap.todayProgressPct > baseSnap.todayProgressPct, "card credit must advance daily-goal progress ring");
		assert.equal(passed45Snap.paceMultiplier, baseSnap.paceMultiplier, "card credit must NEVER inflate paceMultiplier");
		assert.equal(passed45Snap.activeVelocity, baseSnap.activeVelocity, "card credit must NEVER inflate activeVelocity");

		// Live tick on passed45Snap must ALSO keep paceMultiplier decoupled from cardProgressTEU!
		const baseLive = projectLiveMomentum(baseSnap, baseSnap.computedAtMs + 60_000, { isActive: true });
		const cardLive = projectLiveMomentum(passed45Snap, passed45Snap.computedAtMs + 60_000, { isActive: true });
		assert.equal(cardLive.paceMultiplier, baseLive.paceMultiplier, "live projection must NOT leak card TEU into paceMultiplier");

		// 120 passed cards still capped at +0.45 TEU
		const passed120Snap = computeMomentumSnapshot({
			nowMs: base + 15 * 60_000,
			todayKey,
			sessions: [teachSession],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			externalCardLoad: makeCardLoad(120, 0),
		});
		assert.equal(passed120Snap.todayProgressTEU, passed45Snap.todayProgressTEU, "card daily TEU must cap at 0.45");
	});

	it("Neutral card routes (/plugins/flashcards & /plugins/image-occlusion) freeze live pace without logging away, keep /plugins/exam-planner active, and still log blur away", async () => {
		assert.equal(isNeutralCardRoute("/plugins/flashcards"), true);
		assert.equal(isNeutralCardRoute("/plugins/flashcards/review"), true);
		assert.equal(isNeutralCardRoute("/plugins/image-occlusion"), true);
		assert.equal(isNeutralCardRoute("/plugins/image-occlusion/decks"), true);
		assert.equal(isNeutralCardRoute("/plugins/exam-planner"), false);
		assert.equal(isNeutralCardRoute("/plugins/exam-planner/planner"), false);

		const win = new StubEventTarget() as StubEventTarget & { navigation?: StubEventTarget };
		const nav = new StubEventTarget();
		win.navigation = nav;
		const doc = new StubEventTarget() as StubEventTarget & {
			visibilityState: string;
			hasFocus: () => boolean;
		};
		let focused = true;
		let visible = true;
		Object.defineProperty(doc, "visibilityState", { get: () => (visible ? "visible" : "hidden") });
		doc.hasFocus = () => focused;

		let currentPath = "/chat/chat-1";
		let clock = localMs(2026, 12, 6, 14, 0);
		const flushedAway: Array<Array<{ startMs: number; endMs: number }>> = [];
		const flushedTelemetry: FocusTelemetryBatch[] = [];

		const tracker = createFocusTelemetryTracker({
			getPathname: () => currentPath,
			now: () => clock,
			windowTarget: win,
			documentTarget: doc,
			debounceMs: 10,
			safetyFlushMs: 0,
			routePollMs: 0,
			onFlush: async (batch) => {
				flushedAway.push(batch);
				return true;
			},
			onFlushTelemetry: async (batch) => {
				flushedTelemetry.push(batch);
				return true;
			},
		});

		try {
			assert.equal(tracker.getEngaged(), true);
			assert.equal(tracker.getIsActive(), true);

			// /plugins/exam-planner stays active
			currentPath = "/plugins/exam-planner/planner";
			nav.dispatch("navigatesuccess");
			assert.equal(tracker.getIsActive(), true);

			// /plugins/flashcards freezes live pace (isActive=false) WITHOUT recording away!
			const neutralStart = clock;
			currentPath = "/plugins/flashcards";
			nav.dispatch("navigatesuccess");
			assert.equal(tracker.getIsActive(), false, "/plugins/flashcards must freeze live pace");
			clock += 90_000;

			// /plugins/image-occlusion also freezes live pace WITHOUT recording away!
			currentPath = "/plugins/image-occlusion/review";
			nav.dispatch("navigatesuccess");
			assert.equal(tracker.getIsActive(), false, "/plugins/image-occlusion must freeze live pace");
			clock += 60_000;

			// Return to chat -> 0 away intervals recorded, 150s neutral pause flushed via telemetry!
			currentPath = "/chat/chat-1";
			nav.dispatch("navigatesuccess");
			assert.equal(tracker.getIsActive(), true);
			await new Promise((r) => setTimeout(r, 30));
			assert.equal(flushedAway.length, 0, "card-review routes must NEVER record away distractions");
			const neutralBatches = flushedTelemetry.filter((b) => Array.isArray(b.neutralPauses) && b.neutralPauses.length > 0);
			assert.equal(neutralBatches.length, 1, "leaving neutral card route must flush neutralPauses telemetry");
			assert.deepEqual(neutralBatches[0]!.neutralPauses, [{ startMs: neutralStart, endMs: neutralStart + 150_000 }]);

			// Blur while on /plugins/flashcards DOES record genuine away!
			currentPath = "/plugins/flashcards";
			nav.dispatch("navigatesuccess");
			const blurStart = clock;
			focused = false;
			win.dispatch("blur");
			clock += 25_000;
			focused = true;
			win.dispatch("focus");
			await new Promise((r) => setTimeout(r, 30));
			assert.equal(flushedAway.length, 1, "blurring window on card route must still log genuine away");
			assert.deepEqual(flushedAway[0], [{ startMs: blurStart, endMs: blurStart + 25_000 }]);
		} finally {
			tracker.dispose();
		}
	});

	it("Backend record-telemetry neutralPauses excludes <10m flashcard detour from chat activeMinutes without setting paused or away", async () => {
		const dir = makeTempDir("ep-neutral-pause-");
		const todayKey = "2026-12-06";
		const base = localMs(2026, 12, 6, 15, 0);
		const chatId = "chat-neutral-detour";
		const chatRecord: ChatRecord = {
			id: chatId,
			title: "Detour teszt",
			createdAt: new Date(base).toISOString(),
			updatedAt: new Date(base + 8 * 60_000).toISOString(),
			kind: "teach",
			messages: makeTeachingMessages(base, [
				{ kind: "probe_skip", offsetMin: 0 },
				{ kind: "user", offsetMin: 0 },
				// 8m gap (<10m idle), with a 5m flashcard detour from +1m to +6m
				{ kind: "check_quiz", offsetMin: 8, correct: true },
			]),
		} as unknown as ChatRecord;

		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();
		const backendCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.4.0", minAppVersion: "0.7.0" },
			directory: dir,
			dataDirectory: dir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: dir,
				listSessions: () => [
					{
						id: chatId,
						title: chatRecord.title,
						kind: "teach",
						createdAt: chatRecord.createdAt,
						updatedAt: chatRecord.updatedAt,
						messageCount: chatRecord.messages.length,
						phase: "teach",
						busy: false,
						compacting: false,
						pendingQuestion: false,
						pendingProblem: false,
					} as unknown as ChatListItem,
				],
				getSession: (id: string) => (id === chatId ? chatRecord : null),
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
			},
			inference: {
				catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: {
				on: () => () => undefined,
				emit: () => undefined,
			},
		} as unknown as PluginBackendContext;

		const dispose = activateBackend(backendCtx);
		try {
			const before = (await rpcHandlers.get("get-momentum")!({ activeChatId: chatId, todayIso: todayKey })) as MomentumSnapshot;
			assert.equal(before.activeMinutes, 8);
			assert.equal(before.paused, false);
			assert.equal(before.focus.interruptionCount, 0);

			const after = (await rpcHandlers.get("update-momentum-state")!({
				action: "record-telemetry",
				batchId: "batch-neutral-1",
				neutralPauses: [{ startMs: base + 1 * 60_000, endMs: base + 6 * 60_000 }],
				activeChatId: chatId,
				todayIso: todayKey,
			})) as MomentumSnapshot;
			assert.equal(after.activeMinutes, 3, "5m flashcard detour must be subtracted from 8m chat span -> 3m");
			assert.equal(after.paused, false, "closed neutral pause must NEVER set paused=true");
			assert.equal(after.focus.interruptionCount, 0, "neutral card detour must NOT increment awayCount");
			assert.equal(after.focus.awayMinutes, 0, "neutral card detour must NOT increment awayMinutes");
		} finally {
			dispose();
			abort.abort();
		}
	});
});

describe("Bug 1: Exam readiness todayDeltaPct baseline & pre-mutation capture", () => {
	const makeBackendHarness = (dir: string, initialState?: ExamPlannerState) => {
		if (initialState) {
			fs.writeFileSync(path.join(dir, "exam-planner.json"), JSON.stringify(initialState, null, 2), "utf8");
		}
		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();
		const backendCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.5.0", minAppVersion: "0.7.0" },
			directory: dir,
			dataDirectory: dir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: dir,
				listSessions: () => [],
				getSession: () => null,
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
			},
			inference: {
				catalog: async () => ({
					models: [],
					defaults: null,
					rolePins: {},
					slots: { strong: null, cheap: null, vision: null },
					providers: [],
				}),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: {
				on: () => () => undefined,
				emit: () => undefined,
			},
		} as unknown as PluginBackendContext;
		const dispose = activateBackend(backendCtx);
		return {
			rpcHandlers,
			dispose: () => {
				dispose();
				abort.abort();
			},
		};
	};

	const makeCourseWithTopicsState = (todayKey: string, opts?: { momentum?: ExamPlannerState["momentum"]; proposals?: ExamPlannerState["proposals"] }): ExamPlannerState => {
		const iso = `${todayKey}T08:00:00.000Z`;
		return {
			version: 2,
			revision: 1,
			courses: [
				{
					id: "course-bio",
					name: "Biokémia",
					color: "#3b82f6",
					examDate: "2026-07-01",
					bufferDays: 2,
					dailyTarget: 0,
					createdAt: iso,
					updatedAt: iso,
				},
			],
			topics: [
				{
					id: "t1",
					courseId: "course-bio",
					order: 0,
					title: "Glikolízis",
					status: "understood",
					confidence: 9,
					notes: "",
					lastReviewedAt: "2026-06-10",
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: iso,
					updatedAt: iso,
				},
				{
					id: "t2",
					courseId: "course-bio",
					order: 1,
					title: "Citrátciklus",
					status: "not_started",
					confidence: 1,
					notes: "",
					lastReviewedAt: null,
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: iso,
					updatedAt: iso,
				},
				{
					id: "t3",
					courseId: "course-bio",
					order: 2,
					title: "Terminális oxidáció",
					status: "not_started",
					confidence: 1,
					notes: "",
					lastReviewedAt: null,
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: iso,
					updatedAt: iso,
				},
				{
					id: "t4",
					courseId: "course-bio",
					order: 3,
					title: "Lipidanyagcsere",
					status: "not_started",
					confidence: 1,
					notes: "",
					lastReviewedAt: null,
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: iso,
					updatedAt: iso,
				},
			],
			...(opts?.momentum ? { momentum: opts.momentum } : {}),
			...(opts?.proposals ? { proposals: opts.proposals } : {}),
		};
	};

	it("1. incompatible-unit repro: 17% readiness + heavy 4.1 TEU chat/practice yields todayDeltaPct === 0 when mastery unchanged", () => {
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 9, 0);
		// Build ~4.1 TEU of today chat/practice work (13 solved practice digests = 3.9 TEU + 2 checks = 0.24 TEU = 4.14 TEU)
		const digests = Array.from({ length: 13 }, (_, idx) => ({
			concludeCallId: `c-${idx}`,
			chatId: "chat-prac",
			timestamp: base + (idx + 1) * 5 * 60_000,
			studyDay: todayKey,
			outcome: "solved" as const,
		}));
		const sessions: MomentumSessionInput[] = [
			{
				chatId: "chat-prac",
				kind: "practice",
				messages: [
					{ role: "user", content: "start", timestamp: base },
					{ role: "assistant", content: "ok", timestamp: base + 5 * 60_000 },
				],
				practiceDigests: digests,
			},
			{
				chatId: "chat-teach",
				kind: "teach",
				messages: makeTeachingMessages(base, [
					{ kind: "probe_skip", offsetMin: 0 },
					{ kind: "check_quiz", offsetMin: 2, correct: true },
					{ kind: "check_quiz", offsetMin: 4, correct: true },
				]),
			},
		];

		// 46 total TEU, 38.18 remaining -> 17.0% readiness
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 14, bufferDays: 2, totalWorkTEU: 46, remainingWorkTEU: 38.18 }],
		});

		const snapWithSameBaseline = computeMomentumSnapshot({
			nowMs: base + 75 * 60_000,
			todayKey,
			sessions,
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				pauses: [],
				dayStartReadinessPct: 17.0,
			},
		});
		assert.ok(snapWithSameBaseline.todayProgressTEU >= 4.0, `expected >= 4.0 TEU, got ${snapWithSameBaseline.todayProgressTEU}`);
		assert.equal(snapWithSameBaseline.examReadinessPct, 17);
		assert.equal(
			snapWithSameBaseline.todayDeltaPct,
			0,
			"heavy chat TEU without real exam readiness gain must report todayDeltaPct === 0 (never +8.9%)",
		);

		const snapWithoutBaseline = computeMomentumSnapshot({
			nowMs: base + 75 * 60_000,
			todayKey,
			sessions,
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		assert.equal(snapWithoutBaseline.examReadinessPct, 17);
		assert.equal(snapWithoutBaseline.todayDeltaPct, 0);
	});

	it("2. real mastery gain: dayStartReadinessPct 17 -> current readiness 22 yields +5.0% even with 0 chat TEU + computeExamReadinessStats helper", () => {
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 12, bufferDays: 2, totalWorkTEU: 50, remainingWorkTEU: 39 }],
		});

		assert.deepEqual(computeExamReadinessStats(roadmap), { exactPct: 22, roundedPct: 22 });
		assert.equal(
			computeExamReadinessStats(
				makeRoadmap({
					todayIso: todayKey,
					exams: [{ daysUntilExam: 0, totalWorkTEU: 10, remainingWorkTEU: 5, status: "expired" }],
				}),
			),
			null,
		);

		const snap = computeMomentumSnapshot({
			nowMs: base,
			todayKey,
			sessions: [],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				pauses: [],
				dayStartReadinessPct: 17,
			},
		});
		assert.equal(snap.examReadinessPct, 22);
		assert.equal(snap.todayDeltaPct, 5);
	});

	it("3. rounding boundary invariant: 0 <= todayDeltaPct <= examReadinessPct on 0.4% and 17.4% readiness", () => {
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 10, 0);

		const snapTiny = computeMomentumSnapshot({
			nowMs: base,
			todayKey,
			sessions: [],
			roadmap: makeRoadmap({
				todayIso: todayKey,
				exams: [{ daysUntilExam: 10, totalWorkTEU: 1000, remainingWorkTEU: 996 }], // 0.4%
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: { studyDay: todayKey, pauses: [], dayStartReadinessPct: 0 },
		});
		assert.equal(snapTiny.examReadinessPct, 0);
		assert.equal(snapTiny.todayDeltaPct, 0, "todayDeltaPct must be clamped to examReadinessPct (0) on 0.4%");

		const snap174 = computeMomentumSnapshot({
			nowMs: base,
			todayKey,
			sessions: [],
			roadmap: makeRoadmap({
				todayIso: todayKey,
				exams: [{ daysUntilExam: 10, totalWorkTEU: 1000, remainingWorkTEU: 826 }], // 17.4%
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: { studyDay: todayKey, pauses: [], dayStartReadinessPct: 0 },
		});
		assert.equal(snap174.examReadinessPct, 17);
		assert.equal(snap174.todayDeltaPct, 17, "todayDeltaPct must never exceed rounded examReadinessPct (17 vs 17.4)");
	});

	it("4. readiness drop: dayStartReadinessPct 30 -> current readiness 20 clamps todayDeltaPct to 0", () => {
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 10, 0);
		const snap = computeMomentumSnapshot({
			nowMs: base,
			todayKey,
			sessions: [],
			roadmap: makeRoadmap({
				todayIso: todayKey,
				exams: [{ daysUntilExam: 10, totalWorkTEU: 100, remainingWorkTEU: 80 }], // 20%
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: { studyDay: todayKey, pauses: [], dayStartReadinessPct: 30 },
		});
		assert.equal(snap.examReadinessPct, 20);
		assert.equal(snap.todayDeltaPct, 0);
	});

	it("5. mid-day upgrade: get-momentum/get-state do 0 disk writes, while save-topic & apply-progress-proposal capture pre-mutation baseline", async () => {
		const todayKey = "2026-06-15";

		// (a) Legacy state without dayStartReadinessPct -> get-momentum/get-state 0 writes -> save-topic captures pre-mutation baseline
		const dirA = makeTempDir("ep-bug1-save-topic-");
		const statePathA = path.join(dirA, "exam-planner.json");
		const harnessA = makeBackendHarness(dirA, makeCourseWithTopicsState(todayKey));
		try {
			const beforeRaw = fs.readFileSync(statePathA, "utf8");
			const mom0 = (await harnessA.rpcHandlers.get("get-momentum")!({ todayIso: todayKey })) as MomentumSnapshot;
			await harnessA.rpcHandlers.get("get-state")!({ todayIso: todayKey });
			const afterReadRaw = fs.readFileSync(statePathA, "utf8");
			assert.equal(afterReadRaw, beforeRaw, "get-momentum and get-state must be 100% read-only (0 disk writes)");
			assert.equal(mom0.todayDeltaPct, 0);
			assert.ok(mom0.examReadinessPct !== null && mom0.examReadinessPct > 0);
			const preReadiness = mom0.examReadinessPct!;

			await harnessA.rpcHandlers.get("save-topic")!({
				id: "t2",
				courseId: "course-bio",
				title: "Citrátciklus",
				status: "understood",
				confidence: 9,
				todayIso: todayKey,
			});

			const persistedA = JSON.parse(fs.readFileSync(statePathA, "utf8")) as ExamPlannerState;
			assert.equal(persistedA.momentum?.studyDay, todayKey);
			assert.equal(
				typeof persistedA.momentum?.dayStartReadinessPct,
				"number",
				"save-topic update must capture pre-mutation dayStartReadinessPct",
			);

			const mom1 = (await harnessA.rpcHandlers.get("get-momentum")!({ todayIso: todayKey })) as MomentumSnapshot;
			assert.ok(mom1.examReadinessPct! > preReadiness, "examReadinessPct should increase after topic understood");
			assert.ok(
				mom1.todayDeltaPct !== null && mom1.todayDeltaPct > 0,
				`expected positive todayDeltaPct after save-topic mastery gain, got ${String(mom1.todayDeltaPct)}`,
			);
			assert.ok(mom1.todayDeltaPct! <= mom1.examReadinessPct!);
		} finally {
			harnessA.dispose();
		}

		// (b) Legacy state without dayStartReadinessPct -> apply-progress-proposal captures pre-mutation baseline
		const dirB = makeTempDir("ep-bug1-proposal-");
		const statePathB = path.join(dirB, "exam-planner.json");
		const iso = `${todayKey}T08:00:00.000Z`;
		const harnessB = makeBackendHarness(
			dirB,
			makeCourseWithTopicsState(todayKey, {
				proposals: [
					{
						id: "prop-1",
						status: "pending",
						chatId: "chat-p1",
						toolCallId: "tc-1",
						topicId: "t2",
						courseId: "course-bio",
						topicTitleSnapshot: "Citrátciklus",
						courseNameSnapshot: "Biokémia",
						beforeStatus: "not_started",
						beforeConfidence: 1,
						proposedStatus: "understood",
						proposedConfidence: 9,
						noteAppend: "",
						reason: "Sikeres lezárás",
						linkCurrentSession: false,
						createdAt: iso,
						updatedAt: iso,
					},
				],
			}),
		);
		try {
			const momBefore = (await harnessB.rpcHandlers.get("get-momentum")!({ todayIso: todayKey })) as MomentumSnapshot;
			assert.equal(momBefore.todayDeltaPct, 0);

			await harnessB.rpcHandlers.get("apply-progress-proposal")!({
				proposalId: "prop-1",
				todayIso: todayKey,
			});

			const persistedB = JSON.parse(fs.readFileSync(statePathB, "utf8")) as ExamPlannerState;
			assert.equal(persistedB.momentum?.studyDay, todayKey);
			assert.equal(
				typeof persistedB.momentum?.dayStartReadinessPct,
				"number",
				"apply-progress-proposal must capture pre-mutation dayStartReadinessPct",
			);

			const momAfter = (await harnessB.rpcHandlers.get("get-momentum")!({ todayIso: todayKey })) as MomentumSnapshot;
			assert.ok(
				momAfter.todayDeltaPct !== null && momAfter.todayDeltaPct > 0,
				`expected positive todayDeltaPct after apply-progress-proposal, got ${String(momAfter.todayDeltaPct)}`,
			);
			assert.ok(momAfter.examReadinessPct! > momBefore.examReadinessPct!);
		} finally {
			harnessB.dispose();
		}
	});

	it("6. day rollover resets dayStartReadinessPct to new day readiness (never yesterday's) & reset-today re-baselines delta to 0", async () => {
		const dir = makeTempDir("ep-bug1-rollover-reset-");
		const statePath = path.join(dir, "exam-planner.json");
		const initial = makeCourseWithTopicsState("2026-06-15", {
			momentum: {
				studyDay: "2026-06-14",
				pauses: [],
				dayStartReadinessPct: 5,
			},
		});
		// Mark 2 of 4 topics understood so readiness is ~50% on 2026-06-15 (much higher than yesterday's 5%)
		initial.topics[1]!.status = "understood";
		initial.topics[1]!.confidence = 9;
		initial.topics[1]!.lastReviewedAt = "2026-06-14";

		const harness = makeBackendHarness(dir, initial);
		try {
			const rolledSnap = (await harness.rpcHandlers.get("update-momentum-state")!({
				action: "set-sound",
				soundEnabled: true,
				todayIso: "2026-06-15",
			})) as MomentumSnapshot;

			const persistedAfterRollover = JSON.parse(fs.readFileSync(statePath, "utf8")) as ExamPlannerState;
			assert.equal(persistedAfterRollover.momentum?.studyDay, "2026-06-15");
			const baselineAfterRollover = persistedAfterRollover.momentum?.dayStartReadinessPct;
			assert.equal(typeof baselineAfterRollover, "number");
			assert.ok(baselineAfterRollover! > 20, `expected new-day readiness baseline, got ${String(baselineAfterRollover)}`);
			assert.equal(rolledSnap.todayDeltaPct, 0, "rollover must start new day at +0% delta");

			// Now master another topic on 2026-06-15 -> todayDeltaPct becomes positive
			await harness.rpcHandlers.get("save-topic")!({
				id: "t3",
				courseId: "course-bio",
				title: "Terminális oxidáció",
				status: "understood",
				confidence: 9,
				todayIso: "2026-06-15",
			});
			const afterGain = (await harness.rpcHandlers.get("get-momentum")!({ todayIso: "2026-06-15" })) as MomentumSnapshot;
			assert.ok(afterGain.todayDeltaPct !== null && afterGain.todayDeltaPct > 0);

			// reset-today must re-baseline dayStartReadinessPct to current readiness -> todayDeltaPct === 0
			const afterReset = (await harness.rpcHandlers.get("update-momentum-state")!({
				action: "reset-today",
				todayIso: "2026-06-15",
			})) as MomentumSnapshot;
			assert.equal(afterReset.todayDeltaPct, 0, "reset-today must re-baseline todayDeltaPct to 0");
			const persistedAfterReset = JSON.parse(fs.readFileSync(statePath, "utf8")) as ExamPlannerState;
			const baselineAfterReset = persistedAfterReset.momentum?.dayStartReadinessPct;
			assert.ok(
				typeof baselineAfterReset === "number" && baselineAfterReset > baselineAfterRollover!,
				"reset-today must persist new readiness baseline",
			);
		} finally {
			harness.dispose();
		}
	});

	it("7. store validateMomentumState & withStatePreserved validate, normalize (1 decimal), and preserve dayStartReadinessPct", () => {
		const valid = validateMomentumState({
			studyDay: "2026-06-15",
			pauses: [],
			dayStartReadinessPct: 17.46,
		});
		assert.equal(valid.dayStartReadinessPct, 17.5);

		const zero = validateMomentumState({ studyDay: "2026-06-15", pauses: [], dayStartReadinessPct: 0 });
		assert.equal(zero.dayStartReadinessPct, 0);

		const hundred = validateMomentumState({ studyDay: "2026-06-15", pauses: [], dayStartReadinessPct: 100 });
		assert.equal(hundred.dayStartReadinessPct, 100);

		const omitted = validateMomentumState({ studyDay: "2026-06-15", pauses: [] });
		assert.equal("dayStartReadinessPct" in omitted, false);

		for (const bad of [-0.1, 100.1, Number.NaN, Number.POSITIVE_INFINITY, "17", null]) {
			assert.throws(
				() =>
					validateMomentumState({
						studyDay: "2026-06-15",
						pauses: [],
						dayStartReadinessPct: bad,
					}),
				`expected validateMomentumState to reject ${String(bad)}`,
			);
		}

		const baseState: ExamPlannerState = {
			version: 2,
			revision: 3,
			courses: [],
			topics: [],
			momentum: {
				studyDay: "2026-06-15",
				pauses: [],
				dayStartReadinessPct: 42.34,
			},
		};
		const preserved = withStatePreserved(baseState, { courses: [] });
		assert.equal(preserved.momentum?.dayStartReadinessPct, 42.3);
	});

	it("8. deterministic property-based readiness invariants (500 seeded Mulberry32 cases)", () => {
		const rng = makeRng(0x52454144);
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 8, 0);
		const CASES = 500;

		for (let i = 0; i < CASES; i += 1) {
			// Fuzz totalWorkTEU in 0..200 (including edge cases 0, 0.5, 46, 100, 1000)
			const edgeTotals = [0, 0.5, 1, 10, 46, 100, 200];
			const totalWorkTEU =
				i < edgeTotals.length
					? edgeTotals[i]!
					: i % 25 === 0
						? 0
						: Number((rng() * 200).toFixed(2));

			// Fuzz remainingWorkTEU in 0..totalWorkTEU (including rounding boundaries like 0.4%, 17.4%, 99.6%)
			let remainingWorkTEU: number;
			if (totalWorkTEU <= 0) {
				remainingWorkTEU = 0;
			} else if (i % 19 === 0) {
				remainingWorkTEU = Number((totalWorkTEU * 0.996).toFixed(4)); // 0.4% readiness
			} else if (i % 23 === 0) {
				remainingWorkTEU = Number((totalWorkTEU * 0.826).toFixed(4)); // 17.4% readiness
			} else if (i % 29 === 0) {
				remainingWorkTEU = 0; // 100% readiness
			} else if (i % 31 === 0) {
				remainingWorkTEU = totalWorkTEU; // 0% readiness
			} else {
				remainingWorkTEU = Number((rng() * totalWorkTEU).toFixed(4));
			}

			// Fuzz persisted baseline mode: missing, undefined baseline, same-day 0..100, stale day, future day
			const mode = i % 5;
			let persisted: ExamPlannerState["momentum"] | undefined;
			let sameDayBaseline: number | null = null;
			if (mode === 0) {
				persisted = undefined;
			} else if (mode === 1) {
				persisted = { studyDay: todayKey, pauses: [] };
			} else if (mode === 2) {
				const rawBase = i % 10 === 2 ? 0 : Number((rng() * 100).toFixed(1));
				persisted = { studyDay: todayKey, pauses: [], dayStartReadinessPct: rawBase };
				sameDayBaseline = rawBase;
			} else if (mode === 3) {
				persisted = {
					studyDay: "2026-06-14",
					pauses: [],
					dayStartReadinessPct: Number((rng() * 100).toFixed(1)),
				};
			} else {
				persisted = {
					studyDay: "2026-06-16",
					pauses: [],
					dayStartReadinessPct: Number((rng() * 100).toFixed(1)),
				};
			}

			// Fuzz heavy todayProgressTEU (0..50 quizzes/digests + cards) & activeMinutes (0..600)
			const quizCount = Math.floor(rng() * 51);
			const activeSpanMin = Math.floor(rng() * 601);
			const cardReviews = Math.floor(rng() * 51);

			const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
			if (activeSpanMin > 0) {
				const steps = Math.min(80, Math.max(1, Math.ceil(activeSpanMin / 8)));
				for (let s = 0; s < steps; s += 1) {
					const offsetMin = Math.min(activeSpanMin, Math.round(((s + 1) / steps) * activeSpanMin));
					evs.push(s % 2 === 0 ? { kind: "user", offsetMin } : { kind: "assistant", offsetMin });
				}
			}
			for (let q = 0; q < quizCount; q += 1) {
				evs.push({
					kind: "check_quiz",
					offsetMin: Math.min(600, q * 2 + 1),
					correct: rng() > 0.2,
				});
			}

			const sessions: MomentumSessionInput[] =
				evs.length > 1
					? [{ chatId: `c-${i}`, kind: "teach", messages: makeTeachingMessages(base, evs) }]
					: [];

			const roadmap = makeRoadmap({
				todayIso: todayKey,
				exams:
					totalWorkTEU > 0 || i % 2 === 0
						? [{ daysUntilExam: 1 + Math.floor(rng() * 40), bufferDays: 1, totalWorkTEU, remainingWorkTEU }]
						: [],
			});

			const snap = computeMomentumSnapshot({
				nowMs: base + Math.max(1, activeSpanMin) * 60_000,
				todayKey,
				sessions,
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: Math.floor(rng() * 6),
				persisted,
				externalCardLoad:
					cardReviews > 0
						? {
								imageOcclusion: {
									status: "ok",
									dueReviewCount: 0,
									dueNewCount: 0,
									totalDueToday: 0,
									totalCards: cardReviews,
									warnings: [],
								},
								flashcards: {
									status: "ok",
									dueReviewCount: 0,
									dueNewCount: 0,
									totalDueToday: 0,
									totalCards: cardReviews,
									warnings: [],
									reviewedTodayCount: cardReviews,
									againTodayCount: Math.floor(cardReviews * 0.1),
								},
								totalDueToday: 0,
								reviewedTodayCount: cardReviews,
								againTodayCount: Math.floor(cardReviews * 0.1),
							}
						: undefined,
			});

			// Global non-NaN / non-Infinity / non-negative guards
			assert.equal(Number.isFinite(snap.todayProgressTEU), true, `case ${i}: todayProgressTEU finite`);
			assert.ok(snap.todayProgressTEU >= 0, `case ${i}: todayProgressTEU >= 0`);
			assert.equal(Number.isFinite(snap.activeMinutes), true, `case ${i}: activeMinutes finite`);
			assert.ok(snap.activeMinutes >= 0, `case ${i}: activeMinutes >= 0`);
			assert.equal(Number.isFinite(snap.pacePct), true, `case ${i}: pacePct finite`);
			assert.ok(snap.pacePct >= 0, `case ${i}: pacePct >= 0`);

			const stats = computeExamReadinessStats(roadmap);
			if (totalWorkTEU > 0) {
				assert.ok(stats !== null, `case ${i}: computeExamReadinessStats non-null for totalWorkTEU=${totalWorkTEU}`);
				assert.equal(typeof snap.examReadinessPct, "number", `case ${i}: examReadinessPct number`);
				assert.equal(Number.isInteger(snap.examReadinessPct), true, `case ${i}: examReadinessPct integer`);
				assert.ok(
					snap.examReadinessPct! >= 0 && snap.examReadinessPct! <= 100,
					`case ${i}: examReadinessPct in [0,100], got ${snap.examReadinessPct}`,
				);
				assert.equal(snap.examReadinessPct, stats!.roundedPct, `case ${i}: matches computeExamReadinessStats`);

				assert.equal(typeof snap.todayDeltaPct, "number", `case ${i}: todayDeltaPct number`);
				assert.equal(Number.isFinite(snap.todayDeltaPct), true, `case ${i}: todayDeltaPct finite`);
				assert.ok(
					snap.todayDeltaPct! >= 0 && snap.todayDeltaPct! <= snap.examReadinessPct!,
					`case ${i}: 0 <= todayDeltaPct (${snap.todayDeltaPct}) <= examReadinessPct (${snap.examReadinessPct})`,
				);

				if (sameDayBaseline === null) {
					assert.equal(
						snap.todayDeltaPct,
						0,
						`case ${i}: missing/stale baseline must yield todayDeltaPct === 0 (got ${snap.todayDeltaPct})`,
					);
				} else if (stats!.exactPct <= sameDayBaseline) {
					assert.equal(
						snap.todayDeltaPct,
						0,
						`case ${i}: exactPct (${stats!.exactPct}) <= baseline (${sameDayBaseline}) must yield 0`,
					);
				}
			} else {
				assert.equal(stats, null, `case ${i}: stats null when totalWorkTEU=0`);
				assert.equal(snap.examReadinessPct, null, `case ${i}: examReadinessPct null when totalWorkTEU=0`);
				assert.equal(snap.todayDeltaPct, null, `case ${i}: todayDeltaPct null when totalWorkTEU=0`);
			}
		}
	});

	it("9. compiled dist/backend.cjs E2E + sound canary: 14-topic mid-day upgrade, save-topic baseline capture, read-momentum-sound MP3 & reset-today", async () => {
		const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
		const distBackendPath = path.join(projectRoot, "dist", "backend.cjs");
		assert.equal(fs.existsSync(distBackendPath), true, "dist/backend.cjs missing — run npm run build first");

		const require = createRequire(import.meta.url);
		delete require.cache[distBackendPath];
		const distMod = require(distBackendPath) as { activate?: (ctx: PluginBackendContext) => () => void };
		assert.equal(typeof distMod.activate, "function", "dist/backend.cjs must export activate()");

		const lhRoot = makeTempDir("ep-dist-bug1-canary-");
		const dataDir = path.join(lhRoot, "plugins", "exam-planner", "data");
		const soundsDir = path.join(dataDir, "sounds");
		fs.mkdirSync(soundsDir, { recursive: true });

		// Real minimal MP3 header canary buffer
		const mp3Canary = Buffer.from([
			0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90, 0x00, 0x00, 0x00,
		]);
		fs.writeFileSync(path.join(soundsDir, "accelerated.mp3"), mp3Canary);

		const todayKey = "2026-06-15";
		const baseMs = localMs(2026, 6, 15, 10, 0);
		const createdIso = "2026-06-01T08:00:00.000Z";

		// Realistic 14-topic mid-day upgrade fixture (NO dayStartReadinessPct, ~17% readiness:
		// 3 understood conf=8, 1 in_progress conf=1, 10 not_started conf=1)
		const topics: ExamPlannerState["topics"] = Array.from({ length: 14 }, (_, idx) => {
			const id = `topic-${idx + 1}`;
			if (idx < 3) {
				return {
					id,
					courseId: "course-algo",
					order: idx,
					title: `Algoritmusok tétel ${idx + 1}`,
					status: "understood" as const,
					confidence: 8 as const,
					notes: "",
					lastReviewedAt: "2026-06-12",
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: createdIso,
					updatedAt: createdIso,
				};
			}
			if (idx === 3) {
				return {
					id,
					courseId: "course-algo",
					order: idx,
					title: "Algoritmusok tétel 4 (folyamatban)",
					status: "in_progress" as const,
					confidence: 1 as const,
					notes: "",
					lastReviewedAt: "2026-06-14",
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: createdIso,
					updatedAt: createdIso,
				};
			}
			return {
				id,
				courseId: "course-algo",
				order: idx,
				title: `Algoritmusok tétel ${idx + 1}`,
				status: "not_started" as const,
				confidence: 1 as const,
				notes: "",
				lastReviewedAt: null,
				linkedSessionIds: [],
				linkedNodeIds: [],
				createdAt: createdIso,
				updatedAt: createdIso,
			};
		});

		const initialState: ExamPlannerState = {
			version: 2,
			revision: 4,
			courses: [
				{
					id: "course-algo",
					name: "Algoritmusok",
					color: "#3b82f6",
					examDate: "2026-07-10",
					bufferDays: 3,
					dailyTarget: 0,
					createdAt: createdIso,
					updatedAt: createdIso,
				},
			],
			topics,
		};
		const statePath = path.join(dataDir, "exam-planner.json");
		fs.writeFileSync(statePath, JSON.stringify(initialState, null, 2), "utf8");

		// Seed heavy external flashcard reviews for today in core-plugin-data/flashcards/flashcards.json
		const fcPath = path.join(lhRoot, "core-plugin-data", "flashcards", "flashcards.json");
		fs.mkdirSync(path.dirname(fcPath), { recursive: true });
		fs.writeFileSync(
			fcPath,
			JSON.stringify(
				{
					version: 1,
					settings: { dayStart: 4 },
					decks: [
						{
							id: "deck-algo",
							name: "Algoritmusok",
							sourceId: "chat-heavy-quiz",
							newLimit: 20,
							propositionIds: ["p1"],
						},
					],
					propositions: {
						p1: {
							id: "p1",
							origin: "manual",
							cues: [{ id: "c1", question: "Q", answer: "A" }],
							schedule: {
								due: baseMs + 86_400_000 * 10,
								dueDay: "2026-06-25",
								stability: 12,
								difficulty: 5,
								elapsed_days: 1,
								scheduled_days: 10,
								reps: 5,
								lapses: 0,
								learning_steps: 0,
								state: 2,
								last_review: baseMs,
							},
						},
					},
					reviews: Array.from({ length: 25 }, (_, rIdx) => ({
						id: `rev-${rIdx}`,
						propositionId: "p1",
						rating: 3,
						introduced: false,
						at: baseMs + rIdx * 30_000,
						deckIds: ["deck-algo"],
					})),
				},
				null,
				2,
			),
			"utf8",
		);

		// Heavy quiz chat session on todayKey (~2.5+ TEU)
		const heavyChatId = "chat-heavy-quiz";
		const heavyQuizEvs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
		for (let q = 0; q < 20; q += 1) {
			heavyQuizEvs.push({ kind: "check_quiz", offsetMin: q * 2 + 1, correct: true });
		}
		const heavyChat: ChatRecord = {
			id: heavyChatId,
			title: "Algoritmusok intenzív",
			createdAt: new Date(baseMs).toISOString(),
			updatedAt: new Date(baseMs + 42 * 60_000).toISOString(),
			kind: "teach",
			messages: makeTeachingMessages(baseMs, heavyQuizEvs),
		} as unknown as ChatRecord;

		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();
		const backendCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.5.0", minAppVersion: "0.7.0" },
			directory: path.join(lhRoot, "plugins", "exam-planner"),
			dataDirectory: dataDir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: lhRoot,
				listSessions: () => [
					{
						id: heavyChatId,
						title: heavyChat.title,
						kind: "teach",
						createdAt: heavyChat.createdAt,
						updatedAt: heavyChat.updatedAt,
						messageCount: heavyChat.messages.length,
						phase: "teach",
						busy: false,
						compacting: false,
						pendingQuestion: false,
						pendingProblem: false,
					} as unknown as ChatListItem,
				],
				getSession: (id: string) => (id === heavyChatId ? heavyChat : null),
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
			},
			inference: {
				catalog: async () => ({
					models: [],
					defaults: null,
					rolePins: {},
					slots: { strong: null, cheap: null, vision: null },
					providers: [],
				}),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: {
				on: () => () => undefined,
				emit: () => undefined,
			},
		} as unknown as PluginBackendContext;

		const dispose = distMod.activate!(backendCtx);
		try {
			// 1. Read-only get-momentum: 0 disk writes, heavy TEU present, todayDeltaPct === 0
			const rawBeforeRead = fs.readFileSync(statePath, "utf8");
			const stateSnapBefore = (await rpcHandlers.get("get-state")!({ todayIso: todayKey })) as PlannerSnapshot;
			const oldStats = computeExamReadinessStats(stateSnapBefore.adaptiveRoadmap)!;
			assert.ok(oldStats !== null && oldStats.roundedPct >= 14 && oldStats.roundedPct <= 22, `expected ~17% readiness, got ${oldStats?.roundedPct}%`);

			const momBefore = (await rpcHandlers.get("get-momentum")!({
				activeChatId: heavyChatId,
				todayIso: todayKey,
			})) as MomentumSnapshot;
			assert.equal(fs.readFileSync(statePath, "utf8"), rawBeforeRead, "compiled get-momentum must perform 0 disk writes");
			assert.ok(momBefore.todayProgressTEU >= 2.0, `expected heavy quiz+card TEU >= 2.0, got ${momBefore.todayProgressTEU}`);
			assert.equal(momBefore.examReadinessPct, oldStats.roundedPct);
			assert.equal(momBefore.todayDeltaPct, 0, "mid-day upgrade without mastery gain must report todayDeltaPct === 0");
			assert.ok(momBefore.todayDeltaPct! >= 0 && momBefore.todayDeltaPct! <= momBefore.examReadinessPct!);

			// 2. save-topic upgrading topic-4 (in_progress conf 1 -> understood conf 7) captures pre-mutation baseline
			const afterSaveState = (await rpcHandlers.get("save-topic")!({
				id: "topic-4",
				courseId: "course-algo",
				title: "Algoritmusok tétel 4 (folyamatban)",
				status: "understood",
				confidence: 7,
				todayIso: todayKey,
			})) as PlannerSnapshot;
			const newStats = computeExamReadinessStats(afterSaveState.adaptiveRoadmap)!;
			assert.ok(newStats.exactPct > oldStats.exactPct, "topic mastery upgrade must increase exact readiness");

			const persistedAfterSave = JSON.parse(fs.readFileSync(statePath, "utf8")) as ExamPlannerState;
			assert.equal(
				persistedAfterSave.momentum?.dayStartReadinessPct,
				oldStats.exactPct,
				"save-topic must atomically anchor pre-mutation dayStartReadinessPct",
			);

			const momAfterSave = (await rpcHandlers.get("get-momentum")!({
				activeChatId: heavyChatId,
				todayIso: todayKey,
			})) as MomentumSnapshot;
			const expectedDelta = Number(Math.min(newStats.roundedPct, Math.max(0, newStats.exactPct - oldStats.exactPct)).toFixed(1));
			assert.equal(momAfterSave.examReadinessPct, newStats.roundedPct);
			assert.equal(momAfterSave.todayDeltaPct, expectedDelta);
			assert.ok(momAfterSave.todayDeltaPct! > 0 && momAfterSave.todayDeltaPct! <= momAfterSave.examReadinessPct!);

			// 3. read-momentum-sound canary through compiled dist/backend.cjs security guards
			const soundRes = (await rpcHandlers.get("read-momentum-sound")!({ cue: "accelerated" })) as {
				mime: string;
				base64: string;
			} | null;
			assert.deepEqual(soundRes, {
				mime: "audio/mpeg",
				base64: mp3Canary.toString("base64"),
			});

			// 4. update-momentum-state reset-today resets todayDeltaPct === 0 and re-anchors baseline
			const momAfterReset = (await rpcHandlers.get("update-momentum-state")!({
				action: "reset-today",
				activeChatId: heavyChatId,
				todayIso: todayKey,
			})) as MomentumSnapshot;
			assert.equal(momAfterReset.todayDeltaPct, 0, "reset-today must reset todayDeltaPct to 0");
			const persistedAfterReset = JSON.parse(fs.readFileSync(statePath, "utf8")) as ExamPlannerState;
			assert.equal(persistedAfterReset.momentum?.dayStartReadinessPct, newStats.exactPct);
		} finally {
			dispose();
			abort.abort();
		}
	});
});

describe("Dual Physical Speedometer (Model A: min(studyPace, schedulePace))", () => {
	const TODAY = "2026-06-15";

	/**
	 * Builds the Arbiter reference morning burst:
	 * - Exam requires 4.6 TEU/day (46 TEU over 10 study days), 240m budget -> baselineVelocity = 1.15 TEU/h.
	 * - Active teaching session 11:00..12:51 (111 active min), 16 passed checks (1.92) + 8 user turns (0.32) = 2.24 TEU (49% of 4.6).
	 * - studyPaceMultiplier = round2(2.24 / (111/60) / 1.15) = 1.05x ("Gyorsított ↑").
	 * - Window 11:00..22:30 = 690 min.
	 */
	function makeMorningBurstFixture(extraPersisted?: Partial<NonNullable<ExamPlannerState["momentum"]>>) {
		const start11 = localMs(2026, 6, 15, 11, 0);
		const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
		// Continuous intra-session steps (<= 8m gaps) from 11:00 to 12:51 -> 111 active minutes
		// 8 substantive user turns (0.32 TEU) + 16 passed check_quiz (1.92 TEU) = 2.24 TEU (49%)
		for (let i = 0; i < 8; i += 1) {
			evs.push({ kind: "user", offsetMin: i * 14, text: `Kérdés ${i + 1} részletesen` });
			evs.push({ kind: "check_quiz", offsetMin: i * 14 + 4, correct: true });
			evs.push({ kind: "check_quiz", offsetMin: i * 14 + 9, correct: true });
		}
		// Final anchor at +111m (12:51) so activeMinutes === 111
		evs.push({ kind: "assistant", offsetMin: 111, text: "Rendben, haladjunk tovább." });

		const sessions: MomentumSessionInput[] = [
			{
				chatId: "chat-morning-burst",
				kind: "teach",
				messages: makeTeachingMessages(start11, evs),
			},
		];
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 10, bufferDays: 0, totalWorkTEU: 46, remainingWorkTEU: 46 }],
		});
		const persisted: NonNullable<ExamPlannerState["momentum"]> = {
			studyDay: TODAY,
			pauses: [],
			dailyMinutesBudget: 240,
			...extraPersisted,
		};
		return { start11, sessions, roadmap, persisted };
	}

	it("Arbiter #1 & #2: morning burst 11:00-13:00 (49%, 1.05x) is NOT inflated to 2.82x, and 1h earned lunch 13:00-14:00 keeps 1.05x", () => {
		const { sessions, roadmap, persisted } = makeMorningBurstFixture();

		// #1 At 13:00 (2h elapsed of 11.5h window): schedulePace ~ 2.80, clamped by min(studyPace, schedulePace) to 1.05x
		const snap1300 = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 13, 0),
			todayKey: TODAY,
			sessions,
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted,
		});
		assert.equal(snap1300.todayProgressPct, 49);
		assert.equal(snap1300.activeMinutes, 111);
		assert.equal(snap1300.studyPaceMultiplier, 1.05);
		assert.ok(
			snap1300.schedulePaceMultiplier !== null &&
				snap1300.schedulePaceMultiplier !== undefined &&
				snap1300.schedulePaceMultiplier >= 2.75 &&
				snap1300.schedulePaceMultiplier <= 2.85,
			`expected schedulePace ~2.80 at 13:00, got ${String(snap1300.schedulePaceMultiplier)}`,
		);
		assert.equal(snap1300.paceMultiplier, 1.05, "must stay 1.05x (not inflated to ~2.80x)");
		assert.equal(snap1300.tier.id, "accelerated");
		assert.equal(snap1300.scheduleWindowMinutes, 690);
		assert.equal(snap1300.scheduleElapsedMinutes, 120);

		// #2 At 14:00 (earned 1h lunch, NO Pause): stays 1.05x, zero false punishment
		const snap1400 = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 14, 0),
			todayKey: TODAY,
			sessions,
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted,
		});
		assert.equal(snap1400.studyPaceMultiplier, 1.05);
		assert.ok(snap1400.schedulePaceMultiplier! > 1.8);
		assert.equal(snap1400.paceMultiplier, 1.05, "1h earned lunch must keep 1.05x with zero punishment");
		assert.equal(snap1400.tier.id, "accelerated");
		assert.equal(snap1400.scheduleElapsedMinutes, 180);
	});

	it("Arbiter #3: afternoon slacking drops smoothly (17:30 -> ~0.86x, 18:30 -> 0.75x Húzz!, 20:30 -> 0.59x Húzz!!, 22:30 -> 0.49x NOT 0.00x)", () => {
		const { sessions, roadmap, persisted } = makeMorningBurstFixture();

		const at = (h: number, m: number) =>
			computeMomentumSnapshot({
				nowMs: localMs(2026, 6, 15, h, m),
				todayKey: TODAY,
				sessions,
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
				persisted,
			});

		const s1730 = at(17, 30);
		assert.equal(s1730.studyPaceMultiplier, 1.05);
		assert.ok(s1730.paceMultiplier >= 0.85 && s1730.paceMultiplier <= 0.88, `17:30 expected ~0.86-0.87x, got ${s1730.paceMultiplier}`);
		assert.equal(s1730.tier.id, "normal");

		const s1830 = at(18, 30);
		assert.equal(s1830.paceMultiplier, 0.75);
		assert.equal(s1830.tier.id, "behind");
		assert.ok(s1830.pillLabel.includes("Húzz!"));

		const s2030 = at(20, 30);
		assert.equal(s2030.paceMultiplier, 0.59);
		assert.equal(s2030.tier.id, "very_behind");
		assert.ok(s2030.pillLabel.includes("Húzz!!"));
		assert.equal(s2030.scheduleElapsedPct, 83);
		assert.equal(s2030.scheduleDonePct, 49);
		assert.equal(s2030.studyPaceMultiplier, 1.05);

		const s2230 = at(22, 30);
		assert.equal(s2230.paceMultiplier, 0.49, "22:30 must floor at todayDoneRatio (0.49x), NOT 0.00x");
		assert.equal(s2230.tier.id, "very_behind");
		assert.equal(s2230.scheduleElapsedPct, 100);
	});

	it("Arbiter #4: night owl starting at 21:30, 00:30, or 02:30 at 1.00x stays Normál (NOT penalized)", () => {
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 10, bufferDays: 0, totalWorkTEU: 46, remainingWorkTEU: 46 }],
		});
		const persisted: NonNullable<ExamPlannerState["momentum"]> = {
			studyDay: TODAY,
			pauses: [],
			dailyMinutesBudget: 240, // baselineVelocity = 4.6 / 4 = 1.15 TEU/h
		};

		const starts = [
			{ label: "21:30", startMs: localMs(2026, 6, 15, 21, 30) },
			{ label: "00:30", startMs: localMs(2026, 6, 16, 0, 30) },
			{ label: "02:30", startMs: localMs(2026, 6, 16, 2, 30) },
		];

		for (const { label, startMs } of starts) {
			// Work 60 min continuously at >= 1.00x (1.16 TEU in 60 min vs 1.15 TEU/h baseline: 8 passed checks = 0.96 + 5 user turns = 0.20 -> 1.16 TEU)
			const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
			for (let i = 0; i < 8; i += 1) {
				if (i < 5) evs.push({ kind: "user", offsetMin: i * 12, text: `Éjszakai tanulás ${i + 1}` });
				evs.push({ kind: "check_quiz", offsetMin: i * 7 + 4, correct: true });
			}
			evs.push({ kind: "assistant", offsetMin: 60, text: "Kész az első óra." });

			const win = computeScheduleWindowMs(startMs, TODAY, 4, 4.6, 1.15);
			assert.equal(win.usableWindowMinutes, 240, `${label}: night-owl window must not clamp to dayEndMs (min 4h = 240m)`);

			const snap = computeMomentumSnapshot({
				nowMs: startMs + 60 * 60_000,
				todayKey: TODAY,
				sessions: [{ chatId: `owl-${label}`, kind: "teach", messages: makeTeachingMessages(startMs, evs) }],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
				persisted,
			});
			assert.ok(
				snap.schedulePaceMultiplier !== null && snap.schedulePaceMultiplier! >= 1.0,
				`${label}: night owl working at 1.00x must have schedulePace >= 1.0, got ${String(snap.schedulePaceMultiplier)}`,
			);
			assert.ok(
				snap.paceMultiplier >= 1.0,
				`${label}: night owl paceMultiplier must stay >= 1.00x, got ${snap.paceMultiplier}`,
			);
			assert.ok(
				snap.tier.id === "normal" || snap.tier.id === "accelerated",
				`${label}: expected normal/accelerated, got ${snap.tier.id}`,
			);
		}
	});

	it("Arbiter #5: finished 100% (isOvercharged) at 15:00 stays at studyPace all evening (NEVER dragged down)", () => {
		const start11 = localMs(2026, 6, 15, 11, 0);
		// Exam requires 2.0 TEU/day -> 20 passed checks (2.40 TEU) in 90 min -> 120% todayProgressPct (isOvercharged)
		const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
		for (let i = 0; i < 20; i += 1) {
			evs.push({ kind: "check_quiz", offsetMin: Math.round((i + 1) * 4.5), correct: true });
		}
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 10, bufferDays: 0, totalWorkTEU: 20, remainingWorkTEU: 20 }],
		});
		const persisted: NonNullable<ExamPlannerState["momentum"]> = {
			studyDay: TODAY,
			pauses: [],
			dailyMinutesBudget: 120,
		};

		const snap2200 = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 22, 0),
			todayKey: TODAY,
			sessions: [{ chatId: "chat-done", kind: "teach", messages: makeTeachingMessages(start11, evs) }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted,
		});
		assert.equal(snap2200.isOvercharged, true);
		assert.ok(snap2200.studyPaceMultiplier! >= 1.2);
		assert.equal(
			snap2200.paceMultiplier,
			snap2200.studyPaceMultiplier,
			"overcharged learner must NEVER be dragged down by schedulePace",
		);
	});

	it("Arbiter #6: cold start (9m in, 0.04 TEU, and E = 0) uses Bayesian prior — no NaN and no false red", () => {
		const zero = computeSchedulePace(0, 4.6, 0, 690);
		assert.equal(Number.isFinite(zero.schedulePace), true);
		assert.equal(zero.schedulePace, 1.0);
		assert.equal(zero.scheduleElapsedPct, 0);
		assert.equal(zero.scheduleDonePct, 0);

		const cold9m = computeSchedulePace(0.04, 4.6, 9, 690);
		assert.equal(Number.isFinite(cold9m.schedulePace), true);
		assert.ok(cold9m.schedulePace >= 0.85, `cold start at 9m must not trigger false red, got ${cold9m.schedulePace}`);

		const start11 = localMs(2026, 6, 15, 11, 0);
		const snap9m = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 11, 9),
			todayKey: TODAY,
			sessions: [
				{
					chatId: "chat-cold",
					kind: "teach",
					messages: makeTeachingMessages(start11, [
						{ kind: "probe_skip", offsetMin: 0 },
						{ kind: "user", offsetMin: 0, text: "Kezdjük az első tétellel!" },
						{ kind: "assistant", offsetMin: 9, text: "Itt a bevezető." },
					]),
				},
			],
			roadmap: makeRoadmap({
				todayIso: TODAY,
				exams: [{ daysUntilExam: 10, bufferDays: 0, totalWorkTEU: 46, remainingWorkTEU: 46 }],
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: { studyDay: TODAY, pauses: [], dailyMinutesBudget: 240 },
		});
		assert.equal(snap9m.isWarmup, false);
		assert.ok(snap9m.schedulePaceMultiplier! >= 0.85, `cold start schedulePace must stay >= 0.85, got ${String(snap9m.schedulePaceMultiplier)}`);
		assert.equal(snap9m.paceMultiplier, snap9m.studyPaceMultiplier, "cold start schedule prior must not drag down studyPace");
		assert.notEqual(snap9m.tier.id, "very_behind", "cold start must never trigger false red");
	});

	it("Arbiter #7: explicit Pause 14:00-17:00 uses pure wall-clock scheduleElapsed (360m -> 0.93x normal) while freezing activeMin/studyPace and open Szünet pill", () => {
		const pauseInterval = {
			startMs: localMs(2026, 6, 15, 14, 0),
			endMs: localMs(2026, 6, 15, 17, 0),
		};
		const { sessions, roadmap, persisted } = makeMorningBurstFixture({ pauses: [pauseInterval] });

		const snap1700 = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 17, 0),
			todayKey: TODAY,
			sessions,
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted,
		});
		assert.equal(snap1700.scheduleWindowMinutes, 690, "usableWindowMinutes must stay anchored to 22:30 bedtime");
		assert.equal(snap1700.scheduleElapsedMinutes, 360, "wall-clock scheduleElapsedMinutes must not subtract 3h pause");
		assert.equal(snap1700.schedulePaceMultiplier, 0.93);
		assert.equal(snap1700.paceMultiplier, 0.93);
		assert.equal(snap1700.tier.id, "normal");
		assert.equal(snap1700.activeMinutes, 111);
		assert.equal(snap1700.studyPaceMultiplier, 1.05);

		// Open pause still marks paused === true and shows Szünet pill
		const { persisted: openPersisted } = makeMorningBurstFixture({
			pauses: [{ startMs: localMs(2026, 6, 15, 14, 0), endMs: null }],
		});
		const snapOpen = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 16, 0),
			todayKey: TODAY,
			sessions,
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: openPersisted,
		});
		assert.equal(snapOpen.paused, true);
		assert.equal(snapOpen.pillLabel, `49% · ${MOMENTUM_PAUSED_LABEL}`);
	});

	it("Arbiter #8: heavy Flashcards/IO (neutralPauses + cardProgressTEU) keeps wall-clock scheduleElapsed (450m) while crediting todayProgressTEU and isolating studyPace", () => {
		const neutralPause = {
			startMs: localMs(2026, 6, 15, 13, 0),
			endMs: localMs(2026, 6, 15, 16, 0),
		};
		const { sessions, roadmap, persisted } = makeMorningBurstFixture({ pauses: [neutralPause] });

		const snapWithCards = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 18, 30),
			todayKey: TODAY,
			sessions,
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted,
			externalCardLoad: {
				imageOcclusion: {
					status: "ok",
					dueReviewCount: 0,
					dueNewCount: 0,
					totalDueToday: 0,
					totalCards: 30,
					warnings: [],
					reviewedTodayCount: 25,
					againTodayCount: 0,
				},
				flashcards: {
					status: "ok",
					dueReviewCount: 0,
					dueNewCount: 0,
					totalDueToday: 0,
					totalCards: 30,
					warnings: [],
					reviewedTodayCount: 20,
					againTodayCount: 0,
				},
				totalDueToday: 0,
				reviewedTodayCount: 45,
				againTodayCount: 0,
			},
		});
		// 11:00 -> 18:30 is pure wall-clock 450m (65% of 690m)
		assert.equal(snapWithCards.scheduleElapsedMinutes, 450);
		assert.equal(snapWithCards.scheduleElapsedPct, 65);
		// todayProgressTEU = 2.24 + 0.45 = 2.69 TEU (58% of 4.6) while studyPaceMultiplier still uses 2.24 TEU (1.05x)
		assert.equal(snapWithCards.todayProgressTEU, 2.69);
		assert.equal(snapWithCards.scheduleDonePct, 58);
		assert.equal(snapWithCards.studyPaceMultiplier, 1.05);
		assert.equal(snapWithCards.schedulePaceMultiplier, 0.9);
		assert.equal(snapWithCards.paceMultiplier, 0.9);
		assert.equal(snapWithCards.tier.id, "normal");
	});

	it("Arbiter #9: no active exam (!hasActiveExams) sets all schedule fields to null and uses pure studyPace", () => {
		const { sessions, persisted } = makeMorningBurstFixture();
		const snapNoExam = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 22, 0),
			todayKey: TODAY,
			sessions,
			roadmap: makeRoadmap({ todayIso: TODAY, exams: [] }),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted,
		});
		assert.equal(snapNoExam.hasActiveExams, false);
		assert.equal(snapNoExam.schedulePaceMultiplier, null);
		assert.equal(snapNoExam.scheduleElapsedPct, null);
		assert.equal(snapNoExam.scheduleDonePct, null);
		assert.equal(snapNoExam.scheduleWindowMinutes, null);
		assert.equal(snapNoExam.scheduleElapsedMinutes, null);
		assert.equal(snapNoExam.scheduleDayEndMs, null);
		assert.equal(snapNoExam.paceMultiplier, snapNoExam.studyPaceMultiplier);
	});

	it("Dual-clock projectLiveMomentum: advances schedule clock when !isActive & past 10m without inflating activeMinutes/focus, and freezes on isNeutralRoute/paused/isOvercharged", () => {
		const { sessions, roadmap, persisted } = makeMorningBurstFixture();
		const snap1400 = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 14, 0),
			todayKey: TODAY,
			sessions,
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted,
		});
		assert.equal(snap1400.paceMultiplier, 1.05);
		assert.equal(snap1400.activeMinutes, 111);

		// Away from 14:00 until 20:30 (+390m, way past 10m MOMENTUM_IDLE_GAP_MS!)
		const projAway2030 = projectLiveMomentum(snap1400, localMs(2026, 6, 15, 20, 30), {
			isActive: false,
			isAiThinking: false,
			isNeutralRoute: false,
		});
		assert.equal(projAway2030.activeMinutes, 111, "activeMinutes must NOT inflate while away");
		assert.equal(projAway2030.focus.currentFocusBlockMinutes, snap1400.focus.currentFocusBlockMinutes);
		assert.equal(projAway2030.focus.longestFocusBlockMinutes, snap1400.focus.longestFocusBlockMinutes);
		assert.equal(projAway2030.studyPaceMultiplier, 1.05, "studyPaceMultiplier must remain anchored while away");
		assert.equal(projAway2030.scheduleElapsedMinutes, 570);
		assert.equal(projAway2030.scheduleElapsedPct, 83);
		assert.equal(projAway2030.paceMultiplier, 0.59, "schedule clock must drop paceMultiplier to 0.59x while away");
		assert.equal(projAway2030.tier.id, "very_behind");

		// Neutral route (Flashcards/IO) while !isActive: both clocks frozen -> returns exact same snapshot reference
		const projNeutral = projectLiveMomentum(snap1400, localMs(2026, 6, 15, 20, 30), {
			isActive: false,
			isNeutralRoute: true,
		});
		assert.equal(projNeutral, snap1400, "neutral route must freeze schedule clock and return same snapshot ref");

		// Paused snapshot: frozen
		const pausedSnap: MomentumSnapshot = { ...snap1400, paused: true };
		assert.equal(
			projectLiveMomentum(pausedSnap, localMs(2026, 6, 15, 20, 30), { isActive: false }),
			pausedSnap,
		);

		// Overcharged snapshot while away: schedule clock frozen -> returns same snapshot ref
		const overchargedSnap: MomentumSnapshot = { ...snap1400, isOvercharged: true, todayProgressPct: 105 };
		assert.equal(
			projectLiveMomentum(overchargedSnap, localMs(2026, 6, 15, 20, 30), { isActive: false }),
			overchargedSnap,
		);

		// Clamps projection at scheduleDayEndMs (next day 04:00)
		const projPastRollover = projectLiveMomentum(snap1400, localMs(2026, 6, 18, 12, 0), { isActive: false });
		assert.equal(
			projPastRollover.scheduleElapsedMinutes,
			snap1400.scheduleElapsedMinutes! + (snap1400.scheduleDayEndMs! - snap1400.computedAtMs) / 60_000,
		);

		// Snapshot already at or past scheduleDayEndMs while away: returns exact same reference (0 alloc, 0 drift)
		const dayEndMs = snap1400.scheduleDayEndMs!;
		const snapAtDayEnd: MomentumSnapshot = { ...snap1400, computedAtMs: dayEndMs };
		assert.equal(
			projectLiveMomentum(snapAtDayEnd, dayEndMs + 5 * 60_000, { isActive: false }),
			snapAtDayEnd,
			"snapshot at scheduleDayEndMs while away must return exact same reference",
		);
		const snapPastDayEnd: MomentumSnapshot = { ...snap1400, computedAtMs: dayEndMs + 60_000 };
		assert.equal(
			projectLiveMomentum(snapPastDayEnd, dayEndMs + 10 * 60_000, { isActive: false }),
			snapPastDayEnd,
			"snapshot past scheduleDayEndMs while away must return exact same reference",
		);

		// Non-finite scheduleWindowMinutes / scheduleElapsedMinutes while away: returns snapshot safely with zero NaN propagation
		const nanWindowSnap: MomentumSnapshot = { ...snap1400, scheduleWindowMinutes: Number.NaN };
		assert.equal(
			projectLiveMomentum(nanWindowSnap, localMs(2026, 6, 15, 20, 30), { isActive: false }),
			nanWindowSnap,
			"NaN scheduleWindowMinutes must return snapshot safely",
		);
		const infWindowSnap: MomentumSnapshot = { ...snap1400, scheduleWindowMinutes: Number.POSITIVE_INFINITY };
		assert.equal(
			projectLiveMomentum(infWindowSnap, localMs(2026, 6, 15, 20, 30), { isActive: false }),
			infWindowSnap,
			"Infinity scheduleWindowMinutes must return snapshot safely",
		);
		const nanElapsedSnap: MomentumSnapshot = { ...snap1400, scheduleElapsedMinutes: Number.NaN };
		assert.equal(
			projectLiveMomentum(nanElapsedSnap, localMs(2026, 6, 15, 20, 30), { isActive: false }),
			nanElapsedSnap,
			"NaN scheduleElapsedMinutes must return snapshot safely",
		);
	});

	it("resetAtMs isolates firstActivityMs: pre-reset morning session is ignored and schedule window anchors at post-reset activity", () => {
		const morning09 = localMs(2026, 6, 15, 9, 0);
		const reset15 = localMs(2026, 6, 15, 15, 0);
		const postReset16 = localMs(2026, 6, 15, 16, 0);
		const now17 = localMs(2026, 6, 15, 17, 0);

		const morningSession: MomentumSessionInput = {
			chatId: "chat-pre-reset",
			kind: "teach",
			messages: makeTeachingMessages(morning09, [
				{ kind: "probe_skip", offsetMin: 0 },
				{ kind: "user", offsetMin: 0, text: "Reggeli blokk" },
				{ kind: "check_quiz", offsetMin: 5, correct: true },
				{ kind: "assistant", offsetMin: 10, text: "Rendben." },
			]),
		};
		const afternoonSession: MomentumSessionInput = {
			chatId: "chat-post-reset",
			kind: "teach",
			messages: makeTeachingMessages(postReset16, [
				{ kind: "probe_skip", offsetMin: 0 },
				{ kind: "user", offsetMin: 0, text: "Délutáni újraindított blokk" },
				{ kind: "check_quiz", offsetMin: 8, correct: true },
				{ kind: "check_quiz", offsetMin: 16, correct: true },
				{ kind: "check_quiz", offsetMin: 24, correct: true },
				{ kind: "assistant", offsetMin: 30, text: "Kész." },
			]),
		};

		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 10, bufferDays: 0, totalWorkTEU: 46, remainingWorkTEU: 46 }],
		});

		const snap = computeMomentumSnapshot({
			nowMs: now17,
			todayKey: TODAY,
			sessions: [morningSession, afternoonSession],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: TODAY,
				pauses: [],
				resetAtMs: reset15,
				dailyMinutesBudget: 240,
			},
		});

		// Schedule must anchor at 16:00 (post-reset), NOT 09:00 (pre-reset)!
		// 16:00 -> 17:00 = 60m elapsed (NOT 480m from 09:00); 16:00 -> 22:30 = 390m window (NOT 810m from 09:00).
		assert.equal(snap.scheduleElapsedMinutes, 60, "pre-reset 09:00 session must not pollute scheduleElapsedMinutes");
		assert.equal(snap.scheduleWindowMinutes, 390, "schedule window must anchor at 16:00 post-reset activity (390m to 22:30)");
	});

	it("Deterministic property-based invariants (500 seeded Mulberry32 cases across all hours 04:00..03:59)", () => {
		const rng = makeRng(0x53504545); // "SPEE"
		const dayStart = localMs(2026, 6, 15, 4, 0);
		const dayEnd = localMs(2026, 6, 16, 4, 0);
		const CASES = 500;

		let constrainedCases = 0;
		let overchargedCases = 0;
		let nightOwlContinuousCases = 0;

		for (let i = 0; i < CASES; i += 1) {
			// Fuzz firstActivityMs across full 24h study day [04:00 .. 03:59 next day]
			const startOffsetMin = Math.floor(rng() * (24 * 60 - 15));
			const firstMs = dayStart + startOffsetMin * 60_000;
			const maxRemainingMin = Math.max(1, Math.floor((dayEnd - firstMs) / 60_000));
			const elapsedTotalMin = Math.min(maxRemainingMin, 1 + Math.floor(rng() * Math.min(720, maxRemainingMin)));
			const nowMs = firstMs + elapsedTotalMin * 60_000;

			// Fuzz exam target & budget (including night-owl continuous study subset)
			const isContinuousOnTrack = i % 5 === 0 && elapsedTotalMin >= 15 && elapsedTotalMin <= 360;
			const daysUntilExam = 2 + Math.floor(rng() * 25);
			const dailyTargetTeu = Number((1.0 + rng() * 6.0).toFixed(2));
			const totalWorkTEU = Number((dailyTargetTeu * daysUntilExam * 1.4).toFixed(2));
			const remainingWorkTEU = Number((dailyTargetTeu * daysUntilExam).toFixed(2));
			const budgetMin = Math.max(60, Math.min(360, Math.round((dailyTargetTeu / (0.8 + rng() * 0.8)) * 60)));
			const hasExams = i % 17 !== 0;

			const roadmap = makeRoadmap({
				todayIso: TODAY,
				exams: hasExams
					? [{ daysUntilExam, bufferDays: 0, totalWorkTEU, remainingWorkTEU }]
					: [],
			});

			// Build pauses strictly inside [firstMs, nowMs]
			const pauses: Array<{ startMs: number; endMs: number }> = [];
			if (!isContinuousOnTrack && elapsedTotalMin > 30 && rng() < 0.45) {
				const pStart = firstMs + Math.floor(rng() * (elapsedTotalMin - 15)) * 60_000;
				const pDur = (5 + Math.floor(rng() * Math.min(180, Math.floor((nowMs - pStart) / 60_000)))) * 60_000;
				if (pDur > 0 && pStart + pDur <= nowMs) {
					pauses.push({ startMs: pStart, endMs: pStart + pDur });
				}
			}

			// Build session activity
			const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
			if (isContinuousOnTrack) {
				// Continuous active work from firstMs to nowMs at >= 1.00x baselineVelocity
				const estBaseline = Math.min(1.8, Math.max(0.5, dailyTargetTeu / (budgetMin / 60)));
				const neededTeu = estBaseline * (elapsedTotalMin / 60) * 1.05;
				const checksNeeded = Math.max(1, Math.ceil(neededTeu / 0.12));
				const steps = Math.max(checksNeeded, Math.ceil(elapsedTotalMin / 8));
				for (let s = 0; s < steps; s += 1) {
					const offsetMin = Math.min(elapsedTotalMin, Math.round(((s + 1) / steps) * elapsedTotalMin));
					if (s < checksNeeded) {
						evs.push({ kind: "check_quiz", offsetMin, correct: true });
					} else {
						evs.push({ kind: "assistant", offsetMin, text: "ok" });
					}
				}
			} else {
				const activeSpan = Math.max(1, Math.min(elapsedTotalMin, Math.floor(rng() * Math.min(240, elapsedTotalMin))));
				const quizCount = 1 + Math.floor(rng() * 35);
				const steps = Math.min(60, Math.max(2, Math.ceil(activeSpan / 8)));
				for (let s = 0; s < steps; s += 1) {
					const offsetMin = Math.min(activeSpan, Math.round((s / steps) * activeSpan));
					evs.push(s % 2 === 0 ? { kind: "user", offsetMin } : { kind: "assistant", offsetMin });
				}
				for (let q = 0; q < quizCount; q += 1) {
					const offsetMin = Math.min(activeSpan, Math.floor((q / quizCount) * activeSpan));
					evs.push({ kind: "check_quiz", offsetMin, correct: rng() > 0.25 });
				}
			}

			const snap = computeMomentumSnapshot({
				nowMs,
				todayKey: TODAY,
				sessions: [{ chatId: `fuzz-${i}`, kind: "teach", messages: makeTeachingMessages(firstMs, evs) }],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
				persisted: { studyDay: TODAY, pauses, dailyMinutesBudget: budgetMin },
			});

			// Invariant 1: bounded finite paceMultiplier in [0, 3.0]
			assert.equal(Number.isFinite(snap.paceMultiplier), true, `case ${i}: paceMultiplier finite`);
			assert.ok(snap.paceMultiplier >= 0 && snap.paceMultiplier <= 3.0, `case ${i}: paceMultiplier in [0,3.0], got ${snap.paceMultiplier}`);
			assert.equal(Number.isFinite(snap.studyPaceMultiplier), true, `case ${i}: studyPaceMultiplier finite`);

			// Invariant 2: min(studyPace, schedulePace) when active exam & not warmup & not overcharged
			if (snap.hasActiveExams && !snap.isWarmup && !snap.isOvercharged) {
				assert.ok(typeof snap.schedulePaceMultiplier === "number", `case ${i}: schedulePaceMultiplier must be number`);
				assert.ok(
					snap.paceMultiplier <= snap.studyPaceMultiplier! + 1e-9,
					`case ${i}: pace (${snap.paceMultiplier}) <= studyPace (${snap.studyPaceMultiplier})`,
				);
				assert.ok(
					snap.paceMultiplier <= snap.schedulePaceMultiplier! + 1e-9,
					`case ${i}: pace (${snap.paceMultiplier}) <= schedulePace (${snap.schedulePaceMultiplier})`,
				);
				if (snap.studyPaceMultiplier! - snap.paceMultiplier >= 0.03) {
					constrainedCases += 1;
				}
			}

			// Invariant 3: overcharged NEVER penalized by schedule
			if (snap.isOvercharged) {
				overchargedCases += 1;
				assert.equal(
					snap.paceMultiplier,
					snap.studyPaceMultiplier,
					`case ${i}: overcharged must equal studyPaceMultiplier`,
				);
			}

			// Invariant 4: continuous >= 1.00x study from firstActivityMs with 0 idle (and target/baseline <= 10h) -> schedulePace >= 0.99
			if (
				isContinuousOnTrack &&
				snap.hasActiveExams &&
				!snap.isWarmup &&
				snap.todayTargetTEU / Math.max(0.1, snap.baselineVelocity) <= 10
			) {
				nightOwlContinuousCases += 1;
				assert.ok(
					snap.schedulePaceMultiplier! >= 0.99,
					`case ${i} (startOffset=${startOffsetMin}m, elapsed=${elapsedTotalMin}m): continuous >=1.0x must have schedulePace >= 0.99, got ${snap.schedulePaceMultiplier}`,
				);
			}

			// Invariant 5: monotonicity — increasing unpausedElapsed monotonically non-increases schedulePace
			const wMin = Math.max(60, 240 + Math.floor(rng() * 500));
			const e1 = Math.floor(rng() * wMin);
			const e2 = e1 + Math.floor(rng() * (wMin - e1 + 60));
			const p1 = computeSchedulePace(snap.todayProgressTEU, snap.todayTargetTEU, e1, wMin).schedulePace;
			const p2 = computeSchedulePace(snap.todayProgressTEU, snap.todayTargetTEU, e2, wMin).schedulePace;
			assert.ok(p2 <= p1 + 1e-9, `case ${i}: schedulePace must be monotonically non-increasing (${e1}m->${p1}, ${e2}m->${p2})`);
		}

		assert.ok(constrainedCases >= 20, `expected >= 20 schedule-constrained cases, got ${constrainedCases}`);
		assert.ok(overchargedCases >= 10, `expected >= 10 overcharged cases, got ${overchargedCases}`);
		assert.ok(nightOwlContinuousCases >= 40, `expected >= 40 continuous night-owl/day cases, got ${nightOwlContinuousCases}`);
	});

	it("Compiled dist/backend.cjs E2E canary: 11:00-13:00 burst (~49%) stays Gyorsított ↑ at 14:00 and drops to Nagyon húzz bele! at 20:30", async () => {
		const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
		const distBackendPath = path.join(projectRoot, "dist", "backend.cjs");
		assert.equal(fs.existsSync(distBackendPath), true, "dist/backend.cjs missing — run npm run build first");

		const require = createRequire(import.meta.url);
		delete require.cache[distBackendPath];
		const distMod = require(distBackendPath) as { activate?: (ctx: PluginBackendContext) => () => void };
		assert.equal(typeof distMod.activate, "function");

		const lhRoot = makeTempDir("ep-dist-dual-speedo-");
		const dataDir = path.join(lhRoot, "plugins", "exam-planner", "data");
		fs.mkdirSync(dataDir, { recursive: true });

		const createdIso = "2026-06-01T08:00:00.000Z";
		// 46 unstarted topics due in 10 study days -> ~4.6 TEU/day required!
		const topics: ExamPlannerState["topics"] = Array.from({ length: 46 }, (_, idx) => ({
			id: `t-${idx + 1}`,
			courseId: "course-phys",
			order: idx,
			title: `Fizika tétel ${idx + 1}`,
			status: "not_started" as const,
			confidence: 1 as const,
			notes: "",
			lastReviewedAt: null,
			linkedSessionIds: [],
			linkedNodeIds: [],
			createdAt: createdIso,
			updatedAt: createdIso,
		}));

		const initialState: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [
				{
					id: "course-phys",
					name: "Fizika",
					color: "#3b82f6",
					examDate: "2026-06-25", // 10 days after 2026-06-15, bufferDays=0 -> 10 study days
					bufferDays: 0,
					dailyTarget: 0,
					createdAt: createdIso,
					updatedAt: createdIso,
				},
			],
			topics,
			momentum: {
				studyDay: TODAY,
				pauses: [],
				dailyMinutesBudget: 240,
			},
		};
		fs.writeFileSync(path.join(dataDir, "exam-planner.json"), JSON.stringify(initialState, null, 2), "utf8");

		const start11 = localMs(2026, 6, 15, 11, 0);
		const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
		for (let i = 0; i < 8; i += 1) {
			evs.push({ kind: "user", offsetMin: i * 14, text: `Fizika blokk ${i + 1}` });
			evs.push({ kind: "check_quiz", offsetMin: i * 14 + 4, correct: true });
			evs.push({ kind: "check_quiz", offsetMin: i * 14 + 9, correct: true });
		}
		evs.push({ kind: "assistant", offsetMin: 111, text: "Szép haladás!" });

		const burstChatId = "chat-phys-morning";
		const burstChat: ChatRecord = {
			id: burstChatId,
			title: "Fizika délelőtti blokk",
			createdAt: new Date(start11).toISOString(),
			updatedAt: new Date(start11 + 111 * 60_000).toISOString(),
			kind: "teach",
			messages: makeTeachingMessages(start11, evs),
		} as unknown as ChatRecord;

		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();
		const backendCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.5.0", minAppVersion: "0.7.0" },
			directory: path.join(lhRoot, "plugins", "exam-planner"),
			dataDirectory: dataDir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: lhRoot,
				listSessions: () => [
					{
						id: burstChatId,
						title: burstChat.title,
						kind: "teach",
						createdAt: burstChat.createdAt,
						updatedAt: burstChat.updatedAt,
						messageCount: burstChat.messages.length,
						phase: "teach",
						busy: false,
						compacting: false,
						pendingQuestion: false,
						pendingProblem: false,
					} as unknown as ChatListItem,
				],
				getSession: (id: string) => (id === burstChatId ? burstChat : null),
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
			},
			inference: {
				catalog: async () => ({
					models: [],
					defaults: null,
					rolePins: {},
					slots: { strong: null, cheap: null, vision: null },
					providers: [],
				}),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: {
				on: () => () => undefined,
				emit: () => undefined,
			},
		} as unknown as PluginBackendContext;

		const realDateNow = Date.now;
		let fakeNow = localMs(2026, 6, 15, 14, 0);
		Date.now = () => fakeNow;

		const dispose = distMod.activate!(backendCtx);
		try {
			// At 14:00 (1h after morning burst): still Gyorsított ↑
			const mom1400 = (await rpcHandlers.get("get-momentum")!({
				activeChatId: burstChatId,
				todayIso: TODAY,
			})) as MomentumSnapshot;
			assert.equal(mom1400.tier.fullLabel, "Gyorsított ↑");
			assert.ok(mom1400.studyPaceMultiplier! >= 1.01, `expected studyPace >= 1.01, got ${String(mom1400.studyPaceMultiplier)}`);
			assert.equal(mom1400.paceMultiplier, mom1400.studyPaceMultiplier);

			// At 20:30 (slacked all afternoon): drops to Nagyon húzz bele! with scheduleElapsedPct ~83 and studyPace preserved
			fakeNow = localMs(2026, 6, 15, 20, 30);
			const mom2030 = (await rpcHandlers.get("get-momentum")!({
				activeChatId: burstChatId,
				todayIso: TODAY,
			})) as MomentumSnapshot;
			assert.equal(mom2030.tier.id, "very_behind");
			assert.equal(mom2030.tier.fullLabel, "Nagyon húzz bele!");
			assert.ok(
				mom2030.scheduleElapsedPct !== null &&
					mom2030.scheduleElapsedPct !== undefined &&
					mom2030.scheduleElapsedPct >= 82 &&
					mom2030.scheduleElapsedPct <= 84,
				`expected scheduleElapsedPct ~83, got ${String(mom2030.scheduleElapsedPct)}`,
			);
			assert.ok(mom2030.studyPaceMultiplier! >= 1.0, `studyPace must stay >= 1.0, got ${String(mom2030.studyPaceMultiplier)}`);
			assert.ok(mom2030.paceMultiplier < 0.6, `expected paceMultiplier < 0.60 at 20:30, got ${mom2030.paceMultiplier}`);
		} finally {
			Date.now = realDateNow;
			dispose();
			abort.abort();
		}
	});
});

describe("EARS-04 (A2a): Backend MomentumSessionCache reuse & side-chats-changed invalidation", () => {
	it("caches getSession across repeated get-momentum calls and invalidates on side-chats-changed, turn-settled, and record-changed", async () => {
		const tmpDir = makeTempDir("momentum-backend-cache-");
		const TODAY = "2026-06-15";
		const t0 = localMs(2026, 6, 15, 10, 0);
		const updatedIso = new Date(t0 + 25 * 60_000).toISOString();
		const chatId = "chat-cache-live";

		let sideChats: Array<{ messages: Array<{ at: number }> }> = [];
		let getSessionCalls = 0;
		const eventListeners: Array<(ev: unknown) => void> = [];
		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();

		const sessionItem: ChatListItem = {
			id: chatId,
			title: "Cache live teach",
			createdAt: new Date(t0).toISOString(),
			updatedAt: updatedIso,
			kind: "teach",
			messageCount: 4,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		};

		const backendCtx = {
			manifest: {
				apiVersion: 1,
				id: "exam-planner",
				name: "Vizsgatervező",
				version: "2.0.0",
				minAppVersion: "0.7.0",
				main: "main.js",
				backend: "backend.cjs",
				styles: "styles.css",
			},
			directory: tmpDir,
			dataDirectory: tmpDir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: tmpDir,
				listSessions: () => [sessionItem],
				getSession: (id: string) => {
					getSessionCalls += 1;
					if (id !== chatId) return null;
					return {
						id: chatId,
						kind: "teach",
						updatedAt: updatedIso,
						messages: [
							{ role: "custom", customType: "probe-skipped", timestamp: t0 },
							{ role: "user", timestamp: t0 + 1 * 60_000, content: "Magyarázd el!" },
							{ role: "assistant", timestamp: t0 + 2 * 60_000, content: [{ type: "text", text: "Rendben." }] },
						],
						sideChats,
					} as unknown as ChatRecord;
				},
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
			},
			inference: {
				catalog: async () => ({
					models: [],
					defaults: null,
					rolePins: {},
					slots: { strong: null, cheap: null, vision: null },
					providers: [],
				}),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: {
				on: (fn: (ev: unknown) => void) => {
					eventListeners.push(fn);
					return () => {
						const idx = eventListeners.indexOf(fn);
						if (idx >= 0) eventListeners.splice(idx, 1);
					};
				},
				emit: () => undefined,
			},
		} as unknown as PluginBackendContext;

		const realDateNow = Date.now;
		Date.now = () => t0 + 30 * 60_000;
		const dispose = activateBackend(backendCtx);
		try {
			const getMomentum = rpcHandlers.get("get-momentum")!;
			const m1 = (await getMomentum({ activeChatId: chatId, todayIso: TODAY })) as MomentumSnapshot;
			assert.equal(getSessionCalls, 1, "first get-momentum populates MomentumSessionCache");
			assert.equal(m1.helperFriction.active, false);

			// Second get-momentum with identical session metadata MUST hit cache (0 extra getSession calls)
			const m2 = (await getMomentum({ activeChatId: chatId, todayIso: TODAY })) as MomentumSnapshot;
			assert.equal(getSessionCalls, 1, "second get-momentum must reuse cached slim session");
			assert.equal(m2.helperFriction.active, false);

			// Mutate sideChats in memory (without changing updatedAt/messageCount) + emit side-chats-changed
			sideChats = [{ messages: [{ at: t0 + 5 * 60_000 }, { at: t0 + 13 * 60_000 }, { at: t0 + 21 * 60_000 }] }];
			for (const l of eventListeners) l({ type: "side-chats-changed", chatId });

			const m3 = (await getMomentum({ activeChatId: chatId, todayIso: TODAY })) as MomentumSnapshot;
			assert.equal(getSessionCalls, 2, "side-chats-changed must invalidate MomentumSessionCache");
			assert.equal(m3.helperFriction.active, true, "reloaded sideChats must activate helperFriction");

			// turn-settled invalidates cache
			for (const l of eventListeners) l({ type: "turn-settled", chatId });
			await getMomentum({ activeChatId: chatId, todayIso: TODAY });
			assert.equal(getSessionCalls, 3, "turn-settled must invalidate MomentumSessionCache");

			// record-changed invalidates cache
			for (const l of eventListeners) l({ type: "record-changed", chatId });
			await getMomentum({ activeChatId: chatId, todayIso: TODAY });
			assert.equal(getSessionCalls, 4, "record-changed must invalidate MomentumSessionCache");
		} finally {
			Date.now = realDateNow;
			dispose();
			abort.abort();
		}
	});
});

describe("EARS-05b (A2b): update-momentum-state suppresses state-changed when disk unchanged, preserves C-03 emit on external edit", () => {
	it("emits 0 state-changed on unchanged disk during update-momentum-state, while emitting state-changed on external disk edit", async () => {
		const tmpDir = makeTempDir("momentum-no-cascade-");
		const TODAY = "2026-06-15";
		const t0 = localMs(2026, 6, 15, 11, 0);
		const emitted: Array<{ topic: string; data: unknown }> = [];
		const rpcHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abort = new AbortController();

		const backendCtx = {
			manifest: {
				apiVersion: 1,
				id: "exam-planner",
				name: "Vizsgatervező",
				version: "2.0.0",
				minAppVersion: "0.7.0",
				main: "main.js",
				backend: "backend.cjs",
				styles: "styles.css",
			},
			directory: tmpDir,
			dataDirectory: tmpDir,
			signal: abort.signal,
			cleanup: () => undefined,
			learning: {
				directory: tmpDir,
				listSessions: () => [],
				getSession: () => null,
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
			},
			inference: {
				catalog: async () => ({
					models: [],
					defaults: null,
					rolePins: {},
					slots: { strong: null, cheap: null, vision: null },
					providers: [],
				}),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => () => undefined,
			registerTools: () => () => undefined,
			handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
				rpcHandlers.set(name, fn);
				return () => rpcHandlers.delete(name);
			},
			events: {
				on: () => () => undefined,
				emit: (topic: string, data?: unknown) => {
					emitted.push({ topic, data });
				},
			},
		} as unknown as PluginBackendContext;

		const realDateNow = Date.now;
		Date.now = () => t0 + 10 * 60_000;
		const dispose = activateBackend(backendCtx);
		try {
			// Seed initial course so exam-planner.json exists on disk
			await rpcHandlers.get("save-course")!({
				name: "Fizika",
				color: "#2563eb",
				examDate: "2026-07-01",
				todayIso: TODAY,
			});

			const stateChangedBefore = emitted.filter((e) => e.topic === "state-changed").length;
			const momentumBefore = emitted.filter((e) => e.topic === "momentum-updated").length;

			const update = rpcHandlers.get("update-momentum-state")!;
			await update({ action: "set-sound", soundEnabled: true, todayIso: TODAY });
			await update({
				action: "record-away",
				awayIntervals: [{ startMs: t0 + 1 * 60_000, endMs: t0 + 2 * 60_000 }],
				todayIso: TODAY,
			});
			await update({
				action: "record-telemetry",
				batchId: "b-no-cascade-1",
				microGlances: [{ startMs: t0 + 3 * 60_000, endMs: t0 + 3 * 60_000 + 5_000 }],
				todayIso: TODAY,
			});

			assert.equal(
				emitted.filter((e) => e.topic === "state-changed").length,
				stateChangedBefore,
				"update-momentum-state with unchanged disk must emit 0 state-changed events",
			);
			assert.equal(
				emitted.filter((e) => e.topic === "momentum-updated").length,
				momentumBefore + 3,
				"update-momentum-state must still emit momentum-updated",
			);

			// C-03 external edit preservation: modify exam-planner.json externally -> next update-momentum-state MUST adopt & emit state-changed
			const statePath = path.join(tmpDir, "exam-planner.json");
			const onDisk = JSON.parse(fs.readFileSync(statePath, "utf8")) as ExamPlannerState;
			onDisk.courses[0]!.courseNotes = "EXTERNAL_EDIT_PRESERVED";
			fs.writeFileSync(statePath, JSON.stringify(onDisk, null, 2), "utf8");
			const future = new Date(Date.now() + 5000);
			fs.utimesSync(statePath, future, future);

			await update({
				action: "record-telemetry",
				batchId: "b-external-edit-2",
				microGlances: [{ startMs: t0 + 4 * 60_000, endMs: t0 + 4 * 60_000 + 5_000 }],
				todayIso: TODAY,
			});

			assert.equal(
				emitted.filter((e) => e.topic === "state-changed").length,
				stateChangedBefore + 1,
				"external disk edit must still emit state-changed via syncFromDisk",
			);
			const afterDisk = JSON.parse(fs.readFileSync(statePath, "utf8")) as ExamPlannerState;
			assert.equal(afterDisk.courses[0]!.courseNotes, "EXTERNAL_EDIT_PRESERVED");
		} finally {
			Date.now = realDateNow;
			dispose();
			abort.abort();
		}
	});
});

describe("Momentum Reset-Clock Fix: plan_init exclusion, warmup-symmetric per-cluster human check, warmup Clock-1 & excludedActiveMs", () => {
	const TODAY = "2026-06-15";

	it("EARS-1 & EARS-2: excludes plan_init and AI-only tool clusters in teach & practice; keeps only clusters with true human interaction", () => {
		const t0 = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 14, remainingWorkTEU: 7 }],
		});

		// 1. Teach session with ONLY post-probe AI setup / background tools (plan_init, read, grep, pdf_search, web_search, show_image, list_sessions, exam_planner_get_context)
		const aiOnlyTeach: MomentumSessionInput = {
			chatId: "teach-ai-only",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{
					role: "assistant",
					timestamp: t0 + 1 * 60_000,
					content: [{ type: "toolCall", id: "c-plan", name: "plan_init", arguments: { title: "Terv" } }],
				},
				{ role: "toolResult", toolCallId: "c-plan", toolName: "plan_init", timestamp: t0 + 2 * 60_000, isError: false },
				{
					role: "assistant",
					timestamp: t0 + 3 * 60_000,
					content: [
						{ type: "toolCall", id: "c-read", name: "read", arguments: { path: "notes.md" } },
						{ type: "toolCall", id: "c-grep", name: "grep", arguments: { q: "x" } },
						{ type: "toolCall", id: "c-pdf", name: "pdf_search", arguments: {} },
						{ type: "toolCall", id: "c-web", name: "web_search", arguments: {} },
						{ type: "toolCall", id: "c-img", name: "show_image", arguments: {} },
						{ type: "toolCall", id: "c-ls", name: "list_sessions", arguments: {} },
						{ type: "toolCall", id: "c-ep", name: "exam_planner_get_context", arguments: {} },
					],
				},
				{ role: "toolResult", toolCallId: "c-read", toolName: "read", timestamp: t0 + 4 * 60_000, isError: false },
				{ role: "toolResult", toolCallId: "c-grep", toolName: "grep", timestamp: t0 + 4.5 * 60_000, isError: false },
				{ role: "toolResult", toolCallId: "c-pdf", toolName: "pdf_search", timestamp: t0 + 5 * 60_000, isError: false },
				{ role: "toolResult", toolCallId: "c-web", toolName: "web_search", timestamp: t0 + 5.5 * 60_000, isError: false },
				{ role: "toolResult", toolCallId: "c-img", toolName: "show_image", timestamp: t0 + 6 * 60_000, isError: false },
				{ role: "toolResult", toolCallId: "c-ls", toolName: "list_sessions", timestamp: t0 + 6.5 * 60_000, isError: false },
				{ role: "toolResult", toolCallId: "c-ep", toolName: "exam_planner_get_context", timestamp: t0 + 7 * 60_000, isError: false },
				{ role: "user", content: "   \n\t  ", timestamp: t0 + 7.5 * 60_000 }, // empty user content is NOT substantive
				{
					role: "toolResult",
					toolCallId: "c-q-err",
					toolName: "quiz",
					timestamp: t0 + 8 * 60_000,
					isError: true,
					details: { kind: "quiz" },
				},
				{
					role: "toolResult",
					toolCallId: "c-q-dis",
					toolName: "quiz",
					timestamp: t0 + 8.5 * 60_000,
					isError: false,
					details: { kind: "quiz", dismissed: true },
				},
			],
		};

		assert.equal(computeMomentumActiveMs(aiOnlyTeach, TODAY), 0, "AI-only teach setup/tools/empty-user/error-or-dismissed-quiz must yield 0 active ms");
		const aiOnlySnap = computeMomentumSnapshot({
			nowMs: t0 + 10 * 60_000,
			todayKey: TODAY,
			sessions: [aiOnlyTeach],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(aiOnlySnap.activeMinutes, 0);
		assert.equal(aiOnlySnap.isWarmup, true);
		assert.equal(aiOnlySnap.focus.currentFocusBlockMinutes, 0);

		// 2. Practice session with ONLY problem / read / error conclude / dismissed conclude / invalid outcome conclude -> 0 active ms
		const aiOnlyPractice: MomentumSessionInput = {
			chatId: "practice-ai-only",
			kind: "practice",
			messages: [
				{
					role: "assistant",
					timestamp: t0,
					content: [{ type: "toolCall", id: "p-prob", name: "problem", arguments: { prompt: "Q1" } }],
				},
				{ role: "toolResult", toolCallId: "p-prob", toolName: "problem", timestamp: t0 + 2 * 60_000, isError: false },
				{
					role: "assistant",
					timestamp: t0 + 3 * 60_000,
					content: [
						{ type: "toolCall", id: "p-bad-conclude", name: "conclude", arguments: { outcome: "invalid_outcome" } },
						{ type: "toolCall", id: "p-err-conclude", name: "conclude", arguments: { outcome: "solved" } },
						{ type: "toolCall", id: "p-dis-conclude", name: "conclude", arguments: { outcome: "solved" } },
					],
				},
				{ role: "toolResult", toolCallId: "p-bad-conclude", toolName: "conclude", timestamp: t0 + 4 * 60_000, isError: false },
				{ role: "toolResult", toolCallId: "p-err-conclude", toolName: "conclude", timestamp: t0 + 5 * 60_000, isError: true },
				{
					role: "toolResult",
					toolCallId: "p-dis-conclude",
					toolName: "conclude",
					timestamp: t0 + 6 * 60_000,
					isError: false,
					details: { dismissed: true },
				},
			],
		};
		assert.equal(computeMomentumActiveMs(aiOnlyPractice, TODAY), 0, "practice session without valid human interaction must yield 0 active ms");

		// 3. Practice session with valid conclude (toolName resolved via toolCallsById when omitted on toolResult) -> counted!
		const validPracticeConclude: MomentumSessionInput = {
			chatId: "practice-valid-conclude",
			kind: "practice",
			messages: [
				{
					role: "assistant",
					timestamp: t0,
					content: [{ type: "toolCall", id: "p-ok", name: "conclude", arguments: { outcome: "solved" } }],
				},
				{ role: "toolResult", toolCallId: "p-ok", timestamp: t0 + 4 * 60_000, isError: false },
			],
		};
		assert.equal(computeMomentumActiveMs(validPracticeConclude, TODAY), 4 * 60_000);

		// 4. Practice session with human custom type (practice-thinking) -> counted!
		const validPracticeCustom: MomentumSessionInput = {
			chatId: "practice-custom",
			kind: "practice",
			messages: [
				{ role: "assistant", timestamp: t0, content: [{ type: "text", text: "Solve this" }] },
				{ role: "custom", customType: "practice-thinking", timestamp: t0 + 3 * 60_000 },
			],
		};
		assert.equal(computeMomentumActiveMs(validPracticeCustom, TODAY), 3 * 60_000);

		// 5. Per-cluster isolation:
		//    Cluster A (10:00..10:04): AI-only plan_init + read (NO human)
		//    15-minute gap (> 10m idle threshold)
		//    Cluster B (10:19..10:25): human user + assistant + quiz (6 min)
		//    15-minute gap (> 10m idle threshold)
		//    Cluster C (10:40..10:45): AI-only grep/read burst (NO human)
		const multiClusterTeach: MomentumSessionInput = {
			chatId: "teach-clusters",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				// Cluster A: AI-only 10:00..10:04
				{
					role: "assistant",
					timestamp: t0,
					content: [{ type: "toolCall", id: "a-plan", name: "plan_init", arguments: {} }],
				},
				{ role: "toolResult", toolCallId: "a-plan", toolName: "plan_init", timestamp: t0 + 1 * 60_000, isError: false },
				{
					role: "assistant",
					timestamp: t0 + 2 * 60_000,
					content: [{ type: "toolCall", id: "a-read", name: "read", arguments: {} }],
				},
				{ role: "toolResult", toolCallId: "a-read", toolName: "read", timestamp: t0 + 4 * 60_000, isError: false },
				// Cluster B: human 10:19..10:25 (6m)
				{ role: "user", content: "Kezdjük az első tételt!", timestamp: t0 + 19 * 60_000 },
				{
					role: "assistant",
					timestamp: t0 + 21 * 60_000,
					content: [{ type: "toolCall", id: "b-exp", name: "explain", arguments: {} }],
				},
				{
					role: "toolResult",
					toolCallId: "b-exp",
					toolName: "explain",
					timestamp: t0 + 25 * 60_000,
					isError: false,
					details: { kind: "explain" },
				},
				// Cluster C: AI-only 10:40..10:45
				{
					role: "assistant",
					timestamp: t0 + 40 * 60_000,
					content: [{ type: "toolCall", id: "c-g", name: "grep", arguments: {} }],
				},
				{ role: "toolResult", toolCallId: "c-g", toolName: "grep", timestamp: t0 + 45 * 60_000, isError: false },
			],
		};

		assert.equal(computeMomentumActiveMs(multiClusterTeach, TODAY), 6 * 60_000, "Only human Cluster B (6m) must count; AI-only Clusters A & C must be dropped");
		const clusterSnap = computeMomentumSnapshot({
			nowMs: t0 + 49 * 60_000, // 10:49 -> 30m after Cluster B start (10:19), NOT 49m after Cluster A (10:00)
			todayKey: TODAY,
			sessions: [multiClusterTeach],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(clusterSnap.activeMinutes, 6);
		assert.equal(clusterSnap.scheduleElapsedMinutes, 30, "firstActivityMs must anchor to Cluster B (10:19), never AI-only Cluster A (10:00)");
	});

	it("EARS-3: projectLiveMomentum advances Clock 1 during warmup while freezing pace/schedule/tier, and subtracts excludedActiveMs from Clock 1 only", () => {
		const t0 = localMs(2026, 6, 15, 11, 0);
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 14, remainingWorkTEU: 7 }],
		});

		// Fresh post-reset warmup snapshot (0 active min, 0 focus)
		const warmupSnap = computeMomentumSnapshot({
			nowMs: t0,
			todayKey: TODAY,
			sessions: [],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
			persisted: { studyDay: TODAY, pauses: [], resetAtMs: t0 },
		});
		assert.equal(warmupSnap.isWarmup, true);
		assert.equal(warmupSnap.activeMinutes, 0);
		assert.equal(warmupSnap.focus.currentFocusBlockMinutes, 0);

		// Active during warmup (+4m): Clock 1 advances; pace/tier/pill/todayPct/schedule/isWarmup untouched
		const w4 = projectLiveMomentum(warmupSnap, t0 + 4 * 60_000, { isActive: true, isAiThinking: false });
		assert.equal(w4.activeMinutes, 4);
		assert.equal(w4.focus.currentFocusBlockMinutes, 4);
		assert.equal(w4.focus.longestFocusBlockMinutes, 4);
		assert.equal(w4.isWarmup, true);
		assert.equal(w4.paceMultiplier, warmupSnap.paceMultiplier);
		assert.equal(w4.pacePct, warmupSnap.pacePct);
		assert.equal(w4.tier, warmupSnap.tier);
		assert.equal(w4.pillLabel, warmupSnap.pillLabel);
		assert.equal(w4.todayProgressPct, warmupSnap.todayProgressPct);
		assert.equal(w4.scheduleElapsedMinutes, warmupSnap.scheduleElapsedMinutes);

		// 10m idle cap during warmup
		const w25 = projectLiveMomentum(warmupSnap, t0 + 25 * 60_000, { isActive: true, isAiThinking: false });
		assert.equal(w25.activeMinutes, 10);
		assert.equal(w25.focus.currentFocusBlockMinutes, 10);

		// excludedActiveMs subtracts inactive gap during warmup
		const wExcl = projectLiveMomentum(warmupSnap, t0 + 5 * 60_000, {
			isActive: true,
			isAiThinking: false,
			excludedActiveMs: 3 * 60_000,
		});
		assert.equal(wExcl.activeMinutes, 2);
		assert.equal(wExcl.focus.currentFocusBlockMinutes, 2);

		// excludedActiveMs >= elapsed -> unchanged -> exact same snapshot reference
		assert.equal(
			projectLiveMomentum(warmupSnap, t0 + 5 * 60_000, { isActive: true, excludedActiveMs: 6 * 60_000 }),
			warmupSnap,
		);
		// Non-finite / negative excludedActiveMs treated as 0
		assert.equal(
			projectLiveMomentum(warmupSnap, t0 + 3 * 60_000, { isActive: true, excludedActiveMs: Number.NaN }).activeMinutes,
			3,
		);
		assert.equal(
			projectLiveMomentum(warmupSnap, t0 + 3 * 60_000, { isActive: true, excludedActiveMs: -60_000 }).activeMinutes,
			3,
		);

		// Frozen warmup guards return exact same reference
		assert.equal(projectLiveMomentum(warmupSnap, t0 + 5 * 60_000, { isActive: false }), warmupSnap);
		assert.equal(projectLiveMomentum(warmupSnap, t0 + 5 * 60_000, { isAiThinking: true }), warmupSnap);
		assert.equal(projectLiveMomentum(warmupSnap, t0 + 5 * 60_000, { isNeutralRoute: true }), warmupSnap);
		const pausedWarmup = { ...warmupSnap, paused: true };
		assert.equal(projectLiveMomentum(pausedWarmup, t0 + 5 * 60_000, { isActive: true }), pausedWarmup);

		// Non-warmup: excludedActiveMs reduces Clock 1 ONLY; Clock 2 (schedule) still advances by full raw elapsed!
		const activeSnap = computeMomentumSnapshot({
			nowMs: t0 + 20 * 60_000,
			todayKey: TODAY,
			sessions: [
				{
					chatId: "nw-1",
					kind: "teach",
					messages: makeTeachingMessages(t0, [
						{ kind: "probe_skip", offsetMin: 0 },
						{ kind: "user", offsetMin: 2 },
						{ kind: "check_quiz", offsetMin: 10, correct: true },
						{ kind: "user", offsetMin: 15 },
					]),
				},
			],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(activeSnap.isWarmup, false);
		const projExcl = projectLiveMomentum(activeSnap, activeSnap.computedAtMs + 5 * 60_000, {
			isActive: true,
			isAiThinking: false,
			excludedActiveMs: 3 * 60_000,
		});
		assert.equal(projExcl.activeMinutes, Number((activeSnap.activeMinutes + 2).toFixed(2)), "Clock 1 must exclude 3m away gap and add only 2m");
		assert.equal(
			projExcl.focus.currentFocusBlockMinutes,
			Number((activeSnap.focus.currentFocusBlockMinutes + 2).toFixed(2)),
		);
		assert.equal(
			projExcl.scheduleElapsedMinutes,
			Number((activeSnap.scheduleElapsedMinutes! + 5).toFixed(2)),
			"Clock 2 (schedule) must still advance by full raw 5m despite excludedActiveMs",
		);
	});
});

describe("Momentum Part 2: Away-bridged spans + post-probe predict & ask_user_question (EARS-A..D)", () => {
	const TODAY = "2026-06-15";

	it("EARS-A: preserves away-bridged spans whose on-screen duration <= 10m and splits focus blocks accurately", () => {
		const t0 = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 14, remainingWorkTEU: 7 }],
		});

		// Case 1: 11m span [0..11m] with 7m away [2.3m..9.3m] -> 2.3m before + 1.7m after = 4m active, cur=1.7, best=2.3
		const away1 = { startMs: t0 + 2.3 * 60_000, endMs: t0 + 9.3 * 60_000 };
		const sess1: MomentumSessionInput = {
			chatId: "away-bridge-1",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{ role: "user", content: "Első kérdés", timestamp: t0 },
				{ role: "assistant", content: [{ type: "text", text: "Válasz" }], timestamp: t0 + 11 * 60_000 },
			],
		};
		assert.equal(computeMomentumActiveMs(sess1, TODAY, { mergedAway: [away1] }), 4 * 60_000);
		const snap1 = computeMomentumSnapshot({
			nowMs: t0 + 11 * 60_000,
			todayKey: TODAY,
			sessions: [sess1],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
			persisted: { studyDay: TODAY, pauses: [], awayIntervals: [away1] },
		});
		assert.equal(snap1.activeMinutes, 4);
		assert.equal(snap1.focus.currentFocusBlockMinutes, 1.7);
		assert.equal(snap1.focus.longestFocusBlockMinutes, 2.3);

		// Case 2: 1m + 45m away + 2m (total 48m span [0..48m], away [1m..46m]) -> activeMinutes=3, cur=2, best=2
		const away2 = { startMs: t0 + 1 * 60_000, endMs: t0 + 46 * 60_000 };
		const sess2: MomentumSessionInput = {
			chatId: "away-bridge-2",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{ role: "user", content: "Start", timestamp: t0 },
				{ role: "assistant", content: [{ type: "text", text: "Back" }], timestamp: t0 + 48 * 60_000 },
			],
		};
		assert.equal(computeMomentumActiveMs(sess2, TODAY, { mergedAway: [away2] }), 3 * 60_000);
		const snap2 = computeMomentumSnapshot({
			nowMs: t0 + 48 * 60_000,
			todayKey: TODAY,
			sessions: [sess2],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
			persisted: { studyDay: TODAY, pauses: [], awayIntervals: [away2] },
		});
		assert.equal(snap2.activeMinutes, 3);
		assert.equal(snap2.focus.currentFocusBlockMinutes, 2);
		assert.equal(snap2.focus.longestFocusBlockMinutes, 2);
	});

	it("EARS-B: drops >10m unfocused-free idle, prevents pause+away double-subtraction, and prevents 100%-away ghost spans/firstActivityMs anchoring", () => {
		const t0 = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 14, remainingWorkTEU: 7 }],
		});

		// 1. 11m pure idle (no pause, no away) -> dropped (0)
		const idleSess: MomentumSessionInput = {
			chatId: "pure-idle",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{ role: "user", content: "Ping", timestamp: t0 },
				{ role: "assistant", content: [{ type: "text", text: "Late" }], timestamp: t0 + 11 * 60_000 },
			],
		};
		assert.equal(computeMomentumActiveMs(idleSess, TODAY), 0);

		// 2. Overlapping pause [1m..4m] + away [2m..15m] inside 15m span [0..15m] -> unpaused=12m (>10m!), union [1m..15m]=14m, onScreen=1m (0 double-subtraction!)
		const overlapSess: MomentumSessionInput = {
			chatId: "pause-away-overlap",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{ role: "user", content: "Start", timestamp: t0 },
				{ role: "assistant", content: [{ type: "text", text: "End" }], timestamp: t0 + 15 * 60_000 },
			],
		};
		const pauseInt = { startMs: t0 + 1 * 60_000, endMs: t0 + 4 * 60_000 };
		const awayInt = { startMs: t0 + 2 * 60_000, endMs: t0 + 15 * 60_000 };
		assert.equal(
			computeMomentumActiveMs(overlapSess, TODAY, { mergedPauses: [pauseInt], mergedAway: [awayInt] }),
			1 * 60_000,
			"overlapping pause + away union must leave exactly 1m on-screen with 0 double-subtraction",
		);
		const overlapSnap = computeMomentumSnapshot({
			nowMs: t0 + 15 * 60_000,
			todayKey: TODAY,
			sessions: [overlapSess],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
			persisted: { studyDay: TODAY, pauses: [pauseInt], awayIntervals: [awayInt] },
		});
		assert.equal(overlapSnap.activeMinutes, 1);

		// 3. 100%-away span [0..5m] covered fully by away [0..5m] -> NO ghost span & NO firstActivityMs anchor!
		const ghostSess: MomentumSessionInput = {
			chatId: "ghost-away",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{ role: "assistant", content: [{ type: "text", text: "Auto" }], timestamp: t0 },
				{ role: "assistant", content: [{ type: "text", text: "Auto2" }], timestamp: t0 + 5 * 60_000 },
				// Real study cluster at 10:20..10:25
				{ role: "user", content: "Valódi tanulás", timestamp: t0 + 20 * 60_000 },
				{ role: "assistant", content: [{ type: "text", text: "Válasz" }], timestamp: t0 + 25 * 60_000 },
			],
		};
		const fullAway = { startMs: t0, endMs: t0 + 5 * 60_000 };
		assert.equal(computeMomentumActiveMs(ghostSess, TODAY, { mergedAway: [fullAway] }), 5 * 60_000);
		const ghostSnap = computeMomentumSnapshot({
			nowMs: t0 + 30 * 60_000, // 10:30 -> 10m after 10:20 real start (NOT 30m after 10:00 away-only span!)
			todayKey: TODAY,
			sessions: [ghostSess],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
			persisted: { studyDay: TODAY, pauses: [], awayIntervals: [fullAway] },
		});
		assert.equal(ghostSnap.activeMinutes, 5);
		assert.equal(ghostSnap.scheduleElapsedMinutes, 10, "100%-away span must never anchor firstActivityMs");

		// Even if a human message falls inside a 100%-away span, onScreen===0 emits NO ghost span
		const pureAwayHuman: MomentumSessionInput = {
			chatId: "ghost-away-only",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{ role: "user", content: "Quick", timestamp: t0 },
				{ role: "assistant", content: [{ type: "text", text: "Reply" }], timestamp: t0 + 4 * 60_000 },
			],
		};
		assert.equal(
			computeMomentumActiveMs(pureAwayHuman, TODAY, { mergedAway: [{ startMs: t0, endMs: t0 + 4 * 60_000 }] }),
			0,
		);
	});

	it("EARS-C: post-probe quiz(predict) & explain(predict) preserve spans, exit warmup, award +0.04 TEU (0.35 cap), leave checks/streak/friction untouched; dismissed/error/pending/probe remain excluded", () => {
		const t0 = localMs(2026, 6, 15, 11, 0);
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 14, remainingWorkTEU: 7 }],
		});

		// 1. Post-probe quiz(predict) with quoted '"predict"' and correct: false -> active span + exit warmup + +0.04 TEU, 0 checks, accuracy 1.0
		const predictFalseSess: MomentumSessionInput = {
			chatId: "pred-false",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{
					role: "assistant",
					timestamp: t0 + 1 * 60_000,
					content: [{ type: "toolCall", id: "pf-1", name: "quiz", arguments: { type: '"predict"' } }],
				},
				{
					role: "toolResult",
					toolCallId: "pf-1",
					toolName: "quiz",
					timestamp: t0 + 4 * 60_000,
					isError: false,
					details: { kind: "quiz", questionType: '"predict"', correct: false },
				},
			],
		};
		assert.equal(computeMomentumActiveMs(predictFalseSess, TODAY), 3 * 60_000);
		const snapPredFalse = computeMomentumSnapshot({
			nowMs: t0 + 5 * 60_000,
			todayKey: TODAY,
			sessions: [predictFalseSess],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(snapPredFalse.activeMinutes, 3);
		assert.equal(snapPredFalse.isWarmup, false);
		assert.equal(snapPredFalse.todayProgressTEU, 0.04);
		assert.equal(snapPredFalse.totalChecks, 0);
		assert.equal(snapPredFalse.checkAccuracyFactor, 1);
		assert.equal(snapPredFalse.cleanStreak, 0);

		// 2. Post-probe quiz(predict) with correct: true + explain(predict) -> +0.08 TEU, 0 checks
		const predictMixSess: MomentumSessionInput = {
			chatId: "pred-mix",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{
					role: "assistant",
					timestamp: t0 + 1 * 60_000,
					content: [{ type: "toolCall", id: "pm-1", name: "quiz", arguments: { type: "predict" } }],
				},
				{
					role: "toolResult",
					toolCallId: "pm-1",
					toolName: "quiz",
					timestamp: t0 + 3 * 60_000,
					isError: false,
					details: { kind: "quiz", questionType: "predict", correct: true },
				},
				{
					role: "assistant",
					timestamp: t0 + 4 * 60_000,
					content: [{ type: "toolCall", id: "pm-2", name: "explain", arguments: { type: "predict" } }],
				},
				{
					role: "toolResult",
					toolCallId: "pm-2",
					toolName: "explain",
					timestamp: t0 + 6 * 60_000,
					isError: false,
					details: { kind: "explain", questionType: "predict" },
				},
			],
		};
		const snapPredMix = computeMomentumSnapshot({
			nowMs: t0 + 7 * 60_000,
			todayKey: TODAY,
			sessions: [predictMixSess],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(snapPredMix.activeMinutes, 5);
		assert.equal(snapPredMix.isWarmup, false);
		assert.equal(snapPredMix.todayProgressTEU, 0.08);
		assert.equal(snapPredMix.totalChecks, 0);
		assert.equal(snapPredMix.checkAccuracyFactor, 1);

		// 3. Substantive session cap (0.35 TEU): 12 post-probe predict turns cap at 0.35 TEU
		const capMsgs: unknown[] = [{ role: "custom", customType: "probe-skipped", timestamp: t0 }];
		for (let k = 0; k < 12; k += 1) {
			capMsgs.push({
				role: "assistant",
				timestamp: t0 + (k * 2 + 1) * 60_000,
				content: [{ type: "toolCall", id: `cap-${k}`, name: "quiz", arguments: { type: "predict" } }],
			});
			capMsgs.push({
				role: "toolResult",
				toolCallId: `cap-${k}`,
				toolName: "quiz",
				timestamp: t0 + (k * 2 + 2) * 60_000,
				isError: false,
				details: { kind: "quiz", questionType: "predict", correct: false },
			});
		}
		const snapCap = computeMomentumSnapshot({
			nowMs: t0 + 26 * 60_000,
			todayKey: TODAY,
			sessions: [{ chatId: "pred-cap", kind: "teach", messages: capMsgs }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(snapCap.todayProgressTEU, 0.35, "predict turns must obey the 0.35 TEU substantive session cap");
		assert.equal(snapCap.totalChecks, 0);

		// 4. helperFriction & cleanStreak untouched by post-probe predict quiz
		const frictionSess: MomentumSessionInput = {
			chatId: "pred-friction",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{
					role: "assistant",
					timestamp: t0 + 1 * 60_000,
					content: [{ type: "toolCall", id: "chk-1", name: "quiz", arguments: { type: "check" } }],
				},
				{
					role: "toolResult",
					toolCallId: "chk-1",
					toolName: "quiz",
					timestamp: t0 + 2 * 60_000,
					isError: false,
					details: { kind: "quiz", questionType: "check", correct: true },
				},
				{
					role: "assistant",
					timestamp: t0 + 10 * 60_000,
					content: [{ type: "toolCall", id: "pred-f", name: "quiz", arguments: { type: "predict" } }],
				},
				{
					role: "toolResult",
					toolCallId: "pred-f",
					toolName: "quiz",
					timestamp: t0 + 11 * 60_000,
					isError: false,
					details: { kind: "quiz", questionType: "predict", correct: false },
				},
			],
			sideChats: [
				{
					messages: [
						{ at: t0 + 3 * 60_000 },
						{ at: t0 + 10 * 60_000 },
						{ at: t0 + 17 * 60_000 },
					],
				},
			],
		};
		const frictionSnap = computeMomentumSnapshot({
			nowMs: t0 + 18 * 60_000,
			todayKey: TODAY,
			activeChatId: "pred-friction",
			sessions: [frictionSess],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(frictionSnap.cleanStreak, 1, "wrong predict quiz must NOT break cleanStreak");
		assert.equal(frictionSnap.helperFriction.active, true, "predict quiz must NOT reset helperFriction anchor");

		// 5. Dismissed, isError, pending predict, and quiz(probe)/explain(probe) -> 0 active min & 0 TEU, stays in warmup
		const invalidPredictSess: MomentumSessionInput = {
			chatId: "pred-invalid",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{
					role: "assistant",
					timestamp: t0 + 1 * 60_000,
					content: [{ type: "toolCall", id: "pi-1", name: "quiz", arguments: { type: "predict" } }],
				},
				{
					role: "toolResult",
					toolCallId: "pi-1",
					toolName: "quiz",
					timestamp: t0 + 2 * 60_000,
					isError: false,
					details: { kind: "quiz", questionType: "predict", dismissed: true },
				},
				{
					role: "assistant",
					timestamp: t0 + 3 * 60_000,
					content: [{ type: "toolCall", id: "pi-2", name: "quiz", arguments: { type: "predict" } }],
				},
				{
					role: "toolResult",
					toolCallId: "pi-2",
					toolName: "quiz",
					timestamp: t0 + 4 * 60_000,
					isError: true,
					details: { kind: "quiz", questionType: "predict" },
				},
				{
					role: "assistant",
					timestamp: t0 + 5 * 60_000,
					content: [{ type: "toolCall", id: "pi-3", name: "explain", arguments: { type: "predict" } }],
				},
				{
					role: "toolResult",
					toolCallId: "pi-3",
					toolName: "explain",
					timestamp: t0 + 6 * 60_000,
					isError: false,
					details: { kind: "explain", questionType: "predict", dismissed: true },
				},
				// Pending predict (no toolResult)
				{
					role: "assistant",
					timestamp: t0 + 7 * 60_000,
					content: [{ type: "toolCall", id: "pi-4", name: "quiz", arguments: { type: "predict" } }],
				},
				// Probe quiz & probe explain remain excluded
				{
					role: "assistant",
					timestamp: t0 + 8 * 60_000,
					content: [{ type: "toolCall", id: "pi-5", name: "quiz", arguments: { type: "probe" } }],
				},
				{
					role: "toolResult",
					toolCallId: "pi-5",
					toolName: "quiz",
					timestamp: t0 + 9 * 60_000,
					isError: false,
					details: { kind: "quiz", questionType: "probe", correct: true },
				},
			],
		};
		assert.equal(computeMomentumActiveMs(invalidPredictSess, TODAY), 0);
		const invalidSnap = computeMomentumSnapshot({
			nowMs: t0 + 10 * 60_000,
			todayKey: TODAY,
			sessions: [invalidPredictSess],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(invalidSnap.activeMinutes, 0);
		assert.equal(invalidSnap.todayProgressTEU, 0);
		assert.equal(invalidSnap.isWarmup, true);
	});

	it("EARS-D: post-probe ask_user_question (toolName or details.kind='ask') marks cluster human, exits warmup, awards +0.04 TEU; pre-probe/dismissed/error/pending yield 0", () => {
		const t0 = localMs(2026, 6, 15, 12, 0);
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 14, remainingWorkTEU: 7 }],
		});

		// 1. Answered post-probe ask_user_question (via toolName) + second via details.kind='ask' -> 2 * 0.04 = 0.08 TEU, 0 checks, exits warmup
		const askSess: MomentumSessionInput = {
			chatId: "ask-valid",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: t0 },
				{
					role: "assistant",
					timestamp: t0 + 1 * 60_000,
					content: [{ type: "toolCall", id: "ask-1", name: "ask_user_question", arguments: { question: "Melyik?" } }],
				},
				{
					role: "toolResult",
					toolCallId: "ask-1",
					toolName: "ask_user_question",
					timestamp: t0 + 3 * 60_000,
					isError: false,
					details: { kind: "ask", dismissed: false },
				},
				{
					role: "assistant",
					timestamp: t0 + 4 * 60_000,
					content: [{ type: "toolCall", id: "ask-2", name: "custom_ask", arguments: {} }],
				},
				{
					role: "toolResult",
					toolCallId: "ask-2",
					timestamp: t0 + 6 * 60_000,
					isError: false,
					details: { kind: "ask" },
				},
			],
		};
		assert.equal(computeMomentumActiveMs(askSess, TODAY), 5 * 60_000);
		const askSnap = computeMomentumSnapshot({
			nowMs: t0 + 7 * 60_000,
			todayKey: TODAY,
			sessions: [askSess],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(askSnap.activeMinutes, 5);
		assert.equal(askSnap.isWarmup, false);
		assert.equal(askSnap.todayProgressTEU, 0.08);
		assert.equal(askSnap.totalChecks, 0);

		// 2. Pre-probe ask_user_question + post-probe dismissed/error/pending -> 0 active min, 0 TEU, stays in warmup
		const invalidAskSess: MomentumSessionInput = {
			chatId: "ask-invalid",
			kind: "teach",
			messages: [
				// Pre-probe answered ask_user_question -> excluded by probe boundary
				{
					role: "assistant",
					timestamp: t0,
					content: [{ type: "toolCall", id: "pre-ask", name: "ask_user_question", arguments: {} }],
				},
				{
					role: "toolResult",
					toolCallId: "pre-ask",
					toolName: "ask_user_question",
					timestamp: t0 + 1 * 60_000,
					isError: false,
					details: { kind: "ask", dismissed: false },
				},
				{ role: "custom", customType: "probe-skipped", timestamp: t0 + 2 * 60_000 },
				// Post-probe dismissed
				{
					role: "assistant",
					timestamp: t0 + 3 * 60_000,
					content: [{ type: "toolCall", id: "dis-ask", name: "ask_user_question", arguments: {} }],
				},
				{
					role: "toolResult",
					toolCallId: "dis-ask",
					toolName: "ask_user_question",
					timestamp: t0 + 4 * 60_000,
					isError: false,
					details: { kind: "ask", dismissed: true },
				},
				// Post-probe isError
				{
					role: "assistant",
					timestamp: t0 + 5 * 60_000,
					content: [{ type: "toolCall", id: "err-ask", name: "ask_user_question", arguments: {} }],
				},
				{
					role: "toolResult",
					toolCallId: "err-ask",
					toolName: "ask_user_question",
					timestamp: t0 + 6 * 60_000,
					isError: true,
					details: { kind: "ask" },
				},
				// Post-probe pending (no toolResult)
				{
					role: "assistant",
					timestamp: t0 + 7 * 60_000,
					content: [{ type: "toolCall", id: "pend-ask", name: "ask_user_question", arguments: {} }],
				},
			],
		};
		assert.equal(computeMomentumActiveMs(invalidAskSess, TODAY), 0);
		const invalidAskSnap = computeMomentumSnapshot({
			nowMs: t0 + 8 * 60_000,
			todayKey: TODAY,
			sessions: [invalidAskSess],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(invalidAskSnap.activeMinutes, 0);
		assert.equal(invalidAskSnap.todayProgressTEU, 0);
		assert.equal(invalidAskSnap.isWarmup, true);
	});
});

describe("Practice grading granularity & rung visibility (EARS-06)", () => {
	const TODAY = "2026-06-15";

	it("grades R3/R4/R5 and structural missClass as Grade 1 FAIL (0 passedChecks, +0.06 TEU, clean: false)", () => {
		const t0 = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 14, remainingWorkTEU: 7 }],
		});

		for (const rung of ["R3", "R4", "R5"] as const) {
			const snap = computeMomentumSnapshot({
				nowMs: t0 + 10 * 60_000,
				todayKey: TODAY,
				sessions: [
					{
						chatId: `prac-${rung}`,
						kind: "practice",
						messages: [],
						practiceDigests: [
							{
								concludeCallId: `c-${rung}`,
								chatId: `prac-${rung}`,
								timestamp: t0 + 5 * 60_000,
								studyDay: TODAY,
								outcome: "solvedWithHints",
								rung,
								missClass: "cue",
								retest: true,
							},
						],
					},
				],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 1,
			});
			assert.equal(snap.totalChecks, 1, `${rung}: totalChecks`);
			assert.equal(snap.passedChecks, 0, `${rung}: Grade 1 FAIL must credit 0 passedChecks`);
			assert.equal(snap.todayProgressTEU, MOMENTUM_PRACTICE_OTHER_TEU, `${rung}: Grade 1 FAIL TEU`);
			assert.equal(snap.cleanStreak, 0, `${rung}: cleanStreak must remain 0`);
		}

		// solvedWithHints + R1 + structural -> Grade 1 FAIL
		const structuralSnap = computeMomentumSnapshot({
			nowMs: t0 + 10 * 60_000,
			todayKey: TODAY,
			sessions: [
				{
					chatId: "prac-structural",
					kind: "practice",
					messages: [],
					practiceDigests: [
						{
							concludeCallId: "c-struct",
							chatId: "prac-structural",
							timestamp: t0 + 5 * 60_000,
							studyDay: TODAY,
							outcome: "solvedWithHints",
							rung: "R1",
							missClass: "structural",
							retest: true,
						},
					],
				},
			],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(structuralSnap.totalChecks, 1);
		assert.equal(structuralSnap.passedChecks, 0);
		assert.equal(structuralSnap.todayProgressTEU, MOMENTUM_PRACTICE_OTHER_TEU);
		assert.equal(structuralSnap.cleanStreak, 0);

		// Contradictory solved + R3 -> Grade 1 FAIL
		const solvedR3Snap = computeMomentumSnapshot({
			nowMs: t0 + 10 * 60_000,
			todayKey: TODAY,
			sessions: [
				{
					chatId: "prac-solved-r3",
					kind: "practice",
					messages: [],
					practiceDigests: [
						{
							concludeCallId: "c-sr3",
							chatId: "prac-solved-r3",
							timestamp: t0 + 5 * 60_000,
							studyDay: TODAY,
							outcome: "solved",
							rung: "R3",
							missClass: null,
							retest: false,
						},
					],
				},
			],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(solvedR3Snap.totalChecks, 1);
		assert.equal(solvedR3Snap.passedChecks, 0);
		assert.equal(solvedR3Snap.todayProgressTEU, MOMENTUM_PRACTICE_OTHER_TEU);
		assert.equal(solvedR3Snap.cleanStreak, 0);
	});

	it("grades solved+R2/retest and solvedWithHints+R0..R2 as Grade 2 HARD while preserving legacy bare digests", () => {
		const t0 = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 14, remainingWorkTEU: 7 }],
		});

		const hardCases: Array<{
			label: string;
			digest: {
				outcome: "solved" | "solvedWithHints";
				rung?: "R0" | "R1" | "R2" | null;
				missClass?: "cue" | "careless" | null;
				retest?: boolean;
			};
		}> = [
			{ label: "solved+R2", digest: { outcome: "solved", rung: "R2", missClass: null, retest: false } },
			{ label: "solved+retest", digest: { outcome: "solved", rung: null, missClass: null, retest: true } },
			{ label: "hints+R0", digest: { outcome: "solvedWithHints", rung: "R0", missClass: null, retest: false } },
			{ label: "hints+R1", digest: { outcome: "solvedWithHints", rung: "R1", missClass: "cue", retest: false } },
			{ label: "hints+R2", digest: { outcome: "solvedWithHints", rung: "R2", missClass: "cue", retest: true } },
			{ label: "legacy bare solvedWithHints", digest: { outcome: "solvedWithHints" } },
		];

		for (const tc of hardCases) {
			const snap = computeMomentumSnapshot({
				nowMs: t0 + 10 * 60_000,
				todayKey: TODAY,
				sessions: [
					{
						chatId: `prac-${tc.label}`,
						kind: "practice",
						messages: [],
						practiceDigests: [
							{
								concludeCallId: `c-${tc.label}`,
								chatId: `prac-${tc.label}`,
								timestamp: t0 + 5 * 60_000,
								studyDay: TODAY,
								...tc.digest,
							},
						],
					},
				],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 1,
			});
			assert.equal(snap.totalChecks, 1, `${tc.label}: totalChecks`);
			assert.equal(snap.passedChecks, 0.65, `${tc.label}: Grade 2 HARD passedChecks`);
			assert.equal(snap.todayProgressTEU, MOMENTUM_PRACTICE_HINTS_TEU, `${tc.label}: Grade 2 HARD TEU`);
			assert.equal(snap.cleanStreak, 0, `${tc.label}: cleanStreak must be 0`);
		}

		// Legacy bare solved (omitted rung/missClass/retest) stays Grade 3 CLEAN
		const legacySolvedSnap = computeMomentumSnapshot({
			nowMs: t0 + 10 * 60_000,
			todayKey: TODAY,
			sessions: [
				{
					chatId: "prac-legacy-solved",
					kind: "practice",
					messages: [],
					practiceDigests: [
						{
							concludeCallId: "c-legacy-solved",
							chatId: "prac-legacy-solved",
							timestamp: t0 + 5 * 60_000,
							studyDay: TODAY,
							outcome: "solved",
						},
					],
				},
			],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(legacySolvedSnap.totalChecks, 1);
		assert.equal(legacySolvedSnap.passedChecks, 1);
		assert.equal(legacySolvedSnap.todayProgressTEU, MOMENTUM_PRACTICE_SOLVED_TEU);
		assert.equal(legacySolvedSnap.cleanStreak, 1);
	});

	it("ignores invalid outcomes (mystery, dismissed) in direct practiceDigests before mutating counts, TEU, warmup, or latestConcludeTs", () => {
		const t0 = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 14, remainingWorkTEU: 7 }],
		});

		// Case A: only invalid outcomes -> zero checks, zero TEU, stays in warmup (todayPracticeDigestsCount === 0)
		const dirtyOnlySnap = computeMomentumSnapshot({
			nowMs: t0 + 10 * 60_000,
			todayKey: TODAY,
			sessions: [
				{
					chatId: "prac-dirty-only",
					kind: "practice",
					messages: [],
					practiceDigests: [
						{
							concludeCallId: "c-mystery",
							chatId: "prac-dirty-only",
							timestamp: t0 + 3 * 60_000,
							studyDay: TODAY,
							outcome: "mystery" as never,
							rung: "R3",
						},
						{
							concludeCallId: "c-dismissed",
							chatId: "prac-dirty-only",
							timestamp: t0 + 4 * 60_000,
							studyDay: TODAY,
							outcome: "dismissed" as never,
							rung: "R3",
						},
					],
				},
			],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(dirtyOnlySnap.totalChecks, 0);
		assert.equal(dirtyOnlySnap.passedChecks, 0);
		assert.equal(dirtyOnlySnap.todayProgressTEU, 0);
		assert.equal(dirtyOnlySnap.isWarmup, true);
		assert.equal(dirtyOnlySnap.cleanStreak, 0);

		// Case B: later invalid digest must NOT bump latestConcludeTs and erase an earlier unconcluded thinking turn
		const cutoffSnap = computeMomentumSnapshot({
			nowMs: t0 + 10 * 60_000,
			todayKey: TODAY,
			sessions: [
				{
					chatId: "prac-dirty-cutoff",
					kind: "practice",
					messages: [
						{ role: "custom", customType: "practice-thinking", timestamp: t0 + 2 * 60_000 },
					],
					practiceDigests: [
						{
							concludeCallId: "c-dismissed-late",
							chatId: "prac-dirty-cutoff",
							timestamp: t0 + 6 * 60_000,
							studyDay: TODAY,
							outcome: "dismissed" as never,
							rung: "R3",
						},
						{
							concludeCallId: "c-mystery-late",
							chatId: "prac-dirty-cutoff",
							timestamp: t0 + 7 * 60_000,
							studyDay: TODAY,
							outcome: "mystery" as never,
							rung: "R4",
						},
					],
				},
			],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(cutoffSnap.totalChecks, 0);
		assert.equal(cutoffSnap.passedChecks, 0);
		assert.equal(cutoffSnap.todayProgressTEU, MOMENTUM_PRACTICE_THINKING_TURN_TEU);
		assert.equal(cutoffSnap.isWarmup, false);
	});

	it("extractFallbackPracticeDigests preserves rung, missClass, and retest identically to practiceDigests", () => {
		const t0 = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({
			todayIso: TODAY,
			exams: [{ daysUntilExam: 8, bufferDays: 1, totalWorkTEU: 14, remainingWorkTEU: 7 }],
		});

		const messages = [
			{
				role: "assistant",
				timestamp: t0 + 1 * 60_000,
				content: [
					{
						type: "toolCall",
						id: "fb-1",
						name: "conclude",
						arguments: { outcome: "solvedWithHints", rung: "R3", missClass: "cue", retest: true },
					},
				],
			},
			{ role: "toolResult", toolCallId: "fb-1", toolName: "conclude", isError: false, timestamp: t0 + 2 * 60_000 },
			{
				role: "assistant",
				timestamp: t0 + 3 * 60_000,
				content: [
					{
						type: "toolCall",
						id: "fb-2",
						name: "conclude",
						arguments: { outcome: "solvedWithHints", rung: "R1", missClass: "structural", retest: true },
					},
				],
			},
			{ role: "toolResult", toolCallId: "fb-2", toolName: "conclude", isError: false, timestamp: t0 + 4 * 60_000 },
			{
				role: "assistant",
				timestamp: t0 + 5 * 60_000,
				content: [
					{
						type: "toolCall",
						id: "fb-3",
						name: "conclude",
						arguments: { outcome: "solved", rung: null, missClass: null, retest: true },
					},
				],
			},
			{ role: "toolResult", toolCallId: "fb-3", toolName: "conclude", isError: false, timestamp: t0 + 6 * 60_000 },
		];

		const fallbackSnap = computeMomentumSnapshot({
			nowMs: t0 + 8 * 60_000,
			todayKey: TODAY,
			sessions: [{ chatId: "prac-fb", kind: "practice", messages }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		const directSnap = computeMomentumSnapshot({
			nowMs: t0 + 8 * 60_000,
			todayKey: TODAY,
			sessions: [
				{
					chatId: "prac-fb",
					kind: "practice",
					messages,
					practiceDigests: [
						{ concludeCallId: "fb-1", chatId: "prac-fb", timestamp: t0 + 2 * 60_000, studyDay: TODAY, outcome: "solvedWithHints", rung: "R3", missClass: "cue", retest: true },
						{ concludeCallId: "fb-2", chatId: "prac-fb", timestamp: t0 + 4 * 60_000, studyDay: TODAY, outcome: "solvedWithHints", rung: "R1", missClass: "structural", retest: true },
						{ concludeCallId: "fb-3", chatId: "prac-fb", timestamp: t0 + 6 * 60_000, studyDay: TODAY, outcome: "solved", rung: null, missClass: null, retest: true },
					],
				},
			],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});

		assert.deepEqual(fallbackSnap, directSnap);
		assert.equal(fallbackSnap.totalChecks, 3);
		assert.equal(fallbackSnap.passedChecks, 0.65);
		assert.equal(
			fallbackSnap.todayProgressTEU,
			Number((MOMENTUM_PRACTICE_OTHER_TEU * 2 + MOMENTUM_PRACTICE_HINTS_TEU).toFixed(2)),
		);
		assert.equal(fallbackSnap.cleanStreak, 0);
	});
});

describe("v4.6.2: Wall-clock schedulePace, 0/low-activeMin upside ramp & firstActivityMs guard", () => {
	function localSecMs(year: number, month: number, day: number, hour: number, minute: number, second = 0): number {
		return new Date(year, month - 1, day, hour, minute, second, 0).getTime();
	}

	it("D1 (EARS-01 & EARS-02): 2026-12-12 19:38 live case — 205m pause + 0 activeMin yields 0.06x very_behind (closed) and 0.07x Szünet (open), NEVER GODLIKE", () => {
		const todayKey = "2026-12-12";
		const resetAtMs = localSecMs(2026, 12, 12, 15, 29, 53);
		const tFirst = localSecMs(2026, 12, 12, 15, 50, 40);
		const tQuiz = localSecMs(2026, 12, 12, 16, 9, 14);
		const pauseStart = localSecMs(2026, 12, 12, 16, 12, 27);
		const pauseEnd = localSecMs(2026, 12, 12, 19, 37, 34);

		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 3, bufferDays: 0, totalWorkTEU: 26.01, remainingWorkTEU: 26.01 }],
		});

		const session: MomentumSessionInput = {
			chatId: "chat-kozgazdasagtan-t1",
			kind: "teach",
			messages: [
				{ role: "custom", customType: "probe-skipped", timestamp: tFirst },
				{ role: "user", content: "Szia", timestamp: tFirst },
				{
					role: "toolResult",
					toolCallId: "q-1",
					toolName: "quiz",
					timestamp: tQuiz,
					isError: false,
					details: { kind: "quiz", questionType: "check", correct: true },
				},
				{
					role: "toolResult",
					toolCallId: "q-2",
					toolName: "quiz",
					timestamp: tQuiz,
					isError: false,
					details: { kind: "quiz", questionType: "check", correct: true },
				},
				{
					role: "toolResult",
					toolCallId: "e-1",
					toolName: "explain",
					timestamp: tQuiz,
					isError: false,
					details: { kind: "explain", questionType: "check" },
				},
			],
			sideChats: [
				{
					messages: [
						{ at: localSecMs(2026, 12, 12, 16, 4, 0) },
						{ at: localSecMs(2026, 12, 12, 16, 6, 0) },
					],
				},
			],
		};

		// Closed 205.12m pause at 19:38:00
		const closedSnap = computeMomentumSnapshot({
			nowMs: localSecMs(2026, 12, 12, 19, 38, 0),
			todayKey,
			dayStartHour: 4,
			activeChatId: session.chatId,
			sessions: [session],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				resetAtMs,
				pauses: [{ startMs: pauseStart, endMs: pauseEnd }],
			},
		});

		assert.equal(closedSnap.activeMinutes, 0);
		assert.equal(closedSnap.todayProgressTEU, 0.32);
		assert.equal(closedSnap.todayProgressPct, 4);
		assert.equal(closedSnap.studyPaceMultiplier, 1.0);
		assert.equal(closedSnap.scheduleWindowMinutes, 399.33);
		assert.equal(closedSnap.scheduleElapsedMinutes, 227.33);
		assert.equal(closedSnap.scheduleElapsedPct, 57);
		assert.equal(closedSnap.scheduleDonePct, 4);
		assert.equal(closedSnap.schedulePaceMultiplier, 0.06);
		assert.equal(closedSnap.paceMultiplier, 0.06);
		assert.equal(closedSnap.tier.id, "very_behind");
		assert.notEqual(closedSnap.tier.id, "godlike");

		// Open pause variant at 19:37:00 with overlapping away interval 17:00..17:30
		const openSnap = computeMomentumSnapshot({
			nowMs: localSecMs(2026, 12, 12, 19, 37, 0),
			todayKey,
			dayStartHour: 4,
			activeChatId: session.chatId,
			sessions: [session],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				resetAtMs,
				pauses: [{ startMs: pauseStart, endMs: null }],
				awayIntervals: [
					{
						startMs: localSecMs(2026, 12, 12, 17, 0, 0),
						endMs: localSecMs(2026, 12, 12, 17, 30, 0),
					},
				],
			},
		});

		assert.equal(openSnap.paused, true);
		assert.equal(openSnap.pillLabel, `4% · ${MOMENTUM_PAUSED_LABEL}`);
		assert.equal(openSnap.focus.interruptionCount, 0);
		assert.equal(openSnap.studyPaceMultiplier, 1.0);
		assert.equal(openSnap.scheduleElapsedMinutes, 226.33);
		assert.equal(openSnap.schedulePaceMultiplier, 0.07);
		assert.equal(openSnap.paceMultiplier, 0.07);
		assert.equal(openSnap.tier.id, "very_behind");
	});

	it("D2 (EARS-02 & EARS-03): 0/low-activeMin upside ramp, passive projectLiveMomentum non-increase lock, and real 30m GODLIKE", () => {
		assert.equal(MOMENTUM_UPSIDE_RAMP_MINUTES, 20);
		const round2 = (v: number) => Number(v.toFixed(2));
		const mult = (p: number, t: number, b: number) => round2(Math.min(3.0, Math.max(0, computePacedVelocity(p, t, b) / b)));

		// D2a: t = 0 hard cap <= 1.00x for any finite TEU >= 0
		assert.equal(mult(0.32, 0, 1.2), 1.0);
		assert.equal(mult(2.0, 0, 1.2), 1.0);

		// D2b: t = 5m -> 1.03x normal burst; even spam P = 1.20 caps at 1.13x (accelerated, NEVER ultra/godlike)
		assert.equal(mult(0.28, 5, 1.2), 1.03);
		assert.equal(mult(1.2, 5, 1.2), 1.13);
		assert.equal(classifyMomentumTier(Math.round(mult(1.2, 5, 1.2) * 100)).id, "accelerated");

		// D2c: t = 8m -> 1.06x; even spam P = 1.20 caps at 1.32x (ultra, NEVER godlike)
		assert.equal(mult(0.28, 8, 1.0), 1.06);
		assert.equal(mult(1.2, 8, 1.0), 1.32);
		assert.equal(classifyMomentumTier(Math.round(mult(1.2, 8, 1.0) * 100)).id, "ultra");
		assert.notEqual(classifyMomentumTier(Math.round(mult(1.2, 8, 1.0) * 100)).id, "godlike");

		// D2d (EARS-03): passive projectLiveMomentum tick t = 3m -> 6m -> 12m with 0 new TEU never drifts upward
		const todayKey = "2026-06-15";
		const t0 = localMs(2026, 6, 15, 10, 0);
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 10, bufferDays: 0, totalWorkTEU: 48, remainingWorkTEU: 48 }],
		});
		const snap3m = computeMomentumSnapshot({
			nowMs: t0 + 3 * 60_000,
			todayKey,
			sessions: [
				{
					chatId: "chat-algoritmusok-d2d",
					kind: "teach",
					messages: makeTeachingMessages(t0, [
						{ kind: "probe_skip", offsetMin: 0 },
						{ kind: "user", offsetMin: 0, text: "Tétel 1 összefoglalása" },
						{ kind: "check_quiz", offsetMin: 1, correct: true },
						{ kind: "check_quiz", offsetMin: 3, correct: true },
					]),
				},
			],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: { studyDay: todayKey, pauses: [], dailyMinutesBudget: 240 },
		});
		assert.equal(snap3m.activeMinutes, 3);
		assert.equal(snap3m.todayProgressTEU, 0.28);
		assert.equal(snap3m.baselineVelocity, 1.2);
		assert.equal(typeof snap3m.studyPaceMultiplier, "number");
		assert.ok(snap3m.studyPaceMultiplier! <= 1.01, `expected <= 1.01 at 3m, got ${String(snap3m.studyPaceMultiplier)}`);

		const proj6m = projectLiveMomentum(snap3m, t0 + 6 * 60_000);
		const proj12m = projectLiveMomentum(snap3m, t0 + 12 * 60_000);
		assert.equal(typeof proj6m.studyPaceMultiplier, "number");
		assert.equal(typeof proj12m.studyPaceMultiplier, "number");
		assert.ok(
			proj6m.studyPaceMultiplier! <= snap3m.studyPaceMultiplier!,
			`passive 3m->6m tick must not increase studyPace (${String(proj6m.studyPaceMultiplier)} > ${String(snap3m.studyPaceMultiplier)})`,
		);
		assert.ok(
			proj12m.studyPaceMultiplier! <= snap3m.studyPaceMultiplier!,
			`passive 3m->12m tick must not increase studyPace (${String(proj12m.studyPaceMultiplier)} > ${String(snap3m.studyPaceMultiplier)})`,
		);
		assert.ok(proj12m.studyPaceMultiplier! <= 1.01);

		// D2e: real sustained fast study (t = 30m, P = 0.96, B = 1.20, 100% acc) -> 1.55x GODLIKE preserved
		assert.equal(mult(0.96, 30, 1.2), 1.55);
		assert.equal(classifyMomentumTier(155).id, "godlike");
	});

	it("D3 (EARS-01): night owl 23:30 (minWindowHours = 4h = 240m) continuous study vs 150m forgotten pause", () => {
		const todayKey = "2026-06-15";
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 10, bufferDays: 0, totalWorkTEU: 46, remainingWorkTEU: 46 }],
		});
		const start2330 = localMs(2026, 6, 15, 23, 30);

		// D3a: continuous 23:30..00:30 (60m active, 1.16 TEU = 8 checks * 0.12 + 5 user turns * 0.04, 0 pauses)
		const evs3a: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
		for (let i = 0; i < 5; i += 1) {
			evs3a.push({ kind: "user", offsetMin: i * 12, text: `Közgazdaságtan Tétel 1 részlet ${i + 1}` });
		}
		for (let i = 0; i < 8; i += 1) {
			evs3a.push({ kind: "check_quiz", offsetMin: i * 7 + 4, correct: true });
		}
		evs3a.push({ kind: "assistant", offsetMin: 60, text: "Haladjunk tovább." });

		const snap3a = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 16, 0, 30),
			todayKey,
			dayStartHour: 4,
			sessions: [{ chatId: "chat-owl-a", kind: "teach", messages: makeTeachingMessages(start2330, evs3a) }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: { studyDay: todayKey, pauses: [], dailyMinutesBudget: 240 },
		});
		assert.equal(snap3a.activeMinutes, 60);
		assert.equal(snap3a.todayProgressTEU, 1.16);
		assert.equal(snap3a.scheduleWindowMinutes, 240);
		assert.equal(snap3a.scheduleElapsedMinutes, 60);
		assert.equal(snap3a.schedulePaceMultiplier, 1.01);
		assert.equal(snap3a.paceMultiplier, 1.01);
		assert.equal(snap3a.tier.id, "accelerated");

		// D3b: 150m forgotten pause 23:45..02:15, now = 02:15, 0.32 TEU
		const snap3b = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 16, 2, 15),
			todayKey,
			dayStartHour: 4,
			sessions: [
				{
					chatId: "chat-owl-b",
					kind: "teach",
					messages: makeTeachingMessages(start2330, [
						{ kind: "probe_skip", offsetMin: 0 },
						{ kind: "user", offsetMin: 0, text: "Szia" },
						{ kind: "check_quiz", offsetMin: 5, correct: true },
						{ kind: "check_quiz", offsetMin: 10, correct: true },
						{ kind: "explain", offsetMin: 14 },
					]),
				},
			],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				dailyMinutesBudget: 240,
				pauses: [{ startMs: localMs(2026, 6, 15, 23, 45), endMs: localMs(2026, 6, 16, 2, 15) }],
			},
		});
		assert.equal(snap3b.todayProgressTEU, 0.32);
		assert.equal(snap3b.scheduleWindowMinutes, 240);
		assert.equal(snap3b.scheduleElapsedMinutes, 165);
		assert.equal(snap3b.scheduleElapsedPct, 69);
		assert.equal(snap3b.schedulePaceMultiplier, 0.1);
		assert.equal(snap3b.paceMultiplier, 0.1);
		assert.equal(snap3b.tier.id, "very_behind");
	});

	it("D4 (EARS-04): firstActivityMs === null guards for NaN-timestamp digest (D4a) and future clock-skew timestamp (D4b)", () => {
		// D4a: NaN timestamp practice digest on todayKey
		const todayA = "2026-06-15";
		const roadmapA = makeRoadmap({
			todayIso: todayA,
			exams: [{ daysUntilExam: 10, bufferDays: 0, totalWorkTEU: 46, remainingWorkTEU: 46 }],
		});
		const snap4a = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 19, 0),
			todayKey: todayA,
			dayStartHour: 4,
			sessions: [
				{
					chatId: "p1",
					kind: "practice",
					messages: [],
					practiceDigests: [
						{
							concludeCallId: "d1",
							chatId: "p1",
							timestamp: Number.NaN,
							studyDay: todayA,
							outcome: "solved",
							rung: null,
							missClass: null,
							retest: false,
						},
					],
				},
			],
			roadmap: roadmapA,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: { studyDay: todayA, pauses: [], dailyMinutesBudget: 240 },
		});
		assert.equal(snap4a.isWarmup, false);
		assert.equal(snap4a.activeMinutes, 0);
		assert.equal(snap4a.studyPaceMultiplier, 1.0);
		assert.equal(snap4a.scheduleWindowMinutes, 240);
		assert.equal(snap4a.scheduleElapsedMinutes, 0);
		assert.equal(snap4a.schedulePaceMultiplier, 1.78);
		assert.equal(snap4a.paceMultiplier, 1.0);
		assert.notEqual(snap4a.tier.id, "godlike");

		// D4b: Teach check_quiz with future clock-skew timestamp = safeNow + 30_000 (within todayKey)
		const todayB = "2026-12-12";
		const resetAtMs = localMs(2026, 12, 12, 15, 30);
		const nowB = localMs(2026, 12, 12, 19, 38);
		const roadmapB = makeRoadmap({
			todayIso: todayB,
			exams: [{ daysUntilExam: 3, bufferDays: 0, totalWorkTEU: 26.01, remainingWorkTEU: 26.01 }],
		});
		const snap4b = computeMomentumSnapshot({
			nowMs: nowB,
			todayKey: todayB,
			dayStartHour: 4,
			sessions: [
				{
					chatId: "chat-algoritmusok-skew",
					kind: "teach",
					messages: [
						{ role: "custom", customType: "probe-skipped", timestamp: resetAtMs + 1000 },
						{
							role: "toolResult",
							toolCallId: "skew-q1",
							toolName: "quiz",
							timestamp: nowB + 30_000,
							isError: false,
							details: { kind: "quiz", questionType: "check", correct: true },
						},
					],
				},
			],
			roadmap: roadmapB,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: { studyDay: todayB, resetAtMs, pauses: [] },
		});
		assert.equal(snap4b.isWarmup, false);
		assert.equal(snap4b.activeMinutes, 0);
		assert.equal(typeof snap4b.schedulePaceMultiplier, "number");
		assert.ok(Number.isFinite(snap4b.schedulePaceMultiplier!), "schedulePaceMultiplier must be finite non-null");
		assert.equal(snap4b.scheduleElapsedMinutes, 0, "recordFirstActivity must clamp clock-skew ts to firstActivityMaxBound");
		assert.equal(snap4b.studyPaceMultiplier, 1.0);
		assert.equal(snap4b.paceMultiplier, 1.0);
	});

	it("D5 (EARS-01): pause isolation regression — overlapping away suppressed, activeMinutes & studyPace preserved, wall-clock schedulePace applied", () => {
		const todayKey = "2026-06-15";
		const start11 = localMs(2026, 6, 15, 11, 0);
		const evs: Parameters<typeof makeTeachingMessages>[1] = [{ kind: "probe_skip", offsetMin: 0 }];
		for (let i = 0; i < 8; i += 1) {
			evs.push({ kind: "user", offsetMin: i * 14, text: `Algoritmusok Tétel 1 kérdés ${i + 1}` });
			evs.push({ kind: "check_quiz", offsetMin: i * 14 + 4, correct: true });
			evs.push({ kind: "check_quiz", offsetMin: i * 14 + 9, correct: true });
		}
		evs.push({ kind: "assistant", offsetMin: 111, text: "Rendben, haladjunk tovább." });

		const sessions: MomentumSessionInput[] = [
			{ chatId: "chat-d5-burst", kind: "teach", messages: makeTeachingMessages(start11, evs) },
		];
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 10, bufferDays: 0, totalWorkTEU: 46, remainingWorkTEU: 46 }],
		});
		const persisted: NonNullable<ExamPlannerState["momentum"]> = {
			studyDay: todayKey,
			dailyMinutesBudget: 240,
			pauses: [{ startMs: localMs(2026, 6, 15, 14, 0), endMs: localMs(2026, 6, 15, 17, 0) }],
			awayIntervals: [{ startMs: localMs(2026, 6, 15, 14, 30), endMs: localMs(2026, 6, 15, 15, 30) }],
		};

		const snap1700 = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 17, 0),
			todayKey,
			sessions,
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted,
		});
		assert.equal(snap1700.focus.interruptionCount, 0);
		assert.equal(snap1700.focus.awayMinutes, 0);
		assert.equal(snap1700.activeMinutes, 111);
		assert.equal(snap1700.studyPaceMultiplier, 1.05);
		assert.equal(snap1700.scheduleWindowMinutes, 690);
		assert.equal(snap1700.scheduleElapsedMinutes, 360);
		assert.equal(snap1700.scheduleElapsedPct, 52);
		assert.equal(snap1700.schedulePaceMultiplier, 0.93);
		assert.equal(snap1700.paceMultiplier, 0.93);
		assert.equal(snap1700.tier.id, "normal");

		const snap1830 = computeMomentumSnapshot({
			nowMs: localMs(2026, 6, 15, 18, 30),
			todayKey,
			sessions,
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted,
			externalCardLoad: {
				imageOcclusion: {
					status: "ok",
					dueReviewCount: 0,
					dueNewCount: 0,
					totalDueToday: 0,
					totalCards: 30,
					warnings: [],
					reviewedTodayCount: 25,
					againTodayCount: 0,
				},
				flashcards: {
					status: "ok",
					dueReviewCount: 0,
					dueNewCount: 0,
					totalDueToday: 0,
					totalCards: 30,
					warnings: [],
					reviewedTodayCount: 20,
					againTodayCount: 0,
				},
				totalDueToday: 0,
				reviewedTodayCount: 45,
				againTodayCount: 0,
			},
		});
		assert.equal(snap1830.scheduleElapsedMinutes, 450);
		assert.equal(snap1830.todayProgressTEU, 2.69);
		assert.equal(snap1830.scheduleDonePct, 58);
		assert.equal(snap1830.studyPaceMultiplier, 1.05);
		assert.equal(snap1830.schedulePaceMultiplier, 0.9);
		assert.equal(snap1830.paceMultiplier, 0.9);
		assert.equal(snap1830.tier.id, "normal");
	});

	it("v4.7.1 D7 (H5): overlapping spans across concurrent chats are unioned so activeMinutes never exceeds elapsed wall-clock time", () => {
		const todayKey = "2026-06-15";
		const start10 = localMs(2026, 6, 15, 10, 0);
		const min = 60_000;

		const sessions: MomentumSessionInput[] = [
			{
				chatId: "chat-overlap-a",
				kind: "practice",
				messages: [
					{ id: "a1", role: "user", content: "Start A", timestamp: start10 },
					{ id: "a2", role: "assistant", content: [], timestamp: start10 + 4 * min },
					{ id: "a3", role: "user", content: "End A", timestamp: start10 + 8 * min },
				],
			},
			{
				chatId: "chat-overlap-b",
				kind: "practice",
				messages: [
					{ id: "b1", role: "user", content: "Start B", timestamp: start10 + 4 * min },
					{ id: "b2", role: "assistant", content: [], timestamp: start10 + 8 * min },
					{ id: "b3", role: "user", content: "End B", timestamp: start10 + 12 * min },
				],
			},
		];
		const roadmap = makeRoadmap({
			todayIso: todayKey,
			exams: [{ daysUntilExam: 10, bufferDays: 1, totalWorkTEU: 10, remainingWorkTEU: 10 }],
		});

		const snap = computeMomentumSnapshot({
			nowMs: start10 + 12 * min,
			todayKey,
			sessions,
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		assert.equal(snap.focus.longestFocusBlockMinutes, 12);
		assert.equal(snap.activeMinutes, 12, "Unioned concurrent chats (0..8m + 4..12m) must be 12 min, never 16 min");
	});
});
