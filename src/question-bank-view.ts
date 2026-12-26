import type { PluginFrontendContext } from "learnharness-plugin-api";
import { formatDocumentExtractionError } from "./syllabus-extractor.ts";
import {
	MAX_STYLE_PROFILE_LEN,
	type ExamQuestionItem,
	type ExportQuestionBankResult,
	type ExtractExamQuestionsResult,
	type ExtractedQuestionCandidate,
	type GetQuestionBankResult,
	type PlannerSnapshot,
	type QuestionDifficulty,
} from "./types.ts";
import {
	STATIC_EXPORT_SVG,
	STATIC_IMPORT_SVG,
	STATIC_PLUS_SVG,
	STATIC_SPARKLES_SVG,
	copyTextWithDialogFallback,
	createEl,
	disposeWidgetHandles,
	formatErrorMessage,
	mountRichText,
	type DisposableWidgetHandle,
} from "./ui-helpers.ts";

export interface QuestionBankTargetOption {
	targetKey: string;
	title: string;
}

export interface QuestionBankPanelCallbacks {
	onSnapshotUpdated: (next: PlannerSnapshot, infoMessage?: string) => void;
	onError: (error: unknown) => void;
	dialogSignal?: AbortSignal;
}

export interface QuestionBankPanelUpdateProps {
	containerName: string;
	targets: readonly QuestionBankTargetOption[];
	expectedQuestionCount?: number;
}

export interface QuestionBankPanelController {
	readonly element: HTMLElement;
	update(props: QuestionBankPanelUpdateProps): void;
	dispose(): void;
}

const DIFFICULTY_LABEL: Record<QuestionDifficulty, string> = {
	easy: "Könnyű",
	medium: "Közepes",
	hard: "Nehéz",
};

function targetsEqual(
	a: readonly QuestionBankTargetOption[],
	b: readonly QuestionBankTargetOption[],
): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		if (a[i]!.targetKey !== b[i]!.targetKey || a[i]!.title !== b[i]!.title) {
			return false;
		}
	}
	return true;
}

