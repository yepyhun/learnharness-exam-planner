import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { ChatRecord } from "learnharness-plugin-api";
import { decodeBase64Strict, detectImageMimeFromBuffer } from "./source-store.ts";
import {
	assertNoForbiddenKeys,
	assertNotSymlinkDirectory,
	assertSafeChildFile,
	computeFileFingerprint,
	fingerprintFromBuffer,
	fingerprintsEqual,
	isPlainObject,
	isTransientIoError,
	missingFileFingerprint,
	renameWithRetrySync,
	writeFileAtomicSync,
	type FileFingerprint,
} from "./store.ts";
import {
	MAX_CLIP_ALT_LEN,
	MAX_CLIP_BLOCKS,
	MAX_CLIP_IMAGES_PER_CLIP,
	MAX_CLIP_IMAGE_BYTES,
	MAX_CLIP_MARKDOWN_BLOCK_CHARS,
	MAX_CLIP_SEARCH_TEXT_CHARS,
	MAX_CLIP_TOTAL_CHARS,
	MAX_STUDY_CLIPS_JSON_BYTES,
	MAX_STUDY_CLIPS_PER_TOPIC,
	MAX_STUDY_CLIPS_TOTAL,
	STUDY_CLIPS_VERSION,
	type CourseAssetMime,
	type RecoveryWarning,
	type StudyClip,
	type StudyClipBlock,
	type StudyClipsState,
	type StudyClipsSummary,
} from "./types.ts";

export const STUDY_CLIPS_FILENAME = "study-clips.json";
export const STUDY_CLIPS_BACKUP_FILENAME = "study-clips.json.bak";
export const CLIP_IMAGES_DIRNAME = "clip-images";

const CLIP_IMAGE_ID_RE = /^[a-f0-9-]{8,64}$/i;
const SEND_TO_USER_TOOL = "send_to_user";
const QUESTION_TOOL_NAMES = new Set(["ask_question", "ask_mcq", "ask_fill_blank", "ask_ordering", "ask_matching"]);

const MIME_TO_EXT: Record<CourseAssetMime, string> = {
	"image/png": ".png",
	"image/jpeg": ".jpg",
	"image/webp": ".webp",
	"image/gif": ".gif",
};

const ALLOWED_IMAGE_EXTS: ReadonlyArray<{ ext: string; mime: CourseAssetMime }> = [
	{ ext: ".png", mime: "image/png" },
	{ ext: ".jpg", mime: "image/jpeg" },
	{ ext: ".webp", mime: "image/webp" },
	{ ext: ".gif", mime: "image/gif" },
];

const ALLOWED_MIMES = new Set<string>(Object.keys(MIME_TO_EXT));

function isWithinOrEqualResolved(parent: string, child: string): boolean {
	const rel = path.relative(parent, child);
	return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

/** Lokális realpath containment védelem (src/source-store.ts érintetlenül hagyása mellett). */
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

export function validateClipImageId(raw: unknown): string {
	if (typeof raw !== "string") {
		throw new Error("Érvénytelen imageId (szöveg szükséges).");
	}
	const trimmed = raw.trim();
	if (!CLIP_IMAGE_ID_RE.test(trimmed)) {
		throw new Error(`Érvénytelen imageId formátum: "${trimmed.slice(0, 40)}".`);
	}
	return trimmed;
}

export function createEmptyStudyClipsState(): StudyClipsState {
	return {
		version: STUDY_CLIPS_VERSION,
		revision: 0,
		clips: [],
	};
}

export function sanitizeClipAlt(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const clean = raw
		.replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (!clean) return undefined;
	return clean.length > MAX_CLIP_ALT_LEN ? clean.slice(0, MAX_CLIP_ALT_LEN).trimEnd() : clean;
}

export function sanitizeClipMarkdown(raw: unknown): string {
	if (typeof raw !== "string") {
		throw new Error("A markdown blokk tartalma szöveg kell legyen.");
	}
	const normalized = raw
		.replace(/\r\n?/g, "\n")
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "")
		.trim();
	if (normalized.length > MAX_CLIP_MARKDOWN_BLOCK_CHARS) {
		throw new Error(`Egy markdown blokk legfeljebb ${MAX_CLIP_MARKDOWN_BLOCK_CHARS} karakter lehet.`);
	}
	return normalized;
}

export function mergeAdjacentMarkdownBlocks(blocks: readonly StudyClipBlock[]): StudyClipBlock[] {
	const out: StudyClipBlock[] = [];
	for (const block of blocks) {
		if (block.kind === "markdown") {
			const text = block.markdown.trim();
			if (!text) continue;
			const prev = out[out.length - 1];
			if (prev && prev.kind === "markdown") {
				const combined = `${prev.markdown}\n\n${text}`;
				if (combined.length <= MAX_CLIP_MARKDOWN_BLOCK_CHARS) {
					prev.markdown = combined;
					continue;
				}
			}
			out.push({ kind: "markdown", markdown: text });
		} else {
			out.push({ ...block });
		}
	}
	return out;
}

