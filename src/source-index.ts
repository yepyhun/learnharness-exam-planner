import { createHash } from "node:crypto";

export const DEFAULT_SEARCH_LIMIT = 5;
export const MAX_SEARCH_LIMIT = 10;
export const MAX_SNIPPET_CHARS = 300;
export const DEFAULT_SECTION_MAX_CHARS = 8000;
export const HARD_SECTION_MAX_CHARS = 12000;

export interface IndexedSection {
	id: string;
	heading: string;
	level: number;
	pageStart?: number;
	pageEnd?: number;
	startOffset: number;
	endOffset: number;
	charLength: number;
}

export interface SourceIndex {
	version: 1;
	sourceId: string;
	kind: "md" | "pdf";
	sha256: string;
	totalChars: number;
	totalPages?: number;
	sections: IndexedSection[];
}

export interface SourceSearchHit {
	sourceId: string;
	sectionId: string;
	heading: string;
	pageStart?: number;
	pageEnd?: number;
	score: number;
	snippet: string;
}

export interface SourceSectionResult {
	sourceId: string;
	heading?: string;
	pageStart?: number;
	pageEnd?: number;
	content: string;
	truncated: boolean;
	totalMatchedChars: number;
}

export interface ReadIndexedSectionOptions {
	heading?: string;
	pageStart?: number;
	pageEnd?: number;
	maxChars?: number;
}

interface ScannedLine {
	start: number;
	end: number;
	content: string;
}

interface PageMarker {
	page: number;
	startOffset: number;
	endOffset: number;
}

