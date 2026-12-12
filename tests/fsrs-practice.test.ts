import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	createSchedule,
	projectTopicReadiness,
	rate,
	replayFsrs,
	retrievability,
	selectHeroPracticeRows,
	studyDay,
	studyDayToTimestamp,
} from "../src/fsrs-practice.ts";
import type { PracticeRating } from "../src/types.ts";

describe("EARS-01 & EARS-05: Tiszta FSRS-6 (learningSteps: []), R_exam_skip/deltaR_exam, elapsed===0 guard, hűlés és Triage", () => {
	it("EARS-01: learningSteps: [] mellett az első értékelések (1..4) pontos FSRS-6 stabilitást és >=1 napos intervallumot adnak", () => {
		const day1Ts = studyDayToTimestamp("2026-06-01", 4);
		const base = createSchedule(day1Ts);

		const r1 = rate(base, 1, day1Ts, { retention: 0.9, dayStart: 4 });
		const r2 = rate(base, 2, day1Ts, { retention: 0.9, dayStart: 4 });
		const r3 = rate(base, 3, day1Ts, { retention: 0.9, dayStart: 4 });
		const r4 = rate(base, 4, day1Ts, { retention: 0.9, dayStart: 4 });

		assert.equal(r1.state, 2);
		assert.equal(r2.state, 2);
		assert.equal(r3.state, 2);
		assert.equal(r4.state, 2);

		assert.ok(Math.abs(r1.stability - 0.212) < 1e-4);
		assert.ok(Math.abs(r2.stability - 1.2931) < 1e-4);
		assert.ok(Math.abs(r3.stability - 2.3065) < 1e-4);
		assert.ok(Math.abs(r4.stability - 8.2956) < 1e-4);

		assert.equal(r1.scheduled_days, 1);
		assert.equal(r2.scheduled_days, 1);
		assert.equal(r3.scheduled_days, 2);
		assert.equal(r4.scheduled_days, 8);
		assert.equal(r1.dueDay, "2026-06-02");
		assert.equal(r3.dueDay, "2026-06-03");
		assert.equal(r4.dueDay, "2026-06-09");
	});

	it("EARS-01: replayFsrs S és D 100%-ban független a vizsgadátumtól és a puffernaptól, és 100% idempotens", () => {
		const history: Array<{ studyDay: string; rating: PracticeRating }> = [
			{ studyDay: "2026-05-20", rating: 3 },
			{ studyDay: "2026-05-23", rating: 2 },
			{ studyDay: "2026-05-27", rating: 3 },
		];

		const sA = replayFsrs(history, { retention: 0.9, dayStart: 4 });
		const sB = replayFsrs([...history].reverse(), { retention: 0.9, dayStart: 4 });
		assert.deepEqual(sA, sB, "Időrendi rendezés miatt sorrendfüggetlen és determinisztikus");

		const projNoExam = projectTopicReadiness({
			schedule: sA,
			lastPracticeDay: "2026-05-27",
			lastTeachDay: "2026-05-19",
			hasTeachActivity: true,
			todayIso: "2026-06-01",
			examDate: null,
			bufferDays: 3,
			targetRetention: 0.9,
			dayStartHour: 4,
			mistakeBoost: 0,
			hasSevereMistake: false,
			activeMistakeCount: 0,
		});

		const projNearExam = projectTopicReadiness({
			schedule: sA,
			lastPracticeDay: "2026-05-27",
			lastTeachDay: "2026-05-19",
			hasTeachActivity: true,
			todayIso: "2026-06-01",
			examDate: "2026-06-06",
			bufferDays: 3,
			targetRetention: 0.9,
			dayStartHour: 4,
			mistakeBoost: 0,
			hasSevereMistake: false,
			activeMistakeCount: 0,
		});

		// 1. réteg (S és D) 100% változatlan!
		assert.equal(projNoExam.stability, projNearExam.stability);
		assert.equal(projNoExam.difficulty, projNearExam.difficulty);
		assert.equal(projNoExam.stability, sA.stability);
		assert.equal(projNoExam.difficulty, sA.difficulty);
	});

	it("EARS-01: elapsed === 0 (ma már gyakorolt téma) esetén deltaR_exam === 0, dueToday === false, badge === 'ok' még közeli vizsgánál is", () => {
		const sched = replayFsrs([{ studyDay: "2026-06-01", rating: 3 }], { retention: 0.9, dayStart: 4 });
		const proj = projectTopicReadiness({
			schedule: sched,
			lastPracticeDay: "2026-06-01",
			lastTeachDay: "2026-05-31",
			hasTeachActivity: true,
			todayIso: "2026-06-01",
			examDate: "2026-06-04",
			bufferDays: 3,
			targetRetention: 0.9,
			dayStartHour: 4,
			mistakeBoost: 0.25,
			hasSevereMistake: false,
			activeMistakeCount: 0,
		});

		assert.equal(proj.deltaRExam, 0);
		assert.equal(proj.dueToday, false);
		assert.equal(proj.badge, "ok");
		assert.equal(proj.rToday, 1);
	});

	it("EARS-01: elapsed >= 1 és jövőbeli vizsgadátum esetén R_exam_skip < targetRetention -> Ma esedékes (before_exam) és deltaR_exam + puffer-bónusz rangsorol", () => {
		// Frissen gyakorolt, ma még magas R_today, de 7 nap múlva lévő vizsgára leesik R_exam_skip < 0.90!
		const sched = replayFsrs([{ studyDay: "2026-06-01", rating: 4 }], { retention: 0.9, dayStart: 4 });
		// stability = 8.2956 -> 2 nappal később (06-03) R_today = R(2, 8.2956) > 0.95, de exam = 06-15 (d_exam = 12) -> R(14, 8.2956) < 0.90!
		const proj = projectTopicReadiness({
			schedule: sched,
			lastPracticeDay: "2026-06-01",
			lastTeachDay: "2026-05-31",
			hasTeachActivity: true,
			todayIso: "2026-06-03",
			examDate: "2026-06-15",
			bufferDays: 3,
			targetRetention: 0.9,
			dayStartHour: 4,
			mistakeBoost: 0,
			hasSevereMistake: false,
			activeMistakeCount: 0,
		});

		assert.ok(proj.rToday !== null && proj.rToday >= 0.9, `Expected R_today >= 0.9, got ${proj.rToday}`);
		assert.ok(proj.rExamSkip !== null && proj.rExamSkip < 0.9, `Expected R_exam_skip < 0.9, got ${proj.rExamSkip}`);
		assert.ok(proj.deltaRExam > 0);
		assert.equal(proj.dueToday, true);
		assert.equal(proj.badge, "due_today");
		assert.equal(proj.reasonTag, "before_exam");
		assert.equal(proj.isSecure, false);

		// Puffer-ablak (+0.10) bónusz igazolása: azonos S,D mellett puffer-ablakban magasabb priorityScore
		const inBuf = projectTopicReadiness({
			schedule: sched,
			lastPracticeDay: "2026-06-01",
			lastTeachDay: "2026-05-31",
			hasTeachActivity: true,
			todayIso: "2026-06-03",
			examDate: "2026-06-15",
			bufferDays: 14,
			targetRetention: 0.9,
			dayStartHour: 4,
			mistakeBoost: 0,
			hasSevereMistake: false,
			activeMistakeCount: 0,
		});
		assert.equal(inBuf.inBufferWindow, true);
		assert.ok(Math.abs(inBuf.priorityScore - (proj.priorityScore + 0.1)) < 1e-6);
	});

	it("EARS-05: aznapi Teach -> Holnap hűlés (hacsak nem d_exam <= 1 vagy puffer-ablak); másnap Ma esedékes (1. gyakorlás); unstarted SOHA nem kerül Practice sorba", () => {
		const emptySched = createSchedule(0);

		const sameDayNormal = projectTopicReadiness({
			schedule: emptySched,
			lastPracticeDay: null,
			lastTeachDay: "2026-06-01",
			hasTeachActivity: true,
			todayIso: "2026-06-01",
			examDate: "2026-06-20",
			bufferDays: 3,
			targetRetention: 0.9,
			dayStartHour: 4,
			mistakeBoost: 0,
			hasSevereMistake: false,
			activeMistakeCount: 0,
		});
		assert.equal(sameDayNormal.lifecycle, "unpracticed");
		assert.equal(sameDayNormal.badge, "tomorrow");
		assert.equal(sameDayNormal.dueToday, false);

		const sameDayInBuffer = projectTopicReadiness({
			schedule: emptySched,
			lastPracticeDay: null,
			lastTeachDay: "2026-06-01",
			hasTeachActivity: true,
			todayIso: "2026-06-01",
			examDate: "2026-06-03",
			bufferDays: 3,
			targetRetention: 0.9,
			dayStartHour: 4,
			mistakeBoost: 0,
			hasSevereMistake: false,
			activeMistakeCount: 0,
		});
		assert.equal(sameDayInBuffer.badge, "due_today");
		assert.equal(sameDayInBuffer.reasonTag, "first_practice");
		assert.equal(sameDayInBuffer.dueToday, true);

		const nextDay = projectTopicReadiness({
			schedule: emptySched,
			lastPracticeDay: null,
			lastTeachDay: "2026-06-01",
			hasTeachActivity: true,
			todayIso: "2026-06-02",
			examDate: "2026-06-20",
			bufferDays: 3,
			targetRetention: 0.9,
			dayStartHour: 4,
			mistakeBoost: 0,
			hasSevereMistake: false,
			activeMistakeCount: 0,
		});
		assert.equal(nextDay.badge, "due_today");
		assert.equal(nextDay.reasonTag, "first_practice");
		assert.equal(nextDay.dueToday, true);

		const unstarted = projectTopicReadiness({
			schedule: emptySched,
			lastPracticeDay: null,
			lastTeachDay: null,
			hasTeachActivity: false,
			todayIso: "2026-06-02",
			examDate: "2026-06-03",
			bufferDays: 3,
			targetRetention: 0.9,
			dayStartHour: 4,
			mistakeBoost: 0,
			hasSevereMistake: false,
			activeMistakeCount: 0,
		});
		assert.equal(unstarted.lifecycle, "unstarted");
		assert.equal(unstarted.dueToday, false);
		assert.equal(unstarted.badge, null);
	});

	it("EARS-05: Triage 25 esedékes tételből legfeljebb dailyPracticeCap (3) sort választ ki priorityScore szerint", () => {
		const items = Array.from({ length: 25 }, (_, i) => ({
			targetKey: `topic:t-${i}`,
			dueToday: true,
			priorityScore: (i + 1) * 0.04,
			daysUntilExam: 3,
			title: `Tétel ${i + 1}`,
		}));

		const triage = selectHeroPracticeRows(items, 3);
		assert.equal(triage.selected.length, 3);
		assert.equal(triage.overflow.length, 22);
		assert.equal(triage.totalDueCount, 25);
		assert.equal(triage.triageActive, true);
		assert.deepEqual(
			triage.selected.map((x) => x.targetKey),
			["topic:t-24", "topic:t-23", "topic:t-22"],
		);
		assert.equal(triage.overflow[0]!.targetKey, "topic:t-21");
		assert.equal(triage.overflow[triage.overflow.length - 1]!.targetKey, "topic:t-0");
	});

	it("studyDay rollover (dayStartHour = 4) és retrievability peremértékek", () => {
		const beforeRollover = new Date(2026, 5, 2, 3, 30, 0, 0).getTime();
		const afterRollover = new Date(2026, 5, 2, 4, 0, 0, 0).getTime();
		assert.equal(studyDay(beforeRollover, 4), "2026-06-01");
		assert.equal(studyDay(afterRollover, 4), "2026-06-02");
		assert.equal(retrievability(0, 5), 1);
		assert.equal(retrievability(5, 0), 0);
		assert.ok(Math.abs(retrievability(10, 10) - 0.9) < 1e-4);
	});
});
