import type { SourceAnchor } from "./types.ts";

export const PDF_FIGURE_INDEX_PROMPT_MAX_CHARS = 700;
export const PDF_FIGURE_INDEX_CONTEXT_MAX_ENTRIES = 15;
export const PDF_FIGURE_INDEX_DEFAULT_MAX_SOURCES = 4;

const MAX_ENTRY_LABEL_CHARS = 72;
const MAX_PROMPT_TITLE_CHARS = 48;
const MIN_PROMPT_TITLE_CHARS = 8;
const PROMPT_HEADER = "PDF ábra- és tartalomjegyzék:";

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g;
const HAS_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
const VALID_PDF_URI_PREFIX = "plugin-asset://exam-planner/sources/";
const ATLAS_TITLE_RE = /abra|atlas|figure|slide/;
const GENERIC_PAGE_HEADING_RE =
	/^(?:page\s+\d+|p\.\s*\d+|\d+\.\s*(?:pdf[-\s]*)?oldal|(?:pdf[-\s]*)?oldal\s*\d+|slide\s+\d+|dia\s+\d+|\d+\.\s*dia)$/;
const GENERIC_DOCUMENT_HEADING_RE = /^(?:document|dokumentum)$/;
const PAGE_MARKER_LINE_RE =
	/^(?:<!--\s*page\s*:?\s*\d+\s*-->|\[page\s*:?\s*\d+\]|---[ \t]*page[ \t]*:?[ \t]*\d+[ \t]*---)$/i;
const ATX_HEADING_LINE_RE = /^[ \t]{0,3}#{1,6}[ \t]+(.+)$/;
const FORMULA_PLACEHOLDER_PREFIX_RE = /^A pontos képlet a PDF-ben található\.\s*/i;

const KEYWORD_STOPWORDS = new Set([
	// Hungarian (accent-stripped, len >= 3)
	"egy",
	"vagy",
	"hogy",
	"mint",
	"nem",
	"van",
	"volt",
	"lesz",
	"lehet",
	"kell",
	"csak",
	"mar",
	"meg",
	"mert",
	"mivel",
	"ezert",
	"azert",
	"ezt",
	"azt",
	"ezzel",
	"azzal",
	"ebben",
	"abban",
	"ahol",
	"amely",
	"amelyek",
	"akkor",
	"altal",
	"alatt",
	"felett",
	"kozott",
	"mellett",
	"nelkul",
	"szerint",
	"soran",
	"utan",
	"elott",
	"miatt",
	"tovabba",
	"illetve",
	"valamint",
	"tehat",
	"peldaul",
	"igen",
	"sem",
	"nincs",
	"mind",
	"minden",
	"tobb",
	"mas",
	"tetel",
	"tema",
	"jegyzet",
	"forras",
	"vizsga",
	"kerdes",
	"valasz",
	"pelda",
	"resz",
	"alapjan",
	"esetben",
	"oldal",
	"pdf",
	// English (len >= 3)
	"the",
	"and",
	"for",
	"with",
	"that",
	"this",
	"from",
	"are",
	"was",
	"were",
	"have",
	"has",
	"had",
	"not",
	"but",
	"can",
	"will",
	"into",
	"than",
	"then",
	"also",
	"when",
	"where",
	"which",
	"what",
	"how",
	"why",
	"about",
	"after",
	"before",
	"between",
	"page",
	"document",
]);

export interface PdfFigureIndexSectionInput {
	heading: string;
	pageStart?: number;
	pageEnd?: number;
	startOffset?: number;
	endOffset?: number;
}

export interface PdfFigureIndexVisionFigureInput {
	id?: string;
	kind?: string;
	caption: string;
	hasLabels: boolean;
	visibleLabels?: readonly string[];
}

export interface PdfFigureIndexVisionPageInput {
	page: number;
	figures: readonly PdfFigureIndexVisionFigureInput[];
}

