import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

export const BUNDLE_SCHEMA_VERSION = 1;
export const MAX_BUNDLE_RAW_BYTES = 100 * 1024 * 1024; // 100 MiB
export const MAX_BUNDLE_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MiB
export const MAX_BUNDLE_SINGLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB
export const MAX_BUNDLE_FILE_COUNT = 500;
export const MAX_BUNDLE_COMPRESSION_RATIO = 100;
export const MAX_CHUNK_RAW_BYTES = 4 * 1024 * 1024; // 4 MiB
export const UPLOAD_TTL_MS = 15 * 60 * 1000; // 15 min

const RATIO_ENFORCEMENT_THRESHOLD_BYTES = 1024 * 1024; // 1 MiB
const MAX_PATH_LENGTH = 255;
const MAX_PATH_DEPTH = 8;

const ZIP_LOCAL_FILE_HEADER_SIG = 0x04034b50;
const ZIP_CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_METHOD_STORE = 0;
const ZIP_METHOD_DEFLATE = 8;
const ZIP_UTF8_FLAG = 0x0800;
const ZIP_ENCRYPTED_FLAG = 0x0001;
const ZIP_DATA_DESCRIPTOR_FLAG = 0x0008;

const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_REGULAR_FILE_MODE = 0o100000;
const UNIX_DIR_MODE = 0o040000;
const UNIX_DEFAULT_REGULAR_ATTRS = (0o100644 << 16) >>> 0;

const ALLOWED_TOP_LEVEL_JSON = new Set(["manifest.json", "topics.json", "questions.json"]);
const ALLOWED_SOURCE_EXTS = new Set([".md", ".pdf"]);
const ALLOWED_ASSET_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const WINDOWS_RESERVED_BASENAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const WINDOWS_ILLEGAL_CHARS_RE = /[<>:"|?*]/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const RETRYABLE_UNLINK_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export interface ZipWriteEntry {
	path: string;
	data: Buffer;
	compress?: boolean;
}

/**
 * ExamBundle v1 topic payload inside `topics.json`.
 * `mandatoryMinimum` and `deepeningExtras` are additive optional fields (<= 2,000 chars each);
 * learner progress fields such as `deepeningDeferred` are never exported in shareable bundles.
 */
export interface BundleTopicEntry {
	id: string;
	courseId?: string;
	order?: number;
	title: string;
	notes?: string;
	mandatoryMinimum?: string;
	deepeningExtras?: string;
	sourceAnchors?: unknown[];
}

export interface ExtractedBundleFile {
	path: string;
	data: Buffer;
	size: number;
	sha256: string;
}

export interface ExtractedBundleEntries {
	manifest: Record<string, unknown> | null;
	topics: unknown | null;
	questions: unknown | null;
	jsonFiles: Record<string, unknown>;
	sources: ExtractedBundleFile[];
	assets: ExtractedBundleFile[];
	files: Map<string, Buffer>;
	totalUncompressedBytes: number;
	entryCount: number;
}

export type BundleImportMode = "merge" | "replace";

export interface BundleUploadBeginInput {
	totalBytes: number;
	sha256: string;
	mode: BundleImportMode;
}

export interface BundleUploadBeginResult {
	uploadId: string;
	maxChunkBytes: number;
}

export interface BundleUploadChunkInput {
	uploadId: string;
	seq: number;
	base64: string;
}

export interface BundleUploadChunkResult {
	uploadId: string;
	seq: number;
	receivedBytes: number;
	totalBytes: number;
}

export interface BundleUploadCommitResult {
	mode: BundleImportMode;
	sha256: string;
	totalBytes: number;
	extracted: ExtractedBundleEntries;
}

export interface BundleUploadManagerOptions {
	now?: () => number;
	ttlMs?: number;
	unlinkSync?: (filePath: string) => void;
}

interface ActiveUploadSession {
	uploadId: string;
	filePath: string;
	totalBytes: number;
	expectedSha256: string;
	mode: BundleImportMode;
	nextSeq: number;
	receivedBytes: number;
	createdAt: number;
	updatedAt: number;
}

// IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i += 1) {
		let c = i;
		for (let k = 0; k < 8; k += 1) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

