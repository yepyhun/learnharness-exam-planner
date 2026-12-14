import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ChatListItem, ChatRecord } from "learnharness-plugin-api";
import {
	MAX_ACTIVE_GAP_MS,
	SessionTelemetryCache,
	TELEMETRY_CACHE_VERSION,
	aggregateDailyActiveMinutes,
	computeChatActiveTime,
	computeCourseMinutesPerTEU,
	computeEffectiveDailyCapacityTEU,
	computeRemainingWorkTEU,
	computeTopicStuckness,
	computeUserPaceCalibration,
	hasRealTeachEngagement,
	unionChatActiveMinutes,
} from "../src/session-telemetry.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-planner-telemetry-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("EARS-01: Capped Inter-Message Gap telemetria, non-blocking SessionTelemetryCache & Bayes Cold Start", () => {
	it("messages[].timestamp ONLY: 6 órás üresjárat és 3 napos szünet kiszűrve, 0 interakció = 0 perc, 0 sideChats", () => {
		const day1Base = new Date(2026, 5, 1, 10, 0, 0).getTime(); // 2026-06-01 10:00
		const min = 60_000;
		const hour = 60 * min;

		const messages = [
			{ id: "m1", role: "user", content: "Kezdjük", timestamp: day1Base },
			{ id: "m2", role: "assistant", content: [], timestamp: day1Base + 4 * min }, // +4 perc
			{ id: "m3", role: "user", content: "Válasz", timestamp: day1Base + 10 * min }, // +6 perc
			{ id: "m4", role: "assistant", content: [], timestamp: day1Base + 15 * min }, // +5 perc
			// 6 órás üresjárat -> lezárja az előző blokkot +2 perc farokkal, a 6 óra = 0 perc!
			{ id: "m5", role: "user", content: "Folytatom", timestamp: day1Base + 6 * hour + 15 * min },
			{ id: "m6", role: "assistant", content: [], timestamp: day1Base + 6 * hour + 25 * min }, // +10 perc
			// 3 napos szünet -> lezárja a blokkot +2 perc farokkal, a 3 nap = 0 perc!
			{ id: "m7", role: "user", content: "Új nap", timestamp: day1Base + 72 * hour },
			{ id: "m8", role: "assistant", content: [], timestamp: day1Base + 72 * hour + 8 * min }, // +8 perc +2 perc végső farok
		];

		const res = computeChatActiveTime(messages, 4);
		// Blokk 1: 4+6+5 + 2 = 17 perc; Blokk 2: 10 + 2 = 12 perc -> Day1 = 29 perc
		// Blokk 3 (Day4): 8 + 2 = 10 perc -> összesen 39 perc (SOHA nem 72+ óra!)
		assert.equal(res.minutesByDay["2026-06-01"], 29);
		assert.equal(res.minutesByDay["2026-06-04"], 10);
		assert.equal(res.activeMinutes, 39);
		assert.equal(res.lastActiveDay, "2026-06-04");

		// Üres / 0 emberi interakciós chat (csak assistant vagy < 2 timestamp) -> 0 perc
		const noHuman = computeChatActiveTime(
			[
				{ id: "a1", role: "assistant", content: [], timestamp: day1Base },
				{ id: "a2", role: "assistant", content: [], timestamp: day1Base + 5 * min },
			],
			4,
		);
		assert.equal(noHuman.activeMinutes, 0);
		assert.deepEqual(noHuman.minutesByDay, {});

		const singleTs = computeChatActiveTime([{ id: "u1", role: "user", content: "Szia", timestamp: day1Base }], 4);
		assert.equal(singleTs.activeMinutes, 0);
	});

	it("egységes computeEffectiveDailyCapacityTEU és Bayes Cold Start (0. napon 1.50 TEU/nap)", () => {
		const cal0 = computeUserPaceCalibration({
			dailyActiveMinutes: new Map(),
			completedTopicMinutes: [],
			todayIso: "2026-06-15",
		});
		assert.equal(cal0.activeDaysLast14, 0);
		assert.equal(cal0.effectiveActiveDayMinutes, 90);
		assert.equal(cal0.effectiveStudyFreq, 0.75);
		assert.equal(cal0.minutesPerTEU, 45);
		assert.equal(cal0.effectiveDailyCapacityTEU, 1.5);
		assert.equal(cal0.calibrationLevel, "estimated");
		assert.match(cal0.calibrationLabel, /0\/3/);

		// Egységes képlet a motorhoz és a What-If csúszkához
		assert.equal(
			computeEffectiveDailyCapacityTEU(cal0.effectiveActiveDayMinutes, cal0.effectiveStudyFreq, cal0.minutesPerTEU),
			cal0.effectiveDailyCapacityTEU,
		);
		assert.equal(computeEffectiveDailyCapacityTEU(180, cal0.effectiveStudyFreq, cal0.minutesPerTEU), 3.0);

		// 5 aktív nap (120 perc/nap) + 5 lezárt tétel (30 perc/tétel) -> kalibrált
		const daily = new Map<string, number>([
			["2026-06-10", 120],
			["2026-06-11", 120],
			["2026-06-12", 120],
			["2026-06-13", 120],
			["2026-06-14", 120],
		]);
		const cal5 = computeUserPaceCalibration({
			dailyActiveMinutes: daily,
			completedTopicMinutes: [30, 30, 30, 30, 30],
			todayIso: "2026-06-15",
		});
		assert.equal(cal5.activeDaysLast14, 5);
		assert.equal(cal5.calibrationLevel, "calibrated");
		assert.equal(cal5.calibrationLabel, "Mért tempód alapján");
		assert.ok(cal5.effectiveActiveDayMinutes > 90 && cal5.effectiveActiveDayMinutes <= 120);
		assert.ok(cal5.minutesPerTEU < 45 && cal5.minutesPerTEU >= 30);
	});

	it("stuckness és remainingWorkTEU képletek helyesen azonosítják az elakadás-gócot", () => {
		const stuck = computeTopicStuckness({
			failCount: 3,
			totalAttempts: 4,
			lapses: 2,
			severeMistakes: 2,
			openRetests: 1,
			activeMinutes: 120,
			minutesPerTEU: 45,
			isSecure: false,
		});
		assert.ok(stuck.stuckness >= 0.55);
		assert.equal(stuck.isBottleneck, true);

		const clean = computeTopicStuckness({
			failCount: 0,
			totalAttempts: 2,
			lapses: 0,
			severeMistakes: 0,
			openRetests: 0,
			activeMinutes: 30,
			minutesPerTEU: 45,
			isSecure: true,
		});
		assert.equal(clean.stuckness, 0);
		assert.equal(clean.isBottleneck, false);

		assert.equal(computeRemainingWorkTEU({ lifecycle: "unstarted", isSecure: false, effortWeight: 2.0 }), 2.0);
		assert.equal(computeRemainingWorkTEU({ lifecycle: "unpracticed", isSecure: false, effortWeight: 1.0 }), 0.45);
		assert.equal(computeRemainingWorkTEU({ lifecycle: "practiced", isSecure: true, effortWeight: 2.0 }), 0);
		assert.equal(
			computeRemainingWorkTEU({
				lifecycle: "unstarted",
				isSecure: false,
				manualUnderstood: true,
				practiceReps: 0,
				hasSevereMistake: false,
				effortWeight: 1.0,
			}),
			0.25,
		);
	});

	it("non-blocking SessionTelemetryCache: getSnapshot() 0 szinkron getSession-t hív, 30 napos ablakot tart, single-flight háttér-hidratál és dispose()-ol", async () => {
		const dir = makeTempDir();
		let hydratedEvents = 0;
		const cache = new SessionTelemetryCache(dir, {
			onHydrated: () => {
				hydratedEvents += 1;
			},
		});

		const baseTs = new Date(2026, 5, 10, 10, 0, 0).getTime();
		const sessions: ChatListItem[] = [
			{
				id: "chat-recent",
				title: "Friss",
				createdAt: "2026-06-10T10:00:00.000Z",
				updatedAt: "2026-06-10T10:20:00.000Z",
				kind: "teach",
				messageCount: 4,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
			{
				id: "chat-old",
				title: "Régi (>30 nap)",
				createdAt: "2026-04-01T10:00:00.000Z",
				updatedAt: "2026-04-01T10:20:00.000Z",
				kind: "teach",
				messageCount: 4,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];

		const fetchedIds: string[] = [];
		const getSession = (id: string): ChatRecord | null => {
			fetchedIds.push(id);
			if (id === "chat-recent") {
				return {
					id,
					title: "Friss",
					kind: "teach",
					createdAt: "2026-06-10T10:00:00.000Z",
					updatedAt: "2026-06-10T10:20:00.000Z",
					messages: [
						{ id: "m1", role: "user", content: "Kérdés", timestamp: baseTs },
						{ id: "m2", role: "assistant", content: [], timestamp: baseTs + 10 * 60_000 },
					],
				} as unknown as ChatRecord;
			}
			return null;
		};

		try {
			const relevant = new Set(["chat-recent", "chat-old"]);
			// Szinkron hívás -> 0 azonnali getSession hívás!
			const first = cache.getSnapshot(sessions, relevant, getSession, "2026-06-15", 4);
			assert.equal(fetchedIds.length, 0, "getSnapshot SOHA nem blokkol szinkron getSession hívással!");
			assert.equal(first.hydrating, true);

			// Párhuzamos 2. hívás nem duplázza a hidratálást (single-flight)
			cache.getSnapshot(sessions, relevant, getSession, "2026-06-15", 4);
			await cache.waitForHydration();

			assert.deepEqual(fetchedIds, ["chat-recent"], "Csak a 30 napon belüli releváns chat hidratálódik, 1×!");
			assert.equal(hydratedEvents, 1);

			const second = cache.getSnapshot(sessions, relevant, getSession, "2026-06-15", 4);
			assert.equal(second.hydrating, false);
			assert.equal(second.entries.get("chat-recent")?.activeMinutes, 12); // 10 perc + 2 perc assistant farok

			// Mentés külön fájlba (exam-planner.json érintetlen!)
			cache.flushSync();
			assert.equal(fs.existsSync(path.join(dir, "session-telemetry-cache.json")), true);
			assert.equal(fs.existsSync(path.join(dir, "exam-planner.json")), false);
		} finally {
			cache.dispose();
		}
	});

	it("10-minute idle gap cutoff: splits/excludes 11–14 min gaps while keeping <=10 min gaps contiguous", () => {
		assert.equal(MAX_ACTIVE_GAP_MS, 10 * 60 * 1000);

		const base = new Date(2026, 5, 2, 10, 0, 0).getTime();
		const min = 60_000;

		// 9-min gaps stay contiguous (9 + 9 = 18 min, last message is user -> no final tail)
		const contiguous9m = computeChatActiveTime(
			[
				{ id: "c1", role: "user", content: "Start", timestamp: base },
				{ id: "c2", role: "assistant", content: [], timestamp: base + 9 * min },
				{ id: "c3", role: "user", content: "Continue", timestamp: base + 18 * min },
			],
			4,
		);
		assert.equal(contiguous9m.activeMinutes, 18);

		// Exact 10-min gap stays contiguous (10 + 2 assistant tail = 12 min)
		const exact10m = computeChatActiveTime(
			[
				{ id: "e1", role: "user", content: "Start", timestamp: base },
				{ id: "e2", role: "assistant", content: [], timestamp: base + 10 * min },
			],
			4,
		);
		assert.equal(exact10m.activeMinutes, 12);

		// 10m + 1ms gap crosses cutoff -> split with +2 min reading tail only
		const justOver10m = computeChatActiveTime(
			[
				{ id: "o1", role: "user", content: "Start", timestamp: base },
				{ id: "o2", role: "user", content: "Back", timestamp: base + 10 * min + 1 },
			],
			4,
		);
		assert.equal(justOver10m.activeMinutes, 2);

		// 11-min gap is split/excluded: block1 (4 + 2 tail) + block2 (5 + 2 final assistant tail) = 13 min (not 22)
		const gap11m = computeChatActiveTime(
			[
				{ id: "g1", role: "user", content: "Q1", timestamp: base },
				{ id: "g2", role: "assistant", content: [], timestamp: base + 4 * min },
				{ id: "g3", role: "user", content: "Q2", timestamp: base + 15 * min }, // 11-min gap
				{ id: "g4", role: "assistant", content: [], timestamp: base + 20 * min }, // +5 min
			],
			4,
		);
		assert.equal(gap11m.activeMinutes, 13);

		// 14-min gap is split/excluded: block1 (3 + 2 tail) + block2 (4, ends on user) = 9 min (not 21)
		const gap14m = computeChatActiveTime(
			[
				{ id: "h1", role: "user", content: "Q1", timestamp: base },
				{ id: "h2", role: "assistant", content: [], timestamp: base + 3 * min },
				{ id: "h3", role: "user", content: "Q2", timestamp: base + 17 * min }, // 14-min gap
				{ id: "h4", role: "user", content: "Q3", timestamp: base + 21 * min }, // +4 min
			],
			4,
		);
		assert.equal(gap14m.activeMinutes, 9);
	});

	it("SessionTelemetryCache v2 invalidates stale v1 cached durations and recomputes with 10-min cutoff", async () => {
		const dir = makeTempDir();
		const cachePath = path.join(dir, "session-telemetry-cache.json");
		const baseTs = new Date(2026, 5, 10, 10, 0, 0).getTime();
		const min = 60_000;

		// Pre-seed a stale v1 cache entry computed under the old 15-min cutoff (activeMinutes: 22)
		fs.writeFileSync(
			cachePath,
			JSON.stringify({
				version: 1,
				dayStartHour: 4,
				entries: {
					"chat-v1": {
						chatId: "chat-v1",
						updatedAt: "2026-06-10T10:20:00.000Z",
						messageCount: 4,
						activeMinutes: 22,
						minutesByDay: { "2026-06-10": 22 },
						lastActiveDay: "2026-06-10",
					},
				},
			}),
			"utf8",
		);

		const sessions: ChatListItem[] = [
			{
				id: "chat-v1",
				title: "Legacy cached session",
				createdAt: "2026-06-10T10:00:00.000Z",
				updatedAt: "2026-06-10T10:20:00.000Z",
				kind: "teach",
				messageCount: 4,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];

		let fetchCount = 0;
		const getSession = (id: string): ChatRecord | null => {
			fetchCount += 1;
			if (id !== "chat-v1") return null;
			return {
				id,
				title: "Legacy cached session",
				kind: "teach",
				createdAt: "2026-06-10T10:00:00.000Z",
				updatedAt: "2026-06-10T10:20:00.000Z",
				messages: [
					{ id: "m1", role: "user", content: "Q1", timestamp: baseTs },
					{ id: "m2", role: "assistant", content: [], timestamp: baseTs + 4 * min },
					{ id: "m3", role: "user", content: "Q2", timestamp: baseTs + 15 * min }, // 11-min gap
					{ id: "m4", role: "assistant", content: [], timestamp: baseTs + 20 * min },
				],
			} as unknown as ChatRecord;
		};

		const cache = new SessionTelemetryCache(dir);
		try {
			const relevant = new Set(["chat-v1"]);
			const first = cache.getSnapshot(sessions, relevant, getSession, "2026-06-15", 4);
			assert.equal(first.entries.has("chat-v1"), false, "stale v1 cache entry must be discarded");
			assert.equal(first.hydrating, true);
			assert.equal(first.missingCount, 1);

			await cache.waitForHydration();
			assert.equal(fetchCount, 1);

			const hydrated = cache.getSnapshot(sessions, relevant, getSession, "2026-06-15", 4);
			assert.equal(hydrated.hydrating, false);
			assert.equal(hydrated.entries.get("chat-v1")?.activeMinutes, 13);

			cache.flushSync();
			const persisted = JSON.parse(fs.readFileSync(cachePath, "utf8")) as {
				version: number;
				entries: Record<string, { activeMinutes: number }>;
			};
			assert.equal(persisted.version, TELEMETRY_CACHE_VERSION);
			assert.equal(persisted.entries["chat-v1"]?.activeMinutes, 13);
		} finally {
			cache.dispose();
		}

		// Reloading a v2 cache must hit without calling getSession
		const reloaded = new SessionTelemetryCache(dir);
		try {
			let reloadFetches = 0;
			const snap = reloaded.getSnapshot(
				sessions,
				new Set(["chat-v1"]),
				() => {
					reloadFetches += 1;
					return null;
				},
				"2026-06-15",
				4,
			);
			assert.equal(snap.hydrating, false);
			assert.equal(snap.missingCount, 0);
			assert.equal(snap.entries.get("chat-v1")?.activeMinutes, 13);
			assert.equal(reloadFetches, 0);
		} finally {
			reloaded.dispose();
		}
	});

	it("v4.6.1 D2 / EARS-01..02: computeCourseMinutesPerTEU per-course Bayes [15,180] és 5..480 szűrés", () => {
		// m = 0 (üres vagy tartományon kívüli/nem-véges elemek) -> 45 prior
		assert.equal(computeCourseMinutesPerTEU([]), 45);
		assert.equal(computeCourseMinutesPerTEU([0, 4, 4.99, 480.01, 600, Number.NaN, Number.POSITIVE_INFINITY, -20]), 45);

		// Bayes kontroll (m = 5, med = 75 -> (5*45 + 5*75) / 10 = 60)
		assert.equal(computeCourseMinutesPerTEU([75, 75, 75, 75, 75]), 60);

		// D2: Fizika (8 × 160p) -> 115.77; Történelem (3 × 25p) -> 37.5
		assert.equal(computeCourseMinutesPerTEU(Array.from({ length: 8 }, () => 160)), 115.77);
		assert.equal(computeCourseMinutesPerTEU([25, 25, 25]), 37.5);

		// Alsó és felső clamp [15, 180]
		assert.equal(computeCourseMinutesPerTEU(Array.from({ length: 60 }, () => 5)), 15);
		assert.equal(computeCourseMinutesPerTEU(Array.from({ length: 60 }, () => 480)), 180);

		// computeUserPaceCalibration delegál computeCourseMinutesPerTEU-ra
		const cal = computeUserPaceCalibration({
			dailyActiveMinutes: new Map([["2026-06-14", 120]]),
			completedTopicMinutes: [75, 75, 75, 75, 75],
			todayIso: "2026-06-15",
		});
		assert.equal(cal.minutesPerTEU, 60);
		assert.equal(cal.completedTopicsCount, 5);
	});

	it("v4.7.1 D7-telemetry (H5 + W3): computeChatActiveTime records spansByDay and cache rejects corrupt spansByDay tuples", async () => {
		const base = new Date(2026, 5, 15, 10, 0, 0).getTime();
		const min = 60_000;
		const msgs = [
			{ id: "m1", role: "user", content: "A", timestamp: base },
			{ id: "m2", role: "assistant", content: [], timestamp: base + 4 * min },
			{ id: "m3", role: "user", content: "B", timestamp: base + 8 * min },
		];
		const res = computeChatActiveTime(msgs, 4) as {
			activeMinutes: number;
			minutesByDay: Record<string, number>;
			spansByDay?: Record<string, Array<[number, number]>>;
			lastActiveDay: string | null;
		};
		assert.equal(res.activeMinutes, 8);
		assert.ok(res.spansByDay && Array.isArray(res.spansByDay["2026-06-15"]), "computeChatActiveTime must return spansByDay");
		assert.deepEqual(res.spansByDay["2026-06-15"], [[base, base + 8 * min]]);

		// W3: SessionTelemetryCache.ensureLoaded must strictly validate loaded spansByDay tuples
		const dir = makeTempDir();
		const cachePath = path.join(dir, "session-telemetry-cache.json");
		fs.writeFileSync(
			cachePath,
			JSON.stringify({
				version: TELEMETRY_CACHE_VERSION,
				dayStartHour: 4,
				entries: {
					"chat-dirty": {
						chatId: "chat-dirty",
						updatedAt: "2026-06-15T10:20:00.000Z",
						messageCount: 3,
						activeMinutes: 8,
						minutesByDay: { "2026-06-15": 8 },
						spansByDay: {
							"2026-06-15": [
								[base, base + 8 * min],
								[base + 5 * min, base + 2 * min], // invalid: end <= start
								["bad", base + 10 * min], // invalid: non-number
								[base, null], // invalid: null
								[base], // invalid: wrong length
							],
						},
						lastActiveDay: "2026-06-15",
					},
				},
			}),
			"utf8",
		);
		const cache = new SessionTelemetryCache(dir);
		try {
			const snap = cache.getSnapshot(
				[
					{
						id: "chat-dirty",
						title: "Dirty",
						createdAt: "2026-06-15T10:00:00.000Z",
						updatedAt: "2026-06-15T10:20:00.000Z",
						messageCount: 3,
						kind: "practice",
						phase: "teach",
						pendingQuestion: false,
						pendingProblem: false,
						busy: false,
						compacting: false,
					},
				],
				new Set(["chat-dirty"]),
				() => null,
				"2026-06-15",
				4,
			);
			const entry = snap.entries.get("chat-dirty") as
				| { spansByDay?: Record<string, Array<[number, number]>> }
				| undefined;
			assert.ok(entry?.spansByDay, "Valid tuple must be retained");
			assert.deepEqual(
				entry.spansByDay["2026-06-15"],
				[[base, base + 8 * min]],
				"W3: corrupt tuples must be dropped on load",
			);
		} finally {
			cache.dispose();
		}

		// W3: Mixed legacy (no spansByDay) + new (spansByDay) entries union new spans + add legacy, capped at 480 min/day
		const mixedDaily = aggregateDailyActiveMinutes([
			{
				minutesByDay: { "2026-06-15": 8 },
				spansByDay: { "2026-06-15": [[base, base + 8 * min]] },
			},
			{
				minutesByDay: { "2026-06-15": 8 },
				spansByDay: { "2026-06-15": [[base + 4 * min, base + 12 * min]] },
			},
			{
				// Legacy entry without spansByDay
				minutesByDay: { "2026-06-15": 10, "2026-06-14": 500 },
			},
		]);
		assert.equal(mixedDaily.get("2026-06-15"), 22, "Unioned spans (12m) + legacy (10m) = 22m");
		assert.equal(mixedDaily.get("2026-06-14"), 480, "Per-day total must be capped at MAX_DAILY_ACTIVE_MINUTES (480)");

		const unionTopicMins = unionChatActiveMinutes([
			{
				activeMinutes: 8,
				minutesByDay: { "2026-06-15": 8 },
				spansByDay: { "2026-06-15": [[base, base + 8 * min]] },
			},
			{
				activeMinutes: 8,
				minutesByDay: { "2026-06-15": 8 },
				spansByDay: { "2026-06-15": [[base + 4 * min, base + 12 * min]] },
			},
		]);
		assert.equal(unionTopicMins, 12, "unionChatActiveMinutes must union concurrent spans (12m, never 16m)");
	});

	it("v4.10.5: hasRealTeachEngagement distinguishes launch-only/aborted Teach chats from genuinely engaged sessions", () => {
		const ts = new Date(2026, 5, 10, 10, 0, 0).getTime();

		// Empty / null record -> false
		assert.equal(hasRealTeachEngagement(null), false);
		assert.equal(hasRealTeachEngagement({ messages: [] } as unknown as ChatRecord), false);

		// Launch-only aborted Normal Teach (probe + list_sessions + list_propositions + exam_planner_get_context + probe_done + plan_init + plan-block, 0 replies) -> false
		assert.equal(
			hasRealTeachEngagement({
				messages: [
					{ id: "m0", role: "custom", customType: "graph-context", content: "ctx", display: true, details: {}, timestamp: ts },
					{ id: "m1", role: "user", content: "Vizsgafelkészülés — Fizika\nTéma: Mechanika", timestamp: ts + 1000 },
					{ id: "m2", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "exam_planner_get_context", arguments: {} }], timestamp: ts + 2000 },
					{ id: "m3", role: "toolResult", toolCallId: "c1", toolName: "exam_planner_get_context", content: [{ type: "text", text: "{}" }], isError: false, timestamp: ts + 3000 },
					{ id: "m4", role: "toolResult", toolCallId: "c2", toolName: "list_sessions", content: [{ type: "text", text: "[]" }], isError: false, timestamp: ts + 4000 },
					{ id: "m5", role: "toolResult", toolCallId: "c3", toolName: "list_propositions", content: [{ type: "text", text: "[]" }], isError: false, timestamp: ts + 5000 },
					{ id: "m6", role: "toolResult", toolCallId: "c4", toolName: "probe", content: [{ type: "text", text: "{}" }], isError: false, timestamp: ts + 6000 },
					{ id: "m7", role: "toolResult", toolCallId: "c5", toolName: "probe_done", content: [{ type: "text", text: "ok" }], isError: false, timestamp: ts + 7000 },
					{ id: "m8", role: "custom", customType: "probe-handoff", content: "handoff", display: true, details: {}, timestamp: ts + 8000 },
					{ id: "m9", role: "toolResult", toolCallId: "c6", toolName: "plan_init", content: [{ type: "text", text: '{"ok":true}' }], isError: false, timestamp: ts + 9000 },
					{ id: "m10", role: "custom", customType: "plan-block", content: "", display: true, details: {}, timestamp: ts + 10000 },
					{ id: "m11", role: "assistant", content: [{ type: "text", text: "Mehetünk így?" }], timestamp: ts + 11000 },
				],
			} as unknown as ChatRecord),
			false,
		);

		// Launch-only aborted Sprint Teach (probe-skipped + plan_init + plan-block) -> false
		assert.equal(
			hasRealTeachEngagement({
				messages: [
					{ id: "s1", role: "user", content: "Vizsgafelkészülés — Algoritmusok", timestamp: ts },
					{ id: "s2", role: "custom", customType: "probe-skipped", content: "Skip", display: true, details: { atStart: true }, timestamp: ts + 500 },
					{ id: "s3", role: "toolResult", toolCallId: "p1", toolName: "plan_init", content: [{ type: "text", text: '{"ok":true}' }], isError: false, timestamp: ts + 2000 },
					{ id: "s4", role: "custom", customType: "plan-block", content: "", display: true, details: {}, timestamp: ts + 2500 },
				],
			} as unknown as ChatRecord),
			false,
		);

		// Failed/dismissed/interrupted quiz or explain toolResult does NOT count as engagement -> false
		assert.equal(
			hasRealTeachEngagement({
				messages: [
					{ id: "f1", role: "user", content: "Launch prompt", timestamp: ts },
					{ id: "f2", role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [{ type: "text", text: "invalid nodeId" }], isError: true, timestamp: ts + 2000 },
					{ id: "f3", role: "toolResult", toolCallId: "q2", toolName: "explain", content: [{ type: "text", text: "dismissed" }], details: { dismissed: true }, isError: false, timestamp: ts + 3000 },
					{ id: "f4", role: "toolResult", toolCallId: "q3", toolName: "quiz", content: [{ type: "text", text: "The question was interrupted — the learner never answered; continue without holding a result for it." }], isError: false, timestamp: ts + 4000 },
				],
			} as unknown as ChatRecord),
			false,
		);

		// Learner sent at least 1 follow-up user reply (userMessageCount >= 2) -> true
		assert.equal(
			hasRealTeachEngagement({
				messages: [
					{ id: "u1", role: "user", content: "Launch prompt", timestamp: ts },
					{ id: "u2", role: "assistant", content: [{ type: "text", text: "Plan ready." }], timestamp: ts + 2000 },
					{ id: "u3", role: "user", content: "Mehetünk!", timestamp: ts + 5000 },
				],
			} as unknown as ChatRecord),
			true,
		);

		// Learner answered Teach quiz check (even with only 1 user message) -> true
		assert.equal(
			hasRealTeachEngagement({
				messages: [
					{ id: "q1", role: "user", content: "Launch prompt", timestamp: ts },
					{
						id: "q2",
						role: "toolResult",
						toolCallId: "tc-quiz",
						toolName: "quiz",
						content: [{ type: "text", text: '{"answers":["a"]}' }],
						details: { kind: "quiz", questionText: "Q?", dontKnow: false, answers: ["a"], answeredAt: "2026-06-10T10:01:00.000Z" },
						isError: false,
						timestamp: ts + 5000,
					},
				],
			} as unknown as ChatRecord),
			true,
		);

		// Learner answered Teach explain check (even with only 1 user message) -> true
		assert.equal(
			hasRealTeachEngagement({
				messages: [
					{ id: "ex1", role: "user", content: "Launch prompt", timestamp: ts },
					{
						id: "ex2",
						role: "toolResult",
						toolCallId: "tc-explain",
						toolName: "explain",
						content: [{ type: "text", text: '{"answers":["válasz"]}' }],
						details: { kind: "explain", questionText: "Explain?", dontKnow: false, answers: ["válasz"], answeredAt: "2026-06-10T10:01:00.000Z" },
						isError: false,
						timestamp: ts + 5000,
					},
				],
			} as unknown as ChatRecord),
			true,
		);

		// Plugin teaching question answered -> true; cancelled/dismissed/error plugin question -> false
		assert.equal(
			hasRealTeachEngagement({
				messages: [
					{ id: "pq1", role: "user", content: "Launch prompt", timestamp: ts },
					{
						id: "pq2",
						role: "toolResult",
						toolCallId: "tc-pq",
						toolName: "custom_plugin_teach_check",
						content: [{ type: "text", text: '{"answer":"ok"}' }],
						details: { kind: "plugin-question", questionId: "q-1", pluginId: "demo-plugin", typeId: "check", contractVersion: 1, answer: "ok", answeredAt: "2026-06-10T10:01:00.000Z" },
						isError: false,
						timestamp: ts + 5000,
					},
				],
			} as unknown as ChatRecord),
			true,
		);
		assert.equal(
			hasRealTeachEngagement({
				messages: [
					{ id: "pqc1", role: "user", content: "Launch prompt", timestamp: ts },
					{
						id: "pqc2",
						role: "toolResult",
						toolCallId: "tc-pqc",
						toolName: "custom_plugin_teach_check",
						content: [{ type: "text", text: "cancelled" }],
						details: { kind: "plugin-question-cancelled", questionId: "q-2" },
						isError: false,
						timestamp: ts + 5000,
					},
					{
						id: "pqc3",
						role: "toolResult",
						toolCallId: "tc-pqd",
						toolName: "custom_plugin_teach_check",
						content: [{ type: "text", text: "dismissed" }],
						details: { kind: "plugin-question", dismissed: true },
						isError: false,
						timestamp: ts + 6000,
					},
					{
						id: "pqc4",
						role: "toolResult",
						toolCallId: "tc-pqe",
						toolName: "custom_plugin_teach_check",
						content: [{ type: "text", text: "err" }],
						details: { kind: "plugin-question" },
						isError: true,
						timestamp: ts + 7000,
					},
				],
			} as unknown as ChatRecord),
			false,
		);
	});

	it("v4.10.5: SessionTelemetryCache v3 caches hasTeachEngagement O(1), invalidates v2, and fails open for null/stale/out-of-window chats", async () => {
		assert.equal(TELEMETRY_CACHE_VERSION, 3);
		const dir = makeTempDir();
		const cachePath = path.join(dir, "session-telemetry-cache.json");
		const baseTs = new Date(2026, 5, 14, 10, 0, 0).getTime();

		// Pre-seed stale v2 cache file -> must be invalidated on load
		fs.writeFileSync(
			cachePath,
			JSON.stringify({
				version: 2,
				dayStartHour: 4,
				entries: {
					"chat-aborted": {
						chatId: "chat-aborted",
						updatedAt: "2026-06-14T10:01:00.000Z",
						messageCount: 3,
						activeMinutes: 3,
						minutesByDay: { "2026-06-14": 3 },
						lastActiveDay: "2026-06-14",
					},
				},
			}),
			"utf8",
		);

		const makeItem = (id: string, updatedAt: string, messageCount: number): ChatListItem => ({
			id,
			title: id,
			createdAt: updatedAt,
			updatedAt,
			kind: "teach",
			messageCount,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		});

		const sessions: ChatListItem[] = [
			makeItem("chat-aborted", "2026-06-14T10:01:00.000Z", 3),
			makeItem("chat-engaged", "2026-06-14T10:05:00.000Z", 4),
			makeItem("chat-unreadable", "2026-06-14T10:02:00.000Z", 2),
			makeItem("chat-old-45d", "2026-04-20T10:00:00.000Z", 2),
		];
		const relevant = new Set(sessions.map((s) => s.id));

		const getSession = (id: string): ChatRecord | null => {
			if (id === "chat-aborted") {
				return {
					id,
					title: id,
					kind: "teach",
					createdAt: "2026-06-14T10:00:00.000Z",
					updatedAt: "2026-06-14T10:01:00.000Z",
					messages: [
						{ id: "m1", role: "user", content: "Launch", timestamp: baseTs },
						{ id: "m2", role: "toolResult", toolCallId: "p1", toolName: "plan_init", content: [{ type: "text", text: "{}" }], isError: false, timestamp: baseTs + 30_000 },
						{ id: "m3", role: "assistant", content: [{ type: "text", text: "Plan ready" }], timestamp: baseTs + 60_000 },
					],
				} as unknown as ChatRecord;
			}
			if (id === "chat-engaged") {
				return {
					id,
					title: id,
					kind: "teach",
					createdAt: "2026-06-14T10:00:00.000Z",
					updatedAt: "2026-06-14T10:05:00.000Z",
					messages: [
						{ id: "e1", role: "user", content: "Launch", timestamp: baseTs },
						{ id: "e2", role: "assistant", content: [{ type: "text", text: "Plan ready" }], timestamp: baseTs + 60_000 },
						{ id: "e3", role: "user", content: "Mehet", timestamp: baseTs + 120_000 },
						{ id: "e4", role: "assistant", content: [{ type: "text", text: "Lesson" }], timestamp: baseTs + 300_000 },
					],
				} as unknown as ChatRecord;
			}
			return null;
		};

		const cache = new SessionTelemetryCache(dir);
		try {
			const before = cache.getSnapshot(sessions, relevant, getSession, "2026-06-15", 4);
			assert.equal(before.teachEngagementByChatId.size, 0, "Stale v2 cache discarded; unhydrated chats omitted (fail-open)");
			assert.equal(before.missingCount, 3, "Only chats inside 30-day window hydrate");

			await cache.waitForHydration();
			const after = cache.getSnapshot(sessions, relevant, getSession, "2026-06-15", 4);
			assert.equal(after.hydrating, false);
			assert.equal(after.teachEngagementByChatId.get("chat-aborted"), false);
			assert.equal(after.teachEngagementByChatId.get("chat-engaged"), true);
			assert.equal(after.teachEngagementByChatId.has("chat-unreadable"), false, "Null/unreadable getSession must omit engagement (fail-open)");
			assert.equal(after.teachEngagementByChatId.has("chat-old-45d"), false, "Chats older than 30d window must be omitted (fail-open)");

			// Stale session (messageCount grew) must NOT expose stale false before re-hydration
			const grownSessions = sessions.map((s) =>
				s.id === "chat-aborted" ? { ...s, messageCount: 5, updatedAt: "2026-06-14T10:06:00.000Z" } : s,
			);
			const staleSnap = cache.getSnapshot(grownSessions, relevant, getSession, "2026-06-15", 4);
			assert.equal(
				staleSnap.teachEngagementByChatId.has("chat-aborted"),
				false,
				"Stale cache entry must fail open while re-hydrating",
			);
			await cache.waitForHydration();

			// Restore original list and persist v3 cache -> reload must hit O(1) with 0 getSession calls
			cache.getSnapshot(sessions, relevant, getSession, "2026-06-15", 4);
			await cache.waitForHydration();
			cache.flushSync();
		} finally {
			cache.dispose();
		}

		const reloaded = new SessionTelemetryCache(dir);
		try {
			let fetches = 0;
			const snap = reloaded.getSnapshot(
				sessions,
				relevant,
				() => {
					fetches += 1;
					return null;
				},
				"2026-06-15",
				4,
			);
			assert.equal(fetches, 0);
			assert.equal(snap.missingCount, 0);
			assert.equal(snap.teachEngagementByChatId.get("chat-aborted"), false);
			assert.equal(snap.teachEngagementByChatId.get("chat-engaged"), true);
			assert.equal(snap.teachEngagementByChatId.has("chat-unreadable"), false);
		} finally {
			reloaded.dispose();
		}
	});
});
