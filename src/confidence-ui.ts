import {
	CONFIDENCE_RUBRIC,
	formatConfidenceCompact,
	formatConfidenceOption,
	formatConfidenceTooltip,
	getConfidenceEntry,
	isConfidenceLevel,
} from "./confidence.ts";
import { CONFIDENCE_LEVELS, type ConfidenceLevel } from "./types.ts";
import { createEl } from "./ui-helpers.ts";

let activePopoverClose: (() => void) | null = null;

export interface ConfidencePillOptions {
	value: ConfidenceLevel;
	disabled?: boolean;
	signal: AbortSignal;
	onSelect: (level: ConfidenceLevel) => void;
}

export function createConfidencePill(options: ConfidencePillOptions): HTMLButtonElement {
	const entry = getConfidenceEntry(options.value);
	const pill = createEl(
		"button",
		{
			className: "ep-conf-pill",
			title: formatConfidenceTooltip(options.value),
			attrs: {
				type: "button",
				"data-band": entry.band,
				"aria-haspopup": "listbox",
				"aria-expanded": "false",
				"aria-label": `Magabiztosság: ${formatConfidenceOption(options.value)}`,
			},
		},
		createEl("span", { className: "ep-conf-pill-score ep-tabular", text: formatConfidenceCompact(options.value) }),
		createEl("span", { className: "ep-conf-pill-label", text: entry.label }),
		createEl("span", { className: "ep-conf-pill-caret", text: "▾", attrs: { "aria-hidden": "true" } }),
	);

	if (options.disabled) {
		pill.disabled = true;
	}

	let openCloseFn: (() => void) | null = null;

	const openPopover = (): void => {
		if (options.signal.aborted || pill.disabled) return;
		if (openCloseFn) {
			openCloseFn();
			return;
		}
		if (activePopoverClose) {
			activePopoverClose();
		}
		if (typeof document === "undefined" || !document.body) return;

		const popAbort = new AbortController();
		const popSignal = popAbort.signal;

		const popover = createEl("div", {
			className: "ep-conf-popover",
			attrs: { role: "dialog", "aria-label": "Magabiztosság (1–10)" },
		});

		const header = createEl(
			"div",
			{ className: "ep-conf-popover-head" },
			createEl("span", { className: "ep-conf-popover-title", text: "Magabiztosság (1–10)" }),
			createEl("span", {
				className: "ep-conf-popover-legend",
				text: "1–6: Tanulás · 7–10: Önálló gyakorlás",
			}),
		);

		const listbox = createEl("div", {
			className: "ep-conf-listbox",
			attrs: { role: "listbox", tabindex: "0", "aria-label": "Magabiztossági szintek" },
		});

		const footer = createEl("div", {
			className: "ep-conf-popover-criterion",
			text: entry.criterion,
			attrs: { "data-band": entry.band },
		});

		let focusedIndex = options.value - 1;
		const optionButtons: HTMLButtonElement[] = [];

		const updatePreview = (index: number): void => {
			const clamped = Math.max(0, Math.min(CONFIDENCE_RUBRIC.length - 1, index));
			focusedIndex = clamped;
			const target = CONFIDENCE_RUBRIC[clamped]!;
			footer.textContent = target.criterion;
			footer.setAttribute("data-band", target.band);
			for (let i = 0; i < optionButtons.length; i += 1) {
				const btn = optionButtons[i]!;
				const isCurrent = i === options.value - 1;
				const isActive = i === clamped;
				btn.className = `ep-conf-option${isCurrent ? " ep-conf-option-selected" : ""}${isActive ? " ep-conf-option-focused" : ""}`;
			}
		};

		let closeHandler: (() => void) | null = null;
		const close = (restoreFocus = false): void => {
			if (popSignal.aborted) return;
			popAbort.abort();
			popover.remove();
			pill.setAttribute("aria-expanded", "false");
			if (closeHandler && openCloseFn === closeHandler) openCloseFn = null;
			if (closeHandler && activePopoverClose === closeHandler) activePopoverClose = null;
			if (restoreFocus && typeof pill.focus === "function") {
				pill.focus();
			}
		};
		closeHandler = () => close(false);

		for (let i = 0; i < CONFIDENCE_RUBRIC.length; i += 1) {
			const item = CONFIDENCE_RUBRIC[i]!;
			if (item.level === 7) {
				listbox.appendChild(
					createEl("div", {
						className: "ep-conf-divider",
						text: "Önálló gyakorlás szükséges (7–10)",
						attrs: { role: "separator" },
					}),
				);
			}
			const isSelected = item.level === options.value;
			const rowBtn = createEl(
				"button",
				{
					className: `ep-conf-option${isSelected ? " ep-conf-option-selected ep-conf-option-focused" : ""}`,
					attrs: {
						type: "button",
						role: "option",
						"aria-selected": isSelected ? "true" : "false",
						"data-level": String(item.level),
						"data-band": item.band,
					},
				},
				createEl("span", {
					className: "ep-conf-opt-num ep-tabular",
					text: String(item.level),
					attrs: { "data-band": item.band },
				}),
				createEl("span", { className: "ep-conf-opt-label", text: item.label }),
			);

			const rowIdx = i;
			rowBtn.addEventListener("mouseenter", () => updatePreview(rowIdx), { signal: popSignal });
			rowBtn.addEventListener("focus", () => updatePreview(rowIdx), { signal: popSignal });
			rowBtn.addEventListener(
				"click",
				(ev) => {
					ev.stopPropagation();
					close(false);
					options.onSelect(item.level);
				},
				{ signal: popSignal },
			);
			optionButtons.push(rowBtn);
			listbox.appendChild(rowBtn);
		}

		const handleKeyDown = (ev: Event): void => {
			const key = (ev as KeyboardEvent).key;
			if (key === "Escape") {
				ev.preventDefault();
				close(true);
			} else if (key === "ArrowDown") {
				ev.preventDefault();
				const next = (focusedIndex + 1) % optionButtons.length;
				updatePreview(next);
				optionButtons[next]?.focus();
			} else if (key === "ArrowUp") {
				ev.preventDefault();
				const prev = (focusedIndex - 1 + optionButtons.length) % optionButtons.length;
				updatePreview(prev);
				optionButtons[prev]?.focus();
			} else if (key === "Home") {
				ev.preventDefault();
				updatePreview(0);
				optionButtons[0]?.focus();
			} else if (key === "End") {
				ev.preventDefault();
				const last = optionButtons.length - 1;
				updatePreview(last);
				optionButtons[last]?.focus();
			} else if (key === "Enter" || key === " ") {
				ev.preventDefault();
				const chosen = CONFIDENCE_RUBRIC[focusedIndex]?.level;
				if (chosen !== undefined) {
					close(false);
					options.onSelect(chosen);
				}
			}
		};

		listbox.addEventListener("keydown", handleKeyDown, { signal: popSignal });

		popover.append(header, listbox, footer);
		document.body.appendChild(popover);

		// Pozicionálás viewport-clampinggel + felfelé fordítás ha alul < 380px
		if (typeof pill.getBoundingClientRect === "function" && typeof window !== "undefined") {
			const rect = pill.getBoundingClientRect();
			const vw = window.innerWidth || 1024;
			const vh = window.innerHeight || 768;
			const popWidth = Math.min(440, Math.max(240, vw - 24));
			const clampedLeft = Math.max(12, Math.min(rect.left, vw - popWidth - 12));
			const spaceBelow = vh - rect.bottom;
			popover.style.position = "fixed";
			popover.style.left = `${Math.round(clampedLeft)}px`;
			popover.style.width = `${Math.round(popWidth)}px`;
			if (spaceBelow < 380 && rect.top > spaceBelow) {
				popover.style.bottom = `${Math.max(12, Math.round(vh - rect.top + 6))}px`;
				popover.style.top = "auto";
			} else {
				popover.style.top = `${Math.max(12, Math.round(rect.bottom + 6))}px`;
				popover.style.bottom = "auto";
			}
		}

		pill.setAttribute("aria-expanded", "true");
		openCloseFn = closeHandler;
		activePopoverClose = closeHandler;

		// Külső kattintás, resize, capture-phase window scroll & szülő signal abort
		if (typeof document.addEventListener === "function") {
			document.addEventListener(
				"pointerdown",
				(ev) => {
					const target = ev.target as Node | null;
					if (target && (popover.contains(target) || pill.contains(target))) return;
					close(false);
				},
				{ capture: true, signal: popSignal },
			);
		}
		if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
			window.addEventListener("resize", () => close(false), { signal: popSignal });
			window.addEventListener(
				"scroll",
				(ev) => {
					const target = ev.target as Node | null;
					if (target && popover.contains(target)) return;
					close(false);
				},
				{ capture: true, passive: true, signal: popSignal },
			);
		}
		options.signal.addEventListener("abort", () => close(false), { signal: popSignal });

		optionButtons[focusedIndex]?.focus();
	};

	pill.addEventListener(
		"click",
		(ev) => {
			ev.stopPropagation();
			openPopover();
		},
		{ signal: options.signal },
	);

	return pill;
}

