import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	ExamPlannerStore,
	pruneRoadmapOverlay,
	renameWithRetrySync,
	sweepStaleTempFilesSync,
	validateBackupPayload,
	validateDailyTarget,
	validateStateRecords,
} from "../src/store.ts";
import { BACKUP_FORMAT, MAX_BACKUP_BYTES, type ExamPlannerState } from "../src/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "exam-planner-store-"): string {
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

describe("EARS-2 & EARS-5: Store atomi perzisztencia, .bak recovery, Windows retry, korrupció vs version>1, backup validáció", () => {
	it("atomikusan ment, karbantartja a .bak másolatot, és nem hagy maga után .tmp fájlt", () => {
		const dir = makeTempDir();
		const store = new ExamPlannerStore(dir);
		const initial = store.load();
		assert.equal(initial.state.version, 2);
		assert.equal(initial.state.revision, 0);
		assert.equal(initial.recoveryWarning, null);

		const next: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [
				{
					id: "c1",
					name: "Lineáris algebra",
					color: "#3b82f6",
					examDate: "2026-06-20",
					bufferDays: 3,
					dailyTarget: 4,
					createdAt: "2026-05-01T00:00:00.000Z",
					updatedAt: "2026-05-01T00:00:00.000Z",
				},
			],
			topics: [],
		};
		store.save(next);
		const files = fs.readdirSync(dir).sort();
		assert.deepEqual(files, ["exam-planner.json", "exam-planner.json.bak"]);

		const reloaded = store.load();
		assert.deepEqual(reloaded.state, next);
		assert.equal(reloaded.recoveryWarning, null);
	});

	it("korrupt főfájl esetén visszaáll a last-known-good .bak másolatból és megőrzi a .corrupt-* fájlt", () => {
		const dir = makeTempDir();
		const store = new ExamPlannerStore(dir);
		const goodState: ExamPlannerState = {
			version: 2,
			revision: 3,
			courses: [
				{
					id: "c-good",
					name: "Valószínűségszámítás",
					color: "#22c55e",
					examDate: "2026-06-22",
					bufferDays: 2,
					dailyTarget: 3,
					createdAt: "2026-05-01T00:00:00.000Z",
					updatedAt: "2026-05-01T00:00:00.000Z",
				},
			],
			topics: [],
		};
		store.save(goodState);

		// A főfájl megsérül, de a .bak sértetlen
		fs.writeFileSync(path.join(dir, "exam-planner.json"), "{corrupted-primary", "utf8");

		const recovered = store.load();
		assert.deepEqual(recovered.state, goodState);
		assert.ok(recovered.recoveryWarning);
		assert.match(recovered.recoveryWarning.corruptBackupFile, /^exam-planner\.corrupt-.*\.json$/);
		assert.match(recovered.recoveryWarning.reason, /\.bak/i);

		// A főfájl is helyreállt a lemezen
		const reloadedAgain = store.load();
		assert.deepEqual(reloadedAgain.state, goodState);
		assert.equal(reloadedAgain.recoveryWarning, null);
	});

	it("renameWithRetrySync újrapróbálja az átmeneti EPERM/EBUSY/EACCES hibákat, majd sikeres lesz", () => {
		let attempts = 0;
		renameWithRetrySync("a.tmp", "a.json", {
			renameFn: () => {
				attempts += 1;
				if (attempts < 3) {
					const err = new Error("busy") as NodeJS.ErrnoException;
					err.code = attempts === 1 ? "EBUSY" : "EPERM";
					throw err;
				}
			},
			maxRetries: 4,
			baseDelayMs: 1,
		});
		assert.equal(attempts, 3);

		// Nem-retryable hibát (ENOENT) azonnal továbbdob 1 próbálkozás után
		let enoentAttempts = 0;
		assert.throws(() => {
			renameWithRetrySync("missing.tmp", "a.json", {
				renameFn: () => {
					enoentAttempts += 1;
					const err = new Error("missing") as NodeJS.ErrnoException;
					err.code = "ENOENT";
					throw err;
				},
				maxRetries: 4,
				baseDelayMs: 1,
			});
		});
		assert.equal(enoentAttempts, 1);
	});

	it("elutasítja a symlink / junction alapú dataDirectory-t és state fájlt", () => {
		const parent = makeTempDir();
		const realDir = path.join(parent, "real");
		const linkDir = path.join(parent, "link");
		fs.mkdirSync(realDir);
		fs.symlinkSync(realDir, linkDir, process.platform === "win32" ? "junction" : "dir");

		const store = new ExamPlannerStore(linkDir);
		assert.throws(() => store.load(), /symlink/i);
		assert.throws(() => store.save({ version: 2, revision: 1, courses: [], topics: [] }), /symlink/i);
	});

	it("korrupt JSON esetén (.bak nélkül) .corrupt-*.json mentést készít, friss v2-t ad és recoveryWarning-ot állít", () => {
		const dir = makeTempDir();
		const statePath = path.join(dir, "exam-planner.json");
		fs.writeFileSync(statePath, "{broken-json", "utf8");

		const store = new ExamPlannerStore(dir);
		const loaded = store.load();
		assert.equal(loaded.state.version, 2);
		assert.equal(loaded.state.revision, 0);
		assert.deepEqual(loaded.state.courses, []);
		assert.ok(loaded.recoveryWarning);
		assert.match(loaded.recoveryWarning.corruptBackupFile, /^exam-planner\.corrupt-.*\.json$/);

		const backupContent = fs.readFileSync(path.join(dir, loaded.recoveryWarning.corruptBackupFile), "utf8");
		assert.equal(backupContent, "{broken-json");
	});

	it("version > 2 esetén fail-closed hibát dob, 0 írás és 0 átnevezés történik", () => {
		const dir = makeTempDir();
		const statePath = path.join(dir, "exam-planner.json");
		const futureRaw = JSON.stringify({ version: 3, revision: 9, courses: [], topics: [] });
		fs.writeFileSync(statePath, futureRaw, "utf8");

		const store = new ExamPlannerStore(dir);
		assert.throws(() => store.load(), /verzió|version/i);

		const files = fs.readdirSync(dir);
		assert.deepEqual(files, ["exam-planner.json"]);
		assert.equal(fs.readFileSync(statePath, "utf8"), futureRaw);
	});

	it("validateBackupPayload elutasítja a túlméretes, __proto__, árva, duplikált és hibás mezőjű payloadokat", () => {
		const validCourse = {
			id: "c1",
			name: "Algoritmusok",
			color: "#22c55e",
			examDate: "2026-06-18",
			bufferDays: 3,
			dailyTarget: 3,
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-01T00:00:00.000Z",
		};
		const validTopic = {
			id: "t1",
			courseId: "c1",
			order: 0,
			title: "Gráfbejárások és legrövidebb utak",
			status: "not_started",
			confidence: 2,
			notes: "",
			lastReviewedAt: null,
			linkedSessionIds: [],
			linkedNodeIds: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-01T00:00:00.000Z",
		};

		const okJson = JSON.stringify({
			format: BACKUP_FORMAT,
			version: 1,
			exportedAt: "2026-05-10T10:00:00.000Z",
			courses: [validCourse],
			topics: [validTopic],
		});
		const validated = validateBackupPayload(okJson);
		assert.equal(validated.version, 2);
		assert.equal(validated.courses.length, 1);
		assert.equal(validated.topics.length, 1);
		assert.equal(validated.topics[0]!.confidence, 3);

		const huge = "x".repeat(MAX_BACKUP_BYTES + 10);
		assert.throws(() => validateBackupPayload(huge), /10 MiB|méret|nagy/i);

		const protoJson = `{"format":"${BACKUP_FORMAT}","version":1,"exportedAt":"2026-05-10T10:00:00.000Z","__proto__":{"polluted":true},"courses":[],"topics":[]}`;
		assert.throws(() => validateBackupPayload(protoJson), /tiltott|kulcs|__proto__/i);

		const nestedConstructor = `{"format":"${BACKUP_FORMAT}","version":1,"exportedAt":"2026-05-10T10:00:00.000Z","courses":[{"id":"c1","name":"X","color":"#112233","examDate":"2026-06-10","bufferDays":2,"dailyTarget":2,"createdAt":"2026-05-01T00:00:00.000Z","updatedAt":"2026-05-01T00:00:00.000Z","constructor":{}}],"topics":[]}`;
		assert.throws(() => validateBackupPayload(nestedConstructor), /tiltott|kulcs|constructor/i);

		assert.throws(
			() =>
				validateBackupPayload(
					JSON.stringify({
						format: BACKUP_FORMAT,
						version: 1,
						exportedAt: "2026-05-10T10:00:00.000Z",
						courses: [{ ...validCourse, color: "red" }],
						topics: [],
					}),
				),
			/szín|hex/i,
		);

		assert.throws(
			() =>
				validateBackupPayload(
					JSON.stringify({
						format: BACKUP_FORMAT,
						version: 1,
						exportedAt: "2026-05-10T10:00:00.000Z",
						courses: [{ ...validCourse, examDate: "2026-02-31" }],
						topics: [],
					}),
				),
			/dátum|examDate/i,
		);

		assert.throws(
			() =>
				validateBackupPayload(
					JSON.stringify({
						format: BACKUP_FORMAT,
						version: 1,
						exportedAt: "2026-05-10T10:00:00.000Z",
						courses: [validCourse, { ...validCourse, name: "Másik" }],
						topics: [],
					}),
				),
			/duplikált/i,
		);

		assert.throws(
			() =>
				validateBackupPayload(
					JSON.stringify({
						format: BACKUP_FORMAT,
						version: 1,
						exportedAt: "2026-05-10T10:00:00.000Z",
						courses: [validCourse],
						topics: [{ ...validTopic, courseId: "missing-course" }],
					}),
				),
			/árva|courseId/i,
		);

		const tooManyCourses = Array.from({ length: 101 }, (_, i) => ({ ...validCourse, id: `c-${i}` }));
		assert.throws(
			() =>
				validateBackupPayload(
					JSON.stringify({
						format: BACKUP_FORMAT,
						version: 1,
						exportedAt: "2026-05-10T10:00:00.000Z",
						courses: tooManyCourses,
						topics: [],
					}),
				),
			/100|plafon|túl sok/i,
		);
	});

	it("v4 & R2 #3: dailyTarget:0 (auto) elfogadva; roadmapOverlay effortWeights végesség [0.5..3.0], kulcs/szöveg-plafon és pruneRoadmapOverlay", () => {
		assert.equal(validateDailyTarget(0), 0);
		assert.equal(validateDailyTarget(5), 5);
		assert.throws(() => validateDailyTarget(-1));
		assert.throws(() => validateDailyTarget(101));

		const baseValid: ExamPlannerState = {
			version: 2,
			revision: 2,
			courses: [
				{
					id: "c1",
					name: "Analízis",
					color: "#3b82f6",
					examDate: "2026-06-25",
					bufferDays: 3,
					dailyTarget: 0,
					createdAt: "2026-06-01T00:00:00.000Z",
					updatedAt: "2026-06-01T00:00:00.000Z",
				},
			],
			topics: [],
			roadmapOverlay: {
				appliedAt: "2026-06-01T12:00:00.000Z",
				summaryHu: "Súlyozás frissítve",
				triageAdvice: null,
				effortWeights: { "topic:t1": 2.0, "lp:p1:n1": 0.5 },
			},
		};
		const parsed = validateStateRecords(baseValid);
		assert.deepEqual(parsed.roadmapOverlay?.effortWeights, { "topic:t1": 2.0, "lp:p1:n1": 0.5 });

		// Érvénytelen effortWeight (NaN / <0.5 / >3.0) elutasítva
		assert.throws(() =>
			validateStateRecords({
				...baseValid,
				roadmapOverlay: { ...baseValid.roadmapOverlay!, effortWeights: { "topic:t1": Number.NaN } },
			}),
		);
		assert.throws(() =>
			validateStateRecords({
				...baseValid,
				roadmapOverlay: { ...baseValid.roadmapOverlay!, effortWeights: { "topic:t1": 0.2 } },
			}),
		);
		assert.throws(() =>
			validateStateRecords({
				...baseValid,
				roadmapOverlay: { ...baseValid.roadmapOverlay!, effortWeights: { "topic:t1": 4.5 } },
			}),
		);
		// Túl hosszú summaryHu elutasítva
		assert.throws(() =>
			validateStateRecords({
				...baseValid,
				roadmapOverlay: { ...baseValid.roadmapOverlay!, summaryHu: "X".repeat(2500) },
			}),
		);

		const pruned = pruneRoadmapOverlay(baseValid.roadmapOverlay, new Set(["lp:p1:n1"]));
		assert.deepEqual(pruned?.effortWeights, { "lp:p1:n1": 0.5 });
	});
});

