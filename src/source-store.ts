import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { validateQuestionImageRef } from "./question-bank.ts";
import { buildMarkdownSourceIndex, type SourceIndex } from "./source-index.ts";
import {
	assertNoForbiddenKeys,
	assertNotSymlinkDirectory,
	isPlainObject,
	renameWithRetrySync,
	validateSafePathSegment,
	validateSourceRelPath,
} from "./store.ts";
import {
	MAX_ASSET_BATCH_BYTES,
	MAX_ASSET_BATCH_ITEMS,
	MAX_SOURCE_RAW_BYTES,
	MAX_SOURCE_TITLE_LEN,
	type CourseAssetBatchItem,
	type CourseAssetMime,
	type CourseSourceRef,
	type ReadCourseAssetsBatchResult,
} from "./types.ts";

const PDF_MAGIC = Buffer.from("%PDF-", "ascii");
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function sha256Hex(data: Buffer | string): string {
	return createHash("sha256").update(data).digest("hex");
}

function isWithinResolved(parent: string, child: string): boolean {
	const rel = path.relative(parent, child);
	return rel.length > 0 && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function isWithinOrEqualResolved(parent: string, child: string): boolean {
	const rel = path.relative(parent, child);
	return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

function assertRealpathWithin(rootDir: string, targetPath: string): void {
	let realRoot: string;
	try {
		realRoot = fs.realpathSync.native(rootDir);
	} catch {
		return;
	}
	let checkPath = targetPath;
	while (true) {
		try {
			const realTarget = fs.realpathSync.native(checkPath);
			if (!isWithinOrEqualResolved(realRoot, realTarget)) {
				throw new Error(`Valódi fájlrendszeri útvonal kiszökött a tárolóból: ${targetPath}`);
			}
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | undefined)?.code;
			if (code !== "ENOENT") throw error;
			const parent = path.dirname(checkPath);
			if (parent === checkPath) return;
			checkPath = parent;
		}
	}
}

export function detectImageMimeFromBuffer(buf: Buffer): CourseAssetMime | null {
	if (
		buf.length >= 8 &&
		buf[0] === 0x89 &&
		buf[1] === 0x50 &&
		buf[2] === 0x4e &&
		buf[3] === 0x47 &&
		buf[4] === 0x0d &&
		buf[5] === 0x0a &&
		buf[6] === 0x1a &&
		buf[7] === 0x0a
	) {
		return "image/png";
	}
	if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
		return "image/jpeg";
	}
	if (
		buf.length >= 12 &&
		buf[0] === 0x52 &&
		buf[1] === 0x49 &&
		buf[2] === 0x46 &&
		buf[3] === 0x46 &&
		buf[8] === 0x57 &&
		buf[9] === 0x45 &&
		buf[10] === 0x42 &&
		buf[11] === 0x50
	) {
		return "image/webp";
	}
	if (
		buf.length >= 6 &&
		buf[0] === 0x47 &&
		buf[1] === 0x49 &&
		buf[2] === 0x46 &&
		buf[3] === 0x38 &&
		(buf[4] === 0x37 || buf[4] === 0x39) &&
		buf[5] === 0x61
	) {
		return "image/gif";
	}
	return null;
}

export function decodeBase64Strict(raw: unknown, maxRawBytes: number, label: string): Buffer {
	if (typeof raw !== "string") {
		throw new Error(`A(z) ${label} base64 tartalom szöveg kell legyen.`);
	}
	const clean = raw.replace(/\s+/g, "");
	if (clean.length === 0) {
		throw new Error(`A(z) ${label} tartalom nem lehet üres.`);
	}
	const maxEncodedLen = Math.ceil(maxRawBytes / 3) * 4;
	if (clean.length > maxEncodedLen) {
		throw new Error(`A(z) ${label} mérete meghaladja a megengedett korlátot (${maxRawBytes} bájt).`);
	}
	if (clean.length % 4 !== 0 || !BASE64_RE.test(clean)) {
		throw new Error(`Érvénytelen base64 kódolás (${label}).`);
	}
	const buf = Buffer.from(clean, "base64");
	if (buf.length === 0 || buf.length > maxRawBytes) {
		throw new Error(`A(z) ${label} dekódolt mérete érvénytelen (1..${maxRawBytes} bájt).`);
	}
	return buf;
}

