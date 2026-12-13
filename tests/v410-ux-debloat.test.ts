import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { PluginBackendContext, PluginFrontendContext } from "learnharness-plugin-api";
import { simulateMultiExamRoadmap, type RoadmapExamInput } from "../src/adaptive-roadmap.ts";
import { activate } from "../src/backend.ts";
import { formatCourseLearningProfileLine } from "../src/planner.ts";
import {
	buildTimelineGeometry,
	collectStrategyWeightChanges,
	deriveStrategyVerdict,
	formatEtaImpactDelta,
	formatModelDisplayLabel,
	renderRoadmapView,
} from "../src/roadmap-view.ts";
import { computeUserPaceCalibration } from "../src/session-telemetry.ts";
import { renderTodayView } from "../src/today-view.ts";
import type {
	AvailableSessionSummary,
	Course,
	EffortWeightProposal,
	ExamEtaDiffRow,
	MomentumSnapshot,
	PlannerSnapshot,
	RoadmapTopicItem,
	StrategyPlanPreview,
	Topic,
} from "../src/types.ts";
import { normalizeSearchText, SVG_XMLNS } from "../src/ui-helpers.ts";
import { groupAndFilterTopicSessions, mountPlannerView } from "../src/view.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

const tempDirs: string[] = [];
function makeTempDir(prefix = "ep-v410-"): string {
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

// ---------------------------------------------------------------------------
// Minimal but high-fidelity DOM test harness (supports capture, SVG spy, Node,
// closest, contains, focus, dataset, classList, querySelectorAll, Event)
// ---------------------------------------------------------------------------

interface ListenerRec {
	fn: (ev: FakeEvent) => void;
	capture: boolean;
}

class FakeEvent {
	type: string;
	target: FakeEl | null = null;
	currentTarget: FakeEl | FakeWindow | FakeDoc | null = null;
	key = "";
	ctrlKey = false;
	metaKey = false;
	defaultPrevented = false;
	propagationStopped = false;
	immediateStopped = false;

	constructor(type: string, init: Partial<{ key: string; ctrlKey: boolean; metaKey: boolean; target: FakeEl | null }> = {}) {
		this.type = type;
		if (init.key !== undefined) this.key = init.key;
		if (init.ctrlKey !== undefined) this.ctrlKey = init.ctrlKey;
		if (init.metaKey !== undefined) this.metaKey = init.metaKey;
		if (init.target !== undefined) this.target = init.target;
	}
	preventDefault(): void {
		this.defaultPrevented = true;
	}
	stopPropagation(): void {
		this.propagationStopped = true;
	}
	stopImmediatePropagation(): void {
		this.immediateStopped = true;
		this.propagationStopped = true;
	}
}

class FakeEl {
	tagName: string;
	namespaceURI: string | null;
	private _className = "";
	textContent = "";
	title = "";
	value = "";
	checked = false;
	disabled = false;
	hidden = false;
	open = false;
	selected = false;
	scrollTop = 0;
	selectionStart: number | null = 0;
	selectionEnd: number | null = 0;
	style: Record<string, string> = {};
	attrs = new Map<string, string>();
	children: FakeEl[] = [];
	parentNode: FakeEl | null = null;
	listeners = new Map<string, ListenerRec[]>();
	onSvgClassNameWrite?: (tag: string, val: string) => void;
	onFocus?: (el: FakeEl) => void;

	constructor(tagName: string, ns: string | null = null) {
		this.tagName = ns ? tagName : tagName.toLowerCase();
		this.namespaceURI = ns;
	}

	get className(): string {
		return this._className;
	}
	set className(val: string) {
		if (this.namespaceURI === SVG_XMLNS) {
			this.onSvgClassNameWrite?.(this.tagName, val);
		}
		this._className = String(val ?? "");
		this.attrs.set("class", this._className);
	}

	get dataset(): Record<string, string> {
		const self = this;
		return new Proxy(
			{},
			{
				get(_t, prop: string) {
					const attr = "data-" + prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
					return self.attrs.get(attr);
				},
				set(_t, prop: string, val: string) {
					const attr = "data-" + prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
					self.attrs.set(attr, String(val));
					return true;
				},
				deleteProperty(_t, prop: string) {
					const attr = "data-" + prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
					self.attrs.delete(attr);
					return true;
				},
			},
		);
	}

	get classList() {
		const self = this;
		const tokens = () => self._className.split(/\s+/).filter(Boolean);
		return {
			add(...cls: string[]) {
				const set = new Set(tokens());
				for (const c of cls) if (c) set.add(c);
				self._className = [...set].join(" ");
				self.attrs.set("class", self._className);
			},
			remove(...cls: string[]) {
				const set = new Set(tokens());
				for (const c of cls) set.delete(c);
				self._className = [...set].join(" ");
				self.attrs.set("class", self._className);
			},
			contains(c: string) {
				return tokens().includes(c);
			},
			toggle(c: string, force?: boolean) {
				const has = tokens().includes(c);
				const shouldAdd = force === undefined ? !has : force;
				if (shouldAdd) this.add(c);
				else this.remove(c);
				return shouldAdd;
			},
		};
	}

	setAttribute(k: string, v: string): void {
		const val = String(v);
		this.attrs.set(k, val);
		if (k === "class") {
			this._className = val;
		} else if (k === "value") {
			this.value = val;
		} else if (k === "title") {
			this.title = val;
		}
	}
	getAttribute(k: string): string | null {
		if (k === "class") return this._className || this.attrs.get("class") || null;
		return this.attrs.get(k) ?? null;
	}
	removeAttribute(k: string): void {
		this.attrs.delete(k);
		if (k === "class") this._className = "";
	}
	hasAttribute(k: string): boolean {
		return this.attrs.has(k);
	}

	appendChild(child: FakeEl): FakeEl {
		if (child.parentNode) child.remove();
		child.parentNode = this;
		this.children.push(child);
		return child;
	}
	append(...nodes: Array<FakeEl | string>): void {
		for (const n of nodes) {
			if (typeof n === "string") {
				const t = new FakeEl("#text");
				t.textContent = n;
				this.appendChild(t);
			} else {
				this.appendChild(n);
			}
		}
	}
	replaceChildren(...nodes: FakeEl[]): void {
		for (const c of this.children) c.parentNode = null;
		this.children = [];
		for (const n of nodes) this.appendChild(n);
	}
	remove(): void {
		if (!this.parentNode) return;
		const idx = this.parentNode.children.indexOf(this);
		if (idx >= 0) this.parentNode.children.splice(idx, 1);
		this.parentNode = null;
	}
	contains(node: FakeEl | null): boolean {
		let cur: FakeEl | null = node;
		while (cur) {
			if (cur === this) return true;
			cur = cur.parentNode;
		}
		return false;
	}
	matches(selector: string): boolean {
		const sel = selector.trim();
		if (sel === "[inert]") return this.hasAttribute("inert");
		if (sel === "[data-plugin-ui-dialog]") return this.hasAttribute("data-plugin-ui-dialog");
		if (sel === "[data-interaction-popup-host]") return this.hasAttribute("data-interaction-popup-host");
		const tagAttr = /^([a-z0-9_-]+)?\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i.exec(sel);
		if (tagAttr) {
			const [, tag, attr, val] = tagAttr;
			if (tag && this.tagName.toLowerCase() !== tag.toLowerCase()) return false;
			if (!attr) return false;
			if (val !== undefined) return this.getAttribute(attr) === val;
			return this.hasAttribute(attr);
		}
		if (sel.startsWith(".")) {
			return this.classList.contains(sel.slice(1));
		}
		return this.tagName.toLowerCase() === sel.toLowerCase();
	}
	closest(selector: string): FakeEl | null {
		let cur: FakeEl | null = this;
		while (cur) {
			if (cur.matches(selector)) return cur;
			cur = cur.parentNode;
		}
		return null;
	}
	querySelectorAll(selector: string): FakeEl[] {
		const out: FakeEl[] = [];
		const walk = (n: FakeEl) => {
			for (const c of n.children) {
				if (c.matches(selector)) out.push(c);
				walk(c);
			}
		};
		walk(this);
		return out;
	}
	querySelector(selector: string): FakeEl | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}
	focus(): void {
		this.onFocus?.(this);
	}
	select(): void {
		// no-op
	}
	setSelectionRange(start: number | null, end: number | null): void {
		this.selectionStart = start;
		this.selectionEnd = end;
	}
	getBoundingClientRect() {
		return { left: 100, top: 100, right: 200, bottom: 132, width: 100, height: 32 };
	}

	addEventListener(
		type: string,
		fn: (ev: FakeEvent) => void,
		opts?: boolean | { capture?: boolean; signal?: AbortSignal; once?: boolean },
	): void {
		const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
		const signal = typeof opts === "object" ? opts?.signal : undefined;
		if (signal?.aborted) return;
		const list = this.listeners.get(type) ?? [];
		const rec: ListenerRec = { fn, capture };
		list.push(rec);
		this.listeners.set(type, list);
		if (signal) {
			signal.addEventListener(
				"abort",
				() => {
					const arr = this.listeners.get(type);
					if (!arr) return;
					const i = arr.indexOf(rec);
					if (i >= 0) arr.splice(i, 1);
				},
				{ once: true },
			);
		}
	}
	removeEventListener(type: string, fn: (ev: FakeEvent) => void, opts?: boolean | { capture?: boolean }): void {
		const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
		const arr = this.listeners.get(type);
		if (!arr) return;
		const i = arr.findIndex((r) => r.fn === fn && r.capture === capture);
		if (i >= 0) arr.splice(i, 1);
	}
	dispatchEvent(ev: FakeEvent): boolean {
		ev.target = ev.target ?? this;
		const chain: FakeEl[] = [];
		let cur: FakeEl | null = this;
		while (cur) {
			chain.unshift(cur);
			cur = cur.parentNode;
		}
		// Capture phase
		for (const node of chain) {
			if (ev.propagationStopped) break;
			ev.currentTarget = node;
			for (const rec of [...(node.listeners.get(ev.type) ?? [])]) {
				if (!rec.capture) continue;
				rec.fn(ev);
				if (ev.immediateStopped) break;
			}
		}
		// Bubble phase
		for (let i = chain.length - 1; i >= 0; i -= 1) {
			if (ev.propagationStopped) break;
			const node = chain[i]!;
			ev.currentTarget = node;
			for (const rec of [...(node.listeners.get(ev.type) ?? [])]) {
				if (rec.capture) continue;
				rec.fn(ev);
				if (ev.immediateStopped) break;
			}
		}
		return !ev.defaultPrevented;
	}
	click(): void {
		if (this.disabled) return;
		this.dispatchEvent(new FakeEvent("click", { target: this }));
	}
	get fullText(): string {
		const parts: string[] = [];
		if (this.textContent) parts.push(this.textContent);
		for (const c of this.children) {
			const t = c.fullText;
			if (t) parts.push(t);
		}
		return parts.join(" ");
	}
	findAll(pred: (n: FakeEl) => boolean): FakeEl[] {
		const out: FakeEl[] = [];
		if (pred(this)) out.push(this);
		for (const c of this.children) out.push(...c.findAll(pred));
		return out;
	}
	findFirst(pred: (n: FakeEl) => boolean): FakeEl | null {
		return this.findAll(pred)[0] ?? null;
	}
}

