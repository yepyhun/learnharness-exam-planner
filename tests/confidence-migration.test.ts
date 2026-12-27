import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { PluginBackendContext, PluginManifest, PluginTools } from "learnharness-plugin-api";
import { EXAM_PLANNER_INSTRUCTIONS, createExamPlannerTools } from "../src/agent-tools.ts";
import { activate } from "../src/backend.ts";
import { createZipBuffer, extractExamBundleZip, type BundleUploadBeginResult } from "../src/bundle-io.ts";
import {
	CONFIDENCE_RUBRIC,
	formatConfidenceCompact,
	formatConfidenceOption,
	formatConfidenceRubricPromptLines,
	formatConfidenceTooltip,
	getConfidenceEntry,
	isConfidenceLevel,
	isLegacyConfidence1to5,
	migrateConfidenceV1ToV2,
} from "../src/confidence.ts";
import { createConfidencePill, createConfidenceSelectWidget } from "../src/confidence-ui.ts";
import { buildPracticePrompt, buildStudyPrompt, buildTodayFocus, calculateCourseMetrics } from "../src/planner.ts";
import { ExamPlannerStore, validateBackupPayload, validateStateRecordsDetailed } from "../src/store.ts";
import {
	BACKUP_FORMAT,
	CONFIDENCE_LEVELS,
	EXAM_PLANNER_STATE_VERSION,
	HIGH_SELF_CONFIDENCE_THRESHOLD,
	LEGACY_CONFIDENCE_LEVELS,
	TEACH_ONLY_CONFIDENCE_CAP,
	type BundleExportBeginResult,
	type BundleExportChunkResult,
	type BundleImportCommitResult,
	type ConfidenceLevel,
	type Course,
	type ExportBackupResult,
	type PlannerSnapshot,
	type Topic,
	type TopicEvidenceSummary,
} from "../src/types.ts";
import { describeTopicEvidenceBadge } from "../src/view.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ep-conf-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function makeV1StateJson(options?: { oversizedNotes?: boolean }) {
	const oversized = options?.oversizedNotes ? "A".repeat(35_000) : "Rövid jegyzet";
	return {
		version: 1,
		revision: 4,
		courses: [
			{
				id: "c1",
				name: "Lineáris algebra",
				color: "#3b82f6",
				examDate: "2026-07-01",
				bufferDays: 3,
				dailyTarget: 2,
				createdAt: "2026-05-01T08:00:00.000Z",
				updatedAt: "2026-05-10T08:00:00.000Z",
			},
		],
		topics: [1, 2, 3, 4, 5].map((lvl, idx) => ({
			id: `t${lvl}`,
			courseId: "c1",
			order: idx,
			title: `Tétel ${lvl}`,
			status: lvl === 1 ? "not_started" : lvl >= 4 ? "understood" : "in_progress",
			confidence: lvl,
			notes: idx === 0 ? oversized : "",
			lastReviewedAt: lvl === 1 ? null : "2026-05-10",
			linkedSessionIds: [],
			linkedNodeIds: [],
			createdAt: "2026-05-01T08:00:00.000Z",
			updatedAt: "2026-05-10T08:00:00.000Z",
		})),
		proposals: [
			{
				id: "p-pending",
				status: "pending",
				chatId: "chat-1",
				toolCallId: "tc-1",
				topicId: "t2",
				courseId: "c1",
				topicTitleSnapshot: "Tétel 2",
				courseNameSnapshot: "Lineáris algebra",
				beforeStatus: "in_progress",
				beforeConfidence: 2,
				proposedStatus: "understood",
				proposedConfidence: 4,
				noteAppend: "Jó válasz",
				reason: "Önálló példa rendben",
				linkCurrentSession: true,
				createdAt: "2026-05-10T09:00:00.000Z",
				updatedAt: "2026-05-10T09:00:00.000Z",
			},
			{
				id: "p-applied",
				status: "applied",
				chatId: "chat-2",
				toolCallId: "tc-2",
				topicId: "t5",
				courseId: "c1",
				topicTitleSnapshot: "Tétel 5",
				courseNameSnapshot: "Lineáris algebra",
				beforeStatus: "in_progress",
				beforeConfidence: 3,
				proposedStatus: "understood",
				proposedConfidence: 5,
				appliedStatus: "understood",
				appliedConfidence: 5,
				noteAppend: "",
				reason: "Kész",
				linkCurrentSession: false,
				createdAt: "2026-05-10T10:00:00.000Z",
				updatedAt: "2026-05-10T10:05:00.000Z",
			},
			{
				id: "p-dismissed",
				status: "dismissed",
				chatId: "chat-3",
				toolCallId: "tc-3",
				topicId: "t1",
				courseId: "c1",
				topicTitleSnapshot: "Tétel 1",
				courseNameSnapshot: "Lineáris algebra",
				beforeStatus: "not_started",
				beforeConfidence: 1,
				proposedStatus: "in_progress",
				proposedConfidence: 2,
				noteAppend: "",
				reason: "Még nem",
				linkCurrentSession: true,
				createdAt: "2026-05-10T11:00:00.000Z",
				updatedAt: "2026-05-10T11:05:00.000Z",
			},
		],
	};
}

