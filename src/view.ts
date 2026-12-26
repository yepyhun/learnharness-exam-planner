import type { PluginFrontendContext } from "learnharness-plugin-api";
import {
	ClipImageBlobCache,
	createStudyClipsController,
	type ClipsViewState,
	type StudyClipsPanelController,
	type StudyClipsPanelOptions,
} from "./clips-view.ts";
import { formatConfidenceOption } from "./confidence.ts";
import { createConfidencePill, createConfidenceRadioWidget } from "./confidence-ui.ts";
import { openCourseMockDialog } from "./course-mock-dialog.ts";
import { isMomentumSnapshot } from "./momentum-ui.ts";
import {
	bindAdaptiveBufferDaysInputs,
	buildPracticePrompt,
	buildStudyPrompt,
	localTodayIso,
	parseBulkTopicLines,
} from "./planner.ts";
import {
	createQuestionBankController,
	type QuestionBankPanelController,
	type QuestionBankTargetOption,
} from "./question-bank-view.ts";
import { renderRoadmapView } from "./roadmap-view.ts";
import { launchColdCheckSession, launchSmartSession } from "./session-launcher.ts";
import { formatDocumentExtractionError } from "./syllabus-extractor.ts";
import {
	PRACTICE_BADGE_META,
	PRACTICE_REASON_LABELS,
	formatWobblingTooltip,
	renderTodayView,
} from "./today-view.ts";
import {
	COURSE_COLOR_PALETTE,
	DEFAULT_BUFFER_DAYS,
	DEFAULT_DAILY_TARGET,
	HIGH_SELF_CONFIDENCE_THRESHOLD,
	LAUNCH_COURSE_NOTES_BUDGET,
	LAUNCH_TOPIC_NOTES_BUDGET,
	MAX_ASSET_BATCH_ITEMS,
	MAX_BACKUP_BYTES,
	MAX_COURSE_NOTES_LEN,
	MAX_SOURCE_PDF_PAGES,
	MAX_SOURCE_RAW_BYTES,
	MAX_SOURCE_UPLOAD_CHUNK_BYTES,
	MAX_TOPIC_DEEPENING_EXTRAS_LEN,
	MAX_TOPIC_MANDATORY_MINIMUM_LEN,
	MAX_TOPIC_NOTES_LEN,
	TOPIC_STATUSES,
	type ApplyProgressProposalResult,
	type AvailableSessionSummary,
	type BundleExportBeginResult,
	type BundleExportChunkResult,
	type BundleImportCommitResult,
	type ConfidenceLevel,
	type Course,
	type CourseCardHealth,
	type CourseLearningDepth,
	type CourseLearningPace,
	type CourseMetrics,
	type CourseMockSessionLink,
	type CourseSourceRef,
	type DismissProgressProposalResult,
	type ExportBackupResult,
	type ExtractSyllabusTopicsResult,
	type ImageOcclusionHandoffResult,
	type ImportBackupResult,
	type OverBudgetCourseInfo,
	type OverBudgetTopicInfo,
	type PlannerSnapshot,
	type PracticeTarget,
	type PrepareSessionLaunchResult,
	type ReadCourseAssetsBatchResult,
	type ReadCourseSourceChunkResult,
	type ReadCourseSourceRawResult,
	type SourceUploadBeginResult,
	type StrategyPlanPreview,
	type SyncedLearningPath,
	type Topic,
	type TopicCardHealth,
	type TopicEvidenceSummary,
	type TopicProgressProposal,
	type TopicStatus,
} from "./types.ts";
import {
	PACE_STATUS_META,
	STATIC_COPY_SVG,
	STATIC_EXPORT_SVG,
	STATIC_IMPORT_SVG,
	STATIC_MORE_SVG,
	STATIC_PLAY_SVG,
	STATIC_PLUS_SVG,
	STATIC_SPARKLES_SVG,
	STATIC_TARGET_SVG,
	TOPIC_STATUS_META,
	base64ToUint8,
	copyTextWithDialogFallback,
	createBookmarkSvgElement,
	createEl,
	createSprintToggleButton,
	disposeWidgetHandles,
	formatDaysUntilExam,
	formatErrorMessage,
	formatShortHuDate,
	formatSprintToggleTooltip,
	mountRichText,
	normalizeSearchText,
	uint8ToBase64,
	type DisposableWidgetHandle,
} from "./ui-helpers.ts";

export { base64ToUint8, uint8ToBase64 };

export interface GroupTopicSessionsInput {
	sessions: readonly AvailableSessionSummary[];
	linkedSessionIds: ReadonlySet<string>;
	initialLinkedOrder?: readonly string[];
	currentCourse: Pick<Course, "id" | "name" | "subjectAliases">;
	courses: readonly Pick<Course, "id" | "name" | "subjectAliases">[];
	topics: readonly Pick<Topic, "courseId" | "linkedSessionIds">[];
	courseMockSessions?: readonly Pick<CourseMockSessionLink, "courseId" | "chatId">[];
	query: string;
}

export interface GroupedTopicSessions {
	linked: AvailableSessionSummary[];
	missingIds: string[];
	currentCourse: AvailableSessionSummary[];
	otherCourses: AvailableSessionSummary[];
	hasQuery: boolean;
}

export function groupAndFilterTopicSessions(input: GroupTopicSessionsInput): GroupedTopicSessions {
	const queryNorm = normalizeSearchText(input.query);
	const hasQuery = queryNorm.length > 0;
	const matchesQuery = (title: string, id: string): boolean => {
		if (!hasQuery) return true;
		return normalizeSearchText(title).includes(queryNorm) || normalizeSearchText(id).includes(queryNorm);
	};

	const byId = new Map<string, AvailableSessionSummary>(input.sessions.map((s) => [s.id, s]));

	// Preserve initial linked snapshot order so checking/unchecking rows does NOT jump them under the cursor
	const linkedBucketIds = new Set<string>(input.initialLinkedOrder ?? [...input.linkedSessionIds]);
	const orderedLinkedIds: string[] = [];
	for (const id of input.initialLinkedOrder ?? []) {
		if (!orderedLinkedIds.includes(id)) orderedLinkedIds.push(id);
	}
	for (const id of input.linkedSessionIds) {
		if (!linkedBucketIds.has(id)) {
			linkedBucketIds.add(id);
			orderedLinkedIds.push(id);
		}
	}

	const linked: AvailableSessionSummary[] = [];
	const missingIds: string[] = [];
	const seenLinked = new Set<string>();
	for (const id of orderedLinkedIds) {
		if (seenLinked.has(id)) continue;
		seenLinked.add(id);
		const known = byId.get(id);
		if (known) {
			if (matchesQuery(known.title, known.id)) {
				linked.push(known);
			}
		} else if (input.linkedSessionIds.has(id)) {
			if (!hasQuery || matchesQuery("nem elerheto session", id)) {
				missingIds.push(id);
			}
		}
	}

	// Infer course ownership for unlinked sessions
	const currentCourseSessionIds = new Set<string>();
	const otherCourseSessionIds = new Set<string>();
	for (const t of input.topics) {
		for (const sid of t.linkedSessionIds) {
			if (t.courseId === input.currentCourse.id) currentCourseSessionIds.add(sid);
			else otherCourseSessionIds.add(sid);
		}
	}
	for (const mock of input.courseMockSessions ?? []) {
		if (mock.courseId === input.currentCourse.id) currentCourseSessionIds.add(mock.chatId);
		else otherCourseSessionIds.add(mock.chatId);
	}

	const currentNameTokens = [
		normalizeSearchText(input.currentCourse.name),
		...(input.currentCourse.subjectAliases ?? []).map((a) => normalizeSearchText(a)),
	].filter((tok) => tok.length >= 2);

	const sortNewestFirst = (a: AvailableSessionSummary, b: AvailableSessionSummary): number =>
		(b.updatedAt || "").localeCompare(a.updatedAt || "") || a.title.localeCompare(b.title, "hu");

	const currentCourse: AvailableSessionSummary[] = [];
	const otherCourses: AvailableSessionSummary[] = [];

	for (const s of input.sessions) {
		if (linkedBucketIds.has(s.id)) continue;
		if (!matchesQuery(s.title, s.id)) continue;
		const titleNorm = normalizeSearchText(s.title);
		const matchesName = currentNameTokens.some((tok) => titleNorm.includes(tok));
		const belongsToCurrent =
			currentCourseSessionIds.has(s.id) || (!otherCourseSessionIds.has(s.id) && matchesName);
		if (belongsToCurrent) {
			currentCourse.push(s);
		} else {
			otherCourses.push(s);
		}
	}

	currentCourse.sort(sortNewestFirst);
	otherCourses.sort(sortNewestFirst);

	return {
		linked,
		missingIds,
		currentCourse,
		otherCourses,
		hasQuery,
	};
}

interface DialogCloseGuardOptions {
	ctx: PluginFrontendContext;
	dialogContainer: HTMLElement;
	dialogRoot: HTMLElement;
	footerEl: HTMLElement;
	dialogSignal: AbortSignal;
	isDirty: () => boolean;
	onClose: () => void;
	onSave: () => Promise<void> | void;
}

function attachDialogCloseGuard(opts: DialogCloseGuardOptions): {
	requestClose: () => void;
	hideConfirm: () => void;
} {
	const dirtyBar = createEl("div", {
		className: "ep-dialog-dirty-bar",
		attrs: { role: "alert" },
	});
	dirtyBar.hidden = true;
	dirtyBar.appendChild(createEl("span", { className: "ep-small ep-dirty-msg", text: "Elveted a módosításokat?" }));
	const dirtyActs = createEl("div", { className: "ep-action-group" });
	const keepSlot = createEl("span");
	const discardSlot = createEl("span");
	dirtyActs.append(keepSlot, discardSlot);
	dirtyBar.appendChild(dirtyActs);
	opts.footerEl.appendChild(dirtyBar);

	const hideConfirm = (): void => {
		dirtyBar.hidden = true;
	};

	opts.ctx.ui.mountButton(
		keepSlot,
		{
			label: "Szerkesztés folytatása",
			variant: "ghost",
			size: "xs",
			onClick: () => hideConfirm(),
		},
		{ signal: opts.dialogSignal },
	);
	opts.ctx.ui.mountButton(
		discardSlot,
		{
			label: "Elvetés",
			variant: "destructive",
			size: "xs",
			onClick: () => opts.onClose(),
		},
		{ signal: opts.dialogSignal },
	);

	const requestClose = (): void => {
		if (!opts.isDirty()) {
			opts.onClose();
			return;
		}
		dirtyBar.hidden = false;
	};

	const dialogFrame =
		typeof opts.dialogContainer.closest === "function"
			? opts.dialogContainer.closest("[data-plugin-ui-dialog]")
			: null;

	const isFrameInert = (): boolean =>
		Boolean(dialogFrame && typeof dialogFrame.closest === "function" && dialogFrame.closest("[inert]"));

	const isInsidePopupPortal = (target: Node | null): boolean => {
		if (!target) return false;
		const el = target as Element;
		return typeof el.closest === "function" && Boolean(el.closest("[data-interaction-popup-host]"));
	};

	// Path 2: Host × button capture
	if (dialogFrame && typeof dialogFrame.addEventListener === "function") {
		dialogFrame.addEventListener(
			"click",
			(ev) => {
				if (!opts.isDirty() || isFrameInert()) return;
				const target = ev.target as Element | null;
				const closeBtn =
					target && typeof target.closest === "function"
						? target.closest('button[aria-label="Close dialog"]')
						: null;
				if (!closeBtn) return;
				ev.preventDefault();
				ev.stopImmediatePropagation();
				requestClose();
			},
			{ capture: true, signal: opts.dialogSignal },
		);
	}

	// Path 3 & 4: Window Escape & Host Backdrop capture
	if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
		window.addEventListener(
			"keydown",
			(ev) => {
				if ((ev as KeyboardEvent).key !== "Escape") return;
				if (!opts.isDirty() || isFrameInert()) return;
				ev.preventDefault();
				ev.stopImmediatePropagation();
				requestClose();
			},
			{ capture: true, signal: opts.dialogSignal },
		);

		const interceptBackdrop = (ev: Event): void => {
			if (!opts.isDirty() || !dialogFrame || isFrameInert()) return;
			const target = ev.target;
			if (typeof Node === "undefined" || !(target instanceof Node)) return;
			if (dialogFrame.contains(target)) return;
			if (isInsidePopupPortal(target)) return;
			ev.preventDefault();
			ev.stopImmediatePropagation();
			requestClose();
		};
		window.addEventListener("pointerdown", interceptBackdrop, { capture: true, signal: opts.dialogSignal });
		window.addEventListener("click", interceptBackdrop, { capture: true, signal: opts.dialogSignal });
	}

	// Ctrl+Enter / Cmd+Enter triggers Save from anywhere in the dialog
	opts.dialogRoot.addEventListener(
		"keydown",
		(ev) => {
			const kev = ev as KeyboardEvent;
			if (kev.key === "Enter" && (kev.ctrlKey || kev.metaKey)) {
				ev.preventDefault();
				void opts.onSave();
			}
		},
		{ signal: opts.dialogSignal },
	);

	return { requestClose, hideConfirm };
}

type ActiveTab = "today" | "roadmap" | "courses";
type CourseSubTab = "topics" | "clips" | "questions";
export type SelectedContainer = { kind: "course"; id: string } | { kind: "path"; id: string } | null;

const BOILERPLATE_NOTES_RE =
	/^(?:[#*>\-\s]*)?(?:TAN[IÍ]T[AÁ]SI\s+ELVEK|TEACHING\s+PRINCIPLES|PROMPT|INSTRUKCI[OÓ]K|SZAB[AÁ]LYOK)\b/i;

export interface TopicNotesPreview {
	inlinePreview: string | null;
	hiddenNotes: string | null;
	isBoilerplate: boolean;
}

export function formatTopicNotesPreview(rawNotes: string): TopicNotesPreview {
	const trimmed = typeof rawNotes === "string" ? rawNotes.trim() : "";
	if (!trimmed) {
		return { inlinePreview: null, hiddenNotes: null, isBoilerplate: false };
	}
	const isBoilerplate = BOILERPLATE_NOTES_RE.test(trimmed);
	const isMultiParagraph = /\r?\n\s*\r?\n/.test(trimmed);
	const isLong = trimmed.length > 240;
	if (isBoilerplate || isMultiParagraph || isLong) {
		return { inlinePreview: null, hiddenNotes: trimmed, isBoilerplate };
	}
	return { inlinePreview: trimmed, hiddenNotes: null, isBoilerplate: false };
}

export function formatSourcesSummaryText(sources: readonly CourseSourceRef[]): string {
	const pdfCount = sources.filter((s) => s.kind === "pdf").length;
	const mdCount = sources.filter((s) => s.kind === "md").length;
	const unindexedCount = sources.filter((s) => !s.indexed).length;
	const kindParts: string[] = [];
	if (pdfCount > 0) kindParts.push(`${pdfCount} PDF`);
	if (mdCount > 0) kindParts.push(`${mdCount} MD`);
	const parts: string[] = [`Források (${sources.length})`];
	if (kindParts.length > 0) parts.push(kindParts.join(", "));
	if (unindexedCount > 0) parts.push(`${unindexedCount} nincs indexelve`);
	return parts.join(" · ");
}

export function partitionAndSortCourses(
	courses: readonly Course[],
	metricsByCourse: Record<string, CourseMetrics>,
): { active: Course[]; expired: Course[] } {
	const upcoming: Course[] = [];
	const undated: Course[] = [];
	const expired: Course[] = [];
	for (const c of courses) {
		const m = metricsByCourse[c.id];
		if (!m || !Number.isFinite(m.daysUntilExam)) {
			undated.push(c);
		} else if (m.daysUntilExam >= 0) {
			upcoming.push(c);
		} else {
			expired.push(c);
		}
	}
	upcoming.sort((a, b) => a.examDate.localeCompare(b.examDate) || a.name.localeCompare(b.name, "hu"));
	undated.sort((a, b) => a.name.localeCompare(b.name, "hu"));
	expired.sort((a, b) => b.examDate.localeCompare(a.examDate) || a.name.localeCompare(b.name, "hu"));
	return { active: [...upcoming, ...undated], expired };
}

export function pickDefaultSelection(snap: PlannerSnapshot): SelectedContainer {
	const { active, expired } = partitionAndSortCourses(snap.state.courses, snap.metricsByCourse);
	const visiblePaths = snap.smartDashboard.syncedPaths.filter((p) => !p.config.hidden);
	if (active.length > 0) return { kind: "course", id: active[0]!.id };
	if (visiblePaths.length > 0) return { kind: "path", id: visiblePaths[0]!.id };
	if (expired.length > 0) return { kind: "course", id: expired[0]!.id };
	return null;
}

const MAX_INLINE_PDF_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MiB inline RPC; 15..25 MiB uses chunked upload
const PDF_MAGIC_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;

type HostDocumentsWithPdfInfo = PluginFrontendContext["documents"] & {
	pdfInfo?: (
		file: File | Blob,
		options?: { signal?: AbortSignal },
	) => Promise<{ pageCount: number; title?: string; maxRenderPixels: number; maxBytes: number }>;
};

function hasPdfMagicHeader(bytes: Uint8Array): boolean {
	if (bytes.byteLength < PDF_MAGIC_BYTES.length) return false;
	for (let i = 0; i < PDF_MAGIC_BYTES.length; i += 1) {
		if (bytes[i] !== PDF_MAGIC_BYTES[i]) return false;
	}
	return true;
}

export function isNoExtractableTextPdfError(error: unknown): boolean {
	const msg = error instanceof Error ? error.message : String(error ?? "");
	return /ocr is not supported|no extractable text|blank or contains no extractable text/i.test(msg);
}

export async function extractPdfSourcePayload(
	documents: PluginFrontendContext["documents"],
	file: File,
	signal: AbortSignal,
): Promise<{ markdown: string; totalPages?: number; scannedFallback: boolean }> {
	const hostDocs = documents as HostDocumentsWithPdfInfo;
	let totalPages: number | undefined;
	if (typeof hostDocs.pdfInfo === "function") {
		const info = await hostDocs.pdfInfo(file, { signal });
		if (signal.aborted) throw new Error("Művelet megszakítva.");
		if (!Number.isInteger(info.pageCount) || info.pageCount < 1 || info.pageCount > MAX_SOURCE_PDF_PAGES) {
			throw new Error(`A PDF oldalszáma 1 és ${MAX_SOURCE_PDF_PAGES} között lehet.`);
		}
		totalPages = info.pageCount;
	}

	try {
		const converted = await documents.toMarkdown(file, { signal });
		if (signal.aborted) throw new Error("Művelet megszakítva.");
		return {
			markdown: converted.markdown,
			...(totalPages !== undefined ? { totalPages } : {}),
			scannedFallback: false,
		};
	} catch (err) {
		if (signal.aborted) throw err;
		if (isNoExtractableTextPdfError(err) && totalPages !== undefined && totalPages >= 1) {
			return {
				markdown: "",
				totalPages,
				scannedFallback: true,
			};
		}
		throw err;
	}
}

async function readCourseSourceBytesChunked(
	ctx: PluginFrontendContext,
	courseId: string,
	sourceId: string,
): Promise<{ filename: string; bytes: Uint8Array }> {
	const parts: Uint8Array[] = [];
	let offset = 0;
	let totalBytes = 0;
	let filename = `${sourceId}.pdf`;
	for (let guard = 0; guard < 16; guard += 1) {
		const chunk = await ctx.call<ReadCourseSourceChunkResult>("read-course-source-chunk", {
			courseId,
			sourceId,
			offset,
			length: MAX_SOURCE_UPLOAD_CHUNK_BYTES,
		});
		filename = chunk.filename || filename;
		const bytes = base64ToUint8(chunk.dataBase64);
		parts.push(bytes);
		offset += bytes.byteLength;
		totalBytes = chunk.totalBytes;
		if (chunk.done || bytes.byteLength === 0 || offset >= totalBytes) break;
	}
	const merged = new Uint8Array(offset);
	let pos = 0;
	for (const part of parts) {
		merged.set(part, pos);
		pos += part.byteLength;
	}
	return { filename, bytes: merged };
}

async function uploadPdfSourceChunked(
	ctx: PluginFrontendContext,
	opts: {
		courseId: string;
		title: string;
		bytes: Uint8Array;
		markdown: string;
		totalPages?: number;
		signal: AbortSignal;
	},
): Promise<PlannerSnapshot> {
	const sha256 = await computeSha256Hex(opts.bytes);
	if (opts.signal.aborted) throw new Error("Feltöltés megszakítva.");
	const began = await ctx.call<SourceUploadBeginResult>("save-course-source-begin", {
		courseId: opts.courseId,
		title: opts.title,
		totalBytes: opts.bytes.byteLength,
		sha256,
		markdown: opts.markdown,
		...(opts.totalPages !== undefined ? { totalPages: opts.totalPages } : {}),
	});
	const chunkSize = Math.max(1, Math.min(MAX_SOURCE_UPLOAD_CHUNK_BYTES, began.maxChunkBytes));
	try {
		let seq = 0;
		for (let offset = 0; offset < opts.bytes.byteLength; offset += chunkSize) {
			if (opts.signal.aborted) throw new Error("Feltöltés megszakítva.");
			const slice = opts.bytes.subarray(offset, Math.min(offset + chunkSize, opts.bytes.byteLength));
			await ctx.call("save-course-source-chunk", {
				uploadId: began.uploadId,
				seq,
				base64: uint8ToBase64(slice),
			});
			seq += 1;
		}
		return await ctx.call<PlannerSnapshot>("save-course-source-commit", {
			uploadId: began.uploadId,
		});
	} catch (error) {
		await ctx.call("save-course-source-abort", { uploadId: began.uploadId }).catch(() => {});
		throw error;
	}
}

function formatCharCount(value: number): string {
	return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

function createNotesMetaRow(
	textarea: HTMLTextAreaElement,
	opts: { maxLen: number; softBudget: number; signal: AbortSignal },
): HTMLDivElement {
	const metaRow = createEl("div", { className: "ep-notes-meta" });
	const counterEl = createEl("span", { className: "ep-muted ep-small ep-tabular" });
	const budgetEl = createEl("span", {
		className: "ep-notes-budget-hint ep-small",
		text: `Prompt-keret: ${formatCharCount(opts.softBudget)} kar. (a teljes jegyzet megmarad, a többit az AI lekéri)`,
	});
	const syncMeta = (): void => {
		const len = textarea.value.length;
		counterEl.textContent = `${formatCharCount(len)} / ${formatCharCount(opts.maxLen)} karakter`;
		counterEl.classList.toggle("ep-notes-over", len > opts.maxLen);
		budgetEl.hidden = len <= opts.softBudget;
	};
	syncMeta();
	textarea.addEventListener("input", syncMeta, { signal: opts.signal });
	metaRow.append(counterEl, budgetEl);
	return metaRow;
}

const MAX_OVERFLOW_TITLES_SHOWN = 5;

const LEARNING_DEPTH_LABELS_HU: Record<CourseLearningDepth, string> = {
	core: "Alapgerinc",
	deep: "Mélyítés",
};

const LEARNING_PACE_LABELS_HU: Record<CourseLearningPace, string> = {
	normal: "Normál tempó",
	sprint: "Sprint tempó",
};

export function renderBudgetOverflowBanner(opts: {
	overBudgetTopics?: readonly OverBudgetTopicInfo[];
	overBudgetCourses?: readonly OverBudgetCourseInfo[];
	courseNotesOverBudget?: boolean;
}): HTMLElement | null {
	const topics = opts.overBudgetTopics ?? [];
	const courses = opts.overBudgetCourses ?? [];
	const hasCourseOverflow = Boolean(opts.courseNotesOverBudget) || courses.length > 0;
	if (topics.length === 0 && !hasCourseOverflow) return null;

	const box = createEl("div", { className: "ep-banner ep-banner-warning ep-budget-overflow-banner ep-small" });
	const parts: string[] = [];
	if (topics.length > 0) {
		parts.push(`${topics.length} tétel jegyzete meghaladja a ${formatCharCount(LAUNCH_TOPIC_NOTES_BUDGET)} karakteres prompt-keretet`);
	}
	if (courses.length > 0) {
		parts.push(`${courses.length} tantárgy irányelvei meghaladják a ${formatCharCount(LAUNCH_COURSE_NOTES_BUDGET)} karakteres prompt-keretet`);
	} else if (opts.courseNotesOverBudget) {
		parts.push(`a tantárgyi irányelvek meghaladják a ${formatCharCount(LAUNCH_COURSE_NOTES_BUDGET)} karakteres prompt-keretet`);
	}

	box.appendChild(
		createEl("strong", {
			text: `Prompt-keret túllépés: ${parts.join("; ")}.`,
		}),
	);
	box.appendChild(
		createEl("div", {
			className: "ep-muted",
			text: "A teljes szöveg veszteségmentesen mentve lett; a csonkolt részt az AI indítás után az exam_planner_get_context eszközzel kéri le.",
		}),
	);

	const listedItems: string[] = [];
	for (const t of topics) {
		listedItems.push(`${t.title} (${formatCharCount(t.length)} kar.)`);
	}
	for (const c of courses) {
		listedItems.push(`Irányelvek: ${c.name} (${formatCharCount(c.length)} kar.)`);
	}
	if (listedItems.length > 0) {
		const shown = listedItems.slice(0, MAX_OVERFLOW_TITLES_SHOWN);
		const extra = listedItems.length - shown.length;
		const listEl = createEl("div", { className: "ep-budget-overflow-list" });
		for (const item of shown) {
			listEl.appendChild(createEl("div", { className: "ep-budget-overflow-item", text: `• ${item}` }));
		}
		if (extra > 0) {
			listEl.appendChild(createEl("div", { className: "ep-muted", text: `+${extra} további` }));
		}
		box.appendChild(listEl);
	}
	return box;
}

export function formatTopicCardHealthText(health: TopicCardHealth): string {
	const parts: string[] = [`Kártyák: ${health.strongCount}/${health.totalCards} stabil`];
	if (health.dueCount > 0) parts.push(`${health.dueCount} esedékes`);
	if (health.relearningCount > 0) parts.push(`${health.relearningCount} újratanulás`);
	if (health.reviewedTodayCount > 0) parts.push(`ma ${health.reviewedTodayCount}`);
	return parts.join(" · ");
}

export function formatCourseCardHealthSegment(health: CourseCardHealth): string {
	const parts: string[] = [`Kártyák: ${health.strongCount}/${health.totalCards} stabil`];
	if (health.dueCount > 0) {
		const breakdown: string[] = [];
		if (health.flashcardsDue > 0) breakdown.push(`FC ${health.flashcardsDue}`);
		if (health.imageOcclusionDue > 0) breakdown.push(`IO ${health.imageOcclusionDue}`);
		const detail = breakdown.length > 0 ? ` (${breakdown.join(" + ")})` : "";
		parts.push(`${health.dueCount} esedékes${detail}`);
	}
	if (health.relearningCount > 0) parts.push(`${health.relearningCount} újratanulás`);
	if (health.reviewedTodayCount > 0) parts.push(`ma ${health.reviewedTodayCount}`);
	return parts.join(" · ");
}

export interface TopicEvidenceBadgeDescriptor {
	label: string;
	tone: "muted" | "warn" | "info" | "ok";
	tooltip: string;
}

export function describeTopicEvidenceBadge(
	topic: Pick<Topic, "status" | "confidence">,
	evidence: TopicEvidenceSummary | null | undefined,
): TopicEvidenceBadgeDescriptor | null {
	const highSelfConfidence = topic.status === "understood" || topic.confidence >= HIGH_SELF_CONFIDENCE_THRESHOLD;
	if (!evidence || evidence.level === "none") {
		if (highSelfConfidence) {
			return {
				label: "Még nincs gyakorlás",
				tone: "warn",
				tooltip:
					"Önálló Gyakorlás nélkül a 'megértettem' érzés becsapós lehet — kattints a Gyakorlás gombra!",
			};
		}
		return null;
	}
	if (evidence.level === "reading_only") {
		if (highSelfConfidence) {
			return {
				label: "Csak olvasva · nincs próba",
				tone: "warn",
				tooltip:
					"Olvasás és feleletválasztós kvíz után könnyű azt hinni, hogy már megy — próbáld ki önállóan is a Gyakorlás gombbal!",
			};
		}
		return {
			label: "Csak olvasva",
			tone: "muted",
			tooltip: "Tanulás már volt, önálló gyakorló feladat még nem.",
		};
	}
	if (evidence.level === "assisted") {
		const details: string[] = [];
		if (evidence.hasOpenRetest) details.push("nyitott újrateszt van függőben");
		if (evidence.hasSevereMistake) details.push("aktív súlyos hiba van nyitva");
		if (evidence.independentCount === 0) details.push("még nincs segítség nélküli megoldás");
		const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
		return {
			label: "Segítséggel gyakorolva",
			tone: "info",
			tooltip: `${evidence.independentCount}/${evidence.totalPracticeCount} önálló megoldás${suffix}.`,
		};
	}
	return {
		label: "Önállóan bizonyítva",
		tone: "ok",
		tooltip: `${evidence.independentCount} önálló, segítség nélküli megoldás (${evidence.totalPracticeCount} feladatból).`,
	};
}

export interface PluginCallLike {
	call: <T = unknown>(operation: string, input?: unknown) => Promise<T>;
}

export interface HandoffFetchResponseLike {
	ok: boolean;
	status: number;
	json(): Promise<unknown>;
}

export type HandoffFetchLike = (
	input: string,
	init?: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
		signal?: AbortSignal;
	},
) => Promise<HandoffFetchResponseLike>;

export async function computeSha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
	const arr = new Uint8Array(digest);
	let hex = "";
	for (let i = 0; i < arr.length; i += 1) {
		hex += arr[i]!.toString(16).padStart(2, "0");
	}
	return hex;
}

export interface BundleUploadProgress {
	phase: "hashing" | "uploading" | "committing";
	sentBytes: number;
	totalBytes: number;
	chunkIndex: number;
	totalChunks: number;
}

export async function uploadExamBundleZip(
	deps: PluginCallLike & { signal?: AbortSignal; todayIso?: string },
	opts: {
		bytes: Uint8Array;
		mode: "merge" | "replace";
		onProgress?: (p: BundleUploadProgress) => void;
		onUploadStarted?: (uploadId: string) => void;
	},
): Promise<BundleImportCommitResult> {
	const totalBytes = opts.bytes.byteLength;
	if (totalBytes <= 0) {
		throw new Error("A kiválasztott vizsgacsomag (.zip) üres.");
	}
	opts.onProgress?.({ phase: "hashing", sentBytes: 0, totalBytes, chunkIndex: 0, totalChunks: 1 });
	const sha256 = await computeSha256Hex(opts.bytes);
	if (deps.signal?.aborted) {
		throw new Error("A feltöltés megszakítva.");
	}

	const begin = await deps.call<{ uploadId: string; maxChunkBytes: number }>("bundle-import-begin", {
		totalBytes,
		sha256,
		mode: opts.mode,
	});
	const uploadId = begin.uploadId;
	opts.onUploadStarted?.(uploadId);

	const maxChunk = Math.max(1, begin.maxChunkBytes);
	const totalChunks = Math.ceil(totalBytes / maxChunk);
	let committed = false;

	try {
		for (let seq = 0; seq < totalChunks; seq += 1) {
			if (deps.signal?.aborted) {
				throw new Error("A feltöltés megszakítva.");
			}
			const start = seq * maxChunk;
			const end = Math.min(start + maxChunk, totalBytes);
			const slice = opts.bytes.subarray(start, end);
			const base64 = uint8ToBase64(slice);
			const chunkRes = await deps.call<{ uploadId: string; receivedBytes: number }>("bundle-import-chunk", {
				uploadId,
				seq,
				base64,
			});
			opts.onProgress?.({
				phase: "uploading",
				sentBytes: chunkRes.receivedBytes,
				totalBytes,
				chunkIndex: seq + 1,
				totalChunks,
			});
		}

		if (deps.signal?.aborted) {
			throw new Error("A feltöltés megszakítva.");
		}
		opts.onProgress?.({
			phase: "committing",
			sentBytes: totalBytes,
			totalBytes,
			chunkIndex: totalChunks,
			totalChunks,
		});
		const result = await deps.call<BundleImportCommitResult>("bundle-import-commit", {
			uploadId,
			...(deps.todayIso !== undefined ? { todayIso: deps.todayIso } : {}),
		});
		committed = true;
		return result;
	} catch (error) {
		if (!committed) {
			try {
				await deps.call("bundle-import-abort", { uploadId });
			} catch {
				// best-effort staging cleanup
			}
		}
		throw error;
	}
}

export async function downloadExamBundleZip(
	deps: PluginCallLike & { signal?: AbortSignal },
	opts: {
		courseId: string;
		includeSources?: boolean;
		includeAssets?: boolean;
		onProgress?: (p: { chunkIndex: number; totalChunks: number; receivedBytes: number; totalBytes: number }) => void;
	},
): Promise<{ bytes: Uint8Array; filename: string; totalBytes: number; sha256: string }> {
	const begin = await deps.call<BundleExportBeginResult>("bundle-export-begin", {
		courseId: opts.courseId,
		includeSources: opts.includeSources ?? true,
		includeAssets: opts.includeAssets ?? true,
	});
	const out = new Uint8Array(begin.totalBytes);
	let offset = 0;
	for (let seq = 0; seq < begin.chunkCount; seq += 1) {
		if (deps.signal?.aborted) {
			throw new Error("Az exportálás megszakítva.");
		}
		const chunk = await deps.call<BundleExportChunkResult>("bundle-export-chunk", {
			exportId: begin.exportId,
			seq,
		});
		const decoded = base64ToUint8(chunk.base64);
		out.set(decoded, offset);
		offset += decoded.byteLength;
		opts.onProgress?.({
			chunkIndex: seq + 1,
			totalChunks: begin.chunkCount,
			receivedBytes: offset,
			totalBytes: begin.totalBytes,
		});
	}
	const actualSha = await computeSha256Hex(out);
	if (actualSha !== begin.sha256.toLowerCase()) {
		throw new Error("Az exportált vizsgacsomag SHA-256 ellenőrzése sikertelen.");
	}
	return {
		bytes: out,
		filename: begin.filename,
		totalBytes: begin.totalBytes,
		sha256: actualSha,
	};
}

export type { ImageOcclusionHandoffResult };

export async function handoffCourseAssetsToImageOcclusion(
	deps: PluginCallLike & { fetchFn?: HandoffFetchLike; signal?: AbortSignal },
	opts: {
		courseId: string;
		deckName: string;
		assetRefs: readonly string[];
		cardMode?: "recognition" | "occlusion";
		onProgress?: (sentAssets: number, totalAssets: number) => void;
	},
): Promise<ImageOcclusionHandoffResult> {
	const uniqueRefs = [...new Set(opts.assetRefs.filter((r) => typeof r === "string" && r.trim().length > 0))];
	if (uniqueRefs.length === 0) {
		return {
			status: "ok",
			createdCount: 0,
			updatedCount: 0,
			skippedCount: 0,
			batchesSent: 0,
			message: "Nincs átadható ábra a vizsgacsomagban.",
		};
	}

	const queue: string[][] = [];
	for (let i = 0; i < uniqueRefs.length; i += MAX_ASSET_BATCH_ITEMS) {
		queue.push(uniqueRefs.slice(i, i + MAX_ASSET_BATCH_ITEMS));
	}

	let createdCount = 0;
	let updatedCount = 0;
	let skippedCount = 0;
	let batchesSent = 0;
	let processedAssets = 0;
	const cardMode = opts.cardMode ?? "recognition";

	while (queue.length > 0) {
		if (deps.signal?.aborted) {
			return {
				status: "error",
				createdCount,
				updatedCount,
				skippedCount,
				batchesSent,
				message: "Az ábrák átadása megszakítva.",
			};
		}
		const batch = queue.shift()!;
		let batchRes: ReadCourseAssetsBatchResult;
		try {
			batchRes = await deps.call<ReadCourseAssetsBatchResult>("read-course-assets-batch", {
				courseId: opts.courseId,
				assetRefs: batch,
			});
		} catch (error) {
			// Ha egy 10-es adag meghaladta a 10 MiB-ot, felezzük dinamikusan!
			if (batch.length > 1 && /10 MiB|méret|korlát/i.test(formatErrorMessage(error))) {
				const mid = Math.ceil(batch.length / 2);
				queue.unshift(batch.slice(mid));
				queue.unshift(batch.slice(0, mid));
				continue;
			}
			return {
				status: "error",
				createdCount,
				updatedCount,
				skippedCount,
				batchesSent,
				message: `Ábrák kiolvasása sikertelen: ${formatErrorMessage(error)}`,
			};
		}

		if (!batchRes.items || batchRes.items.length === 0) {
			processedAssets += batch.length;
			opts.onProgress?.(processedAssets, uniqueRefs.length);
			continue;
		}

		const items = batchRes.items.map((item) => ({
			externalKey: item.externalKey,
			title: item.title,
			mimeType: item.mimeType,
			dataBase64: item.dataBase64,
			...(item.note ? { note: item.note } : {}),
			...(item.recognitionFields && item.recognitionFields.length > 0
				? { recognitionFields: item.recognitionFields }
				: {}),
		}));

		const body = JSON.stringify({
			operation: "cards.importBatch",
			input: {
				deckName: opts.deckName,
				cardMode,
				updateExisting: true,
				items,
			},
		});

		let res: HandoffFetchResponseLike;
		try {
			res = deps.fetchFn
				? await deps.fetchFn("/api/plugins/image-occlusion/call", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body,
						...(deps.signal ? { signal: deps.signal } : {}),
					})
				: await fetch("/api/plugins/image-occlusion/call", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body,
						...(deps.signal ? { signal: deps.signal } : {}),
					});
		} catch (error) {
			if (deps.signal?.aborted) {
				return {
					status: "error",
					createdCount,
					updatedCount,
					skippedCount,
					batchesSent,
					message: "Az ábrák átadása megszakítva.",
				};
			}
			return {
				status: "unavailable",
				createdCount,
				updatedCount,
				skippedCount,
				batchesSent,
				message: `A Képkitakarás (image-occlusion) plugin jelenleg nem érhető el (${formatErrorMessage(error)}). A vizsgacsomag importja ettől függetlenül sikeres.`,
			};
		}

		if (!res.ok) {
			const unavailable =
				res.status === 404 || res.status === 403 || res.status === 409 || res.status === 501 || res.status === 503;
			return {
				status: unavailable ? "unavailable" : "error",
				createdCount,
				updatedCount,
				skippedCount,
				batchesSent,
				message: unavailable
					? "A Képkitakarás (image-occlusion) plugin nincs telepítve vagy engedélyezve. Engedélyezd a bővítmények között az ábrák kártyásításához."
					: `A Képkitakarás plugin hibát adott vissza (HTTP ${res.status}).`,
			};
		}

		let parsed: Record<string, unknown> = {};
		try {
			const rawJson = (await res.json()) as Record<string, unknown> | null;
			if (rawJson && typeof rawJson === "object") {
				const inner = rawJson.result;
				parsed = inner && typeof inner === "object" ? (inner as Record<string, unknown>) : rawJson;
			}
		} catch {
			// treat empty/non-JSON 200 gracefully
		}
		if (typeof parsed.createdCount === "number") createdCount += parsed.createdCount;
		if (typeof parsed.updatedCount === "number") updatedCount += parsed.updatedCount;
		if (typeof parsed.skippedCount === "number") skippedCount += parsed.skippedCount;
		batchesSent += 1;
		processedAssets += batch.length;
		opts.onProgress?.(processedAssets, uniqueRefs.length);
	}

	const skipText = skippedCount > 0 ? ` (${skippedCount} már létezett)` : "";
	const message =
		updatedCount > 0 && createdCount > 0
			? `Kész: ${createdCount} új és ${updatedCount} frissített felismerési ábrakártya átadva a Képkitakarásba${skipText}.`
			: updatedCount > 0
				? `Kész: ${updatedCount} meglévő felismerési ábrakártya frissítve a Képkitakarásban${skipText}.`
				: `Kész: ${createdCount} új felismerési ábrakártya átadva a Képkitakarásba${skipText}.`;

	return {
		status: "ok",
		createdCount,
		updatedCount,
		skippedCount,
		batchesSent,
		message,
	};
}

