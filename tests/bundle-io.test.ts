import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	BUNDLE_SCHEMA_VERSION,
	BundleUploadManager,
	MAX_BUNDLE_COMPRESSION_RATIO,
	MAX_BUNDLE_FILE_COUNT,
	MAX_BUNDLE_RAW_BYTES,
	MAX_BUNDLE_SINGLE_FILE_BYTES,
	MAX_BUNDLE_UNCOMPRESSED_BYTES,
	MAX_CHUNK_RAW_BYTES,
	UPLOAD_TTL_MS,
	createZipBuffer,
	extractExamBundleZip,
} from "../src/bundle-io.ts";
import { ExamBundleService } from "../src/bundle-service.ts";
import { createEmptyQuestionBankState } from "../src/question-bank.ts";
import { SourceStore } from "../src/source-store.ts";
import { createEmptyState } from "../src/store.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-planner-bundle-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

// Minimal valid image headers
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const VALID_GIF = Buffer.from("GIF89a\x01\x00\x01\x00", "binary");
const VALID_WEBP = Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 ", "ascii");

function sha256Hex(buf: Buffer): string {
	return createHash("sha256").update(buf).digest("hex");
}

/** Patch the Central Directory external file attributes (4 bytes at CD offset + 38) of the first entry. */
function patchFirstCdExternalAttrs(zip: Buffer, extAttr: number): Buffer {
	const copy = Buffer.from(zip);
	const cdSig = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
	const cdPos = copy.indexOf(cdSig);
	assert.ok(cdPos >= 0, "Central Directory signature not found");
	copy.writeUInt32LE(extAttr >>> 0, cdPos + 38);
	return copy;
}

/** Patch both Local Header and Central Directory CRC32 of the first entry. */
function patchFirstEntryCrc32(zip: Buffer, badCrc: number): Buffer {
	const copy = Buffer.from(zip);
	const lhPos = copy.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
	const cdPos = copy.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
	assert.ok(lhPos >= 0 && cdPos >= 0);
	copy.writeUInt32LE(badCrc >>> 0, lhPos + 14);
	copy.writeUInt32LE(badCrc >>> 0, cdPos + 16);
	return copy;
}

/** Patch both Local Header and Central Directory uncompressedSize of the first entry. */
function patchFirstEntryUncompressedSize(zip: Buffer, fakeSize: number): Buffer {
	const copy = Buffer.from(zip);
	const lhPos = copy.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
	const cdPos = copy.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
	assert.ok(lhPos >= 0 && cdPos >= 0);
	copy.writeUInt32LE(fakeSize >>> 0, lhPos + 22);
	copy.writeUInt32LE(fakeSize >>> 0, cdPos + 24);
	return copy;
}

