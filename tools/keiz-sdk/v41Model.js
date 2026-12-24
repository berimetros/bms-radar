// Pure JavaScript + WebAssembly SIMD V4.1 / V4.2 Dual-Head (EASY + LR2 HARD) Neural Ensemble Forward Engine.
// Mirrors models_v31.py (FreeConvPeakStream, FreeBiEMAPeakStream, FreeLocalMLPPeakStream,
// FreeDualStreamWrapper) with zero external dependencies.

import { createWasmSimdEngine } from "./v41WasmSimd.js";

const ALPHAS = [0.45, 0.20, 0.05];
const EMA_TAUS = [2.0, 6.0, 16.0];
const EMA_KLEN = 48;

// Precompute O(1) truncated EMA recurrence constants (mathematically identical to K=48 kernel).
const EMA_PARAMS = (() => {
    const out = [];
    for (const tau of EMA_TAUS) {
        const r = Math.exp(-1.0 / tau);
        const rK = Math.pow(r, EMA_KLEN);
        const invM = new Float64Array(EMA_KLEN + 1);
        let sum = 0.0;
        let pw = 1.0;
        for (let len = 1; len <= EMA_KLEN; len++) {
            sum += pw;
            invM[len] = 1.0 / sum;
            pw *= r;
        }
        out.push({ r, rK, invM });
    }
    return out;
})();

function silu(x) {
    return x / (1.0 + Math.exp(-x));
}

function align16(bytes) {
    return (bytes + 15) & ~15;
}

function align4Elems(n) {
    return (n + 3) & ~3;
}

function normZSeqInto(src, T, D, mu, sd, dst) {
    for (let t = 0; t < T; t++) {
        const base = t * D;
        for (let d = 0; d < D; d++) {
            const z = (src[base + d] - mu[d]) / sd[d];
            const az = z < 0 ? -z : z;
            if (az <= 4.5) {
                dst[base + d] = z;
            } else {
                const damped = 4.5 + 2.5 * Math.log1p((az - 4.5) / 2.5);
                dst[base + d] = z >= 0 ? damped : -damped;
            }
        }
    }
}

function normZVecInto(src, D, mu, sd, dst) {
    for (let d = 0; d < D; d++) {
        const z = (src[d] - mu[d]) / sd[d];
        const az = z < 0 ? -z : z;
        if (az <= 4.5) {
            dst[d] = z;
        } else {
            const damped = 4.5 + 2.5 * Math.log1p((az - 4.5) / 2.5);
            dst[d] = z >= 0 ? damped : -damped;
        }
    }
}

function concatNeighborsInto(h, T, C, step, dst) {
    const stride = C * 3;
    for (let t = 0; t < T; t++) {
        const ob = t * stride;
        const cb = t * C;
        dst.set(h.subarray(cb, cb + C), ob);
        if (t >= step) {
            const lb = (t - step) * C;
            dst.set(h.subarray(lb, lb + C), ob + C);
        } else {
            dst.fill(0, ob + C, ob + 2 * C);
        }
        if (t + step < T) {
            const rb = (t + step) * C;
            dst.set(h.subarray(rb, rb + C), ob + 2 * C);
        } else {
            dst.fill(0, ob + 2 * C, ob + stride);
        }
    }
}

// O(1) per-element truncated EMA block using Float64 running sums for zero drift.
function emaBlockInto(h, T, C, fwd, bwd, stateBuf) {
    const g = C / 3;
    const K = EMA_KLEN;
    for (let grp = 0; grp < 3; grp++) {
        const { r, rK, invM } = EMA_PARAMS[grp];
        const cStart = grp * g;
        const cEnd = cStart + g;
        const rC = cEnd - cStart;
        stateBuf.fill(0, 0, rC);

        // Causal (forward)
        for (let t = 0; t < T; t++) {
            const tb = t * C + cStart;
            const winLen = t + 1 < K ? t + 1 : K;
            const im = invM[winLen];
            if (t >= K) {
                const subBase = (t - K) * C + cStart;
                for (let j = 0; j < rC; j++) {
                    const s = r * stateBuf[j] + h[tb + j] - rK * h[subBase + j];
                    stateBuf[j] = s;
                    fwd[tb + j] = s * im;
                }
            } else {
                for (let j = 0; j < rC; j++) {
                    const s = r * stateBuf[j] + h[tb + j];
                    stateBuf[j] = s;
                    fwd[tb + j] = s * im;
                }
            }
        }

        // Anti-causal (backward)
        stateBuf.fill(0, 0, rC);
        for (let t = T - 1; t >= 0; t--) {
            const tb = t * C + cStart;
            const winLen = T - t < K ? T - t : K;
            const im = invM[winLen];
            if (t + K < T) {
                const subBase = (t + K) * C + cStart;
                for (let j = 0; j < rC; j++) {
                    const s = r * stateBuf[j] + h[tb + j] - rK * h[subBase + j];
                    stateBuf[j] = s;
                    bwd[tb + j] = s * im;
                }
            } else {
                for (let j = 0; j < rC; j++) {
                    const s = r * stateBuf[j] + h[tb + j];
                    stateBuf[j] = s;
                    bwd[tb + j] = s * im;
                }
            }
        }
    }
}

