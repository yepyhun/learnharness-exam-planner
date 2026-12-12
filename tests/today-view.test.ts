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
	PluginManifest,
	PluginTools,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import {
	describePracticeRowUrgency,
	formatCleanPracticeTitle,
	renderTodayView,
	type TodayViewCallbacks,
} from "../src/today-view.ts";
import type { PlannerSnapshot, PracticeTopicProjection, SmartPracticeRow } from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ep-today-ui-"): string {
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

class FakeDomNode {
	tagName: string;
	className = "";
	textContent = "";
	title = "";
	hidden = false;
	disabled = false;
	children: FakeDomNode[] = [];
	attrs = new Map<string, string>();
	style: Record<string, string> = {};
	listeners = new Map<string, Array<() => void>>();

	constructor(tagName: string) {
		this.tagName = tagName.toLowerCase();
	}
	appendChild(child: FakeDomNode): FakeDomNode {
		this.children.push(child);
		return child;
	}
	append(...nodes: Array<FakeDomNode | string>): void {
		for (const n of nodes) {
			if (typeof n === "string") {
				const txt = new FakeDomNode("#text");
				txt.textContent = n;
				this.children.push(txt);
			} else {
				this.children.push(n);
			}
		}
	}
	replaceChildren(...nodes: Array<FakeDomNode | string>): void {
		this.children = [];
		this.append(...nodes);
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
		if (k === "title") this.title = v;
	}
	getAttribute(k: string): string | null {
		if (k === "title" && this.title) return this.title;
		return this.attrs.get(k) ?? null;
	}
	addEventListener(type: string, fn: () => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	click(): void {
		for (const fn of this.listeners.get("click") ?? []) fn();
	}
	get fullText(): string {
		return [this.textContent, ...this.children.map((c) => c.fullText)].filter(Boolean).join(" ");
	}
	findAll(pred: (n: FakeDomNode) => boolean): FakeDomNode[] {
		const out: FakeDomNode[] = [];
		if (pred(this)) out.push(this);
		for (const c of this.children) out.push(...c.findAll(pred));
		return out;
	}
}

async function withFakeDocument<T>(fn: () => Promise<T> | T): Promise<T> {
	const g = globalThis as Record<string, unknown>;
	const prevDoc = g.document;
	g.document = {
		activeElement: null,
		createElement: (tag: string) => new FakeDomNode(tag),
		createTextNode: (text: string) => {
			const n = new FakeDomNode("#text");
			n.textContent = text;
			return n;
		},
	};
	try {
		return await fn();
	} finally {
		if (prevDoc === undefined) delete g.document;
		else g.document = prevDoc;
	}
}

function makeProjection(overrides: Partial<PracticeTopicProjection> = {}): PracticeTopicProjection {
	return {
		targetKey: overrides.targetKey ?? "topic:t-1",
		target: overrides.target ?? { kind: "topic", topicId: "t-1" },
		sourceKind: overrides.sourceKind ?? "manual",
		containerId: overrides.containerId ?? "c-1",
		containerName: overrides.containerName ?? "Biokémia",
		containerColor: overrides.containerColor ?? "#3b82f6",
		title: overrides.title ?? "Glikolízis",
		moduleTitle: overrides.moduleTitle !== undefined ? overrides.moduleTitle : null,
		examDate: overrides.examDate ?? "2026-06-20",
		daysUntilExam: overrides.daysUntilExam !== undefined ? overrides.daysUntilExam : 10,
		bufferDays: overrides.bufferDays ?? 3,
		inBufferWindow: overrides.inBufferWindow ?? false,
		lifecycle: overrides.lifecycle ?? "practiced",
		badge: overrides.badge !== undefined ? overrides.badge : "due_today",
		reasonTag: overrides.reasonTag !== undefined ? overrides.reasonTag : "due",
		dueToday: overrides.dueToday ?? true,
		isSecure: overrides.isSecure ?? false,
		priorityScore: overrides.priorityScore ?? 0.65,
		stability: overrides.stability ?? 3.2,
		difficulty: overrides.difficulty ?? 5.1,
		reps: overrides.reps ?? 2,
		lapses: overrides.lapses ?? 0,
		rToday: overrides.rToday ?? 0.82,
		rExamSkip: overrides.rExamSkip ?? 0.55,
		deltaRExam: overrides.deltaRExam ?? 0.25,
		dueDay: overrides.dueDay !== undefined ? overrides.dueDay : "2026-06-10",
		lastPracticeDay: overrides.lastPracticeDay !== undefined ? overrides.lastPracticeDay : "2026-06-08",
		lastTeachDay: overrides.lastTeachDay !== undefined ? overrides.lastTeachDay : "2026-06-06",
		activeMistakeCount: overrides.activeMistakeCount ?? 0,
		hasSevereMistake: overrides.hasSevereMistake ?? false,
		mistakeBoost: overrides.mistakeBoost ?? 0,
		openRetestCount: overrides.openRetestCount ?? 0,
		evidence: overrides.evidence ?? {
			level: "none",
			independentCount: 0,
			totalPracticeCount: 0,
			hasOpenRetest: false,
			hasSevereMistake: false,
		},
		lastMissClass: overrides.lastMissClass ?? null,
		lastVerdictSnippet: overrides.lastVerdictSnippet ?? null,
		linkedSessionIds: overrides.linkedSessionIds ?? ["s-1"],
	};
}

function makeRow(overrides: Partial<SmartPracticeRow> = {}, projOverrides: Partial<PracticeTopicProjection> = {}): SmartPracticeRow {
	const projection = makeProjection({
		...(overrides.title ? { title: overrides.title } : {}),
		...(overrides.containerName ? { containerName: overrides.containerName } : {}),
		...(overrides.sourceKind ? { sourceKind: overrides.sourceKind } : {}),
		...(overrides.daysUntilExam !== undefined ? { daysUntilExam: overrides.daysUntilExam } : {}),
		...(overrides.badge ? { badge: overrides.badge } : {}),
		...(overrides.reasonTag !== undefined ? { reasonTag: overrides.reasonTag } : {}),
		...(overrides.activeMistakeCount !== undefined ? { activeMistakeCount: overrides.activeMistakeCount } : {}),
		...(overrides.openRetestCount !== undefined ? { openRetestCount: overrides.openRetestCount } : {}),
		...projOverrides,
	});
	return {
		targetKey: overrides.targetKey ?? projection.targetKey,
		target: overrides.target ?? projection.target,
		title: overrides.title ?? projection.title,
		containerName: overrides.containerName ?? projection.containerName,
		containerColor: overrides.containerColor ?? projection.containerColor,
		sourceKind: overrides.sourceKind ?? projection.sourceKind,
		examDate: overrides.examDate !== undefined ? overrides.examDate : projection.examDate,
		daysUntilExam: overrides.daysUntilExam !== undefined ? overrides.daysUntilExam : projection.daysUntilExam,
		badge: overrides.badge ?? (projection.badge ?? "ok"),
		reasonTag: overrides.reasonTag !== undefined ? overrides.reasonTag : projection.reasonTag,
		priorityScore: overrides.priorityScore ?? projection.priorityScore,
		activeMistakeCount: overrides.activeMistakeCount ?? projection.activeMistakeCount,
		openRetestCount: overrides.openRetestCount ?? projection.openRetestCount,
		tooltip: overrides.tooltip ?? "FSRS tooltip: R=82%, S=3.2d",
		projection,
	};
}

function createBackendHarness(opts: { dataDirectory: string; sessions?: ChatListItem[] }) {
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
		version: "4.6.0",
		minAppVersion: "0.7.0",
		main: "main.js",
		backend: "backend.cjs",
	};
	const ctx: PluginBackendContext = {
		pluginId: "exam-planner",
		manifest,
		directory: opts.dataDirectory,
		dataDirectory: opts.dataDirectory,
		signal: abortController.signal,
		cleanup: () => undefined,
		handle(name: string, fn: (input: unknown) => unknown | Promise<unknown>) {
			handlers.set(name, fn);
			return () => {
				handlers.delete(name);
			};
		},
		events: { on: () => () => undefined, emit() {} },
		registerInstructions: () => () => undefined,
		registerTools: (_f: PluginTools) => () => undefined,
		registerHttpRoute: () => () => undefined,
		learning: {
			directory: opts.dataDirectory,
			listSessions: () => opts.sessions ?? [],
			getSession: () => null,
			graph: () => graph,
			readGraphFile: () => {
				throw new Error("unused");
			},
		},
		inference: {
			catalog: async () => ({ providers: [], defaultProvider: null, defaultModel: null }),
			complete: async () => {
				throw new Error("unused");
			},
		} as unknown as PluginBackendContext["inference"],
		logger: { info() {}, warn() {}, error() {}, debug() {} },
	} as unknown as PluginBackendContext;

