// Pure JavaScript port of parse_v41.py + parse_lr2.py (1:1 event & gimmick parity) + MD5.

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ALPHABET_IDX = new Map([...ALPHABET].map((c, i) => [c, i]));
const LANE_CHARS = "12345896";
const MIN_REAL_LN_US = 50_000;
const MARATHON_US = 1_200_000_000;

const LEADING_NUM_RE = /^[ \t\r\n\v\f]*(-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/;
const CHANNEL_RE = /^[0-9A-Za-z]*$/;

function roundHalfEven(v) {
    const f = Math.floor(v);
    const d = v - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return (f % 2 === 0) ? f : f + 1;
}

export function md5Hex(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const n = u8.length;
    const total = ((n + 8) >> 6) + 1;
    const words = new Uint32Array(total * 16);
    for (let i = 0; i < n; i++) words[i >> 2] |= u8[i] << ((i & 3) << 3);
    words[n >> 2] |= 0x80 << ((n & 3) << 3);
    const bitLenLo = (n * 8) >>> 0;
    const bitLenHi = Math.floor((n * 8) / 4294967296) >>> 0;
    words[total * 16 - 2] = bitLenLo;
    words[total * 16 - 1] = bitLenHi;

    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    const S = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
        5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
        4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K = new Uint32Array(64);
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;

    for (let blk = 0; blk < words.length; blk += 16) {
        let A = a0, B = b0, C = c0, D = d0;
        for (let i = 0; i < 64; i++) {
            let F, g;
            if (i < 16) { F = (B & C) | (~B & D); g = i; }
            else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) & 15; }
            else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) & 15; }
            else { F = C ^ (B | ~D); g = (7 * i) & 15; }
            const tmp = D;
            D = C;
            C = B;
            const sum = (A + F + K[i] + words[blk + g]) >>> 0;
            const rot = ((sum << S[i]) | (sum >>> (32 - S[i]))) >>> 0;
            B = (B + rot) >>> 0;
            A = tmp;
        }
        a0 = (a0 + A) >>> 0;
        b0 = (b0 + B) >>> 0;
        c0 = (c0 + C) >>> 0;
        d0 = (d0 + D) >>> 0;
    }
    let hex = "";
    for (const w of [a0, b0, c0, d0]) {
        for (let i = 0; i < 4; i++) hex += ((w >>> (i * 8)) & 0xff).toString(16).padStart(2, "0");
    }
    return hex;
}

function decodeBytes(u8) {
    if (u8.length >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) {
        return new TextDecoder("utf-8").decode(u8.subarray(3));
    }
    if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) {
        return new TextDecoder("utf-16le").decode(u8.subarray(2));
    }
    if (u8.length >= 2 && u8[0] === 0xfe && u8[1] === 0xff) {
        return new TextDecoder("utf-16be").decode(u8.subarray(2));
    }
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(u8);
    } catch {
        // Fallback to Shift-JIS (cp932) — standard BMS encoding
        try {
            return new TextDecoder("shift_jis").decode(u8);
        } catch {
            return new TextDecoder("utf-8").decode(u8);
        }
    }
}

function parseLeadingNumber(text) {
    const m = LEADING_NUM_RE.exec(text);
    if (!m) return null;
    const v = Number(m[1]);
    return Number.isFinite(v) ? v : null;
}

function identToInt(token, base) {
    if (token.length !== 2) return 0;
    if (base === 62) {
        const a = ALPHABET_IDX.get(token[0]);
        const b = ALPHABET_IDX.get(token[1]);
        return (a !== undefined && b !== undefined) ? a * 62 + b : 0;
    }
    const v = parseInt(token, 36);
    return Number.isFinite(v) ? v : 0;
}

function isChannelChar(c) {
    const o = c.charCodeAt(0);
    return (o >= 48 && o <= 57) || (o >= 65 && o <= 90) || (o >= 97 && o <= 122);
}

