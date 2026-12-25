import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { PluginBackendContext, PluginFrontendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import {
	ExternalCardSyncReader,
	readExternalCardLoad,
	type ReadUtf8BoundedOutcome,
} from "../src/card-load-sync.ts";
import {
	buildFocusReport,
	computeMomentumSnapshot,
	serializeFocusReport,
} from "../src/momentum.ts";
import {
	formatMomentumExternalCardsLine,
	registerMomentumTopBar,
} from "../src/momentum-ui.ts";
import { renderTodayView } from "../src/today-view.ts";
import {
	FOCUS_REPORT_FILENAME,
	MAX_FOCUS_REPORT_BYTES,
	type AdaptiveRoadmapSnapshot,
	type ExternalCardLoadSummary,
	type MomentumSnapshot,
	type PlannerSnapshot,
} from "../src/types.ts";
import {
	formatCourseCardHealthSegment,
	formatTopicCardHealthText,
	mountPlannerView,
} from "../src/view.ts";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");
const EMOJI_RE = /\p{Extended_Pictographic}/u;

const tempDirs: string[] = [];

function makeTempDir(prefix = "ep-softwire-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function writeJson(filePath: string, data: unknown): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
}

function ioStorePath(root: string): string {
	return path.join(root, "plugins", "image-occlusion", "data", "store.json");
}

function fcStorePath(root: string): string {
	return path.join(root, "core-plugin-data", "flashcards", "flashcards.json");
}

function bumpMtime(filePath: string, deltaMs = 2_000): void {
	const st = fs.statSync(filePath);
	const nextSec = (st.mtimeMs + deltaMs) / 1000;
	fs.utimesSync(filePath, nextSec, nextSec);
}

function makeSchedule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		due: Date.UTC(2026, 5, 1, 10, 0, 0),
		stability: 4,
		difficulty: 5,
		elapsed_days: 1,
		scheduled_days: 2,
		reps: 1,
		lapses: 0,
		learning_steps: 0,
		state: 0,
		last_review: null,
		...overrides,
	};
}

function createPrng(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(1664525, s) + 1013904223) >>> 0;
		return s / 0x100000000;
	};
}

function createMinimalRoadmap(): AdaptiveRoadmapSnapshot {
	return {
		todayIso: "2026-06-10",
		hasActiveExams: false,
		horizonDays: 30,
		calibration: {
			activeDaysLast14: 5,
			completedTopicsCount: 3,
			ewmaActiveDayMinutes: 90,
			effectiveActiveDayMinutes: 90,
			effectiveStudyFreq: 0.7,
			minutesPerTEU: 45,
			effectiveDailyCapacityTEU: 2.0,
			calibrationLevel: "calibrated",
			calibrationLabel: "Kalibrált",
		},
		totalDailyCapacityTEU: 2.0,
		reviewOverheadTodayTEU: 0,
		newCapacityTodayTEU: 2.0,
		exams: [],
		dailyNewSlotAllocation: {},
		trigger: null,
		appliedOverlay: null,
		hydratingTelemetry: false,
	};
}

interface BackendHarness {
	call: <T = unknown>(op: string, input?: unknown) => Promise<T>;
	emitted: Array<{ topic: string; data: unknown }>;
	dispatchHostEvent: (event: Record<string, unknown>) => void;
	dispose: () => void;
}

function createBackendHarness(opts: {
	dataDirectory: string;
	learningDirectory: string;
	sessions?: Array<{ id: string; title: string; kind: "teach" | "practice"; updatedAt: string }>;
	propositions?: Array<{ id: string; name: string; statement: string }>;
	nodeSessions?: Record<string, string[]>;
	activateFn?: (ctx: PluginBackendContext) => () => void;
}): BackendHarness {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const listeners = new Set<(event: Record<string, unknown>) => void>();
	const abortController = new AbortController();

	const sessions = (opts.sessions ?? []).map((s) => ({
		id: s.id,
		title: s.title,
		kind: s.kind,
		updatedAt: s.updatedAt,
		messageCount: 4,
		phase: "active",
		busy: false,
		pendingQuestion: false,
		pendingProblem: false,
	}));

	const ctx = {
		manifest: { id: "exam-planner", name: "Exam Planner", version: "4.4.0", apiVersion: 1 },
		directory: opts.dataDirectory,
		dataDirectory: opts.dataDirectory,
		signal: abortController.signal,
		cleanup: () => undefined,
		learning: {
			directory: opts.learningDirectory,
			listSessions: () => sessions,
			getSession: (id: string) => {
				const found = sessions.find((s) => s.id === id);
				if (!found) return null;
				return {
					id: found.id,
					title: found.title,
					kind: found.kind,
					updatedAt: found.updatedAt,
					messages: [],
				};
			},
			graph: () => ({
				nodes: [],
				propositions: opts.propositions ?? [],
				edges: [],
				logicalEdges: [],
				impLinks: [],
				chains: [],
				sessions: {},
				fileSources: {},
				nodeSessions: opts.nodeSessions ?? {},
				clusters: [],
			}),
		},
		inference: {
			catalog: async () => ({
				models: [],
				defaults: null,
				rolePins: {},
				slots: { strong: null, cheap: null, vision: null },
				providers: [],
			}),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () => {
				throw new Error("unused");
			},
		},
		registerInstructions: () => () => undefined,
		registerTools: () => () => undefined,
		handle(name: string, fn: (input: unknown) => unknown | Promise<unknown>) {
			handlers.set(name, fn);
			return () => handlers.delete(name);
		},
		events: {
			on(listener: (event: Record<string, unknown>) => void) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			emit(topic: string, data?: unknown) {
				emitted.push({ topic, data });
			},
		},
	} as unknown as PluginBackendContext;

	const runActivate = opts.activateFn ?? activate;
	const disposeInner = runActivate(ctx);
	return {
		async call<T = unknown>(op: string, input: unknown = {}): Promise<T> {
			const fn = handlers.get(op);
			assert.ok(fn, `Ismeretlen RPC: ${op}`);
			return (await fn(input)) as T;
		},
		emitted,
		dispatchHostEvent(event: Record<string, unknown>) {
			for (const listener of [...listeners]) listener(event);
		},
		dispose() {
			abortController.abort();
			disposeInner();
		},
	};
}

class FakeDomNode {
	tagName: string;
	className = "";
	textContent = "";
	title = "";
	value = "";
	type = "";
	hidden = false;
	style: Record<string, string> = {};
	attrs = new Map<string, string>();
	children: FakeDomNode[] = [];
	listeners = new Map<string, Array<() => void>>();

	constructor(tagName: string) {
		this.tagName = tagName.toLowerCase();
	}

	setAttribute(name: string, value: string): void {
		this.attrs.set(name, value);
	}

	getAttribute(name: string): string | null {
		return this.attrs.get(name) ?? null;
	}

	appendChild(child: FakeDomNode): FakeDomNode {
		this.children.push(child);
		return child;
	}

	append(...nodes: Array<FakeDomNode | string>): void {
		for (const n of nodes) {
			if (typeof n === "string") {
				const t = new FakeDomNode("#text");
				t.textContent = n;
				this.children.push(t);
			} else {
				this.children.push(n);
			}
		}
	}

	replaceChildren(...nodes: FakeDomNode[]): void {
		this.children = [...nodes];
	}

	addEventListener(type: string, fn: () => void, opts?: { signal?: AbortSignal }): void {
		if (opts?.signal?.aborted) return;
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
		opts?.signal?.addEventListener(
			"abort",
			() => {
				const cur = this.listeners.get(type);
				if (cur) {
					const idx = cur.indexOf(fn);
					if (idx !== -1) cur.splice(idx, 1);
				}
			},
			{ once: true },
		);
	}

	click(): void {
		for (const fn of [...(this.listeners.get("click") ?? [])]) {
			fn();
		}
	}

	get fullText(): string {
		if (this.children.length === 0) return this.textContent;
		return this.textContent + this.children.map((c) => c.fullText).join("");
	}

	findAll(pred: (n: FakeDomNode) => boolean, out: FakeDomNode[] = []): FakeDomNode[] {
		if (pred(this)) out.push(this);
		for (const c of this.children) c.findAll(pred, out);
		return out;
	}
}