function computeCrc32(buf: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < buf.length; i += 1) {
		crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function sha256Hex(buf: Uint8Array): string {
	return createHash("sha256").update(buf).digest("hex");
}

/**
 * Pure `node:zlib` PKZIP 2.0 writer (STORE method 0 or DEFLATE method 8, CRC-32, UTF-8 names).
 */
export function createZipBuffer(entries: Array<ZipWriteEntry>): Buffer {
	const localParts: Buffer[] = [];
	const centralParts: Buffer[] = [];
	let offset = 0;

	for (const entry of entries) {
		const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
		const nameBuf = Buffer.from(entry.path, "utf8");
		const crc = computeCrc32(rawData);

		let method = ZIP_METHOD_STORE;
		let payload: Buffer = rawData;
		if (entry.compress === true) {
			method = ZIP_METHOD_DEFLATE;
			payload = zlib.deflateRawSync(rawData);
		} else if (entry.compress === undefined && rawData.length > 0) {
			const deflated = zlib.deflateRawSync(rawData);
			if (deflated.length < rawData.length) {
				method = ZIP_METHOD_DEFLATE;
				payload = deflated;
			}
		}

		// Local File Header (30 bytes + filename)
		const localHeader = Buffer.alloc(30 + nameBuf.length);
		localHeader.writeUInt32LE(ZIP_LOCAL_FILE_HEADER_SIG, 0);
		localHeader.writeUInt16LE(20, 4); // version needed: 2.0
		localHeader.writeUInt16LE(ZIP_UTF8_FLAG, 6);
		localHeader.writeUInt16LE(method, 8);
		localHeader.writeUInt16LE(0, 10); // modTime
		localHeader.writeUInt16LE(0x0021, 12); // modDate (1980-01-01)
		localHeader.writeUInt32LE(crc, 14);
		localHeader.writeUInt32LE(payload.length, 18);
		localHeader.writeUInt32LE(rawData.length, 22);
		localHeader.writeUInt16LE(nameBuf.length, 26);
		localHeader.writeUInt16LE(0, 28); // extraFieldLength
		nameBuf.copy(localHeader, 30);

		localParts.push(localHeader, payload);

		// Central Directory File Header (46 bytes + filename)
		const centralHeader = Buffer.alloc(46 + nameBuf.length);
		centralHeader.writeUInt32LE(ZIP_CENTRAL_DIR_HEADER_SIG, 0);
		centralHeader.writeUInt16LE((3 << 8) | 20, 4); // Unix + 2.0
		centralHeader.writeUInt16LE(20, 6); // version needed
		centralHeader.writeUInt16LE(ZIP_UTF8_FLAG, 8);
		centralHeader.writeUInt16LE(method, 10);
		centralHeader.writeUInt16LE(0, 12); // modTime
		centralHeader.writeUInt16LE(0x0021, 14); // modDate
		centralHeader.writeUInt32LE(crc, 16);
		centralHeader.writeUInt32LE(payload.length, 20);
		centralHeader.writeUInt32LE(rawData.length, 24);
		centralHeader.writeUInt16LE(nameBuf.length, 28);
		centralHeader.writeUInt16LE(0, 30); // extra len
		centralHeader.writeUInt16LE(0, 32); // comment len
		centralHeader.writeUInt16LE(0, 34); // disk number start
		centralHeader.writeUInt16LE(0, 36); // internal attrs
		centralHeader.writeUInt32LE(UNIX_DEFAULT_REGULAR_ATTRS, 38); // external attrs
		centralHeader.writeUInt32LE(offset, 42); // local header offset
		nameBuf.copy(centralHeader, 46);

		centralParts.push(centralHeader);
		offset += localHeader.length + payload.length;
	}

	const centralDir = Buffer.concat(centralParts);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(ZIP_EOCD_SIG, 0);
	eocd.writeUInt16LE(0, 4); // disk number
	eocd.writeUInt16LE(0, 6); // cd start disk
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralDir.length, 12);
	eocd.writeUInt32LE(offset, 16);
	eocd.writeUInt16LE(0, 20); // comment length

	return Buffer.concat([...localParts, centralDir, eocd]);
}

function findEocdOffset(buf: Buffer): number {
	const minOffset = Math.max(0, buf.length - 22 - 0xffff);
	for (let pos = buf.length - 22; pos >= minOffset; pos -= 1) {
		if (buf.readUInt32LE(pos) === ZIP_EOCD_SIG) {
			const commentLen = buf.readUInt16LE(pos + 20);
			if (pos + 22 + commentLen === buf.length) {
				return pos;
			}
		}
	}
	return -1;
}

type BundleEntryCategory = "json" | "source" | "asset" | "dir";

interface ValidatedEntryPath {
	normalized: string;
	category: BundleEntryCategory;
	ext: string;
}

