// Pure JavaScript V4.1 / V4.2 Dual-Head (EASY + LR2 HARD) Neural Ensemble Forward Engine.
// Mirrors models_v31.py (FreeConvPeakStream, FreeBiEMAPeakStream, FreeLocalMLPPeakStream,
// FreeDualStreamWrapper) with zero external dependencies.

const ALPHAS = [0.45, 0.20, 0.05];
const EMA_TAUS = [2.0, 6.0, 16.0];
const EMA_KLEN = 48;

// Build deterministic multi-scale EMA kernels (tau = 2, 6, 16; K = 48)
const EMA_KERNELS = (() => {
    const fwd = [];
    const bwd = [];
    for (const tau of EMA_TAUS) {
        const alpha = 1.0 - Math.exp(-1.0 / tau);
        const kf = new Float32Array(EMA_KLEN);
        let sum = 0;
        for (let i = 0; i < EMA_KLEN; i++) {
            const w = alpha * Math.pow(1.0 - alpha, EMA_KLEN - 1 - i);
            kf[i] = w;
            sum += w;
        }
        const kb = new Float32Array(EMA_KLEN);
        for (let i = 0; i < EMA_KLEN; i++) {
            kf[i] /= sum;
            kb[EMA_KLEN - 1 - i] = kf[i];
        }
        fwd.push(kf);
        bwd.push(kb);
    }
    return { fwd, bwd };
})();

function silu(x) {
    return x / (1.0 + Math.exp(-x));
}

function normZSeq(src, T, D, mu, sd) {
    const out = new Float32Array(T * D);
    for (let t = 0; t < T; t++) {
        const base = t * D;
        for (let d = 0; d < D; d++) {
            const z = (src[base + d] - mu[d]) / sd[d];
            const az = Math.abs(z);
            if (az <= 4.5) {
                out[base + d] = z;
            } else {
                const damped = 4.5 + 2.5 * Math.log1p((az - 4.5) / 2.5);
                out[base + d] = z >= 0 ? damped : -damped;
            }
        }
    }
    return out;
}

function normZVec(src, D, mu, sd) {
    const out = new Float32Array(D);
    for (let d = 0; d < D; d++) {
        const z = (src[d] - mu[d]) / sd[d];
        const az = Math.abs(z);
        if (az <= 4.5) {
            out[d] = z;
        } else {
            const damped = 4.5 + 2.5 * Math.log1p((az - 4.5) / 2.5);
            out[d] = z >= 0 ? damped : -damped;
        }
    }
    return out;
}

// Row-major Linear: x[T, inDim], W[outDim, inDim], b[outDim] -> out[T, outDim]
function linearSeq(x, T, inDim, W, b, outDim, actSilu) {
    const out = new Float32Array(T * outDim);
    for (let t = 0; t < T; t++) {
        const xb = t * inDim;
        const ob = t * outDim;
        for (let o = 0; o < outDim; o++) {
            let acc = b ? b[o] : 0.0;
            const wb = o * inDim;
            for (let i = 0; i < inDim; i++) {
                acc += x[xb + i] * W[wb + i];
            }
            out[ob + o] = actSilu ? silu(acc) : acc;
        }
    }
    return out;
}

function linearVec(x, inDim, W, b, outDim, actSilu) {
    const out = new Float32Array(outDim);
    for (let o = 0; o < outDim; o++) {
        let acc = b ? b[o] : 0.0;
        const wb = o * inDim;
        for (let i = 0; i < inDim; i++) {
            acc += x[i] * W[wb + i];
        }
        out[o] = actSilu ? silu(acc) : acc;
    }
    return out;
}

function concatNeighbors(h, T, C, step) {
    const out = new Float32Array(T * C * 3);
    for (let t = 0; t < T; t++) {
        const ob = t * C * 3;
        out.set(h.subarray(t * C, (t + 1) * C), ob);
        if (t >= step) {
            out.set(h.subarray((t - step) * C, (t - step + 1) * C), ob + C);
        }
        if (t + step < T) {
            out.set(h.subarray((t + step) * C, (t + step + 1) * C), ob + 2 * C);
        }
    }
    return out;
}