function stripMarkdownForSearch(md: string): string {
	return md
		.replace(/```[^\n]*\n?([\s\S]*?)```/g, " $1 ")
		.replace(/~~~[^\n]*\n?([\s\S]*?)~~~/g, " $1 ")
		.replace(/`([^`]+)`/g, " $1 ")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, " $1 ")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, " $1 ")
		.replace(/^>\s*\[![A-Z]+\]\s*/gim, " ")
		.replace(/^[#>*\-\s|:=]+/gm, " ")
		.replace(/[*_~`$|]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

export function buildClipSearchText(blocks: readonly StudyClipBlock[]): string {
	const parts: string[] = [];
	for (const block of blocks) {
		if (block.kind === "markdown") {
			const cleaned = stripMarkdownForSearch(block.markdown);
			if (cleaned) parts.push(cleaned);
		} else if (block.alt) {
			const cleanedAlt = block.alt.replace(/\s+/g, " ").trim();
			if (cleanedAlt) parts.push(cleanedAlt);
		}
	}
	const joined = parts.join(" ").replace(/\s+/g, " ").trim();
	return joined.length > MAX_CLIP_SEARCH_TEXT_CHARS
		? joined.slice(0, MAX_CLIP_SEARCH_TEXT_CHARS).trimEnd()
		: joined;
}

function validateStudyClipBlock(raw: unknown): StudyClipBlock {
	if (!isPlainObject(raw)) {
		throw new Error("Érvénytelen study clip blokk.");
	}
	if (raw.kind === "markdown") {
		const markdown = sanitizeClipMarkdown(raw.markdown);
		if (!markdown) {
			throw new Error("Üres markdown blokk nem tárolható.");
		}
		return { kind: "markdown", markdown };
	}
	if (raw.kind === "image") {
		const imageId = validateClipImageId(raw.imageId);
		if (typeof raw.mime !== "string" || !ALLOWED_MIMES.has(raw.mime)) {
			throw new Error(`Nem támogatott kép MIME típus: ${String(raw.mime)}`);
		}
		const out: StudyClipBlock = {
			kind: "image",
			imageId,
			mime: raw.mime as CourseAssetMime,
		};
		if (typeof raw.width === "number" && Number.isFinite(raw.width) && raw.width > 0) {
			out.width = Math.round(raw.width);
		}
		if (typeof raw.height === "number" && Number.isFinite(raw.height) && raw.height > 0) {
			out.height = Math.round(raw.height);
		}
		const alt = sanitizeClipAlt(raw.alt);
		if (alt) out.alt = alt;
		return out;
	}
	throw new Error(`Ismeretlen study clip blokk típus: ${String(raw.kind)}`);
}

function validateStudyClip(raw: unknown): StudyClip {
	if (!isPlainObject(raw)) {
		throw new Error("Érvénytelen study clip rekord.");
	}
	const id = typeof raw.id === "string" ? raw.id.trim() : "";
	const courseId = typeof raw.courseId === "string" ? raw.courseId.trim() : "";
	const topicId = typeof raw.topicId === "string" ? raw.topicId.trim() : "";
	const createdAt = typeof raw.createdAt === "string" ? raw.createdAt.trim() : "";
	const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt.trim() : "";
	if (!id || !courseId || !topicId || !createdAt || !updatedAt) {
		throw new Error("Hiányzó kötelező study clip mező (id/courseId/topicId/createdAt/updatedAt).");
	}
	if (!Array.isArray(raw.blocks) || raw.blocks.length === 0 || raw.blocks.length > MAX_CLIP_BLOCKS) {
		throw new Error(`A mentés blokkjainak száma 1..${MAX_CLIP_BLOCKS} között kell legyen.`);
	}

	let totalChars = 0;
	let imageCount = 0;
	const blocks: StudyClipBlock[] = [];
	for (const b of raw.blocks) {
		const validated = validateStudyClipBlock(b);
		if (validated.kind === "markdown") {
			totalChars += validated.markdown.length;
		} else {
			imageCount += 1;
		}
		blocks.push(validated);
	}
	if (totalChars > MAX_CLIP_TOTAL_CHARS) {
		throw new Error(`A mentés összes szövege meghaladja a(z) ${MAX_CLIP_TOTAL_CHARS} karakteres korlátot.`);
	}
	if (imageCount > MAX_CLIP_IMAGES_PER_CLIP) {
		throw new Error(`Egy mentés legfeljebb ${MAX_CLIP_IMAGES_PER_CLIP} képet tartalmazhat.`);
	}

	const rawSearch = typeof raw.searchText === "string" ? raw.searchText.trim() : "";
	const searchText =
		rawSearch.length > 0
			? rawSearch.slice(0, MAX_CLIP_SEARCH_TEXT_CHARS)
			: buildClipSearchText(blocks);

	const clip: StudyClip = {
		id,
		courseId,
		topicId,
		blocks,
		searchText,
		createdAt,
		updatedAt,
	};
	if (typeof raw.sourceChatId === "string" && raw.sourceChatId.trim()) {
		clip.sourceChatId = raw.sourceChatId.trim();
	}
	if (typeof raw.sourceMessageId === "string" && raw.sourceMessageId.trim()) {
		clip.sourceMessageId = raw.sourceMessageId.trim();
	}
	return clip;
}

