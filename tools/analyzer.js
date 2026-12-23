"use strict";

/**
 * Display labels and internal keys for the 10 radar axes.
 */
const AXES = [
  { key: "notes", label: "物量" },
  { key: "peak", label: "瞬間密度" },
  { key: "chord", label: "同時押し" },
  { key: "ln", label: "LN(長押し)" },
  { key: "scratch", label: "スクラッチ" },
  { key: "gimmick", label: "ギミック" },
  { key: "jack", label: "縦連" },
  { key: "delay", label: "ディレイ" },
  { key: "axis", label: "軸" },
  { key: "gachi", label: "ガチ押し" },
];

/**
 * Tunable parameters for feature extraction and calibration curves.
 */
const CONFIG = {
  // General
  maxScore: 500,
  minDurationSec: 1.0,
  chordGroupEpsilonSec: 0.002,
  totalMaxPerNote: 0.45, // >= 0.45 TOTAL/notes -> totalFocus = 0 (sweet gauge)
  totalMinPerNote: 0.06, // <= 0.06 TOTAL/notes -> totalFocus = 1 (strict gauge)
  posMin: 0.8, // lighter weight at start, ramping flat to 1.0 by mid-chart
  posMax: 1.0,
  posPlateau: 0.45,

  // Peak (low TOTAL pulls score from sustained 4s/8s density toward tight 1s/2s peak)
  peakSustWeight4s: 0.55,
  peakSustWeight8s: 0.45,
  peakTightWeight1s: 0.65,
  peakTightWeight2s: 0.35,
  peakLocalAlphaMin: 0.25,
  peakLocalAlphaSpan: 0.7,

  // Chord (rate-saturated heavy-chord model with 7-key full-chord discount, monotonic 2-step blend &
  // fast-gap load: suppresses 16th multi-streams and full-chord life-gachi inflation, calibrated to st2 ~320 / st8-12 ~400)
  chordMaxKeys: 6.0,
  chordFullChordEffKeys: 5.55, // 7-key full chords sit between 5-key and 6-key chords
  chordAdjMaxGapSec: 0.35,
  chordAdjWeight: 0.42,
  chordAdjWeightHeavy: 0.35,
  chordStep2Blend4: 0.25,
  chordStep2Blend4Heavy: 0.85,
  chordLocalWindowHalfSec: 2.5,
  chordRateCapHz: 8.8,
  chordKeyWeights: [0, 0, 0.06, 0.9, 1.75, 3.0, 5.4, 5.4],
  chordAvgKPower: 0.32,
  chordFastMaxDtSec: 0.158,
  chordFastFullDtSec: 0.13,
  chordFastFloor: 0.65,
  chordFastMinAdj: 3.15,
  chordFastAdjLoads: [0, 0.84, 0.87, 0.94, 1.0, 1.04],
  chordFastBonus4: 1.0,
  chordFastBonus5: 0.72,
  chordFastBonus6: 0.35,
  chordFastBonus7: 0.62,
  chordPeakLongWindowSec: 10.0,
  chordPeakLongScale: 0.72,
  chordPeakMidWindowSec: 4.0,
  chordPeakMidScale: 0.66,
  chordPeakShortWindowSec: 2.0,
  chordPeakShortScale: 0.46,
  chordSustAvgWeight: 0.32,
  chordSustLongWeight: 0.68,
  chordTightLongWeight: 0.36,
  chordTightMidWeight: 0.46,
  chordTightShortWeight: 0.18,
  chordTightPullMult: 1.12,
  chordLocalAlphaMin: 0.3,
  chordLocalAlphaSpan: 0.7,

  // LN
  lnHeldGapEpsilonSec: 0.005,
  lnWeightHeld: 1.0,
  lnWeightCount: 0.8,
  lnWeightDur: 1.2,

  // Scratch
  scratchNearKeyWindowSec: 0.12,
  scratchBaseWeight: 0.7,
  scratchNearKeyWeight: 1.15,
  scratchChainMaxGapSec: 0.18,
  scratchChainMinGapSec: 0.05,
  scratchChainCoeff: 0.35,
  scratchChainKeyBonus: 0.25,
  scratchBssBaseWeight: 2.0,
  scratchBssDurWeight: 1.5,
  scratchBssKeyWeight: 0.7,

  // Gimmick (visual scroll-position trajectory S(t) model)
  gimmickVisualWindowSec: 0.25,
  gimmickMaxLogDev: 3.5,
  gimmickMinBandNotes: 4,
  gimmickChangeMinLog2: 0.12,
  gimmickChangeWindowSec: 2.0,
  gimmickStopMinDurSec: 0.045,
  gimmickStopMaxBpmMult: 16.0,
  gimmickStopPostWindowSec: 1.5,
  gimmickStopPreWindowSec: 2.0,
  gimmickBoundaryEpsSec: 1e-6,
  gimmickMinEffSpeed: 1.0,
  gimmickBandQuantizeScale: 4.0,
  gimmickDeviationThresholdLog2: 0.05,
  gimmickDevPower: 1.4,
  gimmickNegScrollBonus: 1.5,
  gimmickDevDensBase: 0.2,
  gimmickDevDensCoeff: 0.12,
  gimmickChangePower: 1.3,
  gimmickChangeCoeff: 0.5,
  gimmickStopMaxSqrtDur: 2.0,
  gimmickStopCoeff: 2.5,
  gimmickMineBase: 0.5,
  gimmickMineNearKeyCoeff: 0.6,
  gimmickMineWindowSec: 0.3,
  gimmickBarlineMaxLen: 0.5,
  gimmickBarlineRefDtSec: 0.25,
  gimmickBarlineMinDtCapSec: 0.04,
  gimmickBarlineMaxGapSec: 0.4,
  gimmickBarlineWindowSec: 0.5,
  gimmickBarlineMaxFreqFactor: 4.0,
  gimmickBarlineBpmCapMult: 1.5,
  gimmickBarlineCoeff: 0.35,
  gimmickBandMultStep: 0.22,
  gimmickRangeLogThreshold: 0.4,
  gimmickRangePower: 1.8,
  gimmickRangeCoeff: 18.0,

  // Jack (same-lane runs >= 3 plus fast >=8.5/s 2-hit bursts, log-scaled for general tables)
  jackMinRate: 6.0, // ~166.7ms (BPM 90 16th / BPM 180 8th)
  jackMaxRate: 16.5, // ~60.6ms (BPM 247.5 16th)
  jackSpdLinear: 0.55,
  jackSpdPowCoeff: 0.16,
  jackSpdPower: 1.55,
  jackGapRatioMax: 2.2,
  jackRun2MinRate: 8.5,
  jackRun2Span: 3.0,
  jackRun2Weight: 0.12,
  jackRun3Weight: 0.85,
  jackRun4Base: 1.05,
  jackRunLogCoeff: 0.35,
  jackRunCap: 16,
  jackMultiLanePower: 0.95,
  jackDurPower: 0.85,
  jackPeakWindowSec: 10.0,
  jackPeakScale: 0.55,
  jackShortPeakWindowSec: 4.0,
  jackShortPeakScale: 0.42,
  jackSustAvgWeight: 0.25,
  jackSustLongWeight: 0.75,
  jackTightLongWeight: 0.45,
  jackTightShortWeight: 0.55,
  jackTightPullMult: 1.15,
  jackLocalAlphaMin: 0.25,
  jackLocalAlphaSpan: 0.75,

  // Gachi (16th/fast-8th repeated-lane composite chord jacks: arm-gachi + finger-gachi)
  gachiMinRate: 6.5, // ~153.8ms (BPM 97.5 16th / BPM 195 8th; BPM 200 8th starts gently)
  gachiMaxRate: 16.0,
  gachiArmLogGain: 0.0,
  gachiArmLogSteep: 3.5,
  gachiArmSlope: 2.3,
  gachiArmPower: 1.35,
  gachiArmCapDr: 3.5,
  gachiFingerMinRate: 10.0,
  gachiFingerSpan: 1.8,
  gachiFingerMaxBonus: 4.0,
  gachiTwoStrongBase: 0.34,
  gachiTwoLightBase: 0.1,
  gachiTwoKeyBonus: 0.06,
  gachiNoRepBase: 0.94,
  gachiNoRepDecayStartRate: 8.67,
  gachiNoRepMaxRate: 9.34,
  gachiNoRepSingleMult: 0.25,
  gachiNoRepBoth3Bonus: 1.35,
  gachiMultiHitBase: 0.55,
  gachiMultiHitPower: 0.55,
  gachiExactWallMult: 0.08, // identical chord wall-jacks have much lower reading load than scattered gachi
  gachiNearWallMult: 0.35, // 1-key-diff near-wall jacks (>=3 repeated keys)
  gachiChordKeyPower: 0.9,
  gachiBarMinSec: 1.0,
  gachiBarMaxSec: 2.4,
  gachiCompBase: 0.45,
  gachiCompLogCoeff: 0.45,
  gachiCompLogScale: 0.14,
  gachiLoadMinNps: 5.5,
  gachiLoadSpanNps: 11.5,
  gachiLoadFloor: 0.12,
  gachiMultiLaneMaxExtra: 3,
  gachiMultiLanePower: 1.15,
  gachiMultiLaneBonus2: 1.0,
  gachiMultiLaneBonus3: 0.8,
  gachiScratchWindowSec: 0.08,
  gachiScratchBonus: 0.35,
  gachiLocalWindowHalfSec: 0.5,
  gachiLocalSatK: 0.015,
  gachiDurPower: 0.85,
  gachiPeakWindowSec: 10.0,
  gachiPeakScale: 0.52,
  gachiShortPeakWindowSec: 4.0,
  gachiShortPeakScale: 0.36,
  gachiSustAvgWeight: 0.35,
  gachiSustLongWeight: 0.65,
  gachiTightLongWeight: 0.4,
  gachiTightShortWeight: 0.6,
  gachiTightPullMult: 1.2,
  gachiLocalAlphaMin: 0.2,
  gachiLocalAlphaSpan: 0.8,

  // Delay (low TOTAL pulls score from sustained density toward 8s/3s local bottleneck)
  delayG0Sec: 0.092,
  delayMinGapSec: 0.046,
  delayStreakWeights: [0, 0.1, 0.4, 0.75, 1.0],
  delayPeakLongWindowSec: 20.0,
  delayPeakLongScale: 0.42,
  delayPeakMidWindowSec: 8.0,
  delayPeakMidScale: 0.25,
  delayPeakShortWindowSec: 3.0,
  delayPeakShortScale: 0.16,
  delaySustAvgWeight: 0.4,
  delaySustLongWeight: 0.6,
  delayTightMidWeight: 0.55,
  delayTightShortWeight: 0.45,
  delayTightPullMult: 1.25,
  delayLocalAlphaMin: 0.2,
  delayLocalAlphaSpan: 0.8,

  // Axis (equal-interval axis with light 2/3-hit credit, smooth run ramp, 16th-jack reset, and ~2-bar log cap)
  axisMinGapSec: 0.1,
  axisFastFullGapSec: 0.115,
  axisMaxGapSec: 0.46,
  axisPeriodTolRatio: 0.085,
  axisBetweenMarginSec: 0.012,
  axisBarWindowHalfSec: 0.8,
  axisRateOffset: 1.5,
  axisRatePower: 1.9,
  axisRunWeights: [0, 0, 0.03, 0.12, 0.42, 0.74],
  axisRun6Base: 0.95,
  axisRun6LogCoeff: 0.08,
  axisRunCapSec: 3.2,
  axisMultiLanePower: 0.48,
  axisAlt2Mult: 0.22,
  axisAlt1Mult: 0.68,
  axisInterleaveZero: 0.32,
  axisInterleaveBonus: 0.18,
  axisInterleaveMax: 4,
  axisLoadBase: 0.45,
  axisLoadCoeff: 0.048,
  axisLoadPower: 1.08,
  axisPeakLongWindowSec: 10.0,
  axisPeakLongScale: 0.54,
  axisPeakShortWindowSec: 4.0,
  axisPeakShortScale: 0.4,
  axisSustAvgWeight: 0.5,
  axisSustLongWeight: 0.5,
  axisTightLongWeight: 0.45,
  axisTightShortWeight: 0.55,
  axisTightPullMult: 1.12,
  axisLocalAlphaMin: 0.2,
  axisLocalAlphaSpan: 0.8,

  // Overflow (400..500): values above the st10-class benchmark (400) are log-compressed so that
  // 500 (~st12 limit) is almost never reached. Scores <= 400 are untouched.
  overflowBase: 400,
  overflowCeil: 500,
  overflowA: 60.0, // log knee width: smaller = faster rise just above 400
  overflowSpan: 800.0, // pre-compression excess that reaches the ceiling
  // Pure jack uses a wide log overflow cap above 400 to prevent exponential divergence.
  jackOverflowA: 120.0,
  jackOverflowSpan: 2000.0,

  // Calibration curves
  scale: {
    notes: { type: "power", a: 2.64, p: 1.47 },
    peak: { type: "power", a: 1.2186, p: 1.47 },
    chord: { type: "power", a: 53.0, p: 0.49 },
    ln: { type: "ln_density", a: 47.5, b: 0.35, pCore: 0.78, pDens: 0.52, smallGateRef: 2.0 },
    scratch: { type: "scratch_density", a: 49.5, b: 0.22, pCore: 1.05, pDens: 0.44, smallGateRef: 2.5 },
    gimmick: { type: "gimmick_density", a: 19.0, b: 0.50, pCore: 0.58, pDens: 0.80 },
    jack: { type: "jack_density", a: 50.2, pCore: 0.26, pDens: 0.245, smallGateRef: 1.5 },
    delay: { type: "delay_density", a: 18.6, b: 0.35, pCore: 0.62, pDens: 0.78, smallGateRef: 2.0 },
    axis: { type: "log", a: 80.49, b: 0.14481 },
    gachi: { type: "log", a: 152.0, b: 0.098 },
  },
};

