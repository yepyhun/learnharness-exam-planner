import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { ExternalSyncReader } from "../src/external-sync.ts";
import { calculateCourseMetrics } from "../src/planner.ts";
import { PracticeDigestCache } from "../src/practice-extractor.ts";
import { buildSmartDashboard } from "../src/smart-practice.ts";
import type {
	Course,
	CourseSourceRef,
	ExamPlannerState,
	PlannerSnapshot,
	Topic,
	TopicEnrichment,
} from "../src/types.ts";
import {
	formatSourcesSummaryText,
	formatTopicNotesPreview,
	mountPlannerView,
	partitionAndSortCourses,
	pickDefaultSelection,
} from "../src/view.ts";

const tempDirs: string[] = [];
function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ep-v470-ui-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

class FakeNode {
	tagName: string;
	className = "";
	textContent = "";
	title = "";
	value = "";
	selected = false;
	hidden = false;
	disabled = false;
	open = false;
	files: File[] | null = null;
	style: Record<string, string> = {};
	attrs = new Map<string, string>();
	children: FakeNode[] = [];
	parentNode: FakeNode | null = null;
	listeners = new Map<string, Array<() => void>>();

	constructor(tagName: string) {
		this.tagName = tagName.toLowerCase();
	}

	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
		if (k === "title") this.title = v;
	}

	getAttribute(k: string): string | null {
		if (k === "title" && this.title) return this.title;
		return this.attrs.get(k) ?? null;
	}

	appendChild(child: FakeNode): FakeNode {
		child.parentNode = this;
		this.children.push(child);
		return child;
	}

	append(...nodes: Array<FakeNode | string>): void {
		for (const n of nodes) {
			if (typeof n === "string") {
				const t = new FakeNode("#text");
				t.textContent = n;
				this.appendChild(t);
			} else {
				this.appendChild(n);
			}
		}
	}

	replaceChildren(...nodes: FakeNode[]): void {
		for (const c of this.children) c.parentNode = null;
		this.children = [];
		for (const n of nodes) this.appendChild(n);
	}

	addEventListener(type: string, fn: () => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}

	dispatch(type: string): void {
		for (const fn of this.listeners.get(type) ?? []) fn();
	}

	click(): void {
		if (this.disabled) return;
		this.dispatch("click");
	}

	querySelector(): FakeNode | null {
		return null;
	}

	get fullText(): string {
		return [this.textContent, ...this.children.map((c) => c.fullText)].filter(Boolean).join(" ");
	}

	findAll(pred: (n: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
		if (pred(this)) out.push(this);
		for (const c of this.children) c.findAll(pred, out);
		return out;
	}

	hasAncestor(pred: (n: FakeNode) => boolean): boolean {
		let cur = this.parentNode;
		while (cur) {
			if (pred(cur)) return true;
			cur = cur.parentNode;
		}
		return false;
	}
}

async function withFakeDom<T>(fn: () => Promise<T> | T): Promise<T> {
	const g = globalThis as Record<string, unknown>;
	const prevDoc = g.document;
	const prevHtmlInput = g.HTMLInputElement;
	g.HTMLInputElement = class FakeHTMLInputElement {};
	g.document = {
		activeElement: null,
		createElement: (tag: string) => new FakeNode(tag),
		createTextNode: (text: string) => {
			const n = new FakeNode("#text");
			n.textContent = text;
			return n;
		},
	};
	try {
		return await fn();
	} finally {
		if (prevDoc === undefined) delete g.document;
		else g.document = prevDoc;
		if (prevHtmlInput === undefined) delete g.HTMLInputElement;
		else g.HTMLInputElement = prevHtmlInput;
	}
}

function makeCourse(overrides: Partial<Course> & { id: string; name: string; examDate: string }): Course {
	return {
		id: overrides.id,
		name: overrides.name,
		color: overrides.color ?? "#3b82f6",
		examDate: overrides.examDate,
		bufferDays: overrides.bufferDays ?? 1,
		dailyTarget: overrides.dailyTarget ?? 0,
		courseNotes: overrides.courseNotes ?? "",
		sources: overrides.sources,
		createdAt: "2026-05-01T08:00:00.000Z",
		updatedAt: "2026-05-01T08:00:00.000Z",
	};
}

function makeTopic(overrides: Partial<Topic> & { id: string; courseId: string; title: string }): Topic {
	return {
		id: overrides.id,
		courseId: overrides.courseId,
		title: overrides.title,
		status: overrides.status ?? "not_started",
		confidence: overrides.confidence ?? 1,
		notes: overrides.notes ?? "",
		linkedSessionIds: overrides.linkedSessionIds ?? [],
		linkedNodeIds: overrides.linkedNodeIds ?? [],
		lastReviewedAt: overrides.lastReviewedAt !== undefined ? overrides.lastReviewedAt : null,
		order: overrides.order ?? 0,
		createdAt: "2026-05-01T08:00:00.000Z",
		updatedAt: "2026-05-01T08:00:00.000Z",
	};
}

