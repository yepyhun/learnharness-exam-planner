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

function extractFetchCalls(content: string): string[] {
	const matches: string[] = [];
	const re = /\bfetch\s*\(\s*([^,\)\n]+)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(content)) !== null) {
		matches.push(m[1]!.trim());
	}
	return matches;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("EARS-07: Host kompatibilitás, v4.10.1 manifest, biztonsági szkenner, built dist/backend.cjs & installPluginLocal smoke", () => {
	it("valódi host parsePluginManifest(v0.7.0) elfogadja manifest.json-t és dist/manifest.json-t (v4.10.1)", async () => {
		const srcManifest = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "manifest.json"), "utf8"));
		const distManifestPath = path.join(PROJECT_ROOT, "dist", "manifest.json");
		assert.equal(fs.existsSync(distManifestPath), true, "dist/manifest.json hiányzik — futtasd előbb: npm run build");
		const distManifest = JSON.parse(fs.readFileSync(distManifestPath, "utf8"));
		assert.deepEqual(distManifest, srcManifest);
		assert.equal(srcManifest.version, "4.10.1");

		const contractPath = resolveHostPluginsContract();
		if (contractPath) {
			const hostMod = await import(pathToFileURL(contractPath).href);
			const parsePluginManifest = hostMod.parsePluginManifest as (
				value: unknown,
				folder: string,
				appVersion: string,
			) => { id: string; version: string; apiVersion: number; main?: string; backend?: string; styles?: string };

			const parsedSrc = parsePluginManifest(srcManifest, "exam-planner", "0.7.0");
			assert.equal(parsedSrc.id, "exam-planner");
			assert.equal(parsedSrc.version, "4.10.1");
			assert.equal(parsedSrc.apiVersion, 1);
			assert.equal(parsedSrc.main, "main.js");
			assert.equal(parsedSrc.backend, "backend.cjs");
			assert.equal(parsedSrc.styles, "styles.css");

			const parsedDist = parsePluginManifest(distManifest, "exam-planner", "0.7.0");
			assert.deepEqual(parsedDist, parsedSrc);
		} else {
			assert.equal(distManifest.apiVersion, 1);
			assert.equal(distManifest.id, "exam-planner");
			assert.equal(distManifest.version, "4.10.1");
			assert.equal(distManifest.minAppVersion, "0.7.0");
			assert.equal(distManifest.main, "main.js");
			assert.equal(distManifest.backend, "backend.cjs");
			assert.equal(distManifest.styles, "styles.css");
		}
	});

	it("statikus biztonsági & privacy szkenner: 0 tiltott sink, backendben 0 fetch, frontendben csak same-origin /api/chats és /api/plugins/learning-path/call, 0 runtime dep, 0 @earendil-works/typebox import", () => {
		const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
		assert.deepEqual(pkg.dependencies ?? {}, {});
		assert.equal(pkg.version, "4.10.1");

		const ALLOWED_FRONTEND_FETCH_ARGS = new Set([
			'"/api/chats"',
			"'/api/chats'",
			'"/api/plugins/learning-path/call"',
			"'/api/plugins/learning-path/call'",
			'"/api/plugins/image-occlusion/call"',
			"'/api/plugins/image-occlusion/call'",
		]);

		const forbiddenUniversalPattern =
			/\b(innerHTML|outerHTML|insertAdjacentHTML)\b|\beval\s*\(|\bnew\s+Function\b|\bchild_process\b|\b(?:node:)?(?:http|https|net)\b/;
		const forbiddenFetchPattern = /\bfetch\s*\(/;
		const forbiddenDirectDeps = /from\s+["'](?:@earendil-works\/|typebox)/;
		const forbiddenHostImport = /learnharness-main|src\/core\/plugins|src\/store\//;

		const srcDir = path.join(PROJECT_ROOT, "src");
		const srcFiles = fs.readdirSync(srcDir).filter((f) => f.endsWith(".ts") || f.endsWith(".js"));
		for (const file of srcFiles) {
			const content = fs.readFileSync(path.join(srcDir, file), "utf8");
			assert.equal(forbiddenUniversalPattern.test(content), false, `Tiltott biztonsági minta: src/${file}`);
			assert.equal(forbiddenHostImport.test(content), false, `Privát host import: src/${file}`);
			assert.equal(forbiddenDirectDeps.test(content), false, `Tiltott közvetlen dep import: src/${file}`);

			if (file === "session-launcher.ts") {
				const fetchArgs = extractFetchCalls(content);
				assert.ok(fetchArgs.length >= 2, "src/session-launcher.ts kell tartalmazzon same-origin /api/chats és /api/plugins/learning-path/call fetch-et");
				for (const arg of fetchArgs) {
					assert.equal(
						ALLOWED_FRONTEND_FETCH_ARGS.has(arg),
						true,
						`Csak engedélyezett same-origin fetch használható src/session-launcher.ts-ben, kapott: ${arg}`,
					);
				}
			} else if (file === "view.ts") {
				const fetchArgs = extractFetchCalls(content);
				for (const arg of fetchArgs) {
					assert.equal(
						arg === '"/api/plugins/image-occlusion/call"' || arg === "'/api/plugins/image-occlusion/call'",
						true,
						`src/view.ts kizárólag "/api/plugins/image-occlusion/call" fetch-et hívhat, kapott: ${arg}`,
					);
				}
			} else {
				assert.equal(forbiddenFetchPattern.test(content), false, `Tiltott fetch hívás: src/${file}`);
			}
		}

		// dist/backend.cjs: 0 fetch + 0 tiltott sink
		const distBackend = fs.readFileSync(path.join(PROJECT_ROOT, "dist", "backend.cjs"), "utf8");
		assert.equal(forbiddenUniversalPattern.test(distBackend), false, "Tiltott biztonsági minta: dist/backend.cjs");
		assert.equal(forbiddenFetchPattern.test(distBackend), false, "Tiltott fetch hívás: dist/backend.cjs");
		assert.equal(forbiddenHostImport.test(distBackend), false, "Privát host import: dist/backend.cjs");

		// dist/main.js: 0 tiltott sink, és minden fetch kizárólag az engedélyezett 2 same-origin végpont
		const distMain = fs.readFileSync(path.join(PROJECT_ROOT, "dist", "main.js"), "utf8");
		assert.equal(forbiddenUniversalPattern.test(distMain), false, "Tiltott biztonsági minta: dist/main.js");
		assert.equal(forbiddenHostImport.test(distMain), false, "Privát host import: dist/main.js");
		const mainFetchArgs = extractFetchCalls(distMain);
		assert.ok(mainFetchArgs.length >= 1, "dist/main.js kell tartalmazzon same-origin fetch-et");
		for (const arg of mainFetchArgs) {
			assert.equal(
				ALLOWED_FRONTEND_FETCH_ARGS.has(arg),
				true,
				`Csak same-origin "/api/chats" vagy "/api/plugins/learning-path/call" fetch engedélyezett dist/main.js-ben, kapott: ${arg}`,
			);
		}

		// Privacy / szakos példa tiltólista ellenőrzése a teljes plugin repóban (kódpontokkal összeállítva)
		const forbiddenPrivacy = new RegExp(
			[
				String.fromCharCode(105, 109, 114, 101, 107),
				`\\b${String.fromCharCode(116, 111, 109, 105)}\\b`,
				String.fromCharCode(67, 58, 92, 92, 85, 115, 101, 114, 115, 92, 92),
				String.fromCharCode(193, 79, 75),
				String.fromCharCode(65, 110, 97, 116, 243, 109, 105, 97),
				String.fromCharCode(201, 108, 101, 116, 116, 97, 110),
				String.fromCharCode(98, 105, 102, 105, 122),
				String.fromCharCode(115, 101, 106, 116),
				String.fromCharCode(78, 101, 112, 116, 117, 110),
			].join("|"),
			"i",
		);

		const filesToScan: string[] = [
			path.join(PROJECT_ROOT, "manifest.json"),
			path.join(PROJECT_ROOT, "package.json"),
			path.join(PROJECT_ROOT, "README.md"),
		];
		for (const dirName of ["src", "tests", "scripts", "dist"]) {
			const fullDir = path.join(PROJECT_ROOT, dirName);
			if (!fs.existsSync(fullDir)) continue;
			for (const entry of fs.readdirSync(fullDir)) {
				const fullPath = path.join(fullDir, entry);
				if (fs.statSync(fullPath).isFile()) filesToScan.push(fullPath);
			}
		}
		for (const filePath of filesToScan) {
			const content = fs.readFileSync(filePath, "utf8");
			assert.equal(
				forbiddenPrivacy.test(content),
				false,
				`Tiltott személyes/szakos minta található itt: ${path.relative(PROJECT_ROOT, filePath)}`,
			);
		}
	});

	it("built dist/backend.cjs aktiválható és teljes RPC + ágens életciklust futtat valódi fájlrendszeren", async () => {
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
		let registeredInstructions = 0;
		let registeredTools = 0;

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
			inference: {
				catalog: async () => ({
					models: [],
					defaults: null,
					rolePins: {},
					slots: { strong: null, cheap: null, vision: null },
					providers: [],
				}),
				stream: async function* () {
					throw new Error("unused");
				},
				complete: async () => {
					throw new Error("unused");
				},
			},
			registerInstructions: () => {
				registeredInstructions += 1;
				return () => undefined;
			},
			registerTools: () => {
				registeredTools += 1;
				return () => undefined;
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
			assert.equal(registeredInstructions, 3);
			assert.equal(registeredTools, 1);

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
		assert.deepEqual(installedFiles, [
			"FSRS-LICENSE.txt",
			"LICENSE",
			"backend.cjs",
			"main.js",
			"manifest.json",
			"styles.css",
		]);
	});
});
