import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
	ChatListItem,
	GraphSnapshot,
	PluginBackendContext,
	PluginFrontendContext,
	PluginInstructions,
	PluginManifest,
	PluginTools,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import {
	computeDefaultBufferDays,
	bindAdaptiveBufferDaysInputs,
} from "../src/planner.ts";
import {
	MAX_LAUNCH_SAMPLE_CHARS,
	MAX_LAUNCH_SAMPLES,
	QuestionBankStore,
	formatExamReferenceSamplesBlock,
	formatExamReferenceSamplesWithIds,
	selectRotatedReferenceSamples,
	validateQuestionBankBackupPayload,
	validateQuestionImageRef,
	validateQuestionItem,
} from "../src/question-bank.ts";
import { renderQuestionBankPanel } from "../src/question-bank-view.ts";
import { QuestionUsageStore } from "../src/question-usage.ts";
import {
	MAX_QUESTION_USAGE_BYTES,
	MAX_STYLE_PROFILE_LEN,
	QUESTION_BANK_BACKUP_FORMAT,
	type ExamQuestionItem,
	type GetQuestionBankResult,
	type PlannerSnapshot,
	type PrepareSmartPracticeLaunchResult,
	type QuestionUsageEntry,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "exam-planner-p1b-"): string {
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

function createHarness(dataDirectory: string) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const instructions: PluginInstructions[] = [];
	const toolFactories: PluginTools[] = [];
	const abortController = new AbortController();

	const graph: GraphSnapshot = {
		nodes: [],
		propositions: [],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [],
		sessions: {},
		fileSources: {},
		nodeSessions: {},
		clusters: [],
	};
	const sessions: ChatListItem[] = [];
	const manifest: PluginManifest = {
		apiVersion: 1,
		id: "exam-planner",
		name: "Vizsgatervező",
		version: "4.0.0",
		minAppVersion: "0.7.0",
		main: "main.js",
		backend: "backend.cjs",
		styles: "styles.css",
	};

	const ctx = {
		manifest,
		directory: dataDirectory,
		dataDirectory,
		signal: abortController.signal,
		cleanup: () => undefined,
		learning: {
			directory: dataDirectory,
			listSessions: () => sessions,
			getSession: () => null,
			graph: () => graph,
			readGraphFile: () => {
				throw new Error("unused");
			},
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
		registerInstructions(contrib: PluginInstructions) {
			instructions.push(contrib);
			return () => {
				const idx = instructions.indexOf(contrib);
				if (idx >= 0) instructions.splice(idx, 1);
			};
		},
		registerTools(contrib: PluginTools) {
			toolFactories.push(contrib);
			return () => {
				const idx = toolFactories.indexOf(contrib);
				if (idx >= 0) toolFactories.splice(idx, 1);
			};
		},
		handle(name: string, fn: (input: unknown) => unknown | Promise<unknown>) {
			handlers.set(name, fn);
			return () => handlers.delete(name);
		},
		events: {
			emit: () => undefined,
			on: () => () => undefined,
		},
	} as unknown as PluginBackendContext;

	return {
		ctx,
		instructions,
		toolFactories,
		call: async <T = PlannerSnapshot>(name: string, input: unknown): Promise<T> => {
			const fn = handlers.get(name);
			if (!fn) throw new Error(`Missing handler: ${name}`);
			return (await fn(input)) as T;
		},
	};
}

describe("Phase 1B.1: MAX_STYLE_PROFILE_LEN = 1000, 0 silent 300 truncation, <=1000 warning-free load", () => {
	it("MAX_STYLE_PROFILE_LEN === 1000 és formatExamReferenceSamplesBlock nem vág 300-nál vagy 800-nál", () => {
		assert.equal(MAX_STYLE_PROFILE_LEN, 1000);
		const longProfile = `${"A".repeat(940)}_PROFILE_END_956`;
		assert.ok(longProfile.length > 800 && longProfile.length <= 1000);

		const block = formatExamReferenceSamplesBlock([], longProfile);
		assert.ok(block !== null);
		assert.ok(block.includes("_PROFILE_END_956"), "A teljes <=1000 karakteres styleProfile bekerül a promptba!");
	});

	it("QuestionBankStore.load() figyelmeztetés és csonkolás nélkül betölti a 801..1000 karakteres styleProfile-t, de >1000 továbbra is hiba", () => {
		const dir = makeTempDir();
		const qbankPath = path.join(dir, "question-bank.json");
		const profile836 = `${"S".repeat(820)}_PROFILE_TAIL_16`;
		assert.equal(profile836.length, 836);
		const profile1000 = `${"P".repeat(984)}_EXACT_1000_END!`;
		assert.equal(profile1000.length, 1000);

		const rawValid = JSON.stringify({
			version: 1,
			revision: 3,
			questions: [
				{
					id: "q_leg_1",
					containerId: "c1",
					targetKey: "topic:t1",
					text: "Legacy vizsgakérdés",
					questionType: "definíció",
					difficulty: "medium",
					sourceName: "v4.0",
					createdAt: "2026-06-01T00:00:00.000Z",
				},
			],
			styleProfileByContainer: { c1: profile836, c2: profile1000 },
		});
		fs.writeFileSync(qbankPath, rawValid, "utf8");

		const store = new QuestionBankStore(dir);
		const loaded = store.load();
		assert.equal(loaded.state.questions.length, 1);
		assert.equal(loaded.state.styleProfileByContainer.c1, profile836);
		assert.equal(loaded.state.styleProfileByContainer.c2, profile1000);
		assert.equal(loaded.recoveryWarning, null, "801..1000 styleProfile esetén 0 recoveryWarning és 0 csonkolás!");

		// 0 corrupt fájl és az eredeti fájl érintetlen
		const files = fs.readdirSync(dir);
		assert.equal(
			files.some((f) => f.includes("corrupt")),
			false,
			"<=1000 styleProfile NEM mozgathatja corrupt-ba a fájlt!",
		);
		assert.equal(fs.readFileSync(qbankPath, "utf8"), rawValid);

		// > 1000 karakter továbbra is validációs hiba -> corrupt recovery
		const dirOver = makeTempDir();
		fs.writeFileSync(
			path.join(dirOver, "question-bank.json"),
			JSON.stringify({
				version: 1,
				revision: 1,
				questions: [],
				styleProfileByContainer: { c1: "Z".repeat(1001) },
			}),
			"utf8",
		);
		const overLoaded = new QuestionBankStore(dirOver).load();
		assert.ok(overLoaded.recoveryWarning !== null);
		assert.equal(
			fs.readdirSync(dirOver).some((f) => f.includes("corrupt")),
			true,
			">1000 karakter továbbra is corrupt hibának minősül!",
		);
	});

	it("validateQuestionBankBackupPayload elfogadja a 801..1000-et csonkolás nélkül, elutasítja >1000-et és nem-stringet", () => {
		const backup850 = JSON.stringify({
			format: QUESTION_BANK_BACKUP_FORMAT,
			version: 1,
			questions: [],
			styleProfileByContainer: { c1: "P".repeat(850) },
		});
		const parsed = validateQuestionBankBackupPayload(backup850);
		assert.equal(parsed.styleProfileByContainer.c1?.length, 850);
		assert.equal(parsed.recoveryWarning, null);

		const backup1001 = JSON.stringify({
			format: QUESTION_BANK_BACKUP_FORMAT,
			version: 1,
			questions: [],
			styleProfileByContainer: { c1: "P".repeat(1001) },
		});
		assert.throws(() => validateQuestionBankBackupPayload(backup1001), /1000|profil/i);

		const backupNum = JSON.stringify({
			format: QUESTION_BANK_BACKUP_FORMAT,
			version: 1,
			questions: [],
			styleProfileByContainer: { c1: 42 },
		});
		assert.throws(() => validateQuestionBankBackupPayload(backupNum), /profil|string/i);
	});

	it("backend save-exam-questions 1000-re clampel és update-style-profile szerkeszt/validál", async () => {
		const dir = makeTempDir();
		const h = createHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const c = await h.call("save-course", {
				name: "Fizika II.",
				color: "#3b82f6",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const cid = c.state.courses[0]!.id;

			await h.call("save-exam-questions", {
				containerId: cid,
				items: [{ text: "Mi a Huygens–Fresnel-elv?", targetKey: null, questionType: "definíció", difficulty: "easy" }],
				styleProfile: "K".repeat(1150),
				todayIso: "2026-06-01",
			});
			const qb1 = await h.call<GetQuestionBankResult>("get-question-bank", { containerId: cid });
			assert.equal(qb1.styleProfile.length, 1000, "save-exam-questions 1000-nél vág!");

			await h.call("update-style-profile", {
				containerId: cid,
				styleProfile: "Rövid tesztkérdések + 2 ábraelemzés.",
				todayIso: "2026-06-01",
			});
			const qb2 = await h.call<GetQuestionBankResult>("get-question-bank", { containerId: cid });
			assert.equal(qb2.styleProfile, "Rövid tesztkérdések + 2 ábraelemzés.");

			await assert.rejects(
				() =>
					h.call("update-style-profile", {
						containerId: cid,
						styleProfile: "Q".repeat(1001),
						todayIso: "2026-06-01",
					}),
				/1000/i,
			);
		} finally {
			dispose?.();
		}
	});
});

describe("Phase 1B.2: Determinisztikus LRU + típus-stratified 25-kérdéses rotáció és question-usage.json izoláció", () => {
	it("selectRotatedReferenceSamples determinisztikus sorrendet (servedCount -> lastServedAt -> id) és típus-diverzitást tart", () => {
		assert.equal(MAX_LAUNCH_SAMPLES, 4);
		const questions: ExamQuestionItem[] = [
			{ id: "q01", containerId: "c1", targetKey: "topic:t1", text: "D1", questionType: "definíció", difficulty: "easy", sourceName: null, createdAt: "2026-06-01T00:00:00.000Z" },
			{ id: "q02", containerId: "c1", targetKey: "topic:t1", text: "D2", questionType: "definíció", difficulty: "easy", sourceName: null, createdAt: "2026-06-01T00:00:00.000Z" },
			{ id: "q03", containerId: "c1", targetKey: "topic:t1", text: "D3", questionType: "definíció", difficulty: "easy", sourceName: null, createdAt: "2026-06-01T00:00:00.000Z" },
			{ id: "q04", containerId: "c1", targetKey: "topic:t1", text: "S1", questionType: "számítás", difficulty: "medium", sourceName: null, createdAt: "2026-06-01T00:00:00.000Z" },
			{ id: "q05", containerId: "c1", targetKey: "topic:t1", text: "B1", questionType: "bizonyítás", difficulty: "hard", sourceName: null, createdAt: "2026-06-01T00:00:00.000Z" },
		];

		// Pass 1: 3 különböző típusból 1-1 (q01, q04, q05), Pass 2: kiegészítés 4-re (q02)
		const first = selectRotatedReferenceSamples(questions, {}, 4);
		assert.deepEqual(
			first.map((q) => q.id),
			["q01", "q04", "q05", "q02"],
		);

		// Ha q01..q05 mind servedCount=1, akkor a legrégebbi lastServedAt kerül előre (LRU)
		const lru = selectRotatedReferenceSamples(
			questions,
			{
				q01: { servedCount: 1, lastServedAt: "2026-06-01T10:05:00.000Z" },
				q02: { servedCount: 1, lastServedAt: "2026-06-01T10:01:00.000Z" },
				q03: { servedCount: 1, lastServedAt: "2026-06-01T10:04:00.000Z" },
				q04: { servedCount: 1, lastServedAt: "2026-06-01T10:02:00.000Z" },
				q05: { servedCount: 1, lastServedAt: "2026-06-01T10:03:00.000Z" },
			},
			4,
		);
		assert.deepEqual(
			lru.map((q) => q.id),
			["q02", "q04", "q05", "q03"],
		);
	});

	it("25 kérdés 3 egymást követő prepare-smart-practice-launch híváson 0 átfedéssel rotál, típus-diverz, és csak question-usage.json változik", async () => {
		const dir = makeTempDir();
		const h = createHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const c = await h.call("save-course", {
				name: "Algoritmuselmélet",
				color: "#10b981",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			const t = await h.call("save-topic", {
				courseId,
				title: "Gráfalgoritmusok és legrövidebb utak",
				status: "in_progress",
				confidence: 3,
				notes: "",
				todayIso: "2026-06-01",
			});
			const topicId = t.state.topics[0]!.id;
			const targetKey = `topic:${topicId}`;

			const types = ["definíció", "számítás", "bizonyítás", "elemzés"];
			const items = Array.from({ length: 25 }, (_, i) => ({
				text: `QMARK_${String(i + 1).padStart(2, "0")} valódi vizsgakérdés (${types[i % types.length]})`,
				targetKey,
				questionType: types[i % types.length]!,
				difficulty: "medium" as const,
			}));
			const afterSave = await h.call("save-exam-questions", {
				containerId: courseId,
				items,
				todayIso: "2026-06-01",
			});
			const stateRevBefore = afterSave.state.revision;
			const qbankBeforeRaw = fs.readFileSync(path.join(dir, "question-bank.json"), "utf8");

			const seenMarkers = new Set<string>();
			for (let launch = 0; launch < 3; launch += 1) {
				const prep = await h.call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
					target: { kind: "topic", topicId },
					sessionKind: "practice",
					todayIso: "2026-06-01",
				});
				const matches = [...prep.prompt.matchAll(/QMARK_(\d{2})/g)].map((m) => m[0]);
				assert.equal(matches.length, 4, `Launch #${launch + 1} pontosan 4 mintakérdést tartalmazzon!`);
				for (const mk of matches) {
					assert.equal(seenMarkers.has(mk), false, `Launch #${launch + 1} ismételte a(z) ${mk} kérdést!`);
					seenMarkers.add(mk);
				}
				// Mind a 4 típus szerepeljen az adott launchban
				for (const ty of types) {
					assert.ok(prep.prompt.includes(`[${ty},`), `Launch #${launch + 1} tartalmazza a(z) ${ty} típust!`);
				}
			}
			assert.equal(seenMarkers.size, 12, "3 launch alatt 12 különböző kérdés került kiválasztásra!");

			// question-usage.json atomikusan létrejött 12 bejegyzéssel
			const usageStore = new QuestionUsageStore(dir);
			const usage = usageStore.load();
			assert.equal(usage.version, 1);
			assert.equal(Object.keys(usage.entries).length, 12);
			for (const entry of Object.values(usage.entries)) {
				assert.equal(entry.servedCount, 1);
				assert.ok(typeof entry.lastServedAt === "string" && entry.lastServedAt.length >= 10);
			}

			// exam-planner.json és question-bank.json nem módosult / nem ugrott a revision
			const afterLaunchSnap = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(afterLaunchSnap.state.revision, stateRevBefore);
			assert.equal(fs.readFileSync(path.join(dir, "question-bank.json"), "utf8"), qbankBeforeRaw);
		} finally {
			dispose?.();
		}
	});
});

describe("Phase 1B.3 & 1B.4: exam_planner_sample_questions tool és imageRef traversal védelem", () => {
	it("validateQuestionImageRef engedélyezi az érvényes relatív képeket és elutasít minden traversal/tiltott formátumot", () => {
		assert.equal(validateQuestionImageRef(undefined), undefined);
		assert.equal(validateQuestionImageRef(null), undefined);
		assert.equal(validateQuestionImageRef(""), undefined);
		assert.equal(validateQuestionImageRef("diagram.png"), "diagram.png");
		assert.equal(validateQuestionImageRef("optika/interferencia_01.JPEG"), "optika/interferencia_01.JPEG");
		assert.equal(validateQuestionImageRef("ch-2/fig.01.webp"), "ch-2/fig.01.webp");
		assert.equal(validateQuestionImageRef("a/b/c.gif"), "a/b/c.gif");

		const badRefs = [
			"../auth.json",
			"../secret.png",
			"a/../b.png",
			"a/./b.png",
			"./a.png",
			"a..b/c.png",
			"/etc/passwd.png",
			"a/b.png/",
			"a//b.png",
			"a\\b.png",
			"C:/Windows/a.png",
			"file://a.png",
			"a\0.png",
			"script.svg",
			"page.html",
			"doc.pdf",
			".png",
			"noext",
			"has space.png",
			"a?x=1.png",
			`${"a".repeat(253)}.png`,
		];
		for (const bad of badRefs) {
			assert.throws(() => validateQuestionImageRef(bad), `El kellett volna utasítani: ${JSON.stringify(bad)}`);
		}

		// validateQuestionItem és backup round-trip megőrzi az imageRef-et
		const item = validateQuestionItem({
			id: "q_img",
			containerId: "c1",
			targetKey: "topic:t1",
			text: "Azonosítsa az ábrán jelölt fázisgörbét!",
			questionType: "ábraelemzés",
			difficulty: "medium",
			sourceName: null,
			imageRef: "optika/spektrum.png",
			createdAt: "2026-06-01T00:00:00.000Z",
		});
		assert.equal(item.imageRef, "optika/spektrum.png");

		const badBackup = JSON.stringify({
			format: QUESTION_BANK_BACKUP_FORMAT,
			version: 1,
			questions: [{ ...item, imageRef: "../escape.png" }],
			styleProfileByContainer: {},
		});
		assert.throws(() => validateQuestionBankBackupPayload(badBackup));
	});

	it("exam_planner_sample_questions csak practice és teacher ágenseknél érhető el, szűr, rotál, showImageUri-t ad és frissíti a használatot", async () => {
		const dir = makeTempDir();
		const h = createHarness(dir);
		const dispose = activate(h.ctx);
		try {
			const c = await h.call("save-course", {
				name: "Optika",
				color: "#3b82f6",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			const t = await h.call("save-topic", {
				courseId,
				title: "Hullámoptika",
				status: "in_progress",
				confidence: 2,
				notes: "",
				todayIso: "2026-06-01",
			});
			const topicId = t.state.topics[0]!.id;
			const targetKey = `topic:${topicId}`;

			await h.call("save-exam-questions", {
				containerId: courseId,
				items: [
					{
						text: "Mit mutat az interferencia-ábra?",
						targetKey,
						questionType: "ábraelemzés",
						difficulty: "hard",
						imageRef: "optika/diffrakcio.png",
					},
					{
						text: "Sorolja fel a koherencia feltételeit!",
						targetKey,
						questionType: "definíció",
						difficulty: "easy",
					},
					{
						text: "Hasonlítsa össze a Fresnel- és Fraunhofer-diffrakciót!",
						targetKey,
						questionType: "elemzés",
						difficulty: "medium",
					},
				],
				todayIso: "2026-06-01",
			});

			// Prober nem kapja, practice és teacher igen
			const proberTools = h.toolFactories[0]!.create({ chatId: "c-1", agent: "prober", sessionKindId: "teach" });
			assert.equal(proberTools.some((tl) => tl.name === "exam_planner_sample_questions"), false);

			const practiceTools = h.toolFactories[0]!.create({ chatId: "c-1", agent: "practice", sessionKindId: "practice" });
			const sampleTool = practiceTools.find((tl) => tl.name === "exam_planner_sample_questions");
			assert.ok(sampleTool, "practice ágens kapja az exam_planner_sample_questions eszközt");

			const teacherTools = h.toolFactories[0]!.create({ chatId: "c-1", agent: "teacher", sessionKindId: "teach" });
			assert.ok(
				teacherTools.some((tl) => tl.name === "exam_planner_sample_questions"),
				"teacher ágens kapja az exam_planner_sample_questions eszközt",
			);

			// Instrukciók tartalmazzák a tool + show_image említését
			assert.match(h.instructions[0]!.text, /exam_planner_sample_questions/);
			assert.match(h.instructions[0]!.text, /show_image/);

			// Szűrés questionType-ra + showImageUri ellenőrzés
			const resImg = await sampleTool.execute(
				"tc-sample-1",
				{ targetKey, count: 2, questionType: "ábraelemzés" },
				new AbortController().signal,
			);
			const textImg = (resImg.content.find((p: { type: string }) => p.type === "text") as { text: string }).text;
			const parsedImg = JSON.parse(textImg) as {
				questions: Array<{ id: string; type: string; prompt: string; imageRef?: string; showImageUri?: string }>;
			};
			assert.equal(parsedImg.questions.length, 1);
			assert.equal(parsedImg.questions[0]!.imageRef, "optika/diffrakcio.png");
			assert.equal(
				parsedImg.questions[0]!.showImageUri,
				"plugin-asset://exam-planner/assets/optika/diffrakcio.png",
			);

			// excludeIds kizárja a már visszaadott ID-t
			const excludedId = parsedImg.questions[0]!.id;
			const resNext = await sampleTool.execute(
				"tc-sample-2",
				{ targetKey, count: 5, excludeIds: [excludedId] },
				new AbortController().signal,
			);
			const textNext = (resNext.content.find((p: { type: string }) => p.type === "text") as { text: string }).text;
			const parsedNext = JSON.parse(textNext) as {
				questions: Array<{ id: string; imageRef?: string; showImageUri?: string }>;
			};
			assert.equal(parsedNext.questions.length, 2);
			assert.equal(parsedNext.questions.some((q) => q.id === excludedId), false);
			assert.equal("showImageUri" in parsedNext.questions[0]!, false);

			// question-usage.json frissült
			const usage = new QuestionUsageStore(dir).load();
			assert.equal(usage.entries[excludedId]?.servedCount, 1);
			assert.equal(Object.keys(usage.entries).length, 3);
		} finally {
			dispose?.();
		}
	});
});

describe("Phase 1B.5: Adaptív bufferDays default (helper + backend create vs update + UI állapotgép)", () => {
	it("computeDefaultBufferDays pontos értéktábla", () => {
		assert.equal(computeDefaultBufferDays(-5), 0);
		assert.equal(computeDefaultBufferDays(0), 0);
		assert.equal(computeDefaultBufferDays(1), 0);
		assert.equal(computeDefaultBufferDays(3), 0);
		assert.equal(computeDefaultBufferDays(4), 1);
		assert.equal(computeDefaultBufferDays(7), 1);
		assert.equal(computeDefaultBufferDays(8), 2);
		assert.equal(computeDefaultBufferDays(11), 2);
		assert.equal(computeDefaultBufferDays(12), 3);
		assert.equal(computeDefaultBufferDays(40), 3);
	});

	it("backend save-course: létrehozáskor adaptív bufferDays, frissítéskor undefined esetén megőrzi prev.bufferDays-t", async () => {
		const dir = makeTempDir();
		const h = createHarness(dir);
		const dispose = activate(h.ctx);
		try {
			// 2 nap múlva lévő vizsga -> bufferDays = 0
			const c2 = await h.call("save-course", {
				name: "Sürgős",
				color: "#ef4444",
				examDate: "2026-06-03",
				todayIso: "2026-06-01",
			});
			assert.equal(c2.state.courses[0]!.bufferDays, 0);

			// 6 nap múlva -> bufferDays = 1
			const c6 = await h.call("save-course", {
				name: "Közeli",
				color: "#f59e0b",
				examDate: "2026-06-07",
				todayIso: "2026-06-01",
			});
			const course6 = c6.state.courses.find((x) => x.name === "Közeli")!;
			assert.equal(course6.bufferDays, 1);

			// Explicit bufferDays = 7 létrehozás, majd update bufferDays nélkül (examDate 2 napra tolva) -> megőrzi a 7-et!
			const cCustom = await h.call("save-course", {
				name: "Egyedi puffer",
				color: "#3b82f6",
				examDate: "2026-06-25",
				bufferDays: 7,
				todayIso: "2026-06-01",
			});
			const customId = cCustom.state.courses.find((x) => x.name === "Egyedi puffer")!.id;
			const afterUpdate = await h.call("save-course", {
				id: customId,
				name: "Egyedi puffer frissítve",
				color: "#3b82f6",
				examDate: "2026-06-03",
				todayIso: "2026-06-01",
			});
			const updated = afterUpdate.state.courses.find((x) => x.id === customId)!;
			assert.equal(updated.bufferDays, 7, "Update-nél input.bufferDays === undefined esetén prev.bufferDays megmarad!");
		} finally {
			dispose?.();
		}
	});

	it("UI bindAdaptiveBufferDaysInputs: új kurzusnál követi a dátumot kézi szerkesztésig; szerkesztésnél megőrzi a mentett értéket", () => {
		function makeStubInput(initialValue: string) {
			const listeners = new Map<string, Array<() => void>>();
			return {
				value: initialValue,
				addEventListener(type: string, fn: () => void) {
					const list = listeners.get(type) ?? [];
					list.push(fn);
					listeners.set(type, list);
				},
				emit(type: string) {
					for (const fn of listeners.get(type) ?? []) fn();
				},
			};
		}

		// 1. Új kurzus: 20 nap -> 3; 6 nap -> 1; 2 nap -> 0; kézi szerkesztés -> 5; újabb dátumváltás -> marad 5
		const dateIn = makeStubInput("2026-06-21");
		const bufIn = makeStubInput("");
		const ac = new AbortController();
		bindAdaptiveBufferDaysInputs(dateIn, bufIn, { todayIso: "2026-06-01", signal: ac.signal });
		assert.equal(bufIn.value, "3");

		dateIn.value = "2026-06-07";
		dateIn.emit("change");
		assert.equal(bufIn.value, "1");

		dateIn.value = "2026-06-03";
		dateIn.emit("input");
		assert.equal(bufIn.value, "0");

		// Kézi átírás
		bufIn.value = "5";
		bufIn.emit("input");
		dateIn.value = "2026-06-25";
		dateIn.emit("change");
		assert.equal(bufIn.value, "5", "Kézi módosítás után a dátumváltás nem írhatja felül a puffert!");

		// 2. Meglévő kurzus szerkesztése: editingBufferDays = 6 -> marad 6 dátumváltás után is
		const dateEdit = makeStubInput("2026-06-21");
		const bufEdit = makeStubInput("");
		bindAdaptiveBufferDaysInputs(dateEdit, bufEdit, {
			todayIso: "2026-06-01",
			editingBufferDays: 6,
			signal: ac.signal,
		});
		assert.equal(bufEdit.value, "6");
		dateEdit.value = "2026-06-03";
		dateEdit.emit("change");
		assert.equal(bufEdit.value, "6");

		// 3. W3: bufferInput 'change' esemény is kézire állítja a zászlót (input esemény nélkül is)
		const dateChg = makeStubInput("2026-06-21");
		const bufChg = makeStubInput("");
		bindAdaptiveBufferDaysInputs(dateChg, bufChg, { todayIso: "2026-06-01", signal: ac.signal });
		assert.equal(bufChg.value, "3");
		bufChg.value = "4";
		bufChg.emit("change");
		dateChg.value = "2026-06-03";
		dateChg.emit("change");
		assert.equal(bufChg.value, "4", "bufferInput change esemény után sem írhatja felül a dátumváltás!");
	});
});

describe("Phase 1B Reviewer Fixes: BLOCKER-1 UI button recovery, BLOCKER-2 prototype-pollution/corrupt/symlink, W2 eviction, property test", () => {
	it("BLOCKER-1: renderQuestionBankPanel styleProfile Mentés gomb nem ragad disabled/'Mentés...' állapotban hiba vagy siker után sem", async () => {
		class FakeElement {
			tagName: string;
			className = "";
			textContent = "";
			title = "";
			value = "";
			hidden = false;
			checked = false;
			children: FakeElement[] = [];
			attrs = new Map<string, string>();
			listeners = new Map<string, Array<() => void>>();

			constructor(tag: string) {
				this.tagName = tag.toUpperCase();
			}
			setAttribute(k: string, v: string) {
				this.attrs.set(k, v);
			}
			appendChild(child: FakeElement) {
				this.children.push(child);
				return child;
			}
			append(...nodes: FakeElement[]) {
				for (const n of nodes) this.children.push(n);
			}
			replaceChildren(...nodes: FakeElement[]) {
				this.children = [...nodes];
			}
			addEventListener(type: string, fn: () => void) {
				const list = this.listeners.get(type) ?? [];
				list.push(fn);
				this.listeners.set(type, list);
			}
		}

		const prevDocument = (globalThis as { document?: unknown }).document;
		(globalThis as { document: unknown }).document = {
			createElement: (tag: string) => new FakeElement(tag),
			createTextNode: (text: string) => ({ textContent: text }),
		};

		type MountedBtn = {
			label: string;
			disabled: boolean;
			onClick: () => void | Promise<void>;
			disposed: boolean;
		};
		const mountedBtns: MountedBtn[] = [];
		let failNextUpdate = true;
		let savedProfile = "Kezdeti profil";

		const ac = new AbortController();
		try {
			const fakeCtx = {
				call: async (name: string, input: { styleProfile?: string }) => {
					if (name === "get-question-bank") {
						return { containerId: "c1", questions: [], styleProfile: savedProfile };
					}
					if (name === "update-style-profile") {
						if (failNextUpdate) {
							throw new Error("Szimulált mentési hiba");
						}
						savedProfile = input.styleProfile ?? "";
						return {} as PlannerSnapshot;
					}
					throw new Error(`Unexpected RPC: ${name}`);
				},
				ui: {
					mountButton(
						_slot: unknown,
						opts: { label: string; disabled?: boolean; onClick: () => void | Promise<void> },
						mountOpts?: { signal?: AbortSignal },
					) {
						const rec: MountedBtn = {
							label: opts.label,
							disabled: Boolean(opts.disabled),
							onClick: opts.onClick,
							disposed: false,
						};
						mountedBtns.push(rec);
						mountOpts?.signal?.addEventListener("abort", () => {
							rec.disposed = true;
						});
						return {
							update(patch: { label?: string; disabled?: boolean }) {
								if (patch.label !== undefined) rec.label = patch.label;
								if (patch.disabled !== undefined) rec.disabled = patch.disabled;
							},
							dispose() {
								rec.disposed = true;
							},
						};
					},
					openDialog() {
						return { dispose() {} };
					},
				},
				documents: {
					toMarkdown: async () => ({ markdown: "" }),
				},
			} as unknown as PluginFrontendContext;

			renderQuestionBankPanel(fakeCtx, "c1", "Fizika", [], ac.signal, {
				onSnapshotUpdated: () => undefined,
				onError: () => undefined,
			});

			// Várjuk meg a kezdeti async loadQuestions() lefutását
			await new Promise((r) => setTimeout(r, 15));

			const findActiveSaveBtn = () =>
				[...mountedBtns]
					.reverse()
					.find((b) => !b.disposed && (b.label === "Mentés" || b.label === "Mentés..."));

			const btnBefore = findActiveSaveBtn();
			assert.ok(btnBefore, "Mentés gomb létezik betöltés után");
			assert.equal(btnBefore.label, "Mentés");
			assert.equal(btnBefore.disabled, false);

			// 1. Hibaág: update-style-profile elutasít -> az aktív újrarenderelt gomb NEM ragadhat disabled/'Mentés...' állapotban!
			await btnBefore.onClick();
			const btnAfterFail = findActiveSaveBtn();
			assert.ok(btnAfterFail, "Aktív Mentés gomb létezik hiba után");
			assert.equal(btnAfterFail.label, "Mentés", "Hiba után a felirat vissza kell álljon 'Mentés'-re!");
			assert.equal(btnAfterFail.disabled, false, "Hiba után a gomb nem maradhat disabled!");

			// 2. Sikerág: update-style-profile sikerül -> loadQuestions() után az aktív gomb is 'Mentés', disabled: false!
			failNextUpdate = false;
			await btnAfterFail.onClick();
			const btnAfterOk = findActiveSaveBtn();
			assert.ok(btnAfterOk, "Aktív Mentés gomb létezik siker után");
			assert.equal(btnAfterOk.label, "Mentés", "Siker után a felirat 'Mentés' marad!");
			assert.equal(btnAfterOk.disabled, false, "Siker után a gomb nem ragadhat disabled állapotban!");
		} finally {
			ac.abort();
			(globalThis as { document?: unknown }).document = prevDocument;
		}
	});

	it("BLOCKER-2: QuestionUsageStore tiltott kulcsok (__proto__/constructor/prototype), korrupt/oversized/symlink fájl, update-style-profile tiltott containerId és count peremesetek", async () => {
		// 1. Prototype-pollution / tiltott kulcsok recordServed-ben nem omlanak össze és nem írják ki a tiltott kulcsot
		const dir1 = makeTempDir();
		const usageStore = new QuestionUsageStore(dir1);
		const afterRecord = usageStore.recordServed(
			["__proto__", "constructor", "prototype", "q_safe"],
			"2026-06-01T12:00:00.000Z",
		);
		assert.equal(Object.hasOwn(afterRecord.entries, "q_safe"), true);
		assert.equal(Object.hasOwn(afterRecord.entries, "__proto__"), false);
		assert.equal(Object.hasOwn(afterRecord.entries, "constructor"), false);
		assert.equal(Object.hasOwn(afterRecord.entries, "prototype"), false);

		const reloaded = usageStore.load();
		assert.equal(reloaded.entries.q_safe?.servedCount, 1);

		// 2. Symlink / junction elutasítás: mind symlinked dataDirectory, mind symlinked/junction question-usage.json esetén
		const symParent = makeTempDir();
		const realDir = path.join(symParent, "real");
		const linkDir = path.join(symParent, "link");
		fs.mkdirSync(realDir);
		fs.symlinkSync(realDir, linkDir, process.platform === "win32" ? "junction" : "dir");
		assert.throws(() => new QuestionUsageStore(linkDir).load(), /symlink/i);

		const symFileDir = makeTempDir();
		const targetDir = makeTempDir();
		fs.symlinkSync(
			targetDir,
			path.join(symFileDir, "question-usage.json"),
			process.platform === "win32" ? "junction" : "dir",
		);
		assert.throws(() => new QuestionUsageStore(symFileDir).load(), /symlink/i);
		assert.throws(() => new QuestionUsageStore(symFileDir).recordServed(["q_x"]), /symlink/i);

		// 3. Korrupt JSON, oversized (>2MiB), és __proto__-t tartalmazó question-usage.json mellett prepare-smart-practice-launch zöld
		const dir2 = makeTempDir();
		const h = createHarness(dir2);
		const dispose = activate(h.ctx);
		try {
			const c = await h.call("save-course", {
				name: "Analízis",
				color: "#3b82f6",
				examDate: "2026-06-25",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			const t = await h.call("save-topic", {
				courseId,
				title: "Határérték",
				status: "in_progress",
				confidence: 2,
				notes: "",
				todayIso: "2026-06-01",
			});
			const topicId = t.state.topics[0]!.id;
			const targetKey = `topic:${topicId}`;
			await h.call("save-exam-questions", {
				containerId: courseId,
				items: [{ text: "Mi a Cauchy-kritérium?", targetKey, questionType: "definíció", difficulty: "medium" }],
				todayIso: "2026-06-01",
			});

			const usagePath = path.join(dir2, "question-usage.json");
			// 3a. Korrupt JSON
			fs.writeFileSync(usagePath, "{broken-json", "utf8");
			const prep1 = await h.call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId },
				sessionKind: "practice",
				todayIso: "2026-06-01",
			});
			assert.ok(prep1.prompt.includes("Cauchy-kritérium"));

			// 3b. Oversized (> MAX_QUESTION_USAGE_BYTES)
			fs.writeFileSync(usagePath, " ".repeat(MAX_QUESTION_USAGE_BYTES + 64), "utf8");
			const prep2 = await h.call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId },
				sessionKind: "practice",
				todayIso: "2026-06-01",
			});
			assert.ok(prep2.prompt.includes("Cauchy-kritérium"));

			// 3c. __proto__ kulcsot tartalmazó nyers JSON
			fs.writeFileSync(
				usagePath,
				'{"version":1,"entries":{"__proto__":{"servedCount":9,"lastServedAt":"2026-06-01T00:00:00.000Z"}}}',
				"utf8",
			);
			const prep3 = await h.call<PrepareSmartPracticeLaunchResult>("prepare-smart-practice-launch", {
				target: { kind: "topic", topicId },
				sessionKind: "practice",
				todayIso: "2026-06-01",
			});
			assert.ok(prep3.prompt.includes("Cauchy-kritérium"));

			// 4. update-style-profile tiltott containerId elutasítás (__proto__, constructor, prototype)
			for (const badCid of ["__proto__", "constructor", "prototype"]) {
				await assert.rejects(
					() =>
						h.call("update-style-profile", {
							containerId: badCid,
							styleProfile: "Teszt profil",
							todayIso: "2026-06-01",
						}),
					/containerId|érvénytelen|tiltott/i,
				);
			}

			// 5. exam_planner_sample_questions count peremesetek (0, 7, 2.5) elutasítása
			const practiceTools = h.toolFactories[0]!.create({ chatId: "c-edge", agent: "practice", sessionKindId: "practice" });
			const sampleTool = practiceTools.find((tl) => tl.name === "exam_planner_sample_questions")!;
			for (const badCount of [0, 7, 2.5]) {
				await assert.rejects(
					() => sampleTool.execute("tc-bad", { targetKey, count: badCount }, new AbortController().signal),
					/count|1 és 6/i,
				);
			}
		} finally {
			dispose?.();
		}
	});

	it("W2: QuestionUsageStore maxEntries túllépésénél a legrégebbi lastServedAt bejegyzést evictálja és a ténylegesen mentett állapotot adja vissza", () => {
		const dir = makeTempDir();
		const store = new QuestionUsageStore(dir, { maxEntries: 3 });
		store.recordServed(["q1"], "2026-06-01T10:00:00.000Z");
		store.recordServed(["q2"], "2026-06-01T11:00:00.000Z");
		store.recordServed(["q3"], "2026-06-01T12:00:00.000Z");

		const afterEvict = store.recordServed(["q4"], "2026-06-01T13:00:00.000Z");
		assert.deepEqual(Object.keys(afterEvict.entries).sort(), ["q2", "q3", "q4"]);
		assert.equal(Object.hasOwn(afterEvict.entries, "q1"), false, "A legrégebbi (q1) bejegyzést evictálni kell!");
		assert.deepEqual(Object.keys(store.load().entries).sort(), ["q2", "q3", "q4"]);
	});

	it("Determinisztikus seed-es property teszt selectRotatedReferenceSamples-re (0 starvation, <=4 minta, <=1600 kar., 0 duplikált ID)", () => {
		// Egyszerű determinisztikus LCG PRNG
		let seed = 0x5eed1b;
		const nextRand = () => {
			seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
			return seed / 0x100000000;
		};

		const typePool = ["definíció", "számítás", "bizonyítás", "elemzés", "ábraelemzés", "összehasonlítás", "alkalmazás"];
		const diffs = ["easy", "medium", "hard"] as const;

		for (let trial = 0; trial < 15; trial += 1) {
			const bankSize = 1 + Math.floor(nextRand() * 35); // 1..35 kérdés
			const typeCount = 1 + Math.floor(nextRand() * typePool.length); // 1..7 típus
			const questions: ExamQuestionItem[] = Array.from({ length: bankSize }, (_, i) => {
				const textLen = 30 + Math.floor(nextRand() * 300);
				return {
					id: `q_${trial}_${String(i).padStart(3, "0")}`,
					containerId: "c1",
					targetKey: "topic:t1",
					text: `T${trial}Q${i} ${"x".repeat(textLen)}`,
					questionType: typePool[Math.floor(nextRand() * typeCount)]!,
					difficulty: diffs[Math.floor(nextRand() * diffs.length)]!,
					sourceName: null,
					createdAt: "2026-06-01T00:00:00.000Z",
				};
			});

			const usage: Record<string, QuestionUsageEntry> = Object.create(null);
			const everServed = new Set<string>();
			const fullCoverageRounds = Math.ceil(bankSize / MAX_LAUNCH_SAMPLES);

			for (let round = 0; round < fullCoverageRounds + 2; round += 1) {
				const picked = selectRotatedReferenceSamples(questions, usage, MAX_LAUNCH_SAMPLES);
				assert.ok(picked.length <= MAX_LAUNCH_SAMPLES);
				assert.equal(picked.length, Math.min(bankSize, MAX_LAUNCH_SAMPLES));

				// 0 duplikált ID egy körön belül
				const roundIds = new Set(picked.map((q) => q.id));
				assert.equal(roundIds.size, picked.length);

				// Formázott mintaszakasz <= 1600 kar.
				const { block } = formatExamReferenceSamplesWithIds(picked, null);
				assert.ok(block !== null);
				const sampleBody = block
					.replace(/^<exam_reference_samples>\n?/, "")
					.replace(/\n?<\/exam_reference_samples>$/, "");
				assert.ok(
					sampleBody.length <= MAX_LAUNCH_SAMPLE_CHARS + MAX_LAUNCH_SAMPLES,
					`Sample blokk (${sampleBody.length}) túllépte az 1600 karakteres korlátot!`,
				);

				const ts = `2026-06-01T10:${String(round).padStart(2, "0")}:00.000Z`;
				for (const q of picked) {
					everServed.add(q.id);
					usage[q.id] = {
						servedCount: (usage[q.id]?.servedCount ?? 0) + 1,
						lastServedAt: ts,
					};
				}

				if (round === fullCoverageRounds - 1) {
					assert.equal(
						everServed.size,
						bankSize,
						`Trial #${trial} (bankSize=${bankSize}): minden kérdésnek sorra kell kerülnie ${fullCoverageRounds} kör alatt!`,
					);
				}
			}
		}
	});
});
