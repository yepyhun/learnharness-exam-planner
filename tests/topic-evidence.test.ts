import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ChatListItem, ChatRecord, PluginFrontendContext } from "learnharness-plugin-api";
import { EXAM_PLANNER_INSTRUCTIONS } from "../src/agent-tools.ts";
import { ExternalSyncReader } from "../src/external-sync.ts";
import { calculateCourseMetrics } from "../src/planner.ts";
import {
	PracticeDigestCache,
	getOpenRetestDigests,
	type PracticeProblemDigest,
} from "../src/practice-extractor.ts";
import { buildSmartDashboard, computeTopicEvidence } from "../src/smart-practice.ts";
import type {
	Course,
	ExamPlannerState,
	PlannerSnapshot,
	Topic,
	TopicEvidenceSummary,
} from "../src/types.ts";
import { describeTopicEvidenceBadge, mountPlannerView } from "../src/view.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-planner-evidence-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function makeDigest(overrides: Partial<PracticeProblemDigest> = {}): PracticeProblemDigest {
	return {
		concludeCallId: overrides.concludeCallId ?? "call-1",
		chatId: overrides.chatId ?? "chat-p1",
		timestamp: overrides.timestamp ?? Date.parse("2026-06-01T10:00:00.000Z"),
		studyDay: overrides.studyDay ?? "2026-06-01",
		outcome: overrides.outcome ?? "solved",
		rung: overrides.rung ?? "R0",
		missClass: overrides.missClass ?? null,
		retest: overrides.retest ?? false,
		mode: overrides.mode ?? "recall",
		verdictSnippet: overrides.verdictSnippet ?? "Helyes önálló megoldás.",
	};
}

function makePracticeChatRecord(
	chatId: string,
	concludes: Array<{
		id: string;
		timestamp: string;
		outcome: "solved" | "solvedWithHints" | "movedOn" | "surrendered";
		rung?: "R0" | "R1" | "R2" | "R3" | "R4" | "R5";
		missClass?: "cue" | "discrimination" | "execution" | "careless" | "structural";
		retest?: boolean;
		verdict?: string;
	}>,
): ChatRecord {
	const messages: unknown[] = [];
	for (const c of concludes) {
		const tsMs = Date.parse(c.timestamp);
		messages.push({
			role: "assistant",
			timestamp: tsMs,
			content: [
				{
					type: "toolCall",
					id: `${c.id}-pose`,
					name: "problem",
					arguments: { mode: "recall" },
				},
				{
					type: "toolCall",
					id: c.id,
					name: "conclude",
					arguments: {
						outcome: c.outcome,
						...(c.rung ? { rung: c.rung } : {}),
						...(c.missClass ? { missClass: c.missClass } : {}),
						...(c.retest !== undefined ? { retest: c.retest } : {}),
						...(c.verdict ? { verdict: c.verdict } : {}),
					},
				},
			],
		});
		messages.push({
			role: "toolResult",
			toolCallId: `${c.id}-pose`,
			timestamp: tsMs,
			isError: false,
		});
		messages.push({
			role: "toolResult",
			toolCallId: c.id,
			timestamp: tsMs + 1000,
			isError: false,
		});
	}
	return {
		id: chatId,
		title: `Gyakorlás ${chatId}`,
		createdAt: concludes[0]?.timestamp ?? "2026-06-01T10:00:00.000Z",
		updatedAt: concludes[concludes.length - 1]?.timestamp ?? "2026-06-01T10:05:00.000Z",
		kind: "practice",
		messages,
	} as unknown as ChatRecord;
}

