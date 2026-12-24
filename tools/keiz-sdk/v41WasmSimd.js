// Minimal pure-JS WebAssembly SIMD bytecode generator for V4.1 / V4.2 inference.
// Zero external dependencies; returns null if WASM SIMD is unsupported.

const VAL_I32 = 0x7f;
const VAL_F32 = 0x7d;
const VAL_V128 = 0x7b;
const VOID = 0x40;

const OP = {
    BLOCK: 0x02,
    LOOP: 0x03,
    IF: 0x04,
    ELSE: 0x05,
    END: 0x0b,
    BR: 0x0c,
    BR_IF: 0x0d,
    CALL: 0x10,
    LOCAL_GET: 0x20,
    LOCAL_SET: 0x21,
    LOCAL_TEE: 0x22,
    F32_LOAD: 0x2a,
    F32_STORE: 0x38,
    I32_CONST: 0x41,
    F32_CONST: 0x43,
    I32_EQZ: 0x45,
    I32_EQ: 0x46,
    I32_NE: 0x47,
    I32_LT_S: 0x48,
    I32_GT_S: 0x4a,
    I32_LE_S: 0x4c,
    I32_GE_S: 0x4e,
    I32_ADD: 0x6a,
    I32_SUB: 0x6b,
    I32_MUL: 0x6c,
    I32_AND: 0x71,
    I32_OR: 0x72,
    I32_SHL: 0x74,
    I32_SHR_U: 0x76,
    F32_ADD: 0x92,
    F32_SUB: 0x93,
    F32_MUL: 0x94,
    F32_DIV: 0x95,
    SIMD: 0xfd,
};

const SIMD = {
    V128_LOAD: 0x00,
    V128_LOAD32_SPLAT: 0x09,
    V128_STORE: 0x0b,
    V128_CONST: 0x0c,
    I32X4_SPLAT: 0x11,
    F32X4_SPLAT: 0x13,
    F32X4_EXTRACT_LANE: 0x1f,
    F32X4_NEAREST: 0x6a,
    I32X4_SHL: 0xab,
    I32X4_ADD: 0xae,
    F32X4_NEG: 0xe1,
    F32X4_ADD: 0xe4,
    F32X4_SUB: 0xe5,
    F32X4_MUL: 0xe6,
    F32X4_DIV: 0xe7,
    F32X4_MIN: 0xe8,
    F32X4_MAX: 0xe9,
    I32X4_TRUNC_SAT_F32X4_S: 0xf8,
    F32X4_CONVERT_I32X4_S: 0xfa,
};

function uleb(n) {
    const out = [];
    let v = n >>> 0;
    do {
        let b = v & 0x7f;
        v >>>= 7;
        if (v !== 0) b |= 0x80;
        out.push(b);
    } while (v !== 0);
    return out;
}

function sleb(n) {
    const out = [];
    let v = n | 0;
    let more = true;
    while (more) {
        let b = v & 0x7f;
        v >>= 7;
        if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
            more = false;
        } else {
            b |= 0x80;
        }
        out.push(b);
    }
    return out;
}

function f32Bytes(val) {
    const ab = new ArrayBuffer(4);
    new DataView(ab).setFloat32(0, val, true);
    return Array.from(new Uint8Array(ab));
}

function f32x4ConstBytes(val) {
    const b = f32Bytes(val);
    return b.concat(b, b, b);
}

function i32x4ConstBytes(val) {
    const ab = new ArrayBuffer(4);
    new DataView(ab).setInt32(0, val | 0, true);
    const b = Array.from(new Uint8Array(ab));
    return b.concat(b, b, b);
}

function strBytes(s) {
    const enc = new TextEncoder().encode(s);
    return uleb(enc.length).concat(Array.from(enc));
}

function section(id, payload) {
    return [id, ...uleb(payload.length), ...payload];
}

class CodeBuilder {
    constructor() {
        this.b = [];
    }
    emit(...bytes) {
        for (let i = 0; i < bytes.length; i++) this.b.push(bytes[i]);
    }
    simd(subOp, ...rest) {
        this.b.push(OP.SIMD, ...uleb(subOp));
        for (let i = 0; i < rest.length; i++) this.b.push(rest[i]);
    }
    localGet(i) { this.emit(OP.LOCAL_GET, ...uleb(i)); }
    localSet(i) { this.emit(OP.LOCAL_SET, ...uleb(i)); }
    localTee(i) { this.emit(OP.LOCAL_TEE, ...uleb(i)); }
    i32Const(v) { this.emit(OP.I32_CONST, ...sleb(v)); }
    f32Const(v) { this.emit(OP.F32_CONST, ...f32Bytes(v)); }
    f32Load(off = 0) { this.emit(OP.F32_LOAD, 2, ...uleb(off)); }
    f32Store(off = 0) { this.emit(OP.F32_STORE, 2, ...uleb(off)); }
    v128Load(off = 0) { this.simd(SIMD.V128_LOAD, 2, ...uleb(off)); }
    v128Load32Splat(off = 0) { this.simd(SIMD.V128_LOAD32_SPLAT, 2, ...uleb(off)); }
    v128Store(off = 0) { this.simd(SIMD.V128_STORE, 2, ...uleb(off)); }
    v128ConstF32(v) { this.simd(SIMD.V128_CONST, ...f32x4ConstBytes(v)); }
    v128ConstI32(v) { this.simd(SIMD.V128_CONST, ...i32x4ConstBytes(v)); }
    extractLane(lane) { this.simd(SIMD.F32X4_EXTRACT_LANE, lane); }
    call(fnIdx) { this.emit(OP.CALL, ...uleb(fnIdx)); }
    block() { this.emit(OP.BLOCK, VOID); }
    loop() { this.emit(OP.LOOP, VOID); }
    if_() { this.emit(OP.IF, VOID); }
    else_() { this.emit(OP.ELSE); }
    end() { this.emit(OP.END); }
    br(depth) { this.emit(OP.BR, ...uleb(depth)); }
    brIf(depth) { this.emit(OP.BR_IF, ...uleb(depth)); }
}

