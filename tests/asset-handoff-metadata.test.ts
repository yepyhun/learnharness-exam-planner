import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
	GraphSnapshot,
	PluginBackendContext,
	PluginManifest,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { createZipBuffer } from "../src/bundle-io.ts";
import { buildMarkdownSourceIndex } from "../src/source-index.ts";
import { buildAssetCardMetadata } from "../src/source-store.ts";
import type {
	ExamQuestionItem,
	ReadCourseAssetsBatchResult,
} from "../src/types.ts";
import {
	handoffCourseAssetsToImageOcclusion,
	uploadExamBundleZip,
} from "../src/view.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "exam-planner-asset-meta-"): string {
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

const VALID_PNG_1X1 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
	"base64",
);

function createTestHarness(dataDirectory: string) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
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

	const manifest: PluginManifest = {
		apiVersion: 1,
		id: "exam-planner",
		name: "Vizsgatervező",
		version: "4.2.0",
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
			listSessions: () => [],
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
		registerInstructions: () => () => undefined,
		registerTools: () => () => undefined,
		handle(name: string, handler: (input: unknown) => unknown | Promise<unknown>) {
			handlers.set(name, handler);
			return () => handlers.delete(name);
		},
		events: {
			on: () => () => undefined,
			emit: () => undefined,
		},
	} as unknown as PluginBackendContext;

	const dispose = activate(ctx);
	return {
		dispose,
		async call<T = unknown>(name: string, input?: unknown): Promise<T> {
			const h = handlers.get(name);
			if (!h) throw new Error(`Missing handler: ${name}`);
			return (await h(input)) as T;
		},
	};
}

function makeQuestion(id: string, imageRef: string, text: string): ExamQuestionItem {
	return {
		id,
		containerId: "course_electronics",
		targetKey: "topic:t_1",
		text,
		questionType: "ábraelemzés",
		difficulty: "medium",
		sourceName: "vizsgabank",
		imageRef,
		createdAt: "2026-06-01T10:00:00.000Z",
	};
}