interface RawHeading {
	level: number;
	heading: string;
	startOffset: number;
}

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/;
const ATX_HEADING_RE = /^[ \t]{0,3}(#{1,4})[ \t]+(.+)$/;
const HTML_PAGE_MARKER_RE = /<!--\s*page\s*:?\s*(\d+)\s*-->/i;
const BRACKET_PAGE_MARKER_RE = /^[ \t]*\[page\s*:?\s*(\d+)\][ \t]*$/i;
const DASH_PAGE_MARKER_RE = /^[ \t]*---[ \t]*page[ \t]*:?[ \t]*(\d+)[ \t]*---[ \t]*$/i;
const HEADING_PAGE_MARKER_RE = /^[ \t]{0,3}#{1,4}[ \t]+page[ \t]+(\d+)\b/i;

function foldText(input: string): string {
	return input
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase();
}

function tokenizeQuery(query: string): string[] {
	const folded = foldText(query);
	const raw = folded.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 0);
	const seen = new Set<string>();
	const unique: string[] = [];
	for (const token of raw) {
		if (!seen.has(token)) {
			seen.add(token);
			unique.push(token);
		}
	}
	return unique;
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

function extractPageNumber(lineContent: string): number | undefined {
	const mHtml = HTML_PAGE_MARKER_RE.exec(lineContent);
	if (mHtml?.[1]) {
		const n = Number.parseInt(mHtml[1], 10);
		if (Number.isSafeInteger(n) && n >= 1) return n;
	}
	const mBracket = BRACKET_PAGE_MARKER_RE.exec(lineContent);
	if (mBracket?.[1]) {
		const n = Number.parseInt(mBracket[1], 10);
		if (Number.isSafeInteger(n) && n >= 1) return n;
	}
	const mDash = DASH_PAGE_MARKER_RE.exec(lineContent);
	if (mDash?.[1]) {
		const n = Number.parseInt(mDash[1], 10);
		if (Number.isSafeInteger(n) && n >= 1) return n;
	}
	const mHeading = HEADING_PAGE_MARKER_RE.exec(lineContent);
	if (mHeading?.[1]) {
		const n = Number.parseInt(mHeading[1], 10);
		if (Number.isSafeInteger(n) && n >= 1) return n;
	}
	return undefined;
}

function isPurePageMarkerLine(lineContent: string): boolean {
	const trimmed = lineContent.trim();
	if (trimmed.length === 0) return true;
	if (BRACKET_PAGE_MARKER_RE.test(trimmed)) return true;
	if (DASH_PAGE_MARKER_RE.test(trimmed)) return true;
	const strippedHtml = trimmed.replace(/<!--\s*page\s*:?\s*\d+\s*-->/gi, "").trim();
	return strippedHtml.length === 0;
}

function scanStructure(text: string): { headings: RawHeading[]; pageMarkers: PageMarker[]; maxPage?: number } {
	const lines = scanLines(text);
	const headings: RawHeading[] = [];
	const pageMarkers: PageMarker[] = [];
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

		const pageNum = extractPageNumber(line.content);
		if (pageNum !== undefined) {
			pageMarkers.push({ page: pageNum, startOffset: line.start, endOffset: line.end });
			if (maxPage === undefined || pageNum > maxPage) {
				maxPage = pageNum;
			}
		}

		const headingMatch = ATX_HEADING_RE.exec(line.content);
		if (headingMatch?.[1] && headingMatch[2]) {
			const level = headingMatch[1].length;
			const cleaned = headingMatch[2].replace(/[ \t]+#+[ \t]*$/, "").trim();
			if (cleaned.length > 0) {
				headings.push({
					level,
					heading: cleaned,
					startOffset: line.start,
				});
			}
		}
	}

	return { headings, pageMarkers, maxPage };
}

function computeSectionPages(
	startOffset: number,
	endOffset: number,
	pageMarkers: PageMarker[],
	text: string,
): { pageStart?: number; pageEnd?: number } {
	if (pageMarkers.length === 0) return {};

	let activeAtStart: number | undefined;
	let minInside: number | undefined;
	let maxInside: number | undefined;

	for (const marker of pageMarkers) {
		if (marker.startOffset <= startOffset) {
			activeAtStart = marker.page;
		} else if (marker.startOffset < endOffset) {
			// A trailing page marker with no substantive content before the next heading belongs to the next section
			if (!hasSubstantiveContent(text.slice(marker.endOffset, endOffset))) {
				continue;
			}
			if (minInside === undefined || marker.page < minInside) minInside = marker.page;
			if (maxInside === undefined || marker.page > maxInside) maxInside = marker.page;
		} else {
			break;
		}
	}

	const pageStart = activeAtStart ?? minInside;
	if (pageStart === undefined) return {};
	let pageEnd = pageStart;
	if (maxInside !== undefined && maxInside > pageEnd) {
		pageEnd = maxInside;
	}
	return { pageStart, pageEnd };
}

function hasSubstantiveContent(slice: string): boolean {
	for (const line of scanLines(slice)) {
		if (!isPurePageMarkerLine(line.content)) {
			return true;
		}
	}
	return false;
}

export function buildMarkdownSourceIndex(
	sourceId: string,
	kind: "md" | "pdf",
	text: string,
): SourceIndex {
	const sha256 = createHash("sha256").update(text, "utf8").digest("hex");
	const totalChars = text.length;

	if (totalChars === 0) {
		return {
			version: 1,
			sourceId,
			kind,
			sha256,
			totalChars: 0,
			sections: [],
		};
	}

	const { headings, pageMarkers, maxPage } = scanStructure(text);
	const rawSections: Array<{
		heading: string;
		level: number;
		startOffset: number;
		endOffset: number;
	}> = [];

	if (headings.length > 0) {
		const firstStart = headings[0]!.startOffset;
		if (firstStart > 0 && hasSubstantiveContent(text.slice(0, firstStart))) {
			rawSections.push({
				heading: "Document",
				level: 1,
				startOffset: 0,
				endOffset: firstStart,
			});
		}
		for (let i = 0; i < headings.length; i += 1) {
			const curr = headings[i]!;
			const nextStart = i + 1 < headings.length ? headings[i + 1]!.startOffset : totalChars;
			rawSections.push({
				heading: curr.heading,
				level: curr.level,
				startOffset: curr.startOffset,
				endOffset: nextStart,
			});
		}
	} else if (pageMarkers.length > 0) {
		const firstStart = pageMarkers[0]!.startOffset;
		if (firstStart > 0 && hasSubstantiveContent(text.slice(0, firstStart))) {
			rawSections.push({
				heading: "Document",
				level: 1,
				startOffset: 0,
				endOffset: firstStart,
			});
		}
		for (let i = 0; i < pageMarkers.length; i += 1) {
			const curr = pageMarkers[i]!;
			const nextStart = i + 1 < pageMarkers.length ? pageMarkers[i + 1]!.startOffset : totalChars;
			rawSections.push({
				heading: `Page ${curr.page}`,
				level: 1,
				startOffset: curr.startOffset,
				endOffset: nextStart,
			});
		}
	} else {
		rawSections.push({
			heading: "Document",
			level: 1,
			startOffset: 0,
			endOffset: totalChars,
		});
	}

	const sections: IndexedSection[] = rawSections.map((sec, idx) => {
		const pages = computeSectionPages(sec.startOffset, sec.endOffset, pageMarkers, text);
		const item: IndexedSection = {
			id: `sec_${idx + 1}`,
			heading: sec.heading,
			level: sec.level,
			startOffset: sec.startOffset,
			endOffset: sec.endOffset,
			charLength: sec.endOffset - sec.startOffset,
		};
		if (pages.pageStart !== undefined) item.pageStart = pages.pageStart;
		if (pages.pageEnd !== undefined) item.pageEnd = pages.pageEnd;
		return item;
	});

	const index: SourceIndex = {
		version: 1,
		sourceId,
		kind,
		sha256,
		totalChars,
		sections,
	};
	if (maxPage !== undefined) {
		index.totalPages = maxPage;
	}
	return index;
}

function buildFoldMap(text: string): { folded: string; origIndex: number[] } {
	let folded = "";
	const origIndex: number[] = [];
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i]!;
		const f = ch
			.normalize("NFD")
			.replace(/[\u0300-\u036f]/g, "")
			.toLowerCase();
		for (let j = 0; j < f.length; j += 1) {
			folded += f[j]!;
			origIndex.push(i);
		}
	}
	return { folded, origIndex };
}

