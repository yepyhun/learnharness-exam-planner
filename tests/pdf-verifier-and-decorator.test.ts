import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
	ChatListItem,
	GraphSnapshot,
	ModelCatalogResponse,
	PluginBackendContext,
	PluginFrontendContext,
	PluginInference,
	PluginManifest,
} from "learnharness-plugin-api";

type AssistantMessage = Awaited<ReturnType<PluginInference["complete"]>>;
import { activate } from "../src/backend.ts";
import {
	CITATION_KEY_PREFIX,
	registerCitationDecorator,
	type HostInlineDecorator,
} from "../src/citation-decorator.ts";
import {
	buildCitationDecoratorKey,
	matchQuoteAgainstPageText,
	parseSourceCitations,
} from "../src/pdf-verifier.ts";
import type { PlannerSnapshot } from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ep-b2-cite-"): string {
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

function makeMinimalPng(width = 400, height = 300): Buffer {
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdrLen = Buffer.alloc(4);
	ihdrLen.writeUInt32BE(13, 0);
	const ihdrType = Buffer.from("IHDR", "ascii");
	const ihdrData = Buffer.alloc(13);
	ihdrData.writeUInt32BE(width, 0);
	ihdrData.writeUInt32BE(height, 4);
	ihdrData[8] = 8;
	ihdrData[9] = 6;
	const ihdrCrc = Buffer.alloc(4);
	const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
	return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, iend]);
}

function createBackendForCitations(dataDirectory: string, visionMarkdown = "A gyors Fourier-transzformáció O(n log n) futásidejű algoritmus.") {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const abortController = new AbortController();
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
	const sessions: ChatListItem[] = [
		{
			id: "chat-alg",
			title: "Algoritmusok",
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-01T00:00:00.000Z",
			kind: "teach",
			messageCount: 4,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		},
	];
	const catalog: ModelCatalogResponse = {
		models: [
			{
				id: "gpt-4o",
				name: "GPT-4o",
				provider: "openai",
				reasoning: false,
				input: ["text", "image"],
				supportedLevels: [],
				cost: null,
				contextWindow: 128000,
				maxTokens: 4096,
			},
		],
		defaults: { model: { provider: "openai", id: "gpt-4o" } },
		rolePins: {} as ModelCatalogResponse["rolePins"],
		slots: { strong: null, cheap: null, vision: { model: { provider: "openai", id: "gpt-4o" } } } as unknown as ModelCatalogResponse["slots"],
		providers: [{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: true }],
	};

	const ctx = {
		manifest: {
			apiVersion: 1,
			id: "exam-planner",
			name: "Exam Planner",
			version: "4.11.0",
			minAppVersion: "0.8.0",
		} as PluginManifest,
		directory: dataDirectory,
		dataDirectory,
		signal: abortController.signal,
		cleanup: () => {},
		learning: {
			directory: dataDirectory,
			listSessions: () => sessions,
			getSession: () => null,
			graph: () => graph,
			readGraphFile: () => [],
		},
		inference: {
			catalog: async () => catalog,
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async (): Promise<AssistantMessage> => ({
				role: "assistant",
				api: "openai-responses",
				provider: "openai",
				model: "gpt-4o",
				content: [{ type: "text", text: JSON.stringify({ markdown: visionMarkdown, figures: [] }) }],
				stopReason: "stop",
				timestamp: Date.now(),
				usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			}),
		},
		agents: {},
		workers: {},
		createBackgroundTool: () => {
			throw new Error("unused");
		},
		registerInstructions: () => () => {},
		registerTools: () => () => {},
		registerQuestionType: () => () => {},
		registerProblemType: () => () => {},
		handle: (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
			handlers.set(name, fn);
			return () => {
				handlers.delete(name);
			};
		},
		events: { on: () => () => {}, emit: () => {} },
	} as unknown as PluginBackendContext;

	const dispose = activate(ctx);
	return {
		async call<T = unknown>(name: string, input?: unknown): Promise<T> {
			const fn = handlers.get(name);
			assert.ok(fn, `missing handler ${name}`);
			return (await fn(input)) as T;
		},
		dispose() {
			abortController.abort();
			dispose();
		},
	};
}