describe("bundle-io: constants, pure node:zlib ZIP I/O, security guards, and BundleUploadManager", () => {
	it("exports expected ExamBundle v1 limits and constants", () => {
		assert.equal(BUNDLE_SCHEMA_VERSION, 1);
		assert.equal(MAX_BUNDLE_RAW_BYTES, 100 * 1024 * 1024);
		assert.equal(MAX_BUNDLE_UNCOMPRESSED_BYTES, 100 * 1024 * 1024);
		assert.equal(MAX_BUNDLE_SINGLE_FILE_BYTES, 25 * 1024 * 1024);
		assert.equal(MAX_BUNDLE_FILE_COUNT, 500);
		assert.equal(MAX_BUNDLE_COMPRESSION_RATIO, 100);
		assert.equal(MAX_CHUNK_RAW_BYTES, 4 * 1024 * 1024);
		assert.equal(UPLOAD_TTL_MS, 15 * 60 * 1000);
	});

	it("round-trips valid ExamBundle v1 ZIP with STORE & DEFLATE, UTF-8 names, JSONs, sources, and validated image assets", () => {
		const zip = createZipBuffer([
			{
				path: "manifest.json",
				data: Buffer.from(JSON.stringify({ schemaVersion: 1, title: "Analízis csomag" }), "utf8"),
				compress: true,
			},
			{
				path: "topics.json",
				data: Buffer.from(JSON.stringify([{ id: "t1", title: "Sorozatok" }]), "utf8"),
				compress: false,
			},
			{
				path: "questions.json",
				data: Buffer.from(JSON.stringify([{ id: "q1", text: "Mi a Cauchy-kritérium?" }]), "utf8"),
				compress: true,
			},
			{
				path: "sources/függvény-analízis.md",
				data: Buffer.from("# Függvények\nHatárérték és folytonosság jegyzet.", "utf8"),
				compress: true,
			},
			{
				path: "sources/eloadas.pdf",
				data: Buffer.from("%PDF-1.7\ndummy", "utf8"),
				compress: false,
			},
			{ path: "assets/diagram.png", data: VALID_PNG, compress: false },
			{ path: "assets/photo.jpg", data: VALID_JPG, compress: true },
			{ path: "assets/anim.gif", data: VALID_GIF, compress: false },
			{ path: "assets/slide.webp", data: VALID_WEBP, compress: true },
		]);

		const extracted = extractExamBundleZip(zip);
		assert.equal(extracted.entryCount, 9);
		assert.deepEqual(extracted.manifest, { schemaVersion: 1, title: "Analízis csomag" });
		assert.deepEqual(extracted.topics, [{ id: "t1", title: "Sorozatok" }]);
		assert.deepEqual(extracted.questions, [{ id: "q1", text: "Mi a Cauchy-kritérium?" }]);
		assert.equal(extracted.sources.length, 2);
		assert.equal(extracted.assets.length, 4);
		assert.equal(
			extracted.files.get("sources/függvény-analízis.md")?.toString("utf8"),
			"# Függvények\nHatárérték és folytonosság jegyzet.",
		);
		assert.deepEqual(extracted.files.get("assets/diagram.png"), VALID_PNG);
	});

	it("rejects Zip Slip, path traversal, drive letters, backslashes, NUL/control chars, and non-whitelisted paths/extensions", () => {
		const maliciousPaths = [
			"../evil.txt",
			"sources/../../etc/passwd.md",
			"./manifest.json",
			"sources/./note.md",
			"/manifest.json",
			"sources\\note.md",
			"C:/evil.md",
			"sources/evil:stream.md",
			"sources/nul\0byte.md",
			"sources/ctrl\nchar.md",
			"evil.json",
			"README.md",
			"other/note.md",
			"sources/payload.js",
			"sources/payload.exe",
			"assets/xss.svg",
			"assets/page.html",
		];

		for (const badPath of maliciousPaths) {
			const zip = createZipBuffer([{ path: badPath, data: Buffer.from("x", "utf8") }]);
			assert.throws(
				() => extractExamBundleZip(zip),
				/path|útvonal|tiltott|whitelist|invalid|nem engedélyezett/i,
				`Expected rejection for path: ${JSON.stringify(badPath)}`,
			);
		}
	});

	it("rejects case-insensitive duplicate paths (Windows collision protection)", () => {
		const zip = createZipBuffer([
			{ path: "sources/Notes.md", data: Buffer.from("v1", "utf8") },
			{ path: "sources/notes.md", data: Buffer.from("v2", "utf8") },
		]);
		assert.throws(() => extractExamBundleZip(zip), /duplikált|duplicate/i);
	});

	it("rejects Unix symlink, FIFO, and device mode bits in Central Directory external attributes", () => {
		const baseZip = createZipBuffer([{ path: "sources/note.md", data: Buffer.from("hello", "utf8") }]);

		const symlinkZip = patchFirstCdExternalAttrs(baseZip, 0o120777 << 16);
		assert.throws(() => extractExamBundleZip(symlinkZip), /symlink|mode|attribútum/i);

		const fifoZip = patchFirstCdExternalAttrs(baseZip, 0o010644 << 16);
		assert.throws(() => extractExamBundleZip(fifoZip), /fifo|device|mode|symlink/i);

		const charDevZip = patchFirstCdExternalAttrs(baseZip, 0o020600 << 16);
		assert.throws(() => extractExamBundleZip(charDevZip), /device|mode|symlink/i);
	});

	it("rejects DEFLATE zip-bomb exceeding MAX_BUNDLE_COMPRESSION_RATIO (>100x on 1 MiB+ file)", () => {
		// 2 MiB of zero bytes compresses down to ~2 KiB -> ratio ~1000x > 100
		const bombPayload = Buffer.alloc(2 * 1024 * 1024, 0x41);
		const bombZip = createZipBuffer([{ path: "sources/bomb.md", data: bombPayload, compress: true }]);
		assert.ok(bombZip.length < 16 * 1024, "test payload should compress tightly");
		assert.throws(() => extractExamBundleZip(bombZip), /ratio|arány|zip-bomb|tömörítési/i);
	});

	it("rejects spoofed header sizes, corrupted CRC32, header mismatches, and excessive file counts (>500)", () => {
		// Corrupted CRC32 (both LH and CD agree on wrong CRC32 -> caught by CRC32 verification)
		const okZip = createZipBuffer([{ path: "sources/ok.md", data: Buffer.from("checksum test", "utf8") }]);
		const badCrcZip = patchFirstEntryCrc32(okZip, 0xdeadbeef);
		assert.throws(() => extractExamBundleZip(badCrcZip), /crc/i);

		// Local vs Central header CRC mismatch -> caught by header cross-check
		const lhCdMismatch = Buffer.from(okZip);
		const cdPos = lhCdMismatch.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
		lhCdMismatch.writeUInt32LE(0x12345678, cdPos + 16);
		assert.throws(() => extractExamBundleZip(lhCdMismatch), /mismatch/i);

		// Spoofed uncompressedSize (both LH and CD claim 10 bytes, actual inflated = 4096 bytes)
		const inflatedData = Buffer.from("A".repeat(4096), "utf8");
		const deflateZip = createZipBuffer([{ path: "sources/spoof.md", data: inflatedData, compress: true }]);
		const spoofed = patchFirstEntryUncompressedSize(deflateZip, 10);
		assert.throws(() => extractExamBundleZip(spoofed), /size|méret|mismatch/i);

		// Excessive file count (> 500)
		const tooMany = Array.from({ length: MAX_BUNDLE_FILE_COUNT + 1 }, (_, i) => ({
			path: `sources/f_${i}.md`,
			data: Buffer.from("a", "utf8"),
			compress: false,
		}));
		const manyZip = createZipBuffer(tooMany);
		assert.throws(() => extractExamBundleZip(manyZip), /count|fájlszám|limit|500/i);
	});

	it("rejects image assets with mismatched magic bytes and JSON prototype pollution keys", () => {
		const fakeAssets = [
			{ path: "assets/fake.png", data: Buffer.from("<svg onload=alert(1)>", "utf8") },
			{ path: "assets/fake.jpg", data: VALID_PNG },
			{ path: "assets/fake.gif", data: VALID_JPG },
			{ path: "assets/fake.webp", data: Buffer.from("RIFF\x10\x00\x00\x00AVI ", "ascii") },
		];
		for (const entry of fakeAssets) {
			const zip = createZipBuffer([entry]);
			assert.throws(() => extractExamBundleZip(zip), /magic|kép|image|header|fejléc/i);
		}

		const pollutedJsons = [
			'{"__proto__":{"polluted":true}}',
			'{"nested":{"constructor":{"prototype":{"x":1}}}}',
			'{"\\u005f\\u005fproto\\u005f\\u005f":{"x":1}}',
			'[{"prototype":{"y":2}}]',
		];
		for (const rawJson of pollutedJsons) {
			const zip = createZipBuffer([{ path: "topics.json", data: Buffer.from(rawJson, "utf8") }]);
			assert.throws(() => extractExamBundleZip(zip), /proto|prototype|constructor|tiltott/i);
		}

		const futureManifest = createZipBuffer([
			{ path: "manifest.json", data: Buffer.from(JSON.stringify({ schemaVersion: 2 }), "utf8") },
		]);
		assert.throws(() => extractExamBundleZip(futureManifest), /schema|verzió|version/i);
	});

	it("BundleUploadManager stages chunks under dataDirectory/.bundle-uploads, verifies SHA-256, extracts, and cleans up in finally", () => {
		const dir = makeTempDir();
		const manager = new BundleUploadManager(dir);

		const zip = createZipBuffer([
			{ path: "manifest.json", data: Buffer.from(JSON.stringify({ schemaVersion: 1 }), "utf8") },
			{ path: "sources/jegyzet.md", data: Buffer.from("# Teszt\nTartalom.", "utf8") },
			{ path: "assets/img.png", data: VALID_PNG },
		]);
		const expectedSha = sha256Hex(zip);

		const started = manager.begin({ totalBytes: zip.length, sha256: expectedSha, mode: "merge" });
		assert.equal(started.maxChunkBytes, MAX_CHUNK_RAW_BYTES);
		assert.ok(started.uploadId.length > 0);

		const stagingDir = path.join(dir, ".bundle-uploads");
		assert.equal(fs.existsSync(stagingDir), true);
		assert.equal(fs.readdirSync(stagingDir).length, 1);

		// Max 1 active upload
		assert.throws(
			() => manager.begin({ totalBytes: zip.length, sha256: expectedSha, mode: "replace" }),
			/aktív|active/i,
		);

		// Split into 3 chunks
		const c0 = zip.subarray(0, Math.floor(zip.length / 3));
		const c1 = zip.subarray(Math.floor(zip.length / 3), Math.floor((zip.length * 2) / 3));
		const c2 = zip.subarray(Math.floor((zip.length * 2) / 3));

		// Out-of-order seq rejected
		assert.throws(
			() => manager.appendChunk({ uploadId: started.uploadId, seq: 1, base64: c1.toString("base64") }),
			/seq|sorrend/i,
		);

		manager.appendChunk({ uploadId: started.uploadId, seq: 0, base64: c0.toString("base64") });
		manager.appendChunk({ uploadId: started.uploadId, seq: 1, base64: c1.toString("base64") });
		manager.appendChunk({ uploadId: started.uploadId, seq: 2, base64: c2.toString("base64") });

		const committed = manager.commit({ uploadId: started.uploadId });
		assert.equal(committed.mode, "merge");
		assert.equal(committed.sha256, expectedSha);
		assert.equal(committed.totalBytes, zip.length);
		assert.equal(committed.extracted.entryCount, 3);
		assert.equal(fs.readdirSync(stagingDir).length, 0, "staging file must be removed after commit");
	});

	it("BundleUploadManager rejects oversized chunks, SHA-256 mismatch, incomplete commit, supports abort and TTL cleanup", () => {
		const dir = makeTempDir();
		let fakeNow = 1_000_000;
		const manager = new BundleUploadManager(dir, { now: () => fakeNow });
		const stagingDir = path.join(dir, ".bundle-uploads");

		const validZip = createZipBuffer([{ path: "sources/a.md", data: Buffer.from("hello", "utf8") }]);
		const goodSha = sha256Hex(validZip);
		const wrongSha = "0".repeat(64);

		// Oversized chunk (> 4 MiB)
		const bigTotal = MAX_CHUNK_RAW_BYTES + 1024;
		const u1 = manager.begin({ totalBytes: bigTotal, sha256: wrongSha, mode: "replace" });
		const oversizedBase64 = Buffer.alloc(MAX_CHUNK_RAW_BYTES + 1, 0x61).toString("base64");
		assert.throws(
			() => manager.appendChunk({ uploadId: u1.uploadId, seq: 0, base64: oversizedBase64 }),
			/chunk|méret|limit/i,
		);
		// Abort deletes staging file immediately
		const aborted = manager.abort({ uploadId: u1.uploadId });
		assert.equal(aborted.aborted, true);
		assert.equal(fs.readdirSync(stagingDir).length, 0);

		// SHA-256 mismatch cleans up staging file in finally
		const u2 = manager.begin({ totalBytes: validZip.length, sha256: wrongSha, mode: "merge" });
		manager.appendChunk({ uploadId: u2.uploadId, seq: 0, base64: validZip.toString("base64") });
		assert.throws(() => manager.commit({ uploadId: u2.uploadId }), /sha-?256|hash|eltérés|mismatch/i);
		assert.equal(fs.readdirSync(stagingDir).length, 0, "staging file must be cleaned up on SHA mismatch");

		// Incomplete commit cleans up staging file in finally
		const u3 = manager.begin({ totalBytes: validZip.length, sha256: goodSha, mode: "merge" });
		manager.appendChunk({ uploadId: u3.uploadId, seq: 0, base64: validZip.subarray(0, 10).toString("base64") });
		assert.throws(() => manager.commit({ uploadId: u3.uploadId }), /incomplete|hiányos|received|méret/i);
		assert.equal(fs.readdirSync(stagingDir).length, 0);

		// TTL expiration auto-cleans expired upload and allows new begin
		const u4 = manager.begin({ totalBytes: validZip.length, sha256: goodSha, mode: "merge" });
		assert.equal(fs.readdirSync(stagingDir).length, 1);
		fakeNow += UPLOAD_TTL_MS + 1;
		const u5 = manager.begin({ totalBytes: validZip.length, sha256: goodSha, mode: "replace" });
		assert.notEqual(u5.uploadId, u4.uploadId);
		assert.equal(fs.readdirSync(stagingDir).length, 1);
		manager.abort({ uploadId: u5.uploadId });
		assert.equal(fs.readdirSync(stagingDir).length, 0);

		// Invalid begin arguments
		assert.throws(() => manager.begin({ totalBytes: 0, sha256: goodSha, mode: "merge" }), /totalBytes/i);
		assert.throws(
			() => manager.begin({ totalBytes: MAX_BUNDLE_RAW_BYTES + 1, sha256: goodSha, mode: "merge" }),
			/totalBytes/i,
		);
		assert.throws(() => manager.begin({ totalBytes: 10, sha256: "not-hex", mode: "merge" }), /sha-?256/i);
	});

	it("BLOCKER-1 regression: rejects split-file aggregate compression-ratio zip-bomb (100x <1 MiB DEFLATE files)", () => {
		const chunkPayload = Buffer.alloc(1024 * 1024 - 1, 0x41); // 1,048,575 B (< 1 MiB threshold per file)
		const entries = Array.from({ length: 100 }, (_, i) => ({
			path: `sources/part_${String(i).padStart(3, "0")}.md`,
			data: chunkPayload,
			compress: true,
		}));
		const splitBombZip = createZipBuffer(entries);
		assert.ok(splitBombZip.length < 256 * 1024, `expected tightly compressed archive, got ${splitBombZip.length}`);
		assert.throws(() => extractExamBundleZip(splitBombZip), /aggregate|ratio|zip-bomb/i);
	});

	it("W1/W2/W3/W4 regressions: 26 MiB header-lying DEFLATE bomb hits maxOutputLength, 0-byte DEFLATE succeeds, Windows illegal chars & LH encrypted flag rejected", () => {
		// W4: 26 MiB DEFLATE payload with spoofed LH+CD uncompressedSize = 100 bytes
		// Bypasses header size/ratio checks and must hit zlib.inflateRawSync({ maxOutputLength }) -> ERR_BUFFER_TOO_LARGE
		const hugePayload = Buffer.alloc(26 * 1024 * 1024, 0x42);
		const rawHugeZip = createZipBuffer([{ path: "sources/lying.md", data: hugePayload, compress: true }]);
		const lyingZip = patchFirstEntryUncompressedSize(rawHugeZip, 100);
		assert.throws(
			() => extractExamBundleZip(lyingZip),
			/DEFLATE inflation|size limit|zip-bomb/i,
		);

		// W1: 0-byte DEFLATE entry extracts cleanly (never passes maxOutputLength: 0)
		const zeroDeflateZip = createZipBuffer([
			{ path: "sources/empty.md", data: Buffer.alloc(0), compress: true },
		]);
		const zeroExtracted = extractExamBundleZip(zeroDeflateZip);
		assert.equal(zeroExtracted.entryCount, 1);
		assert.equal(zeroExtracted.files.get("sources/empty.md")?.length, 0);

		// W2: Windows-forbidden characters < > " | ? * rejected
		for (const bad of [
			'sources/a<b.md',
			'sources/a>b.md',
			'sources/a"b.md',
			'sources/a|b.md',
			'sources/a?b.md',
			'sources/a*b.md',
		]) {
			const zip = createZipBuffer([{ path: bad, data: Buffer.from("x", "utf8") }]);
			assert.throws(() => extractExamBundleZip(zip), /forbidden|invalid|path/i, `Expected rejection for ${bad}`);
		}

		// W3: Local Header encrypted bit rejected even when Central Directory flags = 0
		const normalZip = createZipBuffer([{ path: "sources/enc.md", data: Buffer.from("secret", "utf8") }]);
		const lhEncZip = Buffer.from(normalZip);
		const lhPos = lhEncZip.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
		assert.ok(lhPos >= 0);
		const origLhFlags = lhEncZip.readUInt16LE(lhPos + 6);
		lhEncZip.writeUInt16LE(origLhFlags | 0x0001, lhPos + 6);
		assert.throws(() => extractExamBundleZip(lhEncZip), /encrypted/i);
	});

	it("BLOCKER-3 regression: EBUSY/EPERM unlink never traps activeSession, never drops commit result or masks errors, and sweeps later", () => {
		const dir = makeTempDir();
		let fakeNow = 5_000_000;
		let failUnlink = true;
		let unlinkAttempts = 0;

		const customUnlink = (p: string): void => {
			unlinkAttempts += 1;
			if (failUnlink) {
				const err = new Error(`EBUSY: resource busy or locked, unlink '${p}'`) as NodeJS.ErrnoException;
				err.code = "EBUSY";
				throw err;
			}
			fs.unlinkSync(p);
		};

		const manager = new BundleUploadManager(dir, {
			now: () => fakeNow,
			unlinkSync: customUnlink,
		});
		const stagingDir = path.join(dir, ".bundle-uploads");

		const validZip = createZipBuffer([
			{ path: "manifest.json", data: Buffer.from(JSON.stringify({ schemaVersion: 1 }), "utf8") },
			{ path: "sources/ok.md", data: Buffer.from("# Ok", "utf8") },
		]);
		const goodSha = sha256Hex(validZip);

		// 1. Successful commit under persistent EBUSY still returns result and frees activeSession
		const u1 = manager.begin({ totalBytes: validZip.length, sha256: goodSha, mode: "merge" });
		manager.appendChunk({ uploadId: u1.uploadId, seq: 0, base64: validZip.toString("base64") });
		const committed = manager.commit({ uploadId: u1.uploadId });
		assert.equal(committed.sha256, goodSha);
		assert.equal(committed.extracted.entryCount, 2);
		assert.ok(unlinkAttempts >= 3, "must retry EBUSY before falling back to best-effort");

		// 2. Failed commit (SHA mismatch) under persistent EBUSY preserves original SHA error and frees activeSession
		const u2 = manager.begin({ totalBytes: validZip.length, sha256: "f".repeat(64), mode: "replace" });
		manager.appendChunk({ uploadId: u2.uploadId, seq: 0, base64: validZip.toString("base64") });
		assert.throws(() => manager.commit({ uploadId: u2.uploadId }), /SHA-256 mismatch/i);

		// 3. abort() under EBUSY frees activeSession
		const u3 = manager.begin({ totalBytes: validZip.length, sha256: goodSha, mode: "merge" });
		assert.equal(manager.abort({ uploadId: u3.uploadId }).aborted, true);

		// 4. TTL expiration under EBUSY frees activeSession
		const u4 = manager.begin({ totalBytes: validZip.length, sha256: goodSha, mode: "merge" });
		fakeNow += UPLOAD_TTL_MS + 10;
		const u5 = manager.begin({ totalBytes: validZip.length, sha256: goodSha, mode: "replace" });
		assert.notEqual(u5.uploadId, u4.uploadId);

		// 5. Once EBUSY clears, pending stale files are swept cleanly on next operation
		failUnlink = false;
		manager.abort({ uploadId: u5.uploadId });
		assert.equal(fs.readdirSync(stagingDir).length, 0, "all stale staging files must be cleaned once EBUSY clears");
	});

	it("property: 120+ deterministic pathological paths rejected & 20 random valid bundles round-trip losslessly", () => {
		let seed = 0x9e3779b9;
		const nextU32 = (): number => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed;
		};
		const randInt = (max: number): number => nextU32() % max;

		const badGenerators: Array<(i: number) => string> = [
			(i) => `../escape_${i}.md`,
			(i) => `sources/../../escape_${i}.md`,
			(i) => `/sources/abs_${i}.md`,
			(i) => `sources\\win_${i}.md`,
			(i) => `C:/drive_${i}.md`,
			(i) => `sources/file<${i}>.md`,
			(i) => `sources/file|${i}.md`,
			(i) => `sources/file?${i}.md`,
			(i) => `sources/file*${i}.md`,
			(i) => `sources/file"${i}".md`,
			(i) => `sources/ctrl\x01_${i}.md`,
			(i) => `sources/./dot_${i}.md`,
			(i) => `sources/trail_${i}.md.`,
			(i) => `sources/CON.md`,
			(i) => `unknown/dir_${i}.md`,
			(i) => `sources/script_${i}.js`,
			(i) => `assets/vec_${i}.svg`,
			(i) => `extra_${i}.json`,
			(i) => `sources/a//b_${i}.md`,
			(i) => `sources/unicode_\u0000_${i}.md`,
		];

		// 120 pathological single-entry paths
		for (let i = 0; i < 120; i += 1) {
			const badPath = badGenerators[i % badGenerators.length]!(i);
			const zip = createZipBuffer([{ path: badPath, data: Buffer.from("x", "utf8") }]);
			assert.throws(
				() => extractExamBundleZip(zip),
				/invalid|disallowed|forbidden|path|traversal/i,
				`Path #${i} (${JSON.stringify(badPath)}) must be rejected`,
			);
		}

		// Mixed-case duplicates across 10 deterministic pairs
		for (let i = 0; i < 10; i += 1) {
			const zip = createZipBuffer([
				{ path: `sources/Tétel_${i}.md`, data: Buffer.from("a", "utf8") },
				{ path: `sources/tétel_${i}.md`, data: Buffer.from("b", "utf8") },
			]);
			assert.throws(() => extractExamBundleZip(zip), /duplicate/i);
		}

		// 20 deterministic valid bundle round-trips with SHA-256 & byte-for-byte integrity
		const assetSamples = [
			{ ext: ".png", data: VALID_PNG },
			{ ext: ".jpg", data: VALID_JPG },
			{ ext: ".gif", data: VALID_GIF },
			{ ext: ".webp", data: VALID_WEBP },
		];

		for (let b = 0; b < 20; b += 1) {
			const entries: Array<{ path: string; data: Buffer; compress: boolean }> = [
				{
					path: "manifest.json",
					data: Buffer.from(JSON.stringify({ schemaVersion: 1, bundleIndex: b }), "utf8"),
					compress: randInt(2) === 0,
				},
				{
					path: "topics.json",
					data: Buffer.from(JSON.stringify([{ id: `t_${b}`, title: `Téma ${b}` }]), "utf8"),
					compress: randInt(2) === 0,
				},
			];
			if (randInt(2) === 0) {
				entries.push({
					path: "questions.json",
					data: Buffer.from(JSON.stringify([{ id: `q_${b}`, text: `Kérdés ${b}?` }]), "utf8"),
					compress: randInt(2) === 0,
				});
			}

			const numSources = 1 + randInt(4);
			for (let s = 0; s < numSources; s += 1) {
				const isPdf = randInt(2) === 0;
				const contentLen = 16 + randInt(2048);
				const payload = Buffer.alloc(contentLen);
				for (let k = 0; k < contentLen; k += 1) {
					payload[k] = 32 + (nextU32() % 90);
				}
				entries.push({
					path: `sources/jegyzet_${b}_${s}${isPdf ? ".pdf" : ".md"}`,
					data: payload,
					compress: randInt(2) === 0,
				});
			}

			const numAssets = 1 + randInt(3);
			for (let a = 0; a < numAssets; a += 1) {
				const sample = assetSamples[(b + a) % assetSamples.length]!;
				const tail = Buffer.alloc(16 + randInt(128));
				for (let k = 0; k < tail.length; k += 1) tail[k] = nextU32() & 0xff;
				entries.push({
					path: `assets/abra_${b}_${a}${sample.ext}`,
					data: Buffer.concat([sample.data, tail]),
					compress: randInt(2) === 0,
				});
			}

			const zip = createZipBuffer(entries);
			const extracted = extractExamBundleZip(zip);
			assert.equal(extracted.entryCount, entries.length);
			for (const entry of entries) {
				const out = extracted.files.get(entry.path);
				assert.ok(out, `missing extracted entry ${entry.path}`);
				assert.equal(sha256Hex(out), sha256Hex(entry.data), `SHA mismatch for ${entry.path}`);
				assert.deepEqual(out, entry.data);
			}
		}
	});
});

