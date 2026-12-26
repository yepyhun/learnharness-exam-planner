import type { PluginFrontendContext, PluginToolRenderProps } from "learnharness-plugin-api";
import { formatConfidenceOption, isConfidenceLevel } from "./confidence.ts";
import { createConfidenceSelectWidget } from "./confidence-ui.ts";
import { checkFlashcardsAvailable, commitFreezeCards } from "./flashcards-bridge.ts";
import { launchSmartSession } from "./session-launcher.ts";
import {
	COLD_CHECK_OUTCOMES,
	MAX_PROPOSAL_NOTE_APPEND_LEN,
	MAX_TOPIC_NOTES_LEN,
	TOPIC_STATUSES,
	type ApplyProgressProposalResult,
	type ColdCheckOutcome,
	type ConfidenceLevel,
	type DismissProgressProposalResult,
	type FlashcardCandidate,
	type GetProgressProposalResult,
	type TopicProgressProposal,
	type TopicStatus,
} from "./types.ts";
import {
	TOPIC_STATUS_META,
	createEl,
	disposeWidgetHandles,
	formatErrorMessage,
	mountRichText,
	type DisposableWidgetHandle,
} from "./ui-helpers.ts";

interface ProposalToolDetails {
	confidenceScale?: number;
	proposalId?: string;
	topicId?: string;
	courseId?: string;
	chatId?: string;
	topicTitle?: string;
	courseName?: string;
	beforeStatus?: TopicStatus;
	beforeConfidence?: ConfidenceLevel;
	proposedStatus?: TopicStatus;
	proposedConfidence?: ConfidenceLevel;
	reason?: string;
	coldCheckOutcome?: ColdCheckOutcome;
	flashcardCandidates?: FlashcardCandidate[];
	practiceFocus?: string;
	clampedReason?: string;
}

const COLD_CHECK_OUTCOME_META: Record<ColdCheckOutcome, { label: string; color: string }> = {
	green: { label: "Hideg próba: Tiszta zöld", color: "var(--lh-success)" },
	isolated_fact_gap: { label: "Hideg próba: Elszigetelt név-/adathiány", color: "var(--lh-warning)" },
	structural_error: { label: "Hideg próba: Strukturális / kritikus hiba", color: "var(--lh-error)" },
};

function isColdCheckOutcome(value: unknown): value is ColdCheckOutcome {
	return typeof value === "string" && (COLD_CHECK_OUTCOMES as readonly string[]).includes(value);
}

function readNonEmptyString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeFlashcardCandidates(raw: unknown): FlashcardCandidate[] {
	if (!Array.isArray(raw)) return [];
	const out: FlashcardCandidate[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const rec = item as Record<string, unknown>;
		const front = readNonEmptyString(rec.front);
		const back = readNonEmptyString(rec.back);
		if (front && back) {
			out.push({ front, back });
		}
	}
	return out;
}

interface ContextToolDetails {
	scope?: string;
	summary?: string;
	linkedCount?: number;
	courseCount?: number;
	topicCount?: number;
}

function readDetails<T extends object>(tool: PluginToolRenderProps): T | null {
	const candidate =
		tool.result && typeof tool.result === "object" && "details" in tool.result && tool.result.details
			? tool.result.details
			: tool.output;
	if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
		return candidate as T;
	}
	return null;
}

function statusLabel(status: TopicStatus | undefined): string {
	if (!status) return "—";
	return TOPIC_STATUS_META[status]?.label ?? status;
}

function computeMergedNoteLength(existingNotes: string, noteAppend: string): number {
	const trimmedAppend = noteAppend.trim();
	if (!trimmedAppend) return existingNotes.length;
	const trimmedExisting = existingNotes.trimEnd();
	if (!trimmedExisting) return trimmedAppend.length;
	return trimmedExisting.length + 2 + trimmedAppend.length;
}

const SCOPE_LABELS_HU: Record<string, string> = {
	auto: "automatikus",
	linked: "kötött tétel",
	today: "mai fókusz",
	overview: "áttekintés",
	course: "tantárgy",
	topic: "tétel",
};