class FakeWindow {
	innerWidth = 1200;
	innerHeight = 900;
	listeners = new Map<string, ListenerRec[]>();

	addEventListener(
		type: string,
		fn: (ev: FakeEvent) => void,
		opts?: boolean | { capture?: boolean; signal?: AbortSignal },
	): void {
		const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
		const signal = typeof opts === "object" ? opts?.signal : undefined;
		if (signal?.aborted) return;
		const list = this.listeners.get(type) ?? [];
		const rec: ListenerRec = { fn, capture };
		list.push(rec);
		this.listeners.set(type, list);
		if (signal) {
			signal.addEventListener(
				"abort",
				() => {
					const arr = this.listeners.get(type);
					if (!arr) return;
					const i = arr.indexOf(rec);
					if (i >= 0) arr.splice(i, 1);
				},
				{ once: true },
			);
		}
	}
	removeEventListener(type: string, fn: (ev: FakeEvent) => void, opts?: boolean | { capture?: boolean }): void {
		const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
		const arr = this.listeners.get(type);
		if (!arr) return;
		const i = arr.findIndex((r) => r.fn === fn && r.capture === capture);
		if (i >= 0) arr.splice(i, 1);
	}
	dispatchEvent(ev: FakeEvent): boolean {
		for (const rec of [...(this.listeners.get(ev.type) ?? [])]) {
			if (!rec.capture) continue;
			ev.currentTarget = this;
			rec.fn(ev);
			if (ev.immediateStopped) return !ev.defaultPrevented;
		}
		if (!ev.propagationStopped && ev.target) {
			ev.target.dispatchEvent(ev);
		}
		if (!ev.propagationStopped) {
			for (const rec of [...(this.listeners.get(ev.type) ?? [])]) {
				if (rec.capture) continue;
				ev.currentTarget = this;
				rec.fn(ev);
				if (ev.immediateStopped) break;
			}
		}
		return !ev.defaultPrevented;
	}
}

class FakeDoc {
	body: FakeEl;
	activeElement: FakeEl | null = null;
	svgClassNameWrites: Array<{ tag: string; val: string }> = [];
	svgNsCreations: string[] = [];
	listeners = new Map<string, ListenerRec[]>();

	constructor() {
		this.body = new FakeEl("body");
	}
	createElement(tag: string): FakeEl {
		const el = new FakeEl(tag, null);
		el.onFocus = (target) => {
			this.activeElement = target;
		};
		return el;
	}
	createElementNS(ns: string, tag: string): FakeEl {
		if (ns === SVG_XMLNS) this.svgNsCreations.push(tag);
		const el = new FakeEl(tag, ns);
		el.onSvgClassNameWrite = (t, val) => {
			this.svgClassNameWrites.push({ tag: t, val });
		};
		el.onFocus = (target) => {
			this.activeElement = target;
		};
		return el;
	}
	createTextNode(text: string): FakeEl {
		const el = new FakeEl("#text");
		el.textContent = text;
		return el;
	}
	addEventListener(
		type: string,
		fn: (ev: FakeEvent) => void,
		opts?: boolean | { capture?: boolean; signal?: AbortSignal },
	): void {
		const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
		const signal = typeof opts === "object" ? opts?.signal : undefined;
		if (signal?.aborted) return;
		const list = this.listeners.get(type) ?? [];
		const rec: ListenerRec = { fn, capture };
		list.push(rec);
		this.listeners.set(type, list);
		if (signal) {
			signal.addEventListener(
				"abort",
				() => {
					const arr = this.listeners.get(type);
					if (!arr) return;
					const i = arr.indexOf(rec);
					if (i >= 0) arr.splice(i, 1);
				},
				{ once: true },
			);
		}
	}
	removeEventListener(type: string, fn: (ev: FakeEvent) => void, opts?: boolean | { capture?: boolean }): void {
		const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
		const arr = this.listeners.get(type);
		if (!arr) return;
		const i = arr.findIndex((r) => r.fn === fn && r.capture === capture);
		if (i >= 0) arr.splice(i, 1);
	}
}

async function withFakeDom<T>(fn: (env: { doc: FakeDoc; win: FakeWindow }) => Promise<T> | T): Promise<T> {
	const g = globalThis as Record<string, unknown>;
	const prevDoc = g.document;
	const prevWin = g.window;
	const prevNode = g.Node;
	const prevHtmlInput = g.HTMLInputElement;
	const doc = new FakeDoc();
	const win = new FakeWindow();
	g.document = doc;
	g.window = win;
	g.Node = FakeEl;
	g.HTMLInputElement = FakeEl;
	try {
		return await fn({ doc, win });
	} finally {
		g.document = prevDoc;
		g.window = prevWin;
		g.Node = prevNode;
		g.HTMLInputElement = prevHtmlInput;
	}
}

// ---------------------------------------------------------------------------
// Backend Harness (real activateExamPlannerBackend)
// ---------------------------------------------------------------------------

