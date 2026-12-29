"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { Worker } = require("worker_threads");
const { parseBms, MAX_BMS_FILE_BYTES } = require("./parser");
const { AXES, CONFIG, analyzeChart, buildRecordFromAnalyzed } = require("./analyzer");
const {
  ARCHIVE_EXTS,
  parseVirtualArchivePath,
  findSevenZip,
  listArchiveBmsEntriesBatch,
  prepareArchiveExtractions,
} = require("./archive");
const { loadKomasanData, applyKomasanToRecords } = require("./komasan");
const { loadWalkureMap, applyWalkureToRecords } = require("./walkure");
const { checkAndUpdateKeizModel, inferMissingKeizRecords, applyKeizToRecords } = require("./keiz");
const { BmsPackCache } = require("./packcache");
const { recordCsvIntegrity } = require("./integrity");
const { queryEverythingFiles } = require("./everything");

const TOTAL_RAM_GB = os.totalmem() / (1024 * 1024 * 1024);
const MAX_WORKERS_BY_RAM =
  TOTAL_RAM_GB <= 8 ? 4 : TOTAL_RAM_GB <= 16 ? 6 : TOTAL_RAM_GB <= 24 ? 8 : 10;
const DEFAULT_WORKERS = Math.max(1, Math.min(os.cpus().length - 2, MAX_WORKERS_BY_RAM));
const WORKER_MAX_OLD_GEN_MB = 512;
const MAX_WORKER_CRASHES = 12;

let activeLogFile = null;
let activeLogger = null;

function appendFatalErrorToLog(err) {
  const msg = err && err.stack ? err.stack : String(err);
  if (activeLogger) {
    activeLogger.error(msg);
    return;
  }
  const line = `[ERROR] ${msg}`;
  console.error(line);
  if (activeLogFile) {
    try {
      fs.appendFileSync(activeLogFile, line + "\n", "utf8");
    } catch {
      // ignore log write failure
    }
  }
}

const BMS_EXTS = new Set([".bms", ".bme", ".bml"]);

const CSV_HEADER = [
  "md5",
  "sha256",
  "title",
  "level",
  "notes_count",
  "duration_sec",
  "notes",
  "peak",
  "chord",
  "ln",
  "scratch",
  "gimmick",
  "jack",
  "delay",
  "axis",
  "gachi",
  "raw_notes",
  "raw_peak",
  "raw_chord",
  "raw_ln",
  "raw_scratch",
  "raw_gimmick",
  "raw_jack",
  "raw_delay",
  "raw_axis",
  "raw_gachi",
  "file_path",
];

const EST_CSV_HEADER = [
  "md5",
  "sha256",
  "title",
  "notes_count",
  "est_level",
  "est_confidence",
  "est_easy",
  "est_easy_conf",
  "est_hard",
  "est_hard_conf",
];

function printUsage() {
  console.log(
    [
      "Usage: node cli.js <targetPath...> [--table] [--raw] [--out <csvPath>] [--merge | --update-merge] [--workers <N>] [--progress-file <jsonPath>] [--log-file <logPath>]",
      "       node cli.js --from-bmz-db <library.db> [targetPath...] [--out <csvPath>] [--merge | --update-merge] [--workers <N>] [--progress-file <jsonPath>] [--log-file <logPath>]",
      "       node cli.js --emit-lua-from-csv <csvPath>",
      "       node cli.js --clamp-csv <csvPath>",
      "       node cli.js --enrich-bmsir-csv <csvPath> [--refresh-bmsir]",
      "",
      "Options:",
      "  --table                    Print score table to stdout (default when --out is omitted)",
      "  --raw                      Include raw feature values in --table output",
      "  --from-bmz-db <dbPath>     Read chart file list and MD5 hashes directly from BMZ Player library.db (filter by targetPaths if given; unindexed targets fall back to direct scan)",
      "  --out <csvPath>            Write UTF-8 CSV (and companion .lua DB) to the specified path",
      "  --merge                    Skip already-indexed md5 rows in existing CSV and keep non-scanned rows",
      "  --update-merge             Re-analyze targets and overwrite matching md5 rows in existing CSV while keeping other rows",
      "  --workers <N>              Number of parallel worker threads (default: auto)",
      "  --emit-lua-from-csv <path> Generate companion .lua DB directly from an existing CSV file",
      "  --clamp-csv <path>         Clamp 8-axis scores in an existing CSV to 0..500 and regenerate .lua DB",
      "  --enrich-bmsir-csv <path>  Enrich an existing CSV with estimated difficulty columns (no chart re-analysis; optional --out <destCsv>)",
      "  --est-source <src>         Estimated difficulty source: walkure (default), komasan, keiz, or none",
      "  --also-est-csv <src:path>  Also write an additional CSV/Lua copy enriched with another estimate source (repeatable, e.g. komasan:radar_komasan.csv)",
      "  --no-bmsir                 Alias for --est-source none",
      "  --refresh-est              Ignore local estimate cache and force re-fetch from URL (alias: --refresh-bmsir)",
      "  --refresh-bmsir            Ignore local estimate cache and force re-fetch from URL",
      "  --bmsir-header-url <url>   Override BMS-IR header.json URL",
      "  --bmsir-data-url <url>     Override BMS-IR data.json URL",
      "  --komasan-url <url>        Override komasan estimate page URL",
      "  --komasan-cache <path>     Override komasan local JSON cache path",
      "  --walkure-url <url>        Override walkure bms.json URL",
      "  --walkure-cache <path>     Override walkure local JSON cache path",
      "  --progress-file <jsonPath> Write JSON progress snapshots during scan/analysis",
      "  --log-file <logPath>       Write UTF-8 logs to the specified file",
      "  --no-everything            Disable Everything IPC fast scan and use direct directory traversal",
      "  -h, --help                 Show this help",
    ].join("\n")
  );
}

function parseArgs(argv) {
  const targets = [];
  let showTable = false;
  let showRaw = false;
  let fromBmzDb = null;
  let outPath = null;
  let merge = false;
  let updateMerge = false;
  let emitLuaFromCsv = null;
  let clampCsv = null;
  let enrichBmsirCsv = null;
  let estSource = "walkure";
  let noBmsir = false;
  let refreshBmsir = false;
  let bmsirHeaderUrl = null;
  let bmsirDataUrl = null;
  let komasanUrl = null;
  let komasanCache = null;
  let walkureUrl = null;
  let walkureCache = null;
  const alsoEstCsvs = [];
  let progressFile = null;
  let logFile = null;
  let workers = DEFAULT_WORKERS;
  let usePackCache = true;
  let useEverything = true;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      return { help: true };
    } else if (a === "--table") {
      showTable = true;
    } else if (a === "--raw") {
      showRaw = true;
    } else if (a === "--merge") {
      merge = true;
    } else if (a === "--update-merge") {
      updateMerge = true;
    } else if (a === "--no-bmsir") {
      noBmsir = true;
      estSource = "none";
    } else if (a === "--est-source") {
      if (i + 1 >= argv.length) throw new Error("--est-source requires an argument (walkure|komasan|keiz|none)");
      let v = String(argv[++i]).trim().toLowerCase();
      if (v === "bmsir") v = "none";
      if (v !== "komasan" && v !== "walkure" && v !== "keiz" && v !== "none") {
        throw new Error(`Invalid --est-source '${v}' (expected walkure, komasan, keiz, or none)`);
      }
      estSource = v;
      noBmsir = v === "none";
    } else if (a === "--refresh-bmsir" || a === "--refresh-est") {
      refreshBmsir = true;
    } else if (a === "--workers") {
      if (i + 1 >= argv.length) throw new Error("--workers requires a numeric argument");
      const n = parseInt(argv[++i], 10);
      if (!Number.isFinite(n) || n < 1) throw new Error("--workers must be >= 1");
      workers = n;
    } else if (a === "--from-bmz-db" || a === "--from-song-db") {
      if (i + 1 >= argv.length) throw new Error(`${a} requires a file path argument`);
      fromBmzDb = argv[++i];
    } else if (a === "--out") {
      if (i + 1 >= argv.length) throw new Error("--out requires a file path argument");
      outPath = argv[++i];
    } else if (a === "--emit-lua-from-csv") {
      if (i + 1 >= argv.length) throw new Error("--emit-lua-from-csv requires a file path argument");
      emitLuaFromCsv = argv[++i];
    } else if (a === "--clamp-csv") {
      if (i + 1 >= argv.length) throw new Error("--clamp-csv requires a file path argument");
      clampCsv = argv[++i];
    } else if (a === "--enrich-bmsir-csv") {
      if (i + 1 >= argv.length) throw new Error("--enrich-bmsir-csv requires a file path argument");
      enrichBmsirCsv = argv[++i];
    } else if (a === "--bmsir-header-url") {
      if (i + 1 >= argv.length) throw new Error("--bmsir-header-url requires a URL argument");
      bmsirHeaderUrl = argv[++i];
    } else if (a === "--bmsir-data-url") {
      if (i + 1 >= argv.length) throw new Error("--bmsir-data-url requires a URL argument");
      bmsirDataUrl = argv[++i];
    } else if (a === "--komasan-url") {
      if (i + 1 >= argv.length) throw new Error("--komasan-url requires a URL argument");
      komasanUrl = argv[++i];
    } else if (a === "--komasan-cache") {
      if (i + 1 >= argv.length) throw new Error("--komasan-cache requires a file path argument");
      komasanCache = argv[++i];
    } else if (a === "--walkure-url") {
      if (i + 1 >= argv.length) throw new Error("--walkure-url requires a URL argument");
      walkureUrl = argv[++i];
    } else if (a === "--walkure-cache") {
      if (i + 1 >= argv.length) throw new Error("--walkure-cache requires a file path argument");
      walkureCache = argv[++i];
    } else if (a === "--also-est-csv") {
      if (i + 1 >= argv.length) throw new Error("--also-est-csv requires a '<source>:<csvPath>' argument");
      const spec = String(argv[++i]);
      const colon = spec.indexOf(":");
      if (colon <= 0 || colon >= spec.length - 1) {
        throw new Error(`Invalid --also-est-csv '${spec}' (expected '<walkure|komasan|keiz>:<csvPath>')`);
      }
      const src = spec.slice(0, colon).trim().toLowerCase();
      const dest = spec.slice(colon + 1).trim();
      if ((src !== "komasan" && src !== "walkure" && src !== "keiz") || !dest) {
        throw new Error(`Invalid --also-est-csv '${spec}' (source must be walkure, komasan, or keiz)`);
      }
      alsoEstCsvs.push({ source: src, outPath: dest });
    } else if (a === "--progress-file") {
      if (i + 1 >= argv.length) throw new Error("--progress-file requires a file path argument");
      progressFile = argv[++i];
    } else if (a === "--log-file") {
      if (i + 1 >= argv.length) throw new Error("--log-file requires a file path argument");
      logFile = argv[++i];
    } else if (a === "--no-pack-cache") {
      usePackCache = false;
    } else if (a === "--no-everything") {
      useEverything = false;
    } else {
      targets.push(a);
    }
  }

  if (!outPath && !emitLuaFromCsv && !clampCsv && !enrichBmsirCsv) showTable = true;
  return {
    help: false,
    targets,
    showTable,
    showRaw,
    fromBmzDb,
    outPath,
    merge,
    updateMerge,
    emitLuaFromCsv,
    clampCsv,
    enrichBmsirCsv,
    estSource,
    noBmsir,
    refreshBmsir,
    bmsirHeaderUrl,
    bmsirDataUrl,
    komasanUrl,
    komasanCache,
    walkureUrl,
    walkureCache,
    alsoEstCsvs,
    progressFile,
    logFile,
    workers,
    usePackCache,
    useEverything,
  };
}

