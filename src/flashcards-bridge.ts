export const FLASHCARDS_AVAILABILITY_TIMEOUT_MS = 2_500;
export const FLASHCARDS_AVAILABILITY_TTL_MS = 30_000;
export const FLASHCARDS_COMMIT_FREEZE_TIMEOUT_MS = 5_000;

export type CommitFreezeSourceKind = "exam_planner_proposal" | "cold_check" | "mistracker" | "manual";

export interface CommitFreezeInput {
	requestId: string;
	deckName: string;
	deckId?: string;
	deckSpec?: {
		name: string;
		sourceId?: string;
		meta?: {
			courseId?: string;
			topicId?: string;
		};
	};
	sourceKind: CommitFreezeSourceKind;
	meta?: {
		courseId?: string;
		topicId?: string;
		chatId?: string;
		proposalId?: string;
	};
	cards: Array<{
		question: string;
		answer: string;
		name?: string;
		statement?: string;
		mistakeId?: string;
	}>;
}

export type CommitFreezeResult =
	| { ok: true; addedCount: number; skippedDuplicateCount: number; deckId: string }
	| { ok: false; unavailable: boolean; error: string };

export interface FlashcardsBridgeOptions {
	fetchFn?: typeof fetch;
	nowFn?: () => number;
	bypassCache?: boolean;
}

interface AvailabilityCacheEntry {
	available: boolean;
	expiresAt: number;
}

let availabilityCache: AvailabilityCacheEntry | null = null;

export function resetFlashcardsAvailabilityCache(): void {
	availabilityCache = null;
}

function createComposedAbortSignal(
	timeoutMs: number,
	callerSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void; wasTimeout: () => boolean } {
	const controller = new AbortController();
	let timedOut = false;

	const onCallerAbort = (): void => {
		if (!controller.signal.aborted) {
			controller.abort(callerSignal?.reason);
		}
	};

	if (callerSignal?.aborted) {
		controller.abort(callerSignal.reason);
		return {
			signal: controller.signal,
			cleanup: () => {},
			wasTimeout: () => false,
		};
	}

	if (callerSignal) {
		callerSignal.addEventListener("abort", onCallerAbort, { once: true });
	}

	const timer = setTimeout(() => {
		timedOut = true;
		if (!controller.signal.aborted) {
			controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
		}
	}, timeoutMs);

	return {
		signal: controller.signal,
		cleanup: () => {
			clearTimeout(timer);
			if (callerSignal) {
				callerSignal.removeEventListener("abort", onCallerAbort);
			}
		},
		wasTimeout: () => timedOut,
	};
}

function isFlashcardsPluginActive(raw: unknown): boolean {
	let list: unknown[] = [];
	if (Array.isArray(raw)) {
		list = raw;
	} else if (raw && typeof raw === "object" && Array.isArray((raw as { plugins?: unknown }).plugins)) {
		list = (raw as { plugins: unknown[] }).plugins;
	}
	return list.some((entry) => {
		if (!entry || typeof entry !== "object") return false;
		const rec = entry as Record<string, unknown>;
		return rec.id === "flashcards" && rec.enabled === true && rec.status === "active";
	});
}

export async function checkFlashcardsAvailable(
	signal?: AbortSignal,
	options?: FlashcardsBridgeOptions,
): Promise<boolean> {
	if (signal?.aborted) {
		return false;
	}
	const nowFn = options?.nowFn ?? Date.now;
	const now = nowFn();
	if (!options?.bypassCache && availabilityCache && now < availabilityCache.expiresAt) {
		return availabilityCache.available;
	}

	const fetchFn = options?.fetchFn ?? globalThis.fetch;
	if (typeof fetchFn !== "function") {
		return false;
	}

	const composed = createComposedAbortSignal(FLASHCARDS_AVAILABILITY_TIMEOUT_MS, signal);
	try {
		const res = await fetchFn("/api/plugins", {
			method: "GET",
			headers: { Accept: "application/json" },
			signal: composed.signal,
		});
		if (!res.ok) {
			availabilityCache = { available: false, expiresAt: nowFn() + FLASHCARDS_AVAILABILITY_TTL_MS };
			return false;
		}
		const payload: unknown = await res.json();
		const available = isFlashcardsPluginActive(payload);
		availabilityCache = { available, expiresAt: nowFn() + FLASHCARDS_AVAILABILITY_TTL_MS };
		return available;
	} catch {
		if (!signal?.aborted) {
			availabilityCache = { available: false, expiresAt: nowFn() + FLASHCARDS_AVAILABILITY_TTL_MS };
		}
		return false;
	} finally {
		composed.cleanup();
	}
}

