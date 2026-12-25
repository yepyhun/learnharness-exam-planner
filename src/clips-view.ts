import type { PluginFrontendContext } from "learnharness-plugin-api";
import { isTopicWeakForReview } from "./planner.ts";
import {
	MAX_CLIP_IMAGE_BYTES,
	type Course,
	type DeleteStudyClipResult,
	type GetClipImageResult,
	type GetStudyClipsResult,
	type MoveStudyClipResult,
	type PracticeTopicProjection,
	type SaveStudyClipResult,
	type StudyClip,
	type StudyClipsSummary,
	type Topic,
} from "./types.ts";
import {
	STATIC_MORE_SVG,
	STATIC_PLUS_SVG,
	base64ToUint8,
	createEl,
	formatErrorMessage,
	uint8ToBase64,
} from "./ui-helpers.ts";

export interface ClipsViewState {
	focusedTopicId: string | null;
	weakOnly: boolean;
	search: string;
}

export interface FlipbookEntry {
	topic: Topic;
	clips: StudyClip[];
	isWeak: boolean;
}

export function foldHungarianSearch(text: string): string {
	return text
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.trim();
}

export function formatFlipbookTopicTitle(topic: Topic): string {
	const trimmed = topic.title.trim();
	const prefixRe = new RegExp(`^${topic.order}\\s*[.):-]\\s*`);
	if (prefixRe.test(trimmed)) return trimmed;
	return `${topic.order}. ${trimmed}`;
}

export function buildFlipbookEntries(opts: {
	topics: readonly Topic[];
	clips: readonly StudyClip[];
	projectionsByKey: Readonly<Record<string, PracticeTopicProjection>>;
	targetRetention: number;
	weakOnly: boolean;
	search: string;
}): FlipbookEntry[] {
	const clipsByTopic = new Map<string, StudyClip[]>();
	for (const clip of opts.clips) {
		let arr = clipsByTopic.get(clip.topicId);
		if (!arr) {
			arr = [];
			clipsByTopic.set(clip.topicId, arr);
		}
		arr.push(clip);
	}
	for (const arr of clipsByTopic.values()) {
		arr.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	}

	const sortedTopics = opts.topics.slice().sort((a, b) => a.order - b.order);
	const query = foldHungarianSearch(opts.search);
	const entries: FlipbookEntry[] = [];

	for (const topic of sortedTopics) {
		const topicClips = clipsByTopic.get(topic.id);
		if (!topicClips || topicClips.length === 0) continue;

		const proj = opts.projectionsByKey[`topic:${topic.id}`];
		const isWeak = isTopicWeakForReview({
			status: topic.status,
			confidence: topic.confidence,
			reps: proj?.reps ?? 0,
			lifecycle: proj?.lifecycle ?? "unstarted",
			activeMistakeCount: proj?.activeMistakeCount ?? 0,
			openRetestCount: proj?.openRetestCount ?? 0,
			rExamSkip: proj?.rExamSkip ?? null,
			targetRetention: opts.targetRetention,
		});

		if (opts.weakOnly && !isWeak) continue;

		if (query) {
			const titleMatches = foldHungarianSearch(topic.title).includes(query);
			if (titleMatches) {
				entries.push({ topic, clips: topicClips, isWeak });
			} else {
				const matchingClips = topicClips.filter((c) => foldHungarianSearch(c.searchText).includes(query));
				if (matchingClips.length > 0) {
					entries.push({ topic, clips: matchingClips, isWeak });
				}
			}
		} else {
			entries.push({ topic, clips: topicClips, isWeak });
		}
	}

	return entries;
}

export function resolveFlipbookIndex(entries: readonly FlipbookEntry[], focusedTopicId: string | null): number {
	if (entries.length === 0) return -1;
	if (focusedTopicId) {
		const found = entries.findIndex((e) => e.topic.id === focusedTopicId);
		if (found >= 0) return found;
	}
	return 0;
}

export function shouldIgnoreFlipbookKeyEvent(
	event: { target?: unknown; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean },
	doc: Pick<Document, "querySelector">,
): boolean {
	if (event.metaKey || event.ctrlKey || event.altKey) return true;
	const target = event.target as
		| { tagName?: string; isContentEditable?: boolean; closest?: (sel: string) => unknown }
		| null
		| undefined;
	if (target) {
		const tag = (target.tagName ?? "").toUpperCase();
		if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
		if (target.isContentEditable) return true;
		if (typeof target.closest === "function" && target.closest('[contenteditable="true"], [contenteditable=""]')) {
			return true;
		}
	}
	if (doc.querySelector('[role="dialog"], [role="menu"]')) return true;
	return false;
}

/**
 * LRU Blob URL cache (`maxEntries = 40`) a `mountPlannerView` életciklusához kötve.
 * Kiléptetéskor és `revokeAll()`-kor 100%-ban felszabadítja az `URL.createObjectURL` hivatkozásokat.
 */
