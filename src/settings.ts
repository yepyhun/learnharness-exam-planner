import type { PluginFrontendContext, PluginSettingsSchema } from "learnharness-plugin-api";
import { localTodayIso } from "./planner.ts";
import type { ExamPlannerAiSettings, ExamPlannerModelRef, ListAiModelsResult, PlannerSnapshot } from "./types.ts";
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
		let errorText: string | null = null;
		let infoText: string | null = null;
		let renderAbort: AbortController | null = null;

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

			return {
				rows: [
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
			root.appendChild(createEl("h3", { className: "ep-settings-title", text: "Vizsgatervező — AI beállítások" }));

			if (errorText) {
				root.appendChild(createEl("div", { className: "ep-inline-error", text: errorText }));
			}
			if (infoText) {
				root.appendChild(createEl("div", { className: "ep-banner ep-banner-info", text: infoText }));
			}

			if (!data) {
				root.appendChild(createEl("div", { className: "ep-muted ep-small", text: "Elérhető AI modellek betöltése..." }));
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
			try {
				data = await ctx.call<ListAiModelsResult>("list-ai-models", {});
				errorText = null;
			} catch (error) {
				errorText = formatErrorMessage(error);
			}
			render();
		};

		const savePatch = async (patch: Partial<ExamPlannerAiSettings>): Promise<void> => {
			if (signal.aborted) return;
			errorText = null;
			infoText = null;
			try {
				const snap = await ctx.call<PlannerSnapshot>("save-ai-settings", {
					...patch,
					todayIso: localTodayIso(),
				});
				if (signal.aborted) return;
				if (data) {
					data = { ...data, aiSettings: snap.aiSettings };
				}
				infoText = "Beállítások elmentve.";
				render();
			} catch (error) {
				errorText = formatErrorMessage(error);
				render();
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
