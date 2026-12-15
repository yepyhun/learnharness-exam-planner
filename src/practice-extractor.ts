import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { ChatListItem, ChatRecord } from "learnharness-plugin-api";
import {
	VALID_PRACTICE_MISS_CLASSES,
	VALID_PRACTICE_OUTCOMES,
	VALID_PRACTICE_RUNGS,
	classifyProblemDigest,
	studyDay,
	type DailyPracticeRating,
	type PracticeMissClass,
	type PracticeOutcome,
	type PracticeRung,
	type ProblemDigestGradeInput,
	type ProblemGrade,
} from "./fsrs-practice.ts";
import { assertNoForbiddenKeys, isPlainObject, renameWithRetrySync } from "./store.ts";
import { DEFAULT_DAY_START_HOUR, type PracticeRating } from "./types.ts";

export {
	VALID_PRACTICE_MISS_CLASSES,
	VALID_PRACTICE_OUTCOMES,
	VALID_PRACTICE_RUNGS,
	classifyProblemDigest,
	type PracticeMissClass,
	type PracticeOutcome,
	type PracticeRung,
	type ProblemDigestGradeInput,
	type ProblemGrade,
};

export type PracticePoseMode = "recall" | "discrimination" | "composition";

export const VALID_POSE_MODES: ReadonlySet<string> = new Set([
	"recall",
	"discrimination",
	"composition",
]);

export interface PracticeProblemDigest {
	concludeCallId: string;
	chatId: string;
	timestamp: number;
	studyDay: string;
	outcome: PracticeOutcome;
	rung: PracticeRung;
	missClass: PracticeMissClass;
	retest: boolean;
	mode: PracticePoseMode | null;
	verdictSnippet: string;
	targetIds?: string[];
	relatedToolCallIds?: string[];
}

export const PRACTICE_DIGEST_CACHE_VERSION = 4;

export function requiredProvenTargetCount(targetCount: number): number {
	if (targetCount <= 0) return 0;
	return targetCount <= 2 ? targetCount : Math.ceil(targetCount / 2);
}

interface PracticeDigestCacheEntry {
	updatedAt: string;
	messageCount: number;
	digests: PracticeProblemDigest[];
}

interface PracticeDigestCacheFile {
	version: typeof PRACTICE_DIGEST_CACHE_VERSION;
	dayStartHour: number;
	entries: Record<string, PracticeDigestCacheEntry>;
}

const CACHE_FILENAME = "practice-digest-cache.json";
const NON_MISTAKE_TOOL_NAMES = new Set([
	"problem",
	"conclude",
	"amend_conclude",
	"math_calculate",
	"read",
	"ls",
	"find",
	"grep",
	"research",
	"pdf",
	"show_image",
]);
const MAX_TARGET_IDS_PER_DIGEST = 64;
const MAX_RELATED_CALL_IDS_PER_DIGEST = 16;
const RUNG_ORDER: Record<string, number> = { R0: 0, R1: 1, R2: 2, R3: 3, R4: 4, R5: 5 };

function parseFiniteTimestamp(raw: unknown): number | null {
	if (typeof raw === "number" && Number.isFinite(raw)) return raw;
	if (typeof raw === "string") {
		const parsed = Date.parse(raw);
		if (!Number.isNaN(parsed) && Number.isFinite(parsed)) return parsed;
	}
	return null;
}

function extractTargetIds(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
		if (out.length >= MAX_TARGET_IDS_PER_DIGEST) break;
	}
	return out;
}

function appendUniqueBounded(target: string[], value: string, maxLen: number): void {
	if (!value || target.length >= maxLen || target.includes(value)) return;
	target.push(value);
}

function attachRelatedCallId(digest: PracticeProblemDigest, callId: string): void {
	if (!callId) return;
	if (!digest.relatedToolCallIds) {
		digest.relatedToolCallIds = [callId];
		return;
	}
	appendUniqueBounded(digest.relatedToolCallIds, callId, MAX_RELATED_CALL_IDS_PER_DIGEST);
}

