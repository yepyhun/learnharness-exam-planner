import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	HARD_SECTION_MAX_CHARS,
	buildMarkdownSourceIndex,
	readIndexedSection,
	searchSourceIndex,
} from "../src/source-index.ts";

describe("source-index: buildMarkdownSourceIndex, searchSourceIndex, readIndexedSection", () => {
	it("parses ATX headings #..#### deterministically and ignores headings inside fenced code blocks", () => {
		const md = [
			"# Bevezetés",
			"Első bekezdés.",
			"```markdown",
			"# Nem valódi címsor",
			"## Ez sem címsor",
			"<!-- page: 99 -->",
			"```",
			"~~~md",
			"### Tilde fence belseje",
			"~~~",
			"## Második fejezet",
			"##### Ötös szint nem indexelt címsor",
			"#hashtag nem címsor",
			"### Alfejezet 2.1",
			"Részletes szöveg.",
			"#### Mély alfejezet ##",
			"Utolsó sor.",
		].join("\n");

		const idx1 = buildMarkdownSourceIndex("src_1", "md", md);
		const idx2 = buildMarkdownSourceIndex("src_1", "md", md);

		assert.deepEqual(idx1, idx2, "index generation must be deterministic");
		assert.equal(idx1.version, 1);
		assert.equal(idx1.sourceId, "src_1");
		assert.equal(idx1.kind, "md");
		assert.equal(idx1.totalChars, md.length);
		assert.match(idx1.sha256, /^[0-9a-f]{64}$/);
		assert.equal(idx1.totalPages, undefined, "page marker inside fence must be ignored");

		assert.deepEqual(
			idx1.sections.map((s) => ({ heading: s.heading, level: s.level })),
			[
				{ heading: "Bevezetés", level: 1 },
				{ heading: "Második fejezet", level: 2 },
				{ heading: "Alfejezet 2.1", level: 3 },
				{ heading: "Mély alfejezet", level: 4 },
			],
		);

		for (const sec of idx1.sections) {
			assert.equal(sec.charLength, sec.endOffset - sec.startOffset);
			const slice = md.slice(sec.startOffset, sec.endOffset);
			assert.ok(slice.includes(sec.heading), `slice for ${sec.heading} must include heading`);
		}
		assert.equal(idx1.sections[0]!.startOffset, 0);
		assert.equal(idx1.sections[idx1.sections.length - 1]!.endOffset, md.length);
	});

	it("preserves exact offsets with CRLF line endings", () => {
		const md = "# Első\r\nSor 1\r\n## Második\r\nSor 2\r\n";
		const idx = buildMarkdownSourceIndex("src_crlf", "md", md);
		assert.equal(idx.sections.length, 2);
		assert.equal(md.slice(idx.sections[0]!.startOffset, idx.sections[0]!.endOffset), "# Első\r\nSor 1\r\n");
		assert.equal(md.slice(idx.sections[1]!.startOffset, idx.sections[1]!.endOffset), "## Második\r\nSor 2\r\n");
	});

	it("recognizes PDF page markers (<!-- page: N -->, ## Page N, [Page N]) and populates pageStart/pageEnd/totalPages", () => {
		const pdfMd = [
			"<!-- page: 1 -->",
			"# Lineáris algebra alapjai",
			"A vektorterek axiómái és alapvető tulajdonságai.",
			"<!-- page: 2 -->",
			"A sajátértékek és sajátvektorok meghatározása.",
			"## Page 3",
			"Ortogonális bázisok és Gram-Schmidt eljárás.",
			"[Page 4]",
			"Szimmetrikus mátrixok diagonalizálása.",
		].join("\n");

		const idx = buildMarkdownSourceIndex("pdf_1", "pdf", pdfMd);
		assert.equal(idx.totalPages, 4);

		const s0 = idx.sections[0]!;
		assert.equal(s0.heading, "Lineáris algebra alapjai");
		assert.equal(s0.pageStart, 1);
		assert.equal(s0.pageEnd, 2);

		const s1 = idx.sections[1]!;
		assert.equal(s1.heading, "Page 3");
		assert.equal(s1.pageStart, 3);
		assert.equal(s1.pageEnd, 4);

		const page2Only = readIndexedSection(idx, pdfMd, { pageStart: 2, pageEnd: 2 });
		assert.equal(page2Only.pageStart, 2);
		assert.equal(page2Only.pageEnd, 2);
		assert.ok(page2Only.content.includes("sajátértékek"));
		assert.ok(!page2Only.content.includes("axiómái"));
		assert.ok(!page2Only.content.includes("Ortogonális"));

		const pages3to4 = readIndexedSection(idx, pdfMd, { pageStart: 3, pageEnd: 4 });
		assert.equal(pages3to4.pageStart, 3);
		assert.equal(pages3to4.pageEnd, 4);
		assert.ok(pages3to4.content.includes("Ortogonális"));
		assert.ok(pages3to4.content.includes("diagonalizálása"));
	});

	it("creates root or page-based sections when document has no headings (never empty for non-empty text)", () => {
		const plain = "Ez egy címsor nélküli jegyzet a differenciálegyenletekről.";
		const plainIdx = buildMarkdownSourceIndex("plain_1", "md", plain);
		assert.equal(plainIdx.sections.length, 1);
		assert.equal(plainIdx.sections[0]!.startOffset, 0);
		assert.equal(plainIdx.sections[0]!.endOffset, plain.length);
		assert.equal(plainIdx.sections[0]!.charLength, plain.length);

		const pageOnly = "<!-- page: 1 -->\nElső oldal tartalma.\n<!-- page: 2 -->\nMásodik oldal tartalma.";
		const pageIdx = buildMarkdownSourceIndex("pdf_pages", "pdf", pageOnly);
		assert.equal(pageIdx.totalPages, 2);
		assert.equal(pageIdx.sections.length, 2);
		assert.equal(pageIdx.sections[0]!.pageStart, 1);
		assert.equal(pageIdx.sections[1]!.pageStart, 2);

		const p2 = readIndexedSection(pageIdx, pageOnly, { pageStart: 2, pageEnd: 2 });
		assert.ok(p2.content.includes("Második oldal"));
		assert.ok(!p2.content.includes("Első oldal"));

		const emptyIdx = buildMarkdownSourceIndex("empty_1", "md", "");
		assert.equal(emptyIdx.sections.length, 0);
		assert.equal(emptyIdx.totalChars, 0);
	});

	it("searches case-insensitively with Hungarian NFD accent folding, higher heading weight, limit clamp, and <=300 char snippets", () => {
		const longBody = `${"Töltelékszöveg ".repeat(40)}Itt szerepel a hőmérséklet-egyensúly működésének részletes leírása.${" További szöveg".repeat(40)}`;
		const md = [
			"# Általános fizika",
			longBody,
			"## Hőmérséklet-egyensúly működése és törvényei",
			"A termodinamika főtételei meghatározzák az energiaátadás irányát.",
			"## Összetett függvények deriválása",
			"Láncszabály alkalmazása többváltozós analízisben.",
		].join("\n");

		const idx = buildMarkdownSourceIndex("phys_1", "md", md);
		const hits = searchSourceIndex(idx, md, "homerseklet egyensuly mukodese", 5);
		assert.equal(hits.length, 2);
		assert.equal(
			hits[0]!.heading,
			"Hőmérséklet-egyensúly működése és törvényei",
			"heading match must outrank body-only match",
		);
		assert.ok(hits[0]!.score > hits[1]!.score);
		for (const hit of hits) {
			assert.equal(hit.sourceId, "phys_1");
			assert.ok(hit.snippet.length > 0 && hit.snippet.length <= 300, `snippet length=${hit.snippet.length}`);
		}
		assert.ok(hits[1]!.snippet.toLowerCase().includes("hőmérséklet"));

		const accentedHits = searchSourceIndex(idx, md, "osszetett fuggvenyek");
		assert.equal(accentedHits.length, 1);
		assert.equal(accentedHits[0]!.heading, "Összetett függvények deriválása");

		// Limit clamping: 1..10
		const manySections = Array.from({ length: 15 }, (_, i) => `## Tétel ${i + 1}\nKözös kulcsszó alfa.`).join("\n");
		const manyIdx = buildMarkdownSourceIndex("many", "md", manySections);
		assert.equal(searchSourceIndex(manyIdx, manySections, "alfa", 99).length, 10);
		assert.equal(searchSourceIndex(manyIdx, manySections, "alfa", 0).length, 1);
		assert.equal(searchSourceIndex(manyIdx, manySections, "   ").length, 0);
	});

	it("reads sections by exact/accent-insensitive heading with child inclusion and clean maxChars truncation (default 12000, adaptive fit 16000, hard cap 20000)", () => {
		const md = [
			"# Gráf",
			"Alapvető leírás.",
			"## Feszítőfák",
			"Kruskal és Prim algoritmus.",
			"# Gráfelmélet",
			"Euler-kör és Hamilton-út.",
		].join("\n");
		const idx = buildMarkdownSourceIndex("alg_1", "md", md);

		// Exact match beats substring ("Gráf" vs "Gráfelmélet") and includes child subsection
		const graph = readIndexedSection(idx, md, { heading: "Gráf" });
		assert.equal(graph.heading, "Gráf");
		assert.ok(graph.content.includes("Alapvető leírás."));
		assert.ok(graph.content.includes("Kruskal és Prim algoritmus."));
		assert.ok(!graph.content.includes("Euler-kör és Hamilton-út."));
		assert.equal(graph.truncated, false);

		// Accent-insensitive substring match
		const sub = readIndexedSection(idx, md, { heading: "feszitofak" });
		assert.equal(sub.heading, "Feszítőfák");
		assert.ok(sub.content.includes("Kruskal"));
		assert.ok(!sub.content.includes("Alapvető leírás."));

		// Default 12000 (for > 16000 adaptive fit) and hard cap 20000 with clean line/paragraph truncation
		const paragraphs = Array.from(
			{ length: 260 },
			(_, i) => `Bekezdés ${i + 1}: ${"tartalom ".repeat(15)}vége.`,
		).join("\n\n");
		const hugeMd = `# Hosszú fejezet\n\n${paragraphs}`;
		const hugeIdx = buildMarkdownSourceIndex("huge_1", "md", hugeMd);

		const defRes = readIndexedSection(hugeIdx, hugeMd, { heading: "Hosszú fejezet" });
		assert.equal(defRes.truncated, true);
		assert.ok(defRes.content.length <= 12000);
		assert.equal(defRes.totalMatchedChars, hugeMd.length);
		assert.ok(defRes.content.endsWith("vége."), "must truncate cleanly at paragraph/line boundary");

		const cappedRes = readIndexedSection(hugeIdx, hugeMd, { heading: "Hosszú fejezet", maxChars: 50000 });
		assert.equal(cappedRes.truncated, true);
		assert.ok(cappedRes.content.length <= 20000);
		assert.ok(cappedRes.content.length > 12000);

		const missing = readIndexedSection(idx, md, { heading: "Nem létező fejezet" });
		assert.equal(missing.content, "");
		assert.equal(missing.truncated, false);
		assert.equal(missing.totalMatchedChars, 0);
	});

	it("BLOCKER-2 regression: recognizes real host PDF-to-Markdown '--- Page N ---' markers (standalone and with headings)", () => {
		const hostPdfStandalone = [
			"--- Page 1 ---",
			"Első oldal: vektorterek definíciója.",
			"--- Page 2 ---",
			"Második oldal: bázis és dimenzió tételei.",
			"--- Page 3 ---",
			"Harmadik oldal: lineáris leképezések mátrixa.",
		].join("\n");

		const idx = buildMarkdownSourceIndex("host_pdf_1", "pdf", hostPdfStandalone);
		assert.equal(idx.totalPages, 3);
		assert.equal(idx.sections.length, 3);
		assert.equal(idx.sections[0]!.heading, "Page 1");
		assert.equal(idx.sections[1]!.heading, "Page 2");
		assert.equal(idx.sections[2]!.heading, "Page 3");
		assert.ok(idx.sections.every((s) => s.heading !== "Document"), "must not fall back to Document section");

		const p2 = readIndexedSection(idx, hostPdfStandalone, { pageStart: 2, pageEnd: 2 });
		assert.equal(p2.pageStart, 2);
		assert.equal(p2.pageEnd, 2);
		assert.ok(p2.content.includes("bázis és dimenzió"));
		assert.ok(!p2.content.includes("vektorterek"));
		assert.ok(!p2.content.includes("lineáris leképezések"));

		// Mixed with ATX headings and pure leading marker (no spurious Document preamble)
		const hostPdfHeadings = [
			"--- Page 1 ---",
			"# Első témakör",
			"Bevezető sorok.",
			"--- Page 2 ---",
			"Folytatás a második oldalon.",
			"```",
			"--- Page 99 ---",
			"```",
			"--- Page 3 ---",
			"## Második témakör",
			"Záró gondolatok.",
		].join("\n");
		const idxH = buildMarkdownSourceIndex("host_pdf_2", "pdf", hostPdfHeadings);
		assert.equal(idxH.totalPages, 3, "fenced --- Page 99 --- must be ignored");
		assert.equal(idxH.sections.length, 2);
		assert.equal(idxH.sections[0]!.heading, "Első témakör");
		assert.equal(idxH.sections[0]!.pageStart, 1);
		assert.equal(idxH.sections[0]!.pageEnd, 2);
		assert.equal(idxH.sections[1]!.heading, "Második témakör");
		assert.equal(idxH.sections[1]!.pageStart, 3);
		assert.equal(idxH.sections[1]!.pageEnd, 3);
	});

	it("property: 60 deterministic generated Markdown/PDF-marker docs preserve hardCap <= 20000, maxChars, and offset invariants", () => {
		let seed = 0x51a7c3d1;
		const nextU32 = (): number => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed;
		};
		const randInt = (max: number): number => nextU32() % max;
		const words = [
			"analízis",
			"függvény",
			"határérték",
			"sorozat",
			"mátrix",
			"vektor",
			"gráf",
			"polinom",
			"integrál",
			"derivált",
			"összetett",
			"hullámfüggvény",
		];
		const maxCharSamples = [120, 500, 3500, 12000, 20000, 30000];

		for (let docIdx = 0; docIdx < 60; docIdx += 1) {
			const lines: string[] = [];
			const numBlocks = 3 + randInt(10);
			let pageNo = 1;
			const createdHeadings: string[] = [];

			for (let b = 0; b < numBlocks; b += 1) {
				if (randInt(2) === 0) {
					const markerKind = randInt(3);
					if (markerKind === 0) lines.push(`--- Page ${pageNo} ---`);
					else if (markerKind === 1) lines.push(`<!-- page: ${pageNo} -->`);
					else lines.push(`[Page ${pageNo}]`);
					pageNo += 1;
				}
				if (randInt(3) !== 0) {
					const level = 1 + randInt(4);
					const title = `Fejezet ${b + 1} ${words[randInt(words.length)]!}`;
					createdHeadings.push(title);
					lines.push(`${"#".repeat(level)} ${title}`);
				}
				if (randInt(4) === 0) {
					lines.push("```md", "# Hamis címsor", "--- Page 999 ---", "```");
				}
				const paraCount = 1 + randInt(5);
				for (let p = 0; p < paraCount; p += 1) {
					const sentLen = 20 + randInt(120);
					const chunk: string[] = [];
					for (let w = 0; w < sentLen; w += 1) {
						chunk.push(words[randInt(words.length)]!);
					}
					lines.push(chunk.join(" "));
					lines.push("");
				}
			}

			const doc = lines.join("\n");
			const kind: "md" | "pdf" = docIdx % 2 === 0 ? "pdf" : "md";
			const idx = buildMarkdownSourceIndex(`prop_${docIdx}`, kind, doc);

			assert.equal(idx.totalChars, doc.length);
			assert.ok(idx.sections.length >= 1, `doc ${docIdx} must have >=1 section`);
			for (const sec of idx.sections) {
				assert.ok(sec.startOffset >= 0 && sec.endOffset <= doc.length && sec.startOffset <= sec.endOffset);
				assert.equal(sec.charLength, sec.endOffset - sec.startOffset);
			}

			const requestedMax = maxCharSamples[docIdx % maxCharSamples.length]!;
			const effectiveCap = Math.min(requestedMax, HARD_SECTION_MAX_CHARS);

			// Full/default read invariant
			const fullRead = readIndexedSection(idx, doc, { maxChars: requestedMax });
			assert.ok(fullRead.content.length <= HARD_SECTION_MAX_CHARS);
			assert.ok(fullRead.content.length <= effectiveCap);
			assert.equal(fullRead.truncated, fullRead.totalMatchedChars > effectiveCap);

			// Heading read invariant
			if (createdHeadings.length > 0) {
				const h = createdHeadings[randInt(createdHeadings.length)]!;
				const hRead = readIndexedSection(idx, doc, { heading: h, maxChars: requestedMax });
				assert.ok(hRead.content.length <= HARD_SECTION_MAX_CHARS);
				assert.ok(hRead.content.length <= effectiveCap);
				assert.ok(hRead.totalMatchedChars >= hRead.content.length);
			}

			// Page read invariant
			if (idx.totalPages !== undefined && idx.totalPages >= 1) {
				const pStart = 1 + randInt(idx.totalPages);
				const pEnd = Math.min(idx.totalPages, pStart + randInt(2));
				const pRead = readIndexedSection(idx, doc, { pageStart: pStart, pageEnd: pEnd, maxChars: requestedMax });
				assert.ok(pRead.content.length <= HARD_SECTION_MAX_CHARS);
				assert.ok(pRead.content.length <= effectiveCap);
				assert.ok(pRead.totalMatchedChars >= pRead.content.length);
			}
		}
	});
});
