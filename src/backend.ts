import { randomUUID } from "node:crypto";
import type { ChatListItem, GraphNode, PluginBackendContext } from "learnharness-plugin-api";
import {
	buildTodayFocus,
	calculateCourseMetrics,
	isValidCalendarDate,
	parseBulkTopicLines,
	resolveTodayIso,
} from "./planner.ts";
import {
	ExamPlannerStore,
	assertNoForbiddenKeys,
	isPlainObject,
	validateBackupPayload,
	validateBufferDays,
	validateConfidence,
	validateCourseName,
	validateDailyTarget,
	validateHexColor,
	validateIdArray,
	validateTopicNotes,
	validateTopicStatus,
	validateTopicTitle,
} from "./store.ts";
import {
	BACKUP_FORMAT,
	DEFAULT_BUFFER_DAYS,
	DEFAULT_DAILY_TARGET,
	MAX_COURSES,
	MAX_TOPICS,
	type AvailableNodeSummary,
	type AvailableSessionSummary,
	type Course,
	type CourseMetrics,
	type ExamPlannerBackupPayload,
	type ExamPlannerState,
	type ExportBackupResult,
	type PlannerSnapshot,
	type RecoveryWarning,
	type ResolvedNodeRef,
	type ResolvedSessionRef,
	type Topic,
	type TopicEnrichment,
} from "./types.ts";

function asInputObject(input: unknown): Record<string, unknown> {
	if (input === undefined || input === null) return {};
	assertNoForbiddenKeys(input);
	if (!isPlainObject(input)) {
		throw new Error("A művelet bemenete JSON objektum kell legyen.");
	}
	return input;
}

function buildSnapshot(
	ctx: PluginBackendContext,
	state: ExamPlannerState,
	recoveryWarning: RecoveryWarning | null,
	todayIso: string,
): PlannerSnapshot {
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

	const metricsByCourse: Record<string, CourseMetrics> = {};
	for (const course of state.courses) {
		const courseTopics = state.topics.filter((t) => t.courseId === course.id);
		metricsByCourse[course.id] = calculateCourseMetrics(course, courseTopics, todayIso);
	}

	const todayFocus = buildTodayFocus(state.courses, state.topics, metricsByCourse);

	const enrichmentsByTopic: Record<string, TopicEnrichment> = {};
	for (const topic of state.topics) {
		const resolvedSessions: ResolvedSessionRef[] = topic.linkedSessionIds.map((id) => {
			const found = sessionMap.get(id);
			if (!found) {
				return { id, title: null, kind: null, updatedAt: null, missing: true };
			}
			return {
				id: found.id,
				title: found.title,
				kind: found.kind,
				updatedAt: found.updatedAt,
				missing: false,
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

		enrichmentsByTopic[topic.id] = {
			topicId: topic.id,
			resolvedSessions,
			resolvedNodes,
			derivedNodeIds,
			resolvedDerivedNodes,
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

	return {
		todayIso,
		state,
		metricsByCourse,
		todayFocus,
		enrichmentsByTopic,
		availableSessions,
		availableNodes,
		recoveryWarning,
	};
}

export function activate(ctx: PluginBackendContext): () => void {
	const store = new ExamPlannerStore(ctx.dataDirectory);
	const loaded = store.load();
	let state: ExamPlannerState = loaded.state;
	let recoveryWarning: RecoveryWarning | null = loaded.recoveryWarning;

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

	const unregisters: Array<() => void> = [];

	unregisters.push(
		ctx.handle("get-state", (rawInput) => {
			const input = asInputObject(rawInput);
			const todayIso = resolveTodayIso(input.todayIso);
			return buildSnapshot(ctx, state, recoveryWarning, todayIso);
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

				const nextState: ExamPlannerState = {
					version: 1,
					revision: state.revision + 1,
					courses: nextCourses,
					topics: state.topics,
				};
				commit(nextState);
				return buildSnapshot(ctx, state, recoveryWarning, todayIso);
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
				const nextState: ExamPlannerState = {
					version: 1,
					revision: state.revision + 1,
					courses: state.courses.filter((c) => c.id !== id),
					topics: state.topics.filter((t) => t.courseId !== id),
				};
				commit(nextState);
				return buildSnapshot(ctx, state, recoveryWarning, todayIso);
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

				const nextState: ExamPlannerState = {
					version: 1,
					revision: state.revision + 1,
					courses: state.courses,
					topics: nextTopics,
				};
				commit(nextState);
				return buildSnapshot(ctx, state, recoveryWarning, todayIso);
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

				const nextState: ExamPlannerState = {
					version: 1,
					revision: state.revision + 1,
					courses: state.courses,
					topics: [...state.topics, ...created],
				};
				commit(nextState);
				return buildSnapshot(ctx, state, recoveryWarning, todayIso);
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
				const nextState: ExamPlannerState = {
					version: 1,
					revision: state.revision + 1,
					courses: state.courses,
					topics: state.topics.filter((t) => t.id !== id),
				};
				commit(nextState);
				return buildSnapshot(ctx, state, recoveryWarning, todayIso);
			}),
		),
	);

	unregisters.push(
		ctx.handle("export-backup", (): ExportBackupResult => {
			const backup: ExamPlannerBackupPayload = {
				format: BACKUP_FORMAT,
				version: 1,
				exportedAt: new Date().toISOString(),
				courses: state.courses,
				topics: state.topics,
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

				// Mindkét módban ellenőrzi a payloadot (2 MiB, __proto__, format/version, plafonok, hex, examDate, duplikált ID, árva courseId)
				const payload = validateBackupPayload(input.rawJson);

				let nextCourses: Course[];
				let nextTopics: Topic[];

				if (mode === "replace") {
					nextCourses = payload.courses;
					nextTopics = payload.topics;
				} else {
					const courseMap = new Map<string, Course>();
					for (const c of state.courses) courseMap.set(c.id, c);
					for (const c of payload.courses) courseMap.set(c.id, c);

					const topicMap = new Map<string, Topic>();
					for (const t of state.topics) topicMap.set(t.id, t);
					for (const t of payload.topics) topicMap.set(t.id, t);

					nextCourses = [...courseMap.values()];
					nextTopics = [...topicMap.values()];

					// Plan Arbiter R2 #1: összevont darabszám ellenőrzése a 100 / 5000 plafonra!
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
				}

				const nextState: ExamPlannerState = {
					version: 1,
					revision: state.revision + 1,
					courses: nextCourses,
					topics: nextTopics,
				};
				commit(nextState);
				return buildSnapshot(ctx, state, recoveryWarning, todayIso);
			}),
		),
	);

	// Plan Arbiter R2 #3: dismiss-recovery-warning is enqueue() sorosítás alá kerül!
	unregisters.push(
		ctx.handle("dismiss-recovery-warning", (rawInput) =>
			enqueue(() => {
				const input = asInputObject(rawInput);
				const todayIso = resolveTodayIso(input.todayIso);
				recoveryWarning = null;
				ctx.events.emit("state-changed", { revision: state.revision });
				return buildSnapshot(ctx, state, recoveryWarning, todayIso);
			}),
		),
	);

	return () => {
		for (const unregister of unregisters) {
			unregister();
		}
	};
}