async function makeSnapshot(opts: {
	todayIso?: string;
	courses: Course[];
	topics: Topic[];
	enrichmentsByTopic?: Record<string, TopicEnrichment>;
	gpsPulseText?: string;
	trigger?: { triggerKey: string; reasons: string[]; dismissed: boolean } | null;
}): Promise<PlannerSnapshot> {
	const todayIso = opts.todayIso ?? "2026-06-15";
	const state: ExamPlannerState = {
		version: 2,
		revision: 1,
		courses: opts.courses,
		topics: opts.topics,
		proposals: [],
		practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
	};
	const metricsByCourse: PlannerSnapshot["metricsByCourse"] = {};
	for (const c of opts.courses) {
		const cTopics = opts.topics.filter((t) => t.courseId === c.id);
		metricsByCourse[c.id] = calculateCourseMetrics(c, cTopics, todayIso);
	}
	const dir = makeTempDir();
	const built = buildSmartDashboard({
		todayIso,
		state,
		metricsByCourse,
		sessions: [],
		sessionMap: new Map(),
		getSession: () => null,
		digestCache: new PracticeDigestCache(dir),
		externalSync: new ExternalSyncReader(dir),
		gpsPulseText: opts.gpsPulseText,
	});
	return {
		todayIso,
		state,
		aiSettings: { extractorModel: null, autoStatusOnLaunch: true },
		practiceSettings: { dailyPracticeCap: 3, targetRetention: 0.9, dayStartHour: 4 },
		metricsByCourse,
		liveSummaryByCourse: {},
		todayFocus: [],
		enrichmentsByTopic: opts.enrichmentsByTopic ?? {},
		pendingProposals: [],
		availableSessions: [],
		availableNodes: [],
		recoveryWarning: null,
		smartDashboard: built,
		adaptiveRoadmap: {
			todayIso,
			hasActiveExams: opts.courses.some((c) => (metricsByCourse[c.id]?.daysUntilExam ?? -1) >= 0),
			horizonDays: 30,
			calibration: {
				activeDaysLast14: 0,
				completedTopicsCount: 0,
				ewmaActiveDayMinutes: 90,
				effectiveActiveDayMinutes: 90,
				effectiveStudyFreq: 0.7,
				minutesPerTEU: 45,
				effectiveDailyCapacityTEU: 1.4,
				calibrationLevel: "estimated",
				calibrationLabel: "Becsült tempó",
			},
			totalDailyCapacityTEU: 1.4,
			reviewOverheadTodayTEU: 0,
			newCapacityTodayTEU: 1.4,
			exams: [],
			dailyNewSlotAllocation: {},
			trigger: opts.trigger ?? null,
			appliedOverlay: null,
			hydratingTelemetry: false,
		},
		questionBankSummary: {
			questionCountByTargetKey: {},
			questionCountByContainer: {},
			styleProfileByContainer: {},
		},
	};
}

function makeMockCtx(opts: {
	getSnapshot: () => PlannerSnapshot;
	onCall?: (op: string, payload: unknown) => Promise<unknown> | unknown;
	onRegisterNotif?: (cb: (event: { topic: string; data?: unknown }) => void) => void;
}): PluginFrontendContext {
	return {
		call: async (op: string, payload: unknown) => {
			if (op === "get-state") return opts.getSnapshot();
			if (opts.onCall) return await opts.onCall(op, payload);
			throw new Error(`Unexpected op: ${op}`);
		},
		onNotification: (cb: (event: { topic: string; data?: unknown }) => void) => {
			opts.onRegisterNotif?.(cb);
			return () => undefined;
		},
		onResync: () => () => undefined,
		onAppEvent: () => () => undefined,
		app: {
			openSession: () => undefined,
			openView: () => undefined,
		},
		ui: {
			mountBadge: (el: FakeNode, o: { text: string }) => {
				el.textContent = o.text;
				return { dispose: () => undefined, update: () => undefined };
			},
			mountButton: (
				el: FakeNode,
				o: { label: string; disabled?: boolean; variant?: string; onClick?: () => void },
			) => {
				const btn = new FakeNode("button");
				btn.textContent = o.label;
				btn.disabled = Boolean(o.disabled);
				if (o.variant) btn.setAttribute("data-variant", o.variant);
				if (o.onClick) btn.addEventListener("click", o.onClick);
				el.replaceChildren(btn);
				return { dispose: () => undefined, update: () => undefined };
			},
			openDialog: () => ({ dispose: () => undefined }),
			openMenu: () => ({ dispose: () => undefined }),
		},
	} as unknown as PluginFrontendContext;
}

