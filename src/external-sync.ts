import * as fs from "node:fs";
import * as path from "node:path";
import { studyDay } from "./fsrs-practice.ts";
import { diffCalendarDays } from "./planner.ts";
import {
	aggregateDailyRatings,
	classifyProblemDigest,
	requiredProvenTargetCount,
	type AggregatedDailyPractice,
	type PracticeProblemDigest,
} from "./practice-extractor.ts";
import { assertNoForbiddenKeys, isPlainObject } from "./store.ts";
import {
	DEFAULT_DAY_START_HOUR,
	PRE_EXAM_MISTAKE_WINDOW_DAYS,
	type Course,
	type CourseMockMistakeWindow,
	type SavedMistakeInput,
	type SyncedLearningPathError,
	type SyncedLearningPathModule,
	type SyncedLearningPathNode,
} from "./types.ts";

const MAX_EXTERNAL_FILE_BYTES = 5 * 1024 * 1024;
const MAX_LEARNING_PATH_FILES = 100;
const RETRYABLE_READ_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
const READ_RETRY_DELAYS_MS = [30, 90] as const;

export interface RawSyncedLearningPath {
	id: string;
	title: string;
	goal: string;
	revision: number;
	modules: SyncedLearningPathModule[];
}

export interface ParsedMistrackerEntry {
	id: string;
	status: "saved";
	chatId: string | null;
	toolCallId?: string | null;
	subject: string;
	concept: string;
	cause: string;
	whyHappened: string;
	howToAvoid: string;
	createdAt: string;
}

export interface LearningPathReadResult {
	status: "ok" | "unavailable" | "partial";
	paths: RawSyncedLearningPath[];
	warnings: string[];
}

export interface MistrackerReadResult {
	status: "ok" | "unavailable" | "error";
	entries: ParsedMistrackerEntry[];
	warnings: string[];
}

interface CachedFileEntry<T> {
	mtimeMs: number;
	size: number;
	value: T;
}

function sleepSync(delayMs: number): void {
	if (delayMs <= 0) return;
	try {
		const sab = new SharedArrayBuffer(4);
		Atomics.wait(new Int32Array(sab), 0, 0, delayMs);
	} catch {
		const deadline = Date.now() + delayMs;
		while (Date.now() < deadline) {
			// rövid szinkron backoff fallback
		}
	}
}

function isInsideRoot(realRoot: string, realTarget: string): boolean {
	const rel = path.relative(realRoot, realTarget);
	return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

type SafePathOutcome =
	| { ok: true; fullPath: string; stat: fs.Stats }
	| { ok: false; reason: "enoent" | "symlink" | "type_mismatch" | "escape" | "error" };

/** Szegmensenkénti lstatSync (symlink-elutasítás) + realpathSync gyökér-ellenőrzés. */
function resolveSafeSegments(
	rootDir: string,
	segments: readonly string[],
	expectedKind: "directory" | "file",
): SafePathOutcome {
	try {
		const absRoot = path.resolve(rootDir);
		const rootStat = fs.lstatSync(absRoot, { throwIfNoEntry: false });
		if (!rootStat) return { ok: false, reason: "enoent" };
		if (rootStat.isSymbolicLink()) return { ok: false, reason: "symlink" };
		if (!rootStat.isDirectory()) return { ok: false, reason: "type_mismatch" };
		const realRoot = fs.realpathSync(absRoot);

		let current = absRoot;
		for (let i = 0; i < segments.length; i += 1) {
			const seg = segments[i]!;
			if (!seg || seg === "." || seg === ".." || seg.includes("/") || seg.includes("\\")) {
				return { ok: false, reason: "escape" };
			}
			current = path.join(current, seg);
			const st = fs.lstatSync(current, { throwIfNoEntry: false });
			if (!st) return { ok: false, reason: "enoent" };
			if (st.isSymbolicLink()) return { ok: false, reason: "symlink" };
			const isLast = i === segments.length - 1;
			if (!isLast || expectedKind === "directory") {
				if (!st.isDirectory()) return { ok: false, reason: "type_mismatch" };
			} else if (!st.isFile()) {
				return { ok: false, reason: "type_mismatch" };
			}
			if (isLast) {
				const realTarget = fs.realpathSync(current);
				if (!isInsideRoot(realRoot, realTarget)) {
					return { ok: false, reason: "escape" };
				}
				return { ok: true, fullPath: current, stat: st };
			}
		}

		return { ok: true, fullPath: absRoot, stat: rootStat };
	} catch {
		return { ok: false, reason: "error" };
	}
}

function readTextWithRetry(filePath: string): string {
	for (let attempt = 0; ; attempt += 1) {
		try {
			return fs.readFileSync(filePath, "utf8");
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | null)?.code;
			if (code && RETRYABLE_READ_CODES.has(code) && attempt < READ_RETRY_DELAYS_MS.length) {
				sleepSync(READ_RETRY_DELAYS_MS[attempt]!);
				continue;
			}
			throw error;
		}
	}
}

