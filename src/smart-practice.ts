import type { ChatListItem, ChatRecord, GraphNode } from "learnharness-plugin-api";
import { selectAntiStarvationNewMaterialRows, type NewMaterialCandidateInput } from "./adaptive-roadmap.ts";
import {
	ExternalSyncReader,
	buildCourseMatchNorms,
	clusterRecurringMistakes,
	isMistakeActive,
	isWithinPreExamWindow,
	matchCourseMistrackerEntries,
	matchMistrackerEntries,
	mistakeCauseWeight,
	normalizeMatchText,
	textMatchesNormalized,
	type MatchableTarget,
	type MistakeRecurrenceCluster,
	type ParsedMistrackerEntry,
	type RawSyncedLearningPath,
} from "./external-sync.ts";
import {
	isTopicColdCheckEligible,
	projectTopicReadiness,
	replayFsrs,
	selectHeroColdCheckRows,
	selectHeroPracticeRows,
	studyDay,
} from "./fsrs-practice.ts";
import {
	buildSessionTitle,
	diffCalendarDays,
	findCrossTopicOverlap,
	formatCompactSourceAnchors,
	formatCourseLearningProfileLine,
	formatCrossTopicOverlapBlock,
	formatExamFocusBlock,
	formatLaunchCourseNotes,
	formatLaunchNotes,
	formatSavedMistakesBlock,
	isTopicWeakForReview,
	sanitizeMistakeField,
	truncateCleanAtBoundary,
	type TopicWeaknessCheckInput,
} from "./planner.ts";

export { isTopicWeakForReview, type TopicWeaknessCheckInput };
import {
	PracticeDigestCache,
	aggregateDailyRatings,
	classifyProblemDigest,
	getOpenRetestDigests,
	type PracticeProblemDigest,
} from "./practice-extractor.ts";
import {
	MAX_LAUNCH_SAMPLES,
	buildTopicExamFocusSummary,
	computePracticeYieldPriorityBonus,
	computeTopicYieldBoost,
	formatExamReferenceSamplesBlock,
	formatExamReferenceSamplesWithIds,
	resolveStyleProfileForContainers,
	sanitizeReferenceText,
	selectMultiTopicReferenceSamples,
} from "./question-bank.ts";
import { resolvePracticeSettings } from "./store.ts";
import {
	COURSE_COLOR_PALETTE,
	COURSE_MOCK_COURSE_NOTES_BUDGET,
	COURSE_MOCK_MISTAKES_MAX_CHARS,
	COURSE_MOCK_MISTAKES_MAX_ENTRIES,
	COURSE_MOCK_TOPICS_BUDGET,
	DEFAULT_BUFFER_DAYS,
	DEFAULT_DAILY_COLD_CHECK_CAP,
	DEFAULT_DAILY_TARGET,
	LAUNCH_TOPIC_NOTES_BUDGET,
	MAX_GRAPH_CONTEXT_PICKS,
	MAX_PROPOSAL_REASON_LEN,
	MAX_STYLE_PROFILE_LEN,
	PRE_EXAM_MISTAKE_WINDOW_DAYS,
	SINGLE_TOPIC_MISTAKES_MAX_CHARS,
	SINGLE_TOPIC_MISTAKES_MAX_ENTRIES,
	type AvailableLearningPathOption,
	type ColdCheckOutcome,
	type ConfidenceLevel,
	type Course,
	type CourseMetrics,
	type CourseMockMetadataResult,
	type CourseMockMistakeIndexItem,
	type CourseMockMistakeWindow,
	type CourseMockMode,
	type CourseMockPreset,
	type CourseMockQuestionCount,
	type CourseMockTopicMeta,
	type ExamPlannerState,
	type ExamQuestionItem,
	type GraphContextPick,
	type NewMaterialRow,
	type PathOverlayConfig,
	type PracticeFsrsSettings,
	type PracticeTarget,
	type PracticeTopicProjection,
	type PrepareCourseMockLaunchResult,
	type PrepareSmartPracticeLaunchResult,
	type QuestionUsageEntry,
	type SavedMistakeInput,
	type SmartDashboardSnapshot,
	type SmartPracticeRow,
	type SyncedLearningPath,
	type SyncedLearningPathError,
	type SyncedLearningPathNode,
	type TodaySummaryLine,
	type Topic,
	type TopicCardHealth,
	type TopicEvidenceLevel,
	type TopicEvidenceSummary,
	type TopicProgressProposal,
	type TopicStatus,
	type UnboundMistakeSummary,
} from "./types.ts";

export function targetKeyOf(target: PracticeTarget): string {
	return target.kind === "topic" ? `topic:${target.topicId}` : `lp:${target.pathId}:${target.nodeId}`;
}

export function resolvePathOverlayConfig(
	state: ExamPlannerState,
	pathId: string,
	index: number,
): PathOverlayConfig {
	const existing = state.pathConfigs?.[pathId];
	return {
		examDate: existing?.examDate ?? null,
		bufferDays: existing?.bufferDays ?? DEFAULT_BUFFER_DAYS,
		dailyTarget: existing?.dailyTarget ?? DEFAULT_DAILY_TARGET,
		hidden: existing?.hidden ?? false,
		color: existing?.color ?? COURSE_COLOR_PALETTE[index % COURSE_COLOR_PALETTE.length]!,
	};
}

function safeStudyDayFromIso(iso: string | null | undefined, dayStartHour: number): string | null {
	if (!iso || typeof iso !== "string") return null;
	const ms = Date.parse(iso);
	if (Number.isNaN(ms) || !Number.isFinite(ms)) return null;
	return studyDay(ms, dayStartHour);
}

export interface ComputeTopicEvidenceInput {
	digests: readonly PracticeProblemDigest[];
	hasTeachActivity: boolean;
	openRetestCount: number;
	hasSevereMistake: boolean;
	fullPracticeCount?: number;
	coldCheckCount?: number;
	lastCheckKind?: "cold_check" | "practice" | null;
}

export function computeTopicEvidence(input: ComputeTopicEvidenceInput): TopicEvidenceSummary {
	const totalPracticeCount = input.digests.length;
	let independentCount = 0;
	for (const d of input.digests) {
		if (classifyProblemDigest(d) === 3) {
			independentCount += 1;
		}
	}
	const hasOpenRetest = input.openRetestCount > 0;
	const hasSevereMistake = input.hasSevereMistake;
	let level: TopicEvidenceLevel;
	if (totalPracticeCount === 0) {
		level = input.hasTeachActivity ? "reading_only" : "none";
	} else {
		level = independentCount > 0 && !hasOpenRetest && !hasSevereMistake ? "independent" : "assisted";
	}
	return {
		level,
		independentCount,
		totalPracticeCount,
		hasOpenRetest,
		hasSevereMistake,
		...(input.fullPracticeCount !== undefined ? { fullPracticeCount: input.fullPracticeCount } : {}),
		...(input.coldCheckCount !== undefined ? { coldCheckCount: input.coldCheckCount } : {}),
		...(input.lastCheckKind !== undefined ? { lastCheckKind: input.lastCheckKind } : {}),
	};
}

function formatEvidenceTooltipPart(evidence: TopicEvidenceSummary): string | null {
	switch (evidence.level) {
		case "independent":
			return `Bizonyíték: ${evidence.independentCount}/${evidence.totalPracticeCount} önálló`;
		case "assisted":
			if (evidence.hasOpenRetest) {
				return `Bizonyíték: segítséggel (${evidence.independentCount}/${evidence.totalPracticeCount} önálló, nyitott újrateszt)`;
			}
			if (evidence.hasSevereMistake) {
				return `Bizonyíték: segítséggel (${evidence.independentCount}/${evidence.totalPracticeCount} önálló, aktív súlyos hiba)`;
			}
			return `Bizonyíték: segítséggel (${evidence.independentCount}/${evidence.totalPracticeCount} önálló)`;
		case "reading_only":
			return "Bizonyíték: csak olvasva (még nincs önálló próba)";
		case "none":
			return null;
	}
}

function formatTooltip(proj: PracticeTopicProjection): string {
	const evidencePart = formatEvidenceTooltipPart(proj.evidence);
	if (proj.reps === 0) {
		const base =
			proj.lifecycle === "unpracticed"
				? "Első gyakorlás (még nincs FSRS előzmény)"
				: "Még el nem kezdett téma";
		return evidencePart ? `${base} · ${evidencePart}` : base;
	}
	const parts: string[] = [
		`S=${proj.stability.toFixed(1)}n`,
		`D=${proj.difficulty.toFixed(1)}`,
	];
	if (proj.rToday !== null) parts.push(`R(ma)=${Math.round(proj.rToday * 100)}%`);
	if (proj.rExamSkip !== null) parts.push(`R(vizsga)=${Math.round(proj.rExamSkip * 100)}%`);
	if (proj.deltaRExam > 0) parts.push(`ΔR=+${Math.round(proj.deltaRExam * 100)}%`);
	if (proj.dueDay) parts.push(`esedékes=${proj.dueDay}`);
	if (proj.maxRecurrenceCount !== undefined && proj.maxRecurrenceCount >= 2) {
		parts.push(
			proj.hasReemergedMistake
				? `↻ ${proj.maxRecurrenceCount}× visszatérő (tiszta kör után visszatért)`
				: `↻ ${proj.maxRecurrenceCount}× visszatérő hiba`,
		);
	}
	if (evidencePart) parts.push(evidencePart);
	return parts.join(" · ");
}

function buildSummaryLine(
	nearestExamDays: number | null,
	nearestExamName: string | null,
	duePracticeCount: number,
	dueColdCheckCount: number,
	secureCount: number,
	totalTrackableCount: number,
): TodaySummaryLine {
	let practicePart: string;
	if (duePracticeCount > 0 && dueColdCheckCount > 0) {
		practicePart = `${duePracticeCount} gyakorlás + ${dueColdCheckCount} hideg próba mára`;
	} else if (duePracticeCount > 0) {
		practicePart = `${duePracticeCount} gyakorlás mára`;
	} else if (dueColdCheckCount > 0) {
		practicePart = `${dueColdCheckCount} hideg próba mára`;
	} else {
		practicePart = "Mára nincs esedékes gyakorlás";
	}
	const securePart = `${secureCount}/${totalTrackableCount} biztos`;

	let text: string;
	if (nearestExamDays !== null && nearestExamName) {
		const examPart =
			nearestExamDays === 0
				? `Ma van a vizsga (${nearestExamName})`
				: nearestExamDays === 1
					? `1 nap a vizsgáig (${nearestExamName})`
					: `${nearestExamDays} nap a vizsgáig (${nearestExamName})`;
		text = `${examPart} · ${practicePart} · ${securePart}`;
	} else {
		text = `${practicePart} · ${securePart}`;
	}

	return {
		nearestExamDays,
		nearestExamName,
		duePracticeCount: duePracticeCount + dueColdCheckCount,
		secureCount,
		totalTrackableCount,
		text,
	};
}

export interface BuildSmartDashboardInput {
	state: ExamPlannerState;
	todayIso: string;
	sessions: readonly ChatListItem[];
	sessionMap: ReadonlyMap<string, ChatListItem>;
	metricsByCourse: Record<string, CourseMetrics>;
	getSession: (id: string) => ChatRecord | null;
	digestCache: PracticeDigestCache;
	externalSync: ExternalSyncReader;
	teachEngagementByChatId?: ReadonlyMap<string, boolean>;
	cardHealthByTopicId?: ReadonlyMap<string, TopicCardHealth>;
	questionCountByTargetKey?: Readonly<Record<string, number>>;
	questions?: readonly ExamQuestionItem[];
	slotAllocation?: Readonly<Record<string, number>>;
	gpsPulseText?: string | null;
}

/** Fail-open Teach engagement check: missing/unhydrated/out-of-window chats retain legacy engaged semantics. */
export function isEngagedTeachSession(
	chatId: string,
	teachEngagementByChatId?: ReadonlyMap<string, boolean>,
): boolean {
	if (!teachEngagementByChatId || !teachEngagementByChatId.has(chatId)) return true;
	return teachEngagementByChatId.get(chatId) === true;
}

