import * as fs from "node:fs";
import * as path from "node:path";
import { normalizeMatchText } from "./external-sync.ts";
import { dayBounds, studyDay } from "./fsrs-practice.ts";
import { assertNoForbiddenKeys, isPlainObject, validateSafePathSegment } from "./store.ts";
import {
	DEFAULT_DAY_START_HOUR,
	type CourseCardHealth,
	type ExternalCardLoadSummary,
	type PluginCardLoadCount,
	type TopicCardHealth,
} from "./types.ts";

export type {
	CourseCardHealth,
	ExternalCardLoadSummary,
	PluginCardLoadCount,
	TopicCardHealth,
};

const MAX_CARD_LOAD_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_NEW_LIMIT = 20;
const STRONG_STABILITY_THRESHOLD_DAYS = 3;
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

interface NormalizedFcProp {
	id: string;
	origin: string;
	schedule: NormalizedFsrsSchedule;
}

interface NormalizedFcDeck {
	id: string;
	newLimit: number;
	nameNorm: string;
	sourceId: string | null;
	propositionIds: string[];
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
	return {
		state,
		due: typeof raw.due === "number" && Number.isFinite(raw.due) ? raw.due : null,
		dueDay: typeof raw.dueDay === "string" && DUE_DAY_RE.test(raw.dueDay) ? raw.dueDay : null,
		stability: typeof raw.stability === "number" && Number.isFinite(raw.stability) ? raw.stability : null,
		lapsed: typeof raw.lapses === "number" && Number.isFinite(raw.lapses) && raw.lapses > 0,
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
	for (const [propKey, propRaw] of Object.entries(parsed.propositions)) {
		if (!isPlainObject(propRaw)) continue;
		if (propRaw.archived === true || propRaw.suspended === true || propRaw.deleted === true) continue;
		if (Array.isArray(propRaw.cues)) {
			const hasActiveCue = propRaw.cues.some((cue) => isPlainObject(cue) && cue.deleted !== true);
			if (!hasActiveCue) continue;
		}
		if (!isPlainObject(propRaw.schedule) || !isValidScheduleState(propRaw.schedule.state)) continue;

		const propId = typeof propRaw.id === "string" && propRaw.id.trim() ? propRaw.id : propKey;
		if (!activePropsById.has(propId)) {
			activePropsById.set(propId, {
				id: propId,
				origin: typeof propRaw.origin === "string" ? propRaw.origin : "",
				schedule: normalizeSchedule(propRaw.schedule, propRaw.schedule.state),
			});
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
		const deck: NormalizedFcDeck = {
			id: deckRaw.id,
			newLimit,
			nameNorm,
			sourceId,
			propositionIds,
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
		reviews.push({
			at: reviewRaw.at,
			propositionId: typeof reviewRaw.propositionId === "string" ? reviewRaw.propositionId : "",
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
}

function projectImageOcclusion(
	model: NormalizedImageOcclusionStore,
	nowMs: number,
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

	let dueReviewCount = 0;
	let strongCount = 0;
	let relearningCount = 0;
	let lapsedCardCount = 0;
	const newCardsByDeck = new Map<string, number>();

	for (const card of model.cardsInValidDecks) {
		const schedule = card.schedule;
		const isDue = schedule.state !== 0 && isFsrsScheduleDue(schedule, nowMs, today);
		if (schedule.state === 0) {
			newCardsByDeck.set(card.deckId, (newCardsByDeck.get(card.deckId) ?? 0) + 1);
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

	let dueNewCount = 0;
	for (const [deckId, newLimit] of model.deckLimits) {
		const newInDeck = newCardsByDeck.get(deckId) ?? 0;
		const introToday = newIntroducedTodayByDeck.get(deckId) ?? 0;
		dueNewCount += Math.min(newInDeck, Math.max(0, newLimit - introToday));
	}

	return {
		count: {
			status: "ok",
			dueReviewCount,
			dueNewCount,
			totalDueToday: dueReviewCount + dueNewCount,
			totalCards: model.totalActiveCount,
			warnings: [],
			reviewedTodayCount,
			againTodayCount,
			relearningCount,
			lapsedCardCount,
			strongCount,
			totalActiveCards: model.totalActiveCount,
		},
		today,
		todayReviewCountByCardId,
	};
}

interface FlashcardsProjectionResult {
	count: PluginCardLoadCount;
	today: string;
	todayReviewCountByPropId: Map<string, number>;
}

function projectFlashcards(
	model: NormalizedFlashcardsStore,
	nowMs: number,
): FlashcardsProjectionResult {
	const today = studyDay(nowMs, model.dayStart);
	const { start: dayStartMs, end: dayEndMs } = dayBounds(nowMs, model.dayStart);

	const totalCards = model.activePropsById.size;
	let dueReviewCount = 0;
	let strongCount = 0;
	let relearningCount = 0;
	let lapsedCardCount = 0;
	for (const prop of model.activePropsById.values()) {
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

	for (const review of model.reviews) {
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
	if (model.validDecks.length > 0) {
		// Megegyezik a flashcards/src/backend.cjs next-review többpaklis determinisztikus szimulációjával
		const simulated = new Map(usedByDeck);
		const introduced = new Set<string>();
		for (const deck of model.validDecks) {
			for (const propId of deck.propositionIds) {
				if ((simulated.get(deck.id) ?? 0) >= deck.newLimit) break;
				const prop = model.activePropsById.get(propId);
				if (!prop || prop.schedule.state !== 0 || introduced.has(propId)) continue;
				introduced.add(propId);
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
		let newPropCount = 0;
		for (const prop of model.activePropsById.values()) {
			if (prop.schedule.state === 0) newPropCount += 1;
		}
		dueNewCount = Math.min(newPropCount, Math.max(0, DEFAULT_NEW_LIMIT - introducedTodayTotal));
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
	};
}

function buildExternalCardLoadSummary(
	imageOcclusion: PluginCardLoadCount,
	flashcards: PluginCardLoadCount,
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

function computeTopicAndCourseCardHealth(input: {
	nowMs: number;
	ioModel: NormalizedImageOcclusionStore | null;
	ioProjection: ImageOcclusionProjectionResult | null;
	fcModel: NormalizedFlashcardsStore | null;
	fcProjection: FlashcardsProjectionResult | null;
	courses: readonly CourseCardHealthInput[];
	topics: readonly TopicCardHealthInput[];
}): {
	topicHealthByTopicId: Map<string, TopicCardHealth>;
	courseHealthByCourseId: Map<string, CourseCardHealth>;
} {
	const { nowMs, ioModel, ioProjection, fcModel, fcProjection, courses, topics } = input;
	const topicHealthByTopicId = new Map<string, TopicCardHealth>();
	const courseHealthByCourseId = new Map<string, CourseCardHealth>();
	const courseTopicFcPropIds = new Map<string, Set<string>>();

	// 1. Topic Card Health — kizárólag Core Flashcards (0 image-occlusion találgatás)
	if (fcModel && fcProjection) {
		const tier1ClaimedPropIds = new Set<string>();
		const topicPropIdsByTopicId = new Map<string, Set<string>>();

		// Tier 1: aktív graph-origin prop, prop.id ∈ (linkedNodeIds ∪ derivedNodeIds)
		for (const topic of topics) {
			const propIds = new Set<string>();
			for (const nodeId of topic.linkedNodeIds) {
				const prop = fcModel.activePropsById.get(nodeId);
				if (prop && prop.origin === "graph") {
					propIds.add(prop.id);
					tier1ClaimedPropIds.add(prop.id);
				}
			}
			for (const nodeId of topic.derivedNodeIds) {
				const prop = fcModel.activePropsById.get(nodeId);
				if (prop && prop.origin === "graph") {
					propIds.add(prop.id);
					tier1ClaimedPropIds.add(prop.id);
				}
			}
			topicPropIdsByTopicId.set(topic.id, propIds);
		}

		// Tier 2: aktív prop bármely deckből, ahol deck.sourceId ∈ linkedSessionIds, kihagyva a globális Tier-1 propokat
		for (const topic of topics) {
			const propIds = topicPropIdsByTopicId.get(topic.id)!;
			for (const sessionId of topic.linkedSessionIds) {
				const decks = fcModel.decksBySourceId.get(sessionId);
				if (!decks) continue;
				for (const deck of decks) {
					for (const propId of deck.propositionIds) {
						if (tier1ClaimedPropIds.has(propId)) continue;
						if (!fcModel.activePropsById.has(propId)) continue;
						propIds.add(propId);
					}
				}
			}

			if (propIds.size === 0) continue;

			let courseSet = courseTopicFcPropIds.get(topic.courseId);
			if (!courseSet) {
				courseSet = new Set<string>();
				courseTopicFcPropIds.set(topic.courseId, courseSet);
			}

			let dueCount = 0;
			let strongCount = 0;
			let relearningCount = 0;
			let lapsedCount = 0;
			let reviewedTodayCount = 0;

			for (const propId of propIds) {
				courseSet.add(propId);
				const prop = fcModel.activePropsById.get(propId)!;
				const schedule = prop.schedule;
				const isDue = schedule.state !== 0 && isFsrsScheduleDue(schedule, nowMs, fcProjection.today);
				if (isDue) dueCount += 1;
				if (isCardStrong(schedule, isDue)) strongCount += 1;
				if (schedule.state === 3) relearningCount += 1;
				if (schedule.lapsed) lapsedCount += 1;
				reviewedTodayCount += fcProjection.todayReviewCountByPropId.get(propId) ?? 0;
			}

			topicHealthByTopicId.set(topic.id, {
				totalCards: propIds.size,
				dueCount,
				strongCount,
				relearningCount,
				lapsedCount,
				reviewedTodayCount,
			});
		}
	}

	// 2. Course Card Health — deduped Flashcards + Image-Occlusion
	if (fcModel || ioModel) {
		for (const course of courses) {
			const courseNormNames = buildNormalizedCourseNameSet(course);
			const safeCourseId = safeCourseSegment(course.id);

			let fcTotal = 0;
			let flashcardsDue = 0;
			let fcStrong = 0;
			let fcRelearning = 0;
			let fcLapsed = 0;
			let fcReviewedToday = 0;

			if (fcModel && fcProjection) {
				const courseFcPropIds = new Set<string>(courseTopicFcPropIds.get(course.id));
				if (courseNormNames.size > 0) {
					for (const deck of fcModel.validDecks) {
						if (deck.nameNorm.length === 0 || !courseNormNames.has(deck.nameNorm)) continue;
						for (const propId of deck.propositionIds) {
							if (fcModel.activePropsById.has(propId)) {
								courseFcPropIds.add(propId);
							}
						}
					}
				}
				fcTotal = courseFcPropIds.size;
				for (const propId of courseFcPropIds) {
					const prop = fcModel.activePropsById.get(propId)!;
					const schedule = prop.schedule;
					const isDue = schedule.state !== 0 && isFsrsScheduleDue(schedule, nowMs, fcProjection.today);
					if (isDue) flashcardsDue += 1;
					if (isCardStrong(schedule, isDue)) fcStrong += 1;
					if (schedule.state === 3) fcRelearning += 1;
					if (schedule.lapsed) fcLapsed += 1;
					fcReviewedToday += fcProjection.todayReviewCountByPropId.get(propId) ?? 0;
				}
			}

			let ioTotal = 0;
			let imageOcclusionDue = 0;
			let ioStrong = 0;
			let ioRelearning = 0;
			let ioLapsed = 0;
			let ioReviewedToday = 0;

			if (ioModel && ioProjection) {
				const courseIoCardsByKey = new Map<string, NormalizedIoCard>();
				const courseIoRealCardIds = new Set<string>();

				for (const card of ioModel.cardsInValidDecks) {
					const noteCourseSeg = card.noteId ? ioModel.noteExternalCourseIdByNoteId.get(card.noteId) : undefined;
					const tier1Match = safeCourseId !== null && noteCourseSeg === safeCourseId;
					let tier2Match = false;
					if (!tier1Match) {
						const hasEpKey = card.noteId ? ioModel.noteHasEpExternalKey.has(card.noteId) : false;
						if (!hasEpKey && courseNormNames.size > 0) {
							const deckNorm = ioModel.deckNormNames.get(card.deckId) ?? "";
							tier2Match = deckNorm.length > 0 && courseNormNames.has(deckNorm);
						}
					}
					if (!tier1Match && !tier2Match) continue;
					if (!courseIoCardsByKey.has(card.dedupKey)) {
						courseIoCardsByKey.set(card.dedupKey, card);
						if (card.id) {
							courseIoRealCardIds.add(card.id);
						}
					}
				}

				ioTotal = courseIoCardsByKey.size;
				for (const card of courseIoCardsByKey.values()) {
					const schedule = card.schedule;
					const isDue = schedule.state !== 0 && isFsrsScheduleDue(schedule, nowMs, ioProjection.today);
					if (isDue) imageOcclusionDue += 1;
					if (isCardStrong(schedule, isDue)) ioStrong += 1;
					if (schedule.state === 3) ioRelearning += 1;
					if (schedule.lapsed) ioLapsed += 1;
				}
				for (const cardId of courseIoRealCardIds) {
					ioReviewedToday += ioProjection.todayReviewCountByCardId.get(cardId) ?? 0;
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
		}
	}

	return { topicHealthByTopicId, courseHealthByCourseId };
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

		const ioProjection = ioRead.kind === "ok" ? projectImageOcclusion(ioRead.model, nowMs) : null;
		const fcProjection = fcRead.kind === "ok" ? projectFlashcards(fcRead.model, nowMs) : null;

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

		const summary = buildExternalCardLoadSummary(imageOcclusion, flashcards);
		const { topicHealthByTopicId, courseHealthByCourseId } = computeTopicAndCourseCardHealth({
			nowMs,
			ioModel: ioRead.kind === "ok" ? ioRead.model : null,
			ioProjection,
			fcModel: fcRead.kind === "ok" ? fcRead.model : null,
			fcProjection,
			courses: input.courses,
			topics: input.topics,
		});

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
