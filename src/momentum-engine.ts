import * as fs from "node:fs";
import * as path from "node:path";
import {
	buildDailyRollup,
	buildFocusReport,
	computeExamReadinessStats,
	countValidMicroGlances,
	getStudyDayKey,
	hasRollupActivity,
	mergeIntervals,
	normalizePauseIntervals,
	reconcileRolloverRollup,
	serializeFocusReport,
	studyDayWindowMs,
	upsertDailyHistory,
	type MomentumSessionInput,
	type MomentumSideChatThreadLike,
} from "./momentum.ts";
import { resolveTodayIso } from "./planner.ts";
import { extractChatPracticeDigests } from "./practice-extractor.ts";
import {
	assertNoForbiddenKeys,
	assertNotSymlinkDirectory,
	assertSafeChildFile,
	isPlainObject,
	resolvePracticeSettings,
	writeFileAtomicSync,
} from "./store.ts";
import {
	FOCUS_REPORT_FILENAME,
	MAX_DAILY_MOMENTUM_BUDGET_MINUTES,
	MAX_MOMENTUM_AWAY_BATCH,
	MAX_MOMENTUM_AWAY_INTERVALS,
	MAX_MOMENTUM_MICRO_GLANCES,
	MAX_MOMENTUM_OPENS_PER_DAY,
	MAX_MOMENTUM_PAUSES,
	MAX_MOMENTUM_SEEN_BATCH_IDS,
	MAX_MOMENTUM_SEEN_BOOT_IDS,
	MIN_DAILY_MOMENTUM_BUDGET_MINUTES,
	MOMENTUM_AWAY_MIN_MS,
	type AdaptiveRoadmapSnapshot,
	type ExamPlannerState,
	type MomentumAwayInterval,
	type MomentumPauseInterval,
	type MomentumPersistedState,
	type MomentumSnapshot,
	type MomentumSoundCue,
	type ReadMomentumSoundResult,
} from "./types.ts";

const OPAQUE_ID_RE = /^[\x21-\x7e]{1,64}$/;
const SAFE_CHAT_ID_RE = /^[A-Za-z0-9_-]+$/;
const ALLOWED_MOMENTUM_SOUND_CUES = new Set<MomentumSoundCue>([
	"very_behind",
	"normal",
	"accelerated",
	"ultra",
	"godlike",
	"overcharge",
]);
const MOMENTUM_SOUND_EXTS: ReadonlyArray<{ ext: ".mp3" | ".wav" | ".ogg"; mime: string }> = [
	{ ext: ".mp3", mime: "audio/mpeg" },
	{ ext: ".wav", mime: "audio/wav" },
	{ ext: ".ogg", mime: "audio/ogg" },
];
const MAX_MOMENTUM_SOUND_BYTES = 512 * 1024;
const DEFAULT_DEBOUNCE_MS = 200;

export interface MomentumRawSessionRecord {
	id: string;
	kind?: "teach" | "practice" | string;
	updatedAt?: string;
	messages?: readonly unknown[];
	sideChats?: readonly MomentumSideChatThreadLike[];
}

export interface LoadMomentumSessionsRequest {
	sessions: readonly { id: string; updatedAt: string; messageCount?: number }[];
	getSession: (id: string) => MomentumRawSessionRecord | null;
	todayKey: string;
	dayStartHour: number;
	preferredActiveChatId: string | null;
	includeLaterUpdated?: boolean;
	cache?: MomentumSessionCache;
}

export interface LoadMomentumSessionsResult {
	momentumSessions: MomentumSessionInput[];
	effectiveActiveChatId: string | null;
}

export interface MomentumRoadmapContextRequest {
	todayIso: string;
	activeChatId: string | null;
	nowMs: number;
	explicitTodayIso: boolean;
	persistedOverride?: MomentumPersistedState;
	includeLaterUpdated?: boolean;
}

export interface MomentumRoadmapContext {
	momentum: MomentumSnapshot;
	adaptiveRoadmap: AdaptiveRoadmapSnapshot;
}

export interface MomentumFocusReportAdapter {
	exists(): boolean;
	write(json: string): void;
}

export type MomentumSoundFileReader = (
	cue: MomentumSoundCue,
	ext: ".mp3" | ".wav" | ".ogg",
) => Buffer | Uint8Array | null;

export interface MomentumEngineAdapters {
	getState(): ExamPlannerState;
	syncFromDiskIfChanged(opts: { strictOnInvalid: boolean }): void;
	enqueue<T>(task: () => T | Promise<T>): Promise<T>;
	commitMomentum(nextMomentum: MomentumPersistedState): void;
	getRoadmapContext(req: MomentumRoadmapContextRequest): MomentumRoadmapContext;
	emitMomentumUpdated(snapshot: MomentumSnapshot): void;
	focusReport: MomentumFocusReportAdapter;
	readSoundFile: MomentumSoundFileReader;
	isAborted(): boolean;
	signal?: AbortSignal;
	now?: () => number;
	debounceMs?: number;
}

export interface MomentumEngine {
	readonly lastActiveChatId: string | null;
	getSnapshot(rawInput?: unknown, nowMs?: number): MomentumSnapshot;
	dispatchAction(rawInput: unknown): Promise<MomentumSnapshot>;
	readSound(rawInput: unknown): ReadMomentumSoundResult;
	captureDayStartReadinessBeforeMutation(studyDayKey: string, nowMs: number): MomentumPersistedState | undefined;
	scheduleEmit(chatId?: string | null): void;
	dispose(): void;
}

function asInputObject(input: unknown): Record<string, unknown> {
	if (input === undefined || input === null) return {};
	assertNoForbiddenKeys(input);
	if (!isPlainObject(input)) {
		throw new Error("A művelet bemenete JSON objektum kell legyen.");
	}
	return input;
}

