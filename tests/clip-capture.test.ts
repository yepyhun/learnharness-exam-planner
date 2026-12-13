import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	captureHoverElementDraft,
	captureLiveSelectionDraft,
	captureRangeToDraftBlocks,
	resolveDraftBlocksForUpload,
	serializeDomFragmentToDraftBlocks,
	type CapturedDraftBlock,
	type StudyClipSelectionContext,
} from "../src/clip-capture.ts";

// Minimal DOM implementation tailored for testing the zero-dep DOM -> StudyClipBlock serializer
class TestNode {
	nodeType: number;
	nodeName: string;
	tagName: string;
	nodeValue: string | null = null;
	attrs = new Map<string, string>();
	childNodes: TestNode[] = [];
	parentNode: TestNode | null = null;
	className = "";
	naturalWidth = 0;
	naturalHeight = 0;
	complete = false;

	constructor(nodeType: number, name: string, text?: string) {
		this.nodeType = nodeType;
		this.nodeName = name;
		this.tagName = nodeType === 1 ? name.toUpperCase() : "";
		if (text !== undefined) this.nodeValue = text;
	}

	get children(): TestNode[] {
		return this.childNodes.filter((c) => c.nodeType === 1);
	}

	get textContent(): string {
		if (this.nodeType === 3) return this.nodeValue ?? "";
		return this.childNodes.map((c) => c.textContent).join("");
	}

	set textContent(v: string) {
		if (this.nodeType === 3) {
			this.nodeValue = v;
		} else {
			this.childNodes = v ? [new TestNode(3, "#text", v)] : [];
			for (const c of this.childNodes) c.parentNode = this;
		}
	}

	get classList() {
		return {
			contains: (cls: string) => this.className.split(/\s+/).includes(cls),
		};
	}

	getAttribute(name: string): string | null {
		if (name === "class") return this.className || this.attrs.get("class") || null;
		return this.attrs.get(name) ?? null;
	}

	setAttribute(name: string, value: string): void {
		if (name === "class") this.className = value;
		this.attrs.set(name, value);
	}

	get src(): string {
		return this.attrs.get("src") ?? "";
	}

	get alt(): string {
		return this.attrs.get("alt") ?? "";
	}

	appendChild(child: TestNode): TestNode {
		if (child.nodeType === 11) {
			for (const c of [...child.childNodes]) this.appendChild(c);
			return child;
		}
		if (child.parentNode) child.remove();
		child.parentNode = this;
		this.childNodes.push(child);
		return child;
	}

	insertBefore(child: TestNode, ref: TestNode | null): TestNode {
		if (!ref) return this.appendChild(child);
		if (child.parentNode) child.remove();
		const idx = this.childNodes.indexOf(ref);
		if (idx === -1) return this.appendChild(child);
		child.parentNode = this;
		this.childNodes.splice(idx, 0, child);
		return child;
	}

	remove(): void {
		if (!this.parentNode) return;
		const idx = this.parentNode.childNodes.indexOf(this);
		if (idx !== -1) this.parentNode.childNodes.splice(idx, 1);
		this.parentNode = null;
	}

	replaceWith(...nodes: TestNode[]): void {
		if (!this.parentNode) return;
		const parent = this.parentNode;
		for (const n of nodes) {
			parent.insertBefore(n, this);
		}
		this.remove();
	}

	cloneNode(deep = false): TestNode {
		const copy = new TestNode(this.nodeType, this.nodeName, this.nodeValue ?? undefined);
		copy.className = this.className;
		copy.attrs = new Map(this.attrs);
		copy.naturalWidth = this.naturalWidth;
		copy.naturalHeight = this.naturalHeight;
		copy.complete = this.complete;
		if (deep) {
			for (const c of this.childNodes) {
				copy.appendChild(c.cloneNode(true));
			}
		}
		return copy;
	}

	matches(selector: string): boolean {
		if (this.nodeType !== 1) return false;
		for (const part of selector.split(",").map((s) => s.trim())) {
			if (matchesSingle(this, part)) return true;
		}
		return false;
	}

	closest(selector: string): TestNode | null {
		let cur: TestNode | null = this;
		while (cur) {
			if (cur.nodeType === 1 && cur.matches(selector)) return cur;
			cur = cur.parentNode;
		}
		return null;
	}