function encodeLocals(groups) {
    const out = [...uleb(groups.length)];
    for (const [count, type] of groups) {
        out.push(...uleb(count), type);
    }
    return out;
}

function encodeFuncBody(localGroups, cb) {
    const body = [...encodeLocals(localGroups), ...cb.b, OP.END];
    return [...uleb(body.length), ...body];
}

// fn 0: silu_f32x4(x: v128) -> v128
// Computes x / (1 + exp(-x)) with Cody-Waite range reduction and degree-6 Taylor polynomial.
function buildSiluF32x4() {
    const cb = new CodeBuilder();
    // params: 0=x (v128)
    // locals: 1=z (v128), 2=n (v128), 3=r (v128), 4=p (v128)
    // z = clamp(-x, -88, 88)
    cb.localGet(0);
    cb.simd(SIMD.F32X4_NEG);
    cb.v128ConstF32(-88.0);
    cb.simd(SIMD.F32X4_MAX);
    cb.v128ConstF32(88.0);
    cb.simd(SIMD.F32X4_MIN);
    cb.localTee(1);

    // n = nearest(z * LOG2E)
    cb.v128ConstF32(1.4426950408889634);
    cb.simd(SIMD.F32X4_MUL);
    cb.simd(SIMD.F32X4_NEAREST);
    cb.localSet(2);

    // r = (z - n * LN2_HI) - n * LN2_LO
    cb.localGet(1);
    cb.localGet(2);
    cb.v128ConstF32(0.693145751953125);
    cb.simd(SIMD.F32X4_MUL);
    cb.simd(SIMD.F32X4_SUB);
    cb.localGet(2);
    cb.v128ConstF32(1.428606765330187e-6);
    cb.simd(SIMD.F32X4_MUL);
    cb.simd(SIMD.F32X4_SUB);
    cb.localSet(3);

    // Horner polynomial for exp(r)
    cb.v128ConstF32(1.0 / 720.0);
    cb.localGet(3); cb.simd(SIMD.F32X4_MUL); cb.v128ConstF32(1.0 / 120.0); cb.simd(SIMD.F32X4_ADD);
    cb.localGet(3); cb.simd(SIMD.F32X4_MUL); cb.v128ConstF32(1.0 / 24.0);  cb.simd(SIMD.F32X4_ADD);
    cb.localGet(3); cb.simd(SIMD.F32X4_MUL); cb.v128ConstF32(1.0 / 6.0);   cb.simd(SIMD.F32X4_ADD);
    cb.localGet(3); cb.simd(SIMD.F32X4_MUL); cb.v128ConstF32(0.5);         cb.simd(SIMD.F32X4_ADD);
    cb.localGet(3); cb.simd(SIMD.F32X4_MUL); cb.v128ConstF32(1.0);         cb.simd(SIMD.F32X4_ADD);
    cb.localGet(3); cb.simd(SIMD.F32X4_MUL); cb.v128ConstF32(1.0);         cb.simd(SIMD.F32X4_ADD);
    cb.localSet(4);

    // scale = ((trunc_sat_s(n) + 127) << 23) (bitcast to f32x4)
    // exp(z) = p * scale
    // return x / (1 + exp(z))
    cb.localGet(0); // numerator: x
    cb.v128ConstF32(1.0);
    cb.localGet(4);
    cb.localGet(2);
    cb.simd(SIMD.I32X4_TRUNC_SAT_F32X4_S);
    cb.v128ConstI32(127);
    cb.simd(SIMD.I32X4_ADD);
    cb.i32Const(23);
    cb.simd(SIMD.I32X4_SHL);
    cb.simd(SIMD.F32X4_MUL);
    cb.simd(SIMD.F32X4_ADD);
    cb.simd(SIMD.F32X4_DIV);

    return encodeFuncBody([[4, VAL_V128]], cb);
}

// Helper: store a v128 vector to outBase + o*4, optionally applying silu, handling tail o+4 > outDim.
function emitStoreVec(cb, vecLocal, rowOutPtrLocal, oLocal, outDimLocal, applySiluLocal, tempVecLocal) {
    if (applySiluLocal !== null) {
        cb.localGet(applySiluLocal);
        cb.if_();
        cb.localGet(vecLocal);
        cb.call(0);
        cb.localSet(tempVecLocal);
        cb.else_();
        cb.localGet(vecLocal);
        cb.localSet(tempVecLocal);
        cb.end();
    } else {
        cb.localGet(vecLocal);
        cb.localSet(tempVecLocal);
    }

    // if (o + 4 <= outDim) v128.store else lane-by-lane store
    cb.localGet(oLocal);
    cb.i32Const(4);
    cb.emit(OP.I32_ADD);
    cb.localGet(outDimLocal);
    cb.emit(OP.I32_LE_S);
    cb.if_();
    cb.localGet(rowOutPtrLocal);
    cb.localGet(oLocal);
    cb.i32Const(2);
    cb.emit(OP.I32_SHL);
    cb.emit(OP.I32_ADD);
    cb.localGet(tempVecLocal);
    cb.v128Store(0);
    cb.else_();
    for (let lane = 0; lane < 4; lane++) {
        cb.localGet(oLocal);
        if (lane > 0) {
            cb.i32Const(lane);
            cb.emit(OP.I32_ADD);
        }
        cb.localGet(outDimLocal);
        cb.emit(OP.I32_LT_S);
        cb.if_();
        cb.localGet(rowOutPtrLocal);
        cb.localGet(oLocal);
        cb.i32Const(2);
        cb.emit(OP.I32_SHL);
        cb.emit(OP.I32_ADD);
        cb.localGet(tempVecLocal);
        cb.extractLane(lane);
        cb.f32Store(lane * 4);
        cb.end();
    }
    cb.end();
}