function countOccurrences(haystack: string, needle: string, maxCount: number): number {
	if (needle.length === 0) return 0;
	let count = 0;
	let pos = 0;
	while (count < maxCount) {
		const idx = haystack.indexOf(needle, pos);
		if (idx === -1) break;
		count += 1;
		pos = idx + needle.length;
	}
	return count;
}

function isWordBoundaryChar(ch: string | undefined): boolean {
	if (!ch) return true;
	return !/[\p{L}\p{N}]/u.test(ch);
}

function hasWholeWord(haystack: string, needle: string): boolean {
	let pos = 0;
	while (pos <= haystack.length - needle.length) {
		const idx = haystack.indexOf(needle, pos);
		if (idx === -1) return false;
		const before = idx > 0 ? haystack[idx - 1] : undefined;
		const after = idx + needle.length < haystack.length ? haystack[idx + needle.length] : undefined;
		if (isWordBoundaryChar(before) && isWordBoundaryChar(after)) {
			return true;
		}
		pos = idx + 1;
	}
	return false;
}

function buildSnippet(sectionText: string, tokens: string[], phrase: string): string {
	const cleaned = sectionText.replace(/\s+/g, " ").trim();
	if (cleaned.length <= MAX_SNIPPET_CHARS) {
		return cleaned;
	}

	const { folded, origIndex } = buildFoldMap(cleaned);
	let matchFoldPos = -1;
	if (tokens.length > 1) {
		matchFoldPos = folded.indexOf(phrase);
	}
	if (matchFoldPos === -1) {
		for (const token of tokens) {
			const idx = folded.indexOf(token);
			if (idx !== -1 && (matchFoldPos === -1 || idx < matchFoldPos)) {
				matchFoldPos = idx;
			}
		}
	}

	const origPos = matchFoldPos >= 0 ? (origIndex[matchFoldPos] ?? 0) : 0;
	const leadContext = 80;
	const rawStart = Math.max(0, origPos - leadContext);
	const needPrefix = rawStart > 0;
	const prefix = needPrefix ? "..." : "";

	// Reserve room for prefix and potential suffix
	const maxBodyWithSuffix = MAX_SNIPPET_CHARS - prefix.length - 3;
	let start = rawStart;
	if (needPrefix) {
		const spaceAfter = cleaned.indexOf(" ", start);
		if (spaceAfter !== -1 && spaceAfter - start < 20 && spaceAfter < origPos) {
			start = spaceAfter + 1;
		}
	}

	if (cleaned.length - start <= MAX_SNIPPET_CHARS - prefix.length) {
		return `${prefix}${cleaned.slice(start)}`.slice(0, MAX_SNIPPET_CHARS);
	}

	let end = Math.min(cleaned.length, start + maxBodyWithSuffix);
	const lastSpace = cleaned.lastIndexOf(" ", end);
	if (lastSpace > start + Math.floor(maxBodyWithSuffix * 0.6)) {
		end = lastSpace;
	}
	const snippet = `${prefix}${cleaned.slice(start, end).trimEnd()}...`;
	return snippet.length <= MAX_SNIPPET_CHARS ? snippet : snippet.slice(0, MAX_SNIPPET_CHARS);
}