function clonePersistedMomentum(
	prev: MomentumPersistedState | undefined,
	studyDay: string,
): MomentumPersistedState {
	return {
		studyDay,
		...(typeof prev?.resetAtMs === "number" && prev.resetAtMs > 0 ? { resetAtMs: prev.resetAtMs } : {}),
		...(typeof prev?.dayStartReadinessPct === "number" && Number.isFinite(prev.dayStartReadinessPct)
			? { dayStartReadinessPct: prev.dayStartReadinessPct }
			: {}),
		pauses: prev ? prev.pauses.map((p) => ({ startMs: p.startMs, endMs: p.endMs })) : [],
		...(prev?.awayIntervals && prev.awayIntervals.length > 0
			? { awayIntervals: prev.awayIntervals.map((a) => ({ startMs: a.startMs, endMs: a.endMs })) }
			: {}),
		...(typeof prev?.microGlanceCount === "number" && prev.microGlanceCount > 0
			? { microGlanceCount: prev.microGlanceCount }
			: {}),
		...(typeof prev?.appOpenCount === "number" && prev.appOpenCount > 0
			? { appOpenCount: prev.appOpenCount }
			: {}),
		...(typeof prev?.lessonOpenCount === "number" && prev.lessonOpenCount > 0
			? { lessonOpenCount: prev.lessonOpenCount }
			: {}),
		...(prev?.seenBootIds && prev.seenBootIds.length > 0 ? { seenBootIds: [...prev.seenBootIds] } : {}),
		...(prev?.todayRollup !== undefined ? { todayRollup: { ...prev.todayRollup } } : {}),
		...(prev?.dailyHistory && prev.dailyHistory.length > 0
			? { dailyHistory: prev.dailyHistory.map((h) => ({ ...h })) }
			: {}),
		...(prev?.soundEnabled !== undefined ? { soundEnabled: prev.soundEnabled } : {}),
		...(prev?.pillHidden === true ? { pillHidden: true } : {}),
		...(prev?.dailyMinutesBudget !== undefined ? { dailyMinutesBudget: prev.dailyMinutesBudget } : {}),
	};
}

function validateIntervalBatch(rawList: unknown, fieldLabel: string, minLen: number): MomentumAwayInterval[] {
	if (!Array.isArray(rawList)) {
		throw new Error(`A(z) ${fieldLabel} mező tömb kell legyen.`);
	}
	if (rawList.length < minLen || rawList.length > MAX_MOMENTUM_AWAY_BATCH) {
		throw new Error(
			`A(z) ${fieldLabel} köteg mérete ${minLen} és ${MAX_MOMENTUM_AWAY_BATCH} között kell legyen.`,
		);
	}
	const out: MomentumAwayInterval[] = [];
	for (const entry of rawList) {
		if (!isPlainObject(entry)) {
			throw new Error(`Minden ${fieldLabel} elem objektum kell legyen.`);
		}
		if (typeof entry.startMs !== "number" || !Number.isFinite(entry.startMs) || entry.startMs <= 0) {
			throw new Error(`Érvénytelen ${fieldLabel} startMs időbélyeg.`);
		}
		if (typeof entry.endMs !== "number" || !Number.isFinite(entry.endMs) || entry.endMs <= entry.startMs) {
			throw new Error(`Érvénytelen ${fieldLabel} endMs időbélyeg.`);
		}
		out.push({ startMs: entry.startMs, endMs: entry.endMs });
	}
	return out;
}