function applyCurve(val, curve, raw = null) {
  if (!val || val <= 0) return 0;
  if (curve.type === "power") {
    return curve.a * Math.pow(val, curve.p);
  }
  if (curve.type === "log") {
    return curve.a * Math.log(1 + curve.b * val);
  }
  if (curve.type === "jack_density") {
    const rNotes = raw && Number.isFinite(raw.notes) ? raw.notes : 0;
    const rPeak = raw && Number.isFinite(raw.peak) ? raw.peak : 0;
    const dens = 0.5 * rNotes + 0.5 * (rPeak * 0.55);
    const gate = Math.min(1, val / (curve.smallGateRef || 1.5));
    return (
      curve.a *
      Math.pow(val, curve.pCore) *
      Math.pow(Math.max(1, dens), curve.pDens) *
      (0.55 + 0.45 * gate)
    );
  }
  if (curve.type === "ln_density") {
    const rNotes = raw && Number.isFinite(raw.notes) ? raw.notes : 0;
    const rPeak = raw && Number.isFinite(raw.peak) ? raw.peak : 0;
    const dens = 0.5 * rNotes + 0.5 * (rPeak * 0.55);
    const lnCore = Math.log(1 + curve.b * val);
    const gate = Math.min(1, val / (curve.smallGateRef || 2.0));
    return (
      curve.a *
      Math.pow(lnCore, curve.pCore) *
      Math.pow(Math.max(1, dens), curve.pDens) *
      (0.65 + 0.35 * gate)
    );
  }
  if (curve.type === "gimmick_density") {
    const rNotes = raw && Number.isFinite(raw.notes) ? raw.notes : 0;
    const rPeak = raw && Number.isFinite(raw.peak) ? raw.peak : 0;
    const dens = 0.45 * rNotes + 0.55 * (rPeak * 0.55);
    const gCore = Math.log(1 + curve.b * val);
    return curve.a * Math.pow(gCore, curve.pCore) * Math.pow(Math.max(1, dens), curve.pDens);
  }
  if (curve.type === "delay_density") {
    const rNotes = raw && Number.isFinite(raw.notes) ? raw.notes : 0;
    const rPeak = raw && Number.isFinite(raw.peak) ? raw.peak : 0;
    const dens = 0.45 * rNotes + 0.55 * (rPeak * 0.55);
    const dCore = Math.log(1 + curve.b * val);
    const gate = Math.min(1, val / (curve.smallGateRef || 2.0));
    return (
      curve.a *
      Math.pow(dCore, curve.pCore) *
      Math.pow(Math.max(1, dens), curve.pDens) *
      (0.7 + 0.3 * gate)
    );
  }
  if (curve.type === "scratch_density") {
    const rNotes = raw && Number.isFinite(raw.notes) ? raw.notes : 0;
    const rPeak = raw && Number.isFinite(raw.peak) ? raw.peak : 0;
    const dens = 0.45 * rNotes + 0.55 * (rPeak * 0.55);
    const sCore = Math.log(1 + curve.b * val);
    const gate = Math.min(1, val / (curve.smallGateRef || 2.5));
    return (
      curve.a *
      Math.pow(sCore, curve.pCore) *
      Math.pow(Math.max(1, dens), curve.pDens) *
      (0.65 + 0.35 * gate)
    );
  }
  return 0;
}

const POPCOUNT_128 = new Uint8Array(128);
for (let m = 1; m < 128; m++) {
  POPCOUNT_128[m] = POPCOUNT_128[m >> 1] + (m & 1);
}

/**
 * Pure O(log N) range count over a sorted Float64Array of timestamps in [ta, tb].
 */
function countInRangeTimes(timesArr, ta, tb) {
  const len = timesArr.length;
  if (len === 0 || ta > tb) return 0;
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (timesArr[m] < ta) lo = m + 1;
    else hi = m;
  }
  let rLo = lo;
  let rHi = len;
  while (rLo < rHi) {
    const m = (rLo + rHi) >> 1;
    if (timesArr[m] <= tb) rLo = m + 1;
    else rHi = m;
  }
  return rLo - lo;
}