function createBackendHarness(opts: { dataDirectory: string; sessions?: AvailableSessionSummary[] }) {
	const handlers = new Map<string, (input: unknown) => unknown>();
	const notifications: Array<{ topic: string; data: unknown }> = [];
	const ac = new AbortController();
	const sessions = opts.sessions ?? [];
	const graph = {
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
	const ctx = {
		pluginId: "exam-planner",
		manifest: {
			apiVersion: 1,
			id: "exam-planner",
			name: "Vizsgatervező",
			version: "4.10.0",
			minAppVersion: "0.7.0",
			main: "main.js",
			backend: "backend.cjs",
		},
		directory: opts.dataDirectory,
		dataDirectory: opts.dataDirectory,
		signal: ac.signal,
		cleanup: () => undefined,
		handle: (op: string, fn: (input: unknown) => unknown) => {
			handlers.set(op, fn);
			return () => handlers.delete(op);
		},
		notify: (topic: string, data: unknown) => {
			notifications.push({ topic, data });
		},
		events: {
			on: () => () => undefined,
			emit: () => undefined,
		},
		registerInstructions: () => () => undefined,
		registerTools: () => () => undefined,
		registerHttpRoute: () => () => undefined,
		learning: {
			directory: path.dirname(opts.dataDirectory),
			listSessions: () =>
				sessions.map((s) => ({
					id: s.id,
					title: s.title,
					kind: s.kind,
					updatedAt: s.updatedAt,
				})),
			getSession: () => null,
			graph: () => graph,
			readGraphFile: () => {
				throw new Error("unused");
			},
		},
		inference: {
			catalog: async () => ({ models: [], defaults: {}, rolePins: {}, slots: {}, providers: [] }),
			complete: async () => {
				throw new Error("unused");
			},
			stream: async function* () {
				throw new Error("unused");
			},
		},
		logger: {
			info: () => undefined,
			warn: () => undefined,
			error: () => undefined,
			debug: () => undefined,
		},
	} as unknown as PluginBackendContext;

	const dispose = activate(ctx);
	return {
		call: async <R>(op: string, input: unknown = {}): Promise<R> => {
			const h = handlers.get(op);
			if (!h) throw new Error(`Missing RPC handler: ${op}`);
			return (await h(input)) as R;
		},
		notifications,
		dispose: () => {
			ac.abort();
			dispose();
		},
	};
}

function makeMockFrontendCtx(opts: {
	getSnapshot: () => PlannerSnapshot;
	onCall?: (op: string, payload: unknown) => Promise<unknown>;
	onOpenDialog?: (dialogOpts: {
		title: string;
		content: (container: HTMLElement, signal: AbortSignal) => void;
	}) => { dispose: () => void };
	onMountKnowledgePicker?: (host: FakeEl, pickerOpts: { value: string[]; onChange: (ids: string[]) => void }) => {
		update: (next: { value: string[] }) => void;
		dispose: () => void;
	};
	onOpenMenu?: (anchor: FakeEl, menuOpts: { label: string; items: Array<{ key: string; label: string; onSelect: () => void }> }) => void;
}) {
	const notifListeners: Array<(ev: { topic: string; data?: unknown }) => void> = [];
	const launchedSessions: string[] = [];
	const ctx = {
		call: async (op: string, payload: unknown) => {
			if (opts.onCall) return await opts.onCall(op, payload);
			if (op === "get-state") return opts.getSnapshot();
			return opts.getSnapshot();
		},
		onNotification: (fn: (ev: { topic: string; data?: unknown }) => void) => {
			notifListeners.push(fn);
			return () => {
				const i = notifListeners.indexOf(fn);
				if (i >= 0) notifListeners.splice(i, 1);
			};
		},
		onResync: () => () => undefined,
		onAppEvent: () => () => undefined,
		app: {
			openSession: (id: string) => {
				launchedSessions.push(id);
			},
			navigate: () => undefined,
			openSettings: () => undefined,
		},
		ui: {
			mountBadge: (el: FakeEl, o: { text: string; color?: string }) => {
				el.textContent = o.text;
				return {
					update: (next: { text?: string }) => {
						if (next.text !== undefined) el.textContent = next.text;
					},
					dispose: () => undefined,
				};
			},
			mountButton: (
				el: FakeEl,
				o: { label: string; variant?: string; disabled?: boolean; title?: string; onClick?: () => void },
				mountOpts?: { signal?: AbortSignal },
			) => {
				const btn = (globalThis.document as unknown as FakeDoc).createElement("button");
				btn.textContent = o.label;
				btn.disabled = Boolean(o.disabled);
				if (o.variant) btn.setAttribute("data-variant", o.variant);
				if (o.title) btn.title = o.title;
				if (o.onClick) {
					btn.addEventListener("click", () => o.onClick?.(), { signal: mountOpts?.signal });
				}
				el.replaceChildren(btn);
				return {
					update: (next: { label?: string; disabled?: boolean; variant?: string }) => {
						if (next.label !== undefined) btn.textContent = next.label;
						if (next.disabled !== undefined) btn.disabled = next.disabled;
						if (next.variant !== undefined) btn.setAttribute("data-variant", next.variant);
					},
					dispose: () => btn.remove(),
				};
			},
			openDialog: (dialogOpts: { title: string; content: (c: HTMLElement, s: AbortSignal) => void }) => {
				if (opts.onOpenDialog) return opts.onOpenDialog(dialogOpts);
				const doc = globalThis.document as unknown as FakeDoc;
				const frame = doc.createElement("div");
				frame.setAttribute("data-plugin-ui-dialog", "");
				const hostClose = doc.createElement("button");
				hostClose.setAttribute("aria-label", "Close dialog");
				const scroll = doc.createElement("div");
				scroll.setAttribute("data-plugin-ui-dialog-scroll", "");
				const inner = doc.createElement("div");
				scroll.appendChild(inner);
				frame.append(hostClose, scroll);
				doc.body.appendChild(frame);
				const dAc = new AbortController();
				const dispose = () => {
					dAc.abort();
					frame.remove();
				};
				hostClose.addEventListener("click", () => dispose(), { signal: dAc.signal });
				dialogOpts.content(inner as unknown as HTMLElement, dAc.signal);
				return { dispose };
			},
			openMenu: (anchor: FakeEl, menuOpts: { label: string; items: Array<{ key: string; label: string; onSelect: () => void }> }) => {
				opts.onOpenMenu?.(anchor, menuOpts);
			},
			mountKnowledgePicker: (host: FakeEl, pickerOpts: { value: string[]; onChange: (ids: string[]) => void }) => {
				if (opts.onMountKnowledgePicker) return opts.onMountKnowledgePicker(host, pickerOpts);
				host.setAttribute("data-ep-kp-mounted", "true");
				return { update: () => undefined, dispose: () => undefined };
			},
		},
	} as unknown as PluginFrontendContext;

	return {
		ctx,
		emitNotification: (topic: string, data?: unknown) => {
			for (const fn of [...notifListeners]) fn({ topic, data });
		},
		launchedSessions,
	};
}

function makeCourseFixture(overrides: Partial<Course> = {}): Course {
	return {
		id: "c-alg",
		name: "Algoritmusok",
		color: "#3b82f6",
		examDate: "2026-06-20",
		bufferDays: 1,
		dailyTarget: 0,
		createdAt: "2026-06-01T10:00:00.000Z",
		updatedAt: "2026-06-01T10:00:00.000Z",
		...overrides,
	};
}

function makeTopicFixture(overrides: Partial<Topic> = {}): Topic {
	return {
		id: "t-1",
		courseId: "c-alg",
		title: "Gráfbejárás",
		status: "not_started",
		confidence: 3,
		notes: "",
		lastReviewedAt: null,
		linkedSessionIds: [],
		linkedNodeIds: [],
		order: 0,
		createdAt: "2026-06-01T10:00:00.000Z",
		updatedAt: "2026-06-01T10:00:00.000Z",
		...overrides,
	};
}

function makeMomentumFixture(overrides: Partial<MomentumSnapshot> = {}): MomentumSnapshot {
	return {
		studyDay: "2026-06-15",
		computedAtMs: Date.now(),
		activeChatId: null,
		paused: false,
		soundEnabled: false,
		pillHidden: false,
		isWarmup: false,
		hasActiveExams: true,
		activeMinutes: 42,
		todayTargetMinutes: 90,
		todayProgressTEU: 0.9,
		todayTargetTEU: 2.0,
		todayProgressPct: 45,
		todayRingPct: 45,
		isOvercharged: false,
		activeVelocity: 0.72,
		baselineVelocity: 1.0,
		requiredExamVelocity: 1.0,
		historicalVelocity: 1.0,
		vsPersonalPct: -28,
		checkAccuracyFactor: 1.0,
		passedChecks: 3,
		totalChecks: 3,
		cleanStreak: 2,
		paceMultiplier: 0.72,
		pacePct: 72,
		tier: { id: "behind", fullLabel: "Lassabb", pillSuffix: "", accent: "#f59e0b", isHighTier: false },
		pillLabel: "0,72×",
		examReadinessPct: 38,
		todayDeltaPct: 4,
		helperFriction: { active: false, minutes: 0, message: null },
		focus: {
			currentFocusBlockMinutes: 25,
			longestFocusBlockMinutes: 32,
			interruptionCount: 2,
			awayMinutes: 6,
		},
		...overrides,
	};
}

function makeRoadmapItems(courseId: string, count: number, overrides: Partial<RoadmapTopicItem> = {}): RoadmapTopicItem[] {
	return Array.from({ length: count }, (_, i) => ({
		targetKey: `topic:${courseId}-t${i + 1}`,
		target: { kind: "topic" as const, topicId: `${courseId}-t${i + 1}` },
		title: `Tétel ${i + 1}`,
		containerId: courseId,
		lifecycle: "unstarted" as const,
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
		...overrides,
	}));
}

// ---------------------------------------------------------------------------
// T1..T11 Comprehensive TDD Suite
// ---------------------------------------------------------------------------

describe("v4.10.0 UX De-Bloat, 1-Click Sprint, Two-Tab Dialogs & 2-Second Strategist Preview", () => {
	it("T1: Unified 60px header, zero global bloat, ArrowLeft/ArrowRight tab switching, zero Tantárgyak banners", async () => {
		const dataDir = makeTempDir();
		const h = createBackendHarness({ dataDirectory: dataDir });
		try {
			await h.call("save-course", {
				name: "Algoritmusok",
				color: "#3b82f6",
				examDate: "2026-06-20",
				todayIso: "2026-06-15",
			});
			const snap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-15" });

			await withFakeDom(async () => {
				const container = (globalThis.document as unknown as FakeDoc).createElement("div");
				const ac = new AbortController();
				const { ctx } = makeMockFrontendCtx({ getSnapshot: () => snap });
				const unmount = mountPlannerView(ctx, container as unknown as HTMLElement, ac.signal);
				try {
					await new Promise((r) => setTimeout(r, 10));

					const headers = container.findAll((n) => n.tagName === "header" && n.classList.contains("ep-header"));
					assert.equal(headers.length, 1, "Single unified .ep-header");
					const header = headers[0]!;
					assert.ok(header.findFirst((n) => n.tagName === "h1" && n.textContent === "Vizsgatervező"));
					const tablist = header.findFirst((n) => n.tagName === "nav" && n.getAttribute("role") === "tablist");
					assert.ok(tablist, "Inline nav[role='tablist'] must live inside .ep-header");

					const addCourseBtn = header.findFirst((n) => n.tagName === "button" && n.textContent === "+ Tárgy");
					assert.ok(addCourseBtn, "+ Tárgy button present in header");
					assert.equal(addCourseBtn.getAttribute("data-variant"), "outline", "+ Tárgy uses outline variant");

					assert.equal(container.findAll((n) => n.classList.contains("ep-summary-wrap")).length, 0);
					assert.equal(container.findAll((n) => n.classList.contains("ep-gps-pulse-pill")).length, 0);

					// ArrowRight keyboard navigation switches Ma -> Ütemterv -> Tantárgyak
					const tab1 = tablist.findAll((n) => n.getAttribute("role") === "tab")[0]!;
					assert.equal(tab1.getAttribute("aria-selected"), "true");
					tab1.dispatchEvent(new FakeEvent("keydown", { key: "ArrowRight", target: tab1 }));
					const tabsAfterRight = container.findAll((n) => n.getAttribute("role") === "tab");
					assert.equal(tabsAfterRight[1]!.getAttribute("aria-selected"), "true", "ArrowRight selects Ütemterv");

					tabsAfterRight[1]!.dispatchEvent(new FakeEvent("keydown", { key: "ArrowRight", target: tabsAfterRight[1]! }));
					const tabsOnCourses = container.findAll((n) => n.getAttribute("role") === "tab");
					assert.equal(tabsOnCourses[2]!.getAttribute("aria-selected"), "true", "ArrowRight selects Tantárgyak");

					// Tantárgyak has 0 global banners
					assert.equal(container.findAll((n) => n.classList.contains("ep-today-context")).length, 0);
					assert.equal(container.findAll((n) => n.classList.contains("ep-summary-wrap")).length, 0);
					assert.equal(container.findAll((n) => n.classList.contains("ep-strategy-trigger-bar")).length, 0);

					// ArrowLeft returns to Ütemterv
					tabsOnCourses[2]!.dispatchEvent(new FakeEvent("keydown", { key: "ArrowLeft", target: tabsOnCourses[2]! }));
					const tabsBack = container.findAll((n) => n.getAttribute("role") === "tab");
					assert.equal(tabsBack[1]!.getAttribute("aria-selected"), "true");
				} finally {
					unmount();
					ac.abort();
				}
			});
		} finally {
			h.dispose();
		}
	});

	it("T2: Ma 44px context strip, readiness/slip popovers, Mai részletek card breakdown, and stealth mode parity", async () => {
		const dataDir = makeTempDir();
		const h = createBackendHarness({ dataDirectory: dataDir });
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Lineáris algebra",
				color: "#2563eb",
				examDate: "2026-06-18",
				bufferDays: 1,
				todayIso: "2026-06-15",
			});
			const cid = cSnap.state.courses[0]!.id;
			await h.call("save-topic", { courseId: cid, title: "Mátrixrang", status: "understood", todayIso: "2026-06-15" });
			await h.call("save-topic", { courseId: cid, title: "Sajátértékek", status: "understood", todayIso: "2026-06-15" });
			await h.call("save-topic", { courseId: cid, title: "Ortogonális vetítés", status: "not_started", todayIso: "2026-06-15" });
			await h.call("save-topic", { courseId: cid, title: "Bilineáris alakok", status: "not_started", todayIso: "2026-06-15" });
			await h.call("save-topic", { courseId: cid, title: "Jordan-féle normálalak", status: "not_started", todayIso: "2026-06-15" });
			const baseSnap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-15" });

			const richSnap: PlannerSnapshot = {
				...baseSnap,
				momentum: makeMomentumFixture({ pillHidden: false, examReadinessPct: 42, todayDeltaPct: 5 }),
				adaptiveRoadmap: {
					...baseSnap.adaptiveRoadmap,
					trigger: {
						triggerKey: "slip-t2",
						reasons: ["1 vizsga 2 napnál nagyobb csúszásban van"],
						dismissed: false,
					},
					exams: [
						{
							containerId: cid,
							containerName: "Lineáris algebra",
							containerColor: "#2563eb",
							sourceKind: "manual",
							examDate: "2026-06-18",
							daysUntilExam: 3,
							bufferDays: 1,
							dailyTarget: 0,
							mode: "auto",
							status: "behind",
							totalWorkTEU: 5,
							remainingWorkTEU: 3,
							completedPct: 40,
							examYieldMultiplier: 1,
							daysSinceLastTeachActivity: 0,
							todayAllocTEU: 1,
							todayNewSlots: 1,
							etaDate: "2026-06-21",
							marginDays: -4,
							unmetWorkAtExam: 2,
							extraMinutesPerDayNeeded: 55,
							minutesPerTEU: 45,
							minutesPerTEUIsEstimated: true,
							bottleneckCount: 0,
							bottlenecks: [],
							remainingItems: [],
						},
					],
				},
				smartDashboard: {
					...baseSnap.smartDashboard,
					externalCardLoad: {
						imageOcclusion: {
							status: "ok",
							dueReviewCount: 3,
							dueNewCount: 2,
							totalDueToday: 5,
							totalCards: 12,
							warnings: [],
							reviewedTodayCount: 4,
							relearningCount: 1,
						},
						flashcards: {
							status: "ok",
							dueReviewCount: 4,
							dueNewCount: 1,
							totalDueToday: 5,
							totalCards: 15,
							warnings: [],
							reviewedTodayCount: 6,
							relearningCount: 0,
						},
						totalDueToday: 10,
						reviewedTodayCount: 10,
						relearningCount: 1,
					},
				},
			};

			await withFakeDom(({ doc }) => {
				const ac = new AbortController();
				const dismissed: string[] = [];
				const { ctx } = makeMockFrontendCtx({ getSnapshot: () => richSnap });

				// Case 1: pillHidden === false -> 0 .ep-momentum-compact-bar, 0 .ep-card-load-bar
				const el = renderTodayView(ctx, richSnap, ac.signal, {
					launchingKeys: new Set(),
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
					onOpenCoursesTab: () => undefined,
					onOpenRoadmapStrategy: () => undefined,
					onDismissStrategyTrigger: (k) => dismissed.push(k),
				}) as unknown as FakeEl;

				assert.equal(el.findAll((n) => n.classList.contains("ep-momentum-compact-bar")).length, 0);
				assert.equal(el.findAll((n) => n.classList.contains("ep-card-load-bar")).length, 0);
				assert.equal(el.findAll((n) => n.classList.contains("ep-today-stealth-btn")).length, 0);

				const ctxStrip = el.findFirst((n) => n.classList.contains("ep-today-context"));
				assert.ok(ctxStrip);
				assert.ok(ctxStrip.fullText.includes("Lineáris algebra"));
				assert.ok(ctxStrip.fullText.includes("42% kész"));

				// Readiness popover contains todayDeltaPct & M/N biztos
				const readinessPop = ctxStrip.findFirst((n) => n.getAttribute("data-ep-readiness-popover") === "true");
				assert.ok(readinessPop);
				assert.ok(readinessPop.fullText.includes("+5%") || readinessPop.fullText.includes("5%"));
				assert.ok(readinessPop.fullText.includes("2/5"));

				// Slip popover explains buffer days & dismisses trigger
				const slipPop = ctxStrip.findFirst((n) => n.getAttribute("data-ep-slip-popover") === "true");
				assert.ok(slipPop);
				assert.ok(slipPop.fullText.includes("puffer") || slipPop.fullText.includes("Puffer"));
				assert.ok(slipPop.fullText.includes("4 nap"));
				const dismissBtn = slipPop.findFirst((n) => n.tagName === "button" && n.textContent === "Figyelmeztetés elrejtése");
				assert.ok(dismissBtn);
				dismissBtn.click();
				assert.deepEqual(dismissed, ["slip-t2"]);

				// Mai részletek popover includes IO & Flashcards
				const detailsPop = el.findFirst((n) => n.getAttribute("data-ep-today-details-popover") === "true");
				assert.ok(detailsPop);
				assert.ok(detailsPop.fullText.includes("Képkitakarás"));
				assert.ok(detailsPop.fullText.includes("Flashcards"));

				// Case 2: pillHidden === true -> inline stealth summary INSIDE .ep-today-context, 0 extra rows
				const stealthSnap: PlannerSnapshot = {
					...richSnap,
					momentum: makeMomentumFixture({ pillHidden: true, paceMultiplier: 0.32, todayProgressPct: 22 }),
				};
				const stealthEl = renderTodayView(ctx, stealthSnap, ac.signal, {
					launchingKeys: new Set(),
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
					onOpenCoursesTab: () => undefined,
				}) as unknown as FakeEl;
				assert.equal(stealthEl.findAll((n) => n.classList.contains("ep-momentum-compact-bar")).length, 0);
				const stealthCtx = stealthEl.findFirst((n) => n.classList.contains("ep-today-context"))!;
				const stealthBtn = stealthCtx.findFirst((n) => n.classList.contains("ep-today-stealth-btn"));
				assert.ok(stealthBtn, "Inline stealth button must live inside .ep-today-context");
				assert.ok(stealthBtn.fullText.includes("0,32×") || stealthBtn.fullText.includes("0.32×"));
				assert.ok(stealthBtn.fullText.includes("22%"));
				assert.equal(stealthBtn.getAttribute("aria-haspopup"), "dialog");
				assert.equal(stealthBtn.getAttribute("aria-expanded"), "false");

				// W1 regression: stealthBtn pointerdown + click opens popover; 2nd pointerdown + click closes WITHOUT reopening!
				const stealthPop = stealthEl.findFirst((n) => n.getAttribute("data-ep-today-details-popover") === "true")!;
				assert.equal(stealthPop.hidden, true);
				for (const rec of [...(doc.listeners.get("pointerdown") ?? [])]) {
					rec.fn(new FakeEvent("pointerdown", { target: stealthBtn }));
				}
				stealthBtn.click();
				assert.equal(stealthPop.hidden, false, "1st stealth click opens Mai részletek popover");
				assert.equal(stealthBtn.getAttribute("aria-expanded"), "true");

				for (const rec of [...(doc.listeners.get("pointerdown") ?? [])]) {
					rec.fn(new FakeEvent("pointerdown", { target: stealthBtn }));
				}
				stealthBtn.click();
				assert.equal(stealthPop.hidden, true, "2nd stealth pointerdown+click cleanly closes popover (no close+reopen bug)");
				assert.equal(stealthBtn.getAttribute("aria-expanded"), "false");
				ac.abort();
			});
		} finally {
			h.dispose();
		}
	});

	it("T3: Ütemterv frameless planning strip, zero TEU on primary surface, stable slider identity, null-safety, SVG spy (0 .className writes), multi-exam comparison", async () => {
		const cal = computeUserPaceCalibration({
			dailyActiveMinutes: new Map(),
			completedTopicMinutes: [],
			todayIso: "2026-06-01",
		});
		const roadmap = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams: [
				{
					containerId: "c-1",
					containerName: "Algoritmusok",
					containerColor: "#3b82f6",
					sourceKind: "manual",
					examDate: "2026-06-10",
					bufferDays: 1,
					dailyTarget: 0,
					items: makeRoadmapItems("c-1", 12),
				},
				{
					containerId: "c-2",
					containerName: "Operációs rendszerek",
					containerColor: "#10b981",
					sourceKind: "manual",
					examDate: "2026-06-20",
					bufferDays: 2,
					dailyTarget: 0,
					items: makeRoadmapItems("c-2", 8),
				},
			],
			calibration: cal,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		// Verify pure timeline geometry helper
		const geom = buildTimelineGeometry({
			daysUntilExam: 9,
			bufferDays: 1,
			etaDays: 14,
			completedPct: 25,
			maxDaySpan: 14,
		});
		assert.ok(geom.examX > geom.todayX);
		assert.ok(geom.etaX !== null && geom.etaX > geom.examX);
		assert.equal(geom.isOverdue, true);

		await withFakeDom(({ doc }) => {
			// Deliberately pass snap with state: undefined to prove null-safety!
			const minimalSnap = {
				todayIso: "2026-06-01",
				practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
				smartDashboard: { totalDuePracticeCount: 0 },
				adaptiveRoadmap: roadmap,
			} as unknown as PlannerSnapshot;

			let rpcCount = 0;
			const { ctx } = makeMockFrontendCtx({
				getSnapshot: () => minimalSnap,
				onCall: async () => {
					rpcCount += 1;
					return minimalSnap;
				},
			});

			const ac = new AbortController();
			const root = renderRoadmapView(
				ctx,
				minimalSnap,
				{
					selectedContainerId: "c-1",
					whatIfMinutes: null,
					strategyPreview: null,
					generatingStrategy: false,
					applyingStrategy: false,
				},
				ac.signal,
				{
					launchingKeys: new Set(),
					onSelectContainer: () => undefined,
					onChangeWhatIfMinutes: () => undefined,
					onGenerateStrategy: () => undefined,
					onApplyStrategy: () => undefined,
					onDismissPreview: () => undefined,
					onResetOverlay: () => undefined,
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
				},
			) as unknown as FakeEl;

			// SVG spy: SVG nodes created via createElementNS(SVG_XMLNS, ...) and 0 .className writes on SVGElement!
			assert.ok(doc.svgNsCreations.includes("svg"), "Timeline SVG created via createElementNS(SVG_XMLNS, ...)");
			assert.equal(doc.svgClassNameWrites.length, 0, `NEVER assign .className on SVGElement! Got: ${JSON.stringify(doc.svgClassNameWrites)}`);

			// Zero "TEU" on primary controls & exam summary surfaces (excluding hidden info popover)
			const controls = root.findFirst((n) => n.classList.contains("ep-roadmap-controls"))!;
			assert.ok(controls);
			const primaryControlText = controls
				.findAll((n) => !n.getAttribute("data-ep-capacity-popover"))
				.filter((n) => !n.closest("[data-ep-capacity-popover]"))
				.map((n) => n.textContent)
				.join(" ");
			assert.equal(primaryControlText.includes("TEU"), false, `Primary controls must not contain TEU: ${primaryControlText}`);

			const capPopover = controls.findFirst((n) => n.getAttribute("data-ep-capacity-popover") === "true");
			assert.ok(capPopover, "ⓘ capacity info popover present");
			assert.ok(capPopover.fullText.includes("perc/tétel"));

			// Reserved-width reset button stays mounted with data-active="false" & disabled=true when unmodified
			const resetBtn = controls.findFirst((n) => n.getAttribute("data-ep-whatif-reset") === "true");
			assert.ok(resetBtn, "↺ reset button stays mounted in reserved slot");
			assert.equal(resetBtn.getAttribute("data-active"), "false");
			assert.equal(resetBtn.disabled, true);

			// Stable <input type="range"> DOM identity across 5 rapid input events + 0 RPC calls
			const slider0 = root.findFirst((n) => n.classList.contains("ep-whatif-slider"))!;
			const label0 = root.findFirst((n) => n.classList.contains("ep-whatif-label"))!;
			const lanes0 = root.findFirst((n) => n.classList.contains("ep-gps-lanes-card"))!;
			assert.ok(slider0 && label0 && lanes0);

			for (const mins of [90, 120, 150, 180, 210]) {
				slider0.value = String(mins);
				slider0.dispatchEvent(new FakeEvent("input", { target: slider0 }));
				const sliderNow = root.findFirst((n) => n.classList.contains("ep-whatif-slider"));
				assert.strictEqual(sliderNow, slider0, "Slider DOM node identity must stay strictly ===");
			}
			assert.equal(rpcCount, 0, "What-if drags fire 0 RPC calls");
			assert.match(label0.textContent, /210 perc/);
			assert.equal(resetBtn.getAttribute("data-active"), "true");
			assert.equal(resetBtn.disabled, false);

			// Multi-exam selector switches exam & toggles comparison view
			const compareToggle = root.findFirst((n) => n.getAttribute("data-ep-compare-toggle") === "true");
			assert.ok(compareToggle, "Multi-exam comparison toggle available for >1 exams");
			compareToggle.click();
			const compareRows = root.findAll((n) => n.classList.contains("ep-timeline-compare-row"));
			assert.equal(compareRows.length, 2, "Comparison mode renders both exams on shared scale");
			ac.abort();
		});
	});

	it("T4: 1-Click Sprint toggle placement (Teach-only on Ma/Ütemterv/Tantárgyak) & strict Practice / LP isolation", async () => {
		const dataDir = makeTempDir();
		const h = createBackendHarness({ dataDirectory: dataDir });
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Fizikai kémia",
				color: "#8b5cf6",
				examDate: "2026-06-25",
				todayIso: "2026-06-15",
			});
			const cid = cSnap.state.courses[0]!.id;
			await h.call("save-topic", { courseId: cid, title: "Termodinamika I.", todayIso: "2026-06-15" });
			const snap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-15" });

			await withFakeDom(async () => {
				const ac = new AbortController();
				const { ctx } = makeMockFrontendCtx({ getSnapshot: () => snap });

				// 1. Ma tab: Új anyag tanulása has Sprint toggle with reserved .ep-sprint-check when aria-pressed="false"
				const todayEl = renderTodayView(ctx, snap, ac.signal, {
					launchingKeys: new Set(),
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
					onOpenCoursesTab: () => undefined,
					onToggleCourseSprint: () => undefined,
				}) as unknown as FakeEl;
				const todaySprintBtns = todayEl.findAll((n) => n.getAttribute("data-ep-sprint-toggle") === cid);
				assert.equal(todaySprintBtns.length, 1, "Single manual course in Új anyag tanulása renders 1 Sprint toggle");
				assert.equal(todaySprintBtns[0]!.getAttribute("aria-pressed"), "false");
				assert.ok(todaySprintBtns[0]!.findFirst((n) => n.classList.contains("ep-sprint-check")), "Reserved .ep-sprint-check stays in DOM");
				assert.equal(todaySprintBtns[0]!.title.includes("0 predict"), false);
				assert.ok(todaySprintBtns[0]!.title.includes("Gyakorlás"));

				// 2. Ütemterv: Ma bucket with Teach item has Sprint toggle; Practice-only / bottleneck / LP has 0 Sprint toggles
				const roadmapEl = renderRoadmapView(
					ctx,
					snap,
					{
						selectedContainerId: cid,
						whatIfMinutes: null,
						strategyPreview: null,
						generatingStrategy: false,
						applyingStrategy: false,
					},
					ac.signal,
					{
						launchingKeys: new Set(),
						onSelectContainer: () => undefined,
						onChangeWhatIfMinutes: () => undefined,
						onGenerateStrategy: () => undefined,
						onApplyStrategy: () => undefined,
						onDismissPreview: () => undefined,
						onResetOverlay: () => undefined,
						onLaunchSmart: () => undefined,
						onOpenNewCourse: () => undefined,
						onToggleCourseSprint: () => undefined,
					},
				) as unknown as FakeEl;
				const todayBucket = roadmapEl.findFirst((n) => n.getAttribute("data-ep-roadmap-bucket") === "today")!;
				assert.equal(todayBucket.findAll((n) => n.getAttribute("data-ep-sprint-toggle") === cid).length, 1);

				// Practice-only roadmap bucket (no unstarted items) -> 0 Sprint toggles
				const practicedSnap: PlannerSnapshot = {
					...snap,
					adaptiveRoadmap: {
						...snap.adaptiveRoadmap,
						exams: snap.adaptiveRoadmap.exams.map((ex) => ({
							...ex,
							bottlenecks: ex.remainingItems.map((i) => ({ ...i, lifecycle: "practiced", isBottleneck: true, stuckness: 0.8 })),
							remainingItems: ex.remainingItems.map((i) => ({ ...i, lifecycle: "practiced", dueToday: true })),
						})),
					},
				};
				const practiceRoadmapEl = renderRoadmapView(
					ctx,
					practicedSnap,
					{
						selectedContainerId: cid,
						whatIfMinutes: null,
						strategyPreview: null,
						generatingStrategy: false,
						applyingStrategy: false,
					},
					ac.signal,
					{
						launchingKeys: new Set(),
						onSelectContainer: () => undefined,
						onChangeWhatIfMinutes: () => undefined,
						onGenerateStrategy: () => undefined,
						onApplyStrategy: () => undefined,
						onDismissPreview: () => undefined,
						onResetOverlay: () => undefined,
						onLaunchSmart: () => undefined,
						onOpenNewCourse: () => undefined,
						onToggleCourseSprint: () => undefined,
					},
				) as unknown as FakeEl;
				assert.equal(practiceRoadmapEl.findAll((n) => n.hasAttribute("data-ep-sprint-toggle")).length, 0);

				// 3. Tantárgyak tab: manual course card has Sprint toggle
				const container = (globalThis.document as unknown as FakeDoc).createElement("div");
				const unmount = mountPlannerView(ctx, container as unknown as HTMLElement, ac.signal);
				try {
					await new Promise((r) => setTimeout(r, 10));
					const coursesTab = container.findFirst((n) => n.getAttribute("role") === "tab" && n.textContent.startsWith("Tantárgyak"))!;
					coursesTab.click();
					const courseCardSprint = container.findAll((n) => n.getAttribute("data-ep-sprint-toggle") === cid);
					assert.ok(courseCardSprint.length >= 1, "Manual course card renders Sprint toggle");
				} finally {
					unmount();
				}
				ac.abort();
			});
		} finally {
			h.dispose();
		}
	});

	it("T5: Optimistic Sprint toggle, pendingPaceByCourse + state-changed race guard, focus preservation, Sprint->Tanulás queue await & rollback", async () => {
		const dataDir = makeTempDir();
		const h = createBackendHarness({
			dataDirectory: dataDir,
			sessions: [
				{
					id: "s-taught-1",
					title: "Eloszlásfüggvények tanítás",
					kind: "teach",
					updatedAt: "2026-06-10T10:00:00.000Z",
				},
			],
		});
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Statisztika",
				color: "#0ea5e9",
				examDate: "2026-06-28",
				todayIso: "2026-06-15",
			});
			const cid = cSnap.state.courses[0]!.id;
			await h.call("save-topic", { courseId: cid, title: "Valószínűségi változók", todayIso: "2026-06-15" });
			await h.call("save-topic", {
				courseId: cid,
				title: "Eloszlásfüggvények",
				status: "needs_review",
				confidence: 3,
				lastReviewedAt: "2026-06-10",
				linkedSessionIds: ["s-taught-1"],
				todayIso: "2026-06-15",
			});
			let currentSnap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-15" });

			await withFakeDom(async ({ doc }) => {
				const paceCalls: Array<{ pace: unknown; resolve: (s: PlannerSnapshot) => void; reject: (e: Error) => void }> = [];
				const launchPayloads: Array<Record<string, unknown>> = [];

				const { ctx, emitNotification } = makeMockFrontendCtx({
					getSnapshot: () => currentSnap,
					onCall: async (op, payload) => {
						if (op === "get-state") return currentSnap;
						if (op === "set-course-learning-pace") {
							const p = (payload as { learningPace: unknown }).learningPace;
							return await new Promise<PlannerSnapshot>((resolve, reject) => {
								paceCalls.push({ pace: p, resolve, reject });
							});
						}
						if (op === "prepare-smart-practice-launch") {
							launchPayloads.push(payload as Record<string, unknown>);
							return await h.call(op, payload);
						}
						return currentSnap;
					},
				});

				const container = doc.createElement("div");
				const ac = new AbortController();
				const unmount = mountPlannerView(ctx, container as unknown as HTMLElement, ac.signal);
				try {
					await new Promise((r) => setTimeout(r, 15));

					const sprintBtn = container.findFirst((n) => n.getAttribute("data-ep-sprint-toggle") === cid)!;
					assert.ok(sprintBtn);
					sprintBtn.focus();
					assert.strictEqual(doc.activeElement, sprintBtn);

					// Rapid click 1: ON -> OFF -> ON
					sprintBtn.click(); // sprint
					assert.equal(sprintBtn.getAttribute("aria-pressed"), "true");
					sprintBtn.click(); // normal
					assert.equal(sprintBtn.getAttribute("aria-pressed"), "false");
					sprintBtn.click(); // sprint
					assert.equal(sprintBtn.getAttribute("aria-pressed"), "true");
					await new Promise((r) => setTimeout(r, 0));

					// Only 1st RPC should be in flight due to serialization
					assert.equal(paceCalls.length, 1);
					assert.equal(paceCalls[0]!.pace, "sprint");

					// Inject concurrent stale state-changed refresh (normal) while newer writeSeq (sprint) is pending!
					emitNotification("state-changed", { revision: currentSnap.state.revision });
					await new Promise((r) => setTimeout(r, 10));
					const btnDuringPending = container.findFirst((n) => n.getAttribute("data-ep-sprint-toggle") === cid)!;
					assert.equal(btnDuringPending.getAttribute("aria-pressed"), "true", "Stale state-changed must NEVER revert pending optimistic toggle");

					// Resolve 1st (sprint), 2nd (normal), 3rd (sprint) via real backend
					const s1 = await h.call<PlannerSnapshot>("set-course-learning-pace", { courseId: cid, learningPace: "sprint", todayIso: "2026-06-15" });
					paceCalls[0]!.resolve(s1);
					await new Promise((r) => setTimeout(r, 10));
					assert.equal(paceCalls.length, 2);
					assert.equal(paceCalls[1]!.pace, "normal");

					const s2 = await h.call<PlannerSnapshot>("set-course-learning-pace", { courseId: cid, learningPace: "normal", todayIso: "2026-06-15" });
					paceCalls[1]!.resolve(s2);
					await new Promise((r) => setTimeout(r, 10));
					assert.equal(paceCalls.length, 3);
					assert.equal(paceCalls[2]!.pace, "sprint");

					const s3 = await h.call<PlannerSnapshot>("set-course-learning-pace", { courseId: cid, learningPace: "sprint", todayIso: "2026-06-15" });
					currentSnap = s3;
					btnDuringPending.focus();
					paceCalls[2]!.resolve(s3);
					await new Promise((r) => setTimeout(r, 10));

					// Focus preserved on sprint button after settlement + self-emitted state-changed!
					emitNotification("state-changed", { revision: s3.state.revision });
					await new Promise((r) => setTimeout(r, 10));
					assert.strictEqual(doc.activeElement, btnDuringPending, "Focus on sprint toggle preserved across settlement & self state-changed");

					// Now test Sprint -> Tanulás race: toggle to normal, immediately click Tanulás BEFORE pace RPC resolves!
					btnDuringPending.click(); // queues normal (paceCalls[3])
					await new Promise((r) => setTimeout(r, 0));
					assert.equal(paceCalls.length, 4);
					const teachBtn = container.findFirst((n) => n.tagName === "button" && n.textContent === "Tanulás")!;
					assert.ok(teachBtn);
					teachBtn.click();
					await new Promise((r) => setTimeout(r, 10));
					assert.equal(
						launchPayloads.some((p) => p.sessionKind === "teach"),
						false,
						"Teach launch MUST wait for in-flight pace write before prepare-smart-practice-launch!",
					);

					// M4 mutation kill: Practice launch (Gyakorlás) MUST NOT stall behind pending paceWriteQueueByCourse!
					const practiceBtn = container.findFirst((n) => n.tagName === "button" && n.textContent === "Gyakorlás")!;
					assert.ok(practiceBtn, "Due Practice topic button must exist for M4 isolation proof");
					practiceBtn.click();
					await new Promise((r) => setTimeout(r, 10));
					assert.equal(
						launchPayloads.some((p) => p.sessionKind === "practice"),
						true,
						"Practice launch MUST fire immediately even while set-course-learning-pace RPC is pending!",
					);
					assert.equal(
						launchPayloads.some((p) => p.sessionKind === "teach"),
						false,
						"Teach launch is STILL waiting until pace RPC resolves",
					);

					const s4 = await h.call<PlannerSnapshot>("set-course-learning-pace", { courseId: cid, learningPace: "normal", todayIso: "2026-06-15" });
					currentSnap = s4;
					paceCalls[3]!.resolve(s4);
					await new Promise((r) => setTimeout(r, 20));
					assert.equal(
						launchPayloads.some((p) => p.sessionKind === "teach"),
						true,
						"Teach launch proceeds right after pace write settles",
					);

					// Rollback on failed RPC
					const btnForFail = container.findFirst((n) => n.getAttribute("data-ep-sprint-toggle") === cid)!;
					assert.equal(btnForFail.getAttribute("aria-pressed"), "false");
					btnForFail.click();
					await new Promise((r) => setTimeout(r, 0));
					assert.equal(btnForFail.getAttribute("aria-pressed"), "true");
					paceCalls[4]!.reject(new Error("Mentési hiba teszt"));
					await new Promise((r) => setTimeout(r, 15));
					const btnAfterFail = container.findFirst((n) => n.getAttribute("data-ep-sprint-toggle") === cid)!;
					assert.equal(btnAfterFail.getAttribute("aria-pressed"), "false", "Failed RPC rolls back aria-pressed");
					assert.ok(container.fullText.includes("Mentési hiba teszt"), "Error banner shown on failed pace write");
				} finally {
					unmount();
					ac.abort();
				}
			});
		} finally {
			h.dispose();
		}
	});

	it("T6: Backend set-course-learning-pace preserves other course fields, rejects invalid values, and principle-based Sprint prompt has 0 rigid counts", async () => {
		const dataDir = makeTempDir();
		const h = createBackendHarness({ dataDirectory: dataDir });
		try {
			const created = await h.call<PlannerSnapshot>("save-course", {
				name: "Algoritmusok",
				color: "#3b82f6",
				examDate: "2026-07-01",
				courseNotes: "Fontos kurzusjegyzet",
				learningDepth: "deep",
				todayIso: "2026-06-15",
			});
			const cid = created.state.courses[0]!.id;

			const updated = await h.call<PlannerSnapshot>("set-course-learning-pace", {
				courseId: cid,
				learningPace: "sprint",
				todayIso: "2026-06-15",
			});
			const c = updated.state.courses[0]!;
			assert.equal(c.learningPace, "sprint");
			assert.equal(c.courseNotes, "Fontos kurzusjegyzet");
			assert.equal(c.learningDepth, "deep");
			assert.equal(c.examDate, "2026-07-01");

			// Disk persistence verified
			const disk = JSON.parse(fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8"));
			assert.equal(disk.courses[0].learningPace, "sprint");

			// Rejects invalid learningPace & unknown courseId
			await assert.rejects(
				() => h.call("set-course-learning-pace", { courseId: cid, learningPace: "turbo", todayIso: "2026-06-15" }),
				/learningPace/i,
			);
			await assert.rejects(
				() => h.call("set-course-learning-pace", { courseId: "nonexistent", learningPace: "sprint", todayIso: "2026-06-15" }),
				/Nem található/i,
			);

			// Principle-based Sprint prompt check
			const sprintPrompt = formatCourseLearningProfileLine({ learningDepth: "deep", learningPace: "sprint" }, "teach");
			assert.ok(sprintPrompt);
			assert.ok(sprintPrompt.includes("teljes tananyagát"));
			assert.ok(sprintPrompt.includes("oksági megértést"));
			assert.ok(sprintPrompt.includes("önálló előhívással"));
			assert.ok(sprintPrompt.includes("Gyakorlás módra"));
			assert.equal(/0\s+(?:külön\s+)?predict|1\s+záró|1\s+kvíz|3[–-]4\s*kör/i.test(sprintPrompt), false);

			// Practice mode strictly isolates learningPace
			const practicePrompt = formatCourseLearningProfileLine({ learningDepth: "deep", learningPace: "sprint" }, "practice");
			assert.ok(practicePrompt?.includes("mélyítés"));
			assert.equal(practicePrompt?.includes("sprint"), false);
		} finally {
			h.dispose();
		}
	});

	it("T7: Tétel szerkesztése 720px Two-Tab workspace, 10 native confidence radios, spacious notes + char counter, collapsed review date & state preservation", async () => {
		const dataDir = makeTempDir();
		const h = createBackendHarness({ dataDirectory: dataDir });
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Algoritmusok",
				color: "#3b82f6",
				examDate: "2026-06-25",
				todayIso: "2026-06-15",
			});
			const cid = cSnap.state.courses[0]!.id;
			const tSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId: cid,
				title: "Dinamikus programozás",
				confidence: 4,
				notes: "Kezdeti jegyzet",
				lastReviewedAt: "2026-06-10",
				todayIso: "2026-06-15",
			});

			await withFakeDom(async ({ doc }) => {
				let openedDialogTitle = "";
				let dialogRoot: FakeEl | null = null;
				let openEditTopic: (() => void) | null = null;
				const ac = new AbortController();
				const { ctx } = makeMockFrontendCtx({
					getSnapshot: () => tSnap,
					onOpenMenu: (_anchor, menuOpts) => {
						const editItem = menuOpts.items.find((i) => i.key === "edit");
						if (editItem) openEditTopic = editItem.onSelect;
					},
					onOpenDialog: (dOpts) => {
						openedDialogTitle = dOpts.title;
						const host = doc.createElement("div");
						doc.body.appendChild(host);
						const dAc = new AbortController();
						dOpts.content(host as unknown as HTMLElement, dAc.signal);
						dialogRoot = host;
						return { dispose: () => { dAc.abort(); host.remove(); } };
					},
				});

				const container = doc.createElement("div");
				const unmount = mountPlannerView(ctx, container as unknown as HTMLElement, ac.signal);
				try {
					await new Promise((r) => setTimeout(r, 15));
					container.findFirst((n) => n.getAttribute("role") === "tab" && n.textContent.startsWith("Tantárgyak"))!.click();
					const topicMenuBtn = container.findFirst((n) => n.tagName === "button" && n.textContent === "Tétel műveletek")!;
					assert.ok(topicMenuBtn, "Topic ⋮ menu button exists");
					topicMenuBtn.click();
					assert.ok(openEditTopic, "Topic menu has edit action");
					(openEditTopic as () => void)();

					assert.equal(openedDialogTitle, "Tétel szerkesztése", "Shortened title when editing");
					assert.ok(dialogRoot);
					const topicDialog = (dialogRoot as FakeEl).findFirst((n) => n.classList.contains("ep-dialog-topic"));
					assert.ok(topicDialog, "Root has .ep-dialog-topic class");

					// 10 native confidence radios with tooltip + aria-describedby, 0 boxed .ep-conf-criterion
					const radios = topicDialog.findAll((n) => n.tagName === "input" && n.getAttribute("type") === "radio");
					assert.equal(radios.length, 10);
					assert.equal(topicDialog.findAll((n) => n.classList.contains("ep-conf-criterion")).length, 0);
					assert.ok(radios[0]!.getAttribute("aria-describedby"), "Radios reference visually-hidden rubric description");

					// Notes textarea + inline char counter data-level
					const textarea = topicDialog.findFirst((n) => n.tagName === "textarea")!;
					const counter = topicDialog.findFirst((n) => n.hasAttribute("data-ep-notes-counter"))!;
					assert.ok(textarea && counter);
					assert.equal(counter.getAttribute("data-level"), "quiet");
					textarea.value = "X".repeat(26000); // ~81% of 32000
					textarea.dispatchEvent(new FakeEvent("input", { target: textarea }));
					assert.equal(counter.getAttribute("data-level"), "high");
					textarea.value = "X".repeat(31000); // ~97%
					textarea.dispatchEvent(new FakeEvent("input", { target: textarea }));
					assert.equal(counter.getAttribute("data-level"), "critical");

					// Collapsed Utoljára átnézve <details>
					const reviewDetails = topicDialog.findFirst((n) => n.tagName === "details" && n.classList.contains("ep-review-date-details"))!;
					assert.ok(reviewDetails);
					assert.equal(reviewDetails.open, false);

					// Switching Tab 1 -> Tab 2 -> Tab 1 preserves textarea DOM node & unsaved text!
					textarea.value = "Megőrzött módosítás";
					textarea.scrollTop = 120;
					const tabs = topicDialog.findAll((n) => n.getAttribute("role") === "tab");
					assert.equal(tabs.length, 2);
					tabs[1]!.click();
					tabs[0]!.click();
					const textareaAfter = topicDialog.findFirst((n) => n.tagName === "textarea")!;
					assert.strictEqual(textareaAfter, textarea, "Textarea DOM node must NOT be recreated across tab switches");
					assert.equal(textareaAfter.value, "Megőrzött módosítás");
					assert.equal(textareaAfter.scrollTop, 120);
				} finally {
					unmount();
					ac.abort();
				}
			});
		} finally {
			h.dispose();
		}
	});

	it("T8: Kapcsolatok (N) NFD search, grouping, Set SSOT when filtered to 0 rows, missing ID preservation & lazy KnowledgePicker", async () => {
		// Pure helper tests
		assert.equal(normalizeSearchText("Kommunikáció I."), "kommunikacio i.");
		const c1 = makeCourseFixture({ id: "c1", name: "Kommunikáció" });
		const c2 = makeCourseFixture({ id: "c2", name: "Statisztika" });
		const t1 = makeTopicFixture({ id: "t1", courseId: "c1", title: "Retorika", linkedSessionIds: ["s-linked", "s-missing"] });
		const sessions: AvailableSessionSummary[] = [
			{ id: "s-linked", title: "Kapcsolt beszélgetés", kind: "teach", updatedAt: "2026-06-10T10:00:00Z" },
			{ id: "s-curr", title: "Kommunikáció alapok", kind: "teach", updatedAt: "2026-06-12T10:00:00Z" },
			{ id: "s-other", title: "Statisztika próbavizsga", kind: "practice", updatedAt: "2026-06-14T10:00:00Z" },
		];
		const grouped = groupAndFilterTopicSessions({
			sessions,
			linkedSessionIds: new Set(["s-linked", "s-missing"]),
			initialLinkedOrder: ["s-linked", "s-missing"],
			currentCourse: c1,
			courses: [c1, c2],
			topics: [t1],
			courseMockSessions: [],
			query: "",
		});
		assert.deepEqual(grouped.linked.map((s) => s.id), ["s-linked"]);
		assert.deepEqual(grouped.missingIds, ["s-missing"]);
		assert.deepEqual(grouped.currentCourse.map((s) => s.id), ["s-curr"]);
		assert.deepEqual(grouped.otherCourses.map((s) => s.id), ["s-other"]);

		// NFD accent-insensitive search matches Kommunikáció & expands other courses when matched
		const filtered = groupAndFilterTopicSessions({
			sessions,
			linkedSessionIds: new Set(["s-linked", "s-missing"]),
			initialLinkedOrder: ["s-linked", "s-missing"],
			currentCourse: c1,
			courses: [c1, c2],
			topics: [t1],
			courseMockSessions: [],
			query: "kommunikacio",
		});
		assert.deepEqual(filtered.currentCourse.map((s) => s.id), ["s-curr"]);
		assert.equal(filtered.otherCourses.length, 0);

		// End-to-end dialog: Set SSOT survives 0-row filter + lazy KnowledgePicker untouched on Tab 1 save
		const dataDir = makeTempDir();
		const h = createBackendHarness({ dataDirectory: dataDir, sessions });
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Kommunikáció",
				color: "#3b82f6",
				examDate: "2026-06-25",
				todayIso: "2026-06-15",
			});
			const cid = cSnap.state.courses[0]!.id;
			const tSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId: cid,
				title: "Retorika",
				linkedSessionIds: ["s-linked", "s-missing"],
				linkedNodeIds: ["node-keep-1"],
				todayIso: "2026-06-15",
			});

			await withFakeDom(async ({ doc }) => {
				let kpMountCount = 0;
				let savedPayload: Record<string, unknown> | null = null;
				let dialogRoot: FakeEl | null = null;
				let openEditTopic: (() => void) | null = null;
				const ac = new AbortController();
				const { ctx } = makeMockFrontendCtx({
					getSnapshot: () => tSnap,
					onCall: async (op, payload) => {
						if (op === "save-topic") {
							savedPayload = payload as Record<string, unknown>;
							return tSnap;
						}
						return tSnap;
					},
					onOpenMenu: (_anchor, menuOpts) => {
						const editItem = menuOpts.items.find((i) => i.key === "edit");
						if (editItem) openEditTopic = editItem.onSelect;
					},
					onMountKnowledgePicker: (host) => {
						kpMountCount += 1;
						host.setAttribute("data-ep-kp-mounted", "true");
						return { update: () => undefined, dispose: () => undefined };
					},
					onOpenDialog: (dOpts) => {
						const host = doc.createElement("div");
						doc.body.appendChild(host);
						const dAc = new AbortController();
						dOpts.content(host as unknown as HTMLElement, dAc.signal);
						dialogRoot = host;
						return { dispose: () => { dAc.abort(); host.remove(); } };
					},
				});

				const container = doc.createElement("div");
				const unmount = mountPlannerView(ctx, container as unknown as HTMLElement, ac.signal);
				try {
					await new Promise((r) => setTimeout(r, 15));
					container.findFirst((n) => n.getAttribute("role") === "tab" && n.textContent.startsWith("Tantárgyak"))!.click();
					const triggerOpenEdit = () => {
						openEditTopic = null;
						const menuBtn = container.findFirst((n) => n.tagName === "button" && n.textContent === "Tétel műveletek")!;
						assert.ok(menuBtn);
						menuBtn.click();
						assert.ok(openEditTopic);
						(openEditTopic as () => void)();
					};
					triggerOpenEdit();

					// 1. Save from Tab 1 WITHOUT opening Tab 2 -> KnowledgePicker never mounted, linkedNodeIds & linkedSessionIds preserved!
					assert.equal(kpMountCount, 0, "mountKnowledgePicker is lazy and NOT mounted before Tab 2");
					const saveBtn1 = (dialogRoot as unknown as FakeEl).findFirst((n) => n.tagName === "button" && n.textContent === "Mentés")!;
					saveBtn1.click();
					await new Promise((r) => setTimeout(r, 10));
					assert.equal(kpMountCount, 0);
					const payload1 = savedPayload as Record<string, unknown> | null;
					assert.deepEqual(payload1?.linkedNodeIds, ["node-keep-1"]);
					assert.deepEqual(payload1?.linkedSessionIds, ["s-linked", "s-missing"]);

					// 2. Re-open, open Tab 2 -> KnowledgePicker mounts lazily, filter to 0 rows -> Save STILL keeps s-linked & s-missing!
					triggerOpenEdit();
					const topicDialog2 = (dialogRoot as unknown as FakeEl).findFirst((n) => n.classList.contains("ep-dialog-topic"))!;
					const tab2Btn = topicDialog2.findAll((n) => n.getAttribute("role") === "tab")[1]!;
					assert.ok(tab2Btn.textContent.includes("(3)"), `Tab 2 badge count = 2 sessions + 1 node = 3: ${tab2Btn.textContent}`);
					tab2Btn.click();
					assert.equal(kpMountCount, 1, "mountKnowledgePicker mounts lazily on first Tab 2 activation");

					// Missing session renders explicit row with remove button
					const missingRow = topicDialog2.findFirst((n) => n.fullText.includes("Nem elérhető session"));
					assert.ok(missingRow, "Missing/deleted session renders explicit row");

					// Search for nonexistent query -> 0 visible session checkboxes, yet saving preserves Set!
					const searchInput = topicDialog2.findFirst((n) => n.getAttribute("data-ep-session-search") === "true")!;
					searchInput.value = "nemletezo-talalat-xyz";
					searchInput.dispatchEvent(new FakeEvent("input", { target: searchInput }));
					savedPayload = null;
					topicDialog2.findFirst((n) => n.tagName === "button" && n.textContent === "Mentés")!.click();
					await new Promise((r) => setTimeout(r, 10));
					const payload2 = savedPayload as Record<string, unknown> | null;
					assert.deepEqual(payload2?.linkedSessionIds, ["s-linked", "s-missing"], "Set SSOT preserves hidden/filtered sessions on save!");
				} finally {
					unmount();
					ac.abort();
				}
			});
		} finally {
			h.dispose();
		}
	});

	it("T9: Tantárgy szerkesztése 640px collapsed Haladó beállítások + 4-path dirty-state guard (incl. backdrop, portal & [inert]) + Ctrl+Enter", async () => {
		const dataDir = makeTempDir();
		const h = createBackendHarness({ dataDirectory: dataDir });
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Algoritmusok",
				color: "#3b82f6",
				examDate: "2026-06-25",
				todayIso: "2026-06-15",
			});

			await withFakeDom(async ({ doc, win }) => {
				let disposedCount = 0;
				let saveCalls = 0;
				let dialogFrame: FakeEl | null = null;
				let hostCloseBtn: FakeEl | null = null;
				let dialogInner: FakeEl | null = null;
				const ac = new AbortController();

				const { ctx } = makeMockFrontendCtx({
					getSnapshot: () => cSnap,
					onCall: async (op) => {
						if (op === "save-course") saveCalls += 1;
						return cSnap;
					},
					onOpenDialog: (dOpts) => {
						const frame = doc.createElement("div");
						frame.setAttribute("data-plugin-ui-dialog", "");
						const closeBtn = doc.createElement("button");
						closeBtn.setAttribute("aria-label", "Close dialog");
						const scroll = doc.createElement("div");
						scroll.setAttribute("data-plugin-ui-dialog-scroll", "");
						const inner = doc.createElement("div");
						scroll.appendChild(inner);
						frame.append(closeBtn, scroll);
						doc.body.appendChild(frame);
						dialogFrame = frame;
						hostCloseBtn = closeBtn;
						dialogInner = inner;
						const dAc = new AbortController();
						const dispose = () => {
							disposedCount += 1;
							dAc.abort();
							frame.remove();
						};
						closeBtn.addEventListener("click", () => dispose(), { signal: dAc.signal });
						dOpts.content(inner as unknown as HTMLElement, dAc.signal);
						return { dispose };
					},
				});

				const container = doc.createElement("div");
				const unmount = mountPlannerView(ctx, container as unknown as HTMLElement, ac.signal);
				try {
					await new Promise((r) => setTimeout(r, 15));
					// Open new course dialog
					container.findFirst((n) => n.tagName === "button" && n.textContent === "+ Tárgy")!.click();
					const courseDialog = dialogInner!.findFirst((n) => n.classList.contains("ep-dialog-course"))!;
					assert.ok(courseDialog, "Course dialog has .ep-dialog-course");

					// Haladó beállítások collapsed by default
					const advDetails = courseDialog.findFirst((n) => n.tagName === "details" && n.classList.contains("ep-course-advanced"))!;
					assert.ok(advDetails);
					assert.equal(advDetails.open, false);
					assert.ok(advDetails.fullText.includes("Haladó beállítások"));

					// Opening <details> does NOT mark dirty -> Mégse closes immediately!
					advDetails.open = true;
					courseDialog.findFirst((n) => n.tagName === "button" && n.textContent === "Mégse")!.click();
					assert.equal(disposedCount, 1, "Clean dialog closes immediately on Mégse");

					// Re-open & dirty it
					container.findFirst((n) => n.tagName === "button" && n.textContent === "+ Tárgy")!.click();
					const courseDialog2 = dialogInner!.findFirst((n) => n.classList.contains("ep-dialog-course"))!;
					const nameInput = courseDialog2.findFirst((n) => n.tagName === "input" && n.getAttribute("type") === "text")!;
					nameInput.value = "Módosított tárgy";
					nameInput.dispatchEvent(new FakeEvent("input", { target: nameInput }));

					// Path 1: Mégse intercepts & shows inline confirm
					courseDialog2.findFirst((n) => n.tagName === "button" && n.textContent === "Mégse")!.click();
					assert.equal(disposedCount, 1, "Dirty Mégse must NOT close immediately");
					assert.ok(courseDialog2.fullText.includes("Elveted a módosításokat?"));
					// Continue editing hides confirm
					courseDialog2.findFirst((n) => n.tagName === "button" && n.textContent === "Szerkesztés folytatása")!.click();

					// Path 2: Host × button capture intercepts
					hostCloseBtn!.click();
					assert.equal(disposedCount, 1, "Dirty host × must NOT close immediately");
					courseDialog2.findFirst((n) => n.tagName === "button" && n.textContent === "Szerkesztés folytatása")!.click();

					// Path 3: Escape intercepted when not inert, NOT intercepted when dialogFrame has [inert]
					const escEv = new FakeEvent("keydown", { key: "Escape", target: nameInput });
					win.dispatchEvent(escEv);
					assert.equal(escEv.defaultPrevented, true, "Dirty Escape is intercepted");
					assert.equal(disposedCount, 1);
					courseDialog2.findFirst((n) => n.tagName === "button" && n.textContent === "Szerkesztés folytatása")!.click();

					// With [inert] on dialogFrame -> Escape NOT blocked!
					dialogFrame!.setAttribute("inert", "");
					const escInert = new FakeEvent("keydown", { key: "Escape", target: nameInput });
					win.dispatchEvent(escInert);
					assert.equal(escInert.defaultPrevented, false, "Escape MUST NOT be blocked when dialog is [inert]");
					dialogFrame!.removeAttribute("inert");

					// Path 4: Outside backdrop pointerdown+click intercepted, EXCEPT inside [data-interaction-popup-host]
					const portalHost = doc.createElement("div");
					portalHost.setAttribute("data-interaction-popup-host", "");
					const portalBtn = doc.createElement("button");
					portalHost.appendChild(portalBtn);
					doc.body.appendChild(portalHost);
					const portalEv = new FakeEvent("pointerdown", { target: portalBtn });
					win.dispatchEvent(portalEv);
					assert.equal(portalEv.defaultPrevented, false, "Portal popup clicks must NOT be blocked");
					portalHost.remove();

					const backdropEl = doc.createElement("div");
					doc.body.appendChild(backdropEl);
					const bdDown = new FakeEvent("pointerdown", { target: backdropEl });
					win.dispatchEvent(bdDown);
					assert.equal(bdDown.defaultPrevented, true, "Outside backdrop pointerdown intercepted when dirty");
					assert.equal(bdDown.immediateStopped, true);
					backdropEl.remove();

					// Ctrl+Enter triggers save from textarea!
					const notesTa = courseDialog2.findFirst((n) => n.tagName === "textarea")!;
					const ctrlEnter = new FakeEvent("keydown", { key: "Enter", ctrlKey: true, target: notesTa });
					courseDialog2.dispatchEvent(ctrlEnter);
					await new Promise((r) => setTimeout(r, 15));
					assert.equal(saveCalls, 1, "Ctrl+Enter saves course dialog");
				} finally {
					unmount();
					ac.abort();
				}
			});
		} finally {
			h.dispose();
		}
	});

	it("T10: 2-Second AI Stratéga előnézet card, short model label, impact framing, action bar ABOVE disclosure, grouped weights & legacy fallback", async () => {
		// Pure helper checks
		assert.equal(formatModelDisplayLabel("GPT-5.4 (openai/gpt-5.4)"), "GPT-5.4");
		assert.equal(formatModelDisplayLabel("openai/gpt-5.4"), "gpt-5.4");

		const proposals: EffortWeightProposal[] = [
			{ targetKey: "t1", title: "Gráfbejárás", containerId: "c1", containerName: "Algoritmusok", containerColor: "#3b82f6", currentWeight: 1, proposedWeight: 1.5, reason: "Összetett bizonyítás" },
			{ targetKey: "t2", title: "Rendezések", containerId: "c1", containerName: "Algoritmusok", containerColor: "#3b82f6", currentWeight: 1, proposedWeight: 0.5, reason: "Rövid ismétlés" },
			{ targetKey: "t3", title: "Változatlan tétel", containerId: "c1", containerName: "Algoritmusok", containerColor: "#3b82f6", currentWeight: 1, proposedWeight: 1, reason: "Marad" },
		];
		const collected = collectStrategyWeightChanges(proposals);
		assert.equal(collected.total, 2, "Unchanged weight (1 -> 1) filtered out");
		assert.equal(collected.heavier, 1);
		assert.equal(collected.lighter, 1);
		assert.equal(collected.groups.length, 1);

		const etaRow: ExamEtaDiffRow = {
			containerId: "c1",
			containerName: "Algoritmusok",
			containerColor: "#3b82f6",
			examDate: "2026-06-15",
			beforeEtaDate: "2026-06-14",
			afterEtaDate: "2026-06-17",
			beforeMarginDays: 0,
			afterMarginDays: -3,
		};
		assert.equal(formatEtaImpactDelta(etaRow, 1.5).text, "+3 nap · Nehezebb tételekkel számolva");
		assert.equal(formatEtaImpactDelta(etaRow, 0).text, "+3 nap · Frissített időbecslés");
		assert.equal(
			formatEtaImpactDelta({ ...etaRow, afterEtaDate: "2026-06-12" }, -1).text,
			"−2 nap",
		);
		assert.equal(
			formatEtaImpactDelta({ ...etaRow, afterEtaDate: "2026-06-14" }, 0).text,
			"Változatlan",
		);

		// Legacy verdict fallback without strategyHeadline/todayAction
		const legacyVerdict = deriveStrategyVerdict({
			baseRevision: 1,
			modelUsed: "openai/gpt-5.4",
			summaryHu: "Első mondat összefoglalva. Második mondat részletezve.",
			triageAdvice: "Fókuszálj a két fő tételre. A többi ráér.",
			effortWeights: {},
			weightProposals: [],
			etaDiffs: [],
		});
		assert.equal(legacyVerdict.headline, "Fókuszálj a két fő tételre.");

		// Render DOM order & interactions
		const cal = computeUserPaceCalibration({
			dailyActiveMinutes: new Map(),
			completedTopicMinutes: [],
			todayIso: "2026-06-01",
		});
		const roadmap = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams: [
				{
					containerId: "c1",
					containerName: "Algoritmusok",
					containerColor: "#3b82f6",
					sourceKind: "manual",
					examDate: "2026-06-15",
					bufferDays: 1,
					dailyTarget: 0,
					items: makeRoadmapItems("c1", 4),
				},
			],
			calibration: cal,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		const preview: StrategyPlanPreview = {
			baseRevision: 1,
			modelUsed: "GPT-5.4 (openai/gpt-5.4)",
			strategyHeadline: "Emeld a napi időt +30 perccel az Algoritmusokra",
			todayAction: "Ma kezdd a Gráfbejárással.",
			summaryHu: "Részletes helyzetkép a tárgyról.",
			triageAdvice: "Priorizáld az alap-algoritmusokat.",
			effortWeights: { t1: 1.5, t2: 0.5 },
			weightProposals: proposals,
			etaDiffs: [etaRow],
		};

		await withFakeDom(() => {
			const snap = {
				todayIso: "2026-06-01",
				practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
				smartDashboard: { totalDuePracticeCount: 0 },
				adaptiveRoadmap: roadmap,
			} as unknown as PlannerSnapshot;
			const { ctx } = makeMockFrontendCtx({ getSnapshot: () => snap });
			const ac = new AbortController();
			const root = renderRoadmapView(
				ctx,
				snap,
				{
					selectedContainerId: "c1",
					whatIfMinutes: null,
					strategyPreview: preview,
					generatingStrategy: false,
					applyingStrategy: false,
				},
				ac.signal,
				{
					launchingKeys: new Set(),
					onSelectContainer: () => undefined,
					onChangeWhatIfMinutes: () => undefined,
					onGenerateStrategy: () => undefined,
					onApplyStrategy: () => undefined,
					onDismissPreview: () => undefined,
					onResetOverlay: () => undefined,
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
				},
			) as unknown as FakeEl;

			const card = root.findFirst((n) => n.classList.contains("ep-strategy-preview"))!;
			assert.ok(card);
			assert.ok(card.fullText.includes("GPT-5.4"));
			assert.equal(card.fullText.includes("openai/gpt-5.4"), false, "Provider prefix stripped");
			assert.ok(card.fullText.includes("Emeld a napi időt +30 perccel"));
			assert.ok(card.fullText.includes("Ma kezdd a Gráfbejárással."));

			// Action bar strictly BEFORE <details class="ep-sp-changes"> in DOM order!
			const flat: FakeEl[] = card.findAll(() => true);
			const actionsIdx = flat.findIndex((n) => n.classList.contains("ep-sp-actions"));
			const changesIdx = flat.findIndex((n) => n.tagName === "details" && n.classList.contains("ep-sp-changes"));
			assert.ok(actionsIdx >= 0 && changesIdx > actionsIdx, "Action bar MUST appear before <details class='ep-sp-changes'>");

			// Miért ez a terv? toggles explanation inline
			const whyBtn = card.findFirst((n) => n.tagName === "button" && n.textContent === "Miért ez a terv?")!;
			const expl = card.findFirst((n) => n.classList.contains("ep-sp-explanation"))!;
			assert.equal(whyBtn.getAttribute("aria-expanded"), "false");
			assert.equal(expl.hidden, true);
			whyBtn.click();
			assert.equal(whyBtn.getAttribute("aria-expanded"), "true");
			assert.equal(expl.hidden, false);
			assert.ok(expl.fullText.includes("Részletes helyzetkép a tárgyról."));

			// Grouped weight list has 0 repeated course prefix per topic row
			const topicRows = card.findAll((n) => n.classList.contains("ep-sp-change-row"));
			assert.equal(topicRows.length, 2);
			assert.equal(topicRows[0]!.fullText.includes("Algoritmusok ·"), false, "No repeated course prefix on topic row");
			ac.abort();
		});
	});

	it("T11: Static CSS compliance (0 transition:all, 0 scale(0), 0 bare ease-in, 4-rule host dialog :has() chain, .light & reduced-motion)", () => {
		const css = fs.readFileSync(path.join(PROJECT_ROOT, "src", "styles.css"), "utf8");
		assert.equal(/transition\s*:\s*all\b/i.test(css), false, "Zero transition: all allowed");
		assert.equal(/scale\(\s*0\s*\)/i.test(css), false, "Zero scale(0) allowed");
		assert.equal(/\bease-in\b(?!-out)/i.test(css), false, "Zero bare ease-in allowed");

		// 4-rule host dialog :has() contract + course dialog width unlock
		assert.ok(css.includes("[data-plugin-ui-dialog]:has(.ep-dialog-topic)"));
		assert.ok(css.includes("[data-plugin-ui-dialog]:has(.ep-dialog-topic) > [data-plugin-ui-dialog-scroll]"));
		assert.ok(css.includes("[data-plugin-ui-dialog]:has(.ep-dialog-topic) > [data-plugin-ui-dialog-scroll] > div"));
		assert.ok(css.includes("[data-plugin-ui-dialog]:has(.ep-dialog-course)"));
		assert.match(css, /\.ep-dialog-header[\s\S]*?padding-right\s*:\s*44px/);

		// BLOCKER 1 regression: .ep-dialog-topic uses flex column (NEVER 5-row auto-placed CSS grid that shifts rows when .ep-inline-error is hidden!)
		const topicRuleMatch = /\.ep-dialog-topic\s*\{([^}]*)\}/.exec(css);
		assert.ok(topicRuleMatch, ".ep-dialog-topic rule exists");
		assert.match(topicRuleMatch[1]!, /display\s*:\s*flex/);
		assert.match(topicRuleMatch[1]!, /flex-direction\s*:\s*column/);
		assert.equal(/grid-template-rows/.test(topicRuleMatch[1]!), false, ".ep-dialog-topic must NOT use auto-placed grid-template-rows");
		assert.match(css, /\.ep-dialog-topic\s+\.ep-dialog-body\s*\{[^}]*flex\s*:\s*1\s+1\s+auto/);

		// Light mode + reduced motion + hover fine guard + W2 active/reduced-motion parity
		assert.ok(css.includes(".light"));
		assert.ok(css.includes("prefers-reduced-motion: reduce"));
		assert.ok(css.includes("(hover: hover)"));
		assert.match(css, /\.ep-today-slip-btn:active,\s*\.ep-roadmap-slip-btn:active/);
		const rmSection = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
		assert.ok(rmSection.includes(".ep-popover-link-btn"));
		assert.ok(rmSection.includes(".ep-exam-menu-item"));
		assert.ok(rmSection.includes(".ep-today-slip-btn:active"));
	});

	it("T12: What-If slider supports 8h (480 min) max and preserves >240 min effectiveActiveDayMinutes", async () => {
		const cal = {
			...computeUserPaceCalibration({
				dailyActiveMinutes: new Map(),
				completedTopicMinutes: [],
				todayIso: "2026-06-01",
			}),
			effectiveActiveDayMinutes: 360,
		};
		const roadmap = simulateMultiExamRoadmap({
			todayIso: "2026-06-01",
			exams: [
				{
					containerId: "c-1",
					containerName: "Algoritmusok",
					containerColor: "#3b82f6",
					sourceKind: "manual",
					examDate: "2026-06-15",
					bufferDays: 1,
					dailyTarget: 0,
					items: makeRoadmapItems("c-1", 10),
				},
			],
			calibration: cal,
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});

		await withFakeDom(() => {
			const minimalSnap = {
				todayIso: "2026-06-01",
				practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
				smartDashboard: { totalDuePracticeCount: 0 },
				adaptiveRoadmap: roadmap,
			} as unknown as PlannerSnapshot;

			const { ctx } = makeMockFrontendCtx({
				getSnapshot: () => minimalSnap,
				onCall: async () => minimalSnap,
			});

			const changedValues: Array<number | null> = [];
			const ac = new AbortController();
			const root = renderRoadmapView(
				ctx,
				minimalSnap,
				{
					selectedContainerId: "c-1",
					whatIfMinutes: null,
					strategyPreview: null,
					generatingStrategy: false,
					applyingStrategy: false,
				},
				ac.signal,
				{
					launchingKeys: new Set(),
					onSelectContainer: () => undefined,
					onChangeWhatIfMinutes: (mins) => changedValues.push(mins),
					onGenerateStrategy: () => undefined,
					onApplyStrategy: () => undefined,
					onDismissPreview: () => undefined,
					onResetOverlay: () => undefined,
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
				},
			) as unknown as FakeEl;

			const slider = root.findFirst((n) => n.classList.contains("ep-whatif-slider"))!;
			const label = root.findFirst((n) => n.classList.contains("ep-whatif-label"))!;
			assert.ok(slider && label);
			assert.equal(slider.getAttribute("max"), "480", "What-If slider max must be 480 (8h)");
			assert.equal(slider.value, "360", "sliderDefaultMins must not clamp 360 down to 240");
			assert.equal(label.textContent, "360 perc");

			slider.value = "480";
			slider.dispatchEvent(new FakeEvent("input", { target: slider }));
			assert.equal(label.textContent, "480 perc");
			assert.equal(changedValues.at(-1), 480);
			ac.abort();
		});
	});
});
