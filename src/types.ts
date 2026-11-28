export type TopicStatus = "not_started" | "in_progress" | "understood" | "needs_review";
export type ConfidenceLevel = 1 | 2 | 3 | 4 | 5;
export type PaceStatus = "empty" | "done" | "expired" | "urgent" | "behind" | "on_track";

export const TOPIC_STATUSES: readonly TopicStatus[] = [
	"not_started",
	"in_progress",
	"understood",
	"needs_review",
] as const;

export const CONFIDENCE_LEVELS: readonly ConfidenceLevel[] = [1, 2, 3, 4, 5] as const;

export const MAX_COURSES = 100;
export const MAX_TOPICS = 5000;
export const MAX_BACKUP_BYTES = 2 * 1024 * 1024;
export const MAX_COURSE_NAME_LEN = 120;
export const MAX_TOPIC_TITLE_LEN = 300;
export const MAX_TOPIC_NOTES_LEN = 5000;
export const MAX_BUFFER_DAYS = 365;
export const MAX_DAILY_TARGET = 100;
export const DEFAULT_BUFFER_DAYS = 3;
export const DEFAULT_DAILY_TARGET = 3;
export const BACKUP_FORMAT = "learnharness-exam-planner-backup" as const;

export const MAX_PROPOSAL_REASON_LEN = 500;
export const MAX_PROPOSAL_NOTE_APPEND_LEN = 2000;
export const MAX_PENDING_PROPOSALS = 50;
export const MAX_CLOSED_PROPOSALS = 100;
export const MAX_SYLLABUS_RAW_CHARS = 300_000;
export const MAX_SYLLABUS_IMPORT_TOPICS = 500;
export const MAX_SESSION_TITLE_LEN = 72;
export const MAX_GRAPH_CONTEXT_PICKS = 64;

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

export interface Course {
	id: string;
	name: string;
	color: string;
	examDate: string;
	bufferDays: number;
	dailyTarget: number;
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
	createdAt: string;
	updatedAt: string;
}

export interface ExamPlannerState {
	version: 1;
	revision: number;
	courses: Course[];
	topics: Topic[];
	aiSettings?: ExamPlannerAiSettings;
	proposals?: TopicProgressProposal[];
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
	kind: "teach" | "practice" | null;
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
	kind: "teach" | "practice";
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
	metricsByCourse: Record<string, CourseMetrics>;
	liveSummaryByCourse: Record<string, CourseLiveSummary>;
	todayFocus: TodayFocusItem[];
	enrichmentsByTopic: Record<string, TopicEnrichment>;
	pendingProposals: TopicProgressProposal[];
	availableSessions: AvailableSessionSummary[];
	availableNodes: AvailableNodeSummary[];
	recoveryWarning: RecoveryWarning | null;
}

export interface ExamPlannerBackupPayload {
	format: typeof BACKUP_FORMAT;
	version: 1;
	exportedAt: string;
	courses: Course[];
	topics: Topic[];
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

export interface ImportBackupInput {
	mode: "replace" | "merge";
	rawJson: string;
	todayIso?: string;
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
	kind: "teach" | "practice";
	title: string;
	prompt: string;
	propositions: GraphContextPick[];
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
