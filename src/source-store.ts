import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { truncateCleanAtBoundary } from "./planner.ts";
import { validateQuestionImageRef } from "./question-bank.ts";
import { buildMarkdownSourceIndex, type SourceIndex } from "./source-index.ts";
import {
	assertNoForbiddenKeys,
	assertNotSymlinkDirectory,
	isPlainObject,
	renameWithRetrySync,
	validateSafePathSegment,
	validateSourceRelPath,
} from "./store.ts";
import {
	MAX_ASSET_BATCH_BYTES,
	MAX_ASSET_BATCH_ITEMS,
	MAX_SOURCE_PDF_PAGES,
	MAX_SOURCE_RAW_BYTES,
	MAX_SOURCE_REL_PATH_LEN,
	MAX_SOURCE_TITLE_LEN,
	MAX_SOURCE_UPLOAD_CHUNK_BYTES,
	type AssetRecognitionField,
	type CourseAssetBatchItem,
	type CourseAssetMime,
	type CourseSourceRef,
	type ExamQuestionItem,
	type ReadCourseAssetsBatchResult,
	type ReadCourseSourceChunkResult,
	type SourceUploadBeginResult,
	type SourceUploadChunkResult,
} from "./types.ts";

const PDF_MAGIC = Buffer.from("%PDF-", "ascii");
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
export const SOURCE_UPLOAD_TTL_MS = 10 * 60 * 1000;
export const MAX_CONCURRENT_SOURCE_UPLOADS = 2;
export const PLUGIN_PDF_SOURCE_URI_PREFIX = "plugin-asset://exam-planner/sources/";
const PDF_SOURCE_REL_CHAR_RE = /^[A-Za-z0-9._/-]+$/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/;

/**
 * Pure validator/builder for exam-planner PDF source URIs.
 * Accepts strictly POSIX-normalized `sources/<courseId>/<sourceId>.pdf` (2 segments under `sources/`),
 * returning `plugin-asset://exam-planner/sources/<courseId>/<fileName>` or `undefined` on any invalid path.
 */
export function buildPluginPdfSourceUri(relPath: string | undefined): string | undefined {
	if (typeof relPath !== "string") return undefined;
	if (CONTROL_CHAR_RE.test(relPath)) return undefined;
	const trimmed = relPath.trim();
	if (!trimmed || trimmed.length > MAX_SOURCE_REL_PATH_LEN) return undefined;
	if (
		trimmed.includes("\\") ||
		trimmed.includes(":") ||
		trimmed.includes("..") ||
		trimmed.startsWith("/") ||
		trimmed.endsWith("/") ||
		trimmed.includes("//") ||
		!PDF_SOURCE_REL_CHAR_RE.test(trimmed)
	) {
		return undefined;
	}
	if (path.posix.normalize(trimmed) !== trimmed) return undefined;
	const segments = trimmed.split("/");
	if (segments.length !== 3 || segments[0] !== "sources") return undefined;
	let courseId: string;
	let fileName: string;
	try {
		courseId = validateSafePathSegment(segments[1], "courseId");
		fileName = validateSafePathSegment(segments[2], "sourceId");
	} catch {
		return undefined;
	}
	const dotIdx = fileName.lastIndexOf(".");
	if (dotIdx <= 0 || !fileName.toLowerCase().endsWith(".pdf")) return undefined;
	return `${PLUGIN_PDF_SOURCE_URI_PREFIX}${courseId}/${fileName}`;
}

function sha256Hex(data: Buffer | string): string {
	return createHash("sha256").update(data).digest("hex");
}

function isWithinResolved(parent: string, child: string): boolean {
	const rel = path.relative(parent, child);
	return rel.length > 0 && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function isWithinOrEqualResolved(parent: string, child: string): boolean {
	const rel = path.relative(parent, child);
	return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

function assertRealpathWithin(rootDir: string, targetPath: string): void {
	let realRoot: string;
	try {
		realRoot = fs.realpathSync.native(rootDir);
	} catch {
		return;
	}
	let checkPath = targetPath;
	while (true) {
		try {
			const realTarget = fs.realpathSync.native(checkPath);
			if (!isWithinOrEqualResolved(realRoot, realTarget)) {
				throw new Error(`Valódi fájlrendszeri útvonal kiszökött a tárolóból: ${targetPath}`);
			}
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | undefined)?.code;
			if (code !== "ENOENT") throw error;
			const parent = path.dirname(checkPath);
			if (parent === checkPath) return;
			checkPath = parent;
		}
	}
}

export function detectImageMimeFromBuffer(buf: Buffer): CourseAssetMime | null {
	if (
		buf.length >= 8 &&
		buf[0] === 0x89 &&
		buf[1] === 0x50 &&
		buf[2] === 0x4e &&
		buf[3] === 0x47 &&
		buf[4] === 0x0d &&
		buf[5] === 0x0a &&
		buf[6] === 0x1a &&
		buf[7] === 0x0a
	) {
		return "image/png";
	}
	if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
		return "image/jpeg";
	}
	if (
		buf.length >= 12 &&
		buf[0] === 0x52 &&
		buf[1] === 0x49 &&
		buf[2] === 0x46 &&
		buf[3] === 0x46 &&
		buf[8] === 0x57 &&
		buf[9] === 0x45 &&
		buf[10] === 0x42 &&
		buf[11] === 0x50
	) {
		return "image/webp";
	}
	if (
		buf.length >= 6 &&
		buf[0] === 0x47 &&
		buf[1] === 0x49 &&
		buf[2] === 0x46 &&
		buf[3] === 0x38 &&
		(buf[4] === 0x37 || buf[4] === 0x39) &&
		buf[5] === 0x61
	) {
		return "image/gif";
	}
	return null;
}

export function decodeBase64Strict(raw: unknown, maxRawBytes: number, label: string): Buffer {
	if (typeof raw !== "string") {
		throw new Error(`A(z) ${label} base64 tartalom szöveg kell legyen.`);
	}
	const clean = raw.replace(/\s+/g, "");
	if (clean.length === 0) {
		throw new Error(`A(z) ${label} tartalom nem lehet üres.`);
	}
	const maxEncodedLen = Math.ceil(maxRawBytes / 3) * 4;
	if (clean.length > maxEncodedLen) {
		throw new Error(`A(z) ${label} mérete meghaladja a megengedett korlátot (${maxRawBytes} bájt).`);
	}
	if (clean.length % 4 !== 0 || !BASE64_RE.test(clean)) {
		throw new Error(`Érvénytelen base64 kódolás (${label}).`);
	}
	const buf = Buffer.from(clean, "base64");
	if (buf.length === 0 || buf.length > maxRawBytes) {
		throw new Error(`A(z) ${label} dekódolt mérete érvénytelen (1..${maxRawBytes} bájt).`);
	}
	return buf;
}

export function isPdfBuffer(buf: Buffer): boolean {
	return buf.length >= PDF_MAGIC.length && buf.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);
}

const MAX_CARD_TITLE_LEN = 100;
const MAX_CARD_RECOGNITION_FIELDS = 8;
const MAX_CARD_FIELD_LABEL_LEN = 80;
const MAX_CARD_FIELD_VALUE_LEN = 600;
const MAX_CARD_ATLAS_NOTE_LEN = 1500;
const MAX_CARD_NOTE_LEN = 2000;

