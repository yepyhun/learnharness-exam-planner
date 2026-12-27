import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import type {
	ChatListItem,
	GraphNode,
	GraphSnapshot,
	PluginBackendContext,
	PluginInstructions,
	PluginManifest,
	PluginTools,
} from "learnharness-plugin-api";
import {
	EXAM_PLANNER_PRACTICE_PROPOSAL_INSTRUCTIONS,
	EXAM_PLANNER_SHARED_INSTRUCTIONS,
	EXAM_PLANNER_TEACHER_INSTRUCTIONS,
} from "../src/agent-tools.ts";
import { activate } from "../src/backend.ts";
import { pruneProposals } from "../src/store.ts";
import {
	BACKUP_FORMAT,
	MAX_CLOSED_PROPOSALS,
	MAX_PENDING_PROPOSALS,
	type ApplyProgressProposalResult,
	type DismissProgressProposalResult,
	type GetProgressProposalResult,
	type PlannerSnapshot,
	type TopicProgressProposal,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-planner-agent-tools-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

async function loadHostValidatePluginSchema(): Promise<((schema: unknown) => unknown) | null> {
	const envRoot = process.env.LEARNHARNESS_REPO_ROOT?.trim();
	const candidate = envRoot ? path.join(envRoot, "src", "core", "plugin-validation.ts") : null;
	if (candidate && fs.existsSync(candidate)) {
		const mod = await import(pathToFileURL(candidate).href);
		return mod.validatePluginSchema as (schema: unknown) => unknown;
	}
	return null;
}

function createAgentHarness(dataDirectory: string) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const instructions: PluginInstructions[] = [];
	const toolFactories: PluginTools[] = [];
	const abortController = new AbortController();

	const prop1: GraphNode = {
		id: "n_prop_spectral",
		name: "Spektráltétel",
		statement: "Valós szimmetrikus mátrix ortogonálisan diagonalizálható.",
		aliases: [],
		createdAt: "2026-05-01T00:00:00.000Z",
		provenance: [{ chatId: "chat-linked", messageId: "m-1" }],
	};
	const syntheticArg: GraphNode = {
		id: "arg_impl_77",
		name: "Synthetic arg",
		statement: "NEVER EXPOSE",
		aliases: [],
		createdAt: "2026-05-01T00:00:00.000Z",
		provenance: [{ chatId: "chat-linked", messageId: "m-2" }],
	};

	const graph: GraphSnapshot = {
		nodes: [prop1, syntheticArg],
		propositions: [prop1],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [],
		sessions: { "chat-linked": "Lineáris algebra tanulás" },
		fileSources: {},
		nodeSessions: { n_prop_spectral: ["chat-linked"], arg_impl_77: ["chat-linked"] },
		clusters: [],
	};

	const sessions: ChatListItem[] = [
		{
			id: "chat-linked",
			title: "Lineáris algebra tanulás",
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-05T12:00:00.000Z",
			kind: "teach",
			messageCount: 18,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		},
	];

	const manifest: PluginManifest = {
		apiVersion: 1,
		id: "exam-planner",
		name: "Vizsgatervező",
		version: "2.0.0",
		minAppVersion: "0.7.0",
		main: "main.js",
		backend: "backend.cjs",
		styles: "styles.css",
	};

	const ctx = {
		manifest,
		directory: dataDirectory,
		dataDirectory,
		signal: abortController.signal,
		cleanup: () => undefined,
		learning: {
			directory: dataDirectory,
			listSessions: () => sessions,
			getSession: () => null,
			graph: () => graph,
			readGraphFile: () => {
				throw new Error("unused");
			},
		},
		inference: {
			catalog: async () => ({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] }),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () => {
				throw new Error("unused");
			},
		},
		registerInstructions(contrib: PluginInstructions) {
			instructions.push(contrib);
			return () => {
				const idx = instructions.indexOf(contrib);
				if (idx >= 0) instructions.splice(idx, 1);
			};
		},
		registerTools(contrib: PluginTools) {
			toolFactories.push(contrib);
			return () => {
				const idx = toolFactories.indexOf(contrib);
				if (idx >= 0) toolFactories.splice(idx, 1);
			};
		},
		handle(name: string, handler: (input: unknown) => unknown | Promise<unknown>) {
			handlers.set(name, handler);
			return () => handlers.delete(name);
		},
		events: {
			on: () => () => undefined,
			emit(topic: string, data?: unknown) {
				emitted.push({ topic, data });
			},
		},
	} as unknown as PluginBackendContext;

	return {
		ctx,
		instructions,
		toolFactories,
		emitted,
		async call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> {
			const h = handlers.get(name);
			if (!h) throw new Error(`Missing handler: ${name}`);
			return (await h(input)) as T;
		},
	};
}

