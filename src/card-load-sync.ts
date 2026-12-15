import * as fs from "node:fs";
import * as path from "node:path";
import { normalizeMatchText } from "./external-sync.ts";
import { dayBounds, studyDay } from "./fsrs-practice.ts";
import { assertNoForbiddenKeys, isPlainObject, validateSafePathSegment } from "./store.ts";
import {
	DEFAULT_DAY_START_HOUR,
	type ActiveCourseCardBreakdownItem,
	type CourseCardHealth,
	type ExternalCardLoadSummary,
	type PluginCardLoadCount,
	type TopicCardHealth,
} from "./types.ts";

export type {
	ActiveCourseCardBreakdownItem,
	CourseCardHealth,
	ExternalCardLoadSummary,
	PluginCardLoadCount,
	TopicCardHealth,
};

const MAX_CARD_LOAD_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_NEW_LIMIT = 20;
const STRONG_STABILITY_THRESHOLD_DAYS = 3;
const RECENT_REVIEW_WINDOW_MS = 14 * 86_400_000;
const DUE_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const IO_EP_EXTERNAL_KEY_RE = /^ep:([^:]+):/;
const RETRYABLE_READ_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
const READ_RETRY_DELAYS_MS = [30, 90] as const;

const IO_STORE_SEGMENTS = ["plugins", "image-occlusion", "data", "store.json"] as const;
const FC_STORE_SEGMENTS = ["core-plugin-data", "flashcards", "flashcards.json"] as const;

export type ReadUtf8BoundedOutcome =
	| { ok: true; text: string; mtimeMs: number; size: number }
	| { ok: false; reason: "enoent" | "too_large" | "read_error" };

export interface ExternalCardSyncReaderOptions {
	readFile?: (filePath: string, maxBytes: number) => ReadUtf8BoundedOutcome;
}

export interface TopicCardHealthInput {
	id: string;
	courseId: string;
	linkedNodeIds: readonly string[];
	linkedSessionIds: readonly string[];
	derivedNodeIds: readonly string[];
}

export interface CourseCardHealthInput {
	id: string;
	name: string;
	subjectAliases?: readonly string[];
	expired?: boolean;
}

export interface ExternalCardProjection {
	summary: ExternalCardLoadSummary;
	topicHealthByTopicId: Map<string, TopicCardHealth>;
	courseHealthByCourseId: Map<string, CourseCardHealth>;
}

type SafePathOutcome =
	| { ok: true; fullPath: string; stat: fs.Stats }
	| { ok: false; reason: "enoent" | "symlink" | "type_mismatch" | "escape" | "error" };

interface CachedModelEntry<T> {
	mtimeMs: number;
	size: number;
	value: T;
}

type ModelReadOutcome<T> =
	| { kind: "ok"; model: T }
	| { kind: "unavailable" }
	| { kind: "error"; warning: string };

type NormalizeOutcome<T> =
	| { ok: true; model: T }
	| { ok: false; warning: string };

interface NormalizedFsrsSchedule {
	state: 0 | 1 | 2 | 3;
	due: number | null;
	dueDay: string | null;
	stability: number | null;
	lapses: number;
	lapsed: boolean;
}

interface NormalizedIoCard {
	id: string;
	dedupKey: string;
	deckId: string;
	noteId: string;
	schedule: NormalizedFsrsSchedule;
}

interface NormalizedIoLog {
	cardId: string;
	deckId: string;
	stateBefore: number | null;
	rating: number | null;
	studyDay: string | null;
	reviewedAt: number | null;
}

interface NormalizedImageOcclusionStore {
	dayStart: number;
	deckLimits: Map<string, number>;
	deckNormNames: Map<string, string>;
	noteExternalCourseIdByNoteId: Map<string, string>;
	noteHasEpExternalKey: Set<string>;
	totalActiveCount: number;
	cardsInValidDecks: NormalizedIoCard[];
	logs: NormalizedIoLog[];
}

interface NormalizedFcFreezeMeta {
	courseId?: string;
	topicId?: string;
	chatId?: string;
	sourceKind?: string;
	mistakeId?: string;
}

interface NormalizedFcDeckMeta {
	courseId?: string;
	topicId?: string;
}

interface NormalizedFcProp {
	id: string;
	origin: string;
	schedule: NormalizedFsrsSchedule;
	freezeMeta?: NormalizedFcFreezeMeta;
}

interface NormalizedFcDeck {
	id: string;
	newLimit: number;
	nameNorm: string;
	sourceId: string | null;
	propositionIds: string[];
	meta?: NormalizedFcDeckMeta;
}

interface NormalizedFcReview {
	at: number;
	propositionId: string;
	rating: number | null;
	introduced: boolean;
	deckIds: string[];
}

interface NormalizedFlashcardsStore {
	dayStart: number;
	activePropsById: Map<string, NormalizedFcProp>;
	validDecks: NormalizedFcDeck[];
	propToDeckIds: Map<string, string[]>;
	decksBySourceId: Map<string, NormalizedFcDeck[]>;
	reviews: NormalizedFcReview[];
}

function emptyCount(status: "unavailable" | "error", warnings: string[] = []): PluginCardLoadCount {
	return {
		status,
		dueReviewCount: 0,
		dueNewCount: 0,
		totalDueToday: 0,
		totalCards: 0,
		warnings,
	};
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

/** Szegmensenkénti lstatSync (symlink/junction elutasítás) + realpathSync gyökér-ellenőrzés. */
function resolveSafeSegments(rootDir: string, segments: readonly string[]): SafePathOutcome {
	try {
		if (typeof rootDir !== "string" || !rootDir.trim()) {
			return { ok: false, reason: "enoent" };
		}
		const absRoot = path.resolve(rootDir);
		const rootStat = fs.lstatSync(absRoot, { throwIfNoEntry: false });
		if (!rootStat) return { ok: false, reason: "enoent" };
		if (rootStat.isSymbolicLink()) return { ok: false, reason: "symlink" };
		if (!rootStat.isDirectory()) return { ok: false, reason: "type_mismatch" };
		const realRoot = fs.realpathSync.native(absRoot);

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
			if (!isLast) {
				if (!st.isDirectory()) return { ok: false, reason: "type_mismatch" };
			} else {
				if (!st.isFile()) return { ok: false, reason: "type_mismatch" };
				const realTarget = fs.realpathSync.native(current);
				if (!isInsideRoot(realRoot, realTarget)) {
					return { ok: false, reason: "escape" };
				}
				return { ok: true, fullPath: current, stat: st };
			}
		}

		return { ok: false, reason: "error" };
	} catch {
		return { ok: false, reason: "error" };
	}
}

function readUtf8BoundedWithRetry(filePath: string, maxBytes: number): ReadUtf8BoundedOutcome {
	for (let attempt = 0; ; attempt += 1) {
		let fd: number | undefined;
		try {
			fd = fs.openSync(filePath, "r");
			const fstat = fs.fstatSync(fd);
			if (!fstat.isFile()) {
				return { ok: false, reason: "read_error" };
			}
			if (fstat.size > maxBytes) {
				return { ok: false, reason: "too_large" };
			}
			const text = fs.readFileSync(fd, "utf8");
			return { ok: true, text, mtimeMs: fstat.mtimeMs, size: fstat.size };
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | null)?.code;
			if (code === "ENOENT") {
				return { ok: false, reason: "enoent" };
			}
			if (code && RETRYABLE_READ_CODES.has(code) && attempt < READ_RETRY_DELAYS_MS.length) {
				sleepSync(READ_RETRY_DELAYS_MS[attempt]!);
				continue;
			}
			return { ok: false, reason: "read_error" };
		} finally {
			if (fd !== undefined) {
				try {
					fs.closeSync(fd);
				} catch {
					// figyelmen kívül hagyható lezárási hiba
				}
			}
		}
	}
}