const SPOILER_TAG_HEAD_RE = /^\[\s*(?:kulcs|key|válasz|valasz|answer)\s*:/i;
const MD_KV_LINE_RE = /^(?:(?:[-*+]|\d+\.)[ \t]*)?\*\*([^*:\n]{1,80}?)(?::\*\*|\*\*:)[ \t]*(.+)$/;
const GENERIC_STEM_RE =
	/^(?:img|image|pic|picture|photo|scan|screenshot|screen|asset|file|fig|figure|slide|page|p|f|untitled)\s*\d*$/i;
const PURE_DIGITS_RE = /^\d[\d\s]*$/;
const HEX_HASH_RE = /^[0-9a-f]{12,}$/i;
const UUID_SPACED_RE = /^[0-9a-f]{8}\s+[0-9a-f]{4}\s+[0-9a-f]{4}\s+[0-9a-f]{4}\s+[0-9a-f]{12}$/i;
const PREFIX_CODE_RE = /^([A-Z]{1,6})(\d{1,4})([A-Z])?$/i;
const GENERIC_FILENAME_TOKENS = new Set([
	"img",
	"image",
	"pic",
	"picture",
	"photo",
	"scan",
	"screenshot",
	"screen",
	"asset",
	"file",
	"png",
	"jpg",
	"jpeg",
	"webp",
	"gif",
	"slide",
	"page",
]);

export interface IndexedSourceContent {
	index: SourceIndex;
	rawText: string;
	title?: string;
}

export interface AssetCardMetadata {
	title: string;
	note?: string;
	recognitionFields?: AssetRecognitionField[];
}

function foldForMatch(input: string): string {
	return input
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase();
}

function sanitizeInlineCardText(raw: string): string {
	return raw
		.replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function sanitizeMultilineCardText(raw: string): string {
	return raw
		.replace(/\r\n/g, "\n")
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, " ")
		.split("\n")
		.map((l) => l.trimEnd())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function isMeaningfulFileStem(humanStem: string): boolean {
	if (humanStem.length < 3) return false;
	if (PURE_DIGITS_RE.test(humanStem)) return false;
	if (GENERIC_STEM_RE.test(humanStem)) return false;
	if (HEX_HASH_RE.test(humanStem)) return false;
	if (UUID_SPACED_RE.test(humanStem)) return false;
	return true;
}

function extractAndStripSpoilers(raw: string): { stripped: string; spoilers: string[] } {
	const spoilers: string[] = [];
	const outParts: string[] = [];
	let i = 0;
	let plainStart = 0;
	const len = raw.length;

	while (i < len) {
		if (raw.charCodeAt(i) === 91 /* '[' */) {
			const headSlice = raw.slice(i, Math.min(len, i + 24));
			const headMatch = SPOILER_TAG_HEAD_RE.exec(headSlice);
			if (headMatch) {
				if (i > plainStart) {
					outParts.push(raw.slice(plainStart, i));
				}
				const contentStart = i + headMatch[0].length;
				let j = contentStart;
				let depth = 1;
				while (j < len && depth > 0) {
					const code = raw.charCodeAt(j);
					if (code === 91 /* '[' */) {
						depth += 1;
					} else if (code === 93 /* ']' */) {
						depth -= 1;
						if (depth === 0) break;
					}
					j += 1;
				}
				const extracted = sanitizeInlineCardText(raw.slice(contentStart, j));
				if (extracted) {
					spoilers.push(extracted);
				}
				outParts.push(" ");
				i = depth === 0 ? j + 1 : len;
				plainStart = i;
				continue;
			}
		}
		i += 1;
	}

	if (plainStart < len) {
		outParts.push(raw.slice(plainStart));
	}

	return {
		stripped: sanitizeInlineCardText(outParts.join("")),
		spoilers,
	};
}

function isWordBoundaryChar(ch: string | undefined): boolean {
	if (!ch) return true;
	return !/[\p{L}\p{N}]/u.test(ch);
}

function isBasenameBoundaryBefore(ch: string | undefined): boolean {
	if (!ch) return true;
	return !/[\p{L}\p{N}_-]/u.test(ch);
}

function isBasenameBoundaryAfter(ch: string | undefined): boolean {
	if (!ch) return true;
	return !/[\p{L}\p{N}._-]/u.test(ch);
}

function hasBasenameWithBoundary(haystack: string, basenameFolded: string): boolean {
	if (basenameFolded.length < 5) return false;
	let pos = 0;
	while (pos <= haystack.length - basenameFolded.length) {
		const idx = haystack.indexOf(basenameFolded, pos);
		if (idx === -1) return false;
		const before = idx > 0 ? haystack[idx - 1] : undefined;
		const after =
			idx + basenameFolded.length < haystack.length
				? haystack[idx + basenameFolded.length]
				: undefined;
		if (isBasenameBoundaryBefore(before) && isBasenameBoundaryAfter(after)) {
			return true;
		}
		pos = idx + 1;
	}
	return false;
}

function hasWholeWordFolded(haystack: string, needle: string): boolean {
	if (!needle) return false;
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

interface ParsedAssetTokens {
	basenameFolded: string;
	prefixExact: string | null;
	prefixFlexibleRe: RegExp | null;
	significantTokens: string[];
}

function parseAssetFilenameTokens(assetRef: string): ParsedAssetTokens {
	const base = path.posix.basename(assetRef);
	const dot = base.lastIndexOf(".");
	const rawStem = dot > 0 ? base.slice(0, dot) : base;
	const rawParts = rawStem.split(/[^A-Za-z0-9\p{L}\p{N}]+/u).filter((t) => t.length > 0);

	let prefixExact: string | null = null;
	let prefixFlexibleRe: RegExp | null = null;
	const firstPart = rawParts[0] ?? "";
	const directPrefix = PREFIX_CODE_RE.exec(firstPart);
	const splitPrefix =
		!directPrefix &&
		rawParts.length >= 2 &&
		/^[A-Z]{1,6}$/i.test(firstPart) &&
		/^\d{1,4}$/.test(rawParts[1]!)
			? [firstPart + rawParts[1]!, firstPart, rawParts[1]!, undefined]
			: null;
	const prefixMatch = directPrefix ?? splitPrefix;
	if (prefixMatch) {
		const letters = prefixMatch[1]!.toLowerCase();
		const digits = prefixMatch[2]!;
		const suffix = (prefixMatch[3] ?? "").toLowerCase();
		const num = Number.parseInt(digits, 10);
		if (Number.isSafeInteger(num)) {
			prefixExact = `${letters}${digits}${suffix}`;
			prefixFlexibleRe = new RegExp(
				`(?:^|[^\\p{L}\\p{N}])${letters}[-_\\s]?0*${num}${suffix}(?=$|[^\\p{L}\\p{N}])`,
				"u",
			);
		}
	}

	const seen = new Set<string>();
	const significantTokens: string[] = [];
	for (const part of rawParts) {
		const folded = foldForMatch(part);
		if (folded.length < 3) continue;
		if (/^\d+$/.test(folded)) continue;
		if (GENERIC_FILENAME_TOKENS.has(folded)) continue;
		if (!seen.has(folded)) {
			seen.add(folded);
			significantTokens.push(folded);
		}
	}

	return {
		basenameFolded: foldForMatch(base),
		prefixExact,
		prefixFlexibleRe,
		significantTokens,
	};
}

function findMatchingAtlasSection(
	assetRef: string,
	sources: readonly IndexedSourceContent[],
): { content: string } | null {
	if (sources.length === 0) return null;
	const parsed = parseAssetFilenameTokens(assetRef);
	if (!parsed.prefixExact && parsed.significantTokens.length < 2 && !parsed.basenameFolded) {
		return null;
	}

	let best: {
		source: IndexedSourceContent;
		secIdx: number;
		score: number;
		level: number;
		startOffset: number;
	} | null = null;

	for (const source of sources) {
		if (!source || typeof source.rawText !== "string" || !Array.isArray(source.index?.sections)) {
			continue;
		}
		const sections = source.index.sections;
		for (let i = 0; i < sections.length; i += 1) {
			const sec = sections[i];
			if (
				!sec ||
				typeof sec.heading !== "string" ||
				typeof sec.startOffset !== "number" ||
				typeof sec.endOffset !== "number" ||
				!Number.isFinite(sec.startOffset) ||
				!Number.isFinite(sec.endOffset) ||
				sec.startOffset < 0 ||
				sec.endOffset <= sec.startOffset
			) {
				continue;
			}
			const secLevel = typeof sec.level === "number" && Number.isFinite(sec.level) ? sec.level : 1;
			const ownText = source.rawText.slice(sec.startOffset, sec.endOffset);
			const foldedHeading = foldForMatch(sec.heading);
			const foldedOwn = foldForMatch(ownText);

			let score = 0;
			let matchedCriterion = false;

			if (parsed.prefixExact && parsed.prefixFlexibleRe) {
				if (hasWholeWordFolded(foldedHeading, parsed.prefixExact)) {
					score += 120;
					matchedCriterion = true;
				} else if (parsed.prefixFlexibleRe.test(foldedHeading)) {
					score += 100;
					matchedCriterion = true;
				} else if (
					hasWholeWordFolded(foldedOwn, parsed.prefixExact) ||
					parsed.prefixFlexibleRe.test(foldedOwn)
				) {
					score += 40;
					matchedCriterion = true;
				}
			}

			if (hasBasenameWithBoundary(foldedOwn, parsed.basenameFolded)) {
				score += 90;
				matchedCriterion = true;
			}

			if (parsed.significantTokens.length > 0) {
				let headingHits = 0;
				let ownHits = 0;
				for (const tok of parsed.significantTokens) {
					if (hasWholeWordFolded(foldedHeading, tok)) {
						headingHits += 1;
						ownHits += 1;
					} else if (hasWholeWordFolded(foldedOwn, tok)) {
						ownHits += 1;
					}
				}
				if (headingHits >= 2) {
					score += headingHits * 20;
					if (headingHits === parsed.significantTokens.length) score += 10;
					matchedCriterion = true;
				} else if (headingHits >= 1 && ownHits >= 2) {
					score += headingHits * 15 + ownHits * 5;
					matchedCriterion = true;
				}
			}

			if (!matchedCriterion || score < 30) continue;

			if (
				!best ||
				score > best.score ||
				(score === best.score && secLevel > best.level) ||
				(score === best.score && secLevel === best.level && sec.startOffset < best.startOffset)
			) {
				best = {
					source,
					secIdx: i,
					score,
					level: secLevel,
					startOffset: sec.startOffset,
				};
			}
		}
	}

	if (!best) return null;

	const { source, secIdx } = best;
	const rootSec = source.index.sections[secIdx]!;
	const rootLevel = typeof rootSec.level === "number" && Number.isFinite(rootSec.level) ? rootSec.level : 1;
	let endOffset = rootSec.endOffset;
	for (let i = secIdx + 1; i < source.index.sections.length; i += 1) {
		const next = source.index.sections[i];
		if (
			!next ||
			typeof next.level !== "number" ||
			typeof next.endOffset !== "number" ||
			!Number.isFinite(next.endOffset)
		) {
			break;
		}
		if (next.level <= rootLevel) break;
		endOffset = Math.max(endOffset, next.endOffset);
	}

	return {
		content: source.rawText.slice(rootSec.startOffset, endOffset),
	};
}

function parseAtlasSectionContent(sectionContent: string): {
	fields: AssetRecognitionField[];
	note: string;
} {
	const rawLines = sectionContent.replace(/\r\n/g, "\n").split("\n");
	const fields: AssetRecognitionField[] = [];
	const remainderLines: string[] = [];

	let skippedFirstHeading = false;
	for (const line of rawLines) {
		const trimmed = line.trim();
		if (!skippedFirstHeading && /^#{1,6}[ \t]+/.test(trimmed)) {
			skippedFirstHeading = true;
			continue;
		}
		if (
			(trimmed.length <= 64 &&
				(/^<!--\s*page(?:[ \t]*:[ \t]*|[ \t]+)\d+\s*-->$/i.test(trimmed) ||
					/^---[ \t]*page(?:[ \t]*:[ \t]*|[ \t]+)\d+[ \t]*---$/i.test(trimmed) ||
					/^\[page(?:[ \t]*:[ \t]*|[ \t]+)\d+\]$/i.test(trimmed))) ||
			/^[-*_]{3,}$/.test(trimmed)
		) {
			continue;
		}

		const kvMatch = MD_KV_LINE_RE.exec(trimmed);
		if (kvMatch?.[1] && kvMatch[2]) {
			const label = sanitizeInlineCardText(kvMatch[1]).replace(/:+$/, "").trim();
			const value = sanitizeInlineCardText(kvMatch[2]);
			if (label && value) {
				fields.push({ label, value });
				continue;
			}
		}

		if (/^#{1,6}[ \t]+/.test(trimmed)) {
			remainderLines.push(trimmed.replace(/^#{1,6}[ \t]+/, "").trim());
		} else {
			remainderLines.push(line.trimEnd());
		}
	}

	const note = truncateCleanAtBoundary(
		sanitizeMultilineCardText(remainderLines.join("\n")),
		MAX_CARD_ATLAS_NOTE_LEN,
	);
	return { fields, note };
}

function deriveSpoilerFreeTitle(
	assetRef: string,
	matchingQuestions: readonly Pick<ExamQuestionItem, "text">[],
): string {
	const base = path.posix.basename(assetRef);
	const dot = base.lastIndexOf(".");
	const rawStem = dot > 0 ? base.slice(0, dot) : base;
	const humanStem = sanitizeInlineCardText(rawStem.replace(/[_-]+/g, " "));

	if (isMeaningfulFileStem(humanStem)) {
		return truncateCleanAtBoundary(humanStem, MAX_CARD_TITLE_LEN);
	}

	const firstQuestion = matchingQuestions[0]?.text;
	if (firstQuestion) {
		const { stripped } = extractAndStripSpoilers(firstQuestion);
		if (stripped) {
			const colonIdx = stripped.indexOf(":");
			if (colonIdx > 0) {
				const head = stripped.slice(0, colonIdx).trim();
				if (head.length >= 2) {
					return truncateCleanAtBoundary(head, MAX_CARD_TITLE_LEN);
				}
			}
			return truncateCleanAtBoundary(stripped, MAX_CARD_TITLE_LEN);
		}
	}

	if (humanStem) {
		return truncateCleanAtBoundary(humanStem, MAX_CARD_TITLE_LEN);
	}
	return "Vizsgaábra";
}

/**
 * Általános, tantárgyfüggetlen és spoiler-mentes kártya-metaadat építő ábrakártyákhoz.
 * Ötvözi a fájlnév-alapú címet, a kurzus indexelt Markdown forrásaiból párosított
 * kulcs-érték szempontokat és az adott ábrához tartozó összes csonkolatlan vizsgakérdést.
 */
export function buildAssetCardMetadata(
	assetRef: string,
	matchingQuestions: readonly Pick<ExamQuestionItem, "text">[],
	courseIndexedSources: readonly IndexedSourceContent[],
): AssetCardMetadata {
	const title = deriveSpoilerFreeTitle(assetRef, matchingQuestions);

	const atlasMatch = findMatchingAtlasSection(assetRef, courseIndexedSources);
	const atlasParsed = atlasMatch ? parseAtlasSectionContent(atlasMatch.content) : { fields: [], note: "" };

	const extractedKeys: string[] = [];
	const seenKeysFolded = new Set<string>();
	const cleanQuestions: string[] = [];
	const seenQuestionsFolded = new Set<string>();

	for (const q of matchingQuestions) {
		if (!q || typeof q.text !== "string") continue;
		const parsedQ = extractAndStripSpoilers(q.text);
		for (const keyPart of parsedQ.spoilers) {
			const folded = foldForMatch(keyPart);
			if (folded && !seenKeysFolded.has(folded)) {
				seenKeysFolded.add(folded);
				extractedKeys.push(keyPart);
			}
		}
		const cleanQ = parsedQ.stripped;
		const foldedQ = foldForMatch(cleanQ);
		if (cleanQ && foldedQ && !seenQuestionsFolded.has(foldedQ)) {
			seenQuestionsFolded.add(foldedQ);
			cleanQuestions.push(cleanQ);
		}
	}

	const keyCombined = extractedKeys.join("; ");
	const keyCombinedFolded = foldForMatch(keyCombined);
	const keyAlreadyInAtlas =
		keyCombinedFolded.length > 0 &&
		atlasParsed.fields.some(
			(f) =>
				foldForMatch(f.value) === keyCombinedFolded ||
				(foldForMatch(f.label) === "kulcspontok" && foldForMatch(f.value).includes(keyCombinedFolded)),
		);

	const keyField: AssetRecognitionField | null =
		keyCombined && !keyAlreadyInAtlas ? { label: "Kulcspontok", value: keyCombined } : null;

	const questionFields: AssetRecognitionField[] =
		cleanQuestions.length === 1
			? [{ label: "Vizsgakérdés", value: cleanQuestions[0]! }]
			: cleanQuestions.map((text, idx) => ({ label: `Vizsgakérdés ${idx + 1}`, value: text }));

	const rawFields: AssetRecognitionField[] = [];
	const overflowNotes: string[] = [];

	const totalRawCount = atlasParsed.fields.length + (keyField ? 1 : 0) + questionFields.length;
	if (totalRawCount <= MAX_CARD_RECOGNITION_FIELDS) {
		rawFields.push(...atlasParsed.fields);
		if (keyField) rawFields.push(keyField);
		rawFields.push(...questionFields);
	} else {
		const reservedForKey = keyField ? 1 : 0;
		const reservedForQuestions = questionFields.length > 0 ? 1 : 0;
		const atlasLimit = Math.max(0, MAX_CARD_RECOGNITION_FIELDS - reservedForKey - reservedForQuestions);
		const keptAtlas = atlasParsed.fields.slice(0, atlasLimit);
		const droppedAtlas = atlasParsed.fields.slice(atlasLimit);
		rawFields.push(...keptAtlas);
		if (keyField) rawFields.push(keyField);
		const remainingSlots = MAX_CARD_RECOGNITION_FIELDS - rawFields.length;
		const keptQuestions = questionFields.slice(0, remainingSlots);
		const droppedQuestions = questionFields.slice(remainingSlots);
		rawFields.push(...keptQuestions);

		for (const f of [...droppedAtlas, ...droppedQuestions]) {
			overflowNotes.push(`${f.label}: ${f.value}`);
		}
	}

	const recognitionFields: AssetRecognitionField[] = [];
	for (const field of rawFields) {
		const label = truncateCleanAtBoundary(sanitizeInlineCardText(field.label), MAX_CARD_FIELD_LABEL_LEN);
		const fullValue = sanitizeInlineCardText(field.value);
		if (!label || !fullValue) continue;
		const value = truncateCleanAtBoundary(fullValue, MAX_CARD_FIELD_VALUE_LEN);
		recognitionFields.push({ label, value });
		if (fullValue.length > MAX_CARD_FIELD_VALUE_LEN) {
			overflowNotes.push(`${label}: ${fullValue}`);
		}
	}

	const noteParts: string[] = [];
	if (atlasParsed.note) noteParts.push(atlasParsed.note);
	if (overflowNotes.length > 0) noteParts.push(overflowNotes.join("\n"));
	const combinedNote =
		noteParts.length > 0
			? truncateCleanAtBoundary(sanitizeMultilineCardText(noteParts.join("\n\n")), MAX_CARD_NOTE_LEN)
			: "";

	const result: AssetCardMetadata = { title };
	if (combinedNote) {
		result.note = combinedNote;
	}
	if (recognitionFields.length > 0) {
		result.recognitionFields = recognitionFields;
	}
	return result;
}

function deriveAssetTitle(ref: string, lookupTitle?: string): string {
	if (lookupTitle && lookupTitle.trim()) {
		return truncateCleanAtBoundary(sanitizeInlineCardText(lookupTitle), MAX_CARD_TITLE_LEN);
	}
	const base = path.posix.basename(ref);
	const dot = base.lastIndexOf(".");
	const stem = (dot > 0 ? base.slice(0, dot) : base).replace(/[_-]+/g, " ").trim();
	return truncateCleanAtBoundary(stem || "Vizsgaábra", MAX_CARD_TITLE_LEN);
}

export interface SaveMarkdownSourceInput {
	sourceId?: string;
	title: string;
	text: string;
	addedAt?: string;
}

export interface SavePdfSourceInput {
	sourceId?: string;
	title: string;
	pdfBuffer?: Buffer;
	markdown?: string;
	totalPages?: number;
	addedAt?: string;
}

export interface SaveSourceIndexOptions {
	totalPages?: number;
}

interface StagedWriteEntry {
	baseRoot: string;
	targetDir: string;
	targetPath: string;
	stagePath: string;
}

/**
 * Tranzakcionális fájl-staging batch `sources/` és `assets/` írásokhoz.
 * Az összes bájtot előbb egyedi `.ep-stage-*.tmp` fájlba írja a célkönyvtárba (az élő fájlok érintése nélkül),
 * és csak `commit()` híváskor cseréli át atomi `rename`-mel; hiba esetén `rollback()` mindent tisztán visszaállít.
 */
export class SourceWriteBatch {
	private readonly store: SourceStore;
	private readonly staged = new Map<string, StagedWriteEntry>();
	private readonly createdDirs: string[] = [];
	private settled = false;

	constructor(store: SourceStore) {
		this.store = store;
	}

	private assertOpen(): void {
		if (this.settled) {
			throw new Error("A SourceWriteBatch már lezárult (commit vagy rollback után nem módosítható).");
		}
	}

	private stageFile(baseRoot: string, dirSegments: readonly string[], fileName: string, data: Buffer): string {
		this.assertOpen();
		const safeLeaf = validateSafePathSegment(fileName, "fájlnév");
		const targetDir = this.store.ensureSafeDirChainWithTracking(baseRoot, dirSegments, this.createdDirs);
		const targetPath = path.join(targetDir, safeLeaf);
		if (!isWithinResolved(baseRoot, targetPath)) {
			throw new Error(`Könyvtáron kívüli írás elutasítva: ${targetPath}`);
		}
		const existingStat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
		if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isFile())) {
			throw new Error(`Symlink vagy nem-fájl cél elutasítva: ${targetPath}`);
		}
		assertRealpathWithin(baseRoot, targetPath);

		const stagePath = path.join(targetDir, `.ep-stage-${randomUUID()}.tmp`);
		let fd: number | null = null;
		let written = false;
		try {
			fd = fs.openSync(stagePath, "wx", 0o600);
			fs.writeFileSync(fd, data);
			fs.fsyncSync(fd);
			fs.closeSync(fd);
			fd = null;
			written = true;
		} finally {
			if (fd !== null) {
				try {
					fs.closeSync(fd);
				} catch {
					// best-effort close
				}
			}
			if (!written) {
				try {
					fs.unlinkSync(stagePath);
				} catch {
					// best-effort cleanup
				}
			}
		}

		const prev = this.staged.get(targetPath);
		if (prev) {
			try {
				fs.unlinkSync(prev.stagePath);
			} catch {
				// best-effort cleanup of superseded stage file
			}
		}
		this.staged.set(targetPath, { baseRoot, targetDir, targetPath, stagePath });
		return targetPath;
	}

	stageMarkdownSource(courseId: string, opts: SaveMarkdownSourceInput): CourseSourceRef {
		this.assertOpen();
		const prepared = this.store.prepareMarkdownSource(courseId, opts);
		this.stageFile(this.store.sourcesRoot, [prepared.safeCourseId], `${prepared.sourceId}.md`, prepared.rawBuf);
		this.stageFile(this.store.sourcesRoot, [prepared.safeCourseId], `${prepared.sourceId}.index.json`, prepared.indexBuf);
		return prepared.ref;
	}

	stagePdfSource(courseId: string, opts: SavePdfSourceInput): CourseSourceRef {
		this.assertOpen();
		const prepared = this.store.preparePdfSource(courseId, opts);
		if (prepared.pdfBuf) {
			this.stageFile(this.store.sourcesRoot, [prepared.safeCourseId], `${prepared.sourceId}.pdf`, prepared.pdfBuf);
		}
		if (prepared.mdBuf && prepared.indexBuf) {
			this.stageFile(this.store.sourcesRoot, [prepared.safeCourseId], `${prepared.sourceId}.index.md`, prepared.mdBuf);
			this.stageFile(this.store.sourcesRoot, [prepared.safeCourseId], `${prepared.sourceId}.index.json`, prepared.indexBuf);
		}
		return prepared.ref;
	}

	stageSourceIndex(
		courseId: string,
		sourceRef: CourseSourceRef,
		markdown: string,
		opts?: SaveSourceIndexOptions,
	): CourseSourceRef {
		this.assertOpen();
		const prepared = this.store.prepareSourceIndex(courseId, sourceRef, markdown, opts);
		const textFileName = sourceRef.kind === "pdf" ? `${prepared.safeSourceId}.index.md` : `${prepared.safeSourceId}.md`;
		this.stageFile(this.store.sourcesRoot, [prepared.safeCourseId], textFileName, prepared.mdBuf);
		this.stageFile(this.store.sourcesRoot, [prepared.safeCourseId], `${prepared.safeSourceId}.index.json`, prepared.indexBuf);
		return prepared.updated;
	}

	stageCourseAsset(courseId: string, subRelPath: string, data: Buffer): string {
		this.assertOpen();
		const prepared = this.store.prepareCourseAsset(courseId, subRelPath, data);
		this.stageFile(this.store.assetsRoot, prepared.dirSegments, prepared.fileName, data);
		return prepared.canonicalRef;
	}

	private cleanupEmptyCreatedDirs(): void {
		for (let i = this.createdDirs.length - 1; i >= 0; i -= 1) {
			try {
				fs.rmdirSync(this.createdDirs[i]!);
			} catch {
				// Non-empty or already removed
			}
		}
		this.createdDirs.length = 0;
	}

	commit(): void {
		if (this.settled) return;
		this.settled = true;

		const entries = Array.from(this.staged.values());
		const applied: Array<{ targetPath: string; backupPath: string | null }> = [];
		const backupsToClean: string[] = [];

		try {
			for (const entry of entries) {
				if (!isWithinResolved(entry.baseRoot, entry.targetPath)) {
					throw new Error(`Könyvtáron kívüli írás elutasítva: ${entry.targetPath}`);
				}
				const existingStat = fs.lstatSync(entry.targetPath, { throwIfNoEntry: false });
				if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isFile())) {
					throw new Error(`Symlink vagy nem-fájl cél elutasítva: ${entry.targetPath}`);
				}
				assertRealpathWithin(entry.baseRoot, entry.targetPath);

				let backupPath: string | null = null;
				if (existingStat) {
					backupPath = path.join(entry.targetDir, `.ep-bak-${randomUUID()}.tmp`);
					fs.copyFileSync(entry.targetPath, backupPath, fs.constants.COPYFILE_EXCL);
					backupsToClean.push(backupPath);
				}

				renameWithRetrySync(entry.stagePath, entry.targetPath);
				applied.push({ targetPath: entry.targetPath, backupPath });
			}
		} catch (err) {
			for (let i = applied.length - 1; i >= 0; i -= 1) {
				const item = applied[i]!;
				try {
					if (item.backupPath !== null) {
						renameWithRetrySync(item.backupPath, item.targetPath);
					} else {
						fs.unlinkSync(item.targetPath);
					}
				} catch {
					// best-effort rollback of already swapped target
				}
			}
			for (const bak of backupsToClean) {
				try {
					fs.unlinkSync(bak);
				} catch {
					// best-effort cleanup
				}
			}
			for (const entry of entries) {
				try {
					fs.unlinkSync(entry.stagePath);
				} catch {
					// best-effort cleanup of remaining staged files
				}
			}
			this.staged.clear();
			this.cleanupEmptyCreatedDirs();
			throw err;
		}

		for (const bak of backupsToClean) {
			try {
				fs.unlinkSync(bak);
			} catch {
				// best-effort cleanup of backups after successful swap
			}
		}
		this.staged.clear();
		this.createdDirs.length = 0;
	}

	rollback(): void {
		if (this.settled) return;
		this.settled = true;
		for (const entry of this.staged.values()) {
			try {
				fs.unlinkSync(entry.stagePath);
			} catch {
				// best-effort cleanup
			}
		}
		this.staged.clear();
		this.cleanupEmptyCreatedDirs();
	}
}

/**
 * Kanonikus forrás- és ábra-tároló szigorúan `<dataDirectory>/sources/<courseId>/`
 * és `<dataDirectory>/assets/<courseId>/` alatt, szegmensenkénti symlink- és
 * containment-védelemmel valamint atomi fájlírással.
 */
export class SourceStore {
	readonly dataDirectory: string;
	readonly sourcesRoot: string;
	readonly assetsRoot: string;

	constructor(dataDirectory: string) {
		this.dataDirectory = path.resolve(dataDirectory);
		this.sourcesRoot = path.join(this.dataDirectory, "sources");
		this.assetsRoot = path.join(this.dataDirectory, "assets");
	}

	beginWriteBatch(): SourceWriteBatch {
		return new SourceWriteBatch(this);
	}

	/** @internal */
	ensureSafeDirChainWithTracking(
		baseRoot: string,
		segments: readonly string[],
		createdDirs?: string[],
	): string {
		assertNotSymlinkDirectory(this.dataDirectory);
		fs.mkdirSync(this.dataDirectory, { recursive: true });
		assertNotSymlinkDirectory(this.dataDirectory);

		assertNotSymlinkDirectory(baseRoot);
		const rootExisted = fs.lstatSync(baseRoot, { throwIfNoEntry: false }) !== undefined;
		fs.mkdirSync(baseRoot, { recursive: true });
		if (!rootExisted && createdDirs) createdDirs.push(baseRoot);
		assertNotSymlinkDirectory(baseRoot);
		assertRealpathWithin(this.dataDirectory, baseRoot);

		let current = baseRoot;
		for (const seg of segments) {
			const safeSeg = validateSafePathSegment(seg, "könyvtár");
			current = path.join(current, safeSeg);
			if (!isWithinResolved(baseRoot, current)) {
				throw new Error(`Könyvtáron kívüli útvonal elutasítva: ${current}`);
			}
			assertNotSymlinkDirectory(current);
			const existed = fs.lstatSync(current, { throwIfNoEntry: false }) !== undefined;
			fs.mkdirSync(current, { recursive: true });
			if (!existed && createdDirs) createdDirs.push(current);
			assertNotSymlinkDirectory(current);
			assertRealpathWithin(baseRoot, current);
		}
		return current;
	}

	private ensureSafeDirChain(baseRoot: string, segments: readonly string[]): string {
		return this.ensureSafeDirChainWithTracking(baseRoot, segments);
	}

	private resolveExistingContainedFile(baseRoot: string, relPosix: string): string | null {
		assertNotSymlinkDirectory(this.dataDirectory);
		const rootStat = fs.lstatSync(baseRoot, { throwIfNoEntry: false });
		if (!rootStat) return null;
		if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
			throw new Error(`Symlink vagy nem-könyvtár gyökér elutasítva: ${baseRoot}`);
		}
		assertRealpathWithin(this.dataDirectory, baseRoot);

		const segments = relPosix.split("/");
		if (segments.length < 2) {
			throw new Error(`Érvénytelen relatív fájlútvonal: ${relPosix}`);
		}

		let current = baseRoot;
		for (let i = 0; i < segments.length - 1; i += 1) {
			const seg = validateSafePathSegment(segments[i], "útvonal");
			current = path.join(current, seg);
			if (!isWithinResolved(baseRoot, current)) {
				throw new Error(`Könyvtáron kívüli fájlelérés elutasítva: ${relPosix}`);
			}
			const st = fs.lstatSync(current, { throwIfNoEntry: false });
			if (!st) return null;
			if (st.isSymbolicLink() || !st.isDirectory()) {
				throw new Error(`Symlink vagy nem-könyvtár szegmens elutasítva: ${current}`);
			}
		}

		const leaf = validateSafePathSegment(segments[segments.length - 1], "fájlnév");
		const filePath = path.join(current, leaf);
		if (!isWithinResolved(baseRoot, filePath)) {
			throw new Error(`Könyvtáron kívüli fájlelérés elutasítva: ${relPosix}`);
		}
		const fileStat = fs.lstatSync(filePath, { throwIfNoEntry: false });
		if (!fileStat) return null;
		if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
			throw new Error(`Symlink vagy nem-fájl útvonal elutasítva: ${filePath}`);
		}
		assertRealpathWithin(baseRoot, filePath);
		return filePath;
	}

	private writeAtomicUnderRoot(baseRoot: string, dirSegments: readonly string[], fileName: string, data: Buffer): string {
		const safeLeaf = validateSafePathSegment(fileName, "fájlnév");
		const targetDir = this.ensureSafeDirChain(baseRoot, dirSegments);
		const targetPath = path.join(targetDir, safeLeaf);
		if (!isWithinResolved(baseRoot, targetPath)) {
			throw new Error(`Könyvtáron kívüli írás elutasítva: ${targetPath}`);
		}
		const existingStat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
		if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isFile())) {
			throw new Error(`Symlink vagy nem-fájl cél elutasítva: ${targetPath}`);
		}
		assertRealpathWithin(baseRoot, targetPath);

		const tmpPath = path.join(targetDir, `.ep-src-${randomUUID()}.tmp`);
		let fd: number | null = null;
		let renamed = false;
		try {
			fd = fs.openSync(tmpPath, "wx", 0o600);
			fs.writeFileSync(fd, data);
			fs.fsyncSync(fd);
			fs.closeSync(fd);
			fd = null;
			renameWithRetrySync(tmpPath, targetPath);
			renamed = true;
		} finally {
			if (fd !== null) {
				try {
					fs.closeSync(fd);
				} catch {
					// best-effort close
				}
			}
			if (!renamed) {
				try {
					fs.unlinkSync(tmpPath);
				} catch {
					// best-effort cleanup
				}
			}
		}
		return targetPath;
	}

	private validateTitle(title: unknown): string {
		if (typeof title !== "string") throw new Error("A forrás címe szöveg kell legyen.");
		const trimmed = title.trim();
		if (trimmed.length < 1 || trimmed.length > MAX_SOURCE_TITLE_LEN) {
			throw new Error(`A forrás címe 1 és ${MAX_SOURCE_TITLE_LEN} karakter között legyen.`);
		}
		return trimmed;
	}

	/** @internal */
	prepareMarkdownSource(
		courseId: string,
		opts: SaveMarkdownSourceInput,
	): { safeCourseId: string; sourceId: string; rawBuf: Buffer; indexBuf: Buffer; ref: CourseSourceRef } {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const sourceId = opts.sourceId
			? validateSafePathSegment(opts.sourceId, "sourceId")
			: `src_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
		const title = this.validateTitle(opts.title);

		if (typeof opts.text !== "string") {
			throw new Error("A Markdown forrás szövege hiányzik.");
		}
		const rawBuf = Buffer.from(opts.text, "utf8");
		if (rawBuf.length === 0 || rawBuf.length > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`A Markdown forrás mérete 1 bájt és ${MAX_SOURCE_RAW_BYTES} bájt között lehet.`);
		}

		const index = buildMarkdownSourceIndex(sourceId, "md", opts.text);
		const indexBuf = Buffer.from(JSON.stringify(index, null, "\t") + "\n", "utf8");

		const ref: CourseSourceRef = {
			id: sourceId,
			title,
			relPath: `sources/${safeCourseId}/${sourceId}.md`,
			indexRelPath: `sources/${safeCourseId}/${sourceId}.index.json`,
			kind: "md",
			sha256: sha256Hex(rawBuf),
			indexed: true,
			sectionCount: index.sections.length,
			addedAt: opts.addedAt ?? new Date().toISOString(),
		};
		if (index.totalPages !== undefined) {
			ref.totalPages = index.totalPages;
		}
		return { safeCourseId, sourceId, rawBuf, indexBuf, ref };
	}

	saveMarkdownSource(courseId: string, opts: SaveMarkdownSourceInput): CourseSourceRef {
		const batch = this.beginWriteBatch();
		try {
			const ref = batch.stageMarkdownSource(courseId, opts);
			batch.commit();
			return ref;
		} catch (err) {
			batch.rollback();
			throw err;
		}
	}

	/** @internal */
	preparePdfSource(
		courseId: string,
		opts: SavePdfSourceInput,
	): {
		safeCourseId: string;
		sourceId: string;
		pdfBuf?: Buffer;
		mdBuf?: Buffer;
		indexBuf?: Buffer;
		ref: CourseSourceRef;
	} {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const sourceId = opts.sourceId
			? validateSafePathSegment(opts.sourceId, "sourceId")
			: `src_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
		const title = this.validateTitle(opts.title);

		const hasPdf = opts.pdfBuffer !== undefined;
		const hasMd = typeof opts.markdown === "string" && opts.markdown.trim().length > 0;
		const explicitTotalPages =
			opts.totalPages !== undefined
				? (() => {
						if (
							typeof opts.totalPages !== "number" ||
							!Number.isInteger(opts.totalPages) ||
							opts.totalPages < 1 ||
							opts.totalPages > MAX_SOURCE_PDF_PAGES
						) {
							throw new Error(`A totalPages 1 és ${MAX_SOURCE_PDF_PAGES} közötti egész szám legyen.`);
						}
						return opts.totalPages;
					})()
				: undefined;
		const hasScannedFallback = hasPdf && typeof opts.markdown === "string" && !hasMd && explicitTotalPages !== undefined;

		if (!hasPdf && !hasMd) {
			throw new Error("PDF forrás mentéséhez legalább a PDF tartalom vagy a kinyert Markdown szöveg szükséges.");
		}

		let sha = "";
		let pdfBuf: Buffer | undefined;
		if (hasPdf) {
			pdfBuf = opts.pdfBuffer!;
			if (!Buffer.isBuffer(pdfBuf) || pdfBuf.length === 0 || pdfBuf.length > MAX_SOURCE_RAW_BYTES) {
				throw new Error(`A PDF fájl mérete 1 bájt és ${MAX_SOURCE_RAW_BYTES} bájt között lehet.`);
			}
			if (!isPdfBuffer(pdfBuf)) {
				throw new Error("Érvénytelen PDF fájlfejléc (hiányzó %PDF- azonosító).");
			}
			sha = sha256Hex(pdfBuf);
		}

		let indexed = false;
		let totalPages: number | undefined = explicitTotalPages;
		let sectionCount: number | undefined;
		let mdBuf: Buffer | undefined;
		let indexBuf: Buffer | undefined;

		if (hasMd || hasScannedFallback) {
			const mdText = opts.markdown ?? "";
			mdBuf = Buffer.from(mdText, "utf8");
			if (mdBuf.length > MAX_SOURCE_RAW_BYTES) {
				throw new Error(`A kinyert PDF szöveg meghaladja a méretkorlátot (${MAX_SOURCE_RAW_BYTES} bájt).`);
			}
			const index = buildMarkdownSourceIndex(
				sourceId,
				"pdf",
				mdText,
				explicitTotalPages !== undefined ? { totalPages: explicitTotalPages } : undefined,
			);
			indexBuf = Buffer.from(JSON.stringify(index, null, "\t") + "\n", "utf8");
			indexed = true;
			totalPages = index.totalPages ?? explicitTotalPages;
			sectionCount = index.sections.length;
			if (!sha) {
				sha = sha256Hex(mdBuf);
			}
		}

		const ref: CourseSourceRef = {
			id: sourceId,
			title,
			relPath: `sources/${safeCourseId}/${sourceId}.pdf`,
			indexRelPath: `sources/${safeCourseId}/${sourceId}.index.json`,
			kind: "pdf",
			sha256: sha,
			indexed,
			addedAt: opts.addedAt ?? new Date().toISOString(),
		};
		if (totalPages !== undefined) ref.totalPages = totalPages;
		if (sectionCount !== undefined) ref.sectionCount = sectionCount;
		return {
			safeCourseId,
			sourceId,
			...(pdfBuf !== undefined ? { pdfBuf } : {}),
			...(mdBuf !== undefined ? { mdBuf } : {}),
			...(indexBuf !== undefined ? { indexBuf } : {}),
			ref,
		};
	}

	savePdfSource(courseId: string, opts: SavePdfSourceInput): CourseSourceRef {
		const batch = this.beginWriteBatch();
		try {
			const ref = batch.stagePdfSource(courseId, opts);
			batch.commit();
			return ref;
		} catch (err) {
			batch.rollback();
			throw err;
		}
	}

	/** @internal */
	prepareSourceIndex(
		courseId: string,
		sourceRef: CourseSourceRef,
		markdown: string,
		opts?: SaveSourceIndexOptions,
	): {
		safeCourseId: string;
		safeSourceId: string;
		mdBuf: Buffer;
		indexBuf: Buffer;
		updated: CourseSourceRef;
	} {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const safeSourceId = validateSafePathSegment(sourceRef.id, "sourceId");
		validateSourceRelPath(sourceRef.relPath, safeCourseId, "relPath");
		validateSourceRelPath(sourceRef.indexRelPath, safeCourseId, "indexRelPath");

		const explicitTotalPages =
			opts?.totalPages !== undefined
				? (() => {
						if (
							typeof opts.totalPages !== "number" ||
							!Number.isInteger(opts.totalPages) ||
							opts.totalPages < 1 ||
							opts.totalPages > MAX_SOURCE_PDF_PAGES
						) {
							throw new Error(`A totalPages 1 és ${MAX_SOURCE_PDF_PAGES} közötti egész szám legyen.`);
						}
						return opts.totalPages;
					})()
				: undefined;

		if (typeof markdown !== "string") {
			throw new Error("Az indexelendő Markdown szöveg hiányzik.");
		}
		const allowEmptyScanned = sourceRef.kind === "pdf" && explicitTotalPages !== undefined;
		if (markdown.trim().length === 0 && !allowEmptyScanned) {
			throw new Error("Az indexelendő Markdown szöveg nem lehet üres.");
		}
		const mdBuf = Buffer.from(markdown, "utf8");
		if (mdBuf.length > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`Az indexelendő szöveg meghaladja a méretkorlátot (${MAX_SOURCE_RAW_BYTES} bájt).`);
		}

		const index = buildMarkdownSourceIndex(
			safeSourceId,
			sourceRef.kind,
			markdown,
			explicitTotalPages !== undefined ? { totalPages: explicitTotalPages } : undefined,
		);
		const indexBuf = Buffer.from(JSON.stringify(index, null, "\t") + "\n", "utf8");

		const updated: CourseSourceRef = {
			...sourceRef,
			indexed: true,
			sectionCount: index.sections.length,
			...(sourceRef.kind === "md" ? { sha256: sha256Hex(mdBuf) } : {}),
		};
		if (index.totalPages !== undefined) {
			updated.totalPages = index.totalPages;
		} else {
			delete updated.totalPages;
		}
		return { safeCourseId, safeSourceId, mdBuf, indexBuf, updated };
	}

	saveSourceIndex(
		courseId: string,
		sourceRef: CourseSourceRef,
		markdown: string,
		opts?: SaveSourceIndexOptions,
	): CourseSourceRef {
		const batch = this.beginWriteBatch();
		try {
			const updated = batch.stageSourceIndex(courseId, sourceRef, markdown, opts);
			batch.commit();
			return updated;
		} catch (err) {
			batch.rollback();
			throw err;
		}
	}

	loadIndexedSource(courseId: string, sourceRef: CourseSourceRef): { index: SourceIndex; rawText: string } | null {
		if (!sourceRef.indexed) return null;
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const safeSourceId = validateSafePathSegment(sourceRef.id, "sourceId");
		validateSourceRelPath(sourceRef.relPath, safeCourseId, "relPath");
		validateSourceRelPath(sourceRef.indexRelPath, safeCourseId, "indexRelPath");

		const indexSubRel = sourceRef.indexRelPath.slice("sources/".length);
		const textSubRel =
			sourceRef.kind === "pdf"
				? `${safeCourseId}/${safeSourceId}.index.md`
				: sourceRef.relPath.slice("sources/".length);

		const indexPath = this.resolveExistingContainedFile(this.sourcesRoot, indexSubRel);
		const textPath = this.resolveExistingContainedFile(this.sourcesRoot, textSubRel);
		if (!indexPath || !textPath) return null;

		const indexStat = fs.lstatSync(indexPath);
		const textStat = fs.lstatSync(textPath);
		if (indexStat.size > MAX_SOURCE_RAW_BYTES || textStat.size > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`Forrás vagy index túl nagy: ${sourceRef.id}`);
		}

		const parsedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as unknown;
		assertNoForbiddenKeys(parsedIndex);
		if (!isPlainObject(parsedIndex) || parsedIndex.version !== 1 || !Array.isArray(parsedIndex.sections)) {
			throw new Error(`Érvénytelen forrásindex fájl: ${sourceRef.indexRelPath}`);
		}

		const rawText = fs.readFileSync(textPath, "utf8");
		return {
			index: parsedIndex as unknown as SourceIndex,
			rawText,
		};
	}

	readRawSource(
		courseId: string,
		sourceRef: CourseSourceRef,
		maxBytes = MAX_SOURCE_RAW_BYTES,
	): { filename: string; mimeType: string; buffer: Buffer } | null {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		validateSourceRelPath(sourceRef.relPath, safeCourseId, "relPath");
		const subRel = sourceRef.relPath.slice("sources/".length);
		const filePath = this.resolveExistingContainedFile(this.sourcesRoot, subRel);
		if (!filePath) return null;
		const stat = fs.lstatSync(filePath);
		if (stat.size > maxBytes) {
			throw new Error(`A forrásfájl mérete meghaladja a limitet (${maxBytes} bájt).`);
		}
		const buffer = fs.readFileSync(filePath);
		return {
			filename: path.posix.basename(sourceRef.relPath),
			mimeType: sourceRef.kind === "pdf" ? "application/pdf" : "text/markdown;charset=utf-8",
			buffer,
		};
	}

	readRawSourceChunk(
		courseId: string,
		sourceRef: CourseSourceRef,
		offset: number,
		length: number,
	): ReadCourseSourceChunkResult | null {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		validateSourceRelPath(sourceRef.relPath, safeCourseId, "relPath");
		if (!Number.isInteger(offset) || offset < 0) {
			throw new Error("Érvénytelen offset (nemnegatív egész szám szükséges).");
		}
		if (!Number.isInteger(length) || length < 1 || length > MAX_SOURCE_UPLOAD_CHUNK_BYTES) {
			throw new Error(`Érvénytelen length (1..${MAX_SOURCE_UPLOAD_CHUNK_BYTES} bájt szükséges).`);
		}
		const subRel = sourceRef.relPath.slice("sources/".length);
		const filePath = this.resolveExistingContainedFile(this.sourcesRoot, subRel);
		if (!filePath) return null;
		const stat = fs.lstatSync(filePath);
		if (stat.size > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`A forrásfájl mérete meghaladja a megengedett korlátot (${MAX_SOURCE_RAW_BYTES} bájt).`);
		}
		const totalBytes = stat.size;
		const filename = path.posix.basename(sourceRef.relPath);
		const mimeType = sourceRef.kind === "pdf" ? "application/pdf" : "text/markdown;charset=utf-8";
		if (offset >= totalBytes) {
			return {
				sourceId: sourceRef.id,
				filename,
				mimeType,
				offset,
				totalBytes,
				dataBase64: "",
				done: true,
			};
		}
		const toRead = Math.min(length, totalBytes - offset);
		const buf = Buffer.alloc(toRead);
		let fd: number | null = null;
		let bytesRead = 0;
		try {
			fd = fs.openSync(filePath, "r");
			while (bytesRead < toRead) {
				const n = fs.readSync(fd, buf, bytesRead, toRead - bytesRead, offset + bytesRead);
				if (n <= 0) break;
				bytesRead += n;
			}
		} finally {
			if (fd !== null) {
				try {
					fs.closeSync(fd);
				} catch {
					// best-effort close
				}
			}
		}
		const slice = bytesRead === toRead ? buf : buf.subarray(0, bytesRead);
		return {
			sourceId: sourceRef.id,
			filename,
			mimeType,
			offset,
			totalBytes,
			dataBase64: slice.toString("base64"),
			done: offset + bytesRead >= totalBytes,
		};
	}

	writeSourceAuxiliaryFile(courseId: string, fileName: string, data: Buffer): string {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		if (data.length > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`A kiegészítő forrásfájl meghaladja a méretkorlátot (${MAX_SOURCE_RAW_BYTES} bájt).`);
		}
		return this.writeAtomicUnderRoot(this.sourcesRoot, [safeCourseId], fileName, data);
	}

	readSourceAuxiliaryFile(courseId: string, fileName: string, maxBytes = MAX_SOURCE_RAW_BYTES): string | null {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const safeLeaf = validateSafePathSegment(fileName, "fájlnév");
		const filePath = this.resolveExistingContainedFile(this.sourcesRoot, `${safeCourseId}/${safeLeaf}`);
		if (!filePath) return null;
		const stat = fs.lstatSync(filePath);
		if (stat.size > maxBytes) return null;
		return fs.readFileSync(filePath, "utf8");
	}

	statSourceAuxiliaryFile(courseId: string, fileName: string): { mtimeMs: number; size: number } | null {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const safeLeaf = validateSafePathSegment(fileName, "fájlnév");
		const filePath = this.resolveExistingContainedFile(this.sourcesRoot, `${safeCourseId}/${safeLeaf}`);
		if (!filePath) return null;
		const stat = fs.lstatSync(filePath);
		if (stat.isSymbolicLink() || !stat.isFile()) return null;
		return { mtimeMs: stat.mtimeMs, size: stat.size };
	}

	readSourceIndexMarkdown(courseId: string, sourceRef: CourseSourceRef): string | null {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const safeSourceId = validateSafePathSegment(sourceRef.id, "sourceId");
		const filePath = this.resolveExistingContainedFile(this.sourcesRoot, `${safeCourseId}/${safeSourceId}.index.md`);
		if (!filePath) return null;
		const stat = fs.lstatSync(filePath);
		if (stat.size > MAX_SOURCE_RAW_BYTES) return null;
		return fs.readFileSync(filePath, "utf8");
	}

	deleteSourceFiles(courseId: string, sourceRef: CourseSourceRef): void {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const safeSourceId = validateSafePathSegment(sourceRef.id, "sourceId");
		const candidates = [
			`${safeCourseId}/${safeSourceId}.md`,
			`${safeCourseId}/${safeSourceId}.pdf`,
			`${safeCourseId}/${safeSourceId}.index.md`,
			`${safeCourseId}/${safeSourceId}.index.json`,
			`${safeCourseId}/${safeSourceId}.vision.json`,
		];
		for (const rel of candidates) {
			try {
				const resolved = this.resolveExistingContainedFile(this.sourcesRoot, rel);
				if (resolved) {
					fs.unlinkSync(resolved);
				}
			} catch (error) {
				const code = (error as NodeJS.ErrnoException | undefined)?.code;
				if (code !== "ENOENT") {
					// If symlink detected, surface; otherwise best-effort
					if (error instanceof Error && /symlink|kívüli/i.test(error.message)) {
						throw error;
					}
				}
			}
		}
	}

	deleteCourseDirectories(courseId: string): void {
		let safeCourseId: string;
		try {
			safeCourseId = validateSafePathSegment(courseId, "courseId");
		} catch {
			return;
		}
		for (const baseRoot of [this.sourcesRoot, this.assetsRoot]) {
			try {
				assertNotSymlinkDirectory(this.dataDirectory);
				const rootStat = fs.lstatSync(baseRoot, { throwIfNoEntry: false });
				if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) continue;
				const courseDir = path.join(baseRoot, safeCourseId);
				if (!isWithinResolved(baseRoot, courseDir)) continue;
				const dirStat = fs.lstatSync(courseDir, { throwIfNoEntry: false });
				if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue;
				assertRealpathWithin(baseRoot, courseDir);
				fs.rmSync(courseDir, { recursive: true, force: true });
			} catch {
				// best-effort cleanup on course delete
			}
		}
	}

	/** @internal */
	prepareCourseAsset(
		courseId: string,
		subRelPath: string,
		data: Buffer,
	): { canonicalRef: string; dirSegments: string[]; fileName: string } {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const canonicalRef = validateQuestionImageRef(`${safeCourseId}/${subRelPath}`);
		if (!canonicalRef) {
			throw new Error(`Érvénytelen ábra útvonal: ${subRelPath}`);
		}
		if (!Buffer.isBuffer(data) || data.length === 0 || data.length > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`Az ábra mérete 1 bájt és ${MAX_SOURCE_RAW_BYTES} bájt között lehet.`);
		}
		const detectedMime = detectImageMimeFromBuffer(data);
		if (!detectedMime) {
			throw new Error(`Érvénytelen kép magic-byte fejléc: ${subRelPath}`);
		}

		const segments = canonicalRef.split("/");
		const dirSegments = segments.slice(0, -1);
		const fileName = segments[segments.length - 1]!;
		return { canonicalRef, dirSegments, fileName };
	}

	saveCourseAsset(courseId: string, subRelPath: string, data: Buffer): string {
		const batch = this.beginWriteBatch();
		try {
			const canonicalRef = batch.stageCourseAsset(courseId, subRelPath, data);
			batch.commit();
			return canonicalRef;
		} catch (err) {
			batch.rollback();
			throw err;
		}
	}

	deleteCourseAssetFile(courseId: string, imageRef: string): void {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const validated = validateQuestionImageRef(imageRef);
		if (!validated || !validated.startsWith(`${safeCourseId}/`)) {
			throw new Error(`Az ábra nem ehhez a tantárgyhoz tartozik: "${imageRef}".`);
		}
		try {
			const resolved = this.resolveExistingContainedFile(this.assetsRoot, validated);
			if (resolved) {
				fs.unlinkSync(resolved);
			}
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | undefined)?.code;
			if (code !== "ENOENT") {
				if (error instanceof Error && /symlink|kívüli/i.test(error.message)) {
					throw error;
				}
			}
		}
	}

	listCourseAssetRefs(courseId: string): string[] {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		assertNotSymlinkDirectory(this.dataDirectory);
		const rootStat = fs.lstatSync(this.assetsRoot, { throwIfNoEntry: false });
		if (!rootStat) return [];
		if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
			throw new Error(`Symlink vagy nem-könyvtár assets gyökér elutasítva: ${this.assetsRoot}`);
		}
		const courseDir = path.join(this.assetsRoot, safeCourseId);
		const courseStat = fs.lstatSync(courseDir, { throwIfNoEntry: false });
		if (!courseStat) return [];
		if (courseStat.isSymbolicLink() || !courseStat.isDirectory()) {
			throw new Error(`Symlink vagy nem-könyvtár kurzus assets mappa elutasítva: ${courseDir}`);
		}
		assertRealpathWithin(this.assetsRoot, courseDir);

		const out: string[] = [];
		const walk = (absDir: string, relPrefix: string, depth: number): void => {
			if (depth > 6) return;
			for (const entry of fs.readdirSync(absDir)) {
				const full = path.join(absDir, entry);
				const st = fs.lstatSync(full, { throwIfNoEntry: false });
				if (!st || st.isSymbolicLink()) continue;
				const nextRel = `${relPrefix}/${entry}`;
				if (st.isDirectory()) {
					walk(full, nextRel, depth + 1);
				} else if (st.isFile()) {
					try {
						const valid = validateQuestionImageRef(nextRel);
						if (valid) out.push(valid);
					} catch {
						// skip non-image/temp files
					}
				}
			}
		};
		walk(courseDir, safeCourseId, 0);
		return out.sort();
	}

	readCourseAssetBuffer(
		courseId: string,
		imageRef: string,
	): { buffer: Buffer; mimeType: CourseAssetMime } | null {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const validated = validateQuestionImageRef(imageRef);
		if (!validated || !validated.startsWith(`${safeCourseId}/`)) {
			throw new Error(`Az ábra nem ehhez a tantárgyhoz tartozik: "${imageRef}".`);
		}
		const filePath = this.resolveExistingContainedFile(this.assetsRoot, validated);
		if (!filePath) return null;
		const stat = fs.lstatSync(filePath);
		if (stat.size === 0 || stat.size > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`Az ábra mérete érvénytelen: "${imageRef}".`);
		}
		const buffer = fs.readFileSync(filePath);
		const mimeType = detectImageMimeFromBuffer(buffer);
		if (!mimeType) {
			throw new Error(`Érvénytelen képformátum (magic-byte hiba): "${imageRef}".`);
		}
		return { buffer, mimeType };
	}

	readCourseAssetsBatch(
		courseId: string,
		assetRefs: readonly string[],
		metadataByRef?: ReadonlyMap<string, string | AssetCardMetadata>,
	): ReadCourseAssetsBatchResult {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		if (!Array.isArray(assetRefs) || assetRefs.length === 0) {
			throw new Error("Legalább egy assetRef megadása kötelező.");
		}
		if (assetRefs.length > MAX_ASSET_BATCH_ITEMS) {
			throw new Error(`Egyszerre legfeljebb ${MAX_ASSET_BATCH_ITEMS} ábra olvasható ki.`);
		}

		let totalBytes = 0;
		const items: CourseAssetBatchItem[] = [];
		const seen = new Set<string>();

		for (const rawRef of assetRefs) {
			const validated = validateQuestionImageRef(rawRef);
			if (!validated || !validated.startsWith(`${safeCourseId}/`)) {
				throw new Error(`Érvénytelen vagy más tantárgyhoz tartozó assetRef: "${String(rawRef)}".`);
			}
			if (seen.has(validated)) continue;
			seen.add(validated);

			const loaded = this.readCourseAssetBuffer(safeCourseId, validated);
			if (!loaded) {
				throw new Error(`Nem található ábrafájl: "${validated}".`);
			}
			totalBytes += loaded.buffer.length;
			if (totalBytes > MAX_ASSET_BATCH_BYTES) {
				throw new Error(
					`Az ábracsomag összmérete meghaladja a ${Math.floor(MAX_ASSET_BATCH_BYTES / (1024 * 1024))} MiB korlátot.`,
				);
			}

			const meta = metadataByRef?.get(validated);
			const item: CourseAssetBatchItem = {
				externalKey: `ep:${safeCourseId}:${validated}`.slice(0, 256),
				title:
					typeof meta === "string"
						? deriveAssetTitle(validated, meta)
						: meta
							? deriveAssetTitle(validated, meta.title)
							: deriveAssetTitle(validated),
				mimeType: loaded.mimeType,
				dataBase64: loaded.buffer.toString("base64"),
			};
			if (meta && typeof meta !== "string") {
				if (meta.note) item.note = meta.note;
				if (meta.recognitionFields && meta.recognitionFields.length > 0) {
					item.recognitionFields = meta.recognitionFields;
				}
			}
			items.push(item);
		}

		return { items };
	}
}

