#!/usr/bin/env node
"use strict";

/**
 * One-shot sampler: fetches Bokutachi IR chart PB distributions for representative
 * charts of each of the 10 radar axes, and computes objective per-axis score
 * reference rates (anchored at notes = 88.89% AAA).
 *
 * Results are cached to .ir-score-calibration.json so play-analyzer.js stays 100% offline.
 */

const fs = require("fs");
const path = require("path");

const RADAR_CSV = path.resolve(__dirname, "..", "data", "radar.csv");
const OUT_JSON = path.join(__dirname, ".ir-score-calibration.json");
const BASE_URL = "https://boku.tachi.ac/api/v1/games/bms-7k";

const AXES = [
  { key: "notes", label: "物量" },
  { key: "peak", label: "瞬間密度" },
  { key: "axis", label: "軸" },
  { key: "delay", label: "ディレイ" },
  { key: "scratch", label: "スクラッチ" },
  { key: "gimmick", label: "ギミック" },
  { key: "ln", label: "LN" },
  { key: "jack", label: "縦連" },
  { key: "gachi", label: "ガチ押し" },
  { key: "chord", label: "同時押し" },
];

const TARGET_PER_AXIS = 12;
const MIN_CLEARED_PLAYERS = 10;
const REQUEST_DELAY_MS = 220;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseCsvRow(line) {
  const res = [];
  let cur = "", inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else {
      if (ch === '"') inQ = true;
      else if (ch === ",") { res.push(cur); cur = ""; }
      else cur += ch;
    }
  }
  res.push(cur);
  return res;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "bms-radar-score-calibration/1.0",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

function loadCandidates() {
  const lines = fs.readFileSync(RADAR_CSV, "utf8").split(/\r?\n/);
  const hdr = parseCsvRow(lines[0].replace(/^\uFEFF/, ""));
  const col = Object.fromEntries(hdr.map((k, i) => [k, i]));

  const byAxis = Object.fromEntries(AXES.map((a) => [a.key, []]));
  const seenSha = new Set();
  const seenMd5 = new Set();

  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const row = parseCsvRow(lines[i]);
    const md5 = (row[col.md5] || "").trim().toLowerCase();
    const sha256 = (row[col.sha256] || "").trim().toLowerCase();
    const title = (row[col.title] || "").trim();
    const est = parseFloat(row[col.bmsir_est_level]);
    const conf = (row[col.bmsir_confidence] || "").trim();
    if (!md5 || !sha256 || !title || !Number.isFinite(est)) continue;
    if (seenSha.has(sha256) || seenMd5.has(md5)) continue;
    seenSha.add(sha256);
    seenMd5.add(md5);
    if (est < 10 || est > 23) continue;

    const scores = {};
    let maxKey = null, maxVal = 0, secondVal = 0;
    for (const ax of AXES) {
      const v = parseFloat(row[col[ax.key]]) || 0;
      scores[ax.key] = v;
      if (v > maxVal) {
        secondVal = maxVal;
        maxVal = v;
        maxKey = ax.key;
      } else if (v > secondVal) {
        secondVal = v;
      }
    }
    if (!maxKey || maxVal < 140) continue;

    // Purity score: prefer charts clearly characterized by this axis, near ★16-20, high confidence
    const purity = secondVal > 0 ? maxVal / secondVal : 2.0;
    const distFrom18 = Math.abs(est - 18);
    const confBonus = conf === "実測" || conf === "強" ? 1.0 : 0.0;
    const rankScore = purity * 2.0 + confBonus * 1.5 - distFrom18 * 0.25;

    byAxis[maxKey].push({ md5, sha256, title, est, maxVal, purity: +purity.toFixed(2), rankScore });
  }

  for (const ax of AXES) {
    byAxis[ax.key].sort((a, b) => b.rankScore - a.rankScore);
  }
  return byAxis;
}

