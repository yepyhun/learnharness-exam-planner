import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
	ChatListItem,
	ChatRecord,
	GraphSnapshot,
	PluginBackendContext,
	PluginManifest,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { ExamPlannerStore, validateCourseRecord } from "../src/store.ts";
import {
	BACKUP_FORMAT,
	MAX_SUBJECT_ALIASES,
	MAX_SUBJECT_ALIAS_LEN,
	type PlannerSnapshot,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "exam-planner-phase4-"): string {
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

function makeConcludedPracticeChat(
	chatId: string,
	updatedIso: string,
	ratingOutcome: "solved" | "solvedWithHints" | "movedOn" | "surrendered",
): ChatRecord {
	const ts = Date.parse(updatedIso);
	const concludeId = `call_conclude_${chatId}`;
	return {
		id: chatId,
		title: `Gyakorlás ${chatId}`,
		createdAt: updatedIso,
		updatedAt: updatedIso,
		kind: "practice",
		messages: [
			{
				role: "assistant",
				timestamp: ts - 60_000,
				content: [
					{
						type: "toolCall",
						id: `call_pose_${chatId}`,
						name: "problem",
						arguments: { prompt: "Oldd meg a feladatot." },
					},
				],
			},
			{
				role: "user",
				timestamp: ts - 30_000,
				content: "Megoldási javaslat.",
			},
			{
				role: "assistant",
				timestamp: ts - 1_000,
				content: [
					{
						type: "toolCall",
						id: concludeId,
						name: "conclude",
						arguments: {
							outcome: ratingOutcome,
							verdict: "Helyes levezetés.",
							retest: false,
						},
					},
				],
			},
			{
				role: "toolResult",
				toolCallId: concludeId,
				toolName: "conclude",
				isError: false,
				timestamp: ts,
				content: [{ type: "text", text: "Recorded." }],
			},
		],
	} as unknown as ChatRecord;
}

function createPhase4Harness(opts: {
	dataDirectory: string;
	learningDirectory: string;
	sessions?: ChatListItem[];
	chatRecords?: Record<string, ChatRecord>;
}) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const eventListeners: Array<(event: unknown) => void> = [];
	const abortController = new AbortController();

	const sessions = opts.sessions ?? [];
	const chatRecords = opts.chatRecords ?? {};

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
		version: "4.0.0",
		minAppVersion: "0.7.0",
		main: "main.js",
		backend: "backend.cjs",
		styles: "styles.css",
	};

	const ctx = {
		manifest,
		directory: opts.dataDirectory,
		dataDirectory: opts.dataDirectory,
		signal: abortController.signal,
		cleanup: () => undefined,
		learning: {
			directory: opts.learningDirectory,
			listSessions: () => sessions,
			getSession: (id: string) => chatRecords[id] ?? null,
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
				throw new Error("unused");
			},
			complete: async () => {
				throw new Error("unused");
			},
		},
		registerInstructions: () => () => undefined,
		registerTools: () => () => undefined,
		handle(name: string, handler: (input: unknown) => unknown | Promise<unknown>) {
			handlers.set(name, handler);
			return () => handlers.delete(name);
		},
		events: {
			on(listener: (event: unknown) => void) {
				eventListeners.push(listener);
				return () => {
					const idx = eventListeners.indexOf(listener);
					if (idx >= 0) eventListeners.splice(idx, 1);
				};
			},
			emit(topic: string, data?: unknown) {
				emitted.push({ topic, data });
			},
		},
	} as unknown as PluginBackendContext;

	const dispose = activate(ctx);
	return {
		emitted,
		dispose,
		dispatchHostEvent(event: unknown) {
			for (const listener of [...eventListeners]) {
				listener(event);
			}
		},
		async call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> {
			const h = handlers.get(name);
			if (!h) throw new Error(`Missing handler: ${name}`);
			return (await h(input)) as T;
		},
	};
}