/** Collects all session chatIds relevant to manual topics, synced Learning Paths, and optional course mocks. */
export function collectRelevantChatIds(
	state: ExamPlannerState,
	externalSync: ExternalSyncReader,
	options?: { includeCourseMocks?: boolean },
): Set<string> {
	const relevantChatIds = new Set<string>();
	const courseMap = new Map<string, Course>(state.courses.map((c) => [c.id, c]));
	const lpResult = externalSync.readLearningPaths();
	const rawPathById = new Map<string, RawSyncedLearningPath>(lpResult.paths.map((p) => [p.id, p]));

	const linkedCourseByPathId = new Map<string, Course>();
	for (const course of state.courses) {
		if (course.linkedPathId && rawPathById.has(course.linkedPathId) && !linkedCourseByPathId.has(course.linkedPathId)) {
			linkedCourseByPathId.set(course.linkedPathId, course);
		}
	}

	for (const topic of state.topics) {
		if (!courseMap.has(topic.courseId)) continue;
		for (const sid of topic.linkedSessionIds) relevantChatIds.add(sid);
	}

	lpResult.paths.forEach((rawPath, idx) => {
		const isLinked = linkedCourseByPathId.has(rawPath.id);
		if (!isLinked) {
			const cfg = resolvePathOverlayConfig(state, rawPath.id, idx);
			if (cfg.hidden) return;
		}
		for (const mod of rawPath.modules) {
			for (const node of mod.nodes) {
				const nodeKey = targetKeyOf({ kind: "path-node", pathId: rawPath.id, nodeId: node.id });
				for (const cs of node.childSessions) relevantChatIds.add(cs.chatId);
				for (const extId of state.externalSessionLinks?.[nodeKey] ?? []) relevantChatIds.add(extId);
			}
		}
	});

	if (options?.includeCourseMocks && state.courseMockSessions) {
		for (const chatId of Object.keys(state.courseMockSessions)) {
			relevantChatIds.add(chatId);
		}
	}

	if (state.coldCheckSessions) {
		for (const chatId of Object.keys(state.coldCheckSessions)) {
			relevantChatIds.add(chatId);
		}
	}

	return relevantChatIds;
}

export interface InternalTopicContext {
	projection: PracticeTopicProjection;
	activeMistracker: ParsedMistrackerEntry[];
	recurrenceByEntryId: ReadonlyMap<string, MistakeRecurrenceCluster>;
	activeNodeErrors: SyncedLearningPathError[];
	digests: PracticeProblemDigest[];
	openRetests: PracticeProblemDigest[];
	severeMistakeCount: number;
	hasTeachActivity: boolean;
}

function collectDigestsForSessionIds(
	sessionIds: readonly string[],
	digestsByChatId: ReadonlyMap<string, PracticeProblemDigest[]>,
	excludeChatIds?: ReadonlySet<string>,
): PracticeProblemDigest[] {
	const seen = new Set<string>();
	const out: PracticeProblemDigest[] = [];
	for (const sid of sessionIds) {
		if (excludeChatIds?.has(sid)) continue;
		const list = digestsByChatId.get(sid);
		if (!list) continue;
		for (const d of list) {
			const uniq = `${d.chatId}:${d.concludeCallId}`;
			if (seen.has(uniq)) continue;
			seen.add(uniq);
			out.push(d);
		}
	}
	return out.sort((a, b) => a.timestamp - b.timestamp);
}

export function isNewMaterialCandidateTopic(
	topic: Pick<Topic, "status">,
	projection: Pick<PracticeTopicProjection, "lifecycle"> | undefined,
): boolean {
	return topic.status !== "understood" && projection?.lifecycle === "unstarted";
}

function parseMistakeStudyDay(createdAt: unknown, dayStartHour: number): string | null {
	if (typeof createdAt !== "string" || !createdAt.trim()) return null;
	const parsedMs = Date.parse(createdAt);
	if (Number.isNaN(parsedMs) || !Number.isFinite(parsedMs)) return null;
	return studyDay(parsedMs, dayStartHour);
}

const WOBBLE_PRIORITY_NUDGE = 0.18;

function computeTopicDetails(opts: {
	target: PracticeTarget;
	title: string;
	containerId: string;
	containerName: string;
	containerColor: string;
	sourceKind: "manual" | "learning-path";
	moduleTitle: string | null;
	examDate: string | null;
	bufferDays: number;
	linkedSessionIds: string[];
	hasTeachActivity: boolean;
	lastTeachDay: string | null;
	digests: PracticeProblemDigest[];
	fullPracticeDigests?: readonly PracticeProblemDigest[];
	coldCheckDigests?: readonly PracticeProblemDigest[];
	coldCheckChatIds?: ReadonlySet<string>;
	topicStatus?: TopicStatus;
	topicConfidence?: ConfidenceLevel;
	lastColdCheckOutcome?: ColdCheckOutcome | null;
	isWobbling?: boolean;
	matchedMistracker: readonly ParsedMistrackerEntry[];
	activeNodeErrors: readonly SyncedLearningPathError[];
	todayIso: string;
	practiceSettings: PracticeFsrsSettings;
	yieldPriorityBonus?: number;
	goal?: string;
	notes?: string;
}): InternalTopicContext {
	const targetKey = targetKeyOf(opts.target);
	const openRetests = getOpenRetestDigests(opts.digests);
	const aggregateOpts = opts.coldCheckChatIds ? { coldCheckChatIds: opts.coldCheckChatIds } : undefined;

	// 1. Preliminary daily ratings for provenance-aware mistake activity (rating >= 3 is independent of Easy vs Good)
	const prelimDaily = aggregateDailyRatings(opts.digests, false, aggregateOpts);

	// 2. Active Mistracker entries, cross-session recurrence clustering, and learning-path node errors
	const activeMistracker = opts.matchedMistracker.filter((e) =>
		isMistakeActive(e, null, opts.practiceSettings.dayStartHour, {
			digests: opts.digests,
			dailyRatings: prelimDaily,
		}),
	);
	const activeMistrackerIdSet = new Set(activeMistracker.map((e) => e.id));
	const recurrenceResult = clusterRecurringMistakes(
		opts.matchedMistracker,
		opts.practiceSettings.dayStartHour,
		{
			sameTopicScope: true,
			isEntryActive: (e) => activeMistrackerIdSet.has(e.id),
		},
	);

	let mistakeBoost = 0;
	let hasSevereMistake = false;
	let severeMistakeCount = 0;
	for (const entry of activeMistracker) {
		const w = mistakeCauseWeight(entry.cause);
		if (w.boost > mistakeBoost) mistakeBoost = w.boost;
		if (w.isSevere) {
			hasSevereMistake = true;
			severeMistakeCount += 1;
		}
	}
	let maxRecurrenceCount = 0;
	let recurringMistakeCount = 0;
	let hasChronicMistake = false;
	let hasReemergedMistake = false;
	const seenActiveClusterKeys = new Set<string>();
	for (const entry of activeMistracker) {
		const cluster = recurrenceResult.byEntryId.get(entry.id);
		if (!cluster || seenActiveClusterKeys.has(cluster.clusterKey)) continue;
		seenActiveClusterKeys.add(cluster.clusterKey);
		if (cluster.distinctSessionCount >= 2) {
			recurringMistakeCount += 1;
			if (cluster.distinctSessionCount > maxRecurrenceCount) {
				maxRecurrenceCount = cluster.distinctSessionCount;
			}
			if (cluster.recurrenceLevel === "chronic") {
				hasChronicMistake = true;
			}
		}
		if (cluster.reemergedAfterClean) {
			hasReemergedMistake = true;
		}
	}
	if (hasChronicMistake) {
		mistakeBoost = Number(Math.min(0.55, mistakeBoost + 0.18).toFixed(4));
		hasSevereMistake = true;
	} else if (maxRecurrenceCount >= 2) {
		mistakeBoost = Number(Math.min(0.55, mistakeBoost + 0.1).toFixed(4));
	}
	if (hasReemergedMistake) {
		mistakeBoost = Number(Math.min(0.55, mistakeBoost + 0.12).toFixed(4));
		hasSevereMistake = true;
	}
	for (const err of opts.activeNodeErrors) {
		const w = mistakeCauseWeight(err.cause);
		if (w.boost > mistakeBoost) mistakeBoost = w.boost;
		if (w.isSevere) {
			hasSevereMistake = true;
			severeMistakeCount += 1;
		}
	}
	const activeMistakeCount = activeMistracker.length + opts.activeNodeErrors.length;

	// 3. Final FSRS-6 replay (temporal filter prevents future mistakes from altering past clean Easy(4) days;
	// Cold Check-only days are capped at Good(3) via aggregateOpts).
	const activeMistrackerDays = activeMistracker.map((entry) =>
		parseMistakeStudyDay(entry.createdAt, opts.practiceSettings.dayStartHour),
	);
	const hasActiveMistakeOnDay = (day: string): boolean => {
		if (opts.activeNodeErrors.length > 0 && day >= opts.todayIso) return true;
		return activeMistrackerDays.some((mDay) => mDay === null || mDay <= day);
	};
	const finalDaily = aggregateDailyRatings(opts.digests, hasActiveMistakeOnDay, aggregateOpts);
	const schedule = replayFsrs(finalDaily, {
		retention: opts.practiceSettings.targetRetention,
		dayStart: opts.practiceSettings.dayStartHour,
	});
	const lastPracticeDay = finalDaily.length > 0 ? finalDaily[finalDaily.length - 1]!.studyDay : null;

	// 4. Read-only exam-aware layer-2 projection (zero FSRS S/D mutation)
	const readiness = projectTopicReadiness({
		schedule,
		lastPracticeDay,
		lastTeachDay: opts.lastTeachDay,
		hasTeachActivity: opts.hasTeachActivity,
		todayIso: opts.todayIso,
		examDate: opts.examDate,
		bufferDays: opts.bufferDays,
		targetRetention: opts.practiceSettings.targetRetention,
		dayStartHour: opts.practiceSettings.dayStartHour,
		mistakeBoost,
		hasSevereMistake,
		activeMistakeCount,
	});

	// P1 Flashcards -> Exam Planner read-only wobble nudge (never mutates FSRS stability/difficulty)
	const canSurfaceWobble =
		opts.isWobbling === true &&
		readiness.lifecycle !== "unstarted" &&
		lastPracticeDay !== opts.todayIso &&
		!(readiness.lifecycle === "unpracticed" && opts.lastTeachDay === opts.todayIso);
	const effectiveDueToday = readiness.dueToday || canSurfaceWobble;
	const effectiveBadge = effectiveDueToday ? "due_today" : readiness.badge;
	const effectiveReasonTag = effectiveDueToday ? (readiness.reasonTag ?? "due") : readiness.reasonTag;
	const effectiveIsSecure = effectiveDueToday ? false : readiness.isSecure;
	const basePriority = canSurfaceWobble
		? (readiness.dueToday ? readiness.priorityScore : Math.max(readiness.priorityScore, 0.35)) + WOBBLE_PRIORITY_NUDGE
		: readiness.priorityScore;

	const yieldBonus =
		basePriority > 0 && typeof opts.yieldPriorityBonus === "number" && Number.isFinite(opts.yieldPriorityBonus)
			? opts.yieldPriorityBonus
			: 0;
	const adjustedPriorityScore = Number((basePriority + yieldBonus).toFixed(8));

	const fullPracticeCount = opts.fullPracticeDigests ? opts.fullPracticeDigests.length : opts.digests.length;
	const coldCheckCount = opts.coldCheckDigests ? opts.coldCheckDigests.length : 0;
	const latestDigest = opts.digests.length > 0 ? opts.digests[opts.digests.length - 1]! : null;
	const lastCheckKind: "cold_check" | "practice" | null = latestDigest
		? opts.coldCheckChatIds?.has(latestDigest.chatId)
			? "cold_check"
			: "practice"
		: null;
	const lastColdCheckOutcome = opts.lastColdCheckOutcome ?? null;
	const isColdCheckEligible = isTopicColdCheckEligible({
		sourceKind: opts.sourceKind,
		lifecycle: readiness.lifecycle,
		reasonTag: effectiveReasonTag,
		dueToday: effectiveDueToday,
		hasSevereMistake,
		openRetestCount: openRetests.length,
		status: opts.topicStatus,
		confidence: opts.topicConfidence,
		lastColdCheckOutcome,
		fullPracticeCount,
		isWobbling: opts.isWobbling === true,
	});

	const evidence = computeTopicEvidence({
		digests: opts.digests,
		hasTeachActivity: opts.hasTeachActivity,
		openRetestCount: openRetests.length,
		hasSevereMistake,
		fullPracticeCount,
		coldCheckCount,
		lastCheckKind,
	});
	const projection: PracticeTopicProjection = {
		targetKey,
		target: opts.target,
		title: opts.title,
		containerId: opts.containerId,
		containerName: opts.containerName,
		containerColor: opts.containerColor,
		sourceKind: opts.sourceKind,
		moduleTitle: opts.moduleTitle,
		examDate: opts.examDate,
		daysUntilExam: readiness.daysUntilExam,
		bufferDays: opts.bufferDays,
		inBufferWindow: readiness.inBufferWindow,
		lifecycle: readiness.lifecycle,
		badge: effectiveBadge,
		reasonTag: effectiveReasonTag,
		dueToday: effectiveDueToday,
		isSecure: effectiveIsSecure,
		priorityScore: adjustedPriorityScore,
		reps: schedule.reps,
		lapses: schedule.lapses,
		stability: readiness.stability,
		difficulty: readiness.difficulty,
		rToday: readiness.rToday,
		rExamSkip: readiness.rExamSkip,
		deltaRExam: readiness.deltaRExam,
		dueDay: readiness.dueDay,
		lastPracticeDay,
		lastTeachDay: opts.lastTeachDay,
		activeMistakeCount,
		hasSevereMistake,
		mistakeBoost,
		...(maxRecurrenceCount >= 2 ? { maxRecurrenceCount, recurringMistakeCount } : {}),
		...(hasChronicMistake ? { hasChronicMistake: true } : {}),
		...(hasReemergedMistake ? { hasReemergedMistake: true } : {}),
		openRetestCount: openRetests.length,
		evidence,
		lastMissClass: latestDigest?.missClass ?? null,
		lastVerdictSnippet: latestDigest?.verdictSnippet || null,
		linkedSessionIds: opts.linkedSessionIds,
		fullPracticeCount,
		coldCheckCount,
		lastCheckKind,
		isColdCheckEligible,
		lastColdCheckOutcome,
		...(opts.goal ? { goal: opts.goal } : {}),
		...(opts.notes ? { notes: opts.notes } : {}),
	};

	return {
		projection,
		activeMistracker,
		recurrenceByEntryId: recurrenceResult.byEntryId,
		activeNodeErrors: [...opts.activeNodeErrors],
		digests: opts.digests,
		openRetests,
		severeMistakeCount,
		hasTeachActivity: opts.hasTeachActivity,
	};
}

