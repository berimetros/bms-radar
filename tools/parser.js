"use strict";

const crypto = require("crypto");
const { isUtf8 } = require("node:buffer");

const UTF8_DECODER = new TextDecoder("utf-8");
const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });
const SJIS_DECODER = new TextDecoder("shift_jis");

const KEY_LANES = {
  "11": 1,
  "12": 2,
  "13": 3,
  "14": 4,
  "15": 5,
  "18": 6,
  "19": 7,
  "16": 0, // 7-key SP turntable (scratch)
};

const LN_LANES = {
  "51": 1,
  "52": 2,
  "53": 3,
  "54": 4,
  "55": 5,
  "58": 6,
  "59": 7,
  "56": 0,
};

const MINE_LANES = {
  D1: 1,
  D2: 2,
  D3: 3,
  D4: 4,
  D5: 5,
  D8: 6,
  D9: 7,
  D6: 0,
};

const USED_CHANNELS = new Set([
  "02",
  "03",
  "08",
  "09",
  "SC",
  ...Object.keys(KEY_LANES),
  ...Object.keys(LN_LANES),
  ...Object.keys(MINE_LANES),
]);

// Fast O(1) lookup tables for zero-allocation channel and 2-char ID parsing
const CH_UNUSED = 0;
const CH_MEASURE_LEN = 1;
const CH_BPM = 2;
const CH_EXBPM = 3;
const CH_SCROLL = 4;
const CH_STOP = 5;
const CH_NOTE = 6;
const CH_LN = 7;
const CH_MINE = 8;

const CH_KIND = new Uint8Array(65536);
const CH_LANE = new Int8Array(65536);

function chKey(c0, c1) {
  return ((c0 & 0xff) << 8) | (c1 & 0xff);
}
function registerCh(str, kind, lane = 0) {
  const k = chKey(str.charCodeAt(0), str.charCodeAt(1));
  CH_KIND[k] = kind;
  CH_LANE[k] = lane;
}
registerCh("02", CH_MEASURE_LEN);
registerCh("03", CH_BPM);
registerCh("08", CH_EXBPM);
registerCh("SC", CH_SCROLL);
registerCh("09", CH_STOP);
for (const [ch, lane] of Object.entries(KEY_LANES)) registerCh(ch, CH_NOTE, lane);
for (const [ch, lane] of Object.entries(LN_LANES)) registerCh(ch, CH_LN, lane);
for (const [ch, lane] of Object.entries(MINE_LANES)) registerCh(ch, CH_MINE, lane);

function toUpperAscii(code) {
  return code >= 97 && code <= 122 ? code - 32 : code;
}

const HEX_VAL = new Int8Array(128).fill(-1);
for (let c = 48; c <= 57; c++) HEX_VAL[c] = c - 48;
for (let c = 65; c <= 70; c++) HEX_VAL[c] = c - 55;
for (let c = 97; c <= 102; c++) HEX_VAL[c] = c - 87;

const TWO_CHAR_CACHE = new Array(128 * 128);
for (let a = 32; a < 127; a++) {
  const ua = toUpperAscii(a);
  if (!((ua >= 48 && ua <= 57) || (ua >= 65 && ua <= 90))) continue;
  for (let b = 32; b < 127; b++) {
    const ub = toUpperAscii(b);
    if (!((ub >= 48 && ub <= 57) || (ub >= 65 && ub <= 90))) continue;
    TWO_CHAR_CACHE[(ua << 7) | ub] = String.fromCharCode(ua, ub);
  }
}

function isDigit(code) {
  return code >= 48 && code <= 57;
}