export interface ConfidenceSelectWidgetOptions {
	value: ConfidenceLevel;
	disabled?: boolean;
	ariaLabel: string;
	selectId?: string;
	signal: AbortSignal;
	onChange?: (next: ConfidenceLevel) => void;
}

export interface ConfidenceSelectWidgetHandle {
	root: HTMLDivElement;
	stepperRow: HTMLDivElement;
	criterionEl: HTMLDivElement;
	select: HTMLSelectElement;
	getValue: () => ConfidenceLevel;
	setValue: (next: ConfidenceLevel) => void;
	setDisabled: (disabled: boolean) => void;
}

export function createConfidenceSelectWidget(options: ConfidenceSelectWidgetOptions): ConfidenceSelectWidgetHandle {
	let current: ConfidenceLevel = options.value;
	let isDisabled = Boolean(options.disabled);

	const root = createEl("div", { className: "ep-conf-widget" });
	const stepperRow = createEl("div", { className: "ep-conf-stepper-row" });

	const minusBtn = createEl("button", {
		className: "ep-conf-step-btn",
		text: "−",
		title: "Magabiztosság csökkentése",
		attrs: { type: "button", "aria-label": "Magabiztosság csökkentése" },
	});

	const selectAttrs: Record<string, string> = { "aria-label": options.ariaLabel };
	if (options.selectId) {
		selectAttrs.id = options.selectId;
	}
	const select = createEl("select", {
		className: "ep-select ep-conf-select",
		attrs: selectAttrs,
	});
	for (const lvl of CONFIDENCE_LEVELS) {
		const opt = createEl("option", {
			text: formatConfidenceOption(lvl),
			attrs: { value: String(lvl) },
		});
		if (lvl === current) opt.selected = true;
		select.appendChild(opt);
	}
	select.value = String(current);

	const plusBtn = createEl("button", {
		className: "ep-conf-step-btn",
		text: "+",
		title: "Magabiztosság növelése",
		attrs: { type: "button", "aria-label": "Magabiztosság növelése" },
	});

	stepperRow.append(minusBtn, select, plusBtn);

	const initialEntry = getConfidenceEntry(current);
	const criterionEl = createEl("div", {
		className: "ep-conf-criterion",
		text: initialEntry.criterion,
		attrs: { "data-band": initialEntry.band },
	});

	root.append(stepperRow, criterionEl);

	const syncUi = (): void => {
		const entry = getConfidenceEntry(current);
		select.value = String(current);
		select.disabled = isDisabled;
		minusBtn.disabled = isDisabled || current <= 1;
		plusBtn.disabled = isDisabled || current >= 10;
		criterionEl.textContent = entry.criterion;
		criterionEl.setAttribute("data-band", entry.band);
	};

	const applyLevel = (next: ConfidenceLevel, notify: boolean): void => {
		if (next === current) {
			syncUi();
			return;
		}
		current = next;
		syncUi();
		if (notify) {
			options.onChange?.(current);
		}
	};

	syncUi();

	select.addEventListener(
		"change",
		() => {
			const parsed = Number.parseInt(select.value, 10);
			if (isConfidenceLevel(parsed)) {
				applyLevel(parsed, true);
			}
		},
		{ signal: options.signal },
	);

	minusBtn.addEventListener(
		"click",
		() => {
			if (isDisabled || current <= 1) return;
			applyLevel((current - 1) as ConfidenceLevel, true);
		},
		{ signal: options.signal },
	);

	plusBtn.addEventListener(
		"click",
		() => {
			if (isDisabled || current >= 10) return;
			applyLevel((current + 1) as ConfidenceLevel, true);
		},
		{ signal: options.signal },
	);

	return {
		root,
		stepperRow,
		criterionEl,
		select,
		getValue: () => current,
		setValue: (next: ConfidenceLevel) => applyLevel(next, false),
		setDisabled: (disabled: boolean) => {
			isDisabled = disabled;
			syncUi();
		},
	};
}

