"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const DEFAULT_PACK_BIN = path.join(__dirname, ".bms-pack.bin");
const DEFAULT_PACK_IDX = path.join(__dirname, ".bms-pack.idx");

/**
 * Simple append-only compressed BMS content cache on local SSD.
 * Index format (UTF-8 lines): "<md5>\t<offset>\t<compLen>\n"
 * Binary format: raw deflateRaw chunks concatenated at recorded offsets.
 */
class BmsPackCache {
  constructor(binPath = DEFAULT_PACK_BIN, idxPath = DEFAULT_PACK_IDX) {
    this.binPath = path.resolve(binPath);
    this.idxPath = path.resolve(idxPath);
    /** @type {Map<string, {offset: number, compLen: number}>} */
    this.index = new Map();
    this.binSize = 0;
    this.readFd = null;
    this.appendBinChunks = [];
    this.appendIdxLines = [];
    this.pendingAppendBytes = 0;
    this.pendingOffset = 0;
    this._loadIndex();
  }

  _loadIndex() {
    if (!fs.existsSync(this.binPath) || !fs.existsSync(this.idxPath)) {
      return;
    }
    try {
      const stat = fs.statSync(this.binPath);
      this.binSize = stat.size;
      this.pendingOffset = stat.size;
      const text = fs.readFileSync(this.idxPath, "utf8");
      const len = text.length;
      let pos = 0;
      while (pos < len) {
        let nl = text.indexOf("\n", pos);
        if (nl < 0) nl = len;
        let end = nl;
        if (end > pos && text.charCodeAt(end - 1) === 13) end--;
        if (end > pos) {
          const t1 = text.indexOf("\t", pos);
          if (t1 > pos && t1 < end) {
            const t2 = text.indexOf("\t", t1 + 1);
            if (t2 > t1 && t2 < end) {
              const md5 = text.slice(pos, t1);
              const offset = Number(text.slice(t1 + 1, t2));
              const compLen = Number(text.slice(t2 + 1, end));
              if (
                md5.length === 32 &&
                Number.isFinite(offset) &&
                Number.isFinite(compLen) &&
                offset >= 0 &&
                compLen > 0 &&
                offset + compLen <= this.binSize
              ) {
                this.index.set(md5, { offset, compLen });
              }
            }
          }
        }
        pos = nl + 1;
      }
    } catch {
      this.index.clear();
      this.binSize = 0;
      this.pendingOffset = 0;
    }
  }

  has(md5) {
    return Boolean(md5 && this.index.has(md5));
  }

  getMeta(md5) {
    return md5 ? this.index.get(md5) || null : null;
  }

  openForRead() {
    if (this.readFd === null && fs.existsSync(this.binPath)) {
      this.readFd = fs.openSync(this.binPath, "r");
    }
  }

  closeRead() {
    if (this.readFd !== null) {
      try {
        fs.closeSync(this.readFd);
      } catch {}
      this.readFd = null;
    }
  }

  /**
   * Read compressed chunk for md5 as a standalone ArrayBuffer (transferable to workers).
   * @param {string} md5
   * @returns {{ab: ArrayBuffer, byteLength: number} | null}
   */
  readCompressedAb(md5) {
    const meta = this.index.get(md5);
    if (!meta) return null;
    this.openForRead();
    if (this.readFd === null) return null;
    const out = new Uint8Array(meta.compLen);
    const bytesRead = fs.readSync(this.readFd, out, 0, meta.compLen, meta.offset);
    if (bytesRead !== meta.compLen) return null;
    return { ab: out.buffer, byteLength: meta.compLen };
  }

  /**
   * Queue a compressed buffer (Uint8Array/Buffer) to be appended to the pack file.
   */
  queueAppendCompressed(md5, compBuf) {
    if (!md5 || md5.length !== 32 || !compBuf || compBuf.byteLength === 0) return;
    if (this.index.has(md5)) return;
    const offset = this.pendingOffset;
    const compLen = compBuf.byteLength;
    this.index.set(md5, { offset, compLen });
    this.appendBinChunks.push(compBuf);
    this.appendIdxLines.push(`${md5}\t${offset}\t${compLen}\n`);
    this.pendingAppendBytes += compLen;
    this.pendingOffset += compLen;
  }

  flushAppends() {
    if (this.appendBinChunks.length === 0) return 0;
    const added = this.appendBinChunks.length;
    let binFd = null;
    try {
      this.closeRead();
      fs.mkdirSync(path.dirname(this.binPath), { recursive: true });
      binFd = fs.openSync(this.binPath, "a");
      const merged = Buffer.concat(this.appendBinChunks);
      fs.writeSync(binFd, merged, 0, merged.byteLength);
      fs.closeSync(binFd);
      binFd = null;
      fs.appendFileSync(this.idxPath, this.appendIdxLines.join(""), "utf8");
      this.binSize = this.pendingOffset;
      return added;
    } catch {
      if (binFd !== null) {
        try { fs.closeSync(binFd); } catch {}
      }
      this.pendingOffset = this.binSize;
      return 0;
    } finally {
      this.appendBinChunks = [];
      this.appendIdxLines = [];
      this.pendingAppendBytes = 0;
    }
  }
}

function compressBmsBuffer(buf) {
  return zlib.deflateRawSync(buf, { level: 1 });
}

function decompressBmsBuffer(compBuf) {
  return zlib.inflateRawSync(compBuf);
}

module.exports = {
  DEFAULT_PACK_BIN,
  DEFAULT_PACK_IDX,
  BmsPackCache,
  compressBmsBuffer,
  decompressBmsBuffer,
};