describe("TopicEvidenceLevel — computeTopicEvidence unit tesztek", () => {
	it("üres digest listánál none vs reading_only a hasTeachActivity alapján", () => {
		assert.deepEqual(
			computeTopicEvidence({
				digests: [],
				hasTeachActivity: false,
				openRetestCount: 0,
				hasSevereMistake: false,
			}),
			{
				level: "none",
				independentCount: 0,
				totalPracticeCount: 0,
				hasOpenRetest: false,
				hasSevereMistake: false,
			},
		);

		assert.deepEqual(
			computeTopicEvidence({
				digests: [],
				hasTeachActivity: true,
				openRetestCount: 0,
				hasSevereMistake: false,
			}),
			{
				level: "reading_only",
				independentCount: 0,
				totalPracticeCount: 0,
				hasOpenRetest: false,
				hasSevereMistake: false,
			},
		);
	});

	it("solvedWithHints -> assisted (independentCount = 0)", () => {
		const res = computeTopicEvidence({
			digests: [makeDigest({ outcome: "solvedWithHints", rung: "R1" })],
			hasTeachActivity: true,
			openRetestCount: 0,
			hasSevereMistake: false,
		});
		assert.equal(res.level, "assisted");
		assert.equal(res.independentCount, 0);
		assert.equal(res.totalPracticeCount, 1);
	});

	it("CLEAN (grade === 3) nyitott retest és súlyos hiba nélkül -> independent", () => {
		const res = computeTopicEvidence({
			digests: [
				makeDigest({ concludeCallId: "c1", outcome: "solved", rung: "R0", missClass: null, retest: false }),
				makeDigest({ concludeCallId: "c2", outcome: "solved", rung: null, missClass: "careless", retest: false }),
			],
			hasTeachActivity: true,
			openRetestCount: 0,
			hasSevereMistake: false,
		});
		assert.equal(res.level, "independent");
		assert.equal(res.independentCount, 2);
		assert.equal(res.totalPracticeCount, 2);
		assert.equal(res.hasOpenRetest, false);
		assert.equal(res.hasSevereMistake, false);
	});

	it("korábbi retest későbbi CLEAN-nel feloldva -> independent", () => {
		const digests = [
			makeDigest({
				concludeCallId: "c-retest",
				chatId: "chat-1",
				timestamp: Date.parse("2026-06-01T10:00:00.000Z"),
				outcome: "solved",
				rung: "R0",
				retest: true,
			}),
			makeDigest({
				concludeCallId: "c-clean",
				chatId: "chat-1",
				timestamp: Date.parse("2026-06-01T10:15:00.000Z"),
				outcome: "solved",
				rung: "R0",
				retest: false,
			}),
		];
		const openRetests = getOpenRetestDigests(digests);
		assert.equal(openRetests.length, 0);

		const res = computeTopicEvidence({
			digests,
			hasTeachActivity: true,
			openRetestCount: openRetests.length,
			hasSevereMistake: false,
		});
		assert.equal(res.level, "independent");
		assert.equal(res.independentCount, 1);
		assert.equal(res.totalPracticeCount, 2);
		assert.equal(res.hasOpenRetest, false);
	});

	it("nyitott retest vagy aktív súlyos hiba visszafogja assisted szintre még CLEAN mellett is", () => {
		const clean = [makeDigest({ concludeCallId: "c-clean", outcome: "solved", rung: "R0", retest: false })];

		const withOpenRetest = computeTopicEvidence({
			digests: clean,
			hasTeachActivity: true,
			openRetestCount: 1,
			hasSevereMistake: false,
		});
		assert.equal(withOpenRetest.level, "assisted");
		assert.equal(withOpenRetest.hasOpenRetest, true);
		assert.equal(withOpenRetest.independentCount, 1);

		const withSevereMistake = computeTopicEvidence({
			digests: clean,
			hasTeachActivity: true,
			openRetestCount: 0,
			hasSevereMistake: true,
		});
		assert.equal(withSevereMistake.level, "assisted");
		assert.equal(withSevereMistake.hasSevereMistake, true);
		assert.equal(withSevereMistake.independentCount, 1);
	});
});

