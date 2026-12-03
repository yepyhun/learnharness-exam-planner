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
});