function validateBundleEntryPath(rawName: string): ValidatedEntryPath {
	if (rawName.length === 0 || rawName.length > MAX_PATH_LENGTH) {
		throw new Error(`Invalid bundle entry path length: ${JSON.stringify(rawName)}`);
	}
	if (CONTROL_CHAR_RE.test(rawName)) {
		throw new Error(`Invalid bundle entry path (control/NUL char): ${JSON.stringify(rawName)}`);
	}
	if (rawName.includes("\\")) {
		throw new Error(`Invalid bundle entry path (backslash forbidden): ${JSON.stringify(rawName)}`);
	}
	if (WINDOWS_ILLEGAL_CHARS_RE.test(rawName)) {
		throw new Error(
			`Invalid bundle entry path (forbidden Windows/colon/drive char): ${JSON.stringify(rawName)}`,
		);
	}
	if (rawName.startsWith("/")) {
		throw new Error(`Invalid bundle entry path (leading slash forbidden): ${JSON.stringify(rawName)}`);
	}

	const isDir = rawName.endsWith("/");
	const trimmed = isDir ? rawName.slice(0, -1) : rawName;
	if (trimmed.length === 0) {
		throw new Error(`Invalid bundle entry path: ${JSON.stringify(rawName)}`);
	}

	const segments = trimmed.split("/");
	if (segments.length > MAX_PATH_DEPTH) {
		throw new Error(`Invalid bundle entry path (depth > ${MAX_PATH_DEPTH}): ${rawName}`);
	}

	for (const seg of segments) {
		if (seg.length === 0 || seg === "." || seg === "..") {
			throw new Error(`Invalid bundle entry path traversal segment: ${rawName}`);
		}
		if (seg.endsWith(" ") || seg.endsWith(".")) {
			throw new Error(`Invalid bundle entry path segment trailing dot/space: ${rawName}`);
		}
		const baseName = seg.split(".")[0] ?? seg;
		if (WINDOWS_RESERVED_BASENAMES.test(baseName)) {
			throw new Error(`Invalid bundle entry path (reserved filename): ${rawName}`);
		}
	}

	const normalized = segments.join("/");

	if (isDir) {
		if (segments[0] !== "sources" && segments[0] !== "assets") {
			throw new Error(`Disallowed bundle directory path (not whitelisted): ${rawName}`);
		}
		return { normalized: `${normalized}/`, category: "dir", ext: "" };
	}

	if (segments.length === 1) {
		if (!ALLOWED_TOP_LEVEL_JSON.has(normalized)) {
			throw new Error(`Disallowed top-level bundle path (not whitelisted): ${normalized}`);
		}
		return { normalized, category: "json", ext: ".json" };
	}

	const top = segments[0]!;
	const leaf = segments[segments.length - 1]!;
	const dotIdx = leaf.lastIndexOf(".");
	const ext = dotIdx > 0 ? leaf.slice(dotIdx).toLowerCase() : "";

	if (top === "sources") {
		if (!ALLOWED_SOURCE_EXTS.has(ext)) {
			throw new Error(`Disallowed source extension (not whitelisted): ${normalized}`);
		}
		return { normalized, category: "source", ext };
	}

	if (top === "assets") {
		if (!ALLOWED_ASSET_EXTS.has(ext)) {
			throw new Error(`Disallowed asset extension (not whitelisted): ${normalized}`);
		}
		return { normalized, category: "asset", ext };
	}

	throw new Error(`Disallowed bundle path (not whitelisted): ${normalized}`);
}

function validateUnixExternalAttrs(extAttr: number, isDir: boolean, entryPath: string): void {
	const unixType = (extAttr >>> 16) & UNIX_FILE_TYPE_MASK;
	if (unixType === 0) return; // MS-DOS/unspecified mode bits

	if (isDir) {
		if (unixType !== UNIX_DIR_MODE) {
			throw new Error(
				`Refusing non-directory Unix mode (0o${unixType.toString(8)}) for directory entry: ${entryPath}`,
			);
		}
		return;
	}

	if (unixType !== UNIX_REGULAR_FILE_MODE) {
		throw new Error(
			`Refusing disallowed Unix file mode (symlink/FIFO/device 0o${unixType.toString(8)}): ${entryPath}`,
		);
	}
}

function validateImageMagicBytes(ext: string, data: Buffer, entryPath: string): void {
	switch (ext) {
		case ".png": {
			const ok =
				data.length >= 8 &&
				data[0] === 0x89 &&
				data[1] === 0x50 &&
				data[2] === 0x4e &&
				data[3] === 0x47 &&
				data[4] === 0x0d &&
				data[5] === 0x0a &&
				data[6] === 0x1a &&
				data[7] === 0x0a;
			if (!ok) throw new Error(`Invalid PNG magic bytes for asset: ${entryPath}`);
			return;
		}
		case ".jpg":
		case ".jpeg": {
			const ok = data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
			if (!ok) throw new Error(`Invalid JPEG magic bytes for asset: ${entryPath}`);
			return;
		}
		case ".gif": {
			const header = data.length >= 6 ? data.subarray(0, 6).toString("ascii") : "";
			if (header !== "GIF87a" && header !== "GIF89a") {
				throw new Error(`Invalid GIF magic bytes for asset: ${entryPath}`);
			}
			return;
		}
		case ".webp": {
			const riff = data.length >= 12 ? data.subarray(0, 4).toString("ascii") : "";
			const webp = data.length >= 12 ? data.subarray(8, 12).toString("ascii") : "";
			if (riff !== "RIFF" || webp !== "WEBP") {
				throw new Error(`Invalid WEBP magic bytes for asset: ${entryPath}`);
			}
			return;
		}
		default:
			throw new Error(`Unsupported image asset extension: ${entryPath}`);
	}
}

