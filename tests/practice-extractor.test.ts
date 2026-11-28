import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ChatListItem, ChatRecord } from "learnharness-plugin-api";
import {
	PracticeDigestCache,
	aggregateDailyRatings,
	extractChatPracticeDigests,
	getOpenRetestDigests,
} from "../src/practice-extractor.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-planner-practice-ext-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function makeProblemAndConcludePair(opts: {
	poseId: string;
	concludeId: string;
	timestamp: number;
	mode?: string;
	outcome: "solved" | "solvedWithHints" | "movedOn" | "surrendered" | "dismissed";
	rung: "R0" | "R1" | "R2" | "R3" | "R4" | "R5" | null;
	missClass: "cue" | "discrimination" | "execution" | "careless" | "structural" | null;
	retest: boolean;
	verdict?: string;
	isError?: boolean;
}) {
	return [
		{
			id: `msg_pose_${opts.poseId}`,
			role: "assistant",
			timestamp: opts.timestamp - 1000,
			content: [
				{
					type: "toolCall",
					id: opts.poseId,
					name: "problem",
					arguments: { statement: "Feladat", mode: opts.mode ?? "recall" },
				},
			],
		},
		{
			id: `msg_pose_res_${opts.poseId}`,
			role: "toolResult",
			toolCallId: opts.poseId,
			toolName: "problem",
			isError: false,
			timestamp: opts.timestamp - 900,
			content: [{ type: "text", text: "ok" }],
		},
		{
			id: `msg_conc_${opts.concludeId}`,
			role: "assistant",
			timestamp: opts.timestamp,
			content: [
				{
					type: "toolCall",
					id: opts.concludeId,
					name: "conclude",
					arguments: {
						outcome: opts.outcome,
						verdict: opts.verdict ?? "Értékelés",
						rung: opts.rung,
						missClass: opts.missClass,
						retest: opts.retest,
					},
				},
			],
		},
		{
			id: `msg_conc_res_${opts.concludeId}`,
			role: "toolResult",
			toolCallId: opts.concludeId,
			toolName: "conclude",
			isError: opts.isError ?? false,
			timestamp: opts.timestamp,
			content: [{ type: "text", text: "concluded" }],
		},
	];
}

