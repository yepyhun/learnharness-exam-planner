import type { ConfidenceLevel, LegacyConfidenceLevel } from "./types.ts";

export type ConfidenceBand = "unstarted" | "passive" | "teach_ready" | "practice_proven" | "mastered";

export interface ConfidenceRubricEntry {
	readonly level: ConfidenceLevel;
	readonly band: ConfidenceBand;
	readonly requiresPractice: boolean;
	readonly label: string;
	readonly criterion: string;
}

export const CONFIDENCE_RUBRIC: readonly ConfidenceRubricEntry[] = [
	{
		level: 1,
		band: "unstarted",
		requiresPractice: false,
		label: "Még nem foglalkoztam vele",
		criterion: "Még nem nyitottad meg a tételt, a címen kívül semmit nem tudsz felidézni belőle.",
	},
	{
		level: 2,
		band: "passive",
		requiresPractice: false,
		label: "Csak átfutottam, pár kulcsszó ismerős",
		criterion: "Egyszer ránéztél vagy hallottál róla: néhány kulcsszó ismerős, de az érdemi tartalmat még nem tudod elmondani.",
	},
	{
		level: 3,
		band: "passive",
		requiresPractice: false,
		label: "Részeket tudok, de még nem áll össze",
		criterion: "Különálló definíciókat vagy tényeket már megnevezel, de az ok-okozati összefüggések és a rendszer még szétesik.",
	},
	{
		level: 4,
		band: "passive",
		requiresPractice: false,
		label: "Jegyzetből értem, fejből még nem megy",
		criterion: "Jegyzetből, magyarázatból vagy feleletválasztós opciókból tisztán érted a logikát, de támpont nélkül elakadsz.",
	},
	{
		level: 5,
		band: "teach_ready",
		requiresPractice: false,
		label: "A vázat fejből tudom, részletek kiesnek",
		criterion: "Üres lapról felidézed a tétel fő gerincét és logikáját, de fontos részletek, értékek vagy kivételek még kiesnek.",
	},
	{
		level: 6,
		band: "teach_ready",
		requiresPractice: false,
		label: "Elmagyarázom, de önálló próba még nincs",
		criterion: "Összefüggően, önállóan el tudod magyarázni a lényeget, de önálló, súgás nélküli vizsgapróbán még nem tesztelted.",
	},
	{
		level: 7,
		band: "practice_proven",
		requiresPractice: true,
		label: "Alapkérdések önállóan mennek, kis hibával",
		criterion: "Önálló hideg vizsgapróbán vagy gyakorláson a standard vizsgakérdéseket vagy a szóbeli alapmenetet megoldod, legfeljebb 1–2 apró pontatlansággal.",
	},
	{
		level: 8,
		band: "practice_proven",
		requiresPractice: true,
		label: "Részletek és csapdák is önállóan mennek",
		criterion: "Önálló gyakorláson a részletkérdéseket, kivételeket és tipikus vizsgacsapdákat is pontosan, súgás nélkül megoldod.",
	},
	{
		level: 9,
		band: "mastered",
		requiresPractice: true,
		label: "Időnyomás alatt és új kérdésnél is biztos",
		criterion: "Új vagy kombinált vizsgaszituációban, időnyomás alatt is gyorsan, strukturáltan és biztosan alkalmazod a tételt.",
	},
	{
		level: 10,
		band: "mastered",
		requiresPractice: true,
		label: "Napok múlva, átnézés nélkül is hibátlan",
		criterion: "Több nap kihagyás után, előzetes átnézés nélkül is hibátlanul felidézed, összekötöd más tételekkel, és másnak is elmagyarázod.",
	},
] as const;

export function isConfidenceLevel(value: unknown): value is ConfidenceLevel {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 10;
}

export function isLegacyConfidence1to5(value: unknown): value is LegacyConfidenceLevel {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5;
}

export function migrateConfidenceV1ToV2(legacy: LegacyConfidenceLevel): ConfidenceLevel {
	return (legacy * 2 - 1) as ConfidenceLevel;
}

export function getConfidenceEntry(level: ConfidenceLevel): ConfidenceRubricEntry {
	return CONFIDENCE_RUBRIC[level - 1]!;
}

export function formatConfidenceCompact(level: ConfidenceLevel): string {
	return `${level}/10`;
}

export function formatConfidenceOption(level: ConfidenceLevel): string {
	const entry = getConfidenceEntry(level);
	return `${level}/10 — ${entry.label}`;
}

export function formatConfidenceTooltip(level: ConfidenceLevel): string {
	const entry = getConfidenceEntry(level);
	return `${level}/10 — ${entry.label}\n${entry.criterion}`;
}

export function formatConfidenceRubricPromptLines(): string {
	return CONFIDENCE_RUBRIC.map((entry) => `  ${entry.level}/10: ${entry.label}`).join("\n");
}