	querySelectorAll(selector: string): TestNode[] {
		const out: TestNode[] = [];
		const walk = (node: TestNode) => {
			for (const c of node.childNodes) {
				if (c.nodeType === 1) {
					if (c.matches(selector)) out.push(c);
					walk(c);
				}
			}
		};
		walk(this);
		return out;
	}

	querySelector(selector: string): TestNode | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}
}

function matchesSingle(el: TestNode, sel: string): boolean {
	if (sel.includes(" ")) {
		const parts = sel.split(/\s+/);
		const last = parts[parts.length - 1]!;
		if (!matchesCompound(el, last)) return false;
		let cur = el.parentNode;
		let idx = parts.length - 2;
		while (cur && idx >= 0) {
			if (cur.nodeType === 1 && matchesCompound(cur, parts[idx]!)) idx -= 1;
			cur = cur.parentNode;
		}
		return idx < 0;
	}
	return matchesCompound(el, sel);
}

function matchesCompound(el: TestNode, sel: string): boolean {
	let rest = sel;
	const tagMatch = /^[a-z0-9-]+/i.exec(rest);
	if (tagMatch) {
		if (el.tagName !== tagMatch[0].toUpperCase()) return false;
		rest = rest.slice(tagMatch[0].length);
	}
	while (rest.length > 0) {
		if (rest.startsWith(".")) {
			const m = /^\.([a-z0-9_-]+)/i.exec(rest);
			if (!m || !el.classList.contains(m[1]!)) return false;
			rest = rest.slice(m[0].length);
		} else if (rest.startsWith("[")) {
			const m = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]/i.exec(rest);
			if (!m) return false;
			const actual = el.getAttribute(m[1]!);
			if (m[2] !== undefined ? actual !== m[2] : actual === null) return false;
			rest = rest.slice(m[0].length);
		} else {
			return false;
		}
	}
	return true;
}

function el(tag: string, attrs: Record<string, string> = {}, ...children: Array<TestNode | string>): TestNode {
	const node = new TestNode(1, tag);
	for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
	for (const ch of children) {
		node.appendChild(typeof ch === "string" ? new TestNode(3, "#text", ch) : ch);
	}
	return node;
}

function frag(...children: Array<TestNode | string>): TestNode {
	const f = new TestNode(11, "#document-fragment");
	for (const ch of children) {
		f.appendChild(typeof ch === "string" ? new TestNode(3, "#text", ch) : ch);
	}
	return f;
}

const SAMPLE_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;
const SAMPLE_SVG_DATA_URL = "data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3C%2Fsvg%3E";