class FakeEl {
	tagName: string;
	className = "";
	textContent = "";
	title = "";
	disabled = false;
	src = "";
	alt = "";
	children: FakeEl[] = [];
	attrs = new Map<string, string>();
	style: Record<string, string> = {};
	listeners = new Map<string, Array<() => void>>();
	constructor(tag: string) {
		this.tagName = tag.toLowerCase();
	}
	appendChild(c: FakeEl) {
		this.children.push(c);
		return c;
	}
	append(...items: Array<FakeEl | string>) {
		for (const item of items) {
			if (typeof item === "string") {
				const t = new FakeEl("#text");
				t.textContent = item;
				this.children.push(t);
			} else {
				this.children.push(item);
			}
		}
	}
	replaceChildren(...items: Array<FakeEl | string>) {
		this.children = [];
		this.append(...items);
	}
	setAttribute(k: string, v: string) {
		this.attrs.set(k, v);
		if (k === "src") this.src = v;
		if (k === "alt") this.alt = v;
	}
	getAttribute(k: string) {
		return this.attrs.get(k) ?? null;
	}
	addEventListener(type: string, fn: () => void) {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	click() {
		for (const fn of this.listeners.get("click") ?? []) fn();
	}
	textAll(): string {
		return this.textContent + this.children.map((c) => c.textAll()).join(" ");
	}
	findAll(pred: (el: FakeEl) => boolean): FakeEl[] {
		const out: FakeEl[] = [];
		if (pred(this)) out.push(this);
		for (const c of this.children) out.push(...c.findAll(pred));
		return out;
	}
}

describe("pdf-verifier: pipe-free parser + deterministic verify-source-citations RPC", () => {
	it("parses pipe-free citations inside GFM tables, with quotes and optional #src_id, and builds W3 keys <= 43 chars", () => {
		const md =
			'| Fogalom | Hivatkozás |\n| --- | --- |\n| FFT | [Forrás: Analízis, 2. rész, p. 12 — "A konvolúció szorzássá alakul"] |\n| Gráf | [Forrás: Analízis (#src_abc123), p. 4] |';
		const parsed = parseSourceCitations(md);
		assert.equal(parsed.length, 2);
		assert.equal(parsed[0]!.title, "Analízis, 2. rész");
		assert.equal(parsed[0]!.page, 12);
		assert.equal(parsed[0]!.quote, "A konvolúció szorzássá alakul");
		assert.equal(parsed[0]!.raw.includes("|"), false);
		assert.equal(parsed[1]!.title, "Analízis");
		assert.equal(parsed[1]!.sourceIdHint, "src_abc123");
		assert.equal(parsed[1]!.page, 4);

		const longestKey = buildCitationDecoratorKey("needs_vision_check", parsed[0]!.hash);
		assert.ok(longestKey.startsWith(`${CITATION_KEY_PREFIX}needs_vision_check:`));
		assert.ok(longestKey.length > 30, "W3: key must NOT be truncated to 30 chars");
		assert.ok(longestKey.length <= 45 && longestKey.length <= 256);

		// Anti-hallucination: scattered unrelated words from different paragraphs must NOT pass >= 0.80 coverage
		const scatteredPage =
			"A mátrix szerepe a lineáris terekben sokrétű. " +
			"Hosszú bekezdés teljesen más témáról, sorozatokról és határértékekről, integrálokról és differenciálásról. " +
			"A szorzás folyamata több lépésből áll. " +
			"Később a vektor szerkezete kerül bemutatásra. " +
			"Végül a bázis és a dimenzió külön fejezetben szerepel.";
		const fabricated = matchQuoteAgainstPageText("mátrix szorzás vektor bázis dimenzió", scatteredPage);
		assert.equal(fabricated.matched, false, "scattered unrelated words must fail quote verification");

		// Genuine quote with minor OCR glitch passes >= 0.80 local coverage
		const realPage = "Minden valós szimmetrikus mátrix orto-gonálisan diagonalizálható valós sajátértékekkel.";
		const ocrQuote = matchQuoteAgainstPageText(
			"Minden valos szimmetrikus matrix ortogonalisan diagonalizalhato valos sajatertekekkel",
			realPage,
		);
		assert.equal(ocrQuote.matched, true);
	});

	it("verifies sources deterministically: verified, quote_mismatch, page_verified, needs_vision_check, page_out_of_range, ambiguous_source, source_not_found, and Vision cache priority", async () => {
		const dir = makeTempDir();
		const backend = createBackendForCitations(dir);
		try {
			const snap1 = await backend.call<PlannerSnapshot>("save-course", {
				name: "Algoritmusok",
				examDate: "2026-06-20",
				color: "#22c55e",
			});
			const courseId = snap1.state.courses[0]!.id;
			const snap2 = await backend.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Fourier-transzformáció",
			});
			const topicId = snap2.state.topics[0]!.id;
			await backend.call("link-topic-session", { topicId, chatId: "chat-alg" });

			const pdfBytes = Buffer.from("%PDF-1.7\n% alg\n", "ascii");
			const md1 = [
				"--- Page 1 ---",
				"A diszkrét Fourier-transzformáció során az idő-tartományból a frekvencia-tartományba való áttérés gyorsan kiszámítható.",
				"--- Page 2 ---",
				"Rövid",
			].join("\n");
			const sA = await backend.call<PlannerSnapshot>("save-course-source", {
				courseId,
				title: "Algoritmus Jegyzet",
				kind: "pdf",
				dataBase64: pdfBytes.toString("base64"),
				markdown: md1,
				totalPages: 3, // page 3 is missing -> image_only
			});
			const srcIdA = sA.state.courses[0]!.sources![0]!.id;

			// Add a duplicate-titled source to test ambiguity + #src_id disambiguation
			const sB = await backend.call<PlannerSnapshot>("save-course-source", {
				courseId,
				title: "Algoritmus Jegyzet",
				kind: "pdf",
				dataBase64: Buffer.from("%PDF-1.7\n% alg 2\n", "ascii").toString("base64"),
				markdown: "--- Page 1 ---\n" + "Teljesen más szöveg amely több mint nyolcvan karakter hosszú a tesztelés kedvéért és pont.",
				totalPages: 1,
			});
			const srcIdB = sB.state.courses[0]!.sources![1]!.id;
			assert.notEqual(srcIdA, srcIdB);

			// Unique-titled third source
			await backend.call<PlannerSnapshot>("save-course-source", {
				courseId,
				title: "Gráfelmélet Kézikönyv",
				kind: "pdf",
				dataBase64: Buffer.from("%PDF-1.7\n% grf\n", "ascii").toString("base64"),
				markdown: "--- Page 1 ---\n" + "A Dijkstra-algoritmus nemnegatív él-súlyú gráfokban találja meg a legrövidebb utakat részletesen.",
				totalPages: 2,
			});

			const sampleText = [
				`[Forrás: Algoritmus Jegyzet, p. 1]`, // ambiguous!
				`[Forrás: Algoritmus Jegyzet (#${srcIdA}), p. 1 — "időtartományból a frekvenciatartományba való áttérés gyorsan"]`, // verified (hyphen/accent normalized)
				`[Forrás: Algoritmus Jegyzet (#${srcIdA}), p. 1 — "teljesen kitalált mondat ami nincs ott"]`, // quote_mismatch
				`[Forrás: Algoritmus Jegyzet (#${srcIdA}), p. 3]`, // needs_vision_check (image_only)
				`[Forrás: Algoritmus Jegyzet (#${srcIdA}), p. 99]`, // page_out_of_range
				`[Forrás: Ismeretlen Könyv, p. 1]`, // source_not_found
				`[Forrás: Grafelmelet Kezikonyv, p. 1]`, // accent-folded unique -> page_verified
				`[Forrás: Grafelmelet Kezikonyv, p. 1 — "Dijkstra-algoritmus nemnegativ elsulyu grafokban talalja meg a legrovidebb utakat"]`, // >=0.80 coverage -> verified
			].join("\n");
			const citations = parseSourceCitations(sampleText);
			assert.equal(citations.length, 8);

			const res = await backend.call<{
				boundCourseId: string | null;
				results: Record<string, { status: string; sourceLayer?: string; sourceKind?: "md" | "pdf" }>;
			}>("verify-source-citations", {
				chatId: "chat-alg",
				citations,
			});
			assert.equal(res.boundCourseId, courseId);
			assert.equal(res.results[citations[0]!.hash]?.status, "ambiguous_source");
			assert.equal(res.results[citations[1]!.hash]?.status, "verified");
			assert.equal(res.results[citations[1]!.hash]?.sourceKind, "pdf");
			assert.equal(res.results[citations[1]!.hash]?.sourceLayer, "pdf_text");
			assert.equal(res.results[citations[2]!.hash]?.status, "quote_mismatch");
			assert.equal(res.results[citations[3]!.hash]?.status, "needs_vision_check");
			assert.equal(res.results[citations[4]!.hash]?.status, "page_out_of_range");
			assert.equal(res.results[citations[5]!.hash]?.status, "source_not_found");
			assert.equal(res.results[citations[6]!.hash]?.status, "page_verified");
			assert.equal(res.results[citations[7]!.hash]?.status, "verified");

			// Now populate Vision cache for page 3 of srcIdA -> re-verify checks visionCache FIRST!
			await backend.call("process-pdf-page-vision", {
				courseId,
				sourceId: srcIdA,
				page: 3,
				pngBase64: makeMinimalPng().toString("base64"),
			});
			const visionCite = parseSourceCitations(
				`[Forrás: Algoritmus Jegyzet (#${srcIdA}), p. 3 — "O(n log n) futásidejű algoritmus"]\n[Forrás: Algoritmus Jegyzet (#${srcIdA}), p. 3]`,
			);
			const resVision = await backend.call<{
				results: Record<string, { status: string; sourceLayer?: string }>;
			}>("verify-source-citations", {
				chatId: "chat-alg",
				citations: visionCite,
			});
			assert.equal(resVision.results[visionCite[0]!.hash]?.status, "verified");
			assert.equal(resVision.results[visionCite[0]!.hash]?.sourceLayer, "vision_cache");
			assert.equal(resVision.results[visionCite[1]!.hash]?.status, "page_verified");
			assert.equal(resVision.results[visionCite[1]!.hash]?.sourceLayer, "vision_cache");

			// Unbound chat returns null boundCourseId
			const unbound = await backend.call<{ boundCourseId: string | null }>("verify-source-citations", {
				chatId: "chat-unbound",
				citations: visionCite,
			});
			assert.equal(unbound.boundCourseId, null);
		} finally {
			backend.dispose();
		}
	});
});

