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
	PluginBackendContext,
	PluginDialogProps,
	PluginFrontendContext,
	PluginNotification,
	PluginView,
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import {
	MOMENTUM_MAX_PILL_CHARS,
	MOMENTUM_MILESTONE_FLOOR_TEU,
	MOMENTUM_PAUSED_LABEL,
	classifyMomentumTier,
	computeMomentumSnapshot,
	computePacedVelocity,
	formatPillLabel,
	projectLiveMomentum,
	type MomentumSessionInput,
} from "../src/momentum.ts";
import {
	FOCUS_TIER_THRESHOLDS_SEC,
	MOMENTUM_SOUND_COOLDOWN_MS,
	advanceLiveFocusClock,
	buildProgressRingSvg,
	classifySwitchTone,
	computeLiveFocusClockSeconds,
	computeMomentumRingGeometry,
	createFocusTelemetryTracker,
	createInitialLiveFocusClockState,
	formatDailyPaceStatus,
	formatFocusClockHuman,
	formatScheduleConstraintLine,
	formatSidebarMultiplier,
	formatTodayRealityLine,
	playMomentumChime,
	playMomentumCue,
	readLiveFocusClock,
	reconcileLiveFocusClock,
	registerMomentumTopBar,
	resolveFocusTier,
	resolveSidebarFocusTitle,
	selectMomentumSoundCue,
} from "../src/momentum-ui.ts";
import { SVG_XMLNS } from "../src/ui-helpers.ts";
import { validateMomentumState } from "../src/store.ts";
import type {
	AdaptiveRoadmapSnapshot,
	MomentumPersistedState,
	MomentumSnapshot,
	MomentumSoundCue,
	MomentumTierId,
	ReadMomentumSoundResult,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "exam-planner-polish-"): string {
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

function localMs(year: number, month: number, day: number, hour: number, minute = 0): number {
	return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function makeRoadmap(overrides: {
	todayIso?: string;
	minutesPerTEU?: number;
	exams?: Array<{
		daysUntilExam: number;
		bufferDays?: number;
		totalWorkTEU: number;
		remainingWorkTEU: number;
		status?: "done" | "expired" | "on_track" | "tight" | "behind";
	}>;
} = {}): AdaptiveRoadmapSnapshot {
	const exams = (overrides.exams ?? []).map((ex, idx) => ({
		containerId: `course-${idx + 1}`,
		containerName: `Tantárgy ${idx + 1}`,
		containerColor: "#3b82f6",
		sourceKind: "manual" as const,
		examDate: "2026-07-01",
		daysUntilExam: ex.daysUntilExam,
		bufferDays: ex.bufferDays ?? 0,
		dailyTarget: 0,
		mode: "auto" as const,
		status: ex.status ?? ("on_track" as const),
		totalWorkTEU: ex.totalWorkTEU,
		remainingWorkTEU: ex.remainingWorkTEU,
		completedPct:
			ex.totalWorkTEU > 0
				? Math.round(((ex.totalWorkTEU - ex.remainingWorkTEU) / ex.totalWorkTEU) * 100)
				: 100,
		examYieldMultiplier: 1,
		daysSinceLastTeachActivity: 0,
		todayAllocTEU: 1,
		todayNewSlots: 1,
		etaDate: "2026-06-28",
		marginDays: 1,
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
			ewmaActiveDayMinutes: 90,
			effectiveActiveDayMinutes: 90,
			effectiveStudyFreq: 0.75,
			minutesPerTEU: overrides.minutesPerTEU ?? 45,
			effectiveDailyCapacityTEU: 1.5,
			calibrationLevel: "calibrated",
			calibrationLabel: "Mért tempód alapján",
		},
		totalDailyCapacityTEU: 1.5,
		reviewOverheadTodayTEU: 0,
		newCapacityTodayTEU: 1.5,
		exams,
		dailyNewSlotAllocation: {},
		trigger: null,
		appliedOverlay: null,
		hydratingTelemetry: false,
	};
}

function makeSnap(overrides: Partial<MomentumSnapshot> & { tierId?: MomentumTierId } = {}): MomentumSnapshot {
	const tierId = overrides.tierId ?? overrides.tier?.id ?? "normal";
	const tierPctById: Record<MomentumTierId, number> = {
		very_behind: 40,
		behind: 75,
		normal: 95,
		accelerated: 110,
		ultra: 130,
		godlike: 150,
	};
	const pacePct = overrides.pacePct ?? tierPctById[tierId];
	const tier = overrides.tier ?? classifyMomentumTier(pacePct);
	const todayProgressPct = overrides.todayProgressPct ?? 50;
	const paceMultiplier = overrides.paceMultiplier ?? Number((pacePct / 100).toFixed(2));
	const paused = overrides.paused ?? false;
	return {
		studyDay: "2026-06-15",
		computedAtMs: localMs(2026, 6, 15, 11, 0),
		activeChatId: "c1",
		paused,
		soundEnabled: true,
		pillHidden: false,
		isWarmup: false,
		hasActiveExams: true,
		activeMinutes: 30,
		todayTargetMinutes: 250,
		todayProgressTEU: 1.5,
		paceProgressTEU: 1.5,
		todayTargetTEU: 6.25,
		todayProgressPct,
		todayRingPct: Math.min(100, todayProgressPct),
		isOvercharged: todayProgressPct >= 100,
		activeVelocity: 1.25,
		baselineVelocity: 1.5,
		requiredExamVelocity: 1.5,
		historicalVelocity: 1.33,
		vsPersonalPct: -6,
		checkAccuracyFactor: 1.0,
		passedChecks: 3,
		totalChecks: 3,
		cleanStreak: 3,
		paceMultiplier,
		pacePct,
		tier,
		pillLabel: formatPillLabel(todayProgressPct, paceMultiplier, pacePct, paused),
		examReadinessPct: 40,
		todayDeltaPct: 3.5,
		helperFriction: { active: false, minutes: 0, message: null },
		focus: { currentFocusBlockMinutes: 15, longestFocusBlockMinutes: 15, interruptionCount: 0, awayMinutes: 0 },
		...overrides,
	};
}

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
	disabled = false;
	style: Record<string, string> & { setProperty: (k: string, v: string) => void } = Object.assign(
		{} as Record<string, string>,
		{
			setProperty(this: Record<string, string>, k: string, v: string) {
				this[k] = v;
			},
		},
	);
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

function createBackendHarness(opts: {
	dataDir: string;
	sessions?: ChatRecord[];
}) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const abort = new AbortController();
	const sessions = opts.sessions ?? [];
	const listItems: ChatListItem[] = sessions.map((s) => ({
		id: s.id,
		title: s.title,
		kind: s.kind ?? "teach",
		createdAt: s.createdAt,
		updatedAt: s.updatedAt,
		busy: false,
		compacting: false,
		messageCount: s.messages.length,
		phase: "teach",
		pendingQuestion: false,
		pendingProblem: false,
	}));

	const ctx = {
		manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.4.0", minAppVersion: "0.7.0" },
		directory: opts.dataDir,
		dataDirectory: opts.dataDir,
		signal: abort.signal,
		cleanup: () => undefined,
		learning: {
			directory: opts.dataDir,
			listSessions: () => listItems,
			getSession: (id: string) => sessions.find((s) => s.id === id) ?? null,
			readGraphFile: () => null,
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
		handle(name: string, fn: (input: unknown) => unknown | Promise<unknown>) {
			handlers.set(name, fn);
			return () => handlers.delete(name);
		},
		events: {
			on: () => () => undefined,
			emit(topic: string, data?: unknown) {
				emitted.push({ topic, data });
			},
		},
	} as unknown as PluginBackendContext;

	const dispose = activateBackend(ctx);
	return {
		handlers,
		emitted,
		call: <T>(name: string, input?: unknown): Promise<T> => {
			const h = handlers.get(name);
			if (!h) throw new Error(`Missing handler: ${name}`);
			return Promise.resolve(h(input) as T);
		},
		dispose: () => {
			abort.abort();
			if (typeof dispose === "function") dispose();
		},
	};
}

describe("1. Winnable Exam-Crunch Baseline Velocity", () => {
	it("scales 6.25 TEU/day -> 1.50 TEU/hr & 250m target, caps 10 TEU/day -> 1.80 TEU/hr & 300m, and scores 1.25 TEU/hr at ~0.83x", () => {
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 9, 0);

		// 60m active study producing 1.25 TEU (1.25 TEU/hr, 100% check accuracy):
		// 4 solved practice problems (1.20 TEU) + 0.05 via a teach session with 1 user turn (0.04) -> let's use exact 1.25:
		// 4 solved practice (1.20) + 1 unconcluded thinking turn? Wait: let's build 1 practice session (4 solved = 1.20) + 1 teach (1 user turn = 0.04) = 1.24 TEU over 60m -> 1.24 TEU/hr (~0.83x)
		const practiceMsgs: unknown[] = [];
		for (let i = 0; i < 4; i += 1) {
			const ts = base + (i + 1) * 15 * 60_000;
			const callId = `c-${i}`;
			if (i === 0) {
				practiceMsgs.push({ id: "u0", role: "user", content: "Kezdjük", timestamp: base });
			}
			practiceMsgs.push({ id: `u-${i}-mid`, role: "user", content: "Gondolkodom", timestamp: ts - 7 * 60_000 });
			practiceMsgs.push({
				id: `a-${i}`,
				role: "assistant",
				timestamp: ts - 10_000,
				content: [{ type: "toolCall", id: callId, name: "conclude", arguments: { outcome: "solved" } }],
			});
			practiceMsgs.push({
				id: `r-${i}`,
				role: "toolResult",
				toolCallId: callId,
				toolName: "conclude",
				isError: false,
				timestamp: ts,
			});
		}

		// 6.25 TEU/day: 25 remaining / 4 study days = 6.25 TEU/day
		const snap625 = computeMomentumSnapshot({
			nowMs: base + 60 * 60_000,
			todayKey,
			dayStartHour: 4,
			sessions: [{ chatId: "p1", kind: "practice", messages: practiceMsgs }],
			roadmap: makeRoadmap({
				todayIso: todayKey,
				exams: [{ daysUntilExam: 4, bufferDays: 0, totalWorkTEU: 40, remainingWorkTEU: 25 }],
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		assert.equal(snap625.baselineVelocity, 1.5);
		assert.equal(snap625.requiredExamVelocity, 1.5);
		assert.equal(snap625.todayTargetMinutes, 250);
		assert.equal(snap625.todayTargetTEU, 6.25);
		// 1.20 TEU / 1h = 1.20 TEU/hr against 1.50 baseline -> 0.80x (honest behind/pressure, NOT 0.25x red!)
		assert.ok(snap625.paceMultiplier >= 0.78 && snap625.paceMultiplier <= 0.85, `expected ~0.80x, got ${snap625.paceMultiplier}x`);
		assert.equal(snap625.tier.id, "behind");
		// Ring reflects real material progress (1.20 / 6.25 = 19%), NOT inflated 90m floor (0.75 * 60/90 = 50%!)
		assert.ok(snap625.todayProgressPct <= 25, `expected honest ~19% ring, got ${snap625.todayProgressPct}%`);

		// 10 TEU/day: 20 remaining / 2 study days = 10.0 TEU/day -> effectiveStudyHours clamped to 5.0h -> velocity clamped to 1.80 TEU/hr
		const snap10 = computeMomentumSnapshot({
			nowMs: base + 60 * 60_000,
			todayKey,
			dayStartHour: 4,
			sessions: [{ chatId: "p1", kind: "practice", messages: practiceMsgs }],
			roadmap: makeRoadmap({
				todayIso: todayKey,
				exams: [{ daysUntilExam: 2, bufferDays: 0, totalWorkTEU: 30, remainingWorkTEU: 20 }],
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		assert.equal(snap10.baselineVelocity, 1.8);
		assert.equal(snap10.requiredExamVelocity, 1.8);
		assert.equal(snap10.todayTargetMinutes, 300);

		// Explicit dailyMinutesBudget IS honored
		const snapExplicit = computeMomentumSnapshot({
			nowMs: base + 60 * 60_000,
			todayKey,
			dayStartHour: 4,
			sessions: [{ chatId: "p1", kind: "practice", messages: practiceMsgs }],
			roadmap: makeRoadmap({
				todayIso: todayKey,
				exams: [{ daysUntilExam: 5, bufferDays: 0, totalWorkTEU: 20, remainingWorkTEU: 10 }],
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				pauses: [],
				dailyMinutesBudget: 120,
			},
		});
		// 2.0 TEU/day / 2.0h explicit budget = 1.0 TEU/hr, todayTargetMinutes = 120
		assert.equal(snapExplicit.todayTargetMinutes, 120);
		assert.equal(snapExplicit.requiredExamVelocity, 1.0);
		assert.equal(snapExplicit.baselineVelocity, 1.0);
	});
});

describe("2. 1-Line Reality Check inside Popover (Pill stays clean)", () => {
	it("formats Hungarian comma decimals, ETA at active/baseline rate, >12 óra cap, and done state", () => {
		const line = formatTodayRealityLine({
			todayProgressTEU: 1.5,
			todayTargetTEU: 6.25,
			activeVelocity: 1.25,
			baselineVelocity: 1.5,
		});
		assert.equal(line, "Ma: 1,5 / 6,3 tétel · ~3,8 óra ezen a tempón");

		// Low/zero activeVelocity falls back to max(0.5, baselineVelocity)
		const fallbackLine = formatTodayRealityLine({
			todayProgressTEU: 0,
			todayTargetTEU: 3.0,
			activeVelocity: 0.1,
			baselineVelocity: 1.5,
		});
		assert.equal(fallbackLine, "Ma: 0,0 / 3,0 tétel · ~2,0 óra ezen a tempón");

		// >12 hours cap
		const cappedLine = formatTodayRealityLine({
			todayProgressTEU: 0,
			todayTargetTEU: 10.0,
			activeVelocity: 0.5,
			baselineVelocity: 1.5,
		});
		assert.equal(cappedLine, "Ma: 0,0 / 10,0 tétel · >12 óra ezen a tempón");

		// Remaining <= 0.05 omits ETA
		const doneLine = formatTodayRealityLine({
			todayProgressTEU: 2.0,
			todayTargetTEU: 2.0,
			activeVelocity: 1.5,
			baselineVelocity: 1.5,
		});
		assert.equal(doneLine, "Ma: 2,0 / 2,0 tétel");

		// Target <= 0 returns null
		assert.equal(
			formatTodayRealityLine({
				todayProgressTEU: 0,
				todayTargetTEU: 0,
				activeVelocity: 1.0,
				baselineVelocity: 1.0,
			}),
			null,
		);
	});

	it("renders reality line in popover while keeping top-bar pill clean", async () => {
		await withStubDocument(async () => {
			const snap = makeSnap({
				todayProgressTEU: 1.5,
				todayTargetTEU: 6.25,
				activeVelocity: 1.25,
				baselineVelocity: 1.5,
			});
			let dialogContainer: StubElement | null = null;
			const actions = new Map<string, PluginAction>();
			const abort = new AbortController();

			const mockCtx = {
				manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.4.0", minAppVersion: "0.7.0" },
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
				call: async () => snap,
				onNotification: () => () => undefined,
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: { pathname: () => "/chat/c1", openSession: () => undefined, openHome: () => undefined, openView: () => undefined, openSettings: () => undefined },
				ui: {
					mountButton: (host: HTMLElement, props: { label: string; onClick?: () => void }) => {
						const b = new StubElement("button");
						b.textContent = props.label;
						if (props.onClick) b.addEventListener("click", props.onClick);
						(host as unknown as StubElement).replaceChildren(b);
						return { update: () => undefined, dispose: () => undefined };
					},
					mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: (props: PluginDialogProps) => {
						const dAbort = new AbortController();
						dialogContainer = new StubElement("div");
						if (typeof props.content === "function") {
							props.content(dialogContainer as unknown as HTMLElement, dAbort.signal);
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
				const pillAction = actions.get("exam-planner-momentum")!;
				assert.ok(pillAction.name.length <= MOMENTUM_MAX_PILL_CHARS);
				assert.equal(pillAction.name.includes("tétel"), false, "pill must NOT contain tétel");
				assert.equal(pillAction.name.includes("óra"), false, "pill must NOT contain óra");

				pillAction.run({ placement: "top-bar", surface: "session", sessionId: "c1", kind: "teaching" } as unknown as PluginActionContext);
				const realityEl = dialogContainer!.findOne((el) => el.getAttribute("data-ep-momentum-reality") === "true");
				assert.ok(realityEl, "popover must render reality check line");
				assert.equal(realityEl!.textContent, "Ma: 1,5 / 6,3 tétel · ~3,8 óra ezen a tempón");
			} finally {
				ctrl.dispose();
				abort.abort();
			}
		});
	});
});

describe("3. Day-Scoped resetAtMs & All 5 Arbiter Edge-Case Guards", () => {
	it("validates resetAtMs in store.ts and omits when absent", () => {
		const withoutReset = validateMomentumState({ studyDay: "2026-06-15", pauses: [] });
		assert.equal("resetAtMs" in withoutReset, false);

		const ts = localMs(2026, 6, 15, 11, 30);
		const withReset = validateMomentumState({ studyDay: "2026-06-15", pauses: [], resetAtMs: ts });
		assert.equal(withReset.resetAtMs, ts);

		assert.throws(() => validateMomentumState({ studyDay: "2026-06-15", pauses: [], resetAtMs: 0 }));
		assert.throws(() => validateMomentumState({ studyDay: "2026-06-15", pauses: [], resetAtMs: -10 }));
		assert.throws(() => validateMomentumState({ studyDay: "2026-06-15", pauses: [], resetAtMs: 123.45 }));
		assert.throws(() => validateMomentumState({ studyDay: "2026-06-15", pauses: [], resetAtMs: Number.NaN }));
	});

	it("ignores pre-cutoff spans, digests, unconcluded turns, quizzes, explain, pauses, away, friction, and milestone floor; counts post-cutoff cleanly", () => {
		const todayKey = "2026-06-15";
		const base = localMs(2026, 6, 15, 9, 0);
		const resetAtMs = base + 30 * 60_000; // 09:30

		const teachSession: MomentumSessionInput = {
			chatId: "teach-1",
			kind: "teach",
			messages: [
				{ id: "p0", role: "custom", customType: "probe-skipped", content: "", timestamp: base },
				{ id: "u1", role: "user", content: "Pre-reset 1", timestamp: base + 5 * 60_000 },
				{ id: "a1", role: "assistant", content: "Válasz 1", timestamp: base + 10 * 60_000 },
				{
					id: "q1a",
					role: "assistant",
					timestamp: base + 15 * 60_000 - 1000,
					content: [{ type: "toolCall", id: "q1", name: "quiz", arguments: { type: "check" } }],
				},
				{
					id: "q1r",
					role: "toolResult",
					toolCallId: "q1",
					toolName: "quiz",
					isError: false,
					details: { kind: "quiz", questionType: "check", correct: true },
					timestamp: base + 15 * 60_000,
				},
				{
					id: "e1a",
					role: "assistant",
					timestamp: base + 20 * 60_000 - 1000,
					content: [{ type: "toolCall", id: "e1", name: "explain", arguments: { type: "check" } }],
				},
				{
					id: "e1r",
					role: "toolResult",
					toolCallId: "e1",
					toolName: "explain",
					isError: false,
					details: { kind: "explain" },
					timestamp: base + 20 * 60_000,
				},
				// Message at 09:28 (2m before reset) to prove pre->post pair across resetAtMs does NOT form a span!
				{ id: "u-before", role: "user", content: "Before cutoff", timestamp: resetAtMs - 2 * 60_000 },
			],
			sideChats: [
				{
					messages: [
						{ at: base + 16 * 60_000 },
						{ at: base + 22 * 60_000 },
						{ at: base + 29 * 60_000 },
					],
				},
			],
		};

		const practiceSession: MomentumSessionInput = {
			chatId: "prac-1",
			kind: "practice",
			messages: [
				{ id: "pu1", role: "user", content: "Pre practice", timestamp: base + 5 * 60_000 },
				{ id: "pa1", role: "assistant", content: "Feladat", timestamp: base + 12 * 60_000 },
				{ id: "pu2", role: "custom", customType: "practice-thinking", content: "Tipp", timestamp: base + 25 * 60_000 },
			],
			practiceDigests: [
				{
					concludeCallId: "old-c1",
					chatId: "prac-1",
					timestamp: base + 15 * 60_000,
					studyDay: todayKey,
					outcome: "solved",
				},
			],
		};

		const topics = [
			{ id: "t-done", status: "understood" as const, lastReviewedAt: todayKey, linkedSessionIds: [] },
		];

		// Without resetAtMs: milestone floor (+0.35) and all morning work are counted
		const beforeReset = computeMomentumSnapshot({
			nowMs: resetAtMs + 1000,
			todayKey,
			dayStartHour: 4,
			activeChatId: "teach-1",
			sessions: [teachSession, practiceSession],
			topics,
			roadmap: makeRoadmap({
				todayIso: todayKey,
				exams: [{ daysUntilExam: 5, bufferDays: 0, totalWorkTEU: 20, remainingWorkTEU: 10 }],
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				pauses: [{ startMs: base + 6 * 60_000, endMs: base + 8 * 60_000 }],
				awayIntervals: [{ startMs: base + 12 * 60_000, endMs: base + 14 * 60_000 }],
			},
		});
		assert.equal(beforeReset.isWarmup, false);
		assert.ok(beforeReset.todayProgressTEU >= MOMENTUM_MILESTONE_FLOOR_TEU + 0.30);
		assert.equal(beforeReset.helperFriction.active, true);
		assert.equal(beforeReset.focus.interruptionCount, 1);

		// With resetAtMs at 09:30: boots cleanly at 1.00x / 0% warmup, 0 phantom milestone boost, 0 pre-reset friction/away
		const rightAfterReset = computeMomentumSnapshot({
			nowMs: resetAtMs + 60_000,
			todayKey,
			dayStartHour: 4,
			activeChatId: "teach-1",
			sessions: [teachSession, practiceSession],
			topics,
			roadmap: makeRoadmap({
				todayIso: todayKey,
				exams: [{ daysUntilExam: 5, bufferDays: 0, totalWorkTEU: 20, remainingWorkTEU: 10 }],
			}),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: {
				studyDay: todayKey,
				resetAtMs,
				pauses: [{ startMs: base + 6 * 60_000, endMs: base + 8 * 60_000 }],
				awayIntervals: [{ startMs: base + 12 * 60_000, endMs: base + 14 * 60_000 }],
			},
		});
		assert.equal(rightAfterReset.isWarmup, true);
		assert.equal(rightAfterReset.paceMultiplier, 1.0);
		assert.equal(rightAfterReset.todayProgressPct, 0);
		assert.equal(rightAfterReset.todayProgressTEU, 0);
		assert.equal(rightAfterReset.activeMinutes, 0);
		assert.equal(rightAfterReset.totalChecks, 0);
		assert.equal(rightAfterReset.helperFriction.active, false);
		assert.equal(rightAfterReset.focus.interruptionCount, 0);

		// Single post-cutoff message at resetAtMs + 2m must NOT bridge with u-before (resetAtMs - 2m)!
		const onePostMsg: MomentumSessionInput = {
			...teachSession,
			messages: [
				...teachSession.messages,
				{ id: "u-after-1", role: "user", content: "Első új üzenet", timestamp: resetAtMs + 2 * 60_000 },
			],
		};
		const snapSinglePost = computeMomentumSnapshot({
			nowMs: resetAtMs + 3 * 60_000,
			todayKey,
			dayStartHour: 4,
			sessions: [onePostMsg],
			topics,
			roadmap: makeRoadmap({ todayIso: todayKey }),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: { studyDay: todayKey, pauses: [], resetAtMs },
		});
		assert.equal(snapSinglePost.activeMinutes, 0, "pre->post gap across resetAtMs must NOT form an active span");
		assert.equal(snapSinglePost.todayProgressTEU, 0.04, "only post-reset user turn credited (no milestone ghost boost)");

		// Two post-cutoff messages + quiz DO form active span & credit cleanly
		const twoPostMsgs: MomentumSessionInput = {
			...teachSession,
			messages: [
				...onePostMsg.messages,
				{
					id: "q2a",
					role: "assistant",
					timestamp: resetAtMs + 7 * 60_000 - 1000,
					content: [{ type: "toolCall", id: "q2", name: "quiz", arguments: { type: "check" } }],
				},
				{
					id: "q2r",
					role: "toolResult",
					toolCallId: "q2",
					toolName: "quiz",
					isError: false,
					details: { kind: "quiz", questionType: "check", correct: true },
					timestamp: resetAtMs + 7 * 60_000,
				},
			],
		};
		const snapTwoPost = computeMomentumSnapshot({
			nowMs: resetAtMs + 8 * 60_000,
			todayKey,
			dayStartHour: 4,
			sessions: [twoPostMsgs],
			topics,
			roadmap: makeRoadmap({ todayIso: todayKey }),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			persisted: { studyDay: todayKey, pauses: [], resetAtMs },
		});
		assert.equal(snapTwoPost.isWarmup, false);
		assert.equal(snapTwoPost.activeMinutes, 5);
		assert.equal(snapTwoPost.totalChecks, 1);
		assert.equal(snapTwoPost.todayProgressTEU, 0.16);
	});

	it("backend action reset-today sets resetAtMs, clears today counters, preserves dailyHistory/soundEnabled/budget/seenBootIds, and drops resetAtMs on rollover", async () => {
		const dataDir = makeTempDir();
		const yesterday = "2026-06-14";
		const today = "2026-06-15";
		const tomorrow = "2026-06-16";

		const initialState = {
			version: 2,
			revision: 1,
			courses: [],
			topics: [],
			momentum: {
				studyDay: today,
				pauses: [{ startMs: localMs(2026, 6, 15, 9, 0), endMs: localMs(2026, 6, 15, 9, 10) }],
				awayIntervals: [{ startMs: localMs(2026, 6, 15, 9, 20), endMs: localMs(2026, 6, 15, 9, 25) }],
				microGlanceCount: 4,
				appOpenCount: 2,
				lessonOpenCount: 3,
				seenBootIds: ["boot-1"],
				todayRollup: {
					day: today,
					activeMin: 30,
					bestFocusMin: 20,
					awayCount: 1,
					awayMin: 5,
					microGlanceCount: 4,
					appOpenCount: 2,
					lessonOpenCount: 3,
					completedTeu: 1.0,
					progressPct: 50,
					pacePct: 100,
					paceMultiplier: 1.0,
					tier: "normal",
				},
				dailyHistory: [
					{
						day: yesterday,
						activeMin: 60,
						bestFocusMin: 40,
						awayCount: 1,
						awayMin: 2,
						microGlanceCount: 2,
						appOpenCount: 1,
						lessonOpenCount: 2,
						completedTeu: 2.0,
						progressPct: 100,
						pacePct: 110,
						paceMultiplier: 1.1,
						tier: "accelerated",
					},
				],
				soundEnabled: true,
				pillHidden: true,
				dailyMinutesBudget: 150,
			} satisfies MomentumPersistedState,
		};
		fs.writeFileSync(path.join(dataDir, "exam-planner.json"), JSON.stringify(initialState), "utf8");

		const harness = createBackendHarness({ dataDir });
		try {
			const resetSnap = await harness.call<MomentumSnapshot>("update-momentum-state", {
				action: "reset-today",
				todayIso: today,
			});
			assert.equal(resetSnap.isWarmup, true);
			assert.equal(resetSnap.todayProgressPct, 0);
			assert.equal(resetSnap.paceMultiplier, 1.0);
			const liveAfterReset = projectLiveMomentum(resetSnap, resetSnap.computedAtMs + 5 * 60_000, {
				isActive: true,
				isAiThinking: false,
			});
			assert.equal(liveAfterReset.paceMultiplier, 1.0);
			assert.equal(liveAfterReset.isWarmup, true);

			const savedAfterReset = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8"));
			const mom = savedAfterReset.momentum as MomentumPersistedState;
			assert.equal(mom.studyDay, today);
			assert.ok(typeof mom.resetAtMs === "number" && mom.resetAtMs > 0);
			assert.deepEqual(mom.pauses, []);
			assert.equal(mom.awayIntervals, undefined);
			assert.equal(mom.microGlanceCount, undefined);
			assert.equal(mom.appOpenCount, undefined);
			assert.equal(mom.lessonOpenCount, undefined);
			assert.equal(mom.todayRollup, undefined);
			assert.deepEqual(mom.seenBootIds, ["boot-1"]);
			assert.equal(mom.dailyHistory?.length, 1);
			assert.equal(mom.dailyHistory?.[0]?.day, yesterday);
			assert.equal(mom.soundEnabled, true);
			assert.equal(mom.pillHidden, true);
			assert.equal(mom.dailyMinutesBudget, 150);

			// Rollover to tomorrow drops resetAtMs cleanly
			await harness.call<MomentumSnapshot>("update-momentum-state", {
				action: "set-sound",
				soundEnabled: true,
				todayIso: tomorrow,
			});
			const savedAfterRollover = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8"));
			assert.equal(savedAfterRollover.momentum.studyDay, tomorrow);
			assert.equal(savedAfterRollover.momentum.resetAtMs, undefined);
		} finally {
			harness.dispose();
		}
	});
});

describe("4. Tier-Up Sound Cues, Quake very_behind Drop Cue & Custom Sound Pack RPC", () => {
	it("selectMomentumSoundCue fires on upward tier transitions, overcharge, and crossing down into very_behind; silent otherwise", () => {
		const sVeryBehind = makeSnap({ tierId: "very_behind" });
		const sBehind = makeSnap({ tierId: "behind" });
		const sNormal = makeSnap({ tierId: "normal" });
		const sAccel = makeSnap({ tierId: "accelerated" });
		const sUltra = makeSnap({ tierId: "ultra" });
		const sGodlike = makeSnap({ tierId: "godlike" });

		// Upward tier-ups
		assert.equal(selectMomentumSoundCue(sBehind, sNormal), "normal");
		assert.equal(selectMomentumSoundCue(sVeryBehind, sNormal), "normal");
		assert.equal(selectMomentumSoundCue(sNormal, sAccel), "accelerated");
		assert.equal(selectMomentumSoundCue(sAccel, sUltra), "ultra");
		assert.equal(selectMomentumSoundCue(sUltra, sGodlike), "godlike");
		assert.equal(selectMomentumSoundCue(sVeryBehind, sBehind), null);

		// Overcharge takes priority
		const sOvercharge = makeSnap({ tierId: "godlike", todayProgressPct: 105, isOvercharged: true });
		assert.equal(selectMomentumSoundCue(sNormal, sOvercharge), "overcharge");
		assert.equal(selectMomentumSoundCue(sOvercharge, sOvercharge), null);

		// Quake "Humiliation!" drop cue ONLY when crossing down into very_behind
		assert.equal(selectMomentumSoundCue(sBehind, sVeryBehind), "very_behind");
		assert.equal(selectMomentumSoundCue(sNormal, sVeryBehind), "very_behind");
		assert.equal(selectMomentumSoundCue(sVeryBehind, sVeryBehind), null);
		assert.equal(selectMomentumSoundCue(sNormal, sBehind), null);
		assert.equal(selectMomentumSoundCue(sGodlike, sUltra), null);

		// Same tier -> null
		assert.equal(selectMomentumSoundCue(sNormal, sNormal), null);
		assert.equal(selectMomentumSoundCue(sGodlike, sGodlike), null);

		// Guards: soundEnabled=false, paused, prev.isWarmup, next.isWarmup
		assert.equal(selectMomentumSoundCue(sBehind, makeSnap({ tierId: "normal", soundEnabled: false })), null);
		assert.equal(selectMomentumSoundCue(sBehind, makeSnap({ tierId: "normal", paused: true })), null);
		assert.equal(selectMomentumSoundCue(makeSnap({ tierId: "normal", isWarmup: true }), sAccel), null);
		assert.equal(selectMomentumSoundCue(sNormal, makeSnap({ tierId: "normal", isWarmup: true })), null);
		assert.equal(selectMomentumSoundCue(makeSnap({ tierId: "normal", isWarmup: true }), sVeryBehind), null);
	});

	it("playMomentumChime supports all 6 cues & playMomentumCue caches loader, plays Audio at 0.85, and falls back on null/rejection", async () => {
		const prevAudioCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
		const prevAudio = (globalThis as { Audio?: unknown }).Audio;
		let synthCount = 0;
		class StubAudioContext {
			currentTime = 0;
			destination = {};
			createOscillator() {
				synthCount += 1;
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
					gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined },
					connect: () => undefined,
				};
			}
			close() {
				return Promise.resolve();
			}
		}

		const playedAudio: Array<{ src: string; volume: number }> = [];
		let shouldRejectPlay = false;
		class StubAudio {
			src: string;
			volume = 1;
			constructor(src = "") {
				this.src = src;
			}
			play() {
				if (shouldRejectPlay) return Promise.reject(new Error("autoplay blocked"));
				playedAudio.push({ src: this.src, volume: this.volume });
				return Promise.resolve();
			}
		}

		(globalThis as { AudioContext?: unknown }).AudioContext = StubAudioContext;
		(globalThis as { Audio?: unknown }).Audio = StubAudio;

		try {
			const allCues: MomentumSoundCue[] = ["very_behind", "normal", "accelerated", "ultra", "godlike", "overcharge"];
			for (const cue of allCues) {
				assert.equal(playMomentumChime(cue), true, `chime failed for ${cue}`);
			}

			let loadCalls = 0;
			const loader = async (cue: MomentumSoundCue): Promise<ReadMomentumSoundResult> => {
				loadCalls += 1;
				if (cue === "ultra") return { mime: "audio/mpeg", base64: "SUQzAw==" };
				return null;
			};

			// First ultra load hits loader and plays Audio at 0.85
			assert.equal(await playMomentumCue("ultra", loader), true);
			assert.equal(loadCalls, 1);
			assert.equal(playedAudio.length, 1);
			assert.equal(playedAudio[0]!.src, "data:audio/mpeg;base64,SUQzAw==");
			assert.equal(playedAudio[0]!.volume, 0.85);

			// Second ultra call uses memory cache (0 extra loader calls)
			assert.equal(await playMomentumCue("ultra", loader), true);
			assert.equal(loadCalls, 1);
			assert.equal(playedAudio.length, 2);

			// Null miss is cached and falls back to WebAudio synth
			const synthBefore = synthCount;
			assert.equal(await playMomentumCue("very_behind", loader), true);
			assert.equal(loadCalls, 2);
			assert.ok(synthCount > synthBefore);
			assert.equal(await playMomentumCue("very_behind", loader), true);
			assert.equal(loadCalls, 2, "null miss must be cached");

			// Audio.play() rejection falls back cleanly to WebAudio synth
			shouldRejectPlay = true;
			const synthBeforeReject = synthCount;
			assert.equal(await playMomentumCue("ultra", loader), true);
			assert.ok(synthCount > synthBeforeReject, "rejected Audio.play() must fall back to synth chime");
		} finally {
			if (prevAudioCtx === undefined) delete (globalThis as { AudioContext?: unknown }).AudioContext;
			else (globalThis as { AudioContext?: unknown }).AudioContext = prevAudioCtx;
			if (prevAudio === undefined) delete (globalThis as { Audio?: unknown }).Audio;
			else (globalThis as { Audio?: unknown }).Audio = prevAudio;
		}
	});

	it("read-momentum-sound RPC whitelists cues, rejects path traversal, enforces 512 KiB cap, and reads .mp3/.wav/.ogg", async () => {
		const dataDir = makeTempDir();
		const soundsDir = path.join(dataDir, "sounds");
		fs.mkdirSync(soundsDir, { recursive: true });
		fs.writeFileSync(path.join(soundsDir, "ultra.mp3"), Buffer.from([0x49, 0x44, 0x33, 0x03]));
		fs.writeFileSync(path.join(soundsDir, "very_behind.mp3"), Buffer.from([0x49, 0x44, 0x33, 0x04]));
		fs.writeFileSync(path.join(soundsDir, "normal.wav"), Buffer.from("RIFF"));
		fs.writeFileSync(path.join(soundsDir, "godlike.mp3"), Buffer.alloc(512 * 1024 + 1, 0x41)); // oversized > 512 KiB
		fs.writeFileSync(path.join(soundsDir, "accelerated.ogg"), Buffer.alloc(0)); // empty

		const harness = createBackendHarness({ dataDir });
		try {
			// Path traversal & invalid cues rejected -> null
			assert.equal(await harness.call("read-momentum-sound", { cue: "../secret" }), null);
			assert.equal(await harness.call("read-momentum-sound", { cue: "unknown" }), null);
			assert.equal(await harness.call("read-momentum-sound", { cue: "" }), null);

			// Valid mp3
			const ultra = await harness.call<ReadMomentumSoundResult>("read-momentum-sound", { cue: "ultra" });
			assert.deepEqual(ultra, { mime: "audio/mpeg", base64: Buffer.from([0x49, 0x44, 0x33, 0x03]).toString("base64") });

			const veryBehind = await harness.call<ReadMomentumSoundResult>("read-momentum-sound", { cue: "very_behind" });
			assert.deepEqual(veryBehind, { mime: "audio/mpeg", base64: Buffer.from([0x49, 0x44, 0x33, 0x04]).toString("base64") });

			// Valid wav
			const normal = await harness.call<ReadMomentumSoundResult>("read-momentum-sound", { cue: "normal" });
			assert.deepEqual(normal, { mime: "audio/wav", base64: Buffer.from("RIFF").toString("base64") });

			// Missing, oversized (> 512 KiB), and empty -> null
			assert.equal(await harness.call("read-momentum-sound", { cue: "overcharge" }), null);
			assert.equal(await harness.call("read-momentum-sound", { cue: "godlike" }), null);
			assert.equal(await harness.call("read-momentum-sound", { cue: "accelerated" }), null);
		} finally {
			harness.dispose();
		}
	});

	it("popover wires Mai mérés nullázása button to reset-today and plays normal cue on Hang: Ki -> Hang: Be", async () => {
		await withStubDocument(async () => {
			const prevAudioCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
			let synthPlayed = 0;
			class StubAudioContext {
				currentTime = 0;
				destination = {};
				createOscillator() {
					synthPlayed += 1;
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
						gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined },
						connect: () => undefined,
					};
				}
				close() {
					return Promise.resolve();
				}
			}
			(globalThis as { AudioContext?: unknown }).AudioContext = StubAudioContext;

			const calls: Array<{ name: string; input: unknown }> = [];
			let snap = makeSnap({ soundEnabled: false });
			let dialogContainer: StubElement | null = null;
			const actions = new Map<string, PluginAction>();
			const abort = new AbortController();

			const mockCtx = {
				manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.4.0", minAppVersion: "0.7.0" },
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
				call: async (name: string, input: unknown) => {
					calls.push({ name, input });
					if (name === "read-momentum-sound") return null;
					if (name === "update-momentum-state" && (input as { action?: string })?.action === "set-sound") {
						snap = { ...snap, soundEnabled: Boolean((input as { soundEnabled?: boolean }).soundEnabled) };
					}
					return snap;
				},
				onNotification: () => () => undefined,
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: { pathname: () => "/chat/c1", openSession: () => undefined, openHome: () => undefined, openView: () => undefined, openSettings: () => undefined },
				ui: {
					mountButton: (host: HTMLElement, props: { label: string; onClick?: () => void }) => {
						const b = new StubElement("button");
						b.textContent = props.label;
						if (props.onClick) b.addEventListener("click", props.onClick);
						(host as unknown as StubElement).replaceChildren(b);
						return { update: () => undefined, dispose: () => undefined };
					},
					mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: (props: PluginDialogProps) => {
						const dAbort = new AbortController();
						dialogContainer = new StubElement("div");
						if (typeof props.content === "function") {
							props.content(dialogContainer as unknown as HTMLElement, dAbort.signal);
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
				actions.get("exam-planner-momentum")!.run({ placement: "top-bar", surface: "session", sessionId: "c1", kind: "teaching" } as unknown as PluginActionContext);

				const soundBtn = dialogContainer!.findOne((el) => el.tagName === "BUTTON" && el.textContent === "Hang: Ki");
				assert.ok(soundBtn, "Hang: Ki button must exist");
				soundBtn!.click();
				assert.ok(synthPlayed > 0, "toggling Hang: Ki -> Hang: Be must play normal cue immediately");
				await new Promise((r) => setTimeout(r, 20));

				const resetBtn = dialogContainer!.findOne((el) => el.tagName === "BUTTON" && el.textContent === "Mai mérés nullázása");
				assert.ok(resetBtn, "Mai mérés nullázása button must exist");
				resetBtn!.click();
				await new Promise((r) => setTimeout(r, 20));
				const resetCall = calls.find(
					(c) => c.name === "update-momentum-state" && (c.input as { action?: string })?.action === "reset-today",
				);
				assert.ok(resetCall, "clicking Mai mérés nullázása must call update-momentum-state reset-today");
			} finally {
				ctrl.dispose();
				abort.abort();
				if (prevAudioCtx === undefined) delete (globalThis as { AudioContext?: unknown }).AudioContext;
				else (globalThis as { AudioContext?: unknown }).AudioContext = prevAudioCtx;
			}
		});
	});

	it("regression: live projection drift neither swallows backend very_behind drop cue nor triggers phantom tier-up on unchanged hydrate", async () => {
		const prevAudio = (globalThis as { Audio?: unknown }).Audio;
		const playedCues: string[] = [];
		class StubAudio {
			src: string;
			volume = 1;
			constructor(src = "") {
				this.src = src;
			}
			play() {
				const b64 = this.src.split(",")[1] ?? "";
				playedCues.push(Buffer.from(b64, "base64").toString("utf8"));
				return Promise.resolve();
			}
		}
		(globalThis as { Audio?: unknown }).Audio = StubAudio;

		const t0 = localMs(2026, 6, 15, 11, 0);
		let fakeNow = t0;
		const notifListeners: Array<(e: PluginNotification) => void> = [];
		const resyncListeners: Array<() => void> = [];
		const abort = new AbortController();

		const behindSnap = makeSnap({
			computedAtMs: t0,
			activeMinutes: 40,
			todayProgressTEU: 0.65,
			paceProgressTEU: 0.65,
			baselineVelocity: 1.5,
			checkAccuracyFactor: 1.0,
			paceMultiplier: 0.65,
			pacePct: 65,
			tierId: "behind",
		});
		let currentHydrateSnap: MomentumSnapshot = behindSnap;

		const mockCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.4.0", minAppVersion: "0.7.0" },
			signal: abort.signal,
			cleanup: () => undefined,
			registerView: () => () => undefined,
			registerAction: () => () => undefined,
			placeAction: () => () => undefined,
			refreshActions: () => undefined,
			registerSettings: () => () => undefined,
			registerToolRenderer: () => () => undefined,
			call: async (name: string, input: unknown) => {
				if (name === "read-momentum-sound") {
					const cue = String((input as { cue?: string })?.cue ?? "");
					return { mime: "audio/mpeg", base64: Buffer.from(cue, "utf8").toString("base64") };
				}
				return currentHydrateSnap;
			},
			onNotification: (l: (e: PluginNotification) => void) => {
				notifListeners.push(l);
				return () => undefined;
			},
			onAppEvent: () => () => undefined,
			onResync: (l: () => void) => {
				resyncListeners.push(l);
				return () => undefined;
			},
			app: { pathname: () => "/chat/c1", openSession: () => undefined, openHome: () => undefined, openView: () => undefined, openSettings: () => undefined },
			ui: {
				mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
				mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
				openDialog: () => ({ update: () => undefined, dispose: () => undefined }),
			},
		} as unknown as PluginFrontendContext;

		const ctrl = registerMomentumTopBar(mockCtx, {
			liveTickMs: 15,
			clockTickMs: 0,
			awaySafetyFlushMs: 0,
			routePollMs: 0,
			now: () => fakeNow,
			windowTarget: null,
			documentTarget: null,
		});

		try {
			await new Promise((r) => setTimeout(r, 25));
			assert.equal(ctrl.getLatestSnapshot().tier.id, "behind");
			assert.deepEqual(playedCues, []);

			// (a) Live tick drifts displaySnapshot behind -> very_behind; subsequent backend very_behind MUST still fire once!
			fakeNow = t0 + 8 * 60_000;
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(ctrl.getLatestSnapshot().tier.id, "very_behind", "live projection should drift displaySnapshot to very_behind");
			assert.deepEqual(playedCues, [], "live projection itself must not play sound");

			const backendVeryBehind = makeSnap({
				computedAtMs: fakeNow,
				activeMinutes: 48,
				todayProgressTEU: 0.65,
				paceProgressTEU: 0.65,
				baselineVelocity: 1.5,
				checkAccuracyFactor: 1.0,
				paceMultiplier: 0.54,
				pacePct: 54,
				tierId: "very_behind",
			});
			for (const l of notifListeners) {
				l({ pluginId: "exam-planner", topic: "momentum-updated", data: backendVeryBehind });
			}
			await new Promise((r) => setTimeout(r, 20));
			assert.deepEqual(playedCues, ["very_behind"], "backend very_behind after live drift must fire drop cue once");

			// (b) Move backend to normal, clear playedCues, let live tick drift displaySnapshot normal -> behind,
			// then hydrate() returns unchanged backend normal -> MUST fire 0 phantom cues!
			const t1 = fakeNow + 60_000;
			fakeNow = t1;
			const normalSnap = makeSnap({
				computedAtMs: t1,
				activeMinutes: 40,
				todayProgressTEU: 0.9,
				paceProgressTEU: 0.9,
				baselineVelocity: 1.5,
				checkAccuracyFactor: 1.0,
				paceMultiplier: 0.9,
				pacePct: 90,
				tierId: "normal",
			});
			currentHydrateSnap = normalSnap;
			for (const l of notifListeners) {
				l({ pluginId: "exam-planner", topic: "momentum-updated", data: normalSnap });
			}
			await new Promise((r) => setTimeout(r, 20));
			playedCues.length = 0;

			fakeNow = t1 + 8 * 60_000;
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(ctrl.getLatestSnapshot().tier.id, "behind", "live projection should drift displaySnapshot normal -> behind");

			for (const l of resyncListeners) {
				l();
			}
			await new Promise((r) => setTimeout(r, 25));
			assert.deepEqual(playedCues, [], "unchanged hydrate returning normal after live drift must fire 0 phantom cues");
		} finally {
			ctrl.dispose();
			abort.abort();
			if (prevAudio === undefined) delete (globalThis as { Audio?: unknown }).Audio;
			else (globalThis as { Audio?: unknown }).Audio = prevAudio;
		}
	});
});

describe("5. Momentum Popover UX Polish (Readiness Card, Check %, Human Focus Clock, No vsPersonalPct)", () => {
	it("formatFocusClockHuman formats seconds, minutes+seconds, hours+minutes, and guards invalid input", () => {
		assert.equal(formatFocusClockHuman(0), "0 mp");
		assert.equal(formatFocusClockHuman(20), "20 mp");
		assert.equal(formatFocusClockHuman(59), "59 mp");
		assert.equal(formatFocusClockHuman(60), "1 p 00 mp");
		assert.equal(formatFocusClockHuman(245), "4 p 05 mp");
		assert.equal(formatFocusClockHuman(3599), "59 p 59 mp");
		assert.equal(formatFocusClockHuman(3600), "1 ó 00 p");
		assert.equal(formatFocusClockHuman(3900), "1 ó 05 p");
		assert.equal(formatFocusClockHuman(-5), "0 mp");
		assert.equal(formatFocusClockHuman(Number.NaN), "0 mp");
	});

	it("renders dedicated Teljes vizsga readiness card, omits vsPersonalPct, formats check %, and live-ticks human focus clock", async () => {
		await withStubDocument(async () => {
			const t0 = localMs(2026, 6, 15, 11, 0);
			let fakeNow = t0;
			let currentSnap = makeSnap({
				computedAtMs: t0,
				examReadinessPct: 17,
				todayDeltaPct: 8.9,
				vsPersonalPct: 119,
				passedChecks: 3.6,
				totalChecks: 6,
				focus: {
					currentFocusBlockMinutes: 20 / 60,
					longestFocusBlockMinutes: 59,
					interruptionCount: 2,
					awayMinutes: 1,
				},
			});

			let dialogContainer: StubElement | null = null;
			const actions = new Map<string, PluginAction>();
			const notifListeners: Array<(e: PluginNotification) => void> = [];
			const abort = new AbortController();

			const mockCtx = {
				manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.5.0", minAppVersion: "0.7.0" },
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
				call: async () => currentSnap,
				onNotification: (l: (e: PluginNotification) => void) => {
					notifListeners.push(l);
					return () => undefined;
				},
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: {
					pathname: () => "/chat/c1",
					openSession: () => undefined,
					openHome: () => undefined,
					openView: () => undefined,
					openSettings: () => undefined,
				},
				ui: {
					mountButton: (host: HTMLElement, props: { label: string; onClick?: () => void }) => {
						const b = new StubElement("button");
						b.textContent = props.label;
						if (props.onClick) b.addEventListener("click", props.onClick);
						(host as unknown as StubElement).replaceChildren(b);
						return { update: () => undefined, dispose: () => undefined };
					},
					mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: (props: PluginDialogProps) => {
						const dAbort = new AbortController();
						dialogContainer = new StubElement("div");
						if (typeof props.content === "function") {
							props.content(dialogContainer as unknown as HTMLElement, dAbort.signal);
						}
						return { update: () => undefined, dispose: () => dAbort.abort() };
					},
				},
			} as unknown as PluginFrontendContext;

			const ctrl = registerMomentumTopBar(mockCtx, {
				liveTickMs: 0,
				clockTickMs: 15,
				awaySafetyFlushMs: 0,
				routePollMs: 0,
				now: () => fakeNow,
				windowTarget: null,
				documentTarget: null,
			});

			try {
				await new Promise((r) => setTimeout(r, 20));
				actions.get("exam-planner-momentum")!.run({
					placement: "top-bar",
					surface: "session",
					sessionId: "c1",
					kind: "teaching",
				} as unknown as PluginActionContext);
				await new Promise((r) => setTimeout(r, 20));

				assert.ok(dialogContainer, "popover dialog must mount");
				const dialogEl = dialogContainer as StubElement;

				// 1. Dedicated Teljes vizsga readiness card
				const readinessCard = dialogEl.findOne(
					(el) => el.getAttribute("data-ep-momentum-readiness") === "true",
				);
				assert.ok(readinessCard, "readiness card must render with data-ep-momentum-readiness=true");
				assert.ok(readinessCard.className.includes("ep-mom-readiness-card"));
				assert.ok(readinessCard.textContent.includes("Teljes vizsga"));

				const pctEl = readinessCard.findOne((el) => el.getAttribute("data-ep-momentum-readiness-pct") === "true");
				assert.equal(pctEl?.textContent, "17%");

				const deltaEl = readinessCard.findOne((el) => el.getAttribute("data-ep-momentum-readiness-delta") === "true");
				assert.ok(deltaEl, "green delta badge must render when todayDeltaPct > 0.05");
				assert.ok(deltaEl.className.includes("ep-mom-readiness-delta"));
				assert.equal(deltaEl.textContent, "+8,9% ma");

				const fillEl = readinessCard.findOne((el) => el.getAttribute("data-ep-momentum-readiness-fill") === "true");
				assert.equal(fillEl?.style.width, "17%");

				// 2. Contradictory vsPersonalPct line removed from popover
				assert.equal(
					dialogEl.textContent.includes("Saját átlagodhoz képest"),
					false,
					"Saját átlagodhoz képest must NOT appear in popover",
				);

				// 3. Crisp percentage + count for checks (zero decimal fractions)
				const checksEl = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-checks") === "true");
				assert.equal(checksEl?.textContent, "Ellenőrzések ma: 6 db · 60%");
				assert.equal(dialogEl.textContent.includes("3,6/6"), false);

				// 4. Unambiguous Hungarian focus clock + live 1s tick in-place
				const focusLine = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-focus-line") === "true");
				assert.equal(focusLine?.textContent, "Fókusz: 20 mp · Legjobb ma: 59 p · 2 váltás");

				const clockEl = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-focus-clock") === "true")!;
				assert.equal(clockEl.textContent, "20 mp");

				fakeNow = t0 + 45_000; // 20s + 45s = 65s -> "1 p 05 mp"
				await new Promise((r) => setTimeout(r, 35));
				assert.equal(
					dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-focus-clock") === "true"),
					clockEl,
					"live tick must update clock textContent in-place without rebuilding DOM",
				);
				assert.equal(clockEl.textContent, "1 p 05 mp");

				// 5. Edge case: todayDeltaPct <= 0.05 omits delta badge while preserving readiness card
				currentSnap = makeSnap({
					computedAtMs: fakeNow,
					examReadinessPct: 42,
					todayDeltaPct: 0.05,
				});
				for (const l of notifListeners) {
					l({ pluginId: "exam-planner", topic: "momentum-updated", data: currentSnap });
				}
				const cardNoDelta = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-readiness") === "true")!;
				assert.equal(cardNoDelta.findOne((el) => el.getAttribute("data-ep-momentum-readiness-pct") === "true")?.textContent, "42%");
				assert.equal(cardNoDelta.findOne((el) => el.getAttribute("data-ep-momentum-readiness-delta") === "true"), null);
				assert.equal(cardNoDelta.findOne((el) => el.getAttribute("data-ep-momentum-readiness-fill") === "true")?.style.width, "42%");

				// 6. Edge case: examReadinessPct === null omits readiness card completely
				currentSnap = makeSnap({
					computedAtMs: fakeNow,
					examReadinessPct: null,
					todayDeltaPct: null,
				});
				for (const l of notifListeners) {
					l({ pluginId: "exam-planner", topic: "momentum-updated", data: currentSnap });
				}
				assert.equal(dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-readiness") === "true"), null);
			} finally {
				ctrl.dispose();
				abort.abort();
			}
		});
	});
});

describe("6. Bug 2: Live-drift recovery sound cue + 120s per-cue cooldown", () => {
	const createSoundHarness = (initialSnap: MomentumSnapshot, opts?: { liveTickMs?: number; soundCooldownMs?: number }) => {
		const prevAudio = (globalThis as { Audio?: unknown }).Audio;
		const playedCues: string[] = [];
		class StubAudio {
			src: string;
			volume = 1;
			constructor(src = "") {
				this.src = src;
			}
			play() {
				const b64 = this.src.split(",")[1] ?? "";
				playedCues.push(Buffer.from(b64, "base64").toString("utf8"));
				return Promise.resolve();
			}
		}
		(globalThis as { Audio?: unknown }).Audio = StubAudio;

		let fakeNow = initialSnap.computedAtMs;
		let currentHydrateSnap: MomentumSnapshot = initialSnap;
		const notifListeners: Array<(e: PluginNotification) => void> = [];
		const resyncListeners: Array<() => void> = [];
		const abort = new AbortController();

		const mockCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.5.0", minAppVersion: "0.7.0" },
			signal: abort.signal,
			cleanup: () => undefined,
			registerView: () => () => undefined,
			registerAction: () => () => undefined,
			placeAction: () => () => undefined,
			refreshActions: () => undefined,
			registerSettings: () => () => undefined,
			registerToolRenderer: () => () => undefined,
			call: async (name: string, input: unknown) => {
				if (name === "read-momentum-sound") {
					const cue = String((input as { cue?: string })?.cue ?? "");
					return { mime: "audio/mpeg", base64: Buffer.from(cue, "utf8").toString("base64") };
				}
				return currentHydrateSnap;
			},
			onNotification: (l: (e: PluginNotification) => void) => {
				notifListeners.push(l);
				return () => undefined;
			},
			onAppEvent: () => () => undefined,
			onResync: (l: () => void) => {
				resyncListeners.push(l);
				return () => undefined;
			},
			app: { pathname: () => "/chat/c1", openSession: () => undefined, openHome: () => undefined, openView: () => undefined, openSettings: () => undefined },
			ui: {
				mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
				mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
				openDialog: () => ({ update: () => undefined, dispose: () => undefined }),
			},
		} as unknown as PluginFrontendContext;

		const ctrl = registerMomentumTopBar(mockCtx, {
			liveTickMs: opts?.liveTickMs ?? 15,
			clockTickMs: 0,
			awaySafetyFlushMs: 0,
			routePollMs: 0,
			...(opts?.soundCooldownMs !== undefined ? { soundCooldownMs: opts.soundCooldownMs } : {}),
			now: () => fakeNow,
			windowTarget: null,
			documentTarget: null,
		});

		const emitSnap = (snap: MomentumSnapshot) => {
			currentHydrateSnap = snap;
			for (const l of notifListeners) {
				l({ pluginId: "exam-planner", topic: "momentum-updated", data: snap });
			}
		};

		const triggerResync = () => {
			for (const l of resyncListeners) l();
		};

		const dispose = () => {
			ctrl.dispose();
			abort.abort();
			if (prevAudio === undefined) delete (globalThis as { Audio?: unknown }).Audio;
			else (globalThis as { Audio?: unknown }).Audio = prevAudio;
		};

		return {
			ctrl,
			playedCues,
			getNow: () => fakeNow,
			setNow: (ms: number) => {
				fakeNow = ms;
			},
			setHydrateSnap: (snap: MomentumSnapshot) => {
				currentHydrateSnap = snap;
			},
			emitSnap,
			triggerResync,
			dispose,
		};
	};

	it("1. live drift down from accelerated -> normal + new quiz back to accelerated MUST play accelerated cue", async () => {
		assert.equal(
			MOMENTUM_SOUND_COOLDOWN_MS,
			120_000,
			"MOMENTUM_SOUND_COOLDOWN_MS must be exported as 120_000",
		);

		const t0 = localMs(2026, 6, 15, 11, 0);
		const accelSnap = makeSnap({
			computedAtMs: t0,
			activeMinutes: 40,
			todayProgressTEU: 1.12,
			paceProgressTEU: 1.12,
			baselineVelocity: 1.5,
			checkAccuracyFactor: 1.0,
			passedChecks: 3,
			totalChecks: 3,
			paceMultiplier: 1.08,
			pacePct: 108,
			tierId: "accelerated",
		});

		const h = createSoundHarness(accelSnap, { liveTickMs: 15 });
		try {
			await new Promise((r) => setTimeout(r, 30));
			assert.equal(h.ctrl.getLatestSnapshot().tier.id, "accelerated");
			assert.deepEqual(h.playedCues, []);

			// Live projection drifts displaySnapshot down from accelerated -> normal (silent)
			h.setNow(t0 + 6 * 60_000);
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(
				h.ctrl.getLatestSnapshot().tier.id,
				"normal",
				`expected live drift to normal, got ${h.ctrl.getLatestSnapshot().tier.id}`,
			);
			assert.deepEqual(h.playedCues, [], "live drift downward must not play sound");

			// Learner completes a new quiz -> backend emits accelerated with increased paceProgressTEU & totalChecks
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					activeMinutes: 46,
					todayProgressTEU: 1.24,
					paceProgressTEU: 1.24,
					baselineVelocity: 1.5,
					checkAccuracyFactor: 1.0,
					passedChecks: 4,
					totalChecks: 4,
					paceMultiplier: 1.06,
					pacePct: 106,
					tierId: "accelerated",
				}),
			);
			await new Promise((r) => setTimeout(r, 25));
			assert.deepEqual(
				h.playedCues,
				["accelerated"],
				"returning to accelerated with real new progress after live drift MUST play accelerated cue",
			);
		} finally {
			h.dispose();
		}
	});

	it("2. 120s per-cue cooldown suppresses rapid oscillation and re-arms after 120s", async () => {
		const t0 = localMs(2026, 6, 15, 11, 0);
		const normal0 = makeSnap({
			computedAtMs: t0,
			activeMinutes: 40,
			todayProgressTEU: 0.9,
			paceProgressTEU: 0.9,
			passedChecks: 2,
			totalChecks: 2,
			pacePct: 92,
			tierId: "normal",
		});

		const h = createSoundHarness(normal0, { liveTickMs: 0 });
		try {
			await new Promise((r) => setTimeout(r, 25));
			assert.deepEqual(h.playedCues, []);

			// First normal -> accelerated at t0 + 10s: plays
			h.setNow(t0 + 10_000);
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					todayProgressTEU: 1.1,
					paceProgressTEU: 1.1,
					passedChecks: 3,
					totalChecks: 3,
					pacePct: 105,
					tierId: "accelerated",
				}),
			);
			await new Promise((r) => setTimeout(r, 20));
			assert.deepEqual(h.playedCues, ["accelerated"]);

			// Drop back to normal at t0 + 30s
			h.setNow(t0 + 30_000);
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					todayProgressTEU: 1.1,
					paceProgressTEU: 1.1,
					passedChecks: 3,
					totalChecks: 3,
					pacePct: 96,
					tierId: "normal",
				}),
			);
			await new Promise((r) => setTimeout(r, 20));

			// Return to accelerated at t0 + 70s (60s < 120s cooldown): MUST be suppressed!
			h.setNow(t0 + 70_000);
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					todayProgressTEU: 1.25,
					paceProgressTEU: 1.25,
					passedChecks: 4,
					totalChecks: 4,
					pacePct: 106,
					tierId: "accelerated",
				}),
			);
			await new Promise((r) => setTimeout(r, 20));
			assert.deepEqual(h.playedCues, ["accelerated"], "rapid re-entry within 120s cooldown must be suppressed");

			// Drop back to normal at t0 + 100s, then re-enter accelerated at t0 + 131s (121s >= 120s): MUST play again!
			h.setNow(t0 + 100_000);
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					todayProgressTEU: 1.25,
					paceProgressTEU: 1.25,
					passedChecks: 4,
					totalChecks: 4,
					pacePct: 95,
					tierId: "normal",
				}),
			);
			h.setNow(t0 + 131_000);
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					todayProgressTEU: 1.4,
					paceProgressTEU: 1.4,
					passedChecks: 5,
					totalChecks: 5,
					pacePct: 108,
					tierId: "accelerated",
				}),
			);
			await new Promise((r) => setTimeout(r, 20));
			assert.deepEqual(h.playedCues, ["accelerated", "accelerated"], "cue must re-arm after 120s cooldown");
		} finally {
			h.dispose();
		}
	});

	it("3. per-cue independence: accelerated -> ultra -> godlike within 30s all play", async () => {
		const t0 = localMs(2026, 6, 15, 11, 0);
		const h = createSoundHarness(makeSnap({ computedAtMs: t0, pacePct: 95, tierId: "normal" }), { liveTickMs: 0 });
		try {
			await new Promise((r) => setTimeout(r, 25));

			h.setNow(t0 + 5_000);
			h.emitSnap(makeSnap({ computedAtMs: h.getNow(), pacePct: 108, tierId: "accelerated", paceProgressTEU: 1.6 }));
			h.setNow(t0 + 15_000);
			h.emitSnap(makeSnap({ computedAtMs: h.getNow(), pacePct: 125, tierId: "ultra", paceProgressTEU: 1.9 }));
			h.setNow(t0 + 25_000);
			h.emitSnap(makeSnap({ computedAtMs: h.getNow(), pacePct: 148, tierId: "godlike", paceProgressTEU: 2.3 }));
			await new Promise((r) => setTimeout(r, 25));

			assert.deepEqual(h.playedCues, ["accelerated", "ultra", "godlike"]);
		} finally {
			h.dispose();
		}
	});

	it("4. phantom rebound on hydrate/resync with 0 new progress stays silent, while very_behind confirmation plays once", async () => {
		const t0 = localMs(2026, 6, 15, 11, 0);
		const accelSnap = makeSnap({
			computedAtMs: t0,
			activeMinutes: 40,
			todayProgressTEU: 1.12,
			paceProgressTEU: 1.12,
			baselineVelocity: 1.5,
			checkAccuracyFactor: 1.0,
			passedChecks: 3,
			totalChecks: 3,
			paceMultiplier: 1.08,
			pacePct: 108,
			tierId: "accelerated",
		});

		const h = createSoundHarness(accelSnap, { liveTickMs: 15 });
		try {
			await new Promise((r) => setTimeout(r, 30));
			assert.equal(h.ctrl.getLatestSnapshot().tier.id, "accelerated");

			// Drift displaySnapshot down to normal via live tick
			h.setNow(t0 + 6 * 60_000);
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(h.ctrl.getLatestSnapshot().tier.id, "normal");

			// Resync / hydrate returns the SAME accelerated snapshot (0 new progress!) -> MUST stay silent
			h.triggerResync();
			await new Promise((r) => setTimeout(r, 25));
			assert.deepEqual(h.playedCues, [], "phantom rebound with 0 new progress must stay silent");

			// Now drop to behind, let live tick drift to very_behind, then backend confirms very_behind -> plays once
			const t1 = t0 + 10 * 60_000;
			h.setNow(t1);
			h.emitSnap(
				makeSnap({
					computedAtMs: t1,
					activeMinutes: 40,
					todayProgressTEU: 0.65,
					paceProgressTEU: 0.65,
					baselineVelocity: 1.5,
					checkAccuracyFactor: 1.0,
					paceMultiplier: 0.65,
					pacePct: 65,
					tierId: "behind",
				}),
			);
			await new Promise((r) => setTimeout(r, 20));
			assert.deepEqual(h.playedCues, []);

			h.setNow(t1 + 8 * 60_000);
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(h.ctrl.getLatestSnapshot().tier.id, "very_behind");
			assert.deepEqual(h.playedCues, []);

			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					activeMinutes: 48,
					todayProgressTEU: 0.65,
					paceProgressTEU: 0.65,
					baselineVelocity: 1.5,
					checkAccuracyFactor: 1.0,
					paceMultiplier: 0.54,
					pacePct: 54,
					tierId: "very_behind",
				}),
			);
			await new Promise((r) => setTimeout(r, 20));
			assert.deepEqual(h.playedCues, ["very_behind"]);
		} finally {
			h.dispose();
		}
	});

	it("5. overcharge plays one-shot without cooldown interference, and reset-today (warmup) / new studyDay clears cooldown", async () => {
		const t0 = localMs(2026, 6, 15, 11, 0);
		const h = createSoundHarness(
			makeSnap({ computedAtMs: t0, pacePct: 95, tierId: "normal", todayProgressPct: 80, isOvercharged: false }),
			{ liveTickMs: 0 },
		);
		try {
			await new Promise((r) => setTimeout(r, 25));

			// Play accelerated at t0 + 5s (arms 120s cooldown for accelerated)
			h.setNow(t0 + 5_000);
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					pacePct: 108,
					tierId: "accelerated",
					todayProgressPct: 90,
					isOvercharged: false,
				}),
			);
			await new Promise((r) => setTimeout(r, 20));
			assert.deepEqual(h.playedCues, ["accelerated"]);

			// Cross overcharge at t0 + 10s -> plays overcharge once
			h.setNow(t0 + 10_000);
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					pacePct: 108,
					tierId: "accelerated",
					todayProgressPct: 105,
					isOvercharged: true,
				}),
			);
			h.setNow(t0 + 15_000);
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					pacePct: 108,
					tierId: "accelerated",
					todayProgressPct: 112,
					isOvercharged: true,
				}),
			);
			await new Promise((r) => setTimeout(r, 20));
			assert.deepEqual(h.playedCues, ["accelerated", "overcharge"]);

			// Reset-today puts snapshot back into warmup -> clears cooldown map!
			h.setNow(t0 + 20_000);
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					isWarmup: true,
					pacePct: 100,
					tierId: "normal",
					todayProgressPct: 0,
					isOvercharged: false,
				}),
			);
			// Exit warmup to normal, then hit accelerated at t0 + 30s (only 25s after first accelerated!) -> MUST play!
			h.setNow(t0 + 25_000);
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					isWarmup: false,
					pacePct: 95,
					tierId: "normal",
					todayProgressPct: 10,
					isOvercharged: false,
				}),
			);
			h.setNow(t0 + 30_000);
			h.emitSnap(
				makeSnap({
					computedAtMs: h.getNow(),
					isWarmup: false,
					pacePct: 108,
					tierId: "accelerated",
					todayProgressPct: 20,
					isOvercharged: false,
				}),
			);
			await new Promise((r) => setTimeout(r, 25));
			assert.deepEqual(
				h.playedCues,
				["accelerated", "overcharge", "accelerated"],
				"reset-today warmup transition must clear per-cue cooldown map",
			);
		} finally {
			h.dispose();
		}
	});

	it("6. deterministic property-based sound cue state-machine (180 seeded steps on real registerMomentumTopBar)", async () => {
		// Seeded Mulberry32 PRNG
		let seed = 0x534f554e;
		const rng = () => {
			seed = (seed + 0x6d2b79f5) >>> 0;
			let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};

		const flushMicrotasks = async () => {
			for (let i = 0; i < 6; i += 1) {
				await Promise.resolve();
			}
		};

		// Deterministically intercept ONLY the unique liveTickMs sentinel so we can fire the real live-tick callback synchronously
		const LIVE_TICK_SENTINEL_MS = 77_777;
		const realSetInterval = globalThis.setInterval;
		const realClearInterval = globalThis.clearInterval;
		let capturedLiveTick: (() => void) | null = null;
		const sentinelHandle = { __sentinel: true, unref: () => undefined } as unknown as ReturnType<typeof setInterval>;

		globalThis.setInterval = ((fn: (...args: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
			if (ms === LIVE_TICK_SENTINEL_MS) {
				capturedLiveTick = () => fn(...rest);
				return sentinelHandle;
			}
			return realSetInterval(fn, ms, ...rest);
		}) as typeof setInterval;
		globalThis.clearInterval = ((id?: ReturnType<typeof setInterval>) => {
			if (id === sentinelHandle) {
				capturedLiveTick = null;
				return;
			}
			return realClearInterval(id);
		}) as typeof clearInterval;

		const dayKeys = ["2026-06-15", "2026-06-16", "2026-06-17"];
		let dayIdx = 0;
		let nowMs = localMs(2026, 6, 15, 9, 0);
		let activeMinutes = 35;
		let paceProgressTEU = 0.85;
		let totalChecks = 3;
		let passedChecks = 3;
		let paused = false;
		let isWarmup = false;
		let soundEnabled = true;
		let todayProgressPct = 45;
		let isOvercharged = false;
		const baselineVelocity = 1.5;

		// Algebraically consistent snapshot builder: pacePct always matches computePacedVelocity so
		// live projection strictly drifts downward (exact same physics as real backend computeMomentumSnapshot).
		const buildCurrentSnap = (): MomentumSnapshot => {
			const pacePct = isWarmup
				? 100
				: Math.round(
						Math.min(3.0, Math.max(0, computePacedVelocity(paceProgressTEU, activeMinutes, baselineVelocity) / baselineVelocity)) *
							100,
					);
			const tier = classifyMomentumTier(pacePct);
			const paceMultiplier = Number((pacePct / 100).toFixed(2));
			return makeSnap({
				studyDay: dayKeys[dayIdx]!,
				computedAtMs: nowMs,
				activeMinutes,
				todayProgressTEU: paceProgressTEU,
				paceProgressTEU,
				baselineVelocity,
				checkAccuracyFactor: 1.0,
				passedChecks,
				totalChecks,
				paused,
				isWarmup,
				soundEnabled,
				todayProgressPct,
				todayRingPct: Math.min(100, todayProgressPct),
				isOvercharged,
				paceMultiplier,
				pacePct,
				tier,
			});
		};

		let lastEmittedBaseSnap = buildCurrentSnap();
		const h = createSoundHarness(lastEmittedBaseSnap, {
			liveTickMs: LIVE_TICK_SENTINEL_MS,
			soundCooldownMs: MOMENTUM_SOUND_COOLDOWN_MS,
		});

		try {
			await flushMicrotasks();
			assert.equal(typeof capturedLiveTick, "function", "liveTick callback must be registered");
			assert.deepEqual(h.playedCues, [], "initial hydration must play 0 cues");

			// Independent oracle tracking per-cue cooldown & one-shot overcharge across 180 steps
			const lastTierCueAt = new Map<string, number>();
			let overchargeFiredInEpoch = false;
			let liveDriftCount = 0;
			let driftRecoveryCueCount = 0;
			let zeroProgressReboundCount = 0;
			let cooldownSuppressCount = 0;
			let resetOrRolloverCount = 0;
			let overchargeCount = 0;

			const STEPS = 180;
			for (let step = 0; step < STEPS; step += 1) {
				const advanceSec = 5 + Math.floor(rng() * 176); // 5s..180s
				nowMs += advanceSec * 1000;
				h.setNow(nowMs);

				const prevCuesLen: number = h.playedCues.length;
				const prevDisplayTier = h.ctrl.getLatestSnapshot().tier.id;
				const prevBaseSnap = lastEmittedBaseSnap;
				const roll = rng();

				let actionKind:
					| "live-drift"
					| "zero-rebound"
					| "quiz-update"
					| "overcharge"
					| "pause-toggle"
					| "sound-toggle"
					| "reset-today"
					| "day-rollover";

				if (roll < 0.22) {
					actionKind = "live-drift";
				} else if (roll < 0.36) {
					actionKind = "zero-rebound";
				} else if (roll < 0.72) {
					actionKind = "quiz-update";
				} else if (roll < 0.80) {
					actionKind = "overcharge";
				} else if (roll < 0.86) {
					actionKind = "pause-toggle";
				} else if (roll < 0.90) {
					actionKind = "sound-toggle";
				} else if (roll < 0.96) {
					actionKind = "reset-today";
				} else {
					actionKind = "day-rollover";
				}

				if (actionKind === "live-drift") {
					// Advance extra minutes so live projection genuinely drifts downward when active
					nowMs += 6 * 60_000;
					h.setNow(nowMs);
					capturedLiveTick!();
					await flushMicrotasks();
					liveDriftCount += 1;
					assert.equal(
						h.playedCues.length,
						prevCuesLen,
						`step ${step}: live-tick projection must NEVER play sound`,
					);
					continue;
				}

				if (actionKind === "zero-rebound") {
					// Hydrate/resync returning identical last baseSnapshot (0 new progress)
					h.setHydrateSnap(prevBaseSnap);
					h.triggerResync();
					await flushMicrotasks();
					const emitted = h.playedCues.slice(prevCuesLen);
					zeroProgressReboundCount += 1;
					assert.deepEqual(
						emitted,
						[],
						`step ${step}: zero-progress hydrate/resync rebound after drift (${prevDisplayTier} -> ${prevBaseSnap.tier.id}) must stay silent`,
					);
					continue;
				}

				const wasWarmup = isWarmup;
				const prevStudyDay = dayKeys[dayIdx]!;

				if (actionKind === "quiz-update") {
					// Sweep full 40..160 pacePct while keeping activeMinutes >= 40 and TEU/minutes monotonic & algebraically exact
					const targetPct = 40 + Math.floor(rng() * 121); // 40..160
					activeMinutes = Math.max(40, activeMinutes);
					const currentPct = Math.round(
						Math.min(3.0, Math.max(0, computePacedVelocity(paceProgressTEU, activeMinutes, baselineVelocity) / baselineVelocity)) *
							100,
					);
					if (targetPct >= currentPct) {
						const neededTeu = Number(((targetPct / 100) * baselineVelocity * (activeMinutes / 60)).toFixed(2));
						paceProgressTEU = Number(Math.max(paceProgressTEU + 0.12, neededTeu).toFixed(2));
						totalChecks += 1;
						passedChecks += 1;
						todayProgressPct = Math.min(200, todayProgressPct + 6);
					} else {
						const neededMin = Math.round((paceProgressTEU / ((targetPct / 100) * baselineVelocity)) * 60);
						if (neededMin <= 420) {
							activeMinutes = Math.max(activeMinutes + 2, neededMin);
						} else {
							// Cap reached: advance to a fresh studyDay cleanly
							dayIdx = (dayIdx + 1) % dayKeys.length;
							if (dayKeys[dayIdx] === prevStudyDay) dayIdx = (dayIdx + 1) % dayKeys.length;
							activeMinutes = 40;
							paceProgressTEU = Number(((targetPct / 100) * baselineVelocity * (activeMinutes / 60)).toFixed(2));
							totalChecks = 2;
							passedChecks = 2;
							todayProgressPct = 20;
							isOvercharged = false;
							resetOrRolloverCount += 1;
						}
					}
					isWarmup = false;
					if (todayProgressPct >= 100) isOvercharged = true;
				} else if (actionKind === "overcharge") {
					isWarmup = false;
					paceProgressTEU = Number((paceProgressTEU + 0.25).toFixed(2));
					totalChecks += 1;
					passedChecks += 1;
					todayProgressPct = Math.max(105, todayProgressPct + 10);
					isOvercharged = true;
				} else if (actionKind === "pause-toggle") {
					paused = !paused;
				} else if (actionKind === "sound-toggle") {
					// Spend ~80% of steps with sound enabled while still exercising muted transitions
					soundEnabled = soundEnabled ? rng() > 0.45 : true;
				} else if (actionKind === "reset-today") {
					isWarmup = true;
					paused = false;
					activeMinutes = 0;
					paceProgressTEU = 0;
					totalChecks = 0;
					passedChecks = 0;
					todayProgressPct = 0;
					isOvercharged = false;
					resetOrRolloverCount += 1;
				} else if (actionKind === "day-rollover") {
					dayIdx = (dayIdx + 1) % dayKeys.length;
					if (dayKeys[dayIdx] === prevStudyDay) {
						dayIdx = (dayIdx + 1) % dayKeys.length;
					}
					isWarmup = false;
					paused = false;
					activeMinutes = 25;
					paceProgressTEU = 0.6;
					totalChecks = 2;
					passedChecks = 2;
					todayProgressPct = 20;
					isOvercharged = false;
					resetOrRolloverCount += 1;
				}

				const nextSnap = buildCurrentSnap();
				lastEmittedBaseSnap = nextSnap;
				const clearedEpoch = nextSnap.studyDay !== prevStudyDay || (nextSnap.isWarmup && !wasWarmup);
				if (clearedEpoch) {
					lastTierCueAt.clear();
					overchargeFiredInEpoch = false;
				}

				// Detect whether a tier cue would have been suppressed by cooldown
				const expectedRaw = selectMomentumSoundCue(h.ctrl.getLatestSnapshot(), nextSnap);
				if (
					expectedRaw !== null &&
					expectedRaw !== "overcharge" &&
					lastTierCueAt.has(expectedRaw) &&
					nowMs - lastTierCueAt.get(expectedRaw)! < MOMENTUM_SOUND_COOLDOWN_MS
				) {
					cooldownSuppressCount += 1;
				}

				const displayBeforeEmit = h.ctrl.getLatestSnapshot();
				h.emitSnap(nextSnap);
				await flushMicrotasks();

				const emitted = h.playedCues.slice(prevCuesLen);
				assert.ok(emitted.length <= 1, `step ${step}: at most 1 cue per snapshot`);

				if (nextSnap.paused || nextSnap.isWarmup || !nextSnap.soundEnabled) {
					assert.deepEqual(
						emitted,
						[],
						`step ${step}: ZERO cues allowed when paused=${nextSnap.paused}, isWarmup=${nextSnap.isWarmup}, soundEnabled=${nextSnap.soundEnabled}`,
					);
				}

				for (const cue of emitted) {
					if (cue === "overcharge") {
						assert.equal(
							overchargeFiredInEpoch,
							false,
							`step ${step}: overcharge must NEVER fire twice without reset-today/day rollover`,
						);
						overchargeFiredInEpoch = true;
						overchargeCount += 1;
					} else {
						const lastAt = lastTierCueAt.get(cue);
						assert.ok(
							lastAt === undefined || nowMs - lastAt >= MOMENTUM_SOUND_COOLDOWN_MS,
							`step ${step}: duplicate tier cue "${cue}" fired after ${lastAt !== undefined ? nowMs - lastAt : 0}ms (< ${MOMENTUM_SOUND_COOLDOWN_MS}ms)`,
						);
						lastTierCueAt.set(cue, nowMs);
						if (displayBeforeEmit.tier.id !== prevBaseSnap.tier.id && nextSnap.tier.id === prevBaseSnap.tier.id) {
							driftRecoveryCueCount += 1;
						}
					}
				}
			}

			// C-03 non-vacuity checks: verify all state-machine paths were genuinely exercised
			assert.ok(h.playedCues.length >= 8, `expected >= 8 real cues played, got ${h.playedCues.length}`);
			assert.ok(liveDriftCount >= 10, `expected >= 10 live drifts, got ${liveDriftCount}`);
			assert.ok(zeroProgressReboundCount >= 5, `expected >= 5 zero-progress rebounds, got ${zeroProgressReboundCount}`);
			assert.ok(resetOrRolloverCount >= 3, `expected >= 3 resets/rollovers, got ${resetOrRolloverCount}`);
			assert.ok(overchargeCount >= 1, `expected >= 1 overcharge, got ${overchargeCount}`);
			assert.ok(
				cooldownSuppressCount >= 1 || driftRecoveryCueCount >= 1,
				`expected cooldown suppression or drift recovery exercise (suppressed=${cooldownSuppressCount}, driftRecovery=${driftRecoveryCueCount})`,
			);
		} finally {
			h.dispose();
			globalThis.setInterval = realSetInterval;
			globalThis.clearInterval = realClearInterval;
		}
	});
});

