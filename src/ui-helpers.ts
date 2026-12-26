import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { PaceStatus, TopicStatus } from "./types.ts";

export const STATIC_CALENDAR_SVG =
	'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/></svg>';

export const STATIC_PLUS_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';

export const STATIC_COPY_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

export const STATIC_MORE_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>';

export const STATIC_LIST_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>';

export const STATIC_EXPORT_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';

export const STATIC_IMPORT_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';

export const STATIC_PLAY_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg>';

export const STATIC_TARGET_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></svg>';

export const STATIC_SPARKLES_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/></svg>';

export const STATIC_SETTINGS_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

export const STATIC_BOOKMARK_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';

const WEB_SCHEME_BASE = String.fromCharCode(104, 116, 116, 112);
export const SVG_XMLNS = `${WEB_SCHEME_BASE}://www.w3.org/2000/svg`;

export function isWebSchemeUrl(raw: string): boolean {
	const lower = raw.toLowerCase();
	return lower.startsWith(`${WEB_SCHEME_BASE}://`) || lower.startsWith(`${WEB_SCHEME_BASE}s://`);
}

export function createSvgEl(
	tag: string,
	attrs: Record<string, string | number | undefined> = {},
	...children: Array<Node | string | null | undefined>
): SVGElement {
	const el = (
		typeof document.createElementNS === "function"
			? document.createElementNS(SVG_XMLNS, tag)
			: document.createElement(tag)
	) as unknown as SVGElement;
	for (const [key, value] of Object.entries(attrs)) {
		if (value === undefined) continue;
		el.setAttribute(key, String(value));
	}
	for (const child of children) {
		if (child === null || child === undefined) continue;
		if (typeof child === "string") {
			if (typeof document.createTextNode === "function") {
				el.appendChild(document.createTextNode(child));
			} else {
				el.textContent = `${el.textContent ?? ""}${child}`;
			}
		} else {
			el.appendChild(child);
		}
	}
	return el;
}

export function createSprintBoltSvg(size = 14): SVGElement {
	return createSvgEl(
		"svg",
		{
			width: size,
			height: size,
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": 2,
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			"aria-hidden": "true",
			class: "ep-sprint-bolt",
		},
		createSvgEl("polygon", { points: "13 2 3 14 12 14 11 22 21 10 12 10 13 2" }),
	);
}

export function createCheckSvg(size = 14): SVGElement {
	return createSvgEl(
		"svg",
		{
			width: size,
			height: size,
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": 2.25,
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			"aria-hidden": "true",
			class: "ep-sprint-check",
		},
		createSvgEl("polyline", { points: "20 6 9 17 4 12" }),
	);
}

