import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
	ChatListItem,
	GraphSnapshot,
	PluginBackendContext,
	PluginManifest,
	PluginToolContext,
	PluginTools,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { createZipBuffer } from "../src/bundle-io.ts";
import { ExamBundleService } from "../src/bundle-service.ts";
import {
	buildPracticePrompt,
	buildStudyPrompt,
	formatCompactSourceAnchors,
	formatLaunchCourseNotes,
	formatLaunchNotes,
	truncateCleanAtBoundary,
} from "../src/planner.ts";
import { QuestionBankStore } from "../src/question-bank.ts";
import { SourceStore } from "../src/source-store.ts";
import {
	ExamPlannerStore,
	isTransientIoError,
	validateBackupPayload,
	validateCourseNotes,
	validateStateRecords,
	validateStateRecordsDetailed,
	validateTopicNotes,
	withStatePreserved,
} from "../src/store.ts";
import {
	BACKUP_FORMAT,
	CONTEXT_MULTI_TOPIC_NOTE_SNIPPET,
	LAUNCH_COURSE_NOTES_BUDGET,
	LAUNCH_TOPIC_NOTES_BUDGET,
	MAX_BACKUP_BYTES,
	MAX_COURSE_NOTES_LEN,
	MAX_PROPOSAL_NOTE_APPEND_LEN,
	MAX_QUESTION_BANK_BYTES,
	MAX_TOPIC_NOTES_LEN,
	type ApplyProgressProposalResult,
	type Course,
	type ExamPlannerState,
	type ExportBackupResult,
	type ExportQuestionBankResult,
	type GetQuestionBankResult,
	type MomentumSnapshot,
	type PlannerSnapshot,
	type PrepareSessionLaunchResult,
	type PrepareSmartPracticeLaunchResult,
	type QuestionBankState,
	type Topic,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "exam-planner-vd7-"): string {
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

type NativeTool = ReturnType<PluginTools["create"]>[number];

interface TestHarness {
	ctx: PluginBackendContext;
	handlers: Map<string, (input: unknown) => unknown | Promise<unknown>>;
	toolFactories: Array<{ agents: string[]; create: (ctx: PluginToolContext) => NativeTool[] }>;
	emitted: Array<{ topic: string; data: unknown }>;
	abortController: AbortController;
	call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T>;
}

function createHarness(options: { dataDirectory: string; sessions?: ChatListItem[] }): TestHarness {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const toolFactories: Array<{ agents: string[]; create: (ctx: PluginToolContext) => NativeTool[] }> = [];
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const abortController = new AbortController();

	const sessions: ChatListItem[] = options.sessions ?? [
		{
			id: "chat-1",
			title: "Lineáris algebra",
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-01T09:00:00.000Z",
			kind: "teach",
			messageCount: 8,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		},
	];

	const graph: GraphSnapshot = {
		nodes: [],
		propositions: [],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [],
		sessions: {},
		fileSources: {},
		nodeSessions: {},
		clusters: [],
	};

	const manifest: PluginManifest = {
		apiVersion: 1,
		id: "exam-planner",
		name: "Vizsgatervező",
		version: "4.3.0",
		minAppVersion: "0.7.0",
		main: "main.js",
		backend: "backend.cjs",
		styles: "styles.css",
	};

	const ctx = {
		manifest,
		directory: options.dataDirectory,
		dataDirectory: options.dataDirectory,
		signal: abortController.signal,
		cleanup: () => undefined,
		learning: {
			directory: options.dataDirectory,
			listSessions: () => sessions,
			getSession: () => null,
			graph: () => graph,
			readGraphFile: () => {
				throw new Error("unused");
			},
		},
		inference: {
			catalog: async () => ({
				models: [],
				defaults: null,
				rolePins: {},
				slots: { strong: null, cheap: null, vision: null },
				providers: [],
			}),
			stream: async function* () {
				// unused
			},
		},
		events: {
			emit: (topic: string, data?: unknown) => {
				emitted.push({ topic, data });
			},
			on: () => () => undefined,
		},
		handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
			handlers.set(name, fn);
			return () => {
				handlers.delete(name);
			};
		},
		registerInstructions: () => () => undefined,
		registerTools: (def: { agents: string[]; create: (ctx: PluginToolContext) => NativeTool[] }) => {
			toolFactories.push(def);
			return () => undefined;
		},
	} as unknown as PluginBackendContext;

	return {
		ctx,
		handlers,
		toolFactories,
		emitted,
		abortController,
		async call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> {
			const fn = handlers.get(name);
			if (!fn) throw new Error(`Missing handler: ${name}`);
			return (await fn(input)) as T;
		},
	};
}

function hasLoneSurrogate(text: string): boolean {
	for (let i = 0; i < text.length; i += 1) {
		const code = text.charCodeAt(i);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
			if (next < 0xdc00 || next > 0xdfff) return true;
			i += 1;
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			return true;
		}
	}
	return false;
}

function createMulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function makeSampleCourse(overrides: Partial<Course> = {}): Course {
	return {
		id: "c1",
		name: "Lineáris algebra",
		color: "#3b82f6",
		examDate: "2026-06-20",
		bufferDays: 3,
		dailyTarget: 2,
		createdAt: "2026-06-01T00:00:00.000Z",
		updatedAt: "2026-06-01T00:00:00.000Z",
		...overrides,
	};
}

function makeSampleTopic(overrides: Partial<Topic> = {}): Topic {
	return {
		id: "t1",
		courseId: "c1",
		order: 0,
		title: "Sajátértékek és diagonalizálás",
		status: "in_progress",
		confidence: 3,
		notes: "Alapjegyzet.",
		lastReviewedAt: null,
		linkedSessionIds: [],
		linkedNodeIds: [],
		createdAt: "2026-06-01T00:00:00.000Z",
		updatedAt: "2026-06-01T00:00:00.000Z",
		...overrides,
	};
}