/**
 * Sliding-window maximum average density over sorted `.time` events.
 */
function calcWindowPeak(events, windowSec, weights = null) {
  let best = 0;
  let left = 0;
  let sum = 0;
  for (let i = 0; i < events.length; i++) {
    sum += weights ? weights[i] : events[i].w;
    while (events[i].time - events[left].time > windowSec) {
      sum -= weights ? weights[left] : events[left].w;
      left++;
    }
    const cur = sum / windowSec;
    if (cur > best) best = cur;
  }
  return best;
}

/**
 * Effective #TOTAL value (falls back to standard LR2/beatoraja formula when omitted)
 * and local-focus ratio in [0, 1] (0 for sweet TOTAL, 1 for low TOTAL where gauge recovery is harsh).
 */
function calcTotalFocus(parsed) {
  const n = Math.max(parsed.notes.length, 1);
  const effTotal =
    parsed.total && parsed.total > 0
      ? parsed.total
      : Math.max(160, (7.605 * n) / (0.01 * n + 6.5));
  const tpn = effTotal / n;
  const tpnClamped = Math.max(CONFIG.totalMinPerNote, Math.min(CONFIG.totalMaxPerNote, tpn));
  return (
    Math.log(CONFIG.totalMaxPerNote / tpnClamped) /
    Math.log(CONFIG.totalMaxPerNote / CONFIG.totalMinPerNote)
  );
}

/**
 * Chart-progress position weight ramping from CONFIG.posMin (early) to 1.0 by mid-chart.
 */
function calcPosRamp(time, t0, dur) {
  const prog = Math.max(0, Math.min(1, (time - t0) / dur));
  const s = Math.min(1, prog / CONFIG.posPlateau);
  return CONFIG.posMin + (CONFIG.posMax - CONFIG.posMin) * s;
}

/**
 * Effective key count for chord evaluation: 7-key full chords are discounted
 * since they require no omitted-key recognition (their repeat speed is scored by gachi).
 */
function effChordKeys(sz) {
  return sz >= 7 ? CONFIG.chordFullChordEffKeys : Math.min(sz, CONFIG.chordMaxKeys);
}

/**
 * Piecewise-linear chord size weight lookup for sustained key count kSust.
 */
function evalChordSizeWeight(kSust) {
  const weights = CONFIG.chordKeyWeights;
  if (kSust <= 1) return 0;
  const maxIdx = weights.length - 1;
  if (kSust >= maxIdx) return weights[maxIdx];
  const lo = Math.floor(kSust);
  return weights[lo] + (weights[lo + 1] - weights[lo]) * (kSust - lo);
}

/**
 * Extract raw 10-axis feature values from a parsed chart.
 * @param {ReturnType<import('./parser').parseBms>} parsed
 */
