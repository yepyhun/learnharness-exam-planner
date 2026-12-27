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
	PluginFrontendContext,
	PluginManifest,
	PluginTools,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import {
	ClipImageBlobCache,
	buildFlipbookEntries,
	renderStudyClipsPanel,
	resolveFlipbookIndex,
	scheduleSourceMessageJump,
	shouldIgnoreFlipbookKeyEvent,
	type ClipsViewState,
} from "../src/clips-view.ts";
import { QuestionBankStore } from "../src/question-bank.ts";
import { isTopicWeakForReview } from "../src/smart-practice.ts";
import {
	StudyClipStore,
	buildClipSearchText,
	createEmptyStudyClipsState,
	extractMermaidBlocksFromMarkdown,
	mergeAdjacentMarkdownBlocks,
	pruneStudyClipsForDeletedCourse,
	pruneStudyClipsForDeletedTopic,
	resolveMermaidBlocksFromSession,
	wrapMermaidFence,
} from "../src/study-clips.ts";
import { renderTodayView, type TodayViewCallbacks } from "../src/today-view.ts";
import type {
	Course,
	DeleteStudyClipResult,
	GetClipImageResult,
	GetStudyClipsResult,
	MoveStudyClipResult,
	PlannerSnapshot,
	PracticeTopicProjection,
	ResolveClipTargetResult,
	SaveStudyClipResult,
	SmartPracticeRow,
	StudyClip,
	Topic,
} from "../src/types.ts";
import { mountPlannerView } from "../src/view.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ep-study-clips-"): string {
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

// Minimal valid 1x1 PNG
const SAMPLE_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
// Minimal valid JPEG header bytes
const SAMPLE_JPG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString("base64");
// Raw SVG (must be rejected)
const SAMPLE_SVG_BASE64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf8").toString("base64");

function createBackendHarness(opts: {
	dataDir?: string;
	sessions?: Record<string, ChatRecord>;
	getSessionOverride?: (id: string) => ChatRecord | null;
} = {}) {
	const dataDir = opts.dataDir ?? makeTempDir("ep-clips-backend-");
	const sessions = opts.sessions ?? {};
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const abortController = new AbortController();

	const manifest: PluginManifest = {
		apiVersion: 1,
		id: "exam-planner",
		name: "Vizsgatervező",
		version: "4.8.0",
		minAppVersion: "0.7.0",
		main: "main.js",
		backend: "backend.cjs",
		styles: "styles.css",
	};

	const ctx: PluginBackendContext = {
		manifest,
		directory: dataDir,
		dataDirectory: dataDir,
		storage: {} as never,
		signal: abortController.signal,
		cleanup: () => undefined,
		learning: {
			directory: dataDir,
			listSessions: (): ChatListItem[] =>
				Object.values(sessions).map((s) => ({
					id: s.id,
					title: s.title,
					kind: s.kind,
					updatedAt: s.updatedAt,
					busy: false,
				})) as unknown as ChatListItem[],
			getSession: (id: string) => {
				if (opts.getSessionOverride) return opts.getSessionOverride(id);
				return sessions[id] ?? null;
			},
			graph: (): GraphSnapshot => ({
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
			}),
			readGraphFile: () => [] as never,
		},
		inference: {
			catalog: async () =>
				({
					models: [],
					defaults: null,
					rolePins: {},
					slots: { strong: null, cheap: null, vision: null },
					providers: [],
				}) as never,
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () => {
				throw new Error("unused");
			},
		},
		agents: {} as never,
		workers: {} as never,
		createBackgroundTool: () => ({}) as never,
		registerInstructions: () => () => undefined,
		registerTools: (_t: PluginTools) => () => undefined,
		registerQuestionType: () => () => undefined,
		registerProblemType: () => () => undefined,
		registerConcludeType: () => () => undefined,
		handle(name, fn) {
			handlers.set(name, fn);
			return () => handlers.delete(name);
		},
		registerSessionKind: () => () => undefined,
		registerRecordKind: () => () => undefined,
		records: { extractNow: async () => ({ status: "nothing" }) } as never,
		events: {
			on: () => () => undefined,
			emit(topic, data) {
				emitted.push({ topic, data });
			},
		},
	};

	const dispose = activate(ctx);
	return {
		dataDir,
		handlers,
		emitted,
		abortController,
		call: async <T = unknown>(op: string, input: unknown = {}): Promise<T> => {
			const h = handlers.get(op);
			assert.ok(h, `Hiányzó RPC handler: ${op}`);
			return (await h(input)) as T;
		},
		dispose: () => {
			if (typeof dispose === "function") dispose();
		},
	};
}

describe("StudyClipStore — atomi perzisztencia, .bak recovery, version>1 fail-closed & biztonság", () => {
	it("üres indulás, atomi mentés (.bak), újratöltés és külső változás detektálás", () => {
		const dir = makeTempDir();
		const store = new StudyClipStore(dir);
		const loaded0 = store.load();
		assert.equal(loaded0.state.version, 1);
		assert.equal(loaded0.state.clips.length, 0);
		assert.equal(loaded0.recoveryWarning, null);

		const now = "2026-06-15T10:00:00.000Z";
		const state1 = {
			version: 1 as const,
			revision: 1,
			clips: [
				{
					id: "clip-1",
					courseId: "course-1",
					topicId: "topic-1",
					blocks: [{ kind: "markdown" as const, markdown: "**Keresleti görbe** alapösszefüggés." }],
					searchText: "Keresleti görbe alapösszefüggés.",
					sourceChatId: "chat-1",
					sourceMessageId: "msg-1",
					createdAt: now,
					updatedAt: now,
				},
			],
		};
		store.save(state1);
		assert.equal(fs.existsSync(store.filePath), true);
		assert.equal(fs.existsSync(store.backupPath), true);
		assert.equal(store.hasExternalDiskChange(), false);

		// Külső módosítás
		const externalState = { ...state1, revision: 2 };
		fs.writeFileSync(store.filePath, JSON.stringify(externalState, null, "\t") + "\n", "utf8");
		assert.equal(store.hasExternalDiskChange(), true);
		const reloaded = store.reloadIfChangedOnDisk();
		assert.equal(reloaded.changed, true);
		assert.ok("result" in reloaded);
		assert.equal(reloaded.result.state.revision, 2);
		assert.equal(store.hasExternalDiskChange(), false);
	});

	it("version > 1 esetén fail-closed hibát dob (0 írás és 0 átnevezés!)", () => {
		const dir = makeTempDir();
		const store = new StudyClipStore(dir);
		const futureRaw = JSON.stringify({ version: 2, revision: 5, clips: [] });
		fs.writeFileSync(store.filePath, futureRaw, "utf8");

		assert.throws(() => store.load(), /újabb verziójú/i);
		assert.equal(fs.existsSync(store.filePath), true);
		assert.equal(fs.readFileSync(store.filePath, "utf8"), futureRaw);
		const corruptFiles = fs.readdirSync(dir).filter((f) => f.includes(".corrupt-"));
		assert.equal(corruptFiles.length, 0);
	});

	it("sérült JSON esetén .corrupt-* mentés + .bak visszaállítás recoveryWarning-gel", () => {
		const dir = makeTempDir();
		const store = new StudyClipStore(dir);
		const now = "2026-06-15T10:00:00.000Z";
		store.save({
			version: 1,
			revision: 3,
			clips: [
				{
					id: "clip-ok",
					courseId: "c1",
					topicId: "t1",
					blocks: [{ kind: "markdown", markdown: "Megmentett tétel" }],
					searchText: "Megmentett tétel",
					createdAt: now,
					updatedAt: now,
				},
			],
		});

		fs.writeFileSync(store.filePath, "{broken json", "utf8");
		const recovered = store.load();
		assert.equal(recovered.state.clips.length, 1);
		assert.equal(recovered.state.clips[0]!.id, "clip-ok");
		assert.ok(recovered.recoveryWarning);
		assert.ok(recovered.recoveryWarning.corruptBackupFile.startsWith("study-clips.corrupt-"));
		assert.equal(fs.existsSync(path.join(dir, recovered.recoveryWarning.corruptBackupFile)), true);
	});

	it("képtárolás: magic-byte validáció (PNG/JPG elfogadva, nyers SVG elutasítva), path traversal & symlink védelem", () => {
		const dir = makeTempDir();
		const store = new StudyClipStore(dir);

		const png = store.saveImage(SAMPLE_PNG_BASE64);
		assert.equal(png.mime, "image/png");
		assert.equal(png.ext, ".png");

		const jpg = store.saveImage(SAMPLE_JPG_BASE64);
		assert.equal(jpg.mime, "image/jpeg");

		assert.throws(() => store.saveImage(SAMPLE_SVG_BASE64), /PNG|JPEG|WEBP|GIF|képtípus/i);

		const readBack = store.readImage(png.imageId);
		assert.equal(readBack.mime, "image/png");
		assert.equal(readBack.base64, SAMPLE_PNG_BASE64);

		// Path traversal elutasítva
		assert.throws(() => store.readImage("../exam-planner.json"), /érvénytelen|imageId/i);
		assert.throws(() => store.readImage("..\\..\\secret"), /érvénytelen|imageId/i);
		assert.throws(() => store.readImage("not-a-valid-id/foo"), /érvénytelen|imageId/i);

		// Törlés
		store.deleteImageFiles([png.imageId]);
		assert.throws(() => store.readImage(png.imageId), /nem található/i);
	});

	it("mergeAdjacentMarkdownBlocks, buildClipSearchText, wrapMermaidFence és cascade-prune pure helper-ek", () => {
		const merged = mergeAdjacentMarkdownBlocks([
			{ kind: "markdown", markdown: "Első bekezdés" },
			{ kind: "markdown", markdown: "Második bekezdés" },
			{ kind: "image", imageId: "11111111-1111-1111-1111-111111111111", mime: "image/png", alt: "Ábra 1" },
			{ kind: "markdown", markdown: "Harmadik" },
		]);
		assert.equal(merged.length, 3);
		assert.equal(merged[0]!.kind, "markdown");
		assert.equal((merged[0] as { kind: "markdown"; markdown: string }).markdown, "Első bekezdés\n\nMásodik bekezdés");
		assert.equal(merged[1]!.kind, "image");
		assert.equal(merged[2]!.kind, "markdown");

		const searchText = buildClipSearchText(merged);
		assert.ok(searchText.includes("Első bekezdés"));
		assert.ok(searchText.includes("Ábra 1"));

		const fenced = wrapMermaidFence("graph TD\n  A[\"```nested```\"] --> B");
		assert.ok(fenced.startsWith("````mermaid\n"));
		assert.ok(fenced.endsWith("\n````"));

		const now = "2026-06-15T10:00:00.000Z";
		const state = {
			version: 1 as const,
			revision: 1,
			clips: [
				{
					id: "c1",
					courseId: "course-a",
					topicId: "topic-a1",
					blocks: [{ kind: "image" as const, imageId: "img-shared", mime: "image/png" as const }],
					searchText: "a1",
					createdAt: now,
					updatedAt: now,
				},
				{
					id: "c2",
					courseId: "course-a",
					topicId: "topic-a2",
					blocks: [
						{ kind: "image" as const, imageId: "img-shared", mime: "image/png" as const },
						{ kind: "image" as const, imageId: "img-only-a2", mime: "image/png" as const },
					],
					searchText: "a2",
					createdAt: now,
					updatedAt: now,
				},
				{
					id: "c3",
					courseId: "course-b",
					topicId: "topic-b1",
					blocks: [{ kind: "image" as const, imageId: "img-b", mime: "image/png" as const }],
					searchText: "b1",
					createdAt: now,
					updatedAt: now,
				},
			],
		};

		const prunedTopic = pruneStudyClipsForDeletedTopic(state, "topic-a2");
		assert.equal(prunedTopic.nextState.clips.length, 2);
		assert.deepEqual(prunedTopic.orphanedImageIds, ["img-only-a2"]);

		const prunedCourse = pruneStudyClipsForDeletedCourse(state, "course-a");
		assert.equal(prunedCourse.nextState.clips.length, 1);
		assert.deepEqual(prunedCourse.orphanedImageIds.sort(), ["img-only-a2", "img-shared"]);
	});
});

describe("resolveMermaidBlocksFromSession — projectView-hű Mermaid feloldás", () => {
	it("kihagyja a thinking blokkokat, figyelembe veszi a sikeres send_to_user + text blokkokat, kihagyja a hibás/restated blokkokat és elkapja getSession hibáját", () => {
		const session = {
			id: "chat-mermaid",
			title: "Makroökonómia",
			kind: "teach",
			updatedAt: "2026-06-15T10:00:00.000Z",
			messages: [
				{
					id: "msg-1",
					role: "assistant",
					stopReason: "toolUse",
					content: [
						{ type: "thinking", thinking: "Belső terv:\n```mermaid\ngraph TD\n  THINK --> NO\n```" },
						{ type: "text", text: "Bevezető:\n```mermaid\ngraph LR\n  A --> B\n```" },
						{
							type: "toolCall",
							id: "tc-fail",
							name: "send_to_user",
							arguments: { message: "Hibás:\n```mermaid\ngraph TD\n  FAIL --> SKIP\n```" },
						},
						{
							type: "toolCall",
							id: "tc-ok",
							name: "send_to_user",
							arguments: { message: "Második ábra:\n~~~mermaid\nflowchart TD\n  C --> D\n~~~" },
						},
					],
				},
				{
					id: "res-fail",
					role: "toolResult",
					toolCallId: "tc-fail",
					toolName: "send_to_user",
					isError: true,
					content: [{ type: "text", text: "error" }],
				},
				{
					id: "res-ok",
					role: "toolResult",
					toolCallId: "tc-ok",
					toolName: "send_to_user",
					isError: false,
					content: [{ type: "text", text: "ok" }],
				},
				{
					id: "msg-restated",
					role: "assistant",
					stopReason: "stop",
					content: [{ type: "text", text: "Ismételt:\n```mermaid\ngraph TD\n  RESTATED --> HIDDEN\n```" }],
				},
			],
		} as unknown as ChatRecord;

		const blocks = resolveMermaidBlocksFromSession(() => session, "chat-mermaid", "msg-1");
		assert.deepEqual(blocks, ["graph LR\n  A --> B", "flowchart TD\n  C --> D"]);

		// Restated üzenet text-je reasoning-nek számít -> 0 megjelenített Mermaid blokk
		const restatedBlocks = resolveMermaidBlocksFromSession(() => session, "chat-mermaid", "msg-restated");
		assert.deepEqual(restatedBlocks, []);

		// getSession throw esetén nem crashel -> []
		const safeBlocks = resolveMermaidBlocksFromSession(
			() => {
				throw new Error("Invalid session id");
			},
			"../bad",
			"msg-1",
		);
		assert.deepEqual(safeBlocks, []);

		// Direct markdown extractor
		assert.deepEqual(
			extractMermaidBlocksFromMarkdown("````mermaid\ngraph TD\n  X --> Y\n````\n\n```ts\nconst a = 1;\n```"),
			["graph TD\n  X --> Y"],
		);
	});
});

describe("Backend RPC-k, syncCompanion (0 short-circuit!), recoveryWarning & cascade delete", () => {
	it("teljes RPC életciklus: resolve-clip-target (auto/unlinked/ambiguous/courseMock), save/get/move/delete/get-clip-image és cascade", async () => {
		const session: ChatRecord = {
			id: "chat-linked-1",
			title: "Kereslet",
			kind: "teach",
			updatedAt: "2026-06-15T10:00:00.000Z",
			messages: [
				{
					id: "m-1",
					role: "assistant",
					stopReason: "stop",
					content: [{ type: "text", text: "```mermaid\ngraph LR\n  P --> Q\n```" }],
				},
			],
		} as unknown as ChatRecord;

		const h = createBackendHarness({ sessions: { "chat-linked-1": session } });
		try {
			const snap1 = await h.call<PlannerSnapshot>("save-course", {
				name: "Közgazdaságtan",
				color: "#3b82f6",
				examDate: "2026-07-10",
				todayIso: "2026-06-15",
			});
			const courseId = snap1.state.courses[0]!.id;

			const snap2 = await h.call<PlannerSnapshot>("bulk-add-topics", {
				courseId,
				text: "1. Kereslet és kínálat\n2. Piaci egyensúly\n3. Rugalmasság",
				todayIso: "2026-06-15",
			});
			const [t1, t2, t3] = snap2.state.topics;

			// Link chat-linked-1 to t1
			await h.call("save-topic", {
				id: t1!.id,
				courseId,
				title: t1!.title,
				linkedSessionIds: ["chat-linked-1"],
				todayIso: "2026-06-15",
			});

			// resolve-clip-target -> auto
			const autoTarget = await h.call<ResolveClipTargetResult>("resolve-clip-target", { chatId: "chat-linked-1" });
			assert.equal(autoTarget.status, "auto");
			if (autoTarget.status === "auto") {
				assert.equal(autoTarget.courseId, courseId);
				assert.equal(autoTarget.topicId, t1!.id);
			}

			// resolve-clip-target unlinked -> pick
			const unlinked = await h.call<ResolveClipTargetResult>("resolve-clip-target", { chatId: "chat-unknown" });
			assert.equal(unlinked.status, "pick");
			if (unlinked.status === "pick") {
				assert.equal(unlinked.reason, "unlinked");
				assert.equal(unlinked.courses.length, 1);
				assert.equal(unlinked.courses[0]!.topics.length, 3);
			}

			// Link same chat to t2 -> ambiguous
			await h.call("save-topic", {
				id: t2!.id,
				courseId,
				title: t2!.title,
				linkedSessionIds: ["chat-linked-1"],
				todayIso: "2026-06-15",
			});
			const ambig = await h.call<ResolveClipTargetResult>("resolve-clip-target", { chatId: "chat-linked-1" });
			assert.equal(ambig.status, "pick");
			if (ambig.status === "pick") {
				assert.equal(ambig.reason, "ambiguous");
				assert.deepEqual(ambig.matchedTopicIds.sort(), [t1!.id, t2!.id].sort());
			}

			// save-study-clip vegyes: markdown + mermaid-ref + image-upload
			const saved = await h.call<SaveStudyClipResult>("save-study-clip", {
				courseId,
				topicId: t2!.id,
				sourceChatId: "chat-linked-1",
				sourceMessageId: "m-1",
				blocks: [
					{ kind: "markdown", markdown: "Ár-kereslet kapcsolat:" },
					{ kind: "mermaid-ref", index: 0, sourceMessageId: "m-1" },
					{ kind: "image-upload", dataBase64: SAMPLE_PNG_BASE64, alt: "Görbe" },
				],
			});
			assert.equal(saved.clip.courseId, courseId);
			assert.equal(saved.clip.topicId, t2!.id);
			assert.equal(saved.clip.blocks.length, 2); // adjacent markdown + resolved mermaid merged, then image
			assert.equal(saved.clip.blocks[0]!.kind, "markdown");
			assert.ok(
				(saved.clip.blocks[0] as { kind: "markdown"; markdown: string }).markdown.includes("```mermaid\ngraph LR\n  P --> Q\n```"),
			);
			assert.equal(saved.clip.blocks[1]!.kind, "image");
			const imgId = (saved.clip.blocks[1] as { kind: "image"; imageId: string }).imageId;

			// get-clip-image
			const imgRes = await h.call<GetClipImageResult>("get-clip-image", { imageId: imgId });
			assert.equal(imgRes.mime, "image/png");
			assert.equal(imgRes.base64, SAMPLE_PNG_BASE64);

			// Save another clip on t1 to test order sorting in get-study-clips
			const savedT1 = await h.call<SaveStudyClipResult>("save-study-clip", {
				courseId,
				topicId: t1!.id,
				blocks: [{ kind: "markdown", markdown: "Első tétel jegyzet" }],
			});

			const list = await h.call<GetStudyClipsResult>("get-study-clips", { courseId });
			assert.equal(list.clips.length, 2);
			assert.equal(list.clips[0]!.topicId, t1!.id); // order 1 before order 2!
			assert.equal(list.clips[1]!.topicId, t2!.id);

			// Snapshot includes studyClipsSummary
			const stateSnap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-15" });
			assert.equal(stateSnap.studyClipsSummary?.totalClips, 2);
			assert.equal(stateSnap.studyClipsSummary?.countByCourse[courseId], 2);
			assert.equal(stateSnap.studyClipsSummary?.countByTopic[t2!.id], 1);

			// move-study-clip t2 -> t3
			const moved = await h.call<MoveStudyClipResult>("move-study-clip", {
				clipId: saved.clip.id,
				targetCourseId: courseId,
				targetTopicId: t3!.id,
			});
			assert.equal(moved.clip.topicId, t3!.id);
			assert.equal(moved.summary.countByTopic[t3!.id], 1);
			assert.equal(moved.summary.countByTopic[t2!.id] ?? 0, 0);

			// delete-topic cascade (t3) removes clip + orphaned image file
			const imgFile = path.join(h.dataDir, "clip-images", `${imgId}.png`);
			assert.equal(fs.existsSync(imgFile), true);
			await h.call("delete-topic", { id: t3!.id, todayIso: "2026-06-15" });
			assert.equal(fs.existsSync(imgFile), false);

			// delete-study-clip
			const del = await h.call<DeleteStudyClipResult>("delete-study-clip", { clipId: savedT1.clip.id });
			assert.equal(del.deleted, true);
			assert.equal(del.summary.totalClips, 0);

			// exam-planner.json version remains 2
			const mainJson = JSON.parse(fs.readFileSync(path.join(h.dataDir, "exam-planner.json"), "utf8"));
			assert.equal(mainJson.version, 2);
		} finally {
			h.dispose();
		}
	});

	it("syncCompanion NEM short-circuitel: questionBankStore változás mellett is észleli és adoptálja/hibázza a studyClipStore változását", async () => {
		const dataDir = makeTempDir("ep-sync-companion-");
		const h = createBackendHarness({ dataDir });
		try {
			const snap = await h.call<PlannerSnapshot>("save-course", {
				name: "Statisztika",
				color: "#22c55e",
				examDate: "2026-07-20",
				todayIso: "2026-06-15",
			});
			const courseId = snap.state.courses[0]!.id;
			const snap2 = await h.call<PlannerSnapshot>("bulk-add-topics", {
				courseId,
				text: "1. Valószínűségszámítás",
				todayIso: "2026-06-15",
			});
			const topicId = snap2.state.topics[0]!.id;

			// Külsőleg módosítjuk MIND A KÉT sidecar fájlt (question-bank.json ÉS study-clips.json)!
			const qbStore = new QuestionBankStore(dataDir);
			qbStore.save({
				version: 1,
				revision: 1,
				questions: [],
				styleProfileByContainer: { [courseId]: "Számításos feladatok" },
			});
			const clipStore = new StudyClipStore(dataDir);
			const now = "2026-06-15T12:00:00.000Z";
			clipStore.save({
				version: 1,
				revision: 1,
				clips: [
					{
						id: "ext-clip-1",
						courseId,
						topicId,
						blocks: [{ kind: "markdown", markdown: "Bayes-tétel külső mentésből" }],
						searchText: "Bayes-tétel külső mentésből",
						createdAt: now,
						updatedAt: now,
					},
				],
			});

			// get-state -> syncFromDisk({ strictOnInvalid: false }) mindkettőt be kell töltse!
			const synced = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-15" });
			assert.equal(synced.questionBankSummary.styleProfileByContainer[courseId], "Számításos feladatok");
			assert.equal(synced.studyClipsSummary?.totalClips, 1);

			// Ha study-clips.json külsőleg korrupt lesz, a save-course (transact strictOnInvalid: true)
			// pontosan a "Külső hasznos-részek-változás..." hibaüzenettel álljon le (NEM kérdésbank prefixszel!).
			fs.writeFileSync(clipStore.filePath, "{corrupt!", "utf8");
			await assert.rejects(
				() =>
					h.call("save-topic", {
						id: topicId,
						courseId,
						title: "Valószínűségszámítás (friss)",
						todayIso: "2026-06-15",
					}),
				/Külső hasznos-részek-változás/,
			);
		} finally {
			h.dispose();
		}
	});

	it("startup recoveryWarning látszik get-state-ben és dismiss-recovery-warning törli", async () => {
		const dataDir = makeTempDir("ep-clips-recovery-");
		fs.writeFileSync(path.join(dataDir, "study-clips.json"), "{broken-startup-json", "utf8");

		const h = createBackendHarness({ dataDir });
		try {
			const snap1 = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-15" });
			assert.ok(snap1.recoveryWarning);
			assert.ok(snap1.recoveryWarning.corruptBackupFile.startsWith("study-clips.corrupt-"));

			const snap2 = await h.call<PlannerSnapshot>("dismiss-recovery-warning", { todayIso: "2026-06-15" });
			assert.equal(snap2.recoveryWarning, null);
		} finally {
			h.dispose();
		}
	});

	it("W1/M09 regresszió: commitStudyClips tranzakció közbeni külső módosításnál elutasítja a felülírást és visszagörgeti az újonnan kiírt képfájlt", async () => {
		const dataDir = makeTempDir("ep-clips-midtx-");
		let injectRace = false;
		const clipsFile = path.join(dataDir, "study-clips.json");

		const h = createBackendHarness({
			dataDir,
			getSessionOverride: (id) => {
				if (injectRace) {
					injectRace = false;
					// Tranzakció KÖZBEN (syncFromDisk UTÁN, commitStudyClips ELŐTT) külső írás történik!
					const extNow = "2026-06-15T12:00:00.000Z";
					fs.writeFileSync(
						clipsFile,
						JSON.stringify(
							{
								version: 1,
								revision: 99,
								clips: [
									{
										id: "external-race-clip",
										courseId: "c-ext",
										topicId: "t-ext",
										blocks: [{ kind: "markdown", markdown: "Külső mentés" }],
										searchText: "Külső mentés",
										createdAt: extNow,
										updatedAt: extNow,
									},
								],
							},
							null,
							"\t",
						) + "\n",
						"utf8",
					);
				}
				return {
					id,
					title: "Kereslet",
					kind: "teach",
					updatedAt: "2026-06-15T10:00:00.000Z",
					messages: [
						{
							id: "m-race",
							role: "assistant",
							stopReason: "stop",
							content: [{ type: "text", text: "```mermaid\ngraph LR\n  A --> B\n```" }],
						},
					],
				} as unknown as ChatRecord;
			},
		});
		try {
			const s1 = await h.call<PlannerSnapshot>("save-course", {
				name: "Pénzügytan",
				color: "#3b82f6",
				examDate: "2026-07-15",
				todayIso: "2026-06-15",
			});
			const courseId = s1.state.courses[0]!.id;
			const s2 = await h.call<PlannerSnapshot>("bulk-add-topics", {
				courseId,
				text: "1. Kamatszámítás",
				todayIso: "2026-06-15",
			});
			const topicId = s2.state.topics[0]!.id;

			// Először mentünk 1 érvényes clipet, hogy legyen fingerprint a study-clips.json-on
			await h.call("save-study-clip", {
				courseId,
				topicId,
				blocks: [{ kind: "markdown", markdown: "Kezdő mentés" }],
			});

			injectRace = true;
			await assert.rejects(
				() =>
					h.call("save-study-clip", {
						courseId,
						topicId,
						sourceChatId: "chat-race",
						sourceMessageId: "m-race",
						blocks: [
							{ kind: "mermaid-ref", index: 0, sourceMessageId: "m-race" },
							{ kind: "image-upload", dataBase64: SAMPLE_PNG_BASE64, alt: "Rollback kép" },
						],
					}),
				/Külső módosítás észlelve a study-clips\.json/,
			);

			// Külső tartalom sértetlen maradt és a visszagörgetett kép eltűnt a lemezről
			const onDisk = JSON.parse(fs.readFileSync(clipsFile, "utf8"));
			assert.equal(onDisk.revision, 99);
			const imagesDir = path.join(dataDir, "clip-images");
			const remainingImgs = fs.existsSync(imagesDir) ? fs.readdirSync(imagesDir) : [];
			assert.deepEqual(remainingImgs, []);
		} finally {
			h.dispose();
		}
	});
});

describe("isTopicWeakForReview & Flipbook tiszta logika, LRU Blob cache, Forrás ↗ jump", () => {
	it("isTopicWeakForReview mind a 6 feltételt helyesen értékeli", () => {
		const base = {
			status: "understood" as const,
			confidence: 8 as const,
			reps: 2,
			lifecycle: "practiced" as const,
			activeMistakeCount: 0,
			recentWindowMistakeCount: 0,
			openRetestCount: 0,
			rExamSkip: 0.95,
			targetRetention: 0.9,
		};
		assert.equal(isTopicWeakForReview(base), false);
		assert.equal(isTopicWeakForReview({ ...base, status: "needs_review" }), true);
		assert.equal(isTopicWeakForReview({ ...base, confidence: 5 }), true);
		assert.equal(
			isTopicWeakForReview({
				...base,
				status: "not_started",
				confidence: 1,
				reps: 0,
				lifecycle: "unstarted",
			}),
			false,
		);
		assert.equal(isTopicWeakForReview({ ...base, activeMistakeCount: 1 }), true);
		assert.equal(isTopicWeakForReview({ ...base, recentWindowMistakeCount: 1 }), true);
		assert.equal(isTopicWeakForReview({ ...base, openRetestCount: 1 }), true);
		assert.equal(isTopicWeakForReview({ ...base, rExamSkip: 0.85 }), true);
	});

	it("buildFlipbookEntries hivatalos tétel-sorrendben adja vissza a nem-üres tételeket, támogatja a weakOnly és ékezet-független keresést", () => {
		const now = "2026-06-15T10:00:00.000Z";
		const topics: Topic[] = [
			{
				id: "t3",
				courseId: "c1",
				order: 3,
				title: "3. Pénzügyi piacok",
				status: "understood",
				confidence: 9,
				notes: "",
				lastReviewedAt: null,
				linkedSessionIds: [],
				linkedNodeIds: [],
				createdAt: now,
				updatedAt: now,
			},
			{
				id: "t1",
				courseId: "c1",
				order: 1,
				title: "1. Árrugalmasság",
				status: "needs_review",
				confidence: 4,
				notes: "",
				lastReviewedAt: null,
				linkedSessionIds: [],
				linkedNodeIds: [],
				createdAt: now,
				updatedAt: now,
			},
			{
				id: "t2",
				courseId: "c1",
				order: 2,
				title: "2. Üres tétel",
				status: "not_started",
				confidence: 1,
				notes: "",
				lastReviewedAt: null,
				linkedSessionIds: [],
				linkedNodeIds: [],
				createdAt: now,
				updatedAt: now,
			},
		];
		const clips: StudyClip[] = [
			{
				id: "clip-t3",
				courseId: "c1",
				topicId: "t3",
				blocks: [{ kind: "markdown", markdown: "Kötvény hozamgörbe" }],
				searchText: "Kötvény hozamgörbe",
				createdAt: "2026-06-15T10:05:00.000Z",
				updatedAt: "2026-06-15T10:05:00.000Z",
			},
			{
				id: "clip-t1-b",
				courseId: "c1",
				topicId: "t1",
				blocks: [{ kind: "markdown", markdown: "Második jegyzet" }],
				searchText: "Második jegyzet",
				createdAt: "2026-06-15T10:02:00.000Z",
				updatedAt: "2026-06-15T10:02:00.000Z",
			},
			{
				id: "clip-t1-a",
				courseId: "c1",
				topicId: "t1",
				blocks: [{ kind: "markdown", markdown: "Első árrugalmassági képlet" }],
				searchText: "Első árrugalmassági képlet",
				createdAt: "2026-06-15T10:01:00.000Z",
				updatedAt: "2026-06-15T10:01:00.000Z",
			},
		];

		const all = buildFlipbookEntries({
			topics,
			clips,
			projectionsByKey: {},
			targetRetention: 0.9,
			weakOnly: false,
			search: "",
		});
		assert.deepEqual(
			all.map((e) => e.topic.id),
			["t1", "t3"], // t2 üres -> átugorva; t1 order=1 < t3 order=3
		);
		assert.deepEqual(
			all[0]!.clips.map((c) => c.id),
			["clip-t1-a", "clip-t1-b"],
		);
		assert.equal(resolveFlipbookIndex(all, "t3"), 1);
		assert.equal(resolveFlipbookIndex(all, "missing"), 0);

		const weakOnly = buildFlipbookEntries({
			topics,
			clips,
			projectionsByKey: {},
			targetRetention: 0.9,
			weakOnly: true,
			search: "",
		});
		assert.deepEqual(
			weakOnly.map((e) => e.topic.id),
			["t1"],
		);

		// Ékezet-független keresés
		const searched = buildFlipbookEntries({
			topics,
			clips,
			projectionsByKey: {},
			targetRetention: 0.9,
			weakOnly: false,
			search: "kotveny",
		});
		assert.deepEqual(
			searched.map((e) => e.topic.id),
			["t3"],
		);
	});

	it("shouldIgnoreFlipbookKeyEvent blokkolja a billentyű-lapozást input/textarea/select/contenteditable és nyitott dialog/menu esetén", () => {
		const noOverlay = { querySelector: () => null };
		const withDialog = { querySelector: (sel: string) => (sel.includes("dialog") ? ({} as Element) : null) };

		assert.equal(shouldIgnoreFlipbookKeyEvent({ target: { tagName: "DIV" } }, noOverlay), false);
		assert.equal(shouldIgnoreFlipbookKeyEvent({ target: { tagName: "INPUT" } }, noOverlay), true);
		assert.equal(shouldIgnoreFlipbookKeyEvent({ target: { tagName: "TEXTAREA" } }, noOverlay), true);
		assert.equal(shouldIgnoreFlipbookKeyEvent({ target: { tagName: "SELECT" } }, noOverlay), true);
		assert.equal(shouldIgnoreFlipbookKeyEvent({ target: { tagName: "DIV", isContentEditable: true } }, noOverlay), true);
		assert.equal(shouldIgnoreFlipbookKeyEvent({ target: { tagName: "DIV" }, ctrlKey: true }, noOverlay), true);
		assert.equal(shouldIgnoreFlipbookKeyEvent({ target: { tagName: "DIV" } }, withDialog), true);
	});

	it("ClipImageBlobCache LRU kiléptetés és revokeAll felszabadítja az összes Blob URL-t", async () => {
		const created: string[] = [];
		const revoked: string[] = [];
		const prevCreate = URL.createObjectURL;
		const prevRevoke = URL.revokeObjectURL;
		let seq = 0;
		URL.createObjectURL = () => {
			const u = `blob:test-${++seq}`;
			created.push(u);
			return u;
		};
		URL.revokeObjectURL = (u: string) => {
			revoked.push(u);
		};
		try {
			const cache = new ClipImageBlobCache(2);
			const fakeCtx = {
				call: async (_op: string, input: { imageId: string }) => ({
					imageId: input.imageId,
					mime: "image/png" as const,
					base64: SAMPLE_PNG_BASE64,
				}),
			} as unknown as PluginFrontendContext;

			const u1 = await cache.getOrLoad(fakeCtx, "img-1");
			const u2 = await cache.getOrLoad(fakeCtx, "img-2");
			// Refresh img-1 so img-2 becomes LRU
			assert.equal(await cache.getOrLoad(fakeCtx, "img-1"), u1);
			const u3 = await cache.getOrLoad(fakeCtx, "img-3");

			assert.equal(cache.size, 2);
			assert.deepEqual(revoked, [u2]);
			assert.ok(typeof u3 === "string" && u3.startsWith("blob:test-"));

			cache.revokeAll();
			assert.equal(cache.size, 0);
			assert.deepEqual(revoked.sort(), [u1, u2, u3].sort());
		} finally {
			URL.createObjectURL = prevCreate;
			URL.revokeObjectURL = prevRevoke;
		}
	});

	it("BLOCKER-5 regresszió: in-flight getOrLoad közbeni revokeAll() nem hoz létre árva Blob URL-t", async () => {
		const created: string[] = [];
		const revoked: string[] = [];
		const prevCreate = URL.createObjectURL;
		const prevRevoke = URL.revokeObjectURL;
		URL.createObjectURL = () => {
			const u = `blob:race-${created.length + 1}`;
			created.push(u);
			return u;
		};
		URL.revokeObjectURL = (u: string) => {
			revoked.push(u);
		};
		try {
			const cache = new ClipImageBlobCache(10);
			let resolveCall!: (res: GetClipImageResult) => void;
			const fakeCtx = {
				call: () =>
					new Promise<GetClipImageResult>((resolve) => {
						resolveCall = resolve;
					}),
			} as unknown as PluginFrontendContext;

			const loadPromise = cache.getOrLoad(fakeCtx, "img-inflight");
			// Unmount / revokeAll történik még a válasz megérkezése előtt
			cache.revokeAll();
			resolveCall({ imageId: "img-inflight", mime: "image/png", base64: SAMPLE_PNG_BASE64 });
			const url = await loadPromise;

			assert.equal(url, null);
			assert.equal(created.length, 0);
			assert.equal(cache.size, 0);
		} finally {
			URL.createObjectURL = prevCreate;
			URL.revokeObjectURL = prevRevoke;
		}
	});

	it("BLOCKER-4 regresszió: 0 találatos Flipbook keresésnél a keresőmező megőrzi a fókuszt és kurzorpozíciót", async () => {
		class SearchDomNode {
			tagName: string;
			className = "";
			textContent = "";
			title = "";
			value = "";
			selected = false;
			hidden = false;
			disabled = false;
			selectionStart: number | null = null;
			selectionEnd: number | null = null;
			focused = false;
			style: Record<string, string> = {};
			attrs = new Map<string, string>();
			children: SearchDomNode[] = [];
			listeners = new Map<string, Array<() => void>>();

			constructor(tagName: string) {
				this.tagName = tagName.toLowerCase();
			}
			setAttribute(k: string, v: string): void {
				this.attrs.set(k, v);
			}
			getAttribute(k: string): string | null {
				return this.attrs.get(k) ?? null;
			}
			appendChild(c: SearchDomNode): SearchDomNode {
				this.children.push(c);
				return c;
			}
			append(...nodes: Array<SearchDomNode | string>): void {
				for (const n of nodes) {
					if (typeof n === "string") {
						const t = new SearchDomNode("#text");
						t.textContent = n;
						this.children.push(t);
					} else {
						this.children.push(n);
					}
				}
			}
			replaceChildren(...nodes: SearchDomNode[]): void {
				this.children = [...nodes];
			}
			addEventListener(type: string, fn: () => void): void {
				const arr = this.listeners.get(type) ?? [];
				arr.push(fn);
				this.listeners.set(type, arr);
			}
			dispatch(type: string): void {
				for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
			}
			focus(): void {
				this.focused = true;
				docObj.activeElement = this;
			}
			setSelectionRange(start: number, end: number): void {
				this.selectionStart = start;
				this.selectionEnd = end;
			}
			findAll(pred: (n: SearchDomNode) => boolean, out: SearchDomNode[] = []): SearchDomNode[] {
				if (pred(this)) out.push(this);
				for (const c of this.children) c.findAll(pred, out);
				return out;
			}
			querySelector(sel: string): SearchDomNode | null {
				if (sel.includes('data-ep-clips-search="true"')) {
					return this.findAll((n) => n.getAttribute("data-ep-clips-search") === "true")[0] ?? null;
				}
				return null;
			}
		}

		const docObj: Record<string, unknown> = {
			activeElement: null,
			createElement: (tag: string) => new SearchDomNode(tag),
			createElementNS: (_ns: string, tag: string) => new SearchDomNode(tag),
			createTextNode: (text: string) => {
				const n = new SearchDomNode("#text");
				n.textContent = text;
				return n;
			},
			querySelector: () => null,
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
		};

		const g = globalThis as Record<string, unknown>;
		const prevDoc = g.document;
		g.document = docObj;
		try {
			const now = "2026-06-15T10:00:00.000Z";
			const course: Course = {
				id: "c1",
				name: "Statisztika",
				color: "#3b82f6",
				examDate: "2026-07-01",
				bufferDays: 3,
				dailyTarget: 0,
				createdAt: now,
				updatedAt: now,
			};
			const topic: Topic = {
				id: "t1",
				courseId: "c1",
				order: 1,
				title: "1. Szórás",
				status: "in_progress",
				confidence: 5,
				notes: "",
				lastReviewedAt: null,
				linkedSessionIds: [],
				linkedNodeIds: [],
				createdAt: now,
				updatedAt: now,
			};
			const clip: StudyClip = {
				id: "cl-1",
				courseId: "c1",
				topicId: "t1",
				blocks: [{ kind: "markdown", markdown: "Variancia definíció" }],
				searchText: "Variancia definíció",
				createdAt: now,
				updatedAt: now,
			};
			const ac = new AbortController();
			const fakeCtx = {
				signal: ac.signal,
				call: async (): Promise<GetStudyClipsResult> => ({
					courseId: "c1",
					clips: [clip],
					summary: { totalClips: 1, countByCourse: { c1: 1 }, countByTopic: { t1: 1 } },
				}),
				ui: {
					mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
					mountMarkdown: () => ({ update: () => undefined, dispose: () => undefined }),
					openMenu: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: () => ({ update: () => undefined, dispose: () => undefined }),
				},
				app: { pathname: () => "/plugins/exam-planner/planner", openSession: () => undefined },
			} as unknown as PluginFrontendContext;

			const viewState: ClipsViewState = { focusedTopicId: null, weakOnly: false, search: "" };
			const panel = renderStudyClipsPanel(
				fakeCtx,
				{
					course,
					allCourses: [course],
					allTopics: [topic],
					projectionsByKey: {},
					targetRetention: 0.9,
					viewState,
					blobCache: new ClipImageBlobCache(10),
				},
				ac.signal,
			) as unknown as SearchDomNode;

			await new Promise((r) => setTimeout(r, 15));

			const searchInput = panel.querySelector('input[data-ep-clips-search="true"]')!;
			assert.ok(searchInput);
			searchInput.focus();
			searchInput.value = "nincstalalat";
			searchInput.selectionStart = 12;
			searchInput.selectionEnd = 12;
			searchInput.dispatch("input");

			const nextSearch = panel.querySelector('input[data-ep-clips-search="true"]')!;
			assert.equal(nextSearch.focused, true, "0 találatos keresésnél is fókuszban kell maradjon a keresőmező!");
			assert.equal(nextSearch.selectionStart, 12);
			assert.equal(nextSearch.selectionEnd, 12);
			ac.abort();
		} finally {
			if (prevDoc === undefined) delete g.document;
			else g.document = prevDoc;
		}
	});

	it("scheduleSourceMessageJump a plugin aktivációs ctx.signal-jához kötött, megvárja a /chat/<id> útvonalat és beállítja a #message-<id> hash-t", async () => {
		const activationAbort = new AbortController();
		let currentPath = "/plugins/exam-planner/planner";
		const openedSessions: string[] = [];
		const hashes: string[] = [];

		const fakeCtx = {
			signal: activationAbort.signal,
			app: {
				pathname: () => currentPath,
				openSession: (id: string) => {
					openedSessions.push(id);
					setTimeout(() => {
						currentPath = `/chat/${encodeURIComponent(id)}`;
					}, 15);
				},
			},
		} as unknown as PluginFrontendContext;

		scheduleSourceMessageJump(fakeCtx, "chat-42", "msg_abc_1", {
			pollMs: 10,
			timeoutMs: 500,
			setHash: (h) => hashes.push(h),
		});

		await new Promise((r) => setTimeout(r, 60));
		assert.deepEqual(openedSessions, ["chat-42"]);
		assert.deepEqual(hashes, ["#message-msg_abc_1"]);
	});
});

describe("Exam Planner IA invariánsok: 3/2 al-fül, 0 új sor összecsukott tételkártyán, Ma k>0 badge", () => {
	class MiniDomNode {
		tagName: string;
		className = "";
		textContent = "";
		title = "";
		value = "";
		selected = false;
		hidden = false;
		disabled = false;
		open = false;
		style: Record<string, string> = {};
		attrs = new Map<string, string>();
		children: MiniDomNode[] = [];
		parentNode: MiniDomNode | null = null;
		listeners = new Map<string, Array<() => void>>();

		constructor(tagName: string) {
			this.tagName = tagName.toLowerCase();
		}
		setAttribute(k: string, v: string): void {
			this.attrs.set(k, v);
			if (k === "title") this.title = v;
		}
		getAttribute(k: string): string | null {
			if (k === "title" && this.title) return this.title;
			return this.attrs.get(k) ?? null;
		}
		appendChild(child: MiniDomNode): MiniDomNode {
			child.parentNode = this;
			this.children.push(child);
			return child;
		}
		append(...nodes: Array<MiniDomNode | string>): void {
			for (const n of nodes) {
				if (typeof n === "string") {
					const t = new MiniDomNode("#text");
					t.textContent = n;
					this.appendChild(t);
				} else {
					this.appendChild(n);
				}
			}
		}
		replaceChildren(...nodes: MiniDomNode[]): void {
			for (const c of this.children) c.parentNode = null;
			this.children = [];
			for (const n of nodes) this.appendChild(n);
		}
		addEventListener(type: string, fn: () => void): void {
			const list = this.listeners.get(type) ?? [];
			list.push(fn);
			this.listeners.set(type, list);
		}
		removeEventListener(): void {}
		click(): void {
			for (const fn of this.listeners.get("click") ?? []) fn();
		}
		querySelector(): MiniDomNode | null {
			return null;
		}
		get fullText(): string {
			return [this.textContent, ...this.children.map((c) => c.fullText)].filter(Boolean).join(" ");
		}
		findAll(pred: (n: MiniDomNode) => boolean, out: MiniDomNode[] = []): MiniDomNode[] {
			if (pred(this)) out.push(this);
			for (const c of this.children) c.findAll(pred, out);
			return out;
		}
	}

	async function withMiniDom<T>(fn: () => Promise<T> | T): Promise<T> {
		const g = globalThis as Record<string, unknown>;
		const prevDoc = g.document;
		const prevHtmlInput = g.HTMLInputElement;
		g.HTMLInputElement = class FakeHTMLInputElement {};
		g.document = {
			activeElement: null,
			createElement: (tag: string) => new MiniDomNode(tag),
			createElementNS: (_ns: string, tag: string) => new MiniDomNode(tag),
			createTextNode: (text: string) => {
				const n = new MiniDomNode("#text");
				n.textContent = text;
				return n;
			},
			querySelector: () => null,
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
		};
		try {
			return await fn();
		} finally {
			if (prevDoc === undefined) delete g.document;
			else g.document = prevDoc;
			if (prevHtmlInput === undefined) delete g.HTMLInputElement;
			else g.HTMLInputElement = prevHtmlInput;
		}
	}

	function makeMinimalSnapshot(opts: { topicClips?: number; withPath?: boolean } = {}): PlannerSnapshot {
		const now = "2026-06-15T10:00:00.000Z";
		const course: Course = {
			id: "c-eco",
			name: "Közgazdaságtan",
			color: "#3b82f6",
			examDate: "2026-07-01",
			bufferDays: 3,
			dailyTarget: 0,
			createdAt: now,
			updatedAt: now,
		};
		const topic: Topic = {
			id: "t-1",
			courseId: "c-eco",
			order: 1,
			title: "1. Kereslet és kínálat",
			status: "in_progress",
			confidence: 5,
			notes: "",
			lastReviewedAt: null,
			linkedSessionIds: [],
			linkedNodeIds: [],
			createdAt: now,
			updatedAt: now,
		};
		const clipCount = opts.topicClips ?? 0;
		const proj: PracticeTopicProjection = {
			targetKey: "topic:t-1",
			target: { kind: "topic", topicId: "t-1" },
			sourceKind: "manual",
			containerId: "c-eco",
			containerName: "Közgazdaságtan",
			containerColor: "#3b82f6",
			title: topic.title,
			moduleTitle: null,
			examDate: "2026-07-01",
			daysUntilExam: 16,
			bufferDays: 3,
			inBufferWindow: false,
			lifecycle: "practiced",
			badge: "due_today",
			reasonTag: "due",
			dueToday: true,
			isSecure: false,
			priorityScore: 0.8,
			stability: 4,
			difficulty: 5,
			reps: 1,
			lapses: 0,
			rToday: 0.84,
			rExamSkip: 0.72,
			deltaRExam: 0.12,
			dueDay: "2026-06-15",
			lastPracticeDay: "2026-06-14",
			lastTeachDay: "2026-06-10",
			openRetestCount: 0,
			activeMistakeCount: 0,
			hasSevereMistake: false,
			mistakeBoost: 0,
			lastMissClass: null,
			lastVerdictSnippet: null,
			linkedSessionIds: [],
			evidence: {
				level: "independent",
				independentCount: 1,
				totalPracticeCount: 1,
				hasOpenRetest: false,
				hasSevereMistake: false,
			},
		};
		const row: SmartPracticeRow = {
			targetKey: "topic:t-1",
			target: { kind: "topic", topicId: "t-1" },
			sourceKind: "manual",
			containerName: "Közgazdaságtan",
			containerColor: "#3b82f6",
			title: topic.title,
			examDate: "2026-07-01",
			daysUntilExam: 16,
			reasonTag: "due",
			badge: "due_today",
			openRetestCount: 0,
			activeMistakeCount: 0,
			priorityScore: 0.8,
			tooltip: "",
			projection: proj,
		};
		return {
			todayIso: "2026-06-15",
			state: { version: 2, revision: 1, courses: [course], topics: [topic] },
			aiSettings: { extractorModel: null, autoStatusOnLaunch: true },
			practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
			metricsByCourse: {
				"c-eco": {
					courseId: "c-eco",
					totalTopics: 1,
					understoodTopics: 0,
					inProgressTopics: 1,
					needsReviewTopics: 0,
					notStartedTopics: 0,
					remainingTopics: 1,
					progressPct: 0,
					daysUntilExam: 16,
					effectiveStudyDays: 13,
					dailyQuota: 1,
					inBufferWindow: false,
					paceStatus: "on_track",
					averageConfidence: 5,
				},
			},
			liveSummaryByCourse: {},
			todayFocus: [],
			enrichmentsByTopic: {},
			pendingProposals: [],
			availableSessions: [],
			availableNodes: [],
			recoveryWarning: null,
			smartDashboard: {
				summary: {
					nearestExamDays: 16,
					nearestExamName: "Közgazdaságtan",
					duePracticeCount: 1,
					secureCount: 0,
					totalTrackableCount: 1,
					text: "1 esedékes tétel",
				},
				practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
				heroPracticeRows: [row],
				overflowPracticeRows: [],
				triageActive: false,
				tomorrowRows: [],
				newMaterialRows: [
					{
						targetKey: "topic:t-1",
						target: { kind: "topic", topicId: "t-1" },
						title: topic.title,
						containerName: "Közgazdaságtan",
						containerColor: "#3b82f6",
						sourceKind: "manual",
						examDate: "2026-07-01",
						daysUntilExam: 16,
						dailyQuota: 1,
					},
				],
				totalDuePracticeCount: 1,
				unboundMistakes: [],
				unboundMistakeTotal: 0,
				syncStatus: {
					learningPathAvailable: Boolean(opts.withPath),
					mistrackerAvailable: false,
				} as never,
				syncedPaths: opts.withPath
					? [
							{
								id: "lp-1",
								title: "Történelem útvonal",
								goal: "",
								config: { examDate: "2026-07-05", bufferDays: 3, dailyTarget: 0, hidden: false, color: "#22c55e" },
								daysUntilExam: 20,
								dailyTeachQuota: 1,
								totalNodes: 1,
								secureNodes: 0,
								modules: [{ id: "m1", title: "Alapok", nodes: [{ id: "n1", title: "Bevezetés", status: "not_started" }] }],
							} as never,
						]
					: [],
				projectionsByKey: { "topic:t-1": proj },
			},
			adaptiveRoadmap: {
				todayIso: "2026-06-15",
				hasActiveExams: true,
				horizonDays: 16,
				calibration: {
					activeDaysLast14: 0,
					completedTopicsCount: 0,
					ewmaActiveDayMinutes: 90,
					effectiveActiveDayMinutes: 90,
					effectiveStudyFreq: 1,
					minutesPerTEU: 30,
					effectiveDailyCapacityTEU: 3,
					calibrationLevel: "estimated",
					calibrationLabel: "Becsült",
				},
				totalDailyCapacityTEU: 3,
				reviewOverheadTodayTEU: 0,
				newCapacityTodayTEU: 3,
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
			studyClipsSummary: {
				totalClips: clipCount,
				countByCourse: clipCount > 0 ? { "c-eco": clipCount } : {},
				countByTopic: clipCount > 0 ? { "t-1": clipCount } : {},
			},
		};
	}

	it("Ma fül: k === 0 esetén 0 extra DOM, k > 0 esetén .ep-clip-count-btn megjelenik és meghívja onOpenTopicClips-t", async () => {
		await withMiniDom(() => {
			const fakeCtx = {
				ui: {
					mountButton: (slot: MiniDomNode, props: { label: string }) => {
						slot.appendChild(new MiniDomNode("button"));
						return { update: () => undefined, dispose: () => undefined };
					},
					mountBadge: (slot: MiniDomNode, props: { text: string }) => {
						const b = new MiniDomNode("span");
						b.textContent = props.text;
						slot.appendChild(b);
						return { update: () => undefined, dispose: () => undefined };
					},
				},
			} as unknown as PluginFrontendContext;

			const ac = new AbortController();
			const opened: Array<[string, string]> = [];
			const cbs: TodayViewCallbacks = {
				launchingKeys: new Set(),
				onLaunchSmart: () => undefined,
				onOpenNewCourse: () => undefined,
				onOpenCoursesTab: () => undefined,
				onOpenTopicClips: (cid, tid) => opened.push([cid, tid]),
			};

			// k === 0 -> 0 .ep-clip-count-btn
			const el0 = renderTodayView(fakeCtx, makeMinimalSnapshot({ topicClips: 0 }), ac.signal, cbs) as unknown as MiniDomNode;
			assert.equal(el0.findAll((n) => n.className.includes("ep-clip-count-btn")).length, 0);

			// k === 3 -> .ep-clip-count-btn megjelenik és kattintásra meghívja onOpenTopicClips
			const el3 = renderTodayView(fakeCtx, makeMinimalSnapshot({ topicClips: 3 }), ac.signal, cbs) as unknown as MiniDomNode;
			const btns = el3.findAll((n) => n.className.includes("ep-clip-count-btn"));
			assert.ok(btns.length >= 1);
			assert.ok(btns[0]!.fullText.includes("3"));
			btns[0]!.click();
			assert.deepEqual(opened, [["c-eco", "t-1"]]);
		});
	});

	it("Kurzus 3 al-fül, Learning Path 2 al-fül, és összecsukott tételkártya 0 új sor (Hasznos részek csak <details> belsejében)", async () => {
		await withMiniDom(async () => {
			const snap = makeMinimalSnapshot({ topicClips: 2, withPath: true });
			const container = new MiniDomNode("div");
			const ac = new AbortController();
			const fakeCtx = {
				signal: ac.signal,
				call: async (op: string) => {
					if (op === "get-state") return snap;
					if (op === "get-study-clips") return { courseId: "c-eco", clips: [], summary: snap.studyClipsSummary };
					return snap;
				},
				onNotification: () => () => undefined,
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: { pathname: () => "/plugins/exam-planner/planner", openSession: () => undefined },
				ui: {
					mountButton: (slot: MiniDomNode, props: { label: string; onClick?: () => void }) => {
						const b = new MiniDomNode("button");
						b.textContent = props.label;
						if (props.onClick) b.addEventListener("click", props.onClick);
						slot.appendChild(b);
						return { update: () => undefined, dispose: () => undefined };
					},
					mountBadge: (slot: MiniDomNode, props: { text: string }) => {
						const b = new MiniDomNode("span");
						b.textContent = props.text;
						slot.appendChild(b);
						return { update: () => undefined, dispose: () => undefined };
					},
					mountMarkdown: (slot: MiniDomNode, props: { text: string }) => {
						const d = new MiniDomNode("div");
						d.textContent = props.text;
						slot.appendChild(d);
						return { update: () => undefined, dispose: () => undefined };
					},
					openMenu: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: () => ({ update: () => undefined, dispose: () => undefined }),
				},
			} as unknown as PluginFrontendContext;

			const dispose = mountPlannerView(fakeCtx, container as unknown as HTMLElement, ac.signal);
			await new Promise((r) => setTimeout(r, 15));

			// Váltás Tantárgyak fülre
			const coursesTabBtn = container.findAll((n) => n.className.includes("ep-tab") && n.textContent.startsWith("Tantárgyak"))[0]!;
			coursesTabBtn.click();

			// Kurzus részlet: pontosan 3 al-fül (Tételek, Hasznos részek (2), Vizsgakérdések)
			const subtabs = container.findAll((n) => n.tagName === "button" && n.className.includes("ep-subtab"));
			assert.equal(subtabs.length, 3);
			assert.ok(subtabs[1]!.textContent.includes("Hasznos részek (2)"));

			// Összecsukott tételkártya: Hasznos részek csak <details data-ep-topic-details="true"> belsejében jelenik meg,
			// és W1/M16: a .ep-topic-card <details>-en kívüli közvetlen gyermek-struktúrája 0 új sort kap clipCount > 0 esetén!
			const topicCardsWithClips = container.findAll((n) => n.className.includes("ep-topic-card"));
			assert.equal(topicCardsWithClips.length, 1);
			const nonDetailsChildrenWithClips = topicCardsWithClips[0]!.children
				.filter((c) => c.getAttribute("data-ep-topic-details") !== "true")
				.map((c) => c.className);
			const detailsEls = container.findAll((n) => n.getAttribute("data-ep-topic-details") === "true");
			assert.equal(detailsEls.length, 1);
			assert.equal(detailsEls[0]!.open, false);
			assert.ok(detailsEls[0]!.fullText.includes("Hasznos részek (2)"));
			// Összehasonlítás clipCount === 0 kártyával: 0 extra közvetlen gyermek a <details>-en kívül!
			const containerZero = new MiniDomNode("div");
			const acZero = new AbortController();
			const snapZero = makeMinimalSnapshot({ topicClips: 0, withPath: true });
			const disposeZero = mountPlannerView(
				{
					...fakeCtx,
					signal: acZero.signal,
					call: async (op: string) => (op === "get-state" ? snapZero : snapZero),
				} as unknown as PluginFrontendContext,
				containerZero as unknown as HTMLElement,
				acZero.signal,
			);
			await new Promise((r) => setTimeout(r, 15));
			containerZero.findAll((n) => n.className.includes("ep-tab") && n.textContent.startsWith("Tantárgyak"))[0]!.click();
			const topicCardZero = containerZero.findAll((n) => n.className.includes("ep-topic-card"))[0]!;
			const nonDetailsChildrenZero = topicCardZero.children
				.filter((c) => c.getAttribute("data-ep-topic-details") !== "true")
				.map((c) => c.className);
			assert.deepEqual(nonDetailsChildrenWithClips, nonDetailsChildrenZero);
			assert.equal(containerZero.findAll((n) => n.getAttribute("data-ep-topic-details") === "true").length, 0);
			disposeZero();

			// Learning Path váltás: pontosan 2 al-fül (0 Hasznos részek!)
			const pathBtn = container.findAll((n) => n.tagName === "button" && n.fullText.includes("Történelem útvonal"))[0]!;
			pathBtn.click();
			const lpSubtabs = container.findAll((n) => n.tagName === "button" && n.className.includes("ep-subtab"));
			assert.equal(lpSubtabs.length, 2);
			assert.equal(
				lpSubtabs.some((b) => b.textContent.includes("Hasznos részek")),
				false,
			);

			dispose();
		});
	});
});