describe("lh-vd7 S1: Decoupled storage caps & non-destructive load/save/.bak", () => {
	it("accepts 32_000 topic notes, 12_000 courseNotes, 4_000 noteAppend and rejects +1 strictly on interactive writes", async () => {
		assert.equal(MAX_TOPIC_NOTES_LEN, 32_000);
		assert.equal(MAX_COURSE_NOTES_LEN, 12_000);
		assert.equal(MAX_PROPOSAL_NOTE_APPEND_LEN, 4_000);
		assert.equal(MAX_BACKUP_BYTES, 10 * 1024 * 1024);

		const dir = makeTempDir();
		const h = createHarness({ dataDirectory: dir });
		const dispose = activate(h.ctx);
		try {
			const maxCourseNotes = "C".repeat(MAX_COURSE_NOTES_LEN);
			const savedCourse = await h.call("save-course", {
				name: "Statisztika",
				color: "#22c55e",
				examDate: "2026-06-25",
				courseNotes: maxCourseNotes,
				todayIso: "2026-06-01",
			});
			const courseId = savedCourse.state.courses[0]!.id;
			assert.equal(savedCourse.state.courses[0]!.courseNotes?.length, MAX_COURSE_NOTES_LEN);

			await assert.rejects(
				() =>
					h.call("save-course", {
						id: courseId,
						name: "Statisztika",
						color: "#22c55e",
						examDate: "2026-06-25",
						courseNotes: "C".repeat(MAX_COURSE_NOTES_LEN + 1),
						todayIso: "2026-06-01",
					}),
				/12000|irányelv/i,
			);

			const maxTopicNotes = "T".repeat(MAX_TOPIC_NOTES_LEN);
			const savedTopic = await h.call("save-topic", {
				courseId,
				title: "Hipotézisvizsgálat",
				notes: maxTopicNotes,
				todayIso: "2026-06-01",
			});
			assert.equal(savedTopic.state.topics[0]!.notes.length, MAX_TOPIC_NOTES_LEN);

			await assert.rejects(
				() =>
					h.call("save-topic", {
						courseId,
						title: "Túl hosszú jegyzet",
						notes: "T".repeat(MAX_TOPIC_NOTES_LEN + 1),
						todayIso: "2026-06-01",
					}),
				/32000|jegyzet/i,
			);

			await assert.rejects(
				() =>
					h.call("bulk-add-topics-structured", {
						courseId,
						items: [{ title: "Bulk túl hosszú", notes: "X".repeat(MAX_TOPIC_NOTES_LEN + 1) }],
						todayIso: "2026-06-01",
					}),
				/32000|jegyzet/i,
			);

			// 4_000-char proposal noteAppend works, 4_001 rejects
			const shortTopic = await h.call("save-topic", {
				courseId,
				title: "Konfidenciaintervallum",
				notes: "Rövid alap.",
				todayIso: "2026-06-01",
			});
			const shortTopicId = shortTopic.state.topics[1]!.id;
			const tools = h.toolFactories[0]!.create({ chatId: "chat-1", agent: "teacher", sessionKindId: "teach" });
			const propose = tools.find((t) => t.name === "exam_planner_propose_progress")!;

			const propOk = await propose.execute(
				"tc-ok",
				{
					topicId: shortTopicId,
					proposedStatus: "understood",
					proposedConfidence: 4,
					reason: "Részletes összefoglaló jóváhagyásra.",
					noteAppend: "A".repeat(MAX_PROPOSAL_NOTE_APPEND_LEN),
				},
				new AbortController().signal,
			);
			const proposalId = (propOk.details as { proposalId: string }).proposalId;
			const applied = await h.call<ApplyProgressProposalResult>("apply-progress-proposal", {
				proposalId,
				todayIso: "2026-06-01",
			});
			assert.equal(applied.proposal.status, "applied");
			assert.ok(applied.snapshot.state.topics[1]!.notes.includes("A".repeat(MAX_PROPOSAL_NOTE_APPEND_LEN)));

			await assert.rejects(
				() =>
					propose.execute(
						"tc-too-long",
						{
							topicId: shortTopicId,
							proposedStatus: "understood",
							proposedConfidence: 4,
							reason: "Túl hosszú kiegészítés.",
							noteAppend: "A".repeat(MAX_PROPOSAL_NOTE_APPEND_LEN + 1),
						},
						new AbortController().signal,
					),
				/4000|jegyzet/i,
			);
		} finally {
			dispose();
		}
	});

	it("loads externally oversized 35_000 topic notes & 15_000 courseNotes non-destructively (0 .corrupt-*, warns, preserves across commits & .bak recovery)", async () => {
		const dir = makeTempDir();
		const oversizedTopicNotes = "N".repeat(35_000);
		const oversizedCourseNotes = "G".repeat(15_000);
		const rawState: ExamPlannerState = {
			version: 2,
			revision: 5,
			courses: [makeSampleCourse({ courseNotes: oversizedCourseNotes })],
			topics: [makeSampleTopic({ notes: oversizedTopicNotes })],
		};

		// Strict validator still rejects by default, detailed allows with allowOversizedNotes
		assert.throws(() => validateStateRecords(rawState), /12000|32000|jegyzet|irányelv/i);
		const detailed = validateStateRecordsDetailed(rawState, { allowOversizedNotes: true });
		assert.equal(detailed.oversizedNoteCount, 2);

		// Non-string values ALWAYS throw even with allowOversized: true
		assert.throws(() => validateTopicNotes(123 as unknown, { allowOversized: true }), /szöveg/i);
		assert.throws(() => validateCourseNotes(456 as unknown, { allowOversized: true }), /szöveg/i);
		assert.throws(
			() =>
				validateStateRecordsDetailed(
					{ ...rawState, topics: [{ ...rawState.topics[0]!, notes: 999 }] },
					{ allowOversizedNotes: true },
				),
			/szöveg/i,
		);

		const statePath = path.join(dir, "exam-planner.json");
		fs.writeFileSync(statePath, JSON.stringify(rawState, null, "\t") + "\n", "utf8");

		const h = createHarness({ dataDirectory: dir });
		const dispose = activate(h.ctx);
		try {
			const snap = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(snap.state.topics[0]!.notes.length, 35_000);
			assert.equal(snap.state.courses[0]!.courseNotes?.length, 15_000);
			assert.ok(snap.recoveryWarning !== null);
			assert.equal(snap.recoveryWarning.corruptBackupFile, "");

			const corruptFiles = fs.readdirSync(dir).filter((f) => f.includes(".corrupt-"));
			assert.equal(corruptFiles.length, 0, "Oversized valid notes must NEVER trigger .corrupt-* quarantine");

			// Unrelated commit (momentum) preserves full oversized notes in BOTH primary and .bak
			await h.call<MomentumSnapshot>("update-momentum-state", {
				action: "set-sound",
				soundEnabled: false,
				todayIso: "2026-06-01",
			});

			const diskPrimary = JSON.parse(fs.readFileSync(statePath, "utf8")) as ExamPlannerState;
			const diskBak = JSON.parse(fs.readFileSync(path.join(dir, "exam-planner.json.bak"), "utf8")) as ExamPlannerState;
			assert.equal(diskPrimary.topics[0]!.notes.length, 35_000);
			assert.equal(diskPrimary.courses[0]!.courseNotes?.length, 15_000);
			assert.equal(diskBak.topics[0]!.notes.length, 35_000);
			assert.equal(diskBak.courses[0]!.courseNotes?.length, 15_000);
		} finally {
			dispose();
		}

		// Corrupt primary JSON with valid oversized .bak -> quarantines corrupt primary & restores full oversized notes from .bak!
		fs.writeFileSync(statePath, "{corrupt json", "utf8");
		const store = new ExamPlannerStore(dir);
		const recovered = store.load();
		assert.equal(recovered.state.topics[0]!.notes.length, 35_000);
		assert.equal(recovered.state.courses[0]!.courseNotes?.length, 15_000);
		assert.ok(recovered.recoveryWarning?.corruptBackupFile.includes(".corrupt-"));

		// version > 2 still throws fail-closed with 0 writes and 0 rename
		const dirV3 = makeTempDir();
		const v3Path = path.join(dirV3, "exam-planner.json");
		const v3Raw = JSON.stringify({ version: 3, revision: 1, courses: [], topics: [] });
		fs.writeFileSync(v3Path, v3Raw, "utf8");
		assert.throws(() => new ExamPlannerStore(dirV3).load(), /újabb verziójú/i);
		assert.equal(fs.readFileSync(v3Path, "utf8"), v3Raw);
		assert.equal(fs.readdirSync(dirV3).filter((f) => f.includes(".corrupt-")).length, 0);
	});
});

