import type {
	CourseMockMistakeWindow,
	CourseMockMode,
	CourseMockQuestionCount,
	GraphContextPick,
	PracticeTarget,
	PrepareCourseMockLaunchResult,
	PrepareSessionLaunchResult,
	PrepareSmartPracticeLaunchResult,
} from "./types.ts";

export const OPENING_PROMPT_PREFIX = "lh.openingPrompt.";
export const VALID_CHAT_ID_RE = /^[A-Za-z0-9_-]+$/;

function normalizeFolderName(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

export interface StorageLike {
	setItem(key: string, value: string): void;
	getItem(key: string): string | null;
	removeItem(key: string): void;
}

export interface FetchResponseLike {
	ok: boolean;
	status: number;
	json(): Promise<unknown>;
}

export type FetchLike = (
	input: string,
	init?: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
		signal?: AbortSignal;
	},
) => Promise<FetchResponseLike>;

export function openingPromptKey(chatId: string): string {
	return `${OPENING_PROMPT_PREFIX}${chatId}`;
}

export function clearOpeningPromptKey(chatId: string, storage: StorageLike): void {
	try {
		storage.removeItem(openingPromptKey(chatId));
	} catch {
		// best-effort rollback
	}
}

export function stashOpeningPromptWithReadback(chatId: string, text: string, storage: StorageLike): boolean {
	const key = openingPromptKey(chatId);
	const serialized = JSON.stringify({ text, attempted: false });
	try {
		storage.setItem(key, serialized);
		const readBack = storage.getItem(key);
		if (readBack !== serialized) {
			clearOpeningPromptKey(chatId, storage);
			return false;
		}
		return true;
	} catch {
		clearOpeningPromptKey(chatId, storage);
		return false;
	}
}

export interface LaunchTopicSessionDeps {
	call: <T = unknown>(operation: string, input?: unknown) => Promise<T>;
	openSession: (chatId: string) => void;
	fetchFn?: FetchLike;
	storage?: StorageLike;
	todayIso?: string;
	signal?: AbortSignal;
}

export interface LaunchTopicSessionInput {
	topicId: string;
	kind: "teach" | "practice";
}

export async function launchTopicSession(
	deps: LaunchTopicSessionDeps,
	input: LaunchTopicSessionInput,
): Promise<{ chatId: string; title: string }> {
	const todayParam = deps.todayIso !== undefined ? { todayIso: deps.todayIso } : {};
	const prepared = await deps.call<PrepareSessionLaunchResult>("prepare-session-launch", {
		topicId: input.topicId,
		kind: input.kind,
		...todayParam,
	});

	if (deps.signal?.aborted) {
		throw new Error("A munkamenet indítása megszakadt.");
	}

	const folderName = normalizeFolderName(prepared.courseName);
	const body: Record<string, unknown> = {
		title: prepared.title,
		...(folderName ? { folderName } : {}),
		...(input.kind === "practice" ? { kind: "practice" } : {}),
		...(input.kind === "teach" && prepared.skipProbing === true ? { skipProbing: true } : {}),
		...(prepared.propositions.length > 0 ? { graphContext: { propositions: prepared.propositions } } : {}),
	};

	const res = deps.fetchFn
		? await deps.fetchFn("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				...(deps.signal ? { signal: deps.signal } : {}),
			})
		: await fetch("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				...(deps.signal ? { signal: deps.signal } : {}),
			});

	if (!res.ok) {
		throw new Error(`Nem sikerült létrehozni az új munkamenetet (HTTP ${res.status}).`);
	}

	const created = (await res.json()) as { id?: unknown; title?: unknown };
	const chatId = typeof created?.id === "string" ? created.id : "";
	if (!VALID_CHAT_ID_RE.test(chatId)) {
		throw new Error("A szerver érvénytelen munkamenet-azonosítót adott vissza.");
	}

	const storage: StorageLike | null =
		deps.storage ?? (typeof globalThis.sessionStorage !== "undefined" ? globalThis.sessionStorage : null);
	if (!storage) {
		throw new Error("A böngésző sessionStorage nem érhető el — a nyitó prompt nem tárolható. Használd a prompt másolása menüpontot.");
	}

	const stashedOk = stashOpeningPromptWithReadback(chatId, prepared.prompt, storage);
	if (!stashedOk) {
		clearOpeningPromptKey(chatId, storage);
		throw new Error(
			"Nem sikerült eltárolni a nyitó promptot a sessionStorage-ban (read-back hiba). A munkamenet nem nyílt meg; használd a prompt másolása lehetőséget.",
		);
	}

	try {
		await deps.call("link-topic-session", {
			topicId: input.topicId,
			chatId,
			...todayParam,
		});
	} catch (error) {
		clearOpeningPromptKey(chatId, storage);
		throw error;
	}

	if (deps.signal?.aborted) {
		clearOpeningPromptKey(chatId, storage);
		throw new Error("A munkamenet indítása megszakadt.");
	}

	deps.openSession(chatId);
	return {
		chatId,
		title: typeof created.title === "string" && created.title.trim() ? created.title : prepared.title,
	};
}