export interface SourceUploadBeginInput {
	courseId: string;
	sourceId?: string;
	title: string;
	totalBytes: number;
	sha256: string;
	markdown?: string;
	totalPages?: number;
}

export interface SourceUploadChunkInput {
	uploadId: string;
	seq: number;
	base64: string;
}

export interface SourceUploadCommitResult {
	courseId: string;
	sourceId?: string;
	title: string;
	buffer: Buffer;
	sha256: string;
	markdown?: string;
	totalPages?: number;
}

interface ActiveSourceUploadSession {
	uploadId: string;
	filePath: string;
	courseId: string;
	sourceId?: string;
	title: string;
	totalBytes: number;
	expectedSha256: string;
	markdown?: string;
	totalPages?: number;
	nextSeq: number;
	receivedBytes: number;
	createdAt: number;
	updatedAt: number;
}

export interface SourceUploadManagerOptions {
	now?: () => number;
	ttlMs?: number;
	maxConcurrent?: number;
	unlinkSync?: (filePath: string) => void;
}

function assertNotSymlinkIfExists(targetPath: string, label: string): void {
	try {
		const st = fs.lstatSync(targetPath);
		if (st.isSymbolicLink()) {
			throw new Error(`Symlink útvonal elutasítva (${label}): ${targetPath}`);
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
			throw error;
		}
	}
}