describe("lh-vd7 S2: Prompt-time budgeting, courseNotes & sourceAnchors launch wiring", () => {
	it("preserves <=8000 notes, truncates >8000 with topicId hint, injects courseNotes once (<=4000) & resolved sourceAnchors across legacy and smart launches", async () => {
		const course = makeSampleCourse({
			courseNotes: "Mindig kérj levezetést és geometriai intuíciót.\n" + "irányelv ".repeat(550),
			sources: [
				{
					id: "src-la",
					title: "Lineáris algebra jegyzet",
					relPath: "sources/c1/src-la.md",
					indexRelPath: "sources/c1/src-la.index.json",
					kind: "md",
					sha256: "a".repeat(64),
					indexed: true,
					addedAt: "2026-06-01T00:00:00.000Z",
				},
			],
		});
		const rich6700 = "tételrészlet ".repeat(515) + "END_6700";
		assert.ok(rich6700.length > 6500 && rich6700.length <= LAUNCH_TOPIC_NOTES_BUDGET);

		const topicUnderBudget = makeSampleTopic({
			id: "t-rich",
			notes: rich6700,
			sourceAnchors: [{ sourceId: "src-la", pageStart: 12, pageEnd: 18, heading: "Sajátvektorok" }],
		});

		const studyUnder = buildStudyPrompt(course, topicUnderBudget, undefined);
		const practiceUnder = buildPracticePrompt(course, topicUnderBudget, undefined);
		for (const p of [studyUnder, practiceUnder]) {
			assert.ok(p.includes("END_6700"), "6.7K notes must stay completely intact");
			assert.ok(p.includes('Forráshelyek: Lineáris algebra jegyzet (#src-la) [p. 12–18, "Sajátvektorok"]'));
			assert.equal((p.match(/Tantárgyi irányelvek:/g) ?? []).length, 1);
			const cnMatch = /Tantárgyi irányelvek: ([\s\S]+?)\nForráshelyek:/.exec(p)!;
			assert.ok(cnMatch[1]!.length <= LAUNCH_COURSE_NOTES_BUDGET);
			assert.ok(cnMatch[1]!.includes("exam_planner_get_context"));
		}

		const hugeTopic = makeSampleTopic({
			id: "t-huge",
			notes: "részletes-jegyzet ".repeat(650) + "TAIL_MARKER",
			sourceAnchors: [{ sourceId: "src-la", pageStart: 20, pageEnd: 25, heading: "Jordan-alak" }],
		});
		const studyHuge = buildStudyPrompt(course, hugeTopic, undefined);
		assert.equal(studyHuge.includes("TAIL_MARKER"), false);
		assert.ok(studyHuge.includes('exam_planner_get_context(scope:"topic", topicId:"t-huge")'));

		// Smart practice launch (both teach & practice) for manual topic
		const dir = makeTempDir();
		const h = createHarness({ dataDirectory: dir });
		const dispose = activate(h.ctx);
		try {
			const cRes = await h.call("save-course", {
				name: "Optika",
				color: "#06b6d4",
				examDate: "2026-06-28",
				courseNotes: "Fókusz: hullámoptika és interferencia képletek.",
				todayIso: "2026-06-01",
			});
			const courseId = cRes.state.courses[0]!.id;
			const sRes = await h.call("save-course-source", {
				courseId,
				sourceId: "optika-jegyzet",
				title: "Optika előadás",
				kind: "md",
				text: "# Interferencia\nKettős rés kísérlet.",
				todayIso: "2026-06-01",
			});
			assert.equal(sRes.state.courses[0]!.sources?.length, 1);

			const tRes = await h.call("save-topic", {
				courseId,
				title: "Interferencia",
				notes: "hullámhossz ".repeat(850) + "FINAL_OPTICS",
				sourceAnchors: [{ sourceId: "optika-jegyzet", pageStart: 5, pageEnd: 9, heading: "Interferencia" }],
				todayIso: "2026-06-01",
			});
			const topicId = tRes.state.topics[0]!.id;

			for (const sessionKind of ["teach", "practice"] as const) {
				const smart = await h.call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
					target: { kind: "topic", topicId },
					sessionKind,
					todayIso: "2026-06-01",
				});
				assert.equal((smart.prompt.match(/Tantárgyi irányelvek:/g) ?? []).length, 1);
				assert.ok(smart.prompt.includes("Fókusz: hullámoptika"));
				assert.ok(smart.prompt.includes('Forráshelyek: Optika előadás (#optika-jegyzet) [p. 5–9, "Interferencia"]'));
				assert.ok(smart.prompt.includes(`exam_planner_get_context(scope:"topic", topicId:"${topicId}")`));
				assert.equal(smart.prompt.includes("FINAL_OPTICS"), false);
			}

			const legacy = await h.call<PrepareSessionLaunchResult>("prepare-session-launch", {
				topicId,
				kind: "teach",
				todayIso: "2026-06-01",
			});
			assert.ok(legacy.prompt.includes("Tantárgyi irányelvek: Fókusz: hullámoptika"));
			assert.ok(legacy.prompt.includes('Forráshelyek: Optika előadás (#optika-jegyzet) [p. 5–9, "Interferencia"]'));
		} finally {
			dispose();
		}
	});
});