describe("EARS-01 & EARS-02: Ágens kontextus-gating, prober/teacher/practice toolok, proposal életciklus, idempotencia & GC", () => {
	it("EARS-01 & EARS-06: üres tervező 0 toolt ad; nem üresnél prober és practice csak get_context-et kap, teacher mindkettőt; host validatePluginSchema PASS; 0 csonkolás", async () => {
		const dir = makeTempDir();
		const h = createAgentHarness(dir);
		const dispose = activate(h.ctx);
		try {
			assert.equal(h.instructions.length, 3);
			const sharedInstr = h.instructions.find((i) => i.agents.length === 3);
			const teacherInstr = h.instructions.find((i) => i.agents.length === 1 && i.agents[0] === "teacher");
			const practiceInstr = h.instructions.find((i) => i.agents.length === 1 && i.agents[0] === "practice");
			assert.ok(sharedInstr, "shared instruction registration missing");
			assert.ok(teacherInstr, "teacher instruction registration missing");
			assert.ok(practiceInstr, "practice instruction registration missing");
			assert.deepEqual(sharedInstr.agents, ["prober", "teacher", "practice"]);
			assert.doesNotMatch(sharedInstr.text, /\bplan_init\b|\bask_user_question\b/);
			assert.match(teacherInstr.text, /6\/10/);
			assert.match(practiceInstr.text, /exam_planner_propose_progress/);
			assert.match(practiceInstr.text, /Practice módban/);
			assert.doesNotMatch(practiceInstr.text, /\bplan_init\b|\bask_user_question\b|\bvisual\b|\bdemo\b/i);
			assert.equal(h.toolFactories.length, 1);
			assert.deepEqual(h.toolFactories[0]!.agents, ["prober", "teacher", "practice"]);

			// Üres tervező -> 0 tool minden ágensnél
			for (const agent of ["prober", "teacher", "practice"] as const) {
				const emptyTools = h.toolFactories[0]!.create({ chatId: "chat-linked", agent, sessionKindId: agent === "practice" ? "practice" : "teach" });
				assert.deepEqual(emptyTools, []);
			}

			// Tantárgy + hosszú jegyzetű, linkelt tétel létrehozása
			const c = await h.call("save-course", {
				name: "Lineáris algebra",
				color: "#3b82f6",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			const fullNotes = `Kezdő megjegyzés — ${"X".repeat(2500)} — Záró kulcsszó_END_MARKER`;
			const t = await h.call("save-topic", {
				courseId,
				title: "Sajátértékek és spektráltétel",
				status: "in_progress",
				confidence: 3,
				notes: fullNotes,
				linkedSessionIds: ["chat-linked"],
				linkedNodeIds: ["n_prop_spectral"],
				todayIso: "2026-06-01",
			});
			const topicId = t.state.topics[0]!.id;

			// Prober: csak read-only toolok (0 propose_progress!)
			const proberTools = h.toolFactories[0]!.create({ chatId: "chat-linked", agent: "prober", sessionKindId: "teach" });
			assert.deepEqual(
				proberTools.map((tool) => tool.name),
				["exam_planner_get_context", "exam_planner_search_source", "exam_planner_read_section"],
			);
			assert.match(proberTools[0]!.description, /Aktív kötés:.*Sajátértékek és spektráltétel/);

			// Teacher & Practice: get_context + sample_questions + source tools + propose_progress (manuális kurzus mellett); Prober marad read-only!
			const teacherTools = h.toolFactories[0]!.create({ chatId: "chat-linked", agent: "teacher", sessionKindId: "teach" });
			assert.deepEqual(
				teacherTools.map((tool) => tool.name),
				[
					"exam_planner_get_context",
					"exam_planner_sample_questions",
					"exam_planner_search_source",
					"exam_planner_read_section",
					"exam_planner_propose_progress",
				],
			);
			const practiceTools = h.toolFactories[0]!.create({ chatId: "chat-unlinked", agent: "practice", sessionKindId: "practice" });
			assert.deepEqual(
				practiceTools.map((tool) => tool.name),
				[
					"exam_planner_get_context",
					"exam_planner_sample_questions",
					"exam_planner_search_source",
					"exam_planner_read_section",
					"exam_planner_propose_progress",
				],
			);
			assert.doesNotMatch(practiceTools[0]!.description, /Aktív kötés:/);

			// Valódi host validatePluginSchema ellenőrzés minden tool sémára
			const validatePluginSchema = await loadHostValidatePluginSchema();
			if (validatePluginSchema) {
				for (const tool of teacherTools) {
					assert.doesNotThrow(() => validatePluginSchema(tool.parameters), `Schema invalid: ${tool.name}`);
				}
			}

			// Pull: teljes, csonkolatlan jegyzet + graph.propositions (0 arg_...)
			const ctxRes = await proberTools[0]!.execute("tc-1", { scope: "auto" }, new AbortController().signal);
			const textBlock = ctxRes.content.find((part: { type: string }) => part.type === "text") as { text: string };
			assert.ok(textBlock.text.includes("Záró kulcsszó_END_MARKER"), "A jegyzet nem lehet csonkolva!");
			assert.ok(textBlock.text.includes("Spektráltétel"));
			assert.equal(textBlock.text.includes("arg_impl_77"), false, "Szintetikus arg_ csomópont nem jelenhet meg!");
		} finally {
			dispose?.();
		}
	});

	it("EARS-02: propose_progress nem módosít tételt; apply idempotens; >32000 noteAppend pending marad; dismissed elutasítva; GC és state-megőrzés", async () => {
		const dir = makeTempDir();
		const h = createAgentHarness(dir);
		const dispose = activate(h.ctx);
		try {
			// AI settings mentése
			await h.call("save-ai-settings", {
				extractorModel: { provider: "openai", id: "gpt-5.4" },
				autoStatusOnLaunch: false,
				todayIso: "2026-06-01",
			});

			const c = await h.call("save-course", {
				name: "Algoritmusok",
				color: "#22c55e",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			const baseNotes = "B".repeat(31900);
			const t = await h.call("save-topic", {
				courseId,
				title: "Dinamikus programozás",
				status: "in_progress",
				confidence: 2,
				notes: baseNotes,
				todayIso: "2026-06-01",
			});
			const topicId = t.state.topics[0]!.id;

			// v1 save-course / save-topic megőrzi aiSettings-t
			assert.deepEqual(t.aiSettings, {
				extractorModel: { provider: "openai", id: "gpt-5.4" },
				autoStatusOnLaunch: false,
			});

			const teacherTools = h.toolFactories[0]!.create({ chatId: "chat-linked", agent: "teacher", sessionKindId: "teach" });
			const proposeTool = teacherTools.find((tool) => tool.name === "exam_planner_propose_progress")!;

			const proposeRes = await proposeTool.execute(
				"tc-prop-1",
				{
					topicId,
					proposedStatus: "understood",
					proposedConfidence: 4,
					reason: "Önállóan levezette a rekurziót és az optimalitási elvet.",
					noteAppend: "Kiegészítés: memoizálás.",
					linkCurrentSession: true,
				},
				new AbortController().signal,
			);
			const proposalId = (proposeRes.details as { proposalId: string }).proposalId;
			assert.ok(proposalId.startsWith("prop_"));

			// Eredeti tétel érintetlen jóváhagyás előtt!
			const beforeApply = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(beforeApply.state.topics[0]!.status, "in_progress");
			assert.equal(beforeApply.state.topics[0]!.confidence, 2);
			assert.equal(beforeApply.pendingProposals.length, 1);

			// >32000 kar. jegyzet-túlcsordulás -> hiba, 0 írás, proposal marad pending!
			await assert.rejects(
				() =>
					h.call<ApplyProgressProposalResult>("apply-progress-proposal", {
						proposalId,
						noteAppend: "Z".repeat(200),
						todayIso: "2026-06-01",
					}),
				/32000|jegyzet/i,
			);
			const stillPending = await h.call<GetProgressProposalResult>("get-progress-proposal", { proposalId });
			assert.equal(stillPending.proposal?.status, "pending");

			// Sikeres jóváhagyás inline szerkesztett értékkel
			const applied = await h.call<ApplyProgressProposalResult>("apply-progress-proposal", {
				proposalId,
				status: "understood",
				confidence: 5,
				noteAppend: "Kulcs: részproblémák átfedése.",
				todayIso: "2026-06-01",
			});
			assert.equal(applied.idempotentNoOp, false);
			assert.equal(applied.proposal.status, "applied");
			assert.equal(applied.proposal.appliedConfidence, 5);
			assert.equal(applied.snapshot.state.topics[0]!.status, "understood");
			assert.equal(applied.snapshot.state.topics[0]!.confidence, 5);
			assert.ok(applied.snapshot.state.topics[0]!.notes.includes("Kulcs: részproblémák átfedése."));
			assert.ok(applied.snapshot.state.topics[0]!.linkedSessionIds.includes("chat-linked"));

			const revAfterFirstApply = applied.snapshot.state.revision;
			const notesAfterFirstApply = applied.snapshot.state.topics[0]!.notes;

			// 2. apply ugyanarra a proposalra -> idempotens no-op, 0 dupla noteAppend, 0 új revision!
			const secondApply = await h.call<ApplyProgressProposalResult>("apply-progress-proposal", {
				proposalId,
				noteAppend: "Kulcs: részproblémák átfedése.",
				todayIso: "2026-06-01",
			});
			assert.equal(secondApply.idempotentNoOp, true);
			assert.equal(secondApply.snapshot.state.revision, revAfterFirstApply);
			assert.equal(secondApply.snapshot.state.topics[0]!.notes, notesAfterFirstApply);

			// Elvetett proposal nem alkalmazható
			const p2Res = await proposeTool.execute(
				"tc-prop-2",
				{
					topicId,
					proposedStatus: "needs_review",
					proposedConfidence: 2,
					reason: "Ismétlés javasolt.",
				},
				new AbortController().signal,
			);
			const p2Id = (p2Res.details as { proposalId: string }).proposalId;
			const dismissed = await h.call<DismissProgressProposalResult>("dismiss-progress-proposal", {
				proposalId: p2Id,
				todayIso: "2026-06-01",
			});
			assert.equal(dismissed.proposal.status, "dismissed");
			await assert.rejects(
				() => h.call("apply-progress-proposal", { proposalId: p2Id, todayIso: "2026-06-01" }),
				/elvetett|dismissed/i,
			);

			// Szigorú bounded GC: >50 pending (külön chatId-kkal) -> max 50 pending marad; >100 closed -> max 100 closed marad
			for (let i = 0; i < MAX_PENDING_PROPOSALS + 8; i += 1) {
				const gcTools = h.toolFactories[0]!.create({ chatId: `chat-gc-${i}`, agent: "teacher", sessionKindId: "teach" });
				const gcPropose = gcTools.find((tool) => tool.name === "exam_planner_propose_progress")!;
				await gcPropose.execute(
					`tc-gc-p-${i}`,
					{
						topicId,
						proposedStatus: "in_progress",
						proposedConfidence: 3,
						reason: `GC pending teszt #${i}`,
					},
					new AbortController().signal,
				);
			}
			const afterPendingGc = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(afterPendingGc.pendingProposals.length, MAX_PENDING_PROPOSALS);
			// A legfrissebb megmaradt
			assert.ok(afterPendingGc.pendingProposals.some((p) => p.reason === `GC pending teszt #${MAX_PENDING_PROPOSALS + 7}`));

			// import-backup (replace) megőrzi aiSettings-t és kiszűri az árva proposalokat!
			const replacementCourse = {
				id: "c-replacement",
				name: "Fizika II.",
				color: "#f59e0b",
				examDate: "2026-07-01",
				bufferDays: 3,
				dailyTarget: 3,
				createdAt: "2026-05-01T00:00:00.000Z",
				updatedAt: "2026-05-01T00:00:00.000Z",
			};
			const replaced = await h.call("import-backup", {
				mode: "replace",
				rawJson: JSON.stringify({
					format: BACKUP_FORMAT,
					version: 1,
					exportedAt: "2026-05-15T00:00:00.000Z",
					courses: [replacementCourse],
					topics: [],
				}),
				todayIso: "2026-06-01",
			});
			assert.deepEqual(replaced.aiSettings, {
				extractorModel: { provider: "openai", id: "gpt-5.4" },
				autoStatusOnLaunch: false,
			});
			assert.equal(replaced.pendingProposals.length, 0);
			assert.equal((replaced.state.proposals ?? []).length, 0);

			// Lezárt proposalok (applied/dismissed) > 100 szigorú GC ellenőrzése
			const syntheticList: TopicProgressProposal[] = [
				...Array.from({ length: MAX_CLOSED_PROPOSALS + 7 }, (_, i) => ({
					id: `prop_closed_${i}`,
					status: (i % 2 === 0 ? "applied" : "dismissed") as "applied" | "dismissed",
					chatId: "chat-linked",
					toolCallId: `tc_c_${i}`,
					topicId: "t-1",
					courseId: "c-1",
					topicTitleSnapshot: "Tétel",
					courseNameSnapshot: "Tantárgy",
					beforeStatus: "in_progress" as const,
					beforeConfidence: 2 as const,
					proposedStatus: "understood" as const,
					proposedConfidence: 4 as const,
					noteAppend: "",
					reason: `Closed #${i}`,
					linkCurrentSession: true,
					createdAt: `2026-05-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
					updatedAt: `2026-05-01T01:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
				})),
				...Array.from({ length: MAX_PENDING_PROPOSALS + 5 }, (_, i) => ({
					id: `prop_pend_${i}`,
					status: "pending" as const,
					chatId: "chat-linked",
					toolCallId: `tc_p_${i}`,
					topicId: "t-1",
					courseId: "c-1",
					topicTitleSnapshot: "Tétel",
					courseNameSnapshot: "Tantárgy",
					beforeStatus: "in_progress" as const,
					beforeConfidence: 2 as const,
					proposedStatus: "understood" as const,
					proposedConfidence: 4 as const,
					noteAppend: "",
					reason: `Pending #${i}`,
					linkCurrentSession: true,
					createdAt: `2026-05-02T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
					updatedAt: `2026-05-02T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
				})),
			];
			const pruned = pruneProposals(syntheticList);
			const prunedClosed = pruned.filter((p) => p.status !== "pending");
			const prunedPending = pruned.filter((p) => p.status === "pending");
			assert.equal(prunedClosed.length, MAX_CLOSED_PROPOSALS);
			assert.equal(prunedPending.length, MAX_PENDING_PROPOSALS);
			assert.equal(prunedClosed.some((p) => p.id === "prop_closed_0"), false);
			assert.equal(prunedClosed.some((p) => p.id === `prop_closed_${MAX_CLOSED_PROPOSALS + 6}`), true);
			assert.equal(prunedPending.some((p) => p.id === "prop_pend_0"), false);
			assert.equal(prunedPending.some((p) => p.id === `prop_pend_${MAX_PENDING_PROPOSALS + 4}`), true);
		} finally {
			dispose?.();
		}
	});

	it("B1 & R2 #2: Path-only felhasználónál (0 manuális kurzus) exam_planner_get_context elérhető (0 propose_progress), Aktív kötés jelöléssel és Path csomópont feloldással", async () => {
		const dir = makeTempDir();
		const pathsDir = path.join(dir, "plugins", "learning-path", "data", "paths");
		fs.mkdirSync(pathsDir, { recursive: true });
		fs.writeFileSync(
			path.join(pathsDir, "lp-only.json"),
			JSON.stringify({
				schemaVersion: 1,
				revision: 2,
				path: {
					id: "lp-only",
					title: "Adatbázisok",
					goal: "Relációs modell és normalizálás",
					modules: [
						{
							id: "m1",
							title: "Normalizálás",
							nodes: [
								{
									id: "n-bcnf",
									type: "concept",
									title: "BCNF és 3NF",
									goal: "Funkcionális függőségek felbontása",
									sourceAnchor: { chapter: "4. fejezet", pages: "88-95" },
									progression: "in_progress",
									childSessions: [{ chatId: "chat-linked", kind: "teaching" }],
									errors: [
										{
											id: "err-bcnf",
											category: "discrimination_error",
											summary: "3NF és BCNF feltételek keverése",
											resolved: false,
										},
									],
								},
							],
						},
					],
				},
			}),
			"utf8",
		);

		const h = createAgentHarness(dir);
		const dispose = activate(h.ctx);
		try {
			await h.call("set-path-config", {
				pathId: "lp-only",
				examDate: "2026-06-25",
				bufferDays: 3,
				dailyTarget: 0,
				hidden: false,
				todayIso: "2026-06-01",
			});

			// 0 manuális kurzus mellett is regisztrálódnak a read-only toolok, de teacher-nél ÉS practice-nél sincs propose_progress!
			const teacherTools = h.toolFactories[0]!.create({ chatId: "chat-linked", agent: "teacher", sessionKindId: "teach" });
			assert.deepEqual(
				teacherTools.map((t) => t.name),
				[
					"exam_planner_get_context",
					"exam_planner_sample_questions",
					"exam_planner_search_source",
					"exam_planner_read_section",
				],
				"Path-only esetben csak read-only toolok jelenhetnek meg (0 propose_progress)!",
			);
			const practicePathOnlyTools = h.toolFactories[0]!.create({ chatId: "chat-linked", agent: "practice", sessionKindId: "practice" });
			assert.deepEqual(
				practicePathOnlyTools.map((t) => t.name),
				[
					"exam_planner_get_context",
					"exam_planner_sample_questions",
					"exam_planner_search_source",
					"exam_planner_read_section",
				],
				"Path-only esetben practice ágensnél sem jelenhet meg propose_progress!",
			);
			assert.match(
				teacherTools[0]!.description,
				/Aktív kötés:.*BCNF és 3NF/,
				"R2 #2: getContextDescription tüntesse fel Aktív kötés-ként a Learning Path csomópontot is!",
			);

			const autoRes = await teacherTools[0]!.execute("tc-lp-1", { scope: "auto" }, new AbortController().signal);
			const autoText = (autoRes.content.find((p: { type: string }) => p.type === "text") as { text: string }).text;
			const parsedAuto = JSON.parse(autoText) as Record<string, unknown>;
			assert.equal(parsedAuto.scope, "linked");
			const linkedNodes = parsedAuto.linkedPathNodes as Array<Record<string, unknown>>;
			assert.equal(linkedNodes.length, 1);
			assert.equal(linkedNodes[0]!.title, "BCNF és 3NF");
			assert.equal(linkedNodes[0]!.sourceAnchor, "4. fejezet · 88-95");
			assert.equal(linkedNodes[0]!.progression, "in_progress");
			assert.equal(linkedNodes[0]!.examDate, "2026-06-25");

			const overviewRes = await teacherTools[0]!.execute("tc-lp-2", { scope: "overview" }, new AbortController().signal);
			const overviewText = (overviewRes.content.find((p: { type: string }) => p.type === "text") as { text: string }).text;
			const parsedOverview = JSON.parse(overviewText) as Record<string, unknown>;
			const lpOverview = parsedOverview.learningPaths as Array<Record<string, unknown>>;
			assert.equal(lpOverview.length, 1);
			assert.equal(lpOverview[0]!.title, "Adatbázisok");
		} finally {
			dispose?.();
		}
	});
});

describe("lh-bc4 exam focus in native tools", () => {
	it("S2 teacher samples leave practice rotation byte-identical while practice increments usage", async () => {
		const dir = makeTempDir();
		const h = createAgentHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const courseId = (await h.call("save-course", {
				name: "Fixture A", color: "#3b82f6", examDate: "2026-06-25",
			})).state.courses[0]!.id;
			const topicId = (await h.call("save-topic", { courseId, title: "Kelplattice" })).state.topics[0]!.id;
			const targetKey = "topic:" + topicId;
			await h.call("save-exam-questions", {
				containerId: courseId,
				items: [{ targetKey, text: "Trace the kelplattice." }],
			});
			const sample = (agent: "teacher" | "practice") =>
				h.toolFactories[0]!.create({ chatId: "chat-linked", agent, sessionKindId: agent === "practice" ? "practice" : "teach" })
					.find((tool) => tool.name === "exam_planner_sample_questions")!
					.execute("sample", { targetKey, count: 1 }, new AbortController().signal);
			const first = await sample("practice");
			const [question] = JSON.parse((first.content[0] as { text: string }).text).questions;
			const usagePath = path.join(dir, "question-usage.json");
			const before = fs.readFileSync(usagePath, "utf8");
			assert.equal(JSON.parse(before).entries[question.id].servedCount, 1);
			const teacher = await sample("teacher");
			assert.equal(JSON.parse((teacher.content[0] as { text: string }).text).returnedCount, 1);
			assert.equal(fs.readFileSync(usagePath, "utf8"), before, "Teacher sampling leaves question usage unchanged");
			await sample("practice");
			assert.equal(JSON.parse(fs.readFileSync(usagePath, "utf8")).entries[question.id].servedCount, 2);
		} finally {
			dispose();
		}
	});

	it("S3 exposes matching Teach evidence across auto, linked, topic and course context", async () => {
		const dir = makeTempDir();
		const pathsDir = path.join(dir, "plugins", "learning-path", "data", "paths");
		fs.mkdirSync(pathsDir, { recursive: true });
		for (const [id, title] of [["lp-fixture", "Kelplattice"], ["lp-standalone", "Shellnotch"]]) {
			fs.writeFileSync(path.join(pathsDir, id + ".json"), JSON.stringify({
				schemaVersion: 1,
				revision: 1,
				path: {
					id, title: "Fixture " + id, goal: "",
					modules: [{
						id: "m1", title: "M1", nodes: [
							{
								id: "n1", type: "concept", title, goal: "", progression: "in_progress",
								childSessions: [{ chatId: "chat-linked", kind: "teaching" }],
							},
							...(id === "lp-fixture" ? [{
								id: "n2", type: "concept", title: "Pebblecrest", goal: "Trace the crest.",
								progression: "unstarted", childSessions: [],
							}] : []),
						],
					}],
				},
			}), "utf8");
		}
		const h = createAgentHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const courseId = (await h.call("save-course", {
				name: "Fixture A", color: "#3b82f6", examDate: "2026-06-25", linkedPathId: "lp-fixture",
			})).state.courses[0]!.id;
			const topicId = (await h.call("save-topic", {
				courseId, title: "Kelplattice",
			})).state.topics[0]!.id;
			await h.call("save-topic", { courseId, title: "Leafgroove" });
			await h.call("link-path-node-session", { pathId: "lp-fixture", nodeId: "n2", chatId: "chat-fallback" });
			for (const [containerId, targetKey] of [
				[courseId, "topic:" + topicId], ["lp-fixture", "lp:lp-fixture:n1"],
				["lp-fixture", "lp:lp-fixture:n2"], ["lp-standalone", "lp:lp-standalone:n1"],
			]) {
				await h.call("save-exam-questions", {
					containerId, items: [{ targetKey, text: "Trace the kelplattice." }],
				});
			}
			const getContext = h.toolFactories[0]!.create({ chatId: "chat-linked", agent: "teacher", sessionKindId: "teach" })
				.find((tool) => tool.name === "exam_planner_get_context")!;
			const read = async (scope: "auto" | "linked" | "topic" | "course") => {
				const result = await getContext.execute("context", { scope, courseId, topicId }, new AbortController().signal);
				return JSON.parse((result.content[0] as { text: string }).text);
			};
			const auto = await read("auto");
			assert.equal(auto.scope, "linked");
			const topicFocus = auto.linkedTopics[0].examFocus;
			assert.equal(topicFocus?.questionBankCount, 2, "Linked topic counts direct and inherited questions");
			assert.deepEqual(topicFocus.inheritedTargetKeys, ["lp:lp-fixture:n1"]);
			assert.ok(topicFocus.examYieldBoost > 1);
			assert.equal(auto.linkedPathNodes[0].examFocus?.questionBankCount, 1);
			assert.equal(auto.coursesOverview[0].questionBankCount, 3);
			assert.equal(auto.learningPathsOverview[0].questionBankCount, 1);
			assert.deepEqual((await read("linked")).linkedTopics[0].examFocus, topicFocus);
			assert.deepEqual((await read("topic")).topics[0].examFocus, topicFocus);
			assert.deepEqual((await read("course")).topics[0].examFocus, topicFocus);

			const focusFromLaunch = async (target: object) => {
				const launch = await h.call<{ prompt: string }>("prepare-smart-practice-launch", { target, sessionKind: "teach" });
				return JSON.parse(/<exam_focus>\n(.*?)\n<\/exam_focus>/s.exec(launch.prompt)![1]!);
			};
			assert.deepEqual(await focusFromLaunch({ kind: "topic", topicId }), topicFocus);
			assert.deepEqual(
				await focusFromLaunch({ kind: "path-node", pathId: "lp-standalone", nodeId: "n1" }),
				auto.linkedPathNodes[0].examFocus,
			);

			const fallbackTool = h.toolFactories[0]!.create({ chatId: "chat-fallback", agent: "teacher", sessionKindId: "teach" })
				.find((tool) => tool.name === "exam_planner_get_context")!;
			assert.match(fallbackTool.description, /Aktív kötés:.*Pebblecrest/, "An attached fallback node is an active binding");
			const fallbackResult = await fallbackTool.execute("context-fallback", { scope: "auto" }, new AbortController().signal);
			const fallback = JSON.parse((fallbackResult.content[0] as { text: string }).text);
			assert.equal(fallback.scope, "linked");
			assert.deepEqual(fallback.linkedTopics, []);
			assert.equal(fallback.linkedPathNodes.length, 1);
			assert.equal(fallback.linkedPathNodes[0].nodeId, "n2");
			assert.equal(fallback.linkedPathNodes[0].examDate, "2026-06-25");
			assert.deepEqual(
				fallback.linkedPathNodes[0].examFocus,
				await focusFromLaunch({ kind: "path-node", pathId: "lp-fixture", nodeId: "n2" }),
			);
			assert.deepEqual(fallback.learningPathsOverview.map((entry: { pathId: string }) => entry.pathId), ["lp-standalone"]);
			assert.equal(fs.existsSync(path.join(dir, "question-usage.json")), false);
		} finally {
			dispose();
		}
	});

	it("S6 registers initial exam-plan weighting, parking, and visual fallback scoped strictly to teacher", () => {
		const h = createAgentHarness(makeTempDir());
		const dispose = activate(h.ctx);
		try {
			assert.equal(h.instructions.length, 3);
			const teacherText = h.instructions
				.filter((i) => i.agents.includes("teacher"))
				.map((i) => i.text)
				.join("\n");
			const practiceText = h.instructions
				.filter((i) => i.agents.includes("practice"))
				.map((i) => i.text)
				.join("\n");
			const proberText = h.instructions
				.filter((i) => i.agents.includes("prober"))
				.map((i) => i.text)
				.join("\n");
			assert.match(teacherText, /^10\..*plan_init.*node map.*dedicated nodes.*zero-hit side details/im);
			assert.match(teacherText, /^11\..*park.*needs_review.*ask_user_question/im);
			assert.match(
				teacherText,
				/^11\..*explicitly wants to move on or still stalls after one narrowed sub-step.*repeated 'I don't know'/im,
			);
			assert.match(teacherText, /^12\..*visual.*demo.*quiz.*YouTube/im);
			assert.match(teacherText, /^12\..*Never paste raw TikZ code.*multistage 3D or biological processes.*prefer a step-by-step interactive demo over a crowded static SVG/im);
			assert.doesNotMatch(practiceText, /\bplan_init\b|\bask_user_question\b|\bvisual\b|\bdemo\b/i);
			assert.doesNotMatch(proberText, /\bplan_init\b|\bask_user_question\b|\bvisual\b|\bdemo\b/i);
		} finally {
			dispose();
		}
	});

	it("lh-bp8: exam_planner_propose_progress elfogadja a 6..10 szinteket és elutasítja a 0 / 11 értékeket", async () => {
		const dir = makeTempDir();
		const h = createAgentHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const c = await h.call("save-course", {
				name: "Diszkrét matematika",
				color: "#3b82f6",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			const t = await h.call("save-topic", {
				courseId,
				title: "Gráfelmélet",
				status: "in_progress",
				confidence: 6,
				todayIso: "2026-06-01",
			});
			const topicId = t.state.topics[0]!.id;

			const teacherTools = h.toolFactories[0]!.create({ chatId: "chat-conf-10", agent: "teacher", sessionKindId: "teach" });
			const propose = teacherTools.find((tool) => tool.name === "exam_planner_propose_progress")!;
			const res = await propose.execute(
				"tc-conf-9",
				{ topicId, proposedStatus: "understood", proposedConfidence: 9, reason: "Önálló időnyomásos gyakorlás hibátlan." },
				new AbortController().signal,
			);
			assert.equal((res.details as { proposedConfidence?: number }).proposedConfidence, 9);
			assert.equal((res.details as { confidenceScale?: number }).confidenceScale, 10);

			await assert.rejects(
				() =>
					propose.execute(
						"tc-conf-0",
						{ topicId, proposedStatus: "in_progress", proposedConfidence: 0, reason: "invalid" },
						new AbortController().signal,
					),
				/1 és 10/,
			);
			await assert.rejects(
				() =>
					propose.execute(
						"tc-conf-11",
						{ topicId, proposedStatus: "understood", proposedConfidence: 11, reason: "invalid" },
						new AbortController().signal,
					),
				/1 és 10/,
			);
		} finally {
			dispose();
		}
	});

	it("EARS-01 (A1): shared rule #2 és statikus Aktív kötés hint kihagyja a felesleges Turn-1 exam_planner_get_context hívást, Hot cache stabil", async () => {
		const dir = makeTempDir();
		const h = createAgentHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const sharedInstr = h.instructions.find((i) => i.agents.length === 3);
			assert.ok(sharedInstr, "shared instruction registration missing");
			// Rule #2 must instruct skipping Turn-1 call when opening prompt already has full launch context
			assert.match(sharedInstr.text, /2\..*NE hívd.*exam_planner_get_context/i);
			assert.match(sharedInstr.text, /\[truncated\]/);
			assert.match(sharedInstr.text, /… \+N további/);
			assert.match(sharedInstr.text, /sourceId/);
			// Must NOT leak teacher-only forbidden words into shared instructions
			assert.doesNotMatch(sharedInstr.text, /\bplan_init\b|\bask_user_question\b|\bvisual\b|\bdemo\b/i);

			const c = await h.call("save-course", {
				name: "Algoritmusok",
				color: "#2563eb",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			const t = await h.call("save-topic", {
				courseId,
				title: "Dinamikus programozás",
				status: "in_progress",
				confidence: 4,
				linkedSessionIds: ["chat-linked"],
				todayIso: "2026-06-01",
			});
			const topicId = t.state.topics[0]!.id;

			const boundTurn1 = h.toolFactories[0]!.create({ chatId: "chat-linked", agent: "teacher", sessionKindId: "teach" });
			const boundTurn2 = h.toolFactories[0]!.create({ chatId: "chat-linked", agent: "teacher", sessionKindId: "teach" });
			const boundGetCtx1 = boundTurn1.find((tool) => tool.name === "exam_planner_get_context")!;
			const boundGetCtx2 = boundTurn2.find((tool) => tool.name === "exam_planner_get_context")!;

			// Keeps Aktív kötés + topicId intact AND appends static parenthetical skip hint
			assert.match(boundGetCtx1.description, new RegExp(`Aktív kötés:.*topicId: "${topicId}"`));
			assert.match(boundGetCtx1.description, /\([^)]*nyitó üzenet[^)]*kihagyható[^)]*\)\s*$/);
			// Hot cache safety: byte-identical across turns
			assert.equal(boundGetCtx1.description, boundGetCtx2.description);

			// Unbound chat has neither Aktív kötés nor the static parenthetical hint
			const unbound = h.toolFactories[0]!.create({ chatId: "chat-unbound", agent: "teacher", sessionKindId: "teach" });
			const unboundGetCtx = unbound.find((tool) => tool.name === "exam_planner_get_context")!;
			assert.doesNotMatch(unboundGetCtx.description, /Aktív kötés:/);
			assert.doesNotMatch(unboundGetCtx.description, /kihagyható/);
		} finally {
			dispose();
		}
	});

	it("EARS-03 (A2a): createExamPlannerTools és exam_planner_get_context 0 getSession hívást végez (skipMomentum: true)", async () => {
		const dir = makeTempDir();
		const h = createAgentHarness(dir);
		let getSessionCalls = 0;
		const todayNowIso = new Date().toISOString();
		const todaySessions: ChatListItem[] = [
			{
				id: "chat-today-teach",
				title: "Mai tanulás",
				createdAt: todayNowIso,
				updatedAt: todayNowIso,
				kind: "teach",
				messageCount: 12,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];
		(h.ctx.learning as { listSessions: () => ChatListItem[] }).listSessions = () => todaySessions;
		(h.ctx.learning as { getSession: (id: string) => unknown }).getSession = (id: string) => {
			getSessionCalls += 1;
			return {
				id,
				kind: "teach",
				updatedAt: todayNowIso,
				messages: [
					{ role: "custom", customType: "probe-skipped", timestamp: Date.now() - 60_000 },
					{ role: "user", timestamp: Date.now(), content: "kérdés" },
				],
			};
		};

		const dispose = activate(h.ctx);
		try {
			const c = await h.call("save-course", {
				name: "Adatbázisok",
				color: "#16a34a",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			await h.call("save-topic", {
				courseId,
				title: "Normalizálás",
				status: "in_progress",
				confidence: 3,
				linkedSessionIds: ["chat-today-teach"],
				todayIso: "2026-06-01",
			});

			// Reset spy after setup RPCs
			getSessionCalls = 0;

			// 1. Tool creation (createExamPlannerTools -> getRoadmapContext) MUST NOT read chat sessions for momentum
			const tools = h.toolFactories[0]!.create({ chatId: "chat-today-teach", agent: "teacher", sessionKindId: "teach" });
			assert.equal(getSessionCalls, 0, "createExamPlannerTools must trigger 0 getSession calls");

			// 2. Executing exam_planner_get_context MUST NOT read chat sessions for momentum
			const getCtx = tools.find((tool) => tool.name === "exam_planner_get_context")!;
			const res = await getCtx.execute("tc-skip-mom", { scope: "linked" }, new AbortController().signal);
			assert.ok(res.content.length > 0);
			assert.equal(getSessionCalls, 0, "exam_planner_get_context must trigger 0 getSession calls");
		} finally {
			dispose();
		}
	});

	it("v4.6.5 EARS-01: Teacher instructions Day-1 stop-határ & #94 proposal-időzítés (0 Practice/Shared szivárgás) + semleges tool leírás", async () => {
		const dir = makeTempDir();
		const h = createAgentHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const sharedInstr = h.instructions.find((i) => i.agents.length === 3)!;
			const teacherInstr = h.instructions.find((i) => i.agents.length === 1 && i.agents[0] === "teacher")!;
			const practiceInstr = h.instructions.find((i) => i.agents.length === 1 && i.agents[0] === "practice")!;

			// Day-1 Teach stop-határ + köztes vs záró szétválasztás + reason Practice-fókusz + noteAppend tartós jegyzet
			assert.match(teacherInstr.text, /70[–-]80%/);
			assert.match(teacherInstr.text, /hideg záró-visszamondás/i);
			assert.match(teacherInstr.text, /1[–-]2\s+célzott\s+javítókör/i);
			assert.match(teacherInstr.text, /6\/10/);
			assert.match(teacherInstr.text, /önálló/i);
			assert.match(teacherInstr.text, /köztes/i);
			assert.match(teacherInstr.text, /félbehagyás/i);
			assert.match(teacherInstr.text, /CSAK[\s\S]*UTÁN/);
			assert.match(teacherInstr.text, /500/);
			assert.match(teacherInstr.text, /Practice fókusz/i);
			assert.match(teacherInstr.text, /noteAppend[\s\S]*tartós tételjegyzet/i);
			assert.match(teacherInstr.text, /leváltja/i);

			// 0 szivárgás practice és shared instrukciókba
			assert.doesNotMatch(practiceInstr.text, /hideg záró-visszamondás|70[–-]80%|piros/i);
			assert.doesNotMatch(sharedInstr.text, /hideg záró-visszamondás|70[–-]80%|piros/i);

			// Tool leírás + paraméter-séma: nincs kétértelmű "érdemi előrelépésnél", szerepel az automatikus leváltás + 500 kar. fókusz
			const c = await h.call("save-course", {
				name: "Mechanika",
				color: "#2563eb",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			await h.call("save-topic", {
				courseId,
				title: "Merev testek dinamikája",
				todayIso: "2026-06-01",
			});
			const teacherTools = h.toolFactories[0]!.create({ chatId: "chat-v465", agent: "teacher", sessionKindId: "teach" });
			const proposeTool = teacherTools.find((tool) => tool.name === "exam_planner_propose_progress")!;
			assert.ok(proposeTool);
			assert.doesNotMatch(proposeTool.description, /érdemi előrelépésnél/i);
			assert.match(proposeTool.description, /leváltja/i);
			const props = (proposeTool.parameters as unknown as { properties: Record<string, { description: string }> })
				.properties;
			assert.match(props.reason!.description, /500/);
			assert.match(props.reason!.description, /Practice/i);
			assert.match(props.noteAppend!.description, /tartós/i);
		} finally {
			dispose();
		}
	});

	it("v4.6.5 D6 / EARS-02: azonos (chatId, topicId) ismételt propose_progress auto-dismisseli az előző pendinget; hibás 2. hívás érintetlenül hagyja; más topicId/chatId/applied érintetlen", async () => {
		const dir = makeTempDir();
		const h = createAgentHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const c = await h.call("save-course", {
				name: "Analízis",
				color: "#2563eb",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			const tA = (
				await h.call("save-topic", {
					courseId,
					title: "Taylor-sorok",
					todayIso: "2026-06-01",
				})
			).state.topics[0]!;
			const tB = (
				await h.call("save-topic", {
					courseId,
					title: "Improprius integrálok",
					todayIso: "2026-06-01",
				})
			).state.topics.find((t) => t.id !== tA.id)!;

			const chat1Propose = h.toolFactories[0]!
				.create({ chatId: "chat-1", agent: "teacher", sessionKindId: "teach" })
				.find((tool) => tool.name === "exam_planner_propose_progress")!;
			const chat2Propose = h.toolFactories[0]!
				.create({ chatId: "chat-2", agent: "teacher", sessionKindId: "teach" })
				.find((tool) => tool.name === "exam_planner_propose_progress")!;

			// Korábbi applied proposal ugyanezen (chat-1, tA) párra — érintetlen kell maradjon
			const appliedRes = await chat1Propose.execute(
				"tc-app-1",
				{ topicId: tA.id, proposedStatus: "in_progress", proposedConfidence: 4, reason: "Korábbi jóváhagyott állapot." },
				new AbortController().signal,
			);
			const appliedId = (appliedRes.details as { proposalId: string }).proposalId;
			await h.call("apply-progress-proposal", { proposalId: appliedId, todayIso: "2026-06-01" });

			// Aktív pendingek: (chat-1, tA), (chat-1, tB), (chat-2, tA)
			const p1Res = await chat1Propose.execute(
				"tc-p1",
				{ topicId: tA.id, proposedStatus: "in_progress", proposedConfidence: 5, reason: "Első pending javaslat." },
				new AbortController().signal,
			);
			const p1Id = (p1Res.details as { proposalId: string }).proposalId;
			const pBRes = await chat1Propose.execute(
				"tc-pB",
				{ topicId: tB.id, proposedStatus: "in_progress", proposedConfidence: 5, reason: "Másik topic pending." },
				new AbortController().signal,
			);
			const pBId = (pBRes.details as { proposalId: string }).proposalId;
			const p2ChatRes = await chat2Propose.execute(
				"tc-p2c",
				{ topicId: tA.id, proposedStatus: "in_progress", proposedConfidence: 5, reason: "Másik chat pending." },
				new AbortController().signal,
			);
			const p2ChatId = (p2ChatRes.details as { proposalId: string }).proposalId;

			// Plan Arbiter WARNING #2: hibás 2. hívás (pl. >500 kar. reason -> store validáció dob) NEM dismisselheti p1-et!
			await assert.rejects(
				() =>
					chat1Propose.execute(
						"tc-bad",
						{
							topicId: tA.id,
							proposedStatus: "in_progress",
							proposedConfidence: 6,
							reason: "X".repeat(520),
						},
						new AbortController().signal,
					),
				/500|indoklás/i,
			);
			const p1AfterBad = await h.call<GetProgressProposalResult>("get-progress-proposal", { proposalId: p1Id });
			assert.equal(p1AfterBad.proposal?.status, "pending", "Invalid 2nd createProposal must NOT dismiss existing pending");

			// Érvényes 2. hívás (chat-1, tA)-ra: p1 -> dismissed, új p2 -> pending; többi érintetlen
			const p2Res = await chat1Propose.execute(
				"tc-p2",
				{ topicId: tA.id, proposedStatus: "in_progress", proposedConfidence: 6, reason: "Frissített záróértékelés." },
				new AbortController().signal,
			);
			const p2Id = (p2Res.details as { proposalId: string }).proposalId;
			assert.notEqual(p2Id, p1Id);

			const p1After = await h.call<GetProgressProposalResult>("get-progress-proposal", { proposalId: p1Id });
			const p2After = await h.call<GetProgressProposalResult>("get-progress-proposal", { proposalId: p2Id });
			const pBAfter = await h.call<GetProgressProposalResult>("get-progress-proposal", { proposalId: pBId });
			const p2ChatAfter = await h.call<GetProgressProposalResult>("get-progress-proposal", { proposalId: p2ChatId });
			const appliedAfter = await h.call<GetProgressProposalResult>("get-progress-proposal", { proposalId: appliedId });

			assert.equal(p1After.proposal?.status, "dismissed");
			assert.equal(p2After.proposal?.status, "pending");
			assert.equal(pBAfter.proposal?.status, "pending");
			assert.equal(p2ChatAfter.proposal?.status, "pending");
			assert.equal(appliedAfter.proposal?.status, "applied");

			const snap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-01" });
			const chat1TopicAPending = snap.pendingProposals.filter((p) => p.chatId === "chat-1" && p.topicId === tA.id);
			assert.equal(chat1TopicAPending.length, 1);
			assert.equal(chat1TopicAPending[0]!.id, p2Id);
		} finally {
			dispose();
		}
	});

	it("v4.6.5 D5 / EARS-05: pruneProposals védi minden aktív tétel legfrissebb applied javaslatát (105+ closed & korrupt updatedAt)", () => {
		const makeProp = (
			id: string,
			topicId: string,
			status: TopicProgressProposal["status"],
			updatedAt: string,
		): TopicProgressProposal => ({
			id,
			status,
			chatId: `chat-${id}`,
			toolCallId: `tc-${id}`,
			topicId,
			courseId: "c-1",
			topicTitleSnapshot: `Tétel ${topicId}`,
			courseNameSnapshot: "Algoritmusok",
			beforeStatus: "not_started",
			beforeConfidence: 2,
			proposedStatus: "in_progress",
			proposedConfidence: 6,
			noteAppend: "",
			reason: `Indoklás ${id}`,
			linkCurrentSession: true,
			createdAt: updatedAt,
			updatedAt,
		});

		// (a) 1 régi applied (t-old) + 105 újabb closed (t-hot) -> t-old applied megmarad, összhossz === 100
		const caseA: TopicProgressProposal[] = [
			makeProp("old-applied", "t-old", "applied", "2026-01-01T00:00:00.000Z"),
			...Array.from({ length: 105 }, (_, i) =>
				makeProp(
					`hot-${i}`,
					"t-hot",
					i % 2 === 0 ? "applied" : "dismissed",
					new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString(),
				),
			),
		];
		const prunedA = pruneProposals(caseA, new Set(["t-old", "t-hot"]));
		assert.equal(prunedA.length, MAX_CLOSED_PROPOSALS);
		assert.ok(prunedA.some((p) => p.id === "old-applied"), "t-old latest applied must survive >100 closed prune");
		assert.ok(prunedA.some((p) => p.id === "hot-104"), "t-hot latest applied must survive");

		// (b) 105 külön aktív tétel mindegyikén 1 applied + 5 dismissed (110 closed) -> mind a 105 applied megmarad, 5 dismissed kiesik
		const active105 = new Set(Array.from({ length: 105 }, (_, i) => `t-${i}`));
		const caseB: TopicProgressProposal[] = [
			...Array.from({ length: 105 }, (_, i) =>
				makeProp(`app-${i}`, `t-${i}`, "applied", new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()),
			),
			...Array.from({ length: 5 }, (_, i) =>
				makeProp(`dis-${i}`, "t-0", "dismissed", new Date(Date.UTC(2026, 5, 1, 0, i)).toISOString()),
			),
		];
		const prunedB = pruneProposals(caseB, active105);
		assert.equal(prunedB.length, 105);
		assert.equal(prunedB.filter((p) => p.status === "applied").length, 105);
		assert.equal(prunedB.filter((p) => p.status === "dismissed").length, 0);

		// (c) Plan Arbiter WARNING #1 + Codex WARNING #1/#2: korrupt "not-a-date" / "bad-9999" updatedAt
		// nem rendeződhet érvényes ISO elé, ÉS korrupt updatedAt + érvényes createdAt visszaesik createdAt-ra!
		const caseC: TopicProgressProposal[] = [
			makeProp("valid-applied", "t-old", "applied", "2026-05-01T00:00:00.000Z"),
			makeProp("corrupt-applied", "t-old", "applied", "not-a-date"),
			makeProp("corrupt-9999", "t-old", "applied", "bad-9999"),
			...Array.from({ length: 105 }, (_, i) =>
				makeProp(
					`dis-hot-${i}`,
					"t-hot",
					"dismissed",
					i === 104 ? "bad-9999" : new Date(Date.UTC(2026, 5, 2, 0, i)).toISOString(),
				),
			),
		];
		const prunedC = pruneProposals(caseC, new Set(["t-old", "t-hot"]));
		assert.equal(prunedC.length, MAX_CLOSED_PROPOSALS);
		assert.ok(prunedC.some((p) => p.id === "valid-applied"), "Valid applied must win over corrupt timestamps");
		assert.equal(prunedC.some((p) => p.id === "corrupt-applied"), false, "Corrupt 'not-a-date' must not take protected slot");
		assert.equal(prunedC.some((p) => p.id === "corrupt-9999"), false, "Strict ISO check must reject 'bad-9999'");
		assert.equal(prunedC.some((p) => p.id === "dis-hot-104"), false, "Corrupt 'bad-9999' dismissed must sort last (-Infinity)");

		// (d) createdAt fallback összhangban resolveFreshAppliedProposalReason-nel:
		// t-fallback régebbi februári valid vs újabb márciusi createdAt + korrupt updatedAt ("bad-9999") -> márciusi nyer!
		const caseD: TopicProgressProposal[] = [
			makeProp("feb-applied", "t-fallback", "applied", "2026-02-01T00:00:00.000Z"),
			{
				...makeProp("mar-created-fallback", "t-fallback", "applied", "bad-9999"),
				createdAt: "2026-03-01T00:00:00.000Z",
			},
			...Array.from({ length: 105 }, (_, i) =>
				makeProp(`hot-d-${i}`, "t-hot", "dismissed", new Date(Date.UTC(2026, 5, 2, 0, i)).toISOString()),
			),
		];
		const prunedD = pruneProposals(caseD, new Set(["t-fallback", "t-hot"]));
		assert.equal(prunedD.length, MAX_CLOSED_PROPOSALS);
		assert.ok(
			prunedD.some((p) => p.id === "mar-created-fallback"),
			"pruneProposals must fall back to createdAt when updatedAt is corrupt",
		);
		assert.equal(prunedD.some((p) => p.id === "feb-applied"), false);
	});

	it("v4.10.4: learningPace strictly isolated to non-mock agent='teacher' across all scopes (0 leaks in practice/prober/Course Mock) + cold closing structural skeleton", async () => {
		const dir = makeTempDir();
		const h = createAgentHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const teacherInstr = h.instructions.find((i) => i.agents.length === 1 && i.agents[0] === "teacher")!;
			assert.ok(teacherInstr, "Teacher instructions must be registered");
			assert.match(teacherInstr.text, /bármilyen összefoglaló vagy terminológiai recap ELŐTT/i);
			assert.match(teacherInstr.text, /4[–-]5 pontos önálló szerkezeti vázlat \+ kulcsterminusok/i);

			const c = await h.call("save-course", {
				name: "Statisztikus fizika",
				color: "#2563eb",
				examDate: "2026-06-25",
				learningDepth: "core",
				learningPace: "sprint",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			const t = await h.call("save-topic", {
				courseId,
				title: "Boltzmann-eloszlás",
				status: "in_progress",
				confidence: 4,
				linkedSessionIds: ["chat-teach-sprint", "chat-prac-sprint", "chat-prober-sprint"],
				todayIso: "2026-06-01",
			});
			const topicId = t.state.topics[0]!.id;

			await h.call("link-course-mock-session", {
				chatId: "chat-mock-sprint",
				courseId,
				topicIds: [topicId],
				mode: "learner",
				questionCount: 5,
				mistakeWindow: "off",
			});

			const runGetContext = async (
				chatId: string,
				agent: "teacher" | "practice" | "prober",
				params: Record<string, unknown>,
			) => {
				const tools = h.toolFactories[0]!.create({ chatId, agent, sessionKindId: agent === "practice" ? "practice" : "teach" });
				const tool = tools.find((item) => item.name === "exam_planner_get_context")!;
				assert.ok(tool, `exam_planner_get_context missing for ${agent}`);
				const res = await tool.execute("tc-pace", params, new AbortController().signal);
				const text = (res.content[0] as { text: string }).text;
				return { text, json: JSON.parse(text) as Record<string, unknown> };
			};

			const assertNoLearningPaceAnywhere = (rawText: string, label: string) => {
				assert.equal(
					rawText.includes('"learningPace"'),
					false,
					`${label} must NEVER leak "learningPace" anywhere in payload`,
				);
			};

			const scopes: Array<{ name: string; params: Record<string, unknown> }> = [
				{ name: "linked", params: { scope: "linked" } },
				{ name: "today", params: { scope: "today" } },
				{ name: "overview", params: { scope: "overview" } },
				{ name: "course", params: { scope: "course", courseId } },
				{ name: "topic", params: { scope: "topic", topicId } },
			];

			// 1. Practice agent: 0 learningPace across ALL 5 scopes (kills M9)
			for (const s of scopes) {
				const { text, json } = await runGetContext("chat-prac-sprint", "practice", s.params);
				assertNoLearningPaceAnywhere(text, `practice:${s.name}`);
				if (s.name === "course") {
					assert.equal((json.course as Record<string, unknown>).learningDepth, "core");
				}
			}

			// 2. Prober agent: 0 learningPace across ALL 5 scopes
			for (const s of scopes) {
				const { text } = await runGetContext("chat-prober-sprint", "prober", s.params);
				assertNoLearningPaceAnywhere(text, `prober:${s.name}`);
			}

			// 3. Active Course Mock (both practice and unexpected teacher agent): 0 learningPace across ALL 5 scopes (kills M10)
			for (const agent of ["practice", "teacher"] as const) {
				for (const s of scopes) {
					const { text, json } = await runGetContext("chat-mock-sprint", agent, s.params);
					assertNoLearningPaceAnywhere(text, `mock(${agent}):${s.name}`);
					if (s.name === "linked") {
						assert.equal((json.course as Record<string, unknown>).learningDepth, "core");
					}
				}
			}

			// 4. Non-mock Teacher agent: learningPace === "sprint" IS preserved on linked, overview, course, topic
			const teachLinked = await runGetContext("chat-teach-sprint", "teacher", { scope: "linked" });
			assert.equal((teachLinked.json.linkedTopics as Array<Record<string, unknown>>)[0]!.learningPace, "sprint");
			assert.equal((teachLinked.json.coursesOverview as Array<Record<string, unknown>>)[0]!.learningPace, "sprint");

			const teachOverview = await runGetContext("chat-teach-sprint", "teacher", { scope: "overview" });
			assert.equal((teachOverview.json.courses as Array<Record<string, unknown>>)[0]!.learningPace, "sprint");

			const teachCourse = await runGetContext("chat-teach-sprint", "teacher", { scope: "course", courseId });
			assert.equal((teachCourse.json.course as Record<string, unknown>).learningPace, "sprint");
			assert.equal((teachCourse.json.topics as Array<Record<string, unknown>>)[0]!.learningPace, "sprint");

			const teachTopic = await runGetContext("chat-teach-sprint", "teacher", { scope: "topic", topicId });
			assert.equal((teachTopic.json.topics as Array<Record<string, unknown>>)[0]!.learningPace, "sprint");
		} finally {
			dispose();
		}
	});

	it("PR-C3 connect: removes obsolete <350 char/? closing workaround and prescribes plan_init node IDs matching core CLOSING_PLAN_NODE_RE / OPTIONAL_PLAN_NODE_RE", () => {
		// Exact anchored regexes from learnharness-main src/agent/teacher-agent.ts (PR-C3).
		const CLOSING_PLAN_NODE_RE =
			/^(?:closing|wrap[\s_-]?up|recap|summary|final[\s_-]?(?:review|recap|summary|synthesis)|closing[\s_-]?(?:review|recap|summary|synthesis|skeleton))$/i;
		const OPTIONAL_PLAN_NODE_RE =
			/^(?:optional|deferred|bonus)(?:\s*:|(?:[\s_-]+(?:deepening|extension|practice|review|recap|summary|reading|notes?))?$)|^stretch(?:\s*:|[\s_-]+(?:deepening|extension|practice|review|recap|summary|reading|notes?)$)|[-_](?:optional|deferred|bonus)$|(?:\((?:optional|deferred|bonus|stretch)\)|\[(?:optional|deferred|bonus|stretch)\])$/i;

		assert.doesNotMatch(EXAM_PLANNER_TEACHER_INSTRUCTIONS, /<\s*350\s*karakter/i);
		assert.doesNotMatch(EXAM_PLANNER_TEACHER_INSTRUCTIONS, /`\?`-re végződő|\?-re végződő/i);
		assert.match(EXAM_PLANNER_TEACHER_INSTRUCTIONS, /hideg záró-visszamondást/i);
		assert.match(EXAM_PLANNER_TEACHER_INSTRUCTIONS, /4[–-]5 pontos önálló szerkezeti vázlat \+ kulcsterminusok/i);

		const closingIdMatch = EXAM_PLANNER_TEACHER_INSTRUCTIONS.match(/closing recall\/recap node, use node ID `([^`]+)`/i);
		assert.ok(closingIdMatch, "Teacher instructions must prescribe closing node ID in rule 10");
		assert.equal(closingIdMatch[1], "closing-review");
		assert.equal(
			CLOSING_PLAN_NODE_RE.test(closingIdMatch[1]!),
			true,
			`Prescribed closing node ID "${closingIdMatch[1]}" must match core CLOSING_PLAN_NODE_RE`,
		);

		const optionalIdMatch = EXAM_PLANNER_TEACHER_INSTRUCTIONS.match(/optional deepening node, use node ID `([^`]+)`/i);
		assert.ok(optionalIdMatch, "Teacher instructions must prescribe optional deepening node ID in rule 10");
		assert.equal(optionalIdMatch[1], "deepening-optional");
		assert.equal(
			OPTIONAL_PLAN_NODE_RE.test(optionalIdMatch[1]!),
			true,
			`Prescribed optional node ID "${optionalIdMatch[1]}" must match core OPTIONAL_PLAN_NODE_RE`,
		);

		assert.doesNotMatch(EXAM_PLANNER_SHARED_INSTRUCTIONS, /closing-review|deepening-optional/i);
		assert.doesNotMatch(EXAM_PLANNER_PRACTICE_PROPOSAL_INSTRUCTIONS, /closing-review|deepening-optional/i);
	});
});
