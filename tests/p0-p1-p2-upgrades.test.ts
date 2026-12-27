import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
	PluginSettingsSchema,
	PluginToolRenderProps,
	PluginTools,
} from "learnharness-plugin-api";
import { simulateMultiExamRoadmap } from "../src/adaptive-roadmap.ts";
import { activate } from "../src/backend.ts";
import { BUNDLE_SCHEMA_VERSION, createZipBuffer } from "../src/bundle-io.ts";
import { ExamBundleService } from "../src/bundle-service.ts";
import { ExternalCardSyncReader } from "../src/card-load-sync.ts";
import { buildBaselineCourseMockMetadata } from "../src/course-mock-dialog.ts";
import { ExternalSyncReader } from "../src/external-sync.ts";
import {
	checkFlashcardsAvailable,
	commitFreezeCards,
	resetFlashcardsAvailabilityCache,
} from "../src/flashcards-bridge.ts";
import {
	collectOverBudgetNotes,
	formatLaunchNotes,
	formatTopicNotesWithDepthBudget,
} from "../src/planner.ts";
import {
	PRACTICE_DIGEST_CACHE_VERSION,
	aggregateDailyRatings,
	type PracticeProblemDigest,
} from "../src/practice-extractor.ts";
import { createEmptyQuestionBankState } from "../src/question-bank.ts";
import {
	launchColdCheckSession,
	type FetchResponseLike,
	type StorageLike,
} from "../src/session-launcher.ts";
import {
	TELEMETRY_CACHE_VERSION,
	aggregateDailyActiveMinutes,
	computeChatActiveTime,
} from "../src/session-telemetry.ts";
import { registerExamPlannerSettings } from "../src/settings.ts";
import {
	collectRelevantChatIds,
	resolveFreshAppliedProposalReason,
} from "../src/smart-practice.ts";
import { SourceStore } from "../src/source-store.ts";
import { createEmptyState } from "../src/store.ts";
import { renderTodayView } from "../src/today-view.ts";
import { registerExamPlannerToolRenderers } from "../src/tool-card.ts";
import {
	COLD_CHECK_UNIT_TEU,
	DEFAULT_DAILY_COLD_CHECK_CAP,
	DEFAULT_TARGET_RETENTION,
	EXAM_PLANNER_STATE_VERSION,
	LAUNCH_TOPIC_NOTES_BUDGET,
	type ApplyProgressProposalResult,
	type PlannerSnapshot,
	type TopicProgressProposal,
} from "../src/types.ts";
import { mountPlannerView } from "../src/view.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ep-p0p1p2-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	resetFlashcardsAvailabilityCache();
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

// ---------------------------------------------------------------------------
// Minimal real DOM harness for UI / tool-card / settings / view tests
// ---------------------------------------------------------------------------

class FakeNode {
	tagName: string;
	className = "";
	textContent = "";
	title = "";
	value = "";
	selected = false;
	checked = false;
	disabled = false;
	hidden = false;
	open = false;
	id = "";
	style: Record<string, string> = {};
	attrs = new Map<string, string>();
	children: FakeNode[] = [];
	parentNode: FakeNode | null = null;
	listeners = new Map<string, Array<(ev?: unknown) => void>>();

	constructor(tagName: string) {
		this.tagName = tagName.toLowerCase();
	}

	get classList() {
		return {
			add: (...cls: string[]) => {
				const set = new Set(this.className.split(/\s+/).filter(Boolean));
				for (const c of cls) set.add(c);
				this.className = [...set].join(" ");
			},
			remove: (...cls: string[]) => {
				const set = new Set(this.className.split(/\s+/).filter(Boolean));
				for (const c of cls) set.delete(c);
				this.className = [...set].join(" ");
			},
			toggle: (c: string, force?: boolean) => {
				const set = new Set(this.className.split(/\s+/).filter(Boolean));
				const next = force !== undefined ? force : !set.has(c);
				if (next) set.add(c);
				else set.delete(c);
				this.className = [...set].join(" ");
				return next;
			},
			contains: (c: string) => this.className.split(/\s+/).includes(c),
		};
	}

	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
		if (k === "id") this.id = v;
	}

	getAttribute(k: string): string | null {
		return this.attrs.get(k) ?? null;
	}

	removeAttribute(k: string): void {
		this.attrs.delete(k);
	}

	appendChild(child: FakeNode): FakeNode {
		child.parentNode = this;
		this.children.push(child);
		return child;
	}

	append(...nodes: Array<FakeNode | string>): void {
		for (const n of nodes) {
			if (typeof n === "string") {
				const span = new FakeNode("#text");
				span.textContent = n;
				this.appendChild(span);
			} else {
				this.appendChild(n);
			}
		}
	}

	replaceChildren(...nodes: Array<FakeNode | string>): void {
		this.children = [];
		this.append(...nodes);
	}

	addEventListener(type: string, fn: (ev?: unknown) => void, opts?: { signal?: AbortSignal }): void {
		if (opts?.signal?.aborted) return;
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
		opts?.signal?.addEventListener("abort", () => {
			const cur = this.listeners.get(type);
			if (!cur) return;
			const idx = cur.indexOf(fn);
			if (idx >= 0) cur.splice(idx, 1);
		});
	}

	removeEventListener(type: string, fn: (ev?: unknown) => void): void {
		const list = this.listeners.get(type);
		if (!list) return;
		const idx = list.indexOf(fn);
		if (idx >= 0) list.splice(idx, 1);
	}

	dispatchEvent(type: string, ev: unknown = {}): void {
		for (const fn of [...(this.listeners.get(type) ?? [])]) {
			fn(ev);
		}
	}

	click(): void {
		if (this.disabled) return;
		this.dispatchEvent("click", { stopPropagation: () => {} });
	}

	focus(): void {}

	contains(target: unknown): boolean {
		if (target === this) return true;
		return this.children.some((c) => c.contains(target));
	}

	querySelector<T = FakeNode>(selector: string): T | null {
		const attrMatch = /^\[([^=\]]+)="([^"]+)"\]$/.exec(selector);
		if (attrMatch) {
			return (this.findFirst((n) => n.getAttribute(attrMatch[1]!) === attrMatch[2]) as unknown as T) ?? null;
		}
		return null;
	}

	get fullText(): string {
		return [this.textContent, ...this.children.map((c) => c.fullText)].filter(Boolean).join(" ");
	}

	findAll(pred: (n: FakeNode) => boolean): FakeNode[] {
		const out: FakeNode[] = [];
		const walk = (n: FakeNode) => {
			if (pred(n)) out.push(n);
			for (const c of n.children) walk(c);
		};
		walk(this);
		return out;
	}

	findFirst(pred: (n: FakeNode) => boolean): FakeNode | null {
		return this.findAll(pred)[0] ?? null;
	}
}

async function withFakeDocument<T>(fn: () => T | Promise<T>): Promise<T> {
	const prevDoc = (globalThis as Record<string, unknown>).document;
	const prevInput = (globalThis as Record<string, unknown>).HTMLInputElement;
	const docListeners = new Map<string, Array<(ev: unknown) => void>>();
	(globalThis as Record<string, unknown>).HTMLInputElement = FakeNode;
	(globalThis as Record<string, unknown>).document = {
		createElement: (tag: string) => new FakeNode(tag),
		createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
		createTextNode: (text: string) => {
			const n = new FakeNode("#text");
			n.textContent = text;
			return n;
		},
		addEventListener: (type: string, cb: (ev: unknown) => void) => {
			const arr = docListeners.get(type) ?? [];
			arr.push(cb);
			docListeners.set(type, arr);
		},
		removeEventListener: () => {},
		body: new FakeNode("body"),
	};
	try {
		return await fn();
	} finally {
		(globalThis as Record<string, unknown>).document = prevDoc;
		(globalThis as Record<string, unknown>).HTMLInputElement = prevInput;
	}
}

function createMemoryStorage(): StorageLike {
	const map = new Map<string, string>();
	return {
		setItem: (k, v) => map.set(k, v),
		getItem: (k) => map.get(k) ?? null,
		removeItem: (k) => {
			map.delete(k);
		},
	};
}

// ---------------------------------------------------------------------------
// Real backend harness (activate + RPC + agent tools + sessions)
// ---------------------------------------------------------------------------

interface ExecutableTool {
	name: string;
	execute: (toolCallId: string, params: Record<string, unknown>) => Promise<unknown>;
}

function createFullBackendHarness(opts: {
	dataDirectory: string;
	learningDirectory?: string;
	sessions?: ChatListItem[];
	sessionRecords?: Record<string, ChatRecord>;
}) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const toolFactories: PluginTools[] = [];
	const ac = new AbortController();
	const sessionsList: ChatListItem[] = opts.sessions ? [...opts.sessions] : [];
	const sessionRecords: Record<string, ChatRecord> = opts.sessionRecords ? { ...opts.sessionRecords } : {};

	const manifest: PluginManifest = {
		id: "exam-planner",
		name: "Vizsgatervező",
		version: "4.11.0",
		apiVersion: 1,
		minAppVersion: "0.1.0",
	};

	const emptyGraph: GraphSnapshot = {
		nodes: [],
		propositions: [],
		edges: [],
	} as unknown as GraphSnapshot;

	const backendCtx: PluginBackendContext = {
		manifest,
		pluginDirectory: process.cwd(),
		dataDirectory: opts.dataDirectory,
		signal: ac.signal,
		handle: (op: string, handler: (input: unknown) => unknown | Promise<unknown>) => {
			handlers.set(op, handler);
			return () => {
				handlers.delete(op);
			};
		},
		registerInstructions: () => () => {},
		registerTools: (contrib: PluginTools) => {
			toolFactories.push(contrib);
			return () => {};
		},
		events: {
			on: () => () => {},
			emit: () => {},
		},
		learning: {
			directory: opts.learningDirectory ?? opts.dataDirectory,
			listSessions: () => [...sessionsList],
			getSession: (id: string) => sessionRecords[id] ?? null,
			graph: () => emptyGraph,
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
	} as unknown as PluginBackendContext;

	const dispose = activate(backendCtx);

	return {
		sessionsList,
		sessionRecords,
		call: async <T = unknown>(op: string, input?: unknown): Promise<T> => {
			const h = handlers.get(op);
			if (!h) throw new Error(`Missing operation: ${op}`);
			return (await h(input)) as T;
		},
		getTools: (agent: "teacher" | "practice" | "prober", chatId: string): ExecutableTool[] => {
			const out: ExecutableTool[] = [];
			for (const contrib of toolFactories) {
				const built = contrib.create({ chatId, agent, sessionKindId: agent === "practice" ? "practice" : "teach" });
				if (Array.isArray(built)) {
					for (const t of built) out.push(t as unknown as ExecutableTool);
				}
			}
			return out;
		},
		dispose: () => {
			ac.abort();
			if (typeof dispose === "function") dispose();
		},
	};
}