describe("lh-vd7 S3: exam_planner_get_context single vs multi-topic note scoping & courseNotes", () => {
	it("returns full notes for single-target linked/topic, truncates multi-topic/course/today to <=600, and strips courseNotes when includeNotes === false", async () => {
		const dir = makeTempDir();
		const h = createHarness({ dataDirectory: dir });
		const dispose = activate(h.ctx);
		try {
			const cRes = await h.call("save-course", {
				name: "Algoritmusok",
				color: "#22c55e",
				examDate: "2027-06-25",
				courseNotes: "Bizonyítás + aszimptotikus időkomplexitás mindig kell.",
				todayIso: "2026-06-01",
			});
			const courseId = cRes.state.courses[0]!.id;
			const longNotesA = "gráf-bejárás ".repeat(900) + "MARKER_A_END";
			const longNotesB = "dinamikus-prog ".repeat(900) + "MARKER_B_END";

			const t1Res = await h.call("save-topic", {
				courseId,
				title: "Gráfbejárások BFS",
				notes: longNotesA,
				linkedSessionIds: ["chat-single", "chat-multi"],
				todayIso: "2026-06-01",
			});
			const t1Id = t1Res.state.topics[0]!.id;

			const t2Res = await h.call("save-topic", {
				courseId,
				title: "Gráfbejárások DFS",
				notes: longNotesB,
				linkedSessionIds: ["chat-multi"],
				todayIso: "2026-06-01",
			});
			const t2Id = t2Res.state.topics[1]!.id;

			const getContextSingle = h.toolFactories[0]!
				.create({ chatId: "chat-single", agent: "teacher", sessionKindId: "teach" })
				.find((t) => t.name === "exam_planner_get_context")!;
			const getContextMulti = h.toolFactories[0]!
				.create({ chatId: "chat-multi", agent: "teacher", sessionKindId: "teach" })
				.find((t) => t.name === "exam_planner_get_context")!;

			const parsePayload = (res: Awaited<ReturnType<NativeTool["execute"]>>) => {
				const text = (res.content.find((p: { type: string }) => p.type === "text") as { text: string }).text;
				return JSON.parse(text) as Record<string, unknown>;
			};

			// 1. Single-target linked -> full notes + courseNotes
			const singleLinked = parsePayload(
				await getContextSingle.execute("c1", { scope: "linked" }, new AbortController().signal),
			);
			const linkedTopicsSingle = singleLinked.linkedTopics as Array<Record<string, unknown>>;
			assert.equal(linkedTopicsSingle.length, 1);
			assert.equal(linkedTopicsSingle[0]!.notes, longNotesA);
			assert.equal(linkedTopicsSingle[0]!.notesTruncated, undefined);
			assert.equal(linkedTopicsSingle[0]!.courseNotes, "Bizonyítás + aszimptotikus időkomplexitás mindig kell.");
			const overviewCourses = singleLinked.coursesOverview as Array<Record<string, unknown>>;
			assert.equal("courseNotes" in overviewCourses[0]!, false, "coursesOverview must stay compact");

			// 2. Single-target topic by topicId -> full notes + courseNotes
			const singleTopic = parsePayload(
				await getContextSingle.execute("c2", { scope: "topic", topicId: t2Id }, new AbortController().signal),
			);
			const singleTopicList = singleTopic.topics as Array<Record<string, unknown>>;
			assert.equal(singleTopicList[0]!.notes, longNotesB);
			assert.equal(singleTopicList[0]!.notesTruncated, undefined);
			assert.equal(singleTopicList[0]!.courseNotes, "Bizonyítás + aszimptotikus időkomplexitás mindig kell.");

			// 3. Multi-target linked (2 topics) -> truncated <= 600 + notesTruncated + notesTotalLen
			const multiLinked = parsePayload(
				await getContextMulti.execute("c3", { scope: "linked" }, new AbortController().signal),
			);
			const linkedTopicsMulti = multiLinked.linkedTopics as Array<Record<string, unknown>>;
			assert.equal(linkedTopicsMulti.length, 2);
			for (const item of linkedTopicsMulti) {
				assert.ok((item.notes as string).length <= CONTEXT_MULTI_TOPIC_NOTE_SNIPPET);
				assert.equal(item.notesTruncated, true);
				assert.ok((item.notesTotalLen as number) > 10_000);
			}

			// 4. Multi-target topic search -> truncated <= 600
			const multiTopic = parsePayload(
				await getContextSingle.execute("c4", { scope: "topic", query: "Gráfbejárások" }, new AbortController().signal),
			);
			const multiTopicList = multiTopic.topics as Array<Record<string, unknown>>;
			assert.equal(multiTopicList.length, 2);
			assert.equal(multiTopicList[0]!.notesTruncated, true);
			assert.ok((multiTopicList[0]!.notes as string).length <= CONTEXT_MULTI_TOPIC_NOTE_SNIPPET);

			// 5. scope:"today" -> truncated <= 600
			const todayRes = parsePayload(
				await getContextSingle.execute("c5", { scope: "today" }, new AbortController().signal),
			);
			const todayFocus = todayRes.todayFocus as Array<Record<string, unknown>>;
			assert.ok(todayFocus.length >= 1);
			assert.equal(todayFocus[0]!.notesTruncated, true);
			assert.ok((todayFocus[0]!.notes as string).length <= CONTEXT_MULTI_TOPIC_NOTE_SNIPPET);

			// 6. scope:"course" with includeNotes: true -> courseNotes ONCE on payload.course, NOT on topics[]
			const courseWithNotes = parsePayload(
				await getContextSingle.execute("c6", { scope: "course", courseId, includeNotes: true }, new AbortController().signal),
			);
			const courseObj = courseWithNotes.course as Record<string, unknown>;
			assert.equal(courseObj.courseNotes, "Bizonyítás + aszimptotikus időkomplexitás mindig kell.");
			const courseTopics = courseWithNotes.topics as Array<Record<string, unknown>>;
			assert.equal(courseTopics.length, 2);
			for (const item of courseTopics) {
				assert.equal("courseNotes" in item, false, "courseNotes must not duplicate on topics[] in scope:'course'");
				assert.equal(item.notesTruncated, true);
				assert.ok((item.notes as string).length <= CONTEXT_MULTI_TOPIC_NOTE_SNIPPET);
				assert.equal(item.notesTotalLen, item.topicId === t1Id ? longNotesA.length : longNotesB.length);
			}

			// 7. scope:"course" with includeNotes: false -> STRIPS courseNotes from payload.course!
			const courseWithoutNotes = parsePayload(
				await getContextSingle.execute("c7", { scope: "course", courseId, includeNotes: false }, new AbortController().signal),
			);
			const strippedCourse = courseWithoutNotes.course as Record<string, unknown>;
			assert.equal("courseNotes" in strippedCourse, false, "courseNotes must be stripped when includeNotes === false");
			const strippedTopics = courseWithoutNotes.topics as Array<Record<string, unknown>>;
			for (const item of strippedTopics) {
				assert.equal("notes" in item, false);
				assert.equal("courseNotes" in item, false);
			}
		} finally {
			dispose();
		}
	});
});