interface InheritedFallbackNode {
	course: Course;
	rawPath: RawSyncedLearningPath;
	moduleTitle: string;
	node: SyncedLearningPathNode;
	key: string;
	sessionIds: string[];
}

export function buildInternalDashboardContext(input: BuildSmartDashboardInput): {
	snapshot: SmartDashboardSnapshot;
	contextsByKey: Map<string, InternalTopicContext>;
	rawPaths: RawSyncedLearningPath[];
	relevantChatIds: Set<string>;
	topicYieldBoostByKey: Map<string, number>;
	inheritedKeysByTopicKey: Map<string, string[]>;
	inheritedNodeKeysByCourseId: Map<string, string[]>;
	inheritedFallbackNodes: InheritedFallbackNode[];
	mtEntries: ParsedMistrackerEntry[];
	matchedMtByTargetKey: Map<string, ParsedMistrackerEntry[]>;
} {
	const practiceSettings = resolvePracticeSettings(input.state);
	const mockChatIdSet = new Set(Object.keys(input.state.courseMockSessions ?? {}));
	const coldCheckChatIdSet = new Set(Object.keys(input.state.coldCheckSessions ?? {}));
	const excludedFromFullPracticeSet = new Set<string>([...mockChatIdSet, ...coldCheckChatIdSet]);
	const coldCheckChatIdsByTopicId = new Map<string, string[]>();
	for (const link of Object.values(input.state.coldCheckSessions ?? {})) {
		if (!link || !link.chatId || !link.topicId) continue;
		const list = coldCheckChatIdsByTopicId.get(link.topicId);
		if (list) list.push(link.chatId);
		else coldCheckChatIdsByTopicId.set(link.topicId, [link.chatId]);
	}
	const lpResult = input.externalSync.readLearningPaths();
	const mtResult = input.externalSync.readMistracker();
	const courseMap = new Map<string, Course>(input.state.courses.map((c) => [c.id, c]));
	const rawPathById = new Map<string, RawSyncedLearningPath>(lpResult.paths.map((p) => [p.id, p]));

	// Fázis 4: course.linkedPathId deduplikáció (1 path legfeljebb 1 manuális kurzushoz tartozhat)
	const linkedCourseByPathId = new Map<string, Course>();
	for (const course of input.state.courses) {
		if (course.linkedPathId && rawPathById.has(course.linkedPathId) && !linkedCourseByPathId.has(course.linkedPathId)) {
			linkedCourseByPathId.set(course.linkedPathId, course);
		}
	}

	const availableLearningPaths: AvailableLearningPathOption[] = lpResult.paths.map((p) => {
		const owner = linkedCourseByPathId.get(p.id);
		return {
			id: p.id,
			title: p.title,
			...(owner ? { linkedCourseId: owner.id } : {}),
		};
	});

	// Releváns chatId-k összegyűjtése O(1) PracticeDigestCache-hez
	const relevantChatIds = new Set<string>();
	const matchTargets: MatchableTarget[] = [];

	const manualLinkedByKey = new Map<string, string[]>();
	const inheritedErrorsByTopicKey = new Map<string, SyncedLearningPathError[]>();
	const inheritedTeachByTopicKey = new Map<string, boolean>();
	const inheritedKeysByTopicKey = new Map<string, string[]>();
	const inheritedNodeKeysByCourseId = new Map<string, string[]>();
	const inheritedFallbackNodes: InheritedFallbackNode[] = [];
	const topicKeysByContainer = new Map<string, string[]>();
	const addContainerKey = (cid: string, key: string) => {
		let list = topicKeysByContainer.get(cid);
		if (!list) {
			list = [];
			topicKeysByContainer.set(cid, list);
		}
		list.push(key);
	};

	const topicsByCourseId = new Map<string, Topic[]>();
	for (const topic of input.state.topics) {
		const list = topicsByCourseId.get(topic.courseId) ?? [];
		list.push(topic);
		topicsByCourseId.set(topic.courseId, list);
	}

	// Fázis 4 Read-Fallback: összekapcsolt linkedPathId node-ok childSessions / externalSessionLinks / activeErrors átörökítése
	const inheritedSessionSetByTopicKey = new Map<string, Set<string>>();
	for (const [pathId, course] of linkedCourseByPathId.entries()) {
		const rawPath = rawPathById.get(pathId);
		if (!rawPath) continue;
		const courseTopics = topicsByCourseId.get(course.id) ?? [];
		const normalizedCourseTopics = courseTopics.map((t) => ({
			topic: t,
			key: targetKeyOf({ kind: "topic", topicId: t.id }),
			titleNorm: normalizeMatchText(t.title),
			sessionSet: new Set(t.linkedSessionIds),
		}));

		for (const mod of rawPath.modules) {
			for (const node of mod.nodes) {
				const nodeKey = targetKeyOf({ kind: "path-node", pathId: rawPath.id, nodeId: node.id });
				const mergedNodeSessions = new Set<string>();
				for (const cs of node.childSessions) mergedNodeSessions.add(cs.chatId);
				for (const extId of input.state.externalSessionLinks?.[nodeKey] ?? []) mergedNodeSessions.add(extId);
				const nodeSessionIds = [...mergedNodeSessions];

				// 1. Próbáljuk meg közös chatId vagy normalizált cím alapján manuális tételhez párosítani
				const nodeTitleNorm = normalizeMatchText(node.title);
				const matchedTopic =
					normalizedCourseTopics.find((nt) => nodeSessionIds.some((sid) => nt.sessionSet.has(sid))) ??
					normalizedCourseTopics.find((nt) => textMatchesNormalized(nt.titleNorm, nodeTitleNorm)) ??
					null;

				if (matchedTopic) {
					let targetSet = inheritedSessionSetByTopicKey.get(matchedTopic.key);
					if (!targetSet) {
						targetSet = new Set<string>();
						inheritedSessionSetByTopicKey.set(matchedTopic.key, targetSet);
					}
					for (const sid of nodeSessionIds) targetSet.add(sid);

					if (node.activeErrors.length > 0) {
						const prevErrs = inheritedErrorsByTopicKey.get(matchedTopic.key) ?? [];
						inheritedErrorsByTopicKey.set(matchedTopic.key, [...prevErrs, ...node.activeErrors]);
					}
					if (
						node.childSessions.some(
							(cs) => cs.kind !== "practice" && isEngagedTeachSession(cs.chatId, input.teachEngagementByChatId),
						) ||
						node.progression === "in_progress" ||
						node.progression === "consolidated"
					) {
						inheritedTeachByTopicKey.set(matchedTopic.key, true);
					}
					const inheritedKeys = inheritedKeysByTopicKey.get(matchedTopic.key) ?? [];
					inheritedKeys.push(nodeKey);
					inheritedKeysByTopicKey.set(matchedTopic.key, inheritedKeys);
				} else if (
					courseTopics.length === 0 ||
					nodeSessionIds.length > 0 ||
					node.activeErrors.length > 0 ||
					node.progression !== "unstarted"
				) {
					// 2. Ha nincs egyező manuális tétel, de van előzmény (vagy 0 manuális tétel), megőrizzük a kurzus alatt!
					inheritedFallbackNodes.push({
						course,
						rawPath,
						moduleTitle: mod.title,
						node,
						key: nodeKey,
						sessionIds: nodeSessionIds,
					});
					addContainerKey(course.id, nodeKey);
					const list = inheritedNodeKeysByCourseId.get(course.id) ?? [];
					list.push(nodeKey);
					inheritedNodeKeysByCourseId.set(course.id, list);
					for (const sid of nodeSessionIds) relevantChatIds.add(sid);

					const aliases = [...(course.subjectAliases ?? [])];
					if (rawPath.title && !aliases.includes(rawPath.title)) aliases.push(rawPath.title);
					matchTargets.push({
						targetKey: nodeKey,
						containerName: course.name,
						containerAliases: aliases,
						title: node.title,
						sessionIds: nodeSessionIds.filter((sid) => !mockChatIdSet.has(sid)),
					});
				}
			}
		}
	}

	for (const topic of input.state.topics) {
		const course = courseMap.get(topic.courseId);
		if (!course) continue;
		const key = targetKeyOf({ kind: "topic", topicId: topic.id });
		const inherited = inheritedSessionSetByTopicKey.get(key);
		const effectiveSessions = inherited
			? [...new Set([...topic.linkedSessionIds, ...inherited])]
			: topic.linkedSessionIds;
		manualLinkedByKey.set(key, effectiveSessions);
		addContainerKey(course.id, key);
		for (const sid of effectiveSessions) relevantChatIds.add(sid);
		const topicColdCheckIds = coldCheckChatIdsByTopicId.get(topic.id) ?? [];
		for (const cid of topicColdCheckIds) relevantChatIds.add(cid);

		const aliases = [...(course.subjectAliases ?? [])];
		const linkedRawPath = course.linkedPathId ? rawPathById.get(course.linkedPathId) : undefined;
		if (linkedRawPath?.title && !aliases.includes(linkedRawPath.title)) {
			aliases.push(linkedRawPath.title);
		}
		matchTargets.push({
			targetKey: key,
			containerName: course.name,
			...(aliases.length > 0 ? { containerAliases: aliases } : {}),
			title: topic.title,
			sessionIds: [
				...effectiveSessions.filter((sid) => !mockChatIdSet.has(sid)),
				...topicColdCheckIds.filter((cid) => !mockChatIdSet.has(cid)),
			],
		});
	}

	const pathConfigsById = new Map<string, PathOverlayConfig>();
	const pathNodeSessionsByKey = new Map<string, string[]>();
	lpResult.paths.forEach((rawPath, idx) => {
		const cfg = resolvePathOverlayConfig(input.state, rawPath.id, idx);
		pathConfigsById.set(rawPath.id, cfg);
		// Összekapcsolt path kiszűrve a különálló Learning Path konténerek közül (0 dupla vizsga!)
		if (linkedCourseByPathId.has(rawPath.id)) return;
		if (cfg.hidden) return;
		for (const mod of rawPath.modules) {
			for (const node of mod.nodes) {
				const key = targetKeyOf({ kind: "path-node", pathId: rawPath.id, nodeId: node.id });
				addContainerKey(rawPath.id, key);
				const merged = new Set<string>();
				for (const cs of node.childSessions) merged.add(cs.chatId);
				for (const extId of input.state.externalSessionLinks?.[key] ?? []) merged.add(extId);
				const sessionIds = [...merged];
				pathNodeSessionsByKey.set(key, sessionIds);
				for (const sid of sessionIds) relevantChatIds.add(sid);
				matchTargets.push({
					targetKey: key,
					containerName: rawPath.title,
					title: node.title,
					sessionIds: sessionIds.filter((sid) => !mockChatIdSet.has(sid)),
				});
			}
		}
	});

	// v4.1: Tétel-szintű examYieldBoost kiszámítása (örökölt path-node kérdésszámokkal együtt)
	const topicYieldBoostByKey = new Map<string, number>();
	const questionCountsByContainer = new Map<string, Map<string, number>>();
	for (const { containerId, targetKey } of input.questions ?? []) {
		if (targetKey === null) continue;
		const counts = questionCountsByContainer.get(containerId) ?? new Map<string, number>();
		counts.set(targetKey, (counts.get(targetKey) ?? 0) + 1);
		questionCountsByContainer.set(containerId, counts);
	}
	for (const [containerId, keys] of topicKeysByContainer) {
		const linkedPathId = courseMap.get(containerId)?.linkedPathId;
		const directCounts = questionCountsByContainer.get(containerId);
		const pathCounts = linkedPathId && linkedPathId !== containerId ? questionCountsByContainer.get(linkedPathId) : undefined;
		const countTarget = (key: string) => input.questions
			? (directCounts?.get(key) ?? 0) + (pathCounts?.get(key) ?? 0)
			: input.questionCountByTargetKey?.[key] ?? 0;
		const countForKey = (key: string) => (inheritedKeysByTopicKey.get(key) ?? [])
			.reduce((total, inheritedKey) => total + countTarget(inheritedKey), countTarget(key));
		const qAvg = keys.reduce((total, key) => total + countForKey(key), 0) / keys.length;
		for (const key of keys) {
			topicYieldBoostByKey.set(key, computeTopicYieldBoost(countForKey(key), qAvg));
		}
	}

	// O(1) cache-elt digest kinyerés (SOHA nem olvas Teach chateket!)
	const digestsByChatId = input.digestCache.getDigestsForRelevantChats(
		input.sessions,
		relevantChatIds,
		input.getSession,
		practiceSettings.dayStartHour,
	);

	// 3-szintű Mistracker kötés (1. exact chatId beleértve linkedPathId childSessions -> 2. subject/aliases + concept -> 3. unbound)
	const matchedMt = matchMistrackerEntries(mtResult.entries, matchTargets);

	const contextsByKey = new Map<string, InternalTopicContext>();
	const projectionsByKey: Record<string, PracticeTopicProjection> = {};
	const allProjections: PracticeTopicProjection[] = [];

	// 1. Manuális kurzusok tételei (+ linkedPathId örökölt sessionök és hibák)
	for (const topic of input.state.topics) {
		const course = courseMap.get(topic.courseId);
		if (!course) continue;
		const target: PracticeTarget = { kind: "topic", topicId: topic.id };
		const key = targetKeyOf(target);
		const linkedIds = manualLinkedByKey.get(key) ?? [];

		let teachCount = 0;
		let lastTeachDay: string | null = null;
		for (const sid of linkedIds) {
			const sess = input.sessionMap.get(sid);
			if (!sess || sess.kind === "practice") continue;
			if (!isEngagedTeachSession(sid, input.teachEngagementByChatId)) continue;
			teachCount += 1;
			const day =
				safeStudyDayFromIso(sess.updatedAt, practiceSettings.dayStartHour) ??
				safeStudyDayFromIso(sess.createdAt, practiceSettings.dayStartHour);
			if (day && (!lastTeachDay || day > lastTeachDay)) lastTeachDay = day;
		}

		const fullPracticeDigests = collectDigestsForSessionIds(linkedIds, digestsByChatId, excludedFromFullPracticeSet);
		const topicColdCheckIds = coldCheckChatIdsByTopicId.get(topic.id) ?? [];
		const coldCheckDigests = collectDigestsForSessionIds(topicColdCheckIds, digestsByChatId, mockChatIdSet);
		const digests = [...fullPracticeDigests, ...coldCheckDigests].sort((a, b) => a.timestamp - b.timestamp);
		const lastColdCheckOutcome = resolveLatestAppliedColdCheckOutcome(topic.id, input.state.proposals);
		const isWobbling = Boolean(input.cardHealthByTopicId?.get(topic.id)?.isWobbling);
		const ctx = computeTopicDetails({
			target,
			title: topic.title,
			containerId: course.id,
			containerName: course.name,
			containerColor: course.color,
			sourceKind: "manual",
			moduleTitle: null,
			examDate: course.examDate,
			bufferDays: course.bufferDays,
			linkedSessionIds: linkedIds,
			hasTeachActivity: teachCount > 0 || inheritedTeachByTopicKey.get(key) === true,
			lastTeachDay,
			digests,
			fullPracticeDigests,
			coldCheckDigests,
			coldCheckChatIds: coldCheckChatIdSet,
			topicStatus: topic.status,
			topicConfidence: topic.confidence,
			lastColdCheckOutcome,
			isWobbling,
			matchedMistracker: matchedMt.byTargetKey.get(key) ?? [],
			activeNodeErrors: inheritedErrorsByTopicKey.get(key) ?? [],
			todayIso: input.todayIso,
			practiceSettings,
			yieldPriorityBonus: computePracticeYieldPriorityBonus(topicYieldBoostByKey.get(key) ?? 1.0),
			notes: topic.notes,
		});
		contextsByKey.set(key, ctx);
		projectionsByKey[key] = ctx.projection;
		allProjections.push(ctx.projection);
	}

	// 1b. Összekapcsolt Learning Path read-fallback csomópontok (egységesen a manuális kurzus konténerében!)
	for (const item of inheritedFallbackNodes) {
		const target: PracticeTarget = { kind: "path-node", pathId: item.rawPath.id, nodeId: item.node.id };
		const linkedIds = item.sessionIds;
		let teachSessionCount = 0;
		let lastTeachDay: string | null = null;
		for (const cs of item.node.childSessions) {
			if (cs.kind !== "practice" && isEngagedTeachSession(cs.chatId, input.teachEngagementByChatId)) {
				teachSessionCount += 1;
			}
		}
		for (const sid of linkedIds) {
			const sess = input.sessionMap.get(sid);
			if (!sess || sess.kind === "practice") continue;
			if (!isEngagedTeachSession(sid, input.teachEngagementByChatId)) continue;
			teachSessionCount += 1;
			const day =
				safeStudyDayFromIso(sess.updatedAt, practiceSettings.dayStartHour) ??
				safeStudyDayFromIso(sess.createdAt, practiceSettings.dayStartHour);
			if (day && (!lastTeachDay || day > lastTeachDay)) lastTeachDay = day;
		}
		const hasTeachActivity =
			teachSessionCount > 0 ||
			item.node.progression === "in_progress" ||
			item.node.progression === "consolidated";
		const digests = collectDigestsForSessionIds(linkedIds, digestsByChatId, excludedFromFullPracticeSet);
		const ctx = computeTopicDetails({
			target,
			title: item.node.title,
			containerId: item.course.id,
			containerName: item.course.name,
			containerColor: item.course.color,
			sourceKind: "manual",
			moduleTitle: item.moduleTitle,
			examDate: item.course.examDate,
			bufferDays: item.course.bufferDays,
			linkedSessionIds: linkedIds,
			hasTeachActivity,
			lastTeachDay,
			digests,
			fullPracticeDigests: digests,
			coldCheckDigests: [],
			coldCheckChatIds: coldCheckChatIdSet,
			matchedMistracker: matchedMt.byTargetKey.get(item.key) ?? [],
			activeNodeErrors: item.node.activeErrors,
			todayIso: input.todayIso,
			practiceSettings,
			yieldPriorityBonus: computePracticeYieldPriorityBonus(topicYieldBoostByKey.get(item.key) ?? 1.0),
			goal: item.node.goal,
		});
		contextsByKey.set(item.key, ctx);
		projectionsByKey[item.key] = ctx.projection;
		allProjections.push(ctx.projection);
	}

	// 2. Szinkronizált Learning Path-ok (összes path metaadat + nem-rejtett csomópontok vetületei)
	const syncedPaths: SyncedLearningPath[] = [];
	const newMaterialCandidates: NewMaterialCandidateInput[] = [];

	// Manuális kurzusokból unstarted "Új anyag tanulása" jelöltek
	for (const course of input.state.courses) {
		const metrics = input.metricsByCourse[course.id];
		if (!metrics || metrics.daysUntilExam < 0 || metrics.dailyQuota <= 0) continue;
		const unstarted = input.state.topics
			.filter((t) => t.courseId === course.id)
			.sort((a, b) => a.order - b.order)
			.filter((t) => isNewMaterialCandidateTopic(t, projectionsByKey[targetKeyOf({ kind: "topic", topicId: t.id })]));
		const take = unstarted.slice(0, Math.min(3, Math.max(1, metrics.dailyQuota)));
		take.forEach((topic, idx) => {
			newMaterialCandidates.push({
				targetKey: targetKeyOf({ kind: "topic", topicId: topic.id }),
				target: { kind: "topic", topicId: topic.id },
				title: topic.title,
				containerId: course.id,
				containerName: course.name,
				containerColor: course.color,
				sourceKind: "manual",
				examDate: course.examDate,
				daysUntilExam: metrics.daysUntilExam,
				dailyQuota: metrics.dailyQuota,
				orderIdx: idx,
			});
		});
	}

	lpResult.paths.forEach((rawPath, pathIdx) => {
		// Összekapcsolt path már beépült a manuális kurzusba — 0 különálló duplikátum!
		if (linkedCourseByPathId.has(rawPath.id)) return;
		const cfg = pathConfigsById.get(rawPath.id) ?? resolvePathOverlayConfig(input.state, rawPath.id, pathIdx);
		const color = cfg.color ?? COURSE_COLOR_PALETTE[pathIdx % COURSE_COLOR_PALETTE.length]!;
		const dExam = cfg.examDate ? diffCalendarDays(input.todayIso, cfg.examDate) : null;
		const futureExamDays = dExam !== null && dExam >= 0 ? dExam : null;
		const inBufferWindow = futureExamDays !== null && futureExamDays <= cfg.bufferDays;
		const effectiveStudyDays =
			futureExamDays !== null ? Math.max(1, futureExamDays - cfg.bufferDays) : null;

		let totalNodes = 0;
		let secureNodes = 0;
		let dueNodes = 0;
		let unstartedNodes = 0;
		const unstartedPathNodes: SyncedLearningPathNode[] = [];

		for (const mod of rawPath.modules) {
			for (const node of mod.nodes) {
				totalNodes += 1;
				if (cfg.hidden) {
					if (
						node.progression === "unstarted" &&
						!node.childSessions.some(
							(cs) => cs.kind === "practice" || isEngagedTeachSession(cs.chatId, input.teachEngagementByChatId),
						)
					) {
						unstartedNodes += 1;
					}
					continue;
				}
				const target: PracticeTarget = { kind: "path-node", pathId: rawPath.id, nodeId: node.id };
				const key = targetKeyOf(target);
				const linkedIds = pathNodeSessionsByKey.get(key) ?? [];

				let teachSessionCount = 0;
				let lastTeachDay: string | null = null;
				for (const cs of node.childSessions) {
					if (cs.kind !== "practice" && isEngagedTeachSession(cs.chatId, input.teachEngagementByChatId)) {
						teachSessionCount += 1;
					}
				}
				for (const sid of linkedIds) {
					const sess = input.sessionMap.get(sid);
					if (!sess || sess.kind === "practice") continue;
					if (!isEngagedTeachSession(sid, input.teachEngagementByChatId)) continue;
					teachSessionCount += 1;
					const day =
						safeStudyDayFromIso(sess.updatedAt, practiceSettings.dayStartHour) ??
						safeStudyDayFromIso(sess.createdAt, practiceSettings.dayStartHour);
					if (day && (!lastTeachDay || day > lastTeachDay)) lastTeachDay = day;
				}
				const hasTeachActivity =
					teachSessionCount > 0 || node.progression === "in_progress" || node.progression === "consolidated";

				const digests = collectDigestsForSessionIds(linkedIds, digestsByChatId, excludedFromFullPracticeSet);
				const ctx = computeTopicDetails({
					target,
					title: node.title,
					containerId: rawPath.id,
					containerName: rawPath.title,
					containerColor: color,
					sourceKind: "learning-path",
					moduleTitle: mod.title,
					examDate: cfg.examDate,
					bufferDays: cfg.bufferDays,
					linkedSessionIds: linkedIds,
					hasTeachActivity,
					lastTeachDay,
					digests,
					fullPracticeDigests: digests,
					coldCheckDigests: [],
					coldCheckChatIds: coldCheckChatIdSet,
					matchedMistracker: matchedMt.byTargetKey.get(key) ?? [],
					activeNodeErrors: node.activeErrors,
					todayIso: input.todayIso,
					practiceSettings,
					yieldPriorityBonus: computePracticeYieldPriorityBonus(topicYieldBoostByKey.get(key) ?? 1.0),
					goal: node.goal,
				});

				contextsByKey.set(key, ctx);
				projectionsByKey[key] = ctx.projection;
				allProjections.push(ctx.projection);

				if (ctx.projection.isSecure) secureNodes += 1;
				if (ctx.projection.dueToday) dueNodes += 1;
				if (ctx.projection.lifecycle === "unstarted") {
					unstartedNodes += 1;
					unstartedPathNodes.push(node);
				}
			}
		}

		const dailyTeachQuota =
			unstartedNodes > 0 && effectiveStudyDays !== null
				? Math.ceil(unstartedNodes / effectiveStudyDays)
				: 0;

		if (!cfg.hidden && dailyTeachQuota > 0 && futureExamDays !== null) {
			unstartedPathNodes.slice(0, Math.min(3, Math.max(1, dailyTeachQuota))).forEach((node, idx) => {
				newMaterialCandidates.push({
					targetKey: targetKeyOf({ kind: "path-node", pathId: rawPath.id, nodeId: node.id }),
					target: { kind: "path-node", pathId: rawPath.id, nodeId: node.id },
					title: node.title,
					containerId: rawPath.id,
					containerName: rawPath.title,
					containerColor: color,
					sourceKind: "learning-path",
					examDate: cfg.examDate,
					daysUntilExam: futureExamDays,
					dailyQuota: dailyTeachQuota,
					orderIdx: idx,
				});
			});
		}

		syncedPaths.push({
			id: rawPath.id,
			title: rawPath.title,
			goal: rawPath.goal,
			revision: rawPath.revision,
			modules: rawPath.modules,
			config: cfg,
			totalNodes,
			secureNodes,
			dueNodes,
			unstartedNodes,
			daysUntilExam: dExam,
			effectiveStudyDays,
			dailyTeachQuota,
			inBufferWindow,
		});
	});

	// Two-pool Hero triage: full Practice (capped at dailyPracticeCap) vs Cold Check (capped at dailyColdCheckCap);
	// expired exams are excluded while projectionsByKey/contextsByKey stay intact.
	const activePracticeProjections = allProjections.filter(
		(p) => p.daysUntilExam === null || p.daysUntilExam >= 0,
	);
	const coldCheckCandidates = activePracticeProjections.filter(
		(p) => p.dueToday && p.isColdCheckEligible === true,
	);
	const fullPracticeCandidates = activePracticeProjections.filter(
		(p) => p.dueToday && p.isColdCheckEligible !== true,
	);
	const triage = selectHeroPracticeRows(fullPracticeCandidates, practiceSettings.dailyPracticeCap);
	const coldCheckTriage = selectHeroColdCheckRows(
		coldCheckCandidates,
		practiceSettings.dailyColdCheckCap ?? DEFAULT_DAILY_COLD_CHECK_CAP,
	);
	const toRow = (p: PracticeTopicProjection): SmartPracticeRow => ({
		targetKey: p.targetKey,
		target: p.target,
		title: p.title,
		containerName: p.containerName,
		containerColor: p.containerColor,
		sourceKind: p.sourceKind,
		examDate: p.examDate,
		daysUntilExam: p.daysUntilExam,
		badge: p.badge ?? "ok",
		reasonTag: p.reasonTag,
		priorityScore: p.priorityScore,
		activeMistakeCount: p.activeMistakeCount,
		openRetestCount: p.openRetestCount,
		tooltip: formatTooltip(p),
		projection: p,
	});

	const heroPracticeRows = triage.selected.map(toRow);
	const overflowPracticeRows = triage.overflow.map(toRow);
	const heroColdCheckRows = coldCheckTriage.selected.map(toRow);
	const overflowColdCheckRows = coldCheckTriage.overflow.map(toRow);
	const tomorrowRows = activePracticeProjections
		.filter((p) => p.badge === "tomorrow")
		.sort((a, b) => b.priorityScore - a.priorityScore || a.title.localeCompare(b.title, "hu"))
		.map(toRow);

	const newMaterialRows: NewMaterialRow[] = selectAntiStarvationNewMaterialRows(
		newMaterialCandidates,
		input.slotAllocation ?? {},
		5,
	);

	// Legközelebbi jövőbeli vizsga (manuális kurzusok ÉS vizsgadátumos Learning Path-ok között!)
	let nearestExamDays: number | null = null;
	let nearestExamName: string | null = null;
	for (const course of input.state.courses) {
		const m = input.metricsByCourse[course.id];
		if (!m || m.daysUntilExam < 0) continue;
		if (nearestExamDays === null || m.daysUntilExam < nearestExamDays) {
			nearestExamDays = m.daysUntilExam;
			nearestExamName = course.name;
		}
	}
	for (const sp of syncedPaths) {
		if (sp.config.hidden || sp.daysUntilExam === null || sp.daysUntilExam < 0) continue;
		if (nearestExamDays === null || sp.daysUntilExam < nearestExamDays) {
			nearestExamDays = sp.daysUntilExam;
			nearestExamName = sp.title;
		}
	}

	const summaryProjections =
		activePracticeProjections.length > 0 ? activePracticeProjections : allProjections;
	const secureCount = summaryProjections.filter((p) => p.isSecure).length;
	const summary = buildSummaryLine(
		nearestExamDays,
		nearestExamName,
		triage.totalDueCount,
		coldCheckTriage.totalDueCount,
		secureCount,
		summaryProjections.length,
	);
	if (input.gpsPulseText) {
		summary.gpsPulseText = input.gpsPulseText;
	}

	const unboundMistakes: UnboundMistakeSummary[] = matchedMt.unbound.slice(0, 5).map((e) => ({
		id: e.id,
		concept: e.concept || "Ismeretlen fogalom",
		cause: e.cause || "Hiba",
		subject: e.subject,
		createdAt: e.createdAt,
	}));

	return {
		snapshot: {
			summary,
			practiceSettings,
			heroPracticeRows,
			overflowPracticeRows,
			heroColdCheckRows,
			overflowColdCheckRows,
			totalDuePracticeCount: triage.totalDueCount,
			triageActive: triage.triageActive || coldCheckTriage.triageActive,
			tomorrowRows,
			newMaterialRows,
			unboundMistakes,
			unboundMistakeTotal: matchedMt.unbound.length,
			projectionsByKey,
			syncedPaths,
			availableLearningPaths,
			syncStatus: {
				learningPathStatus: lpResult.status,
				mistrackerStatus: mtResult.status,
				warnings: [...lpResult.warnings, ...mtResult.warnings],
			},
		},
		contextsByKey,
		rawPaths: lpResult.paths,
		relevantChatIds,
		topicYieldBoostByKey,
		inheritedKeysByTopicKey,
		inheritedNodeKeysByCourseId,
		inheritedFallbackNodes,
		mtEntries: mtResult.entries,
		matchedMtByTargetKey: matchedMt.byTargetKey,
	};
}

