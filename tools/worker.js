"use strict";

const fs = require("fs");
const crypto = require("crypto");
const { parentPort, workerData } = require("worker_threads");
const { parseBms, MAX_BMS_FILE_BYTES } = require("./parser");
const { analyzeChart, buildRecordFromAnalyzed } = require("./analyzer");
const { compressBmsBuffer, decompressBmsBuffer } = require("./packcache");

const MAX_PACK_CACHE_BYTES = 2 * 1024 * 1024;

const skipExistingMd5 = Boolean(workerData && workerData.skipExistingMd5);
const existingMd5Set =
  skipExistingMd5 && workerData && Array.isArray(workerData.existingMd5List)
    ? new Set(workerData.existingMd5List)
    : null;
const wantPackCompress = Boolean(workerData && workerData.wantPackCompress);

parentPort.on("message", (batch) => {
  const results = new Array(batch.length);
  const transfers = [];

  for (let i = 0; i < batch.length; i++) {
    const item = batch[i];
    const { idx, filePath, readPath, preMd5, ab, byteOffset, byteLength, compressed, alreadyPacked } = item;
    const actualPath = readPath || filePath;
    try {
      let buf;
      let md5;
      if (ab) {
        const rawView = Buffer.from(ab, byteOffset || 0, byteLength);
        if (compressed) {
          buf = decompressBmsBuffer(rawView);
          md5 = preMd5 || crypto.createHash("md5").update(buf).digest("hex");
        } else {
          buf = rawView;
          md5 = crypto.createHash("md5").update(buf).digest("hex");
        }
      } else {
        buf = fs.readFileSync(actualPath);
        md5 = crypto.createHash("md5").update(buf).digest("hex");
      }

      if (buf.byteLength > MAX_BMS_FILE_BYTES) {
        const mb = (buf.byteLength / (1024 * 1024)).toFixed(1);
        results[i] = {
          idx,
          status: "error",
          filePath,
          error: `Chart file exceeds safety limit (${mb} MB > ${MAX_BMS_FILE_BYTES / (1024 * 1024)} MB)`,
        };
        continue;
      }

      if (existingMd5Set && existingMd5Set.has(md5)) {
        results[i] = { idx, status: "skip_existing", md5 };
        continue;
      }

      const parsed = parseBms(buf, md5);
      const { raw, scores } = analyzeChart(parsed);
      const rec = buildRecordFromAnalyzed(filePath, parsed, raw, scores);

      let compAb = null;
      let compLen = 0;
      if (wantPackCompress && !compressed && !alreadyPacked && buf.byteLength > 0 && buf.byteLength <= MAX_PACK_CACHE_BYTES) {
        const cbuf = compressBmsBuffer(buf);
        const copy = new Uint8Array(cbuf.byteLength);
        copy.set(cbuf);
        compAb = copy.buffer;
        compLen = copy.byteLength;
        transfers.push(compAb);
      }

      results[i] = { idx, status: "ok", md5: parsed.md5, rec, compAb, compLen };
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "EISDIR") && (preMd5 || readPath)) {
        results[i] = { idx, status: "skip_missing" };
        continue;
      }
      results[i] = {
        idx,
        status: "error",
        filePath,
        error: err && err.message ? err.message : String(err),
      };
    }
  }

  if (transfers.length > 0) {
    parentPort.postMessage(results, transfers);
  } else {
    parentPort.postMessage(results);
  }
});