function parseJsonSafe(rawText: string, entryPath: string): unknown {
	try {
		return JSON.parse(rawText, (key, value) => {
			if (FORBIDDEN_JSON_KEYS.has(key)) {
				throw new Error(`Forbidden prototype-pollution key "${key}" in ${entryPath}`);
			}
			return value;
		});
	} catch (error) {
		if (error instanceof Error && /prototype-pollution|Forbidden/i.test(error.message)) {
			throw error;
		}
		const msg = error instanceof Error ? error.message : String(error);
		throw new Error(`Invalid JSON in ${entryPath}: ${msg}`);
	}
}

function checkCompressionRatio(uncompressedSize: number, compressedSize: number, entryPath: string): void {
	if (uncompressedSize >= RATIO_ENFORCEMENT_THRESHOLD_BYTES) {
		if (compressedSize <= 0 || uncompressedSize / compressedSize > MAX_BUNDLE_COMPRESSION_RATIO) {
			throw new Error(
				`Zip-bomb detected: compression ratio exceeds ${MAX_BUNDLE_COMPRESSION_RATIO}x for ${entryPath}`,
			);
		}
	}
}

function checkAggregateCompressionRatio(totalUncompressed: number, archiveRawBytes: number): void {
	if (totalUncompressed >= RATIO_ENFORCEMENT_THRESHOLD_BYTES) {
		if (archiveRawBytes <= 0 || totalUncompressed / archiveRawBytes > MAX_BUNDLE_COMPRESSION_RATIO) {
			throw new Error(
				`Zip-bomb detected: aggregate compression ratio exceeds ${MAX_BUNDLE_COMPRESSION_RATIO}x (${totalUncompressed} / ${archiveRawBytes})`,
			);
		}
	}
}

/**
 * Central-Directory-based ExamBundle v1 ZIP extractor with strict Zip Slip, symlink,
 * zip-bomb, CRC-32, magic-byte, and prototype-pollution defenses.
 */