function withFakeDocument<T>(fn: () => Promise<T> | T): Promise<T> | T {
	const prevDoc = (globalThis as { document?: unknown }).document;
	const prevInput = (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement;
	(globalThis as { HTMLInputElement?: unknown }).HTMLInputElement = class FakeHTMLInputElement {};
	(globalThis as { document?: unknown }).document = {
		activeElement: null,
		createElement: (tag: string) => new FakeDomNode(tag),
		createTextNode: (text: string) => {
			const n = new FakeDomNode("#text");
			n.textContent = text;
			return n;
		},
	};
	const restore = () => {
		if (prevDoc === undefined) {
			delete (globalThis as { document?: unknown }).document;
		} else {
			(globalThis as { document?: unknown }).document = prevDoc;
		}
		if (prevInput === undefined) {
			delete (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement;
		} else {
			(globalThis as { HTMLInputElement?: unknown }).HTMLInputElement = prevInput;
		}
	};
	try {
		const res = fn();
		if (res && typeof (res as Promise<T>).then === "function") {
			return (res as Promise<T>).finally(restore);
		}
		restore();
		return res;
	} catch (err) {
		restore();
		throw err;
	}
}

describe("S1: ExternalCardSyncReader cache, fstat TOCTOU, invalidation & transient read_error", () => {
	it("hits raw-model cache on unchanged (mtimeMs,size) while recomputing time-dependent projections across 04:00 rollover", () => {
		const root = makeTempDir();
		const fcPath = fcStorePath(root);
		const beforeRollover = new Date(2026, 5, 11, 3, 59, 0); // studyDay 2026-06-10
		const atRollover = new Date(2026, 5, 11, 4, 0, 0); // studyDay 2026-06-11
		const lateNightMs = new Date(2026, 5, 11, 2, 15, 0).getTime(); // studyDay 2026-06-10

		writeJson(fcPath, {
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "d1", name: "Algoritmusok", newLimit: 5, propositionIds: ["p1"] }],
			propositions: {
				p1: {
					id: "p1",
					origin: "graph",
					cues: [{ id: "q1", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 5, due: atRollover.getTime(), dueDay: "2026-06-11" }),
				},
			},
			reviews: [{ id: "r1", propositionId: "p1", rating: 3, introduced: false, at: lateNightMs, deckIds: ["d1"] }],
		});

		const statBefore = fs.statSync(fcPath);
		let readCount = 0;
		const reader = new ExternalCardSyncReader(root, {
			readFile(filePath, maxBytes): ReadUtf8BoundedOutcome {
				readCount += 1;
				const fd = fs.openSync(filePath, "r");
				try {
					const st = fs.fstatSync(fd);
					if (st.size > maxBytes) return { ok: false, reason: "too_large" };
					return { ok: true, text: fs.readFileSync(fd, "utf8"), mtimeMs: st.mtimeMs, size: st.size };
				} finally {
					fs.closeSync(fd);
				}
			},
		});

		const res1 = reader.readCardLoad(beforeRollover);
		const res2 = reader.readCardLoad(atRollover);
		assert.equal(readCount, 1, "Unchanged file must hit raw-model cache on second call");

		// Projections MUST differ across 04:00 rollover despite 100% cache hit!
		assert.equal(res1.flashcards.dueReviewCount, 0);
		assert.equal(res1.flashcards.strongCount, 1);
		assert.equal(res1.flashcards.reviewedTodayCount, 1);

		assert.equal(res2.flashcards.dueReviewCount, 1);
		assert.equal(res2.flashcards.strongCount, 0);
		assert.equal(res2.flashcards.reviewedTodayCount, 0);

		// Strict read-only check
		const statAfter = fs.statSync(fcPath);
		assert.equal(statAfter.mtimeMs, statBefore.mtimeMs);
		assert.equal(statAfter.size, statBefore.size);
	});

	it("invalidates on size change and utimesSync same-size write; clears cache on enoent/symlink/corrupt/version/__proto__/>10MiB; falls back ONLY on transient read_error", () => {
		const root = makeTempDir();
		const fcPath = fcStorePath(root);
		const ioPath = ioStorePath(root);
		const now = new Date(2026, 5, 10, 12, 0, 0);

		const makeFc = (dueDay: string, extraProp = false) => ({
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "d1", name: "Statisztika", newLimit: 5, propositionIds: extraProp ? ["p1", "p2"] : ["p1"] }],
			propositions: {
				p1: {
					id: "p1",
					origin: "graph",
					cues: [{ id: "q1", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 6, dueDay, due: now.getTime() }),
				},
				...(extraProp
					? {
							p2: {
								id: "p2",
								origin: "graph",
								cues: [{ id: "q2", question: "Q2", answer: "A2" }],
								schedule: makeSchedule({ state: 3, stability: 1, lapses: 1, due: now.getTime() - 1000 }),
							},
						}
					: {}),
			},
			reviews: [],
		});

		writeJson(fcPath, makeFc("2026-06-15", false));

		let forcedError: "read_error" | "enoent" | "too_large" | null = null;
		let readCalls = 0;
		const reader = new ExternalCardSyncReader(root, {
			readFile(filePath, maxBytes): ReadUtf8BoundedOutcome {
				readCalls += 1;
				if (forcedError) return { ok: false, reason: forcedError };
				const fd = fs.openSync(filePath, "r");
				try {
					const st = fs.fstatSync(fd);
					if (st.size > maxBytes) return { ok: false, reason: "too_large" };
					return { ok: true, text: fs.readFileSync(fd, "utf8"), mtimeMs: st.mtimeMs, size: st.size };
				} finally {
					fs.closeSync(fd);
				}
			},
		});

		// 1. Initial load -> 1 strong, 0 due
		const r1 = reader.readCardLoad(now);
		assert.equal(readCalls, 1);
		assert.equal(r1.flashcards.status, "ok");
		assert.equal(r1.flashcards.strongCount, 1);
		assert.equal(r1.flashcards.dueReviewCount, 0);

		// 2. Same-size write with bumped utimesSync (NTFS mtime granularity safe!) -> invalidates cache
		writeJson(fcPath, makeFc("2026-06-10", false));
		bumpMtime(fcPath, 3_000);
		const r2 = reader.readCardLoad(now);
		assert.equal(readCalls, 2);
		assert.equal(r2.flashcards.dueReviewCount, 1);
		assert.equal(r2.flashcards.strongCount, 0);

		// 3. Size-varying write -> invalidates cache
		writeJson(fcPath, makeFc("2026-06-10", true));
		bumpMtime(fcPath, 3_000);
		const r3 = reader.readCardLoad(now);
		assert.equal(readCalls, 3);
		assert.equal(r3.flashcards.totalCards, 2);
		assert.equal(r3.flashcards.relearningCount, 1);

		// 4. Transient read_error after file stat changes -> falls back to prior cached valid model!
		bumpMtime(fcPath, 3_000);
		forcedError = "read_error";
		const r4 = reader.readCardLoad(now);
		assert.equal(readCalls, 4);
		assert.equal(r4.flashcards.status, "ok");
		assert.equal(r4.flashcards.totalCards, 2);
		assert.equal(r4.flashcards.relearningCount, 1);

		// 5. Non-transient failure: corrupt JSON -> clears cache (NO fallback!)
		forcedError = null;
		fs.writeFileSync(fcPath, "{ broken json", "utf8");
		bumpMtime(fcPath, 3_000);
		const r5 = reader.readCardLoad(now);
		assert.equal(r5.flashcards.status, "error");
		// Now even if next read hits read_error, cache was cleared so it MUST NOT resurrect stale data!
		bumpMtime(fcPath, 3_000);
		forcedError = "read_error";
		const r5b = reader.readCardLoad(now);
		assert.equal(r5b.flashcards.status, "error");

		// 6. Re-populate, then version !== 1 -> clears cache
		forcedError = null;
		writeJson(fcPath, makeFc("2026-06-10", false));
		bumpMtime(fcPath, 3_000);
		assert.equal(reader.readCardLoad(now).flashcards.status, "ok");
		writeJson(fcPath, { version: 2, propositions: {}, decks: [], reviews: [] });
		bumpMtime(fcPath, 3_000);
		assert.equal(reader.readCardLoad(now).flashcards.status, "error");

		// 7. Re-populate, then __proto__ -> clears cache & Object.prototype clean
		writeJson(fcPath, makeFc("2026-06-10", false));
		bumpMtime(fcPath, 3_000);
		assert.equal(reader.readCardLoad(now).flashcards.status, "ok");
		fs.writeFileSync(fcPath, '{"version":1,"propositions":{"__proto__":{"x":1}}}', "utf8");
		bumpMtime(fcPath, 3_000);
		assert.equal(reader.readCardLoad(now).flashcards.status, "error");
		assert.equal(({} as Record<string, unknown>).x, undefined);

		// 8. Re-populate, then > 10 MiB -> clears cache
		writeJson(fcPath, makeFc("2026-06-10", false));
		bumpMtime(fcPath, 3_000);
		assert.equal(reader.readCardLoad(now).flashcards.status, "ok");
		const bigBase = JSON.stringify({ version: 1, propositions: {} });
		fs.writeFileSync(fcPath, bigBase + " ".repeat(10 * 1024 * 1024 + 1 - Buffer.byteLength(bigBase, "utf8")), "utf8");
		bumpMtime(fcPath, 3_000);
		assert.equal(reader.readCardLoad(now).flashcards.status, "error");

		// 9. Re-populate, then delete (enoent) -> unavailable & clears cache
		writeJson(fcPath, makeFc("2026-06-10", false));
		bumpMtime(fcPath, 3_000);
		assert.equal(reader.readCardLoad(now).flashcards.status, "ok");
		fs.unlinkSync(fcPath);
		assert.equal(reader.readCardLoad(now).flashcards.status, "unavailable");

		// 10. IO notes optional (undefined OK, non-array error) + symlink swap clears cache
		writeJson(ioPath, {
			version: 1,
			decks: [{ id: "d1", name: "Optika", newLimit: 5 }],
			cards: [{ id: "c1", deckId: "d1", schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-15" }) }],
			logs: [],
		});
		assert.equal(reader.readCardLoad(now).imageOcclusion.status, "ok");
		writeJson(ioPath, {
			version: 1,
			decks: [{ id: "d1", name: "Optika", newLimit: 5 }],
			notes: "not-an-array",
			cards: [],
			logs: [],
		});
		bumpMtime(ioPath, 3_000);
		assert.equal(reader.readCardLoad(now).imageOcclusion.status, "error");

		// Symlink swap clears cache
		writeJson(ioPath, {
			version: 1,
			decks: [{ id: "d1", name: "Optika", newLimit: 5 }],
			cards: [{ id: "c1", deckId: "d1", schedule: makeSchedule({ state: 0 }) }],
			logs: [],
		});
		bumpMtime(ioPath, 3_000);
		assert.equal(reader.readCardLoad(now).imageOcclusion.status, "ok");
		const outside = makeTempDir("ep-outside-");
		writeJson(path.join(outside, "store.json"), { version: 1, decks: [], cards: [], logs: [] });
		const ioDataDir = path.dirname(ioPath);
		fs.rmSync(ioDataDir, { recursive: true, force: true });
		fs.symlinkSync(outside, ioDataDir, process.platform === "win32" ? "junction" : "dir");
		const symRes = reader.readCardLoad(now);
		assert.equal(symRes.imageOcclusion.status, "error");
		assert.ok(symRes.imageOcclusion.warnings.some((w) => /symlink|biztonság/i.test(w)));
	});
});

describe("S2: FSRS-6 predicates (strongCount, relearning, lapsed, reviewedToday/againToday) & 00:00–03:59 cardLoadNow", () => {
	it("enforces exact strongCount, dueCount, reviewedTodayCount & againTodayCount boundaries (dayStartHour fallback, review.at only)", () => {
		const root = makeTempDir();
		const now = new Date(2026, 5, 11, 3, 59, 0); // studyDay = 2026-06-10 (dayStartHour=4)
		const nowMs = now.getTime();
		const inStudyDayMs = new Date(2026, 5, 11, 2, 0, 0).getTime(); // still 2026-06-10
		const prevStudyDayMs = new Date(2026, 5, 10, 3, 59, 59).getTime(); // 2026-06-09

		writeJson(fcStorePath(root), {
			version: 1,
			settings: { dayStartHour: 4 }, // dayStart omitted -> uses dayStartHour
			decks: [
				{
					id: "d1",
					name: "Optika",
					newLimit: 10,
					propositionIds: [
						"p-new",
						"p-learn",
						"p-relearn",
						"p-rev-low-stab",
						"p-rev-299",
						"p-rev-due-strong-stab",
						"p-rev-exact-3",
						"p-rev-strong-lapsed",
					],
				},
			],
			propositions: {
				"p-new": {
					id: "p-new",
					origin: "graph",
					cues: [{ id: "c1", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 0, stability: 12 }),
				},
				"p-learn": {
					id: "p-learn",
					origin: "graph",
					cues: [{ id: "c2", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 1, stability: 10, due: nowMs + 600_000 }),
				},
				"p-relearn": {
					id: "p-relearn",
					origin: "graph",
					cues: [{ id: "c3", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 3, stability: 10, lapses: 1, due: nowMs + 600_000 }),
				},
				"p-rev-low-stab": {
					id: "p-rev-low-stab",
					origin: "graph",
					cues: [{ id: "c4", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 2.3065, dueDay: "2026-06-15" }),
				},
				"p-rev-299": {
					id: "p-rev-299",
					origin: "graph",
					cues: [{ id: "c5", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 2.9999, dueDay: "2026-06-15" }),
				},
				"p-rev-due-strong-stab": {
					id: "p-rev-due-strong-stab",
					origin: "graph",
					cues: [{ id: "c6", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 12, dueDay: "2026-06-10" }),
				},
				"p-rev-exact-3": {
					id: "p-rev-exact-3",
					origin: "graph",
					cues: [{ id: "c7", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 3.0, dueDay: "2026-06-11" }),
				},
				"p-rev-strong-lapsed": {
					id: "p-rev-strong-lapsed",
					origin: "graph",
					cues: [{ id: "c8", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 8.3, lapses: 2, dueDay: "2026-06-20" }),
				},
			},
			reviews: [
				{ id: "r1", propositionId: "p-rev-exact-3", rating: 1, introduced: false, at: inStudyDayMs, deckIds: ["d1"] },
				{ id: "r2", propositionId: "p-rev-exact-3", rating: 3, introduced: false, at: inStudyDayMs + 1000, deckIds: ["d1"] },
				// Must ignore reviewedAt when at is missing!
				{ id: "r-ignored", propositionId: "p-rev-exact-3", rating: 1, introduced: false, reviewedAt: inStudyDayMs, deckIds: ["d1"] },
				// Previous study day (03:59:59) -> excluded!
				{ id: "r-prev", propositionId: "p-rev-exact-3", rating: 1, introduced: false, at: prevStudyDayMs, deckIds: ["d1"] },
			],
		});

		writeJson(ioStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "iod1", name: "Optika", newLimit: 5 }],
			cards: [
				{ id: "ioc-strong", deckId: "iod1", schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-12" }) },
				{ id: "ioc-relearn", deckId: "iod1", schedule: makeSchedule({ state: 3, stability: 4, lapses: 1, due: nowMs - 1000 }) },
				// Orphan deck -> must NOT count toward dueReviewCount/strongCount/relearningCount/lapsedCardCount
				{ id: "ioc-orphan", deckId: "deleted-deck", schedule: makeSchedule({ state: 3, stability: 10, lapses: 3, due: nowMs - 1000 }) },
			],
			logs: [
				{ id: "l1", cardId: "ioc-strong", deckId: "iod1", rating: 1, stateBefore: 2, studyDay: "2026-06-10", reviewedAt: prevStudyDayMs },
				{ id: "l2", cardId: "ioc-relearn", deckId: "iod1", rating: 3, stateBefore: 2, reviewedAt: inStudyDayMs },
				{ id: "l3", cardId: "ioc-strong", deckId: "iod1", rating: 1, stateBefore: 2, studyDay: "2026-06-09", reviewedAt: inStudyDayMs },
			],
		});

		const res = readExternalCardLoad(root, now);
		// Flashcards: only p-rev-exact-3 & p-rev-strong-lapsed are strong (2); only p-rev-due-strong-stab is due (1)
		assert.equal(res.flashcards.totalCards, 8);
		assert.equal(res.flashcards.totalActiveCards, 8);
		assert.equal(res.flashcards.dueReviewCount, 1);
		assert.equal(res.flashcards.strongCount, 2);
		assert.equal(res.flashcards.relearningCount, 1);
		assert.equal(res.flashcards.lapsedCardCount, 2);
		assert.equal(res.flashcards.reviewedTodayCount, 2);
		assert.equal(res.flashcards.againTodayCount, 1);

		// IO: orphan excluded from due/strong/relearning/lapsed
		assert.equal(res.imageOcclusion.totalCards, 3);
		assert.equal(res.imageOcclusion.dueReviewCount, 1);
		assert.equal(res.imageOcclusion.strongCount, 1);
		assert.equal(res.imageOcclusion.relearningCount, 1);
		assert.equal(res.imageOcclusion.lapsedCardCount, 1);
		assert.equal(res.imageOcclusion.reviewedTodayCount, 2);
		assert.equal(res.imageOcclusion.againTodayCount, 1);

		// Summary aggregates
		assert.equal(res.reviewedTodayCount, 4);
		assert.equal(res.againTodayCount, 2);
		assert.equal(res.relearningCount, 2);
		assert.equal(res.lapsedCardCount, 3);
		assert.equal(res.strongCount, 3);
		assert.equal(res.totalActiveCards, 11);
	});

	it("fixes 00:00–03:59 study-day drift in backend cardLoadNow when explicitTodayIso is false", async () => {
		const root = makeTempDir();
		const dataDir = path.join(root, "plugins", "exam-planner", "data");
		fs.mkdirSync(dataDir, { recursive: true });

		// Simulate 02:30 local time on 2026-06-11 -> with dayStart=4, studyDay is 2026-06-10!
		const earlyMorningNowMs = new Date(2026, 5, 11, 2, 30, 0).getTime();
		const earlyMorningReviewAt = new Date(2026, 5, 11, 1, 45, 0).getTime();

		writeJson(fcStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "d1", name: "Statisztika", newLimit: 5, propositionIds: ["p1"] }],
			propositions: {
				p1: {
					id: "p1",
					origin: "graph",
					cues: [{ id: "c1", question: "Q", answer: "A" }],
					// Due on 2026-06-11: NOT due at 02:30 (studyDay 2026-06-10), WOULD BE due at noon-clamped 12:00!
					schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-11", due: new Date(2026, 5, 11, 4, 0, 0).getTime() }),
				},
			},
			reviews: [{ id: "r1", propositionId: "p1", rating: 3, introduced: false, at: earlyMorningReviewAt, deckIds: ["d1"] }],
		});

		const origDateNow = Date.now;
		Date.now = () => earlyMorningNowMs;
		const h = createBackendHarness({ dataDirectory: dataDir, learningDirectory: root });
		try {
			const snapLive = await h.call<PlannerSnapshot>("get-state", {});
			const fcLive = snapLive.smartDashboard.externalCardLoad!.flashcards;
			assert.equal(fcLive.dueReviewCount, 0, "At 02:30 (studyDay 2026-06-10), 2026-06-11 card must NOT be due");
			assert.equal(fcLive.reviewedTodayCount, 1, "01:45 review must count in 2026-06-10 studyDay");

			// Explicit historical todayIso != localTodayIso still noon-clamps cleanly!
			const snapExplicit = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-11" });
			assert.equal(snapExplicit.smartDashboard.externalCardLoad!.flashcards.dueReviewCount, 1);
		} finally {
			Date.now = origDateNow;
			h.dispose();
		}
	});
});