function parseSourceAnchor(raw: unknown): string | null {
	if (typeof raw === "string") {
		const trimmed = raw.trim();
		return trimmed || null;
	}
	if (isPlainObject(raw)) {
		const parts = [raw.reference, raw.chapter, raw.section, raw.pages]
			.map((v) => (typeof v === "string" ? v.trim() : ""))
			.filter(Boolean);
		return parts.length > 0 ? parts.join(" · ") : null;
	}
	return null;
}

function parseNodeErrors(rawErrors: unknown, nodeId: string, nodeTitle: string): SyncedLearningPathError[] {
	const activeErrors: SyncedLearningPathError[] = [];
	if (!Array.isArray(rawErrors)) return activeErrors;
	for (const errRaw of rawErrors) {
		if (!isPlainObject(errRaw)) continue;
		if (errRaw.resolved === true) continue;
		const category = typeof errRaw.category === "string" ? errRaw.category.trim() : "";
		const legacyCause = typeof errRaw.cause === "string" ? errRaw.cause.trim() : "";
		const summary = typeof errRaw.summary === "string" ? errRaw.summary.trim() : "";
		const legacyDesc = typeof errRaw.description === "string" ? errRaw.description.trim() : "";
		const concept = typeof errRaw.concept === "string" && errRaw.concept.trim() ? errRaw.concept.trim() : nodeTitle;
		activeErrors.push({
			id: typeof errRaw.id === "string" && errRaw.id ? errRaw.id : `${nodeId}_err_${activeErrors.length}`,
			concept,
			description: summary || legacyDesc,
			cause: category || legacyCause || "Misconception",
			resolved: false,
		});
	}
	return activeErrors;
}

function parseLearningPathFile(rawText: string, fileName: string): { path: RawSyncedLearningPath | null; warning: string | null } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch {
		return { path: null, warning: `Sérült JSON a learning-path fájlban (${fileName}).` };
	}
	try {
		assertNoForbiddenKeys(parsed);
	} catch {
		return { path: null, warning: `Tiltott kulcs a learning-path fájlban (${fileName}).` };
	}
	if (!isPlainObject(parsed)) {
		return { path: null, warning: `Érvénytelen learning-path formátum (${fileName}).` };
	}
	// Companion API v1 séma-védelem: kizárólag schemaVersion === 1!
	if (parsed.schemaVersion !== 1) {
		return {
			path: null,
			warning: `Nem támogatott learning-path schemaVersion (${String(parsed.schemaVersion)}) itt: ${fileName} (status: incompatible).`,
		};
	}

	const pathObj = parsed.path;
	if (!isPlainObject(pathObj) || typeof pathObj.id !== "string" || !pathObj.id.trim() || typeof pathObj.title !== "string") {
		return { path: null, warning: `Hiányos path objektum a learning-path fájlban (${fileName}).` };
	}

	const rawModules = Array.isArray(pathObj.modules) ? pathObj.modules : [];
	const modules: SyncedLearningPathModule[] = [];
	for (const modRaw of rawModules) {
		if (!isPlainObject(modRaw) || typeof modRaw.id !== "string" || typeof modRaw.title !== "string") continue;
		const rawNodes = Array.isArray(modRaw.nodes) ? modRaw.nodes : [];
		const nodes: SyncedLearningPathNode[] = [];

		for (const nodeRaw of rawNodes) {
			if (!isPlainObject(nodeRaw) || typeof nodeRaw.id !== "string" || typeof nodeRaw.title !== "string") continue;

			const childSessions: Array<{ chatId: string; kind: "teaching" | "practice" }> = [];
			if (Array.isArray(nodeRaw.childSessions)) {
				for (const cs of nodeRaw.childSessions) {
					if (!isPlainObject(cs)) continue;
					const chatId =
						typeof cs.chatId === "string" && cs.chatId.trim()
							? cs.chatId.trim()
							: typeof cs.id === "string" && cs.id.trim()
								? cs.id.trim()
								: "";
					if (!chatId) continue;
					// R2 Plan Arbiter kritikus pont: teaching | teach -> "teaching", practice -> "practice"
					const rawKind = typeof cs.kind === "string" ? cs.kind : "teaching";
					const normalizedKind: "teaching" | "practice" = rawKind === "practice" ? "practice" : "teaching";
					childSessions.push({ chatId, kind: normalizedKind });
				}
			}

			// Kizárólag feloldatlan (!err.resolved) node.errors[] számít aktívnak (summary/category + fallback)!
			const activeErrors = parseNodeErrors(nodeRaw.errors, nodeRaw.id, nodeRaw.title);

			const interleavesNodeIds = Array.isArray(nodeRaw.interleavesNodeIds)
				? nodeRaw.interleavesNodeIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
				: [];

			nodes.push({
				id: nodeRaw.id,
				type: typeof nodeRaw.type === "string" ? nodeRaw.type : "concept",
				title: nodeRaw.title.trim() || nodeRaw.id,
				goal: typeof nodeRaw.goal === "string" ? nodeRaw.goal : "",
				sourceAnchor: parseSourceAnchor(nodeRaw.sourceAnchor),
				interleavesNodeIds,
				progression: typeof nodeRaw.progression === "string" ? nodeRaw.progression : "unstarted",
				childSessions,
				activeErrors,
			});
		}

		modules.push({
			id: modRaw.id,
			title: modRaw.title.trim() || modRaw.id,
			nodes,
		});
	}

	return {
		path: {
			id: pathObj.id.trim(),
			title: pathObj.title.trim() || pathObj.id.trim(),
			goal: typeof pathObj.goal === "string" ? pathObj.goal : "",
			revision: typeof parsed.revision === "number" && Number.isFinite(parsed.revision) ? parsed.revision : 0,
			modules,
		},
		warning: null,
	};
}