export function extractExamBundleZip(zipBuffer: Buffer): ExtractedBundleEntries {
	if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
		throw new Error("Invalid ZIP archive: buffer too small");
	}
	if (zipBuffer.length > MAX_BUNDLE_RAW_BYTES) {
		throw new Error(`ZIP archive exceeds maximum raw size (${MAX_BUNDLE_RAW_BYTES} bytes)`);
	}

	const eocdOffset = findEocdOffset(zipBuffer);
	if (eocdOffset === -1) {
		throw new Error("Invalid ZIP archive: End of Central Directory record not found");
	}

	const diskNumber = zipBuffer.readUInt16LE(eocdOffset + 4);
	const cdStartDisk = zipBuffer.readUInt16LE(eocdOffset + 6);
	const entriesOnDisk = zipBuffer.readUInt16LE(eocdOffset + 8);
	const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
	const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
	const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

	if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
		throw new Error("Unsupported multi-disk ZIP archive");
	}
	if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
		throw new Error("Unsupported ZIP64 archive");
	}
	if (cdOffset + cdSize > eocdOffset) {
		throw new Error("Invalid ZIP archive: Central Directory out of bounds");
	}
	if (totalEntries > MAX_BUNDLE_FILE_COUNT + 64) {
		throw new Error(`Bundle entry count exceeds limit (${MAX_BUNDLE_FILE_COUNT})`);
	}

	const seenLowerPaths = new Set<string>();
	const files = new Map<string, Buffer>();
	const jsonFiles: Record<string, unknown> = {};
	const sources: ExtractedBundleFile[] = [];
	const assets: ExtractedBundleFile[] = [];

	let manifest: Record<string, unknown> | null = null;
	let topics: unknown | null = null;
	let questions: unknown | null = null;
	let totalUncompressedBytes = 0;
	let fileCount = 0;

	let cursor = cdOffset;
	const cdEnd = cdOffset + cdSize;

	for (let i = 0; i < totalEntries; i += 1) {
		if (cursor + 46 > cdEnd) {
			throw new Error("Invalid ZIP archive: truncated Central Directory entry");
		}
		if (zipBuffer.readUInt32LE(cursor) !== ZIP_CENTRAL_DIR_HEADER_SIG) {
			throw new Error("Invalid ZIP archive: bad Central Directory signature");
		}

		const flags = zipBuffer.readUInt16LE(cursor + 8);
		const method = zipBuffer.readUInt16LE(cursor + 10);
		const cdCrc32 = zipBuffer.readUInt32LE(cursor + 16);
		const cdCompressedSize = zipBuffer.readUInt32LE(cursor + 20);
		const cdUncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
		const nameLen = zipBuffer.readUInt16LE(cursor + 28);
		const extraLen = zipBuffer.readUInt16LE(cursor + 30);
		const commentLen = zipBuffer.readUInt16LE(cursor + 32);
		const extAttr = zipBuffer.readUInt32LE(cursor + 38);
		const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);

		const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
		if (nextCursor > cdEnd) {
			throw new Error("Invalid ZIP archive: Central Directory entry exceeds bounds");
		}

		const rawName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
		cursor = nextCursor;

		if ((flags & ZIP_ENCRYPTED_FLAG) !== 0) {
			throw new Error(`Encrypted ZIP entry is not supported: ${rawName}`);
		}
		if (method !== ZIP_METHOD_STORE && method !== ZIP_METHOD_DEFLATE) {
			throw new Error(`Unsupported ZIP compression method (${method}) for ${rawName}`);
		}

		const validated = validateBundleEntryPath(rawName);
		validateUnixExternalAttrs(extAttr, validated.category === "dir", validated.normalized);

		if (validated.category === "dir") {
			if (cdCompressedSize !== 0 || cdUncompressedSize !== 0) {
				throw new Error(`Directory entry must have zero size: ${validated.normalized}`);
			}
			continue;
		}

		fileCount += 1;
		if (fileCount > MAX_BUNDLE_FILE_COUNT) {
			throw new Error(`Bundle file count exceeds limit (${MAX_BUNDLE_FILE_COUNT})`);
		}

		const lowerKey = validated.normalized.toLowerCase();
		if (seenLowerPaths.has(lowerKey)) {
			throw new Error(`Duplicate bundle path (case-insensitive collision): ${validated.normalized}`);
		}
		seenLowerPaths.add(lowerKey);

		if (cdUncompressedSize > MAX_BUNDLE_SINGLE_FILE_BYTES) {
			throw new Error(
				`Bundle file exceeds single-file limit (${MAX_BUNDLE_SINGLE_FILE_BYTES} bytes): ${validated.normalized}`,
			);
		}
		if (totalUncompressedBytes + cdUncompressedSize > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
			throw new Error(
				`Bundle uncompressed total exceeds limit (${MAX_BUNDLE_UNCOMPRESSED_BYTES} bytes)`,
			);
		}
		checkCompressionRatio(cdUncompressedSize, cdCompressedSize, validated.normalized);
		checkAggregateCompressionRatio(totalUncompressedBytes + cdUncompressedSize, zipBuffer.length);

		// Cross-check Local File Header
		if (localHeaderOffset + 30 > cdOffset) {
			throw new Error(`Invalid local header offset for ${validated.normalized}`);
		}
		if (zipBuffer.readUInt32LE(localHeaderOffset) !== ZIP_LOCAL_FILE_HEADER_SIG) {
			throw new Error(`Invalid local file header signature for ${validated.normalized}`);
		}

		const lhFlags = zipBuffer.readUInt16LE(localHeaderOffset + 6);
		if ((lhFlags & ZIP_ENCRYPTED_FLAG) !== 0) {
			throw new Error(`Encrypted ZIP entry is not supported (local header): ${validated.normalized}`);
		}
		const lhMethod = zipBuffer.readUInt16LE(localHeaderOffset + 8);
		const lhCrc32 = zipBuffer.readUInt32LE(localHeaderOffset + 14);
		const lhCompressedSize = zipBuffer.readUInt32LE(localHeaderOffset + 18);
		const lhUncompressedSize = zipBuffer.readUInt32LE(localHeaderOffset + 22);
		const lhNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
		const lhExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);

		if (lhMethod !== method) {
			throw new Error(`Local/Central compression method mismatch for ${validated.normalized}`);
		}
		const lhNameEnd = localHeaderOffset + 30 + lhNameLen;
		const dataStart = lhNameEnd + lhExtraLen;
		const dataEnd = dataStart + cdCompressedSize;
		if (dataEnd > cdOffset) {
			throw new Error(`Compressed entry payload out of bounds for ${validated.normalized}`);
		}
		const lhName = zipBuffer.subarray(localHeaderOffset + 30, lhNameEnd).toString("utf8");
		if (lhName !== rawName) {
			throw new Error(`Local/Central filename mismatch for ${validated.normalized}`);
		}
		if ((lhFlags & ZIP_DATA_DESCRIPTOR_FLAG) === 0) {
			if (
				lhCompressedSize !== cdCompressedSize ||
				lhUncompressedSize !== cdUncompressedSize ||
				lhCrc32 !== cdCrc32
			) {
				throw new Error(`Local/Central header metadata mismatch for ${validated.normalized}`);
			}
		}

		const remainingBudget = Math.min(
			MAX_BUNDLE_SINGLE_FILE_BYTES,
			MAX_BUNDLE_UNCOMPRESSED_BYTES - totalUncompressedBytes,
		);
		const compressedSlice = zipBuffer.subarray(dataStart, dataEnd);
		let rawData: Buffer;

		if (method === ZIP_METHOD_STORE) {
			if (cdCompressedSize !== cdUncompressedSize) {
				throw new Error(`STORE entry size mismatch for ${validated.normalized}`);
			}
			if (cdCompressedSize > remainingBudget) {
				throw new Error(`Bundle uncompressed budget exceeded for ${validated.normalized}`);
			}
			rawData = Buffer.from(compressedSlice);
		} else {
			if (cdUncompressedSize > 0 && remainingBudget <= 0) {
				throw new Error(`Bundle uncompressed budget exceeded for ${validated.normalized}`);
			}
			const maxInflateLength = cdUncompressedSize === 0 ? 1 : remainingBudget;
			try {
				rawData = zlib.inflateRawSync(compressedSlice, { maxOutputLength: maxInflateLength });
			} catch (error) {
				const code = (error as NodeJS.ErrnoException | undefined)?.code;
				if (code === "ERR_BUFFER_TOO_LARGE") {
					throw new Error(
						`Zip-bomb / size limit exceeded during DEFLATE inflation of ${validated.normalized}`,
					);
				}
				const msg = error instanceof Error ? error.message : String(error);
				throw new Error(`DEFLATE inflation failed for ${validated.normalized}: ${msg}`);
			}
		}

		if (rawData.length !== cdUncompressedSize) {
			throw new Error(
				`Uncompressed size mismatch for ${validated.normalized}: header=${cdUncompressedSize}, actual=${rawData.length}`,
			);
		}
		checkCompressionRatio(rawData.length, cdCompressedSize, validated.normalized);

		const actualCrc = computeCrc32(rawData);
		if (actualCrc !== cdCrc32) {
			throw new Error(
				`CRC32 mismatch for ${validated.normalized}: expected=0x${cdCrc32.toString(16)}, actual=0x${actualCrc.toString(16)}`,
			);
		}

		totalUncompressedBytes += rawData.length;
		if (totalUncompressedBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
			throw new Error(`Bundle uncompressed total exceeds limit (${MAX_BUNDLE_UNCOMPRESSED_BYTES} bytes)`);
		}
		checkAggregateCompressionRatio(totalUncompressedBytes, zipBuffer.length);

		if (validated.category === "json") {
			const parsed = parseJsonSafe(rawData.toString("utf8"), validated.normalized);
			jsonFiles[validated.normalized] = parsed;
			if (validated.normalized === "manifest.json") {
				if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
					throw new Error("manifest.json must be a JSON object");
				}
				const obj = parsed as Record<string, unknown>;
				if (obj.schemaVersion !== undefined && obj.schemaVersion !== BUNDLE_SCHEMA_VERSION) {
					throw new Error(`Unsupported bundle schemaVersion: ${String(obj.schemaVersion)}`);
				}
				if (obj.version !== undefined && obj.version !== BUNDLE_SCHEMA_VERSION) {
					throw new Error(`Unsupported bundle version: ${String(obj.version)}`);
				}
				manifest = obj;
			} else if (validated.normalized === "topics.json") {
				topics = parsed;
			} else if (validated.normalized === "questions.json") {
				questions = parsed;
			}
		} else if (validated.category === "asset") {
			validateImageMagicBytes(validated.ext, rawData, validated.normalized);
			assets.push({
				path: validated.normalized,
				data: rawData,
				size: rawData.length,
				sha256: sha256Hex(rawData),
			});
		} else if (validated.category === "source") {
			sources.push({
				path: validated.normalized,
				data: rawData,
				size: rawData.length,
				sha256: sha256Hex(rawData),
			});
		}

		files.set(validated.normalized, rawData);
	}

	checkAggregateCompressionRatio(totalUncompressedBytes, zipBuffer.length);

	return {
		manifest,
		topics,
		questions,
		jsonFiles,
		sources,
		assets,
		files,
		totalUncompressedBytes,
		entryCount: fileCount,
	};
}