describe("S3: Conservative Topic & Course mapping, deduplication & zero cross-course leakage", () => {
	it("maps Topic (FC Tier 1 + Tier 2 skipping global Tier-1, 0 IO) and Course (IO Tier 1 + Tier 2 + FC union deduped)", () => {
		const root = makeTempDir();
		const now = new Date(2026, 5, 10, 14, 0, 0);
		const nowMs = now.getTime();
		const todayReviewAt = new Date(2026, 5, 10, 10, 0, 0).getTime();

		writeJson(fcStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [
				{
					id: "fd-sess",
					name: "Session Deck",
					sourceId: "sess-shared",
					newLimit: 10,
					propositionIds: ["p-t1-direct", "p-t1-derived", "p-t2-shared", "p-archived"],
				},
				{
					id: "fd-sess-dup",
					name: "Session Deck Duplicate",
					sourceId: "sess-shared",
					newLimit: 10,
					propositionIds: ["p-t2-shared"],
				},
				{
					id: "fd-course-name",
					name: "  Algoritmusok  ",
					newLimit: 10,
					propositionIds: ["p-t1-direct", "p-course-only", "p-new-card"],
				},
				{
					id: "fd-substring",
					name: "Algoritmusok 2",
					newLimit: 10,
					propositionIds: ["p-substring-must-not-match"],
				},
				{
					id: "fd-empty-norm",
					name: "???",
					newLimit: 10,
					propositionIds: ["p-empty-norm"],
				},
			],
			propositions: {
				"p-t1-direct": {
					id: "p-t1-direct",
					origin: "graph",
					cues: [{ id: "q1", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 6, dueDay: "2026-06-15" }),
				},
				"p-t1-derived": {
					id: "p-t1-derived",
					origin: "graph",
					cues: [{ id: "q2", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10" }),
				},
				"p-manual-in-linked": {
					id: "p-manual-in-linked",
					origin: "manual",
					cues: [{ id: "q3", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10" }),
				},
				"p-t2-shared": {
					id: "p-t2-shared",
					origin: "manual",
					cues: [{ id: "q4", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 3, stability: 1.5, lapses: 1, due: nowMs - 1000 }),
				},
				"p-course-only": {
					id: "p-course-only",
					origin: "file",
					cues: [{ id: "q5", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 10, dueDay: "2026-06-20" }),
				},
				"p-new-card": {
					id: "p-new-card",
					origin: "manual",
					cues: [{ id: "q6", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 0, stability: 0 }),
				},
				"p-archived": {
					id: "p-archived",
					origin: "graph",
					archived: true,
					cues: [{ id: "q7", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10" }),
				},
				"p-substring-must-not-match": {
					id: "p-substring-must-not-match",
					origin: "manual",
					cues: [{ id: "q8", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10" }),
				},
				"p-empty-norm": {
					id: "p-empty-norm",
					origin: "manual",
					cues: [{ id: "q9", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10" }),
				},
			},
			reviews: [
				{ id: "r1", propositionId: "p-t2-shared", rating: 1, introduced: false, at: todayReviewAt, deckIds: ["fd-sess"] },
				{ id: "r2", propositionId: "p-t1-direct", rating: 3, introduced: false, at: todayReviewAt + 1000, deckIds: ["fd-course-name"] },
			],
		});

		writeJson(ioStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [
				{ id: "iod-unrelated", name: "Vegyes", newLimit: 5 },
				{ id: "iod-alg", name: "ALGORITMUSOK", newLimit: 5 },
				{ id: "iod-alias", name: "Algo", newLimit: 5 },
				{ id: "iod-sub", name: "Algoritmusok haladó", newLimit: 5 },
				{ id: "iod-empty", name: "---", newLimit: 5 },
			],
			notes: [
				{ id: "n-t1-c1", externalKey: "ep:course-alg:fig01.png" },
				{ id: "n-foreign", externalKey: "ep:course-other:fig02.png" },
				{ id: "n-malformed-ep", externalKey: "ep:no-second-colon" },
				{ id: "n-non-ep", externalKey: "custom:abc" },
			],
			cards: [
				// Tier 1 for course-alg (in unrelated deck!)
				{ id: "io-t1", noteId: "n-t1-c1", deckId: "iod-unrelated", schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10" }) },
				// Tier 2: missing noteId in deck ALGORITMUSOK
				{ id: "io-t2-nonote", deckId: "iod-alg", schedule: makeSchedule({ state: 2, stability: 7, dueDay: "2026-06-15" }) },
				// Tier 2: orphan noteId in alias deck Algo
				{ id: "io-t2-orphan-note", noteId: "n-does-not-exist", deckId: "iod-alias", schedule: makeSchedule({ state: 0 }) },
				// Tier 2: non-ep externalKey in deck ALGORITMUSOK
				{ id: "io-t2-nonep", noteId: "n-non-ep", deckId: "iod-alg", schedule: makeSchedule({ state: 3, stability: 2, lapses: 1, due: nowMs - 1000 }) },
				// Foreign ep: in deck ALGORITMUSOK -> MUST NOT leak into course-alg!
				{ id: "io-foreign-leak", noteId: "n-foreign", deckId: "iod-alg", schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10" }) },
				// Malformed ep: in deck ALGORITMUSOK -> MUST NOT fall back to Tier 2!
				{ id: "io-malformed-ep", noteId: "n-malformed-ep", deckId: "iod-alg", schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10" }) },
				// Substring deck -> MUST NOT match!
				{ id: "io-sub", deckId: "iod-sub", schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10" }) },
				// Empty normalized deck -> MUST NOT match empty normalized course!
				{ id: "io-empty", deckId: "iod-empty", schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10" }) },
				// Orphan deck -> MUST NOT count!
				{ id: "io-orphan-deck", noteId: "n-t1-c1", deckId: "iod-missing", schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10" }) },
			],
			logs: [
				{ id: "iol1", cardId: "io-t1", deckId: "iod-unrelated", rating: 3, stateBefore: 2, studyDay: "2026-06-10", reviewedAt: todayReviewAt },
				{ id: "iol2", cardId: "io-foreign-leak", deckId: "iod-alg", rating: 3, stateBefore: 2, studyDay: "2026-06-10", reviewedAt: todayReviewAt },
			],
		});

		const reader = new ExternalCardSyncReader(root);
		const proj = reader.readSnapshotProjection({
			now,
			courses: [
				{ id: "course-alg", name: "Algoritmusok", subjectAliases: ["Algo", "   "] },
				{ id: "course-other", name: "Optika" },
				{ id: "course-empty-norm", name: "!!!" },
				{ id: "../unsafe-id", name: "NemLétező" },
			],
			topics: [
				{
					id: "topic-a",
					courseId: "course-alg",
					linkedNodeIds: ["p-t1-direct", "p-manual-in-linked"],
					derivedNodeIds: ["p-t1-derived"],
					linkedSessionIds: ["sess-shared"],
				},
				{
					id: "topic-b",
					courseId: "course-alg",
					linkedNodeIds: [],
					derivedNodeIds: [],
					linkedSessionIds: ["sess-shared"],
				},
				{
					id: "topic-zero",
					courseId: "course-other",
					linkedNodeIds: [],
					derivedNodeIds: [],
					linkedSessionIds: [],
				},
			],
		});

		// Topic A: p-t1-direct (strong) + p-t1-derived (due) + p-t2-shared (relearning, due, lapsed, reviewedToday=1); p-manual-in-linked excluded from Tier 1!
		const hA = proj.topicHealthByTopicId.get("topic-a");
		assert.deepEqual(hA, {
			totalCards: 3,
			dueCount: 2,
			strongCount: 1,
			relearningCount: 1,
			lapsedCount: 1,
			reviewedTodayCount: 2, // r1 (p-t2-shared) + r2 (p-t1-direct)
			totalLapses: 1,
			recentAgainCount: 1,
			recentHardCount: 0,
			isWobbling: true,
		});

		// Topic B: shares sess-shared, MUST skip globally Tier-1 claimed p-t1-direct & p-t1-derived; gets ONLY p-t2-shared deduped across 2 decks!
		const hB = proj.topicHealthByTopicId.get("topic-b");
		assert.deepEqual(hB, {
			totalCards: 1,
			dueCount: 1,
			strongCount: 0,
			relearningCount: 1,
			lapsedCount: 1,
			reviewedTodayCount: 1,
			totalLapses: 1,
			recentAgainCount: 1,
			recentHardCount: 0,
			isWobbling: true,
		});

		// Topic Zero: omitted!
		assert.equal(proj.topicHealthByTopicId.get("topic-zero"), undefined);

		// Course course-alg:
		// FC deduped: p-t1-direct (strong, rev=1), p-t1-derived (due), p-t2-shared (due, relearn, lapsed, rev=1), p-course-only (strong), p-new-card (state=0 -> NOT due!) => 5 FC cards, flashcardsDue=2, fcStrong=2, fcRelearning=1, fcLapsed=1, fcRev=2 (NOT 3 from summing topics!)
		// IO deduped: io-t1 (due, rev=1), io-t2-nonote (strong), io-t2-orphan-note (state=0 -> NOT due!), io-t2-nonep (due, relearn, lapsed) => 4 IO cards, imageOcclusionDue=2, ioStrong=1, ioRelearning=1, ioLapsed=1, ioRev=1
		const cAlg = proj.courseHealthByCourseId.get("course-alg");
		assert.deepEqual(cAlg, {
			totalCards: 9,
			dueCount: 4,
			strongCount: 3,
			relearningCount: 2,
			lapsedCount: 2,
			reviewedTodayCount: 3,
			flashcardsDue: 2,
			imageOcclusionDue: 2,
		});

		// Course course-other: receives ONLY io-foreign-leak via Tier 1 (ep:course-other:)!
		const cOther = proj.courseHealthByCourseId.get("course-other");
		assert.deepEqual(cOther, {
			totalCards: 1,
			dueCount: 1,
			strongCount: 0,
			relearningCount: 0,
			lapsedCount: 0,
			reviewedTodayCount: 1,
			flashcardsDue: 0,
			imageOcclusionDue: 1,
		});

		// Empty-norm course and unsafe-id course: 0 false matches, 0 throws!
		assert.equal(proj.courseHealthByCourseId.get("course-empty-norm"), undefined);
		assert.equal(proj.courseHealthByCourseId.get("../unsafe-id"), undefined);
	});
});

describe("S4: Zero-Mutation, Momentum Isolation & focus-report.json byte-cap / ordering", () => {
	it("preserves exact topic/momentum metrics against 0-card baseline and emits externalCardsToday before awayIntervals only when non-zero", async () => {
		const nowMs = new Date(2026, 5, 10, 14, 0, 0).getTime();
		const roadmap = createMinimalRoadmap();
		const baseMomentum = computeMomentumSnapshot({
			nowMs,
			todayKey: "2026-06-10",
			dayStartHour: 4,
			sessions: [],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 2,
		});
		assert.equal("externalCardsToday" in baseMomentum, false);

		const zeroCardLoad: ExternalCardLoadSummary = {
			imageOcclusion: {
				status: "ok",
				dueReviewCount: 0,
				dueNewCount: 0,
				totalDueToday: 0,
				totalCards: 5,
				warnings: [],
				reviewedTodayCount: 0,
				againTodayCount: 0,
				relearningCount: 0,
				lapsedCardCount: 0,
				strongCount: 5,
				totalActiveCards: 5,
			},
			flashcards: {
				status: "unavailable",
				dueReviewCount: 0,
				dueNewCount: 0,
				totalDueToday: 0,
				totalCards: 0,
				warnings: [],
			},
			totalDueToday: 0,
		};
		const zeroMomentum = computeMomentumSnapshot({
			nowMs,
			todayKey: "2026-06-10",
			dayStartHour: 4,
			sessions: [],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 2,
			externalCardLoad: zeroCardLoad,
		});
		assert.equal("externalCardsToday" in zeroMomentum, false);
		assert.deepEqual(zeroMomentum, baseMomentum);

		const baseReportJson = serializeFocusReport(
			buildFocusReport({ snapshot: baseMomentum, generatedAt: "2026-06-10T12:00:00.000Z" }),
		).json;
		const zeroReportJson = serializeFocusReport(
			buildFocusReport({ snapshot: zeroMomentum, generatedAt: "2026-06-10T12:00:00.000Z" }),
		).json;
		assert.equal(zeroReportJson, baseReportJson, "Focus report must be byte-identical when externalCardsToday is absent");
		assert.equal(baseReportJson.includes("externalCardsToday"), false);

		const heavyCardLoad: ExternalCardLoadSummary = {
			imageOcclusion: {
				status: "ok",
				dueReviewCount: 14,
				dueNewCount: 6,
				totalDueToday: 20,
				totalCards: 80,
				warnings: [],
				reviewedTodayCount: 35,
				againTodayCount: 7,
				relearningCount: 4,
				lapsedCardCount: 12,
				strongCount: 40,
				totalActiveCards: 80,
			},
			flashcards: {
				status: "ok",
				dueReviewCount: 10,
				dueNewCount: 5,
				totalDueToday: 15,
				totalCards: 60,
				warnings: [],
				reviewedTodayCount: 22,
				againTodayCount: 3,
				relearningCount: 2,
				lapsedCardCount: 8,
				strongCount: 30,
				totalActiveCards: 60,
			},
			totalDueToday: 35,
		};
		const heavyMomentum = computeMomentumSnapshot({
			nowMs,
			todayKey: "2026-06-10",
			dayStartHour: 4,
			sessions: [],
			roadmap,
			dailyPracticeCap: 3,
			totalDueTodayCount: 2,
			externalCardLoad: heavyCardLoad,
		});

		// lh-v82: non-Again external cards (47 -> capped at 0.45 TEU) advance daily-goal progress,
		// while pace/velocity/accuracy metrics remain 100% isolated from card reviews!
		assert.equal(heavyMomentum.paceProgressTEU, baseMomentum.paceProgressTEU);
		assert.equal(heavyMomentum.todayProgressTEU, Number((baseMomentum.todayProgressTEU + 0.45).toFixed(2)));
		assert.ok(heavyMomentum.todayProgressPct > baseMomentum.todayProgressPct);
		assert.ok(heavyMomentum.todayRingPct > baseMomentum.todayRingPct);
		assert.equal(heavyMomentum.activeVelocity, baseMomentum.activeVelocity);
		assert.equal(heavyMomentum.paceMultiplier, baseMomentum.paceMultiplier);
		assert.equal(heavyMomentum.pacePct, baseMomentum.pacePct);
		assert.equal(heavyMomentum.checkAccuracyFactor, baseMomentum.checkAccuracyFactor);
		assert.deepEqual(heavyMomentum.externalCardsToday, {
			reviewedCount: 57,
			dueCount: 35,
			relearningCount: 6,
			againCount: 10,
		});

		const heavyReport = buildFocusReport({
			snapshot: heavyMomentum,
			generatedAt: "2026-06-10T12:00:00.000Z",
		});
		const { json: heavyJson } = serializeFocusReport(heavyReport);
		assert.ok(Buffer.byteLength(heavyJson, "utf8") < MAX_FOCUS_REPORT_BYTES);
		const extIdx = heavyJson.indexOf('"externalCardsToday":');
		const awayIdx = heavyJson.indexOf('"awayIntervals":');
		assert.ok(extIdx > 0 && awayIdx > extIdx, "externalCardsToday must be emitted directly before awayIntervals");
		const parsedReport = JSON.parse(heavyJson);
		assert.deepEqual(parsedReport.today.externalCardsToday, {
			reviewedCount: 57,
			dueCount: 35,
			relearningCount: 6,
			againCount: 10,
		});

		// Backend topic.status & topic.confidence zero-mutation check
		const root = makeTempDir();
		const dataDir = path.join(root, "plugins", "exam-planner", "data");
		fs.mkdirSync(dataDir, { recursive: true });
		writeJson(fcStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "d1", name: "Közgazdaságtan", newLimit: 10, propositionIds: ["node-1"] }],
			propositions: {
				"node-1": {
					id: "node-1",
					origin: "graph",
					cues: [{ id: "c1", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 25, dueDay: "2026-07-20" }),
				},
			},
			reviews: [],
		});
		const h = createBackendHarness({ dataDirectory: dataDir, learningDirectory: root });
		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Közgazdaságtan",
				color: "#3b82f6",
				examDate: "2026-07-01",
				todayIso: "2026-06-10",
			});
			const courseId = cSnap.state.courses[0]!.id;
			const tSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Piacmodell",
				status: "not_started",
				confidence: 1,
				linkedNodeIds: ["node-1"],
				todayIso: "2026-06-10",
			});
			const verifiedSnap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
			const topic = verifiedSnap.state.topics[0]!;
			assert.equal(tSnap.state.topics[0]!.status, "not_started");
			assert.equal(topic.status, "not_started", "Strong cards must NEVER mutate topic.status");
			assert.equal(topic.confidence, 1, "Strong cards must NEVER mutate topic.confidence");
			assert.equal(verifiedSnap.enrichmentsByTopic[topic.id]?.live.cardHealth?.strongCount, 1);
		} finally {
			h.dispose();
		}
	});
});

describe("S5: UI rendering (today-view.ts, view.ts, momentum-ui.ts popover)", () => {
	it("today-view omits legacy .ep-card-load-bar and exposes card load inside Mai részletek / Kártyák disclosure (0 trigger when 0/unavailable)", async () => {
		const root = makeTempDir();
		const dataDir = path.join(root, "plugins", "exam-planner", "data");
		fs.mkdirSync(dataDir, { recursive: true });
		const h = createBackendHarness({ dataDirectory: dataDir, learningDirectory: root });
		try {
			await h.call<PlannerSnapshot>("save-course", {
				name: "Statisztika",
				color: "#3b82f6",
				examDate: "2026-07-01",
				todayIso: "2026-06-10",
			});
			const snap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });

			await withFakeDocument(() => {
				const ac = new AbortController();
				const mockCtx = {
					ui: {
						mountBadge: (el: FakeDomNode, opts: { text: string }) => {
							el.textContent = opts.text;
							return { dispose: () => undefined, update: () => undefined };
						},
						mountButton: (el: FakeDomNode, opts: { label: string }) => {
							el.textContent = opts.label;
							return { dispose: () => undefined, update: () => undefined };
						},
					},
				} as unknown as PluginFrontendContext;
				const callbacks = {
					launchingKeys: new Set<string>(),
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
					onOpenCoursesTab: () => undefined,
				};

				// 1. Unavailable -> 0 .ep-card-load-bar nodes and 0 card-load disclosure trigger
				const emptyEl = renderTodayView(mockCtx, snap, ac.signal, callbacks) as unknown as FakeDomNode;
				assert.equal(emptyEl.findAll((n) => n.className.includes("ep-card-load-bar")).length, 0);
				assert.equal(emptyEl.findAll((n) => n.getAttribute("data-ep-card-details-trigger") === "true").length, 0);

				// 2. reviewedTodayCount > 0 even with totalCards === 0 & totalDueToday === 0 -> 0 .ep-card-load-bar, renders disclosure trigger + popover content!
				const snapReviewedOnly: PlannerSnapshot = {
					...snap,
					smartDashboard: {
						...snap.smartDashboard,
						externalCardLoad: {
							imageOcclusion: {
								status: "ok",
								dueReviewCount: 0,
								dueNewCount: 0,
								totalDueToday: 0,
								totalCards: 0,
								warnings: [],
								reviewedTodayCount: 4,
								relearningCount: 0,
							},
							flashcards: {
								status: "ok",
								dueReviewCount: 2,
								dueNewCount: 1,
								totalDueToday: 3,
								totalCards: 5,
								warnings: [],
								reviewedTodayCount: 6,
								relearningCount: 1,
							},
							totalDueToday: 3,
							reviewedTodayCount: 10,
							relearningCount: 1,
						},
					},
				};
				const populatedEl = renderTodayView(
					mockCtx,
					snapReviewedOnly,
					ac.signal,
					callbacks,
				) as unknown as FakeDomNode;
				assert.equal(populatedEl.findAll((n) => n.className.includes("ep-card-load-bar")).length, 0);
				const triggers = populatedEl.findAll((n) => n.getAttribute("data-ep-card-details-trigger") === "true");
				assert.equal(triggers.length, 1);
				const popover = populatedEl.findAll((n) => n.getAttribute("data-ep-today-details-popover") === "true")[0];
				assert.ok(popover, "Mai részletek popover jelen van");
				const popText = popover.fullText;
				assert.ok(popText.includes("Képkitakarás"));
				assert.ok(popText.includes("Flashcards"));
				assert.ok(popText.includes("10 kártya"));
				assert.ok(popText.includes("Újratanulás: 1"));
				ac.abort();
			});
		} finally {
			h.dispose();
		}
	});

	it("view.ts renders topic pill (even with 0 sessions/nodes) and course header cardHealth (even with 0 sessions/propositions), and 0 nodes when 0 cards", async () => {
		const root = makeTempDir();
		const dataDir = path.join(root, "plugins", "exam-planner", "data");
		fs.mkdirSync(dataDir, { recursive: true });
		writeJson(fcStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "d1", name: "Statisztika", newLimit: 10, propositionIds: ["node-ghost"] }],
			propositions: {
				"node-ghost": {
					id: "node-ghost",
					origin: "graph",
					cues: [{ id: "c1", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 6, dueDay: "2026-06-20" }),
				},
			},
			reviews: [],
		});

		const h = createBackendHarness({ dataDirectory: dataDir, learningDirectory: root });
		try {
			const c1 = await h.call<PlannerSnapshot>("save-course", {
				name: "Statisztika",
				color: "#3b82f6",
				examDate: "2026-07-01",
				todayIso: "2026-06-10",
			});
			const courseId = c1.state.courses[0]!.id;
			await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Valószínűség",
				status: "not_started",
				confidence: 1,
				linkedNodeIds: ["node-ghost"],
				todayIso: "2026-06-10",
			});
			await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Üres tétel",
				status: "not_started",
				confidence: 1,
				todayIso: "2026-06-10",
			});
			const snapWithCards = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });

			// Verify topic has 0 sessions, 0 resolved graph nodes (missing=true), yet cardHealth is present!
			const tWithCard = snapWithCards.state.topics.find((t) => t.title === "Valószínűség")!;
			const enrWithCard = snapWithCards.enrichmentsByTopic[tWithCard.id]!;
			// Remove resolvedNodes to verify hasLinks works purely from cardHealth!
			enrWithCard.resolvedNodes = [];
			enrWithCard.resolvedSessions = [];
			enrWithCard.resolvedDerivedNodes = [];
			snapWithCards.liveSummaryByCourse[courseId]!.linkedSessionCount = 0;
			snapWithCards.liveSummaryByCourse[courseId]!.uniquePropositionCount = 0;

			await withFakeDocument(async () => {
				const container = new FakeDomNode("div");
				const ac = new AbortController();
				const mockCtx = {
					call: async (op: string) => {
						if (op === "get-state") return snapWithCards;
						throw new Error(`unexpected op ${op}`);
					},
					onNotification: () => () => undefined,
					onResync: () => () => undefined,
					onAppEvent: () => () => undefined,
					app: { openSession: () => undefined, navigate: () => undefined },
					ui: {
						mountBadge: (el: FakeDomNode, opts: { text: string }) => {
							el.textContent = opts.text;
							return { dispose: () => undefined, update: () => undefined };
						},
						mountButton: (el: FakeDomNode, opts: { label: string }) => {
							el.textContent = opts.label;
							return { dispose: () => undefined, update: () => undefined };
						},
						openDialog: () => ({ dispose: () => undefined }),
					},
				} as unknown as PluginFrontendContext;

				const unmount = mountPlannerView(mockCtx, container as unknown as HTMLElement, ac.signal);
				try {
					await new Promise((r) => setTimeout(r, 10));
					const coursesTab = container.findAll(
						(n) => n.tagName === "button" && n.textContent.startsWith("Tantárgyak"),
					)[0];
					assert.ok(coursesTab, "Tantárgyak fül gomb kell");
					coursesTab.click();

					const courseHealthNodes = container.findAll(
						(n) => n.getAttribute("data-ep-course-card-health") === "true",
					);
					assert.equal(courseHealthNodes.length, 1);
					assert.equal(
						courseHealthNodes[0]!.textContent,
						formatCourseCardHealthSegment(snapWithCards.liveSummaryByCourse[courseId]!.cardHealth!),
					);

					const topicHealthPills = container.findAll(
						(n) => n.getAttribute("data-ep-topic-card-health") === "true",
					);
					assert.equal(topicHealthPills.length, 1, "Only the topic with cards renders a cardHealth pill");
					assert.equal(
						topicHealthPills[0]!.textContent,
						formatTopicCardHealthText(enrWithCard.live.cardHealth!),
					);
				} finally {
					ac.abort();
					unmount();
				}
			});
		} finally {
			h.dispose();
		}
	});

	it("momentum-ui popover renders externalCardsToday line iff reviewed/due/relearning > 0, updates via signature, and never touches pill", async () => {
		assert.equal(formatMomentumExternalCardsLine(undefined), null);
		assert.equal(
			formatMomentumExternalCardsLine({ reviewedCount: 0, dueCount: 0, relearningCount: 0, againCount: 2 }),
			null,
		);
		const lineText = formatMomentumExternalCardsLine({
			reviewedCount: 5,
			dueCount: 3,
			relearningCount: 1,
			againCount: 2,
		});
		assert.ok(lineText && lineText.includes("5 átismételve") && lineText.includes("3 esedékes"));
		assert.equal(EMOJI_RE.test(lineText), false, "Momentum popover line must contain 0 emojis");

		const nowMs = new Date(2026, 5, 10, 14, 0, 0).getTime();
		const baseSnap = computeMomentumSnapshot({
			nowMs,
			todayKey: "2026-06-10",
			dayStartHour: 4,
			sessions: [],
			roadmap: createMinimalRoadmap(),
			dailyPracticeCap: 3,
			totalDueTodayCount: 0,
		});
		const snapWithCards: MomentumSnapshot = {
			...baseSnap,
			externalCardsToday: { reviewedCount: 4, dueCount: 2, relearningCount: 1, againCount: 1 },
		};
		const snapUpdatedCards: MomentumSnapshot = {
			...baseSnap,
			externalCardsToday: { reviewedCount: 9, dueCount: 1, relearningCount: 0, againCount: 1 },
		};

		await withFakeDocument(async () => {
			let currentSnap: MomentumSnapshot = baseSnap;
			const notifListeners: Array<(ev: { topic: string; data: unknown }) => void> = [];
			let openBody: FakeDomNode | null = null;
			let registeredAction: { name: string; icon?: string; run: (ctx: unknown) => void } | null = null;
			const frontendAbort = new AbortController();

			const mockCtx = {
				signal: frontendAbort.signal,
				cleanup: () => undefined,
				registerView: () => () => undefined,
				registerAction: (action: { name: string; icon?: string; run: (ctx: unknown) => void }) => {
					registeredAction = action;
					return () => undefined;
				},
				placeAction: () => () => undefined,
				refreshActions: () => undefined,
				registerSettings: () => () => undefined,
				registerToolRenderer: () => () => undefined,
				call: async () => currentSnap,
				onNotification: (fn: (ev: { topic: string; data: unknown }) => void) => {
					notifListeners.push(fn);
					return () => undefined;
				},
				onAppEvent: () => () => undefined,
				onResync: () => () => undefined,
				app: {
					pathname: () => "/chat/c1",
					openSession: () => undefined,
					openHome: () => undefined,
					openView: () => undefined,
					openSettings: () => undefined,
				},
				ui: {
					mountButton: (el: FakeDomNode, opts: { label: string }) => {
						const btn = new FakeDomNode("button");
						btn.textContent = opts.label;
						el.replaceChildren(btn);
						return { update: () => undefined, dispose: () => undefined };
					},
					mountBadge: () => ({ update: () => undefined, dispose: () => undefined }),
					openDialog: (props: { content?: (container: HTMLElement, signal: AbortSignal) => void }) => {
						const body = new FakeDomNode("div");
						openBody = body;
						const ac = new AbortController();
						if (typeof props.content === "function") {
							props.content(body as unknown as HTMLElement, ac.signal);
						}
						return { update: () => undefined, dispose: () => ac.abort() };
					},
				},
			} as unknown as PluginFrontendContext;

			const ctrl = registerMomentumTopBar(mockCtx, {
				liveTickMs: 0,
				clockTickMs: 0,
				awaySafetyFlushMs: 0,
				routePollMs: 0,
				bootTelemetryDelayMs: 60_000,
				now: () => nowMs,
				windowTarget: null,
				documentTarget: null,
			});
			try {
				await new Promise((r) => setTimeout(r, 15));
				assert.ok(registeredAction, "Momentum action must register");
				const pillBefore = (registeredAction as { name: string; icon?: string }).name;
				const iconBefore = (registeredAction as { name: string; icon?: string }).icon;
				(registeredAction as { run: (ctx: unknown) => void }).run({});

				assert.ok(openBody);
				// Baseline without externalCardsToday -> 0 nodes!
				assert.equal(
					(openBody as FakeDomNode).findAll((n) => n.getAttribute("data-ep-momentum-external-cards") === "true").length,
					0,
				);

				// Live momentum-updated adds externalCardsToday -> popover re-renders with line!
				currentSnap = snapWithCards;
				for (const fn of notifListeners) fn({ topic: "momentum-updated", data: snapWithCards });
				const lines1 = (openBody as FakeDomNode).findAll(
					(n) => n.getAttribute("data-ep-momentum-external-cards") === "true",
				);
				assert.equal(lines1.length, 1);
				assert.ok(lines1[0]!.textContent.includes("4 átismételve"));
				assert.equal(EMOJI_RE.test(lines1[0]!.textContent), false);
				// Pill label & SVG untouched!
				assert.equal((registeredAction as { name: string }).name, pillBefore);
				assert.equal((registeredAction as { icon?: string }).icon, iconBefore);

				// Live momentum-updated changes counts -> signature invalidates and updates text!
				currentSnap = snapUpdatedCards;
				for (const fn of notifListeners) fn({ topic: "momentum-updated", data: snapUpdatedCards });
				const lines2 = (openBody as FakeDomNode).findAll(
					(n) => n.getAttribute("data-ep-momentum-external-cards") === "true",
				);
				assert.equal(lines2.length, 1);
				assert.ok(lines2[0]!.textContent.includes("9 átismételve"));
			} finally {
				frontendAbort.abort();
				ctrl.dispose();
			}
		});
	});
});