export interface LaunchSmartSessionInput {
	target: PracticeTarget;
	sessionKind: "practice" | "teach";
}

function buildTimeoutSignal(parent?: AbortSignal, timeoutMs = 2500): AbortSignal | undefined {
	if (typeof AbortSignal === "undefined") return parent;
	const timeoutSig = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined;
	if (parent && timeoutSig && typeof AbortSignal.any === "function") {
		return AbortSignal.any([parent, timeoutSig]);
	}
	return timeoutSig ?? parent;
}

/** 1-témás Practice/Teach indítás (manuális tétel vagy Learning Path node) + best-effort kétirányú sessions.link. */
export async function launchSmartSession(
	deps: LaunchTopicSessionDeps,
	input: LaunchSmartSessionInput,
): Promise<{ chatId: string; title: string; learningPathLinked: boolean }> {
	const todayParam = deps.todayIso !== undefined ? { todayIso: deps.todayIso } : {};
	const prepared = await deps.call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
		target: input.target,
		sessionKind: input.sessionKind,
		...todayParam,
	});

	if (deps.signal?.aborted) {
		throw new Error("A munkamenet indítása megszakadt.");
	}

	const folderName = normalizeFolderName(prepared.courseName);
	const body: Record<string, unknown> = {
		title: prepared.title,
		...(folderName ? { folderName } : {}),
		...(input.sessionKind === "practice" ? { kind: "practice" } : {}),
		...(input.sessionKind === "teach" && prepared.skipProbing === true ? { skipProbing: true } : {}),
		...(prepared.propositions.length > 0 ? { graphContext: { propositions: prepared.propositions } } : {}),
	};

	const res = deps.fetchFn
		? await deps.fetchFn("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				...(deps.signal ? { signal: deps.signal } : {}),
			})
		: await fetch("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				...(deps.signal ? { signal: deps.signal } : {}),
			});

	if (!res.ok) {
		throw new Error(`Nem sikerült létrehozni az új munkamenetet (HTTP ${res.status}).`);
	}

	const created = (await res.json()) as { id?: unknown; title?: unknown };
	const chatId = typeof created?.id === "string" ? created.id : "";
	if (!VALID_CHAT_ID_RE.test(chatId)) {
		throw new Error("A szerver érvénytelen munkamenet-azonosítót adott vissza.");
	}

	const storage: StorageLike | null =
		deps.storage ?? (typeof globalThis.sessionStorage !== "undefined" ? globalThis.sessionStorage : null);
	if (!storage) {
		throw new Error("A böngésző sessionStorage nem érhető el — a nyitó prompt nem tárolható.");
	}

	const stashedOk = stashOpeningPromptWithReadback(chatId, prepared.prompt, storage);
	if (!stashedOk) {
		clearOpeningPromptKey(chatId, storage);
		throw new Error("Nem sikerült eltárolni a nyitó promptot a sessionStorage-ban (read-back hiba).");
	}

	try {
		if (input.target.kind === "topic") {
			await deps.call("link-topic-session", {
				topicId: input.target.topicId,
				chatId,
				...todayParam,
			});
		} else {
			await deps.call("link-path-node-session", {
				pathId: input.target.pathId,
				nodeId: input.target.nodeId,
				chatId,
				...todayParam,
			});
		}
	} catch (error) {
		clearOpeningPromptKey(chatId, storage);
		throw error;
	}

	if (deps.signal?.aborted) {
		clearOpeningPromptKey(chatId, storage);
		throw new Error("A munkamenet indítása megszakadt.");
	}

	// Best-effort kétirányú Learning Paths szinkron (csak path-node esetén; 4xx/5xx/timeout csendben elnyelve!)
	let learningPathLinked = false;
	if (input.target.kind === "path-node") {
		const linkSignal = buildTimeoutSignal(deps.signal, 2500);
		// R2 Plan Arbiter kritikus pont: sessions.link kind === "practice" | "teaching"
		const linkBody = JSON.stringify({
			operation: "sessions.link",
			input: {
				pathId: input.target.pathId,
				nodeId: input.target.nodeId,
				chatId,
				kind: input.sessionKind === "practice" ? "practice" : "teaching",
			},
		});
		try {
			const lpRes = deps.fetchFn
				? await deps.fetchFn("/api/plugins/learning-path/call", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: linkBody,
						...(linkSignal ? { signal: linkSignal } : {}),
					})
				: await fetch("/api/plugins/learning-path/call", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: linkBody,
						...(linkSignal ? { signal: linkSignal } : {}),
					});
			learningPathLinked = lpRes.ok;
		} catch {
			learningPathLinked = false;
		}
	}

	deps.openSession(chatId);
	return {
		chatId,
		title: typeof created.title === "string" && created.title.trim() ? created.title : prepared.title,
		learningPathLinked,
	};
}

