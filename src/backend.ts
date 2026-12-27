import { randomUUID } from "node:crypto";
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
	MomentumSessionCache,
	createFsFocusReportAdapter,
	createFsSoundReader,
	createMomentumEngine,
	loadTodayMomentumSessions,
} from "./momentum-engine.ts";
import { computeMomentumSnapshot, getStudyDayKey } from "./momentum.ts";
import {
	buildColdCheckLaunchPrompt,
	buildPracticePrompt,
	buildSessionTitle,
	buildStudyPrompt,
	buildTodayFocus,
	calculateCourseMetrics,
	collectOverBudgetNotes,
	diffCalendarDays,
	findCrossTopicOverlap,
	resolveTodayIso,
} from "./planner.ts";
import {
	PracticeDigestCache,
	classifyProblemDigest,
	extractChatPracticeDigests,
	hasUnresolvedFailDigest,
	type PracticeProblemDigest,
} from "./practice-extractor.ts";
import {
	MAX_LAUNCH_SAMPLES,
	QuestionBankStore,
	buildPluginAssetUri,
	collectTopicImages,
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
	type TopicImageSummary,
} from "./question-bank.ts";
import { QuestionUsageStore } from "./question-usage.ts";
import { generateStrategyPlan, roundEffortWeight } from "./roadmap-strategist.ts";
import {
	SessionTelemetryCache,
	aggregateDailyActiveMinutes,
	computeCourseMinutesPerTEU,
	computeRemainingWorkTEU,
	computeTopicStuckness,
	computeUserPaceCalibration,
	hasRealTeachEngagement,
	unionChatActiveMinutes,
	type ChatTelemetryEntry,
} from "./session-telemetry.ts";
import {
	buildCourseMockMetadata,
	buildInternalDashboardContext,
	collectCourseSavedMistakes,
	collectRelevantChatIds,
	collectTopicSavedMistakes,
	getTargetExamFocus,
	isEngagedTeachSession,
	isNewMaterialCandidateTopic,
	prepareCourseMockPracticeLaunch,
	prepareSmartPracticeLaunch,
	resolveFreshAppliedProposalReason,
	targetKeyOf,
} from "./smart-practice.ts";
import type { PageQualityIssue } from "./pdf-quality.ts";
import {
	buildCompactPdfPreview,
	formatCompactPdfFigureIndex,
	type PdfFigureIndexSourceInput,
	type PdfSourceCompactPreview,
} from "./pdf-figure-index.ts";
import {
	MAX_VERIFY_CITATIONS_BATCH,
	verifyCitationsAgainstCourse,
	type CitationVerifyInputItem,
	type VerifySourceCitationsResponse,
} from "./pdf-verifier.ts";
import {
	HARD_SECTION_MAX_CHARS,
	readIndexedSection,
	searchSourceIndex,
} from "./source-index.ts";
import {
	SourceStore,
	SourceUploadManager,
	buildAssetCardMetadata,
	buildPluginPdfSourceUri,
	decodeBase64Strict,
	type AssetCardMetadata,
	type IndexedSourceContent,
} from "./source-store.ts";
import {
	VisionMergedSearchCache,
	mergeIndexedPdfWithVisionPages,
	readVisionPageCache,
	runVisionPageExtraction,
	upsertVisionPageCacheEntry,
	type VisionFigureEntry,
	type VisionPageEntry,
} from "./vision-page-cache.ts";
import {
	ExamPlannerStore,
	assertNoForbiddenKeys,
	isForbiddenKey,
	isPlainObject,
	resolveAiSettings,
	resolvePracticeSettings,
	validateModelRef,
	validatePlannerStateForSave,
	validateRoadmapOverlay,
	withStatePreserved,
} from "./store.ts";
import {
	StudyClipStore,
	buildClipSearchText,
	collectOrphanedImageIds,
	mergeAdjacentMarkdownBlocks,
	pruneStudyClipsForDeletedCourse,
	pruneStudyClipsForDeletedTopic,
	resolveMermaidBlocksFromSession,
	sanitizeClipAlt,
	sanitizeClipMarkdown,
	summarizeStudyClips,
	wrapMermaidFence,
} from "./study-clips.ts";
import {
	CLAUDE_CODE_PROVIDER,
	extractSyllabusTopics,
	listSelectableModels,
	resolveExtractorModel,
} from "./syllabus-extractor.ts";
import {
	BACKUP_FORMAT,
	COLD_CHECK_MIN_SEPARATION_MS,
	DEFAULT_DAILY_COLD_CHECK_CAP,
	EXAM_PLANNER_STATE_VERSION,
	MAX_ASSET_BATCH_ITEMS,
	MAX_EXTERNAL_LINK_KEYS,
	MAX_EXTERNAL_SESSION_LINKS_PER_KEY,
	MAX_GRAPH_CONTEXT_PICKS,
	MAX_PROPOSAL_CLAMPED_REASON_LEN,
	MAX_QUESTIONS_PER_CONTAINER,
	MAX_RAW_SOURCE_READ_BYTES,
	MAX_SOURCE_PDF_PAGES,
	MAX_SOURCE_RAW_BYTES,
	MAX_SOURCES_PER_COURSE,
	MAX_STUDY_CLIPS_PER_TOPIC,
	MAX_STUDY_CLIPS_TOTAL,
	MAX_CLIP_BLOCKS,
	MAX_CLIP_IMAGES_PER_CLIP,
	MAX_CLIP_TOTAL_CHARS,
	MAX_STYLE_PROFILE_LEN,
	QUESTION_BANK_BACKUP_FORMAT,
	STUDY_CLIPS_VERSION,
	type AdaptiveRoadmapSnapshot,
	type ApplyProgressProposalResult,
	type AvailableNodeSummary,
	type AvailableSessionSummary,
	type BundleExportBeginResult,
	type BundleExportChunkResult,
	type BundleImportCommitResult,
	type ColdCheckSessionLink,
	type ConfidenceLevel,
	type Course,
	type CourseLiveSummary,
	type CourseMetrics,
	type CourseMockMetadataResult,
	type CourseMockMistakeWindow,
	type CourseMockMode,
	type CourseMockQuestionCount,
	type CourseSourceRef,
	type DeleteStudyClipResult,
	type DismissProgressProposalResult,
	type ExamPlannerAiSettings,
	type ExamPlannerBackupPayload,
	type ExamPlannerState,
	type ExamQuestionItem,
	type ExportBackupResult,
	type ExportQuestionBankResult,
	type GetClipImageResult,
	type GetProgressProposalResult,
	type GetQuestionBankResult,
	type GetStudyClipsResult,
	type GraphContextPick,
	type ImportBackupResult,
	type ListAiModelsResult,
	type MomentumPersistedState,
	type MomentumSnapshot,
	type MoveStudyClipResult,
	type PlannerSnapshot,
	type PracticeTarget,
	type PrepareCourseMockLaunchResult,
	type PrepareSessionLaunchResult,
	type PrepareSmartPracticeLaunchResult,
	type QuestionBankState,
	type ReadCourseAssetsBatchResult,
	type ReadCourseSourceChunkResult,
	type ReadCourseSourceRawResult,
	type ReadMomentumSoundResult,
	type SourceUploadBeginResult,
	type SourceUploadChunkResult,
	type RecoveryWarning,
	type ResolveClipTargetResult,
	type ResolvedNodeRef,
	type ResolvedSessionRef,
	type RoadmapOverlayState,
	type SaveStudyClipResult,
	type SourceAnchor,
	type StrategyPlanPreview,
	type StudyClip,
	type StudyClipBlock,
	type StudyClipsState,
	type Topic,
	type TopicEnrichment,
	type TopicLiveSignals,
	type TopicProgressProposal,
	type TopicStatus,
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
	telemetryEntries: ReadonlyMap<
		string,
		Pick<ChatTelemetryEntry, "activeMinutes" | "minutesByDay" | "spansByDay" | "lastActiveDay">
	>;
	effortWeightsOverride?: Readonly<Record<string, number>>;
}): {
	exams: RoadmapExamInput[];
	calibration: ReturnType<typeof computeUserPaceCalibration>;
	validTargetKeys: Set<string>;
	topicMetaByKey: Map<string, { title: string; containerId?: string; containerName: string; containerColor?: string; notes?: string }>;
} {
	const { state, todayIso, dashInternal, telemetryEntries } = opts;
	const weights = opts.effortWeightsOverride ?? state.roadmapOverlay?.effortWeights ?? {};

	// 1. Collect all daily active minutes from telemetry cache (includes Cold Check & Course Mock active time)
	const dailyActiveMinutes = aggregateDailyActiveMinutes(telemetryEntries.values());

	// 2. Topic-level active minutes and completed topic minutes per container
	// (exclude Course Mock & Cold Check chats and cold-check-only topics so 7-10m Cold Checks never pollute minutesPerTEU)
	const excludedTeuChatIds = new Set<string>([
		...Object.keys(state.courseMockSessions ?? {}),
		...Object.keys(state.coldCheckSessions ?? {}),
	]);
	const activeMinutesByKey = new Map<string, number>();
	const completedMinutesByContainer = new Map<string, number[]>();
	const nonExpiredCompletedTopicMinutes: number[] = [];
	const understoodTopicIds = new Set(
		state.topics.filter((t) => t.status === "understood").map((t) => t.id),
	);
	for (const [key, ctx] of dashInternal.contextsByKey.entries()) {
		const linkedEntries: Array<
			Pick<ChatTelemetryEntry, "activeMinutes" | "minutesByDay" | "spansByDay">
		> = [];
		for (const sid of ctx.projection.linkedSessionIds) {
			if (excludedTeuChatIds.has(sid)) continue;
			const entry = telemetryEntries.get(sid);
			if (entry) linkedEntries.push(entry);
		}
		const sum = unionChatActiveMinutes(linkedEntries);
		activeMinutesByKey.set(key, sum);
		const isCompleted =
			ctx.projection.lifecycle === "practiced" ||
			(ctx.projection.target.kind === "topic" && understoodTopicIds.has(ctx.projection.target.topicId));
		const hasTeuEligibleBasis = (ctx.projection.fullPracticeCount ?? 0) > 0 || ctx.hasTeachActivity;
		if (isCompleted && hasTeuEligibleBasis && sum >= 5) {
			const cid = ctx.projection.containerId;
			let list = completedMinutesByContainer.get(cid);
			if (!list) {
				list = [];
				completedMinutesByContainer.set(cid, list);
			}
			list.push(sum);
			if (ctx.projection.daysUntilExam === null || ctx.projection.daysUntilExam >= 0) {
				nonExpiredCompletedTopicMinutes.push(sum);
			}
		}
	}

	const calibration = computeUserPaceCalibration({
		dailyActiveMinutes,
		completedTopicMinutes: nonExpiredCompletedTopicMinutes,
		todayIso,
	});

	const resolveCoursePace = (containerId: string): { minutesPerTEU: number; isEstimated: boolean } => {
		const raw = completedMinutesByContainer.get(containerId) ?? [];
		const valid = raw.filter((v) => Number.isFinite(v) && v >= 5 && v <= 480);
		return {
			minutesPerTEU: computeCourseMinutesPerTEU(valid),
			isEstimated: valid.length === 0,
		};
	};

	const validTargetKeys = new Set<string>();
	const topicMetaByKey = new Map<string, { title: string; containerId?: string; containerName: string; containerColor?: string; notes?: string }>();
	const exams: RoadmapExamInput[] = [];

	const makeTopicItem = (
		key: string,
		courseMinutesPerTEU: number,
		manualTopic?: Topic,
	): RoadmapTopicItem | null => {
		const detail = dashInternal.contextsByKey.get(key);
		if (!detail) return null;
		const p = detail.projection;
		validTargetKeys.add(key);
		topicMetaByKey.set(key, {
			title: p.title,
			containerId: p.containerId,
			containerName: p.containerName,
			containerColor: p.containerColor,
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
			minutesPerTEU: courseMinutesPerTEU,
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
		const coursePace = resolveCoursePace(course.id);
		const courseTopics = state.topics.filter((t) => t.courseId === course.id).sort((a, b) => a.order - b.order);
		const items: RoadmapTopicItem[] = [];
		for (const topic of courseTopics) {
			const item = makeTopicItem(targetKeyOf({ kind: "topic", topicId: topic.id }), coursePace.minutesPerTEU, topic);
			if (item) items.push(item);
		}
		for (const nodeKey of dashInternal.inheritedNodeKeysByCourseId.get(course.id) ?? []) {
			const item = makeTopicItem(nodeKey, coursePace.minutesPerTEU);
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
			minutesPerTEU: coursePace.minutesPerTEU,
			minutesPerTEUIsEstimated: coursePace.isEstimated,
		});
	}

	// Nem-rejtett, vizsgadátumos Learning Path-ok
	for (const sp of dashInternal.snapshot.syncedPaths) {
		if (sp.config.hidden) continue;
		const pathPace = resolveCoursePace(sp.id);
		const items: RoadmapTopicItem[] = [];
		for (const mod of sp.modules) {
			for (const node of mod.nodes) {
				const item = makeTopicItem(
					targetKeyOf({ kind: "path-node", pathId: sp.id, nodeId: node.id }),
					pathPace.minutesPerTEU,
				);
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
			minutesPerTEU: pathPace.minutesPerTEU,
			minutesPerTEUIsEstimated: pathPace.isEstimated,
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

function buildTopicImagesLookup(
	state: ExamPlannerState,
	bank: QuestionBankState,
	dashboard: ReturnType<typeof buildInternalDashboardContext>,
) {
	const courseById = new Map(state.courses.map((course) => [course.id, course]));
	const courseByPathId = new Map(
		state.courses.filter((course) => course.linkedPathId).map((course) => [course.linkedPathId, course]),
	);
	const questionsByContainer = new Map<string, ExamQuestionItem[]>();
	for (const question of bank.questions) {
		if (!question.imageRef) continue;
		const list = questionsByContainer.get(question.containerId) ?? [];
		list.push(question);
		questionsByContainer.set(question.containerId, list);
	}
	return (targetKey: string, containerId: string): TopicImageSummary[] => {
		const course = (targetKey.startsWith("topic:") ? courseById : courseByPathId).get(containerId);
		const containerIds = [...new Set([course?.id ?? containerId, course?.linkedPathId ?? containerId])];
		const allQuestions: ExamQuestionItem[] = [];
		for (const cid of containerIds) {
			const list = questionsByContainer.get(cid);
			if (list) allQuestions.push(...list);
		}
		if (allQuestions.length === 0) return [];
		return collectTopicImages({
			targetKey,
			inheritedTargetKeys: dashboard.inheritedKeysByTopicKey.get(targetKey),
			containerIds,
			questions: allQuestions,
		});
	};
}

function buildSnapshot(
	ctx: PluginBackendContext,
	state: ExamPlannerState,
	qBankState: QuestionBankState,
	studyClipsState: StudyClipsState,
	recoveryWarning: RecoveryWarning | null,
	todayIso: string,
	digestCache: PracticeDigestCache,
	telemetryCache: SessionTelemetryCache,
	momentumSessionCache: MomentumSessionCache,
	externalSync: ExternalSyncReader,
	externalCardSync: ExternalCardSyncReader,
	momentumOptions?: {
		activeChatId?: string | null;
		nowMs?: number;
		explicitTodayIso?: boolean;
		persistedOverride?: MomentumPersistedState;
		includeLaterUpdated?: boolean;
		skipMomentum?: boolean;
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

	const momentumNowMs = momentumOptions?.nowMs ?? Date.now();
	// Read-only FSRS-6 card load & per-topic wobble health (computed before smartDashboard so wobble nudge is live)
	const derivedNodeIdsByTopicId = new Map<string, string[]>();
	for (const topic of state.topics) {
		const derivedSet = new Set<string>();
		for (const sessionId of topic.linkedSessionIds) {
			const derivedForChat = propIdsByChatId.get(sessionId);
			if (!derivedForChat) continue;
			for (const propId of derivedForChat) {
				derivedSet.add(propId);
			}
		}
		derivedNodeIdsByTopicId.set(topic.id, [...derivedSet]);
	}
	const cardLoadNow =
		momentumOptions?.explicitTodayIso === true &&
		todayIso !== getStudyDayKey(momentumNowMs, practiceSettings.dayStartHour)
			? new Date(`${todayIso}T12:00:00`)
			: new Date(momentumNowMs);
	const cardProjection = externalCardSync.readSnapshotProjection({
		now: cardLoadNow,
		courses: state.courses.map((course) => ({
			id: course.id,
			name: course.name,
			subjectAliases: course.subjectAliases,
			expired: (metricsByCourse[course.id]?.daysUntilExam ?? 0) < 0,
		})),
		topics: state.topics.map((topic) => ({
			id: topic.id,
			courseId: topic.courseId,
			linkedNodeIds: topic.linkedNodeIds,
			linkedSessionIds: topic.linkedSessionIds,
			derivedNodeIds: derivedNodeIdsByTopicId.get(topic.id) ?? [],
		})),
	});

	// Non-blocking O(1) telemetria-olvasás (0 szinkron getSession hívás! Főpróba + hideg próba aktív percek is kalibrálják a napi tanulási időt.)
	const telemetryRelevantChatIds = collectRelevantChatIds(state, externalSync, { includeCourseMocks: true });
	const telemetrySnap = telemetryCache.getSnapshot(
		sessions,
		telemetryRelevantChatIds,
		(id) => ctx.learning.getSession(id),
		todayIso,
		practiceSettings.dayStartHour,
	);

	const dashInternal = buildInternalDashboardContext({
		state,
		todayIso,
		sessions,
		sessionMap,
		metricsByCourse,
		getSession: (id) => ctx.learning.getSession(id),
		digestCache,
		externalSync,
		teachEngagementByChatId: telemetrySnap.teachEngagementByChatId,
		cardHealthByTopicId: cardProjection.topicHealthByTopicId,
		questions: qBankState.questions,
	});

	const { exams: roadmapExams, calibration } = buildRoadmapInputsFromDashboard({
		state,
		todayIso,
		dashInternal,
		telemetryEntries: telemetrySnap.entries,
	});

	const dailyColdCheckCap = practiceSettings.dailyColdCheckCap ?? DEFAULT_DAILY_COLD_CHECK_CAP;
	const totalColdCheckDueTodayCount =
		(dashInternal.snapshot.heroColdCheckRows?.length ?? 0) +
		(dashInternal.snapshot.overflowColdCheckRows?.length ?? 0);

	const adaptiveRoadmap = simulateMultiExamRoadmap({
		todayIso,
		exams: roadmapExams,
		calibration,
		dailyPracticeCap: practiceSettings.dailyPracticeCap,
		totalDueTodayCount: dashInternal.snapshot.totalDuePracticeCount,
		dailyColdCheckCap,
		totalColdCheckDueTodayCount,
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
			.filter((t) =>
				isNewMaterialCandidateTopic(t, smartDashboard.projectionsByKey[targetKeyOf({ kind: "topic", topicId: t.id })]),
			);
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

		const derivedNodeIds = derivedNodeIdsByTopicId.get(topic.id) ?? [];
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
		let engagedTeachSessionCount = 0;
		let practiceSessionCount = 0;
		let totalMessages = 0;
		let activeBusy = false;
		let hasPendingWork = false;
		let lastActivityAt: string | null = null;

		const cSessions = courseSessionIds.get(topic.courseId);
		const cBusySessions = courseBusySessionIds.get(topic.courseId);
		const cProps = coursePropIds.get(topic.courseId);

		for (const sess of liveSessions) {
			if (sess.kind === "practice") {
				practiceSessionCount += 1;
			} else {
				teachSessionCount += 1;
				if (isEngagedTeachSession(sess.id, telemetrySnap.teachEngagementByChatId)) {
					engagedTeachSessionCount += 1;
				}
			}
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

		if (engagedTeachSessionCount > 0) {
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
			needsPracticeHint: engagedTeachSessionCount > 0 && practiceSessionCount === 0 && topic.status !== "understood",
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

	let momentum: MomentumSnapshot | undefined;
	if (momentumOptions?.skipMomentum !== true) {
		const momentumTodayKey = momentumOptions?.explicitTodayIso
			? todayIso
			: getStudyDayKey(momentumNowMs, practiceSettings.dayStartHour);
		const { momentumSessions, effectiveActiveChatId } = loadTodayMomentumSessions({
			sessions,
			getSession: (id) => ctx.learning.getSession(id),
			todayKey: momentumTodayKey,
			dayStartHour: practiceSettings.dayStartHour,
			preferredActiveChatId: momentumOptions?.activeChatId ?? null,
			includeLaterUpdated: momentumOptions?.includeLaterUpdated === true,
			cache: momentumSessionCache,
		});
		momentum = computeMomentumSnapshot({
			nowMs: momentumNowMs,
			todayKey: momentumTodayKey,
			dayStartHour: practiceSettings.dayStartHour,
			activeChatId: effectiveActiveChatId,
			sessions: momentumSessions,
			roadmap: adaptiveRoadmap,
			dailyPracticeCap: practiceSettings.dailyPracticeCap,
			totalDueTodayCount: dashInternal.snapshot.totalDuePracticeCount,
			dailyColdCheckCap,
			totalColdCheckDueTodayCount,
			topics: state.topics,
			courseMockSessions: state.courseMockSessions,
			coldCheckSessions: state.coldCheckSessions,
			persisted: momentumOptions?.persistedOverride !== undefined ? momentumOptions.persistedOverride : state.momentum,
			externalCardLoad: cardProjection.summary,
		});
	}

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
		studyClipsSummary: summarizeStudyClips(studyClipsState),
		momentum,
	};
	return { snapshot, dashboard: dashInternal };
}

export function activate(ctx: PluginBackendContext): () => void {
	const digestCache = new PracticeDigestCache(ctx.dataDirectory);
	const momentumSessionCache = new MomentumSessionCache(ctx.learning.directory);
	const externalSync = new ExternalSyncReader(ctx.learning.directory);
	const externalCardSync = new ExternalCardSyncReader(ctx.learning.directory);
	const questionBankStore = new QuestionBankStore(ctx.dataDirectory);
	const questionUsageStore = new QuestionUsageStore(ctx.dataDirectory);
	const studyClipStore = new StudyClipStore(ctx.dataDirectory);
	const sourceStore = new SourceStore(ctx.dataDirectory);
	const visionSearchCache = new VisionMergedSearchCache();
	const sourceUploadManager = new SourceUploadManager(ctx.dataDirectory);
	const bundleService = new ExamBundleService(ctx.dataDirectory, sourceStore);
	if (typeof ctx.cleanup === "function") {
		ctx.cleanup(() => {
			sourceUploadManager.dispose();
			bundleService.dispose();
		});
	}

	const qBankLoaded = questionBankStore.load();
	let qBankState: QuestionBankState = qBankLoaded.state;
	let qBankRecoveryWarning: RecoveryWarning | null = qBankLoaded.recoveryWarning;

	const clipsLoaded = studyClipStore.load();
	let studyClipsState: StudyClipsState = clipsLoaded.state;
	let studyClipsRecoveryWarning: RecoveryWarning | null = clipsLoaded.recoveryWarning;

	const store = new ExamPlannerStore(ctx.dataDirectory, {
		signal: ctx.signal,
		onStateChanged: (revision) => {
			ctx.events.emit("state-changed", { revision });
		},
		syncCompanion: () => {
			const qBankReload = questionBankStore.reloadIfChangedOnDisk();
			const clipsReload = studyClipStore.reloadIfChangedOnDisk();
			let adopted = false;
			const errors: string[] = [];

			if (qBankReload.changed) {
				if ("result" in qBankReload) {
					qBankState = qBankReload.result.state;
					if (!qBankRecoveryWarning || qBankRecoveryWarning.corruptBackupFile === "") {
						qBankRecoveryWarning = qBankReload.result.recoveryWarning;
					}
					adopted = true;
				} else {
					errors.push(
						`Külső kérdésbank-változás nem olvasható biztonságosan, a mentés megszakítva: ${qBankReload.error}`,
					);
				}
			}

			if (clipsReload.changed) {
				if ("result" in clipsReload) {
					studyClipsState = clipsReload.result.state;
					if (!studyClipsRecoveryWarning || studyClipsRecoveryWarning.corruptBackupFile === "") {
						studyClipsRecoveryWarning = clipsReload.result.recoveryWarning;
					}
					adopted = true;
				} else {
					errors.push(
						`Külső hasznos-részek-változás nem olvasható biztonságosan, a mentés megszakítva: ${clipsReload.error}`,
					);
				}
			}

			return errors.length > 0 ? { adopted, error: errors.join(" | ") } : { adopted };
		},
	});
	store.load();
	const currentRecoveryWarning = (): RecoveryWarning | null =>
		store.getRecoveryWarning() ?? qBankRecoveryWarning ?? studyClipsRecoveryWarning;

	const telemetryCache = new SessionTelemetryCache(ctx.dataDirectory, {
		signal: ctx.signal,
		onHydrated: () => {
			if (!ctx.signal.aborted) {
				ctx.events.emit("state-changed", { revision: store.getState().revision });
			}
		},
	});

	let strategyInFlight = false;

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
			skipMomentum?: boolean;
		},
	) =>
		buildSnapshot(
			ctx,
			store.getState(),
			qBankState,
			studyClipsState,
			currentRecoveryWarning(),
			todayIso,
			digestCache,
			telemetryCache,
			momentumSessionCache,
			externalSync,
			externalCardSync,
			momentumOptions ?? { activeChatId: momentumEngine.lastActiveChatId },
		);
	const snapshotFor = (
		todayIso: string,
		momentumOptions?: {
			activeChatId?: string | null;
			nowMs?: number;
			explicitTodayIso?: boolean;
			persistedOverride?: MomentumPersistedState;
			includeLaterUpdated?: boolean;
			skipMomentum?: boolean;
		},
	) => snapshotWithDashboardFor(todayIso, momentumOptions).snapshot;

	// Use study-day key (dayStartHour) for live calls; keep explicit YYYY-MM-DD overrides for simulations/tests.
	const resolveRequestToday = (
		clientTodayIso: unknown,
		state: ExamPlannerState = store.getState(),
		nowMs: number = Date.now(),
	): { todayIso: string; explicitTodayIso: boolean } => {
		if (clientTodayIso === undefined || clientTodayIso === null || clientTodayIso === "") {
			return {
				todayIso: getStudyDayKey(nowMs, resolvePracticeSettings(state).dayStartHour),
				explicitTodayIso: false,
			};
		}
		return {
			todayIso: resolveTodayIso(clientTodayIso),
			explicitTodayIso: true,
		};
	};
	const snapshotForRequest = (resolved: { todayIso: string; explicitTodayIso: boolean }) =>
		snapshotFor(resolved.todayIso, {
			activeChatId: momentumEngine.lastActiveChatId,
			explicitTodayIso: resolved.explicitTodayIso,
		});

	const momentumEngine = createMomentumEngine({
		getState: () => store.getState(),
		syncFromDiskIfChanged: (opts) => {
			store.syncFromDisk(opts);
		},
		enqueue: (task) => store.transact(() => task()),
		commitMomentum: (nextMomentum) => {
			const cur = store.getState();
			store.commit(withStatePreserved(cur, { revision: cur.revision, momentum: nextMomentum }), {
				emitStateChanged: false,
			});
		},
		getRoadmapContext: (req) => {
			const snap = snapshotFor(req.todayIso, {
				activeChatId: req.activeChatId,
				nowMs: req.nowMs,
				explicitTodayIso: req.explicitTodayIso,
				persistedOverride: req.persistedOverride,
				includeLaterUpdated: req.includeLaterUpdated,
			});
			return {
				momentum: snap.momentum!,
				adaptiveRoadmap: snap.adaptiveRoadmap,
			};
		},
		emitMomentumUpdated: (snap) => {
			ctx.events.emit("momentum-updated", snap);
		},
		focusReport: createFsFocusReportAdapter(ctx.dataDirectory),
		readSoundFile: createFsSoundReader(ctx.dataDirectory),
		isAborted: () => ctx.signal.aborted,
		signal: ctx.signal,
	});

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
		ctx.events.emit("state-changed", { revision: store.getState().revision });
	}

	function commitStudyClips(nextClips: StudyClipsState, eventMeta?: Record<string, unknown>): void {
		if (ctx.signal.aborted) {
			throw new Error("A plugin deaktiválva lett, a hasznos részek mentése megszakítva.");
		}
		if (studyClipStore.hasExternalDiskChange()) {
			throw new Error(
				"Külső módosítás észlelve a study-clips.json fájlban a mentés előtt; a felülírás megszakítva.",
			);
		}
		studyClipStore.save(nextClips);
		studyClipsState = nextClips;
		ctx.events.emit("study-clips-changed", { revision: nextClips.revision, ...(eventMeta ?? {}) });
		ctx.events.emit("state-changed", { revision: store.getState().revision });
	}

	const parseFiniteTimestampMs = (raw: unknown): number | null => {
		if (typeof raw !== "string" || !raw.trim()) return null;
		const parsed = Date.parse(raw);
		return Number.isFinite(parsed) ? parsed : null;
	};

	const getLiveChatDigests = (
		chatId: string,
		sessions: readonly ChatListItem[],
		dayStartHour: number,
	): PracticeProblemDigest[] => {
		const record = ctx.learning.getSession(chatId);
		if (record && Array.isArray(record.messages)) {
			return extractChatPracticeDigests(chatId, record.messages, dayStartHour);
		}
		const cached = digestCache.getDigestsForRelevantChats(
			sessions,
			new Set([chatId]),
			(id) => ctx.learning.getSession(id),
			dayStartHour,
		);
		return cached.get(chatId) ?? [];
	};

	const createProposal = (req: CreateProposalRequest): Promise<TopicProgressProposal> =>
		store.transact((tx) => {
			const state = tx.state;
			const topic = state.topics.find((t) => t.id === req.topicId);
			if (!topic) {
				return tx.createProposal(req);
			}

			const practiceSettings = resolvePracticeSettings(state);
			const sessions = ctx.learning.listSessions();
			const sessionMap = new Map(sessions.map((s) => [s.id, s]));
			const sessionItem = sessionMap.get(req.chatId) ?? null;
			const sessionRecord = ctx.learning.getSession?.(req.chatId) ?? null;
			const sessionKind = sessionItem?.kind ?? sessionRecord?.kind ?? null;
			const activeColdCheck = state.coldCheckSessions?.[req.chatId];

			let proposedStatus: TopicStatus = req.proposedStatus;
			let proposedConfidence: ConfidenceLevel = req.proposedConfidence;
			const clampReasons: string[] = [];

			// 1. Teach chat anti-gaming cap: Teach-only confidence max 6/10
			if (!activeColdCheck && (sessionItem !== null || sessionRecord !== null) && sessionKind !== "practice") {
				if (proposedConfidence > 6) {
					proposedConfidence = 6;
					clampReasons.push("Teach-only: max 6/10");
				}
			}

			// 2. Cold Check chat enforcement (matching topicId, conclude evidence, >=6h temporal separation, 8/10 ceiling, yellow branch)
			if (activeColdCheck) {
				const isMatchingColdCheckTopic = activeColdCheck.topicId === req.topicId;
				const coldDigests = isMatchingColdCheckTopic
					? getLiveChatDigests(req.chatId, sessions, practiceSettings.dayStartHour)
					: [];
				let cleanCount = 0;
				let latestDigestMs: number | null = null;
				for (const d of coldDigests) {
					if (classifyProblemDigest(d) === 3) cleanCount += 1;
					if (Number.isFinite(d.timestamp) && (latestDigestMs === null || d.timestamp > latestDigestMs)) {
						latestDigestMs = d.timestamp;
					}
				}
				const hasUnresolvedFail = hasUnresolvedFailDigest(coldDigests);
				const hasCleanGreenEvidence = isMatchingColdCheckTopic && cleanCount >= 1 && !hasUnresolvedFail;

				let latestTeachEndMs: number | null = null;
				for (const sid of topic.linkedSessionIds) {
					const s = sessionMap.get(sid);
					if (!s || s.kind === "practice") continue;
					const teachRec = ctx.learning.getSession(sid);
					const engaged = teachRec ? hasRealTeachEngagement(teachRec) : true;
					if (!engaged) continue;
					const endMs = parseFiniteTimestampMs(s.updatedAt) ?? parseFiniteTimestampMs(s.createdAt);
					if (endMs !== null && (latestTeachEndMs === null || endMs > latestTeachEndMs)) {
						latestTeachEndMs = endMs;
					}
				}
				const startedAtMs = parseFiniteTimestampMs(activeColdCheck.startedAt);
				const coldCheckRefMs = latestDigestMs ?? startedAtMs ?? Date.now();

				if (req.coldCheckOutcome === "isolated_fact_gap") {
					// Yellow branch: keep status="understood" (do not downgrade to needs_review) and cap confidence at 6
					proposedStatus = "understood";
					if (proposedConfidence > 6) {
						proposedConfidence = 6;
						clampReasons.push("Hideg próba (elszigetelt tényhiány): max 6/10");
					}
				} else if (req.coldCheckOutcome === "structural_error") {
					if (proposedStatus === "understood") {
						proposedStatus = "needs_review";
					}
					if (proposedConfidence > 5) {
						proposedConfidence = 5;
						clampReasons.push("Hideg próba (szerkezeti hiba): max 5/10");
					}
				} else {
					if (!isMatchingColdCheckTopic && proposedConfidence > 6) {
						proposedConfidence = 6;
						clampReasons.push(
							"Hideg próba más tételre indult: 7+ szint csak az aktuális Hideg Próba tételére adható (max 6/10)",
						);
					} else if (!hasCleanGreenEvidence && proposedConfidence > 6) {
						proposedConfidence = 6;
						clampReasons.push(
							"Hideg próba: 7+ szinthez legalább 1 tiszta, feloldatlan hiba nélküli conclude bizonyíték szükséges (max 6/10)",
						);
					}
					if (
						isMatchingColdCheckTopic &&
						latestTeachEndMs !== null &&
						coldCheckRefMs - latestTeachEndMs < COLD_CHECK_MIN_SEPARATION_MS &&
						proposedConfidence > 6
					) {
						proposedConfidence = 6;
						clampReasons.push(
							"Hideg próba < 6 órával Teach után: max 6/10 (7+ legalább 6 óra kihagyás után adható)",
						);
					}
					if (proposedConfidence > 8) {
						proposedConfidence = 8;
						clampReasons.push(
							"Hideg próba: max 8/10 (9–10/10 teljes Gyakorlás / késleltetett felidézés után adható)",
						);
					}
				}
			}

			// 3. P2.3 Mandatory Minimum server guard (blocks understood & clamps <= 5 when explicitly unverified)
			if (
				typeof topic.mandatoryMinimum === "string" &&
				topic.mandatoryMinimum.trim().length > 0 &&
				req.mandatoryMinimumVerified === false
			) {
				proposedStatus = topic.status === "not_started" ? "in_progress" : "needs_review";
				if (proposedConfidence > 5) {
					proposedConfidence = 5;
				}
				clampReasons.push("Kötelező alapminimum nincs igazolva: státusz korlátozva, max 5/10");
			}

			const clampedReason =
				clampReasons.length > 0
					? clampReasons.join(" · ").slice(0, MAX_PROPOSAL_CLAMPED_REASON_LEN)
					: undefined;

			return tx.createProposal({
				...req,
				proposedStatus,
				proposedConfidence,
				...(clampedReason ? { clampedReason } : {}),
			});
		});

	const loadPdfFigureIndexInput = (
		courseId: string,
		source: CourseSourceRef,
	): PdfFigureIndexSourceInput | null => {
		if (source.kind !== "pdf") return null;
		const pdfUri = buildPluginPdfSourceUri(source.relPath);
		if (!pdfUri) return null;
		let visionPages: PdfFigureIndexSourceInput["visionPages"] = null;
		let sections: PdfFigureIndexSourceInput["sections"] = null;
		let rawText: string | null = null;
		try {
			const visionCache = readVisionPageCache(sourceStore, courseId, source.id, source.sha256);
			if (visionCache && Object.keys(visionCache.pages).length > 0) {
				visionPages = visionCache.pages;
			}
		} catch {
			// Best-effort: never break launch/context on corrupt or unreadable Vision cache
		}
		if (source.indexed) {
			try {
				const loaded = sourceStore.loadIndexedSource(courseId, source);
				if (loaded) {
					sections = loaded.index.sections;
					rawText = loaded.rawText;
				}
			} catch {
				// Best-effort: never break launch/context on missing or corrupt index
			}
		}
		return {
			sourceId: source.id,
			title: source.title,
			pdfUri,
			...(source.totalPages !== undefined ? { totalPages: source.totalPages } : {}),
			indexed: source.indexed,
			visionPages,
			sections,
			rawText,
		};
	};

	const collectCoursePdfFigureIndexInputs = (course: Course): PdfFigureIndexSourceInput[] => {
		const pdfSources = (course.sources ?? []).filter((s) => s.kind === "pdf");
		if (pdfSources.length === 0) return [];
		const inputs: PdfFigureIndexSourceInput[] = [];
		for (const source of pdfSources) {
			const item = loadPdfFigureIndexInput(course.id, source);
			if (item) inputs.push(item);
		}
		return inputs;
	};

	const getCoursePdfPreview = (
		courseId: string,
		source: CourseSourceRef,
		options?: { topicKeywords?: string | readonly string[]; sourceAnchors?: readonly SourceAnchor[] },
	): PdfSourceCompactPreview | undefined => {
		const input = loadPdfFigureIndexInput(courseId, source);
		if (!input) return undefined;
		const preview = buildCompactPdfPreview(input, options);
		if (!preview.figureIndex && !preview.tocPreview) return undefined;
		return preview;
	};

	const unregisters: Array<() => void> = [];

	// Inkrementális cache invalidáció és külső plugin-értesítések figyelése
	if (typeof ctx.events?.on === "function") {
		unregisters.push(
			ctx.events.on((event) => {
				if (ctx.signal.aborted) return;
				if (event.type === "turn-settled" || event.type === "record-changed") {
					digestCache.invalidateChat(event.chatId);
					telemetryCache.invalidateChat(event.chatId);
					momentumSessionCache.invalidateChat(event.chatId);
					momentumEngine.scheduleEmit(event.chatId);
				} else if (event.type === "side-chats-changed") {
					momentumSessionCache.invalidateChat(event.chatId);
					momentumEngine.scheduleEmit(event.chatId);
				} else if (
					event.type === "plugin-message" &&
					((event.pluginId === "learning-path" && event.topic === "paths-changed") ||
						(event.pluginId === "mistracker" && event.topic === "changed") ||
						event.pluginId === "image-occlusion" ||
						event.pluginId === "flashcards")
				) {
					ctx.events.emit("state-changed", { revision: store.getState().revision });
					if (event.pluginId === "image-occlusion" || event.pluginId === "flashcards") {
						momentumEngine.scheduleEmit();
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
							store.syncFromDisk({ strictOnInvalid: false });
							return store.getState();
						},
						getTodayIso: () => resolveRequestToday(undefined).todayIso,
						getColdCheckProgress: (chatId) => {
							store.syncFromDisk({ strictOnInvalid: false });
							const state = store.getState();
							if (!state.coldCheckSessions?.[chatId]) return null;
							const dayStartHour = resolvePracticeSettings(state).dayStartHour;
							const digests = getLiveChatDigests(chatId, ctx.learning.listSessions(), dayStartHour);
							return { concludedItems: digests.length };
						},
						learning: ctx.learning,
						createProposal,
						sampleQuestions: (req) => {
							store.syncFromDisk({ strictOnInvalid: false });
							const state = store.getState();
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
							store.syncFromDisk({ strictOnInvalid: false });
							const state = store.getState();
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
								const coldCheckLink = state.coldCheckSessions?.[req.chatId];
								if (coldCheckLink) linkedCourseIds.add(coldCheckLink.courseId);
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
								const searchable = visionSearchCache.getOrBuild({
									sourceStore,
									courseId: course.id,
									source,
									loadedSrc,
								});
								const hits = searchSourceIndex(searchable.index, searchable.rawText, req.query, safeLimit);
								const pdfUri = source.kind === "pdf" ? buildPluginPdfSourceUri(source.relPath) : undefined;
								for (const h of hits) {
									scored.push({
										score: h.score,
										item: {
											sourceId: source.id,
											sourceTitle: source.title,
											courseId: course.id,
											...(pdfUri ? { pdfUri } : {}),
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
							store.syncFromDisk({ strictOnInvalid: false });
							const state = store.getState();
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

							const visionCache =
								foundSource.kind === "pdf"
									? readVisionPageCache(sourceStore, foundCourse.id, foundSource.id, foundSource.sha256)
									: null;
							const visionPages = visionCache?.pages ?? {};

							const merged =
								foundSource.kind === "pdf"
									? mergeIndexedPdfWithVisionPages({
											sourceId: foundSource.id,
											loadedIndex: loadedSrc.index,
											loadedRawText: loadedSrc.rawText,
											...(foundSource.totalPages !== undefined ? { sourceTotalPages: foundSource.totalPages } : {}),
											visionPages,
											wrapVisionUntrusted: true,
										})
									: null;
							const effectiveIndex = merged?.index ?? loadedSrc.index;
							const effectiveRawText = merged?.rawText ?? loadedSrc.rawText;
							const pdfTextPages = merged?.pdfTextPages ?? new Set<number>();

							const res = readIndexedSection(effectiveIndex, effectiveRawText, {
								...(req.heading !== undefined ? { heading: req.heading } : {}),
								...(req.pageStart !== undefined ? { pageStart: req.pageStart } : {}),
								...(req.pageEnd !== undefined ? { pageEnd: req.pageEnd } : {}),
								...(req.maxChars !== undefined ? { maxChars: Math.min(HARD_SECTION_MAX_CHARS, req.maxChars) } : {}),
								...(req.offsetChars !== undefined ? { offsetChars: req.offsetChars } : {}),
							});

							// Determine page range for sourceLayer, figures, and unfixed pageQualityWarnings
							const rangeStart = req.pageStart ?? res.pageStart ?? 1;
							const rangeEnd =
								req.pageEnd ??
								res.pageEnd ??
								(req.pageStart !== undefined ? req.pageStart : (loadedSrc.index.totalPages ?? foundSource.totalPages ?? rangeStart));

							let usedPdfText = false;
							let usedVision = false;
							const figures: Array<VisionFigureEntry & { page: number }> = [];
							if (foundSource.kind === "pdf") {
								for (let p = rangeStart; p <= rangeEnd; p += 1) {
									const vEntry = visionPages[p];
									if (vEntry) {
										usedVision = true;
										for (const fig of vEntry.figures) {
											figures.push({ ...fig, page: p });
										}
									} else if (pdfTextPages.has(p)) {
										usedPdfText = true;
									}
								}
							}
							const sourceLayer: "pdf_text" | "vision_cache" | "mixed" =
								usedVision && usedPdfText
									? "mixed"
									: usedVision
										? "vision_cache"
										: "pdf_text";

							const pageQualityWarnings: PageQualityIssue[] =
								foundSource.kind === "pdf" && Array.isArray(loadedSrc.index.suspectPages)
									? loadedSrc.index.suspectPages.filter(
											(issue) =>
												issue.page >= rangeStart &&
												issue.page <= rangeEnd &&
												!visionPages[issue.page],
										)
									: [];

							const pdfUri = foundSource.kind === "pdf" ? buildPluginPdfSourceUri(foundSource.relPath) : undefined;

							return {
								sourceId: foundSource.id,
								sourceTitle: foundSource.title,
								kind: foundSource.kind,
								...(pdfUri ? { pdfUri } : {}),
								...(res.heading !== undefined ? { heading: res.heading } : {}),
								...(res.pageStart !== undefined ? { pageStart: res.pageStart } : {}),
								...(res.pageEnd !== undefined ? { pageEnd: res.pageEnd } : {}),
								content: res.content,
								truncated: res.truncated,
								totalMatchedChars: res.totalMatchedChars,
								offsetChars: res.offsetChars,
								...(res.nextOffsetChars !== undefined ? { nextOffsetChars: res.nextOffsetChars } : {}),
								remainingChars: res.remainingChars,
								sourceLayer,
								...(figures.length > 0 ? { figures } : {}),
								...(pageQualityWarnings.length > 0 ? { pageQualityWarnings } : {}),
							};
						},
						getCoursePdfPreview,
						getRoadmapContext: (todayIsoArg) => {
							store.syncFromDisk({ strictOnInvalid: false });
							const state = store.getState();
							const resolved = resolveRequestToday(todayIsoArg, state);
							const { snapshot, dashboard } = snapshotWithDashboardFor(resolved.todayIso, {
								explicitTodayIso: resolved.explicitTodayIso,
								skipMomentum: true,
							});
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
								todayPracticeRows: [
									...snapshot.smartDashboard.heroPracticeRows,
									...(snapshot.smartDashboard.overflowPracticeRows ?? []),
									...(snapshot.smartDashboard.heroColdCheckRows ?? []),
									...(snapshot.smartDashboard.overflowColdCheckRows ?? []),
								],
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
								getTopicImages: buildTopicImagesLookup(state, qBankState, dashboard),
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
			store.syncFromDisk({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			return snapshotForRequest(resolveRequestToday(input.todayIso));
		}),
	);

	unregisters.push(
		ctx.handle("read-momentum-sound", (rawInput): ReadMomentumSoundResult => momentumEngine.readSound(rawInput)),
	);

	unregisters.push(
		ctx.handle("get-momentum", (rawInput): MomentumSnapshot => momentumEngine.getSnapshot(rawInput)),
	);

	unregisters.push(
		ctx.handle(
			"update-momentum-state",
			(rawInput): Promise<MomentumSnapshot> => momentumEngine.dispatchAction(rawInput),
		),
	);

	unregisters.push(
		ctx.handle("save-course", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				tx.upsertCourse(input, resolved.todayIso);
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("delete-course", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				const deletedId = tx.deleteCourse(input.id, { collectValidTargetKeys: collectCurrentValidTargetKeys });
				sourceStore.deleteCourseDirectories(deletedId);
				visionSearchCache.invalidateCourse(deletedId);
				const prunedQBank = pruneQuestionBankForDeletedCourse(qBankState, deletedId);
				if (prunedQBank !== qBankState) {
					commitQuestionBank(prunedQBank);
				}
				const prunedClips = pruneStudyClipsForDeletedCourse(studyClipsState, deletedId);
				if (prunedClips.nextState !== studyClipsState) {
					commitStudyClips(prunedClips.nextState, { courseId: deletedId });
					studyClipStore.deleteImageFiles(prunedClips.orphanedImageIds);
				}
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("save-topic", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				tx.upsertTopic(input, resolved.todayIso, {
					beforeUpdateCommit: (prevState) => {
						const nowMs = Date.now();
						const studyDayKey = resolved.explicitTodayIso
							? resolved.todayIso
							: getStudyDayKey(nowMs, resolvePracticeSettings(prevState).dayStartHour);
						return momentumEngine.captureDayStartReadinessBeforeMutation(studyDayKey, nowMs);
					},
				});
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("bulk-add-topics", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				tx.bulkAddTopics(input.courseId, input.text);
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("bulk-add-topics-structured", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				tx.bulkAddTopicsStructured(input.courseId, input.items);
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("delete-topic", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				const deletedId = tx.deleteTopic(input.id, { collectValidTargetKeys: collectCurrentValidTargetKeys });
				const prunedQBank = pruneQuestionBankForDeletedTopic(qBankState, deletedId);
				if (prunedQBank !== qBankState) {
					commitQuestionBank(prunedQBank);
				}
				const prunedClips = pruneStudyClipsForDeletedTopic(studyClipsState, deletedId);
				if (prunedClips.nextState !== studyClipsState) {
					commitStudyClips(prunedClips.nextState, { topicId: deletedId });
					studyClipStore.deleteImageFiles(prunedClips.orphanedImageIds);
				}
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("prepare-session-launch", (rawInput): PrepareSessionLaunchResult => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
			const input = asInputObject(rawInput);
			const { todayIso } = resolveRequestToday(input.todayIso, state);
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
			const telemetrySnap = telemetryCache.getSnapshot(
				sessions,
				collectRelevantChatIds(state, externalSync),
				(id) => ctx.learning.getSession(id),
				todayIso,
				resolvePracticeSettings(state).dayStartHour,
			);
			const dashboard = buildInternalDashboardContext({
				state,
				todayIso,
				sessions,
				sessionMap,
				metricsByCourse: { [course.id]: metrics },
				getSession: (id) => ctx.learning.getSession(id),
				digestCache,
				externalSync,
				teachEngagementByChatId: telemetrySnap.teachEngagementByChatId,
				questions: qBankState.questions,
			});
			const targetKey = targetKeyOf({ kind: "topic", topicId });
			const effectiveSessionIds =
				dashboard.contextsByKey.get(targetKey)?.projection.linkedSessionIds ?? topic.linkedSessionIds;
			const propIds = new Set<string>();
			for (const id of topic.linkedNodeIds) {
				if (propositionMap.has(id)) propIds.add(id);
			}
			for (const chatId of effectiveSessionIds) {
				const derived = propIdsByChatId.get(chatId);
				if (derived) {
					for (const id of derived) propIds.add(id);
				}
			}

			const courseTopics = state.topics.filter((t) => t.courseId === course.id);
			const crossTopicOverlap = findCrossTopicOverlap({
				courseId: course.id,
				targetTopicId: topic.id,
				targetTitle: topic.title,
				targetNotes: topic.notes,
				directPropIds: propIds,
				courseTopics,
				propositionMap,
				propIdsByChatId,
				getTopicSessionIds: (t) =>
					dashboard.contextsByKey.get(targetKeyOf({ kind: "topic", topicId: t.id }))?.projection
						.linkedSessionIds ?? t.linkedSessionIds,
			});

			let prompt: string;
			if (kind === "teach") {
				const examFocus = buildExamFocusLookup(state, qBankState, dashboard)(targetKey, course.id);
				const topicCtx = dashboard.contextsByKey.get(targetKey);
				const recurringMistakes = collectTopicSavedMistakes(topicCtx).filter(
					(m) => (m.recurrenceCount !== undefined && m.recurrenceCount >= 2) || m.reemergedAfterClean === true,
				);
				const pdfFigureIndexBlock = formatCompactPdfFigureIndex(collectCoursePdfFigureIndexInputs(course), {
					topicKeywords: [
						topic.title,
						topic.notes,
						...(topic.sourceAnchors ?? []).map((a) => a.heading ?? a.note ?? ""),
					],
					sourceAnchors: topic.sourceAnchors,
				});
				prompt = buildStudyPrompt(
					course,
					topic,
					metrics,
					examFocus,
					crossTopicOverlap,
					recurringMistakes,
					pdfFigureIndexBlock || null,
				);
			} else {
				const topicCtx = dashboard.contextsByKey.get(targetKey);
				const topicMistakes = collectTopicSavedMistakes(topicCtx);
				const latestProposalReason = resolveFreshAppliedProposalReason(
					topic.id,
					state.proposals,
					topicCtx?.digests,
				);
				prompt = buildPracticePrompt(course, topic, metrics, topicMistakes, crossTopicOverlap, latestProposalReason);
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
				courseName: course.name,
				kind,
				title,
				prompt,
				propositions,
				...(kind === "teach" && course.learningPace === "sprint" ? { skipProbing: true } : {}),
			};
		}),
	);

	unregisters.push(
		ctx.handle("set-course-learning-pace", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				tx.setCourseLearningPace(input.courseId, input.learningPace, resolved.todayIso);
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("link-topic-session", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				tx.linkTopicSession(input.topicId, input.chatId, resolved.todayIso);
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("list-ai-models", async (): Promise<ListAiModelsResult> => {
			store.syncFromDisk({ strictOnInvalid: false });
			const catalog = await ctx.inference.catalog();
			const aiSettings = resolveAiSettings(store.getState());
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
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				const current = resolveAiSettings(tx.state);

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
				tx.commit(withStatePreserved(tx.state, { aiSettings: nextAiSettings }));
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("extract-syllabus-topics", async (rawInput) => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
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
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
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
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				const { proposal, idempotentNoOp } = tx.applyProposal(input, resolved.todayIso, {
					beforeCommit: (prevState) => {
						const nowMs = Date.now();
						const studyDayKey = resolved.explicitTodayIso
							? resolved.todayIso
							: getStudyDayKey(nowMs, resolvePracticeSettings(prevState).dayStartHour);
						return momentumEngine.captureDayStartReadinessBeforeMutation(studyDayKey, nowMs);
					},
				});
				return {
					snapshot: snapshotForRequest(resolved),
					proposal,
					idempotentNoOp,
				};
			}),
		),
	);

	unregisters.push(
		ctx.handle("dismiss-progress-proposal", (rawInput): Promise<DismissProgressProposalResult> =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				const { proposal } = tx.dismissProposal(input.proposalId);
				return {
					snapshot: snapshotForRequest(resolved),
					proposal,
				};
			}),
		),
	);

	unregisters.push(
		ctx.handle("set-path-config", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				tx.updatePathConfig(input, resolved.todayIso);
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("save-practice-settings", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				tx.updatePracticeSettings(input);
				return snapshotForRequest(resolved.explicitTodayIso ? resolved : resolveRequestToday(undefined));
			}),
		),
	);

	unregisters.push(
		ctx.handle("link-path-node-session", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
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

				const existingMap = tx.state.externalSessionLinks ?? {};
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
				tx.commit(withStatePreserved(tx.state, { externalSessionLinks: nextLinks }));
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("prepare-smart-practice-launch", (rawInput): PrepareSmartPracticeLaunchResult => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
			const input = asInputObject(rawInput);
			const { todayIso } = resolveRequestToday(input.todayIso, state);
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

			const telemetrySnap = telemetryCache.getSnapshot(
				sessions,
				collectRelevantChatIds(state, externalSync),
				(id) => ctx.learning.getSession(id),
				todayIso,
				resolvePracticeSettings(state).dayStartHour,
			);
			let smartPdfFigureIndexBlock: string | null = null;
			if (sessionKind === "teach") {
				const focusTopic =
					target.kind === "topic" ? state.topics.find((t) => t.id === target.topicId) : undefined;
				const focusCourse =
					target.kind === "topic"
						? (focusTopic ? state.courses.find((c) => c.id === focusTopic.courseId) : undefined)
						: state.courses.find((c) => c.linkedPathId === target.pathId);
				if (focusCourse && (focusCourse.sources?.some((s) => s.kind === "pdf") ?? false)) {
					const formatted = formatCompactPdfFigureIndex(collectCoursePdfFigureIndexInputs(focusCourse), {
						topicKeywords: focusTopic
							? [
									focusTopic.title,
									focusTopic.notes,
									...(focusTopic.sourceAnchors ?? []).map((a) => a.heading ?? a.note ?? ""),
								]
							: undefined,
						sourceAnchors: focusTopic?.sourceAnchors,
					});
					if (formatted) smartPdfFigureIndexBlock = formatted;
				}
			}
			const launchResult = prepareSmartPracticeLaunch({
				state,
				todayIso,
				sessions,
				sessionMap,
				metricsByCourse,
				getSession: (id) => ctx.learning.getSession(id),
				digestCache,
				externalSync,
				teachEngagementByChatId: telemetrySnap.teachEngagementByChatId,
				target,
				sessionKind,
				propositionMap,
				propIdsByChatId,
				questions: qBankState.questions,
				styleProfileByContainer: qBankState.styleProfileByContainer,
				referenceQuestions: rotatedSamples,
				containerStyleProfile,
				pdfFigureIndexBlock: smartPdfFigureIndexBlock,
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
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
			const input = asInputObject(rawInput);
			const { todayIso } = resolveRequestToday(input.todayIso, state);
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
			const telemetrySnap = telemetryCache.getSnapshot(
				sessions,
				collectRelevantChatIds(state, externalSync),
				(id) => ctx.learning.getSession(id),
				todayIso,
				resolvePracticeSettings(state).dayStartHour,
			);
			const dashboard = buildInternalDashboardContext({
				state,
				todayIso,
				sessions,
				sessionMap,
				metricsByCourse,
				getSession: (id) => ctx.learning.getSession(id),
				digestCache,
				externalSync,
				teachEngagementByChatId: telemetrySnap.teachEngagementByChatId,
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
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
			const input = asInputObject(rawInput);
			const { todayIso } = resolveRequestToday(input.todayIso, state);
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

			const telemetrySnap = telemetryCache.getSnapshot(
				sessions,
				collectRelevantChatIds(state, externalSync),
				(id) => ctx.learning.getSession(id),
				todayIso,
				resolvePracticeSettings(state).dayStartHour,
			);
			return prepareCourseMockPracticeLaunch({
				state,
				todayIso,
				sessions,
				sessionMap,
				metricsByCourse,
				getSession: (id) => ctx.learning.getSession(id),
				digestCache,
				externalSync,
				teachEngagementByChatId: telemetrySnap.teachEngagementByChatId,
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
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				tx.linkCourseMockSession(input);
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("prepare-cold-check-launch", (rawInput) => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
			const input = asInputObject(rawInput);
			const { todayIso, explicitTodayIso } = resolveRequestToday(input.todayIso, state);
			if (typeof input.topicId !== "string" || !input.topicId.trim()) {
				throw new Error("Hiányzó topicId.");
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

			const practiceSettings = resolvePracticeSettings(state);
			const metrics = calculateCourseMetrics(
				course,
				state.topics.filter((t) => t.courseId === course.id),
				todayIso,
			);
			const { sessions, sessionMap, propositionMap, propIdsByChatId } = buildGraphIndexes(ctx);
			const telemetrySnap = telemetryCache.getSnapshot(
				sessions,
				collectRelevantChatIds(state, externalSync),
				(id) => ctx.learning.getSession(id),
				todayIso,
				practiceSettings.dayStartHour,
			);

			const derivedSet = new Set<string>();
			for (const sessionId of topic.linkedSessionIds) {
				const derivedForChat = propIdsByChatId.get(sessionId);
				if (!derivedForChat) continue;
				for (const propId of derivedForChat) {
					derivedSet.add(propId);
				}
			}
			const nowMs = Date.now();
			const cardLoadNow =
				explicitTodayIso && todayIso !== getStudyDayKey(nowMs, practiceSettings.dayStartHour)
					? new Date(`${todayIso}T12:00:00`)
					: new Date(nowMs);
			const cardProjection = externalCardSync.readSnapshotProjection({
				now: cardLoadNow,
				courses: [
					{
						id: course.id,
						name: course.name,
						subjectAliases: course.subjectAliases,
						expired: metrics.daysUntilExam < 0,
					},
				],
				topics: [
					{
						id: topic.id,
						courseId: topic.courseId,
						linkedNodeIds: topic.linkedNodeIds,
						linkedSessionIds: topic.linkedSessionIds,
						derivedNodeIds: [...derivedSet],
					},
				],
			});

			const dashboard = buildInternalDashboardContext({
				state,
				todayIso,
				sessions,
				sessionMap,
				metricsByCourse: { [course.id]: metrics },
				getSession: (id) => ctx.learning.getSession(id),
				digestCache,
				externalSync,
				teachEngagementByChatId: telemetrySnap.teachEngagementByChatId,
				cardHealthByTopicId: cardProjection.topicHealthByTopicId,
				questions: qBankState.questions,
			});
			const targetKey = targetKeyOf({ kind: "topic", topicId: topic.id });
			const topicCtx = dashboard.contextsByKey.get(targetKey);
			const effectiveSessionIds = topicCtx?.projection.linkedSessionIds ?? topic.linkedSessionIds;

			const propIds = new Set<string>();
			for (const id of topic.linkedNodeIds) {
				if (propositionMap.has(id)) propIds.add(id);
			}
			for (const chatId of effectiveSessionIds) {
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

			const priorReason = resolveFreshAppliedProposalReason(
				topic.id,
				state.proposals,
				topicCtx?.digests,
			);
			const cardHealth = cardProjection.topicHealthByTopicId.get(topic.id);
			const wobblingNote = cardHealth?.isWobbling
				? `Kártya-jelzés: több friss elakadás a tételhez kötött kártyáknál (${cardHealth.recentAgainCount ?? 0}× Újra, ${cardHealth.relearningCount} újratanulás alatt).`
				: null;

			const prompt = buildColdCheckLaunchPrompt({
				course,
				topic,
				priorReason,
				wobblingNote,
			});

			return {
				courseId: course.id,
				courseName: course.name,
				topicId: topic.id,
				title: buildSessionTitle(`Hideg próba — ${course.name}`, topic.title),
				prompt,
				propositions,
				...(propositions.length > 0 ? { graphContext: { propositions } } : {}),
			};
		}),
	);

	unregisters.push(
		ctx.handle("link-cold-check-session", (rawInput): Promise<{ ok: true; link: ColdCheckSessionLink }> =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const link = tx.linkColdCheckSession({
					chatId: input.chatId as string,
					topicId: input.topicId as string,
					courseId: input.courseId as string,
					...(input.startedAt !== undefined ? { startedAt: input.startedAt as string } : {}),
					...(input.maxItems !== undefined ? { maxItems: input.maxItems as number } : {}),
					...(input.targetMinutes !== undefined ? { targetMinutes: input.targetMinutes as number } : {}),
				});
				return { ok: true as const, link };
			}),
		),
	);

	unregisters.push(
		ctx.handle("export-backup", (): ExportBackupResult => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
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
			store.transact((tx): ImportBackupResult => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				let parsedPayload: ExamPlannerBackupPayload | null = null;
				tx.importBackup(
					{ mode: input.mode, rawJson: input.rawJson },
					{
						collectValidTargetKeys: collectCurrentValidTargetKeys,
						onParsedPayload: (payload) => {
							parsedPayload = payload;
						},
					},
				);
				const snap = snapshotForRequest(resolved.explicitTodayIso ? resolved : resolveRequestToday(undefined));
				const report = parsedPayload
					? collectOverBudgetNotes(
							(parsedPayload as ExamPlannerBackupPayload).courses,
							(parsedPayload as ExamPlannerBackupPayload).topics,
						)
					: { overBudgetTopics: [], overBudgetCourses: [] };
				return {
					...snap,
					...(report.overBudgetTopics.length > 0 ? { overBudgetTopics: report.overBudgetTopics } : {}),
					...(report.overBudgetCourses.length > 0 ? { overBudgetCourses: report.overBudgetCourses } : {}),
				};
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
				store.syncFromDisk({ strictOnInvalid: false });
				const state = store.getState();
				const input = asInputObject(rawInput);
				const { todayIso } = resolveRequestToday(input.todayIso, state);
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

				const telemetrySnap = telemetryCache.getSnapshot(
					sessions,
					collectRelevantChatIds(state, externalSync),
					(id) => ctx.learning.getSession(id),
					todayIso,
					practiceSettings.dayStartHour,
				);
				const dashInternal = buildInternalDashboardContext({
					state,
					todayIso,
					sessions,
					sessionMap,
					metricsByCourse,
					getSession: (id) => ctx.learning.getSession(id),
					digestCache,
					externalSync,
					teachEngagementByChatId: telemetrySnap.teachEngagementByChatId,
					questions: qBankState.questions,
				});
				const { exams, calibration, validTargetKeys, topicMetaByKey } = buildRoadmapInputsFromDashboard({
					state,
					todayIso,
					dashInternal,
					telemetryEntries: telemetrySnap.entries,
				});
				const strategyDailyColdCheckCap = practiceSettings.dailyColdCheckCap ?? DEFAULT_DAILY_COLD_CHECK_CAP;
				const strategyColdCheckDueCount =
					(dashInternal.snapshot.heroColdCheckRows?.length ?? 0) +
					(dashInternal.snapshot.overflowColdCheckRows?.length ?? 0);
				const baseRoadmap = simulateMultiExamRoadmap({
					todayIso,
					exams,
					calibration,
					dailyPracticeCap: practiceSettings.dailyPracticeCap,
					totalDueTodayCount: dashInternal.snapshot.totalDuePracticeCount,
					dailyColdCheckCap: strategyDailyColdCheckCap,
					totalColdCheckDueTodayCount: strategyColdCheckDueCount,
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
								dailyColdCheckCap: strategyDailyColdCheckCap,
								totalColdCheckDueTodayCount: strategyColdCheckDueCount,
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
			store.transact((tx) => {
				const state = tx.state;
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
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

				tx.commit(withStatePreserved(state, { roadmapOverlay: overlay }));
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("reset-strategy-overlay", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				tx.commit(withStatePreserved(tx.state, { roadmapOverlay: null }));
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("dismiss-strategy-trigger", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				if (typeof input.triggerKey !== "string" || !input.triggerKey.trim()) {
					throw new Error("Hiányzó triggerKey.");
				}
				const prev = tx.state.roadmapOverlay;
				const overlay = validateRoadmapOverlay({
					appliedAt: prev?.appliedAt ?? new Date().toISOString(),
					summaryHu: prev?.summaryHu ?? "",
					triageAdvice: prev?.triageAdvice ?? null,
					effortWeights: prev?.effortWeights ?? {},
					dismissedTriggerKey: input.triggerKey.trim(),
				});
				tx.commit(withStatePreserved(tx.state, { roadmapOverlay: overlay }));
				return snapshotForRequest(resolved);
			}),
		),
	);

	// --- v4.1 Karcsú Vizsgakérdés-Bank RPC-k (külön question-bank.json tároló, 0 ai_variant!) ---
	unregisters.push(
		ctx.handle("get-question-bank", (rawInput): GetQuestionBankResult => {
			store.syncFromDisk({ strictOnInvalid: false });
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
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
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
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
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

				const validKeys = collectCurrentValidTargetKeys(tx.state);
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
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("update-style-profile", (rawInput) =>
			store.transact(() => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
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
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("delete-exam-question", (rawInput) =>
			store.transact(() => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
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
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("export-question-bank", (): ExportQuestionBankResult => {
			store.syncFromDisk({ strictOnInvalid: false });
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
			store.transact(() => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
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
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("dismiss-recovery-warning", (rawInput) =>
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				store.dismissRecoveryWarning();
				qBankRecoveryWarning = null;
				studyClipsRecoveryWarning = null;
				ctx.events.emit("state-changed", { revision: tx.state.revision });
				return snapshotForRequest(resolved);
			}),
		),
	);

	const assertPlannerSaveSafe = (opts?: { checkQuestionBank?: boolean; contextLabel?: string }): void => {
		if (ctx.signal.aborted) {
			throw new Error(
				opts?.contextLabel
					? `A plugin deaktiválva lett, ${opts.contextLabel} megszakítva.`
					: "A plugin deaktiválva lett, a mentés megszakítva.",
			);
		}
		if (store.hasExternalDiskChange()) {
			throw new Error(
				"Külső módosítás észlelve az exam-planner.json fájlban a mentés előtt; a felülírás megszakítva.",
			);
		}
		if (opts?.checkQuestionBank && questionBankStore.hasExternalDiskChange()) {
			throw new Error(
				"Külső módosítás észlelve a question-bank.json fájlban a mentés előtt; a felülírás megszakítva.",
			);
		}
	};

	// --- Fázis 3: Kanonikus forrás-tárolás & Heading/Oldal Index RPC-k ---
	unregisters.push(
		ctx.handle("save-course-source", (rawInput) =>
			store.transact((tx) => {
				const state = tx.state;
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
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

				assertPlannerSaveSafe();

				const writeBatch = sourceStore.beginWriteBatch();
				let savedRef: CourseSourceRef;
				try {
					if (input.kind === "md") {
						let mdText: string;
						if (typeof input.text === "string") {
							mdText = input.text;
						} else if (typeof input.dataBase64 === "string") {
							mdText = decodeBase64Strict(input.dataBase64, MAX_SOURCE_RAW_BYTES, "Markdown forrás").toString("utf8");
						} else {
							throw new Error("Markdown forráshoz text vagy dataBase64 tartalom szükséges.");
						}
						savedRef = writeBatch.stageMarkdownSource(courseId, {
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
						const totalPages =
							typeof input.totalPages === "number" && Number.isInteger(input.totalPages)
								? input.totalPages
								: undefined;
						savedRef = writeBatch.stagePdfSource(courseId, {
							...(explicitSourceId ? { sourceId: explicitSourceId } : {}),
							title,
							...(pdfBuffer !== undefined ? { pdfBuffer } : {}),
							...(markdown !== undefined ? { markdown } : {}),
							...(totalPages !== undefined ? { totalPages } : {}),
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
					validatePlannerStateForSave(nextState);
					assertPlannerSaveSafe();
					tx.commit(nextState, { emitStateChanged: false });
					try {
						writeBatch.commit();
					} catch (swapErr) {
						try {
							tx.rollbackCommit(state);
						} catch {
							// best-effort rollback
						}
						throw swapErr;
					}
				} catch (err) {
					writeBatch.rollback();
					throw err;
				}
				visionSearchCache.invalidateSource(courseId, savedRef.id);
				tx.emitStateChanged();
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("save-course-source-index", (rawInput) =>
			store.transact((tx) => {
				const state = tx.state;
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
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

				const totalPages =
					typeof input.totalPages === "number" && Number.isInteger(input.totalPages)
						? input.totalPages
						: undefined;

				assertPlannerSaveSafe();

				const writeBatch = sourceStore.beginWriteBatch();
				let updatedRef: CourseSourceRef;
				try {
					updatedRef = writeBatch.stageSourceIndex(
						courseId,
						existingSources[srcIdx]!,
						input.markdown,
						totalPages !== undefined ? { totalPages } : undefined,
					);
					const nextSources = [...existingSources];
					nextSources[srcIdx] = updatedRef;
					const nextCourses = [...state.courses];
					nextCourses[courseIdx] = {
						...course,
						sources: nextSources,
						updatedAt: new Date().toISOString(),
					};
					const nextState = withStatePreserved(state, { courses: nextCourses });
					validatePlannerStateForSave(nextState);
					assertPlannerSaveSafe();
					tx.commit(nextState, { emitStateChanged: false });
					try {
						writeBatch.commit();
					} catch (swapErr) {
						try {
							tx.rollbackCommit(state);
						} catch {
							// best-effort rollback
						}
						throw swapErr;
					}
				} catch (err) {
					writeBatch.rollback();
					throw err;
				}
				visionSearchCache.invalidateSource(courseId, updatedRef.id);
				tx.emitStateChanged();
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("delete-course-source", (rawInput) =>
			store.transact((tx) => {
				const state = tx.state;
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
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

				tx.commit(withStatePreserved(state, { courses: nextCourses, topics: nextTopics }));
				sourceStore.deleteSourceFiles(courseId, targetSource);
				visionSearchCache.invalidateSource(courseId, targetSource.id);
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("read-course-source-raw", (rawInput): ReadCourseSourceRawResult => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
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

	// --- B2: Chunkolt 25 MiB PDF forrásfeltöltés & -olvasás + Vision cache + Citáció-verifikátor ---
	unregisters.push(
		ctx.handle("save-course-source-begin", (rawInput): SourceUploadBeginResult => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
			const input = asInputObject(rawInput);
			if (typeof input.courseId !== "string" || !input.courseId.trim()) {
				throw new Error("Hiányzó courseId.");
			}
			const courseId = input.courseId.trim();
			const course = state.courses.find((c) => c.id === courseId);
			if (!course) {
				throw new Error(`Nem található tantárgy: "${courseId}".`);
			}
			const existingSources = course.sources ?? [];
			const explicitSourceId =
				typeof input.sourceId === "string" && input.sourceId.trim() ? input.sourceId.trim() : undefined;
			const isUpdate = explicitSourceId ? existingSources.some((s) => s.id === explicitSourceId) : false;
			if (!isUpdate && existingSources.length >= MAX_SOURCES_PER_COURSE) {
				throw new Error(`Egy tantárgyhoz legfeljebb ${MAX_SOURCES_PER_COURSE} forrás csatolható.`);
			}
			return sourceUploadManager.begin({
				courseId,
				...(explicitSourceId ? { sourceId: explicitSourceId } : {}),
				title: typeof input.title === "string" ? input.title : "",
				totalBytes: input.totalBytes as number,
				sha256: input.sha256 as string,
				...(typeof input.markdown === "string" ? { markdown: input.markdown } : {}),
				...(typeof input.totalPages === "number" ? { totalPages: input.totalPages } : {}),
			});
		}),
	);

	unregisters.push(
		ctx.handle("save-course-source-chunk", (rawInput): SourceUploadChunkResult => {
			const input = asInputObject(rawInput);
			return sourceUploadManager.appendChunk({
				uploadId: typeof input.uploadId === "string" ? input.uploadId : "",
				seq: input.seq as number,
				base64: input.base64 as string,
			});
		}),
	);

	unregisters.push(
		ctx.handle("save-course-source-abort", (rawInput): { aborted: boolean } => {
			const input = asInputObject(rawInput);
			const uploadId = typeof input.uploadId === "string" ? input.uploadId : "";
			return { aborted: sourceUploadManager.abort(uploadId) };
		}),
	);

	unregisters.push(
		ctx.handle("save-course-source-commit", (rawInput) =>
			store.transact((tx) => {
				const state = tx.state;
				const input = asInputObject(rawInput);
				const resolved = resolveRequestToday(input.todayIso);
				const uploadId = typeof input.uploadId === "string" ? input.uploadId.trim() : "";
				if (!uploadId) {
					throw new Error("Hiányzó uploadId.");
				}
				const committed = sourceUploadManager.commit({ uploadId });
				const courseIdx = state.courses.findIndex((c) => c.id === committed.courseId);
				if (courseIdx === -1) {
					throw new Error(`Nem található tantárgy: "${committed.courseId}".`);
				}
				const course = state.courses[courseIdx]!;
				const existingSources = course.sources ?? [];
				const isUpdate = committed.sourceId ? existingSources.some((s) => s.id === committed.sourceId) : false;
				if (!isUpdate && existingSources.length >= MAX_SOURCES_PER_COURSE) {
					throw new Error(`Egy tantárgyhoz legfeljebb ${MAX_SOURCES_PER_COURSE} forrás csatolható.`);
				}

				assertPlannerSaveSafe();

				const writeBatch = sourceStore.beginWriteBatch();
				let savedRef: CourseSourceRef;
				try {
					savedRef = writeBatch.stagePdfSource(committed.courseId, {
						...(committed.sourceId ? { sourceId: committed.sourceId } : {}),
						title: committed.title,
						pdfBuffer: committed.buffer,
						...(committed.markdown !== undefined ? { markdown: committed.markdown } : {}),
						...(committed.totalPages !== undefined ? { totalPages: committed.totalPages } : {}),
					});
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
					validatePlannerStateForSave(nextState);
					assertPlannerSaveSafe();
					tx.commit(nextState, { emitStateChanged: false });
					try {
						writeBatch.commit();
					} catch (swapErr) {
						try {
							tx.rollbackCommit(state);
						} catch {
							// best-effort rollback
						}
						throw swapErr;
					}
				} catch (err) {
					writeBatch.rollback();
					throw err;
				}
				visionSearchCache.invalidateSource(committed.courseId, savedRef.id);
				tx.emitStateChanged();
				return snapshotForRequest(resolved);
			}),
		),
	);

	unregisters.push(
		ctx.handle("read-course-source-chunk", (rawInput): ReadCourseSourceChunkResult => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
			const input = asInputObject(rawInput);
			if (typeof input.courseId !== "string" || !input.courseId.trim()) {
				throw new Error("Hiányzó courseId.");
			}
			if (typeof input.sourceId !== "string" || !input.sourceId.trim()) {
				throw new Error("Hiányzó sourceId.");
			}
			const courseId = input.courseId.trim();
			const sourceId = input.sourceId.trim();
			const offset = typeof input.offset === "number" ? input.offset : 0;
			const length = typeof input.length === "number" ? input.length : 4 * 1024 * 1024;
			const course = state.courses.find((c) => c.id === courseId);
			if (!course) {
				throw new Error(`Nem található tantárgy: "${courseId}".`);
			}
			const source = (course.sources ?? []).find((s) => s.id === sourceId);
			if (!source) {
				throw new Error(`Nem található forrás: "${sourceId}".`);
			}
			const chunk = sourceStore.readRawSourceChunk(courseId, source, offset, length);
			if (!chunk) {
				throw new Error(`A forrásfájl nem található a lemezen: "${source.title}".`);
			}
			return chunk;
		}),
	);

	unregisters.push(
		ctx.handle(
			"process-pdf-page-vision",
			async (
				rawInput,
			): Promise<{
				cached: boolean;
				sourceId: string;
				page: number;
				entry: VisionPageEntry;
			}> => {
				store.syncFromDisk({ strictOnInvalid: false });
				const state = store.getState();
				const input = asInputObject(rawInput);
				const courseId = typeof input.courseId === "string" ? input.courseId.trim() : "";
				const sourceId = typeof input.sourceId === "string" ? input.sourceId.trim() : "";
				const page = typeof input.page === "number" ? input.page : Number.NaN;
				const force = input.force === true;

				if (!courseId) throw new Error("Hiányzó courseId.");
				if (!sourceId) throw new Error("Hiányzó sourceId.");
				if (!Number.isInteger(page) || page < 1 || page > MAX_SOURCE_PDF_PAGES) {
					throw new Error(`Érvénytelen oldalszám (1..${MAX_SOURCE_PDF_PAGES} közötti egész szám szükséges).`);
				}
				const course = state.courses.find((c) => c.id === courseId);
				if (!course) throw new Error(`Nem található tantárgy: "${courseId}".`);
				const source = (course.sources ?? []).find((s) => s.id === sourceId);
				if (!source) throw new Error(`Nem található forrás: "${sourceId}".`);
				if (source.kind !== "pdf") {
					throw new Error("A Vision oldal-feldolgozás kizárólag PDF forrásokra támogatott.");
				}
				if (source.totalPages !== undefined && page > source.totalPages) {
					throw new Error(`A(z) ${page}. oldal tartományon kívül esik (1..${source.totalPages}).`);
				}

				const capturedSha256 = source.sha256.toLowerCase();

				// Cache-hit check BEFORE any AI call -> 0 AI tokens!
				if (!force) {
					const existingCache = readVisionPageCache(sourceStore, courseId, source.id, capturedSha256);
					const cachedEntry = existingCache?.pages[page];
					if (cachedEntry && cachedEntry.sourceSha256 === capturedSha256) {
						return {
							cached: true,
							sourceId: source.id,
							page,
							entry: cachedEntry,
						};
					}
				}

				const { output, modelLabel } = await runVisionPageExtraction({
					inference: ctx.inference,
					aiSettings: resolveAiSettings(state),
					sourceTitle: source.title,
					page,
					...(source.totalPages !== undefined ? { totalPages: source.totalPages } : {}),
					pngBase64: input.pngBase64,
					signal: ctx.signal,
				});
				if (ctx.signal.aborted) {
					throw new Error("A művelet megszakadt (plugin leállítva).");
				}

				const entry: VisionPageEntry = {
					page,
					markdown: output.markdown,
					figures: output.figures,
					processedAt: new Date().toISOString(),
					model: modelLabel,
					sourceSha256: capturedSha256,
				};

				return store.transact((tx) => {
					const latestCourse = tx.state.courses.find((c) => c.id === courseId);
					if (!latestCourse) {
						throw new Error(`A(z) "${courseId}" tantárgy törlődött a Vision feldolgozás közben.`);
					}
					const latestSource = (latestCourse.sources ?? []).find((s) => s.id === sourceId);
					if (!latestSource) {
						throw new Error(`A(z) "${sourceId}" forrás törlődött a Vision feldolgozás közben.`);
					}
					if (latestSource.kind !== "pdf") {
						throw new Error("A Vision oldal-feldolgozás kizárólag PDF forrásokra támogatott.");
					}
					if (latestSource.sha256.toLowerCase() !== capturedSha256) {
						throw new Error("A PDF forrás tartalma megváltozott a Vision feldolgozás közben; az elavult eredmény eldobva.");
					}
					if (latestSource.totalPages !== undefined && page > latestSource.totalPages) {
						throw new Error(`A(z) ${page}. oldal tartományon kívül esik (1..${latestSource.totalPages}).`);
					}

					upsertVisionPageCacheEntry(sourceStore, courseId, latestSource.id, latestSource.sha256, entry);
					visionSearchCache.invalidateSource(courseId, latestSource.id);
					return {
						cached: false,
						sourceId: latestSource.id,
						page,
						entry,
					};
				});
			},
		),
	);

	unregisters.push(
		ctx.handle("verify-source-citations", (rawInput): VerifySourceCitationsResponse => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
			const input = asInputObject(rawInput);
			const chatId = typeof input.chatId === "string" ? input.chatId.trim() : "";
			if (!chatId || !Array.isArray(input.citations)) {
				return { boundCourseId: null, results: {} };
			}

			// Resolve bound course for this chatId
			let boundCourse: Course | undefined;
			const coldLink = state.coldCheckSessions?.[chatId];
			if (coldLink) {
				boundCourse = state.courses.find((c) => c.id === coldLink.courseId);
			}
			if (!boundCourse) {
				const mockLink = state.courseMockSessions?.[chatId];
				if (mockLink) {
					boundCourse = state.courses.find((c) => c.id === mockLink.courseId);
				}
			}
			if (!boundCourse) {
				const matchedTopics = state.topics.filter((t) => t.linkedSessionIds.includes(chatId));
				const courseIds = new Set(matchedTopics.map((t) => t.courseId));
				if (courseIds.size === 1) {
					const cid = [...courseIds][0]!;
					boundCourse = state.courses.find((c) => c.id === cid);
				}
			}
			if (!boundCourse) {
				return { boundCourseId: null, results: {} };
			}

			const citations: CitationVerifyInputItem[] = [];
			for (const rawItem of input.citations.slice(0, MAX_VERIFY_CITATIONS_BATCH)) {
				if (!isPlainObject(rawItem)) continue;
				const title = typeof rawItem.title === "string" ? rawItem.title.trim() : "";
				const page = typeof rawItem.page === "number" ? rawItem.page : Number.NaN;
				if (!title || !Number.isInteger(page)) continue;
				citations.push({
					title,
					page,
					...(typeof rawItem.raw === "string" ? { raw: rawItem.raw } : {}),
					...(typeof rawItem.sourceIdHint === "string" && rawItem.sourceIdHint.trim()
						? { sourceIdHint: rawItem.sourceIdHint.trim() }
						: {}),
					...(typeof rawItem.quote === "string" && rawItem.quote.trim()
						? { quote: rawItem.quote.trim() }
						: {}),
					...(typeof rawItem.hash === "string" && rawItem.hash.trim()
						? { hash: rawItem.hash.trim() }
						: {}),
				});
			}

			const course = boundCourse;
			const results = verifyCitationsAgainstCourse({
				courseId: course.id,
				sources: course.sources ?? [],
				citations,
				loadSource: (src) => {
					const fullRef = (course.sources ?? []).find((s) => s.id === src.id);
					if (!fullRef) return null;
					const loaded = fullRef.indexed ? sourceStore.loadIndexedSource(course.id, fullRef) : null;
					const visionCache =
						fullRef.kind === "pdf"
							? readVisionPageCache(sourceStore, course.id, fullRef.id, fullRef.sha256)
							: null;
					return {
						rawText: loaded?.rawText ?? "",
						totalPages: loaded?.index.totalPages ?? fullRef.totalPages,
						suspectPages: loaded?.index.suspectPages,
						visionPages: visionCache?.pages,
					};
				},
			});

			return {
				boundCourseId: course.id,
				results,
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
			store.transact((tx) => {
				const input = asInputObject(rawInput);
				if (typeof input.uploadId !== "string" || !input.uploadId.trim()) {
					throw new Error("Hiányzó uploadId.");
				}
				const assertImportSaveSafe = (): void => {
					assertPlannerSaveSafe({
						checkQuestionBank: true,
						contextLabel: "a vizsgacsomag importja",
					});
				};
				const { todayIso } = resolveRequestToday(input.todayIso);
				const commitResult = bundleService.commitUpload(input.uploadId.trim());
				assertImportSaveSafe();
				const prevState = tx.state;
				const prevQBankState = qBankState;
				const applied = bundleService.applyImportedBundle({
					commitResult,
					state: prevState,
					qBankState: prevQBankState,
					todayIso,
					collectValidTargetKeys: collectCurrentValidTargetKeys,
					deferReplaceCleanup: true,
					deferDiskCommit: true,
				});
				let qBankSaved = false;
				let stateCommitted = false;
				try {
					assertImportSaveSafe();
					if (applied.qBankChanged) {
						questionBankStore.save(applied.nextQBankState);
						qBankState = applied.nextQBankState;
						qBankSaved = true;
					}
					tx.commit(applied.nextState, { emitStateChanged: false });
					stateCommitted = true;
					applied.commitDiskWrites();
				} catch (err) {
					if (stateCommitted) {
						try {
							tx.rollbackCommit(prevState);
						} catch {
							// best-effort rollback
						}
					}
					if (qBankSaved) {
						try {
							questionBankStore.save(prevQBankState);
							qBankState = prevQBankState;
						} catch {
							// best-effort rollback
						}
					}
					applied.rollbackDiskWrites();
					throw err;
				}
				applied.cleanupReplacedFiles();
				tx.emitStateChanged();
				return applied.result;
			}),
		),
	);

	unregisters.push(
		ctx.handle("bundle-export-begin", (rawInput): BundleExportBeginResult => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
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
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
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

	// --- v4.8.0 „Hasznos részek” (Study Clips) RPC-k ---
	unregisters.push(
		ctx.handle("resolve-clip-target", (rawInput): ResolveClipTargetResult => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
			const input = asInputObject(rawInput);
			const chatId = typeof input.chatId === "string" ? input.chatId.trim() : "";

			const coldCheckLink = chatId ? state.coldCheckSessions?.[chatId] : undefined;
			if (coldCheckLink) {
				const coldTopic = state.topics.find(
					(t) => t.id === coldCheckLink.topicId && t.courseId === coldCheckLink.courseId,
				);
				const coldCourse = state.courses.find((c) => c.id === coldCheckLink.courseId);
				if (coldTopic && coldCourse) {
					return {
						status: "auto",
						courseId: coldCourse.id,
						courseName: coldCourse.name,
						topicId: coldTopic.id,
						topicTitle: coldTopic.title,
					};
				}
			}

			const matched = chatId ? state.topics.filter((t) => t.linkedSessionIds.includes(chatId)) : [];
			if (matched.length === 1) {
				const topic = matched[0]!;
				const course = state.courses.find((c) => c.id === topic.courseId);
				if (course) {
					return {
						status: "auto",
						courseId: course.id,
						courseName: course.name,
						topicId: topic.id,
						topicTitle: topic.title,
					};
				}
			}

			const mockCourseId = chatId ? (state.courseMockSessions?.[chatId]?.courseId ?? null) : null;
			const suggestedCourseId =
				mockCourseId && state.courses.some((c) => c.id === mockCourseId)
					? mockCourseId
					: matched.length > 0 && state.courses.some((c) => c.id === matched[0]!.courseId)
						? matched[0]!.courseId
						: null;

			const courses = state.courses.map((course) => ({
				courseId: course.id,
				courseName: course.name,
				topics: state.topics
					.filter((t) => t.courseId === course.id)
					.sort((a, b) => a.order - b.order)
					.map((t) => ({
						topicId: t.id,
						topicTitle: t.title,
						order: t.order,
					})),
			}));

			return {
				status: "pick",
				reason: matched.length === 0 ? "unlinked" : "ambiguous",
				suggestedCourseId,
				matchedTopicIds: matched.map((t) => t.id),
				courses,
			};
		}),
	);

	unregisters.push(
		ctx.handle("save-study-clip", (rawInput) =>
			store.transact((tx): SaveStudyClipResult => {
				const input = asInputObject(rawInput);
				const courseId = typeof input.courseId === "string" ? input.courseId.trim() : "";
				const topicId = typeof input.topicId === "string" ? input.topicId.trim() : "";
				if (!courseId || !topicId) {
					throw new Error("Hiányzó courseId vagy topicId.");
				}
				const course = tx.state.courses.find((c) => c.id === courseId);
				if (!course) {
					throw new Error(`Nem található tantárgy: "${courseId}".`);
				}
				const topic = tx.state.topics.find((t) => t.id === topicId && t.courseId === courseId);
				if (!topic) {
					throw new Error(`Nem található tétel a megadott tantárgyban: "${topicId}".`);
				}
				if (studyClipsState.clips.length >= MAX_STUDY_CLIPS_TOTAL) {
					throw new Error(`Elérted a maximális mentésszámot (${MAX_STUDY_CLIPS_TOTAL}).`);
				}
				const existingTopicCount = studyClipsState.clips.filter((c) => c.topicId === topicId).length;
				if (existingTopicCount >= MAX_STUDY_CLIPS_PER_TOPIC) {
					throw new Error(`Egy tételhez legfeljebb ${MAX_STUDY_CLIPS_PER_TOPIC} mentés tartozhat.`);
				}
				if (!Array.isArray(input.blocks) || input.blocks.length === 0 || input.blocks.length > MAX_CLIP_BLOCKS) {
					throw new Error(`A mentés blokkjainak száma 1..${MAX_CLIP_BLOCKS} között kell legyen.`);
				}

				const sourceChatId =
					typeof input.sourceChatId === "string" && input.sourceChatId.trim() ? input.sourceChatId.trim() : undefined;
				const sourceMessageId =
					typeof input.sourceMessageId === "string" && input.sourceMessageId.trim()
						? input.sourceMessageId.trim()
						: undefined;

				const mermaidCache = new Map<string, string[]>();
				const getMermaidsFor = (msgId: string): string[] => {
					if (!sourceChatId || !msgId) return [];
					let cached = mermaidCache.get(msgId);
					if (!cached) {
						cached = resolveMermaidBlocksFromSession((id) => ctx.learning.getSession(id), sourceChatId, msgId);
						mermaidCache.set(msgId, cached);
					}
					return cached;
				};

				const writtenImageIds: string[] = [];
				try {
					const rawResolved: StudyClipBlock[] = [];
					let imageCount = 0;

					for (const item of input.blocks) {
						if (!isPlainObject(item) || typeof item.kind !== "string") {
							throw new Error("Érvénytelen bejövő clip blokk.");
						}
						if (item.kind === "markdown") {
							const md = sanitizeClipMarkdown(item.markdown);
							if (md) {
								rawResolved.push({ kind: "markdown", markdown: md });
							}
						} else if (item.kind === "mermaid-ref") {
							const idx =
								typeof item.index === "number" && Number.isSafeInteger(item.index) && item.index >= 0
									? item.index
									: -1;
							const msgId =
								typeof item.sourceMessageId === "string" && item.sourceMessageId.trim()
									? item.sourceMessageId.trim()
									: (sourceMessageId ?? "");
							const mermaids = idx >= 0 ? getMermaidsFor(msgId) : [];
							const src = idx >= 0 && idx < mermaids.length ? mermaids[idx] : undefined;
							if (src) {
								rawResolved.push({ kind: "markdown", markdown: wrapMermaidFence(src) });
							} else if (typeof item.fallbackText === "string" && item.fallbackText.trim()) {
								const fb = sanitizeClipMarkdown(item.fallbackText);
								if (fb) rawResolved.push({ kind: "markdown", markdown: fb });
							}
						} else if (item.kind === "image-upload") {
							imageCount += 1;
							if (imageCount > MAX_CLIP_IMAGES_PER_CLIP) {
								throw new Error(`Egy mentés legfeljebb ${MAX_CLIP_IMAGES_PER_CLIP} képet tartalmazhat.`);
							}
							const savedImg = studyClipStore.saveImage(item.dataBase64 as string);
							writtenImageIds.push(savedImg.imageId);
							const imgBlock: StudyClipBlock = {
								kind: "image",
								imageId: savedImg.imageId,
								mime: savedImg.mime,
							};
							if (typeof item.width === "number" && Number.isFinite(item.width) && item.width > 0) {
								imgBlock.width = Math.round(item.width);
							}
							if (typeof item.height === "number" && Number.isFinite(item.height) && item.height > 0) {
								imgBlock.height = Math.round(item.height);
							}
							const alt = sanitizeClipAlt(item.alt);
							if (alt) imgBlock.alt = alt;
							rawResolved.push(imgBlock);
						} else {
							throw new Error(`Ismeretlen bejövő clip blokk típus: ${item.kind}`);
						}
					}

					const mergedBlocks = mergeAdjacentMarkdownBlocks(rawResolved);
					if (mergedBlocks.length === 0) {
						throw new Error("Üres kijelölés nem menthető.");
					}
					if (mergedBlocks.length > MAX_CLIP_BLOCKS) {
						throw new Error(`A mentés legfeljebb ${MAX_CLIP_BLOCKS} blokkot tartalmazhat.`);
					}
					const totalChars = mergedBlocks.reduce(
						(sum, b) => sum + (b.kind === "markdown" ? b.markdown.length : 0),
						0,
					);
					if (totalChars > MAX_CLIP_TOTAL_CHARS) {
						throw new Error(`A mentés szövege meghaladja a(z) ${MAX_CLIP_TOTAL_CHARS} karakteres korlátot.`);
					}

					const now = new Date().toISOString();
					const clip: StudyClip = {
						id: randomUUID(),
						courseId,
						topicId,
						blocks: mergedBlocks,
						searchText: buildClipSearchText(mergedBlocks),
						...(sourceChatId ? { sourceChatId } : {}),
						...(sourceMessageId ? { sourceMessageId } : {}),
						createdAt: now,
						updatedAt: now,
					};

					const nextClipsState: StudyClipsState = {
						version: STUDY_CLIPS_VERSION,
						revision: studyClipsState.revision + 1,
						clips: [...studyClipsState.clips, clip],
					};
					commitStudyClips(nextClipsState, { courseId, topicId, clipId: clip.id });

					return {
						clip,
						courseName: course.name,
						topicTitle: topic.title,
						summary: summarizeStudyClips(studyClipsState),
					};
				} catch (err) {
					if (writtenImageIds.length > 0) {
						studyClipStore.deleteImageFiles(writtenImageIds);
					}
					throw err;
				}
			}),
		),
	);

	unregisters.push(
		ctx.handle("get-study-clips", (rawInput): GetStudyClipsResult => {
			store.syncFromDisk({ strictOnInvalid: false });
			const state = store.getState();
			const input = asInputObject(rawInput);
			const courseId = typeof input.courseId === "string" ? input.courseId.trim() : "";
			if (!courseId) {
				throw new Error("Hiányzó courseId.");
			}
			const topicOrderById = new Map<string, number>();
			for (const t of state.topics) {
				if (t.courseId === courseId) {
					topicOrderById.set(t.id, t.order);
				}
			}
			const clips = studyClipsState.clips
				.filter((c) => c.courseId === courseId)
				.slice()
				.sort((a, b) => {
					const oa = topicOrderById.get(a.topicId) ?? Number.MAX_SAFE_INTEGER;
					const ob = topicOrderById.get(b.topicId) ?? Number.MAX_SAFE_INTEGER;
					if (oa !== ob) return oa - ob;
					return a.createdAt.localeCompare(b.createdAt);
				});
			return {
				courseId,
				clips,
				summary: summarizeStudyClips(studyClipsState),
			};
		}),
	);

	unregisters.push(
		ctx.handle("move-study-clip", (rawInput) =>
			store.transact((tx): MoveStudyClipResult => {
				const input = asInputObject(rawInput);
				const clipId = typeof input.clipId === "string" ? input.clipId.trim() : "";
				const targetCourseId = typeof input.targetCourseId === "string" ? input.targetCourseId.trim() : "";
				const targetTopicId = typeof input.targetTopicId === "string" ? input.targetTopicId.trim() : "";
				if (!clipId || !targetCourseId || !targetTopicId) {
					throw new Error("Hiányzó clipId, targetCourseId vagy targetTopicId.");
				}
				const targetCourse = tx.state.courses.find((c) => c.id === targetCourseId);
				if (!targetCourse) {
					throw new Error(`Nem található cél tantárgy: "${targetCourseId}".`);
				}
				const targetTopic = tx.state.topics.find(
					(t) => t.id === targetTopicId && t.courseId === targetCourseId,
				);
				if (!targetTopic) {
					throw new Error(`Nem található cél tétel a megadott tantárgyban: "${targetTopicId}".`);
				}

				const idx = studyClipsState.clips.findIndex((c) => c.id === clipId);
				if (idx === -1) {
					throw new Error(`Nem található mentés: "${clipId}".`);
				}
				const existing = studyClipsState.clips[idx]!;
				if (existing.courseId !== targetCourseId || existing.topicId !== targetTopicId) {
					const targetCount = studyClipsState.clips.filter((c) => c.topicId === targetTopicId).length;
					if (targetCount >= MAX_STUDY_CLIPS_PER_TOPIC) {
						throw new Error(`A cél tétel elérte a maximális mentésszámot (${MAX_STUDY_CLIPS_PER_TOPIC}).`);
					}
				}

				const updated: StudyClip = {
					...existing,
					courseId: targetCourseId,
					topicId: targetTopicId,
					updatedAt: new Date().toISOString(),
				};
				const nextClips = studyClipsState.clips.slice();
				nextClips[idx] = updated;
				commitStudyClips(
					{
						version: STUDY_CLIPS_VERSION,
						revision: studyClipsState.revision + 1,
						clips: nextClips,
					},
					{ courseId: targetCourseId, topicId: targetTopicId, clipId },
				);

				return {
					clip: updated,
					summary: summarizeStudyClips(studyClipsState),
				};
			}),
		),
	);

	unregisters.push(
		ctx.handle("delete-study-clip", (rawInput) =>
			store.transact((): DeleteStudyClipResult => {
				const input = asInputObject(rawInput);
				const clipId = typeof input.clipId === "string" ? input.clipId.trim() : "";
				if (!clipId) {
					throw new Error("Hiányzó clipId.");
				}
				const removed = studyClipsState.clips.find((c) => c.id === clipId);
				if (!removed) {
					return {
						deleted: false,
						clipId,
						summary: summarizeStudyClips(studyClipsState),
					};
				}
				const remaining = studyClipsState.clips.filter((c) => c.id !== clipId);
				const orphanedImageIds = collectOrphanedImageIds([removed], remaining);
				commitStudyClips(
					{
						version: STUDY_CLIPS_VERSION,
						revision: studyClipsState.revision + 1,
						clips: remaining,
					},
					{ courseId: removed.courseId, topicId: removed.topicId, clipId },
				);
				studyClipStore.deleteImageFiles(orphanedImageIds);

				return {
					deleted: true,
					clipId,
					summary: summarizeStudyClips(studyClipsState),
				};
			}),
		),
	);

	unregisters.push(
		ctx.handle("get-clip-image", (rawInput): GetClipImageResult => {
			store.syncFromDisk({ strictOnInvalid: false });
			const input = asInputObject(rawInput);
			const imageId = typeof input.imageId === "string" ? input.imageId.trim() : "";
			if (!imageId) {
				throw new Error("Hiányzó imageId.");
			}
			let expectedMime: GetClipImageResult["mime"] | undefined;
			for (const clip of studyClipsState.clips) {
				for (const block of clip.blocks) {
					if (block.kind === "image" && block.imageId === imageId) {
						expectedMime = block.mime;
						break;
					}
				}
				if (expectedMime) break;
			}
			return studyClipStore.readImage(imageId, expectedMime);
		}),
	);

	return () => {
		momentumEngine.dispose();
		for (const unregister of unregisters) {
			unregister();
		}
		bundleService.dispose();
		sourceUploadManager.dispose();
		digestCache.dispose();
		telemetryCache.dispose();
		momentumSessionCache.clear();
		visionSearchCache.clear();
	};
}