function unlinkBestEffortSync(filePath: string, unlinkFn: (p: string) => void): boolean {
	try {
		unlinkFn(filePath);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException | undefined)?.code;
		return code === "ENOENT";
	}
}

/**
 * Chunked PDF source upload staging manager strictly scoped under `<dataDirectory>/.source-uploads/`.
 * Mirrors W2 defenses from `bundle-io.ts`: `assertNotSymlinkIfExists`, concurrent upload cap,
 * sequential chunk validation (`<= 4 MiB`/chunk, `<= 25 MiB` total), SHA-256 + `%PDF-` magic check on commit,
 * TTL expiry cleanup, and `dispose()` cleanup on plugin deactivation.
 */
export class SourceUploadManager {
	private readonly dataDirectory: string;
	private readonly stagingDirectory: string;
	private readonly now: () => number;
	private readonly ttlMs: number;
	private readonly maxConcurrent: number;
	private readonly unlinkFn: (filePath: string) => void;
	private readonly activeSessions = new Map<string, ActiveSourceUploadSession>();
	private readonly pendingUnlinks = new Set<string>();

	constructor(dataDirectory: string, options?: SourceUploadManagerOptions) {
		this.dataDirectory = path.resolve(dataDirectory);
		this.stagingDirectory = path.join(this.dataDirectory, ".source-uploads");
		this.now = options?.now ?? (() => Date.now());
		this.ttlMs = options?.ttlMs ?? SOURCE_UPLOAD_TTL_MS;
		this.maxConcurrent = Math.max(1, options?.maxConcurrent ?? MAX_CONCURRENT_SOURCE_UPLOADS);
		this.unlinkFn = options?.unlinkSync ?? fs.unlinkSync;
	}