	activate(ctx);
	return {
		async call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> {
			const fn = handlers.get(name);
			if (!fn) throw new Error(`Missing handler: ${name}`);
			return (await fn(input)) as T;
		},
		dispose() {
			abortController.abort();
		},
	};
}

function makeMockFrontendCtx(onMountBtn?: () => void) {
	return {
		call: async () => {
			throw new Error("unused");
		},
		onNotification: () => () => undefined,
		onResync: () => () => undefined,
		onAppEvent: () => () => undefined,
		app: { openSession: () => undefined, navigate: () => undefined },
		ui: {
			mountBadge: (el: FakeDomNode, o: { text: string }) => {
				el.textContent = o.text;
				return { dispose: () => undefined, update: () => undefined };
			},
			mountButton: (el: FakeDomNode, o: { label: string; onClick?: () => void }) => {
				onMountBtn?.();
				const btn = new FakeDomNode("button");
				btn.textContent = o.label;
				if (o.onClick) btn.addEventListener("click", o.onClick);
				el.appendChild(btn);
				return { dispose: () => undefined, update: () => undefined };
			},
			openDialog: () => ({ dispose: () => undefined }),
		},
	} as unknown as PluginFrontendContext;
}

describe("Today Practice UI — E1 (D1–D4 + W1): formatCleanPracticeTitle", () => {
	it("D1: vezető [KÖR 1 - 75%] prefix és záró meta-zárójel leválasztása, metaHint=%", () => {
		const r1 = formatCleanPracticeTitle("[KÖR 1 - 75%] 03. Golgi, szekréció és vezikuláris transzport (12,3% | fix 5p TEM)");
		assert.equal(r1.displayTitle, "03. Golgi, szekréció és vezikuláris transzport");
		assert.equal(r1.metaHint, "12,3%");

		const r2 = formatCleanPracticeTitle("[KÖR 2] 08. Vázizom-kontrakció (10,8% | 12.3 Izom KIZÁRVA)");
		assert.equal(r2.displayTitle, "08. Vázizom-kontrakció");
		assert.equal(r2.metaHint, "10,8%");

		const r3 = formatCleanPracticeTitle("[KÖR 1] Membrántranszport");
		assert.equal(r3.displayTitle, "Membrántranszport");
		assert.equal(r3.metaHint, "KÖR 1");
	});

	it("D2 + W1: (RAAS), (ATP) és legitim >24 kar. zárójeles alcímek MEGMARADNAK", () => {
		const raas = formatCleanPracticeTitle("Renin–angiotenzin rendszer (RAAS)");
		assert.equal(raas.displayTitle, "Renin–angiotenzin rendszer (RAAS)");
		assert.equal(raas.metaHint, null);

		const atp = formatCleanPracticeTitle("Oxidatív foszforiláció (ATP)");
		assert.equal(atp.displayTitle, "Oxidatív foszforiláció (ATP)");
		assert.equal(atp.metaHint, null);

		// W1: >24 chars WITHOUT meta markers (|, %, kizárva, fix \d) must NOT be stripped!
		const nephron = formatCleanPracticeTitle("Nefron (glomerulus, proximális tubulus, Henle-kacs)");
		assert.equal(nephron.displayTitle, "Nefron (glomerulus, proximális tubulus, Henle-kacs)");
		assert.equal(nephron.metaHint, null);
	});

	it("D3: üres/sérült zárójelek és whitespace biztonságos fallback", () => {
		assert.deepEqual(formatCleanPracticeTitle("[] (üres)"), { displayTitle: "(üres)", metaHint: null });
		assert.deepEqual(formatCleanPracticeTitle("[]"), { displayTitle: "[]", metaHint: null });
		assert.deepEqual(formatCleanPracticeTitle("   \t  "), { displayTitle: "Névtelen tétel", metaHint: null });
	});
});