function readoutHeads(z, xRaw, T, inDim, C, p, prefix) {
    const headW = p[`${prefix}.readout.head.weight`];
    const headB = p[`${prefix}.readout.head.bias`];
    const skipW = p[`${prefix}.readout.x_skip.weight`];
    const bias = p[`${prefix}.readout.bias`][0];

    // y: [T, 6] -> 3 heads of (d_raw, a)
    const dArr = new Float32Array(T * 3);
    const lArr = new Float32Array(T * 3);
    const maxL = [-1e30, -1e30, -1e30];

    for (let t = 0; t < T; t++) {
        const zb = t * C;
        const xb = t * inDim;
        for (let h = 0; h < 3; h++) {
            let dVal = headB[h * 2];
            let aVal = headB[h * 2 + 1];
            const w0 = h * 2 * C;
            const w1 = (h * 2 + 1) * C;
            for (let c = 0; c < C; c++) {
                const zv = z[zb + c];
                dVal += zv * headW[w0 + c];
                aVal += zv * headW[w1 + c];
            }
            const sw = h * inDim;
            for (let i = 0; i < inDim; i++) {
                dVal += xRaw[xb + i] * skipW[sw + i];
            }
            const dClamp = dVal < -10.0 ? -10.0 : (dVal > 16.0 ? 16.0 : dVal);
            const logit = aVal + dClamp * ALPHAS[h];
            dArr[t * 3 + h] = dVal;
            lArr[t * 3 + h] = logit;
            if (logit > maxL[h]) maxL[h] = logit;
        }
    }

    const heads = new Float32Array(3);
    for (let h = 0; h < 3; h++) {
        let sumExp = 0.0;
        let wSumD = 0.0;
        const ml = maxL[h];
        for (let t = 0; t < T; t++) {
            const e = Math.exp(lArr[t * 3 + h] - ml);
            sumExp += e;
            wSumD += e * dArr[t * 3 + h];
        }
        heads[h] = 2.0 * (wSumD / sumExp) + bias;
    }
    return heads;
}

function encodeFreeConv(x, T, inDim, p, prefix) {
    const c1 = p[`${prefix}.in1.bias`].length;
    const C = p[`${prefix}.in2.bias`].length;
    let h = linearSeq(x, T, inDim, p[`${prefix}.in1.weight`], p[`${prefix}.in1.bias`], c1, true);
    h = linearSeq(h, T, c1, p[`${prefix}.in2.weight`], p[`${prefix}.in2.bias`], C, true);

    const dilations = [1, 2, 4, 8];
    const tmp = new Float32Array(T * C);
    for (let b = 0; b < 4; b++) {
        const d = dilations[b];
        const dwW = p[`${prefix}.blocks.${b}.dw.weight`]; // [C, 1, 3]
        const dwB = p[`${prefix}.blocks.${b}.dw.bias`];
        const pwW = p[`${prefix}.blocks.${b}.pw.weight`]; // [C, C, 1]
        const pwB = p[`${prefix}.blocks.${b}.pw.bias`];
        const gamma = p[`${prefix}.blocks.${b}.gamma`];   // [C]

        // Depthwise dilated Conv1d + SiLU
        for (let t = 0; t < T; t++) {
            const tb = t * C;
            const tl = t - d >= 0 ? (t - d) * C : -1;
            const tr = t + d < T ? (t + d) * C : -1;
            for (let c = 0; c < C; c++) {
                const wb = c * 3;
                let acc = dwB[c] + h[tb + c] * dwW[wb + 1];
                if (tl >= 0) acc += h[tl + c] * dwW[wb];
                if (tr >= 0) acc += h[tr + c] * dwW[wb + 2];
                tmp[tb + c] = silu(acc);
            }
        }
        // Pointwise Conv1d + ReZero residual
        const nextH = new Float32Array(T * C);
        for (let t = 0; t < T; t++) {
            const tb = t * C;
            for (let o = 0; o < C; o++) {
                let acc = pwB[o];
                const wb = o * C;
                for (let i = 0; i < C; i++) {
                    acc += tmp[tb + i] * pwW[wb + i];
                }
                nextH[tb + o] = h[tb + o] + gamma[o] * acc;
            }
        }
        h = nextH;
    }

    const cat = concatNeighbors(h, T, C, 1);
    const z = linearSeq(cat, T, C * 3, p[`${prefix}.local_mix.weight`], p[`${prefix}.local_mix.bias`], C, true);
    return readoutHeads(z, x, T, inDim, C, p, prefix);
}

