#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { DatabaseSync } = require("node:sqlite");
const { computeScoresFromRaw } = require("./analyzer");
const { verifyCsvIntegrity } = require("./integrity");

const GUI_CONFIG_PATH = path.join(__dirname, "gui-config.json");

function findSkinDirInBase(skinsBase) {
  if (!skinsBase || !fs.existsSync(skinsBase)) return "";
  for (const name of ["mz-select", "m_select", "m-select"]) {
    const cand = path.join(skinsBase, name);
    if (fs.existsSync(path.join(cand, "customize", "advanced", "bms-radar"))) return cand;
  }
  try {
    for (const ent of fs.readdirSync(skinsBase, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const cand = path.join(skinsBase, ent.name);
      if (fs.existsSync(path.join(cand, "customize", "advanced", "bms-radar"))) return cand;
    }
  } catch {}
  return "";
}

function isBmzDataDir(dirPath) {
  if (!dirPath) return false;
  try {
    return (
      fs.existsSync(path.join(dirPath, "config.toml")) ||
      fs.existsSync(path.join(dirPath, "library.db"))
    );
  } catch {
    return false;
  }
}

function findBmzDataDirFromAncestor(startPath, maxDepth = 3) {
  if (!startPath) return "";
  let cur = startPath;
  try {
    if (fs.existsSync(cur) && fs.statSync(cur).isFile()) {
      cur = path.dirname(cur);
    }
  } catch {}
  for (let i = 0; i <= maxDepth; i++) {
    if (!cur) break;
    if (isBmzDataDir(cur)) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return "";
}

function findBmzDataDirFromTools() {
  let cur = __dirname;
  for (let i = 0; i < 8; i++) {
    if (!cur) break;
    if (isBmzDataDir(cur)) return cur;
    const dataSub = path.join(cur, "data");
    if (isBmzDataDir(dataSub)) return dataSub;
    if (fs.existsSync(path.join(cur, "bmz-player.exe")) && fs.existsSync(dataSub)) {
      return dataSub;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return "";
}

function resolveBmzDataDir(guiCfg, appData) {
  if (guiCfg) {
    if (guiCfg.songDbPath && String(guiCfg.songDbPath).trim()) {
      const cand = path.dirname(String(guiCfg.songDbPath).trim());
      if (isBmzDataDir(cand)) return cand;
    }
    if (guiCfg.skinDir && String(guiCfg.skinDir).trim()) {
      const cand = findBmzDataDirFromAncestor(String(guiCfg.skinDir).trim(), 3);
      if (cand) return cand;
    }
    if (guiCfg.scoreDbPath && String(guiCfg.scoreDbPath).trim()) {
      const cand = findBmzDataDirFromAncestor(String(guiCfg.scoreDbPath).trim(), 3);
      if (cand) return cand;
    }
  }
  const detected = findBmzDataDirFromTools();
  if (detected) return detected;
  return path.join(appData, "BMZ Player");
}

function detectDefaultRadarDir(guiCfg, engine, songDbPath, bmzDataDir) {
  if (guiCfg && guiCfg.skinDir && String(guiCfg.skinDir).trim()) {
    return path.join(String(guiCfg.skinDir).trim(), "customize", "advanced", "bms-radar", "data");
  }
  if (guiCfg && guiCfg.csvPath && String(guiCfg.csvPath).trim()) {
    return path.dirname(String(guiCfg.csvPath).trim());
  }
  const legacyData = path.resolve(__dirname, "..", "data");
  if (
    path.basename(path.resolve(__dirname, "..")).toLowerCase() === "bms-radar" &&
    fs.existsSync(legacyData)
  ) {
    return legacyData;
  }
  if (engine === "beatoraja" && songDbPath) {
    const s = findSkinDirInBase(path.join(path.dirname(songDbPath), "skin"));
    if (s) return path.join(s, "customize", "advanced", "bms-radar", "data");
  }
  const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Roaming");
  const baseBmz = bmzDataDir || resolveBmzDataDir(guiCfg, appData);
  const bm = findSkinDirInBase(path.join(baseBmz, "skins"));
  if (bm) return path.join(bm, "customize", "advanced", "bms-radar", "data");
  if (baseBmz !== path.join(appData, "BMZ Player")) {
    const appBm = findSkinDirInBase(path.join(appData, "BMZ Player", "skins"));
    if (appBm) return path.join(appBm, "customize", "advanced", "bms-radar", "data");
  }
  return path.join(baseBmz, "skins", "mz-select", "customize", "advanced", "bms-radar", "data");
}

function findBeatorajaRootFromTools() {
  let cur = __dirname;
  for (let i = 0; i < 8; i++) {
    if (!cur) break;
    if (
      fs.existsSync(path.join(cur, "config_sys.json")) ||
      fs.existsSync(path.join(cur, "songdata.db"))
    ) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return "";
}

function countScoreDbPlays(dbPath) {
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 });
    const tbls = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => String(t.name).toLowerCase())
    );
    if (tbls.has("score_history")) {
      const row = db
        .prepare("SELECT COUNT(*) AS cnt FROM score_history WHERE autoplay = 0 AND assist_mask = 0 AND clear_type != 'NoPlay'")
        .get();
      return Number(row && row.cnt) || 0;
    }
    if (tbls.has("score")) {
      const row = db.prepare("SELECT COUNT(*) AS cnt FROM score WHERE playcount > 0").get();
      return Number(row && row.cnt) || 0;
    }
    return 0;
  } catch {
    return -1;
  } finally {
    try { if (db) db.close(); } catch {}
  }
}

function findLatestScoreDbInDir(searchRoot) {
  if (!searchRoot || !fs.existsSync(searchRoot)) return "";
  const cands = [];
  try {
    for (const ent of fs.readdirSync(searchRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const dbPath = path.join(searchRoot, ent.name, "score.db");
      if (fs.existsSync(dbPath)) {
        const st = fs.statSync(dbPath);
        cands.push({
          name: ent.name,
          path: dbPath,
          size: st.size || 0,
          mtimeMs: st.mtimeMs || 0,
          plays: countScoreDbPlays(dbPath),
        });
      }
    }
  } catch {}
  if (cands.length === 0) return "";
  if (cands.length === 1) return cands[0].path;
  cands.sort((a, b) => {
    const aHas = a.plays > 0 ? 1 : 0;
    const bHas = b.plays > 0 ? 1 : 0;
    if (aHas !== bHas) return bHas - aHas;
    if (aHas && bHas) {
      if (a.plays !== b.plays) return b.plays - a.plays;
      if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs;
      return b.size - a.size;
    }
    if (a.size !== b.size) return b.size - a.size;
    return b.mtimeMs - a.mtimeMs;
  });
  return cands[0].path;
}

function loadSharedGuiConfig() {
  try {
    if (fs.existsSync(GUI_CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(GUI_CONFIG_PATH, "utf8"));
    }
  } catch {}
  return null;
}

function detectDefaultEnv() {
  const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Roaming");
  const guiCfg = loadSharedGuiConfig();
  const autoBeatorajaRoot = findBeatorajaRootFromTools();
  const bmzDataDir = resolveBmzDataDir(guiCfg, appData);
  const engine =
    guiCfg && (guiCfg.engine === "beatoraja" || guiCfg.engine === "bmz")
      ? guiCfg.engine
      : autoBeatorajaRoot
      ? "beatoraja"
      : "bmz";

  let songDbPath = guiCfg && guiCfg.songDbPath ? String(guiCfg.songDbPath).trim() : "";
  if (!songDbPath) {
    songDbPath =
      engine === "beatoraja" && autoBeatorajaRoot
        ? path.join(autoBeatorajaRoot, "songdata.db")
        : path.join(bmzDataDir, "library.db");
  }

  let scoreDbPath = guiCfg && guiCfg.scoreDbPath ? String(guiCfg.scoreDbPath).trim() : "";
  if (!scoreDbPath) {
    if (engine === "beatoraja") {
      const bRoot = songDbPath ? path.dirname(songDbPath) : autoBeatorajaRoot;
      scoreDbPath = findLatestScoreDbInDir(path.join(bRoot, "player"));
    } else {
      scoreDbPath = findLatestScoreDbInDir(path.join(bmzDataDir, "profiles"));
    }
  }
  if (!scoreDbPath) {
    scoreDbPath = path.join(bmzDataDir, "profiles", "default", "score.db");
  }
  const radarDir = detectDefaultRadarDir(guiCfg, engine, songDbPath, bmzDataDir);
  return { engine, songDbPath, scoreDbPath, radarDir, bmzDataDir };
}

const DEFAULT_ENV = detectDefaultEnv();
const MZ_SELECT_DIR = DEFAULT_ENV.radarDir;
const DEFAULT_OUT_HTML = path.join(__dirname, "play-report.html");

const BPM_BANDS = [
  { key: "b_lt100", label: "~99", min: 0, max: 100 },
  { key: "b_100", label: "100-109", min: 100, max: 110 },
  { key: "b_110", label: "110-119", min: 110, max: 120 },
  { key: "b_120", label: "120-129", min: 120, max: 130 },
  { key: "b_130", label: "130-139", min: 130, max: 140 },
  { key: "b_140", label: "140-149", min: 140, max: 150 },
  { key: "b_150", label: "150-159", min: 150, max: 160 },
  { key: "b_160", label: "160-169", min: 160, max: 170 },
  { key: "b_170", label: "170-179", min: 170, max: 180 },
  { key: "b_180", label: "180-189", min: 180, max: 190 },
  { key: "b_190", label: "190-199", min: 190, max: 200 },
  { key: "b_200", label: "200-209", min: 200, max: 210 },
  { key: "b_210", label: "210-219", min: 210, max: 220 },
  { key: "b_220", label: "220-229", min: 220, max: 230 },
  { key: "b_230", label: "230-239", min: 230, max: 240 },
  { key: "b_240p", label: "240+", min: 240, max: Infinity },
];

function getBpmBandKey(bpm) {
  if (!Number.isFinite(bpm) || bpm <= 0) return null;
  for (let i = 0; i < BPM_BANDS.length; i++) {
    if (bpm >= BPM_BANDS[i].min && bpm < BPM_BANDS[i].max) return BPM_BANDS[i].key;
  }
  return BPM_BANDS[BPM_BANDS.length - 1].key;
}

const AXES = [
  { key: "notes", label: "物量", color: "#7cc8ff" },
  { key: "peak", label: "瞬間密度", color: "#ff7e8a" },
  { key: "axis", label: "軸", color: "#b6f06c" },
  { key: "delay", label: "ディレイ", color: "#6beae6" },
  { key: "scratch", label: "スクラッチ", color: "#f691d4" },
  { key: "gimmick", label: "ギミック", color: "#c29dff" },
  { key: "ln", label: "LN", color: "#7be5ac" },
  { key: "jack", label: "縦連", color: "#f8e273" },
  { key: "gachi", label: "ガチ押し", color: "#ff9b63" },
  { key: "chord", label: "同時押し", color: "#ffc273" },
];

const LAMP_RANK = {
  NoPlay: 0,
  Failed: 1,
  AssistEasy: 2,
  LightAssistEasy: 2,
  Easy: 3,
  Normal: 4,
  Hard: 5,
  ExHard: 6,
  FullCombo: 7,
  Perfect: 8,
  Max: 9,
};

const LAMP_LABEL = {
  0: "NOPLAY",
  1: "FAILED",
  2: "ASSIST",
  3: "EASY",
  4: "NORMAL",
  5: "HARD",
  6: "EX-HARD",
  7: "FC",
  8: "PERFECT",
  9: "MAX",
};

function parseCsvRow(line) {
  const out = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') {
        inQ = false;
      } else {
        cur += c;
      }
    } else {
      if (c === '"') inQ = true;
      else if (c === ",") {
        out.push(cur);
        cur = "";
      } else cur += c;
    }
  }
  out.push(cur);
  return out;
}

function parseEstNum(str) {
  if (!str) return null;
  const s = String(str).trim();
  const stM = s.match(/^st(-?\d+(?:\.\d+)?)$/i);
  if (stM) {
    const v = Number(stM[1]);
    return Number.isFinite(v) ? v : null;
  }
  const slM = s.match(/^sl(-?\d+(?:\.\d+)?)$/i);
  if (slM) {
    const v = Number(slM[1]);
    return Number.isFinite(v) ? +(v - 13).toFixed(2) : null;
  }
  const srM = s.match(/^sr(-?\d+(?:\.\d+)?)$/i);
  if (srM) {
    const v = Number(srM[1]);
    return Number.isFinite(v) ? +(v - 26).toFixed(2) : null;
  }
  const m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const v = Number(m[0]);
  return Number.isFinite(v) ? v : null;
}

function loadRadarCsv(csvPath) {
  const bySha = new Map();
  if (!fs.existsSync(csvPath)) return bySha;
  const text = fs.readFileSync(csvPath, "utf8");
  const lines = text.split(/\r?\n/);
  if (lines.length < 2) return bySha;
  const hdrLine = lines[0].charCodeAt(0) === 0xfeff ? lines[0].slice(1) : lines[0];
  const hdr = parseCsvRow(hdrLine);
  const col = Object.fromEntries(hdr.map((k, i) => [k, i]));

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const row = parseCsvRow(line);
    const sha = (row[col.sha256] || "").trim().toLowerCase();
    if (!sha) continue;
    if (bySha.has(sha)) continue;

    const scores = {};
    const raw = {};
    let hasRaw = false;
    for (const ax of AXES) {
      const n = Number(row[col[ax.key]]);
      scores[ax.key] = Number.isFinite(n) ? n : 0;
      const rawCol = col["raw_" + ax.key];
      const rv = rawCol !== undefined ? Number(row[rawCol]) : NaN;
      if (Number.isFinite(rv)) {
        raw[ax.key] = rv;
        hasRaw = true;
      } else {
        raw[ax.key] = 0;
      }
    }
    let tampered = false;
    if (hasRaw) {
      const expected = computeScoresFromRaw(raw);
      for (const ax of AXES) {
        const sc = scores[ax.key] || 0;
        const exp = expected[ax.key] || 0;
        if (Math.abs(exp - sc) > 1) {
          // Account for toFixed(4) serialization rounding (+/- 0.00005) on steep low-end curves (e.g. jack pCore=0.26)
          const rawLo = { ...raw, [ax.key]: Math.max(0, (raw[ax.key] || 0) - 0.000055) };
          const rawHi = { ...raw, [ax.key]: (raw[ax.key] || 0) + 0.000055 };
          const expLo = computeScoresFromRaw(rawLo)[ax.key] || 0;
          const expHi = computeScoresFromRaw(rawHi)[ax.key] || 0;
          const lo = Math.min(expLo, expHi, exp) - 1;
          const hi = Math.max(expLo, expHi, exp) + 1;
          if (sc < lo || sc > hi) {
            tampered = true;
            break;
          }
        }
      }
    }
    const estNorm = parseEstNum(row[col.bmsir_est_level]);
    const estEasy = parseEstNum(row[col.est_easy]);
    const estHard = parseEstNum(row[col.est_hard]);

    bySha.set(sha, {
      sha256: sha,
      md5: (row[col.md5] || "").trim().toLowerCase(),
      title: row[col.title] || "",
      level: row[col.level] || "",
      notes_count: Number(row[col.notes_count]) || 0,
      duration_sec: Number(row[col.duration_sec]) || 0,
      scores,
      tampered,
      est: {
        normal: estNorm,
        easy: estEasy !== null ? estEasy : estNorm,
        hard: estHard !== null ? estHard : estNorm,
        conf: (row[col.bmsir_confidence] || "").trim(),
      },
    });
  }
  return bySha;
}

function loadEstOverlay(csvPath) {
  const map = new Map();
  if (!fs.existsSync(csvPath)) return map;
  const text = fs.readFileSync(csvPath, "utf8");
  const lines = text.split(/\r?\n/);
  if (lines.length < 2) return map;
  const hdrLine = lines[0].charCodeAt(0) === 0xfeff ? lines[0].slice(1) : lines[0];
  const hdr = parseCsvRow(hdrLine);
  const col = Object.fromEntries(hdr.map((k, i) => [k, i]));
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const row = parseCsvRow(line);
    const sha = (row[col.sha256] || "").trim().toLowerCase();
    if (!sha || map.has(sha)) continue;
    const estNorm = parseEstNum(row[col.est_level !== undefined ? col.est_level : col.bmsir_est_level]);
    const estEasy = parseEstNum(row[col.est_easy]);
    const estHard = parseEstNum(row[col.est_hard]);
    if (estNorm === null && estEasy === null && estHard === null) continue;
    const confCol = col.est_confidence !== undefined ? col.est_confidence : col.bmsir_confidence;
    map.set(sha, {
      normal: estNorm !== null ? estNorm : estEasy !== null ? estEasy : estHard,
      easy: estEasy !== null ? estEasy : estNorm,
      hard: estHard !== null ? estHard : estNorm,
      conf: (row[confCol] || "").trim(),
    });
  }
  return map;
}

function loadBpmMapFromBmzDb(bmzDbPath) {
  const map = new Map();
  if (!bmzDbPath || !fs.existsSync(bmzDbPath)) return map;
  const db = new DatabaseSync(bmzDbPath, { readOnly: true, timeout: 5000 });
  try {
    const tbls = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => String(t.name).toLowerCase())
    );
    if (tbls.has("charts")) {
      const rows = db
        .prepare(
          `SELECT lower(c.sha256) AS sha256,
                  COALESCE(NULLIF(a.main_bpm, 0), NULLIF(c.initial_bpm, 0), 0) AS main_bpm
           FROM charts c
           LEFT JOIN chart_analysis a ON a.chart_id = c.id
           WHERE c.sha256 != ''`
        )
        .all();
      for (let i = 0; i < rows.length; i++) {
        const sha = rows[i].sha256;
        const bpm = Number(rows[i].main_bpm);
        if (sha && Number.isFinite(bpm) && bpm > 0 && !map.has(sha)) {
          map.set(sha, bpm);
        }
      }
    } else if (tbls.has("song")) {
      const rows = db
        .prepare("SELECT lower(sha256) AS sha256, minbpm, maxbpm FROM song WHERE sha256 IS NOT NULL AND sha256 != ''")
        .all();
      for (let i = 0; i < rows.length; i++) {
        const sha = rows[i].sha256;
        if (!sha || map.has(sha)) continue;
        const minB = Number(rows[i].minbpm);
        const maxB = Number(rows[i].maxbpm);
        let bpm = 0;
        if (Number.isFinite(minB) && minB >= 10 && minB <= 1000) {
          if (Number.isFinite(maxB) && maxB >= minB && maxB <= 1000) {
            bpm = maxB <= minB * 1.5 ? maxB : minB;
          } else {
            bpm = minB;
          }
        } else if (Number.isFinite(maxB) && maxB >= 10 && maxB <= 1000) {
          bpm = maxB;
        }
        if (bpm > 0) map.set(sha, bpm);
      }
    }
  } catch (err) {
    console.warn(`[WARN] Could not read BPM map from ${bmzDbPath}: ${err.message}`);
  } finally {
    db.close();
  }
  return map;
}

function splitBeatorajaFolderLabel(folderName) {
  const s = String(folderName || "").trim();
  if (!s) return null;
  const m = s.match(/^(★★|◆◆|★|☆|▼|▽|◆|st|sl|sn|so|sr|ln)\s*(.+)$/i);
  if (!m) return null;
  let sym = m[1];
  if (/^(st|sl|sn|so|sr|ln)$/i.test(sym)) sym = sym.toLowerCase();
  const lv = m[2].trim();
  if (!lv) return null;
  return { sym, lv };
}

function loadTableLabelMapsFromBmzDb(bmzDbPath) {
  const bySha = new Map();
  const byMd5 = new Map();
  const skillSha = new Set();
  const skillMd5 = new Set();
  if (!bmzDbPath || !fs.existsSync(bmzDbPath)) return { bySha, byMd5, skillSha, skillMd5 };

  const SYM_PRIORITY = {
    so: 1,
    sn: 2,
    st: 3,
    sl: 4,
    "★★": 5,
    "★": 6,
    "▼": 7,
    sr: 8,
    "◆◆": 9,
    "◆": 10,
    ln: 11,
    "▽": 12,
    "☆": 13,
  };

  const getPriority = (sym, tableName) => {
    const s = String(sym || "").trim();
    const tn = String(tableName || "");
    if (!s) return 999;
    if (s === "E★" || s === "H★") return 999;
    if (/DP|PMS|Rival|リコメンド|Recommend|Voting|投票|提案/i.test(tn)) return 999;
    if (/^DP|^P●|^PLv|^●|^⑤|^4UE|^6UE/.test(s)) return 999;
    if (SYM_PRIORITY[s] !== undefined) return SYM_PRIORITY[s];
    return 50;
  };

  // Official tables eligible for Player Skill Top 20 calculation:
  // 発狂BMS難易度表(★), 第三期Overjoy(★★), Stellaverse(st,sl,sn,so,sr), LN難易度表(◆,◆◆), Luminous(ln)
  const isSkillEligibleTable = (sym, tableName) => {
    const s = String(sym || "").trim();
    const tn = String(tableName || "");
    if (/DP|PMS|Rival|リコメンド|Recommend|Voting|投票|提案|推薦/i.test(tn)) return false;
    if (s === "st" || s === "sl" || s === "sn" || s === "so" || s === "sr") return true;
    if (s === "★" && /発狂/.test(tn)) return true;
    if (s === "★★" && /Overjoy/i.test(tn)) return true;
    if ((s === "◆" || s === "◆◆") && /LN/i.test(tn)) return true;
    if (s.toLowerCase() === "ln" && /Luminous/i.test(tn)) return true;
    return false;
  };

  const rawSha = new Map();
  const rawMd5 = new Map();
  const addEntry = (map, key, prio, sym, label) => {
    if (!key) return;
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    if (arr.some((x) => x.label === label || x.sym === sym)) return;
    arr.push({ prio, sym, label });
  };

  let loadedFromBmz = false;
  const db = new DatabaseSync(bmzDbPath, { readOnly: true, timeout: 5000 });
  try {
    const tbls = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => String(t.name).toLowerCase())
    );
    if (tbls.has("difficulty_table_entries") && tbls.has("difficulty_tables")) {
      loadedFromBmz = true;
      const rows = db
        .prepare(
          `SELECT t.name AS tname, t.symbol AS symbol, e.level AS level,
                  lower(e.sha256) AS sha256, lower(e.md5) AS md5
           FROM difficulty_table_entries e
           JOIN difficulty_tables t ON e.table_id = t.id
           WHERE t.symbol != '' AND e.level != ''`
        )
        .all();

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const prio = getPriority(r.symbol, r.tname);
        if (prio >= 999) continue;
        const sym = String(r.symbol).trim();
        const lv = String(r.level).trim();
        if (!lv) continue;
        const label = sym + lv;
        addEntry(rawSha, r.sha256, prio, sym, label);
        addEntry(rawMd5, r.md5, prio, sym, label);
        if (isSkillEligibleTable(sym, r.tname)) {
          if (r.sha256) skillSha.add(r.sha256);
          if (r.md5) skillMd5.add(r.md5);
        }
      }
    }
  } catch (err) {
    console.warn(`[WARN] Could not read table labels from ${bmzDbPath}: ${err.message}`);
  } finally {
    db.close();
  }

  if (!loadedFromBmz) {
    // Fallback for beatoraja / LR2oraja: read table/*.bmt (gzip JSON) next to songdata.db
    const tableDir = path.join(path.dirname(bmzDbPath), "table");
    if (fs.existsSync(tableDir)) {
      try {
        const files = fs.readdirSync(tableDir).filter((f) => f.toLowerCase().endsWith(".bmt"));
        for (let fi = 0; fi < files.length; fi++) {
          const fp = path.join(tableDir, files[fi]);
          try {
            const raw = fs.readFileSync(fp);
            const txt = (raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw).toString("utf8");
            const j = JSON.parse(txt);
            const tname = String(j.name || "");
            const folders = Array.isArray(j.folder) ? j.folder : [];
            for (let i = 0; i < folders.length; i++) {
              const fld = folders[i];
              const parsed = splitBeatorajaFolderLabel(fld.name);
              if (!parsed) continue;
              const prio = getPriority(parsed.sym, tname);
              if (prio >= 999) continue;
              const label = parsed.sym + parsed.lv;
              const eligible = isSkillEligibleTable(parsed.sym, tname);
              const songs = Array.isArray(fld.songs) ? fld.songs : [];
              for (let k = 0; k < songs.length; k++) {
                const s = songs[k];
                const sha = String(s.sha256 || "").trim().toLowerCase();
                const md5 = String(s.md5 || "").trim().toLowerCase();
                if (sha) addEntry(rawSha, sha, prio, parsed.sym, label);
                if (md5) addEntry(rawMd5, md5, prio, parsed.sym, label);
                if (eligible) {
                  if (sha) skillSha.add(sha);
                  if (md5) skillMd5.add(md5);
                }
              }
            }
          } catch {
            // skip unreadable .bmt
          }
        }
      } catch (err) {
        console.warn(`[WARN] Could not read beatoraja table dir ${tableDir}: ${err.message}`);
      }
    }
  }

  for (const [k, arr] of rawSha.entries()) {
    arr.sort((a, b) => a.prio - b.prio);
    bySha.set(k, arr);
  }
  for (const [k, arr] of rawMd5.entries()) {
    arr.sort((a, b) => a.prio - b.prio);
    byMd5.set(k, arr);
  }
  return { bySha, byMd5, skillSha, skillMd5 };
}

