import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ModelCatalogResponse, PluginInference } from "learnharness-plugin-api";
import {
	MAX_STYLE_PROFILE_LEN,
	QUESTION_EXTRACT_SYSTEM_PROMPT,
	extractExamQuestions,
	filterGroundedExtractedQuestions,
	verifyExtractedQuestionGrounding,
} from "../src/question-bank.ts";
import { DEFAULT_AI_SETTINGS, type ExtractedQuestionCandidate } from "../src/types.ts";

const BIOFIZIKA_EXAM_PAPER = [
	"BIOFIZIKA I. SZIGORLAT — 2025. JÚNIUS",
	"",
	"1. Mi az Abbe-képlet és hogyan függ a fénymikroszkóp feloldóképessége a numerikus apertúrától?",
	"2. Ismertesse a foto-",
	"katód kilépési munkájának és a küszöb\u00ADfrekvenciának a kapcsolatát a fotoelektromos effektusban!",
	"3. Mekkora a pozitron-annihiláció során keletkező gamma-foton energiája (511 keV)?",
	"4. Egy 0,61 μm hullámhosszú lézerfényt 1,2 numerikus apertúrájú objektívvel fókuszálunk.",
	"   a) Számítsa ki az Abbe-féle feloldási határt!",
	"   b) Hogyan változik a feloldóképesség immerziós olaj alkalmazásakor?",
	"5. [RAJZ] Rajzolja fel a röntgensugárzás fékezési és karakterisztikus spektrumát 20 kV gyorsítófeszültség mellett!",
].join("\n");

function makeMockCatalog(): ModelCatalogResponse {
	return {
		models: [{ provider: "openai", id: "gpt-5.4", name: "GPT-5.4", reasoning: true }],
		defaults: { model: { provider: "openai", id: "gpt-5.4" }, thinkingLevel: "medium" },
		rolePins: {},
		slots: {
			strong: { model: { provider: "openai", id: "gpt-5.4" }, thinkingLevel: "medium" },
			cheap: null,
			vision: null,
		},
		providers: [{ id: "openai", name: "OpenAI", keyPresent: true }],
	} as unknown as ModelCatalogResponse;
}

