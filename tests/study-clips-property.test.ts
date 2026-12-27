import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
	ChatListItem,
	GraphSnapshot,
	PluginBackendContext,
	PluginManifest,
	PluginTools,
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import { captureRangeToDraftBlocks, serializeDomFragmentToDraftBlocks } from "../src/clip-capture.ts";
import { StudyClipStore } from "../src/study-clips.ts";
import type {
	DeleteStudyClipResult,
	MoveStudyClipResult,
	PlannerSnapshot,
	SaveStudyClipResult,
	StudyClipInputBlock,
} from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ep-clips-prop-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

/** Determinisztikus mulberry32 PRNG (0 külső dep). */
function createMulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randInt(rng: () => number, min: number, maxInclusive: number): number {
	return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
	return arr[Math.floor(rng() * arr.length)]!;
}

const PNG_B64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const JPG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString("base64");
const GIF_B64 = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00]).toString("base64");
const PNG_DATA_URL = `data:image/png;base64,${PNG_B64}`;

describe("Property-based model checking: StudyClipStore + backend RPC invariánsok (220 lépés)", () => {
	it("véletlen save / move / delete / deleteTopic / deleteCourse / disk-reload sorozaton 0 árva kép, 0 lógó imageId, pontos summary és traversal védelem", async () => {
		const rng = createMulberry32(0x48057a1e);
		const dataDir = makeTempDir();
		const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const abortController = new AbortController();

		const manifest: PluginManifest = {
			apiVersion: 1,
			id: "exam-planner",
			name: "Vizsgatervező",
			version: "4.8.0",
			minAppVersion: "0.7.0",
			main: "main.js",
			backend: "backend.cjs",
			styles: "styles.css",
		};

		const ctx: PluginBackendContext = {
			manifest,
			directory: dataDir,
			dataDirectory: dataDir,
			storage: {} as never,
			signal: abortController.signal,
			cleanup: () => undefined,
			learning: {
				directory: dataDir,
				listSessions: (): ChatListItem[] => [],
				getSession: () => null,
				graph: (): GraphSnapshot => ({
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
				}),
				readGraphFile: () => [] as never,
			},
			inference: {
				catalog: async () =>
					({
						models: [],
						defaults: null,
						rolePins: {},
						slots: { strong: null, cheap: null, vision: null },
						providers: [],
					}) as never,
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			agents: {} as never,
			workers: {} as never,
			createBackgroundTool: () => ({}) as never,
			registerInstructions: () => () => undefined,
			registerTools: (_t: PluginTools) => () => undefined,
			registerQuestionType: () => () => undefined,
			registerProblemType: () => () => undefined,
			registerConcludeType: () => () => undefined,
			handle(name, fn) {
				handlers.set(name, fn);
				return () => handlers.delete(name);
			},
			registerSessionKind: () => () => undefined,
			registerRecordKind: () => () => undefined,
			records: { extractNow: async () => ({ status: "nothing" }) } as never,
			events: { on: () => () => undefined, emit: () => undefined },
		};

		const dispose = activateBackend(ctx);
		const call = async <T = unknown>(op: string, input: unknown = {}): Promise<T> =>
			(await handlers.get(op)!(input)) as T;

		// Referencia modell
		const modelCourses = new Map<string, Set<string>>(); // courseId -> Set<topicId>
		const modelClips = new Map<string, { courseId: string; topicId: string; imageIds: string[] }>();

		const SUBJECT_POOL = ["Közgazdaságtan", "Statisztika", "Pénzügytan", "Történelem", "Jogtudomány"];
		let courseSeq = 0;
		let topicSeq = 0;

		const ensureAtLeastOneCourseAndTopic = async () => {
			if (modelCourses.size === 0) {
				const name = `${SUBJECT_POOL[courseSeq % SUBJECT_POOL.length]} ${++courseSeq}`;
				const s = await call<PlannerSnapshot>("save-course", {
					name,
					color: "#3b82f6",
					examDate: "2026-08-01",
					todayIso: "2026-06-15",
				});
				const cid = s.state.courses[s.state.courses.length - 1]!.id;
				modelCourses.set(cid, new Set());
			}
			const firstCourseId = [...modelCourses.keys()][0]!;
			if (modelCourses.get(firstCourseId)!.size === 0) {
				const s = await call<PlannerSnapshot>("save-topic", {
					courseId: firstCourseId,
					title: `Tétel ${++topicSeq}`,
					todayIso: "2026-06-15",
				});
				const tid = s.state.topics[s.state.topics.length - 1]!.id;
				modelCourses.get(firstCourseId)!.add(tid);
			}
		};

		const allTopicPairs = (): Array<{ courseId: string; topicId: string }> => {
			const pairs: Array<{ courseId: string; topicId: string }> = [];
			for (const [cid, tids] of modelCourses.entries()) {
				for (const tid of tids) pairs.push({ courseId: cid, topicId: tid });
			}
			return pairs;
		};

		const assertInvariants = async (step: number) => {
			const snap = await call<PlannerSnapshot>("get-state", { todayIso: "2026-06-15" });
			const summary = snap.studyClipsSummary!;
			assert.equal(summary.totalClips, modelClips.size, `step ${step}: totalClips mismatch`);

			const expectedByCourse: Record<string, number> = {};
			const expectedByTopic: Record<string, number> = {};
			const expectedImageIds = new Set<string>();
			for (const c of modelClips.values()) {
				expectedByCourse[c.courseId] = (expectedByCourse[c.courseId] ?? 0) + 1;
				expectedByTopic[c.topicId] = (expectedByTopic[c.topicId] ?? 0) + 1;
				for (const imgId of c.imageIds) expectedImageIds.add(imgId);
			}
			assert.deepEqual(summary.countByCourse, expectedByCourse, `step ${step}: countByCourse mismatch`);
			assert.deepEqual(summary.countByTopic, expectedByTopic, `step ${step}: countByTopic mismatch`);

			// Disk reload equivalence & 0 dangling / 0 orphan files
			const diskStore = new StudyClipStore(dataDir);
			const diskLoaded = diskStore.load();
			assert.equal(diskLoaded.state.clips.length, modelClips.size, `step ${step}: disk clips count mismatch`);

			const diskImageIds = new Set<string>();
			for (const clip of diskLoaded.state.clips) {
				for (const b of clip.blocks) {
					if (b.kind === "image") {
						diskImageIds.add(b.imageId);
						// Every referenced image MUST be readable on disk
						const img = diskStore.readImage(b.imageId, b.mime);
						assert.ok(img.base64.length > 0);
					}
				}
			}
			assert.deepEqual([...diskImageIds].sort(), [...expectedImageIds].sort(), `step ${step}: referenced images mismatch`);

			const imagesDir = path.join(dataDir, "clip-images");
			const filesOnDisk = fs.existsSync(imagesDir) ? fs.readdirSync(imagesDir) : [];
			assert.equal(filesOnDisk.length, expectedImageIds.size, `step ${step}: orphan image files detected: ${filesOnDisk.join(",")}`);
		};

		try {
			// Seed 2 courses with 3 topics each
			for (let i = 0; i < 2; i += 1) {
				const s = await call<PlannerSnapshot>("save-course", {
					name: `${SUBJECT_POOL[i]} ${++courseSeq}`,
					color: "#22c55e",
					examDate: "2026-08-10",
					todayIso: "2026-06-15",
				});
				const cid = s.state.courses[s.state.courses.length - 1]!.id;
				const set = new Set<string>();
				modelCourses.set(cid, set);
				for (let j = 0; j < 3; j += 1) {
					const st = await call<PlannerSnapshot>("save-topic", {
						courseId: cid,
						title: `Tétel ${++topicSeq}`,
						todayIso: "2026-06-15",
					});
					set.add(st.state.topics[st.state.topics.length - 1]!.id);
				}
			}

			const TRAVERSAL_BAD_IDS = ["../exam-planner.json", "..\\secret", "abc/def", "", "x".repeat(80)];

			for (let step = 0; step < 220; step += 1) {
				await ensureAtLeastOneCourseAndTopic();
				const r = rng();

				if (r < 0.42) {
					// save-study-clip (markdown / image / mixed)
					const target = pick(rng, allTopicPairs());
					const blocks: StudyClipInputBlock[] = [];
					const mode = randInt(rng, 0, 2);
					if (mode === 0 || mode === 2) {
						blocks.push({ kind: "markdown", markdown: `Jegyzet #${step}: kereslet = ${randInt(rng, 1, 999)}` });
					}
					if (mode === 1 || mode === 2) {
						const imgPayload = pick(rng, [PNG_B64, JPG_B64, GIF_B64]);
						blocks.push({ kind: "image-upload", dataBase64: imgPayload, alt: `Ábra ${step}` });
					}
					const res = await call<SaveStudyClipResult>("save-study-clip", {
						courseId: target.courseId,
						topicId: target.topicId,
						blocks,
					});
					const imgIds = res.clip.blocks
						.filter((b): b is Extract<typeof b, { kind: "image" }> => b.kind === "image")
						.map((b) => b.imageId);
					modelClips.set(res.clip.id, { courseId: target.courseId, topicId: target.topicId, imageIds: imgIds });
				} else if (r < 0.62 && modelClips.size > 0) {
					// move-study-clip
					const clipId = pick(rng, [...modelClips.keys()]);
					const target = pick(rng, allTopicPairs());
					const moved = await call<MoveStudyClipResult>("move-study-clip", {
						clipId,
						targetCourseId: target.courseId,
						targetTopicId: target.topicId,
					});
					const prev = modelClips.get(clipId)!;
					modelClips.set(clipId, {
						courseId: moved.clip.courseId,
						topicId: moved.clip.topicId,
						imageIds: prev.imageIds,
					});
				} else if (r < 0.78 && modelClips.size > 0) {
					// delete-study-clip
					const clipId = pick(rng, [...modelClips.keys()]);
					const del = await call<DeleteStudyClipResult>("delete-study-clip", { clipId });
					assert.equal(del.deleted, true);
					modelClips.delete(clipId);
				} else if (r < 0.87) {
					// add topic or course
					if (modelCourses.size < 4 && rng() < 0.35) {
						const s = await call<PlannerSnapshot>("save-course", {
							name: `${pick(rng, SUBJECT_POOL)} ${++courseSeq}`,
							color: "#a855f7",
							examDate: "2026-08-15",
							todayIso: "2026-06-15",
						});
						modelCourses.set(s.state.courses[s.state.courses.length - 1]!.id, new Set());
					} else {
						const cid = pick(rng, [...modelCourses.keys()]);
						const s = await call<PlannerSnapshot>("save-topic", {
							courseId: cid,
							title: `Tétel ${++topicSeq}`,
							todayIso: "2026-06-15",
						});
						modelCourses.get(cid)!.add(s.state.topics[s.state.topics.length - 1]!.id);
					}
				} else if (r < 0.94 && allTopicPairs().length > 2) {
					// cascade delete-topic
					const pair = pick(rng, allTopicPairs());
					await call("delete-topic", { id: pair.topicId, todayIso: "2026-06-15" });
					modelCourses.get(pair.courseId)!.delete(pair.topicId);
					for (const [clipId, info] of [...modelClips.entries()]) {
						if (info.topicId === pair.topicId) modelClips.delete(clipId);
					}
				} else if (r < 0.97 && modelCourses.size > 1) {
					// cascade delete-course
					const cid = pick(rng, [...modelCourses.keys()]);
					await call("delete-course", { id: cid, todayIso: "2026-06-15" });
					modelCourses.delete(cid);
					for (const [clipId, info] of [...modelClips.entries()]) {
						if (info.courseId === cid) modelClips.delete(clipId);
					}
				} else {
					// traversal rejection check
					const badId = pick(rng, TRAVERSAL_BAD_IDS);
					await assert.rejects(() => call("get-clip-image", { imageId: badId }));
				}

				// Every 10 steps (and on final step) verify full invariants against disk
				if (step % 10 === 0 || step === 219) {
					await assertInvariants(step);
				}
			}
		} finally {
			abortController.abort();
			if (typeof dispose === "function") dispose();
		}
	});
});

// Lightweight DOM node for serializer fuzzing
class FuzzNode {
	nodeType: number;
	nodeName: string;
	tagName: string;
	nodeValue: string | null = null;
	attrs = new Map<string, string>();
	childNodes: FuzzNode[] = [];
	parentNode: FuzzNode | null = null;
	className = "";

	constructor(nodeType: number, name: string, text?: string) {
		this.nodeType = nodeType;
		this.nodeName = name;
		this.tagName = nodeType === 1 ? name.toUpperCase() : "";
		if (text !== undefined) this.nodeValue = text;
	}
	get children(): FuzzNode[] {
		return this.childNodes.filter((c) => c.nodeType === 1);
	}
	get textContent(): string {
		return this.nodeType === 3 ? (this.nodeValue ?? "") : this.childNodes.map((c) => c.textContent).join("");
	}
	get classList() {
		return { contains: (cls: string) => this.className.split(/\s+/).includes(cls) };
	}
	get src(): string {
		return this.attrs.get("src") ?? "";
	}
	get alt(): string {
		return this.attrs.get("alt") ?? "";
	}
	getAttribute(k: string): string | null {
		return k === "class" ? (this.className || this.attrs.get("class") || null) : (this.attrs.get(k) ?? null);
	}
	setAttribute(k: string, v: string): void {
		if (k === "class") this.className = v;
		this.attrs.set(k, v);
	}
	appendChild(c: FuzzNode): FuzzNode {
		if (c.parentNode) c.remove();
		c.parentNode = this;
		this.childNodes.push(c);
		return c;
	}
	insertBefore(c: FuzzNode, ref: FuzzNode | null): FuzzNode {
		if (!ref) return this.appendChild(c);
		if (c.parentNode) c.remove();
		const i = this.childNodes.indexOf(ref);
		if (i === -1) return this.appendChild(c);
		c.parentNode = this;
		this.childNodes.splice(i, 0, c);
		return c;
	}
	remove(): void {
		if (!this.parentNode) return;
		const i = this.parentNode.childNodes.indexOf(this);
		if (i !== -1) this.parentNode.childNodes.splice(i, 1);
		this.parentNode = null;
	}
	replaceWith(...nodes: FuzzNode[]): void {
		if (!this.parentNode) return;
		const p = this.parentNode;
		for (const n of nodes) p.insertBefore(n, this);
		this.remove();
	}
	cloneNode(deep = false): FuzzNode {
		const copy = new FuzzNode(this.nodeType, this.nodeName, this.nodeValue ?? undefined);
		copy.className = this.className;
		copy.attrs = new Map(this.attrs);
		if (deep) for (const c of this.childNodes) copy.appendChild(c.cloneNode(true));
		return copy;
	}
	matches(sel: string): boolean {
		if (this.nodeType !== 1) return false;
		return sel.split(",").some((part) => {
			let rest = part.trim();
			if (rest.includes(" ")) {
				const ps = rest.split(/\s+/);
				rest = ps[ps.length - 1]!;
			}
			const tm = /^[a-z0-9-]+/i.exec(rest);
			if (tm) {
				if (this.tagName !== tm[0].toUpperCase()) return false;
				rest = rest.slice(tm[0].length);
			}
			while (rest.length > 0) {
				if (rest.startsWith(".")) {
					const m = /^\.([a-z0-9_-]+)/i.exec(rest);
					if (!m || !this.classList.contains(m[1]!)) return false;
					rest = rest.slice(m[0].length);
				} else if (rest.startsWith("[")) {
					const m = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]/i.exec(rest);
					if (!m) return false;
					const actual = this.getAttribute(m[1]!);
					if (m[2] !== undefined ? actual !== m[2] : actual === null) return false;
					rest = rest.slice(m[0].length);
				} else return false;
			}
			return true;
		});
	}
	closest(sel: string): FuzzNode | null {
		let cur: FuzzNode | null = this;
		while (cur) {
			if (cur.nodeType === 1 && cur.matches(sel)) return cur;
			cur = cur.parentNode;
		}
		return null;
	}
	querySelectorAll(sel: string): FuzzNode[] {
		const out: FuzzNode[] = [];
		const walk = (n: FuzzNode) => {
			for (const c of n.childNodes) {
				if (c.nodeType === 1) {
					if (c.matches(sel)) out.push(c);
					walk(c);
				}
			}
		};
		walk(this);
		return out;
	}
	querySelector(sel: string): FuzzNode | null {
		return this.querySelectorAll(sel)[0] ?? null;
	}
}