describe("v4.7.1 D1 & D2: Atomic prevalidated ZIP import (C1 + W1) & lossless merge (C2)", () => {
	function uploadAndCommitZip(service: ExamBundleService, zip: Buffer, mode: "merge" | "replace") {
		const begin = service.beginImport({
			totalBytes: zip.length,
			sha256: sha256Hex(zip),
			mode,
		});
		service.appendImportChunk({
			uploadId: begin.uploadId,
			seq: 0,
			base64: zip.toString("base64"),
		});
		return service.commitUpload(begin.uploadId);
	}

	it("D1-unit (C1 + W1): cross-course dup questionId, >4 MiB qBank, and invalid source path (>128 char index.json) fail BEFORE disk writes or replace deletions", () => {
		const dir = makeTempDir();
		const sourceStore = new SourceStore(dir);
		const service = new ExamBundleService(dir, sourceStore);

		const origSourceRef = sourceStore.saveMarkdownSource("course-b", {
			sourceId: "src_existing",
			title: "Existing Notes",
			text: "# Existing\nKeep this file intact.",
			addedAt: "2026-06-01T08:00:00.000Z",
		});
		const origAssetRef = sourceStore.saveCourseAsset("course-b", "diagram_keep.png", VALID_PNG);
		const origSourcePath = path.join(dir, "sources", "course-b", "src_existing.md");
		const origAssetPath = path.join(dir, "assets", "course-b", "diagram_keep.png");

		const baseState = createEmptyState();
		baseState.courses.push(
			{
				id: "course-a",
				name: "Physics",
				color: "#3b82f6",
				examDate: "2026-06-25",
				bufferDays: 2,
				dailyTarget: 0,
				createdAt: "2026-06-01T08:00:00.000Z",
				updatedAt: "2026-06-01T08:00:00.000Z",
			},
			{
				id: "course-b",
				name: "Chemistry",
				color: "#22c55e",
				examDate: "2026-06-28",
				bufferDays: 2,
				dailyTarget: 0,
				sources: [origSourceRef],
				createdAt: "2026-06-01T08:00:00.000Z",
				updatedAt: "2026-06-01T08:00:00.000Z",
			},
		);

		const baseQBank = createEmptyQuestionBankState();
		baseQBank.questions.push({
			id: "q_shared_conflict",
			containerId: "course-a",
			targetKey: null,
			text: "Existing question owned by course A",
			questionType: "egyéb",
			difficulty: "medium",
			sourceName: null,
			createdAt: "2026-06-01T08:00:00.000Z",
		});

		// Case 1: Cross-course duplicate question ID in replace mode must NOT write new source/asset or delete existing ones
		const dupZip = createZipBuffer([
			{
				path: "manifest.json",
				data: Buffer.from(
					JSON.stringify({
						schemaVersion: BUNDLE_SCHEMA_VERSION,
						bundleId: "b-dup-q",
						course: { id: "course-b", name: "Chemistry", examDate: "2026-06-28" },
					}),
					"utf8",
				),
			},
			{
				path: "topics.json",
				data: Buffer.from(JSON.stringify([{ id: "t-b1", title: "Bonding" }]), "utf8"),
			},
			{
				path: "questions.json",
				data: Buffer.from(
					JSON.stringify([{ id: "q_shared_conflict", text: "Conflicting question in course B" }]),
					"utf8",
				),
			},
			{
				path: "sources/new_notes.md",
				data: Buffer.from("# New notes\nShould never hit disk", "utf8"),
			},
			{
				path: "assets/new_fig.png",
				data: VALID_PNG,
			},
		]);
		const dupCommit = uploadAndCommitZip(service, dupZip, "replace");
		assert.throws(
			() =>
				service.applyImportedBundle({
					commitResult: dupCommit,
					state: baseState,
					qBankState: baseQBank,
					todayIso: "2026-06-01",
					collectValidTargetKeys: () => new Set(["topic:t-b1"]),
				}),
			/ütközés|duplikált/i,
		);
		assert.equal(fs.existsSync(origSourcePath), true, "Existing source must survive failed cross-course dup import");
		assert.equal(fs.existsSync(origAssetPath), true, "Existing asset must survive failed cross-course dup import");
		assert.deepEqual(
			sourceStore.listCourseAssetRefs("course-b"),
			[origAssetRef],
			"No new asset may be written when prevalidation fails",
		);
		assert.deepEqual(
			fs.readdirSync(path.join(dir, "sources", "course-b")).sort(),
			["src_existing.index.json", "src_existing.md"],
			"No new source may be written when prevalidation fails",
		);

		// Case 2 (W1): sourceId whose `${sourceId}.index.json` exceeds 128 chars fails BEFORE writing earlier valid source
		const longHintId = "s".repeat(120); // valid segment (120 <= 128), but `${longHintId}.index.json` is 131 > 128!
		const longSrcZip = createZipBuffer([
			{
				path: "manifest.json",
				data: Buffer.from(
					JSON.stringify({
						schemaVersion: BUNDLE_SCHEMA_VERSION,
						bundleId: "b-long-src",
						course: {
							id: "course-b",
							name: "Chemistry",
							examDate: "2026-06-28",
							sources: [
								{ id: "src_good_first", title: "Good First", bundlePath: "sources/good_first.md" },
								{ id: longHintId, title: "Too Long Index", bundlePath: "sources/too_long.md" },
							],
						},
					}),
					"utf8",
				),
			},
			{
				path: "topics.json",
				data: Buffer.from(JSON.stringify([{ id: "t-b1", title: "Bonding" }]), "utf8"),
			},
			{
				path: "sources/good_first.md",
				data: Buffer.from("# Good First\nMust not be written before W1 check", "utf8"),
			},
			{
				path: "sources/too_long.md",
				data: Buffer.from("# Too Long\nTriggers indexRelPath > 128 char segment", "utf8"),
			},
		]);
		const longSrcCommit = uploadAndCommitZip(service, longSrcZip, "replace");
		assert.throws(() =>
			service.applyImportedBundle({
				commitResult: longSrcCommit,
				state: baseState,
				qBankState: baseQBank,
				todayIso: "2026-06-01",
				collectValidTargetKeys: () => new Set(["topic:t-b1"]),
			}),
		);
		assert.deepEqual(
			fs.readdirSync(path.join(dir, "sources", "course-b")).sort(),
			["src_existing.index.json", "src_existing.md"],
			"W1: earlier valid source must NOT be written when later source fails relPath/indexRelPath prevalidation",
		);

		// Case 3 (C1 >4 MiB qBank): oversized question bank fails BEFORE touching disk
		const hugeQBank = createEmptyQuestionBankState();
		const bigText = "X".repeat(1900);
		for (let i = 0; i < 2000; i += 1) {
			hugeQBank.questions.push({
				id: `q_fill_${i}`,
				containerId: `other-${Math.floor(i / 400)}`,
				targetKey: null,
				text: bigText,
				questionType: "egyéb",
				difficulty: "medium",
				sourceName: null,
				createdAt: "2026-06-01T08:00:00.000Z",
			});
		}
		const overflowQuestions = Array.from({ length: 250 }, (_, i) => ({
			id: `q_over_${i}`,
			text: bigText,
		}));
		const overZip = createZipBuffer([
			{
				path: "manifest.json",
				data: Buffer.from(
					JSON.stringify({
						schemaVersion: BUNDLE_SCHEMA_VERSION,
						bundleId: "b-over-qbank",
						course: { id: "course-b", name: "Chemistry", examDate: "2026-06-28" },
					}),
					"utf8",
				),
			},
			{
				path: "topics.json",
				data: Buffer.from(JSON.stringify([{ id: "t-b1", title: "Bonding" }]), "utf8"),
			},
			{
				path: "questions.json",
				data: Buffer.from(JSON.stringify(overflowQuestions), "utf8"),
			},
			{
				path: "sources/never_written.md",
				data: Buffer.from("# Never written", "utf8"),
			},
		]);
		const overCommit = uploadAndCommitZip(service, overZip, "replace");
		assert.throws(
			() =>
				service.applyImportedBundle({
					commitResult: overCommit,
					state: baseState,
					qBankState: hugeQBank,
					todayIso: "2026-06-01",
					collectValidTargetKeys: () => new Set(["topic:t-b1"]),
				}),
			/4 MiB/,
		);
		assert.deepEqual(
			fs.readdirSync(path.join(dir, "sources", "course-b")).sort(),
			["src_existing.index.json", "src_existing.md"],
			"No source files may be written or deleted when >4 MiB qBank fails prevalidation",
		);

		// Case 4 (W1): invalid-magic-header asset & empty markdown source fail BEFORE writing earlier valid source
		const badAssetZip = createZipBuffer([
			{
				path: "manifest.json",
				data: Buffer.from(
					JSON.stringify({
						schemaVersion: BUNDLE_SCHEMA_VERSION,
						bundleId: "b-bad-asset",
						course: { id: "course-b", name: "Chemistry", examDate: "2026-06-28" },
					}),
					"utf8",
				),
			},
			{ path: "topics.json", data: Buffer.from(JSON.stringify([{ id: "t-b1", title: "Bonding" }]), "utf8") },
			{ path: "sources/valid_first.md", data: Buffer.from("# Valid\nMust not hit disk", "utf8") },
			{ path: "assets/corrupt.png", data: Buffer.from("NOT_A_PNG_HEADER", "utf8") },
		]);
		assert.throws(() =>
			service.applyImportedBundle({
				commitResult: uploadAndCommitZip(service, badAssetZip, "replace"),
				state: baseState,
				qBankState: baseQBank,
				todayIso: "2026-06-01",
				collectValidTargetKeys: () => new Set(["topic:t-b1"]),
			}),
		);
		assert.deepEqual(
			fs.readdirSync(path.join(dir, "sources", "course-b")).sort(),
			["src_existing.index.json", "src_existing.md"],
			"W1: bad asset header must reject before writing any earlier valid source",
		);

		const emptyMdZip = createZipBuffer([
			{
				path: "manifest.json",
				data: Buffer.from(
					JSON.stringify({
						schemaVersion: BUNDLE_SCHEMA_VERSION,
						bundleId: "b-empty-md",
						course: { id: "course-b", name: "Chemistry", examDate: "2026-06-28" },
					}),
					"utf8",
				),
			},
			{ path: "topics.json", data: Buffer.from(JSON.stringify([{ id: "t-b1", title: "Bonding" }]), "utf8") },
			{ path: "sources/a_valid.md", data: Buffer.from("# Valid\nMust not hit disk", "utf8") },
			{ path: "sources/z_empty.md", data: Buffer.alloc(0) },
		]);
		assert.throws(() =>
			service.applyImportedBundle({
				commitResult: uploadAndCommitZip(service, emptyMdZip, "replace"),
				state: baseState,
				qBankState: baseQBank,
				todayIso: "2026-06-01",
				collectValidTargetKeys: () => new Set(["topic:t-b1"]),
			}),
		);
		assert.deepEqual(
			fs.readdirSync(path.join(dir, "sources", "course-b")).sort(),
			["src_existing.index.json", "src_existing.md"],
			"W1: 0-byte markdown source must reject before writing any earlier valid source",
		);

		// Case 5 (C1 deferReplaceCleanup): replace deletions wait until cleanupReplacedFiles() is called
		const validReplaceZip = createZipBuffer([
			{
				path: "manifest.json",
				data: Buffer.from(
					JSON.stringify({
						schemaVersion: BUNDLE_SCHEMA_VERSION,
						bundleId: "b-defer-cleanup",
						course: { id: "course-b", name: "Chemistry", examDate: "2026-06-28" },
					}),
					"utf8",
				),
			},
			{ path: "topics.json", data: Buffer.from(JSON.stringify([{ id: "t-b1", title: "Bonding" }]), "utf8") },
			{ path: "sources/fresh.md", data: Buffer.from("# Fresh", "utf8") },
			{ path: "assets/fresh_fig.png", data: VALID_PNG },
		]);
		const deferredOut = service.applyImportedBundle({
			commitResult: uploadAndCommitZip(service, validReplaceZip, "replace"),
			state: baseState,
			qBankState: baseQBank,
			todayIso: "2026-06-01",
			collectValidTargetKeys: () => new Set(["topic:t-b1"]),
			deferReplaceCleanup: true,
		});
		assert.equal(fs.existsSync(origSourcePath), true, "Old source must stay on disk until cleanupReplacedFiles()");
		assert.equal(fs.existsSync(origAssetPath), true, "Old asset must stay on disk until cleanupReplacedFiles()");
		deferredOut.cleanupReplacedFiles();
		assert.equal(fs.existsSync(origSourcePath), false, "Old source deleted after cleanupReplacedFiles()");
		assert.equal(fs.existsSync(origAssetPath), false, "Old asset deleted after cleanupReplacedFiles()");
	});

	it("D2 (C2): merge preserves omitted notes & order, overwrites explicit notes/order, and replace resets omitted fields", () => {
		const dir = makeTempDir();
		const sourceStore = new SourceStore(dir);
		const service = new ExamBundleService(dir, sourceStore);

		const state = createEmptyState();
		state.courses.push({
			id: "course-c2",
			name: "Algorithms",
			color: "#3b82f6",
			examDate: "2026-06-25",
			bufferDays: 2,
			dailyTarget: 0,
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-01T08:00:00.000Z",
		});
		state.topics.push({
			id: "t1",
			courseId: "course-c2",
			order: 4,
			title: "Old Title",
			status: "in_progress",
			confidence: 7,
			notes: "keep my personal notes",
			lastReviewedAt: "2026-06-01",
			linkedSessionIds: ["chat-1"],
			linkedNodeIds: [],
			createdAt: "2026-06-01T08:00:00.000Z",
			updatedAt: "2026-06-01T09:00:00.000Z",
		});

		const qBank = createEmptyQuestionBankState();

		// 1. Merge omitting notes & order -> preserves existing notes="keep my personal notes", order=4, status, confidence
		const mergeOmitZip = createZipBuffer([
			{
				path: "manifest.json",
				data: Buffer.from(
					JSON.stringify({
						schemaVersion: BUNDLE_SCHEMA_VERSION,
						bundleId: "b-c2-omit",
						course: { id: "course-c2", name: "Algorithms", examDate: "2026-06-25" },
					}),
					"utf8",
				),
			},
			{
				path: "topics.json",
				data: Buffer.from(JSON.stringify([{ id: "t1", title: "Updated Title" }]), "utf8"),
			},
		]);
		const out1 = service.applyImportedBundle({
			commitResult: uploadAndCommitZip(service, mergeOmitZip, "merge"),
			state,
			qBankState: qBank,
			todayIso: "2026-06-02",
			collectValidTargetKeys: () => new Set(["topic:t1"]),
		});
		const t1AfterOmit = out1.nextState.topics.find((t) => t.id === "t1")!;
		assert.equal(t1AfterOmit.title, "Updated Title");
		assert.equal(t1AfterOmit.notes, "keep my personal notes");
		assert.equal(t1AfterOmit.order, 4);
		assert.equal(t1AfterOmit.status, "in_progress");
		assert.equal(t1AfterOmit.confidence, 7);

		// 2. Merge explicitly providing notes="" and order=2 -> overwrites intentionally
		const mergeExplicitZip = createZipBuffer([
			{
				path: "manifest.json",
				data: Buffer.from(
					JSON.stringify({
						schemaVersion: BUNDLE_SCHEMA_VERSION,
						bundleId: "b-c2-explicit",
						course: { id: "course-c2", name: "Algorithms", examDate: "2026-06-25" },
					}),
					"utf8",
				),
			},
			{
				path: "topics.json",
				data: Buffer.from(JSON.stringify([{ id: "t1", title: "Explicit Title", notes: "", order: 2 }]), "utf8"),
			},
		]);
		const out2 = service.applyImportedBundle({
			commitResult: uploadAndCommitZip(service, mergeExplicitZip, "merge"),
			state: out1.nextState,
			qBankState: qBank,
			todayIso: "2026-06-02",
			collectValidTargetKeys: () => new Set(["topic:t1"]),
		});
		const t1AfterExplicit = out2.nextState.topics.find((t) => t.id === "t1")!;
		assert.equal(t1AfterExplicit.notes, "");
		assert.equal(t1AfterExplicit.order, 2);

		// 3. Replace omitting notes & order -> resets to notes="" and order=idx (0)
		const replaceOmitZip = createZipBuffer([
			{
				path: "manifest.json",
				data: Buffer.from(
					JSON.stringify({
						schemaVersion: BUNDLE_SCHEMA_VERSION,
						bundleId: "b-c2-replace",
						course: { id: "course-c2", name: "Algorithms", examDate: "2026-06-25" },
					}),
					"utf8",
				),
			},
			{
				path: "topics.json",
				data: Buffer.from(JSON.stringify([{ id: "t1", title: "Replaced Title" }]), "utf8"),
			},
		]);
		const out3 = service.applyImportedBundle({
			commitResult: uploadAndCommitZip(service, replaceOmitZip, "replace"),
			state: out1.nextState,
			qBankState: qBank,
			todayIso: "2026-06-02",
			collectValidTargetKeys: () => new Set(["topic:t1"]),
		});
		const t1AfterReplace = out3.nextState.topics.find((t) => t.id === "t1")!;
		assert.equal(t1AfterReplace.notes, "");
		assert.equal(t1AfterReplace.order, 0);
	});
});