export function validateStudyClipsState(raw: unknown): StudyClipsState {
	if (!isPlainObject(raw)) {
		throw new Error("A study-clips.json gyökere objektum kell legyen.");
	}
	if (raw.version !== STUDY_CLIPS_VERSION) {
		throw new Error(`Nem támogatott study-clips verzió: ${String(raw.version)}`);
	}
	const revision =
		typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 0
			? raw.revision
			: null;
	if (revision === null) {
		throw new Error("Érvénytelen study-clips revision érték.");
	}
	if (!Array.isArray(raw.clips)) {
		throw new Error("A study-clips.json clips mezője tömb kell legyen.");
	}
	if (raw.clips.length > MAX_STUDY_CLIPS_TOTAL) {
		throw new Error(`A mentések száma meghaladja a korlátot (${MAX_STUDY_CLIPS_TOTAL}).`);
	}

	const seenIds = new Set<string>();
	const countByTopic = new Map<string, number>();
	const clips: StudyClip[] = [];
	for (const item of raw.clips) {
		const clip = validateStudyClip(item);
		if (seenIds.has(clip.id)) {
			throw new Error(`Duplikált study clip azonosító: ${clip.id}`);
		}
		seenIds.add(clip.id);
		const topicCount = (countByTopic.get(clip.topicId) ?? 0) + 1;
		if (topicCount > MAX_STUDY_CLIPS_PER_TOPIC) {
			throw new Error(`Egy tételhez legfeljebb ${MAX_STUDY_CLIPS_PER_TOPIC} mentés tartozhat.`);
		}
		countByTopic.set(clip.topicId, topicCount);
		clips.push(clip);
	}

	return {
		version: STUDY_CLIPS_VERSION,
		revision,
		clips,
	};
}

export function validateStudyClipsForSave(state: StudyClipsState): {
	validated: StudyClipsState;
	serialized: string;
} {
	const validated = validateStudyClipsState(state);
	assertNoForbiddenKeys(validated);
	const serialized = JSON.stringify(validated, null, "\t") + "\n";
	if (Buffer.byteLength(serialized, "utf8") > MAX_STUDY_CLIPS_JSON_BYTES) {
		throw new Error("A study-clips.json meghaladja a 8 MiB méretkorlátot.");
	}
	return { validated, serialized };
}

export function summarizeStudyClips(state: StudyClipsState): StudyClipsSummary {
	const countByCourse: Record<string, number> = {};
	const countByTopic: Record<string, number> = {};
	for (const clip of state.clips) {
		countByCourse[clip.courseId] = (countByCourse[clip.courseId] ?? 0) + 1;
		countByTopic[clip.topicId] = (countByTopic[clip.topicId] ?? 0) + 1;
	}
	return {
		totalClips: state.clips.length,
		countByCourse,
		countByTopic,
	};
}

export function collectOrphanedImageIds(
	removedClips: readonly StudyClip[],
	remainingClips: readonly StudyClip[],
): string[] {
	const referenced = new Set<string>();
	for (const clip of remainingClips) {
		for (const block of clip.blocks) {
			if (block.kind === "image") referenced.add(block.imageId);
		}
	}
	const orphans = new Set<string>();
	for (const clip of removedClips) {
		for (const block of clip.blocks) {
			if (block.kind === "image" && !referenced.has(block.imageId)) {
				orphans.add(block.imageId);
			}
		}
	}
	return [...orphans];
}

export function pruneStudyClipsForDeletedCourse(
	state: StudyClipsState,
	courseId: string,
): { nextState: StudyClipsState; orphanedImageIds: string[] } {
	const removed: StudyClip[] = [];
	const remaining: StudyClip[] = [];
	for (const clip of state.clips) {
		if (clip.courseId === courseId) removed.push(clip);
		else remaining.push(clip);
	}
	if (removed.length === 0) {
		return { nextState: state, orphanedImageIds: [] };
	}
	return {
		nextState: {
			version: STUDY_CLIPS_VERSION,
			revision: state.revision + 1,
			clips: remaining,
		},
		orphanedImageIds: collectOrphanedImageIds(removed, remaining),
	};
}