describe("v4.7.0 pure helpers (view.ts): partitionAndSortCourses, pickDefaultSelection, formatSourcesSummaryText, formatTopicNotesPreview", () => {
	it("partitionAndSortCourses + pickDefaultSelection: aktív növekvő -> lejárt csökkenő, default az első aktív", async () => {
		const todayIso = "2026-06-15";
		const cExpOld = makeCourse({ id: "exp-old", name: "Fizika I", examDate: "2026-06-01" });
		const cExpRecent = makeCourse({ id: "exp-rec", name: "Kémia I", examDate: "2026-06-10" });
		const cActFar = makeCourse({ id: "act-far", name: "Adatbázisok", examDate: "2026-06-28" });
		const cActNear = makeCourse({ id: "act-near", name: "Algoritmusok", examDate: "2026-06-19" });
		const courses = [cExpOld, cActFar, cExpRecent, cActNear];
		const metrics = {
			[cExpOld.id]: calculateCourseMetrics(cExpOld, [], todayIso),
			[cExpRecent.id]: calculateCourseMetrics(cExpRecent, [], todayIso),
			[cActFar.id]: calculateCourseMetrics(cActFar, [], todayIso),
			[cActNear.id]: calculateCourseMetrics(cActNear, [], todayIso),
		};

		const part = partitionAndSortCourses(courses, metrics);
		assert.deepEqual(
			part.active.map((c) => c.id),
			["act-near", "act-far"],
		);
		assert.deepEqual(
			part.expired.map((c) => c.id),
			["exp-rec", "exp-old"],
		);

		const snap = await makeSnapshot({ todayIso, courses, topics: [] });
		assert.deepEqual(pickDefaultSelection(snap), { kind: "course", id: "act-near" });

		// Only expired -> fallback to most recently expired
		const snapOnlyExp = await makeSnapshot({ todayIso, courses: [cExpOld, cExpRecent], topics: [] });
		assert.deepEqual(pickDefaultSelection(snapOnlyExp), { kind: "course", id: "exp-rec" });
	});

	it("formatSourcesSummaryText (D5): 3 PDF (1 nem indexelt) + 7 MD", () => {
		const sources: CourseSourceRef[] = [
			...Array.from({ length: 3 }, (_, i) => ({
				id: `pdf-${i}`,
				title: `Jegyzet ${i + 1}.pdf`,
				kind: "pdf" as const,
				relPath: `sources/pdf-${i}.pdf`,
				indexRelPath: `sources/pdf-${i}.index.json`,
				sha256: `sha-pdf-${i}`,
				indexed: i > 0,
				addedAt: "2026-06-01T08:00:00.000Z",
			})),
			...Array.from({ length: 7 }, (_, i) => ({
				id: `md-${i}`,
				title: `Fejezet ${i + 1}.md`,
				kind: "md" as const,
				relPath: `sources/md-${i}.md`,
				indexRelPath: `sources/md-${i}.index.json`,
				sha256: `sha-md-${i}`,
				indexed: true,
				addedAt: "2026-06-01T08:00:00.000Z",
			})),
		];
		assert.equal(
			formatSourcesSummaryText(sources),
			"Források (10) · 3 PDF, 7 MD · 1 nincs indexelve",
		);
	});

	it("formatTopicNotesPreview (D4): Markdown-előtagos sablonok, >240 kar., több bekezdés vs. rövid kézi jegyzet", () => {
		const mdHeading = formatTopicNotesPreview("## TANÍTÁSI ELVEK\n- 1. lépés");
		assert.equal(mdHeading.inlinePreview, null);
		assert.equal(mdHeading.isBoilerplate, true);
		assert.equal(mdHeading.hiddenNotes, "## TANÍTÁSI ELVEK\n- 1. lépés");

		const mdBold = formatTopicNotesPreview("**TANÍTÁSI ELVEK**\n- lépés 1");
		assert.equal(mdBold.inlinePreview, null);
		assert.equal(mdBold.isBoilerplate, true);

		const mdQuote = formatTopicNotesPreview("> PROMPT: használd a definíciót");
		assert.equal(mdQuote.inlinePreview, null);
		assert.equal(mdQuote.isBoilerplate, true);

		const longNote = formatTopicNotesPreview("A".repeat(250));
		assert.equal(longNote.inlinePreview, null);
		assert.equal(longNote.isBoilerplate, false);
		assert.equal(longNote.hiddenNotes?.length, 250);

		const multiPara = formatTopicNotesPreview("Első bekezdés.\n\nMásodik bekezdés.");
		assert.equal(multiPara.inlinePreview, null);
		assert.equal(multiPara.isBoilerplate, false);

		const shortNote = formatTopicNotesPreview("Rövid kézi megjegyzés a képletről.");
		assert.equal(shortNote.inlinePreview, "Rövid kézi megjegyzés a képletről.");
		assert.equal(shortNote.hiddenNotes, null);
		assert.equal(shortNote.isBoilerplate, false);
	});
});

