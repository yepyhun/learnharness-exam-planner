import { extractPageBodyFromMarkdown, type PageQualityIssue, type PageQualityReason } from "./pdf-quality.ts";

export const CITATION_KEY_PREFIX = "ep-cite:";
export const MAX_VERIFY_CITATIONS_BATCH = 64;
export const QUOTE_NGRAM_THRESHOLD = 0.8;

export type CitationVerifyStatus =
	| "verified"
	| "page_verified"
	| "needs_vision_check"
	| "quote_mismatch"
	| "page_out_of_range"
	| "source_not_found"
	| "ambiguous_source";

export type CitationUiStatus = CitationVerifyStatus | "pending" | "error";

export interface ParsedSourceCitation {
	raw: string;
	start: number;
	end: number;
	title: string;
	sourceIdHint?: string;
	page: number;
	quote?: string;
	hash: string;
}

export interface CitationVerifyInputItem {
	raw?: string;
	title: string;
	sourceIdHint?: string;
	page: number;
	quote?: string;
	hash?: string;
}

export interface CitationVerificationResult {
	hash: string;
	status: CitationVerifyStatus;
	courseId?: string;
	sourceId?: string;
	sourceKind?: "md" | "pdf";
	sourceTitle?: string;
	sourceSha256?: string;
	page: number;
	totalPages?: number;
	sourceLayer?: "pdf_text" | "vision_cache";
	excerpt?: string;
	suspectReasons?: PageQualityReason[];
	candidateSourceIds?: string[];
	candidateTitles?: string[];
	message?: string;
}

export interface VerifySourceCitationsResponse {
	boundCourseId: string | null;
	results: Record<string, CitationVerificationResult>;
}

export interface VerifiableCourseSource {
	id: string;
	title: string;
	kind: "md" | "pdf";
	sha256: string;
	indexed: boolean;
	totalPages?: number;
}

export interface LoadedSourceForVerification {
	rawText: string;
	totalPages?: number;
	suspectPages?: readonly PageQualityIssue[];
	visionPages?: Readonly<Record<number, { markdown: string }>>;
}

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const FNV_MASK_64 = 0xffffffffffffffffn;

/** Deterministic browser-safe FNV-1a 64-bit hex digest (16 lowercase hex chars). */
export function fnv1a64Hex(input: string): string {
	const bytes = new TextEncoder().encode(input);
	let hash = FNV_OFFSET_BASIS_64;
	for (let i = 0; i < bytes.length; i += 1) {
		hash ^= BigInt(bytes[i]!);
		hash = (hash * FNV_PRIME_64) & FNV_MASK_64;
	}
	return hash.toString(16).padStart(16, "0");
}

export function computeCitationHash(item: {
	title: string;
	sourceIdHint?: string;
	page: number;
	quote?: string;
}): string {
	const canonical = `${item.title.trim()}\u0000${item.sourceIdHint?.trim() ?? ""}\u0000${item.page}\u0000${item.quote?.trim() ?? ""}`;
	return fnv1a64Hex(canonical);
}

/**
 * Build inline decorator `data-decorator-key`: `ep-cite:<status>:<fnv1a64hex>`.
 * W3: Never truncate to 30 chars; max length is ~43 chars (well within host 256-char cap).
 */
export function buildCitationDecoratorKey(status: CitationUiStatus, hash: string): string {
	return `${CITATION_KEY_PREFIX}${status}:${hash}`;
}

export function parseCitationDecoratorKey(key: string): { status: CitationUiStatus; hash: string } | null {
	if (!key.startsWith(CITATION_KEY_PREFIX)) return null;
	const rest = key.slice(CITATION_KEY_PREFIX.length);
	const sep = rest.indexOf(":");
	if (sep <= 0) return null;
	const status = rest.slice(0, sep) as CitationUiStatus;
	const hash = rest.slice(sep + 1);
	if (!/^[0-9a-f]{16}$/.test(hash)) return null;
	return { status, hash };
}

