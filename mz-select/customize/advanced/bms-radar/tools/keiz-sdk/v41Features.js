import { patternFeatures, phaseFeatures, extendBundle } from "./v42Patterns.js";

// Pure JavaScript port of extract_v4_features.py + gauges.py (1:1 V4.1 numerical parity).

const MIN_REAL_LN_US = 50_000;
const GAUGE_SKILLS_EASY = [6.0, 12.0, 20.0, 30.0, 42.0, 56.0, 74.0];
const GAUGE_SKILLS_HARD = [8.0, 16.0, 26.0, 38.0, 52.0, 68.0, 88.0];

const LR2_RANK_MS = [
    [8.0, 24.0, 40.0],
    [15.0, 30.0, 60.0],
    [18.0, 40.0, 100.0],
    [21.0, 60.0, 120.0],
    [25.0, 70.0, 140.0],
];

const POP_LUT = new Int32Array(128);
for (let i = 0; i < 128; i++) {
    let x = i, c = 0;
    while (x) { c += x & 1; x >>= 1; }
    POP_LUT[i] = c;
}

export const SEC_COMMON_DIM = 151;
export const SEC_EASY_DIM = 37;
export const SEC_FULL_DIM = 188;
export const EVT_COMMON_DIM = 82;
export const EVT_EASY_DIM = 6;
export const EVT_FULL_DIM = 88;
export const GLOB_COMMON_DIM = 55;
export const GLOB_EASY_DIM = 32;
export const GLOB_FULL_DIM = 87;

const SEC_COMMON_LOG_MASK = new Uint8Array(SEC_COMMON_DIM);
for (let i = 0; i < 63; i++) SEC_COMMON_LOG_MASK[i] = 1;
for (let i = 68; i < 78; i++) SEC_COMMON_LOG_MASK[i] = 1;
SEC_COMMON_LOG_MASK[79] = 1;
for (let i = 80; i < 84; i++) SEC_COMMON_LOG_MASK[i] = 1;
for (let i = 87; i < 96; i++) SEC_COMMON_LOG_MASK[i] = 1;
for (const i of [98, 99, 100, 101, 102, 104, 106, 108, 109, 111, 112, 113, 142, 146, 147, 148, 149, 150]) {
    SEC_COMMON_LOG_MASK[i] = 1;
}

const SEC_EASY_LOG_MASK = new Uint8Array(SEC_EASY_DIM);
for (const i of [0, 1, 2, 32, 33]) SEC_EASY_LOG_MASK[i] = 1;

const SEC_FULL_LOG_MASK = new Uint8Array(SEC_FULL_DIM);
SEC_FULL_LOG_MASK.set(SEC_COMMON_LOG_MASK, 0);
SEC_FULL_LOG_MASK.set(SEC_EASY_LOG_MASK, SEC_COMMON_DIM);

const EVT_COMMON_LOG_MASK = new Uint8Array(EVT_COMMON_DIM);
for (const i of [
    0, 1, 3, 4, 6, 7, 9, 10, 12, 13, 14, 15, 16, 17, 18, 19,
    21, 22, 23, 24, 25, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 58,
    76, 77, 78,
]) EVT_COMMON_LOG_MASK[i] = 1;

const EVT_FULL_LOG_MASK = new Uint8Array(EVT_FULL_DIM);
EVT_FULL_LOG_MASK.set(EVT_COMMON_LOG_MASK, 0);

function gaugeParams(n, total) {
    if (n <= 0) throw new Error("notes");
    let tot = total;
    if (tot === null || tot === undefined) {
        tot = 160 + 0.16 * (n + Math.min(200, Math.max(0, n - 400)));
    }
    if (tot < 0) throw new Error("total");
    let mul = 10;
    for (const [k, v] of [[240, 1], [230, 1.11], [210, 1.25], [200, 1.5], [180, 1.666], [160, 2], [150, 2.5], [130, 3.333], [120, 5], [0, 10]]) {
        if (tot >= k) { mul = v; break; }
    }
    let sh = 1.0;
    if (n < 1000) {
        for (const [lo, hi, a, s] of [[500, 1000, 1, 0.002], [250, 500, 2, 0.004], [125, 250, 3, 0.008], [60, 125, 4, 1 / 65], [30, 60, 5, 1 / 15], [20, 30, 8, 0.2], [0, 20, 10, 0]]) {
            if (n >= lo) { sh = a + (hi - n) * s; break; }
        }
    }
    return {
        total_used: tot,
        normal_pg: tot / n,
        hard_damage: Math.max(mul, sh),
    };
}

function lr2RankPhysics(rankRaw) {
    let rInt = (rankRaw === null || rankRaw === undefined) ? 2 : Math.round(Number(rankRaw));
    if (rInt < 0) rInt = 0;
    if (rInt > 4) rInt = 4;
    const [, grMs, gdMs] = LR2_RANK_MS[rInt];
    const invGd = 100.0 / gdMs;
    const invGr = 40.0 / grMs;
    const easyMult = Math.max(0.75, 1.0 + 0.35 * (invGd - 1.0));
    const hardMult = Math.max(0.75, 1.0 + 0.55 * (invGd - 1.0));
    return [rInt, invGd, invGr, easyMult, hardMult];
}

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

