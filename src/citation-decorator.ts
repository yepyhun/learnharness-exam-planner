import type { PluginFrontendContext, PluginUiContent, PluginWidgetHandle } from "learnharness-plugin-api";
import {
	CITATION_KEY_PREFIX,
	MAX_VERIFY_CITATIONS_BATCH,
	buildCitationDecoratorKey,
	parseCitationDecoratorKey,
	parseSourceCitations,
	type CitationUiStatus,
	type CitationVerificationResult,
	type ParsedSourceCitation,
	type VerifySourceCitationsResponse,
} from "./pdf-verifier.ts";
import { base64ToUint8, createEl, disposeWidgetHandles, mountRichText, type DisposableWidgetHandle } from "./ui-helpers.ts";

export { CITATION_KEY_PREFIX };

const CHAT_PATHNAME_RE = /^\/chat\/([^/?#]+)/;
const DEFAULT_DEBOUNCE_MS = 120;
const PDF_RENDER_LRU_MAX_PAGES = 12;
const PDF_BLOB_LRU_MAX_SOURCES = 4;
const PDF_RENDER_SCALE = 1.5;
const RENDER_409_BACKOFF_MS = [300, 700, 1500] as const;
const SOURCE_READ_CHUNK_BYTES = 4 * 1024 * 1024;

export type HostInlineDecoratorScope =
	| "teaching:settled"
	| "teaching:prompt"
	| "practice:settled"
	| "practice:prompt";

export interface HostInlineDecorationRange {
	start: number;
	end: number;
	key: string;
}

export interface HostInlineDecoratorEvent {
	readonly element: HTMLElement;
	readonly key: string;
	readonly matchedText: string;
	readonly scope: HostInlineDecoratorScope;
	readonly sourceMessageId?: string;
	readonly inputType: "mouse" | "pen" | "touch" | "keyboard";
}

export interface HostInlineDecorator {
	id: string;
	scopes?: readonly HostInlineDecoratorScope[];
	match(text: string, context: { readonly scope: HostInlineDecoratorScope }): readonly HostInlineDecorationRange[];
	onEnter?(event: HostInlineDecoratorEvent): void;
	onLeave?(event: HostInlineDecoratorEvent): void;
	onActivate?(event: HostInlineDecoratorEvent): void;
}

interface HostPopoverProps {
	title: string;
	content: PluginUiContent;
	preferredSide?: "up" | "down";
	align?: "left" | "right";
	onClose?: () => void | Promise<void>;
}

interface HostPdfRenderResult {
	page: number;
	pageCount: number;
	width: number;
	height: number;
	mimeType: "image/png";
	dataBase64: string;
}

type ExtendedFrontendContext = PluginFrontendContext & {
	registerInlineDecorator?: (decorator: HostInlineDecorator) => () => void;
	refreshInlineDecorators?: () => void;
	documents: PluginFrontendContext["documents"] & {
		renderPdfPage?: (
			file: File | Blob,
			options: { page: number; scale?: number; signal?: AbortSignal },
		) => Promise<HostPdfRenderResult>;
	};
	ui: PluginFrontendContext["ui"] & {
		openPopover?: (
			anchor: HTMLElement,
			props: HostPopoverProps,
			options: { signal: AbortSignal },
		) => PluginWidgetHandle<HostPopoverProps>;
	};
};

interface CachedCitationState {
	status: CitationUiStatus;
	citation: ParsedSourceCitation;
	result?: CitationVerificationResult;
}

interface RenderedPageCacheEntry {
	dataBase64: string;
	width: number;
	height: number;
}

export interface CitationDecoratorOptions {
	debounceMs?: number;
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface CitationDecoratorController {
	dispose(): void;
}

export const CITATION_STATUS_META: Record<
	CitationUiStatus,
	{ label: string; tone: "ok" | "info" | "warn" | "danger" | "muted" }
> = {
	verified: { label: "Idézet megtalálva", tone: "ok" },
	page_verified: { label: "Oldalhivatkozás (idézet nélkül)", tone: "info" },
	needs_vision_check: { label: "Vision-ellenőrzés ajánlott", tone: "warn" },
	quote_mismatch: { label: "Idézet eltérés", tone: "danger" },
	page_out_of_range: { label: "Oldalszám tartományon kívül", tone: "danger" },
	source_not_found: { label: "Forrás nem található", tone: "danger" },
	ambiguous_source: { label: "Többértelmű forrás", tone: "warn" },
	pending: { label: "Ellenőrzés…", tone: "muted" },
	error: { label: "Ellenőrzési hiba", tone: "muted" },
};

const SUSPECT_REASON_LABELS: Record<string, string> = {
	image_only: "csak képet tartalmazó oldal",
	low_text: "kevés kinyert szöveg",
	garbled_glyphs: "sérült karakterek / betűtípus",
	fragmented_math: "töredezett képletsorok",
};

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason ?? new Error("Aborted"));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason ?? new Error("Aborted"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function is409BusyError(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const status = (error as { status?: unknown }).status;
	if (status === 409) return true;
	const msg = error instanceof Error ? error.message : String(error);
	return /\b409\b|busy/i.test(msg);
}

function lruGet<K, V>(map: Map<K, V>, key: K): V | undefined {
	const value = map.get(key);
	if (value !== undefined) {
		map.delete(key);
		map.set(key, value);
	}
	return value;
}

function lruSet<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
	if (map.has(key)) map.delete(key);
	map.set(key, value);
	while (map.size > maxSize) {
		const oldest = map.keys().next().value;
		if (oldest === undefined) break;
		map.delete(oldest);
	}
}

export function extractChatIdFromPathname(pathname: string): string | null {
	const m = CHAT_PATHNAME_RE.exec(pathname);
	if (!m?.[1]) return null;
	try {
		return decodeURIComponent(m[1]).trim() || null;
	} catch {
		return m[1].trim() || null;
	}
}

/**
 * Registers the Exam Planner inline PDF citation verifier & preview popover decorator.
 * Feature-detects host APIs cleanly for backwards compatibility on older hosts.
 */
export function registerCitationDecorator(
	rawCtx: PluginFrontendContext,
	options: CitationDecoratorOptions = {},
): CitationDecoratorController {
	const ctx = rawCtx as ExtendedFrontendContext;
	if (typeof ctx.registerInlineDecorator !== "function") {
		return { dispose() {} };
	}

	const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
	const sleepFn = options.sleep ?? defaultSleep;

	let disposed = false;
	let debounceTimer: ReturnType<typeof setTimeout> | null = null;
	let activePopoverHandle: PluginWidgetHandle<HostPopoverProps> | null = null;
	let popoverOpen = false;
	let popoverSeq = 0;
	let pendingRefresh = false;
	let cacheEpoch = 0;

	// Per-chat verification cache (key = `${chatId}\0${hash}`)
	const statusCache = new Map<string, CachedCitationState>();
	const unboundChats = new Set<string>();
	const inFlightKeys = new Map<string, number>();
	const pendingQueue = new Map<string, { chatId: string; citation: ParsedSourceCitation }>();

	// FE LRU caches for PDF blobs & rasterized page PNGs (max 12 pages)
	const pdfBlobCache = new Map<string, Blob>();
	const renderedPageLru = new Map<string, RenderedPageCacheEntry>();

	// Serialized PDF render queue (shares host single document admission slot)
	let renderQueueTail: Promise<void> = Promise.resolve();

	const cacheKey = (chatId: string, hash: string): string => `${chatId}\u0000${hash}`;

	const requestDecoratorRefresh = (): void => {
		if (disposed || ctx.signal.aborted) return;
		if (popoverOpen) {
			pendingRefresh = true;
			return;
		}
		ctx.refreshInlineDecorators?.();
	};

	const flushPendingBatch = async (): Promise<void> => {
		debounceTimer = null;
		if (disposed || ctx.signal.aborted || pendingQueue.size === 0) return;

		const batchEpoch = cacheEpoch;

		// Group queued items by chatId
		const byChat = new Map<string, Array<{ fullKey: string; citation: ParsedSourceCitation }>>();
		for (const [fullKey, entry] of pendingQueue.entries()) {
			pendingQueue.delete(fullKey);
			if (inFlightKeys.get(fullKey) === batchEpoch || unboundChats.has(entry.chatId)) continue;
			inFlightKeys.set(fullKey, batchEpoch);
			let list = byChat.get(entry.chatId);
			if (!list) {
				list = [];
				byChat.set(entry.chatId, list);
			}
			list.push({ fullKey, citation: entry.citation });
		}

		let anyStatusChanged = false;
		let discardedStale = false;

		for (const [chatId, items] of byChat.entries()) {
			try {
				for (let offset = 0; offset < items.length; offset += MAX_VERIFY_CITATIONS_BATCH) {
					if (disposed || ctx.signal.aborted) break;
					if (batchEpoch !== cacheEpoch) {
						discardedStale = true;
						break;
					}
					if (unboundChats.has(chatId)) break;
					const chunk = items.slice(offset, offset + MAX_VERIFY_CITATIONS_BATCH);
					try {
						const resp = await ctx.call<VerifySourceCitationsResponse>("verify-source-citations", {
							chatId,
							citations: chunk.map((it) => ({
								raw: it.citation.raw,
								title: it.citation.title,
								...(it.citation.sourceIdHint ? { sourceIdHint: it.citation.sourceIdHint } : {}),
								page: it.citation.page,
								...(it.citation.quote ? { quote: it.citation.quote } : {}),
								hash: it.citation.hash,
							})),
						});
						if (disposed || ctx.signal.aborted) break;
						if (batchEpoch !== cacheEpoch) {
							discardedStale = true;
							break;
						}

						if (!resp || resp.boundCourseId === null) {
							unboundChats.add(chatId);
							for (const it of items) {
								if (statusCache.has(it.fullKey)) {
									statusCache.delete(it.fullKey);
									anyStatusChanged = true;
								}
							}
							break;
						}

						for (const it of chunk) {
							const verified = resp.results?.[it.citation.hash];
							const prevStatus = statusCache.get(it.fullKey)?.status;
							const nextStatus: CitationUiStatus = verified ? verified.status : "error";
							statusCache.set(it.fullKey, {
								status: nextStatus,
								citation: it.citation,
								...(verified ? { result: verified } : {}),
							});
							if (prevStatus !== nextStatus) {
								anyStatusChanged = true;
							}
						}
					} catch {
						if (disposed || ctx.signal.aborted) break;
						if (batchEpoch !== cacheEpoch) {
							discardedStale = true;
							break;
						}
						// Negative/error cache per session -> prevents infinite RPC retry loops!
						for (const it of chunk) {
							const prevStatus = statusCache.get(it.fullKey)?.status;
							statusCache.set(it.fullKey, {
								status: "error",
								citation: it.citation,
							});
							if (prevStatus !== "error") {
								anyStatusChanged = true;
							}
						}
					}
				}
			} finally {
				for (const it of items) {
					if (inFlightKeys.get(it.fullKey) === batchEpoch) {
						inFlightKeys.delete(it.fullKey);
					}
				}
			}
		}

		if (anyStatusChanged || discardedStale) {
			requestDecoratorRefresh();
		}
	};

	const scheduleBatchFlush = (): void => {
		if (disposed || ctx.signal.aborted || debounceTimer !== null) return;
		debounceTimer = setTimeout(() => {
			void flushPendingBatch();
		}, debounceMs);
	};

	const loadPdfBlob = async (courseId: string, sourceId: string, sourceSha256: string): Promise<Blob> => {
		const blobKey = `${courseId}:${sourceId}:${sourceSha256}`;
		const hit = lruGet(pdfBlobCache, blobKey);
		if (hit) return hit;

		const chunks: Uint8Array[] = [];
		let offset = 0;
		let totalBytes = 0;
		for (let guard = 0; guard < 16; guard += 1) {
			const res = await ctx.call<{
				dataBase64: string;
				totalBytes: number;
				done: boolean;
			}>("read-course-source-chunk", {
				courseId,
				sourceId,
				offset,
				length: SOURCE_READ_CHUNK_BYTES,
			});
			const bytes = base64ToUint8(res.dataBase64);
			chunks.push(bytes);
			offset += bytes.byteLength;
			totalBytes = res.totalBytes;
			if (res.done || bytes.byteLength === 0 || offset >= totalBytes) break;
		}

		const merged = new Uint8Array(offset);
		let pos = 0;
		for (const chunk of chunks) {
			merged.set(chunk, pos);
			pos += chunk.byteLength;
		}
		const blob = new Blob([merged.buffer], { type: "application/pdf" });
		lruSet(pdfBlobCache, blobKey, blob, PDF_BLOB_LRU_MAX_SOURCES);
		return blob;
	};

	const enqueueRenderPdfPage = (
		courseId: string,
		sourceId: string,
		sourceSha256: string,
		page: number,
		signal: AbortSignal,
	): Promise<RenderedPageCacheEntry> => {
		const pageKey = `${sourceId}:${sourceSha256}:${page}:${PDF_RENDER_SCALE}`;
		const cached = lruGet(renderedPageLru, pageKey);
		if (cached) return Promise.resolve(cached);

		const run = async (): Promise<RenderedPageCacheEntry> => {
			const cachedAgain = lruGet(renderedPageLru, pageKey);
			if (cachedAgain) return cachedAgain;
			if (signal.aborted || disposed) throw new Error("Megszakítva.");
			if (typeof ctx.documents?.renderPdfPage !== "function") {
				throw new Error("A PDF oldal előnézet ezen a LearnHarness verzión nem érhető el.");
			}
			const blob = await loadPdfBlob(courseId, sourceId, sourceSha256);
			if (signal.aborted || disposed) throw new Error("Megszakítva.");

			let lastError: unknown;
			for (let attempt = 0; attempt <= RENDER_409_BACKOFF_MS.length; attempt += 1) {
				if (signal.aborted || disposed) throw new Error("Megszakítva.");
				try {
					const rendered = await ctx.documents.renderPdfPage(blob, {
						page,
						scale: PDF_RENDER_SCALE,
						signal,
					});
					const entry: RenderedPageCacheEntry = {
						dataBase64: rendered.dataBase64,
						width: rendered.width,
						height: rendered.height,
					};
					lruSet(renderedPageLru, pageKey, entry, PDF_RENDER_LRU_MAX_PAGES);
					return entry;
				} catch (err) {
					lastError = err;
					if (is409BusyError(err) && attempt < RENDER_409_BACKOFF_MS.length) {
						await sleepFn(RENDER_409_BACKOFF_MS[attempt]!, signal);
						continue;
					}
					throw err;
				}
			}
			throw lastError ?? new Error("A PDF oldal renderelése sikertelen.");
		};

		const chained = renderQueueTail.then(run, run);
		renderQueueTail = chained.then(
			() => {},
			() => {},
		);
		return chained;
	};

	const isPdfPreviewEligible = (res: CitationVerificationResult | undefined): boolean =>
		Boolean(res?.courseId && res?.sourceId && res?.sourceSha256) &&
		res?.sourceKind === "pdf" &&
		res.status !== "page_out_of_range" &&
		res.status !== "source_not_found" &&
		res.status !== "ambiguous_source" &&
		typeof ctx.documents?.renderPdfPage === "function";

	const renderPopoverBody = (
		container: HTMLElement,
		signal: AbortSignal,
		chatId: string,
		initialState: CachedCitationState,
	): (() => void) => {
		let state = initialState;
		let renderedPng: RenderedPageCacheEntry | null = null;
		let previewState: "idle" | "loading" | "ready" | "error" = isPdfPreviewEligible(initialState.result)
			? "loading"
			: "idle";
		let previewError: string | null = null;
		let visionBusy = false;
		let visionMessage: string | null = null;
		let visionBtnHandle: PluginWidgetHandle<unknown> | null = null;
		const popoverMdHandles: DisposableWidgetHandle[] = [];

		const disposePopoverWidgets = (): void => {
			visionBtnHandle?.dispose();
			visionBtnHandle = null;
			disposeWidgetHandles(popoverMdHandles);
		};
		signal.addEventListener("abort", disposePopoverWidgets, { once: true });

		const paint = (): void => {
			disposePopoverWidgets();
			if (signal.aborted) return;
			const meta = CITATION_STATUS_META[state.status] ?? CITATION_STATUS_META.error;
			const res = state.result;

			const root = createEl("div", { className: "ep-cite-popover" });
			const header = createEl("div", { className: "ep-cite-popover-head" });
			header.appendChild(
				createEl("span", {
					className: `ep-cite-status-pill ep-cite-tone-${meta.tone}`,
					text: meta.label,
				}),
			);
			if (res?.sourceLayer) {
				header.appendChild(
					createEl("span", {
						className: "ep-cite-layer-tag",
						text:
							res.sourceLayer === "vision_cache"
								? "Vision cache"
								: res.sourceKind === "md"
									? "Markdown forrás"
									: "PDF szöveg",
					}),
				);
			}
			root.appendChild(header);

			const titleText = res?.sourceTitle ?? state.citation.title;
			const pageText = res?.totalPages
				? `p. ${state.citation.page} / ${res.totalPages}`
				: `p. ${state.citation.page}`;
			root.appendChild(
				createEl("div", {
					className: "ep-cite-popover-source",
					text: `${titleText} · ${pageText}`,
				}),
			);

			if (res?.message) {
				root.appendChild(createEl("div", { className: "ep-cite-popover-note", text: res.message }));
			}
			if (res?.suspectReasons && res.suspectReasons.length > 0) {
				const reasonsText = res.suspectReasons.map((r) => SUSPECT_REASON_LABELS[r] ?? r).join(", ");
				root.appendChild(
					createEl("div", {
						className: "ep-cite-popover-suspect",
						text: `Minőségi jelzés: ${reasonsText}`,
					}),
				);
			}
			if (res?.candidateTitles && res.candidateTitles.length > 0) {
				root.appendChild(
					createEl("div", {
						className: "ep-cite-popover-note",
						text: `Jelöltek: ${res.candidateTitles.join(", ")}`,
					}),
				);
			}
			if (res?.excerpt) {
				const excerptEl = createEl("blockquote", { className: "ep-cite-popover-excerpt ep-rich-text" });
				mountRichText(excerptEl, res.excerpt, ctx.ui.mountMarkdown, popoverMdHandles, signal);
				root.appendChild(excerptEl);
			}

			// Preview container — PDF sources ONLY, with explicit loading / ready / error states
			const canRenderPdf = isPdfPreviewEligible(res);
			if (canRenderPdf && previewState !== "idle") {
				const previewSlot = createEl("div", { className: "ep-cite-preview-slot" });
				if (previewState === "ready" && renderedPng) {
					const img = createEl("img", {
						className: "ep-cite-preview-img",
						attrs: {
							src: `data:image/png;base64,${renderedPng.dataBase64}`,
							alt: `${titleText} – ${state.citation.page}. oldal előnézet`,
						},
					});
					previewSlot.appendChild(img);
				} else if (previewState === "loading") {
					previewSlot.appendChild(
						createEl("div", { className: "ep-cite-preview-loading", text: "PDF oldal előnézet betöltése…" }),
					);
				} else if (previewState === "error") {
					previewSlot.appendChild(
						createEl("div", {
							className: "ep-cite-preview-error",
							text: previewError ?? "Előnézet nem tölthető be.",
						}),
					);
				}
				root.appendChild(previewSlot);
			}

			// 1-click "Vision-javítás" button on suspect / mismatched PDF pages ONLY
			const showVisionBtn =
				Boolean(res?.courseId && res?.sourceId) &&
				res?.sourceKind === "pdf" &&
				(state.status === "needs_vision_check" ||
					state.status === "quote_mismatch" ||
					Boolean(res?.suspectReasons?.length));
			if (showVisionBtn) {
				const actionsRow = createEl("div", { className: "ep-cite-popover-actions" });
				visionBtnHandle = ctx.ui.mountButton(
					actionsRow,
					{
						label: visionBusy ? "Vision feldolgozás…" : "Vision-javítás",
						variant: "secondary",
						size: "xs",
						disabled: visionBusy,
						title: "PDF oldal látás-alapú (Vision) feldolgozása és gyorsítótárazása",
						onClick: async () => {
							if (visionBusy || !res?.courseId || !res?.sourceId) return;
							visionBusy = true;
							visionMessage = null;
							paint();
							try {
								let png = renderedPng;
								if (!png && res.sourceSha256) {
									png = await enqueueRenderPdfPage(
										res.courseId,
										res.sourceId,
										res.sourceSha256,
										state.citation.page,
										signal,
									);
									renderedPng = png;
									previewState = "ready";
									previewError = null;
								}
								if (!png) {
									throw new Error("A PDF oldal képe nem tölthető be a Vision-javításhoz.");
								}
								await ctx.call("process-pdf-page-vision", {
									courseId: res.courseId,
									sourceId: res.sourceId,
									page: state.citation.page,
									pngBase64: png.dataBase64,
								});
								if (signal.aborted) return;

								// Re-verify citation immediately against fresh Vision cache
								const verifyEpoch = cacheEpoch;
								const verifiedResp = await ctx.call<VerifySourceCitationsResponse>(
									"verify-source-citations",
									{
										chatId,
										citations: [
											{
												raw: state.citation.raw,
												title: state.citation.title,
												...(state.citation.sourceIdHint
													? { sourceIdHint: state.citation.sourceIdHint }
													: {}),
												page: state.citation.page,
												...(state.citation.quote ? { quote: state.citation.quote } : {}),
												hash: state.citation.hash,
											},
										],
									},
								);
								if (signal.aborted) return;
								const updated = verifiedResp?.results?.[state.citation.hash];
								if (updated) {
									const prevStatus = state.status;
									state = { status: updated.status, citation: state.citation, result: updated };
									if (verifyEpoch === cacheEpoch) {
										statusCache.set(cacheKey(chatId, state.citation.hash), state);
										if (prevStatus !== updated.status) {
											requestDecoratorRefresh();
										}
									}
								}
								visionMessage = "Vision-javítás elkészült és elmentve.";
							} catch (err) {
								visionMessage = err instanceof Error ? err.message : "Vision-javítás sikertelen.";
							} finally {
								visionBusy = false;
								paint();
							}
						},
					},
					{ signal },
				) as PluginWidgetHandle<unknown>;
				root.appendChild(actionsRow);
			}
			if (visionMessage) {
				root.appendChild(createEl("div", { className: "ep-cite-popover-feedback", text: visionMessage }));
			}

			container.replaceChildren(root);
		};

		paint();

		// Trigger lazy PDF render once per popover mount (PDF sources only)
		const res = state.result;
		if (isPdfPreviewEligible(res) && res?.courseId && res?.sourceId && res?.sourceSha256) {
			void enqueueRenderPdfPage(res.courseId, res.sourceId, res.sourceSha256, state.citation.page, signal)
				.then((png) => {
					if (signal.aborted) return;
					renderedPng = png;
					previewState = "ready";
					previewError = null;
					paint();
				})
				.catch((err) => {
					if (signal.aborted) return;
					previewState = "error";
					previewError = err instanceof Error ? err.message : "Előnézet nem tölthető be.";
					paint();
				});
		}

		return disposePopoverWidgets;
	};

	const decorator: HostInlineDecorator = {
		id: "verified-pdf-citations",
		scopes: ["teaching:settled", "practice:settled"],
		match(text: string): readonly HostInlineDecorationRange[] {
			if (disposed || ctx.signal.aborted) return [];
			const chatId = extractChatIdFromPathname(ctx.app.pathname());
			if (!chatId || unboundChats.has(chatId)) return [];

			const citations = parseSourceCitations(text);
			if (citations.length === 0) return [];

			const ranges: HostInlineDecorationRange[] = [];
			let queuedAny = false;

			for (const cit of citations) {
				const fullKey = cacheKey(chatId, cit.hash);
				const cached = statusCache.get(fullKey);
				let status: CitationUiStatus;
				if (cached) {
					status = cached.status;
					if (
						status === "pending" &&
						inFlightKeys.get(fullKey) !== cacheEpoch &&
						!pendingQueue.has(fullKey)
					) {
						pendingQueue.set(fullKey, { chatId, citation: cit });
						queuedAny = true;
					}
				} else {
					status = "pending";
					statusCache.set(fullKey, { status: "pending", citation: cit });
					if (inFlightKeys.get(fullKey) !== cacheEpoch && !pendingQueue.has(fullKey)) {
						pendingQueue.set(fullKey, { chatId, citation: cit });
						queuedAny = true;
					}
				}
				ranges.push({
					start: cit.start,
					end: cit.end,
					key: buildCitationDecoratorKey(status, cit.hash),
				});
			}

			if (queuedAny) {
				scheduleBatchFlush();
			}
			return ranges;
		},
		onActivate(event: HostInlineDecoratorEvent): void {
			if (disposed || ctx.signal.aborted) return;
			if (typeof ctx.ui?.openPopover !== "function") return;
			const chatId = extractChatIdFromPathname(ctx.app.pathname());
			if (!chatId) return;

			const parsedKey = parseCitationDecoratorKey(event.key);
			const parsedFallback = parseSourceCitations(event.matchedText)[0];
			const hash = parsedKey?.hash ?? parsedFallback?.hash;
			if (!hash) return;

			const state: CachedCitationState =
				statusCache.get(cacheKey(chatId, hash)) ??
				(parsedFallback
					? { status: parsedKey?.status ?? "pending", citation: parsedFallback }
					: {
							status: parsedKey?.status ?? "error",
							citation: {
								raw: event.matchedText,
								start: 0,
								end: event.matchedText.length,
								title: event.matchedText,
								page: 1,
								hash,
							},
						});

			const token = ++popoverSeq;
			activePopoverHandle?.dispose();
			activePopoverHandle = null;
			popoverOpen = false;

			let closed = false;
			const handleClose = () => {
				if (closed || token !== popoverSeq) return;
				closed = true;
				activePopoverHandle = null;
				popoverOpen = false;
				if (pendingRefresh) {
					pendingRefresh = false;
					if (!disposed && !ctx.signal.aborted) {
						ctx.refreshInlineDecorators?.();
					}
				}
			};

			const handle = ctx.ui.openPopover(
				event.element,
				{
					title: `Forrás-ellenőrzés: ${state.citation.title}, p. ${state.citation.page}`,
					preferredSide: "down",
					align: "left",
					content: (container, signal) => {
						if (token === popoverSeq && !closed && !signal.aborted) {
							popoverOpen = true;
							signal.addEventListener("abort", handleClose, { once: true });
						}
						return renderPopoverBody(container, signal, chatId, state);
					},
					onClose: handleClose,
				},
				{ signal: ctx.signal },
			);
			activePopoverHandle = handle;
		},
	};

	const unregisterDecorator = ctx.registerInlineDecorator(decorator);
	const unsubscribeNotification = ctx.onNotification((event) => {
		if (event.topic === "state-changed") {
			// Sources or course bindings may have changed; bump epoch & invalidate caches safely
			cacheEpoch += 1;
			const hadEntries =
				statusCache.size > 0 ||
				unboundChats.size > 0 ||
				inFlightKeys.size > 0 ||
				pendingQueue.size > 0;
			statusCache.clear();
			unboundChats.clear();
			pdfBlobCache.clear();
			pendingQueue.clear();
			if (debounceTimer !== null) {
				clearTimeout(debounceTimer);
				debounceTimer = null;
			}
			if (hadEntries) {
				requestDecoratorRefresh();
			}
		}
	});

	return {
		dispose() {
			if (disposed) return;
			disposed = true;
			if (debounceTimer !== null) {
				clearTimeout(debounceTimer);
				debounceTimer = null;
			}
			activePopoverHandle?.dispose();
			activePopoverHandle = null;
			popoverOpen = false;
			pendingRefresh = false;
			unsubscribeNotification();
			unregisterDecorator();
			statusCache.clear();
			unboundChats.clear();
			inFlightKeys.clear();
			pendingQueue.clear();
			pdfBlobCache.clear();
			renderedPageLru.clear();
		},
	};
}
