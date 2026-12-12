import * as fs from "node:fs";
import * as path from "node:path";
import type { ChatListItem, ChatRecord } from "learnharness-plugin-api";
import { computeEffectiveDailyCapacityTEU } from "./adaptive-roadmap.ts";
import { addCalendarDays, studyDay } from "./fsrs-practice.ts";
import { diffCalendarDays } from "./planner.ts";
import {
	assertNoForbiddenKeys,
	assertNotSymlinkDirectory,
	assertSafeChildFile,
	isPlainObject,
	writeFileAtomicSync,
} from "./store.ts";
import { DEFAULT_DAY_START_HOUR, type UserPaceCalibration } from "./types.ts";

export { computeEffectiveDailyCapacityTEU };

export const MAX_ACTIVE_GAP_MS = 10 * 60 * 1000;
export const TAIL_READ_MS = 2 * 60 * 1000;
export const MAX_DAILY_ACTIVE_MINUTES = 480;
export const TELEMETRY_WINDOW_DAYS = 30;
export const PRIOR_ACTIVE_DAY_MINUTES = 90;
export const PRIOR_STUDY_FREQ = 0.75;
export const PRIOR_MINUTES_PER_TEU = 45;
export const BAYES_PRIOR_WEIGHT = 5;
export const EWMA_ALPHA = 0.30;

export const TELEMETRY_CACHE_VERSION = 2;
const TELEMETRY_CACHE_FILENAME = "session-telemetry-cache.json";
const HUMAN_CUSTOM_TYPES = new Set(["practice-thinking", "plugin-problem-submission"]);

export interface ChatTelemetryEntry {
	chatId: string;
	updatedAt: string;
	messageCount: number;
	activeMinutes: number;
	minutesByDay: Record<string, number>;
	lastActiveDay: string | null;
}

interface TelemetryCacheFile {
	version: typeof TELEMETRY_CACHE_VERSION;
	dayStartHour: number;
	entries: Record<string, ChatTelemetryEntry>;
}

function clamp(v: number, min: number, max: number): number {
	return Math.min(Math.max(v, min), max);
}

function clamp01(v: number): number {
	return clamp(v, 0, 1);
}

function round2(v: number): number {
	return Number(v.toFixed(2));
}

function isHumanInteractionMessage(m: Record<string, unknown>): boolean {
	if (m.role === "user" || m.role === "toolResult") return true;
	if (m.role === "custom" && typeof m.customType === "string" && HUMAN_CUSTOM_TYPES.has(m.customType)) {
		return true;
	}
	return false;
}