describe("S6: Seeded property invariants (200 deterministic trials)", () => {
	it("holds all global, topic, course & focus-report invariants across 200 seeded workloads", () => {
		const rand = createPrng(0x31a5_2026);
		const now = new Date(2026, 5, 10, 14, 0, 0);
		const nowMs = now.getTime();
		const roadmap = createMinimalRoadmap();

		for (let trial = 0; trial < 200; trial += 1) {
			const root = makeTempDir("ep-prop-");
			const dayStart = Math.floor(rand() * 24);
			const courseCount = 1 + Math.floor(rand() * 3);
			const courses = Array.from({ length: courseCount }, (_, ci) => ({
				id: `c-${trial}-${ci}`,
				name: `Targy ${ci}`,
				subjectAliases: rand() < 0.5 ? [`Alias ${ci}`] : undefined,
			}));

			const topics: Array<{
				id: string;
				courseId: string;
				linkedNodeIds: string[];
				derivedNodeIds: string[];
				linkedSessionIds: string[];
			}> = [];
			for (let ti = 0; ti < 1 + Math.floor(rand() * 4); ti += 1) {
				const c = courses[Math.floor(rand() * courses.length)]!;
				topics.push({
					id: `t-${ti}`,
					courseId: c.id,
					linkedNodeIds: [],
					derivedNodeIds: [],
					linkedSessionIds: rand() < 0.6 ? [`sess-${Math.floor(rand() * 2)}`] : [],
				});
			}

			// Generate IO store
			const ioDecks = Array.from({ length: 1 + Math.floor(rand() * 3) }, (_, di) => ({
				id: `iod-${di}`,
				name: rand() < 0.5 ? `Targy ${di % courseCount}` : `Egyeb ${di}`,
				newLimit: Math.floor(rand() * 6),
			}));
			const ioNotes = Array.from({ length: 4 }, (_, ni) => ({
				id: `ion-${ni}`,
				externalKey:
					rand() < 0.45
						? `ep:${courses[Math.floor(rand() * courses.length)]!.id}:img${ni}.png`
						: rand() < 0.2
							? "ep:foreign-course:img.png"
							: undefined,
			}));
			const ioCards = Array.from({ length: Math.floor(rand() * 14) }, (_, ci) => {
				const state = Math.floor(rand() * 4);
				const stability = rand() < 0.5 ? rand() * 3 : 3 + rand() * 15;
				const dueOffset = Math.floor((rand() - 0.5) * 4 * 86_400_000);
				const d = new Date(2026, 5, 10 + Math.floor(rand() * 5) - 2);
				const dueDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
				return {
					id: rand() < 0.9 ? `ioc-${ci}` : `ioc-${Math.max(0, ci - 1)}`, // occasional dup id
					noteId: rand() < 0.7 ? ioNotes[Math.floor(rand() * ioNotes.length)]!.id : "orphan-note",
					deckId: rand() < 0.85 ? ioDecks[Math.floor(rand() * ioDecks.length)]!.id : "orphan-deck",
					archived: rand() < 0.08,
					suspended: rand() < 0.08,
					schedule: makeSchedule({
						state,
						stability,
						lapses: rand() < 0.3 ? 1 + Math.floor(rand() * 3) : 0,
						due: nowMs + dueOffset,
						...(state === 2 && rand() < 0.7 ? { dueDay } : {}),
					}),
				};
			});
			const ioLogs = Array.from({ length: Math.floor(rand() * 10) }, (_, li) => ({
				id: `iol-${li}`,
				cardId: ioCards.length > 0 ? ioCards[Math.floor(rand() * ioCards.length)]!.id : "x",
				deckId: ioDecks[Math.floor(rand() * ioDecks.length)]!.id,
				rating: rand() < 0.3 ? 1 : 3,
				stateBefore: rand() < 0.4 ? 0 : 2,
				studyDay: rand() < 0.7 ? "2026-06-10" : "2026-06-09",
				reviewedAt: nowMs - Math.floor(rand() * 24 * 3_600_000),
			}));
			writeJson(ioStorePath(root), {
				version: 1,
				settings: { dayStart },
				decks: ioDecks,
				notes: rand() < 0.85 ? ioNotes : undefined,
				cards: ioCards,
				logs: ioLogs,
			});

			// Generate FC store
			const fcDecks = Array.from({ length: 1 + Math.floor(rand() * 3) }, (_, di) => ({
				id: `fcd-${di}`,
				name: rand() < 0.5 ? `Targy ${di % courseCount}` : `Pakli ${di}`,
				sourceId: rand() < 0.6 ? `sess-${di % 2}` : undefined,
				newLimit: Math.floor(rand() * 6),
				propositionIds: [] as string[],
			}));
			const fcProps: Record<string, unknown> = {};
			const fcCount = Math.floor(rand() * 14);
			for (let pi = 0; pi < fcCount; pi += 1) {
				const pid = `fcp-${pi}`;
				const state = Math.floor(rand() * 4);
				const stability = rand() < 0.5 ? rand() * 3 : 3 + rand() * 15;
				const dueOffset = Math.floor((rand() - 0.5) * 4 * 86_400_000);
				const d = new Date(2026, 5, 10 + Math.floor(rand() * 5) - 2);
				const dueDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
				fcProps[pid] = {
					id: pid,
					origin: rand() < 0.6 ? "graph" : "manual",
					archived: rand() < 0.08,
					suspended: rand() < 0.08,
					cues: [{ id: `q-${pi}`, question: "Q", answer: "A", deleted: rand() < 0.08 }],
					schedule: makeSchedule({
						state,
						stability,
						lapses: rand() < 0.3 ? 1 + Math.floor(rand() * 3) : 0,
						due: nowMs + dueOffset,
						...(state === 2 && rand() < 0.7 ? { dueDay } : {}),
					}),
				};
				fcDecks[Math.floor(rand() * fcDecks.length)]!.propositionIds.push(pid);
				if (rand() < 0.3) {
					const topic = topics[Math.floor(rand() * topics.length)]!;
					if (rand() < 0.5) topic.linkedNodeIds.push(pid);
					else topic.derivedNodeIds.push(pid);
				}
			}
			const fcReviews = Array.from({ length: Math.floor(rand() * 10) }, (_, ri) => ({
				id: `fcr-${ri}`,
				propositionId: fcCount > 0 ? `fcp-${Math.floor(rand() * fcCount)}` : "x",
				rating: rand() < 0.3 ? 1 : 3,
				introduced: rand() < 0.4,
				at: nowMs - Math.floor(rand() * 36 * 3_600_000),
				deckIds: [fcDecks[Math.floor(rand() * fcDecks.length)]!.id],
			}));
			writeJson(fcStorePath(root), {
				version: 1,
				settings: { dayStart },
				decks: fcDecks,
				propositions: fcProps,
				reviews: fcReviews,
			});

			const reader = new ExternalCardSyncReader(root);
			const proj = reader.readSnapshotProjection({ now, courses, topics });

			// Global invariants
			for (const part of [proj.summary.imageOcclusion, proj.summary.flashcards]) {
				assert.equal(part.status, "ok");
				const strong = part.strongCount ?? 0;
				const relearn = part.relearningCount ?? 0;
				const lapsed = part.lapsedCardCount ?? 0;
				const reviewed = part.reviewedTodayCount ?? 0;
				const again = part.againTodayCount ?? 0;
				assert.ok(strong >= 0 && strong <= part.totalCards - part.dueReviewCount);
				assert.ok(relearn >= 0 && relearn + strong <= part.totalCards);
				assert.ok(lapsed >= 0 && lapsed <= part.totalCards);
				assert.ok(again >= 0 && again <= reviewed);
			}

			// Topic invariants
			for (const topic of topics) {
				const th = proj.topicHealthByTopicId.get(topic.id);
				if (!th) continue;
				assert.ok(th.totalCards > 0);
				assert.ok(th.strongCount >= 0 && th.strongCount <= th.totalCards - th.dueCount);
				assert.ok(th.relearningCount >= 0 && th.relearningCount + th.strongCount <= th.totalCards);
				assert.ok(th.lapsedCount >= 0 && th.lapsedCount <= th.totalCards);
			}

			// Course invariants
			for (const course of courses) {
				const ch = proj.courseHealthByCourseId.get(course.id);
				const maxTopicCards = topics
					.filter((t) => t.courseId === course.id)
					.reduce((acc, t) => Math.max(acc, proj.topicHealthByTopicId.get(t.id)?.totalCards ?? 0), 0);
				if (!ch) {
					assert.equal(maxTopicCards, 0);
					continue;
				}
				assert.ok(ch.totalCards > 0);
				assert.ok(ch.strongCount >= 0 && ch.strongCount <= ch.totalCards - ch.dueCount);
				assert.ok(ch.relearningCount >= 0 && ch.relearningCount + ch.strongCount <= ch.totalCards);
				assert.ok(ch.lapsedCount >= 0 && ch.lapsedCount <= ch.totalCards);
				assert.equal(ch.dueCount, ch.flashcardsDue + ch.imageOcclusionDue);
				assert.ok(ch.imageOcclusionDue <= proj.summary.imageOcclusion.dueReviewCount);
				assert.ok(ch.totalCards >= maxTopicCards);
			}

			// Focus report < 16_384 B invariant
			const mom = computeMomentumSnapshot({
				nowMs,
				todayKey: "2026-06-10",
				dayStartHour: 4,
				sessions: [],
				roadmap,
				dailyPracticeCap: 3,
				totalDueTodayCount: 0,
				externalCardLoad: proj.summary,
			});
			const serialized = serializeFocusReport(buildFocusReport({ snapshot: mom }));
			assert.ok(Buffer.byteLength(serialized.json, "utf8") < MAX_FOCUS_REPORT_BYTES);
		}
	});
});

