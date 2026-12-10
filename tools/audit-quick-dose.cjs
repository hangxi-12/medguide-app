const fs = require("fs");
const path = require("path");
const quick = require("../quick-dose.js");

const ROOT = path.resolve(__dirname, "..");
const detailsDir = path.join(ROOT, "data", "drug-details");
const records = [];
for (const file of fs.readdirSync(detailsDir)) {
  if (!file.endsWith(".json")) continue;
  const data = JSON.parse(fs.readFileSync(path.join(detailsDir, file), "utf8"));
  for (const record of data.records || []) records.push(record);
}

const parsed = records.map((record) => ({ record, result: quick.build(record) }));
const high = parsed.filter((item) => item.result.confident);
console.log("total", records.length, "high", high.length, (high.length / records.length * 100).toFixed(1) + "%");

const samples = [
  "021-枸橼酸氯米芬片",
  "036-坐珠达西",
  "052-酒石酸托特罗定胶囊",
  "074-复方硫酸沙丁胺醇气雾剂",
  "094-金嗓清音丸",
  "099-益肾壮阳膏"
];
for (const key of samples) {
  const id = key.slice(0, 3);
  const item = parsed.find(({ record }) => String(record.drug_id) === id);
  if (!item) continue;
  const r = item.result;
  console.log(id, item.record.drug_name, "=>", r.confident, r.doseValue, r.frequencyValue, r.lowReason);
}

const out = path.join(ROOT, "..", "用药说明-首屏高置信100条-js.csv");
const pyCsv = path.join(ROOT, "..", "用药说明-首屏高置信100条.csv");
let sample = high.slice(0, 100);
if (fs.existsSync(pyCsv)) {
  const text = fs.readFileSync(pyCsv, "utf8").replace(/^\ufeff/, "");
  const rows = [];
  const lines = text.split(/\r?\n/).filter(Boolean);
  const headers = lines.shift().split(",");
  for (const line of lines) {
    const cells = [];
    let cell = "";
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"' && quoted && line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = !quoted;
      } else if (ch === "," && !quoted) {
        cells.push(cell);
        cell = "";
      } else {
        cell += ch;
      }
    }
    cells.push(cell);
    const row = {};
    headers.forEach((header, index) => { row[header] = cells[index] || ""; });
    rows.push(row);
  }
  sample = rows.map((row) => {
    const item = parsed.find(({ record }) => String(record.drug_id) === row.drug_id);
    return item ? { record: item.record, result: item.result, py: row } : null;
  }).filter(Boolean);
  let diff = 0;
  for (const item of sample) {
    const r = item.result;
    if (item.py.dose !== r.doseValue || item.py.freq !== r.frequencyValue || item.py.timing !== r.timing) {
      diff += 1;
      console.log("DIFF", item.record.drug_id, item.record.drug_name, "py", item.py.dose, item.py.freq, item.py.timing, "js", r.doseValue, r.frequencyValue, r.timing);
    }
  }
  console.log("sample", sample.length, "diff", diff);
}
const esc = (value) => '"' + String(value == null ? "" : value).replace(/"/g, '""') + '"';
const lines = ["编号,drug_id,drug_name,dose,freq,timing,confident,lowReason"];
sample.forEach((item, index) => {
  const r = item.result;
  lines.push([
    index + 1,
    item.record.drug_id,
    item.record.drug_name,
    r.doseValue,
    r.frequencyValue,
    r.timing,
    r.confident,
    r.lowReason
  ].map(esc).join(","));
});
fs.writeFileSync(out, "\ufeff" + lines.join("\r\n"), "utf8");
console.log("written", out);
