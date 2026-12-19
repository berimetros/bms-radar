#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { DatabaseSync } = require("node:sqlite");

const DEFAULT_CONFIG_PATH = path.join(__dirname, ".ir-profile-config.json");
const DEFAULT_CACHE_PATH = path.join(__dirname, ".ir-profile-cache.json");
const DEFAULT_LIBRARY_DB = path.join(
  process.env.APPDATA || path.resolve(__dirname, "..", "..", "..", "..", "..", ".."),
  "BMZ Player",
  "library.db"
);

function resolveDefaultOutLua() {
  try {
    const guiPath = path.join(__dirname, "gui-config.json");
    if (fs.existsSync(guiPath)) {
      const cfg = JSON.parse(fs.readFileSync(guiPath, "utf8"));
      if (cfg && cfg.skinDir && String(cfg.skinDir).trim()) {
        return path.join(String(cfg.skinDir).trim(), "customize", "advanced", "bms-radar", "data", "ir_profile.lua");
      }
      if (cfg && cfg.csvPath && String(cfg.csvPath).trim()) {
        return path.join(path.dirname(String(cfg.csvPath).trim()), "ir_profile.lua");
      }
    }
  } catch {}
  // Legacy layout: <skinDir>/customize/advanced/bms-radar/tools
  const parentName = path.basename(path.resolve(__dirname, "..")).toLowerCase();
  if (parentName === "bms-radar") {
    return path.resolve(__dirname, "..", "data", "ir_profile.lua");
  }
  const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Roaming");
  return path.join(appData, "BMZ Player", "skins", "mz-select", "customize", "advanced", "bms-radar", "data", "ir_profile.lua");
}
const DEFAULT_OUT_LUA = resolveDefaultOutLua();

const DEFAULT_CONFIG = {
  rianir: {
    userId: "",
    body: "LR2oraja",
    baseUrl: "https://rianir.halfmoon.jp",
  },
  bokutachi: {
    username: "",
    game: "bms-7k",
    baseUrl: "https://boku.tachi.ac",
  },
  bmsir: {
    headerUrl: "",
    headerUrlSt: "",
    headerUrlSl: "",
    userName: "",
    dan: "",
  },
};

function loadJsonIfExists(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
  } catch (e) {
    console.warn(`[WARN] Failed to read ${filePath}: ${e.message}`);
  }
  return null;
}

function loadOrInitConfig(configPath) {
  const existing = loadJsonIfExists(configPath);
  if (existing && typeof existing === "object") {
    return {
      rianir: { ...DEFAULT_CONFIG.rianir, ...(existing.rianir || {}) },
      bokutachi: { ...DEFAULT_CONFIG.bokutachi, ...(existing.bokutachi || {}) },
      bmsir: { ...DEFAULT_CONFIG.bmsir, ...(existing.bmsir || {}) },
    };
  }
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(DEFAULT_CONFIG, null, 2) + "\n", "utf8");
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

function formatBokutachiSieglinde(raw) {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return "";
  if (raw >= 12) {
    return "★" + (raw - 12).toFixed(2);
  }
  return "☆" + raw.toFixed(2);
}

function formatBokutachiDanToken(kind, code) {
  if (!code || typeof code !== "string") return "";
  const s = code.trim();
  if (!s) return "";
  if (kind === "genocide") {
    const mInsane = s.match(/^INSANE_(\d+)$/i);
    if (mInsane) return "★" + mInsane[1];
    const mOverjoy = s.match(/^OVERJOY_(\d+)$/i);
    if (mOverjoy) return "★★" + mOverjoy[1];
    const mNormal = s.match(/^(?:NORMAL|DAN)_(\d+)$/i);
    if (mNormal) return "☆" + mNormal[1];
    return s;
  }
  if (kind === "stsl") {
    return s.toLowerCase();
  }
  if (kind === "ln") {
    const mLn = s.match(/^DAN_(\d+)$/i);
    if (mLn) return "◆" + mLn[1];
    const mOver = s.match(/^OVERJOY_(\d+)$/i);
    if (mOver) return "◆◆" + mOver[1];
    return s;
  }
  return s;
}

