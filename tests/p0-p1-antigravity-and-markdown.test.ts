import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type {
	ModelCatalogResponse,
	PluginFrontendContext,
	PluginInference,
	PluginInferenceRequest,
	PluginToolRenderProps,
} from "learnharness-plugin-api";
import { simulateMultiExamRoadmap, type RoadmapExamInput } from "../src/adaptive-roadmap.ts";
import { registerCitationDecorator, type HostInlineDecorator } from "../src/citation-decorator.ts";
import { extractExamQuestions } from "../src/question-bank.ts";
import { createQuestionBankController } from "../src/question-bank-view.ts";
import { generateStrategyPlan } from "../src/roadmap-strategist.ts";
import { renderRoadmapView } from "../src/roadmap-view.ts";
import { computeUserPaceCalibration } from "../src/session-telemetry.ts";
import {
	completeWithManagedFallback,
	extractSyllabusTopics,
	type HostInferenceWithManaged,
} from "../src/syllabus-extractor.ts";
import { registerExamPlannerToolRenderers } from "../src/tool-card.ts";
import {
	DEFAULT_AI_SETTINGS,
	type PlannerSnapshot,
	type StrategyPlanPreview,
} from "../src/types.ts";
import {
	disposeWidgetHandles,
	hasRichTextSyntax,
	mountRichText,
	type DisposableWidgetHandle,
} from "../src/ui-helpers.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

function makeAntigravityCatalog(): ModelCatalogResponse {
	return {
		models: [
			{
				id: "gemini-2.5-pro",
				name: "Antigravity Gemini Pro",
				provider: "antigravity",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["low", "medium", "high"],
				cost: null,
				contextWindow: 1_000_000,
				maxTokens: 8192,
			},
			{
				id: "gpt-5.4",
				name: "GPT-5.4",
				provider: "openai",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["low", "medium", "high"],
				cost: null,
				contextWindow: 256_000,
				maxTokens: 16384,
			},
		],
		defaults: { model: { provider: "antigravity", id: "gemini-2.5-pro" }, thinkingLevel: "high" },
		rolePins: {} as ModelCatalogResponse["rolePins"],
		slots: {
			strong: { model: { provider: "antigravity", id: "gemini-2.5-pro" }, thinkingLevel: "high" },
			cheap: null,
			vision: null,
		} as unknown as ModelCatalogResponse["slots"],
		providers: [
			{ id: "antigravity", envVar: "", keyPresent: true },
			{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: true },
		],
	};
}

