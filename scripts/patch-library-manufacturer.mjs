import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const root = "D:/tmp-medguide-pages";
const manifest = JSON.parse(fs.readFileSync(path.join(root, "data/drug-images.json"), "utf8"));
const filled = manifest.records.filter((r) => r.manufacturer_checked_at && r.manufacturer);
const byId = new Map(filled.map((r) => [r.drug_id, r]));
console.log("manifest checked records:", filled.length);

const index = JSON.parse(fs.readFileSync(path.join(root, "data/drugs-index.json"), "utf8"));
let patched = 0, skippedDiff = 0, missing = 0, renamed = 0;
const touchedShards = new Set();
for (const rec of index.records) {
  const f = byId.get(rec.drug_id);
  if (!f) continue;
  if (rec.manufacturer && rec.manufacturer !== f.manufacturer) {
    rec.manufacturer_previous = rec.manufacturer; // 企业更名/旧名，按 v1.19.3 口径改为现名
    rec.manufacturer = f.manufacturer;
    rec.manufacturer_source = "360lj-product-page";
    rec.manufacturer_checked_at = f.manufacturer_checked_at;
    renamed++;
    if (rec.detail_shard) touchedShards.add(rec.detail_shard);
    continue;
  }
  if (!rec.manufacturer) {
    rec.manufacturer = f.manufacturer;
    rec.manufacturer_source = "360lj-product-page";
    rec.manufacturer_checked_at = f.manufacturer_checked_at;
    patched++;
  }
  if (rec.detail_shard) touchedShards.add(rec.detail_shard);
}
const emptyLeft = index.records.filter((r) => !r.manufacturer).length;
console.log("index patched:", patched, "renamed:", renamed, "empty left:", emptyLeft, "shards:", touchedShards.size);

let shardPatched = 0;
for (const shard of touchedShards) {
  const p = path.join(root, "data/drug-details", shard + ".json");
  if (!fs.existsSync(p)) { console.log("missing shard", shard); continue; }
  const data = JSON.parse(fs.readFileSync(p, "utf8"));
  const arr = Array.isArray(data) ? data : data.records;
  for (const rec of arr) {
    const f = byId.get(rec.drug_id);
    if (!f) continue;
    if (rec.manufacturer && rec.manufacturer !== f.manufacturer) {
      rec.manufacturer_previous = rec.manufacturer;
      rec.manufacturer = f.manufacturer;
      rec.manufacturer_source = "360lj-product-page";
      rec.manufacturer_checked_at = f.manufacturer_checked_at;
      shardPatched++;
      continue;
    }
    if (!rec.manufacturer) {
      rec.manufacturer = f.manufacturer;
      rec.manufacturer_source = "360lj-product-page";
      rec.manufacturer_checked_at = f.manufacturer_checked_at;
      shardPatched++;
    }
  }
  fs.writeFileSync(p, JSON.stringify(data));
}
console.log("shard records patched:", shardPatched);

fs.writeFileSync(path.join(root, "data/drugs-index.json"), JSON.stringify(index));
fs.writeFileSync(path.join(root, "data/drugs-index.json.gz"), zlib.gzipSync(Buffer.from(JSON.stringify(index)), { level: 9 }));
const back = JSON.parse(fs.readFileSync(path.join(root, "data/drugs-index.json"), "utf8"));
const gz = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, "data/drugs-index.json.gz"))));
console.log("readback index empty:", back.records.filter((r) => !r.manufacturer).length, "| gz empty:", gz.records.filter((r) => !r.manufacturer).length, "| gz records:", gz.records.length);