function resolveTableLabels(sha, md5, tableLabels) {
  const a = sha && tableLabels.bySha.has(sha) ? tableLabels.bySha.get(sha) : null;
  const b = md5 && tableLabels.byMd5.has(md5) ? tableLabels.byMd5.get(md5) : null;
  if (!a && !b) return [];
  if (a && !b) return a.slice(0, 4).map((x) => x.label);
  if (!a && b) return b.slice(0, 4).map((x) => x.label);

  const merged = [];
  const seenLabel = new Set();
  const seenSym = new Set();
  const combined = a.concat(b).sort((x, y) => x.prio - y.prio);
  for (let i = 0; i < combined.length && merged.length < 4; i++) {
    const it = combined[i];
    if (seenLabel.has(it.label) || seenSym.has(it.sym)) continue;
    seenLabel.add(it.label);
    seenSym.add(it.sym);
    merged.push(it.label);
  }
  return merged;
}

const BEATORAJA_CLEAR_TO_TYPE = [
  "NoPlay",
  "Failed",
  "AssistEasy",
  "LightAssistEasy",
  "Easy",
  "Normal",
  "Hard",
  "ExHard",
  "FullCombo",
  "Perfect",
  "Max",
];

function mapBeatorajaClearType(clearInt) {
  const idx = Number(clearInt) || 0;
  if (idx >= 0 && idx < BEATORAJA_CLEAR_TO_TYPE.length) {
    return BEATORAJA_CLEAR_TO_TYPE[idx];
  }
  return idx > 0 ? "Failed" : "NoPlay";
}

function loadBeatorajaScoreDb(db, scoreDbPath) {
  // 1. Player stats & daily keystrokes diff from `player` table
  let playerStats = { play_count: 0, clear_count: 0, playtime_seconds: 0 };
  const dailyKeystrokesOverride = new Map();
  try {
    const pRows = db
      .prepare(
        `SELECT date, playcount, clear, epg, lpg, egr, lgr, egd, lgd, ebd, lbd, epr, lpr, playtime
         FROM player
         WHERE date > 0
         ORDER BY date ASC`
      )
      .all();
    if (pRows.length > 0) {
      const last = pRows[pRows.length - 1];
      playerStats = {
        play_count: Number(last.playcount) || 0,
        clear_count: Number(last.clear) || 0,
        playtime_seconds: Number(last.playtime) || 0,
      };
      let prevKeys = 0;
      for (let i = 0; i < pRows.length; i++) {
        const pr = pRows[i];
        const totalKeys =
          (Number(pr.epg) || 0) +
          (Number(pr.lpg) || 0) +
          (Number(pr.egr) || 0) +
          (Number(pr.lgr) || 0) +
          (Number(pr.egd) || 0) +
          (Number(pr.lgd) || 0) +
          (Number(pr.ebd) || 0) +
          (Number(pr.lbd) || 0) +
          (Number(pr.epr) || 0) +
          (Number(pr.lpr) || 0);
        const diff = i === 0 ? 0 : Math.max(0, totalKeys - prevKeys);
        prevKeys = totalKeys;
        const dt = Number(pr.date) || 0;
        if (dt > 1500000000 && dt < 2200000000 && diff > 0) {
          const ymd = formatLocalDate(dt);
          dailyKeystrokesOverride.set(ymd, (dailyKeystrokesOverride.get(ymd) || 0) + diff);
        }
      }
    }
  } catch (err) {
    console.warn(`[WARN] Could not read beatoraja player table: ${err.message}`);
  }

  // 2. Best per-chart records from `score` table (mode 0/1/2 = normal/CN/HCN)
  const scoreRows = db
    .prepare(
      `SELECT lower(sha256) AS sha256, mode, clear,
              epg, lpg, egr, lgr, egd, lgd, ebd, lbd, epr, lpr, ems, lms,
              notes, combo, minbp, playcount, clearcount, date
       FROM score
       WHERE mode IN (0, 1, 2) AND clear > 0 AND sha256 != ''`
    )
    .all();

  const beatorajaBest = new Map();
  for (let i = 0; i < scoreRows.length; i++) {
    const r = scoreRows[i];
    const sha = r.sha256;
    if (!sha) continue;
    const clearType = mapBeatorajaClearType(r.clear);
    const lamp = LAMP_RANK[clearType] || 1;
    const totalNotes = Number(r.notes) || 0;
    const epg = Number(r.epg) || 0;
    const lpg = Number(r.lpg) || 0;
    const egr = Number(r.egr) || 0;
    const lgr = Number(r.lgr) || 0;
    const egd = Number(r.egd) || 0;
    const lgd = Number(r.lgd) || 0;
    const ebd = Number(r.ebd) || 0;
    const lbd = Number(r.lbd) || 0;
    const epr = Number(r.epr) || 0;
    const lpr = Number(r.lpr) || 0;
    const ems = Number(r.ems) || 0;
    const lms = Number(r.lms) || 0;
    const ex = (epg + lpg) * 2 + (egr + lgr);
    const rate = totalNotes > 0 ? (ex / (totalNotes * 2)) * 100 : 0;
    const rawBp = Number(r.minbp);
    const bp = Number.isFinite(rawBp) && rawBp >= 0 && rawBp < 2147483647 ? rawBp : -1;
    const fNonPg = egr + egd + ebd + ems;
    const sNonPg = lgr + lgd + lbd + lms;
    const fAll = epg + fNonPg;
    const sAll = lpg + sNonPg;
    const bpEligible = bp >= 0 && (lamp >= 3 || (totalNotes > 0 && fAll + sAll >= totalNotes * 0.85));
    const playedAt = Number(r.date) || 0;

    let entry = beatorajaBest.get(sha);
    if (!entry) {
      entry = {
        sha256: sha,
        playCount: Number(r.playcount) || 1,
        clearCount: Number(r.clearcount) || (lamp >= 3 ? 1 : 0),
        bestLamp: lamp,
        bestEx: ex,
        bestRate: rate,
        minBp: bp >= 0 ? bp : Number.POSITIVE_INFINITY,
        bpEligible,
        totalNotes,
        lastPlayed: playedAt,
        fNonPg,
        sNonPg,
        fAll,
        sAll,
      };
      beatorajaBest.set(sha, entry);
    } else {
      entry.playCount += Number(r.playcount) || 0;
      entry.clearCount += Number(r.clearcount) || 0;
      if (lamp > entry.bestLamp) entry.bestLamp = lamp;
      if (ex > entry.bestEx) {
        entry.bestEx = ex;
        entry.bestRate = rate;
        entry.fNonPg = fNonPg;
        entry.sNonPg = sNonPg;
        entry.fAll = fAll;
        entry.sAll = sAll;
      }
      if (bpEligible) {
        entry.bpEligible = true;
        if (bp < entry.minBp) entry.minBp = bp;
      } else if (bp >= 0 && !entry.bpEligible && bp < entry.minBp) {
        entry.minBp = bp;
      }
      if (totalNotes > entry.totalNotes) entry.totalNotes = totalNotes;
      if (playedAt > entry.lastPlayed) entry.lastPlayed = playedAt;
    }
  }

  // 3. Optional scoredatalog.db for detailed timing on logged plays
  const playerDir = path.dirname(scoreDbPath);
  const dataLogMap = new Map();
  const scoreDataLogPath = path.join(playerDir, "scoredatalog.db");
  if (fs.existsSync(scoreDataLogPath)) {
    try {
      const ddb = new DatabaseSync(scoreDataLogPath, { readOnly: true, timeout: 3000 });
      try {
        const drows = ddb
          .prepare(
            `SELECT lower(sha256) AS sha256, date, notes,
                    epg, lpg, egr, lgr, egd, lgd, ebd, lbd, epr, lpr, ems, lms
             FROM scoredatalog
             WHERE mode IN (0, 1, 2) AND sha256 != ''`
          )
          .all();
        for (let i = 0; i < drows.length; i++) {
          const dr = drows[i];
          dataLogMap.set(`${dr.sha256}:${dr.date}`, dr);
        }
      } finally {
        ddb.close();
      }
    } catch {
      // ignore optional scoredatalog.db read errors
    }
  }

  // 4. Build chronological play/update rows from scorelog.db (or fallback to score.db)
  const rows = [];
  const scoreLogPath = path.join(playerDir, "scorelog.db");
  if (fs.existsSync(scoreLogPath)) {
    try {
      const ldb = new DatabaseSync(scoreLogPath, { readOnly: true, timeout: 3000 });
      try {
        const lrows = ldb
          .prepare(
            `SELECT lower(sha256) AS sha256, clear, score, combo, minbp, date
             FROM scorelog
             WHERE mode IN (0, 1, 2) AND clear > 0 AND sha256 != ''
             ORDER BY date ASC`
          )
          .all();
        for (let i = 0; i < lrows.length; i++) {
          const lr = lrows[i];
          const best = beatorajaBest.get(lr.sha256);
          const dl = dataLogMap.get(`${lr.sha256}:${lr.date}`);
          const totalNotes = dl ? Number(dl.notes) || 0 : best ? best.totalNotes : 0;
          const rawBp = Number(lr.minbp);
          const bp = Number.isFinite(rawBp) && rawBp >= 0 && rawBp < 2147483647 ? rawBp : -1;
          rows.push({
            chart_sha256: lr.sha256,
            played_at: Number(lr.date) || 0,
            clear_type: mapBeatorajaClearType(lr.clear),
            total_notes: totalNotes,
            ex_score: Number(lr.score) || 0,
            bp,
            cb: bp,
            max_combo: Number(lr.combo) || 0,
            fast_pgreat: dl ? Number(dl.epg) || 0 : 0,
            slow_pgreat: dl ? Number(dl.lpg) || 0 : 0,
            fast_great: dl ? Number(dl.egr) || 0 : 0,
            slow_great: dl ? Number(dl.lgr) || 0 : 0,
            fast_good: dl ? Number(dl.egd) || 0 : 0,
            slow_good: dl ? Number(dl.lgd) || 0 : 0,
            fast_bad: dl ? Number(dl.ebd) || 0 : 0,
            slow_bad: dl ? Number(dl.lbd) || 0 : 0,
            fast_poor: dl ? Number(dl.ems) || 0 : 0,
            slow_poor: dl ? Number(dl.lms) || 0 : 0,
            fast_empty_poor: dl ? Number(dl.epr) || 0 : 0,
            slow_empty_poor: dl ? Number(dl.lpr) || 0 : 0,
          });
        }
      } finally {
        ldb.close();
      }
    } catch (err) {
      console.warn(`[WARN] Could not read beatoraja scorelog.db: ${err.message}`);
    }
  }

  if (rows.length === 0) {
    // Fallback: synthesize chronological rows from score.db
    for (let i = 0; i < scoreRows.length; i++) {
      const r = scoreRows[i];
      const rawBp = Number(r.minbp);
      const bp = Number.isFinite(rawBp) && rawBp >= 0 && rawBp < 2147483647 ? rawBp : -1;
      rows.push({
        chart_sha256: r.sha256,
        played_at: Number(r.date) || 0,
        clear_type: mapBeatorajaClearType(r.clear),
        total_notes: Number(r.notes) || 0,
        ex_score: ((Number(r.epg) || 0) + (Number(r.lpg) || 0)) * 2 + (Number(r.egr) || 0) + (Number(r.lgr) || 0),
        bp,
        cb: bp,
        max_combo: Number(r.combo) || 0,
        fast_pgreat: Number(r.epg) || 0,
        slow_pgreat: Number(r.lpg) || 0,
        fast_great: Number(r.egr) || 0,
        slow_great: Number(r.lgr) || 0,
        fast_good: Number(r.egd) || 0,
        slow_good: Number(r.lgd) || 0,
        fast_bad: Number(r.ebd) || 0,
        slow_bad: Number(r.lbd) || 0,
        fast_poor: Number(r.ems) || 0,
        slow_poor: Number(r.lms) || 0,
        fast_empty_poor: Number(r.epr) || 0,
        slow_empty_poor: Number(r.lpr) || 0,
      });
    }
    rows.sort((a, b) => a.played_at - b.played_at);
  }

  return {
    engine: "beatoraja",
    playerStats,
    rows,
    beatorajaBest,
    dailyKeystrokesOverride,
  };
}

function loadScoreDb(scoreDbPath) {
  if (!fs.existsSync(scoreDbPath)) {
    throw new Error(`score.db not found: ${scoreDbPath}`);
  }
  const db = new DatabaseSync(scoreDbPath, { readOnly: true, timeout: 5000 });
  try {
    const tbls = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => String(t.name).toLowerCase())
    );
    if (tbls.has("score_history")) {
      const playerStats = tbls.has("player_stats")
        ? db.prepare("SELECT * FROM player_stats LIMIT 1").get() || {}
        : {};
      const rows = db
        .prepare(
          `SELECT chart_sha256, played_at, clear_type, total_notes, ex_score, bp, cb, max_combo,
                  fast_pgreat, slow_pgreat, fast_great, slow_great, fast_good, slow_good,
                  fast_bad, slow_bad, fast_poor, slow_poor, fast_empty_poor, slow_empty_poor,
                  arrange, rule_mode, assist_mask, autoplay
           FROM score_history
           WHERE autoplay = 0 AND assist_mask = 0 AND clear_type != 'NoPlay'
           ORDER BY played_at ASC`
        )
        .all();
      return { engine: "bmz", playerStats, rows, beatorajaBest: null, dailyKeystrokesOverride: null };
    }
    if (tbls.has("score")) {
      return loadBeatorajaScoreDb(db, scoreDbPath);
    }
    throw new Error(`Unsupported score.db schema (expected 'score_history' or 'score' table): ${scoreDbPath}`);
  } finally {
    db.close();
  }
}