function extractRawFeatures(parsed) {
  const notes = parsed.notes;
  if (!notes.length) {
    return {
      duration: 0,
      noteCount: 0,
      notes: 0,
      peak: 0,
      chord: 0,
      ln: 0,
      scratch: 0,
      gimmick: 0,
      jack: 0,
      delay: 0,
      axis: 0,
      gachi: 0,
    };
  }

  const nNotes = notes.length;
  const notesTimes = new Float64Array(nNotes);
  const t0 = notes[0].time;
  let t1 = t0;
  const keyNotes = [];
  const scrNotes = [];
  for (let i = 0; i < nNotes; i++) {
    const n = notes[i];
    notesTimes[i] = n.time;
    if (n.endTime > t1) t1 = n.endTime;
    if (n.lane === 0) scrNotes.push(n);
    else keyNotes.push(n);
  }
  const dur = Math.max(t1 - t0, CONFIG.minDurationSec);
  const knLen = keyNotes.length;
  const keyNotesTimes = new Float64Array(knLen);

  // Group key notes into bitmasked onsets (within 2ms), avoiding Set allocations
  const keyOnsets = [];
  for (let i = 0; i < knLen; i++) {
    const n = keyNotes[i];
    keyNotesTimes[i] = n.time;
    const bit = 1 << (n.lane - 1);
    const last = keyOnsets[keyOnsets.length - 1];
    if (last && Math.abs(n.time - last.time) < CONFIG.chordGroupEpsilonSec) {
      if ((last.mask & bit) === 0) {
        last.mask |= bit;
        last.size++;
      }
    } else {
      keyOnsets.push({ time: n.time, bpm: n.bpm, mask: bit, size: 1 });
    }
  }

  const totalFocus = calcTotalFocus(parsed);

  // 1. NOTES (物量): average NPS scaled against major chart pool distribution
  const rawNotes = notes.length / dur;

  // 2. PEAK (瞬間密度): lower TOTAL shifts weight from sustained 4s/8s density toward 1s/2s peak
  const peakW = new Float64Array(notes.length);
  for (let i = 0; i < notes.length; i++) {
    peakW[i] = calcPosRamp(notes[i].time, t0, dur);
  }
  const pk1 = calcWindowPeak(notes, 1.0, peakW);
  const pk2 = calcWindowPeak(notes, 2.0, peakW);
  const pk4 = calcWindowPeak(notes, 4.0, peakW);
  const pk8 = calcWindowPeak(notes, 8.0, peakW);
  const pkSust = CONFIG.peakSustWeight4s * pk4 + CONFIG.peakSustWeight8s * pk8;
  const pkTight = CONFIG.peakTightWeight1s * pk1 + CONFIG.peakTightWeight2s * pk2;
  const pkAlpha = CONFIG.peakLocalAlphaMin + CONFIG.peakLocalAlphaSpan * totalFocus;
  const rawPeak = (1 - pkAlpha) * pkSust + pkAlpha * pkTight;

  // 3. CHORD (同時押し): rate-saturated heavy-chord model with monotonic 2-step blend & fast-gap load
  let cL = 0;
  let cR = 0;
  let winKEffSum = 0;
  let winOnsCnt = 0;
  let winHeavyKEffSum = 0;
  let winHeavyCnt = 0;
  let chordSum = 0;
  const chordEv = [];
  const fastSpan = CONFIG.chordFastMaxDtSec - CONFIG.chordFastFullDtSec;
  for (let i = 0; i < keyOnsets.length; i++) {
    const ti = keyOnsets[i].time;
    while (cR < keyOnsets.length && keyOnsets[cR].time <= ti + CONFIG.chordLocalWindowHalfSec) {
      const sz = keyOnsets[cR].size;
      const ke = effChordKeys(sz);
      winKEffSum += ke;
      winOnsCnt++;
      if (sz >= 4) {
        winHeavyKEffSum += ke;
        winHeavyCnt++;
      }
      cR++;
    }
    while (cL < cR && keyOnsets[cL].time < ti - CONFIG.chordLocalWindowHalfSec) {
      const sz = keyOnsets[cL].size;
      const ke = effChordKeys(sz);
      winKEffSum -= ke;
      winOnsCnt--;
      if (sz >= 4) {
        winHeavyKEffSum -= ke;
        winHeavyCnt--;
      }
      cL++;
    }
    const k = keyOnsets[i].size;
    if (k >= 2) {
      const keff = effChordKeys(k);
      const dtP1 = i > 0 ? ti - keyOnsets[i - 1].time : 1.0;
      const kP1 =
        i > 0 && dtP1 <= CONFIG.chordAdjMaxGapSec
          ? effChordKeys(keyOnsets[i - 1].size)
          : 1;
      const dtP2 = i > 1 ? ti - keyOnsets[i - 2].time : 1.0;
      const kP2 =
        i > 1 && dtP2 <= CONFIG.chordAdjMaxGapSec
          ? Math.max(kP1, effChordKeys(keyOnsets[i - 2].size))
          : kP1;

      const dtN1 = i + 1 < keyOnsets.length ? keyOnsets[i + 1].time - ti : 1.0;
      const kN1 =
        i + 1 < keyOnsets.length && dtN1 <= CONFIG.chordAdjMaxGapSec
          ? effChordKeys(keyOnsets[i + 1].size)
          : 1;
      const dtN2 = i + 2 < keyOnsets.length ? keyOnsets[i + 2].time - ti : 1.0;
      const kN2 =
        i + 2 < keyOnsets.length && dtN2 <= CONFIG.chordAdjMaxGapSec
          ? Math.max(kN1, effChordKeys(keyOnsets[i + 2].size))
          : kN1;

      const betaP =
        k >= 5
          ? 1.0
          : k === 4
            ? kP2 >= 5
              ? CONFIG.chordStep2Blend4Heavy
              : CONFIG.chordStep2Blend4
            : 0.0;
      const betaN =
        k >= 5
          ? 1.0
          : k === 4
            ? kN2 >= 5
              ? CONFIG.chordStep2Blend4Heavy
              : CONFIG.chordStep2Blend4
            : 0.0;
      const kPrev = (1 - betaP) * kP1 + betaP * kP2;
      const kNext = (1 - betaN) * kN1 + betaN * kN2;
      const kAdj = 0.5 * (kPrev + kNext);

      const adjW = k >= 5 ? CONFIG.chordAdjWeightHeavy : CONFIG.chordAdjWeight;
      const kSust = Math.pow(keff, 1 - adjW) * Math.pow(kAdj, adjW);

      const span = Math.max(
        1.0,
        Math.min(ti + CONFIG.chordLocalWindowHalfSec, t0 + dur) -
          Math.max(ti - CONFIG.chordLocalWindowHalfSec, t0)
      );
      const useHeavyWin = k >= 5 || (k === 4 && (kP2 >= 5 || kN2 >= 5));
      const cnt = useHeavyWin ? winHeavyCnt : winOnsCnt;
      const ksum = useHeavyWin ? winHeavyKEffSum : winKEffSum;
      const locRate = cnt / span;
      const locAvgK = cnt > 0 ? ksum / cnt : keff;
      const effRate = Math.min(locRate, CONFIG.chordRateCapHz);
      const rateNorm = locRate > 0 ? effRate / locRate : 1.0;

      let fastBonus = 1.0;
      if (k >= 4 && kAdj >= CONFIG.chordFastMinAdj) {
        let sideLoad = 0;
        if (i > 0 && dtP1 <= CONFIG.chordFastMaxDtSec) {
          const ramp = Math.min(
            1.0,
            Math.max(CONFIG.chordFastFloor, (CONFIG.chordFastMaxDtSec - dtP1) / fastSpan)
          );
          sideLoad += 0.5 * ramp * CONFIG.chordFastAdjLoads[Math.min(keyOnsets[i - 1].size, 5)];
        }
        if (i + 1 < keyOnsets.length && dtN1 <= CONFIG.chordFastMaxDtSec) {
          const ramp = Math.min(
            1.0,
            Math.max(CONFIG.chordFastFloor, (CONFIG.chordFastMaxDtSec - dtN1) / fastSpan)
          );
          sideLoad += 0.5 * ramp * CONFIG.chordFastAdjLoads[Math.min(keyOnsets[i + 1].size, 5)];
        }
        const b =
          k >= 7
            ? CONFIG.chordFastBonus7
            : k === 6
              ? CONFIG.chordFastBonus6
              : k === 5
                ? CONFIG.chordFastBonus5
                : CONFIG.chordFastBonus4;
        fastBonus = 1.0 + b * sideLoad;
      }

      const w =
        evalChordSizeWeight(kSust) *
        Math.pow(Math.max(locAvgK, 1.0), CONFIG.chordAvgKPower) *
        rateNorm *
        fastBonus;
      chordSum += w;
      chordEv.push({ time: ti, w: w * calcPosRamp(ti, t0, dur) });
    }
  }
  const chAvg = chordSum / dur;
  const ch10 =
    calcWindowPeak(chordEv, CONFIG.chordPeakLongWindowSec) *
    CONFIG.chordPeakLongScale;
  const ch4 =
    calcWindowPeak(chordEv, CONFIG.chordPeakMidWindowSec) *
    CONFIG.chordPeakMidScale;
  const ch2 =
    calcWindowPeak(chordEv, CONFIG.chordPeakShortWindowSec) *
    CONFIG.chordPeakShortScale;
  const chSust =
    CONFIG.chordSustAvgWeight * chAvg + CONFIG.chordSustLongWeight * ch10;
  const chTight =
    CONFIG.chordTightLongWeight * ch10 +
    CONFIG.chordTightMidWeight * ch4 +
    CONFIG.chordTightShortWeight * ch2;
  const chAlpha = CONFIG.chordLocalAlphaMin + CONFIG.chordLocalAlphaSpan * totalFocus;
  const rawChord =
    (1 - chAlpha) * chSust +
    chAlpha * Math.max(chSust, chTight * CONFIG.chordTightPullMult);

  // 4. LN (長押し): key LNs only (BSS goes to scratch)
  const keyLns = keyNotes.filter((n) => n.isLn);
  let wHeld = 0;
  let lnDurSum = 0;
  for (const ln of keyLns) {
    lnDurSum += Math.max(0, ln.endTime - ln.time);
  }
  if (keyLns.length > 0) {
    const eps = CONFIG.lnHeldGapEpsilonSec;
    const activeLns = [];
    let lnCursor = 0;
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      const nt = n.time;
      const startLimit = nt - eps;
      const endLimit = nt + eps;
      while (lnCursor < keyLns.length && keyLns[lnCursor].time < startLimit) {
        const ln = keyLns[lnCursor++];
        if (ln.endTime > endLimit) activeLns.push(ln);
      }
      let writeIdx = 0;
      let held = 0;
      for (let j = 0; j < activeLns.length; j++) {
        const ln = activeLns[j];
        if (ln.endTime > endLimit) {
          activeLns[writeIdx++] = ln;
          if (ln !== n) held++;
        }
      }
      activeLns.length = writeIdx;
      wHeld += held;
    }
  }
  const rawLn =
    CONFIG.lnWeightHeld * (wHeld / dur) +
    CONFIG.lnWeightCount * (keyLns.length / dur) +
    CONFIG.lnWeightDur * (lnDurSum / dur);

  // 5. SCRATCH (皿)
  let scrSum = 0;
  let kIdx = 0;
  for (let i = 0; i < scrNotes.length; i++) {
    const st = scrNotes[i].time;
    while (
      kIdx < keyNotes.length &&
      keyNotes[kIdx].time < st - CONFIG.scratchNearKeyWindowSec
    ) {
      kIdx++;
    }
    let nearKeys = 0;
    for (
      let j = kIdx;
      j < keyNotes.length && keyNotes[j].time <= st + CONFIG.scratchNearKeyWindowSec;
      j++
    ) {
      nearKeys++;
    }
    let w = CONFIG.scratchBaseWeight + CONFIG.scratchNearKeyWeight * nearKeys;
    if (i > 0) {
      const g = st - scrNotes[i - 1].time;
      if (g > 0.005 && g <= CONFIG.scratchChainMaxGapSec) {
        w +=
          CONFIG.scratchChainCoeff *
          (CONFIG.scratchChainMaxGapSec / Math.max(g, CONFIG.scratchChainMinGapSec)) *
          (1.0 + CONFIG.scratchChainKeyBonus * nearKeys);
      }
    }
    if (scrNotes[i].isLn) {
      const bDur = Math.max(0, scrNotes[i].endTime - st);
      let keysInBss = 0;
      for (
        let j = kIdx;
        j < keyNotes.length && keyNotes[j].time <= scrNotes[i].endTime + 0.02;
        j++
      ) {
        if (keyNotes[j].time >= st - 0.02) keysInBss++;
      }
      w +=
        CONFIG.scratchBssBaseWeight +
        CONFIG.scratchBssDurWeight * bDur +
        CONFIG.scratchBssKeyWeight * keysInBss;
    }
    scrSum += w;
  }
  const rawScratch = scrSum / dur;

  // 6. GIMMICK (ギミック): visual scroll-position trajectory S(t) model.
  // Evaluates apparent BPM over [t - W, t] strictly before each note arrival so boundary notes
  // match pre-change speed and smooth-scroll warp emulations (high BPM + micro-STOP) do not inflate.
  const eps = CONFIG.gimmickBoundaryEpsSec;
  const speedEvents = [];
  for (const bc of parsed.bpmChanges) {
    speedEvents.push({ time: bc.time, order: 0, kind: 0, to: bc.to });
  }
  for (const sc of parsed.scrollEvents) {
    speedEvents.push({ time: sc.time, order: 1, kind: 1, to: sc.to });
  }
  for (const st of parsed.stopEvents) {
    speedEvents.push({ time: st.time, order: 2, kind: 2, dur: st.dur });
  }
  speedEvents.sort((a, b) => a.time - b.time || a.order - b.order);

  const noteVisEff = new Float64Array(nNotes);
  const noteNeg = new Uint8Array(nNotes);

  if (speedEvents.length === 0) {
    noteVisEff.fill(Math.max(CONFIG.gimmickMinEffSpeed, parsed.baseBpm));
  } else {
    const tlT = [0];
    const tlS = [0];
    let curT = 0;
    let curS = 0;
    let curBpm = parsed.baseBpm;
    let curScr = 1.0;

    for (let i = 0; i < speedEvents.length; i++) {
      const ev = speedEvents[i];
      if (ev.time > curT) {
        curS += (ev.time - curT) * (curBpm / 60.0) * curScr;
        curT = ev.time;
        tlT.push(curT);
        tlS.push(curS);
      }
      if (ev.kind === 0) curBpm = ev.to;
      else if (ev.kind === 1) curScr = ev.to;
      else {
        curT += ev.dur;
        tlT.push(curT);
        tlS.push(curS);
      }
    }
    const endT = Math.max(curT, t1 + 1.0);
    if (endT > curT) {
      curS += (endT - curT) * (curBpm / 60.0) * curScr;
      tlT.push(endT);
      tlS.push(curS);
    }

    const tlLen = tlT.length;
    let ptrA = 0;
    let ptrB = 0;
    const evalSMonotonic = (t, isEnd) => {
      if (t <= 0) return 0;
      let ptr = isEnd ? ptrB : ptrA;
      while (ptr + 1 < tlLen && tlT[ptr + 1] <= t) ptr++;
      if (isEnd) ptrB = ptr;
      else ptrA = ptr;
      if (ptr >= tlLen - 1) return tlS[tlLen - 1];
      const tA = tlT[ptr];
      const tB = tlT[ptr + 1];
      if (tB <= tA) return tlS[ptr + 1];
      return tlS[ptr] + (tlS[ptr + 1] - tlS[ptr]) * ((t - tA) / (tB - tA));
    };

    const visWin = CONFIG.gimmickVisualWindowSec;
    for (let i = 0; i < nNotes; i++) {
      const nt = notes[i].time;
      const ta = Math.max(0, nt - visWin);
      const dt = nt - ta;
      if (dt > eps) {
        const ds = evalSMonotonic(nt, true) - evalSMonotonic(ta, false);
        const signedBpm = (ds / dt) * 60.0;
        if (signedBpm < -eps) noteNeg[i] = 1;
        noteVisEff[i] = Math.max(CONFIG.gimmickMinEffSpeed, Math.abs(signedBpm));
      } else {
        noteVisEff[i] = Math.max(CONFIG.gimmickMinEffSpeed, parsed.baseBpm);
      }
    }
  }

  const effBuckets = {};
  for (let i = 0; i < nNotes; i++) {
    const key = Math.round(noteVisEff[i]);
    effBuckets[key] = (effBuckets[key] || 0) + 1;
  }
  let mainEff = parsed.baseBpm;
  let maxCnt = -1;
  for (const [b, c] of Object.entries(effBuckets)) {
    if (c > maxCnt) {
      maxCnt = c;
      mainEff = parseFloat(b);
    }
  }

  const maxLogDev = CONFIG.gimmickMaxLogDev;
  let gimDev = 0;
  let minLogRel = 0;
  let maxLogRel = 0;
  const bandCounts = {};
  let densL = 0;
  let densR = 0;
  for (let i = 0; i < nNotes; i++) {
    const logRel = Math.max(-maxLogDev, Math.min(maxLogDev, Math.log2(noteVisEff[i] / mainEff)));
    if (logRel < minLogRel) minLogRel = logRel;
    if (logRel > maxLogRel) maxLogRel = logRel;
    const qBand = Math.round(logRel * CONFIG.gimmickBandQuantizeScale);
    bandCounts[qBand] = (bandCounts[qBand] || 0) + 1;
    const d = Math.abs(logRel);
    if (d > CONFIG.gimmickDeviationThresholdLog2 || noteNeg[i]) {
      const nt = notesTimes[i];
      const ta = nt - 1.0;
      const tb = nt + 1.0;
      while (densL < nNotes && notesTimes[densL] < ta) densL++;
      if (densR < densL) densR = densL;
      while (densR < nNotes && notesTimes[densR] <= tb) densR++;
      const localDens = (densR - densL) / 2.0;
      const negBonus = noteNeg[i] ? CONFIG.gimmickNegScrollBonus : 0;
      const devTerm =
        d > CONFIG.gimmickDeviationThresholdLog2 ? Math.pow(d, CONFIG.gimmickDevPower) : 0;
      gimDev +=
        (devTerm + negBonus) *
        (CONFIG.gimmickDevDensBase + CONFIG.gimmickDevDensCoeff * localDens);
    }
  }

  let activeBands = 0;
  for (const c of Object.values(bandCounts)) {
    if (c >= CONFIG.gimmickMinBandNotes) activeBands++;
  }
  if (activeBands < 1) activeBands = 1;

  let gimChg = 0;
  let prevVisEff = noteVisEff[0];
  let prevVisNeg = noteNeg[0];
  let prevOnsetT = notes[0].time;
  for (let i = 1; i < nNotes; i++) {
    const nt = notes[i].time;
    if (nt - prevOnsetT <= 0.005) continue;
    const eff = noteVisEff[i];
    const neg = noteNeg[i];
    const d = neg !== prevVisNeg ? 2.0 : Math.min(maxLogDev, Math.abs(Math.log2(eff / prevVisEff)));
    if (d > CONFIG.gimmickChangeMinLog2) {
      const postDens =
        countInRangeTimes(notesTimes, nt - eps, nt + CONFIG.gimmickChangeWindowSec) /
        CONFIG.gimmickChangeWindowSec;
      gimChg += Math.pow(d, CONFIG.gimmickChangePower) * postDens * CONFIG.gimmickChangeCoeff;
      prevVisEff = eff;
      prevVisNeg = neg;
    } else if (Math.abs(Math.log2(eff / prevVisEff)) < 0.02) {
      prevVisEff = eff;
      prevVisNeg = neg;
    }
    prevOnsetT = nt;
  }

  let gimStop = 0;
  const maxStopBpm = Math.max(mainEff, 300) * CONFIG.gimmickStopMaxBpmMult;
  for (const st of parsed.stopEvents) {
    if (st.dur < CONFIG.gimmickStopMinDurSec) continue;
    if (st.bpm > maxStopBpm) continue;
    const postStopNotes = countInRangeTimes(
      notesTimes,
      st.time + eps,
      st.time + st.dur + CONFIG.gimmickStopPostWindowSec
    );
    if (postStopNotes === 0) continue;
    const preStopNotes = countInRangeTimes(
      notesTimes,
      st.time - CONFIG.gimmickStopPreWindowSec,
      st.time + eps
    );
    if (preStopNotes === 0) continue;
    const postStopDens = postStopNotes / CONFIG.gimmickStopPostWindowSec;
    const durW = Math.min(Math.sqrt(st.dur), CONFIG.gimmickStopMaxSqrtDur);
    gimStop += durW * postStopDens * CONFIG.gimmickStopCoeff;
  }

  let gimMine = 0;
  for (const mn of parsed.mines) {
    const localNotes = countInRangeTimes(
      notesTimes,
      mn.time - CONFIG.gimmickMineWindowSec,
      mn.time + CONFIG.gimmickMineWindowSec
    );
    gimMine += CONFIG.gimmickMineBase + CONFIG.gimmickMineNearKeyCoeff * localNotes;
  }

  // High-frequency barline gimmick (consecutive short measures < 0.5 with BPM-aware interval < 0.25s while notes are present)
  let gimBarline = 0;
  const barlines = parsed.barlines;
  if (barlines && barlines.length >= 2) {
    const maxLen = CONFIG.gimmickBarlineMaxLen;
    const refDt = CONFIG.gimmickBarlineRefDtSec;
    const minDtCap = CONFIG.gimmickBarlineMinDtCapSec;
    const maxGap = CONFIG.gimmickBarlineMaxGapSec;
    const blWin = CONFIG.gimmickBarlineWindowSec;
    const maxFreq = CONFIG.gimmickBarlineMaxFreqFactor;
    const bpmCap = Math.max(mainEff, parsed.baseBpm, 60) * CONFIG.gimmickBarlineBpmCapMult;
    const fastBls = [];
    for (let i = 0; i < barlines.length; i++) {
      const bl = barlines[i];
      if (!bl || bl.len <= 0 || bl.len >= maxLen) continue;
      const effBpm = Math.min(Math.max(bl.bpm || parsed.baseBpm || 120, 1), bpmCap);
      const dt = bl.len * (240.0 / effBpm);
      if (dt < refDt) {
        fastBls.push({ time: bl.time, dt });
      }
    }
    for (let i = 0; i < fastBls.length; i++) {
      const bl = fastBls[i];
      // Require at least one adjacent fast barline within maxGap (ignore isolated beat-alignment measures)
      const prevClose = i > 0 && bl.time - fastBls[i - 1].time <= maxGap && bl.time - fastBls[i - 1].time > 0.002;
      const nextClose = i + 1 < fastBls.length && fastBls[i + 1].time - bl.time <= maxGap && fastBls[i + 1].time - bl.time > 0.002;
      if (!prevClose && !nextClose) continue;
      const localNotes = countInRangeTimes(notesTimes, bl.time - blWin, bl.time + blWin);
      if (localNotes === 0) continue;
      const localDens = localNotes / (blWin * 2.0);
      const freqFactor = Math.min(maxFreq, refDt / Math.max(bl.dt, minDtCap) - 1.0);
      if (freqFactor > 0) {
        gimBarline += bl.dt * freqFactor * localDens * CONFIG.gimmickBarlineCoeff;
      }
    }
  }

  const bandMult = 1.0 + CONFIG.gimmickBandMultStep * Math.max(0, activeBands - 2);
  const bpmRangeLog = maxLogRel - minLogRel;
  const rangeBonus =
    bpmRangeLog > CONFIG.gimmickRangeLogThreshold && gimDev > 0
      ? Math.pow(bpmRangeLog - CONFIG.gimmickRangeLogThreshold, CONFIG.gimmickRangePower) *
        CONFIG.gimmickRangeCoeff
      : 0;
  const rawGimmick =
    ((gimDev + gimChg + rangeBonus) * bandMult + gimStop + gimMine + gimBarline) / dur;

  // 7. JACK (縦連): pure sustained same-lane runs (>= 3 hits) with exponential speed pain
  let rawJack = 0;
  {
    const jackMaxGap = 1.0 / CONFIG.jackMinRate;
    const jackLaneTimes = [[], [], [], [], [], [], [], []];
    for (let i = 0; i < keyOnsets.length; i++) {
      const ot = keyOnsets[i].time;
      const m = keyOnsets[i].mask;
      for (let l = 1; l <= 7; l++) {
        if ((m & (1 << (l - 1))) !== 0) jackLaneTimes[l].push(ot);
      }
    }
    const byTimeBucket = new Map();
    for (let l = 1; l <= 7; l++) {
      const arr = jackLaneTimes[l];
      if (arr.length < 2) continue;
      let run = 1;
      let refG = 0;
      for (let i = 1; i < arr.length; i++) {
        const g = arr[i] - arr[i - 1];
        if (g > 0.005 && g <= jackMaxGap) {
          if (run === 1) {
            run = 2;
            refG = g;
          } else if (g <= refG * CONFIG.jackGapRatioMax && refG <= g * CONFIG.jackGapRatioMax) {
            run++;
            refG = refG * 0.6 + g * 0.4;
          } else {
            run = 2;
            refG = g;
          }
          const rate = Math.min(1.0 / Math.max(g, 0.045), CONFIG.jackMaxRate);
          if (rate > CONFIG.jackMinRate) {
            const dr = rate - CONFIG.jackMinRate;
            const spdW =
              CONFIG.jackSpdLinear * dr +
              CONFIG.jackSpdPowCoeff * Math.pow(dr, CONFIG.jackSpdPower);
            let runW = 0;
            if (run === 2) {
              if (rate >= CONFIG.jackRun2MinRate) {
                const u = Math.min(1.0, (rate - CONFIG.jackRun2MinRate) / CONFIG.jackRun2Span);
                runW = CONFIG.jackRun2Weight * u;
              }
            } else if (run === 3) {
              runW = CONFIG.jackRun3Weight;
            } else {
              const effRun = Math.min(run, CONFIG.jackRunCap);
              runW = CONFIG.jackRun4Base + CONFIG.jackRunLogCoeff * Math.log2(effRun - 2);
            }
            if (runW > 0) {
              const w = spdW * runW * calcPosRamp(arr[i], t0, dur);
              const bk = Math.round(arr[i] * 250);
              let entry = byTimeBucket.get(bk);
              if (!entry) {
                entry = { time: arr[i], sumW: 0, cnt: 0 };
                byTimeBucket.set(bk, entry);
              }
              entry.sumW += w;
              entry.cnt++;
            }
          }
        } else {
          run = 1;
          refG = 0;
        }
      }
    }
    if (byTimeBucket.size > 0) {
      const jEvents = Array.from(byTimeBucket.values())
        .sort((a, b) => a.time - b.time)
        .map((e) => ({
          time: e.time,
          w: e.cnt > 1 ? e.sumW * Math.pow(e.cnt, CONFIG.jackMultiLanePower - 1.0) : e.sumW,
        }));
      let totalW = 0;
      for (let i = 0; i < jEvents.length; i++) totalW += jEvents[i].w;
      const jAvg = totalW / Math.pow(dur, CONFIG.jackDurPower);
      const jPkLong =
        calcWindowPeak(jEvents, CONFIG.jackPeakWindowSec) * CONFIG.jackPeakScale;
      const jPkShort =
        calcWindowPeak(jEvents, CONFIG.jackShortPeakWindowSec) * CONFIG.jackShortPeakScale;
      const jSust = CONFIG.jackSustAvgWeight * jAvg + CONFIG.jackSustLongWeight * jPkLong;
      const jTight = CONFIG.jackTightLongWeight * jPkLong + CONFIG.jackTightShortWeight * jPkShort;
      const jAlpha = CONFIG.jackLocalAlphaMin + CONFIG.jackLocalAlphaSpan * totalFocus;
      rawJack =
        (1 - jAlpha) * jSust + jAlpha * Math.max(jSust, jTight * CONFIG.jackTightPullMult);
    }
  }

  // 8. DELAY (ディレイ): lower TOTAL pulls score from sustained density toward 8s/3s bottleneck
  const delTrans = [];
  for (let i = 1; i < keyOnsets.length; i++) {
    const g = keyOnsets[i].time - keyOnsets[i - 1].time;
    let eligible = false;
    if (g > 0.005 && g < CONFIG.delayG0Sec) {
      if ((keyOnsets[i].mask & ~keyOnsets[i - 1].mask) !== 0) {
        eligible = true;
      }
    }
    if (eligible) {
      const r = CONFIG.delayG0Sec / Math.max(g, CONFIG.delayMinGapSec);
      delTrans.push({ time: keyOnsets[i].time, val: r * r - 1.0 });
    } else {
      delTrans.push(null);
    }
  }
  const delEvents = [];
  let delSum = 0;
  let sStart = -1;
  const flushDel = (end) => {
    if (sStart < 0) return;
    const len = end - sStart;
    const weights = CONFIG.delayStreakWeights;
    const sFac = len < weights.length ? weights[len] : weights[weights.length - 1];
    for (let k = sStart; k < end; k++) {
      const w = delTrans[k].val * sFac;
      delSum += w;
      delEvents.push({
        time: delTrans[k].time,
        w: w * calcPosRamp(delTrans[k].time, t0, dur),
      });
    }
    sStart = -1;
  };
  for (let i = 0; i < delTrans.length; i++) {
    if (delTrans[i] !== null) {
      if (sStart < 0) sStart = i;
    } else {
      flushDel(i);
    }
  }
  flushDel(delTrans.length);
  let rawDelay = 0;
  if (delEvents.length > 0) {
    const dAvg = delSum / dur;
    const dPkLong =
      calcWindowPeak(delEvents, CONFIG.delayPeakLongWindowSec) * CONFIG.delayPeakLongScale;
    const dPkMid =
      calcWindowPeak(delEvents, CONFIG.delayPeakMidWindowSec) * CONFIG.delayPeakMidScale;
    const dPkShort =
      calcWindowPeak(delEvents, CONFIG.delayPeakShortWindowSec) * CONFIG.delayPeakShortScale;
    const dSust = CONFIG.delaySustAvgWeight * dAvg + CONFIG.delaySustLongWeight * dPkLong;
    const dTight = CONFIG.delayTightMidWeight * dPkMid + CONFIG.delayTightShortWeight * dPkShort;
    const dAlpha = CONFIG.delayLocalAlphaMin + CONFIG.delayLocalAlphaSpan * totalFocus;
    rawDelay =
      (1 - dAlpha) * dSust + dAlpha * Math.max(dSust, dTight * CONFIG.delayTightPullMult);
  }

  // 9. AXIS (軸): equal-interval axis with light 2/3-hit credit, smooth run ramp, 16th-jack reset, and ~2-bar log cap
  let rawAxis = 0;
  const nOnsets = keyOnsets.length;
  if (keyNotes.length >= 2 && nOnsets >= 2) {
    const onsetMasks = new Uint8Array(nOnsets);
    const onsetCounts = new Uint8Array(nOnsets);
    const onsetAlt2 = new Uint8Array(nOnsets);
    const laneOnsets = [[], [], [], [], [], [], [], []]; // 1..7

    for (let oi = 0; oi < nOnsets; oi++) {
      const mask = keyOnsets[oi].mask;
      const cnt = keyOnsets[oi].size;
      for (let l = 1; l <= 7; l++) {
        if ((mask & (1 << (l - 1))) !== 0) laneOnsets[l].push(oi);
      }
      onsetMasks[oi] = mask;
      onsetCounts[oi] = cnt;
      if (oi >= 2 && cnt >= 2 && mask === onsetMasks[oi - 2]) {
        const prevAlso =
          oi >= 3 && onsetCounts[oi - 1] >= 2 && onsetMasks[oi - 1] === onsetMasks[oi - 3];
        onsetAlt2[oi] = prevAlso ? 2 : 1;
      }
    }

    const onsetAxisSum = new Float64Array(nOnsets);
    const onsetAxisCnt = new Uint8Array(nOnsets);
    const twoBar = 2 * CONFIG.axisBarWindowHalfSec;

    for (let l = 1; l <= 7; l++) {
      const arr = laneOnsets[l];
      if (arr.length < 2) continue;
      let lastAnchorIdx = 0;
      let run = 1;
      let refG = 0;
      let runStartTime = keyOnsets[arr[0]].time;
      let mL = 0;
      let mR = 0;
      let bL = 0;
      let bR = 0;
      for (let i = 1; i < arr.length; i++) {
        const curOi = arr[i];
        const prevOi = arr[lastAnchorIdx];
        const tCur = keyOnsets[curOi].time;
        const tPrev = keyOnsets[prevOi].time;
        const g = tCur - tPrev;
        if (g < CONFIG.axisMinGapSec) {
          // 16th-jack on the same lane breaks an 8th-axis run
          lastAnchorIdx = i;
          run = 1;
          refG = 0;
          continue;
        }
        if (g <= CONFIG.axisMaxGapSec) {
          if (run === 1) {
            refG = g;
            run = 2;
            runStartTime = tPrev;
          } else if (Math.abs(g - refG) <= refG * CONFIG.axisPeriodTolRatio) {
            refG = refG * 0.7 + g * 0.3;
            run++;
          } else {
            refG = g;
            run = 2;
            runStartTime = tPrev;
          }
          lastAnchorIdx = i;

          let runW;
          if (run < CONFIG.axisRunWeights.length) {
            runW = CONFIG.axisRunWeights[run];
          } else {
            const runDur = Math.min(Math.max(0, tCur - runStartTime), CONFIG.axisRunCapSec);
            runW = CONFIG.axisRun6Base + CONFIG.axisRun6LogCoeff * Math.log2(1 + runDur);
          }
          if (runW <= 0) {
            continue;
          }

          const btA = tPrev + CONFIG.axisBetweenMarginSec;
          const btB = tCur - CONFIG.axisBetweenMarginSec;
          while (mL < knLen && keyNotesTimes[mL] < btA) mL++;
          if (mR < mL) mR = mL;
          while (mR < knLen && keyNotesTimes[mR] <= btB) mR++;
          const between = mR - mL;

          const barA = tCur - CONFIG.axisBarWindowHalfSec;
          const barB = tCur + CONFIG.axisBarWindowHalfSec;
          while (bL < knLen && keyNotesTimes[bL] < barA) bL++;
          if (bR < bL) bR = bL;
          while (bR < knLen && keyNotesTimes[bR] <= barB) bR++;
          const barNps = (bR - bL) / twoBar;

          const rate = 1.0 / g;
          const spdW = Math.pow(
            Math.max(0, rate - CONFIG.axisRateOffset),
            CONFIG.axisRatePower
          );
          const interleaveW =
            between > 0
              ? 1.0 + CONFIG.axisInterleaveBonus * Math.min(between, CONFIG.axisInterleaveMax)
              : CONFIG.axisInterleaveZero;
          const loadW =
            CONFIG.axisLoadBase +
            CONFIG.axisLoadCoeff * Math.pow(barNps, CONFIG.axisLoadPower);

          const gapW =
            g < CONFIG.axisFastFullGapSec
              ? (g - CONFIG.axisMinGapSec) /
                (CONFIG.axisFastFullGapSec - CONFIG.axisMinGapSec)
              : 1.0;

          let w = spdW * runW * interleaveW * loadW * gapW * calcPosRamp(tCur, t0, dur);
          if (onsetAlt2[curOi] === 2) w *= CONFIG.axisAlt2Mult;
          else if (onsetAlt2[curOi] === 1) w *= CONFIG.axisAlt1Mult;

          onsetAxisSum[curOi] += w;
          onsetAxisCnt[curOi]++;
        } else {
          lastAnchorIdx = i;
          run = 1;
          refG = 0;
        }
      }
    }

    const axisEvents = [];
    let axisSum = 0;
    for (let oi = 0; oi < nOnsets; oi++) {
      const k = onsetAxisCnt[oi];
      if (k === 0) continue;
      let w = onsetAxisSum[oi];
      if (k > 1) {
        w *= Math.pow(k, CONFIG.axisMultiLanePower - 1.0);
      }
      axisSum += w;
      axisEvents.push({ time: keyOnsets[oi].time, w });
    }

    if (axisEvents.length > 0) {
      const aAvg = axisSum / dur;
      const aPkLong =
        calcWindowPeak(axisEvents, CONFIG.axisPeakLongWindowSec) * CONFIG.axisPeakLongScale;
      const aPkShort =
        calcWindowPeak(axisEvents, CONFIG.axisPeakShortWindowSec) * CONFIG.axisPeakShortScale;
      const aSust = CONFIG.axisSustAvgWeight * aAvg + CONFIG.axisSustLongWeight * aPkLong;
      const aTight =
        CONFIG.axisTightLongWeight * aPkLong + CONFIG.axisTightShortWeight * aPkShort;
      const aAlpha = CONFIG.axisLocalAlphaMin + CONFIG.axisLocalAlphaSpan * totalFocus;
      rawAxis =
        (1 - aAlpha) * aSust + aAlpha * Math.max(aSust, aTight * CONFIG.axisTightPullMult);
    }
  }

  // 10. GACHI (ガチ押し): 16th/fast-8th repeated-lane composite chord jacks (arm-gachi + finger-gachi)
  let rawGachi = 0;
  {
    const gachiMaxGap = 1.0 / CONFIG.gachiMinRate;
    const gEvents = [];
    let gScrL = 0;
    let gScrR = 0;
    const countNearScratchGachi = (t) => {
      const lo = t - CONFIG.gachiScratchWindowSec;
      const hi = t + CONFIG.gachiScratchWindowSec;
      while (gScrR < scrNotes.length && scrNotes[gScrR].time <= hi) gScrR++;
      while (gScrL < gScrR && scrNotes[gScrL].time < lo) gScrL++;
      return gScrR - gScrL;
    };
    const gachiSpeedWeight = (g) => {
      const rate = Math.min(1.0 / Math.max(g, 0.045), CONFIG.gachiMaxRate);
      if (rate <= CONFIG.gachiMinRate) return 0;
      const dr = rate - CONFIG.gachiMinRate;
      const armLog =
        CONFIG.gachiArmLogGain > 0
          ? CONFIG.gachiArmLogGain * Math.log(1 + CONFIG.gachiArmLogSteep * dr)
          : 0;
      const armW =
        armLog +
        CONFIG.gachiArmSlope *
          Math.pow(Math.min(dr, CONFIG.gachiArmCapDr), CONFIG.gachiArmPower);
      let fingerW = 0;
      if (rate > CONFIG.gachiFingerMinRate) {
        const u = Math.min(1.0, (rate - CONFIG.gachiFingerMinRate) / CONFIG.gachiFingerSpan);
        fingerW = CONFIG.gachiFingerMaxBonus * Math.pow(u, 1.2);
      }
      return armW + fingerW;
    };

    const gLaneRun = [0, 0, 0, 0, 0, 0, 0, 0];
    let noRepStreak = 0;
    for (let i = 0; i < keyOnsets.length; i++) {
      const ti = keyOnsets[i].time;
      const g = i > 0 ? ti - keyOnsets[i - 1].time : 999;
      const curMask = keyOnsets[i].mask;
      const prevMask = i > 0 ? keyOnsets[i - 1].mask : 0;
      const chordK = keyOnsets[i].size;
      const prevChordK = i > 0 ? keyOnsets[i - 1].size : 0;
      const maxK = Math.max(chordK, prevChordK);
      const minK = Math.min(chordK, prevChordK);
      const effK = 0.5 * (chordK + prevChordK);

      const hasGap = i > 0 && g > 0.005 && g < gachiMaxGap;
      const repeatMask = hasGap ? curMask & prevMask : 0;
      const repeatHits = POPCOUNT_128[repeatMask];

      const isComposite = maxK >= 2;
      const isStrongChord = (maxK >= 3 && minK >= 2) || (repeatHits >= 2 && minK >= 2);
      const sw = hasGap && isComposite ? gachiSpeedWeight(g) : 0;

      let hits = 0;
      let sumW2 = 0;
      let sumW3 = 0;
      for (let l = 1; l <= 7; l++) {
        const bit = 1 << (l - 1);
        if ((curMask & bit) !== 0) {
          if ((repeatMask & bit) !== 0) {
            gLaneRun[l] = (gLaneRun[l] || 1) + 1;
            if (sw > 0) {
              if (gLaneRun[l] === 2) {
                const twoW = isStrongChord
                  ? CONFIG.gachiTwoStrongBase +
                    CONFIG.gachiTwoKeyBonus * Math.max(0, Math.min(maxK - 3, 4))
                  : CONFIG.gachiTwoLightBase;
                sumW2 += sw * twoW;
              } else {
                sumW3 +=
                  sw *
                  CONFIG.gachiMultiHitBase *
                  Math.pow(gLaneRun[l] - 2, CONFIG.gachiMultiHitPower);
              }
              hits++;
            }
          } else {
            gLaneRun[l] = 1;
          }
        } else {
          gLaneRun[l] = 0;
        }
      }

      // Non-repeat gachi: alternating multi-key chords (3-2 / 3-3+) in the gachi rate band
      let sumNoRep = 0;
      if (hasGap && repeatHits === 0 && minK >= 2 && maxK >= 3) {
        const rate = 1.0 / g;
        if (rate <= CONFIG.gachiNoRepMaxRate) {
          noRepStreak++;
          const rateAtten =
            rate <= CONFIG.gachiNoRepDecayStartRate
              ? 1.0
              : Math.max(
                  0,
                  (CONFIG.gachiNoRepMaxRate - rate) /
                    (CONFIG.gachiNoRepMaxRate - CONFIG.gachiNoRepDecayStartRate)
                );
          const streakMult = noRepStreak >= 2 ? 1.0 : CONFIG.gachiNoRepSingleMult;
          const sizeBonus = minK >= 3 ? CONFIG.gachiNoRepBoth3Bonus : 1.0;
          sumNoRep = sw * CONFIG.gachiNoRepBase * rateAtten * streakMult * sizeBonus;
        } else {
          noRepStreak = 0;
        }
      } else if (!(hasGap && repeatHits > 0 && minK >= 2 && maxK >= 3)) {
        noRepStreak = 0;
      }

      if (sumW2 > 0 || sumW3 > 0 || sumNoRep > 0) {
        const localBpm = Math.max(keyOnsets[i].bpm || parsed.baseBpm || 120, 60);
        const barSec = Math.max(
          CONFIG.gachiBarMinSec,
          Math.min(CONFIG.gachiBarMaxSec, 240 / localBpm)
        );
        const halfBar = barSec * 0.5;
        const inBar = countInRangeTimes(keyNotesTimes, ti - halfBar, ti + halfBar);
        const selfNotes = sumW3 > 0 ? chordK : prevChordK + chordK;
        const surroundNps = Math.max(0, inBar - selfNotes) / barSec;

        const compFactor =
          CONFIG.gachiCompBase +
          CONFIG.gachiCompLogCoeff * Math.log(1 + CONFIG.gachiCompLogScale * surroundNps);
        const kFactor = Math.pow(Math.max(0.5, effK - 1.0), CONFIG.gachiChordKeyPower);
        const uLoad = Math.max(
          0,
          Math.min(1, (surroundNps - CONFIG.gachiLoadMinNps) / CONFIG.gachiLoadSpanNps)
        );
        const load2 = CONFIG.gachiLoadFloor + (1 - CONFIG.gachiLoadFloor) * Math.pow(uLoad, 1.3);

        const mlBase = Math.pow(
          Math.min(Math.max(0, hits - 1), CONFIG.gachiMultiLaneMaxExtra),
          CONFIG.gachiMultiLanePower
        );
        const multiLane2 = 1.0 + CONFIG.gachiMultiLaneBonus2 * load2 * mlBase;
        const multiLane3 = 1.0 + CONFIG.gachiMultiLaneBonus3 * mlBase;

        const nearScr = countNearScratchGachi(ti);
        const scrMult = nearScr > 0 && effK >= 2.5 ? 1.0 + CONFIG.gachiScratchBonus : 1.0;

        // Attenuate wall-jacks (same or nearly-same chord mask repeated consecutively)
        const diffBits = hasGap ? POPCOUNT_128[curMask ^ prevMask] : 7;
        let wallMult = 1.0;
        if (hasGap && repeatHits >= 2) {
          if (diffBits === 0) {
            wallMult = CONFIG.gachiExactWallMult;
          } else if (diffBits === 1 && repeatHits >= 3) {
            wallMult = CONFIG.gachiNearWallMult;
          }
        }

        gEvents.push({
          time: ti,
          w:
            ((sumW2 * load2 * multiLane2 + sumW3 * multiLane3) * wallMult + sumNoRep * load2) *
            kFactor *
            compFactor *
            scrMult *
            calcPosRamp(ti, t0, dur),
        });
      }
    }

    if (gEvents.length > 0) {
      const satW = new Float64Array(gEvents.length);
      let left = 0;
      let right = 0;
      let locSum = 0;
      for (let i = 0; i < gEvents.length; i++) {
        const ti = gEvents[i].time;
        while (
          right < gEvents.length &&
          gEvents[right].time <= ti + CONFIG.gachiLocalWindowHalfSec
        ) {
          locSum += gEvents[right].w;
          right++;
        }
        while (left < right && gEvents[left].time < ti - CONFIG.gachiLocalWindowHalfSec) {
          locSum -= gEvents[left].w;
          left++;
        }
        const dLoc = Math.max(locSum, gEvents[i].w);
        const satScale =
          Math.log(1 + CONFIG.gachiLocalSatK * dLoc) / (CONFIG.gachiLocalSatK * dLoc);
        satW[i] = gEvents[i].w * satScale;
      }

      let totalSat = 0;
      for (let i = 0; i < satW.length; i++) totalSat += satW[i];
      const gAvg = totalSat / Math.pow(dur, CONFIG.gachiDurPower);
      const gPkLong =
        calcWindowPeak(gEvents, CONFIG.gachiPeakWindowSec, satW) * CONFIG.gachiPeakScale;
      const gPkShort =
        calcWindowPeak(gEvents, CONFIG.gachiShortPeakWindowSec, satW) * CONFIG.gachiShortPeakScale;
      const gSust = CONFIG.gachiSustAvgWeight * gAvg + CONFIG.gachiSustLongWeight * gPkLong;
      const gTight = CONFIG.gachiTightLongWeight * gPkLong + CONFIG.gachiTightShortWeight * gPkShort;
      const gAlpha = CONFIG.gachiLocalAlphaMin + CONFIG.gachiLocalAlphaSpan * totalFocus;
      rawGachi =
        (1 - gAlpha) * gSust + gAlpha * Math.max(gSust, gTight * CONFIG.gachiTightPullMult);
    }
  }

  return {
    duration: dur,
    noteCount: notes.length,
    notes: rawNotes,
    peak: rawPeak,
    chord: rawChord,
    ln: rawLn,
    scratch: rawScratch,
    gimmick: rawGimmick,
    jack: rawJack,
    delay: rawDelay,
    axis: rawAxis,
    gachi: rawGachi,
  };
}