function formatBokutachiClasses(classes) {
  if (!classes || typeof classes !== "object") return "";
  const tokens = [];
  const g = formatBokutachiDanToken("genocide", classes.genocideDan);
  const st = formatBokutachiDanToken("stsl", classes.stslDan);
  const ln = formatBokutachiDanToken("ln", classes.lnDan);
  if (g) tokens.push(g);
  if (st) tokens.push(st);
  if (ln) tokens.push(ln);
  return tokens.join(" / ");
}

function extractBmsirRecommend(headerJson) {
  if (!headerJson || typeof headerJson !== "object") return "";
  const name = String(headerJson.name || "");
  const m = name.match(/([★☆★★▼▽◆◇stslSLST]+\s*\d+(?:\.\d+)?)/);
  if (m) return m[1].replace(/\s+/g, "");
  return name.trim();
}

async function fetchJson(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "bms-radar-ir-profile/1.0",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRianir(cfg) {
  const userId = String(cfg.userId || "").trim();
  const body = String(cfg.body || "LR2oraja").trim() || "LR2oraja";
  const base = String(cfg.baseUrl || "https://rianir.halfmoon.jp").replace(/\/+$/, "");
  if (!userId) throw new Error("rianir.userId is empty");

  const [profileJson, recJson] = await Promise.all([
    fetchJson(`${base}/api/user/profile?id=${encodeURIComponent(userId)}`),
    fetchJson(`${base}/api/user/insane_recommendations?id=${encodeURIComponent(userId)}&list=summary&body=${encodeURIComponent(body)}`),
  ]);

  const row = profileJson && profileJson.user_row ? profileJson.user_row : {};
  const userName = String(recJson.player_name || row.player_name || row.id || "").trim();
  const ratingNum = typeof recJson.rating === "number" ? recJson.rating : Number(recJson.rating);
  const recommend = Number.isFinite(ratingNum) ? ("★" + ratingNum.toFixed(2)) : "";
  const danParts = [row.current_trophy, row.sub_trophy_1, row.sub_trophy_2]
    .map((v) => (v == null ? "" : String(v).trim()))
    .filter(Boolean);
  const dan = danParts.join(" / ");

  return {
    ir_name: `rianIR (${body})`,
    user_name: userName,
    recommend,
    dan,
  };
}

async function fetchBokutachi(cfg) {
  const username = String(cfg.username || "").trim();
  const game = String(cfg.game || "bms-7k").trim() || "bms-7k";
  const base = String(cfg.baseUrl || "https://boku.tachi.ac").replace(/\/+$/, "");
  if (!username) throw new Error("bokutachi.username is empty");

  const [userJson, statsJson] = await Promise.all([
    fetchJson(`${base}/api/v1/users/${encodeURIComponent(username)}`),
    fetchJson(`${base}/api/v1/users/${encodeURIComponent(username)}/games/${encodeURIComponent(game)}`),
  ]);

  const userName = String((userJson && userJson.body && userJson.body.username) || username).trim();
  const gs = (statsJson && statsJson.body && statsJson.body.gameStats) || {};
  const sieglinde = gs.ratings ? gs.ratings.sieglinde : null;
  const recommend = formatBokutachiSieglinde(sieglinde);
  const dan = formatBokutachiClasses(gs.classes);

  return {
    ir_name: "Bokutachi IR",
    user_name: userName,
    recommend,
    dan,
  };
}

function readBmsirRecommendsFromBeatorajaTables(tableDir) {
  const out = { star: "", st: "", sl: "" };
  if (!tableDir || !fs.existsSync(tableDir)) return out;
  try {
    const files = fs.readdirSync(tableDir).filter((f) => f.toLowerCase().endsWith(".bmt"));
    for (const f of files) {
      try {
        const raw = fs.readFileSync(path.join(tableDir, f));
        const txt = (raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw).toString("utf8");
        const j = JSON.parse(txt);
        const name = String(j.name || "");
        const url = String(j.url || "");
        if (!/リコメンド|recommend/i.test(name) && !/bms-ir\.org/i.test(url)) continue;
        const rec = extractBmsirRecommend({ name });
        if (!rec) continue;
        if (!out.star && /^★/.test(rec)) out.star = rec;
        else if (!out.st && /^st/i.test(rec)) out.st = rec;
        else if (!out.sl && /^sl/i.test(rec)) out.sl = rec;
      } catch {}
    }
  } catch {}
  return out;
}

function readBmsirRecommendsFromLibraryDb(dbPath = DEFAULT_LIBRARY_DB) {
  const out = { star: "", st: "", sl: "" };
  // Check gui-config.json or auto-detected beatoraja root first
  let resolvedDb = dbPath;
  try {
    const guiCfg = loadJsonIfExists(path.join(__dirname, "gui-config.json"));
    if (guiCfg && guiCfg.songDbPath && fs.existsSync(guiCfg.songDbPath)) {
      resolvedDb = guiCfg.songDbPath;
    }
  } catch {}

  if (resolvedDb && fs.existsSync(resolvedDb)) {
    let db;
    let hasBmzTables = false;
    try {
      db = new DatabaseSync(resolvedDb, { readOnly: true, timeout: 3000 });
      const tbls = new Set(
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => String(t.name).toLowerCase())
      );
      if (tbls.has("difficulty_tables")) {
        hasBmzTables = true;
        const rows = db
          .prepare(
            `SELECT name, fetched_at FROM difficulty_tables
             WHERE source_url LIKE 'bmz-bms-ir-table:%' AND name LIKE '%リコメンド%'
             ORDER BY fetched_at DESC, id DESC`
          )
          .all();
        for (const r of rows) {
          const rec = extractBmsirRecommend({ name: r.name });
          if (!rec) continue;
          if (!out.star && /^★/.test(rec)) out.star = rec;
          else if (!out.st && /^st/i.test(rec)) out.st = rec;
          else if (!out.sl && /^sl/i.test(rec)) out.sl = rec;
        }
      }
    } catch (err) {
      console.warn(`[WARN] Could not read BMS-IR recommends from DB: ${err.message}`);
    } finally {
      if (db) {
        try { db.close(); } catch {}
      }
    }
    if (!hasBmzTables) {
      const bRecs = readBmsirRecommendsFromBeatorajaTables(path.join(path.dirname(resolvedDb), "table"));
      if (bRecs.star) out.star = bRecs.star;
      if (bRecs.st) out.st = bRecs.st;
      if (bRecs.sl) out.sl = bRecs.sl;
    }
  }
  return out;
}