describe("Fázis 4: Konténer-egyesítés (linkedPathId dedup + read-fallback), Mistracker W4 és Read-only kártyaterhelés W3", () => {
	it("1. linkedPathId deduplikáció & read-fallback: pontosan 1 vizsga dashboard/roadmapon, externalSessionLinks & lp:<pathId>:<nodeId> öröklődés, duplikáció-guard", async () => {
		const lhRoot = makeTempDir("lh-p4-dedup-");
		const dataDir = path.join(lhRoot, "plugins", "exam-planner", "data");
		const pathsDir = path.join(lhRoot, "plugins", "learning-path", "data", "paths");
		fs.mkdirSync(dataDir, { recursive: true });
		fs.mkdirSync(pathsDir, { recursive: true });

		fs.writeFileSync(
			path.join(pathsDir, "lp-optika.json"),
			JSON.stringify({
				schemaVersion: 1,
				revision: 3,
				path: {
					id: "lp-optika",
					title: "Hullámoptika",
					goal: "Interferencia és diffrakció",
					modules: [
						{
							id: "m1",
							title: "Alapok",
							nodes: [
								{
									id: "n-interf",
									type: "concept",
									title: "Interferencia",
									goal: "Young-kísérlet",
									progression: "in_progress",
									childSessions: [{ chatId: "chat-lp-teach-1", kind: "teaching" }],
									errors: [],
								},
								{
									id: "n-diffr",
									type: "concept",
									title: "Diffrakció",
									goal: "Rácsállandó",
									progression: "in_progress",
									childSessions: [{ chatId: "chat-lp-prac-diff", kind: "practice" }],
									errors: [],
								},
							],
						},
					],
				},
			}),
			"utf8",
		);

		const pracInterf = makeConcludedPracticeChat("chat-ext-prac-1", "2026-06-05T10:00:00.000Z", "solved");
		const pracDiff = makeConcludedPracticeChat("chat-lp-prac-diff", "2026-06-06T10:00:00.000Z", "solvedWithHints");

		const sessions: ChatListItem[] = [
			{
				id: "chat-lp-teach-1",
				title: "Interferencia tanulás",
				createdAt: "2026-06-04T09:00:00.000Z",
				updatedAt: "2026-06-04T10:00:00.000Z",
				kind: "teach",
				messageCount: 12,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
			{
				id: "chat-ext-prac-1",
				title: "Interferencia gyakorlás",
				createdAt: "2026-06-05T09:00:00.000Z",
				updatedAt: "2026-06-05T10:00:00.000Z",
				kind: "practice",
				messageCount: 6,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
			{
				id: "chat-lp-prac-diff",
				title: "Diffrakció gyakorlás",
				createdAt: "2026-06-06T09:00:00.000Z",
				updatedAt: "2026-06-06T10:00:00.000Z",
				kind: "practice",
				messageCount: 6,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];

		const h = createPhase4Harness({
			dataDirectory: dataDir,
			learningDirectory: lhRoot,
			sessions,
			chatRecords: {
				"chat-ext-prac-1": pracInterf,
				"chat-lp-prac-diff": pracDiff,
			},
		});

		try {
			// Régi path config + régi externalSessionLinks a lp:lp-optika:n-interf kulcson
			await h.call("set-path-config", {
				pathId: "lp-optika",
				examDate: "2026-06-25",
				bufferDays: 3,
				dailyTarget: 0,
				hidden: false,
				todayIso: "2026-06-10",
			});
			await h.call("link-path-node-session", {
				pathId: "lp-optika",
				nodeId: "n-interf",
				chatId: "chat-ext-prac-1",
				todayIso: "2026-06-10",
			});

			// Összekapcsolás ELŐTT: ha manuális kurzust veszünk fel linkedPathId NÉLKÜL -> 2 vizsga lenne
			const createdCourse = await h.call("save-course", {
				name: "Optika vizsga",
				color: "#06b6d4",
				examDate: "2026-06-25",
				linkedPathId: "lp-optika",
				todayIso: "2026-06-10",
			});
			const courseId = createdCourse.state.courses[0]!.id;

			const withTopic = await h.call("save-topic", {
				courseId,
				title: "Interferencia",
				todayIso: "2026-06-10",
			});
			const topicId = withTopic.state.topics[0]!.id;

			// 1. Konténer deduplikáció: 0 különálló syncedPath, pontosan 1 vizsga a roadmapon!
			assert.equal(withTopic.smartDashboard.syncedPaths.length, 0);
			assert.equal(withTopic.adaptiveRoadmap.exams.length, 1);
			assert.equal(withTopic.adaptiveRoadmap.exams[0]!.containerId, courseId);
			assert.equal(withTopic.smartDashboard.availableLearningPaths?.length, 1);
			assert.equal(withTopic.smartDashboard.availableLearningPaths?.[0]?.linkedCourseId, courseId);

			// 2. Read-fallback (egyező tétel): topic:<topicId> örökölte mind a childSessions, mind az externalSessionLinks chatId-it és az FSRS előzményt!
			const topicProj = withTopic.smartDashboard.projectionsByKey[`topic:${topicId}`]!;
			assert.ok(topicProj.linkedSessionIds.includes("chat-lp-teach-1"));
			assert.ok(topicProj.linkedSessionIds.includes("chat-ext-prac-1"));
			assert.equal(topicProj.reps, 1, "A régi externalSessionLinks gyakorlás FSRS-6 előzménye megmaradt!");

			// 3. Read-fallback (nem párosított régi path-node): lp:lp-optika:n-diffr megmarad a kurzus alatt (0 adatvesztés, 0 2. vizsga)!
			const diffProj = withTopic.smartDashboard.projectionsByKey["lp:lp-optika:n-diffr"]!;
			assert.ok(diffProj, "A nem párosított történelmi path-node vetülete megmaradt!");
			assert.equal(diffProj.containerId, courseId);
			assert.equal(diffProj.reps, 1);

			// 4. Duplikáció-guard: másik kurzus NEM hivatkozhat ugyanarra a linkedPathId-ra!
			await assert.rejects(
				() =>
					h.call("save-course", {
						name: "Másik tárgy",
						color: "#22c55e",
						examDate: "2026-06-28",
						linkedPathId: "lp-optika",
						todayIso: "2026-06-10",
					}),
				/össze van kapcsolva|linkedPathId/i,
			);

			// 5. BLOCKER-1 regresszió: import-backup (mode: "merge") elutasítja az ütköző linkedPathId-t commit() ELŐTT (0 korrupció!)
			const collidingBackup = JSON.stringify({
				format: BACKUP_FORMAT,
				version: 1,
				exportedAt: "2026-06-10T00:00:00.000Z",
				courses: [
					{
						id: "course_B_collision",
						name: "Ütköző Backup Tárgy",
						color: "#ef4444",
						examDate: "2026-06-29",
						bufferDays: 3,
						dailyTarget: 0,
						linkedPathId: "lp-optika",
						createdAt: "2026-06-01T00:00:00.000Z",
						updatedAt: "2026-06-01T00:00:00.000Z",
					},
				],
				topics: [],
			});
			await assert.rejects(
				() =>
					h.call("import-backup", {
						mode: "merge",
						rawJson: collidingBackup,
						todayIso: "2026-06-10",
					}),
				/linkedPathId/i,
			);
			// A lemezen lévő exam-planner.json érintetlen és hibamentesen visszatölthető (0 .corrupt)!
			const reloaded = new ExamPlannerStore(dataDir).load();
			assert.equal(reloaded.recoveryWarning, null);
			assert.equal(reloaded.state.courses.length, 1);
			assert.equal(reloaded.state.courses[0]!.id, courseId);
		} finally {
			h.dispose();
		}
	});

	it("2. Mistracker kötés bővítése (W4): (a) átnevezett kurzus + linkedPathId childSessions exact chatId; (b) chatId nélküli régi entry + subjectAliases fallback", async () => {
		const lhRoot = makeTempDir("lh-p4-mt-");
		const dataDir = path.join(lhRoot, "plugins", "exam-planner", "data");
		const pathsDir = path.join(lhRoot, "plugins", "learning-path", "data", "paths");
		const mtDir = path.join(lhRoot, "plugins", "mistracker", "data");
		fs.mkdirSync(dataDir, { recursive: true });
		fs.mkdirSync(pathsDir, { recursive: true });
		fs.mkdirSync(mtDir, { recursive: true });

		fs.writeFileSync(
			path.join(pathsDir, "lp-quantum.json"),
			JSON.stringify({
				schemaVersion: 1,
				revision: 1,
				path: {
					id: "lp-quantum",
					title: "Eredeti Útvonal",
					goal: "Alapok",
					modules: [
						{
							id: "m1",
							title: "Alapok",
							nodes: [
								{
									id: "n-photo",
									type: "concept",
									title: "Fotoeffektus",
									goal: "Munkafüggvény",
									progression: "in_progress",
									childSessions: [{ chatId: "chat-lp-child-42", kind: "teaching" }],
									errors: [],
								},
							],
						},
					],
				},
			}),
			"utf8",
		);

		fs.writeFileSync(
			path.join(mtDir, "mistracker.json"),
			JSON.stringify({
				version: 1,
				entries: [
					{
						// (a) Átnevezett kurzus + eltérő subject/concept, de exact chatId a linkedPathId childSessions-ből!
						id: "mt-chat-exact",
						status: "saved",
						chatId: "chat-lp-child-42",
						subject: "Régi Teljesen Más Tárgynév",
						concept: "Más megfogalmazás",
						cause: "conceptual_misconception",
						whyHappened: "Frekvencia és intenzitás keverése",
						howToAvoid: "Küszöbfrekvencia ellenőrzése",
						createdAt: "2026-06-08T10:00:00.000Z",
					},
					{
						// (b) Régi chatId nélküli bejegyzés, amely a course.subjectAliases ("MF2") alapján kötődik!
						id: "mt-alias-legacy",
						status: "saved",
						chatId: null,
						subject: "MF2",
						concept: "Compton-szórás",
						cause: "formula_error",
						whyHappened: "Hullámhossz-eltolódás előjele",
						howToAvoid: "cos(theta) tartomány",
						createdAt: "2026-06-09T10:00:00.000Z",
					},
				],
			}),
			"utf8",
		);

		const h = createPhase4Harness({
			dataDirectory: dataDir,
			learningDirectory: lhRoot,
		});

		try {
			const c = await h.call("save-course", {
				name: "Teljesen Átnevezett Vizsgatárgy",
				color: "#a855f7",
				examDate: "2026-07-01",
				linkedPathId: "lp-quantum",
				subjectAliases: ["MF2", "Modern Fizika"],
				todayIso: "2026-06-10",
			});
			const courseId = c.state.courses[0]!.id;

			const t1Snap = await h.call("save-topic", {
				courseId,
				title: "Fotoeffektus",
				todayIso: "2026-06-10",
			});
			const topic1Id = t1Snap.state.topics[0]!.id;

			const t2Snap = await h.call("save-topic", {
				courseId,
				title: "Compton-szórás",
				todayIso: "2026-06-10",
			});
			const topic2Id = t2Snap.state.topics[1]!.id;

			// (a) Exact chatId kötés átnevezett kurzuson!
			assert.equal(t2Snap.smartDashboard.projectionsByKey[`topic:${topic1Id}`]!.activeMistakeCount, 1);
			// (b) subjectAliases fallback kötés chatId nélküli bejegyzésre!
			assert.equal(t2Snap.smartDashboard.projectionsByKey[`topic:${topic2Id}`]!.activeMistakeCount, 1);
			// 0 unbound maradt!
			assert.equal(t2Snap.smartDashboard.unboundMistakeTotal, 0);

			// Validáció: >10 alias vagy >80 char alias elutasítva
			assert.throws(() =>
				validateCourseRecord({
					...c.state.courses[0]!,
					subjectAliases: Array.from({ length: MAX_SUBJECT_ALIASES + 1 }, (_, i) => `Alias ${i}`),
				}),
			);
			assert.throws(() =>
				validateCourseRecord({
					...c.state.courses[0]!,
					subjectAliases: ["A".repeat(MAX_SUBJECT_ALIAS_LEN + 1)],
				}),
			);
		} finally {
			h.dispose();
		}
	});

	it("3. Read-only externalCardLoad (image-occlusion + flashcards, W3): pontos FSRS-6 napi terhelés, 0 írás a külső fájlokra, event-frissítés", async () => {
		const lhRoot = makeTempDir("lh-p4-cards-");
		const dataDir = path.join(lhRoot, "plugins", "exam-planner", "data");
		const ioDir = path.join(lhRoot, "plugins", "image-occlusion", "data");
		const fcDir = path.join(lhRoot, "core-plugin-data", "flashcards");
		fs.mkdirSync(dataDir, { recursive: true });
		fs.mkdirSync(ioDir, { recursive: true });
		fs.mkdirSync(fcDir, { recursive: true });

		const todayNoonMs = new Date("2026-06-10T12:00:00").getTime();
		const ioStorePath = path.join(ioDir, "store.json");
		const ioJson = JSON.stringify({
			version: 1,
			settings: { dayStart: 4, defaultNewLimit: 20 },
			decks: [{ id: "d1", name: "Ábrák", newLimit: 5 }],
			cards: [
				{ id: "c-due-rev-1", deckId: "d1", schedule: { state: 2, dueDay: "2026-06-10", due: todayNoonMs - 1000 } },
				{ id: "c-due-lrn-2", deckId: "d1", schedule: { state: 1, due: todayNoonMs - 60_000 } },
				{ id: "c-future", deckId: "d1", schedule: { state: 2, dueDay: "2026-06-15", due: todayNoonMs + 86_400_000 * 5 } },
				{ id: "c-new-1", deckId: "d1", schedule: { state: 0, due: 0 } },
				{ id: "c-new-2", deckId: "d1", schedule: { state: 0, due: 0 } },
				{ id: "c-new-3", deckId: "d1", schedule: { state: 0, due: 0 } },
			],
			logs: [
				{ deckId: "d1", stateBefore: 0, studyDay: "2026-06-10", reviewedAt: todayNoonMs - 120_000 },
				{ deckId: "d1", stateBefore: 0, studyDay: "2026-06-10", reviewedAt: todayNoonMs - 100_000 },
			],
		});
		fs.writeFileSync(ioStorePath, ioJson, "utf8");

		const fcStorePath = path.join(fcDir, "flashcards.json");
		const fcJson = JSON.stringify({
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "fd1", name: "Alap", newLimit: 10, propositionIds: ["p1", "p2", "p3"] }],
			propositions: {
				p1: { id: "p1", schedule: { state: 2, dueDay: "2026-06-09", due: todayNoonMs - 86_400_000 } },
				p2: { id: "p2", schedule: { state: 0, due: 0 } },
				p3: { id: "p3", schedule: { state: 0, due: 0 } },
			},
			reviews: [],
		});
		fs.writeFileSync(fcStorePath, fcJson, "utf8");

		const ioStatBefore = fs.statSync(ioStorePath);
		const fcStatBefore = fs.statSync(fcStorePath);

		const h = createPhase4Harness({
			dataDirectory: dataDir,
			learningDirectory: lhRoot,
		});

		try {
			const snap = await h.call("get-state", { todayIso: "2026-06-10" });
			const load = snap.smartDashboard.externalCardLoad;
			assert.ok(load, "externalCardLoad kell legyen a dashboard snapshotban");

			// image-occlusion: 2 due review + min(3 new, 5 - 2 intro today) = 3 due new -> 5 total
			assert.equal(load.imageOcclusion.status, "ok");
			assert.equal(load.imageOcclusion.dueReviewCount, 2);
			assert.equal(load.imageOcclusion.dueNewCount, 3);
			assert.equal(load.imageOcclusion.totalDueToday, 5);
			assert.equal(load.imageOcclusion.totalCards, 6);

			// flashcards: 1 due review + 2 new -> 3 total
			assert.equal(load.flashcards.status, "ok");
			assert.equal(load.flashcards.dueReviewCount, 1);
			assert.equal(load.flashcards.dueNewCount, 2);
			assert.equal(load.flashcards.totalDueToday, 3);
			assert.equal(load.flashcards.totalCards, 3);

			assert.equal(load.totalDueToday, 8);

			// Szigorúan read-only: külső fájlok 100%-ban érintetlenek!
			assert.equal(fs.readFileSync(ioStorePath, "utf8"), ioJson);
			assert.equal(fs.readFileSync(fcStorePath, "utf8"), fcJson);
			assert.equal(fs.statSync(ioStorePath).mtimeMs, ioStatBefore.mtimeMs);
			assert.equal(fs.statSync(fcStorePath).mtimeMs, fcStatBefore.mtimeMs);

			// Host plugin-message események image-occlusion / flashcards felől frissítést váltanak ki
			const emittedBefore = h.emitted.length;
			h.dispatchHostEvent({ type: "plugin-message", pluginId: "image-occlusion", topic: "changed" });
			h.dispatchHostEvent({ type: "plugin-message", pluginId: "flashcards", topic: "changed" });
			assert.equal(h.emitted.length, emittedBefore + 2);
		} finally {
			h.dispose();
		}
	});
});
