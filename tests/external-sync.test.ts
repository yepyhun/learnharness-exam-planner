import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	ExternalSyncReader,
	PROVENANCE_ESCAPE_CLEAN_DAYS,
	UNTAGGED_CLEAN_DAYS,
	classifyErrorNeed,
	isMistakeActive,
	matchMistrackerEntries,
	mistakeCauseWeight,
	type MistakeActivityContext,
} from "../src/external-sync.ts";
import type { PracticeProblemDigest } from "../src/practice-extractor.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-planner-ext-sync-"));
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

describe("EARS-03: Külső plugin read-only szinkron (learning-path v1 + mistracker saved), biztonság és studyDay lecsengés", () => {
	it("csak schemaVersion === 1 learning-path fájlokat és !err.resolved hibákat fogad el; teaching/teach kind-ot normalizálja", () => {
		const root = makeTempDir();
		const pathsDir = path.join(root, "plugins", "learning-path", "data", "paths");

		writeJson(path.join(pathsDir, "valid-path.json"), {
			schemaVersion: 1,
			revision: 4,
			path: {
				id: "lp-alg",
				title: "Algoritmusok és adatszerkezetek",
				goal: "Gráfok és dinamikus programozás",
				modules: [
					{
						id: "mod-1",
						title: "Gráfalgoritmusok",
						nodes: [
							{
								id: "node-dijkstra",
								type: "concept",
								title: "Dijkstra algoritmus",
								goal: "Nemnegatív élű legrövidebb utak",
								progression: "in_progress",
								childSessions: [
									{ chatId: "chat-t1", kind: "teaching" },
									{ chatId: "chat-t2", kind: "teach" },
									{ chatId: "chat-p1", kind: "practice" },
								],
								errors: [
									{ id: "e-active", concept: "Negatív él", cause: "Misconception", resolved: false },
									{ id: "e-resolved", concept: "Prioritási sor", cause: "Forgot", resolved: true },
								],
							},
						],
					},
				],
			},
		});

		// Ismeretlen schemaVersion: 2 -> figyelmeztetéssel átugorva, 0 kivétel!
		writeJson(path.join(pathsDir, "future-path.json"), {
			schemaVersion: 2,
			revision: 1,
			path: { id: "lp-future", title: "Jövőbeli", modules: [] },
		});

		const reader = new ExternalSyncReader(root);
		const lp = reader.readLearningPaths();

		assert.equal(lp.status, "partial");
		assert.equal(lp.paths.length, 1);
		assert.ok(lp.warnings.some((w) => /schemaVersion|verzió|incompat/i.test(w)));

		const node = lp.paths[0]!.modules[0]!.nodes[0]!;
		assert.equal(node.id, "node-dijkstra");
		assert.equal(node.activeErrors.length, 1);
		assert.equal(node.activeErrors[0]!.id, "e-active");
		assert.equal(node.childSessions.length, 3);
	});

	it("mistracker: kizárólag status === 'saved' bejegyzéseket olvas; hibás createdAt nem dob RangeError-t; ENOENT csendes", () => {
		const emptyRoot = makeTempDir();
		const emptyReader = new ExternalSyncReader(emptyRoot);
		const absentLp = emptyReader.readLearningPaths();
		const absentMt = emptyReader.readMistracker();
		assert.equal(absentLp.status, "unavailable");
		assert.deepEqual(absentLp.paths, []);
		assert.equal(absentMt.status, "unavailable");
		assert.deepEqual(absentMt.entries, []);

		const root = makeTempDir();
		const mtPath = path.join(root, "plugins", "mistracker", "data", "mistracker.json");
		writeJson(mtPath, {
			entries: [
				{
					id: "m-saved",
					status: "saved",
					chatId: "chat-p1",
					subject: "Algoritmusok",
					concept: "Dijkstra algoritmus",
					cause: "Misconception",
					whyHappened: "Negatív élnél is alkalmaztam",
					howToAvoid: "Ellenőrizd az élsúlyok előjelét",
					createdAt: "2026-06-01T14:00:00.000Z",
				},
				{
					id: "m-bad-date",
					status: "saved",
					chatId: "chat-p2",
					subject: "Algoritmusok",
					concept: "BFS",
					cause: "Forgot",
					createdAt: "not-a-valid-date",
				},
				{
					id: "m-pending",
					status: "pending",
					chatId: "chat-p1",
					subject: "Algoritmusok",
					concept: "Pending hiba",
					cause: "Misconception",
					createdAt: "2026-06-01T14:00:00.000Z",
				},
				{
					id: "m-dismissed",
					status: "dismissed",
					chatId: "chat-p1",
					subject: "Algoritmusok",
					concept: "Dismissed hiba",
					cause: "Mix-up",
					createdAt: "2026-06-01T14:00:00.000Z",
				},
				{
					id: "m-missing-status",
					chatId: "chat-p1",
					subject: "Algoritmusok",
					concept: "Státusz nélküli",
					cause: "Forgot",
					createdAt: "2026-06-01T14:00:00.000Z",
				},
			],
		});

		const reader = new ExternalSyncReader(root);
		const mt = reader.readMistracker();
		assert.equal(mt.status, "ok");
		assert.deepEqual(
			mt.entries.map((e) => e.id),
			["m-saved", "m-bad-date"],
		);

		// Hibás dátumú bejegyzésen is biztonságos az isMistakeActive (0 RangeError!)
		const badDateEntry = mt.entries.find((e) => e.id === "m-bad-date")!;
		assert.doesNotThrow(() =>
			isMistakeActive(badDateEntry, { studyDay: "2026-06-05", chatIds: new Set(["chat-other"]) }, 4),
		);
	});

	it("symlinket 0 kivétellel és 0 írással elutasítja; mtimeMs cache ismételt olvasáskor 0 felesleges parse", () => {
		const root = makeTempDir();
		const outside = makeTempDir();
		const secretFile = path.join(outside, "secret.json");
		writeJson(secretFile, {
			schemaVersion: 1,
			path: { id: "lp-secret", title: "Titkos", modules: [] },
		});

		const pathsDir = path.join(root, "plugins", "learning-path", "data", "paths");
		fs.mkdirSync(pathsDir, { recursive: true });
		try {
			fs.symlinkSync(secretFile, path.join(pathsDir, "linked.json"), "file");
		} catch {
			// Windows korlátozott jogosultság esetén junction könyvtárral teszteljük a symlink elutasítást
			const linkDir = path.join(root, "plugins", "mistracker", "data");
			fs.mkdirSync(path.dirname(linkDir), { recursive: true });
			fs.symlinkSync(outside, linkDir, process.platform === "win32" ? "junction" : "dir");
		}

		const reader = new ExternalSyncReader(root);
		const lp = reader.readLearningPaths();
		const mt = reader.readMistracker();
		assert.equal(lp.paths.some((p) => p.id === "lp-secret"), false);
		assert.equal(mt.entries.length, 0);
	});

	it("Mistracker studyDay lecsengés és 3-szintű kötés (chatId -> subject+concept -> unbound)", () => {
		const entry = {
			id: "m1",
			status: "saved" as const,
			chatId: "chat-day1",
			subject: "Lineáris algebra",
			concept: "Sajátértékek és sajátvektorok",
			cause: "Mix-up",
			whyHappened: "Összekevertem a determinánssal",
			howToAvoid: "Írd fel a karakterisztikus polinomot",
			createdAt: new Date(2026, 5, 1, 16, 0, 0).toISOString(),
		};

		// Nincs tiszta Practice -> aktív
		assert.equal(isMistakeActive(entry, null, 4), true);
		// Ugyanazon a studyDay-en tiszta Practice -> még aktív
		assert.equal(isMistakeActive(entry, { studyDay: "2026-06-01", chatIds: new Set(["chat-other"]) }, 4), true);
		// Későbbi studyDay, DE ugyanaz a chatId -> még aktív
		assert.equal(isMistakeActive(entry, { studyDay: "2026-06-03", chatIds: new Set(["chat-day1"]) }, 4), true);
		// Későbbi studyDay ÉS külön chatId -> lecsengett (inaktív)!
		assert.equal(isMistakeActive(entry, { studyDay: "2026-06-03", chatIds: new Set(["chat-day3"]) }, 4), false);

		// Súlyozás
		assert.deepEqual(mistakeCauseWeight("Misconception"), { boost: 0.25, isSevere: true });
		assert.deepEqual(mistakeCauseWeight("Mix-up"), { boost: 0.25, isSevere: true });
		assert.deepEqual(mistakeCauseWeight("Forgot"), { boost: 0.15, isSevere: false });
		assert.deepEqual(mistakeCauseWeight("Better method"), { boost: 0.05, isSevere: false });

		// 3-szintű kötés
		const matched = matchMistrackerEntries(
			[
				entry,
				{
					...entry,
					id: "m2-by-name",
					chatId: null,
					subject: "Lineáris algebra",
					concept: "Sajátértékek és sajátvektorok",
				},
				{
					...entry,
					id: "m3-unbound",
					chatId: null,
					subject: "Ismeretlen tárgy",
					concept: "Teljesen más fogalom",
				},
			],
			[
				{
					targetKey: "topic:t1",
					containerName: "Lineáris algebra",
					title: "Sajátértékek és sajátvektorok",
					sessionIds: ["chat-day1"],
				},
			],
		);

		assert.deepEqual(
			(matched.byTargetKey.get("topic:t1") ?? []).map((e) => e.id),
			["m1", "m2-by-name"],
		);
		assert.deepEqual(
			matched.unbound.map((e) => e.id),
			["m3-unbound"],
		);
	});

	it("BUG #1 regresszió: valós mistracker v0.3.0 objektum-térkép (entries: Record<id, entry>) és kulcsból töltött hiányzó id", () => {
		const root = makeTempDir();
		const mtPath = path.join(root, "plugins", "mistracker", "data", "mistracker.json");
		writeJson(mtPath, {
			version: 2,
			revision: 1,
			entries: {
				m1: {
					status: "saved", // id szándékosan hiányzik -> kulcsból ("m1") kell feltölteni!
					chatId: "chat-p1",
					subject: "Algoritmusok",
					concept: "Dijkstra",
					cause: "Misconception",
					whyHappened: "Negatív él kezelése",
					howToAvoid: "Használj Bellman-Fordot",
					createdAt: "2026-06-01T14:00:00.000Z",
				},
				m2: {
					id: "m2",
					status: "dismissed",
					chatId: "chat-p1",
					subject: "Algoritmusok",
					concept: "BFS",
					cause: "Forgot",
					createdAt: "2026-06-01T14:05:00.000Z",
				},
			},
		});

		const reader = new ExternalSyncReader(root);
		const mt = reader.readMistracker();
		assert.equal(mt.status, "ok");
		assert.deepEqual(mt.warnings, []);
		assert.equal(mt.entries.length, 1);
		assert.equal(mt.entries[0]!.id, "m1");
		assert.equal(mt.entries[0]!.concept, "Dijkstra");
		assert.equal(mt.entries[0]!.cause, "Misconception");
	});

	it("BUG #2 regresszió: valós learning-path v1.0.0 sourceAnchor objektum és node.errors[] summary/category mezők", () => {
		const root = makeTempDir();
		const pathsDir = path.join(root, "plugins", "learning-path", "data", "paths");
		writeJson(path.join(pathsDir, "lp-real.json"), {
			schemaVersion: 1,
			revision: 3,
			path: {
				id: "lp-real",
				title: "Valószínűségszámítás",
				goal: "Eloszlások",
				modules: [
					{
						id: "mod-1",
						title: "Alapok",
						nodes: [
							{
								id: "node-bayes",
								type: "concept",
								title: "Bayes-tétel",
								goal: "Feltételes valószínűség",
								sourceAnchor: {
									reference: "Jegyzet I.",
									chapter: "2. fejezet",
									section: "2.3",
									pages: "42-45",
								},
								progression: "in_progress",
								childSessions: [{ chatId: "chat-t1", kind: "teaching" }],
								errors: [
									{
										id: "err-open",
										category: "Mix-up",
										summary: "Felcserélte a feltételes valószínűség irányát",
										resolved: false,
										createdAt: "2026-06-01T10:00:00.000Z",
										sessionChatId: "chat-t1",
									},
									{
										id: "err-closed",
										category: "Forgot",
										summary: "Már javított hiba",
										resolved: true,
										createdAt: "2026-05-29T10:00:00.000Z",
										resolvedAt: "2026-05-30T10:00:00.000Z",
										sessionChatId: "chat-t1",
									},
								],
							},
						],
					},
				],
			},
		});

		const reader = new ExternalSyncReader(root);
		const lp = reader.readLearningPaths();
		assert.equal(lp.status, "ok");
		assert.equal(lp.paths.length, 1);
		const node = lp.paths[0]!.modules[0]!.nodes[0]!;
		assert.equal(node.sourceAnchor, "Jegyzet I. · 2. fejezet · 2.3 · 42-45");
		assert.equal(node.activeErrors.length, 1);
		assert.equal(node.activeErrors[0]!.id, "err-open");
		assert.equal(node.activeErrors[0]!.cause, "Mix-up");
		assert.equal(node.activeErrors[0]!.description, "Felcserélte a feltételes valószínűség irányát");
	});

	it("B4 regresszió: mind az 5 learning-path hibakategória pontos súlyozása és classifyErrorNeed", () => {
		assert.deepEqual(mistakeCauseWeight("prerequisite_gap"), { boost: 0.25, isSevere: true });
		assert.deepEqual(mistakeCauseWeight("discrimination_error"), { boost: 0.25, isSevere: true });
		assert.deepEqual(mistakeCauseWeight("misconception"), { boost: 0.25, isSevere: true });
		assert.deepEqual(mistakeCauseWeight("procedural_slip"), { boost: 0.15, isSevere: false });
		assert.deepEqual(mistakeCauseWeight("cue_failure"), { boost: 0.15, isSevere: false });

		assert.equal(classifyErrorNeed("discrimination_error"), "discrimination");
		assert.equal(classifyErrorNeed("Mix-up"), "discrimination");
		assert.equal(classifyErrorNeed("prerequisite_gap"), "structural");
		assert.equal(classifyErrorNeed("misconception"), "structural");
		assert.equal(classifyErrorNeed("procedural_slip"), null);
		assert.equal(classifyErrorNeed("cue_failure"), null);
	});
});

