// V4.2 expF appends 19 second, 10 event and 19 global features to V4.1.
// These continuous hand/column features do not control the public VIBRO badge.
const clip = x => Math.max(0, Math.min(1, x));
const sum = x => x.reduce((a, b) => a + b, 0);
const bits = Array.from({length: 128}, (_, m) => m.toString(2).split("1").length - 1);

function runs(flags) {
    const lengths = new Int32Array(flags.length);
    for (let i = 0, j; i < flags.length; i = j) {
        j = i + 1;
        while (j < flags.length && flags[j]) j++;
        lengths.fill(j - i, i, j);
    }
    return lengths;
}

export function patternFeatures({ tUs, t, k, loadRaw }, keys, {rowT, rowM, rowC, noteToRow}) {
    const R = rowT.length, n = k.length;
    const vec = () => new Float64Array(n);
    const row = () => new Float64Array(R);
    const overlap = row(), change = row(), changeCount = row(), gachi = row(), spread = row();
    const fast = vec(), laser = vec(), mid = vec(), high = vec(), one = vec(), multi = vec();
    const width = vec(), scale = vec().fill(1), byNoteOv = vec(), byNoteChange = vec();
    const mj2 = vec(), mj3 = vec(), mj4 = vec(), rapid = vec(), force = vec(), inter = vec();
    const micro = vec(), delay = vec(), burst = vec();
    const lanes = Array.from({length: 7}, () => []);
    const first = new Int32Array(R + 1);
    first[R] = keys.length;
    for (let j = 0; j < keys.length; j++) {
        const i = keys[j], r = noteToRow[j];
        if (!j || r !== noteToRow[j - 1]) first[r] = j;
        lanes[k[i]].push(j);
        spread[r] = (tUs[i] - rowT[r]) / 1000;
        const gap = j ? tUs[i] - tUs[keys[j - 1]] : 1e6;
        if (gap > 0 && gap <= 55000) {
            (gap <= 21000 ? micro : delay)[i] = 1;
            burst[i] = 30000 / Math.max(15000, gap);
        }
    }
    let switches = 0, pairs = 0, overlapPairs = 0;
    for (let r = 1; r < R; r++) {
        if (rowT[r] - rowT[r - 1] > 165000) continue;
        const a = rowC[r - 1], b = rowC[r];
        if (a >= 2 && b >= 2) {
            const expected = a * b / 7;
            const value = (bits[rowM[r] & rowM[r - 1]] - expected) / Math.max(0.25, Math.min(a, b) - expected);
            overlap[r] = Math.max(-2.5, Math.min(1, value));
            overlapPairs++;
        }
        if (b >= 4 && rowM[r] !== rowM[r - 1]) gachi[r] = 1;
    }
    // Outer three keys measure switching. Evaluate both assignments of key 4 for runs.
    for (const mask of [7, 112, 15, 120]) {
        const active = [];
        for (let r = 0; r < R; r++) if (rowM[r] & mask) active.push(r);
        const dt = new Float64Array(active.length), same = new Uint8Array(active.length);
        dt[0] = 1;
        for (let j = 1; j < active.length; j++) {
            const r = active[j], prev = active[j - 1];
            const changed = (rowM[r] & mask) !== (rowM[prev] & mask);
            const d = dt[j] = (rowT[r] - rowT[prev]) / 1e6;
            if ((mask === 7 || mask === 112) && d <= 0.165) {
                change[r] += +changed;
                changeCount[r]++;
                switches += +changed;
                pairs++;
            }
            same[j] = !changed && d <= 0.175 && (j === 1 || Math.abs(d - dt[j - 1]) <= Math.max(0.015, 0.22 * d));
        }
        const length = runs(same);
        for (let j = 0; j < active.length; j++) {
            if (length[j] < 5) continue;
            const r = active[j], d = same[j] ? dt[j] : dt[j + 1];
            const w = clip((length[j] - 4) / 5);
            const dof = w * clip((0.175 - d) / 0.030);
            if (!dof) continue;
            const speed = w * clip((0.118 - d) / 0.028);
            const bpm = 15 / Math.max(0.015, d);
            const chord = bits[rowM[r] & mask];
            const effective = 1.15 + 0.15 * Math.max(0, chord - 3);
            for (let p = first[r]; p < first[r + 1]; p++) {
                const i = keys[p];
                if (!(mask & (1 << k[i]))) continue;
                scale[i] = Math.min(scale[i], 1 - dof + dof * Math.min(1, effective / chord));
                if (speed > fast[i]) { fast[i] = speed; width[i] = chord; }
                if (bpm >= 170) high[i] = Math.max(high[i], w);
                else if (bpm >= 140) mid[i] = Math.max(mid[i], w);
            }
        }
    }
    for (let r = 0; r < R; r++) change[r] /= Math.max(1, changeCount[r]);
    for (const pos of lanes) {
        const short = new Uint8Array(pos.length), steady = new Uint8Array(pos.length);
        const dt = new Float64Array(pos.length);
        for (let j = 1; j < pos.length; j++) {
            const r = noteToRow[pos[j]], prev = noteToRow[pos[j - 1]];
            const d = dt[j] = t[keys[pos[j]]] - t[keys[pos[j - 1]]];
            short[j] = d < 0.135;
            steady[j] = d <= 0.111 && (j === 1 || Math.abs(d - dt[j - 1]) <= Math.max(0.014, 0.20 * d))
                && (rowM[r] === rowM[prev] || (rowC[r] <= 2 && rowC[prev] <= 2));
        }
        const seq = runs(short), vib = runs(steady);
        for (let j = 0; j < pos.length; j++) {
            const p = pos[j], i = keys[p], r = noteToRow[p];
            laser[i] = clip((vib[j] - 4) / 5);
            fast[i] = Math.max(fast[i], laser[i]);
            (width[i] <= 1 ? one : multi)[i] = fast[i];
            byNoteOv[i] = overlap[r];
            byNoteChange[i] = change[r];
            if (seq[j] < 2 || seq[j] > 4) continue;
            (seq[j] === 2 ? mj2 : seq[j] === 3 ? mj3 : mj4)[i] = 1;
            if (!short[j]) continue;
            rapid[i] = +(dt[j] < 0.090);
            force[i] = Math.max(0, Math.min(5, (0.105 / Math.max(0.040, dt[j])) ** 2 - 0.52));
            if (r - noteToRow[pos[j - 1]] >= 2) inter[i] = force[i];
        }
    }
    const mj34 = mj3.map((x, i) => x + mj4[i]);
    return {
        second: [mj2, mj3, mj4, rapid, force, inter, micro, spread, delay, burst, fast, laser, mid, high, one, multi, overlap, change, gachi],
        event: [mj2, mj34, force, inter, micro, delay, fast, laser, byNoteOv, byNoteChange],
        load: loadRaw.map((x, i) => (x + 0.35 * force[i]) * scale[i]),
        mean: x => sum(x) / Math.max(1, keys.length),
        overlap: sum(overlap) / Math.max(1, overlapPairs),
        switches: switches / Math.max(1, pairs),
    };
}

