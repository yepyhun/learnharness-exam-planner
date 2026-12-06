import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { ChatListItem, GraphNode, PluginBackendContext } from "learnharness-plugin-api";
import {
	simulateMultiExamRoadmap,
	selectAntiStarvationNewMaterialRows,
	type NewMaterialCandidateInput,
	type RoadmapExamInput,
	type RoadmapTopicItem,
} from "./adaptive-roadmap.ts";
import {
	EXAM_PLANNER_AGENT_KINDS,
	EXAM_PLANNER_PRACTICE_PROPOSAL_INSTRUCTIONS,
	EXAM_PLANNER_SHARED_INSTRUCTIONS,
	EXAM_PLANNER_TEACHER_INSTRUCTIONS,
	createExamPlannerTools,
	type CreateProposalRequest,
	type SearchSourceHitItem,
} from "./agent-tools.ts";
import { ExamBundleService } from "./bundle-service.ts";
import { ExternalCardSyncReader } from "./card-load-sync.ts";
import { ExternalSyncReader } from "./external-sync.ts";
import {
	buildDailyRollup,
	buildFocusReport,
	computeExamReadinessStats,
	computeMomentumSnapshot,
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
} from "./momentum.ts";
import {
	buildPracticePrompt,
	buildSessionTitle,
	buildStudyPrompt,
	buildTodayFocus,
	calculateCourseMetrics,
	computeDefaultBufferDays,
	diffCalendarDays,
	isValidCalendarDate,
	localTodayIso,
	parseBulkTopicLines,
	resolveDefaultBufferDaysForExamDate,
	resolveTodayIso,
} from "./planner.ts";
import { PracticeDigestCache, classifyProblemDigest, extractChatPracticeDigests } from "./practice-extractor.ts";
import {
	MAX_LAUNCH_SAMPLES,
	QuestionBankStore,
	buildPluginAssetUri,
	computeCourseExamYieldMultiplier,
	extractExamQuestions,
	formatExamReferenceSamplesWithIds,
	pruneQuestionBankForDeletedCourse,
	pruneQuestionBankForDeletedTopic,
	sanitizeReferenceText,
	selectRotatedReferenceSamples,
	summarizeQuestionBank,
	validateQuestionBankBackupPayload,
	validateQuestionItem,
} from "./question-bank.ts";
import { QuestionUsageStore } from "./question-usage.ts";
import { generateStrategyPlan, roundEffortWeight } from "./roadmap-strategist.ts";
import {
	SessionTelemetryCache,
	computeRemainingWorkTEU,
	computeTopicStuckness,
	computeUserPaceCalibration,
} from "./session-telemetry.ts";
import {
	buildCourseMockMetadata,
	buildInternalDashboardContext,
	collectCourseSavedMistakes,
	collectTopicSavedMistakes,
	getTargetExamFocus,
	prepareCourseMockPracticeLaunch,
	prepareSmartPracticeLaunch,
	targetKeyOf,
} from "./smart-practice.ts";
import { HARD_SECTION_MAX_CHARS, readIndexedSection, searchSourceIndex } from "./source-index.ts";
import {
	SourceStore,
	buildAssetCardMetadata,
	decodeBase64Strict,
	type AssetCardMetadata,
	type IndexedSourceContent,
} from "./source-store.ts";
import {
	ExamPlannerStore,
	assertNoForbiddenKeys,
	assertNotSymlinkDirectory,
	assertSafeChildFile,
	isForbiddenKey,
	isPlainObject,
	pruneCourseMockSessions,
	pruneCourseMockSessionsForValidRefs,
	pruneProposals,
	pruneRoadmapOverlay,
	resolveAiSettings,
	resolvePracticeSettings,
	validateBackupPayload,
	validateBufferDays,
	validateConfidence,
	validateCourseName,
	validateCourseNotes,
	validateCoursesAndTopics,
	validateDailyTarget,
	validateHexColor,
	validateIdArray,
	validateLinkedPathId,
	validateModelRef,
	validatePathOverlayConfig,
	validatePracticeSettings,
	validateProposalNoteAppend,
	validateProposalReason,
	validateRoadmapOverlay,
	validateSubjectAliases,
	validateTopicNotes,
	validateTopicSourceAnchors,
	validateTopicStatus,
	validateTopicTitle,
	withStatePreserved,
	writeFileAtomicSync,
} from "./store.ts";
import {
	CLAUDE_CODE_PROVIDER,
	extractSyllabusTopics,
	listSelectableModels,
	resolveExtractorModel,
} from "./syllabus-extractor.ts";
import {
	BACKUP_FORMAT,
	DEFAULT_BUFFER_DAYS,
	DEFAULT_DAILY_TARGET,
	EXAM_PLANNER_STATE_VERSION,
	FOCUS_REPORT_FILENAME,
	MAX_ASSET_BATCH_ITEMS,
	MAX_COURSE_MOCK_SESSIONS,
	MAX_COURSES,
	MAX_DAILY_MOMENTUM_BUDGET_MINUTES,
	MAX_EXTERNAL_LINK_KEYS,
	MAX_EXTERNAL_SESSION_LINKS_PER_KEY,
	MAX_GRAPH_CONTEXT_PICKS,
	MAX_MOMENTUM_AWAY_BATCH,
	MAX_MOMENTUM_AWAY_INTERVALS,
	MAX_MOMENTUM_MICRO_GLANCES,
	MAX_MOMENTUM_OPENS_PER_DAY,
	MAX_MOMENTUM_PAUSES,
	MAX_MOMENTUM_SEEN_BATCH_IDS,
	MAX_MOMENTUM_SEEN_BOOT_IDS,
	MAX_PATH_CONFIGS,
	MAX_QUESTIONS_PER_CONTAINER,
	MAX_RAW_SOURCE_READ_BYTES,
	MAX_SOURCE_RAW_BYTES,
	MAX_SOURCES_PER_COURSE,
	MAX_STYLE_PROFILE_LEN,
	MAX_SYLLABUS_IMPORT_TOPICS,
	MAX_TOPICS,
	MIN_DAILY_MOMENTUM_BUDGET_MINUTES,
	MOMENTUM_AWAY_MIN_MS,
	QUESTION_BANK_BACKUP_FORMAT,
	type AdaptiveRoadmapSnapshot,
	type ApplyProgressProposalResult,
	type AvailableNodeSummary,
	type AvailableSessionSummary,
	type BundleExportBeginResult,
	type BundleExportChunkResult,
	type BundleImportCommitResult,
	type Course,
	type CourseLiveSummary,
	type CourseMetrics,
	type CourseMockMetadataResult,
	type CourseMockMistakeWindow,
	type CourseMockMode,
	type CourseMockQuestionCount,
	type CourseMockSessionLink,
	type CourseSourceRef,
	type DismissProgressProposalResult,
	type ExamPlannerAiSettings,
	type ExamPlannerBackupPayload,
	type ExamPlannerState,
	type ExamQuestionItem,
	type ExportBackupResult,
	type ExportQuestionBankResult,
	type GetProgressProposalResult,
	type GetQuestionBankResult,
	type GraphContextPick,
	type ListAiModelsResult,
	type MomentumAwayInterval,
	type MomentumPauseInterval,
	type MomentumPersistedState,
	type MomentumSnapshot,
	type MomentumSoundCue,
	type PathOverlayConfig,
	type PlannerSnapshot,
	type PracticeTarget,
	type PrepareCourseMockLaunchResult,
	type PrepareSessionLaunchResult,
	type PrepareSmartPracticeLaunchResult,
	type QuestionBankState,
	type ReadCourseAssetsBatchResult,
	type ReadCourseSourceRawResult,
	type ReadMomentumSoundResult,
	type RecoveryWarning,
	type ResolvedNodeRef,
	type ResolvedSessionRef,
	type RoadmapOverlayState,
	type StrategyPlanPreview,
	type Topic,
	type TopicEnrichment,
	type TopicLiveSignals,
	type TopicProgressProposal,
} from "./types.ts";

function asInputObject(input: unknown): Record<string, unknown> {
	if (input === undefined || input === null) return {};
	assertNoForbiddenKeys(input);
	if (!isPlainObject(input)) {
		throw new Error("A művelet bemenete JSON objektum kell legyen.");
	}
	return input;
}

function buildGraphIndexes(ctx: PluginBackendContext): {
	sessions: ChatListItem[];
	sessionMap: Map<string, ChatListItem>;
	propositions: GraphNode[];
	propositionMap: Map<string, GraphNode>;
	propIdsByChatId: Map<string, Set<string>>;
} {
	const sessions: ChatListItem[] = ctx.learning.listSessions();
	const graph = ctx.learning.graph();

	// KIZÁRÓLAG graph.propositions (SOHA graph.nodes, hogy arg_... implikációs csomópontok kizárva maradjanak!)
	const propositions: GraphNode[] = Array.isArray(graph.propositions) ? graph.propositions : [];
	const propositionMap = new Map<string, GraphNode>();
	for (const prop of propositions) {
		propositionMap.set(prop.id, prop);
	}

	const sessionMap = new Map<string, ChatListItem>();
	for (const session of sessions) {
		sessionMap.set(session.id, session);
	}

	// Session -> Proposition IDs kizárólag propositionMap-ben létező csomópontokra szűrve
	const propIdsByChatId = new Map<string, Set<string>>();
	const addChatProp = (chatId: string, propId: string): void => {
		if (!propositionMap.has(propId)) return;
		let set = propIdsByChatId.get(chatId);
		if (!set) {
			set = new Set<string>();
			propIdsByChatId.set(chatId, set);
		}
		set.add(propId);
	};

	for (const prop of propositions) {
		if (Array.isArray(prop.provenance)) {
			for (const point of prop.provenance) {
				if (typeof point.chatId === "string" && point.chatId) {
					addChatProp(point.chatId, prop.id);
				}
			}
		}
	}
	if (graph.nodeSessions && typeof graph.nodeSessions === "object") {
		for (const [nodeId, chatIds] of Object.entries(graph.nodeSessions)) {
			if (!propositionMap.has(nodeId) || !Array.isArray(chatIds)) continue;
			for (const chatId of chatIds) {
				if (typeof chatId === "string" && chatId) {
					addChatProp(chatId, nodeId);
				}
			}
		}
	}

	return { sessions, sessionMap, propositions, propositionMap, propIdsByChatId };
}

function buildGpsPulseText(roadmap: AdaptiveRoadmapSnapshot): string | null {
	const mins = Math.round(roadmap.calibration.effectiveActiveDayMinutes);
	const activeFuture = roadmap.exams.filter((e) => e.status !== "expired" && e.status !== "done");
	if (activeFuture.length === 0) return null;
	const worst = activeFuture.reduce((acc, ex) => {
		const accM = acc.marginDays ?? Number.POSITIVE_INFINITY;
		const exM = ex.marginDays ?? Number.POSITIVE_INFINITY;
		return exM < accM ? ex : acc;
	}, activeFuture[0]!);
	if (worst.marginDays === null) return `Tempó: ~${mins} perc/nap`;
	if (worst.marginDays >= 2) return `Tempó: ~${mins} perc/nap · +${worst.marginDays} nap puffer`;
	if (worst.marginDays >= 0) return `Tempó: ~${mins} perc/nap · Szoros ütemterv`;
	const delay = Math.abs(worst.marginDays);
	const extra = worst.extraMinutesPerDayNeeded > 0 ? ` (+${worst.extraMinutesPerDayNeeded} perc/nap)` : "";
	return `Tempó: ~${mins} perc/nap · ${delay} nap csúszás${extra}`;
}

function buildRoadmapInputsFromDashboard(opts: {
	state: ExamPlannerState;
	todayIso: string;
	dashInternal: ReturnType<typeof buildInternalDashboardContext>;
	telemetryEntries: ReadonlyMap<string, { activeMinutes: number; minutesByDay: Record<string, number>; lastActiveDay: string | null }>;
	effortWeightsOverride?: Readonly<Record<string, number>>;
}): {
	exams: RoadmapExamInput[];
	calibration: ReturnType<typeof computeUserPaceCalibration>;
	validTargetKeys: Set<string>;
	topicMetaByKey: Map<string, { title: string; containerName: string; notes?: string }>;
} {
	const { state, todayIso, dashInternal, telemetryEntries } = opts;
	const weights = opts.effortWeightsOverride ?? state.roadmapOverlay?.effortWeights ?? {};

	// 1. Összes napi aktív perc összegyűjtése a telemetria cache-ből
	const dailyActiveMinutes = new Map<string, number>();
	for (const entry of telemetryEntries.values()) {
		for (const [day, mins] of Object.entries(entry.minutesByDay)) {
			dailyActiveMinutes.set(day, (dailyActiveMinutes.get(day) ?? 0) + mins);
		}
	}

	// 2. Tétel-szintű aktív percek és lezárt témák perc-listája
	const activeMinutesByKey = new Map<string, number>();
	const completedTopicMinutes: number[] = [];
	for (const [key, ctx] of dashInternal.contextsByKey.entries()) {
		let sum = 0;
		for (const sid of ctx.projection.linkedSessionIds) {
			sum += telemetryEntries.get(sid)?.activeMinutes ?? 0;
		}
		activeMinutesByKey.set(key, sum);
		const isCompleted =
			ctx.projection.lifecycle === "practiced" ||
			(ctx.projection.target.kind === "topic" &&
				state.topics.some(
					(t) => t.id === (ctx.projection.target as { kind: "topic"; topicId: string }).topicId && t.status === "understood",
				));
		if (isCompleted && sum >= 5) {
			completedTopicMinutes.push(sum);
		}
	}

	const calibration = computeUserPaceCalibration({
		dailyActiveMinutes,
		completedTopicMinutes,
		todayIso,
	});

	const validTargetKeys = new Set<string>();
	const topicMetaByKey = new Map<string, { title: string; containerName: string; notes?: string }>();
	const exams: RoadmapExamInput[] = [];

	const makeTopicItem = (
		key: string,
		manualTopic?: Topic,
	): RoadmapTopicItem | null => {
		const detail = dashInternal.contextsByKey.get(key);
		if (!detail) return null;
		const p = detail.projection;
		validTargetKeys.add(key);
		topicMetaByKey.set(key, {
			title: p.title,
			containerName: p.containerName,
			...(p.notes || p.goal ? { notes: p.notes || p.goal } : {}),
		});

		const effortWeight = weights[key] ?? 1.0;
		const activeMinutes = activeMinutesByKey.get(key) ?? 0;
		const failCount = detail.digests.filter((d) => classifyProblemDigest(d) === 1).length;
		const { stuckness, isBottleneck } = computeTopicStuckness({
			failCount,
			totalAttempts: detail.digests.length,
			lapses: p.lapses,
			severeMistakes: detail.severeMistakeCount,
			openRetests: p.openRetestCount,
			activeMinutes,
			minutesPerTEU: calibration.minutesPerTEU,
			isSecure: p.isSecure,
		});
		const remainingWorkTEU = computeRemainingWorkTEU({
			lifecycle: p.lifecycle,
			isSecure: p.isSecure,
			manualUnderstood: manualTopic?.status === "understood",
			hasSevereMistake: p.hasSevereMistake,
			practiceReps: p.reps,
			effortWeight,
			stuckness,
		});
		return {
			targetKey: key,
			target: p.target,
			title: p.title,
			containerId: p.containerId,
			lifecycle: p.lifecycle,
			isSecure: p.isSecure,
			effortWeight,
			remainingWorkTEU,
			activeMinutes,
			stuckness,
			isBottleneck,
			dueDay: p.dueDay,
			dueToday: p.dueToday,
			openRetestCount: p.openRetestCount,
			activeMistakeCount: p.activeMistakeCount,
			examYieldBoost: dashInternal.topicYieldBoostByKey.get(key) ?? 1.0,
			lastTeachDay: p.lastTeachDay,
		};
	};

	const computeDaysSinceLastTeach = (items: readonly RoadmapTopicItem[]): number => {
		let latest: string | null = null;
		for (const item of items) {
			if (item.lastTeachDay && (!latest || item.lastTeachDay > latest)) {
				latest = item.lastTeachDay;
			}
		}
		return latest ? Math.max(0, diffCalendarDays(latest, todayIso)) : 7;
	};

	// Manuális kurzusok (+ Fázis 4 linkedPathId read-fallback elemek egyetlen egységes vizsgában!)
	for (const course of state.courses) {
		const courseTopics = state.topics.filter((t) => t.courseId === course.id).sort((a, b) => a.order - b.order);
		const items: RoadmapTopicItem[] = [];
		for (const topic of courseTopics) {
			const item = makeTopicItem(targetKeyOf({ kind: "topic", topicId: topic.id }), topic);
			if (item) items.push(item);
		}
		for (const nodeKey of dashInternal.inheritedNodeKeysByCourseId.get(course.id) ?? []) {
			const item = makeTopicItem(nodeKey);
			if (item) items.push(item);
		}
		const remainingBoosts = items.filter((i) => !i.isSecure).map((i) => i.examYieldBoost);
		exams.push({
			containerId: course.id,
			containerName: course.name,
			containerColor: course.color,
			sourceKind: "manual",
			examDate: course.examDate,
			bufferDays: course.bufferDays,
			dailyTarget: course.dailyTarget,
			items,
			examYieldMultiplier: computeCourseExamYieldMultiplier(remainingBoosts),
			daysSinceLastTeachActivity: computeDaysSinceLastTeach(items),
		});
	}

	// Nem-rejtett, vizsgadátumos Learning Path-ok
	for (const sp of dashInternal.snapshot.syncedPaths) {
		if (sp.config.hidden) continue;
		const items: RoadmapTopicItem[] = [];
		for (const mod of sp.modules) {
			for (const node of mod.nodes) {
				const item = makeTopicItem(targetKeyOf({ kind: "path-node", pathId: sp.id, nodeId: node.id }));
				if (item) items.push(item);
			}
		}
		if (!sp.config.examDate) continue;
		const remainingBoosts = items.filter((i) => !i.isSecure).map((i) => i.examYieldBoost);
		exams.push({
			containerId: sp.id,
			containerName: sp.title,
			containerColor: sp.config.color ?? "#3b82f6",
			sourceKind: "learning-path",
			examDate: sp.config.examDate,
			bufferDays: sp.config.bufferDays,
			dailyTarget: sp.config.dailyTarget,
			items,
			examYieldMultiplier: computeCourseExamYieldMultiplier(remainingBoosts),
			daysSinceLastTeachActivity: computeDaysSinceLastTeach(items),
		});
	}

	return { exams, calibration, validTargetKeys, topicMetaByKey };
}

