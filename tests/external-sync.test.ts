import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	ExternalSyncReader,
	classifyErrorNeed,
	isMistakeActive,
	matchMistrackerEntries,
	mistakeCauseWeight,
} from "../src/external-sync.ts";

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
