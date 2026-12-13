import type { PluginFrontendContext } from "learnharness-plugin-api";
import {
	MAX_CLIP_IMAGE_BYTES,
	type DeleteStudyClipResult,
	type ResolveClipTargetPickResult,
	type ResolveClipTargetResult,
	type SaveStudyClipResult,
	type StudyClipInputBlock,
} from "./types.ts";
import {
	STATIC_BOOKMARK_SVG,
	SVG_XMLNS,
	createBookmarkSvgElement,
	createEl,
	formatErrorMessage,
	isWebSchemeUrl,
} from "./ui-helpers.ts";

export interface StudyClipSelectionContext {
	readonly text: string;
	readonly sourceMessageId: string;
	readonly sessionId: string;
	readonly sessionKind: "teaching" | "practice";
	readonly selector?: Readonly<{ text: string; start: number; end?: number }>;
}

interface HostSelectionActionDefinition {
	id: string;
	label: string;
	ariaLabel?: string;
	icon?: string;
	when?(context: StudyClipSelectionContext): boolean;
	run(context: StudyClipSelectionContext): boolean | void | Promise<boolean | void>;
}

type SelectionActionHost = PluginFrontendContext & {
	registerSelectionAction?: (action: HostSelectionActionDefinition) => () => void;
};

export type CapturedDraftBlock =
	| { kind: "markdown"; markdown: string }
	| { kind: "image-upload"; dataBase64: string; width?: number; height?: number; alt?: string }
	| { kind: "image-pending"; src: string; width?: number; height?: number; alt?: string; whiteBg?: boolean }
	| { kind: "mermaid-ref"; index: number; sourceMessageId?: string; fallbackText?: string };

const RASTER_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
const SVG_DATA_URL_RE = /^data:image\/svg\+xml/i;
const MAX_RASTER_EDGE_PX = 2048;

const ATOMIC_EXPAND_SELECTOR = '[data-testid="md-math"], .katex-display, .katex, [data-testid="md-mermaid"]';
const MERMAID_INDEX_SELECTOR = '[data-testid="md-mermaid"], [data-streamdown="mermaid-error"]';
const HOVER_TARGET_SELECTOR = [
	'[data-source-message-id]:not([data-source-message-id^="c_"]) [data-testid="md-mermaid"]:not([aria-busy="true"])',
	'figure[data-testid="image-card"]',
	'[data-testid="visual-card"]',
	'[data-testid="submitted-images"] figure',
].join(", ");

const CHROME_REMOVE_SELECTORS = [
	'[data-testid="md-copy"]',
	'[data-testid="md-mermaid-expand"]',
	'[data-testid="copy-response-button"]',
	'[data-testid="side-conversation-button"]',
	'[data-testid="tool-retry"]',
	'[data-testid="citation-quote-card"]',
	'[data-testid="image-download"]',
	'[data-testid="image-open"]',
	'[data-streamdown="code-block-header"]',
	"script",
	"style",
	"noscript",
	"template",
].join(", ");

function isElementNode(node: Node | null | undefined): node is Element {
	return Boolean(node && node.nodeType === 1);
}

function isTextNode(node: Node | null | undefined): node is Text {
	return Boolean(node && node.nodeType === 3);
}

function closestElement(node: Node | null | undefined, selector: string): Element | null {
	if (!node) return null;
	const el = isElementNode(node) ? node : (node.parentNode as Element | null);
	if (!el || typeof el.closest !== "function") return null;
	return el.closest(selector);
}