function parseMistrackerFile(rawText: string): { entries: ParsedMistrackerEntry[]; warning: string | null } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch {
		return { entries: [], warning: "Sérült JSON a mistracker.json fájlban." };
	}
	try {
		assertNoForbiddenKeys(parsed);
	} catch {
		return { entries: [], warning: "Tiltott kulcs a mistracker.json fájlban." };
	}

	let rawPairs: Array<{ keyId: string | null; item: unknown }>;
	if (Array.isArray(parsed)) {
		rawPairs = parsed.map((item) => ({ keyId: null, item }));
	} else if (isPlainObject(parsed) && Array.isArray(parsed.entries)) {
		rawPairs = parsed.entries.map((item) => ({ keyId: null, item }));
	} else if (isPlainObject(parsed) && isPlainObject(parsed.entries)) {
		// Valós mistracker v0.3.0 formátum: { version, revision, entries: Record<id, entry> }
		rawPairs = Object.entries(parsed.entries).map(([key, item]) => ({
			keyId: key.trim() || null,
			item,
		}));
	} else if (isPlainObject(parsed) && Array.isArray(parsed.mistakes)) {
		rawPairs = parsed.mistakes.map((item) => ({ keyId: null, item }));
	} else {
		return { entries: [], warning: "Ismeretlen mistracker.json formátum." };
	}

	const entries: ParsedMistrackerEntry[] = [];
	for (let i = 0; i < rawPairs.length; i += 1) {
		const { keyId, item } = rawPairs[i]!;
		if (!isPlainObject(item)) continue;
		// Kötelező szűrés: kizárólag status === "saved"!
		if (item.status !== "saved") continue;

		const id =
			typeof item.id === "string" && item.id.trim()
				? item.id.trim()
				: keyId ?? `mt_${i}`;
		const chatId = typeof item.chatId === "string" && item.chatId.trim() ? item.chatId.trim() : null;
		const toolCallId =
			typeof item.toolCallId === "string" && item.toolCallId.trim() ? item.toolCallId.trim() : null;
		const subject = typeof item.subject === "string" ? item.subject.trim() : "";
		const concept = typeof item.concept === "string" ? item.concept.trim() : "";
		const cause = typeof item.cause === "string" ? item.cause.trim() : "";
		const whyHappened = typeof item.whyHappened === "string" ? item.whyHappened.trim() : "";
		const howToAvoid = typeof item.howToAvoid === "string" ? item.howToAvoid.trim() : "";
		const createdAt = typeof item.createdAt === "string" ? item.createdAt.trim() : "";

		entries.push({
			id,
			status: "saved",
			chatId,
			...(toolCallId ? { toolCallId } : {}),
			subject,
			concept,
			cause,
			whyHappened,
			howToAvoid,
			createdAt,
		});
	}

	return { entries, warning: null };
}