describe("Gazdag ábrakártya-metaadatok (buildAssetCardMetadata, read-course-assets-batch, handoffCourseAssetsToImageOcclusion)", () => {
	it("1. Spoiler-mentes cím fájlnévből + nem beszédes fájlnévnél kérdés ':' előtti fejrésze [Kulcs:...] nélkül", () => {
		const longQ =
			"Kapcsolási rajz elemzése: Melyik szűrőtopológia látható az ábrán, hogyan alakul a vágási frekvencia, és milyen fázistolás lép fel magas frekvencián a kimeneti csomóponton? " +
			"[Kulcs: másodrendű aktív aluláteresztő szűrő, fc = 1/(2*pi*R*C), -180 fok fázistolás]";

		// Beszédes fájlnév -> emberi olvasható fájlnév, <=100 char, 0 spoiler
		const named = buildAssetCardMetadata(
			"course_electronics/FIG01_Circuit_Diagram.png",
			[makeQuestion("q1", "course_electronics/FIG01_Circuit_Diagram.png", longQ)],
			[],
		);
		assert.equal(named.title, "FIG01 Circuit Diagram");
		assert.ok(named.title.length <= 100);
		assert.equal(/\[(?:kulcs|key|válasz|answer)\s*:/i.test(named.title), false);

		// Nem beszédes fájlnév (pl. 01.png) -> 1. kérdés ':' előtti rövid fejrésze spoiler nélkül
		const genericName = buildAssetCardMetadata(
			"course_electronics/01.png",
			[makeQuestion("q2", "course_electronics/01.png", longQ)],
			[],
		);
		assert.equal(genericName.title, "Kapcsolási rajz elemzése");
		assert.ok(genericName.title.length <= 100);
		assert.equal(/\[(?:kulcs|key|válasz|answer)\s*:/i.test(genericName.title), false);

		// Ha a ':' előtti részben vagy az egész kérdésben spoiler van, azt is eltávolítja a címből
		const spoilerInHead = buildAssetCardMetadata(
			"course_electronics/img_04.jpg",
			[
				makeQuestion(
					"q3",
					"course_electronics/img_04.jpg",
					"Hálózati rétegmodell [Answer: OSI 7 réteg]: Sorold fel a csomagkapcsolt rétegeket! [Key: fizikai, adatkapcsolati, hálózati]",
				),
			],
			[],
		);
		assert.equal(spoilerInHead.title, "Hálózati rétegmodell");
		assert.equal(/OSI 7|fizikai|Answer|Key/i.test(spoilerInHead.title), false);
	});

	it("2. Teljes, csonkolatlan kérdés + [Kulcs:...]/[Key:...]/[Válasz:...] kinyerése több kérdésnél is (0 120-karakteres vágás)", () => {
		const q1Text =
			"Melyik csomópontok alkotják a visszacsatoló hurkot ebben a műveleti erősítős áramkörben, és hogyan befolyásolja a bemeneti impedancia a feszültségerősítés értékét terhelés alatt? " +
			"[Kulcs: R2 visszacsatoló ellenállás, invertáló bemenet virtuális földponton, Av = -R2/R1]";
		const q2Text =
			"Milyen frekvenciatartományban válik meghatározóvá a sávszélesség-korlát az ábrázolt fokozatnál? " +
			"[Válasz: az egységnyi erősítési frekvencia felett a nyílt hurkú erősítés 20 dB/dekád meredekséggel csökken]";

		const meta = buildAssetCardMetadata(
			"course_electronics/EX02_Feedback_Loop.png",
			[
				makeQuestion("q1", "course_electronics/EX02_Feedback_Loop.png", q1Text),
				makeQuestion("q2", "course_electronics/EX02_Feedback_Loop.png", q2Text),
			],
			[],
		);

		assert.ok(meta.recognitionFields && meta.recognitionFields.length >= 3);
		const keyField = meta.recognitionFields.find((f) => f.label === "Kulcspontok");
		assert.ok(keyField, "Kulcspontok mező kötelező");
		assert.match(keyField.value, /R2 visszacsatoló ellenállás/);
		assert.match(keyField.value, /20 dB\/dekád meredekséggel csökken/);

		const q1Field = meta.recognitionFields.find((f) => f.label === "Vizsgakérdés 1");
		const q2Field = meta.recognitionFields.find((f) => f.label === "Vizsgakérdés 2");
		assert.ok(q1Field, "Vizsgakérdés 1 kötelező több kérdésnél");
		assert.ok(q2Field, "Vizsgakérdés 2 kötelező több kérdésnél");
		assert.ok(q1Field.value.length > 120, `A kérdés nem csonkolódhat 120 karakterre (kapott: ${q1Field.value.length})`);
		assert.match(q1Field.value, /terhelés alatt\?/);
		assert.equal(/\[Kulcs:/i.test(q1Field.value), false, "A [Kulcs:...] blokk a Kulcspontok mezőbe kerüljön");
	});

	it("3. Forrás-atlasz szekció párosítás prefix-kóddal (FIG01 != FIG010) és >=2 tokennel + Markdown KV és note kinyerés", () => {
		const atlasMd = [
			"# Műszaki ábraatlasz",
			"",
			"## FIG010 — Digitális órajel-elosztó",
			"- **Módszer:** PLL szintézis",
			"Téves találat lenne FIG01-re.",
			"",
			"## FIG01 — Analóg jelfeldolgozó lánc",
			"- **Módszer:** Kisjelű ekvivalens modell",
			"**Fő elemek:** Bemeneti puffer, sávszűrő, kimeneti illesztőfokozat",
			"- **Tipikus hiba**: A lezáró impedancia figyelmen kívül hagyása",
			"A fokozatok egymástól függetlenül hangolhatók a megfelelő illesztés mellett.",
			"",
			"## Arch Layer Diagram",
			"Rétegzett szoftverarchitektúra, ahol az üzleti logika elválik az adatperzisztenciától.",
		].join("\n");

		const source = {
			index: buildMarkdownSourceIndex("src_atlas", "md", atlasMd),
			rawText: atlasMd,
			title: "Műszaki ábraatlasz",
		};

		// Prefix match: FIG01 -> pontosan FIG01 szekció (NEM FIG010!)
		const figMeta = buildAssetCardMetadata(
			"course_electronics/FIG01_Circuit_Diagram.png",
			[],
			[source],
		);
		assert.ok(figMeta.recognitionFields && figMeta.recognitionFields.length === 3);
		assert.deepEqual(figMeta.recognitionFields, [
			{ label: "Módszer", value: "Kisjelű ekvivalens modell" },
			{ label: "Fő elemek", value: "Bemeneti puffer, sávszűrő, kimeneti illesztőfokozat" },
			{ label: "Tipikus hiba", value: "A lezáró impedancia figyelmen kívül hagyása" },
		]);
		assert.ok(figMeta.note);
		assert.match(figMeta.note, /egymástól függetlenül hangolhatók/);
		assert.equal(/PLL szintézis/.test(figMeta.note), false, "FIG010 nem keveredhet bele FIG01-be!");

		// Token overlap match (>=2 jelentős token) KV sorok nélkül -> teljes szekció szöveg a note-ba
		const tokenMeta = buildAssetCardMetadata(
			"course_electronics/arch_layer_diagram.jpg",
			[],
			[source],
		);
		assert.equal(tokenMeta.title, "arch layer diagram");
		assert.ok(tokenMeta.note);
		assert.match(tokenMeta.note, /üzleti logika elválik az adatperzisztenciától/);

		// Limit ellenőrzés: max 8 mező, mezőnként <=600 char, note <=2000 char, Kulcspontok megmarad
		const manyKvMd = [
			"## PL14 — Sok mezős műszaki táblázat",
			...Array.from({ length: 10 }, (_, idx) => `- **Szempont ${idx + 1}:** ${"X".repeat(700)}`),
		].join("\n");
		const bigSource = {
			index: buildMarkdownSourceIndex("src_big", "md", manyKvMd),
			rawText: manyKvMd,
		};
		const capped = buildAssetCardMetadata(
			"course_electronics/PL14_Spec_Sheet.png",
			[makeQuestion("q_big", "course_electronics/PL14_Spec_Sheet.png", "Kérdés? [Kulcs: kritikus vizsgakulcs]")],
			[bigSource],
		);
		assert.ok(capped.recognitionFields);
		assert.ok(capped.recognitionFields.length <= 8, `Max 8 mező (kapott: ${capped.recognitionFields.length})`);
		assert.ok(
			capped.recognitionFields.some((f) => f.label === "Kulcspontok" && f.value.includes("kritikus vizsgakulcs")),
			"Kulcspontok mező nem veszhet el sok atlasz mező mellett sem",
		);
		for (const field of capped.recognitionFields) {
			assert.ok(field.value.length <= 600, `Mező túl hosszú: ${field.value.length}`);
		}
		if (capped.note) {
			assert.ok(capped.note.length <= 2000, `Note túl hosszú: ${capped.note.length}`);
		}
	});

	it("4. E2E read-course-assets-batch + handoffCourseAssetsToImageOcclusion továbbadja note/recognitionFields + updateExisting:true és kezeli updatedCount-ot", async () => {
		const dir = makeTempDir();
		const h = createTestHarness(dir);
		try {
			const courseId = "course_rich_cards";
			const longQuestion =
				"Áramköri topológia elemzése: Határozd meg a bemeneti és kimeneti fokozatok közötti csatolás szerepét, " +
				"és indokold meg a frekvenciafüggő csillapítás okát nagy terhelési ellenállás mellett! " +
				"[Kulcs: kondenzátoros AC csatolás, felüláteresztő karakterisztika, alacsony frekvencián csillapít]";

			const zip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "bundle-rich-cards",
							course: { id: courseId, name: "Elektronika", examDate: "2026-07-25" },
						}),
						"utf8",
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(
						JSON.stringify([{ id: "t_elec_1", order: 0, title: "Erősítő fokozatok" }]),
						"utf8",
					),
				},
				{
					path: "questions.json",
					data: Buffer.from(
						JSON.stringify({
							styleProfile: "Áramköri ábraelemzés",
							questions: [
								{
									id: "q_fig01",
									topicId: "t_elec_1",
									text: longQuestion,
									questionType: "ábraelemzés",
									difficulty: "hard",
									imageRef: "assets/FIG01_Circuit_Diagram.png",
								},
							],
						}),
						"utf8",
					),
				},
				{
					path: "sources/atlasz.md",
					data: Buffer.from(
						[
							"# Elektronika ábraatlasz",
							"## FIG01 — Csatolt erősítő kapcsolás",
							"- **Módszer:** Kisjelű helyettesítő kép",
							"- **Jellegzetes pont:** Csatolókondenzátor a bemeneten",
							"Az alsó határfrekvenciát a csatolókondenzátor és a bemeneti ellenállás időállandója adja.",
						].join("\n"),
						"utf8",
					),
				},
				{
					path: "assets/FIG01_Circuit_Diagram.png",
					data: VALID_PNG_1X1,
					compress: false,
				},
			]);

			const commitRes = await uploadExamBundleZip(
				{ call: (op, inp) => h.call(op, inp), todayIso: "2026-06-01" },
				{ bytes: zip, mode: "merge" },
			);
			assert.deepEqual(commitRes.assetRefs, [`${courseId}/FIG01_Circuit_Diagram.png`]);

			// Backend read-course-assets-batch már gazdag metaadatokat ad vissza
			const batchRes = await h.call<ReadCourseAssetsBatchResult>("read-course-assets-batch", {
				courseId,
				assetRefs: commitRes.assetRefs,
			});
			assert.equal(batchRes.items.length, 1);
			const item = batchRes.items[0]!;
			assert.equal(item.title, "FIG01 Circuit Diagram");
			assert.ok(item.note && item.note.includes("időállandója adja"));
			assert.ok(item.recognitionFields && item.recognitionFields.length >= 4);
			assert.ok(item.recognitionFields.some((f) => f.label === "Módszer" && f.value.includes("Kisjelű")));
			assert.ok(item.recognitionFields.some((f) => f.label === "Kulcspontok" && f.value.includes("kondenzátoros AC csatolás")));
			const qField = item.recognitionFields.find((f) => f.label === "Vizsgakérdés");
			assert.ok(qField && qField.value.length > 120 && qField.value.includes("nagy terhelési ellenállás mellett!"));

			// Frontend handoff: továbbadja note + recognitionFields + updateExisting: true, és kezeli updatedCount-ot
			const sentPayloads: Array<Record<string, unknown>> = [];
			const handoffRes = await handoffCourseAssetsToImageOcclusion(
				{
					call: (op, inp) => h.call(op, inp),
					fetchFn: async (_url, init) => {
						const parsed = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
						sentPayloads.push(parsed);
						return {
							ok: true,
							status: 200,
							json: async () => ({
								result: {
									deckId: "deck-elec",
									createdCount: 0,
									updatedCount: 1,
									skippedCount: 0,
									cardIds: ["card-1"],
								},
							}),
						};
					},
				},
				{
					courseId,
					deckName: "Elektronika",
					assetRefs: commitRes.assetRefs,
					cardMode: "recognition",
				},
			);

			assert.equal(handoffRes.status, "ok");
			assert.equal(handoffRes.createdCount, 0);
			assert.equal(handoffRes.updatedCount, 1);
			assert.equal(handoffRes.skippedCount, 0);
			assert.match(handoffRes.message, /1.*frissít/i);

			assert.equal(sentPayloads.length, 1);
			const inputObj = sentPayloads[0]!.input as {
				updateExisting?: boolean;
				items: Array<{
					title: string;
					note?: string;
					recognitionFields?: Array<{ label: string; value: string }>;
				}>;
			};
			assert.equal(inputObj.updateExisting, true);
			assert.equal(inputObj.items[0]!.title, "FIG01 Circuit Diagram");
			assert.ok(inputObj.items[0]!.note && inputObj.items[0]!.note.includes("időállandója adja"));
			assert.ok(inputObj.items[0]!.recognitionFields && inputObj.items[0]!.recognitionFields.length >= 4);
		} finally {
			h.dispose();
		}
	});

	it("5. Vegyes createdCount + updatedCount + skippedCount összesítés több batchben és üres metaadat eset", async () => {
		const emptyMeta = buildAssetCardMetadata("course_x/diagram_plain.png", [], []);
		assert.equal(emptyMeta.title, "diagram plain");
		assert.equal(emptyMeta.note, undefined);
		assert.equal(emptyMeta.recognitionFields, undefined);

		const longKey = `A_${"részletes_kulcspont_".repeat(35)}ZÁRÓ_KULCS`;
		const longMeta = buildAssetCardMetadata(
			"course_x/EX09_Long_Spec.png",
			[makeQuestion("q_long", "course_x/EX09_Long_Spec.png", `Rövid kérdés? [Kulcs: ${longKey}]`)],
			[],
		);
		const kf = longMeta.recognitionFields?.find((f) => f.label === "Kulcspontok");
		assert.ok(kf && kf.value.length <= 600);
		assert.ok(longMeta.note && longMeta.note.includes("ZÁRÓ_KULCS") && longMeta.note.length <= 2000);

		let callIdx = 0;
		const res = await handoffCourseAssetsToImageOcclusion(
			{
				call: async () =>
					({
						items: [
							{
								externalKey: `ep:c1:c1/img_${callIdx}.png`,
								title: `Img ${callIdx}`,
								mimeType: "image/png",
								dataBase64: VALID_PNG_1X1.toString("base64"),
							},
						],
					}) as unknown as never,
				fetchFn: async () => {
					callIdx += 1;
					const counts =
						callIdx === 1
							? { createdCount: 3, updatedCount: 2, skippedCount: 1 }
							: { createdCount: 1, updatedCount: 1, skippedCount: 0 };
					return {
						ok: true,
						status: 200,
						json: async () => ({ result: counts }),
					};
				},
			},
			{
				courseId: "c1",
				deckName: "Vegyes",
				assetRefs: Array.from({ length: 12 }, (_, i) => `c1/fig_${i + 1}.png`),
			},
		);
		assert.equal(res.status, "ok");
		assert.equal(res.createdCount, 4);
		assert.equal(res.updatedCount, 3);
		assert.equal(res.skippedCount, 1);
		assert.match(res.message, /4 új.*3 frissít/i);
		assert.match(res.message, /1 már létezett/i);
	});

	it("6. Regresszió: beágyazott [...] spoiler-szivárgás, rövid fájlnév határvédelem (01.png != fig01.png/101.png) és sérült index-elemek", () => {
		// BLOCKER-2: beágyazott [m/s] és [0, 1] zárójelpár a [Kulcs: ...] / [Answer: ...] blokkon belül
		const nestedQ =
			"Kinematikai grafikon [Answer: tartomány [0, 1], normalizált]: Határozd meg a sebesség értékét a meredekségből! " +
			"[Kulcs: v = 10 [m/s], állandó gyorsulás]";
		const nestedMeta = buildAssetCardMetadata(
			"course_phys/01.png",
			[makeQuestion("q_nested", "course_phys/01.png", nestedQ)],
			[],
		);
		assert.equal(nestedMeta.title, "Kinematikai grafikon");
		assert.equal(/normalizált|0,\s*1|gyorsulás|m\/s/i.test(nestedMeta.title), false);
		const nestedKey = nestedMeta.recognitionFields?.find((f) => f.label === "Kulcspontok");
		assert.ok(nestedKey);
		assert.match(nestedKey.value, /tartomány \[0, 1\], normalizált/);
		assert.match(nestedKey.value, /v = 10 \[m\/s\], állandó gyorsulás/);
		const nestedQField = nestedMeta.recognitionFields?.find((f) => f.label === "Vizsgakérdés");
		assert.ok(nestedQField);
		assert.equal(/állandó gyorsulás|normalizált/i.test(nestedQField.value), false, "Beágyazott ] utáni szöveg nem szivároghat ki!");
		assert.match(nestedQField.value, /Határozd meg a sebesség értékét a meredekségből!/);

		// BLOCKER-3: rövid fájlnév (01.png) nem illeszkedhet fig01.png / 101.png / 01.png.bak előfordulásra
		const crossAtlasMd = [
			"## Másik ábra",
			"- **Forrás:** lásd fig01.png, 101.png, diagram_01.png és 01.png.bak",
			"Téves szekció lenne a fenti fájl számára.",
		].join("\n");
		const crossSource = {
			index: buildMarkdownSourceIndex("src_cross", "md", crossAtlasMd),
			rawText: crossAtlasMd,
		};
		const noCross = buildAssetCardMetadata("course_phys/01.png", [], [crossSource]);
		assert.equal(noCross.recognitionFields, undefined, "01.png nem párosodhat fig01.png / 101.png szekcióval");
		assert.equal(noCross.note, undefined);

		// Határolt (assets/01.png) hivatkozás viszont pontosan illeszkedik
		const exactRefMd = [
			"## Pontos hivatkozás",
			"- **Módszer:** Közvetlen mérés (assets/01.png)",
		].join("\n");
		const exactRefSource = {
			index: buildMarkdownSourceIndex("src_exact", "md", exactRefMd),
			rawText: exactRefMd,
		};
		const matchedExact = buildAssetCardMetadata("course_phys/01.png", [], [exactRefSource]);
		assert.ok(matchedExact.recognitionFields?.some((f) => f.label === "Módszer" && f.value.includes("Közvetlen mérés")));

		// Guard: félig sérült .index.json elemek (null, hiányzó heading/offset) 0 crash mellett átugorva
		const validMd = "## FIG03 — Hőcserélő séma\n- **Módszer:** Ellenáramú modell\n";
		const validIndex = buildMarkdownSourceIndex("src_corrupt", "md", validMd);
		const corruptSource = {
			rawText: validMd,
			index: {
				...validIndex,
				sections: [
					null as unknown as (typeof validIndex.sections)[number],
					{ id: "bad_1", heading: undefined as unknown as string, level: 2, startOffset: 0, endOffset: 10, charLength: 10 },
					{ id: "bad_2", heading: "FIG03 hibás offset", level: 2, startOffset: "x" as unknown as number, endOffset: 10, charLength: 10 },
					...validIndex.sections,
				],
			},
		};
		const corruptRes = buildAssetCardMetadata("course_phys/FIG03_Heat_Exchanger.png", [], [corruptSource]);
		assert.equal(corruptRes.title, "FIG03 Heat Exchanger");
		assert.ok(corruptRes.recognitionFields?.some((f) => f.label === "Módszer" && f.value === "Ellenáramú modell"));
	});
});