export class ClipImageBlobCache {
	private readonly maxEntries: number;
	private readonly urls = new Map<string, string>();
	private readonly inflight = new Map<string, Promise<string | null>>();
	private generation = 0;

	constructor(maxEntries = 40) {
		this.maxEntries = Math.max(1, maxEntries);
	}

	get size(): number {
		return this.urls.size;
	}

	getCached(imageId: string): string | undefined {
		const existing = this.urls.get(imageId);
		if (!existing) return undefined;
		// LRU refresh
		this.urls.delete(imageId);
		this.urls.set(imageId, existing);
		return existing;
	}

	async getOrLoad(ctx: PluginFrontendContext, imageId: string): Promise<string | null> {
		const cached = this.getCached(imageId);
		if (cached) return cached;

		const pending = this.inflight.get(imageId);
		if (pending) return pending;

		const gen = this.generation;
		const task = ctx
			.call<GetClipImageResult>("get-clip-image", { imageId })
			.then((res) => {
				if (gen !== this.generation) return null;
				const bytes = base64ToUint8(res.base64);
				const copy = new Uint8Array(bytes.byteLength);
				copy.set(bytes);
				const blob = new Blob([copy.buffer], { type: res.mime });
				const url = URL.createObjectURL(blob);
				this.put(imageId, url);
				return url;
			})
			.finally(() => {
				if (this.inflight.get(imageId) === task) {
					this.inflight.delete(imageId);
				}
			});

		this.inflight.set(imageId, task);
		return task;
	}

	private put(imageId: string, url: string): void {
		const prev = this.urls.get(imageId);
		if (prev && prev !== url) {
			try {
				URL.revokeObjectURL(prev);
			} catch {
				// ignore
			}
			this.urls.delete(imageId);
		}
		this.urls.set(imageId, url);
		while (this.urls.size > this.maxEntries) {
			const oldestKey = this.urls.keys().next().value;
			if (oldestKey === undefined) break;
			const oldestUrl = this.urls.get(oldestKey);
			this.urls.delete(oldestKey);
			if (oldestUrl) {
				try {
					URL.revokeObjectURL(oldestUrl);
				} catch {
					// ignore
				}
			}
		}
	}

	revokeAll(): void {
		this.generation += 1;
		for (const url of this.urls.values()) {
			try {
				URL.revokeObjectURL(url);
			} catch {
				// ignore
			}
		}
		this.urls.clear();
		this.inflight.clear();
	}
}

/**
 * `Forrás ↗` ugrás: megnyitja a chatet, majd a plugin aktivációs `ctx.signal`-jához kötött
 * időkorlátos figyelővel (max 5s, 50ms poll) megvárja a `/chat/<chatId>` útvonalat,
 * és beállítja a `#message-<sourceMessageId>` hash-t a host `SessionMessageNavigation` számára.
 */
export function scheduleSourceMessageJump(
	ctx: PluginFrontendContext,
	chatId: string,
	sourceMessageId: string | undefined,
	opts: {
		timeoutMs?: number;
		pollMs?: number;
		setHash?: (hash: string) => void;
	} = {},
): void {
	if (!chatId || ctx.signal.aborted) return;
	const expectedPath = `/chat/${encodeURIComponent(chatId)}`;
	const initialPath = ctx.app.pathname();
	ctx.app.openSession(chatId);

	if (!sourceMessageId) return;

	const targetHash = `#${encodeURIComponent(`message-${sourceMessageId}`)}`;
	const applyHash =
		opts.setHash ??
		((hash: string) => {
			if (typeof window !== "undefined" && window.location) {
				window.location.hash = hash;
			}
		});

	const timeoutMs = opts.timeoutMs ?? 5000;
	const pollMs = opts.pollMs ?? 50;
	const deadline = Date.now() + timeoutMs;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let sawNavigationAwayFromInitial = false;

	const stop = () => {
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		ctx.signal.removeEventListener("abort", stop);
	};

	const tick = () => {
		if (ctx.signal.aborted) {
			stop();
			return;
		}
		const curPath = ctx.app.pathname();
		if (curPath === expectedPath) {
			stop();
			applyHash(targetHash);
			return;
		}
		if (curPath !== initialPath) {
			if (sawNavigationAwayFromInitial && curPath !== expectedPath) {
				// A felhasználó másik útvonalra navigált el
				stop();
				return;
			}
			sawNavigationAwayFromInitial = true;
		}
		if (Date.now() >= deadline) {
			stop();
			return;
		}
		timer = setTimeout(tick, pollMs);
	};

	ctx.signal.addEventListener("abort", stop, { once: true });
	tick();
}

export interface StudyClipsPanelOptions {
	course: Course;
	allCourses: readonly Course[];
	allTopics: readonly Topic[];
	projectionsByKey: Readonly<Record<string, PracticeTopicProjection>>;
	targetRetention: number;
	viewState: ClipsViewState;
	blobCache: ClipImageBlobCache;
	onSummaryChanged?: (summary: StudyClipsSummary, infoMessage?: string) => void;
	onError?: (error: unknown) => void;
	dialogSignal?: AbortSignal;
	expectedCourseClipCount?: number;
}