function safeReplaceFile(tmpPath, destPath) {
  try {
    fs.renameSync(tmpPath, destPath);
  } catch {
    fs.copyFileSync(tmpPath, destPath);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

function writeAtomicText(destPath, content) {
  const resolved = path.resolve(destPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, content, "utf8");
  safeReplaceFile(tmpPath, resolved);
}

function createLogger(logFile) {
  const resolved = logFile ? path.resolve(logFile) : null;
  activeLogFile = resolved;
  if (resolved) {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, "", "utf8");
  }
  const write = (level, msg) => {
    const line = `[${level}] ${msg}`;
    console.error(line);
    if (resolved) {
      try {
        fs.appendFileSync(resolved, line + "\n", "utf8");
      } catch {
        // ignore log write failure
      }
    }
  };
  activeLogger = {
    info: (msg) => write("INFO", msg),
    warn: (msg) => write("WARN", msg),
    error: (msg) => write("ERROR", msg),
  };
  return activeLogger;
}

function createProgressReporter(progressFile) {
  const resolved = progressFile ? path.resolve(progressFile) : null;
  let lastWriteMs = 0;

  return function report(state, force = false) {
    if (!resolved) return;
    const now = Date.now();
    if (!force && now - lastWriteMs < 250) return;
    lastWriteMs = now;
    try {
      const payload = {
        phase: state.phase,
        done: state.done || 0,
        total: state.total || 0,
        analyzed: state.analyzed || 0,
        updated: state.updated || 0,
        skipped: state.skipped || 0,
        errors: state.errors || 0,
        totalOutputRows: state.totalOutputRows || 0,
        currentFile: state.currentFile || "",
        updatedAt: new Date(now).toISOString(),
      };
      writeAtomicText(resolved, JSON.stringify(payload));
    } catch {
      // ignore transient progress write issues
    }
  };
}

function normalizeVirtualPathKey(p) {
  return String(p || "").replace(/\\/g, "/").toLowerCase();
}

function normalizeFsPathKey(p) {
  return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

async function scanDirectoryRootDfs(
  rootDir,
  concurrency,
  outFiles,
  archiveFiles,
  onProgress,
  logger,
  skipDirsSet = null,
  stats = null
) {
  const rootNorm = skipDirsSet ? normalizeFsPathKey(rootDir) : null;
  const stack = [rootDir];
  let active = 0;
  await new Promise((resolve) => {
    const pump = () => {
      while (active < concurrency && stack.length > 0) {
        const dir = stack.pop();
        if (skipDirsSet) {
          const dirNorm = normalizeFsPathKey(dir);
          if (dirNorm !== rootNorm && skipDirsSet.has(dirNorm)) {
            if (stats) stats.dirsSkipped++;
            continue;
          }
        }
        if (stats) stats.dirsScanned++;
        active++;
        fs.promises
          .readdir(dir, { withFileTypes: true })
          .then((entries) => {
            const subDirs = [];
            for (let i = 0; i < entries.length; i++) {
              const ent = entries[i];
              if (ent.isDirectory()) {
                subDirs.push(path.join(dir, ent.name));
              } else if (ent.isFile()) {
                const n = ent.name;
                const dot = n.lastIndexOf(".");
                if (dot >= 0) {
                  const ext = n.slice(dot).toLowerCase();
                  if (BMS_EXTS.has(ext)) {
                    const full = path.join(dir, n);
                    outFiles.push(full);
                    if (onProgress && outFiles.length % 200 === 0) {
                      onProgress(outFiles.length, full);
                    }
                  } else if (ARCHIVE_EXTS.has(ext)) {
                    archiveFiles.push(path.join(dir, n));
                  }
                }
              }
            }
            for (let i = subDirs.length - 1; i >= 0; i--) {
              stack.push(subDirs[i]);
            }
          })
          .catch((err) => {
            if (logger) logger.warn(`Failed to scan directory ${dir}: ${err.message}`);
          })
          .finally(() => {
            active--;
            if (active === 0 && stack.length === 0) {
              resolve();
            } else {
              pump();
            }
          });
      }
      if (active === 0 && stack.length === 0) {
        resolve();
      }
    };
    pump();
  });
}

async function collectBmsFilesParallel(targets, onProgress, logger, concurrency = 6, options = null) {
  const targetDirs = [];
  const baseDirs = [];
  const outFiles = [];
  const archiveFiles = [];
  const archiveMtimeMap = new Map();
  const skipDirsSet = options && options.skipDirsSet ? options.skipDirsSet : null;
  const skipArchivesSet = options && options.skipArchivesSet ? options.skipArchivesSet : null;
  const stats = {
    dirsScanned: 0,
    dirsSkipped: 0,
    archivesSkipped: 0,
    everythingUsed: false,
    everythingFiles: 0,
    everythingRoots: 0,
    everythingMs: 0,
    everythingInstance: "",
  };
  const useEverything = !(options && options.useEverything === false);

  for (let i = 0; i < targets.length; i++) {
    const resolved = path.resolve(targets[i]);
    let stat;
    try {
      stat = await fs.promises.stat(resolved);
    } catch {
      if (logger) logger.warn(`Path not found: ${resolved}`);
      continue;
    }
    if (stat.isFile()) {
      const ext = path.extname(resolved).toLowerCase();
      if (BMS_EXTS.has(ext)) {
        outFiles.push(resolved);
        if (onProgress && outFiles.length % 200 === 0) onProgress(outFiles.length, resolved);
      } else if (ARCHIVE_EXTS.has(ext)) {
        archiveFiles.push(resolved);
      }
    } else if (stat.isDirectory()) {
      baseDirs.push(resolved);
      targetDirs.push(resolved);
    }
  }

  let dirsToScan = targetDirs;
  if (targetDirs.length > 0 && useEverything) {
    const extList = [];
    for (const e of BMS_EXTS) extList.push(e);
    for (const e of ARCHIVE_EXTS) extList.push(e);
    const ev = await queryEverythingFiles(targetDirs, { exts: extList, logger });
    if (ev && ev.available && ev.coveredRoots.length > 0) {
      stats.everythingUsed = true;
      stats.everythingFiles = ev.files.length;
      stats.everythingRoots = ev.coveredRoots.length;
      stats.everythingMs = ev.totalMs;
      stats.everythingInstance = ev.instance;
      for (let i = 0; i < ev.files.length; i++) {
        const full = ev.files[i];
        const dot = full.lastIndexOf(".");
        if (dot >= 0) {
          const ext = full.slice(dot).toLowerCase();
          if (BMS_EXTS.has(ext)) {
            outFiles.push(full);
            if (onProgress && outFiles.length % 200 === 0) {
              onProgress(outFiles.length, full);
            }
          } else if (ARCHIVE_EXTS.has(ext)) {
            archiveFiles.push(full);
          }
        }
      }
      if (logger) {
        const fbNote =
          ev.uncoveredRoots.length > 0
            ? `, fallback scan for ${ev.uncoveredRoots.length} unindexed root(s)`
            : "";
        logger.info(
          `Everything IPC scan (${ev.instance}): ${ev.files.length} files across ${ev.coveredRoots.length}/${targetDirs.length} root(s) in ${ev.totalMs}ms (ipc ${ev.queryMs}ms)${fbNote}`
        );
      }
      dirsToScan = ev.uncoveredRoots;
    }
  }

  // Scan each remaining root sequentially using DFS to minimize HDD head seek contention
  for (let i = 0; i < dirsToScan.length; i++) {
    await scanDirectoryRootDfs(
      dirsToScan[i],
      concurrency,
      outFiles,
      archiveFiles,
      onProgress,
      logger,
      skipDirsSet,
      stats
    );
  }

  let filteredArchiveFiles = archiveFiles;
  if (skipArchivesSet && archiveFiles.length > 0) {
    filteredArchiveFiles = [];
    for (let i = 0; i < archiveFiles.length; i++) {
      const arc = archiveFiles[i];
      if (skipArchivesSet.has(normalizeFsPathKey(arc))) {
        stats.archivesSkipped++;
      } else {
        filteredArchiveFiles.push(arc);
      }
    }
  }

  if (
    filteredArchiveFiles.length > 0 &&
    (findSevenZip() || filteredArchiveFiles.some((f) => f.toLowerCase().endsWith(".zip")))
  ) {
    const arcBatch = await listArchiveBmsEntriesBatch(filteredArchiveFiles, BMS_EXTS, {
      onProgress: (added, sample) => {
        if (onProgress && added > 0) {
          onProgress(outFiles.length + added, sample);
        }
      },
    });
    for (let j = 0; j < arcBatch.entries.length; j++) {
      const ent = arcBatch.entries[j];
      outFiles.push(ent.virtualPath);
      archiveMtimeMap.set(normalizeVirtualPathKey(ent.virtualPath), ent.archiveMtimeMs);
      if (onProgress && outFiles.length % 200 === 0) {
        onProgress(outFiles.length, ent.virtualPath);
      }
    }
  }

  if (outFiles.length > 1) outFiles.sort();
  return { files: outFiles, baseDirs, archiveMtimeMap, stats };
}

async function readChartBufferGuarded(actualPath) {
  let fh = null;
  try {
    fh = await fs.promises.open(actualPath, "r");
    const st = await fh.stat();
    if (st.isDirectory()) {
      const err = new Error("EISDIR");
      err.code = "EISDIR";
      throw err;
    }
    if (st.size > MAX_BMS_FILE_BYTES) {
      const mb = (st.size / (1024 * 1024)).toFixed(1);
      const err = new Error(
        `Chart file exceeds safety limit (${mb} MB > ${MAX_BMS_FILE_BYTES / (1024 * 1024)} MB)`
      );
      err.isOversized = true;
      throw err;
    }
    const ab = new ArrayBuffer(st.size);
    const buf = Buffer.from(ab);
    let offset = 0;
    while (offset < st.size) {
      const { bytesRead } = await fh.read(buf, offset, st.size - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return { ab, byteOffset: 0, byteLength: offset };
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {
        // ignore close error
      }
    }
  }
}

async function analyzeOneTaskSafely(task, existingMd5Set) {
  const actualPath = task.readPath || task.filePath;
  try {
    const { ab, byteOffset, byteLength } = await readChartBufferGuarded(actualPath);
    const buf = Buffer.from(ab, byteOffset, byteLength);
    const md5 = crypto.createHash("md5").update(buf).digest("hex");
    if (existingMd5Set && existingMd5Set.has(md5)) {
      return { idx: task.idx, status: "skip_existing", md5 };
    }
    const parsed = parseBms(buf, md5);
    const { raw, scores } = analyzeChart(parsed);
    return {
      idx: task.idx,
      status: "ok",
      md5: parsed.md5,
      rec: buildRecordFromAnalyzed(task.filePath, parsed, raw, scores),
    };
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "EISDIR") && (task.preMd5 || task.readPath)) {
      return { idx: task.idx, status: "skip_missing" };
    }
    return {
      idx: task.idx,
      status: "error",
      filePath: task.filePath,
      error: err && err.message ? err.message : String(err),
    };
  }
}

async function runWorkerPool(
  tasks,
  workerCount,
  skipExistingMd5,
  existingMd5List,
  onBatchDone,
  packCache = null,
  logger = null
) {
  const BATCH_SIZE = 64;
  const IO_CONCURRENCY = 8;
  const MAX_READY_BYTES = 48 * 1024 * 1024;
  const numWorkers = Math.min(workerCount, Math.max(1, Math.ceil(tasks.length / BATCH_SIZE)));
  const maxReady = Math.min(BATCH_SIZE * numWorkers * 2, 384);
  const workerPath = path.join(__dirname, "worker.js");
  const resultsByIdx = new Map();

  if (tasks.length === 0) return resultsByIdx;

  // Partition into pack-cache hits (sorted by pack offset for sequential SSD reads) and disk reads
  const orderedTasks = [];
  if (packCache) {
    const cachedTasks = [];
    const diskTasks = [];
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      if (t.preMd5 && packCache.has(t.preMd5)) {
        cachedTasks.push(t);
      } else {
        diskTasks.push(t);
      }
    }
    if (cachedTasks.length > 1) {
      cachedTasks.sort((a, b) => packCache.getMeta(a.preMd5).offset - packCache.getMeta(b.preMd5).offset);
    }
    for (let i = 0; i < cachedTasks.length; i++) orderedTasks.push(cachedTasks[i]);
    for (let i = 0; i < diskTasks.length; i++) orderedTasks.push(diskTasks[i]);
  } else {
    for (let i = 0; i < tasks.length; i++) orderedTasks.push(tasks[i]);
  }

  let cacheHitCount = 0;
  let pendingPackFlushes = 0;
  const existingMd5Set = skipExistingMd5 && existingMd5List ? new Set(existingMd5List) : null;

  await new Promise((resolve, reject) => {
    let settled = false;
    let nextRead = 0;
    let activeReads = 0;
    let readyBytes = 0;
    let finishedCount = 0;
    let crashCount = 0;
    let recoveringCount = 0;
    const readyQueue = [];
    const idleWorkers = [];
    const activeWorkers = new Set();
    const inFlightByWorker = new Map();

    const cleanupAll = async () => {
      const list = Array.from(activeWorkers);
      activeWorkers.clear();
      idleWorkers.length = 0;
      inFlightByWorker.clear();
      await Promise.allSettled(list.map((w) => w.terminate().catch(() => {})));
      if (packCache) packCache.closeRead();
    };

    const failPool = (err) => {
      if (settled) return;
      settled = true;
      cleanupAll().finally(() => reject(err));
    };

    const checkDone = () => {
      if (!settled && finishedCount >= orderedTasks.length && recoveringCount === 0) {
        settled = true;
        cleanupAll().finally(() => resolve());
      }
    };

    const tryDispatch = () => {
      if (settled) return;
      const readingDone = nextRead >= orderedTasks.length && activeReads === 0;
      while (idleWorkers.length > 0 && readyQueue.length > 0) {
        if (!readingDone && readyQueue.length < BATCH_SIZE && readyBytes < MAX_READY_BYTES) break;
        const w = idleWorkers.pop();
        if (!activeWorkers.has(w)) continue;
        const batch = readyQueue.splice(0, BATCH_SIZE);
        const batchMeta = new Array(batch.length);
        const transfers = [];
        const seenAb = new Set();
        for (let i = 0; i < batch.length; i++) {
          const item = batch[i];
          readyBytes -= item.byteLength || 0;
          if (readyBytes < 0) readyBytes = 0;
          batchMeta[i] = {
            idx: item.idx,
            filePath: item.filePath,
            readPath: item.readPath,
            preMd5: item.preMd5,
          };
          const ab = item.ab;
          if (ab && !seenAb.has(ab)) {
            seenAb.add(ab);
            transfers.push(ab);
          }
        }
        inFlightByWorker.set(w, batchMeta);
        try {
          w.postMessage(batch, transfers);
        } catch (postErr) {
          inFlightByWorker.delete(w);
          handleWorkerFailure(w, postErr);
        }
      }
    };

    const recoverBatch = async (batchMeta, reason) => {
      recoveringCount++;
      try {
        for (let i = 0; i < batchMeta.length; i++) {
          if (settled) return;
          const r = await analyzeOneTaskSafely(batchMeta[i], existingMd5Set);
          if (r.status === "error" && logger) {
            logger.warn(`Recovered worker crash (${reason}) -> failed chart ${r.filePath}: ${r.error}`);
          }
          resultsByIdx.set(r.idx, r);
          finishedCount++;
          if (onBatchDone) onBatchDone([r]);
        }
      } finally {
        recoveringCount--;
        if (!settled) {
          tryDispatch();
          pumpRead();
          checkDone();
        }
      }
    };

    const spawnWorker = () => {
      const w = new Worker(workerPath, {
        workerData: {
          skipExistingMd5,
          existingMd5List,
          wantPackCompress: Boolean(packCache),
        },
        resourceLimits: {
          maxOldGenerationSizeMb: WORKER_MAX_OLD_GEN_MB,
        },
      });
      activeWorkers.add(w);
      idleWorkers.push(w);

      w.on("message", (resList) => {
        if (settled) return;
        inFlightByWorker.delete(w);
        for (let j = 0; j < resList.length; j++) {
          const r = resList[j];
          if (packCache && r.compAb && r.compLen > 0 && r.md5) {
            packCache.queueAppendCompressed(r.md5, Buffer.from(r.compAb, 0, r.compLen));
            r.compAb = null;
            pendingPackFlushes++;
          }
          resultsByIdx.set(r.idx, r);
        }
        if (
          packCache &&
          (pendingPackFlushes >= 1000 || packCache.pendingAppendBytes >= 16 * 1024 * 1024)
        ) {
          packCache.flushAppends();
          pendingPackFlushes = 0;
        }
        finishedCount += resList.length;
        if (onBatchDone) onBatchDone(resList);
        if (activeWorkers.has(w)) idleWorkers.push(w);
        tryDispatch();
        pumpRead();
        checkDone();
      });

      w.on("error", (err) => {
        handleWorkerFailure(w, err);
      });

      w.on("exit", (code) => {
        if (code !== 0) {
          handleWorkerFailure(w, new Error(`Worker exited unexpectedly with code ${code}`));
        }
      });

      return w;
    };

    const handleWorkerFailure = (w, err) => {
      if (settled || !activeWorkers.has(w)) return;
      activeWorkers.delete(w);
      const idleIdx = idleWorkers.indexOf(w);
      if (idleIdx >= 0) idleWorkers.splice(idleIdx, 1);
      const batchMeta = inFlightByWorker.get(w) || [];
      inFlightByWorker.delete(w);
      w.terminate().catch(() => {});

      crashCount++;
      const reason = err && err.message ? err.message : String(err);
      if (crashCount > MAX_WORKER_CRASHES) {
        failPool(new Error(`Workers crashed too many times (${crashCount}): ${reason}`));
        return;
      }
      if (logger) {
        logger.warn(
          `Worker failure #${crashCount}/${MAX_WORKER_CRASHES} (${reason}); isolating ${batchMeta.length} chart(s) and continuing.`
        );
      }
      if (finishedCount < orderedTasks.length && activeWorkers.size < numWorkers) {
        try {
          spawnWorker();
        } catch (spawnErr) {
          failPool(spawnErr);
          return;
        }
      }
      if (batchMeta.length > 0) {
        recoverBatch(batchMeta, reason);
      } else {
        tryDispatch();
        pumpRead();
        checkDone();
      }
    };

    const pumpRead = () => {
      if (settled) return;
      // Fast synchronous sequential reads from local SSD pack cache first
      while (
        nextRead < orderedTasks.length &&
        readyQueue.length + activeReads < maxReady &&
        (readyQueue.length === 0 || readyBytes < MAX_READY_BYTES) &&
        packCache &&
        orderedTasks[nextRead].preMd5 &&
        packCache.has(orderedTasks[nextRead].preMd5)
      ) {
        const task = orderedTasks[nextRead++];
        const chunk = packCache.readCompressedAb(task.preMd5);
        if (chunk) {
          cacheHitCount++;
          readyBytes += chunk.byteLength;
          readyQueue.push({
            idx: task.idx,
            filePath: task.filePath,
            readPath: task.readPath,
            preMd5: task.preMd5,
            ab: chunk.ab,
            byteOffset: 0,
            byteLength: chunk.byteLength,
            compressed: true,
            alreadyPacked: true,
          });
          if ((readyQueue.length >= BATCH_SIZE || readyBytes >= MAX_READY_BYTES) && idleWorkers.length > 0) {
            tryDispatch();
          }
        } else {
          // Rare fallback: push back as uncached disk read
          nextRead--;
          break;
        }
      }

      while (
        activeReads < IO_CONCURRENCY &&
        nextRead < orderedTasks.length &&
        readyQueue.length + activeReads < maxReady &&
        (readyQueue.length === 0 || readyBytes < MAX_READY_BYTES)
      ) {
        const task = orderedTasks[nextRead++];
        const actualPath = task.readPath || task.filePath;
        const alreadyPacked = Boolean(packCache && task.preMd5 && packCache.has(task.preMd5));
        activeReads++;
        readChartBufferGuarded(actualPath)
          .then(({ ab, byteOffset, byteLength }) => {
            if (settled) return;
            readyBytes += byteLength;
            readyQueue.push({
              idx: task.idx,
              filePath: task.filePath,
              readPath: task.readPath,
              preMd5: task.preMd5,
              ab,
              byteOffset,
              byteLength,
              compressed: false,
              alreadyPacked,
            });
          })
          .catch((err) => {
            if (settled) return;
            let r;
            if (err && (err.code === "ENOENT" || err.code === "EISDIR") && (task.preMd5 || task.readPath)) {
              r = { idx: task.idx, status: "skip_missing" };
            } else {
              r = {
                idx: task.idx,
                status: "error",
                filePath: task.filePath,
                error: err && err.message ? err.message : String(err),
              };
            }
            resultsByIdx.set(r.idx, r);
            finishedCount++;
            if (onBatchDone) onBatchDone([r]);
          })
          .finally(() => {
            activeReads--;
            if (settled) return;
            tryDispatch();
            pumpRead();
            checkDone();
          });
      }
      tryDispatch();
      checkDone();
    };

    for (let i = 0; i < numWorkers; i++) {
      spawnWorker();
    }

    pumpRead();
  });

  if (packCache) {
    packCache.flushAppends();
  }
  resultsByIdx._cacheHitCount = cacheHitCount;
  return resultsByIdx;
}