// fn 1: gemm_wt(aPtr, wtPtr, bPtr, outPtr, T, inDim, outDim, outStride4, applySilu)
// Params 0..8 (all i32)
// 4x8 register-tiled f32x4 GEMM over transposed weights WT[inDim, outStride4].
function buildGemmWt() {
    const cb = new CodeBuilder();
    // Params:
    const aPtr = 0, wtPtr = 1, bPtr = 2, outPtr = 3, T = 4, inDim = 5, outDim = 6, outStride4 = 7, applySilu = 8;
    // i32 locals (9..23): 15 locals
    const t = 9, o = 10, k = 11, inBytes = 12, outBytes = 13, wtStrideBytes = 14;
    const a0 = 15, a1 = 16, a2 = 17, a3 = 18;
    const r0 = 19, r1 = 20, r2 = 21, r3 = 22, wtCol = 23;
    // v128 locals (24..37): 14 locals
    const c00 = 24, c01 = 25, c10 = 26, c11 = 27, c20 = 28, c21 = 29, c30 = 30, c31 = 31;
    const w0 = 32, w1 = 33, av = 34, b0 = 35, b1 = 36, tmpV = 37;

    // inBytes = inDim << 2; outBytes = outDim << 2; wtStrideBytes = outStride4 << 2
    cb.localGet(inDim); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(inBytes);
    cb.localGet(outDim); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(outBytes);
    cb.localGet(outStride4); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(wtStrideBytes);

    // t = 0
    cb.i32Const(0); cb.localSet(t);

    // === 4-row loop: while (t + 4 <= T) ===
    cb.block();
    cb.loop();
    cb.localGet(t); cb.i32Const(4); cb.emit(OP.I32_ADD); cb.localGet(T); cb.emit(OP.I32_GT_S); cb.brIf(1);

    // a0..a3 pointers
    cb.localGet(aPtr); cb.localGet(t); cb.localGet(inBytes); cb.emit(OP.I32_MUL); cb.emit(OP.I32_ADD); cb.localTee(a0);
    cb.localGet(inBytes); cb.emit(OP.I32_ADD); cb.localTee(a1);
    cb.localGet(inBytes); cb.emit(OP.I32_ADD); cb.localTee(a2);
    cb.localGet(inBytes); cb.emit(OP.I32_ADD); cb.localSet(a3);

    // r0..r3 pointers
    cb.localGet(outPtr); cb.localGet(t); cb.localGet(outBytes); cb.emit(OP.I32_MUL); cb.emit(OP.I32_ADD); cb.localTee(r0);
    cb.localGet(outBytes); cb.emit(OP.I32_ADD); cb.localTee(r1);
    cb.localGet(outBytes); cb.emit(OP.I32_ADD); cb.localTee(r2);
    cb.localGet(outBytes); cb.emit(OP.I32_ADD); cb.localSet(r3);

    cb.i32Const(0); cb.localSet(o);

    // --- 4x8 col loop: while (o + 8 <= outStride4) ---
    cb.block();
    cb.loop();
    cb.localGet(o); cb.i32Const(8); cb.emit(OP.I32_ADD); cb.localGet(outStride4); cb.emit(OP.I32_GT_S); cb.brIf(1);

    // Load bias[o..o+3], bias[o+4..o+7]
    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(0); cb.localTee(b0); cb.localTee(c00); cb.localTee(c10); cb.localTee(c20); cb.localSet(c30);
    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(16); cb.localTee(b1); cb.localTee(c01); cb.localTee(c11); cb.localTee(c21); cb.localSet(c31);

    cb.localGet(wtPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.i32Const(0); cb.localSet(k);

    cb.block();
    cb.loop();
    cb.localGet(k); cb.localGet(inDim); cb.emit(OP.I32_GE_S); cb.brIf(1);

    cb.localGet(wtCol); cb.v128Load(0); cb.localSet(w0);
    cb.localGet(wtCol); cb.v128Load(16); cb.localSet(w1);

    const emitRowFma = (aRowPtr, acc0, acc1) => {
        cb.localGet(aRowPtr); cb.localGet(k); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
        cb.v128Load32Splat(0); cb.localSet(av);
        cb.localGet(acc0); cb.localGet(av); cb.localGet(w0); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD); cb.localSet(acc0);
        cb.localGet(acc1); cb.localGet(av); cb.localGet(w1); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD); cb.localSet(acc1);
    };
    emitRowFma(a0, c00, c01);
    emitRowFma(a1, c10, c11);
    emitRowFma(a2, c20, c21);
    emitRowFma(a3, c30, c31);

    cb.localGet(wtCol); cb.localGet(wtStrideBytes); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.localGet(k); cb.i32Const(1); cb.emit(OP.I32_ADD); cb.localSet(k);
    cb.br(0);
    cb.end();
    cb.end();

    // Store c00..c30 at o, and c01..c31 at o+4
    const storePair = (rowPtr, acc0, acc1) => {
        emitStoreVec(cb, acc0, rowPtr, o, outDim, applySilu, tmpV);
        cb.localGet(o); cb.i32Const(4); cb.emit(OP.I32_ADD); cb.localSet(o);
        emitStoreVec(cb, acc1, rowPtr, o, outDim, applySilu, tmpV);
        cb.localGet(o); cb.i32Const(4); cb.emit(OP.I32_SUB); cb.localSet(o);
    };
    storePair(r0, c00, c01);
    storePair(r1, c10, c11);
    storePair(r2, c20, c21);
    storePair(r3, c30, c31);

    cb.localGet(o); cb.i32Const(8); cb.emit(OP.I32_ADD); cb.localSet(o);
    cb.br(0);
    cb.end();
    cb.end();

    // --- 4x4 tail col if (o < outStride4) ---
    cb.localGet(o); cb.localGet(outStride4); cb.emit(OP.I32_LT_S);
    cb.if_();
    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(0); cb.localTee(c00); cb.localTee(c10); cb.localTee(c20); cb.localSet(c30);
    cb.localGet(wtPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.i32Const(0); cb.localSet(k);
    cb.block();
    cb.loop();
    cb.localGet(k); cb.localGet(inDim); cb.emit(OP.I32_GE_S); cb.brIf(1);
    cb.localGet(wtCol); cb.v128Load(0); cb.localSet(w0);
    const emitRowFma4 = (aRowPtr, acc0) => {
        cb.localGet(aRowPtr); cb.localGet(k); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
        cb.v128Load32Splat(0); cb.localGet(w0); cb.simd(SIMD.F32X4_MUL);
        cb.localGet(acc0); cb.simd(SIMD.F32X4_ADD); cb.localSet(acc0);
    };
    emitRowFma4(a0, c00);
    emitRowFma4(a1, c10);
    emitRowFma4(a2, c20);
    emitRowFma4(a3, c30);
    cb.localGet(wtCol); cb.localGet(wtStrideBytes); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.localGet(k); cb.i32Const(1); cb.emit(OP.I32_ADD); cb.localSet(k);
    cb.br(0);
    cb.end();
    cb.end();
    emitStoreVec(cb, c00, r0, o, outDim, applySilu, tmpV);
    emitStoreVec(cb, c10, r1, o, outDim, applySilu, tmpV);
    emitStoreVec(cb, c20, r2, o, outDim, applySilu, tmpV);
    emitStoreVec(cb, c30, r3, o, outDim, applySilu, tmpV);
    cb.end();

    cb.localGet(t); cb.i32Const(4); cb.emit(OP.I32_ADD); cb.localSet(t);
    cb.br(0);
    cb.end();
    cb.end();

    // === Remaining 1-row loop: while (t < T) ===
    cb.block();
    cb.loop();
    cb.localGet(t); cb.localGet(T); cb.emit(OP.I32_GE_S); cb.brIf(1);

    cb.localGet(aPtr); cb.localGet(t); cb.localGet(inBytes); cb.emit(OP.I32_MUL); cb.emit(OP.I32_ADD); cb.localSet(a0);
    cb.localGet(outPtr); cb.localGet(t); cb.localGet(outBytes); cb.emit(OP.I32_MUL); cb.emit(OP.I32_ADD); cb.localSet(r0);
    cb.i32Const(0); cb.localSet(o);

    cb.block();
    cb.loop();
    cb.localGet(o); cb.i32Const(8); cb.emit(OP.I32_ADD); cb.localGet(outStride4); cb.emit(OP.I32_GT_S); cb.brIf(1);
    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(0); cb.localSet(c00);
    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(16); cb.localSet(c01);
    cb.localGet(wtPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.i32Const(0); cb.localSet(k);
    cb.block();
    cb.loop();
    cb.localGet(k); cb.localGet(inDim); cb.emit(OP.I32_GE_S); cb.brIf(1);
    cb.localGet(a0); cb.localGet(k); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load32Splat(0); cb.localSet(av);
    cb.localGet(c00); cb.localGet(av); cb.localGet(wtCol); cb.v128Load(0); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD); cb.localSet(c00);
    cb.localGet(c01); cb.localGet(av); cb.localGet(wtCol); cb.v128Load(16); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD); cb.localSet(c01);
    cb.localGet(wtCol); cb.localGet(wtStrideBytes); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.localGet(k); cb.i32Const(1); cb.emit(OP.I32_ADD); cb.localSet(k);
    cb.br(0);
    cb.end();
    cb.end();
    emitStoreVec(cb, c00, r0, o, outDim, applySilu, tmpV);
    cb.localGet(o); cb.i32Const(4); cb.emit(OP.I32_ADD); cb.localSet(o);
    emitStoreVec(cb, c01, r0, o, outDim, applySilu, tmpV);
    cb.localGet(o); cb.i32Const(4); cb.emit(OP.I32_ADD); cb.localSet(o);
    cb.br(0);
    cb.end();
    cb.end();

    cb.localGet(o); cb.localGet(outStride4); cb.emit(OP.I32_LT_S);
    cb.if_();
    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(0); cb.localSet(c00);
    cb.localGet(wtPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.i32Const(0); cb.localSet(k);
    cb.block();
    cb.loop();
    cb.localGet(k); cb.localGet(inDim); cb.emit(OP.I32_GE_S); cb.brIf(1);
    cb.localGet(a0); cb.localGet(k); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load32Splat(0); cb.localGet(wtCol); cb.v128Load(0); cb.simd(SIMD.F32X4_MUL);
    cb.localGet(c00); cb.simd(SIMD.F32X4_ADD); cb.localSet(c00);
    cb.localGet(wtCol); cb.localGet(wtStrideBytes); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.localGet(k); cb.i32Const(1); cb.emit(OP.I32_ADD); cb.localSet(k);
    cb.br(0);
    cb.end();
    cb.end();
    emitStoreVec(cb, c00, r0, o, outDim, applySilu, tmpV);
    cb.end();

    cb.localGet(t); cb.i32Const(1); cb.emit(OP.I32_ADD); cb.localSet(t);
    cb.br(0);
    cb.end();
    cb.end();

    return encodeFuncBody([[15, VAL_I32], [14, VAL_V128]], cb);
}