describe("lh-vd7 S4: Course.courseNotes lifecycle across save-course, backup (<=10 MiB) & ExamBundle ZIP", () => {
	it("omits empty courseNotes, preserves when absent on update & withStatePreserved, round-trips through JSON backup (>2 MiB) and ZIP merge/replace", async () => {
		const dir = makeTempDir();
		const h = createHarness({ dataDirectory: dir });
		const dispose = activate(h.ctx);
		try {
			// 1. Empty / whitespace courseNotes omitted
			const cEmpty = await h.call("save-course", {
				name: "Analízis",
				color: "#3b82f6",
				examDate: "2026-06-22",
				courseNotes: "   \n  ",
				todayIso: "2026-06-01",
			});
			const courseId = cEmpty.state.courses[0]!.id;
			assert.equal("courseNotes" in cEmpty.state.courses[0]!, false);

			// 2. Set courseNotes -> update without courseNotes key preserves it -> withStatePreserved preserves it
			const cSet = await h.call("save-course", {
				id: courseId,
				name: "Analízis",
				color: "#3b82f6",
				examDate: "2026-06-22",
				courseNotes: "Tételbizonyítás + ellenpéldák kiemelve.",
				todayIso: "2026-06-01",
			});
			assert.equal(cSet.state.courses[0]!.courseNotes, "Tételbizonyítás + ellenpéldák kiemelve.");

			const cUpdatedName = await h.call("save-course", {
				id: courseId,
				name: "Analízis II.",
				color: "#3b82f6",
				examDate: "2026-06-22",
				todayIso: "2026-06-01",
			});
			assert.equal(cUpdatedName.state.courses[0]!.courseNotes, "Tételbizonyítás + ellenpéldák kiemelve.");
			const preserved = withStatePreserved(cUpdatedName.state, {});
			assert.equal(preserved.courses[0]!.courseNotes, "Tételbizonyítás + ellenpéldák kiemelve.");

			// 3. JSON backup round-trip (including >2 MiB payload under 10 MiB cap)
			const exported = await h.call<ExportBackupResult>("export-backup", {});
			assert.equal(exported.backup.courses[0]!.courseNotes, "Tételbizonyítás + ellenpéldák kiemelve.");

			const largeTopics: Topic[] = [];
			for (let i = 0; i < 85; i += 1) {
				largeTopics.push(
					makeSampleTopic({
						id: `big-t-${i}`,
						courseId,
						order: i,
						title: `Tétel ${i}`,
						notes: `N${i}_` + "x".repeat(28_000),
					}),
				);
			}
			const bigBackupJson = JSON.stringify({
				format: BACKUP_FORMAT,
				version: 1,
				exportedAt: "2026-06-01T12:00:00.000Z",
				courses: [cUpdatedName.state.courses[0]!],
				topics: largeTopics,
			});
			assert.ok(Buffer.byteLength(bigBackupJson, "utf8") > 2 * 1024 * 1024);
			assert.ok(Buffer.byteLength(bigBackupJson, "utf8") < MAX_BACKUP_BYTES);
			const validatedBig = validateBackupPayload(bigBackupJson);
			assert.equal(validatedBig.courses[0]!.courseNotes, "Tételbizonyítás + ellenpéldák kiemelve.");
			assert.equal(validatedBig.topics.length, 85);

			// 4. Clear courseNotes via empty string omits key
			const cCleared = await h.call("save-course", {
				id: courseId,
				name: "Analízis II.",
				color: "#3b82f6",
				examDate: "2026-06-22",
				courseNotes: "",
				todayIso: "2026-06-01",
			});
			assert.equal("courseNotes" in cCleared.state.courses[0]!, false);
		} finally {
			dispose();
		}

		// 5. ExamBundleService export & merge/replace round-trip
		const bundleDir = makeTempDir("exam-planner-vd7-bundle-");
		const sourceStore = new SourceStore(bundleDir);
		const bundleService = new ExamBundleService(bundleDir, sourceStore);

		const srcCourse = makeSampleCourse({ id: "math-1", courseNotes: "Exportált tantárgyi irányelv." });
		const exportBeg = bundleService.beginExport({
			course: srcCourse,
			topics: [makeSampleTopic({ id: "t-b1", courseId: "math-1" })],
			questions: [],
			includeSources: false,
			includeAssets: false,
		});
		const chunks: Buffer[] = [];
		for (let seq = 0; seq < exportBeg.chunkCount; seq += 1) {
			const ch = bundleService.readExportChunk({ exportId: exportBeg.exportId, seq });
			chunks.push(Buffer.from(ch.base64, "base64"));
		}
		const zipBuf = Buffer.concat(chunks);

		const importZip = (buf: Buffer, mode: "merge" | "replace", baseState: ExamPlannerState) => {
			const hash = createHash("sha256").update(buf).digest("hex");
			const beg = bundleService.beginImport({ totalBytes: buf.byteLength, sha256: hash, mode });
			bundleService.appendImportChunk({ uploadId: beg.uploadId, seq: 0, base64: buf.toString("base64") });
			const committed = bundleService.commitUpload(beg.uploadId);
			return bundleService.applyImportedBundle({
				commitResult: committed,
				state: baseState,
				qBankState: { version: 1, revision: 0, questions: [], styleProfileByContainer: {} },
				todayIso: "2026-06-01",
				collectValidTargetKeys: () => new Set(),
			});
		};

		const emptyState: ExamPlannerState = { version: 2, revision: 0, courses: [], topics: [] };
		const importedWithNotes = importZip(zipBuf, "replace", emptyState);
		assert.equal(importedWithNotes.nextState.courses[0]!.courseNotes, "Exportált tantárgyi irányelv.");

		// Bundle WITHOUT courseNotes: merge preserves existing, replace clears it!
		const noNotesZip = createZipBuffer([
			{
				path: "manifest.json",
				data: Buffer.from(
					JSON.stringify({
						schemaVersion: 1,
						bundleId: "bundle_no_notes",
						course: { id: "math-1", name: "Lineáris algebra", examDate: "2026-06-20" },
					}),
					"utf8",
				),
			},
			{ path: "topics.json", data: Buffer.from("[]", "utf8") },
		]);

		const mergedNoNotes = importZip(noNotesZip, "merge", importedWithNotes.nextState);
		assert.equal(mergedNoNotes.nextState.courses[0]!.courseNotes, "Exportált tantárgyi irányelv.");

		const replacedNoNotes = importZip(noNotesZip, "replace", importedWithNotes.nextState);
		assert.equal("courseNotes" in replacedNoNotes.nextState.courses[0]!, false);
	});
});

