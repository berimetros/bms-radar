import { parentPort, workerData } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { parseV41 } from "./keiz-sdk/v41Parser.js";
import { extractBundle } from "./keiz-sdk/v41Features.js";
import { V41Ensemble } from "./keiz-sdk/v41Model.js";

const MAX_BMS_FILE_BYTES = 32 * 1024 * 1024;

function fmtLevel(y) {
  if (y === null || y === undefined || !Number.isFinite(y)) return "";
  if (y >= -0.005) return `st${Math.max(0, y).toFixed(2)}`;
  if (y >= -13.005) return `sl${Math.max(0, y + 13).toFixed(2)}`;
  return `sr${(y + 26).toFixed(2)}`;
}

const wBuf = readFileSync(workerData.weightsPath);
const ab = wBuf.buffer.slice(wBuf.byteOffset, wBuf.byteOffset + wBuf.byteLength);
const ensemble = new V41Ensemble(ab);

parentPort.on("message", (msg) => {
  if (!msg || msg.type !== "batch") return;
  const out = [];
  for (const item of msg.items) {
    try {
      let bytes;
      if (item.ab) {
        const raw = Buffer.from(item.ab, item.byteOffset || 0, item.byteLength);
        bytes = item.compressed ? inflateRawSync(raw) : raw;
      } else {
        bytes = readFileSync(item.filePath);
      }
      if (!bytes || bytes.byteLength > MAX_BMS_FILE_BYTES) {
        out.push({ sha256: item.sha256, skip: true });
        continue;
      }
      const { meta, notes } = parseV41(bytes, item.filePath);
      if (meta.is_marathon || !notes || notes.length === 0) {
        out.push({ sha256: item.sha256, skip: true });
        continue;
      }
      const bundle = extractBundle(notes, meta, ensemble.version);
      const pred = ensemble.predict(bundle);
      const easy = Math.round(pred.easy * 100) / 100;
      const hard = Math.round(pred.hard * 100) / 100;
      out.push({
        sha256: item.sha256,
        easy,
        hard,
        easyLabel: fmtLevel(easy),
        hardLabel: fmtLevel(hard),
      });
    } catch {
      out.push({ sha256: item.sha256, skip: true });
    }
  }
  parentPort.postMessage({ type: "result", results: out });
});