function emaBlock(h, T, C) {
    const g = C / 3;
    const fwd = new Float32Array(T * C);
    const bwd = new Float32Array(T * C);

    // Precompute mask denominators per tau group (unpadded length T)
    for (let grp = 0; grp < 3; grp++) {
        const kf = EMA_KERNELS.fwd[grp];
        const kb = EMA_KERNELS.bwd[grp];
        const cStart = grp * g;
        const cEnd = cStart + g;

        for (let t = 0; t < T; t++) {
            // Causal: index k in [max(0, K-1-t) .. K-1] maps to src time t - (K - 1 - k)
            const kMinF = Math.max(0, EMA_KLEN - 1 - t);
            let mf = 0.0;
            for (let k = kMinF; k < EMA_KLEN; k++) mf += kf[k];
            const invMf = 1.0 / Math.max(mf, 1e-6);

            // Anti-causal: index k in [0 .. min(K-1, T-1-t)] maps to src time t + k
            const kMaxB = Math.min(EMA_KLEN - 1, T - 1 - t);
            let mb = 0.0;
            for (let k = 0; k <= kMaxB; k++) mb += kb[k];
            const invMb = 1.0 / Math.max(mb, 1e-6);

            const tb = t * C;
            for (let c = cStart; c < cEnd; c++) {
                let sf = 0.0;
                for (let k = kMinF; k < EMA_KLEN; k++) {
                    sf += kf[k] * h[(t - (EMA_KLEN - 1 - k)) * C + c];
                }
                fwd[tb + c] = sf * invMf;

                let sb = 0.0;
                for (let k = 0; k <= kMaxB; k++) {
                    sb += kb[k] * h[(t + k) * C + c];
                }
                bwd[tb + c] = sb * invMb;
            }
        }
    }
    return { fwd, bwd };
}

function encodeFreeBiEMA(x, T, inDim, p, prefix) {
    const c1 = p[`${prefix}.in1.bias`].length;
    const C = p[`${prefix}.in2.bias`].length;
    let h = linearSeq(x, T, inDim, p[`${prefix}.in1.weight`], p[`${prefix}.in1.bias`], c1, true);
    h = linearSeq(h, T, c1, p[`${prefix}.in2.weight`], p[`${prefix}.in2.bias`], C, true);

    const { fwd, bwd } = emaBlock(h, T, C);
    const cat1 = new Float32Array(T * C * 3);
    for (let t = 0; t < T; t++) {
        const ob = t * C * 3;
        const sb = t * C;
        cat1.set(h.subarray(sb, sb + C), ob);
        cat1.set(fwd.subarray(sb, sb + C), ob + C);
        cat1.set(bwd.subarray(sb, sb + C), ob + 2 * C);
    }
    const m1 = linearSeq(cat1, T, C * 3, p[`${prefix}.merge1.weight`], p[`${prefix}.merge1.bias`], C, true);
    const g1 = p[`${prefix}.gamma1`];
    const h1 = new Float32Array(T * C);
    for (let t = 0; t < T; t++) {
        const tb = t * C;
        for (let c = 0; c < C; c++) h1[tb + c] = h[tb + c] + g1[c] * m1[tb + c];
    }

    const { fwd: fwd2, bwd: bwd2 } = emaBlock(h1, T, C);
    const avg2 = new Float32Array(T * C);
    for (let i = 0; i < T * C; i++) avg2[i] = 0.5 * (fwd2[i] + bwd2[i]);
    const m2 = linearSeq(avg2, T, C, p[`${prefix}.merge2.weight`], p[`${prefix}.merge2.bias`], C, true);
    const g2 = p[`${prefix}.gamma2`];
    const h2 = new Float32Array(T * C);
    for (let t = 0; t < T; t++) {
        const tb = t * C;
        for (let c = 0; c < C; c++) h2[tb + c] = h1[tb + c] + g2[c] * m2[tb + c];
    }

    const catNb = concatNeighbors(h2, T, C, 1);
    const z = linearSeq(catNb, T, C * 3, p[`${prefix}.mix_nb.weight`], p[`${prefix}.mix_nb.bias`], C, true);
    return readoutHeads(z, x, T, inDim, C, p, prefix);
}