export function mountPlannerView(
	ctx: PluginFrontendContext,
	container: HTMLElement,
	mountSignal: AbortSignal,
): () => void {
	let snapshot: PlannerSnapshot | null = null;
	let activeTab: ActiveTab = "today";
	let courseSubTab: CourseSubTab = "topics";
	let selected: SelectedContainer = null;
	const clipsViewState: ClipsViewState = {
		focusedTopicId: null,
		weakOnly: false,
		search: "",
	};
	const clipBlobCache = new ClipImageBlobCache(40);
	let roadmapSelectedId: string | null = null;
	let whatIfMinutes: number | null = null;
	let strategyPreview: StrategyPlanPreview | null = null;
	let generatingStrategy = false;
	let applyingStrategy = false;
	let showHiddenPaths = false;
	let todayOverflowExpanded = false;
	let todayColdCheckOverflowExpanded = false;
	let topicSearch = "";
	let topicStatusFilter: "all" | TopicStatus = "all";
	let errorBanner: string | null = null;
	let infoBanner: string | null = null;
	let loading = true;

	let requestSeq = 0;
	let renderAbort: AbortController | null = null;
	const renderMdHandles: DisposableWidgetHandle[] = [];
	let errorBannerAbort: AbortController | null = null;
	const errorBannerHost = createEl("div", { className: "ep-banner-slot" });
	const infoBannerHost = createEl("div", { className: "ep-banner-slot" });
	let appEventDebounce: ReturnType<typeof setTimeout> | null = null;
	let infoTimer: ReturnType<typeof setTimeout> | null = null;

	type MountedSubTab =
		| {
				kind: "questions";
				key: string;
				abort: AbortController;
				controller: QuestionBankPanelController;
		  }
		| {
				kind: "clips";
				key: string;
				abort: AbortController;
				controller: StudyClipsPanelController;
		  };
	let mountedSubTab: MountedSubTab | null = null;
	let renderedSubTabKey: string | null = null;

	function disposeMountedSubTab(): void {
		if (!mountedSubTab) return;
		const prev = mountedSubTab;
		mountedSubTab = null;
		prev.controller.dispose();
		prev.abort.abort();
	}

	function syncErrorBannerDom(): void {
		errorBannerAbort?.abort();
		errorBannerAbort = null;
		errorBannerHost.replaceChildren();
		if (errorBanner && !mountSignal.aborted) {
			errorBannerHost.hidden = false;
			errorBannerHost.style.display = "contents";
			errorBannerAbort = new AbortController();
			const errEl = createEl("div", { className: "ep-banner ep-banner-error" });
			errEl.appendChild(createEl("span", { text: errorBanner }));
			const closeSlot = createEl("span");
			ctx.ui.mountButton(
				closeSlot,
				{
					label: "Bezárás",
					variant: "ghost",
					size: "xs",
					onClick: () => {
						errorBanner = null;
						syncErrorBannerDom();
					},
				},
				{ signal: errorBannerAbort.signal },
			);
			errEl.appendChild(closeSlot);
			errorBannerHost.appendChild(errEl);
		} else {
			errorBannerHost.hidden = true;
			errorBannerHost.style.display = "none";
		}
	}

	function syncInfoBannerDom(): void {
		infoBannerHost.replaceChildren();
		if (infoBanner && !mountSignal.aborted) {
			infoBannerHost.hidden = false;
			infoBannerHost.style.display = "contents";
			infoBannerHost.appendChild(createEl("div", { className: "ep-banner ep-banner-info", text: infoBanner }));
		} else {
			infoBannerHost.hidden = true;
			infoBannerHost.style.display = "none";
		}
	}

	function mountOrUpdateQuestionBank(
		containerKind: "course" | "path",
		containerId: string,
		containerName: string,
		targets: readonly QuestionBankTargetOption[],
		expectedQuestionCount: number,
	): HTMLElement {
		const key = `${containerKind}:${containerId}`;
		renderedSubTabKey = `questions:${key}`;
		if (mountedSubTab && mountedSubTab.kind === "questions" && mountedSubTab.key === key) {
			mountedSubTab.controller.update({
				containerName,
				targets,
				expectedQuestionCount,
			});
			return mountedSubTab.controller.element;
		}
		disposeMountedSubTab();
		const subAbort = new AbortController();
		const controller = createQuestionBankController(ctx, containerId, containerName, targets, subAbort.signal, {
			dialogSignal: mountSignal,
			onSnapshotUpdated: (next, msg) => {
				adoptSnapshot(next);
				if (msg) showInfo(msg);
			},
			onError: setError,
		});
		mountedSubTab = { kind: "questions", key, abort: subAbort, controller };
		return controller.element;
	}

	function mountOrUpdateStudyClips(selectedCourse: Course, snap: PlannerSnapshot): HTMLElement {
		const key = `course:${selectedCourse.id}`;
		renderedSubTabKey = `clips:${key}`;
		const nextOpts: StudyClipsPanelOptions = {
			course: selectedCourse,
			allCourses: snap.state.courses,
			allTopics: snap.state.topics,
			projectionsByKey: snap.smartDashboard.projectionsByKey,
			targetRetention: snap.practiceSettings.targetRetention,
			viewState: clipsViewState,
			blobCache: clipBlobCache,
			dialogSignal: mountSignal,
			expectedCourseClipCount: snap.studyClipsSummary?.countByCourse?.[selectedCourse.id] ?? 0,
			onSummaryChanged: (summary, msg) => {
				if (snapshot) {
					snapshot = { ...snapshot, studyClipsSummary: summary };
					const nextCount = summary.countByCourse?.[selectedCourse.id] ?? 0;
					const clipsTabBtn =
						typeof container.querySelector === "function"
							? container.querySelector<HTMLElement>('[data-ep-subtab="clips"]')
							: null;
					if (clipsTabBtn) {
						clipsTabBtn.textContent = `Hasznos részek (${nextCount})`;
					}
				}
				if (msg) showInfo(msg);
			},
			onError: setError,
		};
		if (mountedSubTab && mountedSubTab.kind === "clips" && mountedSubTab.key === key) {
			mountedSubTab.controller.update(nextOpts);
			return mountedSubTab.controller.element;
		}
		disposeMountedSubTab();
		const subAbort = new AbortController();
		const controller = createStudyClipsController(ctx, nextOpts, subAbort.signal);
		mountedSubTab = { kind: "clips", key, abort: subAbort, controller };
		return controller.element;
	}
	const launchingKeys = new Set<string>();
	const busyProposalIds = new Set<string>();
	const expandedSourcesCourseIds = new Set<string>();
	const expandedTopicDetailIds = new Set<string>();
	let expiredCoursesExpanded: boolean | null = null;
	const roadmapLaterExpandedIds = new Set<string>();
	let attachingSourceCourseId: string | null = null;
	let indexingSourceId: string | null = null;
	const paceWriteQueueByCourse = new Map<string, Promise<void>>();
	const pendingPaceByCourse = new Map<string, { pace: CourseLearningPace; writeSeq: number }>();
	const confirmedPaceByCourse = new Map<string, CourseLearningPace | undefined>();
	const selfPaceRevisions = new Set<number>();
	let paceWriteSeqCounter = 0;

	async function handleAttachSourceFile(course: Course, file: File): Promise<void> {
		if (mountSignal.aborted || attachingSourceCourseId) return;
		attachingSourceCourseId = course.id;
		errorBanner = null;
		render();
		try {
			const lowerName = file.name.toLowerCase();
			const isPdf = lowerName.endsWith(".pdf") || file.type === "application/pdf";
			const stem = file.name.replace(/\.[^.]+$/, "").trim() || file.name;
			if (isPdf) {
				if (file.size <= 0 || file.size > MAX_SOURCE_RAW_BYTES) {
					throw new Error(
						`A PDF fájl mérete 1 bájt és ${Math.floor(MAX_SOURCE_RAW_BYTES / (1024 * 1024))} MiB között lehet.`,
					);
				}
				const ab = await file.arrayBuffer();
				if (mountSignal.aborted) return;
				const pdfBytes = new Uint8Array(ab);
				if (!hasPdfMagicHeader(pdfBytes)) {
					throw new Error("Érvénytelen PDF fájlfejléc (hiányzó %PDF- azonosító).");
				}

				const extracted = await extractPdfSourcePayload(ctx.documents, file, mountSignal);
				if (mountSignal.aborted) return;
				const { markdown, totalPages, scannedFallback } = extracted;

				let next: PlannerSnapshot;
				if (pdfBytes.byteLength <= MAX_INLINE_PDF_UPLOAD_BYTES) {
					next = await ctx.call<PlannerSnapshot>("save-course-source", {
						courseId: course.id,
						title: stem,
						kind: "pdf",
						markdown,
						dataBase64: uint8ToBase64(pdfBytes),
						...(totalPages !== undefined ? { totalPages } : {}),
					});
				} else {
					next = await uploadPdfSourceChunked(ctx, {
						courseId: course.id,
						title: stem,
						bytes: pdfBytes,
						markdown,
						...(totalPages !== undefined ? { totalPages } : {}),
						signal: mountSignal,
					});
				}
				if (!mountSignal.aborted) {
					expandedSourcesCourseIds.add(course.id);
					adoptSnapshot(next);
					showInfo(
						scannedFallback
							? `Szkennelt PDF mentve (${totalPages} oldal — Vision-javításra kész): ${stem}`
							: `PDF forrás mentve és indexelve: ${stem}`,
					);
				}
			} else {
				const text = await file.text();
				if (mountSignal.aborted) return;
				const next = await ctx.call<PlannerSnapshot>("save-course-source", {
					courseId: course.id,
					title: stem,
					kind: "md",
					text,
				});
				if (!mountSignal.aborted) {
					expandedSourcesCourseIds.add(course.id);
					adoptSnapshot(next);
					showInfo(`Markdown forrás mentve és indexelve: ${stem}`);
				}
			}
		} catch (error) {
			if (!mountSignal.aborted) {
				setError(formatDocumentExtractionError(error));
			}
		} finally {
			attachingSourceCourseId = null;
			if (!mountSignal.aborted) render();
		}
	}

	async function handleIndexUnindexedPdf(courseId: string, source: CourseSourceRef): Promise<boolean> {
		if (mountSignal.aborted || indexingSourceId) return false;
		indexingSourceId = source.id;
		errorBanner = null;
		render();
		try {
			const loaded = await readCourseSourceBytesChunked(ctx, courseId, source.id);
			if (mountSignal.aborted) return false;
			const copy = new Uint8Array(loaded.bytes.byteLength);
			copy.set(loaded.bytes);
			const pdfFile = new File([copy.buffer], loaded.filename, { type: "application/pdf" });

			const extracted = await extractPdfSourcePayload(ctx.documents, pdfFile, mountSignal);
			if (mountSignal.aborted) return false;
			const { markdown, totalPages } = extracted;

			const next = await ctx.call<PlannerSnapshot>("save-course-source-index", {
				courseId,
				sourceId: source.id,
				markdown,
				...(totalPages !== undefined ? { totalPages } : {}),
			});
			if (!mountSignal.aborted) {
				adoptSnapshot(next);
				showInfo(`PDF forrás sikeresen indexelve: ${source.title}`);
			}
			return true;
		} catch (error) {
			if (!mountSignal.aborted) {
				setError(formatDocumentExtractionError(error));
			}
			return false;
		} finally {
			indexingSourceId = null;
			if (!mountSignal.aborted) render();
		}
	}

	function openBundleImportDialog(): void {
		if (mountSignal.aborted) return;
		const dialogHandle = ctx.ui.openDialog(
			{
				title: "Vizsgacsomag importálása (.zip)",
				content: (dialogContainer, dialogSignal) => {
					let mode: "merge" | "replace" = "merge";
					let selectedFile: File | null = null;
					let uploading = false;
					let progressPct = 0;
					let progressText = "";
					let inlineErrorText: string | null = null;
					let activeUploadAbort: AbortController | null = null;
					let importResult: BundleImportCommitResult | null = null;
					let handoffBusy = false;
					let handoffStatusText: string | null = null;
					let handoffIsWarn = false;
					let indexingPdfsBusy = false;
					let remainingUnindexedIds: string[] = [];
					let dRenderAbort: AbortController | null = null;

					const renderDialog = (): void => {
						if (dialogSignal.aborted) return;
						dRenderAbort?.abort();
						dRenderAbort = new AbortController();
						const rSignal = dRenderAbort.signal;

						const root = createEl("div", { className: "ep-dialog ep-dialog-wide" });
						root.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Vizsgacsomag importálása (.zip)" }));

						if (inlineErrorText) {
							root.appendChild(createEl("div", { className: "ep-inline-error", text: inlineErrorText }));
						}

						if (!importResult) {
							root.appendChild(
								createEl("p", {
									className: "ep-muted ep-small",
									text: "ExamBundle v1 (.zip) importálása 4 MiB-os darabokban SHA-256 ellenőrzéssel (max. 100 MiB). Az összefésülés (merge) megőrzi a meglévő FSRS-6 előzményeket és munkamenet-linkeket.",
								}),
							);

							const modeBox = createEl("div", { className: "ep-bundle-mode-row" });
							const mergeRadio = createEl("input", {
								attrs: { type: "radio", name: "ep-bundle-mode", value: "merge" },
							});
							mergeRadio.checked = mode === "merge";
							mergeRadio.disabled = uploading;
							mergeRadio.addEventListener(
								"change",
								() => {
									if (mergeRadio.checked) mode = "merge";
								},
								{ signal: rSignal },
							);
							const replaceRadio = createEl("input", {
								attrs: { type: "radio", name: "ep-bundle-mode", value: "replace" },
							});
							replaceRadio.checked = mode === "replace";
							replaceRadio.disabled = uploading;
							replaceRadio.addEventListener(
								"change",
								() => {
									if (replaceRadio.checked) mode = "replace";
								},
								{ signal: rSignal },
							);
							modeBox.append(
								createEl(
									"label",
									{ className: "ep-check-row ep-small" },
									mergeRadio,
									createEl("span", { text: "Összefésülés (merge — FSRS & linkek megőrzése)" }),
								),
								createEl(
									"label",
									{ className: "ep-check-row ep-small" },
									replaceRadio,
									createEl("span", { text: "Csere (replace — kurzus tartalmának frissítése)" }),
								),
							);
							root.appendChild(modeBox);

							const fileInput = createEl("input", {
								className: "ep-input",
								attrs: { type: "file", accept: ".zip,application/zip" },
							});
							fileInput.disabled = uploading;
							fileInput.addEventListener(
								"change",
								() => {
									selectedFile = fileInput.files?.[0] ?? null;
									inlineErrorText = null;
									renderDialog();
								},
								{ signal: rSignal },
							);
							root.appendChild(
								createEl(
									"label",
									{ className: "ep-field" },
									createEl("span", {
										text: selectedFile
											? `Kiválasztott fájl: ${selectedFile.name} (${(selectedFile.size / (1024 * 1024)).toFixed(2)} MiB)`
											: "Vizsgacsomag fájl (.zip)",
									}),
									fileInput,
								),
							);

							if (uploading || progressText) {
								const progBox = createEl("div", { className: "ep-bundle-progress" });
								const track = createEl("div", { className: "ep-progress-track" });
								const fill = createEl("div", { className: "ep-progress-fill" });
								fill.style.width = `${progressPct}%`;
								fill.style.backgroundColor = "var(--lh-accent, #3b82f6)";
								track.appendChild(fill);
								progBox.append(track, createEl("div", { className: "ep-muted ep-small", text: progressText }));
								root.appendChild(progBox);
							}

							const footer = createEl("div", { className: "ep-dialog-footer" });
							const cancelSlot = createEl("span");
							const importSlot = createEl("span");
							footer.append(cancelSlot, importSlot);
							root.appendChild(footer);

							ctx.ui.mountButton(
								cancelSlot,
								{
									label: "Mégse",
									variant: "ghost",
									onClick: () => {
										activeUploadAbort?.abort();
										dialogHandle.dispose();
									},
								},
								{ signal: rSignal },
							);
							ctx.ui.mountButton(
								importSlot,
								{
									label: uploading ? "Importálás..." : "Importálás (.zip)",
									icon: STATIC_IMPORT_SVG,
									variant: "default",
									disabled: uploading || !selectedFile,
									onClick: async () => {
										if (uploading || !selectedFile) return;
										uploading = true;
										inlineErrorText = null;
										progressPct = 5;
										progressText = "Fájl beolvasása és SHA-256 ellenőrzés...";
										activeUploadAbort = new AbortController();
										renderDialog();
										try {
											const ab = await selectedFile.arrayBuffer();
											const res = await uploadExamBundleZip(
												{
													call: (op, inp) => ctx.call(op, inp),
													signal: activeUploadAbort.signal,
												},
												{
													bytes: new Uint8Array(ab),
													mode,
													onProgress: (p) => {
														if (dialogSignal.aborted) return;
														if (p.phase === "hashing") {
															progressPct = 5;
															progressText = "SHA-256 lenyomat számítása...";
														} else if (p.phase === "uploading") {
															progressPct = Math.min(90, Math.round(10 + (p.sentBytes / p.totalBytes) * 80));
															progressText = `Feltöltés: ${p.chunkIndex} / ${p.totalChunks} darab (${progressPct}%)`;
														} else {
															progressPct = 95;
															progressText = "Kicsomagolás és atomi mentés...";
														}
														renderDialog();
													},
												},
											);
											if (dialogSignal.aborted) return;
											importResult = res;
											remainingUnindexedIds = [...res.unindexedPdfSourceIds];
											progressPct = 100;
											progressText = "";
											selected = { kind: "course", id: res.courseId };
											activeTab = "courses";
											await refreshState();
										} catch (error) {
											if (!dialogSignal.aborted) {
												inlineErrorText = formatErrorMessage(error);
											}
										} finally {
											uploading = false;
											activeUploadAbort = null;
											if (!dialogSignal.aborted) renderDialog();
										}
									},
								},
								{ signal: rSignal },
							);
						} else {
							const res = importResult;
							const summaryCard = createEl("div", { className: "ep-bundle-summary" });
							summaryCard.appendChild(
								createEl("strong", { text: "Vizsgacsomag sikeresen importálva!" }),
							);
							summaryCard.appendChild(
								createEl("div", {
									className: "ep-small ep-muted",
									text: `Tételek: ${res.topicsUpserted} · Vizsgakérdések: ${res.questionsUpserted} · Források: ${res.sourcesImported} · Ábrák: ${res.assetsImported}`,
								}),
							);
							root.appendChild(summaryCard);

							const budgetBanner = renderBudgetOverflowBanner({
								overBudgetTopics: res.overBudgetTopics,
								courseNotesOverBudget: res.courseNotesOverBudget,
							});
							if (budgetBanner) {
								root.appendChild(budgetBanner);
							}

							if (remainingUnindexedIds.length > 0) {
								const pdfBox = createEl("div", { className: "ep-banner ep-banner-warning ep-small" });
								pdfBox.appendChild(
									createEl("span", {
										text: `${remainingUnindexedIds.length} PDF forrás elő-indexelt szöveg nélkül érkezett.`,
									}),
								);
								const idxSlot = createEl("span");
								ctx.ui.mountButton(
									idxSlot,
									{
										label: indexingPdfsBusy ? "Indexelés..." : `PDF-ek indexelése (${remainingUnindexedIds.length})`,
										variant: "secondary",
										size: "xs",
										disabled: indexingPdfsBusy,
										onClick: async () => {
											if (indexingPdfsBusy) return;
											indexingPdfsBusy = true;
											renderDialog();
											const stillRemaining: string[] = [];
											try {
												const course = snapshot?.state.courses.find((c) => c.id === res.courseId);
												for (const sid of remainingUnindexedIds) {
													const src = course?.sources?.find((s) => s.id === sid);
													if (!src) continue;
													const ok = await handleIndexUnindexedPdf(res.courseId, src);
													if (!ok) stillRemaining.push(sid);
												}
												remainingUnindexedIds = stillRemaining;
											} finally {
												indexingPdfsBusy = false;
												if (!dialogSignal.aborted) renderDialog();
											}
										},
									},
									{ signal: rSignal },
								);
								pdfBox.appendChild(idxSlot);
								root.appendChild(pdfBox);
							}

							if (res.assetRefs.length > 0) {
								const handoffBox = createEl("div", { className: "ep-bundle-handoff" });
								handoffBox.appendChild(
									createEl("div", {
										className: "ep-small",
										text: `A csomag ${res.assetRefs.length} vizsgaábrát tartalmaz. Egyetlen kattintással felismerési kártyaként átadhatod őket a Képkitakarás pluginnak:`,
									}),
								);
								const handoffSlot = createEl("span");
								ctx.ui.mountButton(
									handoffSlot,
									{
										label: handoffBusy
											? "Ábrák átadása..."
											: `Ábrák átadása Képkitakarásba (${res.assetRefs.length})`,
										variant: "secondary",
										size: "sm",
										disabled: handoffBusy,
										onClick: async () => {
											if (handoffBusy) return;
											handoffBusy = true;
											handoffStatusText = "Ábrák küldése folyamatban...";
											handoffIsWarn = false;
											renderDialog();
											try {
												const courseName =
													snapshot?.state.courses.find((c) => c.id === res.courseId)?.name ?? res.courseId;
												const out = await handoffCourseAssetsToImageOcclusion(
													{
														call: (op, inp) => ctx.call(op, inp),
														signal: dialogSignal,
													},
													{
														courseId: res.courseId,
														deckName: courseName,
														assetRefs: res.assetRefs,
														cardMode: "recognition",
														onProgress: (sent, total) => {
															if (!dialogSignal.aborted) {
																handoffStatusText = `Ábrák átadása: ${sent} / ${total}...`;
																renderDialog();
															}
														},
													},
												);
												if (!dialogSignal.aborted) {
													handoffStatusText = out.message;
													handoffIsWarn = out.status !== "ok";
												}
											} finally {
												handoffBusy = false;
												if (!dialogSignal.aborted) renderDialog();
											}
										},
									},
									{ signal: rSignal },
								);
								handoffBox.appendChild(handoffSlot);
								if (handoffStatusText) {
									handoffBox.appendChild(
										createEl("div", {
											className: `ep-small ${handoffIsWarn ? "ep-banner ep-banner-warning" : "ep-muted"}`,
											text: handoffStatusText,
										}),
									);
								}
								root.appendChild(handoffBox);
							}

							const footer = createEl("div", { className: "ep-dialog-footer" });
							const closeSlot = createEl("span");
							footer.appendChild(closeSlot);
							root.appendChild(footer);
							ctx.ui.mountButton(
								closeSlot,
								{ label: "Bezárás", variant: "default", onClick: () => dialogHandle.dispose() },
								{ signal: rSignal },
							);
						}

						dialogContainer.replaceChildren(root);
					};

					dialogSignal.addEventListener(
						"abort",
						() => {
							activeUploadAbort?.abort();
							dRenderAbort?.abort();
							dRenderAbort = null;
						},
						{ once: true },
					);
					renderDialog();
				},
			},
			{ signal: mountSignal },
		);
	}

	function openBundleExportDialog(initialCourseId?: string): void {
		if (mountSignal.aborted || !snapshot) return;
		const courses = snapshot.state.courses;
		if (courses.length === 0) {
			showInfo("Nincs exportálható tantárgy.");
			return;
		}
		const dialogHandle = ctx.ui.openDialog(
			{
				title: "Vizsgacsomag exportálása (.zip)",
				content: (dialogContainer, dialogSignal) => {
					let selectedCourseId =
						initialCourseId && courses.some((c) => c.id === initialCourseId)
							? initialCourseId
							: selected?.kind === "course" && courses.some((c) => c.id === selected!.id)
								? selected.id
								: courses[0]!.id;
					let includeSources = true;
					let includeAssets = true;
					let exporting = false;
					let progressText = "";
					let inlineErrorText: string | null = null;
					let dRenderAbort: AbortController | null = null;

					const renderDialog = (): void => {
						if (dialogSignal.aborted) return;
						dRenderAbort?.abort();
						dRenderAbort = new AbortController();
						const rSignal = dRenderAbort.signal;

						const root = createEl("div", { className: "ep-dialog" });
						root.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Vizsgacsomag exportálása (.zip)" }));
						root.appendChild(
							createEl("p", {
								className: "ep-muted ep-small",
								text: "Hordozható ExamBundle v1 (.zip) csomag létrehozása tételekkel, kérdésbankkal, kanonikus forrásokkal és ábrákkal (max. 100 MiB).",
							}),
						);

						if (inlineErrorText) {
							root.appendChild(createEl("div", { className: "ep-inline-error", text: inlineErrorText }));
						}

						const courseSelect = createEl("select", { className: "ep-select" });
						courseSelect.disabled = exporting;
						for (const c of courses) {
							const opt = createEl("option", { text: c.name, attrs: { value: c.id } });
							if (c.id === selectedCourseId) opt.selected = true;
							courseSelect.appendChild(opt);
						}
						courseSelect.addEventListener(
							"change",
							() => {
								selectedCourseId = courseSelect.value;
							},
							{ signal: rSignal },
						);

						const srcCheck = createEl("input", { attrs: { type: "checkbox" } });
						srcCheck.checked = includeSources;
						srcCheck.disabled = exporting;
						srcCheck.addEventListener("change", () => {
							includeSources = srcCheck.checked;
						}, { signal: rSignal });

						const assetCheck = createEl("input", { attrs: { type: "checkbox" } });
						assetCheck.checked = includeAssets;
						assetCheck.disabled = exporting;
						assetCheck.addEventListener("change", () => {
							includeAssets = assetCheck.checked;
						}, { signal: rSignal });

						const form = createEl("div", { className: "ep-form" });
						form.append(
							createEl("label", { className: "ep-field" }, createEl("span", { text: "Tantárgy" }), courseSelect),
							createEl("label", { className: "ep-check-row ep-small" }, srcCheck, createEl("span", { text: "Kanonikus források (.md / .pdf + index) belefoglalása" })),
							createEl("label", { className: "ep-check-row ep-small" }, assetCheck, createEl("span", { text: "Vizsgaábrák (assets/) belefoglalása" })),
						);
						root.appendChild(form);

						if (progressText) {
							root.appendChild(createEl("div", { className: "ep-muted ep-small", text: progressText }));
						}

						const footer = createEl("div", { className: "ep-dialog-footer" });
						const cancelSlot = createEl("span");
						const exportSlot = createEl("span");
						footer.append(cancelSlot, exportSlot);
						root.appendChild(footer);

						ctx.ui.mountButton(
							cancelSlot,
							{ label: "Mégse", variant: "ghost", onClick: () => dialogHandle.dispose() },
							{ signal: rSignal },
						);
						ctx.ui.mountButton(
							exportSlot,
							{
								label: exporting ? "Exportálás..." : "Letöltés (.zip)",
								icon: STATIC_EXPORT_SVG,
								variant: "default",
								disabled: exporting,
								onClick: async () => {
									if (exporting) return;
									exporting = true;
									inlineErrorText = null;
									progressText = "Vizsgacsomag összeállítása...";
									renderDialog();
									try {
										const out = await downloadExamBundleZip(
											{ call: (op, inp) => ctx.call(op, inp), signal: dialogSignal },
											{
												courseId: selectedCourseId,
												includeSources,
												includeAssets,
												onProgress: (p) => {
													if (!dialogSignal.aborted) {
														progressText = `Letöltés: ${p.chunkIndex} / ${p.totalChunks} darab...`;
														renderDialog();
													}
												},
											},
										);
										if (dialogSignal.aborted) return;
										const copy = new Uint8Array(out.bytes.byteLength);
										copy.set(out.bytes);
										const blob = new Blob([copy.buffer], { type: "application/zip" });
										const url = URL.createObjectURL(blob);
										const link = document.createElement("a");
										link.href = url;
										link.download = out.filename;
										link.click();
										setTimeout(() => URL.revokeObjectURL(url), 1000);
										showInfo(`Vizsgacsomag letöltve: ${out.filename}`);
										dialogHandle.dispose();
									} catch (error) {
										if (!dialogSignal.aborted) {
											inlineErrorText = formatErrorMessage(error);
											progressText = "";
										}
									} finally {
										exporting = false;
										if (!dialogSignal.aborted) renderDialog();
									}
								},
							},
							{ signal: rSignal },
						);

						dialogContainer.replaceChildren(root);
					};

					dialogSignal.addEventListener(
						"abort",
						() => {
							dRenderAbort?.abort();
							dRenderAbort = null;
						},
						{ once: true },
					);
					renderDialog();
				},
			},
			{ signal: mountSignal },
		);
	}

	async function handleGenerateStrategy(): Promise<void> {
		if (mountSignal.aborted || generatingStrategy) return;
		generatingStrategy = true;
		errorBanner = null;
		render();
		try {
			const prev = await ctx.call<StrategyPlanPreview>("generate-strategy-plan", {});
			if (!mountSignal.aborted) {
				strategyPreview = prev;
			}
		} catch (error) {
			if (!mountSignal.aborted) setError(error);
		} finally {
			generatingStrategy = false;
			if (!mountSignal.aborted) render();
		}
	}

	async function handleApplyStrategy(prev: StrategyPlanPreview): Promise<void> {
		if (mountSignal.aborted || applyingStrategy) return;
		applyingStrategy = true;
		errorBanner = null;
		render();
		try {
			const next = await ctx.call<PlannerSnapshot>("apply-strategy-plan", {
				baseRevision: prev.baseRevision,
				effortWeights: prev.effortWeights,
				summaryHu: prev.summaryHu,
				triageAdvice: prev.triageAdvice,
			});
			if (!mountSignal.aborted) {
				strategyPreview = null;
				adoptSnapshot(next);
				showInfo("A stratégia alkalmazva.");
			}
		} catch (error) {
			if (!mountSignal.aborted) setError(error);
		} finally {
			applyingStrategy = false;
			if (!mountSignal.aborted) render();
		}
	}

	async function handleResetOverlay(): Promise<void> {
		if (mountSignal.aborted) return;
		const ok = await runMutation<PlannerSnapshot>("reset-strategy-overlay", {}, (next) => {
			strategyPreview = null;
			if (!adoptSnapshot(next)) {
				render();
			}
		});
		if (ok) {
			showInfo("AI súlyozás visszaállítva az alapértékre.");
		}
	}

	async function handleDismissTrigger(triggerKey: string): Promise<void> {
		if (mountSignal.aborted) return;
		await runMutation("dismiss-strategy-trigger", { triggerKey });
	}

	function handleOpenCourseMock(courseId: string): void {
		if (mountSignal.aborted || !snapshot) return;
		openCourseMockDialog(ctx, {
			snapshot,
			initialCourseId: courseId,
			signal: mountSignal,
			onShowInfo: (msg) => showInfo(msg),
			onError: (err) => setError(err),
			onLaunched: () => {
				void refreshState();
			},
		});
	}

	function applyPendingPacesToSnapshot(next: PlannerSnapshot): PlannerSnapshot {
		if (pendingPaceByCourse.size === 0) return next;
		return {
			...next,
			state: {
				...next.state,
				courses: next.state.courses.map((course) => {
					const pending = pendingPaceByCourse.get(course.id);
					if (!pending) return course;
					return { ...course, learningPace: pending.pace };
				}),
			},
		};
	}

	function syncSprintButtonsInDom(courseId: string, pace: CourseLearningPace | undefined): void {
		const isSprint = pace === "sprint";
		const buttons = container.querySelectorAll("[data-ep-sprint-toggle]");
		for (const node of buttons) {
			const btn = node as HTMLButtonElement;
			if (btn.getAttribute("data-ep-sprint-toggle") !== courseId) continue;
			btn.setAttribute("aria-pressed", String(isSprint));
			const courseName =
				btn.getAttribute("data-ep-course-name") ??
				snapshot?.state.courses.find((c) => c.id === courseId)?.name ??
				"";
			btn.title = formatSprintToggleTooltip(courseName, isSprint);
		}
	}

	function handleToggleCourseSprint(courseId: string, nextPace: CourseLearningPace): void {
		if (mountSignal.aborted || !snapshot) return;
		const existingCourse = snapshot.state.courses.find((c) => c.id === courseId);
		if (!existingCourse) return;
		if (!confirmedPaceByCourse.has(courseId)) {
			confirmedPaceByCourse.set(courseId, existingCourse.learningPace);
		}
		const mySeq = ++paceWriteSeqCounter;
		pendingPaceByCourse.set(courseId, { pace: nextPace, writeSeq: mySeq });
		snapshot = applyPendingPacesToSnapshot(snapshot);
		syncSprintButtonsInDom(courseId, nextPace);

		const prevQueue = paceWriteQueueByCourse.get(courseId) ?? Promise.resolve();
		const task = prevQueue
			.catch(() => undefined)
			.then(async () => {
				if (mountSignal.aborted) return;
				try {
					const next = await ctx.call<PlannerSnapshot>("set-course-learning-pace", {
						courseId,
						learningPace: nextPace,
					});
					if (mountSignal.aborted) return;
					const savedCourse = next.state.courses.find((c) => c.id === courseId);
					confirmedPaceByCourse.set(courseId, savedCourse?.learningPace);
					if (selfPaceRevisions.size > 32) {
						selfPaceRevisions.clear();
					}
					selfPaceRevisions.add(next.state.revision);
					const latest = pendingPaceByCourse.get(courseId);
					if (latest && latest.writeSeq === mySeq) {
						pendingPaceByCourse.delete(courseId);
						const merged = applyPendingPacesToSnapshot(next);
						const active = typeof document !== "undefined" ? document.activeElement : null;
						const focusedOnSprint = Boolean(
							active &&
								typeof (active as Element).getAttribute === "function" &&
								(active as Element).getAttribute("data-ep-sprint-toggle") !== null,
						);
						if (focusedOnSprint) {
							if (!snapshot || merged.state.revision >= snapshot.state.revision) {
								requestSeq += 1;
								snapshot = merged;
								loading = false;
							}
							syncSprintButtonsInDom(courseId, savedCourse?.learningPace);
						} else {
							adoptSnapshot(merged);
						}
					}
				} catch (error) {
					if (mountSignal.aborted) return;
					const latest = pendingPaceByCourse.get(courseId);
					if (latest && latest.writeSeq === mySeq) {
						pendingPaceByCourse.delete(courseId);
						const fallbackPace = confirmedPaceByCourse.get(courseId);
						if (snapshot) {
							snapshot = {
								...snapshot,
								state: {
									...snapshot.state,
									courses: snapshot.state.courses.map((c) => {
										if (c.id !== courseId) return c;
										const restored = { ...c };
										if (fallbackPace !== undefined) restored.learningPace = fallbackPace;
										else delete restored.learningPace;
										return restored;
									}),
								},
							};
						}
						syncSprintButtonsInDom(courseId, fallbackPace);
						setError(error);
					}
				}
			});
		const tracked = task.finally(() => {
			if (paceWriteQueueByCourse.get(courseId) === tracked) {
				paceWriteQueueByCourse.delete(courseId);
			}
		});
		paceWriteQueueByCourse.set(courseId, tracked);
	}

	async function handleLaunchSmart(
		target: PracticeTarget,
		sessionKind: "practice" | "teach",
		targetKey: string,
	): Promise<void> {
		if (mountSignal.aborted || launchingKeys.has(targetKey)) return;
		launchingKeys.add(targetKey);
		errorBanner = null;
		render();
		try {
			// Race-free Sprint -> Tanulás: await pending pace write for this course BEFORE Teach launch (Practice isolated!)
			if (sessionKind === "teach" && target.kind === "topic") {
				const targetCourseId = snapshot?.state.topics.find((t) => t.id === target.topicId)?.courseId;
				if (targetCourseId) {
					const pendingWrite = paceWriteQueueByCourse.get(targetCourseId);
					if (pendingWrite) {
						await pendingWrite;
					}
				}
			}
			if (mountSignal.aborted) return;
			await launchSmartSession(
				{
					call: (op, input) => ctx.call(op, input),
					openSession: (id) => ctx.app.openSession(id),
					signal: mountSignal,
				},
				{ target, sessionKind },
			);
		} catch (error) {
			if (!mountSignal.aborted) setError(error);
		} finally {
			launchingKeys.delete(targetKey);
			if (!mountSignal.aborted) render();
		}
	}

	async function handleLaunchColdCheck(topicId: string, targetKey: string): Promise<void> {
		if (mountSignal.aborted || launchingKeys.has(targetKey)) return;
		launchingKeys.add(targetKey);
		errorBanner = null;
		render();
		try {
			await launchColdCheckSession(
				{
					call: (op, input) => ctx.call(op, input),
					openSession: (id) => ctx.app.openSession(id),
					signal: mountSignal,
				},
				{ topicId },
			);
		} catch (error) {
			if (!mountSignal.aborted) setError(error);
		} finally {
			launchingKeys.delete(targetKey);
			if (!mountSignal.aborted) render();
		}
	}

	async function handleQuickProposalAction(
		proposal: TopicProgressProposal,
		action: "apply" | "dismiss",
	): Promise<void> {
		if (mountSignal.aborted || busyProposalIds.has(proposal.id)) return;
		busyProposalIds.add(proposal.id);
		errorBanner = null;
		render();
		try {
			if (action === "apply") {
				const res = await ctx.call<ApplyProgressProposalResult>("apply-progress-proposal", {
					proposalId: proposal.id,
				});
				if (!mountSignal.aborted) {
					adoptSnapshot(res.snapshot);
					showInfo(`Javaslat jóváhagyva: ${proposal.topicTitleSnapshot}`);
				}
			} else {
				const res = await ctx.call<DismissProgressProposalResult>("dismiss-progress-proposal", {
					proposalId: proposal.id,
				});
				if (!mountSignal.aborted) {
					adoptSnapshot(res.snapshot);
					showInfo("Javaslat elvetve.");
				}
			}
		} catch (error) {
			if (!mountSignal.aborted) setError(error);
		} finally {
			busyProposalIds.delete(proposal.id);
			if (!mountSignal.aborted) render();
		}
	}

	function showInfo(message: string): void {
		if (mountSignal.aborted) return;
		infoBanner = message;
		if (infoTimer) clearTimeout(infoTimer);
		infoTimer = setTimeout(() => {
			infoTimer = null;
			if (mountSignal.aborted) return;
			infoBanner = null;
			syncInfoBannerDom();
		}, 4000);
		if (typeof (infoTimer as { unref?: () => void }).unref === "function") {
			(infoTimer as { unref?: () => void }).unref!();
		}
		syncInfoBannerDom();
	}

	function setError(error: unknown): void {
		if (mountSignal.aborted) return;
		errorBanner = formatErrorMessage(error);
		syncErrorBannerDom();
	}

	function adoptSnapshot(next: PlannerSnapshot): boolean {
		if (snapshot && next.state.revision < snapshot.state.revision) {
			return false;
		}
		for (const course of next.state.courses) {
			if (!pendingPaceByCourse.has(course.id)) {
				confirmedPaceByCourse.set(course.id, course.learningPace);
			}
		}
		const merged = applyPendingPacesToSnapshot(next);
		requestSeq += 1;
		snapshot = merged;
		loading = false;
		if (selected?.kind === "course" && !merged.state.courses.some((c) => c.id === selected!.id)) {
			selected = null;
		} else if (selected?.kind === "path" && !merged.smartDashboard.syncedPaths.some((p) => p.id === selected!.id)) {
			selected = null;
		}
		if (!selected) {
			selected = pickDefaultSelection(merged);
		}
		render();
		return true;
	}

	async function refreshState(): Promise<void> {
		if (mountSignal.aborted) return;
		const seq = ++requestSeq;
		try {
			const next = await ctx.call<PlannerSnapshot>("get-state", {});
			if (mountSignal.aborted || seq !== requestSeq) return;
			errorBanner = null;
			syncErrorBannerDom();
			adoptSnapshot(next);
		} catch (error) {
			if (mountSignal.aborted || seq !== requestSeq) return;
			const wasLoading = loading;
			loading = false;
			setError(error);
			if (wasLoading) render();
		}
	}

	async function runMutation<T = PlannerSnapshot>(
		operation: string,
		payload: Record<string, unknown>,
		onSuccess?: (result: T) => void,
	): Promise<boolean> {
		if (mountSignal.aborted) return false;
		try {
			const result = await ctx.call<T>(operation, payload);
			if (mountSignal.aborted) return false;
			errorBanner = null;
			syncErrorBannerDom();
			if (onSuccess) {
				onSuccess(result);
			} else {
				adoptSnapshot(result as unknown as PlannerSnapshot);
			}
			return true;
		} catch (error) {
			if (mountSignal.aborted) return false;
			setError(error);
			return false;
		}
	}

	function openCourseDialog(editing: Course | null): void {
		if (mountSignal.aborted) return;
		const title = editing ? "Tantárgy szerkesztése" : "Új tantárgy hozzáadása";
		const dialogHandle = ctx.ui.openDialog(
			{
				title,
				content: (dialogContainer, dialogSignal) => {
					const root = createEl("div", { className: "ep-dialog ep-dialog-course" });
					const headerEl = createEl("div", { className: "ep-dialog-header" });
					headerEl.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));
					root.appendChild(headerEl);

					const inlineError = createEl("div", { className: "ep-inline-error" });
					inlineError.hidden = true;
					root.appendChild(inlineError);

					const nameInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "text", maxlength: "120", placeholder: "pl. Lineáris algebra" },
					});
					nameInput.value = editing?.name ?? "";

					const dateInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "date" },
					});
					const dialogTodayIso = snapshot?.todayIso ?? localTodayIso();
					dateInput.value = editing?.examDate ?? dialogTodayIso;

					const bufferInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "number", min: "0", max: "365", step: "1" },
					});
					bindAdaptiveBufferDaysInputs(dateInput, bufferInput, {
						todayIso: dialogTodayIso,
						...(editing ? { editingBufferDays: editing.bufferDays } : {}),
						signal: dialogSignal,
					});

					const initialDailyTarget = editing?.dailyTarget ?? DEFAULT_DAILY_TARGET;
					const autoTargetCheck = createEl("input", { attrs: { type: "checkbox" } });
					autoTargetCheck.checked = initialDailyTarget === 0;

					const targetInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "number", min: "1", max: "100", step: "1" },
					});
					targetInput.value = String(initialDailyTarget > 0 ? initialDailyTarget : 3);
					targetInput.disabled = autoTargetCheck.checked;
					autoTargetCheck.addEventListener(
						"change",
						() => {
							targetInput.disabled = autoTargetCheck.checked;
						},
						{ signal: dialogSignal },
					);

					let selectedColor = editing?.color ?? COURSE_COLOR_PALETTE[0]!;
					const hexInput = createEl("input", {
						className: "ep-input ep-mono ep-hex-input",
						attrs: { type: "text", maxlength: "7", placeholder: "#3b82f6" },
					});
					hexInput.value = selectedColor;

					const paletteRow = createEl("div", { className: "ep-palette-row" });
					const swatches: HTMLButtonElement[] = [];
					const syncSwatches = () => {
						for (const btn of swatches) {
							btn.classList.toggle("ep-swatch-active", btn.dataset.color === selectedColor.toLowerCase());
						}
					};
					for (const color of COURSE_COLOR_PALETTE) {
						const swatch = createEl("button", {
							className: "ep-swatch",
							title: color,
							attrs: { type: "button", "aria-label": `Szín: ${color}` },
						});
						swatch.dataset.color = color;
						swatch.style.backgroundColor = color;
						swatch.addEventListener(
							"click",
							() => {
								selectedColor = color;
								hexInput.value = color;
								syncSwatches();
							},
							{ signal: dialogSignal },
						);
						swatches.push(swatch);
						paletteRow.appendChild(swatch);
					}
					syncSwatches();
					hexInput.addEventListener(
						"input",
						() => {
							selectedColor = hexInput.value.trim();
							syncSwatches();
						},
						{ signal: dialogSignal },
					);
					paletteRow.appendChild(hexInput);

					const learningPaceSelect = createEl("select", { className: "ep-select" });
					learningPaceSelect.append(
						createEl("option", { text: "Alapértelmezett", attrs: { value: "" } }),
						createEl("option", { text: "Normál", attrs: { value: "normal" } }),
						createEl("option", { text: "Sprint", attrs: { value: "sprint" } }),
					);
					learningPaceSelect.value = editing?.learningPace ?? "";

					const learningDepthSelect = createEl("select", { className: "ep-select" });
					learningDepthSelect.append(
						createEl("option", { text: "Alapértelmezett", attrs: { value: "" } }),
						createEl("option", { text: "Alapgerinc", attrs: { value: "core" } }),
						createEl("option", { text: "Mélyítés", attrs: { value: "deep" } }),
					);
					learningDepthSelect.value = editing?.learningDepth ?? "";

					const strictGroundingCheck = createEl("input", { attrs: { type: "checkbox" } });
					strictGroundingCheck.checked = editing?.strictGrounding === true;

					// Advanced fields inside collapsed <details class="ep-course-advanced">
					const availablePaths = snapshot?.smartDashboard.availableLearningPaths ?? [];
					const linkedPathSelect = createEl("select", { className: "ep-select" });
					linkedPathSelect.appendChild(createEl("option", { text: "Nincs összekapcsolva", attrs: { value: "" } }));
					let foundCurrentPath = !editing?.linkedPathId;
					for (const lpOpt of availablePaths) {
						const usedByOther = Boolean(lpOpt.linkedCourseId && lpOpt.linkedCourseId !== editing?.id);
						const opt = createEl("option", {
							text: usedByOther ? `${lpOpt.title} (más tárgyhoz kötve)` : lpOpt.title,
							attrs: { value: lpOpt.id },
						});
						if (usedByOther) opt.disabled = true;
						if (editing?.linkedPathId === lpOpt.id) {
							opt.selected = true;
							foundCurrentPath = true;
						}
						linkedPathSelect.appendChild(opt);
					}
					if (!foundCurrentPath && editing?.linkedPathId) {
						const missingOpt = createEl("option", {
							text: `${editing.linkedPathId} (nem található)`,
							attrs: { value: editing.linkedPathId },
						});
						missingOpt.selected = true;
						linkedPathSelect.appendChild(missingOpt);
					}

					const aliasesInput = createEl("input", {
						className: "ep-input",
						attrs: {
							type: "text",
							maxlength: "900",
							placeholder: "pl. Fizika I., Műszaki fizika (vesszővel elválasztva)",
						},
					});
					aliasesInput.value = (editing?.subjectAliases ?? []).join(", ");

					const courseNotesInput = createEl("textarea", {
						className: "ep-textarea",
						attrs: {
							rows: "3",
							maxlength: String(MAX_COURSE_NOTES_LEN),
							placeholder: "Tantárgyi irányelvek, vizsgastílus, tanítási preferenciák (opcionális)...",
						},
					});
					courseNotesInput.value = editing?.courseNotes ?? "";
					const courseNotesMeta = createNotesMetaRow(courseNotesInput, {
						maxLen: MAX_COURSE_NOTES_LEN,
						softBudget: LAUNCH_COURSE_NOTES_BUDGET,
						signal: dialogSignal,
					});

					const form = createEl("div", { className: "ep-form ep-dialog-body" });
					form.appendChild(createEl("label", { className: "ep-field" }, createEl("span", { text: "Tantárgy neve" }), nameInput));

					const dateBufferGrid = createEl("div", { className: "ep-form-grid" });
					dateBufferGrid.append(
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Vizsga dátuma" }), dateInput),
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Ismétlési puffer (nap)" }), bufferInput),
					);
					form.appendChild(dateBufferGrid);

					form.appendChild(
						createEl(
							"div",
							{ className: "ep-field" },
							createEl("span", { text: "Napi tételcél" }),
							createEl(
								"div",
								{ className: "ep-course-target-row" },
								createEl(
									"label",
									{ className: "ep-check-row ep-small" },
									autoTargetCheck,
									createEl("span", { text: "Automatikus (0 — GPS)" }),
								),
								targetInput,
							),
						),
					);

					form.appendChild(createEl("div", { className: "ep-field" }, createEl("span", { text: "Szín" }), paletteRow));
					form.appendChild(createEl("hr", { className: "ep-dialog-divider" }));

					const profileGrid = createEl("div", { className: "ep-form-grid" });
					profileGrid.append(
						createEl(
							"label",
							{ className: "ep-field" },
							createEl("span", { text: "Tanulási tempó" }),
							learningPaceSelect,
						),
						createEl(
							"label",
							{ className: "ep-field" },
							createEl("span", { text: "Tanulási mélység" }),
							learningDepthSelect,
						),
					);
					form.appendChild(profileGrid);
					form.appendChild(
						createEl("p", {
							className: "ep-muted ep-small ep-profile-helper",
							text: "A Sprint mód tömörebben, felesleges körök nélkül tanít a teljes tananyag megtartásával. A Gyakorlás változatlan marad.",
						}),
					);
					form.appendChild(
						createEl(
							"div",
							{ className: "ep-field" },
							createEl(
								"label",
								{ className: "ep-check-row ep-small" },
								strictGroundingCheck,
								createEl("span", { text: "Forráskötött mód (tény-sűrű tárgyakhoz)" }),
							),
							createEl("p", {
								className: "ep-muted ep-small ep-profile-helper",
								text: "Alapból kikapcsolva. Bekapcsolva a tanár minden fordulóban látja a tétel forrás-azonosítóit, de a tanulási ritmust nem akasztja meg.",
							}),
						),
					);

					// Collapsed Haladó beállítások
					const advancedDetails = createEl("details", { className: "ep-course-advanced" });
					advancedDetails.open = false;
					advancedDetails.appendChild(
						createEl("summary", {
							className: "ep-course-advanced-summary ep-small",
							text: "Haladó beállítások",
						}),
					);
					const advBody = createEl("div", { className: "ep-course-advanced-body" });
					if (availablePaths.length > 0 || editing?.linkedPathId) {
						advBody.appendChild(
							createEl(
								"label",
								{ className: "ep-field" },
								createEl("span", { text: "Összekapcsolt Learning Path" }),
								linkedPathSelect,
							),
						);
					}
					advBody.appendChild(
						createEl(
							"label",
							{ className: "ep-field" },
							createEl("span", { text: "Mistracker tárgynév-aliasok" }),
							aliasesInput,
						),
					);
					advBody.appendChild(
						createEl(
							"label",
							{ className: "ep-field" },
							createEl("span", { text: "Tantárgyi irányelvek" }),
							courseNotesInput,
							courseNotesMeta,
						),
					);
					advancedDetails.appendChild(advBody);
					form.appendChild(advancedDetails);
					root.appendChild(form);

					const initialSnap = {
						name: nameInput.value,
						examDate: dateInput.value,
						bufferDays: bufferInput.value,
						autoTarget: autoTargetCheck.checked,
						targetVal: targetInput.value,
						color: hexInput.value.trim().toLowerCase(),
						pace: learningPaceSelect.value,
						depth: learningDepthSelect.value,
						strictGrounding: strictGroundingCheck.checked,
						linkedPath: linkedPathSelect.value,
						aliases: aliasesInput.value,
						notes: courseNotesInput.value,
					};
					const isDirty = (): boolean =>
						nameInput.value !== initialSnap.name ||
						dateInput.value !== initialSnap.examDate ||
						bufferInput.value !== initialSnap.bufferDays ||
						autoTargetCheck.checked !== initialSnap.autoTarget ||
						(!autoTargetCheck.checked && targetInput.value !== initialSnap.targetVal) ||
						hexInput.value.trim().toLowerCase() !== initialSnap.color ||
						learningPaceSelect.value !== initialSnap.pace ||
						learningDepthSelect.value !== initialSnap.depth ||
						strictGroundingCheck.checked !== initialSnap.strictGrounding ||
						linkedPathSelect.value !== initialSnap.linkedPath ||
						aliasesInput.value !== initialSnap.aliases ||
						courseNotesInput.value !== initialSnap.notes;

					const footer = createEl("div", { className: "ep-dialog-footer" });
					const footerMain = createEl("div", { className: "ep-dialog-footer-main" });
					const cancelSlot = createEl("span");
					const saveSlot = createEl("span");
					footerMain.append(cancelSlot, saveSlot);
					footer.appendChild(footerMain);
					root.appendChild(footer);
					dialogContainer.appendChild(root);

					let saving = false;
					const doSave = async (): Promise<void> => {
						if (saving) return;
						inlineError.hidden = true;
						const bufferDays = Number.parseInt(bufferInput.value, 10);
						const dailyTarget = autoTargetCheck.checked ? 0 : Number.parseInt(targetInput.value, 10);
						saving = true;
						saveBtn.update({ disabled: true });
						requestSeq += 1;
						try {
							const parsedAliases = aliasesInput.value
								.split(",")
								.map((s) => s.trim())
								.filter((s) => s.length > 0);
							const linkedPathVal = linkedPathSelect.value.trim();
							const next = await ctx.call<PlannerSnapshot>("save-course", {
								...(editing ? { id: editing.id } : {}),
								name: nameInput.value,
								color: hexInput.value.trim(),
								examDate: dateInput.value,
								bufferDays,
								dailyTarget,
								courseNotes: courseNotesInput.value,
								learningDepth: (learningDepthSelect.value as CourseLearningDepth) || null,
								learningPace: (learningPaceSelect.value as CourseLearningPace) || null,
								strictGrounding: strictGroundingCheck.checked ? true : null,
								linkedPathId: linkedPathVal || null,
								subjectAliases: parsedAliases,
							});
							if (!mountSignal.aborted) {
								if (!editing && next.state.courses.length > 0) {
									selected = { kind: "course", id: next.state.courses[next.state.courses.length - 1]!.id };
									activeTab = "courses";
								}
								adoptSnapshot(next);
							}
							dialogHandle.dispose();
						} catch (error) {
							inlineError.textContent = formatErrorMessage(error);
							inlineError.hidden = false;
							saving = false;
							saveBtn.update({ disabled: false });
						}
					};

					const closeGuard = attachDialogCloseGuard({
						ctx,
						dialogContainer,
						dialogRoot: root,
						footerEl: footer,
						dialogSignal,
						isDirty,
						onClose: () => dialogHandle.dispose(),
						onSave: doSave,
					});

					ctx.ui.mountButton(
						cancelSlot,
						{ label: "Mégse", variant: "ghost", onClick: () => closeGuard.requestClose() },
						{ signal: dialogSignal },
					);

					const saveBtn = ctx.ui.mountButton(
						saveSlot,
						{
							label: editing ? "Mentés" : "Létrehozás",
							variant: "default",
							onClick: () => {
								void doSave();
							},
						},
						{ signal: dialogSignal },
					);

					nameInput.focus();
				},
			},
			{ signal: mountSignal },
		);
	}

	function openSyllabusImportDialog(course: Course, initialTab: "ai" | "manual" = "ai"): void {
		if (mountSignal.aborted) return;
		const title = `Tematika importálása — ${course.name}`;
		const existingTitles = new Set(
			(snapshot?.state.topics ?? [])
				.filter((t) => t.courseId === course.id)
				.map((t) => t.title.trim().toLowerCase()),
		);

		const dialogHandle = ctx.ui.openDialog(
			{
				title,
				content: (dialogContainer, dialogSignal) => {
					let tab: "ai" | "manual" = initialTab;
					let rawText = "";
					let sourceName: string | null = null;
					let notices: string[] = [];
					let modelUsed: string | null = null;
					let extracting = false;
					let readingFile = false;
					let saving = false;
					let inlineErrorText: string | null = null;
					let previewRows: Array<{ id: number; selected: boolean; title: string; notes: string }> | null = null;
					let nextRowId = 1;
					let manualText = "";
					let tabRenderAbort: AbortController | null = null;

					const renderDialog = (): void => {
						if (dialogSignal.aborted) return;
						tabRenderAbort?.abort();
						tabRenderAbort = new AbortController();
						const rSignal = tabRenderAbort.signal;

						const root = createEl("div", { className: "ep-dialog ep-dialog-wide" });
						root.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));

						const tabsBar = createEl("div", { className: "ep-tabs ep-dialog-tabs", attrs: { role: "tablist" } });
						const aiTabBtn = createEl("button", {
							className: `ep-tab${tab === "ai" ? " ep-tab-active" : ""}`,
							text: "AI kinyerés (PDF / szöveg)",
							attrs: { type: "button", role: "tab", "aria-selected": String(tab === "ai") },
						});
						const manualTabBtn = createEl("button", {
							className: `ep-tab${tab === "manual" ? " ep-tab-active" : ""}`,
							text: "Soronkénti gyors beillesztés (0 AI)",
							attrs: { type: "button", role: "tab", "aria-selected": String(tab === "manual") },
						});
						aiTabBtn.addEventListener(
							"click",
							() => {
								if (extracting || saving) return;
								tab = "ai";
								inlineErrorText = null;
								renderDialog();
							},
							{ signal: rSignal },
						);
						manualTabBtn.addEventListener(
							"click",
							() => {
								if (extracting || saving) return;
								tab = "manual";
								inlineErrorText = null;
								renderDialog();
							},
							{ signal: rSignal },
						);
						tabsBar.append(aiTabBtn, manualTabBtn);
						root.appendChild(tabsBar);

						if (inlineErrorText) {
							root.appendChild(createEl("div", { className: "ep-inline-error", text: inlineErrorText }));
						}

						if (tab === "ai") {
							if (notices.length > 0) {
								const warnBox = createEl("div", { className: "ep-banner ep-banner-warning ep-small" });
								warnBox.appendChild(createEl("div", { text: `Figyelmeztetés: ${notices.join(" ")}` }));
								root.appendChild(warnBox);
							}

							if (!previewRows) {
								root.appendChild(
									createEl("p", {
										className: "ep-muted ep-small",
										text: "Tölts fel szöveges .pdf, .md vagy .txt fájlt, vagy illeszd be közvetlenül a tematika szövegét. Az AI kinyeri a tételeket, majd mentés előtt szerkeszthető előnézetben hagyhatod jóvá.",
									}),
								);

								const fileInput = createEl("input", {
									className: "ep-input",
									attrs: { type: "file", accept: ".pdf,.md,.txt,application/pdf,text/markdown,text/plain" },
								});
								fileInput.disabled = readingFile || extracting;
								fileInput.addEventListener(
									"change",
									async () => {
										const file = fileInput.files?.[0];
										if (!file) return;
										readingFile = true;
										inlineErrorText = null;
										notices = [];
										renderDialog();
										try {
											const converted = await ctx.documents.toMarkdown(file, { signal: dialogSignal });
											if (dialogSignal.aborted) return;
											rawText = converted.markdown;
											sourceName = converted.name || file.name;
											notices = Array.isArray(converted.notices) ? [...converted.notices] : [];
										} catch (error) {
											if (!dialogSignal.aborted) {
												inlineErrorText = formatDocumentExtractionError(error);
											}
										} finally {
											readingFile = false;
											if (!dialogSignal.aborted) renderDialog();
										}
									},
									{ signal: rSignal },
								);

								const textArea = createEl("textarea", {
									className: "ep-textarea",
									attrs: {
										rows: "10",
										placeholder: "Illeszd be ide a tantárgyi tematikát, vagy tölts fel fent egy PDF/MD/TXT fájlt...",
									},
								});
								textArea.value = rawText;
								textArea.disabled = readingFile || extracting;
								textArea.addEventListener(
									"input",
									() => {
										rawText = textArea.value;
									},
									{ signal: rSignal },
								);

								const form = createEl("div", { className: "ep-form" });
								form.append(
									createEl(
										"label",
										{ className: "ep-field" },
										createEl("span", {
											text: readingFile
												? "Fájl feldolgozása folyamatban..."
												: sourceName
													? `Forrásfájl: ${sourceName}`
													: "Tematika fájl (.pdf, .md, .txt)",
										}),
										fileInput,
									),
									createEl("label", { className: "ep-field" }, createEl("span", { text: "Tematika szövege" }), textArea),
								);
								root.appendChild(form);

								const footer = createEl("div", { className: "ep-dialog-footer" });
								const cancelSlot = createEl("span");
								const extractSlot = createEl("span");
								footer.append(cancelSlot, extractSlot);
								root.appendChild(footer);

								ctx.ui.mountButton(
									cancelSlot,
									{ label: "Mégse", variant: "ghost", onClick: () => dialogHandle.dispose() },
									{ signal: rSignal },
								);
								ctx.ui.mountButton(
									extractSlot,
									{
										label: extracting ? "Kinyerés AI-val..." : "Kinyerés AI-val",
										icon: STATIC_SPARKLES_SVG,
										variant: "default",
										disabled: extracting || readingFile,
										onClick: async () => {
											if (extracting || readingFile) return;
											inlineErrorText = null;
											extracting = true;
											renderDialog();
											try {
												const res = await ctx.call<ExtractSyllabusTopicsResult>("extract-syllabus-topics", {
													courseId: course.id,
													rawText,
													...(sourceName ? { sourceName } : {}),
												});
												if (dialogSignal.aborted) return;
												modelUsed = res.modelUsed;
												if (res.warnings.length > 0) {
													notices = [...notices, ...res.warnings];
												}
												previewRows = res.topics.map((t) => ({
													id: nextRowId++,
													selected: !existingTitles.has(t.title.trim().toLowerCase()),
													title: t.title,
													notes: t.notes,
												}));
											} catch (error) {
												if (!dialogSignal.aborted) {
													inlineErrorText = formatErrorMessage(error);
												}
											} finally {
												extracting = false;
												if (!dialogSignal.aborted) renderDialog();
											}
										},
									},
									{ signal: rSignal },
								);
							} else {
								// Kötelező szerkeszthető előnézet mentés előtt
								const selectedCount = previewRows.filter((r) => r.selected && r.title.trim().length > 0).length;
								const metaRow = createEl("div", { className: "ep-preview-meta" });
								const metaSpan = createEl("span", {
									className: "ep-muted ep-small",
									text: `Kinyerve: ${previewRows.length} tétel${modelUsed ? ` · modell: ${modelUsed}` : ""} · kijelölve: ${selectedCount} db`,
								});
								metaRow.appendChild(metaSpan);
								let saveBtnHandle: ReturnType<typeof ctx.ui.mountButton> | null = null;
								const syncSelectionUi = (): void => {
									const rows = previewRows ?? [];
									const count = rows.filter((r) => r.selected && r.title.trim().length > 0).length;
									metaSpan.textContent = `Kinyerve: ${rows.length} tétel${modelUsed ? ` · modell: ${modelUsed}` : ""} · kijelölve: ${count} db`;
									saveBtnHandle?.update({
										label: saving ? "Mentés..." : `Kiválasztottak mentése (${count})`,
										disabled: saving || count === 0,
									});
								};
								const addRowSlot = createEl("span");
								metaRow.appendChild(addRowSlot);
								ctx.ui.mountButton(
									addRowSlot,
									{
										label: "+ Sor hozzáadása",
										variant: "outline",
										size: "xs",
										disabled: saving,
										onClick: () => {
											previewRows = [...(previewRows ?? []), { id: nextRowId++, selected: true, title: "", notes: "" }];
											renderDialog();
										},
									},
									{ signal: rSignal },
								);
								root.appendChild(metaRow);

								const listEl = createEl("div", { className: "ep-preview-list" });
								for (const row of previewRows) {
									const isDup = existingTitles.has(row.title.trim().toLowerCase());
									const rowEl = createEl("div", { className: "ep-preview-row" });

									const cb = createEl("input", { attrs: { type: "checkbox" } });
									cb.checked = row.selected;
									cb.disabled = saving;
									cb.addEventListener(
										"change",
										() => {
											row.selected = cb.checked;
											renderDialog();
										},
										{ signal: rSignal },
									);

									const fields = createEl("div", { className: "ep-preview-fields" });
									const titleLine = createEl("div", { className: "ep-preview-title-line" });
									const titleInput = createEl("input", {
										className: "ep-input ep-input-sm",
										attrs: { type: "text", maxlength: "300", placeholder: "Tétel címe" },
									});
									titleInput.value = row.title;
									titleInput.disabled = saving;
									titleInput.addEventListener(
										"input",
										() => {
											row.title = titleInput.value;
											syncSelectionUi();
										},
										{ signal: rSignal },
									);
									titleLine.appendChild(titleInput);

									if (isDup) {
										const dupBadge = createEl("span");
										ctx.ui.mountBadge(dupBadge, { text: "Már létezik", color: "var(--lh-warning)" }, { signal: rSignal });
										titleLine.appendChild(dupBadge);
									}

									const notesInput = createEl("input", {
										className: "ep-input ep-input-sm ep-muted",
										attrs: {
											type: "text",
											maxlength: String(MAX_TOPIC_NOTES_LEN),
											placeholder: "Rövid jegyzet / alpontok (opcionális)",
										},
									});
									notesInput.value = row.notes;
									notesInput.disabled = saving;
									notesInput.addEventListener(
										"input",
										() => {
											row.notes = notesInput.value;
										},
										{ signal: rSignal },
									);

									fields.append(titleLine, notesInput);

									const removeBtn = createEl("button", {
										className: "ep-icon-btn-plain",
										text: "×",
										title: "Sor eltávolítása",
										attrs: { type: "button", "aria-label": "Sor eltávolítása" },
									});
									removeBtn.disabled = saving;
									removeBtn.addEventListener(
										"click",
										() => {
											previewRows = (previewRows ?? []).filter((r) => r.id !== row.id);
											renderDialog();
										},
										{ signal: rSignal },
									);

									rowEl.append(cb, fields, removeBtn);
									listEl.appendChild(rowEl);
								}
								root.appendChild(listEl);

								const footer = createEl("div", { className: "ep-dialog-footer" });
								const backSlot = createEl("span");
								const cancelSlot = createEl("span");
								const saveSlot = createEl("span");
								footer.append(backSlot, cancelSlot, saveSlot);
								root.appendChild(footer);

								ctx.ui.mountButton(
									backSlot,
									{
										label: "Vissza a forráshoz",
										variant: "outline",
										disabled: saving,
										onClick: () => {
											previewRows = null;
											inlineErrorText = null;
											renderDialog();
										},
									},
									{ signal: rSignal },
								);
								ctx.ui.mountButton(
									cancelSlot,
									{ label: "Mégse", variant: "ghost", onClick: () => dialogHandle.dispose() },
									{ signal: rSignal },
								);
								saveBtnHandle = ctx.ui.mountButton(
									saveSlot,
									{
										label: saving ? "Mentés..." : `Kiválasztottak mentése (${selectedCount})`,
										variant: "default",
										disabled: saving || selectedCount === 0,
										onClick: async () => {
											if (saving || !previewRows) return;
											const items = previewRows
												.filter((r) => r.selected && r.title.trim().length > 0)
												.map((r) => ({ title: r.title.trim(), notes: r.notes.trim() }));
											if (items.length === 0) {
												inlineErrorText = "Jelölj ki legalább egy nem üres tételt.";
												renderDialog();
												return;
											}
											saving = true;
											inlineErrorText = null;
											requestSeq += 1;
											renderDialog();
											try {
												const next = await ctx.call<PlannerSnapshot>("bulk-add-topics-structured", {
													courseId: course.id,
													items,
												});
												if (!mountSignal.aborted) {
													adoptSnapshot(next);
													showInfo(`${items.length} tétel sikeresen hozzáadva.`);
												}
												dialogHandle.dispose();
											} catch (error) {
												if (!dialogSignal.aborted) {
													inlineErrorText = formatErrorMessage(error);
													saving = false;
													renderDialog();
												}
											}
										},
									},
									{ signal: rSignal },
								);
							}
						} else {
							// Klasszikus soronkénti gyors beillesztés (0 AI)
							root.appendChild(
								createEl("p", {
									className: "ep-muted ep-small",
									text: "Illeszd be soronként a tételeket (AI hívás nélkül). Az üres sorok kihagyásra kerülnek.",
								}),
							);
							const textarea = createEl("textarea", {
								className: "ep-textarea",
								attrs: {
									rows: "11",
									placeholder: "1. Vektorterek és lineáris leképezések\n2. Sajátértékek és sajátvektorok\n...",
								},
							});
							textarea.value = manualText;
							const counter = createEl("div", {
								className: "ep-muted ep-small",
								text: `${(() => {
									try {
										return parseBulkTopicLines(manualText).length;
									} catch {
										return 0;
									}
								})()} tétel felismerve`,
							});
							textarea.addEventListener(
								"input",
								() => {
									manualText = textarea.value;
									try {
										const parsed = parseBulkTopicLines(manualText);
										counter.textContent = `${parsed.length} tétel felismerve`;
										inlineErrorText = null;
									} catch (error) {
										counter.textContent = formatErrorMessage(error);
									}
								},
								{ signal: rSignal },
							);
							root.append(textarea, counter);

							const footer = createEl("div", { className: "ep-dialog-footer" });
							const cancelSlot = createEl("span");
							const submitSlot = createEl("span");
							footer.append(cancelSlot, submitSlot);
							root.appendChild(footer);

							ctx.ui.mountButton(
								cancelSlot,
								{ label: "Mégse", variant: "ghost", onClick: () => dialogHandle.dispose() },
								{ signal: rSignal },
							);
							ctx.ui.mountButton(
								submitSlot,
								{
									label: saving ? "Mentés..." : "Tételek hozzáadása",
									variant: "default",
									disabled: saving,
									onClick: async () => {
										if (saving) return;
										inlineErrorText = null;
										saving = true;
										requestSeq += 1;
										renderDialog();
										try {
											const next = await ctx.call<PlannerSnapshot>("bulk-add-topics", {
												courseId: course.id,
												text: manualText,
											});
											if (!mountSignal.aborted) {
												adoptSnapshot(next);
												showInfo("Tételsor sikeresen hozzáadva.");
											}
											dialogHandle.dispose();
										} catch (error) {
											if (!dialogSignal.aborted) {
												inlineErrorText = formatErrorMessage(error);
												saving = false;
												renderDialog();
											}
										}
									},
								},
								{ signal: rSignal },
							);
						}

						dialogContainer.replaceChildren(root);
					};

					dialogSignal.addEventListener(
						"abort",
						() => {
							tabRenderAbort?.abort();
							tabRenderAbort = null;
						},
						{ once: true },
					);
					renderDialog();
				},
			},
			{ signal: mountSignal },
		);
	}

	function openTopicDialog(course: Course, editing: Topic | null): void {
		if (mountSignal.aborted || !snapshot) return;
		const currentSnapshot = snapshot;
		const title = editing ? "Tétel szerkesztése" : `Új tétel — ${course.name}`;
		const dialogHandle = ctx.ui.openDialog(
			{
				title,
				content: (dialogContainer, dialogSignal) => {
					const root = createEl("div", { className: "ep-dialog ep-dialog-topic" });

					// Fixed Header + Two-Tab Bar
					const headerEl = createEl("div", { className: "ep-dialog-header" });
					headerEl.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));
					root.appendChild(headerEl);

					const selectedSessions = new Set<string>(editing?.linkedSessionIds ?? []);
					let selectedNodeIds: string[] = [...(editing?.linkedNodeIds ?? [])];
					let initialLinkedOrder: string[] = [...(editing?.linkedSessionIds ?? [])];
					let activeDialogTab: "basics" | "links" = "basics";

					const tabBar = createEl("div", {
						className: "ep-dialog-tabs",
						attrs: { role: "tablist", "aria-label": "Tétel szekciók" },
					});
					const tabBasicsBtn = createEl("button", {
						className: "ep-dialog-tab ep-dialog-tab-active",
						text: "Alapok és jegyzetek",
						attrs: {
							type: "button",
							role: "tab",
							id: "ep-topic-tab-basics",
							"aria-selected": "true",
							"aria-controls": "ep-topic-panel-basics",
						},
					});
					const formatLinksTabLabel = (): string => `Kapcsolatok (${selectedSessions.size + selectedNodeIds.length})`;
					const tabLinksBtn = createEl("button", {
						className: "ep-dialog-tab",
						text: formatLinksTabLabel(),
						attrs: {
							type: "button",
							role: "tab",
							id: "ep-topic-tab-links",
							"aria-selected": "false",
							"aria-controls": "ep-topic-panel-links",
						},
					});
					tabBar.append(tabBasicsBtn, tabLinksBtn);
					root.appendChild(tabBar);

					const inlineError = createEl("div", { className: "ep-inline-error" });
					inlineError.hidden = true;
					root.appendChild(inlineError);

					// Scrollable Body holding sibling tabpanels (toggled via .hidden ONLY!)
					const bodyEl = createEl("div", { className: "ep-dialog-body" });

					// --- TAB 1: Alapok és jegyzetek ---
					const panelBasics = createEl("div", {
						className: "ep-dialog-tabpanel ep-topic-basics-panel",
						attrs: {
							role: "tabpanel",
							id: "ep-topic-panel-basics",
							"aria-labelledby": "ep-topic-tab-basics",
						},
					});

					const titleInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "text", maxlength: "300", placeholder: "Tétel címe" },
					});
					titleInput.value = editing?.title ?? "";

					const statusSelect = createEl("select", { className: "ep-select" });
					for (const st of TOPIC_STATUSES) {
						const opt = createEl("option", { text: TOPIC_STATUS_META[st].label, attrs: { value: st } });
						if (st === (editing?.status ?? "not_started")) opt.selected = true;
						statusSelect.appendChild(opt);
					}
					statusSelect.value = editing?.status ?? "not_started";

					const primaryRow = createEl("div", { className: "ep-topic-primary-row" });
					primaryRow.append(
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Tétel címe" }), titleInput),
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Státusz" }), statusSelect),
					);
					panelBasics.appendChild(primaryRow);

					const confWidget = createConfidenceRadioWidget({
						value: editing?.confidence ?? 1,
						legend: "Magabiztosság",
						signal: dialogSignal,
					});
					panelBasics.appendChild(confWidget.root);

					// Spacious Jegyzetek with inline right char counter
					const notesField = createEl("div", { className: "ep-field ep-notes-field" });
					const notesHead = createEl("div", { className: "ep-notes-head" });
					const notesLabel = createEl("label", {
						className: "ep-notes-label",
						text: "Jegyzetek",
						attrs: { for: "ep-topic-notes-textarea" },
					});
					const notesCounterWrap = createEl("div", { className: "ep-notes-counter-wrap" });
					const notesBudgetPill = createEl("span", {
						className: "ep-notes-soft-pill ep-small ep-muted",
						text: ">8k prompt-keret",
						title: `A teljes jegyzet megmarad; a ${formatCharCount(LAUNCH_TOPIC_NOTES_BUDGET)} karakter feletti részt az AI lekéri.`,
					});
					const notesCounter = createEl("span", {
						className: "ep-notes-counter ep-small ep-tabular",
						attrs: { "data-ep-notes-counter": "true", "data-level": "quiet" },
					});
					notesCounterWrap.append(notesBudgetPill, notesCounter);
					notesHead.append(notesLabel, notesCounterWrap);

					const notesInput = createEl("textarea", {
						className: "ep-textarea ep-notes-textarea",
						attrs: {
							id: "ep-topic-notes-textarea",
							rows: "10",
							maxlength: String(MAX_TOPIC_NOTES_LEN),
							placeholder: "Kulcspontok, buktatók, saját jegyzet...",
						},
					});
					notesInput.value = editing?.notes ?? "";

					const syncNotesCounter = (): void => {
						const len = notesInput.value.length;
						const ratio = len / MAX_TOPIC_NOTES_LEN;
						const level = ratio >= 0.95 ? "critical" : ratio >= 0.8 ? "high" : "quiet";
						notesCounter.setAttribute("data-level", level);
						notesCounter.textContent = `${formatCharCount(len)} / ${formatCharCount(MAX_TOPIC_NOTES_LEN)}`;
						notesBudgetPill.hidden = len <= LAUNCH_TOPIC_NOTES_BUDGET;
					};
					syncNotesCounter();
					notesInput.addEventListener("input", syncNotesCounter, { signal: dialogSignal });

					notesField.append(notesHead, notesInput);
					panelBasics.appendChild(notesField);

					// Collapsible Mandatory Minimum & Deepening Extras <details> (collapsed unless populated)
					const initialMandatoryMin = editing?.mandatoryMinimum ?? "";
					const initialDeepeningExtras = editing?.deepeningExtras ?? "";
					const depthDetails = createEl("details", {
						className: "ep-depth-details",
						attrs: { "data-ep-topic-depth-details": "true" },
					});
					depthDetails.open = Boolean(initialMandatoryMin.trim() || initialDeepeningExtras.trim());
					depthDetails.appendChild(
						createEl("summary", {
							className: "ep-depth-summary ep-small ep-muted",
							text: "Kötelező vizsgaminimum és mélyítés (opcionális)",
						}),
					);
					const depthFields = createEl("div", { className: "ep-depth-fields" });

					const minField = createEl("div", { className: "ep-field" });
					const minHead = createEl("div", { className: "ep-notes-head" });
					minHead.appendChild(
						createEl("label", {
							className: "ep-small",
							text: "Kötelező vizsgaminimum",
							attrs: { for: "ep-topic-mandatory-min-textarea" },
						}),
					);
					const minCounter = createEl("span", {
						className: "ep-notes-counter ep-small ep-tabular",
						attrs: { "data-level": "quiet" },
					});
					minHead.appendChild(minCounter);
					const mandatoryMinInput = createEl("textarea", {
						className: "ep-textarea ep-depth-textarea",
						attrs: {
							id: "ep-topic-mandatory-min-textarea",
							rows: "3",
							maxlength: String(MAX_TOPIC_MANDATORY_MINIMUM_LEN),
							placeholder: "Beugró tények, képletek, kritikus vizsgakövetelmények...",
							"data-ep-mandatory-minimum": "true",
						},
					});
					mandatoryMinInput.value = initialMandatoryMin;
					const syncMinCounter = (): void => {
						const len = mandatoryMinInput.value.length;
						const ratio = len / MAX_TOPIC_MANDATORY_MINIMUM_LEN;
						minCounter.setAttribute("data-level", ratio >= 0.95 ? "critical" : ratio >= 0.8 ? "high" : "quiet");
						minCounter.textContent = `${formatCharCount(len)} / ${formatCharCount(MAX_TOPIC_MANDATORY_MINIMUM_LEN)}`;
					};
					syncMinCounter();
					mandatoryMinInput.addEventListener("input", syncMinCounter, { signal: dialogSignal });
					minField.append(minHead, mandatoryMinInput);

					const extrasField = createEl("div", { className: "ep-field" });
					const extrasHead = createEl("div", { className: "ep-notes-head" });
					extrasHead.appendChild(
						createEl("label", {
							className: "ep-small",
							text: "Mélyítés / extra anyagok",
							attrs: { for: "ep-topic-deepening-extras-textarea" },
						}),
					);
					const extrasCounter = createEl("span", {
						className: "ep-notes-counter ep-small ep-tabular",
						attrs: { "data-level": "quiet" },
					});
					extrasHead.appendChild(extrasCounter);
					const deepeningExtrasInput = createEl("textarea", {
						className: "ep-textarea ep-depth-textarea",
						attrs: {
							id: "ep-topic-deepening-extras-textarea",
							rows: "3",
							maxlength: String(MAX_TOPIC_DEEPENING_EXTRAS_LEN),
							placeholder: "Opcionális részletek, ritkább kivételek, mélyítő összefüggések...",
							"data-ep-deepening-extras": "true",
						},
					});
					deepeningExtrasInput.value = initialDeepeningExtras;
					const syncExtrasCounter = (): void => {
						const len = deepeningExtrasInput.value.length;
						const ratio = len / MAX_TOPIC_DEEPENING_EXTRAS_LEN;
						extrasCounter.setAttribute("data-level", ratio >= 0.95 ? "critical" : ratio >= 0.8 ? "high" : "quiet");
						extrasCounter.textContent = `${formatCharCount(len)} / ${formatCharCount(MAX_TOPIC_DEEPENING_EXTRAS_LEN)}`;
					};
					syncExtrasCounter();
					deepeningExtrasInput.addEventListener("input", syncExtrasCounter, { signal: dialogSignal });
					extrasField.append(extrasHead, deepeningExtrasInput);

					depthFields.append(minField, extrasField);
					depthDetails.appendChild(depthFields);
					panelBasics.appendChild(depthDetails);

					// Collapsed Utoljára átnézve <details>
					const reviewedInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "date" },
					});
					reviewedInput.value = editing?.lastReviewedAt ?? "";

					const reviewDetails = createEl("details", { className: "ep-review-date-details" });
					reviewDetails.open = false;
					const formatReviewSummary = (): string => {
						const val = reviewedInput.value.trim();
						return `Utoljára átnézve · ${val ? formatShortHuDate(val) : "Nincs megadva"}`;
					};
					const reviewSummary = createEl("summary", {
						className: "ep-review-date-summary ep-small ep-muted",
						text: formatReviewSummary(),
					});
					const reviewControls = createEl("div", { className: "ep-review-date-controls" });
					const clearDateBtn = createEl("button", {
						className: "ep-btn-inline-ghost ep-small",
						text: "Dátum törlése",
						attrs: { type: "button" },
					});
					const syncReviewSummary = (): void => {
						reviewSummary.textContent = formatReviewSummary();
						clearDateBtn.disabled = !reviewedInput.value.trim();
					};
					reviewedInput.addEventListener("change", syncReviewSummary, { signal: dialogSignal });
					clearDateBtn.addEventListener(
						"click",
						() => {
							reviewedInput.value = "";
							syncReviewSummary();
						},
						{ signal: dialogSignal },
					);
					syncReviewSummary();
					reviewControls.append(reviewedInput, clearDateBtn);
					reviewDetails.append(reviewSummary, reviewControls);
					panelBasics.appendChild(reviewDetails);

					// --- TAB 2: Kapcsolatok (N) ---
					const panelLinks = createEl("div", {
						className: "ep-dialog-tabpanel ep-topic-links-panel",
						attrs: {
							role: "tabpanel",
							id: "ep-topic-panel-links",
							"aria-labelledby": "ep-topic-tab-links",
						},
					});
					panelLinks.hidden = true;

					const sessionSearchInput = createEl("input", {
						className: "ep-input ep-session-search-input",
						attrs: {
							type: "search",
							placeholder: "Keresés session cím vagy azonosító szerint...",
							"data-ep-session-search": "true",
							"aria-label": "Sessionök keresése",
						},
					});
					const sessionsContainer = createEl("div", { className: "ep-session-groups" });
					let otherCoursesUserOpen = false;
					let sessionListAbort: AbortController | null = null;
					dialogSignal.addEventListener(
						"abort",
						() => {
							sessionListAbort?.abort();
							sessionListAbort = null;
						},
						{ once: true },
					);

					const syncLinksTabBadge = (): void => {
						tabLinksBtn.textContent = formatLinksTabLabel();
					};

					const renderSessionRow = (
						session: AvailableSessionSummary,
						listSignal: AbortSignal,
					): HTMLLabelElement => {
						const cb = createEl("input", { attrs: { type: "checkbox" } });
						cb.checked = selectedSessions.has(session.id);
						cb.addEventListener(
							"change",
							() => {
								if (cb.checked) selectedSessions.add(session.id);
								else selectedSessions.delete(session.id);
								syncLinksTabBadge();
							},
							{ signal: listSignal },
						);
						const kindLabel = session.kind === "practice" ? "gyakorlás" : "tanítás";
						return createEl(
							"label",
							{ className: "ep-check-row ep-session-pick-row" },
							cb,
							createEl("span", { className: "ep-session-pick-title", text: session.title }),
							createEl("span", { className: "ep-muted ep-small", text: kindLabel }),
						);
					};

					const renderSessionGroups = (): void => {
						sessionListAbort?.abort();
						sessionListAbort = new AbortController();
						const listSignal = sessionListAbort.signal;

						const grouped = groupAndFilterTopicSessions({
							sessions: currentSnapshot.availableSessions,
							linkedSessionIds: selectedSessions,
							initialLinkedOrder,
							currentCourse: course,
							courses: currentSnapshot.state.courses,
							topics: currentSnapshot.state.topics,
							courseMockSessions: Object.values(currentSnapshot.state.courseMockSessions ?? {}),
							query: sessionSearchInput.value,
						});

						const blocks: HTMLElement[] = [];

						// 1. Kapcsolt sessionök (including missing/deleted IDs)
						if (grouped.linked.length > 0 || grouped.missingIds.length > 0) {
							const linkedSec = createEl("div", { className: "ep-session-group" });
							linkedSec.appendChild(
								createEl("div", {
									className: "ep-session-group-title ep-small ep-muted",
									text: `Kapcsolt sessionök (${grouped.linked.length + grouped.missingIds.length})`,
								}),
							);
							for (const s of grouped.linked) {
								linkedSec.appendChild(renderSessionRow(s, listSignal));
							}
							for (const missingId of grouped.missingIds) {
								const tail = missingId.length > 8 ? `…${missingId.slice(-8)}` : missingId;
								const missingRow = createEl("div", { className: "ep-missing-session-row ep-small" });
								missingRow.appendChild(
									createEl("span", {
										className: "ep-muted",
										text: `Nem elérhető session · Azonosító: ${tail}`,
										title: missingId,
									}),
								);
								const rmBtn = createEl("button", {
									className: "ep-btn-inline-ghost ep-small",
									text: "Kapcsolat eltávolítása",
									attrs: { type: "button" },
								});
								rmBtn.addEventListener(
									"click",
									() => {
										selectedSessions.delete(missingId);
										initialLinkedOrder = initialLinkedOrder.filter((id) => id !== missingId);
										syncLinksTabBadge();
										renderSessionGroups();
									},
									{ signal: listSignal },
								);
								missingRow.appendChild(rmBtn);
								linkedSec.appendChild(missingRow);
							}
							blocks.push(linkedSec);
						}

						// 2. Aktuális tantárgy
						if (grouped.currentCourse.length > 0) {
							const currSec = createEl("div", { className: "ep-session-group" });
							currSec.appendChild(
								createEl("div", {
									className: "ep-session-group-title ep-small ep-muted",
									text: `Aktuális tantárgy (${course.name})`,
								}),
							);
							for (const s of grouped.currentCourse) {
								currSec.appendChild(renderSessionRow(s, listSignal));
							}
							blocks.push(currSec);
						}

						// 3. Más tantárgyak (collapsed by default; auto-opened during search)
						if (grouped.otherCourses.length > 0) {
							const otherDetails = createEl("details", { className: "ep-session-others-details" });
							otherDetails.open = grouped.hasQuery ? true : otherCoursesUserOpen;
							otherDetails.addEventListener(
								"toggle",
								() => {
									if (!grouped.hasQuery) {
										otherCoursesUserOpen = otherDetails.open;
									}
								},
								{ signal: listSignal },
							);
							otherDetails.appendChild(
								createEl("summary", {
									className: "ep-session-others-summary ep-small ep-muted",
									text: `Más tantárgyak (${grouped.otherCourses.length})`,
								}),
							);
							const otherList = createEl("div", { className: "ep-session-group" });
							for (const s of grouped.otherCourses) {
								otherList.appendChild(renderSessionRow(s, listSignal));
							}
							otherDetails.appendChild(otherList);
							blocks.push(otherDetails);
						}

						if (blocks.length === 0) {
							blocks.push(
								createEl("div", {
									className: "ep-muted ep-small ep-session-empty",
									text: grouped.hasQuery
										? "Nincs a keresésnek megfelelő session."
										: "Még nincs mentett LearnHarness session.",
								}),
							);
						}

						sessionsContainer.replaceChildren(...blocks);
					};

					sessionSearchInput.addEventListener(
						"input",
						() => {
							if (!sessionSearchInput.value.trim()) {
								initialLinkedOrder = [...selectedSessions];
							}
							renderSessionGroups();
						},
						{ signal: dialogSignal },
					);
					renderSessionGroups();

					// Lazy KnowledgePicker — mounts ONLY on first activation of Tab 2!
					let knowledgePickerMounted = false;
					const knowledgePickerHost = createEl("div", { className: "ep-knowledge-picker-host" });
					const ensureKnowledgePickerMounted = (): void => {
						if (knowledgePickerMounted || dialogSignal.aborted) return;
						knowledgePickerMounted = true;
						const knowledgeHandle = ctx.ui.mountKnowledgePicker(
							knowledgePickerHost,
							{
								value: selectedNodeIds,
								onChange: (nextIds) => {
									selectedNodeIds = [...nextIds];
									knowledgeHandle.update({ value: selectedNodeIds });
									syncLinksTabBadge();
								},
							},
							{ signal: dialogSignal },
						);
					};

					panelLinks.append(
						createEl(
							"div",
							{ className: "ep-field" },
							createEl("span", { text: "Kapcsolt LearnHarness sessionök" }),
							sessionSearchInput,
							sessionsContainer,
						),
						createEl(
							"div",
							{ className: "ep-field" },
							createEl("span", { text: "Kapcsolt tudásgráf fogalmak" }),
							knowledgePickerHost,
						),
					);

					bodyEl.append(panelBasics, panelLinks);
					root.appendChild(bodyEl);

					const switchDialogTab = (nextTab: "basics" | "links"): void => {
						if (activeDialogTab === nextTab) return;
						activeDialogTab = nextTab;
						const isBasics = nextTab === "basics";
						panelBasics.hidden = !isBasics;
						panelLinks.hidden = isBasics;
						tabBasicsBtn.classList.toggle("ep-dialog-tab-active", isBasics);
						tabLinksBtn.classList.toggle("ep-dialog-tab-active", !isBasics);
						tabBasicsBtn.setAttribute("aria-selected", String(isBasics));
						tabLinksBtn.setAttribute("aria-selected", String(!isBasics));
						if (!isBasics) {
							initialLinkedOrder = [...selectedSessions];
							renderSessionGroups();
							ensureKnowledgePickerMounted();
						}
					};

					tabBasicsBtn.addEventListener("click", () => switchDialogTab("basics"), { signal: dialogSignal });
					tabLinksBtn.addEventListener("click", () => switchDialogTab("links"), { signal: dialogSignal });
					tabBar.addEventListener(
						"keydown",
						(ev) => {
							const key = (ev as KeyboardEvent).key;
							if (key === "ArrowRight" || key === "ArrowLeft") {
								ev.preventDefault();
								const next = activeDialogTab === "basics" ? "links" : "basics";
								switchDialogTab(next);
								(next === "basics" ? tabBasicsBtn : tabLinksBtn).focus();
							}
						},
						{ signal: dialogSignal },
					);

					const initialTitle = editing?.title ?? "";
					const initialStatus = editing?.status ?? "not_started";
					const initialConf = editing?.confidence ?? 1;
					const initialNotes = editing?.notes ?? "";
					const initialReviewed = editing?.lastReviewedAt ?? "";
					const initialSessionsSorted = [...(editing?.linkedSessionIds ?? [])].sort().join("\0");
					const initialNodesSorted = [...(editing?.linkedNodeIds ?? [])].sort().join("\0");

					const isDirty = (): boolean =>
						titleInput.value !== initialTitle ||
						statusSelect.value !== initialStatus ||
						confWidget.getValue() !== initialConf ||
						notesInput.value !== initialNotes ||
						mandatoryMinInput.value !== initialMandatoryMin ||
						deepeningExtrasInput.value !== initialDeepeningExtras ||
						reviewedInput.value !== initialReviewed ||
						[...selectedSessions].sort().join("\0") !== initialSessionsSorted ||
						[...selectedNodeIds].sort().join("\0") !== initialNodesSorted;

					const footer = createEl("div", { className: "ep-dialog-footer" });
					const footerMain = createEl("div", { className: "ep-dialog-footer-main" });
					const cancelSlot = createEl("span");
					const saveSlot = createEl("span");
					footerMain.append(cancelSlot, saveSlot);
					footer.appendChild(footerMain);
					root.appendChild(footer);
					dialogContainer.appendChild(root);

					let saving = false;
					const doSave = async (): Promise<void> => {
						if (saving) return;
						inlineError.hidden = true;
						saving = true;
						saveBtn.update({ disabled: true });
						requestSeq += 1;
						try {
							const next = await ctx.call<PlannerSnapshot>("save-topic", {
								...(editing ? { id: editing.id } : {}),
								courseId: course.id,
								title: titleInput.value,
								status: statusSelect.value as TopicStatus,
								confidence: confWidget.getValue(),
								notes: notesInput.value,
								mandatoryMinimum: mandatoryMinInput.value,
								deepeningExtras: deepeningExtrasInput.value,
								lastReviewedAt: reviewedInput.value ? reviewedInput.value : null,
								linkedSessionIds: [...selectedSessions],
								linkedNodeIds: selectedNodeIds,
							});
							if (!mountSignal.aborted) adoptSnapshot(next);
							dialogHandle.dispose();
						} catch (error) {
							inlineError.textContent = formatErrorMessage(error);
							inlineError.hidden = false;
							saving = false;
							saveBtn.update({ disabled: false });
						}
					};

					const closeGuard = attachDialogCloseGuard({
						ctx,
						dialogContainer,
						dialogRoot: root,
						footerEl: footer,
						dialogSignal,
						isDirty,
						onClose: () => dialogHandle.dispose(),
						onSave: doSave,
					});

					ctx.ui.mountButton(
						cancelSlot,
						{ label: "Mégse", variant: "ghost", onClick: () => closeGuard.requestClose() },
						{ signal: dialogSignal },
					);

					const saveBtn = ctx.ui.mountButton(
						saveSlot,
						{
							label: editing ? "Mentés" : "Hozzáadás",
							variant: "default",
							onClick: () => {
								void doSave();
							},
						},
						{ signal: dialogSignal },
					);

					titleInput.focus();
				},
			},
			{ signal: mountSignal },
		);
	}

	function openConfirmDeleteDialog(label: string, description: string, onConfirm: () => Promise<void>): void {
		if (mountSignal.aborted) return;
		const dialogHandle = ctx.ui.openDialog(
			{
				title: label,
				content: (dialogContainer, dialogSignal) => {
					const root = createEl("div", { className: "ep-dialog" });
					root.appendChild(createEl("h2", { className: "ep-dialog-title", text: label }));
					root.appendChild(createEl("p", { className: "ep-muted", text: description }));

					const footer = createEl("div", { className: "ep-dialog-footer" });
					const cancelSlot = createEl("span");
					const delSlot = createEl("span");
					footer.append(cancelSlot, delSlot);
					root.appendChild(footer);
					dialogContainer.appendChild(root);

					let deleting = false;
					const cancelBtn = ctx.ui.mountButton(
						cancelSlot,
						{
							label: "Mégse",
							variant: "ghost",
							onClick: () => {
								if (deleting) return;
								dialogHandle.dispose();
							},
						},
						{ signal: dialogSignal },
					);
					const delBtn = ctx.ui.mountButton(
						delSlot,
						{
							label: "Törlés",
							variant: "destructive",
							onClick: async () => {
								if (deleting || dialogSignal.aborted) return;
								deleting = true;
								delBtn.update({ label: "Törlés...", disabled: true });
								cancelBtn.update({ disabled: true });
								try {
									await onConfirm();
								} finally {
									deleting = false;
									dialogHandle.dispose();
								}
							},
						},
						{ signal: dialogSignal },
					);
				},
			},
			{ signal: mountSignal },
		);
	}

	async function openExportDialog(): Promise<void> {
		if (mountSignal.aborted) return;
		try {
			const result = await ctx.call<ExportBackupResult>("export-backup", {});
			if (mountSignal.aborted) return;

			const dialogHandle = ctx.ui.openDialog(
				{
					title: "Biztonsági mentés (Export)",
					content: (dialogContainer, dialogSignal) => {
						const root = createEl("div", { className: "ep-dialog ep-dialog-wide" });
						root.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Biztonsági mentés (Export)" }));
						root.appendChild(
							createEl("p", {
								className: "ep-muted",
								text: `${result.backup.courses.length} tantárgy, ${result.backup.topics.length} tétel. Mentsd el JSON fájlként vagy másold vágólapra.`,
							}),
						);

						const textarea = createEl("textarea", {
							className: "ep-textarea ep-mono",
							attrs: { readonly: "true", rows: "12" },
						});
						textarea.value = result.json;
						root.appendChild(textarea);

						const footer = createEl("div", { className: "ep-dialog-footer" });
						const copySlot = createEl("span");
						const downloadSlot = createEl("span");
						const closeSlot = createEl("span");
						footer.append(copySlot, downloadSlot, closeSlot);
						root.appendChild(footer);
						dialogContainer.appendChild(root);

						ctx.ui.mountButton(
							copySlot,
							{
								label: "JSON másolása",
								icon: STATIC_COPY_SVG,
								variant: "secondary",
								onClick: async () => {
									const mode = await copyTextWithDialogFallback(
										ctx,
										"Backup JSON másolása",
										result.json,
										dialogSignal,
									);
									if (mode === "copied") showInfo("Backup JSON a vágólapra másolva.");
								},
							},
							{ signal: dialogSignal },
						);

						ctx.ui.mountButton(
							downloadSlot,
							{
								label: "Letöltés (.json)",
								icon: STATIC_EXPORT_SVG,
								variant: "default",
								onClick: () => {
									const blob = new Blob([result.json], { type: "application/json;charset=utf-8" });
									const url = URL.createObjectURL(blob);
									const link = document.createElement("a");
									link.href = url;
									link.download = `exam-planner-backup-${localTodayIso()}.json`;
									link.click();
									setTimeout(() => URL.revokeObjectURL(url), 1000);
								},
							},
							{ signal: dialogSignal },
						);

						ctx.ui.mountButton(
							closeSlot,
							{ label: "Bezárás", variant: "ghost", onClick: () => dialogHandle.dispose() },
							{ signal: dialogSignal },
						);
					},
				},
				{ signal: mountSignal },
			);
		} catch (error) {
			setError(error);
		}
	}

	function openImportDialog(): void {
		if (mountSignal.aborted) return;
		const dialogHandle = ctx.ui.openDialog(
			{
				title: "Biztonsági mentés importálása",
				content: (dialogContainer, dialogSignal) => {
					const root = createEl("div", { className: "ep-dialog ep-dialog-wide" });
					root.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Biztonsági mentés importálása" }));
					root.appendChild(
						createEl("p", {
							className: "ep-muted",
							text: `Válassz egy exportált .json fájlt vagy illeszd be a tartalmát. Max. ${Math.round(MAX_BACKUP_BYTES / (1024 * 1024))} MiB, 100 tantárgy, 5000 tétel.`,
						}),
					);

					const inlineError = createEl("div", { className: "ep-inline-error" });
					inlineError.hidden = true;
					root.appendChild(inlineError);

					const modeSelect = createEl("select", { className: "ep-select" });
					modeSelect.append(
						createEl("option", { text: "Összefésülés (merge — meglévők megtartása)", attrs: { value: "merge" } }),
						createEl("option", { text: "Teljes csere (replace — jelenlegi adatok felülírása)", attrs: { value: "replace" } }),
					);

					const fileInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "file", accept: ".json,application/json" },
					});
					const textarea = createEl("textarea", {
						className: "ep-textarea ep-mono",
						attrs: { rows: "10", placeholder: '{"format":"learnharness-exam-planner-backup","version":2,...}' },
					});

					fileInput.addEventListener(
						"change",
						async () => {
							const file = fileInput.files?.[0];
							if (!file) return;
							try {
								textarea.value = await file.text();
								inlineError.hidden = true;
							} catch (error) {
								inlineError.textContent = formatErrorMessage(error);
								inlineError.hidden = false;
							}
						},
						{ signal: dialogSignal },
					);

					const form = createEl("div", { className: "ep-form" });
					form.append(
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Import mód" }), modeSelect),
						createEl("label", { className: "ep-field" }, createEl("span", { text: "JSON fájl kiválasztása" }), fileInput),
						createEl("label", { className: "ep-field" }, createEl("span", { text: "vagy JSON tartalom" }), textarea),
					);
					root.appendChild(form);

					const footer = createEl("div", { className: "ep-dialog-footer" });
					const cancelSlot = createEl("span");
					const importSlot = createEl("span");
					footer.append(cancelSlot, importSlot);
					root.appendChild(footer);
					dialogContainer.appendChild(root);

					ctx.ui.mountButton(
						cancelSlot,
						{ label: "Mégse", variant: "ghost", onClick: () => dialogHandle.dispose() },
						{ signal: dialogSignal },
					);

					let importing = false;
					const importBtn = ctx.ui.mountButton(
						importSlot,
						{
							label: "Importálás",
							icon: STATIC_IMPORT_SVG,
							variant: "default",
							onClick: async () => {
								if (importing) return;
								inlineError.hidden = true;
								importing = true;
								importBtn.update({ disabled: true });
								requestSeq += 1;
								try {
									const next = await ctx.call<ImportBackupResult>("import-backup", {
										mode: modeSelect.value as "merge" | "replace",
										rawJson: textarea.value,
									});
									if (!mountSignal.aborted) {
										adoptSnapshot(next);
									}
									const overflowBanner = renderBudgetOverflowBanner({
										overBudgetTopics: next.overBudgetTopics,
										overBudgetCourses: next.overBudgetCourses,
									});
									if (overflowBanner && !dialogSignal.aborted) {
										const summaryCard = createEl("div", { className: "ep-bundle-summary" });
										summaryCard.appendChild(
											createEl("strong", { text: "Biztonsági mentés sikeresen importálva!" }),
										);
										const closeFooter = createEl("div", { className: "ep-dialog-footer" });
										const closeSlot = createEl("span");
										closeFooter.appendChild(closeSlot);
										root.replaceChildren(
											createEl("h2", { className: "ep-dialog-title", text: "Biztonsági mentés importálása" }),
											summaryCard,
											overflowBanner,
											closeFooter,
										);
										ctx.ui.mountButton(
											closeSlot,
											{ label: "Bezárás", variant: "default", onClick: () => dialogHandle.dispose() },
											{ signal: dialogSignal },
										);
									} else {
										if (!mountSignal.aborted) {
											showInfo("Biztonsági mentés sikeresen importálva.");
										}
										dialogHandle.dispose();
									}
								} catch (error) {
									inlineError.textContent = formatErrorMessage(error);
									inlineError.hidden = false;
									importing = false;
									importBtn.update({ disabled: false });
								}
							},
						},
						{ signal: dialogSignal },
					);
				},
			},
			{ signal: mountSignal },
		);
	}

	function openPathConfigDialog(sp: SyncedLearningPath): void {
		if (mountSignal.aborted) return;
		const title = `Vizsgadátum és puffer — ${sp.title}`;
		const dialogHandle = ctx.ui.openDialog(
			{
				title,
				content: (dialogContainer, dialogSignal) => {
					const root = createEl("div", { className: "ep-dialog" });
					root.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));
					root.appendChild(
						createEl("p", {
							className: "ep-muted ep-small",
							text: "A vizsgadátum és a puffernap automatikusan öröklődik a Learning Path összes csomópontjára a napi gyakorlási rangsorhoz.",
						}),
					);

					const inlineError = createEl("div", { className: "ep-inline-error" });
					inlineError.hidden = true;
					root.appendChild(inlineError);

					const dateInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "date" },
					});
					dateInput.value = sp.config.examDate ?? "";

					const bufferInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "number", min: "0", max: "365", step: "1" },
					});
					bufferInput.value = String(sp.config.bufferDays ?? DEFAULT_BUFFER_DAYS);

					const initialPathTarget = sp.config.dailyTarget ?? DEFAULT_DAILY_TARGET;
					const autoPathTargetCheck = createEl("input", { attrs: { type: "checkbox" } });
					autoPathTargetCheck.checked = initialPathTarget === 0;

					const targetInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "number", min: "1", max: "100", step: "1" },
					});
					targetInput.value = String(initialPathTarget > 0 ? initialPathTarget : 3);
					targetInput.disabled = autoPathTargetCheck.checked;
					autoPathTargetCheck.addEventListener(
						"change",
						() => {
							targetInput.disabled = autoPathTargetCheck.checked;
						},
						{ signal: dialogSignal },
					);

					const hiddenCheckbox = createEl("input", { attrs: { type: "checkbox" } });
					hiddenCheckbox.checked = sp.config.hidden;

					const form = createEl("div", { className: "ep-form" });
					form.appendChild(
						createEl(
							"label",
							{ className: "ep-field" },
							createEl("span", { text: "Vizsga dátuma (üres = vizsga nélküli folyamatos gyakorlás)" }),
							dateInput,
						),
					);
					const twoCol = createEl("div", { className: "ep-form-grid" });
					twoCol.append(
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Ismétlési puffer (nap)" }), bufferInput),
						createEl(
							"div",
							{ className: "ep-field" },
							createEl("span", { text: "Napi tételcél" }),
							createEl(
								"label",
								{ className: "ep-check-row ep-small" },
								autoPathTargetCheck,
								createEl("span", { text: "Automatikus (0 — GPS)" }),
							),
							targetInput,
						),
					);
					form.appendChild(twoCol);
					form.appendChild(
						createEl(
							"label",
							{ className: "ep-check-row" },
							hiddenCheckbox,
							createEl("span", { text: "Elrejtés a Vizsgatervezőből (a Learning Path sértetlen marad)" }),
						),
					);
					root.appendChild(form);

					const footer = createEl("div", { className: "ep-dialog-footer" });
					const clearSlot = createEl("span");
					const cancelSlot = createEl("span");
					const saveSlot = createEl("span");
					footer.append(clearSlot, cancelSlot, saveSlot);
					root.appendChild(footer);
					dialogContainer.appendChild(root);

					if (sp.config.examDate) {
						ctx.ui.mountButton(
							clearSlot,
							{
								label: "Dátum törlése",
								variant: "outline",
								onClick: () => {
									dateInput.value = "";
								},
							},
							{ signal: dialogSignal },
						);
					}
					ctx.ui.mountButton(
						cancelSlot,
						{ label: "Mégse", variant: "ghost", onClick: () => dialogHandle.dispose() },
						{ signal: dialogSignal },
					);

					let saving = false;
					const saveBtn = ctx.ui.mountButton(
						saveSlot,
						{
							label: "Mentés",
							variant: "default",
							onClick: async () => {
								if (saving) return;
								inlineError.hidden = true;
								saving = true;
								saveBtn.update({ disabled: true });
								requestSeq += 1;
								try {
									const next = await ctx.call<PlannerSnapshot>("set-path-config", {
										pathId: sp.id,
										examDate: dateInput.value.trim() ? dateInput.value.trim() : null,
										bufferDays: Number.parseInt(bufferInput.value, 10),
										dailyTarget: autoPathTargetCheck.checked ? 0 : Number.parseInt(targetInput.value, 10),
										hidden: hiddenCheckbox.checked,
										...(sp.config.color ? { color: sp.config.color } : {}),
									});
									if (!mountSignal.aborted) {
										adoptSnapshot(next);
										showInfo(`Mentve: ${sp.title}`);
									}
									dialogHandle.dispose();
								} catch (error) {
									inlineError.textContent = formatErrorMessage(error);
									inlineError.hidden = false;
									saving = false;
									saveBtn.update({ disabled: false });
								}
							},
						},
						{ signal: dialogSignal },
					);
				},
			},
			{ signal: mountSignal },
		);
	}

	function renderTopicRow(
		course: Course,
		topic: Topic,
		snap: PlannerSnapshot,
		signal: AbortSignal,
		showCourseTag: boolean,
	): HTMLElement {
		const enrichment = snap.enrichmentsByTopic[topic.id];
		const metrics = snap.metricsByCourse[course.id];

		const card = createEl("div", { className: "ep-topic-card" });
		card.style.borderLeftColor = course.color;

		const topRow = createEl("div", { className: "ep-topic-top" });
		const titleCol = createEl("div", { className: "ep-topic-title-col" });

		if (showCourseTag) {
			const metaLine = createEl("div", { className: "ep-topic-course-line" });
			const dot = createEl("span", { className: "ep-color-dot" });
			dot.style.backgroundColor = course.color;
			metaLine.append(dot, createEl("span", { className: "ep-course-tag-name", text: course.name }));
			if (metrics) {
				const dayBadgeSlot = createEl("span");
				ctx.ui.mountBadge(
					dayBadgeSlot,
					{
						text: formatDaysUntilExam(metrics.daysUntilExam),
						color: PACE_STATUS_META[metrics.paceStatus].color,
					},
					{ signal },
				);
				metaLine.appendChild(dayBadgeSlot);
			}
			titleCol.appendChild(metaLine);
		}

		const titleLine = createEl("div", { className: "ep-hero-row-title-line" });
		titleLine.appendChild(createEl("div", { className: "ep-topic-title", text: topic.title }));
		const topicKey = `topic:${topic.id}`;
		const proj = snap.smartDashboard.projectionsByKey[topicKey];
		if (proj?.badge) {
			const badgeMeta = PRACTICE_BADGE_META[proj.badge];
			const bSlot = createEl("span");
			ctx.ui.mountBadge(bSlot, { text: badgeMeta.label, color: badgeMeta.color }, { signal });
			titleLine.appendChild(bSlot);
			if (proj.badge === "due_today" && proj.reasonTag) {
				titleLine.appendChild(
					createEl("span", { className: "ep-reason-pill", text: PRACTICE_REASON_LABELS[proj.reasonTag] }),
				);
			}
		}
		const evidenceBadge = describeTopicEvidenceBadge(topic, proj?.evidence);
		if (evidenceBadge) {
			titleLine.appendChild(
				createEl("span", {
					className: `ep-evidence-pill ep-evidence-${evidenceBadge.tone}`,
					text: evidenceBadge.label,
					title: evidenceBadge.tooltip,
				}),
			);
		}
		const topicFullPracticeCount = proj?.fullPracticeCount ?? proj?.evidence?.fullPracticeCount ?? 0;
		const topicColdCheckCount = proj?.coldCheckCount ?? proj?.evidence?.coldCheckCount ?? 0;
		if (topicFullPracticeCount === 0 && topicColdCheckCount > 0) {
			titleLine.appendChild(
				createEl("span", {
					className: "ep-evidence-pill ep-evidence-ok ep-cold-check-ok-pill",
					text: "Hideg próba OK",
					title: `Önálló Hideg Próba teljesítve (${topicColdCheckCount}×), teljes gyakorlás még nem volt.`,
					attrs: { "data-ep-cold-check-ok": "true" },
				}),
			);
		}
		if (topic.deepeningDeferred === true) {
			titleLine.appendChild(
				createEl("span", {
					className: "ep-evidence-pill ep-evidence-info ep-deepening-deferred-pill",
					text: "Mélyítés későbbre",
					title: "A kötelező vizsgaminimum teljesítve; az extra mélyítés későbbre halasztva.",
					attrs: { "data-ep-deepening-deferred": "true" },
				}),
			);
		}
		const live = enrichment?.live;
		const cardHealth = live?.cardHealth && live.cardHealth.totalCards > 0 ? live.cardHealth : null;
		if (cardHealth?.isWobbling === true) {
			titleLine.appendChild(
				createEl("span", {
					className: "ep-wobbling-pill",
					text: "Kártyán billeg",
					title: formatWobblingTooltip(cardHealth),
					attrs: { "data-ep-card-wobbling": "true" },
				}),
			);
		}
		const trimmedTopicNotesLen = topic.notes.trim().length;
		if (trimmedTopicNotesLen > LAUNCH_TOPIC_NOTES_BUDGET) {
			titleLine.appendChild(
				createEl("span", {
					className: "ep-budget-pill",
					text: ">8k kar.",
					title: `A tételjegyzet ${formatCharCount(trimmedTopicNotesLen)} karakter (indítási keret: ${formatCharCount(LAUNCH_TOPIC_NOTES_BUDGET)} kar.). A teljes jegyzet megmarad; a többit az AI az exam_planner_get_context eszközzel kéri le.`,
				}),
			);
		}
		titleCol.appendChild(titleLine);
		const notesMeta = formatTopicNotesPreview(topic.notes);
		if (notesMeta.inlinePreview) {
			const previewEl = createEl("div", { className: "ep-topic-notes-preview ep-rich-text" });
			mountRichText(previewEl, notesMeta.inlinePreview, ctx.ui.mountMarkdown, renderMdHandles, signal);
			titleCol.appendChild(previewEl);
		}
		topRow.appendChild(titleCol);

		// Gyors státusz + magabiztosság + prompt + menü
		const controls = createEl("div", { className: "ep-topic-controls" });

		const statusSelect = createEl("select", {
			className: "ep-select ep-select-compact",
			attrs: { "aria-label": `Státusz: ${topic.title}` },
		});
		for (const st of TOPIC_STATUSES) {
			const opt = createEl("option", { text: TOPIC_STATUS_META[st].label, attrs: { value: st } });
			if (st === topic.status) opt.selected = true;
			statusSelect.appendChild(opt);
		}
		statusSelect.addEventListener(
			"change",
			() => {
				void runMutation("save-topic", {
					id: topic.id,
					courseId: topic.courseId,
					title: topic.title,
					status: statusSelect.value as TopicStatus,
				});
			},
			{ signal },
		);
		controls.appendChild(statusSelect);

		const confPill = createConfidencePill({
			value: topic.confidence,
			signal,
			onSelect: (lvl) => {
				void runMutation("save-topic", {
					id: topic.id,
					courseId: topic.courseId,
					title: topic.title,
					confidence: lvl,
				});
			},
		});
		controls.appendChild(confPill);

		const isLaunching = launchingKeys.has(topicKey);

		const teachSlot = createEl("span");
		ctx.ui.mountButton(
			teachSlot,
			{
				label: isLaunching ? "Indítás..." : "Tanulás",
				icon: STATIC_PLAY_SVG,
				variant: "default",
				size: "xs",
				disabled: isLaunching,
				title: "Új LearnHarness tanulási munkamenet indítása ehhez a tételhez",
				onClick: () => handleLaunchSmart({ kind: "topic", topicId: topic.id }, "teach", topicKey),
			},
			{ signal },
		);
		controls.appendChild(teachSlot);

		const practiceSlot = createEl("span");
		ctx.ui.mountButton(
			practiceSlot,
			{
				label: "Gyakorlás",
				icon: STATIC_TARGET_SVG,
				variant: "secondary",
				size: "xs",
				disabled: isLaunching,
				title: "1-témás célzott gyakorlás indítása ehhez a tételhez",
				onClick: () => handleLaunchSmart({ kind: "topic", topicId: topic.id }, "practice", topicKey),
			},
			{ signal },
		);
		controls.appendChild(practiceSlot);

		const isTopicStudied =
			topic.status !== "not_started" ||
			(proj !== undefined && proj.lifecycle !== "unstarted");
		if (isTopicStudied) {
			const coldCheckSlot = createEl("span", { attrs: { "data-ep-topic-cold-check-btn": "true" } });
			ctx.ui.mountButton(
				coldCheckSlot,
				{
					label: "Hideg próba",
					variant: "outline",
					size: "xs",
					disabled: isLaunching,
					title: "Gyors (~8 perc) önálló Hideg Vizsgapróba indítása ehhez a tételhez",
					onClick: () => {
						void handleLaunchColdCheck(topic.id, topicKey);
					},
				},
				{ signal },
			);
			controls.appendChild(coldCheckSlot);
		}

		const menuAnchor = createEl("span");
		ctx.ui.mountButton(
			menuAnchor,
			{
				label: "Tétel műveletek",
				icon: STATIC_MORE_SVG,
				iconOnly: true,
				variant: "ghost",
				size: "icon-sm",
				onClick: () => {
					ctx.ui.openMenu(
						menuAnchor,
						{
							label: topic.title,
							items: [
								{
									key: "edit",
									label: "Szerkesztés és linkek",
									onSelect: () => openTopicDialog(course, topic),
								},
								{
									key: "prompt-teach",
									label: "Tanulási prompt másolása",
									onSelect: async () => {
										const prompt = buildStudyPrompt(course, topic, metrics);
										const res = await copyTextWithDialogFallback(
											ctx,
											`Tanulási prompt — ${topic.title}`,
											prompt,
											mountSignal,
										);
										if (res === "copied") showInfo("Tanulási prompt a vágólapra másolva.");
									},
								},
								{
									key: "prompt-practice",
									label: "Gyakorlási prompt másolása",
									onSelect: async () => {
										let prompt: string;
										try {
											const prepared = await ctx.call<PrepareSessionLaunchResult>("prepare-session-launch", {
												topicId: topic.id,
												kind: "practice",
											});
											prompt = prepared.prompt;
										} catch {
											prompt = buildPracticePrompt(course, topic, metrics);
										}
										if (mountSignal.aborted) return;
										const res = await copyTextWithDialogFallback(
											ctx,
											`Gyakorlási prompt — ${topic.title}`,
											prompt,
											mountSignal,
										);
										if (res === "copied") showInfo("Gyakorlási prompt a vágólapra másolva.");
									},
								},
								{
									key: "delete",
									label: "Tétel törlése",
									onSelect: () =>
										openConfirmDeleteDialog(
											"Tétel törlése",
											`Biztosan törlöd ezt a tételt: „${topic.title}”?`,
											async () => {
												await runMutation("delete-topic", { id: topic.id });
											},
										),
								},
							],
						},
						{ signal },
					);
				},
			},
			{ signal },
		);
		controls.appendChild(menuAnchor);

		topRow.appendChild(controls);
		card.appendChild(topRow);

		// Kompakt meta-sor (csak ha van valós kint maradó elem -> 0 üres szaggatott sáv; cardHealth kint marad!)
		const hasCompactMeta = Boolean(
			topic.lastReviewedAt ||
				live?.activeBusy ||
				(live && live.totalMessages > 0) ||
				(live && live.totalUniquePropositionCount > 0) ||
				cardHealth !== null ||
				live?.needsPracticeHint ||
				(live && live.pendingProposalCount > 0),
		);

		if (hasCompactMeta) {
			const linkRow = createEl("div", { className: "ep-links-row" });

			if (topic.lastReviewedAt) {
				linkRow.appendChild(
					createEl("span", { className: "ep-meta-pill", text: `Átnézve: ${topic.lastReviewedAt}` }),
				);
			}

			if (live?.activeBusy) {
				const busySlot = createEl("span");
				ctx.ui.mountBadge(busySlot, { text: "Aktív chat", color: "#3b82f6" }, { signal });
				linkRow.appendChild(busySlot);
			}
			if (live && live.totalMessages > 0) {
				linkRow.appendChild(
					createEl("span", { className: "ep-meta-pill", text: `${live.totalMessages} üzenet` }),
				);
			}
			if (live && live.totalUniquePropositionCount > 0) {
				linkRow.appendChild(
					createEl("span", {
						className: "ep-meta-pill",
						text: `${live.totalUniquePropositionCount} állítás`,
					}),
				);
			}
			if (cardHealth) {
				const pillClass =
					cardHealth.relearningCount > 0
						? "ep-meta-pill ep-card-health-pill ep-card-health-warn"
						: "ep-meta-pill ep-card-health-pill";
				linkRow.appendChild(
					createEl("span", {
						className: pillClass,
						text: formatTopicCardHealthText(cardHealth),
						title: `FSRS-6 kártyaállapot (csak olvasható): ${cardHealth.totalCards} aktív, ${cardHealth.strongCount} stabil, ${cardHealth.dueCount} esedékes, ${cardHealth.relearningCount} újratanulás, ${cardHealth.lapsedCount} felejtett, ma átnézve: ${cardHealth.reviewedTodayCount}`,
						attrs: { "data-ep-topic-card-health": "true" },
					}),
				);
			}
			if (live?.needsPracticeHint) {
				const hintSlot = createEl("span");
				ctx.ui.mountBadge(hintSlot, { text: "Gyakorlás javasolt", color: "var(--lh-warning)" }, { signal });
				linkRow.appendChild(hintSlot);
			}
			if (live && live.pendingProposalCount > 0) {
				const propSlot = createEl("span");
				ctx.ui.mountBadge(
					propSlot,
					{ text: `${live.pendingProposalCount} függő AI javaslat`, color: "var(--lh-warning)" },
					{ signal },
				);
				linkRow.appendChild(propSlot);
			}

			card.appendChild(linkRow);
		}

		// Progresszív <details> az `if (enrichment)` blokkon KÍVÜL (üres/új tétel sablon-jegyzete sem vész el!)
		const resolvedSessions = enrichment?.resolvedSessions ?? [];
		const resolvedNodes = enrichment?.resolvedNodes ?? [];
		const manualNodeIds = new Set(topic.linkedNodeIds);
		const uniqueDerivedNodes = (enrichment?.resolvedDerivedNodes ?? []).filter(
			(d) => !manualNodeIds.has(d.id),
		);
		const totalConceptCount = resolvedNodes.length + uniqueDerivedNodes.length;
		const topicClipCount = snap.studyClipsSummary?.countByTopic?.[topic.id] ?? 0;
		const hasTopicDetails = Boolean(
			notesMeta.hiddenNotes || resolvedSessions.length > 0 || totalConceptCount > 0 || topicClipCount > 0,
		);

		if (hasTopicDetails) {
			const summaryBits: string[] = [];
			if (topicClipCount > 0) {
				summaryBits.push(`Hasznos részek (${topicClipCount})`);
			}
			if (totalConceptCount > 0) {
				summaryBits.push(`Kapcsolt fogalmak (${totalConceptCount})`);
			}
			if (resolvedSessions.length > 0) {
				summaryBits.push(`${resolvedSessions.length} session`);
			}
			if (notesMeta.hiddenNotes) {
				summaryBits.push(summaryBits.length === 0 ? "Jegyzet megtekintése" : "jegyzet");
			}

			const details = createEl("details", {
				className: "ep-topic-details",
				attrs: { "data-ep-topic-details": "true" },
			});
			details.open = expandedTopicDetailIds.has(topic.id);
			details.addEventListener(
				"toggle",
				() => {
					if (details.open) {
						expandedTopicDetailIds.add(topic.id);
					} else {
						expandedTopicDetailIds.delete(topic.id);
					}
				},
				{ signal },
			);
			details.appendChild(
				createEl("summary", {
					className: "ep-topic-details-summary ep-small ep-muted",
					text: summaryBits.join(" · "),
				}),
			);

			const detailsBody = createEl("div", { className: "ep-topic-details-body" });
			if (topicClipCount > 0) {
				const clipsRow = createEl("div", { className: "ep-topic-details-chips" });
				const clipsBtn = createEl("button", {
					className: "ep-link-chip ep-topic-clips-btn",
					title: "Ugrás a tétel mentett hasznos részeihez",
					attrs: { type: "button", "data-ep-topic-clips-btn": "true" },
				});
				clipsBtn.appendChild(createBookmarkSvgElement(12));
				clipsBtn.appendChild(createEl("span", { text: `Hasznos részek (${topicClipCount})` }));
				clipsBtn.addEventListener(
					"click",
					() => {
						openTopicClips(course.id, topic.id);
					},
					{ signal },
				);
				clipsRow.appendChild(clipsBtn);
				detailsBody.appendChild(clipsRow);
			}
			if (notesMeta.hiddenNotes) {
				const notesFullEl = createEl("div", {
					className: "ep-topic-notes-full ep-small ep-rich-text",
				});
				mountRichText(notesFullEl, notesMeta.hiddenNotes, ctx.ui.mountMarkdown, renderMdHandles, signal);
				detailsBody.appendChild(notesFullEl);
			}

			if (resolvedSessions.length > 0) {
				const sessRow = createEl("div", { className: "ep-topic-details-chips" });
				for (const sess of resolvedSessions) {
					if (sess.missing) {
						const slot = createEl("span");
						ctx.ui.mountBadge(
							slot,
							{ text: `Törölt session (${sess.id.slice(0, 8)})`, color: "var(--lh-warning)" },
							{ signal },
						);
						sessRow.appendChild(slot);
					} else {
						const kindTag = sess.kind === "practice" ? "Gyakorlás" : "Tanulás";
						const btn = createEl("button", {
							className: "ep-link-chip",
							text: `${kindTag}: ${sess.title ?? sess.id}${sess.messageCount > 0 ? ` (${sess.messageCount})` : ""}`,
							title: "Megnyitás a LearnHarness-ben",
							attrs: { type: "button" },
						});
						btn.addEventListener("click", () => ctx.app.openSession(sess.id), { signal });
						sessRow.appendChild(btn);
					}
				}
				detailsBody.appendChild(sessRow);
			}

			if (totalConceptCount > 0) {
				const conceptRow = createEl("div", { className: "ep-topic-details-chips" });
				for (const node of resolvedNodes) {
					const slot = createEl("span");
					ctx.ui.mountBadge(
						slot,
						node.missing
							? { text: `Törölt fogalom (${node.id.slice(0, 8)})`, color: "var(--lh-warning)" }
							: { text: `Fogalom: ${node.name ?? node.id}`, color: "var(--lh-accent)" },
						{ signal },
					);
					conceptRow.appendChild(slot);
				}
				for (const derived of uniqueDerivedNodes) {
					const slot = createEl("span");
					ctx.ui.mountBadge(
						slot,
						{ text: `Sessionből: ${derived.name ?? derived.id}` },
						{ signal },
					);
					conceptRow.appendChild(slot);
				}
				detailsBody.appendChild(conceptRow);
			}

			details.appendChild(detailsBody);
			card.appendChild(details);
		}

		return card;
	}

	function openTopicClips(courseId: string, topicId: string): void {
		activeTab = "courses";
		selected = { kind: "course", id: courseId };
		courseSubTab = "clips";
		clipsViewState.focusedTopicId = topicId;
		clipsViewState.weakOnly = false;
		clipsViewState.search = "";
		render();
	}

	function renderContainerSubTabs(
		topicCount: number,
		questionCount: number,
		signal: AbortSignal,
		opts: { includeClips?: boolean; clipCount?: number } = {},
	): HTMLElement {
		const bar = createEl("div", { className: "ep-subtabs", attrs: { role: "tablist" } });
		const defs: Array<{ id: CourseSubTab; label: string }> = [{ id: "topics", label: `Tételek (${topicCount})` }];
		if (opts.includeClips) {
			defs.push({ id: "clips", label: `Hasznos részek (${opts.clipCount ?? 0})` });
		}
		defs.push({ id: "questions", label: `Vizsgakérdések (${questionCount})` });
		for (const def of defs) {
			const btn = createEl("button", {
				className: `ep-subtab${courseSubTab === def.id ? " ep-subtab-active" : ""}`,
				text: def.label,
				attrs: {
					type: "button",
					role: "tab",
					"aria-selected": String(courseSubTab === def.id),
					"data-ep-subtab": def.id,
				},
			});
			btn.addEventListener(
				"click",
				() => {
					courseSubTab = def.id;
					render();
				},
				{ signal },
			);
			bar.appendChild(btn);
		}
		return bar;
	}

	function renderPathDetail(sp: SyncedLearningPath, snap: PlannerSnapshot, signal: AbortSignal): HTMLElement {
		if (courseSubTab === "clips") {
			courseSubTab = "topics";
		}
		const detail = createEl("div", { className: "ep-course-detail" });
		const detailHeader = createEl("div", { className: "ep-detail-header" });
		const titleBlock = createEl("div");
		const titleRow = createEl("div", { className: "ep-hero-row-title-line" });
		titleRow.appendChild(createEl("h2", { className: "ep-detail-title", text: sp.title }));
		titleRow.appendChild(createEl("span", { className: "ep-source-tag", text: "Learning Path" }));
		titleBlock.appendChild(titleRow);

		const subParts: string[] = [`${sp.secureNodes}/${sp.totalNodes} biztos`];
		if (sp.config.examDate && sp.daysUntilExam !== null) {
			subParts.push(`Vizsga: ${sp.config.examDate} (${formatDaysUntilExam(sp.daysUntilExam)})`);
			subParts.push(`Puffer: ${sp.config.bufferDays} nap`);
			if (sp.dailyTeachQuota > 0) subParts.push(`Új anyag kvóta: ${sp.dailyTeachQuota}/nap`);
		} else {
			subParts.push("Nincs vizsgadátum beállítva");
		}
		titleBlock.appendChild(createEl("div", { className: "ep-muted ep-small", text: subParts.join(" · ") }));
		if (sp.goal) {
			titleBlock.appendChild(createEl("div", { className: "ep-muted ep-small", text: sp.goal }));
		}
		detailHeader.appendChild(titleBlock);

		const actionSlot = createEl("span");
		ctx.ui.mountButton(
			actionSlot,
			{
				label: sp.config.examDate ? "Vizsgadátum szerkesztése" : "Vizsgadátum beállítása",
				variant: "secondary",
				size: "sm",
				onClick: () => openPathConfigDialog(sp),
			},
			{ signal },
		);
		detailHeader.appendChild(actionSlot);
		detail.appendChild(detailHeader);

		const pathQCount = snap.questionBankSummary?.questionCountByContainer?.[sp.id] ?? 0;
		detail.appendChild(renderContainerSubTabs(sp.totalNodes, pathQCount, signal));

		if (courseSubTab === "questions") {
			const pathTargets = sp.modules.flatMap((m) =>
				m.nodes.map((n) => ({ targetKey: `lp:${sp.id}:${n.id}`, title: n.title })),
			);
			detail.appendChild(mountOrUpdateQuestionBank("path", sp.id, sp.title, pathTargets, pathQCount));
			return detail;
		}

		const color = sp.config.color ?? COURSE_COLOR_PALETTE[0]!;
		if (sp.modules.length === 0) {
			detail.appendChild(
				createEl("div", { className: "ep-empty-inline ep-muted", text: "Ez a Learning Path még nem tartalmaz csomópontokat." }),
			);
			return detail;
		}

		for (const mod of sp.modules) {
			const modBox = createEl("div", { className: "ep-path-module" });
			modBox.appendChild(createEl("h3", { className: "ep-path-module-title", text: mod.title }));
			const list = createEl("div", { className: "ep-topic-list" });
			for (const node of mod.nodes) {
				const nodeKey = `lp:${sp.id}:${node.id}`;
				const proj = snap.smartDashboard.projectionsByKey[nodeKey];
				const tooltip = proj
					? proj.reps > 0
						? `S=${proj.stability.toFixed(1)}n · D=${proj.difficulty.toFixed(1)}${proj.rToday !== null ? ` · R(ma)=${Math.round(proj.rToday * 100)}%` : ""}${proj.rExamSkip !== null ? ` · R(vizsga)=${Math.round(proj.rExamSkip * 100)}%` : ""}`
						: "Még nincs FSRS gyakorlási előzmény"
					: "";

				const card = createEl("div", { className: "ep-topic-card", title: tooltip });
				card.style.borderLeftColor = color;
				const topRow = createEl("div", { className: "ep-topic-top" });
				const titleCol = createEl("div", { className: "ep-topic-title-col" });
				const titleLine = createEl("div", { className: "ep-hero-row-title-line" });
				titleLine.appendChild(createEl("span", { className: "ep-topic-title", text: node.title }));

				if (proj?.badge) {
					const badgeMeta = PRACTICE_BADGE_META[proj.badge];
					const bSlot = createEl("span", { title: tooltip });
					ctx.ui.mountBadge(bSlot, { text: badgeMeta.label, color: badgeMeta.color }, { signal });
					titleLine.appendChild(bSlot);
					if (proj.badge === "due_today" && proj.reasonTag) {
						titleLine.appendChild(
							createEl("span", {
								className: "ep-reason-pill",
								text: PRACTICE_REASON_LABELS[proj.reasonTag],
							}),
						);
					}
				} else {
					titleLine.appendChild(createEl("span", { className: "ep-muted ep-small", text: "Még nem kezdett" }));
				}
				titleCol.appendChild(titleLine);
				if (node.goal) {
					titleCol.appendChild(createEl("div", { className: "ep-topic-notes-preview", text: node.goal }));
				}
				topRow.appendChild(titleCol);

				const controls = createEl("div", { className: "ep-topic-controls" });
				const isLaunching = launchingKeys.has(nodeKey);
				const teachSlot = createEl("span");
				const pracSlot = createEl("span");
				controls.append(teachSlot, pracSlot);

				ctx.ui.mountButton(
					teachSlot,
					{
						label: isLaunching ? "Indítás..." : "Tanulás",
						icon: STATIC_PLAY_SVG,
						variant: proj?.lifecycle === "unstarted" ? "default" : "outline",
						size: "xs",
						disabled: isLaunching,
						onClick: () =>
							handleLaunchSmart({ kind: "path-node", pathId: sp.id, nodeId: node.id }, "teach", nodeKey),
					},
					{ signal },
				);
				ctx.ui.mountButton(
					pracSlot,
					{
						label: "Gyakorlás",
						icon: STATIC_TARGET_SVG,
						variant: proj?.dueToday ? "default" : "secondary",
						size: "xs",
						disabled: isLaunching,
						onClick: () =>
							handleLaunchSmart({ kind: "path-node", pathId: sp.id, nodeId: node.id }, "practice", nodeKey),
					},
					{ signal },
				);

				topRow.appendChild(controls);
				card.appendChild(topRow);
				list.appendChild(card);
			}
			modBox.appendChild(list);
			detail.appendChild(modBox);
		}

		return detail;
	}

	function renderCoursesTab(snap: PlannerSnapshot, signal: AbortSignal): HTMLElement {
		const wrapper = createEl("section", { className: "ep-section" });
		const visiblePaths = snap.smartDashboard.syncedPaths.filter((p) => !p.config.hidden);
		const hiddenPaths = snap.smartDashboard.syncedPaths.filter((p) => p.config.hidden);

		if (snap.state.courses.length === 0 && visiblePaths.length === 0 && hiddenPaths.length === 0) {
			return renderTodayView(ctx, snap, signal, {
				launchingKeys,
				onLaunchSmart: (t, k, key) => {
					void handleLaunchSmart(t, k, key);
				},
				onOpenNewCourse: () => openCourseDialog(null),
				onOpenCoursesTab: () => {
					activeTab = "courses";
					render();
				},
			});
		}

		// Régi renderExamTimelineStrip nyugdíjazva v4.0-ban (az Ütemterv fül váltotta ki, 0 duplikáció)
		const layout = createEl("div", { className: "ep-courses-layout" });
		const { active: activeCourses, expired: expiredCourses } = partitionAndSortCourses(
			snap.state.courses,
			snap.metricsByCourse,
		);
		const sidebar = createEl("div", { className: "ep-course-list" });

		const renderCourseSidebarCard = (course: Course): HTMLElement => {
			const metrics = snap.metricsByCourse[course.id];
			const isSelected = selected?.kind === "course" && selected.id === course.id;
			const card = createEl("div", {
				className: `ep-course-card${isSelected ? " ep-course-card-selected" : ""}`,
			});
			card.style.borderLeftColor = course.color;

			const cardHeader = createEl("div", { className: "ep-course-card-header" });
			const selectBtn = createEl("button", {
				className: "ep-course-select-btn",
				attrs: { type: "button" },
			});
			selectBtn.appendChild(createEl("div", { className: "ep-course-name", text: course.name }));
			selectBtn.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text: `Vizsga: ${course.examDate} • ${metrics ? formatDaysUntilExam(metrics.daysUntilExam) : ""}`,
				}),
			);
			selectBtn.addEventListener(
				"click",
				() => {
					if (selected?.kind !== "course" || selected.id !== course.id) {
						clipsViewState.focusedTopicId = null;
					}
					selected = { kind: "course", id: course.id };
					render();
				},
				{ signal },
			);
			cardHeader.appendChild(selectBtn);

			const cardActions = createEl("div", { className: "ep-course-card-actions" });
			cardActions.appendChild(
				createSprintToggleButton({
					courseId: course.id,
					courseName: course.name,
					isSprint: course.learningPace === "sprint",
					compact: true,
					signal,
					onToggle: handleToggleCourseSprint,
				}),
			);

			const isCourseSlipping = Boolean(
				snap.adaptiveRoadmap?.exams.some(
					(e) => e.containerId === course.id && e.marginDays !== null && e.marginDays < 0,
				),
			);

			const menuAnchor = createEl("span");
			ctx.ui.mountButton(
				menuAnchor,
				{
					label: `${course.name} műveletek`,
					icon: STATIC_MORE_SVG,
					iconOnly: true,
					variant: "ghost",
					size: "icon-sm",
					onClick: () => {
						const menuItems: Array<{ key: string; label: string; onSelect: () => void }> = [
							{
								key: "edit",
								label: "Tantárgy szerkesztése",
								onSelect: () => openCourseDialog(course),
							},
						];
						if (isCourseSlipping) {
							menuItems.push({
								key: "ai-strategist",
								label: "AI Stratéga",
								onSelect: () => {
									activeTab = "roadmap";
									roadmapSelectedId = course.id;
									render();
									void handleGenerateStrategy();
								},
							});
						}
						menuItems.push(
							{
								key: "bulk-ai",
								label: "Tematika import (AI / PDF)",
								onSelect: () => openSyllabusImportDialog(course, "ai"),
							},
							{
								key: "bulk-manual",
								label: "Soronkénti beillesztés (0 AI)",
								onSelect: () => openSyllabusImportDialog(course, "manual"),
							},
							{
								key: "export-bundle",
								label: "Vizsgacsomag export (.zip)",
								onSelect: () => openBundleExportDialog(course.id),
							},
							{
								key: "delete",
								label: "Tantárgy törlése",
								onSelect: () =>
									openConfirmDeleteDialog(
										"Tantárgy törlése",
										`Biztosan törlöd a(z) „${course.name}” tantárgyat és az összes hozzá tartozó tételt?`,
										async () => {
											await runMutation("delete-course", { id: course.id });
										},
									),
							},
						);
						ctx.ui.openMenu(
							menuAnchor,
							{
								label: course.name,
								items: menuItems,
							},
							{ signal },
						);
					},
				},
				{ signal },
			);
			cardActions.appendChild(menuAnchor);
			cardHeader.appendChild(cardActions);
			card.appendChild(cardHeader);

			if (metrics) {
				const badgeRow = createEl("div", { className: "ep-course-badges" });
				const paceSlot = createEl("span");
				ctx.ui.mountBadge(
					paceSlot,
					{
						text: PACE_STATUS_META[metrics.paceStatus].label,
						color: PACE_STATUS_META[metrics.paceStatus].color,
					},
					{ signal },
				);
				badgeRow.appendChild(paceSlot);

				badgeRow.appendChild(
					createEl("span", {
						className: "ep-muted ep-small",
						text: `${metrics.understoodTopics}/${metrics.totalTopics} kész`,
					}),
				);
				card.appendChild(badgeRow);

				const progressTrack = createEl("div", { className: "ep-progress-track" });
				const progressFill = createEl("div", { className: "ep-progress-fill" });
				progressFill.style.width = `${metrics.progressPct}%`;
				progressFill.style.backgroundColor = course.color;
				progressTrack.appendChild(progressFill);
				card.appendChild(progressTrack);
			}

			return card;
		};

		// 1. Aktív (+ dátum nélküli) manuális tantárgyak elöl
		for (const course of activeCourses) {
			sidebar.appendChild(renderCourseSidebarCard(course));
		}

		// 2. Szinkronizált Learning Path-ok (0 tárgy-duplikálás + 1-kattintásos Vizsgadátum beállítása!)
		const pathsToShow = showHiddenPaths ? snap.smartDashboard.syncedPaths : visiblePaths;
		for (const sp of pathsToShow) {
			const isSelected = selected?.kind === "path" && selected.id === sp.id;
			const color = sp.config.color ?? COURSE_COLOR_PALETTE[0]!;
			const card = createEl("div", {
				className: `ep-course-card${isSelected ? " ep-course-card-selected" : ""}${sp.config.hidden ? " ep-card-hidden" : ""}`,
			});
			card.style.borderLeftColor = color;

			const cardHeader = createEl("div", { className: "ep-course-card-header" });
			const selectBtn = createEl("button", {
				className: "ep-course-select-btn",
				attrs: { type: "button" },
			});
			const nameRow = createEl("div", { className: "ep-hero-row-title-line" });
			nameRow.append(
				createEl("span", { className: "ep-course-name", text: sp.title }),
				createEl("span", { className: "ep-source-tag", text: "Learning Path" }),
			);
			selectBtn.appendChild(nameRow);
			selectBtn.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text:
						sp.config.examDate && sp.daysUntilExam !== null
							? `Vizsga: ${sp.config.examDate} • ${formatDaysUntilExam(sp.daysUntilExam)}`
							: `${sp.secureNodes}/${sp.totalNodes} biztos · Vizsgadátum nincs beállítva`,
				}),
			);
			selectBtn.addEventListener(
				"click",
				() => {
					if (courseSubTab === "clips") courseSubTab = "topics";
					clipsViewState.focusedTopicId = null;
					selected = { kind: "path", id: sp.id };
					render();
				},
				{ signal },
			);
			cardHeader.appendChild(selectBtn);

			const menuAnchor = createEl("span");
			ctx.ui.mountButton(
				menuAnchor,
				{
					label: `${sp.title} műveletek`,
					icon: STATIC_MORE_SVG,
					iconOnly: true,
					variant: "ghost",
					size: "icon-sm",
					onClick: () => {
						ctx.ui.openMenu(
							menuAnchor,
							{
								label: sp.title,
								items: [
									{
										key: "config",
										label: "Vizsgadátum és puffer",
										onSelect: () => openPathConfigDialog(sp),
									},
									{
										key: "toggle-hidden",
										label: sp.config.hidden ? "Megjelenítés a tervezőben" : "Elrejtés",
										onSelect: async () => {
											await runMutation("set-path-config", {
												pathId: sp.id,
												hidden: !sp.config.hidden,
											});
										},
									},
								],
							},
							{ signal },
						);
					},
				},
				{ signal },
			);
			cardHeader.appendChild(menuAnchor);
			card.appendChild(cardHeader);

			const metaRow = createEl("div", { className: "ep-course-badges" });
			metaRow.appendChild(
				createEl("span", {
					className: "ep-muted ep-small",
					text: `${sp.secureNodes}/${sp.totalNodes} biztos${sp.dueNodes > 0 ? ` · ${sp.dueNodes} esedékes` : ""}`,
				}),
			);
			if (!sp.config.examDate && !sp.config.hidden) {
				const setDateSlot = createEl("span");
				ctx.ui.mountButton(
					setDateSlot,
					{
						label: "Vizsgadátum beállítása",
						variant: "outline",
						size: "xs",
						onClick: () => openPathConfigDialog(sp),
					},
					{ signal },
				);
				metaRow.appendChild(setDateSlot);
			}
			card.appendChild(metaRow);

			const pct = sp.totalNodes > 0 ? Math.round((sp.secureNodes / sp.totalNodes) * 100) : 0;
			const progressTrack = createEl("div", { className: "ep-progress-track" });
			const progressFill = createEl("div", { className: "ep-progress-fill" });
			progressFill.style.width = `${pct}%`;
			progressFill.style.backgroundColor = color;
			progressTrack.appendChild(progressFill);
			card.appendChild(progressTrack);

			sidebar.appendChild(card);
		}

		if (hiddenPaths.length > 0) {
			const toggleBtn = createEl("button", {
				className: "ep-link-chip ep-small",
				text: showHiddenPaths
					? "Rejtett Learning Path-ok elrejtése"
					: `Rejtett Learning Path-ok megjelenítése (${hiddenPaths.length})`,
				attrs: { type: "button" },
			});
			toggleBtn.addEventListener(
				"click",
				() => {
					showHiddenPaths = !showHiddenPaths;
					render();
				},
				{ signal },
			);
			sidebar.appendChild(toggleBtn);
		}

		// 3. Lejárt vizsgák külön összecsukható csoportban (állapot-megőrző <details>)
		if (expiredCourses.length > 0) {
			const selectedIsExpired =
				selected?.kind === "course" && expiredCourses.some((c) => c.id === selected!.id);
			const autoOpen = selectedIsExpired || (activeCourses.length === 0 && visiblePaths.length === 0);
			const expiredDetails = createEl("details", {
				className: "ep-expired-courses-group",
				attrs: { "data-ep-expired-courses": "true" },
			});
			const initialOpen = expiredCoursesExpanded !== null ? expiredCoursesExpanded : autoOpen;
			let syncedOpen = initialOpen;
			expiredDetails.open = initialOpen;
			expiredDetails.addEventListener(
				"toggle",
				() => {
					if (expiredDetails.open === syncedOpen) return;
					syncedOpen = expiredDetails.open;
					expiredCoursesExpanded = expiredDetails.open;
				},
				{ signal },
			);
			expiredDetails.appendChild(
				createEl("summary", {
					className: "ep-expired-courses-summary ep-small ep-muted",
					text: `Lejárt vizsgák (${expiredCourses.length})`,
				}),
			);
			const expiredList = createEl("div", { className: "ep-expired-courses-list" });
			for (const course of expiredCourses) {
				expiredList.appendChild(renderCourseSidebarCard(course));
			}
			expiredDetails.appendChild(expiredList);
			sidebar.appendChild(expiredDetails);
		}

		layout.appendChild(sidebar);

		// Jobb oldali részletpanel (kiválasztott manuális tantárgy VAGY szinkronizált Learning Path)
		const effectiveSelected = selected ?? pickDefaultSelection(snap);
		const selectedPath =
			effectiveSelected?.kind === "path"
				? snap.smartDashboard.syncedPaths.find((p) => p.id === effectiveSelected.id) ?? null
				: null;
		const selectedCourse =
			effectiveSelected?.kind === "course"
				? snap.state.courses.find((c) => c.id === effectiveSelected.id) ?? null
				: !selectedPath
					? activeCourses[0] ?? expiredCourses[0] ?? null
					: null;

		if (selectedPath) {
			layout.appendChild(renderPathDetail(selectedPath, snap, signal));
			wrapper.appendChild(layout);
			return wrapper;
		}

		if (!selectedCourse) {
			const fallbackPath = visiblePaths[0] ?? pathsToShow[0] ?? null;
			if (fallbackPath) {
				layout.appendChild(renderPathDetail(fallbackPath, snap, signal));
			}
			wrapper.appendChild(layout);
			return wrapper;
		}

		const selectedMetrics = snap.metricsByCourse[selectedCourse.id];
		const detail = createEl("div", { className: "ep-course-detail" });

		const detailHeader = createEl("div", { className: "ep-detail-header" });
		const titleBlock = createEl("div");
		const courseNotesLen = selectedCourse.courseNotes?.trim().length ?? 0;
		const hasCourseBudgetPill = courseNotesLen > LAUNCH_COURSE_NOTES_BUDGET;
		const headerTitleRow = createEl("div", { className: "ep-detail-heading-row" });
		headerTitleRow.appendChild(createEl("h2", { className: "ep-detail-title", text: selectedCourse.name }));
		headerTitleRow.appendChild(
			createSprintToggleButton({
				courseId: selectedCourse.id,
				courseName: selectedCourse.name,
				isSprint: selectedCourse.learningPace === "sprint",
				signal,
				onToggle: handleToggleCourseSprint,
			}),
		);
		if (selectedCourse.learningDepth) {
			headerTitleRow.appendChild(
				createEl("span", {
					className: "ep-profile-pill",
					text: LEARNING_DEPTH_LABELS_HU[selectedCourse.learningDepth],
					title: `Tantárgyi tanulási mélység: ${LEARNING_DEPTH_LABELS_HU[selectedCourse.learningDepth]}`,
				}),
			);
		}
		if (hasCourseBudgetPill) {
			headerTitleRow.appendChild(
				createEl("span", {
					className: "ep-budget-pill",
					text: "Irányelvek >4k",
					title: `A tantárgyi irányelvek ${formatCharCount(courseNotesLen)} karakteresek (indítási keret: ${formatCharCount(LAUNCH_COURSE_NOTES_BUDGET)} kar.). A teljes szöveg megmarad; a többit az AI az exam_planner_get_context eszközzel kéri le.`,
				}),
			);
		}
		titleBlock.appendChild(headerTitleRow);
		if (selectedMetrics) {
			const selectedLive = snap.liveSummaryByCourse[selectedCourse.id];
			const liveText =
				selectedLive && (selectedLive.linkedSessionCount > 0 || selectedLive.uniquePropositionCount > 0)
					? ` • Élő: ${selectedLive.studiedTopicsCount} tanult, ${selectedLive.practicedTopicsCount} gyakorolt, ${selectedLive.uniquePropositionCount} állítás`
					: "";
			const courseCardHealth =
				selectedLive?.cardHealth && selectedLive.cardHealth.totalCards > 0 ? selectedLive.cardHealth : null;
			titleBlock.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text: `Vizsga: ${selectedCourse.examDate} (${formatDaysUntilExam(selectedMetrics.daysUntilExam)}) • Puffer: ${selectedCourse.bufferDays} nap • Hatékony tanulási napok: ${selectedMetrics.effectiveStudyDays} • Napi kvóta: ${selectedMetrics.dailyQuota} tétel${liveText}`,
				}),
			);
			if (courseCardHealth) {
				titleBlock.appendChild(
					createEl("div", {
						className: "ep-course-card-health ep-small ep-muted",
						attrs: { "data-ep-course-card-health": "true" },
						text: formatCourseCardHealthSegment(courseCardHealth),
					}),
				);
			}
		}
		detailHeader.appendChild(titleBlock);

		const allTopicsOfCourse = snap.state.topics
			.filter((t) => t.courseId === selectedCourse.id)
			.sort((a, b) => a.order - b.order);
		const hasCourseTopics = allTopicsOfCourse.length > 0;

		const detailActions = createEl("div", { className: "ep-action-group" });
		const mockSlot = createEl("span", {
			title: hasCourseTopics
				? "Konfigurálható, többtémás Vizsga-főpróba indítása ehhez a tantárgyhoz"
				: "Adj hozzá legalább 1 tételt a Vizsga-főpróba indításához.",
		});
		const bulkSlot = createEl("span");
		const addTopicSlot = createEl("span");
		detailActions.append(mockSlot, bulkSlot, addTopicSlot);
		ctx.ui.mountButton(
			mockSlot,
			{
				label: "Vizsga-főpróba (Practice)",
				icon: STATIC_TARGET_SVG,
				variant: "secondary",
				size: "sm",
				disabled: !hasCourseTopics,
				onClick: () => handleOpenCourseMock(selectedCourse.id),
			},
			{ signal },
		);
		ctx.ui.mountButton(
			bulkSlot,
			{
				label: "Tematika import (AI / PDF)",
				icon: STATIC_SPARKLES_SVG,
				variant: "secondary",
				size: "sm",
				onClick: () => openSyllabusImportDialog(selectedCourse, "ai"),
			},
			{ signal },
		);
		ctx.ui.mountButton(
			addTopicSlot,
			{
				label: "Új tétel",
				icon: STATIC_PLUS_SVG,
				variant: "default",
				size: "sm",
				onClick: () => openTopicDialog(selectedCourse, null),
			},
			{ signal },
		);
		detailHeader.appendChild(detailActions);
		detail.appendChild(detailHeader);

		const courseQCount = snap.questionBankSummary?.questionCountByContainer?.[selectedCourse.id] ?? 0;

		// Kompakt Kanonikus Források szekció (.md / .pdf csatolás, PDF indexelés, törlés)
		// ARIA-tiszta testvér-rács: a `+ Forrás` <label> NEM <summary>/<details> leszármazottja!
		const courseSources = selectedCourse.sources ?? [];
		const isAttachingHere = attachingSourceCourseId === selectedCourse.id;
		const sourceFileInput = createEl("input", {
			className: "ep-sr-only",
			attrs: { type: "file", accept: ".md,.markdown,.pdf,text/markdown,application/pdf" },
		});
		sourceFileInput.disabled = isAttachingHere || indexingSourceId !== null;
		sourceFileInput.addEventListener(
			"change",
			() => {
				const f = sourceFileInput.files?.[0];
				sourceFileInput.value = "";
				if (f) void handleAttachSourceFile(selectedCourse, f);
			},
			{ signal },
		);
		const attachLabel = createEl(
			"label",
			{ className: "ep-file-picker-btn ep-sources-attach-btn" },
			sourceFileInput,
			createEl("span", { text: isAttachingHere ? "Feldolgozás..." : "+ Forrás (.md / .pdf)" }),
		);

		if (courseSources.length === 0) {
			const sourcesBox = createEl("section", { className: "ep-sources-card" });
			const sourcesHead = createEl("div", { className: "ep-sources-head" });
			sourcesHead.appendChild(
				createEl("div", {
					className: "ep-sources-title",
					text: "Források (0)",
				}),
			);
			sourcesHead.appendChild(attachLabel);
			sourcesBox.appendChild(sourcesHead);
			sourcesBox.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text: "Csatolj .md vagy .pdf tananyagot, hogy az ágens fejezet vagy oldal alapján tudjon pontosan olvasni belőle.",
				}),
			);
			detail.appendChild(sourcesBox);
		} else {
			const sourcesWrap = createEl("section", { className: "ep-sources-card ep-sources-collapsible-wrap" });
			const sourcesDetails = createEl("details", {
				className: "ep-sources-collapsible",
				attrs: { "data-ep-sources-collapsible": "true" },
			});
			const hasBusySourceHere =
				isAttachingHere || courseSources.some((src) => src.id === indexingSourceId);
			sourcesDetails.open = expandedSourcesCourseIds.has(selectedCourse.id) || hasBusySourceHere;
			sourcesDetails.addEventListener(
				"toggle",
				() => {
					if (sourcesDetails.open) {
						expandedSourcesCourseIds.add(selectedCourse.id);
					} else {
						expandedSourcesCourseIds.delete(selectedCourse.id);
					}
				},
				{ signal },
			);
			sourcesDetails.appendChild(
				createEl("summary", {
					className: "ep-sources-summary",
					text: formatSourcesSummaryText(courseSources),
				}),
			);

			const srcList = createEl("div", { className: "ep-sources-list" });
			for (const src of courseSources) {
				const row = createEl("div", { className: "ep-source-row" });
				const info = createEl("div", { className: "ep-source-info" });
				info.appendChild(createEl("span", { className: "ep-source-tag", text: src.kind.toUpperCase() }));
				info.appendChild(createEl("span", { className: "ep-small ep-source-name", text: src.title }));
				const metaParts: string[] = [];
				if (src.indexed) {
					metaParts.push(
						src.sectionCount !== undefined ? `${src.sectionCount} szakasz` : "Indexelt",
					);
					if (src.totalPages !== undefined) metaParts.push(`${src.totalPages} oldal`);
				} else {
					metaParts.push("Nincs indexelve");
				}
				info.appendChild(createEl("span", { className: "ep-muted ep-small", text: metaParts.join(" · ") }));
				row.appendChild(info);

				const rowActions = createEl("div", { className: "ep-action-group" });
				if (src.kind === "pdf" && !src.indexed) {
					const idxSlot = createEl("span");
					const isIdxBusy = indexingSourceId === src.id;
					ctx.ui.mountButton(
						idxSlot,
						{
							label: isIdxBusy ? "Indexelés..." : "Indexelés",
							variant: "secondary",
							size: "xs",
							disabled: isIdxBusy || indexingSourceId !== null,
							onClick: () => {
								void handleIndexUnindexedPdf(selectedCourse.id, src);
							},
						},
						{ signal },
					);
					rowActions.appendChild(idxSlot);
				}
				const delSlot = createEl("span");
				ctx.ui.mountButton(
					delSlot,
					{
						label: "Törlés",
						variant: "ghost",
						size: "xs",
						onClick: () =>
							openConfirmDeleteDialog(
								"Forrás törlése",
								`Biztosan törlöd ezt a forrást: „${src.title}”?`,
								async () => {
									const ok = await runMutation("delete-course-source", {
										courseId: selectedCourse.id,
										sourceId: src.id,
									});
									if (ok) {
										showInfo(`Forrás törölve: ${src.title}`);
									}
								},
							),
					},
					{ signal },
				);
				rowActions.appendChild(delSlot);
				row.appendChild(rowActions);
				srcList.appendChild(row);
			}
			sourcesDetails.appendChild(srcList);
			sourcesWrap.append(sourcesDetails, attachLabel);
			detail.appendChild(sourcesWrap);
		}

		const courseClipCount = snap.studyClipsSummary?.countByCourse?.[selectedCourse.id] ?? 0;
		detail.appendChild(
			renderContainerSubTabs(allTopicsOfCourse.length, courseQCount, signal, {
				includeClips: true,
				clipCount: courseClipCount,
			}),
		);

		if (courseSubTab === "clips") {
			detail.appendChild(mountOrUpdateStudyClips(selectedCourse, snap));
			layout.appendChild(detail);
			wrapper.appendChild(layout);
			return wrapper;
		}

		if (courseSubTab === "questions") {
			const courseTargets = allTopicsOfCourse.map((t) => ({
				targetKey: `topic:${t.id}`,
				title: t.title,
			}));
			detail.appendChild(
				mountOrUpdateQuestionBank("course", selectedCourse.id, selectedCourse.name, courseTargets, courseQCount),
			);
			layout.appendChild(detail);
			wrapper.appendChild(layout);
			return wrapper;
		}

		// Szűrő sáv
		const filterBar = createEl("div", { className: "ep-filter-bar" });
		const searchInput = createEl("input", {
			className: "ep-input",
			attrs: { type: "search", placeholder: "Keresés a tételek között...", "data-ep-search": "true" },
		});
		searchInput.value = topicSearch;
		searchInput.addEventListener(
			"input",
			() => {
				topicSearch = searchInput.value;
				render();
			},
			{ signal },
		);

		const statusFilter = createEl("select", { className: "ep-select ep-filter-select" });
		statusFilter.appendChild(createEl("option", { text: "Összes státusz", attrs: { value: "all" } }));
		for (const st of TOPIC_STATUSES) {
			const opt = createEl("option", { text: TOPIC_STATUS_META[st].label, attrs: { value: st } });
			if (st === topicStatusFilter) opt.selected = true;
			statusFilter.appendChild(opt);
		}
		statusFilter.addEventListener(
			"change",
			() => {
				topicStatusFilter = statusFilter.value as "all" | TopicStatus;
				render();
			},
			{ signal },
		);
		filterBar.append(searchInput, statusFilter);
		detail.appendChild(filterBar);

		const needle = topicSearch.trim().toLowerCase();
		const courseTopics = snap.state.topics
			.filter((t) => t.courseId === selectedCourse.id)
			.filter((t) => (topicStatusFilter === "all" ? true : t.status === topicStatusFilter))
			.filter((t) =>
				needle ? t.title.toLowerCase().includes(needle) || t.notes.toLowerCase().includes(needle) : true,
			)
			.sort((a, b) => a.order - b.order);

		if (courseTopics.length === 0) {
			detail.appendChild(
				createEl("div", {
					className: "ep-empty-inline ep-muted",
					text:
						snap.state.topics.some((t) => t.courseId === selectedCourse.id)
							? "Nincs a szűrésnek megfelelő tétel."
							: "Ehhez a tantárgyhoz még nincs felvett tétel. Használd a „Tematika import” vagy az „Új tétel” gombot!",
				}),
			);
		} else {
			const list = createEl("div", { className: "ep-topic-list" });
			for (const topic of courseTopics) {
				list.appendChild(renderTopicRow(selectedCourse, topic, snap, signal, false));
			}
			detail.appendChild(list);
		}

		layout.appendChild(detail);
		wrapper.appendChild(layout);
		return wrapper;
	}

	function render(): void {
		if (mountSignal.aborted) return;

		const activeEl = typeof document !== "undefined" ? document.activeElement : null;
		let restoreSearchSelection: { start: number | null; end: number | null } | null = null;
		if (
			activeEl &&
			typeof HTMLInputElement !== "undefined" &&
			activeEl instanceof HTMLInputElement &&
			activeEl.dataset.epSearch === "true"
		) {
			restoreSearchSelection = { start: activeEl.selectionStart, end: activeEl.selectionEnd };
		}
		let restoreSubTabFocus: { el: HTMLElement; start: number | null; end: number | null } | null = null;
		if (
			activeEl &&
			mountedSubTab &&
			typeof mountedSubTab.controller.element.contains === "function" &&
			mountedSubTab.controller.element.contains(activeEl as Node) &&
			typeof (activeEl as HTMLElement).focus === "function"
		) {
			const inputLike = activeEl as HTMLInputElement;
			restoreSubTabFocus = {
				el: activeEl as HTMLElement,
				start: typeof inputLike.selectionStart === "number" ? inputLike.selectionStart : null,
				end: typeof inputLike.selectionEnd === "number" ? inputLike.selectionEnd : null,
			};
		}

		renderedSubTabKey = null;

		// Per-render child AbortController: replaceChildren() előtt minden előző widget/listener megszakítása!
		disposeWidgetHandles(renderMdHandles);
		renderAbort?.abort();
		renderAbort = new AbortController();
		const signal = renderAbort.signal;

		container.replaceChildren();

		const root = createEl("div", { className: "ep-root" });

		// Egységes 60px fejléc: cím + inline fülek + (+ Tárgy outline + ⋮ menü), 0 globális subtitle/GPS-pill!
		const header = createEl("header", { className: "ep-header" });
		const headerLeft = createEl("div", { className: "ep-header-left" });
		headerLeft.appendChild(createEl("h1", { className: "ep-title", text: "Vizsgatervező" }));

		if (snapshot) {
			const visiblePathsCount = snapshot.smartDashboard.syncedPaths.filter((p) => !p.config.hidden).length;
			const totalContainers = snapshot.state.courses.length + visiblePathsCount;
			const tabs = createEl("nav", { className: "ep-tabs", attrs: { role: "tablist", "aria-label": "Vizsgatervező nézetek" } });
			const tabDefs: Array<{ id: ActiveTab; label: string }> = [
				{ id: "today", label: "Ma" },
				{ id: "roadmap", label: "Ütemterv" },
				{ id: "courses", label: `Tantárgyak (${totalContainers})` },
			];
			const focusTabAfterRender = (nextTabId: ActiveTab): void => {
				activeTab = nextTabId;
				render();
				const targetBtn = container.querySelector(`[data-ep-tab="${nextTabId}"]`) as HTMLButtonElement | null;
				targetBtn?.focus();
			};
			tabDefs.forEach((tab, idx) => {
				const isActive = activeTab === tab.id;
				const btn = createEl("button", {
					className: `ep-tab${isActive ? " ep-tab-active" : ""}`,
					text: tab.label,
					attrs: {
						type: "button",
						role: "tab",
						"aria-selected": String(isActive),
						tabindex: isActive ? "0" : "-1",
						"data-ep-tab": tab.id,
					},
				});
				btn.addEventListener(
					"click",
					() => {
						if (activeTab === tab.id) return;
						activeTab = tab.id;
						render();
					},
					{ signal },
				);
				btn.addEventListener(
					"keydown",
					(ev) => {
						const key = (ev as KeyboardEvent).key;
						if (key === "ArrowRight") {
							ev.preventDefault();
							focusTabAfterRender(tabDefs[(idx + 1) % tabDefs.length]!.id);
						} else if (key === "ArrowLeft") {
							ev.preventDefault();
							focusTabAfterRender(tabDefs[(idx - 1 + tabDefs.length) % tabDefs.length]!.id);
						} else if (key === "Home") {
							ev.preventDefault();
							focusTabAfterRender(tabDefs[0]!.id);
						} else if (key === "End") {
							ev.preventDefault();
							focusTabAfterRender(tabDefs[tabDefs.length - 1]!.id);
						}
					},
					{ signal },
				);
				tabs.appendChild(btn);
			});
			headerLeft.appendChild(tabs);
		}
		header.appendChild(headerLeft);

		const headerActions = createEl("div", { className: "ep-action-group ep-header-actions" });
		const addCourseSlot = createEl("span");
		const moreMenuSlot = createEl("span");
		headerActions.append(addCourseSlot, moreMenuSlot);

		ctx.ui.mountButton(
			addCourseSlot,
			{
				label: "+ Tárgy",
				variant: "outline",
				size: "sm",
				onClick: () => openCourseDialog(null),
			},
			{ signal },
		);
		ctx.ui.mountButton(
			moreMenuSlot,
			{
				label: "További műveletek",
				icon: STATIC_MORE_SVG,
				iconOnly: true,
				variant: "outline",
				size: "icon-sm",
				onClick: () => {
					ctx.ui.openMenu(
						moreMenuSlot,
						{
							label: "Vizsgatervező",
							items: [
								{
									key: "settings",
									label: "AI és gyakorlás beállítások",
									onSelect: () => ctx.app.openSettings(),
								},
								{
									key: "export",
									label: "Export (.json)",
									onSelect: () => openExportDialog(),
								},
								{
									key: "import",
									label: "Import (.json)",
									onSelect: () => openImportDialog(),
								},
								{
									key: "export-bundle",
									label: "Vizsgacsomag export (.zip)",
									onSelect: () => openBundleExportDialog(),
								},
								{
									key: "import-bundle",
									label: "Vizsgacsomag import (.zip)",
									onSelect: () => openBundleImportDialog(),
								},
							],
						},
						{ signal },
					);
				},
			},
			{ signal },
		);
		header.appendChild(headerActions);
		root.appendChild(header);

		// Recovery warning banner
		if (snapshot?.recoveryWarning) {
			const warn = snapshot.recoveryWarning;
			const banner = createEl("div", { className: "ep-banner ep-banner-warning" });
			const textBox = createEl("div");
			const hasCorruptFile = Boolean(warn.corruptBackupFile);
			textBox.appendChild(
				createEl("strong", {
					text: hasCorruptFile ? "Sérült adatfájl helyreállítva" : "Adatformátum-figyelmeztetés",
				}),
			);
			textBox.appendChild(
				createEl("div", {
					className: "ep-small",
					text: hasCorruptFile
						? `Az előző adatfájl mentve lett ide: ${warn.corruptBackupFile} (${warn.reason}). Friss üres állapot indult.`
						: warn.reason,
				}),
			);
			const dismissSlot = createEl("span");
			ctx.ui.mountButton(
				dismissSlot,
				{
					label: "Rendben",
					variant: "secondary",
					size: "sm",
					onClick: async () => {
						await runMutation("dismiss-recovery-warning", {});
					},
				},
				{ signal },
			);
			banner.append(textBox, dismissSlot);
			root.appendChild(banner);
		}

		syncErrorBannerDom();
		root.appendChild(errorBannerHost);
		syncInfoBannerDom();
		root.appendChild(infoBannerHost);

		// Függő AI javaslatok kompakt sávja (csak teacher chatekből!)
		if (snapshot && snapshot.pendingProposals.length > 0) {
			const proposalsBox = createEl("section", { className: "ep-pending-proposals-bar" });
			const barHead = createEl("div", { className: "ep-pending-proposals-head" });
			barHead.appendChild(
				createEl("strong", {
					text: `Függő AI haladás-javaslatok (${snapshot.pendingProposals.length})`,
				}),
			);
			barHead.appendChild(
				createEl("span", {
					className: "ep-muted ep-small",
					text: "A tervező csak jóváhagyásod után frissül.",
				}),
			);
			proposalsBox.appendChild(barHead);

			const listEl = createEl("div", { className: "ep-pending-proposals-list" });
			for (const prop of snapshot.pendingProposals.slice(0, 5)) {
				const isBusy = busyProposalIds.has(prop.id);
				const item = createEl("div", { className: "ep-pending-proposal-item" });
				const info = createEl("div", { className: "ep-pending-proposal-info" });
				info.appendChild(
					createEl("div", {
						className: "ep-small",
						text: `${prop.courseNameSnapshot} · ${prop.topicTitleSnapshot}: ${TOPIC_STATUS_META[prop.beforeStatus].label} (${prop.beforeConfidence}/10) → ${TOPIC_STATUS_META[prop.proposedStatus].label} (${prop.proposedConfidence}/10)`,
						title: `${formatConfidenceOption(prop.beforeConfidence)} → ${formatConfidenceOption(prop.proposedConfidence)}`,
					}),
				);
				info.appendChild(createEl("div", { className: "ep-muted ep-small", text: prop.reason }));
				item.appendChild(info);

				const itemActions = createEl("div", { className: "ep-action-group" });
				const okSlot = createEl("span");
				const noSlot = createEl("span");
				const chatSlot = createEl("span");
				itemActions.append(okSlot, noSlot, chatSlot);

				ctx.ui.mountButton(
					okSlot,
					{
						label: isBusy ? "..." : "Jóváhagyás",
						variant: "default",
						size: "xs",
						disabled: isBusy,
						onClick: () => handleQuickProposalAction(prop, "apply"),
					},
					{ signal },
				);
				ctx.ui.mountButton(
					noSlot,
					{
						label: "Elvetés",
						variant: "ghost",
						size: "xs",
						disabled: isBusy,
						onClick: () => handleQuickProposalAction(prop, "dismiss"),
					},
					{ signal },
				);
				ctx.ui.mountButton(
					chatSlot,
					{
						label: "Chat",
						variant: "outline",
						size: "xs",
						onClick: () => ctx.app.openSession(prop.chatId),
					},
					{ signal },
				);

				item.appendChild(itemActions);
				listEl.appendChild(item);
			}
			proposalsBox.appendChild(listEl);
			root.appendChild(proposalsBox);
		}

		if (loading && !snapshot) {
			disposeMountedSubTab();
			root.appendChild(createEl("div", { className: "ep-muted ep-loading", text: "Vizsgatervező betöltése..." }));
			container.appendChild(root);
			return;
		}

		if (!snapshot) {
			disposeMountedSubTab();
			container.appendChild(root);
			return;
		}

		// Aktív fül tartalma
		if (activeTab === "today") {
			if ((snapshot.smartDashboard.overflowPracticeRows?.length ?? 0) === 0) {
				todayOverflowExpanded = false;
			}
			if ((snapshot.smartDashboard.overflowColdCheckRows?.length ?? 0) === 0) {
				todayColdCheckOverflowExpanded = false;
			}
			root.appendChild(
				renderTodayView(ctx, snapshot, signal, {
					launchingKeys,
					generatingStrategy,
					applyingStrategy,
					overflowExpanded: todayOverflowExpanded,
					onToggleOverflow: () => {
						todayOverflowExpanded = !todayOverflowExpanded;
						render();
					},
					coldCheckOverflowExpanded: todayColdCheckOverflowExpanded,
					onToggleColdCheckOverflow: () => {
						todayColdCheckOverflowExpanded = !todayColdCheckOverflowExpanded;
						render();
					},
					onLaunchSmart: (t, k, key) => {
						void handleLaunchSmart(t, k, key);
					},
					onLaunchColdCheck: (topicId, key) => {
						void handleLaunchColdCheck(topicId, key);
					},
					onOpenNewCourse: () => openCourseDialog(null),
					onOpenCoursesTab: () => {
						activeTab = "courses";
						render();
					},
					onOpenCourseMock: (courseId) => handleOpenCourseMock(courseId),
					onOpenRoadmap: () => {
						activeTab = "roadmap";
						render();
					},
					onOpenRoadmapStrategy: () => {
						activeTab = "roadmap";
						render();
						void handleGenerateStrategy();
					},
					onDismissStrategyTrigger: (key) => {
						void handleDismissTrigger(key);
					},
					onOpenTopicClips: (cid, tid) => openTopicClips(cid, tid),
					onToggleCourseSprint: (cid, nextPace) => handleToggleCourseSprint(cid, nextPace),
				}),
			);
		} else if (activeTab === "roadmap") {
			root.appendChild(
				renderRoadmapView(
					ctx,
					snapshot,
					{
						selectedContainerId: roadmapSelectedId,
						whatIfMinutes,
						strategyPreview,
						generatingStrategy,
						applyingStrategy,
						laterExpandedIds: roadmapLaterExpandedIds,
					},
					signal,
					{
						launchingKeys,
						onSelectContainer: (cid) => {
							roadmapSelectedId = cid;
						},
						onChangeWhatIfMinutes: (mins) => {
							whatIfMinutes = mins;
						},
						onGenerateStrategy: () => {
							void handleGenerateStrategy();
						},
						onApplyStrategy: (prev) => {
							void handleApplyStrategy(prev);
						},
						onDismissPreview: () => {
							strategyPreview = null;
							render();
						},
						onResetOverlay: () => {
							void handleResetOverlay();
						},
						onLaunchSmart: (t, k, key) => {
							void handleLaunchSmart(t, k, key);
						},
						onOpenNewCourse: () => openCourseDialog(null),
						onToggleLaterExpanded: (cid, expanded) => {
							if (expanded) {
								roadmapLaterExpandedIds.add(cid);
							} else {
								roadmapLaterExpandedIds.delete(cid);
							}
						},
						onToggleCourseSprint: (cid, nextPace) => handleToggleCourseSprint(cid, nextPace),
					},
				),
			);
		} else {
			root.appendChild(renderCoursesTab(snapshot, signal));
		}

		if (mountedSubTab && renderedSubTabKey !== `${mountedSubTab.kind}:${mountedSubTab.key}`) {
			disposeMountedSubTab();
		}

		container.appendChild(root);

		if (restoreSearchSelection) {
			const nextSearch = container.querySelector<HTMLInputElement>('input[data-ep-search="true"]');
			if (nextSearch) {
				nextSearch.focus();
				if (restoreSearchSelection.start !== null && restoreSearchSelection.end !== null) {
					nextSearch.setSelectionRange(restoreSearchSelection.start, restoreSearchSelection.end);
				}
			}
		} else if (
			restoreSubTabFocus &&
			mountedSubTab &&
			typeof mountedSubTab.controller.element.contains === "function" &&
			mountedSubTab.controller.element.contains(restoreSubTabFocus.el)
		) {
			restoreSubTabFocus.el.focus();
			if (
				restoreSubTabFocus.start !== null &&
				restoreSubTabFocus.end !== null &&
				typeof (restoreSubTabFocus.el as HTMLInputElement).setSelectionRange === "function"
			) {
				(restoreSubTabFocus.el as HTMLInputElement).setSelectionRange(
					restoreSubTabFocus.start,
					restoreSubTabFocus.end,
				);
			}
		}
	}

	const onMountAbort = () => {
		disposeMountedSubTab();
		clipBlobCache.revokeAll();
		errorBannerAbort?.abort();
		errorBannerAbort = null;
		disposeWidgetHandles(renderMdHandles);
		renderAbort?.abort();
		renderAbort = null;
		if (appEventDebounce) {
			clearTimeout(appEventDebounce);
			appEventDebounce = null;
		}
		if (infoTimer) {
			clearTimeout(infoTimer);
			infoTimer = null;
		}
	};
	mountSignal.addEventListener("abort", onMountAbort, { once: true });

	const unsubNotif = ctx.onNotification((event) => {
		if (event.topic === "state-changed") {
			const rev =
				event.data &&
				typeof event.data === "object" &&
				typeof (event.data as { revision?: unknown }).revision === "number"
					? (event.data as { revision: number }).revision
					: null;
			if (rev !== null && selfPaceRevisions.has(rev)) {
				selfPaceRevisions.delete(rev);
				return;
			}
			void refreshState();
		} else if (event.topic === "momentum-updated" && isMomentumSnapshot(event.data)) {
			if (snapshot) {
				snapshot = { ...snapshot, momentum: event.data };
				if (activeTab === "today") {
					render();
				}
			}
		}
	});
	const unsubResync = ctx.onResync(() => {
		void refreshState();
	});
	const unsubApp = ctx.onAppEvent((event) => {
		if (
			event.type === "turn-started" ||
			event.type === "turn-settled" ||
			event.type === "record-changed" ||
			event.type === "chats-changed" ||
			event.type === "activity-changed"
		) {
			if (appEventDebounce) clearTimeout(appEventDebounce);
			appEventDebounce = setTimeout(() => {
				appEventDebounce = null;
				void refreshState();
			}, 200);
		}
	});

	render();
	void refreshState();

	return () => {
		mountSignal.removeEventListener("abort", onMountAbort);
		onMountAbort();
		unsubNotif();
		unsubResync();
		unsubApp();
		container.replaceChildren();
	};
}