export function searchSourceIndex(
	index: SourceIndex,
	rawText: string,
	query: string,
	limit = DEFAULT_SEARCH_LIMIT,
): SourceSearchHit[] {
	const safeLimit = Number.isFinite(limit)
		? Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(limit)))
		: DEFAULT_SEARCH_LIMIT;
	const tokens = tokenizeQuery(query);
	if (tokens.length === 0 || index.sections.length === 0) {
		return [];
	}

	const phrase = tokens.join(" ");
	const scored: Array<{ hit: SourceSearchHit; startOffset: number }> = [];

	for (const sec of index.sections) {
		const sectionText = rawText.slice(sec.startOffset, sec.endOffset);
		const foldedHeading = foldText(sec.heading);
		const foldedBody = foldText(sectionText);

		let score = 0;
		let matchedTokens = 0;

		if (tokens.length > 1) {
			if (foldedHeading.includes(phrase)) score += 16;
			if (foldedBody.includes(phrase)) score += 5;
		}

		for (const token of tokens) {
			let tokenHit = false;
			if (foldedHeading.includes(token)) {
				score += 10;
				if (hasWholeWord(foldedHeading, token)) {
					score += 4;
				}
				tokenHit = true;
			}
			const bodyCount = countOccurrences(foldedBody, token, 5);
			if (bodyCount > 0) {
				score += 3 + (bodyCount - 1);
				tokenHit = true;
			}
			if (tokenHit) {
				matchedTokens += 1;
			}
		}

		if (score <= 0) continue;
		if (matchedTokens > 1) {
			score += matchedTokens * 3;
		}
		if (matchedTokens === tokens.length && tokens.length > 1) {
			score += 6;
		}

		const hit: SourceSearchHit = {
			sourceId: index.sourceId,
			sectionId: sec.id,
			heading: sec.heading,
			score,
			snippet: buildSnippet(sectionText, tokens, phrase),
		};
		if (sec.pageStart !== undefined) hit.pageStart = sec.pageStart;
		if (sec.pageEnd !== undefined) hit.pageEnd = sec.pageEnd;
		scored.push({ hit, startOffset: sec.startOffset });
	}

	scored.sort((a, b) => {
		if (b.hit.score !== a.hit.score) return b.hit.score - a.hit.score;
		return a.startOffset - b.startOffset;
	});

	return scored.slice(0, safeLimit).map((item) => item.hit);
}