export function pruneStudyClipsForDeletedTopic(
	state: StudyClipsState,
	topicId: string,
): { nextState: StudyClipsState; orphanedImageIds: string[] } {
	const removed: StudyClip[] = [];
	const remaining: StudyClip[] = [];
	for (const clip of state.clips) {
		if (clip.topicId === topicId) removed.push(clip);
		else remaining.push(clip);
	}
	if (removed.length === 0) {
		return { nextState: state, orphanedImageIds: [] };
	}
	return {
		nextState: {
			version: STUDY_CLIPS_VERSION,
			revision: state.revision + 1,
			clips: remaining,
		},
		orphanedImageIds: collectOrphanedImageIds(removed, remaining),
	};
}

export function wrapMermaidFence(source: string): string {
	const clean = source.replace(/\r\n?/g, "\n").trim();
	let maxBackticks = 0;
	const re = /`+/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(clean)) !== null) {
		if (m[0].length > maxBackticks) maxBackticks = m[0].length;
	}
	const fence = "`".repeat(Math.max(3, maxBackticks + 1));
	return `${fence}mermaid\n${clean}\n${fence}`;
}

export function extractMermaidBlocksFromMarkdown(markdown: string): string[] {
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const out: string[] = [];
	let inFence = false;
	let fenceChar = "";
	let fenceLen = 0;
	let isMermaid = false;
	let bodyLines: string[] = [];

	for (const line of lines) {
		if (!inFence) {
			const openMatch = /^[ \t]{0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
			if (openMatch) {
				const marker = openMatch[1]!;
				const info = openMatch[2]!.trim();
				// Backtick fences cannot contain backticks in info string
				if (marker[0] === "`" && info.includes("`")) {
					continue;
				}
				inFence = true;
				fenceChar = marker[0]!;
				fenceLen = marker.length;
				const lang = info.split(/\s+/)[0]?.toLowerCase() ?? "";
				isMermaid = lang === "mermaid";
				bodyLines = [];
			}
		} else {
			const closeMatch = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
			if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
				if (isMermaid) {
					const content = bodyLines.join("\n").trim();
					if (content) out.push(content);
				}
				inFence = false;
				isMermaid = false;
				bodyLines = [];
			} else if (isMermaid) {
				bodyLines.push(line);
			}
		}
	}

	// Unclosed mermaid fence at end of message
	if (inFence && isMermaid) {
		const content = bodyLines.join("\n").trim();
		if (content) out.push(content);
	}
	return out;
}

function readSendToUserMessage(block: unknown): string | undefined {
	if (!block || typeof block !== "object") return undefined;
	const call = block as { type?: unknown; name?: unknown; arguments?: unknown };
	if (call.type !== "toolCall" || call.name !== SEND_TO_USER_TOOL) return undefined;
	if (!call.arguments || typeof call.arguments !== "object") return undefined;
	const msg = (call.arguments as { message?: unknown }).message;
	return typeof msg === "string" && msg.trim().length > 0 ? msg : undefined;
}

function hasPluginQuestionAnnotation(message: Record<string, unknown>, contentIndex: number): boolean {
	const annotations = message.pluginQuestionAnnotations ?? message.lhPluginQuestions;
	if (!annotations || typeof annotations !== "object") return false;
	if (Array.isArray(annotations)) {
		return annotations.some(
			(a) =>
				a &&
				typeof a === "object" &&
				(a as { contentIndex?: unknown }).contentIndex === contentIndex &&
				(a as { status?: unknown }).status !== "absent",
		);
	}
	const entry = (annotations as Record<string, unknown>)[String(contentIndex)];
	return Boolean(entry && typeof entry === "object" && (entry as { status?: unknown }).status !== "absent");
}

/**
 * A host `projectView` (`src/core/view.ts`) pontos szemantikáját követő Mermaid-feloldó:
 * - `getSession` hívás `try/catch`-ben (érvénytelen ID vagy sérült/hiányzó chat -> `[]`).
 * - `thinking` blokkok szigorúan kihagyva.
 * - Sikeres (nem hibás, nem megszakított) `send_to_user` `arguments.message` szövegek és
 *   nem-restated `text` blokkok pontos megjelenítési sorrendben gyűjtve.
 */