export function buildSmartDashboard(input: BuildSmartDashboardInput): SmartDashboardSnapshot {
	return buildInternalDashboardContext(input).snapshot;
}

export function getTargetExamFocus(
	targetKey: string,
	containerId: string,
	course: Course | undefined,
	dashboard: Pick<ReturnType<typeof buildInternalDashboardContext>, "rawPaths" | "inheritedKeysByTopicKey" | "topicYieldBoostByKey">,
	questions: readonly ExamQuestionItem[],
	styleProfileByContainer: Readonly<Record<string, string>>,
) {
	const containerIds = [...new Set([course?.id ?? containerId, course?.linkedPathId ?? containerId])];
	const precomputedYieldBoost = dashboard.topicYieldBoostByKey.get(targetKey);
	const topicCountInContainer = precomputedYieldBoost === undefined
		? dashboard.rawPaths.find((p) => p.id === containerId)?.modules
			.reduce((count, mod) => count + mod.nodes.length, 0) ?? 0
		: 0;
	return buildTopicExamFocusSummary({
		targetKey,
		inheritedTargetKeys: dashboard.inheritedKeysByTopicKey.get(targetKey),
		containerIds,
		questions,
		styleProfile: containerIds.map((id) => styleProfileByContainer[id])
			.find((profile) => profile && sanitizeReferenceText(profile, MAX_STYLE_PROFILE_LEN)),
		topicCountInContainer,
		precomputedYieldBoost,
	});
}