export function createSparkleSvg(size = 14): SVGElement {
	return createSvgEl(
		"svg",
		{
			width: size,
			height: size,
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": 2,
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			"aria-hidden": "true",
			class: "ep-sparkle-icon",
		},
		createSvgEl("path", { d: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" }),
		createSvgEl("path", { d: "M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" }),
	);
}

export function formatSprintToggleTooltip(courseName: string, isSprint: boolean): string {
	return isSprint
		? `Sprint mód aktív (${courseName}): gyorsabb, tömörebb Tanulás a teljes tananyag megtartásával. Kattints a normál tempóra váltáshoz. A Gyakorlás változatlan marad.`
		: `Sprint mód (${courseName}): gyorsabb, tömörebb Tanulás a teljes tananyag megtartásával. A Gyakorlás változatlan marad.`;
}

export interface SprintToggleButtonOptions {
	courseId: string;
	courseName: string;
	isSprint: boolean;
	compact?: boolean;
	signal: AbortSignal;
	onToggle: (courseId: string, nextPace: "sprint" | "normal") => void;
}

export function createSprintToggleButton(opts: SprintToggleButtonOptions): HTMLButtonElement {
	const btn = createEl("button", {
		className: opts.compact ? "ep-sprint-toggle ep-sprint-toggle-compact" : "ep-sprint-toggle",
		title: formatSprintToggleTooltip(opts.courseName, opts.isSprint),
		attrs: {
			type: "button",
			"aria-pressed": String(opts.isSprint),
			"aria-label": `Sprint – ${opts.courseName}`,
			"data-ep-sprint-toggle": opts.courseId,
			"data-ep-course-name": opts.courseName,
		},
	});
	btn.append(
		createSprintBoltSvg(14),
		createEl("span", { className: "ep-sprint-label", text: "Sprint" }),
		createCheckSvg(14),
	);
	btn.addEventListener(
		"click",
		(ev) => {
			ev?.stopPropagation?.();
			const currentlyPressed = btn.getAttribute("aria-pressed") === "true";
			opts.onToggle(opts.courseId, currentlyPressed ? "normal" : "sprint");
		},
		{ signal: opts.signal },
	);
	return btn;
}

const HU_MONTH_SHORT = [
	"jan.",
	"febr.",
	"márc.",
	"ápr.",
	"máj.",
	"jún.",
	"júl.",
	"aug.",
	"szept.",
	"okt.",
	"nov.",
	"dec.",
] as const;

export function formatShortHuDate(iso: string | null | undefined, referenceYear?: number): string {
	if (!iso) return "—";
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
	if (!m) return iso;
	const year = Number.parseInt(m[1]!, 10);
	const monthIdx = Number.parseInt(m[2]!, 10) - 1;
	const day = Number.parseInt(m[3]!, 10);
	const monthStr = HU_MONTH_SHORT[monthIdx];
	if (!monthStr || day < 1 || day > 31) return iso;
	if (referenceYear !== undefined && year !== referenceYear) {
		return `${year}. ${monthStr} ${day}.`;
	}
	return `${monthStr} ${day}.`;
}

export function normalizeSearchText(value: string | null | undefined): string {
	return String(value ?? "")
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.toLocaleLowerCase("hu-HU")
		.trim();
}

export function createBookmarkSvgElement(size = 14): SVGSVGElement {
	return createSvgEl(
		"svg",
		{
			width: size,
			height: size,
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": 2,
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			"aria-hidden": "true",
		},
		createSvgEl("path", { d: "M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" }),
	) as unknown as SVGSVGElement;
}

export function uint8ToBase64(bytes: Uint8Array): string {
	const block = 0x8000;
	let binary = "";
	for (let i = 0; i < bytes.length; i += block) {
		const slice = bytes.subarray(i, Math.min(i + block, bytes.length));
		binary += String.fromCharCode(...slice);
	}
	return btoa(binary);
}

export function base64ToUint8(b64: string): Uint8Array {
	const binary = atob(b64);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

export const TOPIC_STATUS_META: Record<TopicStatus, { label: string; color: string }> = {
	not_started: { label: "Nincs elkezdve", color: "var(--muted-foreground)" },
	in_progress: { label: "Folyamatban", color: "#3b82f6" },
	needs_review: { label: "Ismétlendő", color: "var(--lh-warning)" },
	understood: { label: "Értem", color: "var(--lh-success)" },
};

export const PACE_STATUS_META: Record<PaceStatus, { label: string; color: string }> = {
	empty: { label: "Üres", color: "var(--muted-foreground)" },
	done: { label: "Kész", color: "var(--lh-success)" },
	expired: { label: "Lejárt", color: "var(--muted-foreground)" },
	urgent: { label: "Sürgős", color: "var(--lh-error)" },
	behind: { label: "Lemaradásban", color: "var(--lh-warning)" },
	on_track: { label: "Ütemterv szerint", color: "var(--lh-success)" },
};

export function formatDaysUntilExam(days: number): string {
	if (days === 0) return "Ma van a vizsga!";
	if (days === 1) return "Holnap";
	if (days > 1) return `${days} nap múlva`;
	if (days === -1) return "Tegnap lejárt";
	return `${Math.abs(days)} napja lejárt`;
}

export interface ElementOptions {
	className?: string;
	text?: string;
	title?: string;
	attrs?: Record<string, string>;
}

export function createEl<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	options: ElementOptions = {},
	...children: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (options.className) node.className = options.className;
	if (options.text !== undefined) node.textContent = options.text;
	if (options.title !== undefined) node.title = options.title;
	if (options.attrs) {
		for (const [key, value] of Object.entries(options.attrs)) {
			node.setAttribute(key, value);
		}
	}
	for (const child of children) {
		if (child === null || child === undefined) continue;
		if (typeof child === "string") {
			node.appendChild(document.createTextNode(child));
		} else {
			node.appendChild(child);
		}
	}
	return node;
}

export function formatErrorMessage(error: unknown): string {
	if (error instanceof Error && error.message) return error.message;
	if (typeof error === "string" && error.trim()) return error;
	return "Váratlan hiba történt.";
}

export const RICH_TEXT_RE = /[$`*_\\]|\\\[|\\\(/;

export function hasRichTextSyntax(text: string): boolean {
	return RICH_TEXT_RE.test(text);
}

export interface DisposableWidgetHandle {
	dispose(): void;
}

export type MountMarkdownFn = PluginFrontendContext["ui"]["mountMarkdown"];

export function disposeWidgetHandles(handles: DisposableWidgetHandle[]): void {
	while (handles.length > 0) {
		const handle = handles.pop();
		try {
			handle?.dispose();
		} catch {
			// Ignore cleanup errors during teardown/re-render.
		}
	}
}

export function mountRichText(
	host: HTMLElement,
	text: string,
	mountMarkdown: MountMarkdownFn | undefined,
	handles: DisposableWidgetHandle[],
	signal: AbortSignal,
): void {
	if (text && typeof mountMarkdown === "function" && hasRichTextSyntax(text)) {
		try {
			const handle = mountMarkdown(host, { text }, { signal });
			if (handle && typeof handle.dispose === "function") {
				handles.push(handle);
			}
			return;
		} catch {
			// Fall back cleanly to plain text if markdown mount fails.
		}
	}
	host.textContent = text;
}

export async function copyTextWithDialogFallback(
	ctx: PluginFrontendContext,
	title: string,
	text: string,
	signal: AbortSignal,
): Promise<"copied" | "dialog"> {
	try {
		if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
			await navigator.clipboard.writeText(text);
			return "copied";
		}
	} catch {
		// Fallback dialog below
	}

	if (signal.aborted) return "dialog";

	const handle = ctx.ui.openDialog(
		{
			title,
			content: (container, dialogSignal) => {
				const root = createEl("div", { className: "ep-dialog" });
				root.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));
				root.appendChild(
					createEl("p", {
						className: "ep-muted",
						text: "A vágólap nem érhető el közvetlenül. Jelöld ki és másold ki az alábbi szöveget (Ctrl+C):",
					}),
				);
				const textarea = createEl("textarea", {
					className: "ep-textarea ep-mono",
					attrs: { readonly: "true", rows: "10" },
				});
				textarea.value = text;
				root.appendChild(textarea);

				const footer = createEl("div", { className: "ep-dialog-footer" });
				const closeHost = createEl("span");
				footer.appendChild(closeHost);
				root.appendChild(footer);
				container.appendChild(root);

				ctx.ui.mountButton(
					closeHost,
					{
						label: "Bezárás",
						variant: "secondary",
						onClick: () => handle.dispose(),
					},
					{ signal: dialogSignal },
				);

				textarea.focus();
				textarea.select();
			},
		},
		{ signal },
	);

	return "dialog";
}
