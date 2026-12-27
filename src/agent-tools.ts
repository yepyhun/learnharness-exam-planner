import type {
	ChatListItem,
	GraphNode,
	PluginAgentKind,
	PluginBackendContext,
	PluginToolContext,
	PluginTools,
} from "learnharness-plugin-api";
import { formatConfidenceRubricPromptLines, getConfidenceEntry, isConfidenceLevel } from "./confidence.ts";
import {
	PDF_FIGURE_INDEX_CONTEXT_MAX_ENTRIES,
	type PdfSourceCompactPreview,
} from "./pdf-figure-index.ts";
import type { PageQualityIssue } from "./pdf-quality.ts";
import {
	buildCompactMistakesForContext,
	buildTodayFocus,
	calculateCourseMetrics,
	formatCompactSourceAnchors,
	localTodayIso,
	truncateCleanAtBoundary,
} from "./planner.ts";
import type { TopicImageSummary } from "./question-bank.ts";
import {
	ADAPTIVE_SECTION_FIT_MAX_CHARS,
	DEFAULT_SECTION_MAX_CHARS,
	HARD_SECTION_MAX_CHARS,
} from "./source-index.ts";
import { buildPluginPdfSourceUri } from "./source-store.ts";
import type { VisionFigureEntry } from "./vision-page-cache.ts";
import {
	COLD_CHECK_OUTCOMES,
	CONTEXT_MULTI_TOPIC_NOTE_SNIPPET,
	COURSE_MOCK_MISTAKES_MAX_ENTRIES,
	MAX_FLASHCARD_CANDIDATE_BACK_LEN,
	MAX_FLASHCARD_CANDIDATE_FRONT_LEN,
	MAX_PROPOSAL_FLASHCARD_CANDIDATES,
	MAX_PROPOSAL_NOTE_APPEND_LEN,
	MAX_PROPOSAL_PRACTICE_FOCUS_LEN,
	MAX_PROPOSAL_REASON_LEN,
	SINGLE_TOPIC_MISTAKES_MAX_ENTRIES,
	TOPIC_STATUSES,
	type ColdCheckOutcome,
	type ConfidenceLevel,
	type Course,
	type CourseLearningDepth,
	type CourseLearningPace,
	type CourseMetrics,
	type CourseMockMistakeWindow,
	type CourseSourceRef,
	type ExamPlannerState,
	type FlashcardCandidate,
	type SavedMistakeInput,
	type SmartPracticeRow,
	type SourceAnchor,
	type SyncedLearningPath,
	type SyncedLearningPathNode,
	type Topic,
	type TopicExamFocusSummary,
	type TopicProgressProposal,
	type TopicStatus,
} from "./types.ts";

export const EXAM_PLANNER_AGENT_KINDS: PluginAgentKind[] = ["prober", "teacher", "practice"];
export const MAX_READ_SECTION_DESCRIPTION_CHARS = 1600;

const BASE_READ_SECTION_DESCRIPTION = `Egy konkrét kanonikus forrás megadott fejezetét (heading) vagy oldaltartományát (pageStart..pageEnd) olvassa be célzottan (elhagyott maxChars esetén <= ${ADAPTIVE_SECTION_FIT_MAX_CHARS} kar. csonkolatlanul, különben ${DEFAULT_SECTION_MAX_CHARS}, kemény plafon ${HARD_SECTION_MAX_CHARS} kar.; offsetChars lapozással).`;

const STRICT_GROUNDING_READ_SECTION_RULES =
	"Forráskötött mód aktív (tény-sűrű tárgy): előbb mindig a tiszta tételjegyzetekből és alapminimumból taníts felesleges tool-kör nélkül; csak hiányzó vagy vitatott konkrét ténynél olvass rá forrásból. A szokratikus tanítást ne akaszd meg merev elutasítással — ha nincs megerősítés a csatolt tananyagban, első személyben őszintén jelezd („A csatolt tananyagban erre nincs megerősítés…”). Szelektív, szó szerinti idézetet (2–8 szó) csak tényjavításnál vagy PDF-keresésnél tegyél.";

function buildReadSectionDescription(
	boundCourse: Course | undefined,
	boundTopics: readonly Topic[],
): string {
	if (!boundCourse || boundCourse.strictGrounding !== true || !boundCourse.sources || boundCourse.sources.length === 0) {
		return BASE_READ_SECTION_DESCRIPTION;
	}

	const header = `${BASE_READ_SECTION_DESCRIPTION} ${STRICT_GROUNDING_READ_SECTION_RULES}`;
	const remainingBudget = MAX_READ_SECTION_DESCRIPTION_CHARS - header.length - 1;
	if (remainingBudget <= 20) {
		return truncateCleanAtBoundary(header, MAX_READ_SECTION_DESCRIPTION_CHARS, "…");
	}

	const dedupAnchors: SourceAnchor[] = [];
	const seenAnchorKey = new Set<string>();
	const anchoredSourceIds = new Set<string>();
	for (const topic of boundTopics) {
		for (const anchor of topic.sourceAnchors ?? []) {
			const key = `${anchor.sourceId}\u0000${anchor.pageStart ?? ""}\u0000${anchor.pageEnd ?? ""}\u0000${anchor.heading?.trim() ?? ""}`;
			if (seenAnchorKey.has(key)) continue;
			seenAnchorKey.add(key);
			dedupAnchors.push(anchor);
			anchoredSourceIds.add(anchor.sourceId);
		}
	}

	const refParts: string[] = [];
	if (dedupAnchors.length > 0) {
		const anchorsText = formatCompactSourceAnchors(dedupAnchors, boundCourse.sources, remainingBudget);
		if (anchorsText) {
			refParts.push(`Aktív forráshelyek: ${anchorsText}.`);
		}
	}
	const otherSources = boundCourse.sources.filter((s) => !anchoredSourceIds.has(s.id));
	if (otherSources.length > 0) {
		const srcLabels = otherSources.map((s) => (s.title !== s.id ? `${s.title} (#${s.id})` : s.id));
		const prefix = dedupAnchors.length > 0 ? "További források: " : "Kurzusforrások: ";
		refParts.push(`${prefix}${srcLabels.join("; ")}.`);
	}

	if (refParts.length === 0) {
		return truncateCleanAtBoundary(header, MAX_READ_SECTION_DESCRIPTION_CHARS, "…");
	}
	const refsText = truncateCleanAtBoundary(refParts.join(" "), remainingBudget, "…");
	return truncateCleanAtBoundary(`${header} ${refsText}`, MAX_READ_SECTION_DESCRIPTION_CHARS, "…");
}

export const EXAM_PLANNER_SHARED_INSTRUCTIONS = [
	"Vizsgatervező (Exam Planner) együttműködési szabályok:",
	"1. Ha nincs exam_planner_* eszköz elérhető ebben a fordulóban, hagyd teljesen figyelmen kívül ezt a szakaszt.",
	"2. Ha az exam_planner_get_context leírása aktív kötést jelez ehhez a chathez, és a nyitó tanulói üzenet már tartalmazza a tétel teljes Exam Planner indító kontextusát (csonkolás és kihagyott tételek, pl. [truncated] vagy … +N további nélkül), az 1. fordulóban NE hívd meg feleslegesen az exam_planner_get_context eszközt; hívd meg akkor, ha a kontextus hiányzik (kézzel kötött, régebbi vagy tömörített chat), csonkolt/hiányos, forráskereséshez sourceId kell, a tanuló témát vált, vagy friss tervezőállapot szükséges.",
	"3. Nem kötött chatben ne hozd fel magadtól a vizsgatervezőt; csak akkor hívd meg az exam_planner_get_context eszközt, ha a tanuló a vizsgatervére, mai penzumára, határidőire vagy tételsorára kérdez rá.",
	"4. Ha az exam_planner_propose_progress eszköz elérhető (teacher, practice), soha ne állítsd, hogy már módosítottad a tervezőt; fordulónként legfeljebb 1× hívd meg.",
	"5. A javaslat csak jóváhagyásra váró kártyát hoz létre — a tanuló fogja az inline kártyán jóváhagyni, szerkeszteni vagy elvetni.",
	"6. Soha ne találj ki topicId-t: mindig az exam_planner_get_context válaszából vagy az aktív kötési sorból vett valódi topicId-t használd.",
	"7. Ha az exam_planner_sample_questions eszköz elérhető (practice, teacher), kérhetsz vele további valódi vizsgakérdés-mintákat a témához (excludeIds-szel elkerülve az ismétlést). Ha egy kérdésnél showImageUri szerepel, a show_image eszközzel megmutathatod a vizsgaképet a tanulónak.",
	"8. Ha a kurzusnak vagy tételnek kanonikus forrásai (sources / sourceAnchors) vannak, a tananyag ellenőrzéséhez használd az exam_planner_search_source és exam_planner_read_section eszközöket célzott fejezet-/oldalolvasásra; ha egy PDF forrásnál `pdfUri` szerepel, a `pdf({ path: pdfUri })` eszközzel oldalakat is áttekinthetsz. PDF oldalra hivatkozáskor pipe (`|`) nélküli formátumot használj: `[Forrás: <cím>, p. N]` vagy idézettel `[Forrás: <cím>, p. N — \"idézet\"]` (azonos című forrásnál `[Forrás: <cím> (#src_<id>), p. N]`).",
	"9. A magabiztosság 1–10-es kalibrált skálán működik. Ha exam_planner_propose_progress-t hívsz:\n" +
		"  - 7–10/10 kizárólag önálló, segítség nélküli Practice bizonyítékkal adható.\n" +
		"  - Azonos napi első sikeres Practice után: legfeljebb 9/10.\n" +
		"  - 10/10 kizárólag több nap kihagyás utáni, előzetes átnézés nélküli hibátlan felidézés (delayed cold recall) után adható.\n" +
		formatConfidenceRubricPromptLines(),
].join("\n");