function encodeFreeLocalMLP(x, T, inDim, p, prefix) {
    const c1 = p[`${prefix}.in1.bias`].length;
    const C = p[`${prefix}.in2.bias`].length;
    let h = linearSeq(x, T, inDim, p[`${prefix}.in1.weight`], p[`${prefix}.in1.bias`], c1, true);
    h = linearSeq(h, T, c1, p[`${prefix}.in2.weight`], p[`${prefix}.in2.bias`], C, true);

    const cat1 = concatNeighbors(h, T, C, 1);
    const z1 = linearSeq(cat1, T, C * 3, p[`${prefix}.mix1.weight`], p[`${prefix}.mix1.bias`], C, true);

    const cat2 = concatNeighbors(z1, T, C, 2);
    const m2 = linearSeq(cat2, T, C * 3, p[`${prefix}.mix2.weight`], p[`${prefix}.mix2.bias`], C, true);
    const gamma = p[`${prefix}.gamma`];
    const z2 = new Float32Array(T * C);
    for (let t = 0; t < T; t++) {
        const tb = t * C;
        for (let c = 0; c < C; c++) z2[tb + c] = h[tb + c] + gamma[c] * m2[tb + c];
    }
    return readoutHeads(z2, x, T, inDim, C, p, prefix);
}

function encodeStream(branch, x, T, inDim, p, prefix) {
    if (branch === "V4_FreeConv") return encodeFreeConv(x, T, inDim, p, prefix);
    if (branch === "V4_FreeBiEMA") return encodeFreeBiEMA(x, T, inDim, p, prefix);
    if (branch === "V4_FreeLocalMLP") return encodeFreeLocalMLP(x, T, inDim, p, prefix);
    throw new Error(`Unknown branch: ${branch}`);
}

function fuseDual(sHeads, eHeads, gx, globDim, p) {
    const allH = new Float32Array(6);
    allH[0] = sHeads[0]; allH[1] = sHeads[1]; allH[2] = sHeads[2];
    allH[3] = eHeads[0]; allH[4] = eHeads[1]; allH[5] = eHeads[2];
    const hMean = (allH[0] + allH[1] + allH[2] + allH[3] + allH[4] + allH[5]) / 6.0;

    const ctx = new Float32Array(globDim + 6);
    ctx.set(gx, 0);
    for (let i = 0; i < 6; i++) {
        const d = allH[i] - hMean;
        ctx[globDim + i] = d < -4.0 ? -4.0 : (d > 4.0 ? 4.0 : d);
    }
    let g = linearVec(ctx, globDim + 6, p["gate_net.0.weight"], p["gate_net.0.bias"], 36, true);
    g = linearVec(g, 36, p["gate_net.3.weight"], p["gate_net.3.bias"], 18, true);
    const gLogits = linearVec(g, 18, p["gate_net.5.weight"], p["gate_net.5.bias"], 6, false);

    let maxG = gLogits[0];
    for (let i = 1; i < 6; i++) if (gLogits[i] > maxG) maxG = gLogits[i];
    let sumExp = 0.0;
    let weighted = 0.0;
    for (let i = 0; i < 6; i++) {
        const e = Math.exp(gLogits[i] - maxG);
        sumExp += e;
        weighted += e * allH[i];
    }
    const base = weighted / sumExp;

    let r = linearVec(gx, globDim, p["resid_net.0.weight"], p["resid_net.0.bias"], 32, true);
    r = linearVec(r, 32, p["resid_net.3.weight"], p["resid_net.3.bias"], 16, true);
    const rOut = linearVec(r, 16, p["resid_net.5.weight"], p["resid_net.5.bias"], 1, false)[0];

    const glW = p["glob_lin.weight"];
    let glOut = 0.0;
    for (let i = 0; i < globDim; i++) glOut += gx[i] * glW[i];

    return base + rOut + glOut;
}

