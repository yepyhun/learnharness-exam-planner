import type { PluginFrontendContext } from "learnharness-plugin-api";
import { localTodayIso } from "./planner.ts";
import { launchCourseMockSession } from "./session-launcher.ts";
import {
	COURSE_MOCK_MISTAKES_MAX_ENTRIES,
	type CourseMockMetadataResult,
	type CourseMockMistakeWindow,
	type CourseMockMode,
	type CourseMockPreset,
	type CourseMockQuestionCount,
	type CourseMockTopicMeta,
	type PlannerSnapshot,
	type PrepareCourseMockLaunchResult,
} from "./types.ts";
import {
	STATIC_COPY_SVG,
	STATIC_TARGET_SVG,
	TOPIC_STATUS_META,
	copyTextWithDialogFallback,
	createEl,
	formatDaysUntilExam,
	formatErrorMessage,
} from "./ui-helpers.ts";

export function computePresetTopicIds(
	topics: readonly CourseMockTopicMeta[],
	preset: CourseMockPreset,
): string[] {
	if (topics.length === 0) return [];
	if (preset === "all_course") {
		return topics.map((t) => t.topicId);
	}
	if (preset === "all_studied") {
		const studied = topics.filter((t) => t.hasStudyActivity);
		return (studied.length > 0 ? studied : topics).map((t) => t.topicId);
	}
	// weak_and_mistakes
	const weak = topics.filter((t) => t.isWeak);
	if (weak.length > 0) {
		return weak.map((t) => t.topicId);
	}
	const studied = topics.filter((t) => t.hasStudyActivity);
	const pool = studied.length > 0 ? studied : topics;
	return [...pool]
		.sort((a, b) => b.weaknessScore - a.weaknessScore || a.order - b.order)
		.slice(0, Math.min(8, pool.length))
		.map((t) => t.topicId);
}

export function computeMockPreviewCounts(
	meta: CourseMockMetadataResult,
	selectedTopicIds: ReadonlySet<string>,
	mistakeWindow: CourseMockMistakeWindow,
): { topicCount: number; mistakeCount: number; questionCount: number } {
	const topicCount = selectedTopicIds.size;
	if (topicCount === 0) {
		return { topicCount: 0, mistakeCount: 0, questionCount: 0 };
	}

	let mistakeCount = 0;
	if (mistakeWindow !== "off") {
		const seenIds = new Set<string>();
		for (const item of meta.mistakeIndex) {
			if (seenIds.has(item.id)) continue;
			const windowOk = mistakeWindow === "active_only" ? item.active : item.active || item.inWindow14d;
			if (!windowOk) continue;
			const inScope = item.courseWide || item.topicIds.some((tid) => selectedTopicIds.has(tid));
			if (!inScope) continue;
			seenIds.add(item.id);
			mistakeCount += 1;
		}
	}

	let topicQuestionSum = 0;
	for (const topic of meta.topics) {
		if (selectedTopicIds.has(topic.topicId)) {
			topicQuestionSum += topic.questionCount;
		}
	}
	const questionCount = topicQuestionSum + meta.courseUnlinkedQuestionCount;
	return { topicCount, mistakeCount, questionCount };
}

