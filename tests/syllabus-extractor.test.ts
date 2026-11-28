import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ModelCatalogResponse, PluginInference, PluginInferenceRequest } from "learnharness-plugin-api";
import {
	chunkSyllabusText,
	extractSyllabusTopics,
	formatDocumentExtractionError,
	listSelectableModels,
	parseExtractedTopicsJson,
	resolveExtractorModel,
} from "../src/syllabus-extractor.ts";
import type { ExamPlannerAiSettings } from "../src/types.ts";

function makeCatalog(overrides: Partial<ModelCatalogResponse> = {}): ModelCatalogResponse {
	return {
		models: overrides.models ?? [
			{
				id: "claude-code-sonnet",
				name: "Claude Code CLI",
				provider: "claude-code",
				reasoning: true,
				input: ["text"],
				supportedLevels: ["low", "medium", "high"],
				cost: null,
				contextWindow: null,
				maxTokens: null,
			},
			{
				id: "gpt-5.4",
				name: "GPT-5.4",
				provider: "openai",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["low", "medium", "high", "xhigh"],
				cost: { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 0 },
				contextWindow: 256000,
				maxTokens: 16384,
			},
			{
				id: "gpt-5-mini",
				name: "GPT-5 Mini",
				provider: "openai",
				reasoning: true,
				input: ["text"],
				supportedLevels: ["low", "medium", "high"],
				cost: { input: 0.3, output: 1.2, cacheRead: 0.1, cacheWrite: 0 },
				contextWindow: 128000,
				maxTokens: 16384,
			},
			{
				id: "gemini-2.5-pro",
				name: "Gemini 2.5 Pro",
				provider: "google",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["low", "medium", "high"],
				cost: null,
				contextWindow: 1000000,
				maxTokens: 8192,
			},
		],
		defaults:
			overrides.defaults !== undefined
				? overrides.defaults
				: { model: { provider: "openai", id: "gpt-5.4" }, thinkingLevel: "high" },
		rolePins: overrides.rolePins ?? ({} as ModelCatalogResponse["rolePins"]),
		slots:
			overrides.slots ??
			({
				strong: { model: { provider: "openai", id: "gpt-5.4" }, thinkingLevel: "xhigh" },
				cheap: { model: { provider: "openai", id: "gpt-5-mini" }, thinkingLevel: "medium" },
				vision: null,
			} as unknown as ModelCatalogResponse["slots"]),
		providers: overrides.providers ?? [
			{ id: "claude-code", envVar: "", keyPresent: true },
			{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: true },
			{ id: "google", envVar: "GEMINI_API_KEY", keyPresent: false },
		],
	};
}

