"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const zlib = require("zlib");
const { Worker } = require("worker_threads");

const DEFAULT_KEIZ_MANIFEST_URL = "https://keiz2924.github.io/bms-analyzer/models/latest-v42.json";
const DEFAULT_KEIZ_MODELS_DIR = path.join(__dirname, "keiz-sdk", "models");
const DEFAULT_KEIZ_CACHE_PATH = path.join(__dirname, ".keiz-cache.json");
const DEFAULT_KEIZ_SEED_PAK_PATH = path.join(__dirname, "keiz-seed.pak");
const WORKER_SCRIPT_PATH = path.join(__dirname, "keiz-worker.mjs");
const SEED_PAK_MAGIC = Buffer.from([0x4b, 0x5a, 0x50, 0x4b, 0x00, 0x01, 0x00, 0x00]); // "KZPK\0\1\0\0"
const SEED_PAK_MASK = crypto.createHash("sha256").update("bms-radar-keiz-seed-pak-v1").digest();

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

function xorMaskBuffer(buf) {
  const out = Buffer.allocUnsafe(buf.length);
  const kLen = SEED_PAK_MASK.length;
  for (let i = 0; i < buf.length; i++) {
    out[i] = buf[i] ^ SEED_PAK_MASK[i % kLen];
  }
  return out;
}

function writeKeizSeedPak(pakPath, modelSha256, entries) {
  const rawJson = Buffer.from(JSON.stringify({ modelSha256, entries }), "utf8");
  const compressed = zlib.deflateSync(rawJson, { level: 9 });
  const digest = crypto.createHash("sha256").update(compressed).digest();
  const masked = xorMaskBuffer(compressed);
  const full = Buffer.concat([SEED_PAK_MAGIC, digest, masked]);
  fs.mkdirSync(path.dirname(pakPath), { recursive: true });
  const tmp = pakPath + ".tmp";
  fs.writeFileSync(tmp, full);
  fs.renameSync(tmp, pakPath);
  return { bytes: full.length, count: Object.keys(entries).length };
}

function loadKeizSeedPak(pakPath, modelSha256) {
  const p = pakPath || DEFAULT_KEIZ_SEED_PAK_PATH;
  if (!fs.existsSync(p)) return null;
  try {
    const buf = fs.readFileSync(p);
    if (buf.length < 40 || !buf.subarray(0, 8).equals(SEED_PAK_MAGIC)) return null;
    const expectedDigest = buf.subarray(8, 40);
    const compressed = xorMaskBuffer(buf.subarray(40));
    const gotDigest = crypto.createHash("sha256").update(compressed).digest();
    if (!gotDigest.equals(expectedDigest)) return null;
    const j = JSON.parse(zlib.inflateSync(compressed).toString("utf8"));
    if (j && j.modelSha256 === modelSha256 && j.entries && typeof j.entries === "object") {
      return j.entries;
    }
  } catch {
    // ignore invalid seed pak
  }
  return null;
}

function loadKeizCache(cachePath, modelSha256, seedPakPath = DEFAULT_KEIZ_SEED_PAK_PATH) {
  const seedEntries = loadKeizSeedPak(seedPakPath, modelSha256) || {};
  const localEntries = {};
  const p = cachePath || DEFAULT_KEIZ_CACHE_PATH;
  if (fs.existsSync(p)) {
    try {
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      if (j && j.modelSha256 === modelSha256 && j.entries && typeof j.entries === "object") {
        Object.assign(localEntries, j.entries);
      }
    } catch {
      // ignore corrupt cache
    }
  }
  const merged = Object.assign({}, seedEntries, localEntries);
  return { modelSha256, entries: merged, seedEntries, localEntries };
}

