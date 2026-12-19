"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_WALKURE_URL = "http://walkure.net/hakkyou/data/bms.json";
const DEFAULT_WALKURE_CACHE_PATH = path.join(__dirname, ".walkure-cache.json");

function writeAtomicText(destPath, content) {
  const resolved = path.resolve(destPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, content, "utf8");
  try {
    fs.renameSync(tmpPath, resolved);
  } catch {
    fs.copyFileSync(tmpPath, resolved);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

function fmtHoshi(val) {
  if (val === null || val === undefined || val === "") return "";
  const n = Number(val);
  return Number.isFinite(n) ? n.toFixed(2) : "";
}

function parseWalkureJson(rawObj) {
  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
    throw new Error("Invalid walkure bms.json format (expected JSON object)");
  }
  const entriesObj = {};
  for (const val of Object.values(rawObj)) {
    if (!val || typeof val !== "object" || val.type !== "bms") continue;
    const md5 = String(val.md5hash || val.md5 || "").trim().toLowerCase();
    if (!md5) continue;

    const h = val.hoshi && typeof val.hoshi === "object" ? val.hoshi : {};
    const estEasy = fmtHoshi(h.easy);
    const estNormal = fmtHoshi(h.normal);
    const estHard = fmtHoshi(h.hard);
    if (!estEasy && !estNormal && !estHard) continue;

    const diff = val.difficulty && typeof val.difficulty === "object" ? val.difficulty : {};
    const labels = [];
    if (diff.insane !== undefined && diff.insane !== null && String(diff.insane).trim() !== "") {
      labels.push("★" + String(diff.insane).trim());
    }
    if (diff.overjoy !== undefined && diff.overjoy !== null && String(diff.overjoy).trim() !== "") {
      labels.push("★★" + String(diff.overjoy).trim());
    }
    const labelStr = labels.join(",");

    // [labelStr, estEasy, estNormal, estHard] (confidence is always "実測" when present)
    entriesObj[md5] = [labelStr, estEasy, estNormal, estHard];
  }
  return entriesObj;
}

function buildWalkureMap(entriesObj) {
  const map = new Map();
  if (!entriesObj || typeof entriesObj !== "object") return map;
  for (const [md5, arr] of Object.entries(entriesObj)) {
    if (!Array.isArray(arr) || arr.length < 4) continue;
    const label = arr[0] ? String(arr[0]) : "";
    const estEasy = arr[1] ? String(arr[1]) : "";
    const estNormal = arr[2] ? String(arr[2]) : "";
    const estHard = arr[3] ? String(arr[3]) : "";
    map.set(md5, {
      level: label,
      estEasy,
      confEasy: estEasy ? "実測" : "",
      estNormal,
      confNormal: estNormal ? "実測" : "",
      estHard,
      confHard: estHard ? "実測" : "",
    });
  }
  return map;
}

function readWalkureCacheSafe(cachePath) {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const obj = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (
      !obj ||
      obj.version !== 1 ||
      !obj.entries ||
      typeof obj.entries !== "object" ||
      Array.isArray(obj.entries)
    ) {
      return null;
    }
    return obj;
  } catch {
    return null;
  }
}

function saveWalkureCacheSafe(cachePath, payload, logger) {
  try {
    writeAtomicText(cachePath, JSON.stringify(payload));
  } catch (err) {
    if (logger) logger.warn(`Failed to write walkure cache (${cachePath}): ${err.message}`);
  }
}

/**
 * Load walkure estimate table keyed by lowercase MD5.
 * Prefers local JSON cache once created; fetches from network only when cache is missing or refresh=true.
 */
async function loadWalkureMap(options = {}) {
  const sourceUrl = options.sourceUrl || DEFAULT_WALKURE_URL;
  const cachePath = options.cachePath || DEFAULT_WALKURE_CACHE_PATH;
  const refresh = Boolean(options.refresh);
  const logger = options.logger || null;
  const timeoutMs = options.timeoutMs ?? 20000;

  const cached = readWalkureCacheSafe(cachePath);
  if (!refresh && cached) {
    const map = buildWalkureMap(cached.entries);
    if (map.size > 0) {
      if (logger) {
        logger.info(`Loaded ${map.size} walkure estimate entries from local cache (${cachePath}).`);
      }
      return { map, source: "cache", count: map.size, cachePath };
    }
  }

  try {
    const res = await fetch(sourceUrl, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText || ""} from ${sourceUrl}`.trim());
    }
    const rawJson = await res.json();
    const entriesObj = parseWalkureJson(rawJson);
    const map = buildWalkureMap(entriesObj);
    if (map.size === 0) {
      throw new Error("Parsed 0 BMS entries from walkure bms.json");
    }

    saveWalkureCacheSafe(
      cachePath,
      {
        version: 1,
        sourceUrl,
        fetchedAt: Date.now(),
        entries: entriesObj,
      },
      logger
    );

    if (logger) {
      logger.info(`Fetched ${map.size} walkure estimate entries and saved permanent local cache (${cachePath}).`);
    }
    return { map, source: "network", count: map.size, cachePath };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (cached && cached.entries) {
      const map = buildWalkureMap(cached.entries);
      if (map.size > 0) {
        if (logger) {
          logger.warn(
            `Failed to fetch walkure bms.json (${msg}); falling back to local cache (${map.size} entries).`
          );
        }
        return { map, source: "cache-fallback", count: map.size, cachePath };
      }
    }
    if (logger) {
      logger.warn(`Failed to fetch walkure bms.json (${msg}); skipping estimate columns.`);
    }
    return { map: null, source: "none", count: 0, cachePath };
  }
}

function applyWalkureToRecords(records, walkureMap) {
  if (!walkureMap) {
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

  let matched = 0;
  let changed = 0;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const md5 = String(r.md5 || "").trim().toLowerCase();
    const hit = md5 ? walkureMap.get(md5) : undefined;

    const nextEst = hit ? hit.estNormal : "";
    const nextLv = hit ? hit.level : "";
    const nextConf = hit ? hit.confNormal : "";
    const nextEasy = hit ? hit.estEasy : "";
    const nextEasyConf = hit ? hit.confEasy : "";
    const nextHard = hit ? hit.estHard : "";
    const nextHardConf = hit ? hit.confHard : "";
    if (hit) matched++;

    if (
      (r.bmsir_est_level || "") !== nextEst ||
      (r.bmsir_level || "") !== nextLv ||
      (r.bmsir_confidence || "") !== nextConf ||
      (r.est_easy || "") !== nextEasy ||
      (r.est_easy_conf || "") !== nextEasyConf ||
      (r.est_hard || "") !== nextHard ||
      (r.est_hard_conf || "") !== nextHardConf
    ) {
      changed++;
    }
    r.bmsir_est_level = nextEst;
    r.bmsir_level = nextLv;
    r.bmsir_confidence = nextConf;
    r.est_easy = nextEasy;
    r.est_easy_conf = nextEasyConf;
    r.est_hard = nextHard;
    r.est_hard_conf = nextHardConf;
  }

  return { matched, changed };
}

module.exports = {
  DEFAULT_WALKURE_URL,
  DEFAULT_WALKURE_CACHE_PATH,
  parseWalkureJson,
  loadWalkureMap,
  applyWalkureToRecords,
};
