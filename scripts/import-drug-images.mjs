#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, "data");
const IMAGE_DIR = path.join(ROOT, "assets", "drug-images");
const MANIFEST = path.join(DATA_DIR, "drug-images.json");
const args = process.argv.slice(2);

function arg(name, fallback = "") {
  const index = args.indexOf("--" + name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

function has(name) {
  return args.includes("--" + name);
}

function normalizeApproval(value) {
  return String(value || "")
    .replace(/[\s\u3000]+/g, "")
    .toUpperCase();
}

function safeName(approval) {
  return normalizeApproval(approval)
    .replace(/^国药准字/, "")
    .replace(/[^A-Z0-9_-]/g, "");
}

function imageKey(item) {
  const approval = normalizeApproval(item && item.approval_number);
  if (approval) return "A:" + approval;
  const id = String((item && item.drug_id) || "").trim();
  return id ? "I:" + id : "";
}

function imageFilename(record) {
  return (
    safeName(record.approval_number) ||
    String(record.drug_id || "").replace(/[^A-Z0-9_-]/gi, "")
  );
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return fallback;
  }
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

const drugs = readJson(path.join(DATA_DIR, "drugs-index.json"), { records: [] });
const records = Array.isArray(drugs.records) ? drugs.records : [];
const byApproval = new Map();
const byId = new Map();
for (const record of records) {
  if (!record) continue;
  if (record.approval_number) {
    byApproval.set(normalizeApproval(record.approval_number), record);
  }
  if (record.drug_id) byId.set(String(record.drug_id), record);
}

const current = readJson(MANIFEST, {
  version: 1,
  updated_at: "",
  note: "真实药盒图优先；仅作识别，具体以手上包装和说明书为准。",
  records: []
});
const manifest = Array.isArray(current.records) ? current.records : [];
const existingByKey = new Map(
  manifest.map((item) => [imageKey(item), item]).filter(([key]) => key)
);

if (has("check")) {
  let bad = 0;
  for (const item of manifest) {
    const image = path.join(ROOT, item.image || "");
    if (!item.image || !fs.existsSync(image)) {
      console.error("MISSING_IMAGE", item.approval_number || item.drug_id, item.image);
      bad += 1;
    }
    const approval = normalizeApproval(item.approval_number);
    const exists = approval
      ? byApproval.has(approval)
      : byId.has(String(item.drug_id || ""));
    if (!exists) {
      console.error("MISSING_DRUG", item.approval_number || item.drug_id);
      bad += 1;
    }
  }
  console.log(`checked=${manifest.length} problems=${bad}`);
  process.exit(bad ? 1 : 0);
}

const sourceDir = arg("dir");
if (!sourceDir) {
  console.error(
    "用法: node scripts/import-drug-images.mjs --dir <图片目录> [--source 药师实拍/授权图] [--source-map <逐图来源.json>] [--confirm] [--dry-run] [--ffmpeg ffmpeg]"
  );
  process.exit(1);
}
if (!fs.existsSync(sourceDir)) {
  console.error("图片目录不存在:", sourceDir);
  process.exit(1);
}

fs.mkdirSync(IMAGE_DIR, { recursive: true });
const files = fs
  .readdirSync(sourceDir)
  .filter((name) => /\.(jpe?g|png|webp)$/i.test(name));
if (!files.length) {
  console.error("目录里没有 jpg/png/webp 图片");
  process.exit(1);
}

const ffmpeg = arg("ffmpeg", "ffmpeg");
const source = arg("source", "药师实拍/授权图");
const sourceUrl = arg("source-url", "");
const sourceMapFile = arg("source-map", "");
const sourceMap = sourceMapFile ? readJson(sourceMapFile, {}) : {};
const dryRun = has("dry-run");
const confirm = has("confirm");
const added = [];
const skipped = [];

for (const file of files) {
  const base = path
    .basename(file, path.extname(file))
    .replace(/^国药准字/i, "");
  const record =
    byApproval.get(normalizeApproval(base)) ||
    byId.get(base) ||
    byApproval.get(normalizeApproval("国药准字" + base));
  if (!record) {
    skipped.push(`${file}（找不到批准文号/药品ID）`);
    continue;
  }

  const name = imageFilename(record);
  if (!name) {
    skipped.push(`${file}（批准文号和药品ID都为空）`);
    continue;
  }
  const previous = existingByKey.get(imageKey(record));
  if (previous && previous.verified && !confirm) {
    skipped.push(`${file}（已有已核对图，未加 --confirm 不覆盖）`);
    continue;
  }
  const src = path.join(sourceDir, file);
  const out = path.join(IMAGE_DIR, `${name}.webp`);
  const meta =
    (sourceMap && typeof sourceMap === "object" && sourceMap[file]) || {};
  const itemSource = String(meta.source_name || source);
  const itemSourceUrl =
    String(meta.source_url || sourceUrl || (previous && previous.source_url) || "");
  const itemNote = String(meta.note || `药盒图 · ${itemSource}`);
  if (!dryRun) {
    const result = spawnSync(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        src,
        "-vf",
        "scale='min(900,iw)':-2",
        "-c:v",
        "libwebp",
        "-quality",
        "82",
        out
      ],
      { stdio: "inherit" }
    );
    if (result.status !== 0 || !fs.existsSync(out)) {
      console.error("转换失败:", file);
      skipped.push(`${file}（ffmpeg 转换失败）`);
      continue;
    }
  }

  added.push({
    approval_number: record.approval_number,
    drug_id: record.drug_id,
    drug_name: record.drug_name,
    manufacturer: record.manufacturer,
    strength: record.strength,
    image: `assets/drug-images/${name}.webp`,
    note: itemNote,
    source_name: itemSource,
    source_url: itemSourceUrl,
    verified_at: today(),
    verified: confirm
  });
}

if (!dryRun) {
  const merged = new Map(
    manifest.map((item) => [imageKey(item), item]).filter(([key]) => key)
  );
  for (const item of added) {
    merged.set(imageKey(item), item);
  }
  current.version = 2;
  current.updated_at = today();
  current.records = Array.from(merged.values()).sort((a, b) =>
    String(a.approval_number || a.drug_id || "").localeCompare(
      String(b.approval_number || b.drug_id || ""),
      "zh-CN"
    )
  );
  fs.writeFileSync(MANIFEST, JSON.stringify(current, null, 2) + "\n", "utf8");
}

console.log(`导入=${added.length} 跳过=${skipped.length}${dryRun ? "（预览）" : ""}`);
if (added.length) {
  console.log(
    added
      .map(
        (item) =>
          `${item.approval_number} ${item.drug_name} ${item.strength} verified=${item.verified}`
      )
      .join("\n")
  );
}
if (skipped.length) console.log("跳过:\n" + skipped.join("\n"));
if (!confirm && !dryRun) {
  console.log("提示：未加 --confirm 的条目不会在患者端显示；核对包装图后再加 --confirm 重跑。");
}
