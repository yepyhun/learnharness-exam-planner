import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import type { PlannerSnapshot } from "../src/types.ts";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function resolveHostPluginsContract(): string | null {
	const envRoot = process.env.LEARNHARNESS_REPO_ROOT?.trim();
	if (envRoot) {
		const candidate = path.join(envRoot, "src", "core", "plugins.ts");
		if (!fs.existsSync(candidate)) {
			throw new Error(`LEARNHARNESS_REPO_ROOT nem tartalmazza a src/core/plugins.ts fájlt: ${candidate}`);
		}
		return candidate;
	}
	const relativeCandidate = path.resolve(PROJECT_ROOT, "..", "..", "src", "core", "plugins.ts");
	if (fs.existsSync(relativeCandidate)) return relativeCandidate;
	return null;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("EARS-6 & EARS-7: Host kompatibilitás, biztonsági szkenner, built dist/backend.cjs & installPluginLocal smoke", () => {
	it("valódi host parsePluginManifest(v0.7.0) elfogadja manifest.json-t és dist/manifest.json-t", async () => {
		const srcManifest = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "manifest.json"), "utf8"));
		const distManifestPath = path.join(PROJECT_ROOT, "dist", "manifest.json");
		assert.equal(fs.existsSync(distManifestPath), true, "dist/manifest.json hiányzik — futtasd előbb: npm run build");
		const distManifest = JSON.parse(fs.readFileSync(distManifestPath, "utf8"));
		assert.deepEqual(distManifest, srcManifest);

		const contractPath = resolveHostPluginsContract();
		if (contractPath) {
			const hostMod = await import(pathToFileURL(contractPath).href);
			const parsePluginManifest = hostMod.parsePluginManifest as (
				value: unknown,
				folder: string,
				appVersion: string,
			) => { id: string; apiVersion: number; main?: string; backend?: string; styles?: string };

			const parsedSrc = parsePluginManifest(srcManifest, "exam-planner", "0.7.0");
			assert.equal(parsedSrc.id, "exam-planner");
			assert.equal(parsedSrc.apiVersion, 1);
			assert.equal(parsedSrc.main, "main.js");
			assert.equal(parsedSrc.backend, "backend.cjs");
			assert.equal(parsedSrc.styles, "styles.css");

			const parsedDist = parsePluginManifest(distManifest, "exam-planner", "0.7.0");
			assert.deepEqual(parsedDist, parsedSrc);
		} else {
			// Standalone fallback ellenőrzés, ha nincs host repo csatolva
			assert.equal(distManifest.apiVersion, 1);
			assert.equal(distManifest.id, "exam-planner");
			assert.equal(distManifest.minAppVersion, "0.7.0");
			assert.equal(distManifest.main, "main.js");
			assert.equal(distManifest.backend, "backend.cjs");
			assert.equal(distManifest.styles, "styles.css");
		}
	});

	it("statikus biztonsági szkenner: 0 tiltott DOM/eval/network sink src/, dist/main.js és dist/backend.cjs fájlokban, 0 runtime dep", () => {
		const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
		assert.deepEqual(pkg.dependencies ?? {}, {});

		const forbiddenSecurityPattern =
			/\b(innerHTML|outerHTML|insertAdjacentHTML)\b|\beval\s*\(|\bnew\s+Function\b|\bchild_process\b|\bfetch\s*\(|\b(?:node:)?(?:http|https|net)\b/;
		const forbiddenHostImport = /learnharness-main|src\/core\/plugins|src\/store\//;

		const srcDir = path.join(PROJECT_ROOT, "src");
		const srcFiles = fs.readdirSync(srcDir).filter((f) => f.endsWith(".ts") || f.endsWith(".js"));
		for (const file of srcFiles) {
			const content = fs.readFileSync(path.join(srcDir, file), "utf8");
			assert.equal(forbiddenSecurityPattern.test(content), false, `Tiltott biztonsági minta: src/${file}`);
			assert.equal(forbiddenHostImport.test(content), false, `Privát host import: src/${file}`);
		}

		for (const distFile of ["main.js", "backend.cjs"]) {
			const content = fs.readFileSync(path.join(PROJECT_ROOT, "dist", distFile), "utf8");
			assert.equal(forbiddenSecurityPattern.test(content), false, `Tiltott biztonsági minta: dist/${distFile}`);
			assert.equal(forbiddenHostImport.test(content), false, `Privát host import: dist/${distFile}`);
		}
	});

	it("built dist/backend.cjs aktiválható és teljes RPC életciklust futtat valódi fájlrendszeren", async () => {
		const distBackendPath = path.join(PROJECT_ROOT, "dist", "backend.cjs");
		assert.equal(fs.existsSync(distBackendPath), true, "dist/backend.cjs hiányzik");

		const require = createRequire(import.meta.url);
		delete require.cache[distBackendPath];
		const mod = require(distBackendPath) as { activate?: (ctx: unknown) => (() => void) | void };
		const activateFn = mod.activate;
		assert.equal(typeof activateFn, "function");
		if (typeof activateFn !== "function") throw new Error("activate missing");

		const dataDir = makeTempDir("exam-planner-dist-data-");
		const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
		const emitted: Array<{ topic: string; data: unknown }> = [];
		const abortController = new AbortController();

		const dispose = activateFn({
			manifest: JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "dist", "manifest.json"), "utf8")),
			directory: path.join(PROJECT_ROOT, "dist"),
			dataDirectory: dataDir,
			signal: abortController.signal,
			cleanup: () => undefined,
			learning: {
				directory: dataDir,
				listSessions: () => [],
				getSession: () => null,
				graph: () => ({
					nodes: [],
					propositions: [],
					edges: [],
					logicalEdges: [],
					impLinks: [],
					chains: [],
					sessions: {},
					fileSources: {},
					nodeSessions: {},
					clusters: [],
				}),
			},
			handle(name: string, fn: (input: unknown) => unknown | Promise<unknown>) {
				handlers.set(name, fn);
				return () => handlers.delete(name);
			},
			events: {
				on: () => () => undefined,
				emit(topic: string, data?: unknown) {
					emitted.push({ topic, data });
				},
			},
		});

		try {
			const c = (await handlers.get("save-course")!({
				name: "Közgazdaságtan",
				color: "#a855f7",
				examDate: "2026-07-01",
				todayIso: "2026-06-15",
			})) as PlannerSnapshot;
			const courseId = c.state.courses[0]!.id;

			const b = (await handlers.get("bulk-add-topics")!({
				courseId,
				text: "1. Mikroökonómia\n2. Makroökonómia\n3. Pénzügytan",
				todayIso: "2026-06-15",
			})) as PlannerSnapshot;
			assert.equal(b.state.topics.length, 3);

			const exported = (await handlers.get("export-backup")!({})) as { json: string };
			assert.ok(exported.json.includes("Közgazdaságtan"));

			const reimported = (await handlers.get("import-backup")!({
				mode: "replace",
				rawJson: exported.json,
				todayIso: "2026-06-15",
			})) as PlannerSnapshot;
			assert.equal(reimported.state.courses.length, 1);
			assert.equal(reimported.state.topics.length, 3);
			assert.ok(emitted.length >= 3);
			assert.equal(fs.existsSync(path.join(dataDir, "exam-planner.json")), true);
			assert.equal(fs.existsSync(path.join(dataDir, "exam-planner.json.bak")), true);
		} finally {
			if (typeof dispose === "function") dispose();
		}
	});

	it("installPluginLocal temp pluginsDirectory-ba tisztán telepíti a built csomagot", async () => {
		const installerUrl = pathToFileURL(path.join(PROJECT_ROOT, "scripts", "install-plugin-local.mjs")).href;
		const { installPluginLocal } = (await import(installerUrl)) as {
			installPluginLocal: (opts: { project: string; pluginsDirectory: string }) => {
				id: string;
				directory: string;
				copied: boolean;
			};
		};

		const tempPluginsDir = makeTempDir("exam-planner-install-");
		const result = installPluginLocal({
			project: PROJECT_ROOT,
			pluginsDirectory: tempPluginsDir,
		});

		assert.equal(result.id, "exam-planner");
		assert.equal(result.copied, true);
		assert.equal(path.basename(result.directory), "dist");

		const installedFiles = fs.readdirSync(result.directory).sort();
		assert.deepEqual(installedFiles, ["backend.cjs", "main.js", "manifest.json", "styles.css"]);
	});
});
