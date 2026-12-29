"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { Worker } = require("worker_threads");
const { BmsPackCache } = require("./packcache");
const { MAX_BMS_FILE_BYTES } = require("./parser");
const { parseVirtualArchivePath } = require("./archive");

const DEFAULT_KEIZ_MANIFEST_URL = "https://keiz2924.github.io/bms-analyzer/models/latest-v42.json";
const DEFAULT_KEIZ_MODELS_DIR = path.join(__dirname, "keiz-sdk", "models");
const DEFAULT_KEIZ_CACHE_PATH = path.join(__dirname, ".keiz-cache.json");
const WORKER_SCRIPT_PATH = path.join(__dirname, "keiz-worker.mjs");

function sha256File(filePath) {
  const h = crypto.createHash("sha256");
  h.update(fs.readFileSync(filePath));
  return h.digest("hex");
}

function readLocalManifest(modelsDir) {
  const p = path.join(modelsDir, "latest-v42.json");
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

async function fetchWithTimeout(url, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "bms-radar-keiz/1.0" },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks latest-v42.json and auto-downloads updated weights (with SHA-256 verification).
 * Falls back gracefully to local weights if offline.
 */
async function checkAndUpdateKeizModel(options = {}) {
  const manifestUrl = options.manifestUrl || DEFAULT_KEIZ_MANIFEST_URL;
  const modelsDir = options.modelsDir || DEFAULT_KEIZ_MODELS_DIR;
  const autoUpdate = options.autoUpdate !== false;
  const logger = typeof options.logger === "function" ? options.logger : () => {};

  fs.mkdirSync(modelsDir, { recursive: true });
  let localManifest = readLocalManifest(modelsDir);
  let weightsFile = (localManifest && localManifest.weights_file) || "v42_weights.bin";
  let weightsPath = path.join(modelsDir, weightsFile);
  let localSha = fs.existsSync(weightsPath) ? sha256File(weightsPath) : null;
  let version = (localManifest && localManifest.latest) || "unknown";
  let updated = false;

  if (autoUpdate) {
    try {
      const mRes = await fetchWithTimeout(manifestUrl, 12000);
      const remoteManifest = await mRes.json();
      const expectedSha = String(remoteManifest.sha256 || "").toLowerCase();
      const remoteFile = String(remoteManifest.weights_file || "v42_weights.bin");
      const remoteWeightsPath = path.join(modelsDir, remoteFile);
      const currentSha = fs.existsSync(remoteWeightsPath) ? sha256File(remoteWeightsPath) : null;

      if (expectedSha && currentSha === expectedSha) {
        // Already up-to-date
        weightsFile = remoteFile;
        weightsPath = remoteWeightsPath;
        localSha = currentSha;
        version = remoteManifest.latest || version;
        fs.writeFileSync(path.join(modelsDir, "latest-v42.json"), JSON.stringify(remoteManifest, null, 2) + "\n", "utf8");
        logger(`[KEIZ] Model v${version} is up-to-date (sha256=${localSha.slice(0, 12)}...).`);
      } else if (expectedSha) {
        logger(`[KEIZ] Updating model to v${remoteManifest.latest || "?"} (${remoteFile})...`);
        const dlUrls = [remoteManifest.pages_mirror, remoteManifest.release_url].filter(Boolean);
        let downloadedBuf = null;
        let lastErr = null;
        for (const u of dlUrls) {
          try {
            const wRes = await fetchWithTimeout(u, 60000);
            const ab = await wRes.arrayBuffer();
            const buf = Buffer.from(ab);
            const gotSha = crypto.createHash("sha256").update(buf).digest("hex");
            if (gotSha !== expectedSha) {
              throw new Error(`SHA-256 mismatch (got ${gotSha.slice(0, 12)}, expected ${expectedSha.slice(0, 12)})`);
            }
            downloadedBuf = buf;
            break;
          } catch (e) {
            lastErr = e;
          }
        }
        if (!downloadedBuf) {
          throw lastErr || new Error("All download URLs failed");
        }
        const tmpPath = remoteWeightsPath + ".tmp";
        fs.writeFileSync(tmpPath, downloadedBuf);
        fs.renameSync(tmpPath, remoteWeightsPath);
        fs.writeFileSync(path.join(modelsDir, "latest-v42.json"), JSON.stringify(remoteManifest, null, 2) + "\n", "utf8");
        weightsFile = remoteFile;
        weightsPath = remoteWeightsPath;
        localSha = expectedSha;
        version = remoteManifest.latest || version;
        updated = true;
        logger(`[KEIZ] Model updated to v${version} (${downloadedBuf.length} bytes, verified).`);
      }
    } catch (err) {
      logger(`[KEIZ] Model update check skipped/failed (${err.message}); using local model.`);
    }
  }

  if (!fs.existsSync(weightsPath)) {
    throw new Error(`keiz model weights not found: ${weightsPath}`);
  }
  if (!localSha) localSha = sha256File(weightsPath);

  return {
    weightsPath,
    modelSha256: localSha,
    modelVersion: version,
    updated,
  };
}

function loadKeizCache(cachePath, modelSha256) {
  const entries = {};
  const p = cachePath || DEFAULT_KEIZ_CACHE_PATH;
  if (fs.existsSync(p)) {
    try {
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      if (j && j.modelSha256 === modelSha256 && j.entries && typeof j.entries === "object") {
        Object.assign(entries, j.entries);
      }
    } catch {
      // ignore corrupt cache
    }
  }
  return { modelSha256, entries };
}

function saveKeizCache(cachePath, modelSha256, modelVersion, entries) {
  const p = cachePath || DEFAULT_KEIZ_CACHE_PATH;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + ".tmp";
  const payload = {
    source: "keiz_BMS Difficulty",
    modelVersion,
    modelSha256,
    updatedAt: new Date().toISOString(),
    count: Object.keys(entries).length,
    entries,
  };
  fs.writeFileSync(tmp, JSON.stringify(payload), "utf8");
  fs.renameSync(tmp, p);
}

async function readFileBufferGuarded(filePath) {
  let fh = null;
  try {
    fh = await fs.promises.open(filePath, "r");
    const st = await fh.stat();
    if (st.isDirectory()) {
      const err = new Error("EISDIR");
      err.code = "EISDIR";
      throw err;
    }
    if (st.size > MAX_BMS_FILE_BYTES) {
      const err = new Error(`Chart file exceeds safety limit (${(st.size / (1024 * 1024)).toFixed(1)} MB)`);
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

/**
 * Infers missing charts in parallel using worker_threads and updates .keiz-cache.json
 * incrementally. Prefers local SSD pack cache (.bms-pack.bin) sequentially to eliminate
 * HDD random seek bottlenecks, and falls back to low-concurrency folder-ordered disk reads.
 */
async function inferMissingKeizRecords(records, options = {}) {
  const logger = typeof options.logger === "function" ? options.logger : () => {};
  const cachePath = options.cachePath || DEFAULT_KEIZ_CACHE_PATH;
  const maxNew = Number.isFinite(options.maxNew) ? options.maxNew : Infinity;
  const workerCount = Math.max(1, Math.min(options.workers || Math.max(1, Math.min(12, os.cpus().length - 1)), 16));

  const modelInfo = options.modelInfo || (await checkAndUpdateKeizModel(options));
  const cache = loadKeizCache(cachePath, modelInfo.modelSha256);
  const entries = cache.entries;
  const ownsPackCache = !options.packCache && options.usePackCache !== false;
  const packCache = options.packCache || (ownsPackCache ? new BmsPackCache() : null);

  // Collect unique missing sha256 without hitting HDD with synchronous existsSync calls
  const cachedItems = [];
  const diskItems = [];
  const seen = new Set();
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const sha = String(r.sha256 || "").toLowerCase();
    if (!sha || seen.has(sha)) continue;
    seen.add(sha);
    if (entries[sha]) continue;
    const fp = r.file_path;
    if (!fp) continue;
    const md5 = String(r.md5 || "").toLowerCase();
    if (packCache && md5 && packCache.has(md5)) {
      cachedItems.push({ sha256: sha, md5, filePath: fp });
    } else {
      if (parseVirtualArchivePath(fp) !== null) continue;
      diskItems.push({ sha256: sha, md5, filePath: fp });
    }
    if (cachedItems.length + diskItems.length >= maxNew) break;
  }

  const totalMissing = cachedItems.length + diskItems.length;
  if (totalMissing === 0) {
    if (ownsPackCache && packCache) packCache.closeRead();
    logger(`[KEIZ] All ${seen.size} charts already cached (v${modelInfo.modelVersion}).`);
    return { modelInfo, entries, inferredCount: 0, totalCached: Object.keys(entries).length };
  }

  // Sort pack-cache hits by file offset for sequential SSD reads; disk items by path to minimize HDD seeks
  if (cachedItems.length > 1) {
    cachedItems.sort((a, b) => packCache.getMeta(a.md5).offset - packCache.getMeta(b.md5).offset);
  }
  if (diskItems.length > 1) {
    diskItems.sort((a, b) => (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0));
  }
  const ordered = cachedItems.concat(diskItems);
  const packCacheHitCount = cachedItems.length;

  const actualWorkers = Math.min(workerCount, ordered.length);
  logger(
    `[KEIZ] Inferring ${ordered.length} charts with ${actualWorkers} workers (pack cache hits: ${packCacheHitCount}/${ordered.length}, v${modelInfo.modelVersion})...`
  );
  const t0 = Date.now();
  const BATCH_SIZE = 8;
  const IO_CONCURRENCY = 4;
  const MAX_READY = Math.min(actualWorkers * BATCH_SIZE * 2, 128);
  const MAX_READY_BYTES = 32 * 1024 * 1024;
  const LOG_INTERVAL = 1000;
  const SAVE_INTERVAL = 2000;
  let nextRead = 0;
  let activeReads = 0;
  let readyBytes = 0;
  let finishedCount = 0;
  let doneCount = 0;
  let lastLoggedCount = 0;
  let lastSavedCount = 0;

  try {
    await new Promise((resolvePromise, rejectPromise) => {
      const workers = [];
      const idleWorkers = [];
      const readyQueue = [];
      let settled = false;

      const cleanupAll = async () => {
        idleWorkers.length = 0;
        await Promise.allSettled(workers.map((w) => w.terminate().catch(() => {})));
      };

      const checkDone = () => {
        if (!settled && finishedCount >= ordered.length) {
          settled = true;
          cleanupAll().finally(() => resolvePromise());
        }
      };

      const recordProgress = (incDone) => {
        if (incDone) doneCount++;
        if (doneCount - lastLoggedCount >= LOG_INTERVAL) {
          lastLoggedCount = doneCount;
          const elapsedSec = Math.max(0.1, (Date.now() - t0) / 1000);
          const rate = (doneCount / elapsedSec).toFixed(1);
          logger(`[KEIZ] Progress: ${doneCount}/${ordered.length} (${elapsedSec.toFixed(1)}s, ${rate} charts/s)`);
        }
        if (doneCount - lastSavedCount >= SAVE_INTERVAL) {
          lastSavedCount = doneCount;
          saveKeizCache(cachePath, modelInfo.modelSha256, modelInfo.modelVersion, entries);
        }
      };

      const tryDispatch = () => {
        if (settled) return;
        const readingDone = nextRead >= ordered.length && activeReads === 0;
        while (idleWorkers.length > 0 && readyQueue.length > 0) {
          if (!readingDone && readyQueue.length < BATCH_SIZE && readyBytes < MAX_READY_BYTES) break;
          const w = idleWorkers.pop();
          const batch = readyQueue.splice(0, BATCH_SIZE);
          const transfers = [];
          const seenAb = new Set();
          for (let i = 0; i < batch.length; i++) {
            const item = batch[i];
            readyBytes -= item.byteLength || 0;
            if (readyBytes < 0) readyBytes = 0;
            if (item.ab && !seenAb.has(item.ab)) {
              seenAb.add(item.ab);
              transfers.push(item.ab);
            }
          }
          w.postMessage({ type: "batch", items: batch }, transfers);
        }
      };

      const pumpRead = () => {
        if (settled) return;
        // Fast sequential reads from SSD pack cache first
        while (
          nextRead < ordered.length &&
          readyQueue.length + activeReads < MAX_READY &&
          (readyQueue.length === 0 || readyBytes < MAX_READY_BYTES) &&
          packCache &&
          ordered[nextRead].md5 &&
          packCache.has(ordered[nextRead].md5)
        ) {
          const item = ordered[nextRead++];
          const chunk = packCache.readCompressedAb(item.md5);
          if (chunk) {
            readyBytes += chunk.byteLength;
            readyQueue.push({
              sha256: item.sha256,
              filePath: item.filePath,
              ab: chunk.ab,
              byteOffset: 0,
              byteLength: chunk.byteLength,
              compressed: true,
            });
            if ((readyQueue.length >= BATCH_SIZE || readyBytes >= MAX_READY_BYTES) && idleWorkers.length > 0) {
              tryDispatch();
            }
          } else {
            nextRead--;
            break;
          }
        }

        // Low-concurrency folder-ordered HDD reads for uncached charts
        while (
          activeReads < IO_CONCURRENCY &&
          nextRead < ordered.length &&
          readyQueue.length + activeReads < MAX_READY &&
          (readyQueue.length === 0 || readyBytes < MAX_READY_BYTES)
        ) {
          const item = ordered[nextRead++];
          activeReads++;
          readFileBufferGuarded(item.filePath)
            .then(({ ab, byteOffset, byteLength }) => {
              if (settled) return;
              readyBytes += byteLength;
              readyQueue.push({
                sha256: item.sha256,
                filePath: item.filePath,
                ab,
                byteOffset,
                byteLength,
                compressed: false,
              });
            })
            .catch((err) => {
              if (settled) return;
              // Match legacy existsSync behavior: missing files do not pollute .keiz-cache.json
              if (!err || (err.code !== "ENOENT" && err.code !== "EISDIR")) {
                entries[item.sha256] = { skip: true };
                recordProgress(true);
              }
              finishedCount++;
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

      for (let i = 0; i < actualWorkers; i++) {
        const w = new Worker(WORKER_SCRIPT_PATH, {
          workerData: { weightsPath: modelInfo.weightsPath },
          resourceLimits: { maxOldGenerationSizeMb: 768 },
        });
        workers.push(w);
        idleWorkers.push(w);
        w.on("message", (msg) => {
          if (settled || !msg || msg.type !== "result") return;
          for (const res of msg.results) {
            if (res.skip) {
              entries[res.sha256] = { skip: true };
            } else {
              entries[res.sha256] = {
                e: res.easy,
                h: res.hard,
                el: res.easyLabel,
                hl: res.hardLabel,
              };
            }
            finishedCount++;
            recordProgress(true);
          }
          idleWorkers.push(w);
          tryDispatch();
          pumpRead();
          checkDone();
        });
        w.on("error", (err) => {
          if (!settled) {
            settled = true;
            cleanupAll().finally(() => rejectPromise(err));
          }
        });
      }

      pumpRead();
    });
  } finally {
    if (ownsPackCache && packCache) {
      packCache.closeRead();
    }
  }

  saveKeizCache(cachePath, modelInfo.modelSha256, modelInfo.modelVersion, entries);
  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  logger(`[KEIZ] Finished ${doneCount} charts in ${elapsedSec}s (total cached: ${Object.keys(entries).length}).`);

  return { modelInfo, entries, inferredCount: doneCount, totalCached: Object.keys(entries).length };
}

function applyKeizToRecords(records, entries) {
  let matched = 0;
  let changed = 0;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const sha = String(r.sha256 || "").toLowerCase();
    const hit = sha ? entries[sha] : null;
    const prevEasy = r.est_easy || "";
    const prevHard = r.est_hard || "";
    if (hit && !hit.skip && (hit.el || hit.hl)) {
      r.bmsir_est_level = "";
      r.bmsir_level = "";
      r.bmsir_confidence = "実測";
      r.est_easy = hit.el || "";
      r.est_easy_conf = "実測";
      r.est_hard = hit.hl || "";
      r.est_hard_conf = "実測";
      matched++;
      if (r.est_easy !== prevEasy || r.est_hard !== prevHard) changed++;
    } else {
      r.bmsir_est_level = "";
      r.bmsir_level = "";
      r.bmsir_confidence = "";
      r.est_easy = "";
      r.est_easy_conf = "";
      r.est_hard = "";
      r.est_hard_conf = "";
      if (prevEasy !== "" || prevHard !== "") changed++;
    }
  }
  return { matched, changed };
}

module.exports = {
  DEFAULT_KEIZ_MANIFEST_URL,
  DEFAULT_KEIZ_MODELS_DIR,
  DEFAULT_KEIZ_CACHE_PATH,
  checkAndUpdateKeizModel,
  loadKeizCache,
  saveKeizCache,
  inferMissingKeizRecords,
  applyKeizToRecords,
};
