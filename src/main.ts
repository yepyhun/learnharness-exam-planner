import type { PluginFrontendContext } from "learnharness-plugin-api";
import { registerCitationDecorator } from "./citation-decorator.ts";
import { registerStudyClipCapture } from "./clip-capture.ts";
import { registerMomentumTopBar } from "./momentum-ui.ts";
import { registerExamPlannerSettings } from "./settings.ts";
import { registerExamPlannerToolRenderers } from "./tool-card.ts";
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

	const momentumController = registerMomentumTopBar(ctx);
	const clipCaptureController = registerStudyClipCapture(ctx);
	const citationController = registerCitationDecorator(ctx);
	const unregisterToolRenderers = registerExamPlannerToolRenderers(ctx);
	const unregisterSettings = registerExamPlannerSettings(ctx);

	return () => {
		unregisterSettings();
		unregisterToolRenderers();
		citationController.dispose();
		clipCaptureController.dispose();
		momentumController.dispose();
		unregisterPlacement();
		unregisterAction();
		unregisterView();
	};
}
