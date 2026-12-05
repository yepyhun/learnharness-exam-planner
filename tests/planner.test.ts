import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildPracticePrompt,
	buildStudyPrompt,
	buildTodayFocus,
	calculateCourseMetrics,
	diffCalendarDays,
	localTodayIso,
	parseBulkTopicLines,
	parseCalendarDate,
	resolveTodayIso,
} from "../src/planner.ts";
import type { Course, Topic } from "../src/types.ts";

function makeCourse(overrides: Partial<Course> = {}): Course {
	return {
		id: overrides.id ?? "c-1",
		name: overrides.name ?? "Lineáris algebra",
		color: overrides.color ?? "#3b82f6",
		examDate: overrides.examDate ?? "2026-06-20",
		bufferDays: overrides.bufferDays ?? 3,
		dailyTarget: overrides.dailyTarget ?? 3,
		createdAt: "2026-05-01T08:00:00.000Z",
		updatedAt: "2026-05-01T08:00:00.000Z",
	};
}

function makeTopic(overrides: Partial<Topic> = {}): Topic {
	return {
		id: overrides.id ?? "t-1",
		courseId: overrides.courseId ?? "c-1",
		order: overrides.order ?? 0,
		title: overrides.title ?? "Vektorterek és lineáris függetlenség",
		status: overrides.status ?? "not_started",
		confidence: overrides.confidence ?? 1,
		notes: overrides.notes ?? "",
		lastReviewedAt: overrides.lastReviewedAt ?? null,
		linkedSessionIds: overrides.linkedSessionIds ?? [],
		linkedNodeIds: overrides.linkedNodeIds ?? [],
		createdAt: "2026-05-01T08:00:00.000Z",
		updatedAt: "2026-05-01T08:00:00.000Z",
	};
}