function searchsortedLeft(arr, x) {
    let lo = 0, hi = arr.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (arr[mid] < x) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

function searchsortedRight(arr, x) {
    let lo = 0, hi = arr.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (arr[mid] <= x) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

function prefixSum(v) {
    const cs = new Float64Array(v.length + 1);
    let acc = 0.0;
    for (let i = 0; i < v.length; i++) {
        acc += v[i];
        cs[i + 1] = acc;
    }
    return cs;
}

function percentileSorted(sorted, q) {
    const n = sorted.length;
    if (n === 0) return 0.0;
    if (n === 1) return sorted[0];
    const pos = (q / 100.0) * (n - 1);
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

function percentile(arr, q) {
    const s = Float64Array.from(arr);
    s.sort();
    return percentileSorted(s, q);
}

function maxReduceAt(vals, indices) {
    const E = indices.length;
    const n = vals.length;
    const out = new Float64Array(E);
    for (let i = 0; i < E; i++) {
        const a = indices[i];
        const b = i + 1 < E ? indices[i + 1] : n;
        if (b <= a) {
            out[i] = vals[a];
        } else {
            let m = vals[a];
            for (let j = a + 1; j < b; j++) if (vals[j] > m) m = vals[j];
            out[i] = m;
        }
    }
    return out;
}

function applyTransformFlat(mat, rows, cols, mask) {
    const out = new Float32Array(rows * cols);
    for (let r = 0; r < rows; r++) {
        const base = r * cols;
        for (let c = 0; c < cols; c++) {
            const v = mat[base + c];
            if (mask[c]) {
                out[base + c] = v >= 0 ? Math.log1p(v) : -Math.log1p(-v);
            } else {
                out[base + c] = v;
            }
        }
    }
    return out;
}

// ==================== EASY GAUGE SIMULATOR ====================
function simEasyTrajectory(load1s, load03s, notes1s, ratio, rankMult, cap, gInit, returnTraj) {
    const T = load1s.length;
    const tailStart = Math.max(0, T - 20);
    const rampEnd = Math.min(T - 1, Math.max(3, Math.floor(T / 8)));
    let g = gInit;
    let minG = gInit;
    let minAfterRamp = 100.0;
    let minTail = 100.0;
    let below80 = 0;
    const denomScale = 0.55 * cap + 1.5;
    const traj = returnTraj ? new Float32Array(T * 3) : null;

    for (let t = 0; t < T; t++) {
        const nt = notes1s[t];
        let actualDg = 0.0;
        if (nt > 0.0) {
            const exc = Math.max(0.0, load1s[t] - cap) + 0.35 * Math.max(0.0, load03s[t] - 1.35 * cap);
            const pMiss = (exc * rankMult) / (exc * rankMult + denomScale);
            const dg = (1.0 - pMiss) * nt * ratio - pMiss * nt * 3.8;
            const newG = Math.min(100.0, Math.max(2.0, g + dg));
            actualDg = newG - g;
            g = newG;
        }
        if (g < minG) minG = g;
        if (t >= rampEnd && g < minAfterRamp) minAfterRamp = g;
        if (t >= tailStart && g < minTail) minTail = g;
        if (g < 80.0) below80++;
        if (returnTraj) {
            traj[t * 3] = g / 100.0;
            traj[t * 3 + 1] = actualDg / 20.0;
            traj[t * 3 + 2] = Math.max(0.0, 80.0 - g) / 80.0;
        }
    }
    const summ = [g / 100.0, minAfterRamp / 100.0, below80 / Math.max(1, T)];
    return { g, minTail, minG, summ, traj };
}

function solveEasyCritical(load1s, load03s, notes1s, ratio, rankMult) {
    let maxLoad = 1.0, totN = 0.0;
    for (let i = 0; i < load1s.length; i++) {
        if (load1s[i] > maxLoad) maxLoad = load1s[i];
        const l03 = load03s[i] / 1.35;
        if (l03 > maxLoad) maxLoad = l03;
        totN += notes1s[i];
    }
    const gInitSolve = Math.max(20.0, Math.min(79.5, 81.0 - totN * 0.05));
    const hiCap = Math.max(8.0, maxLoad * 1.35 + 2.0);

    const bsearch = (checkFn) => {
        let lo = 0.0, hi = hiCap;
        if (!checkFn(hi)) hi *= 2.0;
        for (let it = 0; it < 18; it++) {
            const mid = 0.5 * (lo + hi);
            if (checkFn(mid)) hi = mid;
            else lo = mid;
        }
        return 0.5 * (lo + hi);
    };

    const sEasy = bsearch((c) => simEasyTrajectory(load1s, load03s, notes1s, ratio, rankMult, c, gInitSolve, false).g >= 80.0);
    const sTail20 = bsearch((c) => simEasyTrajectory(load1s, load03s, notes1s, ratio, rankMult, c, gInitSolve, false).minTail >= 65.0);
    const sWall = bsearch((c) => simEasyTrajectory(load1s, load03s, notes1s, ratio, rankMult, c, 80.0, false).minG >= 35.0);
    return [sEasy, sTail20, sWall];
}

// ==================== HARD GAUGE SIMULATOR ====================
function simHardTrajectory(load1s, load03s, notes1s, hardDamage, rankMult, cap, returnTraj) {
    const T = load1s.length;
    let g = 100.0;
    let minG = 100.0;
    let below30 = 0;
    let dead = false;
    const denomScale = 0.50 * cap + 1.5;
    const dmgHigh = 8.2 * hardDamage;
    const dmgLow = 4.1 * hardDamage;
    const traj = returnTraj ? new Float32Array(T * 3) : null;

    for (let t = 0; t < T; t++) {
        const nt = notes1s[t];
        let actualDg = 0.0;
        if (dead) {
            g = 0.0;
        } else if (nt > 0.0) {
            const exc = Math.max(0.0, load1s[t] - cap) + 0.40 * Math.max(0.0, load03s[t] - 1.35 * cap);
            const pMiss = (exc * rankMult) / (exc * rankMult + denomScale);
            const gain = (1.0 - pMiss) * nt * 0.10;
            let newG;
            if (g >= 30.0) {
                const netHi = gain - pMiss * nt * dmgHigh;
                if (g + netHi >= 30.0) {
                    newG = Math.min(100.0, g + netHi);
                } else {
                    const f = (g - 30.0) / Math.max(1e-9, -netHi);
                    const remNet = (1.0 - f) * (gain - pMiss * nt * dmgLow);
                    newG = Math.min(100.0, Math.max(0.0, 30.0 + remNet));
                }
            } else {
                const netLo = gain - pMiss * nt * dmgLow;
                if (g + netLo <= 30.0) {
                    newG = Math.max(0.0, g + netLo);
                } else {
                    const f = (30.0 - g) / Math.max(1e-9, netLo);
                    const remNet = (1.0 - f) * (gain - pMiss * nt * dmgHigh);
                    newG = Math.min(100.0, Math.max(0.0, 30.0 + remNet));
                }
            }
            actualDg = newG - g;
            g = newG;
            if (g <= 1e-6) {
                g = 0.0;
                dead = true;
            }
        }
        if (g < minG) minG = g;
        if (g < 30.0) below30++;
        if (returnTraj) {
            traj[t * 3] = g / 100.0;
            traj[t * 3 + 1] = actualDg / 20.0;
            traj[t * 3 + 2] = Math.max(0.0, 30.0 - g) / 30.0;
        }
    }
    const summ = [g / 100.0, minG / 100.0, below30 / Math.max(1, T)];
    return { g, minG, dead, summ, traj };
}

function solveHardCritical(load1s, load03s, notes1s, hardDamage, rankMult) {
    let maxLoad = 1.0;
    for (let i = 0; i < load1s.length; i++) {
        if (load1s[i] > maxLoad) maxLoad = load1s[i];
        const l03 = load03s[i] / 1.35;
        if (l03 > maxLoad) maxLoad = l03;
    }
    const hiCap = Math.max(8.0, maxLoad * 1.40 + 2.0);
    const bsearch = (minThresh) => {
        let lo = 0.0, hi = hiCap;
        if (simHardTrajectory(load1s, load03s, notes1s, hardDamage, rankMult, hi, false).minG < minThresh) {
            hi *= 2.0;
        }
        for (let it = 0; it < 18; it++) {
            const mid = 0.5 * (lo + hi);
            const res = simHardTrajectory(load1s, load03s, notes1s, hardDamage, rankMult, mid, false);
            if (!res.dead && res.minG >= minThresh) hi = mid;
            else lo = mid;
        }
        return 0.5 * (lo + hi);
    };
    return [bsearch(2.0), bsearch(30.0)];
}

// ==================== CHORD-MASK VIBRO / GACHI DECOMPOSITION ====================
function groupKeyRows(tUs, k, kIdx) {
    const rowT = [], rowM = [], rowC = [];
    const noteToRow = new Int32Array(kIdx.length);
    let ct = tUs[kIdx[0]];
    let cm = 1 << k[kIdx[0]];
    let cc = 1;
    let rId = 0;
    noteToRow[0] = 0;

    for (let i = 1; i < kIdx.length; i++) {
        const ti = tUs[kIdx[i]];
        const li = k[kIdx[i]];
        const bit = 1 << li;
        if ((ti - ct <= 21_000) && ((cm & bit) === 0)) {
            cm |= bit;
            cc++;
            noteToRow[i] = rId;
        } else {
            rowT.push(ct); rowM.push(cm); rowC.push(cc);
            rId++;
            ct = ti; cm = bit; cc = 1;
            noteToRow[i] = rId;
        }
    }
    rowT.push(ct); rowM.push(cm); rowC.push(cc);

    return { rowT, rowM, rowC, noteToRow };
}

// Display diagnostic only. Keep the broader V4.1 repetition weights in the
// trained input tensors. A 16th at 170 BPM takes 15,000,000 / 170 microseconds.
export const VIBRO_BPM = 170;
function fastRepeatShare(tUs, k, kIdx, rowM, noteToRow, bpm) {
    const lanes = Array.from({ length: 7 }, () => []);
    for (let i = 0; i < kIdx.length; i++) lanes[k[kIdx[i]]].push(i);
    const maxSpanUs = Math.ceil(4 * 15_000_000 / bpm);
    let hits = 0;
    for (const lane of lanes) {
        let lastHit = -1;
        for (let i = 4; i < lane.length; i++) {
            const end = lane[i], start = lane[i - 4];
            if (tUs[kIdx[end]] - tUs[kIdx[start]] > maxSpanUs) continue;
            // Compare the chord on successive strikes of this key, so a
            // disjoint A/B trill counts at its true per-key rate, not twice it.
            const mask = rowM[noteToRow[end]];
            let lo = Infinity, hi = 0;
            for (let j = i - 4; j < i; j++) {
                if (rowM[noteToRow[lane[j]]] !== mask) { lo = 0; break; }
                const dt = tUs[kIdx[lane[j + 1]]] - tUs[kIdx[lane[j]]];
                lo = Math.min(lo, dt);
                hi = Math.max(hi, dt);
            }
            if (lo <= 0 || hi > 1.2 * lo) continue;
            hits += Math.min(5, i - lastHit); // count overlapping windows once
            lastHit = i;
        }
    }
    return hits / kIdx.length;
}

// Lightweight catalog rebuild without running the neural ensemble.
export function vibroShare(notes, bpm = VIBRO_BPM) {
    const tUs = Float64Array.from(notes, x => x[0]);
    const k = Int32Array.from(notes, x => x[1]);
    const kIdx = [];
    for (let i = 0; i < k.length; i++) if (k[i] < 7) kIdx.push(i);
    if (kIdx.length < 5) return 0;
    const { rowM, noteToRow } = groupKeyRows(tUs, k, kIdx);
    return fastRepeatShare(tUs, k, kIdx, rowM, noteToRow, bpm);
}

function analyzeChordMasks(tUs, k) {
    const n = tUs.length;
    const kIdx = [];
    for (let i = 0; i < n; i++) if (k[i] < 7) kIdx.push(i);

    const noteWVib1 = new Float64Array(n);
    const noteWVib2 = new Float64Array(n);
    const noteWVib = new Float64Array(n);
    const noteDofScale = new Float64Array(n).fill(1.0);
    const noteVibro67 = new Float64Array(n);
    const noteHam = new Float64Array(n);
    const noteChgJack = new Float64Array(n);
    const noteFull67Same = new Float64Array(n);

    if (kIdx.length < 2) {
        return {
            vibroShare: 0, rowTS: new Float64Array(0), rowM: new Int32Array(0), rowC: new Int32Array(0),
            rowRdt: new Float64Array(0), rowHam: new Float64Array(0), rowChgJack: new Float64Array(0),
            rowJack: new Float64Array(0), rowF67Chg: new Float64Array(0), rowF67Same: new Float64Array(0),
            rowWVib: new Float64Array(0), rowMaxRun: new Float64Array(0),
            noteWVib1, noteWVib2, noteWVib, noteDofScale, noteVibro67, noteHam, noteChgJack, noteFull67Same,
        };
    }

    const { rowT, rowM, rowC, noteToRow } = groupKeyRows(tUs, k, kIdx);
    const R = rowT.length;
    const rtS = new Float64Array(R);
    const rdt = new Float64Array(R);
    const rm = Int32Array.from(rowM);
    const rc = Int32Array.from(rowC);
    const t0 = tUs[0];
    for (let i = 0; i < R; i++) {
        rtS[i] = (rowT[i] - t0) / 1e6;
        rdt[i] = i === 0 ? 1.0 : (rowT[i] - rowT[i - 1]) / 1e6;
    }

    const cont = new Uint8Array(R);
    const fastJck = new Uint8Array(R);
    const steady = new Uint8Array(R).fill(1);
    for (let i = 0; i < R; i++) {
        cont[i] = rdt[i] <= 0.280 ? 1 : 0;
        fastJck[i] = rdt[i] <= 0.155 ? 1 : 0;
        if (i >= 2) {
            steady[i] = Math.abs(rdt[i] - rdt[i - 1]) <= Math.max(0.016, 0.24 * rdt[i]) ? 1 : 0;
        }
    }

    const same1 = new Uint8Array(R);
    const same2 = new Uint8Array(R);
    const ov = new Int32Array(R);
    const ham = new Int32Array(R);
    const un = new Int32Array(R).fill(1);
    const near1 = new Uint8Array(R);
    const jackRow = new Float64Array(R);
    const chgJackRow = new Float64Array(R);
    const f67Chg = new Float64Array(R);
    const f67Same = new Float64Array(R);

    for (let i = 1; i < R; i++) {
        if (rm[i] === rm[i - 1] && cont[i]) same1[i] = 1;
        if (i >= 2 && rm[i] === rm[i - 2] && cont[i] && cont[i - 1] && steady[i]) same2[i] = 1;
        const m0 = rm[i - 1] & 127;
        const m1 = rm[i] & 127;
        ov[i] = POP_LUT[m0 & m1];
        ham[i] = POP_LUT[m0 ^ m1];
        un[i] = Math.max(1, POP_LUT[m0 | m1]);
        const jac = ov[i] / un[i];
        if (jac >= 0.66 && cont[i] && steady[i]) near1[i] = 1;
        if (ov[i] >= 1 && fastJck[i]) {
            jackRow[i] = 1.0;
            if (ham[i] >= 1) chgJackRow[i] = 1.0;
        }
        if (rc[i] >= 6 && fastJck[i]) {
            if (ham[i] >= 1) f67Chg[i] = 1.0;
            if (same1[i]) f67Same[i] = 1.0;
        }
    }

    const calcRunLens = (flag) => {
        const lens = new Int32Array(R).fill(1);
        let cur = 1;
        for (let i = 1; i < R; i++) {
            if (flag[i]) cur++;
            else {
                if (cur >= 2) for (let j = i - cur; j < i; j++) lens[j] = cur;
                cur = 1;
            }
        }
        if (cur >= 2) for (let j = R - cur; j < R; j++) lens[j] = cur;
        return lens;
    };

    const s1Or2 = new Uint8Array(R);
    for (let i = 0; i < R; i++) s1Or2[i] = (same1[i] || same2[i]) ? 1 : 0;
    const runS1 = calcRunLens(same1);
    const runN1 = calcRunLens(near1);
    const run12 = calcRunLens(s1Or2);

    const wVib1 = new Float64Array(R);
    const wVib2 = new Float64Array(R);
    const wVib = new Float64Array(R);
    const rowDofScale = new Float64Array(R);
    const rowMaxRun = new Float64Array(R);
    const rowHam = new Float64Array(R);

    for (let i = 0; i < R; i++) {
        const sg = clamp((0.28 - rdt[i]) / 0.06, 0.0, 1.0);
        const v1 = clamp((Math.max(runS1[i], 0.85 * runN1[i]) - 3.0) / 6.0, 0.0, 1.0) * sg;
        const v2 = clamp((run12[i] - 5.0) / 8.0, 0.0, 1.0) * sg;
        const v = Math.max(v1, 0.85 * v2);
        wVib1[i] = v1; wVib2[i] = v2; wVib[i] = v;
        const effDof = 1.15 + 0.25 * Math.max(0.0, rc[i] - 4.0);
        rowDofScale[i] = (1.0 - v) + v * Math.min(1.0, effDof / Math.max(1.0, rc[i]));
        rowMaxRun[i] = Math.max(runS1[i], run12[i]);
        rowHam[i] = ham[i];
    }

    for (let i = 0; i < kIdx.length; i++) {
        const ni = kIdx[i];
        const ri = noteToRow[i];
        noteWVib1[ni] = wVib1[ri];
        noteWVib2[ni] = wVib2[ri];
        noteWVib[ni] = wVib[ri];
        noteDofScale[ni] = rowDofScale[ri];
        noteVibro67[ni] = rc[ri] >= 6 ? wVib[ri] : 0.0;
        noteHam[ni] = ham[ri] / Math.max(1.0, rc[ri]);
        noteChgJack[ni] = chgJackRow[ri];
        noteFull67Same[ni] = f67Same[ri];
    }

    return {
        vibroShare: fastRepeatShare(tUs, k, kIdx, rowM, noteToRow, VIBRO_BPM),
        rowTS: rtS, rowM: rm, rowC: rc, rowRdt: rdt, rowHam,
        rowChgJack: chgJackRow, rowJack: jackRow, rowF67Chg: f67Chg, rowF67Same: f67Same,
        rowWVib: wVib, rowMaxRun,
        noteWVib1, noteWVib2, noteWVib, noteDofScale, noteVibro67, noteHam, noteChgJack, noteFull67Same,
    };
}

// ==================== LN SECOND FEATURES ====================
function lnSecondFeatures(notes, t, k, clock, lnRatio, lnCoverage) {
    const T = clock.length;
    const n = notes.length;
    const effMask = new Float32Array(n);
    const starts = [], ends = [], lanes = [];
    const t0 = notes[0][0];

    for (let i = 0; i < n; i++) {
        const eu = notes[i][2];
        if (eu > 0 && (eu - notes[i][0]) >= MIN_REAL_LN_US) {
            effMask[i] = 1.0;
            starts.push((notes[i][0] - t0) / 1e6);
            ends.push((eu - t0) / 1e6);
            lanes.push(k[i]);
        }
    }

    const secFeats = new Float32Array(T * 11);
    const activeAtNote = new Float32Array(n);
    if (!starts.length) return { secFeats, activeAtNote, effMask };

    const sameHandLock = new Float32Array(n);
    const binL = new Float64Array(T);
    const binR = clock;
    for (let j = 0; j < T; j++) binL[j] = clock[j] - 1.0;

    for (let i = 0; i < starts.length; i++) {
        const st = starts[i], et = ends[i], lnLane = lanes[i];
        const dur = et - st;
        const rh = clamp(searchsortedLeft(clock, st - 1e-7), 0, T - 1);
        const rt = clamp(searchsortedLeft(clock, et - 1e-7), 0, T - 1);
        secFeats[rh * 11 + 0] += 1.0;
        secFeats[rt * 11 + 1] += 1.0;
        if (dur < 0.25) secFeats[rh * 11 + 7] += 1.0;
        else secFeats[rh * 11 + 8] += 1.0;

        const j0 = Math.max(0, searchsortedLeft(binR, st + 1e-9));
        let j1 = Math.min(T - 1, searchsortedLeft(binL, et - 1e-9) - 1);
        if (j1 < j0) j1 = j0;
        if (j0 < T) {
            for (let j = j0; j <= j1; j++) {
                const sl = Math.max(binL[j], st);
                const sr = Math.min(binR[j], et);
                const ov = Math.max(0.0, sr - sl);
                secFeats[j * 11 + 2] += ov;
                if (lnLane === 7) secFeats[j * 11 + 4] += ov;
            }
        }

        const ni0 = searchsortedLeft(t, st + 1e-6);
        const ni1 = searchsortedLeft(t, et - 1e-6);
        for (let ni = ni0; ni < ni1; ni++) {
            activeAtNote[ni] += 1.0;
            if (lnLane <= 2 && k[ni] <= 2) sameHandLock[ni] += 1.0;
            else if (lnLane >= 4 && lnLane <= 6 && k[ni] >= 4 && k[ni] <= 6) sameHandLock[ni] += 1.0;
        }
    }

    // Event sweep for max concurrent LN
    const evs = [];
    for (let i = 0; i < starts.length; i++) evs.push([starts[i], 1]);
    for (let i = 0; i < ends.length; i++) evs.push([ends[i], -1]);
    evs.sort((a, b) => a[0] - b[0]);
    let cur = 0;
    for (const [et, ed] of evs) {
        cur += ed;
        const ji = clamp(searchsortedLeft(binR, et), 0, T - 1);
        if (cur > secFeats[ji * 11 + 3]) secFeats[ji * 11 + 3] = cur;
    }
    for (let j = 0; j < T; j++) {
        const c2 = Math.ceil(secFeats[j * 11 + 2] - 1e-6);
        if (c2 > secFeats[j * 11 + 3]) secFeats[j * 11 + 3] = c2;
    }

    const tapFlag = new Float64Array(n);
    const handFlag = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        if (activeAtNote[i] > 0) tapFlag[i] = 1.0;
        if (sameHandLock[i] > 0) handFlag[i] = 1.0;
    }
    const csTap = prefixSum(tapFlag);
    const csHand = prefixSum(handFlag);
    for (let j = 0; j < T; j++) {
        const ri = searchsortedLeft(t, clock[j] + 1e-7);
        const li = searchsortedLeft(t, clock[j] - 1.0 + 1e-7);
        secFeats[j * 11 + 5] = csTap[ri] - csTap[li];
        secFeats[j * 11 + 6] = csHand[ri] - csHand[li];
        secFeats[j * 11 + 9] = lnRatio;
        secFeats[j * 11 + 10] = lnCoverage;
    }
    return { secFeats, activeAtNote, effMask };
}

function buildEasyOutputs({
    ratio, n, tLast, clock, r, futNotesRaw,
    loadRaw1s, loadRaw03s, loadDof1s, loadDof03s, loadNv1s, loadNv03s,
    notes1s, easyRankMult, remaining, secI, needEvtGlob,
}) {
    const T = clock.length;
    const [sEasyRaw, sEasyRawT20, sEasyRawWall] = solveEasyCritical(loadRaw1s, loadRaw03s, notes1s, ratio, easyRankMult);
    const [sEasyDof, sEasyDofT20, sEasyDofWall] = solveEasyCritical(loadDof1s, loadDof03s, notes1s, ratio, easyRankMult);
    const [sEasyNv] = solveEasyCritical(loadNv1s, loadNv03s, notes1s, ratio, easyRankMult);

    const easyTrajs = [];
    const easySumm = new Float32Array(GAUGE_SKILLS_EASY.length * 3);
    for (let si = 0; si < GAUGE_SKILLS_EASY.length; si++) {
        const res = simEasyTrajectory(loadDof1s, loadDof03s, notes1s, ratio, easyRankMult, GAUGE_SKILLS_EASY[si], 20.0, true);
        easyTrajs.push(res.traj);
        easySumm[si * 3] = res.summ[0];
        easySumm[si * 3 + 1] = res.summ[1];
        easySumm[si * 3 + 2] = res.summ[2];
    }
    const easyTrajSstar = simEasyTrajectory(loadDof1s, loadDof03s, notes1s, ratio, easyRankMult, sEasyDof, 20.0, true).traj;

    const secEasy = new Float32Array(T * SEC_EASY_DIM);
    const log1pRatio = Math.log1p(ratio);
    const ratioPerN = ratio / Math.max(1, n);
    const lseRaw = Math.log1p(Math.max(0.0, sEasyRaw));
    const lseDof = Math.log1p(Math.max(0.0, sEasyDof));
    const lseNv = Math.log1p(Math.max(0.0, sEasyNv));

    for (let ti = 0; ti < T; ti++) {
        const b = ti * SEC_EASY_DIM;
        const rem = n - r[ti];
        secEasy[b + 0] = futNotesRaw[0][ti] * ratio;
        secEasy[b + 1] = futNotesRaw[1][ti] * ratio;
        secEasy[b + 2] = futNotesRaw[2][ti] * ratio;
        secEasy[b + 3] = ratio;
        secEasy[b + 4] = log1pRatio;
        secEasy[b + 5] = Math.log1p(rem * ratio);
        secEasy[b + 6] = Math.exp((-rem * ratio) / 30.0);
        secEasy[b + 7] = ratioPerN;
        for (let si = 0; si < 7; si++) {
            const tr = easyTrajs[si];
            secEasy[b + 8 + si * 3 + 0] = tr[ti * 3 + 0];
            secEasy[b + 8 + si * 3 + 1] = tr[ti * 3 + 1];
            secEasy[b + 8 + si * 3 + 2] = tr[ti * 3 + 2];
        }
        secEasy[b + 29] = easyTrajSstar[ti * 3 + 0];
        secEasy[b + 30] = easyTrajSstar[ti * 3 + 1];
        secEasy[b + 31] = easyTrajSstar[ti * 3 + 2];
        const tailW = Math.exp(-Math.max(0.0, tLast - clock[ti]) / 18.0);
        secEasy[b + 32] = easyTrajSstar[ti * 3 + 2] * tailW;
        secEasy[b + 33] = loadDof1s[ti] / (sEasyDof + 1.0);
        secEasy[b + 34] = lseRaw;
        secEasy[b + 35] = lseDof;
        secEasy[b + 36] = lseNv;
    }

    if (!needEvtGlob) return { secEasy, evtEasy: null, globEasy: null };

    const E = remaining.length;
    const evtEasy = new Float32Array(E * EVT_EASY_DIM);
    for (let i = 0; i < E; i++) {
        const credit = ratio * remaining[i];
        const b = i * EVT_EASY_DIM;
        evtEasy[b + 0] = Math.exp(-credit / 40.0);
        evtEasy[b + 1] = Math.log1p(credit / 10.0);
        evtEasy[b + 2] = ratio;
        evtEasy[b + 3] = log1pRatio;
        evtEasy[b + 4] = easyTrajSstar[secI[i] * 3 + 2];
        evtEasy[b + 5] = lseDof;
    }

    const globEasy = new Float32Array(GLOB_EASY_DIM);
    globEasy.set(easySumm, 0);
    globEasy[21] = ratio;
    globEasy[22] = log1pRatio;
    globEasy[23] = Math.log1p(1.0 / Math.max(0.05, ratio));
    globEasy[24] = lseRaw;
    globEasy[25] = lseDof;
    globEasy[26] = lseNv;
    globEasy[27] = Math.log1p(Math.max(0.0, sEasyDofT20));
    globEasy[28] = Math.log1p(Math.max(0.0, sEasyDofWall));
    globEasy[29] = Math.log1p(Math.max(0.0, sEasyRawT20));
    globEasy[30] = Math.log1p(Math.max(0.0, sEasyRawWall));
    globEasy[31] = Math.log1p(Math.max(0.0, sEasyRaw) / (Math.max(0.0, sEasyDof) + 1.0));

    return { secEasy, evtEasy, globEasy };
}

function extractSinglePhase(notes, meta, offset, skipEvtGlob, shared) {
    const {
        n, tUs, t, k, sc, dt, prev, trip, repeat, gap, gapRc, ch, vm,
        ratio, hardDamage, rankF, invGd, invGr, easyRankMult, hardRankMult,
        hh, ht, loadRaw, loadNv, loadDof, loadV67, rhythmDiff,
    } = shared;

    const tLast = t[n - 1];
    const nSteps = Math.floor(tLast + offset) + 1;
    const T = nSteps;
    const clock = new Float64Array(T);
    for (let i = 0; i < T; i++) clock[i] = tLast + offset - (T - 1 - i);

    const r = new Int32Array(T);
    const l = new Int32Array(T);
    for (let i = 0; i < T; i++) {
        r[i] = searchsortedLeft(t, clock[i] + 1e-7);
        l[i] = searchsortedLeft(t, clock[i] - 1.0 + 1e-7);
    }

    const agg = (v, left = l, right = r) => {
        const cs = prefixSum(v);
        const out = new Float64Array(T);
        for (let i = 0; i < T; i++) out[i] = cs[right[i]] - cs[left[i]];
        return out;
    };

    const cols = [];
    for (const num of [0.067, 0.083, 0.096, 0.108, 0.120, 0.14, 0.16, 0.19]) {
        const a1 = new Float64Array(n), a2 = new Float64Array(n);
        for (let i = 0; i < n; i++) { if (dt[i] < num) a1[i] = 1; if (hh[i] < num) a2[i] = 1; }
        cols.push(agg(a1), agg(a2));
    }
    for (const v of [0.09, 0.12, 0.15]) {
        const a = new Float64Array(n);
        for (let i = 0; i < n; i++) if (ht[i] < v) a[i] = 1;
        cols.push(agg(a));
    }
    for (const v of [0.035, 0.055, 0.076, 0.09, 0.112, 0.13]) {
        const a = new Float64Array(n);
        for (let i = 0; i < n; i++) if (gap[i] < v) a[i] = 1.0 / ch[i];
        cols.push(agg(a));
    }
    for (let thr = 1; thr <= 5; thr++) {
        const a = new Float64Array(n);
        for (let i = 0; i < n; i++) if (ch[i] >= thr) a[i] = 1.0 / ch[i];
        cols.push(agg(a));
    }

    const loadRaw1s = agg(loadRaw);
    const loadNv1s = agg(loadNv);
    const loadDof1s = agg(loadDof);
    const loadV671s = agg(loadV67);

    const scArr = new Float64Array(n);
    const scFast = new Float64Array(n);
    const scCh = new Float64Array(n);
    const repFast = new Float64Array(n);
    const dt10Ch = new Float64Array(n);
    const hh13Ch = new Float64Array(n);
    const keysArr = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        if (sc[i]) {
            scArr[i] = 1.0;
            if (dt[i] < 0.185) scFast[i] = 1.0;
            scCh[i] = ch[i] - 1.0;
        } else {
            keysArr[i] = 1.0;
        }
        if (repeat[i] && dt[i] < 0.15) repFast[i] = 1.0;
        if (dt[i] < 0.10) dt10Ch[i] = ch[i];
        if (hh[i] < 0.13) hh13Ch[i] = ch[i];
    }
    const rhythm1s = agg(rhythmDiff);
    cols.push(agg(scArr), agg(scFast), agg(scCh), agg(repFast), loadRaw1s, agg(dt10Ch), agg(hh13Ch), agg(keysArr), rhythm1s);

    const lanes1s = [];
    for (let key = 0; key < 7; key++) {
        const a = new Float64Array(n);
        for (let i = 0; i < n; i++) if (k[i] === key) a[i] = loadRaw[i];
        lanes1s.push(agg(a));
    }
    const laneMax = new Float64Array(T);
    const laneMin = new Float64Array(T);
    const laneStd = new Float64Array(T);
    const laneBal = new Float64Array(T);
    for (let ti = 0; ti < T; ti++) {
        let mx = lanes1s[0][ti], mn = lanes1s[0][ti], sum = 0.0;
        for (let key = 0; key < 7; key++) {
            const v = lanes1s[key][ti];
            if (v > mx) mx = v;
            if (v < mn) mn = v;
            sum += v;
        }
        const mean = sum / 7.0;
        let vsum = 0.0;
        for (let key = 0; key < 7; key++) { const d = lanes1s[key][ti] - mean; vsum += d * d; }
        laneMax[ti] = mx;
        laneMin[ti] = mn;
        laneStd[ti] = Math.sqrt(vsum / 7.0);
        laneBal[ti] = Math.abs((lanes1s[0][ti] + lanes1s[1][ti] + lanes1s[2][ti]) - (lanes1s[4][ti] + lanes1s[5][ti] + lanes1s[6][ti]));
    }
    cols.push(laneMax, laneMin, laneStd, laneBal);

    const notes1s = new Float64Array(T);
    for (let ti = 0; ti < T; ti++) notes1s[ti] = r[ti] - l[ti];

    let loadRaw03s, loadNv03s, loadDof03s, notes3s, loadRaw12s;
    const csLoadRaw = prefixSum(loadRaw);
    for (const w of [0.3, 0.6, 1.6, 3.0, 6.0, 12.0, 24.0]) {
        const lo = new Int32Array(T);
        const lw = new Float64Array(T);
        const nw = new Float64Array(T);
        for (let ti = 0; ti < T; ti++) {
            const li = searchsortedLeft(t, clock[ti] - w + 1e-7);
            lo[ti] = li;
            lw[ti] = (csLoadRaw[r[ti]] - csLoadRaw[li]) / w;
            nw[ti] = (r[ti] - li) / w;
        }
        if (w === 0.3) {
            loadRaw03s = lw;
            const csNv = prefixSum(loadNv), csDof = prefixSum(loadDof);
            loadNv03s = new Float64Array(T);
            loadDof03s = new Float64Array(T);
            for (let ti = 0; ti < T; ti++) {
                loadNv03s[ti] = (csNv[r[ti]] - csNv[lo[ti]]) / w;
                loadDof03s[ti] = (csDof[r[ti]] - csDof[lo[ti]]) / w;
            }
        }
        if (w === 3.0) notes3s = nw;
        if (w === 12.0) loadRaw12s = lw;
        cols.push(lw, nw);
    }

    const futNotesRaw = [];
    for (const w of [1.0, 4.0, 12.0]) {
        const lw = new Float64Array(T);
        const nw = new Float64Array(T);
        const fn = new Float64Array(T);
        for (let ti = 0; ti < T; ti++) {
            const ei = searchsortedLeft(t, clock[ti] + w + 1e-7);
            lw[ti] = (csLoadRaw[ei] - csLoadRaw[r[ti]]) / w;
            fn[ti] = ei - r[ti];
            nw[ti] = fn[ti] / w;
        }
        cols.push(lw, nw);
        futNotesRaw.push(fn);
    }

    // [63:68]
    const durLog = Math.log1p(Math.max(1.0, tLast));
    const rFrac = new Float64Array(T);
    for (let ti = 0; ti < T; ti++) rFrac[ti] = r[ti] / Math.max(1, n);
    cols.push(
        rFrac,
        new Float64Array(T).fill(rankF),
        new Float64Array(T).fill(invGd),
        new Float64Array(T).fill(invGr),
        new Float64Array(T).fill(durLog),
    );

    // [68:78]
    for (const u of [0.16, 0.20, 0.26, 0.34, 0.50]) {
        const a1 = new Float64Array(n), a2 = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            if (gapRc[i] < u) a1[i] = 1.0 / ch[i];
            if (dt[i] < u) a2[i] = 1.0;
        }
        cols.push(agg(a1), agg(a2));
    }

    // [78:80]
    const chGt1 = new Float64Array(n);
    for (let i = 0; i < n; i++) if (ch[i] > 1.0) chGt1[i] = 1.0;
    const chGt1s = agg(chGt1);
    const chordFrac = new Float64Array(T);
    const sqrtN3 = new Float64Array(T);
    for (let ti = 0; ti < T; ti++) {
        chordFrac[ti] = chGt1s[ti] / Math.max(1.0, notes1s[ti]);
        sqrtN3[ti] = Math.sqrt(Math.max(0.0, notes3s[ti]));
    }
    cols.push(chordFrac, sqrtN3);

    // [80:87]
    const uDt50 = new Float64Array(n), uHh55 = new Float64Array(n), uGap25 = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        if (dt[i] < 0.050) uDt50[i] = 1.0;
        if (hh[i] < 0.055) uHh55[i] = 1.0;
        if (gap[i] < 0.025) uGap25[i] = 1.0 / ch[i];
    }
    const burstLoc = new Float64Array(T);
    const peakRat = new Float64Array(T);
    const locIrreg = new Float64Array(T);
    const jckConc = new Float64Array(T);
    for (let ti = 0; ti < T; ti++) {
        burstLoc[ti] = Math.max(0.0, loadRaw03s[ti] - loadRaw1s[ti]);
        peakRat[ti] = loadRaw1s[ti] / (loadRaw12s[ti] + 1.0);
        locIrreg[ti] = rhythm1s[ti] / Math.max(1.0, notes1s[ti]);
        jckConc[ti] = laneMax[ti] / Math.max(1.0, loadRaw1s[ti]);
    }
    cols.push(agg(uDt50), agg(uHh55), agg(uGap25), burstLoc, peakRat, locIrreg, jckConc);

    // [87:98] 11-dim LN
    const { secFeats: lnSec, activeAtNote: lnActiveNote, effMask: lnIsHead } = lnSecondFeatures(
        notes, t, k, clock, meta.ln_ratio || 0.0, meta.ln_coverage || 0.0,
    );
    for (let j = 0; j < 11; j++) {
        const col = new Float64Array(T);
        for (let ti = 0; ti < T; ti++) col[ti] = lnSec[ti * 11 + j];
        cols.push(col);
    }

    // [98:114] 16-dim Vibro / Gachi / Entropy
    const rtS = vm.rowTS, rm = vm.rowM, rc = vm.rowC, rdt = vm.rowRdt;
    const rR = new Int32Array(T), rL = new Int32Array(T);
    for (let ti = 0; ti < T; ti++) {
        rR[ti] = searchsortedLeft(rtS, clock[ti] + 1e-7);
        rL[ti] = searchsortedLeft(rtS, clock[ti] - 1.0 + 1e-7);
    }
    const uniqMasks1s = new Float64Array(T);
    const maskChgRate1s = new Float64Array(T);
    const vibroHz1s = new Float64Array(T);
    const vibroChMean1s = new Float64Array(T);
    const maxRun1s = new Float64Array(T);
    if (rtS.length > 0) {
        for (let ti = 0; ti < T; ti++) {
            const a0 = rL[ti], a1 = rR[ti];
            if (a1 <= a0) continue;
            const seen = new Set();
            let chgCnt = 0;
            let mr = 0.0;
            const vDts = [];
            let vChSum = 0.0;
            for (let j = a0; j < a1; j++) {
                seen.add(rm[j]);
                if (j > a0 && rm[j] !== rm[j - 1]) chgCnt++;
                if (vm.rowMaxRun[j] > mr) mr = vm.rowMaxRun[j];
                if (vm.rowWVib[j] > 0.2) {
                    vDts.push(rdt[j]);
                    vChSum += rc[j];
                }
            }
            uniqMasks1s[ti] = seen.size;
            if (a1 - a0 > 1) maskChgRate1s[ti] = chgCnt / (a1 - a0 - 1);
            maxRun1s[ti] = mr;
            if (vDts.length > 0) {
                vDts.sort((x, y) => x - y);
                const medDt = percentileSorted(vDts, 50);
                vibroHz1s[ti] = Math.min(40.0, 1.0 / Math.max(0.025, medDt));
                vibroChMean1s[ti] = vChSum / vDts.length;
            }
        }
    }
    const ragg = (v) => {
        const out = new Float64Array(T);
        if (!v.length) return out;
        const cs = prefixSum(v);
        for (let ti = 0; ti < T; ti++) out[ti] = cs[rR[ti]] - cs[rL[ti]];
        return out;
    };

    const vib1_1s = agg(vm.noteWVib1);
    const vib2_1s = agg(vm.noteWVib2);
    const vibSum1s = agg(vm.noteWVib);
    const vibFrac1s = new Float64Array(T);
    for (let ti = 0; ti < T; ti++) vibFrac1s[ti] = vibSum1s[ti] / Math.max(1.0, notes1s[ti]);
    const ham1s = ragg(vm.rowHam);
    const chgJck1s = ragg(vm.rowChgJack);
    const jck1s = ragg(vm.rowJack);
    const chgJckFrac1s = new Float64Array(T);
    for (let ti = 0; ti < T; ti++) chgJckFrac1s[ti] = chgJck1s[ti] / Math.max(1.0, jck1s[ti]);
    const f67Chg1s = ragg(vm.rowF67Chg);
    const f67Same1s = ragg(vm.rowF67Same);

    cols.push(
        loadNv1s, loadDof1s, loadV671s, vib1_1s, vib2_1s, vibFrac1s,
        vibroHz1s, vibroChMean1s, uniqMasks1s, maskChgRate1s, ham1s,
        chgJck1s, chgJckFrac1s, f67Chg1s, f67Same1s, maxRun1s,
    );

    // [114:143] LR2 HARD Gauge Physics
    const [sHardRaw] = solveHardCritical(loadRaw1s, loadRaw03s, notes1s, hardDamage, hardRankMult);
    const [sHardDof, sHardDofSafe] = solveHardCritical(loadDof1s, loadDof03s, notes1s, hardDamage, hardRankMult);
    const [sHardNv] = solveHardCritical(loadNv1s, loadNv03s, notes1s, hardDamage, hardRankMult);

    const hardSumm = new Float32Array(GAUGE_SKILLS_HARD.length * 3);
    for (let si = 0; si < GAUGE_SKILLS_HARD.length; si++) {
        const res = simHardTrajectory(loadDof1s, loadDof03s, notes1s, hardDamage, hardRankMult, GAUGE_SKILLS_HARD[si], true);
        hardSumm[si * 3] = res.summ[0];
        hardSumm[si * 3 + 1] = res.summ[1];
        hardSumm[si * 3 + 2] = res.summ[2];
        for (let j = 0; j < 3; j++) {
            const c = new Float64Array(T);
            for (let ti = 0; ti < T; ti++) c[ti] = res.traj[ti * 3 + j];
            cols.push(c);
        }
    }
    const hardTrajSstar = simHardTrajectory(loadDof1s, loadDof03s, notes1s, hardDamage, hardRankMult, sHardDof, true).traj;
    for (let j = 0; j < 3; j++) {
        const c = new Float64Array(T);
        for (let ti = 0; ti < T; ti++) c[ti] = hardTrajSstar[ti * 3 + j];
        cols.push(c);
    }
    const relLoadHard = new Float64Array(T);
    for (let ti = 0; ti < T; ti++) relLoadHard[ti] = loadDof1s[ti] / (sHardDof + 1.0);
    cols.push(
        new Float64Array(T).fill(Math.log1p(Math.max(0.0, sHardRaw))),
        new Float64Array(T).fill(Math.log1p(Math.max(0.0, sHardDof))),
        new Float64Array(T).fill(Math.log1p(Math.max(0.0, sHardNv))),
        new Float64Array(T).fill(Math.log(Math.max(1.0, hardDamage))),
        relLoadHard,
    );

    // [143:151] V4.1 Soflan / #STOP / #MINE
    const gim = meta.gimmicks || {};
    const t0Us = tUs[0];
    const bpmTl = gim.bpm_tl || [];
    const stopsL = gim.stops || [];
    const minesL = gim.mines || [];

    let scrollDev1s = new Float64Array(T);
    let scrollFast1s = new Float64Array(T);
    let scrollSlow1s = new Float64Array(T);
    const bpmJumps1s = new Float64Array(T);
    const stopCnt1s = new Float64Array(T);
    const stopDur1s = new Float64Array(T);
    const mines1s = new Float64Array(T);
    const mineNear1s = new Float64Array(T);

    let bpmSpanLog = 0.0, soflanNoteFrac = 0.0, nBpmJumps = 0, nMineNear = 0;
    const nStops = stopsL.length, nMines = minesL.length;

    if (bpmTl.length >= 2) {
        const btUs = new Float64Array(bpmTl.length);
        const btVal = new Float64Array(bpmTl.length);
        for (let i = 0; i < bpmTl.length; i++) {
            btUs[i] = bpmTl[i][0];
            btVal[i] = clamp(Number(bpmTl[i][1]), 1.0, 1e6);
        }
        const logNb = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const bi = clamp(searchsortedRight(btUs, tUs[i]) - 1, 0, btVal.length - 1);
            logNb[i] = Math.log(btVal[bi]);
        }
        const logNbSorted = Float64Array.from(logNb);
        logNbSorted.sort();
        const medLogB = percentileSorted(logNbSorted, 50);
        bpmSpanLog = Math.min(6.0, percentileSorted(logNbSorted, 98) - percentileSorted(logNbSorted, 2));

        const absRel = new Float64Array(n);
        const posRel = new Float64Array(n);
        const negRel = new Float64Array(n);
        let sofCnt = 0;
        for (let i = 0; i < n; i++) {
            const rl = clamp(logNb[i] - medLogB, -4.0, 4.0);
            const ar = Math.abs(rl);
            absRel[i] = ar;
            if (rl > 0) posRel[i] = rl;
            else negRel[i] = -rl;
            if (ar >= 0.22) sofCnt++;
        }
        soflanNoteFrac = sofCnt / n;
        const sDev = agg(absRel), sFast = agg(posRel), sSlow = agg(negRel);
        for (let ti = 0; ti < T; ti++) {
            const dn = Math.max(1.0, notes1s[ti]);
            scrollDev1s[ti] = sDev[ti] / dn;
            scrollFast1s[ti] = sFast[ti] / dn;
            scrollSlow1s[ti] = sSlow[ti] / dn;
        }
        const jt = [];
        for (let i = 1; i < btVal.length; i++) {
            if (Math.abs(Math.log(btVal[i]) - Math.log(btVal[i - 1])) >= 0.08) {
                jt.push((btUs[i] - t0Us) / 1e6);
            }
        }
        nBpmJumps = jt.length;
        if (nBpmJumps > 0) {
            for (let ti = 0; ti < T; ti++) {
                bpmJumps1s[ti] = searchsortedLeft(jt, clock[ti] + 1e-7) - searchsortedLeft(jt, clock[ti] - 1.0 + 1e-7);
            }
        }
    }

    if (stopsL.length > 0) {
        const stS = new Float64Array(stopsL.length);
        const sdS = new Float64Array(stopsL.length);
        for (let i = 0; i < stopsL.length; i++) {
            stS[i] = (stopsL[i][0] - t0Us) / 1e6;
            sdS[i] = Math.min(10.0, Number(stopsL[i][1]) / 1000.0);
        }
        const csSd = prefixSum(sdS);
        for (let ti = 0; ti < T; ti++) {
            const sr = searchsortedLeft(stS, clock[ti] + 1e-7);
            const sl = searchsortedLeft(stS, clock[ti] - 1.0 + 1e-7);
            stopCnt1s[ti] = sr - sl;
            stopDur1s[ti] = csSd[sr] - csSd[sl];
        }
    }

    if (minesL.length > 0) {
        const mtS = new Float64Array(minesL.length);
        for (let i = 0; i < minesL.length; i++) mtS[i] = (minesL[i][0] - t0Us) / 1e6;
        mtS.sort();
        const nearM = new Float64Array(mtS.length);
        for (let i = 0; i < mtS.length; i++) {
            const pn = searchsortedLeft(t, mtS[i]);
            const dr = pn < n ? Math.abs(t[Math.min(pn, n - 1)] - mtS[i]) : 9.0;
            const dl = pn > 0 ? Math.abs(mtS[i] - t[Math.max(pn - 1, 0)]) : 9.0;
            if (Math.min(dl, dr) <= 0.150) { nearM[i] = 1.0; nMineNear++; }
        }
        const csNm = prefixSum(nearM);
        for (let ti = 0; ti < T; ti++) {
            const mr = searchsortedLeft(mtS, clock[ti] + 1e-7);
            const ml = searchsortedLeft(mtS, clock[ti] - 1.0 + 1e-7);
            mines1s[ti] = mr - ml;
            mineNear1s[ti] = csNm[mr] - csNm[ml];
        }
    }

    cols.push(scrollDev1s, scrollFast1s, scrollSlow1s, bpmJumps1s, stopCnt1s, stopDur1s, mines1s, mineNear1s);
    if (cols.length !== SEC_COMMON_DIM) throw new Error(`sec_common dim mismatch: ${cols.length}`);

    const secCommon = new Float32Array(T * SEC_COMMON_DIM);
    for (let ti = 0; ti < T; ti++) {
        const b = ti * SEC_COMMON_DIM;
        for (let c = 0; c < SEC_COMMON_DIM; c++) secCommon[b + c] = cols[c][ti];
    }

    const patternArgs = shared.pattern && { agg, ragg, rL, rR, keys: agg(keysArr), percentile };
    if (skipEvtGlob) {
        const { secEasy } = buildEasyOutputs({
            ratio, n, tLast, clock, r, futNotesRaw,
            loadRaw1s, loadRaw03s, loadDof1s, loadDof03s, loadNv1s, loadNv03s,
            notes1s, easyRankMult, needEvtGlob: false,
        });
        return { T, secCommon, secEasy, extra: shared.pattern && phaseFeatures(shared.pattern, patternArgs) };
    }

    // ==================== STREAM 2: 24-PRESS EVENT WINDOW ====================
    const jackRc = new Float64Array(n);
    const chainRc = new Float64Array(n);
    const costRc = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const j = clamp((0.175 - dt[i]) / 0.085, 0.0, 1.8);
        const jp = clamp((0.175 - prev[i]) / 0.085, 0.0, 1.8);
        jackRc[i] = j;
        chainRc[i] = j * jp;
        costRc[i] = 1.0 + 0.42 * j + 0.48 * chainRc[i] + (sc[i] ? 0.55 : 0.0) + (gapRc[i] < 0.06 ? 0.12 : 0.0);
    }

    const endList = [];
    for (let i = n - 1; i >= 0; i -= 24) endList.push(i);
    endList.reverse();
    const E = endList.length;
    const end = Int32Array.from(endList);
    const start = new Int32Array(E);
    for (let i = 0; i < E; i++) start[i] = Math.max(0, end[i] - 23);

    const aggE = (v, lo = start, hi = end) => {
        const cs = prefixSum(v);
        const out = new Float64Array(lo.length);
        for (let i = 0; i < lo.length; i++) out[i] = cs[hi[i] + 1] - cs[lo[i]];
        return out;
    };

    const ecols = [];
    const csCostRc = prefixSum(costRc);
    for (const w of [24, 48, 120, 300]) {
        const c1 = new Float64Array(E), c2 = new Float64Array(E), c3 = new Float64Array(E);
        for (let i = 0; i < E; i++) {
            const lo = Math.max(0, end[i] - w + 1);
            const d = t[end[i]] - t[lo] + 0.046;
            c1[i] = (end[i] - lo + 1) / d;
            c2[i] = (csCostRc[end[i] + 1] - csCostRc[lo]) / d;
            c3[i] = (end[i] - lo + 1) / w;
        }
        ecols.push(c1, c2, c3);
    }

    for (const ms of [0.35, 1.0, 3.0, 8.0]) {
        const loadMs = new Float64Array(n);
        const densMs = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const lm = searchsortedLeft(t, t[i] - ms + 1e-6);
            const rmI = searchsortedRight(t, t[i]) - 1;
            loadMs[i] = (csCostRc[rmI + 1] - csCostRc[lm]) / ms;
            densMs[i] = (rmI - lm + 1) / ms;
        }
        ecols.push(maxReduceAt(loadMs, start), maxReduceAt(densMs, start));
    }

    const e21Specs = [
        (i) => sc[i] ? 1.0 : 0.0,
        (i) => sc[i] ? (ch[i] - 1.0) : 0.0,
        (i) => sc[i] ? jackRc[i] : 0.0,
        (i) => jackRc[i],
        (i) => chainRc[i],
        (i) => repeat[i] ? jackRc[i] : 0.0,
        (i) => 1.0 / ch[i],
        (i) => ch[i] >= 4.0 ? 1.0 : 0.0,
        (i) => ch[i] >= 6.0 ? 1.0 : 0.0,
        (i) => ch[i],
        (i) => gapRc[i] < 0.05 ? 1.0 : 0.0,
        (i) => gapRc[i] < 0.088 ? 1.0 : 0.0,
        (i) => gapRc[i] > 0.19 ? 1.0 : 0.0,
        (i) => (dt[i] < 0.12 && prev[i] < 0.12) ? 1.0 : 0.0,
        (i) => (dt[i] < 0.15 && prev[i] < 0.15) ? 1.0 : 0.0,
        (i) => dt[i] < 0.08 ? 1.0 : 0.0,
        (i) => dt[i] < 0.20 ? 1.0 : 0.0,
        (i) => dt[i] < 0.105 ? 1.0 : 0.0,
        (i) => dt[i] < 0.055 ? 1.0 : 0.0,
        (i) => (gapRc[i] < 0.07 && ch[i] <= 2.0) ? 1.0 : 0.0,
        (i) => (gapRc[i] < 0.11 && ch[i] === 1.0) ? 1.0 : 0.0,
    ];
    for (const fn of e21Specs) {
        const a = new Float64Array(n);
        for (let i = 0; i < n; i++) a[i] = fn(i);
        const s = aggE(a);
        for (let i = 0; i < E; i++) s[i] /= 24.0;
        ecols.push(s);
    }

    const lanesE = [];
    for (let key = 0; key < 7; key++) {
        const a = new Float64Array(n);
        for (let i = 0; i < n; i++) if (k[i] === key) a[i] = 1.0 + 0.5 * jackRc[i] + 0.6 * chainRc[i];
        const s = aggE(a);
        lanesE.push(s);
        const div = new Float64Array(E);
        for (let i = 0; i < E; i++) div[i] = s[i] / 24.0;
        ecols.push(div);
    }
    const leBal = new Float64Array(E), leMax = new Float64Array(E), leStd = new Float64Array(E);
    for (let i = 0; i < E; i++) {
        let mx = lanesE[0][i], sum = 0.0;
        for (let key = 0; key < 7; key++) {
            const v = lanesE[key][i];
            if (v > mx) mx = v;
            sum += v;
        }
        const mean = sum / 7.0;
        let vsum = 0.0;
        for (let key = 0; key < 7; key++) { const d = lanesE[key][i] - mean; vsum += d * d; }
        leBal[i] = Math.abs((lanesE[0][i] + lanesE[1][i] + lanesE[2][i]) - (lanesE[4][i] + lanesE[5][i] + lanesE[6][i])) / 24.0;
        leMax[i] = mx / 24.0;
        leStd[i] = Math.sqrt(vsum / 7.0) / 24.0;
    }
    ecols.push(leBal, leMax, leStd, maxReduceAt(chainRc, start));

    const remaining = new Int32Array(E);
    const e52 = new Float64Array(E), e53 = new Float64Array(E), e57 = new Float64Array(E), e58 = new Float64Array(E);
    for (let i = 0; i < E; i++) {
        remaining[i] = n - end[i] - 1;
        e52[i] = end[i] / n;
        e53[i] = remaining[i] === 0 ? 1.0 : 0.0;
        e57[i] = Math.log1p(t[end[i]]);
        const lo18 = searchsortedLeft(t, t[end[i]] - 18.0);
        e58[i] = (csCostRc[end[i] + 1] - csCostRc[lo18]) / 18.0;
    }
    ecols.push(
        e52, e53,
        new Float64Array(E).fill(rankF),
        new Float64Array(E).fill(Math.log1p(meta.changes || 0)),
        new Float64Array(E).fill(Math.log(Math.max(1, n))),
        e57, e58,
    );

    for (const u of [0.16, 0.22, 0.30, 0.45]) {
        const a = new Float64Array(n);
        for (let i = 0; i < n; i++) if (gapRc[i] < u) a[i] = 1.0;
        const s = aggE(a); for (let i = 0; i < E; i++) s[i] /= 24.0;
        ecols.push(s);
    }
    for (const u of [0.24, 0.34, 0.50]) {
        const a = new Float64Array(n);
        for (let i = 0; i < n; i++) if (dt[i] < u) a[i] = 1.0;
        const s = aggE(a); for (let i = 0; i < E; i++) s[i] /= 24.0;
        ecols.push(s);
    }
    const eSpan = new Float64Array(E);
    for (let i = 0; i < E; i++) eSpan[i] = Math.log1p(Math.max(0.0, t[end[i]] - t[start[i]]));
    ecols.push(eSpan);

    const hand = new Int8Array(n);
    for (let i = 0; i < n; i++) hand[i] = k[i] <= 2 ? -1 : (k[i] >= 4 && k[i] <= 6 ? 1 : 0);
    const handAlt = new Float64Array(n);
    for (let i = 1; i < n; i++) if (hand[i] * hand[i - 1] < 0) handAlt[i] = 1.0;
    const div24 = (arr) => { const s = aggE(arr); for (let i = 0; i < E; i++) s[i] /= 24.0; return s; };

    const secI = new Int32Array(E);
    const hardDefE = new Float64Array(E);
    for (let i = 0; i < E; i++) {
        const si = clamp(searchsortedLeft(clock, t[end[i]] - 1e-7), 0, T - 1);
        secI[i] = si;
        hardDefE[i] = hardTrajSstar[si * 3 + 2];
    }
    const uDt42 = new Float64Array(n), uGap25e = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        if (dt[i] < 0.042) uDt42[i] = 1.0;
        if (gapRc[i] < 0.025) uGap25e[i] = 1.0;
    }
    ecols.push(
        div24(handAlt),
        div24(Float64Array.from(lnActiveNote)),
        div24(Float64Array.from(lnIsHead)),
        hardDefE,
        div24(uDt42),
        div24(uGap25e),
        new Float64Array(E).fill(Math.log1p(Math.max(0.0, sHardDof))),
        div24(vm.noteWVib1),
        div24(vm.noteWVib2),
        div24(loadNv),
        div24(loadDof),
        div24(vm.noteHam),
        div24(vm.noteChgJack),
        div24(vm.noteFull67Same),
        new Float64Array(E).fill(invGd),
    );
    if (ecols.length !== EVT_COMMON_DIM) throw new Error(`evt_common dim mismatch: ${ecols.length}`);

    const evtCommon = new Float32Array(E * EVT_COMMON_DIM);
    for (let i = 0; i < E; i++) {
        const b = i * EVT_COMMON_DIM;
        for (let c = 0; c < EVT_COMMON_DIM; c++) evtCommon[b + c] = ecols[c][i];
    }

    const { secEasy, evtEasy, globEasy } = buildEasyOutputs({
        ratio, n, tLast, clock, r, futNotesRaw,
        loadRaw1s, loadRaw03s, loadDof1s, loadDof03s, loadNv1s, loadNv03s,
        notes1s, easyRankMult, remaining, secI, needEvtGlob: true,
    });

    // ==================== STREAM 3: GLOBAL CONTEXT ====================
    const topK = Math.max(3, Math.floor(T / 10));
    const idxOrder = Array.from({ length: T }, (_, i) => i).sort((a, b) => loadRaw1s[a] - loadRaw1s[b]);
    const topIdx = idxOrder.slice(T - topK);
    const meanTop = (arr) => { let s = 0; for (const ti of topIdx) s += arr[ti]; return s / topIdx.length; };

    let k7Cnt = 0, vAll = 0, v1All = 0, v2All = 0;
    for (let i = 0; i < n; i++) {
        if (k[i] < 7) {
            k7Cnt++;
            vAll += vm.noteWVib[i];
            v1All += vm.noteWVib1[i];
            v2All += vm.noteWVib2[i];
        }
    }
    const vibNoteFracAll = k7Cnt ? vAll / k7Cnt : 0.0;
    const vib1NoteFracAll = k7Cnt ? v1All / k7Cnt : 0.0;
    const vib2NoteFracAll = k7Cnt ? v2All / k7Cnt : 0.0;

    let chgSum = 0, jckSum = 0, maxRunAll = 0;
    for (let i = 0; i < vm.rowChgJack.length; i++) {
        chgSum += vm.rowChgJack[i];
        jckSum += vm.rowJack[i];
        if (vm.rowMaxRun[i] > maxRunAll) maxRunAll = vm.rowMaxRun[i];
    }
    const chgJackAll = chgSum / Math.max(1.0, jckSum);

    let maxV67 = 0, maxVibHz = 0;
    for (let ti = 0; ti < T; ti++) {
        if (loadV671s[ti] > maxV67) maxV67 = loadV671s[ti];
        if (vibroHz1s[ti] > maxVibHz) maxVibHz = vibroHz1s[ti];
    }

    const globCommon = new Float32Array(GLOB_COMMON_DIM);
    globCommon.set(hardSumm, 0);
    const gTail = [
        Math.log1p(n),
        durLog,
        rankF,
        invGd,
        invGr,
        Math.log(Math.max(1.0, hardDamage)),
        meta.ln_ratio || 0.0,
        meta.ln_coverage || 0.0,
        meta.scratch_ratio || 0.0,
        Math.log1p(Math.max(0.0, sHardRaw)),
        Math.log1p(Math.max(0.0, sHardDof)),
        Math.log1p(Math.max(0.0, sHardNv)),
        Math.log1p(Math.max(0.0, sHardDofSafe)),
        Math.log1p(Math.max(0.0, percentile(loadRaw1s, 95))),
        Math.log1p(Math.max(0.0, percentile(loadDof1s, 95))),
        Math.log1p(Math.max(0.0, percentile(loadNv1s, 90))),
        Math.log1p(Math.max(0.0, maxV67)),
        vibNoteFracAll,
        vib1NoteFracAll,
        vib2NoteFracAll,
        chgJackAll,
        Math.log1p(maxRunAll),
        Math.log1p(meanTop(uniqMasks1s)),
        meanTop(maskChgRate1s),
        Math.log1p(meanTop(ham1s)),
        meanTop(vibFrac1s),
        Math.log1p(maxVibHz),
        bpmSpanLog,
        soflanNoteFrac,
        Math.log1p(nBpmJumps),
        Math.log1p(nStops),
        Math.log1p(nMines),
        Math.log1p(nMineNear),
        (meta.has_random || gim.has_neg_bpm) ? 1.0 : 0.0,
    ];
    for (let i = 0; i < gTail.length; i++) globCommon[21 + i] = gTail[i];

    let extra;
    if (shared.pattern) {
        const lo = clock.map(x => searchsortedLeft(t, x - 0.3 + 1e-7));
        const load = shared.pattern.load;
        const [hardMJ] = solveHardCritical(agg(load), agg(load, lo).map(x => x / 0.3),
            notes1s, hardDamage, hardRankMult);
        extra = phaseFeatures(shared.pattern, { ...patternArgs, aggE, hardMJ });
    }
    return {
        T, E, extra, secCommon, secEasy, evtCommon, evtEasy, globCommon, globEasy,
        diag: { ratio, vibFrac: vm.vibroShare, bpmSpanLog, rank: rankF, stops: nStops, mines: nMines },
    };
}

