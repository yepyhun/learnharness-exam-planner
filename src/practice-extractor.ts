import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { ChatListItem, ChatRecord } from "learnharness-plugin-api";
import { studyDay, type DailyPracticeRating } from "./fsrs-practice.ts";
import { assertNoForbiddenKeys, isPlainObject, renameWithRetrySync } from "./store.ts";
import { DEFAULT_DAY_START_HOUR, type PracticeRating } from "./types.ts";

export type PracticeOutcome = "solved" | "solvedWithHints" | "movedOn" | "surrendered";
export type PracticeRung = "R0" | "R1" | "R2" | "R3" | "R4" | "R5" | null;
export type PracticeMissClass = "cue" | "discrimination" | "execution" | "careless" | "structural" | null;
export type ProblemGrade = 1 | 2 | 3; // 1=FAIL, 2=HARD, 3=CLEAN

export interface PracticeProblemDigest {
	concludeCallId: string;
	chatId: string;
	timestamp: number;
	studyDay: string;
	outcome: PracticeOutcome;
	rung: PracticeRung;
	missClass: PracticeMissClass;
	retest: boolean;
	mode: string | null;
	verdictSnippet: string;
}

interface PracticeDigestCacheEntry {
	updatedAt: string;
	messageCount: number;
	digests: PracticeProblemDigest[];
}

interface PracticeDigestCacheFile {
	version: 1;
	dayStartHour: number;
	entries: Record<string, PracticeDigestCacheEntry>;
}

const CACHE_FILENAME = "practice-digest-cache.json";
const VALID_OUTCOMES = new Set<string>(["solved", "solvedWithHints", "movedOn", "surrendered"]);
const VALID_RUNGS = new Set<string>(["R0", "R1", "R2", "R3", "R4", "R5"]);
const VALID_MISS_CLASSES = new Set<string>(["cue", "discrimination", "execution", "careless", "structural"]);
const RUNG_ORDER: Record<string, number> = { R0: 0, R1: 1, R2: 2, R3: 3, R4: 4, R5: 5 };

function parseFiniteTimestamp(raw: unknown): number | null {
	if (typeof raw === "number" && Number.isFinite(raw)) return raw;
	if (typeof raw === "string") {
		const parsed = Date.parse(raw);
		if (!Number.isNaN(parsed) && Number.isFinite(parsed)) return parsed;
	}
	return null;
}

/** Tiszta toolResult (isError !== true) azonosítók és időbélyegek kinyerése. */
function collectCleanToolResults(messages: readonly unknown[]): {
	cleanIds: Set<string>;
	timestampsById: Map<string, number>;
} {
	const cleanIds = new Set<string>();
	const timestampsById = new Map<string, number>();
	for (const raw of messages) {
		if (!raw || typeof raw !== "object") continue;
		const m = raw as Record<string, unknown>;
		if (m.role !== "toolResult") continue;
		if (m.isError === true) continue;
		if (typeof m.toolCallId !== "string" || !m.toolCallId) continue;
		cleanIds.add(m.toolCallId);
		const ts = parseFiniteTimestamp(m.timestamp);
		if (ts !== null) timestampsById.set(m.toolCallId, ts);
	}
	return { cleanIds, timestampsById };
}