function makeAssistantResponse(text: string) {
	return {
		role: "assistant" as const,
		content: [{ type: "text" as const, text }],
		api: "antigravity",
		provider: "antigravity",
		model: "gemini-2.5-pro",
		usage: {
			input: 10,
			output: 20,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 30,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop" as const,
		timestamp: Date.now(),
	};
}

// ---------------------------------------------------------------------------
// Lightweight Fake DOM for UI surface markdown rendering & disposal tests
// ---------------------------------------------------------------------------

class MiniEl {
	tagName: string;
	className = "";
	textContent = "";
	title = "";
	value = "";
	checked = false;
	disabled = false;
	hidden = false;
	style: Record<string, string> = {};
	dataset: Record<string, string> = {};
	children: MiniEl[] = [];
	parentElement: MiniEl | null = null;
	attrs = new Map<string, string>();
	listeners = new Map<string, Array<(ev: unknown) => void>>();

	constructor(tag: string) {
		this.tagName = tag.toUpperCase();
	}
	get childElementCount(): number {
		return this.children.length;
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
				const on = force !== undefined ? force : !set.has(c);
				if (on) set.add(c);
				else set.delete(c);
				this.className = [...set].join(" ");
				return on;
			},
			contains: (c: string) => this.className.split(/\s+/).includes(c),
		};
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, String(v));
		if (k === "class") this.className = String(v);
		if (k.startsWith("data-")) {
			const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
			this.dataset[camel] = String(v);
		}
	}
	getAttribute(k: string): string | null {
		return this.attrs.get(k) ?? null;
	}
	removeAttribute(k: string): void {
		this.attrs.delete(k);
	}
	appendChild<T extends MiniEl>(child: T): T {
		child.parentElement = this;
		this.children.push(child);
		return child;
	}
	append(...nodes: Array<MiniEl | string>): void {
		for (const n of nodes) {
			if (typeof n === "string") {
				this.textContent += n;
			} else {
				this.appendChild(n);
			}
		}
	}
	replaceChildren(...nodes: Array<MiniEl | string>): void {
		for (const c of this.children) c.parentElement = null;
		this.children = [];
		this.textContent = "";
		this.append(...nodes);
	}
	remove(): void {
		if (!this.parentElement) return;
		const idx = this.parentElement.children.indexOf(this);
		if (idx >= 0) this.parentElement.children.splice(idx, 1);
		this.parentElement = null;
	}
	addEventListener(type: string, fn: (ev: unknown) => void, opts?: { signal?: AbortSignal }): void {
		if (opts?.signal?.aborted) return;
		const arr = this.listeners.get(type) ?? [];
		arr.push(fn);
		this.listeners.set(type, arr);
		opts?.signal?.addEventListener("abort", () => this.removeEventListener(type, fn), { once: true });
	}
	removeEventListener(type: string, fn: (ev: unknown) => void): void {
		const arr = this.listeners.get(type);
		if (!arr) return;
		const idx = arr.indexOf(fn);
		if (idx >= 0) arr.splice(idx, 1);
	}
	contains(node: MiniEl | null): boolean {
		let cur = node;
		while (cur) {
			if (cur === this) return true;
			cur = cur.parentElement;
		}
		return false;
	}
	allText(): string {
		return this.textContent + this.children.map((c) => c.allText()).join("");
	}
}

function installMiniDom(): () => void {
	const prevDoc = globalThis.document;
	const prevWin = globalThis.window;
	const doc = {
		createElement: (tag: string) => new MiniEl(tag),
		createElementNS: (_ns: string, tag: string) => new MiniEl(tag),
		createTextNode: (t: string) => {
			const el = new MiniEl("#text");
			el.textContent = t;
			return el;
		},
		addEventListener: () => {},
		removeEventListener: () => {},
		activeElement: null,
	};
	const win = {
		addEventListener: () => {},
		removeEventListener: () => {},
	};
	(globalThis as unknown as { document: unknown }).document = doc;
	(globalThis as unknown as { window: unknown }).window = win;
	return () => {
		(globalThis as unknown as { document: unknown }).document = prevDoc;
		(globalThis as unknown as { window: unknown }).window = prevWin;
	};
}