export class V41Ensemble {
    constructor(arrayBuffer) {
        const dv = new DataView(arrayBuffer);
        const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
        if (magic !== "V41W") throw new Error(`Invalid V41W weight file magic: ${magic}`);
        const headerLen = dv.getUint32(4, true);
        const headerBytes = new Uint8Array(arrayBuffer, 8, headerLen);
        const manifest = JSON.parse(new TextDecoder("utf-8").decode(headerBytes));
        const payloadOff = 8 + headerLen;

        this.version = manifest.version;
        this.dims = manifest.dims;
        this.easy = [];
        this.hard = [];

        for (const mMeta of manifest.models) {
            const params = {};
            for (const t of mMeta.tensors) {
                const shape = t.s;
                let numel = 1;
                for (const d of shape) numel *= d;
                const off = payloadOff + t.o;
                if (t.q === 0) {
                    params[t.n] = new Float32Array(arrayBuffer, off, numel);
                } else {
                    const outDim = shape[0];
                    const inDim = numel / outDim;
                    const scales = new Float32Array(arrayBuffer, off, outDim);
                    const q = new Int8Array(arrayBuffer, off + outDim * 4, numel);
                    const f32 = new Float32Array(numel);
                    for (let o = 0; o < outDim; o++) {
                        const s = scales[o];
                        const row = o * inDim;
                        for (let i = 0; i < inDim; i++) f32[row + i] = q[row + i] * s;
                    }
                    params[t.n] = f32;
                }
            }
            const entry = { branch: mMeta.branch, weight: mMeta.weight, params };
            if (mMeta.task === "easy") this.easy.push(entry);
            else this.hard.push(entry);
        }
    }

    /**
     * Run full 4-phase × 30-model ensemble on pre-transformed feature bundle.
     * features = {
     *   scPhases: [{ data: Float32Array, T }], // 4 phases of sec_common (dim 151 or 170)
     *   sfPhases: [{ data: Float32Array, T }], // 4 phases of sec_full   (dim 188 or 207)
     *   ec: { data: Float32Array, E },         // evt_common (dim 82 or 92)
     *   ef: { data: Float32Array, E },         // evt_full   (dim 88 or 98)
     *   gc: Float32Array,                      // glob_common (dim 55 or 74)
     *   gf: Float32Array,                      // glob_full   (dim 87 or 106)
     * }
     */
    predict(features) {
        const { sec_common: scD, sec_full: sfD, evt_common: ecD, evt_full: efD, glob_common: gcD, glob_full: gfD } = this.dims;

        if (features.gc.length !== gcD || features.gf.length !== gfD ||
            features.ec.data.length !== features.ec.E * ecD || features.ef.data.length !== features.ef.E * efD ||
            features.scPhases.some(x => x.data.length !== x.T * scD) ||
            features.sfPhases.some(x => x.data.length !== x.T * sfD)) {
            throw new Error("Feature layout does not match model " + this.version);
        }
        // HARD (15 models × 4 phases)
        let predHard = 0.0;
        for (const m of this.hard) {
            const p = m.params;
            const en = normZSeq(features.ec.data, features.ec.E, ecD, p.norm_e_mu, p.norm_e_sd);
            const gn = normZVec(features.gc, gcD, p.norm_g_mu, p.norm_g_sd);
            const eHeads = encodeStream(m.branch, en, features.ec.E, ecD, p, "evt");
            let p4 = 0.0;
            for (let ph = 0; ph < features.scPhases.length; ph++) {
                const sph = features.scPhases[ph];
                const sn = normZSeq(sph.data, sph.T, scD, p.norm_s_mu, p.norm_s_sd);
                const sHeads = encodeStream(m.branch, sn, sph.T, scD, p, "sec");
                p4 += fuseDual(sHeads, eHeads, gn, gcD, p);
            }
            predHard += m.weight * (p4 / features.scPhases.length);
        }

        // EASY (15 models × 4 phases)
        let predEasy = 0.0;
        for (const m of this.easy) {
            const p = m.params;
            const en = normZSeq(features.ef.data, features.ef.E, efD, p.norm_e_mu, p.norm_e_sd);
            const gn = normZVec(features.gf, gfD, p.norm_g_mu, p.norm_g_sd);
            const eHeads = encodeStream(m.branch, en, features.ef.E, efD, p, "evt");
            let p4 = 0.0;
            for (let ph = 0; ph < features.sfPhases.length; ph++) {
                const sph = features.sfPhases[ph];
                const sn = normZSeq(sph.data, sph.T, sfD, p.norm_s_mu, p.norm_s_sd);
                const sHeads = encodeStream(m.branch, sn, sph.T, sfD, p, "sec");
                p4 += fuseDual(sHeads, eHeads, gn, gfD, p);
            }
            predEasy += m.weight * (p4 / features.sfPhases.length);
        }

        return { easy: predEasy, hard: predHard };
    }
}