/** Torzításmentes aktív idő kizárólag messages[].timestamp (Unix ms) alapján (0 sideChats, 0 updatedAt-createdAt!). */
export function computeChatActiveTime(
	messages: readonly unknown[],
	dayStartHour = DEFAULT_DAY_START_HOUR,
): { activeMinutes: number; minutesByDay: Record<string, number>; lastActiveDay: string | null } {
	if (!Array.isArray(messages) || messages.length === 0) {
		return { activeMinutes: 0, minutesByDay: {}, lastActiveDay: null };
	}

	const points: Array<{ ts: number; role: string }> = [];
	let hasHumanInteraction = false;

	for (const raw of messages) {
		if (!raw || typeof raw !== "object") continue;
		const m = raw as Record<string, unknown>;
		if (isHumanInteractionMessage(m)) {
			hasHumanInteraction = true;
		}
		if (typeof m.timestamp !== "number" || !Number.isFinite(m.timestamp) || m.timestamp <= 0) {
			continue;
		}
		const role = typeof m.role === "string" ? m.role : "";
		points.push({ ts: m.timestamp, role });
	}

	if (!hasHumanInteraction || points.length < 2) {
		return { activeMinutes: 0, minutesByDay: {}, lastActiveDay: null };
	}

	points.sort((a, b) => a.ts - b.ts);

	const msByDay = new Map<string, number>();
	const addMs = (ts: number, deltaMs: number) => {
		if (deltaMs <= 0) return;
		const day = studyDay(ts, dayStartHour);
		msByDay.set(day, (msByDay.get(day) ?? 0) + deltaMs);
	};

	for (let i = 1; i < points.length; i += 1) {
		const prev = points[i - 1]!;
		const curr = points[i]!;
		const delta = curr.ts - prev.ts;
		if (delta <= 0) continue;
		if (delta <= MAX_ACTIVE_GAP_MS) {
			addMs(curr.ts, delta);
		} else {
			// Gap > 10 min: close previous block with +2 min reading tail; idle gap = 0 min
			addMs(prev.ts, TAIL_READ_MS);
		}
	}

	// Utolsó üzenet assistant esetén egyszeri +2 perc olvasási farok
	const last = points[points.length - 1]!;
	if (last.role === "assistant") {
		addMs(last.ts, TAIL_READ_MS);
	}

	const minutesByDay: Record<string, number> = {};
	let totalMinutes = 0;
	let lastActiveDay: string | null = null;

	const sortedDays = [...msByDay.keys()].sort((a, b) => a.localeCompare(b));
	for (const day of sortedDays) {
		const capped = round2(Math.min(MAX_DAILY_ACTIVE_MINUTES, (msByDay.get(day) ?? 0) / 60_000));
		if (capped > 0) {
			minutesByDay[day] = capped;
			totalMinutes += capped;
			lastActiveDay = day;
		}
	}

	return {
		activeMinutes: round2(totalMinutes),
		minutesByDay,
		lastActiveDay,
	};
}

export function computeTopicStuckness(input: {
	failCount: number;
	totalAttempts: number;
	lapses: number;
	severeMistakes: number;
	openRetests: number;
	activeMinutes: number;
	minutesPerTEU: number;
	isSecure: boolean;
}): { stuckness: number; isBottleneck: boolean } {
	if (input.isSecure && input.openRetests === 0 && input.severeMistakes === 0) {
		return { stuckness: 0, isBottleneck: false };
	}
	const failRate = input.totalAttempts > 0 ? clamp01(input.failCount / input.totalAttempts) : 0;
	const lapseScore = Math.min(1, Math.max(0, input.lapses) / 3);
	const errorScore = Math.min(1, Math.max(0, input.severeMistakes + input.openRetests) / 3);
	const timeOverrunScore =
		!input.isSecure && input.minutesPerTEU > 0 && input.activeMinutes > 1.8 * input.minutesPerTEU
			? Math.min(1, (input.activeMinutes / input.minutesPerTEU - 1.8) / 1.5)
			: 0;

	const stuckness = round2(clamp01(0.35 * failRate + 0.25 * lapseScore + 0.25 * errorScore + 0.15 * timeOverrunScore));
	const isBottleneck = stuckness >= 0.55 || input.openRetests >= 2;
	return { stuckness, isBottleneck };
}

export function computeRemainingWorkTEU(input: {
	lifecycle: "unstarted" | "unpracticed" | "practiced";
	isSecure: boolean;
	manualUnderstood?: boolean;
	hasSevereMistake?: boolean;
	practiceReps?: number;
	effortWeight?: number;
	stuckness?: number;
}): number {
	if (input.isSecure) return 0;
	const w = clamp(
		typeof input.effortWeight === "number" && Number.isFinite(input.effortWeight) ? input.effortWeight : 1.0,
		0.5,
		3.0,
	);
	if (input.manualUnderstood && (input.practiceReps ?? 0) === 0 && !input.hasSevereMistake) {
		return round2(0.25 * w);
	}
	if (input.lifecycle === "unstarted") return round2(1.0 * w);
	if (input.lifecycle === "unpracticed") return round2(0.45 * w);
	return round2(0.35 * w * (1 + 0.5 * clamp01(input.stuckness ?? 0)));
}