describe("P1-G3b: orphan .exam-planner.*.tmp sweep on load and save", () => {
	it("sweeps stale (>5m) .exam-planner.*.tmp files on load and save while preserving fresh temp files and real data files", () => {
		const dir = makeTempDir("exam-planner-sweep-");
		const store = new ExamPlannerStore(dir);
		const initialState: ExamPlannerState = {
			version: 2,
			revision: 1,
			courses: [
				{
					id: "c1",
					name: "Discrete Math",
					color: "#3b82f6",
					examDate: "2026-12-20",
					bufferDays: 2,
					dailyTarget: 3,
					createdAt: "2026-12-01T00:00:00.000Z",
					updatedAt: "2026-12-01T00:00:00.000Z",
				},
			],
			topics: [],
		};
		store.save(initialState);

		const staleTmp = path.join(dir, ".exam-planner.stale.tmp");
		const freshTmp = path.join(dir, ".exam-planner.fresh.tmp");
		const unrelatedOldTmp = path.join(dir, ".other-plugin.stale.tmp");
		const nonFileDirTmp = path.join(dir, ".exam-planner.subdir.tmp");

		fs.writeFileSync(staleTmp, "orphaned-partial-write", "utf8");
		fs.writeFileSync(freshTmp, "in-flight-write", "utf8");
		fs.writeFileSync(unrelatedOldTmp, "unrelated-temp", "utf8");
		fs.mkdirSync(nonFileDirTmp);

		const elevenMinutesAgo = new Date(Date.now() - 11 * 60 * 1000);
		fs.utimesSync(staleTmp, elevenMinutesAgo, elevenMinutesAgo);
		fs.utimesSync(unrelatedOldTmp, elevenMinutesAgo, elevenMinutesAgo);
		fs.utimesSync(nonFileDirTmp, elevenMinutesAgo, elevenMinutesAgo);

		// 1. load() sweeps stale .exam-planner.*.tmp, keeps fresh .tmp, unrelated .tmp, directories, and primary state
		const loaded = store.load();
		assert.deepEqual(loaded.state, initialState);
		assert.equal(fs.existsSync(staleTmp), false, "stale .exam-planner.stale.tmp must be swept on load()");
		assert.equal(fs.existsSync(freshTmp), true, "fresh .exam-planner.fresh.tmp must be preserved on load()");
		assert.equal(fs.existsSync(unrelatedOldTmp), true, "unrelated .other-plugin.stale.tmp must be untouched");
		assert.equal(fs.existsSync(nonFileDirTmp), true, "non-file directory must be skipped safely");
		assert.equal(fs.existsSync(path.join(dir, "exam-planner.json")), true, "primary exam-planner.json must stay intact");
		assert.equal(fs.existsSync(path.join(dir, "exam-planner.json.bak")), true, "backup .bak must stay intact");

		// 2. save() also sweeps stale .exam-planner.*.tmp created after startup while keeping fresh .tmp
		const staleAfterBoot = path.join(dir, ".exam-planner.stale-after-boot.tmp");
		fs.writeFileSync(staleAfterBoot, "orphaned-after-boot", "utf8");
		fs.utimesSync(staleAfterBoot, elevenMinutesAgo, elevenMinutesAgo);

		store.save({ ...initialState, revision: 2 });
		assert.equal(fs.existsSync(staleAfterBoot), false, "stale .tmp must also be swept after successful save()");
		assert.equal(fs.existsSync(freshTmp), true, "fresh .tmp must remain intact after save()");
		assert.equal(store.load().state.revision, 2);
	});

	it("does not sweep or modify disk when load() fails closed on version > 2", () => {
		const dir = makeTempDir("exam-planner-sweep-future-");
		fs.writeFileSync(
			path.join(dir, "exam-planner.json"),
			JSON.stringify({ version: 99, revision: 1, courses: [], topics: [] }),
			"utf8",
		);
		const staleTmp = path.join(dir, ".exam-planner.stale.tmp");
		fs.writeFileSync(staleTmp, "orphaned", "utf8");
		const elevenMinutesAgo = new Date(Date.now() - 11 * 60 * 1000);
		fs.utimesSync(staleTmp, elevenMinutesAgo, elevenMinutesAgo);

		const store = new ExamPlannerStore(dir);
		assert.throws(() => store.load(), /version/i);
		assert.equal(fs.existsSync(staleTmp), true, "fail-closed version > 2 load must perform 0 disk modifications");
	});

	it("sweeps stale .exam-planner.*.tmp on cold first load() when exam-planner.json does not exist yet", () => {
		const dir = makeTempDir("exam-planner-sweep-cold-");
		const coldStaleTmp = path.join(dir, ".exam-planner.cold.tmp");
		const coldFreshTmp = path.join(dir, ".exam-planner.fresh.tmp");
		fs.writeFileSync(coldStaleTmp, "orphaned-before-first-save", "utf8");
		fs.writeFileSync(coldFreshTmp, "in-flight", "utf8");
		const elevenMinutesAgo = new Date(Date.now() - 11 * 60 * 1000);
		fs.utimesSync(coldStaleTmp, elevenMinutesAgo, elevenMinutesAgo);

		const store = new ExamPlannerStore(dir);
		const loaded = store.load();
		assert.equal(loaded.state.version, 2);
		assert.equal(loaded.state.revision, 0);
		assert.equal(fs.existsSync(coldStaleTmp), false, "cold-boot stale .tmp must be swept on empty-state load()");
		assert.equal(fs.existsSync(coldFreshTmp), true, "fresh .tmp must be preserved on empty-state load()");
		assert.equal(fs.existsSync(path.join(dir, "exam-planner.json")), false);
	});

	it("refuses to sweep through symlink/junction dataDirectory or unlink symlinked temp entries", () => {
		const parent = makeTempDir("exam-planner-sweep-symlink-");
		const linkType = process.platform === "win32" ? "junction" : "dir";
		const futureNowMs = Date.now() + 20 * 60 * 1000;

		// (a) Symlink/junction dataDirectory -> realDir must not sweep anything inside realDir
		const realDir = path.join(parent, "real-data");
		const linkDir = path.join(parent, "link-data");
		fs.mkdirSync(realDir);
		const staleInReal = path.join(realDir, ".exam-planner.stale.tmp");
		fs.writeFileSync(staleInReal, "must-stay-untouched", "utf8");
		fs.symlinkSync(realDir, linkDir, linkType);

		sweepStaleTempFilesSync(linkDir, 5 * 60 * 1000, futureNowMs);
		assert.equal(
			fs.existsSync(staleInReal),
			true,
			"sweepStaleTempFilesSync must never traverse a symlink/junction dataDirectory",
		);

		// (b) Inside a real dataDirectory, symlinked/junction temp entries are skipped while regular stale temp files are swept
		const dataDir = path.join(parent, "safe-data");
		const outsideDir = path.join(parent, "outside-target");
		fs.mkdirSync(dataDir);
		fs.mkdirSync(outsideDir);
		const outsideFile = path.join(outsideDir, "keep.txt");
		fs.writeFileSync(outsideFile, "important", "utf8");

		const junctionEntry = path.join(dataDir, ".exam-planner.linkdir.tmp");
		fs.symlinkSync(outsideDir, junctionEntry, linkType);

		const regularStale = path.join(dataDir, ".exam-planner.regular.tmp");
		fs.writeFileSync(regularStale, "stale-regular", "utf8");

		const fileSymlinkEntry = path.join(dataDir, ".exam-planner.linkfile.tmp");
		let createdFileSymlink = false;
		try {
			fs.symlinkSync(outsideFile, fileSymlinkEntry, "file");
			createdFileSymlink = true;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | null)?.code;
			if (process.platform !== "win32" || (code !== "EPERM" && code !== "EACCES")) {
				throw error;
			}
		}

		sweepStaleTempFilesSync(dataDir, 5 * 60 * 1000, futureNowMs);
		assert.equal(fs.existsSync(regularStale), false, "regular stale .tmp file in real dataDirectory must be swept");
		assert.ok(fs.lstatSync(junctionEntry, { throwIfNoEntry: false }), "junction/dir-symlink entry must not be unlinked");
		assert.equal(fs.existsSync(outsideFile), true, "outside target file must stay untouched");
		if (createdFileSymlink) {
			assert.ok(fs.lstatSync(fileSymlinkEntry, { throwIfNoEntry: false }), "file symlink entry must not be unlinked");
			assert.equal(fs.readFileSync(outsideFile, "utf8"), "important");
		}
	});
});