export function phaseFeatures(p, {agg, ragg, rL, rR, keys, aggE, hardMJ, percentile}) {
    const sec = p.second.map((v, j) => {
        if (j === 7 || j === 16 || j === 17) return ragg(v).map((x, i) => x / Math.max(1, rR[i] - rL[i]));
        if (j === 18) return ragg(v);
        if (j >= 12) return agg(v).map((x, i) => x / Math.max(1, keys[i]));
        return agg(v);
    });
    if (!aggE) return {sec};
    const evt = p.event.map(v => aggE(v).map(x => x / 24));
    const avg = j => p.mean(p.second[j]);
    const peak = j => percentile(sec[j], 95);
    const glob = [
        Math.log1p(Math.max(0, hardMJ)), avg(0), p.mean(p.event[1]), avg(3),
        Math.log1p(peak(4)), Math.log1p(peak(5)), avg(6), peak(7) / 21, avg(8), Math.log1p(peak(9)),
        avg(10), avg(11), avg(12), avg(13), avg(14), avg(15), p.overlap, p.switches, Math.log1p(peak(18)),
    ];
    return {sec, evt, glob};
}

// Insert transformed common columns before the existing EASY-only suffix.
function extend(stream, cols, log, index) {
    const rows = stream.T ?? stream.E;
    const stride = stream.data.length / rows, width = stride + cols.length;
    const data = new Float32Array(rows * width);
    for (let i = 0; i < rows; i++) {
        const a = i * stride, b = i * width;
        data.set(stream.data.subarray(a, a + index), b);
        for (let j = 0; j < cols.length; j++) {
            const value = Math.fround(cols[j][i]);
            data[b + index + j] = log.has(j) ? Math.sign(value) * Math.log1p(Math.abs(value)) : value;
        }
        if (stride > index) data.set(stream.data.subarray(a + index, a + stride), b + index + cols.length);
    }
    return {...stream, data};
}

export function extendBundle(base, phases) {
    const secLog = new Set([0,1,2,3,4,5,6,8,9,10,11,18]);
    const evtLog = new Set([2,3]);
    const {evt, glob} = phases[0].extra;
    const gc = Float32Array.of(...base.gc, ...glob);
    const seconds = list => list.map((s,i) => extend(s, phases[i].extra.sec, secLog, 151));
    return {
        scPhases: seconds(base.scPhases), sfPhases: seconds(base.sfPhases),
        ec: extend(base.ec, evt, evtLog, 82), ef: extend(base.ef, evt, evtLog, 82),
        gc, gf: Float32Array.of(...gc, ...base.gf.subarray(base.gc.length)), diag: base.diag,
    };
}