function medianOf(values: readonly number[]): number {
	if (values.length === 0) return PRIOR_MINUTES_PER_TEU;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	if (sorted.length % 2 === 1) return sorted[mid]!;
	return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function computeCourseMinutesPerTEU(completedTopicMinutes: readonly number[]): number {
	const valid = completedTopicMinutes.filter((v) => Number.isFinite(v) && v >= 5 && v <= 480);
	const m = valid.length;
	if (m === 0) return PRIOR_MINUTES_PER_TEU;
	const med = medianOf(valid);
	return round2(
		clamp((BAYES_PRIOR_WEIGHT * PRIOR_MINUTES_PER_TEU + m * med) / (BAYES_PRIOR_WEIGHT + m), 15, 180),
	);
}

export function computeUserPaceCalibration(input: {
	dailyActiveMinutes: ReadonlyMap<string, number> | Record<string, number>;
	completedTopicMinutes: readonly number[];
	todayIso: string;
}): UserPaceCalibration {
	const getMins = (day: string): number => {
		if (input.dailyActiveMinutes instanceof Map) {
			return input.dailyActiveMinutes.get(day) ?? 0;
		}
		return (input.dailyActiveMinutes as Record<string, number>)[day] ?? 0;
	};

	const activeDayValues: number[] = [];
	for (let offset = -13; offset <= 0; offset += 1) {
		const day = addCalendarDays(input.todayIso, offset);
		const raw = getMins(day);
		if (Number.isFinite(raw) && raw >= 5) {
			activeDayValues.push(Math.min(MAX_DAILY_ACTIVE_MINUTES, raw));
		}
	}

	const n = activeDayValues.length;
	let ewma = PRIOR_ACTIVE_DAY_MINUTES;
	if (n > 0) {
		ewma = activeDayValues[0]!;
		for (let i = 1; i < activeDayValues.length; i += 1) {
			ewma = EWMA_ALPHA * activeDayValues[i]! + (1 - EWMA_ALPHA) * ewma;
		}
	}

	const effectiveActiveDayMinutes = round2(
		(BAYES_PRIOR_WEIGHT * PRIOR_ACTIVE_DAY_MINUTES + n * ewma) / (BAYES_PRIOR_WEIGHT + n),
	);
	const observedFreq = n > 0 ? clamp(n / 14, 0.35, 1.0) : PRIOR_STUDY_FREQ;
	const effectiveStudyFreq = Number(
		((BAYES_PRIOR_WEIGHT * PRIOR_STUDY_FREQ + n * observedFreq) / (BAYES_PRIOR_WEIGHT + n)).toFixed(4),
	);

	const validCompleted = input.completedTopicMinutes.filter((v) => Number.isFinite(v) && v >= 5 && v <= 480);
	const m = validCompleted.length;
	const minutesPerTEU = computeCourseMinutesPerTEU(validCompleted);

	const effectiveDailyCapacityTEU = computeEffectiveDailyCapacityTEU(
		effectiveActiveDayMinutes,
		effectiveStudyFreq,
		minutesPerTEU,
	);

	let calibrationLevel: "estimated" | "calibrating" | "calibrated";
	let calibrationLabel: string;
	if (n === 0) {
		calibrationLevel = "estimated";
		calibrationLabel = "Becsült tempó (0/3 aktív nap)";
	} else if (n < 3) {
		calibrationLevel = "calibrating";
		calibrationLabel = `Kalibrálás alatt (${n}/3 nap)`;
	} else {
		calibrationLevel = "calibrated";
		calibrationLabel = "Mért tempód alapján";
	}

	return {
		activeDaysLast14: n,
		completedTopicsCount: m,
		ewmaActiveDayMinutes: round2(ewma),
		effectiveActiveDayMinutes,
		effectiveStudyFreq,
		minutesPerTEU,
		effectiveDailyCapacityTEU,
		calibrationLevel,
		calibrationLabel,
	};
}

function isWithinTelemetryWindow(updatedAt: string, todayIso: string, dayStartHour: number): boolean {
	const ms = Date.parse(updatedAt);
	if (Number.isNaN(ms) || !Number.isFinite(ms)) return false;
	const day = studyDay(ms, dayStartHour);
	const diff = diffCalendarDays(day, todayIso);
	return diff <= TELEMETRY_WINDOW_DAYS;
}

export interface SessionTelemetryCacheOptions {
	signal?: AbortSignal;
	onHydrated?: () => void;
}

/** Fagyásmentes, 30-napos ablakú, single-flight háttér-hidratáló telemetria cache. */
export class SessionTelemetryCache {
	readonly dataDirectory: string;
	readonly cachePath: string;
	private dayStartHour = DEFAULT_DAY_START_HOUR;
	private entries = new Map<string, ChatTelemetryEntry>();
	private loaded = false;
	private dirty = false;
	private disposed = false;
	private saveTimer: ReturnType<typeof setTimeout> | null = null;
	private hydratingPromise: Promise<void> | null = null;
	private signal?: AbortSignal;
	private onHydrated?: () => void;

	constructor(dataDirectory: string, options: SessionTelemetryCacheOptions = {}) {
		this.dataDirectory = path.resolve(dataDirectory);
		this.cachePath = path.join(this.dataDirectory, TELEMETRY_CACHE_FILENAME);
		this.signal = options.signal;
		this.onHydrated = options.onHydrated;
	}

	private ensureLoaded(dayStartHour: number): void {
		if (!this.loaded) {
			this.loaded = true;
			this.dayStartHour = dayStartHour;
			try {
				assertNotSymlinkDirectory(this.dataDirectory);
				assertSafeChildFile(this.dataDirectory, this.cachePath);
				const stat = fs.lstatSync(this.cachePath, { throwIfNoEntry: false });
				if (!stat) return;
				const parsed = JSON.parse(fs.readFileSync(this.cachePath, "utf8")) as unknown;
				assertNoForbiddenKeys(parsed);
				if (
					isPlainObject(parsed) &&
					parsed.version === TELEMETRY_CACHE_VERSION &&
					parsed.dayStartHour === dayStartHour &&
					isPlainObject(parsed.entries)
				) {
					for (const [chatId, rawEntry] of Object.entries(parsed.entries)) {
						if (!isPlainObject(rawEntry)) continue;
						if (
							typeof rawEntry.updatedAt === "string" &&
							typeof rawEntry.messageCount === "number" &&
							typeof rawEntry.activeMinutes === "number" &&
							Number.isFinite(rawEntry.activeMinutes) &&
							isPlainObject(rawEntry.minutesByDay)
						) {
							const minutesByDay: Record<string, number> = {};
							for (const [d, m] of Object.entries(rawEntry.minutesByDay)) {
								if (typeof m === "number" && Number.isFinite(m) && m >= 0) {
									minutesByDay[d] = m;
								}
							}
							this.entries.set(chatId, {
								chatId,
								updatedAt: rawEntry.updatedAt,
								messageCount: rawEntry.messageCount,
								activeMinutes: rawEntry.activeMinutes,
								minutesByDay,
								lastActiveDay: typeof rawEntry.lastActiveDay === "string" ? rawEntry.lastActiveDay : null,
							});
						}
					}
				}
			} catch {
				// Sérült cache csendben eldobva
				this.entries.clear();
			}
			return;
		}

		if (this.dayStartHour !== dayStartHour) {
			this.dayStartHour = dayStartHour;
			this.entries.clear();
			this.dirty = true;
		}
	}

	private scheduleSave(): void {
		if (this.disposed || this.signal?.aborted || this.saveTimer !== null) return;
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			this.flushSync();
		}, 500);
		if (typeof this.saveTimer.unref === "function") {
			this.saveTimer.unref();
		}
	}

	flushSync(): void {
		if (!this.dirty || this.disposed || this.signal?.aborted) return;
		try {
			assertNotSymlinkDirectory(this.dataDirectory);
			fs.mkdirSync(this.dataDirectory, { recursive: true });
			assertSafeChildFile(this.dataDirectory, this.cachePath);
			const payload: TelemetryCacheFile = {
				version: TELEMETRY_CACHE_VERSION,
				dayStartHour: this.dayStartHour,
				entries: Object.fromEntries(this.entries.entries()),
			};
			writeFileAtomicSync(this.dataDirectory, this.cachePath, JSON.stringify(payload));
			this.dirty = false;
		} catch {
			// Best-effort cache írás
		}
	}

	invalidateChat(chatId: string): void {
		if (this.entries.delete(chatId)) {
			this.dirty = true;
			this.scheduleSave();
		}
	}

	/** O(1) nem-blokkoló cache-olvasás; hiányzó 30-napos releváns chateket single-flight háttérben hidratál. */
	getSnapshot(
		sessions: readonly ChatListItem[],
		relevantChatIds: ReadonlySet<string>,
		getSession: (id: string) => ChatRecord | null,
		todayIso: string,
		dayStartHour = DEFAULT_DAY_START_HOUR,
	): { entries: Map<string, ChatTelemetryEntry>; hydrating: boolean; missingCount: number } {
		this.ensureLoaded(dayStartHour);

		const out = new Map<string, ChatTelemetryEntry>();
		const missing: ChatListItem[] = [];

		for (const sess of sessions) {
			if (!relevantChatIds.has(sess.id)) continue;
			if (!isWithinTelemetryWindow(sess.updatedAt, todayIso, dayStartHour)) continue;

			const cached = this.entries.get(sess.id);
			if (cached && cached.updatedAt === sess.updatedAt && cached.messageCount === sess.messageCount) {
				out.set(sess.id, cached);
			} else {
				if (cached) out.set(sess.id, cached);
				missing.push(sess);
			}
		}

		if (missing.length > 0 && !this.disposed && !this.signal?.aborted && !this.hydratingPromise) {
			this.startBackgroundHydration(missing, getSession, dayStartHour);
		}

		return {
			entries: out,
			hydrating: this.hydratingPromise !== null,
			missingCount: missing.length,
		};
	}

	private startBackgroundHydration(
		missing: readonly ChatListItem[],
		getSession: (id: string) => ChatRecord | null,
		dayStartHour: number,
	): void {
		const run = async (): Promise<void> => {
			let updatedAny = false;
			for (const sess of missing) {
				await new Promise<void>((resolve) => setImmediate(resolve));
				if (this.disposed || this.signal?.aborted) return;
				if (this.dayStartHour !== dayStartHour) return;

				try {
					const record = getSession(sess.id);
					const messages = Array.isArray(record?.messages) ? record.messages : [];
					const computed = computeChatActiveTime(messages, dayStartHour);
					this.entries.set(sess.id, {
						chatId: sess.id,
						updatedAt: sess.updatedAt,
						messageCount: sess.messageCount,
						activeMinutes: computed.activeMinutes,
						minutesByDay: computed.minutesByDay,
						lastActiveDay: computed.lastActiveDay,
					});
					updatedAny = true;
				} catch {
					// Sérült/hiányzó chat nem állíthatja le a hidratálást
				}
			}

			if (updatedAny && !this.disposed && !this.signal?.aborted) {
				this.dirty = true;
				this.scheduleSave();
				try {
					this.onHydrated?.();
				} catch {
					// listener izoláció
				}
			}
		};

		const promise = run().finally(() => {
			if (this.hydratingPromise === promise) {
				this.hydratingPromise = null;
			}
		});
		this.hydratingPromise = promise;
	}

	/** Determinisztikus helper tesztekhez (megvárja az aktív single-flight háttér-hidratálást). */
	async waitForHydration(): Promise<void> {
		if (this.hydratingPromise) {
			await this.hydratingPromise;
		}
	}

	dispose(): void {
		this.disposed = true;
		if (this.saveTimer !== null) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
	}
}