export function resolveMermaidBlocksFromSession(
	getSession: (chatId: string) => ChatRecord | null,
	chatId: string,
	sourceMessageId: string,
): string[] {
	if (!chatId || !sourceMessageId) return [];
	let session: ChatRecord | null = null;
	try {
		session = getSession(chatId);
	} catch {
		return [];
	}
	if (!session || !Array.isArray((session as { messages?: unknown }).messages)) {
		return [];
	}

	const messages = (session as { messages: Array<Record<string, unknown>> }).messages;

	// 1. Összegyűjtjük a hibás send_to_user hívásokat
	const outputErrors = new Set<string>();
	for (const m of messages) {
		if (
			m &&
			m.role === "toolResult" &&
			m.toolName === SEND_TO_USER_TOOL &&
			m.isError === true &&
			typeof m.toolCallId === "string"
		) {
			outputErrors.add(m.toolCallId);
		}
	}

	// 2. restatementsAfterOutput (projectView logika tükörképe)
	const restated = new Set<string>();
	let delivered = false;
	for (const m of messages) {
		if (!m || typeof m !== "object") continue;
		if (m.role === "toolResult") continue;
		if (m.role !== "assistant") {
			delivered = false;
			continue;
		}
		const content = Array.isArray(m.content) ? (m.content as Array<Record<string, unknown>>) : [];
		const calls: Array<{ block: Record<string, unknown>; contentIndex: number }> = [];
		for (let i = 0; i < content.length; i += 1) {
			const b = content[i];
			if (b && typeof b === "object" && b.type === "toolCall") {
				calls.push({ block: b, contentIndex: i });
			}
		}
		const hasVisibleText = content.some(
			(b) => b && typeof b === "object" && b.type === "text" && typeof b.text === "string" && b.text.trim().length > 0,
		);
		if (delivered && calls.length === 0 && hasVisibleText && typeof m.id === "string") {
			restated.add(m.id);
		}
		const settled = m.stopReason !== "error" && m.stopReason !== "aborted";
		const asks = calls.some(
			({ block, contentIndex }) =>
				(typeof block.name === "string" && QUESTION_TOOL_NAMES.has(block.name)) ||
				hasPluginQuestionAnnotation(m, contentIndex),
		);
		delivered =
			settled &&
			!asks &&
			calls.some(
				({ block }) =>
					readSendToUserMessage(block) !== undefined &&
					(typeof block.id !== "string" || !outputErrors.has(block.id)),
			);
	}

	// 3. Megkeressük a sourceMessageId üzenetet és projectView sorrendben kigyűjtjük a megjelenített prózát
	const target = messages.find((m) => m && m.id === sourceMessageId);
	if (!target) return [];

	const visibleParts: string[] = [];
	if (target.role === "user") {
		if (typeof target.content === "string" && target.content.trim()) {
			visibleParts.push(target.content);
		} else if (Array.isArray(target.content)) {
			for (const b of target.content as Array<Record<string, unknown>>) {
				if (b && typeof b === "object" && b.type === "text" && typeof b.text === "string" && b.text.trim()) {
					visibleParts.push(b.text);
				}
			}
		}
	} else if (target.role === "assistant" && Array.isArray(target.content)) {
		const isRestated = typeof target.id === "string" && restated.has(target.id);
		const failedGeneration = target.stopReason === "error" || target.stopReason === "aborted";
		for (const b of target.content as Array<Record<string, unknown>>) {
			if (!b || typeof b !== "object") continue;
			if (b.type === "thinking") continue;
			if (b.type === "text") {
				if (!isRestated && typeof b.text === "string" && b.text.trim()) {
					visibleParts.push(b.text);
				}
			} else if (b.type === "toolCall" && b.name === SEND_TO_USER_TOOL) {
				if (failedGeneration) continue;
				if (typeof b.id === "string" && outputErrors.has(b.id)) continue;
				const msg = readSendToUserMessage(b);
				if (msg !== undefined) {
					visibleParts.push(msg);
				}
			}
		}
	}

	const mermaids: string[] = [];
	for (const part of visibleParts) {
		mermaids.push(...extractMermaidBlocksFromMarkdown(part));
	}
	return mermaids;
}

export interface StudyClipsLoadResult {
	state: StudyClipsState;
	recoveryWarning: RecoveryWarning | null;
}

export type StudyClipsReloadResult =
	| { changed: false }
	| { changed: true; result: StudyClipsLoadResult }
	| { changed: true; error: string };

export interface SavedClipImageInfo {
	imageId: string;
	mime: CourseAssetMime;
	ext: string;
	byteLength: number;
}

/**
 * Izolált sidecar tároló `study-clips.json` + `.bak` + `clip-images/<imageId>.<ext>` fájlokhoz.
 * Atomi írás, symlink- és realpath-containment védelem, `version > 1` fail-closed.
 */