export function isPdfBuffer(buf: Buffer): boolean {
	return buf.length >= PDF_MAGIC.length && buf.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);
}

function deriveAssetTitle(ref: string, lookupTitle?: string): string {
	if (lookupTitle && lookupTitle.trim()) {
		return lookupTitle.trim().slice(0, 120);
	}
	const base = path.posix.basename(ref);
	const dot = base.lastIndexOf(".");
	const stem = (dot > 0 ? base.slice(0, dot) : base).replace(/[_-]+/g, " ").trim();
	return (stem || "Vizsgaábra").slice(0, 120);
}

export interface SaveMarkdownSourceInput {
	sourceId?: string;
	title: string;
	text: string;
	addedAt?: string;
}

export interface SavePdfSourceInput {
	sourceId?: string;
	title: string;
	pdfBuffer?: Buffer;
	markdown?: string;
	addedAt?: string;
}

/**
 * Kanonikus forrás- és ábra-tároló szigorúan `<dataDirectory>/sources/<courseId>/`
 * és `<dataDirectory>/assets/<courseId>/` alatt, szegmensenkénti symlink- és
 * containment-védelemmel valamint atomi fájlírással.
 */
export class SourceStore {
	readonly dataDirectory: string;
	readonly sourcesRoot: string;
	readonly assetsRoot: string;

	constructor(dataDirectory: string) {
		this.dataDirectory = path.resolve(dataDirectory);
		this.sourcesRoot = path.join(this.dataDirectory, "sources");
		this.assetsRoot = path.join(this.dataDirectory, "assets");
	}

	private ensureSafeDirChain(baseRoot: string, segments: readonly string[]): string {
		assertNotSymlinkDirectory(this.dataDirectory);
		fs.mkdirSync(this.dataDirectory, { recursive: true });
		assertNotSymlinkDirectory(this.dataDirectory);

		assertNotSymlinkDirectory(baseRoot);
		fs.mkdirSync(baseRoot, { recursive: true });
		assertNotSymlinkDirectory(baseRoot);
		assertRealpathWithin(this.dataDirectory, baseRoot);

		let current = baseRoot;
		for (const seg of segments) {
			const safeSeg = validateSafePathSegment(seg, "könyvtár");
			current = path.join(current, safeSeg);
			if (!isWithinResolved(baseRoot, current)) {
				throw new Error(`Könyvtáron kívüli útvonal elutasítva: ${current}`);
			}
			assertNotSymlinkDirectory(current);
			fs.mkdirSync(current, { recursive: true });
			assertNotSymlinkDirectory(current);
			assertRealpathWithin(baseRoot, current);
		}
		return current;
	}

	private resolveExistingContainedFile(baseRoot: string, relPosix: string): string | null {
		assertNotSymlinkDirectory(this.dataDirectory);
		const rootStat = fs.lstatSync(baseRoot, { throwIfNoEntry: false });
		if (!rootStat) return null;
		if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
			throw new Error(`Symlink vagy nem-könyvtár gyökér elutasítva: ${baseRoot}`);
		}
		assertRealpathWithin(this.dataDirectory, baseRoot);

		const segments = relPosix.split("/");
		if (segments.length < 2) {
			throw new Error(`Érvénytelen relatív fájlútvonal: ${relPosix}`);
		}

		let current = baseRoot;
		for (let i = 0; i < segments.length - 1; i += 1) {
			const seg = validateSafePathSegment(segments[i], "útvonal");
			current = path.join(current, seg);
			if (!isWithinResolved(baseRoot, current)) {
				throw new Error(`Könyvtáron kívüli fájlelérés elutasítva: ${relPosix}`);
			}
			const st = fs.lstatSync(current, { throwIfNoEntry: false });
			if (!st) return null;
			if (st.isSymbolicLink() || !st.isDirectory()) {
				throw new Error(`Symlink vagy nem-könyvtár szegmens elutasítva: ${current}`);
			}
		}

