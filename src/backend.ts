import { randomUUID } from "node:crypto";
import type { ChatListItem, GraphNode, PluginBackendContext } from "learnharness-plugin-api";
import {
	EXAM_PLANNER_AGENT_KINDS,
	EXAM_PLANNER_INSTRUCTIONS,
	createExamPlannerTools,
	type CreateProposalRequest,
} from "./agent-tools.ts";
import { ExternalSyncReader } from "./external-sync.ts";
import {
	buildPracticePrompt,
	buildSessionTitle,
	buildStudyPrompt,
	buildTodayFocus,
	calculateCourseMetrics,
	isValidCalendarDate,
	parseBulkTopicLines,
	resolveTodayIso,
} from "./planner.ts";
import { PracticeDigestCache } from "./practice-extractor.ts";
import { buildSmartDashboard, prepareSmartPracticeLaunch, targetKeyOf } from "./smart-practice.ts";
import {
	ExamPlannerStore,
	assertNoForbiddenKeys,
	isPlainObject,
	pruneProposals,
	resolveAiSettings,
	resolvePracticeSettings,
	validateBackupPayload,
	validateBufferDays,
	validateConfidence,
	validateCourseName,
	validateDailyTarget,
	validateHexColor,
	validateIdArray,
	validateModelRef,
	validatePathOverlayConfig,
	validatePracticeSettings,
	validateProposalNoteAppend,
	validateProposalReason,
	validateTopicNotes,
	validateTopicStatus,
	validateTopicTitle,
	withStatePreserved,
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
	MAX_COURSES,
	MAX_EXTERNAL_LINK_KEYS,
	MAX_EXTERNAL_SESSION_LINKS_PER_KEY,
	MAX_GRAPH_CONTEXT_PICKS,
	MAX_PATH_CONFIGS,
	MAX_SYLLABUS_IMPORT_TOPICS,
	MAX_TOPICS,
	type ApplyProgressProposalResult,
	type AvailableNodeSummary,
	type AvailableSessionSummary,
	type Course,
	type CourseLiveSummary,
	type CourseMetrics,
	type DismissProgressProposalResult,
	type ExamPlannerAiSettings,
	type ExamPlannerBackupPayload,
	type ExamPlannerState,
	type ExportBackupResult,
	type GetProgressProposalResult,
	type GraphContextPick,
	type ListAiModelsResult,
	type PathOverlayConfig,
	type PlannerSnapshot,
	type PracticeTarget,
	type PrepareSessionLaunchResult,
	type PrepareSmartPracticeLaunchResult,
	type RecoveryWarning,
	type ResolvedNodeRef,
	type ResolvedSessionRef,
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

function buildSnapshot(
	ctx: PluginBackendContext,
	state: ExamPlannerState,
	recoveryWarning: RecoveryWarning | null,
	todayIso: string,
	digestCache: PracticeDigestCache,
	externalSync: ExternalSyncReader,
): PlannerSnapshot {
	const { sessions, sessionMap, propositions, propositionMap, propIdsByChatId } = buildGraphIndexes(ctx);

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

	const todayFocus = buildTodayFocus(state.courses, state.topics, metricsByCourse);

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

	const smartDashboard = buildSmartDashboard({
		state,
		todayIso,
		sessions,
		sessionMap,
		metricsByCourse,
		getSession: (id) => ctx.learning.getSession(id),
		digestCache,
		externalSync,
	});

	return {
		todayIso,
		state,
		aiSettings: resolveAiSettings(state),
		practiceSettings: resolvePracticeSettings(state),
		metricsByCourse,
		liveSummaryByCourse,
		todayFocus,
		enrichmentsByTopic,
		pendingProposals,
		availableSessions,
		availableNodes,
		recoveryWarning,
		smartDashboard,
	};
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
	const loaded = store.load();
	let state: ExamPlannerState = loaded.state;
	let recoveryWarning: RecoveryWarning | null = loaded.recoveryWarning;

	const snapshotFor = (todayIso: string): PlannerSnapshot =>
		buildSnapshot(ctx, state, recoveryWarning, todayIso, digestCache, externalSync);

	let queue: Promise<unknown> = Promise.resolve();
	function enqueue<T>(task: () => T | Promise<T>): Promise<T> {
		const next = queue.then(async () => {
			if (ctx.signal.aborted) {
				throw new Error("A plugin deaktiválva lett, a művelet megszakítva.");
			}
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
		store.save(nextState);
		state = nextState;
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
				} else if (
					event.type === "plugin-message" &&
					((event.pluginId === "learning-path" && event.topic === "paths-changed") ||
						(event.pluginId === "mistracker" && event.topic === "changed"))
				) {
					ctx.events.emit("state-changed", { revision: state.revision });
				}
			}),
		);
	}

	// Natív LearnHarness ágens-integráció (prober / teacher / practice)
	unregisters.push(
		ctx.registerInstructions({
			agents: EXAM_PLANNER_AGENT_KINDS,
			text: EXAM_PLANNER_INSTRUCTIONS,
		}),
	);
	unregisters.push(
		ctx.registerTools({
			agents: EXAM_PLANNER_AGENT_KINDS,
			create: (toolCtx) =>
				createExamPlannerTools(
					{
						getState: () => state,
						learning: ctx.learning,
						createProposal,
					},
					toolCtx,
				),
		}),
	);

	unregisters.push(
		ctx.handle("get-state", (rawInput) => {
			const input = asInputObject(rawInput);
			const todayIso = resolveTodayIso(input.todayIso);
			return snapshotFor(todayIso);
		}),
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
				const bufferDays =
					input.bufferDays === undefined ? DEFAULT_BUFFER_DAYS : validateBufferDays(input.bufferDays);
				const dailyTarget =
					input.dailyTarget === undefined ? DEFAULT_DAILY_TARGET : validateDailyTarget(input.dailyTarget);

				const nowIso = new Date().toISOString();
				const existingId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : null;

				let nextCourses: Course[];
				if (existingId) {
					const idx = state.courses.findIndex((c) => c.id === existingId);
					if (idx === -1) {
						throw new Error(`Nem található tantárgy: "${existingId}".`);
					}
					const prev = state.courses[idx]!;
					const updated: Course = {
						...prev,
						name,
						color,
						examDate: input.examDate,
						bufferDays,
						dailyTarget,
						updatedAt: nowIso,
					};
					nextCourses = [...state.courses];
					nextCourses[idx] = updated;
				} else {
					if (state.courses.length >= MAX_COURSES) {
						throw new Error(`Elérted a maximális tantárgyszámot (${MAX_COURSES}).`);
					}
					const created: Course = {
						id: `course_${randomUUID()}`,
						name,
						color,
						examDate: input.examDate,
						bufferDays,
						dailyTarget,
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
				const nextProposals =
					state.proposals !== undefined ? state.proposals.filter((p) => p.courseId !== id) : undefined;
				const nextState = withStatePreserved(state, {
					courses: state.courses.filter((c) => c.id !== id),
					topics: state.topics.filter((t) => t.courseId !== id),
					...(nextProposals !== undefined ? { proposals: nextProposals } : {}),
				});
				commit(nextState);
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
						updatedAt: nowIso,
					};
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
						createdAt: nowIso,
						updatedAt: nowIso,
					};
					nextTopics = [...state.topics, created];
				}

				const nextState = withStatePreserved(state, { topics: nextTopics });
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
				const nextProposals =
					state.proposals !== undefined ? state.proposals.filter((p) => p.topicId !== id) : undefined;
				const nextState = withStatePreserved(state, {
					topics: state.topics.filter((t) => t.id !== id),
					...(nextProposals !== undefined ? { proposals: nextProposals } : {}),
				});
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("prepare-session-launch", (rawInput): PrepareSessionLaunchResult => {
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
			const prompt =
				kind === "practice" ? buildPracticePrompt(course, topic, metrics) : buildStudyPrompt(course, topic, metrics);

			const { propositionMap, propIdsByChatId } = buildGraphIndexes(ctx);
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

				// 3. Pending: teljes validáció (beleértve validateTopicNotes <= 5000) a státuszátmenet ELŐTT!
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

				const linkedSessionIds =
					linkCurrentSession && !prevTopic.linkedSessionIds.includes(proposal.chatId)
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
				const nextTopics = [...state.topics];
				nextTopics[topicIdx] = updatedTopic;
				const nextProposals = [...proposals];
				nextProposals[propIdx] = updatedProposal;

				const nextState = withStatePreserved(state, {
					topics: nextTopics,
					proposals: pruneProposals(nextProposals),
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
					input.bufferDays === undefined ? (prev?.bufferDays ?? DEFAULT_BUFFER_DAYS) : input.bufferDays;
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

			return prepareSmartPracticeLaunch({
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
			});
		}),
	);

	unregisters.push(
		ctx.handle("export-backup", (): ExportBackupResult => {
			const backup: ExamPlannerBackupPayload = {
				format: BACKUP_FORMAT,
				version: 1,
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

				const nextState = withStatePreserved(state, {
					courses: nextCourses,
					topics: nextTopics,
					...(filteredProposals !== undefined ? { proposals: filteredProposals } : {}),
					...(nextPathConfigs !== undefined ? { pathConfigs: nextPathConfigs } : {}),
					...(nextExternalLinks !== undefined ? { externalSessionLinks: nextExternalLinks } : {}),
					...(nextPracticeSettings !== undefined ? { practiceSettings: nextPracticeSettings } : {}),
				});
				commit(nextState);
				return snapshotFor(todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("dismiss-recovery-warning", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				recoveryWarning = null;
				ctx.events.emit("state-changed", { revision: state.revision });
				return snapshotFor(todayIso);
			}),
		),
	);

	return () => {
		for (const unregister of unregisters) {
			unregister();
		}
		digestCache.dispose();
	};
}