function overflowLog(excess, a, span, range) {
  return (range * Math.log(1 + excess / a)) / Math.log(1 + span / a);
}

/**
 * Final score mapping on top of the calibration curve value: identity up to the benchmark (400),
 * heavily compressed log curve for 400..500. Pure jack uses a wider log overflow span.
 */
function applyOverflow(key, v) {
  const base = CONFIG.overflowBase;
  const range = CONFIG.overflowCeil - base;
  if (key === "jack" && v > base) {
    return (
      base + overflowLog(v - base, CONFIG.jackOverflowA, CONFIG.jackOverflowSpan, range)
    );
  }
  if (v > base) {
    return base + overflowLog(v - base, CONFIG.overflowA, CONFIG.overflowSpan, range);
  }
  return v;
}

/**
 * Compute calibrated 10-axis radar scores (rounded integers) and raw features.
 * @param {ReturnType<import('./parser').parseBms>} parsed
 */
function computeScoresFromRaw(raw) {
  const scores = {};
  for (const { key } of AXES) {
    const curved = applyCurve(raw[key], CONFIG.scale[key], raw);
    const val = Math.round(applyOverflow(key, curved));
    scores[key] = Math.max(0, Math.min(CONFIG.maxScore, val));
  }
  return scores;
}

function analyzeChart(parsed) {
  const raw = extractRawFeatures(parsed);
  const scores = computeScoresFromRaw(raw);
  return { raw, scores };
}

