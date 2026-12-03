import * as fs from "node:fs";
import * as path from "node:path";
import {
	assertNoForbiddenKeys,
	assertNotSymlinkDirectory,
	assertSafeChildFile,
	isForbiddenKey,
	isPlainObject,
	writeFileAtomicSync,
} from "./store.ts";
import {
	MAX_QUESTION_USAGE_BYTES,
	type QuestionUsageEntry,
	type QuestionUsageState,
} from "./types.ts";

const USAGE_FILENAME = "question-usage.json";
export const MAX_USAGE_ENTRIES = 10_000;

export function createEmptyQuestionUsageState(): QuestionUsageState {
	return {
		version: 1,
		entries: Object.create(null) as Record<string, QuestionUsageEntry>,
	};
}

export function validateQuestionUsageState(
	raw: unknown,
	maxEntries: number = MAX_USAGE_ENTRIES,
): QuestionUsageState {
	if (!isPlainObject(raw) || raw.version !== 1 || !isPlainObject(raw.entries)) {
		throw new Error("Érvénytelen question-usage.json struktúra.");
	}
	const limit = Math.max(1, Math.floor(maxEntries));
	const validPairs: Array<[string, QuestionUsageEntry]> = [];
	for (const [id, entry] of Object.entries(raw.entries)) {
		const cleanId = id.trim();
		if (!cleanId || cleanId.length > 128 || isForbiddenKey(cleanId)) continue;
		if (!isPlainObject(entry)) continue;
		const servedCount = entry.servedCount;
		const lastServedAt = entry.lastServedAt;
		if (
			typeof servedCount !== "number" ||
			!Number.isInteger(servedCount) ||
			servedCount < 0 ||
			typeof lastServedAt !== "string" ||
			!lastServedAt.trim() ||
			lastServedAt.length > 64
		) {
			continue;
		}
		validPairs.push([cleanId, { servedCount, lastServedAt }]);
	}

	// W2: cap túllépésekor a legrégebbi lastServedAt bejegyzéseket evictáljuk, az újak megmaradnak
	const keptPairs =
		validPairs.length > limit
			? [...validPairs]
					.sort((a, b) => {
						if (a[1].lastServedAt !== b[1].lastServedAt) {
							return a[1].lastServedAt > b[1].lastServedAt ? -1 : 1;
						}
						if (a[0] === b[0]) return 0;
						return a[0] < b[0] ? -1 : 1;
					})
					.slice(0, limit)
			: validPairs;

	const entries = Object.create(null) as Record<string, QuestionUsageEntry>;
	for (const [id, entry] of keptPairs) {
		entries[id] = entry;
	}
	return { version: 1, entries };
}

export interface QuestionUsageStoreOptions {
	maxEntries?: number;
}

/** Atomi futásidejű rotációs telemetria külön question-usage.json fájlban (nem módosítja exam-planner.json / question-bank.json revision-jét). */
export class QuestionUsageStore {
	readonly dataDirectory: string;
	readonly filePath: string;
	readonly maxEntries: number;

	constructor(dataDirectory: string, options: QuestionUsageStoreOptions = {}) {
		this.dataDirectory = path.resolve(dataDirectory);
		this.filePath = path.join(this.dataDirectory, USAGE_FILENAME);
		this.maxEntries = options.maxEntries ?? MAX_USAGE_ENTRIES;
	}

	load(): QuestionUsageState {
		assertNotSymlinkDirectory(this.dataDirectory);
		assertSafeChildFile(this.dataDirectory, this.filePath);

		const stat = fs.lstatSync(this.filePath, { throwIfNoEntry: false });
		if (!stat || stat.size > MAX_QUESTION_USAGE_BYTES) {
			return createEmptyQuestionUsageState();
		}
		try {
			const raw = fs.readFileSync(this.filePath, "utf8");
			const parsed: unknown = JSON.parse(raw);
			assertNoForbiddenKeys(parsed);
			return validateQuestionUsageState(parsed, this.maxEntries);
		} catch {
			return createEmptyQuestionUsageState();
		}
	}

	save(state: QuestionUsageState): QuestionUsageState {
		const validated = validateQuestionUsageState(state, this.maxEntries);
		assertNoForbiddenKeys(validated);
		const serialized = JSON.stringify(validated, null, "\t") + "\n";
		if (Buffer.byteLength(serialized, "utf8") > MAX_QUESTION_USAGE_BYTES) {
			throw new Error("A question-usage.json meghaladja a méretkorlátot.");
		}
		assertNotSymlinkDirectory(this.dataDirectory);
		fs.mkdirSync(this.dataDirectory, { recursive: true });
		assertNotSymlinkDirectory(this.dataDirectory);
		assertSafeChildFile(this.dataDirectory, this.filePath);
		writeFileAtomicSync(this.dataDirectory, this.filePath, serialized);
		return validated;
	}

	recordServed(questionIds: readonly string[], nowIso: string = new Date().toISOString()): QuestionUsageState {
		const uniqueIds = [
			...new Set(
				questionIds
					.map((id) => id.trim())
					.filter((id) => id.length > 0 && id.length <= 128 && !isForbiddenKey(id)),
			),
		];
		if (uniqueIds.length === 0) {
			return this.load();
		}
		const current = this.load();
		const nextEntries = Object.create(null) as Record<string, QuestionUsageEntry>;
		for (const [id, entry] of Object.entries(current.entries)) {
			if (!isForbiddenKey(id)) {
				nextEntries[id] = entry;
			}
		}
		for (const id of uniqueIds) {
			const prev = nextEntries[id];
			nextEntries[id] = {
				servedCount: (prev?.servedCount ?? 0) + 1,
				lastServedAt: nowIso,
			};
		}
		return this.save({
			version: 1,
			entries: nextEntries,
		});
	}
}