describe("Today Practice UI — E3 (D3 + W2): describePracticeRowUrgency", () => {
	it("hiba/retest, csúszás, közeli vizsga, 1. gyakorlás, tomorrow/ok és hibás/jövőbeli dátumok", () => {
		// 1. Severe mistake + retest + overdue -> danger pill, overdue moved to metaParts
		const u1 = describePracticeRowUrgency(
			makeRow(
				{ title: "[KÖR 1] Glikolízis (12,3% | fix 5p)", activeMistakeCount: 2, openRetestCount: 1, daysUntilExam: 8 },
				{ hasSevereMistake: true, dueDay: "2026-06-07", lastPracticeDay: "2026-06-09" },
			),
			"2026-06-10",
		);
		assert.equal(u1.pillLabel, "2 hiba · újrateszt");
		assert.equal(u1.pillTone, "danger");
		assert.ok(u1.metaParts.includes("12,3%"));
		assert.ok(u1.metaParts.includes("3 napja csúszik"));
		assert.ok(u1.metaParts.includes("utoljára tegnap"));
		assert.ok(u1.metaParts.some((p) => p.includes("8 nap")));

		// 2. Overdue >= 3 -> danger; overdue 1-2 -> warning
		const uOver3 = describePracticeRowUrgency(makeRow({}, { dueDay: "2026-06-06" }), "2026-06-10");
		assert.equal(uOver3.pillLabel, "4 napja csúszik");
		assert.equal(uOver3.pillTone, "danger");

		const uOver1 = describePracticeRowUrgency(makeRow({}, { dueDay: "2026-06-09" }), "2026-06-10");
		assert.equal(uOver1.pillLabel, "1 napja csúszik");
		assert.equal(uOver1.pillTone, "warning");

		// 3. Near exam (0, 1, 3 days) -> no duplicate exam countdown in metaParts
		const uExam0 = describePracticeRowUrgency(makeRow({ daysUntilExam: 0, reasonTag: "before_exam" }), "2026-06-10");
		assert.equal(uExam0.pillLabel, "Ma a vizsga");
		assert.equal(uExam0.pillTone, "danger");
		assert.ok(!uExam0.metaParts.some((p) => p.toLowerCase().includes("vizsga") || p.includes("Ma van")));

		const uExam1 = describePracticeRowUrgency(makeRow({ daysUntilExam: 1, reasonTag: "before_exam" }), "2026-06-10");
		assert.equal(uExam1.pillLabel, "Vizsga holnap");
		assert.equal(uExam1.pillTone, "danger");

		const uExam3 = describePracticeRowUrgency(makeRow({ daysUntilExam: 3, reasonTag: "before_exam" }), "2026-06-10");
		assert.equal(uExam3.pillLabel, "Vizsga: 3 nap");
		assert.equal(uExam3.pillTone, "warning");

		// W2: before_exam with daysUntilExam === null or < 0 must NEVER emit "Vizsga: null nap" or negative!
		const uNullBeforeExam = describePracticeRowUrgency(
			makeRow({ daysUntilExam: null, reasonTag: "before_exam" }, { dueDay: "2026-06-10" }),
			"2026-06-10",
		);
		assert.equal(uNullBeforeExam.pillLabel, "Ma esedékes");
		assert.ok(!uNullBeforeExam.pillLabel.includes("null"));

		// W2: future lastPracticeDay / lastTeachDay -> NEVER emit negative "-1 napja"!
		const uFutureLast = describePracticeRowUrgency(
			makeRow({ reasonTag: "first_practice" }, { dueDay: "bad-date", lastPracticeDay: "2026-06-12", lastTeachDay: "2026-06-15" }),
			"2026-06-10",
		);
		assert.equal(uFutureLast.pillLabel, "1. gyakorlás");
		assert.equal(uFutureLast.pillTone, "info");
		const joined = uFutureLast.metaParts.join(" · ");
		assert.ok(!joined.includes("NaN") && !joined.includes("-"), `Must not contain NaN or negative diff: ${joined}`);

		// Tomorrow / Ok -> muted
		const uTom = describePracticeRowUrgency(makeRow({ badge: "tomorrow" }), "2026-06-10");
		assert.equal(uTom.pillLabel, "Holnap");
		assert.equal(uTom.pillTone, "muted");
	});
});