function buildExamFocusLookup(
	state: ExamPlannerState,
	bank: QuestionBankState,
	dashboard: ReturnType<typeof buildInternalDashboardContext>,
) {
	const courseById = new Map(state.courses.map((course) => [course.id, course]));
	const courseByPathId = new Map(state.courses.filter((course) => course.linkedPathId).map((course) => [course.linkedPathId, course]));
	const questionsByContainer = new Map<string, ExamQuestionItem[]>();
	for (const question of bank.questions) {
		const questions = questionsByContainer.get(question.containerId) ?? [];
		questions.push(question);
		questionsByContainer.set(question.containerId, questions);
	}
	return (targetKey: string, containerId: string) => {
		const course = (targetKey.startsWith("topic:") ? courseById : courseByPathId).get(containerId);
		const questions = questionsByContainer.get(course?.id ?? containerId) ?? [];
		const linkedPathId = course?.linkedPathId;
		const allQuestions = linkedPathId && linkedPathId !== course?.id
			? [...questions, ...(questionsByContainer.get(linkedPathId) ?? [])]
			: questions;
		return getTargetExamFocus(targetKey, containerId, course, dashboard, allQuestions, bank.styleProfileByContainer);
	};
}

function loadTodayMomentumSessions(
	ctx: PluginBackendContext,
	sessions: readonly ChatListItem[],
	todayKey: string,
	dayStartHour: number,
	preferredActiveChatId: string | null,
	includeLaterUpdated = false,
): { momentumSessions: MomentumSessionInput[]; effectiveActiveChatId: string | null } {
	const dayWindow = includeLaterUpdated ? studyDayWindowMs(todayKey, dayStartHour) : null;
	const todayList = sessions
		.filter((s) => {
			const updatedMs = Date.parse(s.updatedAt);
			if (!Number.isFinite(updatedMs)) return false;
			if (dayWindow) {
				return updatedMs >= dayWindow.startMs;
			}
			return getStudyDayKey(updatedMs, dayStartHour) === todayKey;
		})
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

	const idsToLoad = new Set<string>(todayList.map((s) => s.id));
	if (preferredActiveChatId) {
		idsToLoad.add(preferredActiveChatId);
	}

	const momentumSessions: MomentumSessionInput[] = [];
	const loadedIds = new Set<string>();
	for (const id of idsToLoad) {
		let record = null;
		try {
			record = ctx.learning.getSession(id);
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
				kind === "practice" ? extractChatPracticeDigests(record.id, messages, dayStartHour) : undefined,
		});
	}

	const effectiveActiveChatId =
		preferredActiveChatId && loadedIds.has(preferredActiveChatId)
			? preferredActiveChatId
			: todayList.find((s) => loadedIds.has(s.id))?.id ?? null;

	return { momentumSessions, effectiveActiveChatId };
}

function buildSnapshot(
	ctx: PluginBackendContext,
	state: ExamPlannerState,
	qBankState: QuestionBankState,
	recoveryWarning: RecoveryWarning | null,
	todayIso: string,
	digestCache: PracticeDigestCache,
	telemetryCache: SessionTelemetryCache,
	externalSync: ExternalSyncReader,
	externalCardSync: ExternalCardSyncReader,
	momentumOptions?: {
		activeChatId?: string | null;
		nowMs?: number;
		explicitTodayIso?: boolean;
		persistedOverride?: MomentumPersistedState;
		includeLaterUpdated?: boolean;
	},
) {
	const { sessions, sessionMap, propositions, propositionMap, propIdsByChatId } = buildGraphIndexes(ctx);
	const practiceSettings = resolvePracticeSettings(state);
	const questionBankSummary = summarizeQuestionBank(qBankState);

	const proposals = state.proposals ?? [];
	const pendingProposals = proposals
		.filter((p) => p.status === "pending")
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

	const pendingCountByTopic = new Map<string, number>();
	const pendingCountByCourse = new Map<string, number>();
	for (const p of pendingProposals) {
		pendingCountByTopic.set(p.topicId, (pendingCountByTopic.get(p.topicId) ?? 0) + 1);
		pendingCountByCourse.set(p.courseId, (pendingCountByCourse.get(p.courseId) ?? 0) + 1);
	}

	const metricsByCourse: Record<string, CourseMetrics> = {};
	for (const course of state.courses) {
		const courseTopics = state.topics.filter((t) => t.courseId === course.id);
		metricsByCourse[course.id] = calculateCourseMetrics(course, courseTopics, todayIso);
	}

	const dashInternal = buildInternalDashboardContext({
		state,
		todayIso,
		sessions,
		sessionMap,
		metricsByCourse,
		getSession: (id) => ctx.learning.getSession(id),
		digestCache,
		externalSync,
		questions: qBankState.questions,
	});

	// Non-blocking O(1) telemetria-olvasás (0 szinkron getSession hívás! Főpróba aktív percek is kalibrálják a napi tanulási időt.)
	const telemetryRelevantChatIds =
		state.courseMockSessions && Object.keys(state.courseMockSessions).length > 0
			? new Set([...dashInternal.relevantChatIds, ...Object.keys(state.courseMockSessions)])
			: dashInternal.relevantChatIds;
	const telemetrySnap = telemetryCache.getSnapshot(
		sessions,
		telemetryRelevantChatIds,
		(id) => ctx.learning.getSession(id),
		todayIso,
		practiceSettings.dayStartHour,
	);

	const { exams: roadmapExams, calibration } = buildRoadmapInputsFromDashboard({
		state,
		todayIso,
		dashInternal,
		telemetryEntries: telemetrySnap.entries,
	});

	const adaptiveRoadmap = simulateMultiExamRoadmap({
		todayIso,
		exams: roadmapExams,
		calibration,
		dailyPracticeCap: practiceSettings.dailyPracticeCap,
		totalDueTodayCount: dashInternal.snapshot.totalDuePracticeCount,
		appliedOverlay: state.roadmapOverlay ?? null,
		hydratingTelemetry: telemetrySnap.hydrating,
	});

	// GPS marginDays visszacsatolása a dailyTarget === 0 kurzusok paceStatus-ába
	const roadmapByContainer = new Map(adaptiveRoadmap.exams.map((e) => [e.containerId, e]));
	for (const course of state.courses) {
		if (course.dailyTarget === 0) {
			const gpsExam = roadmapByContainer.get(course.id);
			if (gpsExam) {
				const courseTopics = state.topics.filter((t) => t.courseId === course.id);
				metricsByCourse[course.id] = calculateCourseMetrics(course, courseTopics, todayIso, {
					marginDays: gpsExam.marginDays,
				});
			}
		}
	}

	const todayFocus = buildTodayFocus(state.courses, state.topics, metricsByCourse);

	// Anti-starvation newMaterialRows frissítése a GPS slot-elosztásával + opcionális gpsPulseText
	const smartDashboard = dashInternal.snapshot;
	const newMatCandidates: NewMaterialCandidateInput[] = [];
	for (const course of state.courses) {
		const m = metricsByCourse[course.id];
		if (!m || m.daysUntilExam < 0 || m.dailyQuota <= 0) continue;
		const unstarted = state.topics
			.filter((t) => t.courseId === course.id)
			.sort((a, b) => a.order - b.order)
			.filter((t) => smartDashboard.projectionsByKey[targetKeyOf({ kind: "topic", topicId: t.id })]?.lifecycle === "unstarted");
		unstarted.slice(0, Math.min(3, Math.max(1, m.dailyQuota))).forEach((topic, idx) => {
			newMatCandidates.push({
				targetKey: targetKeyOf({ kind: "topic", topicId: topic.id }),
				target: { kind: "topic", topicId: topic.id },
				title: topic.title,
				containerId: course.id,
				containerName: course.name,
				containerColor: course.color,
				sourceKind: "manual",
				examDate: course.examDate,
				daysUntilExam: m.daysUntilExam,
				dailyQuota: m.dailyQuota,
				orderIdx: idx,
			});
		});
	}
	for (const sp of smartDashboard.syncedPaths) {
		if (sp.config.hidden || sp.dailyTeachQuota <= 0 || sp.daysUntilExam === null || sp.daysUntilExam < 0) continue;
		let idx = 0;
		for (const mod of sp.modules) {
			for (const node of mod.nodes) {
				const key = targetKeyOf({ kind: "path-node", pathId: sp.id, nodeId: node.id });
				if (smartDashboard.projectionsByKey[key]?.lifecycle !== "unstarted") continue;
				if (idx >= Math.min(3, Math.max(1, sp.dailyTeachQuota))) break;
				newMatCandidates.push({
					targetKey: key,
					target: { kind: "path-node", pathId: sp.id, nodeId: node.id },
					title: node.title,
					containerId: sp.id,
					containerName: sp.title,
					containerColor: sp.config.color ?? "#3b82f6",
					sourceKind: "learning-path",
					examDate: sp.config.examDate,
					daysUntilExam: sp.daysUntilExam,
					dailyQuota: sp.dailyTeachQuota,
					orderIdx: idx,
				});
				idx += 1;
			}
		}
	}
	smartDashboard.newMaterialRows = selectAntiStarvationNewMaterialRows(
		newMatCandidates,
		adaptiveRoadmap.dailyNewSlotAllocation,
		5,
	);
	const pulseText = buildGpsPulseText(adaptiveRoadmap);
	if (pulseText) {
		smartDashboard.summary.gpsPulseText = pulseText;
	}

	const courseSessionIds = new Map<string, Set<string>>();
	const courseBusySessionIds = new Map<string, Set<string>>();
	const coursePropIds = new Map<string, Set<string>>();
	const courseStudiedTopics = new Map<string, number>();
	const coursePracticedTopics = new Map<string, number>();
	const courseLastActivity = new Map<string, string | null>();

	for (const c of state.courses) {
		courseSessionIds.set(c.id, new Set());
		courseBusySessionIds.set(c.id, new Set());
		coursePropIds.set(c.id, new Set());
		courseStudiedTopics.set(c.id, 0);
		coursePracticedTopics.set(c.id, 0);
		courseLastActivity.set(c.id, null);
	}

	const enrichmentsByTopic: Record<string, TopicEnrichment> = {};
	for (const topic of state.topics) {
		const resolvedSessions: ResolvedSessionRef[] = topic.linkedSessionIds.map((id) => {
			const found = sessionMap.get(id);
			if (!found) {
				return {
					id,
					title: null,
					kind: null,
					updatedAt: null,
					missing: true,
					messageCount: 0,
					phase: null,
					busy: false,
					pendingQuestion: false,
					pendingProblem: false,
				};
			}
			return {
				id: found.id,
				title: found.title,
				kind: found.kind,
				updatedAt: found.updatedAt,
				missing: false,
				messageCount: found.messageCount,
				phase: found.phase,
				busy: found.busy,
				pendingQuestion: found.pendingQuestion,
				pendingProblem: found.pendingProblem,
			};
		});

		const resolvedNodes: ResolvedNodeRef[] = topic.linkedNodeIds.map((id) => {
			const found = propositionMap.get(id);
			if (!found) {
				return { id, name: null, statement: null, missing: true };
			}
			return {
				id: found.id,
				name: found.name,
				statement: found.statement,
				missing: false,
			};
		});

		const derivedSet = new Set<string>();
		for (const sessionId of topic.linkedSessionIds) {
			const derivedForChat = propIdsByChatId.get(sessionId);
			if (!derivedForChat) continue;
			for (const propId of derivedForChat) {
				derivedSet.add(propId);
			}
		}
		const derivedNodeIds = [...derivedSet];
		const resolvedDerivedNodes: ResolvedNodeRef[] = derivedNodeIds.map((id) => {
			const found = propositionMap.get(id)!;
			return {
				id: found.id,
				name: found.name,
				statement: found.statement,
				missing: false,
			};
		});

		const liveSessions = resolvedSessions.filter((s) => !s.missing);
		let teachSessionCount = 0;
		let practiceSessionCount = 0;
		let totalMessages = 0;
		let activeBusy = false;
		let hasPendingWork = false;
		let lastActivityAt: string | null = null;

		const cSessions = courseSessionIds.get(topic.courseId);
		const cBusySessions = courseBusySessionIds.get(topic.courseId);
		const cProps = coursePropIds.get(topic.courseId);

		for (const sess of liveSessions) {
			if (sess.kind === "practice") practiceSessionCount += 1;
			else teachSessionCount += 1;
			totalMessages += sess.messageCount;
			if (sess.busy) activeBusy = true;
			if (sess.pendingQuestion || sess.pendingProblem) hasPendingWork = true;
			if (sess.updatedAt && (!lastActivityAt || sess.updatedAt > lastActivityAt)) {
				lastActivityAt = sess.updatedAt;
			}
			cSessions?.add(sess.id);
			if (sess.busy) cBusySessions?.add(sess.id);
		}

		const directValidIds = resolvedNodes.filter((n) => !n.missing).map((n) => n.id);
		const uniquePropIds = new Set<string>([...directValidIds, ...derivedNodeIds]);
		if (cProps) {
			for (const pid of uniquePropIds) cProps.add(pid);
		}

		if (teachSessionCount > 0) {
			courseStudiedTopics.set(topic.courseId, (courseStudiedTopics.get(topic.courseId) ?? 0) + 1);
		}
		if (practiceSessionCount > 0) {
			coursePracticedTopics.set(topic.courseId, (coursePracticedTopics.get(topic.courseId) ?? 0) + 1);
		}
		if (lastActivityAt) {
			const prevCourseAct = courseLastActivity.get(topic.courseId) ?? null;
			if (!prevCourseAct || lastActivityAt > prevCourseAct) {
				courseLastActivity.set(topic.courseId, lastActivityAt);
			}
		}

		const live: TopicLiveSignals = {
			linkedSessionCount: liveSessions.length,
			teachSessionCount,
			practiceSessionCount,
			totalMessages,
			activeBusy,
			hasPendingWork,
			lastActivityAt,
			directPropositionCount: directValidIds.length,
			derivedPropositionCount: derivedNodeIds.length,
			totalUniquePropositionCount: uniquePropIds.size,
			pendingProposalCount: pendingCountByTopic.get(topic.id) ?? 0,
			needsPracticeHint: teachSessionCount > 0 && practiceSessionCount === 0 && topic.status !== "understood",
		};

		enrichmentsByTopic[topic.id] = {
			topicId: topic.id,
			resolvedSessions,
			resolvedNodes,
			derivedNodeIds,
			resolvedDerivedNodes,
			live,
		};
	}

	const liveSummaryByCourse: Record<string, CourseLiveSummary> = {};
	for (const course of state.courses) {
		liveSummaryByCourse[course.id] = {
			courseId: course.id,
			studiedTopicsCount: courseStudiedTopics.get(course.id) ?? 0,
			practicedTopicsCount: coursePracticedTopics.get(course.id) ?? 0,
			linkedSessionCount: courseSessionIds.get(course.id)?.size ?? 0,
			uniquePropositionCount: coursePropIds.get(course.id)?.size ?? 0,
			pendingProposalCount: pendingCountByCourse.get(course.id) ?? 0,
			activeBusyCount: courseBusySessionIds.get(course.id)?.size ?? 0,
			lastActivityAt: courseLastActivity.get(course.id) ?? null,
		};
	}

	const availableSessions: AvailableSessionSummary[] = sessions
		.map((s) => ({
			id: s.id,
			title: s.title,
			kind: s.kind,
			updatedAt: s.updatedAt,
		}))
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

	const availableNodes: AvailableNodeSummary[] = propositions
		.map((p) => ({
			id: p.id,
			name: p.name,
			statement: p.statement,
		}))
		.sort((a, b) => a.name.localeCompare(b.name, "hu"));

	const momentumNowMs = momentumOptions?.nowMs ?? Date.now();
	// Read-only FSRS-6 kártyaterhelés + tétel/tantárgy kártyaegészség (image-occlusion + core flashcards, 0 írás!)
	const cardLoadNow =
		momentumOptions?.explicitTodayIso === true && todayIso !== localTodayIso()
			? new Date(`${todayIso}T12:00:00`)
			: new Date(momentumNowMs);
	const cardProjection = externalCardSync.readSnapshotProjection({
		now: cardLoadNow,
		courses: state.courses,
		topics: state.topics.map((topic) => ({
			id: topic.id,
			courseId: topic.courseId,
			linkedNodeIds: topic.linkedNodeIds,
			linkedSessionIds: topic.linkedSessionIds,
			derivedNodeIds: enrichmentsByTopic[topic.id]?.derivedNodeIds ?? [],
		})),
	});
	smartDashboard.externalCardLoad = cardProjection.summary;
	for (const [topicId, health] of cardProjection.topicHealthByTopicId) {
		const enrichment = enrichmentsByTopic[topicId];
		if (enrichment) {
			enrichment.live.cardHealth = health;
		}
	}
	for (const [courseId, health] of cardProjection.courseHealthByCourseId) {
		const summary = liveSummaryByCourse[courseId];
		if (summary) {
			summary.cardHealth = health;
		}
	}

	const momentumTodayKey = momentumOptions?.explicitTodayIso
		? todayIso
		: getStudyDayKey(momentumNowMs, practiceSettings.dayStartHour);
	const { momentumSessions, effectiveActiveChatId } = loadTodayMomentumSessions(
		ctx,
		sessions,
		momentumTodayKey,
		practiceSettings.dayStartHour,
		momentumOptions?.activeChatId ?? null,
		momentumOptions?.includeLaterUpdated === true,
	);
	const momentum = computeMomentumSnapshot({
		nowMs: momentumNowMs,
		todayKey: momentumTodayKey,
		dayStartHour: practiceSettings.dayStartHour,
		activeChatId: effectiveActiveChatId,
		sessions: momentumSessions,
		roadmap: adaptiveRoadmap,
		dailyPracticeCap: practiceSettings.dailyPracticeCap,
		totalDueTodayCount: dashInternal.snapshot.totalDuePracticeCount,
		topics: state.topics,
		courseMockSessions: state.courseMockSessions,
		persisted: momentumOptions?.persistedOverride !== undefined ? momentumOptions.persistedOverride : state.momentum,
		externalCardLoad: cardProjection.summary,
	});

	const snapshot: PlannerSnapshot = {
		todayIso,
		state,
		aiSettings: resolveAiSettings(state),
		practiceSettings,
		metricsByCourse,
		liveSummaryByCourse,
		todayFocus,
		enrichmentsByTopic,
		pendingProposals,
		availableSessions,
		availableNodes,
		recoveryWarning,
		smartDashboard,
		adaptiveRoadmap,
		questionBankSummary,
		momentum,
	};
	return { snapshot, dashboard: dashInternal };
}