function makeEngagedTeachRecord(chatId: string, createdAt: string, updatedAt: string): ChatRecord {
	const t0 = Date.parse(createdAt);
	const t1 = Date.parse(updatedAt);
	const mid = Math.round((t0 + t1) / 2);
	return {
		id: chatId,
		title: `Teach ${chatId}`,
		kind: "teach",
		createdAt,
		updatedAt,
		messages: [
			{ id: `${chatId}-m1`, role: "user", content: "Kezdjük a tételt!", timestamp: t0 },
			{ id: `${chatId}-m2`, role: "assistant", content: "Rendben, nézzük az alapmechanizmust.", timestamp: t0 + 30_000 },
			{ id: `${chatId}-m3`, role: "user", content: "A szimmetrikus mátrix sajátértékei valósak, sajátvektorai ortogonálisak.", timestamp: mid },
			{ id: `${chatId}-m4`, role: "assistant", content: "Pontos! Innen folytatjuk a bizonyítással.", timestamp: t1 },
		],
	} as unknown as ChatRecord;
}

function makeContinuousTeachRecord(chatId: string, startIso: string, durationMinutes: number): ChatRecord {
	const t0 = Date.parse(startIso);
	const stepMs = 3 * 60_000;
	const count = Math.max(4, Math.floor(durationMinutes / 3) + 1);
	const messages: Array<{ id: string; role: string; content: string; timestamp: number }> = [];
	for (let i = 0; i < count; i += 1) {
		messages.push({
			id: `${chatId}-m${i + 1}`,
			role: i % 2 === 0 ? "user" : "assistant",
			content: i % 2 === 0 ? `Lépés ${i + 1}: levezetem a tétel következő részét.` : `Rendben, haladjunk tovább (${i + 1}).`,
			timestamp: t0 + i * stepMs,
		});
	}
	const updatedAt = new Date(t0 + (count - 1) * stepMs).toISOString();
	return {
		id: chatId,
		title: `Teach ${chatId}`,
		kind: "teach",
		createdAt: startIso,
		updatedAt,
		messages,
	} as unknown as ChatRecord;
}

async function waitForHydratedState(
	h: ReturnType<typeof createFullBackendHarness>,
	todayIso: string,
	maxAttempts = 40,
): Promise<PlannerSnapshot> {
	let snap = await h.call<PlannerSnapshot>("get-state", { todayIso });
	for (let i = 0; i < maxAttempts && snap.adaptiveRoadmap.hydratingTelemetry; i += 1) {
		await new Promise((r) => setTimeout(r, 15));
		snap = await h.call<PlannerSnapshot>("get-state", { todayIso });
	}
	return snap;
}

function makeCleanConcludePracticeRecord(chatId: string, startIso: string, endIso: string): ChatRecord {
	const t0 = Date.parse(startIso);
	const t1 = Date.parse(endIso);
	return {
		id: chatId,
		title: `Practice ${chatId}`,
		kind: "practice",
		createdAt: startIso,
		updatedAt: endIso,
		messages: [
			{ id: `${chatId}-u1`, role: "user", content: "Induljon a próba.", timestamp: t0 },
			{
				id: `${chatId}-a1`,
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: `tc-pose-${chatId}`,
						name: "pose_problem",
						arguments: { mode: "recall", prompt: "Magyarázd el a tételt!", targets: ["p-1"] },
					},
				],
				timestamp: t0 + 10_000,
			},
			{
				id: `${chatId}-tr1`,
				role: "toolResult",
				toolCallId: `tc-pose-${chatId}`,
				toolName: "pose_problem",
				content: [{ type: "text", text: "ok" }],
				timestamp: t0 + 11_000,
			},
			{ id: `${chatId}-u2`, role: "user", content: "Önálló pontos válasz minden lépéssel.", timestamp: t0 + 180_000 },
			{
				id: `${chatId}-a2`,
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: `tc-conclude-${chatId}`,
						name: "conclude",
						arguments: {
							outcome: "solved",
							verdict: "Hibátlan önálló felidézés.",
							proven: ["p-1"],
						},
					},
				],
				timestamp: t1,
			},
			{
				id: `${chatId}-tr2`,
				role: "toolResult",
				toolCallId: `tc-conclude-${chatId}`,
				toolName: "conclude",
				content: [{ type: "text", text: "ok" }],
				timestamp: t1 + 1_000,
			},
		],
	} as unknown as ChatRecord;
}

// ===========================================================================
// 1. P0 COLD CHECK SUITE
// ===========================================================================

