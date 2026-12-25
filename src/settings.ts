import type { PluginFrontendContext, PluginSettingsSchema } from "learnharness-plugin-api";
import {
	DEFAULT_DAILY_COLD_CHECK_CAP,
	DEFAULT_PRACTICE_SETTINGS,
	MAX_DAILY_COLD_CHECK_CAP,
	MAX_DAILY_PRACTICE_CAP,
	MIN_DAILY_COLD_CHECK_CAP,
	MIN_DAILY_PRACTICE_CAP,
	type ExamPlannerAiSettings,
	type ExamPlannerModelRef,
	type ListAiModelsResult,
	type PlannerSnapshot,
	type PracticeFsrsSettings,
} from "./types.ts";
import { createEl, formatErrorMessage } from "./ui-helpers.ts";

const AUTO_MODEL_VALUE = "__auto__";

function encodeModelValue(ref: ExamPlannerModelRef | null): string {
	if (!ref) return AUTO_MODEL_VALUE;
	return `${ref.provider}::${ref.id}`;
}

function decodeModelValue(raw: string): ExamPlannerModelRef | null {
	if (!raw || raw === AUTO_MODEL_VALUE) return null;
	const sep = raw.indexOf("::");
	if (sep <= 0 || sep >= raw.length - 2) return null;
	return {
		provider: raw.slice(0, sep),
		id: raw.slice(sep + 2),
	};
}

