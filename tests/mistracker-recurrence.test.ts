import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ChatListItem, ChatRecord, PluginFrontendContext } from "learnharness-plugin-api";
import {
	ExternalSyncReader,
	clusterRecurringMistakes,
	type ParsedMistrackerEntry,
} from "../src/external-sync.ts";
import { buildCompactMistakesForContext, buildPracticePrompt, buildStudyPrompt, calculateCourseMetrics } from "../src/planner.ts";
import { PracticeDigestCache } from "../src/practice-extractor.ts";
import { buildInternalDashboardContext, collectCourseSavedMistakes, collectTopicSavedMistakes } from "../src/smart-practice.ts";
import { renderTodayView, type TodayViewCallbacks } from "../src/today-view.ts";
import type { Course, ExamPlannerState, PlannerSnapshot, Topic } from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ep-b2-mistrack-"): string {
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

function makeEntry(overrides: Partial<ParsedMistrackerEntry> & { id: string }): ParsedMistrackerEntry {
	return {
		id: overrides.id,
		status: "saved",
		subject: overrides.subject ?? "Algoritmusok",
		concept: overrides.concept ?? "Gráf bejárás és legrövidebb utak",
		cause: overrides.cause ?? "misconception",
		whyHappened: overrides.whyHappened ?? "Keverte az irányt",
		howToAvoid: overrides.howToAvoid ?? "Mindig ellenőrizd az élirányokat",
		chatId: overrides.chatId !== undefined ? overrides.chatId : null,
		createdAt: overrides.createdAt ?? "2026-05-01T10:00:00.000Z",
		toolCallId: overrides.toolCallId,
	};
}

class FakeDomNode {
	tagName: string;
	className = "";
	textContent = "";
	title = "";
	hidden = false;
	disabled = false;
	children: FakeDomNode[] = [];
	attrs = new Map<string, string>();
	style: Record<string, string> = {};
	constructor(tag: string) {
		this.tagName = tag.toLowerCase();
	}
	appendChild(c: FakeDomNode) {
		this.children.push(c);
		return c;
	}
	append(...items: Array<FakeDomNode | string>) {
		for (const item of items) {
			if (typeof item === "string") {
				const t = new FakeDomNode("#text");
				t.textContent = item;
				this.children.push(t);
			} else {
				this.children.push(item);
			}
		}
	}
	replaceChildren(...items: Array<FakeDomNode | string>) {
		this.children = [];
		this.append(...items);
	}
	setAttribute(k: string, v: string) {
		this.attrs.set(k, v);
		if (k === "title") this.title = v;
	}
	getAttribute(k: string) {
		return this.attrs.get(k) ?? null;
	}
	addEventListener() {}
	findAll(pred: (n: FakeDomNode) => boolean): FakeDomNode[] {
		const out: FakeDomNode[] = [];
		if (pred(this)) out.push(this);
		for (const c of this.children) out.push(...c.findAll(pred));
		return out;
	}
}