describe("7. Dual Speedometer UI: formatScheduleConstraintLine, popover explainability, neutral route & away live-tick sound", () => {
	it("1. formatScheduleConstraintLine returns exact Hungarian explainability line only when schedule constrains studyPace", () => {
		const constrained = makeSnap({
			studyPaceMultiplier: 1.05,
			schedulePaceMultiplier: 0.59,
			paceMultiplier: 0.59,
			pacePct: 59,
			tierId: "very_behind",
			scheduleElapsedPct: 83,
			scheduleDonePct: 49,
			isWarmup: false,
			paused: false,
			isOvercharged: false,
			hasActiveExams: true,
		});
		assert.equal(
			formatScheduleConstraintLine(constrained),
			"Nap 83%-a eltelt, 49% kész · aktív tempód: 1.05x",
		);

		// On-track (diff < 0.03): returns null
		assert.equal(
			formatScheduleConstraintLine(makeSnap({
				...constrained,
				paceMultiplier: 1.03,
				schedulePaceMultiplier: 1.03,
			})),
			null,
		);
		// Overcharged: returns null
		assert.equal(formatScheduleConstraintLine({ ...constrained, isOvercharged: true }), null);
		// Paused: returns null
		assert.equal(formatScheduleConstraintLine({ ...constrained, paused: true }), null);
		// Warmup: returns null
		assert.equal(formatScheduleConstraintLine({ ...constrained, isWarmup: true }), null);
		// No active exams: returns null
		assert.equal(formatScheduleConstraintLine({ ...constrained, hasActiveExams: false }), null);
	});

	it("2. FocusTelemetryTracker.getIsNeutralActive tracks /plugins/flashcards & /plugins/image-occlusion focus state", () => {
		let currentPath = "/chat/c1";
		let hasFocus = true;
		let visState = "visible";
		const winListeners = new Map<string, Array<() => void>>();
		const docListeners = new Map<string, Array<() => void>>();

		const tracker = createFocusTelemetryTracker({
			getPathname: () => currentPath,
			onFlush: async () => true,
			onFlushTelemetry: async () => true,
			routePollMs: 0,
			safetyFlushMs: 0,
			windowTarget: {
				addEventListener: (type, fn) => {
					const list = winListeners.get(type) ?? [];
					list.push(fn);
					winListeners.set(type, list);
				},
			},
			documentTarget: {
				get visibilityState() {
					return visState;
				},
				hasFocus: () => hasFocus,
				addEventListener: (type, fn) => {
					const list = docListeners.get(type) ?? [];
					list.push(fn);
					docListeners.set(type, list);
				},
			},
		});

		try {
			assert.equal(tracker.getIsNeutralActive(), false, "chat route is not neutral");
			assert.equal(tracker.getIsActive(), true);

			currentPath = "/plugins/flashcards";
			tracker.checkRouteNow();
			assert.equal(tracker.getIsNeutralActive(), true, "focused /plugins/flashcards must be neutral active");
			assert.equal(tracker.getIsActive(), false);

			currentPath = "/plugins/image-occlusion/deck-1";
			tracker.checkRouteNow();
			assert.equal(tracker.getIsNeutralActive(), true, "focused /plugins/image-occlusion/* must be neutral active");

			// Blur window -> no longer neutral active
			hasFocus = false;
			for (const fn of winListeners.get("blur") ?? []) fn();
			assert.equal(tracker.getIsNeutralActive(), false, "blurred window must stop neutral active");

			// Re-focus window -> neutral active resumes
			hasFocus = true;
			for (const fn of winListeners.get("focus") ?? []) fn();
			assert.equal(tracker.getIsNeutralActive(), true);

			// Switch tab / minimize while on /plugins/flashcards -> visibilitychange hidden stops neutral active
			currentPath = "/plugins/flashcards";
			tracker.checkRouteNow();
			assert.equal(tracker.getIsNeutralActive(), true);
			visState = "hidden";
			for (const fn of docListeners.get("visibilitychange") ?? []) fn();
			assert.equal(tracker.getIsNeutralActive(), false, "hidden tab on /plugins/flashcards must stop neutral active");

			// Restore tab visibility -> neutral active resumes
			visState = "visible";
			for (const fn of docListeners.get("visibilitychange") ?? []) fn();
			assert.equal(tracker.getIsNeutralActive(), true, "visible tab on /plugins/flashcards must resume neutral active");

			// Back to chat -> neutral false, active true
			currentPath = "/chat/c1";
			tracker.checkRouteNow();
			assert.equal(tracker.getIsNeutralActive(), false);
			assert.equal(tracker.getIsActive(), true);
		} finally {
			tracker.dispose();
		}
	});

	it("3. Open popover renders schedule constraint note beneath reality line & live tick while away drops pill/popover to very_behind silently, then backend confirmation fires very_behind ONCE", async () => {
		await withStubDocument(async () => {
			const prevAudio = (globalThis as { Audio?: unknown }).Audio;
			const playedCues: string[] = [];
			class StubAudio {
				src: string;
				volume = 1;
				constructor(src = "") {
					this.src = src;
				}
				play() {
					const b64 = this.src.split(",")[1] ?? "";
					playedCues.push(Buffer.from(b64, "base64").toString("utf8"));
					return Promise.resolve();
				}
			}
			(globalThis as { Audio?: unknown }).Audio = StubAudio;

			let fakeNow = localMs(2026, 6, 15, 14, 0);
			let hasFocus = true;
			const winListeners = new Map<string, Array<() => void>>();
			const notifListeners: Array<(e: PluginNotification) => void> = [];
			const registeredActions: PluginAction[] = [];
			const dialogEl = new StubElement("div");
			const abort = new AbortController();

			const base1400 = makeSnap({
				computedAtMs: fakeNow,
				activeMinutes: 111,
				todayTargetMinutes: 240,
				todayProgressTEU: 2.24,
				paceProgressTEU: 2.24,
				todayTargetTEU: 4.6,
				todayProgressPct: 49,
				todayRingPct: 49,
				isOvercharged: false,
				activeVelocity: 1.21,
				baselineVelocity: 1.15,
				studyPaceMultiplier: 1.05,
				schedulePaceMultiplier: 1.87,
				scheduleElapsedPct: 26,
				scheduleDonePct: 49,
				scheduleWindowMinutes: 690,
				scheduleElapsedMinutes: 180,
				scheduleDayEndMs: localMs(2026, 6, 16, 4, 0),
				paceMultiplier: 1.05,
				pacePct: 105,
				tierId: "accelerated",
				soundEnabled: true,
			});

			let hydrateSnap = base1400;
			const mockCtx = {
				manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.5.0", minAppVersion: "0.7.0" },
				signal: abort.signal,
				cleanup: () => undefined,
				registerView: () => () => undefined,
				registerAction: (a: PluginAction) => {
					registeredActions.push(a);
					return () => undefined;
				},
				placeAction: () => () => undefined,
				refreshActions: () => undefined,
				registerSettings: () => () => undefined,
				registerToolRenderer: () => () => undefined,
				call: async (name: string, input: unknown) => {
					if (name === "read-momentum-sound") {
						const cue = String((input as { cue?: string })?.cue ?? "");
						return { mime: "audio/mpeg", base64: Buffer.from(cue, "utf8").toString("base64") };
					}
					return hydrateSnap;
				},
				onNotification: (l: (e: PluginNotification) => void) => {
					notifListeners.push(l);
					return () => undefined;
				},
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: { pathname: () => "/chat/c1", openSession: () => undefined, openHome: () => undefined, openView: () => undefined, openSettings: () => undefined },
				ui: {
					mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
					mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: (props: PluginDialogProps) => {
						if (typeof props.content === "function") {
							props.content(dialogEl as unknown as HTMLElement, abort.signal);
						}
						return { update: () => undefined, dispose: () => undefined };
					},
				},
			} as unknown as PluginFrontendContext;

			const ctrl = registerMomentumTopBar(mockCtx, {
				liveTickMs: 15,
				clockTickMs: 0,
				awayDebounceMs: 60_000,
				awaySafetyFlushMs: 0,
				routePollMs: 0,
				now: () => fakeNow,
				windowTarget: {
					addEventListener: (type, fn) => {
						const list = winListeners.get(type) ?? [];
						list.push(fn);
						winListeners.set(type, list);
					},
				},
				documentTarget: {
					visibilityState: "visible",
					hasFocus: () => hasFocus,
					addEventListener: () => undefined,
				},
			});

			try {
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(ctrl.getLatestSnapshot().tier.id, "accelerated");

				// Open popover at 14:00 (unconstrained -> no schedule note rendered)
				registeredActions[0]!.run({ surface: "session", sessionId: "c1" } as PluginActionContext);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-schedule-note") === "true"), null);

				// User blurs away (isActive === false) and stays away until 20:30 (+6.5h, well past 10m cap)
				hasFocus = false;
				for (const fn of winListeners.get("blur") ?? []) fn();
				fakeNow = localMs(2026, 6, 15, 20, 30);
				await new Promise((r) => setTimeout(r, 45));

				const projected = ctrl.getLatestSnapshot();
				assert.equal(projected.tier.id, "very_behind", "away live tick must drop displaySnapshot into very_behind");
				assert.equal(projected.paceMultiplier, 0.59);
				assert.equal(projected.activeMinutes, 111, "activeMinutes must NOT inflate while away");
				assert.equal(registeredActions[0]!.name, projected.pillLabel);
				assert.deepEqual(playedCues, [], "live projection MUST NOT fire audio while away");

				// Popover must display schedule constraint note directly beneath reality line
				const realityEl = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-reality") === "true");
				const scheduleNoteEl = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-schedule-note") === "true");
				assert.ok(realityEl !== null, "reality line must be present");
				assert.ok(scheduleNoteEl !== null, "schedule constraint note must render when constrained");
				assert.equal(
					scheduleNoteEl!.textContent,
					"Nap 83%-a eltelt, 49% kész · aktív tempód: 1.05x",
				);
				const barBlockChildren = realityEl!.parentNode!.children;
				assert.equal(
					barBlockChildren.indexOf(scheduleNoteEl!),
					barBlockChildren.indexOf(realityEl!) + 1,
					"schedule note must render directly beneath reality line",
				);

				// Live tick updates scheduleElapsedPct (20:30 -> 21:00 = 87%) while popover stays open
				fakeNow = localMs(2026, 6, 15, 21, 0);
				await new Promise((r) => setTimeout(r, 45));
				const updatedNoteEl = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-schedule-note") === "true");
				assert.equal(
					updatedNoteEl?.textContent,
					"Nap 87%-a eltelt, 49% kész · aktív tempód: 1.05x",
				);
				assert.deepEqual(playedCues, [], "still 0 sounds during live projection");

				// User returns and backend confirms very_behind -> plays "very_behind" ONCE!
				const backendConfirmed = makeSnap({
					...base1400,
					computedAtMs: fakeNow,
					schedulePaceMultiplier: 0.56,
					scheduleElapsedPct: 87,
					scheduleDonePct: 49,
					scheduleElapsedMinutes: 600,
					paceMultiplier: 0.56,
					pacePct: 56,
					tier: classifyMomentumTier(56),
				});
				hydrateSnap = backendConfirmed;
				for (const l of notifListeners) {
					l({ pluginId: "exam-planner", topic: "momentum-updated", data: backendConfirmed });
				}
				await new Promise((r) => setTimeout(r, 25));
				assert.deepEqual(playedCues, ["very_behind"], "backend confirmation on return must fire very_behind ONCE");

				// Subsequent identical backend confirmation does NOT double-fire
				for (const l of notifListeners) {
					l({ pluginId: "exam-planner", topic: "momentum-updated", data: backendConfirmed });
				}
				await new Promise((r) => setTimeout(r, 25));
				assert.deepEqual(playedCues, ["very_behind"]);
			} finally {
				ctrl.dispose();
				abort.abort();
				if (prevAudio === undefined) delete (globalThis as { Audio?: unknown }).Audio;
				else (globalThis as { Audio?: unknown }).Audio = prevAudio;
			}
		});
	});
});