/**
 * Pipe-free GFM-table-safe citation matcher:
 * - `[Forrás: <cím>, p. N]`
 * - `[Forrás: <cím>, p. N — "idézet"]` (supports `"..."`, `„...”`, `“...”`, and `—` / `–` / `-`)
 * - `[Forrás: <cím> (#src_<id>), p. N]`
 */
const SOURCE_CITATION_RE =
	/\[Forr[aá]s:\s*([^\]|\n]+?)(?:\s*\(#(src_[A-Za-z0-9_-]{1,64})\))?\s*,\s*p\.\s*(\d{1,6})(?:\s*(?:—|–|-)\s*(?:"([^"|\n]{1,500})"|„([^”"|\n]{1,500})”|“([^”|\n]{1,500})”))?\s*\]/g;

export function parseSourceCitations(text: string): ParsedSourceCitation[] {
	if (!text || !text.includes("[Forr")) {
		// Fast path for non-matching prose (still handle lowercase/unaccented if present)
		if (!text || !/\[Forr[aá]s:/i.test(text)) return [];
	}
	const out: ParsedSourceCitation[] = [];
	SOURCE_CITATION_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = SOURCE_CITATION_RE.exec(text)) !== null) {
		const raw = match[0];
		const title = (match[1] ?? "").trim();
		if (!title) continue;
		const sourceIdHint = match[2]?.trim() || undefined;
		const page = Number.parseInt(match[3]!, 10);
		if (!Number.isSafeInteger(page)) continue;
		const rawQuote = match[4] ?? match[5] ?? match[6];
		const quote = rawQuote !== undefined ? rawQuote.trim() : undefined;
		const hash = computeCitationHash({ title, sourceIdHint, page, quote });
		out.push({
			raw,
			start: match.index,
			end: match.index + raw.length,
			title,
			...(sourceIdHint ? { sourceIdHint } : {}),
			page,
			...(quote ? { quote } : {}),
			hash,
		});
	}
	return out;
}

function foldCitationTitle(raw: string): string {
	return raw
		.trim()
		.replace(/\.(?:pdf|md|markdown)$/i, "")
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}

function normalizeForQuoteMatch(raw: string): string {
	return raw
		// Join words broken across PDF line-end hyphens ("elektro-\nkémiai" -> "elektrokémiai")
		.replace(/-\s*\r?\n\s*/g, "")
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		// Normalize all dash variants
		.replace(/[\u2010-\u2015\u2212-]/g, "-")
		// Collapse punctuation (except hyphens kept in one pass) and whitespace
		.replace(/[^\p{L}\p{N}-]+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function normalizeHyphenless(raw: string): string {
	return normalizeForQuoteMatch(raw).replace(/-/g, "");
}

function tokenizeNormalizedWords(raw: string): string[] {
	return normalizeForQuoteMatch(raw)
		.replace(/-/g, " ")
		.split(/\s+/)
		.filter((w) => w.length > 0);
}

function buildQuoteExcerpt(pageText: string, quote?: string, maxLen = 240): string {
	const compact = pageText.replace(/\s+/g, " ").trim();
	if (!compact) return "";
	if (compact.length <= maxLen) return compact;
	if (quote) {
		const qTokens = tokenizeNormalizedWords(quote).filter((w) => w.length >= 3);
		const foldedCompact = compact
			.normalize("NFD")
			.replace(/[\u0300-\u036f]/g, "")
			.toLowerCase();
		for (const tok of qTokens) {
			const idx = foldedCompact.indexOf(tok);
			if (idx !== -1) {
				const start = Math.max(0, idx - 60);
				const slice = compact.slice(start, Math.min(compact.length, start + maxLen - 6)).trim();
				return `${start > 0 ? "…" : ""}${slice}${start + maxLen - 6 < compact.length ? "…" : ""}`;
			}
		}
	}
	return `${compact.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Verify quote against page text:
 * 1. Accent / whitespace / hyphen normalized substring match (hyphen-joined AND hyphen-spaced).
 * 2. Word n-gram coverage >= 0.80 (adjacent bigrams OR local sliding-window ordered match to resist OCR typos
 *    while defeating scattered unrelated words).
 */
export function matchQuoteAgainstPageText(
	quote: string,
	pageText: string,
): { matched: boolean; score: number; excerpt: string } {
	const qNorm = normalizeForQuoteMatch(quote);
	const pNorm = normalizeForQuoteMatch(pageText);
	if (!qNorm || !pNorm) {
		return { matched: false, score: 0, excerpt: "" };
	}

	// 1. Direct normalized substring match (with hyphens normalized, joined, or spaced)
	const qSpaced = qNorm.replace(/-/g, " ").replace(/\s+/g, " ").trim();
	const pSpaced = pNorm.replace(/-/g, " ").replace(/\s+/g, " ").trim();
	const qJoined = normalizeHyphenless(quote);
	const pJoined = normalizeHyphenless(pageText);

	if (
		pNorm.includes(qNorm) ||
		(qSpaced.length > 0 && pSpaced.includes(qSpaced)) ||
		(qJoined.length >= 4 && pJoined.includes(qJoined))
	) {
		return { matched: true, score: 1, excerpt: buildQuoteExcerpt(pageText, quote) };
	}

	// 2. Word n-gram coverage >= 0.80
	const qWords = tokenizeNormalizedWords(quote);
	const pWords = tokenizeNormalizedWords(pageText);
	if (qWords.length === 0 || pWords.length === 0) {
		return { matched: false, score: 0, excerpt: "" };
	}

	if (qWords.length === 1) {
		const hit = pWords.includes(qWords[0]!);
		return { matched: hit, score: hit ? 1 : 0, excerpt: hit ? buildQuoteExcerpt(pageText, quote) : "" };
	}

	// Bigram coverage (preserves local adjacency)
	const pBigrams = new Set<string>();
	for (let i = 0; i < pWords.length - 1; i += 1) {
		pBigrams.add(`${pWords[i]!}\u0000${pWords[i + 1]!}`);
	}
	let matchedBigrams = 0;
	const totalBigrams = qWords.length - 1;
	for (let i = 0; i < totalBigrams; i += 1) {
		if (pBigrams.has(`${qWords[i]!}\u0000${qWords[i + 1]!}`)) {
			matchedBigrams += 1;
		}
	}
	const bigramScore = totalBigrams > 0 ? matchedBigrams / totalBigrams : 0;
	if (bigramScore >= QUOTE_NGRAM_THRESHOLD) {
		return { matched: true, score: bigramScore, excerpt: buildQuoteExcerpt(pageText, quote) };
	}

	// Local sliding-window sequential coverage for OCR single-word glitches on >= 4-word quotes
	let bestWindowScore = 0;
	if (qWords.length >= 4) {
		const winLen = Math.min(pWords.length, qWords.length + Math.max(2, Math.ceil(qWords.length * 0.35)));
		const qSet = new Set(qWords);
		// Only evaluate windows anchored at a matching token for speed
		for (let start = 0; start < pWords.length; start += 1) {
			if (!qSet.has(pWords[start]!)) continue;
			const end = Math.min(pWords.length, start + winLen);
			let qi = 0;
			let orderedHits = 0;
			for (let pi = start; pi < end && qi < qWords.length; pi += 1) {
				if (pWords[pi] === qWords[qi]) {
					orderedHits += 1;
					qi += 1;
				} else {
					// Look ahead 1 word in quote in case 1 OCR word dropped/corrupted
					if (qi + 1 < qWords.length && pWords[pi] === qWords[qi + 1]) {
						orderedHits += 1;
						qi += 2;
					}
				}
			}
			const score = orderedHits / qWords.length;
			if (score > bestWindowScore) {
				bestWindowScore = score;
				if (bestWindowScore >= QUOTE_NGRAM_THRESHOLD) {
					return { matched: true, score: bestWindowScore, excerpt: buildQuoteExcerpt(pageText, quote) };
				}
			}
		}
	}

	return {
		matched: false,
		score: Math.max(bigramScore, bestWindowScore),
		excerpt: buildQuoteExcerpt(pageText, quote),
	};
}

function resolveCourseSourceForCitation(
	citation: CitationVerifyInputItem,
	sources: readonly VerifiableCourseSource[],
):
	| { kind: "resolved"; source: VerifiableCourseSource }
	| { kind: "not_found" }
	| { kind: "ambiguous"; candidates: VerifiableCourseSource[] } {
	if (citation.sourceIdHint) {
		const exactById = sources.find((s) => s.id === citation.sourceIdHint);
		return exactById ? { kind: "resolved", source: exactById } : { kind: "not_found" };
	}

	const targetFolded = foldCitationTitle(citation.title);
	if (!targetFolded) return { kind: "not_found" };

	const exactMatches = sources.filter((s) => foldCitationTitle(s.title) === targetFolded);
	if (exactMatches.length === 1) return { kind: "resolved", source: exactMatches[0]! };
	if (exactMatches.length > 1) return { kind: "ambiguous", candidates: exactMatches };

	if (targetFolded.length >= 3) {
		const partialMatches = sources.filter((s) => {
			const f = foldCitationTitle(s.title);
			return f.includes(targetFolded) || targetFolded.includes(f);
		});
		if (partialMatches.length === 1) return { kind: "resolved", source: partialMatches[0]! };
		if (partialMatches.length > 1) return { kind: "ambiguous", candidates: partialMatches };
	}

	return { kind: "not_found" };
}

/** Deterministic batch verifier against a single bound course's sources. */
export function verifyCitationsAgainstCourse(opts: {
	courseId: string;
	sources: readonly VerifiableCourseSource[];
	citations: readonly CitationVerifyInputItem[];
	loadSource: (source: VerifiableCourseSource) => LoadedSourceForVerification | null;
}): Record<string, CitationVerificationResult> {
	const results: Record<string, CitationVerificationResult> = {};
	const loadedCache = new Map<string, LoadedSourceForVerification | null>();

	const getLoaded = (source: VerifiableCourseSource): LoadedSourceForVerification | null => {
		if (!loadedCache.has(source.id)) {
			loadedCache.set(source.id, opts.loadSource(source));
		}
		return loadedCache.get(source.id) ?? null;
	};

	const bounded = opts.citations.slice(0, MAX_VERIFY_CITATIONS_BATCH);
	for (const cit of bounded) {
		const hash =
			typeof cit.hash === "string" && /^[0-9a-f]{16}$/.test(cit.hash)
				? cit.hash
				: computeCitationHash(cit);
		if (results[hash]) continue;

		const resolved = resolveCourseSourceForCitation(cit, opts.sources);
		if (resolved.kind === "not_found") {
			results[hash] = {
				hash,
				status: "source_not_found",
				courseId: opts.courseId,
				page: cit.page,
				message: "A hivatkozott forrás nem található az aktív tantárgyban.",
			};
			continue;
		}
		if (resolved.kind === "ambiguous") {
			results[hash] = {
				hash,
				status: "ambiguous_source",
				courseId: opts.courseId,
				page: cit.page,
				candidateSourceIds: resolved.candidates.map((c) => c.id),
				candidateTitles: resolved.candidates.map((c) => c.title),
				message: "Több azonos/hasonló című forrás található — használd a (#src_...) azonosítót.",
			};
			continue;
		}

		const source = resolved.source;
		const loaded = getLoaded(source);
		const totalPages = loaded?.totalPages ?? source.totalPages;
		if (!Number.isInteger(cit.page) || cit.page < 1 || totalPages === undefined || cit.page > totalPages) {
			results[hash] = {
				hash,
				status: "page_out_of_range",
				courseId: opts.courseId,
				sourceId: source.id,
				sourceKind: source.kind,
				sourceTitle: source.title,
				sourceSha256: source.sha256,
				page: cit.page,
				...(totalPages !== undefined ? { totalPages } : {}),
				message:
					totalPages !== undefined
						? `A(z) ${cit.page}. oldal tartományon kívül esik (1..${totalPages}).`
						: "A forrás oldalszámozása nem ismert vagy nincs indexelve.",
			};
			continue;
		}

		const visionText = loaded?.visionPages?.[cit.page]?.markdown;
		const pdfPageText = loaded?.rawText ? extractPageBodyFromMarkdown(loaded.rawText, cit.page) : null;
		const suspectIssue = loaded?.suspectPages?.find((s) => s.page === cit.page);
		const trimmedQuote = cit.quote?.trim();

		if (trimmedQuote) {
			// Check Vision cache FIRST, then .index.md page p
			if (visionText) {
				const vMatch = matchQuoteAgainstPageText(trimmedQuote, visionText);
				if (vMatch.matched) {
					results[hash] = {
						hash,
						status: "verified",
						courseId: opts.courseId,
						sourceId: source.id,
						sourceKind: source.kind,
						sourceTitle: source.title,
						sourceSha256: source.sha256,
						page: cit.page,
						totalPages,
						sourceLayer: "vision_cache",
						excerpt: vMatch.excerpt,
					};
					continue;
				}
			}
			if (pdfPageText) {
				const pMatch = matchQuoteAgainstPageText(trimmedQuote, pdfPageText);
				if (pMatch.matched) {
					results[hash] = {
						hash,
						status: "verified",
						courseId: opts.courseId,
						sourceId: source.id,
						sourceKind: source.kind,
						sourceTitle: source.title,
						sourceSha256: source.sha256,
						page: cit.page,
						totalPages,
						sourceLayer: "pdf_text",
						excerpt: pMatch.excerpt,
					};
					continue;
				}
			}
			results[hash] = {
				hash,
				status: "quote_mismatch",
				courseId: opts.courseId,
				sourceId: source.id,
				sourceKind: source.kind,
				sourceTitle: source.title,
				sourceSha256: source.sha256,
				page: cit.page,
				totalPages,
				sourceLayer: visionText ? "vision_cache" : "pdf_text",
				excerpt: buildQuoteExcerpt(visionText ?? pdfPageText ?? "", trimmedQuote),
				...(suspectIssue && !visionText ? { suspectReasons: [...suspectIssue.reasons] } : {}),
				message: "Az idézet nem egyezik a megadott oldal szövegével.",
			};
			continue;
		}

		// No quote: page_verified (or needs_vision_check if suspect & no Vision cache)
		if (visionText) {
			results[hash] = {
				hash,
				status: "page_verified",
				courseId: opts.courseId,
				sourceId: source.id,
				sourceKind: source.kind,
				sourceTitle: source.title,
				sourceSha256: source.sha256,
				page: cit.page,
				totalPages,
				sourceLayer: "vision_cache",
				excerpt: buildQuoteExcerpt(visionText),
			};
			continue;
		}
		if (suspectIssue) {
			results[hash] = {
				hash,
				status: "needs_vision_check",
				courseId: opts.courseId,
				sourceId: source.id,
				sourceKind: source.kind,
				sourceTitle: source.title,
				sourceSha256: source.sha256,
				page: cit.page,
				totalPages,
				sourceLayer: "pdf_text",
				suspectReasons: [...suspectIssue.reasons],
				excerpt: buildQuoteExcerpt(pdfPageText ?? ""),
				message: "A PDF szövegrétege hiányos vagy sérült ezen az oldalon — Vision-javítás ajánlott.",
			};
			continue;
		}

		results[hash] = {
			hash,
			status: "page_verified",
			courseId: opts.courseId,
			sourceId: source.id,
			sourceKind: source.kind,
			sourceTitle: source.title,
			sourceSha256: source.sha256,
			page: cit.page,
			totalPages,
			sourceLayer: "pdf_text",
			excerpt: buildQuoteExcerpt(pdfPageText ?? ""),
		};
	}

	return results;
}