/** Kinyeri a tiszta, nem-dismissed Practice conclude eseményeket a megelőző problem mode mezőjével. */
export function extractChatPracticeDigests(
	chatId: string,
	messages: readonly unknown[],
	dayStartHour = DEFAULT_DAY_START_HOUR,
): PracticeProblemDigest[] {
	if (!Array.isArray(messages) || messages.length === 0) return [];
	const { cleanIds, timestampsById } = collectCleanToolResults(messages);
	const digests: PracticeProblemDigest[] = [];
	let lastPoseMode: string | null = null;

	for (const raw of messages) {
		if (!raw || typeof raw !== "object") continue;
		const m = raw as Record<string, unknown>;
		if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
		const msgTs = parseFiniteTimestamp(m.timestamp);

		for (const blockRaw of m.content) {
			if (!blockRaw || typeof blockRaw !== "object") continue;
			const block = blockRaw as Record<string, unknown>;
			if (block.type !== "toolCall") continue;
			const callId = typeof block.id === "string" ? block.id : "";
			const name = typeof block.name === "string" ? block.name : "";
			if (!callId || !cleanIds.has(callId)) continue;

			const args =
				block.arguments && typeof block.arguments === "object" && !Array.isArray(block.arguments)
					? (block.arguments as Record<string, unknown>)
					: null;

			if (name === "problem") {
				lastPoseMode = typeof args?.mode === "string" ? args.mode : null;
				continue;
			}

			if (name === "conclude") {
				const rawOutcome = typeof args?.outcome === "string" ? args.outcome : "";
				// dismissed és ismeretlen outcome -> NO-OP
				if (!VALID_OUTCOMES.has(rawOutcome)) {
					lastPoseMode = null;
					continue;
				}
				const outcome = rawOutcome as PracticeOutcome;
				const rung: PracticeRung =
					typeof args?.rung === "string" && VALID_RUNGS.has(args.rung) ? (args.rung as PracticeRung) : null;
				const missClass: PracticeMissClass =
					typeof args?.missClass === "string" && VALID_MISS_CLASSES.has(args.missClass)
						? (args.missClass as PracticeMissClass)
						: null;
				const retest = args?.retest === true;
				const verdictSnippet = typeof args?.verdict === "string" ? args.verdict.trim().slice(0, 200) : "";
				const ts = timestampsById.get(callId) ?? msgTs;
				if (ts === null) {
					lastPoseMode = null;
					continue;
				}

				digests.push({
					concludeCallId: callId,
					chatId,
					timestamp: ts,
					studyDay: studyDay(ts, dayStartHour),
					outcome,
					rung,
					missClass,
					retest,
					mode: lastPoseMode,
					verdictSnippet,
				});
				lastPoseMode = null;
				continue;
			}

			// Plugin-posed problem felismerése (ha mode mezőt hordoz a pose)
			if (args && typeof args.mode === "string") {
				lastPoseMode = args.mode;
			}
		}
	}

	return digests;
}

export function classifyProblemDigest(d: PracticeProblemDigest): ProblemGrade {
	if (
		d.outcome === "surrendered" ||
		d.outcome === "movedOn" ||
		d.rung === "R3" ||
		d.rung === "R4" ||
		d.rung === "R5" ||
		d.missClass === "structural"
	) {
		return 1;
	}
	if (
		d.outcome === "solvedWithHints" ||
		d.missClass === "cue" ||
		d.missClass === "discrimination" ||
		d.missClass === "execution"
	) {
		return 2;
	}
	if (
		d.outcome === "solved" &&
		(d.rung === null || d.rung === "R0") &&
		(d.missClass === null || d.missClass === "careless") &&
		d.retest === false
	) {
		return 3;
	}
	return 2;
}

/** Egy chatben a későbbi CLEAN (3) conclude feloldja a megelőző retest/FAIL tételeket. */
function collectResolvedCallIds(digests: readonly PracticeProblemDigest[]): Set<string> {
	const resolved = new Set<string>();
	const byChat = new Map<string, PracticeProblemDigest[]>();
	for (const d of digests) {
		let list = byChat.get(d.chatId);
		if (!list) {
			list = [];
			byChat.set(d.chatId, list);
		}
		list.push(d);
	}

	for (const list of byChat.values()) {
		const ordered = [...list].sort((a, b) => a.timestamp - b.timestamp || a.concludeCallId.localeCompare(b.concludeCallId));
		let sawLaterClean = false;
		for (let i = ordered.length - 1; i >= 0; i -= 1) {
			const item = ordered[i]!;
			const grade = classifyProblemDigest(item);
			if (sawLaterClean && (grade === 1 || item.retest)) {
				resolved.add(item.concludeCallId);
			}
			if (grade === 3) {
				sawLaterClean = true;
			}
		}
	}

	return resolved;
}