describe("mistracker recurrence: deterministic clustering, stopword Jaccard, sessionKey fallback, and reemergedAfterClean", () => {
	it("clusters accent-folded / stopword-filtered concepts across distinct sessions and separates same-session duplicates", () => {
		const entries: ParsedMistrackerEntry[] = [
			makeEntry({
				id: "e1",
				chatId: "chat-1",
				concept: "A dinamikus programozás és a részprobléma átfedés",
				createdAt: "2026-05-01T10:00:00.000Z",
			}),
			// Same chat -> does NOT bump distinctSessionCount!
			makeEntry({
				id: "e2",
				chatId: "chat-1",
				concept: "Dinamikus programozas reszproblema atfedes",
				createdAt: "2026-05-01T10:20:00.000Z",
			}),
			// Second distinct chat -> recurring (2x)
			makeEntry({
				id: "e3",
				chatId: "chat-2",
				concept: "dinamikus programozas a reszproblema atfedes miatt",
				createdAt: "2026-05-03T09:00:00.000Z",
			}),
			// Unrelated concept in same subject -> stays single
			makeEntry({
				id: "e4",
				chatId: "chat-3",
				concept: "Kruskal minimális feszítőfa mohó lépés",
				createdAt: "2026-05-04T09:00:00.000Z",
			}),
		];

		const res = clusterRecurringMistakes(entries, 4);
		const c1 = res.byEntryId.get("e1")!;
		assert.equal(c1.distinctSessionCount, 2);
		assert.equal(c1.recurrenceLevel, "recurring");
		assert.equal(res.byEntryId.get("e2")?.clusterKey, c1.clusterKey);
		assert.equal(res.byEntryId.get("e3")?.clusterKey, c1.clusterKey);

		const c4 = res.byEntryId.get("e4")!;
		assert.equal(c4.distinctSessionCount, 1);
		assert.equal(c4.recurrenceLevel, "single");

		// Order-independence: reversed order yields identical distinctSessionCount & recurrenceLevel
		const rev = clusterRecurringMistakes([...entries].reverse(), 4);
		assert.equal(rev.byEntryId.get("e1")?.distinctSessionCount, 2);
		assert.equal(rev.byEntryId.get("e1")?.recurrenceLevel, "recurring");
	});

	it("computes deterministic sessionKey fallback (chatId -> day:<studyDay> -> entry:<id>) and classifies >=3 as chronic", () => {
		const entries: ParsedMistrackerEntry[] = [
			makeEntry({ id: "m1", chatId: null, concept: "Fourier-sor konvergencia feltétel", createdAt: "2026-05-02T10:00:00.000Z" }),
			makeEntry({ id: "m2", chatId: "   ", concept: "Fourier-sor konvergencia feltétel", createdAt: "2026-05-02T15:00:00.000Z" }),
			makeEntry({ id: "m3", chatId: null, concept: "Fourier-sor konvergencia feltétel", createdAt: "2026-05-04T10:00:00.000Z" }),
			makeEntry({ id: "m4", chatId: null, concept: "Fourier-sor konvergencia feltétel", createdAt: "not-a-date" }),
		];

		const res = clusterRecurringMistakes(entries, 4);
		const c = res.byEntryId.get("m1")!;
		assert.equal(c.distinctSessionCount, 3);
		assert.equal(c.recurrenceLevel, "chronic");
		assert.ok(c.distinctSessionKeys.some((k) => k.startsWith("day:")));
		assert.ok(c.distinctSessionKeys.includes("entry:m4"));
	});

	it("flags reemergedAfterClean when a dampened (inactive) concept reappears in a later session", () => {
		const entries: ParsedMistrackerEntry[] = [
			makeEntry({ id: "old_clean", chatId: "chat-a", concept: "Bétasugárzás elnyelődés", createdAt: "2026-05-01T10:00:00.000Z" }),
			makeEntry({ id: "new_relapse", chatId: "chat-b", concept: "Betasugarzas elnyelodes", createdAt: "2026-05-08T10:00:00.000Z" }),
		];
		const res = clusterRecurringMistakes(entries, 4, {
			isEntryActive: (e) => e.id === "new_relapse",
		});
		const c = res.byEntryId.get("new_relapse")!;
		assert.equal(c.distinctSessionCount, 2);
		assert.equal(c.recurrenceLevel, "recurring");
		assert.equal(c.reemergedAfterClean, true);
	});
});