function truncateCleanly(
	text: string,
	maxChars: number,
): { content: string; truncated: boolean; totalMatchedChars: number } {
	const totalMatchedChars = text.length;
	if (totalMatchedChars <= maxChars) {
		return { content: text, truncated: false, totalMatchedChars };
	}

	const candidate = text.slice(0, maxChars);
	const minCut = Math.floor(maxChars * 0.5);

	const paraBreak = candidate.lastIndexOf("\n\n");
	if (paraBreak >= minCut) {
		return {
			content: candidate.slice(0, paraBreak).trimEnd(),
			truncated: true,
			totalMatchedChars,
		};
	}

	const lineBreak = candidate.lastIndexOf("\n");
	if (lineBreak >= minCut) {
		return {
			content: candidate.slice(0, lineBreak).trimEnd(),
			truncated: true,
			totalMatchedChars,
		};
	}

	const wordBreak = candidate.lastIndexOf(" ");
	if (wordBreak >= Math.floor(maxChars * 0.7)) {
		return {
			content: candidate.slice(0, wordBreak).trimEnd(),
			truncated: true,
			totalMatchedChars,
		};
	}

	return {
		content: candidate,
		truncated: true,
		totalMatchedChars,
	};
}

function findHeadingSectionIndex(sections: IndexedSection[], queryHeading: string): number {
	const target = queryHeading.trim();
	if (target.length === 0) return -1;

	// 1. Exact match
	for (let i = 0; i < sections.length; i += 1) {
		if (sections[i]!.heading.trim() === target) return i;
	}
	// 2. Case-insensitive exact match
	const targetLower = target.toLowerCase();
	for (let i = 0; i < sections.length; i += 1) {
		if (sections[i]!.heading.trim().toLowerCase() === targetLower) return i;
	}
	// 3. Accent-folded exact match
	const targetFolded = foldText(target);
	for (let i = 0; i < sections.length; i += 1) {
		if (foldText(sections[i]!.heading.trim()) === targetFolded) return i;
	}
	// 4. Accent-folded substring match
	for (let i = 0; i < sections.length; i += 1) {
		if (foldText(sections[i]!.heading).includes(targetFolded)) return i;
	}
	return -1;
}