export const EXAM_PLANNER_TEACHER_INSTRUCTIONS = [
	"Teach módban az első napi cél (időkorlát nélkül, teljes ok-okozati kifejtéssel) a tétel működőképes alapállapotának (~70–80%) felépítése: miután a fő csomópontokon végigértetek, bármilyen összefoglaló vagy terminológiai recap ELŐTT tarts 1 rövid hideg záró-visszamondást (4–5 pontos önálló szerkezeti vázlat + kulcsterminusok), és legfeljebb 1–2 célzott javítókört a hiányos („piros”) foltokra, a finomcsiszolást pedig hagyd Practice-re. Köztes haladáskártyát (`exam_planner_propose_progress`) kizárólag a tétel félbehagyásakor vagy kifejezett tanulói kérésre hívj. Tételzáráskor az exam_planner_propose_progress eszközt CSAK a záró hideg visszamondás és a legfeljebb 1–2 célzott piros-folt javítókör UTÁN, a végső értékeléssel egy fordulóban hívd meg (fordulónként legfeljebb 1×; Teach-only önálló, segítség nélküli Practice bizonyíték nélkül: legfeljebb 6/10). A reason mezőben (max. 500 kar.) elöl kiemelve add meg az 1–2 konkrét maradék gyenge pontot / következő Practice fókuszt, és jelezd, hogy önálló gyakorlás még hátravan; a noteAppend mező kizárólag tartós tételjegyzet-kiegészítésre szolgál. A zárásnál ajánld fel a tiszta befejezést; ha a tanuló további kört kér, folytasd, és a végén újra meghívhatod az exam_planner_propose_progress eszközt (az új javaslat automatikusan leváltja a korábbi függő kártyát).",
	"10. In exam Teach, use <exam_focus> or examFocus to weight the initial plan_init node map and teaching depth toward high-hit concepts and the observed question style. Do not create dedicated nodes for zero-hit side details. If the plan includes a closing recall/recap node, use node ID `closing-review`; if it includes an optional deepening node, use node ID `deepening-optional`. Leave exam-item drills to Practice.",
	"11. If the learner explicitly wants to move on or still stalls after one narrowed sub-step (30% or below, or repeated 'I don't know'), give a one-line takeaway for zero-hit or low-hit details, park them without marking them understood or assigning 7–10/10 confidence, and advance to higher-yield material. For high-yield material, state its exam weight and switch modality or offer needs_review via ask_user_question.",
	"12. For exam 3D or dynamic-motion topics, hold one model. Wait for the visual or demo before a spatial quiz. Never paste raw TikZ code. For multistage 3D or biological processes, prefer a step-by-step interactive demo over a crowded static SVG. For pre-cropped `topicImages`, prefer `show_image` (`showImageUri`), and for PDF sources with `pdfUri`, crop/show a page figure via `visual({ pdf: { path: pdfUri, page } })` (crop-only). If the visual or demo is unavailable or still fails, offer one concrete YouTube search query in the learner's language naming the motion.",
	"13. Core depth fail-safety: when the course uses core depth and the topic specifies a mandatory core checklist, verify every essential core item before closing. If any essential item is missing or broken, remediate and re-verify before closing; passing `mandatoryMinimumVerified: false` blocks marking the topic `understood`. If the core minimum is solid and only optional extras remain uncovered, close Day-1 cleanly with `mandatoryMinimumVerified: true` and `deepeningDeferred: true`. Never echo internal field names or jargon (`mandatoryMinimum`, `deepeningExtras`, `deepeningDeferred`, `learningDepth: \"core\"`, `bukásvédelmi minimum`) to the learner; speak naturally in Hungarian.",
].join("\n");

export const EXAM_PLANNER_PRACTICE_PROPOSAL_INSTRUCTIONS = [
	"Practice módban az exam_planner_propose_progress eszközt CSAK a gyakorlóív lezárásakor (legalább 2–3 lezárt feladat / retest alapján) vagy kifejezett tanulói kérésre hívd meg — SOHA aktív feladat közben, és SOHA egyetlen nyitó bemelegítő feladat után; ha van conclude, csak a munkamenet végső összegzésekor vagy a feladatok között hívd (1-témás Practice módban fordulónként max. 1×; többtémás Vizsga-főpróba / Course Mock záró összegzésénél érdemben vizsgáztatott tételenként legfeljebb 1×, valódi topicId-val).",
	"Hideg próba (Cold Check) protokoll — CSAK ha az aktív chathez `coldCheckSession` tartozik (vagy a nyitó üzenet Hideg próba munkamenetet jelez):",
	"- Szigorúan 1 tétel, legfeljebb 2–3 fókuszált al-próba (~7–10 perc, a `maxItems` keretén belül). Igazítsd a próbát a tétel vizsgaműfajához: szóbeli szerkezeti vázlat / friss számítás / felirat nélküli ábra-azonosítás (vizuális tételnél használhatod a meglévő `show_image`, `drawing-pad` vagy `image-occlusion` eszközöket).",
	"- Nincs mély R3–R5 rávezető hint-körözés: rövid diagnózis után lépj tovább; ha elérted a `maxItems` korlátot (`mustWrapUp: true`), NE tegyél fel új feladatot, hanem zárd le a próbát az `exam_planner_propose_progress` meghívásával.",
	"- Minősítsd a kimenetet a `coldCheckOutcome` mezőben:",
	"  • `green`: stabil önálló felidézés (`proposedStatus: \"understood\"`, `proposedConfidence: 7` vagy `8`; ha < 6 óra telt el a Teach óta, a szerver automatikusan 6/10-re korlátozza).",
	"  • `isolated_fact_gap`: a szerkezeti/oksági gerinc rendben van, csak 1–2 elszigetelt név/adat/tény hiányzik (`proposedStatus: \"understood\"`, `proposedConfidence: 6`; töltsd ki a `flashcardCandidates` mezőt produkciós irányban: `front` = funkció/folyamat/jelzőkérdés, `back` = pontos név/érték).",
	"  • `structural_error`: oksági/szerkezeti hiba vagy téves mechanizmus (`proposedStatus: \"needs_review\"`, `proposedConfidence: 1..5`; töltsd ki a `practiceFocus` mezőt a következő teljes Gyakorláshoz).",
	"- Core mélység esetén ellenőrizd a tétel elengedhetetlen alapminimumát (`mandatoryMinimumVerified` / `deepeningDeferred`). SOHA ne írd ki a tanulónak a belső mezőneveket vagy szakkifejezéseket (`mandatoryMinimum`, `deepeningExtras`, `deepeningDeferred`, `learningDepth: \"core\"`, `bukásvédelmi minimum`); fogalmazz természetes magyar nyelven.",
].join("\n");

export const EXAM_PLANNER_INSTRUCTIONS = [
	EXAM_PLANNER_SHARED_INSTRUCTIONS,
	EXAM_PLANNER_TEACHER_INSTRUCTIONS,
].join("\n");

const STATUS_HU: Record<TopicStatus, string> = {
	not_started: "Nincs elkezdve",
	in_progress: "Folyamatban",
	understood: "Értem",
	needs_review: "Ismétlendő",
};

type NativeTool = ReturnType<PluginTools["create"]>[number];

export interface CreateProposalRequest {
	chatId: string;
	toolCallId: string;
	topicId: string;
	proposedStatus: TopicStatus;
	proposedConfidence: ConfidenceLevel;
	reason: string;
	noteAppend: string;
	linkCurrentSession: boolean;
	coldCheckOutcome?: ColdCheckOutcome;
	flashcardCandidates?: FlashcardCandidate[];
	practiceFocus?: string;
	mandatoryMinimumVerified?: boolean;
	deepeningDeferred?: boolean;
}

export interface SampleQuestionsRequest {
	targetKey: string;
	count: number;
	questionType?: string;
	excludeIds?: string[];
}

export interface SampledExamQuestion {
	id: string;
	type: string;
	difficulty: string;
	prompt: string;
	sourceName?: string;
	imageRef?: string;
	showImageUri?: string;
}

export interface SampleQuestionsResult {
	targetKey: string;
	totalMatching: number;
	returnedCount: number;
	styleProfile?: string;
	questions: SampledExamQuestion[];
}

export interface SearchSourceRequest {
	chatId: string;
	containerId?: string;
	sourceId?: string;
	query: string;
	limit: number;
}

export interface SearchSourceHitItem {
	sourceId: string;
	sourceTitle: string;
	courseId: string;
	pdfUri?: string;
	heading: string;
	pageStart?: number;
	pageEnd?: number;
	snippet: string;
}

export interface SearchSourceResult {
	query: string;
	searchedSourceCount: number;
	hits: SearchSourceHitItem[];
	unindexedSourceTitles?: string[];
}

export interface ReadSectionRequest {
	sourceId: string;
	heading?: string;
	pageStart?: number;
	pageEnd?: number;
	maxChars?: number;
	offsetChars?: number;
}

export interface ReadSectionFigureItem extends VisionFigureEntry {
	page: number;
}

export interface ReadSectionResult {
	sourceId: string;
	sourceTitle: string;
	kind: "md" | "pdf";
	pdfUri?: string;
	heading?: string;
	pageStart?: number;
	pageEnd?: number;
	content: string;
	truncated: boolean;
	totalMatchedChars: number;
	offsetChars?: number;
	nextOffsetChars?: number;
	remainingChars?: number;
	sourceLayer?: "pdf_text" | "vision_cache" | "mixed";
	figures?: ReadSectionFigureItem[];
	pageQualityWarnings?: PageQualityIssue[];
}

export interface AgentToolDeps {
	getState: () => ExamPlannerState;
	learning: PluginBackendContext["learning"];
	createProposal: (req: CreateProposalRequest) => Promise<TopicProgressProposal>;
	sampleQuestions?: (req: SampleQuestionsRequest) => SampleQuestionsResult;
	getExamFocus?: (targetKey: string, containerId: string) => TopicExamFocusSummary | null;
	getTopicImages?: (targetKey: string, containerId: string) => readonly TopicImageSummary[] | undefined;
	searchSource?: (req: SearchSourceRequest) => SearchSourceResult;
	readSection?: (req: ReadSectionRequest) => ReadSectionResult;
	getCoursePdfPreview?: (
		courseId: string,
		source: CourseSourceRef,
		options?: { topicKeywords?: string | readonly string[]; sourceAnchors?: readonly SourceAnchor[] },
	) => PdfSourceCompactPreview | undefined;
	getTodayIso?: () => string;
	getColdCheckProgress?: (chatId: string) => { concludedItems: number } | null;
	getSyncedPaths?: (todayIso?: string) => readonly SyncedLearningPath[];
	getGpsStatusByContainer?: (todayIso?: string) => ReadonlyMap<string, { status: string; marginDays: number | null; etaDate: string | null }>;
	getRoadmapContext?: (todayIso?: string) => {
		syncedPaths: readonly SyncedLearningPath[];
		attachedPathNodes?: readonly LinkedPathNodeMatch[];
		todayPracticeRows?: readonly SmartPracticeRow[];
		gpsByContainer: ReadonlyMap<string, { status: string; marginDays: number | null; etaDate: string | null }>;
		getExamFocus?: AgentToolDeps["getExamFocus"];
		getTopicImages?: AgentToolDeps["getTopicImages"];
		getTopicSessionIds?: (topicId: string) => readonly string[] | undefined;
		questionCountByContainer?: Readonly<Record<string, number>>;
		getTopicMistakes?: (topicId: string) => readonly SavedMistakeInput[] | undefined;
		getPathNodeMistakes?: (pathId: string, nodeId: string) => readonly SavedMistakeInput[] | undefined;
		getCourseMistakes?: (
			courseId: string,
			options?: { selectedTopicIds?: readonly string[]; mistakeWindow?: CourseMockMistakeWindow },
		) => readonly SavedMistakeInput[] | undefined;
	};
}