/** Feloldatlan retest:true tételek (prompt-gazdagításhoz és nyitott retest számláláshoz). */
export function getOpenRetestDigests(digests: readonly PracticeProblemDigest[]): PracticeProblemDigest[] {
	const resolved = collectResolvedCallIds(digests);
	return digests
		.filter((d) => d.retest && !resolved.has(d.concludeCallId))
		.sort((a, b) => b.timestamp - a.timestamp);
}

export interface AggregatedDailyPractice extends DailyPracticeRating {
	count: number;
	chatIds: string[];
	hasOpenRetest: boolean;
}

/** Idempotens (topicKey, studyDay) -> napi FSRS rating (1..4) aggregáció. */
export function aggregateDailyRatings(
	digests: readonly PracticeProblemDigest[],
	hasActiveMistakes: boolean,
): AggregatedDailyPractice[] {
	if (digests.length === 0) return [];
	const resolvedIds = collectResolvedCallIds(digests);
	const byDay = new Map<string, PracticeProblemDigest[]>();
	for (const d of digests) {
		let list = byDay.get(d.studyDay);
		if (!list) {
			list = [];
			byDay.set(d.studyDay, list);
		}
		list.push(d);
	}

	const days = [...byDay.keys()].sort((a, b) => a.localeCompare(b));
	const results: AggregatedDailyPractice[] = [];

	for (const day of days) {
		const dayDigests = byDay.get(day)!;
		const n = dayDigests.length;
		let failCount = 0;
		let hardOrFailCount = 0;
		let hasUnresolvedFail = false;
		let hasAnyFail = false;
		let hasUnresolvedHintRetest = false;
		let hasAnyOpenRetest = false;
		let maxRungRank = -1;
		let allPureSolved = true;
		let hasHighOrderMode = false;
		const chatIds = new Set<string>();

		for (const d of dayDigests) {
			chatIds.add(d.chatId);
			const grade = classifyProblemDigest(d);
			const isResolved = resolvedIds.has(d.concludeCallId);

			if (d.retest && !isResolved) {
				hasAnyOpenRetest = true;
			}

			if (grade === 1) {
				failCount += 1;
				hardOrFailCount += 1;
				hasAnyFail = true;
				if (!isResolved) hasUnresolvedFail = true;
			} else if (grade === 2) {
				hardOrFailCount += 1;
				if (d.retest && !isResolved) {
					hasUnresolvedHintRetest = true;
				}
			}

			if (d.rung !== null) {
				const rank = RUNG_ORDER[d.rung] ?? -1;
				if (rank > maxRungRank) maxRungRank = rank;
			}

			if (!(d.outcome === "solved" && d.rung === null && d.missClass === null && d.retest === false)) {
				allPureSolved = false;
			}
			if (d.mode === "discrimination" || d.mode === "composition") {
				hasHighOrderMode = true;
			}
		}

		let rating: PracticeRating;
		if (hasUnresolvedFail || failCount / n >= 0.5) {
			rating = 1;
		} else if (hasAnyFail || hasUnresolvedHintRetest || hardOrFailCount / n >= 0.4 || maxRungRank >= 2) {
			rating = 2;
		} else if (n >= 2 && allPureSolved && hasHighOrderMode && !hasActiveMistakes) {
			rating = 4;
		} else {
			rating = 3;
		}

		results.push({
			studyDay: day,
			rating,
			count: n,
			chatIds: [...chatIds],
			hasOpenRetest: hasAnyOpenRetest,
		});
	}

	return results;
}

function isSafeCachePath(dataDirectory: string, targetPath: string): boolean {
	const resolvedRoot = path.resolve(dataDirectory);
	const resolvedTarget = path.resolve(targetPath);
	const rel = path.relative(resolvedRoot, resolvedTarget);
	if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) return false;

	const dirStat = fs.lstatSync(resolvedRoot, { throwIfNoEntry: false });
	if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) return false;

	const fileStat = fs.lstatSync(resolvedTarget, { throwIfNoEntry: false });
	if (fileStat && (fileStat.isSymbolicLink() || !fileStat.isFile())) return false;
	return true;
}