/** Read-only külső plugin adapter (kizárólag learning-path + mistracker; 0 írás, 0 flashcards/image-occlusion!). */
export class ExternalSyncReader {
	readonly learningDirectory: string;
	private lpCache = new Map<string, CachedFileEntry<{ path: RawSyncedLearningPath | null; warning: string | null }>>();
	private mtCache: CachedFileEntry<{ entries: ParsedMistrackerEntry[]; warning: string | null }> | null = null;

	constructor(learningDirectory: string) {
		this.learningDirectory = path.resolve(learningDirectory);
	}

	readLearningPaths(): LearningPathReadResult {
		const dirCheck = resolveSafeSegments(
			this.learningDirectory,
			["plugins", "learning-path", "data", "paths"],
			"directory",
		);
		if (!dirCheck.ok) {
			if (dirCheck.reason === "enoent") {
				return { status: "unavailable", paths: [], warnings: [] };
			}
			return {
				status: "unavailable",
				paths: [],
				warnings: [`learning-path könyvtár kihagyva biztonsági okból (${dirCheck.reason}).`],
			};
		}

		let fileNames: string[];
		try {
			fileNames = fs
				.readdirSync(dirCheck.fullPath)
				.filter((name) => name.endsWith(".json"))
				.sort();
		} catch {
			return { status: "unavailable", paths: [], warnings: ["learning-path könyvtár nem olvasható."] };
		}

		const warnings: string[] = [];
		if (fileNames.length > MAX_LEARNING_PATH_FILES) {
			warnings.push(`Túl sok learning-path fájl (${fileNames.length}); az első ${MAX_LEARNING_PATH_FILES} feldolgozva.`);
			fileNames = fileNames.slice(0, MAX_LEARNING_PATH_FILES);
		}

		const seenKeys = new Set<string>();
		const paths: RawSyncedLearningPath[] = [];
		let hadPartialFailure = false;

		for (const fileName of fileNames) {
			const fileCheck = resolveSafeSegments(
				this.learningDirectory,
				["plugins", "learning-path", "data", "paths", fileName],
				"file",
			);
			if (!fileCheck.ok) {
				if (fileCheck.reason !== "enoent") {
					hadPartialFailure = true;
					warnings.push(`learning-path fájl elutasítva (${fileName}: ${fileCheck.reason}).`);
				}
				continue;
			}
			if (fileCheck.stat.size > MAX_EXTERNAL_FILE_BYTES) {
				hadPartialFailure = true;
				warnings.push(`learning-path fájl meghaladja az 5 MiB korlátot (${fileName}).`);
				continue;
			}

			const cacheKey = fileCheck.fullPath;
			seenKeys.add(cacheKey);
			const cached = this.lpCache.get(cacheKey);
			if (cached && cached.mtimeMs === fileCheck.stat.mtimeMs && cached.size === fileCheck.stat.size) {
				if (cached.value.path) paths.push(cached.value.path);
				if (cached.value.warning) {
					hadPartialFailure = true;
					warnings.push(cached.value.warning);
				}
				continue;
			}

			try {
				const rawText = readTextWithRetry(fileCheck.fullPath);
				const parsed = parseLearningPathFile(rawText, fileName);
				this.lpCache.set(cacheKey, {
					mtimeMs: fileCheck.stat.mtimeMs,
					size: fileCheck.stat.size,
					value: parsed,
				});
				if (parsed.path) paths.push(parsed.path);
				if (parsed.warning) {
					hadPartialFailure = true;
					warnings.push(parsed.warning);
				}
			} catch {
				hadPartialFailure = true;
				if (cached?.value.path) {
					paths.push(cached.value.path);
					warnings.push(`learning-path átmeneti olvasási hiba (${fileName}) — korábbi gyorsítótár használva.`);
				} else {
					warnings.push(`learning-path fájl nem olvasható (${fileName}).`);
				}
			}
		}

		// Törölt fájlok GC-je
		for (const key of [...this.lpCache.keys()]) {
			if (!seenKeys.has(key)) this.lpCache.delete(key);
		}

		return {
			status: hadPartialFailure ? "partial" : "ok",
			paths,
			warnings,
		};
	}