	private tryUnlink(filePath: string): void {
		if (unlinkBestEffortSync(filePath, this.unlinkFn)) {
			this.pendingUnlinks.delete(filePath);
		} else {
			this.pendingUnlinks.add(filePath);
		}
	}

	private ensureSafeStagingDir(): void {
		assertNotSymlinkIfExists(this.dataDirectory, "dataDirectory");
		assertNotSymlinkIfExists(this.stagingDirectory, "stagingDirectory");
		fs.mkdirSync(this.stagingDirectory, { recursive: true });
		assertNotSymlinkIfExists(this.stagingDirectory, "stagingDirectory");
		assertRealpathWithin(this.dataDirectory, this.stagingDirectory);
	}

	private isExpired(session: ActiveSourceUploadSession): boolean {
		return this.now() - session.updatedAt >= this.ttlMs;
	}

	private cleanupExpired(): void {
		for (const [id, session] of Array.from(this.activeSessions.entries())) {
			if (this.isExpired(session)) {
				this.activeSessions.delete(id);
				this.tryUnlink(session.filePath);
			}
		}

		const activePaths = new Set(Array.from(this.activeSessions.values()).map((s) => s.filePath));
		for (const stalePath of Array.from(this.pendingUnlinks)) {
			if (activePaths.has(stalePath)) continue;
			this.tryUnlink(stalePath);
		}

		try {
			const stat = fs.lstatSync(this.stagingDirectory);
			if (!stat.isDirectory() || stat.isSymbolicLink()) return;
			const activeNames = new Set(Array.from(this.activeSessions.values()).map((s) => path.basename(s.filePath)));
			const nowMs = this.now();
			for (const name of fs.readdirSync(this.stagingDirectory)) {
				if (activeNames.has(name) || !name.endsWith(".part")) continue;
				const full = path.join(this.stagingDirectory, name);
				try {
					const st = fs.lstatSync(full);
					if (st.isSymbolicLink() || nowMs - st.mtimeMs >= this.ttlMs) {
						this.tryUnlink(full);
					}
				} catch {
					// ignore transient races
				}
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
				throw error;
			}
		}
	}