function validateDigestRecord(raw: unknown): PracticeProblemDigest | null {
	if (!isPlainObject(raw)) return null;
	if (
		typeof raw.concludeCallId !== "string" ||
		typeof raw.chatId !== "string" ||
		typeof raw.timestamp !== "number" ||
		!Number.isFinite(raw.timestamp) ||
		typeof raw.studyDay !== "string" ||
		typeof raw.outcome !== "string" ||
		!VALID_OUTCOMES.has(raw.outcome) ||
		typeof raw.retest !== "boolean" ||
		typeof raw.verdictSnippet !== "string"
	) {
		return null;
	}
	const rung: PracticeRung =
		raw.rung === null ? null : typeof raw.rung === "string" && VALID_RUNGS.has(raw.rung) ? (raw.rung as PracticeRung) : null;
	const missClass: PracticeMissClass =
		raw.missClass === null
			? null
			: typeof raw.missClass === "string" && VALID_MISS_CLASSES.has(raw.missClass)
				? (raw.missClass as PracticeMissClass)
				: null;
	const mode = raw.mode === null ? null : typeof raw.mode === "string" ? raw.mode : null;

	return {
		concludeCallId: raw.concludeCallId,
		chatId: raw.chatId,
		timestamp: raw.timestamp,
		studyDay: raw.studyDay,
		outcome: raw.outcome as PracticeOutcome,
		rung,
		missClass,
		retest: raw.retest,
		mode,
		verdictSnippet: raw.verdictSnippet,
	};
}

/** O(1) inkrementális Practice conclude digest cache (külön fájl: practice-digest-cache.json). */
export class PracticeDigestCache {
	readonly dataDirectory: string;
	readonly cachePath: string;
	private dayStartHour: number = DEFAULT_DAY_START_HOUR;
	private entries = new Map<string, PracticeDigestCacheEntry>();
	private dirty = false;
	private saveTimer: ReturnType<typeof setTimeout> | null = null;
	private disposed = false;

	constructor(dataDirectory: string) {
		this.dataDirectory = path.resolve(dataDirectory);
		this.cachePath = path.join(this.dataDirectory, CACHE_FILENAME);
		this.loadFromDisk();
	}

	private loadFromDisk(): void {
		try {
			if (!isSafeCachePath(this.dataDirectory, this.cachePath)) return;
			const stat = fs.lstatSync(this.cachePath, { throwIfNoEntry: false });
			if (!stat || stat.isSymbolicLink() || !stat.isFile()) return;
			const rawText = fs.readFileSync(this.cachePath, "utf8");
			const parsed = JSON.parse(rawText);
			assertNoForbiddenKeys(parsed);
			if (!isPlainObject(parsed) || parsed.version !== 1 || !isPlainObject(parsed.entries)) return;
			if (
				typeof parsed.dayStartHour === "number" &&
				Number.isInteger(parsed.dayStartHour) &&
				parsed.dayStartHour >= 0 &&
				parsed.dayStartHour <= 23
			) {
				this.dayStartHour = parsed.dayStartHour;
			}
			for (const [chatId, entryRaw] of Object.entries(parsed.entries)) {
				if (!isPlainObject(entryRaw)) continue;
				if (
					typeof entryRaw.updatedAt !== "string" ||
					typeof entryRaw.messageCount !== "number" ||
					!Array.isArray(entryRaw.digests)
				) {
					continue;
				}
				const validDigests: PracticeProblemDigest[] = [];
				let allValid = true;
				for (const item of entryRaw.digests) {
					const v = validateDigestRecord(item);
					if (!v) {
						allValid = false;
						break;
					}
					validDigests.push(v);
				}
				if (allValid) {
					this.entries.set(chatId, {
						updatedAt: entryRaw.updatedAt,
						messageCount: entryRaw.messageCount,
						digests: validDigests,
					});
				}
			}
		} catch {
			// Sérült cache csendes eldobása és újragenerálása — az exam-planner.json érintetlen marad!
			this.entries.clear();
		}
	}