	readMistracker(): MistrackerReadResult {
		const fileCheck = resolveSafeSegments(
			this.learningDirectory,
			["plugins", "mistracker", "data", "mistracker.json"],
			"file",
		);
		if (!fileCheck.ok) {
			if (fileCheck.reason === "enoent") {
				return { status: "unavailable", entries: [], warnings: [] };
			}
			return {
				status: "error",
				entries: [],
				warnings: [`mistracker.json kihagyva biztonsági okból (${fileCheck.reason}).`],
			};
		}
		if (fileCheck.stat.size > MAX_EXTERNAL_FILE_BYTES) {
			return {
				status: "error",
				entries: [],
				warnings: ["mistracker.json meghaladja az 5 MiB korlátot."],
			};
		}

		if (
			this.mtCache &&
			this.mtCache.mtimeMs === fileCheck.stat.mtimeMs &&
			this.mtCache.size === fileCheck.stat.size
		) {
			return {
				status: this.mtCache.value.warning ? "error" : "ok",
				entries: this.mtCache.value.entries,
				warnings: this.mtCache.value.warning ? [this.mtCache.value.warning] : [],
			};
		}

		try {
			const rawText = readTextWithRetry(fileCheck.fullPath);
			const parsed = parseMistrackerFile(rawText);
			this.mtCache = {
				mtimeMs: fileCheck.stat.mtimeMs,
				size: fileCheck.stat.size,
				value: parsed,
			};
			return {
				status: parsed.warning ? "error" : "ok",
				entries: parsed.entries,
				warnings: parsed.warning ? [parsed.warning] : [],
			};
		} catch {
			if (this.mtCache) {
				return {
					status: "ok",
					entries: this.mtCache.value.entries,
					warnings: ["mistracker.json átmeneti olvasási hiba — korábbi gyorsítótár használva."],
				};
			}
			return {
				status: "error",
				entries: [],
				warnings: ["mistracker.json nem olvasható."],
			};
		}
	}
}

export interface LastCleanPracticeInfo {
	studyDay: string;
	chatIds: ReadonlySet<string>;
}

export interface MistakeActivityContext {
	digests: readonly PracticeProblemDigest[];
	dailyRatings?: readonly AggregatedDailyPractice[];
}

export const PROVENANCE_ESCAPE_CLEAN_DAYS = 3;
export const UNTAGGED_CLEAN_DAYS = 2;

export function isMistakeActive(
	entry: Pick<ParsedMistrackerEntry, "createdAt" | "chatId"> &
		Partial<Pick<ParsedMistrackerEntry, "toolCallId" | "cause">>,
	lastCleanPractice: LastCleanPracticeInfo | null,
	dayStartHour = DEFAULT_DAY_START_HOUR,
	context?: MistakeActivityContext,
): boolean {
	if (typeof entry.createdAt !== "string" || !entry.createdAt.trim()) return true;
	const parsedMs = Date.parse(entry.createdAt);
	if (Number.isNaN(parsedMs) || !Number.isFinite(parsedMs)) return true;

	const entryDay = studyDay(parsedMs, dayStartHour);

	if (context === undefined) {
		if (!lastCleanPractice) return true;
		if (entry.chatId && lastCleanPractice.chatIds.has(entry.chatId)) return true;
		return entryDay >= lastCleanPractice.studyDay;
	}

	const dailyRatings = context.dailyRatings ?? aggregateDailyRatings(context.digests, false);
	const laterCleanDays = new Set<string>();
	for (const d of dailyRatings) {
		if (d.studyDay > entryDay && d.rating >= 3 && !d.hasOpenRetest) {
			laterCleanDays.add(d.studyDay);
		}
	}
	const laterCleanDayCount = laterCleanDays.size;

	const entryToolCallId = typeof entry.toolCallId === "string" ? entry.toolCallId.trim() : "";
	const originDigest = entryToolCallId
		? context.digests.find(
				(d) =>
					(!entry.chatId || d.chatId === entry.chatId) &&
					Array.isArray(d.relatedToolCallIds) &&
					d.relatedToolCallIds.includes(entryToolCallId),
			)
		: undefined;
	const originTargets = new Set<string>();
	if (originDigest?.targetIds) {
		for (const rawTarget of originDigest.targetIds) {
			const trimmed = typeof rawTarget === "string" ? rawTarget.trim() : "";
			if (trimmed) originTargets.add(trimmed);
		}
	}

	if (originTargets.size > 0) {
		if (laterCleanDayCount >= PROVENANCE_ESCAPE_CLEAN_DAYS) return false;

		const targetDayStats = new Map<string, Map<string, { clean: number; nonClean: number }>>();
		for (const d of context.digests) {
			if (d.studyDay <= entryDay || !d.targetIds || d.targetIds.length === 0) continue;
			const grade = classifyProblemDigest(d);
			const seenInDigest = new Set<string>();
			for (const rawTarget of d.targetIds) {
				const targetId = typeof rawTarget === "string" ? rawTarget.trim() : "";
				if (!targetId || !originTargets.has(targetId) || seenInDigest.has(targetId)) continue;
				seenInDigest.add(targetId);
				let byDay = targetDayStats.get(targetId);
				if (!byDay) {
					byDay = new Map();
					targetDayStats.set(targetId, byDay);
				}
				let stat = byDay.get(d.studyDay);
				if (!stat) {
					stat = { clean: 0, nonClean: 0 };
					byDay.set(d.studyDay, stat);
				}
				if (grade === 3) {
					stat.clean += 1;
				} else {
					stat.nonClean += 1;
				}
			}
		}

		let provenCount = 0;
		for (const byDay of targetDayStats.values()) {
			for (const stat of byDay.values()) {
				if (stat.clean >= 1 && stat.nonClean === 0) {
					provenCount += 1;
					break;
				}
			}
		}

		return provenCount < requiredProvenTargetCount(originTargets.size);
	}

	return laterCleanDayCount < UNTAGGED_CLEAN_DAYS;
}