export interface StudyClipsPanelController {
	readonly element: HTMLElement;
	update(nextOpts: StudyClipsPanelOptions): void;
	dispose(): void;
}

function topicMetadataSignature(topics: readonly Topic[]): string {
	return topics.map((t) => `${t.id}:${t.order}:${t.title}`).join("|");
}

/** Perzisztens Hasznos részek vezérlő: snapshot frissítéskor `.update()`-tel frissül, az 5 mp-es undo toast és a dialógusok életben maradnak. */
export function createStudyClipsController(
	ctx: PluginFrontendContext,
	initialOpts: StudyClipsPanelOptions,
	signal: AbortSignal,
): StudyClipsPanelController {
	let opts = initialOpts;
	const modalSignal = opts.dialogSignal ?? signal;

	const root = createEl("div", { className: "ep-clips-panel" });
	const innerHost = createEl("div", { className: "ep-clips-inner" });
	root.appendChild(innerHost);

	let courseTopics = opts.allTopics
		.filter((t) => t.courseId === opts.course.id)
		.sort((a, b) => a.order - b.order);
	let lastTopicSig = topicMetadataSignature(courseTopics);

	let clips: StudyClip[] = [];
	let loading = true;
	let mutatingClips = 0;
	let loadClipsSeq = 0;
	let disposed = false;
	let localError: string | null = null;
	let undoToast: { clipId: string; message: string } | null = null;
	let undoTimer: ReturnType<typeof setTimeout> | null = null;
	let innerAbort: AbortController | null = null;
	const listenerAbort = new AbortController();

	const clearUndoTimer = () => {
		if (undoTimer) {
			clearTimeout(undoTimer);
			undoTimer = null;
		}
	};

	const cleanupController = () => {
		if (disposed) return;
		disposed = true;
		clearUndoTimer();
		innerAbort?.abort();
		innerAbort = null;
		listenerAbort.abort();
	};

	signal.addEventListener("abort", cleanupController, { once: true });

	function getEntries(): FlipbookEntry[] {
		return buildFlipbookEntries({
			topics: courseTopics,
			clips,
			projectionsByKey: opts.projectionsByKey,
			targetRetention: opts.targetRetention,
			weakOnly: opts.viewState.weakOnly,
			search: opts.viewState.search,
		});
	}

	function getActiveTopicForPaste(): Topic | null {
		const entries = getEntries();
		const idx = resolveFlipbookIndex(entries, opts.viewState.focusedTopicId);
		if (idx >= 0 && entries[idx]) return entries[idx]!.topic;
		if (opts.viewState.focusedTopicId) {
			const exact = courseTopics.find((t) => t.id === opts.viewState.focusedTopicId);
			if (exact) return exact;
		}
		return courseTopics[0] ?? null;
	}

	async function loadClips(): Promise<void> {
		if (disposed || signal.aborted) return;
		const mySeq = ++loadClipsSeq;
		loading = true;
		renderInner();
		try {
			const res = await ctx.call<GetStudyClipsResult>("get-study-clips", { courseId: opts.course.id });
			if (disposed || signal.aborted || mySeq !== loadClipsSeq) return;
			clips = res.clips;
			localError = null;
		} catch (err) {
			if (disposed || signal.aborted || mySeq !== loadClipsSeq) return;
			localError = formatErrorMessage(err);
		} finally {
			if (mySeq === loadClipsSeq) {
				loading = false;
				if (!disposed && !signal.aborted) renderInner();
			}
		}
	}

	async function savePastedImageFile(file: File): Promise<void> {
		if (disposed || signal.aborted) return;
		const targetTopic = getActiveTopicForPaste();
		if (!targetTopic) {
			localError = "Adj hozzá legalább egy tételt ehhez a tantárgyhoz, mielőtt képet illesztesz be.";
			renderInner();
			return;
		}
		if (file.size > MAX_CLIP_IMAGE_BYTES) {
			localError = "A beillesztett kép meghaladja az 5 MiB méretkorlátot.";
			renderInner();
			return;
		}
		mutatingClips += 1;
		try {
			const ab = await file.arrayBuffer();
			if (disposed || signal.aborted) return;
			const dataBase64 = uint8ToBase64(new Uint8Array(ab));
			const alt = file.name && file.name !== "image.png" ? file.name.replace(/\.[^.]+$/, "").trim() : undefined;
			const saved = await ctx.call<SaveStudyClipResult>("save-study-clip", {
				courseId: opts.course.id,
				topicId: targetTopic.id,
				blocks: [{ kind: "image-upload", dataBase64, ...(alt ? { alt } : {}) }],
			});
			if (disposed || signal.aborted) return;
			loadClipsSeq += 1;
			loading = false;
			clips = [...clips, saved.clip];
			opts.viewState.focusedTopicId = targetTopic.id;
			localError = null;
			clearUndoTimer();
			undoToast = {
				clipId: saved.clip.id,
				message: `✓ Kép elmentve · ${saved.topicTitle}`,
			};
			undoTimer = setTimeout(() => {
				undoTimer = null;
				undoToast = null;
				if (!disposed && !signal.aborted) renderInner();
			}, 5000);
			if (typeof (undoTimer as { unref?: () => void }).unref === "function") {
				(undoTimer as { unref?: () => void }).unref!();
			}
			opts.onSummaryChanged?.(saved.summary);
			renderInner();
		} catch (err) {
			if (disposed || signal.aborted) return;
			localError = formatErrorMessage(err);
			renderInner();
		} finally {
			mutatingClips -= 1;
		}
	}

	function openImageLightbox(url: string, alt?: string): void {
		if (disposed || modalSignal.aborted) return;
		const handle = ctx.ui.openDialog(
			{
				title: alt || "Mentett ábra",
				content: (dlgEl, dlgSignal) => {
					const wrap = createEl("div", { className: "ep-dialog ep-clip-lightbox" });
					const img = createEl("img", {
						className: "ep-clip-lightbox-img",
						attrs: { src: url, alt: alt || "Mentett ábra" },
					});
					wrap.appendChild(img);
					if (alt) {
						wrap.appendChild(createEl("div", { className: "ep-muted ep-small ep-clip-lightbox-caption", text: alt }));
					}
					const footer = createEl("div", { className: "ep-dialog-footer" });
					const closeSlot = createEl("span");
					footer.appendChild(closeSlot);
					wrap.appendChild(footer);
					dlgEl.appendChild(wrap);
					ctx.ui.mountButton(
						closeSlot,
						{ label: "Bezárás", variant: "secondary", onClick: () => handle.dispose() },
						{ signal: dlgSignal },
					);
				},
			},
			{ signal: modalSignal },
		);
	}

	function openMoveClipDialog(clip: StudyClip): void {
		if (disposed || modalSignal.aborted) return;
		const coursesWithTopics = opts.allCourses
			.map((c) => ({
				course: c,
				topics: opts.allTopics.filter((t) => t.courseId === c.id).sort((a, b) => a.order - b.order),
			}))
			.filter((item) => item.topics.length > 0);
		if (coursesWithTopics.length === 0) return;

		let targetCourseId = clip.courseId;
		let targetTopicId = clip.topicId;

		const handle = ctx.ui.openDialog(
			{
				title: "Áthelyezés másik tételhez",
				content: (dlgEl, dlgSignal) => {
					const box = createEl("div", { className: "ep-dialog ep-clip-picker-dialog" });
					box.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Áthelyezés másik tételhez" }));

					const courseField = createEl("label", { className: "ep-field" });
					courseField.appendChild(createEl("span", { className: "ep-label", text: "Tantárgy" }));
					const courseSelect = createEl("select", { className: "ep-select" });
					for (const item of coursesWithTopics) {
						const opt = createEl("option", { text: item.course.name, attrs: { value: item.course.id } });
						if (item.course.id === targetCourseId) opt.selected = true;
						courseSelect.appendChild(opt);
					}
					courseField.appendChild(courseSelect);
					box.appendChild(courseField);

					const topicField = createEl("label", { className: "ep-field" });
					topicField.appendChild(createEl("span", { className: "ep-label", text: "Tétel" }));
					const topicSelect = createEl("select", { className: "ep-select" });
					const fillTopics = () => {
						topicSelect.replaceChildren();
						const found = coursesWithTopics.find((c) => c.course.id === targetCourseId);
						const list = found?.topics ?? [];
						if (!list.some((t) => t.id === targetTopicId) && list[0]) {
							targetTopicId = list[0].id;
						}
						for (const t of list) {
							const opt = createEl("option", {
								text: formatFlipbookTopicTitle(t),
								attrs: { value: t.id },
							});
							if (t.id === targetTopicId) opt.selected = true;
							topicSelect.appendChild(opt);
						}
					};
					fillTopics();
					courseSelect.addEventListener(
						"change",
						() => {
							targetCourseId = courseSelect.value;
							fillTopics();
						},
						{ signal: dlgSignal },
					);
					topicSelect.addEventListener(
						"change",
						() => {
							targetTopicId = topicSelect.value;
						},
						{ signal: dlgSignal },
					);
					topicField.appendChild(topicSelect);
					box.appendChild(topicField);

					const errEl = createEl("div", { className: "ep-error ep-small" });
					errEl.hidden = true;
					box.appendChild(errEl);

					const footer = createEl("div", { className: "ep-dialog-footer" });
					const cancelSlot = createEl("span");
					const moveSlot = createEl("span");
					footer.append(cancelSlot, moveSlot);
					box.appendChild(footer);
					dlgEl.appendChild(box);

					let moving = false;
					const cancelBtn = ctx.ui.mountButton(
						cancelSlot,
						{
							label: "Mégse",
							variant: "ghost",
							onClick: () => {
								if (moving) return;
								handle.dispose();
							},
						},
						{ signal: dlgSignal },
					);
					const moveBtn = ctx.ui.mountButton(
						moveSlot,
						{
							label: "Áthelyezés",
							variant: "default",
							onClick: async () => {
								if (moving || dlgSignal.aborted) return;
								moving = true;
								mutatingClips += 1;
								moveBtn.update({ label: "Mentés...", disabled: true });
								cancelBtn.update({ disabled: true });
								errEl.hidden = true;
								try {
									const res = await ctx.call<MoveStudyClipResult>("move-study-clip", {
										clipId: clip.id,
										targetCourseId,
										targetTopicId,
									});
									handle.dispose();
									loadClipsSeq += 1;
									loading = false;
									if (targetCourseId === opts.course.id) {
										clips = clips.map((c) => (c.id === clip.id ? res.clip : c));
										opts.viewState.focusedTopicId = targetTopicId;
									} else {
										clips = clips.filter((c) => c.id !== clip.id);
									}
									opts.onSummaryChanged?.(res.summary, "Mentés áthelyezve.");
									if (!disposed && !signal.aborted) renderInner();
								} catch (err) {
									if (!dlgSignal.aborted) {
										moving = false;
										moveBtn.update({ label: "Áthelyezés", disabled: false });
										cancelBtn.update({ disabled: false });
										errEl.textContent = formatErrorMessage(err);
										errEl.hidden = false;
									}
								} finally {
									mutatingClips -= 1;
								}
							},
						},
						{ signal: dlgSignal },
					);
				},
			},
			{ signal: modalSignal },
		);
	}

	function openDeleteClipConfirm(clip: StudyClip): void {
		if (disposed || modalSignal.aborted) return;
		const handle = ctx.ui.openDialog(
			{
				title: "Mentés törlése",
				content: (dlgEl, dlgSignal) => {
					const box = createEl("div", { className: "ep-dialog" });
					box.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Mentés törlése" }));
					box.appendChild(
						createEl("p", {
							className: "ep-muted",
							text: "Biztosan törlöd ezt a mentett részt? A művelet nem vonható vissza.",
						}),
					);
					const footer = createEl("div", { className: "ep-dialog-footer" });
					const cancelSlot = createEl("span");
					const delSlot = createEl("span");
					footer.append(cancelSlot, delSlot);
					box.appendChild(footer);
					dlgEl.appendChild(box);

					let deleting = false;
					const cancelBtn = ctx.ui.mountButton(
						cancelSlot,
						{
							label: "Mégse",
							variant: "ghost",
							onClick: () => {
								if (deleting) return;
								handle.dispose();
							},
						},
						{ signal: dlgSignal },
					);
					const delBtn = ctx.ui.mountButton(
						delSlot,
						{
							label: "Törlés",
							variant: "destructive",
							onClick: async () => {
								if (deleting || dlgSignal.aborted) return;
								deleting = true;
								mutatingClips += 1;
								delBtn.update({ label: "Törlés...", disabled: true });
								cancelBtn.update({ disabled: true });
								try {
									const res = await ctx.call<DeleteStudyClipResult>("delete-study-clip", {
										clipId: clip.id,
									});
									handle.dispose();
									loadClipsSeq += 1;
									loading = false;
									clips = clips.filter((c) => c.id !== clip.id);
									opts.onSummaryChanged?.(res.summary, "Mentés törölve.");
									if (!disposed && !signal.aborted) renderInner();
								} catch (err) {
									handle.dispose();
									opts.onError?.(err);
								} finally {
									mutatingClips -= 1;
								}
							},
						},
						{ signal: dlgSignal },
					);
				},
			},
			{ signal: modalSignal },
		);
	}

	function navigateStep(delta: -1 | 1): void {
		const entries = getEntries();
		if (entries.length <= 1) return;
		const idx = resolveFlipbookIndex(entries, opts.viewState.focusedTopicId);
		const nextIdx = idx + delta;
		if (nextIdx < 0 || nextIdx >= entries.length) return;
		opts.viewState.focusedTopicId = entries[nextIdx]!.topic.id;
		renderInner();
	}

	function renderInner(): void {
		if (signal.aborted) return;

		// Preserve search input focus/selection across re-renders
		const activeEl = typeof document !== "undefined" ? document.activeElement : null;
		let restoreSearch: { start: number | null; end: number | null } | null = null;
		if (
			activeEl &&
			typeof (activeEl as HTMLInputElement).getAttribute === "function" &&
			(activeEl as HTMLInputElement).getAttribute("data-ep-clips-search") === "true"
		) {
			restoreSearch = {
				start: (activeEl as HTMLInputElement).selectionStart ?? null,
				end: (activeEl as HTMLInputElement).selectionEnd ?? null,
			};
		}

		innerAbort?.abort();
		innerAbort = new AbortController();
		const innerSignal = innerAbort.signal;
		innerHost.replaceChildren();

		const allNonEmptyEntries = buildFlipbookEntries({
			topics: courseTopics,
			clips,
			projectionsByKey: opts.projectionsByKey,
			targetRetention: opts.targetRetention,
			weakOnly: false,
			search: "",
		});
		const entries = getEntries();
		const activeIdx = resolveFlipbookIndex(entries, opts.viewState.focusedTopicId);
		const activeEntry = activeIdx >= 0 ? entries[activeIdx]! : null;
		if (activeEntry && opts.viewState.focusedTopicId !== activeEntry.topic.id) {
			opts.viewState.focusedTopicId = activeEntry.topic.id;
		}

		// 1. Vezérlősáv
		const toolbar = createEl("div", { className: "ep-clips-toolbar" });

		// Tétel-választó
		const topicSelect = createEl("select", {
			className: "ep-select ep-clips-topic-select",
			attrs: { "aria-label": "Tétel kiválasztása" },
		});
		topicSelect.appendChild(
			createEl("option", {
				text: allNonEmptyEntries.length > 0 ? `Minden tétel (${allNonEmptyEntries.length})` : "Minden tétel",
				attrs: { value: "" },
			}),
		);
		for (const entry of entries) {
			const opt = createEl("option", {
				text: `${formatFlipbookTopicTitle(entry.topic)} (${entry.clips.length})`,
				attrs: { value: entry.topic.id },
			});
			if (activeEntry && entry.topic.id === activeEntry.topic.id) opt.selected = true;
			topicSelect.appendChild(opt);
		}
		topicSelect.addEventListener(
			"change",
			() => {
				opts.viewState.focusedTopicId = topicSelect.value || null;
				renderInner();
			},
			{ signal: innerSignal },
		);
		toolbar.appendChild(topicSelect);

		// Csak gyenge tételek toggle
		const weakBtn = createEl("button", {
			className: `ep-clips-toggle${opts.viewState.weakOnly ? " ep-clips-toggle-active" : ""}`,
			text: "Csak gyenge tételek",
			attrs: {
				type: "button",
				"aria-pressed": String(opts.viewState.weakOnly),
				"data-ep-clips-weak-toggle": "true",
			},
		});
		weakBtn.addEventListener(
			"click",
			() => {
				opts.viewState.weakOnly = !opts.viewState.weakOnly;
				renderInner();
			},
			{ signal: innerSignal },
		);
		toolbar.appendChild(weakBtn);

		// Keresőmező
		const searchInput = createEl("input", {
			className: "ep-input ep-clips-search",
			attrs: {
				type: "search",
				placeholder: "Keresés a mentésekben...",
				"data-ep-clips-search": "true",
			},
		});
		searchInput.value = opts.viewState.search;
		searchInput.addEventListener(
			"input",
			() => {
				opts.viewState.search = searchInput.value;
				renderInner();
			},
			{ signal: innerSignal },
		);
		toolbar.appendChild(searchInput);

		// + Kép beillesztése (Ctrl+V) gomb + rejtett file input fallback
		const fileInput = createEl("input", {
			attrs: {
				type: "file",
				accept: "image/png,image/jpeg,image/webp,image/gif",
				hidden: "true",
			},
		});
		fileInput.hidden = true;
		fileInput.addEventListener(
			"change",
			() => {
				const file = fileInput.files?.[0];
				fileInput.value = "";
				if (file) void savePastedImageFile(file);
			},
			{ signal: innerSignal },
		);
		const pasteSlot = createEl("span", { className: "ep-clips-paste-slot" });
		ctx.ui.mountButton(
			pasteSlot,
			{
				label: "Kép beillesztése (Ctrl+V)",
				icon: STATIC_PLUS_SVG,
				variant: "outline",
				size: "xs",
				disabled: courseTopics.length === 0,
				title: "Kép csatolása fájlból vagy vágólapról (Ctrl+V) az aktuális tételhez",
				onClick: () => fileInput.click(),
			},
			{ signal: innerSignal },
		);
		toolbar.append(pasteSlot, fileInput);
		innerHost.appendChild(toolbar);

		const restoreSearchFocus = () => {
			if (restoreSearch && typeof innerHost.querySelector === "function") {
				const nextSearch = innerHost.querySelector<HTMLInputElement>('input[data-ep-clips-search="true"]');
				if (nextSearch) {
					nextSearch.focus();
					if (restoreSearch.start !== null && restoreSearch.end !== null) {
						nextSearch.setSelectionRange(restoreSearch.start, restoreSearch.end);
					}
				}
			}
		};

		try {
			if (localError) {
				innerHost.appendChild(createEl("div", { className: "ep-banner ep-banner-error ep-small", text: localError }));
			}

			if (undoToast) {
				const toastRow = createEl("div", {
					className: "ep-clips-inline-toast",
					attrs: { role: "status" },
				});
				toastRow.appendChild(createEl("span", { text: undoToast.message }));
				const undoBtn = createEl("button", {
					className: "ep-clip-toast-undo",
					text: "Visszavonás",
					attrs: { type: "button" },
				});
				const clipIdToUndo = undoToast.clipId;
				undoBtn.addEventListener(
					"click",
					async () => {
						undoBtn.disabled = true;
						clearUndoTimer();
						mutatingClips += 1;
						try {
							const res = await ctx.call<DeleteStudyClipResult>("delete-study-clip", { clipId: clipIdToUndo });
							if (disposed || signal.aborted) return;
							loadClipsSeq += 1;
							loading = false;
							clips = clips.filter((c) => c.id !== clipIdToUndo);
							undoToast = null;
							opts.onSummaryChanged?.(res.summary, "Mentés visszavonva.");
							renderInner();
						} catch (err) {
							if (disposed || signal.aborted) return;
							localError = formatErrorMessage(err);
							renderInner();
						} finally {
							mutatingClips -= 1;
						}
					},
					{ signal: innerSignal },
				);
				toastRow.appendChild(undoBtn);
				innerHost.appendChild(toastRow);
			}

			if (loading) {
				innerHost.appendChild(
					createEl("div", { className: "ep-muted ep-small ep-clips-empty", text: "Mentések betöltése..." }),
				);
				return;
			}

			if (clips.length === 0) {
				const emptyBox = createEl("div", { className: "ep-empty-inline ep-clips-empty" });
				emptyBox.appendChild(
					createEl("div", {
						className: "ep-clips-empty-title",
						text: "Még nincs mentett hasznos rész ehhez a tantárgyhoz.",
					}),
				);
				emptyBox.appendChild(
					createEl("p", {
						className: "ep-muted ep-small",
						text: "A chatben jelölj ki bármilyen magyarázatot, táblázatot vagy képletet és kattints a Mentés gombra, vidd az egeret egy ábra fölé, vagy illessz be képet (Ctrl+V).",
					}),
				);
				innerHost.appendChild(emptyBox);
				return;
			}

			if (!activeEntry) {
				const noMatch = createEl("div", { className: "ep-empty-inline ep-clips-empty" });
				noMatch.appendChild(
					createEl("p", {
						className: "ep-muted ep-small",
						text: "Nincs a szűrésnek megfelelő mentett rész.",
					}),
				);
				innerHost.appendChild(noMatch);
				return;
			}

			// 2. Flipbook fejléc (1 tétel egyszerre + tabular számláló)
			const header = createEl("div", { className: "ep-clips-flip-header" });
			const titleWrap = createEl("div", { className: "ep-clips-flip-title-wrap" });
			titleWrap.appendChild(
				createEl("h3", {
					className: "ep-clips-flip-title",
					text: formatFlipbookTopicTitle(activeEntry.topic),
				}),
			);
			if (activeEntry.isWeak) {
				titleWrap.appendChild(createEl("span", { className: "ep-clips-weak-dot", text: "Gyenge tétel" }));
			}
			header.appendChild(titleWrap);
			header.appendChild(
				createEl("span", {
					className: "ep-clips-flip-counter",
					text: `${activeIdx + 1} / ${entries.length}`,
					attrs: { "data-ep-clips-counter": "true" },
				}),
			);
			innerHost.appendChild(header);

			// 3. Mentés-kártyák függőlegesen egymás alatt (0 felesleges króm!)
			const list = createEl("div", { className: "ep-clips-list" });
			for (const clip of activeEntry.clips) {
				const card = createEl("article", {
					className: "ep-clip-card",
					attrs: { "data-ep-clip-id": clip.id },
				});

				const body = createEl("div", { className: "ep-clip-body" });
				for (const block of clip.blocks) {
					if (block.kind === "markdown") {
						const mdWrap = createEl("div", { className: "ep-clip-md" });
						ctx.ui.mountMarkdown(mdWrap, { text: block.markdown }, { signal: innerSignal });
						body.appendChild(mdWrap);
					} else {
						const imgWrap = createEl("div", { className: "ep-clip-img-wrap" });
						const statusPlaceholder = createEl("div", {
							className: "ep-muted ep-small ep-clip-img-loading",
							text: "Kép betöltése...",
						});
						imgWrap.appendChild(statusPlaceholder);
						body.appendChild(imgWrap);

						void opts.blobCache
							.getOrLoad(ctx, block.imageId)
							.then((blobUrl) => {
								if (innerSignal.aborted || !blobUrl) return;
								const img = createEl("img", {
									className: "ep-clip-img",
									title: "Kattints a nagyításhoz",
									attrs: {
										src: blobUrl,
										alt: block.alt ?? "Mentett ábra",
										loading: "lazy",
									},
								});
								img.addEventListener("click", () => openImageLightbox(blobUrl, block.alt), {
									signal: innerSignal,
								});
								imgWrap.replaceChildren(img);
							})
							.catch(() => {
								if (innerSignal.aborted) return;
								imgWrap.replaceChildren(
									createEl("div", {
										className: "ep-muted ep-small",
										text: "A mentett kép nem tölthető be.",
									}),
								);
							});
					}
				}
				card.appendChild(body);

				// Visszafogott lábléc: Forrás ↗ + ··· menü
				const footer = createEl("div", { className: "ep-clip-footer" });
				if (clip.sourceChatId) {
					const sourceBtn = createEl("button", {
						className: "ep-clip-source-btn",
						text: "Forrás ↗",
						title: "Ugrás az eredeti beszélgetéshez",
						attrs: { type: "button", "data-ep-clip-source": "true" },
					});
					const chatId = clip.sourceChatId;
					const msgId = clip.sourceMessageId;
					sourceBtn.addEventListener(
						"click",
						() => {
							scheduleSourceMessageJump(ctx, chatId, msgId);
						},
						{ signal: innerSignal },
					);
					footer.appendChild(sourceBtn);
				} else {
					footer.appendChild(createEl("span"));
				}

				const menuAnchor = createEl("span");
				ctx.ui.mountButton(
					menuAnchor,
					{
						label: "Mentés műveletek",
						icon: STATIC_MORE_SVG,
						iconOnly: true,
						variant: "ghost",
						size: "icon-xs",
						onClick: () => {
							ctx.ui.openMenu(
								menuAnchor,
								{
									label: "Mentés műveletek",
									items: [
										{
											key: "move",
											label: "Áthelyezés másik tételhez",
											onSelect: () => openMoveClipDialog(clip),
										},
										{
											key: "delete",
											label: "Törlés",
											onSelect: () => openDeleteClipConfirm(clip),
										},
									],
								},
								{ signal: innerSignal },
							);
						},
					},
					{ signal: innerSignal },
				);
				footer.appendChild(menuAnchor);
				card.appendChild(footer);
				list.appendChild(card);
			}
			innerHost.appendChild(list);

			// 4. Alsó lapozósáv
			const pager = createEl("div", { className: "ep-clips-pager" });
			const prevBtn = createEl("button", {
				className: "ep-clips-pager-btn",
				text: "← Előző tétel",
				attrs: { type: "button", "data-ep-clips-prev": "true" },
			});
			prevBtn.disabled = activeIdx <= 0;
			prevBtn.addEventListener("click", () => navigateStep(-1), { signal: innerSignal });

			const nextBtn = createEl("button", {
				className: "ep-clips-pager-btn",
				text: "Következő tétel →",
				attrs: { type: "button", "data-ep-clips-next": "true" },
			});
			nextBtn.disabled = activeIdx >= entries.length - 1;
			nextBtn.addEventListener("click", () => navigateStep(1), { signal: innerSignal });

			pager.append(prevBtn, nextBtn);
			innerHost.appendChild(pager);
		} finally {
			restoreSearchFocus();
		}
	}

	// Billentyű-navigáció (← / →) és Ctrl+V képbeillesztés
	if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
		const onKeyDown = (ev: KeyboardEvent) => {
			if (disposed || signal.aborted) return;
			if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
			if (shouldIgnoreFlipbookKeyEvent(ev, document)) return;
			const entries = getEntries();
			if (entries.length <= 1) return;
			ev.preventDefault();
			navigateStep(ev.key === "ArrowLeft" ? -1 : 1);
		};

		const onPaste = (ev: ClipboardEvent) => {
			if (disposed || signal.aborted) return;
			if (shouldIgnoreFlipbookKeyEvent({ target: ev.target }, document)) return;
			const items = ev.clipboardData?.items;
			if (!items) return;
			for (let i = 0; i < items.length; i += 1) {
				const item = items[i];
				if (item && item.kind === "file" && item.type.startsWith("image/")) {
					const file = item.getAsFile();
					if (file) {
						ev.preventDefault();
						void savePastedImageFile(file);
						return;
					}
				}
			}
		};

		document.addEventListener("keydown", onKeyDown, { signal: listenerAbort.signal });
		document.addEventListener("paste", onPaste, { signal: listenerAbort.signal });
	}

	void loadClips();

	return {
		element: root,
		update(nextOpts: StudyClipsPanelOptions): void {
			if (disposed || signal.aborted) return;
			opts = nextOpts;
			courseTopics = opts.allTopics
				.filter((t) => t.courseId === opts.course.id)
				.sort((a, b) => a.order - b.order);
			const nextTopicSig = topicMetadataSignature(courseTopics);
			const topicsChanged = nextTopicSig !== lastTopicSig;
			lastTopicSig = nextTopicSig;

			if (
				opts.expectedCourseClipCount !== undefined &&
				opts.expectedCourseClipCount !== clips.length &&
				!loading &&
				mutatingClips === 0
			) {
				void loadClips();
				return;
			}
			if (topicsChanged && !loading) {
				renderInner();
			}
		},
		dispose(): void {
			signal.removeEventListener("abort", cleanupController);
			cleanupController();
			innerHost.replaceChildren();
		},
	};
}

export function renderStudyClipsPanel(
	ctx: PluginFrontendContext,
	opts: StudyClipsPanelOptions,
	signal: AbortSignal,
): HTMLElement {
	return createStudyClipsController(ctx, opts, signal).element;
}