describe("P0: Antigravity inference routes through managedComplete across all 3 AI features", () => {
	it("completeWithManagedFallback routes antigravity to managedComplete({ timeoutMs }) and other providers to complete()", async () => {
		const managedCalls: PluginInferenceRequest[] = [];
		const completeCalls: PluginInferenceRequest[] = [];
		const inference: HostInferenceWithManaged = {
			catalog: async () => makeAntigravityCatalog(),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async (req) => {
				completeCalls.push(req);
				return makeAssistantResponse("ok");
			},
			managedComplete: async (req) => {
				managedCalls.push(req);
				return makeAssistantResponse("managed-ok");
			},
		};

		await completeWithManagedFallback(
			inference,
			{
				model: { provider: "antigravity", id: "gemini-2.5-pro", thinkingLevel: "high" },
				purpose: "user",
				context: { messages: [{ role: "user", content: "hi", timestamp: 1 }] },
			},
			{ timeoutMs: 42_000 },
		);
		assert.equal(managedCalls.length, 1);
		assert.equal(completeCalls.length, 0);
		assert.deepEqual(managedCalls[0]!.options, { timeoutMs: 42_000 });
		assert.equal("reasoning" in ((managedCalls[0]!.options as Record<string, unknown>) ?? {}), false);

		await completeWithManagedFallback(
			inference,
			{
				model: { provider: "openai", id: "gpt-5.4", thinkingLevel: "high" },
				purpose: "user",
				context: { messages: [{ role: "user", content: "hi", timestamp: 1 }] },
			},
			{ timeoutMs: 42_000 },
		);
		assert.equal(managedCalls.length, 1);
		assert.equal(completeCalls.length, 1);
		assert.equal(completeCalls[0]!.options, undefined);
	});

	it("extractSyllabusTopics routes both initial and retry Antigravity calls through managedComplete", async () => {
		const managedCalls: PluginInferenceRequest[] = [];
		let completeCalls = 0;
		const inference: HostInferenceWithManaged = {
			catalog: async () => makeAntigravityCatalog(),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () => {
				completeCalls += 1;
				throw new Error("Antigravity must NOT call inference.complete()");
			},
			managedComplete: async (req) => {
				managedCalls.push(req);
				if (managedCalls.length === 1) {
					return makeAssistantResponse("not valid json");
				}
				return makeAssistantResponse(
					JSON.stringify({
						topics: [{ title: "1. Fourier-transzformáció", notes: "$\\hat{f}(\\xi)$" }],
					}),
				);
			},
		};

		const res = await extractSyllabusTopics(
			{
				inference,
				aiSettings: DEFAULT_AI_SETTINGS,
				signal: new AbortController().signal,
				timeoutMs: 60_000,
			},
			{ courseId: "c1", courseName: "Analízis", rawText: "1. Fourier-transzformáció és alkalmazásai" },
		);
		assert.equal(completeCalls, 0);
		assert.equal(managedCalls.length, 2, "Initial + retry must both use managedComplete");
		for (const req of managedCalls) {
			assert.equal(req.model?.provider, "antigravity");
			assert.ok(typeof (req.options as { timeoutMs?: number })?.timeoutMs === "number");
			assert.equal("reasoning" in ((req.options as Record<string, unknown>) ?? {}), false);
		}
		assert.equal(res.topics.length, 1);
		assert.equal(res.topics[0]!.title, "1. Fourier-transzformáció");
	});

	it("generateStrategyPlan routes Antigravity calls through managedComplete", async () => {
		const managedCalls: PluginInferenceRequest[] = [];
		let completeCalls = 0;
		const inference: HostInferenceWithManaged = {
			catalog: async () => makeAntigravityCatalog(),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () => {
				completeCalls += 1;
				throw new Error("Antigravity must NOT call inference.complete()");
			},
			managedComplete: async (req) => {
				managedCalls.push(req);
				return makeAssistantResponse(
					JSON.stringify({
						summaryHu: "A $L^2$ tétel nehezebb.",
						triageAdvice: "Kezdj a **bizonyítással**.",
						effortWeights: [{ targetKey: "topic:t1", weight: 2.0, reason: "Hosszú" }],
					}),
				);
			},
		};

		const calibration = computeUserPaceCalibration({
			dailyActiveMinutes: new Map(),
			completedTopicMinutes: [],
			todayIso: "2026-06-01",
		});
		const buildExams = (weights: Record<string, number>): RoadmapExamInput[] => [
			{
				containerId: "c1",
				containerName: "Analízis",
				containerColor: "#3b82f6",
				sourceKind: "manual",
				examDate: "2026-06-10",
				bufferDays: 1,
				dailyTarget: 0,
				items: [
					{
						targetKey: "topic:t1",
						target: { kind: "topic", topicId: "t1" },
						title: "Lebesgue-integrál",
						containerId: "c1",
						lifecycle: "unstarted",
						isSecure: false,
						effortWeight: weights["topic:t1"] ?? 1,
						remainingWorkTEU: weights["topic:t1"] ?? 1,
						activeMinutes: 0,
						stuckness: 0,
						isBottleneck: false,
						dueDay: null,
						dueToday: false,
						openRetestCount: 0,
						activeMistakeCount: 0,
						examYieldBoost: 1,
						lastTeachDay: null,
					},
				],
			},
		];
		const baseRoadmap = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams: buildExams({}),
			calibration,
			dailyPracticeCap: 6,
			totalDueTodayCount: 0,
			appliedOverlay: null,
		});

		const preview = await generateStrategyPlan(
			{
				inference,
				aiSettings: DEFAULT_AI_SETTINGS,
				signal: new AbortController().signal,
			},
			{
				baseRevision: 1,
				roadmap: baseRoadmap,
				validTargetKeys: new Set(["topic:t1"]),
				topicMetaByKey: new Map([["topic:t1", { title: "Lebesgue-integrál", containerId: "c1", containerName: "Analízis" }]]),
				simulateWithWeights: (weights) =>
					simulateMultiExamRoadmap({
						todayIso: "2026-06-01",
						exams: buildExams(weights),
						calibration,
						dailyPracticeCap: 6,
						totalDueTodayCount: 0,
						appliedOverlay: null,
					}),
			},
		);
		assert.equal(completeCalls, 0);
		assert.equal(managedCalls.length, 1);
		assert.equal(managedCalls[0]!.model?.provider, "antigravity");
		assert.ok(typeof (managedCalls[0]!.options as { timeoutMs?: number })?.timeoutMs === "number");
		assert.equal(preview.summaryHu, "A $L^2$ tétel nehezebb.");
	});

	it("extractExamQuestions routes Antigravity calls through managedComplete", async () => {
		const managedCalls: PluginInferenceRequest[] = [];
		let completeCalls = 0;
		const inference: HostInferenceWithManaged = {
			catalog: async () => makeAntigravityCatalog(),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () => {
				completeCalls += 1;
				throw new Error("Antigravity must NOT call inference.complete()");
			},
			managedComplete: async (req) => {
				managedCalls.push(req);
				return makeAssistantResponse(
					JSON.stringify({
						styleProfile: "Bizonyítás + számítás",
						questions: [
							{
								text: "Számítsd ki $\\int_0^1 x^2\\,dx$ értékét!",
								targetKey: "topic:t1",
								questionType: "számítás",
								difficulty: "medium",
							},
						],
					}),
				);
			},
		};

		const result = await extractExamQuestions(
			{
				inference,
				aiSettings: DEFAULT_AI_SETTINGS,
				signal: new AbortController().signal,
			},
			{
				containerId: "c1",
				containerName: "Analízis",
				rawText: "1. feladat: Számítsd ki az integrált.",
				sourceName: "zh.pdf",
				targets: [{ targetKey: "topic:t1", title: "Integrálszámítás" }],
			},
		);
		assert.equal(completeCalls, 0);
		assert.equal(managedCalls.length, 1);
		assert.equal(managedCalls[0]!.model?.provider, "antigravity");
		assert.ok(typeof (managedCalls[0]!.options as { timeoutMs?: number })?.timeoutMs === "number");
		assert.equal(result.questions.length, 1);
		assert.ok(result.questions[0]!.text.includes("\\int_0^1"));
	});
});