function fEl(tag: string, attrs: Record<string, string> = {}, ...children: Array<FuzzNode | string>): FuzzNode {
	const node = new FuzzNode(1, tag);
	for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
	for (const ch of children) node.appendChild(typeof ch === "string" ? new FuzzNode(3, "#text", ch) : ch);
	return node;
}

describe("Property-based DOM -> StudyClipBlock szerializáló fuzzing (250 véletlen eset)", () => {
	it("soha nem dob hibát, megőrzi az <img>-t <button> belsejében, eldobja a króm gombokat és mindig visszaállítja a részleges <tbody> <thead> fejlécét", () => {
		const rng = createMulberry32(0x1337c119);
		const CHROME_IDS = ["md-copy", "copy-response-button", "side-conversation-button", "image-download", "tool-retry"];

		for (let trial = 0; trial < 250; trial += 1) {
			const frag = new FuzzNode(11, "#document-fragment");
			let expectedImages = 0;
			const expectedLinkLabels: string[] = [];
			const forbiddenChromeTokens: string[] = [];
			const blockCount = randInt(rng, 1, 7);

			for (let b = 0; b < blockCount; b += 1) {
				const kind = randInt(rng, 0, 5);
				if (kind === 0) {
					const linkLabel = `LinkToken_${trial}_${b}`;
					expectedLinkLabels.push(linkLabel);
					frag.appendChild(
						fEl("p", {}, "Bekezdés ", fEl("button", { "data-streamdown": "link" }, linkLabel)),
					);
				} else if (kind === 1) {
					expectedImages += 1;
					frag.appendChild(
						fEl(
							"div",
							{ "data-testid": "submitted-images" },
							fEl("figure", {}, fEl("button", {}, fEl("img", { src: PNG_DATA_URL, alt: `Img_${trial}_${b}` }))),
						),
					);
				} else if (kind === 2) {
					frag.appendChild(
						fEl("span", { class: "katex", "data-tex": `x_${b} + y_${trial}` }, "math"),
					);
				} else if (kind === 3) {
					frag.appendChild(fEl("div", { "data-testid": "md-mermaid" }, fEl("svg", {})));
				} else if (kind === 4) {
					const chromeTok = `CHROME_SECRET_${trial}_${b}`;
					forbiddenChromeTokens.push(chromeTok);
					frag.appendChild(fEl("button", { "data-testid": pick(rng, CHROME_IDS) }, chromeTok));
				} else {
					frag.appendChild(
						fEl(
							"table",
							{},
							fEl("thead", {}, fEl("tr", {}, fEl("th", {}, "OszlopA"), fEl("th", {}, "OszlopB"))),
							fEl("tbody", {}, fEl("tr", {}, fEl("td", {}, `ValA_${b}`), fEl("td", {}, `ValB_${b}`))),
						),
					);
				}
			}

			const blocks = serializeDomFragmentToDraftBlocks(frag as unknown as DocumentFragment, {
				sourceMessageId: `msg-${trial}`,
			});
			const allMarkdown = blocks
				.filter((b): b is { kind: "markdown"; markdown: string } => b.kind === "markdown")
				.map((b) => b.markdown)
				.join("\n");
			const imageBlocks = blocks.filter((b) => b.kind === "image-upload");

			assert.equal(imageBlocks.length, expectedImages, `trial ${trial}: <button><img/></button> elveszett!`);
			for (const lbl of expectedLinkLabels) {
				assert.ok(allMarkdown.includes(lbl), `trial ${trial}: button[data-streamdown='link'] elveszett: ${lbl}`);
			}
			for (const tok of forbiddenChromeTokens) {
				assert.equal(allMarkdown.includes(tok), false, `trial ${trial}: króm gomb bennmaradt: ${tok}`);
			}

			// Részleges <tbody> szelet + mermaid-error eltolás ellenőrzése
			const cols = randInt(rng, 2, 4);
			const rows = randInt(rng, 2, 4);
			const headerTitles = Array.from({ length: cols }, (_, c) => `Fej_${trial}_${c}`);
			const liveTable = fEl(
				"table",
				{},
				fEl("thead", {}, fEl("tr", {}, ...headerTitles.map((h) => fEl("th", {}, h)))),
				fEl(
					"tbody",
					{},
					...Array.from({ length: rows }, (_, r) =>
						fEl("tr", {}, ...Array.from({ length: cols }, (_, c) => fEl("td", {}, `C_${r}_${c}`))),
					),
				),
			);
			const bodyTrs = liveTable.querySelectorAll("tbody tr");
			const sliceStart = randInt(rng, 0, rows - 2);
			const sliceFrag = new FuzzNode(11, "#document-fragment");
			for (let r = sliceStart; r < rows; r += 1) {
				sliceFrag.appendChild(bodyTrs[r]!.cloneNode(true));
			}

			const errCount = randInt(rng, 0, 3);
			const targetMermaid = fEl("div", { "data-testid": "md-mermaid" }, fEl("svg", {}));
			const msgEl = fEl(
				"div",
				{ "data-source-message-id": `m-${trial}` },
				...Array.from({ length: errCount }, () => fEl("div", { "data-streamdown": "mermaid-error" }, "err")),
				targetMermaid,
				liveTable,
			);
			sliceFrag.appendChild(targetMermaid.cloneNode(true));

			const rangeBlocks = captureRangeToDraftBlocks(
				{ querySelectorAll: (s: string) => (s === "[data-source-message-id]" ? [msgEl] : msgEl.querySelectorAll(s)) as never },
				{
					startContainer: bodyTrs[sliceStart]!.childNodes[0]!,
					endContainer: bodyTrs[rows - 1]!.childNodes[cols - 1]!,
					commonAncestorContainer: liveTable.querySelector("tbody")!,
					cloneRange() {
						return this;
					},
					setStartBefore() {},
					setEndAfter() {},
					cloneContents: () => sliceFrag,
					intersectsNode: (node: unknown) => node === targetMermaid,
				} as unknown as Range,
				{ sourceMessageId: `m-${trial}` },
			);

			const md = (rangeBlocks.find((b) => b.kind === "markdown") as { kind: "markdown"; markdown: string } | undefined)?.markdown ?? "";
			for (const h of headerTitles) {
				assert.ok(md.includes(h), `trial ${trial}: részleges tbody-ból hiányzik a <thead> fejléc: ${h}`);
			}
			const mermaidRef = rangeBlocks.find((b) => b.kind === "mermaid-ref") as
				| { kind: "mermaid-ref"; index: number }
				| undefined;
			assert.ok(mermaidRef, `trial ${trial}: mermaid-ref hiányzik`);
			assert.equal(mermaidRef.index, errCount, `trial ${trial}: mermaid-error utáni index elcsúszott!`);
		}
	});
});