async function fetchBmsirVariant(cfg, kind, dbRecs) {
  const userName = String(cfg.userName || "").trim();
  const dan = String(cfg.dan || "").trim();
  const urlKey = kind === "st" ? "headerUrlSt" : kind === "sl" ? "headerUrlSl" : "headerUrl";
  const label = kind === "st" ? "BMS-IR (st)" : kind === "sl" ? "BMS-IR (sl)" : "BMS-IR (★)";
  const dbKey = kind === "st" ? "st" : kind === "sl" ? "sl" : "star";

  const headerUrl = String(cfg[urlKey] || "").trim();
  let recommend = "";
  if (headerUrl) {
    try {
      const headerJson = await fetchJson(headerUrl);
      recommend = extractBmsirRecommend(headerJson);
    } catch (err) {
      if (dbRecs && dbRecs[dbKey]) {
        recommend = dbRecs[dbKey];
      } else {
        throw err;
      }
    }
  } else if (dbRecs && dbRecs[dbKey]) {
    recommend = dbRecs[dbKey];
  } else {
    throw new Error(`No ${urlKey} configured and no ${kind} recommend found in library.db`);
  }

  return {
    ir_name: label,
    user_name: userName,
    recommend,
    dan,
  };
}

function luaQuote(str) {
  const s = String(str == null ? "" : str)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "")
    .replace(/\n/g, " ");
  return `"${s}"`;
}

