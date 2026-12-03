import * as fs from "node:fs";
import * as path from "node:path";
import { dayBounds, studyDay } from "./fsrs-practice.ts";
import { assertNoForbiddenKeys, isPlainObject } from "./store.ts";
import { DEFAULT_DAY_START_HOUR } from "./types.ts";

const MAX_CARD_LOAD_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_NEW_LIMIT = 20;
const DUE_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const RETRYABLE_READ_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
const READ_RETRY_DELAYS_MS = [30, 90] as const;

export interface PluginCardLoadCount {
	status: "ok" | "unavailable" | "error";
	dueReviewCount: number;
	dueNewCount: number;
	totalDueToday: number;
	totalCards: number;
	warnings: string[];
}

export interface ExternalCardLoadSummary {
	imageOcclusion: PluginCardLoadCount;
	flashcards: PluginCardLoadCount;
	totalDueToday: number;
}

type SafePathOutcome =
	| { ok: true; fullPath: string; stat: fs.Stats }
	| { ok: false; reason: "enoent" | "symlink" | "type_mismatch" | "escape" | "error" };

type SafeJsonReadOutcome =
	| { kind: "ok"; data: Record<string, unknown> }
	| { kind: "unavailable" }
	| { kind: "error"; warning: string };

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

function readUtf8BoundedWithRetry(filePath: string, maxBytes: number): { ok: true; text: string } | { ok: false; reason: "too_large" | "read_error" } {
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
			return { ok: true, text };
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | null)?.code;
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

