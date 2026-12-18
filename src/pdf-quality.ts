export type PageQualityReason = "image_only" | "low_text" | "garbled_glyphs" | "fragmented_math";

export interface PageQualityIssue {
	page: number;
	reasons: PageQualityReason[];
	charCount: number;
	garbledCount?: number;
	fragmentedLineRatio?: number;
}

export interface MarkdownPageSlice {
	page: number;
	startOffset: number;
	bodyStartOffset: number;
	endOffset: number;
	body: string;
}

export const MIN_CLEAN_PAGE_CHARS = 80;
export const GARBLED_MIN_COUNT = 2;
export const GARBLED_MAX_RATIO = 0.02;
export const FRAGMENTED_MATH_MIN_LINES = 4;
export const FRAGMENTED_MATH_MAX_RATIO = 0.4;

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/;
const HTML_PAGE_MARKER_RE = /<!--\s*page\s*:?\s*(\d+)\s*-->/i;
const BRACKET_PAGE_MARKER_RE = /^[ \t]*\[page\s*:?\s*(\d+)\][ \t]*$/i;
const DASH_PAGE_MARKER_RE = /^[ \t]*---[ \t]*page[ \t]*:?[ \t]*(\d+)[ \t]*---[ \t]*$/i;
const HEADING_PAGE_MARKER_RE = /^[ \t]{0,3}#{1,4}[ \t]+page[ \t]+(\d+)\b/i;
const GARBLED_TOKEN_RE = /\uFFFD|\(cid:\d+\)|[\uE000-\uF8FF]|[\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/giu;
const HR_LINE_RE = /^[-*_]{3,}$/;

interface ScannedLine {
	start: number;
	end: number;
	content: string;
}

function scanLines(text: string): ScannedLine[] {
	const lines: ScannedLine[] = [];
	let pos = 0;
	const len = text.length;
	while (pos < len) {
		const nl = text.indexOf("\n", pos);
		if (nl === -1) {
			const content = text.endsWith("\r") ? text.slice(pos, len - 1) : text.slice(pos, len);
			lines.push({ start: pos, end: len, content });
			break;
		}
		const contentEnd = nl > pos && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
		lines.push({ start: pos, end: nl + 1, content: text.slice(pos, contentEnd) });
		pos = nl + 1;
	}
	return lines;
}

function extractMarkerPage(lineContent: string): number | undefined {
	for (const re of [HTML_PAGE_MARKER_RE, BRACKET_PAGE_MARKER_RE, DASH_PAGE_MARKER_RE, HEADING_PAGE_MARKER_RE]) {
		const m = re.exec(lineContent);
		if (m?.[1]) {
			const n = Number.parseInt(m[1], 10);
			if (Number.isSafeInteger(n) && n >= 1) return n;
		}
	}
	return undefined;
}

/** Fence-aware page scanner extracting exact per-page body slices from Markdown text. */
export function scanMarkdownPages(text: string): {
	pages: Map<number, MarkdownPageSlice>;
	orderedPages: MarkdownPageSlice[];
	maxPage?: number;
} {
	const lines = scanLines(text);
	const markers: Array<{ page: number; startOffset: number; bodyStartOffset: number }> = [];
	let maxPage: number | undefined;
	let fence: { char: string; len: number } | null = null;

	for (const line of lines) {
		if (fence !== null) {
			const closeMatch = FENCE_CLOSE_RE.exec(line.content);
			if (
				closeMatch?.[1] &&
				closeMatch[1][0] === fence.char &&
				closeMatch[1].length >= fence.len
			) {
				fence = null;
			}
			continue;
		}
		const openMatch = FENCE_OPEN_RE.exec(line.content);
		if (openMatch?.[1]) {
			const marker = openMatch[1];
			const info = openMatch[2] ?? "";
			const ch = marker[0]!;
			if (!(ch === "`" && info.includes("`"))) {
				fence = { char: ch, len: marker.length };
				continue;
			}
		}

		const pageNum = extractMarkerPage(line.content);
		if (pageNum !== undefined) {
			markers.push({ page: pageNum, startOffset: line.start, bodyStartOffset: line.end });
			if (maxPage === undefined || pageNum > maxPage) {
				maxPage = pageNum;
			}
		}
	}

	const pages = new Map<number, MarkdownPageSlice>();
	const orderedPages: MarkdownPageSlice[] = [];
	for (let i = 0; i < markers.length; i += 1) {
		const curr = markers[i]!;
		const endOffset = i + 1 < markers.length ? markers[i + 1]!.startOffset : text.length;
		const body = text.slice(curr.bodyStartOffset, endOffset);
		const existing = pages.get(curr.page);
		if (existing) {
			existing.body = existing.body ? `${existing.body}\n${body}` : body;
			existing.endOffset = endOffset;
		} else {
			const slice: MarkdownPageSlice = {
				page: curr.page,
				startOffset: curr.startOffset,
				bodyStartOffset: curr.bodyStartOffset,
				endOffset,
				body,
			};
			pages.set(curr.page, slice);
			orderedPages.push(slice);
		}
	}

	return maxPage !== undefined ? { pages, orderedPages, maxPage } : { pages, orderedPages };
}

/** Extract single page body from indexed Markdown text (falls back to full text for page 1 if unmarked). */
export function extractPageBodyFromMarkdown(text: string, page: number): string | null {
	if (!Number.isInteger(page) || page < 1) return null;
	const { pages } = scanMarkdownPages(text);
	if (pages.size > 0) {
		const found = pages.get(page);
		return found ? found.body : null;
	}
	return page === 1 && text.trim().length > 0 ? text : null;
}

/**
 * Deterministic PDF extraction quality analyzer.
 * Detects missing/trailing `image_only` pages, `< 80` char `low_text`,
 * `>= 2` or `> 2%` replacement/CID/PUA `garbled_glyphs`, and `> 40%` 1-2 char `fragmented_math` lines.
 */
export function analyzePdfMarkdownQuality(
	text: string,
	opts?: { totalPages?: number },
): PageQualityIssue[] {
	const explicitTotal =
		opts?.totalPages !== undefined && Number.isInteger(opts.totalPages) && opts.totalPages >= 1
			? opts.totalPages
			: undefined;

	const { pages, maxPage } = scanMarkdownPages(text);
	const hasUnmarkedText = pages.size === 0 && text.trim().length > 0;
	const inferredMax = maxPage ?? (hasUnmarkedText ? 1 : 0);
	const totalPages = Math.max(inferredMax, explicitTotal ?? 0);
	if (totalPages < 1) return [];

	const issues: PageQualityIssue[] = [];

	for (let p = 1; p <= totalPages; p += 1) {
		const rawBody =
			pages.size > 0
				? (pages.get(p)?.body ?? "")
				: p === 1
					? text
					: "";
		const trimmedBody = rawBody.trim();
		const charCount = trimmedBody.length;

		if (charCount === 0) {
			issues.push({
				page: p,
				reasons: ["image_only"],
				charCount: 0,
			});
			continue;
		}

		const reasons: PageQualityReason[] = [];
		if (charCount < MIN_CLEAN_PAGE_CHARS) {
			reasons.push("low_text");
		}

		const garbledMatches = trimmedBody.match(GARBLED_TOKEN_RE);
		const garbledCount = garbledMatches ? garbledMatches.length : 0;
		if (garbledCount >= GARBLED_MIN_COUNT || garbledCount / charCount > GARBLED_MAX_RATIO) {
			reasons.push("garbled_glyphs");
		}

		const nonEmptyLines = trimmedBody
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter((line) => line.length > 0 && !HR_LINE_RE.test(line));
		let fragmentedLineRatio = 0;
		if (nonEmptyLines.length >= FRAGMENTED_MATH_MIN_LINES) {
			const shortLineCount = nonEmptyLines.filter((line) => line.length <= 2).length;
			fragmentedLineRatio = shortLineCount / nonEmptyLines.length;
			if (fragmentedLineRatio > FRAGMENTED_MATH_MAX_RATIO) {
				reasons.push("fragmented_math");
			}
		}

		if (reasons.length > 0) {
			const issue: PageQualityIssue = {
				page: p,
				reasons,
				charCount,
			};
			if (garbledCount > 0) {
				issue.garbledCount = garbledCount;
			}
			if (fragmentedLineRatio > FRAGMENTED_MATH_MAX_RATIO) {
				issue.fragmentedLineRatio = Number(fragmentedLineRatio.toFixed(3));
			}
			issues.push(issue);
		}
	}

	return issues;
}