export function buildBaselineCourseMockMetadata(
	snap: PlannerSnapshot,
	courseId: string,
): CourseMockMetadataResult {
	const course = snap.state.courses.find((c) => c.id === courseId);
	const metrics = course ? snap.metricsByCourse[course.id] : undefined;
	const daysUntilExam = metrics?.daysUntilExam ?? 0;
	const projections = snap.smartDashboard?.projectionsByKey ?? {};
	const qByTarget = snap.questionBankSummary?.questionCountByTargetKey ?? {};
	const targetRetention = snap.practiceSettings?.targetRetention ?? 0.9;

	const courseTopics = snap.state.topics
		.filter((t) => t.courseId === courseId)
		.sort((a, b) => a.order - b.order);

	const topics: CourseMockTopicMeta[] = courseTopics.map((topic) => {
		const targetKey = `topic:${topic.id}`;
		const proj = projections[targetKey];
		const rExamSkip = proj?.rExamSkip ?? null;
		const rToday = proj?.rToday ?? null;
		const activeMistakeCount = proj?.activeMistakeCount ?? 0;
		const openRetestCount = proj?.openRetestCount ?? 0;
		const reps = proj?.reps ?? 0;
		const hasStudyActivity =
			topic.status !== "not_started" ||
			topic.confidence > 1 ||
			reps > 0 ||
			(proj !== undefined && proj.lifecycle !== "unstarted");
		const isWeak =
			topic.status === "needs_review" ||
			(hasStudyActivity && topic.confidence <= 5) ||
			activeMistakeCount > 0 ||
			openRetestCount > 0 ||
			(rExamSkip !== null && rExamSkip < targetRetention);

		const statusW =
			topic.status === "needs_review" ? 4 : topic.status === "in_progress" ? 3 : topic.status === "not_started" ? 1.5 : 0.5;
		const weaknessScore = Number(
			(
				statusW +
				((10 - topic.confidence) / 9) * 2 +
				(activeMistakeCount > 0 ? 1.5 : 0) +
				(openRetestCount > 0 ? 1 : 0) +
				(rExamSkip !== null ? Math.max(0, 1 - rExamSkip) * 2 : 0)
			).toFixed(4),
		);

		return {
			topicId: topic.id,
			targetKey,
			title: topic.title,
			order: topic.order,
			status: topic.status,
			confidence: topic.confidence,
			rExamSkip,
			rToday,
			activeMistakeCount,
			recentWindowMistakeCount: 0,
			openRetestCount,
			questionCount: qByTarget[targetKey] ?? 0,
			examYieldBoost: 1.0,
			weaknessScore,
			hasStudyActivity,
			isWeak,
		};
	});

	const hasStudied = topics.some((t) => t.hasStudyActivity);
	const hasStudiedWeak = topics.some((t) => t.hasStudyActivity && t.isWeak);
	const recommendedPreset: CourseMockPreset = hasStudiedWeak
		? "weak_and_mistakes"
		: hasStudied
			? "all_studied"
			: "all_course";
	const recommendedMode: CourseMockMode = daysUntilExam <= 3 ? "strict" : "learner";

	return {
		courseId: course?.id ?? courseId,
		courseName: course?.name ?? "",
		examDate: course?.examDate ?? "",
		daysUntilExam,
		topics,
		mistakeIndex: [],
		courseUnlinkedQuestionCount: 0,
		hasStyleProfile: Boolean(course && snap.questionBankSummary?.styleProfileByContainer?.[course.id]),
		recommendedPreset,
		recommendedMode,
	};
}

export interface OpenCourseMockDialogOptions {
	snapshot: PlannerSnapshot;
	initialCourseId: string;
	signal: AbortSignal;
	onShowInfo: (msg: string) => void;
	onError: (err: unknown) => void;
	onLaunched?: () => void;
}