		const leaf = validateSafePathSegment(segments[segments.length - 1], "fájlnév");
		const filePath = path.join(current, leaf);
		if (!isWithinResolved(baseRoot, filePath)) {
			throw new Error(`Könyvtáron kívüli fájlelérés elutasítva: ${relPosix}`);
		}
		const fileStat = fs.lstatSync(filePath, { throwIfNoEntry: false });
		if (!fileStat) return null;
		if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
			throw new Error(`Symlink vagy nem-fájl útvonal elutasítva: ${filePath}`);
		}
		assertRealpathWithin(baseRoot, filePath);
		return filePath;
	}

	private writeAtomicUnderRoot(baseRoot: string, dirSegments: readonly string[], fileName: string, data: Buffer): string {
		const safeLeaf = validateSafePathSegment(fileName, "fájlnév");
		const targetDir = this.ensureSafeDirChain(baseRoot, dirSegments);
		const targetPath = path.join(targetDir, safeLeaf);
		if (!isWithinResolved(baseRoot, targetPath)) {
			throw new Error(`Könyvtáron kívüli írás elutasítva: ${targetPath}`);
		}
		const existingStat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
		if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isFile())) {
			throw new Error(`Symlink vagy nem-fájl cél elutasítva: ${targetPath}`);
		}
		assertRealpathWithin(baseRoot, targetPath);

		const tmpPath = path.join(targetDir, `.ep-src-${randomUUID()}.tmp`);
		let fd: number | null = null;
		let renamed = false;
		try {
			fd = fs.openSync(tmpPath, "wx", 0o600);
			fs.writeFileSync(fd, data);
			fs.fsyncSync(fd);
			fs.closeSync(fd);
			fd = null;
			renameWithRetrySync(tmpPath, targetPath);
			renamed = true;
		} finally {
			if (fd !== null) {
				try {
					fs.closeSync(fd);
				} catch {
					// best-effort close
				}
			}
			if (!renamed) {
				try {
					fs.unlinkSync(tmpPath);
				} catch {
					// best-effort cleanup
				}
			}
		}
		return targetPath;
	}

	private validateTitle(title: unknown): string {
		if (typeof title !== "string") throw new Error("A forrás címe szöveg kell legyen.");
		const trimmed = title.trim();
		if (trimmed.length < 1 || trimmed.length > MAX_SOURCE_TITLE_LEN) {
			throw new Error(`A forrás címe 1 és ${MAX_SOURCE_TITLE_LEN} karakter között legyen.`);
		}
		return trimmed;
	}

	saveMarkdownSource(courseId: string, opts: SaveMarkdownSourceInput): CourseSourceRef {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const sourceId = opts.sourceId
			? validateSafePathSegment(opts.sourceId, "sourceId")
			: `src_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
		const title = this.validateTitle(opts.title);

		if (typeof opts.text !== "string") {
			throw new Error("A Markdown forrás szövege hiányzik.");
		}
		const rawBuf = Buffer.from(opts.text, "utf8");
		if (rawBuf.length === 0 || rawBuf.length > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`A Markdown forrás mérete 1 bájt és ${MAX_SOURCE_RAW_BYTES} bájt között lehet.`);
		}

		const index = buildMarkdownSourceIndex(sourceId, "md", opts.text);
		const indexBuf = Buffer.from(JSON.stringify(index, null, "\t") + "\n", "utf8");

		this.writeAtomicUnderRoot(this.sourcesRoot, [safeCourseId], `${sourceId}.md`, rawBuf);
		this.writeAtomicUnderRoot(this.sourcesRoot, [safeCourseId], `${sourceId}.index.json`, indexBuf);

		const ref: CourseSourceRef = {
			id: sourceId,
			title,
			relPath: `sources/${safeCourseId}/${sourceId}.md`,
			indexRelPath: `sources/${safeCourseId}/${sourceId}.index.json`,
			kind: "md",
			sha256: sha256Hex(rawBuf),
			indexed: true,
			sectionCount: index.sections.length,
			addedAt: opts.addedAt ?? new Date().toISOString(),
		};
		if (index.totalPages !== undefined) {
			ref.totalPages = index.totalPages;
		}
		return ref;
	}

	savePdfSource(courseId: string, opts: SavePdfSourceInput): CourseSourceRef {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const sourceId = opts.sourceId
			? validateSafePathSegment(opts.sourceId, "sourceId")
			: `src_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
		const title = this.validateTitle(opts.title);

		const hasPdf = opts.pdfBuffer !== undefined;
		const hasMd = typeof opts.markdown === "string" && opts.markdown.trim().length > 0;
		if (!hasPdf && !hasMd) {
			throw new Error("PDF forrás mentéséhez legalább a PDF tartalom vagy a kinyert Markdown szöveg szükséges.");
		}

		let sha = "";
		if (hasPdf) {
			const pdfBuf = opts.pdfBuffer!;
			if (!Buffer.isBuffer(pdfBuf) || pdfBuf.length === 0 || pdfBuf.length > MAX_SOURCE_RAW_BYTES) {
				throw new Error(`A PDF fájl mérete 1 bájt és ${MAX_SOURCE_RAW_BYTES} bájt között lehet.`);
			}
			if (!isPdfBuffer(pdfBuf)) {
				throw new Error("Érvénytelen PDF fájlfejléc (hiányzó %PDF- azonosító).");
			}
			this.writeAtomicUnderRoot(this.sourcesRoot, [safeCourseId], `${sourceId}.pdf`, pdfBuf);
			sha = sha256Hex(pdfBuf);
		}

		let indexed = false;
		let totalPages: number | undefined;
		let sectionCount: number | undefined;

		if (hasMd) {
			const mdText = opts.markdown!;
			const mdBuf = Buffer.from(mdText, "utf8");
			if (mdBuf.length > MAX_SOURCE_RAW_BYTES) {
				throw new Error(`A kinyert PDF szöveg meghaladja a méretkorlátot (${MAX_SOURCE_RAW_BYTES} bájt).`);
			}
			const index = buildMarkdownSourceIndex(sourceId, "pdf", mdText);
			const indexBuf = Buffer.from(JSON.stringify(index, null, "\t") + "\n", "utf8");
			this.writeAtomicUnderRoot(this.sourcesRoot, [safeCourseId], `${sourceId}.index.md`, mdBuf);
			this.writeAtomicUnderRoot(this.sourcesRoot, [safeCourseId], `${sourceId}.index.json`, indexBuf);
			indexed = true;
			totalPages = index.totalPages;
			sectionCount = index.sections.length;
			if (!sha) {
				sha = sha256Hex(mdBuf);
			}
		}

		const ref: CourseSourceRef = {
			id: sourceId,
			title,
			relPath: `sources/${safeCourseId}/${sourceId}.pdf`,
			indexRelPath: `sources/${safeCourseId}/${sourceId}.index.json`,
			kind: "pdf",
			sha256: sha,
			indexed,
			addedAt: opts.addedAt ?? new Date().toISOString(),
		};
		if (totalPages !== undefined) ref.totalPages = totalPages;
		if (sectionCount !== undefined) ref.sectionCount = sectionCount;
		return ref;
	}

	saveSourceIndex(courseId: string, sourceRef: CourseSourceRef, markdown: string): CourseSourceRef {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const safeSourceId = validateSafePathSegment(sourceRef.id, "sourceId");
		validateSourceRelPath(sourceRef.relPath, safeCourseId, "relPath");
		validateSourceRelPath(sourceRef.indexRelPath, safeCourseId, "indexRelPath");

		if (typeof markdown !== "string" || markdown.trim().length === 0) {
			throw new Error("Az indexelendő Markdown szöveg nem lehet üres.");
		}
		const mdBuf = Buffer.from(markdown, "utf8");
		if (mdBuf.length > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`Az indexelendő szöveg meghaladja a méretkorlátot (${MAX_SOURCE_RAW_BYTES} bájt).`);
		}

		const index = buildMarkdownSourceIndex(safeSourceId, sourceRef.kind, markdown);
		const indexBuf = Buffer.from(JSON.stringify(index, null, "\t") + "\n", "utf8");

		if (sourceRef.kind === "pdf") {
			this.writeAtomicUnderRoot(this.sourcesRoot, [safeCourseId], `${safeSourceId}.index.md`, mdBuf);
		} else {
			this.writeAtomicUnderRoot(this.sourcesRoot, [safeCourseId], `${safeSourceId}.md`, mdBuf);
		}
		this.writeAtomicUnderRoot(this.sourcesRoot, [safeCourseId], `${safeSourceId}.index.json`, indexBuf);

		const updated: CourseSourceRef = {
			...sourceRef,
			indexed: true,
			sectionCount: index.sections.length,
			...(sourceRef.kind === "md" ? { sha256: sha256Hex(mdBuf) } : {}),
		};
		if (index.totalPages !== undefined) {
			updated.totalPages = index.totalPages;
		} else {
			delete updated.totalPages;
		}
		return updated;
	}

	loadIndexedSource(courseId: string, sourceRef: CourseSourceRef): { index: SourceIndex; rawText: string } | null {
		if (!sourceRef.indexed) return null;
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const safeSourceId = validateSafePathSegment(sourceRef.id, "sourceId");
		validateSourceRelPath(sourceRef.relPath, safeCourseId, "relPath");
		validateSourceRelPath(sourceRef.indexRelPath, safeCourseId, "indexRelPath");

		const indexSubRel = sourceRef.indexRelPath.slice("sources/".length);
		const textSubRel =
			sourceRef.kind === "pdf"
				? `${safeCourseId}/${safeSourceId}.index.md`
				: sourceRef.relPath.slice("sources/".length);

		const indexPath = this.resolveExistingContainedFile(this.sourcesRoot, indexSubRel);
		const textPath = this.resolveExistingContainedFile(this.sourcesRoot, textSubRel);
		if (!indexPath || !textPath) return null;

		const indexStat = fs.lstatSync(indexPath);
		const textStat = fs.lstatSync(textPath);
		if (indexStat.size > MAX_SOURCE_RAW_BYTES || textStat.size > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`Forrás vagy index túl nagy: ${sourceRef.id}`);
		}

		const parsedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as unknown;
		assertNoForbiddenKeys(parsedIndex);
		if (!isPlainObject(parsedIndex) || parsedIndex.version !== 1 || !Array.isArray(parsedIndex.sections)) {
			throw new Error(`Érvénytelen forrásindex fájl: ${sourceRef.indexRelPath}`);
		}

		const rawText = fs.readFileSync(textPath, "utf8");
		return {
			index: parsedIndex as unknown as SourceIndex,
			rawText,
		};
	}

	readRawSource(
		courseId: string,
		sourceRef: CourseSourceRef,
		maxBytes = MAX_SOURCE_RAW_BYTES,
	): { filename: string; mimeType: string; buffer: Buffer } | null {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		validateSourceRelPath(sourceRef.relPath, safeCourseId, "relPath");
		const subRel = sourceRef.relPath.slice("sources/".length);
		const filePath = this.resolveExistingContainedFile(this.sourcesRoot, subRel);
		if (!filePath) return null;
		const stat = fs.lstatSync(filePath);
		if (stat.size > maxBytes) {
			throw new Error(`A forrásfájl mérete meghaladja a limitet (${maxBytes} bájt).`);
		}
		const buffer = fs.readFileSync(filePath);
		return {
			filename: path.posix.basename(sourceRef.relPath),
			mimeType: sourceRef.kind === "pdf" ? "application/pdf" : "text/markdown;charset=utf-8",
			buffer,
		};
	}

	readSourceIndexMarkdown(courseId: string, sourceRef: CourseSourceRef): string | null {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const safeSourceId = validateSafePathSegment(sourceRef.id, "sourceId");
		const filePath = this.resolveExistingContainedFile(this.sourcesRoot, `${safeCourseId}/${safeSourceId}.index.md`);
		if (!filePath) return null;
		const stat = fs.lstatSync(filePath);
		if (stat.size > MAX_SOURCE_RAW_BYTES) return null;
		return fs.readFileSync(filePath, "utf8");
	}

	deleteSourceFiles(courseId: string, sourceRef: CourseSourceRef): void {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const safeSourceId = validateSafePathSegment(sourceRef.id, "sourceId");
		const candidates = [
			`${safeCourseId}/${safeSourceId}.md`,
			`${safeCourseId}/${safeSourceId}.pdf`,
			`${safeCourseId}/${safeSourceId}.index.md`,
			`${safeCourseId}/${safeSourceId}.index.json`,
		];
		for (const rel of candidates) {
			try {
				const resolved = this.resolveExistingContainedFile(this.sourcesRoot, rel);
				if (resolved) {
					fs.unlinkSync(resolved);
				}
			} catch (error) {
				const code = (error as NodeJS.ErrnoException | undefined)?.code;
				if (code !== "ENOENT") {
					// If symlink detected, surface; otherwise best-effort
					if (error instanceof Error && /symlink|kívüli/i.test(error.message)) {
						throw error;
					}
				}
			}
		}
	}

	deleteCourseDirectories(courseId: string): void {
		let safeCourseId: string;
		try {
			safeCourseId = validateSafePathSegment(courseId, "courseId");
		} catch {
			return;
		}
		for (const baseRoot of [this.sourcesRoot, this.assetsRoot]) {
			try {
				assertNotSymlinkDirectory(this.dataDirectory);
				const rootStat = fs.lstatSync(baseRoot, { throwIfNoEntry: false });
				if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) continue;
				const courseDir = path.join(baseRoot, safeCourseId);
				if (!isWithinResolved(baseRoot, courseDir)) continue;
				const dirStat = fs.lstatSync(courseDir, { throwIfNoEntry: false });
				if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue;
				assertRealpathWithin(baseRoot, courseDir);
				fs.rmSync(courseDir, { recursive: true, force: true });
			} catch {
				// best-effort cleanup on course delete
			}
		}
	}

	saveCourseAsset(courseId: string, subRelPath: string, data: Buffer): string {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const canonicalRef = validateQuestionImageRef(`${safeCourseId}/${subRelPath}`);
		if (!canonicalRef) {
			throw new Error(`Érvénytelen ábra útvonal: ${subRelPath}`);
		}
		if (!Buffer.isBuffer(data) || data.length === 0 || data.length > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`Az ábra mérete 1 bájt és ${MAX_SOURCE_RAW_BYTES} bájt között lehet.`);
		}
		const detectedMime = detectImageMimeFromBuffer(data);
		if (!detectedMime) {
			throw new Error(`Érvénytelen kép magic-byte fejléc: ${subRelPath}`);
		}

		const segments = canonicalRef.split("/");
		const dirSegments = segments.slice(0, -1);
		const fileName = segments[segments.length - 1]!;
		this.writeAtomicUnderRoot(this.assetsRoot, dirSegments, fileName, data);
		return canonicalRef;
	}

	deleteCourseAssetFile(courseId: string, imageRef: string): void {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const validated = validateQuestionImageRef(imageRef);
		if (!validated || !validated.startsWith(`${safeCourseId}/`)) {
			throw new Error(`Az ábra nem ehhez a tantárgyhoz tartozik: "${imageRef}".`);
		}
		try {
			const resolved = this.resolveExistingContainedFile(this.assetsRoot, validated);
			if (resolved) {
				fs.unlinkSync(resolved);
			}
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | undefined)?.code;
			if (code !== "ENOENT") {
				if (error instanceof Error && /symlink|kívüli/i.test(error.message)) {
					throw error;
				}
			}
		}
	}

	listCourseAssetRefs(courseId: string): string[] {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		assertNotSymlinkDirectory(this.dataDirectory);
		const rootStat = fs.lstatSync(this.assetsRoot, { throwIfNoEntry: false });
		if (!rootStat) return [];
		if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
			throw new Error(`Symlink vagy nem-könyvtár assets gyökér elutasítva: ${this.assetsRoot}`);
		}
		const courseDir = path.join(this.assetsRoot, safeCourseId);
		const courseStat = fs.lstatSync(courseDir, { throwIfNoEntry: false });
		if (!courseStat) return [];
		if (courseStat.isSymbolicLink() || !courseStat.isDirectory()) {
			throw new Error(`Symlink vagy nem-könyvtár kurzus assets mappa elutasítva: ${courseDir}`);
		}
		assertRealpathWithin(this.assetsRoot, courseDir);

		const out: string[] = [];
		const walk = (absDir: string, relPrefix: string, depth: number): void => {
			if (depth > 6) return;
			for (const entry of fs.readdirSync(absDir)) {
				const full = path.join(absDir, entry);
				const st = fs.lstatSync(full, { throwIfNoEntry: false });
				if (!st || st.isSymbolicLink()) continue;
				const nextRel = `${relPrefix}/${entry}`;
				if (st.isDirectory()) {
					walk(full, nextRel, depth + 1);
				} else if (st.isFile()) {
					try {
						const valid = validateQuestionImageRef(nextRel);
						if (valid) out.push(valid);
					} catch {
						// skip non-image/temp files
					}
				}
			}
		};
		walk(courseDir, safeCourseId, 0);
		return out.sort();
	}

	readCourseAssetBuffer(
		courseId: string,
		imageRef: string,
	): { buffer: Buffer; mimeType: CourseAssetMime } | null {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		const validated = validateQuestionImageRef(imageRef);
		if (!validated || !validated.startsWith(`${safeCourseId}/`)) {
			throw new Error(`Az ábra nem ehhez a tantárgyhoz tartozik: "${imageRef}".`);
		}
		const filePath = this.resolveExistingContainedFile(this.assetsRoot, validated);
		if (!filePath) return null;
		const stat = fs.lstatSync(filePath);
		if (stat.size === 0 || stat.size > MAX_SOURCE_RAW_BYTES) {
			throw new Error(`Az ábra mérete érvénytelen: "${imageRef}".`);
		}
		const buffer = fs.readFileSync(filePath);
		const mimeType = detectImageMimeFromBuffer(buffer);
		if (!mimeType) {
			throw new Error(`Érvénytelen képformátum (magic-byte hiba): "${imageRef}".`);
		}
		return { buffer, mimeType };
	}

	readCourseAssetsBatch(
		courseId: string,
		assetRefs: readonly string[],
		titleByRef?: ReadonlyMap<string, string>,
	): ReadCourseAssetsBatchResult {
		const safeCourseId = validateSafePathSegment(courseId, "courseId");
		if (!Array.isArray(assetRefs) || assetRefs.length === 0) {
			throw new Error("Legalább egy assetRef megadása kötelező.");
		}
		if (assetRefs.length > MAX_ASSET_BATCH_ITEMS) {
			throw new Error(`Egyszerre legfeljebb ${MAX_ASSET_BATCH_ITEMS} ábra olvasható ki.`);
		}

		let totalBytes = 0;
		const items: CourseAssetBatchItem[] = [];
		const seen = new Set<string>();

		for (const rawRef of assetRefs) {
			const validated = validateQuestionImageRef(rawRef);
			if (!validated || !validated.startsWith(`${safeCourseId}/`)) {
				throw new Error(`Érvénytelen vagy más tantárgyhoz tartozó assetRef: "${String(rawRef)}".`);
			}
			if (seen.has(validated)) continue;
			seen.add(validated);

			const loaded = this.readCourseAssetBuffer(safeCourseId, validated);
			if (!loaded) {
				throw new Error(`Nem található ábrafájl: "${validated}".`);
			}
			totalBytes += loaded.buffer.length;
			if (totalBytes > MAX_ASSET_BATCH_BYTES) {
				throw new Error(
					`Az ábracsomag összmérete meghaladja a ${Math.floor(MAX_ASSET_BATCH_BYTES / (1024 * 1024))} MiB korlátot.`,
				);
			}

			items.push({
				externalKey: `ep:${safeCourseId}:${validated}`.slice(0, 256),
				title: deriveAssetTitle(validated, titleByRef?.get(validated)),
				mimeType: loaded.mimeType,
				dataBase64: loaded.buffer.toString("base64"),
			});
		}

		return { items };
	}
}
