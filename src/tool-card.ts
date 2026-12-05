import type { PluginFrontendContext, PluginToolRenderProps } from "learnharness-plugin-api";
import { formatConfidenceOption, isConfidenceLevel } from "./confidence.ts";
import { createConfidenceSelectWidget } from "./confidence-ui.ts";
import { localTodayIso } from "./planner.ts";
import {
	MAX_PROPOSAL_NOTE_APPEND_LEN,
	MAX_TOPIC_NOTES_LEN,
	TOPIC_STATUSES,
	type ApplyProgressProposalResult,
	type ConfidenceLevel,
	type DismissProgressProposalResult,
	type GetProgressProposalResult,
	type TopicProgressProposal,
	type TopicStatus,
} from "./types.ts";
import { TOPIC_STATUS_META, createEl, formatErrorMessage } from "./ui-helpers.ts";

interface ProposalToolDetails {
	confidenceScale?: number;
	proposalId?: string;
	topicId?: string;
	topicTitle?: string;
	courseName?: string;
	beforeStatus?: TopicStatus;
	beforeConfidence?: ConfidenceLevel;
	proposedStatus?: TopicStatus;
	proposedConfidence?: ConfidenceLevel;
	reason?: string;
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
	let cardError: string | null = null;

	// Szerkeszthető draft mezők (csak első betöltéskor vagy státusz-váltáskor szinkronizálódnak)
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

	const render = (): void => {
		if (signal.aborted) return;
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

		if (loading) {
			card.appendChild(createEl("div", { className: "ep-muted ep-small", text: "Javaslat betöltése..." }));
			container.replaceChildren(card);
			return;
		}

		const proposal = loaded?.proposal ?? null;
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

		if (reasonText) {
			card.appendChild(createEl("div", { className: "ep-proposal-reason", text: reasonText }));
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
			statusSelect.disabled = busy;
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
				disabled: busy,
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
			noteArea.disabled = busy;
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
					disabled: busy,
					onClick: async () => {
						if (busy || !proposalId) return;
						busy = true;
						cardError = null;
						render();
						try {
							const res = await ctx.call<ApplyProgressProposalResult>("apply-progress-proposal", {
								proposalId,
								status: draftStatus,
								confidence: draftConfidence,
								noteAppend: draftNoteAppend,
								linkCurrentSession: draftLinkSession,
								todayIso: localTodayIso(),
							});
							if (!signal.aborted) {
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
					disabled: busy,
					onClick: async () => {
						if (busy || !proposalId) return;
						busy = true;
						cardError = null;
						render();
						try {
							const res = await ctx.call<DismissProgressProposalResult>("dismiss-progress-proposal", {
								proposalId,
								todayIso: localTodayIso(),
							});
							if (!signal.aborted) {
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

		container.replaceChildren(card);
	};

	const loadProposal = async (): Promise<void> => {
		if (!proposalId || signal.aborted) return;
		try {
			const prevStatus = loaded?.proposal?.status;
			const hadError = cardError !== null;
			const res = await ctx.call<GetProgressProposalResult>("get-progress-proposal", { proposalId });
			if (signal.aborted) return;
			const statusChanged = prevStatus !== res.proposal?.status;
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
			if (signal.aborted) return;
			loading = false;
			cardError = formatErrorMessage(error);
			render();
		}
	};

	const onAbort = () => {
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