describe("Sidebar Luminous Ring v2 Geometry, Minimalist DOM & Break-UI Edge Matrix", () => {
	function mountSidebarHarness(initialSnap: MomentumSnapshot, opts: {
		onUpdateState?: (payload: Record<string, unknown>) => Promise<MomentumSnapshot> | MomentumSnapshot;
	} = {}) {
		let registeredWidget: PluginView | null = null;
		const notifListeners: Array<(e: PluginNotification) => void> = [];
		const updateCalls: Array<Record<string, unknown>> = [];
		let openDialogCount = 0;
		const abort = new AbortController();
		const mountAbort = new AbortController();
		const container = new StubElement("div");

		const mockCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.5.0", minAppVersion: "0.7.0" },
			signal: abort.signal,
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
			call: async (op: string, input?: unknown) => {
				if (op === "get-momentum") return initialSnap;
				if (op === "update-momentum-state") {
					const payload = (input ?? {}) as Record<string, unknown>;
					updateCalls.push(payload);
					if (opts.onUpdateState) return await opts.onUpdateState(payload);
					return initialSnap;
				}
				return initialSnap;
			},
			onNotification: (l: (e: PluginNotification) => void) => {
				notifListeners.push(l);
				return () => undefined;
			},
			onAppEvent: () => () => undefined,
			onResync: () => () => undefined,
			app: {
				pathname: () => "/chat/c1",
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

		const ctrl = registerMomentumTopBar(mockCtx, {
			liveTickMs: 0,
			clockTickMs: 0,
			awaySafetyFlushMs: 0,
			routePollMs: 0,
			bootTelemetryDelayMs: 0,
			windowTarget: null,
			documentTarget: null,
		});

		assert.ok(registeredWidget !== null, "sidebar widget must register");
		(registeredWidget as PluginView).mount(container as unknown as HTMLElement, mountAbort.signal);

		return {
			container,
			ctrl,
			updateCalls,
			getOpenDialogCount: () => openDialogCount,
			emitSnap: (snap: MomentumSnapshot) => {
				for (const l of notifListeners) {
					l({ pluginId: "exam-planner", topic: "momentum-updated", data: snap });
				}
			},
			dispose: () => {
				mountAbort.abort();
				ctrl.dispose();
				abort.abort();
			},
		};
	}

	it("EARS-1: computeMomentumRingGeometry clamps ring percentage, computes ringDeg, resolves semantic accent/ring colors, and gates godlike/overcharged/warmup flags", () => {
		const cases: Array<[number, number, number]> = [
			[0, 0, 0],
			[49, 49, 176.4],
			[65, 65, 234],
			[100, 100, 360],
			[150, 100, 360],
			[-12, 0, 0],
			[Number.NaN, 0, 0],
		];

		for (const [todayRingPct, expectedPct, expectedDeg] of cases) {
			const geom = computeMomentumRingGeometry(
				makeSnap({ todayRingPct, paused: false, isWarmup: false, isOvercharged: false, tierId: "normal" }),
			);
			assert.equal(geom.todayRingPct, expectedPct, `todayRingPct=${todayRingPct}`);
			assert.equal(geom.ringDeg, expectedDeg, `ringDeg for ${todayRingPct}`);
			assert.equal(geom.isGodlike, false);
			assert.equal(geom.isOvercharged, false);
			assert.equal(geom.isWarmup, false);
		}

		// Overcharged non-godlike keeps tier accentColor while ringColor upgrades to gold
		const overchargedGeom = computeMomentumRingGeometry(
			makeSnap({ tierId: "accelerated", todayProgressPct: 240, todayRingPct: 100, isOvercharged: true, paused: false }),
		);
		assert.equal(overchargedGeom.accentColor, "#0d9488");
		assert.equal(overchargedGeom.ringColor, "#ca8a04");
		assert.equal(overchargedGeom.isOvercharged, true);
		assert.equal(overchargedGeom.isGodlike, false);
		assert.equal(overchargedGeom.ringDeg, 360);

		// Godlike upgrades both accentColor and ringColor to gold
		const godlikeGeom = computeMomentumRingGeometry(
			makeSnap({ tierId: "godlike", todayProgressPct: 140, todayRingPct: 100, isOvercharged: true, paused: false }),
		);
		assert.equal(godlikeGeom.accentColor, "#ca8a04");
		assert.equal(godlikeGeom.ringColor, "#ca8a04");
		assert.equal(godlikeGeom.isGodlike, true);
		assert.equal(godlikeGeom.isOvercharged, true);

		// Paused switches both colors to muted and suppresses godlike/overcharged/warmup flags
		const pausedGeom = computeMomentumRingGeometry(
			makeSnap({ tierId: "godlike", paused: true, isWarmup: true, isOvercharged: true, todayRingPct: 80 }),
		);
		assert.equal(pausedGeom.accentColor, "var(--muted-foreground)");
		assert.equal(pausedGeom.ringColor, "var(--muted-foreground)");
		assert.equal(pausedGeom.isGodlike, false);
		assert.equal(pausedGeom.isOvercharged, false);
		assert.equal(pausedGeom.isWarmup, false);
		assert.equal(pausedGeom.ringDeg, 288);

		// Warmup flag
		const warmupGeom = computeMomentumRingGeometry(makeSnap({ isWarmup: true, paused: false, todayRingPct: 0 }));
		assert.equal(warmupGeom.isWarmup, true);
		assert.equal(warmupGeom.ringDeg, 0);

		// Top-bar bare SVG ring retains no xmlns & friction dot
		const topBarSvg = buildProgressRingSvg(50, "#16a34a", { hasFriction: true });
		assert.equal(topBarSvg.includes("xmlns"), false);
		assert.equal(topBarSvg.includes('cx="13.5" cy="2.5"'), true);
	});

	it("EARS-2: mounted Co-Hero sidebar updates 90x90 luminous pace ring + Focus Block DOM in-place across 0,59× -> 1,05× -> 2,80× -> paused with 0 SVGs in hero/focusBox, SVG_XMLNS corner icons (setAttribute class only), and clean centered tierEl", async () => {
		await withStubDocument(async () => {
			// Spy on document.createElementNS to verify SVG_XMLNS and forbid SVGElement.className setter!
			const nsCalls: Array<{ ns: string; tag: string }> = [];
			const docObj = (globalThis as unknown as { document: Record<string, unknown> }).document;
			docObj.createElementNS = (ns: string, tag: string) => {
				nsCalls.push({ ns, tag });
				const el = new StubElement(tag);
				Object.defineProperty(el, "className", {
					get: () => ({ baseVal: el.getAttribute("class") ?? "" }),
					set: () => {
						throw new TypeError("SVGElement.className setter is forbidden; use setAttribute('class', ...)");
					},
				});
				return el;
			};
			const hasClass = (el: StubElement, cls: string) =>
				typeof el.className === "string" && el.className.includes(cls);

			const snap059 = makeSnap({
				paceMultiplier: 0.59,
				pacePct: 59,
				tierId: "very_behind",
				todayProgressPct: 49,
				todayRingPct: 49,
				isOvercharged: false,
			});
			const h = mountSidebarHarness(snap059);
			try {
				await new Promise((r) => setTimeout(r, 20));

				const card = h.container.findOne((el) => hasClass(el, "ep-mom-sb-card"))!;
				const hero = h.container.findOne((el) => hasClass(el, "ep-mom-sb-hero"))!;
				const focusBox = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-focus-box") === "true")!;
				const pauseBtn = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-pause") === "true")!;
				const hideBtn = h.container.findOne((el) => el.getAttribute("data-ep-momentum-hide") === "true")!;
				const ringStage = h.container.findOne((el) => hasClass(el, "ep-mom-sb-ring-stage"))!;
				const glow = h.container.findOne((el) => hasClass(el, "ep-mom-sb-glow"))!;
				const ring = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-ring") === "true")!;
				const center = h.container.findOne((el) => hasClass(el, "ep-mom-sb-center"))!;
				const multEl = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-mult") === "true")!;
				const tierEl = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-tier") !== null)!;
				const clockEl = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-clock") === "true")!;
				const barFill = h.container.findOne((el) => hasClass(el, "ep-mom-bar-fill"))!;

				assert.equal(card.tagName, "ARTICLE", "Co-Hero sidebar card must be semantic <article>");
				assert.equal(hero.findAll((el) => el.tagName === "SVG").length, 0, "Top Hero pace ring must contain 0 SVG elements");
				assert.equal(focusBox.findAll((el) => el.tagName === "SVG").length, 0, "Co-Hero Focus Block must contain 0 SVG elements");
				const pauseSvgs = pauseBtn.findAll((el) => el.tagName === "SVG");
				const hideSvgs = hideBtn.findAll((el) => el.tagName === "SVG");
				assert.equal(pauseSvgs.length, 2, "pauseBtn mounts 2 SVG icons (pause + play)");
				assert.equal(hideSvgs.length, 1, "hideBtn mounts 1 SVG icon (close X)");
				for (const svg of [...pauseSvgs, ...hideSvgs]) {
					assert.equal(svg.getAttribute("class"), "ep-mom-sb-icon", "SVG class must be set via setAttribute('class', ...)");
				}
				assert.ok(nsCalls.length >= 3, "SVG corner icons must be built via document.createElementNS");
				assert.equal(nsCalls.every((c) => c.ns === SVG_XMLNS), true, "all SVG nodes must use SVG_XMLNS");

				// Zero legacy tachometer or obsolete v4.8 sidebar DOM nodes
				const legacyClasses = [
					"ep-mom-sb-gauge",
					"ep-mom-sb-pace-track",
					"ep-mom-sb-pace-arc",
					"ep-mom-sb-ticks",
					"ep-mom-sb-tick",
					"ep-mom-sb-cap-start",
					"ep-mom-sb-rotor",
					"ep-mom-sb-cap-end",
					"ep-mom-sb-pointer",
					"ep-mom-sb-sub",
					"ep-mom-sb-tier-row",
					"ep-mom-sb-row-primary",
					"ep-mom-sb-caption",
					"ep-mom-sb-pause-icon",
					"ep-mom-sb-hide-icon",
				];
				for (const cls of legacyClasses) {
					assert.equal(
						h.container.findOne((el) => {
							const c = el.tagName === "SVG" || el.tagName === "PATH" || el.tagName === "RECT" || el.tagName === "LINE"
								? (el.getAttribute("class") ?? "")
								: el.className;
							return c.split(/\s+/).includes(cls);
						}),
						null,
						`legacy node .${cls} must not exist`,
					);
				}

				assert.ok(card && hero && focusBox && ringStage && glow && ring && center && multEl && tierEl && clockEl, "all Co-Hero refs must exist");
				assert.equal(center.children.length, 1, ".ep-mom-sb-center must contain ONLY multEl");
				assert.equal(center.children[0], multEl, ".ep-mom-sb-center sole child must be multEl");
				assert.equal(tierEl.parentNode, hero, "tierEl must sit directly inside .ep-mom-sb-hero below .ep-mom-sb-ring-stage");
				assert.notEqual(tierEl.parentNode, center, "tierEl must NOT live inside .ep-mom-sb-center");
				assert.equal(hero.children[0], ringStage, ".ep-mom-sb-hero child 0 must be .ep-mom-sb-ring-stage");
				assert.equal(hero.children[1], tierEl, ".ep-mom-sb-hero child 1 must be tierEl");
				assert.equal(tierEl.className.includes("ep-mom-tier-badge"), false, "tierEl must NOT carry .ep-mom-tier-badge pill class");
				assert.equal(ring.style["--ep-ring-deg"], "176.4deg");
				assert.equal(multEl.textContent, "0,59×");
				assert.equal(tierEl.textContent, "Nagyon húzz bele!");

				// Transition -> 1,05× accelerated (in-place DOM identity preserved)
				h.emitSnap(
					makeSnap({
						paceMultiplier: 1.05,
						pacePct: 105,
						tierId: "accelerated",
						todayProgressPct: 65,
						todayRingPct: 65,
						isOvercharged: false,
					}),
				);
				assert.equal(h.container.findOne((el) => hasClass(el, "ep-mom-sb-card")), card);
				assert.equal(h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-ring") === "true"), ring);
				assert.equal(h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-tier") !== null), tierEl);
				assert.equal(h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-clock") === "true"), clockEl);
				assert.equal(ring.style["--ep-ring-deg"], "234deg");
				assert.equal(ring.style["--ep-ring-color"], "#0d9488");
				assert.equal(card.style["--ep-ring-color"], "#0d9488");
				assert.equal(multEl.textContent, "1,05×");
				assert.equal(tierEl.textContent, "Gyorsított ↑");

				// Transition -> 2,80× godlike overcharged + 00:30 focus: barFill MUST NOT carry .ep-mom-bar-godlike shimmer!
				h.emitSnap(
					makeSnap({
						paceMultiplier: 2.8,
						pacePct: 280,
						tierId: "godlike",
						todayProgressPct: 140,
						todayRingPct: 100,
						isOvercharged: true,
						focus: { currentFocusBlockMinutes: 0.5, longestFocusBlockMinutes: 0.5, interruptionCount: 0, awayMinutes: 0 },
					}),
				);
				assert.equal(ring.style["--ep-ring-deg"], "360deg");
				assert.equal(ring.style["--ep-ring-color"], "#ca8a04");
				assert.equal(multEl.textContent, "2,80×");
				assert.equal(card.className.includes("ep-mom-sb-card-godlike"), true);
				assert.equal(card.className.includes("ep-mom-sb-card-overcharged"), true);
				assert.equal(tierEl.className.includes("ep-mom-tier-badge"), false);
				assert.equal(barFill.className.includes("ep-mom-bar-godlike"), false, "godlike daily pace at 00:30 focus must have 0 shimmer on sidebar barFill");
				assert.equal(barFill.style.backgroundColor, "#ca8a04");

				// Transition -> paused
				h.emitSnap(
					makeSnap({
						paceMultiplier: 2.8,
						pacePct: 280,
						tierId: "godlike",
						paused: true,
						todayProgressPct: 140,
						todayRingPct: 100,
						isOvercharged: true,
					}),
				);
				assert.equal(h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-ring") === "true"), ring);
				assert.equal(ring.style["--ep-ring-color"], "var(--muted-foreground)");
				assert.equal(card.className.includes("ep-mom-sb-card-paused"), true);
				assert.equal(card.className.includes("ep-mom-sb-card-godlike"), false);
				assert.equal(card.className.includes("ep-mom-sb-card-overcharged"), false);
				assert.equal(hero.findAll((el) => el.tagName === "SVG").length, 0);
				assert.equal(focusBox.findAll((el) => el.tagName === "SVG").length, 0);
			} finally {
				h.dispose();
			}
		});
	});

	it("EARS-3: break-ui edge matrix (warmup, permanent Ablakváltások ma during schedule lag, plain Hungarian status, friction dot, 240% overcharged gold, >=100:00 compact clock, paused, stealth)", async () => {
		await withStubDocument(async () => {
			const h = mountSidebarHarness(makeSnap({ isWarmup: true, todayProgressPct: 0, todayRingPct: 0, isOvercharged: false }));
			try {
				await new Promise((r) => setTimeout(r, 20));
				const multEl = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-mult") === "true")!;
				const tierEl = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-tier") !== null)!;
				const pctEl = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-pct") === "true")!;
				const ring = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-ring") === "true")!;
				const frictionDot = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-friction") === "true")!;
				const switchesRow = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-switches") === "true")!;
				const interruptsEl = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-interrupts") === "true")!;
				const scheduleEl = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-schedule") === "true")!;
				const clockEl = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-clock") === "true")!;
				const cardsEl = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-cards") === "true")!;

				// Warmup + 0%
				assert.equal(tierEl.textContent, "Bemelegítés");
				assert.equal(pctEl.textContent, "Ma 0%");
				assert.equal(ring.style["--ep-ring-deg"], "0deg");
				assert.equal(scheduleEl.textContent, "Bemelegítés");
				assert.notEqual(switchesRow.style.display, "none", "Ablakváltások ma row must be visible at warmup");
				assert.equal(interruptsEl.textContent, "0");
				assert.equal(interruptsEl.getAttribute("data-tone"), "clean");
				assert.equal(cardsEl.style.display, "none");

				// Schedule-constrained 0,59× + 49% -> Ablakváltások ma STAYS VISIBLE, status is plain Hungarian (NEVER "Nap 83% · kész 49%"), full detail in title tooltip
				const constrainedSnap = makeSnap({
					paceMultiplier: 0.59,
					pacePct: 59,
					tierId: "very_behind",
					todayProgressPct: 49,
					todayRingPct: 49,
					isOvercharged: false,
					isWarmup: false,
					studyPaceMultiplier: 1.05,
					schedulePaceMultiplier: 0.59,
					scheduleElapsedPct: 83,
					scheduleDonePct: 49,
					helperFriction: { active: true, minutes: 7, message: "Rövid ismétlés javasolt" },
					externalCardsToday: { reviewedCount: 12, dueCount: 5, relearningCount: 0, againCount: 1 },
					focus: { currentFocusBlockMinutes: 100, longestFocusBlockMinutes: 100, interruptionCount: 5, awayMinutes: 6 },
				});
				h.emitSnap(constrainedSnap);
				assert.equal(pctEl.textContent, "Ma 49%");
				assert.equal(ring.style["--ep-ring-deg"], "176.4deg");
				assert.equal(frictionDot.getAttribute("data-active"), "true");
				assert.equal(frictionDot.style.display, "");
				assert.notEqual(switchesRow.style.display, "none", "Ablakváltások ma MUST NEVER hide during schedule lag");
				assert.equal(interruptsEl.textContent, "5");
				assert.equal(interruptsEl.getAttribute("data-tone"), "warn");
				assert.equal(scheduleEl.textContent.includes("Nap 83%"), false, "cryptic Nap X% · kész Y% must never appear in sidebar");
				assert.equal(scheduleEl.textContent, "A terv mögött jársz");
				assert.equal(scheduleEl.title, formatScheduleConstraintLine(constrainedSnap));
				assert.equal(clockEl.textContent, "100:00");
				assert.equal(clockEl.getAttribute("data-compact"), "true", ">=100:00 must set data-compact='true'");
				assert.equal(cardsEl.title, "Kártyák ma: 12 átismételve · 5 esedékes · 1 újra");

				// Unconstrained 240% overcharged -> clamped 360deg gold ring, Túlteljesítve status, cards hidden when absent
				const unconstrained240 = makeSnap({
					paceMultiplier: 1.15,
					pacePct: 115,
					tierId: "accelerated",
					todayProgressPct: 240,
					todayRingPct: 100,
					isOvercharged: true,
					isWarmup: false,
					studyPaceMultiplier: 1.15,
					scheduleElapsedPct: 70,
					scheduleDonePct: 100,
					externalCardsToday: undefined,
					focus: { currentFocusBlockMinutes: 12, longestFocusBlockMinutes: 100, interruptionCount: 2, awayMinutes: 1 },
				});
				h.emitSnap(unconstrained240);
				assert.equal(pctEl.textContent, "240% · Bónusz");
				assert.equal(ring.style["--ep-ring-deg"], "360deg");
				assert.equal(ring.style["--ep-ring-color"], "#ca8a04");
				assert.equal(scheduleEl.textContent, "Túlteljesítve");
				assert.equal(scheduleEl.title, "Túlteljesítve");
				assert.equal(interruptsEl.textContent, "2");
				assert.equal(interruptsEl.getAttribute("data-tone"), "neutral");
				assert.equal(clockEl.getAttribute("data-compact"), "false");
				assert.equal(cardsEl.style.display, "none", "cards row hides cleanly when absent");

				// Paused state -> .ep-mom-sb-mult-paused, muted ring, Szüneteltetve status
				h.emitSnap(makeSnap({ paused: true, paceMultiplier: 1.15, todayProgressPct: 100, todayRingPct: 100 }));
				assert.equal(multEl.textContent, MOMENTUM_PAUSED_LABEL);
				assert.equal(multEl.className.includes("ep-mom-sb-mult-paused"), true);
				assert.equal(tierEl.textContent, MOMENTUM_PAUSED_LABEL);
				assert.equal(scheduleEl.textContent, "Szüneteltetve");
				assert.equal(ring.style["--ep-ring-color"], "var(--muted-foreground)");

				// Stealth mode: 0 text, smooth hollow ring + center dot, ZERO notch
				h.emitSnap(makeSnap({ pillHidden: true }));
				const stealthBtn = h.container.findOne((el) => el.getAttribute("data-ep-momentum-stealth") === "true")!;
				assert.ok(stealthBtn);
				assert.equal(stealthBtn.textContent, "");
				assert.ok(stealthBtn.findOne((el) => el.className.includes("ep-mom-sb-stealth-ring")));
				assert.ok(stealthBtn.findOne((el) => el.className.includes("ep-mom-sb-stealth-dot")));
				assert.equal(
					stealthBtn.findOne((el) => el.className.includes("ep-mom-sb-stealth-notch")),
					null,
					"stealth button must NOT contain legacy notch",
				);
			} finally {
				h.dispose();
			}
		});
	});

	it("EARS-4: direct sibling trigger (aria-haspopup=dialog), pauseBtn & hideBtn on <article> card, 0 nested interactives, SVG icon toggle & busy sync without opening modal", async () => {
		await withStubDocument(async () => {
			let resolveGate: (() => void) | null = null;
			let currentSnap = makeSnap({ paused: false, paceMultiplier: 1.05, pacePct: 105, tierId: "accelerated" });

			const h = mountSidebarHarness(currentSnap, {
				onUpdateState: async (payload) => {
					await new Promise<void>((r) => {
						resolveGate = r;
					});
					if (payload.action === "toggle-pause") {
						currentSnap = makeSnap({ ...currentSnap, paused: !currentSnap.paused });
					}
					return currentSnap;
				},
			});
			try {
				await new Promise((r) => setTimeout(r, 20));
				const card = h.container.findOne((el) => el.className.includes("ep-mom-sb-card"))!;
				const triggerBtn = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar") === "true")!;
				const pauseBtn = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-pause") === "true")!;
				const hideBtn = h.container.findOne((el) => el.getAttribute("data-ep-momentum-hide") === "true")!;
				const contentLayer = h.container.findOne((el) => el.className.includes("ep-mom-sb-content"))!;
				const announceEl = h.container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-announce") === "true")!;

				assert.ok(pauseBtn && hideBtn && contentLayer && announceEl, "all sibling card layers must be mounted");
				assert.equal(card.tagName, "ARTICLE");
				assert.equal(pauseBtn.tagName, "BUTTON");
				assert.equal(pauseBtn.getAttribute("type"), "button");
				assert.equal(triggerBtn.getAttribute("aria-haspopup"), "dialog");
				assert.equal(pauseBtn.parentNode, card, "pauseBtn must be direct sibling child of card");
				assert.equal(hideBtn.parentNode, card, "hideBtn must be direct sibling child of card");
				assert.equal(triggerBtn.parentNode, card, "triggerBtn must be direct sibling child of card");
				assert.equal(contentLayer.parentNode, card, "contentLayer must be direct sibling child of card");
				assert.equal(announceEl.parentNode, card, "sr-only announceEl must be direct sibling child of card");
				assert.equal(card.children.length, 5, "card has 5 direct children: trigger, pause, hide, content, announce");
				assert.equal(triggerBtn.children.length, 0, "overlay triggerBtn has 0 nested children");
				assert.equal(
					triggerBtn.findAll((el) => el !== triggerBtn && (el.tagName === "BUTTON" || el.tagName === "A" || el.tagName === "INPUT")).length,
					0,
					"0 interactive controls inside triggerBtn",
				);

				assert.equal(pauseBtn.getAttribute("aria-pressed"), "false");
				assert.equal(pauseBtn.getAttribute("aria-label"), "Tempó szüneteltetése");
				assert.equal(pauseBtn.title, "Tempó szüneteltetése");
				const [pauseSvg, playSvg] = pauseBtn.findAll((el) => el.tagName === "SVG");
				assert.ok(pauseSvg && playSvg);
				assert.equal(pauseSvg.getAttribute("class"), "ep-mom-sb-icon");
				assert.equal(playSvg.getAttribute("class"), "ep-mom-sb-icon");
				assert.equal(pauseSvg.style.display, "");
				assert.equal(playSvg.style.display, "none");

				// Click pauseBtn -> dispatches toggle-pause, disables controls while busy, NEVER opens popover
				pauseBtn.click();
				assert.equal(h.getOpenDialogCount(), 0, "pauseBtn click must NOT open popover");
				assert.equal(pauseBtn.disabled, true, "pauseBtn disabled while actionBusy");
				assert.equal(hideBtn.disabled, true, "hideBtn disabled while actionBusy");
				assert.equal(triggerBtn.disabled, true, "triggerBtn disabled while actionBusy");
				assert.equal(h.updateCalls.length, 1);
				assert.equal(h.updateCalls[0]!.action, "toggle-pause");

				// Resolve -> flips to paused state, toggles SVG display, and re-enables controls
				resolveGate!();
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(pauseBtn.disabled, false);
				assert.equal(hideBtn.disabled, false);
				assert.equal(triggerBtn.disabled, false);
				assert.equal(pauseBtn.getAttribute("aria-pressed"), "true");
				assert.equal(pauseBtn.getAttribute("aria-label"), "Folytatás");
				assert.equal(pauseBtn.title, "Folytatás");
				assert.equal(pauseSvg.style.display, "none");
				assert.equal(playSvg.style.display, "");
				assert.equal(h.getOpenDialogCount(), 0);
			} finally {
				h.dispose();
			}
		});
	});

	it("EARS-5: Emil CSS hygiene audit, 5-tier Dark/Light focus palettes, Living Amber GPU-only keyframes, paired masks, ghost controls & reduced-motion fallback", () => {
		const cssRaw = fs.readFileSync(path.resolve(import.meta.dirname, "..", "src", "styles.css"), "utf8");
		const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, "");

		// 1. Custom Emil easing tokens, @property --ep-ring-deg present, @property --ep-pace-deg ABSENT
		assert.match(css, /--ep-ease-out:\s*cubic-bezier\(0\.23,\s*1,\s*0\.32,\s*1\)/);
		assert.match(css, /--ep-ease-in-out:\s*cubic-bezier\(0\.77,\s*0,\s*0\.175,\s*1\)/);
		const ringPropMatch = css.match(/@property\s+--ep-ring-deg\s*\{([^}]*)\}/);
		assert.ok(ringPropMatch, "@property --ep-ring-deg must be declared");
		assert.match(ringPropMatch![1]!, /syntax:\s*"<angle>"/);
		assert.equal(/@property\s+--ep-pace-deg\b/.test(css), false, "@property --ep-pace-deg must be deleted");

		// Zero legacy tachometer or obsolete v4.8 sidebar CSS selectors
		for (const legacy of [
			"--ep-dial-track",
			"--ep-dial-tick",
			".ep-mom-sb-gauge",
			".ep-mom-sb-pace-track",
			".ep-mom-sb-pace-arc",
			".ep-mom-sb-tick",
			".ep-mom-sb-cap-start",
			".ep-mom-sb-rotor",
			".ep-mom-sb-cap-end",
			".ep-mom-sb-pointer",
			".ep-mom-sb-sub",
			".ep-mom-sb-tier-row",
			".ep-mom-sb-stealth-notch",
			".ep-mom-sb-caption",
			".ep-mom-sb-row-primary",
			".ep-mom-sb-pause-icon",
			".ep-mom-sb-hide-icon",
		]) {
			assert.equal(css.includes(legacy), false, `legacy/obsolete CSS token/selector must be deleted: ${legacy}`);
		}
		assert.equal(/\.ep-mom-sb-focus\s*\{/.test(css), false, "obsolete .ep-mom-sb-focus rule must be deleted");

		// 2. Paired -webkit-mask-image and mask-image present on BOTH radial ring mask AND linear aurora mask
		assert.match(css, /-webkit-mask-image:\s*radial-gradient\(/);
		assert.match(css, /(?<!-webkit-)mask-image:\s*radial-gradient\(/);
		assert.match(css, /-webkit-mask-image:\s*linear-gradient\(/);
		assert.match(css, /(?<!-webkit-)mask-image:\s*linear-gradient\(/);

		// 3. Parse top-level, @media-nested, and @keyframes CSS blocks
		type RuleEntry = { selector: string; body: string; media: string | null };
		const rules: RuleEntry[] = [];
		const keyframes = new Map<string, string>();
		const parseBlocks = (src: string, media: string | null) => {
			let i = 0;
			while (i < src.length) {
				while (i < src.length && /\s/.test(src[i]!)) i += 1;
				if (i >= src.length) break;
				const open = src.indexOf("{", i);
				if (open === -1) break;
				const header = src.slice(i, open).trim();
				let depth = 1;
				let j = open + 1;
				while (j < src.length && depth > 0) {
					if (src[j] === "{") depth += 1;
					else if (src[j] === "}") depth -= 1;
					j += 1;
				}
				const body = src.slice(open + 1, j - 1);
				if (header.startsWith("@media")) {
					parseBlocks(body, header);
				} else if (header.startsWith("@keyframes")) {
					const name = header.replace(/^@keyframes\s+/, "").trim();
					keyframes.set(name, body);
				} else if (!header.startsWith("@")) {
					rules.push({ selector: header, body, media });
				}
				i = j;
			}
		};
		parseBlocks(css, null);

		const sbRules = rules.filter((r) => r.selector.includes(".ep-mom-sb-"));
		assert.ok(sbRules.length >= 30, "expected comprehensive Co-Hero .ep-mom-sb-* ruleset");

		for (const r of sbRules) {
			assert.equal(/transition\s*:\s*all\b/i.test(r.body), false, `transition: all forbidden in ${r.selector}`);
			assert.equal(/\bease-in\b(?!-out)/i.test(r.body), false, `ease-in forbidden in ${r.selector}`);
			assert.equal(/scale\(\s*0\s*\)/i.test(r.body), false, `scale(0) forbidden in ${r.selector}`);
			if (r.selector.includes(":hover")) {
				assert.ok(
					r.media !== null &&
						r.media.includes("hover: hover") &&
						r.media.includes("pointer: fine"),
					`Every .ep-mom-sb-*:hover rule must be gated under @media (hover: hover) and (pointer: fine), found: ${r.selector} in media=${r.media}`,
				);
			}
		}

		// 3b. Living Amber & celebration keyframes hygiene (strict GPU-only transform + opacity, 0 scale(0), 0 ease-in)
		for (const kfName of ["ep-amber-rise", "ep-amber-drift", "ep-focus-unlock", "ep-diamond-unlock"]) {
			const body = keyframes.get(kfName);
			assert.ok(body, `@keyframes ${kfName} must exist`);
			assert.equal(/scale\(\s*0\s*\)/i.test(body!), false, `scale(0) forbidden in @keyframes ${kfName}`);
			assert.equal(/\bease-in\b(?!-out)/i.test(body!), false, `standalone ease-in forbidden in @keyframes ${kfName}`);
		}
		for (const amberKf of ["ep-amber-rise", "ep-amber-drift"]) {
			const body = keyframes.get(amberKf)!;
			assert.equal(/\b(filter|box-shadow|background-position|width|height|top|left)\s*:/i.test(body), false, `${amberKf} must animate ONLY transform and opacity`);
			const propMatches = [...body.matchAll(/([a-z-]+)\s*:/gi)].map((m) => m[1]!.toLowerCase());
			assert.ok(propMatches.length > 0, `${amberKf} must declare properties`);
			for (const prop of propMatches) {
				assert.ok(prop === "transform" || prop === "opacity", `${amberKf} found non-GPU property: ${prop}`);
			}
		}

		// 4. Dark + .light overrides for card, all 5 focus tiers (0..4), and all 3 switch tones
		const lightCard = sbRules.find((r) => r.selector.trim() === ".light .ep-mom-sb-card");
		assert.ok(lightCard, ".light .ep-mom-sb-card override rule required");
		assert.match(lightCard!.body, /--ep-glow-opacity:\s*0\.11/);
		for (const tier of ["0", "1", "2", "3", "4"]) {
			assert.ok(
				sbRules.some((r) => !r.selector.includes(".light") && r.selector.includes(`data-focus-tier="${tier}"`)),
				`Dark palette rule required for data-focus-tier="${tier}"`,
			);
			assert.ok(
				sbRules.some((r) => r.selector.includes(".light") && r.selector.includes(`data-focus-tier="${tier}"`)),
				`Light palette override required for data-focus-tier="${tier}"`,
			);
		}
		for (const tone of ["clean", "neutral", "warn"]) {
			assert.ok(
				sbRules.some((r) => !r.selector.includes(".light") && r.selector.includes(`data-tone="${tone}"`)),
				`Dark switch tone required for data-tone="${tone}"`,
			);
			assert.ok(
				sbRules.some((r) => r.selector.includes(".light") && r.selector.includes(`data-tone="${tone}"`)),
				`Light switch tone override required for data-tone="${tone}"`,
			);
		}

		// 5. Ghost controls opacity: 0 at rest under @media (hover: hover) and (pointer: fine)
		const ghostAtRest = sbRules.find(
			(r) =>
				r.media !== null &&
				r.media.includes("hover: hover") &&
				r.media.includes("pointer: fine") &&
				r.selector.includes(".ep-mom-sb-pause") &&
				r.selector.includes(".ep-mom-sb-hide") &&
				!r.selector.includes(":hover") &&
				!r.selector.includes(":focus-within"),
		);
		assert.ok(ghostAtRest && /opacity:\s*0\b/.test(ghostAtRest.body), "ghost controls must default to opacity: 0 at rest on hover-capable devices");

		// 6. Tactile :active press scales present
		const triggerActive = sbRules.find((r) => r.selector.includes(".ep-mom-sb-trigger:active") && r.selector.includes(".ep-mom-sb-content"));
		assert.ok(triggerActive && /scale\(0\.985\)/.test(triggerActive.body), ".ep-mom-sb-trigger:active ~ .ep-mom-sb-content scale(0.985) required");
		const pauseActive = sbRules.find((r) => r.selector.includes(".ep-mom-sb-pause:active"));
		const hideActive = sbRules.find((r) => r.selector.includes(".ep-mom-sb-hide:active"));
		const stealthActive = sbRules.find((r) => r.selector.includes(".ep-mom-sb-stealth:active"));
		assert.ok(pauseActive && /scale\(0\.95\)/.test(pauseActive.body), ".ep-mom-sb-pause:active scale(0.95) required");
		assert.ok(hideActive && /scale\(0\.95\)/.test(hideActive.body), ".ep-mom-sb-hide:active scale(0.95) required");
		assert.ok(stealthActive && /scale\(0\.95\)/.test(stealthActive.body), ".ep-mom-sb-stealth:active scale(0.95) required");

		// 7. Nuanced prefers-reduced-motion: reduce disables ring/bar/aurora/celebration/diamond animations while preserving gentle 160ms ease color/opacity transitions
		const reducedRules = rules.filter((r) => r.media !== null && r.media.includes("prefers-reduced-motion: reduce"));
		const reducedSb = reducedRules.filter((r) => r.selector.includes(".ep-mom-sb-"));
		assert.ok(reducedSb.length >= 4, "prefers-reduced-motion must include sidebar rules");
		const reducedBodyJoined = reducedSb.map((r) => r.body).join("\n");
		const reducedSelJoined = reducedSb.map((r) => r.selector).join("\n");
		assert.match(reducedBodyJoined, /color\s+160ms\s+ease/);
		assert.match(reducedBodyJoined, /opacity\s+160ms\s+ease/);
		for (const reqSel of [
			".ep-mom-sb-ring",
			".ep-mom-sb-bar-track .ep-mom-bar-fill",
			".ep-mom-sb-aurora::before",
			".ep-mom-sb-aurora::after",
			".ep-mom-sb-celebration",
			".ep-mom-sb-diamond-core",
		]) {
			assert.equal(reducedSelJoined.includes(reqSel), true, `prefers-reduced-motion must cover ${reqSel}`);
		}
		const reducedTransformDisable = reducedSb.find(
			(r) =>
				r.selector.includes(".ep-mom-sb-ring") &&
				r.selector.includes(".ep-mom-sb-bar-track"),
		);
		assert.ok(
			reducedTransformDisable && /transition:\s*none/.test(reducedTransformDisable.body),
			"prefers-reduced-motion must disable ring and bar transitions",
		);
	});
});

describe("Exam Planner v4.9.0 — Co-Hero Pure Helpers, 5-Tier Focus Ladder & Anti-Spam Celebration State Machine", () => {
	it("V490-1: pure helpers edge cases (resolveFocusTier, resolveSidebarFocusTitle, classifySwitchTone, formatDailyPaceStatus, formatSidebarMultiplier)", () => {
		assert.deepEqual([...FOCUS_TIER_THRESHOLDS_SEC], [240, 480, 900, 1800]);

		// resolveFocusTier boundaries
		const tierCases: Array<[number, 0 | 1 | 2 | 3 | 4, string, 0 | 1 | 2 | 3 | 4, number | null, string, number, number, string]> = [
			[-5, 0, "Fókusz", 0, 4, "4 percnél új szint", 0, 0, ""],
			[Number.NaN, 0, "Fókusz", 0, 4, "4 percnél új szint", 0, 0, ""],
			[0, 0, "Fókusz", 0, 4, "4 percnél új szint", 0, 0, ""],
			[239, 0, "Fókusz", 0, 4, "4 percnél új szint", 0, 0, ""],
			[240, 1, "Fókusz", 1, 8, "8 percnél új szint", 460, 0.12, "4 perc megszakítás nélküli fókusz"],
			[479, 1, "Fókusz", 1, 8, "8 percnél új szint", 460, 0.12, "4 perc megszakítás nélküli fókusz"],
			[480, 2, "Stabil fókusz", 2, 15, "15 percnél új szint", 500, 0.16, "Stabil fókusz — 8 perc"],
			[899, 2, "Stabil fókusz", 2, 15, "15 percnél új szint", 500, 0.16, "Stabil fókusz — 8 perc"],
			[900, 3, "Mély fókusz", 3, 30, "30 percnél új szint", 560, 0.21, "Mély fókusz — 15 perc"],
			[1799, 3, "Mély fókusz", 3, 30, "30 percnél új szint", 560, 0.21, "Mély fókusz — 15 perc"],
			[1800, 4, "Csúcsfókusz", 4, null, "", 640, 0.30, "Csúcsfókusz — 30 perc"],
			[7200, 4, "Csúcsfókusz", 4, null, "", 640, 0.30, "Csúcsfókusz — 30 perc"],
		];
		for (const [sec, tier, title, diamonds, nextMin, nextCaption, dur, peak, ann] of tierCases) {
			const meta = resolveFocusTier(sec);
			assert.equal(meta.tier, tier, `sec=${sec} tier`);
			assert.equal(meta.title, title, `sec=${sec} title`);
			assert.equal(meta.earnedDiamonds, diamonds, `sec=${sec} diamonds`);
			assert.equal(meta.nextThresholdMinutes, nextMin, `sec=${sec} nextMin`);
			assert.equal(meta.nextCaption, nextCaption, `sec=${sec} nextCaption`);
			assert.equal(meta.unlockDurationMs, dur, `sec=${sec} dur`);
			assert.equal(meta.unlockPeakOpacity, peak, `sec=${sec} peak`);
			assert.equal(meta.announcement, ann, `sec=${sec} announcement`);
		}

		// resolveSidebarFocusTitle
		const t3 = resolveFocusTier(900);
		const t0 = resolveFocusTier(0);
		assert.equal(resolveSidebarFocusTitle(t3, { paused: false, isRunning: true, totalSeconds: 900 }), "Mély fókusz");
		assert.equal(resolveSidebarFocusTitle(t3, { paused: true, isRunning: false, totalSeconds: 900 }), MOMENTUM_PAUSED_LABEL);
		assert.equal(resolveSidebarFocusTitle(t3, { paused: false, isRunning: false, totalSeconds: 900 }), "Inaktív");
		assert.equal(resolveSidebarFocusTitle(t0, { paused: false, isRunning: false, totalSeconds: 0 }), "Fókusz");

		// classifySwitchTone
		assert.equal(classifySwitchTone(-1), "clean");
		assert.equal(classifySwitchTone(Number.NaN), "clean");
		assert.equal(classifySwitchTone(0), "clean");
		assert.equal(classifySwitchTone(1), "neutral");
		assert.equal(classifySwitchTone(4), "neutral");
		assert.equal(classifySwitchTone(5), "warn");
		assert.equal(classifySwitchTone(42), "warn");

		// formatDailyPaceStatus precedence
		const baseStatus = {
			todayProgressPct: 50,
			todayTargetMinutes: 90,
			scheduleElapsedPct: 50,
			scheduleDonePct: 50,
			isWarmup: false,
			isOvercharged: false,
			paused: false,
		};
		assert.equal(formatDailyPaceStatus({ ...baseStatus, todayTargetMinutes: 0 }), "Nincs napi cél");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, todayTargetMinutes: Number.NaN }), "Nincs napi cél");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, paused: true }), "Szüneteltetve");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, todayProgressPct: 100, isOvercharged: false }), "Mai cél teljesítve");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, todayProgressPct: 120, isOvercharged: true }), "Túlteljesítve");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, isWarmup: true }), "Bemelegítés");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, scheduleElapsedPct: undefined }), "Mai tempó");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, scheduleDonePct: undefined }), "Mai tempó");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, scheduleElapsedPct: 60, scheduleDonePct: 56 }), "A terv mögött jársz");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, scheduleElapsedPct: 60, scheduleDonePct: 57 }), "Időben vagy");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, scheduleElapsedPct: 60, scheduleDonePct: 60 }), "Időben vagy");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, scheduleElapsedPct: 60, scheduleDonePct: 63 }), "Időben vagy");
		assert.equal(formatDailyPaceStatus({ ...baseStatus, scheduleElapsedPct: 60, scheduleDonePct: 64 }), "Előnyben vagy");

		// formatSidebarMultiplier
		assert.equal(formatSidebarMultiplier(0), "0,00×");
		assert.equal(formatSidebarMultiplier(0.3), "0,30×");
		assert.equal(formatSidebarMultiplier(1.04), "1,04×");
		assert.equal(formatSidebarMultiplier(4.5), "3,00×");
		assert.equal(formatSidebarMultiplier(Number.NaN), "1,00×");
	});

	it("V490-2: live 4m/8m/15m/30m crossings celebrate once with exact CSS vars/diamonds/announcement, clean up on animationend, and handle single-tick multi-tier jump & distraction reset", async () => {
		await withStubDocument(async () => {
			const t0 = 1_781_000_000_000;
			let fakeNow = t0;
			let registeredWidget: PluginView | null = null;
			const notifListeners: Array<(e: PluginNotification) => void> = [];
			const abort = new AbortController();
			const mountAbort = new AbortController();
			const container = new StubElement("div");

			const startSnap = makeSnap({
				computedAtMs: t0,
				isWarmup: false,
				paused: false,
				focus: { currentFocusBlockMinutes: 3.95, longestFocusBlockMinutes: 3.95, interruptionCount: 0, awayMinutes: 0 },
			});
			let serverSnap = startSnap;

			const docListeners = new Map<string, Array<() => void>>();
			const docTarget = {
				visibilityState: "visible",
				hasFocus: () => true,
				addEventListener: (type: string, fn: () => void, opts?: { signal?: AbortSignal }) => {
					if (opts?.signal?.aborted) return;
					const list = docListeners.get(type) ?? [];
					list.push(fn);
					docListeners.set(type, list);
				},
			};

			const mockCtx = {
				manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.9.0", minAppVersion: "0.7.0" },
				signal: abort.signal,
				cleanup: () => undefined,
				registerView: () => () => undefined,
				registerAction: () => () => undefined,
				placeAction: () => () => undefined,
				refreshActions: () => undefined,
				registerSidebarWidget: (w: PluginView) => {
					registeredWidget = w;
					return () => undefined;
				},
				registerSettings: () => () => undefined,
				registerToolRenderer: () => () => undefined,
				call: async (op: string) => {
					if (op === "get-momentum") return serverSnap;
					return serverSnap;
				},
				onNotification: (l: (e: PluginNotification) => void) => {
					notifListeners.push(l);
					return () => undefined;
				},
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: {
					pathname: () => "/chat/session-alpha",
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

			const ctrl = registerMomentumTopBar(mockCtx, {
				liveTickMs: 0,
				clockTickMs: 15,
				awaySafetyFlushMs: 0,
				routePollMs: 0,
				bootTelemetryDelayMs: 0,
				now: () => fakeNow,
				windowTarget: null,
				documentTarget: docTarget,
			});

			try {
				(registeredWidget as unknown as PluginView).mount(container as unknown as HTMLElement, mountAbort.signal);
				await new Promise((r) => setTimeout(r, 25));

				const card = container.findOne((el) => el.className.includes("ep-mom-sb-card"))!;
				const focusBox = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-focus-box") === "true")!;
				const focusTitle = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-focus-title") === "true")!;
				const celebration = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-celebration") === "true")!;
				const nextEl = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-next") === "true")!;
				const announceEl = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-announce") === "true")!;
				const interruptsEl = container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-interrupts") === "true")!;
				const diamonds = container.findAll((el) => el.className.split(/\s+/).includes("ep-mom-sb-diamond"));
				const diamondCores = container.findAll((el) => el.className.split(/\s+/).includes("ep-mom-sb-diamond-core"));
				assert.equal(diamonds.length, 4);
				assert.equal(diamondCores.length, 4);

				// 03:57 -> Tier 0, 0 diamonds, no celebration
				assert.equal(card.getAttribute("data-focus-tier"), "0");
				assert.equal(celebration.className.includes("is-playing"), false);

				// Live tick 03:57 -> 04:00 (Tier 0 -> 1)
				fakeNow = t0 + 3_000;
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(card.getAttribute("data-focus-tier"), "1");
				assert.equal(focusBox.getAttribute("data-focus-tier"), "1");
				assert.equal(diamonds[0]!.getAttribute("data-earned"), "true");
				assert.equal(diamonds[1]!.getAttribute("data-earned"), "false");
				assert.equal(focusTitle.textContent, "Fókusz");
				assert.equal(nextEl.textContent, "8 percnél új szint");
				assert.equal(celebration.className.includes("is-playing"), true);
				assert.equal(celebration.getAttribute("data-celebrate-tier"), "1");
				assert.equal(celebration.style["--ep-unlock-duration"], "460ms");
				assert.equal(celebration.style["--ep-unlock-peak"], "0.12");
				assert.equal(diamondCores[0]!.className.includes("ep-mom-sb-diamond-unlock"), true);
				assert.equal(announceEl.textContent, "4 perc megszakítás nélküli fókusz");

				// Fire animationend -> removes is-playing immediately
				for (const fn of celebration.listeners.get("animationend") ?? []) fn();
				assert.equal(celebration.className.includes("is-playing"), false);

				// Live tick -> 08:00 (Tier 1 -> 2, Stabil fókusz)
				fakeNow = t0 + 243_000;
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(card.getAttribute("data-focus-tier"), "2");
				assert.equal(focusTitle.textContent, "Stabil fókusz");
				assert.equal(diamonds.filter((d) => d.getAttribute("data-earned") === "true").length, 2);
				assert.equal(nextEl.textContent, "15 percnél új szint");
				assert.equal(celebration.className.includes("is-playing"), true);
				assert.equal(celebration.getAttribute("data-celebrate-tier"), "2");
				assert.equal(celebration.style["--ep-unlock-duration"], "500ms");
				assert.equal(celebration.style["--ep-unlock-peak"], "0.16");
				for (const fn of celebration.listeners.get("animationend") ?? []) fn();

				// Backend confirms 8m progress (opens fresh 10m unconfirmed budget), then live tick -> 15:00 (Tier 2 -> 3, Mély fókusz)
				const confirm8m = makeSnap({
					computedAtMs: fakeNow,
					isWarmup: false,
					paused: false,
					focus: { currentFocusBlockMinutes: 8, longestFocusBlockMinutes: 8, interruptionCount: 0, awayMinutes: 0 },
				});
				serverSnap = confirm8m;
				for (const l of notifListeners) l({ pluginId: "exam-planner", topic: "momentum-updated", data: confirm8m });
				fakeNow += 420_000; // +7m -> 15:00
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(card.getAttribute("data-focus-tier"), "3");
				assert.equal(focusTitle.textContent, "Mély fókusz");
				assert.equal(diamonds.filter((d) => d.getAttribute("data-earned") === "true").length, 3);
				assert.equal(nextEl.textContent, "30 percnél új szint");
				assert.equal(celebration.className.includes("is-playing"), true);
				assert.equal(celebration.getAttribute("data-celebrate-tier"), "3");
				assert.equal(celebration.style["--ep-unlock-duration"], "560ms");
				assert.equal(celebration.style["--ep-unlock-peak"], "0.21");
				for (const fn of celebration.listeners.get("animationend") ?? []) fn();

				// Backend confirms 15m -> 24m progress as study continues, then live tick -> 30:00 (Tier 3 -> 4, Csúcsfókusz, nextEl hidden, 640ms / 0.30)
				const confirm15m = makeSnap({
					computedAtMs: fakeNow,
					isWarmup: false,
					paused: false,
					focus: { currentFocusBlockMinutes: 15, longestFocusBlockMinutes: 15, interruptionCount: 0, awayMinutes: 0 },
				});
				serverSnap = confirm15m;
				for (const l of notifListeners) l({ pluginId: "exam-planner", topic: "momentum-updated", data: confirm15m });
				fakeNow += 540_000; // +9m -> 24:00
				const confirm24m = makeSnap({
					computedAtMs: fakeNow,
					isWarmup: false,
					paused: false,
					focus: { currentFocusBlockMinutes: 24, longestFocusBlockMinutes: 24, interruptionCount: 0, awayMinutes: 0 },
				});
				serverSnap = confirm24m;
				for (const l of notifListeners) l({ pluginId: "exam-planner", topic: "momentum-updated", data: confirm24m });
				fakeNow += 360_000; // +6m -> 30:00
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(card.getAttribute("data-focus-tier"), "4");
				assert.equal(focusTitle.textContent, "Csúcsfókusz");
				assert.equal(diamonds.filter((d) => d.getAttribute("data-earned") === "true").length, 4);
				assert.equal(nextEl.style.display, "none");
				assert.equal(celebration.className.includes("is-playing"), true);
				assert.equal(celebration.getAttribute("data-celebrate-tier"), "4");
				assert.equal(celebration.style["--ep-unlock-duration"], "640ms");
				assert.equal(celebration.style["--ep-unlock-peak"], "0.3");
				assert.equal(announceEl.textContent, "Csúcsfókusz — 30 perc");
				for (const fn of celebration.listeners.get("animationend") ?? []) fn();

				// Distraction reset: 30:00 -> 00:00, interruptionCount 0 -> 3 => Tier 0, 0 diamonds, Fókusz, announceEl="", no celebration
				const resetSnap = makeSnap({
					computedAtMs: fakeNow,
					isWarmup: false,
					paused: false,
					focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 30, interruptionCount: 3, awayMinutes: 2 },
				});
				serverSnap = resetSnap;
				for (const l of notifListeners) l({ pluginId: "exam-planner", topic: "momentum-updated", data: resetSnap });
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(card.getAttribute("data-focus-tier"), "0");
				assert.equal(diamonds.filter((d) => d.getAttribute("data-earned") === "true").length, 0);
				assert.equal(focusTitle.textContent, "Fókusz");
				assert.equal(nextEl.style.display, "");
				assert.equal(nextEl.textContent, "4 percnél új szint");
				assert.equal(interruptsEl.textContent, "3");
				assert.equal(interruptsEl.getAttribute("data-tone"), "neutral");
				assert.equal(announceEl.textContent, "");
				assert.equal(celebration.className.includes("is-playing"), false);

				// Single-tick multi-threshold jump (00:00 -> 09:00 crossing 4m + 8m simultaneously): exactly 1 celebration with data-celebrate-tier="2"
				fakeNow += 540_000;
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(card.getAttribute("data-focus-tier"), "2");
				assert.equal(celebration.className.includes("is-playing"), true);
				assert.equal(celebration.getAttribute("data-celebrate-tier"), "2");
				assert.equal(announceEl.textContent, "Stabil fókusz — 8 perc");
			} finally {
				mountAbort.abort();
				ctrl.dispose();
				abort.abort();
			}
		});
	});

	it("V490-3: anti-spam celebration guards (initial hydrate @ 32:00, modal open/close, pause->resume, hidden->visible no-leak, checkpointedMs routine hydrate vs catch-up, stealth restore, reduced-motion, null/minimal documentTarget)", async () => {
		await withStubDocument(async () => {
			// Helper for anti-spam scenarios
			async function createAntiSpamHarness(opts: {
				initialFocusMin: number;
				documentTarget?: { visibilityState?: string; hasFocus?: () => boolean; addEventListener?: (t: string, fn: () => void, o?: { signal?: AbortSignal }) => void } | null;
			}) {
				const t0 = 1_782_000_000_000;
				let fakeNow = t0;
				let registeredWidget: PluginView | null = null;
				const notifListeners: Array<(e: PluginNotification) => void> = [];
				const resyncListeners: Array<() => void> = [];
				const abort = new AbortController();
				const mountAbort = new AbortController();
				const container = new StubElement("div");
				let dialogAbort: AbortController | null = null;
				let serverSnap = makeSnap({
					computedAtMs: t0,
					isWarmup: false,
					paused: false,
					focus: { currentFocusBlockMinutes: opts.initialFocusMin, longestFocusBlockMinutes: opts.initialFocusMin, interruptionCount: 0, awayMinutes: 0 },
				});

				const mockCtx = {
					manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.9.0", minAppVersion: "0.7.0" },
					signal: abort.signal,
					cleanup: () => undefined,
					registerView: () => () => undefined,
					registerAction: () => () => undefined,
					placeAction: () => () => undefined,
					refreshActions: () => undefined,
					registerSidebarWidget: (w: PluginView) => {
						registeredWidget = w;
						return () => undefined;
					},
					registerSettings: () => () => undefined,
					registerToolRenderer: () => () => undefined,
					call: async (op: string, input?: unknown) => {
						if (op === "get-momentum") return { ...serverSnap, computedAtMs: fakeNow };
						if (op === "update-momentum-state") {
							const p = (input ?? {}) as Record<string, unknown>;
							if (p.action === "toggle-pause") {
								serverSnap = { ...serverSnap, paused: !serverSnap.paused, computedAtMs: fakeNow };
							} else if (p.action === "toggle-hidden") {
								serverSnap = { ...serverSnap, pillHidden: Boolean(p.pillHidden), computedAtMs: fakeNow };
							}
							return serverSnap;
						}
						return serverSnap;
					},
					onNotification: (l: (e: PluginNotification) => void) => {
						notifListeners.push(l);
						return () => undefined;
					},
					onAppEvent: () => () => undefined,
					onResync: (l: () => void) => {
						resyncListeners.push(l);
						return () => undefined;
					},
					app: {
						pathname: () => "/chat/session-beta",
						openSession: () => undefined,
						openHome: () => undefined,
						openView: () => undefined,
						openSettings: () => undefined,
					},
					ui: {
						mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
						mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
						openDialog: (props: PluginDialogProps) => {
							dialogAbort?.abort();
							dialogAbort = new AbortController();
							const dlg = new StubElement("div");
							if (typeof props.content === "function") {
								props.content(dlg as unknown as HTMLElement, dialogAbort.signal);
							}
							return {
								update: () => undefined,
								dispose: () => {
									dialogAbort?.abort();
									props.onClose?.();
								},
							};
						},
					},
				} as unknown as PluginFrontendContext;

				const ctrl = registerMomentumTopBar(mockCtx, {
					liveTickMs: 0,
					clockTickMs: 15,
					awaySafetyFlushMs: 0,
					routePollMs: 0,
					bootTelemetryDelayMs: 0,
					now: () => fakeNow,
					windowTarget: null,
					documentTarget: opts.documentTarget,
				});
				(registeredWidget as unknown as PluginView).mount(container as unknown as HTMLElement, mountAbort.signal);
				await new Promise((r) => setTimeout(r, 30));

				return {
					t0,
					container,
					getNow: () => fakeNow,
					setNow: (ms: number) => {
						fakeNow = ms;
					},
					advanceMs: (ms: number) => {
						fakeNow += ms;
					},
					setServerSnap: (s: MomentumSnapshot) => {
						serverSnap = s;
					},
					emitSnap: (s: MomentumSnapshot) => {
						serverSnap = s;
						for (const l of notifListeners) l({ pluginId: "exam-planner", topic: "momentum-updated", data: s });
					},
					card: () => container.findOne((el) => el.className.includes("ep-mom-sb-card"))!,
					focusTitle: () => container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-focus-title") === "true")!,
					celebration: () => container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-celebration") === "true")!,
					diamonds: () => container.findAll((el) => el.className.split(/\s+/).includes("ep-mom-sb-diamond")),
					triggerBtn: () => container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar") === "true")!,
					pauseBtn: () => container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-pause") === "true")!,
					hideBtn: () => container.findOne((el) => el.getAttribute("data-ep-momentum-hide") === "true")!,
					stealthBtn: () => container.findOne((el) => el.getAttribute("data-ep-momentum-stealth") === "true")!,
					closeDialog: () => {
						dialogAbort?.abort();
					},
					dispose: () => {
						dialogAbort?.abort();
						mountAbort.abort();
						ctrl.dispose();
						abort.abort();
					},
				};
			}

			// 1. Initial hydrate directly at 32:00 -> Tier 4 + 4 diamonds immediately, 0 celebration!
			const h1 = await createAntiSpamHarness({ initialFocusMin: 32, documentTarget: null });
			try {
				assert.equal(h1.card().getAttribute("data-focus-tier"), "4");
				assert.equal(h1.diamonds().filter((d) => d.getAttribute("data-earned") === "true").length, 4);
				assert.equal(h1.celebration().className.includes("is-playing"), false, "initial hydrate @ 32:00 must NOT celebrate");
			} finally {
				h1.dispose();
			}

			// 2. Modal open/close @ 18:42, Pause (3 diamonds preserved, Szünet, data-running=false) -> Resume, Stealth hide -> restore @ 16:00: ALL 0 celebrations!
			// Also verifies stub documentTarget without addEventListener does not throw.
			const h2 = await createAntiSpamHarness({
				initialFocusMin: 18.7,
				documentTarget: { visibilityState: "visible", hasFocus: () => true },
			});
			try {
				assert.equal(h2.card().getAttribute("data-focus-tier"), "3");
				assert.equal(h2.celebration().className.includes("is-playing"), false);

				// Modal open/close
				h2.triggerBtn().click();
				await new Promise((r) => setTimeout(r, 25));
				h2.closeDialog();
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(h2.celebration().className.includes("is-playing"), false, "modal open/close must NOT celebrate");

				// Pause -> diamonds preserved, title Szünet, data-running=false, data-paused=true
				h2.pauseBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h2.card().getAttribute("data-running"), "false");
				assert.equal(h2.card().getAttribute("data-paused"), "true");
				assert.equal(h2.focusTitle().textContent, MOMENTUM_PAUSED_LABEL);
				assert.equal(h2.diamonds().filter((d) => d.getAttribute("data-earned") === "true").length, 3, "earned diamonds must stay visible during pause");

				// Resume -> 0 celebration
				h2.pauseBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h2.card().getAttribute("data-running"), "true");
				assert.equal(h2.celebration().className.includes("is-playing"), false, "pause->resume must NOT celebrate");

				// Stealth hide -> restore -> Tier 3 set silently, 0 celebration!
				h2.hideBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				h2.stealthBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h2.card().getAttribute("data-focus-tier"), "3");
				assert.equal(h2.celebration().className.includes("is-playing"), false, "stealth restore must NOT celebrate");
			} finally {
				h2.dispose();
			}

			// 3. visibilitychange hidden -> visible crossing 4m suppresses celebration WITHOUT leaking suppression to next live 07:59->08:00 crossing!
			const visListeners: Array<() => void> = [];
			const visDoc = {
				visibilityState: "visible",
				hasFocus: () => true,
				addEventListener: (type: string, fn: () => void, opts?: { signal?: AbortSignal }) => {
					if (type === "visibilitychange" && !opts?.signal?.aborted) visListeners.push(fn);
				},
			};
			const h3 = await createAntiSpamHarness({ initialFocusMin: 3.5, documentTarget: visDoc });
			try {
				// Hide tab -> backend advances past 4:00 (5.0m) -> return visible
				visDoc.visibilityState = "hidden";
				for (const fn of [...visListeners]) fn();
				h3.advanceMs(90_000);
				h3.emitSnap(
					makeSnap({
						computedAtMs: h3.getNow(),
						isWarmup: false,
						paused: false,
						focus: { currentFocusBlockMinutes: 5.0, longestFocusBlockMinutes: 5.0, interruptionCount: 0, awayMinutes: 0 },
					}),
				);
				visDoc.visibilityState = "visible";
				for (const fn of [...visListeners]) fn();
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h3.card().getAttribute("data-focus-tier"), "1");
				assert.equal(h3.celebration().className.includes("is-playing"), false, "hidden->visible catch-up must NOT celebrate");

				// Now live-study to 08:00 -> MUST celebrate (no leaked suppression flag!)
				h3.advanceMs(180_000);
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h3.card().getAttribute("data-focus-tier"), "2");
				assert.equal(h3.celebration().className.includes("is-playing"), true, "subsequent live 07:59->08:00 crossing MUST celebrate after hidden->visible");
				assert.equal(h3.celebration().getAttribute("data-celebrate-tier"), "2");
			} finally {
				h3.dispose();
			}

			// 3b. M3a immediate post-visible crossing (ZERO intermediate setTimeout between visible and advanceMs):
			//     reaching 07:57 (7.95m) while hidden -> dispatch "visible" -> immediately advance +3s to 08:00 -> MUST celebrate!
			const visListenersB: Array<() => void> = [];
			const visDocB = {
				visibilityState: "visible",
				hasFocus: () => true,
				addEventListener: (type: string, fn: () => void, opts?: { signal?: AbortSignal }) => {
					if (type === "visibilitychange" && !opts?.signal?.aborted) visListenersB.push(fn);
				},
			};
			const h3b = await createAntiSpamHarness({ initialFocusMin: 3.5, documentTarget: visDocB });
			try {
				visDocB.visibilityState = "hidden";
				for (const fn of [...visListenersB]) fn();
				h3b.advanceMs(267_000);
				h3b.emitSnap(
					makeSnap({
						computedAtMs: h3b.getNow(),
						isWarmup: false,
						paused: false,
						focus: { currentFocusBlockMinutes: 7.95, longestFocusBlockMinutes: 7.95, interruptionCount: 0, awayMinutes: 0 },
					}),
				);
				visDocB.visibilityState = "visible";
				for (const fn of [...visListenersB]) fn();
				// Immediately advance +3s to 08:00 with ZERO intermediate setTimeout!
				h3b.advanceMs(3_000);
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h3b.card().getAttribute("data-focus-tier"), "2");
				assert.equal(
					h3b.celebration().className.includes("is-playing"),
					true,
					"immediate post-visible crossing (07:57 -> visible -> +3s = 08:00) must celebrate with 0 flag leak",
				);
			} finally {
				h3b.dispose();
			}

			// 4. checkpointedMs: routine background hydrate/momentum-updated >2s later at 03:55 does NOT suppress live 03:59->04:00,
			//    AND routine emitSnap(3.5) right at exact 04:00 (before next timer tick) MUST celebrate (kills M2),
			//    whereas a genuine backend catch-up jump (>2s ahead of checkpointedMs) DOES suppress!
			const h4 = await createAntiSpamHarness({ initialFocusMin: 3.5, documentTarget: null });
			try {
				// Advance 25s live to 03:55, then routine backend flush confirms 3.5m (same checkpointedMs!)
				h4.advanceMs(25_000);
				h4.emitSnap(
					makeSnap({
						computedAtMs: h4.getNow(),
						isWarmup: false,
						paused: false,
						focus: { currentFocusBlockMinutes: 3.5, longestFocusBlockMinutes: 3.5, interruptionCount: 0, awayMinutes: 0 },
					}),
				);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(h4.card().getAttribute("data-focus-tier"), "0");

				// Live crossing 03:55 -> 04:00 MUST celebrate!
				h4.advanceMs(5_000);
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h4.card().getAttribute("data-focus-tier"), "1");
				assert.equal(h4.celebration().className.includes("is-playing"), true, "routine background hydrate must NOT suppress subsequent live 03:59->04:00 crossing");
				for (const fn of h4.celebration().listeners.get("animationend") ?? []) fn();

				// Real backend catch-up jump from 04:00 -> 10:00 (>2s ahead of checkpointedMs) MUST NOT celebrate!
				h4.emitSnap(
					makeSnap({
						computedAtMs: h4.getNow(),
						isWarmup: false,
						paused: false,
						focus: { currentFocusBlockMinutes: 10.0, longestFocusBlockMinutes: 10.0, interruptionCount: 0, awayMinutes: 0 },
					}),
				);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(h4.card().getAttribute("data-focus-tier"), "2");
				assert.equal(h4.celebration().className.includes("is-playing"), false, "real backend catch-up jump >2s must NOT celebrate");
			} finally {
				h4.dispose();
			}

			// 4b. M2 exact boundary: start at 3.5m (03:30), advance +30s to exact 04:00 BEFORE next timer tick,
			//     then emit routine emitSnap(3.5) -> checkpointedMs matches 04:00 so celebration MUST fire!
			const h4b = await createAntiSpamHarness({ initialFocusMin: 3.5, documentTarget: null });
			try {
				h4b.advanceMs(30_000);
				h4b.emitSnap(
					makeSnap({
						computedAtMs: h4b.getNow(),
						isWarmup: false,
						paused: false,
						focus: { currentFocusBlockMinutes: 3.5, longestFocusBlockMinutes: 3.5, interruptionCount: 0, awayMinutes: 0 },
					}),
				);
				assert.equal(h4b.card().getAttribute("data-focus-tier"), "1");
				assert.equal(
					h4b.celebration().className.includes("is-playing"),
					true,
					"routine emitSnap(3.5) at exact 04:00 before timer tick must celebrate (checkpointedMs guard)",
				);
			} finally {
				h4b.dispose();
			}

			// 4c. M9 explicit documentTarget: null MUST NOT fall back to globalThis.document (even when global document is hidden!)
			const globalDoc = (globalThis as unknown as { document: Record<string, unknown> }).document;
			const prevGlobalVis = globalDoc.visibilityState;
			const prevGlobalAddListener = globalDoc.addEventListener;
			let globalVisSub = 0;
			globalDoc.visibilityState = "hidden";
			globalDoc.addEventListener = (type: string) => {
				if (type === "visibilitychange") globalVisSub += 1;
			};
			try {
				const h4c = await createAntiSpamHarness({ initialFocusMin: 3.95, documentTarget: null });
				try {
					h4c.advanceMs(5_000);
					await new Promise((r) => setTimeout(r, 30));
					assert.equal(globalVisSub, 0, "explicit documentTarget: null must never subscribe to globalThis.document");
					assert.equal(h4c.card().getAttribute("data-focus-tier"), "1");
					assert.equal(
						h4c.celebration().className.includes("is-playing"),
						true,
						"explicit documentTarget: null must ignore globalThis.document.visibilityState='hidden' and celebrate",
					);
				} finally {
					h4c.dispose();
				}
			} finally {
				if (prevGlobalVis === undefined) delete globalDoc.visibilityState;
				else globalDoc.visibilityState = prevGlobalVis;
				if (prevGlobalAddListener === undefined) delete globalDoc.addEventListener;
				else globalDoc.addEventListener = prevGlobalAddListener;
			}

			// 5. prefers-reduced-motion: reduce mock -> 03:59 -> 04:00 updates Tier 1 cleanly with is-playing=false!
			const prevMatchMedia = (globalThis as { matchMedia?: unknown }).matchMedia;
			(globalThis as { matchMedia?: unknown }).matchMedia = (q: string) => ({
				matches: q.includes("prefers-reduced-motion: reduce"),
			});
			const h5 = await createAntiSpamHarness({ initialFocusMin: 3.95, documentTarget: null });
			try {
				h5.advanceMs(5_000);
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h5.card().getAttribute("data-focus-tier"), "1");
				assert.equal(h5.celebration().className.includes("is-playing"), false, "prefers-reduced-motion: reduce must never play celebration animation");
			} finally {
				h5.dispose();
				if (prevMatchMedia === undefined) delete (globalThis as { matchMedia?: unknown }).matchMedia;
				else (globalThis as { matchMedia?: unknown }).matchMedia = prevMatchMedia;
			}
		});
	});
});

