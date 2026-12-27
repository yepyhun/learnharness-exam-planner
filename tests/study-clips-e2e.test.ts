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
import { activate as activateBackend } from "../src/backend.ts";
import {
	captureRangeToDraftBlocks,
	resolveDraftBlocksForUpload,
} from "../src/clip-capture.ts";
import {
	ClipImageBlobCache,
	renderStudyClipsPanel,
	type ClipsViewState,
} from "../src/clips-view.ts";
import type {
	DeleteStudyClipResult,
	GetStudyClipsResult,
	MoveStudyClipResult,
	PlannerSnapshot,
	ResolveClipTargetResult,
	SaveStudyClipResult,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ep-clips-e2e-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

// Real 1x1 PNG
const SAMPLE_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;

class E2eDomNode {
	nodeType: number;
	nodeName: string;
	tagName: string;
	nodeValue: string | null = null;
	className = "";
	title = "";
	value = "";
	selected = false;
	hidden = false;
	disabled = false;
	attrs = new Map<string, string>();
	style: Record<string, string> = {};
	childNodes: E2eDomNode[] = [];
	parentNode: E2eDomNode | null = null;
	listeners = new Map<string, Array<(ev?: unknown) => void>>();

	constructor(nodeType: number, name: string, text?: string) {
		this.nodeType = nodeType;
		this.nodeName = name;
		this.tagName = nodeType === 1 ? name.toUpperCase() : "";
		if (text !== undefined) this.nodeValue = text;
	}

	get children(): E2eDomNode[] {
		return this.childNodes.filter((c) => c.nodeType === 1);
	}

	get textContent(): string {
		if (this.nodeType === 3) return this.nodeValue ?? "";
		return this.childNodes.map((c) => c.textContent).join("");
	}

	set textContent(v: string) {
		if (this.nodeType === 3) {
			this.nodeValue = v;
		} else {
			this.childNodes = v ? [new E2eDomNode(3, "#text", v)] : [];
			for (const c of this.childNodes) c.parentNode = this;
		}
	}

	get classList() {
		return { contains: (cls: string) => this.className.split(/\s+/).includes(cls) };
	}

	get src(): string {
		return this.attrs.get("src") ?? "";
	}

	get alt(): string {
		return this.attrs.get("alt") ?? "";
	}

	setAttribute(k: string, v: string): void {
		if (k === "class") this.className = v;
		if (k === "title") this.title = v;
		this.attrs.set(k, v);
	}

	getAttribute(k: string): string | null {
		if (k === "class") return this.className || this.attrs.get("class") || null;
		if (k === "title" && this.title) return this.title;
		return this.attrs.get(k) ?? null;
	}

	appendChild(child: E2eDomNode): E2eDomNode {
		if (child.nodeType === 11) {
			for (const c of [...child.childNodes]) this.appendChild(c);
			return child;
		}
		if (child.parentNode) child.remove();
		child.parentNode = this;
		this.childNodes.push(child);
		return child;
	}

	append(...nodes: Array<E2eDomNode | string>): void {
		for (const n of nodes) {
			this.appendChild(typeof n === "string" ? new E2eDomNode(3, "#text", n) : n);
		}
	}

	insertBefore(child: E2eDomNode, ref: E2eDomNode | null): E2eDomNode {
		if (!ref) return this.appendChild(child);
		if (child.parentNode) child.remove();
		const idx = this.childNodes.indexOf(ref);
		if (idx === -1) return this.appendChild(child);
		child.parentNode = this;
		this.childNodes.splice(idx, 0, child);
		return child;
	}

	remove(): void {
		if (!this.parentNode) return;
		const idx = this.parentNode.childNodes.indexOf(this);
		if (idx !== -1) this.parentNode.childNodes.splice(idx, 1);
		this.parentNode = null;
	}

	replaceWith(...nodes: E2eDomNode[]): void {
		if (!this.parentNode) return;
		const p = this.parentNode;
		for (const n of nodes) p.insertBefore(n, this);
		this.remove();
	}

	replaceChildren(...nodes: E2eDomNode[]): void {
		for (const c of this.childNodes) c.parentNode = null;
		this.childNodes = [];
		for (const n of nodes) this.appendChild(n);
	}

	cloneNode(deep = false): E2eDomNode {
		const copy = new E2eDomNode(this.nodeType, this.nodeName, this.nodeValue ?? undefined);
		copy.className = this.className;
		copy.title = this.title;
		copy.attrs = new Map(this.attrs);
		if (deep) {
			for (const c of this.childNodes) copy.appendChild(c.cloneNode(true));
		}
		return copy;
	}

	addEventListener(type: string, fn: (ev?: unknown) => void, opts?: { signal?: AbortSignal }): void {
		if (opts?.signal?.aborted) return;
		const arr = this.listeners.get(type) ?? [];
		arr.push(fn);
		this.listeners.set(type, arr);
		opts?.signal?.addEventListener(
			"abort",
			() => {
				const list = this.listeners.get(type);
				if (!list) return;
				const idx = list.indexOf(fn);
				if (idx !== -1) list.splice(idx, 1);
			},
			{ once: true },
		);
	}

	click(): void {
		if (this.disabled) return;
		for (const fn of [...(this.listeners.get("click") ?? [])]) fn();
	}

	matches(selector: string): boolean {
		if (this.nodeType !== 1) return false;
		return selector.split(",").some((part) => matchSel(this, part.trim()));
	}

	closest(selector: string): E2eDomNode | null {
		let cur: E2eDomNode | null = this;
		while (cur) {
			if (cur.nodeType === 1 && cur.matches(selector)) return cur;
			cur = cur.parentNode;
		}
		return null;
	}

	querySelectorAll(selector: string): E2eDomNode[] {
		const out: E2eDomNode[] = [];
		const walk = (n: E2eDomNode) => {
			for (const c of n.childNodes) {
				if (c.nodeType === 1) {
					if (c.matches(selector)) out.push(c);
					walk(c);
				}
			}
		};
		walk(this);
		return out;
	}

	querySelector(selector: string): E2eDomNode | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}

	findAll(pred: (n: E2eDomNode) => boolean, out: E2eDomNode[] = []): E2eDomNode[] {
		if (pred(this)) out.push(this);
		for (const c of this.childNodes) c.findAll(pred, out);
		return out;
	}

	get fullText(): string {
		if (this.nodeType === 3) return this.nodeValue ?? "";
		return this.childNodes.map((c) => c.fullText).filter(Boolean).join(" ");
	}
}