const GET_CONTEXT_SCHEMA = {
	type: "object",
	additionalProperties: false,
	properties: {
		scope: {
			type: "string",
			enum: ["auto", "linked", "today", "overview", "course", "topic"],
			description: "Lekérdezési hatókör (alapértelmezett: auto).",
		},
		courseId: {
			type: "string",
			description: "Tantárgy azonosító (scope: course esetén).",
		},
		topicId: {
			type: "string",
			description: "Tétel azonosító (scope: topic esetén).",
		},
		query: {
			type: "string",
			description: "Opcionális keresőkifejezés tantárgy- vagy tételcímre.",
		},
		statusFilter: {
			type: "string",
			enum: [...TOPIC_STATUSES],
			description: "Opcionális státusz-szűrő.",
		},
		includeNotes: {
			type: "boolean",
			description: "Teljes jegyzetek beolvasása (alapértelmezett: true).",
		},
	},
} as const;

const SAMPLE_QUESTIONS_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["targetKey"],
	properties: {
		targetKey: {
			type: "string",
			minLength: 1,
			maxLength: 256,
			description: 'A vizsgatétel vagy csomópont kulcsa (pl. "topic:<topicId>" vagy "lp:<pathId>:<nodeId>").',
		},
		count: {
			type: "integer",
			minimum: 1,
			maximum: 6,
			description: "Kért mintakérdések száma (1..6, alapértelmezett: 3).",
		},
		questionType: {
			type: "string",
			minLength: 1,
			maxLength: 80,
			description: "Opcionális kérdéstípus-szűrő (pl. definíció, számítás, bizonyítás, ábraelemzés).",
		},
		excludeIds: {
			type: "array",
			items: { type: "string", minLength: 1, maxLength: 128 },
			maxItems: 200,
			description: "Már feltett kérdés-azonosítók listája, amelyeket ki kell hagyni.",
		},
	},
} as const;

const SEARCH_SOURCE_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["query"],
	properties: {
		containerId: {
			type: "string",
			minLength: 1,
			maxLength: 128,
			description: "Opcionális tantárgy azonosító (courseId). Hiányában az aktív csatolt tantárgy forrásaiban keres.",
		},
		sourceId: {
			type: "string",
			minLength: 1,
			maxLength: 128,
			description: "Opcionális konkrét forrás azonosító (sourceId).",
		},
		query: {
			type: "string",
			minLength: 1,
			maxLength: 300,
			description: "Keresőkifejezés a kanonikus tananyag fejezeteiben és szövegében.",
		},
		limit: {
			type: "integer",
			minimum: 1,
			maximum: 5,
			description: "Találatok maximális száma (1..5, alapértelmezett: 5).",
		},
	},
} as const;

const READ_SECTION_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["sourceId"],
	properties: {
		sourceId: {
			type: "string",
			minLength: 1,
			maxLength: 128,
			description: "A kanonikus forrás azonosítója (exam_planner_get_context vagy exam_planner_search_source válaszából).",
		},
		heading: {
			type: "string",
			minLength: 1,
			maxLength: 300,
			description: "A kiolvasandó fejezet címsora (pontos vagy ékezet-független részlet).",
		},
		pageStart: {
			type: "integer",
			minimum: 1,
			maximum: 100000,
			description: "Kezdő oldalszám (oldalszámozott forrásnál).",
		},
		pageEnd: {
			type: "integer",
			minimum: 1,
			maximum: 100000,
			description: "Záró oldalszám (opcionális; alapértelmezett: pageStart).",
		},
		maxChars: {
			type: "integer",
			minimum: 1,
			maximum: HARD_SECTION_MAX_CHARS,
			description: `Maximális visszaadott karakterszám (elhagyva <= ${ADAPTIVE_SECTION_FIT_MAX_CHARS} egyben, különben ${DEFAULT_SECTION_MAX_CHARS}; kemény plafon: ${HARD_SECTION_MAX_CHARS}).`,
		},
		offsetChars: {
			type: "integer",
			minimum: 0,
			description: "Kezdő UTF-16 karaktereltolás lapozáshoz (előző válasz nextOffsetChars értékével).",
		},
	},
} as const;

const PROPOSE_PROGRESS_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["topicId", "proposedStatus", "proposedConfidence", "reason"],
	properties: {
		topicId: {
			type: "string",
			minLength: 1,
			description: "A vizsgatétel pontos azonosítója (exam_planner_get_context-ből).",
		},
		proposedStatus: {
			type: "string",
			enum: [...TOPIC_STATUSES],
			description: "Javasolt új tétel státusz.",
		},
		proposedConfidence: {
			type: "integer",
			minimum: 1,
			maximum: 10,
			description: "Javasolt magabiztossági szint (1..10). Teach-only max 6, önálló Practice 7–9, többnapos átnézés nélküli felidézés 10.",
		},
		reason: {
			type: "string",
			minLength: 1,
			maxLength: MAX_PROPOSAL_REASON_LEN,
			description:
				"Tömör, konkrét indoklás a tanulói teljesítmény alapján (max. 500 kar.): elöl kiemelve add meg az 1–2 maradék gyenge pontot / következő Practice fókuszt.",
		},
		noteAppend: {
			type: "string",
			maxLength: MAX_PROPOSAL_NOTE_APPEND_LEN,
			description:
				"Opcionális, kizárólag tartós tételjegyzet-kiegészítés, amely jóváhagyáskor a tétel meglévő jegyzetéhez fűződik hozzá.",
		},
		linkCurrentSession: {
			type: "boolean",
			description: "Ha true (alapértelmezett), jóváhagyáskor a jelenlegi chat is összekötésre kerül a tétellel.",
		},
		coldCheckOutcome: {
			type: "string",
			enum: [...COLD_CHECK_OUTCOMES],
			description:
				"Opcionális Hideg próba kimenet: green (stabil önálló felidézés), isolated_fact_gap (gerinc jó, 1–2 elszigetelt tény hiányzik), vagy structural_error (szerkezeti/oksági hiba).",
		},
		flashcardCandidates: {
			type: "array",
			maxItems: MAX_PROPOSAL_FLASHCARD_CANDIDATES,
			items: {
				type: "object",
				additionalProperties: false,
				required: ["front", "back"],
				properties: {
					front: {
						type: "string",
						minLength: 1,
						maxLength: MAX_FLASHCARD_CANDIDATE_FRONT_LEN,
						description: "Kérdés/funkció/folyamat (produkciós irány).",
					},
					back: {
						type: "string",
						minLength: 1,
						maxLength: MAX_FLASHCARD_CANDIDATE_BACK_LEN,
						description: "Pontos kifejezés/érték/tény.",
					},
				},
			},
			description: `Opcionális kártyajelöltek isolated_fact_gap esetén (max. ${MAX_PROPOSAL_FLASHCARD_CANDIDATES} db, produkciós irányban).`,
		},
		practiceFocus: {
			type: "string",
			maxLength: MAX_PROPOSAL_PRACTICE_FOCUS_LEN,
			description: `Opcionális gyakorlási fókusz structural_error esetén a következő teljes Gyakorláshoz (max. ${MAX_PROPOSAL_PRACTICE_FOCUS_LEN} kar.).`,
		},
		mandatoryMinimumVerified: {
			type: "boolean",
			description: "Igazolta-e a tanuló önállóan a tétel kötelező alapminimumát (core mélységben).",
		},
		deepeningDeferred: {
			type: "boolean",
			description: "True, ha az alapminimum rendben van, és csak kiegészítő mélyítési részletek maradtak későbbre.",
		},
	},
} as const;

function buildPropositionLookup(learning: PluginBackendContext["learning"]) {
	const graph = learning.graph();
	const propositions: GraphNode[] = Array.isArray(graph.propositions) ? graph.propositions : [];
	const propMap = new Map<string, GraphNode>();
	for (const p of propositions) propMap.set(p.id, p);

	const propIdsByChat = new Map<string, Set<string>>();
	const add = (chatId: string, propId: string) => {
		if (!propMap.has(propId)) return;
		let set = propIdsByChat.get(chatId);
		if (!set) {
			set = new Set<string>();
			propIdsByChat.set(chatId, set);
		}
		set.add(propId);
	};

	for (const p of propositions) {
		if (Array.isArray(p.provenance)) {
			for (const pt of p.provenance) {
				if (typeof pt.chatId === "string" && pt.chatId) add(pt.chatId, p.id);
			}
		}
	}
	if (graph.nodeSessions && typeof graph.nodeSessions === "object") {
		for (const [nodeId, chatIds] of Object.entries(graph.nodeSessions)) {
			if (!propMap.has(nodeId) || !Array.isArray(chatIds)) continue;
			for (const chatId of chatIds) {
				if (typeof chatId === "string" && chatId) add(chatId, nodeId);
			}
		}
	}
	return { propMap, propIdsByChat };
}

export interface SummarizeCourseSourcesOptions {
	getPdfPreview?: (source: CourseSourceRef) => PdfSourceCompactPreview | undefined;
}

export function summarizeCourseSources(
	sources: readonly CourseSourceRef[] | undefined,
	options?: SummarizeCourseSourcesOptions,
) {
	if (!sources || sources.length === 0) return undefined;
	return sources.map((s) => {
		const pdfUri = s.kind === "pdf" ? buildPluginPdfSourceUri(s.relPath) : undefined;
		const preview = pdfUri && options?.getPdfPreview ? options.getPdfPreview(s) : undefined;
		const figureIndex =
			preview?.figureIndex && preview.figureIndex.length > 0
				? preview.figureIndex.slice(0, PDF_FIGURE_INDEX_CONTEXT_MAX_ENTRIES)
				: undefined;
		const remainingSlots = PDF_FIGURE_INDEX_CONTEXT_MAX_ENTRIES - (figureIndex?.length ?? 0);
		const tocPreview =
			remainingSlots > 0 && preview?.tocPreview && preview.tocPreview.length > 0
				? preview.tocPreview.slice(0, remainingSlots)
				: undefined;
		return {
			id: s.id,
			title: s.title,
			kind: s.kind,
			indexed: s.indexed,
			...(pdfUri ? { pdfUri } : {}),
			...(s.totalPages !== undefined ? { totalPages: s.totalPages } : {}),
			...(s.sectionCount !== undefined ? { sectionCount: s.sectionCount } : {}),
			...(figureIndex ? { figureIndex } : {}),
			...(tocPreview ? { tocPreview } : {}),
		};
	});
}