function isAlphaNum(code) {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

function isTrimWs(code) {
  if (code <= 32) return true;
  if (code < 0xa0) return false;
  return (
    code === 0xa0 ||
    code === 0x3000 ||
    code === 0xfeff ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f
  );
}

/**
 * Decode BMS buffer: use native UTF-8 decoding when valid UTF-8, falling back to Shift_JIS.
 * Strips UTF-8 BOM if present.
 * @param {Buffer} buf
 * @returns {string}
 */
function decodeBmsBuffer(buf) {
  let text;
  if (typeof isUtf8 === "function") {
    text = isUtf8(buf) ? buf.toString("utf8") : SJIS_DECODER.decode(buf);
  } else {
    try {
      text = UTF8_FATAL_DECODER.decode(buf);
    } catch {
      text = SJIS_DECODER.decode(buf);
    }
  }
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  return text;
}

const MAX_BMS_FILE_BYTES = 32 * 1024 * 1024;
const MAX_RAW_EVENTS = 150000;

/**
 * Parse a 7-key SP BMS/BME/BML buffer into timeline events and metadata.
 * @param {Buffer} buf
 * @param {string|null} [precomputedMd5]
 */
function parseBms(buf, precomputedMd5 = null) {
  if (!buf || buf.byteLength > MAX_BMS_FILE_BYTES) {
    const mb = buf ? (buf.byteLength / (1024 * 1024)).toFixed(1) : "0";
    throw new Error(`Chart file exceeds safety limit (${mb} MB > ${MAX_BMS_FILE_BYTES / (1024 * 1024)} MB)`);
  }
  const md5 = precomputedMd5 || crypto.createHash("md5").update(buf).digest("hex");
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");

  const txt = decodeBmsBuffer(buf);

  let baseBpm = 130;
  let lnObj = null;
  let lnType = 1;
  let title = "";
  let subtitle = "";
  let artist = "";
  let playLevel = "";
  let total = null;

  const exBpm = {};
  const stops = {};
  const scrolls = {};
  const measureLen = {};
  const rawEvents = [];

  // Simplified #RANDOM / #IF handling: pick the 1st branch (#IF 1).
  const ifStack = [];
  const isActive = () => {
    for (let i = 0; i < ifStack.length; i++) {
      if (!ifStack[i]) return false;
    }
    return true;
  };

  let pos = 0;
  const txtLen = txt.length;
  while (pos < txtLen) {
    let nl = txt.indexOf("\n", pos);
    if (nl < 0) nl = txtLen;

    let s = pos;
    let e = nl;
    pos = nl + 1;

    while (s < e && isTrimWs(txt.charCodeAt(s))) s++;
    if (s >= e || txt.charCodeAt(s) !== 35) continue; // '#'
    while (e > s && isTrimWs(txt.charCodeAt(e - 1))) e--;

    const c1 = txt.charCodeAt(s + 1);
    if (c1 === 82 || c1 === 114) {
      if (e - s >= 8 && /^#RANDOM\s+\d+/i.test(txt.slice(s, e))) continue;
    } else if (c1 === 73 || c1 === 105) {
      if (e - s >= 4) {
        const mIf = txt.slice(s, e).match(/^#IF\s+(\d+)/i);
        if (mIf) {
          ifStack.push(parseInt(mIf[1], 10) === 1);
          continue;
        }
      }
    } else if (c1 === 69 || c1 === 101) {
      const len = e - s;
      if (len === 5 && /^#ELSE$/i.test(txt.slice(s, e))) {
        if (ifStack.length > 0) {
          ifStack[ifStack.length - 1] = !ifStack[ifStack.length - 1];
        }
        continue;
      }
      if (len === 6 && /^#ENDIF$/i.test(txt.slice(s, e))) {
        ifStack.pop();
        continue;
      }
    }
    if (!isActive()) continue;

    const lineLen = e - s;
    // Channel data: #MMMCC:DATA
    if (
      lineLen >= 7 &&
      txt.charCodeAt(s + 6) === 58 &&
      isDigit(c1) &&
      isDigit(txt.charCodeAt(s + 2)) &&
      isDigit(txt.charCodeAt(s + 3)) &&
      isAlphaNum(txt.charCodeAt(s + 4)) &&
      isAlphaNum(txt.charCodeAt(s + 5))
    ) {
      const chIdx =
        (toUpperAscii(txt.charCodeAt(s + 4)) << 8) | toUpperAscii(txt.charCodeAt(s + 5));
      const kind = CH_KIND[chIdx];
      if (kind === CH_UNUSED) continue;

      const measure =
        (c1 - 48) * 100 + (txt.charCodeAt(s + 2) - 48) * 10 + (txt.charCodeAt(s + 3) - 48);

      let bs = s + 7;
      const be = e;
      while (bs < be && isTrimWs(txt.charCodeAt(bs))) bs++;

      if (kind === CH_MEASURE_LEN) {
        if (bs < be) {
          const v = parseFloat(txt.slice(bs, be));
          if (!Number.isNaN(v) && v > 0) measureLen[measure] = v;
        }
        continue;
      }

      const bLen = be - bs;
      if (bLen < 2) continue;
      const n = bLen >> 1;
      const chLane = CH_LANE[chIdx];

      for (let i = 0; i < n; i++) {
        const p = bs + i * 2;
        const d0 = txt.charCodeAt(p);
        const d1 = txt.charCodeAt(p + 1);
        if (d0 === 48 && d1 === 48) continue;

        if (kind === CH_BPM) {
          let bpmVal;
          if (d0 < 128 && d1 < 128 && HEX_VAL[d0] >= 0 && HEX_VAL[d1] >= 0) {
            bpmVal = (HEX_VAL[d0] << 4) | HEX_VAL[d1];
          } else {
            bpmVal = parseInt(txt.slice(p, p + 2), 16);
          }
          if (!Number.isNaN(bpmVal) && bpmVal > 0) {
            rawEvents.push({
              measure,
              frac: i / n,
              order: 0,
              type: "bpm",
              lane: 0,
              value: bpmVal,
              id: "",
              beat: 0,
            });
          }
        } else {
          const u0 = toUpperAscii(d0);
          const u1 = toUpperAscii(d1);
          const val =
            (u0 < 128 && u1 < 128 && TWO_CHAR_CACHE[(u0 << 7) | u1]) ||
            txt.slice(p, p + 2).toUpperCase();
          const frac = i / n;
          if (kind === CH_NOTE) {
            rawEvents.push({ measure, frac, order: 2, type: "note", lane: chLane, value: 0, id: val, beat: 0 });
          } else if (kind === CH_LN) {
            rawEvents.push({ measure, frac, order: 2, type: "ln", lane: chLane, value: 0, id: val, beat: 0 });
          } else if (kind === CH_EXBPM) {
            rawEvents.push({ measure, frac, order: 0, type: "exbpm", lane: 0, value: 0, id: val, beat: 0 });
          } else if (kind === CH_SCROLL) {
            rawEvents.push({ measure, frac, order: 1, type: "scroll", lane: 0, value: 0, id: val, beat: 0 });
          } else if (kind === CH_STOP) {
            rawEvents.push({ measure, frac, order: 3, type: "stop", lane: 0, value: 0, id: val, beat: 0 });
          } else if (kind === CH_MINE) {
            rawEvents.push({ measure, frac, order: 2, type: "mine", lane: chLane, value: 0, id: val, beat: 0 });
          }
        }
        if (rawEvents.length > MAX_RAW_EVENTS) {
          throw new Error(`Chart exceeds safety limit (>${MAX_RAW_EVENTS} events)`);
        }
      }
      continue;
    }

    // Header command: #KEY VALUE (early reject #WAVxx/#BMPxx/etc. before any string slice)
    const u1 = toUpperAscii(c1);
    // Target keys only start with B(66), T(84), S(83), A(65), P(80), L(76)
    if (u1 !== 66 && u1 !== 84 && u1 !== 83 && u1 !== 65 && u1 !== 80 && u1 !== 76) continue;
    // If starts with 'B', only BPM / BPMxx have 2nd char 'P'(80) -> skip #BMPxx/#BGAxx/#BACKBMP immediately
    if (u1 === 66 && lineLen > 2 && toUpperAscii(txt.charCodeAt(s + 2)) !== 80) continue;

    let sp = s + 1;
    while (sp < e && isAlphaNum(txt.charCodeAt(sp))) sp++;
    if (sp <= s + 1 || sp >= e) continue;
    const spCode = txt.charCodeAt(sp);
    if (spCode !== 32 && spCode !== 9 && spCode !== 0x3000 && spCode !== 0xa0) continue;

    const k = txt.slice(s + 1, sp).toUpperCase();
    if (k === "BPM") {
      const x = parseFloat(txt.slice(sp + 1, e).trim());
      if (!Number.isNaN(x) && x > 0) baseBpm = x;
    } else if (k === "TITLE") {
      title = txt.slice(sp + 1, e).trim();
    } else if (k === "SUBTITLE") {
      subtitle = txt.slice(sp + 1, e).trim();
    } else if (k === "ARTIST") {
      artist = txt.slice(sp + 1, e).trim();
    } else if (k === "PLAYLEVEL") {
      playLevel = txt.slice(sp + 1, e).trim();
    } else if (k === "TOTAL") {
      const x = parseFloat(txt.slice(sp + 1, e).trim());
      if (!Number.isNaN(x)) total = x;
    } else if (k === "LNOBJ") {
      lnObj = txt.slice(sp + 1, e).trim().toUpperCase();
    } else if (k === "LNTYPE") {
      lnType = parseInt(txt.slice(sp + 1, e).trim(), 10) || 1;
    } else if (k.length === 5 && k.startsWith("BPM")) {
      const x = parseFloat(txt.slice(sp + 1, e).trim());
      if (!Number.isNaN(x) && x > 0) exBpm[k.slice(3)] = x;
    } else if (k.length === 6 && k.startsWith("STOP")) {
      const x = parseFloat(txt.slice(sp + 1, e).trim());
      if (!Number.isNaN(x)) stops[k.slice(4)] = x;
    } else if (k.length === 8 && k.startsWith("SCROLL")) {
      const x = parseFloat(txt.slice(sp + 1, e).trim());
      if (!Number.isNaN(x)) scrolls[k.slice(6)] = x;
    }
  }

  // Build cumulative beat positions (1 standard 4/4 measure = 4 beats)
  let maxMeasure = 0;
  for (const ev of rawEvents) {
    if (ev.measure > maxMeasure) maxMeasure = ev.measure;
  }
  const measureStartBeat = [0];
  let hasShortMeasure = false;
  for (let m = 0; m <= maxMeasure + 1; m++) {
    const len = measureLen[m] !== undefined ? measureLen[m] : 1.0;
    if (m <= maxMeasure && len > 0 && len < 0.5) hasShortMeasure = true;
    measureStartBeat[m + 1] = measureStartBeat[m] + len * 4.0;
  }

  if (hasShortMeasure) {
    for (let m = 0; m <= maxMeasure; m++) {
      const len = measureLen[m] !== undefined ? measureLen[m] : 1.0;
      if (len > 0 && len < 0.5) {
        rawEvents.push({ measure: m, frac: 0, order: -1, type: "barline", len });
      }
    }
  }

  for (const ev of rawEvents) {
    const len = measureLen[ev.measure] !== undefined ? measureLen[ev.measure] : 1.0;
    ev.beat = measureStartBeat[ev.measure] + ev.frac * len * 4.0;
  }
  rawEvents.sort((a, b) => a.beat - b.beat || a.order - b.order);

  let curBeat = 0;
  let curTime = 0;
  let curBpm = baseBpm;
  let curScroll = 1.0;

  const notes = [];
  const mines = [];
  const bpmChanges = [];
  const stopEvents = [];
  const scrollEvents = [];
  const barlines = [];

  const openLn = {};
  const lastNoteByLane = {};

  for (const ev of rawEvents) {
    const db = ev.beat - curBeat;
    if (db > 0) {
      curTime += db * (60.0 / curBpm);
      curBeat = ev.beat;
    }

    if (ev.type === "bpm") {
      if (ev.value > 0 && ev.value !== curBpm) {
        bpmChanges.push({ time: curTime, from: curBpm, to: ev.value });
        curBpm = ev.value;
      }
    } else if (ev.type === "exbpm") {
      const nb = exBpm[ev.id];
      if (nb && nb > 0 && nb !== curBpm) {
        bpmChanges.push({ time: curTime, from: curBpm, to: nb });
        curBpm = nb;
      }
    } else if (ev.type === "scroll") {
      const ns = scrolls[ev.id];
      if (ns !== undefined && ns !== curScroll) {
        scrollEvents.push({ time: curTime, from: curScroll, to: ns });
        curScroll = ns;
      }
    } else if (ev.type === "stop") {
      const sv = stops[ev.id];
      if (sv && sv > 0) {
        const dur = (sv / 192.0) * (240.0 / curBpm);
        stopEvents.push({ time: curTime, dur, bpm: curBpm });
        curTime += dur;
      }
    } else if (ev.type === "note") {
      if (lnObj && ev.id === lnObj && lastNoteByLane[ev.lane]) {
        const prev = lastNoteByLane[ev.lane];
        prev.isLn = true;
        prev.endTime = curTime;
        prev.endBeat = curBeat;
        lastNoteByLane[ev.lane] = null;
      } else {
        const n = {
          time: curTime,
          beat: curBeat,
          lane: ev.lane,
          bpm: curBpm,
          scroll: curScroll,
          isLn: false,
          endTime: curTime,
          endBeat: curBeat,
        };
        notes.push(n);
        lastNoteByLane[ev.lane] = n;
      }
    } else if (ev.type === "ln") {
      if (openLn[ev.lane]) {
        openLn[ev.lane].endTime = curTime;
        openLn[ev.lane].endBeat = curBeat;
        openLn[ev.lane] = null;
      } else {
        const n = {
          time: curTime,
          beat: curBeat,
          lane: ev.lane,
          bpm: curBpm,
          scroll: curScroll,
          isLn: true,
          endTime: curTime,
          endBeat: curBeat,
        };
        notes.push(n);
        openLn[ev.lane] = n;
      }
    } else if (ev.type === "mine") {
      mines.push({ time: curTime, lane: ev.lane, bpm: curBpm });
    } else if (ev.type === "barline") {
      barlines.push({ time: curTime, len: ev.len, bpm: curBpm });
    }
  }

  const fullTitle = subtitle ? `${title} ${subtitle}`.trim() : title;

  return {
    title,
    subtitle,
    fullTitle,
    artist,
    playLevel,
    total,
    baseBpm,
    lnType,
    md5,
    sha256,
    notes,
    mines,
    bpmChanges,
    stopEvents,
    scrollEvents,
    barlines,
  };
}

module.exports = {
  parseBms,
  decodeBmsBuffer,
  MAX_BMS_FILE_BYTES,
  MAX_RAW_EVENTS,
  KEY_LANES,
  LN_LANES,
  MINE_LANES,
};