describe("mistracker recurrence integration: planner, smart-practice weighting, today-view badge, and 0 mistracker.json writes", () => {
	it("propagates recurrence through compact context, prompts, smart-practice priority, and today-view ↻ N× visszatérő badge without modifying mistracker.json", () => {
		const dir = makeTempDir();
		const learningDir = path.join(dir, "learning");
		const mistrackerFile = path.join(learningDir, "plugins", "mistracker", "data", "mistracker.json");
		fs.mkdirSync(path.dirname(mistrackerFile), { recursive: true });

		const rawMistracker = JSON.stringify(
			{
				version: 1,
				revision: 1,
				entries: {
					err_1: {
						id: "err_1",
						status: "saved",
						subject: "Algoritmusok",
						concept: "Dinamikus programozás optimális részstruktúra",
						cause: "forgot",
						whyHappened: "Elfelejtette az alapesetet",
						howToAvoid: "Báziseset ellenőrzés",
						chatId: "chat-p1",
						createdAt: "2026-05-01T10:00:00.000Z",
					},
					err_2: {
						id: "err_2",
						status: "saved",
						subject: "Algoritmusok",
						concept: "Dinamikus programozas optimalis reszstruktura",
						cause: "forgot",
						whyHappened: "Újra összekeverte",
						howToAvoid: "Írd fel a rekurziót",
						chatId: "chat-p2",
						createdAt: "2026-05-05T10:00:00.000Z",
					},
					err_3: {
						id: "err_3",
						status: "saved",
						subject: "Algoritmusok",
						concept: "Dinamikus programozás és az optimális részstruktúra",
						cause: "forgot",
						whyHappened: "Harmadszor is elcsúszott",
						howToAvoid: "Hideg próba",
						chatId: "chat-p3",
						createdAt: "2026-05-08T10:00:00.000Z",
					},
					single_1: {
						id: "single_1",
						status: "saved",
						subject: "Algoritmusok",
						concept: "Bináris keresőfa forgatás",
						cause: "forgot",
						whyHappened: "Egyszeri felejtés",
						howToAvoid: "Ismétlés",
						chatId: "chat-s1",
						createdAt: "2026-05-08T10:00:00.000Z",
					},
				},
			},
			null,
			2,
		);
		fs.writeFileSync(mistrackerFile, rawMistracker, "utf8");
		const mtimeBefore = fs.statSync(mistrackerFile).mtimeMs;

		const course: Course = {
			id: "c_alg",
			name: "Algoritmusok",
			examDate: "2026-05-20",
			bufferDays: 1,
			dailyTarget: 2,
			color: "#22c55e",
			createdAt: "2026-04-20T00:00:00.000Z",
			updatedAt: "2026-04-20T00:00:00.000Z",
		};
		const topicChronic: Topic = {
			id: "t_chronic",
			courseId: "c_alg",
			title: "Dinamikus programozás",
			order: 0,
			status: "in_progress",
			confidence: 6,
			notes: "",
			lastReviewedAt: null,
			linkedSessionIds: ["chat-p1", "chat-p2", "chat-p3"],
			linkedNodeIds: [],
			createdAt: "2026-04-20T00:00:00.000Z",
			updatedAt: "2026-05-08T00:00:00.000Z",
		};
		const topicSingle: Topic = {
			id: "t_single",
			courseId: "c_alg",
			title: "Bináris keresőfák",
			order: 1,
			status: "in_progress",
			confidence: 6,
			notes: "",
			lastReviewedAt: null,
			linkedSessionIds: ["chat-s1"],
			linkedNodeIds: [],
			createdAt: "2026-04-20T00:00:00.000Z",
			updatedAt: "2026-05-08T00:00:00.000Z",
		};
		const state: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [course],
			topics: [topicChronic, topicSingle],
			proposals: [],
			practiceSettings: { dailyPracticeCap: 6, targetRetention: 0.87, dayStartHour: 4 },
		};

		const makeChat = (id: string, ts: string): ChatListItem => ({
			id,
			title: id,
			createdAt: ts,
			updatedAt: ts,
			kind: "teach",
			messageCount: 6,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		});
		const sessions: ChatListItem[] = [
			makeChat("chat-p1", "2026-05-01T10:00:00.000Z"),
			makeChat("chat-p2", "2026-05-05T10:00:00.000Z"),
			makeChat("chat-p3", "2026-05-08T10:00:00.000Z"),
			makeChat("chat-s1", "2026-05-08T10:00:00.000Z"),
		];
		const sessionMap = new Map(sessions.map((s) => [s.id, s]));

		const externalSync = new ExternalSyncReader(learningDir);
		const digestCache = new PracticeDigestCache(dir);
		const dashboard = buildInternalDashboardContext({
			state,
			todayIso: "2026-05-10",
			sessions,
			sessionMap,
			metricsByCourse: {
				c_alg: calculateCourseMetrics(course, [topicChronic, topicSingle], "2026-05-10"),
			},
			getSession: (): ChatRecord | null => null,
			digestCache,
			externalSync,
		});
		digestCache.dispose();

		const chronicCtx = dashboard.contextsByKey.get("topic:t_chronic")!;
		const singleCtx = dashboard.contextsByKey.get("topic:t_single")!;
		assert.equal(chronicCtx.projection.maxRecurrenceCount, 3);
		assert.equal(chronicCtx.projection.hasChronicMistake, true);
		assert.equal(chronicCtx.projection.hasSevereMistake, true, "chronic mistake must elevate severity");
		assert.ok(
			chronicCtx.projection.mistakeBoost > singleCtx.projection.mistakeBoost,
			"chronic recurring mistake must boost priority above single mistake",
		);
		assert.equal(singleCtx.projection.maxRecurrenceCount, undefined);

		const savedChronic = collectTopicSavedMistakes(chronicCtx);
		const compact = buildCompactMistakesForContext(savedChronic, 5);
		assert.equal(compact[0]?.recurrenceCount, 3);
		assert.equal(compact[0]?.recurrenceLevel, "chronic");

		const practicePrompt = buildPracticePrompt(course, topicChronic, undefined, savedChronic);
		assert.match(practicePrompt, /3×|visszatérő|krónikus/i);

		const studyPrompt = buildStudyPrompt(course, topicChronic, undefined, null, null, savedChronic);
		assert.match(studyPrompt, /<saved_mistakes>/);
		assert.match(studyPrompt, /3×|visszatérő|krónikus/i);

		// Render today-view and verify ↻ 3× visszatérő badge appears ONLY on chronic row
		const prevDoc = (globalThis as { document?: unknown }).document;
		(globalThis as { document?: unknown }).document = {
			createElement: (tag: string) => new FakeDomNode(tag),
			createElementNS: (_ns: string, tag: string) => new FakeDomNode(tag),
			createTextNode: (text: string) => {
				const n = new FakeDomNode("#text");
				n.textContent = text;
				return n;
			},
		};
		try {
			const fakeCtx = {
				ui: {
					mountButton: (slot: FakeDomNode, props: { label: string }) => {
						const b = new FakeDomNode("button");
						b.textContent = props.label;
						slot.appendChild(b);
						return { update() {}, dispose() {} };
					},
				},
			} as unknown as PluginFrontendContext;
			const snapshot = {
				todayIso: "2026-05-10",
				state,
				aiSettings: { extractorModel: null, autoStatusOnLaunch: true },
				practiceSettings: state.practiceSettings!,
				metricsByCourse: {},
				liveSummaryByCourse: {},
				todayFocus: [],
				enrichmentsByTopic: {},
				pendingProposals: [],
				availableSessions: [],
				availableNodes: [],
				recoveryWarning: null,
				smartDashboard: dashboard.snapshot,
				adaptiveRoadmap: {
					todayIso: "2026-05-10",
					exams: [],
					capacity: {
						totalDailySlots: 6,
						practiceSlots: 2,
						newMaterialSlots: 4,
						practiceOverloaded: false,
						summaryText: "",
					},
					velocity: {
						windowDays: 14,
						activeDays: 0,
						recentNewTopicsPerDay: 0,
						recentPracticeTopicsPerDay: 0,
						source: "baseline",
					},
					strategyOverlay: null,
					strategyTrigger: null,
				},
				questionBankSummary: { totalCount: 0, courseCount: 0, questionCountByContainer: {} },
				studyClipsSummary: { totalClips: 0, countByCourse: {}, countByTopic: {} },
			} as unknown as PlannerSnapshot;
			const callbacks: TodayViewCallbacks = {
				launchingKeys: new Set(),
				onLaunchSmart: () => {},
				onOpenNewCourse: () => {},
				onOpenCoursesTab: () => {},
			};
			const rendered = renderTodayView(
				fakeCtx,
				snapshot,
				new AbortController().signal,
				callbacks,
			) as unknown as FakeDomNode;
			const badges = rendered.findAll((el) => el.getAttribute("data-ep-recurring-mistake") !== null);
			assert.equal(badges.length, 1, "only chronic topic must show recurring badge");
			assert.equal(badges[0]!.textContent, "↻ 3× visszatérő");
		} finally {
			(globalThis as { document?: unknown }).document = prevDoc;
		}

		// Verify 0 writes to mistracker.json!
		assert.equal(fs.readFileSync(mistrackerFile, "utf8"), rawMistracker);
		assert.equal(fs.statSync(mistrackerFile).mtimeMs, mtimeBefore);
	});

	it("W-2: collectCourseSavedMistakes preserves reemergedAfterClean when the dampened mistake is older than 14 days", () => {
		const dir = makeTempDir();
		const learningDir = path.join(dir, "learning");
		const mistrackerFile = path.join(learningDir, "plugins", "mistracker", "data", "mistracker.json");
		fs.mkdirSync(path.dirname(mistrackerFile), { recursive: true });
		fs.writeFileSync(
			mistrackerFile,
			JSON.stringify({
				version: 1,
				revision: 1,
				entries: {
					old_dampened: {
						id: "old_dampened",
						status: "saved",
						subject: "Algoritmusok",
						concept: "Dijkstra negatív él feltétel",
						cause: "misconception",
						whyHappened: "Negatív élre használta",
						howToAvoid: "Bellman-Ford",
						chatId: "chat-old",
						createdAt: "2026-04-01T10:00:00.000Z", // > 14 days before 2026-05-10!
					},
					fresh_relapse: {
						id: "fresh_relapse",
						status: "saved",
						subject: "Algoritmusok",
						concept: "Dijkstra negativ el feltetel",
						cause: "misconception",
						whyHappened: "Ismét elvétette",
						howToAvoid: "Bellman-Ford",
						chatId: "chat-new",
						createdAt: "2026-05-09T10:00:00.000Z",
					},
				},
			}),
			"utf8",
		);

		const course: Course = {
			id: "c_alg",
			name: "Algoritmusok",
			examDate: "2026-05-20",
			bufferDays: 1,
			dailyTarget: 2,
			color: "#22c55e",
			createdAt: "2026-03-20T00:00:00.000Z",
			updatedAt: "2026-05-09T00:00:00.000Z",
		};
		const topic: Topic = {
			id: "t_dijk",
			courseId: "c_alg",
			title: "Legrövidebb utak",
			order: 0,
			status: "in_progress",
			confidence: 6,
			notes: "",
			lastReviewedAt: null,
			linkedSessionIds: ["chat-old", "chat-clean1", "chat-clean2", "chat-new"],
			linkedNodeIds: [],
			createdAt: "2026-03-20T00:00:00.000Z",
			updatedAt: "2026-05-09T00:00:00.000Z",
		};
		const state: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [course],
			topics: [topic],
			proposals: [],
			practiceSettings: { dailyPracticeCap: 6, targetRetention: 0.87, dayStartHour: 4 },
		};

		const makePracticeSession = (id: string, tsIso: string, concludedClean: boolean): { item: ChatListItem; rec: ChatRecord } => {
			const ts = Date.parse(tsIso);
			const item: ChatListItem = {
				id,
				title: id,
				createdAt: tsIso,
				updatedAt: tsIso,
				kind: "practice",
				messageCount: concludedClean ? 4 : 2,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			};
			const rec = {
				id,
				title: id,
				createdAt: tsIso,
				updatedAt: tsIso,
				kind: "practice",
				messages: concludedClean
					? [
							{
								id: `msg_pose_${id}`,
								role: "assistant",
								timestamp: ts - 1000,
								content: [
									{
										type: "toolCall",
										id: `pose_${id}`,
										name: "problem",
										arguments: { statement: "Feladat", mode: "recall" },
									},
								],
							},
							{
								id: `msg_pose_res_${id}`,
								role: "toolResult",
								toolCallId: `pose_${id}`,
								toolName: "problem",
								isError: false,
								timestamp: ts - 900,
								content: [{ type: "text", text: "ok" }],
							},
							{
								id: `msg_conc_${id}`,
								role: "assistant",
								timestamp: ts,
								content: [
									{
										type: "toolCall",
										id: `conclude_${id}`,
										name: "conclude",
										arguments: {
											outcome: "solved",
											verdict: "Tiszta megoldás",
											rung: "R0",
											missClass: null,
											retest: false,
										},
									},
								],
							},
							{
								id: `msg_conc_res_${id}`,
								role: "toolResult",
								toolCallId: `conclude_${id}`,
								toolName: "conclude",
								isError: false,
								timestamp: ts + 1000,
								content: [{ type: "text", text: "concluded" }],
							},
						]
					: [],
			} as unknown as ChatRecord;
			return { item, rec };
		};

		const sOld = makePracticeSession("chat-old", "2026-04-01T10:00:00.000Z", false);
		const sClean1 = makePracticeSession("chat-clean1", "2026-04-05T10:00:00.000Z", true);
		const sClean2 = makePracticeSession("chat-clean2", "2026-04-10T10:00:00.000Z", true);
		const sNew = makePracticeSession("chat-new", "2026-05-09T10:00:00.000Z", false);
		const all = [sOld, sClean1, sClean2, sNew];
		const sessions = all.map((x) => x.item);
		const sessionMap = new Map(sessions.map((s) => [s.id, s]));
		const recMap = new Map(all.map((x) => [x.item.id, x.rec]));

		const externalSync = new ExternalSyncReader(learningDir);
		const digestCache = new PracticeDigestCache(dir);
		const dashboard = buildInternalDashboardContext({
			state,
			todayIso: "2026-05-10",
			sessions,
			sessionMap,
			metricsByCourse: { c_alg: calculateCourseMetrics(course, [topic], "2026-05-10") },
			getSession: (id) => recMap.get(id) ?? null,
			digestCache,
			externalSync,
		});
		digestCache.dispose();

		const courseMistakes = collectCourseSavedMistakes({
			state,
			course,
			dashboard,
			todayIso: "2026-05-10",
			mistakeWindow: "active_14d",
		});
		const relapse = courseMistakes.find((m) => m.id === "fresh_relapse");
		assert.ok(relapse, "fresh_relapse must appear in course mistakes");
		assert.equal(relapse!.recurrenceCount, 2);
		assert.equal(
			relapse!.reemergedAfterClean,
			true,
			"W-2: >14d dampened mistake must still preserve reemergedAfterClean: true at course level",
		);
	});
});