describe("P1: mountRichText & markdown rendering/disposal across Exam Planner UI surfaces", () => {
	it("mountRichText uses mountMarkdown only when math/markdown syntax is present and disposes tracked handles", () => {
		const restore = installMiniDom();
		try {
			const mounted: string[] = [];
			let disposedCount = 0;
			const mountMarkdown = (host: HTMLElement, props: { text: string }) => {
				mounted.push(props.text);
				const w = new MiniEl("div");
				w.setAttribute("data-plugin-ui-widget", "markdown");
				w.textContent = `MD:${props.text}`;
				(host as unknown as MiniEl).appendChild(w);
				return {
					update() {},
					dispose() {
						disposedCount += 1;
					},
				};
			};

			assert.equal(hasRichTextSyntax("Egyszerű magyar szöveg 123."), false);
			assert.equal(hasRichTextSyntax("Képlet: $E = mc^2$"), true);
			assert.equal(hasRichTextSyntax("Kiemelt **szöveg**"), true);
			assert.equal(hasRichTextSyntax("Inline `code`"), true);
			assert.equal(hasRichTextSyntax("Math \\(a+b\\)"), true);
			assert.equal(hasRichTextSyntax("Display \\[x^2\\]"), true);

			const handles: DisposableWidgetHandle[] = [];
			const sig = new AbortController().signal;

			const plainHost = new MiniEl("div") as unknown as HTMLElement;
			mountRichText(plainHost, "Egyszerű mondat", mountMarkdown, handles, sig);
			assert.equal(mounted.length, 0);
			assert.equal(handles.length, 0);
			assert.equal(plainHost.textContent, "Egyszerű mondat");

			const mathHost = new MiniEl("div") as unknown as HTMLElement;
			mountRichText(mathHost, "Számítsd ki $\\nabla \\cdot E = \\rho / \\varepsilon_0$", mountMarkdown, handles, sig);
			assert.equal(mounted.length, 1);
			assert.equal(handles.length, 1);

			disposeWidgetHandles(handles);
			assert.equal(disposedCount, 1);
			assert.equal(handles.length, 0);
		} finally {
			restore();
		}
	});

	it("question-bank-view, tool-card, roadmap-view, and citation-decorator mount markdown and dispose handles on re-render/close", async () => {
		const restore = installMiniDom();
		try {
			const activeHandles = new Set<number>();
			let nextHandleId = 1;
			const mountedTexts: string[] = [];

			const mockMountMarkdown = (host: HTMLElement, props: { text: string }) => {
				const id = nextHandleId++;
				activeHandles.add(id);
				mountedTexts.push(props.text);
				const w = new MiniEl("div");
				w.setAttribute("data-plugin-ui-widget", "markdown");
				w.textContent = props.text;
				(host as unknown as MiniEl).appendChild(w);
				return {
					update() {},
					dispose() {
						activeHandles.delete(id);
					},
				};
			};

			// 1. Question Bank view: saved question with LaTeX -> mounted & disposed on dispose()
			const qbAbort = new AbortController();
			const qbCtx = {
				signal: qbAbort.signal,
				call: async (op: string) => {
					if (op === "get-question-bank") {
						return {
							containerId: "c1",
							styleProfile: "",
							questions: [
								{
									id: "q1",
									containerId: "c1",
									targetKey: "topic:t1",
									text: "Bizonyítsd be: $\\sum_{k=1}^n k = \\frac{n(n+1)}{2}$",
									questionType: "bizonyítás",
									difficulty: "hard",
									sourceName: null,
									createdAt: "2026-06-01T00:00:00.000Z",
								},
							],
						};
					}
					throw new Error(`unexpected ${op}`);
				},
				ui: {
					mountMarkdown: mockMountMarkdown,
					mountButton: () => ({ update() {}, dispose() {} }),
					openDialog: () => ({ update() {}, dispose() {} }),
				},
			} as unknown as PluginFrontendContext;

			const qbCtrl = createQuestionBankController(
				qbCtx,
				"c1",
				"Analízis",
				[{ targetKey: "topic:t1", title: "Sorozatok" }],
				qbAbort.signal,
				{ onSnapshotUpdated: () => {}, onError: () => {} },
			);
			await new Promise((r) => setTimeout(r, 10));
			assert.ok(mountedTexts.some((t) => t.includes("\\sum_{k=1}^n")));
			assert.equal(activeHandles.size, 1);
			qbCtrl.dispose();
			assert.equal(activeHandles.size, 0, "QuestionBankController.dispose() must dispose all markdown handles");

			// 2. Tool card: reason + flashcardCandidates + practiceFocus -> mounted & disposed on unmount
			mountedTexts.length = 0;
			let registeredMount: ((container: HTMLElement, tool: PluginToolRenderProps) => () => void) | undefined;
			const tcAbort = new AbortController();
			const tcCtx = {
				signal: tcAbort.signal,
				call: async () => ({
					proposal: null,
					topicExists: true,
					currentTopic: null,
					courseColor: "#3b82f6",
				}),
				onNotification: () => () => {},
				onResync: () => () => {},
				registerToolRenderer: (spec: { toolName: string; mount: (c: HTMLElement, t: PluginToolRenderProps) => () => void }) => {
					if (spec.toolName === "exam_planner_propose_progress") registeredMount = spec.mount;
					return () => {};
				},
				ui: {
					mountMarkdown: mockMountMarkdown,
					mountButton: () => ({ update() {}, dispose() {} }),
					mountBadge: () => ({ update() {}, dispose() {} }),
				},
				app: { openView: () => {}, openSession: () => {} },
			} as unknown as PluginFrontendContext;

			registerExamPlannerToolRenderers(tcCtx);
			if (!registeredMount) throw new Error("Expected exam_planner_propose_progress tool renderer");
			const tcHost = new MiniEl("div") as unknown as HTMLElement;
			const unmountTc = registeredMount(tcHost, {
				state: "output-available",
				signal: tcAbort.signal,
				result: {
					details: {
						topicId: "t1",
						courseId: "c1",
						topicTitle: "Mátrixok",
						reason: "Stabil **eigenvalue** tudás: $\\det(A - \\lambda I) = 0$",
						coldCheckOutcome: "structural_error",
						practiceFocus: "Gyakorold a $A^{-1}$ inverz levezetést!",
					},
				},
			} as unknown as PluginToolRenderProps);
			assert.ok(mountedTexts.some((t) => t.includes("\\det(A - \\lambda I) = 0")));
			assert.ok(mountedTexts.some((t) => t.includes("$A^{-1}$")));
			assert.equal(activeHandles.size, 2);
			unmountTc();
			assert.equal(activeHandles.size, 0, "Tool card unmount must dispose all markdown handles");

			// 3. Roadmap view: strategy preview + applied overlay -> mounted & disposed on abort
			mountedTexts.length = 0;
			const rmAbort = new AbortController();
			const calibration = computeUserPaceCalibration({
				dailyActiveMinutes: new Map(),
				completedTopicMinutes: [],
				todayIso: "2026-06-01",
			});
			const baseRoadmap = simulateMultiExamRoadmap({
				todayIso: "2026-06-01",
				exams: [
					{
						containerId: "c1",
						containerName: "Analízis",
						containerColor: "#3b82f6",
						sourceKind: "manual",
						examDate: "2026-06-10",
						bufferDays: 1,
						dailyTarget: 0,
						items: [
							{
								targetKey: "topic:t1",
								target: { kind: "topic", topicId: "t1" },
								title: "Integrál",
								containerId: "c1",
								lifecycle: "unstarted",
								isSecure: false,
								effortWeight: 1,
								remainingWorkTEU: 1,
								activeMinutes: 0,
								stuckness: 0,
								isBottleneck: false,
								dueDay: null,
								dueToday: false,
								openRetestCount: 0,
								activeMistakeCount: 0,
								examYieldBoost: 1,
								lastTeachDay: null,
							},
						],
					},
				],
				calibration,
				dailyPracticeCap: 6,
				totalDueTodayCount: 0,
				appliedOverlay: {
					appliedAt: "2026-06-01T00:00:00.000Z",
					summaryHu: "Fókuszálj az $L^2$ tételre.",
					triageAdvice: "Napi **30 perc** gyakorlás.",
					effortWeights: { "topic:t1": 2 },
				},
			});
			const fakeSnap = {
				todayIso: "2026-06-01",
				adaptiveRoadmap: baseRoadmap,
				state: { courses: [], topics: [] },
				smartDashboard: { syncedPaths: [], projectionsByKey: {} },
			} as unknown as PlannerSnapshot;
			const preview: StrategyPlanPreview = {
				baseRevision: 1,
				modelUsed: "gemini",
				strategyHeadline: "Súlyozott terv ($\\alpha = 2$)",
				todayAction: "Oldd meg a **1. tételt**!",
				summaryHu: "Összefoglaló: $x^2 + y^2 = r^2$",
				triageAdvice: "Prioritás: `t1`",
				effortWeights: { "topic:t1": 2 },
				weightProposals: [],
				etaDiffs: [],
			};
			const rmCtx = {
				ui: {
					mountMarkdown: mockMountMarkdown,
					mountButton: () => ({ update() {}, dispose() {} }),
					mountBadge: () => ({ update() {}, dispose() {} }),
				},
			} as unknown as PluginFrontendContext;
			renderRoadmapView(
				rmCtx,
				fakeSnap,
				{
					selectedContainerId: null,
					whatIfMinutes: null,
					strategyPreview: preview,
					generatingStrategy: false,
					applyingStrategy: false,
				},
				rmAbort.signal,
				{
					launchingKeys: new Set(),
					onSelectContainer: () => {},
					onChangeWhatIfMinutes: () => {},
					onOpenNewCourse: () => {},
					onLaunchSmart: () => {},
					onGenerateStrategy: () => {},
					onApplyStrategy: () => {},
					onDismissPreview: () => {},
					onResetOverlay: () => {},
				},
			);
			assert.equal(activeHandles.size, 4, "All 4 strategy preview rich-text fields should mount markdown");
			rmAbort.abort();
			assert.equal(activeHandles.size, 0, "Roadmap abort must dispose all markdown handles");

			// 4. Citation decorator popover excerpt -> mounted & disposed on popover close
			mountedTexts.length = 0;
			let registeredDec: HostInlineDecorator | undefined;
			let openPopoverContent: ((host: HTMLElement, sig: AbortSignal) => () => void) | null = null;
			const decAbort = new AbortController();
			const decCtx = {
				signal: decAbort.signal,
				call: async (_op: string, payload: { citations?: Array<{ hash: string }> }) => {
					const results: Record<string, unknown> = {};
					for (const c of payload?.citations ?? []) {
						results[c.hash] = {
							status: "verified",
							sourceTitle: "Analízis jegyzet",
							sourceKind: "md",
							sourceLayer: "markdown",
							excerpt: "Definíció: $\\lim_{n \\to \\infty} a_n = L$",
						};
					}
					return { results };
				},
				onNotification: () => () => {},
				onResync: () => () => {},
				app: { pathname: () => "/chat/chat-1" },
				ui: {
					mountMarkdown: mockMountMarkdown,
					mountButton: () => ({ update() {}, dispose() {} }),
					openPopover: (_anchor: HTMLElement, props: { content: (h: HTMLElement, s: AbortSignal) => () => void }) => {
						openPopoverContent = props.content;
						const popAc = new AbortController();
						const popHost = new MiniEl("div") as unknown as HTMLElement;
						const cleanup = props.content(popHost, popAc.signal);
						return {
							update() {},
							dispose() {
								popAc.abort();
								cleanup?.();
							},
						};
					},
				},
				registerInlineDecorator: (d: HostInlineDecorator) => {
					registeredDec = d;
					return () => {};
				},
			} as unknown as PluginFrontendContext;

			const decCtrl = registerCitationDecorator(decCtx, { debounceMs: 5 });
			if (!registeredDec) throw new Error("Expected citation decorator to register");
			const sampleCite = "Lásd [Forrás: Analízis jegyzet, p. 3]!";
			const ranges = registeredDec.match(sampleCite, { scope: "teaching:settled" });
			assert.equal(ranges.length, 1);
			await new Promise((r) => setTimeout(r, 30));
			const verifiedRanges = registeredDec.match(sampleCite, { scope: "teaching:settled" });
			registeredDec.onActivate?.({
				element: new MiniEl("span") as unknown as HTMLElement,
				key: verifiedRanges[0]!.key,
				matchedText: "[Forrás: Analízis jegyzet, p. 3]",
				scope: "teaching:settled",
				inputType: "mouse",
			});
			assert.ok(openPopoverContent);
			assert.ok(mountedTexts.some((t) => t.includes("\\lim_{n \\to \\infty}")));
			assert.equal(activeHandles.size, 1);
			decCtrl.dispose();
			assert.equal(activeHandles.size, 0, "Closing/disposing citation popover must dispose excerpt markdown handle");

			// 5. CSS hygiene check for compact [data-plugin-ui-widget] p margins
			const css = fs.readFileSync(path.join(PROJECT_ROOT, "src/styles.css"), "utf8");
			assert.ok(css.includes(".ep-rich-text [data-plugin-ui-widget] p"), "styles.css must normalize [data-plugin-ui-widget] p margins");
		} finally {
			restore();
		}
	});
});