function resolveDayStart(raw: unknown): number {
	if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= 23) {
		return raw;
	}
	return DEFAULT_DAY_START_HOUR;
}

function readNonNegativeInt(raw: unknown, fallback: number): number {
	if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
		return Math.floor(raw);
	}
	return fallback;
}

function isValidScheduleState(state: unknown): state is 0 | 1 | 2 | 3 {
	return state === 0 || state === 1 || state === 2 || state === 3;
}

function normalizeSchedule(raw: Record<string, unknown>, state: 0 | 1 | 2 | 3): NormalizedFsrsSchedule {
	const rawLapses =
		typeof raw.lapses === "number" && Number.isFinite(raw.lapses) && raw.lapses > 0 ? raw.lapses : 0;
	return {
		state,
		due: typeof raw.due === "number" && Number.isFinite(raw.due) ? raw.due : null,
		dueDay: typeof raw.dueDay === "string" && DUE_DAY_RE.test(raw.dueDay) ? raw.dueDay : null,
		stability: typeof raw.stability === "number" && Number.isFinite(raw.stability) ? raw.stability : null,
		lapses: Math.floor(rawLapses),
		lapsed: rawLapses > 0,
	};
}

function readOptionalTrimmedString(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeFreezeMeta(raw: unknown): NormalizedFcFreezeMeta | undefined {
	if (!isPlainObject(raw)) return undefined;
	const courseId = readOptionalTrimmedString(raw.courseId);
	const topicId = readOptionalTrimmedString(raw.topicId);
	const chatId = readOptionalTrimmedString(raw.chatId);
	const sourceKind = readOptionalTrimmedString(raw.sourceKind);
	const mistakeId = readOptionalTrimmedString(raw.mistakeId);
	if (!courseId && !topicId && !chatId && !sourceKind && !mistakeId) {
		return undefined;
	}
	return {
		...(courseId ? { courseId } : {}),
		...(topicId ? { topicId } : {}),
		...(chatId ? { chatId } : {}),
		...(sourceKind ? { sourceKind } : {}),
		...(mistakeId ? { mistakeId } : {}),
	};
}

function normalizeDeckMeta(raw: unknown): NormalizedFcDeckMeta | undefined {
	if (!isPlainObject(raw)) return undefined;
	const courseId = readOptionalTrimmedString(raw.courseId);
	const topicId = readOptionalTrimmedString(raw.topicId);
	if (!courseId && !topicId) {
		return undefined;
	}
	return {
		...(courseId ? { courseId } : {}),
		...(topicId ? { topicId } : {}),
	};
}

/** Megegyezik az image-occlusion/src/scheduler.ts és a flashcards/src/scheduler.cjs isDue() logikájával. */
function isFsrsScheduleDue(schedule: NormalizedFsrsSchedule, nowMs: number, today: string): boolean {
	if (schedule.state === 2 && schedule.dueDay !== null) {
		return today >= schedule.dueDay;
	}
	return schedule.due !== null && schedule.due <= nowMs;
}

function isCardStrong(schedule: NormalizedFsrsSchedule, isDue: boolean): boolean {
	return (
		schedule.state === 2 &&
		schedule.stability !== null &&
		schedule.stability >= STRONG_STABILITY_THRESHOLD_DAYS &&
		!isDue
	);
}

function normalizeImageOcclusionStore(
	parsed: Record<string, unknown>,
): NormalizeOutcome<NormalizedImageOcclusionStore> {
	if (parsed.version !== undefined && parsed.version !== 1) {
		return {
			ok: false,
			warning: `Nem támogatott image-occlusion store.json verzió (${String(parsed.version)}).`,
		};
	}
	if (!Array.isArray(parsed.decks) || !Array.isArray(parsed.cards)) {
		return {
			ok: false,
			warning: "Hiányzó vagy érvénytelen decks/cards mező az image-occlusion store.json fájlban.",
		};
	}
	if (parsed.logs !== undefined && !Array.isArray(parsed.logs)) {
		return {
			ok: false,
			warning: "Érvénytelen logs mező az image-occlusion store.json fájlban.",
		};
	}
	if (parsed.notes !== undefined && !Array.isArray(parsed.notes)) {
		return {
			ok: false,
			warning: "Érvénytelen notes mező az image-occlusion store.json fájlban.",
		};
	}

	const settings = isPlainObject(parsed.settings) ? parsed.settings : {};
	const dayStart = resolveDayStart(settings.dayStart ?? settings.dayStartHour);
	const defaultNewLimit = readNonNegativeInt(settings.defaultNewLimit, DEFAULT_NEW_LIMIT);

	const deckLimits = new Map<string, number>();
	const deckNormNames = new Map<string, string>();
	for (const deckRaw of parsed.decks) {
		if (!isPlainObject(deckRaw) || typeof deckRaw.id !== "string" || !deckRaw.id.trim()) continue;
		const limitSource = deckRaw.newLimit !== undefined ? deckRaw.newLimit : deckRaw.newPerDay;
		deckLimits.set(deckRaw.id, readNonNegativeInt(limitSource, defaultNewLimit));
		deckNormNames.set(deckRaw.id, typeof deckRaw.name === "string" ? normalizeMatchText(deckRaw.name) : "");
	}

	const noteExternalCourseIdByNoteId = new Map<string, string>();
	const noteHasEpExternalKey = new Set<string>();
	const rawNotes = Array.isArray(parsed.notes) ? parsed.notes : [];
	for (const noteRaw of rawNotes) {
		if (!isPlainObject(noteRaw) || typeof noteRaw.id !== "string" || !noteRaw.id.trim()) continue;
		if (typeof noteRaw.externalKey === "string" && noteRaw.externalKey.startsWith("ep:")) {
			noteHasEpExternalKey.add(noteRaw.id);
			const match = IO_EP_EXTERNAL_KEY_RE.exec(noteRaw.externalKey);
			if (match && match[1]) {
				noteExternalCourseIdByNoteId.set(noteRaw.id, match[1]);
			}
		}
	}

	let totalActiveCount = 0;
	const cardsInValidDecks: NormalizedIoCard[] = [];
	for (let i = 0; i < parsed.cards.length; i += 1) {
		const cardRaw = parsed.cards[i];
		if (!isPlainObject(cardRaw)) continue;
		if (cardRaw.suspended === true || cardRaw.deleted === true || cardRaw.archived === true) continue;
		if (!isPlainObject(cardRaw.schedule) || !isValidScheduleState(cardRaw.schedule.state)) continue;

		totalActiveCount += 1;
		const deckId = typeof cardRaw.deckId === "string" ? cardRaw.deckId : "";
		if (!deckLimits.has(deckId)) continue;

		const id = typeof cardRaw.id === "string" && cardRaw.id.trim() ? cardRaw.id : "";
		const noteId = typeof cardRaw.noteId === "string" && cardRaw.noteId.trim() ? cardRaw.noteId : "";
		cardsInValidDecks.push({
			id,
			dedupKey: id || `__anon_${i}`,
			deckId,
			noteId,
			schedule: normalizeSchedule(cardRaw.schedule, cardRaw.schedule.state),
		});
	}

	const logs: NormalizedIoLog[] = [];
	const rawLogs = Array.isArray(parsed.logs) ? parsed.logs : [];
	for (const logRaw of rawLogs) {
		if (!isPlainObject(logRaw)) continue;
		logs.push({
			cardId: typeof logRaw.cardId === "string" ? logRaw.cardId : "",
			deckId: typeof logRaw.deckId === "string" ? logRaw.deckId : "",
			stateBefore: typeof logRaw.stateBefore === "number" ? logRaw.stateBefore : null,
			rating: typeof logRaw.rating === "number" && Number.isFinite(logRaw.rating) ? logRaw.rating : null,
			studyDay: typeof logRaw.studyDay === "string" && DUE_DAY_RE.test(logRaw.studyDay) ? logRaw.studyDay : null,
			reviewedAt:
				typeof logRaw.reviewedAt === "number" && Number.isFinite(logRaw.reviewedAt) ? logRaw.reviewedAt : null,
		});
	}

	return {
		ok: true,
		model: {
			dayStart,
			deckLimits,
			deckNormNames,
			noteExternalCourseIdByNoteId,
			noteHasEpExternalKey,
			totalActiveCount,
			cardsInValidDecks,
			logs,
		},
	};
}

function normalizeFlashcardsStore(
	parsed: Record<string, unknown>,
): NormalizeOutcome<NormalizedFlashcardsStore> {
	if (parsed.version !== undefined && parsed.version !== 1) {
		return {
			ok: false,
			warning: `Nem támogatott flashcards.json verzió (${String(parsed.version)}).`,
		};
	}
	if (!isPlainObject(parsed.propositions)) {
		return {
			ok: false,
			warning: "Hiányzó vagy érvénytelen propositions mező a flashcards.json fájlban.",
		};
	}
	if (parsed.decks !== undefined && !Array.isArray(parsed.decks)) {
		return {
			ok: false,
			warning: "Érvénytelen decks mező a flashcards.json fájlban.",
		};
	}
	if (parsed.reviews !== undefined && !Array.isArray(parsed.reviews)) {
		return {
			ok: false,
			warning: "Érvénytelen reviews mező a flashcards.json fájlban.",
		};
	}

	const settings = isPlainObject(parsed.settings) ? parsed.settings : {};
	const dayStart = resolveDayStart(settings.dayStart ?? settings.dayStartHour);

	const activePropsById = new Map<string, NormalizedFcProp>();
	const cueToPropId = new Map<string, string>();
	for (const [propKey, propRaw] of Object.entries(parsed.propositions)) {
		if (!isPlainObject(propRaw)) continue;
		if (propRaw.archived === true || propRaw.suspended === true || propRaw.deleted === true) continue;
		const activeCueIds: string[] = [];
		if (Array.isArray(propRaw.cues)) {
			let hasActiveCue = false;
			for (const cue of propRaw.cues) {
				if (isPlainObject(cue) && cue.deleted !== true) {
					hasActiveCue = true;
					const cueId = readOptionalTrimmedString(cue.id);
					if (cueId) activeCueIds.push(cueId);
				}
			}
			if (!hasActiveCue) continue;
		}
		if (!isPlainObject(propRaw.schedule) || !isValidScheduleState(propRaw.schedule.state)) continue;

		const propId = typeof propRaw.id === "string" && propRaw.id.trim() ? propRaw.id : propKey;
		if (!activePropsById.has(propId)) {
			const freezeMeta = normalizeFreezeMeta(propRaw.freezeMeta);
			activePropsById.set(propId, {
				id: propId,
				origin: typeof propRaw.origin === "string" ? propRaw.origin : "",
				schedule: normalizeSchedule(propRaw.schedule, propRaw.schedule.state),
				...(freezeMeta ? { freezeMeta } : {}),
			});
			for (const cueId of activeCueIds) {
				if (!cueToPropId.has(cueId)) {
					cueToPropId.set(cueId, propId);
				}
			}
		}
	}

	const validDecks: NormalizedFcDeck[] = [];
	const propToDeckIds = new Map<string, string[]>();
	const decksBySourceId = new Map<string, NormalizedFcDeck[]>();
	const rawDecks = Array.isArray(parsed.decks) ? parsed.decks : [];
	for (const deckRaw of rawDecks) {
		if (!isPlainObject(deckRaw) || typeof deckRaw.id !== "string" || !deckRaw.id.trim()) continue;
		const limitSource = deckRaw.newLimit !== undefined ? deckRaw.newLimit : deckRaw.newPerDay;
		const newLimit = readNonNegativeInt(limitSource, DEFAULT_NEW_LIMIT);
		const nameNorm = typeof deckRaw.name === "string" ? normalizeMatchText(deckRaw.name) : "";
		const sourceId = typeof deckRaw.sourceId === "string" && deckRaw.sourceId.trim() ? deckRaw.sourceId : null;
		const propositionIds = Array.isArray(deckRaw.propositionIds)
			? deckRaw.propositionIds.filter((id): id is string => typeof id === "string" && id.length > 0)
			: [];
		const meta = normalizeDeckMeta(deckRaw.meta);
		const deck: NormalizedFcDeck = {
			id: deckRaw.id,
			newLimit,
			nameNorm,
			sourceId,
			propositionIds,
			...(meta ? { meta } : {}),
		};
		validDecks.push(deck);
		if (sourceId) {
			let list = decksBySourceId.get(sourceId);
			if (!list) {
				list = [];
				decksBySourceId.set(sourceId, list);
			}
			list.push(deck);
		}
		for (const propId of propositionIds) {
			let list = propToDeckIds.get(propId);
			if (!list) {
				list = [];
				propToDeckIds.set(propId, list);
			}
			if (!list.includes(deck.id)) {
				list.push(deck.id);
			}
		}
	}

	const reviews: NormalizedFcReview[] = [];
	const rawReviews = Array.isArray(parsed.reviews) ? parsed.reviews : [];
	for (const reviewRaw of rawReviews) {
		if (!isPlainObject(reviewRaw)) continue;
		if (typeof reviewRaw.at !== "number" || !Number.isFinite(reviewRaw.at)) continue;
		const deckIds = Array.isArray(reviewRaw.deckIds)
			? reviewRaw.deckIds.filter((id): id is string => typeof id === "string")
			: [];
		const rawPropId = readOptionalTrimmedString(reviewRaw.propositionId) ?? "";
		const rawCueId = readOptionalTrimmedString(reviewRaw.cueId) ?? "";
		const propositionId = rawPropId || (rawCueId ? (cueToPropId.get(rawCueId) ?? "") : "");
		reviews.push({
			at: reviewRaw.at,
			propositionId,
			rating: typeof reviewRaw.rating === "number" && Number.isFinite(reviewRaw.rating) ? reviewRaw.rating : null,
			introduced: reviewRaw.introduced === true,
			deckIds,
		});
	}

	return {
		ok: true,
		model: {
			dayStart,
			activePropsById,
			validDecks,
			propToDeckIds,
			decksBySourceId,
			reviews,
		},
	};
}

interface ImageOcclusionProjectionResult {
	count: PluginCardLoadCount;
	today: string;
	todayReviewCountByCardId: Map<string, number>;
	dueNewCardKeys: Set<string>;
}

function projectImageOcclusion(
	model: NormalizedImageOcclusionStore,
	nowMs: number,
	excludedCards?: ReadonlySet<NormalizedIoCard>,
): ImageOcclusionProjectionResult {
	const today = studyDay(nowMs, model.dayStart);
	const newIntroducedTodayByDeck = new Map<string, number>();
	const todayReviewCountByCardId = new Map<string, number>();
	let reviewedTodayCount = 0;
	let againTodayCount = 0;

	for (const log of model.logs) {
		const logDay = log.studyDay ?? (log.reviewedAt !== null ? studyDay(log.reviewedAt, model.dayStart) : null);
		if (logDay !== today) continue;
		reviewedTodayCount += 1;
		if (log.rating === 1) {
			againTodayCount += 1;
		}
		if (log.stateBefore === 0 && log.deckId) {
			newIntroducedTodayByDeck.set(log.deckId, (newIntroducedTodayByDeck.get(log.deckId) ?? 0) + 1);
		}
		if (log.cardId) {
			todayReviewCountByCardId.set(log.cardId, (todayReviewCountByCardId.get(log.cardId) ?? 0) + 1);
		}
	}

	const remainingNewByDeck = new Map<string, number>();
	for (const [deckId, newLimit] of model.deckLimits) {
		const introToday = newIntroducedTodayByDeck.get(deckId) ?? 0;
		remainingNewByDeck.set(deckId, Math.max(0, newLimit - introToday));
	}

	let dueReviewCount = 0;
	let dueNewCount = 0;
	let strongCount = 0;
	let relearningCount = 0;
	let lapsedCardCount = 0;
	let excludedCount = 0;
	const dueNewCardKeys = new Set<string>();

	for (const card of model.cardsInValidDecks) {
		if (excludedCards?.has(card)) {
			excludedCount += 1;
			continue;
		}
		const schedule = card.schedule;
		const isDue = schedule.state !== 0 && isFsrsScheduleDue(schedule, nowMs, today);
		if (schedule.state === 0) {
			const remaining = remainingNewByDeck.get(card.deckId) ?? 0;
			if (remaining > 0) {
				remainingNewByDeck.set(card.deckId, remaining - 1);
				dueNewCount += 1;
				dueNewCardKeys.add(card.dedupKey);
			}
		} else if (isDue) {
			dueReviewCount += 1;
		}
		if (isCardStrong(schedule, isDue)) {
			strongCount += 1;
		}
		if (schedule.state === 3) {
			relearningCount += 1;
		}
		if (schedule.lapsed) {
			lapsedCardCount += 1;
		}
	}

	const totalCards = Math.max(0, model.totalActiveCount - excludedCount);

	return {
		count: {
			status: "ok",
			dueReviewCount,
			dueNewCount,
			totalDueToday: dueReviewCount + dueNewCount,
			totalCards,
			warnings: [],
			reviewedTodayCount,
			againTodayCount,
			relearningCount,
			lapsedCardCount,
			strongCount,
			totalActiveCards: totalCards,
		},
		today,
		todayReviewCountByCardId,
		dueNewCardKeys,
	};
}

interface FlashcardsProjectionResult {
	count: PluginCardLoadCount;
	today: string;
	todayReviewCountByPropId: Map<string, number>;
	recentAgainCountByPropId: Map<string, number>;
	recentHardCountByPropId: Map<string, number>;
	dueNewPropIds: Set<string>;
}

function projectFlashcards(
	model: NormalizedFlashcardsStore,
	nowMs: number,
	excludedPropIds?: ReadonlySet<string>,
): FlashcardsProjectionResult {
	const today = studyDay(nowMs, model.dayStart);
	const { start: dayStartMs, end: dayEndMs } = dayBounds(nowMs, model.dayStart);

	let totalCards = 0;
	let dueReviewCount = 0;
	let strongCount = 0;
	let relearningCount = 0;
	let lapsedCardCount = 0;
	for (const prop of model.activePropsById.values()) {
		if (excludedPropIds?.has(prop.id)) continue;
		totalCards += 1;
		const schedule = prop.schedule;
		const isDue = schedule.state !== 0 && isFsrsScheduleDue(schedule, nowMs, today);
		if (isDue) {
			dueReviewCount += 1;
		}
		if (isCardStrong(schedule, isDue)) {
			strongCount += 1;
		}
		if (schedule.state === 3) {
			relearningCount += 1;
		}
		if (schedule.lapsed) {
			lapsedCardCount += 1;
		}
	}

	const usedByDeck = new Map<string, number>();
	for (const deck of model.validDecks) {
		usedByDeck.set(deck.id, 0);
	}
	let introducedTodayTotal = 0;
	let reviewedTodayCount = 0;
	let againTodayCount = 0;
	const todayReviewCountByPropId = new Map<string, number>();
	const recentAgainCountByPropId = new Map<string, number>();
	const recentHardCountByPropId = new Map<string, number>();
	const recentWindowStartMs = nowMs - RECENT_REVIEW_WINDOW_MS;

	for (const review of model.reviews) {
		if (review.propositionId && review.at >= recentWindowStartMs && review.at <= nowMs) {
			if (review.rating === 1) {
				recentAgainCountByPropId.set(
					review.propositionId,
					(recentAgainCountByPropId.get(review.propositionId) ?? 0) + 1,
				);
			} else if (review.rating === 2) {
				recentHardCountByPropId.set(
					review.propositionId,
					(recentHardCountByPropId.get(review.propositionId) ?? 0) + 1,
				);
			}
		}
		if (review.at < dayStartMs || review.at >= dayEndMs) continue;
		reviewedTodayCount += 1;
		if (review.rating === 1) {
			againTodayCount += 1;
		}
		if (review.propositionId) {
			todayReviewCountByPropId.set(
				review.propositionId,
				(todayReviewCountByPropId.get(review.propositionId) ?? 0) + 1,
			);
		}
		if (review.introduced) {
			introducedTodayTotal += 1;
			for (const deckId of review.deckIds) {
				if (usedByDeck.has(deckId)) {
					usedByDeck.set(deckId, (usedByDeck.get(deckId) ?? 0) + 1);
				}
			}
		}
	}

	let dueNewCount = 0;
	const dueNewPropIds = new Set<string>();
	if (model.validDecks.length > 0) {
		// Megegyezik a flashcards/src/backend.cjs next-review többpaklis determinisztikus szimulációjával
		const simulated = new Map(usedByDeck);
		for (const deck of model.validDecks) {
			for (const propId of deck.propositionIds) {
				if ((simulated.get(deck.id) ?? 0) >= deck.newLimit) break;
				if (excludedPropIds?.has(propId)) continue;
				const prop = model.activePropsById.get(propId);
				if (!prop || prop.schedule.state !== 0 || dueNewPropIds.has(propId)) continue;
				dueNewPropIds.add(propId);
				dueNewCount += 1;
				const memberDecks = model.propToDeckIds.get(propId) ?? [];
				for (const memberDeckId of memberDecks) {
					if (simulated.has(memberDeckId)) {
						simulated.set(memberDeckId, (simulated.get(memberDeckId) ?? 0) + 1);
					}
				}
			}
		}
	} else {
		const remainingLimit = Math.max(0, DEFAULT_NEW_LIMIT - introducedTodayTotal);
		for (const prop of model.activePropsById.values()) {
			if (dueNewPropIds.size >= remainingLimit) break;
			if (excludedPropIds?.has(prop.id)) continue;
			if (prop.schedule.state === 0) {
				dueNewPropIds.add(prop.id);
				dueNewCount += 1;
			}
		}
	}

	return {
		count: {
			status: "ok",
			dueReviewCount,
			dueNewCount,
			totalDueToday: dueReviewCount + dueNewCount,
			totalCards,
			warnings: [],
			reviewedTodayCount,
			againTodayCount,
			relearningCount,
			lapsedCardCount,
			strongCount,
			totalActiveCards: totalCards,
		},
		today,
		todayReviewCountByPropId,
		recentAgainCountByPropId,
		recentHardCountByPropId,
		dueNewPropIds,
	};
}

function buildExternalCardLoadSummary(
	imageOcclusion: PluginCardLoadCount,
	flashcards: PluginCardLoadCount,
	activeCourseBreakdown?: ActiveCourseCardBreakdownItem[],
): ExternalCardLoadSummary {
	const summary: ExternalCardLoadSummary = {
		imageOcclusion,
		flashcards,
		totalDueToday: imageOcclusion.totalDueToday + flashcards.totalDueToday,
	};
	if (imageOcclusion.status === "ok" || flashcards.status === "ok") {
		summary.reviewedTodayCount =
			(imageOcclusion.reviewedTodayCount ?? 0) + (flashcards.reviewedTodayCount ?? 0);
		summary.againTodayCount =
			(imageOcclusion.againTodayCount ?? 0) + (flashcards.againTodayCount ?? 0);
		summary.relearningCount =
			(imageOcclusion.relearningCount ?? 0) + (flashcards.relearningCount ?? 0);
		summary.lapsedCardCount =
			(imageOcclusion.lapsedCardCount ?? 0) + (flashcards.lapsedCardCount ?? 0);
		summary.strongCount =
			(imageOcclusion.strongCount ?? 0) + (flashcards.strongCount ?? 0);
		summary.totalActiveCards =
			(imageOcclusion.totalActiveCards ?? 0) + (flashcards.totalActiveCards ?? 0);
	}
	if (activeCourseBreakdown && activeCourseBreakdown.length > 0) {
		summary.activeCourseBreakdown = activeCourseBreakdown;
	}
	return summary;
}

function safeCourseSegment(courseId: string): string | null {
	try {
		return validateSafePathSegment(courseId, "courseId");
	} catch {
		return null;
	}
}

function buildNormalizedCourseNameSet(course: CourseCardHealthInput): Set<string> {
	const set = new Set<string>();
	const mainNorm = normalizeMatchText(course.name);
	if (mainNorm.length > 0) {
		set.add(mainNorm);
	}
	if (Array.isArray(course.subjectAliases)) {
		for (const alias of course.subjectAliases) {
			if (typeof alias !== "string") continue;
			const aliasNorm = normalizeMatchText(alias);
			if (aliasNorm.length > 0) {
				set.add(aliasNorm);
			}
		}
	}
	return set;
}

interface CourseMatchSpec {
	course: CourseCardHealthInput;
	expired: boolean;
	safeCourseId: string | null;
	normNames: Set<string>;
}

interface CourseIoMatchBucket {
	cardsByKey: Map<string, NormalizedIoCard>;
	realCardIds: Set<string>;
}

interface ResolvedCardOwnership {
	topicFcPropIdsByTopicId: Map<string, Set<string>>;
	courseFcPropIdsByCourseId: Map<string, Set<string>>;
	courseIoByCourseId: Map<string, CourseIoMatchBucket>;
	excludedFcPropIds: Set<string>;
	excludedIoCards: Set<NormalizedIoCard>;
}

function buildCourseMatchSpecs(courses: readonly CourseCardHealthInput[]): CourseMatchSpec[] {
	return courses.map((course) => ({
		course,
		expired: course.expired === true,
		safeCourseId: safeCourseSegment(course.id),
		normNames: buildNormalizedCourseNameSet(course),
	}));
}

function matchesIoCardCourse(
	ioModel: NormalizedImageOcclusionStore,
	card: NormalizedIoCard,
	spec: CourseMatchSpec,
): boolean {
	const noteCourseSeg = card.noteId ? ioModel.noteExternalCourseIdByNoteId.get(card.noteId) : undefined;
	if (spec.safeCourseId !== null && noteCourseSeg === spec.safeCourseId) {
		return true;
	}
	const hasEpKey = card.noteId ? ioModel.noteHasEpExternalKey.has(card.noteId) : false;
	if (!hasEpKey && spec.normNames.size > 0) {
		const deckNorm = ioModel.deckNormNames.get(card.deckId) ?? "";
		if (deckNorm.length > 0 && spec.normNames.has(deckNorm)) {
			return true;
		}
	}
	return false;
}

function resolveCardOwnership(input: {
	ioModel: NormalizedImageOcclusionStore | null;
	fcModel: NormalizedFlashcardsStore | null;
	courseSpecs: readonly CourseMatchSpec[];
	topics: readonly TopicCardHealthInput[];
}): ResolvedCardOwnership {
	const { ioModel, fcModel, courseSpecs, topics } = input;
	const topicFcPropIdsByTopicId = new Map<string, Set<string>>();
	const courseFcPropIdsByCourseId = new Map<string, Set<string>>();
	const courseIoByCourseId = new Map<string, CourseIoMatchBucket>();
	const excludedFcPropIds = new Set<string>();
	const excludedIoCards = new Set<NormalizedIoCard>();

	// 1. Flashcards: Topic (Tier 0 explicit -> Tier 1 graph -> Tier 2 session) and Course (Tier 0 + topic union + deck name/alias)
	if (fcModel) {
		const topicById = new Map<string, TopicCardHealthInput>(topics.map((t) => [t.id, t]));
		const courseSpecById = new Map<string, CourseMatchSpec>(courseSpecs.map((s) => [s.course.id, s]));
		const deckById = new Map<string, NormalizedFcDeck>(fcModel.validDecks.map((d) => [d.id, d]));

		const tier0ClaimedPropIds = new Set<string>();
		const tier1ClaimedPropIds = new Set<string>();
		const courseTopicFcPropIds = new Map<string, Set<string>>();
		const courseTier0FcPropIds = new Map<string, Set<string>>();

		const addToCourseMap = (map: Map<string, Set<string>>, courseId: string, propId: string): void => {
			let set = map.get(courseId);
			if (!set) {
				set = new Set<string>();
				map.set(courseId, set);
			}
			set.add(propId);
		};

		for (const topic of topics) {
			topicFcPropIdsByTopicId.set(topic.id, new Set<string>());
		}

		// Tier 0: explicit ownership via proposition.freezeMeta or deck.meta (before Tier 1 graph and Tier 2 deck.sourceId)
		// Precedence: prop.freezeMeta.topicId -> prop.freezeMeta.courseId -> deck.meta.topicId -> deck.meta.courseId
		for (const prop of fcModel.activePropsById.values()) {
			const propTopicId = prop.freezeMeta?.topicId;
			if (propTopicId && topicById.has(propTopicId)) {
				const ownerTopic = topicById.get(propTopicId)!;
				topicFcPropIdsByTopicId.get(ownerTopic.id)!.add(prop.id);
				addToCourseMap(courseTopicFcPropIds, ownerTopic.courseId, prop.id);
				tier0ClaimedPropIds.add(prop.id);
				continue;
			}

			const propCourseId = prop.freezeMeta?.courseId;
			if (propCourseId && courseSpecById.has(propCourseId)) {
				addToCourseMap(courseTier0FcPropIds, propCourseId, prop.id);
				tier0ClaimedPropIds.add(prop.id);
				continue;
			}

			const memberDeckIds = fcModel.propToDeckIds.get(prop.id) ?? [];

			let matchedDeckTopic = false;
			for (const deckId of memberDeckIds) {
				const deckTopicId = deckById.get(deckId)?.meta?.topicId;
				if (deckTopicId && topicById.has(deckTopicId)) {
					const ownerTopic = topicById.get(deckTopicId)!;
					topicFcPropIdsByTopicId.get(ownerTopic.id)!.add(prop.id);
					addToCourseMap(courseTopicFcPropIds, ownerTopic.courseId, prop.id);
					matchedDeckTopic = true;
				}
			}
			if (matchedDeckTopic) {
				tier0ClaimedPropIds.add(prop.id);
				continue;
			}

			let matchedDeckCourse = false;
			for (const deckId of memberDeckIds) {
				const deckCourseId = deckById.get(deckId)?.meta?.courseId;
				if (deckCourseId && courseSpecById.has(deckCourseId)) {
					addToCourseMap(courseTier0FcPropIds, deckCourseId, prop.id);
					matchedDeckCourse = true;
				}
			}
			if (matchedDeckCourse) {
				tier0ClaimedPropIds.add(prop.id);
			}
		}

		// Tier 1: active graph-origin prop, prop.id in (linkedNodeIds union derivedNodeIds), skipping Tier 0 claimed props
		for (const topic of topics) {
			const propIds = topicFcPropIdsByTopicId.get(topic.id)!;
			for (const nodeId of topic.linkedNodeIds) {
				if (tier0ClaimedPropIds.has(nodeId)) continue;
				const prop = fcModel.activePropsById.get(nodeId);
				if (prop && prop.origin === "graph") {
					propIds.add(prop.id);
					tier1ClaimedPropIds.add(prop.id);
				}
			}
			for (const nodeId of topic.derivedNodeIds) {
				if (tier0ClaimedPropIds.has(nodeId)) continue;
				const prop = fcModel.activePropsById.get(nodeId);
				if (prop && prop.origin === "graph") {
					propIds.add(prop.id);
					tier1ClaimedPropIds.add(prop.id);
				}
			}
		}

		// Tier 2: active prop from any deck where deck.sourceId in linkedSessionIds, skipping Tier 0 and global Tier 1 props
		for (const topic of topics) {
			const propIds = topicFcPropIdsByTopicId.get(topic.id)!;
			for (const sessionId of topic.linkedSessionIds) {
				const decks = fcModel.decksBySourceId.get(sessionId);
				if (!decks) continue;
				for (const deck of decks) {
					for (const propId of deck.propositionIds) {
						if (tier0ClaimedPropIds.has(propId) || tier1ClaimedPropIds.has(propId)) continue;
						if (!fcModel.activePropsById.has(propId)) continue;
						propIds.add(propId);
					}
				}
			}
			if (propIds.size === 0) continue;
			for (const propId of propIds) {
				addToCourseMap(courseTopicFcPropIds, topic.courseId, propId);
			}
		}

		const activeFcPropIds = new Set<string>();
		const expiredFcPropIds = new Set<string>();

		for (const spec of courseSpecs) {
			const courseFcPropIds = new Set<string>(courseTopicFcPropIds.get(spec.course.id));
			const tier0CourseProps = courseTier0FcPropIds.get(spec.course.id);
			if (tier0CourseProps) {
				for (const propId of tier0CourseProps) {
					courseFcPropIds.add(propId);
				}
			}
			if (spec.normNames.size > 0) {
				for (const deck of fcModel.validDecks) {
					if (deck.nameNorm.length === 0 || !spec.normNames.has(deck.nameNorm)) continue;
					for (const propId of deck.propositionIds) {
						if (tier0ClaimedPropIds.has(propId)) continue;
						if (fcModel.activePropsById.has(propId)) {
							courseFcPropIds.add(propId);
						}
					}
				}
			}
			courseFcPropIdsByCourseId.set(spec.course.id, courseFcPropIds);
			const targetSet = spec.expired ? expiredFcPropIds : activeFcPropIds;
			for (const propId of courseFcPropIds) {
				targetSet.add(propId);
			}
		}

		// Exclude propositions owned exclusively by expired course(s) from active daily totals
		for (const propId of expiredFcPropIds) {
			if (!activeFcPropIds.has(propId)) {
				excludedFcPropIds.add(propId);
			}
		}
	}

	// 2. Image-Occlusion: egyetlen bejárás a Tier 1 + Tier 2 predikátummal (0 duplikált logika)
	if (ioModel && courseSpecs.length > 0) {
		for (const spec of courseSpecs) {
			courseIoByCourseId.set(spec.course.id, {
				cardsByKey: new Map<string, NormalizedIoCard>(),
				realCardIds: new Set<string>(),
			});
		}

		for (const card of ioModel.cardsInValidDecks) {
			let matchedActive = false;
			let matchedExpired = false;
			for (const spec of courseSpecs) {
				if (!matchesIoCardCourse(ioModel, card, spec)) continue;
				if (spec.expired) matchedExpired = true;
				else matchedActive = true;
				const bucket = courseIoByCourseId.get(spec.course.id)!;
				if (!bucket.cardsByKey.has(card.dedupKey)) {
					bucket.cardsByKey.set(card.dedupKey, card);
					if (card.id) {
						bucket.realCardIds.add(card.id);
					}
				}
			}
			if (matchedExpired && !matchedActive) {
				excludedIoCards.add(card);
			}
		}
	}

	return {
		topicFcPropIdsByTopicId,
		courseFcPropIdsByCourseId,
		courseIoByCourseId,
		excludedFcPropIds,
		excludedIoCards,
	};
}

function computeTopicAndCourseCardHealth(input: {
	nowMs: number;
	ioModel: NormalizedImageOcclusionStore | null;
	ioProjection: ImageOcclusionProjectionResult | null;
	fcModel: NormalizedFlashcardsStore | null;
	fcProjection: FlashcardsProjectionResult | null;
	courseSpecs: readonly CourseMatchSpec[];
	topics: readonly TopicCardHealthInput[];
	ownership: ResolvedCardOwnership;
}): {
	topicHealthByTopicId: Map<string, TopicCardHealth>;
	courseHealthByCourseId: Map<string, CourseCardHealth>;
	activeCourseBreakdown: ActiveCourseCardBreakdownItem[];
} {
	const { nowMs, ioModel, ioProjection, fcModel, fcProjection, courseSpecs, topics, ownership } = input;
	const topicHealthByTopicId = new Map<string, TopicCardHealth>();
	const courseHealthByCourseId = new Map<string, CourseCardHealth>();
	const activeCourseBreakdown: ActiveCourseCardBreakdownItem[] = [];

	// 1. Topic Card Health — kizárólag Core Flashcards (0 image-occlusion találgatás)
	if (fcModel && fcProjection) {
		for (const topic of topics) {
			const propIds = ownership.topicFcPropIdsByTopicId.get(topic.id);
			if (!propIds || propIds.size === 0) continue;

			let dueCount = 0;
			let strongCount = 0;
			let relearningCount = 0;
			let lapsedCount = 0;
			let reviewedTodayCount = 0;
			let totalLapses = 0;
			let recentAgainCount = 0;
			let recentHardCount = 0;

			for (const propId of propIds) {
				const prop = fcModel.activePropsById.get(propId)!;
				const schedule = prop.schedule;
				const isDue = schedule.state !== 0 && isFsrsScheduleDue(schedule, nowMs, fcProjection.today);
				if (isDue) dueCount += 1;
				if (isCardStrong(schedule, isDue)) strongCount += 1;
				if (schedule.state === 3) relearningCount += 1;
				if (schedule.lapsed) lapsedCount += 1;
				totalLapses += schedule.lapses;
				reviewedTodayCount += fcProjection.todayReviewCountByPropId.get(propId) ?? 0;
				recentAgainCount += fcProjection.recentAgainCountByPropId.get(propId) ?? 0;
				recentHardCount += fcProjection.recentHardCountByPropId.get(propId) ?? 0;
			}

			const isWobbling =
				relearningCount > 0 || recentAgainCount > 0 || lapsedCount >= 2 || recentHardCount >= 2;

			topicHealthByTopicId.set(topic.id, {
				totalCards: propIds.size,
				dueCount,
				strongCount,
				relearningCount,
				lapsedCount,
				reviewedTodayCount,
				totalLapses,
				recentAgainCount,
				recentHardCount,
				isWobbling,
			});
		}
	}

	// 2. Course Card Health (minden kurzusnak, lejártaknak is!) + Active Course Breakdown (csak aktívaknak!)
	if (fcModel || ioModel) {
		for (const spec of courseSpecs) {
			const course = spec.course;

			let fcTotal = 0;
			let flashcardsDue = 0;
			let fcBreakdownDue = 0;
			let fcStrong = 0;
			let fcRelearning = 0;
			let fcLapsed = 0;
			let fcReviewedToday = 0;

			if (fcModel && fcProjection) {
				const courseFcPropIds = ownership.courseFcPropIdsByCourseId.get(course.id);
				if (courseFcPropIds) {
					fcTotal = courseFcPropIds.size;
					for (const propId of courseFcPropIds) {
						const prop = fcModel.activePropsById.get(propId)!;
						const schedule = prop.schedule;
						const isDue = schedule.state !== 0 && isFsrsScheduleDue(schedule, nowMs, fcProjection.today);
						if (isDue) {
							flashcardsDue += 1;
							fcBreakdownDue += 1;
						} else if (schedule.state === 0 && fcProjection.dueNewPropIds.has(propId)) {
							fcBreakdownDue += 1;
						}
						if (isCardStrong(schedule, isDue)) fcStrong += 1;
						if (schedule.state === 3) fcRelearning += 1;
						if (schedule.lapsed) fcLapsed += 1;
						fcReviewedToday += fcProjection.todayReviewCountByPropId.get(propId) ?? 0;
					}
				}
			}

			let ioTotal = 0;
			let imageOcclusionDue = 0;
			let ioBreakdownDue = 0;
			let ioStrong = 0;
			let ioRelearning = 0;
			let ioLapsed = 0;
			let ioReviewedToday = 0;

			if (ioModel && ioProjection) {
				const bucket = ownership.courseIoByCourseId.get(course.id);
				if (bucket) {
					ioTotal = bucket.cardsByKey.size;
					for (const card of bucket.cardsByKey.values()) {
						const schedule = card.schedule;
						const isDue = schedule.state !== 0 && isFsrsScheduleDue(schedule, nowMs, ioProjection.today);
						if (isDue) {
							imageOcclusionDue += 1;
							ioBreakdownDue += 1;
						} else if (schedule.state === 0 && ioProjection.dueNewCardKeys.has(card.dedupKey)) {
							ioBreakdownDue += 1;
						}
						if (isCardStrong(schedule, isDue)) ioStrong += 1;
						if (schedule.state === 3) ioRelearning += 1;
						if (schedule.lapsed) ioLapsed += 1;
					}
					for (const cardId of bucket.realCardIds) {
						ioReviewedToday += ioProjection.todayReviewCountByCardId.get(cardId) ?? 0;
					}
				}
			}

			const totalCards = fcTotal + ioTotal;
			if (totalCards === 0) continue;

			courseHealthByCourseId.set(course.id, {
				totalCards,
				dueCount: flashcardsDue + imageOcclusionDue,
				strongCount: fcStrong + ioStrong,
				relearningCount: fcRelearning + ioRelearning,
				lapsedCount: fcLapsed + ioLapsed,
				reviewedTodayCount: fcReviewedToday + ioReviewedToday,
				flashcardsDue,
				imageOcclusionDue,
			});

			if (!spec.expired) {
				const totalDue = fcBreakdownDue + ioBreakdownDue;
				if (totalDue > 0) {
					activeCourseBreakdown.push({
						courseId: course.id,
						courseName: course.name,
						flashcardsDue: fcBreakdownDue,
						imageOcclusionDue: ioBreakdownDue,
						totalDue,
					});
				}
			}
		}
	}

	activeCourseBreakdown.sort((a, b) => b.totalDue - a.totalDue || a.courseName.localeCompare(b.courseName, "hu"));

	return { topicHealthByTopicId, courseHealthByCourseId, activeCourseBreakdown };
}

/**
 * Szigorúan read-only, fstat-(mtimeMs,size) alapú cache-elt FSRS-6 olvasó
 * az image-occlusion (store.json) és a core flashcards (flashcards.json) pluginokhoz.
 * Csak normalizált nyers fájlmodelleket cache-el (soha nem időfüggő vetületeket!),
 * soha nem ír fájlrendszerbe és soha nem dob kivételt.
 */
export class ExternalCardSyncReader {
	readonly learningDirectory: string;
	private ioCache: CachedModelEntry<NormalizedImageOcclusionStore> | null = null;
	private fcCache: CachedModelEntry<NormalizedFlashcardsStore> | null = null;
	private readonly readFileFn: (filePath: string, maxBytes: number) => ReadUtf8BoundedOutcome;

	constructor(learningDirectory: string, options?: ExternalCardSyncReaderOptions) {
		this.learningDirectory = typeof learningDirectory === "string" && learningDirectory.trim()
			? path.resolve(learningDirectory)
			: "";
		this.readFileFn = options?.readFile ?? readUtf8BoundedWithRetry;
	}

	private readCachedModel<T>(
		segments: readonly string[],
		label: string,
		getCache: () => CachedModelEntry<T> | null,
		setCache: (entry: CachedModelEntry<T> | null) => void,
		normalize: (parsed: Record<string, unknown>) => NormalizeOutcome<T>,
	): ModelReadOutcome<T> {
		const fileCheck = resolveSafeSegments(this.learningDirectory, segments);
		if (!fileCheck.ok) {
			setCache(null);
			if (fileCheck.reason === "enoent") {
				return { kind: "unavailable" };
			}
			return {
				kind: "error",
				warning: `${label} kihagyva biztonsági okból (${fileCheck.reason}).`,
			};
		}

		if (fileCheck.stat.size > MAX_CARD_LOAD_FILE_BYTES) {
			setCache(null);
			return {
				kind: "error",
				warning: `${label} meghaladja a 10 MiB fájlméret-korlátot.`,
			};
		}

		const cached = getCache();
		if (cached && cached.mtimeMs === fileCheck.stat.mtimeMs && cached.size === fileCheck.stat.size) {
			return { kind: "ok", model: cached.value };
		}

		const rawRead = this.readFileFn(fileCheck.fullPath, MAX_CARD_LOAD_FILE_BYTES);
		if (!rawRead.ok) {
			if (rawRead.reason === "enoent") {
				setCache(null);
				return { kind: "unavailable" };
			}
			if (rawRead.reason === "too_large") {
				setCache(null);
				return {
					kind: "error",
					warning: `${label} meghaladja a 10 MiB fájlméret-korlátot.`,
				};
			}
			// Tranziens read_error (pl. EBUSY/EPERM retry után): visszaesés a korábbi érvényes cache-re
			if (cached) {
				return { kind: "ok", model: cached.value };
			}
			return {
				kind: "error",
				warning: `${label} nem olvasható.`,
			};
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(rawRead.text);
		} catch {
			setCache(null);
			return {
				kind: "error",
				warning: `Sérült JSON a(z) ${label} fájlban.`,
			};
		}

		try {
			assertNoForbiddenKeys(parsed);
		} catch {
			setCache(null);
			return {
				kind: "error",
				warning: `Tiltott JSON kulcs a(z) ${label} fájlban.`,
			};
		}

		if (!isPlainObject(parsed)) {
			setCache(null);
			return {
				kind: "error",
				warning: `Érvénytelen legfelső szintű formátum a(z) ${label} fájlban.`,
			};
		}

		let normalized: NormalizeOutcome<T>;
		try {
			normalized = normalize(parsed);
		} catch {
			setCache(null);
			return {
				kind: "error",
				warning: `Váratlan feldolgozási hiba a(z) ${label} olvasásakor.`,
			};
		}

		if (!normalized.ok) {
			setCache(null);
			return {
				kind: "error",
				warning: normalized.warning,
			};
		}

		setCache({
			mtimeMs: rawRead.mtimeMs,
			size: rawRead.size,
			value: normalized.model,
		});
		return { kind: "ok", model: normalized.model };
	}

	readCardLoad(now?: Date): ExternalCardLoadSummary {
		const nowMs = now instanceof Date && Number.isFinite(now.getTime()) ? now.getTime() : Date.now();
		const ioRead = this.readCachedModel(
			IO_STORE_SEGMENTS,
			"image-occlusion store.json",
			() => this.ioCache,
			(entry) => {
				this.ioCache = entry;
			},
			normalizeImageOcclusionStore,
		);
		const fcRead = this.readCachedModel(
			FC_STORE_SEGMENTS,
			"flashcards.json",
			() => this.fcCache,
			(entry) => {
				this.fcCache = entry;
			},
			normalizeFlashcardsStore,
		);

		const imageOcclusion =
			ioRead.kind === "ok"
				? projectImageOcclusion(ioRead.model, nowMs).count
				: ioRead.kind === "unavailable"
					? emptyCount("unavailable")
					: emptyCount("error", [ioRead.warning]);
		const flashcards =
			fcRead.kind === "ok"
				? projectFlashcards(fcRead.model, nowMs).count
				: fcRead.kind === "unavailable"
					? emptyCount("unavailable")
					: emptyCount("error", [fcRead.warning]);

		return buildExternalCardLoadSummary(imageOcclusion, flashcards);
	}

	readSnapshotProjection(input: {
		now?: Date;
		courses: readonly CourseCardHealthInput[];
		topics: readonly TopicCardHealthInput[];
	}): ExternalCardProjection {
		const nowMs = input.now instanceof Date && Number.isFinite(input.now.getTime()) ? input.now.getTime() : Date.now();
		const ioRead = this.readCachedModel(
			IO_STORE_SEGMENTS,
			"image-occlusion store.json",
			() => this.ioCache,
			(entry) => {
				this.ioCache = entry;
			},
			normalizeImageOcclusionStore,
		);
		const fcRead = this.readCachedModel(
			FC_STORE_SEGMENTS,
			"flashcards.json",
			() => this.fcCache,
			(entry) => {
				this.fcCache = entry;
			},
			normalizeFlashcardsStore,
		);

		const ioModel = ioRead.kind === "ok" ? ioRead.model : null;
		const fcModel = fcRead.kind === "ok" ? fcRead.model : null;

		const courseSpecs = buildCourseMatchSpecs(input.courses);
		const ownership = resolveCardOwnership({
			ioModel,
			fcModel,
			courseSpecs,
			topics: input.topics,
		});

		const ioProjection = ioModel ? projectImageOcclusion(ioModel, nowMs, ownership.excludedIoCards) : null;
		const fcProjection = fcModel ? projectFlashcards(fcModel, nowMs, ownership.excludedFcPropIds) : null;

		const imageOcclusion =
			ioRead.kind === "ok"
				? ioProjection!.count
				: ioRead.kind === "unavailable"
					? emptyCount("unavailable")
					: emptyCount("error", [ioRead.warning]);
		const flashcards =
			fcRead.kind === "ok"
				? fcProjection!.count
				: fcRead.kind === "unavailable"
					? emptyCount("unavailable")
					: emptyCount("error", [fcRead.warning]);

		const { topicHealthByTopicId, courseHealthByCourseId, activeCourseBreakdown } = computeTopicAndCourseCardHealth({
			nowMs,
			ioModel,
			ioProjection,
			fcModel,
			fcProjection,
			courseSpecs,
			topics: input.topics,
			ownership,
		});
		const summary = buildExternalCardLoadSummary(imageOcclusion, flashcards, activeCourseBreakdown);

		return {
			summary,
			topicHealthByTopicId,
			courseHealthByCourseId,
		};
	}
}

/**
 * Szigorúan read-only FSRS-6 napi kártyaterhelés összesítő az image-occlusion és a core flashcards pluginokból.
 * Soha nem ír fájlrendszerbe és soha nem dob kivételt.
 */
export function readExternalCardLoad(learnHarnessDataRoot: string, now?: Date): ExternalCardLoadSummary {
	return new ExternalCardSyncReader(learnHarnessDataRoot).readCardLoad(now);
}
