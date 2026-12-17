"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile, execFileSync } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

const ARCHIVE_EXTS = new Set([".zip", ".7z", ".rar", ".lzh"]);
const VIRTUAL_ARCHIVE_RE = /^(.+?\.(?:zip|7z|rar|lzh))!\/(.+)$/i;
const DEFAULT_ARCHIVE_CACHE_PATH = path.join(__dirname, ".archive-index-cache.json");
const MAX_EOCD_SEARCH_BYTES = 65557; // 22 + 65535
const MAX_ZIP_CD_BYTES = 32 * 1024 * 1024;

let cachedSevenZipChecked = false;
let cachedSevenZipPath = null;

function normalizeArchiveCacheKey(archivePath) {
  return path.resolve(archivePath).replace(/\\/g, "/").toLowerCase();
}

function readArchiveCacheSafe(cachePath) {
  try {
    if (!fs.existsSync(cachePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === "object") {
      return parsed.entries;
    }
  } catch {
    // ignore corrupted cache and rebuild cleanly
  }
  return {};
}

function writeArchiveCacheSafe(cachePath, entriesObj) {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const tmpPath = `${cachePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify({ version: 1, entries: entriesObj }), "utf8");
    try {
      fs.renameSync(tmpPath, cachePath);
    } catch {
      fs.copyFileSync(tmpPath, cachePath);
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
  } catch {
    // ignore cache persistence failure
  }
}

/**
 * Parse BMZ-style virtual archive path `<archivePath>!/<innerPath>`.
 * Only matches supported archive extensions so ordinary folders ending in `!` are ignored.
 * @param {string} filePath
 * @returns {{ archivePath: string, innerPath: string } | null}
 */
function parseVirtualArchivePath(filePath) {
  if (!filePath || typeof filePath !== "string") return null;
  const m = filePath.match(VIRTUAL_ARCHIVE_RE);
  if (!m) return null;
  return {
    archivePath: m[1],
    innerPath: m[2].replace(/\\/g, "/"),
  };
}

/**
 * Locate 7z.exe / 7z CLI on the system (cached).
 * @returns {string | null}
 */
function findSevenZip() {
  if (cachedSevenZipChecked) return cachedSevenZipPath;
  cachedSevenZipChecked = true;

  const candidates = [];
  if (process.env.SEVENZIP_PATH) {
    candidates.push(process.env.SEVENZIP_PATH);
  }
  candidates.push(
    "C:\\Program Files\\7-Zip\\7z.exe",
    "C:\\Program Files (x86)\\7-Zip\\7z.exe"
  );

  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      cachedSevenZipPath = c;
      return cachedSevenZipPath;
    }
  }

  try {
    execFileSync("7z", ["i"], { stdio: "ignore", timeout: 3000 });
    cachedSevenZipPath = "7z";
  } catch {
    cachedSevenZipPath = null;
  }
  return cachedSevenZipPath;
}

/**
 * Fast ZIP Central Directory reader for BMS/BME/BML entry names.
 * Returns null (triggering 7z fallback) for non-UTF8 non-ASCII names, ZIP64, multi-disk, or malformed headers.
 * @param {string} archivePath
 * @param {Set<string>} bmsExts
 * @param {number} [fileSize]
 * @returns {Promise<string[] | null>}
 */
async function readZipBmsEntriesFast(archivePath, bmsExts, fileSize) {
  let fh;
  try {
    fh = await fs.promises.open(archivePath, "r");
    const size = Number.isFinite(fileSize) ? fileSize : (await fh.stat()).size;
    if (size < 22) return null;

    const tailLen = Math.min(size, MAX_EOCD_SEARCH_BYTES);
    const tailOffset = size - tailLen;
    const tailBuf = Buffer.allocUnsafe(tailLen);
    const tailRead = await fh.read(tailBuf, 0, tailLen, tailOffset);
    if (tailRead.bytesRead !== tailLen) return null;

    let eocdPos = -1;
    for (let pos = tailLen - 22; pos >= 0; pos--) {
      if (tailBuf.readUInt32LE(pos) === 0x06054b50) {
        const commentLen = tailBuf.readUInt16LE(pos + 20);
        if (pos + 22 + commentLen === tailLen) {
          eocdPos = pos;
          break;
        }
      }
    }
    if (eocdPos < 0) return null;

    const diskNum = tailBuf.readUInt16LE(eocdPos + 4);
    const cdDisk = tailBuf.readUInt16LE(eocdPos + 6);
    const entriesOnDisk = tailBuf.readUInt16LE(eocdPos + 8);
    const totalEntries = tailBuf.readUInt16LE(eocdPos + 10);
    const cdSize = tailBuf.readUInt32LE(eocdPos + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdPos + 16);

    if (
      diskNum !== 0 ||
      cdDisk !== 0 ||
      entriesOnDisk === 0xffff ||
      totalEntries === 0xffff ||
      cdSize === 0xffffffff ||
      cdOffset === 0xffffffff
    ) {
      return null;
    }

    if (totalEntries === 0 && cdSize === 0) return [];
    const eocdFileOffset = tailOffset + eocdPos;
    if (cdSize <= 0 || cdSize > MAX_ZIP_CD_BYTES || cdOffset + cdSize > eocdFileOffset) {
      return null;
    }

    const cdBuf = Buffer.allocUnsafe(cdSize);
    const cdRead = await fh.read(cdBuf, 0, cdSize, cdOffset);
    if (cdRead.bytesRead !== cdSize) return null;

    const relPaths = [];
    let ptr = 0;
    for (let i = 0; i < totalEntries; i++) {
      if (ptr + 46 > cdSize || cdBuf.readUInt32LE(ptr) !== 0x02014b50) {
        return null;
      }
      const flags = cdBuf.readUInt16LE(ptr + 8);
      const nameLen = cdBuf.readUInt16LE(ptr + 28);
      const extraLen = cdBuf.readUInt16LE(ptr + 30);
      const commentLen = cdBuf.readUInt16LE(ptr + 32);
      const extAttr = cdBuf.readUInt32LE(ptr + 38);
      const nextPtr = ptr + 46 + nameLen + extraLen + commentLen;
      if (nextPtr > cdSize) return null;

      const isUtf8 = (flags & 0x0800) !== 0;
      const nameStart = ptr + 46;
      const nameEnd = nameStart + nameLen;
      if (!isUtf8) {
        for (let j = nameStart; j < nameEnd; j++) {
          if (cdBuf[j] >= 0x80) {
            return null;
          }
        }
      }

      const rawName = cdBuf.toString("utf8", nameStart, nameEnd);
      const isDirAttr = (extAttr & 0x10) !== 0 && (extAttr >>> 16) === 0;
      if (!isDirAttr && !rawName.endsWith("/") && !rawName.endsWith("\\")) {
        const normalized = rawName.replace(/\\/g, "/");
        const dot = normalized.lastIndexOf(".");
        if (dot >= 0 && bmsExts.has(normalized.slice(dot).toLowerCase())) {
          relPaths.push(normalized);
        }
      }
      ptr = nextPtr;
    }

    return relPaths;
  } catch {
    return null;
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

/**
 * List relative BMS/BME/BML paths inside an archive without extracting it.
 * @param {string} archivePath
 * @param {Set<string>} bmsExts
 * @returns {Promise<string[]>}
 */
async function listArchiveBmsRelPaths(archivePath, bmsExts) {
  const sevenZ = findSevenZip();
  if (!sevenZ || !fs.existsSync(archivePath)) return [];

  let stdout = "";
  try {
    const res = await execFileAsync(
      sevenZ,
      ["l", "-slt", "-ba", "-p", "-sccUTF-8", "--", archivePath],
      { maxBuffer: 10 * 1024 * 1024, timeout: 30000 }
    );
    stdout = res.stdout || "";
  } catch {
    return [];
  }

  const results = [];
  let curPath = "";
  let curFolder = "";
  let curAttrs = "";

  const flushBlock = () => {
    if (!curPath) return;
    const isDir = curFolder === "+" || /^D/i.test(curAttrs);
    if (!isDir) {
      const normalized = curPath.replace(/\\/g, "/");
      const dot = normalized.lastIndexOf(".");
      if (dot >= 0 && bmsExts.has(normalized.slice(dot).toLowerCase())) {
        results.push(normalized);
      }
    }
    curPath = "";
    curFolder = "";
    curAttrs = "";
  };

  const lines = stdout.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") {
      flushBlock();
    } else if (line.startsWith("Path = ")) {
      curPath = line.slice(7).trim();
    } else if (line.startsWith("Folder = ")) {
      curFolder = line.slice(9).trim();
    } else if (line.startsWith("Attributes = ")) {
      curAttrs = line.slice(13).trim();
    }
  }
  flushBlock();
  return results;
}

/**
 * List virtual BMS/BME/BML entries inside an archive without extracting it.
 * @param {string} archivePath
 * @param {Set<string>} bmsExts
 * @returns {Promise<string[]>}
 */
async function listArchiveBmsEntries(archivePath, bmsExts) {
  const relPaths = await listArchiveBmsRelPaths(archivePath, bmsExts);
  return relPaths.map((rel) => `${archivePath}!/${rel}`);
}

/**
 * Batch-list virtual BMS entries across many archives using stat validation + persistent index cache + fast ZIP parsing.
 * @param {string[]} archiveFiles
 * @param {Set<string>} bmsExts
 * @param {{ cachePath?: string, concurrency?: number, onProgress?: (addedCount: number, samplePath: string) => void }} [options]
 * @returns {Promise<{ entries: Array<{ virtualPath: string, archivePath: string, archiveMtimeMs: number }>, cacheHits: number, cacheMisses: number }>}
 */
async function listArchiveBmsEntriesBatch(archiveFiles, bmsExts, options = {}) {
  if (!archiveFiles || archiveFiles.length === 0) {
    return { entries: [], cacheHits: 0, cacheMisses: 0 };
  }

  const cachePath = options.cachePath || DEFAULT_ARCHIVE_CACHE_PATH;
  const cacheEntries = readArchiveCacheSafe(cachePath);
  const statConcurrency = 32;
  const parseConcurrency = Math.min(Math.max(1, options.concurrency || 8), archiveFiles.length);

  const sortedArchives = archiveFiles.slice().sort();
  const stats = new Array(sortedArchives.length);
  let statIdx = 0;
  await Promise.all(
    Array.from({ length: Math.min(statConcurrency, sortedArchives.length) }, async () => {
      while (statIdx < sortedArchives.length) {
        const idx = statIdx++;
        try {
          stats[idx] = await fs.promises.stat(sortedArchives[idx]);
        } catch {
          stats[idx] = null;
        }
      }
    })
  );

  const perArchiveRelPaths = new Array(sortedArchives.length);
  const misses = [];
  let cacheHits = 0;
  let dirty = false;

  for (let i = 0; i < sortedArchives.length; i++) {
    const st = stats[i];
    if (!st || !st.isFile()) {
      perArchiveRelPaths[i] = [];
      continue;
    }
    const key = normalizeArchiveCacheKey(sortedArchives[i]);
    const cached = cacheEntries[key];
    if (
      cached &&
      cached.size === st.size &&
      Math.abs(cached.mtimeMs - st.mtimeMs) < 1 &&
      Array.isArray(cached.relPaths)
    ) {
      perArchiveRelPaths[i] = cached.relPaths;
      cacheHits++;
    } else {
      misses.push(i);
    }
  }

  if (misses.length > 0) {
    let mIdx = 0;
    await Promise.all(
      Array.from({ length: Math.min(parseConcurrency, misses.length) }, async () => {
        while (mIdx < misses.length) {
          const idx = misses[mIdx++];
          const arc = sortedArchives[idx];
          const st = stats[idx];
          const ext = path.extname(arc).toLowerCase();

          let relPaths = null;
          let inspected = false;
          if (ext === ".zip") {
            relPaths = await readZipBmsEntriesFast(arc, bmsExts, st.size);
            if (relPaths !== null) inspected = true;
          }
          if (relPaths === null) {
            if (findSevenZip()) {
              relPaths = await listArchiveBmsRelPaths(arc, bmsExts);
              inspected = true;
            } else {
              relPaths = [];
            }
          }

          perArchiveRelPaths[idx] = relPaths;
          if (inspected) {
            const key = normalizeArchiveCacheKey(arc);
            cacheEntries[key] = {
              size: st.size,
              mtimeMs: st.mtimeMs,
              relPaths,
            };
            dirty = true;
          }
          if (options.onProgress && relPaths.length > 0) {
            options.onProgress(relPaths.length, `${arc}!/${relPaths[relPaths.length - 1]}`);
          }
        }
      })
    );
  }

  if (dirty) {
    writeArchiveCacheSafe(cachePath, cacheEntries);
  }

  const entries = [];
  for (let i = 0; i < sortedArchives.length; i++) {
    const st = stats[i];
    const rels = perArchiveRelPaths[i];
    if (!st || !rels || rels.length === 0) continue;
    const arc = sortedArchives[i];
    for (let j = 0; j < rels.length; j++) {
      entries.push({
        virtualPath: `${arc}!/${rels[j]}`,
        archivePath: arc,
        archiveMtimeMs: st.mtimeMs,
      });
    }
  }

  return {
    entries,
    cacheHits,
    cacheMisses: misses.length,
  };
}

function collectExtractedFiles(dir, outDir, outList = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return outList;
  }
  for (let i = 0; i < entries.length; i++) {
    const ent = entries[i];
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      collectExtractedFiles(full, outDir, outList);
    } else if (ent.isFile()) {
      const rel = path.relative(outDir, full).replace(/\\/g, "/");
      outList.push({
        fp: full,
        rel,
        relLower: rel.toLowerCase(),
        relNfcLower: rel.normalize("NFC").toLowerCase(),
        md5: null,
      });
    }
  }
  return outList;
}

function findMatchingExtractedFile(extracted, innerPath, preMd5) {
  const innerLower = innerPath.toLowerCase();
  const innerNfcLower = innerPath.normalize("NFC").toLowerCase();

  for (let i = 0; i < extracted.length; i++) {
    if (extracted[i].rel === innerPath) return extracted[i];
  }
  for (let i = 0; i < extracted.length; i++) {
    if (extracted[i].relLower === innerLower) return extracted[i];
  }
  for (let i = 0; i < extracted.length; i++) {
    if (extracted[i].relNfcLower === innerNfcLower) return extracted[i];
  }
  if (preMd5) {
    for (let i = 0; i < extracted.length; i++) {
      const item = extracted[i];
      if (!item.md5) {
        try {
          item.md5 = crypto.createHash("md5").update(fs.readFileSync(item.fp)).digest("hex");
        } catch {
          item.md5 = "";
        }
      }
      if (item.md5 === preMd5) return item;
    }
  }
  return null;
}

/**
 * Batch-extract any virtual archive chart tasks to a temporary directory and populate `task.readPath`.
 * Marks unresolvable/missing entries with `task.skipMissing = true`.
 * Caller MUST invoke `cleanup()` in a `finally` block.
 * @param {Array<{ idx: number, filePath: string, preMd5?: string | null, readPath?: string, skipMissing?: boolean }>} tasks
 * @param {{ workers?: number, logger?: { warn: (msg: string) => void } }} [options]
 * @returns {Promise<{ cleanup: () => void, archiveTaskCount: number }>}
 */
async function prepareArchiveExtractions(tasks, options = {}) {
  const logger = options.logger;
  const groups = new Map();
  let archiveTaskCount = 0;

  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (task.skipMissing) continue;
    const parsed = parseVirtualArchivePath(task.filePath);
    if (!parsed) continue;
    if (fs.existsSync(task.filePath)) continue;
    archiveTaskCount++;
    let list = groups.get(parsed.archivePath);
    if (!list) {
      list = [];
      groups.set(parsed.archivePath, list);
    }
    list.push({ task, innerPath: parsed.innerPath });
  }

  if (archiveTaskCount === 0) {
    return { cleanup: () => {}, archiveTaskCount: 0 };
  }

  const sevenZ = findSevenZip();
  if (!sevenZ) {
    if (logger) {
      logger.warn(
        `7z.exe was not found; skipping ${archiveTaskCount} archive-backed chart entries.`
      );
    }
    for (const entries of groups.values()) {
      for (let i = 0; i < entries.length; i++) {
        entries[i].task.skipMissing = true;
      }
    }
    return { cleanup: () => {}, archiveTaskCount };
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bms-radar-arc-"));
  const archiveEntriesList = Array.from(groups.entries());
  const concurrency = Math.min(Math.max(1, options.workers || 1), 8);
  let nextArcIdx = 0;

  const processOneArchive = async (arcIdx, archivePath, entries) => {
    if (!fs.existsSync(archivePath)) {
      for (let i = 0; i < entries.length; i++) {
        entries[i].task.skipMissing = true;
      }
      return;
    }

    const outDir = path.join(tmpRoot, String(arcIdx));
    fs.mkdirSync(outDir, { recursive: true });

    const uniqueInnerPaths = Array.from(new Set(entries.map((e) => e.innerPath)));
    try {
      await execFileAsync(
        sevenZ,
        ["x", "-y", "-p", "-sccUTF-8", `-o${outDir}`, "--", archivePath, ...uniqueInnerPaths],
        { maxBuffer: 20 * 1024 * 1024, timeout: 60000 }
      );
    } catch {
      // Partial extractions or filename encoding mismatches are handled below
    }

    let extracted = collectExtractedFiles(outDir, outDir);
    const unresolved = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const hit = findMatchingExtractedFile(extracted, e.innerPath, e.task.preMd5);
      if (hit) {
        e.task.readPath = hit.fp;
      } else {
        unresolved.push(e);
      }
    }

    if (unresolved.length > 0) {
      try {
        await execFileAsync(
          sevenZ,
          ["x", "-y", "-p", "-r", `-o${outDir}`, "--", archivePath, "*.bms", "*.bme", "*.bml"],
          { maxBuffer: 20 * 1024 * 1024, timeout: 60000 }
        );
        extracted = collectExtractedFiles(outDir, outDir);
      } catch {
        // Ignore fallback extraction errors; unresolved items will be warned below
      }

      for (let i = 0; i < unresolved.length; i++) {
        const e = unresolved[i];
        const hit = findMatchingExtractedFile(extracted, e.innerPath, e.task.preMd5);
        if (hit) {
          e.task.readPath = hit.fp;
        } else {
          e.task.skipMissing = true;
          if (logger) {
            logger.warn(`Archive entry not found or could not be extracted: ${e.task.filePath}`);
          }
        }
      }
    }
  };

  const runners = Array.from(
    { length: Math.min(concurrency, archiveEntriesList.length) },
    async () => {
      while (nextArcIdx < archiveEntriesList.length) {
        const idx = nextArcIdx++;
        const [archivePath, entries] = archiveEntriesList[idx];
        await processOneArchive(idx, archivePath, entries);
      }
    }
  );
  await Promise.all(runners);

  return {
    archiveTaskCount,
    cleanup: () => {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup errors
      }
    },
  };
}

module.exports = {
  ARCHIVE_EXTS,
  parseVirtualArchivePath,
  findSevenZip,
  listArchiveBmsEntries,
  listArchiveBmsEntriesBatch,
  prepareArchiveExtractions,
};