describe("describeTopicEvidenceBadge unit tesztek", () => {
	it("understood vagy confidence >= 7 + reading_only / none -> warn (és confidence 6 + reading_only -> muted)", () => {
		const readingOnly: TopicEvidenceSummary = {
			level: "reading_only",
			independentCount: 0,
			totalPracticeCount: 0,
			hasOpenRetest: false,
			hasSevereMistake: false,
		};
		const b1 = describeTopicEvidenceBadge({ status: "understood", confidence: 5 }, readingOnly);
		assert.ok(b1);
		assert.equal(b1.tone, "warn");
		assert.equal(b1.label, "Csak olvasva · nincs próba");

		const b2 = describeTopicEvidenceBadge({ status: "in_progress", confidence: 7 }, readingOnly);
		assert.ok(b2);
		assert.equal(b2.tone, "warn");

		const b2PrePractice = describeTopicEvidenceBadge({ status: "in_progress", confidence: 6 }, readingOnly);
		assert.ok(b2PrePractice);
		assert.equal(b2PrePractice.tone, "muted");
		assert.equal(b2PrePractice.label, "Csak olvasva");

		const none: TopicEvidenceSummary = {
			level: "none",
			independentCount: 0,
			totalPracticeCount: 0,
			hasOpenRetest: false,
			hasSevereMistake: false,
		};
		const b3 = describeTopicEvidenceBadge({ status: "understood", confidence: 9 }, none);
		assert.ok(b3);
		assert.equal(b3.tone, "warn");
		assert.equal(b3.label, "Még nincs gyakorlás");

		const b4 = describeTopicEvidenceBadge({ status: "in_progress", confidence: 7 }, null);
		assert.ok(b4);
		assert.equal(b4.tone, "warn");
		assert.equal(b4.label, "Még nincs gyakorlás");
	});

	it("not_started + confidence 1 + none -> null (0 vizuális zaj)", () => {
		const none: TopicEvidenceSummary = {
			level: "none",
			independentCount: 0,
			totalPracticeCount: 0,
			hasOpenRetest: false,
			hasSevereMistake: false,
		};
		assert.equal(describeTopicEvidenceBadge({ status: "not_started", confidence: 1 }, none), null);
		assert.equal(describeTopicEvidenceBadge({ status: "not_started", confidence: 1 }, undefined), null);
	});

	it("in_progress + alacsony magabiztosság + reading_only -> muted", () => {
		const readingOnly: TopicEvidenceSummary = {
			level: "reading_only",
			independentCount: 0,
			totalPracticeCount: 0,
			hasOpenRetest: false,
			hasSevereMistake: false,
		};
		const b = describeTopicEvidenceBadge({ status: "in_progress", confidence: 2 }, readingOnly);
		assert.ok(b);
		assert.equal(b.tone, "muted");
		assert.equal(b.label, "Csak olvasva");
	});

	it("assisted -> info (részletekkel), independent -> ok (darabszámmal)", () => {
		const assisted: TopicEvidenceSummary = {
			level: "assisted",
			independentCount: 1,
			totalPracticeCount: 3,
			hasOpenRetest: true,
			hasSevereMistake: false,
		};
		const bInfo = describeTopicEvidenceBadge({ status: "in_progress", confidence: 3 }, assisted);
		assert.ok(bInfo);
		assert.equal(bInfo.tone, "info");
		assert.equal(bInfo.label, "Segítséggel gyakorolva");
		assert.match(bInfo.tooltip, /nyitott újrateszt/);

		const independent: TopicEvidenceSummary = {
			level: "independent",
			independentCount: 2,
			totalPracticeCount: 3,
			hasOpenRetest: false,
			hasSevereMistake: false,
		};
		const bOk = describeTopicEvidenceBadge({ status: "understood", confidence: 5 }, independent);
		assert.ok(bOk);
		assert.equal(bOk.tone, "ok");
		assert.equal(bOk.label, "Önállóan bizonyítva");
		assert.match(bOk.tooltip, /2 önálló.*3 feladatból/);
	});
});