function csvEscape(val) {
  const s = val === null || val === undefined ? "" : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * RFC4180 compliant full-text CSV parser (handles quoted commas/newlines and escaped quotes).
 * @param {string} text
 * @returns {string[][]}
 */
function parseCsvText(text) {
  const len = text.length;
  let pos = len > 0 && text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const rows = [];
  let row = [];

  while (pos < len) {
    const ch = text.charCodeAt(pos);
    if (ch === 34) { // '"'
      pos++;
      let start = pos;
      let val = "";
      while (pos < len) {
        const q = text.indexOf('"', pos);
        if (q < 0) {
          val += text.slice(start);
          pos = len;
          break;
        }
        if (q + 1 < len && text.charCodeAt(q + 1) === 34) {
          val += text.slice(start, q) + '"';
          pos = q + 2;
          start = pos;
        } else {
          val += text.slice(start, q);
          pos = q + 1;
          break;
        }
      }
      row.push(val);
      if (pos < len) {
        const sep = text.charCodeAt(pos);
        if (sep === 44) {
          pos++;
          if (pos === len) row.push("");
        } else if (sep === 13) {
          pos += text.charCodeAt(pos + 1) === 10 ? 2 : 1;
          if (row.length > 1 || row[0] !== "") rows.push(row);
          row = [];
        } else if (sep === 10) {
          pos++;
          if (row.length > 1 || row[0] !== "") rows.push(row);
          row = [];
        }
      }
    } else {
      let end = pos;
      while (end < len) {
        const c = text.charCodeAt(end);
        if (c === 44 || c === 10 || c === 13) break;
        end++;
      }
      row.push(text.slice(pos, end));
      pos = end;
      if (pos < len) {
        const sep = text.charCodeAt(pos);
        if (sep === 44) {
          pos++;
          if (pos === len) row.push("");
        } else {
          if (sep === 13) pos += text.charCodeAt(pos + 1) === 10 ? 2 : 1;
          else pos++;
          if (row.length > 1 || row[0] !== "") rows.push(row);
          row = [];
        }
      }
    }
  }
  if (row.length > 0 && (row.length > 1 || row[0] !== "")) {
    rows.push(row);
  }
  return rows;
}

function loadExistingCsv(csvPath, logger) {
  const resolved = path.resolve(csvPath);
  const existingRows = [];
  const md5Map = new Map();
  const md5IndicesMap = new Map();
  const filePathToMd5Map = new Map();
  let csvMtimeMs = 0;
  let hasMissingHeaderCols = false;
  if (!fs.existsSync(resolved)) {
    return { existingRows, md5Map, md5IndicesMap, filePathToMd5Map, csvMtimeMs, hasMissingHeaderCols };
  }

  try {
    csvMtimeMs = fs.statSync(resolved).mtimeMs;
    const txt = fs.readFileSync(resolved, "utf8");
    const parsedRows = parseCsvText(txt);
    if (parsedRows.length === 0) {
      return { existingRows, md5Map, md5IndicesMap, filePathToMd5Map, csvMtimeMs: 0, hasMissingHeaderCols: false };
    }

    const header = parsedRows[0];
    const idxByName = {};
    for (let i = 0; i < header.length; i++) {
      idxByName[header[i].trim()] = i;
    }

    // Verify essential columns exist
    const required = ["md5", "notes", "peak", "chord", "ln", "scratch", "gimmick", "jack", "delay"];
    for (const req of required) {
      if (idxByName[req] === undefined) {
        logger.warn(`Existing CSV missing required column '${req}', ignoring merge base.`);
        return { existingRows: [], md5Map: new Map(), md5IndicesMap: new Map(), filePathToMd5Map: new Map(), csvMtimeMs: 0, hasMissingHeaderCols: false };
      }
    }
    for (const col of CSV_HEADER) {
      if (idxByName[col] === undefined) {
        hasMissingHeaderCols = true;
        break;
      }
    }

    for (let r = 1; r < parsedRows.length; r++) {
      const cells = parsedRows[r];
      if (cells.length < required.length) continue;
      const rec = {};
      for (const col of CSV_HEADER) {
        const idx = idxByName[col];
        rec[col] = idx !== undefined && idx < cells.length ? cells[idx] : "";
      }
      const md5 = (rec.md5 || "").toLowerCase();
      rec.md5 = md5;
      const rowIdx = existingRows.length;
      existingRows.push(rec);
      if (md5) {
        if (!md5Map.has(md5)) {
          md5Map.set(md5, rec);
        }
        let idxs = md5IndicesMap.get(md5);
        if (!idxs) {
          idxs = [];
          md5IndicesMap.set(md5, idxs);
        }
        idxs.push(rowIdx);
        if (rec.file_path) {
          const normFp = normalizeVirtualPathKey(rec.file_path);
          if (normFp && !filePathToMd5Map.has(normFp)) {
            filePathToMd5Map.set(normFp, md5);
          }
        }
      }
    }
    logger.info(`Loaded ${existingRows.length} existing rows (${md5Map.size} unique MD5) for merge.`);
  } catch (err) {
    logger.warn(`Failed to read existing CSV (${resolved}): ${err.message}`);
    return { existingRows: [], md5Map: new Map(), md5IndicesMap: new Map(), filePathToMd5Map: new Map(), csvMtimeMs: 0, hasMissingHeaderCols: false };
  }

  return { existingRows, md5Map, md5IndicesMap, filePathToMd5Map, csvMtimeMs, hasMissingHeaderCols };
}

function padDisplay(str, width) {
  const s = String(str);
  let len = 0;
  for (const ch of s) {
    len += ch.charCodeAt(0) > 0x7f ? 2 : 1;
  }
  return s + " ".repeat(Math.max(0, width - len));
}

function formatTable(records, baseDirs, showRaw) {
  const shortLabel = (filePath) => {
    for (const b of baseDirs) {
      const rel = path.relative(b, filePath);
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        return rel.replace(/\\/g, "/");
      }
    }
    return path.basename(filePath);
  };

  const lines = [];
  const headerAxes = AXES.map((a) => a.label.padStart(8)).join(" ");
  lines.push(`${padDisplay("FILE", 24)} | ${headerAxes} | NOTES  DUR | TITLE`);
  lines.push("-".repeat(120));

  for (const r of records) {
    const name = padDisplay(shortLabel(r.file_path || ""), 24);
    const cols = AXES.map(({ key }) => String(r[key]).padStart(8)).join(" ");
    const durNum = parseFloat(r.duration_sec) || 0;
    const meta = `${String(r.notes_count).padStart(5)} ${durNum.toFixed(0).padStart(4)}s`;
    lines.push(`${name} | ${cols} | ${meta} | ${r.title}`);
    if (showRaw) {
      const rawCols = AXES.map(({ key }) => (parseFloat(r["raw_" + key]) || 0).toFixed(2).padStart(8)).join(" ");
      lines.push(`${padDisplay("  (raw)", 24)} | ${rawCols} |`);
    }
  }
  return lines.join("\n");
}

