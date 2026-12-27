import type { ChatKind } from "learnharness-plugin-api";

export type TopicStatus = "not_started" | "in_progress" | "understood" | "needs_review";
export type ConfidenceLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
export type LegacyConfidenceLevel = 1 | 2 | 3 | 4 | 5;
export type PaceStatus = "empty" | "done" | "expired" | "urgent" | "behind" | "on_track";

export const TOPIC_STATUSES: readonly TopicStatus[] = [
	"not_started",
	"in_progress",
	"understood",
	"needs_review",
] as const;

export const CONFIDENCE_LEVELS: readonly ConfidenceLevel[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
export const LEGACY_CONFIDENCE_LEVELS: readonly LegacyConfidenceLevel[] = [1, 2, 3, 4, 5] as const;
export const CONFIDENCE_SCALE_MAX = 10 as const;
export const LEGACY_CONFIDENCE_SCALE_MAX = 5 as const;
export const TEACH_ONLY_CONFIDENCE_CAP = 6 as const;
export const HIGH_SELF_CONFIDENCE_THRESHOLD = 7 as const;
export const EXAM_PLANNER_STATE_VERSION = 2 as const;

export const MAX_COURSES = 100;
export const MAX_TOPICS = 5000;
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
export const MAX_COURSE_NAME_LEN = 120;
export const MAX_TOPIC_TITLE_LEN = 300;
export const MAX_TOPIC_NOTES_LEN = 32_000;
export const MAX_TOPIC_MANDATORY_MINIMUM_LEN = 2_000;
export const MAX_TOPIC_DEEPENING_EXTRAS_LEN = 2_000;
export const MAX_COURSE_NOTES_LEN = 12_000;
export const LAUNCH_TOPIC_NOTES_BUDGET = 8_000;
export const LAUNCH_COURSE_NOTES_BUDGET = 4_000;
export const CONTEXT_MULTI_TOPIC_NOTE_SNIPPET = 600;
export const MAX_MISTAKE_CONCEPT_CHARS = 100;
export const MAX_MISTAKE_WHY_CHARS = 160;
export const MAX_MISTAKE_AVOID_CHARS = 160;
export const MAX_MISTAKE_CAUSE_CHARS = 40;
export const MAX_MISTAKE_SUBJECT_CHARS = 60;
export const SINGLE_TOPIC_MISTAKES_MAX_ENTRIES = 5;
export const SINGLE_TOPIC_MISTAKES_MAX_CHARS = 1_200;
export const COURSE_MOCK_MISTAKES_MAX_ENTRIES = 8;
export const COURSE_MOCK_MISTAKES_MAX_CHARS = 1_600;
export const PRE_EXAM_MISTAKE_WINDOW_DAYS = 14;
export const MAX_COURSE_MOCK_SESSIONS = 200;
export const MAX_COLD_CHECK_SESSIONS = 400;
export const COLD_CHECK_MIN_SEPARATION_MS = 6 * 3_600_000;
export const COLD_CHECK_DEFAULT_MAX_ITEMS = 3;
export const COLD_CHECK_DEFAULT_TARGET_MINUTES = 8;
export const COURSE_MOCK_COURSE_NOTES_BUDGET = 2_000;
export const COURSE_MOCK_TOPICS_BUDGET = 2_400;
export const MAX_BUFFER_DAYS = 365;
export const MAX_DAILY_TARGET = 100;
export const DEFAULT_BUFFER_DAYS = 3;
export const DEFAULT_DAILY_TARGET = 0;
export const BACKUP_FORMAT = "learnharness-exam-planner-backup" as const;
export const MIN_EFFORT_WEIGHT = 0.5;
export const MAX_EFFORT_WEIGHT = 3.0;
export const MAX_ROADMAP_OVERLAY_WEIGHTS = 5000;
export const MAX_ROADMAP_OVERLAY_TEXT_LEN = 2000;
export const MAX_TRIGGER_KEY_LEN = 256;
export const MAX_QUESTION_BANK_BYTES = 4 * 1024 * 1024;
export const MAX_QUESTIONS_PER_CONTAINER = 1000;
export const MAX_STYLE_PROFILE_LEN = 1000;
export const LEGACY_MAX_STYLE_PROFILE_LEN = 1000;
export const MAX_QUESTION_IMAGE_REF_LEN = 256;
export const MAX_QUESTION_USAGE_BYTES = 2 * 1024 * 1024;
export const QUESTION_BANK_BACKUP_FORMAT = "learnharness-exam-planner-question-bank" as const;

export const MAX_SOURCES_PER_COURSE = 50;
export const MAX_SOURCE_ANCHORS_PER_TOPIC = 20;
export const MAX_SOURCE_TITLE_LEN = 200;
export const MAX_SOURCE_REL_PATH_LEN = 256;
export const MAX_SOURCE_ANCHOR_HEADING_LEN = 300;
export const MAX_SOURCE_ANCHOR_NOTE_LEN = 500;
export const MAX_SOURCE_RAW_BYTES = 25 * 1024 * 1024;
export const MAX_RAW_SOURCE_READ_BYTES = 16 * 1024 * 1024;
export const MAX_SOURCE_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
export const MAX_SOURCE_PDF_PAGES = 1000;
export const MAX_ASSET_BATCH_ITEMS = 10;
export const MAX_ASSET_BATCH_BYTES = 10 * 1024 * 1024;
export const MAX_SUBJECT_ALIASES = 10;
export const MAX_SUBJECT_ALIAS_LEN = 80;

export const MAX_PROPOSAL_REASON_LEN = 500;
export const MAX_PROPOSAL_NOTE_APPEND_LEN = 4_000;
export const MAX_PROPOSAL_FLASHCARD_CANDIDATES = 5;
export const MAX_FLASHCARD_CANDIDATE_FRONT_LEN = 200;
export const MAX_FLASHCARD_CANDIDATE_BACK_LEN = 400;
export const MAX_PROPOSAL_PRACTICE_FOCUS_LEN = 300;
export const MAX_PROPOSAL_CLAMPED_REASON_LEN = 300;
export const MAX_PENDING_PROPOSALS = 50;
export const MAX_CLOSED_PROPOSALS = 100;
export const MAX_SYLLABUS_RAW_CHARS = 300_000;
export const MAX_SYLLABUS_IMPORT_TOPICS = 500;
export const MAX_SESSION_TITLE_LEN = 72;
export const MAX_GRAPH_CONTEXT_PICKS = 64;

export const MAX_PATH_CONFIGS = 100;
export const MAX_EXTERNAL_LINK_KEYS = 5000;
export const MAX_EXTERNAL_SESSION_LINKS_PER_KEY = 200;
export const DEFAULT_DAILY_PRACTICE_CAP = 3;
export const MIN_DAILY_PRACTICE_CAP = 1;
export const MAX_DAILY_PRACTICE_CAP = 4;
export const DEFAULT_DAILY_COLD_CHECK_CAP = 4;
export const MIN_DAILY_COLD_CHECK_CAP = 1;
export const MAX_DAILY_COLD_CHECK_CAP = 8;
export const COLD_CHECK_UNIT_TEU = 0.15;
export const DEFAULT_TARGET_RETENTION = 0.87;
export const MIN_TARGET_RETENTION = 0.8;
export const MAX_TARGET_RETENTION = 0.97;
export const DEFAULT_DAY_START_HOUR = 4;
export const DEFAULT_DAILY_MOMENTUM_BUDGET_MINUTES = 90;
export const MIN_DAILY_MOMENTUM_BUDGET_MINUTES = 30;
export const MAX_DAILY_MOMENTUM_BUDGET_MINUTES = 480;
export const MAX_MOMENTUM_PAUSES = 200;
export const MOMENTUM_AWAY_MIN_MS = 10_000;
export const MAX_MOMENTUM_AWAY_INTERVALS = 200;
export const MAX_MOMENTUM_AWAY_BATCH = 50;
export const MOMENTUM_MICRO_GLANCE_MIN_MS = 1_000;
export const MAX_MOMENTUM_MICRO_GLANCES = 1_000;
export const MAX_MOMENTUM_OPENS_PER_DAY = 500;
export const MAX_MOMENTUM_SEEN_BOOT_IDS = 32;
export const MAX_MOMENTUM_SEEN_BATCH_IDS = 128;
export const MAX_MOMENTUM_DAILY_HISTORY = 30;
export const FOCUS_REPORT_SCHEMA_VERSION = 1 as const;
export const FOCUS_REPORT_FILENAME = "focus-report.json" as const;
export const MAX_FOCUS_REPORT_BYTES = 16_384;
export const MAX_REPORT_AWAY_INTERVALS = 80;

export interface MomentumPauseInterval {
	startMs: number;
	endMs: number | null;
}

export interface MomentumAwayInterval {
	startMs: number;
	endMs: number;
}

export interface MomentumFocusMetrics {
	currentFocusBlockMinutes: number;
	longestFocusBlockMinutes: number;
	interruptionCount: number;
	awayMinutes: number;
}

export interface MomentumDailyRollup {
	day: string;
	activeMin: number;
	bestFocusMin: number;
	awayCount: number;
	awayMin: number;
	microGlanceCount: number;
	appOpenCount: number;
	lessonOpenCount: number;
	completedTeu: number;
	progressPct: number;
	pacePct: number;
	paceMultiplier: number;
	tier: MomentumTierId;
}

export interface FocusReportAwayItem {
	startIso: string;
	endIso: string;
	durSec: number;
}

export interface ExternalCardsTodaySummary {
	reviewedCount: number;
	dueCount: number;
	relearningCount: number;
	againCount: number;
}

export interface FocusReportToday {
	activeMin: number;
	currentFocusMin: number;
	bestFocusMin: number;
	awayCount: number;
	awayMin: number;
	microGlanceCount: number;
	appOpenCount: number;
	lessonOpenCount: number;
	completedTeu: number;
	targetTeu: number;
	progressPct: number;
	pacePct: number;
	paceMultiplier: number;
	tier: MomentumTierId;
	paused: boolean;
	pillHidden: boolean;
	externalCardsToday?: ExternalCardsTodaySummary;
	awayIntervals: FocusReportAwayItem[];
}

export interface FocusReportRolling7d {
	daysTracked: number;
	avgActiveMin: number;
	avgBestFocusMin: number;
	avgAwayCount: number;
	avgMicroGlanceCount: number;
	totalAppOpens: number;
	totalLessonOpens: number;
}

export interface FocusReport {
	schemaVersion: typeof FOCUS_REPORT_SCHEMA_VERSION;
	generatedAt: string;
	studyDay: string;
	today: FocusReportToday;
	rolling7d: FocusReportRolling7d;
	dailyHistory: MomentumDailyRollup[];
}

export interface MomentumPersistedState {
	studyDay: string;
	resetAtMs?: number;
	dayStartReadinessPct?: number;
	pauses: MomentumPauseInterval[];
	awayIntervals?: MomentumAwayInterval[];
	microGlanceCount?: number;
	appOpenCount?: number;
	lessonOpenCount?: number;
	seenBootIds?: string[];
	todayRollup?: MomentumDailyRollup;
	dailyHistory?: MomentumDailyRollup[];
	soundEnabled?: boolean;
	pillHidden?: boolean;
	dailyMinutesBudget?: number;
}

export type MomentumSoundCue =
	| "very_behind"
	| "normal"
	| "accelerated"
	| "ultra"
	| "godlike"
	| "overcharge";

export type ReadMomentumSoundResult = {
	mime: string;
	base64: string;
} | null;

export type MomentumTierId =
	| "very_behind"
	| "behind"
	| "normal"
	| "accelerated"
	| "ultra"
	| "godlike";

export interface MomentumTierDescriptor {
	id: MomentumTierId;
	fullLabel: string;
	pillSuffix: string;
	accent: string;
	isHighTier: boolean;
}

export interface MomentumHelperFriction {
	active: boolean;
	minutes: number;
	message: string | null;
}

export interface MomentumSnapshot {
	studyDay: string;
	computedAtMs: number;
	resetAtMs?: number;
	activeChatId: string | null;
	paused: boolean;
	soundEnabled: boolean;
	pillHidden: boolean;
	isWarmup: boolean;
	hasActiveExams: boolean;
	activeMinutes: number;
	todayTargetMinutes: number;
	todayProgressTEU: number;
	paceProgressTEU?: number;
	todayTargetTEU: number;
	todayProgressPct: number;
	todayRingPct: number;
	isOvercharged: boolean;
	activeVelocity: number;
	baselineVelocity: number;
	requiredExamVelocity: number | null;
	historicalVelocity: number;
	vsPersonalPct: number | null;
	checkAccuracyFactor: number;
	passedChecks: number;
	totalChecks: number;
	cleanStreak: number;
	studyPaceMultiplier?: number;
	schedulePaceMultiplier?: number | null;
	scheduleElapsedPct?: number | null;
	scheduleDonePct?: number | null;
	scheduleWindowMinutes?: number | null;
	scheduleElapsedMinutes?: number | null;
	scheduleDayEndMs?: number | null;
	paceMultiplier: number;
	pacePct: number;
	tier: MomentumTierDescriptor;
	pillLabel: string;
	examReadinessPct: number | null;
	todayDeltaPct: number | null;
	helperFriction: MomentumHelperFriction;
	focus: MomentumFocusMetrics;
	externalCardsToday?: ExternalCardsTodaySummary;
}

export interface GetMomentumInput {
	activeChatId?: string | null;
	todayIso?: string;
}

export interface UpdateMomentumStateInput {
	action:
		| "toggle-pause"
		| "set-pause"
		| "set-sound"
		| "set-budget"
		| "toggle-hidden"
		| "record-away"
		| "record-telemetry"
		| "reset-today";
	paused?: boolean;
	soundEnabled?: boolean;
	pillHidden?: boolean;
	dailyMinutesBudget?: number;
	awayIntervals?: MomentumAwayInterval[];
	microGlances?: MomentumAwayInterval[];
	neutralPauses?: MomentumAwayInterval[];
	appOpenDelta?: number;
	lessonOpenDelta?: number;
	bootId?: string;
	batchId?: string;
	activeChatId?: string | null;
	todayIso?: string;
}

export interface PathOverlayConfig {
	examDate: string | null;
	bufferDays: number;
	dailyTarget: number;
	hidden: boolean;
	color?: string;
}

export interface PracticeFsrsSettings {
	dailyPracticeCap: number;
	dailyColdCheckCap?: number;
	targetRetention: number;
	dayStartHour: number;
}

export const DEFAULT_PRACTICE_SETTINGS: PracticeFsrsSettings = {
	dailyPracticeCap: DEFAULT_DAILY_PRACTICE_CAP,
	dailyColdCheckCap: DEFAULT_DAILY_COLD_CHECK_CAP,
	targetRetention: DEFAULT_TARGET_RETENTION,
	dayStartHour: DEFAULT_DAY_START_HOUR,
};

export type ColdCheckOutcome = "green" | "isolated_fact_gap" | "structural_error";
export const COLD_CHECK_OUTCOMES: readonly ColdCheckOutcome[] = [
	"green",
	"isolated_fact_gap",
	"structural_error",
] as const;

export interface FlashcardCandidate {
	front: string;
	back: string;
}

export interface ColdCheckSessionLink {
	chatId: string;
	topicId: string;
	courseId: string;
	startedAt: string;
	maxItems: number;
	targetMinutes: number;
	createdAt: string;
}

export type PracticeRating = 1 | 2 | 3 | 4;
export type PracticeBadge = "due_today" | "tomorrow" | "ok";
export type PracticeReasonTag = "before_exam" | "first_practice" | "recent_mistake" | "due";
export type TopicEvidenceLevel = "none" | "reading_only" | "assisted" | "independent";

export interface TopicEvidenceSummary {
	level: TopicEvidenceLevel;
	independentCount: number;
	totalPracticeCount: number;
	hasOpenRetest: boolean;
	hasSevereMistake: boolean;
	fullPracticeCount?: number;
	coldCheckCount?: number;
	lastCheckKind?: "cold_check" | "practice" | null;
}
export type PracticeTarget =
	| { kind: "topic"; topicId: string }
	| { kind: "path-node"; pathId: string; nodeId: string };

export interface FsrsSchedule {
	due: number;
	dueDay?: string;
	stability: number;
	difficulty: number;
	elapsed_days: number;
	scheduled_days: number;
	reps: number;
	lapses: number;
	learning_steps: number;
	state: 0 | 1 | 2 | 3;
	last_review: number | null;
}

export interface ExamPlannerModelRef {
	provider: string;
	id: string;
}

export interface ExamPlannerAiSettings {
	extractorModel: ExamPlannerModelRef | null;
	autoStatusOnLaunch: boolean;
}

export const DEFAULT_AI_SETTINGS: ExamPlannerAiSettings = {
	extractorModel: null,
	autoStatusOnLaunch: true,
};

export type ProposalStatus = "pending" | "applied" | "dismissed";

export const PROPOSAL_STATUSES: readonly ProposalStatus[] = ["pending", "applied", "dismissed"] as const;

export interface TopicProgressProposal {
	id: string;
	status: ProposalStatus;
	chatId: string;
	toolCallId: string;
	topicId: string;
	courseId: string;
	topicTitleSnapshot: string;
	courseNameSnapshot: string;
	beforeStatus: TopicStatus;
	beforeConfidence: ConfidenceLevel;
	proposedStatus: TopicStatus;
	proposedConfidence: ConfidenceLevel;
	noteAppend: string;
	reason: string;
	linkCurrentSession: boolean;
	appliedStatus?: TopicStatus;
	appliedConfidence?: ConfidenceLevel;
	coldCheckOutcome?: ColdCheckOutcome;
	flashcardCandidates?: FlashcardCandidate[];
	practiceFocus?: string;
	mandatoryMinimumVerified?: boolean;
	deepeningDeferred?: boolean;
	clampedReason?: string;
	createdAt: string;
	updatedAt: string;
}

export const COURSE_COLOR_PALETTE: readonly string[] = [
	"#3b82f6",
	"#22c55e",
	"#f59e0b",
	"#ef4444",
	"#a855f7",
	"#06b6d4",
	"#ec4899",
	"#14b8a6",
] as const;

export type CourseSourceKind = "md" | "pdf";

export interface CourseSourceRef {
	id: string;
	title: string;
	relPath: string;
	indexRelPath: string;
	kind: CourseSourceKind;
	sha256: string;
	indexed: boolean;
	totalPages?: number;
	sectionCount?: number;
	addedAt: string;
}

export interface SourceAnchor {
	sourceId: string;
	heading?: string;
	pageStart?: number;
	pageEnd?: number;
	note?: string;
}

export type CourseLearningDepth = "core" | "deep";
export type CourseLearningPace = "normal" | "sprint";

export const COURSE_LEARNING_DEPTHS: readonly CourseLearningDepth[] = ["core", "deep"] as const;
export const COURSE_LEARNING_PACES: readonly CourseLearningPace[] = ["normal", "sprint"] as const;

export const CROSS_TOPIC_OVERLAP_MAX_ITEMS = 8;
export const CROSS_TOPIC_OVERLAP_MAX_CHARS = 1_200;

export interface Course {
	id: string;
	name: string;
	color: string;
	examDate: string;
	bufferDays: number;
	dailyTarget: number;
	courseNotes?: string;
	learningDepth?: CourseLearningDepth;
	learningPace?: CourseLearningPace;
	strictGrounding?: boolean;
	sources?: CourseSourceRef[];
	linkedPathId?: string;
	subjectAliases?: string[];
	createdAt: string;
	updatedAt: string;
}

export interface Topic {
	id: string;
	courseId: string;
	order: number;
	title: string;
	status: TopicStatus;
	confidence: ConfidenceLevel;
	notes: string;
	lastReviewedAt: string | null;
	linkedSessionIds: string[];
	linkedNodeIds: string[];
	sourceAnchors?: SourceAnchor[];
	mandatoryMinimum?: string;
	deepeningExtras?: string;
	deepeningDeferred?: boolean;
	createdAt: string;
	updatedAt: string;
}

export interface RoadmapOverlayState {
	appliedAt: string;
	summaryHu: string;
	triageAdvice: string | null;
	effortWeights: Record<string, number>;
	dismissedTriggerKey?: string;
}

export type CourseMockPreset = "weak_and_mistakes" | "all_studied" | "all_course";
export type CourseMockMode = "learner" | "strict";
export type CourseMockQuestionCount = 5 | 8 | 12;
export type CourseMockMistakeWindow = "active_14d" | "active_only" | "off";

export interface CourseMockSessionLink {
	chatId: string;
	courseId: string;
	topicIds: string[];
	mode: CourseMockMode;
	questionCount: CourseMockQuestionCount;
	mistakeWindow: CourseMockMistakeWindow;
	createdAt: string;
}

export type MistakeRecurrenceLevel = "single" | "recurring" | "chronic";

export interface SavedMistakeInput {
	id?: string;
	concept: string;
	cause: string;
	whyHappened?: string;
	howToAvoid?: string;
	subject?: string;
	createdAt?: string;
	/** true (alapértelmezett) = aktív; false = tiszta gyakorlással csillapított, de 14 napos elővizsga-ablakban megőrzött */
	active?: boolean;
	windowTag?: "recent_window";
	/** Különböző sessionök/napok száma, amelyeken a hiba visszatért (>= 2 esetén visszatérő). */
	recurrenceCount?: number;
	recurrenceLevel?: MistakeRecurrenceLevel;
	/** Korábban csillapított fogalom későbbi új mentett bejegyzéssel tért vissza. */
	reemergedAfterClean?: boolean;
}

export interface FormatSavedMistakesOptions {
	maxEntries: number;
	maxChars: number;
	fallbackConcept?: string;
}

export interface CompactMistakeContextItem {
	concept: string;
	cause: string;
	whyHappened?: string;
	howToAvoid?: string;
	subject?: string;
	createdAt?: string;
	active: boolean;
	windowTag?: "recent_window";
	recurrenceCount?: number;
	recurrenceLevel?: MistakeRecurrenceLevel;
	reemergedAfterClean?: boolean;
}

export interface CourseMockTopicMeta {
	topicId: string;
	targetKey: string;
	title: string;
	order: number;
	status: TopicStatus;
	confidence: ConfidenceLevel;
	rExamSkip: number | null;
	rToday: number | null;
	activeMistakeCount: number;
	recentWindowMistakeCount: number;
	openRetestCount: number;
	questionCount: number;
	examYieldBoost: number;
	weaknessScore: number;
	hasStudyActivity: boolean;
	isWeak: boolean;
}

export interface CourseMockMistakeIndexItem {
	id: string;
	active: boolean;
	inWindow14d: boolean;
	topicIds: string[];
	courseWide: boolean;
}

export interface CourseMockMetadataResult {
	courseId: string;
	courseName: string;
	examDate: string;
	daysUntilExam: number;
	topics: CourseMockTopicMeta[];
	mistakeIndex: CourseMockMistakeIndexItem[];
	courseUnlinkedQuestionCount: number;
	hasStyleProfile: boolean;
	recommendedPreset: CourseMockPreset;
	recommendedMode: CourseMockMode;
}

export interface ExamPlannerState {
	version: typeof EXAM_PLANNER_STATE_VERSION;
	revision: number;
	courses: Course[];
	topics: Topic[];
	aiSettings?: ExamPlannerAiSettings;
	proposals?: TopicProgressProposal[];
	pathConfigs?: Record<string, PathOverlayConfig>;
	externalSessionLinks?: Record<string, string[]>;
	practiceSettings?: PracticeFsrsSettings;
	roadmapOverlay?: RoadmapOverlayState;
	momentum?: MomentumPersistedState;
	courseMockSessions?: Record<string, CourseMockSessionLink>;
	coldCheckSessions?: Record<string, ColdCheckSessionLink>;
}

export interface CourseMetrics {
	courseId: string;
	totalTopics: number;
	understoodTopics: number;
	inProgressTopics: number;
	needsReviewTopics: number;
	notStartedTopics: number;
	remainingTopics: number;
	progressPct: number;
	daysUntilExam: number;
	effectiveStudyDays: number;
	dailyQuota: number;
	inBufferWindow: boolean;
	paceStatus: PaceStatus;
	averageConfidence: number;
}

export interface TodayFocusItem {
	courseId: string;
	courseName: string;
	courseColor: string;
	examDate: string;
	daysUntilExam: number;
	paceStatus: PaceStatus;
	topic: Topic;
}

export interface ResolvedSessionRef {
	id: string;
	title: string | null;
	kind: ChatKind | null;
	updatedAt: string | null;
	missing: boolean;
	messageCount: number;
	phase: string | null;
	busy: boolean;
	pendingQuestion: boolean;
	pendingProblem: boolean;
}

export interface ResolvedNodeRef {
	id: string;
	name: string | null;
	statement: string | null;
	missing: boolean;
}

export interface TopicCardHealth {
	totalCards: number;
	dueCount: number;
	strongCount: number;
	relearningCount: number;
	lapsedCount: number;
	reviewedTodayCount: number;
	totalLapses?: number;
	recentAgainCount?: number;
	recentHardCount?: number;
	isWobbling?: boolean;
}

export interface CourseCardHealth {
	totalCards: number;
	dueCount: number;
	strongCount: number;
	relearningCount: number;
	lapsedCount: number;
	reviewedTodayCount: number;
	flashcardsDue: number;
	imageOcclusionDue: number;
}

export interface TopicLiveSignals {
	linkedSessionCount: number;
	teachSessionCount: number;
	practiceSessionCount: number;
	totalMessages: number;
	activeBusy: boolean;
	hasPendingWork: boolean;
	lastActivityAt: string | null;
	directPropositionCount: number;
	derivedPropositionCount: number;
	totalUniquePropositionCount: number;
	pendingProposalCount: number;
	needsPracticeHint: boolean;
	cardHealth?: TopicCardHealth;
}

export interface CourseLiveSummary {
	courseId: string;
	studiedTopicsCount: number;
	practicedTopicsCount: number;
	linkedSessionCount: number;
	uniquePropositionCount: number;
	pendingProposalCount: number;
	activeBusyCount: number;
	lastActivityAt: string | null;
	cardHealth?: CourseCardHealth;
}

export interface TopicEnrichment {
	topicId: string;
	resolvedSessions: ResolvedSessionRef[];
	resolvedNodes: ResolvedNodeRef[];
	derivedNodeIds: string[];
	resolvedDerivedNodes: ResolvedNodeRef[];
	live: TopicLiveSignals;
}

export interface AvailableSessionSummary {
	id: string;
	title: string;
	kind: ChatKind;
	updatedAt: string;
}

export interface AvailableNodeSummary {
	id: string;
	name: string;
	statement: string;
}

export interface RecoveryWarning {
	corruptBackupFile: string;
	reason: string;
	recoveredAt: string;
}

export interface PlannerSnapshot {
	todayIso: string;
	state: ExamPlannerState;
	aiSettings: ExamPlannerAiSettings;
	practiceSettings: PracticeFsrsSettings;
	metricsByCourse: Record<string, CourseMetrics>;
	liveSummaryByCourse: Record<string, CourseLiveSummary>;
	todayFocus: TodayFocusItem[];
	enrichmentsByTopic: Record<string, TopicEnrichment>;
	pendingProposals: TopicProgressProposal[];
	availableSessions: AvailableSessionSummary[];
	availableNodes: AvailableNodeSummary[];
	recoveryWarning: RecoveryWarning | null;
	smartDashboard: SmartDashboardSnapshot;
	adaptiveRoadmap: AdaptiveRoadmapSnapshot;
	questionBankSummary: QuestionBankSummary;
	studyClipsSummary?: StudyClipsSummary;
	momentum?: MomentumSnapshot;
}

export interface ExamPlannerBackupPayload {
	format: typeof BACKUP_FORMAT;
	version: typeof EXAM_PLANNER_STATE_VERSION;
	exportedAt: string;
	courses: Course[];
	topics: Topic[];
	pathConfigs?: Record<string, PathOverlayConfig>;
	externalSessionLinks?: Record<string, string[]>;
	practiceSettings?: PracticeFsrsSettings;
}

export interface GetStateInput {
	todayIso?: string;
}

export interface SaveCourseInput {
	id?: string;
	name: string;
	color: string;
	examDate: string;
	bufferDays?: number;
	dailyTarget?: number;
	courseNotes?: string | null;
	learningDepth?: CourseLearningDepth | null;
	learningPace?: CourseLearningPace | null;
	strictGrounding?: boolean | null;
	linkedPathId?: string | null;
	subjectAliases?: string[];
	todayIso?: string;
}

export interface DeleteCourseInput {
	id: string;
	todayIso?: string;
}

export interface SaveTopicInput {
	id?: string;
	courseId: string;
	order?: number;
	title: string;
	status?: TopicStatus;
	confidence?: ConfidenceLevel;
	notes?: string;
	lastReviewedAt?: string | null;
	linkedSessionIds?: string[];
	linkedNodeIds?: string[];
	sourceAnchors?: SourceAnchor[];
	mandatoryMinimum?: string | null;
	deepeningExtras?: string | null;
	deepeningDeferred?: boolean;
	todayIso?: string;
}

export interface BulkAddTopicsInput {
	courseId: string;
	text: string;
	todayIso?: string;
}

export interface DeleteTopicInput {
	id: string;
	todayIso?: string;
}

export interface ExportBackupResult {
	backup: ExamPlannerBackupPayload;
	json: string;
}

export interface OverBudgetTopicInfo {
	id: string;
	title: string;
	length: number;
	budget: number;
}

export interface OverBudgetCourseInfo {
	id: string;
	name: string;
	length: number;
	budget: number;
}

export interface ImportBackupInput {
	mode: "replace" | "merge";
	rawJson: string;
	todayIso?: string;
}

export interface ImportBackupResult extends PlannerSnapshot {
	overBudgetTopics?: OverBudgetTopicInfo[];
	overBudgetCourses?: OverBudgetCourseInfo[];
}

export interface DismissRecoveryWarningInput {
	todayIso?: string;
}

export interface GraphContextPick {
	id: string;
	name: string;
	statement: string;
}

export interface PrepareSessionLaunchInput {
	topicId: string;
	kind: "teach" | "practice";
	todayIso?: string;
}

export interface PrepareSessionLaunchResult {
	topicId: string;
	courseId: string;
	courseName?: string;
	kind: "teach" | "practice";
	title: string;
	prompt: string;
	propositions: GraphContextPick[];
	skipProbing?: boolean;
}

export interface LinkTopicSessionInput {
	topicId: string;
	chatId: string;
	todayIso?: string;
}

export interface ExtractedSyllabusTopic {
	title: string;
	notes: string;
}

export interface ExtractSyllabusTopicsInput {
	courseId: string;
	rawText: string;
	sourceName?: string;
}

export interface ExtractSyllabusTopicsResult {
	courseId: string;
	sourceName: string | null;
	modelUsed: string;
	topics: ExtractedSyllabusTopic[];
	warnings: string[];
	chunksProcessed: number;
}

export interface BulkAddTopicsStructuredInput {
	courseId: string;
	items: Array<{ title: string; notes?: string }>;
	todayIso?: string;
}

export interface SaveAiSettingsInput {
	extractorModel?: ExamPlannerModelRef | null;
	autoStatusOnLaunch?: boolean;
	todayIso?: string;
}

export interface AvailableAiModelOption {
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
	isStrongSlot: boolean;
	isCheapSlot: boolean;
}

export interface ListAiModelsResult {
	aiSettings: ExamPlannerAiSettings;
	models: AvailableAiModelOption[];
	effectiveDefault: { provider: string; id: string; label: string } | null;
}

export interface GetProgressProposalInput {
	proposalId: string;
}

export interface GetProgressProposalResult {
	proposal: TopicProgressProposal | null;
	topicExists: boolean;
	currentTopic: Topic | null;
	courseColor: string | null;
}

export interface ApplyProgressProposalInput {
	proposalId: string;
	status?: TopicStatus;
	confidence?: ConfidenceLevel;
	noteAppend?: string;
	linkCurrentSession?: boolean;
	todayIso?: string;
}

export interface ApplyProgressProposalResult {
	snapshot: PlannerSnapshot;
	proposal: TopicProgressProposal;
	idempotentNoOp: boolean;
}

export interface DismissProgressProposalInput {
	proposalId: string;
	todayIso?: string;
}

export interface DismissProgressProposalResult {
	snapshot: PlannerSnapshot;
	proposal: TopicProgressProposal;
}

export interface PracticeTopicProjection {
	targetKey: string;
	target: PracticeTarget;
	title: string;
	containerId: string;
	containerName: string;
	containerColor: string;
	sourceKind: "manual" | "learning-path";
	moduleTitle: string | null;
	examDate: string | null;
	daysUntilExam: number | null;
	bufferDays: number;
	inBufferWindow: boolean;
	lifecycle: "unstarted" | "unpracticed" | "practiced";
	badge: PracticeBadge | null;
	reasonTag: PracticeReasonTag | null;
	dueToday: boolean;
	isSecure: boolean;
	priorityScore: number;
	reps: number;
	lapses: number;
	stability: number;
	difficulty: number;
	rToday: number | null;
	rExamSkip: number | null;
	deltaRExam: number;
	dueDay: string | null;
	lastPracticeDay: string | null;
	lastTeachDay: string | null;
	activeMistakeCount: number;
	hasSevereMistake: boolean;
	mistakeBoost: number;
	maxRecurrenceCount?: number;
	recurringMistakeCount?: number;
	hasChronicMistake?: boolean;
	hasReemergedMistake?: boolean;
	openRetestCount: number;
	evidence: TopicEvidenceSummary;
	lastMissClass: string | null;
	lastVerdictSnippet: string | null;
	linkedSessionIds: string[];
	fullPracticeCount?: number;
	coldCheckCount?: number;
	lastCheckKind?: "cold_check" | "practice" | null;
	isColdCheckEligible?: boolean;
	lastColdCheckOutcome?: ColdCheckOutcome | null;
	goal?: string;
	notes?: string;
}

export interface SmartPracticeRow {
	targetKey: string;
	target: PracticeTarget;
	title: string;
	containerName: string;
	containerColor: string;
	sourceKind: "manual" | "learning-path";
	examDate: string | null;
	daysUntilExam: number | null;
	badge: PracticeBadge;
	reasonTag: PracticeReasonTag | null;
	priorityScore: number;
	activeMistakeCount: number;
	openRetestCount: number;
	tooltip: string;
	projection: PracticeTopicProjection;
}

export interface NewMaterialRow {
	targetKey: string;
	target: PracticeTarget;
	title: string;
	containerName: string;
	containerColor: string;
	sourceKind: "manual" | "learning-path";
	examDate: string | null;
	daysUntilExam: number | null;
	dailyQuota: number;
}

export interface TodaySummaryLine {
	nearestExamDays: number | null;
	nearestExamName: string | null;
	duePracticeCount: number;
	secureCount: number;
	totalTrackableCount: number;
	text: string;
	gpsPulseText?: string | null;
}

export interface UnboundMistakeSummary {
	id: string;
	concept: string;
	cause: string;
	subject: string;
	createdAt: string;
}

export interface SyncedLearningPathError {
	id: string;
	concept: string;
	description: string;
	cause: string;
	resolved: boolean;
}

export interface SyncedLearningPathNode {
	id: string;
	type: string;
	title: string;
	goal: string;
	sourceAnchor: string | null;
	interleavesNodeIds: string[];
	progression: string;
	childSessions: Array<{ chatId: string; kind: "teaching" | "practice" }>;
	activeErrors: SyncedLearningPathError[];
}

export interface SyncedLearningPathModule {
	id: string;
	title: string;
	nodes: SyncedLearningPathNode[];
}

export interface SyncedLearningPath {
	id: string;
	title: string;
	goal: string;
	revision: number;
	modules: SyncedLearningPathModule[];
	config: PathOverlayConfig;
	totalNodes: number;
	secureNodes: number;
	dueNodes: number;
	unstartedNodes: number;
	daysUntilExam: number | null;
	effectiveStudyDays: number | null;
	dailyTeachQuota: number;
	inBufferWindow: boolean;
}

export interface ExternalSyncStatus {
	learningPathStatus: "ok" | "unavailable" | "partial";
	mistrackerStatus: "ok" | "unavailable" | "error";
	warnings: string[];
}

export interface PluginCardLoadCount {
	status: "ok" | "unavailable" | "error";
	dueReviewCount: number;
	dueNewCount: number;
	totalDueToday: number;
	totalCards: number;
	warnings: string[];
	reviewedTodayCount?: number;
	againTodayCount?: number;
	relearningCount?: number;
	lapsedCardCount?: number;
	strongCount?: number;
	totalActiveCards?: number;
}

export interface ActiveCourseCardBreakdownItem {
	courseId: string;
	courseName: string;
	flashcardsDue: number;
	imageOcclusionDue: number;
	totalDue: number;
}

export interface ExternalCardLoadSummary {
	imageOcclusion: PluginCardLoadCount;
	flashcards: PluginCardLoadCount;
	totalDueToday: number;
	reviewedTodayCount?: number;
	againTodayCount?: number;
	relearningCount?: number;
	lapsedCardCount?: number;
	strongCount?: number;
	totalActiveCards?: number;
	activeCourseBreakdown?: ActiveCourseCardBreakdownItem[];
}

export interface AvailableLearningPathOption {
	id: string;
	title: string;
	linkedCourseId?: string;
}

export interface SmartDashboardSnapshot {
	summary: TodaySummaryLine;
	practiceSettings: PracticeFsrsSettings;
	heroPracticeRows: SmartPracticeRow[];
	overflowPracticeRows?: SmartPracticeRow[];
	heroColdCheckRows?: SmartPracticeRow[];
	overflowColdCheckRows?: SmartPracticeRow[];
	totalDuePracticeCount: number;
	triageActive: boolean;
	tomorrowRows: SmartPracticeRow[];
	newMaterialRows: NewMaterialRow[];
	unboundMistakes: UnboundMistakeSummary[];
	unboundMistakeTotal: number;
	projectionsByKey: Record<string, PracticeTopicProjection>;
	syncedPaths: SyncedLearningPath[];
	availableLearningPaths?: AvailableLearningPathOption[];
	externalCardLoad?: ExternalCardLoadSummary;
	syncStatus: ExternalSyncStatus;
}

export interface SetPathConfigInput {
	pathId: string;
	examDate?: string | null;
	bufferDays?: number;
	dailyTarget?: number;
	hidden?: boolean;
	color?: string;
	todayIso?: string;
}

export interface SavePracticeSettingsInput {
	dailyPracticeCap?: number;
	dailyColdCheckCap?: number;
	targetRetention?: number;
	dayStartHour?: number;
	todayIso?: string;
}

export interface PrepareSmartPracticeLaunchInput {
	target: PracticeTarget;
	sessionKind: "practice" | "teach";
	todayIso?: string;
}

export interface PrepareSmartPracticeLaunchResult {
	target: PracticeTarget;
	courseName?: string;
	sessionKind: "practice" | "teach";
	title: string;
	prompt: string;
	propositions: GraphContextPick[];
	skipProbing?: boolean;
}

export interface PrepareCourseMockLaunchInput {
	courseId: string;
	topicIds?: string[];
	questionCount?: CourseMockQuestionCount;
	mode?: CourseMockMode;
	mistakeWindow?: CourseMockMistakeWindow;
	recordUsage?: boolean;
	todayIso?: string;
}

export interface PrepareCourseMockLaunchResult {
	courseId: string;
	courseName: string;
	sessionKind: "practice";
	mode: CourseMockMode;
	questionCount: CourseMockQuestionCount;
	mistakeWindow: CourseMockMistakeWindow;
	title: string;
	prompt: string;
	propositions: GraphContextPick[];
	selectedTopicIds: string[];
	includedMistakeCount: number;
	includedQuestionSampleCount: number;
}

export interface LinkCourseMockSessionInput {
	courseId: string;
	chatId: string;
	topicIds: string[];
	mode: CourseMockMode;
	questionCount: CourseMockQuestionCount;
	mistakeWindow: CourseMockMistakeWindow;
	todayIso?: string;
}

export interface LinkPathNodeSessionInput {
	pathId: string;
	nodeId: string;
	chatId: string;
	todayIso?: string;
}

export interface UserPaceCalibration {
	activeDaysLast14: number;
	completedTopicsCount: number;
	ewmaActiveDayMinutes: number;
	effectiveActiveDayMinutes: number;
	effectiveStudyFreq: number;
	minutesPerTEU: number;
	effectiveDailyCapacityTEU: number;
	calibrationLevel: "estimated" | "calibrating" | "calibrated";
	calibrationLabel: string;
}

export interface RoadmapTopicItem {
	targetKey: string;
	target: PracticeTarget;
	title: string;
	containerId: string;
	lifecycle: "unstarted" | "unpracticed" | "practiced";
	isSecure: boolean;
	effortWeight: number;
	remainingWorkTEU: number;
	activeMinutes: number;
	stuckness: number;
	isBottleneck: boolean;
	dueDay: string | null;
	dueToday: boolean;
	openRetestCount: number;
	activeMistakeCount: number;
	examYieldBoost: number;
	lastTeachDay: string | null;
}

export type RoadmapExamStatus = "done" | "expired" | "on_track" | "tight" | "behind";

export interface RoadmapExamProjection {
	containerId: string;
	containerName: string;
	containerColor: string;
	sourceKind: "manual" | "learning-path";
	examDate: string;
	daysUntilExam: number;
	bufferDays: number;
	dailyTarget: number;
	mode: "auto" | "manual";
	status: RoadmapExamStatus;
	totalWorkTEU: number;
	remainingWorkTEU: number;
	completedPct: number;
	examYieldMultiplier: number;
	daysSinceLastTeachActivity: number;
	todayAllocTEU: number;
	todayNewSlots: number;
	etaDate: string | null;
	marginDays: number | null;
	unmetWorkAtExam: number;
	extraMinutesPerDayNeeded: number;
	minutesPerTEU?: number;
	minutesPerTEUIsEstimated?: boolean;
	bottleneckCount: number;
	bottlenecks: RoadmapTopicItem[];
	remainingItems: RoadmapTopicItem[];
}

export interface StrategyTriggerInfo {
	triggerKey: string;
	reasons: string[];
	dismissed: boolean;
}

export interface AdaptiveRoadmapSnapshot {
	todayIso: string;
	hasActiveExams: boolean;
	horizonDays: number;
	calibration: UserPaceCalibration;
	totalDailyCapacityTEU: number;
	reviewOverheadTodayTEU: number;
	newCapacityTodayTEU: number;
	exams: RoadmapExamProjection[];
	dailyNewSlotAllocation: Record<string, number>;
	trigger: StrategyTriggerInfo | null;
	appliedOverlay: RoadmapOverlayState | null;
	hydratingTelemetry: boolean;
}

export interface EffortWeightProposal {
	targetKey: string;
	title: string;
	containerId?: string;
	containerName: string;
	containerColor?: string;
	currentWeight: number;
	proposedWeight: number;
	reason: string;
}

export interface ExamEtaDiffRow {
	containerId: string;
	containerName: string;
	containerColor: string;
	examDate: string;
	beforeEtaDate: string | null;
	afterEtaDate: string | null;
	beforeMarginDays: number | null;
	afterMarginDays: number | null;
}

export interface StrategyPlanPreview {
	baseRevision: number;
	modelUsed: string;
	strategyHeadline?: string;
	todayAction?: string;
	summaryHu: string;
	triageAdvice: string | null;
	effortWeights: Record<string, number>;
	weightProposals: EffortWeightProposal[];
	etaDiffs: ExamEtaDiffRow[];
}

export type QuestionDifficulty = "easy" | "medium" | "hard";

export interface ExamQuestionItem {
	id: string;
	containerId: string;
	targetKey: string | null;
	text: string;
	questionType: string;
	difficulty: QuestionDifficulty;
	sourceName: string | null;
	imageRef?: string;
	createdAt: string;
}

export interface TopicExamFocusSummary {
	targetKey: string;
	inheritedTargetKeys: string[];
	questionBankCount: number;
	examYieldBoost: number;
	styleProfile: string | null;
	questionTypeCounts: Record<string, number>;
	topTestedConcepts: Array<{ term: string; hits: number }>;
}

export interface QuestionUsageEntry {
	servedCount: number;
	lastServedAt: string;
}

export interface QuestionUsageState {
	version: 1;
	entries: Record<string, QuestionUsageEntry>;
}

export interface QuestionBankState {
	version: 1;
	revision: number;
	questions: ExamQuestionItem[];
	styleProfileByContainer: Record<string, string>;
}

export interface QuestionBankSummary {
	questionCountByTargetKey: Record<string, number>;
	questionCountByContainer: Record<string, number>;
	styleProfileByContainer: Record<string, string>;
}

export interface ExtractedQuestionCandidate {
	text: string;
	targetKey: string | null;
	questionType: string;
	difficulty: QuestionDifficulty;
	imageRef?: string;
}

export interface ExtractExamQuestionsResult {
	containerId: string;
	sourceName: string | null;
	modelUsed: string;
	questions: ExtractedQuestionCandidate[];
	styleProfile: string;
	warnings: string[];
}

export interface GetQuestionBankResult {
	containerId: string;
	questions: ExamQuestionItem[];
	styleProfile: string;
}

export interface ExportQuestionBankResult {
	json: string;
	count: number;
}

export interface SaveCourseSourceInput {
	courseId: string;
	sourceId?: string;
	title: string;
	kind: CourseSourceKind;
	text?: string;
	dataBase64?: string;
	markdown?: string;
	todayIso?: string;
}

export interface DeleteCourseSourceInput {
	courseId: string;
	sourceId: string;
	todayIso?: string;
}

export interface SaveCourseSourceIndexInput {
	courseId: string;
	sourceId: string;
	markdown: string;
	todayIso?: string;
}

export interface ReadCourseSourceRawInput {
	courseId: string;
	sourceId: string;
}

export interface ReadCourseSourceRawResult {
	sourceId: string;
	filename: string;
	mimeType: string;
	dataBase64: string;
	byteLength: number;
}

export interface ReadCourseSourceChunkResult {
	sourceId: string;
	filename: string;
	mimeType: string;
	offset: number;
	totalBytes: number;
	dataBase64: string;
	done: boolean;
}

export interface SourceUploadBeginResult {
	uploadId: string;
	maxChunkBytes: number;
}

export interface SourceUploadChunkResult {
	uploadId: string;
	seq: number;
	receivedBytes: number;
	totalBytes: number;
}

export interface BundleImportCommitResult {
	courseId: string;
	bundleId: string;
	topicsUpserted: number;
	questionsUpserted: number;
	sourcesImported: number;
	assetsImported: number;
	assetRefs: string[];
	unindexedPdfSourceIds: string[];
	overBudgetTopics: OverBudgetTopicInfo[];
	courseNotesOverBudget: boolean;
}

export interface BundleExportBeginInput {
	courseId: string;
	includeSources?: boolean;
	includeAssets?: boolean;
}

export interface BundleExportBeginResult {
	exportId: string;
	totalBytes: number;
	sha256: string;
	chunkCount: number;
	maxChunkBytes: number;
	filename: string;
}

export interface BundleExportChunkInput {
	exportId: string;
	seq: number;
}

export interface BundleExportChunkResult {
	exportId: string;
	seq: number;
	base64: string;
	byteLength: number;
	done: boolean;
}

export type CourseAssetMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export interface AssetRecognitionField {
	label: string;
	value: string;
}

export interface ReadCourseAssetsBatchInput {
	courseId: string;
	assetRefs: string[];
}

export interface CourseAssetBatchItem {
	externalKey: string;
	title: string;
	mimeType: CourseAssetMime;
	dataBase64: string;
	note?: string;
	recognitionFields?: AssetRecognitionField[];
}

export type ReadCourseAssetItem = CourseAssetBatchItem;

export interface ReadCourseAssetsBatchResult {
	items: CourseAssetBatchItem[];
}

export interface ImageOcclusionHandoffResult {
	status: "ok" | "unavailable" | "error";
	createdCount: number;
	updatedCount?: number;
	skippedCount: number;
	batchesSent: number;
	message: string;
}

// --- v4.8.0 „Hasznos részek” (Study Clips) sidecar adatmodell ---

export const STUDY_CLIPS_VERSION = 1 as const;
export const MAX_STUDY_CLIPS_JSON_BYTES = 8 * 1024 * 1024;
export const MAX_STUDY_CLIPS_TOTAL = 5000;
export const MAX_STUDY_CLIPS_PER_TOPIC = 200;
export const MAX_CLIP_BLOCKS = 32;
export const MAX_CLIP_MARKDOWN_BLOCK_CHARS = 32_000;
export const MAX_CLIP_TOTAL_CHARS = 64_000;
export const MAX_CLIP_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_CLIP_IMAGES_PER_CLIP = 8;
export const MAX_CLIP_ALT_LEN = 240;
export const MAX_CLIP_SEARCH_TEXT_CHARS = 4_000;

export type StudyClipBlock =
	| { kind: "markdown"; markdown: string }
	| {
			kind: "image";
			imageId: string;
			mime: CourseAssetMime;
			width?: number;
			height?: number;
			alt?: string;
	  };

export interface StudyClip {
	id: string;
	courseId: string;
	topicId: string;
	blocks: StudyClipBlock[];
	searchText: string;
	sourceChatId?: string;
	sourceMessageId?: string;
	createdAt: string;
	updatedAt: string;
}

export interface StudyClipsState {
	version: typeof STUDY_CLIPS_VERSION;
	revision: number;
	clips: StudyClip[];
}

export interface StudyClipsSummary {
	totalClips: number;
	countByCourse: Record<string, number>;
	countByTopic: Record<string, number>;
}

export type StudyClipInputBlock =
	| { kind: "markdown"; markdown: string }
	| { kind: "image-upload"; dataBase64: string; width?: number; height?: number; alt?: string }
	| { kind: "mermaid-ref"; index: number; sourceMessageId?: string; fallbackText?: string };

export interface ResolveClipTargetAutoResult {
	status: "auto";
	courseId: string;
	courseName: string;
	topicId: string;
	topicTitle: string;
}

export interface ResolveClipTargetPickCourse {
	courseId: string;
	courseName: string;
	topics: Array<{ topicId: string; topicTitle: string; order: number }>;
}

export interface ResolveClipTargetPickResult {
	status: "pick";
	reason: "unlinked" | "ambiguous";
	suggestedCourseId: string | null;
	matchedTopicIds: string[];
	courses: ResolveClipTargetPickCourse[];
}

export type ResolveClipTargetResult = ResolveClipTargetAutoResult | ResolveClipTargetPickResult;

export interface SaveStudyClipInput {
	courseId: string;
	topicId: string;
	blocks: StudyClipInputBlock[];
	sourceChatId?: string;
	sourceMessageId?: string;
}

export interface SaveStudyClipResult {
	clip: StudyClip;
	courseName: string;
	topicTitle: string;
	summary: StudyClipsSummary;
}

export interface GetStudyClipsResult {
	courseId: string;
	clips: StudyClip[];
	summary: StudyClipsSummary;
}

export interface MoveStudyClipResult {
	clip: StudyClip;
	summary: StudyClipsSummary;
}

export interface DeleteStudyClipResult {
	deleted: boolean;
	clipId: string;
	summary: StudyClipsSummary;
}

export interface GetClipImageResult {
	imageId: string;
	mime: CourseAssetMime;
	base64: string;
}
