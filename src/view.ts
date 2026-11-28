import type { PluginFrontendContext } from "learnharness-plugin-api";
import { buildPracticePrompt, buildStudyPrompt, localTodayIso, parseBulkTopicLines } from "./planner.ts";
import { launchTopicSession } from "./session-launcher.ts";
import { formatDocumentExtractionError } from "./syllabus-extractor.ts";
import {
	CONFIDENCE_LEVELS,
	COURSE_COLOR_PALETTE,
	DEFAULT_BUFFER_DAYS,
	DEFAULT_DAILY_TARGET,
	TOPIC_STATUSES,
	type ApplyProgressProposalResult,
	type ConfidenceLevel,
	type Course,
	type DismissProgressProposalResult,
	type ExportBackupResult,
	type ExtractSyllabusTopicsResult,
	type PlannerSnapshot,
	type Topic,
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
	STATIC_SETTINGS_SVG,
	STATIC_SPARKLES_SVG,
	STATIC_TARGET_SVG,
	TOPIC_STATUS_META,
	copyTextWithDialogFallback,
	createEl,
	formatDaysUntilExam,
	formatErrorMessage,
} from "./ui-helpers.ts";

type ActiveTab = "focus" | "courses" | "timeline";

export function mountPlannerView(
	ctx: PluginFrontendContext,
	container: HTMLElement,
	mountSignal: AbortSignal,
): () => void {
	let snapshot: PlannerSnapshot | null = null;
	let activeTab: ActiveTab = "focus";
	let selectedCourseId: string | null = null;
	let topicSearch = "";
	let topicStatusFilter: "all" | TopicStatus = "all";
	let errorBanner: string | null = null;
	let infoBanner: string | null = null;
	let loading = true;

	let requestSeq = 0;
	let renderAbort: AbortController | null = null;
	let appEventDebounce: ReturnType<typeof setTimeout> | null = null;
	let infoTimer: ReturnType<typeof setTimeout> | null = null;
	const launchingTopicIds = new Set<string>();
	const busyProposalIds = new Set<string>();

	async function handleLaunchSession(topic: Topic, kind: "teach" | "practice"): Promise<void> {
		if (mountSignal.aborted || launchingTopicIds.has(topic.id)) return;
		launchingTopicIds.add(topic.id);
		errorBanner = null;
		render();
		try {
			await launchTopicSession(
				{
					call: (op, input) => ctx.call(op, input),
					openSession: (id) => ctx.app.openSession(id),
					todayIso: localTodayIso(),
					signal: mountSignal,
				},
				{ topicId: topic.id, kind },
			);
		} catch (error) {
			if (!mountSignal.aborted) setError(error);
		} finally {
			launchingTopicIds.delete(topic.id);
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
					todayIso: localTodayIso(),
				});
				if (!mountSignal.aborted) {
					adoptSnapshot(res.snapshot);
					showInfo(`Javaslat jóváhagyva: ${proposal.topicTitleSnapshot}`);
				}
			} else {
				const res = await ctx.call<DismissProgressProposalResult>("dismiss-progress-proposal", {
					proposalId: proposal.id,
					todayIso: localTodayIso(),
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
		infoBanner = message;
		if (infoTimer) clearTimeout(infoTimer);
		infoTimer = setTimeout(() => {
			if (mountSignal.aborted) return;
			infoBanner = null;
			render();
		}, 4000);
		render();
	}

	function setError(error: unknown): void {
		errorBanner = formatErrorMessage(error);
		render();
	}

	function adoptSnapshot(next: PlannerSnapshot): void {
		if (snapshot && next.state.revision < snapshot.state.revision) {
			return;
		}
		requestSeq += 1;
		snapshot = next;
		loading = false;
		if (selectedCourseId && !next.state.courses.some((c) => c.id === selectedCourseId)) {
			selectedCourseId = null;
		}
		if (!selectedCourseId && next.state.courses.length > 0) {
			selectedCourseId = next.state.courses[0]!.id;
		}
		render();
	}

	async function refreshState(): Promise<void> {
		if (mountSignal.aborted) return;
		const seq = ++requestSeq;
		try {
			const next = await ctx.call<PlannerSnapshot>("get-state", { todayIso: localTodayIso() });
			if (mountSignal.aborted || seq !== requestSeq) return;
			errorBanner = null;
			adoptSnapshot(next);
		} catch (error) {
			if (mountSignal.aborted || seq !== requestSeq) return;
			loading = false;
			setError(error);
		}
	}

	async function runMutation<T = PlannerSnapshot>(
		operation: string,
		payload: Record<string, unknown>,
		onSuccess?: (result: T) => void,
	): Promise<boolean> {
		if (mountSignal.aborted) return false;
		const seq = ++requestSeq;
		try {
			const result = await ctx.call<T>(operation, { ...payload, todayIso: localTodayIso() });
			if (mountSignal.aborted || seq !== requestSeq) return false;
			errorBanner = null;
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
					const root = createEl("div", { className: "ep-dialog" });
					root.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));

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
					dateInput.value = editing?.examDate ?? localTodayIso();

					const bufferInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "number", min: "0", max: "365", step: "1" },
					});
					bufferInput.value = String(editing?.bufferDays ?? DEFAULT_BUFFER_DAYS);

					const targetInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "number", min: "1", max: "100", step: "1" },
					});
					targetInput.value = String(editing?.dailyTarget ?? DEFAULT_DAILY_TARGET);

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

					const form = createEl("div", { className: "ep-form" });
					form.appendChild(createEl("label", { className: "ep-field" }, createEl("span", { text: "Tantárgy neve" }), nameInput));
					form.appendChild(createEl("label", { className: "ep-field" }, createEl("span", { text: "Vizsga dátuma" }), dateInput));

					const twoCol = createEl("div", { className: "ep-form-grid" });
					twoCol.appendChild(
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Ismétlési puffer (nap)" }), bufferInput),
					);
					twoCol.appendChild(
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Napi tételcél (db/nap)" }), targetInput),
					);
					form.appendChild(twoCol);
					form.appendChild(createEl("div", { className: "ep-field" }, createEl("span", { text: "Szín" }), paletteRow));
					root.appendChild(form);

					const footer = createEl("div", { className: "ep-dialog-footer" });
					const cancelSlot = createEl("span");
					const saveSlot = createEl("span");
					footer.append(cancelSlot, saveSlot);
					root.appendChild(footer);
					dialogContainer.appendChild(root);

					ctx.ui.mountButton(
						cancelSlot,
						{ label: "Mégse", variant: "ghost", onClick: () => dialogHandle.dispose() },
						{ signal: dialogSignal },
					);

					let saving = false;
					const saveBtn = ctx.ui.mountButton(
						saveSlot,
						{
							label: editing ? "Mentés" : "Létrehozás",
							variant: "default",
							onClick: async () => {
								if (saving) return;
								inlineError.hidden = true;
								const bufferDays = Number.parseInt(bufferInput.value, 10);
								const dailyTarget = Number.parseInt(targetInput.value, 10);
								saving = true;
								saveBtn.update({ disabled: true });
								requestSeq += 1;
								try {
									const next = await ctx.call<PlannerSnapshot>("save-course", {
										...(editing ? { id: editing.id } : {}),
										name: nameInput.value,
										color: hexInput.value.trim(),
										examDate: dateInput.value,
										bufferDays,
										dailyTarget,
										todayIso: localTodayIso(),
									});
									if (!mountSignal.aborted) {
										if (!editing && next.state.courses.length > 0) {
											selectedCourseId = next.state.courses[next.state.courses.length - 1]!.id;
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
										attrs: { type: "text", maxlength: "5000", placeholder: "Rövid jegyzet / alpontok (opcionális)" },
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
													todayIso: localTodayIso(),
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
												todayIso: localTodayIso(),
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
		const title = editing ? "Tétel szerkesztése és kapcsolatok" : `Új tétel — ${course.name}`;
		const dialogHandle = ctx.ui.openDialog(
			{
				title,
				content: (dialogContainer, dialogSignal) => {
					const root = createEl("div", { className: "ep-dialog ep-dialog-wide" });
					root.appendChild(createEl("h2", { className: "ep-dialog-title", text: title }));

					const inlineError = createEl("div", { className: "ep-inline-error" });
					inlineError.hidden = true;
					root.appendChild(inlineError);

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

					const confSelect = createEl("select", { className: "ep-select" });
					for (const lvl of CONFIDENCE_LEVELS) {
						const opt = createEl("option", { text: `${lvl} / 5`, attrs: { value: String(lvl) } });
						if (lvl === (editing?.confidence ?? 1)) opt.selected = true;
						confSelect.appendChild(opt);
					}

					const reviewedInput = createEl("input", {
						className: "ep-input",
						attrs: { type: "date" },
					});
					reviewedInput.value = editing?.lastReviewedAt ?? "";

					const notesInput = createEl("textarea", {
						className: "ep-textarea",
						attrs: { rows: "4", maxlength: "5000", placeholder: "Kulcspontok, buktatók, saját jegyzet..." },
					});
					notesInput.value = editing?.notes ?? "";

					// Kapcsolt LearnHarness sessionök (checkbox lista + megőrzi a törölt ID-kat is, ha a felhasználó nem veszi ki)
					const selectedSessions = new Set<string>(editing?.linkedSessionIds ?? []);
					const sessionsBox = createEl("div", { className: "ep-picker-box" });
					const knownSessionIds = new Set(currentSnapshot.availableSessions.map((s) => s.id));
					if (currentSnapshot.availableSessions.length === 0 && selectedSessions.size === 0) {
						sessionsBox.appendChild(createEl("span", { className: "ep-muted ep-small", text: "Még nincs mentett LearnHarness session." }));
					} else {
						for (const session of currentSnapshot.availableSessions) {
							const cb = createEl("input", { attrs: { type: "checkbox" } });
							cb.checked = selectedSessions.has(session.id);
							cb.addEventListener(
								"change",
								() => {
									if (cb.checked) selectedSessions.add(session.id);
									else selectedSessions.delete(session.id);
								},
								{ signal: dialogSignal },
							);
							const row = createEl(
								"label",
								{ className: "ep-check-row" },
								cb,
								createEl("span", { text: `${session.title} (${session.kind === "practice" ? "gyakorlás" : "tanítás"})` }),
							);
							sessionsBox.appendChild(row);
						}
						for (const missingId of [...selectedSessions]) {
							if (knownSessionIds.has(missingId)) continue;
							const cb = createEl("input", { attrs: { type: "checkbox" } });
							cb.checked = true;
							cb.addEventListener(
								"change",
								() => {
									if (cb.checked) selectedSessions.add(missingId);
									else selectedSessions.delete(missingId);
								},
								{ signal: dialogSignal },
							);
							sessionsBox.appendChild(
								createEl(
									"label",
									{ className: "ep-check-row ep-muted" },
									cb,
									createEl("span", { text: `Törölt session (${missingId})` }),
								),
							);
						}
					}

					// Kapcsolt tudásgráf fogalmak — hivatalos ctx.ui.mountKnowledgePicker!
					let selectedNodeIds: string[] = [...(editing?.linkedNodeIds ?? [])];
					const knowledgePickerHost = createEl("div", { className: "ep-knowledge-picker-host" });
					const knowledgeHandle = ctx.ui.mountKnowledgePicker(
						knowledgePickerHost,
						{
							value: selectedNodeIds,
							onChange: (nextIds) => {
								selectedNodeIds = [...nextIds];
								knowledgeHandle.update({ value: selectedNodeIds });
							},
						},
						{ signal: dialogSignal },
					);

					const form = createEl("div", { className: "ep-form" });
					form.appendChild(createEl("label", { className: "ep-field" }, createEl("span", { text: "Tétel címe" }), titleInput));
					const row3 = createEl("div", { className: "ep-form-grid-3" });
					row3.append(
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Státusz" }), statusSelect),
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Magabiztosság" }), confSelect),
						createEl("label", { className: "ep-field" }, createEl("span", { text: "Utoljára átnézve" }), reviewedInput),
					);
					form.appendChild(row3);
					form.appendChild(createEl("label", { className: "ep-field" }, createEl("span", { text: "Jegyzetek" }), notesInput));
					form.appendChild(
						createEl("div", { className: "ep-field" }, createEl("span", { text: "Kapcsolt LearnHarness sessionök" }), sessionsBox),
					);
					form.appendChild(
						createEl("div", { className: "ep-field" }, createEl("span", { text: "Kapcsolt tudásgráf fogalmak" }), knowledgePickerHost),
					);
					root.appendChild(form);

					const footer = createEl("div", { className: "ep-dialog-footer" });
					const cancelSlot = createEl("span");
					const saveSlot = createEl("span");
					footer.append(cancelSlot, saveSlot);
					root.appendChild(footer);
					dialogContainer.appendChild(root);

					ctx.ui.mountButton(
						cancelSlot,
						{ label: "Mégse", variant: "ghost", onClick: () => dialogHandle.dispose() },
						{ signal: dialogSignal },
					);

					let saving = false;
					const saveBtn = ctx.ui.mountButton(
						saveSlot,
						{
							label: editing ? "Mentés" : "Hozzáadás",
							variant: "default",
							onClick: async () => {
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
										confidence: Number.parseInt(confSelect.value, 10) as ConfidenceLevel,
										notes: notesInput.value,
										lastReviewedAt: reviewedInput.value ? reviewedInput.value : null,
										linkedSessionIds: [...selectedSessions],
										linkedNodeIds: selectedNodeIds,
										todayIso: localTodayIso(),
									});
									if (!mountSignal.aborted) adoptSnapshot(next);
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

					ctx.ui.mountButton(
						cancelSlot,
						{ label: "Mégse", variant: "ghost", onClick: () => dialogHandle.dispose() },
						{ signal: dialogSignal },
					);
					ctx.ui.mountButton(
						delSlot,
						{
							label: "Törlés",
							variant: "destructive",
							onClick: async () => {
								await onConfirm();
								dialogHandle.dispose();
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
							text: "Válassz egy exportált .json fájlt vagy illeszd be a tartalmát. Max. 2 MiB, 100 tantárgy, 5000 tétel.",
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
						attrs: { rows: "10", placeholder: '{"format":"learnharness-exam-planner-backup","version":1,...}' },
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
									const next = await ctx.call<PlannerSnapshot>("import-backup", {
										mode: modeSelect.value as "merge" | "replace",
										rawJson: textarea.value,
										todayIso: localTodayIso(),
									});
									if (!mountSignal.aborted) {
										adoptSnapshot(next);
										showInfo("Biztonsági mentés sikeresen importálva.");
									}
									dialogHandle.dispose();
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

		titleCol.appendChild(createEl("div", { className: "ep-topic-title", text: topic.title }));
		if (topic.notes.trim()) {
			titleCol.appendChild(createEl("div", { className: "ep-topic-notes-preview", text: topic.notes.trim() }));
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

		const confGroup = createEl("div", { className: "ep-conf-group", attrs: { role: "group", "aria-label": "Magabiztosság" } });
		for (const lvl of CONFIDENCE_LEVELS) {
			const btn = createEl("button", {
				className: `ep-conf-btn${lvl <= topic.confidence ? " ep-conf-active" : ""}`,
				text: String(lvl),
				title: `Magabiztosság: ${lvl}/5`,
				attrs: { type: "button" },
			});
			btn.addEventListener(
				"click",
				() => {
					void runMutation("save-topic", {
						id: topic.id,
						courseId: topic.courseId,
						title: topic.title,
						confidence: lvl,
					});
				},
				{ signal },
			);
			confGroup.appendChild(btn);
		}
		controls.appendChild(confGroup);

		const isLaunching = launchingTopicIds.has(topic.id);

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
				onClick: () => handleLaunchSession(topic, "teach"),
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
				title: "Új LearnHarness gyakorlási munkamenet indítása ehhez a tételhez",
				onClick: () => handleLaunchSession(topic, "practice"),
			},
			{ signal },
		);
		controls.appendChild(practiceSlot);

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
										const prompt = buildPracticePrompt(course, topic, metrics);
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

		// Kapcsolt sessionök, élő haladás-jelek, manuális és derivált (propositions-only) fogalmak
		if (enrichment) {
			const live = enrichment.live;
			const hasLinks =
				enrichment.resolvedSessions.length > 0 ||
				enrichment.resolvedNodes.length > 0 ||
				enrichment.resolvedDerivedNodes.length > 0 ||
				live.pendingProposalCount > 0 ||
				topic.lastReviewedAt !== null;

			if (hasLinks) {
				const linkRow = createEl("div", { className: "ep-links-row" });

				if (topic.lastReviewedAt) {
					linkRow.appendChild(
						createEl("span", { className: "ep-meta-pill", text: `Átnézve: ${topic.lastReviewedAt}` }),
					);
				}

				if (live.activeBusy) {
					const busySlot = createEl("span");
					ctx.ui.mountBadge(busySlot, { text: "Aktív chat", color: "#3b82f6" }, { signal });
					linkRow.appendChild(busySlot);
				}
				if (live.totalMessages > 0) {
					linkRow.appendChild(
						createEl("span", { className: "ep-meta-pill", text: `${live.totalMessages} üzenet` }),
					);
				}
				if (live.totalUniquePropositionCount > 0) {
					linkRow.appendChild(
						createEl("span", {
							className: "ep-meta-pill",
							text: `${live.totalUniquePropositionCount} állítás`,
						}),
					);
				}
				if (live.needsPracticeHint) {
					const hintSlot = createEl("span");
					ctx.ui.mountBadge(hintSlot, { text: "Gyakorlás javasolt", color: "var(--lh-warning)" }, { signal });
					linkRow.appendChild(hintSlot);
				}
				if (live.pendingProposalCount > 0) {
					const propSlot = createEl("span");
					ctx.ui.mountBadge(
						propSlot,
						{ text: `${live.pendingProposalCount} függő AI javaslat`, color: "var(--lh-warning)" },
						{ signal },
					);
					linkRow.appendChild(propSlot);
				}

				for (const sess of enrichment.resolvedSessions) {
					if (sess.missing) {
						const slot = createEl("span");
						ctx.ui.mountBadge(
							slot,
							{ text: `Törölt session (${sess.id.slice(0, 8)})`, color: "var(--lh-warning)" },
							{ signal },
						);
						linkRow.appendChild(slot);
					} else {
						const kindTag = sess.kind === "practice" ? "Gyakorlás" : "Tanulás";
						const btn = createEl("button", {
							className: "ep-link-chip",
							text: `${kindTag}: ${sess.title ?? sess.id}${sess.messageCount > 0 ? ` (${sess.messageCount})` : ""}`,
							title: "Megnyitás a LearnHarness-ben",
							attrs: { type: "button" },
						});
						btn.addEventListener("click", () => ctx.app.openSession(sess.id), { signal });
						linkRow.appendChild(btn);
					}
				}

				const manualNodeIds = new Set(topic.linkedNodeIds);
				for (const node of enrichment.resolvedNodes) {
					const slot = createEl("span");
					ctx.ui.mountBadge(
						slot,
						node.missing
							? { text: `Törölt fogalom (${node.id.slice(0, 8)})`, color: "var(--lh-warning)" }
							: { text: `Fogalom: ${node.name ?? node.id}`, color: "var(--lh-accent)" },
						{ signal },
					);
					linkRow.appendChild(slot);
				}

				for (const derived of enrichment.resolvedDerivedNodes) {
					if (manualNodeIds.has(derived.id)) continue;
					const slot = createEl("span");
					ctx.ui.mountBadge(
						slot,
						{ text: `Sessionből: ${derived.name ?? derived.id}` },
						{ signal },
					);
					linkRow.appendChild(slot);
				}

				card.appendChild(linkRow);
			}
		}

		return card;
	}

	function renderFocusTab(snap: PlannerSnapshot, signal: AbortSignal): HTMLElement {
		const section = createEl("section", { className: "ep-section" });
		if (snap.state.courses.length === 0) {
			const empty = createEl("div", { className: "ep-empty-state" });
			empty.appendChild(createEl("h3", { text: "Még nincs felvett vizsgatárgyad" }));
			empty.appendChild(
				createEl("p", {
					className: "ep-muted",
					text: "Add hozzá az első tantárgyat a vizsgaidőponttal, majd másold be a tételsort — a tervező automatikusan kiszámolja a napi kvótát és a mai fókuszt.",
				}),
			);
			const btnSlot = createEl("div");
			ctx.ui.mountButton(
				btnSlot,
				{
					label: "Első tantárgy felvétele",
					icon: STATIC_PLUS_SVG,
					variant: "default",
					onClick: () => openCourseDialog(null),
				},
				{ signal },
			);
			empty.appendChild(btnSlot);
			section.appendChild(empty);
			return section;
		}

		if (snap.todayFocus.length === 0) {
			const empty = createEl("div", { className: "ep-empty-state" });
			empty.appendChild(createEl("h3", { text: "Mára nincs nyitott fókusz-tétel" }));
			empty.appendChild(
				createEl("p", {
					className: "ep-muted",
					text: "Minden aktív vizsgád kész van, vagy még nem adtál hozzá tételeket a közelgő vizsgákhoz.",
				}),
			);
			section.appendChild(empty);
			return section;
		}

		section.appendChild(
			createEl("p", {
				className: "ep-muted ep-section-hint",
				text: `A mai (${snap.todayIso}) prioritizált sorrended a vizsgaidőpontok, az ismétlési puffer-ablakok és a magabiztossági szintek alapján:`,
			}),
		);

		const courseMap = new Map(snap.state.courses.map((c) => [c.id, c]));
		const list = createEl("div", { className: "ep-topic-list" });
		for (const item of snap.todayFocus) {
			const course = courseMap.get(item.courseId);
			if (!course) continue;
			list.appendChild(renderTopicRow(course, item.topic, snap, signal, true));
		}
		section.appendChild(list);
		return section;
	}

	function renderCoursesTab(snap: PlannerSnapshot, signal: AbortSignal): HTMLElement {
		const layout = createEl("div", { className: "ep-courses-layout" });

		if (snap.state.courses.length === 0) {
			return renderFocusTab(snap, signal);
		}

		const sortedCourses = [...snap.state.courses].sort((a, b) => a.examDate.localeCompare(b.examDate));
		const sidebar = createEl("div", { className: "ep-course-list" });

		for (const course of sortedCourses) {
			const metrics = snap.metricsByCourse[course.id];
			const isSelected = course.id === selectedCourseId;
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
					selectedCourseId = course.id;
					render();
				},
				{ signal },
			);
			cardHeader.appendChild(selectBtn);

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
						ctx.ui.openMenu(
							menuAnchor,
							{
								label: course.name,
								items: [
									{
										key: "edit",
										label: "Tantárgy szerkesztése",
										onSelect: () => openCourseDialog(course),
									},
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

				if (metrics.inBufferWindow && metrics.remainingTopics > 0) {
					const bufSlot = createEl("span");
					ctx.ui.mountBadge(bufSlot, { text: "Puffer ablak", color: "var(--lh-error)" }, { signal });
					badgeRow.appendChild(bufSlot);
				}

				badgeRow.appendChild(
					createEl("span", {
						className: "ep-muted ep-small",
						text: `${metrics.understoodTopics}/${metrics.totalTopics} kész • ${metrics.dailyQuota}/nap (cél: ${course.dailyTarget})`,
					}),
				);
				card.appendChild(badgeRow);

				const courseLive = snap.liveSummaryByCourse[course.id];
				if (courseLive && (courseLive.linkedSessionCount > 0 || courseLive.uniquePropositionCount > 0 || courseLive.pendingProposalCount > 0)) {
					const liveParts: string[] = [];
					if (courseLive.linkedSessionCount > 0) liveParts.push(`${courseLive.linkedSessionCount} session`);
					if (courseLive.uniquePropositionCount > 0) liveParts.push(`${courseLive.uniquePropositionCount} állítás`);
					if (courseLive.pendingProposalCount > 0) liveParts.push(`${courseLive.pendingProposalCount} javaslat`);
					card.appendChild(createEl("div", { className: "ep-muted ep-small", text: liveParts.join(" • ") }));
				}

				const progressTrack = createEl("div", { className: "ep-progress-track" });
				const progressFill = createEl("div", { className: "ep-progress-fill" });
				progressFill.style.width = `${metrics.progressPct}%`;
				progressFill.style.backgroundColor = course.color;
				progressTrack.appendChild(progressFill);
				card.appendChild(progressTrack);
			}

			sidebar.appendChild(card);
		}

		layout.appendChild(sidebar);

		// Kiválasztott tantárgy tételpanele
		const selectedCourse =
			snap.state.courses.find((c) => c.id === selectedCourseId) ?? sortedCourses[0]!;
		const selectedMetrics = snap.metricsByCourse[selectedCourse.id];
		const detail = createEl("div", { className: "ep-course-detail" });

		const detailHeader = createEl("div", { className: "ep-detail-header" });
		const titleBlock = createEl("div");
		titleBlock.appendChild(createEl("h2", { className: "ep-detail-title", text: selectedCourse.name }));
		if (selectedMetrics) {
			const selectedLive = snap.liveSummaryByCourse[selectedCourse.id];
			const liveText =
				selectedLive && (selectedLive.linkedSessionCount > 0 || selectedLive.uniquePropositionCount > 0)
					? ` • Élő: ${selectedLive.studiedTopicsCount} tanult, ${selectedLive.practicedTopicsCount} gyakorolt, ${selectedLive.uniquePropositionCount} állítás`
					: "";
			titleBlock.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text: `Vizsga: ${selectedCourse.examDate} (${formatDaysUntilExam(selectedMetrics.daysUntilExam)}) • Puffer: ${selectedCourse.bufferDays} nap • Hatékony tanulási napok: ${selectedMetrics.effectiveStudyDays} • Napi kvóta: ${selectedMetrics.dailyQuota} tétel${liveText}`,
				}),
			);
		}
		detailHeader.appendChild(titleBlock);

		const detailActions = createEl("div", { className: "ep-action-group" });
		const bulkSlot = createEl("span");
		const addTopicSlot = createEl("span");
		detailActions.append(bulkSlot, addTopicSlot);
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
							: "Ehhez a tantárgyhoz még nincs felvett tétel. Használd a „Tételsor bemásolása” vagy az „Új tétel” gombot!",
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
		return layout;
	}

	function renderTimelineTab(snap: PlannerSnapshot, signal: AbortSignal): HTMLElement {
		const section = createEl("section", { className: "ep-section" });
		if (snap.state.courses.length === 0) {
			return renderFocusTab(snap, signal);
		}

		const sorted = [...snap.state.courses].sort((a, b) => a.examDate.localeCompare(b.examDate));
		const list = createEl("div", { className: "ep-timeline" });

		for (const course of sorted) {
			const metrics = snap.metricsByCourse[course.id];
			if (!metrics) continue;

			const row = createEl("div", { className: "ep-timeline-item" });
			row.style.borderLeftColor = course.color;

			const dateCol = createEl("div", { className: "ep-timeline-date" });
			dateCol.appendChild(createEl("div", { className: "ep-mono ep-timeline-iso", text: course.examDate }));
			dateCol.appendChild(createEl("div", { className: "ep-muted ep-small", text: formatDaysUntilExam(metrics.daysUntilExam) }));

			const bodyCol = createEl("div", { className: "ep-timeline-body" });
			const head = createEl("div", { className: "ep-timeline-head" });
			head.appendChild(createEl("strong", { text: course.name }));
			const paceSlot = createEl("span");
			ctx.ui.mountBadge(
				paceSlot,
				{
					text: PACE_STATUS_META[metrics.paceStatus].label,
					color: PACE_STATUS_META[metrics.paceStatus].color,
				},
				{ signal },
			);
			head.appendChild(paceSlot);
			bodyCol.appendChild(head);

			bodyCol.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text: `Haladás: ${metrics.understoodTopics}/${metrics.totalTopics} (${metrics.progressPct}%) • Hátralévő: ${metrics.remainingTopics} • Napi kvóta: ${metrics.dailyQuota} tétel/nap • Puffer: ${course.bufferDays} nap • Átlag magabiztosság: ${metrics.averageConfidence}/5`,
				}),
			);

			const track = createEl("div", { className: "ep-progress-track" });
			const fill = createEl("div", { className: "ep-progress-fill" });
			fill.style.width = `${metrics.progressPct}%`;
			fill.style.backgroundColor = course.color;
			track.appendChild(fill);
			bodyCol.appendChild(track);

			const openBtnSlot = createEl("span");
			ctx.ui.mountButton(
				openBtnSlot,
				{
					label: "Tételek",
					variant: "outline",
					size: "sm",
					onClick: () => {
						selectedCourseId = course.id;
						activeTab = "courses";
						render();
					},
				},
				{ signal },
			);

			row.append(dateCol, bodyCol, openBtnSlot);
			list.appendChild(row);
		}

		section.appendChild(list);
		return section;
	}

	function render(): void {
		if (mountSignal.aborted) return;

		const activeEl = document.activeElement;
		let restoreSearchSelection: { start: number | null; end: number | null } | null = null;
		if (activeEl instanceof HTMLInputElement && activeEl.dataset.epSearch === "true") {
			restoreSearchSelection = { start: activeEl.selectionStart, end: activeEl.selectionEnd };
		}

		// Per-render child AbortController: replaceChildren() előtt minden előző widget/listener megszakítása!
		renderAbort?.abort();
		renderAbort = new AbortController();
		const signal = renderAbort.signal;

		container.replaceChildren();

		const root = createEl("div", { className: "ep-root" });

		// Fejléc
		const header = createEl("header", { className: "ep-header" });
		const headerTitle = createEl("div");
		headerTitle.appendChild(createEl("h1", { className: "ep-title", text: "Vizsgatervező" }));
		headerTitle.appendChild(
			createEl("p", {
				className: "ep-muted ep-small",
				text: snapshot ? `Mai nap: ${snapshot.todayIso}` : "Ütemterv betöltése...",
			}),
		);
		header.appendChild(headerTitle);

		const headerActions = createEl("div", { className: "ep-action-group" });
		const addCourseSlot = createEl("span");
		const settingsSlot = createEl("span");
		const exportSlot = createEl("span");
		const importSlot = createEl("span");
		headerActions.append(addCourseSlot, settingsSlot, exportSlot, importSlot);

		ctx.ui.mountButton(
			addCourseSlot,
			{
				label: "Új tantárgy",
				icon: STATIC_PLUS_SVG,
				variant: "default",
				size: "sm",
				onClick: () => openCourseDialog(null),
			},
			{ signal },
		);
		ctx.ui.mountButton(
			settingsSlot,
			{
				label: "AI beállítások",
				icon: STATIC_SETTINGS_SVG,
				variant: "outline",
				size: "sm",
				onClick: () => ctx.app.openSettings(),
			},
			{ signal },
		);
		ctx.ui.mountButton(
			exportSlot,
			{
				label: "Export",
				icon: STATIC_EXPORT_SVG,
				variant: "outline",
				size: "sm",
				onClick: () => openExportDialog(),
			},
			{ signal },
		);
		ctx.ui.mountButton(
			importSlot,
			{
				label: "Import",
				icon: STATIC_IMPORT_SVG,
				variant: "outline",
				size: "sm",
				onClick: () => openImportDialog(),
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
			textBox.appendChild(
				createEl("strong", { text: "Sérült adatfájl helyreállítva" }),
			);
			textBox.appendChild(
				createEl("div", {
					className: "ep-small",
					text: `Az előző adatfájl mentve lett ide: ${warn.corruptBackupFile} (${warn.reason}). Friss üres állapot indult.`,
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

		if (errorBanner) {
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
						render();
					},
				},
				{ signal },
			);
			errEl.appendChild(closeSlot);
			root.appendChild(errEl);
		}

		if (infoBanner) {
			root.appendChild(createEl("div", { className: "ep-banner ep-banner-info", text: infoBanner }));
		}

		// Függő AI javaslatok kompakt sávja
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
						text: `${prop.courseNameSnapshot} · ${prop.topicTitleSnapshot}: ${TOPIC_STATUS_META[prop.beforeStatus].label} (${prop.beforeConfidence}/5) → ${TOPIC_STATUS_META[prop.proposedStatus].label} (${prop.proposedConfidence}/5)`,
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
			root.appendChild(createEl("div", { className: "ep-muted ep-loading", text: "Vizsgatervező betöltése..." }));
			container.appendChild(root);
			return;
		}

		if (!snapshot) {
			container.appendChild(root);
			return;
		}

		// Összefoglaló kártyák
		const totalTopics = snapshot.state.topics.length;
		const understoodCount = snapshot.state.topics.filter((t) => t.status === "understood").length;
		const reviewCount = snapshot.state.topics.filter((t) => t.status === "needs_review").length;

		const statsRow = createEl("div", { className: "ep-stats-row" });
		const makeStat = (label: string, value: string) =>
			createEl(
				"div",
				{ className: "ep-stat-card" },
				createEl("div", { className: "ep-stat-value", text: value }),
				createEl("div", { className: "ep-stat-label ep-muted", text: label }),
			);
		statsRow.append(
			makeStat("Tantárgyak", String(snapshot.state.courses.length)),
			makeStat("Értett tételek", `${understoodCount} / ${totalTopics}`),
			makeStat("Ismétlendő", String(reviewCount)),
			makeStat("Mai fókusz", `${snapshot.todayFocus.length} tétel`),
		);
		root.appendChild(statsRow);

		// Fülek (Tabs)
		const tabs = createEl("nav", { className: "ep-tabs", attrs: { role: "tablist" } });
		const tabDefs: Array<{ id: ActiveTab; label: string }> = [
			{ id: "focus", label: `Mai fókusz (${snapshot.todayFocus.length})` },
			{ id: "courses", label: `Tantárgyak & Tételek (${snapshot.state.courses.length})` },
			{ id: "timeline", label: "Vizsgaidőrend" },
		];
		for (const tab of tabDefs) {
			const btn = createEl("button", {
				className: `ep-tab${activeTab === tab.id ? " ep-tab-active" : ""}`,
				text: tab.label,
				attrs: { type: "button", role: "tab", "aria-selected": String(activeTab === tab.id) },
			});
			btn.addEventListener(
				"click",
				() => {
					activeTab = tab.id;
					render();
				},
				{ signal },
			);
			tabs.appendChild(btn);
		}
		root.appendChild(tabs);

		// Aktív fül tartalma
		if (activeTab === "focus") {
			root.appendChild(renderFocusTab(snapshot, signal));
		} else if (activeTab === "courses") {
			root.appendChild(renderCoursesTab(snapshot, signal));
		} else {
			root.appendChild(renderTimelineTab(snapshot, signal));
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
		}
	}

	const onMountAbort = () => {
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
			void refreshState();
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