function assertNotSymlinkIfExists(targetPath: string, label: string): void {
	try {
		const stat = fs.lstatSync(targetPath);
		if (stat.isSymbolicLink()) {
			throw new Error(`Refusing symlink for ${label}: ${targetPath}`);
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return;
		throw error;
	}
}

function unlinkBestEffort(filePath: string, unlinkFn: (p: string) => void): boolean {
	const maxAttempts = 3;
	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		try {
			unlinkFn(filePath);
			return true;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | undefined)?.code;
			if (code === "ENOENT") return true;
			if (code && RETRYABLE_UNLINK_CODES.has(code) && attempt < maxAttempts) {
				continue;
			}
			return false;
		}
	}
	return false;
}

/**
 * Chunked upload staging manager strictly scoped under `<dataDirectory>/.bundle-uploads/`.
 * Enforces max 1 active upload, TTL cleanup, sequential chunk ordering, size/SHA-256 verification,
 * and guaranteed staging cleanup in `finally`.
 */
export class BundleUploadManager {
	private readonly dataDirectory: string;
	private readonly stagingDirectory: string;
	private readonly now: () => number;
	private readonly ttlMs: number;
	private readonly unlinkFn: (filePath: string) => void;
	private readonly pendingUnlinks = new Set<string>();
	private activeSession: ActiveUploadSession | null = null;