interface PluginPoseMeta {
	mode: PracticePoseMode | null;
	targetIds: string[];
}

function collectCleanToolResults(messages: readonly unknown[]): {
	cleanIds: Set<string>;
	erroredIds: Set<string>;
	timestampsById: Map<string, number>;
	amendTargetById: Map<string, string>;
	pluginPoseIds: Set<string>;
	pluginPoseMetaById: Map<string, PluginPoseMeta>;
} {
	const cleanIds = new Set<string>();
	const erroredIds = new Set<string>();
	const timestampsById = new Map<string, number>();
	const amendTargetById = new Map<string, string>();
	const pluginPoseIds = new Set<string>();
	const pluginPoseMetaById = new Map<string, PluginPoseMeta>();
	for (const raw of messages) {
		if (!raw || typeof raw !== "object") continue;
		const m = raw as Record<string, unknown>;
		if (m.role !== "toolResult") continue;
		if (typeof m.toolCallId !== "string" || !m.toolCallId) continue;
		if (m.isError === true) {
			erroredIds.add(m.toolCallId);
			cleanIds.delete(m.toolCallId);
			amendTargetById.delete(m.toolCallId);
			pluginPoseIds.delete(m.toolCallId);
			pluginPoseMetaById.delete(m.toolCallId);
			continue;
		}
		if (erroredIds.has(m.toolCallId)) continue;
		cleanIds.add(m.toolCallId);
		const ts = parseFiniteTimestamp(m.timestamp);
		if (ts !== null) timestampsById.set(m.toolCallId, ts);
		if (isPlainObject(m.details)) {
			if (typeof m.details.targetConcludeCallId === "string") {
				const targetId = m.details.targetConcludeCallId.trim();
				if (targetId.length > 0) {
					amendTargetById.set(m.toolCallId, targetId);
				}
			}
			if (isPlainObject(m.details.pluginProblem)) {
				const pp = m.details.pluginProblem;
				if (pp.protocolVersion === 1 && typeof pp.problemId === "string" && pp.problemId.trim().length > 0) {
					pluginPoseIds.add(m.toolCallId);
					const ppInput = isPlainObject(pp.input) ? pp.input : null;
					const ppMode: PracticePoseMode | null =
						ppInput && typeof ppInput.mode === "string" && VALID_POSE_MODES.has(ppInput.mode)
							? (ppInput.mode as PracticePoseMode)
							: null;
					const ppTargets = ppInput ? extractTargetIds(ppInput.target) : [];
					pluginPoseMetaById.set(m.toolCallId, { mode: ppMode, targetIds: ppTargets });
				}
			}
		}
	}
	return { cleanIds, erroredIds, timestampsById, amendTargetById, pluginPoseIds, pluginPoseMetaById };
}