describe("clip-capture DOM -> StudyClipInputBlock szerializáló", () => {
	it("vegyes táblázat + mnemonika callout + inline link gomb + KaTeX képlet + kódblokk + kép pontos DOM-sorrendben", () => {
		const root = frag(
			el("h3", {}, "Keresleti rugalmasság"),
			el(
				"p",
				{},
				"Lásd még: ",
				el("button", { "data-streamdown": "link" }, "Mikroökonómia jegyzet"),
				" és ",
				el("strong", {}, "képlet: "),
				el("span", { class: "katex", "data-tex": "E_p = \\frac{\\Delta Q / Q}{\\Delta P / P}" }, "Ep"),
			),
			el(
				"table",
				{},
				el("thead", {}, el("tr", {}, el("th", {}, "Típus"), el("th", {}, "Érték"))),
				el("tbody", {}, el("tr", {}, el("td", {}, "Rugalmas"), el("td", {}, "|Ep| > 1"))),
			),
			el(
				"div",
				{ "data-testid": "md-callout", "data-alert-kind": "tip" },
				el("p", {}, "Mnemonika: Rugalmas = Lapos görbe!"),
			),
			el(
				"div",
				{ "data-testid": "md-code" },
				el("div", { "data-streamdown": "code-block-header" }, "python", el("button", { "data-testid": "md-copy" }, "Copy")),
				el("pre", {}, el("code", { class: "language-python" }, "ep = dq / dp")),
			),
			el(
				"div",
				{ "data-testid": "submitted-images" },
				el(
					"figure",
					{},
					el("button", {}, el("img", { src: SAMPLE_PNG_DATA_URL, alt: "Keresleti ábra" })),
					el("figcaption", {}, "1. ábra: Keresleti görbe"),
				),
			),
			el("button", { "data-testid": "copy-response-button" }, "Másolás"),
		);

		const blocks = serializeDomFragmentToDraftBlocks(root as unknown as DocumentFragment);
		assert.equal(blocks.length, 3); // markdown before image, image-upload, caption markdown
		assert.equal(blocks[0]!.kind, "markdown");
		const md0 = (blocks[0] as { kind: "markdown"; markdown: string }).markdown;
		assert.ok(md0.includes("### Keresleti rugalmasság"));
		assert.ok(md0.includes("Mikroökonómia jegyzet"), "button[data-streamdown='link'] szövege meg kell maradjon!");
		assert.ok(md0.includes("$E_p = \\frac{\\Delta Q / Q}{\\Delta P / P}$"));
		assert.ok(md0.includes("| Típus | Érték |"));
		assert.ok(md0.includes("| Rugalmas | \\|Ep\\| > 1 |"));
		assert.ok(md0.includes("> [!TIP]"));
		assert.ok(md0.includes("Mnemonika: Rugalmas = Lapos görbe!"));
		assert.ok(md0.includes("```python\nep = dq / dp\n```"));
		assert.equal(md0.includes("Másolás"), false, "UI króm gomb törölve kell legyen");

		assert.equal(blocks[1]!.kind, "image-upload");
		assert.equal((blocks[1] as { kind: "image-upload"; dataBase64: string }).dataBase64, SAMPLE_PNG_BASE64);

		assert.equal(blocks[2]!.kind, "markdown");
		assert.ok((blocks[2] as { kind: "markdown"; markdown: string }).markdown.includes("1. ábra: Keresleti görbe"));
	});

	it("részleges <tbody> kijelölésnél automatikusan visszaállítja az élő <table> fejlécét (<thead>)", () => {
		const liveTable = el(
			"table",
			{},
			el("thead", {}, el("tr", {}, el("th", {}, "Mutató"), el("th", {}, "Képlet"))),
			el(
				"tbody",
				{},
				el("tr", {}, el("td", {}, "GDP"), el("td", {}, "C + I + G + NX")),
				el("tr", {}, el("td", {}, "CPI"), el("td", {}, "Árindex")),
			),
		);
		const row1 = liveTable.querySelectorAll("tbody tr")[0]!;
		const row2 = liveTable.querySelectorAll("tbody tr")[1]!;

		// Partial fragment containing only <tr> rows without <thead>
		const clonedFragment = frag(row1.cloneNode(true), row2.cloneNode(true));
		const fakeDoc = {
			querySelectorAll: () => [],
			createRange: () => {
				throw new Error("unused");
			},
		} as unknown as Document;

		const fakeRange = {
			startContainer: row1.childNodes[0]!,
			endContainer: row2.childNodes[1]!,
			commonAncestorContainer: liveTable.querySelector("tbody")!,
			cloneRange() {
				return this;
			},
			setStartBefore() {},
			setEndAfter() {},
			cloneContents: () => clonedFragment,
			intersectsNode: () => false,
		} as unknown as Range;

		const blocks = captureRangeToDraftBlocks(fakeDoc, fakeRange, { sourceMessageId: "msg-tbl" });
		assert.equal(blocks.length, 1);
		const md = (blocks[0] as { kind: "markdown"; markdown: string }).markdown;
		assert.ok(md.includes("| Mutató | Képlet |"), "Hiányzó <thead> fejléc visszaállítva!");
		assert.ok(md.includes("| GDP | C + I + G + NX |"));
		assert.ok(md.includes("| CPI | Árindex |"));
	});

	it("több [data-source-message-id] elemen át és [data-streamdown='mermaid-error'] mellett is pontosan indexeli a Mermaid blokkokat", () => {
		const errMermaid = el("div", { "data-streamdown": "mermaid-error" }, "Hiba");
		const m1 = el("div", { "data-testid": "md-mermaid" }, el("svg", {}));
		const m2 = el("div", { "data-testid": "md-mermaid" }, el("svg", {}));

		const part1 = el("div", { "data-source-message-id": "msg-42" }, errMermaid, m1);
		const part2 = el("div", { "data-source-message-id": "msg-42" }, m2);
		const otherMsg = el("div", { "data-source-message-id": "msg-99" }, el("div", { "data-testid": "md-mermaid" }));
		const docRoot = el("div", {}, otherMsg, part1, part2);

		// A kijelölés csak m2-t érinti (index 2 a msg-42-n belül: 0=errMermaid, 1=m1, 2=m2!)
		const cloned = frag(el("p", {}, "Összefoglaló"), m2.cloneNode(true));
		const fakeDoc = {
			querySelectorAll: (sel: string) => docRoot.querySelectorAll(sel),
		} as unknown as Document;

		const fakeRange = {
			startContainer: part2,
			endContainer: part2,
			commonAncestorContainer: part2,
			cloneRange() {
				return this;
			},
			setStartBefore() {},
			setEndAfter() {},
			cloneContents: () => cloned,
			intersectsNode: (node: unknown) => node === m2,
		} as unknown as Range;

		const blocks = captureRangeToDraftBlocks(fakeDoc, fakeRange, { sourceMessageId: "msg-42" });
		assert.equal(blocks.length, 2);
		assert.equal(blocks[0]!.kind, "markdown");
		assert.deepEqual(blocks[1], {
			kind: "mermaid-ref",
			index: 2,
			sourceMessageId: "msg-42",
		});
	});

	it("SVG visual-card kép image-pending -> aszinkron raszterizálás PNG image-upload-ra, hiba esetén kulturált kihagyás", async () => {
		const visualCard = frag(
			el(
				"div",
				{ "data-testid": "visual-card" },
				el("img", { src: SAMPLE_SVG_DATA_URL, alt: "Kínálati diagram" }),
			),
		);
		const draft = serializeDomFragmentToDraftBlocks(visualCard as unknown as DocumentFragment);
		assert.equal(draft.length, 1);
		assert.equal(draft[0]!.kind, "image-pending");

		const resolved = await resolveDraftBlocksForUpload(draft, async () => ({
			dataBase64: SAMPLE_PNG_BASE64,
			width: 400,
			height: 240,
		}));
		assert.deepEqual(resolved, [
			{
				kind: "image-upload",
				dataBase64: SAMPLE_PNG_BASE64,
				width: 400,
				height: 240,
				alt: "Kínálati diagram",
			},
		]);

		// Sikertelen raszterizálás esetén nem dob kezeletlen hibát -> blokk kihagyva
		const fallbackEmpty = await resolveDraftBlocksForUpload(draft, async () => null);
		assert.deepEqual(fallbackEmpty, []);
	});

	it("ha nincs élő Range, captureLiveSelectionDraft visszaesik selCtx.text-re", () => {
		const fakeDoc = {
			defaultView: { getSelection: () => null },
			querySelectorAll: () => [],
		} as unknown as Document;
		const selCtx: StudyClipSelectionContext = {
			text: "  Közgazdasági alapelv  ",
			sourceMessageId: "msg-1",
			sessionId: "chat-1",
			sessionKind: "teaching",
		};
		const blocks: CapturedDraftBlock[] = captureLiveSelectionDraft(fakeDoc, selCtx);
		assert.deepEqual(blocks, [{ kind: "markdown", markdown: "Közgazdasági alapelv" }]);
	});

	it("BLOCKER-1 regresszió: valódi host <span data-testid='md-math'> + .katex-display + nested .katex[data-tex] display blokként ($$...$$) mentődik", () => {
		const tex = "\\begin{aligned}\nE_p &= \\frac{\\Delta Q / Q}{\\Delta P / P} \\\\\nTR &= P \\cdot Q\n\\end{aligned}";
		const hostDisplayMath = el(
			"span",
			{ "data-testid": "md-math" },
			el("button", { "data-testid": "md-copy" }, "Copy"),
			el("span", { class: "katex-display" }, el("span", { class: "katex", "data-tex": tex }, "rendered")),
		);
		const blocks = serializeDomFragmentToDraftBlocks(frag(hostDisplayMath) as unknown as DocumentFragment);
		assert.equal(blocks.length, 1);
		assert.equal(blocks[0]!.kind, "markdown");
		assert.equal((blocks[0] as { kind: "markdown"; markdown: string }).markdown, `$$\n${tex}\n$$`);
	});

	it("BLOCKER-2 regresszió: <thead> -> <tbody> átívelő részleges táblázat-kijelölés EGY táblázatot ad, duplikált fejléc nélkül", () => {
		const liveTable = el(
			"table",
			{},
			el("thead", {}, el("tr", {}, el("th", {}, "Mutató"), el("th", {}, "Képlet"))),
			el(
				"tbody",
				{},
				el("tr", {}, el("td", {}, "GDP"), el("td", {}, "C + I + G + NX")),
				el("tr", {}, el("td", {}, "CPI"), el("td", {}, "Árindex")),
			),
		);
		const theadClone = liveTable.querySelector("thead")!.cloneNode(true);
		const tbodyClone = el("tbody", {}, liveTable.querySelectorAll("tbody tr")[0]!.cloneNode(true));
		const clonedSpanning = frag(theadClone, tbodyClone);

		const fakeRange = {
			startContainer: liveTable.querySelector("thead tr th")!,
			endContainer: liveTable.querySelectorAll("tbody tr td")[1]!,
			commonAncestorContainer: liveTable,
			cloneRange() {
				return this;
			},
			setStartBefore() {},
			setEndAfter() {},
			cloneContents: () => clonedSpanning,
			intersectsNode: () => false,
		} as unknown as Range;

		const blocks = captureRangeToDraftBlocks(
			{ querySelectorAll: () => [] } as unknown as Document,
			fakeRange,
			{ sourceMessageId: "msg-span-tbl" },
		);
		assert.equal(blocks.length, 1);
		const md = (blocks[0] as { kind: "markdown"; markdown: string }).markdown;
		assert.equal(md, "| Mutató | Képlet |\n| --- | --- |\n| GDP | C + I + G + NX |");
	});

	it("BLOCKER-3 regresszió: visual-card ('Figure') és image-card ('Image' + image-caption / felirat nélküli) nem ment UI-krómot sem hover, sem Range mentésnél", () => {
		const visualCard = el(
			"div",
			{ "data-testid": "visual-card" },
			el("span", {}, "Figure"),
			el("img", { src: SAMPLE_SVG_DATA_URL, alt: "Kínálati ábra" }),
		);
		const imageCardWithCaption = el(
			"figure",
			{ "data-testid": "image-card" },
			el("img", { src: SAMPLE_PNG_DATA_URL, alt: "Keresleti ábra" }),
			el(
				"figcaption",
				{},
				el("span", {}, "Image"),
				el("span", { "data-testid": "image-caption" }, "Supply curve"),
			),
		);
		const imageCardUncaptioned = el(
			"figure",
			{ "data-testid": "image-card" },
			el("img", { src: SAMPLE_PNG_DATA_URL, alt: "Árrugalmasság" }),
			el("figcaption", {}, el("span", {}, "Image")),
		);

		const doc = { querySelectorAll: () => [] } as unknown as Document;

		// Hover capture: visual-card -> csak image-pending, 0 "Figure" markdown!
		const hoverVisual = captureHoverElementDraft(doc, visualCard as unknown as HTMLElement);
		assert.equal(hoverVisual.blocks.length, 1);
		assert.equal(hoverVisual.blocks[0]!.kind, "image-pending");

		// Hover capture: image-card with caption -> image-upload + pontos "Supply curve" (0 "Image" prefix!)
		const hoverImgCap = captureHoverElementDraft(doc, imageCardWithCaption as unknown as HTMLElement);
		assert.equal(hoverImgCap.blocks.length, 2);
		assert.equal(hoverImgCap.blocks[0]!.kind, "image-upload");
		assert.deepEqual(hoverImgCap.blocks[1], { kind: "markdown", markdown: "Supply curve" });

		// Hover capture: uncaptioned image-card -> csak image-upload, 0 "Image" króm!
		const hoverImgNoCap = captureHoverElementDraft(doc, imageCardUncaptioned as unknown as HTMLElement);
		assert.equal(hoverImgNoCap.blocks.length, 1);
		assert.equal(hoverImgNoCap.blocks[0]!.kind, "image-upload");

		// Range capture ugyanezeken az elemeken
		const rangeBlocks = serializeDomFragmentToDraftBlocks(
			frag(
				visualCard.cloneNode(true),
				imageCardWithCaption.cloneNode(true),
				imageCardUncaptioned.cloneNode(true),
			) as unknown as DocumentFragment,
		);
		const mdParts = rangeBlocks
			.filter((b): b is { kind: "markdown"; markdown: string } => b.kind === "markdown")
			.map((b) => b.markdown);
		assert.deepEqual(mdParts, ["Supply curve"]);
	});
});