describe("Momentum Reset-Clock UI Fix: warmup focus clock ticking, pre-hydration guard & inactive-gap exclusion", () => {
	it("EARS-4: computeLiveFocusClockSeconds ticks during warmup & AI-thinking when active, and freezes on pause/away", () => {
		const t0 = 1_780_000_000_000;
		const warmupSnap = makeSnap({
			computedAtMs: t0,
			isWarmup: true,
			paused: false,
			activeMinutes: 0,
			focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
		});

		const tick1 = computeLiveFocusClockSeconds(warmupSnap, t0 + 1_000, { isAiThinking: false, isActive: true });
		const tick5 = computeLiveFocusClockSeconds(warmupSnap, t0 + 5_000, { isAiThinking: false, isActive: true });
		assert.equal(tick1.isLiveTicking, true, "warmup clock must tick when active");
		assert.equal(tick1.totalSeconds, 1);
		assert.equal(tick5.isLiveTicking, true);
		assert.equal(tick5.totalSeconds, 5);

		// Ticks continuously while AI is streaming/thinking as long as learner is active and not paused
		const aiRes = computeLiveFocusClockSeconds(warmupSnap, t0 + 10_000, { isAiThinking: true, isActive: true });
		assert.equal(aiRes.isLiveTicking, true, "AI thinking must NOT freeze Focus Block clock");
		assert.equal(aiRes.totalSeconds, 10);

		// Still freezes cleanly on pause and away
		const pausedRes = computeLiveFocusClockSeconds({ ...warmupSnap, paused: true }, t0 + 10_000, {
			isAiThinking: false,
			isActive: true,
		});
		assert.equal(pausedRes.isLiveTicking, false);
		assert.equal(pausedRes.totalSeconds, 0);

		const awayRes = computeLiveFocusClockSeconds(warmupSnap, t0 + 10_000, { isAiThinking: false, isActive: false });
		assert.equal(awayRes.isLiveTicking, false);
		assert.equal(awayRes.totalSeconds, 0);
	});

	it("EARS-5: registerMomentumTopBar freezes pre-hydration placeholder, ticks warmup clock after hydration, and excludes inactive blur/away gaps from sidebar, popover & liveTickTimer", async () => {
		await withStubDocument(async () => {
			let fakeNow = 1_780_000_000_000;
			let hasFocus = true;
			let hydrated = false;
			let resolveHydrate: ((snap: MomentumSnapshot) => void) | null = null;
			let latestServerSnap: MomentumSnapshot | null = null;
			const winListeners = new Map<string, Array<() => void>>();
			const notifListeners: Array<(e: PluginNotification) => void> = [];
			let registeredWidget: PluginView | null = null;
			const container = new StubElement("div");
			const dialogEl = new StubElement("div");
			const abort = new AbortController();
			const mountAbort = new AbortController();
			let dialogAbort: AbortController | null = null;
			const disposeDialog = () => {
				dialogAbort?.abort();
			};

			const mockCtx = {
				manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.5.0", minAppVersion: "0.7.0" },
				signal: abort.signal,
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
				call: (op: string) => {
					if (op === "get-momentum") {
						if (!hydrated) {
							return new Promise<MomentumSnapshot>((resolve) => {
								resolveHydrate = (snap) => {
									hydrated = true;
									latestServerSnap = snap;
									resolve(snap);
								};
							});
						}
						return Promise.resolve(latestServerSnap!);
					}
					return Promise.resolve(null);
				},
				onNotification: (l: (e: PluginNotification) => void) => {
					notifListeners.push(l);
					return () => undefined;
				},
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: {
					pathname: () => "/chat/c1",
					openSession: () => undefined,
					openHome: () => undefined,
					openView: () => undefined,
					openSettings: () => undefined,
				},
				ui: {
					mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
					mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: (props: PluginDialogProps) => {
						dialogAbort = new AbortController();
						dialogEl.replaceChildren();
						if (typeof props.content === "function") {
							props.content(dialogEl as unknown as HTMLElement, dialogAbort.signal);
						}
						return {
							update: () => undefined,
							dispose: disposeDialog,
						};
					},
				},
			} as unknown as PluginFrontendContext;

			const ctrl = registerMomentumTopBar(mockCtx, {
				liveTickMs: 15,
				clockTickMs: 15,
				awayDebounceMs: 60_000,
				awaySafetyFlushMs: 0,
				routePollMs: 0,
				bootTelemetryDelayMs: 0,
				now: () => fakeNow,
				windowTarget: {
					addEventListener: (type, fn) => {
						const list = winListeners.get(type) ?? [];
						list.push(fn);
						winListeners.set(type, list);
					},
				},
				documentTarget: {
					visibilityState: "visible",
					hasFocus: () => hasFocus,
					addEventListener: () => undefined,
				},
			});

			try {
				assert.ok(registeredWidget !== null);
				(registeredWidget as PluginView).mount(container as unknown as HTMLElement, mountAbort.signal);

				const clockEl = () => container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-clock") === "true")!;
				const sidebarCard = () => container.findOne((el) => el.className.includes("ep-mom-sb-card"))!;
				const triggerBtn = () => container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar") === "true")!;

				// 1. Pre-hydration guard: even with active route & advancing clock, placeholder MUST remain frozen at 00:00
				fakeNow += 12_000;
				await new Promise((r) => setTimeout(r, 35));
				assert.equal(clockEl().textContent, "00:00", "pre-hydration clock must stay at 00:00");
				assert.equal(
					sidebarCard().getAttribute("data-running"),
					"false",
					"pre-hydration sidebar card must be frozen (data-running=false)",
				);

				// 2. Hydrate with fresh post-reset warmup snapshot -> clock ticks live during warmup!
				const hydratedAt = fakeNow;
				const warmupSnap = makeSnap({
					computedAtMs: hydratedAt,
					isWarmup: true,
					paused: false,
					activeMinutes: 0,
					focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
				});
				resolveHydrate!(warmupSnap);
				await new Promise((r) => setTimeout(r, 25));

				// Advance 10s while active -> sidebar clock shows 00:10 with running=true
				fakeNow = hydratedAt + 10_000;
				await new Promise((r) => setTimeout(r, 35));
				assert.equal(clockEl().textContent, "00:10", "warmup sidebar clock must tick live after hydration");
				assert.equal(sidebarCard().getAttribute("data-running"), "true");

				// 3. Blur window for 60s -> clock freezes while away
				hasFocus = false;
				for (const fn of winListeners.get("blur") ?? []) fn();
				fakeNow = hydratedAt + 70_000; // 60s inactive gap
				await new Promise((r) => setTimeout(r, 35));
				assert.equal(sidebarCard().getAttribute("data-running"), "false");

				// 4. Focus window again and study 5 more seconds (total active = 10s + 5s = 15s, NOT 75s!)
				hasFocus = true;
				for (const fn of winListeners.get("focus") ?? []) fn();
				fakeNow = hydratedAt + 75_000;
				await new Promise((r) => setTimeout(r, 40));

				assert.equal(clockEl().textContent, "00:15", "sidebar clock must exclude the 60s inactive gap (10s+5s=15s, not 75s)");
				assert.equal(sidebarCard().getAttribute("data-running"), "true");

				// Popover clock must also reflect 15 mp (excluding the 60s away gap)
				triggerBtn().click();
				const popClock = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-focus-clock") === "true")!;
				assert.equal(popClock.textContent, "15 mp", "popover clock must exclude the 60s inactive gap");

				// liveTickTimer projection must also exclude the 60s away gap (15s = 0.25 min, NOT 1.25 min!)
				const projected = ctrl.getLatestSnapshot();
				assert.equal(projected.isWarmup, true);
				assert.equal(projected.activeMinutes, 0.25, "liveTickTimer must pass excludedActiveMs to projectLiveMomentum");
				assert.equal(projected.focus.currentFocusBlockMinutes, 0.25);

				// 5. Fresh backend snapshot resets excludedInactiveMs cleanly
				const freshAt = fakeNow;
				const freshSnap = makeSnap({
					computedAtMs: freshAt,
					isWarmup: true,
					paused: false,
					activeMinutes: 1,
					focus: { currentFocusBlockMinutes: 1, longestFocusBlockMinutes: 1, interruptionCount: 0, awayMinutes: 0 },
				});
				latestServerSnap = freshSnap;
				for (const l of notifListeners) {
					l({ pluginId: "exam-planner", topic: "momentum-updated", data: freshSnap });
				}
				fakeNow = freshAt + 4_000;
				await new Promise((r) => setTimeout(r, 35));
				assert.equal(clockEl().textContent, "01:04", "fresh backend snapshot must reset excludedInactiveMs");
				const popClockAfter = dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-focus-clock") === "true")!;
				assert.equal(popClockAfter.textContent, "1 p 04 mp");
			} finally {
				disposeDialog();
				mountAbort.abort();
				ctrl.dispose();
				abort.abort();
			}
		});
	});
});