export interface PdfFigureIndexSourceInput {
	sourceId: string;
	title: string;
	pdfUri?: string;
	totalPages?: number;
	indexed?: boolean;
	visionPages?: Readonly<Record<number, PdfFigureIndexVisionPageInput>> | null;
	sections?: readonly PdfFigureIndexSectionInput[] | null;
	rawText?: string | null;
}

export interface PdfFigureIndexEntry {
	page: number;
	text: string;
	kind: "figure" | "section";
	hasLabels?: boolean;
	/** Compact formatted string: `p. N: <caption> [labelled|unlabelled]` or `p. N: <heading>`. */
	formatted: string;
}

export interface PdfSourceCompactPreview {
	figureIndex?: string[];
	tocPreview?: string[];
}

export interface FormatCompactPdfFigureIndexOptions {
	/** Optional topic title / notes / query keywords used to prioritize relevant PDFs and pages. */
	topicKeywords?: string | readonly string[];
	/** Optional topic sourceAnchors to boost anchored PDFs and anchored page ranges. */
	sourceAnchors?: readonly SourceAnchor[];
	/** Hard output character budget for Turn 1 prompt block (default: 700). */
	maxChars?: number;
	/** Max entries considered per PDF (default: 15). */
	maxEntriesPerPdf?: number;
	/** Max PDFs included in the compact prompt block (default: 4). */
	maxSources?: number;
}

function foldText(raw: string): string {
	return raw
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase();
}

function safeSlicePrefix(text: string, end: number): string {
	let safeEnd = Math.max(0, Math.min(end, text.length));
	if (safeEnd > 0 && safeEnd < text.length) {
		const lastCode = text.charCodeAt(safeEnd - 1);
		if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
			safeEnd -= 1;
		}
	}
	return text.slice(0, safeEnd);
}

function clipText(text: string, maxLen: number, suffix = "…"): string {
	const trimmed = text.trim();
	if (maxLen <= 0) return "";
	if (trimmed.length <= maxLen) return trimmed;
	if (maxLen <= suffix.length) return safeSlicePrefix(trimmed, maxLen);
	const limit = maxLen - suffix.length;
	const candidate = safeSlicePrefix(trimmed, limit);
	const lastBreak = candidate.lastIndexOf(" ");
	const cut =
		lastBreak >= Math.floor(limit * 0.6)
			? safeSlicePrefix(candidate, lastBreak).trimEnd()
			: candidate.trimEnd();
	return cut + suffix;
}

function sanitizeInlineText(raw: unknown, maxLen: number): string {
	if (typeof raw !== "string") return "";
	const cleaned = raw
		.replace(CONTROL_CHAR_RE, " ")
		.replace(/</g, "\u2039")
		.replace(/>/g, "\u203A")
		.replace(/\s+/g, " ")
		.trim();
	if (!cleaned) return "";
	return clipText(cleaned, maxLen);
}

function normalizeTokenSet(raw: string): Set<string> {
	const folded = foldText(raw);
	const out = new Set<string>();
	for (const tok of folded.split(/[^\p{L}\p{N}]+/u)) {
		if (tok.length >= 3 && !KEYWORD_STOPWORDS.has(tok)) {
			out.add(tok);
		}
	}
	return out;
}

function extractKeywordList(input: string | readonly string[] | undefined): string[] {
	if (!input) return [];
	const parts = typeof input === "string" ? [input] : input;
	const seen = new Set<string>();
	const result: string[] = [];
	for (const part of parts) {
		if (typeof part !== "string" || !part.trim()) continue;
		for (const tok of normalizeTokenSet(part)) {
			if (!seen.has(tok)) {
				seen.add(tok);
				result.push(tok);
				if (result.length >= 64) return result;
			}
		}
	}
	return result;
}