function mountGetContextCard(container: HTMLElement, tool: PluginToolRenderProps): () => void {
	const root = createEl("div", { className: "ep-tool-pill" });
	if (tool.state === "input-streaming" || tool.state === "input-available") {
		root.appendChild(createEl("span", { className: "ep-tool-pill-dot" }));
		root.appendChild(createEl("span", { text: "Vizsgatervező kontextus beolvasása..." }));
	} else if (tool.state === "output-error" || tool.result?.isError) {
		root.classList.add("ep-tool-pill-error");
		root.appendChild(
			createEl("span", {
				text: `Vizsgatervező kontextus hiba: ${tool.errorText ?? "ismeretlen hiba"}`,
			}),
		);
	} else {
		const details = readDetails<ContextToolDetails>(tool);
		const scopeText =
			details?.summary ||
			(details?.scope ? SCOPE_LABELS_HU[details.scope] ?? details.scope : "adatok betöltve");
		root.appendChild(createEl("span", { className: "ep-tool-pill-dot ep-tool-pill-ok" }));
		root.appendChild(createEl("span", { text: `Vizsgatervező kontextus betöltve · ${scopeText}` }));
	}
	container.replaceChildren(root);
	return () => {
		container.replaceChildren();
	};
}

function mountProposeProgressCard(
	ctx: PluginFrontendContext,
	container: HTMLElement,
	tool: PluginToolRenderProps,
): () => void {
	const signal = tool.signal;
	const details = readDetails<ProposalToolDetails>(tool);
	const proposalId = typeof details?.proposalId === "string" ? details.proposalId : null;

	let renderAbort: AbortController | null = null;
	let loaded: GetProgressProposalResult | null = null;
	let loading = proposalId !== null && tool.state === "output-available";
	let busy = false;
	let practiceBusy = false;
	let loadSeq = 0;
	let cardError: string | null = null;

	// Non-blocking Flashcards availability & freeze state
	let flashcardsAvailability: "idle" | "checking" | "available" | "unavailable" = "idle";
	let freezeBusy = false;
	let freezeDone = false;
	let freezeStatusText: string | null = null;
	let freezeError: string | null = null;

	// Editable draft fields (synced only on initial load or status change)
	let draftInitialized = false;
	let draftStatus: TopicStatus = details?.proposedStatus ?? "in_progress";
	let draftConfidence: ConfidenceLevel = isConfidenceLevel(details?.proposedConfidence) ? details.proposedConfidence : 5;
	let draftNoteAppend = "";
	let draftLinkSession = true;

	const syncDraftFromProposal = (proposal: TopicProgressProposal): void => {
		if (draftInitialized) return;
		draftInitialized = true;
		draftStatus = proposal.proposedStatus;
		draftConfidence = proposal.proposedConfidence;
		draftNoteAppend = proposal.noteAppend;
		draftLinkSession = proposal.linkCurrentSession;
	};

	const ensureFlashcardsAvailabilityChecked = (candidateCount: number): void => {
		if (candidateCount < 1 || flashcardsAvailability !== "idle" || signal.aborted) return;
		flashcardsAvailability = "checking";
		void checkFlashcardsAvailable(signal)
			.then((available) => {
				if (signal.aborted) return;
				flashcardsAvailability = available ? "available" : "unavailable";
				if (available) {
					render();
				}
			})
			.catch(() => {
				if (signal.aborted) return;
				flashcardsAvailability = "unavailable";
			});
	};

	const appendMetaBadges = (
		parent: HTMLElement,
		coldCheckOutcome: ColdCheckOutcome | undefined,
		clampedReason: string | undefined,
		rSignal: AbortSignal,
	): void => {
		if (!coldCheckOutcome && !clampedReason) return;
		const metaRow = createEl("div", {
			className: "ep-proposal-meta-badges",
			attrs: { "data-ep-proposal-meta": "true" },
		});
		metaRow.style.display = "flex";
		metaRow.style.flexWrap = "wrap";
		metaRow.style.alignItems = "center";
		metaRow.style.gap = "0.35rem";

		if (coldCheckOutcome) {
			const outcomeMeta = COLD_CHECK_OUTCOME_META[coldCheckOutcome];
			const outcomeSlot = createEl("span", {
				attrs: { "data-ep-cold-check-outcome": coldCheckOutcome },
			});
			ctx.ui.mountBadge(
				outcomeSlot,
				{ text: outcomeMeta.label, color: outcomeMeta.color },
				{ signal: rSignal },
			);
			metaRow.appendChild(outcomeSlot);
		}

		if (clampedReason) {
			const clampPill = createEl("span", {
				className: "ep-evidence-pill ep-evidence-warn",
				text: clampedReason,
				title: clampedReason,
				attrs: { "data-ep-clamped-reason": "true" },
			});
			clampPill.style.whiteSpace = "normal";
			metaRow.appendChild(clampPill);
		}

		parent.appendChild(metaRow);
	};

	const mdHandles: DisposableWidgetHandle[] = [];

	const render = (): void => {
		if (signal.aborted) return;
		disposeWidgetHandles(mdHandles);
		renderAbort?.abort();
		renderAbort = new AbortController();
		const rSignal = renderAbort.signal;

		const card = createEl("div", { className: "ep-proposal-card" });
		if (loaded?.courseColor) {
			card.style.borderLeftColor = loaded.courseColor;
		}

		if (tool.state === "input-streaming" || tool.state === "input-available") {
			card.appendChild(createEl("div", { className: "ep-muted ep-small", text: "Haladás-frissítési javaslat előkészítése..." }));
			container.replaceChildren(card);
			return;
		}

		if (tool.state === "output-error" || tool.result?.isError) {
			card.classList.add("ep-proposal-card-error");
			card.appendChild(
				createEl("div", {
					className: "ep-small",
					text: `Nem sikerült létrehozni a javaslatot: ${tool.errorText ?? "ismeretlen hiba"}`,
				}),
			);
			container.replaceChildren(card);
			return;
		}

		const proposal = loaded?.proposal ?? null;
		const coldCheckOutcome =
			proposal?.coldCheckOutcome ??
			(isColdCheckOutcome(details?.coldCheckOutcome) ? details.coldCheckOutcome : undefined);
		const clampedReason = readNonEmptyString(proposal?.clampedReason) ?? readNonEmptyString(details?.clampedReason);
		const flashcardCandidates = normalizeFlashcardCandidates(
			proposal?.flashcardCandidates ?? details?.flashcardCandidates,
		);
		const practiceFocus = readNonEmptyString(proposal?.practiceFocus) ?? readNonEmptyString(details?.practiceFocus);

		if (flashcardCandidates.length >= 1 && proposal?.status !== "dismissed") {
			ensureFlashcardsAvailabilityChecked(flashcardCandidates.length);
		}

		if (loading) {
			appendMetaBadges(card, coldCheckOutcome, clampedReason, rSignal);
			card.appendChild(createEl("div", { className: "ep-muted ep-small", text: "Javaslat betöltése..." }));
			container.replaceChildren(card);
			return;
		}

		const topicId = readNonEmptyString(proposal?.topicId) ?? readNonEmptyString(details?.topicId);
		const courseId = readNonEmptyString(proposal?.courseId) ?? readNonEmptyString(details?.courseId);
		const chatId = readNonEmptyString(proposal?.chatId) ?? readNonEmptyString(details?.chatId);
		const topicTitle = proposal?.topicTitleSnapshot ?? details?.topicTitle ?? "Vizsgatétel";
		const courseName = proposal?.courseNameSnapshot ?? details?.courseName ?? "Vizsgatervező";
		const reasonText = proposal?.reason ?? details?.reason ?? "";

		const header = createEl("div", { className: "ep-proposal-header" });
		const titleWrap = createEl("div", { className: "ep-proposal-title-wrap" });
		titleWrap.appendChild(createEl("div", { className: "ep-muted ep-small", text: courseName }));
		titleWrap.appendChild(createEl("div", { className: "ep-proposal-title", text: topicTitle }));
		header.appendChild(titleWrap);

		const badgeSlot = createEl("span");
		if (!proposal) {
			ctx.ui.mountBadge(badgeSlot, { text: "Archivált javaslat" }, { signal: rSignal });
		} else if (proposal.status === "pending") {
			ctx.ui.mountBadge(badgeSlot, { text: "Jóváhagyásra vár", color: "var(--lh-warning)" }, { signal: rSignal });
		} else if (proposal.status === "applied") {
			ctx.ui.mountBadge(badgeSlot, { text: "Jóváhagyva", color: "var(--lh-success)" }, { signal: rSignal });
		} else {
			ctx.ui.mountBadge(badgeSlot, { text: "Elvetve", color: "var(--muted-foreground)" }, { signal: rSignal });
		}
		header.appendChild(badgeSlot);
		card.appendChild(header);

		appendMetaBadges(card, coldCheckOutcome, clampedReason, rSignal);

		if (reasonText) {
			const reasonEl = createEl("div", { className: "ep-proposal-reason ep-rich-text" });
			mountRichText(reasonEl, reasonText, ctx.ui.mountMarkdown, mdHandles, rSignal);
			card.appendChild(reasonEl);
		}

		if (cardError) {
			card.appendChild(createEl("div", { className: "ep-inline-error", text: cardError }));
		}

		if (!proposal) {
			const isV2Details = details?.confidenceScale === 10;
			const fmtArchivedConf = (val: number | undefined): string => {
				if (typeof val !== "number") return "?/10";
				if (!isV2Details && val <= 5) return `${val}/5 · archív`;
				return `${val}/10`;
			};
			const fallbackLine = details?.proposedStatus
				? `Javasolt: ${statusLabel(details.beforeStatus)} (${fmtArchivedConf(details.beforeConfidence)}) → ${statusLabel(details.proposedStatus)} (${fmtArchivedConf(details.proposedConfidence)})`
				: "A javaslat már nincs a tárolóban (törölt tétel vagy archivált állapot).";
			card.appendChild(createEl("div", { className: "ep-muted ep-small", text: fallbackLine }));
		} else if (proposal.status === "applied") {
			const appliedSt = proposal.appliedStatus ?? proposal.proposedStatus;
			const appliedCf = proposal.appliedConfidence ?? proposal.proposedConfidence;
			card.appendChild(
				createEl("div", {
					className: "ep-small",
					text: `Alkalmazva: ${statusLabel(proposal.beforeStatus)} (${proposal.beforeConfidence}/10) → ${statusLabel(appliedSt)} (${appliedCf}/10)`,
					title: `${formatConfidenceOption(proposal.beforeConfidence)} → ${formatConfidenceOption(appliedCf)}`,
				}),
			);
		} else if (proposal.status === "dismissed") {
			card.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text: `Elvetve (eredeti javaslat: ${statusLabel(proposal.proposedStatus)}, ${proposal.proposedConfidence}/10).`,
					title: formatConfidenceOption(proposal.proposedConfidence),
				}),
			);
		} else if (!loaded?.topicExists) {
			card.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text: "A cél vizsgatétel időközben törölve lett.",
				}),
			);
		} else {
			// Pending + létező tétel -> inline szerkeszthető űrlap
			const controlsLocked = busy || practiceBusy;
			card.appendChild(
				createEl("div", {
					className: "ep-muted ep-small",
					text: `Jelenlegi: ${statusLabel(proposal.beforeStatus)} (${proposal.beforeConfidence}/10) → Javasolt: ${statusLabel(proposal.proposedStatus)} (${proposal.proposedConfidence}/10)`,
					title: `${formatConfidenceOption(proposal.beforeConfidence)} → ${formatConfidenceOption(proposal.proposedConfidence)}`,
				}),
			);

			const editGrid = createEl("div", { className: "ep-proposal-edit-row" });

			const statusSelect = createEl("select", {
				className: "ep-select ep-select-compact",
				attrs: { "aria-label": "Új státusz" },
			});
			for (const st of TOPIC_STATUSES) {
				const opt = createEl("option", { text: TOPIC_STATUS_META[st].label, attrs: { value: st } });
				if (st === draftStatus) opt.selected = true;
				statusSelect.appendChild(opt);
			}
			statusSelect.disabled = controlsLocked;
			statusSelect.addEventListener(
				"change",
				() => {
					draftStatus = statusSelect.value as TopicStatus;
				},
				{ signal: rSignal },
			);
			editGrid.appendChild(statusSelect);

			const confWidget = createConfidenceSelectWidget({
				value: draftConfidence,
				disabled: controlsLocked,
				ariaLabel: "Javasolt magabiztosság",
				signal: rSignal,
				onChange: (next) => {
					draftConfidence = next;
				},
			});
			confWidget.stepperRow.className = "ep-conf-stepper-row ep-proposal-conf-row";
			editGrid.appendChild(confWidget.stepperRow);
			card.append(editGrid, confWidget.criterionEl);

			const noteArea = createEl("textarea", {
				className: "ep-textarea ep-proposal-note",
				attrs: {
					rows: "2",
					maxlength: String(MAX_PROPOSAL_NOTE_APPEND_LEN),
					placeholder: "Opcionális jegyzet-kiegészítés (a meglévő jegyzethez fűződik hozzá)...",
				},
			});
			noteArea.value = draftNoteAppend;
			noteArea.disabled = controlsLocked;
			const noteHeadroom = createEl("div", { className: "ep-notes-meta ep-small ep-tabular" });
			const syncNoteHeadroom = (): void => {
				const existingNotes = loaded?.currentTopic?.notes ?? "";
				const mergedLen = computeMergedNoteLength(existingNotes, draftNoteAppend);
				const remaining = MAX_TOPIC_NOTES_LEN - mergedLen;
				noteHeadroom.classList.toggle("ep-notes-over", remaining < 0);
				if (remaining < 0) {
					noteHeadroom.textContent = `Kiegészítés: ${draftNoteAppend.length} / ${MAX_PROPOSAL_NOTE_APPEND_LEN} · Túllépés: ${Math.abs(remaining)} kar. (max. ${MAX_TOPIC_NOTES_LEN})`;
				} else {
					noteHeadroom.textContent = `Kiegészítés: ${draftNoteAppend.length} / ${MAX_PROPOSAL_NOTE_APPEND_LEN} · Maradék tételjegyzet-keret: ${remaining} kar.`;
				}
			};
			syncNoteHeadroom();
			noteArea.addEventListener(
				"input",
				() => {
					draftNoteAppend = noteArea.value;
					syncNoteHeadroom();
				},
				{ signal: rSignal },
			);
			card.append(noteArea, noteHeadroom);

			const actions = createEl("div", { className: "ep-proposal-actions" });
			const approveSlot = createEl("span");
			const dismissSlot = createEl("span");
			const openSlot = createEl("span");
			actions.append(approveSlot, dismissSlot, openSlot);

			ctx.ui.mountButton(
				approveSlot,
				{
					label: busy ? "Mentés..." : "Jóváhagyás",
					variant: "default",
					size: "sm",
					disabled: controlsLocked,
					onClick: async () => {
						if (busy || practiceBusy || !proposalId) return;
						busy = true;
						loadSeq += 1;
						cardError = null;
						render();
						try {
							const res = await ctx.call<ApplyProgressProposalResult>("apply-progress-proposal", {
								proposalId,
								status: draftStatus,
								confidence: draftConfidence,
								noteAppend: draftNoteAppend,
								linkCurrentSession: draftLinkSession,
							});
							if (!signal.aborted) {
								loadSeq += 1;
								loaded = {
									proposal: res.proposal,
									topicExists: true,
									currentTopic:
										res.snapshot.state.topics.find((t) => t.id === res.proposal.topicId) ?? null,
									courseColor: loaded?.courseColor ?? null,
								};
							}
						} catch (error) {
							if (!signal.aborted) cardError = formatErrorMessage(error);
						} finally {
							if (!signal.aborted) {
								busy = false;
								render();
							}
						}
					},
				},
				{ signal: rSignal },
			);

			ctx.ui.mountButton(
				dismissSlot,
				{
					label: "Elvetés",
					variant: "ghost",
					size: "sm",
					disabled: controlsLocked,
					onClick: async () => {
						if (busy || practiceBusy || !proposalId) return;
						busy = true;
						loadSeq += 1;
						cardError = null;
						render();
						try {
							const res = await ctx.call<DismissProgressProposalResult>("dismiss-progress-proposal", {
								proposalId,
							});
							if (!signal.aborted) {
								loadSeq += 1;
								loaded = {
									proposal: res.proposal,
									topicExists: loaded?.topicExists ?? true,
									currentTopic: loaded?.currentTopic ?? null,
									courseColor: loaded?.courseColor ?? null,
								};
							}
						} catch (error) {
							if (!signal.aborted) cardError = formatErrorMessage(error);
						} finally {
							if (!signal.aborted) {
								busy = false;
								render();
							}
						}
					},
				},
				{ signal: rSignal },
			);

			ctx.ui.mountButton(
				openSlot,
				{
					label: "Megnyitás a tervezőben",
					variant: "outline",
					size: "sm",
					onClick: () => ctx.app.openView("planner"),
				},
				{ signal: rSignal },
			);

			card.appendChild(actions);
		}

		if (proposal && proposal.status !== "pending") {
			const footerActions = createEl("div", { className: "ep-proposal-actions" });
			const openSlot = createEl("span");
			footerActions.appendChild(openSlot);
			ctx.ui.mountButton(
				openSlot,
				{
					label: "Megnyitás a tervezőben",
					variant: "outline",
					size: "sm",
					onClick: () => ctx.app.openView("planner"),
				},
				{ signal: rSignal },
			);
			card.appendChild(footerActions);
		}

		// 1-Click Flashcards Freeze (rendered strictly when Flashcards is active and candidates exist)
		if (
			flashcardCandidates.length >= 1 &&
			flashcardsAvailability === "available" &&
			proposal?.status !== "dismissed"
		) {
			const freezeSection = createEl("div", {
				className: "ep-proposal-freeze-section",
				attrs: { "data-ep-freeze-section": "true" },
			});
			freezeSection.style.display = "flex";
			freezeSection.style.flexDirection = "column";
			freezeSection.style.gap = "0.4rem";
			freezeSection.style.paddingTop = "0.5rem";
			freezeSection.style.borderTop = "1px solid var(--border)";

			const listEl = createEl("div", {
				className: "ep-small",
				attrs: { "data-ep-freeze-candidates": "true" },
			});
			listEl.style.display = "flex";
			listEl.style.flexDirection = "column";
			listEl.style.gap = "0.2rem";
			for (const candidate of flashcardCandidates) {
				const itemEl = createEl("div", {
					className: "ep-muted ep-rich-text",
				});
				mountRichText(itemEl, `${candidate.front} → ${candidate.back}`, ctx.ui.mountMarkdown, mdHandles, rSignal);
				listEl.appendChild(itemEl);
			}
			freezeSection.appendChild(listEl);

			const freezeActionRow = createEl("div", { className: "ep-proposal-actions" });
			const freezeBtnSlot = createEl("span", { attrs: { "data-ep-freeze-btn": "true" } });
			freezeActionRow.appendChild(freezeBtnSlot);

			const effectiveProposalId = proposal?.id ?? proposalId ?? topicId ?? "unknown";
			ctx.ui.mountButton(
				freezeBtnSlot,
				{
					label: freezeBusy
						? "Fagyasztás..."
						: freezeDone
							? "Fagyasztva"
							: `Fagyasztás Flashcards-ba (${flashcardCandidates.length})`,
					variant: "secondary",
					size: "sm",
					disabled: freezeBusy || freezeDone,
					onClick: async () => {
						if (freezeBusy || freezeDone || signal.aborted) return;
						freezeBusy = true;
						freezeError = null;
						freezeStatusText = null;
						render();
						try {
							const deckName = courseName || "Exam Planner";
							const res = await commitFreezeCards(
								{
									requestId: `ep-prop:${effectiveProposalId}`,
									deckName,
									deckSpec: {
										name: deckName,
										...(courseId ? { meta: { courseId } } : {}),
									},
									sourceKind: coldCheckOutcome ? "cold_check" : "exam_planner_proposal",
									meta: {
										...(courseId ? { courseId } : {}),
										...(topicId ? { topicId } : {}),
										...(chatId ? { chatId } : {}),
										proposalId: effectiveProposalId,
									},
									cards: flashcardCandidates.map((c) => ({
										question: c.front,
										answer: c.back,
										name: topicTitle,
									})),
								},
								signal,
							);
							if (signal.aborted) return;
							if (res.ok) {
								freezeDone = true;
								if (res.addedCount > 0 && res.skippedDuplicateCount > 0) {
									freezeStatusText = `${res.addedCount} kártya fagyasztva (${res.skippedDuplicateCount} már létező átugorva)`;
								} else if (res.addedCount > 0) {
									freezeStatusText = `${res.addedCount} kártya fagyasztva`;
								} else {
									freezeStatusText = "Már létező kártyák átugorva";
								}
							} else {
								freezeError = res.error || "Nem sikerült fagyasztani a kártyákat.";
							}
						} catch (error) {
							if (!signal.aborted) {
								freezeError = formatErrorMessage(error);
							}
						} finally {
							if (!signal.aborted) {
								freezeBusy = false;
								render();
							}
						}
					},
				},
				{ signal: rSignal },
			);
			freezeSection.appendChild(freezeActionRow);

			if (freezeStatusText) {
				const okMsg = createEl("div", {
					className: "ep-small",
					text: freezeStatusText,
					attrs: { "data-ep-freeze-feedback": "ok" },
				});
				okMsg.style.color = "var(--lh-success)";
				freezeSection.appendChild(okMsg);
			}
			if (freezeError) {
				freezeSection.appendChild(
					createEl("div", {
						className: "ep-inline-error",
						text: freezeError,
						attrs: { "data-ep-freeze-feedback": "error" },
					}),
				);
			}

			card.appendChild(freezeSection);
		}

		// 1-Click Targeted Practice routing when Cold Check detected a structural/critical error
		const canLaunchTargetedPractice =
			coldCheckOutcome === "structural_error" &&
			Boolean(topicId) &&
			proposal?.status !== "dismissed" &&
			(!loaded || !proposal || loaded.topicExists);
		if (canLaunchTargetedPractice && topicId) {
			const practiceSection = createEl("div", {
				className: "ep-proposal-practice-section",
				attrs: { "data-ep-targeted-practice-section": "true" },
			});
			practiceSection.style.display = "flex";
			practiceSection.style.flexDirection = "column";
			practiceSection.style.gap = "0.35rem";
			practiceSection.style.paddingTop = "0.5rem";
			practiceSection.style.borderTop = "1px solid var(--border)";

			if (practiceFocus) {
				const focusEl = createEl("div", {
					className: "ep-small ep-muted ep-rich-text",
					attrs: { "data-ep-practice-focus": "true" },
				});
				mountRichText(focusEl, `Gyakorlási fókusz: ${practiceFocus}`, ctx.ui.mountMarkdown, mdHandles, rSignal);
				practiceSection.appendChild(focusEl);
			}

			const practiceRow = createEl("div", { className: "ep-proposal-actions" });
			const practiceBtnSlot = createEl("span", { attrs: { "data-ep-targeted-practice-btn": "true" } });
			practiceRow.appendChild(practiceBtnSlot);

			ctx.ui.mountButton(
				practiceBtnSlot,
				{
					label: practiceBusy ? "Indítás..." : "Célzott Gyakorlás indítása",
					variant: "default",
					size: "sm",
					disabled: busy || practiceBusy,
					onClick: async () => {
						if (busy || practiceBusy || signal.aborted) return;
						practiceBusy = true;
						loadSeq += 1;
						cardError = null;
						render();
						try {
							if (proposal && proposal.status === "pending" && proposalId) {
								const appliedRes = await ctx.call<ApplyProgressProposalResult>(
									"apply-progress-proposal",
									{
										proposalId,
										status: draftStatus,
										confidence: draftConfidence,
										noteAppend: draftNoteAppend,
										linkCurrentSession: draftLinkSession,
									},
								);
								if (signal.aborted) return;
								loadSeq += 1;
								loaded = {
									proposal: appliedRes.proposal,
									topicExists: true,
									currentTopic:
										appliedRes.snapshot.state.topics.find((t) => t.id === appliedRes.proposal.topicId) ??
										null,
									courseColor: loaded?.courseColor ?? null,
								};
							}
							await launchSmartSession(
								{
									call: (op, input) => ctx.call(op, input),
									openSession: (id) => ctx.app.openSession(id),
									signal,
								},
								{
									target: { kind: "topic", topicId },
									sessionKind: "practice",
								},
							);
						} catch (error) {
							if (!signal.aborted) {
								cardError = formatErrorMessage(error);
							}
						} finally {
							if (!signal.aborted) {
								practiceBusy = false;
								render();
							}
						}
					},
				},
				{ signal: rSignal },
			);
			practiceSection.appendChild(practiceRow);
			card.appendChild(practiceSection);
		}

		container.replaceChildren(card);
	};

	const loadProposal = async (): Promise<void> => {
		if (!proposalId || signal.aborted) return;
		const mySeq = ++loadSeq;
		try {
			const hadError = cardError !== null;
			const res = await ctx.call<GetProgressProposalResult>("get-progress-proposal", { proposalId });
			if (signal.aborted || mySeq !== loadSeq || busy || practiceBusy) return;
			const prevStatus = loaded?.proposal?.status;
			const nextStatus = res.proposal?.status;
			if ((prevStatus === "applied" || prevStatus === "dismissed") && nextStatus === "pending") {
				return;
			}
			const statusChanged = prevStatus !== nextStatus;
			loaded = res;
			loading = false;
			cardError = null;
			if (res.proposal) {
				syncDraftFromProposal(res.proposal);
			}
			// Szerkesztés közben (pending -> pending) ne dobja el a draftot; csak első betöltéskor, státuszváltáskor vagy korábbi hiba tisztításakor rendereljen újra
			if (!prevStatus || statusChanged || hadError) {
				render();
			}
		} catch (error) {
			if (signal.aborted || mySeq !== loadSeq || busy || practiceBusy) return;
			loading = false;
			cardError = formatErrorMessage(error);
			render();
		}
	};

	const onAbort = () => {
		disposeWidgetHandles(mdHandles);
		renderAbort?.abort();
		renderAbort = null;
	};
	signal.addEventListener("abort", onAbort, { once: true });

	const unsubNotif = ctx.onNotification((event) => {
		if (event.topic === "state-changed") {
			void loadProposal();
		}
	});
	const unsubResync = ctx.onResync(() => {
		void loadProposal();
	});

	render();
	if (proposalId && tool.state === "output-available") {
		void loadProposal();
	}

	return () => {
		signal.removeEventListener("abort", onAbort);
		onAbort();
		unsubNotif();
		unsubResync();
		container.replaceChildren();
	};
}

export function registerExamPlannerToolRenderers(ctx: PluginFrontendContext): () => void {
	const unregPropose = ctx.registerToolRenderer({
		toolName: "exam_planner_propose_progress",
		mount: (container, tool) => mountProposeProgressCard(ctx, container, tool),
	});
	const unregContext = ctx.registerToolRenderer({
		toolName: "exam_planner_get_context",
		mount: (container, tool) => mountGetContextCard(container, tool),
	});
	return () => {
		unregContext();
		unregPropose();
	};
}