	constructor(dataDirectory: string, options?: BundleUploadManagerOptions) {
		this.dataDirectory = path.resolve(dataDirectory);
		this.stagingDirectory = path.join(this.dataDirectory, ".bundle-uploads");
		this.now = options?.now ?? (() => Date.now());
		this.ttlMs = options?.ttlMs ?? UPLOAD_TTL_MS;
		this.unlinkFn = options?.unlinkSync ?? fs.unlinkSync;
	}

	private tryUnlink(filePath: string): void {
		if (unlinkBestEffort(filePath, this.unlinkFn)) {
			this.pendingUnlinks.delete(filePath);
		} else {
			this.pendingUnlinks.add(filePath);
		}
	}

	private ensureSafeStagingDir(): void {
		assertNotSymlinkIfExists(this.dataDirectory, "dataDirectory");
		assertNotSymlinkIfExists(this.stagingDirectory, "stagingDirectory");
		fs.mkdirSync(this.stagingDirectory, { recursive: true });
		assertNotSymlinkIfExists(this.stagingDirectory, "stagingDirectory");
	}

	private isExpired(session: ActiveUploadSession): boolean {
		return this.now() - session.updatedAt >= this.ttlMs;
	}

	private cleanupExpired(): void {
		if (this.activeSession && this.isExpired(this.activeSession)) {
			const expiredPath = this.activeSession.filePath;
			this.activeSession = null;
			this.tryUnlink(expiredPath);
		}

		for (const stalePath of Array.from(this.pendingUnlinks)) {
			if (this.activeSession && stalePath === this.activeSession.filePath) continue;
			this.tryUnlink(stalePath);
		}

		try {
			const stat = fs.lstatSync(this.stagingDirectory);
			if (!stat.isDirectory() || stat.isSymbolicLink()) return;
			const activeName = this.activeSession ? path.basename(this.activeSession.filePath) : null;
			const nowMs = this.now();
			for (const name of fs.readdirSync(this.stagingDirectory)) {
				if (name === activeName || !name.endsWith(".part")) continue;
				const full = path.join(this.stagingDirectory, name);
				try {
					const st = fs.lstatSync(full);
					if (st.isSymbolicLink() || nowMs - st.mtimeMs >= this.ttlMs) {
						this.tryUnlink(full);
					}
				} catch {
					// ignore transient races
				}
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
				throw error;
			}
		}
	}

	begin(opts: BundleUploadBeginInput): BundleUploadBeginResult {
		this.cleanupExpired();

		if (this.activeSession !== null) {
			throw new Error(`An active bundle upload already exists (${this.activeSession.uploadId})`);
		}

		if (
			!Number.isInteger(opts.totalBytes) ||
			opts.totalBytes < 1 ||
			opts.totalBytes > MAX_BUNDLE_RAW_BYTES
		) {
			throw new Error(
				`Invalid totalBytes: must be an integer in 1..${MAX_BUNDLE_RAW_BYTES}`,
			);
		}

		if (typeof opts.sha256 !== "string" || !SHA256_HEX_RE.test(opts.sha256)) {
			throw new Error("Invalid sha256: expected 64-character hexadecimal digest");
		}

		if (opts.mode !== "merge" && opts.mode !== "replace") {
			throw new Error(`Invalid bundle upload mode: ${String(opts.mode)}`);
		}

		this.ensureSafeStagingDir();

		const uploadId = `upl_${randomBytes(16).toString("hex")}`;
		const filePath = path.join(this.stagingDirectory, `${uploadId}.part`);
		const rel = path.relative(this.stagingDirectory, filePath);
		if (rel.startsWith("..") || path.isAbsolute(rel)) {
			throw new Error("Staging file path escaped staging directory");
		}

		// Atomic exclusive create (fails if file or symlink already exists)
		const fd = fs.openSync(filePath, "wx", 0o600);
		fs.closeSync(fd);

		const ts = this.now();
		this.activeSession = {
			uploadId,
			filePath,
			totalBytes: opts.totalBytes,
			expectedSha256: opts.sha256.toLowerCase(),
			mode: opts.mode,
			nextSeq: 0,
			receivedBytes: 0,
			createdAt: ts,
			updatedAt: ts,
		};

		return {
			uploadId,
			maxChunkBytes: MAX_CHUNK_RAW_BYTES,
		};
	}