function createBackendHarness(dataDirectory: string) {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const toolFactories: PluginTools[] = [];
	const abortController = new AbortController();

	const ctx = {
		manifest: {
			id: "exam-planner",
			name: "Exam Planner",
			version: "4.4.0",
			apiVersion: 1,
			minAppVersion: "0.7.0",
		} as PluginManifest,
		directory: dataDirectory,
		dataDirectory,
		signal: abortController.signal,
		cleanup: () => undefined,
		learning: {
			directory: dataDirectory,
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
			readGraphFile: () => {
				throw new Error("unused");
			},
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
		handle(name: string, fn: (input: unknown) => unknown | Promise<unknown>) {
			handlers.set(name, fn);
			return () => handlers.delete(name);
		},
		events: {
			on: () => () => undefined,
			emit: () => undefined,
		},
		registerInstructions: () => () => undefined,
		registerTools(factory: PluginTools) {
			toolFactories.push(factory);
			return () => undefined;
		},
	} as unknown as PluginBackendContext;

	const dispose = activate(ctx);
	return {
		dispose: () => {
			if (typeof dispose === "function") dispose();
			abortController.abort();
		},
		toolFactories,
		async call<T = PlannerSnapshot>(name: string, input?: unknown): Promise<T> {
			const fn = handlers.get(name);
			if (!fn) throw new Error(`Missing handler: ${name}`);
			return (await fn(input)) as T;
		},
	};
}

async function importZipViaRpc(
	call: <T>(name: string, input?: unknown) => Promise<T>,
	zipBytes: Buffer,
	mode: "merge" | "replace",
	todayIso = "2026-06-01",
): Promise<BundleImportCommitResult> {
	const sha256 = createHash("sha256").update(zipBytes).digest("hex");
	const began = await call<BundleUploadBeginResult>("bundle-import-begin", {
		totalBytes: zipBytes.length,
		sha256,
		mode,
	});
	await call("bundle-import-chunk", {
		uploadId: began.uploadId,
		seq: 0,
		base64: zipBytes.toString("base64"),
	});
	return call<BundleImportCommitResult>("bundle-import-commit", {
		uploadId: began.uploadId,
		todayIso,
	});
}

describe("lh-bp8 S1: Rubric SSOT & kompatibilitási integritás", () => {
	it("CONFIDENCE_RUBRIC 1..10 egyedi 25..42 kar. címkékkel, requiresPractice >= 7 és 0 biztonsági/privacy találat", () => {
		assert.equal(EXAM_PLANNER_STATE_VERSION, 2);
		assert.equal(HIGH_SELF_CONFIDENCE_THRESHOLD, 7);
		assert.equal(TEACH_ONLY_CONFIDENCE_CAP, 6);
		assert.deepEqual([...CONFIDENCE_LEVELS], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		assert.deepEqual([...LEGACY_CONFIDENCE_LEVELS], [1, 2, 3, 4, 5]);
		assert.equal(CONFIDENCE_RUBRIC.length, 10);

		const forbiddenUniversal =
			/\b(innerHTML|outerHTML|insertAdjacentHTML)\b|\beval\s*\(|\bnew\s+Function\b|\bchild_process\b|\b(?:node:)?(?:http|https|net)\b/;

		const seenLabels = new Set<string>();
		for (let i = 0; i < 10; i += 1) {
			const lvl = (i + 1) as ConfidenceLevel;
			const entry = CONFIDENCE_RUBRIC[i]!;
			assert.equal(entry.level, lvl);
			assert.equal(entry.requiresPractice, lvl >= 7);
			assert.ok(
				entry.label.length >= 25 && entry.label.length <= 42,
				`Level ${lvl} label length out of range (${entry.label.length}): "${entry.label}"`,
			);
			assert.equal(seenLabels.has(entry.label), false, `Duplicate label: ${entry.label}`);
			seenLabels.add(entry.label);
			assert.equal(forbiddenUniversal.test(entry.label), false, `Forbidden token in label ${lvl}`);
			assert.equal(forbiddenUniversal.test(entry.criterion), false, `Forbidden token in criterion ${lvl}`);
			assert.equal(getConfidenceEntry(lvl), entry);
			assert.equal(formatConfidenceCompact(lvl), `${lvl}/10`);
			assert.equal(formatConfidenceOption(lvl), `${lvl}/10 — ${entry.label}`);
			assert.equal(formatConfidenceTooltip(lvl), `${lvl}/10 — ${entry.label}\n${entry.criterion}`);
		}

		assert.deepEqual(
			LEGACY_CONFIDENCE_LEVELS.map((l) => migrateConfidenceV1ToV2(l)),
			[1, 3, 5, 7, 9],
		);
		assert.equal(isConfidenceLevel(1), true);
		assert.equal(isConfidenceLevel(10), true);
		assert.equal(isConfidenceLevel(0), false);
		assert.equal(isConfidenceLevel(11), false);
		assert.equal(isConfidenceLevel(5.5), false);
		assert.equal(isLegacyConfidence1to5(5), true);
		assert.equal(isLegacyConfidence1to5(6), false);

		const promptLines = formatConfidenceRubricPromptLines();
		for (const entry of CONFIDENCE_RUBRIC) {
			assert.ok(promptLines.includes(`${entry.level}/10: ${entry.label}`));
		}
	});
});

describe("lh-bp8 S2 & S3: Store v1->v2 migráció, idempotencia, fail-closed & rollback biztonság", () => {
	it("v1 exam-planner.json (topics 1..5, proposals, 35k oversized jegyzet) veszteségmentesen v2-re frissül, v1-backup egyszer mentődik, idempotens újratöltéssel", () => {
		const dir = makeTempDir("ep-v1-mig-");
		const v1Obj = makeV1StateJson({ oversizedNotes: true });
		const rawV1 = JSON.stringify(v1Obj, null, "\t") + "\n";
		const primaryPath = path.join(dir, "exam-planner.json");
		const v1BackupPath = path.join(dir, "exam-planner.v1-backup.json");
		const bakPath = path.join(dir, "exam-planner.json.bak");
		fs.writeFileSync(primaryPath, rawV1, "utf8");

		const store = new ExamPlannerStore(dir);
		const first = store.load();
		assert.equal(first.state.version, 2);
		assert.deepEqual(
			first.state.topics.map((t) => t.confidence),
			[1, 3, 5, 7, 9],
		);
		assert.equal(first.state.topics[0]!.notes.length, 35_000);
		assert.ok(first.recoveryWarning, "oversized-note warning megmarad");
		assert.equal(first.recoveryWarning?.corruptBackupFile, "");

		const [pPending, pApplied, pDismissed] = first.state.proposals ?? [];
		assert.equal(pPending?.beforeConfidence, 3);
		assert.equal(pPending?.proposedConfidence, 7);
		assert.equal(pApplied?.beforeConfidence, 5);
		assert.equal(pApplied?.proposedConfidence, 9);
		assert.equal(pApplied?.appliedConfidence, 9);
		assert.equal(pDismissed?.beforeConfidence, 1);
		assert.equal(pDismissed?.proposedConfidence, 3);

		// Egyetlen v1 backup az eredeti nyers bájtokkal
		assert.equal(fs.existsSync(v1BackupPath), true);
		assert.equal(fs.readFileSync(v1BackupPath, "utf8"), rawV1);

		// Fő fájl és .bak is v2 lett, 0 .corrupt-* karantén
		const filesAfter = fs.readdirSync(dir);
		assert.equal(
			filesAfter.some((f) => f.includes(".corrupt-")),
			false,
		);
		const onDisk = JSON.parse(fs.readFileSync(primaryPath, "utf8")) as { version: number; topics: Array<{ confidence: number }> };
		assert.equal(onDisk.version, 2);
		assert.deepEqual(
			onDisk.topics.map((t) => t.confidence),
			[1, 3, 5, 7, 9],
		);
		const onDiskBak = JSON.parse(fs.readFileSync(bakPath, "utf8")) as { version: number };
		assert.equal(onDiskBak.version, 2);

		// FileFingerprint szinkronban van
		assert.equal(store.hasExternalDiskChange(), false);

		// Idempotens újratöltés: 0 írás, értékek maradnak 1,3,5,7,9 (NEM 1,5,9,...)
		const mtimeBefore = fs.statSync(primaryPath).mtimeMs;
		const store2 = new ExamPlannerStore(dir);
		const second = store2.load();
		assert.equal(second.state.version, 2);
		assert.deepEqual(
			second.state.topics.map((t) => t.confidence),
			[1, 3, 5, 7, 9],
		);
		assert.equal(fs.statSync(primaryPath).mtimeMs, mtimeBefore);

		// validateStateRecordsDetailed idempotencia közvetlenül is
		const revalidated = validateStateRecordsDetailed(second.state, { allowOversizedNotes: true });
		assert.equal(revalidated.migratedFromVersion, null);
		assert.deepEqual(revalidated.state, second.state);

		// Meglévő exam-planner.v1-backup.json nem íródik felül, ha új v1 fájl érkezik
		const sentinelBackup = '{"sentinel":"keep-original-v1"}\n';
		fs.writeFileSync(v1BackupPath, sentinelBackup, "utf8");
		fs.writeFileSync(primaryPath, rawV1, "utf8");
		const store3 = new ExamPlannerStore(dir);
		const third = store3.load();
		assert.equal(third.state.version, 2);
		assert.equal(fs.readFileSync(v1BackupPath, "utf8"), sentinelBackup);
	});

	it("v1->v2 mentési hiba (nem-fájl/symlink v1-backup útvonal) fail-closed propagál 0 .corrupt-* karanténnal és sértetlen v1 fájllal", () => {
		const dir = makeTempDir("ep-v1-failclosed-");
		const rawV1 = JSON.stringify(makeV1StateJson(), null, "\t") + "\n";
		const primaryPath = path.join(dir, "exam-planner.json");
		const v1BackupPath = path.join(dir, "exam-planner.v1-backup.json");
		fs.writeFileSync(primaryPath, rawV1, "utf8");
		// Könyvtár a v1-backup helyén determinisztikusan kiváltja az assertSafeChildFile hibát minden OS-en
		fs.mkdirSync(v1BackupPath);

		const store = new ExamPlannerStore(dir);
		assert.throws(() => store.load(), /Symlink vagy nem-fájl/);

		// 0 .corrupt-* átnevezés, az eredeti v1 főfájl 100% érintetlen!
		const files = fs.readdirSync(dir);
		assert.equal(
			files.some((f) => f.includes(".corrupt-")),
			false,
		);
		assert.equal(fs.readFileSync(primaryPath, "utf8"), rawV1);
	});

	it("szigorú v1 validáció elutasítja a confidence 6/0 értékeket, és version: 3 fail-closed 0 írással minden belépési ponton", () => {
		const badV1High = makeV1StateJson();
		badV1High.topics[0]!.confidence = 6;
		assert.throws(() => validateStateRecordsDetailed(badV1High), /1 és 5/);

		const badV1Zero = makeV1StateJson();
		badV1Zero.topics[0]!.confidence = 0;
		assert.throws(() => validateStateRecordsDetailed(badV1Zero), /1 és 5/);

		// version: 3 fail-closed load()-ban
		const dir = makeTempDir("ep-v3-");
		const primaryPath = path.join(dir, "exam-planner.json");
		const futureJson = JSON.stringify({ version: 3, revision: 1, courses: [], topics: [] });
		fs.writeFileSync(primaryPath, futureJson, "utf8");

		const store = new ExamPlannerStore(dir);
		assert.throws(() => store.load(), /version: 3.*\(v2\)/);
		assert.equal(fs.readFileSync(primaryPath, "utf8"), futureJson);
		assert.equal(
			fs.readdirSync(dir).some((f) => f.includes(".corrupt-")),
			false,
		);

		// version: 3 fail-closed reloadIfChangedOnDisk()-ben
		const dir2 = makeTempDir("ep-v3-reload-");
		const store2 = new ExamPlannerStore(dir2);
		store2.load();
		fs.writeFileSync(path.join(dir2, "exam-planner.json"), futureJson, "utf8");
		const reloaded = store2.reloadIfChangedOnDisk();
		assert.equal(reloaded.changed, true);
		assert.ok("error" in reloaded && typeof reloaded.error === "string");
		assert.match(reloaded.error, /version: 3.*\(v2\)/);
		assert.equal(fs.readFileSync(path.join(dir2, "exam-planner.json"), "utf8"), futureJson);
	});

	it("sérült főfájl + érvényes v1 .bak visszaállítja és v2-re frissíti az adatokat", () => {
		const dir = makeTempDir("ep-v1-bak-");
		fs.writeFileSync(path.join(dir, "exam-planner.json"), "{broken json", "utf8");
		fs.writeFileSync(path.join(dir, "exam-planner.json.bak"), JSON.stringify(makeV1StateJson()), "utf8");

		const store = new ExamPlannerStore(dir);
		const loaded = store.load();
		assert.equal(loaded.state.version, 2);
		assert.deepEqual(
			loaded.state.topics.map((t) => t.confidence),
			[1, 3, 5, 7, 9],
		);
		assert.ok(loaded.recoveryWarning?.corruptBackupFile.includes(".corrupt-"));
		const persisted = JSON.parse(fs.readFileSync(path.join(dir, "exam-planner.json"), "utf8")) as { version: number };
		assert.equal(persisted.version, 2);
	});

	it("külsőleg írt v1 fájl reloadIfChangedOnDisk()-ben memóriában v2-re frissül 0 lemezírással, majd save() v2-t ír ki", () => {
		const dir = makeTempDir("ep-ext-v1-");
		const store = new ExamPlannerStore(dir);
		store.load();

		const primaryPath = path.join(dir, "exam-planner.json");
		const rawV1 = JSON.stringify(makeV1StateJson(), null, "\t") + "\n";
		fs.writeFileSync(primaryPath, rawV1, "utf8");

		const reloaded = store.reloadIfChangedOnDisk();
		assert.equal(reloaded.changed, true);
		assert.ok("result" in reloaded && reloaded.result);
		assert.equal(reloaded.result.state.version, 2);
		assert.deepEqual(
			reloaded.result.state.topics.map((t) => t.confidence),
			[1, 3, 5, 7, 9],
		);
		// Read-only reload NEM ír lemezre
		assert.equal(fs.readFileSync(primaryPath, "utf8"), rawV1);
		// Második hívás: changed: false (fingerprint a v1 bájtokat követi)
		assert.deepEqual(store.reloadIfChangedOnDisk(), { changed: false });

		// Következő save() atomian v2-t ír
		store.save(reloaded.result.state);
		const savedOnDisk = JSON.parse(fs.readFileSync(primaryPath, "utf8")) as { version: number };
		assert.equal(savedOnDisk.version, 2);
	});
});

describe("lh-bp8 S4: JSON Backup & ExamBundle .zip v1/v2 kompatibilitás", () => {
	it("export-backup v2-t ír, import-backup elfogadja v1 (migrált) és v2 mentéseket, elutasítja v3-at", async () => {
		const dir = makeTempDir("ep-backup-");
		const h = createBackendHarness(dir);
		try {
			const c = await h.call("save-course", {
				name: "Analízis",
				color: "#22c55e",
				examDate: "2026-07-15",
				todayIso: "2026-06-01",
			});
			const courseId = c.state.courses[0]!.id;
			await h.call("save-topic", {
				courseId,
				title: "Határérték",
				status: "understood",
				confidence: 8,
				todayIso: "2026-06-01",
			});

			const exported = await h.call<ExportBackupResult>("export-backup");
			assert.equal(exported.backup.version, 2);
			assert.equal(exported.backup.topics[0]!.confidence, 8);

			// v1 backup import (confidence: 4 -> 7, confidence: 2 -> 3)
			const v1Backup = JSON.stringify({
				format: BACKUP_FORMAT,
				version: 1,
				exportedAt: "2026-06-01T10:00:00.000Z",
				courses: [
					{
						id: "c-v1",
						name: "Régi tárgy",
						color: "#3b82f6",
						examDate: "2026-07-20",
						bufferDays: 3,
						dailyTarget: 2,
						createdAt: "2026-05-01T00:00:00.000Z",
						updatedAt: "2026-05-01T00:00:00.000Z",
					},
				],
				topics: [
					{
						id: "t-v1-a",
						courseId: "c-v1",
						order: 0,
						title: "Régi tétel A",
						status: "understood",
						confidence: 4,
						notes: "",
						lastReviewedAt: null,
						linkedSessionIds: [],
						linkedNodeIds: [],
						createdAt: "2026-05-01T00:00:00.000Z",
						updatedAt: "2026-05-01T00:00:00.000Z",
					},
					{
						id: "t-v1-b",
						courseId: "c-v1",
						order: 1,
						title: "Régi tétel B",
						status: "in_progress",
						confidence: 2,
						notes: "",
						lastReviewedAt: null,
						linkedSessionIds: [],
						linkedNodeIds: [],
						createdAt: "2026-05-01T00:00:00.000Z",
						updatedAt: "2026-05-01T00:00:00.000Z",
					},
				],
			});
			const importedV1 = await h.call("import-backup", {
				mode: "replace",
				rawJson: v1Backup,
				todayIso: "2026-06-01",
			});
			assert.equal(importedV1.state.version, 2);
			assert.deepEqual(
				importedV1.state.topics.map((t) => t.confidence),
				[7, 3],
			);

			// v2 backup visszaimportálása
			const importedV2 = await h.call("import-backup", {
				mode: "replace",
				rawJson: exported.json,
				todayIso: "2026-06-01",
			});
			assert.equal(importedV2.state.topics[0]!.confidence, 8);

			// v3 backup elutasítva
			assert.throws(
				() =>
					validateBackupPayload(
						JSON.stringify({
							format: BACKUP_FORMAT,
							version: 3,
							exportedAt: "2026-06-01T10:00:00.000Z",
							courses: [],
							topics: [],
						}),
					),
				/Nem támogatott backup verzió/,
			);
		} finally {
			h.dispose();
		}
	});

	it("ExamBundle: legacy (confidenceScale nélkül) 4->7, confidenceScale: 10 8->8, invalid scale elutasítva, merge megőrzi helyit, export confidenceScale: 10", async () => {
		const dir = makeTempDir("ep-bundle-");
		const h = createBackendHarness(dir);
		try {
			// 1. Legacy zip (nincs confidenceScale) -> confidence: 4 migrálódik 7-re
			const legacyZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							bundleId: "b-legacy-1",
							course: { id: "c_phys", name: "Fizika", examDate: "2026-07-10" },
						}),
						"utf8",
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(
						JSON.stringify([
							{ id: "t_p1", order: 0, title: "Mechanika", notes: "", status: "understood", confidence: 4 },
						]),
						"utf8",
					),
				},
			]);
			await importZipViaRpc(h.call, legacyZip, "replace");
			const stateAfterLegacy = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(stateAfterLegacy.state.topics.find((t) => t.id === "t_p1")?.confidence, 7);

			// 2. v2 skálás zip (confidenceScale: 10) -> confidence: 8 marad 8
			const v2Zip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							confidenceScale: 10,
							bundleId: "b-v2-1",
							course: { id: "c_phys", name: "Fizika", examDate: "2026-07-10" },
						}),
						"utf8",
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(
						JSON.stringify([
							{ id: "t_p1", order: 0, title: "Mechanika", notes: "", status: "understood", confidence: 8 },
						]),
						"utf8",
					),
				},
			]);
			await importZipViaRpc(h.call, v2Zip, "replace");
			const stateAfterV2 = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(stateAfterV2.state.topics.find((t) => t.id === "t_p1")?.confidence, 8);

			// 3. Merge megőrzi a helyi 8-as magabiztosságot akkor is, ha a csomag 1-et hoz
			const mergeZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							confidenceScale: 10,
							bundleId: "b-v2-merge",
							course: { id: "c_phys", name: "Fizika", examDate: "2026-07-10" },
						}),
						"utf8",
					),
				},
				{
					path: "topics.json",
					data: Buffer.from(
						JSON.stringify([
							{ id: "t_p1", order: 0, title: "Mechanika friss", notes: "Új", status: "not_started", confidence: 1 },
						]),
						"utf8",
					),
				},
			]);
			await importZipViaRpc(h.call, mergeZip, "merge");
			const stateAfterMerge = await h.call("get-state", { todayIso: "2026-06-01" });
			assert.equal(stateAfterMerge.state.topics.find((t) => t.id === "t_p1")?.confidence, 8);

			// 4. Érvénytelen manifest.confidenceScale: 7 fail-closed
			const badScaleZip = createZipBuffer([
				{
					path: "manifest.json",
					data: Buffer.from(
						JSON.stringify({
							schemaVersion: 1,
							confidenceScale: 7,
							bundleId: "b-bad-scale",
							course: { id: "c_phys", name: "Fizika", examDate: "2026-07-10" },
						}),
						"utf8",
					),
				},
				{ path: "topics.json", data: Buffer.from("[]", "utf8") },
			]);
			await assert.rejects(() => importZipViaRpc(h.call, badScaleZip, "merge"), /confidenceScale/);

			// 5. beginExport manifest.confidenceScale === 10
			const expBegin = await h.call<BundleExportBeginResult>("bundle-export-begin", {
				courseId: "c_phys",
				includeSources: false,
				includeAssets: false,
			});
			const chunks: Buffer[] = [];
			for (let seq = 0; seq < expBegin.chunkCount; seq += 1) {
				const ch = await h.call<BundleExportChunkResult>("bundle-export-chunk", {
					exportId: expBegin.exportId,
					seq,
				});
				chunks.push(Buffer.from(ch.base64, "base64"));
			}
			const extracted = extractExamBundleZip(Buffer.concat(chunks));
			const manifestJson = extracted.manifest as {
				schemaVersion?: number;
				confidenceScale?: number;
			};
			assert.equal(manifestJson.schemaVersion, 1);
			assert.equal(manifestJson.confidenceScale, 10);
		} finally {
			h.dispose();
		}
	});
});