export interface PrepareSmartLaunchInput extends BuildSmartDashboardInput {
	target: PracticeTarget;
	sessionKind: "practice" | "teach";
	propositionMap: ReadonlyMap<string, GraphNode>;
	propIdsByChatId: ReadonlyMap<string, ReadonlySet<string>>;
	styleProfileByContainer?: Readonly<Record<string, string>>;
	referenceQuestions?: readonly ExamQuestionItem[];
	containerStyleProfile?: string | null;
	pdfFigureIndexBlock?: string | null;
}

function reasonHu(proj: PracticeTopicProjection): string {
	switch (proj.reasonTag) {
		case "before_exam":
			return proj.daysUntilExam !== null && proj.daysUntilExam >= 0
				? `Közelgő vizsga (${proj.daysUntilExam} nap van hátra)`
				: "Vizsgafelkészülés";
		case "first_practice":
			return "Első célzott gyakorlás a tanult anyagból";
		case "recent_mistake":
			return "Aktív javítandó hiba a témában";
		case "due":
			return "Esedékes ismétlő gyakorlás";
		default:
			return "Célzott gyakorlás";
	}
}

export function prepareSmartPracticeLaunch(input: PrepareSmartLaunchInput): PrepareSmartPracticeLaunchResult {
	const dashboard = buildInternalDashboardContext(input);
	const { contextsByKey, rawPaths } = dashboard;
	const key = targetKeyOf(input.target);

	let containerId: string;
	let focusCourse: Course | undefined;
	let containerName = "";
	let topicTitle = "";
	let goalOrNotes = "";
	let examDate: string | null = null;
	let sourceAnchor: string | null = null;
	let topicSourceAnchors = "";
	let progression: string | null = null;
	let directNodeIds: string[] = [];
	let linkedSessionIds: string[] = [];

	if (input.target.kind === "topic") {
		const topic = input.state.topics.find((t) => t.id === (input.target as { kind: "topic"; topicId: string }).topicId);
		if (!topic) throw new Error(`Nem található tétel: "${input.target.topicId}".`);
		const course = input.state.courses.find((c) => c.id === topic.courseId);
		if (!course) throw new Error(`Nem található tantárgy: "${topic.courseId}".`);
		containerId = course.id;
		focusCourse = course;
		containerName = course.name;
		topicTitle = topic.title;
		goalOrNotes = formatLaunchNotes(topic.notes, LAUNCH_TOPIC_NOTES_BUDGET, topic.id);
		topicSourceAnchors = formatCompactSourceAnchors(topic.sourceAnchors, course.sources);
		examDate = course.examDate;
		directNodeIds = topic.linkedNodeIds;
		linkedSessionIds = contextsByKey.get(key)?.projection.linkedSessionIds ?? topic.linkedSessionIds;
	} else {
		const targetRef = input.target;
		const foundPath = rawPaths.find((p) => p.id === targetRef.pathId);
		if (!foundPath) throw new Error(`Nem található Learning Path: "${targetRef.pathId}".`);
		let foundNode: SyncedLearningPathNode | null = null;
		for (const mod of foundPath.modules) {
			const n = mod.nodes.find((item) => item.id === targetRef.nodeId);
			if (n) {
				foundNode = n;
				break;
			}
		}
		if (!foundNode) throw new Error(`Nem található tanulási csomópont: "${targetRef.nodeId}".`);
		const linkedCourse = input.state.courses.find((c) => c.linkedPathId === foundPath.id);
		containerId = foundPath.id;
		focusCourse = linkedCourse;
		containerName = linkedCourse?.name ?? foundPath.title;
		topicTitle = foundNode.title;
		goalOrNotes = formatLaunchNotes(foundNode.goal, LAUNCH_TOPIC_NOTES_BUDGET);
		sourceAnchor = foundNode.sourceAnchor;
		progression = foundNode.progression;
		examDate = linkedCourse?.examDate ?? input.state.pathConfigs?.[foundPath.id]?.examDate ?? null;
		const merged = new Set<string>([
			...foundNode.childSessions.map((cs) => cs.chatId),
			...(input.state.externalSessionLinks?.[key] ?? []),
		]);
		linkedSessionIds = [...merged];
	}

	const courseNotes = focusCourse?.courseNotes ? formatLaunchCourseNotes(focusCourse.courseNotes) : "";

	// Kizárólag valódi graph.propositions (<= 64, 0 arg_...)
	const propIds = new Set<string>();
	for (const id of directNodeIds) {
		if (input.propositionMap.has(id)) propIds.add(id);
	}
	for (const chatId of linkedSessionIds) {
		const derived = input.propIdsByChatId.get(chatId);
		if (!derived) continue;
		for (const id of derived) propIds.add(id);
	}
	const propositions: GraphContextPick[] = [...propIds]
		.slice(0, MAX_GRAPH_CONTEXT_PICKS)
		.map((id) => {
			const node = input.propositionMap.get(id)!;
			return { id: node.id, name: node.name, statement: node.statement };
		});

	const title = buildSessionTitle(containerName, topicTitle);
	const detailCtx = contextsByKey.get(key);
	const profileLine = formatCourseLearningProfileLine(focusCourse, input.sessionKind);
	const rawOverlapTargetNotes =
		input.target.kind === "topic"
			? (input.state.topics.find((t) => t.id === (input.target as { kind: "topic"; topicId: string }).topicId)?.notes ?? "")
			: goalOrNotes;
	const crossTopicOverlap = focusCourse
		? findCrossTopicOverlap({
				courseId: focusCourse.id,
				targetTopicId: input.target.kind === "topic" ? input.target.topicId : undefined,
				targetTitle: topicTitle,
				targetNotes: rawOverlapTargetNotes,
				directPropIds: propIds,
				courseTopics: input.state.topics.filter((t) => t.courseId === focusCourse.id),
				propositionMap: input.propositionMap,
				propIdsByChatId: input.propIdsByChatId,
				getTopicSessionIds: (t) =>
					contextsByKey.get(targetKeyOf({ kind: "topic", topicId: t.id }))?.projection.linkedSessionIds ??
					t.linkedSessionIds,
			})
		: [];
	const overlapBlock = formatCrossTopicOverlapBlock(crossTopicOverlap);

	if (input.sessionKind === "teach") {
		const lines: string[] = [
			`Vizsgafelkészülés — ${containerName}`,
			`Téma: ${topicTitle}`,
		];
		if (examDate) {
			const days = diffCalendarDays(input.todayIso, examDate);
			lines.push(`Vizsga dátuma: ${examDate} (${days >= 0 ? `${days} nap van hátra` : `${Math.abs(days)} napja lejárt`})`);
		}
		if (profileLine) lines.push(profileLine);
		if (courseNotes) lines.push(`Tantárgyi irányelvek: ${courseNotes}`);
		if (sourceAnchor) lines.push(`Forráshely: ${sourceAnchor}`);
		if (topicSourceAnchors) lines.push(`Forráshelyek: ${topicSourceAnchors}`);
		const cleanPdfFigureIndex = typeof input.pdfFigureIndexBlock === "string" ? input.pdfFigureIndexBlock.trim() : "";
		if (cleanPdfFigureIndex) lines.push(cleanPdfFigureIndex);
		if (progression) lines.push(`Haladási állapot: ${progression}`);
		if (goalOrNotes) lines.push(`Cél / jegyzet: ${goalOrNotes}`);
		const examFocus = getTargetExamFocus(
			key, containerId, focusCourse, dashboard, input.questions ?? [], input.styleProfileByContainer ?? {},
		);
		if (examFocus) lines.push("", formatExamFocusBlock(examFocus));
		if (overlapBlock) lines.push("", overlapBlock);
		return {
			target: input.target,
			courseName: containerName,
			sessionKind: "teach",
			title,
			prompt: lines.join("\n"),
			propositions,
			...(focusCourse?.learningPace === "sprint" ? { skipProbing: true } : {}),
		};
	}

	// B3: Tiszta, doktrína-harmonikus 1-témás Practice nyitó kontextus (0 saját módszertani utasítás!)
	const lines: string[] = [
		`Célzott gyakorlás (1 téma) — ${containerName}`,
		`Téma: ${topicTitle}`,
	];
	if (examDate) {
		const days = diffCalendarDays(input.todayIso, examDate);
		lines.push(`Vizsga dátuma: ${examDate} (${days >= 0 ? `${days} nap van hátra` : `${Math.abs(days)} napja lejárt`})`);
	}
	if (profileLine) {
		lines.push(profileLine);
	}
	if (courseNotes) {
		lines.push(`Tantárgyi irányelvek: ${courseNotes}`);
	}
	if (sourceAnchor) {
		lines.push(`Forráshely: ${sourceAnchor}`);
	}
	if (topicSourceAnchors) {
		lines.push(`Forráshelyek: ${topicSourceAnchors}`);
	}
	if (progression) {
		lines.push(`Haladási állapot: ${progression}`);
	}
	if (detailCtx) {
		lines.push(`Kiválasztás oka: ${reasonHu(detailCtx.projection)}`);
	}
	if (goalOrNotes) {
		lines.push(`Cél / jegyzet-kivonat: ${goalOrNotes}`);
	}

	// Korábbi nyitott retest / legutóbbi missClass + verdict nyers tényei (max 2 tétel)
	const diagnosticItems: string[] = [];
	if (detailCtx) {
		for (const rt of detailCtx.openRetests.slice(0, 2)) {
			const parts = [`nyitott retest (${rt.outcome})`];
			if (rt.rung) parts.push(`rung: ${rt.rung}`);
			if (rt.missClass) parts.push(`missClass: ${rt.missClass}`);
			if (rt.verdictSnippet) parts.push(`verdict: ${rt.verdictSnippet}`);
			diagnosticItems.push(`- ${parts.join(" · ")}`);
		}
		if (diagnosticItems.length === 0 && detailCtx.digests.length > 0) {
			const recent = detailCtx.digests.slice(-2);
			for (const d of recent) {
				if (!d.rung && !d.missClass && !d.verdictSnippet) continue;
				const parts: string[] = [d.outcome];
				if (d.rung) parts.push(`rung: ${d.rung}`);
				if (d.missClass) parts.push(`missClass: ${d.missClass}`);
				if (d.verdictSnippet) parts.push(`verdict: ${d.verdictSnippet}`);
				diagnosticItems.push(`- ${parts.join(" · ")}`);
			}
		}
	}
	const practiceDiagnostics = diagnosticItems.slice(0, 2);
	if (input.target.kind === "topic") {
		const latestProposalReason = resolveFreshAppliedProposalReason(
			input.target.topicId,
			input.state.proposals,
			detailCtx?.digests,
		);
		if (latestProposalReason) {
			practiceDiagnostics.push(`- Legutóbbi jóváhagyott értékelés: ${latestProposalReason}`);
		}
	}
	if (practiceDiagnostics.length > 0) {
		lines.push("", "Korábbi gyakorlási megfigyelések (belső diagnosztika):", ...practiceDiagnostics);
	}

	// Szanitizált, XML-be zárt, keretezett <saved_mistakes> blokk (max 5 db, <= 1200 kar.)
	const savedMistakesBlock = formatSavedMistakesBlock(collectTopicSavedMistakes(detailCtx), {
		maxEntries: SINGLE_TOPIC_MISTAKES_MAX_ENTRIES,
		maxChars: SINGLE_TOPIC_MISTAKES_MAX_CHARS,
		fallbackConcept: topicTitle,
	});
	if (savedMistakesBlock) {
		lines.push("", savedMistakesBlock);
	}

	// v4.1+: Szanitizált, adatblokkba zárt vizsgakérdés-referencia (max 4 rotált kérdés + <=800 kar. stílusprofil, 0 utasítás!)
	if (input.referenceQuestions || input.containerStyleProfile) {
		const refBlock = formatExamReferenceSamplesBlock(
			input.referenceQuestions ?? [],
			input.containerStyleProfile ?? null,
		);
		if (refBlock) {
			lines.push("", refBlock);
		}
	}
	if (overlapBlock) {
		lines.push("", overlapBlock);
	}

	return {
		target: input.target,
		courseName: containerName,
		sessionKind: "practice",
		title,
		prompt: lines.join("\n"),
		propositions,
	};
}