describe("S7: C-03 Real disk E2E on built dist/backend.cjs (plugin-message -> momentum-updated -> focus-report.json)", () => {
	it("activates dist/backend.cjs, populates topic/course/momentum card health, and rewrites focus-report.json on flashcards plugin-message", async () => {
		const distBackendPath = path.join(PROJECT_ROOT, "dist", "backend.cjs");
		assert.equal(fs.existsSync(distBackendPath), true, "dist/backend.cjs hiányzik — futtasd: npm run build");

		const require = createRequire(import.meta.url);
		delete require.cache[distBackendPath];
		const distMod = require(distBackendPath) as { activate?: (ctx: PluginBackendContext) => () => void };
		assert.equal(typeof distMod.activate, "function");

		const lhRoot = makeTempDir("ep-e2e-dist-");
		const dataDir = path.join(lhRoot, "plugins", "exam-planner", "data");
		fs.mkdirSync(dataDir, { recursive: true });

		const nowMs = Date.now();
		const reviewAt1 = nowMs - 60_000;
		const futureExamDate = new Date(nowMs + 30 * 86_400_000).toISOString().slice(0, 10);
		const futureDueDay = "2099-01-01";
		const pastDueDay = "2020-01-01";

		const fcFile = fcStorePath(lhRoot);
		const ioFile = ioStorePath(lhRoot);

		const fcData1 = {
			version: 1,
			settings: { dayStart: 4 },
			decks: [
				{
					id: "fd-1",
					name: "Adatszerkezetek",
					sourceId: "sess-ds-1",
					newLimit: 5,
					propositionIds: ["prop-graph-1", "prop-manual-1"],
				},
			],
			propositions: {
				"prop-graph-1": {
					id: "prop-graph-1",
					origin: "graph",
					cues: [{ id: "q1", question: "Q1", answer: "A1" }],
					schedule: makeSchedule({ state: 2, stability: 10, dueDay: futureDueDay, due: nowMs + 86_400_000 * 30 }),
				},
				"prop-manual-1": {
					id: "prop-manual-1",
					origin: "manual",
					cues: [{ id: "q2", question: "Q2", answer: "A2" }],
					schedule: makeSchedule({ state: 3, stability: 2, lapses: 1, due: nowMs - 10_000 }),
				},
			},
			reviews: [
				{ id: "rev-1", propositionId: "prop-graph-1", rating: 3, introduced: false, at: reviewAt1, deckIds: ["fd-1"] },
			],
		};
		writeJson(fcFile, fcData1);

		const ioData = {
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "iod-1", name: "Adatszerkezetek", newLimit: 5 }],
			notes: [{ id: "ion-1", externalKey: "custom:none" }],
			cards: [
				{
					id: "ioc-1",
					noteId: "ion-1",
					deckId: "iod-1",
					schedule: makeSchedule({ state: 2, stability: 4, dueDay: pastDueDay, due: nowMs - 86_400_000 }),
				},
			],
			logs: [],
		};
		writeJson(ioFile, ioData);

		const ioBefore = fs.statSync(ioFile);
		const fcBefore = fs.statSync(fcFile);
		const ioRawBefore = fs.readFileSync(ioFile, "utf8");
		const fcRawBefore = fs.readFileSync(fcFile, "utf8");

		const h = createBackendHarness({
			dataDirectory: dataDir,
			learningDirectory: lhRoot,
			sessions: [
				{ id: "sess-ds-1", title: "Fák és gráfok", kind: "teach", updatedAt: new Date(nowMs).toISOString() },
			],
			propositions: [{ id: "prop-graph-1", name: "Bináris fa", statement: "Logaritmikus keresés." }],
			activateFn: distMod.activate!,
		});

		try {
			const cSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Adatszerkezetek",
				color: "#3b82f6",
				examDate: futureExamDate,
				subjectAliases: ["DSA"],
			});
			const courseId = cSnap.state.courses[0]!.id;

			const tSnap = await h.call<PlannerSnapshot>("save-topic", {
				courseId,
				title: "Bináris keresőfák",
				linkedNodeIds: ["prop-graph-1"],
				linkedSessionIds: ["sess-ds-1"],
			});
			const topicId = tSnap.state.topics[0]!.id;

			const stateSnap = await h.call<PlannerSnapshot>("get-state", {});
			const load = stateSnap.smartDashboard.externalCardLoad!;
			assert.equal(load.flashcards.status, "ok");
			assert.equal(load.flashcards.reviewedTodayCount, 1);
			assert.equal(load.flashcards.strongCount, 1);
			assert.equal(load.flashcards.relearningCount, 1);
			assert.equal(load.imageOcclusion.status, "ok");
			assert.equal(load.imageOcclusion.dueReviewCount, 1);

			assert.deepEqual(stateSnap.enrichmentsByTopic[topicId]?.live.cardHealth, {
				totalCards: 2,
				dueCount: 1,
				strongCount: 1,
				relearningCount: 1,
				lapsedCount: 1,
				reviewedTodayCount: 1,
				totalLapses: 1,
				recentAgainCount: 0,
				recentHardCount: 0,
				isWobbling: true,
			});
			assert.deepEqual(stateSnap.liveSummaryByCourse[courseId]?.cardHealth, {
				totalCards: 3,
				dueCount: 2,
				strongCount: 1,
				relearningCount: 1,
				lapsedCount: 1,
				reviewedTodayCount: 1,
				flashcardsDue: 1,
				imageOcclusionDue: 1,
			});

			const mom1 = await h.call<MomentumSnapshot>("get-momentum", {});
			assert.deepEqual(mom1.externalCardsToday, {
				reviewedCount: 1,
				dueCount: 2,
				relearningCount: 1,
				againCount: 0,
			});

			// Strictly read-only before our test mutates flashcards.json!
			assert.equal(fs.readFileSync(ioFile, "utf8"), ioRawBefore);
			assert.equal(fs.readFileSync(fcFile, "utf8"), fcRawBefore);
			assert.equal(fs.statSync(ioFile).mtimeMs, ioBefore.mtimeMs);
			assert.equal(fs.statSync(fcFile).mtimeMs, fcBefore.mtimeMs);

			// Mutate flashcards.json on disk (new review + rating=1 + bumped utimesSync) and send plugin-message!
			const fcData2 = {
				...fcData1,
				reviews: [
					...fcData1.reviews,
					{
						id: "rev-2",
						propositionId: "prop-manual-1",
						rating: 1,
						introduced: false,
						at: nowMs - 5_000,
						deckIds: ["fd-1"],
					},
				],
			};
			writeJson(fcFile, fcData2);
			bumpMtime(fcFile, 3_000);
			const fcAfterTestWrite = fs.statSync(fcFile);

			const stateChangedBefore = h.emitted.filter((e) => e.topic === "state-changed").length;
			const momUpdatedBefore = h.emitted.filter((e) => e.topic === "momentum-updated").length;

			h.dispatchHostEvent({ type: "plugin-message", pluginId: "flashcards", topic: "changed" });

			// Synchronous state-changed must still fire immediately!
			assert.equal(
				h.emitted.filter((e) => e.topic === "state-changed").length,
				stateChangedBefore + 1,
			);

			// Wait for 200ms debounced scheduleMomentumEmit() -> momentum-updated + focus-report.json rewrite!
			await new Promise((r) => setTimeout(r, 350));

			const momUpdates = h.emitted.filter((e) => e.topic === "momentum-updated");
			assert.equal(momUpdates.length, momUpdatedBefore + 1);
			const pushedSnap = momUpdates[momUpdates.length - 1]!.data as MomentumSnapshot;
			assert.deepEqual(pushedSnap.externalCardsToday, {
				reviewedCount: 2,
				dueCount: 2,
				relearningCount: 1,
				againCount: 1,
			});

			const reportPath = path.join(dataDir, FOCUS_REPORT_FILENAME);
			assert.equal(fs.existsSync(reportPath), true, "focus-report.json must be written on disk");
			const reportRaw = fs.readFileSync(reportPath, "utf8");
			assert.ok(Buffer.byteLength(reportRaw, "utf8") < MAX_FOCUS_REPORT_BYTES);
			assert.ok(reportRaw.indexOf('"externalCardsToday":') > 0);
			assert.ok(reportRaw.indexOf('"externalCardsToday":') < reportRaw.indexOf('"awayIntervals":'));
			const reportParsed = JSON.parse(reportRaw);
			assert.deepEqual(reportParsed.today.externalCardsToday, {
				reviewedCount: 2,
				dueCount: 2,
				relearningCount: 1,
				againCount: 1,
			});

			// External files still completely untouched by exam-planner!
			assert.equal(fs.statSync(ioFile).mtimeMs, ioBefore.mtimeMs);
			assert.equal(fs.statSync(fcFile).mtimeMs, fcAfterTestWrite.mtimeMs);
			assert.equal(fs.statSync(fcFile).size, fcAfterTestWrite.size);
		} finally {
			h.dispose();
		}
	});
});