// JS fallback linear layers (used only if WASM SIMD is unavailable)
function linearSeqJs(x, T, inDim, W, b, outDim, actSilu, out) {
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
}

function linearVecInto(x, inDim, W, b, outDim, actSilu, out) {
    for (let o = 0; o < outDim; o++) {
        let acc = b ? b[o] : 0.0;
        const wb = o * inDim;
        for (let i = 0; i < inDim; i++) {
            acc += x[i] * W[wb + i];
        }
        out[o] = actSilu ? silu(acc) : acc;
    }
}

function readoutAggregate(yArr, xsArr, T, bias, outHeads) {
    const ml0 = -1e30, ml1 = -1e30, ml2 = -1e30;
    let m0 = ml0, m1 = ml1, m2 = ml2;
    const d0s = new Float32Array(T);
    const d1s = new Float32Array(T);
    const d2s = new Float32Array(T);
    const l0s = new Float32Array(T);
    const l1s = new Float32Array(T);
    const l2s = new Float32Array(T);

    for (let t = 0; t < T; t++) {
        const yb = t * 6;
        const xb = t * 3;

        const d0 = yArr[yb] + xsArr[xb];
        const dc0 = d0 < -10.0 ? -10.0 : (d0 > 16.0 ? 16.0 : d0);
        const l0 = yArr[yb + 1] + dc0 * ALPHAS[0];
        d0s[t] = d0; l0s[t] = l0; if (l0 > m0) m0 = l0;

        const d1 = yArr[yb + 2] + xsArr[xb + 1];
        const dc1 = d1 < -10.0 ? -10.0 : (d1 > 16.0 ? 16.0 : d1);
        const l1 = yArr[yb + 3] + dc1 * ALPHAS[1];
        d1s[t] = d1; l1s[t] = l1; if (l1 > m1) m1 = l1;

        const d2 = yArr[yb + 4] + xsArr[xb + 2];
        const dc2 = d2 < -10.0 ? -10.0 : (d2 > 16.0 ? 16.0 : d2);
        const l2 = yArr[yb + 5] + dc2 * ALPHAS[2];
        d2s[t] = d2; l2s[t] = l2; if (l2 > m2) m2 = l2;
    }

    let se0 = 0, wd0 = 0, se1 = 0, wd1 = 0, se2 = 0, wd2 = 0;
    for (let t = 0; t < T; t++) {
        const e0 = Math.exp(l0s[t] - m0); se0 += e0; wd0 += e0 * d0s[t];
        const e1 = Math.exp(l1s[t] - m1); se1 += e1; wd1 += e1 * d1s[t];
        const e2 = Math.exp(l2s[t] - m2); se2 += e2; wd2 += e2 * d2s[t];
    }
    outHeads[0] = 2.0 * (wd0 / se0) + bias;
    outHeads[1] = 2.0 * (wd1 / se1) + bias;
    outHeads[2] = 2.0 * (wd2 / se2) + bias;
}

// Compute packed linear/conv metadata and total WASM bytes required for weights.
function buildLinearMeta(W, b, outDim, inDim) {
    const s4 = align4Elems(outDim);
    return { W, b, outDim, inDim, s4, wtLen: inDim * s4, bLen: s4, wtPtr: 0, bPtr: 0 };
}