function formatLocalDate(unixSec) {
  const d = new Date(unixSec * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatLocalTime(unixSec) {
  const d = new Date(unixSec * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function aggregatePlays(rows, radarMain, komasanMap, walkureMap, keizMap, bpmMap, tableLabels, beatorajaBest = null, dailyKeystrokesOverride = null) {
  const byChart = new Map();
  const monthly = new Map();
  const daily = new Map();

  // Cutoff for keeping detailed per-play logs (last 120 days from latest play)
  let maxPlayedAt = 0;
  for (let i = 0; i < rows.length; i++) {
    const t = Number(rows[i].played_at) || 0;
    if (t > maxPlayedAt && t < 2200000000) maxPlayedAt = t;
  }
  const detailCutoff = maxPlayedAt - 120 * 86400;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const sha = String(r.chart_sha256 || "").toLowerCase();
    if (!sha) continue;
    const lamp = LAMP_RANK[r.clear_type] || 1;
    const totalNotes = Number(r.total_notes) || 0;
    const ex = Number(r.ex_score) || 0;
    const rate = totalNotes > 0 ? (ex / (totalNotes * 2)) * 100 : 0;
    const bp = Number(r.bp);
    const playedAt = Number(r.played_at) || 0;

    // Fast/Slow for non-PGREAT (GREAT/GOOD/BAD/POOR) + all judged notes
    const fNonPg = (r.fast_great || 0) + (r.fast_good || 0) + (r.fast_bad || 0) + (r.fast_poor || 0);
    const sNonPg = (r.slow_great || 0) + (r.slow_good || 0) + (r.slow_bad || 0) + (r.slow_poor || 0);
    const fAll = (r.fast_pgreat || 0) + fNonPg;
    const sAll = (r.slow_pgreat || 0) + sNonPg;
    // Actual keystrokes pressed (PG + GR + GD + BD + empty POOR; excludes missed POOR)
    const keystrokes =
      (r.fast_pgreat || 0) +
      (r.slow_pgreat || 0) +
      (r.fast_great || 0) +
      (r.slow_great || 0) +
      (r.fast_good || 0) +
      (r.slow_good || 0) +
      (r.fast_bad || 0) +
      (r.slow_bad || 0) +
      (r.fast_empty_poor || 0) +
      (r.slow_empty_poor || 0);

    let entry = byChart.get(sha);
    const prevLamp = entry ? entry.bestLamp : 0;
    const prevEx = entry ? entry.bestEx : 0;
    const prevMinBp = entry ? entry.minBp : Number.POSITIVE_INFINITY;
    const prevBpEligible = entry ? Boolean(entry.bpEligible) : false;
    const isLampUp = lamp > prevLamp && lamp >= 3;
    const isScoreUp = prevEx > 0 && ex > prevEx;
    const bpEligible = Number.isFinite(bp) && bp >= 0 && (lamp >= 3 || (totalNotes > 0 && fAll + sAll >= totalNotes * 0.85));
    const isBpUp = bpEligible && Number.isFinite(prevMinBp) && bp < prevMinBp;
    if (!entry) {
      entry = {
        sha256: sha,
        playCount: 0,
        clearCount: 0,
        bestLamp: 0,
        bestEx: 0,
        bestRate: 0,
        minBp: Number.POSITIVE_INFINITY,
        bpEligible: false,
        totalNotes: totalNotes,
        lastPlayed: 0,
        fNonPg: 0,
        sNonPg: 0,
        fAll: 0,
        sAll: 0,
      };
      byChart.set(sha, entry);
    }

    entry.playCount++;
    if (lamp >= 3) entry.clearCount++;
    if (lamp > entry.bestLamp) entry.bestLamp = lamp;
    if (ex > entry.bestEx) {
      entry.bestEx = ex;
      entry.bestRate = rate;
    }
    if (bpEligible) {
      entry.bpEligible = true;
      if (bp < entry.minBp) entry.minBp = bp;
    } else if (Number.isFinite(bp) && bp >= 0 && entry.minBp === Number.POSITIVE_INFINITY) {
      entry.minBp = bp;
    }
    if (totalNotes > 0) entry.totalNotes = totalNotes;
    if (playedAt > entry.lastPlayed) entry.lastPlayed = playedAt;

    // Only accumulate timing stats on plays that completed enough notes (>= 30% of chart)
    const judged = fAll + sAll;
    const validTiming = totalNotes > 0 && judged >= totalNotes * 0.3;
    if (validTiming) {
      entry.fNonPg += fNonPg;
      entry.sNonPg += sNonPg;
      entry.fAll += fAll;
      entry.sAll += sAll;
    }

    // Monthly & Daily trends (using valid Unix seconds)
    if (playedAt > 1500000000 && playedAt < 2200000000) {
      const ymd = formatLocalDate(playedAt);
      const ym = ymd.slice(0, 7);
      let m = monthly.get(ym);
      if (!m) {
        m = { ym, plays: 0, clears: 0, hards: 0, sumRate: 0, rateCnt: 0 };
        monthly.set(ym, m);
      }
      m.plays++;
      if (lamp >= 3) m.clears++;
      if (lamp >= 5) m.hards++;
      if (totalNotes > 0 && judged >= totalNotes * 0.5) {
        m.sumRate += rate;
        m.rateCnt++;
      }

      let dayObj = daily.get(ymd);
      if (!dayObj) {
        dayObj = {
          ymd,
          plays: 0,
          uniqueShas: new Set(),
          uniqueClearShas: new Set(),
          uniqueHardShas: new Set(),
          clears: 0,
          hards: 0,
          keystrokes: 0,
          sumRate: 0,
          rateCnt: 0,
          fNonPg: 0,
          sNonPg: 0,
          axisSums: new Array(AXES.length).fill(0),
          axisCnt: 0,
          axisSeenShas: new Set(),
          chartSummary: new Map(),
          logs: [],
        };
        daily.set(ymd, dayObj);
      }
      dayObj.plays++;
      dayObj.uniqueShas.add(sha);
      dayObj.keystrokes += keystrokes;
      if (lamp >= 3) {
        dayObj.clears++;
        dayObj.uniqueClearShas.add(sha);
      }
      if (lamp >= 5) {
        dayObj.hards++;
        dayObj.uniqueHardShas.add(sha);
      }
      if (totalNotes > 0 && judged >= totalNotes * 0.5) {
        dayObj.sumRate += rate;
        dayObj.rateCnt++;
      }
      if (validTiming) {
        dayObj.fNonPg += fNonPg;
        dayObj.sNonPg += sNonPg;
      }

      const rad = radarMain.get(sha);
      let topAxisKey = "notes";
      if (rad) {
        let bestAxVal = -1;
        const firstAxisForSha = !dayObj.axisSeenShas.has(sha);
        if (firstAxisForSha) dayObj.axisSeenShas.add(sha);
        for (let ai = 0; ai < AXES.length; ai++) {
          const v = rad.scores[AXES[ai].key] || 0;
          if (firstAxisForSha) dayObj.axisSums[ai] += v;
          if (v > bestAxVal) {
            bestAxVal = v;
            topAxisKey = AXES[ai].key;
          }
        }
        if (firstAxisForSha) dayObj.axisCnt++;
      }

      // Track per-chart day-cumulative update (snapshot pre-day best on first play of the day)
      const tblLabels = resolveTableLabels(sha, rad ? rad.md5 : "", tableLabels);
      let cs = dayObj.chartSummary.get(sha);
      if (!cs) {
        const kom = komasanMap.get(sha);
        const wlk = walkureMap.get(sha);
        const kez = keizMap ? keizMap.get(sha) : null;
        const mainBpm = bpmMap.get(sha) || 0;
        cs = {
          sha,
          t: rad ? rad.title : sha.slice(0, 12),
          tl: tblLabels,
          bm: mainBpm ? Math.round(mainBpm) : 0,
          a: topAxisKey,
          eb: rad && rad.est.easy !== null ? rad.est.easy : null,
          ek: kom ? kom.easy : null,
          ew: wlk ? wlk.easy : null,
          ez: kez ? kez.easy : null,
          startLamp: prevLamp,
          startEx: prevEx,
          startMinBp: prevMinBp,
          startBpEligible: prevBpEligible,
          endLamp: prevLamp,
          endEx: prevEx,
          endRate: prevEx > 0 && totalNotes > 0 ? (prevEx / (totalNotes * 2)) * 100 : 0,
          endMinBp: prevMinBp,
          dayBestLamp: 0,
          dayBestRate: 0,
          dayMinBp: Number.POSITIVE_INFINITY,
          dayFNonPg: 0,
          daySNonPg: 0,
          plays: 0,
          lastTime: "",
          lastPlayedAt: 0,
        };
        dayObj.chartSummary.set(sha, cs);
      }
      cs.plays++;
      if (playedAt >= cs.lastPlayedAt) {
        cs.lastPlayedAt = playedAt;
        cs.lastTime = formatLocalTime(playedAt);
      }
      if (lamp > cs.endLamp) cs.endLamp = lamp;
      if (lamp > cs.dayBestLamp) cs.dayBestLamp = lamp;
      if (ex > cs.endEx) {
        cs.endEx = ex;
        cs.endRate = rate;
      }
      if (rate > cs.dayBestRate) cs.dayBestRate = rate;
      if (bpEligible && bp < cs.endMinBp) cs.endMinBp = bp;
      if (Number.isFinite(bp) && bp >= 0 && bp < cs.dayMinBp) cs.dayMinBp = bp;
      if (validTiming) {
        cs.dayFNonPg += fNonPg;
        cs.daySNonPg += sNonPg;
      }

      if (playedAt >= detailCutoff) {
        const kom = komasanMap.get(sha);
        const wlk = walkureMap.get(sha);
        const kez = keizMap ? keizMap.get(sha) : null;
        const nonPgTot = fNonPg + sNonPg;
        const mainBpm = bpmMap.get(sha) || 0;
        const bpmBand = getBpmBandKey(mainBpm) || "";
        dayObj.logs.push({
          cid: sha.slice(0, 12),
          tm: formatLocalTime(playedAt),
          t: rad ? rad.title : sha.slice(0, 12),
          tl: tblLabels,
          l: lamp,
          lu: isLampUp ? 1 : 0,
          su: isScoreUp ? 1 : 0,
          bu: isBpUp ? 1 : 0,
          r: +rate.toFixed(1),
          b: Number.isFinite(bp) && bp >= 0 ? bp : -1,
          f: validTiming && nonPgTot > 0 ? +((100 * fNonPg) / nonPgTot).toFixed(0) : -1,
          fn: validTiming ? fNonPg : 0,
          sn: validTiming ? sNonPg : 0,
          bm: mainBpm ? Math.round(mainBpm) : 0,
          bk: bpmBand,
          a: topAxisKey,
          s: rad ? AXES.map((ax) => rad.scores[ax.key] || 0) : null,
          eb: rad && rad.est.easy !== null ? rad.est.easy : null,
          ek: kom ? kom.easy : null,
          ew: wlk ? wlk.easy : null,
          ez: kez ? kez.easy : null,
        });
      }
    }
  }

  if (beatorajaBest) {
    // Merge authoritative beatoraja score.db best records so charts absent from scorelog.db are never missed
    for (const [sha, b] of beatorajaBest.entries()) {
      const existing = byChart.get(sha);
      if (!existing) {
        byChart.set(sha, { ...b });
      } else {
        if (b.playCount > existing.playCount) existing.playCount = b.playCount;
        if (b.clearCount > existing.clearCount) existing.clearCount = b.clearCount;
        if (b.bestLamp > existing.bestLamp) existing.bestLamp = b.bestLamp;
        if (b.bestEx > existing.bestEx) {
          existing.bestEx = b.bestEx;
          existing.bestRate = b.bestRate;
        }
        if (b.bpEligible) {
          existing.bpEligible = true;
          if (b.minBp < existing.minBp) existing.minBp = b.minBp;
        } else if (Number.isFinite(b.minBp) && !existing.bpEligible && b.minBp < existing.minBp) {
          existing.minBp = b.minBp;
        }
        if (b.totalNotes > existing.totalNotes) existing.totalNotes = b.totalNotes;
        if (b.lastPlayed > existing.lastPlayed) existing.lastPlayed = b.lastPlayed;
        if (existing.fNonPg === 0 && existing.sNonPg === 0 && (b.fNonPg > 0 || b.sNonPg > 0)) {
          existing.fNonPg = b.fNonPg;
          existing.sNonPg = b.sNonPg;
          existing.fAll = b.fAll;
          existing.sAll = b.sAll;
        }
      }
    }
  }

  for (const e of byChart.values()) {
    if (!Number.isFinite(e.minBp)) e.minBp = -1;
  }

  const monthlyArr = Array.from(monthly.values())
    .sort((a, b) => (a.ym < b.ym ? -1 : 1))
    .slice(-18)
    .map((m) => ({
      ym: m.ym,
      plays: m.plays,
      clears: m.clears,
      hards: m.hards,
      avgRate: m.rateCnt > 0 ? +(m.sumRate / m.rateCnt).toFixed(2) : 0,
    }));

  const dailyMapObj = {};
  const sortedDays = Array.from(daily.keys()).sort();
  for (const ymd of sortedDays) {
    const d = daily.get(ymd);
    const nonPgTot = d.fNonPg + d.sNonPg;

    // Build day-cumulative unique-chart updates (compare day-end best vs pre-day best)
    let lampUpCnt = 0;
    let scoreUpCnt = 0;
    let bpUpCnt = 0;
    const updates = [];
    for (const cs of d.chartSummary.values()) {
      const lu = cs.endLamp > cs.startLamp && cs.endLamp >= 3;
      const su = cs.startEx > 0 && cs.endEx > cs.startEx;
      const bu =
        Number.isFinite(cs.startMinBp) &&
        Number.isFinite(cs.endMinBp) &&
        cs.endMinBp < cs.startMinBp;
      if (lu) lampUpCnt++;
      if (su) scoreUpCnt++;
      if (bu) bpUpCnt++;
      if (lu || su || bu) {
        const fsTot = cs.dayFNonPg + cs.daySNonPg;
        updates.push({
          tm: cs.lastTime,
          _ts: cs.lastPlayedAt,
          t: cs.t,
          tl: cs.tl || [],
          bm: cs.bm,
          a: cs.a,
          eb: cs.eb,
          ek: cs.ek,
          ew: cs.ew,
          ez: cs.ez,
          pl: cs.startLamp,
          l: cs.endLamp,
          lu: lu ? 1 : 0,
          su: su ? 1 : 0,
          dx: su ? cs.endEx - cs.startEx : 0,
          bu: bu ? 1 : 0,
          db: bu ? cs.endMinBp - cs.startMinBp : 0,
          r: +Math.max(cs.endRate, cs.dayBestRate).toFixed(1),
          b: Number.isFinite(cs.endMinBp)
            ? cs.endMinBp
            : Number.isFinite(cs.dayMinBp)
            ? cs.dayMinBp
            : -1,
          f: fsTot > 0 ? +((100 * cs.dayFNonPg) / fsTot).toFixed(0) : -1,
          p: cs.plays,
        });
      }
    }
    updates.sort((a, b) => b._ts - a._ts);
    for (const u of updates) delete u._ts;

    dailyMapObj[ymd] = {
      p: d.plays,
      u: d.uniqueShas.size,
      uc: d.uniqueClearShas.size,
      uh: d.uniqueHardShas.size,
      c: d.clears,
      h: d.hards,
      lu: lampUpCnt,
      su: scoreUpCnt,
      bu: bpUpCnt,
      ks:
        dailyKeystrokesOverride && dailyKeystrokesOverride.has(ymd)
          ? Math.max(d.keystrokes, dailyKeystrokesOverride.get(ymd))
          : d.keystrokes,
      r: d.rateCnt > 0 ? +(d.sumRate / d.rateCnt).toFixed(1) : 0,
      f: nonPgTot > 0 ? +((100 * d.fNonPg) / nonPgTot).toFixed(1) : null,
      ax: d.axisCnt > 0 ? d.axisSums.map((s) => Math.round(s / d.axisCnt)) : null,
      upds: updates,
      logs: d.logs.reverse(), // newest first within the day
    };
  }

  const dayRollbackMap = new Map();
  for (const ymd of sortedDays) {
    const d = daily.get(ymd);
    const rb = new Map();
    for (const [sha, cs] of d.chartSummary.entries()) {
      rb.set(sha, {
        startLamp: cs.startLamp,
        startEx: cs.startEx,
        startMinBp: Number.isFinite(cs.startMinBp) ? cs.startMinBp : -1,
        startBpEligible: Boolean(cs.startBpEligible),
      });
    }
    dayRollbackMap.set(ymd, rb);
  }

  return {
    byChart,
    monthlyArr,
    dailyMap: dailyMapObj,
    dayRollbackMap,
    latestPlayDate: sortedDays.length > 0 ? sortedDays[sortedDays.length - 1] : null,
  };
}

function topAvg(nums, n = 10) {
  if (!nums.length) return null;
  const s = nums.slice().sort((a, b) => b - a);
  const k = Math.min(n, s.length);
  let sum = 0;
  for (let i = 0; i < k; i++) sum += s[i];
  return +(sum / k).toFixed(2);
}

/**
 * Estimate 50% clear boundary (in ★) using logistic-like sliding bin or monotonic clear rate.
 */
function estimateClearBoundary(items, minLamp, getEst) {
  const pts = [];
  for (const it of items) {
    const est = getEst(it);
    if (est === null || !Number.isFinite(est)) continue;
    pts.push({ est, ok: it.bestLamp >= minLamp ? 1 : 0 });
  }
  if (pts.length < 10) return null;
  // Find est where weighted clear rate crosses 0.5 using Gaussian kernel (sigma = 1.0★)
  let minE = Infinity;
  let maxE = -Infinity;
  for (const p of pts) {
    if (p.est < minE) minE = p.est;
    if (p.est > maxE) maxE = p.est;
  }
  // Find highest est where weighted clear rate crosses 0.5 downward
  let crossedE = null;
  let bestE = null;
  let bestDiff = Infinity;
  let prevRate = null;
  let prevX = null;
  let minRateSeen = Infinity;
  let maxRateSeen = -Infinity;
  for (let x = Math.max(-26, Math.floor(minE)); x <= Math.min(30, Math.ceil(maxE)); x += 0.1) {
    let wSum = 0;
    let okSum = 0;
    for (let i = 0; i < pts.length; i++) {
      const d = pts[i].est - x;
      if (Math.abs(d) > 3.0) continue;
      const w = Math.exp(-0.5 * d * d);
      wSum += w;
      okSum += w * pts[i].ok;
    }
    if (wSum < 4.0) continue;
    const rate = okSum / wSum;
    if (rate < minRateSeen) minRateSeen = rate;
    if (rate > maxRateSeen) maxRateSeen = rate;
    if (prevRate !== null && prevRate >= 0.5 && rate <= 0.5 && prevRate !== rate) {
      const t = (0.5 - prevRate) / (rate - prevRate);
      crossedE = prevX + t * (x - prevX);
    } else {
      const diff = Math.abs(rate - 0.5);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestE = x;
      }
    }
    prevRate = rate;
    prevX = x;
  }
  if (crossedE !== null) return +crossedE.toFixed(2);
  // If clear rate never dropped below 0.5 (or never reached 0.5), return null so caller falls back to topAvg
  if (minRateSeen > 0.6 || maxRateSeen < 0.4) return null;
  return bestE !== null ? +bestE.toFixed(2) : null;
}

function buildEmpiricalCurve(items, minLamp, getEst) {
  const pts = [];
  for (const it of items) {
    const est = getEst(it);
    if (est === null || !Number.isFinite(est)) continue;
    pts.push({ est, ok: it.bestLamp >= minLamp ? 1 : 0 });
  }
  const cache = new Map();
  return (est) => {
    const key = Math.round(est * 2);
    if (cache.has(key)) return cache.get(key);
    const x = key / 2;
    let wSum = 0;
    let okSum = 0;
    for (let i = 0; i < pts.length; i++) {
      const d = pts[i].est - x;
      if (Math.abs(d) > 3.6) continue;
      const w = Math.exp(-0.5 * (d / 1.2) * (d / 1.2));
      wSum += w;
      okSum += w * pts[i].ok;
    }
    const p = wSum > 0 ? Math.max(0.02, Math.min(0.98, okSum / wSum)) : 0.5;
    cache.set(key, p);
    return p;
  };
}

function calcBayesianStrength(subset, minLamp, getEst, pCurve, baseSkill, kPrior = 8.0, starScale = 2.0) {
  let obs = 0;
  let exp = 0;
  let info = 0;
  for (let i = 0; i < subset.length; i++) {
    const est = getEst(subset[i]);
    if (est === null || !Number.isFinite(est)) continue;
    const p = pCurve(est);
    obs += subset[i].bestLamp >= minLamp ? 1 : 0;
    exp += p;
    info += p * (1 - p);
  }
  const effN = +(info * 4).toFixed(1);
  if (info <= 0 || baseSkill === null) {
    return { delta: null, estSkill: null, effN };
  }
  const delta = +(starScale * ((obs - exp) / (info + kPrior))).toFixed(2);
  const estSkill = +(baseSkill + delta).toFixed(2);
  return { delta, estSkill, effN };
}

const SKILL_CONFIG = {
  topN: 20,
  // EASY = 1.00 (same as normalized chart radar value); HARD ≈ +2★ (~1.09x calibrated from radar.csv)
  lampMult: {
    0: 0,
    1: 0, // FAILED: lamp point is 0 (BP point added separately)
    2: 0.85,
    3: 1.0, // EASY
    4: 1.04, // NORMAL
    5: 1.09, // HARD
    6: 1.15, // EX-HARD
    7: 1.2, // FC
    8: 1.22, // PERFECT
    9: 1.24, // MAX
  },
  // BP point (separate from lamp point):
  // - Cleared charts: small bonus up to +8% for very low BP rate
  // - FAILED charts (completed >=85%): BP-only credit up to 0.85x decaying with BP rate
  bpClearMaxBonus: 0.08,
  bpClearDecay: 0.03,
  bpFailedMaxMult: 0.85,
  bpFailedDecay: 0.045,
  // Score skill: uniform AAA (8/9 = 88.8889%) reference EX rate (= 1.00x) across all axes
  scoreRefRate: 88.8889,
  scorePower: 1.35,
};

function computePlayerSkill(charts, integrityInfo) {
  const N = SKILL_CONFIG.topN;
  const axesOut = [];
  let clearSum = 0;
  let scoreSum = 0;

  const eligibleCharts = charts.filter((c) => c.skillEligible && !c.tampered);
  const refRate = SKILL_CONFIG.scoreRefRate;
  for (let ai = 0; ai < AXES.length; ai++) {
    const ax = AXES[ai];
    const clearCands = [];
    const scoreCands = [];

    for (let i = 0; i < charts.length; i++) {
      const c = charts[i];
      if (!c.skillEligible || c.tampered) continue;
      const v = c.scores[ax.key] || 0;
      if (v <= 0) continue;

      const lm = SKILL_CONFIG.lampMult[c.bestLamp] || 0;
      const lampPt = v * lm;
      let bpPt = 0;
      if (c.minBp >= 0 && c.totalNotes > 0) {
        const bpRate = c.minBp / c.totalNotes;
        if (c.bestLamp >= 3) {
          bpPt = v * SKILL_CONFIG.bpClearMaxBonus * Math.exp(-bpRate / SKILL_CONFIG.bpClearDecay);
        } else if (c.bpEligible) {
          bpPt = v * SKILL_CONFIG.bpFailedMaxMult * Math.exp(-bpRate / SKILL_CONFIG.bpFailedDecay);
        }
      }
      const clearPt = lampPt + bpPt;
      if (clearPt > 0) {
        clearCands.push({
          t: c.title,
          tl: c.tableLabels || [],
          v,
          l: c.bestLamp,
          b: c.minBp,
          lp: +lampPt.toFixed(1),
          bp: +bpPt.toFixed(1),
          pt: +clearPt.toFixed(1),
        });
      }

      if (c.bestRate > 0) {
        const mult = Math.pow(c.bestRate / refRate, SKILL_CONFIG.scorePower);
        const scorePt = v * mult;
        scoreCands.push({
          t: c.title,
          tl: c.tableLabels || [],
          v,
          r: +c.bestRate.toFixed(2),
          l: c.bestLamp,
          pt: +scorePt.toFixed(1),
        });
      }
    }

    clearCands.sort((a, b) => b.pt - a.pt);
    scoreCands.sort((a, b) => b.pt - a.pt);

    const topC = clearCands.slice(0, N);
    const topS = scoreCands.slice(0, N);

    const clearAvg = +(topC.reduce((s, x) => s + x.pt, 0) / N).toFixed(1);
    const clearLampAvg = +(topC.reduce((s, x) => s + x.lp, 0) / N).toFixed(1);
    const clearBpAvg = +(topC.reduce((s, x) => s + x.bp, 0) / N).toFixed(1);
    const scoreAvg = +(topS.reduce((s, x) => s + x.pt, 0) / N).toFixed(1);

    clearSum += clearAvg;
    scoreSum += scoreAvg;

    axesOut.push({
      key: ax.key,
      label: ax.label,
      color: ax.color,
      scoreRefRate: refRate,
      clearSkill: clearAvg,
      clearLamp: clearLampAvg,
      clearBp: clearBpAvg,
      scoreSkill: scoreAvg,
      topClear: topC,
      topScore: topS,
    });
  }

  return {
    topN: N,
    eligibleChartCount: eligibleCharts.length,
    integrity: integrityInfo || null,
    totalClear: +(clearSum / AXES.length).toFixed(1),
    totalScore: +(scoreSum / AXES.length).toFixed(1),
    axes: axesOut,
  };
}

function attachDailySkillDeltas(charts, currentSkill, dailyMap, dayRollbackMap, latestPlayDate, maxDays = 90) {
  if (!currentSkill || !dailyMap || !dayRollbackMap) return;
  const sortedDays = Object.keys(dailyMap).sort();
  if (sortedDays.length === 0) return;

  const workCharts = charts.map((c) => ({ ...c }));
  const bySha = new Map();
  for (let i = 0; i < workCharts.length; i++) {
    bySha.set(workCharts[i].sha256, workCharts[i]);
  }

  let curSkill = currentSkill;
  const startIdx = Math.max(0, sortedDays.length - maxDays);
  for (let di = sortedDays.length - 1; di >= startIdx; di--) {
    const ymd = sortedDays[di];
    const rb = dayRollbackMap.get(ymd);
    if (!rb || rb.size === 0) continue;

    let changedEligible = false;
    for (const [sha, snap] of rb.entries()) {
      const c = bySha.get(sha);
      if (!c) continue;
      const newRate = snap.startEx > 0 && c.totalNotes > 0 ? (snap.startEx / (c.totalNotes * 2)) * 100 : 0;
      if (
        c.skillEligible &&
        !c.tampered &&
        (c.bestLamp !== snap.startLamp ||
          Math.abs(c.bestRate - newRate) > 1e-4 ||
          c.minBp !== snap.startMinBp ||
          c.bpEligible !== snap.startBpEligible)
      ) {
        changedEligible = true;
      }
      c.bestLamp = snap.startLamp;
      c.bestRate = newRate;
      c.minBp = snap.startMinBp;
      c.bpEligible = snap.startBpEligible;
    }

    if (!changedEligible) continue;
    const prevSkill = computePlayerSkill(workCharts, null);
    const dc = +(curSkill.totalClear - prevSkill.totalClear).toFixed(1);
    const ds = +(curSkill.totalScore - prevSkill.totalScore).toFixed(1);
    const axc = [];
    const axs = [];
    let anyAxisChanged = false;
    for (let ai = 0; ai < AXES.length; ai++) {
      const dca = +(curSkill.axes[ai].clearSkill - prevSkill.axes[ai].clearSkill).toFixed(1);
      const dsa = +(curSkill.axes[ai].scoreSkill - prevSkill.axes[ai].scoreSkill).toFixed(1);
      axc.push(dca);
      axs.push(dsa);
      if (dca !== 0 || dsa !== 0) anyAxisChanged = true;
    }

    if (dc !== 0 || ds !== 0 || anyAxisChanged) {
      dailyMap[ymd].sd = { dc, ds, axc, axs };
    }
    if (ymd === latestPlayDate) {
      currentSkill.deltaDate = ymd;
      currentSkill.deltaClear = dc;
      currentSkill.deltaScore = ds;
      for (let ai = 0; ai < AXES.length; ai++) {
        currentSkill.axes[ai].deltaClear = axc[ai];
        currentSkill.axes[ai].deltaScore = axs[ai];
      }
    }
    curSkill = prevSkill;
  }
}

function buildSourceAnalysis(charts, sourceKey) {
  const getEst = (c, kind = "normal") => {
    const e = c.estBySource[sourceKey];
    if (!e) return null;
    const v = e[kind];
    return typeof v === "number" && Number.isFinite(v) ? v : e.normal;
  };

  const withEst = charts.filter((c) => getEst(c, "normal") !== null);

  // Overall boundaries
  const easy50 = estimateClearBoundary(withEst, 3, (c) => getEst(c, "easy"));
  const hard50 = estimateClearBoundary(withEst, 5, (c) => getEst(c, "hard"));
  const easyTop10 = topAvg(
    withEst.filter((c) => c.bestLamp >= 3).map((c) => getEst(c, "easy")),
    10
  );
  const hardTop10 = topAvg(
    withEst.filter((c) => c.bestLamp >= 5).map((c) => getEst(c, "hard")),
    10
  );

  const easyBase = easy50 ?? easyTop10;
  const hardBase = hard50 ?? hardTop10;
  const easyCurve = buildEmpiricalCurve(withEst, 3, (c) => getEst(c, "easy"));
  const hardCurve = buildEmpiricalCurve(withEst, 5, (c) => getEst(c, "hard"));

  // Per-axis analysis: select charts where this axis is prominent (score >= 120 or top-2 axis of chart & >= 60)
  const axisStats = [];
  for (const ax of AXES) {
    const rel = withEst.filter((c) => {
      const s = c.scores[ax.key] || 0;
      if (s >= 120) return true;
      return s >= 60 && c.topAxes.includes(ax.key);
    });
    const easyClears = rel.filter((c) => c.bestLamp >= 3);
    const hardClears = rel.filter((c) => c.bestLamp >= 5);

    const axEasyTop = topAvg(easyClears.map((c) => getEst(c, "easy")), 8);
    const axHardTop = topAvg(hardClears.map((c) => getEst(c, "hard")), 8);
    const easyBay = calcBayesianStrength(rel, 3, (c) => getEst(c, "easy"), easyCurve, easyBase);
    const hardBay = calcBayesianStrength(rel, 5, (c) => getEst(c, "hard"), hardCurve, hardBase);

    // Clear rate near player's overall boundary (easyBase - 2.5 .. easyBase + 2.0)
    const center = easyBase !== null ? easyBase : 12;
    const band = rel.filter((c) => {
      const e = getEst(c, "easy");
      return e !== null && e >= center - 2.5 && e <= center + 2.0;
    });
    const bandEasyRate =
      band.length > 0 ? +((100 * band.filter((c) => c.bestLamp >= 3).length) / band.length).toFixed(1) : null;
    const bandHardRate =
      band.length > 0 ? +((100 * band.filter((c) => c.bestLamp >= 5).length) / band.length).toFixed(1) : null;

    let rateSum = 0;
    let rateCnt = 0;
    let fNonPg = 0;
    let sNonPg = 0;
    for (const c of rel) {
      if (c.bestRate > 0) {
        rateSum += c.bestRate;
        rateCnt++;
      }
      fNonPg += c.fNonPg;
      sNonPg += c.sNonPg;
    }

    const totalNonPg = fNonPg + sNonPg;
    const fastRatio = totalNonPg > 0 ? +((100 * fNonPg) / totalNonPg).toFixed(1) : null;

    // Best single cleared chart for this axis
    const bestHardChart = hardClears
      .slice()
      .sort((a, b) => (getEst(b, "hard") || 0) - (getEst(a, "hard") || 0))[0];
    const bestEasyChart = easyClears
      .slice()
      .sort((a, b) => (getEst(b, "easy") || 0) - (getEst(a, "easy") || 0))[0];

    axisStats.push({
      key: ax.key,
      label: ax.label,
      color: ax.color,
      chartCount: rel.length,
      effN: easyBay.effN,
      easyCount: easyClears.length,
      hardCount: hardClears.length,
      easyTop: axEasyTop,
      hardTop: axHardTop,
      easy50: easyBay.estSkill,
      hard50: hardBay.estSkill,
      strengthDelta: easyBay.delta,
      bandCount: band.length,
      bandEasyRate,
      bandHardRate,
      avgRate: rateCnt > 0 ? +(rateSum / rateCnt).toFixed(2) : null,
      fastRatio,
      bestHard: bestHardChart
        ? {
            title: bestHardChart.title,
            tl: bestHardChart.tableLabels || [],
            est: getEst(bestHardChart, "hard"),
            axisVal: bestHardChart.scores[ax.key],
            lamp: bestHardChart.bestLamp,
          }
        : null,
      bestEasy: bestEasyChart
        ? {
            title: bestEasyChart.title,
            tl: bestEasyChart.tableLabels || [],
            est: getEst(bestEasyChart, "easy"),
            axisVal: bestEasyChart.scores[ax.key],
            lamp: bestEasyChart.bestLamp,
          }
        : null,
    });
  }

  // Per-BPM-band analysis (10 BPM steps: <100, 100-109, ..., 230-239, 240+)
  const bpmStats = [];
  const bpmCenter = easyBase !== null ? easyBase : 12;
  for (const bandDef of BPM_BANDS) {
    const rel = withEst.filter((c) => c.bpmBand === bandDef.key);
    const easyClears = rel.filter((c) => c.bestLamp >= 3);
    const hardClears = rel.filter((c) => c.bestLamp >= 5);
    const bEasyTop = topAvg(easyClears.map((c) => getEst(c, "easy")), 8);
    const bHardTop = topAvg(hardClears.map((c) => getEst(c, "hard")), 8);
    const easyBay = calcBayesianStrength(rel, 3, (c) => getEst(c, "easy"), easyCurve, easyBase);
    const hardBay = calcBayesianStrength(rel, 5, (c) => getEst(c, "hard"), hardCurve, hardBase);

    const nearBand = rel.filter((c) => {
      const e = getEst(c, "easy");
      return e !== null && e >= bpmCenter - 2.5 && e <= bpmCenter + 2.0;
    });
    const bandEasyRate =
      nearBand.length > 0
        ? +((100 * nearBand.filter((c) => c.bestLamp >= 3).length) / nearBand.length).toFixed(1)
        : null;

    let rateSum = 0;
    let rateCnt = 0;
    let fNonPg = 0;
    let sNonPg = 0;
    for (const c of rel) {
      if (c.bestRate > 0) {
        rateSum += c.bestRate;
        rateCnt++;
      }
      fNonPg += c.fNonPg;
      sNonPg += c.sNonPg;
    }
    const totalNonPg = fNonPg + sNonPg;
    const fastRatio = totalNonPg > 0 ? +((100 * fNonPg) / totalNonPg).toFixed(1) : null;

    bpmStats.push({
      key: bandDef.key,
      label: bandDef.label,
      chartCount: rel.length,
      effN: easyBay.effN,
      easyCount: easyClears.length,
      hardCount: hardClears.length,
      easyTop: bEasyTop,
      hardTop: bHardTop,
      easy50: easyBay.estSkill,
      hard50: hardBay.estSkill,
      bandEasyRate,
      avgRate: rateCnt > 0 ? +(rateSum / rateCnt).toFixed(2) : null,
      fastRatio,
      strengthDelta: easyBay.delta,
    });
  }

  // Difficulty-band lamp distribution (EASY basis; sl/st bins for keiz, ★ bins for others)
  const bins = new Map();
  for (const c of withEst) {
    const e = getEst(c, "easy");
    if (e === null) continue;
    let bIdx, bLabel;
    if (sourceKey === "keiz") {
      if (e < -13) {
        bIdx = -14;
        bLabel = "sr";
      } else if (e < 0) {
        const sl = Math.max(0, Math.min(12, Math.floor(e + 13)));
        bIdx = sl - 13;
        bLabel = `sl${sl}`;
      } else {
        const st = Math.min(12, Math.floor(e));
        bIdx = st;
        bLabel = st >= 12 ? "st12+" : `st${st}`;
      }
    } else {
      bIdx = e < 1 ? 0 : e >= 26 ? 26 : Math.floor(e);
      bLabel = bIdx === 0 ? "★<1" : bIdx === 26 ? "★26+" : `★${bIdx}`;
    }
    let b = bins.get(bIdx);
    if (!b) {
      b = {
        idx: bIdx,
        label: bLabel,
        total: 0,
        failed: 0,
        easy: 0,
        normal: 0,
        hard: 0,
        exh: 0,
        fc: 0,
        sumRate: 0,
        rateCnt: 0,
      };
      bins.set(bIdx, b);
    }
    b.total++;
    if (c.bestLamp >= 7) b.fc++;
    else if (c.bestLamp === 6) b.exh++;
    else if (c.bestLamp === 5) b.hard++;
    else if (c.bestLamp === 4) b.normal++;
    else if (c.bestLamp === 3) b.easy++;
    else b.failed++;

    if (c.bestRate > 0) {
      b.sumRate += c.bestRate;
      b.rateCnt++;
    }
  }
  const starBins = Array.from(bins.values())
    .sort((a, b) => a.idx - b.idx)
    .map((b) => ({
      ...b,
      avgRate: b.rateCnt > 0 ? +(b.sumRate / b.rateCnt).toFixed(1) : 0,
    }));

  // Recommendations: near-clear EASY candidates & near-HARD candidates
  const targetEasyCenter = easy50 !== null ? easy50 : 12;
  const targetHardCenter = hard50 !== null ? hard50 : 10;

  const nearEasy = withEst
    .filter((c) => {
      const e = getEst(c, "easy");
      return (
        c.bestLamp === 1 &&
        e !== null &&
        e >= targetEasyCenter - 2.5 &&
        e <= targetEasyCenter + 2.5 &&
        c.totalNotes >= 300
      );
    })
    .map((c) => {
      const e = getEst(c, "easy");
      const bpRatio = c.minBp >= 0 && c.totalNotes > 0 ? (100 * c.minBp) / c.totalNotes : 99;
      // Lower bpRatio + est closer to center = higher priority
      const score = bpRatio + Math.abs(e - targetEasyCenter) * 1.5;
      return {
        title: c.title,
        tl: c.tableLabels || [],
        est: e,
        bp: c.minBp,
        bpRatio: +bpRatio.toFixed(2),
        rate: +c.bestRate.toFixed(1),
        plays: c.playCount,
        topAxis: c.topAxes[0] || "notes",
        topAxisVal: c.scores[c.topAxes[0] || "notes"] || 0,
        _score: score,
      };
    })
    .sort((a, b) => a._score - b._score)
    .slice(0, 25);

  const nearHard = withEst
    .filter((c) => {
      const e = getEst(c, "hard");
      return (
        (c.bestLamp === 3 || c.bestLamp === 4) &&
        e !== null &&
        e >= targetHardCenter - 2.5 &&
        e <= targetHardCenter + 2.5 &&
        c.totalNotes >= 300
      );
    })
    .map((c) => {
      const e = getEst(c, "hard");
      const bpRatio = c.minBp >= 0 && c.totalNotes > 0 ? (100 * c.minBp) / c.totalNotes : 99;
      const score = bpRatio + Math.abs(e - targetHardCenter) * 1.2;
      return {
        title: c.title,
        tl: c.tableLabels || [],
        est: e,
        lamp: LAMP_LABEL[c.bestLamp] || "EASY",
        bp: c.minBp,
        bpRatio: +bpRatio.toFixed(2),
        rate: +c.bestRate.toFixed(1),
        plays: c.playCount,
        topAxis: c.topAxes[0] || "notes",
        topAxisVal: c.scores[c.topAxes[0] || "notes"] || 0,
        _score: score,
      };
    })
    .sort((a, b) => a._score - b._score)
    .slice(0, 25);

  return {
    matchedCount: withEst.length,
    easy50,
    hard50,
    easyTop10,
    hardTop10,
    axisStats,
    bpmStats,
    starBins,
    nearEasy,
    nearHard,
  };
}

function stripLuaComments(src) {
  return String(src || "")
    .replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, "")
    .replace(/--[^\r\n]*/g, "");
}

function countLuaPropertyOps(src) {
  const cleaned = stripLuaComments(src);
  const m = cleaned.match(/\bget_property_op\s*\(\s*\)/g);
  return m ? m.length : 0;
}

function parseEstSourceFromLabel(val) {
  if (val === null || val === undefined) return { matched: false, source: null };
  const raw = String(val).trim();
  const low = raw.toLowerCase();
  if (low.includes("walkure")) return { matched: true, source: "walkure" };
  if (low.includes("komasan")) return { matched: true, source: "komasan" };
  if (low.includes("keiz")) return { matched: true, source: "keiz" };
  if (raw.includes("非表示") || low === "off" || low === "none" || low === "hide") {
    return { matched: true, source: null };
  }
  return { matched: false, source: null };
}

function detectBeatorajaEstOpMap(profileDir, radarDir, skinEntry) {
  const advCandidates = [];
  if (radarDir) {
    advCandidates.push(path.resolve(radarDir, "..", ".."));
  }
  if (skinEntry && skinEntry.path) {
    const bRoot = path.resolve(profileDir, "..", "..");
    const skinDir = path.isAbsolute(skinEntry.path)
      ? skinEntry.path
      : path.join(bRoot, String(skinEntry.path));
    const resolvedSkinDir = fs.existsSync(skinDir) && fs.statSync(skinDir).isFile()
      ? path.dirname(skinDir)
      : skinDir;
    advCandidates.push(path.join(resolvedSkinDir, "customize", "advanced"));
  }

  for (const advDir of advCandidates) {
    const enablePath = path.join(advDir, "enable.txt");
    if (!fs.existsSync(enablePath)) continue;
    try {
      const lines = fs.readFileSync(enablePath, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
      let op = 899;
      let foundDefaultChart = false;
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const norm = line.replace(/\\/g, "/");
        if (norm === "default_chart/parts.lua") {
          foundDefaultChart = true;
          break;
        }
        const partPath = path.join(advDir, norm);
        if (fs.existsSync(partPath)) {
          op += countLuaPropertyOps(fs.readFileSync(partPath, "utf8"));
        }
      }
      if (!foundDefaultChart) continue;
      const dcPath = path.join(advDir, "default_chart", "parts.lua");
      if (fs.existsSync(dcPath)) {
        op += countLuaPropertyOps(fs.readFileSync(dcPath, "utf8"));
      }
      const rmPath = path.join(advDir, "bms-radar", "radar_module.lua");
      if (fs.existsSync(rmPath)) {
        const rmCleaned = stripLuaComments(fs.readFileSync(rmPath, "utf8"));
        const estDeclRe = /\blocal\s+(OP_EST_(?:KEIZ|KOMASAN|WALKURE|OFF))\s*=\s*get_property_op\s*\(\s*\)/g;
        const opMap = {};
        let firstIdx = -1;
        let m;
        while ((m = estDeclRe.exec(rmCleaned)) !== null) {
          if (firstIdx < 0) firstIdx = m.index;
          const varName = m[1];
          const srcKey =
            varName === "OP_EST_KEIZ" ? "keiz" :
            varName === "OP_EST_KOMASAN" ? "komasan" :
            varName === "OP_EST_WALKURE" ? "walkure" : null;
          opMap[op + Object.keys(opMap).length + 1] = srcKey;
        }
        if (firstIdx >= 0) {
          const beforeOps = countLuaPropertyOps(rmCleaned.slice(0, firstIdx));
          const finalMap = {};
          const keys = Object.keys(opMap).map(Number).sort((a, b) => a - b);
          for (const k of keys) {
            finalMap[k + beforeOps] = opMap[k];
          }
          return finalMap;
        }
      }
      return {
        [op + 6]: "keiz",
        [op + 7]: "komasan",
        [op + 8]: "walkure",
        [op + 9]: null,
      };
    } catch {}
  }
  return null;
}

function detectSkinEstSource(scoreDbPath, radarDir) {
  if (!scoreDbPath) return { source: null, reason: "no-score-db" };
  const profileDir = path.dirname(scoreDbPath);

  // 1. BMZ Player: profile.toml -> [skin.select_options]
  const tomlPath = path.join(profileDir, "profile.toml");
  if (fs.existsSync(tomlPath)) {
    try {
      const lines = fs.readFileSync(tomlPath, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
      let inSelectOptions = false;
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        if (line.startsWith("[")) {
          inSelectOptions = (line === "[skin.select_options]");
          continue;
        }
        if (inSelectOptions) {
          const m = line.match(/^"推定難易度ソース"\s*=\s*"([^"]*)"/);
          if (m) {
            const parsed = parseEstSourceFromLabel(m[1]);
            if (parsed.matched) {
              return { source: parsed.source, reason: "skin:profile.toml" };
            }
          }
        }
      }
    } catch {}
  }

  // 2. beatoraja / LR2oraja: config_player.json -> skin[5] (or skin entry with "推定難易度ソース")
  const cfgPath = path.join(profileDir, "config_player.json");
  if (fs.existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8").replace(/^\uFEFF/, ""));
      if (Array.isArray(cfg.skin)) {
        const hasEstOpt = (s) =>
          s && s.properties && Array.isArray(s.properties.option) &&
          s.properties.option.some((o) => o && o.name === "推定難易度ソース");
        let skinEntry = hasEstOpt(cfg.skin[5]) ? cfg.skin[5] : cfg.skin.find(hasEstOpt);
        if (skinEntry) {
          const optMap = {};
          for (const o of skinEntry.properties.option) {
            if (o && o.name !== undefined) optMap[o.name] = Number(o.value);
          }
          const estVal = optMap["推定難易度ソース"];
          if (Number.isFinite(estVal)) {
            const opMap = detectBeatorajaEstOpMap(profileDir, radarDir, skinEntry);
            if (opMap && Object.prototype.hasOwnProperty.call(opMap, estVal)) {
              return { source: opMap[estVal], reason: `skin:config_player.json(op=${estVal})` };
            }
            // Fallback: default op layout (917=keiz, 918=komasan, 919=walkure, 920=off) verified against adjacent options
            const liteVal = optMap["描画軽量化 (beatoraja推奨)"];
            const animVal = optMap["チャートアニメーション"];
            if (
              Number.isFinite(liteVal) && liteVal >= 914 && liteVal <= 916 &&
              Number.isFinite(animVal) && animVal >= 912 && animVal <= 913
            ) {
              const fbMap = { 917: "keiz", 918: "komasan", 919: "walkure", 920: null };
              if (Object.prototype.hasOwnProperty.call(fbMap, estVal)) {
                return { source: fbMap[estVal], reason: `skin:config_player.json(op=${estVal},fallback)` };
              }
            }
          }
        }
      }
    } catch {}
  }

  return { source: null, reason: "not-found" };
}

