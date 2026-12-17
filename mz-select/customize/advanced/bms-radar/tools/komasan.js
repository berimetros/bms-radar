"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_KOMASAN_URL = "https://komasan.xyz/bms-tool/estimate/";
const DEFAULT_KOMASAN_CACHE_PATH = path.join(__dirname, ".komasan-cache.json");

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

function normalizeTitleKey(title) {
  return String(title || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function parseKomasanHtml(html) {
  if (typeof html !== "string" || !html) {
    throw new Error("Empty HTML response from komasan estimate page");
  }
  const m = html.match(/data\s*=\s*(\{"data"\s*:\s*\[[\s\S]*?\]\})/);
  if (!m) {
    throw new Error("Could not find embedded data JSON in komasan HTML");
  }
  const parsed = JSON.parse(m[1]);
  if (!parsed || !Array.isArray(parsed.data)) {
    throw new Error("Invalid komasan data format (expected data array)");
  }

  const entries = [];
  for (let i = 0; i < parsed.data.length; i++) {
    const d = parsed.data[i];
    if (!Array.isArray(d) || d.length < 16) continue;
    const label = String(d[0] || "").trim();
    const title = String(d[1] || "").trim();
    const easyNum = Number(d[2]);
    const normalNum = Number(d[3]);
    const hardNum = Number(d[4]);
    if (!title || !Number.isFinite(normalNum)) continue;
    const estEasy = Number.isFinite(easyNum) ? easyNum.toFixed(2) : "";
    const estNormal = normalNum.toFixed(2);
    const estHard = Number.isFinite(hardNum) ? hardNum.toFixed(2) : "";
    // ut1(d[13]), ut2(d[14]), ut3(d[15]) == 1 marks red-highlighted (uncertain/low-sample) -> "中", else "実測"
    const confEasy = estEasy ? (Number(d[13]) === 1 ? "中" : "実測") : "";
    const confNormal = Number(d[14]) === 1 ? "中" : "実測";
    const confHard = estHard ? (Number(d[15]) === 1 ? "中" : "実測") : "";
    entries.push([label, title, estEasy, confEasy, estNormal, confNormal, estHard, confHard]);
  }
  return entries;
}

function readKomasanCacheSafe(cachePath) {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const obj = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (!obj || obj.version !== 2 || !Array.isArray(obj.entries) || obj.entries.length === 0) {
      return null;
    }
    return obj;
  } catch {
    return null;
  }
}

function saveKomasanCacheSafe(cachePath, payload, logger) {
  try {
    writeAtomicText(cachePath, JSON.stringify(payload));
  } catch (err) {
    if (logger) logger.warn(`Failed to write komasan cache (${cachePath}): ${err.message}`);
  }
}

/**
 * Load komasan estimate table entries.
 * Always prefers the local JSON cache once created; fetches from network only when cache is missing or refresh=true.
 */
async function loadKomasanData(options = {}) {
  const sourceUrl = options.sourceUrl || DEFAULT_KOMASAN_URL;
  const cachePath = options.cachePath || DEFAULT_KOMASAN_CACHE_PATH;
  const refresh = Boolean(options.refresh);
  const logger = options.logger || null;
  const timeoutMs = options.timeoutMs ?? 25000;

  const cached = readKomasanCacheSafe(cachePath);
  if (!refresh && cached) {
    if (logger) {
      logger.info(`Loaded ${cached.entries.length} komasan estimate entries from local cache (${cachePath}).`);
    }
    return { entries: cached.entries, source: "cache", count: cached.entries.length, cachePath };
  }

  try {
    const res = await fetch(sourceUrl, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "text/html,application/xhtml+xml" },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText || ""} from ${sourceUrl}`.trim());
    }
    const html = await res.text();
    const entries = parseKomasanHtml(html);
    if (entries.length === 0) {
      throw new Error("Parsed 0 entries from komasan HTML");
    }

    saveKomasanCacheSafe(
      cachePath,
      {
        version: 2,
        sourceUrl,
        fetchedAt: Date.now(),
        entries,
      },
      logger
    );

    if (logger) {
      logger.info(`Fetched ${entries.length} komasan estimate entries and saved permanent local cache (${cachePath}).`);
    }
    return { entries, source: "network", count: entries.length, cachePath };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (cached) {
      if (logger) {
        logger.warn(
          `Failed to fetch komasan estimate page (${msg}); falling back to local cache (${cached.entries.length} entries).`
        );
      }
      return { entries: cached.entries, source: "cache-fallback", count: cached.entries.length, cachePath };
    }
    if (logger) {
      logger.warn(`Failed to fetch komasan estimate page (${msg}); skipping estimate columns.`);
    }
    return { entries: null, source: "none", count: 0, cachePath };
  }
}

function buildTableHashLookupFromBeatorajaTables(tableDir, logger) {
  const byLabelTitle = new Map();
  if (!tableDir || !fs.existsSync(tableDir)) return byLabelTitle;
  const zlib = require("zlib");
  const ALLOWED_PREFIX = /^(★★|★|sl|st)/;
  try {
    const files = fs.readdirSync(tableDir).filter((f) => f.toLowerCase().endsWith(".bmt"));
    for (let fi = 0; fi < files.length; fi++) {
      const fp = path.join(tableDir, files[fi]);
      try {
        const raw = fs.readFileSync(fp);
        const text = (raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw).toString("utf8");
        const j = JSON.parse(text);
        const tname = String(j.name || "");
        if (/Voting|投票|提案|Rival|リコメンド|Recommend|DP|PMS/i.test(tname)) continue;
        const folders = Array.isArray(j.folder) ? j.folder : [];
        for (let i = 0; i < folders.length; i++) {
          const fld = folders[i];
          const lbl = String(fld.name || "").trim();
          if (!lbl || !ALLOWED_PREFIX.test(lbl)) continue;
          const songs = Array.isArray(fld.songs) ? fld.songs : [];
          for (let k = 0; k < songs.length; k++) {
            const s = songs[k];
            const nt = normalizeTitleKey(s.title);
            if (!nt) continue;
            const md5 = String(s.md5 || "").trim().toLowerCase();
            const sha256 = String(s.sha256 || "").trim().toLowerCase();
            if (!md5 && !sha256) continue;
            const key = `${lbl}\t${nt}`;
            let entry = byLabelTitle.get(key);
            if (!entry) {
              entry = { md5s: [], sha256s: [] };
              byLabelTitle.set(key, entry);
            }
            if (md5 && !entry.md5s.includes(md5)) entry.md5s.push(md5);
            if (sha256 && !entry.sha256s.includes(sha256)) entry.sha256s.push(sha256);
          }
        }
      } catch {
        // skip unreadable .bmt
      }
    }
  } catch (err) {
    if (logger) logger.warn(`Could not read table hash index from beatoraja table dir: ${err.message}`);
  }
  return byLabelTitle;
}

function buildTableHashLookupFromBmzDb(bmzDbPath, logger) {
  const byLabelTitle = new Map();
  if (!bmzDbPath || !fs.existsSync(bmzDbPath)) return byLabelTitle;
  try {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(bmzDbPath, { readOnly: true, timeout: 3000 });
    let hasBmzTables = false;
    let rows = [];
    try {
      const tbls = new Set(
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => String(t.name).toLowerCase())
      );
      if (tbls.has("difficulty_table_entries") && tbls.has("difficulty_tables")) {
        hasBmzTables = true;
        rows = db
          .prepare(
            `SELECT t.symbol AS symbol, e.level AS level, e.title AS title,
                    lower(e.md5) AS md5, lower(e.sha256) AS sha256
             FROM difficulty_table_entries e
             JOIN difficulty_tables t ON e.table_id = t.id
             WHERE t.symbol IN ('★', '★★', 'sl', 'st') AND (e.md5 != '' OR e.sha256 != '')`
          )
          .all();
      }
    } finally {
      db.close();
    }
    if (!hasBmzTables) {
      return buildTableHashLookupFromBeatorajaTables(path.join(path.dirname(bmzDbPath), "table"), logger);
    }
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const lbl = String(r.symbol || "") + String(r.level || "").trim();
      const nt = normalizeTitleKey(r.title);
      if (!lbl || !nt) continue;
      const key = `${lbl}\t${nt}`;
      let entry = byLabelTitle.get(key);
      if (!entry) {
        entry = { md5s: [], sha256s: [] };
        byLabelTitle.set(key, entry);
      }
      if (r.md5 && !entry.md5s.includes(r.md5)) entry.md5s.push(r.md5);
      if (r.sha256 && !entry.sha256s.includes(r.sha256)) entry.sha256s.push(r.sha256);
    }
  } catch (err) {
    if (logger) logger.warn(`Could not read table hash index from DB: ${err.message}`);
  }
  return byLabelTitle;
}

/**
 * Apply komasan estimate entries onto radar CSV records in place.
 * Matches strictly via BMZ DB difficulty table SHA256/MD5; falls back to title match
 * ONLY when no hash mapping existed for that title AND the title is unique across both
 * komasan entries and the local chart records (preventing cross-difficulty false positives).
 */
function applyKomasanToRecords(records, komasanEntries, options = {}) {
  if (!komasanEntries) {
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

  const defaultDb = process.env.APPDATA
    ? path.join(process.env.APPDATA, "BMZ Player", "library.db")
    : "";
  const dbPath = options.bmzDbPath || (defaultDb && fs.existsSync(defaultDb) ? defaultDb : "");
  const tableHashMap = buildTableHashLookupFromBmzDb(dbPath, options.logger || null);

  const bySha256 = new Map();
  const byMd5 = new Map();
  const byTitle = new Map();
  const komasanTitleCounts = new Map();
  const hashResolvedTitles = new Set();

  for (let i = 0; i < komasanEntries.length; i++) {
    const [labelStr, title, estEasy, confEasy, estNormal, confNormal, estHard, confHard] =
      komasanEntries[i];
    const nt = normalizeTitleKey(title);
    if (!nt) continue;
    komasanTitleCounts.set(nt, (komasanTitleCounts.get(nt) || 0) + 1);
    const item = {
      level: labelStr,
      estEasy: estEasy || "",
      confEasy: confEasy || "",
      estNormal: estNormal || "",
      confNormal: confNormal || "",
      estHard: estHard || "",
      confHard: confHard || "",
    };

    if (!byTitle.has(nt)) {
      byTitle.set(nt, item);
    }

    if (tableHashMap.size > 0 && labelStr) {
      const labels = labelStr.split(",");
      for (let j = 0; j < labels.length; j++) {
        const lbl = labels[j].trim();
        if (!lbl) continue;
        const hashes = tableHashMap.get(`${lbl}\t${nt}`);
        if (hashes) {
          hashResolvedTitles.add(nt);
          for (let k = 0; k < hashes.sha256s.length; k++) {
            if (!bySha256.has(hashes.sha256s[k])) {
              bySha256.set(hashes.sha256s[k], item);
            }
          }
          for (let k = 0; k < hashes.md5s.length; k++) {
            if (!byMd5.has(hashes.md5s[k])) {
              byMd5.set(hashes.md5s[k], item);
            }
          }
        }
      }
    }
  }

  // Count how many distinct charts in records share each normalized title
  const recordTitleCounts = new Map();
  for (let i = 0; i < records.length; i++) {
    const nt = normalizeTitleKey(records[i].title);
    if (nt) recordTitleCounts.set(nt, (recordTitleCounts.get(nt) || 0) + 1);
  }

  let matched = 0;
  let changed = 0;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const sha = String(r.sha256 || "").trim().toLowerCase();
    const md5 = String(r.md5 || "").trim().toLowerCase();
    let hit = (sha ? bySha256.get(sha) : undefined) || (md5 ? byMd5.get(md5) : undefined);
    if (!hit && r.title) {
      const nt = normalizeTitleKey(r.title);
      if (
        nt &&
        !hashResolvedTitles.has(nt) &&
        komasanTitleCounts.get(nt) === 1 &&
        recordTitleCounts.get(nt) === 1
      ) {
        hit = byTitle.get(nt);
      }
    }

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
  DEFAULT_KOMASAN_URL,
  DEFAULT_KOMASAN_CACHE_PATH,
  parseKomasanHtml,
  loadKomasanData,
  applyKomasanToRecords,
};
