import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
	ChatListItem,
	ChatRecord,
	PluginBackendContext,
	PluginButtonProps,
	PluginDialogProps,
	PluginFrontendContext,
	PluginNotification,
	PluginSettingsSchema,
	PluginToolRenderProps,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { simulateMultiExamRoadmap } from "../src/adaptive-roadmap.ts";
import { BUNDLE_SCHEMA_VERSION, createZipBuffer } from "../src/bundle-io.ts";
import { registerCitationDecorator, type HostInlineDecorator } from "../src/citation-decorator.ts";
import { ExternalSyncReader } from "../src/external-sync.ts";
import { classifyMomentumTier } from "../src/momentum.ts";
import { registerMomentumTopBar } from "../src/momentum-ui.ts";
import { parseSourceCitations } from "../src/pdf-verifier.ts";
import { calculateCourseMetrics } from "../src/planner.ts";
import { PracticeDigestCache } from "../src/practice-extractor.ts";
import { renderQuestionBankPanel } from "../src/question-bank-view.ts";
import { SessionTelemetryCache } from "../src/session-telemetry.ts";
import { registerExamPlannerSettings } from "../src/settings.ts";
import { buildSmartDashboard } from "../src/smart-practice.ts";
import { registerExamPlannerToolRenderers } from "../src/tool-card.ts";
import {
	DEFAULT_AI_SETTINGS,
	DEFAULT_PRACTICE_SETTINGS,
	type Course,
	type ExamPlannerState,
	type MomentumSnapshot,
	type PlannerSnapshot,
	type Topic,
	type TopicProgressProposal,
} from "../src/types.ts";
import { mountPlannerView } from "../src/view.ts";

const tempDirs: string[] = [];
function makeTempDir(prefix = "ep-sm-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

// Minimal valid 1x1 PNG (IHDR + IDAT + IEND, passes strict PNG header & dimension validation)
const VALID_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);
const VALID_PNG_V2 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNk+M9QzwAEjDAGACcRAvm1y+7tAAAAAElFTkSuQmCC",
	"base64",
);
const VALID_PDF_V1 = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n", "utf8");
const VALID_PDF_V2 = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /V 2 >>\nendobj\n%%EOF\n", "utf8");

function sha256(buf: Buffer): string {
	return createHash("sha256").update(buf).digest("hex");
}