function packStreamDesc(branch, p, prefix) {
    const c1 = p[`${prefix}.in1.bias`].length;
    const C = p[`${prefix}.in2.bias`].length;
    const inDim = p[`${prefix}.in1.weight`].length / c1;
    const desc = {
        branch,
        c1,
        C,
        inDim,
        in1: buildLinearMeta(p[`${prefix}.in1.weight`], p[`${prefix}.in1.bias`], c1, inDim),
        in2: buildLinearMeta(p[`${prefix}.in2.weight`], p[`${prefix}.in2.bias`], C, c1),
        head: buildLinearMeta(p[`${prefix}.readout.head.weight`], p[`${prefix}.readout.head.bias`], 6, C),
        skip: buildLinearMeta(p[`${prefix}.readout.x_skip.weight`], null, 3, inDim),
        bias: p[`${prefix}.readout.bias`][0],
    };

    if (branch === "V4_FreeConv") {
        desc.blocks = [];
        const dilations = [1, 2, 4, 8];
        for (let b = 0; b < 4; b++) {
            const dwW = p[`${prefix}.blocks.${b}.dw.weight`];
            const dwB = p[`${prefix}.blocks.${b}.dw.bias`];
            const gamma = p[`${prefix}.blocks.${b}.gamma`];
            const pw = buildLinearMeta(
                p[`${prefix}.blocks.${b}.pw.weight`],
                p[`${prefix}.blocks.${b}.pw.bias`],
                C,
                C
            );
            desc.blocks.push({
                d: dilations[b],
                dwW,
                dwB,
                gamma,
                pw,
                w0Ptr: 0,
                w1Ptr: 0,
                w2Ptr: 0,
                dwBPtr: 0,
                gPtr: 0,
            });
        }
        desc.localMix = buildLinearMeta(p[`${prefix}.local_mix.weight`], p[`${prefix}.local_mix.bias`], C, C * 3);
    } else if (branch === "V4_FreeBiEMA") {
        desc.merge1 = buildLinearMeta(p[`${prefix}.merge1.weight`], p[`${prefix}.merge1.bias`], C, C * 3);
        desc.gamma1 = p[`${prefix}.gamma1`];
        desc.merge2 = buildLinearMeta(p[`${prefix}.merge2.weight`], p[`${prefix}.merge2.bias`], C, C);
        desc.gamma2 = p[`${prefix}.gamma2`];
        desc.mixNb = buildLinearMeta(p[`${prefix}.mix_nb.weight`], p[`${prefix}.mix_nb.bias`], C, C * 3);
    } else if (branch === "V4_FreeLocalMLP") {
        desc.mix1 = buildLinearMeta(p[`${prefix}.mix1.weight`], p[`${prefix}.mix1.bias`], C, C * 3);
        desc.mix2 = buildLinearMeta(p[`${prefix}.mix2.weight`], p[`${prefix}.mix2.bias`], C, C * 3);
        desc.gamma = p[`${prefix}.gamma`];
    } else {
        throw new Error(`Unknown branch: ${branch}`);
    }
    return desc;
}

function measureStreamBytes(desc) {
    let bytes = 0;
    const addLin = (m) => {
        bytes += align16(m.wtLen * 4) + align16(m.bLen * 4);
    };
    addLin(desc.in1);
    addLin(desc.in2);
    addLin(desc.head);
    addLin(desc.skip);
    if (desc.branch === "V4_FreeConv") {
        for (const blk of desc.blocks) {
            addLin(blk.pw);
            const cBytes = align16(desc.C * 4);
            const gBytes = align16(blk.pw.s4 * 4);
            bytes += cBytes * 4 + gBytes;
        }
        addLin(desc.localMix);
    } else if (desc.branch === "V4_FreeBiEMA") {
        addLin(desc.merge1);
        addLin(desc.merge2);
        addLin(desc.mixNb);
    } else if (desc.branch === "V4_FreeLocalMLP") {
        addLin(desc.mix1);
        addLin(desc.mix2);
    }
    return bytes;
}

function writeLinearToWasm(f32, cursorRef, m) {
    const wtPtr = cursorRef.pos;
    const wtBase = wtPtr >> 2;
    const { W, b, outDim, inDim, s4 } = m;
    for (let i = 0; i < inDim; i++) {
        const dstRow = wtBase + i * s4;
        for (let o = 0; o < outDim; o++) {
            f32[dstRow + o] = W[o * inDim + i];
        }
    }
    cursorRef.pos = align16(wtPtr + m.wtLen * 4);

    const bPtr = cursorRef.pos;
    const bBase = bPtr >> 2;
    if (b) {
        for (let o = 0; o < outDim; o++) f32[bBase + o] = b[o];
    }
    cursorRef.pos = align16(bPtr + m.bLen * 4);

    m.wtPtr = wtPtr;
    m.bPtr = bPtr;
}