describe("P0 Cold Check — Launch, Sprint Strip, Server Clamps, Routing, FSRS Cap & Telemetry", () => {
	it("launchColdCheckSession creates 1-topic practice chat, NEVER sends skipProbing, and strips Sprint from exam_planner_get_context", async () => {
		const dataDir = makeTempDir();
		const h = createFullBackendHarness({ dataDirectory: dataDir });
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Lineáris algebra",
				color: "#3b82f6",
				examDate: "2026-07-01",
				learningPace: "sprint",
				todayIso: "2026-06-10",
			});
			const courseId = cSnap.state.courses[0]!.id;
			const tSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Spektráltétel",
				status: "in_progress",
				confidence: 5,
				todayIso: "2026-06-10",
			});
			const topicId = tSnap.state.topics[0]!.id;

			const postedBodies: Array<Record<string, unknown>> = [];
			const opened: string[] = [];
			const storage = createMemoryStorage();

			const launched = await launchColdCheckSession(
				{
					call: (op, input) => h.call(op, input),
					openSession: (id) => opened.push(id),
					storage,
					todayIso: "2026-06-10",
					fetchFn: async (_url, init) => {
						const parsed = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
						postedBodies.push(parsed);
						return {
							ok: true,
							status: 200,
							json: async () => ({ id: "chat-cold-1", title: parsed.title }),
						} as FetchResponseLike;
					},
				},
				{ topicId },
			);

			assert.equal(launched.chatId, "chat-cold-1");
			assert.equal(launched.topicId, topicId);
			assert.deepEqual(opened, ["chat-cold-1"]);
			assert.equal(postedBodies.length, 1);
			assert.equal(postedBodies[0]!.kind, "practice", "Cold Check must use native practice chat");
			assert.equal("skipProbing" in postedBodies[0]!, false, "Cold Check must NEVER send skipProbing");

			const stateSnap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
			assert.ok(stateSnap.state.coldCheckSessions?.["chat-cold-1"], "link-cold-check-session persisted link");
			assert.equal(stateSnap.state.coldCheckSessions?.["chat-cold-1"]?.topicId, topicId);

			// exam_planner_get_context inside Cold Check chat strips learningPace ("sprint")
			const practiceTools = h.getTools("practice", "chat-cold-1");
			const getCtxTool = practiceTools.find((t) => t.name === "exam_planner_get_context");
			assert.ok(getCtxTool, "exam_planner_get_context tool must exist");
			const coldRes = (await getCtxTool.execute("tc-1", { scope: "linked" })) as {
				content: Array<{ text: string }>;
			};
			const coldText = coldRes.content.map((c) => c.text).join("\n");
			assert.ok(!/sprint/i.test(coldText), `Sprint pace must be stripped in Cold Check context: ${coldText}`);
			assert.ok(/coldCheckSession/i.test(coldText), "Cold Check metadata must be exposed in context");

			// Contrast: Teach chat DOES expose learningPace ("sprint")
			await h.call("link-topic-session", { topicId, chatId: "chat-teach-1", todayIso: "2026-06-10" });
			const teacherTools = h.getTools("teacher", "chat-teach-1");
			const teachCtxTool = teacherTools.find((t) => t.name === "exam_planner_get_context")!;
			const teachRes = (await teachCtxTool.execute("tc-2", { scope: "linked" })) as {
				content: Array<{ text: string }>;
			};
			const teachText = teachRes.content.map((c) => c.text).join("\n");
			assert.ok(/sprint/i.test(teachText), "Sprint pace must remain exposed in Teach context");
		} finally {
			h.dispose();
		}
	});

	it("server-side confidence clamps: Teach <=6, Cold Check <6h <=6, >=6h or 0 Teach allows 7-8 (cap 8), Yellow stays understood 6/10 in heroColdCheckRows, Red forces needs_review <=5", async () => {
		const dataDir = makeTempDir();
		const teachStart = "2026-06-10T08:00:00.000Z";
		const teachEnd = "2026-06-10T09:00:00.000Z";
		const soonStart = "2026-06-10T11:00:00.000Z"; // 2h after Teach (< 6h)
		const soonEnd = "2026-06-10T11:08:00.000Z";
		const lateStart = "2026-06-10T16:30:00.000Z"; // 7.5h after Teach (>= 6h)
		const lateEnd = "2026-06-10T16:38:00.000Z";
		const zeroTeachStart = "2026-06-10T10:00:00.000Z";
		const zeroTeachEnd = "2026-06-10T10:07:00.000Z";

		const h = createFullBackendHarness({
			dataDirectory: dataDir,
			sessions: [
				{ id: "chat-teach", title: "Teach", kind: "teach", createdAt: teachStart, updatedAt: teachEnd, messageCount: 4 } as ChatListItem,
				{ id: "chat-cold-soon", title: "Cold soon", kind: "practice", createdAt: soonStart, updatedAt: soonEnd, messageCount: 6 } as ChatListItem,
				{ id: "chat-cold-late", title: "Cold late", kind: "practice", createdAt: lateStart, updatedAt: lateEnd, messageCount: 6 } as ChatListItem,
				{ id: "chat-cold-zero", title: "Cold zero teach", kind: "practice", createdAt: zeroTeachStart, updatedAt: zeroTeachEnd, messageCount: 6 } as ChatListItem,
				{ id: "chat-cold-yellow", title: "Cold yellow", kind: "practice", createdAt: lateStart, updatedAt: lateEnd, messageCount: 6 } as ChatListItem,
				{ id: "chat-cold-red", title: "Cold red", kind: "practice", createdAt: lateStart, updatedAt: lateEnd, messageCount: 6 } as ChatListItem,
			],
			sessionRecords: {
				"chat-teach": makeEngagedTeachRecord("chat-teach", teachStart, teachEnd),
				"chat-cold-soon": makeCleanConcludePracticeRecord("chat-cold-soon", soonStart, soonEnd),
				"chat-cold-late": makeCleanConcludePracticeRecord("chat-cold-late", lateStart, lateEnd),
				"chat-cold-zero": makeCleanConcludePracticeRecord("chat-cold-zero", zeroTeachStart, zeroTeachEnd),
				"chat-cold-yellow": makeCleanConcludePracticeRecord("chat-cold-yellow", lateStart, lateEnd),
				"chat-cold-red": makeCleanConcludePracticeRecord("chat-cold-red", lateStart, lateEnd),
			},
		});

		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Algoritmuselmélet",
				color: "#22c55e",
				examDate: "2026-06-25",
				todayIso: "2026-06-10",
			});
			const courseId = cSnap.state.courses[0]!.id;

			const tASnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Dinamikus programozás",
				status: "in_progress",
				confidence: 4,
				linkedSessionIds: ["chat-teach"],
				todayIso: "2026-06-10",
			});
			const topicA = tASnap.state.topics[0]!.id;

			const tBSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Mohó algoritmusok",
				status: "in_progress",
				confidence: 5,
				todayIso: "2026-06-10",
			});
			const topicB = tBSnap.state.topics.find((t) => t.title === "Mohó algoritmusok")!.id;

			const tCSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Minimális feszítőfák",
				status: "in_progress",
				confidence: 5,
				linkedSessionIds: ["chat-teach"],
				todayIso: "2026-06-10",
			});
			const topicC = tCSnap.state.topics.find((t) => t.title === "Minimális feszítőfák")!.id;

			const tDSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Folyam-hálózatok",
				status: "in_progress",
				confidence: 5,
				linkedSessionIds: ["chat-teach"],
				todayIso: "2026-06-10",
			});
			const topicD = tDSnap.state.topics.find((t) => t.title === "Folyam-hálózatok")!.id;

			// 1. Teach-only proposal attempting 9 -> clamped to 6
			const teachPropose = h.getTools("teacher", "chat-teach").find((t) => t.name === "exam_planner_propose_progress")!;
			const rTeach = (await teachPropose.execute("tc-teach", {
				topicId: topicA,
				proposedStatus: "understood",
				proposedConfidence: 9,
				reason: "Minden elmagyarázva.",
			})) as { details: { proposedConfidence: number; clampedReason?: string } };
			assert.equal(rTeach.details.proposedConfidence, 6);
			assert.ok(rTeach.details.clampedReason, "Teach clamp must report clampedReason");

			// 2. Cold Check < 6h after Teach attempting 8 -> clamped to 6
			await h.call("link-cold-check-session", {
				chatId: "chat-cold-soon",
				topicId: topicA,
				courseId,
				startedAt: soonStart,
				todayIso: "2026-06-10",
			});
			const coldSoonTool = h.getTools("practice", "chat-cold-soon").find((t) => t.name === "exam_planner_propose_progress")!;
			const rSoon = (await coldSoonTool.execute("tc-soon", {
				topicId: topicA,
				proposedStatus: "understood",
				proposedConfidence: 8,
				coldCheckOutcome: "green",
				reason: "Gyors ismétlés.",
			})) as { details: { proposedConfidence: number; clampedReason?: string } };
			assert.equal(rSoon.details.proposedConfidence, 6);
			assert.match(rSoon.details.clampedReason ?? "", /6 órával|6 óra/i);

			// 3. Cold Check >= 6h after Teach + clean conclude: allows 7-8, caps 9 -> 8
			await h.call("link-cold-check-session", {
				chatId: "chat-cold-late",
				topicId: topicA,
				courseId,
				startedAt: lateStart,
				todayIso: "2026-06-10",
			});
			const coldLateTool = h.getTools("practice", "chat-cold-late").find((t) => t.name === "exam_planner_propose_progress")!;
			const rLate = (await coldLateTool.execute("tc-late", {
				topicId: topicA,
				proposedStatus: "understood",
				proposedConfidence: 9,
				coldCheckOutcome: "green",
				reason: "Késleltetett tiszta próba.",
			})) as { details: { proposedConfidence: number; clampedReason?: string } };
			assert.equal(rLate.details.proposedConfidence, 8);
			assert.match(rLate.details.clampedReason ?? "", /max 8\/10/i);

			// 3b. Anti-gaming edge cases:
			// (a) Cross-topic proposal inside Cold Check chat (chat-cold-late is bound to topicA, proposes 8 for topicB) -> clamped <= 6
			const rCrossTopic = (await coldLateTool.execute("tc-cross-topic", {
				topicId: topicB,
				proposedStatus: "understood",
				proposedConfidence: 8,
				coldCheckOutcome: "green",
				reason: "Másik tételre próbál 8-ast adni a Hideg Próba chatből.",
			})) as { details: { proposedConfidence: number; clampedReason?: string } };
			assert.equal(rCrossTopic.details.proposedConfidence, 6, "Cross-topic proposal inside Cold Check chat must be clamped <= 6");
			assert.match(rCrossTopic.details.clampedReason ?? "", /más tételre|aktuális Hideg Próba/i);

			// (b) Teach record present in getSession with omitted kind (absent from listSessions) -> STILL clamped <= 6
			h.sessionRecords["chat-teach-nokind"] = {
				id: "chat-teach-nokind",
				title: "Teach omitted kind",
				createdAt: teachStart,
				updatedAt: teachEnd,
				messages: (h.sessionRecords["chat-teach"] as unknown as { messages: unknown[] }).messages,
			} as unknown as ChatRecord;
			const noKindTool = h.getTools("teacher", "chat-teach-nokind").find((t) => t.name === "exam_planner_propose_progress")!;
			const rNoKind = (await noKindTool.execute("tc-nokind", {
				topicId: topicA,
				proposedStatus: "understood",
				proposedConfidence: 8,
				reason: "Kind nélküli Teach rekord teszt.",
			})) as { details: { proposedConfidence: number; clampedReason?: string } };
			assert.equal(rNoKind.details.proposedConfidence, 6, "Teach record with omitted kind must still be clamped <= 6");
			assert.match(rNoKind.details.clampedReason ?? "", /Teach-only/i);

			// 4. Cold Check with 0 Teach chats + clean conclude -> allows 7 without clamping
			await h.call("link-cold-check-session", {
				chatId: "chat-cold-zero",
				topicId: topicB,
				courseId,
				startedAt: zeroTeachStart,
				todayIso: "2026-06-10",
			});
			const coldZeroTool = h.getTools("practice", "chat-cold-zero").find((t) => t.name === "exam_planner_propose_progress")!;
			const rZero = (await coldZeroTool.execute("tc-zero", {
				topicId: topicB,
				proposedStatus: "understood",
				proposedConfidence: 7,
				coldCheckOutcome: "green",
				reason: "Előzetes tudásból tiszta zöld.",
			})) as { details: { proposedConfidence: number; clampedReason?: string } };
			assert.equal(rZero.details.proposedConfidence, 7);
			assert.equal(rZero.details.clampedReason, undefined);

			// 5. Yellow isolated_fact_gap: stays understood & 6/10, routes to heroColdCheckRows (NOT forced full Practice)
			await h.call("link-cold-check-session", {
				chatId: "chat-cold-yellow",
				topicId: topicC,
				courseId,
				startedAt: lateStart,
				todayIso: "2026-06-10",
			});
			const coldYellowTool = h.getTools("practice", "chat-cold-yellow").find((t) => t.name === "exam_planner_propose_progress")!;
			const rYellow = (await coldYellowTool.execute("tc-yellow", {
				topicId: topicC,
				proposedStatus: "needs_review",
				proposedConfidence: 8,
				coldCheckOutcome: "isolated_fact_gap",
				flashcardCandidates: [{ front: "Kruskal időkomplexitás?", back: "O(E log V)" }],
				reason: "Gerinc hibátlan, csak egy aszimptotikus korlát-név hiányzott.",
			})) as { details: { proposalId: string; proposedStatus: string; proposedConfidence: number } };
			assert.equal(rYellow.details.proposedStatus, "understood", "Yellow branch must stay understood");
			assert.equal(rYellow.details.proposedConfidence, 6, "Yellow branch capped at 6/10");
			await h.call<ApplyProgressProposalResult>("apply-progress-proposal", {
				proposalId: rYellow.details.proposalId,
				todayIso: "2026-06-10",
			});

			// 6. Red structural_error: forces needs_review & <= 5/10, routes to heroPracticeRows (NOT heroColdCheckRows)
			await h.call("link-cold-check-session", {
				chatId: "chat-cold-red",
				topicId: topicD,
				courseId,
				startedAt: lateStart,
				todayIso: "2026-06-10",
			});
			const coldRedTool = h.getTools("practice", "chat-cold-red").find((t) => t.name === "exam_planner_propose_progress")!;
			const rRed = (await coldRedTool.execute("tc-red", {
				topicId: topicD,
				proposedStatus: "understood",
				proposedConfidence: 8,
				coldCheckOutcome: "structural_error",
				practiceFocus: "Reziduális gráf és bővítő utak",
				reason: "Összekeverte a vágáskapacitást a maximális folyammal.",
			})) as { details: { proposalId: string; proposedStatus: string; proposedConfidence: number } };
			assert.equal(rRed.details.proposedStatus, "needs_review");
			assert.equal(rRed.details.proposedConfidence, 5);
			await h.call<ApplyProgressProposalResult>("apply-progress-proposal", {
				proposalId: rRed.details.proposalId,
				todayIso: "2026-06-10",
			});

			// Later day check (2026-06-15): Yellow -> eligible for Cold Check (NOT forced into full Practice); Red -> NOT eligible for Cold Check
			const snapLater = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-15" });
			const coldKeys = (snapLater.smartDashboard.heroColdCheckRows ?? []).map((r) => r.targetKey);
			const practiceKeys = snapLater.smartDashboard.heroPracticeRows.map((r) => r.targetKey);
			assert.equal(snapLater.smartDashboard.projectionsByKey[`topic:${topicC}`]?.isColdCheckEligible, true);
			assert.equal(snapLater.smartDashboard.projectionsByKey[`topic:${topicD}`]?.isColdCheckEligible, false);
			assert.ok(!practiceKeys.includes(`topic:${topicC}`), "Yellow isolated_fact_gap must NOT be forced into full Practice");
			if (snapLater.smartDashboard.projectionsByKey[`topic:${topicC}`]?.dueToday) {
				assert.ok(coldKeys.includes(`topic:${topicC}`), "Due yellow topic must route to heroColdCheckRows");
			}
			assert.ok(!coldKeys.includes(`topic:${topicD}`), "Structural error topic must NEVER route to heroColdCheckRows");
		} finally {
			h.dispose();
		}
	});

	it("green closes stale proposal.reason, FSRS caps cold-check-only days <=3, telemetry excludes Cold Check from minutesPerTEU while keeping dailyActiveMinutes, and cache versions match", async () => {
		assert.equal(PRACTICE_DIGEST_CACHE_VERSION, 4);
		assert.equal(TELEMETRY_CACHE_VERSION, 3);

		// Green-close rule suppresses stale Teach/miss proposal.reason
		const staleProposal: TopicProgressProposal = {
			id: "p-old",
			status: "applied",
			chatId: "chat-t1",
			toolCallId: "tc-1",
			topicId: "topic-1",
			courseId: "course-1",
			topicTitleSnapshot: "Tétel 1",
			courseNameSnapshot: "Tárgy",
			beforeStatus: "not_started",
			beforeConfidence: 1,
			proposedStatus: "in_progress",
			proposedConfidence: 5,
			appliedStatus: "in_progress",
			appliedConfidence: 5,
			noteAppend: "",
			reason: "Régi elakadás a képletben.",
			linkCurrentSession: true,
			createdAt: "2026-06-08T10:00:00.000Z",
			updatedAt: "2026-06-08T10:00:00.000Z",
		};
		assert.equal(
			resolveFreshAppliedProposalReason("topic-1", [staleProposal], []),
			"Régi elakadás a képletben.",
		);
		const greenProposal: TopicProgressProposal = {
			...staleProposal,
			id: "p-green",
			chatId: "chat-cold-g",
			coldCheckOutcome: "green",
			proposedStatus: "understood",
			proposedConfidence: 7,
			appliedStatus: "understood",
			appliedConfidence: 7,
			reason: "Tiszta zöld próba.",
			createdAt: "2026-06-10T10:00:00.000Z",
			updatedAt: "2026-06-10T10:00:00.000Z",
		};
		assert.equal(
			resolveFreshAppliedProposalReason("topic-1", [staleProposal, greenProposal], []),
			null,
			"Green Cold Check must close stale proposal.reason",
		);

		// FSRS daily rating capped <= 3 on cold-check-only days, vs 4 on full Practice
		const ts1 = Date.parse("2026-06-10T10:00:00.000Z");
		const ts2 = Date.parse("2026-06-10T10:04:00.000Z");
		const ts3 = Date.parse("2026-06-10T10:08:00.000Z");
		const digests: PracticeProblemDigest[] = [
			{
				concludeCallId: "cc-1",
				chatId: "chat-cold-only",
				timestamp: ts1,
				studyDay: "2026-06-10",
				outcome: "solved",
				rung: null,
				missClass: null,
				retest: false,
				mode: "recall",
				verdictSnippet: "ok",
			},
			{
				concludeCallId: "cc-2",
				chatId: "chat-cold-only",
				timestamp: ts2,
				studyDay: "2026-06-10",
				outcome: "solved",
				rung: null,
				missClass: null,
				retest: false,
				mode: "discrimination",
				verdictSnippet: "ok",
			},
			{
				concludeCallId: "cc-3",
				chatId: "chat-cold-only",
				timestamp: ts3,
				studyDay: "2026-06-10",
				outcome: "solved",
				rung: null,
				missClass: null,
				retest: false,
				mode: "composition",
				verdictSnippet: "ok",
			},
		];
		const coldRatings = aggregateDailyRatings(digests, false, {
			coldCheckChatIds: new Set(["chat-cold-only"]),
		});
		assert.equal(coldRatings.length, 1);
		assert.equal(coldRatings[0]!.rating, 3, "Cold-check-only day must be capped at rating <= 3");

		const fullRatings = aggregateDailyRatings(digests, false, { coldCheckChatIds: new Set() });
		assert.equal(fullRatings[0]!.rating, 4, "Full practice day with clean R0 solves reaches rating 4");

		// Telemetry: collectRelevantChatIds includes coldCheckSessions for dailyActiveMinutes,
		// while real backend roadmap calibration excludes Cold Check chats from minutesPerTEU!
		const state = createEmptyState();
		state.courses.push({
			id: "c1",
			name: "Adatszerkezetek",
			color: "#3b82f6",
			examDate: "2026-06-30",
			bufferDays: 3,
			dailyTarget: 0,
			createdAt: "2026-06-01T00:00:00.000Z",
			updatedAt: "2026-06-01T00:00:00.000Z",
		});
		state.topics.push({
			id: "t1",
			courseId: "c1",
			order: 1,
			title: "Kiegyensúlyozott fák",
			status: "understood",
			confidence: 8,
			notes: "",
			lastReviewedAt: "2026-06-10",
			linkedSessionIds: ["chat-teach-t1", "chat-cold-t1"],
			linkedNodeIds: [],
			createdAt: "2026-06-01T00:00:00.000Z",
			updatedAt: "2026-06-10T00:00:00.000Z",
		});
		state.coldCheckSessions = {
			"chat-cold-t1": {
				chatId: "chat-cold-t1",
				topicId: "t1",
				courseId: "c1",
				startedAt: "2026-06-10T15:00:00.000Z",
				maxItems: 3,
				targetMinutes: 8,
				createdAt: "2026-06-10T15:00:00.000Z",
			},
		};
		const emptyExt = new ExternalSyncReader(makeTempDir());
		const relevant = collectRelevantChatIds(state, emptyExt);
		assert.ok(relevant.has("chat-cold-t1"), "collectRelevantChatIds must include coldCheckSessions for dailyActiveMinutes");

		const teachRec1 = makeContinuousTeachRecord("chat-teach-t1", "2026-06-08T10:00:00.000Z", 66);
		const teachRec2 = makeContinuousTeachRecord("chat-teach-t2", "2026-06-09T10:00:00.000Z", 66);
		const coldRec1 = makeCleanConcludePracticeRecord("chat-cold-t1", "2026-06-10T15:00:00.000Z", "2026-06-10T15:08:00.000Z");
		const coldRecOnly = makeCleanConcludePracticeRecord("chat-cold-only", "2026-06-10T16:00:00.000Z", "2026-06-10T16:08:00.000Z");
		const teachEntry1 = computeChatActiveTime((teachRec1 as unknown as { messages: unknown[] }).messages, 4);
		const coldEntry1 = computeChatActiveTime((coldRec1 as unknown as { messages: unknown[] }).messages, 4);
		assert.ok(teachEntry1.activeMinutes >= 60, `Expected >=60m Teach span, got ${teachEntry1.activeMinutes}`);
		assert.ok(coldEntry1.activeMinutes >= 5, `Expected >=5m Cold Check span, got ${coldEntry1.activeMinutes}`);
		const dailyActive = aggregateDailyActiveMinutes([teachEntry1, coldEntry1]);
		assert.ok((dailyActive.get("2026-06-10") ?? 0) >= 5, "dailyActiveMinutes must include Cold Check active minutes");

		// Real backend E2E (fully hydrated, M3 mutation-killing):
		// 2 completed topics with 66m Teach each -> non-prior minutesPerTEU (> 45).
		// Adding linked Cold Check chats (8m on t1 + cold-check-only understood topic t3) must NOT alter minutesPerTEU,
		// while dailyActiveMinutes / activeDaysLast14 DOES include the Cold Check day (2026-06-10)!
		const dirWithCold = makeTempDir("ep-tel-with-");
		const dirNoCold = makeTempDir("ep-tel-no-");
		const hWith = createFullBackendHarness({
			dataDirectory: dirWithCold,
			sessions: [
				{ id: "chat-teach-t1", title: "Teach 1", kind: "teach", createdAt: teachRec1.createdAt, updatedAt: teachRec1.updatedAt, messageCount: 23 } as ChatListItem,
				{ id: "chat-teach-t2", title: "Teach 2", kind: "teach", createdAt: teachRec2.createdAt, updatedAt: teachRec2.updatedAt, messageCount: 23 } as ChatListItem,
				{ id: "chat-cold-t1", title: "Cold 1", kind: "practice", createdAt: coldRec1.createdAt, updatedAt: coldRec1.updatedAt, messageCount: 6 } as ChatListItem,
				{ id: "chat-cold-only", title: "Cold Only", kind: "practice", createdAt: coldRecOnly.createdAt, updatedAt: coldRecOnly.updatedAt, messageCount: 6 } as ChatListItem,
			],
			sessionRecords: {
				"chat-teach-t1": teachRec1,
				"chat-teach-t2": teachRec2,
				"chat-cold-t1": coldRec1,
				"chat-cold-only": coldRecOnly,
			},
		});
		const hNo = createFullBackendHarness({
			dataDirectory: dirNoCold,
			sessions: [
				{ id: "chat-teach-t1", title: "Teach 1", kind: "teach", createdAt: teachRec1.createdAt, updatedAt: teachRec1.updatedAt, messageCount: 23 } as ChatListItem,
				{ id: "chat-teach-t2", title: "Teach 2", kind: "teach", createdAt: teachRec2.createdAt, updatedAt: teachRec2.updatedAt, messageCount: 23 } as ChatListItem,
			],
			sessionRecords: { "chat-teach-t1": teachRec1, "chat-teach-t2": teachRec2 },
		});
		try {
			const c1 = await hWith.call<PlannerSnapshot>("save-course", { name: "Gráfelmélet", color: "#3b82f6", examDate: "2026-06-30", todayIso: "2026-06-10" });
			const cid1 = c1.state.courses[0]!.id;
			const t1 = await hWith.call<PlannerSnapshot>("save-topic", {
				courseId: cid1,
				title: "Euler-körök",
				status: "understood",
				confidence: 8,
				linkedSessionIds: ["chat-teach-t1", "chat-cold-t1"],
				todayIso: "2026-06-10",
			});
			await hWith.call<PlannerSnapshot>("save-topic", {
				courseId: cid1,
				title: "Hamilton-körök",
				status: "understood",
				confidence: 8,
				linkedSessionIds: ["chat-teach-t2"],
				todayIso: "2026-06-10",
			});
			const t3 = await hWith.call<PlannerSnapshot>("save-topic", {
				courseId: cid1,
				title: "Síkbarajzolható gráfok",
				status: "understood",
				confidence: 7,
				linkedSessionIds: ["chat-cold-only"],
				todayIso: "2026-06-10",
			});
			const t3Id = t3.state.topics.find((t) => t.title === "Síkbarajzolható gráfok")!.id;
			await hWith.call("link-cold-check-session", {
				chatId: "chat-cold-t1",
				topicId: t1.state.topics[0]!.id,
				courseId: cid1,
				startedAt: "2026-06-10T15:00:00.000Z",
				todayIso: "2026-06-10",
			});
			await hWith.call("link-cold-check-session", {
				chatId: "chat-cold-only",
				topicId: t3Id,
				courseId: cid1,
				startedAt: "2026-06-10T16:00:00.000Z",
				todayIso: "2026-06-10",
			});
			const snapWith = await waitForHydratedState(hWith, "2026-06-10");

			const c2 = await hNo.call<PlannerSnapshot>("save-course", { name: "Gráfelmélet", color: "#3b82f6", examDate: "2026-06-30", todayIso: "2026-06-10" });
			const cid2 = c2.state.courses[0]!.id;
			await hNo.call<PlannerSnapshot>("save-topic", {
				courseId: cid2,
				title: "Euler-körök",
				status: "understood",
				confidence: 8,
				linkedSessionIds: ["chat-teach-t1"],
				todayIso: "2026-06-10",
			});
			await hNo.call<PlannerSnapshot>("save-topic", {
				courseId: cid2,
				title: "Hamilton-körök",
				status: "understood",
				confidence: 8,
				linkedSessionIds: ["chat-teach-t2"],
				todayIso: "2026-06-10",
			});
			const snapNo = await waitForHydratedState(hNo, "2026-06-10");

			assert.equal(snapNo.adaptiveRoadmap.hydratingTelemetry, false, "snapNo telemetry must be fully hydrated");
			assert.equal(snapWith.adaptiveRoadmap.hydratingTelemetry, false, "snapWith telemetry must be fully hydrated");
			assert.ok(
				snapNo.adaptiveRoadmap.calibration.minutesPerTEU > 45,
				`Expected non-prior calibrated minutesPerTEU > 45, got ${snapNo.adaptiveRoadmap.calibration.minutesPerTEU}`,
			);
			assert.equal(
				snapWith.adaptiveRoadmap.calibration.minutesPerTEU,
				snapNo.adaptiveRoadmap.calibration.minutesPerTEU,
				"Cold Check chats (linked on Teach topic or cold-check-only topic) must NOT distort minutesPerTEU",
			);
			assert.equal(
				snapWith.adaptiveRoadmap.calibration.completedTopicsCount,
				snapNo.adaptiveRoadmap.calibration.completedTopicsCount,
				"Cold-check-only topic must NOT count toward minutesPerTEU completedTopicsCount",
			);
			assert.ok(
				snapWith.adaptiveRoadmap.calibration.activeDaysLast14 > snapNo.adaptiveRoadmap.calibration.activeDaysLast14,
				`dailyActiveMinutes must include Cold Check study day (2026-06-10): with=${snapWith.adaptiveRoadmap.calibration.activeDaysLast14} vs no=${snapNo.adaptiveRoadmap.calibration.activeDaysLast14}`,
			);
		} finally {
			hWith.dispose();
			hNo.dispose();
		}
	});
});