describe("Valós buildSmartDashboard integráció + view DOM render smoke", () => {
	it("valós PracticeDigestCache + ExternalSyncReader + buildSmartDashboard + mountPlannerView badge render", async () => {
		const dataDir = makeTempDir();
		const learningDir = makeTempDir();
		const todayIso = "2026-06-05";

		// Valós mistracker fájl egy aktív súlyos hibával a t5 témához
		const mtPath = path.join(learningDir, "plugins", "mistracker", "data", "mistracker.json");
		fs.mkdirSync(path.dirname(mtPath), { recursive: true });
		fs.writeFileSync(
			mtPath,
			JSON.stringify(
				{
					version: 2,
					revision: 1,
					entries: [
						{
							id: "mt-severe-1",
							status: "saved",
							chatId: "chat-p-severe",
							subject: "Algoritmusok",
							concept: "Dinamikus programozás",
							cause: "Misconception",
							whyHappened: "Állapottér-definíció felcserélve",
							howToAvoid: "Részprobléma invariánsának leírása először",
							createdAt: "2026-06-04T11:00:00.000Z",
						},
					],
				},
				null,
				2,
			),
			"utf8",
		);

		const course: Course = {
			id: "course-algo",
			name: "Algoritmusok",
			color: "#3b82f6",
			examDate: "2026-06-20",
			bufferDays: 3,
			dailyTarget: 2,
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-06-01T00:00:00.000Z",
		};

		const topics: Topic[] = [
			{
				id: "t-none",
				courseId: course.id,
				order: 0,
				title: "Alapvető adatszerkezetek",
				status: "not_started",
				confidence: 1,
				notes: "",
				lastReviewedAt: null,
				linkedSessionIds: [],
				linkedNodeIds: [],
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-05-01T00:00:00.000Z",
			},
			{
				id: "t-reading",
				courseId: course.id,
				order: 1,
				title: "Mohó algoritmusok",
				status: "understood",
				confidence: 5,
				notes: "",
				lastReviewedAt: "2026-06-02T10:00:00.000Z",
				linkedSessionIds: ["chat-teach-1"],
				linkedNodeIds: [],
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-06-02T10:00:00.000Z",
			},
			{
				id: "t-assisted",
				courseId: course.id,
				order: 2,
				title: "Gráfbejárások",
				status: "in_progress",
				confidence: 3,
				notes: "",
				lastReviewedAt: "2026-06-03T10:00:00.000Z",
				linkedSessionIds: ["chat-p-hints"],
				linkedNodeIds: [],
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-06-03T10:00:00.000Z",
			},
			{
				id: "t-indep",
				courseId: course.id,
				order: 3,
				title: "Legrövidebb utak",
				status: "understood",
				confidence: 4,
				notes: "",
				lastReviewedAt: "2026-06-04T10:00:00.000Z",
				linkedSessionIds: ["chat-p-indep"],
				linkedNodeIds: [],
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-06-04T10:00:00.000Z",
			},
			{
				id: "t-severe",
				courseId: course.id,
				order: 4,
				title: "Dinamikus programozás",
				status: "in_progress",
				confidence: 3,
				notes: "",
				lastReviewedAt: "2026-06-04T12:00:00.000Z",
				linkedSessionIds: ["chat-p-severe"],
				linkedNodeIds: [],
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-06-04T12:00:00.000Z",
			},
		];

		const state: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [course],
			topics,
		};

		const sessions: ChatListItem[] = [
			{
				id: "chat-teach-1",
				title: "Mohó algoritmusok tanulás",
				createdAt: "2026-06-02T09:00:00.000Z",
				updatedAt: "2026-06-02T10:00:00.000Z",
				kind: "teach",
				messageCount: 10,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
			{
				id: "chat-p-hints",
				title: "Gráfbejárások gyakorlás",
				createdAt: "2026-06-03T09:00:00.000Z",
				updatedAt: "2026-06-03T10:00:00.000Z",
				kind: "practice",
				messageCount: 6,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
			{
				id: "chat-p-indep",
				title: "Legrövidebb utak gyakorlás",
				createdAt: "2026-06-04T09:00:00.000Z",
				updatedAt: "2026-06-04T10:30:00.000Z",
				kind: "practice",
				messageCount: 9,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
			{
				id: "chat-p-severe",
				title: "Dinamikus programozás gyakorlás",
				createdAt: "2026-06-04T10:00:00.000Z",
				updatedAt: "2026-06-04T12:00:00.000Z",
				kind: "practice",
				messageCount: 6,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];

		const records = new Map<string, ChatRecord>([
			[
				"chat-p-hints",
				makePracticeChatRecord("chat-p-hints", [
					{
						id: "call-h1",
						timestamp: "2026-06-03T09:30:00.000Z",
						outcome: "solvedWithHints",
						rung: "R1",
					},
				]),
			],
			[
				"chat-p-indep",
				makePracticeChatRecord("chat-p-indep", [
					{
						id: "call-i1",
						timestamp: "2026-06-04T09:30:00.000Z",
						outcome: "solved",
						rung: "R0",
						retest: true,
					},
					{
						id: "call-i2",
						timestamp: "2026-06-04T10:00:00.000Z",
						outcome: "solved",
						rung: "R0",
						retest: false,
					},
				]),
			],
			[
				"chat-p-severe",
				makePracticeChatRecord("chat-p-severe", [
					{
						id: "call-s1",
						timestamp: "2026-06-04T11:30:00.000Z",
						outcome: "solved",
						rung: "R0",
						retest: false,
					},
				]),
			],
		]);

		const metricsByCourse = {
			[course.id]: calculateCourseMetrics(course, topics, todayIso),
		};

		const smartDashboard = buildSmartDashboard({
			state,
			todayIso,
			sessions,
			sessionMap: new Map(sessions.map((s) => [s.id, s])),
			metricsByCourse,
			getSession: (id) => records.get(id) ?? null,
			digestCache: new PracticeDigestCache(dataDir),
			externalSync: new ExternalSyncReader(learningDir),
		});

		const pNone = smartDashboard.projectionsByKey["topic:t-none"]!;
		const pReading = smartDashboard.projectionsByKey["topic:t-reading"]!;
		const pAssisted = smartDashboard.projectionsByKey["topic:t-assisted"]!;
		const pIndep = smartDashboard.projectionsByKey["topic:t-indep"]!;
		const pSevere = smartDashboard.projectionsByKey["topic:t-severe"]!;

		assert.equal(pNone.evidence.level, "none");
		assert.equal(pReading.evidence.level, "reading_only");
		assert.equal(pAssisted.evidence.level, "assisted");
		assert.equal(pAssisted.evidence.independentCount, 0);
		assert.equal(pAssisted.evidence.totalPracticeCount, 1);

		// Retest feloldva későbbi CLEAN-nel -> independent
		assert.equal(pIndep.openRetestCount, 0);
		assert.equal(pIndep.evidence.level, "independent");
		assert.equal(pIndep.evidence.independentCount, 1);
		assert.equal(pIndep.evidence.totalPracticeCount, 2);

		// Aktív súlyos Mistracker hiba -> assisted
		assert.equal(pSevere.hasSevereMistake, true);
		assert.equal(pSevere.evidence.level, "assisted");
		assert.equal(pSevere.evidence.hasSevereMistake, true);

		// Tooltip-ben is megjelenik a bizonyíték összefoglaló a releváns hero/cold-check/tomorrow sorokon
		const allRows = [
			...smartDashboard.heroPracticeRows,
			...(smartDashboard.heroColdCheckRows ?? []),
			...smartDashboard.tomorrowRows,
		];
		const readingRow = allRows.find((r) => r.targetKey === "topic:t-reading");
		assert.ok(readingRow, "reading_only topic szerepeljen a SmartPractice sorok között");
		assert.match(readingRow.tooltip, /csak olvasva/);

		// DOM render smoke: mountPlannerView -> Tantárgyak fül -> ep-evidence-pill ellenőrzés
		class FakeNode {
			tagName: string;
			className = "";
			textContent = "";
			title = "";
			value = "";
			selected = false;
			hidden = false;
			style: Record<string, string> = {};
			attrs = new Map<string, string>();
			children: FakeNode[] = [];
			listeners = new Map<string, Array<() => void>>();

			constructor(tagName: string) {
				this.tagName = tagName.toLowerCase();
			}
			setAttribute(k: string, v: string) {
				this.attrs.set(k, v);
			}
			getAttribute(k: string) {
				return this.attrs.get(k) ?? null;
			}
			appendChild(child: FakeNode) {
				this.children.push(child);
				return child;
			}
			append(...nodes: Array<FakeNode | string>) {
				for (const n of nodes) {
					if (typeof n === "string") {
						const t = new FakeNode("#text");
						t.textContent = n;
						this.children.push(t);
					} else {
						this.children.push(n);
					}
				}
			}
			replaceChildren(...nodes: FakeNode[]) {
				this.children = [...nodes];
			}
			addEventListener(type: string, fn: () => void) {
				const list = this.listeners.get(type) ?? [];
				list.push(fn);
				this.listeners.set(type, list);
			}
			dispatch(type: string) {
				for (const fn of this.listeners.get(type) ?? []) fn();
			}
			querySelector() {
				return null;
			}
			findAll(pred: (n: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
				if (pred(this)) out.push(this);
				for (const c of this.children) c.findAll(pred, out);
				return out;
			}
		}

		const prevDocument = (globalThis as { document?: unknown }).document;
		const prevHtmlInput = (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement;
		(globalThis as { HTMLInputElement?: unknown }).HTMLInputElement = class FakeHTMLInputElement {};
		(globalThis as { document?: unknown }).document = {
			activeElement: null,
			createElement: (tag: string) => new FakeNode(tag),
			createTextNode: (text: string) => {
				const n = new FakeNode("#text");
				n.textContent = text;
				return n;
			},
		};

		const snapshot: PlannerSnapshot = {
			todayIso,
			state,
			aiSettings: { extractorModel: null, autoStatusOnLaunch: true },
			practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
			metricsByCourse,
			liveSummaryByCourse: {},
			todayFocus: [],
			enrichmentsByTopic: {},
			pendingProposals: [],
			availableSessions: [],
			availableNodes: [],
			recoveryWarning: null,
			smartDashboard,
			adaptiveRoadmap: {
				todayIso,
				hasActiveExams: true,
				horizonDays: 30,
				calibration: {
					activeDaysLast14: 0,
					completedTopicsCount: 0,
					ewmaActiveDayMinutes: 90,
					effectiveActiveDayMinutes: 90,
					effectiveStudyFreq: 0.7,
					minutesPerTEU: 45,
					effectiveDailyCapacityTEU: 1.4,
					calibrationLevel: "estimated",
					calibrationLabel: "Becsült tempó",
				},
				totalDailyCapacityTEU: 1.4,
				reviewOverheadTodayTEU: 0,
				newCapacityTodayTEU: 1.4,
				exams: [],
				dailyNewSlotAllocation: {},
				trigger: null,
				appliedOverlay: null,
				hydratingTelemetry: false,
			},
			questionBankSummary: {
				questionCountByTargetKey: {},
				questionCountByContainer: {},
				styleProfileByContainer: {},
			},
		};

		const abortController = new AbortController();
		const container = new FakeNode("div");
		let unmount: (() => void) | null = null;

		try {
			const mockCtx = {
				call: async (op: string) => {
					if (op === "get-state") return snapshot;
					throw new Error(`Unexpected op: ${op}`);
				},
				onNotification: () => () => undefined,
				onResync: () => () => undefined,
				onAppEvent: () => () => undefined,
				app: {
					openSession: () => undefined,
					openView: () => undefined,
				},
				ui: {
					mountBadge: (el: FakeNode, opts: { text: string }) => {
						el.textContent = opts.text;
						return { dispose: () => undefined, update: () => undefined };
					},
					mountButton: (el: FakeNode, opts: { label: string }) => {
						el.textContent = opts.label;
						return { dispose: () => undefined, update: () => undefined };
					},
					openDialog: () => ({ dispose: () => undefined }),
				},
			} as unknown as PluginFrontendContext;

			unmount = mountPlannerView(mockCtx, container as unknown as HTMLElement, abortController.signal);
			// Megvárjuk az async get-state render lefutását
			await new Promise((r) => setTimeout(r, 0));

			const coursesTabBtn = container
				.findAll((n) => n.tagName === "button" && n.textContent.startsWith("Tantárgyak"))
				.at(0);
			assert.ok(coursesTabBtn, "Tantárgyak fül gomb megtalálható");
			coursesTabBtn.dispatch("click");

			const topicCards = container.findAll((n) => n.className === "ep-topic-card");
			assert.equal(topicCards.length, 5, "Mind az 5 tétel-kártya kirenderelődött");

			const findPillInCard = (title: string): FakeNode | null => {
				const card = topicCards.find((c) =>
					c.findAll((n) => n.className === "ep-topic-title" && n.textContent === title).length > 0,
				);
				assert.ok(card, `Hiányzó kártya: ${title}`);
				return card.findAll((n) => n.className.includes("ep-evidence-pill")).at(0) ?? null;
			};

			// not_started + confidence 1 + none -> 0 vizuális zaj
			assert.equal(findPillInCard("Alapvető adatszerkezetek"), null);

			// understood + reading_only -> warn pill
			const warnPill = findPillInCard("Mohó algoritmusok");
			assert.ok(warnPill);
			assert.equal(warnPill.className, "ep-evidence-pill ep-evidence-warn");
			assert.equal(warnPill.textContent, "Csak olvasva · nincs próba");
			assert.ok(warnPill.title.length > 10);

			// solvedWithHints -> info pill
			const infoPill = findPillInCard("Gráfbejárások");
			assert.ok(infoPill);
			assert.equal(infoPill.className, "ep-evidence-pill ep-evidence-info");
			assert.equal(infoPill.textContent, "Segítséggel gyakorolva");

			// resolved retest + CLEAN -> ok pill
			const okPill = findPillInCard("Legrövidebb utak");
			assert.ok(okPill);
			assert.equal(okPill.className, "ep-evidence-pill ep-evidence-ok");
			assert.equal(okPill.textContent, "Önállóan bizonyítva");

			// CLEAN + aktív súlyos hiba -> info pill (visszafogva)
			const severePill = findPillInCard("Dinamikus programozás");
			assert.ok(severePill);
			assert.equal(severePill.className, "ep-evidence-pill ep-evidence-info");
			assert.match(severePill.title, /súlyos hiba/);
		} finally {
			unmount?.();
			abortController.abort();
			(globalThis as { document?: unknown }).document = prevDocument;
			(globalThis as { HTMLInputElement?: unknown }).HTMLInputElement = prevHtmlInput;
		}
	});
});

describe("EXAM_PLANNER_INSTRUCTIONS — önálló gyakorlás előtti magabiztosság-korlát", () => {
	it("figyelmezteti a teacher ügynököt, hogy önálló Practice nélkül max 6/10, 7–10/10 csak önálló gyakorlással adható", () => {
		assert.match(EXAM_PLANNER_INSTRUCTIONS, /exam_planner_propose_progress/);
		assert.match(EXAM_PLANNER_INSTRUCTIONS, /6\/10|7–10\/10/);
		assert.match(EXAM_PLANNER_INSTRUCTIONS, /önálló/i);
	});
});