function saveKeizCache(cachePath, modelSha256, modelVersion, entries, seedEntries = null) {
  const p = cachePath || DEFAULT_KEIZ_CACHE_PATH;
  let toSave = entries;
  if (seedEntries && Object.keys(seedEntries).length > 0) {
    // Only persist user-inferred delta entries not already in keiz-seed.pak
    toSave = {};
    for (const [k, v] of Object.entries(entries)) {
      if (!Object.prototype.hasOwnProperty.call(seedEntries, k)) {
        toSave[k] = v;
      }
    }
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + ".tmp";
  const payload = {
    source: "keiz_BMS Difficulty",
    modelVersion,
    modelSha256,
    updatedAt: new Date().toISOString(),
    count: Object.keys(toSave).length,
    entries: toSave,
  };
  fs.writeFileSync(tmp, JSON.stringify(payload), "utf8");
  fs.renameSync(tmp, p);
}

/**
 * Infers missing charts in parallel using worker_threads and updates .keiz-cache.json
 * incrementally (checkpointing every 400 charts so large initial runs can resume cleanly).
 */
async function inferMissingKeizRecords(records, options = {}) {
  const logger = typeof options.logger === "function" ? options.logger : () => {};
  const cachePath = options.cachePath || DEFAULT_KEIZ_CACHE_PATH;
  const maxNew = Number.isFinite(options.maxNew) ? options.maxNew : Infinity;
  const workerCount = Math.max(1, Math.min(options.workers || Math.max(1, Math.min(12, os.cpus().length - 1)), 16));

  const modelInfo = options.modelInfo || (await checkAndUpdateKeizModel(options));
  const cache = loadKeizCache(cachePath, modelInfo.modelSha256);
  const entries = cache.entries;
  const seedEntries = cache.seedEntries;

  // Collect unique missing sha256 with existing file_path
  const missing = [];
  const seen = new Set();
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const sha = String(r.sha256 || "").toLowerCase();
    if (!sha || seen.has(sha)) continue;
    seen.add(sha);
    if (entries[sha]) continue;
    const fp = r.file_path;
    if (!fp || !fs.existsSync(fp)) continue;
    missing.push({ sha256: sha, filePath: fp });
    if (missing.length >= maxNew) break;
  }

  if (missing.length === 0) {
    logger(`[KEIZ] All ${seen.size} charts already cached (v${modelInfo.modelVersion}).`);
    return { modelInfo, entries, inferredCount: 0, totalCached: Object.keys(entries).length };
  }

  const actualWorkers = Math.min(workerCount, missing.length);
  logger(`[KEIZ] Inferring ${missing.length} charts with ${actualWorkers} workers (v${modelInfo.modelVersion})...`);
  const t0 = Date.now();
  const batchSize = 8;
  let nextIdx = 0;
  let doneCount = 0;
  let lastSavedCount = 0;

  await new Promise((resolvePromise, rejectPromise) => {
    const workers = [];
    let activeWorkers = actualWorkers;
    let failed = false;

    const dispatch = (w) => {
      if (failed) return;
      if (nextIdx >= missing.length) {
        w.terminate();
        activeWorkers--;
        if (activeWorkers === 0) resolvePromise();
        return;
      }
      const slice = missing.slice(nextIdx, nextIdx + batchSize);
      nextIdx += slice.length;
      w.postMessage({ type: "batch", items: slice });
    };

    for (let i = 0; i < actualWorkers; i++) {
      const w = new Worker(WORKER_SCRIPT_PATH, {
        workerData: { weightsPath: modelInfo.weightsPath },
      });
      workers.push(w);
      w.on("message", (msg) => {
        if (!msg || msg.type !== "result") return;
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
          doneCount++;
        }
        if (doneCount - lastSavedCount >= 400) {
          lastSavedCount = doneCount;
          saveKeizCache(cachePath, modelInfo.modelSha256, modelInfo.modelVersion, entries, seedEntries);
          const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
          const rate = (doneCount / Math.max(0.1, (Date.now() - t0) / 1000)).toFixed(1);
          logger(`[KEIZ] Progress: ${doneCount}/${missing.length} (${elapsed}s, ${rate} charts/s)`);
        }
        dispatch(w);
      });
      w.on("error", (err) => {
        if (!failed) {
          failed = true;
          for (const wk of workers) wk.terminate();
          rejectPromise(err);
        }
      });
      dispatch(w);
    }
  });

  saveKeizCache(cachePath, modelInfo.modelSha256, modelInfo.modelVersion, entries, seedEntries);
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
  DEFAULT_KEIZ_SEED_PAK_PATH,
  checkAndUpdateKeizModel,
  writeKeizSeedPak,
  loadKeizSeedPak,
  loadKeizCache,
  saveKeizCache,
  inferMissingKeizRecords,
  applyKeizToRecords,
};
