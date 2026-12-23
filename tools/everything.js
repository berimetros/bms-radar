"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");

const CS_SOURCE_PATH = path.join(__dirname, "everything-query.cs");

let cachedExePath = null;
let cachedExeChecked = false;

function normalizeRootKey(p) {
  return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function normalizeFileKey(p) {
  return String(p || "").replace(/\\/g, "/").toLowerCase();
}

function findCscExe() {
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  const candidates = [
    path.join(sysRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(sysRoot, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
  for (let i = 0; i < candidates.length; i++) {
    if (fs.existsSync(candidates[i])) return candidates[i];
  }
  return null;
}

async function ensureHelperExe() {
  if (cachedExeChecked && cachedExePath && fs.existsSync(cachedExePath)) {
    return cachedExePath;
  }
  if (!fs.existsSync(CS_SOURCE_PATH)) {
    cachedExeChecked = true;
    return null;
  }

  let srcBuf;
  try {
    srcBuf = fs.readFileSync(CS_SOURCE_PATH);
  } catch {
    cachedExeChecked = true;
    return null;
  }
  const hash = crypto.createHash("sha256").update(srcBuf).digest("hex").slice(0, 8);
  const exePath = path.join(os.tmpdir(), `bms_radar_everything_ipc_${hash}.exe`);

  if (fs.existsSync(exePath)) {
    cachedExePath = exePath;
    cachedExeChecked = true;
    return exePath;
  }

  const cscExe = findCscExe();
  if (!cscExe) {
    cachedExeChecked = true;
    return null;
  }

  const tmpExe = path.join(
    os.tmpdir(),
    `bms_radar_everything_ipc_${hash}_${process.pid}_${Date.now()}.exe`
  );
  try {
    await new Promise((resolve, reject) => {
      execFile(
        cscExe,
        [
          "/nologo",
          "/optimize+",
          "/target:exe",
          "/r:System.Windows.Forms.dll",
          `/out:${tmpExe}`,
          CS_SOURCE_PATH,
        ],
        {
          windowsHide: true,
          timeout: 15000,
          maxBuffer: 1024 * 1024,
        },
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
    if (!fs.existsSync(tmpExe)) {
      cachedExeChecked = true;
      return null;
    }
    try {
      fs.renameSync(tmpExe, exePath);
      cachedExePath = exePath;
    } catch {
      cachedExePath = fs.existsSync(exePath) ? exePath : tmpExe;
    }
    cachedExeChecked = true;
    return cachedExePath;
  } catch {
    try {
      if (fs.existsSync(tmpExe)) fs.unlinkSync(tmpExe);
    } catch {}
    cachedExeChecked = true;
    return null;
  }
}

/**
 * Queries a running Everything (1.4 / 1.5a) instance via IPC (WM_COPYDATA)
 * using a tiny native .NET helper compiled once into %TEMP% with Windows' csc.exe.
 *
 * Returns:
 *   { available: false, reason?: string }
 * or:
 *   {
 *     available: true,
 *     instance: "1.4" | "1.5a",
 *     queryMs: number,
 *     totalMs: number,
 *     coveredRoots: string[],
 *     uncoveredRoots: string[],
 *     files: string[]
 *   }
 */
async function queryEverythingFiles(rootDirs, options = {}) {
  if (process.platform !== "win32") {
    return { available: false, reason: "not-windows" };
  }
  if (!Array.isArray(rootDirs) || rootDirs.length === 0) {
    return { available: false, reason: "no-roots" };
  }

  const startedAt = Date.now();
  const exePath = await ensureHelperExe();
  if (!exePath) {
    return { available: false, reason: "helper-unavailable" };
  }

  const exts = Array.isArray(options.exts)
    ? Array.from(new Set(options.exts.map((e) => String(e).trim().replace(/^\./, "").toLowerCase()).filter(Boolean)))
    : ["bms", "bme", "bml", "zip", "7z", "rar", "lzh"];
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 8000;
  const procTimeoutMs = Number.isFinite(options.procTimeoutMs) ? options.procTimeoutMs : 12000;

  const uid = `${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const inFile = path.join(os.tmpdir(), `bms_radar_ev_in_${uid}.txt`);
  const outFile = path.join(os.tmpdir(), `bms_radar_ev_out_${uid}.json`);

  try {
    const inContent = [exts.join(";"), ...rootDirs].join("\n");
    fs.writeFileSync(inFile, inContent, "utf8");

    await new Promise((resolve, reject) => {
      execFile(
        exePath,
        [inFile, outFile, String(timeoutMs)],
        {
          windowsHide: true,
          timeout: procTimeoutMs,
          maxBuffer: 1024 * 1024,
        },
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });

    if (!fs.existsSync(outFile)) {
      return { available: false, reason: "no-output" };
    }
    const raw = fs.readFileSync(outFile, "utf8");
    const data = JSON.parse(raw);
    if (!data || data.available !== true) {
      return { available: false, reason: (data && data.reason) || "unavailable" };
    }

    const indexedSet = new Set();
    if (Array.isArray(data.indexedRoots)) {
      for (let i = 0; i < data.indexedRoots.length; i++) {
        const k = normalizeRootKey(data.indexedRoots[i]);
        if (k) indexedSet.add(k);
      }
    }

    const rootEntries = rootDirs.map((r) => {
      const norm = normalizeRootKey(r);
      return { raw: r, norm, prefix: norm + "/", hasHit: false };
    });

    const rawFiles = Array.isArray(data.files) ? data.files : [];
    const normalizedHits = new Array(rawFiles.length);
    for (let i = 0; i < rawFiles.length; i++) {
      const fp = rawFiles[i];
      const fNorm = normalizeFileKey(fp);
      normalizedHits[i] = fNorm;
      for (let j = 0; j < rootEntries.length; j++) {
        const re = rootEntries[j];
        if (!re.hasHit && fNorm.startsWith(re.prefix)) {
          re.hasHit = true;
        }
      }
    }

    const coveredRoots = [];
    const coveredPrefixes = [];
    const uncoveredRoots = [];
    for (let i = 0; i < rootEntries.length; i++) {
      const re = rootEntries[i];
      if (indexedSet.has(re.norm) || re.hasHit) {
        coveredRoots.push(re.raw);
        coveredPrefixes.push(re.prefix);
      } else {
        uncoveredRoots.push(re.raw);
      }
    }

    const seenFiles = new Set();
    const files = [];
    for (let i = 0; i < rawFiles.length; i++) {
      const fp = rawFiles[i];
      const fNorm = normalizedHits[i];
      if (!fNorm || seenFiles.has(fNorm)) continue;
      let matched = false;
      for (let j = 0; j < coveredPrefixes.length; j++) {
        if (fNorm.startsWith(coveredPrefixes[j])) {
          matched = true;
          break;
        }
      }
      if (matched) {
        seenFiles.add(fNorm);
        files.push(fp);
      }
    }

    return {
      available: true,
      instance: data.instance || "unknown",
      queryMs: Number.isFinite(data.queryMs) ? data.queryMs : 0,
      totalMs: Date.now() - startedAt,
      coveredRoots,
      uncoveredRoots,
      files,
    };
  } catch (err) {
    return { available: false, reason: err && err.message ? err.message : String(err) };
  } finally {
    try {
      if (fs.existsSync(inFile)) fs.unlinkSync(inFile);
    } catch {}
    try {
      if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
    } catch {}
  }
}

module.exports = {
  queryEverythingFiles,
};