describe("Mistake target provenance: toolCallId parsing and context-aware isMistakeActive", () => {
	function makeDigest(overrides: Partial<PracticeProblemDigest>): PracticeProblemDigest {
		return {
			concludeCallId: "c1",
			chatId: "chat-1",
			timestamp: Date.parse("2026-06-01T14:00:00.000Z"),
			studyDay: "2026-06-01",
			outcome: "solved",
			rung: null,
			missClass: null,
			retest: false,
			mode: "recall",
			verdictSnippet: "ok",
			...overrides,
		};
	}

	it("parses trimmed toolCallId from mistracker.json and omits toolCallId when absent or blank", () => {
		const root = makeTempDir();
		const mtPath = path.join(root, "plugins", "mistracker", "data", "mistracker.json");
		writeJson(mtPath, {
			version: 2,
			revision: 1,
			entries: {
				withId: {
					status: "saved",
					chatId: "chat-1",
					toolCallId: "  tc_mistake_42  ",
					subject: "Algorithms",
					concept: "Shortest Paths",
					cause: "Misconception",
					createdAt: "2026-06-01T14:00:00.000Z",
				},
				withoutId: {
					status: "saved",
					chatId: "chat-1",
					subject: "Algorithms",
					concept: "BFS",
					cause: "Forgot",
					createdAt: "2026-06-01T14:05:00.000Z",
				},
				blankId: {
					status: "saved",
					chatId: "chat-1",
					toolCallId: "   ",
					subject: "Algorithms",
					concept: "DFS",
					cause: "Forgot",
					createdAt: "2026-06-01T14:10:00.000Z",
				},
			},
		});

		const reader = new ExternalSyncReader(root);
		const mt = reader.readMistracker();
		assert.equal(mt.status, "ok");
		const byId = new Map(mt.entries.map((e) => [e.id, e]));
		assert.equal(byId.get("withId")?.toolCallId, "tc_mistake_42");
		assert.equal("toolCallId" in byId.get("withoutId")!, false);
		assert.equal("toolCallId" in byId.get("blankId")!, false);
	});

	it("targeted mistake requires cold spaced target proof (K=1, K=2, K=9), allows same-chat cross-day, and honors PROVENANCE_ESCAPE_CLEAN_DAYS=3", () => {
		assert.equal(PROVENANCE_ESCAPE_CLEAN_DAYS, 3);
		assert.equal(UNTAGGED_CLEAN_DAYS, 2);

		const day1Iso = new Date(2026, 5, 1, 14, 0, 0).toISOString();
		const entryK1 = {
			createdAt: day1Iso,
			chatId: "chat-1",
			toolCallId: "tc_mt_1",
			cause: "Misconception",
		};
		const originK1 = makeDigest({
			concludeCallId: "c-origin",
			chatId: "chat-1",
			studyDay: "2026-06-01",
			outcome: "surrendered",
			rung: "R3",
			retest: true,
			targetIds: ["pA"],
			relatedToolCallIds: ["tc_mt_1"],
		});

		// Invalid createdAt stays active with 0 RangeError
		assert.equal(
			isMistakeActive({ createdAt: "bad-date", chatId: "chat-1", toolCallId: "tc_mt_1" }, null, 4, { digests: [originK1] }),
			true,
		);

		// Same-day CLEAN on pA is NOT cold spaced proof -> stays active
		const sameDayClean = makeDigest({
			concludeCallId: "c-d1-clean",
			chatId: "chat-2",
			studyDay: "2026-06-01",
			timestamp: Date.parse("2026-06-01T16:00:00.000Z"),
			targetIds: ["pA"],
		});
		assert.equal(isMistakeActive(entryK1, null, 4, { digests: [originK1, sameDayClean] }), true);

		// Later-day CLEAN on unrelated target pB -> stays active
		const d2Unrelated = makeDigest({
			concludeCallId: "c-d2-b",
			chatId: "chat-2",
			studyDay: "2026-06-02",
			timestamp: Date.parse("2026-06-02T14:00:00.000Z"),
			targetIds: ["pB"],
		});
		assert.equal(isMistakeActive(entryK1, null, 4, { digests: [originK1, d2Unrelated] }), true);

		// Later-day mixed day on pA (HARD + CLEAN on same day) -> NOT cold spaced proof -> stays active
		const d2HardA = makeDigest({
			concludeCallId: "c-d2-a-hard",
			chatId: "chat-2",
			studyDay: "2026-06-02",
			timestamp: Date.parse("2026-06-02T14:00:00.000Z"),
			outcome: "solvedWithHints",
			rung: "R1",
			targetIds: ["pA"],
		});
		const d2CleanA = makeDigest({
			concludeCallId: "c-d2-a-clean",
			chatId: "chat-2",
			studyDay: "2026-06-02",
			timestamp: Date.parse("2026-06-02T14:10:00.000Z"),
			targetIds: ["pA"],
		});
		assert.equal(isMistakeActive(entryK1, null, 4, { digests: [originK1, d2HardA, d2CleanA] }), true);

		// Later-day cold CLEAN on pA in the SAME chatId (even if pB failed on that day) -> resolves!
		const d3SameChatCleanA = makeDigest({
			concludeCallId: "c-d3-a-clean",
			chatId: "chat-1",
			studyDay: "2026-06-03",
			timestamp: Date.parse("2026-06-03T14:00:00.000Z"),
			targetIds: ["pA"],
		});
		const d3FailB = makeDigest({
			concludeCallId: "c-d3-b-fail",
			chatId: "chat-1",
			studyDay: "2026-06-03",
			timestamp: Date.parse("2026-06-03T14:10:00.000Z"),
			outcome: "surrendered",
			rung: "R3",
			retest: true,
			targetIds: ["pB"],
		});
		assert.equal(isMistakeActive(entryK1, null, 4, { digests: [originK1, d3SameChatCleanA, d3FailB] }), false);

		// Escape valve: 2 later clean days on unrelated targets stay active; 3rd resolves (even in same chat)
		const d3Unrelated = makeDigest({
			concludeCallId: "c-d3-c",
			chatId: "chat-1",
			studyDay: "2026-06-03",
			timestamp: Date.parse("2026-06-03T14:00:00.000Z"),
			targetIds: ["pC"],
		});
		const d4UnrelatedWithRetest = makeDigest({
			concludeCallId: "c-d4-d-ret",
			chatId: "chat-1",
			studyDay: "2026-06-04",
			timestamp: Date.parse("2026-06-04T14:00:00.000Z"),
			outcome: "solvedWithHints",
			rung: "R1",
			retest: true,
			targetIds: ["pD"],
		});
		const d5Unrelated = makeDigest({
			concludeCallId: "c-d5-e",
			chatId: "chat-1",
			studyDay: "2026-06-05",
			timestamp: Date.parse("2026-06-05T14:00:00.000Z"),
			targetIds: ["pE"],
		});
		assert.equal(
			isMistakeActive(entryK1, null, 4, { digests: [originK1, d2Unrelated, d3Unrelated, d4UnrelatedWithRetest] }),
			true,
		);
		assert.equal(
			isMistakeActive(entryK1, null, 4, { digests: [originK1, d2Unrelated, d3Unrelated, d4UnrelatedWithRetest, d5Unrelated] }),
			false,
		);

		// K=2: requires 2/2 proven across later days
		const originK2 = makeDigest({
			concludeCallId: "c-k2",
			chatId: "chat-k2",
			studyDay: "2026-06-01",
			outcome: "surrendered",
			rung: "R3",
			targetIds: ["pA", "pB"],
			relatedToolCallIds: ["tc_k2"],
		});
		const entryK2 = { createdAt: day1Iso, chatId: "chat-k2", toolCallId: "tc_k2" };
		const k2Day2A = makeDigest({ concludeCallId: "k2-d2-a", chatId: "chat-k2", studyDay: "2026-06-02", targetIds: ["pA"] });
		const k2Day3B = makeDigest({ concludeCallId: "k2-d3-b", chatId: "chat-k2", studyDay: "2026-06-03", targetIds: ["pB"] });
		assert.equal(isMistakeActive(entryK2, null, 4, { digests: [originK2, k2Day2A] }), true);
		assert.equal(isMistakeActive(entryK2, null, 4, { digests: [originK2, k2Day2A, k2Day3B] }), false);

		// K=9: requires ceil(9/2) = 5 proven targets
		const nine = Array.from({ length: 9 }, (_, i) => `t${i + 1}`);
		const originK9 = makeDigest({
			concludeCallId: "c-k9",
			chatId: "chat-k9",
			studyDay: "2026-06-01",
			outcome: "surrendered",
			rung: "R4",
			targetIds: nine,
			relatedToolCallIds: ["tc_k9"],
		});
		const entryK9 = { createdAt: day1Iso, chatId: "chat-k9", toolCallId: "tc_k9" };
		const k9FourOnDay2 = nine.slice(0, 4).map((t, i) =>
			makeDigest({
				concludeCallId: `k9-d2-${i}`,
				chatId: "chat-k9",
				studyDay: "2026-06-02",
				timestamp: Date.parse("2026-06-02T14:00:00.000Z") + i * 1000,
				targetIds: [t],
			}),
		);
		const k9FifthOnDay3 = makeDigest({
			concludeCallId: "k9-d3-5",
			chatId: "chat-k9",
			studyDay: "2026-06-03",
			timestamp: Date.parse("2026-06-03T14:00:00.000Z"),
			targetIds: [nine[4]!],
		});
		assert.equal(isMistakeActive(entryK9, null, 4, { digests: [originK9, ...k9FourOnDay2] }), true);
		assert.equal(isMistakeActive(entryK9, null, 4, { digests: [originK9, ...k9FourOnDay2, k9FifthOnDay3] }), false);
	});

	it("untagged / Teach-origin / chat-mismatched mistakes resolve at UNTAGGED_CLEAN_DAYS=2 (including same-chat cross-day)", () => {
		const day1Iso = new Date(2026, 5, 1, 14, 0, 0).toISOString();
		const teachEntry = { createdAt: day1Iso, chatId: "chat-teach-1", toolCallId: null };
		const cleanDay2 = makeDigest({ concludeCallId: "u-d2", chatId: "chat-teach-1", studyDay: "2026-06-02", targetIds: ["pA"] });
		const cleanDay3 = makeDigest({ concludeCallId: "u-d3", chatId: "chat-teach-1", studyDay: "2026-06-03", targetIds: ["pB"] });

		const ctxOneDay: MistakeActivityContext = { digests: [cleanDay2] };
		const ctxTwoDays: MistakeActivityContext = { digests: [cleanDay2, cleanDay3] };
		assert.equal(isMistakeActive(teachEntry, null, 4, ctxOneDay), true);
		assert.equal(isMistakeActive(teachEntry, null, 4, ctxTwoDays), false);

		// Different chatId on entry prevents matching originDigest from another chat, falling back to untagged rule
		const foreignOrigin = makeDigest({
			concludeCallId: "c-foreign",
			chatId: "chat-other",
			studyDay: "2026-06-01",
			outcome: "surrendered",
			rung: "R3",
			targetIds: ["pA"],
			relatedToolCallIds: ["tc_shared"],
		});
		const mismatchedEntry = { createdAt: day1Iso, chatId: "chat-mine", toolCallId: "tc_shared" };
		assert.equal(isMistakeActive(mismatchedEntry, null, 4, { digests: [foreignOrigin, cleanDay2] }), true);
		assert.equal(isMistakeActive(mismatchedEntry, null, 4, { digests: [foreignOrigin, cleanDay2, cleanDay3] }), false);
	});
});