function resolveDefaultEstSource(scoreDbPath, radarDir, sources, guiCfg) {
  const validSources = ["walkure", "komasan", "keiz"];
  const allEmpty = validSources.every((k) => !sources[k] || sources[k].matchedCount === 0);
  const isUsable = (s) => validSources.includes(s) && (allEmpty || (sources[s] && sources[s].matchedCount > 0));

  const detected = detectSkinEstSource(scoreDbPath, radarDir);
  if (detected.source && isUsable(detected.source)) {
    return detected;
  }

  if (guiCfg && guiCfg.estSource) {
    const g = String(guiCfg.estSource).trim().toLowerCase();
    if (isUsable(g)) {
      return { source: g, reason: "gui-config.json" };
    }
  }

  for (const k of validSources) {
    if (sources[k] && sources[k].matchedCount > 0) {
      return { source: k, reason: "first-available" };
    }
  }

  return { source: "walkure", reason: "default" };
}

function buildHtmlReport(payload) {
  const defSrc = payload.defaultSource || "walkure";
  const jsonStr = JSON.stringify(payload).replace(/<\/script>/gi, "<\\/script>");
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>bms-radar Analytics — ${escapeHtml(payload.profileName)}</title>
<style>
  :root {
    --bg: #0c101b;
    --panel: #141a2b;
    --panel2: #1a2238;
    --border: #263252;
    --text: #e6ecf8;
    --muted: #8ea0c2;
    --accent: #6cc8ff;
    --gold: #ffd966;
    --green: #6be59d;
    --red: #ff6e7a;
    --purple: #b88cff;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 20px; background: var(--bg); color: var(--text);
    font-family: "Meiryo UI", "Yu Gothic UI", "Segoe UI", sans-serif;
    line-height: 1.5;
  }
  .wrap { max-width: 1360px; margin: 0 auto; }
  header {
    display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
    gap: 14px; padding: 18px 22px; background: linear-gradient(135deg, #162038, #111626);
    border: 1px solid var(--border); border-radius: 14px; margin-bottom: 18px;
  }
  h1 { margin: 0; font-size: 22px; letter-spacing: 0.4px; }
  .sub { color: var(--muted); font-size: 12.5px; margin-top: 4px; }
  .tabs { display: flex; gap: 8px; margin-bottom: 18px; flex-wrap: wrap; align-items: center; }
  .tab-btn {
    background: var(--panel); color: var(--muted); border: 1px solid var(--border);
    padding: 8px 16px; border-radius: 9px; cursor: pointer; font-weight: 700; font-size: 13px;
    transition: all 0.15s;
  }
  .tab-btn.active {
    background: rgba(108, 200, 255, 0.18); color: #fff; border-color: var(--accent);
  }
  .kpi-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 12px; margin-bottom: 18px;
  }
  .kpi {
    background: var(--panel); border: 1px solid var(--border); border-radius: 12px;
    padding: 14px 16px;
  }
  .kpi .k-lbl { color: var(--muted); font-size: 12px; }
  .kpi .k-val { font-size: 24px; font-weight: 800; margin-top: 4px; }
  .kpi .k-sub { color: var(--muted); font-size: 11.5px; margin-top: 2px; }
  .grid-2 { display: grid; grid-template-columns: 1.05fr 1.25fr; gap: 16px; margin-bottom: 18px; }
  @media (max-width: 980px) { .grid-2 { grid-template-columns: 1fr; } }
  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 14px;
    padding: 16px 18px; margin-bottom: 18px;
  }
  .card h2 {
    margin: 0 0 12px 0; font-size: 16px; display: flex; align-items: center; gap: 8px;
    border-bottom: 1px solid var(--border); padding-bottom: 8px;
  }
  .radar-box { display: flex; flex-direction: column; align-items: center; }
  .legend { display: flex; gap: 14px; font-size: 12px; color: var(--muted); margin-top: 8px; flex-wrap: wrap; }
  .legend span { display: inline-flex; align-items: center; gap: 6px; }
  .dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { padding: 7px 8px; border-bottom: 1px solid rgba(255,255,255,0.06); text-align: left; }
  th { color: var(--muted); font-weight: 700; white-space: nowrap; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr:hover td { background: rgba(255,255,255,0.03); }
  .badge {
    display: inline-block; padding: 2px 7px; border-radius: 6px; font-size: 11px; font-weight: 700;
  }
  .b-strong { background: rgba(107, 229, 157, 0.18); color: var(--green); }
  .b-weak { background: rgba(255, 110, 122, 0.18); color: var(--red); }
  .b-avg { background: rgba(142, 160, 194, 0.16); color: var(--muted); }
  .lamp-MAX, .lamp-PERFECT, .lamp-FC { color: #ffe066; font-weight: 800; }
  .lamp-EX-HARD { color: #ffcf5c; font-weight: 700; }
  .lamp-HARD { color: #ff7685; font-weight: 700; }
  .lamp-NORMAL { color: #6cc8ff; font-weight: 700; }
  .lamp-EASY { color: #6be59d; font-weight: 700; }
  .lamp-FAILED { color: #8b95ab; }
  .bar-chart { display: flex; align-items: flex-end; gap: 4px; height: 210px; padding: 12px 4px 26px 4px; overflow-x: auto; }
  .bar-col {
    flex: 1 0 28px; display: flex; flex-direction: column; align-items: center; height: 100%;
    justify-content: flex-end; position: relative;
  }
  .bar-stack { width: 100%; max-width: 30px; display: flex; flex-direction: column-reverse; border-radius: 4px 4px 0 0; overflow: hidden; }
  .bar-lbl { font-size: 10.5px; color: var(--muted); margin-top: 5px; white-space: nowrap; }
  .bar-cnt { font-size: 10px; color: var(--muted); margin-bottom: 2px; }
  .fs-bar-wrap { display: flex; height: 14px; border-radius: 7px; overflow: hidden; background: #222b44; min-width: 110px; }
  .fs-fast { background: #4ea8ff; }
  .fs-slow { background: #ff6b7b; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; align-items: center; }
  input[type="text"], select {
    background: var(--panel2); color: var(--text); border: 1px solid var(--border);
    padding: 6px 10px; border-radius: 8px; font-size: 12.5px;
  }
  .scroll-table { max-height: 440px; overflow: auto; }
  .scroll-table thead th { position: sticky; top: 0; background: var(--panel); z-index: 2; cursor: pointer; }
  .axis-tag {
    display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 11px; font-weight: 700;
    color: #0b101c;
  }
  .cal-nav { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
  .cal-nav-grp { display: flex; align-items: center; gap: 6px; }
  .cal-btn {
    background: var(--panel2); color: var(--text); border: 1px solid var(--border);
    padding: 4px 10px; border-radius: 7px; cursor: pointer; font-size: 12px; font-weight: 700;
  }
  .cal-btn:hover { border-color: var(--accent); }
  .cal-title { font-size: 15px; font-weight: 800; min-width: 108px; text-align: center; }
  .cal-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
  .cal-dow { text-align: center; font-size: 11px; color: var(--muted); font-weight: 700; padding-bottom: 4px; }
  .cal-cell {
    aspect-ratio: 1 / 0.88; min-height: 44px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.06);
    background: #101626; padding: 4px 5px; display: flex; flex-direction: column; justify-content: space-between;
    cursor: pointer; position: relative; transition: border-color 0.12s, transform 0.1s;
  }
  .cal-cell.empty { background: transparent; border-color: transparent; cursor: default; }
  .cal-cell:not(.empty):hover { border-color: var(--accent); }
  .cal-cell.selected { border: 2px solid var(--gold) !important; box-shadow: 0 0 0 1px rgba(255,217,102,0.3); }
  .cal-cell.today .cal-day { color: var(--gold); text-decoration: underline; }
  .cal-day { font-size: 11px; font-weight: 700; color: var(--muted); }
  .cal-cnt { font-size: 11.5px; font-weight: 800; text-align: right; color: #fff; }
  .cal-dot { position: absolute; top: 4px; right: 5px; width: 6px; height: 6px; border-radius: 50%; background: var(--green); }
  .day-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(105px, 1fr)); gap: 8px; margin-bottom: 10px; }
  .day-kpi { background: var(--panel2); border: 1px solid var(--border); border-radius: 9px; padding: 8px 10px; }
  .day-kpi .dk-l { font-size: 11px; color: var(--muted); }
  .day-kpi .dk-v { font-size: 17px; font-weight: 800; margin-top: 2px; }
  .day-ax-row { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
  .day-ax-chip { font-size: 11px; background: var(--panel2); border: 1px solid var(--border); border-radius: 6px; padding: 2px 7px; }
  .up-tag { display: inline-block; padding: 1px 5px; border-radius: 4px; font-size: 10px; font-weight: 800; margin-left: 3px; }
  .up-lamp { background: rgba(107, 229, 157, 0.22); color: var(--green); }
  .up-score { background: rgba(108, 200, 255, 0.22); color: var(--accent); }
  .up-bp { background: rgba(255, 194, 115, 0.22); color: #ffc273; }
  .tbl-tag {
    display: inline-block; padding: 1px 5px; border-radius: 4px; font-size: 10.5px; font-weight: 800;
    margin-right: 5px; vertical-align: 1px; background: rgba(142, 160, 194, 0.2); color: #d8e4ff;
    border: 1px solid rgba(142, 160, 194, 0.35);
  }
  .tbl-snso { background: rgba(255, 160, 220, 0.22); color: #ffb3e6; border-color: rgba(255, 160, 220, 0.45); }
  .tbl-st { background: rgba(184, 140, 255, 0.22); color: #d5b8ff; border-color: rgba(184, 140, 255, 0.45); }
  .tbl-sl { background: rgba(108, 200, 255, 0.22); color: #9be0ff; border-color: rgba(108, 200, 255, 0.45); }
  .tbl-oj { background: rgba(255, 217, 102, 0.22); color: #ffe380; border-color: rgba(255, 217, 102, 0.5); }
  .tbl-ins { background: rgba(255, 110, 122, 0.22); color: #ff9ba4; border-color: rgba(255, 110, 122, 0.45); }
  .tbl-ln { background: rgba(107, 229, 157, 0.22); color: #8ff2b7; border-color: rgba(107, 229, 157, 0.45); }
  details.all-logs-details { margin-top: 10px; border: 1px solid var(--border); border-radius: 9px; background: var(--panel2); padding: 6px 10px; }
  details.all-logs-details summary { cursor: pointer; font-size: 12.5px; font-weight: 700; color: var(--accent); user-select: none; }
  .view-bar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 18px; }
  .main-tabs { display: flex; gap: 8px; }
  .main-tab-btn {
    background: var(--panel); color: var(--muted); border: 1px solid var(--border);
    padding: 10px 22px; border-radius: 10px; cursor: pointer; font-weight: 800; font-size: 14px;
    transition: all 0.15s;
  }
  .main-tab-btn.active {
    background: linear-gradient(135deg, rgba(108,200,255,0.28), rgba(107,229,157,0.18));
    color: #fff; border-color: var(--accent); box-shadow: 0 0 12px rgba(108,200,255,0.18);
  }
  .view-pane.hidden { display: none; }
  .cfg-panel {
    background: var(--panel); border: 1px solid var(--border); border-radius: 12px;
    padding: 10px 14px; margin-bottom: 16px; display: flex; flex-wrap: wrap; gap: 14px; align-items: center;
    font-size: 12.5px;
  }
  .cfg-panel.hidden { display: none; }
  .cfg-grp { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .cfg-chk { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; user-select: none; color: var(--text); }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>bms-radar Analytics — ${escapeHtml(payload.profileName)}</h1>
      <div class="sub">生成日時: ${escapeHtml(payload.generatedAt)} ／ 照合済みプレイ譜面: ${payload.summary.matchedCharts.toLocaleString()} 曲（総プレイ ${payload.summary.totalPlays.toLocaleString()} 回・約 ${payload.summary.playHours} 時間）</div>
    </div>
  </header>

  <div class="view-bar">
    <div class="main-tabs">
      <button class="main-tab-btn active" data-view="cumulative">累計プレイ解析</button>
      <button class="main-tab-btn" data-view="daily">日別プレイ解析 &amp; カレンダー</button>
    </div>
    <div class="tabs" style="margin-bottom:0;">
      <span style="color:var(--muted);font-size:13px;font-weight:700;">推定難易度ソース:</span>
      <button class="tab-btn${defSrc === "walkure" ? " active" : ""}" data-src="walkure">walkure (E/N/H)</button>
      <button class="tab-btn${defSrc === "komasan" ? " active" : ""}" data-src="komasan">komasan (E/N/H)</button>
      <button class="tab-btn${defSrc === "keiz" ? " active" : ""}" data-src="keiz">keiz (st/sl)</button>
      <button class="cal-btn" id="toggleCfgBtn" style="padding:7px 12px;">⚙ 表示設定</button>
    </div>
  </div>

  <div id="cfgPanel" class="cfg-panel hidden">
    <div class="cfg-grp">
      <strong style="color:var(--muted);">難易度表シンボル数:</strong>
      <select id="cfgMaxSymbols">
        <option value="0">0 (非表示)</option>
        <option value="1">1 種類</option>
        <option value="2" selected>2 種類</option>
        <option value="3">3 種類</option>
        <option value="4">4 種類</option>
      </select>
    </div>
    <div class="cfg-grp" id="cfgSymChecks">
      <strong style="color:var(--muted);">表示対象シンボル:</strong>
    </div>
  </div>

  <!-- ===================== CUMULATIVE VIEW ===================== -->
  <div id="viewCumulative" class="view-pane">
  <div class="kpi-grid" id="kpiGrid"></div>

  <div class="card">
    <h2 style="justify-content:space-between;flex-wrap:wrap;">
      <span>プレイヤースキル（10軸レーダー Top 20 枠 — クリア力 / スコア力 分離） <span style="font-size:11px;font-weight:400;color:var(--muted);">対象: ★ / ★★ / st,sl,sn,so,sr / ◆ / ln</span></span>
      <span style="display:flex;gap:6px;font-size:12px;">
        <button class="cal-btn skill-mode-btn" data-smode="both" style="border-color:var(--accent);">両方</button>
        <button class="cal-btn skill-mode-btn" data-smode="clear">クリア力のみ</button>
        <button class="cal-btn skill-mode-btn" data-smode="score">スコア力のみ</button>
      </span>
    </h2>
    <div class="grid-2" style="margin-bottom:14px;">
      <div class="radar-box">
        <svg id="skillRadarSvg" width="440" height="390" viewBox="0 0 440 390"></svg>
        <div class="legend">
          <span><i class="dot" style="background:#6be59d"></i>クリア力（EASY=1.00 / HARD=1.09 + BP点）</span>
          <span><i class="dot" style="background:#6cc8ff"></i>スコア力（AAA=1.00）</span>
        </div>
      </div>
      <div style="overflow-x:auto">
        <div id="skillTotalsRow" style="display:flex;gap:12px;margin-bottom:10px;flex-wrap:wrap;"></div>
        <table id="skillAxisTable">
          <thead>
            <tr>
              <th>軸 (クリックで枠表示)</th>
              <th class="num">クリア力</th>
              <th class="num">ランプ点</th>
              <th class="num">BP点</th>
              <th class="num">スコア力</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </div>
    </div>
    <div style="border-top:1px solid var(--border);padding-top:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
        <strong id="skillTopTitle" style="font-size:13.5px;color:var(--gold);"></strong>
        <div style="display:flex;gap:6px;">
          <button class="cal-btn skill-top-tab" data-kind="clear" style="border-color:var(--green);">クリア力 Top 20</button>
          <button class="cal-btn skill-top-tab" data-kind="score">スコア力 Top 20</button>
        </div>
      </div>
      <div class="scroll-table" style="max-height:300px;">
        <table id="skillTopTable">
          <thead></thead>
          <tbody></tbody>
        </table>
      </div>
    </div>
  </div>

  <div class="grid-2">
    <div class="card">
      <h2>10軸 適正クリア帯レーダー</h2>
      <div class="radar-box">
        <svg id="radarSvg" width="440" height="390" viewBox="0 0 440 390"></svg>
        <div class="legend">
          <span><i class="dot" style="background:#6be59d"></i>EASY 適正ライン</span>
          <span><i class="dot" style="background:#ff6e7a"></i>HARD 適正ライン</span>
          <span><i class="dot" style="background:#ffd966"></i>全体平均ライン</span>
        </div>
      </div>
    </div>
    <div class="card">
      <h2>10軸 得意・苦手 &amp; FAST/SLOW 傾向</h2>
      <div style="overflow-x:auto">
        <table id="axisTable">
          <thead>
            <tr>
              <th>軸</th>
              <th class="num">曲数</th>
              <th class="num">EASY50%</th>
              <th class="num">HARD50%</th>
              <th class="num">適正帯CR</th>
              <th class="num">平均Rate</th>
              <th>得意/苦手</th>
              <th>FAST / SLOW (GR以下)</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </div>
    </div>
  </div>

  <div class="card">
    <h2>BPM帯別（10刻み）得意・苦手 &amp; FAST/SLOW 傾向</h2>
    <div class="grid-2" style="margin-bottom:0;grid-template-columns:1fr 1.25fr;">
      <div style="display:flex;flex-direction:column;align-items:center;">
        <svg id="bpmChartSvg" width="520" height="320" viewBox="0 0 520 320" style="max-width:100%;height:auto;"></svg>
        <div class="legend">
          <span><i class="dot" style="background:#6be59d"></i>EASY 適正ライン</span>
          <span><i class="dot" style="background:#ff6e7a"></i>HARD 適正ライン</span>
          <span><i class="dot" style="background:#4ea8ff"></i>FAST率 (%)</span>
        </div>
      </div>
      <div style="overflow-x:auto">
        <table id="bpmTable">
          <thead>
            <tr>
              <th>BPM帯</th>
              <th class="num">曲数</th>
              <th class="num">EASY50%</th>
              <th class="num">HARD50%</th>
              <th class="num">適正帯CR</th>
              <th class="num">平均Rate</th>
              <th>得意/苦手</th>
              <th>FAST / SLOW (GR以下)</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </div>
    </div>
  </div>

  <div class="card">
    <h2>難易度帯別 クリアランプ分布 &amp; 平均スコアレート</h2>
    <div class="legend" style="margin-bottom:8px;">
      <span><i class="dot" style="background:#ffe066"></i>FC+</span>
      <span><i class="dot" style="background:#ffb84d"></i>EXH</span>
      <span><i class="dot" style="background:#ff6e7a"></i>HARD</span>
      <span><i class="dot" style="background:#6cc8ff"></i>NORMAL</span>
      <span><i class="dot" style="background:#6be59d"></i>EASY</span>
      <span><i class="dot" style="background:#3a4563"></i>FAILED</span>
    </div>
    <div class="bar-chart" id="starBarChart"></div>
  </div>

  <div class="grid-2">
    <div class="card">
      <h2>狙い目：あと少しで EASY クリア候補</h2>
      <div class="scroll-table" style="max-height:340px;">
        <table id="nearEasyTable">
          <thead>
            <tr><th>曲名</th><th class="num">★</th><th class="num">最小BP</th><th class="num">BP率</th><th class="num">Rate</th><th>主軸</th></tr>
          </thead>
          <tbody></tbody>
        </table>
      </div>
    </div>
    <div class="card">
      <h2>狙い目：あと少しで HARD クリア候補</h2>
      <div class="scroll-table" style="max-height:340px;">
        <table id="nearHardTable">
          <thead>
            <tr><th>曲名</th><th class="num">★</th><th>現ランプ</th><th class="num">最小BP</th><th class="num">Rate</th><th>主軸</th></tr>
          </thead>
          <tbody></tbody>
        </table>
      </div>
    </div>
  </div>

  <div class="card">
    <h2>10軸別 ベストクリア譜面 &amp; 月別プレイ推移</h2>
    <div class="grid-2" style="margin-bottom:0;">
      <div style="overflow-x:auto">
        <table id="bestAxisTable">
          <thead>
            <tr><th>軸</th><th>HARD 最高★</th><th>EASY 最高★</th></tr>
          </thead>
          <tbody></tbody>
        </table>
      </div>
      <div>
        <div class="bar-chart" id="monthlyChart" style="height:220px;"></div>
      </div>
    </div>
  </div>

  <div class="card">
    <h2>プレイ済み譜面ブラウザ（レーダー×推定難易度）</h2>
    <div class="controls">
      <input type="text" id="searchInput" placeholder="曲名で検索..." style="width:240px;">
      <select id="lampFilter">
        <option value="all">全ランプ</option>
        <option value="5">HARD以上</option>
        <option value="3">EASY以上</option>
        <option value="1">FAILEDのみ</option>
      </select>
      <select id="axisFilter">
        <option value="all">全軸</option>
        ${AXES.map((a) => `<option value="${a.key}">${a.label} 100以上</option>`).join("")}
      </select>
      <select id="bpmFilter">
        <option value="all">全BPM</option>
        ${BPM_BANDS.map((b) => `<option value="${b.key}">BPM ${b.label}</option>`).join("")}
      </select>
      <select id="sortBy">
        <option value="est_desc">推定★ 高い順</option>
        <option value="rate_desc">スコアレート 高い順</option>
        <option value="plays_desc">プレイ回数 多い順</option>
        <option value="bp_asc">最小BP 少ない順</option>
        ${AXES.map((a) => `<option value="ax_${a.key}">${a.label} 高い順</option>`).join("")}
      </select>
      <span id="tableCount" style="color:var(--muted);font-size:12px;"></span>
    </div>
    <div class="scroll-table">
      <table id="allChartsTable">
        <thead>
          <tr>
            <th>曲名</th>
            <th class="num">BPM</th>
            <th class="num">★</th>
            <th>ランプ</th>
            <th class="num">Rate</th>
            <th class="num">BP</th>
            <th class="num">回数</th>
            <th>主軸</th>
            <th class="num">物量</th>
            <th class="num">瞬間</th>
            <th class="num">軸</th>
            <th class="num">ディレイ</th>
            <th class="num">皿</th>
            <th class="num">LN</th>
            <th class="num">縦連</th>
            <th class="num">ガチ</th>
            <th class="num">同時</th>
          </tr>
        </thead>
        <tbody></tbody>
      </table>
    </div>
  </div>
  </div> <!-- /#viewCumulative -->

  <!-- ===================== DAILY VIEW ===================== -->
  <div id="viewDaily" class="view-pane hidden">
    <div class="card">
      <h2>カレンダー &amp; 選択日サマリー</h2>
      <div class="grid-2" style="margin-bottom:0;grid-template-columns:0.95fr 1.35fr;">
        <div>
          <div class="cal-nav">
            <div class="cal-nav-grp">
              <button class="cal-btn" id="calPrevBtn">◀ 前月</button>
              <span class="cal-title" id="calMonthLabel"></span>
              <button class="cal-btn" id="calNextBtn">翌月 ▶</button>
            </div>
            <div class="cal-nav-grp">
              <button class="cal-btn" id="calTodayBtn">今日</button>
              <button class="cal-btn" id="calLatestBtn">最新プレイ日</button>
            </div>
          </div>
          <div class="cal-grid" id="calGrid"></div>
          <div class="legend" style="margin-top:8px;">
            <span><i class="dot" style="background:#1c3557"></i>1-4曲</span>
            <span><i class="dot" style="background:#265b8c"></i>5-14曲</span>
            <span><i class="dot" style="background:#2f85c4"></i>15-29曲</span>
            <span><i class="dot" style="background:#46b3e6"></i>30曲+</span>
            <span><i class="dot" style="background:#6be59d"></i>ランプ更新あり</span>
          </div>
        </div>
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <strong id="selectedDayTitle" style="font-size:17px;color:var(--gold);"></strong>
            <span id="selectedDaySub" style="font-size:12px;color:var(--muted);"></span>
          </div>
          <div class="day-kpis" id="dayKpis"></div>
          <div class="day-ax-row" id="dayAxRow"></div>
          <div style="font-size:12.5px;font-weight:700;color:var(--gold);margin:10px 0 6px 0;" id="dayUpdatesHeading"></div>
          <div class="scroll-table" style="max-height:250px;">
            <table id="dayUpdatesTable">
              <thead>
                <tr>
                  <th>時刻</th>
                  <th>曲名</th>
                  <th class="num">BPM</th>
                  <th class="num">★</th>
                  <th>ランプ</th>
                  <th class="num">Rate</th>
                  <th class="num">BP</th>
                  <th class="num">F%</th>
                  <th>主軸</th>
                </tr>
              </thead>
              <tbody></tbody>
            </table>
          </div>
          <details class="all-logs-details" id="dayAllLogsDetails">
            <summary id="dayAllLogsSummary">全プレイ履歴を表示</summary>
            <div class="scroll-table" style="max-height:300px;margin-top:6px;">
              <table id="dayAllLogsTable">
                <thead>
                  <tr>
                    <th>時刻</th>
                    <th>曲名</th>
                    <th class="num">BPM</th>
                    <th class="num">★</th>
                    <th>ランプ</th>
                    <th class="num">Rate</th>
                    <th class="num">BP</th>
                    <th class="num">F%</th>
                    <th>主軸</th>
                  </tr>
                </thead>
                <tbody></tbody>
              </table>
            </div>
          </details>
        </div>
      </div>
    </div>

    <div class="grid-2" id="dayDetailSection1">
      <div class="card">
        <h2>この日の選曲傾向 10軸レーダー（累計平均との比較）</h2>
        <div class="radar-box">
          <svg id="dayRadarSvg" width="440" height="380" viewBox="0 0 440 380"></svg>
          <div class="legend">
            <span><i class="dot" style="background:#6cc8ff"></i>この日の選曲平均</span>
            <span><i class="dot" style="background:#ffd966"></i>累計全曲平均</span>
          </div>
        </div>
      </div>
      <div class="card">
        <h2>この日の 10軸別 パフォーマンス &amp; FAST/SLOW 傾向</h2>
        <div style="overflow-x:auto">
          <table id="dayAxisTable">
            <thead>
              <tr>
                <th>軸</th>
                <th class="num">選曲平均</th>
                <th class="num">主軸曲数</th>
                <th class="num">クリア率</th>
                <th class="num">平均Rate</th>
                <th>FAST / SLOW (GR以下)</th>
              </tr>
            </thead>
            <tbody></tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card" id="dayDetailSection2">
      <h2>この日の BPM帯別（10刻み）選曲数・クリア率 &amp; FAST/SLOW 傾向</h2>
      <div class="grid-2" style="margin-bottom:0;grid-template-columns:1fr 1.25fr;">
        <div style="display:flex;flex-direction:column;align-items:center;">
          <svg id="dayBpmSvg" width="520" height="290" viewBox="0 0 520 290" style="max-width:100%;height:auto;"></svg>
          <div class="legend">
            <span><i class="dot" style="background:#3a7bd5"></i>選曲数（ユニーク）</span>
            <span><i class="dot" style="background:#6be59d"></i>クリア率 (%)</span>
            <span><i class="dot" style="background:#4ea8ff"></i>FAST率 (%)</span>
          </div>
        </div>
        <div style="overflow-x:auto">
          <table id="dayBpmTable">
            <thead>
              <tr>
                <th>BPM帯</th>
                <th class="num">曲数</th>
                <th class="num">クリア</th>
                <th class="num">クリア率</th>
                <th class="num">平均Rate</th>
                <th>FAST / SLOW (GR以下)</th>
              </tr>
            </thead>
            <tbody></tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card" id="dayDetailSection3">
      <h2>この日の 難易度帯別 プレイ＆ランプ分布</h2>
      <div class="legend" style="margin-bottom:8px;">
        <span><i class="dot" style="background:#ffe066"></i>FC+</span>
        <span><i class="dot" style="background:#ffb84d"></i>EXH</span>
        <span><i class="dot" style="background:#ff6e7a"></i>HARD</span>
        <span><i class="dot" style="background:#6cc8ff"></i>NORMAL</span>
        <span><i class="dot" style="background:#6be59d"></i>EASY</span>
        <span><i class="dot" style="background:#3a4563"></i>FAILED</span>
      </div>
      <div class="bar-chart" id="dayStarBarChart"></div>
    </div>
  </div> <!-- /#viewDaily -->
</div>

<script>
const DATA = ${jsonStr};
const AXES = DATA.axes;
const AXIS_MAP = Object.fromEntries(AXES.map(a => [a.key, a]));
const LAMP_NAMES = {0:"NOPLAY",1:"FAILED",2:"ASSIST",3:"EASY",4:"NORMAL",5:"HARD",6:"EX-HARD",7:"FC",8:"PERFECT",9:"MAX"};

let currentSrc = DATA.defaultSource || "walkure";
let currentView = "cumulative";
let skillRadarMode = "both";
let selectedSkillAxis = "notes";
let selectedSkillKind = "clear";
const TODAY_YMD = DATA.todayDate;
let selectedYmd = (DATA.daily[TODAY_YMD] ? TODAY_YMD : (DATA.latestPlayDate || TODAY_YMD));
let calYear = Number(selectedYmd.slice(0, 4));
let calMonth = Number(selectedYmd.slice(5, 7)); // 1..12

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
const CFG_KEY = "bms_play_analytics_ui_cfg_v1";
const SYM_GROUPS = [
  { id: "snso", label: "sn / so (Supernova / Solar)" },
  { id: "stsl", label: "st / sl (Stella / Satellite)" },
  { id: "oj", label: "★★ (Overjoy)" },
  { id: "ins", label: "★ / ▼ (発狂)" },
  { id: "sr", label: "sr (Starlight)" },
  { id: "ln", label: "◆ / ln (LN)" },
  { id: "norm", label: "☆ / ▽ (通常)" },
  { id: "other", label: "その他" },
];

function loadUiCfg() {
  const def = {
    maxSymbols: 2,
    enabledGroups: { snso: true, stsl: true, oj: true, ins: true, sr: true, ln: true, norm: true, other: true },
  };
  try {
    const raw = localStorage.getItem(CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        maxSymbols: Number.isFinite(Number(parsed.maxSymbols)) ? Number(parsed.maxSymbols) : 2,
        enabledGroups: { ...def.enabledGroups, ...(parsed.enabledGroups || {}) },
      };
    }
  } catch {}
  return def;
}

let uiCfg = loadUiCfg();
function saveUiCfg() {
  try { localStorage.setItem(CFG_KEY, JSON.stringify(uiCfg)); } catch {}
}

function classifySymGroup(tl) {
  if (!tl) return "other";
  if (tl.startsWith("sn") || tl.startsWith("so")) return "snso";
  if (tl.startsWith("st") || tl.startsWith("sl")) return "stsl";
  if (tl.startsWith("★★")) return "oj";
  if (tl.startsWith("★") || tl.startsWith("▼")) return "ins";
  if (tl.startsWith("sr")) return "sr";
  if (tl.startsWith("◆") || tl.startsWith("ln")) return "ln";
  if (tl.startsWith("☆") || tl.startsWith("▽")) return "norm";
  return "other";
}

function fmtStar(v, src) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  const s = src || currentSrc;
  const n = Number(v);
  if (s === "keiz") {
    if (n >= -0.005) return "st" + Math.max(0, n).toFixed(2);
    if (n >= -13.005) return "sl" + Math.max(0, n + 13).toFixed(2);
    return "sr" + (n + 26).toFixed(2);
  }
  return "★" + n.toFixed(2);
}
function fmtTick(v) {
  if (currentSrc === "keiz") {
    if (v >= -0.005) return "st" + Math.round(Math.max(0, v));
    if (v >= -13.005) return "sl" + Math.round(Math.max(0, v + 13));
    return "sr" + Math.round(v + 26);
  }
  return "★" + Math.round(v);
}
function pickDayEst(obj) {
  if (!obj) return null;
  if (currentSrc === "keiz") return obj.ez;
  if (currentSrc === "komasan") return obj.ek;
  if (currentSrc === "walkure") return obj.ew;
  return obj.eb;
}
function fmtTblTag(tlInput) {
  if (!tlInput || uiCfg.maxSymbols <= 0) return "";
  const arr = Array.isArray(tlInput) ? tlInput : (typeof tlInput === "string" && tlInput ? [tlInput] : []);
  const picked = [];
  for (let i = 0; i < arr.length && picked.length < uiCfg.maxSymbols; i++) {
    const tl = arr[i];
    if (!tl) continue;
    const grp = classifySymGroup(tl);
    if (!uiCfg.enabledGroups[grp]) continue;
    let cls = "tbl-tag";
    if (grp === "snso") cls += " tbl-snso";
    else if (tl.startsWith("st")) cls += " tbl-st";
    else if (tl.startsWith("sl")) cls += " tbl-sl";
    else if (grp === "oj") cls += " tbl-oj";
    else if (grp === "ins") cls += " tbl-ins";
    else if (grp === "ln") cls += " tbl-ln";
    picked.push('<span class="' + cls + '">' + esc(tl) + '</span>');
  }
  return picked.join("");
}

function renderKpis(srcData) {
  const s = DATA.summary;
  const kpis = [
    { lbl: "推定 EASY 50% ライン", val: fmtStar(srcData.easy50), sub: "上位10曲平均: " + fmtStar(srcData.easyTop10), color: "var(--green)" },
    { lbl: "推定 HARD 50% ライン", val: fmtStar(srcData.hard50), sub: "上位10曲平均: " + fmtStar(srcData.hardTop10), color: "var(--red)" },
    { lbl: "照合済み譜面数", val: srcData.matchedCount.toLocaleString(), sub: "プレイ済み全 " + s.matchedCharts.toLocaleString() + " 曲中", color: "var(--accent)" },
    { lbl: "平均 EX スコアレート", val: s.avgRate.toFixed(2) + "%", sub: "HARD以上: " + s.hardCount.toLocaleString() + " / EASY+: " + s.easyCount.toLocaleString(), color: "var(--gold)" },
    { lbl: "全体 FAST / SLOW (GR以下)", val: s.fastRatio !== null ? ("F " + s.fastRatio + "%") : "-", sub: s.fastRatio !== null ? ("SLOW " + (100 - s.fastRatio).toFixed(1) + "%") : "", color: "#7cc8ff" },
  ];
  document.getElementById("kpiGrid").innerHTML = kpis.map(k =>
    '<div class="kpi"><div class="k-lbl">' + k.lbl + '</div><div class="k-val" style="color:' + k.color + '">' + k.val + '</div><div class="k-sub">' + k.sub + '</div></div>'
  ).join("");
}

function renderRadar(srcData) {
  const svg = document.getElementById("radarSvg");
  const cx = 220, cy = 195, R = 135;
  const stats = srcData.axisStats;
  const vals = stats.flatMap(a => [a.easy50 ?? a.easyTop, a.hard50 ?? a.hardTop]).filter(v => v !== null);
  const maxV = currentSrc === "keiz"
    ? Math.ceil((Math.max(...vals, 2) + 1.5) / 2) * 2
    : Math.max(20, Math.ceil((Math.max(...vals, 15) + 2) / 5) * 5);
  const minV = currentSrc === "keiz"
    ? Math.floor((Math.min(...vals, -10) - 1.5) / 2) * 2
    : Math.max(0, Math.floor((Math.min(...vals, 5) - 3) / 5) * 5);
  const span = Math.max(4, maxV - minV);

  const pt = (idx, val) => {
    const deg = -18 + idx * 36;
    const rad = deg * Math.PI / 180;
    const ratio = val === null ? 0.1 : Math.max(0.08, Math.min(1.0, (val - minV) / span));
    return [cx + R * ratio * Math.sin(rad), cy - R * ratio * Math.cos(rad)];
  };

  let html = "";
  // Rings
  for (let step = 1; step <= 4; step++) {
    const r = (R * step) / 4;
    const ringPts = AXES.map((_, i) => {
      const rad = (-18 + i * 36) * Math.PI / 180;
      return (cx + r * Math.sin(rad)).toFixed(1) + "," + (cy - r * Math.cos(rad)).toFixed(1);
    }).join(" ");
    html += '<polygon points="' + ringPts + '" fill="none" stroke="rgba(160,185,230,0.22)" stroke-width="1"/>';
    const labelV = minV + (span * step) / 4;
    html += '<text x="' + (cx + 4) + '" y="' + (cy - r + 11) + '" fill="#7f93b8" font-size="10">' + fmtTick(labelV) + '</text>';
  }
  // Spokes + axis labels
  stats.forEach((a, i) => {
    const rad = (-18 + i * 36) * Math.PI / 180;
    const x2 = cx + R * Math.sin(rad);
    const y2 = cy - R * Math.cos(rad);
    html += '<line x1="' + cx + '" y1="' + cy + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="rgba(160,185,230,0.2)" stroke-width="1"/>';
    const lx = cx + (R + 26) * Math.sin(rad);
    const ly = cy - (R + 22) * Math.cos(rad);
    const anchor = Math.abs(Math.sin(rad)) < 0.2 ? "middle" : (Math.sin(rad) > 0 ? "start" : "end");
    const deltaStr = a.strengthDelta !== null ? ((a.strengthDelta >= 0 ? "+" : "") + a.strengthDelta.toFixed(1)) : "";
    html += '<text x="' + lx.toFixed(1) + '" y="' + (ly + 4).toFixed(1) + '" text-anchor="' + anchor + '" fill="' + a.color + '" font-size="12" font-weight="700">' + esc(a.label) + '</text>';
    if (deltaStr) {
      const dc = a.strengthDelta >= 0.4 ? "#6be59d" : (a.strengthDelta <= -0.4 ? "#ff6e7a" : "#8ea0c2");
      html += '<text x="' + lx.toFixed(1) + '" y="' + (ly + 17).toFixed(1) + '" text-anchor="' + anchor + '" fill="' + dc + '" font-size="10.5" font-weight="700">' + deltaStr + '</text>';
    }
  });

  // Mean circle polygon
  if (srcData.easy50 !== null) {
    const meanPts = AXES.map((_, i) => pt(i, srcData.easy50).map(n => n.toFixed(1)).join(",")).join(" ");
    html += '<polygon points="' + meanPts + '" fill="none" stroke="#ffd966" stroke-width="1.4" stroke-dasharray="4,3"/>';
  }
  // EASY polygon
  const easyPts = stats.map((a, i) => pt(i, a.easy50 ?? a.easyTop).map(n => n.toFixed(1)).join(",")).join(" ");
  html += '<polygon points="' + easyPts + '" fill="rgba(107,229,157,0.22)" stroke="#6be59d" stroke-width="2.2"/>';
  // HARD polygon
  const hardPts = stats.map((a, i) => pt(i, a.hard50 ?? a.hardTop).map(n => n.toFixed(1)).join(",")).join(" ");
  html += '<polygon points="' + hardPts + '" fill="rgba(255,110,122,0.22)" stroke="#ff6e7a" stroke-width="2.2"/>';

  svg.innerHTML = html;
}

function renderAxisTable(srcData) {
  const tbody = document.querySelector("#axisTable tbody");
  tbody.innerHTML = srcData.axisStats.map(a => {
    let badge = '<span class="badge b-avg">標準</span>';
    if (a.strengthDelta !== null) {
      const lowNote = (a.effN !== undefined && a.effN < 12) ? ' (少)' : '';
      if (a.strengthDelta >= 0.35) badge = '<span class="badge b-strong">得意 +' + a.strengthDelta.toFixed(2) + lowNote + '</span>';
      else if (a.strengthDelta <= -0.35) badge = '<span class="badge b-weak">苦手 ' + a.strengthDelta.toFixed(2) + lowNote + '</span>';
      else badge = '<span class="badge b-avg">' + (a.strengthDelta >= 0 ? "+" : "") + a.strengthDelta.toFixed(2) + lowNote + '</span>';
    }
    const fsCell = a.fastRatio !== null
      ? '<div style="display:flex;align-items:center;gap:6px;"><div class="fs-bar-wrap"><div class="fs-fast" style="width:' + a.fastRatio + '%"></div><div class="fs-slow" style="width:' + (100 - a.fastRatio) + '%"></div></div><span style="font-size:11px;color:var(--muted);">F' + a.fastRatio + '%</span></div>'
      : '-';
    return '<tr>' +
      '<td><span class="axis-tag" style="background:' + a.color + '">' + esc(a.label) + '</span></td>' +
      '<td class="num">' + a.chartCount + '</td>' +
      '<td class="num" style="color:var(--green)">' + fmtStar(a.easy50 ?? a.easyTop) + '</td>' +
      '<td class="num" style="color:var(--red)">' + fmtStar(a.hard50 ?? a.hardTop) + '</td>' +
      '<td class="num">' + (a.bandEasyRate !== null ? a.bandEasyRate + '%' : '-') + '</td>' +
      '<td class="num">' + (a.avgRate !== null ? a.avgRate + '%' : '-') + '</td>' +
      '<td>' + badge + '</td>' +
      '<td>' + fsCell + '</td>' +
      '</tr>';
  }).join("");
}

function renderBpmSection(srcData) {
  const stats = srcData.bpmStats || [];
  const tbody = document.querySelector("#bpmTable tbody");
  tbody.innerHTML = stats.map(b => {
    let badge = '<span class="badge b-avg">-</span>';
    if (b.strengthDelta !== null) {
      const lowNote = (b.effN !== undefined && b.effN < 12) ? ' (少)' : '';
      if (b.strengthDelta >= 0.35) badge = '<span class="badge b-strong">得意 +' + b.strengthDelta.toFixed(2) + lowNote + '</span>';
      else if (b.strengthDelta <= -0.35) badge = '<span class="badge b-weak">苦手 ' + b.strengthDelta.toFixed(2) + lowNote + '</span>';
      else badge = '<span class="badge b-avg">' + (b.strengthDelta >= 0 ? "+" : "") + b.strengthDelta.toFixed(2) + lowNote + '</span>';
    }
    const fsCell = b.fastRatio !== null
      ? '<div style="display:flex;align-items:center;gap:6px;"><div class="fs-bar-wrap"><div class="fs-fast" style="width:' + b.fastRatio + '%"></div><div class="fs-slow" style="width:' + (100 - b.fastRatio) + '%"></div></div><span style="font-size:11px;color:var(--muted);">F' + b.fastRatio + '%</span></div>'
      : '-';
    return '<tr>' +
      '<td style="font-weight:700;white-space:nowrap;">' + esc(b.label) + '</td>' +
      '<td class="num">' + b.chartCount + '</td>' +
      '<td class="num" style="color:var(--green)">' + fmtStar(b.easy50 ?? b.easyTop) + '</td>' +
      '<td class="num" style="color:var(--red)">' + fmtStar(b.hard50 ?? b.hardTop) + '</td>' +
      '<td class="num">' + (b.bandEasyRate !== null ? b.bandEasyRate + '%' : '-') + '</td>' +
      '<td class="num">' + (b.avgRate !== null ? b.avgRate + '%' : '-') + '</td>' +
      '<td>' + badge + '</td>' +
      '<td>' + fsCell + '</td>' +
      '</tr>';
  }).join("");

  // SVG line chart for BPM-band EASY/HARD & FAST%
  const svg = document.getElementById("bpmChartSvg");
  const W = 520, H = 320, padL = 38, padR = 36, padT = 22, padB = 46;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const vals = stats.flatMap(b => [b.easy50 ?? b.easyTop, b.hard50 ?? b.hardTop]).filter(v => v !== null);
  const maxV = currentSrc === "keiz"
    ? Math.ceil((Math.max(...vals, 2) + 2) / 2) * 2
    : Math.max(22, Math.ceil((Math.max(...vals, 18) + 2) / 5) * 5);
  const minV = currentSrc === "keiz"
    ? Math.floor((Math.min(...vals, -13) - 1) / 2) * 2
    : 0;

  const xOf = (i) => padL + (stats.length > 1 ? (i / (stats.length - 1)) * plotW : plotW / 2);
  const yStar = (v) => padT + plotH * (1 - Math.max(0, Math.min(1, (v - minV) / (maxV - minV))));
  const yPct = (p) => padT + plotH * (1 - Math.max(0, Math.min(1, p / 100)));

  let html = "";
  for (let step = 0; step <= 4; step++) {
    const v = minV + ((maxV - minV) * step) / 4;
    const y = yStar(v);
    html += '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="rgba(160,185,230,0.16)" stroke-width="1"/>';
    html += '<text x="' + (padL - 5) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end" fill="#8ea0c2" font-size="10">' + fmtTick(v) + '</text>';
    const p = step * 25;
    html += '<text x="' + (W - padR + 4) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="start" fill="#4ea8ff" font-size="9.5">' + p + '%</text>';
  }

  // X labels
  stats.forEach((b, i) => {
    const x = xOf(i);
    const shortLbl = b.label.replace(/-\d+$/, "");
    html += '<text x="' + x.toFixed(1) + '" y="' + (H - padB + 16) + '" text-anchor="middle" fill="#8ea0c2" font-size="9.5" transform="rotate(-35 ' + x.toFixed(1) + ' ' + (H - padB + 16) + ')">' + esc(shortLbl) + '</text>';
  });

  const buildPath = (getter, yFn, color, dash) => {
    let d = "";
    let dots = "";
    stats.forEach((b, i) => {
      const v = getter(b);
      if (v === null || b.chartCount < 3) return;
      const x = xOf(i).toFixed(1), y = yFn(v).toFixed(1);
      d += (d ? " L" : "M") + x + "," + y;
      dots += '<circle cx="' + x + '" cy="' + y + '" r="3.2" fill="' + color + '"><title>' + esc(b.label) + ': ' + v + '</title></circle>';
    });
    return (d ? '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="2.2"' + (dash ? ' stroke-dasharray="' + dash + '"' : '') + '/>' : '') + dots;
  };

  html += buildPath(b => b.fastRatio, yPct, "#4ea8ff", "4,3");
  html += buildPath(b => b.easy50 ?? b.easyTop, yStar, "#6be59d", null);
  html += buildPath(b => b.hard50 ?? b.hardTop, yStar, "#ff6e7a", null);
  svg.innerHTML = html;
}

function renderStarBins(srcData) {
  const box = document.getElementById("starBarChart");
  const bins = srcData.starBins;
  const maxT = Math.max(1, ...bins.map(b => b.total));
  box.innerHTML = bins.map(b => {
    const hTotal = Math.max(8, Math.round((b.total / maxT) * 150));
    const seg = (cnt, col) => cnt > 0 ? '<div style="height:' + (100 * cnt / b.total).toFixed(2) + '%;background:' + col + ';" title="' + b.label + ': ' + cnt + '曲"></div>' : '';
    return '<div class="bar-col" title="' + b.label + ' (' + b.total + '曲 / 平均Rate ' + b.avgRate + '%)">' +
      '<div class="bar-cnt">' + b.total + '</div>' +
      '<div class="bar-stack" style="height:' + hTotal + 'px;">' +
      seg(b.fc, "#ffe066") + seg(b.exh, "#ffb84d") + seg(b.hard, "#ff6e7a") +
      seg(b.normal, "#6cc8ff") + seg(b.easy, "#6be59d") + seg(b.failed, "#3a4563") +
      '</div><div class="bar-lbl">' + esc(b.label) + '</div></div>';
  }).join("");
}

function renderRecommendations(srcData) {
  const axTag = (k, v) => {
    const ax = AXIS_MAP[k] || { label: k, color: "#aaa" };
    return '<span class="axis-tag" style="background:' + ax.color + '">' + esc(ax.label) + ' ' + v + '</span>';
  };
  document.querySelector("#nearEasyTable tbody").innerHTML = srcData.nearEasy.map(c =>
    '<tr><td>' + fmtTblTag(c.tl) + esc(c.title) + '</td><td class="num" style="color:var(--green)">' + fmtStar(c.est) + '</td><td class="num">' + (c.bp >= 0 ? c.bp : "-") + '</td><td class="num">' + c.bpRatio + '%</td><td class="num">' + c.rate + '%</td><td>' + axTag(c.topAxis, c.topAxisVal) + '</td></tr>'
  ).join("") || '<tr><td colspan="6" style="color:var(--muted)">該当なし</td></tr>';

  document.querySelector("#nearHardTable tbody").innerHTML = srcData.nearHard.map(c =>
    '<tr><td>' + fmtTblTag(c.tl) + esc(c.title) + '</td><td class="num" style="color:var(--red)">' + fmtStar(c.est) + '</td><td class="lamp-' + c.lamp + '">' + c.lamp + '</td><td class="num">' + (c.bp >= 0 ? c.bp : "-") + '</td><td class="num">' + c.rate + '%</td><td>' + axTag(c.topAxis, c.topAxisVal) + '</td></tr>'
  ).join("") || '<tr><td colspan="6" style="color:var(--muted)">該当なし</td></tr>';
}

function renderBestAndMonthly(srcData) {
  document.querySelector("#bestAxisTable tbody").innerHTML = srcData.axisStats.map(a => {
    const h = a.bestHard ? ('<strong style="color:var(--red)">' + fmtStar(a.bestHard.est) + '</strong> ' + fmtTblTag(a.bestHard.tl) + esc(a.bestHard.title)) : '-';
    const e = a.bestEasy ? ('<strong style="color:var(--green)">' + fmtStar(a.bestEasy.est) + '</strong> ' + fmtTblTag(a.bestEasy.tl) + esc(a.bestEasy.title)) : '-';
    return '<tr><td><span class="axis-tag" style="background:' + a.color + '">' + esc(a.label) + '</span></td><td>' + h + '</td><td>' + e + '</td></tr>';
  }).join("");

  const box = document.getElementById("monthlyChart");
  const ms = DATA.monthly;
  const maxP = Math.max(1, ...ms.map(m => m.plays));
  box.innerHTML = ms.map(m => {
    const hTotal = Math.max(8, Math.round((m.plays / maxP) * 155));
    const hardPct = (100 * m.hards / m.plays).toFixed(1);
    const clrPct = (100 * Math.max(0, m.clears - m.hards) / m.plays).toFixed(1);
    const failPct = (100 * Math.max(0, m.plays - m.clears) / m.plays).toFixed(1);
    return '<div class="bar-col" title="' + m.ym + ': ' + m.plays + '回 (HARD+ ' + m.hards + ' / EASY+ ' + m.clears + ' / 平均Rate ' + m.avgRate + '%)">' +
      '<div class="bar-cnt">' + m.plays + '</div>' +
      '<div class="bar-stack" style="height:' + hTotal + 'px;">' +
      '<div style="height:' + hardPct + '%;background:#ff6e7a;"></div>' +
      '<div style="height:' + clrPct + '%;background:#6be59d;"></div>' +
      '<div style="height:' + failPct + '%;background:#3a4563;"></div>' +
      '</div><div class="bar-lbl">' + esc(m.ym.slice(2)) + '</div></div>';
  }).join("");
}

function renderAllChartsTable() {
  const q = document.getElementById("searchInput").value.trim().toLowerCase();
  const lampF = document.getElementById("lampFilter").value;
  const axF = document.getElementById("axisFilter").value;
  const bpmF = document.getElementById("bpmFilter").value;
  const sortBy = document.getElementById("sortBy").value;

  const getEst = (c) => {
    const e = c.e[currentSrc];
    return e ? e[0] : null;
  };

  let list = DATA.charts.filter(c => {
    if (q && !c.t.toLowerCase().includes(q)) return false;
    if (lampF === "5" && c.l < 5) return false;
    if (lampF === "3" && c.l < 3) return false;
    if (lampF === "1" && c.l !== 1) return false;
    if (axF !== "all") {
      const idx = AXES.findIndex(a => a.key === axF);
      if (idx >= 0 && (c.s[idx] || 0) < 100) return false;
    }
    if (bpmF !== "all" && c.bk !== bpmF) return false;
    return true;
  });

  list.sort((a, b) => {
    if (sortBy === "est_desc") return (getEst(b) ?? -99) - (getEst(a) ?? -99);
    if (sortBy === "rate_desc") return b.r - a.r;
    if (sortBy === "plays_desc") return b.p - a.p;
    if (sortBy === "bp_asc") return (a.b < 0 ? 99999 : a.b) - (b.b < 0 ? 99999 : b.b);
    if (sortBy.startsWith("ax_")) {
      const idx = AXES.findIndex(x => x.key === sortBy.slice(3));
      return (b.s[idx] || 0) - (a.s[idx] || 0);
    }
    return 0;
  });

  document.getElementById("tableCount").textContent = list.length.toLocaleString() + " 曲ヒット（上位 250 件表示）";
  const tbody = document.querySelector("#allChartsTable tbody");
  tbody.innerHTML = list.slice(0, 250).map(c => {
    const est = getEst(c);
    const lName = LAMP_NAMES[c.l] || "FAILED";
    const ax = AXIS_MAP[c.a] || { label: c.a, color: "#aaa" };
    // s order matches AXES: notes(0), peak(1), axis(2), delay(3), scratch(4), gimmick(5), ln(6), jack(7), gachi(8), chord(9)
    return '<tr>' +
      '<td>' + fmtTblTag(c.tl) + esc(c.t) + '</td>' +
      '<td class="num">' + (c.bm > 0 ? Math.round(c.bm) : "-") + '</td>' +
      '<td class="num" style="color:var(--gold)">' + fmtStar(est) + '</td>' +
      '<td class="lamp-' + lName + '">' + lName + '</td>' +
      '<td class="num">' + c.r.toFixed(1) + '%</td>' +
      '<td class="num">' + (c.b >= 0 ? c.b : "-") + '</td>' +
      '<td class="num">' + c.p + '</td>' +
      '<td><span class="axis-tag" style="background:' + ax.color + '">' + esc(ax.label) + '</span></td>' +
      '<td class="num">' + c.s[0] + '</td>' +
      '<td class="num">' + c.s[1] + '</td>' +
      '<td class="num">' + c.s[2] + '</td>' +
      '<td class="num">' + c.s[3] + '</td>' +
      '<td class="num">' + c.s[4] + '</td>' +
      '<td class="num">' + c.s[6] + '</td>' +
      '<td class="num">' + c.s[7] + '</td>' +
      '<td class="num">' + c.s[8] + '</td>' +
      '<td class="num">' + c.s[9] + '</td>' +
      '</tr>';
  }).join("");
}

function renderCalendar() {
  const lbl = document.getElementById("calMonthLabel");
  lbl.textContent = calYear + "年 " + calMonth + "月";
  const grid = document.getElementById("calGrid");
  const dows = ["日", "月", "火", "水", "木", "金", "土"];
  let html = dows.map((d, i) => '<div class="cal-dow" style="' + (i===0?'color:#ff8a96;':i===6?'color:#7cc8ff;':'') + '">' + d + '</div>').join("");

  const firstDow = new Date(calYear, calMonth - 1, 1).getDay();
  const daysInMonth = new Date(calYear, calMonth, 0).getDate();
  for (let i = 0; i < firstDow; i++) {
    html += '<div class="cal-cell empty"></div>';
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const ymd = calYear + "-" + String(calMonth).padStart(2, "0") + "-" + String(day).padStart(2, "0");
    const info = DATA.daily[ymd];
    const u = info ? (info.u ?? info.p) : 0;
    const p = info ? info.p : 0;
    let bg = "#101626";
    if (u >= 30) bg = "#2b6f9e";
    else if (u >= 15) bg = "#215580";
    else if (u >= 5) bg = "#1a4166";
    else if (u >= 1) bg = "#162d4a";
    const cls = ["cal-cell"];
    if (ymd === selectedYmd) cls.push("selected");
    if (ymd === TODAY_YMD) cls.push("today");
    const dot = (info && info.lu > 0) ? '<span class="cal-dot" title="ランプ更新 ' + info.lu + '件"></span>' : '';
    const tip = u > 0 ? (ymd + ': ' + u + '曲 (' + p + '回プレイ)') : ymd;
    html += '<div class="' + cls.join(" ") + '" data-ymd="' + ymd + '" title="' + tip + '" style="background:' + bg + ';">' +
      dot +
      '<div class="cal-day">' + day + '</div>' +
      '<div class="cal-cnt">' + (u > 0 ? u : "") + '</div>' +
      '</div>';
  }
  grid.innerHTML = html;
  grid.querySelectorAll(".cal-cell[data-ymd]").forEach(el => {
    el.addEventListener("click", () => {
      selectedYmd = el.dataset.ymd;
      renderCalendar();
      renderSelectedDay();
    });
  });
}

function renderDayRadar(dayAxes) {
  const svg = document.getElementById("dayRadarSvg");
  const baseAxes = DATA.summary.avgAxes || AXES.map(() => 0);
  if (!dayAxes) {
    svg.innerHTML = '<text x="220" y="190" text-anchor="middle" fill="#8ea0c2" font-size="13">データなし</text>';
    return;
  }
  const cx = 220, cy = 190, R = 132;
  const maxV = Math.max(150, Math.ceil((Math.max(...dayAxes, ...baseAxes, 120) + 20) / 50) * 50);
  const pt = (idx, val) => {
    const rad = (-18 + idx * 36) * Math.PI / 180;
    const ratio = Math.max(0.05, Math.min(1.0, val / maxV));
    return [cx + R * ratio * Math.sin(rad), cy - R * ratio * Math.cos(rad)];
  };
  let html = "";
  for (let step = 1; step <= 4; step++) {
    const r = (R * step) / 4;
    const ringPts = AXES.map((_, i) => {
      const rad = (-18 + i * 36) * Math.PI / 180;
      return (cx + r * Math.sin(rad)).toFixed(1) + "," + (cy - r * Math.cos(rad)).toFixed(1);
    }).join(" ");
    html += '<polygon points="' + ringPts + '" fill="none" stroke="rgba(160,185,230,0.22)" stroke-width="1"/>';
    html += '<text x="' + (cx + 4) + '" y="' + (cy - r + 11) + '" fill="#7f93b8" font-size="10">' + Math.round((maxV * step) / 4) + '</text>';
  }
  AXES.forEach((a, i) => {
    const rad = (-18 + i * 36) * Math.PI / 180;
    html += '<line x1="' + cx + '" y1="' + cy + '" x2="' + (cx + R * Math.sin(rad)).toFixed(1) + '" y2="' + (cy - R * Math.cos(rad)).toFixed(1) + '" stroke="rgba(160,185,230,0.2)" stroke-width="1"/>';
    const lx = cx + (R + 26) * Math.sin(rad);
    const ly = cy - (R + 20) * Math.cos(rad);
    const anchor = Math.abs(Math.sin(rad)) < 0.2 ? "middle" : (Math.sin(rad) > 0 ? "start" : "end");
    const diff = dayAxes[i] - baseAxes[i];
    const diffStr = (diff >= 0 ? "+" : "") + diff;
    const dc = diff >= 15 ? "#6be59d" : (diff <= -15 ? "#ff6e7a" : "#8ea0c2");
    html += '<text x="' + lx.toFixed(1) + '" y="' + (ly + 3).toFixed(1) + '" text-anchor="' + anchor + '" fill="' + a.color + '" font-size="12" font-weight="700">' + esc(a.label) + '</text>';
    html += '<text x="' + lx.toFixed(1) + '" y="' + (ly + 16).toFixed(1) + '" text-anchor="' + anchor + '" fill="' + dc + '" font-size="10.5" font-weight="700">' + dayAxes[i] + ' (' + diffStr + ')</text>';
  });
  const basePts = baseAxes.map((v, i) => pt(i, v).map(n => n.toFixed(1)).join(",")).join(" ");
  html += '<polygon points="' + basePts + '" fill="none" stroke="#ffd966" stroke-width="1.6" stroke-dasharray="4,3"/>';
  const dayPts = dayAxes.map((v, i) => pt(i, v).map(n => n.toFixed(1)).join(",")).join(" ");
  html += '<polygon points="' + dayPts + '" fill="rgba(108,200,255,0.28)" stroke="#6cc8ff" stroke-width="2.4"/>';
  svg.innerHTML = html;
}

function aggregateDayUniqueCharts(logs) {
  const byCid = new Map();
  for (let i = 0; i < logs.length; i++) {
    const lg = logs[i];
    const key = lg.cid || lg.t;
    let u = byCid.get(key);
    if (!u) {
      u = {
        cid: key,
        t: lg.t,
        l: lg.l,
        r: lg.r,
        b: lg.b,
        fn: lg.fn || 0,
        sn: lg.sn || 0,
        bm: lg.bm,
        bk: lg.bk,
        a: lg.a,
        s: lg.s,
        eb: lg.eb,
        ek: lg.ek,
        ew: lg.ew,
        ez: lg.ez,
        plays: 1,
      };
      byCid.set(key, u);
    } else {
      u.plays++;
      if (lg.l > u.l) u.l = lg.l;
      if (lg.r > u.r) u.r = lg.r;
      if (lg.b >= 0 && (u.b < 0 || lg.b < u.b)) u.b = lg.b;
      u.fn += (lg.fn || 0);
      u.sn += (lg.sn || 0);
    }
  }
  return Array.from(byCid.values());
}

function renderDayDeepAnalytics(info) {
  const s1 = document.getElementById("dayDetailSection1");
  const s2 = document.getElementById("dayDetailSection2");
  const s3 = document.getElementById("dayDetailSection3");
  if (!info) {
    s1.style.display = "none";
    s2.style.display = "none";
    s3.style.display = "none";
    return;
  }
  s1.style.display = "";
  renderDayRadar(info.ax);

  const logs = info.logs || [];
  const hasLogs = logs.length > 0;
  s2.style.display = hasLogs ? "" : "none";
  s3.style.display = hasLogs ? "" : "none";

  // 10-axis table for selected day (unique charts!)
  const axTbody = document.querySelector("#dayAxisTable tbody");
  if (!hasLogs) {
    axTbody.innerHTML = '<tr><td colspan="6" style="color:var(--muted)">120日以前のプレイのため明細集計なし（選曲平均レーダーのみ表示）</td></tr>';
    return;
  }

  const uCharts = aggregateDayUniqueCharts(logs);

  axTbody.innerHTML = AXES.map((ax, ai) => {
    const rel = uCharts.filter(lg => lg.a === ax.key || (lg.s && lg.s[ai] >= 120));
    const mainCnt = uCharts.filter(lg => lg.a === ax.key).length;
    const clr = rel.filter(lg => lg.l >= 3).length;
    const clrPct = rel.length > 0 ? ((100 * clr) / rel.length).toFixed(0) + "%" : "-";
    const avgR = rel.length > 0 ? (rel.reduce((s, x) => s + x.r, 0) / rel.length).toFixed(1) + "%" : "-";
    const fn = rel.reduce((s, x) => s + (x.fn || 0), 0);
    const sn = rel.reduce((s, x) => s + (x.sn || 0), 0);
    const totFs = fn + sn;
    const fPct = totFs > 0 ? +((100 * fn) / totFs).toFixed(1) : null;
    const fsCell = fPct !== null
      ? '<div style="display:flex;align-items:center;gap:6px;"><div class="fs-bar-wrap"><div class="fs-fast" style="width:' + fPct + '%"></div><div class="fs-slow" style="width:' + (100 - fPct) + '%"></div></div><span style="font-size:11px;color:var(--muted);">F' + fPct + '%</span></div>'
      : '-';
    return '<tr>' +
      '<td><span class="axis-tag" style="background:' + ax.color + '">' + esc(ax.label) + '</span></td>' +
      '<td class="num">' + (info.ax ? info.ax[ai] : "-") + '</td>' +
      '<td class="num">' + mainCnt + '</td>' +
      '<td class="num" style="color:var(--green)">' + clrPct + '</td>' +
      '<td class="num">' + avgR + '</td>' +
      '<td>' + fsCell + '</td>' +
      '</tr>';
  }).join("");

  // BPM-band table & SVG chart for selected day (unique charts!)
  const bpmStats = DATA.bpmBands.map(b => {
    const sub = uCharts.filter(lg => lg.bk === b.key);
    const clr = sub.filter(lg => lg.l >= 3).length;
    const fn = sub.reduce((s, x) => s + (x.fn || 0), 0);
    const sn = sub.reduce((s, x) => s + (x.sn || 0), 0);
    const totFs = fn + sn;
    return {
      key: b.key,
      label: b.label,
      plays: sub.length,
      clears: clr,
      clrPct: sub.length > 0 ? +((100 * clr) / sub.length).toFixed(1) : null,
      avgRate: sub.length > 0 ? +(sub.reduce((s, x) => s + x.r, 0) / sub.length).toFixed(1) : null,
      fastPct: totFs > 0 ? +((100 * fn) / totFs).toFixed(1) : null,
    };
  });

  const activeBpms = bpmStats.filter(b => b.plays > 0);
  document.querySelector("#dayBpmTable tbody").innerHTML = activeBpms.map(b => {
    const fsCell = b.fastPct !== null
      ? '<div style="display:flex;align-items:center;gap:6px;"><div class="fs-bar-wrap"><div class="fs-fast" style="width:' + b.fastPct + '%"></div><div class="fs-slow" style="width:' + (100 - b.fastPct) + '%"></div></div><span style="font-size:11px;color:var(--muted);">F' + b.fastPct + '%</span></div>'
      : '-';
    return '<tr>' +
      '<td style="font-weight:700;white-space:nowrap;">' + esc(b.label) + '</td>' +
      '<td class="num">' + b.plays + '</td>' +
      '<td class="num">' + b.clears + '</td>' +
      '<td class="num" style="color:var(--green)">' + (b.clrPct !== null ? b.clrPct + '%' : '-') + '</td>' +
      '<td class="num">' + (b.avgRate !== null ? b.avgRate + '%' : '-') + '</td>' +
      '<td>' + fsCell + '</td>' +
      '</tr>';
  }).join("") || '<tr><td colspan="6" style="color:var(--muted)">BPMデータなし</td></tr>';

  const bSvg = document.getElementById("dayBpmSvg");
  const W = 520, H = 290, padL = 34, padR = 36, padT = 20, padB = 46;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const maxP = Math.max(1, ...bpmStats.map(b => b.plays));
  const xOf = (i) => padL + (bpmStats.length > 1 ? (i / (bpmStats.length - 1)) * plotW : plotW / 2);
  const yPct = (p) => padT + plotH * (1 - Math.max(0, Math.min(1, p / 100)));
  let bh = "";
  for (let step = 0; step <= 4; step++) {
    const p = step * 25;
    const y = yPct(p);
    bh += '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="rgba(160,185,230,0.16)" stroke-width="1"/>';
    bh += '<text x="' + (W - padR + 4) + '" y="' + (y + 3).toFixed(1) + '" fill="#8ea0c2" font-size="9.5">' + p + '%</text>';
  }
  bpmStats.forEach((b, i) => {
    const x = xOf(i);
    if (b.plays > 0) {
      const barH = (b.plays / maxP) * plotH * 0.85;
      bh += '<rect x="' + (x - 9).toFixed(1) + '" y="' + (padT + plotH - barH).toFixed(1) + '" width="18" height="' + barH.toFixed(1) + '" rx="3" fill="rgba(58,123,213,0.45)"><title>' + esc(b.label) + ': ' + b.plays + '回</title></rect>';
    }
    const shortLbl = b.label.replace(/-\d+$/, "");
    bh += '<text x="' + x.toFixed(1) + '" y="' + (H - padB + 15) + '" text-anchor="middle" fill="#8ea0c2" font-size="9.5" transform="rotate(-35 ' + x.toFixed(1) + ' ' + (H - padB + 15) + ')">' + esc(shortLbl) + '</text>';
  });
  const mkLine = (getter, col, dash) => {
    let d = "", dots = "";
    bpmStats.forEach((b, i) => {
      const v = getter(b);
      if (v === null) return;
      const x = xOf(i).toFixed(1), y = yPct(v).toFixed(1);
      d += (d ? " L" : "M") + x + "," + y;
      dots += '<circle cx="' + x + '" cy="' + y + '" r="3.2" fill="' + col + '"><title>' + esc(b.label) + ': ' + v + '%</title></circle>';
    });
    return (d ? '<path d="' + d + '" fill="none" stroke="' + col + '" stroke-width="2.1"' + (dash ? ' stroke-dasharray="' + dash + '"' : '') + '/>' : '') + dots;
  };
  bh += mkLine(b => b.fastPct, "#4ea8ff", "4,3");
  bh += mkLine(b => b.clrPct, "#6be59d", null);
  bSvg.innerHTML = bh;

  // Star-band lamp distribution for selected day (unique charts!)
  const starBox = document.getElementById("dayStarBarChart");
  const bins = new Map();
  uCharts.forEach(lg => {
    const est = pickDayEst(lg);
    if (est === null || est === undefined) return;
    let bIdx, bLabel;
    if (currentSrc === "keiz") {
      if (est < -13) { bIdx = -14; bLabel = "sr"; }
      else if (est < 0) { const sl = Math.max(0, Math.min(12, Math.floor(est + 13))); bIdx = sl - 13; bLabel = "sl" + sl; }
      else { const st = Math.min(12, Math.floor(est)); bIdx = st; bLabel = st >= 12 ? "st12+" : ("st" + st); }
    } else {
      bIdx = est < 1 ? 0 : est >= 26 ? 26 : Math.floor(est);
      bLabel = bIdx === 0 ? "★<1" : (bIdx === 26 ? "★26+" : "★" + bIdx);
    }
    let b = bins.get(bIdx);
    if (!b) {
      b = { idx: bIdx, label: bLabel, total: 0, fc: 0, exh: 0, hard: 0, normal: 0, easy: 0, failed: 0 };
      bins.set(bIdx, b);
    }
    b.total++;
    if (lg.l >= 7) b.fc++;
    else if (lg.l === 6) b.exh++;
    else if (lg.l === 5) b.hard++;
    else if (lg.l === 4) b.normal++;
    else if (lg.l === 3) b.easy++;
    else b.failed++;
  });
  const sArr = Array.from(bins.values()).sort((a, b) => a.idx - b.idx);
  if (sArr.length === 0) {
    starBox.innerHTML = '<div style="color:var(--muted);font-size:12px;align-self:center;margin:0 auto;">この日の推定★照合データなし</div>';
  } else {
    const maxT = Math.max(1, ...sArr.map(b => b.total));
    starBox.innerHTML = sArr.map(b => {
      const hTotal = Math.max(10, Math.round((b.total / maxT) * 150));
      const seg = (cnt, col) => cnt > 0 ? '<div style="height:' + (100 * cnt / b.total).toFixed(2) + '%;background:' + col + ';"></div>' : '';
      return '<div class="bar-col" title="' + b.label + ': ' + b.total + '曲">' +
        '<div class="bar-cnt">' + b.total + '</div>' +
        '<div class="bar-stack" style="height:' + hTotal + 'px;">' +
        seg(b.fc, "#ffe066") + seg(b.exh, "#ffb84d") + seg(b.hard, "#ff6e7a") +
        seg(b.normal, "#6cc8ff") + seg(b.easy, "#6be59d") + seg(b.failed, "#3a4563") +
        '</div><div class="bar-lbl">' + esc(b.label) + '</div></div>';
    }).join("");
  }
}

function renderSelectedDay() {
  const info = DATA.daily[selectedYmd];
  const titleEl = document.getElementById("selectedDayTitle");
  const subEl = document.getElementById("selectedDaySub");
  const kpiEl = document.getElementById("dayKpis");
  const axEl = document.getElementById("dayAxRow");
  const updHead = document.getElementById("dayUpdatesHeading");
  const updTbody = document.querySelector("#dayUpdatesTable tbody");
  const allDetails = document.getElementById("dayAllLogsDetails");
  const allSummary = document.getElementById("dayAllLogsSummary");
  const allTbody = document.querySelector("#dayAllLogsTable tbody");

  allDetails.open = false;
  titleEl.textContent = selectedYmd + (selectedYmd === TODAY_YMD ? "（今日）" : "");
  if (!info) {
    subEl.textContent = "この日のプレイ記録はありません";
    kpiEl.innerHTML = "";
    axEl.innerHTML = "";
    updHead.textContent = "";
    updTbody.innerHTML = '<tr><td colspan="9" style="color:var(--muted)">プレイ記録なし</td></tr>';
    allDetails.style.display = "none";
    allTbody.innerHTML = "";
    renderDayDeepAnalytics(null);
    return;
  }

  subEl.textContent = info.logs.length > 0 ? ("選曲 " + (info.u ?? info.p) + " 曲 ／ 総プレイ " + info.p + " 回") : "※明細ログは直近120日分を保持";
  const uDay = info.logs.length > 0 ? aggregateDayUniqueCharts(info.logs) : [];
  const estVals = uDay.map(lg => pickDayEst(lg)).filter(v => v !== null && v !== undefined);
  const avgDayEst = estVals.length > 0 ? (estVals.reduce((s, v) => s + v, 0) / estVals.length) : null;
  const kpis = [
    { l: "選曲数 (ユニーク)", v: (info.u ?? info.p) + " 曲", c: "#fff" },
    { l: "総プレイ回数", v: info.p + " 回", c: "var(--muted)" },
    { l: "打鍵数", v: (info.ks || 0).toLocaleString(), c: "#7be5ac" },
    { l: "クリア / HARD+ (曲)", v: (info.uc ?? info.c) + " / " + (info.uh ?? info.h), c: "var(--green)" },
    { l: "ランプ更新", v: info.lu + " 件", c: "var(--gold)" },
    { l: "スコア更新", v: info.su + " 件", c: "var(--accent)" },
    { l: "BP更新", v: (info.bu || 0) + " 件", c: "#ffc273" },
    { l: "平均 Rate", v: info.r ? info.r.toFixed(1) + "%" : "-", c: "#fff" },
    { l: "FAST率", v: info.f !== null ? "F " + info.f + "%" : "-", c: "#7cc8ff" },
    { l: "選曲平均 ★", v: fmtStar(avgDayEst), c: "var(--gold)" },
  ];
  kpiEl.innerHTML = kpis.map(k =>
    '<div class="day-kpi"><div class="dk-l">' + k.l + '</div><div class="dk-v" style="color:' + k.c + '">' + k.v + '</div></div>'
  ).join("");

  if (info.ax) {
    const pairs = AXES.map((a, i) => ({ a, v: info.ax[i] })).sort((x, y) => y.v - x.v);
    let axHtml = '<span style="font-size:11px;color:var(--muted);align-self:center;">この日の選曲上位軸:</span>' +
      pairs.slice(0, 5).map(p =>
        '<span class="day-ax-chip"><span style="color:' + p.a.color + ';font-weight:700;">' + esc(p.a.label) + '</span> ' + p.v + '</span>'
      ).join("");
    if (info.sd && (info.sd.dc !== 0 || info.sd.ds !== 0 || (info.sd.axc && info.sd.axc.some(v => v !== 0)) || (info.sd.axs && info.sd.axs.some(v => v !== 0)))) {
      const fmtD = (v) => (v > 0 ? "+" : "") + v.toFixed(1);
      const parts = [];
      if (info.sd.dc !== 0) parts.push('<span style="color:' + (info.sd.dc > 0 ? 'var(--green)' : 'var(--red)') + ';font-weight:700;">クリア(' + fmtD(info.sd.dc) + ')</span>');
      if (info.sd.ds !== 0) parts.push('<span style="color:' + (info.sd.ds > 0 ? 'var(--accent)' : 'var(--red)') + ';font-weight:700;">スコア(' + fmtD(info.sd.ds) + ')</span>');
      const axChips = [];
      for (let i = 0; i < AXES.length; i++) {
        const dc = info.sd.axc ? info.sd.axc[i] : 0;
        const ds = info.sd.axs ? info.sd.axs[i] : 0;
        if (dc !== 0 || ds !== 0) {
          const sub = [];
          if (dc !== 0) sub.push('<span style="color:' + (dc > 0 ? 'var(--green)' : 'var(--red)') + '">C' + fmtD(dc) + '</span>');
          if (ds !== 0) sub.push('<span style="color:' + (ds > 0 ? 'var(--accent)' : 'var(--red)') + '">S' + fmtD(ds) + '</span>');
          axChips.push('<span class="day-ax-chip"><span style="color:' + AXES[i].color + ';font-weight:700;">' + esc(AXES[i].label) + '</span> ' + sub.join(' ') + '</span>');
        }
      }
      axHtml += '<div style="width:100%;display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;align-items:center;">' +
        '<span style="font-size:11px;color:var(--muted);">スキル変動:</span>' +
        (parts.length ? '<span class="day-ax-chip">' + parts.join(' / ') + '</span>' : '') +
        axChips.join("") + '</div>';
    }
    axEl.innerHTML = axHtml;
  } else {
    axEl.innerHTML = "";
  }

  renderDayDeepAnalytics(info);

  const fmtUpdRow = (u) => {
    const est = pickDayEst(u);
    const lName = LAMP_NAMES[u.l] || "FAILED";
    const plName = LAMP_NAMES[u.pl] || "NOPLAY";
    const ax = AXIS_MAP[u.a] || { label: u.a, color: "#aaa" };
    const lampBadge = u.lu ? '<span class="up-tag up-lamp">' + plName + '→' + lName + '</span>' : '';
    const exBadge = u.su ? '<span class="up-tag up-score">EX+' + u.dx + '</span>' : '';
    const bpBadge = u.bu ? '<span class="up-tag up-bp">BP' + u.db + '</span>' : '';
    const pNote = u.p > 1 ? '<span style="color:var(--muted);font-size:10.5px;margin-left:4px;">(' + u.p + '回)</span>' : '';
    return '<tr>' +
      '<td style="color:var(--muted);white-space:nowrap;">' + esc(u.tm) + '</td>' +
      '<td>' + fmtTblTag(u.tl) + esc(u.t) + pNote + lampBadge + exBadge + bpBadge + '</td>' +
      '<td class="num">' + (u.bm > 0 ? u.bm : "-") + '</td>' +
      '<td class="num" style="color:var(--gold)">' + fmtStar(est) + '</td>' +
      '<td class="lamp-' + lName + '">' + lName + '</td>' +
      '<td class="num">' + u.r.toFixed(1) + '%</td>' +
      '<td class="num">' + (u.b >= 0 ? u.b : "-") + '</td>' +
      '<td class="num">' + (u.f >= 0 ? u.f + '%' : "-") + '</td>' +
      '<td><span class="axis-tag" style="background:' + ax.color + '">' + esc(ax.label) + '</span></td>' +
      '</tr>';
  };

  const dayUpds = info.upds || [];
  updHead.textContent = "この日の累計更新分（" + dayUpds.length + " 曲 ／ 前日ベスト比）";
  updTbody.innerHTML = dayUpds.length > 0
    ? dayUpds.map(fmtUpdRow).join("")
    : '<tr><td colspan="9" style="color:var(--muted)">この日の更新曲はありません（下の折りたたみから全履歴を確認できます）</td></tr>';

  if (info.logs.length === 0) {
    allDetails.style.display = "none";
    allTbody.innerHTML = "";
    return;
  }

  const fmtLogRow = (lg) => {
    const est = pickDayEst(lg);
    const lName = LAMP_NAMES[lg.l] || "FAILED";
    const ax = AXIS_MAP[lg.a] || { label: lg.a, color: "#aaa" };
    const badges =
      (lg.lu ? '<span class="up-tag up-lamp">LAMP+</span>' : '') +
      (lg.su ? '<span class="up-tag up-score">EX+</span>' : '') +
      (lg.bu ? '<span class="up-tag up-bp">BP-</span>' : '');
    return '<tr>' +
      '<td style="color:var(--muted);white-space:nowrap;">' + esc(lg.tm) + '</td>' +
      '<td>' + fmtTblTag(lg.tl) + esc(lg.t) + badges + '</td>' +
      '<td class="num">' + (lg.bm > 0 ? lg.bm : "-") + '</td>' +
      '<td class="num" style="color:var(--gold)">' + fmtStar(est) + '</td>' +
      '<td class="lamp-' + lName + '">' + lName + '</td>' +
      '<td class="num">' + lg.r.toFixed(1) + '%</td>' +
      '<td class="num">' + (lg.b >= 0 ? lg.b : "-") + '</td>' +
      '<td class="num">' + (lg.f >= 0 ? lg.f + '%' : "-") + '</td>' +
      '<td><span class="axis-tag" style="background:' + ax.color + '">' + esc(ax.label) + '</span></td>' +
      '</tr>';
  };

  allDetails.style.display = "";
  allSummary.textContent = "全プレイ履歴を表示（" + info.logs.length + " 回）";
  allTbody.innerHTML = info.logs.map(fmtLogRow).join("");
}

function renderPlayerSkill() {
  const ps = DATA.playerSkill;
  if (!ps) return;
  const axes = ps.axes;

  const ig = ps.integrity;
  let igHtml = "";
  if (ig) {
    const isOk = ig.status === "ok" && ig.tamperedRows === 0;
    const isMod = ig.status === "modified" || ig.tamperedRows > 0;
    const col = isOk ? "var(--green)" : (isMod ? "var(--red)" : "var(--gold)");
    const label = isOk
      ? ("✓ 整合性OK")
      : (isMod ? ("⚠ 改変検知" + (ig.tamperedRows > 0 ? (" (" + ig.tamperedRows + "件不一致)") : "")) : (ig.status === "formula_mismatch" ? "△ 計算式更新あり" : "△ 未署名CSV"));
    igHtml = '<div class="day-kpi" style="flex:1;min-width:165px;"><div class="dk-l">データ整合性 / 計算式指紋</div><div class="dk-v" style="color:' + col + ';font-size:15px;">' + label + '</div><div style="font-size:10.5px;color:var(--muted);margin-top:2px;">Formula: ' + esc(ig.formula || "-") + '</div></div>';
  }
  const fmtSkillDelta = (d, posCol, sizePx) => {
    if (typeof d !== "number" || !Number.isFinite(d) || d === 0) return "";
    const col = d > 0 ? posCol : "var(--red)";
    const sign = d > 0 ? "+" : "";
    return ' <span style="font-size:' + sizePx + 'px;font-weight:700;color:' + col + ';">(' + sign + d.toFixed(1) + ')</span>';
  };
  const deltaSub = ps.deltaDate && ((ps.deltaClear || 0) !== 0 || (ps.deltaScore || 0) !== 0)
    ? '<div style="font-size:10.5px;color:var(--muted);margin-top:2px;">' + esc(ps.deltaDate) + ' 更新分</div>'
    : '';
  document.getElementById("skillTotalsRow").innerHTML =
    '<div class="day-kpi" style="flex:1;min-width:140px;"><div class="dk-l">総合クリア力 (10軸平均)</div><div class="dk-v" style="color:var(--green);font-size:21px;">' + ps.totalClear.toFixed(1) + fmtSkillDelta(ps.deltaClear, "var(--green)", 13) + '</div>' + deltaSub + '</div>' +
    '<div class="day-kpi" style="flex:1;min-width:140px;"><div class="dk-l">総合スコア力 (10軸平均)</div><div class="dk-v" style="color:var(--accent);font-size:21px;">' + ps.totalScore.toFixed(1) + fmtSkillDelta(ps.deltaScore, "var(--accent)", 13) + '</div>' + deltaSub + '</div>' +
    igHtml;

  // 10-axis Skill Radar SVG (0..500 scale matching chart radar)
  const svg = document.getElementById("skillRadarSvg");
  const cx = 220, cy = 195, R = 135;
  const maxVal = Math.max(250, Math.ceil((Math.max(...axes.flatMap(a => [a.clearSkill, a.scoreSkill]), 200) + 30) / 50) * 50);
  const pt = (idx, val) => {
    const rad = (-18 + idx * 36) * Math.PI / 180;
    const ratio = Math.max(0.03, Math.min(1.0, val / maxVal));
    return [cx + R * ratio * Math.sin(rad), cy - R * ratio * Math.cos(rad)];
  };

  let html = "";
  for (let step = 1; step <= 4; step++) {
    const r = (R * step) / 4;
    const ringPts = axes.map((_, i) => {
      const rad = (-18 + i * 36) * Math.PI / 180;
      return (cx + r * Math.sin(rad)).toFixed(1) + "," + (cy - r * Math.cos(rad)).toFixed(1);
    }).join(" ");
    html += '<polygon points="' + ringPts + '" fill="none" stroke="rgba(160,185,230,0.22)" stroke-width="1"/>';
    html += '<text x="' + (cx + 4) + '" y="' + (cy - r + 11) + '" fill="#7f93b8" font-size="10">' + Math.round((maxVal * step) / 4) + '</text>';
  }
  axes.forEach((a, i) => {
    const rad = (-18 + i * 36) * Math.PI / 180;
    html += '<line x1="' + cx + '" y1="' + cy + '" x2="' + (cx + R * Math.sin(rad)).toFixed(1) + '" y2="' + (cy - R * Math.cos(rad)).toFixed(1) + '" stroke="rgba(160,185,230,0.2)" stroke-width="1"/>';
    const lx = cx + (R + 26) * Math.sin(rad);
    const ly = cy - (R + 22) * Math.cos(rad);
    const anchor = Math.abs(Math.sin(rad)) < 0.2 ? "middle" : (Math.sin(rad) > 0 ? "start" : "end");
    html += '<text x="' + lx.toFixed(1) + '" y="' + (ly + 3).toFixed(1) + '" text-anchor="' + anchor + '" fill="' + a.color + '" font-size="12" font-weight="700">' + esc(a.label) + '</text>';
    const subVal = skillRadarMode === "score"
      ? a.scoreSkill.toFixed(0)
      : (skillRadarMode === "clear" ? a.clearSkill.toFixed(0) : (a.clearSkill.toFixed(0) + "/" + a.scoreSkill.toFixed(0)));
    html += '<text x="' + lx.toFixed(1) + '" y="' + (ly + 16).toFixed(1) + '" text-anchor="' + anchor + '" fill="#c5d4f0" font-size="10.5" font-weight="700">' + subVal + '</text>';
  });
  if (skillRadarMode === "both" || skillRadarMode === "clear") {
    const cPts = axes.map((a, i) => pt(i, a.clearSkill).map(n => n.toFixed(1)).join(",")).join(" ");
    html += '<polygon points="' + cPts + '" fill="rgba(107,229,157,0.24)" stroke="#6be59d" stroke-width="2.3"/>';
  }
  if (skillRadarMode === "both" || skillRadarMode === "score") {
    const sPts = axes.map((a, i) => pt(i, a.scoreSkill).map(n => n.toFixed(1)).join(",")).join(" ");
    html += '<polygon points="' + sPts + '" fill="rgba(108,200,255,0.22)" stroke="#6cc8ff" stroke-width="2.3"/>';
  }
  svg.innerHTML = html;

  // Axis summary table
  const tbody = document.querySelector("#skillAxisTable tbody");
  tbody.innerHTML = axes.map(a => {
    const selStyle = a.key === selectedSkillAxis ? ' style="background:rgba(108,200,255,0.14);cursor:pointer;"' : ' style="cursor:pointer;"';
    return '<tr data-ax="' + a.key + '"' + selStyle + '>' +
      '<td><span class="axis-tag" style="background:' + a.color + '">' + esc(a.label) + '</span></td>' +
      '<td class="num" style="color:var(--green);font-weight:800;">' + a.clearSkill.toFixed(1) + fmtSkillDelta(a.deltaClear, "var(--green)", 11) + '</td>' +
      '<td class="num" style="color:var(--muted);">' + a.clearLamp.toFixed(1) + '</td>' +
      '<td class="num" style="color:#ffc273;">+' + a.clearBp.toFixed(1) + '</td>' +
      '<td class="num" style="color:var(--accent);font-weight:800;">' + a.scoreSkill.toFixed(1) + fmtSkillDelta(a.deltaScore, "var(--accent)", 11) + '</td>' +
      '</tr>';
  }).join("");
  tbody.querySelectorAll("tr[data-ax]").forEach(tr => {
    tr.addEventListener("click", () => {
      selectedSkillAxis = tr.dataset.ax;
      renderPlayerSkill();
    });
  });

  // Top 20 breakdown table for selected axis
  const curAx = axes.find(a => a.key === selectedSkillAxis) || axes[0];
  document.getElementById("skillTopTitle").textContent =
    curAx.label + " — " + (selectedSkillKind === "clear" ? "クリア力" : "スコア力") + " 対象枠 Top " + ps.topN +
    (selectedSkillKind === "score" ? " (AAA = 88.89% 基準)" : "");
  const thead = document.querySelector("#skillTopTable thead");
  const topBody = document.querySelector("#skillTopTable tbody");
  if (selectedSkillKind === "clear") {
    thead.innerHTML = '<tr><th class="num">#</th><th>曲名</th><th class="num">譜面値</th><th>ランプ</th><th class="num">最小BP</th><th class="num">ランプ点</th><th class="num">BP点</th><th class="num">獲得スキル</th></tr>';
    topBody.innerHTML = curAx.topClear.map((x, idx) => {
      const lName = LAMP_NAMES[x.l] || "FAILED";
      return '<tr>' +
        '<td class="num" style="color:var(--muted)">' + (idx + 1) + '</td>' +
        '<td>' + fmtTblTag(x.tl) + esc(x.t) + '</td>' +
        '<td class="num">' + x.v + '</td>' +
        '<td class="lamp-' + lName + '">' + lName + '</td>' +
        '<td class="num">' + (x.b >= 0 ? x.b : "-") + '</td>' +
        '<td class="num">' + x.lp.toFixed(1) + '</td>' +
        '<td class="num" style="color:#ffc273">+' + x.bp.toFixed(1) + '</td>' +
        '<td class="num" style="color:var(--green);font-weight:800;">' + x.pt.toFixed(1) + '</td>' +
        '</tr>';
    }).join("") || '<tr><td colspan="8" style="color:var(--muted)">対象曲なし</td></tr>';
  } else {
    thead.innerHTML = '<tr><th class="num">#</th><th>曲名</th><th class="num">譜面値</th><th>ランプ</th><th class="num">EX Rate</th><th class="num">獲得スキル</th></tr>';
    topBody.innerHTML = curAx.topScore.map((x, idx) => {
      const lName = LAMP_NAMES[x.l] || "FAILED";
      return '<tr>' +
        '<td class="num" style="color:var(--muted)">' + (idx + 1) + '</td>' +
        '<td>' + fmtTblTag(x.tl) + esc(x.t) + '</td>' +
        '<td class="num">' + x.v + '</td>' +
        '<td class="lamp-' + lName + '">' + lName + '</td>' +
        '<td class="num" style="color:var(--gold)">' + x.r.toFixed(2) + '%</td>' +
        '<td class="num" style="color:var(--accent);font-weight:800;">' + x.pt.toFixed(1) + '</td>' +
        '</tr>';
    }).join("") || '<tr><td colspan="6" style="color:var(--muted)">対象曲なし</td></tr>';
  }
}

function renderAll() {
  const srcData = DATA.sources[currentSrc];
  renderKpis(srcData);
  renderPlayerSkill();
  renderCalendar();
  renderSelectedDay();
  renderRadar(srcData);
  renderAxisTable(srcData);
  renderBpmSection(srcData);
  renderStarBins(srcData);
  renderRecommendations(srcData);
  renderBestAndMonthly(srcData);
  renderAllChartsTable();
}

document.getElementById("calPrevBtn").addEventListener("click", () => {
  calMonth--;
  if (calMonth < 1) { calMonth = 12; calYear--; }
  renderCalendar();
});
document.getElementById("calNextBtn").addEventListener("click", () => {
  calMonth++;
  if (calMonth > 12) { calMonth = 1; calYear++; }
  renderCalendar();
});
document.getElementById("calTodayBtn").addEventListener("click", () => {
  selectedYmd = TODAY_YMD;
  calYear = Number(selectedYmd.slice(0, 4));
  calMonth = Number(selectedYmd.slice(5, 7));
  renderCalendar();
  renderSelectedDay();
});
document.getElementById("calLatestBtn").addEventListener("click", () => {
  if (!DATA.latestPlayDate) return;
  selectedYmd = DATA.latestPlayDate;
  calYear = Number(selectedYmd.slice(0, 4));
  calMonth = Number(selectedYmd.slice(5, 7));
  renderCalendar();
  renderSelectedDay();
});

document.querySelectorAll(".main-tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".main-tab-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    currentView = btn.dataset.view;
    document.getElementById("viewCumulative").classList.toggle("hidden", currentView !== "cumulative");
    document.getElementById("viewDaily").classList.toggle("hidden", currentView !== "daily");
  });
});

document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    currentSrc = btn.dataset.src;
    renderAll();
  });
});

["searchInput", "lampFilter", "axisFilter", "bpmFilter", "sortBy"].forEach(id => {
  document.getElementById(id).addEventListener("input", renderAllChartsTable);
  document.getElementById(id).addEventListener("change", renderAllChartsTable);
});

function initCfgUi() {
  const sel = document.getElementById("cfgMaxSymbols");
  sel.value = String(uiCfg.maxSymbols);
  sel.addEventListener("change", () => {
    uiCfg.maxSymbols = Number(sel.value);
    saveUiCfg();
    renderAll();
  });

  const box = document.getElementById("cfgSymChecks");
  SYM_GROUPS.forEach(g => {
    const lbl = document.createElement("label");
    lbl.className = "cfg-chk";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!uiCfg.enabledGroups[g.id];
    cb.addEventListener("change", () => {
      uiCfg.enabledGroups[g.id] = cb.checked;
      saveUiCfg();
      renderAll();
    });
    lbl.appendChild(cb);
    lbl.appendChild(document.createTextNode(g.label));
    box.appendChild(lbl);
  });

  document.getElementById("toggleCfgBtn").addEventListener("click", () => {
    document.getElementById("cfgPanel").classList.toggle("hidden");
  });

  document.querySelectorAll(".skill-mode-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      skillRadarMode = btn.dataset.smode;
      document.querySelectorAll(".skill-mode-btn").forEach(b => b.style.borderColor = "");
      btn.style.borderColor = "var(--accent)";
      renderPlayerSkill();
    });
  });

  document.querySelectorAll(".skill-top-tab").forEach(btn => {
    btn.addEventListener("click", () => {
      selectedSkillKind = btn.dataset.kind;
      document.querySelectorAll(".skill-top-tab").forEach(b => b.style.borderColor = "");
      btn.style.borderColor = selectedSkillKind === "clear" ? "var(--green)" : "var(--accent)";
      renderPlayerSkill();
    });
  });
}

initCfgUi();
renderAll();
</script>
</body>
</html>
`;
}

function escapeHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

function parseArgs(argv) {
  const args = {
    scoreDbPath: DEFAULT_ENV.scoreDbPath,
    outHtml: DEFAULT_OUT_HTML,
    radarDir: MZ_SELECT_DIR,
    bmzDbPath: DEFAULT_ENV.songDbPath,
    logFile: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--profile" && argv[i + 1]) args.scoreDbPath = path.join(path.resolve(argv[++i]), "score.db");
    else if (a === "--score-db" && argv[i + 1]) args.scoreDbPath = path.resolve(argv[++i]);
    else if (a === "--out" && argv[i + 1]) args.outHtml = path.resolve(argv[++i]);
    else if (a === "--radar-dir" && argv[i + 1]) args.radarDir = path.resolve(argv[++i]);
    else if ((a === "--bmz-db" || a === "--song-db") && argv[i + 1]) args.bmzDbPath = path.resolve(argv[++i]);
    else if (a === "--log-file" && argv[i + 1]) args.logFile = path.resolve(argv[++i]);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const scoreDbPath = args.scoreDbPath;
  const profileName = path.basename(path.dirname(scoreDbPath));

  console.log(`[INFO] Loading radar CSVs from ${args.radarDir}...`);
  let radarCsvPath = path.join(args.radarDir, "radar.csv");
  let usingKeizFallback = false;
  if (!fs.existsSync(radarCsvPath) && fs.existsSync(path.join(args.radarDir, "radar_keiz.csv"))) {
    radarCsvPath = path.join(args.radarDir, "radar_keiz.csv");
    usingKeizFallback = true;
    console.log(`[INFO] radar.csv not found; using bundled ${radarCsvPath} as base radar DB.`);
  }
  const radarMain = loadRadarCsv(radarCsvPath);
  const fileIntegrity = verifyCsvIntegrity(radarCsvPath);
  let tamperedRows = 0;
  for (const r of radarMain.values()) {
    if (r.tampered) tamperedRows++;
  }
  const radarIntegrity = {
    status: tamperedRows > 0 ? "modified" : fileIntegrity.status,
    fileStatus: fileIntegrity.status,
    formula: fileIntegrity.formula,
    expectedFormula: fileIntegrity.expectedFormula,
    tamperedRows,
    checkedRows: radarMain.size,
  };
  console.log(
    `[INFO] Radar integrity: status=${radarIntegrity.status} (file=${radarIntegrity.fileStatus}, formula=${radarIntegrity.formula}, tamperedRows=${tamperedRows}/${radarMain.size})`
  );
  const loadEstSource = (src) => {
    const newPath = path.join(args.radarDir, `est_${src}.csv`);
    if (fs.existsSync(newPath)) return loadEstOverlay(newPath);
    return loadEstOverlay(path.join(args.radarDir, `radar_${src}.csv`));
  };
  const komasanMap = loadEstSource("komasan");
  const walkureMap = loadEstSource("walkure");
  const keizMap = loadEstSource("keiz");
  const bpmMap = loadBpmMapFromBmzDb(args.bmzDbPath);
  const tableLabels = loadTableLabelMapsFromBmzDb(args.bmzDbPath);
  console.log(
    `[INFO] Loaded radar charts: ${radarMain.size} (komasan est: ${komasanMap.size}, walkure est: ${walkureMap.size}, keiz est: ${keizMap.size}, bpm: ${bpmMap.size}, tableLabels: ${tableLabels.bySha.size})`
  );

  console.log(`[INFO] Reading ${scoreDbPath}...`);
  const { engine, playerStats, rows, beatorajaBest, dailyKeystrokesOverride } = loadScoreDb(scoreDbPath);
  console.log(`[INFO] Detected score DB engine: ${engine}`);
  const { byChart, monthlyArr, dailyMap, dayRollbackMap, latestPlayDate } = aggregatePlays(
    rows,
    radarMain,
    komasanMap,
    walkureMap,
    keizMap,
    bpmMap,
    tableLabels,
    beatorajaBest,
    dailyKeystrokesOverride
  );
  console.log(
    `[INFO] Aggregated ${rows.length} plays across ${byChart.size} unique charts (${Object.keys(dailyMap).length} play days, latest: ${latestPlayDate || "-"}).`
  );

  const charts = [];
  let sumRate = 0;
  let rateCnt = 0;
  let easyCount = 0;
  let hardCount = 0;
  let totalFNonPg = 0;
  let totalSNonPg = 0;

  for (const [sha, play] of byChart.entries()) {
    const rad = radarMain.get(sha);
    if (!rad) continue;

    // Sort axes by score descending
    const sortedAxes = AXES.slice().sort((a, b) => (rad.scores[b.key] || 0) - (rad.scores[a.key] || 0));
    const topAxes = sortedAxes.slice(0, 2).map((a) => a.key);

    const estBySource = {
      keiz: keizMap.get(sha) || null,
      komasan: komasanMap.get(sha) || null,
      walkure: walkureMap.get(sha) || null,
    };

    if (play.bestRate > 0) {
      sumRate += play.bestRate;
      rateCnt++;
    }
    if (play.bestLamp >= 3) easyCount++;
    if (play.bestLamp >= 5) hardCount++;
    totalFNonPg += play.fNonPg;
    totalSNonPg += play.sNonPg;

    const mainBpm = bpmMap.get(sha) || 0;
    const bpmBand = getBpmBandKey(mainBpm);
    const tableLabelsList = resolveTableLabels(sha, rad.md5, tableLabels);
    const skillEligible = Boolean(
      (sha && tableLabels.skillSha && tableLabels.skillSha.has(sha)) ||
      (rad.md5 && tableLabels.skillMd5 && tableLabels.skillMd5.has(rad.md5))
    );

    charts.push({
      sha256: sha,
      title: rad.title,
      tableLabels: tableLabelsList,
      skillEligible,
      tampered: Boolean(rad.tampered),
      totalNotes: play.totalNotes || rad.notes_count,
      mainBpm,
      bpmBand,
      scores: rad.scores,
      topAxes,
      estBySource,
      playCount: play.playCount,
      clearCount: play.clearCount,
      bestLamp: play.bestLamp,
      bestRate: play.bestRate,
      minBp: play.minBp,
      bpEligible: play.bpEligible,
      fNonPg: play.fNonPg,
      sNonPg: play.sNonPg,
    });
  }

  console.log(`[INFO] Matched ${charts.length}/${byChart.size} played charts with radar DB.`);

  const sources = {
    walkure: buildSourceAnalysis(charts, "walkure"),
    komasan: buildSourceAnalysis(charts, "komasan"),
    keiz: buildSourceAnalysis(charts, "keiz"),
  };
  const guiCfg = loadSharedGuiConfig();
  const defaultSrcInfo = resolveDefaultEstSource(scoreDbPath, args.radarDir, sources, guiCfg);
  console.log(`[INFO] Default estimate source: ${defaultSrcInfo.source} (${defaultSrcInfo.reason})`);
  const playerSkill = computePlayerSkill(charts, radarIntegrity);
  attachDailySkillDeltas(charts, playerSkill, dailyMap, dayRollbackMap, latestPlayDate, 90);

  // Compact chart list for embedded browser table
  const compactCharts = charts.map((c) => ({
    t: c.title,
    tl: c.tableLabels || [],
    bm: c.mainBpm ? +c.mainBpm.toFixed(1) : 0,
    bk: c.bpmBand || "",
    l: c.bestLamp,
    r: +c.bestRate.toFixed(2),
    b: c.minBp,
    p: c.playCount,
    a: c.topAxes[0] || "notes",
    s: AXES.map((ax) => c.scores[ax.key] || 0),
    e: {
      keiz: c.estBySource.keiz ? [c.estBySource.keiz.easy] : null,
      komasan: c.estBySource.komasan ? [c.estBySource.komasan.easy] : null,
      walkure: c.estBySource.walkure ? [c.estBySource.walkure.easy] : null,
    },
  }));

  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const generatedAt = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(
    now.getHours()
  )}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  const todayDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

  const avgAxesSums = new Array(AXES.length).fill(0);
  for (let i = 0; i < charts.length; i++) {
    for (let ai = 0; ai < AXES.length; ai++) {
      avgAxesSums[ai] += charts[i].scores[AXES[ai].key] || 0;
    }
  }
  const avgAxes = charts.length > 0 ? avgAxesSums.map((s) => Math.round(s / charts.length)) : new Array(AXES.length).fill(0);

  const payload = {
    profileName,
    generatedAt,
    todayDate,
    latestPlayDate,
    defaultSource: defaultSrcInfo.source,
    axes: AXES,
    bpmBands: BPM_BANDS.map((b) => ({ key: b.key, label: b.label })),
    summary: {
      totalPlays: Number(playerStats.play_count) || rows.length,
      totalClears: Number(playerStats.clear_count) || 0,
      playHours: +((Number(playerStats.playtime_seconds) || 0) / 3600).toFixed(1),
      uniquePlayed: byChart.size,
      matchedCharts: charts.length,
      easyCount,
      hardCount,
      avgRate: rateCnt > 0 ? +(sumRate / rateCnt).toFixed(2) : 0,
      avgAxes,
      fastRatio:
        totalFNonPg + totalSNonPg > 0
          ? +((100 * totalFNonPg) / (totalFNonPg + totalSNonPg)).toFixed(1)
          : null,
    },
    sources,
    playerSkill,
    daily: dailyMap,
    monthly: monthlyArr,
    charts: compactCharts,
  };

  const html = buildHtmlReport(payload);
  fs.mkdirSync(path.dirname(args.outHtml), { recursive: true });
  fs.writeFileSync(args.outHtml, html, "utf8");
  console.log(
    `[INFO] Generated ${args.outHtml} (${(Buffer.byteLength(html, "utf8") / 1024).toFixed(1)} KB)`
  );
  for (const [k, v] of Object.entries(sources)) {
    console.log(
      `[SUMMARY:${k}] matched=${v.matchedCount} easy50=${v.easy50} hard50=${v.hard50} easyTop10=${v.easyTop10} hardTop10=${v.hardTop10}`
    );
  }
}

if (require.main === module) {
  const cliArgs = parseArgs(process.argv.slice(2));
  const logLines = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const fmtLogArgs = (items) =>
    items.map((x) => (typeof x === "string" ? x : x && x.stack ? x.stack : String(x))).join(" ");
  if (cliArgs.logFile) {
    console.log = (...items) => {
      logLines.push(fmtLogArgs(items));
      origLog.apply(console, items);
    };
    console.warn = (...items) => {
      logLines.push(fmtLogArgs(items));
      origWarn.apply(console, items);
    };
    console.error = (...items) => {
      logLines.push(fmtLogArgs(items));
      origError.apply(console, items);
    };
  }
  let exitCode = 0;
  try {
    main();
  } catch (err) {
    exitCode = 1;
    console.error(`[ERROR] ${err && err.stack ? err.stack : err}`);
    process.exitCode = 1;
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
    if (cliArgs.logFile) {
      try {
        const now = new Date();
        const pad = (n) => String(n).padStart(2, "0");
        const ts = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
        fs.mkdirSync(path.dirname(cliArgs.logFile), { recursive: true });
        fs.writeFileSync(cliArgs.logFile, `[${ts}] ExitCode=${exitCode}\r\n${logLines.join("\r\n")}\r\n`, "utf8");
      } catch (logErr) {
        origError(`[ERROR] Failed to write log file: ${logErr && logErr.message ? logErr.message : logErr}`);
      }
    }
  }
}
