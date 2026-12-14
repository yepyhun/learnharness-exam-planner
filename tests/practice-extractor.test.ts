import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ChatListItem, ChatRecord } from "learnharness-plugin-api";
import { classifyProblemDigest as classifyProblemDigestFsrs } from "../src/fsrs-practice.ts";
import {
	PRACTICE_DIGEST_CACHE_VERSION,
	PracticeDigestCache,
	aggregateDailyRatings,
	classifyProblemDigest,
	extractChatPracticeDigests,
	getOpenRetestDigests,
	requiredProvenTargetCount,
	type PracticeProblemDigest,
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

describe("Target provenance extraction, target-aware retest resolution, and PracticeDigestCache v3", () => {
	function makeTargetedTurn(opts: {
		poseId: string;
		poseName?: string;
		poseTargets?: unknown;
		mode?: string;
		concludeId: string;
		timestamp: number;
		outcome: "solved" | "solvedWithHints" | "movedOn" | "surrendered" | "dismissed";
		rung?: "R0" | "R1" | "R2" | "R3" | "R4" | "R5" | null;
		missClass?: "cue" | "discrimination" | "execution" | "careless" | "structural" | null;
		retest?: boolean;
		preConcludeToolCalls?: Array<{ id: string; name: string; arguments?: Record<string, unknown>; isError?: boolean; omitResult?: boolean }>;
		siblingBeforeConclude?: Array<{ id: string; name: string; arguments?: Record<string, unknown>; isError?: boolean; omitResult?: boolean }>;
		siblingAfterConclude?: Array<{ id: string; name: string; arguments?: Record<string, unknown>; isError?: boolean; omitResult?: boolean }>;
		followUpToolCalls?: Array<{ id: string; name: string; arguments?: Record<string, unknown>; isError?: boolean; omitResult?: boolean }>;
	}): unknown[] {
		const msgs: unknown[] = [];
		const poseArgs: Record<string, unknown> = { statement: "Solve the item.", modelSolution: "Model solution." };
		if (opts.mode !== undefined) poseArgs.mode = opts.mode;
		if (opts.poseTargets !== undefined) poseArgs.target = opts.poseTargets;

		msgs.push({
			id: `msg_pose_${opts.poseId}`,
			role: "assistant",
			timestamp: opts.timestamp - 3000,
			content: [
				{
					type: "toolCall",
					id: opts.poseId,
					name: opts.poseName ?? "problem",
					arguments: poseArgs,
				},
			],
		});
		msgs.push({
			id: `msg_pose_res_${opts.poseId}`,
			role: "toolResult",
			toolCallId: opts.poseId,
			toolName: opts.poseName ?? "problem",
			isError: false,
			timestamp: opts.timestamp - 2900,
			content: [{ type: "text", text: "ok" }],
		});

		const pushExtraCalls = (
			calls: Array<{ id: string; name: string; arguments?: Record<string, unknown>; isError?: boolean; omitResult?: boolean }> | undefined,
			tsOffset: number,
			prefix: string,
		) => {
			if (!calls || calls.length === 0) return;
			msgs.push({
				id: `msg_${prefix}_${opts.concludeId}`,
				role: "assistant",
				timestamp: opts.timestamp + tsOffset,
				content: calls.map((c) => ({
					type: "toolCall",
					id: c.id,
					name: c.name,
					arguments: c.arguments ?? {},
				})),
			});
			for (const c of calls) {
				if (c.omitResult) continue;
				msgs.push({
					id: `msg_${prefix}_res_${c.id}`,
					role: "toolResult",
					toolCallId: c.id,
					toolName: c.name,
					isError: c.isError ?? false,
					timestamp: opts.timestamp + tsOffset + 10,
					content: [{ type: "text", text: c.isError ? "err" : "ok" }],
				});
			}
		};

		pushExtraCalls(opts.preConcludeToolCalls, -1500, "pre");

		const concludeContent: unknown[] = [];
		for (const c of opts.siblingBeforeConclude ?? []) {
			concludeContent.push({ type: "toolCall", id: c.id, name: c.name, arguments: c.arguments ?? {} });
		}
		concludeContent.push({
			type: "toolCall",
			id: opts.concludeId,
			name: "conclude",
			arguments: {
				outcome: opts.outcome,
				verdict: "Assessment",
				rung: opts.rung ?? null,
				missClass: opts.missClass ?? null,
				retest: opts.retest ?? false,
			},
		});
		for (const c of opts.siblingAfterConclude ?? []) {
			concludeContent.push({ type: "toolCall", id: c.id, name: c.name, arguments: c.arguments ?? {} });
		}

		msgs.push({
			id: `msg_conc_${opts.concludeId}`,
			role: "assistant",
			timestamp: opts.timestamp,
			content: concludeContent,
		});
		msgs.push({
			id: `msg_conc_res_${opts.concludeId}`,
			role: "toolResult",
			toolCallId: opts.concludeId,
			toolName: "conclude",
			isError: false,
			timestamp: opts.timestamp,
			content: [{ type: "text", text: "concluded" }],
		});
		for (const c of [...(opts.siblingBeforeConclude ?? []), ...(opts.siblingAfterConclude ?? [])]) {
			if (c.omitResult) continue;
			msgs.push({
				id: `msg_sib_res_${c.id}`,
				role: "toolResult",
				toolCallId: c.id,
				toolName: c.name,
				isError: c.isError ?? false,
				timestamp: opts.timestamp + 5,
				content: [{ type: "text", text: c.isError ? "err" : "ok" }],
			});
		}

		pushExtraCalls(opts.followUpToolCalls, 1000, "post");
		return msgs;
	}

	it("requiredProvenTargetCount computes exact threshold across K=0..10", () => {
		assert.equal(requiredProvenTargetCount(-2), 0);
		assert.equal(requiredProvenTargetCount(0), 0);
		assert.equal(requiredProvenTargetCount(1), 1);
		assert.equal(requiredProvenTargetCount(2), 2);
		assert.equal(requiredProvenTargetCount(3), 2);
		assert.equal(requiredProvenTargetCount(4), 2);
		assert.equal(requiredProvenTargetCount(5), 3);
		assert.equal(requiredProvenTargetCount(9), 5);
		assert.equal(requiredProvenTargetCount(10), 5);
	});

	it("extracts native & plugin pose targets (trimmed, deduped, capped at 64) and relatedToolCallIds (before/sibling/after/followup, non-errored, capped at 16, strict resets)", () => {
		const ts = new Date(2026, 5, 1, 14, 0, 0).getTime();

		// 1. Native pose with 70 targets (deduped + trimmed + capped at 64) + all related call placements
		const rawTargets = ["  t_01  ", "t_02", "t_01", "", "   ", 99, ...Array.from({ length: 70 }, (_, i) => `t_${String(i + 1).padStart(2, "0")}`)];
		const messages1 = [
			...makeTargetedTurn({
				poseId: "pose-1",
				poseTargets: rawTargets,
				mode: "recall",
				concludeId: "conc-1",
				timestamp: ts,
				outcome: "surrendered",
				rung: "R3",
				missClass: "structural",
				retest: true,
				preConcludeToolCalls: [
					{ id: "tc_pre_ok", name: "mistracker_log" },
					{ id: "tc_pre_read", name: "read" },
					{ id: "tc_pre_err", name: "mistracker_log", isError: true },
				],
				siblingBeforeConclude: [
					{ id: "tc_sib_before", name: "record_mistake" },
					{ id: "tc_sib_grep", name: "grep" },
				],
				siblingAfterConclude: [
					{ id: "tc_sib_after_no_res", name: "record_mistake", omitResult: true },
					{ id: "tc_sib_pdf", name: "pdf" },
					{ id: "tc_sib_err", name: "record_mistake", isError: true },
				],
				followUpToolCalls: [
					{ id: "tc_followup_ok", name: "mistracker_log" },
					{ id: "tc_followup_img", name: "show_image" },
					{ id: "tc_followup_dup", name: "mistracker_log" },
				],
			}),
			// 2. Plugin pose (has mode string) resets prior state and extracts its own targets without adding pose to relatedToolCallIds
			...makeTargetedTurn({
				poseId: "pose-plugin-2",
				poseName: "custom_quiz_pose",
				poseTargets: ["  p_alpha ", "p_beta"],
				mode: "discrimination",
				concludeId: "conc-2",
				timestamp: ts + 60_000,
				outcome: "solved",
				rung: null,
				missClass: null,
				retest: false,
			}),
			// 3. Dismissed conclude strictly resets mode/targets/pending/lastDigest so nothing leaks to turn 4
			...makeTargetedTurn({
				poseId: "pose-dismissed",
				poseTargets: ["leaked_target"],
				mode: "composition",
				concludeId: "conc-dismissed",
				timestamp: ts + 120_000,
				outcome: "dismissed",
				preConcludeToolCalls: [{ id: "tc_dismissed_pre", name: "mistracker_log" }],
				siblingAfterConclude: [{ id: "tc_dismissed_after", name: "mistracker_log" }],
			}),
			// 4. Unposed valid conclude after dismissed must have mode:null and omitted targetIds/relatedToolCallIds
			{
				id: "msg_unposed_conc",
				role: "assistant",
				timestamp: ts + 180_000,
				content: [
					{
						type: "toolCall",
						id: "conc-after-dismissed",
						name: "conclude",
						arguments: { outcome: "solved", rung: null, missClass: null, retest: false, verdict: "Clean" },
					},
				],
			},
			{
				id: "msg_unposed_conc_res",
				role: "toolResult",
				toolCallId: "conc-after-dismissed",
				toolName: "conclude",
				isError: false,
				timestamp: ts + 180_000,
				content: [{ type: "text", text: "ok" }],
			},
		];

		const digests = extractChatPracticeDigests("chat-prov-1", messages1, 4);
		assert.equal(digests.length, 3);

		const d1 = digests[0]!;
		assert.equal(d1.concludeCallId, "conc-1");
		assert.equal(d1.targetIds?.length, 64);
		assert.equal(d1.targetIds?.[0], "t_01");
		assert.equal(d1.targetIds?.[63], "t_64");
		assert.deepEqual(d1.relatedToolCallIds, [
			"tc_pre_ok",
			"tc_sib_before",
			"tc_sib_after_no_res",
			"tc_followup_ok",
			"tc_followup_dup",
		]);

		const d2 = digests[1]!;
		assert.equal(d2.concludeCallId, "conc-2");
		assert.equal(d2.mode, "discrimination");
		assert.deepEqual(d2.targetIds, ["p_alpha", "p_beta"]);
		assert.equal("relatedToolCallIds" in d2, false, "Empty relatedToolCallIds must be omitted");

		const d3 = digests[2]!;
		assert.equal(d3.concludeCallId, "conc-after-dismissed");
		assert.equal(d3.mode, null);
		assert.equal("targetIds" in d3, false, "Dismissed conclude targets must never leak");
		assert.equal("relatedToolCallIds" in d3, false, "Dismissed conclude tool calls must never leak");

		// 5. Verify 16-item cap on relatedToolCallIds and timestamp-less conclude reset
		const manyCalls = Array.from({ length: 20 }, (_, i) => ({ id: `tc_cap_${i}`, name: "mistracker_log" }));
		const capMsgs = [
			...makeTargetedTurn({
				poseId: "pose-cap",
				poseTargets: ["p_cap"],
				mode: "recall",
				concludeId: "conc-cap",
				timestamp: ts,
				outcome: "solved",
				siblingBeforeConclude: manyCalls,
			}),
			// Timestamp-less conclude after a posed problem must reset state without leaking
			{
				id: "msg_pose_nots",
				role: "assistant",
				timestamp: ts + 10_000,
				content: [{ type: "toolCall", id: "pose-nots", name: "problem", arguments: { mode: "recall", target: ["leak_nots"] } }],
			},
			{ id: "res_pose_nots", role: "toolResult", toolCallId: "pose-nots", isError: false, timestamp: ts + 10_000 },
			{
				id: "msg_conc_nots",
				role: "assistant",
				content: [{ type: "toolCall", id: "conc-nots", name: "conclude", arguments: { outcome: "solved", retest: false } }],
			},
			{ id: "res_conc_nots", role: "toolResult", toolCallId: "conc-nots", isError: false },
			{
				id: "msg_conc_clean_after_nots",
				role: "assistant",
				timestamp: ts + 20_000,
				content: [{ type: "toolCall", id: "conc-after-nots", name: "conclude", arguments: { outcome: "solved", retest: false } }],
			},
			{ id: "res_conc_clean_after_nots", role: "toolResult", toolCallId: "conc-after-nots", isError: false, timestamp: ts + 20_000 },
		];
		const capDigests = extractChatPracticeDigests("chat-cap", capMsgs, 4);
		assert.equal(capDigests.length, 2);
		assert.equal(capDigests[0]!.relatedToolCallIds?.length, 16);
		assert.equal("targetIds" in capDigests[1]!, false);
		assert.equal(capDigests[1]!.mode, null);
	});

	it("target-aware retest resolution: K=1, K=2, K=9, untagged later CLEAN never resolves tagged retest, legacy untagged still resolves", () => {
		const ts = new Date(2026, 5, 1, 14, 0, 0).getTime();
		const makeDigest = (overrides: Partial<PracticeProblemDigest>): PracticeProblemDigest => ({
			concludeCallId: "c1",
			chatId: "chat-t1",
			timestamp: ts,
			studyDay: "2026-06-01",
			outcome: "solved",
			rung: null,
			missClass: null,
			retest: false,
			mode: "recall",
			verdictSnippet: "ok",
			...overrides,
		});

		// K=1: unrelated clean + untagged clean + grade-2 same target do NOT resolve; matching clean DOES resolve
		const failK1 = makeDigest({
			concludeCallId: "k1-fail",
			timestamp: ts,
			outcome: "surrendered",
			rung: "R3",
			missClass: "structural",
			retest: true,
			targetIds: ["pA"],
		});
		const cleanUnrelated = makeDigest({ concludeCallId: "k1-other", timestamp: ts + 1000, targetIds: ["pB"] });
		const cleanUntagged = makeDigest({ concludeCallId: "k1-untagged", timestamp: ts + 2000 });
		const hardSame = makeDigest({
			concludeCallId: "k1-hard",
			timestamp: ts + 3000,
			outcome: "solvedWithHints",
			rung: "R1",
			targetIds: ["pA"],
		});
		const cleanSame = makeDigest({ concludeCallId: "k1-clean", timestamp: ts + 4000, targetIds: ["pA"] });

		assert.equal(getOpenRetestDigests([failK1, cleanUnrelated, cleanUntagged, hardSame]).length, 1);
		assert.equal(aggregateDailyRatings([failK1, cleanUnrelated, cleanUntagged], false)[0]!.rating, 1);
		assert.equal(getOpenRetestDigests([failK1, cleanUnrelated, cleanSame]).length, 0);
		assert.equal(aggregateDailyRatings([failK1, cleanUnrelated, cleanSame], false)[0]!.rating, 2);

		// K=2: requires 2/2 targets
		const failK2 = makeDigest({
			concludeCallId: "k2-fail",
			timestamp: ts,
			outcome: "movedOn",
			rung: "R3",
			retest: true,
			targetIds: ["pA", "pB"],
		});
		const cleanA = makeDigest({ concludeCallId: "k2-clean-a", timestamp: ts + 1000, targetIds: ["pA"] });
		const cleanB = makeDigest({ concludeCallId: "k2-clean-b", timestamp: ts + 2000, targetIds: ["pB"] });
		assert.equal(getOpenRetestDigests([failK2, cleanA]).length, 1);
		assert.equal(getOpenRetestDigests([failK2, cleanA, cleanB]).length, 0);

		// K=9: requires ceil(9/2) = 5 targets
		const nineTargets = Array.from({ length: 9 }, (_, i) => `t${i + 1}`);
		const failK9 = makeDigest({
			concludeCallId: "k9-fail",
			timestamp: ts,
			outcome: "surrendered",
			rung: "R4",
			retest: true,
			targetIds: nineTargets,
		});
		const fourCleans = nineTargets.slice(0, 4).map((t, i) =>
			makeDigest({ concludeCallId: `k9-c-${i}`, timestamp: ts + (i + 1) * 1000, targetIds: [t] }),
		);
		const fifthClean = makeDigest({ concludeCallId: "k9-c-4", timestamp: ts + 6000, targetIds: [nineTargets[4]!] });
		assert.equal(getOpenRetestDigests([failK9, ...fourCleans]).length, 1);
		assert.equal(getOpenRetestDigests([failK9, ...fourCleans, fifthClean]).length, 0);

		// Legacy untagged retest still resolves on any later CLEAN in same chat, but not across different chats
		const legacyFail = makeDigest({
			concludeCallId: "leg-fail",
			chatId: "chat-leg",
			timestamp: ts,
			outcome: "solvedWithHints",
			rung: "R1",
			retest: true,
		});
		const diffChatClean = makeDigest({ concludeCallId: "diff-clean", chatId: "chat-other", timestamp: ts + 1000 });
		const sameChatClean = makeDigest({ concludeCallId: "same-clean", chatId: "chat-leg", timestamp: ts + 2000, targetIds: ["pX"] });
		assert.equal(getOpenRetestDigests([legacyFail, diffChatClean]).length, 1);
		assert.equal(getOpenRetestDigests([legacyFail, sameChatClean]).length, 0);
	});

	it("PracticeDigestCache v4 auto-discards v1/v2/v3 caches without touching exam-planner.json, round-trips targetIds/relatedToolCallIds, and rejects malformed arrays", () => {
		const dir = makeTempDir();
		const ts = new Date(2026, 5, 1, 14, 0, 0).getTime();
		assert.equal(PRACTICE_DIGEST_CACHE_VERSION, 4);

		const sentinelPath = path.join(dir, "exam-planner.json");
		const sentinelBody = JSON.stringify({ version: 2, sentinel: true });
		fs.writeFileSync(sentinelPath, sentinelBody, "utf8");

		// Seed a legacy v2 cache file on disk (must also auto-discard on v3)
		const cachePath = path.join(dir, "practice-digest-cache.json");
		fs.writeFileSync(
			cachePath,
			JSON.stringify({
				version: 2,
				dayStartHour: 4,
				entries: {
					"chat-v2": {
						updatedAt: "2026-06-01T14:00:00.000Z",
						messageCount: 5,
						digests: [
							{
								concludeCallId: "c-old",
								chatId: "chat-v2",
								timestamp: ts,
								studyDay: "2026-06-01",
								outcome: "solved",
								rung: null,
								missClass: null,
								retest: false,
								mode: "recall",
								verdictSnippet: "old",
							},
						],
					},
				},
			}),
			"utf8",
		);

		const session: ChatListItem = {
			id: "chat-v2",
			title: "Practice v2",
			createdAt: "2026-06-01T13:00:00.000Z",
			updatedAt: "2026-06-01T14:00:00.000Z",
			kind: "practice",
			messageCount: 5,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		};
		const record: ChatRecord = {
			id: "chat-v2",
			title: "Practice v2",
			createdAt: "2026-06-01T13:00:00.000Z",
			updatedAt: "2026-06-01T14:00:00.000Z",
			kind: "practice",
			messages: makeTargetedTurn({
				poseId: "p-v2",
				poseTargets: ["prop_1", "prop_2"],
				mode: "recall",
				concludeId: "c-v2",
				timestamp: ts,
				outcome: "surrendered",
				rung: "R3",
				retest: true,
				siblingAfterConclude: [{ id: "tc_mt_v2", name: "mistracker_log" }],
			}) as unknown as ChatRecord["messages"],
		};

		let calls = 0;
		const getSession = (id: string) => {
			calls += 1;
			return id === "chat-v2" ? record : null;
		};

		// Loading v2 cache auto-discards and triggers fresh extraction
		const cache1 = new PracticeDigestCache(dir);
		const map1 = cache1.getDigestsForRelevantChats([session], new Set(["chat-v2"]), getSession, 4);
		assert.equal(calls, 1, "v2 cache must be discarded and re-extracted");
		assert.deepEqual(map1.get("chat-v2")?.[0]?.targetIds, ["prop_1", "prop_2"]);
		assert.deepEqual(map1.get("chat-v2")?.[0]?.relatedToolCallIds, ["tc_mt_v2"]);
		cache1.flush();
		cache1.dispose();

		assert.equal(fs.readFileSync(sentinelPath, "utf8"), sentinelBody, "exam-planner.json must remain untouched");
		const written = JSON.parse(fs.readFileSync(cachePath, "utf8")) as { version: number };
		assert.equal(written.version, 4);

		// Reloading v4 cache hits without calling getSession and preserves provenance fields
		calls = 0;
		const cache2 = new PracticeDigestCache(dir);
		const map2 = cache2.getDigestsForRelevantChats([session], new Set(["chat-v2"]), getSession, 4);
		assert.equal(calls, 0);
		assert.deepEqual(map2.get("chat-v2")?.[0]?.targetIds, ["prop_1", "prop_2"]);
		assert.deepEqual(map2.get("chat-v2")?.[0]?.relatedToolCallIds, ["tc_mt_v2"]);
		cache2.dispose();

		// Malformed targetIds / relatedToolCallIds in v4 cache are rejected and safely re-extracted
		for (const badPatch of [
			{ targetIds: "not-an-array" },
			{ targetIds: ["prop_1", 123] },
			{ relatedToolCallIds: { id: "tc_1" } },
			{ relatedToolCallIds: [null] },
		]) {
			fs.writeFileSync(
				cachePath,
				JSON.stringify({
					version: 4,
					dayStartHour: 4,
					entries: {
						"chat-v2": {
							updatedAt: session.updatedAt,
							messageCount: session.messageCount,
							digests: [
								{
									concludeCallId: "c-bad",
									chatId: "chat-v2",
									timestamp: ts,
									studyDay: "2026-06-01",
									outcome: "solved",
									rung: null,
									missClass: null,
									retest: false,
									mode: "recall",
									verdictSnippet: "bad",
									...badPatch,
								},
							],
						},
					},
				}),
				"utf8",
			);
			calls = 0;
			const cacheBad = new PracticeDigestCache(dir);
			const mapBad = cacheBad.getDigestsForRelevantChats([session], new Set(["chat-v2"]), getSession, 4);
			assert.equal(calls, 1, `Malformed cache entry (${JSON.stringify(badPatch)}) must trigger re-extraction`);
			assert.equal(mapBad.get("chat-v2")?.[0]?.concludeCallId, "c-v2");
			cacheBad.dispose();
		}
	});
});

describe("classifyProblemDigest shared export & defensive sanitization (EARS-06)", () => {
	it("re-exports the identical browser-safe classifyProblemDigest from fsrs-practice and handles omitted + dirty fields", () => {
		assert.strictEqual(classifyProblemDigest, classifyProblemDigestFsrs);

		// Omitted optional fields preserve legacy defaults
		assert.equal(classifyProblemDigest({ outcome: "solved" }), 3);
		assert.equal(classifyProblemDigest({ outcome: "solvedWithHints" }), 2);
		assert.equal(classifyProblemDigest({ outcome: "surrendered" }), 1);
		assert.equal(classifyProblemDigest({ outcome: "movedOn" }), 1);

		// Dirty invalid values sanitize safely to null/null/false
		assert.equal(
			classifyProblemDigest({
				outcome: "solvedWithHints",
				rung: "R9" as never,
				missClass: "bogus" as never,
				retest: "yes" as never,
			}),
			2,
		);
		assert.equal(
			classifyProblemDigest({
				outcome: "solved",
				rung: "R9" as never,
				missClass: "bogus" as never,
				retest: "yes" as never,
			}),
			3,
		);
		assert.equal(
			classifyProblemDigest({
				outcome: "solved",
				rung: "   " as never,
				missClass: "   " as never,
			}),
			3,
		);

		// Valid rung, missClass, and retest boundaries
		assert.equal(classifyProblemDigest({ outcome: "solvedWithHints", rung: "R3", missClass: "cue", retest: true }), 1);
		assert.equal(classifyProblemDigest({ outcome: "solvedWithHints", rung: "R1", missClass: "structural", retest: true }), 1);
		assert.equal(classifyProblemDigest({ outcome: "solved", rung: "R2", missClass: null, retest: false }), 2);
		assert.equal(classifyProblemDigest({ outcome: "solved", rung: null, missClass: null, retest: true }), 2);
		assert.equal(classifyProblemDigest({ outcome: "solved", rung: "R3", missClass: null, retest: false }), 1);
		assert.equal(classifyProblemDigest({ outcome: "solved", rung: "R0", missClass: "careless", retest: false }), 3);
	});
});

describe("v4.7.1 D6-unit (H4): aggregateDailyRatings per-day predicate support", () => {
	it("blocks Easy(4) only on study days where predicate returns true", () => {
		const makeDigest = (studyDay: string, id: string, ts: number): PracticeProblemDigest => ({
			chatId: `chat-${studyDay}`,
			concludeCallId: id,
			timestamp: ts,
			studyDay,
			mode: "discrimination",
			outcome: "solved",
			rung: null,
			missClass: null,
			retest: false,
			verdictSnippet: "correct",
			relatedToolCallIds: [],
		});
		const digests: PracticeProblemDigest[] = [
			makeDigest("2026-06-01", "c1", Date.parse("2026-06-01T10:00:00.000Z")),
			makeDigest("2026-06-01", "c2", Date.parse("2026-06-01T10:05:00.000Z")),
			makeDigest("2026-06-03", "c3", Date.parse("2026-06-03T10:00:00.000Z")),
			makeDigest("2026-06-03", "c4", Date.parse("2026-06-03T10:05:00.000Z")),
		];
		const predicate = (day: string) => day >= "2026-06-03";
		const ratings = aggregateDailyRatings(digests, predicate);
		assert.equal(ratings.length, 2);
		assert.equal(ratings[0]!.studyDay, "2026-06-01");
		assert.equal(ratings[0]!.rating, 4, "Day before mistake must keep Easy(4)");
		assert.equal(ratings[1]!.studyDay, "2026-06-03");
		assert.equal(ratings[1]!.rating, 3, "Day on/after mistake must cap at Good(3)");
	});
});

describe("v4.8.1 amend_conclude overlay in extractChatPracticeDigests & FSRS aggregation", () => {
	function makeAmendPair(opts: {
		amendId: string;
		targetConcludeCallId?: string;
		timestamp: number;
		outcome: string;
		rung?: string | null;
		missClass?: string | null;
		retest?: boolean;
		verdict?: string;
		reason?: string;
		mode?: string;
		isError?: boolean;
		omitResult?: boolean;
		stopReason?: string;
	}): unknown[] {
		const args: Record<string, unknown> = {
			outcome: opts.outcome,
			rung: opts.rung ?? null,
			missClass: opts.missClass ?? null,
			retest: opts.retest ?? false,
			verdict: opts.verdict ?? "Amended assessment",
			reason: opts.reason ?? "Pre-conclude answer satisfied the demand.",
		};
		if (opts.mode !== undefined) args.mode = opts.mode;

		const msgs: unknown[] = [
			{
				id: `msg_amend_${opts.amendId}`,
				role: "assistant",
				timestamp: opts.timestamp,
				...(opts.stopReason ? { stopReason: opts.stopReason } : {}),
				content: [
					{
						type: "toolCall",
						id: opts.amendId,
						name: "amend_conclude",
						arguments: args,
					},
				],
			},
		];
		if (!opts.omitResult) {
			msgs.push({
				id: `msg_amend_res_${opts.amendId}`,
				role: "toolResult",
				toolCallId: opts.amendId,
				toolName: "amend_conclude",
				isError: opts.isError ?? false,
				timestamp: opts.timestamp,
				content: [{ type: "text", text: opts.isError ? "error" : "amended" }],
				details:
					opts.targetConcludeCallId !== undefined
						? { targetConcludeCallId: opts.targetConcludeCallId }
						: {},
			});
		}
		return msgs;
	}

	it("folds clean amend_conclude onto targeted digest, preserves provenance & original studyDay across dayStartHour boundary, and excludes amend_conclude from relatedToolCallIds & isPluginPose", () => {
		const tsConclude = new Date(2026, 5, 1, 23, 50, 0).getTime();
		const tsNextStudyDay = new Date(2026, 5, 2, 5, 10, 0).getTime(); // past 04:00 dayStartHour rollover
		const messages: unknown[] = [
			{
				id: "msg_pose_1",
				role: "assistant",
				timestamp: tsConclude - 5000,
				content: [
					{
						type: "toolCall",
						id: "p1",
						name: "problem",
						arguments: { statement: "Solve the linear system.", mode: "discrimination", target: ["alg_1", "alg_2"] },
					},
				],
			},
			{
				id: "msg_pose_res_1",
				role: "toolResult",
				toolCallId: "p1",
				toolName: "problem",
				isError: false,
				timestamp: tsConclude - 4900,
				content: [{ type: "text", text: "ok" }],
			},
			{
				id: "msg_conc_1",
				role: "assistant",
				timestamp: tsConclude,
				content: [
					{
						type: "toolCall",
						id: "c1",
						name: "conclude",
						arguments: {
							outcome: "solvedWithHints",
							verdict: "Needed a hint on step 2.",
							rung: "R1",
							missClass: "cue",
							retest: true,
						},
					},
					{
						type: "toolCall",
						id: "tc_log_1",
						name: "mistracker_log",
						arguments: { item: "alg_1" },
					},
				],
			},
			{
				id: "msg_conc_res_1",
				role: "toolResult",
				toolCallId: "c1",
				toolName: "conclude",
				isError: false,
				timestamp: tsConclude,
				content: [{ type: "text", text: "concluded" }],
			},
			{
				id: "msg_log_res_1",
				role: "toolResult",
				toolCallId: "tc_log_1",
				toolName: "mistracker_log",
				isError: false,
				timestamp: tsConclude + 100,
				content: [{ type: "text", text: "logged" }],
			},
			...makeAmendPair({
				amendId: "a1",
				targetConcludeCallId: "c1",
				timestamp: tsNextStudyDay,
				outcome: "solved",
				rung: null,
				missClass: null,
				retest: false,
				verdict: "  Equivalent algebraic derivation verified from pre-conclude work.  ",
				mode: "recall", // must NOT trigger isPluginPose
			}),
			// Dangling amend_conclude (no toolResult, no mode) right after c1 must NEVER leak into relatedToolCallIds
			...makeAmendPair({
				amendId: "a_dangling_related_check",
				targetConcludeCallId: "c1",
				timestamp: tsNextStudyDay + 500,
				outcome: "surrendered",
				rung: "R4",
				missClass: "structural",
				retest: true,
				omitResult: true,
			}),
		];

		const digests = extractChatPracticeDigests("chat-amend-1", messages, 4);
		assert.equal(digests.length, 1, "amend_conclude must never create a second digest");
		const d = digests[0]!;
		assert.equal(d.concludeCallId, "c1");
		assert.equal(d.chatId, "chat-amend-1");
		assert.equal(d.timestamp, tsConclude, "timestamp must remain anchored to original conclude");
		assert.equal(d.studyDay, "2026-06-01", "studyDay must remain anchored to original conclude even across dayStartHour");
		assert.equal(d.mode, "discrimination", "mode must remain anchored to original pose");
		assert.deepEqual(d.targetIds, ["alg_1", "alg_2"]);
		assert.deepEqual(d.relatedToolCallIds, ["tc_log_1"], "amend_conclude must never enter relatedToolCallIds");
		assert.equal(d.outcome, "solved");
		assert.equal(d.rung, null);
		assert.equal(d.missClass, null);
		assert.equal(d.retest, false);
		assert.equal(d.verdictSnippet, "Equivalent algebraic derivation verified from pre-conclude work.");
	});

	it("updates openRetestCount and daily FSRS rating in both upgrade (surrendered/hints -> solved) and downgrade (solved -> hints+retest) directions", () => {
		const ts = new Date(2026, 5, 1, 14, 0, 0).getTime();

		// 1. solvedWithHints + retest:true -> amended to solved + retest:false clears openRetestCount and upgrades FSRS rating (2 -> 3, and 2 -> 4 when Easy criteria met)
		const baseHintsMsgs = makeProblemAndConcludePair({
			poseId: "p1",
			concludeId: "c1",
			timestamp: ts,
			mode: "discrimination",
			outcome: "solvedWithHints",
			rung: "R1",
			missClass: "cue",
			retest: true,
		});
		const beforeHints = extractChatPracticeDigests("chat-up-hints", baseHintsMsgs, 4);
		assert.equal(getOpenRetestDigests(beforeHints).length, 1);
		assert.equal(aggregateDailyRatings(beforeHints, false)[0]!.rating, 2);

		const afterHintsMsgs = [
			...baseHintsMsgs,
			...makeAmendPair({
				amendId: "a-up-1",
				targetConcludeCallId: "c1",
				timestamp: ts + 30_000,
				outcome: "solved",
				rung: null,
				missClass: null,
				retest: false,
				verdict: "Clean solution on review.",
			}),
		];
		const afterHints = extractChatPracticeDigests("chat-up-hints", afterHintsMsgs, 4);
		assert.equal(afterHints.length, 1);
		assert.equal(getOpenRetestDigests(afterHints).length, 0);
		assert.equal(aggregateDailyRatings(afterHints, false)[0]!.rating, 3);

		// With a second clean problem on the same day, Easy(4) becomes reachable once amended
		const withSecondClean = [
			...afterHintsMsgs,
			...makeProblemAndConcludePair({
				poseId: "p2",
				concludeId: "c2",
				timestamp: ts + 90_000,
				mode: "recall",
				outcome: "solved",
				rung: null,
				missClass: null,
				retest: false,
			}),
		];
		const easyDigests = extractChatPracticeDigests("chat-up-easy", withSecondClean, 4);
		assert.equal(easyDigests.length, 2);
		assert.equal(getOpenRetestDigests(easyDigests).length, 0);
		assert.equal(aggregateDailyRatings(easyDigests, false)[0]!.rating, 4);

		// 2. surrendered + retest:true -> amended to solved + retest:false flips 1 -> 3 and openRetest 1 -> 0
		const surrenderedAmended = extractChatPracticeDigests(
			"chat-up-surr",
			[
				...makeProblemAndConcludePair({
					poseId: "ps1",
					concludeId: "cs1",
					timestamp: ts,
					mode: "recall",
					outcome: "surrendered",
					rung: "R4",
					missClass: "structural",
					retest: true,
				}),
				...makeAmendPair({
					amendId: "as1",
					targetConcludeCallId: "cs1",
					timestamp: ts + 20_000,
					outcome: "solved",
					rung: null,
					missClass: null,
					retest: false,
				}),
			],
			4,
		);
		assert.equal(surrenderedAmended.length, 1);
		assert.equal(getOpenRetestDigests(surrenderedAmended).length, 0);
		assert.equal(aggregateDailyRatings(surrenderedAmended, false)[0]!.rating, 3);

		// 3. solved -> amended to solvedWithHints + retest:true adds open retest (0 -> 1) and downgrades FSRS rating (3 -> 2)
		const downgraded = extractChatPracticeDigests(
			"chat-down",
			[
				...makeProblemAndConcludePair({
					poseId: "pd1",
					concludeId: "cd1",
					timestamp: ts,
					mode: "recall",
					outcome: "solved",
					rung: null,
					missClass: null,
					retest: false,
				}),
				...makeAmendPair({
					amendId: "ad1",
					targetConcludeCallId: "cd1",
					timestamp: ts + 20_000,
					outcome: "solvedWithHints",
					rung: "R1",
					missClass: "execution",
					retest: true,
				}),
			],
			4,
		);
		assert.equal(downgraded.length, 1);
		assert.equal(getOpenRetestDigests(downgraded).length, 1);
		assert.equal(aggregateDailyRatings(downgraded, false)[0]!.rating, 2);
	});

	it("multiple sequential amendments apply latest-wins and ignore errored, dangling, orphan, aborted, or dismissed amendments", () => {
		const ts = new Date(2026, 5, 1, 16, 0, 0).getTime();
		const messages = [
			...makeProblemAndConcludePair({
				poseId: "p1",
				concludeId: "c1",
				timestamp: ts,
				mode: "composition",
				outcome: "surrendered",
				rung: "R4",
				missClass: "structural",
				retest: true,
				verdict: "Initial surrender",
			}),
			// Dismissed conclude must never be amendable
			...makeProblemAndConcludePair({
				poseId: "p-dis",
				concludeId: "c-dis",
				timestamp: ts + 10_000,
				mode: "recall",
				outcome: "dismissed",
				rung: null,
				missClass: null,
				retest: false,
			}),
			// Valid first amendment: surrendered -> solvedWithHints
			...makeAmendPair({
				amendId: "a-first",
				targetConcludeCallId: "c1",
				timestamp: ts + 20_000,
				outcome: "solvedWithHints",
				rung: "R2",
				missClass: "discrimination",
				retest: true,
				verdict: "First amendment",
			}),
			// Valid second amendment: solvedWithHints -> solved (latest wins!)
			...makeAmendPair({
				amendId: "a-second",
				targetConcludeCallId: "c1",
				timestamp: ts + 30_000,
				outcome: "solved",
				rung: null,
				missClass: null,
				retest: false,
				verdict: "Second amendment wins",
			}),
			// Errored amendment -> ignored
			...makeAmendPair({
				amendId: "a-err",
				targetConcludeCallId: "c1",
				timestamp: ts + 40_000,
				outcome: "surrendered",
				rung: "R5",
				missClass: "structural",
				retest: true,
				isError: true,
			}),
			// Dangling amendment (no toolResult) -> ignored
			...makeAmendPair({
				amendId: "a-dangling",
				targetConcludeCallId: "c1",
				timestamp: ts + 50_000,
				outcome: "movedOn",
				retest: true,
				omitResult: true,
			}),
			// Missing targetConcludeCallId -> ignored
			...makeAmendPair({
				amendId: "a-no-target",
				timestamp: ts + 60_000,
				outcome: "surrendered",
				retest: true,
			}),
			// Orphan target -> ignored
			...makeAmendPair({
				amendId: "a-orphan",
				targetConcludeCallId: "c-nonexistent",
				timestamp: ts + 70_000,
				outcome: "solved",
				retest: false,
			}),
			// Target pointing to dismissed conclude -> ignored
			...makeAmendPair({
				amendId: "a-target-dismissed",
				targetConcludeCallId: "c-dis",
				timestamp: ts + 75_000,
				outcome: "solved",
				retest: false,
			}),
			// Dismissed outcome in amend_conclude -> ignored
			...makeAmendPair({
				amendId: "a-dismissed-outcome",
				targetConcludeCallId: "c1",
				timestamp: ts + 80_000,
				outcome: "dismissed",
				retest: false,
			}),
			// Aborted assistant turn -> ignored
			...makeAmendPair({
				amendId: "a-aborted",
				targetConcludeCallId: "c1",
				timestamp: ts + 90_000,
				outcome: "surrendered",
				retest: true,
				stopReason: "aborted",
			}),
		];

		const digests = extractChatPracticeDigests("chat-amend-edge", messages, 4);
		assert.equal(digests.length, 1);
		assert.equal(digests[0]!.concludeCallId, "c1");
		assert.equal(digests[0]!.outcome, "solved");
		assert.equal(digests[0]!.rung, null);
		assert.equal(digests[0]!.missClass, null);
		assert.equal(digests[0]!.retest, false);
		assert.equal(digests[0]!.verdictSnippet, "Second amendment wins");
	});

	it("keeps legacy chats without amend_conclude byte-identical", () => {
		const ts = new Date(2026, 5, 1, 14, 0, 0).getTime();
		const legacyMessages = [
			...makeProblemAndConcludePair({
				poseId: "p-leg",
				concludeId: "c-leg",
				timestamp: ts,
				mode: "recall",
				outcome: "solvedWithHints",
				rung: "R1",
				missClass: "cue",
				retest: false,
				verdict: "Legacy verdict",
			}),
		];
		const digests = extractChatPracticeDigests("chat-legacy", legacyMessages, 4);
		assert.deepEqual(digests, [
			{
				concludeCallId: "c-leg",
				chatId: "chat-legacy",
				timestamp: ts,
				studyDay: "2026-06-01",
				outcome: "solvedWithHints",
				rung: "R1",
				missClass: "cue",
				retest: false,
				mode: "recall",
				verdictSnippet: "Legacy verdict",
			},
		]);
	});
});

describe("v4.10.6: non-pose tools with args.mode (math_calculate) never corrupt pose state & host-verified plugin poses", () => {
	it("math_calculate (convert_unit and eval) between problem and conclude preserves mode, targetIds, pendingRelatedCallIds, FSRS Easy(4), and target-aware retest resolution", () => {
		const ts = new Date(2026, 5, 2, 14, 0, 0).getTime();
		const messages: unknown[] = [
			// Turn 1: failed composition problem targeting prop_calc_1 (triggers retest)
			{
				id: "msg_p1",
				role: "assistant",
				timestamp: ts - 10_000,
				content: [
					{
						type: "toolCall",
						id: "pose_1",
						name: "problem",
						arguments: {
							statement: "Compute the unit conversion and equilibrium value.",
							mode: "composition",
							target: ["prop_calc_1", "prop_calc_2"],
							modelSolution: "Step 1: convert units. Step 2: evaluate.",
						},
					},
				],
			},
			{
				id: "msg_p1_res",
				role: "toolResult",
				toolCallId: "pose_1",
				toolName: "problem",
				isError: false,
				timestamp: ts - 9_900,
				content: [{ type: "text", text: "ok" }],
			},
			// Pre-conclude mistake log + math_calculate(convert_unit) + math_calculate(eval)
			{
				id: "msg_pre_1",
				role: "assistant",
				timestamp: ts - 5_000,
				content: [
					{
						type: "toolCall",
						id: "tc_mistake_pre",
						name: "mistracker_log",
						arguments: { concept: "unit factor" },
					},
					{
						type: "toolCall",
						id: "tc_math_conv",
						name: "math_calculate",
						arguments: { mode: "convert_unit", value: 25, from: "mL", to: "L" },
					},
					{
						type: "toolCall",
						id: "tc_math_eval",
						name: "math_calculate",
						arguments: { mode: "eval", expression: "25 / 1000 * 4" },
					},
				],
			},
			{
				id: "msg_pre_1_res_m",
				role: "toolResult",
				toolCallId: "tc_mistake_pre",
				toolName: "mistracker_log",
				isError: false,
				timestamp: ts - 4_900,
				content: [{ type: "text", text: "logged" }],
			},
			{
				id: "msg_pre_1_res_c",
				role: "toolResult",
				toolCallId: "tc_math_conv",
				toolName: "math_calculate",
				isError: false,
				timestamp: ts - 4_800,
				content: [{ type: "text", text: "0.025 L" }],
			},
			{
				id: "msg_pre_1_res_e",
				role: "toolResult",
				toolCallId: "tc_math_eval",
				toolName: "math_calculate",
				isError: false,
				timestamp: ts - 4_700,
				content: [{ type: "text", text: "0.1" }],
			},
			{
				id: "msg_c1",
				role: "assistant",
				timestamp: ts,
				content: [
					{
						type: "toolCall",
						id: "conc_1",
						name: "conclude",
						arguments: {
							outcome: "solved",
							verdict: "Clean calculation after unit check.",
							rung: null,
							missClass: null,
							retest: false,
						},
					},
				],
			},
			{
				id: "msg_c1_res",
				role: "toolResult",
				toolCallId: "conc_1",
				toolName: "conclude",
				isError: false,
				timestamp: ts,
				content: [{ type: "text", text: "concluded" }],
			},
			// Turn 2: clean recall problem on same day -> combined with Turn 1 (composition) must earn FSRS Easy(4)
			...makeProblemAndConcludePair({
				poseId: "pose_2",
				concludeId: "conc_2",
				timestamp: ts + 60_000,
				mode: "recall",
				outcome: "solved",
				rung: null,
				missClass: null,
				retest: false,
			}),
		];

		const digests = extractChatPracticeDigests("chat-math-calc", messages, 4);
		assert.equal(digests.length, 2);
		const d1 = digests[0]!;
		assert.equal(d1.concludeCallId, "conc_1");
		assert.equal(d1.mode, "composition", "math_calculate must never overwrite pose mode");
		assert.deepEqual(d1.targetIds, ["prop_calc_1", "prop_calc_2"], "math_calculate must never wipe targetIds");
		assert.deepEqual(
			d1.relatedToolCallIds,
			["tc_mistake_pre"],
			"math_calculate must preserve pendingRelatedCallIds and stay excluded from relatedToolCallIds",
		);

		// FSRS Easy(4) requires >=2 clean solved digests + at least one discrimination/composition mode
		const daily = aggregateDailyRatings(digests, false);
		assert.equal(daily.length, 1);
		assert.equal(daily[0]!.rating, 4, "Preserved composition mode must allow FSRS Rating 4 (Easy)");

		// Target-aware retest resolution: an earlier failed retest on prop_calc_1 must resolve via d1's preserved targetIds
		const earlierFail: PracticeProblemDigest = {
			concludeCallId: "conc_0",
			chatId: "chat-math-calc",
			timestamp: ts - 120_000,
			studyDay: "2026-06-02",
			outcome: "surrendered",
			rung: "R3",
			missClass: "execution",
			retest: true,
			mode: "composition",
			verdictSnippet: "Missed unit factor.",
			targetIds: ["prop_calc_1"],
		};
		assert.equal(getOpenRetestDigests([earlierFail, d1]).length, 0);
	});

	it("rejects arbitrary non-pose helper tools with mode (including mode='recall' without pose fields) while accepting host-verified details.pluginProblem poses", () => {
		const ts = new Date(2026, 5, 2, 16, 0, 0).getTime();
		const messages: unknown[] = [
			// 1. Native pose with discrimination + targets, followed by a non-pose helper with mode="recall"
			{
				id: "msg_h_p1",
				role: "assistant",
				timestamp: ts - 5000,
				content: [
					{
						type: "toolCall",
						id: "h_pose_1",
						name: "problem",
						arguments: {
							statement: "Distinguish the two cases.",
							mode: "discrimination",
							target: ["t_alpha"],
							modelSolution: "Case A differs from Case B.",
						},
					},
				],
			},
			{
				id: "msg_h_p1_res",
				role: "toolResult",
				toolCallId: "h_pose_1",
				toolName: "problem",
				isError: false,
				timestamp: ts - 4900,
				content: [{ type: "text", text: "ok" }],
			},
			{
				id: "msg_h_helper",
				role: "assistant",
				timestamp: ts - 3000,
				content: [
					{
						type: "toolCall",
						id: "tc_generic_helper",
						name: "lookup_helper",
						arguments: { mode: "recall", query: "formula" },
					},
					{
						type: "toolCall",
						id: "tc_bad_mode_helper",
						name: "unit_solver",
						arguments: { mode: "convert_unit", statement: "fake", modelSolution: "fake" },
					},
				],
			},
			{
				id: "msg_h_helper_res1",
				role: "toolResult",
				toolCallId: "tc_generic_helper",
				toolName: "lookup_helper",
				isError: false,
				timestamp: ts - 2900,
				content: [{ type: "text", text: "ok" }],
			},
			{
				id: "msg_h_helper_res2",
				role: "toolResult",
				toolCallId: "tc_bad_mode_helper",
				toolName: "unit_solver",
				isError: false,
				timestamp: ts - 2800,
				content: [{ type: "text", text: "ok" }],
			},
			{
				id: "msg_h_c1",
				role: "assistant",
				timestamp: ts,
				content: [
					{
						type: "toolCall",
						id: "h_conc_1",
						name: "conclude",
						arguments: { outcome: "solved", verdict: "Good", rung: null, missClass: null, retest: false },
					},
				],
			},
			{
				id: "msg_h_c1_res",
				role: "toolResult",
				toolCallId: "h_conc_1",
				toolName: "conclude",
				isError: false,
				timestamp: ts,
				content: [{ type: "text", text: "concluded" }],
			},
			// 2. Host-verified plugin problem pose via details.pluginProblem
			{
				id: "msg_host_pp",
				role: "assistant",
				timestamp: ts + 10_000,
				content: [
					{
						type: "toolCall",
						id: "pp_host_call",
						name: "diagram_problem",
						arguments: { payload: { items: [1, 2] } },
					},
				],
			},
			{
				id: "msg_host_pp_res",
				role: "toolResult",
				toolCallId: "pp_host_call",
				toolName: "diagram_problem",
				isError: false,
				timestamp: ts + 10_100,
				content: [{ type: "text", text: "Problem posed." }],
				details: {
					pluginProblem: {
						protocolVersion: 1,
						problemId: "prob-uuid-1",
						pluginId: "diagram-plugin",
						typeId: "diagram-match",
						label: "Diagram Match",
						contractVersion: 1,
						input: {
							statement: "Match the labels.",
							mode: "composition",
							target: ["t_beta", "t_gamma"],
							modelSolution: "A->1, B->2.",
							payload: { items: [1, 2] },
						},
						requiresSubmissionRefinement: false,
						requiresProcessing: false,
					},
				},
			},
			// Errored plugin pose with details.pluginProblem must NOT overwrite the active pose
			{
				id: "msg_host_pp_err",
				role: "assistant",
				timestamp: ts + 15_000,
				content: [
					{
						type: "toolCall",
						id: "pp_host_err_call",
						name: "diagram_problem",
						arguments: { mode: "recall", statement: "err", modelSolution: "err" },
					},
				],
			},
			{
				id: "msg_host_pp_err_res",
				role: "toolResult",
				toolCallId: "pp_host_err_call",
				toolName: "diagram_problem",
				isError: true,
				timestamp: ts + 15_100,
				content: [{ type: "text", text: "refused" }],
				details: {
					pluginProblem: {
						protocolVersion: 1,
						problemId: "prob-uuid-err",
						input: { mode: "recall", target: ["t_wrong"] },
					},
				},
			},
			{
				id: "msg_host_pp_c2",
				role: "assistant",
				timestamp: ts + 20_000,
				content: [
					{
						type: "toolCall",
						id: "pp_host_conc",
						name: "conclude",
						arguments: { outcome: "solved", verdict: "Correct", rung: null, missClass: null, retest: false },
					},
				],
			},
			{
				id: "msg_host_pp_c2_res",
				role: "toolResult",
				toolCallId: "pp_host_conc",
				toolName: "conclude",
				isError: false,
				timestamp: ts + 20_000,
				content: [{ type: "text", text: "concluded" }],
			},
		];

		const digests = extractChatPracticeDigests("chat-host-pp", messages, 4);
		assert.equal(digests.length, 2);
		assert.equal(digests[0]!.mode, "discrimination");
		assert.deepEqual(digests[0]!.targetIds, ["t_alpha"]);
		assert.equal(digests[1]!.mode, "composition");
		assert.deepEqual(digests[1]!.targetIds, ["t_beta", "t_gamma"]);
		assert.equal("relatedToolCallIds" in digests[1]!, false, "Host-verified plugin pose must not enter relatedToolCallIds");
	});

	it("PracticeDigestCache v4 auto-discards v3 caches and rejects corrupted mode strings like convert_unit inside v4 cache", () => {
		const dir = makeTempDir();
		const ts = new Date(2026, 5, 2, 14, 0, 0).getTime();
		assert.equal(PRACTICE_DIGEST_CACHE_VERSION, 4);

		const cachePath = path.join(dir, "practice-digest-cache.json");
		const session: ChatListItem = {
			id: "chat-v3-polluted",
			title: "Practice v3",
			createdAt: "2026-06-02T13:00:00.000Z",
			updatedAt: "2026-06-02T14:00:00.000Z",
			kind: "practice",
			messageCount: 6,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		};
		const record: ChatRecord = {
			id: "chat-v3-polluted",
			title: "Practice v3",
			createdAt: "2026-06-02T13:00:00.000Z",
			updatedAt: "2026-06-02T14:00:00.000Z",
			kind: "practice",
			messages: makeProblemAndConcludePair({
				poseId: "p-v4",
				concludeId: "c-v4",
				timestamp: ts,
				mode: "composition",
				outcome: "solved",
				rung: null,
				missClass: null,
				retest: false,
			}) as unknown as ChatRecord["messages"],
		};

		// 1. Seed a polluted v3 cache -> must auto-discard and re-extract
		fs.writeFileSync(
			cachePath,
			JSON.stringify({
				version: 3,
				dayStartHour: 4,
				entries: {
					"chat-v3-polluted": {
						updatedAt: session.updatedAt,
						messageCount: session.messageCount,
						digests: [
							{
								concludeCallId: "c-v4",
								chatId: "chat-v3-polluted",
								timestamp: ts,
								studyDay: "2026-06-02",
								outcome: "solved",
								rung: null,
								missClass: null,
								retest: false,
								mode: "convert_unit",
								verdictSnippet: "polluted",
							},
						],
					},
				},
			}),
			"utf8",
		);

		let calls = 0;
		const getSession = (id: string) => {
			calls += 1;
			return id === "chat-v3-polluted" ? record : null;
		};

		const cacheV4 = new PracticeDigestCache(dir);
		const mapV4 = cacheV4.getDigestsForRelevantChats([session], new Set(["chat-v3-polluted"]), getSession, 4);
		assert.equal(calls, 1, "v3 cache must be discarded and re-extracted on v4");
		assert.equal(mapV4.get("chat-v3-polluted")?.[0]?.mode, "composition");
		cacheV4.dispose();

		// 2. Corrupted mode inside a v4 cache entry must be rejected by validateDigestRecord and re-extracted
		for (const badMode of ["convert_unit", "eval", "", 42]) {
			fs.writeFileSync(
				cachePath,
				JSON.stringify({
					version: 4,
					dayStartHour: 4,
					entries: {
						"chat-v3-polluted": {
							updatedAt: session.updatedAt,
							messageCount: session.messageCount,
							digests: [
								{
									concludeCallId: "c-bad-mode",
									chatId: "chat-v3-polluted",
									timestamp: ts,
									studyDay: "2026-06-02",
									outcome: "solved",
									rung: null,
									missClass: null,
									retest: false,
									mode: badMode,
									verdictSnippet: "corrupt",
								},
							],
						},
					},
				}),
				"utf8",
			);
			calls = 0;
			const cacheBad = new PracticeDigestCache(dir);
			const mapBad = cacheBad.getDigestsForRelevantChats([session], new Set(["chat-v3-polluted"]), getSession, 4);
			assert.equal(calls, 1, `Invalid cached mode (${JSON.stringify(badMode)}) must trigger re-extraction`);
			assert.equal(mapBad.get("chat-v3-polluted")?.[0]?.concludeCallId, "c-v4");
			assert.equal(mapBad.get("chat-v3-polluted")?.[0]?.mode, "composition");
			cacheBad.dispose();
		}
	});
});