const SEVERE_CAUSES = new Set([
	"misconception",
	"mix-up",
	"mixup",
	"never learned",
	"prerequisite_gap",
	"discrimination_error",
]);
const MEDIUM_CAUSES = new Set([
	"forgot",
	"didn't apply",
	"didnt apply",
	"wrong steps",
	"procedural_slip",
	"cue_failure",
]);
const LOW_CAUSES = new Set(["better method"]);

export function mistakeCauseWeight(cause: string): { boost: number; isSevere: boolean } {
	const norm = cause.trim().toLowerCase();
	if (SEVERE_CAUSES.has(norm)) return { boost: 0.25, isSevere: true };
	if (MEDIUM_CAUSES.has(norm)) return { boost: 0.15, isSevere: false };
	if (LOW_CAUSES.has(norm)) return { boost: 0.05, isSevere: false };
	return { boost: 0.1, isSevere: false };
}

export function classifyErrorNeed(cause: string): "discrimination" | "structural" | null {
	const norm = cause.trim().toLowerCase();
	if (norm === "discrimination_error" || norm === "mix-up" || norm === "mixup") {
		return "discrimination";
	}
	if (norm === "misconception" || norm === "prerequisite_gap" || norm === "never learned") {
		return "structural";
	}
	return null;
}

export function normalizeMatchText(value: string): string {
	return value
		.toLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^a-z0-9\s]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function tokenize(norm: string): Set<string> {
	return new Set(norm.split(" ").filter((tok) => tok.length >= 2));
}

export function textMatchesNormalized(aNorm: string, bNorm: string): boolean {
	if (!aNorm || !bNorm) return false;
	if (aNorm === bNorm) return true;
	if (aNorm.length >= 3 && bNorm.length >= 3 && (aNorm.includes(bNorm) || bNorm.includes(aNorm))) {
		return true;
	}
	const aToks = tokenize(aNorm);
	const bToks = tokenize(bNorm);
	if (aToks.size === 0 || bToks.size === 0) return false;
	let intersection = 0;
	for (const t of aToks) {
		if (bToks.has(t)) intersection += 1;
	}
	const union = aToks.size + bToks.size - intersection;
	return union > 0 && intersection / union >= 0.6;
}

export interface MatchableTarget {
	targetKey: string;
	containerName: string;
	containerAliases?: readonly string[];
	title: string;
	sessionIds: readonly string[];
}