/** Perzisztens Vizsgakérdés-Bank vezérlő: snapshot frissítéskor `.update()`-tel frissül, a futó műveletek és dialógusok életben maradnak. */
export function createQuestionBankController(
	ctx: PluginFrontendContext,
	containerId: string,
	containerName: string,
	targets: readonly QuestionBankTargetOption[],
	signal: AbortSignal,
	callbacks: QuestionBankPanelCallbacks,
): QuestionBankPanelController {
	const root = createEl("div", { className: "ep-qbank-panel" });
	const modalSignal = callbacks.dialogSignal ?? signal;

	let currentContainerName = containerName;
	let currentTargets: readonly QuestionBankTargetOption[] = [...targets];
	let targetTitleByKey = new Map(currentTargets.map((t) => [t.targetKey, t.title]));

	let loadedData: GetQuestionBankResult | null = null;
	let loading = true;
	let readingFile = false;
	let extracting = false;
	let saving = false;
	let exporting = false;
	let savingStyleProfile = false;
	let styleProfileDirty = false;
	let dialogMutating = 0;
	let loadQuestionsSeq = 0;
	const deletingQuestionIds = new Set<string>();
	let styleProfileDraft = "";
	let rawPaperText = "";
	let sourceName: string | null = null;
	let localError: string | null = null;
	let preview: ExtractExamQuestionsResult | null = null;
	let previewChecked: boolean[] = [];

	const innerHost = createEl("div", { className: "ep-qbank-inner" });
	root.appendChild(innerHost);

	let innerAbort: AbortController | null = null;
	const innerMdHandles: DisposableWidgetHandle[] = [];
	let disposed = false;

	const cleanupInner = (): void => {
		disposeWidgetHandles(innerMdHandles);
		innerAbort?.abort();
		innerAbort = null;
	};
	signal.addEventListener("abort", cleanupInner, { once: true });

	async function loadQuestions(): Promise<void> {
		if (disposed || signal.aborted) return;
		const mySeq = ++loadQuestionsSeq;
		loading = true;
		renderInner();
		try {
			const res = await ctx.call<GetQuestionBankResult>("get-question-bank", { containerId });
			if (disposed || signal.aborted || mySeq !== loadQuestionsSeq) return;
			loadedData = res;
			if (!styleProfileDirty) {
				styleProfileDraft = res.styleProfile;
			}
			localError = null;
		} catch (err) {
			if (disposed || signal.aborted || mySeq !== loadQuestionsSeq) return;
			localError = formatErrorMessage(err);
		} finally {
			if (mySeq === loadQuestionsSeq) {
				loading = false;
				if (!disposed && !signal.aborted) renderInner();
			}
		}
	}

	function openManualQuestionDialog(): void {
		if (disposed || modalSignal.aborted) return;
		const handle = ctx.ui.openDialog(
			{
				title: "Új vizsgakérdés felvétele",
				content: (dlgEl, dlgSignal) => {
					const box = createEl("div", { className: "ep-dialog" });
					box.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Új vizsgakérdés (0 AI)" }));

					const textArea = createEl("textarea", {
						className: "ep-textarea",
						attrs: { rows: "4", placeholder: "Másold be a valódi vizsgakérdés szövegét..." },
					});
					const targetSelect = createEl("select", { className: "ep-select" });
					targetSelect.appendChild(createEl("option", { text: "— Nincs tételhez rendelve —", attrs: { value: "" } }));
					for (const t of currentTargets) {
						targetSelect.appendChild(createEl("option", { text: t.title, attrs: { value: t.targetKey } }));
					}
					const typeInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "text", placeholder: "pl. számítás, bizonyítás, definíció" },
					});
					typeInput.value = "elmélet";
					const diffSelect = createEl("select", { className: "ep-select" });
					for (const d of ["easy", "medium", "hard"] as const) {
						const opt = createEl("option", { text: DIFFICULTY_LABEL[d], attrs: { value: d } });
						if (d === "medium") opt.selected = true;
						diffSelect.appendChild(opt);
					}
					const imageRefInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "text", maxlength: "256", placeholder: "pl. abra/diagram.png (opcionális)" },
					});

					const errEl = createEl("div", { className: "ep-inline-error" });
					errEl.hidden = true;
					box.appendChild(errEl);

					const form = createEl("div", { className: "ep-form" });
					form.append(
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Kérdés szövege" }), textArea),
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Kapcsolt tétel / csomópont" }), targetSelect),
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Kérdéstípus" }), typeInput),
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Nehézség" }), diffSelect),
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Kép hivatkozás (assets/ alól, opcionális)" }), imageRefInput),
					);
					box.appendChild(form);

					const footer = createEl("div", { className: "ep-dialog-footer" });
					const cancelSlot = createEl("span");
					const saveSlot = createEl("span");
					footer.append(cancelSlot, saveSlot);
					box.appendChild(footer);
					dlgEl.appendChild(box);

					let dialogSaving = false;
					const cancelBtn = ctx.ui.mountButton(
						cancelSlot,
						{
							label: "Mégse",
							variant: "ghost",
							onClick: () => {
								if (dialogSaving) return;
								handle.dispose();
							},
						},
						{ signal: dlgSignal },
					);
					const saveBtn = ctx.ui.mountButton(
						saveSlot,
						{
							label: "Mentés",
							variant: "default",
							onClick: async () => {
								if (dialogSaving || dlgSignal.aborted) return;
								dialogSaving = true;
								dialogMutating += 1;
								saveBtn.update({ label: "Mentés...", disabled: true });
								cancelBtn.update({ disabled: true });
								errEl.hidden = true;
								try {
									const next = await ctx.call<PlannerSnapshot>("save-exam-questions", {
										containerId,
										items: [
											{
												text: textArea.value.trim(),
												targetKey: targetSelect.value || null,
												questionType: typeInput.value.trim() || "egyéb",
												difficulty: diffSelect.value,
												...(imageRefInput.value.trim() ? { imageRef: imageRefInput.value.trim() } : {}),
											},
										],
									});
									handle.dispose();
									if (!modalSignal.aborted) {
										callbacks.onSnapshotUpdated(next, "Vizsgakérdés elmentve.");
									}
									if (!disposed && !signal.aborted) {
										await loadQuestions();
									}
								} catch (err) {
									if (!dlgSignal.aborted) {
										dialogSaving = false;
										saveBtn.update({ label: "Mentés", disabled: false });
										cancelBtn.update({ disabled: false });
										errEl.textContent = formatErrorMessage(err);
										errEl.hidden = false;
									}
								} finally {
									dialogMutating -= 1;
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

	function openImportQuestionsDialog(): void {
		if (disposed || modalSignal.aborted) return;
		const handle = ctx.ui.openDialog(
			{
				title: "Kérdésbank import (.json)",
				content: (dlgEl, dlgSignal) => {
					const box = createEl("div", { className: "ep-dialog" });
					box.appendChild(createEl("h2", { className: "ep-dialog-title", text: "Kérdésbank importálása" }));
					const area = createEl("textarea", {
						className: "ep-textarea ep-mono",
						attrs: { rows: "8", placeholder: "Illeszd be az exportált question-bank JSON-t..." },
					});
					const errEl = createEl("div", { className: "ep-inline-error" });
					errEl.hidden = true;
					box.append(errEl, area);

					const footer = createEl("div", { className: "ep-dialog-footer" });
					const cancelSlot = createEl("span");
					const mergeSlot = createEl("span");
					footer.append(cancelSlot, mergeSlot);
					box.appendChild(footer);
					dlgEl.appendChild(box);

					let dialogImporting = false;
					const cancelBtn = ctx.ui.mountButton(
						cancelSlot,
						{
							label: "Mégse",
							variant: "ghost",
							onClick: () => {
								if (dialogImporting) return;
								handle.dispose();
							},
						},
						{ signal: dlgSignal },
					);
					const mergeBtn = ctx.ui.mountButton(
						mergeSlot,
						{
							label: "Importálás (összefésülés)",
							variant: "default",
							onClick: async () => {
								if (dialogImporting || dlgSignal.aborted) return;
								dialogImporting = true;
								dialogMutating += 1;
								mergeBtn.update({ label: "Importálás...", disabled: true });
								cancelBtn.update({ disabled: true });
								errEl.hidden = true;
								try {
									const next = await ctx.call<PlannerSnapshot>("import-question-bank", {
										mode: "merge",
										rawJson: area.value,
									});
									handle.dispose();
									if (!modalSignal.aborted) {
										callbacks.onSnapshotUpdated(next, "Kérdésbank sikeresen importálva.");
									}
									if (!disposed && !signal.aborted) {
										await loadQuestions();
									}
								} catch (err) {
									if (!dlgSignal.aborted) {
										dialogImporting = false;
										mergeBtn.update({ label: "Importálás (összefésülés)", disabled: false });
										cancelBtn.update({ disabled: false });
										errEl.textContent = formatErrorMessage(err);
										errEl.hidden = false;
									}
								} finally {
									dialogMutating -= 1;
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

	function renderInner(): void {
		if (disposed || signal.aborted) return;
		disposeWidgetHandles(innerMdHandles);
		innerAbort?.abort();
		innerAbort = new AbortController();
		const s = innerAbort.signal;
		innerHost.replaceChildren();

		if (localError) {
			innerHost.appendChild(createEl("div", { className: "ep-inline-error", text: localError }));
		}

		// Felső műveletsáv
		const topBar = createEl("div", { className: "ep-hero-head" });
		topBar.appendChild(
			createEl("span", {
				className: "ep-muted ep-small",
				text: `${currentContainerName} — valódi vizsgakérdések (Practice referencia-minták)`,
			}),
		);
		const btnGroup = createEl("div", { className: "ep-action-group" });
		const manualSlot = createEl("span");
		const expSlot = createEl("span");
		const impSlot = createEl("span");
		btnGroup.append(manualSlot, expSlot, impSlot);
		ctx.ui.mountButton(
			manualSlot,
			{ label: "Kézi kérdés", icon: STATIC_PLUS_SVG, variant: "outline", size: "xs", onClick: openManualQuestionDialog },
			{ signal: s },
		);
		const expBtn = ctx.ui.mountButton(
			expSlot,
			{
				label: exporting ? "Export..." : "Export",
				icon: STATIC_EXPORT_SVG,
				variant: "ghost",
				size: "xs",
				disabled: exporting,
				onClick: async () => {
					if (exporting || disposed || modalSignal.aborted) return;
					exporting = true;
					expBtn.update({ label: "Export...", disabled: true });
					try {
						const res = await ctx.call<ExportQuestionBankResult>("export-question-bank", {});
						if (disposed || modalSignal.aborted) return;
						await copyTextWithDialogFallback(ctx, "Kérdésbank export (.json)", res.json, modalSignal);
					} catch (err) {
						if (!disposed && !signal.aborted) callbacks.onError(err);
					} finally {
						exporting = false;
						if (!disposed && !signal.aborted) renderInner();
					}
				},
			},
			{ signal: s },
		);
		ctx.ui.mountButton(
			impSlot,
			{ label: "Import", icon: STATIC_IMPORT_SVG, variant: "ghost", size: "xs", onClick: openImportQuestionsDialog },
			{ signal: s },
		);
		topBar.appendChild(btnGroup);
		innerHost.appendChild(topBar);

		// Vizsgasor feltöltés (PDF/MD/TXT -> ctx.documents.toMarkdown) vagy beillesztés -> AI Predigest
		const uploadCard = createEl("div", { className: "ep-qbank-upload-card" });
		const fileRow = createEl("div", { className: "ep-qbank-file-row" });
		const fileInput = createEl("input", {
			className: "ep-sr-only",
			attrs: { type: "file", accept: ".pdf,.md,.txt,text/plain,text/markdown,application/pdf" },
		});
		fileInput.disabled = readingFile || extracting || saving;
		const fileLabelBtn = createEl(
			"label",
			{ className: "ep-file-picker-btn" },
			createEl("span", { text: readingFile ? "Fájl feldolgozása..." : "Fájl kiválasztása (PDF / MD / TXT)" }),
			fileInput,
		);
		const fileHint = createEl("span", {
			className: "ep-muted ep-small",
			text: sourceName ? `Forrás: ${sourceName}` : "Nincs fájl kiválasztva",
		});
		fileInput.addEventListener(
			"change",
			async () => {
				if (readingFile || extracting || saving || disposed || signal.aborted) return;
				const file = fileInput.files?.[0];
				if (!file) return;
				readingFile = true;
				localError = null;
				sourceName = file.name;
				renderInner();
				try {
					const converted = await ctx.documents.toMarkdown(file, { signal });
					if (disposed || signal.aborted) return;
					const md = converted.markdown?.trim() ?? "";
					if (!md) {
						localError =
							"A feltöltött PDF nem tartalmaz kiolvasható szöveget (szkennelt/OCR-mentes dokumentum). Másold be a kérdéseket kézzel az alábbi mezőbe!";
					} else {
						rawPaperText = md;
					}
				} catch (err) {
					if (!disposed && !signal.aborted) {
						localError = `${formatDocumentExtractionError(err)} Beillesztheted a szöveget közvetlenül az alábbi mezőbe is.`;
					}
				} finally {
					readingFile = false;
					if (!disposed && !signal.aborted) renderInner();
				}
			},
			{ signal: s },
		);
		fileRow.append(fileLabelBtn, fileHint);
		uploadCard.appendChild(fileRow);

		const paperArea = createEl("textarea", {
			className: "ep-textarea",
			attrs: {
				rows: "4",
				placeholder: "Illessz be ide egy korábbi vizsgasort — az AI kinyeri a valódi kérdéseket és hozzárendeli a tételeidhez (0 kitalált variáns).",
			},
		});
		paperArea.value = rawPaperText;
		paperArea.addEventListener(
			"input",
			() => {
				rawPaperText = paperArea.value;
			},
			{ signal: s },
		);
		uploadCard.appendChild(paperArea);

		const extractBar = createEl("div", { className: "ep-action-group" });
		const extractSlot = createEl("span");
		extractBar.appendChild(extractSlot);
		ctx.ui.mountButton(
			extractSlot,
			{
				label: extracting ? "Kinyerés folyamatban..." : "Kérdések kinyerése (AI)",
				icon: STATIC_SPARKLES_SVG,
				variant: "secondary",
				size: "sm",
				disabled: readingFile || extracting || saving,
				onClick: async () => {
					if (readingFile || extracting || saving || disposed || signal.aborted) return;
					if (!rawPaperText.trim()) {
						localError = "Illessz be vizsgasor szöveget vagy tölts fel egy fájlt előbb.";
						renderInner();
						return;
					}
					extracting = true;
					localError = null;
					renderInner();
					try {
						const res = await ctx.call<ExtractExamQuestionsResult>("extract-exam-questions", {
							containerId,
							rawText: rawPaperText,
							sourceName,
						});
						if (disposed || signal.aborted) return;
						preview = res;
						previewChecked = res.questions.map(() => true);
					} catch (err) {
						if (!disposed && !signal.aborted) localError = formatErrorMessage(err);
					} finally {
						extracting = false;
						if (!disposed && !signal.aborted) renderInner();
					}
				},
			},
			{ signal: s },
		);
		uploadCard.appendChild(extractBar);
		innerHost.appendChild(uploadCard);

		// Predigest előnézet jóváhagyáshoz
		if (preview) {
			const prevBox = createEl("div", { className: "ep-strategy-preview" });
			prevBox.appendChild(
				createEl("h4", {
					className: "ep-sub-title",
					text: `Kinyert kérdések előnézete (${preview.questions.length} db) · ${preview.modelUsed}`,
				}),
			);
			if (preview.styleProfile) {
				prevBox.appendChild(
					createEl("div", { className: "ep-small ep-muted", text: `Vizsgastílus: ${preview.styleProfile}` }),
				);
			}
			const list = createEl("div", { className: "ep-compact-list" });
			preview.questions.forEach((cand: ExtractedQuestionCandidate, idx: number) => {
				const row = createEl("label", { className: "ep-check-row ep-qbank-preview-row" });
				const cb = createEl("input", { attrs: { type: "checkbox" } });
				cb.checked = previewChecked[idx] ?? true;
				cb.addEventListener(
					"change",
					() => {
						previewChecked[idx] = cb.checked;
					},
					{ signal: s },
				);
				const tLabel = cand.targetKey ? targetTitleByKey.get(cand.targetKey) ?? cand.targetKey : "Nincs tételhez kötve";
				const textWrap = createEl("span", { className: "ep-small ep-rich-inline" });
				const qTextSpan = createEl("span", { className: "ep-rich-text" });
				mountRichText(qTextSpan, cand.text, ctx.ui.mountMarkdown, innerMdHandles, s);
				textWrap.append(
					qTextSpan,
					createEl("span", {
						className: "ep-muted",
						text: ` [${cand.questionType} · ${DIFFICULTY_LABEL[cand.difficulty]} · ${tLabel}]`,
					}),
				);
				row.append(cb, textWrap);
				list.appendChild(row);
			});
			prevBox.appendChild(list);

			const prevActions = createEl("div", { className: "ep-action-group" });
			const saveSlot = createEl("span");
			const discardSlot = createEl("span");
			prevActions.append(saveSlot, discardSlot);
			ctx.ui.mountButton(
				saveSlot,
				{
					label: saving ? "Mentés..." : "Kijelöltek mentése",
					variant: "default",
					size: "sm",
					disabled: saving || extracting || readingFile,
					onClick: async () => {
						if (saving || extracting || readingFile || !preview || disposed || signal.aborted) return;
						const chosen = preview.questions.filter((_, idx) => previewChecked[idx] !== false);
						if (chosen.length === 0) {
							localError = "Legalább egy kérdést jelölj ki mentéshez.";
							renderInner();
							return;
						}
						saving = true;
						localError = null;
						renderInner();
						try {
							const next = await ctx.call<PlannerSnapshot>("save-exam-questions", {
								containerId,
								items: chosen,
								styleProfile: preview.styleProfile,
								sourceName,
							});
							if (disposed || signal.aborted) return;
							preview = null;
							rawPaperText = "";
							callbacks.onSnapshotUpdated(next, `${chosen.length} vizsgakérdés elmentve.`);
							await loadQuestions();
						} catch (err) {
							if (!disposed && !signal.aborted) localError = formatErrorMessage(err);
						} finally {
							saving = false;
							if (!disposed && !signal.aborted) renderInner();
						}
					},
				},
				{ signal: s },
			);
			ctx.ui.mountButton(
				discardSlot,
				{
					label: "Elvetés",
					variant: "ghost",
					size: "sm",
					disabled: saving,
					onClick: () => {
						if (saving) return;
						preview = null;
						renderInner();
					},
				},
				{ signal: s },
			);
			prevBox.appendChild(prevActions);
			innerHost.appendChild(prevBox);
		}

		// Mentett kérdések listája + szerkeszthető kurzus vizsgastílus-profil (tiszta DOM API)
		if (loading && !loadedData) {
			innerHost.appendChild(createEl("div", { className: "ep-muted ep-small", text: "Kérdésbank betöltése..." }));
			return;
		}
		const savedQuestions: ExamQuestionItem[] = loadedData?.questions ?? [];

		const styleCard = createEl("div", { className: "ep-qbank-upload-card" });
		const styleHead = createEl("div", { className: "ep-hero-head" });
		styleHead.appendChild(
			createEl("span", { className: "ep-small", text: "Kurzus vizsgastílus-profil" }),
		);
		const styleCounter = createEl("span", {
			className: "ep-small ep-muted",
			text: `${styleProfileDraft.length} / ${MAX_STYLE_PROFILE_LEN}`,
		});
		styleHead.appendChild(styleCounter);
		styleCard.appendChild(styleHead);

		const styleArea = createEl("textarea", {
			className: "ep-textarea",
			attrs: {
				rows: "3",
				maxlength: String(MAX_STYLE_PROFILE_LEN),
				placeholder: "Írd le röviden a tantárgy vizsgastílusát (pl. rövid definíciók + 2 bizonyítási/számítási feladat, szigorú jelölés)...",
			},
		});
		styleArea.value = styleProfileDraft;
		styleCard.appendChild(styleArea);

		const styleActions = createEl("div", { className: "ep-action-group" });
		const styleSaveSlot = createEl("span");
		styleActions.appendChild(styleSaveSlot);
		const styleSaveBtn = ctx.ui.mountButton(
			styleSaveSlot,
			{
				label: savingStyleProfile ? "Mentés..." : "Mentés",
				variant: "outline",
				size: "xs",
				disabled: savingStyleProfile || styleProfileDraft.length > MAX_STYLE_PROFILE_LEN,
				onClick: async () => {
					if (savingStyleProfile || disposed || signal.aborted) return;
					savingStyleProfile = true;
					localError = null;
					renderInner();
					try {
						const next = await ctx.call<PlannerSnapshot>("update-style-profile", {
							containerId,
							styleProfile: styleProfileDraft,
						});
						if (disposed || signal.aborted) return;
						styleProfileDirty = false;
						savingStyleProfile = false;
						callbacks.onSnapshotUpdated(next, "Vizsgastílus-profil elmentve.");
						await loadQuestions();
					} catch (err) {
						if (!disposed && !signal.aborted) {
							localError = formatErrorMessage(err);
						}
					} finally {
						savingStyleProfile = false;
						if (!disposed && !signal.aborted) {
							renderInner();
						}
					}
				},
			},
			{ signal: s },
		);
		styleArea.addEventListener(
			"input",
			() => {
				styleProfileDraft = styleArea.value;
				styleProfileDirty = true;
				styleCounter.textContent = `${styleProfileDraft.length} / ${MAX_STYLE_PROFILE_LEN}`;
				styleSaveBtn.update({
					disabled: savingStyleProfile || styleProfileDraft.length > MAX_STYLE_PROFILE_LEN,
				});
			},
			{ signal: s },
		);
		styleCard.appendChild(styleActions);
		innerHost.appendChild(styleCard);

		if (savedQuestions.length === 0) {
			innerHost.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text: "Még nincs mentett vizsgakérdés ehhez a tantárgyhoz.",
				}),
			);
			return;
		}

		const savedList = createEl("div", { className: "ep-compact-list" });
		for (const q of savedQuestions) {
			const row = createEl("div", { className: "ep-compact-row" });
			const info = createEl("div", { className: "ep-qbank-item-info" });
			const qTextEl = createEl("div", { className: "ep-small ep-rich-text" });
			mountRichText(qTextEl, q.text, ctx.ui.mountMarkdown, innerMdHandles, s);
			info.appendChild(qTextEl);
			const meta = createEl("div", { className: "ep-hero-row-meta" });
			meta.append(
				createEl("span", { className: "ep-reason-pill", text: q.questionType }),
				createEl("span", { className: "ep-reason-pill", text: DIFFICULTY_LABEL[q.difficulty] }),
			);
			if (q.targetKey) {
				meta.appendChild(
					createEl("span", {
						className: "ep-source-tag",
						text: targetTitleByKey.get(q.targetKey) ?? q.targetKey,
					}),
				);
			}
			if (q.imageRef) {
				meta.appendChild(
					createEl("span", {
						className: "ep-source-tag",
						text: `Kép: ${q.imageRef}`,
						title: `plugin-asset://exam-planner/assets/${q.imageRef}`,
					}),
				);
			}
			if (q.sourceName) {
				meta.appendChild(createEl("span", { className: "ep-muted ep-small", text: q.sourceName }));
			}
			info.appendChild(meta);

			const delSlot = createEl("span");
			const isDeleting = deletingQuestionIds.has(q.id);
			const delBtn = ctx.ui.mountButton(
				delSlot,
				{
					label: isDeleting ? "Törlés..." : "Törlés",
					variant: "ghost",
					size: "xs",
					disabled: isDeleting,
					onClick: async () => {
						if (deletingQuestionIds.has(q.id) || disposed || signal.aborted) return;
						deletingQuestionIds.add(q.id);
						delBtn.update({ label: "Törlés...", disabled: true });
						try {
							const next = await ctx.call<PlannerSnapshot>("delete-exam-question", {
								questionId: q.id,
							});
							if (disposed || signal.aborted) return;
							callbacks.onSnapshotUpdated(next, "Vizsgakérdés törölve.");
							await loadQuestions();
						} catch (err) {
							if (!disposed && !signal.aborted) callbacks.onError(err);
						} finally {
							deletingQuestionIds.delete(q.id);
							if (!disposed && !signal.aborted) renderInner();
						}
					},
				},
				{ signal: s },
			);
			row.append(info, delSlot);
			savedList.appendChild(row);
		}
		innerHost.appendChild(savedList);
	}

	void loadQuestions();

	return {
		element: root,
		update(next: QuestionBankPanelUpdateProps): void {
			if (disposed || signal.aborted) return;
			const nameChanged = next.containerName !== currentContainerName;
			const targetListChanged = !targetsEqual(currentTargets, next.targets);
			if (nameChanged) {
				currentContainerName = next.containerName;
			}
			if (targetListChanged) {
				currentTargets = [...next.targets];
				targetTitleByKey = new Map(currentTargets.map((t) => [t.targetKey, t.title]));
			}
			if (
				next.expectedQuestionCount !== undefined &&
				loadedData !== null &&
				next.expectedQuestionCount !== loadedData.questions.length &&
				!loading &&
				!saving &&
				!savingStyleProfile &&
				!extracting &&
				!readingFile &&
				dialogMutating === 0 &&
				deletingQuestionIds.size === 0
			) {
				void loadQuestions();
				return;
			}
			if ((nameChanged || targetListChanged) && !loading) {
				renderInner();
			}
		},
		dispose(): void {
			if (disposed) return;
			disposed = true;
			signal.removeEventListener("abort", cleanupInner);
			cleanupInner();
			innerHost.replaceChildren();
		},
	};
}

/** v4.1 Karcsú Vizsgakérdés-Bank panel (0 ai_variant, tiszta DOM-építés; ctx.documents.toMarkdown + OCR fallback). */
export function renderQuestionBankPanel(
	ctx: PluginFrontendContext,
	containerId: string,
	containerName: string,
	targets: readonly QuestionBankTargetOption[],
	signal: AbortSignal,
	callbacks: QuestionBankPanelCallbacks,
): HTMLElement {
	return createQuestionBankController(ctx, containerId, containerName, targets, signal, callbacks).element;
}