function extractChatIdFromPathname(pathname: string): string | null {
	const m = /^\/chat\/([^/?#]+)/.exec(pathname);
	if (!m?.[1]) return null;
	try {
		return decodeURIComponent(m[1]);
	} catch {
		return m[1];
	}
}

function getSourceMessageContainers(doc: Pick<Document, "querySelectorAll">, sourceMessageId: string): Element[] {
	if (!sourceMessageId) return [];
	const all = Array.from(doc.querySelectorAll("[data-source-message-id]"));
	return all.filter((el) => el.getAttribute("data-source-message-id") === sourceMessageId);
}

function collectMermaidNodesForMessage(doc: Pick<Document, "querySelectorAll">, sourceMessageId: string): Element[] {
	const containers = getSourceMessageContainers(doc, sourceMessageId);
	const out: Element[] = [];
	const seen = new Set<Element>();
	for (const container of containers) {
		const nodes = Array.from(container.querySelectorAll(MERMAID_INDEX_SELECTOR));
		for (const n of nodes) {
			if (!seen.has(n)) {
				seen.add(n);
				out.push(n);
			}
		}
	}
	return out;
}

function findMermaidIndexInMessage(
	doc: Pick<Document, "querySelectorAll">,
	sourceMessageId: string,
	mermaidEl: Element,
): number {
	const nodes = collectMermaidNodesForMessage(doc, sourceMessageId);
	return nodes.indexOf(mermaidEl);
}

function unwrapElement(el: Element): void {
	const parent = el.parentNode;
	if (!parent) return;
	const children = Array.from(el.childNodes);
	if (typeof el.replaceWith === "function") {
		el.replaceWith(...children);
	} else {
		for (const child of children) {
			parent.insertBefore(child, el);
		}
		parent.removeChild(el);
	}
}

function stripUiChromeFromClone(root: DocumentFragment | Element): void {
	// 1. button[data-streamdown="link"] kicsomagolása (szöveg megőrzése!)
	const linkButtons = Array.from(root.querySelectorAll('button[data-streamdown="link"]'));
	for (const btn of linkButtons) {
		unwrapElement(btn);
	}

	// 2. Minden <img>-t tartalmazó <button> kicsomagolása (pl. submitted-images <figure><button><img/></button></figure>)
	const allButtons = Array.from(root.querySelectorAll("button"));
	for (const btn of allButtons) {
		if (btn.querySelector("img")) {
			unwrapElement(btn);
		}
	}

	// 3. Maradék UI-króm és nem-kép <button> elemek törlése
	const chromeNodes = Array.from(root.querySelectorAll(CHROME_REMOVE_SELECTORS));
	for (const node of chromeNodes) {
		node.remove();
	}
	const remainingButtons = Array.from(root.querySelectorAll("button"));
	for (const btn of remainingButtons) {
		if (!btn.querySelector("img")) {
			btn.remove();
		}
	}
}

function normalizeInlineText(text: string): string {
	return text.replace(/\s+/g, " ");
}

function extractKatexTex(el: Element): string | null {
	const direct = el.getAttribute("data-tex");
	if (direct && direct.trim()) return direct.trim();
	const nested = el.querySelector("[data-tex]")?.getAttribute("data-tex");
	if (nested && nested.trim()) return nested.trim();
	const annotation =
		el.querySelector('annotation[encoding="application/x-tex"]') ?? el.querySelector("annotation");
	const annText = annotation?.textContent?.trim();
	if (annText) return annText;
	return null;
}

function isDisplayMathElement(el: Element): boolean {
	if (el.getAttribute("data-testid") === "md-math") return true;
	if (el.classList.contains("katex-display")) return true;
	if (el.getAttribute("data-display") === "true") return true;
	if (Boolean(el.querySelector(".katex-display"))) return true;
	return false;
}

function escapeTableCell(raw: string): string {
	return raw
		.replace(/\r\n?/g, " ")
		.replace(/\n+/g, " ")
		.replace(/\|/g, "\\|")
		.replace(/\s+/g, " ")
		.trim();
}

function serializeInline(node: Node): string {
	if (isTextNode(node)) {
		return normalizeInlineText(node.nodeValue ?? "");
	}
	if (!isElementNode(node)) return "";

	const tag = node.tagName;
	if (tag === "BR") return "\n";
	if (tag === "IMG") return "";

	if (
		node.getAttribute("data-testid") === "md-math" ||
		node.classList.contains("katex-display") ||
		node.classList.contains("katex")
	) {
		const tex = extractKatexTex(node);
		if (tex) {
			return isDisplayMathElement(node) ? `\n$$\n${tex}\n$$\n` : `$${tex}$`;
		}
		return normalizeInlineText(node.textContent ?? "").trim();
	}

	const inner = Array.from(node.childNodes)
		.map((c) => serializeInline(c))
		.join("");

	if (tag === "CODE") {
		const text = (node.textContent ?? "").replace(/\r\n?/g, " ").trim();
		if (!text) return "";
		const ticks = text.includes("`") ? "``" : "`";
		const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
		return `${ticks}${pad}${text}${pad}${ticks}`;
	}
	if (tag === "STRONG" || tag === "B") {
		const t = inner.trim();
		return t ? `**${t}**` : "";
	}
	if (tag === "EM" || tag === "I") {
		const t = inner.trim();
		return t ? `*${t}*` : "";
	}
	if (tag === "DEL" || tag === "S") {
		const t = inner.trim();
		return t ? `~~${t}~~` : "";
	}
	if (tag === "A") {
		const label = inner.trim();
		const href = node.getAttribute("href")?.trim() ?? "";
		if (!label) return "";
		if (href && isWebSchemeUrl(href)) {
			return `[${label}](${href})`;
		}
		return label;
	}
	return inner;
}

function serializeTableElement(
	tableLike: Element,
	restoredHeader?: Element | null,
): string {
	const headerRows: Element[] = [];
	const bodyRows: Element[] = [];

	const thead = tableLike.querySelector("thead");
	if (thead) {
		headerRows.push(...Array.from(thead.querySelectorAll("tr")));
	} else if (restoredHeader) {
		if (restoredHeader.tagName === "THEAD") {
			headerRows.push(...Array.from(restoredHeader.querySelectorAll("tr")));
		} else if (restoredHeader.tagName === "TR") {
			headerRows.push(restoredHeader);
		}
	}

	const allTrs = tableLike.tagName === "TR" ? [tableLike] : Array.from(tableLike.querySelectorAll("tr"));
	const headerSet = new Set(headerRows);
	for (const tr of allTrs) {
		if (!headerSet.has(tr)) bodyRows.push(tr);
	}

	if (headerRows.length === 0 && bodyRows.length > 0) {
		headerRows.push(bodyRows.shift()!);
	}

	const extractCells = (tr: Element): string[] => {
		const cells = Array.from(tr.children).filter((c) => c.tagName === "TH" || c.tagName === "TD");
		return cells.map((cell) => escapeTableCell(serializeInline(cell)));
	};

	const headCells = headerRows[0] ? extractCells(headerRows[0]) : [];
	const bodyMatrix = bodyRows.map(extractCells).filter((r) => r.some((c) => c.length > 0));
	const colCount = Math.max(headCells.length, ...bodyMatrix.map((r) => r.length), 0);
	if (colCount === 0) return "";

	const padRow = (cells: string[]): string[] => {
		const copy = cells.slice(0, colCount);
		while (copy.length < colCount) copy.push("");
		return copy;
	};

	const lines: string[] = [];
	lines.push(`| ${padRow(headCells).join(" | ")} |`);
	lines.push(`| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`);
	for (const row of bodyMatrix) {
		lines.push(`| ${padRow(row).join(" | ")} |`);
	}
	return lines.join("\n");
}

function serializeCodeBlock(el: Element): string {
	const codeEl = el.tagName === "CODE" ? el : (el.querySelector("code") ?? el);
	const rawCode = (codeEl.textContent ?? "").replace(/\r\n?/g, "\n").replace(/\n$/, "");
	if (!rawCode.trim()) return "";
	let lang = "";
	const cls = codeEl.getAttribute("class") ?? "";
	const m = /\blanguage-([a-z0-9_+-]+)/i.exec(cls);
	if (m?.[1]) lang = m[1].toLowerCase();
	let maxTicks = 0;
	let tm: RegExpExecArray | null;
	const tickRe = /`+/g;
	while ((tm = tickRe.exec(rawCode)) !== null) {
		if (tm[0].length > maxTicks) maxTicks = tm[0].length;
	}
	const fence = "`".repeat(Math.max(3, maxTicks + 1));
	return `${fence}${lang}\n${rawCode}\n${fence}`;
}

function serializeList(listEl: Element, depth = 0): string {
	const ordered = listEl.tagName === "OL";
	const items = Array.from(listEl.children).filter((c) => c.tagName === "LI");
	const indent = "  ".repeat(depth);
	const lines: string[] = [];
	items.forEach((li, idx) => {
		const marker = ordered ? `${idx + 1}. ` : "- ";
		const inlineParts: string[] = [];
		const nestedParts: string[] = [];
		for (const child of Array.from(li.childNodes)) {
			if (isElementNode(child) && (child.tagName === "UL" || child.tagName === "OL")) {
				nestedParts.push(serializeList(child, depth + 1));
			} else {
				inlineParts.push(serializeInline(child));
			}
		}
		const lineText = inlineParts.join("").replace(/\s+/g, " ").trim();
		if (lineText) {
			lines.push(`${indent}${marker}${lineText}`);
		}
		for (const nested of nestedParts) {
			if (nested) lines.push(nested);
		}
	});
	return lines.join("\n");
}

function classifyImageElement(img: Element): CapturedDraftBlock | null {
	const src = (img.getAttribute("src") ?? (img as HTMLImageElement).src ?? "").trim();
	if (!src) return null;
	const altRaw = (img.getAttribute("alt") ?? (img as HTMLImageElement).alt ?? "").trim();
	const alt = altRaw ? altRaw.slice(0, 240) : undefined;
	const width = (img as HTMLImageElement).naturalWidth || undefined;
	const height = (img as HTMLImageElement).naturalHeight || undefined;

	const rasterMatch = RASTER_DATA_URL_RE.exec(src);
	if (rasterMatch?.[2]) {
		const b64 = rasterMatch[2].replace(/\s+/g, "");
		const approxBytes = Math.floor((b64.length * 3) / 4);
		if (approxBytes <= MAX_CLIP_IMAGE_BYTES) {
			return {
				kind: "image-upload",
				dataBase64: b64,
				...(width ? { width } : {}),
				...(height ? { height } : {}),
				...(alt ? { alt } : {}),
			};
		}
		return null;
	}

	const isSvg = SVG_DATA_URL_RE.test(src);
	if (isSvg || src.startsWith("/") || src.startsWith("blob:") || isWebSchemeUrl(src)) {
		return {
			kind: "image-pending",
			src,
			whiteBg: isSvg,
			...(width ? { width } : {}),
			...(height ? { height } : {}),
			...(alt ? { alt } : {}),
		};
	}
	return null;
}

function mergeDraftMarkdownBlocks(blocks: readonly CapturedDraftBlock[]): CapturedDraftBlock[] {
	const out: CapturedDraftBlock[] = [];
	for (const block of blocks) {
		if (block.kind === "markdown") {
			const md = block.markdown.trim();
			if (!md) continue;
			const prev = out[out.length - 1];
			if (prev && prev.kind === "markdown") {
				prev.markdown = `${prev.markdown}\n\n${md}`;
			} else {
				out.push({ kind: "markdown", markdown: md });
			}
		} else {
			out.push(block);
		}
	}
	return out;
}

export function serializeDomFragmentToDraftBlocks(
	fragment: DocumentFragment | Element,
	opts: {
		mermaidIndices?: readonly number[];
		sourceMessageId?: string;
		liveTableHeader?: Element | null;
	} = {},
): CapturedDraftBlock[] {
	stripUiChromeFromClone(fragment);

	const out: CapturedDraftBlock[] = [];
	let mermaidCursor = 0;
	let usedLiveTableHeader = false;
	const orphanRows: Element[] = [];
	let orphanHasHeader = false;

	const flushOrphanRows = (): void => {
		if (orphanRows.length === 0) return;
		const wrapper = {
			tagName: "TBODY",
			querySelector: () => null,
			querySelectorAll: (sel: string) => (sel === "tr" ? orphanRows : []),
		} as unknown as Element;
		const header = !orphanHasHeader && !usedLiveTableHeader ? opts.liveTableHeader : null;
		if (header || orphanHasHeader) usedLiveTableHeader = true;
		const md = serializeTableElement(wrapper, header);
		orphanRows.length = 0;
		orphanHasHeader = false;
		if (md) out.push({ kind: "markdown", markdown: md });
	};

	const walkNode = (node: Node): void => {
		if (isTextNode(node)) {
			const t = (node.nodeValue ?? "").replace(/\s+/g, " ").trim();
			if (t) {
				flushOrphanRows();
				out.push({ kind: "markdown", markdown: t });
			}
			return;
		}
		if (!isElementNode(node)) return;

		const tag = node.tagName;

		// Orphan table rows collected together so partial <thead>/<tbody> selection becomes one GFM table
		if (tag === "TR") {
			orphanRows.push(node);
			return;
		}
		if (tag === "THEAD") {
			const trs = Array.from(node.querySelectorAll("tr"));
			for (const tr of trs) orphanRows.push(tr);
			if (trs.length > 0) orphanHasHeader = true;
			return;
		}
		if (tag === "TBODY") {
			const trs = Array.from(node.querySelectorAll("tr"));
			for (const tr of trs) orphanRows.push(tr);
			flushOrphanRows();
			return;
		}

		flushOrphanRows();

		// Mermaid diagram
		if (node.getAttribute("data-testid") === "md-mermaid") {
			const idx =
				opts.mermaidIndices && mermaidCursor < opts.mermaidIndices.length
					? opts.mermaidIndices[mermaidCursor]!
					: mermaidCursor;
			mermaidCursor += 1;
			out.push({
				kind: "mermaid-ref",
				index: idx,
				...(opts.sourceMessageId ? { sourceMessageId: opts.sourceMessageId } : {}),
			});
			return;
		}

		// Math display / inline
		if (
			node.getAttribute("data-testid") === "md-math" ||
			node.classList.contains("katex-display") ||
			node.classList.contains("katex")
		) {
			const tex = extractKatexTex(node);
			if (tex) {
				out.push({
					kind: "markdown",
					markdown: isDisplayMathElement(node) ? `$$\n${tex}\n$$` : `$${tex}$`,
				});
			}
			return;
		}

		// Callout (GitHub alert)
		if (node.getAttribute("data-testid") === "md-callout") {
			const kind = (node.getAttribute("data-alert-kind") ?? "NOTE").toUpperCase();
			const innerBlocks = serializeDomFragmentToDraftBlocks(node.cloneNode(true) as Element, opts);
			const textLines = innerBlocks
				.filter((b): b is { kind: "markdown"; markdown: string } => b.kind === "markdown")
				.map((b) => b.markdown)
				.join("\n\n")
				.split("\n")
				.map((l) => `> ${l}`)
				.join("\n");
			if (textLines) {
				out.push({ kind: "markdown", markdown: `> [!${kind}]\n${textLines}` });
			}
			return;
		}

		// Code block
		if (node.getAttribute("data-testid") === "md-code" || tag === "PRE") {
			const fenced = serializeCodeBlock(node);
			if (fenced) out.push({ kind: "markdown", markdown: fenced });
			return;
		}

		// Table
		if (tag === "TABLE") {
			const hasOwnHeader = Boolean(node.querySelector("thead"));
			const header = !hasOwnHeader && !usedLiveTableHeader ? opts.liveTableHeader : null;
			if (header) usedLiveTableHeader = true;
			const md = serializeTableElement(node, header);
			if (md) out.push({ kind: "markdown", markdown: md });
			return;
		}

		// Direct image
		if (tag === "IMG") {
			const imgBlock = classifyImageElement(node);
			if (imgBlock) out.push(imgBlock);
			return;
		}

		// Figure / image-card / visual-card
		if (
			tag === "FIGURE" ||
			node.getAttribute("data-testid") === "image-card" ||
			node.getAttribute("data-testid") === "visual-card"
		) {
			const imgs = Array.from(node.querySelectorAll("img"));
			for (const img of imgs) {
				const imgBlock = classifyImageElement(img);
				if (imgBlock) out.push(imgBlock);
			}
			const testId = node.getAttribute("data-testid");
			const explicitCaption = node.querySelector('[data-testid="image-caption"]');
			const caption =
				explicitCaption ?? (testId === "image-card" || testId === "visual-card" ? null : node.querySelector("figcaption"));
			const captionText = caption ? serializeInline(caption).replace(/\s+/g, " ").trim() : "";
			if (captionText) {
				out.push({ kind: "markdown", markdown: captionText });
			}
			return;
		}

		// Headings
		if (/^H[1-6]$/.test(tag)) {
			const level = Number(tag[1]);
			const text = serializeInline(node).replace(/\s+/g, " ").trim();
			if (text) out.push({ kind: "markdown", markdown: `${"#".repeat(level)} ${text}` });
			return;
		}

		// Lists
		if (tag === "UL" || tag === "OL") {
			const md = serializeList(node, 0);
			if (md) out.push({ kind: "markdown", markdown: md });
			return;
		}

		// Blockquote
		if (tag === "BLOCKQUOTE") {
			const text = serializeInline(node)
				.split("\n")
				.map((l) => l.trim())
				.filter(Boolean)
				.map((l) => `> ${l}`)
				.join("\n");
			if (text) out.push({ kind: "markdown", markdown: text });
			return;
		}

		if (tag === "HR") {
			out.push({ kind: "markdown", markdown: "---" });
			return;
		}

		// Paragraph or generic container: if it contains block/media/mermaid descendants, walk children
		const hasRichChild = Boolean(
			node.querySelector(
				'img, table, pre, ul, ol, blockquote, figure, h1, h2, h3, h4, h5, h6, [data-testid="md-mermaid"], [data-testid="md-callout"], [data-testid="md-code"], [data-testid="visual-card"], [data-testid="image-card"]',
			),
		);
		if (hasRichChild) {
			for (const child of Array.from(node.childNodes)) {
				walkNode(child);
			}
			flushOrphanRows();
			return;
		}

		const inlineText = serializeInline(node).replace(/[ \t]+/g, " ").trim();
		if (inlineText) {
			out.push({ kind: "markdown", markdown: inlineText });
		}
	};

	for (const child of Array.from(fragment.childNodes)) {
		walkNode(child);
	}
	flushOrphanRows();

	return mergeDraftMarkdownBlocks(out);
}

function findLiveTableHeaderForRange(range: Range): Element | null {
	const startCell = closestElement(range.startContainer, "td, th");
	const endCell = closestElement(range.endContainer, "td, th");
	// Single-cell inner text selection -> not a multi-cell table drag
	if (startCell && endCell && startCell === endCell) {
		return null;
	}
	const liveTable =
		closestElement(range.commonAncestorContainer, "table") ??
		closestElement(range.startContainer, "table") ??
		closestElement(range.endContainer, "table");
	if (!liveTable) return null;

	const thead = liveTable.querySelector("thead");
	if (thead) return thead.cloneNode(true) as Element;
	const firstTr = liveTable.querySelector("tr");
	if (firstTr && firstTr.querySelector("th")) {
		return firstTr.cloneNode(true) as Element;
	}
	return null;
}

export function captureRangeToDraftBlocks(
	doc: Pick<Document, "querySelectorAll">,
	range: Range,
	selCtx?: { sourceMessageId?: string; text?: string },
): CapturedDraftBlock[] {
	const working = typeof range.cloneRange === "function" ? range.cloneRange() : range;

	// Expand outward if start/end lands inside math or mermaid
	const startAtomic = closestElement(working.startContainer, ATOMIC_EXPAND_SELECTOR);
	if (startAtomic && typeof working.setStartBefore === "function") {
		try {
			working.setStartBefore(startAtomic);
		} catch {
			// ignore
		}
	}
	const endAtomic = closestElement(working.endContainer, ATOMIC_EXPAND_SELECTOR);
	if (endAtomic && typeof working.setEndAfter === "function") {
		try {
			working.setEndAfter(endAtomic);
		} catch {
			// ignore
		}
	}

	const sourceMessageId =
		selCtx?.sourceMessageId ||
		closestElement(working.commonAncestorContainer, "[data-source-message-id]")?.getAttribute(
			"data-source-message-id",
		) ||
		undefined;

	// Index Mermaid nodes on live DOM without mutating it (including mermaid-error nodes!)
	const mermaidIndices: number[] = [];
	if (sourceMessageId && typeof working.intersectsNode === "function") {
		const allMermaidNodes = collectMermaidNodesForMessage(doc, sourceMessageId);
		allMermaidNodes.forEach((node, idx) => {
			if (node.getAttribute("data-testid") !== "md-mermaid") return;
			try {
				if (working.intersectsNode(node)) {
					mermaidIndices.push(idx);
				}
			} catch {
				// ignore
			}
		});
	}

	const liveTableHeader = findLiveTableHeaderForRange(working);
	const cloned = working.cloneContents();
	const blocks = serializeDomFragmentToDraftBlocks(cloned, {
		mermaidIndices,
		sourceMessageId,
		liveTableHeader,
	});
	if (blocks.length > 0) return blocks;
	const fallback = selCtx?.text?.trim() ?? "";
	return fallback ? [{ kind: "markdown", markdown: fallback }] : [];
}

export function captureLiveSelectionDraft(
	doc: Document,
	selCtx: StudyClipSelectionContext,
): CapturedDraftBlock[] {
	try {
		const win = doc.defaultView ?? (typeof window !== "undefined" ? window : null);
		const sel = win?.getSelection?.() ?? null;
		if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
			const range = sel.getRangeAt(0);
			const blocks = captureRangeToDraftBlocks(doc, range, selCtx);
			if (blocks.length > 0) return blocks;
		}
	} catch {
		// Fall back to plain selection text
	}
	const fallback = selCtx.text.trim();
	return fallback ? [{ kind: "markdown", markdown: fallback }] : [];
}

export async function rasterizeImageUrlToPngBase64(
	src: string,
	opts: { whiteBg?: boolean; maxEdgePx?: number } = {},
): Promise<{ dataBase64: string; width: number; height: number } | null> {
	if (typeof Image === "undefined" || typeof document === "undefined") return null;
	const maxEdge = opts.maxEdgePx ?? MAX_RASTER_EDGE_PX;
	try {
		const img = new Image();
		if (isWebSchemeUrl(src)) {
			img.crossOrigin = "anonymous";
		}
		const loaded = new Promise<void>((resolve, reject) => {
			img.onload = () => resolve();
			img.onerror = () => reject(new Error("Kép betöltési hiba."));
		});
		img.src = src;
		if (typeof img.decode === "function") {
			try {
				await img.decode();
			} catch {
				await loaded;
			}
		} else {
			await loaded;
		}
		const natW = img.naturalWidth || img.width || 0;
		const natH = img.naturalHeight || img.height || 0;
		if (natW <= 0 || natH <= 0) return null;

		const scale = Math.min(2, maxEdge / Math.max(natW, natH));
		const outW = Math.max(1, Math.round(natW * scale));
		const outH = Math.max(1, Math.round(natH * scale));
		const canvas = document.createElement("canvas");
		canvas.width = outW;
		canvas.height = outH;
		const ctx2d = canvas.getContext("2d");
		if (!ctx2d) return null;
		if (opts.whiteBg) {
			ctx2d.fillStyle = "#ffffff";
			ctx2d.fillRect(0, 0, outW, outH);
		}
		ctx2d.drawImage(img, 0, 0, outW, outH);
		const dataUrl = canvas.toDataURL("image/png");
		const commaIdx = dataUrl.indexOf(",");
		if (commaIdx === -1) return null;
		const b64 = dataUrl.slice(commaIdx + 1);
		if (!b64 || Math.floor((b64.length * 3) / 4) > MAX_CLIP_IMAGE_BYTES) return null;
		return { dataBase64: b64, width: outW, height: outH };
	} catch {
		return null;
	}
}

export async function resolveDraftBlocksForUpload(
	draftBlocks: readonly CapturedDraftBlock[],
	rasterizer: (
		src: string,
		opts?: { whiteBg?: boolean; maxEdgePx?: number },
	) => Promise<{ dataBase64: string; width: number; height: number } | null> = rasterizeImageUrlToPngBase64,
): Promise<StudyClipInputBlock[]> {
	const out: StudyClipInputBlock[] = [];
	for (const block of draftBlocks) {
		if (block.kind === "markdown" || block.kind === "image-upload" || block.kind === "mermaid-ref") {
			out.push(block);
		} else if (block.kind === "image-pending") {
			const raster = await rasterizer(block.src, { whiteBg: block.whiteBg });
			if (raster) {
				out.push({
					kind: "image-upload",
					dataBase64: raster.dataBase64,
					width: raster.width,
					height: raster.height,
					...(block.alt ? { alt: block.alt } : {}),
				});
			}
		}
	}
	return out;
}

function serializeLiveSvgToDataUrl(svg: SVGElement): string | null {
	if (typeof XMLSerializer === "undefined") return null;
	try {
		const clone = svg.cloneNode(true) as SVGElement;
		if (!clone.getAttribute("xmlns")) {
			clone.setAttribute("xmlns", SVG_XMLNS);
		}
		const rect = svg.getBoundingClientRect();
		if (!clone.getAttribute("width") && rect.width > 0) clone.setAttribute("width", String(Math.round(rect.width)));
		if (!clone.getAttribute("height") && rect.height > 0)
			clone.setAttribute("height", String(Math.round(rect.height)));
		const xml = new XMLSerializer().serializeToString(clone);
		return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
	} catch {
		return null;
	}
}

export function captureHoverElementDraft(
	doc: Pick<Document, "querySelectorAll">,
	targetEl: HTMLElement,
): { blocks: CapturedDraftBlock[]; sourceMessageId?: string } {
	const msgEl = targetEl.closest("[data-source-message-id]");
	const sourceMessageId = msgEl?.getAttribute("data-source-message-id") ?? undefined;

	if (targetEl.getAttribute("data-testid") === "md-mermaid") {
		if (sourceMessageId && !sourceMessageId.startsWith("c_")) {
			const idx = findMermaidIndexInMessage(doc, sourceMessageId, targetEl);
			if (idx >= 0) {
				return {
					blocks: [{ kind: "mermaid-ref", index: idx, sourceMessageId }],
					sourceMessageId,
				};
			}
		}
		// Fallback: élő <svg> raszterizálása PNG-re
		const svg = targetEl.querySelector("svg");
		if (svg) {
			const svgUrl = serializeLiveSvgToDataUrl(svg);
			if (svgUrl) {
				return {
					blocks: [{ kind: "image-pending", src: svgUrl, whiteBg: true, alt: "Diagram" }],
					sourceMessageId,
				};
			}
		}
		return { blocks: [], sourceMessageId };
	}

	const clone = targetEl.cloneNode(true) as HTMLElement;
	const docWithFrag = doc as Pick<Document, "querySelectorAll"> & Partial<Pick<Document, "createDocumentFragment">>;
	let wrapped: DocumentFragment;
	if (typeof docWithFrag.createDocumentFragment === "function") {
		wrapped = docWithFrag.createDocumentFragment();
		wrapped.appendChild(clone);
	} else {
		wrapped = {
			nodeType: 11,
			childNodes: [clone],
			querySelectorAll: (sel: string) => {
				const out: Element[] = [];
				if (typeof clone.matches === "function" && clone.matches(sel)) out.push(clone);
				out.push(...Array.from(clone.querySelectorAll(sel)));
				return out;
			},
		} as unknown as DocumentFragment;
	}
	const blocks = serializeDomFragmentToDraftBlocks(wrapped, { sourceMessageId });
	return { blocks, sourceMessageId };
}

class ClipToastController {
	private el: HTMLElement | null = null;
	private hideTimer: ReturnType<typeof setTimeout> | null = null;
	private paused = false;
	private remainingMs = 0;
	private startedAt = 0;

	private clearTimer(): void {
		if (this.hideTimer) {
			clearTimeout(this.hideTimer);
			this.hideTimer = null;
		}
	}

	private scheduleHide(ms: number): void {
		this.clearTimer();
		this.remainingMs = ms;
		this.startedAt = Date.now();
		if (this.paused) return;
		this.hideTimer = setTimeout(() => {
			this.dismiss();
		}, ms);
	}

	show(opts: { message: string; undo?: () => void; durationMs?: number; tone?: "ok" | "error" }): void {
		if (typeof document === "undefined" || !document.body) return;
		this.dismiss();

		const toast = createEl("div", {
			className: `ep-clip-toast${opts.tone === "error" ? " ep-clip-toast-error" : ""}`,
			attrs: { role: "status", "aria-live": "polite" },
		});
		toast.appendChild(createEl("span", { className: "ep-clip-toast-msg", text: opts.message }));

		if (opts.undo) {
			const undoBtn = createEl("button", {
				className: "ep-clip-toast-undo",
				text: "Visszavonás",
				attrs: { type: "button" },
			});
			undoBtn.addEventListener("click", () => {
				undoBtn.disabled = true;
				opts.undo?.();
			});
			toast.appendChild(undoBtn);
		}

		const pause = () => {
			if (this.paused) return;
			this.paused = true;
			const elapsed = Date.now() - this.startedAt;
			this.remainingMs = Math.max(800, this.remainingMs - elapsed);
			this.clearTimer();
		};
		const resume = () => {
			if (!this.paused) return;
			this.paused = false;
			this.scheduleHide(this.remainingMs);
		};

		toast.addEventListener("pointerenter", pause);
		toast.addEventListener("pointerleave", resume);
		toast.addEventListener("focusin", pause);
		toast.addEventListener("focusout", resume);

		document.body.appendChild(toast);
		this.el = toast;
		this.paused = false;
		this.scheduleHide(opts.durationMs ?? 5000);
	}

	dismiss(): void {
		this.clearTimer();
		if (this.el) {
			this.el.remove();
			this.el = null;
		}
	}
}

export function showSavedClipToast(
	ctx: PluginFrontendContext,
	toast: ClipToastController,
	saved: SaveStudyClipResult,
	signal: AbortSignal,
): void {
	if (signal.aborted) return;
	toast.show({
		message: `✓ Elmentve · ${saved.courseName} › ${saved.topicTitle}`,
		durationMs: 5000,
		undo: () => {
			void ctx
				.call<DeleteStudyClipResult>("delete-study-clip", { clipId: saved.clip.id })
				.then(() => {
					if (!signal.aborted) {
						toast.show({ message: "Mentés visszavonva", durationMs: 2000 });
					}
				})
				.catch((err) => {
					if (!signal.aborted) {
						toast.show({ message: formatErrorMessage(err), tone: "error", durationMs: 4000 });
					}
				});
		},
	});
}

function openClipTargetPickerDialog(
	ctx: PluginFrontendContext,
	pickData: ResolveClipTargetPickResult,
	blocks: StudyClipInputBlock[],
	sourceChatId: string | undefined,
	sourceMessageId: string | undefined,
	toast: ClipToastController,
	signal: AbortSignal,
): void {
	if (signal.aborted) return;
	const coursesWithTopics = pickData.courses.filter((c) => c.topics.length > 0);
	if (coursesWithTopics.length === 0) {
		toast.show({
			message: "Nincs még tantárgy/tétel a Vizsgatervezőben — hozz létre egyet a mentéshez.",
			tone: "error",
			durationMs: 4500,
		});
		return;
	}

	let selectedCourseId =
		(pickData.suggestedCourseId && coursesWithTopics.some((c) => c.courseId === pickData.suggestedCourseId)
			? pickData.suggestedCourseId
			: coursesWithTopics[0]!.courseId);
	const matchedSet = new Set(pickData.matchedTopicIds);

	const pickDefaultTopicId = (courseId: string): string => {
		const course = coursesWithTopics.find((c) => c.courseId === courseId);
		if (!course || course.topics.length === 0) return "";
		const matched = course.topics.find((t) => matchedSet.has(t.topicId));
		return matched?.topicId ?? course.topics[0]!.topicId;
	};

	let selectedTopicId = pickDefaultTopicId(selectedCourseId);

	const handle = ctx.ui.openDialog(
		{
			title: "Mentés a Hasznos részek közé",
			content: (container, dlgSignal) => {
				const root = createEl("div", { className: "ep-dialog ep-clip-picker-dialog" });
				root.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Mentés a Hasznos részek közé" }));
				root.appendChild(
					createEl("p", {
						className: "ep-muted ep-small",
						text:
							pickData.reason === "ambiguous"
								? "Ez a beszélgetés több tételhez is kapcsolódik — válaszd ki, hova mentsük."
								: "Válaszd ki a cél tantárgyat és tételt.",
					}),
				);

				const courseField = createEl("label", { className: "ep-field" });
				courseField.appendChild(createEl("span", { className: "ep-label", text: "Tantárgy" }));
				const courseSelect = createEl("select", { className: "ep-select" });
				for (const c of coursesWithTopics) {
					const opt = createEl("option", { text: c.courseName, attrs: { value: c.courseId } });
					if (c.courseId === selectedCourseId) opt.selected = true;
					courseSelect.appendChild(opt);
				}
				courseField.appendChild(courseSelect);
				root.appendChild(courseField);

				const topicField = createEl("label", { className: "ep-field" });
				topicField.appendChild(createEl("span", { className: "ep-label", text: "Tétel" }));
				const topicSelect = createEl("select", { className: "ep-select" });
				const populateTopics = () => {
					topicSelect.replaceChildren();
					const course = coursesWithTopics.find((c) => c.courseId === selectedCourseId);
					for (const t of course?.topics ?? []) {
						const opt = createEl("option", { text: t.topicTitle, attrs: { value: t.topicId } });
						if (t.topicId === selectedTopicId) opt.selected = true;
						topicSelect.appendChild(opt);
					}
				};
				populateTopics();
				courseSelect.addEventListener(
					"change",
					() => {
						selectedCourseId = courseSelect.value;
						selectedTopicId = pickDefaultTopicId(selectedCourseId);
						populateTopics();
					},
					{ signal: dlgSignal },
				);
				topicSelect.addEventListener(
					"change",
					() => {
						selectedTopicId = topicSelect.value;
					},
					{ signal: dlgSignal },
				);
				topicField.appendChild(topicSelect);
				root.appendChild(topicField);

				const errorEl = createEl("div", { className: "ep-error ep-small" });
				errorEl.hidden = true;
				root.appendChild(errorEl);

				const footer = createEl("div", { className: "ep-dialog-footer" });
				const cancelSlot = createEl("span");
				const saveSlot = createEl("span");
				footer.append(cancelSlot, saveSlot);
				root.appendChild(footer);
				container.appendChild(root);

				let saving = false;
				ctx.ui.mountButton(
					cancelSlot,
					{ label: "Mégse", variant: "ghost", onClick: () => handle.dispose() },
					{ signal: dlgSignal },
				);
				const saveBtn = ctx.ui.mountButton(
					saveSlot,
					{
						label: "Mentés",
						variant: "default",
						onClick: async () => {
							if (saving || !selectedCourseId || !selectedTopicId) return;
							saving = true;
							saveBtn.update({ label: "Mentés...", disabled: true });
							errorEl.hidden = true;
							try {
								const saved = await ctx.call<SaveStudyClipResult>("save-study-clip", {
									courseId: selectedCourseId,
									topicId: selectedTopicId,
									blocks,
									...(sourceChatId ? { sourceChatId } : {}),
									...(sourceMessageId ? { sourceMessageId } : {}),
								});
								handle.dispose();
								showSavedClipToast(ctx, toast, saved, signal);
							} catch (err) {
								saving = false;
								saveBtn.update({ label: "Mentés", disabled: false });
								errorEl.textContent = formatErrorMessage(err);
								errorEl.hidden = false;
							}
						},
					},
					{ signal: dlgSignal },
				);
			},
		},
		{ signal },
	);
}

async function persistCapturedDraft(
	ctx: PluginFrontendContext,
	draftBlocks: readonly CapturedDraftBlock[],
	sourceChatId: string | undefined,
	sourceMessageId: string | undefined,
	toast: ClipToastController,
	signal: AbortSignal,
): Promise<void> {
	if (signal.aborted) return;
	try {
		const blocks = await resolveDraftBlocksForUpload(draftBlocks);
		if (signal.aborted) return;
		if (blocks.length === 0) {
			toast.show({
				message: "A kijelölt tartalom nem menthető (üres vagy nem olvasható ábra).",
				tone: "error",
				durationMs: 3500,
			});
			return;
		}
		const target = await ctx.call<ResolveClipTargetResult>("resolve-clip-target", {
			...(sourceChatId ? { chatId: sourceChatId } : {}),
		});
		if (signal.aborted) return;

		if (target.status === "auto") {
			const saved = await ctx.call<SaveStudyClipResult>("save-study-clip", {
				courseId: target.courseId,
				topicId: target.topicId,
				blocks,
				...(sourceChatId ? { sourceChatId } : {}),
				...(sourceMessageId ? { sourceMessageId } : {}),
			});
			showSavedClipToast(ctx, toast, saved, signal);
		} else {
			openClipTargetPickerDialog(ctx, target, blocks, sourceChatId, sourceMessageId, toast, signal);
		}
	} catch (err) {
		if (!signal.aborted) {
			toast.show({ message: formatErrorMessage(err), tone: "error", durationMs: 4500 });
		}
	}
}

export function registerStudyClipCapture(ctx: PluginFrontendContext): { dispose: () => void } {
	const controller = new AbortController();
	const onCtxAbort = () => controller.abort();
	ctx.signal.addEventListener("abort", onCtxAbort, { once: true });

	const toast = new ClipToastController();
	const unregisters: Array<() => void> = [];

	// A. Szövegkijelölés eszköztár regisztráció
	const host = ctx as SelectionActionHost;
	if (typeof host.registerSelectionAction === "function") {
		unregisters.push(
			host.registerSelectionAction({
				id: "save-study-clip",
				label: "Mentés",
				ariaLabel: "Mentés a Hasznos részek közé",
				icon: STATIC_BOOKMARK_SVG,
				run: (selCtx) => {
					// 1. sor szinkronban, MINDEN await ELŐTT!
					const draft = captureLiveSelectionDraft(document, selCtx);
					void persistCapturedDraft(
						ctx,
						draft,
						selCtx.sessionId,
						selCtx.sourceMessageId,
						toast,
						controller.signal,
					);
					return true;
				},
			}),
		);
	}

	// C. Delegált hover könyvjelzőgomb képekre / Mermaid diagramokra (/chat/* alatt)
	if (typeof document !== "undefined" && document.body && typeof window !== "undefined") {
		const hoverBtn = createEl("button", {
			className: "ep-clip-hover-btn",
			title: "Mentés a Hasznos részek közé",
			attrs: { type: "button", "aria-label": "Mentés a Hasznos részek közé" },
		});
		hoverBtn.appendChild(createBookmarkSvgElement(15));
		hoverBtn.hidden = true;
		document.body.appendChild(hoverBtn);

		let activeTarget: HTMLElement | null = null;
		let hideTimer: ReturnType<typeof setTimeout> | null = null;
		let pointerOnBtn = false;

		const clearHideTimer = () => {
			if (hideTimer) {
				clearTimeout(hideTimer);
				hideTimer = null;
			}
		};

		const hideBtn = () => {
			clearHideTimer();
			activeTarget = null;
			hoverBtn.hidden = true;
		};

		const positionBtn = (target: HTMLElement) => {
			if (!target.isConnected || !ctx.app.pathname().startsWith("/chat/")) {
				hideBtn();
				return;
			}
			const rect = target.getBoundingClientRect();
			if (rect.width < 24 || rect.height < 24) {
				hideBtn();
				return;
			}
			const top = Math.max(8, Math.min(window.innerHeight - 36, rect.top + 8));
			const left = Math.max(8, Math.min(window.innerWidth - 36, rect.right - 36));
			hoverBtn.style.top = `${Math.round(top)}px`;
			hoverBtn.style.left = `${Math.round(left)}px`;
			hoverBtn.hidden = false;
		};

		const scheduleGraceHide = () => {
			clearHideTimer();
			hideTimer = setTimeout(() => {
				if (!pointerOnBtn || !activeTarget?.isConnected || !ctx.app.pathname().startsWith("/chat/")) {
					hideBtn();
				}
			}, 150);
		};

		const onPointerOver = (ev: PointerEvent) => {
			if (controller.signal.aborted) return;
			if (ev.pointerType !== "mouse") return;
			if (!ctx.app.pathname().startsWith("/chat/")) {
				hideBtn();
				return;
			}
			const targetNode = ev.target instanceof Element ? ev.target : null;
			if (!targetNode) return;
			if (targetNode === hoverBtn || hoverBtn.contains(targetNode)) {
				clearHideTimer();
				return;
			}
			const match = targetNode.closest<HTMLElement>(HOVER_TARGET_SELECTOR);
			if (!match || !match.isConnected) {
				if (activeTarget && !pointerOnBtn) scheduleGraceHide();
				return;
			}
			clearHideTimer();
			activeTarget = match;
			positionBtn(match);
		};

		const onPointerOut = (ev: PointerEvent) => {
			if (!activeTarget) return;
			const related = ev.relatedTarget instanceof Node ? ev.relatedTarget : null;
			if (related && (activeTarget.contains(related) || hoverBtn.contains(related))) {
				return;
			}
			scheduleGraceHide();
		};

		hoverBtn.addEventListener(
			"pointerenter",
			() => {
				pointerOnBtn = true;
				clearHideTimer();
			},
			{ signal: controller.signal },
		);
		hoverBtn.addEventListener(
			"pointerleave",
			() => {
				pointerOnBtn = false;
				scheduleGraceHide();
			},
			{ signal: controller.signal },
		);
		hoverBtn.addEventListener(
			"click",
			(ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				const target = activeTarget;
				hideBtn();
				if (!target || !target.isConnected) return;
				const pathname = ctx.app.pathname();
				if (!pathname.startsWith("/chat/")) return;
				const chatId = extractChatIdFromPathname(pathname) ?? undefined;
				const { blocks, sourceMessageId } = captureHoverElementDraft(document, target);
				if (blocks.length > 0) {
					void persistCapturedDraft(ctx, blocks, chatId, sourceMessageId, toast, controller.signal);
				}
			},
			{ signal: controller.signal },
		);

		const onDismissEvent = () => {
			if (!activeTarget) return;
			if (!activeTarget.isConnected || !ctx.app.pathname().startsWith("/chat/")) {
				hideBtn();
			} else {
				hideBtn();
			}
		};
		const onKeyDown = (ev: KeyboardEvent) => {
			if (ev.key === "Escape") hideBtn();
		};

		document.addEventListener("pointerover", onPointerOver, { passive: true, signal: controller.signal });
		document.addEventListener("pointerout", onPointerOut, { passive: true, signal: controller.signal });
		document.addEventListener("keydown", onKeyDown, { signal: controller.signal });
		document.addEventListener("click", (ev) => {
			const t = ev.target instanceof Node ? ev.target : null;
			if (t && !hoverBtn.contains(t)) hideBtn();
		}, { capture: true, signal: controller.signal });
		window.addEventListener("scroll", onDismissEvent, { capture: true, passive: true, signal: controller.signal });
		window.addEventListener("resize", onDismissEvent, { passive: true, signal: controller.signal });
		window.addEventListener("popstate", hideBtn, { signal: controller.signal });
		window.addEventListener("blur", hideBtn, { signal: controller.signal });

		unregisters.push(() => {
			hideBtn();
			hoverBtn.remove();
		});
	}

	return {
		dispose: () => {
			ctx.signal.removeEventListener("abort", onCtxAbort);
			controller.abort();
			toast.dismiss();
			while (unregisters.length > 0) {
				try {
					unregisters.pop()?.();
				} catch {
					// ignore
				}
			}
		},
	};
}