	invalidateChat(chatId: string): void {
		if (this.entries.delete(chatId)) {
			this.dirty = true;
			this.scheduleSave();
		}
	}

	/** Szigorúan csak releváns kind === "practice" chatekre hív getSession-t; cache hitnél 0 disk I/O! */
	getDigestsForRelevantChats(
		sessions: readonly ChatListItem[],
		relevantChatIds: ReadonlySet<string>,
		getSession: (id: string) => ChatRecord | null,
		dayStartHour = DEFAULT_DAY_START_HOUR,
	): Map<string, PracticeProblemDigest[]> {
		if (this.dayStartHour !== dayStartHour) {
			this.entries.clear();
			this.dayStartHour = dayStartHour;
			this.dirty = true;
		}

		// GC: törölt chatek eltávolítása a cache-ből
		const liveSessionIds = new Set(sessions.map((s) => s.id));
		for (const cachedId of [...this.entries.keys()]) {
			if (!liveSessionIds.has(cachedId)) {
				this.entries.delete(cachedId);
				this.dirty = true;
			}
		}

		const result = new Map<string, PracticeProblemDigest[]>();
		for (const session of sessions) {
			// Szigorú szűrés: Teach chatekre és nem-releváns chatekre SOHA nem hívunk getSession-t!
			if (session.kind !== "practice" || !relevantChatIds.has(session.id)) continue;

			const cached = this.entries.get(session.id);
			if (cached && cached.updatedAt === session.updatedAt && cached.messageCount === session.messageCount) {
				result.set(session.id, cached.digests);
				continue;
			}

			const record = getSession(session.id);
			const digests = record ? extractChatPracticeDigests(session.id, record.messages, dayStartHour) : [];
			this.entries.set(session.id, {
				updatedAt: session.updatedAt,
				messageCount: session.messageCount,
				digests,
			});
			this.dirty = true;
			result.set(session.id, digests);
		}

		if (this.dirty) {
			this.scheduleSave();
		}
		return result;
	}

	scheduleSave(delayMs = 500): void {
		if (this.disposed || !this.dirty) return;
		if (this.saveTimer) clearTimeout(this.saveTimer);
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			this.flush();
		}, delayMs);
		if (typeof this.saveTimer.unref === "function") {
			this.saveTimer.unref();
		}
	}

	flush(): void {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		if (!this.dirty) return;
		try {
			fs.mkdirSync(this.dataDirectory, { recursive: true });
			if (!isSafeCachePath(this.dataDirectory, this.cachePath)) return;

			const payload: PracticeDigestCacheFile = {
				version: 1,
				dayStartHour: this.dayStartHour,
				entries: Object.fromEntries(this.entries.entries()),
			};
			const serialized = JSON.stringify(payload) + "\n";
			const tmpPath = path.join(this.dataDirectory, `.practice-digest.${randomUUID()}.tmp`);
			if (!isSafeCachePath(this.dataDirectory, tmpPath)) return;

			let fd: number | null = null;
			let renamed = false;
			try {
				fd = fs.openSync(tmpPath, "wx", 0o600);
				fs.writeFileSync(fd, serialized, "utf8");
				fs.closeSync(fd);
				fd = null;
				renameWithRetrySync(tmpPath, this.cachePath);
				renamed = true;
				this.dirty = false;
			} finally {
				if (fd !== null) {
					try {
						fs.closeSync(fd);
					} catch {
						// ignore
					}
				}
				if (!renamed) {
					try {
						fs.unlinkSync(tmpPath);
					} catch {
						// ignore
					}
				}
			}
		} catch {
			// Cache írási hiba soha nem szakítja meg a fő működést
		}
	}

	dispose(): void {
		this.disposed = true;
		this.flush();
	}
}