function scoreKeywordOverlap(text: string, keywords: readonly string[]): number {
	if (keywords.length === 0 || !text) return 0;
	const folded = foldText(text);
	const textTokens = normalizeTokenSet(text);
	let score = 0;
	for (const kw of keywords) {
		if (textTokens.has(kw)) {
			score += 16;
			continue;
		}
		if (kw.length >= 5) {
			let matchedPrefix = false;
			for (const tt of textTokens) {
				const minLen = Math.min(kw.length, tt.length);
				const maxLen = Math.max(kw.length, tt.length);
				if (minLen >= 5 && minLen / maxLen >= 0.65 && (tt.startsWith(kw) || kw.startsWith(tt))) {
					matchedPrefix = true;
					break;
				}
			}
			if (matchedPrefix || folded.includes(kw)) {
				score += 9;
			}
		}
	}
	return score;
}

function isPerPageGenericHeading(heading: string): boolean {
	const folded = foldText(heading).replace(/\s+/g, " ").trim();
	return GENERIC_PAGE_HEADING_RE.test(folded);
}

export function isGenericPdfHeading(heading: string): boolean {
	const folded = foldText(heading).replace(/\s+/g, " ").trim();
	if (!folded) return true;
	return GENERIC_DOCUMENT_HEADING_RE.test(folded) || GENERIC_PAGE_HEADING_RE.test(folded);
}

export function isAtlasOrFigurePdfTitle(title: string): boolean {
	if (typeof title !== "string" || !title.trim()) return false;
	return ATLAS_TITLE_RE.test(foldText(title));
}