function luaEscapeString(str) {
  const s = str === null || str === undefined ? "" : String(str);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 0x5c) out += "\\\\";
    else if (code === 0x22) out += '\\"';
    else if (code === 0x0a) out += "\\n";
    else if (code === 0x0d) out += "\\r";
    else if (code === 0x09) out += "\\t";
    else if (code < 0x20) out += "\\" + String(code).padStart(3, "0");
    else out += s[i];
  }
  return out;
}

const AXIS_KEY_SET = new Set(AXES.map((a) => a.key));

function clampScore(v) {
  const n = Math.round(Number(v) || 0);
  if (n < 0) return 0;
  if (n > CONFIG.maxScore) return CONFIG.maxScore;
  return n;
}

function resolveLuaDbPath(csvOutPath) {
  const resolved = path.resolve(csvOutPath);
  if (/\.csv$/i.test(resolved)) {
    return resolved.replace(/\.csv$/i, ".lua");
  }
  return resolved + ".lua";
}

const MAX_LUA_SHARD_BYTES = 2 * 1024 * 1024; // 2 MB cap per .lua file (BMZ Player sandbox has ~5 MB file limit)

function buildLuaShardText(headerComment, entryLines) {
  const lines = [
    headerComment,
    "local t = (_G and _G.BMS_RADAR_TARGET_DB) or {}",
    "local skip_hash = (_G and _G.BMS_RADAR_SLIM_DB) == true",
    "local by_sha256 = (not skip_hash) and (t.by_sha256 or {}) or nil",
    "local by_md5 = (not skip_hash) and (t.by_md5 or {}) or nil",
    "local by_title_notes = t.by_title_notes or {}",
    "local by_title = t.by_title or {}",
    "t.by_sha256 = by_sha256",
    "t.by_md5 = by_md5",
    "t.by_title_notes = by_title_notes",
    "t.by_title = by_title",
    "local function add(sha, md5, title, nc, v)",
    "  if not skip_hash then",
    '    if sha ~= "" then by_sha256[sha] = v end',
    '    if md5 ~= "" then by_md5[md5] = v end',
    "  end",
    '  if title ~= "" then',
    '    if nc ~= "" then',
    '      local tk = title .. "\\t" .. nc',
    "      if not by_title_notes[tk] then by_title_notes[tk] = v end",
    "    end",
    "    if not by_title[title] then by_title[title] = v end",
    "  end",
    "end",
  ];

  const CHUNK_SIZE = 500;
  const chunkNames = [];
  for (let start = 0; start < entryLines.length; start += CHUNK_SIZE) {
    const chunkName = `c${chunkNames.length + 1}`;
    chunkNames.push(chunkName);
    lines.push(`local function ${chunkName}()`);
    const end = Math.min(start + CHUNK_SIZE, entryLines.length);
    for (let i = start; i < end; i++) {
      lines.push(entryLines[i]);
    }
    lines.push("end");
  }

  for (const name of chunkNames) {
    lines.push(`${name}()`);
  }
  lines.push("return t");
  return lines.join("\n") + "\n";
}

