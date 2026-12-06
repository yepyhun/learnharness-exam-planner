import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	readExternalCardLoad,
	type ExternalCardLoadSummary,
	type PluginCardLoadCount,
} from "../src/card-load-sync.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-planner-card-load-"));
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

describe("Fázis 4: Read-only FSRS-6 kártyaterhelés olvasó (image-occlusion + core flashcards)", () => {
	it("hiányzó adatgyökér vagy hiányzó plugin fájlok -> unavailable, 0 kivétel, 0 fájl/könyvtár létrehozás", () => {
		const missingRoot = path.join(os.tmpdir(), `exam-planner-nonexistent-${Date.now()}-${Math.random()}`);
		const missingResult: ExternalCardLoadSummary = readExternalCardLoad(missingRoot, new Date(2026, 5, 10, 12, 0, 0));

		assert.equal(fs.existsSync(missingRoot), false);
		assert.deepEqual(missingResult.imageOcclusion, {
			status: "unavailable",
			dueReviewCount: 0,
			dueNewCount: 0,
			totalDueToday: 0,
			totalCards: 0,
			warnings: [],
		} satisfies PluginCardLoadCount);
		assert.deepEqual(missingResult.flashcards, {
			status: "unavailable",
			dueReviewCount: 0,
			dueNewCount: 0,
			totalDueToday: 0,
			totalCards: 0,
			warnings: [],
		} satisfies PluginCardLoadCount);
		assert.equal(missingResult.totalDueToday, 0);

		const emptyRoot = makeTempDir();
		const emptyResult = readExternalCardLoad(emptyRoot, new Date(2026, 5, 10, 12, 0, 0));
		assert.equal(emptyResult.imageOcclusion.status, "unavailable");
		assert.equal(emptyResult.flashcards.status, "unavailable");
		assert.equal(emptyResult.totalDueToday, 0);
		assert.deepEqual(fs.readdirSync(emptyRoot), []);
	});

	it("image-occlusion: pontos review/learning/relearning esedékesség + paklinkénti napi új kártya cap logs alapján", () => {
		const root = makeTempDir();
		// Helyi idő: 2026-06-10 14:00 (dayStart=4 -> studyDay="2026-06-10")
		const now = new Date(2026, 5, 10, 14, 0, 0);
		const nowMs = now.getTime();

		writeJson(ioStorePath(root), {
			version: 1,
			revision: 12,
			settings: {
				retention: 0.9,
				learningSteps: [1, 10],
				relearningSteps: [10],
				dayStart: 4,
				defaultNewLimit: 20,
			},
			decks: [
				{ id: "d1", name: "Algoritmusok", newLimit: 5, createdAt: 1, updatedAt: 1 },
				{ id: "d2", name: "Nullás limit", newLimit: 0, createdAt: 1, updatedAt: 1 },
				{ id: "d3", name: "newPerDay kompat", newPerDay: 3, createdAt: 1, updatedAt: 1 },
				{ id: "d4", name: "Túllépett napi limit", newLimit: 2, createdAt: 1, updatedAt: 1 },
			],
			notes: [],
			cards: [
				// d1: 6 új kártya (newLimit=5, ma 2 bevezetve -> max 3 maradhat -> min(6,3)=3)
				{ id: "c-n1", noteId: "n1", deckId: "d1", targetKey: "k1", schedule: makeSchedule({ state: 0 }) },
				{ id: "c-n2", noteId: "n1", deckId: "d1", targetKey: "k2", schedule: makeSchedule({ state: 0 }) },
				{ id: "c-n3", noteId: "n1", deckId: "d1", targetKey: "k3", schedule: makeSchedule({ state: 0 }) },
				{ id: "c-n4", noteId: "n1", deckId: "d1", targetKey: "k4", schedule: makeSchedule({ state: 0 }) },
				{ id: "c-n5", noteId: "n1", deckId: "d1", targetKey: "k5", schedule: makeSchedule({ state: 0 }) },
				{ id: "c-n6", noteId: "n1", deckId: "d1", targetKey: "k6", schedule: makeSchedule({ state: 0 }) },
				// d1: learning (state 1) - 1 esedékes, 1 jövőbeli
				{ id: "c-l1", noteId: "n2", deckId: "d1", targetKey: "k1", schedule: makeSchedule({ state: 1, due: nowMs - 60_000 }) },
				{ id: "c-l2", noteId: "n2", deckId: "d1", targetKey: "k2", schedule: makeSchedule({ state: 1, due: nowMs + 600_000 }) },
				// d1: review (state 2) - mai dueDay (esedékes), lejárt dueDay (esedékes), holnapi dueDay (nem esedékes)
				{ id: "c-r1", noteId: "n3", deckId: "d1", targetKey: "k1", schedule: makeSchedule({ state: 2, due: nowMs + 3_600_000, dueDay: "2026-06-10" }) },
				{ id: "c-r2", noteId: "n3", deckId: "d1", targetKey: "k2", schedule: makeSchedule({ state: 2, due: nowMs - 86_400_000, dueDay: "2026-06-08" }) },
				{ id: "c-r3", noteId: "n3", deckId: "d1", targetKey: "k3", schedule: makeSchedule({ state: 2, due: nowMs + 86_400_000, dueDay: "2026-06-11" }) },
				// d1: legacy review dueDay nélkül - 1 esedékes, 1 jövőbeli
				{ id: "c-r4", noteId: "n3", deckId: "d1", targetKey: "k4", schedule: makeSchedule({ state: 2, due: nowMs }) },
				{ id: "c-r5", noteId: "n3", deckId: "d1", targetKey: "k5", schedule: makeSchedule({ state: 2, due: nowMs + 1 }) },
				// d1: relearning (state 3) - 1 esedékes, 1 jövőbeli
				{ id: "c-re1", noteId: "n4", deckId: "d1", targetKey: "k1", schedule: makeSchedule({ state: 3, due: nowMs - 1_000 }) },
				{ id: "c-re2", noteId: "n4", deckId: "d1", targetKey: "k2", schedule: makeSchedule({ state: 3, due: nowMs + 120_000 }) },
				// d2: newLimit=0 -> 2 új kártya, 0 dueNew
				{ id: "c-d2-1", noteId: "n5", deckId: "d2", targetKey: "k1", schedule: makeSchedule({ state: 0 }) },
				{ id: "c-d2-2", noteId: "n5", deckId: "d2", targetKey: "k2", schedule: makeSchedule({ state: 0 }) },
				// d3: newPerDay=3, 2 új kártya -> min(2,3)=2
				{ id: "c-d3-1", noteId: "n6", deckId: "d3", targetKey: "k1", schedule: makeSchedule({ state: 0 }) },
				{ id: "c-d3-2", noteId: "n6", deckId: "d3", targetKey: "k2", schedule: makeSchedule({ state: 0 }) },
				// d4: newLimit=2, ma 4 új bevezetve (túllépve) -> 0 (nem negatív!)
				{ id: "c-d4-1", noteId: "n7", deckId: "d4", targetKey: "k1", schedule: makeSchedule({ state: 0 }) },
			],
			logs: [
				// d1: 2 mai new introduction
				{ id: "l1", cardId: "x1", noteId: "nx", deckId: "d1", rating: 3, stateBefore: 0, stateAfter: 1, studyDay: "2026-06-10", reviewedAt: nowMs - 1000 },
				{ id: "l2", cardId: "x2", noteId: "nx", deckId: "d1", rating: 4, stateBefore: 0, stateAfter: 2, studyDay: "2026-06-10", reviewedAt: nowMs - 2000 },
				// d1: mai review (stateBefore=2) -> NEM fogyasztja az új-kártya keretet!
				{ id: "l3", cardId: "x3", noteId: "nx", deckId: "d1", rating: 3, stateBefore: 2, stateAfter: 2, studyDay: "2026-06-10", reviewedAt: nowMs - 3000 },
				// d1: tegnapi new introduction -> NEM fogyasztja a mai keretet!
				{ id: "l4", cardId: "x4", noteId: "nx", deckId: "d1", rating: 3, stateBefore: 0, stateAfter: 1, studyDay: "2026-06-09", reviewedAt: nowMs - 86_400_000 },
				// d4: 4 mai new introduction > newLimit(2)
				{ id: "l5", cardId: "x5", noteId: "nx", deckId: "d4", rating: 3, stateBefore: 0, stateAfter: 1, studyDay: "2026-06-10", reviewedAt: nowMs - 1000 },
				{ id: "l6", cardId: "x6", noteId: "nx", deckId: "d4", rating: 3, stateBefore: 0, stateAfter: 1, studyDay: "2026-06-10", reviewedAt: nowMs - 1000 },
				{ id: "l7", cardId: "x7", noteId: "nx", deckId: "d4", rating: 3, stateBefore: 0, stateAfter: 1, studyDay: "2026-06-10", reviewedAt: nowMs - 1000 },
				{ id: "l8", cardId: "x8", noteId: "nx", deckId: "d4", rating: 3, stateBefore: 0, stateAfter: 1, studyDay: "2026-06-10", reviewedAt: nowMs - 1000 },
			],
		});

		const summary = readExternalCardLoad(root, now);
		assert.equal(summary.imageOcclusion.status, "ok");
		assert.deepEqual(summary.imageOcclusion.warnings, []);
		assert.equal(summary.imageOcclusion.totalCards, 20);
		// Esedékes review/learning/relearning: c-l1 + c-r1 + c-r2 + c-r4 + c-re1 = 5
		assert.equal(summary.imageOcclusion.dueReviewCount, 5);
		// Esedékes új: d1(3) + d2(0) + d3(2) + d4(0) = 5
		assert.equal(summary.imageOcclusion.dueNewCount, 5);
		assert.equal(summary.imageOcclusion.totalDueToday, 10);
		assert.equal(summary.flashcards.status, "unavailable");
		assert.equal(summary.totalDueToday, 10);
	});

	it("image-occlusion és flashcards: dayStart (04:00) rollover határpontos működése (03:59 vs 04:00)", () => {
		const root = makeTempDir();
		const beforeRollover = new Date(2026, 5, 11, 3, 59, 0); // studyDay = 2026-06-10
		const atRollover = new Date(2026, 5, 11, 4, 0, 0); // studyDay = 2026-06-11
		const lateNightLogAt = new Date(2026, 5, 11, 2, 0, 0).getTime(); // még 2026-06-10 studyDay!

		writeJson(ioStorePath(root), {
			version: 1,
			settings: { dayStart: 4, defaultNewLimit: 20 },
			decks: [{ id: "d1", name: "IO", newLimit: 1 }],
			cards: [
				{ id: "c-rev", deckId: "d1", schedule: makeSchedule({ state: 2, due: atRollover.getTime(), dueDay: "2026-06-11" }) },
				{ id: "c-new", deckId: "d1", schedule: makeSchedule({ state: 0 }) },
			],
			logs: [
				{ id: "l1", deckId: "d1", stateBefore: 0, studyDay: "2026-06-10", reviewedAt: lateNightLogAt },
			],
		});

		writeJson(fcStorePath(root), {
			version: 1,
			revision: 3,
			settings: { dayStart: 4, retention: 0.9, learningSteps: [1, 10], relearningSteps: [10] },
			decks: [{ id: "fd1", name: "FC", newLimit: 1, propositionIds: ["p-rev", "p-new"] }],
			propositions: {
				"p-rev": {
					id: "p-rev",
					origin: "manual",
					cues: [{ id: "q1", question: "Q", answer: "A" }],
					schedule: makeSchedule({ state: 2, due: atRollover.getTime(), dueDay: "2026-06-11" }),
				},
				"p-new": {
					id: "p-new",
					origin: "manual",
					cues: [{ id: "q2", question: "Q2", answer: "A2" }],
					schedule: makeSchedule({ state: 0 }),
				},
			},
			reviews: [
				{ id: "r1", propositionId: "p-other", introduced: true, at: lateNightLogAt, deckIds: ["fd1"] },
			],
			batches: [],
		});

		const resBefore = readExternalCardLoad(root, beforeRollover);
		assert.equal(resBefore.imageOcclusion.dueReviewCount, 0);
		assert.equal(resBefore.imageOcclusion.dueNewCount, 0);
		assert.equal(resBefore.flashcards.dueReviewCount, 0);
		assert.equal(resBefore.flashcards.dueNewCount, 0);
		assert.equal(resBefore.totalDueToday, 0);

		const resAfter = readExternalCardLoad(root, atRollover);
		assert.equal(resAfter.imageOcclusion.dueReviewCount, 1);
		assert.equal(resAfter.imageOcclusion.dueNewCount, 1);
		assert.equal(resAfter.flashcards.dueReviewCount, 1);
		assert.equal(resAfter.flashcards.dueNewCount, 1);
		assert.equal(resAfter.totalDueToday, 4);
	});

	it("core flashcards: többpaklis deduplikáció, aktív/felfüggesztett/archivált/törölt cue szűrés és napi új-limit szimuláció", () => {
		const root = makeTempDir();
		const now = new Date(2026, 5, 10, 15, 0, 0);
		const nowMs = now.getTime();
		const earlierTodayMs = new Date(2026, 5, 10, 10, 0, 0).getTime();
		const yesterdayMs = new Date(2026, 5, 9, 10, 0, 0).getTime();

		writeJson(fcStorePath(root), {
			version: 1,
			revision: 9,
			settings: { retention: 0.9, learningSteps: [1, 10], relearningSteps: [10], dayStart: 4 },
			decks: [
				{ id: "d1", name: "Lineáris algebra", newLimit: 2, propositionIds: ["p-shared-new", "p-new-2", "p-new-3", "p-rev-shared", "p-arch", "p-susp", "p-delcues"] },
				{ id: "d2", name: "Fizika", newLimit: 2, propositionIds: ["p-shared-new", "p-new-d2", "p-rev-shared", "p-learn-due", "p-learn-later", "p-relearn-due"] },
			],
			propositions: {
				// p-shared-new: mindkét pakliban benne van!
				// d1-ben ma 1 már bevezetve -> d1 maradék=1 -> felveszi p-shared-new-t (d1 megtelt, d2 is fogyaszt 1-et!).
				// d2-ben kezdeti=0, p-shared-new után 1, maradék=1 -> felveszi p-new-d2-t! Össz dueNew = 2!
				"p-shared-new": {
					id: "p-shared-new",
					origin: "graph",
					cues: [{ id: "c1", question: "Q1", answer: "A1" }],
					schedule: makeSchedule({ state: 0 }),
				},
				"p-new-2": {
					id: "p-new-2",
					origin: "manual",
					cues: [{ id: "c2", question: "Q2", answer: "A2" }],
					schedule: makeSchedule({ state: 0 }),
				},
				"p-new-3": {
					id: "p-new-3",
					origin: "file",
					cues: [{ id: "c3", question: "Q3", answer: "A3" }],
					schedule: makeSchedule({ state: 0 }),
				},
				"p-new-d2": {
					id: "p-new-d2",
					origin: "manual",
					cues: [{ id: "c4", question: "Q4", answer: "A4" }],
					schedule: makeSchedule({ state: 0 }),
				},
				// Mindkét pakliban benne lévő esedékes review -> CSAK EGYSZER számít!
				"p-rev-shared": {
					id: "p-rev-shared",
					origin: "graph",
					cues: [{ id: "c5", question: "Q5", answer: "A5" }],
					schedule: makeSchedule({ state: 2, due: nowMs - 10_000, dueDay: "2026-06-10" }),
				},
				"p-learn-due": {
					id: "p-learn-due",
					origin: "manual",
					cues: [{ id: "c6", question: "Q6", answer: "A6" }],
					schedule: makeSchedule({ state: 1, due: nowMs - 5_000 }),
				},
				"p-learn-later": {
					id: "p-learn-later",
					origin: "manual",
					cues: [{ id: "c7", question: "Q7", answer: "A7" }],
					schedule: makeSchedule({ state: 1, due: nowMs + 600_000 }),
				},
				"p-relearn-due": {
					id: "p-relearn-due",
					origin: "manual",
					cues: [{ id: "c8", question: "Q8", answer: "A8" }],
					schedule: makeSchedule({ state: 3, due: nowMs }),
				},
				// Kizárandók: archivált, felfüggesztett, összes cue törölt
				"p-arch": {
					id: "p-arch",
					origin: "graph",
					archived: true,
					cues: [{ id: "c9", question: "Q9", answer: "A9" }],
					schedule: makeSchedule({ state: 2, due: nowMs - 10_000, dueDay: "2026-06-09" }),
				},
				"p-susp": {
					id: "p-susp",
					origin: "manual",
					suspended: true,
					cues: [{ id: "c10", question: "Q10", answer: "A10" }],
					schedule: makeSchedule({ state: 2, due: nowMs - 10_000, dueDay: "2026-06-09" }),
				},
				"p-delcues": {
					id: "p-delcues",
					origin: "manual",
					cues: [{ id: "c11", question: "Q11", answer: "A11", deleted: true }],
					schedule: makeSchedule({ state: 2, due: nowMs - 10_000, dueDay: "2026-06-09" }),
				},
			},
			reviews: [
				// d1 mai introduction (fogyasztja d1 keretét)
				{ id: "rv1", propositionId: "px1", introduced: true, at: earlierTodayMs, deckIds: ["d1"] },
				// d1 mai nem-introduction review (NEM fogyasztja)
				{ id: "rv2", propositionId: "px2", introduced: false, at: earlierTodayMs, deckIds: ["d1"] },
				// d2 tegnapi introduction (NEM fogyasztja)
				{ id: "rv3", propositionId: "px3", introduced: true, at: yesterdayMs, deckIds: ["d2"] },
			],
			batches: [],
		});

		const summary = readExternalCardLoad(root, now);
		assert.equal(summary.flashcards.status, "ok");
		assert.deepEqual(summary.flashcards.warnings, []);
		assert.equal(summary.flashcards.totalCards, 8);
		// p-rev-shared + p-learn-due + p-relearn-due = 3
		assert.equal(summary.flashcards.dueReviewCount, 3);
		// p-shared-new + p-new-d2 = 2
		assert.equal(summary.flashcards.dueNewCount, 2);
		assert.equal(summary.flashcards.totalDueToday, 5);
		assert.equal(summary.totalDueToday, 5);
	});

	it("sérült JSON, tiltott kulcs (__proto__/constructor/prototype) és hibás séma -> status: error + warning, másik plugin sértetlen", () => {
		const root = makeTempDir();
		const now = new Date(2026, 5, 10, 12, 0, 0);

		// Sérült image-occlusion JSON, érvényes flashcards JSON
		fs.mkdirSync(path.dirname(ioStorePath(root)), { recursive: true });
		fs.writeFileSync(ioStorePath(root), "{ broken json !!!", "utf8");
		writeJson(fcStorePath(root), {
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "d1", name: "OK", newLimit: 5, propositionIds: ["p1"] }],
			propositions: {
				p1: { id: "p1", cues: [{ id: "c1", question: "Q", answer: "A" }], schedule: makeSchedule({ state: 0 }) },
			},
			reviews: [],
		});

		const res1 = readExternalCardLoad(root, now);
		assert.equal(res1.imageOcclusion.status, "error");
		assert.equal(res1.imageOcclusion.totalDueToday, 0);
		assert.ok(res1.imageOcclusion.warnings.length > 0);
		assert.equal(res1.flashcards.status, "ok");
		assert.equal(res1.flashcards.dueNewCount, 1);
		assert.equal(res1.totalDueToday, 1);

		// Tiltott __proto__ kulcs flashcards.json-ban -> elutasítva, Object.prototype sértetlen!
		fs.writeFileSync(
			fcStorePath(root),
			'{"version":1,"settings":{"dayStart":4},"decks":[],"propositions":{"__proto__":{"polluted":true}},"reviews":[]}',
			"utf8",
		);
		// Nem támogatott verzió image-occlusion store.json-ban -> error
		writeJson(ioStorePath(root), { version: 99, decks: [], cards: [], logs: [] });

		const res2 = readExternalCardLoad(root, now);
		assert.equal(res2.imageOcclusion.status, "error");
		assert.ok(res2.imageOcclusion.warnings.some((w) => /verzió|version/i.test(w)));
		assert.equal(res2.flashcards.status, "error");
		assert.ok(res2.flashcards.warnings.some((w) => /tiltott|kulcs/i.test(w)));
		assert.equal(({} as Record<string, unknown>).polluted, undefined);
		assert.equal(res2.totalDueToday, 0);
	});

	it("10 MiB fájlméret korlát: pontosan 10 MiB engedélyezett, 10 MiB + 1 bájt elutasítva", () => {
		const root = makeTempDir();
		const now = new Date(2026, 5, 10, 12, 0, 0);
		const TEN_MIB = 10 * 1024 * 1024;

		// Pontosan 10 MiB érvényes flashcards.json (szóközökkel kitöltve)
		const baseFc = JSON.stringify({
			version: 1,
			settings: { dayStart: 4 },
			decks: [{ id: "d1", name: "Big", newLimit: 5, propositionIds: ["p1"] }],
			propositions: {
				p1: { id: "p1", cues: [{ id: "c1", question: "Q", answer: "A" }], schedule: makeSchedule({ state: 0 }) },
			},
			reviews: [],
		});
		const exactPadding = " ".repeat(TEN_MIB - Buffer.byteLength(baseFc, "utf8"));
		fs.mkdirSync(path.dirname(fcStorePath(root)), { recursive: true });
		fs.writeFileSync(fcStorePath(root), baseFc + exactPadding, "utf8");
		assert.equal(fs.statSync(fcStorePath(root)).size, TEN_MIB);

		// 10 MiB + 1 bájt image-occlusion store.json -> elutasítva!
		const baseIo = JSON.stringify({ version: 1, decks: [], cards: [], logs: [] });
		const overPadding = " ".repeat(TEN_MIB + 1 - Buffer.byteLength(baseIo, "utf8"));
		fs.mkdirSync(path.dirname(ioStorePath(root)), { recursive: true });
		fs.writeFileSync(ioStorePath(root), baseIo + overPadding, "utf8");
		assert.equal(fs.statSync(ioStorePath(root)).size, TEN_MIB + 1);

		const res = readExternalCardLoad(root, now);
		assert.equal(res.flashcards.status, "ok");
		assert.equal(res.flashcards.dueNewCount, 1);
		assert.equal(res.imageOcclusion.status, "error");
		assert.equal(res.imageOcclusion.totalDueToday, 0);
		assert.ok(res.imageOcclusion.warnings.some((w) => /10 MiB/i.test(w)));
	});

	it("szegmensenkénti symlink / junction védelem: mindkét pluginnál elutasítja a külső célpontot", () => {
		const root = makeTempDir();
		const outside = makeTempDir();
		const now = new Date(2026, 5, 10, 12, 0, 0);

		writeJson(path.join(outside, "store.json"), {
			version: 1,
			decks: [{ id: "d1", name: "Secret", newLimit: 10 }],
			cards: [{ id: "c1", deckId: "d1", schedule: makeSchedule({ state: 0 }) }],
			logs: [],
		});
		writeJson(path.join(outside, "flashcards.json"), {
			version: 1,
			decks: [{ id: "d1", name: "SecretFC", newLimit: 10, propositionIds: ["p1"] }],
			propositions: {
				p1: { id: "p1", cues: [{ id: "c1", question: "Q", answer: "A" }], schedule: makeSchedule({ state: 0 }) },
			},
			reviews: [],
		});

		const linkType = process.platform === "win32" ? "junction" : "dir";
		const ioDataLink = path.join(root, "plugins", "image-occlusion", "data");
		fs.mkdirSync(path.dirname(ioDataLink), { recursive: true });
		fs.symlinkSync(outside, ioDataLink, linkType);

		const fcDirLink = path.join(root, "core-plugin-data", "flashcards");
		fs.mkdirSync(path.dirname(fcDirLink), { recursive: true });
		fs.symlinkSync(outside, fcDirLink, linkType);

		const res = readExternalCardLoad(root, now);
		assert.equal(res.imageOcclusion.status, "error");
		assert.equal(res.imageOcclusion.totalDueToday, 0);
		assert.ok(res.imageOcclusion.warnings.some((w) => /symlink|biztonság/i.test(w)));
		assert.equal(res.flashcards.status, "error");
		assert.equal(res.flashcards.totalDueToday, 0);
		assert.ok(res.flashcards.warnings.some((w) => /symlink|biztonság/i.test(w)));
		assert.equal(res.totalDueToday, 0);

		// Symlinked/junctioned root könyvtár szintén elutasítva!
		const rootLinkParent = makeTempDir();
		const rootLink = path.join(rootLinkParent, "linked-root");
		fs.symlinkSync(root, rootLink, linkType);
		const linkedRootRes = readExternalCardLoad(rootLink, now);
		assert.equal(linkedRootRes.imageOcclusion.status, "error");
		assert.equal(linkedRootRes.flashcards.status, "error");
		assert.equal(linkedRootRes.totalDueToday, 0);
	});

	it("szigorúan read-only és defenzív érvénytelen now / dayStart esetén", () => {
		const root = makeTempDir();
		const ioPath = ioStorePath(root);
		const fcPath = fcStorePath(root);

		writeJson(ioPath, {
			version: 1,
			settings: { dayStart: 99 }, // hibás dayStart -> fallback 4, 0 throw!
			decks: [{ id: "d1", name: "D1", newLimit: 5 }],
			cards: [{ id: "c1", deckId: "d1", schedule: makeSchedule({ state: 0 }) }],
			logs: [],
		});
		writeJson(fcPath, {
			version: 1,
			settings: { dayStart: -5 }, // hibás dayStart -> fallback 4, 0 throw!
			decks: [{ id: "fd1", name: "FD1", newLimit: 5, propositionIds: ["p1"] }],
			propositions: {
				p1: { id: "p1", cues: [{ id: "q1", question: "Q", answer: "A" }], schedule: makeSchedule({ state: 0 }) },
			},
			reviews: [],
		});

		const ioBefore = fs.statSync(ioPath);
		const fcBefore = fs.statSync(fcPath);

		const res = readExternalCardLoad(root, new Date("not-a-valid-date"));
		assert.equal(res.imageOcclusion.status, "ok");
		assert.equal(res.flashcards.status, "ok");
		assert.equal(res.totalDueToday, 2);

		const ioAfter = fs.statSync(ioPath);
		const fcAfter = fs.statSync(fcPath);
		assert.equal(ioAfter.mtimeMs, ioBefore.mtimeMs);
		assert.equal(ioAfter.size, ioBefore.size);
		assert.equal(fcAfter.mtimeMs, fcBefore.mtimeMs);
		assert.equal(fcAfter.size, fcBefore.size);
	});

	it("determinisztikus tulajdonság-invariánsok 40 generált adatállományon", () => {
		const rand = createPrng(0x2026_0610);
		const baseNow = new Date(2026, 5, 10, 12, 0, 0);
		const nowMs = baseNow.getTime();
		const laterNow = new Date(nowMs + 7 * 86_400_000);

		for (let trial = 0; trial < 40; trial += 1) {
			const root = makeTempDir();
			const dayStart = Math.floor(rand() * 24);
			const deckCount = 1 + Math.floor(rand() * 4);

			// Image-occlusion generálás
			const ioDecks = Array.from({ length: deckCount }, (_, idx) => ({
				id: `iod${idx}`,
				name: `IO Deck ${idx}`,
				newLimit: Math.floor(rand() * 8),
			}));
			const ioCardCount = Math.floor(rand() * 25);
			const ioCards = Array.from({ length: ioCardCount }, (_, idx) => {
				const deck = ioDecks[Math.floor(rand() * ioDecks.length)]!;
				const state = Math.floor(rand() * 4);
				const offsetMs = Math.floor((rand() - 0.5) * 6 * 86_400_000);
				const sched: Record<string, unknown> = makeSchedule({ state, due: nowMs + offsetMs });
				if (state === 2 && rand() < 0.7) {
					const dayOffset = Math.floor(rand() * 5) - 2;
					const d = new Date(2026, 5, 10 + dayOffset);
					sched.dueDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
				}
				return { id: `ioc${idx}`, deckId: deck.id, schedule: sched };
			});
			const ioLogs = Array.from({ length: Math.floor(rand() * 12) }, (_, idx) => {
				const deck = ioDecks[Math.floor(rand() * ioDecks.length)]!;
				return {
					id: `iol${idx}`,
					deckId: deck.id,
					stateBefore: rand() < 0.6 ? 0 : 2,
					studyDay: rand() < 0.7 ? "2026-06-10" : "2026-06-09",
					reviewedAt: nowMs - Math.floor(rand() * 48 * 3_600_000),
				};
			});
			writeJson(ioStorePath(root), {
				version: 1,
				settings: { dayStart, defaultNewLimit: 20 },
				decks: ioDecks,
				cards: ioCards,
				logs: ioLogs,
			});

			// Flashcards generálás (többpaklis tagsággal is)
			const fcDecks = Array.from({ length: deckCount }, (_, idx) => ({
				id: `fcd${idx}`,
				name: `FC Deck ${idx}`,
				newLimit: Math.floor(rand() * 8),
				propositionIds: [] as string[],
			}));
			const fcProps: Record<string, unknown> = {};
			const fcPropCount = Math.floor(rand() * 25);
			for (let idx = 0; idx < fcPropCount; idx += 1) {
				const pid = `fcp${idx}`;
				const state = Math.floor(rand() * 4);
				const offsetMs = Math.floor((rand() - 0.5) * 6 * 86_400_000);
				const sched: Record<string, unknown> = makeSchedule({ state, due: nowMs + offsetMs });
				if (state === 2 && rand() < 0.7) {
					const dayOffset = Math.floor(rand() * 5) - 2;
					const d = new Date(2026, 5, 10 + dayOffset);
					sched.dueDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
				}
				fcProps[pid] = {
					id: pid,
					origin: "manual",
					archived: rand() < 0.1,
					suspended: rand() < 0.1,
					cues: [{ id: `q${idx}`, question: "Q", answer: "A", deleted: rand() < 0.1 }],
					schedule: sched,
				};
				const primaryDeck = fcDecks[Math.floor(rand() * fcDecks.length)]!;
				primaryDeck.propositionIds.push(pid);
				if (fcDecks.length > 1 && rand() < 0.3) {
					const secondaryDeck = fcDecks[Math.floor(rand() * fcDecks.length)]!;
					if (!secondaryDeck.propositionIds.includes(pid)) {
						secondaryDeck.propositionIds.push(pid);
					}
				}
			}
			const fcReviews = Array.from({ length: Math.floor(rand() * 12) }, (_, idx) => {
				const deck = fcDecks[Math.floor(rand() * fcDecks.length)]!;
				return {
					id: `fcr${idx}`,
					propositionId: `px${idx}`,
					introduced: rand() < 0.6,
					at: nowMs - Math.floor(rand() * 36 * 3_600_000),
					deckIds: [deck.id],
				};
			});
			writeJson(fcStorePath(root), {
				version: 1,
				settings: { dayStart },
				decks: fcDecks,
				propositions: fcProps,
				reviews: fcReviews,
			});

			const resNow = readExternalCardLoad(root, baseNow);
			for (const part of [resNow.imageOcclusion, resNow.flashcards]) {
				assert.equal(part.status, "ok");
				assert.ok(part.dueReviewCount >= 0 && part.dueReviewCount <= part.totalCards);
				assert.ok(part.dueNewCount >= 0 && part.dueNewCount <= part.totalCards);
				assert.equal(part.totalDueToday, part.dueReviewCount + part.dueNewCount);
				assert.ok(part.totalDueToday <= part.totalCards);
				assert.equal(part.totalActiveCards, part.totalCards);
				assert.ok((part.strongCount ?? -1) >= 0 && (part.strongCount ?? 0) <= part.totalCards - part.dueReviewCount);
				assert.ok((part.relearningCount ?? -1) >= 0 && (part.relearningCount ?? 0) + (part.strongCount ?? 0) <= part.totalCards);
				assert.ok((part.lapsedCardCount ?? -1) >= 0 && (part.lapsedCardCount ?? 0) <= part.totalCards);
				assert.ok((part.againTodayCount ?? -1) >= 0 && (part.againTodayCount ?? 0) <= (part.reviewedTodayCount ?? 0));
			}
			assert.equal(resNow.totalDueToday, resNow.imageOcclusion.totalDueToday + resNow.flashcards.totalDueToday);
			assert.equal(
				resNow.reviewedTodayCount,
				(resNow.imageOcclusion.reviewedTodayCount ?? 0) + (resNow.flashcards.reviewedTodayCount ?? 0),
			);

			// Monotonitás: 7 nappal később minden változatlan schedule esetén a dueReviewCount nem csökkenhet!
			const resLater = readExternalCardLoad(root, laterNow);
			assert.ok(resLater.imageOcclusion.dueReviewCount >= resNow.imageOcclusion.dueReviewCount);
			assert.ok(resLater.flashcards.dueReviewCount >= resNow.flashcards.dueReviewCount);
		}
	});
});