// ===========================================================================
// 2. P1 FEEDBACK LOOP & FLASHCARDS BRIDGE + TOOL-CARD 3-WAY ROUTING
// ===========================================================================

describe("P1 Feedback Loop, Tier 0 Card Binding, Flashcards Bridge & Tool-Card 3-Way Routing", () => {
	it("card-load-sync Tier 0 binding (freezeMeta.topicId, deck.meta.topicId, courseId, expired exclusion) and wobbling counters", () => {
		const lhRoot = makeTempDir("ep-p1-cards-");
		const fcDir = path.join(lhRoot, "core-plugin-data", "flashcards");
		fs.mkdirSync(fcDir, { recursive: true });
		const nowMs = Date.parse("2026-06-10T12:00:00.000Z");

		const fcData = {
			version: 1,
			settings: { dayStart: 4, retention: 0.87, learningSteps: [1, 10], relearningSteps: [10] },
			decks: [
				{
					id: "deck-meta-topic",
					name: "Unrelated Name",
					meta: { topicId: "topic-2", courseId: "course-active" },
					propositionIds: ["p-deck-meta", "p-freeze-override"],
				},
				{
					id: "deck-expired",
					name: "Expired Deck",
					meta: { courseId: "course-expired" },
					propositionIds: ["p-expired-only"],
				},
			],
			propositions: {
				"p-freeze-override": {
					id: "p-freeze-override",
					origin: "manual",
					freezeMeta: { topicId: "topic-1", courseId: "course-active" },
					cues: [{ id: "c1", question: "Q1", answer: "A1" }],
					schedule: { state: 2, stability: 4, difficulty: 5, reps: 3, lapses: 2, due: nowMs - 60_000, dueDay: "2026-06-09", last_review: nowMs - 86_400_000, elapsed_days: 1, scheduled_days: 1, learning_steps: 0 },
				},
				"p-deck-meta": {
					id: "p-deck-meta",
					origin: "manual",
					cues: [{ id: "c2", question: "Q2", answer: "A2" }],
					schedule: { state: 2, stability: 15, difficulty: 4, reps: 4, lapses: 0, due: nowMs + 86_400_000 * 10, dueDay: "2026-06-20", last_review: nowMs - 86_400_000, elapsed_days: 1, scheduled_days: 10, learning_steps: 0 },
				},
				"p-expired-only": {
					id: "p-expired-only",
					origin: "manual",
					freezeMeta: { courseId: "course-expired" },
					cues: [{ id: "c3", question: "Q3", answer: "A3" }],
					schedule: { state: 2, stability: 2, difficulty: 6, reps: 2, lapses: 1, due: nowMs - 60_000, dueDay: "2026-06-09", last_review: nowMs - 86_400_000, elapsed_days: 1, scheduled_days: 1, learning_steps: 0 },
				},
			},
			reviews: [
				{ id: "r1", propositionId: "p-freeze-override", rating: 1, introduced: false, at: nowMs - 2 * 86_400_000, deckIds: ["deck-meta-topic"] },
				{ id: "r2", propositionId: "p-freeze-override", rating: 2, introduced: false, at: nowMs - 1 * 86_400_000, deckIds: ["deck-meta-topic"] },
				{ id: "r3", propositionId: "p-deck-meta", rating: 2, introduced: false, at: nowMs - 1 * 86_400_000, deckIds: ["deck-meta-topic"] },
				{ id: "r4", propositionId: "p-deck-meta", rating: 2, introduced: false, at: nowMs - 2 * 86_400_000, deckIds: ["deck-meta-topic"] },
			],
		};
		fs.writeFileSync(path.join(fcDir, "flashcards.json"), JSON.stringify(fcData), "utf8");

		const sync = new ExternalCardSyncReader(lhRoot);
		const proj = sync.readSnapshotProjection({
			now: new Date(nowMs),
			courses: [
				{ id: "course-active", name: "Aktív tárgy", expired: false },
				{ id: "course-expired", name: "Lejárt tárgy", expired: true },
			],
			topics: [
				{ id: "topic-1", courseId: "course-active", linkedNodeIds: [], derivedNodeIds: [], linkedSessionIds: [] },
				{ id: "topic-2", courseId: "course-active", linkedNodeIds: [], derivedNodeIds: [], linkedSessionIds: [] },
			],
		});

		const h1 = proj.topicHealthByTopicId.get("topic-1")!;
		assert.ok(h1, "Tier 0 freezeMeta.topicId must bind p-freeze-override to topic-1");
		assert.equal(h1.totalCards, 1);
		assert.equal(h1.totalLapses, 2);
		assert.equal(h1.recentAgainCount, 1);
		assert.equal(h1.recentHardCount, 1);
		assert.equal(h1.isWobbling, true);

		const h2 = proj.topicHealthByTopicId.get("topic-2")!;
		assert.ok(h2, "Tier 0 deck.meta.topicId must bind p-deck-meta to topic-2");
		assert.equal(h2.totalCards, 1);
		assert.equal(h2.totalLapses, 0);
		assert.equal(h2.recentHardCount, 2);
		assert.equal(h2.isWobbling, true);

		assert.equal(proj.summary.flashcards.totalDueToday, 1, "Expired course due cards must be excluded from active daily total");
	});

	it("flashcards-bridge availability + commit-freeze payload & tool-card 3-way routing (disabled hides Freeze, active shows Freeze, structural_error shows Targeted Practice)", async () => {
		let availabilityCalls = 0;
		const okAvailable = await checkFlashcardsAvailable(undefined, {
			bypassCache: true,
			fetchFn: (async () => {
				availabilityCalls += 1;
				return new Response(JSON.stringify({ plugins: [{ id: "flashcards", enabled: true, status: "active" }] }), { status: 200 });
			}) as typeof fetch,
		});
		assert.equal(okAvailable, true);
		assert.equal(availabilityCalls, 1);

		const freezePayloads: unknown[] = [];
		const commitRes = await commitFreezeCards(
			{
				requestId: "ep-prop:p1",
				deckName: "Algoritmuselmélet",
				deckSpec: { name: "Algoritmuselmélet", sourceId: "chat-1", meta: { courseId: "c1", topicId: "t1" } },
				sourceKind: "cold_check",
				meta: { courseId: "c1", topicId: "t1", chatId: "chat-1", proposalId: "p1" },
				cards: [{ question: "Q", answer: "A", name: "Tétel 1" }],
			},
			undefined,
			{
				fetchFn: (async (_url, init) => {
					freezePayloads.push(JSON.parse(String(init?.body ?? "{}")));
					return new Response(JSON.stringify({ result: { ok: true, addedCount: 1, skippedDuplicateCount: 0, deckId: "d-1" } }), { status: 200 });
				}) as typeof fetch,
			},
		);
		assert.deepEqual(commitRes, { ok: true, addedCount: 1, skippedDuplicateCount: 0, deckId: "d-1" });
		assert.equal((freezePayloads[0] as { operation: string }).operation, "commit-freeze");
		assert.equal((freezePayloads[0] as { input: { requestId: string } }).input.requestId, "ep-prop:p1");

		await withFakeDocument(async () => {
			const prevFetch = globalThis.fetch;
			try {
				const registeredRenderers = new Map<string, (container: HTMLElement, tool: PluginToolRenderProps) => () => void>();
				const mockFrontendCtx = {
					registerToolRenderer: (spec: { toolName: string; mount: (container: HTMLElement, tool: PluginToolRenderProps) => () => void }) => {
						registeredRenderers.set(spec.toolName, spec.mount);
						return () => {};
					},
					call: async (op: string, input: unknown) => {
						if (op === "get-progress-proposal") {
							const pid = (input as { proposalId: string }).proposalId;
							return {
								topicExists: true,
								courseColor: "#3b82f6",
								currentTopic: { id: "t-1", notes: "" },
								proposal: {
									id: pid,
									status: "pending",
									chatId: "chat-cc",
									toolCallId: "tc-1",
									topicId: "t-1",
									courseId: "c-1",
									topicTitleSnapshot: "Dinamikus programozás",
									courseNameSnapshot: "Algoritmuselmélet",
									beforeStatus: "in_progress",
									beforeConfidence: 5,
									proposedStatus: pid === "p-struct" ? "needs_review" : "understood",
									proposedConfidence: pid === "p-struct" ? 5 : 6,
									noteAppend: "",
									reason: "Diagnózis",
									linkCurrentSession: true,
									coldCheckOutcome: pid === "p-struct" ? "structural_error" : "isolated_fact_gap",
									flashcardCandidates: [{ front: "Bellman-egyenlet lényege?", back: "Optimális részstruktúra" }],
									practiceFocus: pid === "p-struct" ? "Állapottér-definíció" : undefined,
									clampedReason: "Hideg próba: max 6/10",
									createdAt: "2026-06-10T10:00:00.000Z",
									updatedAt: "2026-06-10T10:00:00.000Z",
								},
							};
						}
						return {};
					},
					onNotification: () => () => {},
					onResync: () => () => {},
					onAppEvent: () => () => {},
					app: { openView: () => {}, openSession: () => {} },
					ui: {
						mountBadge: (slot: FakeNode, opts: { text: string }) => {
							const b = new FakeNode("span");
							b.textContent = opts.text;
							slot.appendChild(b);
							return { update: () => {}, dispose: () => {} };
						},
						mountButton: (slot: FakeNode, opts: { label: string; disabled?: boolean; onClick?: () => void }) => {
							const btn = new FakeNode("button");
							btn.textContent = opts.label;
							btn.disabled = Boolean(opts.disabled);
							if (opts.onClick) btn.addEventListener("click", opts.onClick);
							slot.appendChild(btn);
							return { update: () => {}, dispose: () => {} };
						},
					},
				} as unknown as PluginFrontendContext;

				registerExamPlannerToolRenderers(mockFrontendCtx);
				const proposeRenderer = registeredRenderers.get("exam_planner_propose_progress");
				assert.ok(proposeRenderer, "propose_progress tool renderer must be registered");

				// Case A: Flashcards DISABLED -> Freeze button MUST be hidden
				resetFlashcardsAvailabilityCache();
				globalThis.fetch = (async () =>
					new Response(JSON.stringify({ plugins: [{ id: "flashcards", enabled: false, status: "disabled" }] }), {
						status: 200,
					})) as typeof fetch;

				const cDisabled = new FakeNode("div");
				const acA = new AbortController();
				const disposeA = proposeRenderer(cDisabled as unknown as HTMLElement, {
					state: "output-available",
					signal: acA.signal,
					result: {
						details: {
							proposalId: "p-yellow",
							topicId: "t-1",
							courseId: "c-1",
							coldCheckOutcome: "isolated_fact_gap",
							flashcardCandidates: [{ front: "Bellman-egyenlet lényege?", back: "Optimális részstruktúra" }],
							clampedReason: "Hideg próba: max 6/10",
						},
					},
				} as unknown as PluginToolRenderProps);
				await new Promise((r) => setTimeout(r, 25));
				assert.equal(
					cDisabled.findAll((n) => n.getAttribute("data-ep-freeze-section") === "true").length,
					0,
					"Freeze section MUST be hidden when Flashcards plugin is disabled",
				);
				assert.equal(
					cDisabled.findAll((n) => n.getAttribute("data-ep-targeted-practice-section") === "true").length,
					0,
					"Targeted Practice button must NOT render for isolated_fact_gap",
				);
				assert.ok(cDisabled.findFirst((n) => n.getAttribute("data-ep-clamped-reason") === "true"));
				disposeA();
				acA.abort();

				// Case B: Flashcards ENABLED + structural_error -> BOTH Freeze AND Targeted Practice render
				resetFlashcardsAvailabilityCache();
				const capturedPost: Array<{ url: string; body: unknown }> = [];
				globalThis.fetch = (async (url, init) => {
					const u = String(url);
					if (u === "/api/plugins") {
						return new Response(JSON.stringify({ plugins: [{ id: "flashcards", enabled: true, status: "active" }] }), { status: 200 });
					}
					capturedPost.push({ url: u, body: JSON.parse(String(init?.body ?? "{}")) });
					return new Response(JSON.stringify({ result: { ok: true, addedCount: 1, skippedDuplicateCount: 0, deckId: "d-ok" } }), { status: 200 });
				}) as typeof fetch;

				const cEnabled = new FakeNode("div");
				const acB = new AbortController();
				const disposeB = proposeRenderer(cEnabled as unknown as HTMLElement, {
					state: "output-available",
					signal: acB.signal,
					result: {
						details: {
							proposalId: "p-struct",
							topicId: "t-1",
							courseId: "c-1",
							coldCheckOutcome: "structural_error",
							flashcardCandidates: [{ front: "Bellman-egyenlet lényege?", back: "Optimális részstruktúra" }],
							practiceFocus: "Állapottér-definíció",
						},
					},
				} as unknown as PluginToolRenderProps);
				await new Promise((r) => setTimeout(r, 30));

				const freezeWrap = cEnabled.findFirst((n) => n.getAttribute("data-ep-freeze-btn") === "true");
				assert.ok(freezeWrap, "Freeze button must render when Flashcards plugin is active");
				const targetedWrap = cEnabled.findFirst((n) => n.getAttribute("data-ep-targeted-practice-btn") === "true");
				assert.ok(targetedWrap, "Targeted Practice button must render for structural_error");
				assert.ok(cEnabled.fullText.includes("Állapottér-definíció"), "practiceFocus must render");

				const freezeBtn = freezeWrap.findFirst((n) => n.tagName === "button")!;
				freezeBtn.click();
				await new Promise((r) => setTimeout(r, 30));
				assert.equal(capturedPost.length, 1);
				assert.equal(capturedPost[0]!.url, "/api/plugins/flashcards/call");
				const sent = capturedPost[0]!.body as {
					operation: string;
					input: {
						deckSpec: { name: string; sourceId?: string; meta?: { courseId?: string; topicId?: string } };
						meta: { topicId?: string; courseId?: string; chatId?: string; proposalId?: string };
					};
				};
				assert.equal(sent.operation, "commit-freeze");
				assert.deepEqual(
					sent.input.deckSpec,
					{ name: "Algoritmuselmélet", meta: { courseId: "c-1" } },
					"deckSpec must stay strictly course-scoped (no topicId, no sourceId) to prevent cross-topic deck contamination",
				);
				assert.equal("topicId" in (sent.input.deckSpec.meta ?? {}), false);
				assert.equal("sourceId" in sent.input.deckSpec, false);
				assert.deepEqual(sent.input.meta, {
					courseId: "c-1",
					topicId: "t-1",
					chatId: "chat-cc",
					proposalId: "p-struct",
				});
				disposeB();
				acB.abort();
			} finally {
				globalThis.fetch = prevFetch;
			}
		});
	});
});