describe("EARS-1: Dátum-matematika és ütemterv-metrikák", () => {
	it("parseCalendarDate elutasítja a nem létező naptári dátumokat és elfogadja a valósakat", () => {
		assert.equal(parseCalendarDate("2026-02-31"), null);
		assert.equal(parseCalendarDate("2026-02-29"), null); // 2026 nem szökőév
		assert.equal(parseCalendarDate("2026-13-01"), null);
		assert.equal(parseCalendarDate("2026-00-10"), null);
		assert.equal(parseCalendarDate("2026-6-5"), null);
		assert.equal(parseCalendarDate("not-a-date"), null);
		assert.equal(parseCalendarDate(null), null);

		const leap = parseCalendarDate("2024-02-29");
		assert.ok(leap);
		assert.equal(leap.year, 2024);
		assert.equal(leap.month, 2);
		assert.equal(leap.day, 29);

		const normal = parseCalendarDate("2026-06-15");
		assert.ok(normal);
		assert.equal(normal.utcMs, Date.UTC(2026, 5, 15));
	});

	it("diffCalendarDays pontos egész napkülönbséget ad DST-határon is", () => {
		assert.equal(diffCalendarDays("2026-03-28", "2026-03-30"), 2);
		assert.equal(diffCalendarDays("2026-10-24", "2026-10-26"), 2);
		assert.equal(diffCalendarDays("2026-06-20", "2026-06-15"), -5);
		assert.equal(diffCalendarDays("2026-06-15", "2026-06-15"), 0);
	});

	it("localTodayIso a lokális naptári dátumot adja, resolveTodayIso validál", () => {
		const d = new Date(2026, 4, 9, 0, 15, 0); // lokális 2026-05-09 00:15
		assert.equal(localTodayIso(d), "2026-05-09");
		assert.equal(resolveTodayIso(undefined, d), "2026-05-09");
		assert.equal(resolveTodayIso("2026-06-01", d), "2026-06-01");
		assert.throws(() => resolveTodayIso("2026-02-31", d));
		assert.throws(() => resolveTodayIso("2026-06-01T10:00:00Z", d));
	});

	it("calculateCourseMetrics lefedi mind a 6 paceStatus ágat 0 Infinity/NaN értékkel", () => {
		const today = "2026-06-10";

		// 1. empty
		const emptyCourse = makeCourse({ examDate: "2026-06-20", bufferDays: 3 });
		const mEmpty = calculateCourseMetrics(emptyCourse, [], today);
		assert.equal(mEmpty.paceStatus, "empty");
		assert.equal(mEmpty.dailyQuota, 0);
		assert.equal(mEmpty.inBufferWindow, false);
		assert.equal(mEmpty.effectiveStudyDays, 7);

		// 2. done
		const mDone = calculateCourseMetrics(emptyCourse, [makeTopic({ status: "understood", confidence: 5 })], today);
		assert.equal(mDone.paceStatus, "done");
		assert.equal(mDone.dailyQuota, 0);
		assert.equal(mDone.inBufferWindow, false);
		assert.equal(mDone.progressPct, 100);

		// 3. expired
		const expiredCourse = makeCourse({ examDate: "2026-06-08", bufferDays: 3 });
		const mExpired = calculateCourseMetrics(
			expiredCourse,
			[makeTopic({ id: "t1" }), makeTopic({ id: "t2" })],
			today,
		);
		assert.equal(mExpired.paceStatus, "expired");
		assert.equal(mExpired.effectiveStudyDays, 0);
		assert.equal(mExpired.dailyQuota, 2);
		assert.equal(mExpired.daysUntilExam, -2);

		// 4a. urgent (daysUntilExam === 0)
		const todayExam = makeCourse({ examDate: today, bufferDays: 3 });
		const mDay0 = calculateCourseMetrics(todayExam, [makeTopic({ id: "t1" }), makeTopic({ id: "t2" })], today);
		assert.equal(mDay0.paceStatus, "urgent");
		assert.equal(mDay0.effectiveStudyDays, 0);
		assert.equal(mDay0.dailyQuota, 2);
		assert.equal(mDay0.inBufferWindow, true);

		// 4b. urgent (inBufferWindow: daysUntilExam=2 <= bufferDays=3)
		const bufferCourse = makeCourse({ examDate: "2026-06-12", bufferDays: 3, dailyTarget: 5 });
		const mBuffer = calculateCourseMetrics(
			bufferCourse,
			[makeTopic({ id: "t1" }), makeTopic({ id: "t2" }), makeTopic({ id: "t3" })],
			today,
		);
		assert.equal(mBuffer.paceStatus, "urgent");
		assert.equal(mBuffer.inBufferWindow, true);
		assert.equal(mBuffer.effectiveStudyDays, 2);
		assert.equal(mBuffer.dailyQuota, 2);

		// 4c. urgent (dailyQuota > dailyTarget * 1.5, nem bufferben)
		const overloaded = makeCourse({ examDate: "2026-06-20", bufferDays: 2, dailyTarget: 3 });
		const fortyTopics = Array.from({ length: 40 }, (_, i) => makeTopic({ id: `o-${i}`, order: i }));
		const mOver = calculateCourseMetrics(overloaded, fortyTopics, today);
		assert.equal(mOver.inBufferWindow, false);
		assert.equal(mOver.effectiveStudyDays, 8);
		assert.equal(mOver.dailyQuota, 5);
		assert.equal(mOver.paceStatus, "urgent");

		// 5. behind (dailyTarget < dailyQuota <= dailyTarget * 1.5)
		const thirtyTopics = Array.from({ length: 30 }, (_, i) => makeTopic({ id: `b-${i}`, order: i }));
		const mBehind = calculateCourseMetrics(overloaded, thirtyTopics, today);
		assert.equal(mBehind.dailyQuota, 4);
		assert.equal(mBehind.paceStatus, "behind");

		// 6. on_track (dailyQuota <= dailyTarget)
		const sixteenTopics = Array.from({ length: 16 }, (_, i) => makeTopic({ id: `ok-${i}`, order: i }));
		const mOk = calculateCourseMetrics(overloaded, sixteenTopics, today);
		assert.equal(mOk.dailyQuota, 2);
		assert.equal(mOk.paceStatus, "on_track");

		for (const m of [mEmpty, mDone, mExpired, mDay0, mBuffer, mOver, mBehind, mOk]) {
			for (const val of [m.dailyQuota, m.effectiveStudyDays, m.daysUntilExam, m.progressPct, m.averageConfidence]) {
				assert.equal(Number.isFinite(val), true, `Non-finite metric value: ${val}`);
			}
		}
	});

	it("buildTodayFocus helyesen rendez tantárgy-sürgősség és tétel-prioritás szerint", () => {
		const today = "2026-06-10";
		const cExpired = makeCourse({ id: "c-exp", name: "Lejárt tárgy", examDate: "2026-06-05" });
		const cDone = makeCourse({ id: "c-done", name: "Kész tárgy", examDate: "2026-06-15" });
		const cOnTrack = makeCourse({ id: "c-ok", name: "Algoritmusok", examDate: "2026-06-25", bufferDays: 2, dailyTarget: 3 });
		const cUrgent = makeCourse({ id: "c-urg", name: "Analízis II.", examDate: "2026-06-12", bufferDays: 3, dailyTarget: 3 });

		const topics: Topic[] = [
			makeTopic({ id: "exp-1", courseId: "c-exp", status: "not_started" }),
			makeTopic({ id: "done-1", courseId: "c-done", status: "understood", confidence: 5 }),
			makeTopic({ id: "u-not", courseId: "c-urg", order: 0, status: "not_started", confidence: 1 }),
			makeTopic({ id: "u-prog", courseId: "c-urg", order: 1, status: "in_progress", confidence: 2 }),
			makeTopic({ id: "u-rev-high", courseId: "c-urg", order: 2, status: "needs_review", confidence: 4 }),
			makeTopic({ id: "u-rev-low", courseId: "c-urg", order: 3, status: "needs_review", confidence: 1 }),
			makeTopic({ id: "ok-2", courseId: "c-ok", order: 2, status: "not_started" }),
			makeTopic({ id: "ok-1", courseId: "c-ok", order: 1, status: "not_started" }),
		];

		const courses = [cExpired, cDone, cOnTrack, cUrgent];
		const metricsByCourse = Object.fromEntries(
			courses.map((c) => [c.id, calculateCourseMetrics(c, topics.filter((t) => t.courseId === c.id), today)]),
		);

		const focus = buildTodayFocus(courses, topics, metricsByCourse);
		assert.deepEqual(
			focus.map((item) => item.topic.id),
			["u-rev-low", "u-rev-high", "ok-1"],
		);
	});

	it("parseBulkTopicLines feldolgozza a többsoros tételsort és buildStudyPrompt tartalmazza a kulcsadatokat", () => {
		const lines = parseBulkTopicLines("\n  - 1. tétel: Vektorterek  \r\n• 2. tétel: Sajátértékek\n\n  3. tétel: Gráfbejárások \n");
		assert.deepEqual(lines, ["1. tétel: Vektorterek", "2. tétel: Sajátértékek", "3. tétel: Gráfbejárások"]);
		const prompt = buildStudyPrompt(makeCourse({ name: "Algoritmusok" }), makeTopic({ title: "Dinamikus programozás" }), undefined);
		assert.match(prompt, /Algoritmusok/);
		assert.match(prompt, /Dinamikus programozás/);
	});

	it("EARS-02 & B3: dailyTarget === 0 nem jelöl minden kurzust urgent-nek (gpsHint + izolált fallback), és buildStudyPrompt/buildPracticePrompt 0 1-2-3 sablont tartalmaz", () => {
		const today = "2026-06-10";
		const autoCourse = makeCourse({ examDate: "2026-06-25", bufferDays: 3, dailyTarget: 0 });
		const topics = Array.from({ length: 12 }, (_, i) => makeTopic({ id: `a-${i}`, order: i }));

		// Izolált hívás: 12 / 12 = 1 <= refTarget(2) -> on_track (SOHA nem urgent!)
		const mIso = calculateCourseMetrics(autoCourse, topics, today);
		assert.equal(mIso.paceStatus, "on_track");

		// GPS hint-tel: marginDays = 5 -> on_track; marginDays = 0 -> behind; marginDays = -5 (< -bufferDays) -> urgent
		assert.equal(calculateCourseMetrics(autoCourse, topics, today, { marginDays: 5 }).paceStatus, "on_track");
		assert.equal(calculateCourseMetrics(autoCourse, topics, today, { marginDays: 0 }).paceStatus, "behind");
		assert.equal(calculateCourseMetrics(autoCourse, topics, today, { marginDays: -5 }).paceStatus, "urgent");

		// B3: 0 módszertani recept / 1-2-3 lista
		const study = buildStudyPrompt(autoCourse, topics[0]!, mIso);
		const prac = buildPracticePrompt(autoCourse, topics[0]!, mIso);
		assert.doesNotMatch(study, /^1\.\s/m);
		assert.doesNotMatch(study, /^2\.\s/m);
		assert.doesNotMatch(prac, /^1\.\s/m);
		assert.doesNotMatch(prac, /^2\.\s/m);
	});

	it("lh-bp8: 1–10 averageConfidence és buildTodayFocus tie-breaker (confidence 6 < 8)", () => {
		const today = "2026-06-10";
		const course = makeCourse({ id: "c-10", examDate: "2026-06-11", bufferDays: 0, dailyTarget: 3 });
		const t8 = makeTopic({ id: "t-8", courseId: "c-10", order: 0, status: "needs_review", confidence: 8 });
		const t6 = makeTopic({ id: "t-6", courseId: "c-10", order: 1, status: "needs_review", confidence: 6 });
		const t10 = makeTopic({ id: "t-10", courseId: "c-10", order: 2, status: "understood", confidence: 10 });

		const metrics = calculateCourseMetrics(course, [t8, t6, t10], today);
		assert.equal(metrics.averageConfidence, 8);

		const focus = buildTodayFocus([course], [t8, t6, t10], { "c-10": metrics });
		assert.deepEqual(
			focus.map((item) => item.topic.id),
			["t-6", "t-8"],
		);
	});
});