// fn 2: gemm_wt_rezero(aPtr, wtPtr, bPtr, hPtr, gPtr, outPtr, T, inDim, outDim, outStride4)
// out[t, o] = h[t, o] + g[o] * (b[o] + sum_k a[t, k] * wt[k, o])
// Assumes outDim is a multiple of 4 (true for all V4_FreeConv layers: 48, 40; also safely checks tail).
function buildGemmWtRezero() {
    const cb = new CodeBuilder();
    const aPtr = 0, wtPtr = 1, bPtr = 2, hPtr = 3, gPtr = 4, outPtr = 5, T = 6, inDim = 7, outDim = 8, outStride4 = 9;
    // i32 locals (10..28): 19 locals
    const t = 10, o = 11, k = 12, inBytes = 13, outBytes = 14, wtStrideBytes = 15;
    const a0 = 16, a1 = 17, a2 = 18, a3 = 19;
    const r0 = 20, r1 = 21, r2 = 22, r3 = 23;
    const h0 = 24, h1 = 25, h2 = 26, h3 = 27, wtCol = 28;
    // v128 locals (29..41): 13 locals
    const c00 = 29, c01 = 30, c10 = 31, c11 = 32, c20 = 33, c21 = 34, c30 = 35, c31 = 36;
    const w0 = 37, w1 = 38, av = 39, g0 = 40, g1 = 41;

    const emitRezeroStore = (acc, hRowPtr, outRowPtr, gVec, oByteOff) => {
        cb.localGet(hRowPtr); cb.localGet(oByteOff); cb.emit(OP.I32_ADD); cb.v128Load(0);
        cb.localGet(gVec); cb.localGet(acc); cb.simd(SIMD.F32X4_MUL);
        cb.simd(SIMD.F32X4_ADD);
        cb.localSet(acc);
        cb.localGet(outRowPtr); cb.localGet(oByteOff); cb.emit(OP.I32_ADD);
        cb.localGet(acc);
        cb.v128Store(0);
    };

    cb.localGet(inDim); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(inBytes);
    cb.localGet(outDim); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(outBytes);
    cb.localGet(outStride4); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(wtStrideBytes);

    cb.i32Const(0); cb.localSet(t);

    // === 4-row loop ===
    cb.block();
    cb.loop();
    cb.localGet(t); cb.i32Const(4); cb.emit(OP.I32_ADD); cb.localGet(T); cb.emit(OP.I32_GT_S); cb.brIf(1);

    cb.localGet(aPtr); cb.localGet(t); cb.localGet(inBytes); cb.emit(OP.I32_MUL); cb.emit(OP.I32_ADD); cb.localTee(a0);
    cb.localGet(inBytes); cb.emit(OP.I32_ADD); cb.localTee(a1);
    cb.localGet(inBytes); cb.emit(OP.I32_ADD); cb.localTee(a2);
    cb.localGet(inBytes); cb.emit(OP.I32_ADD); cb.localSet(a3);

    cb.localGet(hPtr); cb.localGet(t); cb.localGet(outBytes); cb.emit(OP.I32_MUL); cb.emit(OP.I32_ADD); cb.localTee(h0);
    cb.localGet(outBytes); cb.emit(OP.I32_ADD); cb.localTee(h1);
    cb.localGet(outBytes); cb.emit(OP.I32_ADD); cb.localTee(h2);
    cb.localGet(outBytes); cb.emit(OP.I32_ADD); cb.localSet(h3);

    cb.localGet(outPtr); cb.localGet(t); cb.localGet(outBytes); cb.emit(OP.I32_MUL); cb.emit(OP.I32_ADD); cb.localTee(r0);
    cb.localGet(outBytes); cb.emit(OP.I32_ADD); cb.localTee(r1);
    cb.localGet(outBytes); cb.emit(OP.I32_ADD); cb.localTee(r2);
    cb.localGet(outBytes); cb.emit(OP.I32_ADD); cb.localSet(r3);

    cb.i32Const(0); cb.localSet(o);
    cb.block();
    cb.loop();
    cb.localGet(o); cb.i32Const(8); cb.emit(OP.I32_ADD); cb.localGet(outStride4); cb.emit(OP.I32_GT_S); cb.brIf(1);

    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(0); cb.localTee(c00); cb.localTee(c10); cb.localTee(c20); cb.localSet(c30);
    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(16); cb.localTee(c01); cb.localTee(c11); cb.localTee(c21); cb.localSet(c31);

    cb.localGet(gPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(0); cb.localSet(g0);
    cb.localGet(gPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(16); cb.localSet(g1);

    cb.localGet(wtPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.i32Const(0); cb.localSet(k);
    cb.block();
    cb.loop();
    cb.localGet(k); cb.localGet(inDim); cb.emit(OP.I32_GE_S); cb.brIf(1);
    cb.localGet(wtCol); cb.v128Load(0); cb.localSet(w0);
    cb.localGet(wtCol); cb.v128Load(16); cb.localSet(w1);
    const emitFma = (aRow, ac0, ac1) => {
        cb.localGet(aRow); cb.localGet(k); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
        cb.v128Load32Splat(0); cb.localSet(av);
        cb.localGet(ac0); cb.localGet(av); cb.localGet(w0); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD); cb.localSet(ac0);
        cb.localGet(ac1); cb.localGet(av); cb.localGet(w1); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD); cb.localSet(ac1);
    };
    emitFma(a0, c00, c01);
    emitFma(a1, c10, c11);
    emitFma(a2, c20, c21);
    emitFma(a3, c30, c31);
    cb.localGet(wtCol); cb.localGet(wtStrideBytes); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.localGet(k); cb.i32Const(1); cb.emit(OP.I32_ADD); cb.localSet(k);
    cb.br(0);
    cb.end();
    cb.end();

    // Store using wtCol as temp oByteOff
    cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(wtCol);
    const storeR = (hr, rr, ac0, ac1) => {
        cb.localGet(rr); cb.localGet(wtCol); cb.emit(OP.I32_ADD);
        cb.localGet(hr); cb.localGet(wtCol); cb.emit(OP.I32_ADD); cb.v128Load(0);
        cb.localGet(g0); cb.localGet(ac0); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD);
        cb.v128Store(0);
        cb.localGet(rr); cb.localGet(wtCol); cb.emit(OP.I32_ADD);
        cb.localGet(hr); cb.localGet(wtCol); cb.emit(OP.I32_ADD); cb.v128Load(16);
        cb.localGet(g1); cb.localGet(ac1); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD);
        cb.v128Store(16);
    };
    storeR(h0, r0, c00, c01);
    storeR(h1, r1, c10, c11);
    storeR(h2, r2, c20, c21);
    storeR(h3, r3, c30, c31);

    cb.localGet(o); cb.i32Const(8); cb.emit(OP.I32_ADD); cb.localSet(o);
    cb.br(0);
    cb.end();
    cb.end();

    // 4x4 tail
    cb.localGet(o); cb.localGet(outStride4); cb.emit(OP.I32_LT_S);
    cb.if_();
    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(0); cb.localTee(c00); cb.localTee(c10); cb.localTee(c20); cb.localSet(c30);
    cb.localGet(gPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
    cb.v128Load(0); cb.localSet(g0);
    cb.localGet(wtPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.i32Const(0); cb.localSet(k);
    cb.block();
    cb.loop();
    cb.localGet(k); cb.localGet(inDim); cb.emit(OP.I32_GE_S); cb.brIf(1);
    cb.localGet(wtCol); cb.v128Load(0); cb.localSet(w0);
    const emitFma4 = (aRow, ac0) => {
        cb.localGet(aRow); cb.localGet(k); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD);
        cb.v128Load32Splat(0); cb.localGet(w0); cb.simd(SIMD.F32X4_MUL);
        cb.localGet(ac0); cb.simd(SIMD.F32X4_ADD); cb.localSet(ac0);
    };
    emitFma4(a0, c00); emitFma4(a1, c10); emitFma4(a2, c20); emitFma4(a3, c30);
    cb.localGet(wtCol); cb.localGet(wtStrideBytes); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.localGet(k); cb.i32Const(1); cb.emit(OP.I32_ADD); cb.localSet(k);
    cb.br(0);
    cb.end();
    cb.end();
    cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(wtCol);
    emitRezeroStore(c00, h0, r0, g0, wtCol);
    emitRezeroStore(c10, h1, r1, g0, wtCol);
    emitRezeroStore(c20, h2, r2, g0, wtCol);
    emitRezeroStore(c30, h3, r3, g0, wtCol);
    cb.end();

    cb.localGet(t); cb.i32Const(4); cb.emit(OP.I32_ADD); cb.localSet(t);
    cb.br(0);
    cb.end();
    cb.end();

    // === 1-row tail ===
    cb.block();
    cb.loop();
    cb.localGet(t); cb.localGet(T); cb.emit(OP.I32_GE_S); cb.brIf(1);

    cb.localGet(aPtr); cb.localGet(t); cb.localGet(inBytes); cb.emit(OP.I32_MUL); cb.emit(OP.I32_ADD); cb.localSet(a0);
    cb.localGet(hPtr); cb.localGet(t); cb.localGet(outBytes); cb.emit(OP.I32_MUL); cb.emit(OP.I32_ADD); cb.localSet(h0);
    cb.localGet(outPtr); cb.localGet(t); cb.localGet(outBytes); cb.emit(OP.I32_MUL); cb.emit(OP.I32_ADD); cb.localSet(r0);

    cb.i32Const(0); cb.localSet(o);
    cb.block();
    cb.loop();
    cb.localGet(o); cb.i32Const(8); cb.emit(OP.I32_ADD); cb.localGet(outStride4); cb.emit(OP.I32_GT_S); cb.brIf(1);
    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.v128Load(0); cb.localSet(c00);
    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.v128Load(16); cb.localSet(c01);
    cb.localGet(gPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.v128Load(0); cb.localSet(g0);
    cb.localGet(gPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.v128Load(16); cb.localSet(g1);
    cb.localGet(wtPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.i32Const(0); cb.localSet(k);
    cb.block();
    cb.loop();
    cb.localGet(k); cb.localGet(inDim); cb.emit(OP.I32_GE_S); cb.brIf(1);
    cb.localGet(a0); cb.localGet(k); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.v128Load32Splat(0); cb.localSet(av);
    cb.localGet(c00); cb.localGet(av); cb.localGet(wtCol); cb.v128Load(0); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD); cb.localSet(c00);
    cb.localGet(c01); cb.localGet(av); cb.localGet(wtCol); cb.v128Load(16); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD); cb.localSet(c01);
    cb.localGet(wtCol); cb.localGet(wtStrideBytes); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.localGet(k); cb.i32Const(1); cb.emit(OP.I32_ADD); cb.localSet(k);
    cb.br(0);
    cb.end();
    cb.end();
    cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(wtCol);
    cb.localGet(r0); cb.localGet(wtCol); cb.emit(OP.I32_ADD);
    cb.localGet(h0); cb.localGet(wtCol); cb.emit(OP.I32_ADD); cb.v128Load(0);
    cb.localGet(g0); cb.localGet(c00); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD); cb.v128Store(0);
    cb.localGet(r0); cb.localGet(wtCol); cb.emit(OP.I32_ADD);
    cb.localGet(h0); cb.localGet(wtCol); cb.emit(OP.I32_ADD); cb.v128Load(16);
    cb.localGet(g1); cb.localGet(c01); cb.simd(SIMD.F32X4_MUL); cb.simd(SIMD.F32X4_ADD); cb.v128Store(16);
    cb.localGet(o); cb.i32Const(8); cb.emit(OP.I32_ADD); cb.localSet(o);
    cb.br(0);
    cb.end();
    cb.end();

    cb.localGet(o); cb.localGet(outStride4); cb.emit(OP.I32_LT_S);
    cb.if_();
    cb.localGet(bPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.v128Load(0); cb.localSet(c00);
    cb.localGet(gPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.v128Load(0); cb.localSet(g0);
    cb.localGet(wtPtr); cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.i32Const(0); cb.localSet(k);
    cb.block();
    cb.loop();
    cb.localGet(k); cb.localGet(inDim); cb.emit(OP.I32_GE_S); cb.brIf(1);
    cb.localGet(a0); cb.localGet(k); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.emit(OP.I32_ADD); cb.v128Load32Splat(0);
    cb.localGet(wtCol); cb.v128Load(0); cb.simd(SIMD.F32X4_MUL); cb.localGet(c00); cb.simd(SIMD.F32X4_ADD); cb.localSet(c00);
    cb.localGet(wtCol); cb.localGet(wtStrideBytes); cb.emit(OP.I32_ADD); cb.localSet(wtCol);
    cb.localGet(k); cb.i32Const(1); cb.emit(OP.I32_ADD); cb.localSet(k);
    cb.br(0);
    cb.end();
    cb.end();
    cb.localGet(o); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(wtCol);
    emitRezeroStore(c00, h0, r0, g0, wtCol);
    cb.end();

    cb.localGet(t); cb.i32Const(1); cb.emit(OP.I32_ADD); cb.localSet(t);
    cb.br(0);
    cb.end();
    cb.end();

    return encodeFuncBody([[19, VAL_I32], [13, VAL_V128]], cb);
}

// fn 3: depthwise_conv1d_silu(hPtr, dwW0Ptr, dwW1Ptr, dwW2Ptr, dwBPtr, outPtr, T, C, dilation)
// Pre-split dwW into 3 contiguous C-length vectors [w0, w1, w2] for SIMD depthwise dilated Conv1d + SiLU.
function buildDepthwiseConv1dSilu() {
    const cb = new CodeBuilder();
    const hPtr = 0, w0Ptr = 1, w1Ptr = 2, w2Ptr = 3, bPtr = 4, outPtr = 5, T = 6, C = 7, d = 8;
    // i32 locals (9..15): 7 locals
    const t = 9, c = 10, cBytes = 11, tb = 12, tl = 13, tr = 14, off = 15;
    // v128 locals (16): 1 local
    const acc = 16;

    cb.localGet(C); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(cBytes);
    cb.i32Const(0); cb.localSet(t);

    cb.block();
    cb.loop();
    cb.localGet(t); cb.localGet(T); cb.emit(OP.I32_GE_S); cb.brIf(1);

    cb.localGet(t); cb.localGet(cBytes); cb.emit(OP.I32_MUL); cb.localSet(tb);
    // tl = t - d >= 0 ? (t - d) * cBytes : -1
    cb.localGet(t); cb.localGet(d); cb.emit(OP.I32_SUB); cb.localTee(tl);
    cb.i32Const(0); cb.emit(OP.I32_GE_S);
    cb.if_();
    cb.localGet(tl); cb.localGet(cBytes); cb.emit(OP.I32_MUL); cb.localSet(tl);
    cb.else_();
    cb.i32Const(-1); cb.localSet(tl);
    cb.end();
    // tr = t + d < T ? (t + d) * cBytes : -1
    cb.localGet(t); cb.localGet(d); cb.emit(OP.I32_ADD); cb.localTee(tr);
    cb.localGet(T); cb.emit(OP.I32_LT_S);
    cb.if_();
    cb.localGet(tr); cb.localGet(cBytes); cb.emit(OP.I32_MUL); cb.localSet(tr);
    cb.else_();
    cb.i32Const(-1); cb.localSet(tr);
    cb.end();

    cb.i32Const(0); cb.localSet(c);
    cb.block();
    cb.loop();
    cb.localGet(c); cb.i32Const(4); cb.emit(OP.I32_ADD); cb.localGet(C); cb.emit(OP.I32_GT_S); cb.brIf(1);

    cb.localGet(c); cb.i32Const(2); cb.emit(OP.I32_SHL); cb.localSet(off);
    // acc = b[c] + h[t, c] * w1[c]
    cb.localGet(bPtr); cb.localGet(off); cb.emit(OP.I32_ADD); cb.v128Load(0);
    cb.localGet(hPtr); cb.localGet(tb); cb.emit(OP.I32_ADD); cb.localGet(off); cb.emit(OP.I32_ADD); cb.v128Load(0);
    cb.localGet(w1Ptr); cb.localGet(off); cb.emit(OP.I32_ADD); cb.v128Load(0);
    cb.simd(SIMD.F32X4_MUL);
    cb.simd(SIMD.F32X4_ADD);
    cb.localSet(acc);

    cb.localGet(tl); cb.i32Const(0); cb.emit(OP.I32_GE_S);
    cb.if_();
    cb.localGet(acc);
    cb.localGet(hPtr); cb.localGet(tl); cb.emit(OP.I32_ADD); cb.localGet(off); cb.emit(OP.I32_ADD); cb.v128Load(0);
    cb.localGet(w0Ptr); cb.localGet(off); cb.emit(OP.I32_ADD); cb.v128Load(0);
    cb.simd(SIMD.F32X4_MUL);
    cb.simd(SIMD.F32X4_ADD);
    cb.localSet(acc);
    cb.end();

    cb.localGet(tr); cb.i32Const(0); cb.emit(OP.I32_GE_S);
    cb.if_();
    cb.localGet(acc);
    cb.localGet(hPtr); cb.localGet(tr); cb.emit(OP.I32_ADD); cb.localGet(off); cb.emit(OP.I32_ADD); cb.v128Load(0);
    cb.localGet(w2Ptr); cb.localGet(off); cb.emit(OP.I32_ADD); cb.v128Load(0);
    cb.simd(SIMD.F32X4_MUL);
    cb.simd(SIMD.F32X4_ADD);
    cb.localSet(acc);
    cb.end();

    cb.localGet(outPtr); cb.localGet(tb); cb.emit(OP.I32_ADD); cb.localGet(off); cb.emit(OP.I32_ADD);
    cb.localGet(acc);
    cb.call(0);
    cb.v128Store(0);

    cb.localGet(c); cb.i32Const(4); cb.emit(OP.I32_ADD); cb.localSet(c);
    cb.br(0);
    cb.end();
    cb.end();

    cb.localGet(t); cb.i32Const(1); cb.emit(OP.I32_ADD); cb.localSet(t);
    cb.br(0);
    cb.end();
    cb.end();

    return encodeFuncBody([[7, VAL_I32], [1, VAL_V128]], cb);
}

function buildModuleBytes(initialPages) {
    const types = [
        // 0: (v128) -> v128
        [0x60, 1, VAL_V128, 1, VAL_V128],
        // 1: gemm_wt (9 i32) -> ()
        [0x60, 9, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, 0],
        // 2: gemm_wt_rezero (10 i32) -> ()
        [0x60, 10, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, 0],
        // 3: depthwise_conv1d_silu (9 i32) -> ()
        [0x60, 9, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, VAL_I32, 0],
    ];
    const typeSec = section(1, [...uleb(types.length), ...types.flat()]);
    const funcSec = section(3, [...uleb(4), 0, 1, 2, 3]);
    const memSec = section(5, [1, 0x00, ...uleb(Math.max(1, initialPages | 0))]);
    const exports = [
        [...strBytes("memory"), 0x02, 0],
        [...strBytes("silu_f32x4"), 0x00, 0],
        [...strBytes("gemm_wt"), 0x00, 1],
        [...strBytes("gemm_wt_rezero"), 0x00, 2],
        [...strBytes("depthwise_conv1d_silu"), 0x00, 3],
    ];
    const exportSec = section(7, [...uleb(exports.length), ...exports.flat()]);
    const codeBodies = [
        buildSiluF32x4(),
        buildGemmWt(),
        buildGemmWtRezero(),
        buildDepthwiseConv1dSilu(),
    ];
    const codeSec = section(10, [...uleb(codeBodies.length), ...codeBodies.flat()]);

    return new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        ...typeSec,
        ...funcSec,
        ...memSec,
        ...exportSec,
        ...codeSec,
    ]);
}

let cachedBytes = null;
let cachedValidated = null;

export function createWasmSimdEngine(initialPages = 128) {
    if (typeof WebAssembly !== "object" || typeof WebAssembly.validate !== "function") {
        return null;
    }
    try {
        if (cachedValidated === null) {
            cachedBytes = buildModuleBytes(initialPages);
            cachedValidated = WebAssembly.validate(cachedBytes);
        }
        if (!cachedValidated) return null;
        const modBytes = initialPages === 128 ? cachedBytes : buildModuleBytes(initialPages);
        const mod = new WebAssembly.Module(modBytes);
        const inst = new WebAssembly.Instance(mod, {});
        const ex = inst.exports;
        return {
            memory: ex.memory,
            gemmWt: ex.gemm_wt,
            gemmWtRezero: ex.gemm_wt_rezero,
            depthwiseConv1dSilu: ex.depthwise_conv1d_silu,
            ensureBytes(byteLen) {
                const cur = ex.memory.buffer.byteLength;
                if (byteLen > cur) {
                    const needPages = Math.ceil((byteLen - cur) / 65536);
                    ex.memory.grow(needPages);
                }
            },
        };
    } catch {
        return null;
    }
}