function readSafeJsonFile(
	rootDir: string,
	segments: readonly string[],
	label: string,
): SafeJsonReadOutcome {
	const fileCheck = resolveSafeSegments(rootDir, segments);
	if (!fileCheck.ok) {
		if (fileCheck.reason === "enoent") {
			return { kind: "unavailable" };
		}
		return {
			kind: "error",
			warning: `${label} kihagyva biztonsági okból (${fileCheck.reason}).`,
		};
	}

	if (fileCheck.stat.size > MAX_CARD_LOAD_FILE_BYTES) {
		return {
			kind: "error",
			warning: `${label} meghaladja a 10 MiB fájlméret-korlátot.`,
		};
	}

	const rawRead = readUtf8BoundedWithRetry(fileCheck.fullPath, MAX_CARD_LOAD_FILE_BYTES);
	if (!rawRead.ok) {
		if (rawRead.reason === "too_large") {
			return {
				kind: "error",
				warning: `${label} meghaladja a 10 MiB fájlméret-korlátot.`,
			};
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
		return {
			kind: "error",
			warning: `Sérült JSON a(z) ${label} fájlban.`,
		};
	}

	try {
		assertNoForbiddenKeys(parsed);
	} catch {
		return {
			kind: "error",
			warning: `Tiltott JSON kulcs a(z) ${label} fájlban.`,
		};
	}

	if (!isPlainObject(parsed)) {
		return {
			kind: "error",
			warning: `Érvénytelen legfelső szintű formátum a(z) ${label} fájlban.`,
		};
	}

	return { kind: "ok", data: parsed };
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

/** Megegyezik az image-occlusion/src/scheduler.ts és a flashcards/src/scheduler.cjs isDue() logikájával. */
function isFsrsScheduleDue(schedule: Record<string, unknown>, nowMs: number, today: string): boolean {
	if (schedule.state === 2 && typeof schedule.dueDay === "string" && DUE_DAY_RE.test(schedule.dueDay)) {
		return today >= schedule.dueDay;
	}
	return typeof schedule.due === "number" && Number.isFinite(schedule.due) && schedule.due <= nowMs;
}

function parseImageOcclusionLoad(parsed: Record<string, unknown>, nowMs: number): PluginCardLoadCount {
	if (parsed.version !== undefined && parsed.version !== 1) {
		return emptyCount("error", [
			`Nem támogatott image-occlusion store.json verzió (${String(parsed.version)}).`,
		]);
	}
	if (!Array.isArray(parsed.decks) || !Array.isArray(parsed.cards)) {
		return emptyCount("error", ["Hiányzó vagy érvénytelen decks/cards mező az image-occlusion store.json fájlban."]);
	}
	if (parsed.logs !== undefined && !Array.isArray(parsed.logs)) {
		return emptyCount("error", ["Érvénytelen logs mező az image-occlusion store.json fájlban."]);
	}

	const settings = isPlainObject(parsed.settings) ? parsed.settings : {};
	const dayStart = resolveDayStart(settings.dayStart);
	const defaultNewLimit = readNonNegativeInt(settings.defaultNewLimit, DEFAULT_NEW_LIMIT);
	const today = studyDay(nowMs, dayStart);

	const deckLimits = new Map<string, number>();
	for (const deckRaw of parsed.decks) {
		if (!isPlainObject(deckRaw) || typeof deckRaw.id !== "string" || !deckRaw.id.trim()) continue;
		const limitSource = deckRaw.newLimit !== undefined ? deckRaw.newLimit : deckRaw.newPerDay;
		deckLimits.set(deckRaw.id, readNonNegativeInt(limitSource, defaultNewLimit));
	}

	const newIntroducedTodayByDeck = new Map<string, number>();
	const logs = Array.isArray(parsed.logs) ? parsed.logs : [];
	for (const logRaw of logs) {
		if (!isPlainObject(logRaw)) continue;
		if (logRaw.stateBefore !== 0 || typeof logRaw.deckId !== "string") continue;
		let logDay: string | null = null;
		if (typeof logRaw.studyDay === "string" && DUE_DAY_RE.test(logRaw.studyDay)) {
			logDay = logRaw.studyDay;
		} else if (typeof logRaw.reviewedAt === "number" && Number.isFinite(logRaw.reviewedAt)) {
			logDay = studyDay(logRaw.reviewedAt, dayStart);
		}
		if (logDay === today) {
			newIntroducedTodayByDeck.set(logRaw.deckId, (newIntroducedTodayByDeck.get(logRaw.deckId) ?? 0) + 1);
		}
	}

	let totalCards = 0;
	let dueReviewCount = 0;
	const newCardsByDeck = new Map<string, number>();

	for (const cardRaw of parsed.cards) {
		if (!isPlainObject(cardRaw)) continue;
		if (cardRaw.suspended === true || cardRaw.deleted === true || cardRaw.archived === true) continue;
		if (!isPlainObject(cardRaw.schedule) || !isValidScheduleState(cardRaw.schedule.state)) continue;

		totalCards += 1;
		const deckId = typeof cardRaw.deckId === "string" ? cardRaw.deckId : "";
		if (!deckLimits.has(deckId)) continue;

		if (cardRaw.schedule.state === 0) {
			newCardsByDeck.set(deckId, (newCardsByDeck.get(deckId) ?? 0) + 1);
		} else if (isFsrsScheduleDue(cardRaw.schedule, nowMs, today)) {
			dueReviewCount += 1;
		}
	}

	let dueNewCount = 0;
	for (const [deckId, newLimit] of deckLimits) {
		const newInDeck = newCardsByDeck.get(deckId) ?? 0;
		const introToday = newIntroducedTodayByDeck.get(deckId) ?? 0;
		dueNewCount += Math.min(newInDeck, Math.max(0, newLimit - introToday));
	}

	return {
		status: "ok",
		dueReviewCount,
		dueNewCount,
		totalDueToday: dueReviewCount + dueNewCount,
		totalCards,
		warnings: [],
	};
}

interface ParsedFlashcardsDeck {
	id: string;
	newLimit: number;
	propositionIds: string[];
}

function parseFlashcardsLoad(parsed: Record<string, unknown>, nowMs: number): PluginCardLoadCount {
	if (parsed.version !== undefined && parsed.version !== 1) {
		return emptyCount("error", [
			`Nem támogatott flashcards.json verzió (${String(parsed.version)}).`,
		]);
	}
	if (!isPlainObject(parsed.propositions)) {
		return emptyCount("error", ["Hiányzó vagy érvénytelen propositions mező a flashcards.json fájlban."]);
	}
	if (parsed.decks !== undefined && !Array.isArray(parsed.decks)) {
		return emptyCount("error", ["Érvénytelen decks mező a flashcards.json fájlban."]);
	}
	if (parsed.reviews !== undefined && !Array.isArray(parsed.reviews)) {
		return emptyCount("error", ["Érvénytelen reviews mező a flashcards.json fájlban."]);
	}

	const settings = isPlainObject(parsed.settings) ? parsed.settings : {};
	const dayStart = resolveDayStart(settings.dayStart);
	const today = studyDay(nowMs, dayStart);
	const { start: dayStartMs, end: dayEndMs } = dayBounds(nowMs, dayStart);

	const activeSchedulesById = new Map<string, Record<string, unknown>>();
	for (const [propKey, propRaw] of Object.entries(parsed.propositions)) {
		if (!isPlainObject(propRaw)) continue;
		if (propRaw.archived === true || propRaw.suspended === true || propRaw.deleted === true) continue;
		if (Array.isArray(propRaw.cues)) {
			const hasActiveCue = propRaw.cues.some((cue) => isPlainObject(cue) && cue.deleted !== true);
			if (!hasActiveCue) continue;
		}
		if (!isPlainObject(propRaw.schedule) || !isValidScheduleState(propRaw.schedule.state)) continue;

		const propId = typeof propRaw.id === "string" && propRaw.id.trim() ? propRaw.id : propKey;
		if (!activeSchedulesById.has(propId)) {
			activeSchedulesById.set(propId, propRaw.schedule);
		}
	}

	const totalCards = activeSchedulesById.size;
	let dueReviewCount = 0;
	for (const schedule of activeSchedulesById.values()) {
		if (schedule.state !== 0 && isFsrsScheduleDue(schedule, nowMs, today)) {
			dueReviewCount += 1;
		}
	}

	const validDecks: ParsedFlashcardsDeck[] = [];
	const propToDeckIds = new Map<string, string[]>();
	const rawDecks = Array.isArray(parsed.decks) ? parsed.decks : [];
	for (const deckRaw of rawDecks) {
		if (!isPlainObject(deckRaw) || typeof deckRaw.id !== "string" || !deckRaw.id.trim()) continue;
		const limitSource = deckRaw.newLimit !== undefined ? deckRaw.newLimit : deckRaw.newPerDay;
		const newLimit = readNonNegativeInt(limitSource, DEFAULT_NEW_LIMIT);
		const propositionIds = Array.isArray(deckRaw.propositionIds)
			? deckRaw.propositionIds.filter((id): id is string => typeof id === "string" && id.length > 0)
			: [];
		validDecks.push({ id: deckRaw.id, newLimit, propositionIds });
		for (const propId of propositionIds) {
			let list = propToDeckIds.get(propId);
			if (!list) {
				list = [];
				propToDeckIds.set(propId, list);
			}
			if (!list.includes(deckRaw.id)) {
				list.push(deckRaw.id);
			}
		}
	}

	const usedByDeck = new Map<string, number>();
	for (const deck of validDecks) {
		usedByDeck.set(deck.id, 0);
	}
	let introducedTodayTotal = 0;
	const rawReviews = Array.isArray(parsed.reviews) ? parsed.reviews : [];
	for (const reviewRaw of rawReviews) {
		if (!isPlainObject(reviewRaw)) continue;
		if (reviewRaw.introduced !== true) continue;
		if (typeof reviewRaw.at !== "number" || !Number.isFinite(reviewRaw.at)) continue;
		if (reviewRaw.at < dayStartMs || reviewRaw.at >= dayEndMs) continue;
		introducedTodayTotal += 1;
		if (Array.isArray(reviewRaw.deckIds)) {
			for (const deckId of reviewRaw.deckIds) {
				if (typeof deckId === "string" && usedByDeck.has(deckId)) {
					usedByDeck.set(deckId, (usedByDeck.get(deckId) ?? 0) + 1);
				}
			}
		}
	}

	let dueNewCount = 0;
	if (validDecks.length > 0) {
		// Megegyezik a flashcards/src/backend.cjs next-review többpaklis determinisztikus szimulációjával
		const simulated = new Map(usedByDeck);
		const introduced = new Set<string>();
		for (const deck of validDecks) {
			for (const propId of deck.propositionIds) {
				if ((simulated.get(deck.id) ?? 0) >= deck.newLimit) break;
				const schedule = activeSchedulesById.get(propId);
				if (!schedule || schedule.state !== 0 || introduced.has(propId)) continue;
				introduced.add(propId);
				dueNewCount += 1;
				const memberDecks = propToDeckIds.get(propId) ?? [];
				for (const memberDeckId of memberDecks) {
					if (simulated.has(memberDeckId)) {
						simulated.set(memberDeckId, (simulated.get(memberDeckId) ?? 0) + 1);
					}
				}
			}
		}
	} else {
		let newPropCount = 0;
		for (const schedule of activeSchedulesById.values()) {
			if (schedule.state === 0) newPropCount += 1;
		}
		dueNewCount = Math.min(newPropCount, Math.max(0, DEFAULT_NEW_LIMIT - introducedTodayTotal));
	}

	return {
		status: "ok",
		dueReviewCount,
		dueNewCount,
		totalDueToday: dueReviewCount + dueNewCount,
		totalCards,
		warnings: [],
	};
}

function readImageOcclusionCardLoad(learnHarnessDataRoot: string, nowMs: number): PluginCardLoadCount {
	const read = readSafeJsonFile(
		learnHarnessDataRoot,
		["plugins", "image-occlusion", "data", "store.json"],
		"image-occlusion store.json",
	);
	if (read.kind === "unavailable") return emptyCount("unavailable");
	if (read.kind === "error") return emptyCount("error", [read.warning]);
	try {
		return parseImageOcclusionLoad(read.data, nowMs);
	} catch {
		return emptyCount("error", ["Váratlan feldolgozási hiba az image-occlusion store.json olvasásakor."]);
	}
}

function readFlashcardsCardLoad(learnHarnessDataRoot: string, nowMs: number): PluginCardLoadCount {
	const read = readSafeJsonFile(
		learnHarnessDataRoot,
		["core-plugin-data", "flashcards", "flashcards.json"],
		"flashcards.json",
	);
	if (read.kind === "unavailable") return emptyCount("unavailable");
	if (read.kind === "error") return emptyCount("error", [read.warning]);
	try {
		return parseFlashcardsLoad(read.data, nowMs);
	} catch {
		return emptyCount("error", ["Váratlan feldolgozási hiba a flashcards.json olvasásakor."]);
	}
}

/**
 * Szigorúan read-only FSRS-6 napi kártyaterhelés összesítő az image-occlusion és a core flashcards pluginokból.
 * Soha nem ír fájlrendszerbe és soha nem dob kivételt.
 */
export function readExternalCardLoad(learnHarnessDataRoot: string, now?: Date): ExternalCardLoadSummary {
	const nowMs = now instanceof Date && Number.isFinite(now.getTime()) ? now.getTime() : Date.now();
	const imageOcclusion = readImageOcclusionCardLoad(learnHarnessDataRoot, nowMs);
	const flashcards = readFlashcardsCardLoad(learnHarnessDataRoot, nowMs);
	return {
		imageOcclusion,
		flashcards,
		totalDueToday: imageOcclusion.totalDueToday + flashcards.totalDueToday,
	};
}