export function openCourseMockDialog(
	ctx: PluginFrontendContext,
	opts: OpenCourseMockDialogOptions,
): void {
	const coursesWithTopics = opts.snapshot.state.courses
		.filter((c) => opts.snapshot.state.topics.some((t) => t.courseId === c.id))
		.sort((a, b) => a.examDate.localeCompare(b.examDate) || a.name.localeCompare(b.name, "hu"));

	if (coursesWithTopics.length === 0) return;

	const initialCourse =
		coursesWithTopics.find((c) => c.id === opts.initialCourseId) ?? coursesWithTopics[0]!;

	const handle = ctx.ui.openDialog(
		{
			title: "Vizsga-főpróba (Practice)",
			content: (container, dialogSignal) => {
				let currentCourseId = initialCourse.id;
				let meta: CourseMockMetadataResult = buildBaselineCourseMockMetadata(opts.snapshot, currentCourseId);
				let activePreset: CourseMockPreset | null = meta.recommendedPreset;
				let selectedIds = new Set<string>(computePresetTopicIds(meta.topics, meta.recommendedPreset));
				let questionCount: CourseMockQuestionCount = 8;
				let mode: CourseMockMode = meta.recommendedMode;
				let mistakeWindow: CourseMockMistakeWindow = "active_14d";
				let loadingMeta = true;
				let busyAction: "launch" | "copy" | null = null;
				let inlineError: string | null = null;
				let requestSeq = 0;

				let renderAbort: AbortController | null = null;
				const root = createEl("div", { className: "ep-dialog ep-mock-dialog" });
				container.appendChild(root);

				const cleanupRender = () => {
					renderAbort?.abort();
					renderAbort = null;
				};
				dialogSignal.addEventListener("abort", cleanupRender, { once: true });

				async function fetchMetadataForCourse(courseId: string, resetSelection: boolean): Promise<void> {
					const seq = ++requestSeq;
					loadingMeta = true;
					inlineError = null;
					renderDialog();
					try {
						const fetched = await ctx.call<CourseMockMetadataResult>("get-course-mock-metadata", {
							courseId,
							todayIso: localTodayIso(),
						});
						if (dialogSignal.aborted || seq !== requestSeq) return;
						meta = fetched;
						loadingMeta = false;
						if (resetSelection) {
							activePreset = fetched.recommendedPreset;
							selectedIds = new Set(computePresetTopicIds(fetched.topics, fetched.recommendedPreset));
							mode = fetched.recommendedMode;
						} else if (activePreset !== null) {
							selectedIds = new Set(computePresetTopicIds(fetched.topics, activePreset));
						}
						renderDialog();
					} catch (err) {
						if (dialogSignal.aborted || seq !== requestSeq) return;
						loadingMeta = false;
						inlineError = formatErrorMessage(err);
						renderDialog();
					}
				}

				async function handleCopyPrompt(): Promise<void> {
					if (dialogSignal.aborted || busyAction !== null || selectedIds.size === 0) return;
					busyAction = "copy";
					inlineError = null;
					renderDialog();
					try {
						const prepared = await ctx.call<PrepareCourseMockLaunchResult>("prepare-course-mock-launch", {
							courseId: currentCourseId,
							topicIds: [...selectedIds],
							questionCount,
							mode,
							mistakeWindow,
							recordUsage: false,
							todayIso: localTodayIso(),
						});
						if (dialogSignal.aborted) return;
						const res = await copyTextWithDialogFallback(
							ctx,
							`Főpróba prompt — ${meta.courseName}`,
							prepared.prompt,
							dialogSignal,
						);
						if (res === "copied") {
							opts.onShowInfo("Főpróba prompt a vágólapra másolva.");
						}
					} catch (err) {
						if (!dialogSignal.aborted) {
							inlineError = formatErrorMessage(err);
						}
					} finally {
						busyAction = null;
						if (!dialogSignal.aborted) renderDialog();
					}
				}

				async function handleLaunch(): Promise<void> {
					if (dialogSignal.aborted || busyAction !== null || selectedIds.size === 0) return;
					busyAction = "launch";
					inlineError = null;
					renderDialog();
					try {
						await launchCourseMockSession(
							{
								call: (op, input) => ctx.call(op, input),
								openSession: (id) => ctx.app.openSession(id),
								todayIso: localTodayIso(),
								signal: dialogSignal,
							},
							{
								courseId: currentCourseId,
								topicIds: [...selectedIds],
								questionCount,
								mode,
								mistakeWindow,
							},
						);
						if (!dialogSignal.aborted) {
							opts.onLaunched?.();
							handle.dispose();
						}
					} catch (err) {
						if (!dialogSignal.aborted) {
							inlineError = formatErrorMessage(err);
							opts.onError(err);
						}
					} finally {
						busyAction = null;
						if (!dialogSignal.aborted) renderDialog();
					}
				}

				function renderDialog(): void {
					if (dialogSignal.aborted) return;
					cleanupRender();
					renderAbort = new AbortController();
					const sig = renderAbort.signal;

					const nodes: HTMLElement[] = [];

					// 1. Header + optional course selector + exam countdown
					const header = createEl("div", { className: "ep-mock-header" });
					header.appendChild(
						createEl("h2", {
							className: "ep-dialog-title",
							text: `Vizsga-főpróba — ${meta.courseName}`,
						}),
					);
					header.appendChild(
						createEl("div", {
							className: "ep-muted ep-small",
							text: `Vizsga: ${meta.examDate} · ${formatDaysUntilExam(meta.daysUntilExam)}`,
						}),
					);
					if (coursesWithTopics.length > 1) {
						const courseRow = createEl("label", { className: "ep-field ep-mock-course-field" });
						courseRow.appendChild(createEl("span", { className: "ep-small ep-muted", text: "Tantárgy" }));
						const courseSelect = createEl("select", { className: "ep-select" });
						for (const c of coursesWithTopics) {
							const opt = createEl("option", { text: `${c.name} (${c.examDate})`, attrs: { value: c.id } });
							if (c.id === currentCourseId) opt.selected = true;
							courseSelect.appendChild(opt);
						}
						courseSelect.value = currentCourseId;
						courseSelect.disabled = busyAction !== null;
						courseSelect.addEventListener(
							"change",
							() => {
								const nextId = courseSelect.value;
								if (!nextId || nextId === currentCourseId) return;
								currentCourseId = nextId;
								meta = buildBaselineCourseMockMetadata(opts.snapshot, currentCourseId);
								activePreset = meta.recommendedPreset;
								selectedIds = new Set(computePresetTopicIds(meta.topics, meta.recommendedPreset));
								mode = meta.recommendedMode;
								void fetchMetadataForCourse(currentCourseId, true);
							},
							{ signal: sig },
						);
						courseRow.appendChild(courseSelect);
						header.appendChild(courseRow);
					}
					nodes.push(header);

					// 2. Smart Preset Bar
					const presetsBar = createEl("div", { className: "ep-mock-presets" });
					const presetDefs: Array<{ id: CourseMockPreset; label: string }> = [
						{ id: "weak_and_mistakes", label: "Gyenge pontok + hibák" },
						{ id: "all_studied", label: "Összes tanult tétel" },
						{ id: "all_course", label: "Teljes tárgy" },
					];
					for (const p of presetDefs) {
						const slot = createEl("span");
						presetsBar.appendChild(slot);
						ctx.ui.mountButton(
							slot,
							{
								label: p.label,
								variant: activePreset === p.id ? "default" : "secondary",
								size: "sm",
								disabled: busyAction !== null,
								onClick: () => {
									activePreset = p.id;
									selectedIds = new Set(computePresetTopicIds(meta.topics, p.id));
									renderDialog();
								},
							},
							{ signal: sig },
						);
					}
					nodes.push(presetsBar);

					// 3. Per-topic checkbox checklist
					const topicList = createEl("div", { className: "ep-mock-topic-list" });
					for (const topic of meta.topics) {
						const row = createEl("label", { className: "ep-mock-topic-row" });
						const checkbox = createEl("input", { attrs: { type: "checkbox" } });
						checkbox.checked = selectedIds.has(topic.topicId);
						checkbox.disabled = busyAction !== null;
						checkbox.addEventListener(
							"change",
							() => {
								activePreset = null;
								if (checkbox.checked) {
									selectedIds.add(topic.topicId);
								} else {
									selectedIds.delete(topic.topicId);
								}
								renderDialog();
							},
							{ signal: sig },
						);
						row.appendChild(checkbox);
						row.appendChild(createEl("span", { className: "ep-mock-topic-title", text: topic.title }));

						const badges = createEl("span", { className: "ep-mock-topic-badges" });
						badges.appendChild(
							createEl("span", {
								className: "ep-meta-pill ep-small ep-tabular",
								text: `${topic.confidence}/10`,
							}),
						);
						const readinessText =
							topic.rExamSkip !== null
								? `R(vizsga): ${Math.round(topic.rExamSkip * 100)}%`
								: TOPIC_STATUS_META[topic.status].label;
						badges.appendChild(createEl("span", { className: "ep-meta-pill ep-small", text: readinessText }));

						const totalTopicMistakes = topic.activeMistakeCount + topic.recentWindowMistakeCount;
						if (totalTopicMistakes > 0) {
							badges.appendChild(
								createEl("span", {
									className: "ep-meta-pill ep-small ep-mock-mistake-pill",
									text: `${totalTopicMistakes} hiba`,
								}),
							);
						}
						row.appendChild(badges);
						topicList.appendChild(row);
					}
					nodes.push(topicList);

					// 4. Exam configuration controls
					const optionsGrid = createEl("div", { className: "ep-mock-options-grid" });

					// Hossz (questionCount)
					const lenField = createEl("label", { className: "ep-field" });
					lenField.appendChild(createEl("span", { className: "ep-small ep-muted", text: "Hossz" }));
					const lenSelect = createEl("select", { className: "ep-select" });
					const lenOpts: Array<{ value: CourseMockQuestionCount; label: string }> = [
						{ value: 5, label: "Gyors (5 kérdés)" },
						{ value: 8, label: "Standard (8 kérdés)" },
						{ value: 12, label: "Nagy főpróba (12 kérdés)" },
					];
					for (const lo of lenOpts) {
						const o = createEl("option", { text: lo.label, attrs: { value: String(lo.value) } });
						if (lo.value === questionCount) o.selected = true;
						lenSelect.appendChild(o);
					}
					lenSelect.value = String(questionCount);
					lenSelect.disabled = busyAction !== null;
					lenSelect.addEventListener(
						"change",
						() => {
							const parsed = Number(lenSelect.value);
							if (parsed === 5 || parsed === 8 || parsed === 12) {
								questionCount = parsed;
								renderDialog();
							}
						},
						{ signal: sig },
					);
					lenField.appendChild(lenSelect);
					optionsGrid.appendChild(lenField);

					// Mód (mode)
					const modeField = createEl("label", { className: "ep-field" });
					modeField.appendChild(createEl("span", { className: "ep-small ep-muted", text: "Vizsgamód" }));
					const modeSelect = createEl("select", { className: "ep-select" });
					const modeOpts: Array<{ value: CourseMockMode; label: string }> = [
						{ value: "learner", label: "Tanuló (normál visszajelzés)" },
						{ value: "strict", label: "Szigorú vizsgamód" },
					];
					for (const mo of modeOpts) {
						const o = createEl("option", { text: mo.label, attrs: { value: mo.value } });
						if (mo.value === mode) o.selected = true;
						modeSelect.appendChild(o);
					}
					modeSelect.value = mode;
					modeSelect.disabled = busyAction !== null;
					modeSelect.addEventListener(
						"change",
						() => {
							const val = modeSelect.value;
							if (val === "learner" || val === "strict") {
								mode = val;
								renderDialog();
							}
						},
						{ signal: sig },
					);
					modeField.appendChild(modeSelect);
					optionsGrid.appendChild(modeField);

					// Mistracker ablak (mistakeWindow)
					const winField = createEl("label", { className: "ep-field" });
					winField.appendChild(createEl("span", { className: "ep-small ep-muted", text: "Mistracker visszatesztelés" }));
					const winSelect = createEl("select", { className: "ep-select" });
					const winOpts: Array<{ value: CourseMockMistakeWindow; label: string }> = [
						{ value: "active_14d", label: "Aktív + elmúlt 14 nap (ajánlott főpróbához)" },
						{ value: "active_only", label: "Csak aktív hibák" },
						{ value: "off", label: "Kikapcsolva" },
					];
					for (const wo of winOpts) {
						const o = createEl("option", { text: wo.label, attrs: { value: wo.value } });
						if (wo.value === mistakeWindow) o.selected = true;
						winSelect.appendChild(o);
					}
					winSelect.value = mistakeWindow;
					winSelect.disabled = busyAction !== null;
					winSelect.addEventListener(
						"change",
						() => {
							const val = winSelect.value;
							if (val === "active_14d" || val === "active_only" || val === "off") {
								mistakeWindow = val;
								renderDialog();
							}
						},
						{ signal: sig },
					);
					winField.appendChild(winSelect);
					optionsGrid.appendChild(winField);

					nodes.push(optionsGrid);

					if (mode === "strict") {
						nodes.push(
							createEl("div", {
								className: "ep-muted ep-small ep-mock-mode-hint",
								text: "Szigorú vizsgamód: kevert, előre nem jelölt tételek, kéretlen segítség nélkül, a végén tételenkénti értékeléssel.",
							}),
						);
					}

					// 5. Live Preview Bar
					const counts = computeMockPreviewCounts(meta, selectedIds, mistakeWindow);
					const previewBar = createEl("div", { className: "ep-mock-preview-bar ep-small" });
					if (counts.topicCount === 0) {
						previewBar.appendChild(
							createEl("span", {
								className: "ep-mock-warning",
								text: "Legalább 1 tételt válassz ki a főpróba indításához.",
							}),
						);
					} else {
						const mistakeText =
							mistakeWindow === "off"
								? "hibatár kikapcsolva"
								: counts.mistakeCount > COURSE_MOCK_MISTAKES_MAX_ENTRIES
									? `${COURSE_MOCK_MISTAKES_MAX_ENTRIES}/${counts.mistakeCount} priorizált mentett hiba (rejtett visszatesztelés)`
									: `${counts.mistakeCount} mentett hiba (rejtett visszatesztelés)`;
						const suffix = loadingMeta ? " · adatok frissítése…" : "";
						previewBar.appendChild(
							createEl("span", {
								text: `${counts.topicCount} tétel · ${mistakeText} · ${counts.questionCount} valódi vizsgakérdés-minta${suffix}`,
							}),
						);
					}
					nodes.push(previewBar);

					if (inlineError) {
						nodes.push(createEl("div", { className: "ep-banner ep-banner-error ep-small", text: inlineError }));
					}

					// 6. Footer
					const footer = createEl("div", { className: "ep-dialog-footer" });
					const cancelSlot = createEl("span");
					const copySlot = createEl("span");
					const launchSlot = createEl("span");
					footer.append(cancelSlot, copySlot, launchSlot);

					ctx.ui.mountButton(
						cancelSlot,
						{
							label: "Mégse",
							variant: "ghost",
							disabled: busyAction !== null,
							onClick: () => handle.dispose(),
						},
						{ signal: sig },
					);
					ctx.ui.mountButton(
						copySlot,
						{
							label: busyAction === "copy" ? "Másolás…" : "Prompt másolása",
							icon: STATIC_COPY_SVG,
							variant: "secondary",
							disabled: busyAction !== null || selectedIds.size === 0,
							onClick: () => {
								void handleCopyPrompt();
							},
						},
						{ signal: sig },
					);
					ctx.ui.mountButton(
						launchSlot,
						{
							label: busyAction === "launch" ? "Indítás…" : "Főpróba indítása",
							icon: STATIC_TARGET_SVG,
							variant: "default",
							disabled: busyAction !== null || selectedIds.size === 0,
							onClick: () => {
								void handleLaunch();
							},
						},
						{ signal: sig },
					);
					nodes.push(footer);

					root.replaceChildren(...nodes);
				}

				renderDialog();
				void fetchMetadataForCourse(currentCourseId, false);
			},
		},
		{ signal: opts.signal },
	);
}