describe("lh-vd7 S5: External-edit protection (real C-03 E2E, sha256, question-bank, fail-closed & warning lifecycle)", () => {
	it("C-03 E2E: preserves external exam-planner.json notes & courseNotes across update-momentum-state (record-away & record-telemetry) and emits state-changed", async () => {
		const dir = makeTempDir();
		const h = createHarness({ dataDirectory: dir });
		const dispose = activate(h.ctx);
		try {
			const cRes = await h.call("save-course", {
				name: "Gráfelmélet",
				color: "#3b82f6",
				examDate: "2027-06-25",
			});
			const courseId = cRes.state.courses[0]!.id;
			const tRes = await h.call("save-topic", {
				courseId,
				title: "Euler-út és Hamilton-kör",
				notes: "Eredeti rövid jegyzet.",
			});
			const topicId = tRes.state.topics[0]!.id;
			const eventsBefore = h.emitted.filter((e) => e.topic === "state-changed").length;

			// External process edits exam-planner.json on disk while activate() is running!
			const statePath = path.join(dir, "exam-planner.json");
			const onDisk = JSON.parse(fs.readFileSync(statePath, "utf8")) as ExamPlannerState;
			onDisk.courses[0]!.courseNotes = "KÜLSŐ_IRÁNYELV_V1: bizonyítás minden tételnél.";
			onDisk.topics[0]!.notes = "KÜLSŐ_JEGYZET_V1: " + "részlet ".repeat(900);
			fs.writeFileSync(statePath, JSON.stringify(onDisk, null, "\t") + "\n", "utf8");

			// Now UI sends record-away AND record-telemetry momentum updates!
			const nowMs = Date.now();
			await h.call<MomentumSnapshot>("update-momentum-state", {
				action: "record-away",
				awayIntervals: [{ startMs: nowMs - 60_000, endMs: nowMs - 20_000 }],
				batchId: "batch-away-1",
			});
			await h.call<MomentumSnapshot>("update-momentum-state", {
				action: "record-telemetry",
				microGlances: [{ startMs: nowMs - 10_000, endMs: nowMs - 7_000 }],
				appOpenDelta: 1,
				bootId: "boot-1",
				batchId: "batch-tel-1",
			});

			// Verify external edits are PRESERVED in primary AND .bak AND momentum was persisted!
			const afterPrimary = JSON.parse(fs.readFileSync(statePath, "utf8")) as ExamPlannerState;
			const afterBak = JSON.parse(fs.readFileSync(path.join(dir, "exam-planner.json.bak"), "utf8")) as ExamPlannerState;
			for (const persisted of [afterPrimary, afterBak]) {
				assert.equal(persisted.courses[0]!.courseNotes, "KÜLSŐ_IRÁNYELV_V1: bizonyítás minden tételnél.");
				assert.equal(persisted.topics[0]!.id, topicId);
				assert.ok(persisted.topics[0]!.notes.startsWith("KÜLSŐ_JEGYZET_V1:"));
				assert.equal(persisted.momentum?.awayIntervals?.length, 1);
				assert.equal(persisted.momentum?.microGlanceCount, 1);
				assert.equal(persisted.momentum?.appOpenCount, 1);
			}
			const eventsAfter = h.emitted.filter((e) => e.topic === "state-changed").length;
			assert.ok(eventsAfter > eventsBefore, "state-changed must be emitted on reload/commit");
		} finally {
			dispose();
		}
	});

	it("detects equal-length same-mtimeMs edits via sha256 and reloads external question-bank.json across RPCs & exam_planner_sample_questions", async () => {
		const dir = makeTempDir();
		const h = createHarness({ dataDirectory: dir });
		const dispose = activate(h.ctx);
		try {
			const cRes = await h.call("save-course", {
				name: "Valószínűségszámítás",
				color: "#f59e0b",
				examDate: "2026-06-30",
				todayIso: "2026-06-01",
			});
			const courseId = cRes.state.courses[0]!.id;
			const tRes = await h.call("save-topic", {
				courseId,
				title: "Bayes-tétel",
				notes: "TOKEN_AAAA",
				todayIso: "2026-06-01",
			});
			const topicId = tRes.state.topics[0]!.id;

			// Equal-length same-mtimeMs edit on exam-planner.json
			const statePath = path.join(dir, "exam-planner.json");
			const origStat = fs.statSync(statePath);
			const origText = fs.readFileSync(statePath, "utf8");
			const patchedText = origText.replace("TOKEN_AAAA", "TOKEN_ZZZZ");
			assert.equal(Buffer.byteLength(patchedText, "utf8"), Buffer.byteLength(origText, "utf8"));
			fs.writeFileSync(statePath, patchedText, "utf8");
			fs.utimesSync(statePath, origStat.atime, origStat.mtime);

			const refreshed = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(refreshed.state.topics[0]!.notes, "TOKEN_ZZZZ");

			// External write to question-bank.json while activate() is running
			const qBankPath = path.join(dir, "question-bank.json");
			const extQBank: QuestionBankState = {
				version: 1,
				revision: 3,
				questions: [
					{
						id: "q_ext_1",
						containerId: courseId,
						targetKey: `topic:${topicId}`,
						text: "Számítsd ki a feltételes valószínűséget a Bayes-tétellel!",
						questionType: "számítás",
						difficulty: "medium",
						sourceName: "külső-vizsgasor",
						createdAt: "2026-06-01T10:00:00.000Z",
					},
				],
				styleProfileByContainer: { [courseId]: "Számításos és bizonyításos feladatok." },
			};
			fs.writeFileSync(qBankPath, JSON.stringify(extQBank, null, "\t") + "\n", "utf8");

			const qbRpc = await h.call<GetQuestionBankResult>("get-question-bank", { containerId: courseId });
			assert.equal(qbRpc.questions.length, 1);
			assert.equal(qbRpc.questions[0]!.id, "q_ext_1");

			const qbExport = await h.call<ExportQuestionBankResult>("export-question-bank", {});
			assert.equal(qbExport.count, 1);
			assert.ok(qbExport.json.includes("q_ext_1"));

			const practiceTools = h.toolFactories[0]!.create({ chatId: "chat-1", agent: "practice", sessionKindId: "practice" });
			const sampleTool = practiceTools.find((t) => t.name === "exam_planner_sample_questions")!;
			const sampleRes = await sampleTool.execute(
				"tc-sample-ext",
				{ targetKey: `topic:${topicId}`, count: 3 },
				new AbortController().signal,
			);
			const sampleText = (sampleRes.content.find((p: { type: string }) => p.type === "text") as { text: string }).text;
			assert.ok(sampleText.includes("q_ext_1"));
			assert.ok(sampleText.includes("Bayes-tétellel"));
		} finally {
			dispose();
		}
	});

	it("aborts mutations fail-closed with 0 disk writes & 0 .corrupt-* on partial JSON, external deletion, or oversized question-bank.json, and enforces warning lifecycle", async () => {
		// Transient Windows I/O code classification
		assert.equal(isTransientIoError(Object.assign(new Error("busy"), { code: "EBUSY" })), true);
		assert.equal(isTransientIoError(Object.assign(new Error("perm"), { code: "EPERM" })), true);
		assert.equal(isTransientIoError(Object.assign(new Error("access"), { code: "EACCES" })), true);
		assert.equal(isTransientIoError(Object.assign(new Error("missing"), { code: "ENOENT" })), true);
		assert.equal(isTransientIoError(new Error("plain")), false);

		const dir = makeTempDir();
		const h = createHarness({ dataDirectory: dir });
		const dispose = activate(h.ctx);
		try {
			const cRes = await h.call("save-course", {
				name: "Kombinatorika",
				color: "#a855f7",
				examDate: "2026-06-29",
				todayIso: "2026-06-01",
			});
			const courseId = cRes.state.courses[0]!.id;
			await h.call("save-topic", {
				courseId,
				title: "Generátorfüggvények",
				notes: "Kezdeti jegyzet.",
				todayIso: "2026-06-01",
			});

			const statePath = path.join(dir, "exam-planner.json");
			const validDiskBefore = fs.readFileSync(statePath, "utf8");

			// 1. Partial/corrupt JSON on disk: read serves in-memory (0 quarantine), write aborts fail-closed (0 writes, 0 quarantine)
			const partialJson = '{"version": 1, "revision": ';
			fs.writeFileSync(statePath, partialJson, "utf8");

			const readDuringPartial = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(readDuringPartial.state.topics[0]!.notes, "Kezdeti jegyzet.");
			assert.equal(fs.readdirSync(dir).filter((f) => f.includes(".corrupt-")).length, 0);

			await assert.rejects(
				() =>
					h.call("update-momentum-state", {
						action: "set-sound",
						soundEnabled: false,
						todayIso: "2026-06-01",
					}),
				/megszakítva|Hibás JSON/i,
			);
			assert.equal(fs.readFileSync(statePath, "utf8"), partialJson, "Corrupt external file must not be overwritten");
			assert.equal(fs.readdirSync(dir).filter((f) => f.includes(".corrupt-")).length, 0);

			// 2. External deletion: write aborts fail-closed, 0 writes, 0 quarantine
			fs.unlinkSync(statePath);
			await assert.rejects(
				() =>
					h.call("save-topic", {
						courseId,
						title: "Nem menthető",
						todayIso: "2026-06-01",
					}),
				/törölve|megszakítva/i,
			);
			assert.equal(fs.existsSync(statePath), false, "Deleted state file must not be recreated by failed commit");

			// 3. Restore valid state with oversized notes -> sets warning (corruptBackupFile === ""); trim back -> clears warning!
			const oversizedObj = JSON.parse(validDiskBefore) as ExamPlannerState;
			oversizedObj.topics[0]!.notes = "O".repeat(35_000);
			fs.writeFileSync(statePath, JSON.stringify(oversizedObj, null, "\t") + "\n", "utf8");

			const snapOversized = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(snapOversized.state.topics[0]!.notes.length, 35_000);
			assert.equal(snapOversized.recoveryWarning?.corruptBackupFile, "");

			oversizedObj.topics[0]!.notes = "Rövidített jegyzet.";
			fs.writeFileSync(statePath, JSON.stringify(oversizedObj, null, "\t") + "\n", "utf8");
			const snapTrimmed = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(snapTrimmed.state.topics[0]!.notes, "Rövidített jegyzet.");
			assert.equal(snapTrimmed.recoveryWarning, null, "Clearing oversized notes externally must clear '' warning");

			// 4. Oversized > 4 MiB question-bank.json: read serves in-memory (0 quarantine), write aborts fail-closed!
			const qBankPath = path.join(dir, "question-bank.json");
			const qbDirect = new QuestionBankStore(dir);
			qbDirect.load();
			fs.writeFileSync(qBankPath, "Q".repeat(MAX_QUESTION_BANK_BYTES + 1024), "utf8");
			assert.equal(qbDirect.hasExternalDiskChange(), true);
			const qbReloadOversized = qbDirect.reloadIfChangedOnDisk();
			assert.equal(qbReloadOversized.changed, true);
			assert.ok("error" in qbReloadOversized);
			const qbRead = await h.call<GetQuestionBankResult>("get-question-bank", { containerId: courseId });
			assert.equal(qbRead.questions.length, 0);
			assert.equal(fs.readdirSync(dir).filter((f) => f.includes(".corrupt-")).length, 0);

			await assert.rejects(
				() =>
					h.call("update-style-profile", {
						containerId: courseId,
						styleProfile: "Teszt stílus",
						todayIso: "2026-06-01",
					}),
				/4 MiB|megszakítva/i,
			);
			assert.equal(fs.readdirSync(dir).filter((f) => f.includes(".corrupt-")).length, 0);
			fs.unlinkSync(qBankPath);
		} finally {
			dispose();
		}

		// 5. Undismissed .corrupt-* startup warning is PRESERVED across valid external reload!
		const dirCorrupt = makeTempDir();
		fs.writeFileSync(path.join(dirCorrupt, "exam-planner.json"), "{broken", "utf8");
		const h2 = createHarness({ dataDirectory: dirCorrupt });
		const dispose2 = activate(h2.ctx);
		try {
			const initSnap = await h2.call("get-state", { todayIso: "2026-06-01" });
			assert.ok(initSnap.recoveryWarning?.corruptBackupFile.includes(".corrupt-"));
			const origCorruptFile = initSnap.recoveryWarning!.corruptBackupFile;

			// External valid reload with normal notes
			const validExternal: ExamPlannerState = {
				version: 2,
				revision: 2,
				courses: [makeSampleCourse()],
				topics: [makeSampleTopic({ notes: "Normál jegyzet." })],
			};
			fs.writeFileSync(
				path.join(dirCorrupt, "exam-planner.json"),
				JSON.stringify(validExternal, null, "\t") + "\n",
				"utf8",
			);

			const afterReload = await h2.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(afterReload.state.topics[0]!.notes, "Normál jegyzet.");
			assert.equal(
				afterReload.recoveryWarning?.corruptBackupFile,
				origCorruptFile,
				"Undismissed .corrupt-* warning must NOT be cleared by external reload",
			);

			const afterDismiss = await h2.call("dismiss-recovery-warning", { todayIso: "2026-06-01" });
			assert.equal(afterDismiss.recoveryWarning, null);
		} finally {
			dispose2();
		}
	});
});

