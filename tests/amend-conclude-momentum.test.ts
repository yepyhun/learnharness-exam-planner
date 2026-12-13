import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	computeHelperFriction,
	computeMomentumActiveMs,
	computeMomentumSnapshot,
	MOMENTUM_PRACTICE_HINTS_TEU,
	MOMENTUM_PRACTICE_OTHER_TEU,
	MOMENTUM_PRACTICE_SOLVED_TEU,
} from "../src/momentum.ts";
import { slimMomentumSessionRecord } from "../src/momentum-engine.ts";
import type { AdaptiveRoadmapSnapshot } from "../src/types.ts";

function localMs(year: number, month: number, day: number, hour: number, minute = 0): number {
	return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function makeRoadmap(todayIso = "2026-06-15"): AdaptiveRoadmapSnapshot {
	return {
		todayIso,
		hasActiveExams: true,
		horizonDays: 180,
		calibration: {
			activeDaysLast14: 5,
			completedTopicsCount: 6,
			ewmaActiveDayMinutes: 90,
			effectiveActiveDayMinutes: 90,
			effectiveStudyFreq: 0.75,
			minutesPerTEU: 45,
			effectiveDailyCapacityTEU: 1.5,
			calibrationLevel: "calibrated",
			calibrationLabel: "Calibrated pace",
		},
		totalDailyCapacityTEU: 1.5,
		reviewOverheadTodayTEU: 0.9,
		newCapacityTodayTEU: 0.6,
		exams: [
			{
				containerId: "course-econ",
				containerName: "Macroeconomics",
				containerColor: "#3b82f6",
				sourceKind: "manual",
				examDate: "2026-07-05",
				daysUntilExam: 20,
				bufferDays: 2,
				dailyTarget: 0,
				mode: "auto",
				status: "on_track",
				totalWorkTEU: 10,
				remainingWorkTEU: 8,
				completedPct: 20,
				examYieldMultiplier: 1,
				daysSinceLastTeachActivity: 0,
				todayAllocTEU: 1,
				todayNewSlots: 1,
				etaDate: "2026-07-01",
				marginDays: 2,
				unmetWorkAtExam: 0,
				extraMinutesPerDayNeeded: 0,
				bottleneckCount: 0,
				bottlenecks: [],
				remainingItems: [],
			},
		],
		dailyNewSlotAllocation: {},
		trigger: null,
		appliedOverlay: null,
		hydratingTelemetry: false,
	};
}

describe("v4.8.1 amend_conclude momentum integration, slimming roundtrip & non-double-counting", () => {
	it("slimMomentumSessionRecord preserves amend_conclude args and targetConcludeCallId while stripping bulky fields, and matches fallback snapshot", () => {
		const todayKey = "2026-06-15";
		const t0 = localMs(2026, 6, 15, 10, 0);
		const hugeBlob = "BULKY_AMEND_TEXT_".repeat(300);

		const rawPracticeRecord = {
			id: "chat-amend-slim",
			kind: "practice" as const,
			updatedAt: new Date(t0 + 8 * 60_000).toISOString(),
			messages: [
				{
					role: "user",
					timestamp: t0,
					content: "Start algebra practice",
				},
				{
					role: "assistant",
					timestamp: t0 + 1 * 60_000,
					stopReason: "stop",
					content: [
						{
							type: "toolCall",
							id: "tc_conc_1",
							name: "conclude",
							arguments: {
								outcome: "surrendered",
								rung: "R4",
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
					toolCallId: "tc_conc_1",
					toolName: "conclude",
					isError: false,
					details: { ok: true, huge: hugeBlob },
				},
				{
					role: "user",
					timestamp: t0 + 3 * 60_000,
					content: "Wait, my derivation before conclude already proved the bound.",
				},
				{
					role: "assistant",
					timestamp: t0 + 4 * 60_000,
					stopReason: "stop",
					content: [
						{
							type: "toolCall",
							id: "tc_amend_1",
							name: "amend_conclude",
							arguments: {
								outcome: "solved",
								rung: null,
								missClass: null,
								retest: false,
								verdict: hugeBlob,
								reason: hugeBlob,
							},
						},
					],
				},
				{
					role: "toolResult",
					timestamp: t0 + 5 * 60_000,
					toolCallId: "tc_amend_1",
					toolName: "amend_conclude",
					isError: false,
					details: { targetConcludeCallId: "tc_conc_1", huge: hugeBlob },
				},
			],
		};

		const slim = slimMomentumSessionRecord(rawPracticeRecord, 4);
		assert.equal(JSON.stringify(slim.messages).includes("BULKY_AMEND_TEXT_"), false);
		assert.equal(JSON.stringify(slim).includes(hugeBlob), false);

		const amendCallMsg = slim.messages[4] as { content?: Array<{ arguments?: Record<string, unknown> }> };
		assert.deepEqual(amendCallMsg.content?.[0]?.arguments, {
			outcome: "solved",
			rung: null,
			missClass: null,
			retest: false,
		});
		const amendResMsg = slim.messages[5] as { details?: Record<string, unknown> };
		assert.deepEqual(amendResMsg.details, { targetConcludeCallId: "tc_conc_1" });

		const roadmap = makeRoadmap(todayKey);
		const nowMs = t0 + 7 * 60_000;

		const snapViaDigests = computeMomentumSnapshot({
			nowMs,
			todayKey,
			dayStartHour: 4,
			sessions: [slim],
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

		assert.deepEqual(snapSlimFallback, snapViaDigests);
		assert.deepEqual(snapRawFallback, snapViaDigests);
		assert.equal(snapViaDigests.totalChecks, 1, "amend_conclude must never double-count totalChecks");
		assert.equal(snapViaDigests.passedChecks, 1);
		assert.equal(snapViaDigests.cleanStreak, 1);
	});

	it("computeMomentumSnapshot updates passedChecks, TEU, and cleanStreak cleanly with zero double-counting across upgrade, downgrade, dayStartHour boundary, and invalid amendments", () => {
		const todayKey = "2026-06-15";
		const t0 = localMs(2026, 6, 15, 23, 45);
		const tNextStudyDay = localMs(2026, 6, 16, 5, 15); // next study day (>04:00)
		const roadmap = makeRoadmap(todayKey);

		// 1. Baseline surrendered (before amendment)
		const baseMessages = [
			{
				role: "assistant",
				timestamp: t0,
				content: [
					{
						type: "toolCall",
						id: "c1",
						name: "conclude",
						arguments: { outcome: "surrendered", rung: "R3", missClass: "structural", retest: true },
					},
				],
			},
			{
				role: "toolResult",
				timestamp: t0,
				toolCallId: "c1",
				toolName: "conclude",
				isError: false,
			},
		];
		const snapBefore = computeMomentumSnapshot({
			nowMs: t0 + 2 * 60_000,
			todayKey,
			dayStartHour: 4,
			sessions: [{ chatId: "chat-m1", kind: "practice", messages: baseMessages }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(snapBefore.totalChecks, 1);
		assert.equal(snapBefore.passedChecks, 0);
		assert.equal(snapBefore.cleanStreak, 0);
		assert.equal(snapBefore.todayProgressTEU, MOMENTUM_PRACTICE_OTHER_TEU);

		// 2. Amended to solved AFTER next study day rollover: original studyDay stays 2026-06-15, zero double-count, upgraded TEU & cleanStreak
		const amendedToSolved = [
			...baseMessages,
			{
				role: "assistant",
				timestamp: tNextStudyDay,
				content: [
					{
						type: "toolCall",
						id: "a1",
						name: "amend_conclude",
						arguments: { outcome: "solved", rung: null, missClass: null, retest: false },
					},
				],
			},
			{
				role: "toolResult",
				timestamp: tNextStudyDay,
				toolCallId: "a1",
				toolName: "amend_conclude",
				isError: false,
				details: { targetConcludeCallId: "c1" },
			},
			// Errored follow-up amendment must be ignored
			{
				role: "assistant",
				timestamp: tNextStudyDay + 1000,
				content: [
					{
						type: "toolCall",
						id: "a-err",
						name: "amend_conclude",
						arguments: { outcome: "surrendered", rung: "R5", missClass: "structural", retest: true },
					},
				],
			},
			{
				role: "toolResult",
				timestamp: tNextStudyDay + 1000,
				toolCallId: "a-err",
				toolName: "amend_conclude",
				isError: true,
				details: { targetConcludeCallId: "c1" },
			},
			// Orphan target amendment must be ignored
			{
				role: "assistant",
				timestamp: tNextStudyDay + 2000,
				content: [
					{
						type: "toolCall",
						id: "a-orphan",
						name: "amend_conclude",
						arguments: { outcome: "solved", rung: null, missClass: null, retest: false },
					},
				],
			},
			{
				role: "toolResult",
				timestamp: tNextStudyDay + 2000,
				toolCallId: "a-orphan",
				toolName: "amend_conclude",
				isError: false,
				details: { targetConcludeCallId: "missing-id" },
			},
			// Dismissed outcome in amend_conclude must be ignored in fallback extractor
			{
				role: "assistant",
				timestamp: tNextStudyDay + 2500,
				content: [
					{
						type: "toolCall",
						id: "a-dismissed",
						name: "amend_conclude",
						arguments: { outcome: "dismissed", rung: null, missClass: null, retest: false },
					},
				],
			},
			{
				role: "toolResult",
				timestamp: tNextStudyDay + 2500,
				toolCallId: "a-dismissed",
				toolName: "amend_conclude",
				isError: false,
				details: { targetConcludeCallId: "c1" },
			},
			// Aborted assistant turn carrying amend_conclude must be ignored in fallback extractor
			{
				role: "assistant",
				timestamp: tNextStudyDay + 3000,
				stopReason: "aborted",
				content: [
					{
						type: "toolCall",
						id: "a-aborted",
						name: "amend_conclude",
						arguments: { outcome: "surrendered", rung: "R5", missClass: "structural", retest: true },
					},
				],
			},
			{
				role: "toolResult",
				timestamp: tNextStudyDay + 3000,
				toolCallId: "a-aborted",
				toolName: "amend_conclude",
				isError: false,
				details: { targetConcludeCallId: "c1" },
			},
		];

		const snapAfterUpgrade = computeMomentumSnapshot({
			nowMs: t0 + 2 * 60_000,
			todayKey,
			dayStartHour: 4,
			sessions: [{ chatId: "chat-m1", kind: "practice", messages: amendedToSolved }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(snapAfterUpgrade.totalChecks, 1);
		assert.equal(snapAfterUpgrade.passedChecks, 1);
		assert.equal(snapAfterUpgrade.cleanStreak, 1);
		assert.equal(snapAfterUpgrade.todayProgressTEU, MOMENTUM_PRACTICE_SOLVED_TEU);

		// Next study day must NOT see a ghost second digest from the amendment timestamp!
		const snapNextDay = computeMomentumSnapshot({
			nowMs: tNextStudyDay + 60_000,
			todayKey: "2026-06-16",
			dayStartHour: 4,
			sessions: [{ chatId: "chat-m1", kind: "practice", messages: amendedToSolved }],
			roadmap: makeRoadmap("2026-06-16"),
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(snapNextDay.totalChecks, 0, "amendment on next study day must not create a check on next day");

		// 3. Reverse direction: solved -> solvedWithHints (R1, retest:true) downgrades TEU & cleanStreak without double-counting
		const downgradedMessages = [
			...amendedToSolved,
			{
				role: "assistant",
				timestamp: tNextStudyDay + 5000,
				content: [
					{
						type: "toolCall",
						id: "a2",
						name: "amend_conclude",
						arguments: { outcome: "solvedWithHints", rung: "R1", missClass: "cue", retest: true },
					},
				],
			},
			{
				role: "toolResult",
				timestamp: tNextStudyDay + 5000,
				toolCallId: "a2",
				toolName: "amend_conclude",
				isError: false,
				details: { targetConcludeCallId: "c1" },
			},
		];
		const snapDowngraded = computeMomentumSnapshot({
			nowMs: t0 + 2 * 60_000,
			todayKey,
			dayStartHour: 4,
			sessions: [{ chatId: "chat-m1", kind: "practice", messages: downgradedMessages }],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 1,
		});
		assert.equal(snapDowngraded.totalChecks, 1);
		assert.equal(snapDowngraded.passedChecks, 0.65);
		assert.equal(snapDowngraded.cleanStreak, 0);
		assert.equal(snapDowngraded.todayProgressTEU, MOMENTUM_PRACTICE_HINTS_TEU);
	});

	it("keeps computeHelperFriction anchor strictly on conclude (not amend_conclude) and never treats amend_conclude as human-interactive in computeMomentumActiveMs", () => {
		const todayKey = "2026-06-15";
		const t0 = localMs(2026, 6, 15, 11, 0);

		const sessionWithAmendDuringSideChat = {
			chatId: "chat-friction-amend",
			kind: "practice" as const,
			messages: [
				{
					role: "assistant",
					timestamp: t0,
					content: [
						{
							type: "toolCall",
							id: "c1",
							name: "conclude",
							arguments: { outcome: "solvedWithHints", rung: "R1", missClass: "cue", retest: true },
						},
					],
				},
				{
					role: "toolResult",
					timestamp: t0,
					toolCallId: "c1",
					toolName: "conclude",
					isError: false,
				},
				{
					role: "assistant",
					timestamp: t0 + 10 * 60_000,
					content: [
						{
							type: "toolCall",
							id: "a1",
							name: "amend_conclude",
							arguments: { outcome: "solved", rung: null, missClass: null, retest: false },
						},
					],
				},
				{
					role: "toolResult",
					timestamp: t0 + 10 * 60_000,
					toolCallId: "a1",
					toolName: "amend_conclude",
					isError: false,
					details: { targetConcludeCallId: "c1" },
				},
			],
			sideChats: [
				{
					messages: [
						{ at: t0 + 1 * 60_000 },
						{ at: t0 + 6 * 60_000 },
						{ at: t0 + 11 * 60_000 },
						{ at: t0 + 15 * 60_000 },
					],
				},
			],
		};

		// Side-chat spans 14 minutes after t0 (original conclude). If amend_conclude at t0+10m had moved the anchor,
		// only 4 minutes would remain and friction would falsely be inactive.
		const friction = computeHelperFriction(sessionWithAmendDuringSideChat, todayKey, { dayStartHour: 4 });
		assert.equal(friction.active, true);
		assert.equal(friction.minutes, 14);

		// Isolated assistant + amend_conclude toolResult with no human messages / no conclude -> 0 active ms
		const amendOnlySession = {
			kind: "practice" as const,
			messages: [
				{
					role: "assistant",
					timestamp: t0,
					content: [
						{
							type: "toolCall",
							id: "a-only",
							name: "amend_conclude",
							arguments: { outcome: "solved", rung: null, missClass: null, retest: false },
						},
					],
				},
				{
					role: "toolResult",
					timestamp: t0 + 3 * 60_000,
					toolCallId: "a-only",
					toolName: "amend_conclude",
					isError: false,
					details: { targetConcludeCallId: "c-earlier" },
				},
			],
		};
		assert.equal(computeMomentumActiveMs(amendOnlySession, todayKey, { dayStartHour: 4 }), 0);
	});
});