describe("Today Practice UI — E2 & E4 (D4, D5, W3): renderTodayView kompakt kártya, XSS-védelem és 0ms overflow toggle", () => {
	it("E2 + D4 + D5: 0 <img> XSS, 1-soros .ep-hero-row-title + teljes tooltip, 0 .ep-tech-details és 0 .ep-triage-note", async () => {
		const dataDir = makeTempDir();
		const sessions: ChatListItem[] = [
			{
				id: "s-xss",
				title: "Tanulás",
				createdAt: "2026-06-01T08:00:00.000Z",
				updatedAt: "2026-06-05T10:00:00.000Z",
				kind: "teach",
				messageCount: 6,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];
		const h = createBackendHarness({ dataDirectory: dataDir, sessions });
		try {
			const c = await h.call<PlannerSnapshot>("save-course", {
				name: "Biokémia",
				color: "#3b82f6",
				examDate: "2026-06-20",
				todayIso: "2026-06-10",
			});
			const xssTitle = `<img src=x onerror=alert(1)> Szívizom ${"A".repeat(150)} (14,2% | fix 4p)`;
			await h.call("save-topic", {
				courseId: c.state.courses[0]!.id,
				title: xssTitle,
				status: "in_progress",
				confidence: 4,
				linkedSessionIds: ["s-xss"],
				todayIso: "2026-06-10",
			});
			const snap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
			// Stored topic.title must remain 100% untouched!
			assert.equal(snap.state.topics[0]!.title, xssTitle);

			await withFakeDocument(() => {
				const ac = new AbortController();
				const root = renderTodayView(makeMockFrontendCtx(), snap, ac.signal, {
					launchingKeys: new Set(),
					onLaunchSmart: () => undefined,
					onOpenNewCourse: () => undefined,
					onOpenCoursesTab: () => undefined,
				}) as unknown as FakeDomNode;

				assert.equal(root.findAll((n) => n.tagName === "img").length, 0, "D4 XSS: 0 <img> elements");
				assert.equal(root.findAll((n) => n.className.includes("ep-tech-details")).length, 0, "0 .ep-tech-details");
				assert.equal(root.findAll((n) => n.className.includes("ep-triage-note")).length, 0, "0 .ep-triage-note in Hero");

				const titles = root.findAll((n) => n.className.includes("ep-hero-row-title"));
				assert.equal(titles.length, 1);
				assert.equal(titles[0]!.title, xssTitle, "Tooltip preserves full original title");
				assert.ok(!titles[0]!.textContent.includes("fix 4p"), "Trailing meta stripped visually");
				assert.equal(root.findAll((n) => n.getAttribute("data-ep-overflow-toggle") === "true").length, 0, "No toggle when 0 overflow");
				ac.abort();
			});
		} finally {
			h.dispose();
		}
	});

	it("E4 + D5 + W3: 20 aktív + 2 lejárt (cap=3) -> hero=3, overflow=17 (0 lejárt), 0ms toggle 0 extra mountButton-nal és indítható Gyakorlás", async () => {
		const dataDir = makeTempDir();
		const sessions: ChatListItem[] = Array.from({ length: 22 }, (_, i) => ({
			id: `s-${i}`,
			title: `Session ${i}`,
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-05T10:00:00.000Z",
			kind: "teach",
			messageCount: 6,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		}));

		const h = createBackendHarness({ dataDirectory: dataDir, sessions });
		try {
			const cAct = await h.call<PlannerSnapshot>("save-course", {
				name: "Aktív vizsga",
				color: "#3b82f6",
				examDate: "2026-06-20",
				todayIso: "2026-06-10",
			});
			const activeCourseId = cAct.state.courses[0]!.id;
			for (let i = 0; i < 20; i += 1) {
				await h.call("save-topic", {
					courseId: activeCourseId,
					title: `Aktív tétel ${i + 1}`,
					status: "in_progress",
					confidence: 4,
					linkedSessionIds: [`s-${i}`],
					todayIso: "2026-06-10",
				});
			}

			const cExp = await h.call<PlannerSnapshot>("save-course", {
				name: "Lejárt vizsga",
				color: "#ef4444",
				examDate: "2026-06-07",
				todayIso: "2026-06-10",
			});
			const expiredCourseId = cExp.state.courses.find((c) => c.name === "Lejárt vizsga")!.id;
			for (let i = 20; i < 22; i += 1) {
				await h.call("save-topic", {
					courseId: expiredCourseId,
					title: `Lejárt tétel ${i}`,
					status: "in_progress",
					confidence: 4,
					linkedSessionIds: [`s-${i}`],
					todayIso: "2026-06-10",
				});
			}

			const snap = await h.call<PlannerSnapshot>("get-state", { todayIso: "2026-06-10" });
			assert.equal(snap.smartDashboard.heroPracticeRows.length, 3);
			assert.equal(snap.smartDashboard.overflowPracticeRows?.length, 17);
			assert.equal(snap.smartDashboard.totalDuePracticeCount, 20);
			assert.ok(
				!(snap.smartDashboard.overflowPracticeRows ?? []).some((r) => r.daysUntilExam !== null && r.daysUntilExam < 0),
				"0 expired exams in overflowPracticeRows",
			);

			await withFakeDocument(() => {
				const ac = new AbortController();
				let mountBtnCount = 0;
				const launched: string[] = [];
				const callbacks: TodayViewCallbacks = {
					launchingKeys: new Set(),
					onLaunchSmart: (_t, _k, key) => launched.push(key),
					onOpenNewCourse: () => undefined,
					onOpenCoursesTab: () => undefined,
				};
				const root = renderTodayView(makeMockFrontendCtx(() => { mountBtnCount += 1; }), snap, ac.signal, callbacks) as unknown as FakeDomNode;

				const toggle = root.findAll((n) => n.getAttribute("data-ep-overflow-toggle") === "true")[0];
				assert.ok(toggle, "Overflow toggle button must exist");
				assert.equal(toggle.getAttribute("aria-expanded"), "false");
				assert.equal(toggle.textContent, "További 17 esedékes tétel mutatása");

				const overflowList = root.findAll((n) => n.getAttribute("data-ep-overflow-list") === "true")[0];
				assert.ok(overflowList, "Pre-rendered overflow list must exist");
				assert.equal(overflowList.hidden, true);

				const mountsBeforeToggle = mountBtnCount;
				// Click toggle -> expands instantaneously with 0 new mountButton calls (W3!)
				toggle.click();
				assert.equal(toggle.getAttribute("aria-expanded"), "true");
				assert.equal(toggle.textContent, "További 17 esedékes tétel elrejtése");
				assert.equal(overflowList.hidden, false);
				assert.equal(mountBtnCount, mountsBeforeToggle, "W3: local toggle must NOT re-mount buttons");

				// Click Gyakorlás inside an overflow row
				const overflowBtn = overflowList.findAll((n) => n.tagName === "button" && n.textContent === "Gyakorlás")[0];
				assert.ok(overflowBtn, "Overflow row must have actionable Gyakorlás button");
				overflowBtn.click();
				assert.equal(launched.length, 1);

				// Toggle closed again -> 0 new mounts
				toggle.click();
				assert.equal(overflowList.hidden, true);
				assert.equal(mountBtnCount, mountsBeforeToggle);
				ac.abort();
			});
		} finally {
			h.dispose();
		}
	});
});