describe("v4.7.0 mountPlannerView DOM tests (EARS-02, EARS-05, EARS-06 & D1, D2, D4, D5)", () => {
	it("D1 + D5 / EARS-05: default aktív kurzus, Lejárt vizsgák <details> állapot-megőrzés, ARIA-tiszta Források <details> + csatolás után nyitva", async () => {
		await withFakeDom(async () => {
			const cExp = makeCourse({ id: "c-exp", name: "Fizika I", examDate: "2026-06-05" });
			const sources10: CourseSourceRef[] = [
				...Array.from({ length: 3 }, (_, i) => ({
					id: `p-${i}`,
					title: `Könyv ${i + 1}`,
					kind: "pdf" as const,
					relPath: `sources/p-${i}.pdf`,
					indexRelPath: `sources/p-${i}.index.json`,
					sha256: `sha-p-${i}`,
					indexed: i > 0,
					addedAt: "2026-06-01T08:00:00.000Z",
				})),
				...Array.from({ length: 7 }, (_, i) => ({
					id: `m-${i}`,
					title: `Előadás ${i + 1}`,
					kind: "md" as const,
					relPath: `sources/m-${i}.md`,
					indexRelPath: `sources/m-${i}.index.json`,
					sha256: `sha-m-${i}`,
					indexed: true,
					addedAt: "2026-06-01T08:00:00.000Z",
				})),
			];
			const cAct = makeCourse({
				id: "c-act",
				name: "Algoritmusok",
				examDate: "2026-06-19",
				sources: sources10,
			});
			const tAct = makeTopic({ id: "t-act-1", courseId: cAct.id, title: "A1 Rendezés" });
			const tExp = makeTopic({ id: "t-exp-1", courseId: cExp.id, title: "F1 Mechanika" });

			let currentSnap = await makeSnapshot({
				todayIso: "2026-06-15",
				courses: [cExp, cAct], // courses[0] is expired!
				topics: [tExp, tAct],
			});

			const container = new FakeNode("div");
			const ac = new AbortController();
			const ctx = makeMockCtx({
				getSnapshot: () => currentSnap,
				onCall: async (op, payload) => {
					if (op === "save-course-source") {
						const p = payload as { title: string; kind: "md" | "pdf" };
						const added: CourseSourceRef = {
							id: "m-new",
							title: p.title,
							kind: p.kind,
							relPath: "sources/m-new.md",
							indexRelPath: "sources/m-new.index.json",
							sha256: "sha-m-new",
							indexed: true,
							addedAt: "2026-06-15T10:00:00.000Z",
						};
						const updatedAct: Course = {
							...cAct,
							sources: [...sources10, added],
						};
						const rebuilt = await makeSnapshot({
							todayIso: "2026-06-15",
							courses: [cExp, updatedAct],
							topics: [tExp, tAct],
						});
						currentSnap = {
							...rebuilt,
							state: {
								...rebuilt.state,
								revision: currentSnap.state.revision + 1,
								courses: [cExp, updatedAct],
							},
						};
						return currentSnap;
					}
					throw new Error(`Unexpected op: ${op}`);
				},
			});

			const unmount = mountPlannerView(ctx, container as unknown as HTMLElement, ac.signal);
			try {
				await new Promise((r) => setTimeout(r, 0));

				// Switch to Tantárgyak tab
				const coursesTab = container.findAll((n) => n.tagName === "button" && n.textContent.startsWith("Tantárgyak"))[0];
				assert.ok(coursesTab);
				coursesTab.click();

				// Active course is selected by default (NOT expired courses[0])
				const detailTitle = container.findAll((n) => n.className.includes("ep-detail-title"))[0];
				assert.equal(detailTitle?.textContent, "Algoritmusok");

				// Expired course is inside closed <details data-ep-expired-courses="true">
				const expiredGroup = container.findAll((n) => n.getAttribute("data-ep-expired-courses") === "true")[0];
				assert.ok(expiredGroup, "Lejárt vizsgák <details> létezzen");
				assert.equal(expiredGroup.open, false);
				assert.ok(expiredGroup.fullText.includes("Lejárt vizsgák (1)"));
				assert.ok(expiredGroup.fullText.includes("Fizika I"));

				// Toggle expired group open and trigger re-render (tab switch) -> stays open!
				expiredGroup.open = true;
				expiredGroup.dispatch("toggle");
				const todayTab = container.findAll((n) => n.tagName === "button" && n.textContent === "Ma")[0];
				todayTab?.click();
				const coursesTabAgain = container.findAll((n) => n.tagName === "button" && n.textContent.startsWith("Tantárgyak"))[0];
				coursesTabAgain?.click();
				const expiredGroupAfter = container.findAll((n) => n.getAttribute("data-ep-expired-courses") === "true")[0];
				assert.equal(expiredGroupAfter?.open, true, "Lejárt vizsgák <details> állapota megmarad render() után");

				// D5: Sources <details> closed by default, ARIA-clean sibling <label>
				const sourcesDetails = container.findAll((n) => n.getAttribute("data-ep-sources-collapsible") === "true")[0];
				assert.ok(sourcesDetails);
				assert.equal(sourcesDetails.open, false);
				const sourcesSummary = sourcesDetails.findAll((n) => n.tagName === "summary")[0];
				assert.equal(sourcesSummary?.textContent, "Források (10) · 3 PDF, 7 MD · 1 nincs indexelve");

				const attachLabel = container.findAll((n) => n.tagName === "label" && n.className.includes("ep-file-picker-btn"))[0];
				assert.ok(attachLabel, "+ Forrás <label> létezzen");
				assert.equal(
					attachLabel.hasAncestor((n) => n.tagName === "summary" || n.tagName === "details"),
					false,
					"ARIA: <label class='ep-file-picker-btn'> NEM lehet <summary>/<details> leszármazottja",
				);

				// Attach a new .md source -> auto-opens expandedSourcesCourseIds so user sees it immediately!
				const fileInput = attachLabel.findAll((n) => n.tagName === "input")[0];
				assert.ok(fileInput);
				fileInput.files = [new File(["# Új fejezet\nTartalom"], "uj-fejezet.md", { type: "text/markdown" })];
				fileInput.dispatch("change");
				await new Promise((r) => setTimeout(r, 10));

				const sourcesAfterAttach = container.findAll((n) => n.getAttribute("data-ep-sources-collapsible") === "true")[0];
				assert.ok(sourcesAfterAttach);
				assert.equal(sourcesAfterAttach.open, true, "Sikeres forráscsatolás után a Források <details> kinyílik");
				assert.ok(sourcesAfterAttach.fullText.includes("Források (11)"));
			} finally {
				unmount();
				ac.abort();
			}

			// Expired-only fallback + WARNING #2: programmatic Chromium toggle must NOT lock expiredCoursesExpanded from null -> true!
			let dynamicSnap = await makeSnapshot({
				todayIso: "2026-06-15",
				courses: [cExp],
				topics: [tExp],
			});
			const notifHolder: { emit: ((event: { topic: string; data?: unknown }) => void) | null } = { emit: null };
			const containerExpOnly = new FakeNode("div");
			const acExpOnly = new AbortController();
			const unmountExpOnly = mountPlannerView(
				makeMockCtx({
					getSnapshot: () => dynamicSnap,
					onRegisterNotif: (cb) => {
						notifHolder.emit = cb;
					},
				}),
				containerExpOnly as unknown as HTMLElement,
				acExpOnly.signal,
			);
			try {
				await new Promise((r) => setTimeout(r, 0));
				containerExpOnly.findAll((n) => n.tagName === "button" && n.textContent.startsWith("Tantárgyak"))[0]?.click();
				const expGroupOnly = containerExpOnly.findAll((n) => n.getAttribute("data-ep-expired-courses") === "true")[0];
				assert.ok(expGroupOnly);
				assert.equal(expGroupOnly.open, true, "Csak-lejárt esetben a Lejárt vizsgák csoport automatikusan nyitva van");

				// Simulate Chromium's async programmatic toggle event firing while open === true (must be ignored!)
				expGroupOnly.dispatch("toggle");

				// Now an active course arrives via state-changed; user selects the active course -> expired group auto-collapses!
				const rebuiltWithActive = await makeSnapshot({
					todayIso: "2026-06-15",
					courses: [cExp, cAct],
					topics: [tExp, tAct],
				});
				dynamicSnap = {
					...rebuiltWithActive,
					state: { ...rebuiltWithActive.state, revision: dynamicSnap.state.revision + 1 },
				};
				notifHolder.emit?.({ topic: "state-changed" });
				await new Promise((r) => setTimeout(r, 10));

				const activeSelectBtn = containerExpOnly.findAll(
					(n) => n.tagName === "button" && n.className.includes("ep-course-select-btn") && n.fullText.includes("Algoritmusok"),
				)[0];
				assert.ok(activeSelectBtn, "Új aktív kurzus megjelenik a listában");
				activeSelectBtn.click();

				const expGroupAfterActive = containerExpOnly.findAll((n) => n.getAttribute("data-ep-expired-courses") === "true")[0];
				assert.ok(expGroupAfterActive);
				assert.equal(
					expGroupAfterActive.open,
					false,
					"Programozott toggle nem zárhatta le expiredCoursesExpanded-et true-ra, így aktív kurzusnál visszacsukódik",
				);

				// Real user toggle (false -> true) DOES persist across re-renders
				expGroupAfterActive.open = true;
				expGroupAfterActive.dispatch("toggle");
				containerExpOnly.findAll((n) => n.tagName === "button" && n.textContent === "Ma")[0]?.click();
				containerExpOnly.findAll((n) => n.tagName === "button" && n.textContent.startsWith("Tantárgyak"))[0]?.click();
				const expGroupAfterUserOpen = containerExpOnly.findAll((n) => n.getAttribute("data-ep-expired-courses") === "true")[0];
				assert.equal(expGroupAfterUserOpen?.open, true, "Valódi felhasználói toggle megmarad render() után");
			} finally {
				unmountExpOnly();
				acExpOnly.abort();
			}
		});
	});

	it("D4(a) & D4(b) / EARS-06: 36-chip dedup, XSS-mentes Markdown sablon, cardHealth kint, üres tétel 0 üres .ep-links-row + jegyzet megmarad", async () => {
		await withFakeDom(async () => {
			const cAct = makeCourse({ id: "c-1", name: "Algoritmusok", examDate: "2026-06-22" });
			const tRich = makeTopic({
				id: "t-rich",
				courseId: cAct.id,
				title: "Gráfalgoritmusok",
				linkedNodeIds: ["n-1", "n-2"],
				linkedSessionIds: ["s-1", "s-2"],
				notes: "## TANÍTÁSI ELVEK\n- <img src=x onerror=alert(1)>",
				order: 0,
			});
			const tEmpty = makeTopic({
				id: "t-empty",
				courseId: cAct.id,
				title: "Új üres tétel",
				notes: "**TANÍTÁSI ELVEK**\n- lépés 1",
				lastReviewedAt: null,
				order: 1,
			});

			const derivedNodes = [
				// 2 overlapping manual linkedNodeIds
				{ id: "n-1", name: "Gráf", statement: null, missing: false },
				{ id: "n-2", name: "Fa", statement: null, missing: false },
				// 34 unique derived -> total deduped = 2 manual + 34 unique = 36!
				...Array.from({ length: 34 }, (_, i) => ({
					id: `d-${i + 1}`,
					name: `Fogalom ${i + 1}`,
					statement: null,
					missing: false,
				})),
			];

			const enrichmentsByTopic: Record<string, TopicEnrichment> = {
				[tRich.id]: {
					topicId: tRich.id,
					derivedNodeIds: derivedNodes.map((n) => n.id),
					resolvedSessions: [
						{
							id: "s-1",
							title: "Gráfok tanulás",
							kind: "teach",
							messageCount: 8,
							updatedAt: "2026-06-14T10:00:00.000Z",
							phase: "teach",
							busy: false,
							pendingQuestion: false,
							pendingProblem: false,
							missing: false,
						},
						{
							id: "s-2",
							title: "Gráfok gyakorlás",
							kind: "practice",
							messageCount: 5,
							updatedAt: "2026-06-14T11:00:00.000Z",
							phase: "practice",
							busy: false,
							pendingQuestion: false,
							pendingProblem: false,
							missing: false,
						},
					],
					resolvedNodes: [
						{ id: "n-1", name: "Gráf", statement: null, missing: false },
						{ id: "n-2", name: "Fa", statement: null, missing: false },
					],
					resolvedDerivedNodes: derivedNodes,
					live: {
						linkedSessionCount: 2,
						teachSessionCount: 1,
						practiceSessionCount: 1,
						totalMessages: 13,
						activeBusy: false,
						hasPendingWork: false,
						lastActivityAt: "2026-06-14T10:00:00.000Z",
						directPropositionCount: 2,
						derivedPropositionCount: 16,
						totalUniquePropositionCount: 18,
						needsPracticeHint: false,
						pendingProposalCount: 0,
						cardHealth: {
							totalCards: 4,
							strongCount: 3,
							dueCount: 1,
							relearningCount: 0,
							lapsedCount: 0,
							reviewedTodayCount: 1,
						},
					},
				},
			};

			const snap = await makeSnapshot({
				todayIso: "2026-06-15",
				courses: [cAct],
				topics: [tRich, tEmpty],
				enrichmentsByTopic,
			});

			const container = new FakeNode("div");
			const ac = new AbortController();
			const unmount = mountPlannerView(makeMockCtx({ getSnapshot: () => snap }), container as unknown as HTMLElement, ac.signal);
			try {
				await new Promise((r) => setTimeout(r, 0));
				const coursesTab = container.findAll((n) => n.tagName === "button" && n.textContent.startsWith("Tantárgyak"))[0];
				coursesTab?.click();

				// Must-Not-Break: exact className === "ep-topic-card"
				const cards = container.findAll((n) => n.className === "ep-topic-card");
				assert.equal(cards.length, 2);

				// D4(a): rich topic card
				const richCard = cards.find((c) => c.fullText.includes("Gráfalgoritmusok"))!;
				assert.ok(richCard);
				assert.equal(richCard.findAll((n) => n.tagName === "img").length, 0, "0 <img> XSS");
				assert.equal(richCard.findAll((n) => n.className.includes("ep-topic-notes-preview")).length, 0, "Sablon jegyzet nem jelenik meg inline");

				// cardHealth directly visible outside <details>
				const cardHealthPill = richCard.findAll((n) => n.getAttribute("data-ep-topic-card-health") === "true")[0];
				assert.ok(cardHealthPill, "cardHealth kint marad a kompakt meta-sorban");
				assert.equal(cardHealthPill.hasAncestor((n) => n.tagName === "details"), false);

				// Topic details <details> closed by default, deduped count = 36
				const richDetails = richCard.findAll((n) => n.getAttribute("data-ep-topic-details") === "true")[0];
				assert.ok(richDetails);
				assert.equal(richDetails.open, false);
				const richSummary = richDetails.findAll((n) => n.tagName === "summary")[0];
				assert.equal(richSummary?.textContent, "Kapcsolt fogalmak (36) · 2 session · jegyzet");

				// Toggle richDetails open -> survives re-render!
				richDetails.open = true;
				richDetails.dispatch("toggle");
				const todayTab = container.findAll((n) => n.tagName === "button" && n.textContent === "Ma")[0];
				todayTab?.click();
				container.findAll((n) => n.tagName === "button" && n.textContent.startsWith("Tantárgyak"))[0]?.click();
				const richCardAfter = container.findAll((n) => n.className === "ep-topic-card").find((c) => c.fullText.includes("Gráfalgoritmusok"))!;
				const richDetailsAfter = richCardAfter.findAll((n) => n.getAttribute("data-ep-topic-details") === "true")[0];
				assert.equal(richDetailsAfter?.open, true, "Tétel <details> állapota megmarad render() után");

				// D4(b): empty/new topic (NO enrichment) -> 0 empty .ep-links-row, but <details> preserves hidden boilerplate notes!
				const emptyCard = container.findAll((n) => n.className === "ep-topic-card").find((c) => c.fullText.includes("Új üres tétel"))!;
				assert.ok(emptyCard);
				assert.equal(emptyCard.findAll((n) => n.className.includes("ep-links-row")).length, 0, "0 üres .ep-links-row");
				assert.equal(emptyCard.findAll((n) => n.className.includes("ep-topic-notes-preview")).length, 0);
				const emptyDetails = emptyCard.findAll((n) => n.getAttribute("data-ep-topic-details") === "true")[0];
				assert.ok(emptyDetails, "Enrichment nélküli tételen sem veszhet el a sablon-jegyzet");
				assert.equal(emptyDetails.findAll((n) => n.tagName === "summary")[0]?.textContent, "Jegyzet megtekintése");
				assert.ok(emptyDetails.fullText.includes("lépés 1"));
			} finally {
				unmount();
				ac.abort();
			}
		});
	});

	it("D2 / EARS-02 (v4.10.0): Egységes 60px fejléc (0 globális summary/GPS pill) + Ma context-strip Csúszás/AI Stratéga/elrejtés + Ütemterv 1 gomb + Tantárgyak 0 banner", async () => {
		await withFakeDom(async () => {
			const cAct = makeCourse({ id: "c-gps", name: "Algoritmusok", examDate: "2026-06-19" });
			const t1 = makeTopic({ id: "t-1", courseId: cAct.id, title: "A1 Téma" });

			// 1. Pure slip trigger (with active exam in adaptiveRoadmap so Ütemterv controls render too!)
			const baseSnapPure = await makeSnapshot({
				todayIso: "2026-06-15",
				courses: [cAct],
				topics: [t1],
				gpsPulseText: "Algoritmusok: 3 nap csúszás (+80 perc/nap)",
				trigger: {
					triggerKey: "slip-key",
					reasons: ["1 vizsga 2 napnál nagyobb csúszásban van"],
					dismissed: false,
				},
			});
			const snapPure: PlannerSnapshot = {
				...baseSnapPure,
				adaptiveRoadmap: {
					...baseSnapPure.adaptiveRoadmap,
					exams: [
						{
							containerId: cAct.id,
							containerName: cAct.name,
							containerColor: cAct.color,
							sourceKind: "manual",
							examDate: cAct.examDate,
							daysUntilExam: 4,
							bufferDays: 1,
							dailyTarget: 0,
							mode: "auto",
							status: "behind",
							totalWorkTEU: 1,
							remainingWorkTEU: 1,
							completedPct: 0,
							examYieldMultiplier: 1,
							daysSinceLastTeachActivity: 0,
							todayAllocTEU: 1,
							todayNewSlots: 1,
							etaDate: "2026-06-22",
							marginDays: -3,
							unmetWorkAtExam: 0.5,
							extraMinutesPerDayNeeded: 80,
							minutesPerTEU: 45,
							minutesPerTEUIsEstimated: true,
							bottleneckCount: 0,
							bottlenecks: [],
							remainingItems: [],
						},
					],
				},
			};

			const dismissedKeys: string[] = [];
			const container1 = new FakeNode("div");
			const ac1 = new AbortController();
			const unmount1 = mountPlannerView(
				makeMockCtx({
					getSnapshot: () => snapPure,
					onCall: async (op, payload) => {
						if (op === "dismiss-strategy-trigger") {
							dismissedKeys.push((payload as { triggerKey: string }).triggerKey);
							return snapPure;
						}
						return snapPure;
					},
				}),
				container1 as unknown as HTMLElement,
				ac1.signal,
			);
			try {
				await new Promise((r) => setTimeout(r, 0));

				// (a) 0 legacy .ep-summary-wrap / .ep-gps-pulse-pill in global header
				assert.equal(container1.findAll((n) => n.className.includes("ep-summary-wrap")).length, 0);
				assert.equal(container1.findAll((n) => n.className.includes("ep-gps-pulse-pill")).length, 0);

				// (b) Ma tab .ep-today-context shows clickable Csúszás + inline AI Stratéga + dismiss button inside slip popover
				const todayCtx = container1.findAll((n) => n.className.includes("ep-today-context"))[0];
				assert.ok(todayCtx, "Ma fülön jelen van a 44px .ep-today-context sáv");
				const slipBtn = todayCtx.findAll((n) => n.tagName === "button" && n.className.includes("ep-today-slip-btn"))[0];
				assert.ok(slipBtn, "Kattintható Csúszás gomb a Ma context sávban");
				assert.ok(slipBtn.fullText.toLowerCase().includes("csúszás"));

				const ctxStratBtns = todayCtx.findAll((n) => n.tagName === "button" && n.textContent === "AI Stratéga");
				assert.equal(ctxStratBtns.length, 1, "Pure slip esetén 1 kontextuális AI Stratéga a Ma context sávban");

				// Open slip popover & click dismiss button -> calls dismiss-strategy-trigger with "slip-key"
				slipBtn.click();
				const dismissBtn = todayCtx.findAll(
					(n) => n.tagName === "button" && n.textContent === "Figyelmeztetés elrejtése",
				)[0];
				assert.ok(dismissBtn, "Slip popoverben elérhető a Figyelmeztetés elrejtése gomb");
				dismissBtn.click();
				await new Promise((r) => setTimeout(r, 0));
				assert.deepEqual(dismissedKeys, ["slip-key"], "Elrejtés elküldi a triggerKey-t dismiss-strategy-trigger-re");

				// 0 trigger bars on Ma tab for pure slip
				assert.equal(container1.findAll((n) => n.className.includes("ep-strategy-trigger-bar")).length, 0);

				// Clicking AI Stratéga sets disabled + "Elemzés..." while in-flight
				const deferred: { resolve: ((v: unknown) => void) | null } = { resolve: null };
				const containerBusy = new FakeNode("div");
				const acBusy = new AbortController();
				const unmountBusy = mountPlannerView(
					makeMockCtx({
						getSnapshot: () => snapPure,
						onCall: async (op) => {
							if (op === "generate-strategy-plan") {
								return await new Promise((resolve) => {
									deferred.resolve = resolve;
								});
							}
							return snapPure;
						},
					}),
					containerBusy as unknown as HTMLElement,
					acBusy.signal,
				);
				try {
					await new Promise((r) => setTimeout(r, 0));
					const stratBtn = containerBusy
						.findAll((n) => n.className.includes("ep-today-context"))[0]!
						.findAll((n) => n.tagName === "button" && n.textContent === "AI Stratéga")[0]!;
					stratBtn.click();
					// Switch back to Ma tab while generatingStrategy is still in-flight -> context strip shows disabled "Elemzés..."
					containerBusy.findAll((n) => n.tagName === "button" && n.textContent === "Ma")[0]?.click();
					const busyBtn = containerBusy
						.findAll((n) => n.className.includes("ep-today-context"))[0]!
						.findAll((n) => n.tagName === "button" && n.textContent === "Elemzés...")[0];
					assert.ok(busyBtn, "generatingStrategy alatt Elemzés... címke jelenik meg");
					assert.equal(busyBtn.disabled, true, "generatingStrategy alatt disabled=true");
					deferred.resolve?.(null);
					await new Promise((r) => setTimeout(r, 0));
				} finally {
					unmountBusy();
					acBusy.abort();
				}

				// (c) Ütemterv tab has strictly 1 AI Stratéga button (0 duplication)
				const roadmapTabBtn = container1.findAll((n) => n.tagName === "button" && n.textContent === "Ütemterv")[0];
				assert.ok(roadmapTabBtn);
				roadmapTabBtn.click();
				const roadmapTabAfter = container1.findAll((n) => n.tagName === "button" && n.textContent === "Ütemterv")[0];
				assert.equal(roadmapTabAfter?.getAttribute("aria-selected"), "true");
				const allStratBtnsOnRoadmap = container1.findAll((n) => n.tagName === "button" && n.textContent === "AI Stratéga");
				assert.equal(
					allStratBtnsOnRoadmap.length,
					1,
					"Ütemterv fülön összesen pontosan 1 AI Stratéga gomb jelenhet meg (0 duplikáció)",
				);

				// (d) Tantárgyak tab has 0 global banners
				const coursesTabBtn = container1.findAll((n) => n.tagName === "button" && n.textContent.startsWith("Tantárgyak"))[0];
				assert.ok(coursesTabBtn);
				coursesTabBtn.click();
				assert.equal(container1.findAll((n) => n.className.includes("ep-summary-wrap")).length, 0);
				assert.equal(container1.findAll((n) => n.className.includes("ep-today-context")).length, 0);
				assert.equal(container1.findAll((n) => n.className.includes("ep-strategy-trigger-bar")).length, 0);
			} finally {
				unmount1();
				ac1.abort();
			}

			// 2. Mixed trigger (slip + bottleneck) on Ma tab -> trigger bar shows ONLY bottleneck reason (slip deduplicated)
			const snapMixed = await makeSnapshot({
				todayIso: "2026-06-15",
				courses: [cAct],
				topics: [t1],
				gpsPulseText: "Algoritmusok: 3 nap csúszás (+80 perc/nap)",
				trigger: {
					triggerKey: "mixed-key",
					reasons: [
						"1 vizsga 2 napnál nagyobb csúszásban van",
						"2 elakadási góc azonosítva",
					],
					dismissed: false,
				},
			});

			const container2 = new FakeNode("div");
			const ac2 = new AbortController();
			const unmount2 = mountPlannerView(
				makeMockCtx({ getSnapshot: () => snapMixed }),
				container2 as unknown as HTMLElement,
				ac2.signal,
			);
			try {
				await new Promise((r) => setTimeout(r, 0));

				assert.equal(container2.findAll((n) => n.className.includes("ep-summary-wrap")).length, 0);
				const bars = container2.findAll((n) => n.className.includes("ep-strategy-trigger-bar"));
				assert.equal(bars.length, 1);
				assert.ok(bars[0]!.fullText.includes("2 elakadási góc azonosítva"));
				assert.equal(bars[0]!.fullText.includes("csúszásban van"), false);
			} finally {
				unmount2();
				ac2.abort();
			}
		});
	});
});
