import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ChatListItem, ChatRecord } from "learnharness-plugin-api";
import {
	SessionTelemetryCache,
	computeChatActiveTime,
	computeEffectiveDailyCapacityTEU,
	computeRemainingWorkTEU,
	computeTopicStuckness,
	computeUserPaceCalibration,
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
});
