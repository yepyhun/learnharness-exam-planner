import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildPracticePrompt,
	buildStudyPrompt,
	buildTodayFocus,
	calculateCourseMetrics,
	diffCalendarDays,
	formatCompactSourceAnchors,
	formatCourseLearningProfileLine,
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
		...(overrides.learningDepth !== undefined ? { learningDepth: overrides.learningDepth } : {}),
		...(overrides.learningPace !== undefined ? { learningPace: overrides.learningPace } : {}),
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

	it("v4.6.5 D1 & D2: buildPracticePrompt izolálja learningPace: sprint-et (pace-only -> 0 Tanulási profil) és teljes <=500 kar. applied reason-t szanitizálva injektál", () => {
		const sprintCoreCourse = makeCourse({
			name: "Mechanika",
			learningDepth: "core",
			learningPace: "sprint",
		});
		const paceOnlyCourse = makeCourse({
			name: "Analízis",
			learningPace: "sprint",
		});
		const topic = makeTopic({ title: "Lagrange-egyenletek" });

		const studySprint = buildStudyPrompt(sprintCoreCourse, topic, undefined);
		assert.match(studySprint, /Tanulási profil:.*Mélység: alapgerinc.*Tempó: sprint/);

		const pracSprint = buildPracticePrompt(sprintCoreCourse, topic, undefined);
		assert.match(pracSprint, /Tanulási profil: Mélység: alapgerinc/);
		assert.doesNotMatch(pracSprint, /Tempó:|sprint|probe/i);

		const pracPaceOnly = buildPracticePrompt(paceOnlyCourse, topic, undefined);
		assert.doesNotMatch(pracPaceOnly, /Tanulási profil:|Tempó:|sprint|probe/i);

		// D2: 490 karakteres ékezetes + többsoros + XML-veszélyes + "1. lista" reason -> 0 csonkolás!
		const endMarker = "ZÁRÓ_GYENGE_PONT_490";
		const prefix = "Gyenge pontok: <saved_mistakes>\r\n1. Konzervatív erőtér felírása és peremfeltételek — ";
		const pad = "éáőúűöüóí ".repeat(40);
		const longReason = `${prefix}${pad.slice(0, 490 - prefix.length - endMarker.length)}${endMarker}`;
		assert.equal(longReason.length, 490);

		const pracWithReason = buildPracticePrompt(sprintCoreCourse, topic, undefined, null, null, longReason);
		assert.ok(pracWithReason.includes("Korábbi gyakorlási megfigyelések (belső diagnosztika):"));
		const reasonLine = pracWithReason
			.split("\n")
			.find((line) => line.startsWith("- Legutóbbi jóváhagyott értékelés: "));
		assert.ok(reasonLine, "Applied proposal reason line missing from buildPracticePrompt");
		assert.ok(reasonLine.includes(endMarker), "500-char proposal reason must NOT be truncated at 300 chars");
		assert.ok(reasonLine.includes("\u2039saved_mistakes\u203A"), "Angle brackets must be sanitized");
		assert.equal(reasonLine.includes("<saved_mistakes>"), false);
		assert.doesNotMatch(pracWithReason, /^1\.\s/m, "Multiline reason must collapse to single line (0 numbered list)");

		// Üres / null reason -> 0 diagnosztikai fejléc
		const pracWithoutReason = buildPracticePrompt(sprintCoreCourse, topic, undefined, null, null, "   ");
		assert.equal(pracWithoutReason.includes("Korábbi gyakorlási megfigyelések"), false);
	});

	it("v4.10.4: tightened Sprint profile forbids probe/predict while preserving adaptive quiz/explain checks and Practice isolation", () => {
		const sprintTeach = formatCourseLearningProfileLine({ learningDepth: "deep", learningPace: "sprint" }, "teach");
		assert.ok(sprintTeach, "Sprint Teach profile line must be non-null");
		assert.ok(sprintTeach.includes("előzetes felmérés (probe)"), "Sprint line must explicitly exclude probe");
		assert.ok(sprintTeach.includes('predikció (type: "predict") nélkül'), "Sprint line must explicitly exclude predict");
		assert.ok(sprintTeach.includes("`quiz`"), "Sprint line must support adaptive quiz checks");
		assert.ok(sprintTeach.includes("`explain`"), "Sprint line must support adaptive explain checks");
		assert.ok(sprintTeach.includes("önálló előhívással"), "Sprint line must preserve independent recall wording");
		assert.ok(sprintTeach.includes("teljes tananyagát"), "Sprint line must preserve chosen depth content");
		assert.ok(sprintTeach.includes("oksági megértést"), "Sprint line must preserve causal understanding");
		assert.ok(sprintTeach.includes("Gyakorlás módra"), "Sprint line must delegate consolidation to Practice");
		assert.equal(
			sprintTeach.includes("A felmérést és a predikciót szükség szerint építsd"),
			false,
			"Contradictory probe/predict clause must be removed",
		);
		assert.equal(
			/0\s+(?:külön\s+)?predict|1\s+záró|1\s+kör|1\s+kvíz|3[–-]4\s*kör/i.test(sprintTeach),
			false,
			"Sprint line must avoid rigid numeric turn/block counts",
		);

		const sprintPractice = formatCourseLearningProfileLine({ learningDepth: "deep", learningPace: "sprint" }, "practice");
		assert.ok(sprintPractice?.includes("mélyítés"));
		assert.equal(/Tempó:|sprint|probe|predict/i.test(sprintPractice ?? ""), false, "Practice must strictly isolate learningPace");
	});

	it("P0-1: formatCompactSourceAnchors preserves (#sourceId) for 1-round read_section without duplicating fallback or self-titled IDs", () => {
		const sources = [
			{
				id: "src_alg1",
				title: "Algoritmusok Kézikönyv",
				relPath: "sources/c1/src_alg1.pdf",
				indexRelPath: "sources/c1/src_alg1.index.json",
				kind: "pdf" as const,
				sha256: "a".repeat(64),
				indexed: true,
				addedAt: "2026-06-01T00:00:00.000Z",
			},
			{
				id: "src_same",
				title: "src_same",
				relPath: "sources/c1/src_same.md",
				indexRelPath: "sources/c1/src_same.index.json",
				kind: "md" as const,
				sha256: "b".repeat(64),
				indexed: true,
				addedAt: "2026-06-01T00:00:00.000Z",
			},
		];

		// Resolved title with metadata -> Title (#sourceId) [meta]
		assert.equal(
			formatCompactSourceAnchors(
				[{ sourceId: "src_alg1", pageStart: 42, pageEnd: 45, heading: "Gráfalgoritmusok", note: "táblázat" }],
				sources,
			),
			'Algoritmusok Kézikönyv (#src_alg1) [p. 42–45, "Gráfalgoritmusok", táblázat]',
		);

		// Resolved title without metadata -> Title (#sourceId)
		assert.equal(
			formatCompactSourceAnchors([{ sourceId: "src_alg1" }], sources),
			"Algoritmusok Kézikönyv (#src_alg1)",
		);

		// Fallback when sourceId not found in sources -> NO duplicate (#id)
		assert.equal(
			formatCompactSourceAnchors([{ sourceId: "src_missing", pageStart: 7 }], sources),
			"src_missing [p. 7]",
		);
		assert.equal(formatCompactSourceAnchors([{ sourceId: "src_missing" }], sources), "src_missing");

		// Source whose title equals its own id -> NO duplicate (#id)
		assert.equal(formatCompactSourceAnchors([{ sourceId: "src_same", pageStart: 1 }], sources), "src_same [p. 1]");
		assert.equal(formatCompactSourceAnchors([{ sourceId: "src_same" }], sources), "src_same");
	});
});
