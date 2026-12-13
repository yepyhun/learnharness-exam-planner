import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	MomentumSessionCache,
	createFsFocusReportAdapter,
	createFsSoundReader,
	createMomentumEngine,
	loadTodayMomentumSessions,
	slimMomentumSessionRecord,
	type MomentumEngine,
	type MomentumRoadmapContextRequest,
	type MomentumSoundFileReader,
} from "../src/momentum-engine.ts";
import { extractChatPracticeDigests } from "../src/practice-extractor.ts";
import { computeMomentumSnapshot, type MomentumSessionInput } from "../src/momentum.ts";
import { resolvePracticeSettings, validateMomentumState } from "../src/store.ts";
import {
	EXAM_PLANNER_STATE_VERSION,
	FOCUS_REPORT_FILENAME,
	MAX_DAILY_MOMENTUM_BUDGET_MINUTES,
	MAX_MOMENTUM_SEEN_BATCH_IDS,
	type AdaptiveRoadmapSnapshot,
	type ExamPlannerState,
	type MomentumPersistedState,
	type MomentumSnapshot,
	type MomentumSoundCue,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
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

function makeRoadmap(opts?: { totalWorkTEU?: number; remainingWorkTEU?: number; noExams?: boolean }): AdaptiveRoadmapSnapshot {
	const total = opts?.totalWorkTEU ?? 10;
	const remaining = opts?.remainingWorkTEU ?? 6;
	const exams = opts?.noExams
		? []
		: [
				{
					containerId: "course_1",
					containerName: "Anatomy",
					containerColor: "#2563eb",
					sourceKind: "manual" as const,
					examDate: "2026-06-20",
					daysUntilExam: 20,
					bufferDays: 3,
					dailyTarget: 0,
					mode: "auto" as const,
					status: "on_track" as const,
					totalWorkTEU: total,
					remainingWorkTEU: remaining,
					completedPct: Math.round(((total - remaining) / total) * 100),
					examYieldMultiplier: 1,
					daysSinceLastTeachActivity: 0,
					todayAllocTEU: 1.5,
					todayNewSlots: 2,
					etaDate: "2026-06-15",
					marginDays: 2,
					unmetWorkAtExam: 0,
					extraMinutesPerDayNeeded: 0,
					bottleneckCount: 0,
					bottlenecks: [],
					remainingItems: [],
				},
			];
	return {
		todayIso: "2026-05-10",
		hasActiveExams: exams.length > 0,
		horizonDays: 30,
		calibration: {
			activeDaysLast14: 5,
			completedTopicsCount: 4,
			ewmaActiveDayMinutes: 90,
			effectiveActiveDayMinutes: 90,
			effectiveStudyFreq: 1,
			minutesPerTEU: 45,
			effectiveDailyCapacityTEU: 2,
			calibrationLevel: "calibrated",
			calibrationLabel: "Calibrated",
		},
		totalDailyCapacityTEU: 2,
		reviewOverheadTodayTEU: 0.5,
		newCapacityTodayTEU: 1.5,
		exams,
		dailyNewSlotAllocation: {},
		trigger: null,
		appliedOverlay: null,
		hydratingTelemetry: false,
	};
}

function makeState(momentum?: MomentumPersistedState): ExamPlannerState {
	return {
		version: EXAM_PLANNER_STATE_VERSION,
		revision: 1,
		courses: [],
		topics: [],
		...(momentum ? { momentum } : {}),
	};
}

function localMs(year: number, month: number, day: number, hour: number, minute = 0): number {
	return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

interface TestHarnessOptions {
	initialState?: ExamPlannerState;
	roadmap?: AdaptiveRoadmapSnapshot;
	sessions?: MomentumSessionInput[];
	nowMs?: number;
	debounceMs?: number;
	signal?: AbortSignal;
	readSoundFile?: MomentumSoundFileReader;
	focusReportAdapter?: { exists(): boolean; write(json: string): void };
}

function createHarness(opts?: TestHarnessOptions) {
	let state: ExamPlannerState = opts?.initialState ?? makeState();
	let roadmap: AdaptiveRoadmapSnapshot = opts?.roadmap ?? makeRoadmap();
	let nowMs = opts?.nowMs ?? localMs(2026, 5, 10, 12, 0);
	let aborted = false;
	let commitShouldThrow = false;
	let focusExists = false;
	let focusWriteShouldThrow = false;
	let focusWrites: string[] = [];
	const commits: MomentumPersistedState[] = [];
	const emits: MomentumSnapshot[] = [];
	const contextRequests: MomentumRoadmapContextRequest[] = [];
	const soundCalls: Array<{ cue: MomentumSoundCue; ext: string }> = [];
	let syncDiskCalls = 0;

	let queue: Promise<unknown> = Promise.resolve();
	const enqueue = <T,>(task: () => T | Promise<T>): Promise<T> => {
		const next = queue.then(async () => {
			if (aborted) {
				throw new Error("Aborted");
			}
			return await task();
		});
		queue = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	};

	const soundFiles = new Map<string, Buffer>();

	const defaultFocusReport = {
		exists: () => focusExists,
		write: (json: string) => {
			if (focusWriteShouldThrow) {
				throw new Error("Simulated disk write failure");
			}
			focusWrites.push(json);
			focusExists = true;
		},
	};

	const engine: MomentumEngine = createMomentumEngine({
		getState: () => state,
		syncFromDiskIfChanged: () => {
			syncDiskCalls += 1;
		},
		enqueue,
		commitMomentum: (nextMomentum) => {
			if (commitShouldThrow) {
				throw new Error("Simulated commit failure");
			}
			commits.push(structuredClone(nextMomentum));
			state = { ...state, revision: state.revision + 1, momentum: structuredClone(nextMomentum) };
		},
		getRoadmapContext: (req) => {
			contextRequests.push({ ...req });
			const persisted = req.persistedOverride !== undefined ? req.persistedOverride : state.momentum;
			const momentum = computeMomentumSnapshot({
				nowMs: req.nowMs,
				todayKey: req.todayIso,
				dayStartHour: resolvePracticeSettings(state).dayStartHour,
				activeChatId: req.activeChatId,
				sessions: opts?.sessions ?? [],
				roadmap,
				dailyPracticeCap: resolvePracticeSettings(state).dailyPracticeCap,
				totalDueTodayCount: 0,
				topics: state.topics,
				persisted,
			});
			return { momentum, adaptiveRoadmap: roadmap };
		},
		emitMomentumUpdated: (snap) => {
			emits.push(snap);
		},
		focusReport: opts?.focusReportAdapter ?? defaultFocusReport,
		readSoundFile:
			opts?.readSoundFile ??
			((cue, ext) => {
				soundCalls.push({ cue, ext });
				return soundFiles.get(`${cue}${ext}`) ?? null;
			}),
		isAborted: () => aborted,
		signal: opts?.signal,
		now: () => nowMs,
		debounceMs: opts?.debounceMs ?? 20,
	});

	return {
		engine,
		getState: () => state,
		setState: (next: ExamPlannerState) => {
			state = next;
		},
		setRoadmap: (next: AdaptiveRoadmapSnapshot) => {
			roadmap = next;
		},
		setNowMs: (ms: number) => {
			nowMs = ms;
		},
		setAborted: (val: boolean) => {
			aborted = val;
		},
		setCommitShouldThrow: (val: boolean) => {
			commitShouldThrow = val;
		},
		setFocusExists: (val: boolean) => {
			focusExists = val;
		},
		setFocusWriteShouldThrow: (val: boolean) => {
			focusWriteShouldThrow = val;
		},
		soundFiles,
		soundCalls,
		commits,
		emits,
		focusWrites,
		contextRequests,
		getSyncDiskCalls: () => syncDiskCalls,
	};
}

describe("MomentumEngine seam tests (EARS-ME-01..06)", () => {
	it("EARS-ME-01: getSnapshot is strictly read-only, tracks lastActiveChatId on 1..200, and rejects non-objects / __proto__", () => {
		const h = createHarness({ nowMs: localMs(2026, 5, 10, 12, 0) });

		const s0 = h.engine.getSnapshot(undefined);
		assert.equal(s0.studyDay, "2026-05-10");
		assert.equal(h.engine.lastActiveChatId, null);
		assert.equal(h.commits.length, 0);
		assert.equal(h.focusWrites.length, 0);
		assert.equal(h.emits.length, 0);
		assert.equal(h.getSyncDiskCalls(), 1);

		const sNull = h.engine.getSnapshot(null);
		assert.equal(sNull.studyDay, "2026-05-10");

		// Trimmed length 1..200 updates lastActiveChatId
		const exact200 = "a".repeat(200);
		h.engine.getSnapshot({ activeChatId: `  ${exact200}  ` });
		assert.equal(h.engine.lastActiveChatId, exact200);

		// Trimmed length 201 is ignored (keeps previous lastActiveChatId)
		const tooLong201 = "b".repeat(201);
		h.engine.getSnapshot({ activeChatId: tooLong201 });
		assert.equal(h.engine.lastActiveChatId, exact200);

		// Explicit activeChatId: null preserves lastActiveChatId & nullish coalescing passes it through
		h.engine.getSnapshot({ activeChatId: "  chat_42  " });
		assert.equal(h.engine.lastActiveChatId, "chat_42");
		h.contextRequests.length = 0;
		h.engine.getSnapshot({ activeChatId: null }, localMs(2026, 5, 10, 13, 0));
		assert.equal(h.engine.lastActiveChatId, "chat_42");
		assert.equal(h.contextRequests[0]?.activeChatId, "chat_42");
		assert.equal(h.contextRequests[0]?.nowMs, localMs(2026, 5, 10, 13, 0));

		// Still 0 side effects
		assert.equal(h.commits.length, 0);
		assert.equal(h.focusWrites.length, 0);
		assert.equal(h.emits.length, 0);

		// Non-object and __proto__ inputs throw
		assert.throws(() => h.engine.getSnapshot("chat_1"), /JSON objektum/);
		assert.throws(() => h.engine.getSnapshot(123), /JSON objektum/);
		assert.throws(() => h.engine.getSnapshot([]), /JSON objektum/);
		const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}');
		assert.throws(() => h.engine.getSnapshot(protoPayload));

		// loadTodayMomentumSessions helper filtering & fallback
		const loaded = loadTodayMomentumSessions({
			sessions: [
				{ id: "old", updatedAt: new Date(localMs(2026, 5, 9, 10, 0)).toISOString() },
				{ id: "today_1", updatedAt: new Date(localMs(2026, 5, 10, 11, 0)).toISOString() },
				{ id: "broken", updatedAt: new Date(localMs(2026, 5, 10, 12, 0)).toISOString() },
			],
			getSession: (id) => {
				if (id === "broken") throw new Error("read failure");
				if (id === "today_1") {
					return { id: "today_1", kind: "teach", updatedAt: new Date(localMs(2026, 5, 10, 11, 0)).toISOString(), messages: [] };
				}
				return null;
			},
			todayKey: "2026-05-10",
			dayStartHour: 4,
			preferredActiveChatId: "missing_chat",
		});
		assert.equal(loaded.momentumSessions.length, 1);
		assert.equal(loaded.effectiveActiveChatId, "today_1");
	});

	it("EARS-ME-02: record-telemetry FIFO dedupe ring buffer, commit-before-rememberBatchId, and 129th eviction", async () => {
		const h = createHarness({ nowMs: localMs(2026, 5, 10, 12, 0) });

		// 1. Failed commitMomentum must NOT poison batchId
		h.setCommitShouldThrow(true);
		await assert.rejects(
			() =>
				h.engine.dispatchAction({
					action: "record-telemetry",
					batchId: "batch-fail-retry",
					lessonOpenDelta: 1,
				}),
			/Simulated commit failure/,
		);
		assert.equal(h.commits.length, 0);
		assert.equal(h.emits.length, 0);

		h.setCommitShouldThrow(false);
		await h.engine.dispatchAction({
			action: "record-telemetry",
			batchId: "batch-fail-retry",
			lessonOpenDelta: 1,
		});
		assert.equal(h.commits.length, 1);
		assert.equal(h.getState().momentum?.lessonOpenCount, 1);
		assert.equal(h.emits.length, 1);

		// 2. Replaying committed batchId is a no-op (0 extra commits/emits/focus writes)
		const writesBeforeReplay = h.focusWrites.length;
		await h.engine.dispatchAction({
			action: "record-telemetry",
			batchId: "batch-fail-retry",
			lessonOpenDelta: 5,
		});
		assert.equal(h.commits.length, 1);
		assert.equal(h.emits.length, 1);
		assert.equal(h.focusWrites.length, writesBeforeReplay);
		assert.equal(h.getState().momentum?.lessonOpenCount, 1);

		// 3. Fill ring buffer past MAX_MOMENTUM_SEEN_BATCH_IDS (128) -> 129th unique batch evicts oldest ("batch-fail-retry")
		for (let i = 1; i <= MAX_MOMENTUM_SEEN_BATCH_IDS; i++) {
			await h.engine.dispatchAction({
				action: "record-telemetry",
				batchId: `batch-${i}`,
				lessonOpenDelta: 1,
			});
		}
		const countAfterFill = h.getState().momentum?.lessonOpenCount ?? 0;
		assert.equal(countAfterFill, 1 + MAX_MOMENTUM_SEEN_BATCH_IDS);

		// "batch-1" is still in the 128-entry ring -> replay is still a no-op
		const commitsBeforeDup = h.commits.length;
		await h.engine.dispatchAction({
			action: "record-telemetry",
			batchId: "batch-1",
			lessonOpenDelta: 3,
		});
		assert.equal(h.commits.length, commitsBeforeDup);
		assert.equal(h.getState().momentum?.lessonOpenCount, countAfterFill);

		// Oldest entry ("batch-fail-retry") was evicted FIFO -> replay IS accepted now
		await h.engine.dispatchAction({
			action: "record-telemetry",
			batchId: "batch-fail-retry",
			lessonOpenDelta: 2,
		});
		assert.equal(h.commits.length, commitsBeforeDup + 1);
		assert.equal(h.getState().momentum?.lessonOpenCount, countAfterFill + 2);
	});

	it("EARS-ME-03: stale-day rollover, clock-backwards guard (read-only vs preference actions), and reset-today", async () => {
		// 1. Stale-day rollover (prev.studyDay < todayKey)
		const h = createHarness({
			nowMs: localMs(2026, 5, 11, 10, 0),
			initialState: makeState({
				studyDay: "2026-05-10",
				pauses: [{ startMs: localMs(2026, 5, 10, 10, 0), endMs: localMs(2026, 5, 10, 10, 15) }],
				awayIntervals: [{ startMs: localMs(2026, 5, 10, 11, 0), endMs: localMs(2026, 5, 10, 11, 5) }],
				microGlanceCount: 4,
				appOpenCount: 2,
				lessonOpenCount: 3,
				soundEnabled: false,
				pillHidden: true,
				dailyMinutesBudget: 120,
				dayStartReadinessPct: 30,
			}),
		});

		await h.engine.dispatchAction({ action: "toggle-pause" });
		const rolled = h.getState().momentum!;
		assert.equal(rolled.studyDay, "2026-05-11");
		assert.equal(rolled.soundEnabled, false);
		assert.equal(rolled.pillHidden, true);
		assert.equal(rolled.dailyMinutesBudget, 120);
		assert.equal(rolled.dayStartReadinessPct, 40);
		assert.equal(rolled.awayIntervals, undefined);
		assert.equal(rolled.microGlanceCount, undefined);
		assert.equal(rolled.appOpenCount, undefined);
		assert.equal(rolled.lessonOpenCount, undefined);
		assert.equal(rolled.pauses.length, 1);
		assert.equal(rolled.pauses[0]?.endMs, null);
		assert.ok((rolled.dailyHistory?.length ?? 0) >= 1);
		assert.equal(rolled.dailyHistory?.[0]?.day, "2026-05-10");

		// 2. Clock-backwards guard (prev.studyDay > todayKey): non-preference actions are strictly read-only
		h.setNowMs(localMs(2026, 5, 10, 15, 0));
		const commitsBeforeBackwards = h.commits.length;
		const emitsBeforeBackwards = h.emits.length;
		const writesBeforeBackwards = h.focusWrites.length;

		await h.engine.dispatchAction({ action: "toggle-pause" });
		await h.engine.dispatchAction({ action: "reset-today" });
		await h.engine.dispatchAction({ action: "record-telemetry", lessonOpenDelta: 2 });
		assert.equal(h.commits.length, commitsBeforeBackwards);
		assert.equal(h.emits.length, emitsBeforeBackwards);
		assert.equal(h.focusWrites.length, writesBeforeBackwards);
		assert.equal(h.getState().momentum?.studyDay, "2026-05-11");

		// Preference actions while clock-backwards commit while preserving newer studyDay & data
		await h.engine.dispatchAction({ action: "set-sound", soundEnabled: true });
		await h.engine.dispatchAction({ action: "set-budget", dailyMinutesBudget: 150 });
		await h.engine.dispatchAction({ action: "toggle-hidden", pillHidden: false });
		assert.equal(h.commits.length, commitsBeforeBackwards + 3);
		assert.equal(h.emits.length, emitsBeforeBackwards + 3);
		assert.equal(h.getState().momentum?.studyDay, "2026-05-11");
		assert.equal(h.getState().momentum?.soundEnabled, true);
		assert.equal(h.getState().momentum?.dailyMinutesBudget, 150);
		assert.equal(h.getState().momentum?.pillHidden, undefined);
		assert.equal(h.getState().momentum?.pauses.length, 1);

		// 3. reset-today on current day clears daily counters/pauses/away, sets resetAtMs, re-anchors readiness, keeps prefs & history
		h.setNowMs(localMs(2026, 5, 11, 14, 30));
		h.setRoadmap(makeRoadmap({ totalWorkTEU: 10, remainingWorkTEU: 3 })); // 70% readiness
		await h.engine.dispatchAction({ action: "record-telemetry", lessonOpenDelta: 4, appOpenDelta: 1 });
		assert.equal(h.getState().momentum?.lessonOpenCount, 4);

		await h.engine.dispatchAction({ action: "reset-today" });
		const resetState = h.getState().momentum!;
		assert.equal(resetState.studyDay, "2026-05-11");
		assert.equal(resetState.resetAtMs, localMs(2026, 5, 11, 14, 30));
		assert.deepEqual(resetState.pauses, []);
		assert.equal(resetState.awayIntervals, undefined);
		assert.equal(resetState.microGlanceCount, undefined);
		assert.equal(resetState.appOpenCount, undefined);
		assert.equal(resetState.lessonOpenCount, undefined);
		assert.equal(resetState.dayStartReadinessPct, 70);
		assert.equal(resetState.dailyMinutesBudget, 150);
		assert.equal(resetState.soundEnabled, true);
		assert.equal(resetState.dailyHistory?.[0]?.day, "2026-05-10");
	});

	it("EARS-ME-04: captureDayStartReadinessBeforeMutation cases + focusReport fingerprint skip, external delete & write-error retry", async () => {
		const now = localMs(2026, 5, 10, 12, 0);
		const h = createHarness({ nowMs: now, roadmap: makeRoadmap({ totalWorkTEU: 10, remainingWorkTEU: 6 }) });

		// 1. Missing baseline -> seeds dayStartReadinessPct = 40
		const seeded = h.engine.captureDayStartReadinessBeforeMutation("2026-05-10", now);
		assert.ok(seeded);
		assert.equal(seeded.studyDay, "2026-05-10");
		assert.equal(seeded.dayStartReadinessPct, 40);

		// 2. Already anchored -> returns undefined
		h.setState(makeState(seeded));
		assert.equal(h.engine.captureDayStartReadinessBeforeMutation("2026-05-10", now), undefined);

		// 3. Future studyDay (momentum.studyDay > studyDayKey) -> returns undefined
		assert.equal(h.engine.captureDayStartReadinessBeforeMutation("2026-05-09", now), undefined);

		// 4. Stale day (momentum.studyDay < studyDayKey) -> rolls over & anchors preReadiness
		h.setState(
			makeState({
				studyDay: "2026-05-09",
				pauses: [],
				lessonOpenCount: 3,
				soundEnabled: false,
			}),
		);
		const rolledSeed = h.engine.captureDayStartReadinessBeforeMutation("2026-05-10", now);
		assert.ok(rolledSeed);
		assert.equal(rolledSeed.studyDay, "2026-05-10");
		assert.equal(rolledSeed.dayStartReadinessPct, 40);
		assert.equal(rolledSeed.soundEnabled, false);
		assert.equal(rolledSeed.dailyHistory?.[0]?.day, "2026-05-09");

		// 5. No active exams -> readiness is null -> returns undefined
		h.setState(makeState());
		h.setRoadmap(makeRoadmap({ noExams: true }));
		assert.equal(h.engine.captureDayStartReadinessBeforeMutation("2026-05-10", now), undefined);

		// 6. syncFocusReport via public dispatchAction seam: fingerprint skip, external delete recovery, write-error retry
		h.setRoadmap(makeRoadmap({ totalWorkTEU: 10, remainingWorkTEU: 6 }));
		h.setState(makeState({ studyDay: "2026-05-10", pauses: [], dayStartReadinessPct: 40 }));

		// First write fails silently -> dispatchAction still succeeds and does NOT cache fingerprint
		h.setFocusWriteShouldThrow(true);
		await h.engine.dispatchAction({ action: "set-sound", soundEnabled: true });
		assert.equal(h.focusWrites.length, 0);

		// Recover disk write -> same state/fingerprint retries and writes
		h.setFocusWriteShouldThrow(false);
		await h.engine.dispatchAction({ action: "set-sound", soundEnabled: true });
		assert.equal(h.focusWrites.length, 1);

		// Identical fingerprint with focusReport.exists() === true -> skips write
		await h.engine.dispatchAction({ action: "set-sound", soundEnabled: true });
		assert.equal(h.focusWrites.length, 1);

		// Simulate external deletion of focus-report.json -> exists() === false forces rewrite even on identical fingerprint
		h.setFocusExists(false);
		await h.engine.dispatchAction({ action: "set-sound", soundEnabled: true });
		assert.equal(h.focusWrites.length, 2);
	});

	it("EARS-ME-05: scheduleEmit debounce coalescing, rollover/baseline enqueue, and dispose()/isAborted() cancellation", async () => {
		// 1. Debounce coalescing + activeChatId tracking
		const h = createHarness({
			nowMs: localMs(2026, 5, 10, 12, 0),
			debounceMs: 25,
			initialState: makeState({ studyDay: "2026-05-10", pauses: [], dayStartReadinessPct: 40 }),
		});

		h.engine.scheduleEmit("chat-1");
		h.engine.scheduleEmit("chat-2");
		h.engine.scheduleEmit("  chat-3  ");
		// Untrimmed > 200 chars is ignored
		h.engine.scheduleEmit(` ${"x".repeat(200)} `);
		assert.equal(h.engine.lastActiveChatId, "chat-3");

		await new Promise((r) => setTimeout(r, 70));
		assert.equal(h.emits.length, 1);
		assert.equal(h.commits.length, 0);
		assert.equal(h.focusWrites.length, 1);
		assert.equal(h.contextRequests[h.contextRequests.length - 1]?.activeChatId, "chat-3");

		// 2. Rollover via scheduleEmit enqueues commit + focus write + emit
		h.setState(
			makeState({
				studyDay: "2026-05-09",
				pauses: [],
				lessonOpenCount: 2,
				dailyMinutesBudget: 110,
			}),
		);
		h.engine.scheduleEmit("chat-rollover");
		await new Promise((r) => setTimeout(r, 70));
		assert.equal(h.commits.length, 1);
		assert.equal(h.getState().momentum?.studyDay, "2026-05-10");
		assert.equal(h.getState().momentum?.dayStartReadinessPct, 40);
		assert.equal(h.getState().momentum?.dailyHistory?.[0]?.day, "2026-05-09");
		assert.equal(h.emits.length, 2);

		// 3. Baseline seed via scheduleEmit when same-day momentum lacks dayStartReadinessPct
		h.setState(makeState({ studyDay: "2026-05-10", pauses: [] }));
		h.engine.scheduleEmit("chat-seed");
		await new Promise((r) => setTimeout(r, 70));
		assert.equal(h.commits.length, 2);
		assert.equal(h.getState().momentum?.dayStartReadinessPct, 40);
		assert.equal(h.emits.length, 3);

		// 4. dispose() cancels pending debounced emit (0 emits/commits/writes)
		const hDispose = createHarness({
			nowMs: localMs(2026, 5, 10, 12, 0),
			debounceMs: 30,
			initialState: makeState({ studyDay: "2026-05-09", pauses: [] }),
		});
		hDispose.engine.scheduleEmit("chat-cancel");
		hDispose.engine.dispose();
		// Subsequent scheduleEmit after dispose is also ignored
		hDispose.engine.scheduleEmit("chat-after-dispose");
		await new Promise((r) => setTimeout(r, 80));
		assert.equal(hDispose.emits.length, 0);
		assert.equal(hDispose.commits.length, 0);
		assert.equal(hDispose.focusWrites.length, 0);

		// 5. isAborted() / AbortSignal cancellation (0 emits/commits/writes)
		const ac = new AbortController();
		const hAbort = createHarness({
			nowMs: localMs(2026, 5, 10, 12, 0),
			debounceMs: 30,
			signal: ac.signal,
			initialState: makeState({ studyDay: "2026-05-09", pauses: [] }),
		});
		hAbort.engine.scheduleEmit("chat-abort");
		hAbort.setAborted(true);
		ac.abort();
		await new Promise((r) => setTimeout(r, 80));
		assert.equal(hAbort.emits.length, 0);
		assert.equal(hAbort.commits.length, 0);
		assert.equal(hAbort.focusWrites.length, 0);
	});

	it("EARS-ME-06: readSound validation, .mp3 -> .wav -> .ogg priority, size limits, and real temp-dir FS adapters", async () => {
		// 1. In-memory seam tests for readSound
		const h = createHarness();

		// Unknown cue / path traversal / non-object / __proto__ rejected without calling reader
		assert.equal(h.engine.readSound({ cue: "unknown_cue" }), null);
		assert.equal(h.engine.readSound({ cue: "../secret" }), null);
		assert.equal(h.engine.readSound({ cue: "normal/../x" }), null);
		assert.equal(h.engine.readSound("normal"), null);
		assert.equal(h.engine.readSound(JSON.parse('{"cue":"normal","__proto__":{"polluted":true}}')), null);
		assert.equal(h.soundCalls.length, 0);

		// .mp3 -> .wav -> .ogg priority
		const mp3Bytes = Buffer.from("MP3DATA");
		const wavBytes = Buffer.from("WAVDATA");
		const oggBytes = Buffer.from("OGGDATA");
		h.soundFiles.set("normal.mp3", mp3Bytes);
		h.soundFiles.set("normal.wav", wavBytes);
		h.soundFiles.set("normal.ogg", oggBytes);

		assert.deepEqual(h.engine.readSound({ cue: "normal" }), {
			mime: "audio/mpeg",
			base64: mp3Bytes.toString("base64"),
		});

		// 0-byte .mp3 and > 512 KiB .wav fall through to valid .ogg
		h.soundFiles.set("normal.mp3", Buffer.alloc(0));
		h.soundFiles.set("normal.wav", Buffer.alloc(512 * 1024 + 1, 1));
		assert.deepEqual(h.engine.readSound({ cue: "normal" }), {
			mime: "audio/ogg",
			base64: oggBytes.toString("base64"),
		});

		// Exact 512 KiB boundary is accepted
		const exactLimit = Buffer.alloc(512 * 1024, 7);
		h.soundFiles.set("godlike.wav", exactLimit);
		const limitRes = h.engine.readSound({ cue: "godlike" });
		assert.ok(limitRes);
		assert.equal(limitRes.mime, "audio/wav");
		assert.equal(Buffer.from(limitRes.base64, "base64").byteLength, 512 * 1024);

		// 2. Real temp-dir test for createFsSoundReader & createFsFocusReportAdapter
		const tempDir = makeTempDir("momentum-engine-fs-");
		const fsFocus = createFsFocusReportAdapter(tempDir);
		const fsSound = createFsSoundReader(tempDir);
		const fsHarness = createHarness({
			nowMs: localMs(2026, 5, 10, 12, 0),
			initialState: makeState({ studyDay: "2026-05-10", pauses: [], dayStartReadinessPct: 40 }),
			focusReportAdapter: fsFocus,
			readSoundFile: fsSound,
		});

		// Missing sounds/ dir returns null
		assert.equal(fsHarness.engine.readSound({ cue: "ultra" }), null);

		const soundsDir = path.join(tempDir, "sounds");
		fs.mkdirSync(soundsDir, { recursive: true });
		// 0-byte mp3 + >512KiB wav + valid ogg -> selects ogg
		fs.writeFileSync(path.join(soundsDir, "ultra.mp3"), Buffer.alloc(0));
		fs.writeFileSync(path.join(soundsDir, "ultra.wav"), Buffer.alloc(512 * 1024 + 1, 2));
		fs.writeFileSync(path.join(soundsDir, "ultra.ogg"), oggBytes);
		assert.deepEqual(fsHarness.engine.readSound({ cue: "ultra" }), {
			mime: "audio/ogg",
			base64: oggBytes.toString("base64"),
		});

		// Adding valid mp3 overrides wav/ogg
		fs.writeFileSync(path.join(soundsDir, "ultra.mp3"), mp3Bytes);
		assert.deepEqual(fsHarness.engine.readSound({ cue: "ultra" }), {
			mime: "audio/mpeg",
			base64: mp3Bytes.toString("base64"),
		});

		// Focus report FS adapter: write, verify file on disk, delete externally, recover on next action
		const reportPath = path.join(tempDir, FOCUS_REPORT_FILENAME);
		assert.equal(fsFocus.exists(), false);
		await fsHarness.engine.dispatchAction({ action: "set-sound", soundEnabled: true });
		assert.equal(fsFocus.exists(), true);
		assert.equal(fs.existsSync(reportPath), true);
		const parsedReport = JSON.parse(fs.readFileSync(reportPath, "utf8"));
		assert.equal(parsedReport.studyDay, "2026-05-10");

		// Delete report externally -> identical action recovers it on disk
		fs.unlinkSync(reportPath);
		assert.equal(fsFocus.exists(), false);
		await fsHarness.engine.dispatchAction({ action: "set-sound", soundEnabled: true });
		assert.equal(fsFocus.exists(), true);
		assert.equal(fs.existsSync(reportPath), true);
	});
});

describe("EARS-02 (A2a): slimMomentumSessionRecord equivalence & MomentumSessionCache invalidation", () => {
	it("slimMomentumSessionRecord preserves aborted probe_done stopReason, practiceDigests, sideChats, and yields deepEqual MomentumSnapshot while stripping bulky payloads", () => {
		const todayKey = "2026-05-10";
		const t0 = localMs(2026, 5, 10, 10, 0);
		const hugeBlob = "BASE64_IMAGE_PAYLOAD_".repeat(500);

		const rawTeachRecord = {
			id: "chat_teach_slim",
			kind: "teach" as const,
			updatedAt: new Date(t0 + 20 * 60_000).toISOString(),
			messages: [
				// Aborted probe_done MUST NOT unlock post-probe window
				{
					role: "assistant",
					timestamp: t0,
					stopReason: "aborted",
					content: [
						{ type: "thinking", thinking: hugeBlob },
						{ type: "toolCall", id: "tc_probe_aborted", name: "probe_done", arguments: { summary: hugeBlob } },
					],
				},
				{
					role: "toolResult",
					timestamp: t0 + 10_000,
					toolCallId: "tc_probe_aborted",
					toolName: "probe_done",
					isError: false,
					content: [{ type: "text", text: hugeBlob }],
					details: { ok: true, rawDump: hugeBlob },
				},
				// Pre-probe user turn (still excluded because previous probe_done was aborted!)
				{
					role: "user",
					timestamp: t0 + 60_000,
					content: [{ type: "image", data: hugeBlob }],
				},
				// Clean probe_done unlocks post-probe window
				{
					role: "assistant",
					timestamp: t0 + 2 * 60_000,
					stopReason: "stop",
					content: [{ type: "toolCall", id: "tc_probe_ok", name: "probe_done", arguments: { note: hugeBlob } }],
				},
				{
					role: "toolResult",
					timestamp: t0 + 2 * 60_000 + 5_000,
					toolCallId: "tc_probe_ok",
					toolName: "probe_done",
					isError: false,
					details: { ok: true, huge: hugeBlob },
				},
				// Post-probe whitespace-only user message -> slimmed to "" (non-substantive)
				{ role: "user", timestamp: t0 + 3 * 60_000, content: "   \n\t  " },
				// Post-probe substantive user message with bulky image array -> slimmed to "x"
				{
					role: "user",
					timestamp: t0 + 4 * 60_000,
					content: [{ type: "text", text: hugeBlob }, { type: "image", data: hugeBlob }],
				},
				// Post-probe predict quiz -> substantive turn (+0.04 TEU, 0 checks)
				{
					role: "assistant",
					timestamp: t0 + 5 * 60_000,
					stopReason: "stop",
					content: [
						{ type: "text", text: hugeBlob },
						{ type: "toolCall", id: "tc_pred", name: "quiz", arguments: { type: "predict", question: hugeBlob } },
					],
				},
				{
					role: "toolResult",
					timestamp: t0 + 6 * 60_000,
					toolCallId: "tc_pred",
					toolName: "quiz",
					isError: false,
					details: { kind: "quiz", questionType: "predict", correct: false, explanation: hugeBlob },
				},
				// Post-probe ask_user_question (answered -> +0.04 TEU; dismissed -> 0 TEU)
				{
					role: "assistant",
					timestamp: t0 + 6.2 * 60_000,
					stopReason: "stop",
					content: [
						{ type: "toolCall", id: "tc_ask_ok", name: "ask_user_question", arguments: { question: hugeBlob } },
					],
				},
				{
					role: "toolResult",
					timestamp: t0 + 6.4 * 60_000,
					toolCallId: "tc_ask_ok",
					toolName: "ask_user_question",
					isError: false,
					details: { kind: "ask", dismissed: false, answer: hugeBlob },
				},
				{
					role: "assistant",
					timestamp: t0 + 6.6 * 60_000,
					stopReason: "stop",
					content: [
						{ type: "toolCall", id: "tc_ask_dis", name: "ask_user_question", arguments: { question: hugeBlob } },
					],
				},
				{
					role: "toolResult",
					timestamp: t0 + 6.8 * 60_000,
					toolCallId: "tc_ask_dis",
					toolName: "ask_user_question",
					isError: false,
					details: { kind: "ask", dismissed: true, answer: hugeBlob },
				},
				// Graded check quiz -> counted (+0.12 TEU)
				{
					role: "assistant",
					timestamp: t0 + 7 * 60_000,
					stopReason: "stop",
					content: [{ type: "toolCall", id: "tc_chk", name: "quiz", arguments: { type: "check", prompt: hugeBlob } }],
				},
				{
					role: "toolResult",
					timestamp: t0 + 8 * 60_000,
					toolCallId: "tc_chk",
					toolName: "quiz",
					isError: false,
					details: { ok: true, kind: "quiz", questionType: "check", dismissed: false, correct: true, extra: hugeBlob },
				},
				// Post-probe explain -> counted as substantive turn
				{
					role: "assistant",
					timestamp: t0 + 9 * 60_000,
					stopReason: "stop",
					content: [{ type: "toolCall", id: "tc_exp", name: "explain", arguments: { type: "check", body: hugeBlob } }],
				},
				{
					role: "toolResult",
					timestamp: t0 + 10 * 60_000,
					toolCallId: "tc_exp",
					toolName: "explain",
					isError: false,
					details: { kind: "explain", dismissed: false, answer: hugeBlob },
				},
				// Custom non-substantive marker
				{ role: "custom", customType: "plan-block", timestamp: t0 + 11 * 60_000, content: hugeBlob },
			],
			sideChats: [
				{
					id: "sc-1",
					messages: [
						{ at: t0 + 11 * 60_000, text: hugeBlob },
						{ at: t0 + 18 * 60_000, text: hugeBlob },
						{ at: t0 + 25 * 60_000, text: hugeBlob },
					],
				},
			],
		};

		const rawPracticeRecord = {
			id: "chat_practice_slim",
			kind: "practice" as const,
			updatedAt: new Date(t0 + 22 * 60_000).toISOString(),
			messages: [
				{ role: "user", timestamp: t0 + 1 * 60_000, content: hugeBlob },
				{
					role: "assistant",
					timestamp: t0 + 2 * 60_000,
					stopReason: "stop",
					content: [
						{ type: "toolCall", id: "tc_conclude_1", name: "conclude", arguments: { outcome: "solved", feedback: hugeBlob } },
					],
				},
				{
					role: "toolResult",
					timestamp: t0 + 3 * 60_000,
					toolCallId: "tc_conclude_1",
					toolName: "conclude",
					isError: false,
					details: { ok: true, huge: hugeBlob },
				},
				// Post-conclude unconcluded thinking turn
				{ role: "custom", customType: "practice-thinking", timestamp: t0 + 5 * 60_000, content: hugeBlob },
				{ role: "assistant", timestamp: t0 + 6 * 60_000, stopReason: "stop", content: [{ type: "text", text: hugeBlob }] },
				{ role: "user", timestamp: t0 + 7 * 60_000, content: hugeBlob },
			],
		};

		const slimTeach = slimMomentumSessionRecord(rawTeachRecord, 4);
		const slimPractice = slimMomentumSessionRecord(rawPracticeRecord, 4);

		// Verify bulky payloads are completely stripped from slimmed records
		assert.equal(JSON.stringify(slimTeach).includes("BASE64_IMAGE_PAYLOAD_"), false);
		assert.equal(JSON.stringify(slimPractice).includes("BASE64_IMAGE_PAYLOAD_"), false);
		assert.equal((slimTeach.messages[0] as { stopReason?: string }).stopReason, "aborted");
		assert.equal((slimTeach.messages[5] as { content?: string }).content, "");
		assert.equal((slimTeach.messages[6] as { content?: string }).content, "x");
		assert.equal(slimPractice.practiceDigests?.length, 1);

		const rawTeachInput: MomentumSessionInput = {
			chatId: rawTeachRecord.id,
			kind: rawTeachRecord.kind,
			updatedAt: rawTeachRecord.updatedAt,
			messages: rawTeachRecord.messages,
			sideChats: rawTeachRecord.sideChats,
		};
		const rawPracticeInput: MomentumSessionInput = {
			chatId: rawPracticeRecord.id,
			kind: rawPracticeRecord.kind,
			updatedAt: rawPracticeRecord.updatedAt,
			messages: rawPracticeRecord.messages,
			practiceDigests: extractChatPracticeDigests(rawPracticeRecord.id, rawPracticeRecord.messages, 4),
		};

		const roadmap = makeRoadmap();
		const nowMs = t0 + 26 * 60_000;
		const snapRaw = computeMomentumSnapshot({
			nowMs,
			todayKey,
			dayStartHour: 4,
			activeChatId: rawTeachRecord.id,
			sessions: [rawTeachInput, rawPracticeInput],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		const snapSlim = computeMomentumSnapshot({
			nowMs,
			todayKey,
			dayStartHour: 4,
			activeChatId: rawTeachRecord.id,
			sessions: [slimTeach, slimPractice],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});

		assert.deepEqual(snapSlim, snapRaw, "slimmed sessions must produce byte-identical MomentumSnapshot");
		// Double-check aborted probe_done was truly NOT counted as post-probe:
		// 1 user + 1 predict quiz + 1 answered ask_user_question (dismissed excluded) + 1 explain = 4 substantive turns (0.16 TEU),
		// plus 1 check quiz (0.12 TEU) + 1 practice conclude (0.28 TEU) + 2 unconcluded practice turns (0.08 TEU) = 0.64 TEU, totalChecks = 2
		assert.equal(snapSlim.totalChecks, 2);
		assert.equal(snapSlim.todayProgressTEU, 0.64);
		assert.equal(snapSlim.helperFriction.active, true);
	});

	it("slimMomentumSessionRecord preserves rung, missClass, and retest in slimArgs for conclude tool calls and keeps fallback snapshots identical", () => {
		const todayKey = "2026-05-10";
		const t0 = localMs(2026, 5, 10, 10, 0);
		const hugeBlob = "BULKY_VERDICT_BLOB_".repeat(400);

		const rawPracticeRecord = {
			id: "chat_practice_rung_slim",
			kind: "practice" as const,
			updatedAt: new Date(t0 + 10 * 60_000).toISOString(),
			messages: [
				{
					role: "assistant",
					timestamp: t0 + 1 * 60_000,
					stopReason: "stop",
					content: [
						{
							type: "toolCall",
							id: "tc_conc_r3",
							name: "conclude",
							arguments: {
								outcome: "solvedWithHints",
								rung: "R3",
								missClass: "structural",
								retest: true,
								verdict: hugeBlob,
							},
						},
					],
				},
				{
					role: "toolResult",
					timestamp: t0 + 2 * 60_000,
					toolCallId: "tc_conc_r3",
					toolName: "conclude",
					isError: false,
					details: { ok: true, huge: hugeBlob },
				},
				{
					role: "assistant",
					timestamp: t0 + 4 * 60_000,
					stopReason: "stop",
					content: [
						{
							type: "toolCall",
							id: "tc_conc_retest",
							name: "conclude",
							arguments: {
								outcome: "solved",
								rung: null,
								missClass: null,
								retest: true,
								verdict: hugeBlob,
							},
						},
					],
				},
				{
					role: "toolResult",
					timestamp: t0 + 5 * 60_000,
					toolCallId: "tc_conc_retest",
					toolName: "conclude",
					isError: false,
					details: { ok: true, huge: hugeBlob },
				},
			],
		};

		const slim = slimMomentumSessionRecord(rawPracticeRecord, 4);
		assert.equal(JSON.stringify(slim.messages).includes("BULKY_VERDICT_BLOB_"), false);
		assert.equal(JSON.stringify(slim).includes(hugeBlob), false);

		const msg0Block = ((slim.messages[0] as { content?: Array<{ arguments?: Record<string, unknown> }> }).content ?? [])[0];
		const msg2Block = ((slim.messages[2] as { content?: Array<{ arguments?: Record<string, unknown> }> }).content ?? [])[0];
		assert.deepEqual(msg0Block?.arguments, {
			outcome: "solvedWithHints",
			rung: "R3",
			missClass: "structural",
			retest: true,
		});
		assert.deepEqual(msg2Block?.arguments, {
			outcome: "solved",
			rung: null,
			missClass: null,
			retest: true,
		});

		// Force fallback message extraction by omitting practiceDigests on both raw and slimmed sessions
		const roadmap = makeRoadmap();
		const nowMs = t0 + 8 * 60_000;
		const snapRawFallback = computeMomentumSnapshot({
			nowMs,
			todayKey,
			dayStartHour: 4,
			sessions: [
				{
					chatId: rawPracticeRecord.id,
					kind: rawPracticeRecord.kind,
					updatedAt: rawPracticeRecord.updatedAt,
					messages: rawPracticeRecord.messages,
				},
			],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		const snapSlimFallback = computeMomentumSnapshot({
			nowMs,
			todayKey,
			dayStartHour: 4,
			sessions: [
				{
					chatId: slim.chatId,
					kind: slim.kind,
					updatedAt: slim.updatedAt,
					messages: slim.messages,
				},
			],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});

		assert.deepEqual(snapSlimFallback, snapRawFallback);
		assert.equal(snapSlimFallback.totalChecks, 2);
		assert.equal(snapSlimFallback.passedChecks, 0.65);
		assert.equal(snapSlimFallback.todayProgressTEU, 0.28);
		assert.equal(snapSlimFallback.cleanStreak, 0);
	});

	it("MomentumSessionCache hits on identical meta+fileSig, invalidates on disk stat change without updatedAt bump, dayStartHour change, prune, and preferredActiveChatId absent from sessions", () => {
		const learningDir = makeTempDir("momentum-cache-");
		const chatsDir = path.join(learningDir, "chats");
		fs.mkdirSync(chatsDir, { recursive: true });

		const todayKey = "2026-05-10";
		const t0 = localMs(2026, 5, 10, 10, 0);
		const updatedIso = new Date(t0 + 10 * 60_000).toISOString();
		const chatFile = path.join(chatsDir, "chat_disk.json");
		fs.writeFileSync(chatFile, JSON.stringify({ id: "chat_disk", v: 1 }), "utf8");

		let sideChatsVersion = 1;
		let getSessionCalls = 0;
		const getSession = (id: string) => {
			getSessionCalls += 1;
			if (id === "chat_disk" || id === "chat_unlisted" || id === "../evil") {
				return {
					id,
					kind: "teach",
					updatedAt: updatedIso,
					messages: [
						{ role: "custom", customType: "probe-skipped", timestamp: t0 },
						{ role: "user", timestamp: t0 + 60_000, content: "hello" },
					],
					sideChats:
						sideChatsVersion === 1
							? []
							: [{ messages: [{ at: t0 + 2 * 60_000 }, { at: t0 + 16 * 60_000 }] }],
				};
			}
			return null;
		};

		const cache = new MomentumSessionCache(learningDir);
		const baseSessions = [{ id: "chat_disk", updatedAt: updatedIso, messageCount: 2 }];

		// 1. Cold load -> miss
		const r1 = loadTodayMomentumSessions({
			sessions: baseSessions,
			getSession,
			todayKey,
			dayStartHour: 4,
			preferredActiveChatId: "chat_disk",
			cache,
		});
		assert.equal(getSessionCalls, 1);
		assert.equal(r1.momentumSessions[0]?.sideChats?.length, 0);

		// 2. Identical meta + unchanged disk file -> cache HIT (0 extra getSession calls)
		const r2 = loadTodayMomentumSessions({
			sessions: baseSessions,
			getSession,
			todayKey,
			dayStartHour: 4,
			preferredActiveChatId: "chat_disk",
			cache,
		});
		assert.equal(getSessionCalls, 1);
		assert.equal(r2.momentumSessions[0]?.sideChats?.length, 0);

		// 3. Disk file mutated (different size & mtime) WITHOUT bumping updatedAt or messageCount -> cache MISS!
		sideChatsVersion = 2;
		fs.writeFileSync(chatFile, JSON.stringify({ id: "chat_disk", v: 2, padding: "extra-side-chat-bytes" }), "utf8");
		const futureTime = new Date(Date.now() + 5000);
		fs.utimesSync(chatFile, futureTime, futureTime);

		const r3 = loadTodayMomentumSessions({
			sessions: baseSessions,
			getSession,
			todayKey,
			dayStartHour: 4,
			preferredActiveChatId: "chat_disk",
			cache,
		});
		assert.equal(getSessionCalls, 2, "disk stat change must invalidate cache even when updatedAt/messageCount unchanged");
		assert.equal(r3.momentumSessions[0]?.sideChats?.length, 1);

		// 4. dayStartHour change clears cache and reloads
		loadTodayMomentumSessions({
			sessions: baseSessions,
			getSession,
			todayKey,
			dayStartHour: 5,
			preferredActiveChatId: "chat_disk",
			cache,
		});
		assert.equal(getSessionCalls, 3, "dayStartHour change must clear cache");

		// 5. invalidateChat forces reload
		cache.invalidateChat("chat_disk");
		loadTodayMomentumSessions({
			sessions: baseSessions,
			getSession,
			todayKey,
			dayStartHour: 5,
			preferredActiveChatId: "chat_disk",
			cache,
		});
		assert.equal(getSessionCalls, 4, "invalidateChat must force reload");

		// 6. preferredActiveChatId absent from req.sessions bypasses cache every time & deletes stale entry
		const prevCalls = getSessionCalls;
		loadTodayMomentumSessions({
			sessions: baseSessions,
			getSession,
			todayKey,
			dayStartHour: 5,
			preferredActiveChatId: "chat_unlisted",
			cache,
		});
		loadTodayMomentumSessions({
			sessions: baseSessions,
			getSession,
			todayKey,
			dayStartHour: 5,
			preferredActiveChatId: "chat_unlisted",
			cache,
		});
		assert.equal(getSessionCalls, prevCalls + 2, "unlisted preferredActiveChatId must bypass cache on every call");

		// 7. Prune evicts sessions removed from req.sessions
		loadTodayMomentumSessions({
			sessions: [],
			getSession,
			todayKey,
			dayStartHour: 5,
			preferredActiveChatId: null,
			cache,
		});
		const afterPruneCalls = getSessionCalls;
		loadTodayMomentumSessions({
			sessions: baseSessions,
			getSession,
			todayKey,
			dayStartHour: 5,
			preferredActiveChatId: "chat_disk",
			cache,
		});
		assert.equal(getSessionCalls, afterPruneCalls + 1, "pruned chat must miss cache when re-added");

		// 8. Unsafe chatId (path traversal) safely skips fs.statSync without throwing
		const unsafeCallsBefore = getSessionCalls;
		loadTodayMomentumSessions({
			sessions: [{ id: "../evil", updatedAt: updatedIso, messageCount: 2 }],
			getSession,
			todayKey,
			dayStartHour: 5,
			preferredActiveChatId: null,
			cache,
		});
		assert.equal(getSessionCalls, unsafeCallsBefore + 1);
	});

	it("EARS-ME-09: MAX_DAILY_MOMENTUM_BUDGET_MINUTES is 480 (8h); 480 accepted by store & engine, 481 rejected", async () => {
		assert.equal(MAX_DAILY_MOMENTUM_BUDGET_MINUTES, 480);

		const validated = validateMomentumState({
			studyDay: "2026-05-10",
			pauses: [],
			dailyMinutesBudget: 480,
		});
		assert.equal(validated.dailyMinutesBudget, 480);

		assert.throws(
			() =>
				validateMomentumState({
					studyDay: "2026-05-10",
					pauses: [],
					dailyMinutesBudget: 481,
				}),
			/30 és 480 perc/,
		);

		const h = createHarness({ nowMs: localMs(2026, 5, 10, 12, 0) });
		await h.engine.dispatchAction({ action: "set-budget", dailyMinutesBudget: 480 });
		assert.equal(h.getState().momentum?.dailyMinutesBudget, 480);

		await assert.rejects(
			() => h.engine.dispatchAction({ action: "set-budget", dailyMinutesBudget: 481 }),
			/30 és 480 perc/,
		);
	});
});