describe("lh-bp8 S5 & S6: Planner, Evidence badge & Agent Tools 1–10 kalibráció", () => {
	it("averageConfidence 1–10 átlag, buildTodayFocus tie-breaker (6 < 8), launch promptok /10 (label)", () => {
		const course: Course = {
			id: "c1",
			name: "Biokémia",
			color: "#22c55e",
			examDate: "2026-06-06",
			bufferDays: 0,
			dailyTarget: 2,
			createdAt: "2026-06-01T00:00:00.000Z",
			updatedAt: "2026-06-01T00:00:00.000Z",
		};
		const tHigh: Topic = {
			id: "t-high",
			courseId: "c1",
			order: 0,
			title: "Citrátkör",
			status: "needs_review",
			confidence: 8,
			notes: "",
			lastReviewedAt: "2026-06-01",
			linkedSessionIds: [],
			linkedNodeIds: [],
			createdAt: "2026-06-01T00:00:00.000Z",
			updatedAt: "2026-06-01T00:00:00.000Z",
		};
		const tLow: Topic = {
			...tHigh,
			id: "t-low",
			order: 1,
			title: "Glikolízis",
			confidence: 6,
		};

		const metrics = calculateCourseMetrics(course, [tHigh, tLow], "2026-06-05");
		assert.equal(metrics.averageConfidence, 7);

		const focus = buildTodayFocus([course], [tHigh, tLow], { c1: metrics });
		assert.equal(focus[0]!.topic.id, "t-low");
		assert.equal(focus[1]!.topic.id, "t-high");

		const studyPrompt = buildStudyPrompt(course, tLow, metrics);
		assert.ok(studyPrompt.includes(`6/10 (${getConfidenceEntry(6).label})`));

		const practicePrompt = buildPracticePrompt(course, tHigh, metrics);
		assert.ok(practicePrompt.includes(`8/10 (${getConfidenceEntry(8).label})`));
	});

	it("describeTopicEvidenceBadge: confidence 6 + reading_only -> muted, confidence 7 + reading_only -> warn", () => {
		const readingOnly: TopicEvidenceSummary = {
			level: "reading_only",
			independentCount: 0,
			totalPracticeCount: 0,
			hasOpenRetest: false,
			hasSevereMistake: false,
		};
		const b6 = describeTopicEvidenceBadge({ status: "in_progress", confidence: 6 }, readingOnly);
		assert.ok(b6);
		assert.equal(b6.tone, "muted");
		assert.equal(b6.label, "Csak olvasva");

		const b7 = describeTopicEvidenceBadge({ status: "in_progress", confidence: 7 }, readingOnly);
		assert.ok(b7);
		assert.equal(b7.tone, "warn");
		assert.equal(b7.label, "Csak olvasva · nincs próba");
	});

	it("agent tools: propose_progress 1..10 & confidenceScale: 10, get_context root confidenceScale & today confidenceLabel, EXAM_PLANNER_INSTRUCTIONS 10 sor + capek", async () => {
		for (const entry of CONFIDENCE_RUBRIC) {
			assert.ok(
				EXAM_PLANNER_INSTRUCTIONS.includes(entry.label),
				`EXAM_PLANNER_INSTRUCTIONS missing rubric label ${entry.level}: ${entry.label}`,
			);
		}
		assert.match(EXAM_PLANNER_INSTRUCTIONS, /6\/10/);
		assert.match(EXAM_PLANNER_INSTRUCTIONS, /9\/10/);
		assert.match(EXAM_PLANNER_INSTRUCTIONS, /10\/10/);

		const course: Course = {
			id: "c1",
			name: "Statisztika",
			color: "#3b82f6",
			examDate: "2026-06-25",
			bufferDays: 3,
			dailyTarget: 2,
			createdAt: "2026-06-01T00:00:00.000Z",
			updatedAt: "2026-06-01T00:00:00.000Z",
		};
		const topic: Topic = {
			id: "t1",
			courseId: "c1",
			order: 0,
			title: "Hipotézisvizsgálat",
			status: "in_progress",
			confidence: 6,
			notes: "p-érték",
			lastReviewedAt: null,
			linkedSessionIds: ["chat-1"],
			linkedNodeIds: [],
			createdAt: "2026-06-01T00:00:00.000Z",
			updatedAt: "2026-06-01T00:00:00.000Z",
		};

		const tools = createExamPlannerTools(
			{
				getState: () => ({ version: 2, revision: 1, courses: [course], topics: [topic] }),
				getTodayIso: () => "2026-06-05",
				learning: {
					directory: os.tmpdir(),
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
					readGraphFile: () => {
						throw new Error("unused");
					},
				},
				createProposal: async (req) => ({
					id: "prop-1",
					status: "pending",
					chatId: req.chatId,
					toolCallId: req.toolCallId,
					topicId: req.topicId,
					courseId: course.id,
					topicTitleSnapshot: topic.title,
					courseNameSnapshot: course.name,
					beforeStatus: topic.status,
					beforeConfidence: topic.confidence,
					proposedStatus: req.proposedStatus,
					proposedConfidence: req.proposedConfidence,
					noteAppend: req.noteAppend,
					reason: req.reason,
					linkCurrentSession: req.linkCurrentSession,
					createdAt: "2026-06-05T10:00:00.000Z",
					updatedAt: "2026-06-05T10:00:00.000Z",
				}),
			},
			{ chatId: "chat-1", agent: "teacher", sessionKindId: "teach" },
		);

		const getCtxTool = tools.find((t) => t.name === "exam_planner_get_context")!;
		assert.ok(getCtxTool.description.includes(`6/10 (${getConfidenceEntry(6).label})`));

		for (const scope of ["linked", "today", "overview", "course", "topic"] as const) {
			const res = await getCtxTool.execute(
				`tc-${scope}`,
				scope === "course" ? { scope, courseId: "c1" } : scope === "topic" ? { scope, topicId: "t1" } : { scope },
				new AbortController().signal,
			);
			const parsed = JSON.parse((res.content[0] as { text: string }).text) as Record<string, unknown>;
			assert.equal(parsed.confidenceScale, 10, `scope=${scope} must include root confidenceScale: 10`);
			if (scope === "today") {
				const focus = parsed.todayFocus as Array<{ confidenceLabel?: string }>;
				assert.equal(focus[0]?.confidenceLabel, getConfidenceEntry(6).label);
			}
			if (scope === "topic") {
				const topics = parsed.topics as Array<{ confidenceLabel?: string }>;
				assert.equal(topics[0]?.confidenceLabel, getConfidenceEntry(6).label);
			}
		}

		const propTool = tools.find((t) => t.name === "exam_planner_propose_progress")!;
		const okRes = await propTool.execute(
			"tc-p1",
			{ topicId: "t1", proposedStatus: "understood", proposedConfidence: 8, reason: "Önálló feladat hibátlan" },
			new AbortController().signal,
		);
		assert.equal((okRes.details as { confidenceScale?: number }).confidenceScale, 10);
		assert.equal((okRes.details as { proposedConfidence?: number }).proposedConfidence, 8);

		await assert.rejects(
			() =>
				propTool.execute(
					"tc-p0",
					{ topicId: "t1", proposedStatus: "in_progress", proposedConfidence: 0, reason: "x" },
					new AbortController().signal,
				),
			/1 és 10/,
		);
		await assert.rejects(
			() =>
				propTool.execute(
					"tc-p11",
					{ topicId: "t1", proposedStatus: "understood", proposedConfidence: 11, reason: "x" },
					new AbortController().signal,
				),
			/1 és 10/,
		);
		await assert.rejects(
			() =>
				propTool.execute(
					"tc-pfloat",
					{ topicId: "t1", proposedStatus: "understood", proposedConfidence: 7.5, reason: "x" },
					new AbortController().signal,
				),
			/1 és 10/,
		);
	});
});