export function extractV41Bundle(notes, meta) {
    return extractBundle(notes, meta, "v41");
}

export function extractBundle(notes, meta, version) {
    if (version !== "v41" && version !== "v42") throw new Error("Unsupported feature layout: " + version);
    const n = notes.length;
    const tUs = new Float64Array(n);
    const t = new Float64Array(n);
    const k = new Int32Array(n);
    const s = new Int32Array(n);
    const sc = new Uint8Array(n);
    const t0 = notes[0][0];
    for (let i = 0; i < n; i++) {
        tUs[i] = notes[i][0];
        t[i] = (notes[i][0] - t0) / 1e6;
        k[i] = notes[i][1];
        s[i] = notes[i][3];
        sc[i] = k[i] === 7 ? 1 : 0;
    }

    const totalVal = (meta.total && meta.total > 0) ? meta.total : null;
    const gp = gaugeParams(n, totalVal);
    const ratio = clamp(gp.normal_pg, 0.05, 2.5);
    const hardDamage = gp.hard_damage;
    const [rankF, invGd, invGr, easyRankMult, hardRankMult] = lr2RankPhysics(meta.rank);

    const dt = new Float64Array(n).fill(5.0);
    const prev = new Float64Array(n).fill(5.0);
    const trip = new Float64Array(n).fill(5.0);
    const repeat = new Uint8Array(n);
    for (let lane = 0; lane < 8; lane++) {
        const b = [];
        for (let i = 0; i < n; i++) if (k[i] === lane) b.push(i);
        for (let j = 1; j < b.length; j++) {
            const curI = b[j], prvI = b[j - 1];
            dt[curI] = t[curI] - t[prvI];
            prev[curI] = dt[prvI];
            trip[curI] = prev[prvI];
            if (s[curI] > 0 && s[curI] === s[prvI]) repeat[curI] = 1;
        }
    }

    // Unique timestamps (notes are sorted by tUs)
    const gap = new Float64Array(n);
    const gapRc = new Float64Array(n);
    const ch = new Float64Array(n);
    let grpStart = 0;
    let prevPt = null;
    for (let i = 0; i <= n; i++) {
        if (i === n || t[i] !== t[grpStart]) {
            const cnt = i - grpStart;
            const pt = t[grpStart];
            const g1 = prevPt === null ? (pt - (-1.0)) : (pt - prevPt);
            const g2 = prevPt === null ? (pt - (-5.0)) : (pt - prevPt);
            for (let j = grpStart; j < i; j++) {
                gap[j] = g1;
                gapRc[j] = g2;
                ch[j] = cnt;
            }
            prevPt = pt;
            grpStart = i;
        }
    }

    const vm = analyzeChordMasks(tUs, k);
    const hh = new Float64Array(n);
    const ht = new Float64Array(n);
    const loadRaw = new Float64Array(n);
    const loadNv = new Float64Array(n);
    const loadDof = new Float64Array(n);
    const loadV67 = new Float64Array(n);
    const rhythmDiff = new Float64Array(n);

    for (let i = 0; i < n; i++) {
        hh[i] = Math.max(dt[i], prev[i]);
        ht[i] = Math.max(hh[i], trip[i]);
        const pres = clamp((0.19 - dt[i]) / 0.095, 0.0, 2.0);
        const lr = 1.0 + 0.3 * pres + 0.55 * Math.max(0.0, (0.16 - hh[i]) / 0.09) + (sc[i] ? 0.6 : 0.0);
        loadRaw[i] = lr;
        loadNv[i] = lr * (1.0 - vm.noteWVib[i]);
        loadDof[i] = lr * vm.noteDofScale[i];
        loadV67[i] = lr * vm.noteVibro67[i];
        const prevGap = i === 0 ? gap[n - 1] : gap[i - 1];
        rhythmDiff[i] = clamp(Math.abs(gap[i] - prevGap), 0.0, 0.12);
    }

    const shared = {
        n, tUs, t, k, sc, dt, prev, trip, repeat, gap, gapRc, ch, vm,
        ratio, hardDamage, rankF, invGd, invGr, easyRankMult, hardRankMult,
        hh, ht, loadRaw, loadNv, loadDof, loadV67, rhythmDiff,
    };

    if (version === "v42") {
        const keys = [];
        for (let i = 0; i < n; i++) if (k[i] < 7) keys.push(i);
        const rows = keys.length >= 2 ? groupKeyRows(tUs, k, keys)
            : { rowT: [], rowM: [], rowC: [], noteToRow: [] };
        shared.pattern = patternFeatures(shared, keys.length >= 2 ? keys : [], rows);
    }
    const p0 = extractSinglePhase(notes, meta, 0.0, false, shared);
    const p25 = extractSinglePhase(notes, meta, 0.25, true, shared);
    const p50 = extractSinglePhase(notes, meta, 0.50, true, shared);
    const p75 = extractSinglePhase(notes, meta, 0.75, true, shared);

    const mergeSecFull = (ph) => {
        const out = new Float32Array(ph.T * SEC_FULL_DIM);
        for (let ti = 0; ti < ph.T; ti++) {
            out.set(ph.secCommon.subarray(ti * SEC_COMMON_DIM, (ti + 1) * SEC_COMMON_DIM), ti * SEC_FULL_DIM);
            out.set(ph.secEasy.subarray(ti * SEC_EASY_DIM, (ti + 1) * SEC_EASY_DIM), ti * SEC_FULL_DIM + SEC_COMMON_DIM);
        }
        return out;
    };

    const evtFullRaw = new Float32Array(p0.E * EVT_FULL_DIM);
    for (let i = 0; i < p0.E; i++) {
        evtFullRaw.set(p0.evtCommon.subarray(i * EVT_COMMON_DIM, (i + 1) * EVT_COMMON_DIM), i * EVT_FULL_DIM);
        evtFullRaw.set(p0.evtEasy.subarray(i * EVT_EASY_DIM, (i + 1) * EVT_EASY_DIM), i * EVT_FULL_DIM + EVT_COMMON_DIM);
    }

    const globFull = new Float32Array(GLOB_FULL_DIM);
    globFull.set(p0.globCommon, 0);
    globFull.set(p0.globEasy, GLOB_COMMON_DIM);

    const phases = [p0, p25, p50, p75];
    const base = {
        scPhases: phases.map((ph) => ({
            T: ph.T,
            data: applyTransformFlat(ph.secCommon, ph.T, SEC_COMMON_DIM, SEC_COMMON_LOG_MASK),
        })),
        sfPhases: phases.map((ph) => ({
            T: ph.T,
            data: applyTransformFlat(mergeSecFull(ph), ph.T, SEC_FULL_DIM, SEC_FULL_LOG_MASK),
        })),
        ec: { E: p0.E, data: applyTransformFlat(p0.evtCommon, p0.E, EVT_COMMON_DIM, EVT_COMMON_LOG_MASK) },
        ef: { E: p0.E, data: applyTransformFlat(evtFullRaw, p0.E, EVT_FULL_DIM, EVT_FULL_LOG_MASK) },
        gc: p0.globCommon,
        gf: globFull,
        diag: p0.diag,
    };
    return shared.pattern ? extendBundle(base, phases) : base;
}