function isRecordObj(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Slims a raw chat session record down to the exact allowlist of fields read by `src/momentum.ts`,
 * extracting `practiceDigests` BEFORE slimming so multi-MB base64 images and message text are never retained.
 */
export function slimMomentumSessionRecord(
	record: MomentumRawSessionRecord,
	dayStartHour: number,
): MomentumSessionInput {
	const rawMessages = Array.isArray(record.messages) ? record.messages : [];
	const kind = record.kind ?? "teach";
	const practiceDigests =
		kind === "practice" ? extractChatPracticeDigests(record.id, rawMessages, dayStartHour) : undefined;

	const slimMessages: Record<string, unknown>[] = [];
	for (const raw of rawMessages) {
		if (!isRecordObj(raw)) continue;
		const role = raw.role;
		const slimMsg: Record<string, unknown> = {};
		if (role !== undefined) slimMsg.role = role;
		if (raw.timestamp !== undefined) slimMsg.timestamp = raw.timestamp;

		if (role === "custom") {
			if (raw.customType !== undefined) slimMsg.customType = raw.customType;
		} else if (role === "user") {
			const hasContent =
				typeof raw.content === "string"
					? raw.content.trim().length > 0
					: Array.isArray(raw.content) && raw.content.length > 0;
			slimMsg.content = hasContent ? "x" : "";
		} else if (role === "assistant") {
			if (raw.stopReason !== undefined) slimMsg.stopReason = raw.stopReason;
			if (Array.isArray(raw.content)) {
				const toolCalls: Record<string, unknown>[] = [];
				for (const block of raw.content) {
					if (!isRecordObj(block) || block.type !== "toolCall") continue;
					const slimBlock: Record<string, unknown> = { type: "toolCall" };
					if (block.id !== undefined) slimBlock.id = block.id;
					if (block.name !== undefined) slimBlock.name = block.name;
					if (isRecordObj(block.arguments)) {
						const slimArgs: Record<string, unknown> = {};
						if (block.arguments.type !== undefined) slimArgs.type = block.arguments.type;
						if (block.arguments.outcome !== undefined) slimArgs.outcome = block.arguments.outcome;
						if (block.name === "conclude" || block.name === "amend_conclude") {
							if (block.arguments.rung !== undefined) slimArgs.rung = block.arguments.rung;
							if (block.arguments.missClass !== undefined) slimArgs.missClass = block.arguments.missClass;
							if (block.arguments.retest !== undefined) slimArgs.retest = block.arguments.retest;
						}
						slimBlock.arguments = slimArgs;
					}
					toolCalls.push(slimBlock);
				}
				slimMsg.content = toolCalls;
			}
		} else if (role === "toolResult") {
			if (raw.isError !== undefined) slimMsg.isError = raw.isError;
			if (raw.toolCallId !== undefined) slimMsg.toolCallId = raw.toolCallId;
			if (raw.toolName !== undefined) slimMsg.toolName = raw.toolName;
			if (isRecordObj(raw.details)) {
				const slimDetails: Record<string, unknown> = {};
				if (raw.details.ok !== undefined) slimDetails.ok = raw.details.ok;
				if (raw.details.kind !== undefined) slimDetails.kind = raw.details.kind;
				if (raw.details.questionType !== undefined) slimDetails.questionType = raw.details.questionType;
				if (raw.details.dismissed !== undefined) slimDetails.dismissed = raw.details.dismissed;
				if (raw.details.correct !== undefined) slimDetails.correct = raw.details.correct;
				if (raw.details.targetConcludeCallId !== undefined) {
					slimDetails.targetConcludeCallId = raw.details.targetConcludeCallId;
				}
				slimMsg.details = slimDetails;
			}
		}

		slimMessages.push(slimMsg);
	}

	const sideChats = Array.isArray(record.sideChats)
		? record.sideChats.map((t) => ({
				messages: Array.isArray(t?.messages)
					? t.messages.map((m: { at?: unknown }) => ({ at: m?.at }))
					: [],
			}))
		: undefined;

	return {
		chatId: record.id,
		kind,
		updatedAt: record.updatedAt,
		messages: slimMessages,
		...(sideChats !== undefined ? { sideChats } : {}),
		...(practiceDigests !== undefined ? { practiceDigests } : {}),
	};
}

interface MomentumSessionCacheEntry {
	updatedAt: string;
	messageCount: number | undefined;
	fileSig: string | null;
	value: MomentumSessionInput;
}

export class MomentumSessionCache {
	private readonly chatsDir: string | null;
	private dayStartHour: number | null = null;
	private readonly entries = new Map<string, MomentumSessionCacheEntry>();

	constructor(learningDirectory?: string) {
		this.chatsDir =
			typeof learningDirectory === "string" && learningDirectory.trim().length > 0
				? path.join(learningDirectory, "chats")
				: null;
	}

	private readFileSig(chatId: string): string | null {
		if (!this.chatsDir || !SAFE_CHAT_ID_RE.test(chatId)) return null;
		try {
			const stat = fs.statSync(path.join(this.chatsDir, `${chatId}.json`), {
				throwIfNoEntry: false,
				bigint: true,
			});
			if (!stat || !stat.isFile()) return null;
			return `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
		} catch {
			return null;
		}
	}

	getOrLoad(
		meta: { id: string; updatedAt: string; messageCount?: number },
		dayStartHour: number,
		loader: () => MomentumRawSessionRecord | null,
	): MomentumSessionInput | null {
		if (this.dayStartHour !== null && this.dayStartHour !== dayStartHour) {
			this.entries.clear();
		}
		this.dayStartHour = dayStartHour;

		const fileSig = this.readFileSig(meta.id);
		const cached = this.entries.get(meta.id);
		if (
			cached &&
			cached.updatedAt === meta.updatedAt &&
			cached.messageCount === meta.messageCount &&
			cached.fileSig === fileSig
		) {
			return cached.value;
		}

		let record: MomentumRawSessionRecord | null = null;
		try {
			record = loader();
		} catch {
			record = null;
		}
		if (!record) {
			this.entries.delete(meta.id);
			return null;
		}

		const slim = slimMomentumSessionRecord(record, dayStartHour);
		this.entries.set(meta.id, {
			updatedAt: meta.updatedAt,
			messageCount: meta.messageCount,
			fileSig,
			value: slim,
		});
		return slim;
	}

	invalidateChat(chatId: string): void {
		this.entries.delete(chatId);
	}

	prune(liveIds: ReadonlySet<string>): void {
		for (const id of this.entries.keys()) {
			if (!liveIds.has(id)) {
				this.entries.delete(id);
			}
		}
	}

	clear(): void {
		this.entries.clear();
		this.dayStartHour = null;
	}
}

export function loadTodayMomentumSessions(req: LoadMomentumSessionsRequest): LoadMomentumSessionsResult {
	const includeLaterUpdated = req.includeLaterUpdated === true;
	const dayWindow = includeLaterUpdated ? studyDayWindowMs(req.todayKey, req.dayStartHour) : null;
	const sessionMetaById = new Map<string, { id: string; updatedAt: string; messageCount?: number }>();
	for (const s of req.sessions) {
		sessionMetaById.set(s.id, s);
	}
	if (req.cache) {
		req.cache.prune(new Set(sessionMetaById.keys()));
	}

	const todayList = req.sessions
		.filter((s) => {
			const updatedMs = Date.parse(s.updatedAt);
			if (!Number.isFinite(updatedMs)) return false;
			if (dayWindow) {
				return updatedMs >= dayWindow.startMs;
			}
			return getStudyDayKey(updatedMs, req.dayStartHour) === req.todayKey;
		})
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

	const idsToLoad = new Set<string>(todayList.map((s) => s.id));
	if (req.preferredActiveChatId) {
		idsToLoad.add(req.preferredActiveChatId);
	}

	const momentumSessions: MomentumSessionInput[] = [];
	const loadedIds = new Set<string>();
	for (const id of idsToLoad) {
		if (req.cache) {
			const meta = sessionMetaById.get(id);
			if (meta) {
				const cachedInput = req.cache.getOrLoad(meta, req.dayStartHour, () => req.getSession(id));
				if (!cachedInput) continue;
				loadedIds.add(cachedInput.chatId);
				momentumSessions.push(cachedInput);
				continue;
			}
			// preferredActiveChatId absent from req.sessions: bypass cache and drop any stale entry
			req.cache.invalidateChat(id);
		}
		let record = null;
		try {
			record = req.getSession(id);
		} catch {
			record = null;
		}
		if (!record) continue;
		loadedIds.add(record.id);
		const messages = Array.isArray(record.messages) ? record.messages : [];
		const kind = record.kind ?? "teach";
		momentumSessions.push({
			chatId: record.id,
			kind,
			updatedAt: record.updatedAt,
			messages,
			sideChats: record.sideChats,
			practiceDigests:
				kind === "practice" ? extractChatPracticeDigests(record.id, messages, req.dayStartHour) : undefined,
		});
	}

	const effectiveActiveChatId =
		req.preferredActiveChatId && loadedIds.has(req.preferredActiveChatId)
			? req.preferredActiveChatId
			: todayList.find((s) => loadedIds.has(s.id))?.id ?? null;

	return { momentumSessions, effectiveActiveChatId };
}

export function createFsFocusReportAdapter(dataDirectory: string): MomentumFocusReportAdapter {
	const reportPath = path.join(dataDirectory, FOCUS_REPORT_FILENAME);
	return {
		exists: () => fs.existsSync(reportPath),
		write: (json: string) => {
			assertNotSymlinkDirectory(dataDirectory);
			fs.mkdirSync(dataDirectory, { recursive: true });
			assertNotSymlinkDirectory(dataDirectory);
			writeFileAtomicSync(dataDirectory, reportPath, json);
		},
	};
}

export function createFsSoundReader(dataDirectory: string): MomentumSoundFileReader {
	return (cue: MomentumSoundCue, ext: ".mp3" | ".wav" | ".ogg"): Buffer | null => {
		assertNotSymlinkDirectory(dataDirectory);
		const soundsDir = path.join(dataDirectory, "sounds");
		if (!fs.existsSync(soundsDir)) {
			return null;
		}
		assertNotSymlinkDirectory(soundsDir);
		const filePath = path.join(soundsDir, `${cue}${ext}`);
		assertSafeChildFile(soundsDir, filePath);
		const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
		if (!stat || !stat.isFile() || stat.size <= 0 || stat.size > MAX_MOMENTUM_SOUND_BYTES) {
			return null;
		}
		const buf = fs.readFileSync(filePath);
		if (buf.byteLength <= 0 || buf.byteLength > MAX_MOMENTUM_SOUND_BYTES) {
			return null;
		}
		return buf;
	};
}

export function createMomentumEngine(adapters: MomentumEngineAdapters): MomentumEngine {
	const nowFn = adapters.now ?? Date.now;
	const debounceMs = adapters.debounceMs ?? DEFAULT_DEBOUNCE_MS;

	let disposed = false;
	let lastActiveChatId: string | null = null;
	let momentumDebounceTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingMomentumChatId: string | null = null;
	let lastWrittenFocusReportFingerprint: string | null = null;
	const seenBatchIdsSet = new Set<string>();
	const seenBatchIdsQueue: string[] = [];

	const isAborted = (): boolean => disposed || adapters.isAborted() || adapters.signal?.aborted === true;

	const clearMomentumTimer = (): void => {
		if (momentumDebounceTimer) {
			clearTimeout(momentumDebounceTimer);
			momentumDebounceTimer = null;
		}
		pendingMomentumChatId = null;
	};
	if (adapters.signal) {
		adapters.signal.addEventListener("abort", clearMomentumTimer, { once: true });
	}

	const rememberBatchId = (batchId: string): void => {
		if (seenBatchIdsSet.has(batchId)) return;
		seenBatchIdsSet.add(batchId);
		seenBatchIdsQueue.push(batchId);
		while (seenBatchIdsQueue.length > MAX_MOMENTUM_SEEN_BATCH_IDS) {
			const oldest = seenBatchIdsQueue.shift()!;
			seenBatchIdsSet.delete(oldest);
		}
	};

	const computeCurrentMomentum = (opts?: {
		activeChatId?: string | null;
		todayIso?: string;
		nowMs?: number;
		persistedOverride?: MomentumPersistedState;
		includeLaterUpdated?: boolean;
	}): MomentumSnapshot => {
		const nowMs = opts?.nowMs ?? nowFn();
		const hasExplicitToday = typeof opts?.todayIso === "string" && opts.todayIso.trim().length > 0;
		const practiceSettings = resolvePracticeSettings(adapters.getState());
		const effectiveTodayIso = hasExplicitToday
			? resolveTodayIso(opts.todayIso)
			: getStudyDayKey(nowMs, practiceSettings.dayStartHour);
		const preferredChatId = opts?.activeChatId ?? lastActiveChatId;
		return adapters.getRoadmapContext({
			todayIso: effectiveTodayIso,
			activeChatId: preferredChatId,
			nowMs,
			explicitTodayIso: hasExplicitToday,
			persistedOverride: opts?.persistedOverride,
			includeLaterUpdated: opts?.includeLaterUpdated,
		}).momentum;
	};

	const computeExactReadinessForDay = (todayKey: string, nowMs: number): number | null =>
		computeExamReadinessStats(
			adapters.getRoadmapContext({
				todayIso: todayKey,
				activeChatId: lastActiveChatId,
				nowMs,
				explicitTodayIso: true,
			}).adaptiveRoadmap,
		)?.exactPct ?? null;

	const syncFocusReport = (snap: MomentumSnapshot, persisted: MomentumPersistedState | undefined): void => {
		if (isAborted()) return;
		try {
			const practiceSettings = resolvePracticeSettings(adapters.getState());
			const report = buildFocusReport({
				snapshot: snap,
				persisted,
				dayStartHour: practiceSettings.dayStartHour,
			});
			const { json, fingerprint } = serializeFocusReport(report);
			if (lastWrittenFocusReportFingerprint === fingerprint && adapters.focusReport.exists()) {
				return;
			}
			adapters.focusReport.write(json);
			lastWrittenFocusReportFingerprint = fingerprint;
		} catch {
			// Fail-silent: focus-report.json export must never break RPCs or event loop.
			// Deliberately skip updating lastWrittenFocusReportFingerprint so next event retries.
		}
	};

	const finalizeStaleMomentumDay = (
		prev: MomentumPersistedState,
		targetStudyDay: string,
		dayStartHour: number,
		targetReadinessOverride?: number | null,
	): MomentumPersistedState => {
		const prevWindow = studyDayWindowMs(prev.studyDay, dayStartHour);
		const prevFinalSnap = computeCurrentMomentum({
			activeChatId: null,
			todayIso: prev.studyDay,
			nowMs: prevWindow.endMs,
			persistedOverride: prev,
			includeLaterUpdated: true,
		});
		const recomputed = buildDailyRollup(prevFinalSnap, {
			microGlanceCount: prev.microGlanceCount,
			appOpenCount: prev.appOpenCount,
			lessonOpenCount: prev.lessonOpenCount,
		});
		const reconciled = reconcileRolloverRollup(recomputed, prev.todayRollup);
		const nextHistory = upsertDailyHistory(prev.dailyHistory, reconciled, targetStudyDay);
		const targetReadiness =
			targetReadinessOverride !== undefined
				? targetReadinessOverride
				: computeExactReadinessForDay(targetStudyDay, nowFn());
		return {
			studyDay: targetStudyDay,
			pauses: [],
			...(targetReadiness !== null ? { dayStartReadinessPct: targetReadiness } : {}),
			...(nextHistory.length > 0 ? { dailyHistory: nextHistory } : {}),
			...(prev.soundEnabled !== undefined ? { soundEnabled: prev.soundEnabled } : {}),
			...(prev.pillHidden === true ? { pillHidden: true } : {}),
			...(prev.dailyMinutesBudget !== undefined ? { dailyMinutesBudget: prev.dailyMinutesBudget } : {}),
		};
	};

	const captureDayStartReadinessBeforeMutation = (
		studyDayKey: string,
		nowMs: number,
	): MomentumPersistedState | undefined => {
		const currentState = adapters.getState();
		if (currentState.momentum && currentState.momentum.studyDay > studyDayKey) {
			return undefined;
		}
		if (
			currentState.momentum?.studyDay === studyDayKey &&
			currentState.momentum.dayStartReadinessPct !== undefined
		) {
			return undefined;
		}
		const preReadiness = computeExactReadinessForDay(studyDayKey, nowMs);
		if (preReadiness === null) {
			return undefined;
		}
		if (currentState.momentum && currentState.momentum.studyDay < studyDayKey) {
			return finalizeStaleMomentumDay(
				currentState.momentum,
				studyDayKey,
				resolvePracticeSettings(currentState).dayStartHour,
				preReadiness,
			);
		}
		return {
			...(currentState.momentum ?? { studyDay: studyDayKey, pauses: [] }),
			studyDay: studyDayKey,
			dayStartReadinessPct: preReadiness,
		};
	};

	const scheduleEmit = (chatId?: string | null): void => {
		if (isAborted()) return;
		if (typeof chatId === "string" && chatId.trim().length > 0 && chatId.length <= 200) {
			lastActiveChatId = chatId.trim();
			pendingMomentumChatId = chatId.trim();
		}
		if (momentumDebounceTimer) {
			clearTimeout(momentumDebounceTimer);
		}
		momentumDebounceTimer = setTimeout(() => {
			momentumDebounceTimer = null;
			if (isAborted()) return;
			const targetChatId = pendingMomentumChatId ?? lastActiveChatId;
			pendingMomentumChatId = null;
			try {
				adapters.syncFromDiskIfChanged({ strictOnInvalid: false });
				const nowMs = nowFn();
				const currentState = adapters.getState();
				const practiceSettings = resolvePracticeSettings(currentState);
				const todayKey = getStudyDayKey(nowMs, practiceSettings.dayStartHour);
				const needsRollover = Boolean(currentState.momentum && currentState.momentum.studyDay < todayKey);
				const needsBaselineSeed =
					!needsRollover &&
					currentState.momentum?.studyDay === todayKey &&
					currentState.momentum.dayStartReadinessPct === undefined &&
					computeExactReadinessForDay(todayKey, nowMs) !== null;
				if (needsRollover || needsBaselineSeed) {
					void adapters
						.enqueue(() => {
							if (isAborted()) return;
							const curNowMs = nowFn();
							const liveState = adapters.getState();
							const curSettings = resolvePracticeSettings(liveState);
							const curTodayKey = getStudyDayKey(curNowMs, curSettings.dayStartHour);
							if (liveState.momentum && liveState.momentum.studyDay < curTodayKey) {
								const rolled = finalizeStaleMomentumDay(
									liveState.momentum,
									curTodayKey,
									curSettings.dayStartHour,
								);
								const snap = computeCurrentMomentum({
									activeChatId: targetChatId,
									nowMs: curNowMs,
									persistedOverride: rolled,
								});
								const rollup = buildDailyRollup(snap);
								if (hasRollupActivity(rollup)) {
									rolled.todayRollup = rollup;
								}
								adapters.commitMomentum(rolled);
								syncFocusReport(snap, adapters.getState().momentum);
								adapters.emitMomentumUpdated(snap);
								return;
							}
							if (
								liveState.momentum?.studyDay === curTodayKey &&
								liveState.momentum.dayStartReadinessPct === undefined
							) {
								const seededReadiness = computeExactReadinessForDay(curTodayKey, curNowMs);
								if (seededReadiness !== null) {
									const seededMomentum: MomentumPersistedState = {
										...liveState.momentum,
										dayStartReadinessPct: seededReadiness,
									};
									adapters.commitMomentum(seededMomentum);
								}
							}
							const snap = computeCurrentMomentum({ activeChatId: targetChatId, nowMs: curNowMs });
							syncFocusReport(snap, adapters.getState().momentum);
							adapters.emitMomentumUpdated(snap);
						})
						.catch(() => {
							// Live notification must never crash the backend event loop
						});
					return;
				}
				const momentumSnap = computeCurrentMomentum({ activeChatId: targetChatId, nowMs });
				syncFocusReport(momentumSnap, adapters.getState().momentum);
				adapters.emitMomentumUpdated(momentumSnap);
			} catch {
				// Live notification must never crash the backend event loop
			}
		}, debounceMs);
		momentumDebounceTimer.unref?.();
	};

	const readSound = (rawInput: unknown): ReadMomentumSoundResult => {
		try {
			const input = asInputObject(rawInput);
			const cue = typeof input.cue === "string" ? input.cue : "";
			if (!ALLOWED_MOMENTUM_SOUND_CUES.has(cue as MomentumSoundCue)) {
				return null;
			}
			for (const { ext, mime } of MOMENTUM_SOUND_EXTS) {
				const raw = adapters.readSoundFile(cue as MomentumSoundCue, ext);
				if (!raw || raw.byteLength <= 0 || raw.byteLength > MAX_MOMENTUM_SOUND_BYTES) {
					continue;
				}
				const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
				return { mime, base64: buf.toString("base64") };
			}
			return null;
		} catch {
			return null;
		}
	};

	const getSnapshot = (rawInput?: unknown, nowMs?: number): MomentumSnapshot => {
		adapters.syncFromDiskIfChanged({ strictOnInvalid: false });
		const input = asInputObject(rawInput);
		let activeChatId: string | null | undefined = undefined;
		if (typeof input.activeChatId === "string" && input.activeChatId.trim()) {
			const trimmed = input.activeChatId.trim();
			if (trimmed.length <= 200) {
				lastActiveChatId = trimmed;
				activeChatId = trimmed;
			}
		} else if (input.activeChatId === null) {
			activeChatId = null;
		}
		const todayIso = typeof input.todayIso === "string" ? input.todayIso : undefined;
		return computeCurrentMomentum({ activeChatId, todayIso, nowMs });
	};

	const dispatchAction = (rawInput: unknown): Promise<MomentumSnapshot> =>
		adapters.enqueue(() => {
			const input = asInputObject(rawInput);
			const action = input.action;
			if (
				action !== "toggle-pause" &&
				action !== "set-pause" &&
				action !== "set-sound" &&
				action !== "set-budget" &&
				action !== "toggle-hidden" &&
				action !== "record-away" &&
				action !== "record-telemetry" &&
				action !== "reset-today"
			) {
				throw new Error("Érvénytelen momentum művelet.");
			}
			const nowMs = nowFn();
			const currentState = adapters.getState();
			const practiceSettings = resolvePracticeSettings(currentState);
			const hasExplicitToday = typeof input.todayIso === "string" && input.todayIso.trim().length > 0;
			const todayKey = hasExplicitToday
				? resolveTodayIso(input.todayIso)
				: getStudyDayKey(nowMs, practiceSettings.dayStartHour);

			if (typeof input.activeChatId === "string" && input.activeChatId.trim() && input.activeChatId.length <= 200) {
				lastActiveChatId = input.activeChatId.trim();
			}
			const resolvedChatId =
				typeof input.activeChatId === "string" && input.activeChatId.trim()
					? input.activeChatId.trim()
					: lastActiveChatId;

			const prev = currentState.momentum;

			// Clock-backwards / older explicit todayIso guard: never regress studyDay or wipe newer-day data!
			if (prev && prev.studyDay > todayKey) {
				const isPreferenceAction =
					action === "set-sound" || action === "set-budget" || action === "toggle-hidden";
				if (!isPreferenceAction) {
					return computeCurrentMomentum({
						activeChatId: resolvedChatId,
						todayIso: hasExplicitToday ? todayKey : undefined,
						nowMs,
					});
				}
				const preserved = clonePersistedMomentum(prev, prev.studyDay);
				if (action === "set-sound") {
					if (typeof input.soundEnabled !== "boolean") {
						throw new Error("A soundEnabled mező logikai érték (boolean) kell legyen.");
					}
					preserved.soundEnabled = input.soundEnabled;
				} else if (action === "set-budget") {
					if (
						typeof input.dailyMinutesBudget !== "number" ||
						!Number.isFinite(input.dailyMinutesBudget) ||
						input.dailyMinutesBudget < MIN_DAILY_MOMENTUM_BUDGET_MINUTES ||
						input.dailyMinutesBudget > MAX_DAILY_MOMENTUM_BUDGET_MINUTES
					) {
						throw new Error(
							`A napi időkeret ${MIN_DAILY_MOMENTUM_BUDGET_MINUTES} és ${MAX_DAILY_MOMENTUM_BUDGET_MINUTES} perc közötti szám kell legyen.`,
						);
					}
					preserved.dailyMinutesBudget = Math.round(input.dailyMinutesBudget);
				} else if (action === "toggle-hidden") {
					if (input.pillHidden !== undefined && typeof input.pillHidden !== "boolean") {
						throw new Error("A pillHidden mező logikai érték (boolean) kell legyen.");
					}
					const wantHidden =
						typeof input.pillHidden === "boolean" ? input.pillHidden : !(prev.pillHidden === true);
					if (wantHidden) {
						preserved.pillHidden = true;
					} else {
						delete preserved.pillHidden;
					}
				}
				adapters.commitMomentum(preserved);
				const prevWindow = studyDayWindowMs(preserved.studyDay, practiceSettings.dayStartHour);
				const reportSnap = computeCurrentMomentum({
					activeChatId: resolvedChatId,
					todayIso: preserved.studyDay,
					nowMs: nowMs < prevWindow.startMs ? prevWindow.endMs : nowMs,
				});
				syncFocusReport(reportSnap, adapters.getState().momentum);
				const returnedSnap = computeCurrentMomentum({
					activeChatId: resolvedChatId,
					todayIso: hasExplicitToday ? todayKey : undefined,
					nowMs,
				});
				adapters.emitMomentumUpdated(returnedSnap);
				return returnedSnap;
			}

			// Stale-day rollover (prev.studyDay < todayKey): finalize prior day into dailyHistory first!
			const didRollover = Boolean(prev && prev.studyDay < todayKey);
			const baseMomentum: MomentumPersistedState = didRollover
				? finalizeStaleMomentumDay(prev!, todayKey, practiceSettings.dayStartHour)
				: clonePersistedMomentum(prev, todayKey);

			const nextMomentum: MomentumPersistedState = {
				...baseMomentum,
				pauses: baseMomentum.pauses.map((p) => ({ startMs: p.startMs, endMs: p.endMs })),
				...(baseMomentum.awayIntervals
					? { awayIntervals: baseMomentum.awayIntervals.map((a) => ({ startMs: a.startMs, endMs: a.endMs })) }
					: {}),
				...(baseMomentum.seenBootIds ? { seenBootIds: [...baseMomentum.seenBootIds] } : {}),
				...(baseMomentum.dailyHistory
					? { dailyHistory: baseMomentum.dailyHistory.map((h) => ({ ...h })) }
					: {}),
			};

			const existingAway = nextMomentum.awayIntervals ?? [];
			let snapNowMs = nowMs;
			let batchIdToRemember: string | null = null;
			let seededBaseline = false;
			if (action !== "reset-today" && nextMomentum.dayStartReadinessPct === undefined) {
				const seededReadiness = computeExactReadinessForDay(todayKey, nowMs);
				if (seededReadiness !== null) {
					nextMomentum.dayStartReadinessPct = seededReadiness;
					seededBaseline = true;
				}
			}

			const applyAwayBatch = (
				rawIntervals: MomentumAwayInterval[],
				dayStartMs: number,
				upperBound: number,
			): { changed: boolean; capped: MomentumAwayInterval[] } => {
				const accepted: MomentumAwayInterval[] = [];
				for (const entry of rawIntervals) {
					const cs = Math.max(entry.startMs, dayStartMs);
					const ce = Math.min(entry.endMs, upperBound);
					if (ce - cs >= MOMENTUM_AWAY_MIN_MS) {
						accepted.push({ startMs: cs, endMs: ce });
					}
				}
				if (accepted.length === 0) {
					return { changed: false, capped: existingAway };
				}
				const merged = mergeIntervals([...existingAway, ...accepted]);
				const capped =
					merged.length > MAX_MOMENTUM_AWAY_INTERVALS
						? merged.slice(merged.length - MAX_MOMENTUM_AWAY_INTERVALS)
						: merged;
				const sameAsBefore =
					capped.length === existingAway.length &&
					capped.every(
						(c, idx) =>
							c.startMs === existingAway[idx]!.startMs && c.endMs === existingAway[idx]!.endMs,
					);
				return { changed: !sameAsBefore, capped };
			};

			if (action === "toggle-pause" || action === "set-pause") {
				const openIdx = nextMomentum.pauses.findIndex((p) => p.endMs === null);
				const wantPaused = action === "toggle-pause" ? openIdx === -1 : Boolean(input.paused);
				if (wantPaused && openIdx === -1) {
					while (nextMomentum.pauses.length >= MAX_MOMENTUM_PAUSES) {
						nextMomentum.pauses.shift();
					}
					nextMomentum.pauses.push({ startMs: nowMs, endMs: null });
				} else if (!wantPaused && openIdx !== -1) {
					for (const p of nextMomentum.pauses) {
						if (p.endMs === null) {
							p.endMs = Math.max(p.startMs, nowMs);
						}
					}
				}
			} else if (action === "set-sound") {
				if (typeof input.soundEnabled !== "boolean") {
					throw new Error("A soundEnabled mező logikai érték (boolean) kell legyen.");
				}
				nextMomentum.soundEnabled = input.soundEnabled;
			} else if (action === "set-budget") {
				if (
					typeof input.dailyMinutesBudget !== "number" ||
					!Number.isFinite(input.dailyMinutesBudget) ||
					input.dailyMinutesBudget < MIN_DAILY_MOMENTUM_BUDGET_MINUTES ||
					input.dailyMinutesBudget > MAX_DAILY_MOMENTUM_BUDGET_MINUTES
				) {
					throw new Error(
						`A napi időkeret ${MIN_DAILY_MOMENTUM_BUDGET_MINUTES} és ${MAX_DAILY_MOMENTUM_BUDGET_MINUTES} perc közötti szám kell legyen.`,
					);
				}
				nextMomentum.dailyMinutesBudget = Math.round(input.dailyMinutesBudget);
			} else if (action === "toggle-hidden") {
				if (input.pillHidden !== undefined && typeof input.pillHidden !== "boolean") {
					throw new Error("A pillHidden mező logikai érték (boolean) kell legyen.");
				}
				const wantHidden =
					typeof input.pillHidden === "boolean" ? input.pillHidden : !(prev?.pillHidden === true);
				if (wantHidden) {
					nextMomentum.pillHidden = true;
				} else {
					delete nextMomentum.pillHidden;
				}
			} else if (action === "record-away") {
				const rawAway = validateIntervalBatch(input.awayIntervals, "awayIntervals", 1);
				const { startMs: dayStartMs, endMs: dayEndMs } = studyDayWindowMs(
					todayKey,
					practiceSettings.dayStartHour,
				);
				const effectiveStartMs =
					typeof nextMomentum.resetAtMs === "number" && nextMomentum.resetAtMs > 0
						? Math.max(dayStartMs, nextMomentum.resetAtMs)
						: dayStartMs;
				const upperBound = hasExplicitToday ? dayEndMs : Math.min(nowMs, dayEndMs);
				const { changed, capped } = applyAwayBatch(rawAway, effectiveStartMs, upperBound);
				if (!changed && !didRollover && !seededBaseline) {
					return computeCurrentMomentum({
						activeChatId: resolvedChatId,
						todayIso: hasExplicitToday ? todayKey : undefined,
						nowMs:
							hasExplicitToday && nowMs < dayStartMs && capped.length > 0
								? capped[capped.length - 1]!.endMs
								: nowMs,
					});
				}
				if (capped.length > 0) {
					nextMomentum.awayIntervals = capped;
				}
				if (hasExplicitToday && nowMs < dayStartMs && capped.length > 0) {
					snapNowMs = capped[capped.length - 1]!.endMs;
				}
			} else if (action === "reset-today") {
				nextMomentum.studyDay = todayKey;
				nextMomentum.resetAtMs = Math.floor(nowMs);
				nextMomentum.pauses = [];
				delete nextMomentum.awayIntervals;
				delete nextMomentum.microGlanceCount;
				delete nextMomentum.appOpenCount;
				delete nextMomentum.lessonOpenCount;
				delete nextMomentum.todayRollup;
				const resetReadiness = computeExactReadinessForDay(todayKey, nowMs);
				if (resetReadiness !== null) {
					nextMomentum.dayStartReadinessPct = resetReadiness;
				} else {
					delete nextMomentum.dayStartReadinessPct;
				}
			} else if (action === "record-telemetry") {
				let batchId: string | null = null;
				if (input.batchId !== undefined) {
					if (typeof input.batchId !== "string" || !OPAQUE_ID_RE.test(input.batchId)) {
						throw new Error("Érvénytelen batchId azonosító.");
					}
					batchId = input.batchId;
				}
				let bootId: string | null = null;
				if (input.bootId !== undefined) {
					if (typeof input.bootId !== "string" || !OPAQUE_ID_RE.test(input.bootId)) {
						throw new Error("Érvénytelen bootId azonosító.");
					}
					bootId = input.bootId;
				}
				let appOpenDelta = 0;
				if (input.appOpenDelta !== undefined) {
					if (
						typeof input.appOpenDelta !== "number" ||
						!Number.isInteger(input.appOpenDelta) ||
						input.appOpenDelta < 0 ||
						input.appOpenDelta > 10
					) {
						throw new Error("Az appOpenDelta 0 és 10 közötti egész szám kell legyen.");
					}
					appOpenDelta = input.appOpenDelta;
				}
				let lessonOpenDelta = 0;
				if (input.lessonOpenDelta !== undefined) {
					if (
						typeof input.lessonOpenDelta !== "number" ||
						!Number.isInteger(input.lessonOpenDelta) ||
						input.lessonOpenDelta < 0 ||
						input.lessonOpenDelta > 50
					) {
						throw new Error("A lessonOpenDelta 0 és 50 közötti egész szám kell legyen.");
					}
					lessonOpenDelta = input.lessonOpenDelta;
				}
				const rawMicro =
					input.microGlances !== undefined
						? validateIntervalBatch(input.microGlances, "microGlances", 0)
						: [];
				const rawNeutral =
					input.neutralPauses !== undefined
						? validateIntervalBatch(input.neutralPauses, "neutralPauses", 0)
						: [];
				const rawAway =
					input.awayIntervals !== undefined
						? validateIntervalBatch(input.awayIntervals, "awayIntervals", 0)
						: [];

				if (
					input.awayIntervals === undefined &&
					input.microGlances === undefined &&
					input.neutralPauses === undefined &&
					input.appOpenDelta === undefined &&
					input.lessonOpenDelta === undefined
				) {
					throw new Error("A record-telemetry híváshoz legalább egy telemetria mező szükséges.");
				}

				// In-memory retry dedup for retried telemetry batches (including across 04:00 rollover!)
				const isDuplicateBatch = batchId !== null && seenBatchIdsSet.has(batchId);
				if (isDuplicateBatch && !didRollover && !seededBaseline) {
					return computeCurrentMomentum({
						activeChatId: resolvedChatId,
						todayIso: hasExplicitToday ? todayKey : undefined,
						nowMs,
					});
				}

				const { startMs: dayStartMs, endMs: dayEndMs } = studyDayWindowMs(
					todayKey,
					practiceSettings.dayStartHour,
				);
				const effectiveStartMs =
					typeof nextMomentum.resetAtMs === "number" && nextMomentum.resetAtMs > 0
						? Math.max(dayStartMs, nextMomentum.resetAtMs)
						: dayStartMs;
				const upperBound = hasExplicitToday ? dayEndMs : Math.min(nowMs, dayEndMs);
				let telemetryChanged = false;

				if (!isDuplicateBatch) {
					if (rawNeutral.length > 0) {
						const acceptedNeutral: MomentumAwayInterval[] = [];
						for (const entry of rawNeutral) {
							const cs = Math.max(entry.startMs, effectiveStartMs);
							const ce = Math.min(entry.endMs, upperBound);
							if (ce - cs >= MOMENTUM_AWAY_MIN_MS) {
								acceptedNeutral.push({ startMs: cs, endMs: ce });
							}
						}
						if (acceptedNeutral.length > 0) {
							const openPauses = nextMomentum.pauses.filter((p) => p.endMs === null);
							const closedExisting = nextMomentum.pauses.filter(
								(p): p is { startMs: number; endMs: number } =>
									typeof p.endMs === "number" && p.endMs > p.startMs,
							);
							const mergedClosed = mergeIntervals([...closedExisting, ...acceptedNeutral]);
							const maxClosed = Math.max(0, MAX_MOMENTUM_PAUSES - openPauses.length);
							const cappedClosed =
								mergedClosed.length > maxClosed
									? mergedClosed.slice(mergedClosed.length - maxClosed)
									: mergedClosed;
							const combinedPauses: MomentumPauseInterval[] = [
								...cappedClosed.map((c) => ({ startMs: c.startMs, endMs: c.endMs })),
								...openPauses.map((o) => ({ startMs: o.startMs, endMs: o.endMs })),
							];
							const samePauses =
								combinedPauses.length === nextMomentum.pauses.length &&
								combinedPauses.every(
									(p, idx) =>
										p.startMs === nextMomentum.pauses[idx]!.startMs &&
										p.endMs === nextMomentum.pauses[idx]!.endMs,
								);
							if (!samePauses) {
								nextMomentum.pauses = combinedPauses;
								telemetryChanged = true;
							}
						}
					}

					if (rawAway.length > 0) {
						const { changed, capped } = applyAwayBatch(rawAway, effectiveStartMs, upperBound);
						if (changed) {
							nextMomentum.awayIntervals = capped;
							telemetryChanged = true;
						}
						if (hasExplicitToday && nowMs < dayStartMs && capped.length > 0) {
							snapNowMs = capped[capped.length - 1]!.endMs;
						}
					}

					if (rawMicro.length > 0) {
						const { intervals: mergedPauses } = normalizePauseIntervals(nextMomentum.pauses, {
							nowMs: upperBound,
							todayKey,
							dayStartHour: practiceSettings.dayStartHour,
							persistedStudyDay: todayKey,
							resetAtMs: nextMomentum.resetAtMs,
						});
						const validMicro = countValidMicroGlances(rawMicro, {
							dayStartMs: effectiveStartMs,
							upperBoundMs: upperBound,
							mergedPauses,
						});
						if (validMicro > 0) {
							const prevMicro = nextMomentum.microGlanceCount ?? 0;
							const nextMicro = Math.min(MAX_MOMENTUM_MICRO_GLANCES, prevMicro + validMicro);
							if (nextMicro !== prevMicro) {
								nextMomentum.microGlanceCount = nextMicro;
								telemetryChanged = true;
							}
						}
					}

					if (appOpenDelta > 0) {
						const seenBoots = nextMomentum.seenBootIds ? [...nextMomentum.seenBootIds] : [];
						const alreadyCountedBoot = bootId !== null && seenBoots.includes(bootId);
						if (!alreadyCountedBoot) {
							if (bootId !== null) {
								seenBoots.push(bootId);
								while (seenBoots.length > MAX_MOMENTUM_SEEN_BOOT_IDS) {
									seenBoots.shift();
								}
								nextMomentum.seenBootIds = seenBoots;
								telemetryChanged = true;
							}
							const prevApp = nextMomentum.appOpenCount ?? 0;
							const nextApp = Math.min(MAX_MOMENTUM_OPENS_PER_DAY, prevApp + appOpenDelta);
							if (nextApp !== prevApp) {
								nextMomentum.appOpenCount = nextApp;
								telemetryChanged = true;
							}
						}
					}

					if (lessonOpenDelta > 0) {
						const prevLesson = nextMomentum.lessonOpenCount ?? 0;
						const nextLesson = Math.min(MAX_MOMENTUM_OPENS_PER_DAY, prevLesson + lessonOpenDelta);
						if (nextLesson !== prevLesson) {
							nextMomentum.lessonOpenCount = nextLesson;
							telemetryChanged = true;
						}
					}
				}

				if (!telemetryChanged && !didRollover && !seededBaseline) {
					if (batchId !== null) rememberBatchId(batchId);
					return computeCurrentMomentum({
						activeChatId: resolvedChatId,
						todayIso: hasExplicitToday ? todayKey : undefined,
						nowMs,
					});
				}
				batchIdToRemember = batchId;
			}

			const snap = computeCurrentMomentum({
				activeChatId: resolvedChatId,
				todayIso: hasExplicitToday ? todayKey : undefined,
				nowMs: snapNowMs,
				persistedOverride: nextMomentum,
			});
			const todayRollup = buildDailyRollup(snap, {
				microGlanceCount: nextMomentum.microGlanceCount,
				appOpenCount: nextMomentum.appOpenCount,
				lessonOpenCount: nextMomentum.lessonOpenCount,
			});
			if (hasRollupActivity(todayRollup)) {
				nextMomentum.todayRollup = todayRollup;
			}

			adapters.commitMomentum(nextMomentum);
			if (batchIdToRemember !== null) {
				rememberBatchId(batchIdToRemember);
			}
			syncFocusReport(snap, adapters.getState().momentum);
			adapters.emitMomentumUpdated(snap);
			return snap;
		});

	const dispose = (): void => {
		disposed = true;
		if (adapters.signal) {
			adapters.signal.removeEventListener("abort", clearMomentumTimer);
		}
		clearMomentumTimer();
	};

	return {
		get lastActiveChatId() {
			return lastActiveChatId;
		},
		getSnapshot,
		dispatchAction,
		readSound,
		captureDayStartReadinessBeforeMutation,
		scheduleEmit,
		dispose,
	};
}