function formatContextTopicNotes(notes: string, noteMode: "full" | "snippet") {
	if (noteMode === "full") {
		return { notes };
	}
	const trimmed = notes.trim();
	if (trimmed.length <= CONTEXT_MULTI_TOPIC_NOTE_SNIPPET) {
		return { notes };
	}
	return {
		notes: truncateCleanAtBoundary(notes, CONTEXT_MULTI_TOPIC_NOTE_SNIPPET, "…"),
		notesTruncated: true as const,
		notesTotalLen: notes.length,
	};
}

function buildDetailedTopicView(
	topic: Topic,
	courseName: string,
	courseExamDate: string,
	metrics: CourseMetrics | undefined,
	sessionMap: Map<string, ChatListItem>,
	propMap: Map<string, GraphNode>,
	propIdsByChat: Map<string, Set<string>>,
	includeNotes: boolean,
	courseSources?: readonly CourseSourceRef[],
	options?: {
		noteMode?: "full" | "snippet";
		includeCourseNotes?: boolean;
		courseNotes?: string;
		learningDepth?: CourseLearningDepth;
		learningPace?: CourseLearningPace;
		getPdfPreview?: (source: CourseSourceRef) => PdfSourceCompactPreview | undefined;
	},
) {
	const linkedSessions = topic.linkedSessionIds.map((id) => {
		const s = sessionMap.get(id);
		if (!s) return { id, missing: true };
		return {
			id: s.id,
			title: s.title,
			kind: s.kind,
			messageCount: s.messageCount,
			phase: s.phase,
			busy: s.busy,
			updatedAt: s.updatedAt,
		};
	});

	const propIdSet = new Set<string>();
	for (const id of topic.linkedNodeIds) {
		if (propMap.has(id)) propIdSet.add(id);
	}
	for (const chatId of topic.linkedSessionIds) {
		const derived = propIdsByChat.get(chatId);
		if (derived) {
			for (const id of derived) propIdSet.add(id);
		}
	}
	const propositions = [...propIdSet].map((id) => {
		const p = propMap.get(id)!;
		return { id: p.id, name: p.name, statement: p.statement };
	});

	const compactSources = summarizeCourseSources(
		courseSources,
		options?.getPdfPreview ? { getPdfPreview: options.getPdfPreview } : undefined,
	);
	const noteMode = options?.noteMode ?? "full";
	const notesFields = includeNotes ? formatContextTopicNotes(topic.notes, noteMode) : {};
	const courseNotes =
		includeNotes && options?.includeCourseNotes && options.courseNotes?.trim()
			? options.courseNotes
			: undefined;

	return {
		topicId: topic.id,
		courseId: topic.courseId,
		courseName,
		examDate: courseExamDate,
		daysUntilExam: metrics?.daysUntilExam ?? null,
		paceStatus: metrics?.paceStatus ?? null,
		title: topic.title,
		status: topic.status,
		confidence: topic.confidence,
		confidenceLabel: getConfidenceEntry(topic.confidence).label,
		lastReviewedAt: topic.lastReviewedAt,
		...notesFields,
		...(topic.mandatoryMinimum ? { mandatoryMinimum: topic.mandatoryMinimum } : {}),
		...(topic.deepeningExtras ? { deepeningExtras: topic.deepeningExtras } : {}),
		...(topic.deepeningDeferred ? { deepeningDeferred: true } : {}),
		...(courseNotes !== undefined ? { courseNotes } : {}),
		...(options?.learningDepth ? { learningDepth: options.learningDepth } : {}),
		...(options?.learningDepth === "core"
			? {
					depthPolicy:
						"core: verify core minimum before marking understood; optional extras may be deferred (deepeningDeferred: true); never echo internal field names to the learner.",
				}
			: {}),
		...(options?.learningPace ? { learningPace: options.learningPace } : {}),
		...(topic.sourceAnchors && topic.sourceAnchors.length > 0 ? { sourceAnchors: topic.sourceAnchors } : {}),
		...(compactSources ? { courseSources: compactSources } : {}),
		linkedSessions,
		propositions,
	};
}

interface LinkedPathNodeMatch {
	pathId: string;
	pathTitle: string;
	examDate: string | null;
	daysUntilExam: number | null;
	gpsContainerId: string;
	moduleTitle: string;
	node: SyncedLearningPathNode;
}

function findLinkedPathNodes(
	paths: readonly SyncedLearningPath[],
	state: ExamPlannerState,
	chatId: string,
	attachedPathNodes: readonly LinkedPathNodeMatch[] = [],
): LinkedPathNodeMatch[] {
	const isLinked = (pathId: string, node: SyncedLearningPathNode) => {
		const key = `lp:${pathId}:${node.id}`;
		return node.childSessions.some((cs) => cs.chatId === chatId)
			|| (state.externalSessionLinks?.[key] ?? []).includes(chatId);
	};
	const matches = attachedPathNodes.filter(({ pathId, node }) => isLinked(pathId, node));
	for (const sp of paths) {
		if (sp.config.hidden) continue;
		for (const mod of sp.modules) {
			for (const node of mod.nodes) {
				if (isLinked(sp.id, node)) {
					matches.push({
						pathId: sp.id,
						pathTitle: sp.title,
						examDate: sp.config.examDate,
						daysUntilExam: sp.daysUntilExam,
						gpsContainerId: sp.id,
						moduleTitle: mod.title,
						node,
					});
				}
			}
		}
	}
	return matches;
}