export class StudyClipStore {
	readonly dataDirectory: string;
	readonly filePath: string;
	readonly backupPath: string;
	readonly imagesDir: string;
	private lastFingerprint: FileFingerprint | null = null;

	constructor(dataDirectory: string) {
		this.dataDirectory = path.resolve(dataDirectory);
		this.filePath = path.join(this.dataDirectory, STUDY_CLIPS_FILENAME);
		this.backupPath = path.join(this.dataDirectory, STUDY_CLIPS_BACKUP_FILENAME);
		this.imagesDir = path.join(this.dataDirectory, CLIP_IMAGES_DIRNAME);
	}

	getLastFingerprint(): FileFingerprint | null {
		return this.lastFingerprint ? { ...this.lastFingerprint } : null;
	}

	hasExternalDiskChange(): boolean {
		if (!this.lastFingerprint) return false;
		try {
			const current = computeFileFingerprint(this.dataDirectory, this.filePath, MAX_STUDY_CLIPS_JSON_BYTES);
			return !fingerprintsEqual(this.lastFingerprint, current);
		} catch {
			return true;
		}
	}

	reloadIfChangedOnDisk(): StudyClipsReloadResult {
		let stat: fs.Stats | undefined;
		let rawBuf: Buffer;
		let nextFp: FileFingerprint;
		try {
			assertNotSymlinkDirectory(this.dataDirectory);
			assertSafeChildFile(this.dataDirectory, this.filePath);
			stat = fs.lstatSync(this.filePath, { throwIfNoEntry: false });
			if (!stat) {
				if (!this.lastFingerprint || !this.lastFingerprint.exists) {
					return { changed: false };
				}
				return {
					changed: true,
					error: "A study-clips.json fájl külsőleg törölve lett a lemezről.",
				};
			}
			if (stat.size > MAX_STUDY_CLIPS_JSON_BYTES) {
				return {
					changed: true,
					error: "A study-clips.json meghaladja a 8 MiB méretkorlátot.",
				};
			}
			rawBuf = fs.readFileSync(this.filePath);
			nextFp = fingerprintFromBuffer(rawBuf, stat.mtimeMs);
		} catch (error) {
			if (isTransientIoError(error)) {
				return {
					changed: true,
					error:
						error instanceof Error
							? `Átmeneti lemezolvasási hiba (study-clips.json): ${error.message}`
							: "Átmeneti lemezolvasási hiba (study-clips.json).",
				};
			}
			throw error;
		}

		if (this.lastFingerprint && fingerprintsEqual(this.lastFingerprint, nextFp)) {
			return { changed: false };
		}

		const rawText = rawBuf.toString("utf8");
		let parsed: unknown;
		try {
			parsed = JSON.parse(rawText);
		} catch (error) {
			return {
				changed: true,
				error: error instanceof Error ? `Hibás JSON: ${error.message}` : "Hibás JSON szintaxis.",
			};
		}

		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const rawVersion = (parsed as Record<string, unknown>).version;
			if (typeof rawVersion === "number" && rawVersion > STUDY_CLIPS_VERSION) {
				return {
					changed: true,
					error: `A hasznos részek adatfájl újabb verziójú (version: ${String(rawVersion)}), mint amit ez a plugin támogat (v1).`,
				};
			}
		}