function cleanSearchQuery(title) {
  // Strip bracketed difficulty suffix for broader search hit, keep first 28 chars
  const stripped = title.replace(/\[[^\]]*\]|\([^\)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const q = stripped.length >= 3 ? stripped : title;
  return q.slice(0, 28).trim();
}

const CLEARED_LAMPS = new Set(["EASY CLEAR", "CLEAR", "HARD CLEAR", "EX HARD CLEAR", "FULL COMBO"]);

async function sampleChart(cand) {
  const q = cleanSearchQuery(cand.title);
  if (!q) return null;
  await sleep(REQUEST_DELAY_MS);
  const searchJson = await fetchJson(`${BASE_URL}/charts?search=${encodeURIComponent(q)}`);
  const charts = (searchJson && searchJson.body && searchJson.body.charts) || [];
  const match = charts.find((ch) => {
    const d = ch.data || {};
    return (
      (d.hashSHA256 && d.hashSHA256.toLowerCase() === cand.sha256) ||
      (d.hashMD5 && d.hashMD5.toLowerCase() === cand.md5)
    );
  });
  if (!match) return null;

  await sleep(REQUEST_DELAY_MS);
  const pbJson = await fetchJson(`${BASE_URL}/charts/${encodeURIComponent(match.chartID)}/pbs`);
  const pbs = (pbJson && pbJson.body && pbJson.body.pbs) || [];
  const clearedPcts = [];
  const allPcts = [];
  for (const pb of pbs) {
    const sd = pb.scoreData || {};
    const pct = Number(sd.percent);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) continue;
    allPcts.push(pct);
    if (CLEARED_LAMPS.has(sd.lamp)) {
      clearedPcts.push(pct);
    }
  }
  if (clearedPcts.length < MIN_CLEARED_PLAYERS) return null;

  return {
    title: cand.title,
    est: cand.est,
    radarVal: cand.maxVal,
    chartID: match.chartID,
    totalPlayers: allPcts.length,
    clearedPlayers: clearedPcts.length,
    medPct: +median(clearedPcts).toFixed(2),
    p75Pct: +percentile(clearedPcts, 0.75).toFixed(2),
    p90Pct: +percentile(clearedPcts, 0.9).toFixed(2),
  };
}

async function main() {
  const byAxis = loadCandidates();
  const results = {};

  for (const ax of AXES) {
    const cands = byAxis[ax.key];
    const samples = [];
    let tried = 0;
    const maxTry = Math.min(cands.length, 32);

    for (let i = 0; i < maxTry && samples.length < TARGET_PER_AXIS; i++) {
      tried++;
      try {
        const res = await sampleChart(cands[i]);
        if (res) {
          samples.push(res);
          process.stdout.write(`  [${ax.label}] ${samples.length}/${TARGET_PER_AXIS} ${res.title.slice(0, 26)} (★${res.est}, n=${res.clearedPlayers}, med=${res.medPct}%, p75=${res.p75Pct}%)\n`);
        }
      } catch (err) {
        process.stdout.write(`  [${ax.label}] WARN: ${err.message}\n`);
      }
    }

    const medOfMed = samples.length ? +median(samples.map((s) => s.medPct)).toFixed(2) : null;
    const medOfP75 = samples.length ? +median(samples.map((s) => s.p75Pct)).toFixed(2) : null;
    const medOfP90 = samples.length ? +median(samples.map((s) => s.p90Pct)).toFixed(2) : null;
    results[ax.key] = {
      label: ax.label,
      sampleCount: samples.length,
      tried,
      medPct: medOfMed,
      p75Pct: medOfP75,
      p90Pct: medOfP90,
      samples,
    };
    console.log(`=> ${ax.label}: n=${samples.length} | IR cleared med=${medOfMed}% | p75=${medOfP75}% | p90=${medOfP90}%\n`);
  }

  // Anchor at notes = 88.89% (AAA) using average of (med diff + p75 diff)
  const notesRes = results.notes;
  const baseNotes = notesRes && notesRes.p75Pct && notesRes.medPct ? (notesRes.medPct + notesRes.p75Pct) / 2 : 85.0;
  const scoreRefRateByAxis = {};
  for (const ax of AXES) {
    const r = results[ax.key];
    if (r && r.medPct !== null && r.p75Pct !== null) {
      const avgMetric = (r.medPct + r.p75Pct) / 2;
      const diff = avgMetric - baseNotes;
      scoreRefRateByAxis[ax.key] = +Math.max(76.0, Math.min(94.0, 88.89 + diff)).toFixed(2);
    } else {
      scoreRefRateByAxis[ax.key] = 88.89;
    }
  }

  const out = {
    source: "Bokutachi IR (boku.tachi.ac)",
    generatedAt: new Date().toISOString(),
    anchorAxis: "notes",
    anchorRate: 88.89,
    scoreRefRateByAxis,
    axes: results,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(out, null, 2) + "\n", "utf8");
  console.log("=== Final IR-Calibrated Score Reference Rates (notes = 88.89% AAA) ===");
  for (const ax of AXES) {
    const r = results[ax.key];
    console.log(
      `${ax.label.padEnd(6, "　")} | n=${String(r.sampleCount).padStart(2)} | IR med=${String(r.medPct).padStart(5)}% | p75=${String(r.p75Pct).padStart(5)}% | RefRate=${String(scoreRefRateByAxis[ax.key]).padStart(5)}%`
    );
  }
  console.log(`\nSaved to ${OUT_JSON}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
