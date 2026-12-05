import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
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
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import { activate as activateFrontend } from "../src/main.ts";
import {
	MOMENTUM_MAX_PILL_CHARS,
	classifyMomentumTier,
	computeCheckAccuracyFactor,
	computeCleanStreak,
	computeHelperFriction,
	computeMomentumActiveMs,
	computeMomentumSnapshot,
	formatPillLabel,
	getStudyDayKey,
	normalizePauseIntervals,
	type MomentumSessionInput,
} from "../src/momentum.ts";
import {
	buildProgressRingSvg,
	playMomentumChime,
	renderMomentumCompactBar,
} from "../src/momentum-ui.ts";
import { ExamPlannerStore, withStatePreserved } from "../src/store.ts";
import { renderTodayView } from "../src/today-view.ts";
import type {
	AdaptiveRoadmapSnapshot,
	ExamPlannerState,
	MomentumSnapshot,
	PlannerSnapshot,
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

class StubElement extends StubNode {
	tagName: string;
	className = "";
	title = "";
	style: Record<string, string> = {};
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
		assert.ok(slowHistorySnap.todayDeltaPct !== null && slowHistorySnap.todayDeltaPct > 0);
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

	it("Prop 3 (220 cases): injecting arbitrary wrong probe/recall/predict turns NEVER lowers pacePct", () => {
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
			// Post-probe wrong predict / probe turns at arbitrary timestamps
			const postCount = 1 + Math.floor(rng() * 5);
			for (let q = 0; q < postCount; q += 1) {
				const offsetMin = 6 + Math.floor(rng() * 25);
				if (rng() < 0.5) {
					injectedEvents.push({ kind: "predict_quiz", offsetMin, correct: false, quotedType: rng() < 0.5 });
				} else {
					injectedEvents.push({ kind: "probe_quiz", offsetMin, correct: false });
				}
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
				`case ${i}: wrong probe/predict lowered pacePct (${injectedSnap.pacePct} < ${baseSnap.pacePct})`,
			);
			assert.equal(injectedSnap.activeMinutes, baseSnap.activeMinutes, `case ${i}: wrong probe/predict altered activeMinutes`);
			assert.equal(injectedSnap.totalChecks, baseSnap.totalChecks, `case ${i}: wrong probe/predict altered totalChecks`);
			assert.equal(injectedSnap.cleanStreak, baseSnap.cleanStreak, `case ${i}: wrong probe/predict altered cleanStreak`);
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

	it("Prop 5 (220 cases): inserting >10m idle gaps NEVER drops pacePct", () => {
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

			assert.ok(
				after.pacePct >= before.pacePct,
				`case ${i}: inserting ${idleGapMin}m idle gap dropped pacePct (${after.pacePct} < ${before.pacePct})`,
			);
		}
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
			version: 1,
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
				assert.ok(dialogText.includes("Vizsgakészültség:"), `expected exam readiness in popover, got: ${dialogText}`);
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

				// Verify renderTodayView mounts compact momentum bar with real PlannerSnapshot
				const fullSnap = (await rpcHandlers.get("get-state")!({ todayIso: todayKey })) as PlannerSnapshot;
				assert.ok(fullSnap.momentum, "PlannerSnapshot includes momentum");
				const todayEl = renderTodayView(frontendCtx, fullSnap, frontendAbort.signal, {
					launchingKeys: new Set(),
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
					onOpenCoursesTab: () => undefined,
				}) as unknown as StubElement;
				const momBar = todayEl.findOne((el) => el.getAttribute("data-ep-momentum-bar") === "true");
				assert.ok(momBar, "renderTodayView mounts compact momentum bar");
				assert.ok(momBar.textContent.includes("MAI TEMPÓ"));
				assert.ok(momBar.textContent.includes("Vizsgakészültség:"));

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