export interface LaunchCourseMockInput {
	courseId: string;
	topicIds?: string[];
	questionCount?: CourseMockQuestionCount;
	mode?: CourseMockMode;
	mistakeWindow?: CourseMockMistakeWindow;
}

/** Többtémás Vizsga-főpróba (Practice) indítása: POST /api/chats -> openingPrompt -> link-course-mock-session (0 FSRS-szennyezés!). */
export async function launchCourseMockSession(
	deps: LaunchTopicSessionDeps,
	input: LaunchCourseMockInput,
): Promise<{ chatId: string; title: string; selectedTopicIds: string[] }> {
	const todayParam = deps.todayIso !== undefined ? { todayIso: deps.todayIso } : {};
	const prepared = await deps.call<PrepareCourseMockLaunchResult>("prepare-course-mock-launch", {
		courseId: input.courseId,
		...(input.topicIds !== undefined ? { topicIds: input.topicIds } : {}),
		...(input.questionCount !== undefined ? { questionCount: input.questionCount } : {}),
		...(input.mode !== undefined ? { mode: input.mode } : {}),
		...(input.mistakeWindow !== undefined ? { mistakeWindow: input.mistakeWindow } : {}),
		recordUsage: true,
		...todayParam,
	});

	if (deps.signal?.aborted) {
		throw new Error("A főpróba indítása megszakadt.");
	}

	const folderName = normalizeFolderName(prepared.courseName);
	const body: Record<string, unknown> = {
		title: prepared.title,
		...(folderName ? { folderName } : {}),
		kind: "practice",
		...(prepared.propositions.length > 0 ? { graphContext: { propositions: prepared.propositions } } : {}),
	};

	const res = deps.fetchFn
		? await deps.fetchFn("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				...(deps.signal ? { signal: deps.signal } : {}),
			})
		: await fetch("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				...(deps.signal ? { signal: deps.signal } : {}),
			});

	if (!res.ok) {
		throw new Error(`Nem sikerült létrehozni az új főpróba-munkamenetet (HTTP ${res.status}).`);
	}

	const created = (await res.json()) as { id?: unknown; title?: unknown };
	const chatId = typeof created?.id === "string" ? created.id : "";
	if (!VALID_CHAT_ID_RE.test(chatId)) {
		throw new Error("A szerver érvénytelen munkamenet-azonosítót adott vissza.");
	}

	const storage: StorageLike | null =
		deps.storage ?? (typeof globalThis.sessionStorage !== "undefined" ? globalThis.sessionStorage : null);
	if (!storage) {
		throw new Error(
			"A böngésző sessionStorage nem érhető el — a nyitó prompt nem tárolható. Használd a Prompt másolása gombot.",
		);
	}

	const stashedOk = stashOpeningPromptWithReadback(chatId, prepared.prompt, storage);
	if (!stashedOk) {
		clearOpeningPromptKey(chatId, storage);
		throw new Error(
			"Nem sikerült eltárolni a nyitó promptot a sessionStorage-ban (read-back hiba). Használd a Prompt másolása lehetőséget.",
		);
	}

	try {
		await deps.call("link-course-mock-session", {
			courseId: prepared.courseId,
			chatId,
			topicIds: prepared.selectedTopicIds,
			mode: prepared.mode,
			questionCount: prepared.questionCount,
			mistakeWindow: prepared.mistakeWindow,
			...todayParam,
		});
	} catch (error) {
		clearOpeningPromptKey(chatId, storage);
		throw error;
	}

	if (deps.signal?.aborted) {
		clearOpeningPromptKey(chatId, storage);
		throw new Error("A főpróba indítása megszakadt.");
	}

	deps.openSession(chatId);
	return {
		chatId,
		title: typeof created.title === "string" && created.title.trim() ? created.title : prepared.title,
		selectedTopicIds: prepared.selectedTopicIds,
	};
}