describe("citation-decorator: sync match, 120ms debounce + dedup, negative cache, popover deferred refresh, 409 backoff + LRU", () => {
	it("enforces pathname gate, debounced batch dedup, error negative-cache, deferred refresh during popover, and 409 retry + Vision-javítás", async () => {
		const prevDocument = (globalThis as { document?: unknown }).document;
		(globalThis as { document?: unknown }).document = {
			createElement: (tag: string) => new FakeEl(tag),
			createTextNode: (text: string) => {
				const n = new FakeEl("#text");
				n.textContent = text;
				return n;
			},
		};

		try {
			let pathname = "/plugins/exam-planner";
			const registeredRef: { current: HostInlineDecorator | null } = { current: null };
			let refreshCount = 0;
			let verifyRpcCalls = 0;
			let failNextVerify = false;
			let renderAttempts = 0;
			let visionCalls = 0;
			const popoverRef: { onClose?: () => void | Promise<void>; root: FakeEl | null } = { root: null };
			const backoffDelays: number[] = [];

			const ac = new AbortController();
			const fakePng = makeMinimalPng(320, 240).toString("base64");
			const fakePdf = Buffer.from("%PDF-1.7\n% sample\n", "ascii");

			const ctx = {
				signal: ac.signal,
				app: { pathname: () => pathname },
				onNotification: () => () => {},
				registerInlineDecorator: (dec: HostInlineDecorator) => {
					registeredRef.current = dec;
					return () => {
						registeredRef.current = null;
					};
				},
				refreshInlineDecorators: () => {
					refreshCount += 1;
				},
				documents: {
					toMarkdown: async () => ({ name: "x.pdf", markdown: "", notices: [] }),
					renderPdfPage: async (_blob: Blob, opts: { page: number; scale?: number }) => {
						renderAttempts += 1;
						if (renderAttempts <= 2) {
							const err = Object.assign(new Error("409 Document conversion is busy"), { status: 409 });
							throw err;
						}
						return {
							page: opts.page,
							pageCount: 20,
							width: 320,
							height: 240,
							mimeType: "image/png" as const,
							dataBase64: fakePng,
						};
					},
				},
				ui: {
					openPopover: (
						_anchor: HTMLElement,
						props: {
							title: string;
							content: HTMLElement | ((container: HTMLElement, signal: AbortSignal) => void | (() => void));
							onClose?: () => void | Promise<void>;
						},
						options: { signal: AbortSignal },
					) => {
						popoverRef.onClose = props.onClose;
						popoverRef.root = new FakeEl("div");
						if (typeof props.content === "function") {
							props.content(popoverRef.root as unknown as HTMLElement, options.signal);
						} else {
							popoverRef.root.appendChild(props.content as unknown as FakeEl);
						}
						return {
							update() {},
							dispose() {},
						};
					},
					mountButton: (container: HTMLElement, props: { label: string; onClick: () => void | Promise<void> }) => {
						const btn = new FakeEl("button");
						btn.textContent = props.label;
						btn.addEventListener("click", () => void props.onClick());
						(container as unknown as FakeEl).appendChild(btn);
						return {
							update(next: Partial<{ label: string; disabled: boolean }>) {
								if (next.label) btn.textContent = next.label;
								if (next.disabled !== undefined) btn.disabled = next.disabled;
							},
							dispose() {},
						};
					},
				},
				call: async (op: string, input: Record<string, unknown>) => {
					if (op === "verify-source-citations") {
						verifyRpcCalls += 1;
						if (failNextVerify) throw new Error("backend down");
						const cits = input.citations as Array<{ hash: string; page: number }>;
						const results: Record<string, unknown> = {};
						for (const c of cits) {
							results[c.hash] = {
								hash: c.hash,
								status: visionCalls > 0 ? "page_verified" : "needs_vision_check",
								courseId: "c1",
								sourceId: "src_1",
								sourceKind: "pdf",
								sourceTitle: "Algoritmus PDF",
								sourceSha256: "a".repeat(64),
								page: c.page,
								totalPages: 20,
								sourceLayer: visionCalls > 0 ? "vision_cache" : "pdf_text",
								suspectReasons: visionCalls > 0 ? undefined : ["image_only"],
								excerpt: visionCalls > 0 ? "Vision szöveg OK" : "",
							};
						}
						return { boundCourseId: "c1", results };
					}
					if (op === "read-course-source-chunk") {
						return {
							sourceId: "src_1",
							filename: "src_1.pdf",
							mimeType: "application/pdf",
							offset: 0,
							totalBytes: fakePdf.length,
							dataBase64: fakePdf.toString("base64"),
							done: true,
						};
					}
					if (op === "process-pdf-page-vision") {
						visionCalls += 1;
						return {
							cached: false,
							sourceId: "src_1",
							page: 2,
							entry: {
								page: 2,
								markdown: "Vision szöveg OK",
								figures: [],
								processedAt: new Date().toISOString(),
								model: "openai/gpt-4o",
								sourceSha256: "a".repeat(64),
							},
						};
					}
					throw new Error(`unexpected op ${op}`);
				},
			} as unknown as PluginFrontendContext;

			const controller = registerCitationDecorator(ctx, {
				debounceMs: 20,
				sleep: async (ms: number) => {
					backoffDelays.push(ms);
				},
			});

			const registered = registeredRef.current;
			assert.ok(registered, "decorator must be registered");
			const sample = "Lásd [Forrás: Bio PDF, p. 2] ábrát.";

			// 1. Outside /chat/<id> -> [] and 0 RPCs
			assert.deepEqual(registered.match(sample, { scope: "teaching:settled" }), []);
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(verifyRpcCalls, 0);

			// 2. Inside /chat/chat-1 -> sync pending + 1 debounced batch RPC (deduped across 4 calls)
			pathname = "/chat/chat-1";
			const r1 = registered.match(sample, { scope: "teaching:settled" });
			registered.match(sample, { scope: "teaching:settled" });
			registered.match(sample, { scope: "teaching:settled" });
			assert.equal(r1.length, 1);
			assert.ok(r1[0]!.key.startsWith("ep-cite:pending:"));

			await new Promise((r) => setTimeout(r, 50));
			assert.equal(verifyRpcCalls, 1, "debounced batch must dedup repeated match() calls");
			assert.equal(refreshCount, 1, "status changed pending -> needs_vision_check must refresh once");

			// Re-running match() now returns needs_vision_check synchronously and triggers 0 extra RPCs
			const r2 = registered.match(sample, { scope: "teaching:settled" });
			assert.ok(r2[0]!.key.startsWith("ep-cite:needs_vision_check:"));
			assert.ok(r2[0]!.key.length > 30 && r2[0]!.key.length <= 256, "W3 full key length preserved");
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(verifyRpcCalls, 1);

			// 3. Negative/error cache prevents infinite RPC loop
			failNextVerify = true;
			const errSample = "Másik [Forrás: Hiba PDF, p. 1] hivatkozás.";
			registered.match(errSample, { scope: "teaching:settled" });
			await new Promise((r) => setTimeout(r, 50));
			assert.equal(verifyRpcCalls, 2);
			const rErr = registered.match(errSample, { scope: "teaching:settled" });
			assert.ok(rErr[0]!.key.startsWith("ep-cite:error:"));
			await new Promise((r) => setTimeout(r, 50));
			assert.equal(verifyRpcCalls, 2, "negative cache must prevent infinite retry loop");
			failNextVerify = false;

			// 4. Open popover -> lazy PDF render with 409 backoff [300, 700] + Vision-javítás + deferred refresh!
			const refreshesBeforePopover = refreshCount;
			registered.onActivate!({
				element: new FakeEl("span") as unknown as HTMLElement,
				key: r2[0]!.key,
				matchedText: "[Forrás: Bio PDF, p. 2]",
				scope: "teaching:settled",
				inputType: "mouse",
			});

			// Wait for async PDF render (2x 409 backoff -> 3rd succeeds)
			await new Promise((r) => setTimeout(r, 60));
			assert.equal(renderAttempts, 3, "must retry on 409 until success");
			assert.deepEqual(backoffDelays, [300, 700]);
			assert.ok(popoverRef.root, "popover content mounted");
			const imgs = popoverRef.root.findAll((el) => el.tagName === "img");
			assert.equal(imgs.length, 1, "rendered PNG preview must be shown");

			// Click Vision-javítás inside open popover -> refresh must be DEFERRED until onClose!
			const visionBtns = popoverRef.root.findAll(
				(el) => el.tagName === "button" && /Vision-javítás/i.test(el.textContent),
			);
			assert.equal(visionBtns.length, 1, "Vision-javítás button must appear on suspect page");
			visionBtns[0]!.click();
			await new Promise((r) => setTimeout(r, 60));
			assert.equal(visionCalls, 1);
			assert.equal(
				refreshCount,
				refreshesBeforePopover,
				"refreshInlineDecorators MUST be deferred while popover is open",
			);

			// Closing popover flushes pendingRefresh!
			await popoverRef.onClose?.();
			assert.equal(refreshCount, refreshesBeforePopover + 1, "onClose must flush pendingRefresh");

			// Re-opening popover hits FE LRU cache (0 new renderPdfPage calls!)
			registered.onActivate!({
				element: new FakeEl("span") as unknown as HTMLElement,
				key: registered.match(sample, { scope: "teaching:settled" })[0]!.key,
				matchedText: "[Forrás: Bio PDF, p. 2]",
				scope: "teaching:settled",
				inputType: "mouse",
			});
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(renderAttempts, 3, "LRU cache hit must avoid re-rendering PDF page");
			await popoverRef.onClose?.();

			// Verify FE LRU max 12 pages evicts oldest page on 13th distinct page
			const renderBeforeLru = renderAttempts;
			for (let p = 1; p <= 13; p += 1) {
				const txt = `[Forrás: Bio PDF, p. ${p}]`;
				const ranges = registered.match(txt, { scope: "teaching:settled" });
				await new Promise((r) => setTimeout(r, 35));
				registered.onActivate!({
					element: new FakeEl("span") as unknown as HTMLElement,
					key: ranges[0]!.key,
					matchedText: txt,
					scope: "teaching:settled",
					inputType: "mouse",
				});
				await new Promise((r) => setTimeout(r, 25));
				await popoverRef.onClose?.();
			}
			// Page 2 was cached before loop, pages 1..13 filled 12 new slots -> page 1 evicted after page 13!
			const rendersAfter13 = renderAttempts;
			assert.equal(rendersAfter13 - renderBeforeLru, 12, "12 uncached pages (1,3..13) rendered; page 2 was hit");
			// Re-opening page 1 now misses LRU (evicted when page 13 inserted) -> +1 render call
			const p1Txt = "[Forrás: Bio PDF, p. 1]";
			registered.onActivate!({
				element: new FakeEl("span") as unknown as HTMLElement,
				key: registered.match(p1Txt, { scope: "teaching:settled" })[0]!.key,
				matchedText: p1Txt,
				scope: "teaching:settled",
				inputType: "mouse",
			});
			await new Promise((r) => setTimeout(r, 25));
			assert.equal(renderAttempts, rendersAfter13 + 1, "LRU cap=12 must evict oldest page on 13th entry");
			await popoverRef.onClose?.();

			controller.dispose();
		} finally {
			(globalThis as { document?: unknown }).document = prevDocument;
		}
	});

	it("B-2 regressions: .md source skips PDF render & Vision button, preview error clears loading spinner, 70 citations chunk into 2 batches without truncation, and mountButton disposes on re-paint/abort", async () => {
		const prevDocument = (globalThis as { document?: unknown }).document;
		(globalThis as { document?: unknown }).document = {
			createElement: (tag: string) => new FakeEl(tag),
			createTextNode: (text: string) => {
				const n = new FakeEl("#text");
				n.textContent = text;
				return n;
			},
		};

		try {
			const registeredRef: { current: HostInlineDecorator | null } = { current: null };
			const batchSizes: number[] = [];
			let renderPdfCalls = 0;
			let shouldFailRender = false;
			let mountedButtons = 0;
			let disposedButtons = 0;
			let currentPopoverAbort: AbortController | null = null;
			let currentPopoverRoot: FakeEl | null = null;

			const ac = new AbortController();
			const fakePdf = Buffer.from("%PDF-1.7\n% b2\n", "ascii");

			const ctx = {
				signal: ac.signal,
				app: { pathname: () => "/chat/chat-b2" },
				onNotification: () => () => {},
				registerInlineDecorator: (dec: HostInlineDecorator) => {
					registeredRef.current = dec;
					return () => {
						registeredRef.current = null;
					};
				},
				refreshInlineDecorators: () => {},
				documents: {
					toMarkdown: async () => ({ name: "x.pdf", markdown: "", notices: [] }),
					renderPdfPage: async () => {
						renderPdfCalls += 1;
						if (shouldFailRender) {
							throw new Error("PDF render hiba teszt");
						}
						return {
							page: 1,
							pageCount: 100,
							width: 300,
							height: 200,
							mimeType: "image/png" as const,
							dataBase64: makeMinimalPng().toString("base64"),
						};
					},
				},
				ui: {
					openPopover: (
						_anchor: HTMLElement,
						props: {
							title: string;
							content: HTMLElement | ((container: HTMLElement, signal: AbortSignal) => void | (() => void));
							onClose?: () => void | Promise<void>;
						},
					) => {
						currentPopoverAbort = new AbortController();
						currentPopoverRoot = new FakeEl("div");
						const cleanup =
							typeof props.content === "function"
								? props.content(currentPopoverRoot as unknown as HTMLElement, currentPopoverAbort.signal)
								: undefined;
						return {
							update() {},
							dispose() {
								currentPopoverAbort?.abort();
								if (typeof cleanup === "function") cleanup();
							},
						};
					},
					mountButton: (container: HTMLElement, props: { label: string; onClick: () => void | Promise<void> }) => {
						mountedButtons += 1;
						const btn = new FakeEl("button");
						btn.textContent = props.label;
						btn.addEventListener("click", () => void props.onClick());
						(container as unknown as FakeEl).appendChild(btn);
						let disposed = false;
						return {
							update() {},
							dispose() {
								if (disposed) return;
								disposed = true;
								disposedButtons += 1;
							},
						};
					},
				},
				call: async (op: string, input: Record<string, unknown>) => {
					if (op === "verify-source-citations") {
						const cits = input.citations as Array<{ hash: string; title: string; page: number }>;
						batchSizes.push(cits.length);
						const results: Record<string, unknown> = {};
						for (const c of cits) {
							const isMd = c.title.includes("Markdown");
							results[c.hash] = {
								hash: c.hash,
								status: isMd ? "quote_mismatch" : "needs_vision_check",
								courseId: "c1",
								sourceId: isMd ? "src_md" : "src_pdf",
								sourceKind: isMd ? "md" : "pdf",
								sourceTitle: c.title,
								sourceSha256: "b".repeat(64),
								page: c.page,
								totalPages: 100,
								sourceLayer: "pdf_text",
								suspectReasons: isMd ? undefined : ["image_only"],
								excerpt: "Részlet",
							};
						}
						return { boundCourseId: "c1", results };
					}
					if (op === "read-course-source-chunk") {
						return {
							sourceId: "src_pdf",
							filename: "src_pdf.pdf",
							mimeType: "application/pdf",
							offset: 0,
							totalBytes: fakePdf.length,
							dataBase64: fakePdf.toString("base64"),
							done: true,
						};
					}
					throw new Error(`unexpected op ${op}`);
				},
			} as unknown as PluginFrontendContext;

			const controller = registerCitationDecorator(ctx, {
				debounceMs: 15,
				sleep: async () => {},
			});
			const registered = registeredRef.current!;

			// 1. 70 distinct citations -> chunked into [64, 6], 0 silently truncated to "error"!
			const seventy = Array.from({ length: 70 }, (_, i) => `[Forrás: Nagy PDF, p. ${i + 1}]`).join(" ");
			registered.match(seventy, { scope: "teaching:settled" });
			await new Promise((r) => setTimeout(r, 60));
			assert.deepEqual(batchSizes, [64, 6], "70 citations must split into 64 + 6 RPC batches");
			const afterRanges = registered.match(seventy, { scope: "teaching:settled" });
			assert.equal(afterRanges.length, 70);
			assert.equal(
				afterRanges.filter((r) => r.key.startsWith("ep-cite:error:")).length,
				0,
				"0 citations out of 70 may be truncated to error",
			);

			// 2. .md source citation -> 0 renderPdfPage calls and 0 Vision-javítás button!
			const mdText = '[Forrás: Markdown Jegyzet, p. 1 — "nem egyező"]';
			registered.match(mdText, { scope: "teaching:settled" });
			await new Promise((r) => setTimeout(r, 40));
			const mdRange = registered.match(mdText, { scope: "teaching:settled" })[0]!;
			registered.onActivate!({
				element: new FakeEl("span") as unknown as HTMLElement,
				key: mdRange.key,
				matchedText: mdText,
				scope: "teaching:settled",
				inputType: "mouse",
			});
			await new Promise((r) => setTimeout(r, 40));
			assert.equal(renderPdfCalls, 0, ".md source must NEVER invoke renderPdfPage");
			assert.equal(
				currentPopoverRoot!.findAll((el) => el.tagName === "button").length,
				0,
				".md source must NEVER show Vision-javítás button",
			);
			currentPopoverAbort!.abort();

			// 3. PDF render failure clears loading spinner & disposes previous mountButton handle on re-paint + abort!
			shouldFailRender = true;
			const pdfText = "[Forrás: Nagy PDF, p. 1]";
			const pdfRange = registered.match(pdfText, { scope: "teaching:settled" })[0]!;
			registered.onActivate!({
				element: new FakeEl("span") as unknown as HTMLElement,
				key: pdfRange.key,
				matchedText: pdfText,
				scope: "teaching:settled",
				inputType: "mouse",
			});
			await new Promise((r) => setTimeout(r, 50));
			assert.equal(renderPdfCalls, 1);
			assert.equal(
				currentPopoverRoot!.textAll().includes("PDF oldal előnézet betöltése"),
				false,
				"loading spinner must disappear on render error",
			);
			assert.ok(
				currentPopoverRoot!.textAll().includes("PDF render hiba teszt"),
				"error message must replace loading spinner",
			);
			assert.ok(mountedButtons >= 2, "initial paint + error re-paint mounted button twice");
			assert.equal(disposedButtons, mountedButtons - 1, "re-paint must dispose prior mountButton handle");
			currentPopoverAbort!.abort();
			assert.equal(disposedButtons, mountedButtons, "popover abort must dispose final mountButton handle");

			controller.dispose();
		} finally {
			(globalThis as { document?: unknown }).document = prevDocument;
		}
	});
});