	begin(opts: SourceUploadBeginInput): SourceUploadBeginResult {
		this.cleanupExpired();

		if (this.activeSessions.size >= this.maxConcurrent) {
			throw new Error(
				`Elérted a párhuzamos forrásfeltöltések korlátját (max ${this.maxConcurrent} aktív feltöltés).`,
			);
		}

		const safeCourseId = validateSafePathSegment(opts.courseId, "courseId");
		const safeSourceId = opts.sourceId ? validateSafePathSegment(opts.sourceId, "sourceId") : undefined;
		if (typeof opts.title !== "string" || opts.title.trim().length < 1 || opts.title.trim().length > MAX_SOURCE_TITLE_LEN) {
			throw new Error(`A forrás címe 1 és ${MAX_SOURCE_TITLE_LEN} karakter között legyen.`);
		}
		if (!Number.isInteger(opts.totalBytes) || opts.totalBytes < 1 || opts.totalBytes > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`Érvénytelen totalBytes: 1..${MAX_SOURCE_RAW_BYTES} bájt közötti egész szám szükséges.`);
		}
		if (typeof opts.sha256 !== "string" || !SHA256_HEX_RE.test(opts.sha256)) {
			throw new Error("Érvénytelen sha256: 64 karakteres hexadecimális lenyomat szükséges.");
		}
		if (opts.totalPages !== undefined) {
			if (
				typeof opts.totalPages !== "number" ||
				!Number.isInteger(opts.totalPages) ||
				opts.totalPages < 1 ||
				opts.totalPages > MAX_SOURCE_PDF_PAGES
			) {
				throw new Error(`A totalPages 1 és ${MAX_SOURCE_PDF_PAGES} közötti egész szám legyen.`);
			}
		}
		if (opts.markdown !== undefined && typeof opts.markdown !== "string") {
			throw new Error("A markdown mező szöveg kell legyen.");
		}
		if (typeof opts.markdown === "string" && Buffer.byteLength(opts.markdown, "utf8") > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`A markdown tartalom meghaladja a méretkorlátot (${MAX_SOURCE_RAW_BYTES} bájt).`);
		}

		this.ensureSafeStagingDir();

		const uploadId = `supl_${randomBytes(16).toString("hex")}`;
		const filePath = path.join(this.stagingDirectory, `${uploadId}.part`);
		if (!isWithinResolved(this.stagingDirectory, filePath)) {
			throw new Error("A staging fájl útvonala kiszökött a staging könyvtárból.");
		}
		assertNotSymlinkIfExists(filePath, "stagingFile");

		const fd = fs.openSync(filePath, "wx", 0o600);
		fs.closeSync(fd);

		const ts = this.now();
		this.activeSessions.set(uploadId, {
			uploadId,
			filePath,
			courseId: safeCourseId,
			...(safeSourceId ? { sourceId: safeSourceId } : {}),
			title: opts.title.trim(),
			totalBytes: opts.totalBytes,
			expectedSha256: opts.sha256.toLowerCase(),
			...(opts.markdown !== undefined ? { markdown: opts.markdown } : {}),
			...(opts.totalPages !== undefined ? { totalPages: opts.totalPages } : {}),
			nextSeq: 0,
			receivedBytes: 0,
			createdAt: ts,
			updatedAt: ts,
		});

		return {
			uploadId,
			maxChunkBytes: MAX_SOURCE_UPLOAD_CHUNK_BYTES,
		};
	}

	appendChunk(opts: SourceUploadChunkInput): SourceUploadChunkResult {
		this.cleanupExpired();

		const session = this.activeSessions.get(opts.uploadId);
		if (!session) {
			throw new Error(`Ismeretlen vagy lejárt forrásfeltöltés: ${opts.uploadId}`);
		}
		if (!Number.isInteger(opts.seq) || opts.seq !== session.nextSeq) {
			throw new Error(`Sorrendi hiba (seq): elvárt ${session.nextSeq}, kapott ${String(opts.seq)}.`);
		}

		const chunk = decodeBase64Strict(opts.base64, MAX_SOURCE_UPLOAD_CHUNK_BYTES, "forrásfeltöltési blokk");
		if (session.receivedBytes + chunk.length > session.totalBytes) {
			throw new Error(
				`Az összméret (${session.receivedBytes + chunk.length}) meghaladja a bejelentett totalBytes (${session.totalBytes}) értéket.`,
			);
		}

		assertNotSymlinkIfExists(session.filePath, "stagingFile");
		const stat = fs.lstatSync(session.filePath);
		if (stat.isSymbolicLink() || !stat.isFile()) {
			throw new Error("Nem reguláris staging fájl írása elutasítva.");
		}
		assertRealpathWithin(this.stagingDirectory, session.filePath);

		fs.appendFileSync(session.filePath, chunk);
		session.receivedBytes += chunk.length;
		session.nextSeq += 1;
		session.updatedAt = this.now();

		return {
			uploadId: session.uploadId,
			seq: opts.seq,
			receivedBytes: session.receivedBytes,
			totalBytes: session.totalBytes,
		};
	}

	commit(opts: { uploadId: string }): SourceUploadCommitResult {
		this.cleanupExpired();

		const session = this.activeSessions.get(opts.uploadId);
		if (!session) {
			throw new Error(`Ismeretlen vagy lejárt forrásfeltöltés: ${opts.uploadId}`);
		}

		try {
			if (session.receivedBytes !== session.totalBytes) {
				throw new Error(
					`Hiányos forrásfeltöltés: ${session.receivedBytes} / ${session.totalBytes} bájt érkezett meg.`,
				);
			}
			assertNotSymlinkIfExists(session.filePath, "stagingFile");
			const stat = fs.lstatSync(session.filePath);
			if (stat.isSymbolicLink() || !stat.isFile()) {
				throw new Error("Nem reguláris staging fájl olvasása elutasítva.");
			}
			if (stat.size !== session.totalBytes) {
				throw new Error(`Staging fájlméret eltérés: ${stat.size} != ${session.totalBytes}.`);
			}
			assertRealpathWithin(this.stagingDirectory, session.filePath);

			const buffer = fs.readFileSync(session.filePath);
			const actualSha = sha256Hex(buffer);
			if (actualSha !== session.expectedSha256) {
				throw new Error("SHA-256 ellenőrzési hiba a feltöltött PDF forrásnál.");
			}
			if (!isPdfBuffer(buffer)) {
				throw new Error("Érvénytelen PDF fájlfejléc (hiányzó %PDF- azonosító a feltöltött fájlban).");
			}

			return {
				courseId: session.courseId,
				...(session.sourceId ? { sourceId: session.sourceId } : {}),
				title: session.title,
				buffer,
				sha256: actualSha,
				...(session.markdown !== undefined ? { markdown: session.markdown } : {}),
				...(session.totalPages !== undefined ? { totalPages: session.totalPages } : {}),
			};
		} finally {
			this.activeSessions.delete(session.uploadId);
			this.tryUnlink(session.filePath);
		}
	}

	abort(uploadId: string): boolean {
		this.cleanupExpired();
		const session = this.activeSessions.get(uploadId);
		if (!session) return false;
		this.activeSessions.delete(uploadId);
		this.tryUnlink(session.filePath);
		return true;
	}

	dispose(): void {
		for (const session of this.activeSessions.values()) {
			this.tryUnlink(session.filePath);
		}
		this.activeSessions.clear();
		for (const stalePath of Array.from(this.pendingUnlinks)) {
			this.tryUnlink(stalePath);
		}
		try {
			const stat = fs.lstatSync(this.stagingDirectory);
			if (stat.isDirectory() && !stat.isSymbolicLink()) {
				for (const name of fs.readdirSync(this.stagingDirectory)) {
					if (name.endsWith(".part")) {
						this.tryUnlink(path.join(this.stagingDirectory, name));
					}
				}
			}
		} catch {
			// best-effort dispose cleanup
		}
	}
}