const STRICT_ISO_TS_PREFIX_RE = /^\d{4}-\d{2}-\d{2}T/;

function parseFiniteIsoMs(raw: unknown): number | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (!STRICT_ISO_TS_PREFIX_RE.test(trimmed)) return null;
	const ms = Date.parse(trimmed);
	return Number.isFinite(ms) ? ms : null;
}

function findLatestAppliedProposal(
	topicId: string,
	proposals: readonly TopicProgressProposal[] | undefined,
): { proposal: TopicProgressProposal; proposalMs: number; createdAtMs: number; idx: number } | null {
	if (!proposals || proposals.length === 0) return null;
	let best: { proposal: TopicProgressProposal; proposalMs: number; createdAtMs: number; idx: number } | null = null;
	for (let idx = 0; idx < proposals.length; idx += 1) {
		const p = proposals[idx]!;
		if (p.topicId !== topicId || p.status !== "applied") continue;
		const updatedMs = parseFiniteIsoMs(p.updatedAt);
		const createdMs = parseFiniteIsoMs(p.createdAt);
		const proposalMs = updatedMs ?? createdMs;
		if (proposalMs === null) continue;
		const createdAtMs = createdMs ?? proposalMs;

		if (
			!best ||
			proposalMs > best.proposalMs ||
			(proposalMs === best.proposalMs &&
				(createdAtMs > best.createdAtMs || (createdAtMs === best.createdAtMs && idx > best.idx)))
		) {
			best = { proposal: p, proposalMs, createdAtMs, idx };
		}
	}
	return best;
}

export function resolveLatestAppliedColdCheckOutcome(
	topicId: string,
	proposals: readonly TopicProgressProposal[] | undefined,
): ColdCheckOutcome | null {
	const best = findLatestAppliedProposal(topicId, proposals);
	return best?.proposal.coldCheckOutcome ?? null;
}

export function resolveFreshAppliedProposalReason(
	topicId: string,
	proposals: readonly TopicProgressProposal[] | undefined,
	digests: readonly PracticeProblemDigest[] | undefined,
): string | null {
	const best = findLatestAppliedProposal(topicId, proposals);
	if (!best) return null;

	// Green-close rule: once a topic closes green (or applied >= 7 & understood), suppress stale Teach/miss reasons.
	const appliedConf = best.proposal.appliedConfidence ?? best.proposal.proposedConfidence;
	const appliedStat = best.proposal.appliedStatus ?? best.proposal.proposedStatus;
	if (best.proposal.coldCheckOutcome === "green" || (appliedConf >= 7 && appliedStat === "understood")) {
		return null;
	}

	const cleanReason = sanitizeMistakeField(best.proposal.reason, MAX_PROPOSAL_REASON_LEN);
	if (!cleanReason) return null;

	let latestSuccessfulPracticeMs: number | null = null;
	for (const d of digests ?? []) {
		if (!Number.isFinite(d.timestamp)) continue;
		if (d.outcome === "solved" && classifyProblemDigest(d) >= 2) {
			if (latestSuccessfulPracticeMs === null || d.timestamp > latestSuccessfulPracticeMs) {
				latestSuccessfulPracticeMs = d.timestamp;
			}
		}
	}
	if (latestSuccessfulPracticeMs !== null && latestSuccessfulPracticeMs > best.proposalMs) {
		return null;
	}
	return cleanReason;
}