describe("v4.6.4 Live Focus Clock Preservation across hydrate() / openPopover() (D1..D5, EARS-01..03)", () => {
	async function createFocusClockHarness(opts: {
		initialNowMs: number;
		initialSnapshot: MomentumSnapshot;
		onUpdateState?: (payload: Record<string, unknown>, nowMs: number) => MomentumSnapshot | null;
		onGetMomentum?: (nowMs: number) => MomentumSnapshot;
		liveTickMs?: number;
		clockTickMs?: number;
		stateChangeDebounceMs?: number;
		awayDebounceMs?: number;
		awaySafetyFlushMs?: number;
		bootTelemetryDelayMs?: number;
	}) {
		let fakeNow = opts.initialNowMs;
		let hasFocus = true;
		let serverSnap: MomentumSnapshot = opts.initialSnapshot;
		const winListeners = new Map<string, Array<() => void>>();
		const notifListeners: Array<(e: PluginNotification) => void> = [];
		const appEventListeners: Array<(e: { type: string; chatId?: string }) => void> = [];
		const resyncListeners: Array<() => void> = [];
		let registeredWidget: PluginView | null = null;
		const container = new StubElement("div");
		const dialogEl = new StubElement("div");
		const abort = new AbortController();
		const mountAbort = new AbortController();
		let dialogAbort: AbortController | null = null;
		let getMomentumCalls = 0;
		const updatePayloads: Array<Record<string, unknown>> = [];

		const disposeDialog = () => {
			dialogAbort?.abort();
		};

		const mockCtx = {
			manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.6.4", minAppVersion: "0.7.0" },
			signal: abort.signal,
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
			call: async (op: string, payload?: Record<string, unknown>) => {
				if (op === "get-momentum") {
					getMomentumCalls += 1;
					const next = opts.onGetMomentum ? opts.onGetMomentum(fakeNow) : { ...serverSnap, computedAtMs: fakeNow };
					serverSnap = next;
					return next;
				}
				if (op === "update-momentum-state") {
					const rec = (payload ?? {}) as Record<string, unknown>;
					updatePayloads.push(rec);
					const next = opts.onUpdateState ? opts.onUpdateState(rec, fakeNow) : { ...serverSnap, computedAtMs: fakeNow };
					if (next) serverSnap = next;
					return next;
				}
				return null;
			},
			onNotification: (l: (e: PluginNotification) => void) => {
				notifListeners.push(l);
				return () => undefined;
			},
			onAppEvent: (l: (e: { type: string; chatId?: string }) => void) => {
				appEventListeners.push(l);
				return () => undefined;
			},
			onResync: (l: () => void) => {
				resyncListeners.push(l);
				return () => undefined;
			},
			app: {
				pathname: () => "/chat/c1",
				openSession: () => undefined,
				openHome: () => undefined,
				openView: () => undefined,
				openSettings: () => undefined,
			},
			ui: {
				mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
				mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
				openDialog: (props: PluginDialogProps) => {
					dialogAbort = new AbortController();
					dialogEl.replaceChildren();
					if (typeof props.content === "function") {
						props.content(dialogEl as unknown as HTMLElement, dialogAbort.signal);
					}
					return {
						update: () => undefined,
						dispose: disposeDialog,
					};
				},
			},
		} as unknown as PluginFrontendContext;

		const ctrl = registerMomentumTopBar(mockCtx, {
			liveTickMs: opts.liveTickMs ?? 0,
			clockTickMs: opts.clockTickMs ?? 15,
			awayDebounceMs: opts.awayDebounceMs ?? 15,
			awaySafetyFlushMs: opts.awaySafetyFlushMs ?? 0,
			routePollMs: 0,
			bootTelemetryDelayMs: opts.bootTelemetryDelayMs ?? 5,
			stateChangeDebounceMs: opts.stateChangeDebounceMs ?? 10,
			now: () => fakeNow,
			windowTarget: {
				addEventListener: (type, fn) => {
					const list = winListeners.get(type) ?? [];
					list.push(fn);
					winListeners.set(type, list);
				},
			},
			documentTarget: {
				visibilityState: "visible",
				hasFocus: () => hasFocus,
				addEventListener: () => undefined,
			},
		});

		assert.ok(registeredWidget !== null);
		(registeredWidget as PluginView).mount(container as unknown as HTMLElement, mountAbort.signal);
		await new Promise((r) => setTimeout(r, 25));

		return {
			ctrl,
			container,
			dialogEl,
			getNow: () => fakeNow,
			setNow: (ms: number) => {
				fakeNow = ms;
			},
			advanceMs: (ms: number) => {
				fakeNow += ms;
			},
			setServerSnap: (snap: MomentumSnapshot) => {
				serverSnap = snap;
			},
			getMomentumCalls: () => getMomentumCalls,
			updatePayloads,
			sidebarClock: () => container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-clock") === "true")!,
			sidebarCard: () => container.findOne((el) => el.className.includes("ep-mom-sb-card"))!,
			triggerBtn: () => container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar") === "true")!,
			pauseBtn: () => container.findOne((el) => el.getAttribute("data-ep-momentum-sidebar-pause") === "true")!,
			popClock: () => dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-focus-clock") === "true")!,
			popDot: () => dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-live-dot") === "true")!,
			popFocusLine: () => dialogEl.findOne((el) => el.getAttribute("data-ep-momentum-focus-line") === "true")!,
			blur: () => {
				hasFocus = false;
				for (const fn of winListeners.get("blur") ?? []) fn();
			},
			focus: () => {
				hasFocus = true;
				for (const fn of winListeners.get("focus") ?? []) fn();
			},
			emitNotification: (topic: string, data?: unknown) => {
				for (const l of notifListeners) l({ pluginId: "exam-planner", topic, data });
			},
			emitAppEvent: (e: { type: string; chatId?: string }) => {
				for (const l of appEventListeners) l(e);
			},
			emitResync: () => {
				for (const l of resyncListeners) l();
			},
			closeDialog: () => {
				disposeDialog();
			},
			dispose: () => {
				disposeDialog();
				mountAbort.abort();
				ctrl.dispose();
				abort.abort();
			},
		};
	}

	it("D1 / EARS-01: openPopover -> async hydrate(fresh computedAtMs, cur=0) preserves 04:20 / 4 p 20 mp / Legjobb ma: 4 p with 0 DOM rebuilds, across 3x open/close + state-changed + onResync", async () => {
		await withStubDocument(async () => {
			const t0 = 1_780_100_000_000;
			const warmupZero = makeSnap({
				computedAtMs: t0,
				isWarmup: true,
				paused: false,
				activeMinutes: 0,
				focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
			});
			const h = await createFocusClockHarness({
				initialNowMs: t0,
				initialSnapshot: warmupZero,
				onGetMomentum: (nowMs) => ({
					...warmupZero,
					computedAtMs: nowMs,
				}),
			});
			try {
				// Active study for 260s (04:20)
				h.setNow(t0 + 260_000);
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "04:20");

				// Click ring -> openPopover() synchronously renders and kicks off async hydrate() returning fresh computedAtMs & cur=0
				const callsBefore = h.getMomentumCalls();
				h.triggerBtn().click();
				const rootBeforeHydrate = h.dialogEl.children[0];
				assert.equal(h.popClock().textContent, "4 p 20 mp");
				assert.ok(h.popFocusLine().textContent.includes("Legjobb ma: 4 p"));

				// Wait for async hydrate() to resolve and applySnapshot() to run
				await new Promise((r) => setTimeout(r, 35));
				assert.equal(h.getMomentumCalls(), callsBefore + 1, "openPopover must have completed hydrate()");
				assert.strictEqual(h.dialogEl.children[0], rootBeforeHydrate, "0 DOM rebuilds allowed across openPopover -> hydrate");
				assert.equal(h.sidebarClock().textContent, "04:20", "sidebar must NOT reset to 00:00 after hydrate");
				assert.equal(h.popClock().textContent, "4 p 20 mp", "popover must NOT reset to 0 mp after hydrate");
				assert.ok(h.popFocusLine().textContent.includes("Legjobb ma: 4 p"), "Legjobb ma must stay 4 p after hydrate");
				assert.equal(h.ctrl.getLatestSnapshot().activeMinutes, 0, "base activeMinutes must stay 0 (no phantom leakage)");

				// Cross minute boundary (04:20 -> 04:35, Math.round(longestFocusBlockMinutes): 4 -> 5) while open
				// and trigger a real applySnapshot() via hydrate() -> still 0 DOM rebuilds & Legjobb ma updates in-place
				h.setNow(t0 + 275_000);
				await new Promise((r) => setTimeout(r, 30));
				assert.strictEqual(h.dialogEl.children[0], rootBeforeHydrate, "0 DOM rebuilds across minute boundary tick");
				assert.ok(h.popFocusLine().textContent.includes("Legjobb ma: 5 p"), "Legjobb ma updates in-place to 5 p at 4m35s");
				const callsAtBoundary = h.getMomentumCalls();
				h.emitResync();
				await new Promise((r) => setTimeout(r, 35));
				assert.equal(h.getMomentumCalls(), callsAtBoundary + 1, "minute-boundary resync must execute hydrate/applySnapshot");
				assert.strictEqual(
					h.dialogEl.children[0],
					rootBeforeHydrate,
					"0 DOM rebuilds across minute-boundary applySnapshot (popoverDisplaySignature ignores longestFocusBlockMinutes)",
				);
				assert.equal(h.popClock().textContent, "4 p 35 mp");
				assert.ok(h.popFocusLine().textContent.includes("Legjobb ma: 5 p"));

				// Close popover, advance to 05:00, trigger state-changed debounced hydrate
				h.closeDialog();
				h.setNow(t0 + 300_000);
				h.emitNotification("state-changed");
				await new Promise((r) => setTimeout(r, 40));
				assert.equal(h.sidebarClock().textContent, "05:00");

				// Advance +15s (05:15), trigger onResync + 2nd & 3rd open/close
				h.setNow(t0 + 315_000);
				h.emitResync();
				await new Promise((r) => setTimeout(r, 30));
				h.triggerBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "05:15");
				assert.equal(h.popClock().textContent, "5 p 15 mp");
				assert.ok(h.popFocusLine().textContent.includes("Legjobb ma: 5 p"));

				h.closeDialog();
				h.triggerBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "05:15");
				assert.equal(h.popClock().textContent, "5 p 15 mp");
				assert.equal(h.ctrl.getLatestSnapshot().activeMinutes, 0);
			} finally {
				h.dispose();
			}
		});
	});

	it("D2a / EARS-02: AI streaming keeps Focus Block ticking continuously (+20s, 0 rollback on settle), <10s micro-glance record-telemetry, and backend catch-up (cur=2.0 -> 3.5) with 0 double-counting", async () => {
		await withStubDocument(async () => {
			const t0 = 1_780_200_000_000;
			const baseSnap = makeSnap({
				computedAtMs: t0,
				isWarmup: false,
				paused: false,
				activeMinutes: 10,
				focus: { currentFocusBlockMinutes: 2.0, longestFocusBlockMinutes: 2.0, interruptionCount: 0, awayMinutes: 0 },
			});
			const h = await createFocusClockHarness({
				initialNowMs: t0,
				initialSnapshot: baseSnap,
				awayDebounceMs: 15,
				awaySafetyFlushMs: 20,
				onUpdateState: (payload, nowMs) => ({
					...baseSnap,
					computedAtMs: nowMs,
				}),
			});
			try {
				// +30s active -> 02:30 (150s); open popover to observe both sidebar & popover live clocks
				h.setNow(t0 + 30_000);
				h.triggerBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "02:30");
				assert.equal(h.popClock().textContent, "2 p 30 mp");

				// turn-started -> +10s AI streaming: Focus Block MUST keep ticking continuously (+10s -> 02:40 / 2 p 40 mp)!
				h.emitAppEvent({ type: "turn-started", chatId: "c1" });
				h.advanceMs(10_000);
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "02:40", "AI streaming must NOT freeze sidebar Focus Block clock");
				assert.equal(h.popClock().textContent, "2 p 40 mp", "AI streaming must NOT freeze popover Focus Block clock");
				assert.equal(h.sidebarCard().getAttribute("data-running"), "true");

				// Mid-stream non-live backend snapshot (BEFORE turn-settled) must NOT set wasTicking=false via applySnapshot's isTickingNext!
				const midStreamSnap = makeSnap({
					computedAtMs: h.getNow(),
					isWarmup: false,
					paused: false,
					activeMinutes: 10,
					focus: { currentFocusBlockMinutes: 2.0, longestFocusBlockMinutes: 2.0, interruptionCount: 0, awayMinutes: 0 },
				});
				h.setServerSnap(midStreamSnap);
				h.emitNotification("momentum-updated", midStreamSnap);
				h.advanceMs(20_000);
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(
					h.sidebarClock().textContent,
					"03:00",
					"mid-stream non-live applySnapshot during turn-started must NOT freeze sidebar Focus Block clock",
				);
				assert.equal(
					h.popClock().textContent,
					"3 p 00 mp",
					"mid-stream non-live applySnapshot during turn-started must NOT freeze popover Focus Block clock",
				);
				assert.equal(h.sidebarCard().getAttribute("data-running"), "true");

				// turn-settled + backend applySnapshot (same cur=2.0) -> stays 03:00 / 3 p 00 mp with ZERO jump-back!
				h.emitAppEvent({ type: "turn-settled", chatId: "c1" });
				const settledSnap = makeSnap({
					computedAtMs: h.getNow(),
					isWarmup: false,
					paused: false,
					activeMinutes: 10,
					focus: { currentFocusBlockMinutes: 2.0, longestFocusBlockMinutes: 2.0, interruptionCount: 0, awayMinutes: 0 },
				});
				h.setServerSnap(settledSnap);
				h.emitNotification("momentum-updated", settledSnap);
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "03:00", "turn-settled + applySnapshot must have 0 rollback on sidebar");
				assert.equal(h.popClock().textContent, "3 p 00 mp", "turn-settled + applySnapshot must have 0 rollback on popover");
				assert.equal(h.sidebarCard().getAttribute("data-running"), "true");

				// blur +8s (<10s micro-glance) -> STILL freezes cleanly at 03:00
				h.blur();
				h.advanceMs(8_000);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(h.sidebarClock().textContent, "03:00");
				assert.equal(h.sidebarCard().getAttribute("data-running"), "false");

				// focus +30s active -> 03:30 (210s); record-telemetry flushes microGlances with computedAtMs=now, cur=2.0, interruptionCount=0
				h.focus();
				h.advanceMs(30_000);
				await new Promise((r) => setTimeout(r, 45));
				assert.ok(
					h.updatePayloads.some(
						(p) => p.action === "record-telemetry" && Array.isArray(p.microGlances) && p.microGlances.length === 1,
					),
					"micro-glance must flush record-telemetry with microGlances",
				);
				assert.equal(h.sidebarClock().textContent, "03:30", "record-telemetry flush must preserve 03:30");

				// Backend closes message pair: momentum-updated cur=3.5 (210s), best=3.5 -> still 03:30 (0 double-counting!)
				const catchupSnap = makeSnap({
					computedAtMs: h.getNow(),
					isWarmup: false,
					paused: false,
					activeMinutes: 11.5,
					focus: { currentFocusBlockMinutes: 3.5, longestFocusBlockMinutes: 3.5, interruptionCount: 0, awayMinutes: 0 },
				});
				h.setServerSnap(catchupSnap);
				h.emitNotification("momentum-updated", catchupSnap);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(h.sidebarClock().textContent, "03:30", "backend catch-up must NOT double-count (must be 03:30, not 05:30)");

				// +10s active -> 03:40 / 3 p 40 mp
				h.advanceMs(10_000);
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "03:40");
				assert.equal(h.popClock().textContent, "3 p 40 mp");

				// Paused state STILL freezes Focus Block clock cleanly
				const pausedSnap = makeSnap({
					computedAtMs: h.getNow(),
					isWarmup: false,
					paused: true,
					activeMinutes: 11.5,
					focus: { currentFocusBlockMinutes: 3.5, longestFocusBlockMinutes: 3.5, interruptionCount: 0, awayMinutes: 0 },
				});
				h.setServerSnap(pausedSnap);
				h.emitNotification("momentum-updated", pausedSnap);
				h.advanceMs(15_000);
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "03:40", "paused state must still freeze Focus Block clock");
				assert.equal(h.sidebarCard().getAttribute("data-running"), "false");
			} finally {
				h.dispose();
			}
		});
	});

	it("D2b / EARS-02: backend cur growth (warmup 8p -> first pair cur=0.5) opens fresh 10m idle budget so +4p reaches 12:00 (no premature freeze at 10:30)", async () => {
		await withStubDocument(async () => {
			const t0 = 1_780_250_000_000;
			const warmupSnap = makeSnap({
				computedAtMs: t0,
				isWarmup: true,
				paused: false,
				activeMinutes: 0,
				focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
			});
			const h = await createFocusClockHarness({
				initialNowMs: t0,
				initialSnapshot: warmupSnap,
			});
			try {
				// 8 minutes active reading in warmup -> 08:00
				h.setNow(t0 + 480_000);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(h.sidebarClock().textContent, "08:00");

				// First message pair finishes on backend: cur 0 -> 0.5, best 0.5
				const firstPairSnap = makeSnap({
					computedAtMs: t0 + 480_000,
					isWarmup: false,
					paused: false,
					activeMinutes: 0.5,
					focus: { currentFocusBlockMinutes: 0.5, longestFocusBlockMinutes: 0.5, interruptionCount: 0, awayMinutes: 0 },
				});
				h.setServerSnap(firstPairSnap);
				h.emitNotification("momentum-updated", firstPairSnap);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(h.sidebarClock().textContent, "08:00");

				// +4 minutes active reading -> MUST reach 12:00 / 12 p 00 mp / Legjobb ma: 12 p (not frozen at 10:30!)
				h.advanceMs(240_000);
				h.triggerBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "12:00");
				assert.equal(h.popClock().textContent, "12 p 00 mp");
				assert.ok(h.popFocusLine().textContent.includes("Legjobb ma: 12 p"));
			} finally {
				h.dispose();
			}
		});
	});

	it("D3 / EARS-03: 20m pause (>10m idle cap) freezes at 03:00 and resumes to 03:15; warmup reset-today (resetAtMs) resets to 00:00", async () => {
		await withStubDocument(async () => {
			const t0 = 1_780_300_000_000;
			let currentPaused = false;
			const warmupSnap = makeSnap({
				computedAtMs: t0,
				isWarmup: true,
				paused: false,
				activeMinutes: 0,
				focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
			});
			const h = await createFocusClockHarness({
				initialNowMs: t0,
				initialSnapshot: warmupSnap,
				onUpdateState: (payload, nowMs) => {
					if (payload.action === "toggle-pause") {
						currentPaused = !currentPaused;
						return { ...warmupSnap, paused: currentPaused, computedAtMs: nowMs };
					}
					return { ...warmupSnap, paused: currentPaused, computedAtMs: nowMs };
				},
			});
			try {
				// +180s -> 03:00
				h.setNow(t0 + 180_000);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(h.sidebarClock().textContent, "03:00");

				// Pause for 20 minutes (>10m idle cap)
				h.pauseBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				h.advanceMs(1_200_000);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(h.sidebarClock().textContent, "03:00", "20m pause must stay frozen at 03:00");
				assert.equal(h.sidebarCard().getAttribute("data-running"), "false");

				// Resume + 15s active -> 03:15 / 3 p 15 mp
				h.pauseBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				h.advanceMs(15_000);
				h.triggerBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "03:15");
				assert.equal(h.popClock().textContent, "3 p 15 mp");

				// Warmup reset-today (isWarmup stays true -> true, cur stays 0 -> 0, resetAtMs changes!)
				const resetSnap = makeSnap({
					computedAtMs: h.getNow(),
					resetAtMs: h.getNow(),
					isWarmup: true,
					paused: false,
					activeMinutes: 0,
					focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
				});
				h.setServerSnap(resetSnap);
				h.emitNotification("momentum-updated", resetSnap);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(h.sidebarClock().textContent, "00:00", "warmup reset-today with resetAtMs must reset sidebar to 00:00");
				assert.equal(h.popClock().textContent, "0 mp", "warmup reset-today must reset popover to 0 mp");
				assert.ok(h.popFocusLine().textContent.includes("Legjobb ma: 0 p"), "warmup reset-today must reset Legjobb ma to 0 p");
			} finally {
				h.dispose();
			}
		});
	});

	it("D4 / EARS-03: repeated hydrates cap at 10m & reset at 12m (cur=0); real away interruption resets to 00:00 keeping best; studyDay rollover resets both", async () => {
		await withStubDocument(async () => {
			// (a) Cumulative 10m idle cap across multiple hydrates (cur=0)
			const t0 = 1_780_400_000_000;
			const warmupSnap = makeSnap({
				computedAtMs: t0,
				isWarmup: true,
				paused: false,
				activeMinutes: 0,
				focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
			});
			const hA = await createFocusClockHarness({
				initialNowMs: t0,
				initialSnapshot: warmupSnap,
				onGetMomentum: (nowMs) => ({ ...warmupSnap, computedAtMs: nowMs }),
			});
			try {
				hA.setNow(t0 + 240_000);
				hA.emitResync();
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hA.sidebarClock().textContent, "04:00");

				hA.setNow(t0 + 480_000);
				hA.emitResync();
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hA.sidebarClock().textContent, "08:00");

				// At 10m -> capped at 10:00
				hA.setNow(t0 + 600_000);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hA.sidebarClock().textContent, "10:00");

				// At 12m hydrate (unconfirmedClientMs = 720_000 > 600_000, cur=0) -> resets to 00:00!
				hA.setNow(t0 + 720_000);
				hA.emitResync();
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hA.sidebarClock().textContent, "00:00", "unconfirmedClientMs > 10m with cur=0 must reset to 00:00");
			} finally {
				hA.dispose();
			}

			// (b) Real away interruption (interruptionCount 0->1, awayMinutes 0->0.5, cur=0, best=5.0)
			const t1 = 1_780_450_000_000;
			const activeSnap = makeSnap({
				studyDay: "2026-06-15",
				computedAtMs: t1,
				isWarmup: false,
				paused: false,
				activeMinutes: 5,
				focus: { currentFocusBlockMinutes: 5.0, longestFocusBlockMinutes: 5.0, interruptionCount: 0, awayMinutes: 0 },
			});
			const hB = await createFocusClockHarness({
				initialNowMs: t1,
				initialSnapshot: activeSnap,
			});
			try {
				hB.setNow(t1 + 120_000);
				hB.triggerBtn().click();
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hB.sidebarClock().textContent, "07:00");

				const awaySnap = makeSnap({
					studyDay: "2026-06-15",
					computedAtMs: t1 + 120_000,
					isWarmup: false,
					paused: false,
					activeMinutes: 5,
					focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 5.0, interruptionCount: 1, awayMinutes: 0.5 },
				});
				hB.setServerSnap(awaySnap);
				hB.emitNotification("momentum-updated", awaySnap);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hB.sidebarClock().textContent, "00:00");
				assert.equal(hB.popClock().textContent, "0 mp");
				assert.ok(hB.popFocusLine().textContent.includes("Legjobb ma: 5 p"));
			} finally {
				hB.dispose();
			}

			// (c) StudyDay rollover (2026-06-15 -> 2026-06-16)
			const hC = await createFocusClockHarness({
				initialNowMs: t1,
				initialSnapshot: activeSnap,
			});
			try {
				hC.setNow(t1 + 60_000);
				hC.triggerBtn().click();
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hC.sidebarClock().textContent, "06:00");

				const nextDaySnap = makeSnap({
					studyDay: "2026-06-16",
					computedAtMs: t1 + 60_000,
					isWarmup: true,
					paused: false,
					activeMinutes: 0,
					focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
				});
				hC.setServerSnap(nextDaySnap);
				hC.emitNotification("momentum-updated", nextDaySnap);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hC.sidebarClock().textContent, "00:00");
				assert.ok(hC.popFocusLine().textContent.includes("Legjobb ma: 0 p"));
			} finally {
				hC.dispose();
			}
		});
	});

	it("D5 / EARS-03: backward clock jump preserves monotonic 17:00; backend cur drop (15 -> 0) resets to 00:00 keeping Legjobb ma: 15 p; backend computeMomentumSnapshot emits resetAtMs conditionally", async () => {
		// Backend conditional resetAtMs emission (omitted when null, present when set)
		const nowMs = localMs(2026, 6, 15, 11, 0);
		const snapNoReset = computeMomentumSnapshot({
			nowMs,
			sessions: [],
			roadmap: makeRoadmap({ todayIso: "2026-06-15" }),
			persisted: validateMomentumState({ studyDay: "2026-06-15", pauses: [] }),
			dayStartHour: 4,
			dailyPracticeCap: 0,
			totalDueTodayCount: 0,
		});
		assert.equal("resetAtMs" in snapNoReset, false, "resetAtMs key must be omitted when there is no daily reset");

		const resetTs = localMs(2026, 6, 15, 10, 30);
		const snapWithReset = computeMomentumSnapshot({
			nowMs,
			sessions: [],
			roadmap: makeRoadmap({ todayIso: "2026-06-15" }),
			persisted: validateMomentumState({ studyDay: "2026-06-15", pauses: [], resetAtMs: resetTs }),
			dayStartHour: 4,
			dailyPracticeCap: 0,
			totalDueTodayCount: 0,
		});
		assert.equal(snapWithReset.resetAtMs, resetTs, "resetAtMs must be emitted when activeResetAtMs is set");

		await withStubDocument(async () => {
			const t0 = 1_780_500_000_000;
			const snap15 = makeSnap({
				studyDay: "2026-06-15",
				computedAtMs: t0,
				isWarmup: false,
				paused: false,
				activeMinutes: 15,
				focus: { currentFocusBlockMinutes: 15, longestFocusBlockMinutes: 15, interruptionCount: 0, awayMinutes: 0 },
			});
			const h = await createFocusClockHarness({
				initialNowMs: t0,
				initialSnapshot: snap15,
			});
			try {
				// +120s -> 17:00
				h.setNow(t0 + 120_000);
				h.triggerBtn().click();
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "17:00");

				// Clock jumps backwards by -30s -> monotonic 17:00 preserved
				h.setNow(t0 + 90_000);
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(h.sidebarClock().textContent, "17:00", "clock jump backwards must remain monotonic at 17:00");

				// Backend trailingUnpaused > 10m drops cur 15 -> 0 (same day, same interruptionCount)
				const droppedSnap = makeSnap({
					studyDay: "2026-06-15",
					computedAtMs: t0 + 120_000,
					isWarmup: false,
					paused: false,
					activeMinutes: 15,
					focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 15, interruptionCount: 0, awayMinutes: 0 },
				});
				h.setServerSnap(droppedSnap);
				h.emitNotification("momentum-updated", droppedSnap);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(h.sidebarClock().textContent, "00:00", "backend cur 15 -> 0 drop must reset to 00:00");
				assert.ok(h.popFocusLine().textContent.includes("Legjobb ma: 15 p"));
			} finally {
				h.dispose();
			}
		});
	});

	it("Pure state machine unit (createInitialLiveFocusClockState / advanceLiveFocusClock / readLiveFocusClock / reconcileLiveFocusClock): NaN safety, initial wasTicking, didReset flags, and nextUnconfirmedMs refresh", () => {
		const t0 = 1_780_600_000_000;
		const init = createInitialLiveFocusClockState();
		assert.deepEqual(readLiveFocusClock(init, t0, true), { totalSeconds: 0, isLiveTicking: false });
		assert.deepEqual(advanceLiveFocusClock(init, t0, true), init);

		// First hydration with computedAtMs slightly before nowMs (explicit wasTicking: isTickingNow)
		const snap0 = makeSnap({
			computedAtMs: t0 - 5_000,
			isWarmup: true,
			paused: false,
			focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
		});
		const first = reconcileLiveFocusClock(init, null, snap0, t0, true);
		assert.equal(first.didReset, false);
		assert.equal(first.state.accumulatedMs, 5_000);
		assert.equal(first.state.wasTicking, true);
		assert.deepEqual(readLiveFocusClock(first.state, t0 + 10_000, true), { totalSeconds: 15, isLiveTicking: true });

		// NaN nowMs must preserve monotonic accumulatedMs without NaN corruption
		const nanAdvanced = advanceLiveFocusClock(first.state, Number.NaN, true);
		assert.equal(nanAdvanced.accumulatedMs, 5_000);
		assert.equal(nanAdvanced.lastTickMs, t0);

		// Frozen read does not project dt even if state.wasTicking was true
		assert.deepEqual(readLiveFocusClock(first.state, t0 + 30_000, false), { totalSeconds: 5, isLiveTicking: false });

		// Backend growth (cur 0 -> 0.5) resets unconfirmedClientMs to 0 while keeping accumulated 480s
		const at8m = advanceLiveFocusClock(first.state, t0 + 475_000, true);
		assert.equal(at8m.accumulatedMs, 480_000);
		const snapPair = makeSnap({
			computedAtMs: t0 + 475_000,
			isWarmup: false,
			paused: false,
			focus: { currentFocusBlockMinutes: 0.5, longestFocusBlockMinutes: 0.5, interruptionCount: 0, awayMinutes: 0 },
		});
		const afterPair = reconcileLiveFocusClock(at8m, snap0, snapPair, t0 + 475_000, true);
		assert.equal(afterPair.didReset, false);
		assert.equal(afterPair.state.accumulatedMs, 480_000);
		assert.equal(afterPair.state.unconfirmedClientMs, 0);
		assert.deepEqual(readLiveFocusClock(afterPair.state, t0 + 475_000 + 240_000, true), {
			totalSeconds: 720,
			isLiveTicking: true,
		});

		// Warmup manual reset via resetAtMs triggers didReset = true
		const snapReset = makeSnap({
			computedAtMs: t0 + 500_000,
			resetAtMs: t0 + 500_000,
			isWarmup: true,
			paused: false,
			focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
		});
		const afterReset = reconcileLiveFocusClock(afterPair.state, snapPair, snapReset, t0 + 500_000, true);
		assert.equal(afterReset.didReset, true);
		assert.equal(afterReset.state.accumulatedMs, 0);
		assert.equal(afterReset.state.unconfirmedClientMs, 0);
	});

	it("Isolated warmup (cur: 0 -> 0, isWarmup: true -> true) awayInterrupted (interruptionCount & awayMinutes separately) and studyDay rollover reset 03:00 -> 00:00", async () => {
		const t0 = 1_780_700_000_000;
		const baseWarmup = makeSnap({
			studyDay: "2026-06-15",
			computedAtMs: t0,
			isWarmup: true,
			paused: false,
			activeMinutes: 0,
			focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
		});

		// Pure state machine: build 03:00 (180s) live warmup focus, then isolate each reset condition with cur: 0 -> 0 & isWarmup: true -> true
		const hydrated = reconcileLiveFocusClock(createInitialLiveFocusClockState(), null, baseWarmup, t0, true);
		const at3m = advanceLiveFocusClock(hydrated.state, t0 + 180_000, true);
		assert.equal(at3m.accumulatedMs, 180_000);

		// (1) interruptionCount: 0 -> 1 ONLY (awayMinutes stays 0, cur stays 0, isWarmup stays true, same studyDay, no resetAtMs)
		const snapInterruptionOnly = makeSnap({
			studyDay: "2026-06-15",
			computedAtMs: t0 + 180_000,
			isWarmup: true,
			paused: false,
			activeMinutes: 0,
			focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 1, awayMinutes: 0 },
		});
		const resInterruption = reconcileLiveFocusClock(at3m, baseWarmup, snapInterruptionOnly, t0 + 180_000, true);
		assert.equal(resInterruption.didReset, true, "interruptionCount 0->1 during warmup (cur: 0->0) must set didReset=true");
		assert.equal(resInterruption.state.accumulatedMs, 0);
		assert.equal(resInterruption.state.unconfirmedClientMs, 0);

		// (2) awayMinutes: 0 -> 0.5 ONLY (interruptionCount stays 0, cur stays 0, isWarmup stays true, same studyDay, no resetAtMs)
		const snapAwayMinutesOnly = makeSnap({
			studyDay: "2026-06-15",
			computedAtMs: t0 + 180_000,
			isWarmup: true,
			paused: false,
			activeMinutes: 0,
			focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0.5 },
		});
		const resAwayMinutes = reconcileLiveFocusClock(at3m, baseWarmup, snapAwayMinutesOnly, t0 + 180_000, true);
		assert.equal(resAwayMinutes.didReset, true, "awayMinutes 0->0.5 during warmup (cur: 0->0) must set didReset=true");
		assert.equal(resAwayMinutes.state.accumulatedMs, 0);
		assert.equal(resAwayMinutes.state.unconfirmedClientMs, 0);

		// (3) studyDay rollover ONLY ("2026-06-15" -> "2026-06-16", cur: 0->0, isWarmup: true->true, interruptionCount/awayMinutes/resetAtMs unchanged)
		const snapNextDayWarmup = makeSnap({
			studyDay: "2026-06-16",
			computedAtMs: t0 + 180_000,
			isWarmup: true,
			paused: false,
			activeMinutes: 0,
			focus: { currentFocusBlockMinutes: 0, longestFocusBlockMinutes: 0, interruptionCount: 0, awayMinutes: 0 },
		});
		const resDayChanged = reconcileLiveFocusClock(at3m, baseWarmup, snapNextDayWarmup, t0 + 180_000, true);
		assert.equal(resDayChanged.didReset, true, "studyDay rollover during warmup (cur: 0->0) must set didReset=true");
		assert.equal(resDayChanged.state.accumulatedMs, 0);
		assert.equal(resDayChanged.state.unconfirmedClientMs, 0);

		// E2E verification via registerMomentumTopBar for warmup away & warmup studyDay rollover
		await withStubDocument(async () => {
			// E2E (a): warmup 03:00 -> interruptionCount 0->1 (cur stays 0, isWarmup stays true) => 00:00 / 0 mp
			const hAway = await createFocusClockHarness({
				initialNowMs: t0,
				initialSnapshot: baseWarmup,
			});
			try {
				hAway.setNow(t0 + 180_000);
				hAway.triggerBtn().click();
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hAway.sidebarClock().textContent, "03:00");
				assert.equal(hAway.popClock().textContent, "3 p 00 mp");

				hAway.setServerSnap(snapInterruptionOnly);
				hAway.emitNotification("momentum-updated", snapInterruptionOnly);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hAway.sidebarClock().textContent, "00:00", "warmup away (cur: 0->0) must reset sidebar to 00:00");
				assert.equal(hAway.popClock().textContent, "0 mp", "warmup away (cur: 0->0) must reset popover to 0 mp");
			} finally {
				hAway.dispose();
			}

			// E2E (b): warmup 03:00 -> studyDay "2026-06-15" -> "2026-06-16" (cur: 0->0, isWarmup: true->true) => 00:00 / 0 mp
			const hDay = await createFocusClockHarness({
				initialNowMs: t0,
				initialSnapshot: baseWarmup,
			});
			try {
				hDay.setNow(t0 + 180_000);
				hDay.triggerBtn().click();
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hDay.sidebarClock().textContent, "03:00");
				assert.equal(hDay.popClock().textContent, "3 p 00 mp");

				hDay.setServerSnap(snapNextDayWarmup);
				hDay.emitNotification("momentum-updated", snapNextDayWarmup);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(hDay.sidebarClock().textContent, "00:00", "warmup studyDay rollover must reset sidebar to 00:00");
				assert.equal(hDay.popClock().textContent, "0 mp", "warmup studyDay rollover must reset popover to 0 mp");
			} finally {
				hDay.dispose();
			}
		});
	});
});