export interface ConfidenceRadioWidgetOptions {
	value: ConfidenceLevel;
	name?: string;
	legend?: string;
	signal: AbortSignal;
	onChange?: (next: ConfidenceLevel) => void;
}

export interface ConfidenceRadioWidgetHandle {
	root: HTMLFieldSetElement;
	getValue: () => ConfidenceLevel;
	setValue: (next: ConfidenceLevel) => void;
}

let radioWidgetCounter = 0;

export function createConfidenceRadioWidget(options: ConfidenceRadioWidgetOptions): ConfidenceRadioWidgetHandle {
	let current: ConfidenceLevel = options.value;
	radioWidgetCounter += 1;
	const groupName = options.name ?? `ep-conf-radio-${radioWidgetCounter}`;
	const descId = `${groupName}-desc`;

	const root = createEl("fieldset", { className: "ep-conf-fieldset" });
	const headRow = createEl("div", { className: "ep-conf-fieldset-head" });
	const legendEl = createEl("legend", {
		className: "ep-conf-legend",
		text: options.legend ?? "Magabiztosság",
	});
	const initialEntry = getConfidenceEntry(current);
	const shortLabelEl = createEl("span", {
		className: "ep-conf-short-label ep-small ep-tabular",
		text: `${current}/10 · ${initialEntry.label}`,
		attrs: { "data-band": initialEntry.band },
	});
	headRow.append(legendEl, shortLabelEl);

	const srDescEl = createEl("span", {
		className: "ep-sr-only",
		text: initialEntry.criterion,
		attrs: { id: descId, "aria-live": "polite" },
	});

	const optionsRow = createEl("div", { className: "ep-conf-options" });
	const inputs: Array<{ lvl: ConfidenceLevel; input: HTMLInputElement; label: HTMLLabelElement }> = [];

	const syncUi = (): void => {
		const entry = getConfidenceEntry(current);
		shortLabelEl.textContent = `${current}/10 · ${entry.label}`;
		shortLabelEl.setAttribute("data-band", entry.band);
		srDescEl.textContent = entry.criterion;
		for (const item of inputs) {
			const isSelected = item.lvl === current;
			item.input.checked = isSelected;
			item.label.classList.toggle("ep-conf-radio-active", isSelected);
		}
	};

	for (const lvl of CONFIDENCE_LEVELS) {
		const entry = getConfidenceEntry(lvl);
		const radio = createEl("input", {
			className: "ep-sr-only ep-conf-radio-input",
			attrs: {
				type: "radio",
				name: groupName,
				value: String(lvl),
				"aria-label": `${lvl}/10 — ${entry.label}`,
				"aria-describedby": descId,
			},
		});
		radio.checked = lvl === current;
		const optLabel = createEl(
			"label",
			{
				className: `ep-conf-radio-opt${lvl === current ? " ep-conf-radio-active" : ""}`,
				title: formatConfidenceTooltip(lvl),
				attrs: { "data-band": entry.band, "data-level": String(lvl) },
			},
			radio,
			createEl("span", { className: "ep-conf-radio-num ep-tabular", text: String(lvl) }),
		);
		radio.addEventListener(
			"change",
			() => {
				if (!radio.checked) return;
				if (current !== lvl) {
					current = lvl;
					syncUi();
					options.onChange?.(current);
				}
			},
			{ signal: options.signal },
		);
		inputs.push({ lvl, input: radio, label: optLabel });
		optionsRow.appendChild(optLabel);
	}

	root.append(headRow, optionsRow, srDescEl);
	syncUi();

	return {
		root,
		getValue: () => current,
		setValue: (next: ConfidenceLevel) => {
			if (isConfidenceLevel(next)) {
				current = next;
				syncUi();
			}
		},
	};
}
