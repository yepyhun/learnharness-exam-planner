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
}

export interface ResolvedNodeRef {
	id: string;
	name: string | null;
	statement: string | null;
	missing: boolean;
}

export interface TopicEnrichment {
	topicId: string;
	resolvedSessions: ResolvedSessionRef[];
	resolvedNodes: ResolvedNodeRef[];
	derivedNodeIds: string[];
	resolvedDerivedNodes: ResolvedNodeRef[];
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
	metricsByCourse: Record<string, CourseMetrics>;
	todayFocus: TodayFocusItem[];
	enrichmentsByTopic: Record<string, TopicEnrichment>;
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