	appendChunk(opts: BundleUploadChunkInput): BundleUploadChunkResult {
		this.cleanupExpired();

		const session = this.activeSession;
		if (!session || session.uploadId !== opts.uploadId) {
			throw new Error(`Unknown or expired bundle upload: ${opts.uploadId}`);
		}

		if (!Number.isInteger(opts.seq) || opts.seq !== session.nextSeq) {
			throw new Error(
				`Out-of-order chunk seq: expected ${session.nextSeq}, received ${String(opts.seq)}`,
			);
		}

		if (typeof opts.base64 !== "string") {
			throw new Error("Chunk base64 payload must be a string");
		}

		const cleanB64 = opts.base64.replace(/\s+/g, "");
		const maxEncodedLen = Math.ceil(MAX_CHUNK_RAW_BYTES / 3) * 4;
		if (cleanB64.length === 0) {
			throw new Error("Empty chunk payload is not allowed");
		}
		if (cleanB64.length > maxEncodedLen) {
			throw new Error(`Chunk exceeds maximum chunk size (${MAX_CHUNK_RAW_BYTES} raw bytes)`);
		}
		if (cleanB64.length % 4 !== 0 || !BASE64_RE.test(cleanB64)) {
			throw new Error("Invalid base64 chunk payload");
		}

		const chunk = Buffer.from(cleanB64, "base64");
		if (chunk.length === 0) {
			throw new Error("Empty chunk payload is not allowed");
		}
		if (chunk.length > MAX_CHUNK_RAW_BYTES) {
			throw new Error(`Chunk exceeds maximum chunk size (${MAX_CHUNK_RAW_BYTES} bytes)`);
		}
		if (session.receivedBytes + chunk.length > session.totalBytes) {
			throw new Error(
				`Cumulative upload size (${session.receivedBytes + chunk.length}) exceeds declared totalBytes (${session.totalBytes})`,
			);
		}

		const stat = fs.lstatSync(session.filePath);
		if (stat.isSymbolicLink() || !stat.isFile()) {
			throw new Error("Refusing to write to non-regular staging file");
		}

		fs.appendFileSync(session.filePath, chunk);
		session.receivedBytes += chunk.length;
		session.nextSeq += 1;
		session.updatedAt = this.now();

		return {
			uploadId: session.uploadId,
			seq: opts.seq,
			receivedBytes: session.receivedBytes,
			totalBytes: session.totalBytes,
		};
	}

	commit(opts: { uploadId: string }): BundleUploadCommitResult {
		this.cleanupExpired();

		const session = this.activeSession;
		if (!session || session.uploadId !== opts.uploadId) {
			throw new Error(`Unknown or expired bundle upload: ${opts.uploadId}`);
		}

		try {
			if (session.receivedBytes !== session.totalBytes) {
				throw new Error(
					`Incomplete bundle upload: received ${session.receivedBytes} of ${session.totalBytes} bytes`,
				);
			}

			const stat = fs.lstatSync(session.filePath);
			if (stat.isSymbolicLink() || !stat.isFile()) {
				throw new Error("Refusing to read non-regular staging file");
			}
			if (stat.size !== session.totalBytes) {
				throw new Error(
					`Staging file size mismatch: disk=${stat.size}, expected=${session.totalBytes}`,
				);
			}

			const zipBuffer = fs.readFileSync(session.filePath);
			const actualSha = sha256Hex(zipBuffer);
			const expectedBuf = Buffer.from(session.expectedSha256, "hex");
			const actualBuf = Buffer.from(actualSha, "hex");
			if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
				throw new Error(
					`Bundle SHA-256 mismatch: expected ${session.expectedSha256}, actual ${actualSha}`,
				);
			}

			const extracted = extractExamBundleZip(zipBuffer);
			return {
				mode: session.mode,
				sha256: actualSha,
				totalBytes: zipBuffer.length,
				extracted,
			};
		} finally {
			if (this.activeSession?.uploadId === session.uploadId) {
				this.activeSession = null;
			}
			this.tryUnlink(session.filePath);
		}
	}

	abort(opts: { uploadId: string }): { aborted: boolean } {
		this.cleanupExpired();
		if (this.activeSession && this.activeSession.uploadId === opts.uploadId) {
			const filePath = this.activeSession.filePath;
			this.activeSession = null;
			this.tryUnlink(filePath);
			return { aborted: true };
		}
		return { aborted: false };
	}

	dispose(): void {
		if (this.activeSession) {
			const filePath = this.activeSession.filePath;
			this.activeSession = null;
			this.tryUnlink(filePath);
		}
		for (const stalePath of Array.from(this.pendingUnlinks)) {
			this.tryUnlink(stalePath);
		}
		try {
			this.cleanupExpired();
		} catch {
			// best-effort cleanup on dispose
		}
	}
}