// ===========================================================================
// 3. P2.2 RETENTION (0.87), dailyColdCheckCap & COLD_CHECK_UNIT_TEU
// ===========================================================================

describe("P2.2 Retention (0.87), Preserved Custom Retention, dailyColdCheckCap & COLD_CHECK_UNIT_TEU", () => {
	it("new state defaults to 0.87 & dailyColdCheckCap=4; saved 0.88 preserved across load, backup, settings UI; course-mock uses DEFAULT_TARGET_RETENTION", async () => {
		const dataDir = makeTempDir();
		const h = createFullBackendHarness({ dataDirectory: dataDir });
		try {
			const initial = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
			assert.equal(DEFAULT_TARGET_RETENTION, 0.87);
			assert.equal(DEFAULT_DAILY_COLD_CHECK_CAP, 4);
			assert.equal(initial.practiceSettings.targetRetention, 0.87);
			assert.equal(initial.practiceSettings.dailyColdCheckCap, 4);

			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Valószínűségszámítás",
				color: "#f59e0b",
				examDate: "2026-06-25",
				todayIso: "2026-06-10",
			});
			const cid = cSnap.state.courses[0]!.id;
			const tSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId: cid,
				title: "Centrális határeloszlás-tétel",
				status: "understood",
				confidence: 7,
				todayIso: "2026-06-10",
			});
			const tid = tSnap.state.topics[0]!.id;
			const snapNoSettings: PlannerSnapshot = {
				...tSnap,
				practiceSettings: undefined as unknown as PlannerSnapshot["practiceSettings"],
				smartDashboard: {
					...tSnap.smartDashboard,
					projectionsByKey: {
						...tSnap.smartDashboard.projectionsByKey,
						[`topic:${tid}`]: {
							...tSnap.smartDashboard.projectionsByKey[`topic:${tid}`]!,
							rExamSkip: 0.88,
						},
					},
				},
			};
			const mockMeta = buildBaselineCourseMockMetadata(snapNoSettings, cid);
			assert.equal(mockMeta.topics[0]!.isWeak, false, "rExamSkip 0.88 must NOT be weak under DEFAULT_TARGET_RETENTION 0.87");

			await h.call("save-practice-settings", {
				dailyPracticeCap: 2,
				dailyColdCheckCap: 6,
				targetRetention: 0.88,
				todayIso: "2026-06-10",
			});
			const exported = await h.call<{ json: string }>("export-backup", {});
			const reimported = await h.call<PlannerSnapshot>("import-backup", {
				mode: "replace",
				rawJson: exported.json,
				todayIso: "2026-06-10",
			});
			assert.equal(reimported.practiceSettings.targetRetention, 0.88);
			assert.equal(reimported.practiceSettings.dailyColdCheckCap, 6);
			assert.equal(reimported.practiceSettings.dailyPracticeCap, 2);

			await withFakeDocument(async () => {
				const capturedSchemas: PluginSettingsSchema[] = [];
				const settingsMounts: Array<(container: HTMLElement, signal: AbortSignal) => () => void> = [];
				const mockUiCtx = {
					registerSettings: (fn: (container: HTMLElement, signal: AbortSignal) => () => void) => {
						settingsMounts.push(fn);
						return () => {};
					},
					call: async (op: string, input: unknown) => {
						if (op === "list-ai-models") {
							return { aiSettings: reimported.aiSettings, models: [], effectiveDefault: null };
						}
						return h.call(op, input);
					},
					onNotification: () => () => {},
					onResync: () => () => {},
					ui: {
						mountSettingsRows: (_host: HTMLElement, schema: PluginSettingsSchema) => {
							capturedSchemas.push(schema);
							return { dispose: () => {} };
						},
					},
				} as unknown as PluginFrontendContext;

				registerExamPlannerSettings(mockUiCtx);
				const host = new FakeNode("div");
				const ac = new AbortController();
				const unmount = settingsMounts[0]!(host as unknown as HTMLElement, ac.signal);
				await new Promise((r) => setTimeout(r, 25));

				const schema = capturedSchemas[capturedSchemas.length - 1]!;
				assert.ok(schema, "Settings schema must mount");
				const retentionRow = schema.rows.find((r) => r.key === "targetRetention") as unknown as {
					value: string;
					options: Array<{ value: string; label: string }>;
				};
				assert.equal(retentionRow.value, "0.88", "Saved custom 0.88 must stay selected");
				assert.ok(retentionRow.options.some((o) => o.value === "0.87"), "0.87 recommended option must exist");
				assert.ok(retentionRow.options.some((o) => o.value === "0.88"), "Preserved custom 0.88 option must be injected");

				const coldCapRow = schema.rows.find((r) => r.key === "dailyColdCheckCap") as unknown as {
					label: string;
					value: number;
					min: number;
					max: number;
					onChange: (v: number) => Promise<void>;
				};
				assert.equal(coldCapRow.label, "Napi Hideg Próba keret");
				assert.equal(coldCapRow.value, 6);
				assert.equal(coldCapRow.min, 1);
				assert.equal(coldCapRow.max, 8);
				await coldCapRow.onChange(5);
				const afterSave = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
				assert.equal(afterSave.practiceSettings.dailyColdCheckCap, 5);
				assert.equal(afterSave.practiceSettings.targetRetention, 0.88, "Saving dailyColdCheckCap must NOT overwrite custom 0.88 retention");

				unmount();
				ac.abort();
			});
		} finally {
			h.dispose();
		}
	});

	it("dailyColdCheckCap is separate from dailyPracticeCap and COLD_CHECK_UNIT_TEU = 0.15 vs 0.30 in roadmap review overhead", () => {
		assert.equal(COLD_CHECK_UNIT_TEU, 0.15);

		const baseCalibration = {
			activeDaysLast14: 10,
			completedTopicsCount: 5,
			ewmaActiveDayMinutes: 90,
			effectiveActiveDayMinutes: 90,
			effectiveStudyFreq: 1.0,
			minutesPerTEU: 45,
			effectiveDailyCapacityTEU: 2.0,
			calibrationLevel: "calibrated" as const,
			calibrationLabel: "Kalibrált",
		};

		const simFullOnly = simulateMultiExamRoadmap({
			todayIso: "2026-06-10",
			exams: [],
			calibration: baseCalibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 2,
			dailyColdCheckCap: 4,
			totalColdCheckDueTodayCount: 0,
		});
		const simColdOnly = simulateMultiExamRoadmap({
			todayIso: "2026-06-10",
			exams: [],
			calibration: baseCalibration,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
			dailyColdCheckCap: 4,
			totalColdCheckDueTodayCount: 2,
		});
		assert.equal(simFullOnly.reviewOverheadTodayTEU, 0.6);
		assert.equal(simColdOnly.reviewOverheadTodayTEU, 0.3);
	});
});