function deferred<T = void>() {
	let resolve!: (val: T) => void;
	let reject!: (err: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function flushMicrotasks(ticks = 6): Promise<void> {
	let p = Promise.resolve();
	for (let i = 0; i < ticks; i += 1) {
		p = p.then(() => undefined);
	}
	return p;
}

class FakeNode {
	tagName: string;
	className = "";
	textContent = "";
	title = "";
	value = "";
	selected = false;
	checked = false;
	hidden = false;
	disabled = false;
	open = false;
	files: File[] | null = null;
	dataset: Record<string, string> = {};
	style: Record<string, string> & {
		setProperty: (k: string, v: string) => void;
		getPropertyValue: (k: string) => string;
	};
	classList: {
		add: (...tokens: string[]) => void;
		remove: (...tokens: string[]) => void;
		toggle: (token: string, force?: boolean) => void;
		contains: (token: string) => boolean;
	};
	attrs = new Map<string, string>();
	children: FakeNode[] = [];
	parentNode: FakeNode | null = null;
	listeners = new Map<string, Array<(ev?: unknown) => void>>();

	constructor(tagName: string) {
		this.tagName = tagName.toLowerCase();
		const styleMap = new Map<string, string>();
		this.style = new Proxy(
			{
				setProperty(k: string, v: string) {
					styleMap.set(k, v);
				},
				getPropertyValue(k: string) {
					return styleMap.get(k) ?? "";
				},
			} as Record<string, string> & {
				setProperty: (k: string, v: string) => void;
				getPropertyValue: (k: string) => string;
			},
			{
				get(target, prop: string) {
					if (prop in target) return (target as Record<string, unknown>)[prop];
					return styleMap.get(prop) ?? "";
				},
				set(target, prop: string, val: string) {
					styleMap.set(prop, val);
					return true;
				},
			},
		);
		this.classList = {
			add: (...tokens: string[]) => {
				const set = new Set(this.className.split(/\s+/).filter(Boolean));
				for (const t of tokens) set.add(t);
				this.className = [...set].join(" ");
			},
			remove: (...tokens: string[]) => {
				const set = new Set(this.className.split(/\s+/).filter(Boolean));
				for (const t of tokens) set.delete(t);
				this.className = [...set].join(" ");
			},
			toggle: (token: string, force?: boolean) => {
				const has = this.classList.contains(token);
				const shouldHave = force !== undefined ? force : !has;
				if (shouldHave) this.classList.add(token);
				else this.classList.remove(token);
			},
			contains: (token: string) => this.className.split(/\s+/).includes(token),
		};
	}

	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
		if (k === "title") this.title = v;
		if (k.startsWith("data-")) {
			const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
			this.dataset[camel] = v;
		}
	}

	getAttribute(k: string): string | null {
		if (k === "title" && this.title) return this.title;
		return this.attrs.get(k) ?? null;
	}

	appendChild(child: FakeNode): FakeNode {
		if (child.parentNode) {
			const idx = child.parentNode.children.indexOf(child);
			if (idx >= 0) child.parentNode.children.splice(idx, 1);
		}
		child.parentNode = this;
		this.children.push(child);
		return child;
	}

	append(...nodes: Array<FakeNode | string>): void {
		for (const n of nodes) {
			if (typeof n === "string") {
				const t = new FakeNode("#text");
				t.textContent = n;
				this.appendChild(t);
			} else {
				this.appendChild(n);
			}
		}
	}

	replaceChildren(...nodes: FakeNode[]): void {
		for (const c of this.children) c.parentNode = null;
		this.children = [];
		for (const n of nodes) this.appendChild(n);
	}

	addEventListener(type: string, fn: (ev?: unknown) => void, opts?: { signal?: AbortSignal }): void {
		if (opts?.signal?.aborted) return;
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
		opts?.signal?.addEventListener(
			"abort",
			() => {
				const cur = this.listeners.get(type);
				if (!cur) return;
				const idx = cur.indexOf(fn);
				if (idx >= 0) cur.splice(idx, 1);
			},
			{ once: true },
		);
	}

	dispatch(type: string, ev?: unknown): void {
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
	}

	click(): void {
		if (this.disabled) return;
		this.dispatch("click");
	}

	focus(): void {
		// noop
	}

	contains(node: unknown): boolean {
		if (node === this) return true;
		for (const c of this.children) {
			if (c.contains(node)) return true;
		}
		return false;
	}

	querySelector(selector: string): FakeNode | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}

	querySelectorAll(selector: string): FakeNode[] {
		const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
		if (attrMatch) {
			const [, attr, expected] = attrMatch;
			return this.findAll((n) =>
				expected !== undefined ? n.getAttribute(attr!) === expected : n.getAttribute(attr!) !== null,
			);
		}
		if (selector.startsWith(".")) {
			const cls = selector.slice(1);
			return this.findAll((n) => n.className.split(/\s+/).includes(cls));
		}
		return this.findAll((n) => n.tagName === selector.toLowerCase());
	}

	get fullText(): string {
		return [this.textContent, ...this.children.map((c) => c.fullText)].filter(Boolean).join(" ");
	}

	findAll(pred: (n: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
		if (pred(this)) out.push(this);
		for (const c of this.children) c.findAll(pred, out);
		return out;
	}

	findOne(pred: (n: FakeNode) => boolean): FakeNode | null {
		return this.findAll(pred)[0] ?? null;
	}
}

interface FakeDocumentHarness {
	docListeners: Map<string, Array<(ev: unknown) => void>>;
	dispatchDoc: (type: string, ev: unknown) => void;
}

async function withFakeDom<T>(fn: (docHarness: FakeDocumentHarness) => Promise<T> | T): Promise<T> {
	const g = globalThis as Record<string, unknown>;
	const prevDoc = g.document;
	const prevHtmlInput = g.HTMLInputElement;
	const docListeners = new Map<string, Array<(ev: unknown) => void>>();

	g.HTMLInputElement = class FakeHTMLInputElement {};
	g.document = {
		activeElement: null,
		visibilityState: "visible",
		querySelector: () => null,
		createElement: (tag: string) => new FakeNode(tag),
		createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
		createTextNode: (text: string) => {
			const n = new FakeNode("#text");
			n.textContent = text;
			return n;
		},
		addEventListener: (type: string, fn: (ev: unknown) => void, opts?: { signal?: AbortSignal }) => {
			if (opts?.signal?.aborted) return;
			const list = docListeners.get(type) ?? [];
			list.push(fn);
			docListeners.set(type, list);
			opts?.signal?.addEventListener(
				"abort",
				() => {
					const cur = docListeners.get(type);
					if (!cur) return;
					const idx = cur.indexOf(fn);
					if (idx >= 0) cur.splice(idx, 1);
				},
				{ once: true },
			);
		},
	};
	const dispatchDoc = (type: string, ev: unknown) => {
		for (const fn of [...(docListeners.get(type) ?? [])]) fn(ev);
	};
	try {
		return await fn({ docListeners, dispatchDoc });
	} finally {
		if (prevDoc === undefined) delete g.document;
		else g.document = prevDoc;
		if (prevHtmlInput === undefined) delete g.HTMLInputElement;
		else g.HTMLInputElement = prevHtmlInput;
	}
}

interface OpenDialogRecord {
	title: string;
	container: FakeNode;
	abort: AbortController;
	disposed: boolean;
}

function makeFakeFrontendContext(opts: {
	call: (op: string, input?: unknown) => Promise<unknown> | unknown;
	toMarkdown?: (file: File, options?: { signal?: AbortSignal }) => Promise<{ markdown: string }>;
	pathname?: () => string;
	openSession?: (id: string) => void;
}) {
	const notifListeners: Array<(ev: PluginNotification) => void> = [];
	const appEventListeners: Array<(ev: { type: string; chatId?: string }) => void> = [];
	const resyncListeners: Array<() => void> = [];
	const openDialogs: OpenDialogRecord[] = [];
	const mountedButtons: Array<{ el: FakeNode; props: PluginButtonProps }> = [];
	const abortController = new AbortController();

	const toolRenderers = new Map<string, (container: HTMLElement, tool: PluginToolRenderProps) => () => void>();
	let registeredSettingsMount: ((container: HTMLElement, signal: AbortSignal) => () => void) | null = null;
	let latestSettingsSchema: PluginSettingsSchema | null = null;

	const ctx = {
		manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.11.0", minAppVersion: "0.7.0" },
		signal: abortController.signal,
		call: (op: string, input?: unknown) => Promise.resolve(opts.call(op, input)),
		onNotification: (fn: (ev: PluginNotification) => void) => {
			notifListeners.push(fn);
			return () => {
				const idx = notifListeners.indexOf(fn);
				if (idx >= 0) notifListeners.splice(idx, 1);
			};
		},
		onAppEvent: (fn: (ev: { type: string; chatId?: string }) => void) => {
			appEventListeners.push(fn);
			return () => {
				const idx = appEventListeners.indexOf(fn);
				if (idx >= 0) appEventListeners.splice(idx, 1);
			};
		},
		onResync: (fn: () => void) => {
			resyncListeners.push(fn);
			return () => {
				const idx = resyncListeners.indexOf(fn);
				if (idx >= 0) resyncListeners.splice(idx, 1);
			};
		},
		app: {
			pathname: opts.pathname ?? (() => "/plugins/exam-planner"),
			openSession: opts.openSession ?? (() => undefined),
			openView: () => undefined,
			openHome: () => undefined,
			openSettings: () => undefined,
		},
		documents: {
			toMarkdown: opts.toMarkdown ?? (async () => ({ markdown: "" })),
		},
		registerToolRenderer: (def: {
			toolName: string;
			mount: (container: HTMLElement, tool: PluginToolRenderProps) => () => void;
		}) => {
			toolRenderers.set(def.toolName, def.mount);
			return () => {
				toolRenderers.delete(def.toolName);
			};
		},
		registerSettings: (fn: (container: HTMLElement, signal: AbortSignal) => () => void) => {
			registeredSettingsMount = fn;
			return () => {
				registeredSettingsMount = null;
			};
		},
		ui: {
			mountButton: (
				slot: HTMLElement,
				initialProps: PluginButtonProps,
				mountOpts?: { signal?: AbortSignal },
			) => {
				const btn = new FakeNode("button");
				let currentProps: PluginButtonProps = { ...initialProps };
				const applyProps = () => {
					btn.textContent = currentProps.label ?? "";
					btn.disabled = Boolean(currentProps.disabled);
					btn.setAttribute("data-btn-label", currentProps.label ?? "");
				};
				applyProps();
				btn.addEventListener("click", () => {
					if (btn.disabled) return;
					void currentProps.onClick?.();
				}, mountOpts);
				(slot as unknown as FakeNode).replaceChildren(btn);
				const rec = { el: btn, props: currentProps };
				mountedButtons.push(rec);
				return {
					update: (patch: Partial<PluginButtonProps>) => {
						currentProps = { ...currentProps, ...patch };
						rec.props = currentProps;
						applyProps();
					},
					dispose: () => {
						(slot as unknown as FakeNode).replaceChildren();
					},
				};
			},
			mountBadge: (slot: HTMLElement, props: { text: string }) => {
				const span = new FakeNode("span");
				span.className = "ep-badge";
				span.textContent = props.text;
				(slot as unknown as FakeNode).replaceChildren(span);
				return { update: () => undefined, dispose: () => undefined };
			},
			mountSettingsRows: (_host: HTMLElement, schema: PluginSettingsSchema) => {
				latestSettingsSchema = schema;
				return { update: () => undefined, dispose: () => undefined };
			},
			openDialog: (props: PluginDialogProps, dlgOpts?: { signal?: AbortSignal }) => {
				const dlgAbort = new AbortController();
				const dlgContainer = new FakeNode("div");
				dlgContainer.className = "fake-dialog-host";
				const rec: OpenDialogRecord = {
					title: props.title ?? "",
					container: dlgContainer,
					abort: dlgAbort,
					disposed: false,
				};
				openDialogs.push(rec);
				const doDispose = () => {
					if (rec.disposed) return;
					rec.disposed = true;
					dlgAbort.abort();
					props.onClose?.();
				};
				dlgOpts?.signal?.addEventListener("abort", doDispose, { once: true });
				if (typeof props.content === "function") {
					props.content(dlgContainer as unknown as HTMLElement, dlgAbort.signal);
				} else {
					dlgContainer.appendChild(props.content as unknown as FakeNode);
				}
				return {
					update: () => undefined,
					dispose: doDispose,
				};
			},
			openMenu: () => ({ update: () => undefined, dispose: () => undefined }),
		},
	} as unknown as PluginFrontendContext;

	return {
		ctx,
		abortController,
		openDialogs,
		mountedButtons,
		emitNotification: (topic: string, data?: unknown) => {
			for (const l of [...notifListeners]) l({ pluginId: "exam-planner", topic, data });
		},
		emitAppEvent: (ev: { type: string; chatId?: string }) => {
			for (const l of [...appEventListeners]) l(ev);
		},
		emitResync: () => {
			for (const l of [...resyncListeners]) l();
		},
		getToolRenderer: (toolName = "exam_planner_propose_progress") => toolRenderers.get(toolName) ?? null,
		getSettingsMount: () => registeredSettingsMount,
		getLatestSettingsSchema: () => latestSettingsSchema,
	};
}

function makeSnapshot(overrides: {
	revision?: number;
	courses?: Course[];
	topics?: Topic[];
	roadmapOverlay?: ExamPlannerState["roadmapOverlay"];
	studyClipsSummary?: PlannerSnapshot["studyClipsSummary"];
	questionBankSummary?: PlannerSnapshot["questionBankSummary"];
} = {}): PlannerSnapshot {
	const courses: Course[] = overrides.courses ?? [
		{
			id: "c1",
			name: "Analízis",
			color: "#3b82f6",
			examDate: "2027-06-20",
			bufferDays: 2,
			dailyTarget: 0,
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-01T08:00:00.000Z",
		},
	];
	const topics: Topic[] = overrides.topics ?? [
		{
			id: "t1",
			courseId: courses[0]!.id,
			order: 0,
			title: "Határértékek",
			status: "not_started",
			confidence: 2,
			notes: "",
			lastReviewedAt: null,
			linkedSessionIds: [],
			linkedNodeIds: [],
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-01T08:00:00.000Z",
		},
	];
	const state: ExamPlannerState = {
		version: 2,
		revision: overrides.revision ?? 1,
		courses,
		topics,
		...(overrides.roadmapOverlay ? { roadmapOverlay: overrides.roadmapOverlay } : {}),
	};
	const todayIso = "2026-06-01";
	const metricsByCourse: PlannerSnapshot["metricsByCourse"] = {};
	for (const c of courses) {
		metricsByCourse[c.id] = calculateCourseMetrics(
			c,
			topics.filter((t) => t.courseId === c.id),
			todayIso,
		);
	}
	const tempSyncDir = makeTempDir("ep-sm-sync-");
	const smartDashboard = buildSmartDashboard({
		state,
		todayIso,
		sessions: [],
		sessionMap: new Map(),
		metricsByCourse,
		getSession: () => null,
		digestCache: new PracticeDigestCache(tempSyncDir),
		externalSync: new ExternalSyncReader(tempSyncDir),
	});
	const calibration = {
		activeDaysLast14: 0,
		completedTopicsCount: 0,
		ewmaActiveDayMinutes: 90,
		effectiveActiveDayMinutes: 90,
		effectiveStudyFreq: 0.7,
		minutesPerTEU: 45,
		effectiveDailyCapacityTEU: 1.4,
		calibrationLevel: "estimated" as const,
		calibrationLabel: "Becsült tempó",
	};
	const simulatedRoadmap = simulateMultiExamRoadmap({
		todayIso,
		calibration,
		dailyPracticeCap: DEFAULT_PRACTICE_SETTINGS.dailyPracticeCap,
		totalDueTodayCount: smartDashboard.totalDuePracticeCount,
		appliedOverlay: overrides.roadmapOverlay ?? null,
		exams: courses.map((c) => {
			const cTopics = topics.filter((t) => t.courseId === c.id);
			return {
				containerId: c.id,
				containerName: c.name,
				containerColor: c.color,
				sourceKind: "manual" as const,
				examDate: c.examDate,
				bufferDays: c.bufferDays,
				dailyTarget: c.dailyTarget,
				items: cTopics.map((t) => ({
					targetKey: `topic:${t.id}`,
					target: { kind: "topic" as const, topicId: t.id },
					title: t.title,
					containerId: c.id,
					lifecycle: t.status === "understood" ? ("practiced" as const) : ("unstarted" as const),
					isSecure: t.status === "understood",
					effortWeight: 1,
					remainingWorkTEU: t.status === "understood" ? 0 : 1,
					activeMinutes: 0,
					stuckness: 0,
					isBottleneck: false,
					dueDay: null,
					dueToday: false,
					openRetestCount: 0,
					activeMistakeCount: 0,
					examYieldBoost: 0,
					lastTeachDay: null,
				})),
			};
		}),
	});
	return {
		todayIso,
		state,
		metricsByCourse,
		todayFocus: [],
		enrichmentsByTopic: {},
		liveSummaryByCourse: {},
		availableSessions: [],
		availableNodes: [],
		pendingProposals: [],
		aiSettings: { ...DEFAULT_AI_SETTINGS },
		practiceSettings: { ...DEFAULT_PRACTICE_SETTINGS },
		smartDashboard,
		adaptiveRoadmap: simulatedRoadmap,
		questionBankSummary: overrides.questionBankSummary ?? {
			questionCountByTargetKey: {},
			questionCountByContainer: {},
			styleProfileByContainer: {},
		},
		studyClipsSummary: overrides.studyClipsSummary ?? {
			totalClips: 0,
			countByCourse: {},
			countByTopic: {},
		},
		recoveryWarning: null,
	};
}

function makeBackendHarness(opts: {
	dataDirectory: string;
	complete?: (req: unknown) => Promise<{ content: Array<{ type: "text"; text: string }>; stopReason: string }>;
}) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const cleanups: Array<() => void> = [];
	const abortController = new AbortController();

	const ctx = {
		manifest: { apiVersion: 1, id: "exam-planner", name: "Vizsgatervező", version: "4.11.0", minAppVersion: "0.7.0" },
		directory: opts.dataDirectory,
		dataDirectory: opts.dataDirectory,
		signal: abortController.signal,
		cleanup: (fn: () => void) => {
			cleanups.push(fn);
		},
		learning: {
			directory: opts.dataDirectory,
			listSessions: () => [],
			getSession: () => null,
			graph: () => ({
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
		},
		inference: {
			catalog: async () => ({
				models: [
					{
						provider: "openai",
						id: "gpt-vision-test",
						name: "Vision Test",
						input: ["text", "image"],
						reasoning: false,
					},
				],
				defaults: { model: { provider: "openai", id: "gpt-vision-test" }, thinkingLevel: "low" },
				rolePins: {},
				slots: {
					strong: { model: { provider: "openai", id: "gpt-vision-test" }, thinkingLevel: "low" },
					cheap: null,
					vision: { model: { provider: "openai", id: "gpt-vision-test" }, thinkingLevel: "low" },
				},
				providers: [{ id: "openai", envVar: "", keyPresent: true }],
			}),
			stream: async function* () {
				throw new Error("unused");
			},
			complete:
				opts.complete ??
				(async () => ({
					content: [{ type: "text" as const, text: JSON.stringify({ markdown: "Extracted", figures: [] }) }],
					stopReason: "stop",
				})),
		},
		registerInstructions: () => () => undefined,
		registerTools: () => () => undefined,
		handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
			handlers.set(name, fn);
			return () => handlers.delete(name);
		},
		events: {
			on: () => () => undefined,
			emit: () => undefined,
			sendToPlugin: () => undefined,
			onPluginMessage: () => () => undefined,
		},
	} as unknown as PluginBackendContext;

	const dispose = activate(ctx);
	return {
		ctx,
		abortController,
		cleanups,
		dispose,
		call: async <T = unknown>(op: string, input: unknown = {}): Promise<T> => {
			const h = handlers.get(op);
			if (!h) throw new Error(`Missing handler: ${op}`);
			return (await h(input)) as T;
		},
	};
}

describe("EP-1..12 Structural State-Machine Regression Suite", () => {
	it("EP-1a: question-bank-view keeps open dialog & in-flight AI extraction alive across state-changed, appEvent & infoTimer", async () => {
		await withFakeDom(async () => {
			let snap = makeSnapshot({ revision: 1 });
			let getQBankCalls = 0;
			const extractDeferred = deferred<{
				questions: Array<{ text: string; targetKey: null; questionType: string; difficulty: "medium" }>;
				styleProfile: string;
				modelUsed: string;
			}>();

			const harness = makeFakeFrontendContext({
				call: async (op) => {
					if (op === "get-state") return snap;
					if (op === "get-question-bank") {
						getQBankCalls += 1;
						return { containerId: "c1", styleProfile: "Régi profil", questions: [] };
					}
					if (op === "extract-exam-questions") {
						return extractDeferred.promise;
					}
					if (op === "update-style-profile") {
						snap = makeSnapshot({ revision: snap.state.revision + 1 });
						return snap;
					}
					throw new Error(`Unexpected op: ${op}`);
				},
			});

			const container = new FakeNode("div");
			const mountAbort = new AbortController();
			const unmount = mountPlannerView(harness.ctx, container as unknown as HTMLElement, mountAbort.signal);

			try {
				await flushMicrotasks();

				// Switch to Tantárgyak -> Vizsgakérdések
				const coursesTab = container.findOne((n) => n.getAttribute("data-ep-tab") === "courses");
				assert.ok(coursesTab);
				coursesTab.click();
				const qSubTab = container.findOne((n) => n.getAttribute("data-ep-subtab") === "questions");
				assert.ok(qSubTab);
				qSubTab.click();
				await flushMicrotasks();

				assert.equal(getQBankCalls, 1);
				const qPanelBefore = container.findOne((n) => n.className.includes("ep-qbank-panel"));
				assert.ok(qPanelBefore);

				// Enter raw paper text and start long-running AI extraction
				const paperArea = qPanelBefore.findOne((n) => n.tagName === "textarea");
				assert.ok(paperArea);
				paperArea.value = "1. Bizonyítsa a Bolzano-Weierstrass tételt!";
				paperArea.dispatch("input");

				const extractBtn = qPanelBefore.findOne((n) => n.textContent.includes("Kérdések kinyerése"));
				assert.ok(extractBtn);
				extractBtn.click();
				await flushMicrotasks();

				// Open "Kézi kérdés" modal dialog while extraction is in flight
				const manualBtn = qPanelBefore.findOne((n) => n.textContent.includes("Kézi kérdés"));
				assert.ok(manualBtn);
				manualBtn.click();
				assert.equal(harness.openDialogs.length, 1);
				const manualDlg = harness.openDialogs[0]!;
				assert.equal(manualDlg.disposed, false);
				assert.equal(manualDlg.abort.signal.aborted, false);

				// Trigger showInfo via style profile save & deterministically fire the 4000ms infoTimer
				const origSetTimeout = globalThis.setTimeout;
				let capturedInfoTimerCb: (() => void) | null = null;
				globalThis.setTimeout = ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
					if (delay === 4000) {
						capturedInfoTimerCb = () => fn(...args);
						return { unref: () => undefined } as unknown as ReturnType<typeof setTimeout>;
					}
					return origSetTimeout(fn, delay, ...args);
				}) as typeof setTimeout;
				try {
					const styleSaveBtn = qPanelBefore.findAll((n) => n.tagName === "button" && n.textContent === "Mentés")[0];
					assert.ok(styleSaveBtn, "style profile save button must exist");
					styleSaveBtn.click();
					await flushMicrotasks();

					const infoBannerShown = container.findOne((n) => n.className.includes("ep-banner-info"));
					assert.ok(infoBannerShown && infoBannerShown.textContent.includes("Vizsgastílus-profil elmentve"));
					assert.ok(capturedInfoTimerCb, "4000ms infoTimer must be armed");

					// Fire 4s infoTimer expiry while manualDlg and AI extraction are still active!
					(capturedInfoTimerCb as () => void)();
					assert.equal(container.findOne((n) => n.className.includes("ep-banner-info")), null, "infoTimer must clear banner");
					assert.equal(manualDlg.disposed, false, "4s infoTimer expiry must NOT close open manual-question dialog");
					assert.equal(manualDlg.abort.signal.aborted, false, "4s infoTimer expiry must NOT abort dialog signal");
					assert.equal(
						container.findOne((n) => n.className.includes("ep-qbank-panel")),
						qPanelBefore,
						"4s infoTimer expiry must NOT trigger full render or remount question-bank-view",
					);
				} finally {
					globalThis.setTimeout = origSetTimeout;
				}

				// Trigger background state-changed refresh (same and higher revision) + appEvent
				snap = makeSnapshot({ revision: 3 });
				harness.emitNotification("state-changed", { revision: 3 });
				harness.emitAppEvent({ type: "turn-settled", chatId: "chat-bg" });
				await flushMicrotasks();

				// Dialog and persistent sub-tab controller MUST stay alive & mounted without remounting!
				assert.equal(manualDlg.disposed, false, "state-changed must not close open manual-question dialog");
				assert.equal(manualDlg.abort.signal.aborted, false, "dialog signal must not abort on view render");
				const qPanelAfter = container.findOne((n) => n.className.includes("ep-qbank-panel"));
				assert.equal(qPanelAfter, qPanelBefore, "persistent question-bank DOM element must be reused in-place");
				assert.equal(getQBankCalls, 2, "only initial load + explicit style-profile reload (0 remount on state-changed/infoTimer)");

				// Resolve in-flight AI extraction -> preview MUST render instead of being silently discarded!
				extractDeferred.resolve({
					questions: [
						{
							text: "Bizonyítsa a Bolzano-Weierstrass tételt!",
							targetKey: null,
							questionType: "bizonyítás",
							difficulty: "medium",
						},
					],
					styleProfile: "Bizonyítás-orientált",
					modelUsed: "test-model",
				});
				await flushMicrotasks();
				assert.ok(
					container.fullText.includes("Kinyert kérdések előnézete (1 db)"),
					"AI extraction result must survive background state-changed renders",
				);

				// Switching away to Tételek cleanly disposes the persistent sub-tab
				const topicsSubTab = container.findOne((n) => n.getAttribute("data-ep-subtab") === "topics");
				assert.ok(topicsSubTab);
				topicsSubTab.click();
				assert.equal(container.findOne((n) => n.className.includes("ep-qbank-panel")), null);
			} finally {
				unmount();
			}
		});
	});

	it("EP-1b: clips-view 5s paste undo toast survives backend state-changed with unchanged revision", async () => {
		await withFakeDom(async (docHarness) => {
			let snap = makeSnapshot({
				revision: 1,
				studyClipsSummary: { totalClips: 0, countByCourse: {}, countByTopic: {} },
			});
			let deletedClipId: string | null = null;
			let getClipsCalls = 0;

			const harness = makeFakeFrontendContext({
				call: async (op, input) => {
					if (op === "get-state") return snap;
					if (op === "get-study-clips") {
						getClipsCalls += 1;
						return { clips: [] };
					}
					if (op === "save-study-clip") {
						const summary = { totalClips: 1, countByCourse: { c1: 1 }, countByTopic: { t1: 1 } };
						snap = makeSnapshot({ revision: 1, studyClipsSummary: summary });
						// Exact backend.ts commitStudyClips behavior: emits state-changed with UNCHANGED exam-planner revision!
						harness.emitNotification("state-changed", { revision: 1 });
						return {
							clip: {
								id: "clip_paste_1",
								courseId: "c1",
								topicId: "t1",
								blocks: [{ kind: "image", imageId: "img_1", mime: "image/png", byteSize: VALID_PNG.length }],
								createdAt: "2026-06-01T10:00:00.000Z",
								updatedAt: "2026-06-01T10:00:00.000Z",
							},
							topicTitle: "Határértékek",
							summary,
						};
					}
					if (op === "get-clip-image") {
						return {
							imageId: "img_1",
							mime: "image/png",
							dataBase64: VALID_PNG.toString("base64"),
							byteSize: VALID_PNG.length,
						};
					}
					if (op === "delete-study-clip") {
						deletedClipId = (input as { clipId: string }).clipId;
						return {
							deleted: true,
							clipId: deletedClipId,
							summary: { totalClips: 0, countByCourse: {}, countByTopic: {} },
						};
					}
					throw new Error(`Unexpected op: ${op}`);
				},
			});

			const container = new FakeNode("div");
			const mountAbort = new AbortController();
			const unmount = mountPlannerView(harness.ctx, container as unknown as HTMLElement, mountAbort.signal);

			try {
				await flushMicrotasks();
				container.findOne((n) => n.getAttribute("data-ep-tab") === "courses")!.click();
				container.findOne((n) => n.getAttribute("data-ep-subtab") === "clips")!.click();
				await flushMicrotasks();
				assert.equal(getClipsCalls, 1);

				const fakeFile = {
					name: "screenshot.png",
					size: VALID_PNG.length,
					type: "image/png",
					arrayBuffer: async () => VALID_PNG.buffer.slice(VALID_PNG.byteOffset, VALID_PNG.byteOffset + VALID_PNG.byteLength),
				} as unknown as File;

				docHarness.dispatchDoc("paste", {
					target: null,
					preventDefault: () => undefined,
					clipboardData: {
						items: [{ kind: "file", type: "image/png", getAsFile: () => fakeFile }],
					},
				});
				await flushMicrotasks(12);

				const toast = container.findOne((n) => n.className.includes("ep-clips-inline-toast"));
				assert.ok(toast, "5s undo toast must survive commitStudyClips state-changed refresh");
				assert.equal(getClipsCalls, 1, "clips-view must not remount on same-course state-changed");

				const undoBtn = toast.findOne((n) => n.className.includes("ep-clip-toast-undo"));
				assert.ok(undoBtn);
				undoBtn.click();
				await flushMicrotasks();
				assert.equal(deletedClipId, "clip_paste_1");
			} finally {
				unmount();
			}
		});
	});

	it("EP-2: process-pdf-page-vision re-verifies course/source existence & sha256 inside store.transact before writing .vision.json", async () => {
		const dir = makeTempDir("ep-ep2-");
		let completeCall = 0;
		const gate1 = deferred<{ content: Array<{ type: "text"; text: string }>; stopReason: string }>();
		const gate2 = deferred<{ content: Array<{ type: "text"; text: string }>; stopReason: string }>();
		const msg = (payload: unknown) => ({
			content: [{ type: "text" as const, text: JSON.stringify(payload) }],
			stopReason: "stop",
		});

		const h = makeBackendHarness({
			dataDirectory: dir,
			complete: async () => {
				completeCall += 1;
				if (completeCall === 1) return gate1.promise;
				if (completeCall === 2) return gate2.promise;
				return msg({ markdown: "Fresh v2 page 2 vision text", figures: [] });
			},
		});

		try {
			// Scenario A: course deleted mid-inference must NOT resurrect sources/<courseId> or write orphan .vision.json
			const c1Snap = await h.call<PlannerSnapshot>("save-course", {
				name: "Törlendő tárgy",
				color: "#3b82f6",
				examDate: "2027-06-20",
			});
			const c1Id = c1Snap.state.courses[0]!.id;
			const src1Snap = await h.call<PlannerSnapshot>("save-course-source", {
				courseId: c1Id,
				sourceId: "src_del",
				kind: "pdf",
				title: "PDF 1",
				dataBase64: VALID_PDF_V1.toString("base64"),
				markdown: "",
				totalPages: 5,
			});
			assert.equal(src1Snap.state.courses[0]!.sources?.length, 1);

			const inflightDeleted = h.call("process-pdf-page-vision", {
				courseId: c1Id,
				sourceId: "src_del",
				page: 1,
				pngBase64: VALID_PNG.toString("base64"),
			});
			await flushMicrotasks();
			await h.call("delete-course", { id: c1Id });
			const deletedCourseDir = path.join(dir, "sources", c1Id);
			assert.equal(fs.existsSync(deletedCourseDir), false);

			gate1.resolve(msg({ markdown: "Ghost page", figures: [] }));
			await assert.rejects(() => inflightDeleted, /törlődött/i);
			assert.equal(
				fs.existsSync(deletedCourseDir),
				false,
				"stale vision completion must not recreate deleted course directory",
			);

			// Scenario B: PDF replaced mid-inference with new SHA-256 + cached v2 page must NOT be wiped by stale v1 write
			const c2Snap = await h.call<PlannerSnapshot>("save-course", {
				name: "Cserélt PDF tárgy",
				color: "#10b981",
				examDate: "2027-06-25",
			});
			const c2Id = c2Snap.state.courses[0]!.id;
			await h.call("save-course-source", {
				courseId: c2Id,
				sourceId: "src_rep",
				kind: "pdf",
				title: "Jegyzet",
				dataBase64: VALID_PDF_V1.toString("base64"),
				markdown: "",
				totalPages: 5,
			});

			const inflightOldSha = h.call("process-pdf-page-vision", {
				courseId: c2Id,
				sourceId: "src_rep",
				page: 1,
				pngBase64: VALID_PNG.toString("base64"),
			});
			await flushMicrotasks();

			// Replace same sourceId with v2 PDF (different SHA-256) and cache page 2 on v2
			await h.call("save-course-source", {
				courseId: c2Id,
				sourceId: "src_rep",
				kind: "pdf",
				title: "Jegyzet v2",
				dataBase64: VALID_PDF_V2.toString("base64"),
				markdown: "",
				totalPages: 5,
			});
			await h.call("process-pdf-page-vision", {
				courseId: c2Id,
				sourceId: "src_rep",
				page: 2,
				pngBase64: VALID_PNG.toString("base64"),
			});

			// Now finish stale v1 page 1 inference
			gate2.resolve(msg({ markdown: "Stale v1 page 1", figures: [] }));
			await assert.rejects(() => inflightOldSha, /megváltozott/i);

			const visionPath = path.join(dir, "sources", c2Id, "src_rep.vision.json");
			const visionJson = JSON.parse(fs.readFileSync(visionPath, "utf8")) as {
				sourceSha256: string;
				pages: Record<string, { markdown: string }>;
			};
			assert.equal(visionJson.sourceSha256, sha256(VALID_PDF_V2));
			assert.equal(visionJson.pages["2"]?.markdown, "Fresh v2 page 2 vision text");
			assert.equal(visionJson.pages["1"], undefined, "stale v1 page must not overwrite v2 cache");
		} finally {
			h.dispose();
		}
	});

	it("EP-3: bundle-import-commit and save-course-source* stage/rollback cleanly so failed commits never overwrite or orphan disk files", async () => {
		const dir = makeTempDir("ep-ep3-");
		const h = makeBackendHarness({ dataDirectory: dir });

		async function uploadBundle(zip: Buffer, mode: "merge" | "replace") {
			const begin = await h.call<{ uploadId: string }>("bundle-import-begin", {
				totalBytes: zip.length,
				sha256: sha256(zip),
				mode,
			});
			await h.call("bundle-import-chunk", {
				uploadId: begin.uploadId,
				seq: 0,
				base64: zip.toString("base64"),
			});
			return begin.uploadId;
		}

		try {
			// Seed Course B with source src_keep.md, pdf src_pdf.pdf, and asset diagram.png
			const seedZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: BUNDLE_SCHEMA_VERSION,
							bundleId: "ep3-seed",
							course: {
								id: "course-ep3",
								name: "Kémia",
								examDate: "2027-06-20",
								sources: [{ id: "src_keep", title: "Eredeti", bundlePath: "sources/keep.md" }],
							},
						}),
						"utf8",
					),
				},
				{ path: "topics.json", data: Buffer.from(JSON.stringify([{ id: "t1", title: "Kötések" }]), "utf8") },
				{ path: "questions.json", data: Buffer.from(JSON.stringify([{ id: "q1", text: "Kérdés 1" }]), "utf8") },
				{ path: "sources/keep.md", data: Buffer.from("# Eredeti\nOriginal content", "utf8") },
				{ path: "assets/diagram.png", data: VALID_PNG },
			]);
			const seedUpload = await uploadBundle(seedZip, "merge");
			await h.call("bundle-import-commit", { uploadId: seedUpload, todayIso: "2026-06-01" });

			await h.call("save-course-source", {
				courseId: "course-ep3",
				sourceId: "src_pdf",
				kind: "pdf",
				title: "PDF v1",
				dataBase64: VALID_PDF_V1.toString("base64"),
				markdown: "# PDF v1\nOriginal PDF index",
				totalPages: 2,
			});

			const statePath = path.join(dir, "exam-planner.json");
			const bakPath = path.join(dir, "exam-planner.json.bak");
			const qBankPath = path.join(dir, "question-bank.json");
			const keepMdPath = path.join(dir, "sources", "course-ep3", "src_keep.md");
			const keepIdxPath = path.join(dir, "sources", "course-ep3", "src_keep.index.json");
			const pdfPath = path.join(dir, "sources", "course-ep3", "src_pdf.pdf");
			const pdfIdxMdPath = path.join(dir, "sources", "course-ep3", "src_pdf.index.md");
			const pdfIdxJsonPath = path.join(dir, "sources", "course-ep3", "src_pdf.index.json");
			const assetPath = path.join(dir, "assets", "course-ep3", "diagram.png");

			const stateBefore = fs.readFileSync(statePath);
			const bakBefore = fs.readFileSync(bakPath);
			const qBankBefore = fs.readFileSync(qBankPath);
			const keepMdBefore = fs.readFileSync(keepMdPath);
			const keepIdxBefore = fs.readFileSync(keepIdxPath);
			const pdfBefore = fs.readFileSync(pdfPath);
			const pdfIdxMdBefore = fs.readFileSync(pdfIdxMdPath);
			const pdfIdxJsonBefore = fs.readFileSync(pdfIdxJsonPath);
			const assetBefore = fs.readFileSync(assetPath);

			// 1. bundle-import-commit with source overwrite + asset overwrite + new files fails on mid-tx external edit
			const overwriteZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: BUNDLE_SCHEMA_VERSION,
							bundleId: "ep3-overwrite",
							course: {
								id: "course-ep3",
								name: "Kémia v2",
								examDate: "2027-06-21",
								sources: [
									{ id: "src_keep", title: "Felülírt", bundlePath: "sources/keep.md" },
									{ id: "src_orphan", title: "Új árva", bundlePath: "sources/new.md" },
								],
							},
						}),
						"utf8",
					),
				},
				{ path: "topics.json", data: Buffer.from(JSON.stringify([{ id: "t1", title: "Kötések v2" }]), "utf8") },
				{ path: "sources/keep.md", data: Buffer.from("# CORRUPT OVERWRITE", "utf8") },
				{ path: "sources/new.md", data: Buffer.from("# ORPHAN NEW", "utf8") },
				{ path: "assets/diagram.png", data: VALID_PNG_V2 },
				{ path: "assets/orphan.png", data: VALID_PNG_V2 },
			]);
			const extUpload = await uploadBundle(overwriteZip, "merge");
			let triggeredExt = false;
			await assert.rejects(
				() =>
					h.call("bundle-import-commit", {
						uploadId: extUpload,
						get todayIso(): string {
							if (!triggeredExt) {
								triggeredExt = true;
								const parsed = JSON.parse(qBankBefore.toString("utf8")) as Record<string, unknown>;
								fs.writeFileSync(
									qBankPath,
									JSON.stringify({ ...parsed, revision: (parsed.revision as number) + 1 }, null, "\t") + "\n",
								);
							}
							return "2026-06-01";
						},
					}),
				/Külső módosítás.*question-bank\.json/i,
			);
			assert.deepEqual(fs.readFileSync(keepMdPath), keepMdBefore, "src_keep.md must not be overwritten before assertImportSaveSafe");
			assert.deepEqual(fs.readFileSync(assetPath), assetBefore, "diagram.png must not be overwritten before assertImportSaveSafe");
			assert.equal(fs.existsSync(path.join(dir, "sources", "course-ep3", "src_orphan.md")), false);
			assert.equal(fs.existsSync(path.join(dir, "assets", "course-ep3", "orphan.png")), false);
			// Restore qBank on disk
			fs.writeFileSync(qBankPath, qBankBefore);

			// 2. Induce tx.commit() failure via directory at exam-planner.json.bak -> test bundle-import-commit & all 3 save-course-source* RPCs
			fs.unlinkSync(bakPath);
			fs.mkdirSync(bakPath);
			try {
				const failBundleUpload = await uploadBundle(overwriteZip, "merge");
				await assert.rejects(() =>
					h.call("bundle-import-commit", { uploadId: failBundleUpload, todayIso: "2026-06-01" }),
				);
				assert.deepEqual(fs.readFileSync(keepMdPath), keepMdBefore);
				assert.deepEqual(fs.readFileSync(keepIdxPath), keepIdxBefore);
				assert.deepEqual(fs.readFileSync(assetPath), assetBefore);
				assert.equal(fs.existsSync(path.join(dir, "sources", "course-ep3", "src_orphan.md")), false);
				assert.equal(fs.existsSync(path.join(dir, "assets", "course-ep3", "orphan.png")), false);

				// save-course-source overwrite & new
				await assert.rejects(() =>
					h.call("save-course-source", {
						courseId: "course-ep3",
						sourceId: "src_keep",
						kind: "md",
						title: "Overwritten",
						text: "# SHOULD NOT PERSIST",
					}),
				);
				assert.deepEqual(fs.readFileSync(keepMdPath), keepMdBefore);
				assert.deepEqual(fs.readFileSync(keepIdxPath), keepIdxBefore);

				// save-course-source-index overwrite
				await assert.rejects(() =>
					h.call("save-course-source-index", {
						courseId: "course-ep3",
						sourceId: "src_pdf",
						markdown: "# OVERWRITTEN INDEX\nShould rollback",
						totalPages: 4,
					}),
				);
				assert.deepEqual(fs.readFileSync(pdfIdxMdPath), pdfIdxMdBefore);
				assert.deepEqual(fs.readFileSync(pdfIdxJsonPath), pdfIdxJsonBefore);

				// save-course-source-commit (chunked upload) overwrite
				const srcBegin = await h.call<{ uploadId: string }>("save-course-source-begin", {
					courseId: "course-ep3",
					sourceId: "src_pdf",
					title: "PDF v2",
					totalBytes: VALID_PDF_V2.length,
					sha256: sha256(VALID_PDF_V2),
					markdown: "# PDF v2 index",
					totalPages: 3,
				});
				await h.call("save-course-source-chunk", {
					uploadId: srcBegin.uploadId,
					seq: 0,
					base64: VALID_PDF_V2.toString("base64"),
				});
				await assert.rejects(() =>
					h.call("save-course-source-commit", { uploadId: srcBegin.uploadId }),
				);
				assert.deepEqual(fs.readFileSync(pdfPath), pdfBefore);
				assert.deepEqual(fs.readFileSync(pdfIdxMdPath), pdfIdxMdBefore);
				assert.deepEqual(fs.readFileSync(pdfIdxJsonPath), pdfIdxJsonBefore);

				// Verify zero leftover .ep-stage-*.tmp or .ep-bak-*.tmp files
				const srcFiles = fs.readdirSync(path.join(dir, "sources", "course-ep3"));
				const assetFiles = fs.readdirSync(path.join(dir, "assets", "course-ep3"));
				assert.equal(
					[...srcFiles, ...assetFiles].some((f) => f.includes(".tmp")),
					false,
					"no temporary staging/backup files may remain after rollback",
				);
				assert.deepEqual(fs.readFileSync(statePath), stateBefore);
			} finally {
				fs.rmSync(bakPath, { recursive: true, force: true });
				fs.writeFileSync(bakPath, bakBefore);
			}
		} finally {
			h.dispose();
		}
	});

	it("EP-4: citation-decorator discards stale verify-source-citations after state-changed and re-verifies cleanly", async () => {
		let registeredDecorator: HostInlineDecorator | null = null;
		let refreshCalls = 0;
		const notifListeners: Array<(ev: PluginNotification) => void> = [];
		const verify1 = deferred<unknown>();
		let verifyCallCount = 0;
		const sampleText = "Lásd: [Forrás: Tankönyv, p. 3]";
		const citHash = parseSourceCitations(sampleText)[0]!.hash;

		const ac = new AbortController();
		const fakeCtx = {
			signal: ac.signal,
			app: { pathname: () => "/chat/chat-ep4" },
			call: async (op: string) => {
				if (op === "verify-source-citations") {
					verifyCallCount += 1;
					if (verifyCallCount === 1) return verify1.promise;
					return {
						boundCourseId: "c1",
						results: {
							[citHash]: {
								status: "verified",
								courseId: "c1",
								sourceId: "src_1",
								sourceTitle: "Tankönyv",
								sourceKind: "pdf",
								page: 3,
							},
						},
					};
				}
				throw new Error(`Unexpected op: ${op}`);
			},
			onNotification: (fn: (ev: PluginNotification) => void) => {
				notifListeners.push(fn);
				return () => undefined;
			},
			registerInlineDecorator: (dec: HostInlineDecorator) => {
				registeredDecorator = dec;
				return () => undefined;
			},
			refreshInlineDecorators: () => {
				refreshCalls += 1;
				// Simulate host synchronously re-running match() on refresh
				registeredDecorator?.match(sampleText, { scope: "teaching:settled" });
			},
			ui: {},
		} as unknown as PluginFrontendContext;

		const ctrl = registerCitationDecorator(fakeCtx, { debounceMs: 5 });
		try {
			assert.ok(registeredDecorator);
			const initial = (registeredDecorator as HostInlineDecorator).match(sampleText, {
				scope: "teaching:settled",
			});
			assert.equal(initial.length, 1);
			assert.ok(initial[0]!.key.includes(":pending:"));

			// Wait for debounce to start verify RPC #1
			await new Promise((r) => setTimeout(r, 20));
			assert.equal(verifyCallCount, 1);

			// state-changed arrives WHILE verify RPC #1 is in flight (e.g. course bound / source attached)
			for (const l of notifListeners) l({ pluginId: "exam-planner", topic: "state-changed", data: { revision: 2 } });

			// Now stale RPC #1 resolves with boundCourseId: null (would previously poison unboundChats forever!)
			verify1.resolve({ boundCourseId: null, results: {} });
			await new Promise((r) => setTimeout(r, 30));

			assert.ok(refreshCalls >= 2, "must trigger refresh on state-changed and fresh verification");
			assert.equal(verifyCallCount, 2, "must run a fresh verify-source-citations RPC in the new epoch");

			const finalRanges = (registeredDecorator as HostInlineDecorator).match(sampleText, {
				scope: "teaching:settled",
			});
			assert.equal(finalRanges.length, 1, "chat must NOT be poisoned in unboundChats");
			assert.ok(
				finalRanges[0]!.key.includes(":verified:"),
				`expected verified badge key, got ${finalRanges[0]!.key}`,
			);
		} finally {
			ctrl.dispose();
			ac.abort();
		}
	});

	it("EP-5: momentum-ui rejects stale out-of-order hydrate() and older computedAtMs snapshots for the same studyDay", async () => {
		await withFakeDom(async () => {
			const staleHydrate = deferred<MomentumSnapshot>();
			let getMomCalls = 0;
			let togglePauseCalls = 0;

			const makeMomSnap = (overrides: Partial<MomentumSnapshot>): MomentumSnapshot => ({
				studyDay: "2026-06-01",
				computedAtMs: 1000,
				activeChatId: "chat-1",
				paused: false,
				soundEnabled: true,
				pillHidden: false,
				isWarmup: false,
				hasActiveExams: true,
				activeMinutes: 20,
				todayTargetMinutes: 90,
				todayProgressTEU: 0.5,
				paceProgressTEU: 0.5,
				todayTargetTEU: 1,
				todayProgressPct: 50,
				todayRingPct: 50,
				isOvercharged: false,
				activeVelocity: 1.5,
				baselineVelocity: 1.5,
				requiredExamVelocity: 1.5,
				historicalVelocity: 1.5,
				vsPersonalPct: 0,
				checkAccuracyFactor: 1.0,
				passedChecks: 2,
				totalChecks: 2,
				cleanStreak: 2,
				paceMultiplier: 1.0,
				pacePct: 100,
				tier: classifyMomentumTier(100),
				pillLabel: "50% · 1,00×",
				examReadinessPct: 50,
				todayDeltaPct: 5,
				helperFriction: { active: false, minutes: 0, message: null },
				focus: { currentFocusBlockMinutes: 10, longestFocusBlockMinutes: 10, interruptionCount: 0, awayMinutes: 0 },
				...overrides,
			});

			const pauseRef: { trigger: (() => void) | null } = { trigger: null };
			const ac = new AbortController();
			const fakeCtx = {
				signal: ac.signal,
				app: { pathname: () => "/chat/chat-1", openView: () => undefined },
				onNotification: () => () => undefined,
				onResync: () => () => undefined,
				onAppEvent: () => () => undefined,
				registerAction: () => () => undefined,
				placeAction: () => () => undefined,
				registerSidebarWidget: (w: { mount: (c: HTMLElement, s: AbortSignal) => () => void }) => {
					const host = new FakeNode("div");
					w.mount(host as unknown as HTMLElement, ac.signal);
					const btn = host.findOne((n) => n.getAttribute("data-ep-momentum-sidebar-pause") === "true");
					if (btn) pauseRef.trigger = () => btn.click();
					return () => undefined;
				},
				call: async (op: string, input: unknown) => {
					if (op === "get-momentum") {
						getMomCalls += 1;
						if (getMomCalls === 1) return staleHydrate.promise;
						return makeMomSnap({ computedAtMs: 1000, paused: false });
					}
					if (op === "update-momentum-state") {
						const payload = input as { action?: string };
						if (payload.action === "toggle-pause") {
							togglePauseCalls += 1;
							if (togglePauseCalls === 1) {
								return makeMomSnap({ computedAtMs: 2000, paused: true });
							}
							// Out-of-order response with strictly older computedAtMs for the same studyDay
							return makeMomSnap({ computedAtMs: 1500, paused: false });
						}
						return makeMomSnap({ computedAtMs: 1500, paused: false });
					}
					return null;
				},
				ui: {
					mountButton: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: () => ({ update: () => undefined, dispose: () => undefined }),
				},
			} as unknown as PluginFrontendContext;

			const ctrl = registerMomentumTopBar(fakeCtx, {
				liveTickMs: 0,
				clockTickMs: 0,
				awayDebounceMs: 0,
				awaySafetyFlushMs: 0,
				routePollMs: 0,
				bootTelemetryDelayMs: 0,
				now: () => 2000,
			});

			try {
				assert.equal(getMomCalls, 1, "initial hydrate should be in flight");
				assert.ok(pauseRef.trigger, "sidebar pause button must be mounted");

				// Click Pause while initial hydrate() is still in flight
				pauseRef.trigger();
				await flushMicrotasks();
				assert.equal(ctrl.getLatestSnapshot().paused, true);
				assert.equal(ctrl.getLatestSnapshot().computedAtMs, 2000);

				// Now earlier hydrate() resolves with stale paused: false, computedAtMs: 1000
				staleHydrate.resolve(makeMomSnap({ computedAtMs: 1000, paused: false }));
				await flushMicrotasks();

				assert.equal(
					ctrl.getLatestSnapshot().paused,
					true,
					"stale hydrate() must NOT overwrite newer update-momentum-state paused snapshot",
				);
				assert.equal(ctrl.getLatestSnapshot().computedAtMs, 2000);

				// Also verify an out-of-order RPC returning strictly older computedAtMs (1500 < 2000) for same studyDay is rejected
				pauseRef.trigger();
				await flushMicrotasks();
				assert.equal(togglePauseCalls, 2);
				assert.equal(
					ctrl.getLatestSnapshot().paused,
					true,
					"strictly older computedAtMs snapshot for same studyDay must be rejected",
				);
				assert.equal(ctrl.getLatestSnapshot().computedAtMs, 2000);
			} finally {
				ctrl.dispose();
				ac.abort();
			}
		});
	});

	it("EP-6: view.ts runMutation executes onSuccess even when state-changed arrives first, and delete-course-source checks ok", async () => {
		await withFakeDom(async () => {
			let snap = makeSnapshot({
				revision: 1,
				courses: [
					{
						id: "c1",
						name: "Fizika",
						color: "#3b82f6",
						examDate: "2027-06-20",
						bufferDays: 2,
						dailyTarget: 0,
						sources: [
							{
								id: "src_1",
								title: "Mechanika.md",
								relPath: "sources/c1/src_1.md",
								indexRelPath: "sources/c1/src_1.index.json",
								kind: "md",
								sha256: "a".repeat(64),
								indexed: true,
								sectionCount: 2,
								addedAt: "2026-06-01T08:00:00.000Z",
							},
						],
						createdAt: "2026-06-01T08:00:00.000Z",
						updatedAt: "2026-06-01T08:00:00.000Z",
					},
				],
				roadmapOverlay: {
					effortWeights: { c1: 1.5 },
					summaryHu: "Régi stratégia",
					triageAdvice: null,
					appliedAt: "2026-06-01T09:00:00.000Z",
				},
			});

			const resetReply = deferred<PlannerSnapshot>();
			const harness = makeFakeFrontendContext({
				call: async (op) => {
					if (op === "get-state") return snap;
					if (op === "reset-strategy-overlay") {
						const nextSnap = makeSnapshot({
							revision: 2,
							courses: snap.state.courses,
						});
						snap = nextSnap;
						// Backend emits state-changed BEFORE RPC reply resolves!
						harness.emitNotification("state-changed", { revision: 2 });
						return resetReply.promise;
					}
					if (op === "delete-course-source") {
						throw new Error("Lemez írási hiba");
					}
					throw new Error(`Unexpected op: ${op}`);
				},
			});

			const container = new FakeNode("div");
			const mountAbort = new AbortController();
			const unmount = mountPlannerView(harness.ctx, container as unknown as HTMLElement, mountAbort.signal);

			try {
				await flushMicrotasks();

				// Go to Ütemterv and trigger reset-strategy-overlay ("Visszaállítás alapra" button)
				container.findOne((n) => n.getAttribute("data-ep-tab") === "roadmap")!.click();
				const resetBtn = container.findOne((n) => n.tagName === "button" && n.textContent.includes("Visszaállítás alapra"));
				assert.ok(resetBtn, "reset overlay button should be visible");
				resetBtn.click();
				await flushMicrotasks();

				// Resolve RPC AFTER state-changed-triggered refreshState already bumped requestSeq
				resetReply.resolve(snap);
				await flushMicrotasks();
				const infoEl = container.findOne((n) => n.className.includes("ep-banner-info"));
				assert.ok(
					infoEl && infoEl.textContent.includes("AI súlyozás visszaállítva"),
					"runMutation must still return true & show info when state-changed arrived before RPC reply",
				);

				// Now switch to Tantárgyak and attempt failing delete-course-source
				container.findOne((n) => n.getAttribute("data-ep-tab") === "courses")!.click();
				const delSrcBtn = container
					.findAll((n) => n.tagName === "button" && n.textContent === "Törlés")
					.find((b) => b.parentNode?.parentNode?.parentNode?.className.includes("ep-source-row"));
				assert.ok(delSrcBtn, "source delete button should exist");
				delSrcBtn.click();

				const confirmDlg = harness.openDialogs[harness.openDialogs.length - 1]!;
				const confirmDelBtn = confirmDlg.container.findOne((n) => n.tagName === "button" && n.textContent === "Törlés");
				assert.ok(confirmDelBtn);
				confirmDelBtn.click();
				await flushMicrotasks();

				const errBanner = container.findOne((n) => n.className.includes("ep-banner-error"));
				assert.ok(errBanner && errBanner.fullText.includes("Lemez írási hiba"));
				const infoAfterFail = container.findOne((n) => n.className.includes("ep-banner-info"));
				assert.equal(
					infoAfterFail?.textContent.includes("Forrás törölve") ?? false,
					false,
					"failed delete-course-source must NOT flash 'Forrás törölve' info banner",
				);
			} finally {
				unmount();
			}
		});
	});

	it("EP-7: tool-card rejects stale loadProposal regression from applied -> pending and locks controls while practiceBusy", async () => {
		await withFakeDom(async () => {
			const pendingProposal: TopicProgressProposal = {
				id: "prop_ep7",
				status: "pending",
				chatId: "chat-1",
				toolCallId: "tc-1",
				topicId: "t1",
				courseId: "c1",
				topicTitleSnapshot: "Határértékek",
				courseNameSnapshot: "Analízis",
				beforeStatus: "in_progress",
				beforeConfidence: 3,
				proposedStatus: "understood",
				proposedConfidence: 8,
				noteAppend: "Jó volt",
				reason: "Sikeres levezetés",
				linkCurrentSession: true,
				coldCheckOutcome: "structural_error",
				practiceFocus: "Epsilon-delta feladatok",
				createdAt: "2026-06-01T10:00:00.000Z",
				updatedAt: "2026-06-01T10:00:00.000Z",
			};
			const appliedProposal: TopicProgressProposal = {
				...pendingProposal,
				status: "applied",
				appliedStatus: "understood",
				appliedConfidence: 8,
			};

			// Sub-test 7a: stale loadProposal cannot regress terminal applied -> pending
			const staleLoad = deferred<unknown>();
			let getPropCalls = 0;
			const h1 = makeFakeFrontendContext({
				call: async (op) => {
					if (op === "get-progress-proposal") {
						getPropCalls += 1;
						if (getPropCalls === 1) {
							return { proposal: pendingProposal, topicExists: true, currentTopic: null, courseColor: "#3b82f6" };
						}
						return staleLoad.promise;
					}
					if (op === "apply-progress-proposal") {
						return { proposal: appliedProposal, snapshot: makeSnapshot({ revision: 2 }) };
					}
					throw new Error(`Unexpected op: ${op}`);
				},
			});
			registerExamPlannerToolRenderers(h1.ctx);
			const c1 = new FakeNode("div");
			const s1 = new AbortController();
			const dispose1 = h1.getToolRenderer()!(c1 as unknown as HTMLElement, {
				toolName: "exam_planner_propose_progress",
				toolCallId: "tc-1",
				state: "output-available",
				result: { details: { proposalId: "prop_ep7", topicId: "t1", courseId: "c1" } },
				signal: s1.signal,
			} as unknown as PluginToolRenderProps);

			try {
				await flushMicrotasks();
				assert.ok(c1.fullText.includes("Jóváhagyásra vár"));

				// Trigger background state-changed -> starts deferred get-progress-proposal #2
				h1.emitNotification("state-changed", { revision: 2 });
				assert.equal(getPropCalls, 2);

				// User clicks Approve before #2 resolves
				const approveBtn = c1.findOne((n) => n.tagName === "button" && n.textContent === "Jóváhagyás");
				assert.ok(approveBtn);
				approveBtn.click();
				await flushMicrotasks();
				assert.ok(c1.fullText.includes("Jóváhagyva"));

				// Now stale #2 resolves with status: "pending" -> MUST be ignored!
				staleLoad.resolve({
					proposal: pendingProposal,
					topicExists: true,
					currentTopic: null,
					courseColor: "#3b82f6",
				});
				await flushMicrotasks();
				assert.ok(c1.fullText.includes("Jóváhagyva"), "terminal applied state must never regress to pending");
				assert.equal(c1.fullText.includes("Jóváhagyásra vár"), false);
			} finally {
				dispose1();
				s1.abort();
			}

			// Sub-test 7b: practiceBusy locks Approve, Dismiss, select, and textarea
			const applyGate = deferred<unknown>();
			let applyCalls = 0;
			let dismissCalls = 0;
			const h2 = makeFakeFrontendContext({
				call: async (op) => {
					if (op === "get-progress-proposal") {
						return { proposal: pendingProposal, topicExists: true, currentTopic: null, courseColor: "#3b82f6" };
					}
					if (op === "apply-progress-proposal") {
						applyCalls += 1;
						return applyGate.promise;
					}
					if (op === "dismiss-progress-proposal") {
						dismissCalls += 1;
						return { proposal: { ...pendingProposal, status: "dismissed" }, snapshot: makeSnapshot({ revision: 2 }) };
					}
					if (op === "prepare-smart-practice-launch") {
						return { prompt: "Go", title: "Practice", topicId: "t1", sessionId: "s-prac" };
					}
					throw new Error(`Unexpected op: ${op}`);
				},
			});
			registerExamPlannerToolRenderers(h2.ctx);
			const c2 = new FakeNode("div");
			const s2 = new AbortController();
			const dispose2 = h2.getToolRenderer()!(c2 as unknown as HTMLElement, {
				toolName: "exam_planner_propose_progress",
				toolCallId: "tc-2",
				state: "output-available",
				result: { details: { proposalId: "prop_ep7", topicId: "t1", courseId: "c1", practiceFocus: "Epsilon-delta" } },
				signal: s2.signal,
			} as unknown as PluginToolRenderProps);

			try {
				await flushMicrotasks();
				const practiceBtn = c2.findOne((n) => n.tagName === "button" && n.textContent.includes("Célzott Gyakorlás"));
				assert.ok(practiceBtn);
				practiceBtn.click();
				await flushMicrotasks();

				const approveBtn = c2.findOne((n) => n.tagName === "button" && n.textContent === "Jóváhagyás");
				const dismissBtn = c2.findOne((n) => n.tagName === "button" && n.textContent === "Elvetés");
				const selectEl = c2.findOne((n) => n.tagName === "select");
				const textareaEl = c2.findOne((n) => n.tagName === "textarea");
				assert.equal(approveBtn?.disabled, true, "Approve must be disabled while practiceBusy");
				assert.equal(dismissBtn?.disabled, true, "Dismiss must be disabled while practiceBusy");
				assert.equal(selectEl?.disabled, true, "status select must be disabled while practiceBusy");
				assert.equal(textareaEl?.disabled, true, "note textarea must be disabled while practiceBusy");

				approveBtn?.click();
				dismissBtn?.click();
				assert.equal(applyCalls, 1, "Approve click while practiceBusy must not double-apply");
				assert.equal(dismissCalls, 0, "Dismiss click while practiceBusy must not race apply");

				applyGate.resolve({ proposal: appliedProposal, snapshot: makeSnapshot({ revision: 2 }) });
				await flushMicrotasks();
			} finally {
				dispose2();
				s2.abort();
			}
		});
	});

	it("EP-8: handleToggleCourseSprint updates confirmedPaceByCourse on toggle #1 so failure of toggle #2 rolls back to sprint (not normal)", async () => {
		await withFakeDom(async () => {
			const snap = makeSnapshot({ revision: 1 });
			const paceGate1 = deferred<PlannerSnapshot>();
			const paceGate2 = deferred<PlannerSnapshot>();
			let paceCall = 0;

			const harness = makeFakeFrontendContext({
				call: async (op) => {
					if (op === "get-state") return snap;
					if (op === "set-course-learning-pace") {
						paceCall += 1;
						return paceCall === 1 ? paceGate1.promise : paceGate2.promise;
					}
					throw new Error(`Unexpected op: ${op}`);
				},
			});

			const container = new FakeNode("div");
			const mountAbort = new AbortController();
			const unmount = mountPlannerView(harness.ctx, container as unknown as HTMLElement, mountAbort.signal);

			try {
				await flushMicrotasks();
				container.findOne((n) => n.getAttribute("data-ep-tab") === "courses")!.click();

				const sprintBtn = container.findOne((n) => n.getAttribute("data-ep-sprint-toggle") === "c1");
				assert.ok(sprintBtn, "course sprint toggle button must exist");
				assert.equal(sprintBtn.getAttribute("aria-pressed"), "false");

				// Rapid double toggle: normal -> sprint (#1), then sprint -> normal (#2) while #1 is in flight
				sprintBtn.click();
				assert.equal(sprintBtn.getAttribute("aria-pressed"), "true");
				sprintBtn.click();
				assert.equal(sprintBtn.getAttribute("aria-pressed"), "false");

				// #1 succeeds on backend -> backend now holds "sprint"
				const sprintCourse: Course = { ...snap.state.courses[0]!, learningPace: "sprint" };
				paceGate1.resolve(makeSnapshot({ revision: 2, courses: [sprintCourse] }));
				await flushMicrotasks();

				// #2 fails on backend -> UI MUST roll back to confirmed "sprint" (aria-pressed="true"), NOT stale "normal"
				paceGate2.reject(new Error("Write failed"));
				await flushMicrotasks();

				const sprintBtnAfter = container.findOne((n) => n.getAttribute("data-ep-sprint-toggle") === "c1");
				assert.ok(sprintBtnAfter);
				assert.equal(
					sprintBtnAfter.getAttribute("aria-pressed"),
					"true",
					"rollback after toggle #2 failure must restore confirmed toggle #1 sprint state",
				);
			} finally {
				unmount();
			}
		});
	});

	it("EP-9: SessionTelemetryCache rehydrates and fires onHydrated when dayStartHour changes mid-hydration", async () => {
		const dir = makeTempDir("ep-ep9-");
		let hydratedEvents = 0;
		const cache = new SessionTelemetryCache(dir, {
			onHydrated: () => {
				hydratedEvents += 1;
			},
		});

		const sessions: ChatListItem[] = [
			{
				id: "chat-a",
				title: "Session A",
				kind: "teach",
				createdAt: "2026-06-01T05:00:00.000Z",
				updatedAt: "2026-06-01T05:30:00.000Z",
				messageCount: 2,
			} as unknown as ChatListItem,
		];
		const record = {
			id: "chat-a",
			title: "Session A",
			kind: "teach",
			createdAt: "2026-06-01T05:00:00.000Z",
			updatedAt: "2026-06-01T05:30:00.000Z",
			messages: [
				{ role: "user", content: "Első kérdés", timestamp: Date.parse("2026-06-01T05:05:00.000Z") },
				{ role: "assistant", content: "Válasz", timestamp: Date.parse("2026-06-01T05:10:00.000Z") },
			],
		} as unknown as ChatRecord;
		const relevant = new Set(["chat-a"]);

		try {
			// Start hydration for dayStartHour=4
			const snap1 = cache.getSnapshot(sessions, relevant, () => record, "2026-06-01", 4);
			assert.equal(snap1.hydrating, true);

			// Immediately change dayStartHour 4 -> 6 BEFORE worker #1 finishes its setImmediate tick
			const snap2 = cache.getSnapshot(sessions, relevant, () => record, "2026-06-01", 6);
			assert.equal(snap2.hydrating, true);

			// Wait for full hydration chain (worker #1 exits on mismatch -> finally launches pendingRehydrate for hour 6)
			await cache.waitForHydration();

			assert.equal(hydratedEvents, 1, "onHydrated must fire after rehydration completes for new dayStartHour");
			const snap3 = cache.getSnapshot(sessions, relevant, () => record, "2026-06-01", 6);
			assert.equal(snap3.hydrating, false, "cache must not remain stranded in hydrating: true");
			assert.equal(snap3.missingCount, 0);
			assert.ok(snap3.entries.has("chat-a"), "chat-a must be hydrated for dayStartHour=6");

			// Changing dayStartHour with 0 missing entries still clears entries and flushes updated dayStartHour to disk
			cache.flushSync();
			const snap4 = cache.getSnapshot([], new Set(), () => null, "2026-06-01", 8);
			assert.equal(snap4.entries.size, 0);
			cache.flushSync();
			const persisted = JSON.parse(fs.readFileSync(cache.cachePath, "utf8")) as {
				dayStartHour: number;
				entries: Record<string, unknown>;
			};
			assert.equal(persisted.dayStartHour, 8);
			assert.deepEqual(persisted.entries, {});
		} finally {
			cache.dispose();
		}
	});

	it("EP-10: question-bank-view preserves toMarkdown across inner re-render and enforces synchronous busy guards on create/import/delete/confirm", async () => {
		await withFakeDom(async () => {
			const qBankLoadGate = deferred<{ containerId: string; styleProfile: string; questions: Array<Record<string, unknown>> }>();
			const toMdGate = deferred<{ markdown: string }>();
			const saveManualGate = deferred<PlannerSnapshot>();
			const importGate = deferred<PlannerSnapshot>();
			const deleteQGate = deferred<PlannerSnapshot>();
			const deleteTopicGate = deferred<PlannerSnapshot>();

			let capturedToMdSignal: AbortSignal | undefined;
			let saveCalls = 0;
			let importCalls = 0;
			let deleteQCalls = 0;
			let deleteSrcCalls = 0;

			const snap = makeSnapshot({
				revision: 1,
				courses: [
					{
						id: "c1",
						name: "Földrajz",
						color: "#10b981",
						examDate: "2027-06-20",
						bufferDays: 2,
						dailyTarget: 0,
						sources: [
							{
								id: "src_1",
								title: "Éghajlattan.md",
								relPath: "sources/c1/src_1.md",
								indexRelPath: "sources/c1/src_1.index.json",
								kind: "md",
								sha256: "b".repeat(64),
								indexed: true,
								sectionCount: 1,
								addedAt: "2026-06-01T08:00:00.000Z",
							},
						],
						createdAt: "2026-06-01T08:00:00.000Z",
						updatedAt: "2026-06-01T08:00:00.000Z",
					},
				],
			});

			const harness = makeFakeFrontendContext({
				toMarkdown: async (_file, opts) => {
					capturedToMdSignal = opts?.signal;
					return toMdGate.promise;
				},
				call: async (op) => {
					if (op === "get-state") return snap;
					if (op === "get-question-bank") return qBankLoadGate.promise;
					if (op === "save-exam-questions") {
						saveCalls += 1;
						return saveManualGate.promise;
					}
					if (op === "import-question-bank") {
						importCalls += 1;
						return importGate.promise;
					}
					if (op === "delete-exam-question") {
						deleteQCalls += 1;
						return deleteQGate.promise;
					}
					if (op === "delete-course-source") {
						deleteSrcCalls += 1;
						return deleteTopicGate.promise;
					}
					throw new Error(`Unexpected op: ${op}`);
				},
			});

			const panelAbort = new AbortController();
			const panel = renderQuestionBankPanel(harness.ctx, "c1", "Földrajz", [], panelAbort.signal, {
				onSnapshotUpdated: () => undefined,
				onError: () => undefined,
			}) as unknown as FakeNode;

			try {
				// Start file toMarkdown WHILE initial loadQuestions() is still pending
				const fileInput = panel.findOne((n) => n.tagName === "input" && n.getAttribute("type") === "file");
				assert.ok(fileInput);
				fileInput.files = [{ name: "exam2025.pdf", size: 128 } as unknown as File];
				fileInput.dispatch("change");
				assert.ok(capturedToMdSignal);
				assert.equal(capturedToMdSignal!.aborted, false);

				// Initial loadQuestions resolves -> triggers renderInner() -> aborts innerAbort!
				qBankLoadGate.resolve({
					containerId: "c1",
					styleProfile: "",
					questions: [
						{
							id: "q_del_1",
							containerId: "c1",
							targetKey: null,
							text: "Mi a passzátszél kialakulásának oka?",
							questionType: "elmélet",
							difficulty: "medium",
							sourceName: null,
							createdAt: "2026-06-01T08:00:00.000Z",
						},
					],
				});
				await flushMicrotasks();

				assert.equal(
					capturedToMdSignal!.aborted,
					false,
					"toMarkdown must bind to panel signal so inner re-render never aborts it",
				);

				toMdGate.resolve({ markdown: "Kinyert vizsgasor szöveg" });
				await flushMicrotasks();
				const paperArea = panel.findOne((n) => n.tagName === "textarea");
				assert.equal(paperArea?.value, "Kinyert vizsgasor szöveg");

				// Double-click Manual Question Save -> strictly 1 RPC
				panel.findOne((n) => n.tagName === "button" && n.textContent.includes("Kézi kérdés"))!.click();
				const manualDlg = harness.openDialogs[harness.openDialogs.length - 1]!;
				const manualText = manualDlg.container.findOne((n) => n.tagName === "textarea")!;
				manualText.value = "Mi az ózonpajzs szerepe?";
				const manualSaveBtn = manualDlg.container.findOne((n) => n.tagName === "button" && n.textContent === "Mentés")!;
				manualSaveBtn.click();
				manualSaveBtn.click();
				assert.equal(saveCalls, 1, "rapid double-click on manual question Save must issue only 1 RPC");
				saveManualGate.resolve(snap);
				await flushMicrotasks();

				// Double-click Import -> strictly 1 RPC
				panel.findOne((n) => n.tagName === "button" && n.textContent.includes("Import"))!.click();
				const impDlg = harness.openDialogs[harness.openDialogs.length - 1]!;
				const impBtn = impDlg.container.findOne((n) => n.tagName === "button" && n.textContent.includes("Importálás"))!;
				impBtn.click();
				impBtn.click();
				assert.equal(importCalls, 1, "rapid double-click on Import must issue only 1 RPC");
				importGate.resolve(snap);
				await flushMicrotasks();

				// Double-click Question Delete -> strictly 1 RPC
				const qDelBtn = panel.findOne((n) => n.tagName === "button" && n.textContent === "Törlés")!;
				qDelBtn.click();
				qDelBtn.click();
				assert.equal(deleteQCalls, 1, "rapid double-click on question delete must issue only 1 RPC");
				deleteQGate.resolve(snap);
				await flushMicrotasks();

				// Double-click openConfirmDeleteDialog in view.ts -> strictly 1 RPC
				const viewContainer = new FakeNode("div");
				const viewAbort = new AbortController();
				const unmountView = mountPlannerView(harness.ctx, viewContainer as unknown as HTMLElement, viewAbort.signal);
				try {
					await flushMicrotasks();
					viewContainer.findOne((n) => n.getAttribute("data-ep-tab") === "courses")!.click();
					const srcDelBtn = viewContainer.findOne((n) => n.tagName === "button" && n.textContent === "Törlés")!;
					srcDelBtn.click();
					const confirmDlg = harness.openDialogs[harness.openDialogs.length - 1]!;
					const confirmBtn = confirmDlg.container.findOne((n) => n.tagName === "button" && n.textContent === "Törlés")!;
					confirmBtn.click();
					confirmBtn.click();
					assert.equal(deleteSrcCalls, 1, "rapid double-click on openConfirmDeleteDialog must issue only 1 RPC");
					deleteTopicGate.resolve(snap);
					await flushMicrotasks();
				} finally {
					unmountView();
				}
			} finally {
				panelAbort.abort();
			}
		});
	});

	it("EP-11: settings.ts monotonic loadSeq & lastRevision prevent stale loadModels or out-of-order saves from reverting settings", async () => {
		await withFakeDom(async () => {
			const staleLoadGate = deferred<PlannerSnapshot>();
			const slowPracticeSave = deferred<PlannerSnapshot>();
			let getStateCalls = 0;

			const makeSettingsSnap = (rev: number, dailyPracticeCap: number, autoStatusOnLaunch: boolean): PlannerSnapshot => ({
				...makeSnapshot({ revision: rev }),
				practiceSettings: { ...DEFAULT_PRACTICE_SETTINGS, dailyPracticeCap },
				aiSettings: { ...DEFAULT_AI_SETTINGS, autoStatusOnLaunch },
			});

			const harness = makeFakeFrontendContext({
				call: async (op, input) => {
					if (op === "list-ai-models") {
						return {
							models: [],
							effectiveDefault: null,
							aiSettings: { ...DEFAULT_AI_SETTINGS, autoStatusOnLaunch: false },
						};
					}
					if (op === "get-state") {
						getStateCalls += 1;
						if (getStateCalls === 1) return makeSettingsSnap(1, 2, false);
						return staleLoadGate.promise;
					}
					if (op === "save-practice-settings") {
						const cap = (input as { dailyPracticeCap?: number }).dailyPracticeCap ?? 2;
						if (cap === 1) return slowPracticeSave.promise;
						return makeSettingsSnap(2, cap, false);
					}
					if (op === "save-ai-settings") {
						return makeSettingsSnap(4, 1, true);
					}
					throw new Error(`Unexpected op: ${op}`);
				},
			});

			const unreg = registerExamPlannerSettings(harness.ctx);
			const container = new FakeNode("div");
			const sAbort = new AbortController();
			const unmount = harness.getSettingsMount()!(container as unknown as HTMLElement, sAbort.signal);

			try {
				await flushMicrotasks();
				const getRow = (key: string) =>
					harness.getLatestSettingsSchema()?.rows.find((r) => r.key === key);

				assert.equal(getRow("dailyPracticeCap")?.value, 2);

				// Trigger state-changed -> starts slow loadModels() #2 (will return old rev 1, cap=2)
				harness.emitNotification("state-changed", { revision: 1 });
				assert.equal(getStateCalls, 2);

				// User changes dailyPracticeCap to 4 -> resolves immediately with rev 2
				const capRow1 = getRow("dailyPracticeCap") as { onChange: (v: number) => Promise<void> };
				await capRow1.onChange(4);
				assert.equal(getRow("dailyPracticeCap")?.value, 4);

				// Now stale loadModels() #2 resolves with rev 1, cap=2 -> MUST NOT revert to 2!
				staleLoadGate.resolve(makeSettingsSnap(1, 2, false));
				await flushMicrotasks();
				assert.equal(
					getRow("dailyPracticeCap")?.value,
					4,
					"stale loadModels must not revert saved dailyPracticeCap",
				);

				// Overlapping saves: savePracticePatch (rev 3, auto=false) vs savePatch (rev 4, auto=true) resolving first
				const capRow2 = getRow("dailyPracticeCap") as { onChange: (v: number) => Promise<void> };
				const autoRow = getRow("autoStatusOnLaunch") as { onChange: (v: boolean) => Promise<void> };
				const pSlow = capRow2.onChange(1);
				await autoRow.onChange(true);
				assert.equal(getRow("autoStatusOnLaunch")?.value, true);

				// Slow earlier save resolves with older rev 3 (auto=false) -> MUST NOT clobber rev 4!
				slowPracticeSave.resolve(makeSettingsSnap(3, 1, false));
				await pSlow;
				assert.equal(
					getRow("autoStatusOnLaunch")?.value,
					true,
					"out-of-order older revision save must not clobber newer settings",
				);
			} finally {
				unmount();
				sAbort.abort();
				unreg();
			}
		});
	});

	it("EP-12: ctx.cleanup disposes ExamBundleService and BundleUploadManager, deleting active .bundle-uploads/*.part files", async () => {
		const dir = makeTempDir("ep-ep12-");
		const h = makeBackendHarness({ dataDirectory: dir });
		try {
			const payload = Buffer.from("incomplete-zip-upload-bytes-for-ep12", "utf8");
			const begin = await h.call<{ uploadId: string }>("bundle-import-begin", {
				totalBytes: payload.length + 100,
				sha256: sha256(payload),
				mode: "merge",
			});
			await h.call("bundle-import-chunk", {
				uploadId: begin.uploadId,
				seq: 0,
				base64: payload.toString("base64"),
			});

			const uploadDir = path.join(dir, ".bundle-uploads");
			const partFilesBefore = fs.readdirSync(uploadDir).filter((f) => f.endsWith(".part"));
			assert.equal(partFilesBefore.length, 1, "active .part staging file must exist before cleanup");

			// Simulate host invoking ctx.cleanup hooks on reload/unload
			assert.ok(h.cleanups.length >= 1, "backend must register cleanup callback in ctx.cleanup");
			for (const fn of h.cleanups) fn();

			const partFilesAfter = fs.readdirSync(uploadDir).filter((f) => f.endsWith(".part"));
			assert.equal(
				partFilesAfter.length,
				0,
				"BundleUploadManager.dispose() via ctx.cleanup must remove active .part files immediately",
			);
		} finally {
			h.dispose();
		}
	});
});
