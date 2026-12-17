"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const INTEGRITY_FILENAME = ".radar-integrity.json";
const DOMAIN_KEY = "mz-select-bms-radar-integrity-v1";

function computeFormulaFingerprint(analyzerPath = path.join(__dirname, "analyzer.js")) {
  try {
    const raw = fs.readFileSync(analyzerPath, "utf8").replace(/\r\n/g, "\n");
    return crypto.createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 8);
  } catch {
    return "unknown";
  }
}

function computeCsvHashes(csvPath, formulaFp) {
  const buf = fs.readFileSync(csvPath);
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  const tag = crypto
    .createHmac("sha256", DOMAIN_KEY)
    .update(`${formulaFp}:${sha256}`)
    .digest("hex");
  return { sha256, tag };
}

function getIntegrityJsonPath(csvPath) {
  return path.join(path.dirname(path.resolve(csvPath)), INTEGRITY_FILENAME);
}

function readIntegrityStore(storePath) {
  if (!fs.existsSync(storePath)) return { version: 1, files: {} };
  try {
    const j = JSON.parse(fs.readFileSync(storePath, "utf8"));
    if (j && typeof j === "object" && j.files && typeof j.files === "object") {
      return j;
    }
  } catch {
    // ignore corrupt store
  }
  return { version: 1, files: {} };
}

function recordCsvIntegrity(csvPath, rowCount = null) {
  const resolved = path.resolve(csvPath);
  if (!fs.existsSync(resolved)) return null;
  const formula = computeFormulaFingerprint();
  const { sha256, tag } = computeCsvHashes(resolved, formula);
  const storePath = getIntegrityJsonPath(resolved);
  const store = readIntegrityStore(storePath);
  const key = path.basename(resolved).toLowerCase();
  store.version = 1;
  store.files[key] = {
    file: path.basename(resolved),
    sha256,
    tag,
    formula,
    rows: rowCount,
    updatedAt: new Date().toISOString(),
  };
  const tmp = storePath + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, storePath);
  return store.files[key];
}

function verifyCsvIntegrity(csvPath) {
  const resolved = path.resolve(csvPath);
  const formula = computeFormulaFingerprint();
  if (!fs.existsSync(resolved)) {
    return { status: "missing_file", formula, expectedFormula: null };
  }
  const storePath = getIntegrityJsonPath(resolved);
  const store = readIntegrityStore(storePath);
  const key = path.basename(resolved).toLowerCase();
  const entry = store.files[key];
  if (!entry || !entry.sha256 || !entry.tag) {
    return { status: "missing_sig", formula, expectedFormula: null };
  }
  const { sha256, tag } = computeCsvHashes(resolved, entry.formula || formula);
  if (sha256 !== entry.sha256 || tag !== entry.tag) {
    return {
      status: "modified",
      formula,
      expectedFormula: entry.formula || null,
    };
  }
  if (entry.formula && entry.formula !== formula) {
    return {
      status: "formula_mismatch",
      formula,
      expectedFormula: entry.formula,
    };
  }
  return {
    status: "ok",
    formula,
    expectedFormula: entry.formula || formula,
  };
}

module.exports = {
  INTEGRITY_FILENAME,
  computeFormulaFingerprint,
  recordCsvIntegrity,
  verifyCsvIntegrity,
};