// ===========================================================================
// 4. P2.3 MINIMUM VS DEEPENING + BUNDLE & BACKUP COMPATIBILITY + UI
// ===========================================================================

describe("P2.3 Minimum vs Deepening — Depth Budget, Server Guard, Lifecycle, Bundle/Backup & UI", () => {
	it("formatTopicNotesWithDepthBudget preserves bit-for-bit identity when absent, prioritizes minimum->notes->extras within 8000, defers extras in core+teach, and collectOverBudgetNotes accounts for it", () => {
		const plainNotes = "Alapjegyzet a Fourier-transzformációról.\nMásodik sor.";
		const plainDepth = formatTopicNotesWithDepthBudget({ notes: plainNotes }, "core", "teach");
		assert.equal(plainDepth.text, formatLaunchNotes(plainNotes));

		const coreTeach = formatTopicNotesWithDepthBudget(
			{
				notes: "Rövid jegyzet.",
				mandatoryMinimum: "BEUGRÓ: Parseval-egyenlőség és linearitás.",
				deepeningExtras: "EXTRA_ONLY_RARE_DETAIL_XYZ",
			},
			"core",
			"teach",
		);
		assert.ok(coreTeach.text.includes("BEUGRÓ: Parseval-egyenlőség és linearitás."));
		assert.ok(!coreTeach.text.includes("EXTRA_ONLY_RARE_DETAIL_XYZ"), "core + teach must defer deepeningExtras");

		const minBlock = `CRITICAL_MIN_${"M".repeat(900)}`;
		const bigNotes = "N".repeat(7_500);
		const extraBlock = "EXTRA_DETAIL_" + "E".repeat(900);
		const budgeted = formatTopicNotesWithDepthBudget(
			{
				notes: bigNotes,
				mandatoryMinimum: minBlock,
				deepeningExtras: extraBlock,
			},
			"deep",
			"teach",
		);
		assert.ok(budgeted.text.length <= LAUNCH_TOPIC_NOTES_BUDGET + 160, "Formatted output respects ~8000 char budget");
		assert.ok(budgeted.text.includes(minBlock), "mandatoryMinimum must never be sacrificed before notes/extras");
		assert.equal(budgeted.overBudget, true);

		const report = collectOverBudgetNotes(
			[{ id: "c1", name: "Analízis", learningDepth: "deep" }],
			[
				{
					id: "t1",
					courseId: "c1",
					title: "Túl nagy tétel",
					notes: bigNotes,
					mandatoryMinimum: minBlock,
					deepeningExtras: extraBlock,
				},
			],
		);
		assert.equal(report.overBudgetTopics.length, 1);
		assert.equal(report.overBudgetTopics[0]!.id, "t1");
	});

	it("server clamps mandatoryMinimumVerified=false <=5, deepeningDeferred lifecycle sets & clears at >=8, and JSON v2 backup + ZIP v1 bundle preserve fields", async () => {
		const dataDir = makeTempDir();
		const h = createFullBackendHarness({ dataDirectory: dataDir });
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Operációs rendszerek",
				color: "#a855f7",
				examDate: "2026-07-05",
				todayIso: "2026-06-10",
			});
			const courseId = cSnap.state.courses[0]!.id;
			const tSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Holtpontok kezelése",
				status: "in_progress",
				confidence: 5,
				mandatoryMinimum: "Coffman-féle 4 szükséges feltétel pontos felsorolása.",
				deepeningExtras: "Bankár-algoritmus többerőforrásos kiterjesztése.",
				todayIso: "2026-06-10",
			});
			const topicId = tSnap.state.topics[0]!.id;

			// 1. Server clamp when mandatoryMinimumVerified === false
			const pracTool = h.getTools("practice", "chat-p1").find((t) => t.name === "exam_planner_propose_progress")!;
			const clamped = (await pracTool.execute("tc-min-fail", {
				topicId,
				proposedStatus: "understood",
				proposedConfidence: 8,
				mandatoryMinimumVerified: false,
				reason: "Körkörös várakozás feltétel kimaradt.",
			})) as { details: { proposedStatus: string; proposedConfidence: number; clampedReason?: string } };
			assert.equal(clamped.details.proposedStatus, "needs_review");
			assert.equal(clamped.details.proposedConfidence, 5);
			assert.match(clamped.details.clampedReason ?? "", /alapminimum/i);

			// 2. deepeningDeferred lifecycle: set true when confidence 7, cleared when confidence >= 8
			const pDefer = (await pracTool.execute("tc-defer", {
				topicId,
				proposedStatus: "understood",
				proposedConfidence: 7,
				mandatoryMinimumVerified: true,
				deepeningDeferred: true,
				reason: "Alapminimum biztos, extra későbbre.",
			})) as { details: { proposalId: string } };
			const afterDefer = await h.call<ApplyProgressProposalResult>("apply-progress-proposal", {
				proposalId: pDefer.details.proposalId,
				todayIso: "2026-06-10",
			});
			const topicAfterDefer = afterDefer.snapshot.state.topics.find((t) => t.id === topicId)!;
			assert.equal(topicAfterDefer.deepeningDeferred, true);

			// 3. JSON v2 backup round-trip preserves mandatoryMinimum, deepeningExtras, deepeningDeferred
			const exported = await h.call<{ backup: { version: number }; json: string }>("export-backup", {});
			assert.equal(exported.backup.version, EXAM_PLANNER_STATE_VERSION);
			const reimported = await h.call<PlannerSnapshot>("import-backup", {
				mode: "replace",
				rawJson: exported.json,
				todayIso: "2026-06-10",
			});
			const restored = reimported.state.topics.find((t) => t.id === topicId)!;
			assert.equal(restored.mandatoryMinimum, "Coffman-féle 4 szükséges feltétel pontos felsorolása.");
			assert.equal(restored.deepeningExtras, "Bankár-algoritmus többerőforrásos kiterjesztése.");
			assert.equal(restored.deepeningDeferred, true);

			// 4. BUNDLE_SCHEMA_VERSION = 1 ZIP export omits deepeningDeferred, legacy ZIP merge preserves local fields & deepeningDeferred
			assert.equal(BUNDLE_SCHEMA_VERSION, 1);
			const bundleDir = makeTempDir("ep-bundle-");
			const sourceStore = new SourceStore(bundleDir);
			const bundleSvc = new ExamBundleService(bundleDir, sourceStore);
			try {
				const beginExp = bundleSvc.beginExport({
					course: reimported.state.courses[0]!,
					topics: reimported.state.topics,
					questions: [],
					includeSources: false,
					includeAssets: false,
				});
				const expChunks: Buffer[] = [];
				for (let seq = 0; seq < beginExp.chunkCount; seq += 1) {
					const ch = bundleSvc.readExportChunk({ exportId: beginExp.exportId, seq });
					expChunks.push(Buffer.from(ch.base64, "base64"));
				}
				const exportedZip = Buffer.concat(expChunks);
				const exportedStr = exportedZip.toString("latin1");
				assert.ok(!exportedStr.includes("deepeningDeferred"), "Shareable ZIP bundle must NEVER export learner progress deepeningDeferred");

				// Legacy ZIP without mandatoryMinimum/deepeningExtras merged into existing course preserves local fields + deepeningDeferred
				const legacyManifest = {
					schemaVersion: BUNDLE_SCHEMA_VERSION,
					bundleId: "legacy-bundle-1",
					createdAt: "2026-06-10T00:00:00.000Z",
					course: { id: courseId, name: "Operációs rendszerek", color: "#a855f7", examDate: "2026-07-05", bufferDays: 3 },
				};
				const legacyTopics = [
					{ id: topicId, title: "Holtpontok kezelése", order: 1, notes: "Frissített közös jegyzet." },
				];
				const legacyZip = createZipBuffer([
					{ path: "manifest.json", data: Buffer.from(JSON.stringify(legacyManifest), "utf8") },
					{ path: "topics.json", data: Buffer.from(JSON.stringify(legacyTopics), "utf8") },
				]);
				const upBegin = bundleSvc.beginImport({
					mode: "merge",
					totalBytes: legacyZip.length,
					sha256: createHash("sha256").update(legacyZip).digest("hex"),
				});
				bundleSvc.appendImportChunk({
					uploadId: upBegin.uploadId,
					seq: 0,
					base64: legacyZip.toString("base64"),
				});
				const commitResult = bundleSvc.commitUpload(upBegin.uploadId);
				const applied = bundleSvc.applyImportedBundle({
					commitResult,
					state: reimported.state,
					qBankState: createEmptyQuestionBankState(),
					todayIso: "2026-06-10",
					collectValidTargetKeys: (st) => new Set(st.topics.map((t) => `topic:${t.id}`)),
				});
				const mergedTopic = applied.nextState.topics.find((t) => t.id === topicId)!;
				assert.equal(mergedTopic.deepeningDeferred, true, "Legacy ZIP merge must preserve local deepeningDeferred");
				assert.equal(mergedTopic.mandatoryMinimum, "Coffman-féle 4 szükséges feltétel pontos felsorolása.");
				assert.equal(mergedTopic.deepeningExtras, "Bankár-algoritmus többerőforrásos kiterjesztése.");
			} finally {
				bundleSvc.dispose();
			}

			// 5. Applying confidence >= 8 clears deepeningDeferred
			const pMastered = (await pracTool.execute("tc-mastered", {
				topicId,
				proposedStatus: "understood",
				proposedConfidence: 8,
				mandatoryMinimumVerified: true,
				reason: "Teljes mélyítéssel is biztos.",
			})) as { details: { proposalId: string } };
			const afterMastered = await h.call<ApplyProgressProposalResult>("apply-progress-proposal", {
				proposalId: pMastered.details.proposalId,
				todayIso: "2026-06-10",
			});
			const topicMastered = afterMastered.snapshot.state.topics.find((t) => t.id === topicId)!;
			assert.equal(topicMastered.deepeningDeferred, undefined, "Confidence >= 8 must clear deepeningDeferred");
		} finally {
			h.dispose();
		}
	});

	it("UI integration: Today Cold Check section + pills, Course view badges & Cold Check button, Topic modal collapsible depth <details>", async () => {
		const dataDir = makeTempDir();
		const teachAt = "2026-06-05T10:00:00.000Z";
		const h = createFullBackendHarness({
			dataDirectory: dataDir,
			sessions: [
				{ id: "s-t1", title: "Teach 1", kind: "teach", createdAt: teachAt, updatedAt: teachAt, messageCount: 4 } as ChatListItem,
			],
			sessionRecords: {
				"s-t1": makeEngagedTeachRecord("s-t1", teachAt, teachAt),
			},
		});
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Számítógép-hálózatok",
				color: "#06b6d4",
				examDate: "2026-06-25",
				todayIso: "2026-06-10",
			});
			const courseId = cSnap.state.courses[0]!.id;
			const tSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "TCP torlódásvezérlés",
				status: "in_progress",
				confidence: 5,
				linkedSessionIds: ["s-t1"],
				mandatoryMinimum: "Slow start, congestion avoidance, fast retransmit.",
				deepeningDeferred: true,
				todayIso: "2026-06-10",
			});
			const topicId = tSnap.state.topics[0]!.id;
			const snap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });

			const enrichedSnap: PlannerSnapshot = {
				...snap,
				enrichmentsByTopic: {
					...snap.enrichmentsByTopic,
					[topicId]: {
						...snap.enrichmentsByTopic[topicId]!,
						live: {
							...snap.enrichmentsByTopic[topicId]!.live,
							cardHealth: {
								totalCards: 4,
								dueCount: 2,
								strongCount: 1,
								relearningCount: 1,
								lapsedCount: 2,
								reviewedTodayCount: 1,
								totalLapses: 3,
								recentAgainCount: 2,
								recentHardCount: 1,
								isWobbling: true,
							},
						},
					},
				},
				smartDashboard: {
					...snap.smartDashboard,
					heroColdCheckRows: (snap.smartDashboard.heroColdCheckRows ?? []).map((r) => ({
						...r,
						projection: { ...r.projection, fullPracticeCount: 0, coldCheckCount: 1 },
					})),
				},
			};

			await withFakeDocument(async () => {
				// 1. Today View Cold Check section + pills + buttons
				const coldLaunched: string[] = [];
				const smartLaunched: string[] = [];
				const ac1 = new AbortController();
				const todayRoot = renderTodayView(
					{
						ui: {
							mountBadge: (slot: FakeNode, o: { text: string }) => {
								const s = new FakeNode("span");
								s.textContent = o.text;
								slot.appendChild(s);
								return { update: () => {}, dispose: () => {} };
							},
							mountButton: (slot: FakeNode, o: { label: string; onClick?: () => void }) => {
								const b = new FakeNode("button");
								b.textContent = o.label;
								if (o.onClick) b.addEventListener("click", o.onClick);
								slot.appendChild(b);
								return { update: () => {}, dispose: () => {} };
							},
						},
					} as unknown as PluginFrontendContext,
					enrichedSnap,
					ac1.signal,
					{
						launchingKeys: new Set(),
						onLaunchSmart: (_t, k, key) => smartLaunched.push(`${k}:${key}`),
						onLaunchColdCheck: (tid) => coldLaunched.push(tid),
						onOpenNewCourse: () => {},
						onOpenCoursesTab: () => {},
					},
				) as unknown as FakeNode;

				assert.ok(todayRoot.fullText.includes("Gyors Hideg Vizsgapróba (~8 perc)"));
				assert.ok(todayRoot.findFirst((n) => n.getAttribute("data-ep-cold-check-ok") === "true"), "Hideg próba OK pill must render");
				const wobblePill = todayRoot.findFirst((n) => n.getAttribute("data-ep-card-wobbling") === "true");
				assert.ok(wobblePill, "Kártyán billeg pill must render");
				assert.match(wobblePill.title, /3 elakadás.*utóbbi 14 nap: 2 Újra · 1 Nehéz/);

				const coldBtn = todayRoot.findFirst((n) => n.tagName === "button" && n.textContent === "Hideg próba")!;
				assert.ok(coldBtn);
				coldBtn.click();
				assert.deepEqual(coldLaunched, [topicId]);

				const pracBtn = todayRoot.findFirst((n) => n.tagName === "button" && n.textContent === "Gyakorlás")!;
				assert.ok(pracBtn);
				pracBtn.click();
				assert.deepEqual(smartLaunched, [`practice:topic:${topicId}`]);
				ac1.abort();

				// 2. Course view badges ("Mélyítés későbbre", "Kártyán billeg", "Hideg próba") + Topic dialog collapsible <details>
				const openedDialogs: FakeNode[] = [];
				const openedMenus: Array<{ items: Array<{ key: string; onSelect: () => void }> }> = [];
				const container = new FakeNode("div");
				const ac2 = new AbortController();
				const viewCtx = {
					call: async (op: string, input: unknown) => {
						if (op === "get-state") return enrichedSnap;
						return h.call(op, input);
					},
					onNotification: () => () => {},
					onResync: () => () => {},
					onAppEvent: () => () => {},
					app: { openView: () => {}, openSession: () => {} },
					ui: {
						mountBadge: (slot: FakeNode, o: { text: string }) => {
							const s = new FakeNode("span");
							s.textContent = o.text;
							slot.appendChild(s);
							return { update: () => {}, dispose: () => {} };
						},
						mountButton: (slot: FakeNode, o: { label: string; onClick?: () => void }) => {
							const b = new FakeNode("button");
							b.textContent = o.label;
							if (o.onClick) b.addEventListener("click", o.onClick);
							slot.appendChild(b);
							return { update: () => {}, dispose: () => {} };
						},
						openMenu: (_anchor: unknown, menu: { items: Array<{ key: string; onSelect: () => void }> }) => {
							openedMenus.push(menu);
						},
						openDialog: (opts: { content: (c: HTMLElement, s: AbortSignal) => void }) => {
							const dlg = new FakeNode("div");
							const dAc = new AbortController();
							opts.content(dlg as unknown as HTMLElement, dAc.signal);
							openedDialogs.push(dlg);
							return { dispose: () => dAc.abort() };
						},
						mountKnowledgePicker: () => ({ update: () => {}, dispose: () => {} }),
					},
				} as unknown as PluginFrontendContext;

				const unmountView = mountPlannerView(viewCtx, container as unknown as HTMLElement, ac2.signal);
				await new Promise((r) => setTimeout(r, 30));

				const coursesTabBtn = container.findFirst((n) => n.tagName === "button" && n.textContent.includes("Tantárgyak"))!;
				assert.ok(coursesTabBtn, "Tantárgyak tab button must exist");
				coursesTabBtn.click();
				await new Promise((r) => setTimeout(r, 15));

				assert.ok(
					container.findFirst((n) => n.getAttribute("data-ep-deepening-deferred") === "true"),
					"Mélyítés későbbre badge must render on course topic card",
				);
				assert.ok(
					container.findFirst((n) => n.getAttribute("data-ep-card-wobbling") === "true"),
					"Kártyán billeg badge must render on course topic card",
				);
				assert.ok(
					container.findFirst((n) => n.getAttribute("data-ep-topic-cold-check-btn") === "true"),
					"Hideg próba button must render on studied topic card",
				);

				// Open Topic Editor modal via menu -> collapsible <details> auto-opened when mandatoryMinimum populated
				const menuBtn = container.findFirst((n) => n.tagName === "button" && n.textContent === "Tétel műveletek")!;
				menuBtn.click();
				const menu = openedMenus[openedMenus.length - 1]!;
				assert.ok(menu, "Topic actions menu must open");
				menu.items.find((i) => i.key === "edit")!.onSelect();
				const editDlg = openedDialogs[openedDialogs.length - 1]!;
				assert.ok(editDlg, "Topic editor modal must open");
				const depthDetails = editDlg.findFirst((n) => n.getAttribute("data-ep-topic-depth-details") === "true")!;
				assert.ok(depthDetails, "Depth <details> must exist in topic editor");
				assert.equal(depthDetails.open, true, "Depth <details> must auto-open when mandatoryMinimum is non-empty");
				const minTextarea = editDlg.findFirst((n) => n.getAttribute("data-ep-mandatory-minimum") === "true")!;
				assert.equal(minTextarea.value, "Slow start, congestion avoidance, fast retransmit.");

				// Open "Új tétel" dialog -> depth <details> must be COLLAPSED by default when empty
				const newTopicBtn = container.findFirst((n) => n.tagName === "button" && n.textContent === "Új tétel")!;
				assert.ok(newTopicBtn);
				newTopicBtn.click();
				const newDlg = openedDialogs[openedDialogs.length - 1]!;
				assert.ok(newDlg && newDlg !== editDlg);
				const emptyDepthDetails = newDlg.findFirst((n) => n.getAttribute("data-ep-topic-depth-details") === "true")!;
				assert.equal(emptyDepthDetails.open, false, "Depth <details> must be collapsed by default when both fields are empty");

				unmountView();
				ac2.abort();
			});
		} finally {
			h.dispose();
		}
	});
});