export interface LaunchColdCheckInput {
	topicId: string;
}

export interface PrepareColdCheckLaunchPayload {
	topicId: string;
	courseId: string;
	courseName?: string;
	title: string;
	prompt: string;
	propositions?: GraphContextPick[];
	maxItems?: number;
	targetMinutes?: number;
}

/** Launches a short Cold Check session (native practice chat, never sends skipProbing). */
export async function launchColdCheckSession(
	deps: LaunchTopicSessionDeps,
	input: LaunchColdCheckInput,
): Promise<{ chatId: string; title: string; topicId: string; courseId: string }> {
	const todayParam = deps.todayIso !== undefined ? { todayIso: deps.todayIso } : {};
	const prepared = await deps.call<PrepareColdCheckLaunchPayload>("prepare-cold-check-launch", {
		topicId: input.topicId,
		...todayParam,
	});

	if (deps.signal?.aborted) {
		throw new Error("A hideg próba indítása megszakadt.");
	}

	const propositions = Array.isArray(prepared.propositions) ? prepared.propositions : [];
	const folderName = normalizeFolderName(prepared.courseName);
	const body: Record<string, unknown> = {
		title: prepared.title,
		...(folderName ? { folderName } : {}),
		kind: "practice",
		...(propositions.length > 0 ? { graphContext: { propositions } } : {}),
	};

	const res = deps.fetchFn
		? await deps.fetchFn("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				...(deps.signal ? { signal: deps.signal } : {}),
			})
		: await fetch("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				...(deps.signal ? { signal: deps.signal } : {}),
			});

	if (!res.ok) {
		throw new Error(`Nem sikerült létrehozni az új hideg próba munkamenetet (HTTP ${res.status}).`);
	}

	const created = (await res.json()) as { id?: unknown; title?: unknown };
	const chatId = typeof created?.id === "string" ? created.id : "";
	if (!VALID_CHAT_ID_RE.test(chatId)) {
		throw new Error("A szerver érvénytelen munkamenet-azonosítót adott vissza.");
	}

	const storage: StorageLike | null =
		deps.storage ?? (typeof globalThis.sessionStorage !== "undefined" ? globalThis.sessionStorage : null);
	if (!storage) {
		throw new Error("A böngésző sessionStorage nem érhető el — a nyitó prompt nem tárolható.");
	}

	const stashedOk = stashOpeningPromptWithReadback(chatId, prepared.prompt, storage);
	if (!stashedOk) {
		clearOpeningPromptKey(chatId, storage);
		throw new Error("Nem sikerült eltárolni a nyitó promptot a sessionStorage-ban (read-back hiba).");
	}

	const resolvedTopicId =
		typeof prepared.topicId === "string" && prepared.topicId.trim() ? prepared.topicId.trim() : input.topicId;
	const resolvedCourseId = typeof prepared.courseId === "string" ? prepared.courseId.trim() : "";

	try {
		await deps.call("link-cold-check-session", {
			chatId,
			topicId: resolvedTopicId,
			courseId: resolvedCourseId,
			startedAt: new Date().toISOString(),
			...(prepared.maxItems !== undefined ? { maxItems: prepared.maxItems } : {}),
			...(prepared.targetMinutes !== undefined ? { targetMinutes: prepared.targetMinutes } : {}),
			...todayParam,
		});
	} catch (error) {
		clearOpeningPromptKey(chatId, storage);
		throw error;
	}

	if (deps.signal?.aborted) {
		clearOpeningPromptKey(chatId, storage);
		throw new Error("A hideg próba indítása megszakadt.");
	}

	deps.openSession(chatId);
	return {
		chatId,
		title: typeof created.title === "string" && created.title.trim() ? created.title : prepared.title,
		topicId: resolvedTopicId,
		courseId: resolvedCourseId,
	};
}