		try {
			assertNoForbiddenKeys(parsed);
			const state = validateStudyClipsState(parsed);
			this.lastFingerprint = nextFp;
			return {
				changed: true,
				result: { state, recoveryWarning: null },
			};
		} catch (error) {
			return {
				changed: true,
				error: error instanceof Error ? error.message : "Érvénytelen v1 study-clips adatstruktúra.",
			};
		}
	}

	load(): StudyClipsLoadResult {
		assertNotSymlinkDirectory(this.dataDirectory);
		assertSafeChildFile(this.dataDirectory, this.filePath);

		const stat = fs.lstatSync(this.filePath, { throwIfNoEntry: false });
		if (!stat) {
			this.lastFingerprint = missingFileFingerprint();
			return { state: createEmptyStudyClipsState(), recoveryWarning: null };
		}
		if (stat.size > MAX_STUDY_CLIPS_JSON_BYTES) {
			return this.recoverCorruptFile("A study-clips.json meghaladja a 8 MiB méretkorlátot.");
		}

		const rawBuf = fs.readFileSync(this.filePath);
		const rawText = rawBuf.toString("utf8");
		let parsed: unknown;
		try {
			parsed = JSON.parse(rawText);
		} catch (error) {
			return this.recoverCorruptFile(
				error instanceof Error ? `Hibás JSON: ${error.message}` : "Hibás JSON szintaxis.",
			);
		}

		// version > 1 -> fail-closed throw, 0 írás és 0 átnevezés!
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const rawVersion = (parsed as Record<string, unknown>).version;
			if (typeof rawVersion === "number" && rawVersion > STUDY_CLIPS_VERSION) {
				throw new Error(
					`A hasznos részek adatfájl újabb verziójú (version: ${String(rawVersion)}), mint amit ez a plugin támogat (v1).`,
				);
			}
		}

		try {
			assertNoForbiddenKeys(parsed);
			const state = validateStudyClipsState(parsed);
			this.lastFingerprint = fingerprintFromBuffer(rawBuf, stat.mtimeMs);
			return { state, recoveryWarning: null };
		} catch (error) {
			return this.recoverCorruptFile(
				error instanceof Error ? error.message : "Érvénytelen v1 study-clips adatstruktúra.",
			);
		}
	}

	private tryLoadLastKnownGoodBackup(): StudyClipsState | null {
		assertSafeChildFile(this.dataDirectory, this.backupPath);
		const bakStat = fs.lstatSync(this.backupPath, { throwIfNoEntry: false });
		if (!bakStat || bakStat.size > MAX_STUDY_CLIPS_JSON_BYTES) return null;

		const rawBak = fs.readFileSync(this.backupPath, "utf8");
		let parsed: unknown;
		try {
			parsed = JSON.parse(rawBak);
		} catch {
			return null;
		}
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const rawVersion = (parsed as Record<string, unknown>).version;
			if (typeof rawVersion === "number" && rawVersion > STUDY_CLIPS_VERSION) {
				throw new Error(
					`A hasznos részek .bak fájl újabb verziójú (version: ${String(rawVersion)}), mint amit ez a plugin támogat (v1).`,
				);
			}
		}
		try {
			assertNoForbiddenKeys(parsed);
			return validateStudyClipsState(parsed);
		} catch {
			return null;
		}
	}

	private recoverCorruptFile(reason: string): StudyClipsLoadResult {
		const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
		const shortId = randomUUID().slice(0, 8);
		const corruptName = `study-clips.corrupt-${timestamp}-${shortId}.json`;
		const corruptPath = path.join(this.dataDirectory, corruptName);

		assertSafeChildFile(this.dataDirectory, this.filePath);
		assertSafeChildFile(this.dataDirectory, corruptPath);
		renameWithRetrySync(this.filePath, corruptPath);

		const restored = this.tryLoadLastKnownGoodBackup();
		if (restored) {
			this.save(restored);
			return {
				state: restored,
				recoveryWarning: {
					corruptBackupFile: corruptName,
					reason: `${reason} (Visszaállítva a hasznos részek .bak másolatából.)`,
					recoveredAt: new Date().toISOString(),
				},
			};
		}

		const fresh = createEmptyStudyClipsState();
		this.save(fresh);
		return {
			state: fresh,
			recoveryWarning: {
				corruptBackupFile: corruptName,
				reason,
				recoveredAt: new Date().toISOString(),
			},
		};
	}

	save(state: StudyClipsState): void {
		const { serialized } = validateStudyClipsForSave(state);

		assertNotSymlinkDirectory(this.dataDirectory);
		fs.mkdirSync(this.dataDirectory, { recursive: true });
		assertNotSymlinkDirectory(this.dataDirectory);
		assertSafeChildFile(this.dataDirectory, this.filePath);
		assertSafeChildFile(this.dataDirectory, this.backupPath);

		const existingStat = fs.lstatSync(this.filePath, { throwIfNoEntry: false });
		if (existingStat && existingStat.size <= MAX_STUDY_CLIPS_JSON_BYTES) {
			try {
				const prevRaw = fs.readFileSync(this.filePath, "utf8");
				const prevParsed = JSON.parse(prevRaw);
				assertNoForbiddenKeys(prevParsed);
				validateStudyClipsState(prevParsed);
				writeFileAtomicSync(this.dataDirectory, this.backupPath, prevRaw);
			} catch {
				// Sérült főfájllal ne írjuk felül a jó .bak-ot
			}
		}

		writeFileAtomicSync(this.dataDirectory, this.filePath, serialized);
		const savedStat = fs.lstatSync(this.filePath, { throwIfNoEntry: false });
		this.lastFingerprint = fingerprintFromBuffer(Buffer.from(serialized, "utf8"), savedStat?.mtimeMs ?? Date.now());
		writeFileAtomicSync(this.dataDirectory, this.backupPath, serialized);
	}

	private ensureSafeImagesDir(): void {
		assertNotSymlinkDirectory(this.dataDirectory);
		fs.mkdirSync(this.dataDirectory, { recursive: true });
		assertNotSymlinkDirectory(this.dataDirectory);
		assertNotSymlinkDirectory(this.imagesDir);
		fs.mkdirSync(this.imagesDir, { recursive: true });
		assertNotSymlinkDirectory(this.imagesDir);
		assertRealpathWithin(this.dataDirectory, this.imagesDir);
	}

	saveImage(dataBase64: string): SavedClipImageInfo {
		const buf = decodeBase64Strict(dataBase64, MAX_CLIP_IMAGE_BYTES, "clip kép");
		const mime = detectImageMimeFromBuffer(buf);
		if (!mime) {
			throw new Error("Nem támogatott képtípus (kizárólag valós PNG, JPEG, WEBP vagy GIF engedélyezett).");
		}
		const ext = MIME_TO_EXT[mime];
		const imageId = randomUUID();
		this.ensureSafeImagesDir();

		const targetPath = path.join(this.imagesDir, `${imageId}${ext}`);
		assertSafeChildFile(this.imagesDir, targetPath);
		assertRealpathWithin(this.imagesDir, targetPath);

		const tmpPath = path.join(this.imagesDir, `.${imageId}${ext}.${randomUUID().slice(0, 8)}.tmp`);
		assertSafeChildFile(this.imagesDir, tmpPath);
		try {
			const fd = fs.openSync(tmpPath, "wx", 0o600);
			try {
				fs.writeFileSync(fd, buf);
				fs.fsyncSync(fd);
			} finally {
				fs.closeSync(fd);
			}
			renameWithRetrySync(tmpPath, targetPath);
		} catch (err) {
			try {
				fs.rmSync(tmpPath, { force: true });
			} catch {
				// ignore
			}
			throw err;
		}
		return { imageId, mime, ext, byteLength: buf.length };
	}

	readImage(imageIdRaw: string, expectedMime?: CourseAssetMime): { imageId: string; mime: CourseAssetMime; base64: string } {
		const imageId = validateClipImageId(imageIdRaw);
		assertNotSymlinkDirectory(this.dataDirectory);
		const dirStat = fs.lstatSync(this.imagesDir, { throwIfNoEntry: false });
		if (!dirStat) {
			throw new Error(`A kért kép nem található: ${imageId}`);
		}
		if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
			throw new Error("Symlink vagy nem-könyvtár clip-images gyökér elutasítva.");
		}
		assertRealpathWithin(this.dataDirectory, this.imagesDir);

		const candidates = expectedMime
			? [{ ext: MIME_TO_EXT[expectedMime], mime: expectedMime }]
			: ALLOWED_IMAGE_EXTS;

		for (const cand of candidates) {
			const candidatePath = path.join(this.imagesDir, `${imageId}${cand.ext}`);
			assertSafeChildFile(this.imagesDir, candidatePath);
			const st = fs.lstatSync(candidatePath, { throwIfNoEntry: false });
			if (!st) continue;
			if (st.isSymbolicLink() || !st.isFile()) {
				throw new Error(`Nem biztonságos képfájl elutasítva: ${imageId}`);
			}
			assertRealpathWithin(this.imagesDir, candidatePath);
			if (st.size > MAX_CLIP_IMAGE_BYTES) {
				throw new Error("A képfájl meghaladja az 5 MiB korlátot.");
			}
			const buf = fs.readFileSync(candidatePath);
			const detected = detectImageMimeFromBuffer(buf);
			if (!detected) {
				throw new Error(`Sérült vagy nem támogatott képfájl: ${imageId}`);
			}
			return {
				imageId,
				mime: detected,
				base64: buf.toString("base64"),
			};
		}

		throw new Error(`A kért kép nem található: ${imageId}`);
	}

	deleteImageFiles(imageIds: readonly string[]): void {
		if (imageIds.length === 0) return;
		assertNotSymlinkDirectory(this.dataDirectory);
		const dirStat = fs.lstatSync(this.imagesDir, { throwIfNoEntry: false });
		if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;
		assertRealpathWithin(this.dataDirectory, this.imagesDir);

		for (const rawId of imageIds) {
			let imageId: string;
			try {
				imageId = validateClipImageId(rawId);
			} catch {
				continue;
			}
			for (const cand of ALLOWED_IMAGE_EXTS) {
				const candidatePath = path.join(this.imagesDir, `${imageId}${cand.ext}`);
				try {
					assertSafeChildFile(this.imagesDir, candidatePath);
					const st = fs.lstatSync(candidatePath, { throwIfNoEntry: false });
					if (!st || st.isSymbolicLink() || !st.isFile()) continue;
					assertRealpathWithin(this.imagesDir, candidatePath);
					fs.rmSync(candidatePath, { force: true });
				} catch {
					// best-effort cleanup on safe paths
				}
			}
		}
	}
}