export function readIndexedSection(
	index: SourceIndex,
	rawText: string,
	opts: ReadIndexedSectionOptions,
): SourceSectionResult {
	const maxChars =
		opts.maxChars !== undefined && Number.isFinite(opts.maxChars)
			? Math.max(1, Math.min(HARD_SECTION_MAX_CHARS, Math.floor(opts.maxChars)))
			: DEFAULT_SECTION_MAX_CHARS;

	const headingQuery = opts.heading?.trim();
	if (headingQuery) {
		const matchIdx = findHeadingSectionIndex(index.sections, headingQuery);
		if (matchIdx === -1) {
			return {
				sourceId: index.sourceId,
				content: "",
				truncated: false,
				totalMatchedChars: 0,
			};
		}

		const rootSec = index.sections[matchIdx]!;
		let endOffset = rootSec.endOffset;
		let pageStart = rootSec.pageStart;
		let pageEnd = rootSec.pageEnd;

		for (let i = matchIdx + 1; i < index.sections.length; i += 1) {
			const nextSec = index.sections[i]!;
			if (nextSec.level <= rootSec.level) break;
			endOffset = nextSec.endOffset;
			if (pageStart === undefined && nextSec.pageStart !== undefined) {
				pageStart = nextSec.pageStart;
			}
			if (nextSec.pageEnd !== undefined) {
				pageEnd = pageEnd === undefined ? nextSec.pageEnd : Math.max(pageEnd, nextSec.pageEnd);
			}
		}

		const slice = rawText.slice(rootSec.startOffset, endOffset);
		const trimmed = truncateCleanly(slice, maxChars);
		const result: SourceSectionResult = {
			sourceId: index.sourceId,
			heading: rootSec.heading,
			content: trimmed.content,
			truncated: trimmed.truncated,
			totalMatchedChars: trimmed.totalMatchedChars,
		};
		if (pageStart !== undefined) result.pageStart = pageStart;
		if (pageEnd !== undefined) result.pageEnd = pageEnd;
		return result;
	}

	if (opts.pageStart !== undefined || opts.pageEnd !== undefined) {
		const reqStart = Math.max(1, Math.floor(opts.pageStart ?? opts.pageEnd ?? 1));
		const reqEnd = Math.max(reqStart, Math.floor(opts.pageEnd ?? opts.pageStart ?? reqStart));

		const { pageMarkers } = scanStructure(rawText);
		if (pageMarkers.length > 0) {
			let startIdx = -1;
			let lastIncludedIdx = -1;
			for (let i = 0; i < pageMarkers.length; i += 1) {
				const p = pageMarkers[i]!.page;
				if (p >= reqStart && p <= reqEnd) {
					if (startIdx === -1) startIdx = i;
					lastIncludedIdx = i;
				}
			}

			if (startIdx !== -1 && lastIncludedIdx !== -1) {
				const sliceStart = pageMarkers[startIdx]!.startOffset;
				let sliceEnd = rawText.length;
				for (let i = lastIncludedIdx + 1; i < pageMarkers.length; i += 1) {
					if (pageMarkers[i]!.page > reqEnd) {
						sliceEnd = pageMarkers[i]!.startOffset;
						break;
					}
				}

				const slice = rawText.slice(sliceStart, sliceEnd);
				const trimmed = truncateCleanly(slice, maxChars);
				const overlapping = index.sections.filter(
					(s) => s.endOffset > sliceStart && s.startOffset < sliceEnd,
				);
				const result: SourceSectionResult = {
					sourceId: index.sourceId,
					pageStart: pageMarkers[startIdx]!.page,
					pageEnd: pageMarkers[lastIncludedIdx]!.page,
					content: trimmed.content,
					truncated: trimmed.truncated,
					totalMatchedChars: trimmed.totalMatchedChars,
				};
				if (overlapping.length === 1) {
					result.heading = overlapping[0]!.heading;
				}
				return result;
			}
		}

		// Fallback to section-level page range when explicit markers aren't in rawText
		const matched = index.sections.filter((sec) => {
			if (sec.pageStart === undefined) return false;
			const secEnd = sec.pageEnd ?? sec.pageStart;
			return secEnd >= reqStart && sec.pageStart <= reqEnd;
		});

		if (matched.length === 0) {
			return {
				sourceId: index.sourceId,
				content: "",
				truncated: false,
				totalMatchedChars: 0,
			};
		}

		const sliceStart = matched[0]!.startOffset;
		const sliceEnd = matched[matched.length - 1]!.endOffset;
		const slice = rawText.slice(sliceStart, sliceEnd);
		const trimmed = truncateCleanly(slice, maxChars);
		const result: SourceSectionResult = {
			sourceId: index.sourceId,
			pageStart: matched[0]!.pageStart,
			pageEnd: matched[matched.length - 1]!.pageEnd ?? matched[matched.length - 1]!.pageStart,
			content: trimmed.content,
			truncated: trimmed.truncated,
			totalMatchedChars: trimmed.totalMatchedChars,
		};
		if (matched.length === 1) {
			result.heading = matched[0]!.heading;
		}
		return result;
	}

	const trimmed = truncateCleanly(rawText, maxChars);
	const result: SourceSectionResult = {
		sourceId: index.sourceId,
		content: trimmed.content,
		truncated: trimmed.truncated,
		totalMatchedChars: trimmed.totalMatchedChars,
	};
	if (index.sections.length === 1) {
		result.heading = index.sections[0]!.heading;
	}
	if (index.sections[0]?.pageStart !== undefined) {
		result.pageStart = index.sections[0].pageStart;
	}
	const lastSec = index.sections[index.sections.length - 1];
	if (lastSec?.pageEnd !== undefined) {
		result.pageEnd = lastSec.pageEnd;
	}
	return result;
}