export function extractChatPracticeDigests(
	chatId: string,
	messages: readonly unknown[],
	dayStartHour = DEFAULT_DAY_START_HOUR,
): PracticeProblemDigest[] {
	if (!Array.isArray(messages) || messages.length === 0) return [];
	const { cleanIds, erroredIds, timestampsById, amendTargetById, pluginPoseIds, pluginPoseMetaById } =
		collectCleanToolResults(messages);
	const digests: PracticeProblemDigest[] = [];
	const digestByConcludeId = new Map<string, PracticeProblemDigest>();
	let lastPoseMode: PracticePoseMode | null = null;
	let lastPoseTargetIds: string[] = [];
	let pendingRelatedCallIds: string[] = [];
	let lastDigest: PracticeProblemDigest | null = null;

	for (const raw of messages) {
		if (!raw || typeof raw !== "object") continue;
		const m = raw as Record<string, unknown>;
		if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
		const msgTs = parseFiniteTimestamp(m.timestamp);
		const assistantAborted = m.stopReason === "error" || m.stopReason === "aborted";

		const msgBlocks: Array<{
			callId: string;
			name: string;
			args: Record<string, unknown> | null;
			isPose: boolean;
			isConclude: boolean;
			isAmend: boolean;
			isRelated: boolean;
		}> = [];

		for (const blockRaw of m.content) {
			if (!blockRaw || typeof blockRaw !== "object") continue;
			const block = blockRaw as Record<string, unknown>;
			if (block.type !== "toolCall") continue;
			const callId = typeof block.id === "string" ? block.id : "";
			const name = typeof block.name === "string" ? block.name : "";
			if (!callId) continue;

			const args =
				block.arguments && typeof block.arguments === "object" && !Array.isArray(block.arguments)
					? (block.arguments as Record<string, unknown>)
					: null;

			const isClean = cleanIds.has(callId);
			const isHostVerifiedPluginPose = pluginPoseIds.has(callId);
			const isFallbackPluginPose =
				args !== null &&
				typeof args.mode === "string" &&
				VALID_POSE_MODES.has(args.mode) &&
				typeof args.statement === "string" &&
				typeof args.modelSolution === "string";
			const isPluginPose =
				name !== "problem" &&
				name !== "conclude" &&
				name !== "amend_conclude" &&
				!NON_MISTAKE_TOOL_NAMES.has(name) &&
				(isHostVerifiedPluginPose || isFallbackPluginPose);
			const isPose = isClean && (name === "problem" || isPluginPose);
			const isConclude = isClean && name === "conclude";
			const isAmend = isClean && name === "amend_conclude";
			const isRelated =
				!erroredIds.has(callId) &&
				name.length > 0 &&
				!NON_MISTAKE_TOOL_NAMES.has(name) &&
				!isPluginPose;

			msgBlocks.push({ callId, name, args, isPose, isConclude, isAmend, isRelated });
		}

		let discardTrailingSiblings = false;
		for (let i = 0; i < msgBlocks.length; i += 1) {
			const b = msgBlocks[i]!;

			if (b.isPose) {
				const pluginMeta = b.name !== "problem" ? pluginPoseMetaById.get(b.callId) : undefined;
				const argMode: PracticePoseMode | null =
					typeof b.args?.mode === "string" && VALID_POSE_MODES.has(b.args.mode)
						? (b.args.mode as PracticePoseMode)
						: null;
				lastPoseMode = pluginMeta?.mode ?? argMode;
				lastPoseTargetIds =
					pluginMeta && pluginMeta.targetIds.length > 0
						? [...pluginMeta.targetIds]
						: extractTargetIds(b.args?.target);
				pendingRelatedCallIds = [];
				lastDigest = null;
				discardTrailingSiblings = false;
				continue;
			}

			if (b.isConclude) {
				const rawOutcome = typeof b.args?.outcome === "string" ? b.args.outcome : "";
				// dismissed and unknown outcomes reset active problem state
				if (!VALID_PRACTICE_OUTCOMES.has(rawOutcome)) {
					lastPoseMode = null;
					lastPoseTargetIds = [];
					pendingRelatedCallIds = [];
					lastDigest = null;
					discardTrailingSiblings = true;
					continue;
				}
				const outcome = rawOutcome as PracticeOutcome;
				const rung: PracticeRung =
					typeof b.args?.rung === "string" && VALID_PRACTICE_RUNGS.has(b.args.rung) ? (b.args.rung as PracticeRung) : null;
				const missClass: PracticeMissClass =
					typeof b.args?.missClass === "string" && VALID_PRACTICE_MISS_CLASSES.has(b.args.missClass)
						? (b.args.missClass as PracticeMissClass)
						: null;
				const retest = b.args?.retest === true;
				const verdictSnippet = typeof b.args?.verdict === "string" ? b.args.verdict.trim().slice(0, 200) : "";
				const ts = timestampsById.get(b.callId) ?? msgTs;
				if (ts === null) {
					lastPoseMode = null;
					lastPoseTargetIds = [];
					pendingRelatedCallIds = [];
					lastDigest = null;
					discardTrailingSiblings = true;
					continue;
				}

				const targetIds = lastPoseTargetIds.length > 0 ? [...lastPoseTargetIds] : undefined;
				const relatedToolCallIds = pendingRelatedCallIds.length > 0 ? [...pendingRelatedCallIds] : undefined;
				const digest: PracticeProblemDigest = {
					concludeCallId: b.callId,
					chatId,
					timestamp: ts,
					studyDay: studyDay(ts, dayStartHour),
					outcome,
					rung,
					missClass,
					retest,
					mode: lastPoseMode,
					verdictSnippet,
					...(targetIds ? { targetIds } : {}),
					...(relatedToolCallIds ? { relatedToolCallIds } : {}),
				};
				digests.push(digest);
				digestByConcludeId.set(digest.concludeCallId, digest);
				lastPoseMode = null;
				lastPoseTargetIds = [];
				pendingRelatedCallIds = [];
				lastDigest = digest;
				discardTrailingSiblings = false;
				continue;
			}

			if (b.isAmend) {
				if (!assistantAborted) {
					const targetId = amendTargetById.get(b.callId);
					const target = targetId ? digestByConcludeId.get(targetId) : undefined;
					const rawOutcome = typeof b.args?.outcome === "string" ? b.args.outcome : "";
					if (target && VALID_PRACTICE_OUTCOMES.has(rawOutcome)) {
						target.outcome = rawOutcome as PracticeOutcome;
						target.rung =
							typeof b.args?.rung === "string" && VALID_PRACTICE_RUNGS.has(b.args.rung)
								? (b.args.rung as PracticeRung)
								: null;
						target.missClass =
							typeof b.args?.missClass === "string" && VALID_PRACTICE_MISS_CLASSES.has(b.args.missClass)
								? (b.args.missClass as PracticeMissClass)
								: null;
						target.retest = b.args?.retest === true;
						target.verdictSnippet = typeof b.args?.verdict === "string" ? b.args.verdict.trim().slice(0, 200) : "";
					}
				}
				continue;
			}

			if (b.isRelated) {
				if (discardTrailingSiblings) continue;
				let hasUpcomingConclude = false;
				for (let j = i + 1; j < msgBlocks.length; j += 1) {
					if (msgBlocks[j]!.isPose) break;
					if (msgBlocks[j]!.isConclude) {
						hasUpcomingConclude = true;
						break;
					}
				}
				if (hasUpcomingConclude) {
					appendUniqueBounded(pendingRelatedCallIds, b.callId, MAX_RELATED_CALL_IDS_PER_DIGEST);
				} else if (lastDigest !== null) {
					attachRelatedCallId(lastDigest, b.callId);
				} else {
					appendUniqueBounded(pendingRelatedCallIds, b.callId, MAX_RELATED_CALL_IDS_PER_DIGEST);
				}
			}
		}
	}

	return digests;
}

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
		const laterCleanTargets = new Set<string>();
		for (let i = ordered.length - 1; i >= 0; i -= 1) {
			const item = ordered[i]!;
			const grade = classifyProblemDigest(item);
			if (grade === 1 || item.retest) {
				if (item.targetIds && item.targetIds.length > 0) {
					const uniqueTargets = new Set(item.targetIds);
					let provenCount = 0;
					for (const targetId of uniqueTargets) {
						if (laterCleanTargets.has(targetId)) provenCount += 1;
					}
					if (provenCount >= requiredProvenTargetCount(uniqueTargets.size)) {
						resolved.add(item.concludeCallId);
					}
				} else if (sawLaterClean) {
					resolved.add(item.concludeCallId);
				}
			}
			if (grade === 3) {
				sawLaterClean = true;
				if (item.targetIds) {
					for (const targetId of item.targetIds) {
						laterCleanTargets.add(targetId);
					}
				}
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

/** Returns true if any grade-1 (fail) digest in the list lacks a later clean resolution in the same chat. */
export function hasUnresolvedFailDigest(digests: readonly PracticeProblemDigest[]): boolean {
	if (digests.length === 0) return false;
	const resolved = collectResolvedCallIds(digests);
	return digests.some((d) => classifyProblemDigest(d) === 1 && !resolved.has(d.concludeCallId));
}

export interface AggregatedDailyPractice extends DailyPracticeRating {
	count: number;
	chatIds: string[];
	hasOpenRetest: boolean;
}

export type ActiveMistakesForDay = boolean | ((studyDay: string) => boolean);

export interface AggregateDailyRatingsOptions {
	coldCheckChatIds?: ReadonlySet<string>;
}

/** Idempotens (topicKey, studyDay) -> napi FSRS rating (1..4) aggregáció. */
export function aggregateDailyRatings(
	digests: readonly PracticeProblemDigest[],
	hasActiveMistakes: ActiveMistakesForDay,
	options?: AggregateDailyRatingsOptions,
): AggregatedDailyPractice[] {
	if (digests.length === 0) return [];
	const coldCheckChatIds = options?.coldCheckChatIds;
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

		const dayHasActiveMistakes =
			typeof hasActiveMistakes === "function" ? hasActiveMistakes(day) : hasActiveMistakes;
		let rating: PracticeRating;
		if (hasUnresolvedFail || failCount / n >= 0.5) {
			rating = 1;
		} else if (hasAnyFail || hasUnresolvedHintRetest || hardOrFailCount / n >= 0.4 || maxRungRank >= 2) {
			rating = 2;
		} else if (n >= 2 && allPureSolved && hasHighOrderMode && !dayHasActiveMistakes) {
			rating = 4;
		} else {
			rating = 3;
		}

		// Cold Check-only study days cap FSRS rating at Good (3); Easy (4) requires at least one full Practice digest.
		if (
			rating > 3 &&
			coldCheckChatIds !== undefined &&
			coldCheckChatIds.size > 0 &&
			dayDigests.every((d) => coldCheckChatIds.has(d.chatId))
		) {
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

function validateOptionalStringArray(raw: unknown, maxLen: number): string[] | undefined | null {
	if (raw === undefined) return undefined;
	if (!Array.isArray(raw)) return null;
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (typeof item !== "string") return null;
		const trimmed = item.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
		if (out.length >= maxLen) break;
	}
	return out.length > 0 ? out : undefined;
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
		!VALID_PRACTICE_OUTCOMES.has(raw.outcome) ||
		typeof raw.retest !== "boolean" ||
		typeof raw.verdictSnippet !== "string"
	) {
		return null;
	}
	const rung: PracticeRung =
		raw.rung === null ? null : typeof raw.rung === "string" && VALID_PRACTICE_RUNGS.has(raw.rung) ? (raw.rung as PracticeRung) : null;
	const missClass: PracticeMissClass =
		raw.missClass === null
			? null
			: typeof raw.missClass === "string" && VALID_PRACTICE_MISS_CLASSES.has(raw.missClass)
				? (raw.missClass as PracticeMissClass)
				: null;
	if (raw.mode !== null && (typeof raw.mode !== "string" || !VALID_POSE_MODES.has(raw.mode))) {
		return null;
	}
	const mode: PracticePoseMode | null = raw.mode === null ? null : (raw.mode as PracticePoseMode);

	const targetIds = validateOptionalStringArray(raw.targetIds, MAX_TARGET_IDS_PER_DIGEST);
	if (targetIds === null) return null;
	const relatedToolCallIds = validateOptionalStringArray(raw.relatedToolCallIds, MAX_RELATED_CALL_IDS_PER_DIGEST);
	if (relatedToolCallIds === null) return null;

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
		...(targetIds ? { targetIds } : {}),
		...(relatedToolCallIds ? { relatedToolCallIds } : {}),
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
			if (!isPlainObject(parsed) || parsed.version !== PRACTICE_DIGEST_CACHE_VERSION || !isPlainObject(parsed.entries)) return;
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
				version: PRACTICE_DIGEST_CACHE_VERSION,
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