export function collectTopicSavedMistakes(detailCtx: InternalTopicContext | undefined): SavedMistakeInput[] {
	if (!detailCtx) return [];
	const out: SavedMistakeInput[] = [];
	const seenIds = new Set<string>();
	for (const mt of detailCtx.activeMistracker) {
		if (seenIds.has(mt.id)) continue;
		seenIds.add(mt.id);
		const cluster = detailCtx.recurrenceByEntryId.get(mt.id);
		out.push({
			id: mt.id,
			concept: mt.concept,
			cause: mt.cause,
			whyHappened: mt.whyHappened,
			howToAvoid: mt.howToAvoid,
			subject: mt.subject,
			createdAt: mt.createdAt,
			active: true,
			...(cluster && cluster.distinctSessionCount >= 2
				? {
						recurrenceCount: cluster.distinctSessionCount,
						recurrenceLevel: cluster.recurrenceLevel,
					}
				: {}),
			...(cluster?.reemergedAfterClean ? { reemergedAfterClean: true } : {}),
		});
	}
	for (const err of detailCtx.activeNodeErrors) {
		const id = `lp-err:${err.concept}|${err.cause}|${err.description}`;
		if (seenIds.has(id)) continue;
		seenIds.add(id);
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

export type InternalDashboardContext = ReturnType<typeof buildInternalDashboardContext>;

export function collectCourseSavedMistakes(opts: {
	state: ExamPlannerState;
	course: Course;
	dashboard: InternalDashboardContext;
	todayIso: string;
	selectedTopicIds?: readonly string[];
	mistakeWindow?: CourseMockMistakeWindow;
}): SavedMistakeInput[] {
	const mistakeWindow = opts.mistakeWindow ?? "active_14d";
	if (mistakeWindow === "off") return [];

	const practiceSettings = resolvePracticeSettings(opts.state);
	const courseTopics = opts.state.topics.filter((t) => t.courseId === opts.course.id);
	const fallbackKeys = opts.dashboard.inheritedNodeKeysByCourseId.get(opts.course.id) ?? [];
	const allCourseTargetKeys = [
		...courseTopics.map((t) => targetKeyOf({ kind: "topic", topicId: t.id })),
		...fallbackKeys,
	];

	const selectedTopicSet =
		opts.selectedTopicIds && opts.selectedTopicIds.length > 0 ? new Set(opts.selectedTopicIds) : null;
	const selectedTopics = selectedTopicSet
		? courseTopics.filter((t) => selectedTopicSet.has(t.id))
		: courseTopics;
	const selectedTargetKeys = [
		...selectedTopics.map((t) => targetKeyOf({ kind: "topic", topicId: t.id })),
		...(!selectedTopicSet ? fallbackKeys : []),
	];

	const activeEntryIdsByTargetKey = new Map<string, ReadonlySet<string>>();
	for (const tKey of allCourseTargetKeys) {
		const ctx = opts.dashboard.contextsByKey.get(tKey);
		if (ctx) {
			activeEntryIdsByTargetKey.set(tKey, new Set(ctx.activeMistracker.map((e) => e.id)));
		}
	}

	const selectedNodeErrors: SyncedLearningPathError[] = [];
	for (const tKey of selectedTargetKeys) {
		const ctx = opts.dashboard.contextsByKey.get(tKey);
		if (ctx && ctx.activeNodeErrors.length > 0) {
			selectedNodeErrors.push(...ctx.activeNodeErrors);
		}
	}

	const courseMockChatIds = new Set<string>();
	for (const link of Object.values(opts.state.courseMockSessions ?? {})) {
		if (link.courseId === opts.course.id) {
			courseMockChatIds.add(link.chatId);
		}
	}

	const linkedPathTitle = opts.course.linkedPathId
		? (opts.dashboard.rawPaths.find((p) => p.id === opts.course.linkedPathId)?.title ?? null)
		: null;

	const matched = matchCourseMistrackerEntries({
		course: opts.course,
		linkedPathTitle,
		allCourseTargetKeys,
		selectedTargetKeys,
		courseMockChatIds,
		entries: opts.dashboard.mtEntries,
		matchedByTargetKey: opts.dashboard.matchedMtByTargetKey,
		activeEntryIdsByTargetKey,
		selectedNodeErrors,
		mistakeWindow,
		todayIso: opts.todayIso,
		dayStartHour: practiceSettings.dayStartHour,
		windowDays: PRE_EXAM_MISTAKE_WINDOW_DAYS,
	});

	// Enrich course-level mistakes with cross-session recurrence metadata (read-only).
	// Preserve exact active/dampened truth for ALL course-bound entries (even >14d dampened entries excluded from matched)
	// so `reemergedAfterClean: true` survives at course-mock level too.
	const activeById = new Map<string, boolean>();
	for (const item of matched) {
		if (item.id) activeById.set(item.id, item.active !== false);
	}
	const allCourseBoundEntryIds = new Set<string>();
	const activeCourseBoundEntryIds = new Set<string>();
	for (const tKey of allCourseTargetKeys) {
		const list = opts.dashboard.matchedMtByTargetKey.get(tKey);
		if (list) {
			for (const entry of list) {
				allCourseBoundEntryIds.add(entry.id);
			}
		}
		const activeSet = activeEntryIdsByTargetKey.get(tKey);
		if (activeSet) {
			for (const id of activeSet) {
				activeCourseBoundEntryIds.add(id);
			}
		}
	}
	const courseClusterRes = clusterRecurringMistakes(
		opts.dashboard.mtEntries,
		practiceSettings.dayStartHour,
		{
			isEntryActive: (e) => {
				const explicit = activeById.get(e.id);
				if (explicit !== undefined) return explicit;
				if (allCourseBoundEntryIds.has(e.id)) {
					return activeCourseBoundEntryIds.has(e.id);
				}
				return true;
			},
		},
	);
	return matched.map((item) => {
		if (!item.id) return item;
		const cluster = courseClusterRes.byEntryId.get(item.id);
		if (!cluster || (cluster.distinctSessionCount < 2 && !cluster.reemergedAfterClean)) {
			return item;
		}
		return {
			...item,
			...(cluster.distinctSessionCount >= 2
				? {
						recurrenceCount: cluster.distinctSessionCount,
						recurrenceLevel: cluster.recurrenceLevel,
					}
				: {}),
			...(cluster.reemergedAfterClean ? { reemergedAfterClean: true } : {}),
		};
	});
}

export function computeMockTopicWeaknessScore(input: {
	status: Topic["status"];
	confidence: Topic["confidence"];
	priorityScore: number;
	rExamSkip: number | null;
	activeMistakeCount: number;
	recentWindowMistakeCount: number;
	openRetestCount: number;
	lastReviewedAt: string | null;
	todayIso: string;
	examYieldBoost: number;
}): number {
	const statusWeight =
		input.status === "needs_review"
			? 4.0
			: input.status === "in_progress"
				? 3.0
				: input.status === "not_started"
					? 1.5
					: 0.5;
	const confWeakness = ((10 - input.confidence) / 9) * 2.0;
	const fsrsRisk =
		Math.max(0, input.priorityScore) * 2.0 +
		(input.rExamSkip !== null ? Math.max(0, 1 - input.rExamSkip) * 2.0 : 0);
	const mistakeBoost =
		(input.activeMistakeCount > 0 ? 1.5 : 0) +
		(input.recentWindowMistakeCount > 0 ? 0.75 : 0) +
		(input.openRetestCount > 0 ? 1.0 : 0);
	const staleBonus =
		input.lastReviewedAt !== null && diffCalendarDays(input.lastReviewedAt, input.todayIso) > 7 ? 0.5 : 0;
	const yieldBonus = Math.max(0, (input.examYieldBoost - 1.0) / 0.35) * 1.5;
	return Number((statusWeight + confWeakness + fsrsRisk + mistakeBoost + staleBonus + yieldBonus).toFixed(4));
}

export function buildCourseMockMetadata(opts: {
	state: ExamPlannerState;
	courseId: string;
	dashboard: InternalDashboardContext;
	todayIso: string;
	questions: readonly ExamQuestionItem[];
	styleProfileByContainer: Readonly<Record<string, string>>;
}): CourseMockMetadataResult {
	const course = opts.state.courses.find((c) => c.id === opts.courseId);
	if (!course) {
		throw new Error(`Nem található tantárgy: "${opts.courseId}".`);
	}

	const practiceSettings = resolvePracticeSettings(opts.state);
	const daysUntilExam = diffCalendarDays(opts.todayIso, course.examDate);
	const courseTopics = opts.state.topics
		.filter((t) => t.courseId === course.id)
		.sort((a, b) => a.order - b.order);

	const containerIds = new Set<string>([course.id, ...(course.linkedPathId ? [course.linkedPathId] : [])]);
	const containerQuestions = opts.questions.filter((q) => containerIds.has(q.containerId));
	const questionCountByTarget = new Map<string, number>();
	let courseUnlinkedQuestionCount = 0;
	for (const q of containerQuestions) {
		if (q.targetKey === null) {
			courseUnlinkedQuestionCount += 1;
		} else {
			questionCountByTarget.set(q.targetKey, (questionCountByTarget.get(q.targetKey) ?? 0) + 1);
		}
	}

	const fallbackKeys = opts.dashboard.inheritedNodeKeysByCourseId.get(course.id) ?? [];
	const allCourseTargetKeys = [
		...courseTopics.map((t) => targetKeyOf({ kind: "topic", topicId: t.id })),
		...fallbackKeys,
	];

	// Partition 1 index (topic-bound entries across this course)
	const courseBoundEntryIds = new Set<string>();
	for (const tKey of allCourseTargetKeys) {
		for (const e of opts.dashboard.matchedMtByTargetKey.get(tKey) ?? []) {
			courseBoundEntryIds.add(e.id);
		}
	}

	const boundIndexMap = new Map<
		string,
		{ id: string; active: boolean; inWindow14d: boolean; topicIds: Set<string> }
	>();
	const topicMetas: CourseMockTopicMeta[] = [];

	for (const topic of courseTopics) {
		const targetKey = targetKeyOf({ kind: "topic", topicId: topic.id });
		const ctx = opts.dashboard.contextsByKey.get(targetKey);
		const proj = ctx?.projection;
		const activeIds = new Set((ctx?.activeMistracker ?? []).map((e) => e.id));
		const boundEntries = opts.dashboard.matchedMtByTargetKey.get(targetKey) ?? [];

		let activeMistakeCount = activeIds.size + (ctx?.activeNodeErrors.length ?? 0);
		let recentWindowMistakeCount = 0;

		for (const entry of boundEntries) {
			const isActiveHere = activeIds.has(entry.id);
			const inWin14 = isWithinPreExamWindow(
				entry.createdAt,
				opts.todayIso,
				PRE_EXAM_MISTAKE_WINDOW_DAYS,
				practiceSettings.dayStartHour,
			);
			if (!isActiveHere && inWin14) {
				recentWindowMistakeCount += 1;
			}
			const existing = boundIndexMap.get(entry.id);
			if (!existing) {
				boundIndexMap.set(entry.id, {
					id: entry.id,
					active: isActiveHere,
					inWindow14d: isActiveHere || inWin14,
					topicIds: new Set([topic.id]),
				});
			} else {
				existing.topicIds.add(topic.id);
				if (isActiveHere) existing.active = true;
				if (isActiveHere || inWin14) existing.inWindow14d = true;
			}
		}

		for (const err of ctx?.activeNodeErrors ?? []) {
			const id = `lp-err:${err.concept}|${err.cause}|${err.description}`;
			const existing = boundIndexMap.get(id);
			if (!existing) {
				boundIndexMap.set(id, { id, active: true, inWindow14d: true, topicIds: new Set([topic.id]) });
			} else {
				existing.topicIds.add(topic.id);
				existing.active = true;
				existing.inWindow14d = true;
			}
		}

		const inheritedKeys = opts.dashboard.inheritedKeysByTopicKey.get(targetKey) ?? [];
		const questionCount = [targetKey, ...inheritedKeys].reduce(
			(sum, k) => sum + (questionCountByTarget.get(k) ?? 0),
			0,
		);
		const examYieldBoost = opts.dashboard.topicYieldBoostByKey.get(targetKey) ?? 1.0;
		const rExamSkip = proj?.rExamSkip ?? null;
		const rToday = proj?.rToday ?? null;
		const openRetestCount = proj?.openRetestCount ?? 0;
		const reps = proj?.reps ?? 0;
		const lifecycle: PracticeTopicProjection["lifecycle"] = proj?.lifecycle ?? "unstarted";
		const hasTeachActivity = lifecycle !== "unstarted";
		const hasStudyActivity =
			topic.status !== "not_started" || topic.confidence > 1 || reps > 0 || hasTeachActivity;
		const isWeak = isTopicWeakForReview({
			status: topic.status,
			confidence: topic.confidence,
			reps,
			lifecycle,
			activeMistakeCount,
			recentWindowMistakeCount,
			openRetestCount,
			rExamSkip,
			targetRetention: practiceSettings.targetRetention,
		});

		const weaknessScore = computeMockTopicWeaknessScore({
			status: topic.status,
			confidence: topic.confidence,
			priorityScore: proj?.priorityScore ?? 0,
			rExamSkip,
			activeMistakeCount,
			recentWindowMistakeCount,
			openRetestCount,
			lastReviewedAt: topic.lastReviewedAt,
			todayIso: opts.todayIso,
			examYieldBoost,
		});

		topicMetas.push({
			topicId: topic.id,
			targetKey,
			title: topic.title,
			order: topic.order,
			status: topic.status,
			confidence: topic.confidence,
			rExamSkip,
			rToday,
			activeMistakeCount,
			recentWindowMistakeCount,
			openRetestCount,
			questionCount,
			examYieldBoost,
			weaknessScore,
			hasStudyActivity,
			isWeak,
		});
	}

	const mistakeIndex: CourseMockMistakeIndexItem[] = [];
	for (const item of boundIndexMap.values()) {
		if (!item.active && !item.inWindow14d) continue;
		mistakeIndex.push({
			id: item.id,
			active: item.active,
			inWindow14d: item.inWindow14d,
			topicIds: [...item.topicIds],
			courseWide: false,
		});
	}

	// Partition 2 index (course-wide entries NOT bound to any target of this course)
	const courseMockChatIds = new Set<string>();
	for (const link of Object.values(opts.state.courseMockSessions ?? {})) {
		if (link.courseId === course.id) courseMockChatIds.add(link.chatId);
	}
	const linkedPathTitle = course.linkedPathId
		? (opts.dashboard.rawPaths.find((p) => p.id === course.linkedPathId)?.title ?? null)
		: null;
	const courseNorms = buildCourseMatchNorms(course, linkedPathTitle);
	const seenWideIds = new Set<string>();
	for (const entry of opts.dashboard.mtEntries) {
		if (courseBoundEntryIds.has(entry.id) || seenWideIds.has(entry.id)) continue;
		const byMockChat = Boolean(entry.chatId && courseMockChatIds.has(entry.chatId));
		const subjNorm = normalizeMatchText(entry.subject);
		const bySubject = Boolean(subjNorm && courseNorms.some((cNorm) => textMatchesNormalized(subjNorm, cNorm)));
		if (byMockChat || bySubject) {
			seenWideIds.add(entry.id);
			mistakeIndex.push({
				id: entry.id,
				active: true,
				inWindow14d: true,
				topicIds: [],
				courseWide: true,
			});
		}
	}

	const hasStyleProfile = Boolean(
		resolveStyleProfileForContainers(opts.styleProfileByContainer, [course.id, course.linkedPathId]),
	);
	const hasStudied = topicMetas.some((t) => t.hasStudyActivity);
	const hasStudiedWeak = topicMetas.some((t) => t.hasStudyActivity && t.isWeak);
	const recommendedPreset: CourseMockPreset = hasStudiedWeak
		? "weak_and_mistakes"
		: hasStudied
			? "all_studied"
			: "all_course";
	const recommendedMode: CourseMockMode = daysUntilExam <= 3 ? "strict" : "learner";

	return {
		courseId: course.id,
		courseName: course.name,
		examDate: course.examDate,
		daysUntilExam,
		topics: topicMetas,
		mistakeIndex,
		courseUnlinkedQuestionCount,
		hasStyleProfile,
		recommendedPreset,
		recommendedMode,
	};
}

export interface PrepareCourseMockLaunchFullInput extends BuildSmartDashboardInput {
	courseId: string;
	topicIds?: readonly string[];
	questionCount?: CourseMockQuestionCount;
	mode?: CourseMockMode;
	mistakeWindow?: CourseMockMistakeWindow;
	recordUsage?: boolean;
	propositionMap: ReadonlyMap<string, GraphNode>;
	propIdsByChatId: ReadonlyMap<string, ReadonlySet<string>>;
	styleProfileByContainer: Readonly<Record<string, string>>;
	questionUsageMap: Readonly<Record<string, QuestionUsageEntry>>;
	onServedQuestionIds?: (ids: string[]) => void;
}

function formatCourseMockTopicsBlueprint(
	ranked: ReadonlyArray<{ topic: Topic; meta: CourseMockTopicMeta }>,
): string {
	const count = ranked.length;
	const noteCap = count <= 8 ? 140 : count <= 16 ? 60 : 0;
	const lines: string[] = [];
	let currentLen = 0;
	let included = 0;

	for (let idx = 0; idx < ranked.length; idx += 1) {
		const { topic, meta } = ranked[idx]!;
		const signals: string[] = [`magabiztosság: ${topic.confidence}/10`];
		if (meta.rExamSkip !== null) {
			signals.push(`R_vizsga: ${Math.round(meta.rExamSkip * 100)}%`);
		} else {
			signals.push(`állapot: ${topic.status}`);
		}
		if (meta.activeMistakeCount > 0) signals.push(`aktív hiba: ${meta.activeMistakeCount}`);
		if (meta.recentWindowMistakeCount > 0) signals.push(`14n hiba: ${meta.recentWindowMistakeCount}`);
		if (meta.openRetestCount > 0) signals.push(`nyitott retest: ${meta.openRetestCount}`);
		const noteSnippet =
			noteCap > 0 && topic.notes.trim() ? sanitizeMistakeField(topic.notes, noteCap) : "";
		const titleClean = sanitizeMistakeField(topic.title, 120) || topic.title.slice(0, 120);
		const line = noteSnippet
			? `- ${titleClean} [topicId: "${topic.id}", targetKey: "${meta.targetKey}"] (${signals.join(", ")}) — ${noteSnippet}`
			: `- ${titleClean} [topicId: "${topic.id}", targetKey: "${meta.targetKey}"] (${signals.join(", ")})`;

		const remainingCount = ranked.length - (idx + 1);
		const trailerReserve = remainingCount > 0 ? 48 : 0;
		const sep = lines.length > 0 ? 1 : 0;
		if (currentLen + sep + line.length + trailerReserve > COURSE_MOCK_TOPICS_BUDGET && lines.length > 0) {
			const omitted = ranked.length - included;
			lines.push(`… +${omitted} további kiválasztott tétel (teljes lista: exam_planner_get_context)`);
			break;
		}
		const finalLine =
			lines.length === 0 && line.length > COURSE_MOCK_TOPICS_BUDGET
				? truncateCleanAtBoundary(line, COURSE_MOCK_TOPICS_BUDGET, "…")
				: line;
		lines.push(finalLine);
		currentLen += sep + finalLine.length;
		included += 1;
	}

	return lines.join("\n");
}

export function prepareCourseMockPracticeLaunch(
	input: PrepareCourseMockLaunchFullInput,
): PrepareCourseMockLaunchResult {
	const course = input.state.courses.find((c) => c.id === input.courseId);
	if (!course) {
		throw new Error(`Nem található tantárgy: "${input.courseId}".`);
	}
	const courseTopics = input.state.topics
		.filter((t) => t.courseId === course.id)
		.sort((a, b) => a.order - b.order);
	if (courseTopics.length === 0) {
		throw new Error("A tantárgyhoz még nincs tétel rögzítve, így nem indítható főpróba.");
	}

	const dashboard = buildInternalDashboardContext(input);
	const questions = input.questions ?? [];
	const meta = buildCourseMockMetadata({
		state: input.state,
		courseId: course.id,
		dashboard,
		todayIso: input.todayIso,
		questions,
		styleProfileByContainer: input.styleProfileByContainer,
	});

	const metaByTopicId = new Map<string, CourseMockTopicMeta>(meta.topics.map((m) => [m.topicId, m]));
	const topicById = new Map<string, Topic>(courseTopics.map((t) => [t.id, t]));

	let selectedTopicIds: string[];
	if (input.topicIds !== undefined) {
		const seen = new Set<string>();
		selectedTopicIds = [];
		for (const rawId of input.topicIds) {
			if (typeof rawId !== "string") continue;
			const tid = rawId.trim();
			if (!tid || seen.has(tid) || !topicById.has(tid)) continue;
			seen.add(tid);
			selectedTopicIds.push(tid);
		}
		if (selectedTopicIds.length === 0) {
			throw new Error("Legalább 1 érvényes tételt ki kell választani a főpróbához.");
		}
	} else {
		const weakTopics = meta.topics.filter((m) => m.isWeak);
		if (weakTopics.length > 0) {
			selectedTopicIds = weakTopics.map((m) => m.topicId);
		} else {
			const studied = meta.topics.filter((m) => m.hasStudyActivity);
			const base = studied.length > 0 ? studied : meta.topics;
			selectedTopicIds = [...base]
				.sort((a, b) => b.weaknessScore - a.weaknessScore || a.order - b.order)
				.slice(0, Math.min(8, base.length))
				.map((m) => m.topicId);
		}
	}

	const questionCount: CourseMockQuestionCount =
		input.questionCount === 5 || input.questionCount === 8 || input.questionCount === 12
			? input.questionCount
			: 8;
	const mode: CourseMockMode =
		input.mode === "strict" || input.mode === "learner" ? input.mode : meta.recommendedMode;
	const mistakeWindow: CourseMockMistakeWindow =
		input.mistakeWindow === "active_14d" || input.mistakeWindow === "active_only" || input.mistakeWindow === "off"
			? input.mistakeWindow
			: "active_14d";

	const ranked = selectedTopicIds
		.map((tid) => ({ topic: topicById.get(tid)!, meta: metaByTopicId.get(tid)! }))
		.sort((a, b) => b.meta.weaknessScore - a.meta.weaknessScore || a.topic.order - b.topic.order);

	const courseMistakes = collectCourseSavedMistakes({
		state: input.state,
		course,
		dashboard,
		todayIso: input.todayIso,
		selectedTopicIds,
		mistakeWindow,
	});
	const mistakesBlock =
		mistakeWindow !== "off"
			? formatSavedMistakesBlock(courseMistakes, {
					maxEntries: COURSE_MOCK_MISTAKES_MAX_ENTRIES,
					maxChars: COURSE_MOCK_MISTAKES_MAX_CHARS,
					fallbackConcept: course.name,
				})
			: null;
	const includedMistakeCount = mistakesBlock
		? mistakesBlock.split("\n").filter((line) => line.startsWith("- ")).length
		: 0;

	// Multi-topic rotated exam reference samples (Amendment #7)
	const containerIds = new Set<string>([course.id, ...(course.linkedPathId ? [course.linkedPathId] : [])]);
	const selectedTopicTargetKeyGroups = ranked.map(({ meta: tm }) => [
		tm.targetKey,
		...(dashboard.inheritedKeysByTopicKey.get(tm.targetKey) ?? []),
	]);
	const sampledQuestions = selectMultiTopicReferenceSamples({
		questions,
		containerIds,
		selectedTopicTargetKeyGroups,
		usageMap: input.questionUsageMap,
		limit: MAX_LAUNCH_SAMPLES,
	});
	const resolvedStyleProfile = resolveStyleProfileForContainers(input.styleProfileByContainer, [
		course.id,
		course.linkedPathId,
	]);
	const { block: refSamplesBlock, includedIds: servedQuestionIds } = formatExamReferenceSamplesWithIds(
		sampledQuestions,
		resolvedStyleProfile,
	);
	if (input.recordUsage !== false && servedQuestionIds.length > 0) {
		input.onServedQuestionIds?.(servedQuestionIds);
	}

	// Propositions: max 64 unique verified propositions distributed across selected topics (0 arg_...)
	const mockChatIdSet = new Set(Object.keys(input.state.courseMockSessions ?? {}));
	const propIds = new Set<string>();
	for (const { topic, meta: tm } of ranked) {
		if (propIds.size >= MAX_GRAPH_CONTEXT_PICKS) break;
		for (const nid of topic.linkedNodeIds) {
			if (nid.startsWith("arg_")) continue;
			if (input.propositionMap.has(nid)) {
				propIds.add(nid);
				if (propIds.size >= MAX_GRAPH_CONTEXT_PICKS) break;
			}
		}
		if (propIds.size >= MAX_GRAPH_CONTEXT_PICKS) break;
		const effectiveSessions = dashboard.contextsByKey.get(tm.targetKey)?.projection.linkedSessionIds ?? topic.linkedSessionIds;
		for (const sid of effectiveSessions) {
			if (mockChatIdSet.has(sid)) continue;
			const derived = input.propIdsByChatId.get(sid);
			if (!derived) continue;
			for (const pid of derived) {
				if (pid.startsWith("arg_")) continue;
				if (input.propositionMap.has(pid)) {
					propIds.add(pid);
					if (propIds.size >= MAX_GRAPH_CONTEXT_PICKS) break;
				}
			}
			if (propIds.size >= MAX_GRAPH_CONTEXT_PICKS) break;
		}
	}
	const propositions: GraphContextPick[] = [...propIds].slice(0, MAX_GRAPH_CONTEXT_PICKS).map((id) => {
		const node = input.propositionMap.get(id)!;
		return { id: node.id, name: node.name, statement: node.statement };
	});

	const modeLabel = mode === "strict" ? "Szigorú vizsgamód" : "Tanuló mód";
	const examDateLine =
		meta.daysUntilExam >= 0
			? `${course.examDate} (${meta.daysUntilExam} nap van hátra)`
			: `${course.examDate} (${Math.abs(meta.daysUntilExam)} napja lejárt)`;
	const courseMetrics = input.metricsByCourse[course.id];
	const readinessLine = courseMetrics
		? `${courseMetrics.understoodTopics}/${courseMetrics.totalTopics} tétel „Értem” (${courseMetrics.progressPct}%), átlagos magabiztosság: ${courseMetrics.averageConfidence}/10`
		: `${selectedTopicIds.length}/${courseTopics.length} tétel kiválasztva`;

	const mockProfileLine = formatCourseLearningProfileLine(course, "practice");
	// B3-clean prompt blueprint (0 numbered 1./2. lists, strictly budgeted < 9000 chars)
	const lines: string[] = [
		`Vizsga-főpróba (többtémás gyakorlás) — ${course.name} [courseId: "${course.id}"]`,
		`Mód: ${modeLabel} · Tervezett hossz: ${questionCount} kérdés · Kiválasztott tételek: ${selectedTopicIds.length}/${courseTopics.length}`,
		`Vizsga dátuma: ${examDateLine}`,
		`Tantárgyi felkészültség: ${readinessLine}`,
		...(mockProfileLine ? [mockProfileLine] : []),
		"",
		"Főpróba lebonyolítási irányelvek:",
		`- Keverve (interleaving) kérdezz a kiválasztott tételekből, nagyobb súllyal a gyengébb / magasabb kockázatú tételekre (ne fejezetenként sorban haladj).`,
		...(mode === "strict"
			? [
					"- Szigorú vizsgamód: ne áruld el előre, melyik tételből jön az adott kérdés; csak akkor adj segítséget, ha a tanuló kifejezetten kéri.",
					`- A ${questionCount} kérdés végén adj tételenkénti összegzést és vizsgakészség-értékelést, majd a valósan vizsgáztatott tételekre tegyél előrehaladási javaslatot (exam_planner_propose_progress) a valódi topicId megadásával.`,
				]
			: [
					"- Tanuló mód: minden válasz után adj tömör, diagnosztikus visszajelzést, a hibás lépésekre célzottan rávilágítva.",
					`- A ${questionCount} kérdés végén adj tételenkénti összegzést, és igény szerint tegyél előrehaladási javaslatot (exam_planner_propose_progress) a valódi topicId megadásával.`,
				]),
		"- További valódi vizsgakérdés-mintákhoz hívd meg az exam_planner_sample_questions(targetKey) eszközt, teljes tételjegyzetekhez és forrásokhoz pedig az exam_planner_get_context(scope:\"linked\") eszközt.",
	];

	const courseNotes = course.courseNotes
		? formatLaunchCourseNotes(course.courseNotes, COURSE_MOCK_COURSE_NOTES_BUDGET)
		: "";
	if (courseNotes) {
		lines.push("", `Tantárgyi irányelvek: ${courseNotes}`);
	}

	const topicsBlueprint = formatCourseMockTopicsBlueprint(ranked);
	lines.push("", "Kiválasztott tételek (kockázat szerint rendezve):", topicsBlueprint);

	if (mistakesBlock) {
		lines.push("", mistakesBlock);
	}
	if (refSamplesBlock) {
		lines.push("", refSamplesBlock);
	}

	const title = buildSessionTitle("Vizsga-főpróba", `${course.name} (${mode === "strict" ? "Szigorú" : "Tanuló"}, ${questionCount} kérdés)`);

	return {
		courseId: course.id,
		courseName: course.name,
		sessionKind: "practice",
		mode,
		questionCount,
		mistakeWindow,
		title,
		prompt: lines.join("\n"),
		propositions,
		selectedTopicIds: ranked.map((r) => r.topic.id),
		includedMistakeCount,
		includedQuestionSampleCount: servedQuestionIds.length,
	};
}