describe("S8: v4.10.1 Expired-course card exclusion & active per-course breakdown", () => {
	it("excludes expired course IO deck (Tier 1 & Tier 2) from active summary while preserving historical courseHealth and today reviews", () => {
		const root = makeTempDir("ep-expired-io-");
		const now = new Date(2026, 5, 10, 14, 0, 0);
		const nowMs = now.getTime();
		const todayReviewAt = new Date(2026, 5, 10, 10, 0, 0).getTime();

		const expiredCards = Array.from({ length: 20 }, (_, idx) => ({
			id: `io-exp-new-${idx}`,
			deckId: "iod-exp",
			schedule: makeSchedule({ state: 0 }),
		}));
		expiredCards.push(
			{
				id: "io-exp-due-t2",
				deckId: "iod-exp",
				schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
			},
			{
				id: "io-exp-due-t1",
				noteId: "note-exp-t1",
				deckId: "iod-mixed",
				schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
			} as (typeof expiredCards)[number],
		);

		writeJson(ioStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [
				{ id: "iod-exp", name: "Statisztika", newLimit: 20 },
				{ id: "iod-mixed", name: "Általános ábrák", newLimit: 20 },
			],
			notes: [{ id: "note-exp-t1", externalKey: "ep:course-exp:img-1" }],
			cards: expiredCards,
			logs: [
				{ id: "log-1", cardId: "io-exp-due-t2", deckId: "iod-exp", rating: 3, stateBefore: 2, studyDay: "2026-06-10", reviewedAt: todayReviewAt },
			],
		});

		const reader = new ExternalCardSyncReader(root);
		const proj = reader.readSnapshotProjection({
			now,
			courses: [{ id: "course-exp", name: "Statisztika", expired: true }],
			topics: [],
		});

		assert.equal(proj.summary.imageOcclusion.status, "ok");
		assert.equal(proj.summary.imageOcclusion.dueNewCount, 0);
		assert.equal(proj.summary.imageOcclusion.dueReviewCount, 0);
		assert.equal(proj.summary.imageOcclusion.totalDueToday, 0);
		assert.equal(proj.summary.imageOcclusion.totalCards, 0);
		assert.equal(proj.summary.imageOcclusion.totalActiveCards, 0);
		assert.equal(proj.summary.totalDueToday, 0);
		// Reviews actually performed today stay intact for Momentum!
		assert.equal(proj.summary.imageOcclusion.reviewedTodayCount, 1);
		assert.equal(proj.summary.reviewedTodayCount, 1);
		assert.equal(proj.summary.activeCourseBreakdown, undefined);

		// Historical course health for expired course is preserved!
		const expHealth = proj.courseHealthByCourseId.get("course-exp");
		assert.ok(expHealth, "Expired course must retain historical courseHealth");
		assert.equal(expHealth.totalCards, 22);
		assert.equal(expHealth.imageOcclusionDue, 2);
		assert.equal(expHealth.reviewedTodayCount, 1);
	});

	it("excludes expired course FC props/decks while keeping active course + unbound deck cards included", () => {
		const root = makeTempDir("ep-expired-fc-");
		const now = new Date(2026, 5, 10, 14, 0, 0);
		const nowMs = now.getTime();

		writeJson(fcStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [
				{ id: "fd-exp-name", name: "Statisztika", newLimit: 20, propositionIds: ["p-exp-new", "p-exp-due"] },
				{ id: "fd-exp-sess", name: "Session Exp", sourceId: "sess-exp", newLimit: 20, propositionIds: ["p-exp-t2"] },
				{ id: "fd-act-name", name: "Közgazdaságtan", newLimit: 20, propositionIds: ["p-act-due", "p-act-new"] },
				{ id: "fd-unbound", name: "Általános pakli", newLimit: 20, propositionIds: ["p-unbound-due", "p-unbound-new"] },
			],
			propositions: {
				"p-exp-t1": {
					id: "p-exp-t1",
					origin: "graph",
					cues: [{ id: "q1", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
				"p-exp-t2": {
					id: "p-exp-t2",
					origin: "manual",
					cues: [{ id: "q2", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 3, stability: 1, lapses: 1, due: nowMs - 1_000 }),
				},
				"p-exp-new": {
					id: "p-exp-new",
					origin: "manual",
					cues: [{ id: "q3", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 0 }),
				},
				"p-exp-due": {
					id: "p-exp-due",
					origin: "manual",
					cues: [{ id: "q4", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
				"p-act-due": {
					id: "p-act-due",
					origin: "graph",
					cues: [{ id: "q5", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
				"p-act-new": {
					id: "p-act-new",
					origin: "manual",
					cues: [{ id: "q6", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 0 }),
				},
				"p-unbound-due": {
					id: "p-unbound-due",
					origin: "manual",
					cues: [{ id: "q7", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 5, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
				"p-unbound-new": {
					id: "p-unbound-new",
					origin: "manual",
					cues: [{ id: "q8", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 0 }),
				},
			},
			reviews: [],
		});

		const reader = new ExternalCardSyncReader(root);
		const proj = reader.readSnapshotProjection({
			now,
			courses: [
				{ id: "c-exp", name: "Statisztika", expired: true },
				{ id: "c-act", name: "Közgazdaságtan", expired: false },
			],
			topics: [
				{
					id: "t-exp",
					courseId: "c-exp",
					linkedNodeIds: ["p-exp-t1"],
					linkedSessionIds: ["sess-exp"],
					derivedNodeIds: [],
				},
			],
		});

		// Active (2) + Unbound (2) = 4 total cards, 2 dueReview, 2 dueNew, 4 totalDueToday!
		assert.equal(proj.summary.flashcards.totalCards, 4);
		assert.equal(proj.summary.flashcards.dueReviewCount, 2);
		assert.equal(proj.summary.flashcards.dueNewCount, 2);
		assert.equal(proj.summary.flashcards.totalDueToday, 4);
		assert.equal(proj.summary.flashcards.relearningCount, 0);
		assert.equal(proj.summary.totalDueToday, 4);

		// Expired course STILL keeps full historical FC health (4 cards, 3 review-due)!
		const expHealth = proj.courseHealthByCourseId.get("c-exp");
		assert.ok(expHealth);
		assert.equal(expHealth.totalCards, 4);
		assert.equal(expHealth.flashcardsDue, 3);
		assert.equal(expHealth.relearningCount, 1);

		// activeCourseBreakdown contains ONLY active course Közgazdaságtan (2 due: 1 review + 1 new)
		assert.deepEqual(proj.summary.activeCourseBreakdown, [
			{
				courseId: "c-act",
				courseName: "Közgazdaságtan",
				flashcardsDue: 2,
				imageOcclusionDue: 0,
				totalDue: 2,
			},
		]);
	});

	it("keeps shared cards belonging to BOTH an expired course and an active course included", () => {
		const root = makeTempDir("ep-shared-card-");
		const now = new Date(2026, 5, 10, 14, 0, 0);
		const nowMs = now.getTime();

		writeJson(fcStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "fd-shared", name: "Közös pakli", newLimit: 10, propositionIds: ["p-shared"] }],
			propositions: {
				"p-shared": {
					id: "p-shared",
					origin: "graph",
					cues: [{ id: "q1", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
			},
			reviews: [],
		});

		writeJson(ioStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "iod-shared", name: "Kvantitatív", newLimit: 10 }],
			cards: [
				{ id: "ioc-shared", deckId: "iod-shared", schedule: makeSchedule({ state: 0 }) },
			],
			logs: [],
		});

		const reader = new ExternalCardSyncReader(root);
		const proj = reader.readSnapshotProjection({
			now,
			courses: [
				{ id: "c-exp", name: "Statisztika", subjectAliases: ["Kvantitatív"], expired: true },
				{ id: "c-act", name: "Közgazdaságtan", subjectAliases: ["Kvantitatív"], expired: false },
			],
			topics: [
				{ id: "t-exp", courseId: "c-exp", linkedNodeIds: ["p-shared"], linkedSessionIds: [], derivedNodeIds: [] },
				{ id: "t-act", courseId: "c-act", linkedNodeIds: ["p-shared"], linkedSessionIds: [], derivedNodeIds: [] },
			],
		});

		assert.equal(proj.summary.flashcards.totalDueToday, 1);
		assert.equal(proj.summary.imageOcclusion.totalDueToday, 1);
		assert.equal(proj.summary.totalDueToday, 2);
		assert.deepEqual(proj.summary.activeCourseBreakdown, [
			{
				courseId: "c-act",
				courseName: "Közgazdaságtan",
				flashcardsDue: 1,
				imageOcclusionDue: 1,
				totalDue: 2,
			},
		]);
	});

	it("backend flags expired courses via daysUntilExam < 0, builds activeCourseBreakdown, and today-view renders per-course lines cleanly", async () => {
		const root = makeTempDir("ep-backend-expired-");
		const dataDir = path.join(root, "plugins", "exam-planner", "data");
		fs.mkdirSync(dataDir, { recursive: true });
		const todayIso = "2026-06-10";
		const nowMs = new Date(2026, 5, 10, 12, 0, 0).getTime();

		writeJson(ioStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [
				{ id: "iod-exp", name: "Statisztika", newLimit: 20 },
				{ id: "iod-act", name: "Közgazdaságtan", newLimit: 20 },
			],
			cards: [
				...Array.from({ length: 20 }, (_, i) => ({
					id: `io-exp-${i}`,
					deckId: "iod-exp",
					schedule: makeSchedule({ state: 0 }),
				})),
				{
					id: "io-act-due",
					deckId: "iod-act",
					schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
				{
					id: "io-act-new",
					deckId: "iod-act",
					schedule: makeSchedule({ state: 0 }),
				},
			],
			logs: [],
		});

		writeJson(fcStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [
				{ id: "fd-act-1", name: "Közgazdaságtan", newLimit: 10, propositionIds: ["p-kozg-due"] },
				{ id: "fd-act-2", name: "Algoritmusok", newLimit: 10, propositionIds: ["p-alg-due", "p-alg-new"] },
			],
			propositions: {
				"p-kozg-due": {
					id: "p-kozg-due",
					origin: "manual",
					cues: [{ id: "q1", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
				"p-alg-due": {
					id: "p-alg-due",
					origin: "manual",
					cues: [{ id: "q2", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
				"p-alg-new": {
					id: "p-alg-new",
					origin: "manual",
					cues: [{ id: "q3", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 0 }),
				},
			},
			reviews: [],
		});

		const h = createBackendHarness({ dataDirectory: dataDir, learningDirectory: root });
		try {
			const cExpSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Statisztika",
				color: "#64748b",
				examDate: "2026-06-05",
				todayIso,
			});
			const expId = cExpSnap.state.courses.find((c) => c.name === "Statisztika")!.id;

			const cAct1Snap = await h.call<PlannerSnapshot>("save-course", {
				name: "Közgazdaságtan",
				color: "#3b82f6",
				examDate: "2026-06-20",
				todayIso,
			});
			const act1Id = cAct1Snap.state.courses.find((c) => c.name === "Közgazdaságtan")!.id;

			const cAct2Snap = await h.call<PlannerSnapshot>("save-course", {
				name: "Algoritmusok",
				color: "#10b981",
				examDate: "2026-06-25",
				todayIso,
			});
			const act2Id = cAct2Snap.state.courses.find((c) => c.name === "Algoritmusok")!.id;

			const snap = await h.call<PlannerSnapshot>("get-state", { todayIso });
			const load = snap.smartDashboard.externalCardLoad!;
			assert.equal(load.imageOcclusion.totalDueToday, 2, "Expired Statisztika 20 IO cards must be excluded");
			assert.equal(load.flashcards.totalDueToday, 3);
			assert.equal(load.totalDueToday, 5);
			assert.deepEqual(load.activeCourseBreakdown, [
				{
					courseId: act1Id,
					courseName: "Közgazdaságtan",
					flashcardsDue: 1,
					imageOcclusionDue: 2,
					totalDue: 3,
				},
				{
					courseId: act2Id,
					courseName: "Algoritmusok",
					flashcardsDue: 2,
					imageOcclusionDue: 0,
					totalDue: 2,
				},
			]);

			// Historical courseHealth for expired course stays intact for Tantárgyak inspection!
			assert.equal(snap.liveSummaryByCourse[expId]?.cardHealth?.totalCards, 20);

			// Render today-view and verify trigger + Mai részletek popover separation!
			await withFakeDocument(() => {
				const ac = new AbortController();
				const mockCtx = {
					ui: {
						mountBadge: (el: FakeDomNode, opts: { text: string }) => {
							el.textContent = opts.text;
							return { dispose: () => undefined, update: () => undefined };
						},
						mountButton: (el: FakeDomNode, opts: { label: string }) => {
							el.textContent = opts.label;
							return { dispose: () => undefined, update: () => undefined };
						},
					},
				} as unknown as PluginFrontendContext;
				const callbacks = {
					launchingKeys: new Set<string>(),
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
					onOpenCoursesTab: () => undefined,
				};

				const viewEl = renderTodayView(mockCtx, snap, ac.signal, callbacks) as unknown as FakeDomNode;
				const trigger = viewEl.findAll((n) => n.getAttribute("data-ep-card-details-trigger") === "true")[0];
				assert.ok(trigger);
				assert.equal(trigger.fullText, "Kártyák: 5 ˅");

				const popover = viewEl.findAll((n) => n.getAttribute("data-ep-today-details-popover") === "true")[0];
				assert.ok(popover);
				const popText = popover.fullText;
				assert.ok(popText.includes("• Közgazdaságtan: 3 (Képkitakarás: 2 · Flashcards: 1)"), `Unexpected popover text: ${popText}`);
				assert.ok(popText.includes("• Algoritmusok: 2 (Flashcards: 2)"), `Unexpected popover text: ${popText}`);
				assert.equal(popText.includes("Statisztika"), false, "Expired course must not appear in Mai részletek popover");
				assert.equal(EMOJI_RE.test(popText), false, "Popover must contain 0 emojis");
				ac.abort();
			});
		} finally {
			h.dispose();
		}
	});

	it("keeps exam-day course (daysUntilExam === 0) active in backend externalCardLoad and activeCourseBreakdown", async () => {
		const root = makeTempDir("ep-exam-day-zero-");
		const dataDir = path.join(root, "plugins", "exam-planner", "data");
		fs.mkdirSync(dataDir, { recursive: true });
		const todayIso = "2026-06-10";
		const nowMs = new Date(2026, 5, 10, 12, 0, 0).getTime();

		writeJson(ioStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [
				{ id: "iod-today", name: "Mikroökonómia", newLimit: 10 },
				{ id: "iod-yest", name: "Statisztika", newLimit: 10 },
			],
			cards: [
				{
					id: "io-today-due",
					deckId: "iod-today",
					schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
				{ id: "io-today-new", deckId: "iod-today", schedule: makeSchedule({ state: 0 }) },
				{ id: "io-yest-new-1", deckId: "iod-yest", schedule: makeSchedule({ state: 0 }) },
				{ id: "io-yest-new-2", deckId: "iod-yest", schedule: makeSchedule({ state: 0 }) },
			],
			logs: [],
		});

		writeJson(fcStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [
				{ id: "fd-today", name: "Mikroökonómia", newLimit: 10, propositionIds: ["p-today-due"] },
				{ id: "fd-yest", name: "Statisztika", newLimit: 10, propositionIds: ["p-yest-due"] },
			],
			propositions: {
				"p-today-due": {
					id: "p-today-due",
					origin: "manual",
					cues: [{ id: "q1", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
				"p-yest-due": {
					id: "p-yest-due",
					origin: "manual",
					cues: [{ id: "q2", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
			},
			reviews: [],
		});

		const h = createBackendHarness({ dataDirectory: dataDir, learningDirectory: root });
		try {
			const cTodaySnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Mikroökonómia",
				color: "#3b82f6",
				examDate: "2026-06-10",
				todayIso,
			});
			const examDayId = cTodaySnap.state.courses.find((c) => c.name === "Mikroökonómia")!.id;

			const cYestSnap = await h.call<PlannerSnapshot>("save-course", {
				name: "Statisztika",
				color: "#64748b",
				examDate: "2026-06-09",
				todayIso,
			});
			const yesterdayId = cYestSnap.state.courses.find((c) => c.name === "Statisztika")!.id;

			const snap = await h.call<PlannerSnapshot>("get-state", { todayIso });
			assert.equal(snap.metricsByCourse[examDayId]?.daysUntilExam, 0);
			assert.equal(snap.metricsByCourse[yesterdayId]?.daysUntilExam, -1);

			const load = snap.smartDashboard.externalCardLoad!;
			assert.equal(load.imageOcclusion.totalDueToday, 2, "Exam-day (daysUntilExam === 0) IO cards must remain included");
			assert.equal(load.flashcards.totalDueToday, 1, "Exam-day (daysUntilExam === 0) FC cards must remain included");
			assert.equal(load.totalDueToday, 3);
			assert.deepEqual(load.activeCourseBreakdown, [
				{
					courseId: examDayId,
					courseName: "Mikroökonómia",
					flashcardsDue: 1,
					imageOcclusionDue: 2,
					totalDue: 3,
				},
			]);
		} finally {
			h.dispose();
		}
	});

	it("retains unbound IO decks/cards in active summary while omitting them from activeCourseBreakdown", () => {
		const root = makeTempDir("ep-unbound-io-");
		const now = new Date(2026, 5, 10, 14, 0, 0);
		const nowMs = now.getTime();

		writeJson(ioStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [
				{ id: "iod-exp", name: "Statisztika", newLimit: 20 },
				{ id: "iod-act", name: "Közgazdaságtan", newLimit: 20 },
				{ id: "iod-unbound", name: "Általános ábrák", newLimit: 20 },
			],
			cards: [
				{ id: "io-exp-1", deckId: "iod-exp", schedule: makeSchedule({ state: 0 }) },
				{ id: "io-exp-2", deckId: "iod-exp", schedule: makeSchedule({ state: 0 }) },
				{
					id: "io-act-due",
					deckId: "iod-act",
					schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
				{
					id: "io-unbound-due",
					deckId: "iod-unbound",
					schedule: makeSchedule({ state: 2, stability: 4, dueDay: "2026-06-10", due: nowMs - 1_000 }),
				},
				{ id: "io-unbound-new", deckId: "iod-unbound", schedule: makeSchedule({ state: 0 }) },
			],
			logs: [],
		});

		const reader = new ExternalCardSyncReader(root);
		const proj = reader.readSnapshotProjection({
			now,
			courses: [
				{ id: "c-exp", name: "Statisztika", expired: true },
				{ id: "c-act", name: "Közgazdaságtan", expired: false },
			],
			topics: [],
		});

		// Active (1) + Unbound (2) = 3 totalCards, 2 dueReview, 1 dueNew, 3 totalDueToday; expired (2) excluded!
		assert.equal(proj.summary.imageOcclusion.totalCards, 3);
		assert.equal(proj.summary.imageOcclusion.totalActiveCards, 3);
		assert.equal(proj.summary.imageOcclusion.dueReviewCount, 2);
		assert.equal(proj.summary.imageOcclusion.dueNewCount, 1);
		assert.equal(proj.summary.imageOcclusion.totalDueToday, 3);
		assert.equal(proj.summary.totalDueToday, 3);
		assert.deepEqual(proj.summary.activeCourseBreakdown, [
			{
				courseId: "c-act",
				courseName: "Közgazdaságtan",
				flashcardsDue: 0,
				imageOcclusionDue: 1,
				totalDue: 1,
			},
		]);
	});

	it("prevents expired-only new cards from stealing tight newLimit slots from active cards in mixed IO and FC decks", () => {
		const root = makeTempDir("ep-mixed-cap-");
		const now = new Date(2026, 5, 10, 14, 0, 0);

		writeJson(ioStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "iod-mix", name: "Vegyes ábrák", newLimit: 1 }],
			notes: [
				{ id: "n-exp", externalKey: "ep:c-exp:img-1" },
				{ id: "n-act", externalKey: "ep:c-act:img-2" },
			],
			// Expired card deliberately placed BEFORE active card inside the same newLimit: 1 deck!
			cards: [
				{ id: "io-exp-first", noteId: "n-exp", deckId: "iod-mix", schedule: makeSchedule({ state: 0 }) },
				{ id: "io-act-second", noteId: "n-act", deckId: "iod-mix", schedule: makeSchedule({ state: 0 }) },
			],
			logs: [],
		});

		writeJson(fcStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			// Expired prop deliberately placed BEFORE active prop inside the same newLimit: 1 deck!
			decks: [{ id: "fd-mix", name: "Vegyes pakli", newLimit: 1, propositionIds: ["p-exp-first", "p-act-second"] }],
			propositions: {
				"p-exp-first": {
					id: "p-exp-first",
					origin: "graph",
					cues: [{ id: "q1", question: "Q1", answer: "A1" }],
					schedule: makeSchedule({ state: 0 }),
				},
				"p-act-second": {
					id: "p-act-second",
					origin: "graph",
					cues: [{ id: "q2", question: "Q2", answer: "A2" }],
					schedule: makeSchedule({ state: 0 }),
				},
			},
			reviews: [],
		});

		const reader = new ExternalCardSyncReader(root);
		const proj = reader.readSnapshotProjection({
			now,
			courses: [
				{ id: "c-exp", name: "Statisztika", expired: true },
				{ id: "c-act", name: "Közgazdaságtan", expired: false },
			],
			topics: [
				{ id: "t-exp", courseId: "c-exp", linkedNodeIds: ["p-exp-first"], linkedSessionIds: [], derivedNodeIds: [] },
				{ id: "t-act", courseId: "c-act", linkedNodeIds: ["p-act-second"], linkedSessionIds: [], derivedNodeIds: [] },
			],
		});

		assert.equal(proj.summary.imageOcclusion.totalCards, 1);
		assert.equal(proj.summary.imageOcclusion.dueNewCount, 1, "Expired IO card must not steal newLimit=1 slot");
		assert.equal(proj.summary.imageOcclusion.totalDueToday, 1);

		assert.equal(proj.summary.flashcards.totalCards, 1);
		assert.equal(proj.summary.flashcards.dueNewCount, 1, "Expired FC prop must not steal newLimit=1 slot");
		assert.equal(proj.summary.flashcards.totalDueToday, 1);

		assert.equal(proj.summary.totalDueToday, 2);
		assert.deepEqual(proj.summary.activeCourseBreakdown, [
			{
				courseId: "c-act",
				courseName: "Közgazdaságtan",
				flashcardsDue: 1,
				imageOcclusionDue: 1,
				totalDue: 2,
			},
		]);
	});
});