function matchSel(el: E2eDomNode, sel: string): boolean {
	if (sel.includes(" ")) {
		const parts = sel.split(/\s+/);
		if (!matchCompound(el, parts[parts.length - 1]!)) return false;
		let cur = el.parentNode;
		let idx = parts.length - 2;
		while (cur && idx >= 0) {
			if (cur.nodeType === 1 && matchCompound(cur, parts[idx]!)) idx -= 1;
			cur = cur.parentNode;
		}
		return idx < 0;
	}
	return matchCompound(el, sel);
}

function matchCompound(el: E2eDomNode, sel: string): boolean {
	let rest = sel;
	const tagMatch = /^[a-z0-9-]+/i.exec(rest);
	if (tagMatch) {
		if (el.tagName !== tagMatch[0].toUpperCase()) return false;
		rest = rest.slice(tagMatch[0].length);
	}
	while (rest.length > 0) {
		if (rest.startsWith(".")) {
			const m = /^\.([a-z0-9_-]+)/i.exec(rest);
			if (!m || !el.classList.contains(m[1]!)) return false;
			rest = rest.slice(m[0].length);
		} else if (rest.startsWith("[")) {
			const m = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]/i.exec(rest);
			if (!m) return false;
			const actual = el.getAttribute(m[1]!);
			if (m[2] !== undefined ? actual !== m[2] : actual === null) return false;
			rest = rest.slice(m[0].length);
		} else {
			return false;
		}
	}
	return true;
}