export function createExamPlannerTools(deps: AgentToolDeps, context: PluginToolContext): NativeTool[] {
	const snapshotState = deps.getState();
	const initialTodayIso = deps.getTodayIso ? deps.getTodayIso() : localTodayIso();
	const initialRoadmap = deps.getRoadmapContext?.(initialTodayIso);
	const initialSyncedPaths = initialRoadmap?.syncedPaths ?? deps.getSyncedPaths?.(initialTodayIso) ?? [];
	const visiblePathsSnapshot = initialSyncedPaths.filter((p) => !p.config.hidden);
	if (snapshotState.courses.length === 0 && visiblePathsSnapshot.length === 0) {
		return [];
	}

	const courseMap = new Map(snapshotState.courses.map((c) => [c.id, c]));
	const linkedTopics = snapshotState.topics.filter((t) =>
		(initialRoadmap?.getTopicSessionIds?.(t.id) ?? t.linkedSessionIds).includes(context.chatId),
	);
	const linkedPathNodesSnapshot = findLinkedPathNodes(
		visiblePathsSnapshot, snapshotState, context.chatId, initialRoadmap?.attachedPathNodes,
	);
	const snapshotMockLink = snapshotState.courseMockSessions?.[context.chatId];
	const snapshotMockCourse = snapshotMockLink ? courseMap.get(snapshotMockLink.courseId) : undefined;
	const snapshotMockTopicIds =
		snapshotMockLink && snapshotMockCourse
			? snapshotMockLink.topicIds.filter((tid) =>
					snapshotState.topics.some((t) => t.id === tid && t.courseId === snapshotMockCourse.id),
				)
			: [];
	const hasSnapshotMock = Boolean(snapshotMockLink && snapshotMockCourse && snapshotMockTopicIds.length > 0);
	const snapshotColdCheckLink = snapshotState.coldCheckSessions?.[context.chatId];
	const snapshotColdCheckCourse = snapshotColdCheckLink ? courseMap.get(snapshotColdCheckLink.courseId) : undefined;
	const snapshotColdCheckTopic =
		snapshotColdCheckLink && snapshotColdCheckCourse
			? snapshotState.topics.find(
					(t) => t.id === snapshotColdCheckLink.topicId && t.courseId === snapshotColdCheckCourse.id,
				)
			: undefined;
	const hasSnapshotColdCheck = Boolean(snapshotColdCheckLink && snapshotColdCheckCourse && snapshotColdCheckTopic);

	let getContextDescription =
		"Beolvassa a tanuló Vizsgatervező (Exam Planner) adatait (vizsgaidőpontok, mai fókusz, Learning Path ütemterv, tétel jegyzetek, kapcsolt tudásgráf-állítások és élő munkamenet-aktivitás).";
	const activeBindings: string[] = [];
	if (hasSnapshotMock && snapshotMockLink && snapshotMockCourse) {
		const modeLabel = snapshotMockLink.mode === "strict" ? "Szigorú vizsgamód" : "Tanuló mód";
		activeBindings.push(
			`Vizsga-főpróba — "${snapshotMockCourse.name}" (${snapshotMockTopicIds.length} tétel, ${modeLabel}, courseId: "${snapshotMockCourse.id}")`,
		);
	}
	if (hasSnapshotColdCheck && snapshotColdCheckLink && snapshotColdCheckCourse && snapshotColdCheckTopic) {
		activeBindings.push(
			`Hideg próba — "${snapshotColdCheckTopic.title}" (${snapshotColdCheckCourse.name}, max ${snapshotColdCheckLink.maxItems} al-próba / ~${snapshotColdCheckLink.targetMinutes} perc, topicId: "${snapshotColdCheckTopic.id}")`,
		);
	}
	for (const t of linkedTopics.slice(0, Math.max(0, 3 - activeBindings.length))) {
		const c = courseMap.get(t.courseId);
		const cName = c?.name ?? "Ismeretlen tantárgy";
		const examDate = c?.examDate ?? "?";
		activeBindings.push(
			`"${t.title}" (${cName}, vizsga: ${examDate}, állapot: ${STATUS_HU[t.status]}, magabiztosság: ${t.confidence}/10 (${getConfidenceEntry(t.confidence).label}), topicId: "${t.id}")`,
		);
	}
	for (const m of linkedPathNodesSnapshot.slice(0, Math.max(0, 3 - activeBindings.length))) {
		const examPart = m.examDate ? `vizsga: ${m.examDate}` : "nincs vizsgadátum";
		activeBindings.push(
			`"${m.node.title}" (Learning Path: ${m.pathTitle}, ${examPart}, haladás: ${m.node.progression}, nodeId: "${m.node.id}")`,
		);
	}
	const totalBindings =
		(hasSnapshotMock ? 1 : 0) +
		(hasSnapshotColdCheck ? 1 : 0) +
		linkedTopics.length +
		linkedPathNodesSnapshot.length;
	if (totalBindings > 0) {
		const suffix = totalBindings > 3 ? ` (+${totalBindings - 3} további)` : "";
		getContextDescription += ` Aktív kötés: ${activeBindings.join("; ")}${suffix} (Ha a nyitó üzenet már tartalmazza a teljes, csonkolatlan indító kontextust, az 1. fordulóban kihagyható.)`;
	}

	const getContextTool: NativeTool = {
		name: "exam_planner_get_context",
		label: "Vizsgatervező kontextus",
		description: getContextDescription,
		parameters: GET_CONTEXT_SCHEMA as unknown as NativeTool["parameters"],
		async execute(_toolCallId: string, rawParams: unknown, signal?: AbortSignal) {
			if (signal?.aborted) throw new Error("Művelet megszakítva.");

			const params = (rawParams && typeof rawParams === "object" ? rawParams : {}) as {
				scope?: "auto" | "linked" | "today" | "overview" | "course" | "topic";
				courseId?: string;
				topicId?: string;
				query?: string;
				statusFilter?: TopicStatus;
				includeNotes?: boolean;
			};

			const state = deps.getState();
			const todayIso = deps.getTodayIso ? deps.getTodayIso() : localTodayIso();
			const roadmap = deps.getRoadmapContext?.(todayIso);
			const paths = roadmap?.syncedPaths ?? deps.getSyncedPaths?.(todayIso) ?? [];
			const gpsByContainer = roadmap?.gpsByContainer ?? deps.getGpsStatusByContainer?.(todayIso) ?? new Map();
			const getExamFocus = roadmap?.getExamFocus ?? deps.getExamFocus;
			const getTopicImages = roadmap?.getTopicImages ?? deps.getTopicImages;
			const countByContainer = roadmap?.questionCountByContainer;
			const courseQuestionCount = (id: string, linkedPathId?: string) =>
				(countByContainer?.[id] ?? 0) + (linkedPathId && linkedPathId !== id ? countByContainer?.[linkedPathId] ?? 0 : 0);
			const visiblePaths = paths.filter((p) => !p.config.hidden);

			const coursesById = new Map(state.courses.map((c) => [c.id, c]));
			const metricsByCourse: Record<string, CourseMetrics> = {};
			for (const c of state.courses) {
				const gps = gpsByContainer.get(c.id);
				metricsByCourse[c.id] = calculateCourseMetrics(
					c,
					state.topics.filter((t) => t.courseId === c.id),
					todayIso,
					gps ? { marginDays: gps.marginDays } : undefined,
				);
			}

			const sessions = deps.learning.listSessions();
			const sessionMap = new Map(sessions.map((s) => [s.id, s]));
			const { propMap, propIdsByChat } = buildPropositionLookup(deps.learning);

			const includeNotes = params.includeNotes !== false;
			const sessionIdsForTopic = (t: Topic) => roadmap?.getTopicSessionIds?.(t.id) ?? t.linkedSessionIds;
			const topicsById = new Map(state.topics.map((t) => [t.id, t]));
			const activeMockLink = state.courseMockSessions?.[context.chatId];
			const activeMockCourse = activeMockLink ? coursesById.get(activeMockLink.courseId) : undefined;
			const activeMockTopics: Topic[] =
				activeMockLink && activeMockCourse
					? activeMockLink.topicIds
							.map((tid) => topicsById.get(tid))
							.filter((t): t is Topic => Boolean(t && t.courseId === activeMockCourse.id))
					: [];
			const hasActiveMock = Boolean(activeMockLink && activeMockCourse && activeMockTopics.length > 0);
			const activeColdCheckLink = state.coldCheckSessions?.[context.chatId];
			const activeColdCheckCourse = activeColdCheckLink ? coursesById.get(activeColdCheckLink.courseId) : undefined;
			const activeColdCheckTopic =
				activeColdCheckLink && activeColdCheckCourse
					? topicsById.get(activeColdCheckLink.topicId)
					: undefined;
			const hasActiveColdCheck = Boolean(
				activeColdCheckLink &&
					activeColdCheckCourse &&
					activeColdCheckTopic &&
					activeColdCheckTopic.courseId === activeColdCheckCourse.id,
			);
			// Sprint/pace is strictly a Teach-mode knob: never expose learningPace to Practice, Prober, Cold Check, or Course Mock agents.
			const exposeLearningPace = context.agent === "teacher" && !hasActiveMock && !hasActiveColdCheck;
			const detailedTopic = (
				topic: Topic,
				viewOptions: {
					noteMode: "full" | "snippet";
					includeCourseNotes: boolean;
					includeMistakes?: boolean;
					includePdfPreview?: boolean;
				},
			) => {
				const course = coursesById.get(topic.courseId);
				const examFocus = getExamFocus?.("topic:" + topic.id, topic.courseId);
				const topicImages = getTopicImages?.("topic:" + topic.id, topic.courseId);
				const activeMistakes =
					viewOptions.includeMistakes === true
						? buildCompactMistakesForContext(
								roadmap?.getTopicMistakes?.(topic.id) ?? [],
								SINGLE_TOPIC_MISTAKES_MAX_ENTRIES,
							)
						: [];
				const topicPdfPreview =
					viewOptions.includePdfPreview && course && deps.getCoursePdfPreview
						? (source: CourseSourceRef) =>
								deps.getCoursePdfPreview!(course.id, source, {
									topicKeywords: [
										topic.title,
										topic.notes,
										...(topic.sourceAnchors ?? []).map((a) => a.heading ?? a.note ?? ""),
									],
									sourceAnchors: topic.sourceAnchors,
								})
						: undefined;
				return {
					...buildDetailedTopicView(
						{ ...topic, linkedSessionIds: [...sessionIdsForTopic(topic)] },
						course?.name ?? "",
						course?.examDate ?? "",
						metricsByCourse[topic.courseId],
						sessionMap,
						propMap,
						propIdsByChat,
						includeNotes,
						course?.sources,
						{
							noteMode: viewOptions.noteMode,
							includeCourseNotes: viewOptions.includeCourseNotes,
							courseNotes: course?.courseNotes,
							learningDepth: course?.learningDepth,
							learningPace: exposeLearningPace ? course?.learningPace : undefined,
							...(topicPdfPreview ? { getPdfPreview: topicPdfPreview } : {}),
						},
					),
					...(examFocus ? { examFocus } : {}),
					...(topicImages && topicImages.length > 0 ? { topicImages } : {}),
					...(activeMistakes.length > 0 ? { activeMistakes } : {}),
				};
			};
			const currentLinked = state.topics.filter((t) => sessionIdsForTopic(t).includes(context.chatId));
			const currentLinkedPaths = findLinkedPathNodes(visiblePaths, state, context.chatId, roadmap?.attachedPathNodes);
			const requestedScope = params.scope ?? "auto";
			const resolvedScope =
				requestedScope === "auto"
					? currentLinked.length > 0 || currentLinkedPaths.length > 0 || hasActiveMock || hasActiveColdCheck
						? "linked"
						: "today"
					: requestedScope;

			const buildCourseOverview = (includePdfPreview: boolean) =>
				state.courses.map((c) => {
					const m = metricsByCourse[c.id]!;
					const gps = gpsByContainer.get(c.id) ?? null;
					const compactSources = summarizeCourseSources(
						c.sources,
						includePdfPreview && deps.getCoursePdfPreview
							? { getPdfPreview: (source) => deps.getCoursePdfPreview!(c.id, source) }
							: undefined,
					);
					return {
						courseId: c.id,
						name: c.name,
						examDate: c.examDate,
						daysUntilExam: m.daysUntilExam,
						paceStatus: m.paceStatus,
						understoodTopics: m.understoodTopics,
						totalTopics: m.totalTopics,
						dailyQuota: m.dailyQuota,
						progressPct: m.progressPct,
						questionBankCount: courseQuestionCount(c.id, c.linkedPathId),
						...(c.learningDepth ? { learningDepth: c.learningDepth } : {}),
						...(exposeLearningPace && c.learningPace ? { learningPace: c.learningPace } : {}),
						...(compactSources ? { sources: compactSources } : {}),
						...(gps ? { gpsStatus: gps } : {}),
					};
				});
			const courseOverview = buildCourseOverview(resolvedScope === "overview");

			const learningPathsOverview = visiblePaths.map((sp) => {
				const gps = gpsByContainer.get(sp.id) ?? null;
				return {
					pathId: sp.id,
					title: sp.title,
					goal: sp.goal,
					examDate: sp.config.examDate,
					daysUntilExam: sp.daysUntilExam,
					dailyTarget: sp.config.dailyTarget,
					dailyTeachQuota: sp.dailyTeachQuota,
					totalNodes: sp.totalNodes,
					secureNodes: sp.secureNodes,
					dueNodes: sp.dueNodes,
					unstartedNodes: sp.unstartedNodes,
					questionBankCount: countByContainer?.[sp.id] ?? 0,
					...(gps ? { gpsStatus: gps } : {}),
				};
			});

			let payload: Record<string, unknown>;
			let summaryText: string;

			if (resolvedScope === "linked") {
				const detailedPathNodes = currentLinkedPaths.map((m) => {
					const gps = gpsByContainer.get(m.gpsContainerId) ?? null;
					const examFocus = getExamFocus?.("lp:" + m.pathId + ":" + m.node.id, m.pathId);
					const topicImages = getTopicImages?.("lp:" + m.pathId + ":" + m.node.id, m.pathId);
					const nodeMistakes = buildCompactMistakesForContext(
						roadmap?.getPathNodeMistakes?.(m.pathId, m.node.id) ?? [],
						SINGLE_TOPIC_MISTAKES_MAX_ENTRIES,
					);
					return {
						pathId: m.pathId,
						pathTitle: m.pathTitle,
						moduleTitle: m.moduleTitle,
						nodeId: m.node.id,
						title: m.node.title,
						goal: m.node.goal,
						sourceAnchor: m.node.sourceAnchor,
						progression: m.node.progression,
						examDate: m.examDate,
						daysUntilExam: m.daysUntilExam,
						activeErrors: m.node.activeErrors,
						...(nodeMistakes.length > 0 ? { activeMistakes: nodeMistakes } : {}),
						...(examFocus ? { examFocus } : {}),
						...(topicImages && topicImages.length > 0 ? { topicImages } : {}),
						gpsStatus: gps,
					};
				});
				if (hasActiveMock && activeMockLink && activeMockCourse) {
					const mockDetailedTopics = activeMockTopics.map((topic) => ({
						...detailedTopic(topic, {
							noteMode: "snippet",
							includeCourseNotes: false,
							includeMistakes: false,
							includePdfPreview: false,
						}),
						targetKey: "topic:" + topic.id,
					}));
					const mockMistakes = buildCompactMistakesForContext(
						roadmap?.getCourseMistakes?.(activeMockCourse.id, {
							selectedTopicIds: activeMockTopics.map((t) => t.id),
							mistakeWindow: activeMockLink.mistakeWindow,
						}) ?? [],
						COURSE_MOCK_MISTAKES_MAX_ENTRIES,
					);
					const mockMetrics = metricsByCourse[activeMockCourse.id];
					const mockKeywords = activeMockTopics.map((t) => t.title);
					const mockAnchors = activeMockTopics.flatMap((t) => t.sourceAnchors ?? []);
					const compactSources = summarizeCourseSources(
						activeMockCourse.sources,
						deps.getCoursePdfPreview
							? {
									getPdfPreview: (source) =>
										deps.getCoursePdfPreview!(activeMockCourse.id, source, {
											topicKeywords: mockKeywords,
											sourceAnchors: mockAnchors,
										}),
								}
							: undefined,
					);
					payload = {
						scope: "linked",
						todayIso,
						chatId: context.chatId,
						mockSession: {
							courseId: activeMockCourse.id,
							courseName: activeMockCourse.name,
							examDate: activeMockCourse.examDate,
							daysUntilExam: mockMetrics?.daysUntilExam ?? null,
							mode: activeMockLink.mode,
							questionCount: activeMockLink.questionCount,
							mistakeWindow: activeMockLink.mistakeWindow,
							topicIds: activeMockTopics.map((t) => t.id),
						},
						course: {
							courseId: activeMockCourse.id,
							name: activeMockCourse.name,
							examDate: activeMockCourse.examDate,
							metrics: mockMetrics,
							...(activeMockCourse.learningDepth ? { learningDepth: activeMockCourse.learningDepth } : {}),
							...(includeNotes && activeMockCourse.courseNotes ? { courseNotes: activeMockCourse.courseNotes } : {}),
							...(compactSources ? { sources: compactSources } : {}),
							questionBankCount: courseQuestionCount(activeMockCourse.id, activeMockCourse.linkedPathId),
						},
						linkedTopics: mockDetailedTopics,
						linkedPathNodes: detailedPathNodes,
						...(mockMistakes.length > 0 ? { activeMistakes: mockMistakes } : {}),
						coursesOverview: courseOverview,
						learningPathsOverview,
					};
					summaryText = `Vizsga-főpróba: ${activeMockCourse.name} (${activeMockTopics.length} tétel)`;
				} else if (hasActiveColdCheck && activeColdCheckLink && activeColdCheckCourse && activeColdCheckTopic) {
					const progress = deps.getColdCheckProgress?.(context.chatId);
					const concludedItems = progress ? Math.max(0, Math.floor(progress.concludedItems)) : 0;
					const remainingItems = Math.max(0, activeColdCheckLink.maxItems - concludedItems);
					const mustWrapUp = concludedItems >= activeColdCheckLink.maxItems;
					const detailedColdTopic = detailedTopic(activeColdCheckTopic, {
						noteMode: "full",
						includeCourseNotes: true,
						includeMistakes: true,
						includePdfPreview: true,
					});
					payload = {
						scope: "linked",
						todayIso,
						chatId: context.chatId,
						coldCheckSession: {
							topicId: activeColdCheckTopic.id,
							courseId: activeColdCheckCourse.id,
							maxItems: activeColdCheckLink.maxItems,
							targetMinutes: activeColdCheckLink.targetMinutes,
							concludedItems,
							remainingItems,
							mustWrapUp,
						},
						linkedTopics: [detailedColdTopic],
						linkedPathNodes: detailedPathNodes,
						coursesOverview: courseOverview,
						learningPathsOverview,
					};
					summaryText = `Hideg próba: ${activeColdCheckTopic.title} (${concludedItems}/${activeColdCheckLink.maxItems})`;
				} else {
					const linkedNoteMode = currentLinked.length === 1 ? "full" : "snippet";
					const detailed = currentLinked.map((topic) =>
						detailedTopic(topic, {
							noteMode: linkedNoteMode,
							includeCourseNotes: true,
							includeMistakes: true,
							includePdfPreview: currentLinked.length <= 3,
						}),
					);
					payload = {
						scope: "linked",
						todayIso,
						chatId: context.chatId,
						linkedTopics: detailed,
						linkedPathNodes: detailedPathNodes,
						coursesOverview: courseOverview,
						learningPathsOverview,
					};
					const totalLinked = detailed.length + detailedPathNodes.length;
					summaryText = totalLinked > 0 ? `Kötött téma (${totalLinked} db)` : "Nincs kötött téma";
				}
			} else if (resolvedScope === "today") {
				const MAX_TODAY_PRACTICE_CONTEXT_ROWS = 20;
				const focus: Array<Record<string, unknown> & { topicId: string }> = buildTodayFocus(
					state.courses,
					state.topics,
					metricsByCourse,
				).map((item) => ({
					courseId: item.courseId,
					courseName: item.courseName,
					examDate: item.examDate,
					daysUntilExam: item.daysUntilExam,
					paceStatus: item.paceStatus,
					topicId: item.topic.id,
					title: item.topic.title,
					status: item.topic.status,
					confidence: item.topic.confidence,
					confidenceLabel: getConfidenceEntry(item.topic.confidence).label,
					...(includeNotes && item.topic.notes ? formatContextTopicNotes(item.topic.notes, "snippet") : {}),
				}));
				const focusByTopicId = new Map<string, Record<string, unknown> & { topicId: string }>(
					focus.map((entry) => [entry.topicId, entry]),
				);
				const topicsById = new Map<string, Topic>(state.topics.map((t) => [t.id, t]));
				const allPracticeRows = roadmap?.todayPracticeRows ?? [];
				const cappedPracticeRows = allPracticeRows.slice(0, MAX_TODAY_PRACTICE_CONTEXT_ROWS);
				const todayPracticeTruncated = allPracticeRows.length > MAX_TODAY_PRACTICE_CONTEXT_ROWS;

				for (const row of cappedPracticeRows) {
					if (row.target.kind !== "topic") continue;
					const existing = focusByTopicId.get(row.target.topicId);
					if (existing) {
						existing.fsrsDueToday = true;
						if (row.reasonTag) {
							existing.reasonTag = row.reasonTag;
						}
						continue;
					}
					const topic = topicsById.get(row.target.topicId);
					if (!topic) continue;
					const course = coursesById.get(topic.courseId);
					const metrics = course ? metricsByCourse[course.id] : undefined;
					if (!course || !metrics) continue;
					const mergedEntry: Record<string, unknown> & { topicId: string } = {
						courseId: course.id,
						courseName: course.name,
						examDate: course.examDate,
						daysUntilExam: metrics.daysUntilExam,
						paceStatus: metrics.paceStatus,
						topicId: topic.id,
						title: topic.title,
						status: topic.status,
						confidence: topic.confidence,
						confidenceLabel: getConfidenceEntry(topic.confidence).label,
						...(includeNotes && topic.notes ? formatContextTopicNotes(topic.notes, "snippet") : {}),
						fsrsDueToday: true,
						...(row.reasonTag ? { reasonTag: row.reasonTag } : {}),
					};
					focus.push(mergedEntry);
					focusByTopicId.set(topic.id, mergedEntry);
				}

				const todayPractice = cappedPracticeRows.map((row) => ({
					targetKey: row.targetKey,
					kind: row.target.kind,
					...(row.target.kind === "topic"
						? { topicId: row.target.topicId }
						: { pathId: row.target.pathId, nodeId: row.target.nodeId }),
					title: row.title,
					containerName: row.containerName,
					daysUntilExam: row.daysUntilExam,
					reasonTag: row.reasonTag,
					activeMistakeCount: row.activeMistakeCount,
					openRetestCount: row.openRetestCount,
				}));

				payload = {
					scope: "today",
					todayIso,
					todayFocus: focus,
					...(todayPractice.length > 0 ? { todayPractice } : {}),
					...(todayPracticeTruncated
						? { todayPracticeTotalCount: allPracticeRows.length, todayPracticeTruncated: true }
						: {}),
					coursesOverview: courseOverview,
					learningPathsOverview,
				};
				summaryText = `Mai fókusz (${focus.length} tétel, ${learningPathsOverview.length} Learning Path)`;
			} else if (resolvedScope === "overview") {
				payload = {
					scope: "overview",
					todayIso,
					courses: courseOverview,
					learningPaths: learningPathsOverview,
				};
				summaryText = `Áttekintés (${courseOverview.length} tantárgy, ${learningPathsOverview.length} Learning Path)`;
			} else if (resolvedScope === "course") {
				const q = params.query?.trim().toLowerCase() ?? "";
				const targetCourse =
					(params.courseId ? coursesById.get(params.courseId) : undefined) ??
					(q ? state.courses.find((c) => c.name.toLowerCase().includes(q)) : undefined);
				if (!targetCourse) {
					payload = {
						scope: "course",
						todayIso,
						found: false,
						message: "Nem található ilyen tantárgy.",
						coursesOverview: courseOverview,
						learningPathsOverview,
					};
					summaryText = "Tantárgy nem található";
				} else {
					const matchingTopics = state.topics
						.filter((t) => t.courseId === targetCourse.id)
						.filter((t) => (params.statusFilter ? t.status === params.statusFilter : true))
						.filter((t) =>
							q && !targetCourse.name.toLowerCase().includes(q)
								? t.title.toLowerCase().includes(q) || t.notes.toLowerCase().includes(q)
								: true,
						)
						.sort((a, b) => a.order - b.order)
						.map((topic) =>
							detailedTopic(topic, {
								noteMode: "snippet",
								includeCourseNotes: false,
								includeMistakes: false,
								includePdfPreview: false,
							}),
						);
					const {
						courseNotes: targetCourseNotes,
						learningPace: targetLearningPace,
						sources: targetCourseSources,
						...targetCourseRest
					} = targetCourse;
					const compactCourseSources = summarizeCourseSources(
						targetCourseSources,
						deps.getCoursePdfPreview
							? {
									getPdfPreview: (source) =>
										deps.getCoursePdfPreview!(targetCourse.id, source, q ? { topicKeywords: q } : undefined),
								}
							: undefined,
					);
					const courseMistakes = buildCompactMistakesForContext(
						roadmap?.getCourseMistakes?.(targetCourse.id, { mistakeWindow: "active_14d" }) ?? [],
						COURSE_MOCK_MISTAKES_MAX_ENTRIES,
					);
					payload = {
						scope: "course",
						todayIso,
						found: true,
						course: {
							...targetCourseRest,
							...(compactCourseSources ? { sources: compactCourseSources } : {}),
							...(exposeLearningPace && targetLearningPace ? { learningPace: targetLearningPace } : {}),
							...(includeNotes && targetCourseNotes ? { courseNotes: targetCourseNotes } : {}),
							metrics: metricsByCourse[targetCourse.id],
							questionBankCount: courseQuestionCount(targetCourse.id, targetCourse.linkedPathId),
						},
						...(courseMistakes.length > 0 ? { activeMistakes: courseMistakes } : {}),
						topics: matchingTopics,
					};
					summaryText = `${targetCourse.name} (${matchingTopics.length} tétel)`;
				}
			} else {
				const q = params.query?.trim().toLowerCase() ?? "";
				let matched: Topic[] = [];
				if (params.topicId) {
					const found = state.topics.find((t) => t.id === params.topicId);
					if (found) matched = [found];
				} else if (q) {
					matched = state.topics
						.filter((t) => t.title.toLowerCase().includes(q) || t.notes.toLowerCase().includes(q))
						.filter((t) => (params.statusFilter ? t.status === params.statusFilter : true))
						.slice(0, 20);
				}
				const topicNoteMode = matched.length === 1 ? "full" : "snippet";
				const detailed = matched.map((topic) =>
					detailedTopic(topic, {
						noteMode: topicNoteMode,
						includeCourseNotes: true,
						includeMistakes: true,
						includePdfPreview: matched.length <= 3,
					}),
				);
				payload = {
					scope: "topic",
					todayIso,
					found: detailed.length > 0,
					topics: detailed,
				};
				summaryText = detailed.length > 0 ? `Tétel lekérve (${detailed.length} db)` : "Tétel nem található";
			}

			return {
				content: [{ type: "text", text: JSON.stringify({ confidenceScale: 10, ...payload }, null, 2) }],
				details: {
					scope: resolvedScope,
					summary: summaryText,
					linkedCount:
						(hasActiveMock
							? activeMockTopics.length
							: hasActiveColdCheck
								? 1
								: currentLinked.length) + currentLinkedPaths.length,
					courseCount: state.courses.length,
					learningPathCount: visiblePaths.length,
					topicCount: state.topics.length,
				},
			};
		},
	};

	const tools: NativeTool[] = [getContextTool];

	if ((context.agent === "practice" || context.agent === "teacher") && deps.sampleQuestions) {
		const sampleFn = deps.sampleQuestions;
		const sampleQuestionsTool: NativeTool = {
			name: "exam_planner_sample_questions",
			label: "Vizsgakérdés-minták lekérése",
			description:
				"További rotált valódi vizsgakérdés-mintákat ad vissza egy tételhez (targetKey: topic:<id> vagy lp:<pathId>:<nodeId>), opcionális kérdéstípus-szűréssel és excludeIds kihagyással. Ha a kérdéshez kép tartozik, visszaadja a show_image eszközzel megjeleníthető showImageUri mezőt is.",
			parameters: SAMPLE_QUESTIONS_SCHEMA as unknown as NativeTool["parameters"],
			async execute(_toolCallId: string, rawParams: unknown, signal?: AbortSignal) {
				if (signal?.aborted) throw new Error("Művelet megszakítva.");
				const params = (rawParams && typeof rawParams === "object" ? rawParams : {}) as {
					targetKey?: unknown;
					count?: unknown;
					questionType?: unknown;
					excludeIds?: unknown;
				};
				if (typeof params.targetKey !== "string" || !params.targetKey.trim() || params.targetKey.trim().length > 256) {
					throw new Error("Hiányzó vagy érvénytelen targetKey.");
				}
				let count = 3;
				if (params.count !== undefined) {
					if (typeof params.count !== "number" || !Number.isInteger(params.count) || params.count < 1 || params.count > 6) {
						throw new Error("A count paraméter 1 és 6 közötti egész szám legyen.");
					}
					count = params.count;
				}
				let questionType: string | undefined;
				if (params.questionType !== undefined) {
					if (typeof params.questionType !== "string" || !params.questionType.trim()) {
						throw new Error("Érvénytelen questionType.");
					}
					questionType = params.questionType.trim().slice(0, 80);
				}
				let excludeIds: string[] | undefined;
				if (params.excludeIds !== undefined) {
					if (!Array.isArray(params.excludeIds) || params.excludeIds.some((id) => typeof id !== "string")) {
						throw new Error("Az excludeIds karakterlánc-tömb kell legyen.");
					}
					excludeIds = params.excludeIds
						.map((id) => id.trim())
						.filter((id) => id.length > 0 && id.length <= 128)
						.slice(0, 200);
				}

				const result = sampleFn({
					targetKey: params.targetKey.trim(),
					count,
					...(questionType ? { questionType } : {}),
					...(excludeIds && excludeIds.length > 0 ? { excludeIds } : {}),
				});

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
					details: {
						targetKey: result.targetKey,
						returnedCount: result.returnedCount,
						totalMatching: result.totalMatching,
					},
				};
			},
		};
		tools.push(sampleQuestionsTool);
	}

	if (deps.searchSource) {
		const searchFn = deps.searchSource;
		const searchSourceTool: NativeTool = {
			name: "exam_planner_search_source",
			label: "Forrás keresése",
			description:
				"Keres a tantárgy kanonikus, indexelt forrásaiban (jegyzetek, PDF-ek). Legfeljebb 5 tömör találatot ad vissza fejezet/oldalszám hivatkozással és max. 300 karakteres részlettel. Ha nincs megadva containerId vagy sourceId, az aktív csatolt kurzus forrásaiban keres.",
			parameters: SEARCH_SOURCE_SCHEMA as unknown as NativeTool["parameters"],
			async execute(_toolCallId: string, rawParams: unknown, signal?: AbortSignal) {
				if (signal?.aborted) throw new Error("Művelet megszakítva.");
				const params = (rawParams && typeof rawParams === "object" ? rawParams : {}) as {
					containerId?: unknown;
					sourceId?: unknown;
					query?: unknown;
					limit?: unknown;
				};
				if (typeof params.query !== "string" || !params.query.trim() || params.query.trim().length > 300) {
					throw new Error("Hiányzó vagy érvénytelen query (1..300 karakter).");
				}
				let containerId: string | undefined;
				if (params.containerId !== undefined) {
					if (typeof params.containerId !== "string" || !params.containerId.trim() || params.containerId.trim().length > 128) {
						throw new Error("Érvénytelen containerId.");
					}
					containerId = params.containerId.trim();
				}
				let sourceId: string | undefined;
				if (params.sourceId !== undefined) {
					if (typeof params.sourceId !== "string" || !params.sourceId.trim() || params.sourceId.trim().length > 128) {
						throw new Error("Érvénytelen sourceId.");
					}
					sourceId = params.sourceId.trim();
				}
				let limit = 5;
				if (params.limit !== undefined) {
					if (typeof params.limit !== "number" || !Number.isInteger(params.limit) || params.limit < 1 || params.limit > 5) {
						throw new Error("A limit 1 és 5 közötti egész szám legyen.");
					}
					limit = params.limit;
				}

				const result = searchFn({
					chatId: context.chatId,
					...(containerId ? { containerId } : {}),
					...(sourceId ? { sourceId } : {}),
					query: params.query.trim(),
					limit,
				});

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
					details: {
						query: result.query,
						hitCount: result.hits.length,
						searchedSourceCount: result.searchedSourceCount,
					},
				};
			},
		};
		tools.push(searchSourceTool);
	}

	if (deps.readSection) {
		const readFn = deps.readSection;
		let strictBoundCourse: Course | undefined;
		let strictBoundTopics: Topic[] = [];
		if (hasSnapshotColdCheck && snapshotColdCheckCourse && snapshotColdCheckTopic) {
			strictBoundCourse = snapshotColdCheckCourse;
			strictBoundTopics = [snapshotColdCheckTopic];
		} else if (hasSnapshotMock && snapshotMockCourse) {
			strictBoundCourse = snapshotMockCourse;
			const mockTopicSet = new Set(snapshotMockTopicIds);
			strictBoundTopics = snapshotState.topics.filter((t) => mockTopicSet.has(t.id));
		} else if (linkedTopics.length > 0) {
			const linkedCourseIds = new Set(linkedTopics.map((t) => t.courseId));
			if (linkedCourseIds.size === 1) {
				strictBoundCourse = courseMap.get([...linkedCourseIds][0]!);
				strictBoundTopics = linkedTopics;
			}
		}
		const readSectionTool: NativeTool = {
			name: "exam_planner_read_section",
			label: "Forrásszakasz olvasása",
			description: buildReadSectionDescription(strictBoundCourse, strictBoundTopics),
			parameters: READ_SECTION_SCHEMA as unknown as NativeTool["parameters"],
			async execute(_toolCallId: string, rawParams: unknown, signal?: AbortSignal) {
				if (signal?.aborted) throw new Error("Művelet megszakítva.");
				const params = (rawParams && typeof rawParams === "object" ? rawParams : {}) as {
					sourceId?: unknown;
					heading?: unknown;
					pageStart?: unknown;
					pageEnd?: unknown;
					maxChars?: unknown;
					offsetChars?: unknown;
				};
				if (typeof params.sourceId !== "string" || !params.sourceId.trim() || params.sourceId.trim().length > 128) {
					throw new Error("Hiányzó vagy érvénytelen sourceId.");
				}
				let heading: string | undefined;
				if (params.heading !== undefined) {
					if (typeof params.heading !== "string" || !params.heading.trim() || params.heading.trim().length > 300) {
						throw new Error("Érvénytelen heading.");
					}
					heading = params.heading.trim();
				}
				let pageStart: number | undefined;
				if (params.pageStart !== undefined) {
					if (typeof params.pageStart !== "number" || !Number.isInteger(params.pageStart) || params.pageStart < 1) {
						throw new Error("A pageStart pozitív egész szám legyen.");
					}
					pageStart = params.pageStart;
				}
				let pageEnd: number | undefined;
				if (params.pageEnd !== undefined) {
					if (typeof params.pageEnd !== "number" || !Number.isInteger(params.pageEnd) || params.pageEnd < 1) {
						throw new Error("A pageEnd pozitív egész szám legyen.");
					}
					pageEnd = params.pageEnd;
				}
				if (pageStart !== undefined && pageEnd !== undefined && pageEnd < pageStart) {
					throw new Error("A pageEnd nem lehet kisebb, mint a pageStart.");
				}
				let maxChars: number | undefined;
				if (params.maxChars !== undefined) {
					if (typeof params.maxChars !== "number" || !Number.isInteger(params.maxChars) || params.maxChars < 1) {
						throw new Error("A maxChars pozitív egész szám legyen.");
					}
					maxChars = Math.min(HARD_SECTION_MAX_CHARS, params.maxChars);
				}
				let offsetChars: number | undefined;
				if (params.offsetChars !== undefined) {
					if (typeof params.offsetChars !== "number" || !Number.isInteger(params.offsetChars) || params.offsetChars < 0) {
						throw new Error("Az offsetChars nemnegatív egész szám legyen.");
					}
					offsetChars = params.offsetChars;
				}

				const result = readFn({
					sourceId: params.sourceId.trim(),
					...(heading ? { heading } : {}),
					...(pageStart !== undefined ? { pageStart } : {}),
					...(pageEnd !== undefined ? { pageEnd } : {}),
					...(maxChars !== undefined ? { maxChars } : {}),
					...(offsetChars !== undefined ? { offsetChars } : {}),
				});

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
					details: {
						sourceId: result.sourceId,
						sourceTitle: result.sourceTitle,
						...(result.pdfUri ? { pdfUri: result.pdfUri } : {}),
						...(result.heading ? { heading: result.heading } : {}),
						...(result.pageStart !== undefined ? { pageStart: result.pageStart } : {}),
						...(result.pageEnd !== undefined ? { pageEnd: result.pageEnd } : {}),
						truncated: result.truncated,
						returnedChars: result.content.length,
						totalMatchedChars: result.totalMatchedChars,
						...(result.nextOffsetChars !== undefined ? { nextOffsetChars: result.nextOffsetChars } : {}),
						...(result.remainingChars !== undefined ? { remainingChars: result.remainingChars } : {}),
						...(result.sourceLayer ? { sourceLayer: result.sourceLayer } : {}),
						...(result.figures && result.figures.length > 0 ? { figureCount: result.figures.length } : {}),
						...(result.pageQualityWarnings && result.pageQualityWarnings.length > 0
							? { warningPageCount: result.pageQualityWarnings.length }
							: {}),
					},
				};
			},
		};
		tools.push(readSectionTool);
	}

	// B1 / lh-v82: propose_progress teacher és practice ágens esetén ÉS >= 1 manuális kurzus esetén (prober read-only; 0 idegen plugin írás!)
	if ((context.agent !== "teacher" && context.agent !== "practice") || snapshotState.courses.length === 0) {
		return tools;
	}

	let proposeProgressDescription =
		"Jóváhagyásra váró haladás-frissítési javaslatot készít egy vizsgatételhez (inline kártya a tanulónak). A tervezőt csak jóváhagyás után módosítja; azonos chat+tétel ismételt hívása automatikusan leváltja a korábbi függő kártyát. Kövesd az aktív mód (Teach vagy Practice) időzítési szabályait.";
	if (hasSnapshotColdCheck && snapshotColdCheckLink) {
		const liveColdProgress = deps.getColdCheckProgress?.(context.chatId);
		const concludedItems = liveColdProgress ? Math.max(0, Math.floor(liveColdProgress.concludedItems)) : 0;
		if (concludedItems >= snapshotColdCheckLink.maxItems) {
			proposeProgressDescription += ` FIGYELEM — HIDEG PRÓBA ZÁRÁSA KÖTELEZŐ: elérted a kitűzött ${snapshotColdCheckLink.maxItems} al-próbás keretet (${concludedItems}/${snapshotColdCheckLink.maxItems} lezárva). NE tegyél fel új feladatot; most zárd le a hideg próbát tömör értékeléssel és az exam_planner_propose_progress meghívásával (coldCheckOutcome megadásával).`;
		}
	}

	const proposeProgressTool: NativeTool = {
		name: "exam_planner_propose_progress",
		label: "Haladás frissítési javaslat",
		description: proposeProgressDescription,
		parameters: PROPOSE_PROGRESS_SCHEMA as unknown as NativeTool["parameters"],
		async execute(toolCallId: string, rawParams: unknown, signal?: AbortSignal) {
			if (signal?.aborted) throw new Error("Művelet megszakítva.");
			const params = (rawParams && typeof rawParams === "object" ? rawParams : {}) as {
				topicId?: unknown;
				proposedStatus?: unknown;
				proposedConfidence?: unknown;
				reason?: unknown;
				noteAppend?: unknown;
				linkCurrentSession?: unknown;
				coldCheckOutcome?: unknown;
				flashcardCandidates?: unknown;
				practiceFocus?: unknown;
				mandatoryMinimumVerified?: unknown;
				deepeningDeferred?: unknown;
			};

			if (typeof params.topicId !== "string" || !params.topicId.trim()) {
				throw new Error("Hiányzó topicId.");
			}
			if (
				typeof params.proposedStatus !== "string" ||
				!(TOPIC_STATUSES as readonly string[]).includes(params.proposedStatus)
			) {
				throw new Error("Érvénytelen proposedStatus.");
			}
			if (!isConfidenceLevel(params.proposedConfidence)) {
				throw new Error("A proposedConfidence 1 és 10 közötti egész szám legyen.");
			}
			if (typeof params.reason !== "string" || !params.reason.trim()) {
				throw new Error("Hiányzó indoklás (reason).");
			}
			const noteAppend = params.noteAppend === undefined ? "" : String(params.noteAppend);
			const linkCurrentSession = params.linkCurrentSession === undefined ? true : Boolean(params.linkCurrentSession);

			let coldCheckOutcome: ColdCheckOutcome | undefined;
			if (params.coldCheckOutcome !== undefined) {
				if (
					typeof params.coldCheckOutcome !== "string" ||
					!(COLD_CHECK_OUTCOMES as readonly string[]).includes(params.coldCheckOutcome)
				) {
					throw new Error('Érvénytelen coldCheckOutcome (elvárt: "green", "isolated_fact_gap" vagy "structural_error").');
				}
				coldCheckOutcome = params.coldCheckOutcome as ColdCheckOutcome;
			}

			let flashcardCandidates: FlashcardCandidate[] | undefined;
			if (params.flashcardCandidates !== undefined) {
				if (!Array.isArray(params.flashcardCandidates)) {
					throw new Error("A flashcardCandidates tömb kell legyen.");
				}
				const cleaned: FlashcardCandidate[] = [];
				for (const item of params.flashcardCandidates) {
					if (cleaned.length >= MAX_PROPOSAL_FLASHCARD_CANDIDATES) break;
					if (!item || typeof item !== "object" || Array.isArray(item)) continue;
					const rec = item as Record<string, unknown>;
					if (typeof rec.front !== "string" || typeof rec.back !== "string") continue;
					const front = rec.front.trim().slice(0, MAX_FLASHCARD_CANDIDATE_FRONT_LEN).trim();
					const back = rec.back.trim().slice(0, MAX_FLASHCARD_CANDIDATE_BACK_LEN).trim();
					if (front && back) {
						cleaned.push({ front, back });
					}
				}
				if (cleaned.length > 0) {
					flashcardCandidates = cleaned;
				}
			}

			let practiceFocus: string | undefined;
			if (params.practiceFocus !== undefined) {
				if (typeof params.practiceFocus !== "string") {
					throw new Error("A practiceFocus szöveg kell legyen.");
				}
				const trimmedFocus = params.practiceFocus.trim().slice(0, MAX_PROPOSAL_PRACTICE_FOCUS_LEN).trim();
				if (trimmedFocus) {
					practiceFocus = trimmedFocus;
				}
			}

			let mandatoryMinimumVerified: boolean | undefined;
			if (params.mandatoryMinimumVerified !== undefined) {
				if (typeof params.mandatoryMinimumVerified !== "boolean") {
					throw new Error("A mandatoryMinimumVerified logikai érték kell legyen.");
				}
				mandatoryMinimumVerified = params.mandatoryMinimumVerified;
			}

			let deepeningDeferred: boolean | undefined;
			if (params.deepeningDeferred !== undefined) {
				if (typeof params.deepeningDeferred !== "boolean") {
					throw new Error("A deepeningDeferred logikai érték kell legyen.");
				}
				deepeningDeferred = params.deepeningDeferred;
			}

			const proposal = await deps.createProposal({
				chatId: context.chatId,
				toolCallId,
				topicId: params.topicId.trim(),
				proposedStatus: params.proposedStatus as TopicStatus,
				proposedConfidence: params.proposedConfidence as ConfidenceLevel,
				reason: params.reason.trim(),
				noteAppend,
				linkCurrentSession,
				...(coldCheckOutcome !== undefined ? { coldCheckOutcome } : {}),
				...(flashcardCandidates !== undefined ? { flashcardCandidates } : {}),
				...(practiceFocus !== undefined ? { practiceFocus } : {}),
				...(mandatoryMinimumVerified !== undefined ? { mandatoryMinimumVerified } : {}),
				...(deepeningDeferred !== undefined ? { deepeningDeferred } : {}),
			});

			const summaryParts: string[] = [
				`Javaslat rögzítve jóváhagyásra (${proposal.id}). A tétel („${proposal.topicTitleSnapshot}”) még NEM módosult; a tanuló az inline kártyán tudja jóváhagyni, szerkeszteni vagy elvetni.`,
			];
			if (proposal.coldCheckOutcome) {
				summaryParts.push(`Hideg próba kimenet: ${proposal.coldCheckOutcome}.`);
			}
			if (proposal.flashcardCandidates && proposal.flashcardCandidates.length > 0) {
				summaryParts.push(`Kártyajelöltek: ${proposal.flashcardCandidates.length} db.`);
			}
			if (proposal.practiceFocus) {
				summaryParts.push(`Gyakorlási fókusz: ${proposal.practiceFocus}`);
			}
			if (proposal.clampedReason) {
				summaryParts.push(
					`Szerver-korlátozás alkalmazva: ${proposal.clampedReason} (végső javasolt állapot: ${STATUS_HU[proposal.proposedStatus]}, ${proposal.proposedConfidence}/10).`,
				);
			}

			return {
				content: [
					{
						type: "text",
						text: summaryParts.join(" "),
					},
				],
				details: {
					confidenceScale: 10,
					proposalId: proposal.id,
					chatId: proposal.chatId,
					courseId: proposal.courseId,
					topicId: proposal.topicId,
					topicTitle: proposal.topicTitleSnapshot,
					courseName: proposal.courseNameSnapshot,
					beforeStatus: proposal.beforeStatus,
					beforeConfidence: proposal.beforeConfidence,
					proposedStatus: proposal.proposedStatus,
					proposedConfidence: proposal.proposedConfidence,
					reason: proposal.reason,
					...(proposal.coldCheckOutcome !== undefined ? { coldCheckOutcome: proposal.coldCheckOutcome } : {}),
					...(proposal.flashcardCandidates && proposal.flashcardCandidates.length > 0
						? { flashcardCandidates: proposal.flashcardCandidates }
						: {}),
					...(proposal.practiceFocus !== undefined ? { practiceFocus: proposal.practiceFocus } : {}),
					...(proposal.mandatoryMinimumVerified !== undefined
						? { mandatoryMinimumVerified: proposal.mandatoryMinimumVerified }
						: {}),
					...(proposal.deepeningDeferred !== undefined ? { deepeningDeferred: proposal.deepeningDeferred } : {}),
					...(proposal.clampedReason !== undefined ? { clampedReason: proposal.clampedReason } : {}),
				},
			};
		},
	};

	tools.push(proposeProgressTool);
	return tools;
}