describe("lh-bp8 S7: UI DOM widgetek (0 innerHTML, 0 .dataset/.classList mountnál, capture scroll)", () => {
	it("createConfidenceSelectWidget és createConfidencePill + popover teljes interakció", () => {
		class ShimNode {
			tagName: string;
			className = "";
			textContent = "";
			title = "";
			value = "";
			selected = false;
			disabled = false;
			hidden = false;
			style: Record<string, string> = {};
			attrs = new Map<string, string>();
			children: ShimNode[] = [];
			parentNode: ShimNode | null = null;
			focused = false;
			listeners = new Map<string, Array<{ fn: (ev: unknown) => void; capture: boolean }>>();

			constructor(tagName: string) {
				this.tagName = tagName.toLowerCase();
			}
			setAttribute(k: string, v: string) {
				this.attrs.set(k, v);
				if (k === "value") this.value = v;
			}
			getAttribute(k: string) {
				return this.attrs.get(k) ?? null;
			}
			appendChild(child: ShimNode) {
				child.parentNode = this;
				this.children.push(child);
				return child;
			}
			append(...nodes: Array<ShimNode | string>) {
				for (const n of nodes) {
					if (typeof n === "string") {
						const t = new ShimNode("#text");
						t.textContent = n;
						this.appendChild(t);
					} else {
						this.appendChild(n);
					}
				}
			}
			remove() {
				if (!this.parentNode) return;
				const idx = this.parentNode.children.indexOf(this);
				if (idx >= 0) this.parentNode.children.splice(idx, 1);
				this.parentNode = null;
			}
			contains(target: unknown): boolean {
				if (target === this) return true;
				for (const c of this.children) {
					if (c.contains(target)) return true;
				}
				return false;
			}
			focus() {
				this.focused = true;
			}
			getBoundingClientRect() {
				return { top: 100, bottom: 130, left: 200, right: 320, width: 120, height: 30 };
			}
			addEventListener(type: string, fn: (ev: unknown) => void, opts?: boolean | { capture?: boolean; signal?: AbortSignal }) {
				const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
				const signal = typeof opts === "object" ? opts?.signal : undefined;
				if (signal?.aborted) return;
				const entry = { fn, capture };
				const list = this.listeners.get(type) ?? [];
				list.push(entry);
				this.listeners.set(type, list);
				signal?.addEventListener("abort", () => {
					const curr = this.listeners.get(type);
					if (!curr) return;
					const i = curr.indexOf(entry);
					if (i >= 0) curr.splice(i, 1);
				});
			}
			dispatch(type: string, ev: Record<string, unknown> = {}) {
				const event = { target: this, preventDefault: () => undefined, stopPropagation: () => undefined, ...ev };
				for (const item of [...(this.listeners.get(type) ?? [])]) {
					item.fn(event);
				}
			}
			findAll(pred: (n: ShimNode) => boolean, out: ShimNode[] = []): ShimNode[] {
				if (pred(this)) out.push(this);
				for (const c of this.children) c.findAll(pred, out);
				return out;
			}
		}

		const body = new ShimNode("body");
		const winListeners = new Map<string, Array<{ fn: (ev: unknown) => void; capture: boolean }>>();
		const fakeWindow = {
			innerWidth: 1280,
			innerHeight: 800,
			addEventListener(type: string, fn: (ev: unknown) => void, opts?: boolean | { capture?: boolean; signal?: AbortSignal }) {
				const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
				const signal = typeof opts === "object" ? opts?.signal : undefined;
				if (signal?.aborted) return;
				const entry = { fn, capture };
				const list = winListeners.get(type) ?? [];
				list.push(entry);
				winListeners.set(type, list);
				signal?.addEventListener("abort", () => {
					const curr = winListeners.get(type);
					if (!curr) return;
					const i = curr.indexOf(entry);
					if (i >= 0) curr.splice(i, 1);
				});
			},
			dispatch(type: string, ev: Record<string, unknown> = {}) {
				for (const item of [...(winListeners.get(type) ?? [])]) {
					item.fn(ev);
				}
			},
		};
		const prevDocument = (globalThis as { document?: unknown }).document;
		const prevWindow = (globalThis as { window?: unknown }).window;
		(globalThis as { document?: unknown }).document = {
			body,
			createElement: (tag: string) => new ShimNode(tag),
			createTextNode: (text: string) => {
				const n = new ShimNode("#text");
				n.textContent = text;
				return n;
			},
			addEventListener: body.addEventListener.bind(body),
		};
		(globalThis as { window?: unknown }).window = fakeWindow;

		const ac = new AbortController();
		try {
			// 1. Select + Stepper + Live Criterion widget
			const changes: ConfidenceLevel[] = [];
			const widget = createConfidenceSelectWidget({
				value: 6,
				ariaLabel: "Magabiztosság",
				selectId: "ep-topic-confidence-select",
				signal: ac.signal,
				onChange: (next) => changes.push(next),
			});
			const rootNode = widget.root as unknown as ShimNode;
			const options = rootNode.findAll((n) => n.tagName === "option");
			assert.equal(options.length, 10);
			assert.equal(options[0]!.textContent, formatConfidenceOption(1));
			assert.equal(options[9]!.textContent, formatConfidenceOption(10));
			assert.equal((widget.select as unknown as ShimNode).getAttribute("id"), "ep-topic-confidence-select");

			const criterionEl = rootNode.findAll((n) => n.className.includes("ep-conf-criterion"))[0]!;
			assert.equal(criterionEl.textContent, getConfidenceEntry(6).criterion);
			assert.equal(criterionEl.getAttribute("data-band"), "teach_ready");

			const buttons = rootNode.findAll((n) => n.tagName === "button");
			const minusBtn = buttons[0]!;
			const plusBtn = buttons[1]!;

			plusBtn.dispatch("click");
			assert.equal(widget.getValue(), 7);
			assert.equal(criterionEl.textContent, getConfidenceEntry(7).criterion);
			assert.equal(criterionEl.getAttribute("data-band"), "practice_proven");
			assert.deepEqual(changes, [7]);

			// Clamp felső határ 10
			widget.setValue(10);
			assert.equal(plusBtn.disabled, true);
			assert.equal(minusBtn.disabled, false);

			// Clamp alsó határ 1
			widget.setValue(1);
			assert.equal(minusBtn.disabled, true);
			assert.equal(plusBtn.disabled, false);

			// 2. Topic pill + anchored popover
			const picked: ConfidenceLevel[] = [];
			const pill = createConfidencePill({
				value: 6,
				signal: ac.signal,
				onSelect: (lvl) => picked.push(lvl),
			}) as unknown as ShimNode;
			assert.equal(pill.getAttribute("data-band"), "teach_ready");
			assert.equal(pill.getAttribute("aria-expanded"), "false");

			// Megnyitás kattintásra
			pill.dispatch("click");
			assert.equal(pill.getAttribute("aria-expanded"), "true");
			const popover = body.findAll((n) => n.className === "ep-conf-popover")[0]!;
			assert.ok(popover, "popover felcsatolva document.body-ra");

			const rows = popover.findAll((n) => n.className.includes("ep-conf-option"));
			assert.equal(rows.length, 10);
			const divider = popover.findAll((n) => n.className.includes("ep-conf-divider"))[0]!;
			assert.ok(divider, "6 és 7 közötti elválasztó megjelenik");
			const footer = popover.findAll((n) => n.className.includes("ep-conf-popover-criterion"))[0]!;
			assert.equal(footer.textContent, getConfidenceEntry(6).criterion);

			// Hover frissíti a kritérium láblécet
			rows[8]!.dispatch("mouseenter");
			assert.equal(footer.textContent, getConfidenceEntry(9).criterion);
			assert.equal(footer.getAttribute("data-band"), "mastered");

			// Belső scroll a listboxon NEM zárja be a popovert
			const listbox = popover.findAll((n) => n.getAttribute("role") === "listbox")[0]!;
			const scrollEntry = (winListeners.get("scroll") ?? []).find((e) => e.capture);
			assert.ok(scrollEntry, "capture-phase window scroll listener regisztrálva");
			fakeWindow.dispatch("scroll", { target: listbox });
			assert.equal(body.findAll((n) => n.className === "ep-conf-popover").length, 1);

			// Külső scroll bezárja a popovert
			const outsideEl = new ShimNode("div");
			fakeWindow.dispatch("scroll", { target: outsideEl });
			assert.equal(body.findAll((n) => n.className === "ep-conf-popover").length, 0);
			assert.equal(pill.getAttribute("aria-expanded"), "false");

			// Újranyitás + Escape bezárás + fókusz vissza a pillre
			pill.dispatch("click");
			const popover2 = body.findAll((n) => n.className === "ep-conf-popover")[0]!;
			const listbox2 = popover2.findAll((n) => n.getAttribute("role") === "listbox")[0]!;
			listbox2.dispatch("keydown", { key: "ArrowDown" });
			listbox2.dispatch("keydown", { key: "Escape" });
			assert.equal(body.findAll((n) => n.className === "ep-conf-popover").length, 0);
			assert.equal(pill.focused, true);

			// Újranyitás + sor kiválasztása
			pill.dispatch("click");
			const popover3 = body.findAll((n) => n.className === "ep-conf-popover")[0]!;
			const rows3 = popover3.findAll((n) => n.className.includes("ep-conf-option"));
			rows3[7]!.dispatch("click");
			assert.deepEqual(picked, [8]);
			assert.equal(body.findAll((n) => n.className === "ep-conf-popover").length, 0);
		} finally {
			ac.abort();
			(globalThis as { document?: unknown }).document = prevDocument;
			(globalThis as { window?: unknown }).window = prevWindow;
		}
	});
});