/**
 * Format an analyzed chart into a serialized CSV/Lua record object.
 */
function buildRecordFromAnalyzed(filePath, parsed, raw, scores) {
  return {
    md5: parsed.md5,
    sha256: parsed.sha256,
    title: parsed.fullTitle,
    level: parsed.playLevel,
    notes_count: String(raw.noteCount),
    duration_sec: raw.duration.toFixed(2),
    notes: String(scores.notes),
    peak: String(scores.peak),
    chord: String(scores.chord),
    ln: String(scores.ln),
    scratch: String(scores.scratch),
    gimmick: String(scores.gimmick),
    jack: String(scores.jack),
    delay: String(scores.delay),
    axis: String(scores.axis),
    gachi: String(scores.gachi),
    raw_notes: raw.notes.toFixed(4),
    raw_peak: raw.peak.toFixed(4),
    raw_chord: raw.chord.toFixed(4),
    raw_ln: raw.ln.toFixed(4),
    raw_scratch: raw.scratch.toFixed(4),
    raw_gimmick: raw.gimmick.toFixed(4),
    raw_jack: raw.jack.toFixed(4),
    raw_delay: raw.delay.toFixed(4),
    raw_axis: raw.axis.toFixed(4),
    raw_gachi: raw.gachi.toFixed(4),
    file_path: filePath,
  };
}

module.exports = {
  AXES,
  CONFIG,
  extractRawFeatures,
  computeScoresFromRaw,
  analyzeChart,
  buildRecordFromAnalyzed,
};