function el(tag: string, attrs: Record<string, string> = {}, ...children: Array<E2eDomNode | string>): E2eDomNode {
	const node = new E2eDomNode(1, tag);
	for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
	for (const ch of children) {
		node.appendChild(typeof ch === "string" ? new E2eDomNode(3, "#text", ch) : ch);
	}
	return node;
}

describe("v4.8.0 Teljes láncú E2E: clip-capture -> backend -> disk -> Flipbook -> Forrás ↗ -> undo & cascade", () => {
	it("valódi fájlrendszeren végigfuttatja a teljes rögzítés, tárolás, Flipbook olvasás, Forrás ↗, áthelyezés, visszavonás és cascade törlés folyamatát", async () => {
		const dataDir = makeTempDir();
		const chatId = "chat-e2e-micro";
		const msgId = "msg_e2e_1";

		// Valódi ChatRecord thinking + text + send_to_user (2. Mermaid a send_to_user-ben!)
		const session: ChatRecord = {
			id: chatId,
			title: "Mikroökonómia tanulás",
			kind: "teach",
			updatedAt: "2026-06-15T10:00:00.000Z",
			messages: [
				{
					id: msgId,
					role: "assistant",
					stopReason: "toolUse",
					content: [
						{ type: "thinking", thinking: "Belső terv:\n```mermaid\ngraph TD\n  HIDDEN --> NEVER\n```" },
						{ type: "text", text: "Első ábra:\n```mermaid\ngraph LR\n  Q --> P\n```" },
						{
							type: "toolCall",
							id: "tc-out-1",
							name: "send_to_user",
							arguments: { message: "Második ábra:\n```mermaid\nflowchart TD\n  Kereslet --> Egyensuly\n```" },
						},
					],
				},
				{
					id: "tr-out-1",
					role: "toolResult",
					toolCallId: "tc-out-1",
					toolName: "send_to_user",
					isError: false,
					content: [{ type: "text", text: "ok" }],
				},
			],
		} as unknown as ChatRecord;

		const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const backendAbort = new AbortController();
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

		const backendCtx: PluginBackendContext = {
			manifest,
			directory: dataDir,
			dataDirectory: dataDir,
			storage: {} as never,
			signal: backendAbort.signal,
			cleanup: () => undefined,
			learning: {
				directory: dataDir,
				listSessions: (): ChatListItem[] =>
					[{ id: session.id, title: session.title, kind: session.kind, updatedAt: session.updatedAt, busy: false }] as unknown as ChatListItem[],
				getSession: (id: string) => (id === chatId ? session : null),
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
				emit: () => undefined,
			},
		};

		const disposeBackend = activateBackend(backendCtx);
		const callBackend = async <T = unknown>(op: string, input: unknown = {}): Promise<T> => {
			const fn = handlers.get(op);
			assert.ok(fn, `Hiányzó backend RPC: ${op}`);
			return (await fn(input)) as T;
		};

		const docListeners = new Map<string, Array<(ev: unknown) => void>>();
		const g = globalThis as Record<string, unknown>;
		const prevDoc = g.document;
		const prevWin = g.window;
		const prevCreateObj = URL.createObjectURL;
		const prevRevokeObj = URL.revokeObjectURL;
		const createdBlobs: string[] = [];
		const revokedBlobs: string[] = [];
		let blobSeq = 0;
		URL.createObjectURL = () => {
			const u = `blob:e2e-${++blobSeq}`;
			createdBlobs.push(u);
			return u;
		};
		URL.revokeObjectURL = (u: string) => {
			revokedBlobs.push(u);
		};

		const locationState = { hash: "" };
		g.window = { location: locationState };
		g.document = {
			activeElement: null,
			createElement: (tag: string) => new E2eDomNode(1, tag),
			createElementNS: (_ns: string, tag: string) => new E2eDomNode(1, tag),
			createTextNode: (text: string) => new E2eDomNode(3, "#text", text),
			querySelector: () => null,
			querySelectorAll: () => [],
			addEventListener: (type: string, fn: (ev: unknown) => void, opts?: { signal?: AbortSignal }) => {
				if (opts?.signal?.aborted) return;
				const arr = docListeners.get(type) ?? [];
				arr.push(fn);
				docListeners.set(type, arr);
				opts?.signal?.addEventListener(
					"abort",
					() => {
						const list = docListeners.get(type);
						if (!list) return;
						const i = list.indexOf(fn);
						if (i !== -1) list.splice(i, 1);
					},
					{ once: true },
				);
			},
			removeEventListener: () => undefined,
		};

		try {
			// 1. Kurzus + 3 tétel létrehozása + chat bekötése t1-hez
			const s1 = await callBackend<PlannerSnapshot>("save-course", {
				name: "Közgazdaságtan",
				color: "#3b82f6",
				examDate: "2026-07-15",
				todayIso: "2026-06-15",
			});
			const course = s1.state.courses[0]!;
			const s2 = await callBackend<PlannerSnapshot>("bulk-add-topics", {
				courseId: course.id,
				text: "1. Kereslet és kínálat\n2. Piaci egyensúly\n3. Jóléti közgazdaságtan",
				todayIso: "2026-06-15",
			});
			const [t1, t2, t3] = s2.state.topics;
			await callBackend("save-topic", {
				id: t1!.id,
				courseId: course.id,
				title: t1!.title,
				status: "needs_review",
				confidence: 4,
				linkedSessionIds: [chatId],
				todayIso: "2026-06-15",
			});
			await callBackend("save-topic", {
				id: t3!.id,
				courseId: course.id,
				title: t3!.title,
				status: "understood",
				confidence: 9,
				todayIso: "2026-06-15",
			});

			const mainJsonBeforeClips = fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8");

			// 2. Valódi DOM kijelölés: részleges <tbody> táblázat + Mermaid (index 1, send_to_user!) + submitted-images <button><img></button>
			const liveTable = el(
				"table",
				{},
				el("thead", {}, el("tr", {}, el("th", {}, "Fogalom"), el("th", {}, "Jelentés"))),
				el("tbody", {}, el("tr", {}, el("td", {}, "Kereslet"), el("td", {}, "Vásárlási hajlandóság"))),
			);
			const mermaid0 = el("div", { "data-testid": "md-mermaid" }, el("svg", {}));
			const mermaid1 = el("div", { "data-testid": "md-mermaid" }, el("svg", {}));
			const msgPartA = el("div", { "data-source-message-id": msgId }, mermaid0, liveTable);
			const msgPartB = el(
				"div",
				{ "data-source-message-id": msgId },
				mermaid1,
				el(
					"div",
					{ "data-testid": "submitted-images" },
					el("figure", {}, el("button", {}, el("img", { src: SAMPLE_PNG_DATA_URL, alt: "Egyensúlyi pont" }))),
				),
			);
			const transcriptDom = el("div", {}, msgPartA, msgPartB);

			const clonedSelection = new E2eDomNode(11, "#document-fragment");
			clonedSelection.appendChild(liveTable.querySelector("tbody tr")!.cloneNode(true));
			clonedSelection.appendChild(mermaid1.cloneNode(true));
			clonedSelection.appendChild(msgPartB.querySelector('[data-testid="submitted-images"]')!.cloneNode(true));

			const fakeRange = {
				startContainer: liveTable.querySelector("tbody tr td")!,
				endContainer: msgPartB,
				commonAncestorContainer: transcriptDom,
				cloneRange() {
					return this;
				},
				setStartBefore() {},
				setEndAfter() {},
				cloneContents: () => clonedSelection,
				intersectsNode: (node: unknown) => node === mermaid1,
			} as unknown as Range;

			const draftBlocks = captureRangeToDraftBlocks(
				{ querySelectorAll: (sel: string) => transcriptDom.querySelectorAll(sel) as never },
				fakeRange,
				{ sourceMessageId: msgId, text: "fallback" },
			);
			const uploadBlocks = await resolveDraftBlocksForUpload(draftBlocks);

			// 3. resolve-clip-target -> auto (t1!) -> save-study-clip
			const targetRes = await callBackend<ResolveClipTargetResult>("resolve-clip-target", { chatId });
			assert.equal(targetRes.status, "auto");
			if (targetRes.status !== "auto") throw new Error("expected auto");
			assert.equal(targetRes.topicId, t1!.id);

			const saved1 = await callBackend<SaveStudyClipResult>("save-study-clip", {
				courseId: targetRes.courseId,
				topicId: targetRes.topicId,
				sourceChatId: chatId,
				sourceMessageId: msgId,
				blocks: uploadBlocks,
			});
			assert.equal(saved1.clip.blocks.length, 2); // merged table + resolved send_to_user mermaid, then PNG image
			const mdBlock = saved1.clip.blocks[0] as { kind: "markdown"; markdown: string };
			assert.ok(mdBlock.markdown.includes("| Fogalom | Jelentés |"), "<thead> visszaállítva!");
			assert.ok(mdBlock.markdown.includes("Kereslet --> Egyensuly"), "send_to_user 2. Mermaid feloldva!");
			assert.equal(mdBlock.markdown.includes("HIDDEN"), false, "thinking blokk kizárva!");

			const imgBlock = saved1.clip.blocks[1] as { kind: "image"; imageId: string; mime: string };
			const imgDiskPath = path.join(dataDir, "clip-images", `${imgBlock.imageId}.png`);
			assert.equal(fs.existsSync(imgDiskPath), true, "valódi PNG fájl lemezen");
			assert.equal(fs.existsSync(path.join(dataDir, "study-clips.json")), true);
			assert.equal(fs.existsSync(path.join(dataDir, "study-clips.json.bak")), true);
			assert.equal(
				fs.readFileSync(path.join(dataDir, "exam-planner.json"), "utf8"),
				mainJsonBeforeClips,
				"exam-planner.json érintetlen marad a clip mentés során!",
			);

			// Második mentés t3-hoz (t2 üres marad -> Flipbook átugorja t2-t!)
			const savedT3 = await callBackend<SaveStudyClipResult>("save-study-clip", {
				courseId: course.id,
				topicId: t3!.id,
				blocks: [{ kind: "markdown", markdown: "Pareto-hatékonyság definíció" }],
			});

			// 4. Flipbook UI render + get-clip-image + LRU Blob + ←/→ nav + Csak gyenge tételek + Forrás ↗
			const snapNow = await callBackend<PlannerSnapshot>("get-state", { todayIso: "2026-06-15" });
			const activationAbort = new AbortController();
			const viewMountAbort = new AbortController();
			let currentPath = "/plugins/exam-planner/planner";
			const mountedMarkdowns: string[] = [];

			const frontendCtx = {
				signal: activationAbort.signal,
				call: <T = unknown>(op: string, input?: unknown) => callBackend<T>(op, input),
				app: {
					pathname: () => currentPath,
					openSession: (id: string) => {
						// Szimuláljuk a valódi host navigációt: a nézet mountSignal AZONNAL abortál,
						// majd 20ms múlva beáll a /chat/<id> útvonal!
						viewMountAbort.abort();
						setTimeout(() => {
							currentPath = `/chat/${encodeURIComponent(id)}`;
						}, 20);
					},
				},
				ui: {
					mountButton: (slot: E2eDomNode, props: { label: string; onClick?: () => void }) => {
						const b = new E2eDomNode(1, "button");
						b.textContent = props.label;
						if (props.onClick) b.addEventListener("click", props.onClick);
						slot.appendChild(b);
						return { update: () => undefined, dispose: () => undefined };
					},
					mountMarkdown: (slot: E2eDomNode, props: { text: string }) => {
						mountedMarkdowns.push(props.text);
						const d = new E2eDomNode(1, "div");
						d.textContent = props.text;
						slot.appendChild(d);
						return { update: () => undefined, dispose: () => undefined };
					},
					openMenu: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: () => ({ update: () => undefined, dispose: () => undefined }),
				},
			} as unknown as PluginFrontendContext;

			const viewState: ClipsViewState = { focusedTopicId: null, weakOnly: false, search: "" };
			const blobCache = new ClipImageBlobCache(40);
			const panel = renderStudyClipsPanel(
				frontendCtx,
				{
					course,
					allCourses: snapNow.state.courses,
					allTopics: snapNow.state.topics,
					projectionsByKey: snapNow.smartDashboard.projectionsByKey,
					targetRetention: snapNow.practiceSettings.targetRetention,
					viewState,
					blobCache,
				},
				viewMountAbort.signal,
			) as unknown as E2eDomNode;

			// Várunk a get-study-clips + get-clip-image betöltésre
			await new Promise((r) => setTimeout(r, 30));

			assert.equal(panel.querySelector('[data-ep-clips-counter="true"]')?.textContent, "1 / 2");
			assert.ok(mountedMarkdowns.some((m) => m.includes("Kereslet --> Egyensuly")));
			assert.equal(createdBlobs.length, 1);

			// ArrowRight -> ugrik t3-ra (t2 üres -> átugorva!)
			for (const fn of [...(docListeners.get("keydown") ?? [])]) {
				fn({ key: "ArrowRight", preventDefault: () => undefined });
			}
			assert.equal(viewState.focusedTopicId, t3!.id);
			assert.equal(panel.querySelector('[data-ep-clips-counter="true"]')?.textContent, "2 / 2");

			// Csak gyenge tételek toggle -> t3 (understood, conf=9) kiszűrve, csak t1 marad (1 / 1)!
			panel.querySelector('[data-ep-clips-weak-toggle="true"]')!.click();
			assert.equal(viewState.weakOnly, true);
			assert.equal(panel.querySelector('[data-ep-clips-counter="true"]')?.textContent, "1 / 1");
			assert.equal(viewState.focusedTopicId, t1!.id);

			// Forrás ↗ kattintás -> viewMountAbort AZONNAL abortál, de ctx.signal túléli és beállítja #message-<msgId>-t!
			const srcBtn = panel.querySelector('[data-ep-clip-source="true"]')!;
			assert.ok(srcBtn);
			srcBtn.click();
			assert.equal(viewMountAbort.signal.aborted, true, "A nézet mountSignal navigációkor abortált");
			await new Promise((r) => setTimeout(r, 90));
			assert.equal(locationState.hash, `#${encodeURIComponent(`message-${msgId}`)}`);

			// Unmount Blob cache takarítás
			blobCache.revokeAll();
			assert.deepEqual(revokedBlobs, createdBlobs);

			// 5. move-study-clip (saved1 -> t2), delete-study-clip (undo savedT3), cascade delete-topic (t2) -> 0 árva kép!
			const moved = await callBackend<MoveStudyClipResult>("move-study-clip", {
				clipId: saved1.clip.id,
				targetCourseId: course.id,
				targetTopicId: t2!.id,
			});
			assert.equal(moved.clip.topicId, t2!.id);

			const undone = await callBackend<DeleteStudyClipResult>("delete-study-clip", { clipId: savedT3.clip.id });
			assert.equal(undone.deleted, true);
			assert.equal(undone.summary.totalClips, 1);

			await callBackend("delete-topic", { id: t2!.id, todayIso: "2026-06-15" });
			assert.equal(fs.existsSync(imgDiskPath), false, "cascade delete-topic törölte az árva PNG fájlt!");
			const remainingFiles = fs.readdirSync(path.join(dataDir, "clip-images"));
			assert.deepEqual(remainingFiles, [], "0 árva képfájl a clip-images/ mappában");

			const finalClips = await callBackend<GetStudyClipsResult>("get-study-clips", { courseId: course.id });
			assert.equal(finalClips.clips.length, 0);
			assert.equal(finalClips.summary.totalClips, 0);
		} finally {
			backendAbort.abort();
			if (typeof disposeBackend === "function") disposeBackend();
			URL.createObjectURL = prevCreateObj;
			URL.revokeObjectURL = prevRevokeObj;
			if (prevDoc === undefined) delete g.document;
			else g.document = prevDoc;
			if (prevWin === undefined) delete g.window;
			else g.window = prevWin;
		}
	});
});