function writeStreamToWasm(f32, cursorRef, desc) {
    writeLinearToWasm(f32, cursorRef, desc.in1);
    writeLinearToWasm(f32, cursorRef, desc.in2);
    writeLinearToWasm(f32, cursorRef, desc.head);
    writeLinearToWasm(f32, cursorRef, desc.skip);
    if (desc.branch === "V4_FreeConv") {
        const C = desc.C;
        for (const blk of desc.blocks) {
            writeLinearToWasm(f32, cursorRef, blk.pw);
            const cBytes = align16(C * 4);
            blk.w0Ptr = cursorRef.pos; cursorRef.pos += cBytes;
            blk.w1Ptr = cursorRef.pos; cursorRef.pos += cBytes;
            blk.w2Ptr = cursorRef.pos; cursorRef.pos += cBytes;
            blk.dwBPtr = cursorRef.pos; cursorRef.pos += cBytes;
            const w0b = blk.w0Ptr >> 2;
            const w1b = blk.w1Ptr >> 2;
            const w2b = blk.w2Ptr >> 2;
            const bb = blk.dwBPtr >> 2;
            for (let c = 0; c < C; c++) {
                f32[w0b + c] = blk.dwW[c * 3];
                f32[w1b + c] = blk.dwW[c * 3 + 1];
                f32[w2b + c] = blk.dwW[c * 3 + 2];
                f32[bb + c] = blk.dwB[c];
            }
            blk.gPtr = cursorRef.pos;
            const gb = blk.gPtr >> 2;
            for (let c = 0; c < C; c++) f32[gb + c] = blk.gamma[c];
            cursorRef.pos += align16(blk.pw.s4 * 4);
        }
        writeLinearToWasm(f32, cursorRef, desc.localMix);
    } else if (desc.branch === "V4_FreeBiEMA") {
        writeLinearToWasm(f32, cursorRef, desc.merge1);
        writeLinearToWasm(f32, cursorRef, desc.merge2);
        writeLinearToWasm(f32, cursorRef, desc.mixNb);
    } else if (desc.branch === "V4_FreeLocalMLP") {
        writeLinearToWasm(f32, cursorRef, desc.mix1);
        writeLinearToWasm(f32, cursorRef, desc.mix2);
    }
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

        let totalWeightBytes = 0;
        let maxC = 64;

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
            const secDesc = packStreamDesc(mMeta.branch, params, "sec");
            const evtDesc = packStreamDesc(mMeta.branch, params, "evt");
            if (secDesc.c1 > maxC) maxC = secDesc.c1;
            if (secDesc.C > maxC) maxC = secDesc.C;
            if (evtDesc.c1 > maxC) maxC = evtDesc.c1;
            if (evtDesc.C > maxC) maxC = evtDesc.C;
            totalWeightBytes += measureStreamBytes(secDesc) + measureStreamBytes(evtDesc);

            const entry = { branch: mMeta.branch, weight: mMeta.weight, params, secDesc, evtDesc };
            if (mMeta.task === "easy") this.easy.push(entry);
            else this.hard.push(entry);
        }

        this._maxC = maxC;
        this._emaState = new Float64Array(maxC);
        this._sHeads = new Float32Array(3);
        this._eHeads = new Float32Array(3);
        this._allH = new Float32Array(6);
        this._gnBuf = new Float32Array(Math.max(this.dims.glob_common, this.dims.glob_full));
        this._ctxBuf = new Float32Array(this._gnBuf.length + 6);
        this._g1Buf = new Float32Array(36);
        this._g2Buf = new Float32Array(18);
        this._gOutBuf = new Float32Array(6);
        this._r1Buf = new Float32Array(32);
        this._r2Buf = new Float32Array(16);
        this._rOutBuf = new Float32Array(1);

        // Initialize WASM SIMD engine and pack all model weights into linear memory once
        const initialScratchBytes = 1024 * 1024; // 1 MB default scratch
        const initialPages = Math.ceil((align16(totalWeightBytes) + initialScratchBytes) / 65536);
        const wasm = createWasmSimdEngine(initialPages);
        this._wasm = wasm;
        this._scratchBase = 0;
        this._memF32 = null;

        if (wasm) {
            wasm.ensureBytes(align16(totalWeightBytes) + initialScratchBytes);
            const f32 = new Float32Array(wasm.memory.buffer);
            const cursor = { pos: 0 };
            for (const m of this.hard) {
                writeStreamToWasm(f32, cursor, m.evtDesc);
                writeStreamToWasm(f32, cursor, m.secDesc);
            }
            for (const m of this.easy) {
                writeStreamToWasm(f32, cursor, m.evtDesc);
                writeStreamToWasm(f32, cursor, m.secDesc);
            }
            this._scratchBase = align16(cursor.pos);
            this._memF32 = f32;
        } else {
            // JS fallback scratch arrays (allocated lazily and grown as needed)
            this._jsScratchCap = 0;
        }
    }

    _ensureWasmScratch(maxT, maxInDim) {
        const C = this._maxC;
        const nX = align16(maxT * maxInDim * 4);
        const nH = align16(maxT * C * 4);
        const nCat = align16(maxT * C * 3 * 4);
        const nY = align16(maxT * 6 * 4);
        const nXs = align16(maxT * 3 * 4);

        const base = this._scratchBase;
        const xPtr = base;
        const h1Ptr = xPtr + nX;
        const h2Ptr = h1Ptr + nH;
        const tmpPtr = h2Ptr + nH;
        const bwdPtr = tmpPtr + nH;
        const catPtr = bwdPtr + nH;
        const yPtr = catPtr + nCat;
        const xsPtr = yPtr + nY;
        const endPtr = xsPtr + nXs;

        this._wasm.ensureBytes(endPtr);
        if (this._memF32.buffer !== this._wasm.memory.buffer) {
            this._memF32 = new Float32Array(this._wasm.memory.buffer);
        }
        return { xPtr, h1Ptr, h2Ptr, tmpPtr, bwdPtr, catPtr, yPtr, xsPtr };
    }

    _ensureJsScratch(maxT, maxInDim) {
        const C = this._maxC;
        const need = maxT * Math.max(maxInDim, C * 3);
        if (need <= this._jsScratchCap) return;
        this._jsScratchCap = need;
        this._jx = new Float32Array(maxT * maxInDim);
        this._jh1 = new Float32Array(maxT * C);
        this._jh2 = new Float32Array(maxT * C);
        this._jtmp = new Float32Array(maxT * C);
        this._jbwd = new Float32Array(maxT * C);
        this._jcat = new Float32Array(maxT * C * 3);
        this._jy = new Float32Array(maxT * 6);
        this._jxs = new Float32Array(maxT * 3);
    }

    _encodeStreamWasm(desc, rawData, T, mu, sd, sc, outHeads) {
        const wasm = this._wasm;
        const f32 = this._memF32;
        const { inDim, c1, C } = desc;
        const { xPtr, h1Ptr, h2Ptr, tmpPtr, bwdPtr, catPtr, yPtr, xsPtr } = sc;

        const xView = f32.subarray(xPtr >> 2, (xPtr >> 2) + T * inDim);
        normZSeqInto(rawData, T, inDim, mu, sd, xView);

        // in1 -> h1 (c1), in2 -> h2 (C)
        wasm.gemmWt(xPtr, desc.in1.wtPtr, desc.in1.bPtr, h1Ptr, T, inDim, c1, desc.in1.s4, 1);
        wasm.gemmWt(h1Ptr, desc.in2.wtPtr, desc.in2.bPtr, h2Ptr, T, c1, C, desc.in2.s4, 1);

        let zPtr = h2Ptr;
        if (desc.branch === "V4_FreeConv") {
            let curPtr = h2Ptr;
            let nxtPtr = h1Ptr;
            for (let b = 0; b < 4; b++) {
                const blk = desc.blocks[b];
                wasm.depthwiseConv1dSilu(curPtr, blk.w0Ptr, blk.w1Ptr, blk.w2Ptr, blk.dwBPtr, tmpPtr, T, C, blk.d);
                wasm.gemmWtRezero(tmpPtr, blk.pw.wtPtr, blk.pw.bPtr, curPtr, blk.gPtr, nxtPtr, T, C, C, blk.pw.s4);
                const swp = curPtr; curPtr = nxtPtr; nxtPtr = swp;
            }
            const curView = f32.subarray(curPtr >> 2, (curPtr >> 2) + T * C);
            const catView = f32.subarray(catPtr >> 2, (catPtr >> 2) + T * C * 3);
            concatNeighborsInto(curView, T, C, 1, catView);
            wasm.gemmWt(catPtr, desc.localMix.wtPtr, desc.localMix.bPtr, nxtPtr, T, C * 3, C, desc.localMix.s4, 1);
            zPtr = nxtPtr;
        } else if (desc.branch === "V4_FreeBiEMA") {
            const hLen = T * C;
            const hView = f32.subarray(h2Ptr >> 2, (h2Ptr >> 2) + hLen);
            const fwdView = f32.subarray(tmpPtr >> 2, (tmpPtr >> 2) + hLen);
            const bwdView = f32.subarray(bwdPtr >> 2, (bwdPtr >> 2) + hLen);
            const catView = f32.subarray(catPtr >> 2, (catPtr >> 2) + hLen * 3);

            emaBlockInto(hView, T, C, fwdView, bwdView, this._emaState);
            const stride3 = C * 3;
            for (let t = 0; t < T; t++) {
                const ob = t * stride3;
                const sb = t * C;
                catView.set(hView.subarray(sb, sb + C), ob);
                catView.set(fwdView.subarray(sb, sb + C), ob + C);
                catView.set(bwdView.subarray(sb, sb + C), ob + 2 * C);
            }
            wasm.gemmWt(catPtr, desc.merge1.wtPtr, desc.merge1.bPtr, h1Ptr, T, stride3, C, desc.merge1.s4, 1);
            const m1View = f32.subarray(h1Ptr >> 2, (h1Ptr >> 2) + hLen);
            const g1 = desc.gamma1;
            for (let t = 0; t < T; t++) {
                const tb = t * C;
                for (let c = 0; c < C; c++) m1View[tb + c] = hView[tb + c] + g1[c] * m1View[tb + c];
            }

            emaBlockInto(m1View, T, C, fwdView, bwdView, this._emaState);
            for (let i = 0; i < hLen; i++) fwdView[i] = 0.5 * (fwdView[i] + bwdView[i]);
            wasm.gemmWt(tmpPtr, desc.merge2.wtPtr, desc.merge2.bPtr, h2Ptr, T, C, C, desc.merge2.s4, 1);
            const m2View = f32.subarray(h2Ptr >> 2, (h2Ptr >> 2) + hLen);
            const g2 = desc.gamma2;
            for (let t = 0; t < T; t++) {
                const tb = t * C;
                for (let c = 0; c < C; c++) m2View[tb + c] = m1View[tb + c] + g2[c] * m2View[tb + c];
            }

            concatNeighborsInto(m2View, T, C, 1, catView);
            wasm.gemmWt(catPtr, desc.mixNb.wtPtr, desc.mixNb.bPtr, h1Ptr, T, stride3, C, desc.mixNb.s4, 1);
            zPtr = h1Ptr;
        } else {
            // V4_FreeLocalMLP
            const hLen = T * C;
            const stride3 = C * 3;
            const hView = f32.subarray(h2Ptr >> 2, (h2Ptr >> 2) + hLen);
            const catView = f32.subarray(catPtr >> 2, (catPtr >> 2) + hLen * 3);
            concatNeighborsInto(hView, T, C, 1, catView);
            wasm.gemmWt(catPtr, desc.mix1.wtPtr, desc.mix1.bPtr, h1Ptr, T, stride3, C, desc.mix1.s4, 1);
            const z1View = f32.subarray(h1Ptr >> 2, (h1Ptr >> 2) + hLen);
            concatNeighborsInto(z1View, T, C, 2, catView);
            wasm.gemmWt(catPtr, desc.mix2.wtPtr, desc.mix2.bPtr, tmpPtr, T, stride3, C, desc.mix2.s4, 1);
            const m2View = f32.subarray(tmpPtr >> 2, (tmpPtr >> 2) + hLen);
            const g = desc.gamma;
            for (let t = 0; t < T; t++) {
                const tb = t * C;
                for (let c = 0; c < C; c++) m2View[tb + c] = hView[tb + c] + g[c] * m2View[tb + c];
            }
            zPtr = tmpPtr;
        }

        // Readout heads via WASM GEMM
        wasm.gemmWt(zPtr, desc.head.wtPtr, desc.head.bPtr, yPtr, T, C, 6, desc.head.s4, 0);
        wasm.gemmWt(xPtr, desc.skip.wtPtr, desc.skip.bPtr, xsPtr, T, inDim, 3, desc.skip.s4, 0);

        const yView = f32.subarray(yPtr >> 2, (yPtr >> 2) + T * 6);
        const xsView = f32.subarray(xsPtr >> 2, (xsPtr >> 2) + T * 3);
        readoutAggregate(yView, xsView, T, desc.bias, outHeads);
    }

    _encodeStreamJs(desc, rawData, T, mu, sd, outHeads) {
        const { inDim, c1, C } = desc;
        const x = this._jx, h1 = this._jh1, h2 = this._jh2;
        const tmp = this._jtmp, bwd = this._jbwd, cat = this._jcat;
        const hLen = T * C;
        normZSeqInto(rawData, T, inDim, mu, sd, x);
        linearSeqJs(x, T, inDim, desc.in1.W, desc.in1.b, c1, true, h1);
        linearSeqJs(h1, T, c1, desc.in2.W, desc.in2.b, C, true, h2);

        let z = h2;
        if (desc.branch === "V4_FreeConv") {
            let cur = h2, nxt = h1;
            for (let b = 0; b < 4; b++) {
                const { d, dwW, dwB, gamma, pw } = desc.blocks[b];
                for (let t = 0; t < T; t++) {
                    const tb = t * C;
                    const tl = t - d >= 0 ? (t - d) * C : -1;
                    const tr = t + d < T ? (t + d) * C : -1;
                    for (let c = 0; c < C; c++) {
                        let acc = dwB[c] + cur[tb + c] * dwW[c * 3 + 1];
                        if (tl >= 0) acc += cur[tl + c] * dwW[c * 3];
                        if (tr >= 0) acc += cur[tr + c] * dwW[c * 3 + 2];
                        tmp[tb + c] = silu(acc);
                    }
                }
                linearSeqJs(tmp, T, C, pw.W, pw.b, C, false, nxt);
                for (let t = 0; t < T; t++) {
                    const tb = t * C;
                    for (let c = 0; c < C; c++) nxt[tb + c] = cur[tb + c] + gamma[c] * nxt[tb + c];
                }
                const swp = cur; cur = nxt; nxt = swp;
            }
            concatNeighborsInto(cur, T, C, 1, cat);
            linearSeqJs(cat, T, C * 3, desc.localMix.W, desc.localMix.b, C, true, nxt);
            z = nxt;
        } else if (desc.branch === "V4_FreeBiEMA") {
            emaBlockInto(h2, T, C, tmp, bwd, this._emaState);
            const stride3 = C * 3;
            for (let t = 0; t < T; t++) {
                const ob = t * stride3, sb = t * C;
                cat.set(h2.subarray(sb, sb + C), ob);
                cat.set(tmp.subarray(sb, sb + C), ob + C);
                cat.set(bwd.subarray(sb, sb + C), ob + 2 * C);
            }
            linearSeqJs(cat, T, stride3, desc.merge1.W, desc.merge1.b, C, true, h1);
            for (let t = 0; t < T; t++) {
                const tb = t * C;
                for (let c = 0; c < C; c++) h1[tb + c] = h2[tb + c] + desc.gamma1[c] * h1[tb + c];
            }
            emaBlockInto(h1, T, C, tmp, bwd, this._emaState);
            for (let i = 0; i < hLen; i++) tmp[i] = 0.5 * (tmp[i] + bwd[i]);
            linearSeqJs(tmp, T, C, desc.merge2.W, desc.merge2.b, C, true, h2);
            for (let t = 0; t < T; t++) {
                const tb = t * C;
                for (let c = 0; c < C; c++) h2[tb + c] = h1[tb + c] + desc.gamma2[c] * h2[tb + c];
            }
            concatNeighborsInto(h2, T, C, 1, cat);
            linearSeqJs(cat, T, stride3, desc.mixNb.W, desc.mixNb.b, C, true, h1);
            z = h1;
        } else {
            concatNeighborsInto(h2, T, C, 1, cat);
            linearSeqJs(cat, T, C * 3, desc.mix1.W, desc.mix1.b, C, true, h1);
            concatNeighborsInto(h1, T, C, 2, cat);
            linearSeqJs(cat, T, C * 3, desc.mix2.W, desc.mix2.b, C, true, tmp);
            for (let t = 0; t < T; t++) {
                const tb = t * C;
                for (let c = 0; c < C; c++) tmp[tb + c] = h2[tb + c] + desc.gamma[c] * tmp[tb + c];
            }
            z = tmp;
        }

        linearSeqJs(z, T, C, desc.head.W, desc.head.b, 6, false, this._jy);
        linearSeqJs(x, T, inDim, desc.skip.W, null, 3, false, this._jxs);
        readoutAggregate(this._jy, this._jxs, T, desc.bias, outHeads);
    }

    _fuseDual(sHeads, eHeads, gx, globDim, p) {
        const allH = this._allH;
        allH[0] = sHeads[0]; allH[1] = sHeads[1]; allH[2] = sHeads[2];
        allH[3] = eHeads[0]; allH[4] = eHeads[1]; allH[5] = eHeads[2];
        const hMean = (allH[0] + allH[1] + allH[2] + allH[3] + allH[4] + allH[5]) / 6.0;

        const ctx = this._ctxBuf;
        for (let i = 0; i < globDim; i++) ctx[i] = gx[i];
        for (let i = 0; i < 6; i++) {
            const d = allH[i] - hMean;
            ctx[globDim + i] = d < -4.0 ? -4.0 : (d > 4.0 ? 4.0 : d);
        }
        linearVecInto(ctx, globDim + 6, p["gate_net.0.weight"], p["gate_net.0.bias"], 36, true, this._g1Buf);
        linearVecInto(this._g1Buf, 36, p["gate_net.3.weight"], p["gate_net.3.bias"], 18, true, this._g2Buf);
        linearVecInto(this._g2Buf, 18, p["gate_net.5.weight"], p["gate_net.5.bias"], 6, false, this._gOutBuf);

        const gLogits = this._gOutBuf;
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

        linearVecInto(gx, globDim, p["resid_net.0.weight"], p["resid_net.0.bias"], 32, true, this._r1Buf);
        linearVecInto(this._r1Buf, 32, p["resid_net.3.weight"], p["resid_net.3.bias"], 16, true, this._r2Buf);
        linearVecInto(this._r2Buf, 16, p["resid_net.5.weight"], p["resid_net.5.bias"], 1, false, this._rOutBuf);

        const glW = p["glob_lin.weight"];
        let glOut = 0.0;
        for (let i = 0; i < globDim; i++) glOut += gx[i] * glW[i];

        return base + this._rOutBuf[0] + glOut;
    }

    /**
     * Run full 4-phase × 30-model ensemble on pre-transformed feature bundle.
     */
    predict(features) {
        const { sec_common: scD, sec_full: sfD, evt_common: ecD, evt_full: efD, glob_common: gcD, glob_full: gfD } = this.dims;

        if (features.gc.length !== gcD || features.gf.length !== gfD ||
            features.ec.data.length !== features.ec.E * ecD || features.ef.data.length !== features.ef.E * efD ||
            features.scPhases.some(x => x.data.length !== x.T * scD) ||
            features.sfPhases.some(x => x.data.length !== x.T * sfD)) {
            throw new Error("Feature layout does not match model " + this.version);
        }

        let maxT = Math.max(features.ec.E, features.ef.E);
        for (let i = 0; i < features.scPhases.length; i++) if (features.scPhases[i].T > maxT) maxT = features.scPhases[i].T;
        for (let i = 0; i < features.sfPhases.length; i++) if (features.sfPhases[i].T > maxT) maxT = features.sfPhases[i].T;
        const maxInDim = Math.max(scD, sfD, ecD, efD);

        const useWasm = Boolean(this._wasm);
        const sc = useWasm ? this._ensureWasmScratch(maxT, maxInDim) : null;
        if (!useWasm) this._ensureJsScratch(maxT, maxInDim);

        const gn = this._gnBuf;
        const eHeads = this._eHeads;
        const sHeads = this._sHeads;

        // HARD (15 models × 4 phases)
        let predHard = 0.0;
        for (let mi = 0; mi < this.hard.length; mi++) {
            const m = this.hard[mi];
            const p = m.params;
            normZVecInto(features.gc, gcD, p.norm_g_mu, p.norm_g_sd, gn);
            if (useWasm) {
                this._encodeStreamWasm(m.evtDesc, features.ec.data, features.ec.E, p.norm_e_mu, p.norm_e_sd, sc, eHeads);
            } else {
                this._encodeStreamJs(m.evtDesc, features.ec.data, features.ec.E, p.norm_e_mu, p.norm_e_sd, eHeads);
            }
            let p4 = 0.0;
            for (let ph = 0; ph < features.scPhases.length; ph++) {
                const sph = features.scPhases[ph];
                if (useWasm) {
                    this._encodeStreamWasm(m.secDesc, sph.data, sph.T, p.norm_s_mu, p.norm_s_sd, sc, sHeads);
                } else {
                    this._encodeStreamJs(m.secDesc, sph.data, sph.T, p.norm_s_mu, p.norm_s_sd, sHeads);
                }
                p4 += this._fuseDual(sHeads, eHeads, gn, gcD, p);
            }
            predHard += m.weight * (p4 / features.scPhases.length);
        }

        // EASY (15 models × 4 phases)
        let predEasy = 0.0;
        for (let mi = 0; mi < this.easy.length; mi++) {
            const m = this.easy[mi];
            const p = m.params;
            normZVecInto(features.gf, gfD, p.norm_g_mu, p.norm_g_sd, gn);
            if (useWasm) {
                this._encodeStreamWasm(m.evtDesc, features.ef.data, features.ef.E, p.norm_e_mu, p.norm_e_sd, sc, eHeads);
            } else {
                this._encodeStreamJs(m.evtDesc, features.ef.data, features.ef.E, p.norm_e_mu, p.norm_e_sd, eHeads);
            }
            let p4 = 0.0;
            for (let ph = 0; ph < features.sfPhases.length; ph++) {
                const sph = features.sfPhases[ph];
                if (useWasm) {
                    this._encodeStreamWasm(m.secDesc, sph.data, sph.T, p.norm_s_mu, p.norm_s_sd, sc, sHeads);
                } else {
                    this._encodeStreamJs(m.secDesc, sph.data, sph.T, p.norm_s_mu, p.norm_s_sd, sHeads);
                }
                p4 += this._fuseDual(sHeads, eHeads, gn, gfD, p);
            }
            predEasy += m.weight * (p4 / features.sfPhases.length);
        }

        return { easy: predEasy, hard: predHard };
    }
}
