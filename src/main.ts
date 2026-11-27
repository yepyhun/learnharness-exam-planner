import type { PluginFrontendContext } from "learnharness-plugin-api";
import { STATIC_CALENDAR_SVG } from "./ui-helpers.ts";
import { mountPlannerView } from "./view.ts";

export function activate(ctx: PluginFrontendContext): () => void {
	const unregisterView = ctx.registerView({
		id: "planner",
		name: "Vizsgatervező",
		mount: (container, signal) => mountPlannerView(ctx, container, signal),
	});

	const unregisterAction = ctx.registerAction({
		id: "open-planner",
		name: "Vizsgatervező",
		icon: STATIC_CALENDAR_SVG,
		run: () => {
			ctx.app.openView("planner");
		},
	});

	const unregisterPlacement = ctx.placeAction({
		id: "exam-planner-sidebar",
		actionId: "open-planner",
		location: "sidebar",
	});

	return () => {
		unregisterPlacement();
		unregisterAction();
		unregisterView();
	};
}
