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
  const name = key.slice(4);
  const item = parsed.find(({ record }) => String(record.drug_id) === id || record.drug_name === name);
  if (!item) continue;
  const r = item.result;
  console.log(id, item.record.drug_name, "=>", r.confident, r.doseValue, r.frequencyValue, r.lowReason);
}

const parserCases = [
  ["全角数字", "口服。一次30ml，一日３次。", true, "30ml", "一天3次"],
  ["小数剂量", "口服。一次0.5片，一日2次。", true, "0.5片", "一天2次"],
  ["隔日一次", "每次1枚，隔日1次。", true, "1枚", "每2天1次"],
  ["区间中间单位", "口服。一次3.1g～9.4g，一日1～2次。", false],
  ["逐渐加量", "开始每次6.25~12.5mg,一日两次,按需要及耐受量渐增至50~200mg。", false],
  ["最大剂量", "口服，一次0.6～1.5g，一次量不得超过3g，一日3次。", false],
  ["多适应证剂量", "高脂血症：一次0.4～0.6g，一日3次。口腔溃疡：一次0.6g，一日3次。", false],
  ["一次口服另一剂量", "成人一次0.75g，一日3次。治疗淋病:一次口服4.5g。", false]
];
let parserFailures = 0;
for (const [name, text, confident, dose, frequency] of parserCases) {
  const result = quick.build({ drug_name: "测试药", how_to_take_label: text });
  const ok = result.confident === confident &&
    (!confident || (result.doseValue === dose && result.frequencyValue === frequency));
  console.log(ok ? "PASS" : "FAIL", name, "=>", result.doseValue, result.frequencyValue, result.lowReason);
  if (!ok) parserFailures += 1;
}
if (parserFailures) process.exitCode = 1;

const timed = quick.build({
  drug_name: "测试药",
  how_to_take_label: "口服。一次1片，一日3次，饭后服用。"
});
const timedOk = timed.confident &&
  timed.doseValue === "1片" &&
  timed.frequencyValue === "一天3次" &&
  timed.timing === "饭后";
console.log(timedOk ? "PASS" : "FAIL", "服用时间独立展示 =>", timed.doseValue, timed.frequencyValue, timed.timing);
if (!timedOk) process.exitCode = 1;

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