describe("EARS-02: Practice conclude kinyerés, retest szabályok, napi rating fold & O(1) PracticeDigestCache", () => {
	it("kizárja az isError:true és dismissed conclude-okat; kinyeri a mode mezőt a megelőző problem hívásból", () => {
		const ts = new Date(2026, 5, 1, 14, 0, 0).getTime();
		const messages = [
			...makeProblemAndConcludePair({
				poseId: "p1",
				concludeId: "c1",
				timestamp: ts,
				mode: "discrimination",
				outcome: "solved",
				rung: null,
				missClass: null,
				retest: false,
				verdict: "Pontos megkülönböztetés.",
			}),
			...makeProblemAndConcludePair({
				poseId: "p2",
				concludeId: "c2",
				timestamp: ts + 60_000,
				mode: "recall",
				outcome: "surrendered",
				rung: "R4",
				missClass: "structural",
				retest: true,
				isError: true, // Hibás toolResult -> ignorálva!
			}),
			...makeProblemAndConcludePair({
				poseId: "p3",
				concludeId: "c3",
				timestamp: ts + 120_000,
				mode: "recall",
				outcome: "dismissed", // Dismissed -> ignorálva!
				rung: null,
				missClass: null,
				retest: false,
			}),
		];

		const digests = extractChatPracticeDigests("chat-p1", messages, 4);
		assert.equal(digests.length, 1);
		assert.equal(digests[0]!.concludeCallId, "c1");
		assert.equal(digests[0]!.mode, "discrimination");
		assert.equal(digests[0]!.outcome, "solved");
		assert.equal(digests[0]!.studyDay, "2026-06-01");
	});

	it("retest szabályok: feloldatlan retest bukáson -> 1 (Again), feloldatlan retest solvedWithHints R0-R2 -> 2 (Hard), Easy csak szigorú feltétellel", () => {
		const ts = new Date(2026, 5, 1, 15, 0, 0).getTime();

		// 1. Feloldatlan retest bukáson -> rating 1
		const failRetest = extractChatPracticeDigests(
			"chat-fail",
			makeProblemAndConcludePair({
				poseId: "p1",
				concludeId: "c1",
				timestamp: ts,
				outcome: "surrendered",
				rung: "R3",
				missClass: "structural",
				retest: true,
			}),
			4,
		);
		assert.equal(aggregateDailyRatings(failRetest, false)[0]!.rating, 1);
		assert.equal(getOpenRetestDigests(failRetest).length, 1);

		// 2. Feloldatlan retest solvedWithHints (R1) -> max rating 2 (Hard), NEM 1 (Again)!
		const hintRetest = extractChatPracticeDigests(
			"chat-hint",
			makeProblemAndConcludePair({
				poseId: "p1",
				concludeId: "c1",
				timestamp: ts,
				outcome: "solvedWithHints",
				rung: "R1",
				missClass: "cue",
				retest: true,
			}),
			4,
		);
		assert.equal(aggregateDailyRatings(hintRetest, false)[0]!.rating, 2);
		assert.equal(getOpenRetestDigests(hintRetest).length, 1);

		// 3. Későbbi CLEAN ugyanabban a chatben feloldja a retest-et (1 fail + 2 clean -> 33% fail -> rating 2 Hard!)
		const resolvedFail = extractChatPracticeDigests(
			"chat-res",
			[
				...makeProblemAndConcludePair({
					poseId: "p1",
					concludeId: "c1",
					timestamp: ts,
					outcome: "movedOn",
					rung: "R3",
					missClass: "structural",
					retest: true,
				}),
				...makeProblemAndConcludePair({
					poseId: "p2",
					concludeId: "c2",
					timestamp: ts + 60_000,
					outcome: "solved",
					rung: null,
					missClass: null,
					retest: false,
				}),
				...makeProblemAndConcludePair({
					poseId: "p3",
					concludeId: "c3",
					timestamp: ts + 120_000,
					outcome: "solved",
					rung: null,
					missClass: null,
					retest: false,
				}),
			],
			4,
		);
		assert.equal(aggregateDailyRatings(resolvedFail, false)[0]!.rating, 2);
		assert.equal(getOpenRetestDigests(resolvedFail).length, 0);

		// 4. Easy (4): N>=2, minden solved (rung:null, missClass:null, retest:false), min 1 discrimination/composition, 0 aktív hiba
		const easyDigests = extractChatPracticeDigests(
			"chat-easy",
			[
				...makeProblemAndConcludePair({
					poseId: "p1",
					concludeId: "c1",
					timestamp: ts,
					mode: "recall",
					outcome: "solved",
					rung: null,
					missClass: null,
					retest: false,
				}),
				...makeProblemAndConcludePair({
					poseId: "p2",
					concludeId: "c2",
					timestamp: ts + 60_000,
					mode: "composition",
					outcome: "solved",
					rung: null,
					missClass: null,
					retest: false,
				}),
			],
			4,
		);
		assert.equal(aggregateDailyRatings(easyDigests, false)[0]!.rating, 4);
		// Aktív hiba blokkolja Easy-t -> 3 (Good)
		assert.equal(aggregateDailyRatings(easyDigests, true)[0]!.rating, 3);
	});

	it("O(1) PracticeDigestCache: 85 vegyes chatből csak releváns practice chatekre hív getSession-t; cache hit=0, 1 frissült chat=1 hívás; sérült cache csendben újragenerál", () => {
		const dir = makeTempDir();
		const ts = new Date(2026, 5, 1, 12, 0, 0).getTime();

		const sessions: ChatListItem[] = [];
		const records = new Map<string, ChatRecord>();
		const relevantIds = new Set<string>();

		// 60 Teach chat (ebből 30 releváns -> SOHA nem szabad getSession-t hívni rájuk!)
		for (let i = 0; i < 60; i += 1) {
			const id = `teach-${i}`;
			if (i < 30) relevantIds.add(id);
			sessions.push({
				id,
				title: `Tanulás ${i}`,
				createdAt: "2026-06-01T10:00:00.000Z",
				updatedAt: "2026-06-01T11:00:00.000Z",
				kind: "teach",
				messageCount: 10,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			});
		}
		// 20 irreleváns Practice chat -> SOHA nem szabad getSession-t hívni rájuk!
		for (let i = 0; i < 20; i += 1) {
			sessions.push({
				id: `prac-irrel-${i}`,
				title: `Irreleváns gyakorlás ${i}`,
				createdAt: "2026-06-01T10:00:00.000Z",
				updatedAt: "2026-06-01T11:00:00.000Z",
				kind: "practice",
				messageCount: 6,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			});
		}
		// 5 releváns Practice chat
		for (let i = 0; i < 5; i += 1) {
			const id = `prac-rel-${i}`;
			relevantIds.add(id);
			sessions.push({
				id,
				title: `Releváns gyakorlás ${i}`,
				createdAt: "2026-06-01T10:00:00.000Z",
				updatedAt: "2026-06-01T12:00:00.000Z",
				kind: "practice",
				messageCount: 4,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			});
			records.set(id, {
				id,
				title: `Releváns gyakorlás ${i}`,
				createdAt: "2026-06-01T10:00:00.000Z",
				updatedAt: "2026-06-01T12:00:00.000Z",
				kind: "practice",
				messages: makeProblemAndConcludePair({
					poseId: `p-${i}`,
					concludeId: `c-${i}`,
					timestamp: ts + i * 1000,
					outcome: "solved",
					rung: null,
					missClass: null,
					retest: false,
				}) as unknown as ChatRecord["messages"],
			});
		}

		const getSessionCalls: string[] = [];
		const getSession = (id: string): ChatRecord | null => {
			getSessionCalls.push(id);
			return records.get(id) ?? null;
		};

		const cache = new PracticeDigestCache(dir);
		// 1. Hideg futás: pontosan 5 getSession hívás (csak az 5 releváns practice chat!)
		const res1 = cache.getDigestsForRelevantChats(sessions, relevantIds, getSession, 4);
		assert.equal(getSessionCalls.length, 5);
		assert.ok(getSessionCalls.every((id) => id.startsWith("prac-rel-")));
		assert.equal(res1.get("prac-rel-0")?.length, 1);
		cache.flush();

		// 2. Meleg futás (és újraindított példány a lemezről!): 0 getSession hívás!
		getSessionCalls.length = 0;
		const cache2 = new PracticeDigestCache(dir);
		const res2 = cache2.getDigestsForRelevantChats(sessions, relevantIds, getSession, 4);
		assert.equal(getSessionCalls.length, 0);
		assert.equal(res2.get("prac-rel-0")?.length, 1);

		// 3. Egyetlen chat frissül -> pontosan 1 getSession hívás!
		const updatedTarget = sessions.find((s) => s.id === "prac-rel-2")!;
		updatedTarget.updatedAt = "2026-06-01T13:00:00.000Z";
		updatedTarget.messageCount = 8;
		const res3 = cache2.getDigestsForRelevantChats(sessions, relevantIds, getSession, 4);
		assert.deepEqual(getSessionCalls, ["prac-rel-2"]);
		assert.equal(res3.get("prac-rel-2")?.length, 1);

		// 4. Sérült cache fájl -> csendes újragenerálás, 0 kivétel
		fs.writeFileSync(path.join(dir, "practice-digest-cache.json"), "{corrupt-cache", "utf8");
		getSessionCalls.length = 0;
		const cache3 = new PracticeDigestCache(dir);
		const res4 = cache3.getDigestsForRelevantChats(sessions, relevantIds, getSession, 4);
		assert.equal(getSessionCalls.length, 5);
		assert.equal(res4.get("prac-rel-0")?.length, 1);
		cache.dispose();
		cache2.dispose();
		cache3.dispose();
	});
});
