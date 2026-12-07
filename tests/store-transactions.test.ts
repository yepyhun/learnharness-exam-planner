import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { QuestionBankStore } from "../src/question-bank.ts";
import {
	ExamPlannerStore,
	buildPrunedStateAfterRefChange,
	withStatePreserved,
	type CompanionSyncResult,
} from "../src/store.ts";
import {
	BACKUP_FORMAT,
	EXAM_PLANNER_STATE_VERSION,
	MAX_TOPIC_NOTES_LEN,
	type ExamPlannerBackupPayload,
	type ExamPlannerState,
	type MomentumPersistedState,
	type QuestionBankState,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "exam-planner-tx-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function listCorruptFiles(dir: string): string[] {
	return fs.readdirSync(dir).filter((f) => f.includes(".corrupt-"));
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("EARS-ST-01: FIFO serialization & non-poisoning failure isolation", () => {
	it("executes concurrent transact() calls strictly in FIFO order with monotonic revisions and zero lost updates", async () => {
		const dir = makeTempDir();
		const revisions: number[] = [];
		const store = new ExamPlannerStore(dir, {
			onStateChanged: (rev) => revisions.push(rev),
		});
		store.load();

		const order: string[] = [];
		const p1 = store.transact(async (tx) => {
			order.push("start-1");
			await new Promise((r) => setTimeout(r, 25));
			const course = tx.upsertCourse(
				{ name: "Analízis 1", color: "#2563eb", examDate: "2026-06-20" },
				"2026-05-01",
			);
			order.push("end-1");
			return course;
		});
		const p2 = store.transact((tx) => {
			order.push("start-2");
			const course = tx.upsertCourse(
				{ name: "Lineáris algebra", color: "#16a34a", examDate: "2026-06-25" },
				"2026-05-01",
			);
			order.push("end-2");
			return course;
		});
		const p3 = store.transact((tx) => {
			order.push("start-3");
			const c1 = tx.state.courses[0]!;
			const topic = tx.upsertTopic({ courseId: c1.id, title: "Határérték" }, "2026-05-01");
			order.push("end-3");
			return topic;
		});

		const [c1, c2, t1] = await Promise.all([p1, p2, p3]);
		assert.deepEqual(order, ["start-1", "end-1", "start-2", "end-2", "start-3", "end-3"]);
		assert.equal(store.getState().courses.length, 2);
		assert.equal(store.getState().topics.length, 1);
		assert.equal(store.getState().courses[0]!.id, c1.id);
		assert.equal(store.getState().courses[1]!.id, c2.id);
		assert.equal(store.getState().topics[0]!.id, t1.id);
		assert.equal(store.getState().revision, 3);
		assert.deepEqual(revisions, [1, 2, 3]);

		// Verify disk persistence via fresh load
		const fresh = new ExamPlannerStore(dir).load();
		assert.equal(fresh.state.revision, 3);
		assert.equal(fresh.state.courses.length, 2);
		assert.equal(fresh.state.topics.length, 1);
	});

	it("does not poison the FIFO queue when a transaction throws synchronously or rejects asynchronously", async () => {
		const dir = makeTempDir();
		const store = new ExamPlannerStore(dir);
		store.load();

		const p1 = store.transact(() => {
			throw new Error("sync boom");
		});
		const p2 = store.transact(async () => {
			await new Promise((r) => setTimeout(r, 10));
			throw new Error("async boom");
		});
		const p3 = store.transact((tx) =>
			tx.upsertCourse({ name: "Túlélt tárgy", color: "#ea580c", examDate: "2026-07-01" }, "2026-05-01"),
		);

		await assert.rejects(p1, /sync boom/);
		await assert.rejects(p2, /async boom/);
		const course = await p3;
		assert.equal(course.name, "Túlélt tárgy");
		assert.equal(store.getState().revision, 1);
		assert.equal(store.getState().courses.length, 1);
	});
});

describe("EARS-ST-02: Atomic rollback on validation and domain errors", () => {
	it("leaves in-memory state, disk file, and onStateChanged untouched when validation or domain constraints fail", async () => {
		const dir = makeTempDir();
		const emitted: number[] = [];
		const store = new ExamPlannerStore(dir, {
			onStateChanged: (rev) => emitted.push(rev),
		});
		store.load();

		const course = await store.transact((tx) =>
			tx.upsertCourse(
				{ name: "Fizika 1", color: "#2563eb", examDate: "2026-06-15", linkedPathId: "path-phys" },
				"2026-05-01",
			),
		);
		const topic = await store.transact((tx) =>
			tx.upsertTopic(
				{ courseId: course.id, title: "Harmonikus rezgés", notes: "a".repeat(MAX_TOPIC_NOTES_LEN - 10) },
				"2026-05-01",
			),
		);
		const proposal = await store.transact((tx) =>
			tx.createProposal({
				chatId: "chat-1",
				toolCallId: "tc-1",
				topicId: topic.id,
				proposedStatus: "understood",
				proposedConfidence: 8,
				reason: "Jó válasz",
				noteAppend: "x".repeat(50),
				linkCurrentSession: true,
			}),
		);

		const revBefore = store.getState().revision;
		const diskBefore = fs.readFileSync(store.statePath, "utf8");
		emitted.length = 0;

		// 1. Invalid color
		await assert.rejects(
			store.transact((tx) =>
				tx.upsertCourse({ name: "Rossz", color: "blue", examDate: "2026-06-15" }, "2026-05-01"),
			),
		);
		// 2. Duplicate linkedPathId
		await assert.rejects(
			store.transact((tx) =>
				tx.upsertCourse(
					{ name: "Ütköző", color: "#16a34a", examDate: "2026-06-15", linkedPathId: "path-phys" },
					"2026-05-01",
				),
			),
			/már össze van kapcsolva/,
		);
		// 3. applyProposal notes overflow -> proposal stays pending, 0 writes
		await assert.rejects(
			store.transact((tx) => tx.applyProposal({ proposalId: proposal.id }, "2026-05-02")),
		);
		// 4. Non-existent course / topic delete
		await assert.rejects(store.transact((tx) => tx.deleteCourse("missing-course")));
		await assert.rejects(store.transact((tx) => tx.deleteTopic("missing-topic")));

		assert.equal(store.getState().revision, revBefore);
		assert.equal(store.getState().proposals?.[0]?.status, "pending");
		assert.equal(fs.readFileSync(store.statePath, "utf8"), diskBefore);
		assert.deepEqual(emitted, []);
	});
});

describe("EARS-ST-03: Rollback on I/O failure, mid-tx external disk edit, and AbortSignal", () => {
	it("does not mutate in-memory state, lastFingerprint, or emit onStateChanged when .bak write fails inside save()", async () => {
		const dir = makeTempDir();
		const emitted: number[] = [];
		const store = new ExamPlannerStore(dir, {
			onStateChanged: (rev) => emitted.push(rev),
		});
		store.load();
		await store.transact((tx) =>
			tx.upsertCourse({ name: "Kezdeti", color: "#2563eb", examDate: "2026-06-20" }, "2026-05-01"),
		);

		const stateBefore = store.getState();
		const fpBefore = store.getLastFingerprint();
		emitted.length = 0;

		// Replace .bak file with a directory so backup write fails inside save()
		fs.rmSync(store.backupPath, { force: true });
		fs.mkdirSync(store.backupPath);

		await assert.rejects(
			store.transact((tx) =>
				tx.upsertCourse({ name: "Második", color: "#16a34a", examDate: "2026-06-25" }, "2026-05-01"),
			),
		);

		assert.equal(store.getState(), stateBefore);
		assert.equal(store.getState().revision, 1);
		assert.equal(store.getState().courses.length, 1);
		assert.deepEqual(store.getLastFingerprint(), fpBefore);
		assert.deepEqual(emitted, []);
	});

	it("aborts commit fail-closed if exam-planner.json changes externally mid-transaction", async () => {
		const dir = makeTempDir();
		const emitted: number[] = [];
		const store = new ExamPlannerStore(dir, {
			onStateChanged: (rev) => emitted.push(rev),
		});
		store.load();
		await store.transact((tx) =>
			tx.upsertCourse({ name: "Első", color: "#2563eb", examDate: "2026-06-20" }, "2026-05-01"),
		);
		const revBefore = store.getState().revision;
		emitted.length = 0;

		const externalState: ExamPlannerState = withStatePreserved(store.getState(), {
			revision: 99,
			courses: [
				...store.getState().courses,
				{
					id: "course_ext",
					name: "Külső tárgy",
					color: "#9333ea",
					examDate: "2026-07-01",
					bufferDays: 3,
					dailyTarget: 2,
					createdAt: "2026-05-01T00:00:00.000Z",
					updatedAt: "2026-05-01T00:00:00.000Z",
				},
			],
		});
		const externalRaw = JSON.stringify(externalState, null, "\t") + "\n";

		await assert.rejects(
			store.transact((tx) => {
				// External writer modifies exam-planner.json mid-transaction
				fs.writeFileSync(store.statePath, externalRaw, "utf8");
				tx.upsertCourse({ name: "Ütköző írás", color: "#dc2626", examDate: "2026-06-30" }, "2026-05-01");
			}),
			/Külső módosítás észlelve az exam-planner\.json fájlban a mentés előtt; a felülírás megszakítva\./,
		);

		assert.equal(store.getState().revision, revBefore);
		assert.deepEqual(emitted, []);
		// External edit on disk was NOT overwritten
		assert.equal(fs.readFileSync(store.statePath, "utf8"), externalRaw);
	});

	it("rejects both pre-aborted and mid-transaction aborted AbortSignal without mutating state or disk", async () => {
		const dir = makeTempDir();
		const ac = new AbortController();
		const emitted: number[] = [];
		const store = new ExamPlannerStore(dir, {
			signal: ac.signal,
			onStateChanged: (rev) => emitted.push(rev),
		});
		store.load();
		await store.transact((tx) =>
			tx.upsertCourse({ name: "Alap", color: "#2563eb", examDate: "2026-06-20" }, "2026-05-01"),
		);
		const diskBefore = fs.readFileSync(store.statePath, "utf8");
		emitted.length = 0;

		// Mid-transaction abort before commit
		await assert.rejects(
			store.transact((tx) => {
				ac.abort();
				tx.upsertCourse({ name: "Megszakított", color: "#16a34a", examDate: "2026-06-25" }, "2026-05-01");
			}),
			/A plugin deaktiválva lett, a mentés megszakítva\./,
		);
		assert.equal(store.getState().revision, 1);
		assert.equal(fs.readFileSync(store.statePath, "utf8"), diskBefore);
		assert.deepEqual(emitted, []);

		// Already-aborted before transact starts
		await assert.rejects(
			store.transact(() => "should not run"),
			/A plugin deaktiválva lett, a művelet megszakítva\./,
		);
		assert.equal(store.getState().revision, 1);
		assert.deepEqual(emitted, []);
	});
});

describe("EARS-ST-04: External-edit strictOnInvalid, real QuestionBankStore companion sync & warning lifecycle", () => {
	it("coordinates ExamPlannerStore + real QuestionBankStore reload, single onStateChanged emit, and strictOnInvalid errors", async () => {
		const dir = makeTempDir();
		const qBankStore = new QuestionBankStore(dir);
		let qBankState: QuestionBankState = qBankStore.load().state;
		const emitted: number[] = [];

		const syncCompanion = (): CompanionSyncResult => {
			const reloaded = qBankStore.reloadIfChangedOnDisk();
			if (!reloaded.changed) return { adopted: false };
			if ("result" in reloaded) {
				qBankState = reloaded.result.state;
				return { adopted: true };
			}
			return { adopted: false, error: reloaded.error };
		};

		const store = new ExamPlannerStore(dir, {
			onStateChanged: (rev) => emitted.push(rev),
			syncCompanion,
		});
		store.load();

		// Persist initial baseline to both stores
		await store.transact((tx) =>
			tx.upsertCourse({ name: "Algoritmusok", color: "#2563eb", examDate: "2026-06-20" }, "2026-05-01"),
		);
		qBankStore.save({
			version: 1,
			revision: 1,
			questions: [],
			styleProfileByContainer: { c1: "Rövid esszé" },
		});
		qBankState = qBankStore.load().state;
		emitted.length = 0;

		// 1. Simultaneous valid external edit on BOTH state + question-bank -> fires onStateChanged ONCE
		const extState: ExamPlannerState = withStatePreserved(store.getState(), { revision: 5 });
		fs.writeFileSync(store.statePath, JSON.stringify(extState, null, "\t") + "\n", "utf8");
		const extQBank: QuestionBankState = {
			version: 1,
			revision: 7,
			questions: [],
			styleProfileByContainer: { c1: "Teszt + esszé" },
		};
		fs.writeFileSync(qBankStore.filePath, JSON.stringify(extQBank, null, "\t") + "\n", "utf8");

		assert.equal(store.syncFromDisk({ strictOnInvalid: false }), true);
		assert.equal(store.getState().revision, 5);
		assert.equal(qBankState.revision, 7);
		assert.deepEqual(emitted, [5]);
		// Second sync with no further changes is a no-op
		assert.equal(store.syncFromDisk({ strictOnInvalid: false }), false);
		assert.deepEqual(emitted, [5]);

		// 2. Corrupt external edit on exam-planner.json -> strictOnInvalid:false is silent (0 writes, 0 .corrupt-*),
		//    strictOnInvalid:true throws exact Hungarian error
		fs.writeFileSync(store.statePath, "{ broken json", "utf8");
		assert.equal(store.syncFromDisk({ strictOnInvalid: false }), false);
		assert.equal(store.getState().revision, 5);
		assert.equal(listCorruptFiles(dir).length, 0);
		assert.throws(
			() => store.syncFromDisk({ strictOnInvalid: true }),
			/Külső állapotfájl-változás nem olvasható biztonságosan, a mentés megszakítva:/,
		);
		await assert.rejects(
			store.transact((tx) => tx.updatePracticeSettings({ dailyPracticeCap: 3 })),
			/Külső állapotfájl-változás nem olvasható biztonságosan, a mentés megszakítva:/,
		);
		assert.equal(listCorruptFiles(dir).length, 0);

		// Restore valid state file, then corrupt question-bank.json
		fs.writeFileSync(store.statePath, JSON.stringify(extState, null, "\t") + "\n", "utf8");
		fs.writeFileSync(qBankStore.filePath, "{ broken qbank", "utf8");
		assert.equal(store.syncFromDisk({ strictOnInvalid: false }), false);
		assert.equal(listCorruptFiles(dir).length, 0);
		assert.throws(
			() => store.syncFromDisk({ strictOnInvalid: true }),
			/Külső kérdésbank-változás nem olvasható biztonságosan, a mentés megszakítva:/,
		);
		await assert.rejects(
			store.transact((tx) => tx.updatePracticeSettings({ dailyPracticeCap: 3 })),
			/Külső kérdésbank-változás nem olvasható biztonságosan, a mentés megszakítva:/,
		);
		assert.equal(listCorruptFiles(dir).length, 0);
	});

	it("preserves undismissed .corrupt-* recoveryWarning across valid reloads until dismissRecoveryWarning()", () => {
		const dir = makeTempDir();
		// Write corrupt initial file so load() quarantines it and sets a .corrupt-* warning
		fs.writeFileSync(path.join(dir, "exam-planner.json"), "{ not json", "utf8");
		const store = new ExamPlannerStore(dir);
		const loaded = store.load();

		assert.ok(loaded.recoveryWarning);
		assert.ok(loaded.recoveryWarning.corruptBackupFile.includes(".corrupt-"));
		assert.equal(store.getRecoveryWarning()?.corruptBackupFile, loaded.recoveryWarning.corruptBackupFile);

		// Valid external edit MUST preserve the undismissed .corrupt-* warning
		const validNext = withStatePreserved(store.getState(), { revision: 10 });
		fs.writeFileSync(store.statePath, JSON.stringify(validNext, null, "\t") + "\n", "utf8");
		assert.equal(store.syncFromDisk({ strictOnInvalid: false }), true);
		assert.equal(store.getState().revision, 10);
		assert.equal(store.getRecoveryWarning()?.corruptBackupFile, loaded.recoveryWarning.corruptBackupFile);

		// Dismiss clears it
		store.dismissRecoveryWarning();
		assert.equal(store.getRecoveryWarning(), null);

		// Subsequent valid external edit with oversized notes sets non-corrupt warning (corruptBackupFile === "")
		const oversizedState: ExamPlannerState = {
			version: EXAM_PLANNER_STATE_VERSION,
			revision: 11,
			courses: [
				{
					id: "c1",
					name: "Adatszerkezetek",
					color: "#2563eb",
					examDate: "2026-06-20",
					bufferDays: 3,
					dailyTarget: 2,
					createdAt: "2026-05-01T00:00:00.000Z",
					updatedAt: "2026-05-01T00:00:00.000Z",
				},
			],
			topics: [
				{
					id: "t1",
					courseId: "c1",
					order: 0,
					title: "B-fák",
					status: "in_progress",
					confidence: 5,
					notes: "z".repeat(MAX_TOPIC_NOTES_LEN + 25),
					lastReviewedAt: "2026-05-01",
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: "2026-05-01T00:00:00.000Z",
					updatedAt: "2026-05-01T00:00:00.000Z",
				},
			],
		};
		fs.writeFileSync(store.statePath, JSON.stringify(oversizedState, null, "\t") + "\n", "utf8");
		assert.equal(store.syncFromDisk({ strictOnInvalid: false }), true);
		assert.equal(store.getRecoveryWarning()?.corruptBackupFile, "");

		// Next normal valid reload replaces non-corrupt warning with null
		const normalState = withStatePreserved(oversizedState, {
			revision: 12,
			topics: [{ ...oversizedState.topics[0]!, notes: "rövid" }],
		});
		fs.writeFileSync(store.statePath, JSON.stringify(normalState, null, "\t") + "\n", "utf8");
		assert.equal(store.syncFromDisk({ strictOnInvalid: false }), true);
		assert.equal(store.getRecoveryWarning(), null);
	});
});

describe("EARS-ST-05: All 14 StoreTransaction domain mutations round-trip, hooks & idempotent no-ops", () => {
	it("round-trips upsertCourse, upsertTopic (+beforeUpdateCommit), bulkAddTopics, bulkAddTopicsStructured, linkTopicSession, settings, pathConfig, and mockSession", async () => {
		const dir = makeTempDir();
		const store = new ExamPlannerStore(dir);
		store.load();

		const today = "2026-05-01";
		const course = await store.transact((tx) =>
			tx.upsertCourse(
				{
					name: "Algoritmuselmélet",
					color: "#2563eb",
					examDate: "2026-06-20",
					courseNotes: "Kezdeti megjegyzés",
					linkedPathId: "lp-algo",
					subjectAliases: ["Algo", "Algoritmusok"],
				},
				today,
			),
		);
		assert.equal(course.name, "Algoritmuselmélet");
		assert.equal(course.linkedPathId, "lp-algo");
		assert.deepEqual(course.subjectAliases, ["Algo", "Algoritmusok"]);

		// Update course and clear optional fields
		const updatedCourse = await store.transact((tx) =>
			tx.upsertCourse(
				{
					id: course.id,
					name: "Algoritmuselmélet I",
					color: "#16a34a",
					examDate: "2026-06-22",
					courseNotes: "",
					linkedPathId: "",
					subjectAliases: [],
				},
				today,
			),
		);
		assert.equal(updatedCourse.name, "Algoritmuselmélet I");
		assert.equal(updatedCourse.courseNotes, undefined);
		assert.equal(updatedCourse.linkedPathId, undefined);
		assert.equal(updatedCourse.subjectAliases, undefined);

		// Create topic, then update with beforeUpdateCommit hook receiving pre-mutation state
		const topic = await store.transact((tx) =>
			tx.upsertTopic({ courseId: course.id, title: "Gráfbejárások" }, today),
		);
		assert.equal(topic.order, 0);
		assert.equal(topic.status, "not_started");
		assert.equal(topic.lastReviewedAt, null);

		let capturedPrevStatus: string | undefined;
		const seededMomentum: MomentumPersistedState = {
			studyDay: today,
			dayStartReadinessPct: 12.5,
			pauses: [],
		};
		const updatedTopic = await store.transact((tx) =>
			tx.upsertTopic(
				{ id: topic.id, courseId: course.id, title: "Gráfbejárások", status: "in_progress", confidence: 6 },
				"2026-05-02",
				{
					beforeUpdateCommit: (prev) => {
						capturedPrevStatus = prev.topics.find((t) => t.id === topic.id)?.status;
						return seededMomentum;
					},
				},
			),
		);
		assert.equal(capturedPrevStatus, "not_started");
		assert.equal(updatedTopic.status, "in_progress");
		assert.equal(updatedTopic.lastReviewedAt, "2026-05-02");
		assert.equal(store.getState().momentum?.dayStartReadinessPct, 12.5);

		// bulkAddTopics + bulkAddTopicsStructured
		const bulk1 = await store.transact((tx) => tx.bulkAddTopics(course.id, "1. Dinamikus programozás\n2. Mohó algoritmusok"));
		assert.equal(bulk1.length, 2);
		assert.deepEqual(
			bulk1.map((t) => t.order),
			[1, 2],
		);
		const bulk2 = await store.transact((tx) =>
			tx.bulkAddTopicsStructured(course.id, [{ title: "Hálózati folyamok", notes: "Ford-Fulkerson" }]),
		);
		assert.equal(bulk2.length, 1);
		assert.equal(bulk2[0]!.order, 3);
		assert.equal(bulk2[0]!.notes, "Ford-Fulkerson");

		// linkTopicSession auto-starts not_started topic and deduplicates chatId
		const linked = await store.transact((tx) => tx.linkTopicSession(bulk1[0]!.id, "chat-study-1", "2026-05-03"));
		assert.deepEqual(linked.linkedSessionIds, ["chat-study-1"]);
		assert.equal(linked.status, "in_progress");
		assert.equal(linked.lastReviewedAt, "2026-05-03");
		const linkedAgain = await store.transact((tx) => tx.linkTopicSession(bulk1[0]!.id, "chat-study-1", "2026-05-04"));
		assert.deepEqual(linkedAgain.linkedSessionIds, ["chat-study-1"]);

		// updatePracticeSettings & updatePathConfig
		const practice = await store.transact((tx) =>
			tx.updatePracticeSettings({ dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 5 }),
		);
		assert.deepEqual(practice, { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 5 });

		const pathCfg = await store.transact((tx) =>
			tx.updatePathConfig({ pathId: "path-1", examDate: "2026-06-30", dailyTarget: 4, color: "#9333ea" }, today),
		);
		assert.equal(pathCfg.examDate, "2026-06-30");
		assert.equal(pathCfg.dailyTarget, 4);
		const pathCfgPartial = await store.transact((tx) =>
			tx.updatePathConfig({ pathId: "path-1", hidden: true }, today),
		);
		assert.equal(pathCfgPartial.hidden, true);
		assert.equal(pathCfgPartial.examDate, "2026-06-30");

		// linkCourseMockSession deduplicates topicIds
		const mockLink = await store.transact((tx) =>
			tx.linkCourseMockSession({
				courseId: course.id,
				chatId: "chat-mock-1",
				topicIds: [topic.id, bulk1[0]!.id, topic.id],
				mode: "strict",
				questionCount: 8,
				mistakeWindow: "active_14d",
			}),
		);
		assert.deepEqual(mockLink.topicIds, [topic.id, bulk1[0]!.id]);

		// Disk round-trip verification via fresh ExamPlannerStore
		const reloaded = new ExamPlannerStore(dir).load().state;
		assert.equal(reloaded.courses.length, 1);
		assert.equal(reloaded.topics.length, 4);
		assert.deepEqual(reloaded.practiceSettings, practice);
		assert.equal(reloaded.pathConfigs?.["path-1"]?.hidden, true);
		assert.equal(reloaded.courseMockSessions?.["chat-mock-1"]?.mode, "strict");
	});

	it("handles createProposal, applyProposal (+beforeCommit, courseMock exclusion, idempotent no-op) and dismissProposal (idempotent no-op + applied guard)", async () => {
		const dir = makeTempDir();
		const emitted: number[] = [];
		const store = new ExamPlannerStore(dir, {
			onStateChanged: (rev) => emitted.push(rev),
		});
		store.load();

		const course = await store.transact((tx) =>
			tx.upsertCourse({ name: "Mechanika", color: "#2563eb", examDate: "2026-06-20" }, "2026-05-01"),
		);
		const topic = await store.transact((tx) =>
			tx.upsertTopic({ courseId: course.id, title: "Lagrange-egyenletek", notes: "Alapjegyzet" }, "2026-05-01"),
		);
		await store.transact((tx) =>
			tx.linkCourseMockSession({
				courseId: course.id,
				chatId: "chat-mock-only",
				topicIds: [topic.id],
				mode: "learner",
				questionCount: 5,
				mistakeWindow: "off",
			}),
		);

		const prop1 = await store.transact((tx) =>
			tx.createProposal({
				chatId: "chat-mock-only",
				toolCallId: "tc-apply",
				topicId: topic.id,
				proposedStatus: "understood",
				proposedConfidence: 9,
				reason: "Pontos levezetés",
				noteAppend: "Hamilton-elv kiegészítés",
				linkCurrentSession: true,
			}),
		);

		let beforeCommitCalled = 0;
		const applied1 = await store.transact((tx) =>
			tx.applyProposal({ proposalId: prop1.id }, "2026-05-05", {
				beforeCommit: () => {
					beforeCommitCalled += 1;
					return { studyDay: "2026-05-05", dayStartReadinessPct: 40, pauses: [] };
				},
			}),
		);
		assert.equal(applied1.idempotentNoOp, false);
		assert.equal(applied1.proposal.status, "applied");
		assert.equal(beforeCommitCalled, 1);

		const topicAfter = store.getState().topics.find((t) => t.id === topic.id)!;
		assert.equal(topicAfter.notes, "Alapjegyzet\n\nHamilton-elv kiegészítés");
		// Course mock chat MUST NOT be added to individual topic linkedSessionIds
		assert.deepEqual(topicAfter.linkedSessionIds, []);
		assert.equal(store.getState().momentum?.dayStartReadinessPct, 40);

		// Second applyProposal is an idempotent no-op: 0 revision bump, 0 onStateChanged, 0 beforeCommit, 0 duplicate notes
		const revAfterApply = store.getState().revision;
		const diskAfterApply = fs.readFileSync(store.statePath, "utf8");
		emitted.length = 0;
		const applied2 = await store.transact((tx) =>
			tx.applyProposal({ proposalId: prop1.id }, "2026-05-06", {
				beforeCommit: () => {
					beforeCommitCalled += 1;
					return undefined;
				},
			}),
		);
		assert.equal(applied2.idempotentNoOp, true);
		assert.equal(beforeCommitCalled, 1);
		assert.equal(store.getState().revision, revAfterApply);
		assert.equal(store.getState().topics.find((t) => t.id === topic.id)?.notes, topicAfter.notes);
		assert.equal(fs.readFileSync(store.statePath, "utf8"), diskAfterApply);
		assert.deepEqual(emitted, []);

		// Applied proposal cannot be dismissed
		await assert.rejects(
			store.transact((tx) => tx.dismissProposal(prop1.id)),
			/már jóváhagyott javaslat nem vethető el/,
		);

		// Dismiss flow + idempotent second dismiss
		const prop2 = await store.transact((tx) =>
			tx.createProposal({
				chatId: "chat-2",
				toolCallId: "tc-dismiss",
				topicId: topic.id,
				proposedStatus: "needs_review",
				proposedConfidence: 3,
				reason: "Bizonytalan",
				noteAppend: "",
				linkCurrentSession: false,
			}),
		);
		const dis1 = await store.transact((tx) => tx.dismissProposal(prop2.id));
		assert.equal(dis1.idempotentNoOp, false);
		assert.equal(dis1.proposal.status, "dismissed");

		const revAfterDismiss = store.getState().revision;
		emitted.length = 0;
		const dis2 = await store.transact((tx) => tx.dismissProposal(prop2.id));
		assert.equal(dis2.idempotentNoOp, true);
		assert.equal(store.getState().revision, revAfterDismiss);
		assert.deepEqual(emitted, []);

		// Dismissed proposal cannot be applied
		await assert.rejects(
			store.transact((tx) => tx.applyProposal({ proposalId: prop2.id }, "2026-05-06")),
			/már elvetett \(dismissed\)/,
		);
	});
});

describe("EARS-ST-06: Cascade reference pruning (deleteTopic, deleteCourse, importBackup & buildPrunedStateAfterRefChange)", () => {
	it("cascades deleteTopic and deleteCourse across proposals, courseMockSessions, and roadmapOverlay while preserving unrelated refs", async () => {
		const dir = makeTempDir();
		const store = new ExamPlannerStore(dir);
		store.load();

		const c1 = await store.transact((tx) =>
			tx.upsertCourse({ name: "Tárgy 1", color: "#2563eb", examDate: "2026-06-20" }, "2026-05-01"),
		);
		const c2 = await store.transact((tx) =>
			tx.upsertCourse({ name: "Tárgy 2", color: "#16a34a", examDate: "2026-06-25" }, "2026-05-01"),
		);
		const t1a = await store.transact((tx) => tx.upsertTopic({ courseId: c1.id, title: "T1A" }, "2026-05-01"));
		const t1b = await store.transact((tx) => tx.upsertTopic({ courseId: c1.id, title: "T1B" }, "2026-05-01"));
		const t2a = await store.transact((tx) => tx.upsertTopic({ courseId: c2.id, title: "T2A" }, "2026-05-01"));

		await store.transact((tx) =>
			tx.createProposal({
				chatId: "chat-p1",
				toolCallId: "tc-1",
				topicId: t1a.id,
				proposedStatus: "in_progress",
				proposedConfidence: 5,
				reason: "r1",
				noteAppend: "",
				linkCurrentSession: false,
			}),
		);
		await store.transact((tx) =>
			tx.createProposal({
				chatId: "chat-p2",
				toolCallId: "tc-2",
				topicId: t2a.id,
				proposedStatus: "in_progress",
				proposedConfidence: 5,
				reason: "r2",
				noteAppend: "",
				linkCurrentSession: false,
			}),
		);
		await store.transact((tx) =>
			tx.linkCourseMockSession({
				courseId: c1.id,
				chatId: "mock-both",
				topicIds: [t1a.id, t1b.id],
				mode: "learner",
				questionCount: 5,
				mistakeWindow: "off",
			}),
		);
		await store.transact((tx) =>
			tx.linkCourseMockSession({
				courseId: c1.id,
				chatId: "mock-only-t1a",
				topicIds: [t1a.id],
				mode: "strict",
				questionCount: 8,
				mistakeWindow: "active_only",
			}),
		);
		await store.transact((tx) =>
			tx.linkCourseMockSession({
				courseId: c2.id,
				chatId: "mock-c2",
				topicIds: [t2a.id],
				mode: "learner",
				questionCount: 5,
				mistakeWindow: "off",
			}),
		);
		// Seed roadmapOverlay with topic + lp weights
		await store.transact((tx) =>
			tx.commit(
				withStatePreserved(tx.state, {
					roadmapOverlay: {
						appliedAt: "2026-05-01T00:00:00.000Z",
						summaryHu: "Teszt overlay",
						triageAdvice: null,
						effortWeights: {
							[`topic:${t1a.id}`]: 1.5,
							[`topic:${t1b.id}`]: 1.2,
							[`topic:${t2a.id}`]: 2.0,
							"lp:path-x:node-1": 1.8,
						},
					},
				}),
			),
		);

		// 1. deleteTopic(t1a.id)
		const deletedTid = await store.transact((tx) => tx.deleteTopic(t1a.id));
		assert.equal(deletedTid, t1a.id);
		const afterTopicDel = store.getState();
		assert.deepEqual(
			afterTopicDel.topics.map((t) => t.id),
			[t1b.id, t2a.id],
		);
		assert.deepEqual(
			afterTopicDel.proposals?.map((p) => p.topicId),
			[t2a.id],
		);
		assert.deepEqual(afterTopicDel.courseMockSessions?.["mock-both"]?.topicIds, [t1b.id]);
		assert.equal(afterTopicDel.courseMockSessions?.["mock-only-t1a"], undefined);
		assert.ok(afterTopicDel.courseMockSessions?.["mock-c2"]);
		assert.deepEqual(afterTopicDel.roadmapOverlay?.effortWeights, {
			[`topic:${t1b.id}`]: 1.2,
			[`topic:${t2a.id}`]: 2.0,
			"lp:path-x:node-1": 1.8,
		});

		// 2. deleteCourse(c1.id)
		const deletedCid = await store.transact((tx) => tx.deleteCourse(c1.id));
		assert.equal(deletedCid, c1.id);
		const afterCourseDel = store.getState();
		assert.deepEqual(
			afterCourseDel.courses.map((c) => c.id),
			[c2.id],
		);
		assert.deepEqual(
			afterCourseDel.topics.map((t) => t.id),
			[t2a.id],
		);
		assert.equal(afterCourseDel.courseMockSessions?.["mock-both"], undefined);
		assert.ok(afterCourseDel.courseMockSessions?.["mock-c2"]);
		assert.deepEqual(afterCourseDel.roadmapOverlay?.effortWeights, {
			[`topic:${t2a.id}`]: 2.0,
			"lp:path-x:node-1": 1.8,
		});
	});

	it("handles importBackup replace vs merge cascade pruning and direct buildPrunedStateAfterRefChange", async () => {
		const dir = makeTempDir();
		const store = new ExamPlannerStore(dir);
		store.load();

		const c1 = await store.transact((tx) =>
			tx.upsertCourse({ name: "Régi", color: "#2563eb", examDate: "2026-06-20" }, "2026-05-01"),
		);
		const t1 = await store.transact((tx) => tx.upsertTopic({ courseId: c1.id, title: "Régi tétel" }, "2026-05-01"));
		await store.transact((tx) =>
			tx.createProposal({
				chatId: "chat-old",
				toolCallId: "tc-old",
				topicId: t1.id,
				proposedStatus: "in_progress",
				proposedConfidence: 4,
				reason: "old",
				noteAppend: "",
				linkCurrentSession: false,
			}),
		);
		await store.transact((tx) =>
			tx.commit(
				withStatePreserved(tx.state, {
					roadmapOverlay: {
						appliedAt: "2026-05-01T00:00:00.000Z",
						summaryHu: "Overlay",
						triageAdvice: null,
						effortWeights: { [`topic:${t1.id}`]: 1.5, "lp:p1:n1": 1.2 },
					},
				}),
			),
		);

		const backupPayload: ExamPlannerBackupPayload = {
			format: BACKUP_FORMAT,
			version: EXAM_PLANNER_STATE_VERSION,
			exportedAt: "2026-05-02T00:00:00.000Z",
			courses: [
				{
					id: "course_imported",
					name: "Importált",
					color: "#16a34a",
					examDate: "2026-07-01",
					bufferDays: 3,
					dailyTarget: 2,
					createdAt: "2026-05-02T00:00:00.000Z",
					updatedAt: "2026-05-02T00:00:00.000Z",
				},
			],
			topics: [
				{
					id: "topic_imported",
					courseId: "course_imported",
					order: 0,
					title: "Importált tétel",
					status: "not_started",
					confidence: 1,
					notes: "",
					lastReviewedAt: null,
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: "2026-05-02T00:00:00.000Z",
					updatedAt: "2026-05-02T00:00:00.000Z",
				},
			],
		};
		const rawJson = JSON.stringify(backupPayload);

		// Merge keeps existing course/topic/proposal/overlay and adds imported ones
		await store.transact((tx) => tx.importBackup({ mode: "merge", rawJson }));
		assert.equal(store.getState().courses.length, 2);
		assert.equal(store.getState().topics.length, 2);
		assert.equal(store.getState().proposals?.length, 1);
		assert.equal(store.getState().roadmapOverlay?.effortWeights[`topic:${t1.id}`], 1.5);

		// Replace prunes orphan proposals and roadmapOverlay entries using collectValidTargetKeys
		await store.transact((tx) =>
			tx.importBackup(
				{ mode: "replace", rawJson },
				{
					collectValidTargetKeys: (next) => new Set(next.topics.map((t) => `topic:${t.id}`)),
				},
			),
		);
		assert.deepEqual(
			store.getState().courses.map((c) => c.id),
			["course_imported"],
		);
		assert.deepEqual(store.getState().proposals, []);
		assert.deepEqual(store.getState().roadmapOverlay?.effortWeights, {});

		// Direct buildPrunedStateAfterRefChange preserves optional settings when pruning refs
		const pruned = buildPrunedStateAfterRefChange(
			withStatePreserved(store.getState(), { practiceSettings: { dailyPracticeCap: 4, targetRetention: 0.88, dayStartHour: 4 } }),
			{ courses: [], topics: [] },
			{ collectValidTargetKeys: () => new Set(), pruneOverlay: true },
		);
		assert.equal(pruned.courses.length, 0);
		assert.equal(pruned.practiceSettings?.dailyPracticeCap, 4);
	});
});

describe("EARS-05a (A2b): ExamPlannerStore.commit emitStateChanged option", () => {
	it("suppresses onStateChanged when emitStateChanged is false while still saving to disk, and emits by default or when true", () => {
		const dir = makeTempDir();
		const revisions: number[] = [];
		const store = new ExamPlannerStore(dir, {
			onStateChanged: (rev) => revisions.push(rev),
		});
		store.load();

		const s1 = withStatePreserved(store.getState(), {
			momentum: { studyDay: "2026-06-15", pauses: [], soundEnabled: true },
		});
		store.commit(s1, { emitStateChanged: false });
		assert.equal(store.getState().revision, 1);
		assert.equal(store.getState().momentum?.soundEnabled, true);
		assert.deepEqual(revisions, [], "emitStateChanged: false must suppress onStateChanged");

		// Verify persisted on disk
		const disk1 = new ExamPlannerStore(dir).load().state;
		assert.equal(disk1.revision, 1);
		assert.equal(disk1.momentum?.soundEnabled, true);

		// Default commit (no opts) emits onStateChanged
		const s2 = withStatePreserved(store.getState(), {
			momentum: { studyDay: "2026-06-15", pauses: [], soundEnabled: false },
		});
		store.commit(s2);
		assert.deepEqual(revisions, [2], "default commit must emit onStateChanged");

		// Explicit emitStateChanged: true emits onStateChanged
		const s3 = withStatePreserved(store.getState(), {
			momentum: { studyDay: "2026-06-15", pauses: [], soundEnabled: true },
		});
		store.commit(s3, { emitStateChanged: true });
		assert.deepEqual(revisions, [2, 3], "emitStateChanged: true must emit onStateChanged");
	});
});