function extractRawPagePreview(rawText: string, sec: PdfFigureIndexSectionInput): string {
	if (
		typeof sec.startOffset !== "number" ||
		typeof sec.endOffset !== "number" ||
		!Number.isFinite(sec.startOffset) ||
		!Number.isFinite(sec.endOffset) ||
		sec.startOffset < 0 ||
		sec.endOffset <= sec.startOffset
	) {
		return "";
	}
	const slice = rawText.slice(sec.startOffset, Math.min(rawText.length, sec.endOffset));
	const bodyLines: string[] = [];
	for (const rawLine of slice.split(/\r?\n/)) {
		const trimmed = rawLine.trim();
		if (!trimmed) continue;
		if (PAGE_MARKER_LINE_RE.test(trimmed)) continue;
		const headingMatch = ATX_HEADING_LINE_RE.exec(trimmed);
		if (headingMatch?.[1]) {
			const hText = headingMatch[1].replace(/[ \t]+#+[ \t]*$/, "").trim();
			if (isGenericPdfHeading(hText)) continue;
			bodyLines.push(hText);
			continue;
		}
		bodyLines.push(trimmed);
	}
	const joined = bodyLines
		.join(" ")
		.replace(FORMULA_PLACEHOLDER_PREFIX_RE, "")
		.replace(/\s+/g, " ")
		.trim();
	if (!joined) return "";

	// Slide/atlas extracts frequently separate the slide title from notes with "•" or "|"
	let candidate = joined;
	const bulletParts = joined
		.split(/\s*[•|]\s*/)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
	if (bulletParts.length >= 2 && bulletParts[0]!.length >= 3) {
		candidate = bulletParts[0]!;
	}

	const cleaned = sanitizeInlineText(candidate, 60);
	if (cleaned.length < 3 || !/\p{L}/u.test(cleaned)) return "";
	return cleaned;
}

function buildVisionFigureCaption(fig: PdfFigureIndexVisionFigureInput): string {
	const direct = sanitizeInlineText(fig.caption, MAX_ENTRY_LABEL_CHARS);
	if (direct) return direct;
	if (Array.isArray(fig.visibleLabels) && fig.visibleLabels.length > 0) {
		const labels = fig.visibleLabels
			.map((lbl) => sanitizeInlineText(lbl, 32))
			.filter((lbl) => lbl.length > 0)
			.slice(0, 3)
			.join(", ");
		if (labels) return clipText(labels, MAX_ENTRY_LABEL_CHARS);
	}
	const kind = typeof fig.kind === "string" ? sanitizeInlineText(fig.kind, 24) : "";
	if (kind && kind.toLowerCase() !== "other") return kind;
	const id = typeof fig.id === "string" ? sanitizeInlineText(fig.id, 32) : "";
	return id || "figure";
}

export function extractPdfFigureIndexEntries(source: PdfFigureIndexSourceInput): {
	figureEntries: PdfFigureIndexEntry[];
	sectionEntries: PdfFigureIndexEntry[];
} {
	const figureEntries: PdfFigureIndexEntry[] = [];
	const visionFigurePages = new Set<number>();

	if (source.visionPages && typeof source.visionPages === "object") {
		const pageNums = Object.keys(source.visionPages)
			.map((k) => Number.parseInt(k, 10))
			.filter((n) => Number.isInteger(n) && n >= 1)
			.sort((a, b) => a - b);

		const seenFigures = new Set<string>();
		for (const pageNum of pageNums) {
			const pageEntry = source.visionPages[pageNum];
			if (!pageEntry || !Array.isArray(pageEntry.figures) || pageEntry.figures.length === 0) {
				continue;
			}
			const effectivePage =
				Number.isInteger(pageEntry.page) && pageEntry.page >= 1 ? pageEntry.page : pageNum;
			for (const fig of pageEntry.figures) {
				if (!fig || typeof fig !== "object") continue;
				const caption = buildVisionFigureCaption(fig);
				const hasLabels = fig.hasLabels === true;
				const dedupKey = `${effectivePage}\u0000${foldText(caption)}\u0000${hasLabels ? "1" : "0"}`;
				if (seenFigures.has(dedupKey)) continue;
				seenFigures.add(dedupKey);
				visionFigurePages.add(effectivePage);
				figureEntries.push({
					page: effectivePage,
					text: caption,
					kind: "figure",
					hasLabels,
					formatted: `p. ${effectivePage}: ${caption} [${hasLabels ? "labelled" : "unlabelled"}]`,
				});
			}
		}
	}

	const sectionEntries: PdfFigureIndexEntry[] = [];
	const sections = Array.isArray(source.sections) ? source.sections : [];
	if (sections.length > 0) {
		const seenSections = new Set<string>();
		for (const sec of sections) {
			if (!sec || typeof sec.heading !== "string") continue;
			if (isGenericPdfHeading(sec.heading)) continue;
			const page = sec.pageStart;
			if (page === undefined || !Number.isInteger(page) || page < 1) continue;
			if (visionFigurePages.has(page)) continue;
			const heading = sanitizeInlineText(sec.heading, MAX_ENTRY_LABEL_CHARS);
			if (!heading) continue;
			const dedupKey = `${page}\u0000${foldText(heading)}`;
			if (seenSections.has(dedupKey)) continue;
			seenSections.add(dedupKey);
			sectionEntries.push({
				page,
				text: heading,
				kind: "section",
				formatted: `p. ${page}: ${heading}`,
			});
		}

		// Real-world slide/atlas PDFs often index every page with generic per-page headings
		// (e.g., "1. PDF-oldal" or "Page 1"). When no Vision figures and no real headings exist,
		// extract a concise first-clause title from each page's rawText slice if provided.
		if (
			figureEntries.length === 0 &&
			sectionEntries.length === 0 &&
			typeof source.rawText === "string" &&
			source.rawText.trim().length > 0
		) {
			const seenRaw = new Set<string>();
			for (const sec of sections) {
				if (!sec || typeof sec.heading !== "string") continue;
				if (!isPerPageGenericHeading(sec.heading)) continue;
				const page = sec.pageStart;
				if (page === undefined || !Number.isInteger(page) || page < 1) continue;
				const snippet = extractRawPagePreview(source.rawText, sec);
				if (!snippet) continue;
				const dedupKey = `${page}\u0000${foldText(snippet)}`;
				if (seenRaw.has(dedupKey)) continue;
				seenRaw.add(dedupKey);
				sectionEntries.push({
					page,
					text: snippet,
					kind: "section",
					formatted: `p. ${page}: ${snippet}`,
				});
			}
		}
	}

	return { figureEntries, sectionEntries };
}

function buildAnchoredPageChecker(
	sourceId: string,
	sourceAnchors: readonly SourceAnchor[] | undefined,
): { isAnchoredSource: boolean; isAnchoredPage: (page: number) => boolean } {
	if (!sourceAnchors || sourceAnchors.length === 0) {
		return { isAnchoredSource: false, isAnchoredPage: () => false };
	}
	const matching = sourceAnchors.filter((a) => a.sourceId === sourceId);
	if (matching.length === 0) {
		return { isAnchoredSource: false, isAnchoredPage: () => false };
	}
	const ranges: Array<{ start: number; end: number }> = [];
	for (const anchor of matching) {
		const start = anchor.pageStart ?? anchor.pageEnd;
		const end = anchor.pageEnd ?? anchor.pageStart;
		if (start !== undefined && end !== undefined && Number.isInteger(start) && Number.isInteger(end)) {
			ranges.push({ start: Math.min(start, end), end: Math.max(start, end) });
		}
	}
	return {
		isAnchoredSource: true,
		isAnchoredPage: (page: number) => ranges.some((r) => page >= r.start && page <= r.end),
	};
}

function rankEntries(
	entries: readonly PdfFigureIndexEntry[],
	keywords: readonly string[],
	isAnchoredPage: (page: number) => boolean,
): Array<{ entry: PdfFigureIndexEntry; relevance: number; origIdx: number }> {
	return entries
		.map((entry, origIdx) => {
			let relevance = 0;
			if (isAnchoredPage(entry.page)) relevance += 40;
			relevance += scoreKeywordOverlap(entry.text, keywords);
			return { entry, relevance, origIdx };
		})
		.sort((a, b) => {
			if (b.relevance !== a.relevance) return b.relevance - a.relevance;
			if (a.entry.page !== b.entry.page) return a.entry.page - b.entry.page;
			return a.origIdx - b.origIdx;
		});
}

/**
 * Builds a bounded per-PDF preview (`figureIndex` / `tocPreview`, max 15 total entries)
 * suitable for attaching alongside `pdfUri` in `exam_planner_get_context`.
 */
export function buildCompactPdfPreview(
	source: PdfFigureIndexSourceInput,
	options?: {
		topicKeywords?: string | readonly string[];
		sourceAnchors?: readonly SourceAnchor[];
		maxEntries?: number;
	},
): PdfSourceCompactPreview {
	const cap = Math.max(
		1,
		Math.min(
			PDF_FIGURE_INDEX_CONTEXT_MAX_ENTRIES,
			Math.floor(options?.maxEntries ?? PDF_FIGURE_INDEX_CONTEXT_MAX_ENTRIES),
		),
	);
	const { figureEntries, sectionEntries } = extractPdfFigureIndexEntries(source);
	if (figureEntries.length === 0 && sectionEntries.length === 0) {
		return {};
	}

	const keywords = extractKeywordList(options?.topicKeywords);
	const { isAnchoredPage } = buildAnchoredPageChecker(source.sourceId, options?.sourceAnchors);

	const result: PdfSourceCompactPreview = {};
	let remaining = cap;

	if (figureEntries.length > 0) {
		const rankedFigures = rankEntries(figureEntries, keywords, isAnchoredPage)
			.slice(0, remaining)
			.map((item) => item.entry.formatted);
		if (rankedFigures.length > 0) {
			result.figureIndex = rankedFigures;
			remaining -= rankedFigures.length;
		}
	}

	if (remaining > 0 && sectionEntries.length > 0) {
		const rankedSections = rankEntries(sectionEntries, keywords, isAnchoredPage)
			.slice(0, remaining)
			.map((item) => item.entry.formatted);
		if (rankedSections.length > 0) {
			result.tocPreview = rankedSections;
		}
	}

	return result;
}

interface RankedPdfSource {
	source: PdfFigureIndexSourceInput;
	pdfUri: string;
	title: string;
	entries: PdfFigureIndexEntry[];
	score: number;
	origIdx: number;
}

function buildCompactSourceLine(
	item: RankedPdfSource,
	lineBudget: number,
	maxEntries: number,
): string | null {
	const uriTag = `[${item.pdfUri}]`;
	const barePrefix = `- ${uriTag}`;
	if (lineBudget < barePrefix.length) return null;

	const cleanTitle = sanitizeInlineText(item.title, MAX_PROMPT_TITLE_CHARS);
	let prefix: string;
	const fullPrefix = cleanTitle ? `- ${cleanTitle} ${uriTag}` : barePrefix;
	if (fullPrefix.length <= lineBudget) {
		prefix = fullPrefix;
	} else {
		const titleRoom = lineBudget - `-  ${uriTag}`.length;
		if (cleanTitle && titleRoom >= MIN_PROMPT_TITLE_CHARS) {
			prefix = `- ${clipText(cleanTitle, titleRoom)} ${uriTag}`;
		} else {
			prefix = barePrefix;
		}
	}

	if (item.entries.length === 0 || maxEntries <= 0) {
		return prefix;
	}

	const bodyBudget = lineBudget - prefix.length - 2; // ": "
	if (bodyBudget < 12) {
		return prefix;
	}

	const chosen: string[] = [];
	let bodyLen = 0;
	for (const entry of item.entries.slice(0, maxEntries)) {
		const sep = chosen.length > 0 ? 2 : 0; // "; "
		const nextLen = bodyLen + sep + entry.formatted.length;
		if (nextLen <= bodyBudget) {
			chosen.push(entry.formatted);
			bodyLen = nextLen;
			continue;
		}
		// Fit a cleanly clipped entry only if meaningful space remains and it won't truncate a figure tag awkwardly
		const availForOne = bodyBudget - bodyLen - sep;
		if (availForOne >= 20) {
			if (entry.kind === "figure") {
				const tag = entry.hasLabels ? " [labelled]" : " [unlabelled]";
				const pagePrefix = `p. ${entry.page}: `;
				const captionRoom = availForOne - pagePrefix.length - tag.length;
				if (captionRoom >= 8) {
					const clipped = `${pagePrefix}${clipText(entry.text, captionRoom)}${tag}`;
					if (clipped.length <= availForOne) {
						chosen.push(clipped);
					}
				}
			} else {
				const clipped = clipText(entry.formatted, availForOne);
				if (clipped.length <= availForOne) {
					chosen.push(clipped);
				}
			}
		}
		break;
	}

	return chosen.length > 0 ? `${prefix}: ${chosen.join("; ")}` : prefix;
}

/**
 * Formats a strictly bounded, pure Turn-1 prompt block summarizing attached/indexed PDF sources,
 * prioritizing cached Vision figures, topic keyword/anchor matches, and atlas/figure PDFs,
 * while always preserving complete `pdfUri`s within `maxChars` (default 700).
 * Returns `""` when no valid PDF sources with `pdfUri` are present.
 */
export function formatCompactPdfFigureIndex(
	sources: readonly PdfFigureIndexSourceInput[],
	options?: FormatCompactPdfFigureIndexOptions,
): string {
	if (!Array.isArray(sources) || sources.length === 0) return "";
	const maxChars = Math.max(0, Math.floor(options?.maxChars ?? PDF_FIGURE_INDEX_PROMPT_MAX_CHARS));
	if (maxChars <= PROMPT_HEADER.length + 4) return "";

	const maxEntriesPerPdf = Math.max(
		1,
		Math.min(
			PDF_FIGURE_INDEX_CONTEXT_MAX_ENTRIES,
			Math.floor(options?.maxEntriesPerPdf ?? PDF_FIGURE_INDEX_CONTEXT_MAX_ENTRIES),
		),
	);
	const maxSources = Math.max(1, Math.floor(options?.maxSources ?? PDF_FIGURE_INDEX_DEFAULT_MAX_SOURCES));
	const keywords = extractKeywordList(options?.topicKeywords);

	const ranked: RankedPdfSource[] = [];
	for (let i = 0; i < sources.length; i += 1) {
		const src = sources[i];
		if (!src || typeof src.pdfUri !== "string") continue;
		if (HAS_CONTROL_CHAR_RE.test(src.pdfUri)) continue;
		const pdfUri = src.pdfUri.trim();
		if (
			!pdfUri ||
			!pdfUri.startsWith(VALID_PDF_URI_PREFIX) ||
			!pdfUri.toLowerCase().endsWith(".pdf") ||
			/[\s[\]<>\\]/.test(pdfUri)
		) {
			continue;
		}

		const { figureEntries, sectionEntries } = extractPdfFigureIndexEntries(src);
		const { isAnchoredSource, isAnchoredPage } = buildAnchoredPageChecker(src.sourceId, options?.sourceAnchors);

		const rankedFigures = rankEntries(figureEntries, keywords, isAnchoredPage);
		const rankedSections = rankEntries(sectionEntries, keywords, isAnchoredPage);
		// Vision figures strictly precede fallback indexed sections.
		const combined = [...rankedFigures, ...rankedSections].slice(0, maxEntriesPerPdf);

		const title = sanitizeInlineText(src.title, MAX_PROMPT_TITLE_CHARS) || sanitizeInlineText(src.sourceId, 32) || "PDF";
		let score = 0;
		if (isAtlasOrFigurePdfTitle(src.title)) score += 50;
		if (isAnchoredSource) score += 45;
		if (figureEntries.length > 0) score += 30;
		score += Math.min(54, scoreKeywordOverlap(src.title, keywords));
		const bestEntryRelevance = combined.reduce((acc, item) => Math.max(acc, item.relevance), 0);
		score += Math.min(48, bestEntryRelevance);
		if (combined.length > 0) score += 5;

		ranked.push({
			source: src,
			pdfUri,
			title,
			entries: combined.map((c) => c.entry),
			score,
			origIdx: i,
		});
	}

	if (ranked.length === 0) return "";

	ranked.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		return a.origIdx - b.origIdx;
	});

	const selected = ranked.slice(0, maxSources);
	const lines: string[] = [PROMPT_HEADER];
	let currentLen = PROMPT_HEADER.length;

	for (let idx = 0; idx < selected.length; idx += 1) {
		const item = selected[idx]!;
		const totalAvail = maxChars - currentLen - 1; // "\n"
		if (totalAvail <= 0) break;

		const remainingOthers = selected.length - idx - 1;
		// Avoid letting the first PDF starve a second relevant PDF when multiple PDFs fit.
		let lineBudget = totalAvail;
		if (remainingOthers > 0) {
			const nextMinNeeded = `- [${selected[idx + 1]!.pdfUri}]`.length + 24;
			if (totalAvail > nextMinNeeded + 80) {
				const reservedForNext = Math.max(0, totalAvail - nextMinNeeded);
				const fairShare = Math.floor(totalAvail * 0.62);
				const targetBudget = Math.min(reservedForNext, fairShare);
				const minSelf = `- ${item.title} [${item.pdfUri}]`.length;
				lineBudget = Math.min(totalAvail, Math.max(minSelf, targetBudget));
			}
		}

		const line = buildCompactSourceLine(item, lineBudget, maxEntriesPerPdf);
		if (!line) continue;
		if (currentLen + 1 + line.length > maxChars) continue;
		lines.push(line);
		currentLen += 1 + line.length;
	}

	if (lines.length <= 1) return "";
	return lines.join("\n");
}