/** 3-szintű Mistracker kötés: (1) exact chatId -> (2) subject/alias + concept -> (3) párosítatlan. */
export function matchMistrackerEntries(
	entries: readonly ParsedMistrackerEntry[],
	targets: readonly MatchableTarget[],
): {
	byTargetKey: Map<string, ParsedMistrackerEntry[]>;
	unbound: ParsedMistrackerEntry[];
} {
	const byTargetKey = new Map<string, ParsedMistrackerEntry[]>();
	const unbound: ParsedMistrackerEntry[] = [];

	const targetsByChatId = new Map<string, string[]>();
	const normalizedTargets = targets.map((t) => {
		for (const sid of t.sessionIds) {
			let list = targetsByChatId.get(sid);
			if (!list) {
				list = [];
				targetsByChatId.set(sid, list);
			}
			if (!list.includes(t.targetKey)) list.push(t.targetKey);
		}
		const containerNorms: string[] = [];
		const primaryNorm = normalizeMatchText(t.containerName);
		if (primaryNorm) containerNorms.push(primaryNorm);
		for (const alias of t.containerAliases ?? []) {
			const aliasNorm = normalizeMatchText(alias);
			if (aliasNorm && !containerNorms.includes(aliasNorm)) {
				containerNorms.push(aliasNorm);
			}
		}
		return {
			targetKey: t.targetKey,
			containerNorms,
			titleNorm: normalizeMatchText(t.title),
		};
	});

	const addMatch = (key: string, entry: ParsedMistrackerEntry) => {
		let list = byTargetKey.get(key);
		if (!list) {
			list = [];
			byTargetKey.set(key, list);
		}
		list.push(entry);
	};

	for (const entry of entries) {
		// 1. szint: exact chatId egyezés
		if (entry.chatId) {
			const matchedKeys = targetsByChatId.get(entry.chatId);
			if (matchedKeys && matchedKeys.length > 0) {
				for (const key of matchedKeys) addMatch(key, entry);
				continue;
			}
		}

		// 2. szint: normalizált subject (vagy subjectAliases) + concept egyezés
		const subjNorm = normalizeMatchText(entry.subject);
		const conceptNorm = normalizeMatchText(entry.concept);
		let matchedAny = false;
		if (subjNorm && conceptNorm) {
			for (const nt of normalizedTargets) {
				const subjectMatches = nt.containerNorms.some((cNorm) => textMatchesNormalized(subjNorm, cNorm));
				if (subjectMatches && textMatchesNormalized(conceptNorm, nt.titleNorm)) {
					addMatch(nt.targetKey, entry);
					matchedAny = true;
				}
			}
		}

		// 3. szint: párosítatlan (soha nem erőltetjük témára!)
		if (!matchedAny) {
			unbound.push(entry);
		}
	}

	return { byTargetKey, unbound };
}

export function isWithinPreExamWindow(
	createdAt: unknown,
	todayIso: string,
	windowDays = PRE_EXAM_MISTAKE_WINDOW_DAYS,
	dayStartHour = DEFAULT_DAY_START_HOUR,
): boolean {
	if (typeof createdAt !== "string" || !createdAt.trim()) return false;
	const parsedMs = Date.parse(createdAt);
	if (Number.isNaN(parsedMs) || !Number.isFinite(parsedMs)) return false;
	const entryDay = studyDay(parsedMs, dayStartHour);
	const ageDays = diffCalendarDays(entryDay, todayIso);
	return ageDays >= 0 && ageDays <= windowDays;
}

export interface MatchCourseMistrackerInput {
	course: Pick<Course, "id" | "name" | "subjectAliases">;
	linkedPathTitle?: string | null;
	allCourseTargetKeys: readonly string[];
	selectedTargetKeys: readonly string[];
	courseMockChatIds: ReadonlySet<string>;
	entries: readonly ParsedMistrackerEntry[];
	matchedByTargetKey: ReadonlyMap<string, readonly ParsedMistrackerEntry[]>;
	activeEntryIdsByTargetKey: ReadonlyMap<string, ReadonlySet<string>>;
	selectedNodeErrors?: readonly SyncedLearningPathError[];
	mistakeWindow: CourseMockMistakeWindow;
	todayIso: string;
	dayStartHour?: number;
	windowDays?: number;
}

export function buildCourseMatchNorms(
	course: Pick<Course, "name" | "subjectAliases">,
	linkedPathTitle?: string | null,
): string[] {
	const norms: string[] = [];
	const pushNorm = (raw: string | null | undefined) => {
		if (!raw) return;
		const norm = normalizeMatchText(raw);
		if (norm && !norms.includes(norm)) norms.push(norm);
	};
	pushNorm(course.name);
	for (const alias of course.subjectAliases ?? []) pushNorm(alias);
	pushNorm(linkedPathTitle);
	return norms;
}