function matchMainData(line) {
    if (line.length < 8 || line[0] !== "#") return null;
    const d1 = line.charCodeAt(1), d2 = line.charCodeAt(2), d3 = line.charCodeAt(3);
    if (d1 < 48 || d1 > 57 || d2 < 48 || d2 > 57 || d3 < 48 || d3 > 57) return null;
    if (!isChannelChar(line[4]) || !isChannelChar(line[5])) return null;
    if (line[6] !== ":") return null;
    return [parseInt(line.slice(1, 4), 10), line.slice(4, 6).toUpperCase(), line.slice(7)];
}

function findHeaderSep(line) {
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === " " || c === "\t" || c === "\r" || c === ":") return i;
    }
    return -1;
}

function trimSpaces(s) {
    return s.replace(/^[ \t\r\n\v\f]+|[ \t\r\n\v\f]+$/g, "");
}

function stripZeros(s) {
    return s.replace(/^0+|0+$/g, "");
}

export function parseV41(rawBytes, filename = "") {
    if (filename && filename.toLowerCase().endsWith(".pms")) {
        throw new Error("PMS (9K) is not supported. Select a 7K chart.");
    }
    const u8 = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    if (!u8.length) throw new Error("Empty file");

    const text = decodeBytes(u8);
    const headers = [];
    const objects = [];
    const bars = new Float64Array(1001).fill(1.0);
    let base = 36;
    let lnType = 1;

    let hasRandom = false;
    let hasMines = false;
    const quirks = new Set();

    const ifStack = [];
    const switchTaken = [];
    const switchActive = [];
    let skipCount = 0;

    for (const line of text.split("\n")) {
        if (!line || line[0] !== "#") continue;
        const matched = matchMainData(line);
        if (matched === null) {
            const sep = findHeaderSep(line);
            const name = sep < 0 ? line.slice(1) : line.slice(1, sep);
            const key = name.toUpperCase();
            const val = sep < 0 ? "" : trimSpaces(line.slice(sep + 1));

            if (key === "IF") {
                hasRandom = true;
                const branch = parseLeadingNumber(val);
                const take = (skipCount === 0) && (branch === null || Math.trunc(branch) <= 1);
                ifStack.push(take ? 1 : 0);
                if (!take) skipCount++;
                continue;
            }
            if (key === "ELSEIF" || key === "ELSE") {
                hasRandom = true;
                if (ifStack.length && ifStack[ifStack.length - 1] === 1) {
                    ifStack[ifStack.length - 1] = 0;
                    skipCount++;
                }
                continue;
            }
            if (key === "ENDIF") {
                if (ifStack.length) {
                    if (ifStack[ifStack.length - 1] === 0) skipCount--;
                    ifStack.pop();
                }
                continue;
            }
            if (key === "SWITCH" || key === "SETSWITCH") {
                hasRandom = true;
                switchTaken.push(0);
                switchActive.push(0);
                continue;
            }
            if (key === "CASE" || key === "DEF") {
                if (switchActive.length) {
                    const last = switchActive.length - 1;
                    if (switchActive[last] === 0) {
                        if (switchTaken[last] === 0 && skipCount === 0) {
                            switchTaken[last] = 1;
                            switchActive[last] = 1;
                        } else {
                            skipCount++;
                            switchActive[last] = 2;
                        }
                    } else if (switchActive[last] === 1) {
                        switchActive[last] = 2;
                        skipCount++;
                    }
                }
                continue;
            }
            if (key === "SKIP") {
                if (switchActive.length && switchActive[switchActive.length - 1] === 1) {
                    switchActive[switchActive.length - 1] = 2;
                    skipCount++;
                }
                continue;
            }
            if (key === "ENDSW") {
                if (switchActive.length) {
                    if (switchActive[switchActive.length - 1] === 2) skipCount--;
                    switchActive.pop();
                    switchTaken.pop();
                }
                continue;
            }
            if (key === "RANDOM" || key === "SETRANDOM" || key === "ENDRANDOM") {
                hasRandom = true;
                continue;
            }
            if (skipCount > 0 || sep < 0) continue;

            if (key === "BASE") {
                const bval = parseLeadingNumber(val);
                const bi = bval === null ? -1 : Math.trunc(bval);
                if (bi !== 16 && bi !== 36 && bi !== 62) throw new Error("Invalid #BASE");
                if (bi === 16) quirks.add("base16");
                base = bi === 62 ? 62 : 36;
            } else if (key === "LNTYPE") {
                const tval = parseLeadingNumber(val);
                if (tval !== null && Math.trunc(tval) === 2) {
                    lnType = 2;
                    quirks.add("lntype2");
                } else {
                    lnType = 1;
                }
            }
            headers.push([name, val]);
            continue;
        }

        if (skipCount > 0) continue;
        const bar = matched[0];
        const ch = matched[1];
        const data = trimSpaces(matched[2]);
        if (ch === "02") {
            const meter = parseLeadingNumber(data);
            if (meter !== null && meter > 0.0) bars[bar] = meter;
            else quirks.add("bad_meter");
            continue;
        }
        if (ch[0] === "2" || ch[0] === "6") {
            if (stripZeros(data).length > 0) throw new Error("DP is not supported. Select a 7K single-play chart.");
            continue;
        }
        const is1pMine = ch[0] === "D" && LANE_CHARS.includes(ch[1]);
        if (ch[0] === "D" || ch[0] === "E") {
            if (stripZeros(data).length > 0) hasMines = true;
            if (!is1pMine) continue;
        } else if (ch !== "03" && ch !== "08" && ch !== "09" && !((ch[0] === "1" || ch[0] === "5") && LANE_CHARS.includes(ch[1]))) {
            continue;
        }
        if (!CHANNEL_RE.test(data)) {
            quirks.add("bad_data_line");
            continue;
        }
        const usable = data.length & ~1;
        if (usable === 0) continue;
        if (data.length !== usable) quirks.add("odd_data_len");
        const keepZero = lnType === 2 && ch[0] === "5";
        for (let i = 0; i < usable; i += 2) {
            const tok = data.slice(i, i + 2);
            if (!keepZero && tok === "00") continue;
            objects.push([bar, i / usable, ch, tok]);
        }
    }

    const ident = (s) => (base === 62 ? s : s.toUpperCase());

    const header = new Map();
    for (const [name, value] of headers) {
        let key = name.toUpperCase();
        if (
            (key.length === 5 && (key.startsWith("BPM") || key.startsWith("WAV"))) ||
            (key.length === 6 && key.startsWith("STOP"))
        ) {
            key = key.slice(0, -2) + ident(name.slice(-2));
        }
        header.set(key, value);
    }

    const lnObj = ident(header.get("LNOBJ") || "");
    const getNum = (key, fallback) => {
        const rv = header.get(key);
        if (rv === undefined) return fallback;
        const v = parseLeadingNumber(rv);
        return v !== null ? v : fallback;
    };

    const rankVal = getNum("RANK", 2.0);
    const totalVal = getNum("TOTAL", 0.0);
    let bpm = getNum("BPM", 0.0);
    if (bpm < 0.0) {
        bpm = -bpm;
        quirks.add("neg_bpm");
    }

    objects.sort((a, b) => {
        if (a[0] !== b[0]) return a[0] - b[0];
        if (a[1] !== b[1]) return a[1] - b[1];
        const a9 = a[2] === "09" ? 1 : 0;
        const b9 = b[2] === "09" ? 1 : 0;
        if (a9 !== b9) return a9 - b9;
        return a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0;
    });

    const scales = Float64Array.from(bars);
    let acc = 0.0;
    for (let i = 0; i < bars.length; i++) {
        const nxt = acc + bars[i];
        bars[i] = acc;
        acc = nxt;
    }

    const last = new Int32Array(8).fill(-1);
    const hold = new Int32Array(8).fill(-1);
    let tick = 0.0;
    let ms = 0.0;
    let outBpm = 0.0;
    let changes = 0;
    let silent = 0;
    const notes = [];
    const bpmTl = [];
    const stops = [];
    const mines = [];

    if (bpm > 0.0) bpmTl.push([0, bpm]);

    for (const [bar, frac, ch, rawTok] of objects) {
        const v = ident(rawTok);
        const at = bars[bar] + frac * scales[bar];
        if (bpm <= 0.0 && (at !== 0.0 || (ch !== "03" && ch !== "08"))) {
            bpm = 130.0;
            quirks.add("default_bpm");
            bpmTl.push([roundHalfEven(ms * 1000.0), bpm]);
        }
        if (bpm > 0.0) ms += ((at - tick) * 240000.0) / bpm;
        tick = at;
        if (!Number.isFinite(ms) || ms < 0.0 || ms > 1e10) throw new Error("Invalid event time");
        if (!outBpm) outBpm = bpm;

        if (ch === "03" || ch === "08") {
            let nextBpm = 0.0;
            if (ch === "03") {
                if (/^[0-9A-Fa-f]+$/.test(v)) {
                    const hv = parseInt(v, 16);
                    if (hv > 0) nextBpm = hv;
                }
            } else {
                nextBpm = getNum("BPM" + v, 0.0);
                if (nextBpm < 0.0) {
                    nextBpm = -nextBpm;
                    quirks.add("neg_bpm");
                }
            }
            if (nextBpm > 0.0) {
                bpm = nextBpm;
                if (!outBpm) outBpm = bpm;
                changes++;
                bpmTl.push([roundHalfEven(ms * 1000.0), bpm]);
            }
            continue;
        }

        if (ch === "09") {
            const stop = getNum("STOP" + v, 0.0);
            if (stop > 0.0) {
                const durMs = (stop * 240000.0) / (192.0 * bpm);
                stops.push([roundHalfEven(ms * 1000.0), Math.min(30_000.0, durMs)]);
                ms += durMs;
                changes++;
            }
            continue;
        }

        if (ch[0] === "D") {
            const lane = LANE_CHARS.indexOf(ch[1]);
            const us = roundHalfEven(ms * 1000.0);
            const parsed = parseInt(v, 36);
            const dmg = Number.isFinite(parsed) ? Math.min(100.0, parsed * 0.5) : 5.0;
            mines.push([us, lane, dmg]);
            continue;
        }

        const lane = LANE_CHARS.indexOf(ch[1]);
        const us = roundHalfEven(ms * 1000.0);

        if (lnType === 2 && ch[0] === "5") {
            if (v === "00") {
                if (hold[lane] >= 0 && us > notes[hold[lane]][0]) {
                    notes[hold[lane]][2] = us;
                    hold[lane] = -1;
                }
                continue;
            }
            if (hold[lane] >= 0) continue;
            if (last[lane] >= 0 && notes[last[lane]][0] === us && !notes[last[lane]][2]) {
                hold[lane] = last[lane];
                continue;
            }
            if (last[lane] >= 0 && Math.max(notes[last[lane]][0], notes[last[lane]][2]) >= us) continue;
            const hasWav = header.has("WAV" + v);
            if (!hasWav) silent++;
            last[lane] = notes.length;
            hold[lane] = last[lane];
            notes.push([us, lane, 0, hasWav ? identToInt(v, base) : 0]);
            continue;
        }

        if ((ch[0] === "5" && hold[lane] >= 0) || (ch[0] === "1" && lnObj && v === lnObj)) {
            const j = last[lane];
            if (j < 0 || notes[j][2] || us <= notes[j][0] || (ch[0] === "1" && hold[lane] >= 0)) {
                quirks.add("orphan_ln");
                continue;
            }
            notes[j][2] = us;
            hold[lane] = -1;
            continue;
        }

        if (ch[0] === "5" && hold[lane] < 0 && last[lane] >= 0 && notes[last[lane]][0] === us && !notes[last[lane]][2]) {
            hold[lane] = last[lane];
            quirks.add("shared_ln_head");
            continue;
        }

        if (hold[lane] >= 0) {
            quirks.add("tap_inside_ln");
            continue;
        }

        if (last[lane] >= 0) {
            const prevEnd = Math.max(notes[last[lane]][0], notes[last[lane]][2]);
            if (us < prevEnd || (us === prevEnd && notes[last[lane]][0] === us)) {
                quirks.add("collision_dedup");
                continue;
            }
        }

        const hasWav = header.has("WAV" + v);
        if (!hasWav) silent++;
        last[lane] = notes.length;
        if (ch[0] === "5") hold[lane] = last[lane];
        notes.push([us, lane, 0, hasWav ? identToInt(v, base) : 0]);
    }

    if (hold.some((h) => h >= 0)) quirks.add("open_ln");
    if (notes.length < 10) throw new Error("Fewer than 10 notes");

    notes.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));

    let has7k = false;
    for (const e of notes) {
        if (e[1] === 5 || e[1] === 6) { has7k = true; break; }
    }
    if (!has7k) throw new Error("Not a 7K chart. No notes found on keys 6 or 7.");

    const durationUs = notes[notes.length - 1][0] - notes[0][0];
    if (durationUs <= 0) throw new Error("Invalid chart length");

    let rawLn = 0, microLn = 0, effectiveLn = 0, scratch = 0;
    const startUs = notes[0][0];
    let rightUs = startUs;
    let coveredUs = 0;
    for (const [us, lane, endUs] of notes) {
        if (lane === 7) scratch++;
        if (endUs) {
            if (endUs <= us) throw new Error("Invalid long note duration");
            rawLn++;
            if (endUs - us >= MIN_REAL_LN_US) {
                effectiveLn++;
                if (endUs > rightUs) {
                    coveredUs += endUs - Math.max(rightUs, us);
                    rightUs = endUs;
                }
            } else {
                microLn++;
            }
        }
    }

    const nNotes = notes.length;
    const lnRatio = effectiveLn / nNotes;
    const spanUs = Math.max(rightUs, notes[nNotes - 1][0]) - startUs;
    const lnCoverage = (effectiveLn && spanUs > 0) ? coveredUs / spanUs : 0.0;
    const scratchRatio = scratch / nNotes;
    const isMarathon = durationUs >= MARATHON_US;

    const rawTitle = header.get("TITLE") || "";
    const rawSub = header.get("SUBTITLE") || "";
    const rawArtist = header.get("ARTIST") || "";
    const rawSubArt = header.get("SUBARTIST") || "";

    if (!bpmTl.length) bpmTl.push([0, outBpm > 0 ? outBpm : 130.0]);

    const meta = {
        title: rawTitle || filename || "(Untitled)",
        subtitle: rawSub,
        artist: rawSubArt ? `${rawArtist} / ${rawSubArt}`.replace(/^ \/ /, "") : rawArtist,
        base,
        lntype: lnType,
        bpm: outBpm,
        changes,
        notes: nNotes,
        scratch,
        scratch_ratio: scratchRatio,
        silent,
        raw_ln: rawLn,
        micro_ln: microLn,
        effective_ln: effectiveLn,
        ln_ratio: lnRatio,
        ln_coverage: lnCoverage,
        duration_us: durationUs,
        is_marathon: isMarathon,
        total: totalVal > 0 ? totalVal : null,
        rank: rankVal,
        has_random: hasRandom,
        has_mines: hasMines,
        quirks: [...quirks].sort(),
        gimmicks: {
            bpm_tl: bpmTl,
            stops,
            mines,
            has_neg_bpm: quirks.has("neg_bpm"),
        },
    };
    return { meta, notes };
}