describe("Track 1E: Deterministic verbatim source-grounding verifier (verifyExtractedQuestionGrounding)", () => {
	it("grounds exact verbatim Hungarian Biofizika question with score = 1.0", () => {
		const res = verifyExtractedQuestionGrounding(
			"Mi az Abbe-képlet és hogyan függ a fénymikroszkóp feloldóképessége a numerikus apertúrától?",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(res.grounded, true);
		assert.equal(res.score, 1.0);
	});

	it("grounds minor whitespace, diacritic, soft-hyphen, line-break hyphen, and numbering/bracket prefix drift", () => {
		// Line-break hyphen ("foto-\nkatód" -> "fotokatód") + soft hyphen + stripped accents
		const ocrHyphenRes = verifyExtractedQuestionGrounding(
			"Ismertesse a fotokatod kilepesi munkajanak es a kuszobfrekvencianak a kapcsolatat a fotoelektromos effektusban!",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(ocrHyphenRes.grounded, true);
		assert.equal(ocrHyphenRes.score, 1.0);

		// Leading question-number prefix ("3. Mi az Abbe-képlet?") even when number differs from source
		const numberedPrefixRes = verifyExtractedQuestionGrounding(
			"3. Mi az Abbe-képlet?",
			"Biofizika vizsga\n1. Mi az Abbe-képlet?\n2. Mi a Beer-Lambert törvény?",
		);
		assert.equal(numberedPrefixRes.grounded, true);
		assert.equal(numberedPrefixRes.score, 1.0);

		// Leading bracket prefix + sub-letter prefix + Hungarian comma decimal -> dot decimal
		const bracketAndDecimalRes = verifyExtractedQuestionGrounding(
			"[RAJZ] a) Egy 0.61 μm hullámhosszú lézerfényt 1.2 numerikus apertúrájú objektívvel fókuszálunk.",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(bracketAndDecimalRes.grounded, true);
		assert.equal(bracketAndDecimalRes.score, 1.0);

		// Single-character OCR typo inside a real source question ("rövidhulámú" vs "rövidhullámú")
		const ocrTypoRes = verifyExtractedQuestionGrounding(
			"Mi a röntgenspektrum rövidhullámú határa?",
			"3. Mi a röntgenspektrum rövidhulámú határa?",
		);
		assert.equal(ocrTypoRes.grounded, true);
		assert.ok(ocrTypoRes.score >= 0.7);

		// Same-line hyphen drift in either direction combined with minor wording drift
		const reverseHyphenRes = verifyExtractedQuestionGrounding(
			"Ismertesse a foto-katód kilépési munkájának és a küszöbfrekvenciának kapcsolatát a fotoelektromos effektusban!",
			"2. Ismertesse a fotokatód kilépési munkájának és a küszöbfrekvenciának a kapcsolatát a fotoelektromos effektusban!",
		);
		assert.equal(reverseHyphenRes.grounded, true);

		// Stacked leading bullet + bracket + numbering + sub-letter prefixes
		const stackedPrefixRes = verifyExtractedQuestionGrounding(
			"• [RAJZ] 4. b) Hogyan változik a feloldóképesség immerziós olaj alkalmazásakor?",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(stackedPrefixRes.grounded, true);
		assert.equal(stackedPrefixRes.score, 1.0);
	});

	it("grounds stem + short sub-prompt combined across an intermediate sub-question", () => {
		const combinedRes = verifyExtractedQuestionGrounding(
			"Egy 0.61 μm hullámhosszú lézerfényt 1.2 numerikus apertúrájú objektívvel fókuszálunk. Hogyan változik a feloldóképesség immerziós olaj alkalmazásakor?",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(combinedRes.grounded, true);
		assert.ok(combinedRes.score >= 0.75);
	});

	it("rejects completely hallucinated questions not present in <exam_paper>", () => {
		const hallucinated1 = verifyExtractedQuestionGrounding(
			"Definiálja a Nernst-egyenletet és számítsa ki a kálium egyensúlyi potenciálját!",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(hallucinated1.grounded, false);
		assert.ok(hallucinated1.score < 0.5);

		// Sneaky scaffolding-sharing hallucination (shares "Hogyan függ a ... és a ...")
		const hallucinated2 = verifyExtractedQuestionGrounding(
			"Hogyan függ a hangsebesség a hőmérséklettől és a közeg sűrűségétől?",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(hallucinated2.grounded, false);
		assert.ok(hallucinated2.score < 0.5);

		// Very short (<=2 token) hallucination must fail exact-substring check
		const shortHallucinated = verifyExtractedQuestionGrounding("Nernst-egyenlet?", BIOFIZIKA_EXAM_PAPER);
		assert.equal(shortHallucinated.grounded, false);

		// Very short (<=2 token) must respect word boundaries ("ion" must not match "funkcionális")
		const subwordShort = verifyExtractedQuestionGrounding(
			"ion",
			"Ismertesse a membrán funkcionális szerkezetét!",
		);
		assert.equal(subwordShort.grounded, false);

		// Very short (<=2 token) exact verbatim term IS grounded with score 1.0
		const exactShort = verifyExtractedQuestionGrounding("Abbe-képlet?", BIOFIZIKA_EXAM_PAPER);
		assert.equal(exactShort.grounded, true);
		assert.equal(exactShort.score, 1.0);
	});

	it("preserves leading decimal values during prefix stripping and rejects mutated leading decimals", () => {
		const exactLeadingDecimal = verifyExtractedQuestionGrounding(
			"0.61 μm hullámhosszú lézerfényt 1.2 numerikus apertúrájú objektívvel fókuszálunk.",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(exactLeadingDecimal.grounded, true);
		assert.equal(exactLeadingDecimal.score, 1.0);

		const mutatedLeadingDecimal = verifyExtractedQuestionGrounding(
			"0.51 μm hullámhosszú lézerfényt 1.2 numerikus apertúrájú objektívvel fókuszálunk.",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(mutatedLeadingDecimal.grounded, false);
	});

	it("verifies a batch of candidates quickly against a large (~100 KB) exam paper", () => {
		const filler =
			"Tájékoztató: minden feladat megoldásához adja meg a mértékegységeket és a fizikai törvényszerűségek nevét.\n";
		const largePaper = `${filler.repeat(900)}\n${BIOFIZIKA_EXAM_PAPER}\n${filler.repeat(100)}`;
		assert.ok(largePaper.length > 95_000);

		const candidates: ExtractedQuestionCandidate[] = [
			...Array.from({ length: 15 }, (_, idx) => ({
				text:
					idx % 2 === 0
						? "Mi az Abbe-képlet és hogyan függ a fénymikroszkóp feloldóképessége a numerikus apertúrától?"
						: "Egy 0.61 μm hullámhosszú lézerfényt 1.2 numerikus apertúrájú objektívvel fókuszálunk. Hogyan változik a feloldóképesség immerziós olaj alkalmazásakor?",
				targetKey: null,
				questionType: "elmélet",
				difficulty: "medium" as const,
			})),
			...Array.from({ length: 15 }, (_, idx) => ({
				text: `Kitalált biofizikai kérdés #${idx + 1}: számítsa ki a membránpotenciált 99${idx} mV esetén!`,
				targetKey: null,
				questionType: "számítás",
				difficulty: "hard" as const,
			})),
		];

		const t0 = performance.now();
		const res = filterGroundedExtractedQuestions(candidates, largePaper);
		const elapsedMs = performance.now() - t0;

		assert.equal(res.grounded.length, 15);
		assert.equal(res.droppedCount, 15);
		assert.ok(elapsedMs < 1000, `Expected fast batch verification (<1000ms), took ${elapsedMs.toFixed(1)}ms`);
	});

	it("rejects hallucinated numeric mutations (511 keV -> 662 keV, 0.61 -> 0.51, 20 -> 200)", () => {
		// Mutated number not present anywhere in paper
		const mutatedEnergy = verifyExtractedQuestionGrounding(
			"Mekkora a pozitron-annihiláció során keletkező gamma-foton energiája (662 keV)?",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(mutatedEnergy.grounded, false);

		// Decimal mutation (0.61 -> 0.51)
		const mutatedDecimal = verifyExtractedQuestionGrounding(
			"Egy 0.51 μm hullámhosszú lézerfényt 1.2 numerikus apertúrájú objektívvel fókuszálunk.",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(mutatedDecimal.grounded, false);

		// Prefix/suffix digit boundary guard (20 kV in source vs 200 kV in extracted)
		const mutatedMagnitude = verifyExtractedQuestionGrounding(
			"Rajzolja fel a röntgensugárzás fékezési és karakterisztikus spektrumát 200 kV gyorsítófeszültség mellett!",
			BIOFIZIKA_EXAM_PAPER,
		);
		assert.equal(mutatedMagnitude.grounded, false);

		// Local window numeric parity: even if 662 appears in another question far away in the paper,
		// mutating the 511 keV question to 662 keV must still fail grounding!
		const paperWithTwoEnergies = [
			BIOFIZIKA_EXAM_PAPER,
			"6. Magyarázza el a Compton-szórás szögfüggését és a fotoeffektus hatáskeresztmetszetét különböző rendszámú közegekben!",
			"7. Mekkora a Cs-137 izotóp bomlásakor kibocsátott gamma-sugárzás energiája (662 keV)?",
		].join("\n");
		const crossBorrowedNumber = verifyExtractedQuestionGrounding(
			"Mekkora a pozitron-annihiláció során keletkező gamma-foton energiája (662 keV)?",
			paperWithTwoEnergies,
		);
		assert.equal(crossBorrowedNumber.grounded, false);
	});

	it("filterGroundedExtractedQuestions cleanly partitions grounded and ungrounded candidates", () => {
		const candidates: ExtractedQuestionCandidate[] = [
			{
				text: "Mi az Abbe-képlet és hogyan függ a fénymikroszkóp feloldóképessége a numerikus apertúrától?",
				targetKey: "topic:optika",
				questionType: "elmélet",
				difficulty: "medium",
			},
			{
				text: "Mekkora a pozitron-annihiláció során keletkező gamma-foton energiája (662 keV)?",
				targetKey: "topic:magfizika",
				questionType: "számítás",
				difficulty: "easy",
			},
			{
				text: "Ismertesse a fotokatód kilépési munkájának és a küszöbfrekvenciának a kapcsolatát a fotoelektromos effektusban!",
				targetKey: "topic:kvantum",
				questionType: "elemzés",
				difficulty: "medium",
			},
		];

		const filtered = filterGroundedExtractedQuestions(candidates, BIOFIZIKA_EXAM_PAPER);
		assert.equal(filtered.grounded.length, 2);
		assert.equal(filtered.droppedCount, 1);
		assert.equal(filtered.dropped[0]!.candidate.text.includes("662 keV"), true);
	});

	it("end-to-end extractExamQuestions keeps 2 real questions, drops 1 hallucinated question, warns, and sends EVIDENCE_BOUNDARY prompt", async () => {
		let seenSystemPrompt = "";
		const inference: PluginInference = {
			catalog: async () => makeMockCatalog(),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async (req) => {
				seenSystemPrompt = req.context.systemPrompt ?? "";
				return {
					role: "assistant",
					stopReason: "stop",
					content: [
						{
							type: "text",
							text: JSON.stringify({
								styleProfile: "Biofizika szigorlat: definíciók, ábrarajzolás és 1-2 rövid számítás.",
								questions: [
									{
										text: "Mi az Abbe-képlet és hogyan függ a fénymikroszkóp feloldóképessége a numerikus apertúrától?",
										targetKey: "topic:optika",
										questionType: "definíció",
										difficulty: "medium",
									},
									{
										text: "Mekkora a pozitron-annihiláció során keletkező gamma-foton energiája (511 keV)?",
										targetKey: "topic:magfizika",
										questionType: "számítás",
										difficulty: "easy",
									},
									{
										text: "Vezesse le a Goldman-Hodgkin-Katz egyenletet és adja meg a nyugalmi potenciál értékét (-70 mV)!",
										targetKey: "topic:membran",
										questionType: "bizonyítás",
										difficulty: "hard",
									},
								],
							}),
						},
					],
				} as unknown as Awaited<ReturnType<PluginInference["complete"]>>;
			},
		};

		const res = await extractExamQuestions(
			{ inference, aiSettings: DEFAULT_AI_SETTINGS },
			{
				containerId: "c_biofizika",
				containerName: "Biofizika I.",
				rawText: BIOFIZIKA_EXAM_PAPER,
				sourceName: "biofizika_2025.pdf",
				targets: [
					{ targetKey: "topic:optika", title: "Mikroszkópia és optika" },
					{ targetKey: "topic:magfizika", title: "Radioaktivitás és gamma-sugárzás" },
					{ targetKey: "topic:membran", title: "Membránpotenciál" },
				],
			},
		);

		assert.ok(seenSystemPrompt.includes("EVIDENCE_BOUNDARY"), "System prompt must include EVIDENCE_BOUNDARY notice");
		assert.ok(seenSystemPrompt.includes("<exam_paper>"));
		assert.equal(res.questions.length, 2, "Only the 2 grounded questions should be kept");
		assert.equal(res.questions[0]!.targetKey, "topic:optika");
		assert.equal(res.questions[1]!.targetKey, "topic:magfizika");
		assert.equal(
			res.questions.some((q) => q.text.includes("Goldman-Hodgkin-Katz")),
			false,
			"Hallucinated question must be dropped",
		);
		assert.ok(
			res.warnings.some((w) => w.includes("1") && /szűrve|igazolható/i.test(w)),
			`Expected dropped-question warning, got: ${JSON.stringify(res.warnings)}`,
		);
	});

	it("end-to-end extractExamQuestions fails closed on a real paper when 100% of extracted questions are hallucinated", async () => {
		const inference: PluginInference = {
			catalog: async () => makeMockCatalog(),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () =>
				({
					role: "assistant",
					stopReason: "stop",
					content: [
						{
							type: "text",
							text: JSON.stringify({
								styleProfile: "Kitalált vizsga",
								questions: [
									{
										text: "Definiálja a Nernst-egyenletet és a kálium egyensúlyi potenciálját!",
										targetKey: null,
										questionType: "definíció",
										difficulty: "medium",
									},
								],
							}),
						},
					],
				}) as unknown as Awaited<ReturnType<PluginInference["complete"]>>,
		};

		await assert.rejects(
			() =>
				extractExamQuestions(
					{ inference, aiSettings: DEFAULT_AI_SETTINGS },
					{
						containerId: "c_biofizika",
						containerName: "Biofizika I.",
						rawText: BIOFIZIKA_EXAM_PAPER,
						sourceName: "biofizika_2025.pdf",
						targets: [],
					},
				),
			/igazolható|vizsgadokumentum/i,
		);
	});

	it("Harness2 Q1-Q5: QUESTION_EXTRACT_SYSTEM_PROMPT enforces OCR/numeric parity, point-tag stripping, admin-free styleProfile, ábra/rajz taxonomy, verbatim-or-null targetKey, and empty fallback", async () => {
		assert.ok(QUESTION_EXTRACT_SYSTEM_PROMPT.includes("EVIDENCE_BOUNDARY"));
		assert.ok(QUESTION_EXTRACT_SYSTEM_PROMPT.includes("<exam_paper>"));
		assert.match(QUESTION_EXTRACT_SYSTEM_PROMPT, /mértékegységet.*ne.*válts|SOHA ne válts át mértékegységet/i);
		assert.match(QUESTION_EXTRACT_SYSTEM_PROMPT, /OCR szóelválasztás/i);
		assert.match(QUESTION_EXTRACT_SYSTEM_PROMPT, /pontszám-jelöléseket/i);
		assert.match(QUESTION_EXTRACT_SYSTEM_PROMPT, /\[RAJZ\]/);
		assert.match(QUESTION_EXTRACT_SYSTEM_PROMPT, /adminisztratív zajt/i);
		assert.match(QUESTION_EXTRACT_SYSTEM_PROMPT, /ábra\/rajz/);
		assert.match(QUESTION_EXTRACT_SYSTEM_PROMPT, /250–700/);
		assert.ok(QUESTION_EXTRACT_SYSTEM_PROMPT.includes(`<= ${MAX_STYLE_PROFILE_LEN}`));
		assert.match(QUESTION_EXTRACT_SYSTEM_PROMPT, /TARGETKEY SZABÁLY/i);
		assert.match(QUESTION_EXTRACT_SYSTEM_PROMPT, /"questions":\[\]/);

		// End-to-end check with stripped point tag, OCR-joined fotokatód, ábra/rajz type, and out-of-syllabus null targetKey
		const inference: PluginInference = {
			catalog: async () => makeMockCatalog(),
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () =>
				({
					role: "assistant",
					stopReason: "stop",
					content: [
						{
							type: "text",
							text: JSON.stringify({
								styleProfile:
									"Írásbeli biofizika szigorlat: vegyesen kér számon elméleti definíciókat, képletalapú számításokat, mértékegység-pontos kvantitatív értelmezést és spektrumrajzolási feladatokat.",
								questions: [
									{
										text: "Ismertesse a fotokatód kilépési munkájának és a küszöbfrekvenciának a kapcsolatát a fotoelektromos effektusban!",
										targetKey: "topic:kvantum",
										questionType: "elemzés",
										difficulty: "medium",
									},
									{
										text: "[RAJZ] Rajzolja fel a röntgensugárzás fékezési és karakterisztikus spektrumát 20 kV gyorsítófeszültség mellett!",
										targetKey: null,
										questionType: "ábra/rajz",
										difficulty: "medium",
									},
								],
							}),
						},
					],
				}) as unknown as Awaited<ReturnType<PluginInference["complete"]>>,
		};

		const res = await extractExamQuestions(
			{ inference, aiSettings: DEFAULT_AI_SETTINGS },
			{
				containerId: "c_biofizika",
				containerName: "Biofizika I.",
				rawText: BIOFIZIKA_EXAM_PAPER,
				sourceName: "biofizika_2025.pdf",
				targets: [{ targetKey: "topic:kvantum", title: "Fotoeffektus és fotokatód" }],
			},
		);

		assert.equal(res.questions.length, 2);
		assert.equal(res.questions[0]!.targetKey, "topic:kvantum");
		assert.equal(res.questions[1]!.targetKey, null);
		assert.equal(res.questions[1]!.questionType, "ábra/rajz");
		assert.ok(res.styleProfile.length > 100 && res.styleProfile.length <= MAX_STYLE_PROFILE_LEN);
		assert.equal(res.warnings.length, 0);
	});
});
