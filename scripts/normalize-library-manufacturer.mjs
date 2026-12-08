import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const root = "D:/tmp-medguide-pages";
const QUAL = /^(国产|中国(\/[^()（）]*)?|原[^()（）]*)$/;
const STRUCT = /(公司|厂|集团|药业|制药|药厂|分厂|车间)/;

function cleanName(raw) {
  let s = String(raw || "").trim();
  const re = /[（(]([^()（）]{1,24})[)）]/g;
  s = s.replace(re, (whole, inner) => {
    const t = inner.trim();
    if (STRUCT.test(t)) return whole;          // 保留 (集团)/(伊春)/(药业) 这类结构名
    if (QUAL.test(t)) return "";               // 去掉 (国产)/(中国/江西)/(原…)
    return whole;
  });
  return s.replace(/\s+/g, " ").trim();
}

const mode = process.argv.includes("--apply") ? "apply" : "dry";
const index = JSON.parse(fs.readFileSync(path.join(root, "data/drugs-index.json"), "utf8"));
const changes = [];
for (const r of index.records) {
  if (!r.manufacturer) continue;
  const next = cleanName(r.manufacturer);
  if (next && next !== r.manufacturer) changes.push([r, next]);
}
const samples = {};
for (const [r, next] of changes) {
  const k = r.manufacturer.match(/[（(][^()（）]{1,12}[)）]/)?.[0] || "?";
  samples[k] = (samples[k] || 0) + 1;
}
console.log(mode, "changes", changes.length, "of", index.records.length);
Object.entries(samples).sort((a, b) => b[1] - a[1]).slice(0, 10).forEach(([k, v]) => console.log(" ", v, k));
console.log("samples:", changes.slice(0, 5).map(([r, n]) => `${r.manufacturer} -> ${n}`));
if (mode !== "apply") process.exit(0);

const touched = new Set();
for (const [r, next] of changes) {
  r.manufacturer_previous = r.manufacturer;
  r.manufacturer = next;
  if (r.detail_shard) touched.add(r.detail_shard);
}
const byId = new Map(changes.map(([r, n]) => [r.drug_id, n]));
let shardCount = 0;
for (const shard of touched) {
  const p = path.join(root, "data/drug-details", shard + ".json");
  if (!fs.existsSync(p)) continue;
  const data = JSON.parse(fs.readFileSync(p, "utf8"));
  const arr = Array.isArray(data) ? data : data.records;
  for (const rec of arr) {
    const next = byId.get(rec.drug_id);
    if (!next || !rec.manufacturer) continue;
    if (rec.manufacturer === next) continue;
    rec.manufacturer_previous = rec.manufacturer;
    rec.manufacturer = next;
    shardCount++;
  }
  fs.writeFileSync(p, JSON.stringify(data));
}
fs.writeFileSync(path.join(root, "data/drugs-index.json"), JSON.stringify(index));
fs.writeFileSync(path.join(root, "data/drugs-index.json.gz"), zlib.gzipSync(Buffer.from(JSON.stringify(index)), { level: 9 }));
const back = JSON.parse(fs.readFileSync(path.join(root, "data/drugs-index.json"), "utf8"));
const left = back.records.filter((r) => r.manufacturer && /[（(]\s*(国产|中国(\/|）|\))|原)/.test(r.manufacturer)).length;
console.log("shards", touched.size, "shardRecords", shardCount, "leftQualifier", left);