export function registerExamPlannerSettings(ctx: PluginFrontendContext): () => void {
	const unregister = ctx.registerSettings((container, signal) => {
		let data: ListAiModelsResult | null = null;
		let practiceSettings: PracticeFsrsSettings = { ...DEFAULT_PRACTICE_SETTINGS };
		let errorText: string | null = null;
		let infoText: string | null = null;
		let renderAbort: AbortController | null = null;
		let loadSeq = 0;
		let saveSeq = 0;
		let lastRevision = -1;

		const buildSchema = (loaded: ListAiModelsResult): PluginSettingsSchema => {
			const defaultLabel = loaded.effectiveDefault
				? `Automatikus (${loaded.effectiveDefault.label})`
				: "Automatikus (erős slot → alapértelmezett → olcsó)";

			const options = [
				{ value: AUTO_MODEL_VALUE, label: defaultLabel },
				...loaded.models.map((m) => {
					const tag = m.isStrongSlot ? " · erős slot" : m.isCheapSlot ? " · olcsó slot" : "";
					return {
						value: encodeModelValue({ provider: m.provider, id: m.id }),
						label: `${m.name} (${m.provider}/${m.id})${tag}`,
					};
				}),
			];

			const currentVal = encodeModelValue(loaded.aiSettings.extractorModel);
			if (
				loaded.aiSettings.extractorModel !== null &&
				!options.some((opt) => opt.value === currentVal)
			) {
				options.push({
					value: currentVal,
					label: `${loaded.aiSettings.extractorModel.provider}/${loaded.aiSettings.extractorModel.id} (nem elérhető)`,
				});
			}

			const retentionOptions = [
				{ value: "0.85", label: "85% (lazább)" },
				{ value: "0.87", label: "87% (ajánlott)" },
				{ value: "0.9", label: "90% (magas)" },
				{ value: "0.93", label: "93% (szigorúbb)" },
				{ value: "0.95", label: "95% (vizsga-fókusz)" },
			];
			const rounded2 = Number(practiceSettings.targetRetention.toFixed(2));
			const currentRetentionVal =
				Math.abs(practiceSettings.targetRetention - rounded2) > 1e-6
					? String(practiceSettings.targetRetention)
					: String(rounded2);
			if (!retentionOptions.some((opt) => opt.value === currentRetentionVal)) {
				const pctText = Number((practiceSettings.targetRetention * 100).toFixed(1));
				retentionOptions.push({
					value: currentRetentionVal,
					label: `${pctText}% (egyéni)`,
				});
			}

			return {
				rows: [
					{
						key: "dailyPracticeCap",
						type: "number",
						label: "Napi javasolt gyakorlási téma (db)",
						description: "Legfeljebb hány 1-témás gyakorlási sor jelenjen meg a „Ma” kártyán (1–4).",
						value: practiceSettings.dailyPracticeCap,
						min: MIN_DAILY_PRACTICE_CAP,
						max: MAX_DAILY_PRACTICE_CAP,
						step: 1,
						onChange: async (nextCap) => {
							await savePracticePatch({ dailyPracticeCap: Math.round(nextCap) });
						},
					},
					{
						key: "dailyColdCheckCap",
						type: "number",
						label: "Napi Hideg Próba keret",
						description:
							"Legfeljebb hány gyors (~8 perces) Hideg Vizsgapróba jelenjen meg naponta (1–8). Külön keret a teljes gyakorlásoktól.",
						value: practiceSettings.dailyColdCheckCap ?? DEFAULT_DAILY_COLD_CHECK_CAP,
						min: MIN_DAILY_COLD_CHECK_CAP,
						max: MAX_DAILY_COLD_CHECK_CAP,
						step: 1,
						onChange: async (nextCap) => {
							await savePracticePatch({ dailyColdCheckCap: Math.round(nextCap) });
						},
					},
					{
						key: "targetRetention",
						type: "dropdown",
						label: "Cél-megtartás (FSRS-6)",
						description: "Mekkora valószínűséggel emlékezz a témákra a következő gyakorlásnál és a vizsga napján.",
						value: currentRetentionVal,
						options: retentionOptions,
						onChange: async (nextVal) => {
							const parsed = Number.parseFloat(nextVal);
							if (Number.isFinite(parsed)) {
								await savePracticePatch({ targetRetention: parsed });
							}
						},
					},
					{
						key: "dayStartHour",
						type: "number",
						label: "Tanulási nap váltási órája (0–23)",
						description: "Hány órakor kezdődjön az új tanulási nap (alapértelmezett: 4:00, az éjszakai tanulásért).",
						value: practiceSettings.dayStartHour,
						min: 0,
						max: 23,
						step: 1,
						onChange: async (nextHour) => {
							await savePracticePatch({ dayStartHour: Math.round(nextHour) });
						},
					},
					{
						key: "extractorModel",
						type: "dropdown",
						label: "Tematika AI kinyerő modell",
						description:
							"A PDF és nyers tematika kinyeréséhez használt modell. A claude-code kizárva; a választott modell thinkingLevel beállítása megőrződik.",
						value: currentVal,
						options,
						onChange: async (nextVal) => {
							await savePatch({ extractorModel: decodeModelValue(nextVal) });
						},
					},
					{
						key: "autoStatusOnLaunch",
						type: "toggle",
						label: "Automatikus „Folyamatban” státusz indításkor",
						description:
							"Ha be van kapcsolva, egy még el nem kezdett tételből indított Tanulás vagy Gyakorlás automatikusan „Folyamatban” állapotra állítja a tételt.",
						value: loaded.aiSettings.autoStatusOnLaunch,
						onChange: async (nextBool) => {
							await savePatch({ autoStatusOnLaunch: nextBool });
						},
					},
				],
			};
		};

		const render = (): void => {
			if (signal.aborted) return;
			renderAbort?.abort();
			renderAbort = new AbortController();
			const rSignal = renderAbort.signal;

			const root = createEl("div", { className: "ep-settings-root" });
			root.appendChild(createEl("h3", { className: "ep-settings-title", text: "Vizsgatervező — Gyakorlás és AI beállítások" }));

			if (errorText) {
				root.appendChild(createEl("div", { className: "ep-inline-error", text: errorText }));
			}
			if (infoText) {
				root.appendChild(createEl("div", { className: "ep-banner ep-banner-info", text: infoText }));
			}

			if (!data) {
				root.appendChild(createEl("div", { className: "ep-muted ep-small", text: "Beállítások betöltése..." }));
			} else {
				const rowsHost = createEl("div", { className: "ep-settings-rows" });
				ctx.ui.mountSettingsRows(rowsHost, buildSchema(data), { signal: rSignal });
				root.appendChild(rowsHost);

				if (data.models.length === 0) {
					root.appendChild(
						createEl("div", {
							className: "ep-muted ep-small",
							text: "Jelenleg nincs API-kulccsal konfigurált modell a katalógusban (a claude-code kizárva). A kézi soronkénti tételsor-beillesztés továbbra is működik.",
						}),
					);
				}
			}

			container.replaceChildren(root);
		};

		const loadModels = async (): Promise<void> => {
			if (signal.aborted) return;
			const myLoadSeq = ++loadSeq;
			try {
				const [modelsRes, snap] = await Promise.all([
					ctx.call<ListAiModelsResult>("list-ai-models", {}),
					ctx.call<PlannerSnapshot>("get-state", {}),
				]);
				if (signal.aborted || myLoadSeq !== loadSeq) return;
				const snapRev = typeof snap?.state?.revision === "number" ? snap.state.revision : -1;
				if (snapRev >= 0 && snapRev < lastRevision) return;
				if (snapRev >= 0) {
					lastRevision = snapRev;
				}
				data = {
					...modelsRes,
					aiSettings: snap.aiSettings ?? modelsRes.aiSettings,
				};
				practiceSettings = snap.practiceSettings ?? { ...DEFAULT_PRACTICE_SETTINGS };
				errorText = null;
			} catch (error) {
				if (signal.aborted || myLoadSeq !== loadSeq) return;
				errorText = formatErrorMessage(error);
			}
			render();
		};

		const savePracticePatch = async (patch: Partial<PracticeFsrsSettings>): Promise<void> => {
			if (signal.aborted) return;
			loadSeq += 1;
			const mySaveSeq = ++saveSeq;
			errorText = null;
			infoText = null;
			try {
				const snap = await ctx.call<PlannerSnapshot>("save-practice-settings", {
					...patch,
				});
				if (signal.aborted) return;
				const snapRev = typeof snap?.state?.revision === "number" ? snap.state.revision : -1;
				if (snapRev >= 0) {
					if (snapRev < lastRevision) return;
					lastRevision = snapRev;
				} else if (mySaveSeq !== saveSeq) {
					return;
				}
				practiceSettings = snap.practiceSettings;
				if (data && snap.aiSettings) {
					data = { ...data, aiSettings: snap.aiSettings };
				}
				if (mySaveSeq === saveSeq) {
					infoText = "Gyakorlási beállítások elmentve.";
				}
				render();
			} catch (error) {
				if (signal.aborted) return;
				if (mySaveSeq === saveSeq) {
					errorText = formatErrorMessage(error);
					render();
				}
				throw error;
			}
		};

		const savePatch = async (patch: Partial<ExamPlannerAiSettings>): Promise<void> => {
			if (signal.aborted) return;
			loadSeq += 1;
			const mySaveSeq = ++saveSeq;
			errorText = null;
			infoText = null;
			try {
				const snap = await ctx.call<PlannerSnapshot>("save-ai-settings", {
					...patch,
				});
				if (signal.aborted) return;
				const snapRev = typeof snap?.state?.revision === "number" ? snap.state.revision : -1;
				if (snapRev >= 0) {
					if (snapRev < lastRevision) return;
					lastRevision = snapRev;
				} else if (mySaveSeq !== saveSeq) {
					return;
				}
				if (data && snap.aiSettings) {
					data = { ...data, aiSettings: snap.aiSettings };
				}
				if (snap.practiceSettings) {
					practiceSettings = snap.practiceSettings;
				}
				if (mySaveSeq === saveSeq) {
					infoText = "Beállítások elmentve.";
				}
				render();
			} catch (error) {
				if (signal.aborted) return;
				if (mySaveSeq === saveSeq) {
					errorText = formatErrorMessage(error);
					render();
				}
				throw error;
			}
		};

		const onAbort = () => {
			renderAbort?.abort();
			renderAbort = null;
		};
		signal.addEventListener("abort", onAbort, { once: true });

		const unsubNotif = ctx.onNotification((event) => {
			if (event.topic === "state-changed") void loadModels();
		});
		const unsubResync = ctx.onResync(() => {
			void loadModels();
		});

		render();
		void loadModels();

		return () => {
			signal.removeEventListener("abort", onAbort);
			onAbort();
			unsubNotif();
			unsubResync();
			container.replaceChildren();
		};
	});

	return unregister;
}