function cleanupStaleLuaShards(luaPath, keepCount) {
  const dir = path.dirname(luaPath);
  const base = path.basename(luaPath, ".lua");
  const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_p(\\d+)\\.lua$`, "i");
  try {
    const files = fs.readdirSync(dir);
    for (const f of files) {
      const m = f.match(re);
      if (m) {
        const idx = parseInt(m[1], 10);
        if (idx > keepCount) {
          try {
            fs.unlinkSync(path.join(dir, f));
          } catch {}
        }
      }
    }
  } catch {}
}

function writeShardedLuaDb(luaPath, headerComment, entryLines) {
  const shards = [];
  let cur = [];
  let curBytes = 2048; // header/footer overhead allowance
  for (let i = 0; i < entryLines.length; i++) {
    const line = entryLines[i];
    const lineBytes = Buffer.byteLength(line, "utf8") + 1;
    if (cur.length > 0 && curBytes + lineBytes > MAX_LUA_SHARD_BYTES) {
      shards.push(cur);
      cur = [];
      curBytes = 2048;
    }
    cur.push(line);
    curBytes += lineBytes;
  }
  if (cur.length > 0 || shards.length === 0) {
    shards.push(cur);
  }

  if (shards.length === 1) {
    writeAtomicText(luaPath, buildLuaShardText(headerComment, shards[0]));
    cleanupStaleLuaShards(luaPath, 0);
    return { luaPath, shardCount: 1 };
  }

  const dir = path.dirname(luaPath);
  const base = path.basename(luaPath, ".lua");
  const partNames = [];
  for (let i = 0; i < shards.length; i++) {
    const partName = `${base}_p${i + 1}.lua`;
    partNames.push(partName);
    writeAtomicText(
      path.join(dir, partName),
      buildLuaShardText(`${headerComment} (part ${i + 1}/${shards.length})`, shards[i])
    );
  }
  cleanupStaleLuaShards(luaPath, shards.length);

  const manifestLines = [
    `${headerComment} (sharded manifest: ${shards.length} parts)`,
    "return {",
    "  sharded = true,",
    "  parts = {",
  ];
  for (const pn of partNames) {
    manifestLines.push(`    "${luaEscapeString(pn)}",`);
  }
  manifestLines.push("  },");
  manifestLines.push("}");
  writeAtomicText(luaPath, manifestLines.join("\n") + "\n");
  return { luaPath, shardCount: shards.length };
}

function createShardedLuaWriter(luaPath, headerComment) {
  const dir = path.dirname(luaPath);
  const base = path.basename(luaPath, ".lua");
  let cur = [];
  let curBytes = 2048;
  let totalEntries = 0;
  const partNames = [];

  const flushPart = (isFinal) => {
    if (isFinal && partNames.length === 0) {
      writeAtomicText(luaPath, buildLuaShardText(headerComment, cur));
      cleanupStaleLuaShards(luaPath, 0);
      cur = [];
      return { luaPath, shardCount: 1, count: totalEntries };
    }
    if (cur.length === 0) return null;
    const partIdx = partNames.length + 1;
    const partName = `${base}_p${partIdx}.lua`;
    partNames.push(partName);
    writeAtomicText(
      path.join(dir, partName),
      buildLuaShardText(`${headerComment} (part ${partIdx})`, cur)
    );
    cur = [];
    curBytes = 2048;
    return null;
  };

  return {
    addLine(line) {
      const lineBytes = Buffer.byteLength(line, "utf8") + 1;
      if (cur.length > 0 && curBytes + lineBytes > MAX_LUA_SHARD_BYTES) {
        flushPart(false);
      }
      cur.push(line);
      curBytes += lineBytes;
      totalEntries++;
    },
    finish() {
      const single = flushPart(true);
      if (single) return single;
      cleanupStaleLuaShards(luaPath, partNames.length);
      const manifestLines = [
        `${headerComment} (sharded manifest: ${partNames.length} parts)`,
        "return {",
        "  sharded = true,",
        "  parts = {",
      ];
      for (const pn of partNames) {
        manifestLines.push(`    "${luaEscapeString(pn)}",`);
      }
      manifestLines.push("  },");
      manifestLines.push("}");
      writeAtomicText(luaPath, manifestLines.join("\n") + "\n");
      return { luaPath, shardCount: partNames.length, count: totalEntries };
    },
  };
}

function writeLuaDbSafe(records, csvOutPath) {
  const luaPath = resolveLuaDbPath(csvOutPath);
  const writer = createShardedLuaWriter(luaPath, "-- Auto-generated by bms-radar cli.js");
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const sha = luaEscapeString((r.sha256 || "").toLowerCase());
    const md5 = luaEscapeString((r.md5 || "").toLowerCase());
    const title = luaEscapeString(r.title || "");
    const ncNum = parseInt(r.notes_count, 10);
    const nc = Number.isFinite(ncNum) && ncNum >= 0 ? String(ncNum) : "";
    const scores = [
      clampScore(r.notes),
      clampScore(r.peak),
      clampScore(r.chord),
      clampScore(r.ln),
      clampScore(r.scratch),
      clampScore(r.gimmick),
      clampScore(r.jack),
      clampScore(r.delay),
      clampScore(r.axis),
      clampScore(r.gachi),
    ];
    writer.addLine(`  add("${sha}","${md5}","${title}","${nc}",{${scores.join(",")}})`);
  }
  writer.finish();
  return luaPath;
}

function writeEstLuaDbSafe(records, csvOutPath) {
  const luaPath = resolveLuaDbPath(csvOutPath);
  const writer = createShardedLuaWriter(luaPath, "-- Auto-generated estimate DB by bms-radar cli.js");
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const est = String(r.bmsir_est_level == null ? "" : r.bmsir_est_level).trim();
    const estEasy = String(r.est_easy == null ? "" : r.est_easy).trim();
    const estHard = String(r.est_hard == null ? "" : r.est_hard).trim();
    if (est === "" && estEasy === "" && estHard === "") continue;
    const sha = luaEscapeString((r.sha256 || "").toLowerCase());
    const md5 = luaEscapeString((r.md5 || "").toLowerCase());
    const title = luaEscapeString(r.title || "");
    const ncNum = parseInt(r.notes_count, 10);
    const nc = Number.isFinite(ncNum) && ncNum >= 0 ? String(ncNum) : "";
    const conf = String(r.bmsir_confidence == null ? "" : r.bmsir_confidence).trim();
    const estEasyConf = String(r.est_easy_conf == null ? "" : r.est_easy_conf).trim();
    const estHardConf = String(r.est_hard_conf == null ? "" : r.est_hard_conf).trim();
    let vec = `"${luaEscapeString(est)}","${luaEscapeString(conf)}"`;
    if (estEasy !== "" || estHard !== "") {
      vec += `,"${luaEscapeString(estEasy)}","${luaEscapeString(estEasyConf)}","${luaEscapeString(estHard)}","${luaEscapeString(estHardConf)}"`;
    }
    writer.addLine(`  add("${sha}","${md5}","${title}","${nc}",{${vec}})`);
  }
  const res = writer.finish();
  return { luaPath, count: res.count };
}

function writeEstCsvSafe(records, outPath) {
  const resolvedOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  const tmpPath = `${resolvedOut}.${process.pid}.tmp`;
  const CHUNK_ROWS = 4000;
  let chunk = [EST_CSV_HEADER.join(",")];
  let count = 0;
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, "w");
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      const est = String(r.bmsir_est_level == null ? "" : r.bmsir_est_level).trim();
      const estEasy = String(r.est_easy == null ? "" : r.est_easy).trim();
      const estHard = String(r.est_hard == null ? "" : r.est_hard).trim();
      if (est === "" && estEasy === "" && estHard === "") continue;
      count++;
      chunk.push(
        `${r.md5 || ""},${r.sha256 || ""},${csvEscape(r.title)},${r.notes_count ?? ""},` +
        `${csvEscape(est)},${csvEscape(r.bmsir_confidence)},` +
        `${csvEscape(estEasy)},${csvEscape(r.est_easy_conf)},` +
        `${csvEscape(estHard)},${csvEscape(r.est_hard_conf)}`
      );
      if (chunk.length >= CHUNK_ROWS) {
        fs.writeSync(fd, chunk.join("\n") + "\n", null, "utf8");
        chunk = [];
      }
    }
    if (chunk.length > 0) {
      fs.writeSync(fd, chunk.join("\n") + "\n", null, "utf8");
    }
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  safeReplaceFile(tmpPath, resolvedOut);
  return { csvPath: resolvedOut, count };
}

function clearEstimateFields(records) {
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    r.bmsir_est_level = "";
    r.bmsir_level = "";
    r.bmsir_confidence = "";
    r.est_easy = "";
    r.est_easy_conf = "";
    r.est_hard = "";
    r.est_hard_conf = "";
  }
}

function writeCsvSafe(records, outPath) {
  const resolvedOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  const tmpPath = `${resolvedOut}.${process.pid}.tmp`;
  const CHUNK_ROWS = 4000;
  let chunk = [CSV_HEADER.join(",")];
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, "w");
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      chunk.push(
        `${r.md5 || ""},${r.sha256 || ""},${csvEscape(r.title)},${csvEscape(r.level)},` +
        `${r.notes_count ?? ""},${r.duration_sec ?? ""},` +
        `${clampScore(r.notes)},${clampScore(r.peak)},${clampScore(r.chord)},${clampScore(r.ln)},` +
        `${clampScore(r.scratch)},${clampScore(r.gimmick)},${clampScore(r.jack)},${clampScore(r.delay)},` +
        `${clampScore(r.axis)},${clampScore(r.gachi)},` +
        `${r.raw_notes ?? ""},${r.raw_peak ?? ""},${r.raw_chord ?? ""},${r.raw_ln ?? ""},` +
        `${r.raw_scratch ?? ""},${r.raw_gimmick ?? ""},${r.raw_jack ?? ""},${r.raw_delay ?? ""},` +
        `${r.raw_axis ?? ""},${r.raw_gachi ?? ""},` +
        `${csvEscape(r.file_path)}`
      );
      if (chunk.length >= CHUNK_ROWS) {
        fs.writeSync(fd, chunk.join("\n") + "\n", null, "utf8");
        chunk = [];
      }
    }
    if (chunk.length > 0) {
      fs.writeSync(fd, chunk.join("\n") + "\n", null, "utf8");
    }
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  safeReplaceFile(tmpPath, resolvedOut);
  try {
    recordCsvIntegrity(resolvedOut, records.length);
  } catch {
    // non-fatal if integrity file cannot be written
  }
  return resolvedOut;
}

function ensureEstimateFields(records) {
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.bmsir_est_level === undefined) r.bmsir_est_level = "";
    if (r.bmsir_level === undefined) r.bmsir_level = "";
    if (r.bmsir_confidence === undefined) r.bmsir_confidence = "";
    if (r.est_easy === undefined) r.est_easy = "";
    if (r.est_easy_conf === undefined) r.est_easy_conf = "";
    if (r.est_hard === undefined) r.est_hard = "";
    if (r.est_hard_conf === undefined) r.est_hard_conf = "";
  }
  return { matched: 0, changed: 0 };
}

function startEstimateLoad(opts, logger) {
  if (opts.estSource === "none" || opts.noBmsir) return null;
  if (opts.estSource === "komasan") {
    return loadKomasanData({
      sourceUrl: opts.komasanUrl,
      cachePath: opts.komasanCache,
      refresh: opts.refreshBmsir,
      logger,
    }).then((res) => ({ kind: "komasan", res }));
  }
  if (opts.estSource === "walkure") {
    return loadWalkureMap({
      sourceUrl: opts.walkureUrl,
      cachePath: opts.walkureCache,
      refresh: opts.refreshBmsir,
      logger,
    }).then((res) => ({ kind: "walkure", res }));
  }
  if (opts.estSource === "keiz") {
    return checkAndUpdateKeizModel({
      autoUpdate: Boolean(opts.refreshBmsir),
      logger: (msg) => (logger && logger.info ? logger.info(msg) : console.log(msg)),
    }).then((modelInfo) => ({ kind: "keiz", res: { modelInfo } }));
  }
  return null;
}

async function applyEstimateResult(estLoaded, outputRecords, opts, logger) {
  if (!estLoaded) {
    return ensureEstimateFields(outputRecords);
  }
  if (estLoaded.kind === "komasan") {
    return applyKomasanToRecords(outputRecords, estLoaded.res.entries, {
      bmzDbPath: opts.fromBmzDb || null,
      logger,
    });
  }
  if (estLoaded.kind === "walkure") {
    return applyWalkureToRecords(outputRecords, estLoaded.res.map);
  }
  if (estLoaded.kind === "keiz") {
    const inf = await inferMissingKeizRecords(outputRecords, {
      modelInfo: estLoaded.res.modelInfo,
      workers: opts.workers || undefined,
      logger: (msg) => (logger && logger.info ? logger.info(msg) : console.log(msg)),
    });
    return applyKeizToRecords(outputRecords, inf.entries);
  }
  return ensureEstimateFields(outputRecords);
}

function hasEstimateLoadedData(estLoaded) {
  if (!estLoaded) return false;
  if (estLoaded.kind === "komasan") return Boolean(estLoaded.res && estLoaded.res.entries);
  if (estLoaded.kind === "keiz") return Boolean(estLoaded.res && estLoaded.res.modelInfo);
  return Boolean(estLoaded.res && estLoaded.res.map);
}

async function writeAlsoEstCsvs(baseRecords, opts, logger, defaultOutDir) {
  const tasks = [];
  const seenSources = new Set();
  if (opts.alsoEstCsvs && opts.alsoEstCsvs.length > 0) {
    for (const extra of opts.alsoEstCsvs) {
      tasks.push({ source: extra.source, outPath: extra.outPath });
      seenSources.add(extra.source);
    }
  }
  if (opts.estSource && opts.estSource !== "none" && !opts.noBmsir && !seenSources.has(opts.estSource) && defaultOutDir) {
    tasks.push({
      source: opts.estSource,
      outPath: path.join(defaultOutDir, `est_${opts.estSource}.csv`),
    });
    seenSources.add(opts.estSource);
  }
  if (tasks.length === 0) return;

  for (const extra of tasks) {
    const extraOpts = { ...opts, estSource: extra.source, noBmsir: false };
    const estLoaded = await startEstimateLoad(extraOpts, logger);
    if (!hasEstimateLoadedData(estLoaded)) {
      logger.warn(`Could not load ${extra.source} estimate data; skipped writing ${extra.outPath}.`);
      continue;
    }
    clearEstimateFields(baseRecords);
    const { matched } = await applyEstimateResult(estLoaded, baseRecords, extraOpts, logger);
    const destResolved = path.resolve(extra.outPath);
    const csvRes = writeEstCsvSafe(baseRecords, destResolved);
    const luaRes = writeEstLuaDbSafe(baseRecords, csvRes.csvPath);
    logger.info(
      `Wrote ${csvRes.count} estimate rows (${extra.source}) to ${csvRes.csvPath} and ${luaRes.luaPath} (matched: ${matched}/${baseRecords.length}).`
    );
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    printUsage();
    process.exit(1);
  }

  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  if (opts.emitLuaFromCsv || opts.clampCsv) {
    const logger = createLogger(opts.logFile);
    const csvResolved = path.resolve(opts.clampCsv || opts.emitLuaFromCsv);
    if (!fs.existsSync(csvResolved)) {
      logger.error(`CSV file not found: ${csvResolved}`);
      process.exit(1);
    }
    const { existingRows } = loadExistingCsv(csvResolved, logger);
    if (opts.clampCsv) {
      writeCsvSafe(existingRows, csvResolved);
      logger.info(`Clamped 8-axis scores to 0..${CONFIG.maxScore} in ${csvResolved} (${existingRows.length} rows)`);
    }
    const luaOut = writeLuaDbSafe(existingRows, csvResolved);
    logger.info(`Generated Lua DB (${existingRows.length} rows) at ${luaOut}`);
    return;
  }

  if (opts.enrichBmsirCsv) {
    const logger = createLogger(opts.logFile);
    const csvResolved = path.resolve(opts.enrichBmsirCsv);
    if (!fs.existsSync(csvResolved)) {
      logger.error(`CSV file not found: ${csvResolved}`);
      process.exit(1);
    }
    const { existingRows } = loadExistingCsv(csvResolved, logger);
    const hasAlso = opts.alsoEstCsvs && opts.alsoEstCsvs.length > 0;
    if ((opts.estSource === "none" || opts.noBmsir) && !hasAlso) {
      logger.error("Estimate source is set to 'none'; no estimate files written.");
      process.exit(1);
    }
    const baseDir = opts.outPath ? path.dirname(path.resolve(opts.outPath)) : path.dirname(csvResolved);
    await writeAlsoEstCsvs(existingRows, opts, logger, baseDir);
    return;
  }

  if (opts.targets.length === 0 && !opts.fromBmzDb) {
    printUsage();
    process.exit(1);
  }

  const logger = createLogger(opts.logFile);
  const report = createProgressReporter(opts.progressFile);

  report({ phase: "scanning", done: 0, total: 0, currentFile: "" }, true);

  const items = [];
  const baseDirs = [];
  let archiveMtimeMap = new Map();

  if (opts.fromBmzDb) {
    const dbPathResolved = path.resolve(opts.fromBmzDb);
    if (!fs.existsSync(dbPathResolved)) {
      logger.error(`BMZ library DB not found: ${dbPathResolved}`);
      report({ phase: "error", done: 0, total: 0, errors: 1, currentFile: dbPathResolved }, true);
      process.exit(1);
    }
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(dbPathResolved, { readOnly: true, timeout: 3000 });
    let dbRows = [];
    let dbArcRows = [];
    let dbKind = "BMZ DB";
    try {
      const tblNames = new Set(
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => String(t.name).toLowerCase())
      );
      if (tblNames.has("chart_files")) {
        dbKind = "BMZ DB";
        dbRows = db
          .prepare("SELECT path, lower(md5) AS md5 FROM chart_files WHERE md5 != ''")
          .all();
        if (tblNames.has("song_archive_scans")) {
          try {
            dbArcRows = db.prepare("SELECT path FROM song_archive_scans").all();
          } catch {
            // ignore
          }
        }
      } else if (tblNames.has("song")) {
        dbKind = "beatoraja songdata.db";
        dbRows = db
          .prepare("SELECT path, lower(md5) AS md5 FROM song WHERE path IS NOT NULL AND path != '' AND md5 IS NOT NULL AND md5 != ''")
          .all();
      } else {
        throw new Error(`Unsupported song DB schema (expected 'chart_files' or 'song' table): ${dbPathResolved}`);
      }
    } finally {
      db.close();
    }

    const seenDbPaths = new Set();
    const dbArchives = new Set();
    const leafDirs = new Set();
    const ancestorDirs = new Set();

    for (let i = 0; i < dbArcRows.length; i++) {
      const n = normalizeFsPathKey(dbArcRows[i].path);
      if (n) dbArchives.add(n);
    }
    for (let i = 0; i < dbRows.length; i++) {
      const fpNorm = normalizeVirtualPathKey(dbRows[i].path);
      const bang = fpNorm.indexOf("!/");
      const fsPath = bang > 0 ? fpNorm.slice(0, bang) : fpNorm;
      if (bang > 0 && fsPath) dbArchives.add(fsPath);
      const slash = fsPath.lastIndexOf("/");
      if (slash > 2) {
        const dir = fsPath.slice(0, slash);
        leafDirs.add(dir);
        let cur = dir;
        while (true) {
          const s = cur.lastIndexOf("/");
          if (s <= 2) break;
          cur = cur.slice(0, s);
          if (ancestorDirs.has(cur)) break;
          ancestorDirs.add(cur);
        }
      }
    }
    // Pure known song directories (contain charts in DB and have no known chart subdirectories)
    const pureLeafDirs = new Set();
    for (const d of leafDirs) {
      if (!ancestorDirs.has(d)) pureLeafDirs.add(d);
    }

    if (opts.targets.length === 0) {
      for (let i = 0; i < dbRows.length; i++) {
        const r = dbRows[i];
        const fp = r.path;
        const dot = fp.lastIndexOf(".");
        if (dot >= 0 && BMS_EXTS.has(fp.slice(dot).toLowerCase())) {
          const fpNorm = normalizeVirtualPathKey(fp);
          if (!seenDbPaths.has(fpNorm)) {
            seenDbPaths.add(fpNorm);
            items.push({ filePath: fp, preMd5: r.md5 });
          }
        }
      }
      if (items.length > 1) {
        items.sort((a, b) => (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0));
      }
      if (items.length === 0) {
        logger.warn("No BMS/BME/BML entries found in BMZ library DB.");
        report({ phase: "error", done: 0, total: 0, errors: 1, currentFile: "" }, true);
        process.exit(1);
      }
      logger.info(`Loaded ${items.length} chart entries from ${dbKind} (${dbPathResolved}).`);
    } else {
      const targetInfos = [];
      for (let i = 0; i < opts.targets.length; i++) {
        const resolved = path.resolve(opts.targets[i]);
        let stat;
        try {
          stat = await fs.promises.stat(resolved);
        } catch {
          logger.warn(`Path not found: ${resolved}`);
          continue;
        }
        const normKey = normalizeFsPathKey(resolved);
        const isDir = stat.isDirectory();
        if (isDir) baseDirs.push(resolved);
        targetInfos.push({
          raw: opts.targets[i],
          resolved,
          normKey,
          isDir,
          prefix: isDir ? normKey + "/" : null,
          hits: 0,
        });
      }

      if (targetInfos.length > 0) {
        for (let i = 0; i < dbRows.length; i++) {
          const r = dbRows[i];
          const fp = r.path;
          const dot = fp.lastIndexOf(".");
          if (dot < 0 || !BMS_EXTS.has(fp.slice(dot).toLowerCase())) continue;
          const fpNorm = normalizeVirtualPathKey(fp);
          let matchedAny = false;
          for (let j = 0; j < targetInfos.length; j++) {
            const info = targetInfos[j];
            const hit = info.isDir ? fpNorm.startsWith(info.prefix) : fpNorm === info.normKey;
            if (hit) {
              info.hits++;
              matchedAny = true;
            }
          }
          if (matchedAny && !seenDbPaths.has(fpNorm)) {
            seenDbPaths.add(fpNorm);
            items.push({ filePath: fp, preMd5: r.md5 });
          }
        }
      }

      const dbMatchedCount = items.length;
      const scanTargets = targetInfos.map((info) => info.resolved);
      let hybridAdded = 0;
      let hybridDirsSkipped = 0;
      let hybridArchivesSkipped = 0;

      if (scanTargets.length > 0) {
        const scanned = await collectBmsFilesParallel(
          scanTargets,
          (count, file) =>
            report({ phase: "scanning", done: dbMatchedCount + count, total: dbMatchedCount + count, currentFile: file }),
          logger,
          6,
          {
            skipDirsSet: pureLeafDirs,
            skipArchivesSet: dbArchives,
            useEverything: opts.useEverything,
          }
        );
        if (scanned.stats) {
          hybridDirsSkipped = scanned.stats.dirsSkipped || 0;
          hybridArchivesSkipped = scanned.stats.archivesSkipped || 0;
        }
        for (let i = 0; i < scanned.files.length; i++) {
          const f = scanned.files[i];
          const fNorm = normalizeVirtualPathKey(f);
          if (!seenDbPaths.has(fNorm)) {
            seenDbPaths.add(fNorm);
            items.push({ filePath: f, preMd5: null });
            hybridAdded++;
          }
        }
        if (scanned.archiveMtimeMap) {
          for (const [k, v] of scanned.archiveMtimeMap.entries()) {
            archiveMtimeMap.set(k, v);
          }
        }
      }

      if (items.length > 1) {
        items.sort((a, b) => (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0));
      }
      if (items.length === 0) {
        logger.warn("No BMS/BME/BML files found for specified targets.");
        report({ phase: "error", done: 0, total: 0, errors: 1, currentFile: "" }, true);
        process.exit(1);
      }
      logger.info(
        `Loaded ${dbMatchedCount} chart entries from ${dbKind} (${dbPathResolved})${
          hybridAdded > 0 ? ` + ${hybridAdded} new from hybrid scan` : ""
        } (skipped ${hybridDirsSkipped} known song dirs, ${hybridArchivesSkipped} known archives) for ${targetInfos.length} target(s).`
      );
    }
    // Release DB scan intermediates before worker pool starts
    dbRows = null;
    dbArcRows = null;
    seenDbPaths.clear();
    dbArchives.clear();
    leafDirs.clear();
    ancestorDirs.clear();
    pureLeafDirs.clear();
  } else {
    const scanned = await collectBmsFilesParallel(
      opts.targets,
      (count, file) => report({ phase: "scanning", done: count, total: count, currentFile: file }),
      logger,
      6,
      { useEverything: opts.useEverything }
    );
    const files = scanned.files;
    baseDirs.push(...scanned.baseDirs);
    archiveMtimeMap = scanned.archiveMtimeMap || new Map();

    if (files.length === 0) {
      logger.warn("No BMS/BME/BML files found.");
      report({ phase: "error", done: 0, total: 0, errors: 1, currentFile: "" }, true);
      process.exit(1);
    }

    logger.info(`Found ${files.length} chart files.`);
    for (let i = 0; i < files.length; i++) {
      items.push({ filePath: files[i], preMd5: null });
    }
  }

  const useExistingBase = (opts.merge || opts.updateMerge) && Boolean(opts.outPath);
  const skipExistingMd5 = opts.merge;
  const isUpdateMerge = !opts.merge && opts.updateMerge && Boolean(opts.outPath);

  let existingRows = [];
  let md5Map = new Map();
  let md5IndicesMap = new Map();
  let filePathToMd5Map = new Map();
  let csvMtimeMs = 0;
  let hasMissingHeaderCols = false;
  if (useExistingBase) {
    let baseCsvPath = opts.outPath;
    if (opts.merge && !opts.updateMerge && !fs.existsSync(path.resolve(baseCsvPath))) {
      const keizFallback = path.join(path.dirname(path.resolve(baseCsvPath)), "radar_keiz.csv");
      if (fs.existsSync(keizFallback)) {
        logger.info(`Base CSV not found at ${baseCsvPath}; seeding merge base from bundled ${keizFallback}.`);
        baseCsvPath = keizFallback;
      }
    }
    const loaded = loadExistingCsv(baseCsvPath, logger);
    existingRows = loaded.existingRows;
    md5Map = loaded.md5Map;
    md5IndicesMap = loaded.md5IndicesMap;
    filePathToMd5Map = loaded.filePathToMd5Map || new Map();
    csvMtimeMs = loaded.csvMtimeMs || 0;
    hasMissingHeaderCols = Boolean(loaded.hasMissingHeaderCols);
  }

  const seenMd5InRun = new Set();
  const newRecords = [];
  const tableRecords = [];
  let analyzed = 0;
  let updated = 0;
  let skipped = 0;
  let errors = 0;

  report(
    {
      phase: "analyzing",
      done: 0,
      total: items.length,
      analyzed: 0,
      updated: 0,
      skipped: 0,
      errors: 0,
      currentFile: "",
    },
    true
  );

  const recordSkippedMd5 = (md5) => {
    skipped++;
    if (opts.showTable && md5 && md5Map.has(md5) && !seenMd5InRun.has(md5)) {
      seenMd5InRun.add(md5);
      tableRecords.push(md5Map.get(md5));
    } else if (md5) {
      seenMd5InRun.add(md5);
    }
  };

  const applyAnalyzedRec = (md5, rec) => {
    analyzed++;
    seenMd5InRun.add(md5);
    if (isUpdateMerge && md5IndicesMap.has(md5)) {
      const idxs = md5IndicesMap.get(md5);
      for (let k = 0; k < idxs.length; k++) {
        existingRows[idxs[k]] = rec;
      }
      updated++;
    } else {
      newRecords.push(rec);
    }
    if (opts.showTable) {
      tableRecords.push(rec);
    }
  };

  const tasks = [];
  for (let i = 0; i < items.length; i++) {
    let { filePath, preMd5 } = items[i];
    if (!preMd5 && skipExistingMd5 && !isUpdateMerge && archiveMtimeMap.size > 0 && csvMtimeMs > 0) {
      const nk = normalizeVirtualPathKey(filePath);
      const arcMtime = archiveMtimeMap.get(nk);
      if (arcMtime !== undefined && arcMtime <= csvMtimeMs) {
        const prevMd5 = filePathToMd5Map.get(nk);
        if (prevMd5) preMd5 = prevMd5;
      }
    }
    if (preMd5 && skipExistingMd5 && (md5Map.has(preMd5) || seenMd5InRun.has(preMd5))) {
      recordSkippedMd5(preMd5);
    } else if (preMd5 && isUpdateMerge && seenMd5InRun.has(preMd5)) {
      skipped++;
    } else {
      tasks.push({ idx: i, filePath, preMd5 });
    }
  }
  let preSkipped = skipped;

  if (tasks.length > 0) {
    const plainTasks = [];
    const archiveTasks = [];
    for (let i = 0; i < tasks.length; i++) {
      if (parseVirtualArchivePath(tasks[i].filePath) !== null) {
        archiveTasks.push(tasks[i]);
      } else {
        plainTasks.push(tasks[i]);
      }
    }

    const arcPrepPromise =
      archiveTasks.length > 0
        ? prepareArchiveExtractions(archiveTasks, { workers: opts.workers, logger })
        : Promise.resolve({ cleanup: () => {}, archiveTaskCount: 0 });
    let arcPrep = null;

    try {
      if (opts.workers > 1 && tasks.length >= 64) {
        const existingMd5List = skipExistingMd5 ? Array.from(md5Map.keys()) : null;
        let progDone = preSkipped;
        let progAnalyzed = 0;
        let progUpdated = 0;
        let progSkipped = preSkipped;
        let progErrors = 0;

        const handleProgressBatch = (resList) => {
          let lastFile = "";
          for (let j = 0; j < resList.length; j++) {
            const r = resList[j];
            progDone++;
            if (r.status === "ok") {
              progAnalyzed++;
              if (isUpdateMerge && md5IndicesMap.has(r.md5)) progUpdated++;
              if (r.rec && r.rec.file_path) lastFile = r.rec.file_path;
            } else if (r.status === "error") {
              progErrors++;
            } else {
              progSkipped++;
            }
          }
          report(
            {
              phase: "analyzing",
              done: progDone,
              total: items.length,
              analyzed: progAnalyzed,
              updated: progUpdated,
              skipped: progSkipped,
              errors: progErrors,
              currentFile: lastFile,
            },
            progDone === items.length
          );
        };

        const packCache = opts.usePackCache ? new BmsPackCache() : null;
        const applyTaskResults = (taskList, resMap) => {
          for (let t = 0; t < taskList.length; t++) {
            const r = resMap.get(taskList[t].idx);
            if (!r) {
              errors++;
              continue;
            }
            if (r.status === "error") {
              errors++;
              logger.warn(`Failed to analyze ${r.filePath}: ${r.error}`);
            } else if (r.status === "skip_missing") {
              skipped++;
            } else if (r.status === "skip_existing") {
              recordSkippedMd5(r.md5);
            } else if (r.status === "ok") {
              if (skipExistingMd5 && (md5Map.has(r.md5) || seenMd5InRun.has(r.md5))) {
                recordSkippedMd5(r.md5);
              } else if (isUpdateMerge && seenMd5InRun.has(r.md5)) {
                skipped++;
              } else {
                applyAnalyzedRec(r.md5, r.rec);
              }
            }
          }
        };

        // Run plain chart analysis in parallel while archives extract concurrently
        if (plainTasks.length > 0) {
          const plainResults = await runWorkerPool(
            plainTasks,
            opts.workers,
            skipExistingMd5,
            existingMd5List,
            handleProgressBatch,
            packCache,
            logger
          );
          if (packCache && plainResults._cacheHitCount > 0) {
            logger.info(
              `Pack cache accelerated ${plainResults._cacheHitCount}/${plainTasks.length} charts from local SSD.`
            );
          }
          // Merge and release plain results immediately before archive workers start
          applyTaskResults(plainTasks, plainResults);
          plainResults.clear();
          plainTasks.length = 0;
        }

        if (archiveTasks.length > 0) {
          logger.info(`Waiting for archive extraction (${archiveTasks.length} chart entries)...`);
          report(
            {
              phase: "extracting",
              done: progDone,
              total: items.length,
              analyzed: progAnalyzed,
              updated: progUpdated,
              skipped: progSkipped,
              errors: progErrors,
              currentFile: "",
            },
            true
          );
        }
        arcPrep = await arcPrepPromise;

        const activeArchiveTasks = [];
        for (let i = 0; i < archiveTasks.length; i++) {
          const at = archiveTasks[i];
          if (at.skipMissing) {
            progDone++;
            progSkipped++;
            skipped++;
          } else {
            activeArchiveTasks.push(at);
          }
        }
        archiveTasks.length = 0;

        if (activeArchiveTasks.length >= 64) {
          const arcResults = await runWorkerPool(
            activeArchiveTasks,
            opts.workers,
            skipExistingMd5,
            existingMd5List,
            handleProgressBatch,
            null,
            logger
          );
          applyTaskResults(activeArchiveTasks, arcResults);
          arcResults.clear();
        } else if (activeArchiveTasks.length > 0) {
          const existingMd5Set = skipExistingMd5 ? new Set(existingMd5List) : null;
          const arcResults = new Map();
          const arcBatchDone = [];
          for (let i = 0; i < activeArchiveTasks.length; i++) {
            const res = await analyzeOneTaskSafely(activeArchiveTasks[i], existingMd5Set);
            arcResults.set(res.idx, res);
            arcBatchDone.push(res);
          }
          handleProgressBatch(arcBatchDone);
          applyTaskResults(activeArchiveTasks, arcResults);
          arcResults.clear();
        }
        activeArchiveTasks.length = 0;
      } else {
        arcPrep = await arcPrepPromise;
        const activeTasks = [];
        for (let i = 0; i < tasks.length; i++) {
          if (tasks[i].skipMissing) {
            skipped++;
          } else {
            activeTasks.push(tasks[i]);
          }
        }
        preSkipped = skipped;

        for (let t = 0; t < activeTasks.length; t++) {
          const { filePath, readPath, preMd5 } = activeTasks[t];
          const actualPath = readPath || filePath;
          try {
            if ((preMd5 || readPath) && !fs.existsSync(actualPath)) {
              skipped++;
            } else {
              const buf = fs.readFileSync(actualPath);
              const md5 = crypto.createHash("md5").update(buf).digest("hex");

              if (skipExistingMd5 && (md5Map.has(md5) || seenMd5InRun.has(md5))) {
                recordSkippedMd5(md5);
              } else if (isUpdateMerge && seenMd5InRun.has(md5)) {
                skipped++;
              } else {
                const parsed = parseBms(buf, md5);
                const { raw, scores } = analyzeChart(parsed);
                applyAnalyzedRec(md5, buildRecordFromAnalyzed(filePath, parsed, raw, scores));
              }
            }
          } catch (err) {
            errors++;
            logger.warn(`Failed to analyze ${filePath}: ${err.message}`);
          }

          const done = preSkipped + t + 1;
          if (done % 25 === 0 || done === items.length) {
            report(
              {
                phase: "analyzing",
                done,
                total: items.length,
                analyzed,
                updated,
                skipped,
                errors,
                currentFile: filePath,
              },
              done === items.length
            );
          }
        }
      }
    } finally {
      if (arcPrep) {
        arcPrep.cleanup();
      } else {
        arcPrepPromise.then((p) => p.cleanup()).catch(() => {});
      }
    }
  }

  const outputRecords = useExistingBase ? existingRows.concat(newRecords) : newRecords;

  if (opts.showTable) {
    console.log(formatTable(tableRecords, baseDirs, opts.showRaw));
  }

  if (opts.outPath) {
    report(
      {
        phase: "writing",
        done: items.length,
        total: items.length,
        analyzed,
        updated,
        skipped,
        errors,
        totalOutputRows: outputRecords.length,
        currentFile: opts.outPath,
      },
      true
    );
    const resolvedCsv = path.resolve(opts.outPath);
    const resolvedLua = resolveLuaDbPath(resolvedCsv);
    if (
      opts.merge &&
      !opts.updateMerge &&
      analyzed === 0 &&
      !hasMissingHeaderCols &&
      fs.existsSync(resolvedCsv) &&
      fs.existsSync(resolvedLua)
    ) {
      logger.info(
        `No new charts found; skipped rewriting ${resolvedCsv} (existing: ${existingRows.length}, skipped: ${skipped}, errors: ${errors})`
      );
    } else {
      const out = writeCsvSafe(outputRecords, resolvedCsv);
      const luaOut = writeLuaDbSafe(outputRecords, out);
      logger.info(
        `Wrote ${outputRecords.length} rows to ${out} and ${luaOut} (analyzed: ${analyzed}, updated: ${updated}, skipped: ${skipped}, errors: ${errors})`
      );
    }
    await writeAlsoEstCsvs(outputRecords, opts, logger, path.dirname(resolvedCsv));
  } else {
    logger.info(`Processed ${items.length} files (analyzed: ${analyzed}, updated: ${updated}, skipped: ${skipped}, errors: ${errors})`);
  }

  report(
    {
      phase: "done",
      done: items.length,
      total: items.length,
      analyzed,
      updated,
      skipped,
      errors,
      totalOutputRows: outputRecords.length,
      currentFile: "",
    },
    true
  );
}

process.on("uncaughtException", (err) => {
  appendFatalErrorToLog(err);
  process.exit(1);
});

process.on("unhandledRejection", (err) => {
  appendFatalErrorToLog(err);
  process.exit(1);
});

main().catch((err) => {
  appendFatalErrorToLog(err);
  process.exit(1);
});