/**
 * Particionált kurzus-szintű Mistracker illesztés (0 ki nem jelölt tétel-szivárgás, 0 >14 napos csillapított feltámasztás):
 * 1. Tételhez kötött (ezen kurzus bármely targetKey-éhez rendelt): CSAK ha >=1 kiválasztott targetKey-hez tartozik;
 *    active = true ha bármely kiválasztott targetben aktív, különben csak active_14d && 14 napon belül -> recent_window.
 * 2. Kurzus-szintű (nem tartozik ezen kurzus egyetlen tételéhez sem): courseMockChatIds VAGY subject/alias egyezés -> active: true.
 * 3. Kiválasztott tételek örökölt Learning Path activeNodeErrors bejegyzései -> active: true.
 */
export function matchCourseMistrackerEntries(input: MatchCourseMistrackerInput): SavedMistakeInput[] {
	if (input.mistakeWindow === "off") return [];
	const dayStartHour = input.dayStartHour ?? DEFAULT_DAY_START_HOUR;
	const windowDays = input.windowDays ?? PRE_EXAM_MISTAKE_WINDOW_DAYS;

	const courseBoundEntryIds = new Set<string>();
	for (const tKey of input.allCourseTargetKeys) {
		const list = input.matchedByTargetKey.get(tKey);
		if (!list) continue;
		for (const entry of list) {
			courseBoundEntryIds.add(entry.id);
		}
	}

	const selectedBound = new Map<string, { entry: ParsedMistrackerEntry; active: boolean }>();
	for (const tKey of input.selectedTargetKeys) {
		const list = input.matchedByTargetKey.get(tKey);
		if (!list) continue;
		const activeIds = input.activeEntryIdsByTargetKey.get(tKey);
		for (const entry of list) {
			const isActiveHere = activeIds ? activeIds.has(entry.id) : true;
			const prev = selectedBound.get(entry.id);
			if (!prev) {
				selectedBound.set(entry.id, { entry, active: isActiveHere });
			} else if (isActiveHere && !prev.active) {
				prev.active = true;
			}
		}
	}

	const out: SavedMistakeInput[] = [];
	const emittedIds = new Set<string>();

	const pushEntry = (entry: ParsedMistrackerEntry, active: boolean, windowTag?: "recent_window") => {
		if (emittedIds.has(entry.id)) return;
		emittedIds.add(entry.id);
		out.push({
			id: entry.id,
			concept: entry.concept,
			cause: entry.cause,
			whyHappened: entry.whyHappened,
			howToAvoid: entry.howToAvoid,
			subject: entry.subject,
			createdAt: entry.createdAt,
			active,
			...(windowTag ? { windowTag } : {}),
		});
	};

	// 1. Partíció: tételhez kötött bejegyzések (kizárólag a kiválasztott tételekről)
	for (const { entry, active } of selectedBound.values()) {
		if (active) {
			pushEntry(entry, true);
		} else if (
			input.mistakeWindow === "active_14d" &&
			isWithinPreExamWindow(entry.createdAt, input.todayIso, windowDays, dayStartHour)
		) {
			pushEntry(entry, false, "recent_window");
		}
	}

	// 2. Partíció: kurzus-szintű (nem tételhez kötött) bejegyzések
	const courseNorms = buildCourseMatchNorms(input.course, input.linkedPathTitle);
	for (const entry of input.entries) {
		if (courseBoundEntryIds.has(entry.id) || emittedIds.has(entry.id)) continue;
		const byMockChat = Boolean(entry.chatId && input.courseMockChatIds.has(entry.chatId));
		const subjNorm = normalizeMatchText(entry.subject);
		const bySubject = Boolean(subjNorm && courseNorms.some((cNorm) => textMatchesNormalized(subjNorm, cNorm)));
		if (byMockChat || bySubject) {
			pushEntry(entry, true);
		}
	}

	// 3. Partíció: kiválasztott tételek örökölt LP activeNodeErrors bejegyzései
	for (const err of input.selectedNodeErrors ?? []) {
		const id = `lp-err:${err.concept}|${err.cause}|${err.description}`;
		if (emittedIds.has(id)) continue;
		emittedIds.add(id);
		out.push({
			id,
			concept: err.concept,
			cause: err.cause,
			...(err.description ? { whyHappened: err.description } : {}),
			active: true,
		});
	}

	return out;
}