function extractErrorMessage(raw: unknown): string | null {
	if (!raw || typeof raw !== "object") return null;
	const rec = raw as Record<string, unknown>;
	if (typeof rec.error === "string" && rec.error.trim()) {
		return rec.error.trim();
	}
	if (typeof rec.message === "string" && rec.message.trim()) {
		return rec.message.trim();
	}
	return null;
}

export async function commitFreezeCards(
	input: CommitFreezeInput,
	signal?: AbortSignal,
	options?: FlashcardsBridgeOptions,
): Promise<CommitFreezeResult> {
	if (signal?.aborted) {
		return { ok: false, unavailable: false, error: "Request aborted." };
	}

	const fetchFn = options?.fetchFn ?? globalThis.fetch;
	if (typeof fetchFn !== "function") {
		return { ok: false, unavailable: true, error: "Fetch API unavailable." };
	}

	const composed = createComposedAbortSignal(FLASHCARDS_COMMIT_FREEZE_TIMEOUT_MS, signal);
	try {
		const res = await fetchFn("/api/plugins/flashcards/call", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: JSON.stringify({
				operation: "commit-freeze",
				input,
			}),
			signal: composed.signal,
		});

		let parsedJson: unknown = null;
		try {
			parsedJson = await res.json();
		} catch {
			parsedJson = null;
		}

		if (!res.ok) {
			const unavailable = res.status === 404 || res.status === 409 || res.status === 502 || res.status === 503;
			if (unavailable) {
				resetFlashcardsAvailabilityCache();
			}
			const errMsg = extractErrorMessage(parsedJson) ?? `Flashcards RPC failed with HTTP ${res.status}.`;
			return { ok: false, unavailable, error: errMsg };
		}

		const envelope = parsedJson && typeof parsedJson === "object" ? (parsedJson as Record<string, unknown>) : {};
		const result =
			envelope.result && typeof envelope.result === "object"
				? (envelope.result as Record<string, unknown>)
				: envelope;

		if (result.ok === false) {
			const unavailable = result.unavailable === true;
			if (unavailable) {
				resetFlashcardsAvailabilityCache();
			}
			return {
				ok: false,
				unavailable,
				error: extractErrorMessage(result) ?? "Flashcards commit-freeze rejected.",
			};
		}

		const addedCount =
			typeof result.addedCount === "number" && Number.isFinite(result.addedCount)
				? result.addedCount
				: typeof result.added === "number" && Number.isFinite(result.added)
					? result.added
					: 0;
		const skippedDuplicateCount =
			typeof result.skippedDuplicateCount === "number" && Number.isFinite(result.skippedDuplicateCount)
				? result.skippedDuplicateCount
				: typeof result.skipped === "number" && Number.isFinite(result.skipped)
					? result.skipped
					: 0;
		const deckId = typeof result.deckId === "string" ? result.deckId : "";

		return {
			ok: true,
			addedCount,
			skippedDuplicateCount,
			deckId,
		};
	} catch (error) {
		if (signal?.aborted) {
			return { ok: false, unavailable: false, error: "Request aborted." };
		}
		if (composed.wasTimeout()) {
			return {
				ok: false,
				unavailable: true,
				error: `Flashcards commit-freeze timed out after ${FLASHCARDS_COMMIT_FREEZE_TIMEOUT_MS}ms.`,
			};
		}
		resetFlashcardsAvailabilityCache();
		const message = error instanceof Error && error.message ? error.message : "Network error calling flashcards plugin.";
		return { ok: false, unavailable: true, error: message };
	} finally {
		composed.cleanup();
	}
}