function formatNowLocal() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function writeIrProfileLua(outPath, data) {
  const lines = [
    "-- Auto-generated by tools/bms-radar/ir-profile.js",
    "return {",
    `  updated_at = ${luaQuote(data.updated_at || "")},`,
  ];
  for (const key of ["rianir", "bokutachi", "bmsir", "bmsir_st", "bmsir_sl"]) {
    const entry = data[key] || {};
    lines.push(`  ${key} = {`);
    lines.push(`    ir_name = ${luaQuote(entry.ir_name || "")},`);
    lines.push(`    user_name = ${luaQuote(entry.user_name || "")},`);
    lines.push(`    recommend = ${luaQuote(entry.recommend || "")},`);
    lines.push(`    dan = ${luaQuote(entry.dan || "")},`);
    lines.push("  },");
  }
  lines.push("}");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join("\n") + "\n", "utf8");
}

function parseArgs(argv) {
  const args = {
    configPath: DEFAULT_CONFIG_PATH,
    cachePath: DEFAULT_CACHE_PATH,
    outLua: DEFAULT_OUT_LUA,
    rianirBody: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--config" && argv[i + 1]) args.configPath = path.resolve(argv[++i]);
    else if (a === "--cache" && argv[i + 1]) args.cachePath = path.resolve(argv[++i]);
    else if (a === "--out" && argv[i + 1]) args.outLua = path.resolve(argv[++i]);
    else if (a === "--rianir-body" && argv[i + 1]) args.rianirBody = argv[++i];
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadOrInitConfig(args.configPath);
  if (args.rianirBody) cfg.rianir.body = args.rianirBody;

  const prev = loadJsonIfExists(args.cachePath) || {};
  const dbRecs = readBmsirRecommendsFromLibraryDb();
  const result = {
    updated_at: formatNowLocal(),
    rianir: prev.rianir || { ir_name: `rianIR (${cfg.rianir.body})`, user_name: "", recommend: "", dan: "" },
    bokutachi: prev.bokutachi || { ir_name: "Bokutachi IR", user_name: "", recommend: "", dan: "" },
    bmsir: prev.bmsir || { ir_name: "BMS-IR (★)", user_name: "", recommend: "", dan: "" },
    bmsir_st: prev.bmsir_st || { ir_name: "BMS-IR (st)", user_name: "", recommend: "", dan: "" },
    bmsir_sl: prev.bmsir_sl || { ir_name: "BMS-IR (sl)", user_name: "", recommend: "", dan: "" },
  };

  let okCount = 0;
  const tasks = [
    ["rianir", () => fetchRianir(cfg.rianir)],
    ["bokutachi", () => fetchBokutachi(cfg.bokutachi)],
    ["bmsir", () => fetchBmsirVariant(cfg.bmsir, "star", dbRecs)],
    ["bmsir_st", () => fetchBmsirVariant(cfg.bmsir, "st", dbRecs)],
    ["bmsir_sl", () => fetchBmsirVariant(cfg.bmsir, "sl", dbRecs)],
  ];

  for (const [key, fn] of tasks) {
    try {
      const entry = await fn();
      result[key] = entry;
      okCount++;
      console.log(`[INFO] ${key}: name="${entry.user_name || "(fallback)"}" rec="${entry.recommend}" dan="${entry.dan || "-"}"`);
    } catch (err) {
      console.warn(`[WARN] Failed to fetch ${key}: ${err.message} (keeping cached entry)`);
    }
  }

  fs.mkdirSync(path.dirname(args.cachePath), { recursive: true });
  fs.writeFileSync(args.cachePath, JSON.stringify(result, null, 2) + "\n", "utf8");
  writeIrProfileLua(args.outLua, result);
  console.log(`[INFO] Wrote ${args.outLua} (${okCount}/${tasks.length} sources updated).`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[ERROR] ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  formatBokutachiSieglinde,
  formatBokutachiClasses,
  extractBmsirRecommend,
  writeIrProfileLua,
};