function makeAssistantMessage(
	text: string,
	stopReason: "stop" | "length" | "error" | "aborted" = "stop",
	errorMessage?: string,
) {
	return {
		role: "assistant" as const,
		content: text ? [{ type: "text" as const, text }] : [],
		api: "openai-responses",
		provider: "openai",
		model: "gpt-5.4",
		usage: {
			input: 100,
			output: 50,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 150,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		...(errorMessage ? { errorMessage } : {}),
		timestamp: Date.now(),
	};
}

describe("EARS-04: Tematika AI kinyerés, modell-feloldás, thinkingLevel védelem & stopReason", () => {
	it("resolveExtractorModel kizárja a claude-code, kulcs nélküli és katalógusban nem létező modelleket; explicit választásnál 0 néma fallback", () => {
		const catalog = makeCatalog();
		const autoSettings: ExamPlannerAiSettings = { extractorModel: null, autoStatusOnLaunch: true };

		// 1. Auto: strong slot (xhigh thinkingLevel megőrizve, nem csökkentve!)
		const strongResolved = resolveExtractorModel(catalog, autoSettings);
		assert.deepEqual(strongResolved.model, { provider: "openai", id: "gpt-5.4", thinkingLevel: "xhigh" });

		// 2. Ha strong slot claude-code -> átugorja, defaults-ra vagy cheap-re lép (soha nem választ claude-code-ot)
		const ccStrongCatalog = makeCatalog({
			slots: {
				strong: { model: { provider: "claude-code", id: "claude-code-sonnet" }, thinkingLevel: "high" },
				cheap: { model: { provider: "openai", id: "gpt-5-mini" }, thinkingLevel: "medium" },
				vision: null,
			} as unknown as ModelCatalogResponse["slots"],
			defaults: { model: { provider: "claude-code", id: "claude-code-sonnet" }, thinkingLevel: "high" },
		});
		const fallbackCheap = resolveExtractorModel(ccStrongCatalog, autoSettings);
		assert.deepEqual(fallbackCheap.model, { provider: "openai", id: "gpt-5-mini", thinkingLevel: "medium" });

		// 3. Ha a strong slot modellje nincs catalog.models-ban -> átugorja
		const missingStrongCatalog = makeCatalog({
			slots: {
				strong: { model: { provider: "openai", id: "removed-model" }, thinkingLevel: "high" },
				cheap: { model: { provider: "openai", id: "gpt-5-mini" }, thinkingLevel: "medium" },
				vision: null,
			} as unknown as ModelCatalogResponse["slots"],
			defaults: null,
		});
		assert.equal(resolveExtractorModel(missingStrongCatalog, autoSettings).model.id, "gpt-5-mini");

		// 4. Explicit választás: claude-code -> tiszta magyar hiba, 0 fallback!
		assert.throws(
			() =>
				resolveExtractorModel(catalog, {
					extractorModel: { provider: "claude-code", id: "claude-code-sonnet" },
					autoStatusOnLaunch: true,
				}),
			/claude-code|nem támogatott/i,
		);

		// 5. Explicit választás: kulcs nélküli provider (google) -> tiszta magyar hiba, 0 fallback!
		assert.throws(
			() =>
				resolveExtractorModel(catalog, {
					extractorModel: { provider: "google", id: "gemini-2.5-pro" },
					autoStatusOnLaunch: true,
				}),
			/kulcs|kapcsolat|elérhető/i,
		);

		// 6. Explicit választás: katalógusban nem szereplő modell -> tiszta magyar hiba, 0 fallback!
		assert.throws(
			() =>
				resolveExtractorModel(catalog, {
					extractorModel: { provider: "openai", id: "non-existent-model" },
					autoStatusOnLaunch: true,
				}),
			/katalógus|elérhető|modell/i,
		);

		// 7. Explicit érvényes választás egyező slot thinkingLevel megőrzésével
		const explicitValid = resolveExtractorModel(catalog, {
			extractorModel: { provider: "openai", id: "gpt-5.4" },
			autoStatusOnLaunch: true,
		});
		assert.deepEqual(explicitValid.model, { provider: "openai", id: "gpt-5.4", thinkingLevel: "xhigh" });

		// 8. listSelectableModels kizárja claude-code-ot és a kulcs nélküli google-t
		const selectable = listSelectableModels(catalog);
		assert.deepEqual(
			selectable.map((m) => `${m.provider}/${m.id}`),
			["openai/gpt-5.4", "openai/gpt-5-mini"],
		);
	});

	it("extractSyllabusTopics purpose:'user'-t használ, 0 options.reasoning/thinkingBudgets, és sikeresen kinyeri a tételeket", async () => {
		const catalog = makeCatalog();
		const capturedRequests: PluginInferenceRequest[] = [];
		const inference: PluginInference = {
			catalog: async () => catalog,
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async (req) => {
				capturedRequests.push(req);
				return makeAssistantMessage(
					'```json\n{"topics":[{"title":"1. Vektorterek és lineáris leképezések","notes":"Bázis, dimenziótétel"},{"title":"2. Sajátértékek és diagonalizálás","notes":"Karakterisztikus polinom"}]}\n```',
				) as never;
			},
		};

		const result = await extractSyllabusTopics(
			{
				inference,
				aiSettings: { extractorModel: null, autoStatusOnLaunch: true },
				signal: new AbortController().signal,
			},
			{
				courseId: "c-1",
				courseName: "Lineáris algebra",
				rawText: "Tematika:\n1. Vektorterek\n2. Sajátértékek",
				sourceName: "tematika.pdf",
			},
		);

		assert.equal(capturedRequests.length, 1);
		assert.equal(capturedRequests[0]!.purpose, "user");
		assert.equal(capturedRequests[0]!.model.provider, "openai");
		assert.equal(capturedRequests[0]!.model.id, "gpt-5.4");
		assert.equal(capturedRequests[0]!.model.thinkingLevel, "xhigh");
		assert.equal(capturedRequests[0]!.options?.reasoning, undefined);
		assert.equal(capturedRequests[0]!.options?.thinkingBudgets, undefined);
		assert.equal(result.topics.length, 2);
		assert.equal(result.topics[0]!.title, "1. Vektorterek és lineáris leképezések");
		assert.equal(result.topics[0]!.notes, "Bázis, dimenziótétel");
		assert.equal(result.sourceName, "tematika.pdf");
	});

	it("terminális stopReason:'error' és 'aborted' esetén 0 JSON-retry, közvetlen magyar hibaüzenet", async () => {
		const catalog = makeCatalog();

		for (const stopReason of ["error", "aborted"] as const) {
			let calls = 0;
			const inference: PluginInference = {
				catalog: async () => catalog,
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					calls += 1;
					return makeAssistantMessage("részleges szöveg", stopReason, "Rate limit exceeded 429") as never;
				},
			};

			await assert.rejects(
				() =>
					extractSyllabusTopics(
						{
							inference,
							aiSettings: { extractorModel: null, autoStatusOnLaunch: true },
							signal: new AbortController().signal,
						},
						{
							courseId: "c-1",
							courseName: "Algoritmusok",
							rawText: "1. Gráfbejárások\n2. Dinamikus programozás",
						},
					),
				stopReason === "error" ? /Rate limit exceeded 429|szolgáltató|hiba/i : /megszakadt|időkorlát|aborted/i,
			);
			assert.equal(calls, 1, `stopReason=${stopReason} nem indíthat JSON-retry-t!`);
		}
	});

	it("hibás JSON válasz esetén pontosan 1× strukturált JSON-retry fut, majd sikerül", async () => {
		const catalog = makeCatalog();
		let calls = 0;
		const inference: PluginInference = {
			catalog: async () => catalog,
			stream: async function* () {
				throw new Error("unused");
			},
			complete: async () => {
				calls += 1;
				if (calls === 1) {
					return makeAssistantMessage("Sajnos itt van sima szöveg JSON nélkül.") as never;
				}
				return makeAssistantMessage(
					JSON.stringify({
						topics: [{ title: "Dinamikus programozás", notes: "Memoizálás és táblázatos megoldás" }],
					}),
				) as never;
			},
		};

		const res = await extractSyllabusTopics(
			{
				inference,
				aiSettings: { extractorModel: null, autoStatusOnLaunch: true },
				signal: new AbortController().signal,
			},
			{
				courseId: "c-1",
				courseName: "Algoritmusok",
				rawText: "Dinamikus programozás fejezet",
			},
		);
		assert.equal(calls, 2);
		assert.equal(res.topics.length, 1);
		assert.equal(res.topics[0]!.title, "Dinamikus programozás");
	});

	it("hosszú tematika darabolása, duplikátum-szűrés és szkennelt/üres PDF hibaüzenetek magyarra fordítása", () => {
		const para1 = "A".repeat(45_000);
		const para2 = "B".repeat(45_000);
		const chunks = chunkSyllabusText(`${para1}\n\n${para2}`, 80_000);
		assert.equal(chunks.length, 2);

		const parsed = parseExtractedTopicsJson('{"topics":[{"title":"  Első tétel  ","notes":"Megjegyzés"}]}');
		assert.deepEqual(parsed, [{ title: "Első tétel", notes: "Megjegyzés" }]);
		assert.equal(parseExtractedTopicsJson("nem json"), null);

		assert.match(formatDocumentExtractionError(new Error("OCR is not supported for scanned PDFs")), /szkennelt|OCR|szöveg/i);
		assert.match(formatDocumentExtractionError(new Error("PDF is blank or contains no extractable text")), /üres|kinyerhető szöveg/i);
		assert.match(formatDocumentExtractionError(new Error("Document contains no text")), /üres|kinyerhető szöveg/i);
		assert.match(formatDocumentExtractionError(new Error("413 Payload Too Large")), /túl nagy|méretkorlát/i);
	});
});