describe("lh-vd7 S6: Seeded property tests (250 cases) — UTF-16 surrogate safety, budgets & sha256 detection", () => {
	it("preserves UTF-16 well-formedness, budget bounds, and clean boundary cuts across 250 randomized inputs (0..40_000 chars)", () => {
		const rng = createMulberry32(0x20260707);
		const tokens = [
			"együttható",
			"mátrix",
			"határérték",
			"integrál",
			"😀",
			"🚀",
			"🎯",
			"🧪",
			"📐",
			"∑",
			"αβγ",
			"\n",
			" ",
		];

		for (let i = 0; i < 250; i += 1) {
			const targetLen =
				i < 40
					? i
					: i < 90
						? 590 + (i % 30)
						: i < 150
							? 3985 + (i % 40)
							: i < 210
								? 7950 + (i % 120)
								: Math.floor(rng() * 40_000);

			// Construct valid UTF-16 string with emojis placed near boundaries
			const parts: string[] = [];
			let curLen = 0;
			const denseMode = i % 3 === 0;
			while (curLen < targetLen) {
				const tok = denseMode
					? i % 2 === 0
						? "😀"
						: "a😀"
					: tokens[Math.floor(rng() * tokens.length)]!;
				parts.push(tok);
				curLen += tok.length;
			}
			const sample = parts.join("");
			assert.equal(hasLoneSurrogate(sample), false);

			const launchTopic = formatLaunchNotes(sample, LAUNCH_TOPIC_NOTES_BUDGET, "t-prop");
			assert.ok(launchTopic.length <= LAUNCH_TOPIC_NOTES_BUDGET, `case ${i}: topic len ${launchTopic.length}`);
			assert.equal(hasLoneSurrogate(launchTopic), false, `case ${i}: lone surrogate in launchTopic`);

			const launchCourse = formatLaunchCourseNotes(sample, LAUNCH_COURSE_NOTES_BUDGET);
			assert.ok(launchCourse.length <= LAUNCH_COURSE_NOTES_BUDGET, `case ${i}: course len ${launchCourse.length}`);
			assert.equal(hasLoneSurrogate(launchCourse), false, `case ${i}: lone surrogate in launchCourse`);

			const multiSnippet = truncateCleanAtBoundary(sample, CONTEXT_MULTI_TOPIC_NOTE_SNIPPET, "…");
			assert.ok(multiSnippet.length <= CONTEXT_MULTI_TOPIC_NOTE_SNIPPET, `case ${i}: snippet len ${multiSnippet.length}`);
			assert.equal(hasLoneSurrogate(multiSnippet), false, `case ${i}: lone surrogate in multiSnippet`);

			// Tiny maxLen edge cases right inside emoji code units
			const tinyMax = (i % 7) + 1;
			const tinyCut = truncateCleanAtBoundary(sample, tinyMax, "…");
			assert.ok(tinyCut.length <= tinyMax);
			assert.equal(hasLoneSurrogate(tinyCut), false, `case ${i}: lone surrogate in tinyCut(${tinyMax})`);
		}

		// Anchor formatter property check with emoji headings
		const anchorOut = formatCompactSourceAnchors(
			Array.from({ length: 20 }, (_, idx) => ({
				sourceId: "s1",
				pageStart: idx + 1,
				pageEnd: idx + 3,
				heading: `Fejezet ${idx} 🚀🎯 ${"szöveg ".repeat(8)}`,
			})),
			[
				{
					id: "s1",
					title: "Matematika jegyzet 📐",
					relPath: "sources/c1/s1.md",
					indexRelPath: "sources/c1/s1.index.json",
					kind: "md",
					sha256: "b".repeat(64),
					indexed: true,
					addedAt: "2026-06-01T00:00:00.000Z",
				},
			],
			800,
		);
		assert.ok(anchorOut.length <= 800);
		assert.equal(hasLoneSurrogate(anchorOut), false);
	});

	it("sha256 fingerprint detects 100% of equal-length same-mtimeMs 1-character edits", () => {
		const dir = makeTempDir();
		const store = new ExamPlannerStore(dir);
		const baseState: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [makeSampleCourse()],
			topics: [makeSampleTopic({ notes: "A".repeat(200) })],
		};
		store.save(baseState);
		const baseStat = fs.statSync(store.statePath);
		const baseText = fs.readFileSync(store.statePath, "utf8");
		const idx = baseText.indexOf("A".repeat(20));
		assert.ok(idx >= 0);

		for (let pos = 0; pos < 20; pos += 1) {
			const mutated = baseText.slice(0, idx + pos) + "B" + baseText.slice(idx + pos + 1);
			assert.equal(Buffer.byteLength(mutated, "utf8"), Buffer.byteLength(baseText, "utf8"));
			fs.writeFileSync(store.statePath, mutated, "utf8");
			fs.utimesSync(store.statePath, baseStat.atime, baseStat.mtime);
			assert.equal(store.hasExternalDiskChange(), true, `Must detect 1-char edit at offset ${pos}`);
			const reload = store.reloadIfChangedOnDisk();
			assert.equal(reload.changed, true);
			assert.ok("result" in reload);
			assert.equal(store.hasExternalDiskChange(), false);
		}
	});
});