function mergeTopicNotes(existingNotes: string, noteAppend: string): string {
	const trimmedAppend = noteAppend.trim();
	if (!trimmedAppend) return existingNotes;
	const trimmedExisting = existingNotes.trimEnd();
	if (!trimmedExisting) return trimmedAppend;
	return `${trimmedExisting}\n\n${trimmedAppend}`;
}

export function activate(ctx: PluginBackendContext): () => void {
	const store = new ExamPlannerStore(ctx.dataDirectory);
	const digestCache = new PracticeDigestCache(ctx.dataDirectory);
	const externalSync = new ExternalSyncReader(ctx.learning.directory);
	const externalCardSync = new ExternalCardSyncReader(ctx.learning.directory);
	const questionBankStore = new QuestionBankStore(ctx.dataDirectory);
	const questionUsageStore = new QuestionUsageStore(ctx.dataDirectory);
	const sourceStore = new SourceStore(ctx.dataDirectory);
	const bundleService = new ExamBundleService(ctx.dataDirectory, sourceStore);
	const loaded = store.load();
	let state: ExamPlannerState = loaded.state;
	let stateRecoveryWarning: RecoveryWarning | null = loaded.recoveryWarning;

	const qBankLoaded = questionBankStore.load();
	let qBankState: QuestionBankState = qBankLoaded.state;
	let qBankRecoveryWarning: RecoveryWarning | null = qBankLoaded.recoveryWarning;
	const currentRecoveryWarning = (): RecoveryWarning | null => stateRecoveryWarning ?? qBankRecoveryWarning;

	const telemetryCache = new SessionTelemetryCache(ctx.dataDirectory, {
		signal: ctx.signal,
		onHydrated: () => {
			if (!ctx.signal.aborted) {
				ctx.events.emit("state-changed", { revision: state.revision });
			}
		},
	});

	let strategyInFlight = false;
	let lastActiveChatId: string | null = null;
	let momentumDebounceTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingMomentumChatId: string | null = null;

	const clearMomentumTimer = (): void => {
		if (momentumDebounceTimer) {
			clearTimeout(momentumDebounceTimer);
			momentumDebounceTimer = null;
		}
		pendingMomentumChatId = null;
	};
	ctx.signal.addEventListener("abort", clearMomentumTimer, { once: true });

	const collectCurrentValidTargetKeys = (nextState: ExamPlannerState): Set<string> => {
		const valid = new Set<string>();
		for (const t of nextState.topics) {
			valid.add(targetKeyOf({ kind: "topic", topicId: t.id }));
		}
		const lp = externalSync.readLearningPaths();
		for (const p of lp.paths) {
			for (const m of p.modules) {
				for (const n of m.nodes) {
					valid.add(targetKeyOf({ kind: "path-node", pathId: p.id, nodeId: n.id }));
				}
			}
		}
		return valid;
	};

	const snapshotWithDashboardFor = (
		todayIso: string,
		momentumOptions?: {
			activeChatId?: string | null;
			nowMs?: number;
			explicitTodayIso?: boolean;
			persistedOverride?: MomentumPersistedState;
			includeLaterUpdated?: boolean;
		},
	) =>
		buildSnapshot(
			ctx,
			state,
			qBankState,
			currentRecoveryWarning(),
			todayIso,
			digestCache,
			telemetryCache,
			externalSync,
			externalCardSync,
			momentumOptions ?? { activeChatId: lastActiveChatId },
		);
	const snapshotFor = (
		todayIso: string,
		momentumOptions?: {
			activeChatId?: string | null;
			nowMs?: number;
			explicitTodayIso?: boolean;
			persistedOverride?: MomentumPersistedState;
			includeLaterUpdated?: boolean;
		},
	) => snapshotWithDashboardFor(todayIso, momentumOptions).snapshot;

	const computeCurrentMomentum = (opts?: {
		activeChatId?: string | null;
		todayIso?: string;
		nowMs?: number;
		persistedOverride?: MomentumPersistedState;
		includeLaterUpdated?: boolean;
	}): MomentumSnapshot => {
		const nowMs = opts?.nowMs ?? Date.now();
		const hasExplicitToday = typeof opts?.todayIso === "string" && opts.todayIso.trim().length > 0;
		const practiceSettings = resolvePracticeSettings(state);
		const effectiveTodayIso = hasExplicitToday
			? resolveTodayIso(opts.todayIso)
			: getStudyDayKey(nowMs, practiceSettings.dayStartHour);
		const preferredChatId = opts?.activeChatId ?? lastActiveChatId;
		return snapshotFor(effectiveTodayIso, {
			activeChatId: preferredChatId,
			nowMs,
			explicitTodayIso: hasExplicitToday,
			persistedOverride: opts?.persistedOverride,
			includeLaterUpdated: opts?.includeLaterUpdated,
		}).momentum!;
	};

	const computeExactReadinessForDay = (todayKey: string, nowMs: number): number | null =>
		computeExamReadinessStats(
			snapshotFor(todayKey, { activeChatId: lastActiveChatId, nowMs, explicitTodayIso: true }).adaptiveRoadmap,
		)?.exactPct ?? null;

	const OPAQUE_ID_RE = /^[\x21-\x7e]{1,64}$/;
	let lastWrittenFocusReportFingerprint: string | null = null;
	const seenBatchIdsSet = new Set<string>();
	const seenBatchIdsQueue: string[] = [];

	const rememberBatchId = (batchId: string): void => {
		if (seenBatchIdsSet.has(batchId)) return;
		seenBatchIdsSet.add(batchId);
		seenBatchIdsQueue.push(batchId);
		while (seenBatchIdsQueue.length > MAX_MOMENTUM_SEEN_BATCH_IDS) {
			const oldest = seenBatchIdsQueue.shift()!;
			seenBatchIdsSet.delete(oldest);
		}
	};

	const syncFocusReport = (snap: MomentumSnapshot, persisted: MomentumPersistedState | undefined): void => {
		if (ctx.signal.aborted) return;
		try {
			const practiceSettings = resolvePracticeSettings(state);
			const report = buildFocusReport({
				snapshot: snap,
				persisted,
				dayStartHour: practiceSettings.dayStartHour,
			});
			const { json, fingerprint } = serializeFocusReport(report);
			const reportPath = path.join(ctx.dataDirectory, FOCUS_REPORT_FILENAME);
			if (lastWrittenFocusReportFingerprint === fingerprint && fs.existsSync(reportPath)) {
				return;
			}
			assertNotSymlinkDirectory(ctx.dataDirectory);
			fs.mkdirSync(ctx.dataDirectory, { recursive: true });
			assertNotSymlinkDirectory(ctx.dataDirectory);
			writeFileAtomicSync(ctx.dataDirectory, reportPath, json);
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
				: computeExactReadinessForDay(targetStudyDay, Date.now());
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
		if (state.momentum && state.momentum.studyDay > studyDayKey) {
			return undefined;
		}
		if (state.momentum?.studyDay === studyDayKey && state.momentum.dayStartReadinessPct !== undefined) {
			return undefined;
		}
		const preReadiness = computeExactReadinessForDay(studyDayKey, nowMs);
		if (preReadiness === null) {
			return undefined;
		}
		if (state.momentum && state.momentum.studyDay < studyDayKey) {
			return finalizeStaleMomentumDay(
				state.momentum,
				studyDayKey,
				resolvePracticeSettings(state).dayStartHour,
				preReadiness,
			);
		}
		return {
			...(state.momentum ?? { studyDay: studyDayKey, pauses: [] }),
			studyDay: studyDayKey,
			dayStartReadinessPct: preReadiness,
		};
	};

	const scheduleMomentumEmit = (chatId?: string | null): void => {
		if (ctx.signal.aborted) return;
		if (typeof chatId === "string" && chatId.trim().length > 0 && chatId.length <= 200) {
			lastActiveChatId = chatId.trim();
			pendingMomentumChatId = chatId.trim();
		}
		if (momentumDebounceTimer) {
			clearTimeout(momentumDebounceTimer);
		}
		momentumDebounceTimer = setTimeout(() => {
			momentumDebounceTimer = null;
			if (ctx.signal.aborted) return;
			const targetChatId = pendingMomentumChatId ?? lastActiveChatId;
			pendingMomentumChatId = null;
			try {
				syncFromDiskIfChanged({ strictOnInvalid: false });
				const nowMs = Date.now();
				const practiceSettings = resolvePracticeSettings(state);
				const todayKey = getStudyDayKey(nowMs, practiceSettings.dayStartHour);
				const needsRollover = Boolean(state.momentum && state.momentum.studyDay < todayKey);
				const needsBaselineSeed =
					!needsRollover &&
					state.momentum?.studyDay === todayKey &&
					state.momentum.dayStartReadinessPct === undefined &&
					computeExactReadinessForDay(todayKey, nowMs) !== null;
				if (needsRollover || needsBaselineSeed) {
					void enqueue(() => {
						const curNowMs = Date.now();
						const curSettings = resolvePracticeSettings(state);
						const curTodayKey = getStudyDayKey(curNowMs, curSettings.dayStartHour);
						if (state.momentum && state.momentum.studyDay < curTodayKey) {
							const rolled = finalizeStaleMomentumDay(state.momentum, curTodayKey, curSettings.dayStartHour);
							const snap = computeCurrentMomentum({
								activeChatId: targetChatId,
								nowMs: curNowMs,
								persistedOverride: rolled,
							});
							const rollup = buildDailyRollup(snap);
							if (hasRollupActivity(rollup)) {
								rolled.todayRollup = rollup;
							}
							const nextState = withStatePreserved(state, { momentum: rolled });
							commit(nextState);
							syncFocusReport(snap, state.momentum);
							ctx.events.emit("momentum-updated", snap);
							return;
						}
						if (state.momentum?.studyDay === curTodayKey && state.momentum.dayStartReadinessPct === undefined) {
							const seededReadiness = computeExactReadinessForDay(curTodayKey, curNowMs);
							if (seededReadiness !== null) {
								const seededMomentum: MomentumPersistedState = {
									...state.momentum,
									dayStartReadinessPct: seededReadiness,
								};
								const nextState = withStatePreserved(state, { momentum: seededMomentum });
								commit(nextState);
							}
						}
						const snap = computeCurrentMomentum({ activeChatId: targetChatId, nowMs: curNowMs });
						syncFocusReport(snap, state.momentum);
						ctx.events.emit("momentum-updated", snap);
					}).catch(() => {
						// Live notification must never crash the backend event loop
					});
					return;
				}
				const momentumSnap = computeCurrentMomentum({ activeChatId: targetChatId, nowMs });
				syncFocusReport(momentumSnap, state.momentum);
				ctx.events.emit("momentum-updated", momentumSnap);
			} catch {
				// Live notification must never crash the backend event loop
			}
		}, 200);
		momentumDebounceTimer.unref?.();
	};

	const syncFromDiskIfChanged = (opts: { strictOnInvalid: boolean }): void => {
		const stateReload = store.reloadIfChangedOnDisk();
		const qBankReload = questionBankStore.reloadIfChangedOnDisk();

		let adoptedAny = false;
		if (stateReload.changed && "result" in stateReload) {
			state = stateReload.result.state;
			if (!stateRecoveryWarning || stateRecoveryWarning.corruptBackupFile === "") {
				stateRecoveryWarning = stateReload.result.recoveryWarning;
			}
			adoptedAny = true;
		}
		if (qBankReload.changed && "result" in qBankReload) {
			qBankState = qBankReload.result.state;
			if (!qBankRecoveryWarning || qBankRecoveryWarning.corruptBackupFile === "") {
				qBankRecoveryWarning = qBankReload.result.recoveryWarning;
			}
			adoptedAny = true;
		}
		if (adoptedAny && !ctx.signal.aborted) {
			ctx.events.emit("state-changed", { revision: state.revision });
		}

		if (stateReload.changed && "error" in stateReload && opts.strictOnInvalid) {
			throw new Error(
				`Külső állapotfájl-változás nem olvasható biztonságosan, a mentés megszakítva: ${stateReload.error}`,
			);
		}
		if (qBankReload.changed && "error" in qBankReload && opts.strictOnInvalid) {
			throw new Error(
				`Külső kérdésbank-változás nem olvasható biztonságosan, a mentés megszakítva: ${qBankReload.error}`,
			);
		}
	};

	let queue: Promise<unknown> = Promise.resolve();
	function enqueue<T>(task: () => T | Promise<T>): Promise<T> {
		const next = queue.then(async () => {
			if (ctx.signal.aborted) {
				throw new Error("A plugin deaktiválva lett, a művelet megszakítva.");
			}
			syncFromDiskIfChanged({ strictOnInvalid: true });
			return await task();
		});
		queue = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	function commit(nextState: ExamPlannerState): void {
		if (ctx.signal.aborted) {
			throw new Error("A plugin deaktiválva lett, a mentés megszakítva.");
		}
		if (store.hasExternalDiskChange()) {
			throw new Error(
				"Külső módosítás észlelve az exam-planner.json fájlban a mentés előtt; a felülírás megszakítva.",
			);
		}
		store.save(nextState);
		state = nextState;
		ctx.events.emit("state-changed", { revision: state.revision });
	}

	function commitQuestionBank(nextQBank: QuestionBankState): void {
		if (ctx.signal.aborted) {
			throw new Error("A plugin deaktiválva lett, a kérdésbank mentése megszakítva.");
		}
		if (questionBankStore.hasExternalDiskChange()) {
			throw new Error(
				"Külső módosítás észlelve a question-bank.json fájlban a mentés előtt; a felülírás megszakítva.",
			);
		}
		questionBankStore.save(nextQBank);
		qBankState = nextQBank;
		ctx.events.emit("state-changed", { revision: state.revision });
	}

	const createProposal = (req: CreateProposalRequest): Promise<TopicProgressProposal> =>
		enqueue(() => {
			const topic = state.topics.find((t) => t.id === req.topicId);
			if (!topic) {
				throw new Error(`Nem található tétel: "${req.topicId}".`);
			}
			const course = state.courses.find((c) => c.id === topic.courseId);
			if (!course) {
				throw new Error(`Nem található a tételhez tartozó tantárgy: "${topic.courseId}".`);
			}
			const proposedStatus = validateTopicStatus(req.proposedStatus);
			const proposedConfidence = validateConfidence(req.proposedConfidence);
			const reason = validateProposalReason(req.reason);
			const noteAppend = validateProposalNoteAppend(req.noteAppend);
			const nowIso = new Date().toISOString();

			const proposal: TopicProgressProposal = {
				id: `prop_${randomUUID()}`,
				status: "pending",
				chatId: req.chatId,
				toolCallId: req.toolCallId,
				topicId: topic.id,
				courseId: course.id,
				topicTitleSnapshot: topic.title,
				courseNameSnapshot: course.name,
				beforeStatus: topic.status,
				beforeConfidence: topic.confidence,
				proposedStatus,
				proposedConfidence,
				noteAppend,
				reason,
				linkCurrentSession: Boolean(req.linkCurrentSession),
				createdAt: nowIso,
				updatedAt: nowIso,
			};

			const nextProposals = pruneProposals([...(state.proposals ?? []), proposal]);
			const nextState = withStatePreserved(state, { proposals: nextProposals });
			commit(nextState);
			return proposal;
		});

	const unregisters: Array<() => void> = [];

	// Inkrementális cache invalidáció és külső plugin-értesítések figyelése
	if (typeof ctx.events?.on === "function") {
		unregisters.push(
			ctx.events.on((event) => {
				if (ctx.signal.aborted) return;
				if (event.type === "turn-settled" || event.type === "record-changed") {
					digestCache.invalidateChat(event.chatId);
					telemetryCache.invalidateChat(event.chatId);
					scheduleMomentumEmit(event.chatId);
				} else if (event.type === "side-chats-changed") {
					scheduleMomentumEmit(event.chatId);
				} else if (
					event.type === "plugin-message" &&
					((event.pluginId === "learning-path" && event.topic === "paths-changed") ||
						(event.pluginId === "mistracker" && event.topic === "changed") ||
						event.pluginId === "image-occlusion" ||
						event.pluginId === "flashcards")
				) {
					ctx.events.emit("state-changed", { revision: state.revision });
					if (event.pluginId === "image-occlusion" || event.pluginId === "flashcards") {
						scheduleMomentumEmit();
					}
				}
			}),
		);
	}

	// Natív LearnHarness ágens-integráció (prober / teacher / practice) — B1 + lh-v82 ágens-szűrt szabályokkal
	unregisters.push(
		ctx.registerInstructions({
			agents: EXAM_PLANNER_AGENT_KINDS,
			text: EXAM_PLANNER_SHARED_INSTRUCTIONS,
		}),
	);
	unregisters.push(
		ctx.registerInstructions({
			agents: ["teacher"],
			text: EXAM_PLANNER_TEACHER_INSTRUCTIONS,
		}),
	);
	unregisters.push(
		ctx.registerInstructions({
			agents: ["practice"],
			text: EXAM_PLANNER_PRACTICE_PROPOSAL_INSTRUCTIONS,
		}),
	);
	unregisters.push(
		ctx.registerTools({
			agents: EXAM_PLANNER_AGENT_KINDS,
			create: (toolCtx) =>
				createExamPlannerTools(
					{
						getState: () => {
							syncFromDiskIfChanged({ strictOnInvalid: false });
							return state;
						},
						learning: ctx.learning,
						createProposal,
						sampleQuestions: (req) => {
							syncFromDiskIfChanged({ strictOnInvalid: false });
							const excludeSet = new Set(req.excludeIds ?? []);
							const wantedType = req.questionType ? req.questionType.trim().toLowerCase() : null;
							const matching = qBankState.questions.filter((q) => {
								if (q.targetKey !== req.targetKey) return false;
								if (excludeSet.has(q.id)) return false;
								if (wantedType && q.questionType.trim().toLowerCase() !== wantedType) return false;
								return true;
							});
							const usageState = questionUsageStore.load();
							const selected = selectRotatedReferenceSamples(matching, usageState.entries, req.count);
							if (toolCtx.agent === "practice" && selected.length > 0) {
								questionUsageStore.recordServed(selected.map((q) => q.id));
							}

							let containerId = selected[0]?.containerId ?? "";
							if (!containerId && req.targetKey.startsWith("topic:")) {
								const topicId = req.targetKey.slice("topic:".length);
								containerId = state.topics.find((t) => t.id === topicId)?.courseId ?? "";
							} else if (!containerId && req.targetKey.startsWith("lp:")) {
								const parts = req.targetKey.split(":");
								containerId = parts[1] ?? "";
							}
							const rawProfile = containerId ? qBankState.styleProfileByContainer[containerId] : undefined;
							const cleanProfile = rawProfile ? sanitizeReferenceText(rawProfile, MAX_STYLE_PROFILE_LEN) : undefined;

							return {
								targetKey: req.targetKey,
								totalMatching: matching.length,
								returnedCount: selected.length,
								...(cleanProfile ? { styleProfile: cleanProfile } : {}),
								questions: selected.map((q) => ({
									id: q.id,
									type: q.questionType,
									difficulty: q.difficulty,
									prompt: sanitizeReferenceText(q.text, 2000),
									...(q.sourceName ? { sourceName: q.sourceName } : {}),
									...(q.imageRef ? { imageRef: q.imageRef, showImageUri: buildPluginAssetUri(q.imageRef) } : {}),
								})),
							};
						},
						searchSource: (req) => {
							syncFromDiskIfChanged({ strictOnInvalid: false });
							const candidates: Array<{ course: Course; source: CourseSourceRef }> = [];
							if (req.sourceId) {
								for (const c of state.courses) {
									if (req.containerId && c.id !== req.containerId) continue;
									for (const s of c.sources ?? []) {
										if (s.id === req.sourceId) {
											candidates.push({ course: c, source: s });
										}
									}
								}
							} else if (req.containerId) {
								const c = state.courses.find((course) => course.id === req.containerId);
								if (c?.sources) {
									for (const s of c.sources) {
										candidates.push({ course: c, source: s });
									}
								}
							} else {
								const linkedCourseIds = new Set(
									state.topics
										.filter((t) => t.linkedSessionIds.includes(req.chatId))
										.map((t) => t.courseId),
								);
								const mockLink = state.courseMockSessions?.[req.chatId];
								if (mockLink) linkedCourseIds.add(mockLink.courseId);
								const targetCourses =
									linkedCourseIds.size > 0
										? state.courses.filter((c) => linkedCourseIds.has(c.id))
										: state.courses;
								for (const c of targetCourses) {
									for (const s of c.sources ?? []) {
										candidates.push({ course: c, source: s });
									}
								}
							}

							const scored: Array<{ score: number; item: SearchSourceHitItem }> = [];
							const unindexedSourceTitles: string[] = [];
							let searchedSourceCount = 0;
							const safeLimit = Math.max(1, Math.min(5, Math.floor(req.limit)));

							for (const { course, source } of candidates) {
								if (!source.indexed) {
									unindexedSourceTitles.push(source.title);
									continue;
								}
								const loadedSrc = sourceStore.loadIndexedSource(course.id, source);
								if (!loadedSrc) continue;
								searchedSourceCount += 1;
								const hits = searchSourceIndex(loadedSrc.index, loadedSrc.rawText, req.query, safeLimit);
								for (const h of hits) {
									scored.push({
										score: h.score,
										item: {
											sourceId: source.id,
											sourceTitle: source.title,
											courseId: course.id,
											heading: h.heading,
											...(h.pageStart !== undefined ? { pageStart: h.pageStart } : {}),
											...(h.pageEnd !== undefined ? { pageEnd: h.pageEnd } : {}),
											snippet: h.snippet,
										},
									});
								}
							}

							scored.sort(
								(a, b) =>
									b.score - a.score ||
									a.item.sourceId.localeCompare(b.item.sourceId) ||
									a.item.heading.localeCompare(b.item.heading),
							);

							return {
								query: req.query,
								searchedSourceCount,
								hits: scored.slice(0, safeLimit).map((s) => s.item),
								...(unindexedSourceTitles.length > 0 ? { unindexedSourceTitles } : {}),
							};
						},
						readSection: (req) => {
							syncFromDiskIfChanged({ strictOnInvalid: false });
							let foundCourse: Course | null = null;
							let foundSource: CourseSourceRef | null = null;
							for (const c of state.courses) {
								const match = (c.sources ?? []).find((s) => s.id === req.sourceId);
								if (match) {
									foundCourse = c;
									foundSource = match;
									break;
								}
							}
							if (!foundCourse || !foundSource) {
								throw new Error(`Nem található forrás: "${req.sourceId}".`);
							}
							if (!foundSource.indexed) {
								throw new Error(
									`A forrás még nincs indexelve ("${foundSource.title}"). Indexeld előbb a Vizsgatervezőben.`,
								);
							}
							const loadedSrc = sourceStore.loadIndexedSource(foundCourse.id, foundSource);
							if (!loadedSrc) {
								throw new Error(`A forrás indexfájlja nem található a lemezen: "${foundSource.title}".`);
							}
							const res = readIndexedSection(loadedSrc.index, loadedSrc.rawText, {
								...(req.heading !== undefined ? { heading: req.heading } : {}),
								...(req.pageStart !== undefined ? { pageStart: req.pageStart } : {}),
								...(req.pageEnd !== undefined ? { pageEnd: req.pageEnd } : {}),
								maxChars: Math.min(HARD_SECTION_MAX_CHARS, req.maxChars),
							});
							return {
								sourceId: foundSource.id,
								sourceTitle: foundSource.title,
								kind: foundSource.kind,
								...(res.heading !== undefined ? { heading: res.heading } : {}),
								...(res.pageStart !== undefined ? { pageStart: res.pageStart } : {}),
								...(res.pageEnd !== undefined ? { pageEnd: res.pageEnd } : {}),
								content: res.content,
								truncated: res.truncated,
								totalMatchedChars: res.totalMatchedChars,
							};
						},
						getRoadmapContext: (todayIsoArg) => {
							syncFromDiskIfChanged({ strictOnInvalid: false });
							const { snapshot, dashboard } = snapshotWithDashboardFor(todayIsoArg ?? localTodayIso());
							const gpsByContainer = new Map<
								string,
								{ status: string; marginDays: number | null; etaDate: string | null }
							>();
							for (const ex of snapshot.adaptiveRoadmap.exams) {
								gpsByContainer.set(ex.containerId, {
									status: ex.status,
									marginDays: ex.marginDays,
									etaDate: ex.etaDate,
								});
							}
							return {
								syncedPaths: snapshot.smartDashboard.syncedPaths,
								attachedPathNodes: dashboard.inheritedFallbackNodes.map(({ course, rawPath, moduleTitle, node }) => ({
									pathId: rawPath.id,
									pathTitle: rawPath.title,
									examDate: course.examDate,
									daysUntilExam: diffCalendarDays(snapshot.todayIso, course.examDate),
									gpsContainerId: course.id,
									moduleTitle,
									node,
								})),
								gpsByContainer,
								getExamFocus: buildExamFocusLookup(state, qBankState, dashboard),
								getTopicSessionIds: (topicId: string) => dashboard.contextsByKey.get("topic:" + topicId)?.projection.linkedSessionIds,
								questionCountByContainer: snapshot.questionBankSummary.questionCountByContainer,
								getTopicMistakes: (topicId: string) =>
									collectTopicSavedMistakes(dashboard.contextsByKey.get("topic:" + topicId)),
								getPathNodeMistakes: (pathId: string, nodeId: string) =>
									collectTopicSavedMistakes(dashboard.contextsByKey.get("lp:" + pathId + ":" + nodeId)),
								getCourseMistakes: (courseId: string, opts) => {
									const course = state.courses.find((c) => c.id === courseId);
									if (!course) return [];
									return collectCourseSavedMistakes({
										state,
										course,
										dashboard,
										todayIso: snapshot.todayIso,
										selectedTopicIds: opts?.selectedTopicIds,
										mistakeWindow: opts?.mistakeWindow,
									});
								},
							};
						},
					},
					toolCtx,
				),
		}),
	);

	unregisters.push(
		ctx.handle("get-state", (rawInput) => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			const hasExplicitToday = input.todayIso !== undefined;
			const todayIso = resolveTodayIso(input.todayIso);
			return snapshotFor(todayIso, {
				activeChatId: lastActiveChatId,
				explicitTodayIso: hasExplicitToday,
			});
		}),
	);

	const ALLOWED_MOMENTUM_SOUND_CUES = new Set<MomentumSoundCue>([
		"very_behind",
		"normal",
		"accelerated",
		"ultra",
		"godlike",
		"overcharge",
	]);
	const MOMENTUM_SOUND_EXTS: ReadonlyArray<{ ext: string; mime: string }> = [
		{ ext: ".mp3", mime: "audio/mpeg" },
		{ ext: ".wav", mime: "audio/wav" },
		{ ext: ".ogg", mime: "audio/ogg" },
	];
	const MAX_MOMENTUM_SOUND_BYTES = 512 * 1024;

	unregisters.push(
		ctx.handle("read-momentum-sound", (rawInput): ReadMomentumSoundResult => {
			try {
				const input = asInputObject(rawInput);
				const cue = typeof input.cue === "string" ? input.cue : "";
				if (!ALLOWED_MOMENTUM_SOUND_CUES.has(cue as MomentumSoundCue)) {
					return null;
				}
				assertNotSymlinkDirectory(ctx.dataDirectory);
				const soundsDir = path.join(ctx.dataDirectory, "sounds");
				if (!fs.existsSync(soundsDir)) {
					return null;
				}
				assertNotSymlinkDirectory(soundsDir);
				for (const { ext, mime } of MOMENTUM_SOUND_EXTS) {
					const filePath = path.join(soundsDir, `${cue}${ext}`);
					assertSafeChildFile(soundsDir, filePath);
					const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
					if (!stat || !stat.isFile() || stat.size <= 0 || stat.size > MAX_MOMENTUM_SOUND_BYTES) {
						continue;
					}
					const buf = fs.readFileSync(filePath);
					if (buf.byteLength <= 0 || buf.byteLength > MAX_MOMENTUM_SOUND_BYTES) {
						continue;
					}
					return { mime, base64: buf.toString("base64") };
				}
				return null;
			} catch {
				return null;
			}
		}),
	);

	unregisters.push(
		ctx.handle("get-momentum", (rawInput): MomentumSnapshot => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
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
			return computeCurrentMomentum({ activeChatId, todayIso });
		}),
	);

	unregisters.push(
		ctx.handle("update-momentum-state", (rawInput): Promise<MomentumSnapshot> =>
			enqueue(() => {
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
				const nowMs = Date.now();
				const practiceSettings = resolvePracticeSettings(state);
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

				const prev = state.momentum;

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
					const preserved: MomentumPersistedState = {
						studyDay: prev.studyDay,
						...(typeof prev.resetAtMs === "number" && prev.resetAtMs > 0 ? { resetAtMs: prev.resetAtMs } : {}),
						...(typeof prev.dayStartReadinessPct === "number" && Number.isFinite(prev.dayStartReadinessPct)
							? { dayStartReadinessPct: prev.dayStartReadinessPct }
							: {}),
						pauses: prev.pauses.map((p) => ({ startMs: p.startMs, endMs: p.endMs })),
						...(prev.awayIntervals && prev.awayIntervals.length > 0
							? { awayIntervals: prev.awayIntervals.map((a) => ({ startMs: a.startMs, endMs: a.endMs })) }
							: {}),
						...(typeof prev.microGlanceCount === "number" && prev.microGlanceCount > 0
							? { microGlanceCount: prev.microGlanceCount }
							: {}),
						...(typeof prev.appOpenCount === "number" && prev.appOpenCount > 0
							? { appOpenCount: prev.appOpenCount }
							: {}),
						...(typeof prev.lessonOpenCount === "number" && prev.lessonOpenCount > 0
							? { lessonOpenCount: prev.lessonOpenCount }
							: {}),
						...(prev.seenBootIds && prev.seenBootIds.length > 0 ? { seenBootIds: [...prev.seenBootIds] } : {}),
						...(prev.todayRollup !== undefined ? { todayRollup: { ...prev.todayRollup } } : {}),
						...(prev.dailyHistory && prev.dailyHistory.length > 0
							? { dailyHistory: prev.dailyHistory.map((h) => ({ ...h })) }
							: {}),
						...(prev.soundEnabled !== undefined ? { soundEnabled: prev.soundEnabled } : {}),
						...(prev.pillHidden === true ? { pillHidden: true } : {}),
						...(prev.dailyMinutesBudget !== undefined
							? { dailyMinutesBudget: prev.dailyMinutesBudget }
							: {}),
					};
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
					const nextState = withStatePreserved(state, { momentum: preserved });
					commit(nextState);
					const prevWindow = studyDayWindowMs(preserved.studyDay, practiceSettings.dayStartHour);
					const reportSnap = computeCurrentMomentum({
						activeChatId: resolvedChatId,
						todayIso: preserved.studyDay,
						nowMs: nowMs < prevWindow.startMs ? prevWindow.endMs : nowMs,
					});
					syncFocusReport(reportSnap, state.momentum);
					const returnedSnap = computeCurrentMomentum({
						activeChatId: resolvedChatId,
						todayIso: hasExplicitToday ? todayKey : undefined,
						nowMs,
					});
					ctx.events.emit("momentum-updated", returnedSnap);
					return returnedSnap;
				}

				// Stale-day rollover (prev.studyDay < todayKey): finalize prior day into dailyHistory first!
				const didRollover = Boolean(prev && prev.studyDay < todayKey);
				const baseMomentum: MomentumPersistedState = didRollover
					? finalizeStaleMomentumDay(prev!, todayKey, practiceSettings.dayStartHour)
					: {
							studyDay: todayKey,
							...(typeof prev?.resetAtMs === "number" && prev.resetAtMs > 0
								? { resetAtMs: prev.resetAtMs }
								: {}),
							...(typeof prev?.dayStartReadinessPct === "number" &&
							Number.isFinite(prev.dayStartReadinessPct)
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
							...(prev?.seenBootIds && prev.seenBootIds.length > 0
								? { seenBootIds: [...prev.seenBootIds] }
								: {}),
							...(prev?.todayRollup !== undefined ? { todayRollup: { ...prev.todayRollup } } : {}),
							...(prev?.dailyHistory && prev.dailyHistory.length > 0
								? { dailyHistory: prev.dailyHistory.map((h) => ({ ...h })) }
								: {}),
							...(prev?.soundEnabled !== undefined ? { soundEnabled: prev.soundEnabled } : {}),
							...(prev?.pillHidden === true ? { pillHidden: true } : {}),
							...(prev?.dailyMinutesBudget !== undefined
								? { dailyMinutesBudget: prev.dailyMinutesBudget }
								: {}),
						};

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

				const validateIntervalBatch = (
					rawList: unknown,
					fieldLabel: string,
					minLen: number,
				): MomentumAwayInterval[] => {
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
						if (
							typeof entry.startMs !== "number" ||
							!Number.isFinite(entry.startMs) ||
							entry.startMs <= 0
						) {
							throw new Error(`Érvénytelen ${fieldLabel} startMs időbélyeg.`);
						}
						if (
							typeof entry.endMs !== "number" ||
							!Number.isFinite(entry.endMs) ||
							entry.endMs <= entry.startMs
						) {
							throw new Error(`Érvénytelen ${fieldLabel} endMs időbélyeg.`);
						}
						out.push({ startMs: entry.startMs, endMs: entry.endMs });
					}
					return out;
				};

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

				const nextState = withStatePreserved(state, { momentum: nextMomentum });
				commit(nextState);
				if (batchIdToRemember !== null) {
					rememberBatchId(batchIdToRemember);
				}
				syncFocusReport(snap, state.momentum);
				ctx.events.emit("momentum-updated", snap);
				return snap;
			}),
		),
	);

	unregisters.push(
		ctx.handle("save-course", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				const name = validateCourseName(input.name);
				const color = validateHexColor(input.color);
				if (!isValidCalendarDate(input.examDate)) {
					throw new Error("Érvénytelen vizsgadátum (valós YYYY-MM-DD szükséges).");
				}
				const dailyTarget =
					input.dailyTarget === undefined ? DEFAULT_DAILY_TARGET : validateDailyTarget(input.dailyTarget);

				const nowIso = new Date().toISOString();
				const existingId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : null;
				const hasCourseNotesInput = "courseNotes" in input;
				const parsedCourseNotes = hasCourseNotesInput ? validateCourseNotes(input.courseNotes) : undefined;
				const hasLinkedPathInput = "linkedPathId" in input;
				const parsedLinkedPathId = hasLinkedPathInput ? validateLinkedPathId(input.linkedPathId) : undefined;
				const hasAliasesInput = "subjectAliases" in input && input.subjectAliases !== undefined;
				const parsedAliases = hasAliasesInput ? validateSubjectAliases(input.subjectAliases) : undefined;

				if (parsedLinkedPathId) {
					const conflict = state.courses.find(
						(c) => c.id !== existingId && c.linkedPathId === parsedLinkedPathId,
					);
					if (conflict) {
						throw new Error(
							`Ez a Learning Path már össze van kapcsolva a(z) „${conflict.name}” tantárggyal.`,
						);
					}
				}

				let nextCourses: Course[];
				if (existingId) {
					const idx = state.courses.findIndex((c) => c.id === existingId);
					if (idx === -1) {
						throw new Error(`Nem található tantárgy: "${existingId}".`);
					}
					const prev = state.courses[idx]!;
					const bufferDays =
						input.bufferDays === undefined ? prev.bufferDays : validateBufferDays(input.bufferDays);
					const nextCourseNotes = hasCourseNotesInput ? parsedCourseNotes : prev.courseNotes;
					const nextLinkedPathId = hasLinkedPathInput ? parsedLinkedPathId : prev.linkedPathId;
					const nextAliases = hasAliasesInput ? parsedAliases : prev.subjectAliases;
					const updated: Course = {
						...prev,
						name,
						color,
						examDate: input.examDate,
						bufferDays,
						dailyTarget,
						updatedAt: nowIso,
					};
					if (nextCourseNotes !== undefined) {
						updated.courseNotes = nextCourseNotes;
					} else {
						delete updated.courseNotes;
					}
					if (nextLinkedPathId !== undefined) {
						updated.linkedPathId = nextLinkedPathId;
					} else {
						delete updated.linkedPathId;
					}
					if (nextAliases && nextAliases.length > 0) {
						updated.subjectAliases = nextAliases;
					} else {
						delete updated.subjectAliases;
					}
					nextCourses = [...state.courses];
					nextCourses[idx] = updated;
				} else {
					if (state.courses.length >= MAX_COURSES) {
						throw new Error(`Elérted a maximális tantárgyszámot (${MAX_COURSES}).`);
					}
					const bufferDays =
						input.bufferDays === undefined
							? computeDefaultBufferDays(diffCalendarDays(todayIso, input.examDate))
							: validateBufferDays(input.bufferDays);
					const created: Course = {
						id: `course_${randomUUID()}`,
						name,
						color,
						examDate: input.examDate,
						bufferDays,
						dailyTarget,
						...(parsedCourseNotes !== undefined ? { courseNotes: parsedCourseNotes } : {}),
						...(parsedLinkedPathId !== undefined ? { linkedPathId: parsedLinkedPathId } : {}),
						...(parsedAliases && parsedAliases.length > 0 ? { subjectAliases: parsedAliases } : {}),
						createdAt: nowIso,
						updatedAt: nowIso,
					};
					nextCourses = [...state.courses, created];
				}

				const nextState = withStatePreserved(state, { courses: nextCourses });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("delete-course", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.id !== "string" || !input.id.trim()) {
					throw new Error("Hiányzó tantárgy azonosító.");
				}
				const id = input.id.trim();
				if (!state.courses.some((c) => c.id === id)) {
					throw new Error(`Nem található tantárgy: "${id}".`);
				}
				const nextCourses = state.courses.filter((c) => c.id !== id);
				const nextTopics = state.topics.filter((t) => t.courseId !== id);
				const nextProposals =
					state.proposals !== undefined ? state.proposals.filter((p) => p.courseId !== id) : undefined;
				const validCourseIds = new Set(nextCourses.map((c) => c.id));
				const validTopicIds = new Set(nextTopics.map((t) => t.id));
				const prunedMocks =
					state.courseMockSessions !== undefined
						? (pruneCourseMockSessionsForValidRefs(state.courseMockSessions, validCourseIds, validTopicIds) ?? null)
						: undefined;
				const baseNext = withStatePreserved(state, {
					courses: nextCourses,
					topics: nextTopics,
					...(nextProposals !== undefined ? { proposals: nextProposals } : {}),
					...(prunedMocks !== undefined ? { courseMockSessions: prunedMocks } : {}),
				});
				const prunedOverlay = pruneRoadmapOverlay(baseNext.roadmapOverlay, collectCurrentValidTargetKeys(baseNext));
				const nextState =
					prunedOverlay !== undefined
						? withStatePreserved(baseNext, { revision: baseNext.revision, roadmapOverlay: prunedOverlay })
						: baseNext;
				commit(nextState);
				sourceStore.deleteCourseDirectories(id);
				const prunedQBank = pruneQuestionBankForDeletedCourse(qBankState, id);
				if (prunedQBank !== qBankState) {
					commitQuestionBank(prunedQBank);
				}
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("save-topic", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.courseId !== "string" || !input.courseId.trim()) {
					throw new Error("Hiányzó courseId.");
				}
				const courseId = input.courseId.trim();
				if (!state.courses.some((c) => c.id === courseId)) {
					throw new Error(`Nem létező tantárgy hivatkozás: "${courseId}".`);
				}

				const title = validateTopicTitle(input.title);
				const existingId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : null;
				const nowIso = new Date().toISOString();

				let nextTopics: Topic[];
				let seededMomentum: MomentumPersistedState | undefined;
				if (existingId) {
					const idx = state.topics.findIndex((t) => t.id === existingId);
					if (idx === -1) {
						throw new Error(`Nem található tétel: "${existingId}".`);
					}
					const prev = state.topics[idx]!;
					const status = input.status === undefined ? prev.status : validateTopicStatus(input.status);
					const confidence =
						input.confidence === undefined ? prev.confidence : validateConfidence(input.confidence);
					const notes = input.notes === undefined ? prev.notes : validateTopicNotes(input.notes);
					const order =
						input.order === undefined
							? prev.order
							: (() => {
									if (typeof input.order !== "number" || !Number.isInteger(input.order) || input.order < 0) {
										throw new Error("A tétel sorrendje nemnegatív egész szám legyen.");
									}
									return input.order;
								})();

					let lastReviewedAt = prev.lastReviewedAt;
					if (input.lastReviewedAt !== undefined) {
						if (input.lastReviewedAt === null || input.lastReviewedAt === "") {
							lastReviewedAt = null;
						} else if (isValidCalendarDate(input.lastReviewedAt)) {
							lastReviewedAt = input.lastReviewedAt;
						} else {
							throw new Error("Érvénytelen lastReviewedAt dátum.");
						}
					} else if (status !== prev.status && status !== "not_started") {
						lastReviewedAt = todayIso;
					}

					const linkedSessionIds =
						input.linkedSessionIds === undefined
							? prev.linkedSessionIds
							: validateIdArray(input.linkedSessionIds, "linkedSessionIds");
					const linkedNodeIds =
						input.linkedNodeIds === undefined
							? prev.linkedNodeIds
							: validateIdArray(input.linkedNodeIds, "linkedNodeIds");
					const sourceAnchors =
						input.sourceAnchors === undefined
							? prev.sourceAnchors
							: validateTopicSourceAnchors(input.sourceAnchors);

					const updated: Topic = {
						...prev,
						courseId,
						order,
						title,
						status,
						confidence,
						notes,
						lastReviewedAt,
						linkedSessionIds,
						linkedNodeIds,
						...(sourceAnchors !== undefined ? { sourceAnchors } : {}),
						updatedAt: nowIso,
					};
					const nowMs = Date.now();
					const hasExplicitToday = typeof input.todayIso === "string" && input.todayIso.trim().length > 0;
					const studyDayKey = hasExplicitToday
						? todayIso
						: getStudyDayKey(nowMs, resolvePracticeSettings(state).dayStartHour);
					seededMomentum = captureDayStartReadinessBeforeMutation(studyDayKey, nowMs);
					nextTopics = [...state.topics];
					nextTopics[idx] = updated;
				} else {
					if (state.topics.length >= MAX_TOPICS) {
						throw new Error(`Elérted a maximális tételszámot (${MAX_TOPICS}).`);
					}
					const courseTopics = state.topics.filter((t) => t.courseId === courseId);
					const maxOrder = courseTopics.reduce((acc, t) => Math.max(acc, t.order), -1);
					const order =
						input.order === undefined
							? maxOrder + 1
							: (() => {
									if (typeof input.order !== "number" || !Number.isInteger(input.order) || input.order < 0) {
										throw new Error("A tétel sorrendje nemnegatív egész szám legyen.");
									}
									return input.order;
								})();
					const status = input.status === undefined ? "not_started" : validateTopicStatus(input.status);
					const confidence = input.confidence === undefined ? 1 : validateConfidence(input.confidence);
					const notes = input.notes === undefined ? "" : validateTopicNotes(input.notes);
					let lastReviewedAt: string | null = null;
					if (input.lastReviewedAt !== undefined && input.lastReviewedAt !== null && input.lastReviewedAt !== "") {
						if (!isValidCalendarDate(input.lastReviewedAt)) {
							throw new Error("Érvénytelen lastReviewedAt dátum.");
						}
						lastReviewedAt = input.lastReviewedAt;
					} else if (status !== "not_started") {
						lastReviewedAt = todayIso;
					}
					const linkedSessionIds =
						input.linkedSessionIds === undefined
							? []
							: validateIdArray(input.linkedSessionIds, "linkedSessionIds");
					const linkedNodeIds =
						input.linkedNodeIds === undefined ? [] : validateIdArray(input.linkedNodeIds, "linkedNodeIds");
					const sourceAnchors =
						input.sourceAnchors === undefined ? undefined : validateTopicSourceAnchors(input.sourceAnchors);

					const created: Topic = {
						id: `topic_${randomUUID()}`,
						courseId,
						order,
						title,
						status,
						confidence,
						notes,
						lastReviewedAt,
						linkedSessionIds,
						linkedNodeIds,
						...(sourceAnchors !== undefined ? { sourceAnchors } : {}),
						createdAt: nowIso,
						updatedAt: nowIso,
					};
					nextTopics = [...state.topics, created];
				}

				const nextState = withStatePreserved(state, {
					topics: nextTopics,
					...(seededMomentum ? { momentum: seededMomentum } : {}),
				});
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("bulk-add-topics", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.courseId !== "string" || !input.courseId.trim()) {
					throw new Error("Hiányzó courseId.");
				}
				const courseId = input.courseId.trim();
				if (!state.courses.some((c) => c.id === courseId)) {
					throw new Error(`Nem létező tantárgy hivatkozás: "${courseId}".`);
				}
				const titles = parseBulkTopicLines(input.text as string);
				if (titles.length === 0) {
					throw new Error("Nem található egyetlen hozzáadható tétel sem a megadott szövegben.");
				}
				if (state.topics.length + titles.length > MAX_TOPICS) {
					throw new Error(
						`Túl sok tétel keletkezne (${state.topics.length + titles.length} > ${MAX_TOPICS}).`,
					);
				}

				const maxOrder = state.topics
					.filter((t) => t.courseId === courseId)
					.reduce((acc, t) => Math.max(acc, t.order), -1);
				const nowIso = new Date().toISOString();

				const created: Topic[] = titles.map((title, idx) => ({
					id: `topic_${randomUUID()}`,
					courseId,
					order: maxOrder + 1 + idx,
					title,
					status: "not_started",
					confidence: 1,
					notes: "",
					lastReviewedAt: null,
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: nowIso,
					updatedAt: nowIso,
				}));

				const nextState = withStatePreserved(state, { topics: [...state.topics, ...created] });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("bulk-add-topics-structured", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.courseId !== "string" || !input.courseId.trim()) {
					throw new Error("Hiányzó courseId.");
				}
				const courseId = input.courseId.trim();
				if (!state.courses.some((c) => c.id === courseId)) {
					throw new Error(`Nem létező tantárgy hivatkozás: "${courseId}".`);
				}
				if (!Array.isArray(input.items) || input.items.length === 0) {
					throw new Error("Legalább egy hozzáadható tétel szükséges.");
				}
				if (input.items.length > MAX_SYLLABUS_IMPORT_TOPICS) {
					throw new Error(`Egyszerre legfeljebb ${MAX_SYLLABUS_IMPORT_TOPICS} tétel menthető.`);
				}
				if (state.topics.length + input.items.length > MAX_TOPICS) {
					throw new Error(
						`Túl sok tétel keletkezne (${state.topics.length + input.items.length} > ${MAX_TOPICS}).`,
					);
				}

				const validatedItems: Array<{ title: string; notes: string }> = [];
				for (const item of input.items) {
					if (!isPlainObject(item)) {
						throw new Error("Minden importált tétel objektum kell legyen ({ title, notes? }).");
					}
					const title = validateTopicTitle(item.title);
					const notes = item.notes === undefined ? "" : validateTopicNotes(item.notes);
					validatedItems.push({ title, notes });
				}

				const maxOrder = state.topics
					.filter((t) => t.courseId === courseId)
					.reduce((acc, t) => Math.max(acc, t.order), -1);
				const nowIso = new Date().toISOString();

				const created: Topic[] = validatedItems.map((item, idx) => ({
					id: `topic_${randomUUID()}`,
					courseId,
					order: maxOrder + 1 + idx,
					title: item.title,
					status: "not_started",
					confidence: 1,
					notes: item.notes,
					lastReviewedAt: null,
					linkedSessionIds: [],
					linkedNodeIds: [],
					createdAt: nowIso,
					updatedAt: nowIso,
				}));

				const nextState = withStatePreserved(state, { topics: [...state.topics, ...created] });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("delete-topic", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.id !== "string" || !input.id.trim()) {
					throw new Error("Hiányzó tétel azonosító.");
				}
				const id = input.id.trim();
				if (!state.topics.some((t) => t.id === id)) {
					throw new Error(`Nem található tétel: "${id}".`);
				}
				const nextTopics = state.topics.filter((t) => t.id !== id);
				const nextProposals =
					state.proposals !== undefined ? state.proposals.filter((p) => p.topicId !== id) : undefined;
				const validCourseIds = new Set(state.courses.map((c) => c.id));
				const validTopicIds = new Set(nextTopics.map((t) => t.id));
				const prunedMocks =
					state.courseMockSessions !== undefined
						? (pruneCourseMockSessionsForValidRefs(state.courseMockSessions, validCourseIds, validTopicIds) ?? null)
						: undefined;
				const baseNext = withStatePreserved(state, {
					topics: nextTopics,
					...(nextProposals !== undefined ? { proposals: nextProposals } : {}),
					...(prunedMocks !== undefined ? { courseMockSessions: prunedMocks } : {}),
				});
				const prunedOverlay = pruneRoadmapOverlay(baseNext.roadmapOverlay, collectCurrentValidTargetKeys(baseNext));
				const nextState =
					prunedOverlay !== undefined
						? withStatePreserved(baseNext, { revision: baseNext.revision, roadmapOverlay: prunedOverlay })
						: baseNext;
				commit(nextState);
				const prunedQBank = pruneQuestionBankForDeletedTopic(qBankState, id);
				if (prunedQBank !== qBankState) {
					commitQuestionBank(prunedQBank);
				}
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("prepare-session-launch", (rawInput): PrepareSessionLaunchResult => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			const todayIso = resolveTodayIso(input.todayIso);
			if (typeof input.topicId !== "string" || !input.topicId.trim()) {
				throw new Error("Hiányzó topicId.");
			}
			const kind = input.kind;
			if (kind !== "teach" && kind !== "practice") {
				throw new Error('Érvénytelen munkamenet típus (elvárt: "teach" vagy "practice").');
			}
			const topicId = input.topicId.trim();
			const topic = state.topics.find((t) => t.id === topicId);
			if (!topic) {
				throw new Error(`Nem található tétel: "${topicId}".`);
			}
			const course = state.courses.find((c) => c.id === topic.courseId);
			if (!course) {
				throw new Error(`Nem található tantárgy: "${topic.courseId}".`);
			}

			const metrics = calculateCourseMetrics(
				course,
				state.topics.filter((t) => t.courseId === course.id),
				todayIso,
			);
			const title = buildSessionTitle(course.name, topic.title);
			const { sessions, sessionMap, propositionMap, propIdsByChatId } = buildGraphIndexes(ctx);
			const dashboard = buildInternalDashboardContext({
				state,
				todayIso,
				sessions,
				sessionMap,
				metricsByCourse: { [course.id]: metrics },
				getSession: (id) => ctx.learning.getSession(id),
				digestCache,
				externalSync,
				questions: qBankState.questions,
			});
			let prompt: string;
			if (kind === "teach") {
				const examFocus = buildExamFocusLookup(state, qBankState, dashboard)(targetKeyOf({ kind: "topic", topicId }), course.id);
				prompt = buildStudyPrompt(course, topic, metrics, examFocus);
			} else {
				const topicMistakes = collectTopicSavedMistakes(
					dashboard.contextsByKey.get(targetKeyOf({ kind: "topic", topicId })),
				);
				prompt = buildPracticePrompt(course, topic, metrics, topicMistakes);
			}
			const propIds = new Set<string>();
			for (const id of topic.linkedNodeIds) {
				if (propositionMap.has(id)) propIds.add(id);
			}
			for (const chatId of topic.linkedSessionIds) {
				const derived = propIdsByChatId.get(chatId);
				if (derived) {
					for (const id of derived) propIds.add(id);
				}
			}

			const propositions: GraphContextPick[] = [...propIds]
				.slice(0, MAX_GRAPH_CONTEXT_PICKS)
				.map((id) => {
					const node = propositionMap.get(id)!;
					return { id: node.id, name: node.name, statement: node.statement };
				});

			return {
				topicId: topic.id,
				courseId: course.id,
				kind,
				title,
				prompt,
				propositions,
			};
		}),
	);

	unregisters.push(
		ctx.handle("link-topic-session", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.topicId !== "string" || !input.topicId.trim()) {
					throw new Error("Hiányzó topicId.");
				}
				if (typeof input.chatId !== "string" || !input.chatId.trim() || input.chatId.trim().length > 200) {
					throw new Error("Érvénytelen chatId.");
				}
				const topicId = input.topicId.trim();
				const chatId = input.chatId.trim();
				const idx = state.topics.findIndex((t) => t.id === topicId);
				if (idx === -1) {
					throw new Error(`Nem található tétel: "${topicId}".`);
				}
				const prev = state.topics[idx]!;
				const aiSettings = resolveAiSettings(state);
				const linkedSessionIds = prev.linkedSessionIds.includes(chatId)
					? prev.linkedSessionIds
					: [...prev.linkedSessionIds, chatId];

				const shouldAutoStart = aiSettings.autoStatusOnLaunch && prev.status === "not_started";
				const updated: Topic = {
					...prev,
					linkedSessionIds,
					status: shouldAutoStart ? "in_progress" : prev.status,
					lastReviewedAt: shouldAutoStart ? todayIso : prev.lastReviewedAt,
					updatedAt: new Date().toISOString(),
				};

				const nextTopics = [...state.topics];
				nextTopics[idx] = updated;
				const nextState = withStatePreserved(state, { topics: nextTopics });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("list-ai-models", async (): Promise<ListAiModelsResult> => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const catalog = await ctx.inference.catalog();
			const aiSettings = resolveAiSettings(state);
			const models = listSelectableModels(catalog);
			let effectiveDefault: { provider: string; id: string; label: string } | null = null;
			try {
				const resolved = resolveExtractorModel(catalog, { ...aiSettings, extractorModel: null });
				effectiveDefault = {
					provider: resolved.model.provider,
					id: resolved.model.id,
					label: resolved.label,
				};
			} catch {
				effectiveDefault = null;
			}
			return { aiSettings, models, effectiveDefault };
		}),
	);

	unregisters.push(
		ctx.handle("save-ai-settings", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				const current = resolveAiSettings(state);

				let extractorModel = current.extractorModel;
				if (input.extractorModel !== undefined) {
					if (input.extractorModel === null) {
						extractorModel = null;
					} else {
						const ref = validateModelRef(input.extractorModel);
						if (ref.provider === CLAUDE_CODE_PROVIDER) {
							throw new Error("A claude-code szolgáltató nem választható a tematika-kinyeréshez.");
						}
						extractorModel = ref;
					}
				}

				let autoStatusOnLaunch = current.autoStatusOnLaunch;
				if (input.autoStatusOnLaunch !== undefined) {
					if (typeof input.autoStatusOnLaunch !== "boolean") {
						throw new Error("Az autoStatusOnLaunch logikai érték kell legyen.");
					}
					autoStatusOnLaunch = input.autoStatusOnLaunch;
				}

				const nextAiSettings: ExamPlannerAiSettings = {
					extractorModel,
					autoStatusOnLaunch,
				};
				const nextState = withStatePreserved(state, { aiSettings: nextAiSettings });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("extract-syllabus-topics", async (rawInput) => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			if (typeof input.courseId !== "string" || !input.courseId.trim()) {
				throw new Error("Hiányzó courseId.");
			}
			const courseId = input.courseId.trim();
			const course = state.courses.find((c) => c.id === courseId);
			if (!course) {
				throw new Error(`Nem létező tantárgy: "${courseId}".`);
			}
			if (typeof input.rawText !== "string") {
				throw new Error("A tematika szöveg (rawText) hiányzik.");
			}
			const sourceName = typeof input.sourceName === "string" ? input.sourceName : null;

			return await extractSyllabusTopics(
				{
					inference: ctx.inference,
					aiSettings: resolveAiSettings(state),
					signal: ctx.signal,
				},
				{
					courseId: course.id,
					courseName: course.name,
					rawText: input.rawText,
					sourceName,
				},
			);
		}),
	);

	unregisters.push(
		ctx.handle("get-progress-proposal", (rawInput): GetProgressProposalResult => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			if (typeof input.proposalId !== "string" || !input.proposalId.trim()) {
				throw new Error("Hiányzó proposalId.");
			}
			const proposalId = input.proposalId.trim();
			const proposal = (state.proposals ?? []).find((p) => p.id === proposalId) ?? null;
			if (!proposal) {
				return { proposal: null, topicExists: false, currentTopic: null, courseColor: null };
			}
			const currentTopic = state.topics.find((t) => t.id === proposal.topicId) ?? null;
			const course = state.courses.find((c) => c.id === proposal.courseId) ?? null;
			return {
				proposal,
				topicExists: currentTopic !== null,
				currentTopic,
				courseColor: course?.color ?? null,
			};
		}),
	);

	unregisters.push(
		ctx.handle("apply-progress-proposal", (rawInput): Promise<ApplyProgressProposalResult> =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.proposalId !== "string" || !input.proposalId.trim()) {
					throw new Error("Hiányzó proposalId.");
				}
				const proposalId = input.proposalId.trim();
				const proposals = state.proposals ?? [];
				const propIdx = proposals.findIndex((p) => p.id === proposalId);
				if (propIdx === -1) {
					throw new Error(`Nem található javaslat: "${proposalId}".`);
				}
				const proposal = proposals[propIdx]!;

				// 1. Idempotens no-op, ha már alkalmazva lett (0 dupla noteAppend, 0 új mentés)
				if (proposal.status === "applied") {
					return {
						snapshot: snapshotFor(todayIso),
						proposal,
						idempotentNoOp: true,
					};
				}

				// 2. Elvetett javaslat nem alkalmazható
				if (proposal.status === "dismissed") {
					throw new Error("Ez a javaslat már elvetett (dismissed), ezért nem alkalmazható.");
				}

				// 3. Pending: teljes validáció (beleértve validateTopicNotes <= MAX_TOPIC_NOTES_LEN) a státuszátmenet ELŐTT!
				const topicIdx = state.topics.findIndex((t) => t.id === proposal.topicId);
				if (topicIdx === -1) {
					throw new Error("A javaslathoz tartozó tétel már nem létezik.");
				}
				const prevTopic = state.topics[topicIdx]!;

				const targetStatus =
					input.status !== undefined ? validateTopicStatus(input.status) : proposal.proposedStatus;
				const targetConfidence =
					input.confidence !== undefined ? validateConfidence(input.confidence) : proposal.proposedConfidence;
				const rawNoteAppend =
					input.noteAppend !== undefined
						? validateProposalNoteAppend(input.noteAppend)
						: proposal.noteAppend;
				const linkCurrentSession =
					input.linkCurrentSession !== undefined
						? Boolean(input.linkCurrentSession)
						: proposal.linkCurrentSession;

				const mergedNotes = mergeTopicNotes(prevTopic.notes, rawNoteAppend);
				// Túlcsordulásnál itt dob, 0 írás, a proposal marad pending!
				validateTopicNotes(mergedNotes);

				const isCourseMockChat = Boolean(state.courseMockSessions?.[proposal.chatId]);
				const linkedSessionIds =
					linkCurrentSession && !isCourseMockChat && !prevTopic.linkedSessionIds.includes(proposal.chatId)
						? [...prevTopic.linkedSessionIds, proposal.chatId]
						: prevTopic.linkedSessionIds;

				const nowIso = new Date().toISOString();
				const updatedTopic: Topic = {
					...prevTopic,
					status: targetStatus,
					confidence: targetConfidence,
					notes: mergedNotes,
					lastReviewedAt: targetStatus !== "not_started" ? todayIso : prevTopic.lastReviewedAt,
					linkedSessionIds,
					updatedAt: nowIso,
				};

				const updatedProposal: TopicProgressProposal = {
					...proposal,
					status: "applied",
					appliedStatus: targetStatus,
					appliedConfidence: targetConfidence,
					updatedAt: nowIso,
				};

				// 4. Atomikus mentés
				const nowMs = Date.now();
				const hasExplicitToday = typeof input.todayIso === "string" && input.todayIso.trim().length > 0;
				const studyDayKey = hasExplicitToday
					? todayIso
					: getStudyDayKey(nowMs, resolvePracticeSettings(state).dayStartHour);
				const seededMomentum = captureDayStartReadinessBeforeMutation(studyDayKey, nowMs);

				const nextTopics = [...state.topics];
				nextTopics[topicIdx] = updatedTopic;
				const nextProposals = [...proposals];
				nextProposals[propIdx] = updatedProposal;

				const nextState = withStatePreserved(state, {
					topics: nextTopics,
					proposals: pruneProposals(nextProposals),
					...(seededMomentum ? { momentum: seededMomentum } : {}),
				});
				commit(nextState);

				return {
					snapshot: snapshotFor(todayIso),
					proposal: updatedProposal,
					idempotentNoOp: false,
				};
			}),
		),
	);

	unregisters.push(
		ctx.handle("dismiss-progress-proposal", (rawInput): Promise<DismissProgressProposalResult> =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.proposalId !== "string" || !input.proposalId.trim()) {
					throw new Error("Hiányzó proposalId.");
				}
				const proposalId = input.proposalId.trim();
				const proposals = state.proposals ?? [];
				const propIdx = proposals.findIndex((p) => p.id === proposalId);
				if (propIdx === -1) {
					throw new Error(`Nem található javaslat: "${proposalId}".`);
				}
				const proposal = proposals[propIdx]!;
				if (proposal.status === "applied") {
					throw new Error("A már jóváhagyott javaslat nem vethető el.");
				}
				if (proposal.status === "dismissed") {
					return {
						snapshot: snapshotFor(todayIso),
						proposal,
					};
				}

				const updatedProposal: TopicProgressProposal = {
					...proposal,
					status: "dismissed",
					updatedAt: new Date().toISOString(),
				};
				const nextProposals = [...proposals];
				nextProposals[propIdx] = updatedProposal;
				const nextState = withStatePreserved(state, {
					proposals: pruneProposals(nextProposals),
				});
				commit(nextState);

				return {
					snapshot: snapshotFor(todayIso),
					proposal: updatedProposal,
				};
			}),
		),
	);

	unregisters.push(
		ctx.handle("set-path-config", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.pathId !== "string" || !input.pathId.trim() || input.pathId.trim().length > 128) {
					throw new Error("Érvénytelen pathId.");
				}
				const pathId = input.pathId.trim();
				const existingMap = state.pathConfigs ?? {};
				const prev = existingMap[pathId];
				if (!prev && Object.keys(existingMap).length >= MAX_PATH_CONFIGS) {
					throw new Error(`Elérted a maximális Learning Path konfigurációszámot (${MAX_PATH_CONFIGS}).`);
				}

				const examDate =
					input.examDate === undefined
						? (prev?.examDate ?? null)
						: input.examDate === null || input.examDate === ""
							? null
							: input.examDate;
				const bufferDays =
					input.bufferDays === undefined
						? (prev?.bufferDays ?? resolveDefaultBufferDaysForExamDate(typeof examDate === "string" ? examDate : null, todayIso))
						: input.bufferDays;
				const dailyTarget =
					input.dailyTarget === undefined ? (prev?.dailyTarget ?? DEFAULT_DAILY_TARGET) : input.dailyTarget;
				const hidden = input.hidden === undefined ? (prev?.hidden ?? false) : input.hidden;
				const color = input.color === undefined ? prev?.color : input.color;

				const validated = validatePathOverlayConfig({
					examDate,
					bufferDays,
					dailyTarget,
					hidden,
					...(color !== undefined ? { color } : {}),
				});

				const nextPathConfigs: Record<string, PathOverlayConfig> = {
					...existingMap,
					[pathId]: validated,
				};
				const nextState = withStatePreserved(state, { pathConfigs: nextPathConfigs });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("save-practice-settings", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				const current = resolvePracticeSettings(state);
				const validated = validatePracticeSettings({
					dailyPracticeCap: input.dailyPracticeCap ?? current.dailyPracticeCap,
					targetRetention: input.targetRetention ?? current.targetRetention,
					dayStartHour: input.dayStartHour ?? current.dayStartHour,
				});
				const nextState = withStatePreserved(state, { practiceSettings: validated });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("link-path-node-session", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.pathId !== "string" || !input.pathId.trim() || input.pathId.trim().length > 128) {
					throw new Error("Érvénytelen pathId.");
				}
				if (typeof input.nodeId !== "string" || !input.nodeId.trim() || input.nodeId.trim().length > 128) {
					throw new Error("Érvénytelen nodeId.");
				}
				if (typeof input.chatId !== "string" || !input.chatId.trim() || input.chatId.trim().length > 200) {
					throw new Error("Érvénytelen chatId.");
				}
				const pathId = input.pathId.trim();
				const nodeId = input.nodeId.trim();
				const chatId = input.chatId.trim();
				const key = targetKeyOf({ kind: "path-node", pathId, nodeId });

				const existingMap = state.externalSessionLinks ?? {};
				if (!(key in existingMap) && Object.keys(existingMap).length >= MAX_EXTERNAL_LINK_KEYS) {
					throw new Error(`Elérted a maximális csomópont-hivatkozási korlátot (${MAX_EXTERNAL_LINK_KEYS}).`);
				}
				const prevList = existingMap[key] ?? [];
				const nextList = prevList.includes(chatId)
					? prevList
					: [...prevList, chatId].slice(-MAX_EXTERNAL_SESSION_LINKS_PER_KEY);

				const nextLinks: Record<string, string[]> = {
					...existingMap,
					[key]: nextList,
				};
				const nextState = withStatePreserved(state, { externalSessionLinks: nextLinks });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("prepare-smart-practice-launch", (rawInput): PrepareSmartPracticeLaunchResult => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			const todayIso = resolveTodayIso(input.todayIso);
			const sessionKind = input.sessionKind;
			if (sessionKind !== "practice" && sessionKind !== "teach") {
				throw new Error('Érvénytelen sessionKind (elvárt: "practice" vagy "teach").');
			}
			const rawTarget = input.target;
			if (!isPlainObject(rawTarget)) {
				throw new Error("Hiányzó vagy érvénytelen target objektum.");
			}
			let target: PracticeTarget;
			if (rawTarget.kind === "topic") {
				if (typeof rawTarget.topicId !== "string" || !rawTarget.topicId.trim()) {
					throw new Error("Hiányzó target.topicId.");
				}
				target = { kind: "topic", topicId: rawTarget.topicId.trim() };
			} else if (rawTarget.kind === "path-node") {
				if (typeof rawTarget.pathId !== "string" || !rawTarget.pathId.trim()) {
					throw new Error("Hiányzó target.pathId.");
				}
				if (typeof rawTarget.nodeId !== "string" || !rawTarget.nodeId.trim()) {
					throw new Error("Hiányzó target.nodeId.");
				}
				target = { kind: "path-node", pathId: rawTarget.pathId.trim(), nodeId: rawTarget.nodeId.trim() };
			} else {
				throw new Error('Érvénytelen target.kind (elvárt: "topic" vagy "path-node").');
			}

			const { sessions, sessionMap, propositionMap, propIdsByChatId } = buildGraphIndexes(ctx);
			const metricsByCourse: Record<string, CourseMetrics> = {};
			for (const course of state.courses) {
				metricsByCourse[course.id] = calculateCourseMetrics(
					course,
					state.topics.filter((t) => t.courseId === course.id),
					todayIso,
				);
			}

			const targetKey = targetKeyOf(target);
			const containerId =
				target.kind === "topic"
					? (state.topics.find((t) => t.id === target.topicId)?.courseId ?? "")
					: target.pathId;
			const matchingQuestions =
				sessionKind === "practice"
					? qBankState.questions.filter((q) => q.targetKey === targetKey)
					: [];
			const containerStyleProfile =
				sessionKind === "practice" && containerId
					? (qBankState.styleProfileByContainer[containerId] ?? null)
					: null;
			const rotatedSamples =
				sessionKind === "practice" && matchingQuestions.length > 0
					? selectRotatedReferenceSamples(matchingQuestions, questionUsageStore.load().entries, MAX_LAUNCH_SAMPLES)
					: undefined;

			const launchResult = prepareSmartPracticeLaunch({
				state,
				todayIso,
				sessions,
				sessionMap,
				metricsByCourse,
				getSession: (id) => ctx.learning.getSession(id),
				digestCache,
				externalSync,
				target,
				sessionKind,
				propositionMap,
				propIdsByChatId,
				questions: qBankState.questions,
				styleProfileByContainer: qBankState.styleProfileByContainer,
				referenceQuestions: rotatedSamples,
				containerStyleProfile,
			});

			if (sessionKind === "practice" && rotatedSamples && rotatedSamples.length > 0) {
				const { includedIds } = formatExamReferenceSamplesWithIds(rotatedSamples, containerStyleProfile);
				if (includedIds.length > 0) {
					questionUsageStore.recordServed(includedIds);
				}
			}

			return launchResult;
		}),
	);

	unregisters.push(
		ctx.handle("get-course-mock-metadata", (rawInput): CourseMockMetadataResult => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			const todayIso = resolveTodayIso(input.todayIso);
			if (typeof input.courseId !== "string" || !input.courseId.trim()) {
				throw new Error("Hiányzó courseId.");
			}
			const courseId = input.courseId.trim();
			const { sessions, sessionMap } = buildGraphIndexes(ctx);
			const metricsByCourse: Record<string, CourseMetrics> = {};
			for (const course of state.courses) {
				metricsByCourse[course.id] = calculateCourseMetrics(
					course,
					state.topics.filter((t) => t.courseId === course.id),
					todayIso,
				);
			}
			const dashboard = buildInternalDashboardContext({
				state,
				todayIso,
				sessions,
				sessionMap,
				metricsByCourse,
				getSession: (id) => ctx.learning.getSession(id),
				digestCache,
				externalSync,
				questions: qBankState.questions,
			});
			return buildCourseMockMetadata({
				state,
				courseId,
				dashboard,
				todayIso,
				questions: qBankState.questions,
				styleProfileByContainer: qBankState.styleProfileByContainer,
			});
		}),
	);

	unregisters.push(
		ctx.handle("prepare-course-mock-launch", (rawInput): PrepareCourseMockLaunchResult => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			const todayIso = resolveTodayIso(input.todayIso);
			if (typeof input.courseId !== "string" || !input.courseId.trim()) {
				throw new Error("Hiányzó courseId.");
			}
			const courseId = input.courseId.trim();
			let topicIds: string[] | undefined;
			if (input.topicIds !== undefined) {
				if (!Array.isArray(input.topicIds) || input.topicIds.some((id) => typeof id !== "string")) {
					throw new Error("A topicIds mező szöveges azonosítók tömbje kell legyen.");
				}
				topicIds = input.topicIds as string[];
			}
			let questionCount: CourseMockQuestionCount | undefined;
			if (input.questionCount !== undefined) {
				if (input.questionCount !== 5 && input.questionCount !== 8 && input.questionCount !== 12) {
					throw new Error("Érvénytelen kérdésszám (elvárt: 5, 8 vagy 12).");
				}
				questionCount = input.questionCount;
			}
			let mode: CourseMockMode | undefined;
			if (input.mode !== undefined) {
				if (input.mode !== "learner" && input.mode !== "strict") {
					throw new Error('Érvénytelen főpróba mód (elvárt: "learner" vagy "strict").');
				}
				mode = input.mode;
			}
			let mistakeWindow: CourseMockMistakeWindow | undefined;
			if (input.mistakeWindow !== undefined) {
				if (
					input.mistakeWindow !== "active_14d" &&
					input.mistakeWindow !== "active_only" &&
					input.mistakeWindow !== "off"
				) {
					throw new Error('Érvénytelen mistakeWindow (elvárt: "active_14d", "active_only" vagy "off").');
				}
				mistakeWindow = input.mistakeWindow;
			}
			const recordUsage = input.recordUsage !== false;

			const { sessions, sessionMap, propositionMap, propIdsByChatId } = buildGraphIndexes(ctx);
			const metricsByCourse: Record<string, CourseMetrics> = {};
			for (const course of state.courses) {
				metricsByCourse[course.id] = calculateCourseMetrics(
					course,
					state.topics.filter((t) => t.courseId === course.id),
					todayIso,
				);
			}

			return prepareCourseMockPracticeLaunch({
				state,
				todayIso,
				sessions,
				sessionMap,
				metricsByCourse,
				getSession: (id) => ctx.learning.getSession(id),
				digestCache,
				externalSync,
				questions: qBankState.questions,
				courseId,
				topicIds,
				questionCount,
				mode,
				mistakeWindow,
				recordUsage,
				propositionMap,
				propIdsByChatId,
				styleProfileByContainer: qBankState.styleProfileByContainer,
				questionUsageMap: questionUsageStore.load().entries,
				onServedQuestionIds: (ids) => {
					if (recordUsage && ids.length > 0) {
						questionUsageStore.recordServed(ids);
					}
				},
			});
		}),
	);

	unregisters.push(
		ctx.handle("link-course-mock-session", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.courseId !== "string" || !input.courseId.trim()) {
					throw new Error("Hiányzó courseId.");
				}
				const courseId = input.courseId.trim();
				if (!state.courses.some((c) => c.id === courseId)) {
					throw new Error(`Nem található tantárgy: "${courseId}".`);
				}
				if (typeof input.chatId !== "string" || !input.chatId.trim() || input.chatId.trim().length > 200) {
					throw new Error("Érvénytelen chatId.");
				}
				const chatId = input.chatId.trim();
				if (isForbiddenKey(chatId)) {
					throw new Error("Tiltott chatId kulcs.");
				}
				if (!Array.isArray(input.topicIds) || input.topicIds.some((id) => typeof id !== "string")) {
					throw new Error("A topicIds mező szöveges tétel-azonosítók tömbje kell legyen.");
				}
				const validCourseTopicIds = new Set(
					state.topics.filter((t) => t.courseId === courseId).map((t) => t.id),
				);
				const dedupedTopicIds: string[] = [];
				const seenTopicIds = new Set<string>();
				for (const rawTid of input.topicIds as string[]) {
					const tid = rawTid.trim();
					if (!tid || !validCourseTopicIds.has(tid)) {
						throw new Error(`Érvénytelen vagy más tantárgyhoz tartozó tétel: "${rawTid}".`);
					}
					if (!seenTopicIds.has(tid)) {
						seenTopicIds.add(tid);
						dedupedTopicIds.push(tid);
					}
				}
				if (dedupedTopicIds.length === 0) {
					throw new Error("Legalább 1 érvényes tételt meg kell adni a topicIds listában.");
				}
				if (input.mode !== "learner" && input.mode !== "strict") {
					throw new Error('Érvénytelen mode (elvárt: "learner" vagy "strict").');
				}
				if (input.questionCount !== 5 && input.questionCount !== 8 && input.questionCount !== 12) {
					throw new Error("Érvénytelen questionCount (elvárt: 5, 8 vagy 12).");
				}
				if (
					input.mistakeWindow !== "active_14d" &&
					input.mistakeWindow !== "active_only" &&
					input.mistakeWindow !== "off"
				) {
					throw new Error('Érvénytelen mistakeWindow (elvárt: "active_14d", "active_only" vagy "off").');
				}

				const link: CourseMockSessionLink = {
					chatId,
					courseId,
					topicIds: dedupedTopicIds,
					mode: input.mode,
					questionCount: input.questionCount,
					mistakeWindow: input.mistakeWindow,
					createdAt: new Date().toISOString(),
				};
				const merged: Record<string, CourseMockSessionLink> = {
					...(state.courseMockSessions ?? {}),
					[chatId]: link,
				};
				const pruned = pruneCourseMockSessions(merged, MAX_COURSE_MOCK_SESSIONS);
				const nextState = withStatePreserved(state, { courseMockSessions: pruned ?? null });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("export-backup", (): ExportBackupResult => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const backup: ExamPlannerBackupPayload = {
				format: BACKUP_FORMAT,
				version: EXAM_PLANNER_STATE_VERSION,
				exportedAt: new Date().toISOString(),
				courses: state.courses,
				topics: state.topics,
				...(state.pathConfigs !== undefined ? { pathConfigs: state.pathConfigs } : {}),
				...(state.externalSessionLinks !== undefined
					? { externalSessionLinks: state.externalSessionLinks }
					: {}),
				...(state.practiceSettings !== undefined ? { practiceSettings: state.practiceSettings } : {}),
			};
			return {
				backup,
				json: JSON.stringify(backup, null, "\t") + "\n",
			};
		}),
	);

	unregisters.push(
		ctx.handle("import-backup", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				const mode = input.mode;
				if (mode !== "replace" && mode !== "merge") {
					throw new Error('Érvénytelen import mód (elvárt: "replace" vagy "merge").');
				}
				if (typeof input.rawJson !== "string") {
					throw new Error("Hiányzó rawJson backup tartalom.");
				}

				const payload = validateBackupPayload(input.rawJson);

				let nextCourses: Course[];
				let nextTopics: Topic[];
				let nextPathConfigs: Record<string, PathOverlayConfig> | undefined;
				let nextExternalLinks: Record<string, string[]> | undefined;
				let nextPracticeSettings = payload.practiceSettings ?? state.practiceSettings;

				if (mode === "replace") {
					nextCourses = payload.courses;
					nextTopics = payload.topics;
					nextPathConfigs = payload.pathConfigs ?? state.pathConfigs;
					nextExternalLinks = payload.externalSessionLinks ?? state.externalSessionLinks;
				} else {
					const courseMap = new Map<string, Course>();
					for (const c of state.courses) courseMap.set(c.id, c);
					for (const c of payload.courses) courseMap.set(c.id, c);

					const topicMap = new Map<string, Topic>();
					for (const t of state.topics) topicMap.set(t.id, t);
					for (const t of payload.topics) topicMap.set(t.id, t);

					nextCourses = [...courseMap.values()];
					nextTopics = [...topicMap.values()];

					if (nextCourses.length > MAX_COURSES) {
						throw new Error(
							`Az összevont tantárgyszám meghaladja a plafont (${nextCourses.length} > ${MAX_COURSES}).`,
						);
					}
					if (nextTopics.length > MAX_TOPICS) {
						throw new Error(
							`Az összevont tételszám meghaladja a plafont (${nextTopics.length} > ${MAX_TOPICS}).`,
						);
					}
					// BLOCKER-1: összevont linkedPathId egyediség és hivatkozási épség ellenőrzése commit() előtt!
					validateCoursesAndTopics(nextCourses, nextTopics, { allowOversizedNotes: true });

					if (state.pathConfigs !== undefined || payload.pathConfigs !== undefined) {
						const mergedPaths: Record<string, PathOverlayConfig> = {
							...(state.pathConfigs ?? {}),
							...(payload.pathConfigs ?? {}),
						};
						if (Object.keys(mergedPaths).length > MAX_PATH_CONFIGS) {
							throw new Error(`Az összevont pathConfigs meghaladja a plafont (${MAX_PATH_CONFIGS}).`);
						}
						nextPathConfigs = mergedPaths;
					}

					if (state.externalSessionLinks !== undefined || payload.externalSessionLinks !== undefined) {
						const mergedLinks: Record<string, string[]> = { ...(state.externalSessionLinks ?? {}) };
						for (const [key, ids] of Object.entries(payload.externalSessionLinks ?? {})) {
							const seen = new Set<string>(mergedLinks[key] ?? []);
							for (const id of ids) seen.add(id);
							mergedLinks[key] = [...seen].slice(-MAX_EXTERNAL_SESSION_LINKS_PER_KEY);
						}
						if (Object.keys(mergedLinks).length > MAX_EXTERNAL_LINK_KEYS) {
							throw new Error(`Az összevont externalSessionLinks meghaladja a plafont (${MAX_EXTERNAL_LINK_KEYS}).`);
						}
						nextExternalLinks = mergedLinks;
					}
				}

				// Megőrzi aiSettings/pathConfigs/externalSessionLinks/practiceSettings-t, és kiszűri az árva proposalokat!
				const validCourseIds = new Set(nextCourses.map((c) => c.id));
				const validTopicIds = new Set(nextTopics.map((t) => t.id));
				const filteredProposals =
					state.proposals !== undefined
						? state.proposals.filter((p) => validCourseIds.has(p.courseId) && validTopicIds.has(p.topicId))
						: undefined;
				const prunedMocks =
					state.courseMockSessions !== undefined
						? (pruneCourseMockSessionsForValidRefs(state.courseMockSessions, validCourseIds, validTopicIds) ?? null)
						: undefined;

				const baseNext = withStatePreserved(state, {
					courses: nextCourses,
					topics: nextTopics,
					...(filteredProposals !== undefined ? { proposals: filteredProposals } : {}),
					...(prunedMocks !== undefined ? { courseMockSessions: prunedMocks } : {}),
					...(nextPathConfigs !== undefined ? { pathConfigs: nextPathConfigs } : {}),
					...(nextExternalLinks !== undefined ? { externalSessionLinks: nextExternalLinks } : {}),
					...(nextPracticeSettings !== undefined ? { practiceSettings: nextPracticeSettings } : {}),
				});
				const prunedOverlay =
					mode === "replace" && baseNext.roadmapOverlay
						? pruneRoadmapOverlay(baseNext.roadmapOverlay, collectCurrentValidTargetKeys(baseNext))
						: undefined;
				const nextState =
					prunedOverlay !== undefined
						? withStatePreserved(baseNext, { revision: baseNext.revision, roadmapOverlay: prunedOverlay })
						: baseNext;
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	// --- v4.0 Karcsú AI Stratéga RPC-k (single-flight + baseRevision CAS + 0 perzisztált preview) ---
	unregisters.push(
		ctx.handle("generate-strategy-plan", async (rawInput): Promise<StrategyPlanPreview> => {
			if (strategyInFlight) {
				throw new Error("Már folyamatban van egy AI Stratéga elemzés. Várd meg, míg befejeződik.");
			}
			strategyInFlight = true;
			try {
				syncFromDiskIfChanged({ strictOnInvalid: false });
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				const baseRevision = state.revision;
				const practiceSettings = resolvePracticeSettings(state);
				const { sessions, sessionMap } = buildGraphIndexes(ctx);
				const metricsByCourse: Record<string, CourseMetrics> = {};
				for (const course of state.courses) {
					metricsByCourse[course.id] = calculateCourseMetrics(
						course,
						state.topics.filter((t) => t.courseId === course.id),
						todayIso,
					);
				}

				const dashInternal = buildInternalDashboardContext({
					state,
					todayIso,
					sessions,
					sessionMap,
					metricsByCourse,
					getSession: (id) => ctx.learning.getSession(id),
					digestCache,
					externalSync,
					questions: qBankState.questions,
				});
				const telemetrySnap = telemetryCache.getSnapshot(
					sessions,
					dashInternal.relevantChatIds,
					(id) => ctx.learning.getSession(id),
					todayIso,
					practiceSettings.dayStartHour,
				);
				const { exams, calibration, validTargetKeys, topicMetaByKey } = buildRoadmapInputsFromDashboard({
					state,
					todayIso,
					dashInternal,
					telemetryEntries: telemetrySnap.entries,
				});
				const baseRoadmap = simulateMultiExamRoadmap({
					todayIso,
					exams,
					calibration,
					dailyPracticeCap: practiceSettings.dailyPracticeCap,
					totalDueTodayCount: dashInternal.snapshot.totalDuePracticeCount,
					appliedOverlay: state.roadmapOverlay ?? null,
					hydratingTelemetry: telemetrySnap.hydrating,
				});

				return await generateStrategyPlan(
					{
						inference: ctx.inference,
						aiSettings: resolveAiSettings(state),
						signal: ctx.signal,
					},
					{
						baseRevision,
						roadmap: baseRoadmap,
						validTargetKeys,
						topicMetaByKey,
						simulateWithWeights: (weights) => {
							const withWeights = buildRoadmapInputsFromDashboard({
								state,
								todayIso,
								dashInternal,
								telemetryEntries: telemetrySnap.entries,
								effortWeightsOverride: weights,
							});
							return simulateMultiExamRoadmap({
								todayIso,
								exams: withWeights.exams,
								calibration: withWeights.calibration,
								dailyPracticeCap: practiceSettings.dailyPracticeCap,
								totalDueTodayCount: dashInternal.snapshot.totalDuePracticeCount,
								appliedOverlay: state.roadmapOverlay ?? null,
							});
						},
					},
				);
			} finally {
				strategyInFlight = false;
			}
		}),
	);

	unregisters.push(
		ctx.handle("apply-strategy-plan", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.baseRevision !== "number" || !Number.isInteger(input.baseRevision)) {
					throw new Error("Hiányzó vagy érvénytelen baseRevision.");
				}
				if (state.revision !== input.baseRevision) {
					throw new Error("A terv közben módosult, kérj új előnézetet.");
				}
				if (!isPlainObject(input.effortWeights)) {
					throw new Error("Az effortWeights mező objektum kell legyen.");
				}
				const summaryHu = typeof input.summaryHu === "string" ? input.summaryHu.trim() : "";
				if (!summaryHu) {
					throw new Error("Hiányzó stratégiai összefoglaló (summaryHu).");
				}
				const triageAdvice =
					input.triageAdvice === null || input.triageAdvice === undefined
						? null
						: typeof input.triageAdvice === "string" && input.triageAdvice.trim()
							? input.triageAdvice.trim()
							: null;

				// Újra-validálás az aktuális topics + syncedPaths ellen és [0.5..3.0] kerekítés
				const validKeys = collectCurrentValidTargetKeys(state);
				const mergedWeights: Record<string, number> = {};
				if (state.roadmapOverlay) {
					for (const [k, w] of Object.entries(state.roadmapOverlay.effortWeights)) {
						if (validKeys.has(k)) mergedWeights[k] = roundEffortWeight(w);
					}
				}
				for (const [rawKey, rawVal] of Object.entries(input.effortWeights)) {
					const k = rawKey.trim();
					if (!k || !validKeys.has(k)) continue;
					if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) continue;
					mergedWeights[k] = roundEffortWeight(rawVal);
				}

				const overlay: RoadmapOverlayState = validateRoadmapOverlay({
					appliedAt: new Date().toISOString(),
					summaryHu,
					triageAdvice,
					effortWeights: mergedWeights,
					...(state.roadmapOverlay?.dismissedTriggerKey
						? { dismissedTriggerKey: state.roadmapOverlay.dismissedTriggerKey }
						: {}),
				});

				const nextState = withStatePreserved(state, { roadmapOverlay: overlay });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("reset-strategy-overlay", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				const nextState = withStatePreserved(state, { roadmapOverlay: null });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("dismiss-strategy-trigger", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.triggerKey !== "string" || !input.triggerKey.trim()) {
					throw new Error("Hiányzó triggerKey.");
				}
				const prev = state.roadmapOverlay;
				const overlay = validateRoadmapOverlay({
					appliedAt: prev?.appliedAt ?? new Date().toISOString(),
					summaryHu: prev?.summaryHu ?? "",
					triageAdvice: prev?.triageAdvice ?? null,
					effortWeights: prev?.effortWeights ?? {},
					dismissedTriggerKey: input.triggerKey.trim(),
				});
				const nextState = withStatePreserved(state, { roadmapOverlay: overlay });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	// --- v4.1 Karcsú Vizsgakérdés-Bank RPC-k (külön question-bank.json tároló, 0 ai_variant!) ---
	unregisters.push(
		ctx.handle("get-question-bank", (rawInput): GetQuestionBankResult => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			if (typeof input.containerId !== "string" || !input.containerId.trim()) {
				throw new Error("Hiányzó containerId.");
			}
			const containerId = input.containerId.trim();
			const questions = qBankState.questions.filter((q) => q.containerId === containerId);
			return {
				containerId,
				questions,
				styleProfile: qBankState.styleProfileByContainer[containerId] ?? "",
			};
		}),
	);

	unregisters.push(
		ctx.handle("extract-exam-questions", async (rawInput) => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			if (typeof input.containerId !== "string" || !input.containerId.trim()) {
				throw new Error("Hiányzó containerId.");
			}
			if (typeof input.rawText !== "string") {
				throw new Error("Hiányzó vizsgasor szöveg (rawText).");
			}
			const containerId = input.containerId.trim();
			const sourceName = typeof input.sourceName === "string" ? input.sourceName : null;

			let containerName = "";
			const targets: Array<{ targetKey: string; title: string }> = [];
			const course = state.courses.find((c) => c.id === containerId);
			if (course) {
				containerName = course.name;
				for (const t of state.topics.filter((item) => item.courseId === course.id).sort((a, b) => a.order - b.order)) {
					targets.push({ targetKey: targetKeyOf({ kind: "topic", topicId: t.id }), title: t.title });
				}
			} else {
				const lp = externalSync.readLearningPaths().paths.find((p) => p.id === containerId);
				if (!lp) {
					throw new Error(`Nem található tantárgy vagy Learning Path: "${containerId}".`);
				}
				containerName = lp.title;
				for (const mod of lp.modules) {
					for (const node of mod.nodes) {
						targets.push({ targetKey: targetKeyOf({ kind: "path-node", pathId: lp.id, nodeId: node.id }), title: node.title });
					}
				}
			}

			return await extractExamQuestions(
				{
					inference: ctx.inference,
					aiSettings: resolveAiSettings(state),
					signal: ctx.signal,
				},
				{
					containerId,
					containerName,
					rawText: input.rawText,
					sourceName,
					targets,
				},
			);
		}),
	);

	unregisters.push(
		ctx.handle("save-exam-questions", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (
					typeof input.containerId !== "string" ||
					!input.containerId.trim() ||
					input.containerId.trim().length > 128 ||
					isForbiddenKey(input.containerId.trim())
				) {
					throw new Error("Hiányzó vagy érvénytelen containerId.");
				}
				const containerId = input.containerId.trim();
				if (!Array.isArray(input.items) || input.items.length === 0) {
					throw new Error("Legalább egy mentendő vizsgakérdés szükséges.");
				}
				const existingCount = qBankState.questions.filter((q) => q.containerId === containerId).length;
				if (existingCount + input.items.length > MAX_QUESTIONS_PER_CONTAINER) {
					throw new Error(
						`Egy tantárgyhoz legfeljebb ${MAX_QUESTIONS_PER_CONTAINER} vizsgakérdés tárolható.`,
					);
				}

				const validKeys = collectCurrentValidTargetKeys(state);
				const nowIso = new Date().toISOString();
				const sourceName =
					typeof input.sourceName === "string" && input.sourceName.trim() ? input.sourceName.trim() : null;

				const created: ExamQuestionItem[] = input.items.map((raw) => {
					if (!isPlainObject(raw)) {
						throw new Error("Minden mentendő kérdés objektum kell legyen.");
					}
					const rawTargetKey =
						typeof raw.targetKey === "string" && raw.targetKey.trim() && validKeys.has(raw.targetKey.trim())
							? raw.targetKey.trim()
							: null;
					return validateQuestionItem({
						id: `q_${randomUUID()}`,
						containerId,
						targetKey: rawTargetKey,
						text: raw.text,
						questionType: raw.questionType ?? "egyéb",
						difficulty: raw.difficulty ?? "medium",
						sourceName: raw.sourceName ?? sourceName,
						...(raw.imageRef !== undefined ? { imageRef: raw.imageRef } : {}),
						createdAt: nowIso,
					});
				});

				const nextProfiles = { ...qBankState.styleProfileByContainer };
				if (typeof input.styleProfile === "string" && input.styleProfile.trim()) {
					nextProfiles[containerId] = input.styleProfile.trim().slice(0, MAX_STYLE_PROFILE_LEN);
				}

				const nextQBank: QuestionBankState = {
					version: 1,
					revision: qBankState.revision + 1,
					questions: [...qBankState.questions, ...created],
					styleProfileByContainer: nextProfiles,
				};
				commitQuestionBank(nextQBank);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("update-style-profile", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (
					typeof input.containerId !== "string" ||
					!input.containerId.trim() ||
					input.containerId.trim().length > 128 ||
					isForbiddenKey(input.containerId.trim())
				) {
					throw new Error("Hiányzó vagy érvénytelen containerId.");
				}
				if (typeof input.styleProfile !== "string") {
					throw new Error("A vizsgastílus profil szöveg kell legyen.");
				}
				const containerId = input.containerId.trim();
				const trimmed = input.styleProfile.trim();
				if (trimmed.length > MAX_STYLE_PROFILE_LEN) {
					throw new Error(`A vizsgastílus profil legfeljebb ${MAX_STYLE_PROFILE_LEN} karakter lehet.`);
				}
				const nextProfiles = { ...qBankState.styleProfileByContainer };
				if (trimmed) {
					nextProfiles[containerId] = trimmed;
				} else {
					delete nextProfiles[containerId];
				}
				commitQuestionBank({
					version: 1,
					revision: qBankState.revision + 1,
					questions: qBankState.questions,
					styleProfileByContainer: nextProfiles,
				});
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("delete-exam-question", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.questionId !== "string" || !input.questionId.trim()) {
					throw new Error("Hiányzó questionId.");
				}
				const qId = input.questionId.trim();
				const nextQuestions = qBankState.questions.filter((q) => q.id !== qId);
				if (nextQuestions.length === qBankState.questions.length) {
					throw new Error(`Nem található vizsgakérdés: "${qId}".`);
				}
				commitQuestionBank({
					...qBankState,
					revision: qBankState.revision + 1,
					questions: nextQuestions,
				});
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("export-question-bank", (): ExportQuestionBankResult => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const payload = {
				format: QUESTION_BANK_BACKUP_FORMAT,
				version: 1,
				exportedAt: new Date().toISOString(),
				questions: qBankState.questions,
				styleProfileByContainer: qBankState.styleProfileByContainer,
			};
			return {
				json: JSON.stringify(payload, null, "\t") + "\n",
				count: qBankState.questions.length,
			};
		}),
	);

	unregisters.push(
		ctx.handle("import-question-bank", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				const mode = input.mode;
				if (mode !== "replace" && mode !== "merge") {
					throw new Error('Érvénytelen import mód (elvárt: "replace" vagy "merge").');
				}
				if (typeof input.rawJson !== "string") {
					throw new Error("Hiányzó rawJson kérdésbank tartalom.");
				}
				const imported = validateQuestionBankBackupPayload(input.rawJson);
				if (imported.recoveryWarning && !qBankRecoveryWarning) {
					qBankRecoveryWarning = imported.recoveryWarning;
				}
				let nextQuestions: ExamQuestionItem[];
				let nextProfiles: Record<string, string>;
				if (mode === "replace") {
					nextQuestions = imported.questions;
					nextProfiles = imported.styleProfileByContainer;
				} else {
					const byId = new Map<string, ExamQuestionItem>();
					for (const q of qBankState.questions) byId.set(q.id, q);
					for (const q of imported.questions) byId.set(q.id, q);
					nextQuestions = [...byId.values()];
					nextProfiles = {
						...qBankState.styleProfileByContainer,
						...imported.styleProfileByContainer,
					};
				}
				commitQuestionBank({
					version: 1,
					revision: qBankState.revision + 1,
					questions: nextQuestions,
					styleProfileByContainer: nextProfiles,
				});
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("dismiss-recovery-warning", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				stateRecoveryWarning = null;
				qBankRecoveryWarning = null;
				ctx.events.emit("state-changed", { revision: state.revision });
				return snapshotFor(todayIso);
			}),
		),
	);

	// --- Fázis 3: Kanonikus forrás-tárolás & Heading/Oldal Index RPC-k ---
	unregisters.push(
		ctx.handle("save-course-source", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.courseId !== "string" || !input.courseId.trim()) {
					throw new Error("Hiányzó courseId.");
				}
				const courseId = input.courseId.trim();
				const courseIdx = state.courses.findIndex((c) => c.id === courseId);
				if (courseIdx === -1) {
					throw new Error(`Nem található tantárgy: "${courseId}".`);
				}
				const course = state.courses[courseIdx]!;
				const existingSources = course.sources ?? [];
				const explicitSourceId =
					typeof input.sourceId === "string" && input.sourceId.trim() ? input.sourceId.trim() : undefined;
				const isUpdate = explicitSourceId ? existingSources.some((s) => s.id === explicitSourceId) : false;
				if (!isUpdate && existingSources.length >= MAX_SOURCES_PER_COURSE) {
					throw new Error(`Egy tantárgyhoz legfeljebb ${MAX_SOURCES_PER_COURSE} forrás csatolható.`);
				}
				if (input.kind !== "md" && input.kind !== "pdf") {
					throw new Error('Érvénytelen forrástípus (elvárt: "md" vagy "pdf").');
				}
				const title = typeof input.title === "string" ? input.title : "";

				let savedRef: CourseSourceRef;
				if (input.kind === "md") {
					let mdText: string;
					if (typeof input.text === "string") {
						mdText = input.text;
					} else if (typeof input.dataBase64 === "string") {
						mdText = decodeBase64Strict(input.dataBase64, MAX_SOURCE_RAW_BYTES, "Markdown forrás").toString("utf8");
					} else {
						throw new Error("Markdown forráshoz text vagy dataBase64 tartalom szükséges.");
					}
					savedRef = sourceStore.saveMarkdownSource(courseId, {
						...(explicitSourceId ? { sourceId: explicitSourceId } : {}),
						title,
						text: mdText,
					});
				} else {
					const pdfBuffer =
						typeof input.dataBase64 === "string" && input.dataBase64.trim()
							? decodeBase64Strict(input.dataBase64, MAX_SOURCE_RAW_BYTES, "PDF forrás")
							: undefined;
					const markdown = typeof input.markdown === "string" ? input.markdown : undefined;
					savedRef = sourceStore.savePdfSource(courseId, {
						...(explicitSourceId ? { sourceId: explicitSourceId } : {}),
						title,
						...(pdfBuffer !== undefined ? { pdfBuffer } : {}),
						...(markdown !== undefined ? { markdown } : {}),
					});
				}

				const nextSources = isUpdate
					? existingSources.map((s) => (s.id === savedRef.id ? savedRef : s))
					: [...existingSources, savedRef];
				const nextCourses = [...state.courses];
				nextCourses[courseIdx] = {
					...course,
					sources: nextSources,
					updatedAt: new Date().toISOString(),
				};
				const nextState = withStatePreserved(state, { courses: nextCourses });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("save-course-source-index", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.courseId !== "string" || !input.courseId.trim()) {
					throw new Error("Hiányzó courseId.");
				}
				if (typeof input.sourceId !== "string" || !input.sourceId.trim()) {
					throw new Error("Hiányzó sourceId.");
				}
				if (typeof input.markdown !== "string") {
					throw new Error("Hiányzó markdown tartalom az indexeléshez.");
				}
				const courseId = input.courseId.trim();
				const sourceId = input.sourceId.trim();
				const courseIdx = state.courses.findIndex((c) => c.id === courseId);
				if (courseIdx === -1) {
					throw new Error(`Nem található tantárgy: "${courseId}".`);
				}
				const course = state.courses[courseIdx]!;
				const existingSources = course.sources ?? [];
				const srcIdx = existingSources.findIndex((s) => s.id === sourceId);
				if (srcIdx === -1) {
					throw new Error(`Nem található forrás: "${sourceId}".`);
				}

				const updatedRef = sourceStore.saveSourceIndex(courseId, existingSources[srcIdx]!, input.markdown);
				const nextSources = [...existingSources];
				nextSources[srcIdx] = updatedRef;
				const nextCourses = [...state.courses];
				nextCourses[courseIdx] = {
					...course,
					sources: nextSources,
					updatedAt: new Date().toISOString(),
				};
				const nextState = withStatePreserved(state, { courses: nextCourses });
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("delete-course-source", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				if (typeof input.courseId !== "string" || !input.courseId.trim()) {
					throw new Error("Hiányzó courseId.");
				}
				if (typeof input.sourceId !== "string" || !input.sourceId.trim()) {
					throw new Error("Hiányzó sourceId.");
				}
				const courseId = input.courseId.trim();
				const sourceId = input.sourceId.trim();
				const courseIdx = state.courses.findIndex((c) => c.id === courseId);
				if (courseIdx === -1) {
					throw new Error(`Nem található tantárgy: "${courseId}".`);
				}
				const course = state.courses[courseIdx]!;
				const existingSources = course.sources ?? [];
				const targetSource = existingSources.find((s) => s.id === sourceId);
				if (!targetSource) {
					throw new Error(`Nem található forrás: "${sourceId}".`);
				}

				const nextSources = existingSources.filter((s) => s.id !== sourceId);
				const nextCourse: Course = { ...course, updatedAt: new Date().toISOString() };
				if (nextSources.length > 0) {
					nextCourse.sources = nextSources;
				} else {
					delete nextCourse.sources;
				}
				const nextCourses = [...state.courses];
				nextCourses[courseIdx] = nextCourse;

				// Törölt forrásra mutató tétel sourceAnchors elemek tisztítása
				const nowIso = new Date().toISOString();
				const nextTopics = state.topics.map((t) => {
					if (t.courseId !== courseId || !t.sourceAnchors || !t.sourceAnchors.some((a) => a.sourceId === sourceId)) {
						return t;
					}
					const kept = t.sourceAnchors.filter((a) => a.sourceId !== sourceId);
					const updatedTopic: Topic = { ...t, updatedAt: nowIso };
					if (kept.length > 0) {
						updatedTopic.sourceAnchors = kept;
					} else {
						delete updatedTopic.sourceAnchors;
					}
					return updatedTopic;
				});

				const nextState = withStatePreserved(state, { courses: nextCourses, topics: nextTopics });
				commit(nextState);
				sourceStore.deleteSourceFiles(courseId, targetSource);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("read-course-source-raw", (rawInput): ReadCourseSourceRawResult => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			if (typeof input.courseId !== "string" || !input.courseId.trim()) {
				throw new Error("Hiányzó courseId.");
			}
			if (typeof input.sourceId !== "string" || !input.sourceId.trim()) {
				throw new Error("Hiányzó sourceId.");
			}
			const courseId = input.courseId.trim();
			const sourceId = input.sourceId.trim();
			const course = state.courses.find((c) => c.id === courseId);
			if (!course) {
				throw new Error(`Nem található tantárgy: "${courseId}".`);
			}
			const source = (course.sources ?? []).find((s) => s.id === sourceId);
			if (!source) {
				throw new Error(`Nem található forrás: "${sourceId}".`);
			}
			const loadedRaw = sourceStore.readRawSource(courseId, source, MAX_RAW_SOURCE_READ_BYTES);
			if (!loadedRaw) {
				throw new Error(`A forrásfájl nem található a lemezen: "${source.title}".`);
			}
			return {
				sourceId: source.id,
				filename: loadedRaw.filename,
				mimeType: loadedRaw.mimeType,
				dataBase64: loadedRaw.buffer.toString("base64"),
				byteLength: loadedRaw.buffer.length,
			};
		}),
	);

	// --- Fázis 3: Chunkolt ExamBundle v1 ZIP import & bounded export + asset batch olvasó ---
	unregisters.push(
		ctx.handle("bundle-import-begin", (rawInput) => {
			const input = asInputObject(rawInput);
			return bundleService.beginImport({
				totalBytes: input.totalBytes as number,
				sha256: input.sha256 as string,
				mode: input.mode as "merge" | "replace",
			});
		}),
	);

	unregisters.push(
		ctx.handle("bundle-import-chunk", (rawInput) => {
			const input = asInputObject(rawInput);
			return bundleService.appendImportChunk({
				uploadId: input.uploadId as string,
				seq: input.seq as number,
				base64: input.base64 as string,
			});
		}),
	);

	unregisters.push(
		ctx.handle("bundle-import-abort", (rawInput) => {
			const input = asInputObject(rawInput);
			if (typeof input.uploadId !== "string" || !input.uploadId.trim()) {
				throw new Error("Hiányzó uploadId.");
			}
			return bundleService.abortImport(input.uploadId.trim());
		}),
	);

	unregisters.push(
		ctx.handle("bundle-import-commit", (rawInput): Promise<BundleImportCommitResult> =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				if (typeof input.uploadId !== "string" || !input.uploadId.trim()) {
					throw new Error("Hiányzó uploadId.");
				}
				const todayIso = resolveTodayIso(input.todayIso);
				const commitResult = bundleService.commitUpload(input.uploadId.trim());
				const applied = bundleService.applyImportedBundle({
					commitResult,
					state,
					qBankState,
					todayIso,
					collectValidTargetKeys: collectCurrentValidTargetKeys,
				});
				commit(applied.nextState);
				if (applied.qBankChanged) {
					commitQuestionBank(applied.nextQBankState);
				}
				return applied.result;
			}),
		),
	);

	unregisters.push(
		ctx.handle("bundle-export-begin", (rawInput): BundleExportBeginResult => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			if (typeof input.courseId !== "string" || !input.courseId.trim()) {
				throw new Error("Hiányzó courseId.");
			}
			const courseId = input.courseId.trim();
			const course = state.courses.find((c) => c.id === courseId);
			if (!course) {
				throw new Error(`Nem található tantárgy: "${courseId}".`);
			}
			const includeSources = input.includeSources === undefined ? true : Boolean(input.includeSources);
			const includeAssets = input.includeAssets === undefined ? true : Boolean(input.includeAssets);
			const courseTopics = state.topics.filter((t) => t.courseId === courseId);
			const courseQuestions = qBankState.questions.filter((q) => q.containerId === courseId);
			const styleProfile = qBankState.styleProfileByContainer[courseId];

			return bundleService.beginExport({
				course,
				topics: courseTopics,
				questions: courseQuestions,
				...(styleProfile ? { styleProfile } : {}),
				includeSources,
				includeAssets,
			});
		}),
	);

	unregisters.push(
		ctx.handle("bundle-export-chunk", (rawInput): BundleExportChunkResult => {
			const input = asInputObject(rawInput);
			if (typeof input.exportId !== "string" || !input.exportId.trim()) {
				throw new Error("Hiányzó exportId.");
			}
			return bundleService.readExportChunk({
				exportId: input.exportId.trim(),
				seq: input.seq as number,
			});
		}),
	);

	unregisters.push(
		ctx.handle("read-course-assets-batch", (rawInput): ReadCourseAssetsBatchResult => {
			syncFromDiskIfChanged({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			if (typeof input.courseId !== "string" || !input.courseId.trim()) {
				throw new Error("Hiányzó courseId.");
			}
			const courseId = input.courseId.trim();
			const course = state.courses.find((c) => c.id === courseId);
			if (!course) {
				throw new Error(`Nem található tantárgy: "${courseId}".`);
			}
			if (!Array.isArray(input.assetRefs) || input.assetRefs.some((r) => typeof r !== "string")) {
				throw new Error("Az assetRefs mező karakterlánc-tömb kell legyen.");
			}
			const requestedRefs = input.assetRefs as string[];
			const metadataByRef = new Map<string, AssetCardMetadata>();
			if (requestedRefs.length > 0 && requestedRefs.length <= MAX_ASSET_BATCH_ITEMS) {
				const questionsByRef = new Map<string, ExamQuestionItem[]>();
				for (const q of qBankState.questions) {
					if (q.containerId === courseId && q.imageRef) {
						let list = questionsByRef.get(q.imageRef);
						if (!list) {
							list = [];
							questionsByRef.set(q.imageRef, list);
						}
						list.push(q);
					}
				}
				const courseIndexedSources: IndexedSourceContent[] = [];
				for (const srcRef of course.sources ?? []) {
					if (!srcRef.indexed) continue;
					try {
						const loadedSrc = sourceStore.loadIndexedSource(courseId, srcRef);
						if (loadedSrc) {
							courseIndexedSources.push({
								index: loadedSrc.index,
								rawText: loadedSrc.rawText,
								title: srcRef.title,
							});
						}
					} catch {
						// sérült/hiányzó forrásindex nem blokkolhatja az ábra-átadást
					}
				}
				const seenRefs = new Set<string>();
				for (const ref of requestedRefs) {
					if (!ref.startsWith(`${courseId}/`) || seenRefs.has(ref)) continue;
					seenRefs.add(ref);
					metadataByRef.set(
						ref,
						buildAssetCardMetadata(ref, questionsByRef.get(ref) ?? [], courseIndexedSources),
					);
				}
			}
			return sourceStore.readCourseAssetsBatch(courseId, requestedRefs, metadataByRef);
		}),
	);

	return () => {
		ctx.signal.removeEventListener("abort", clearMomentumTimer);
		clearMomentumTimer();
		for (const unregister of unregisters) {
			unregister();
		}
		bundleService.dispose();
		digestCache.dispose();
		telemetryCache.dispose();
	};
}
