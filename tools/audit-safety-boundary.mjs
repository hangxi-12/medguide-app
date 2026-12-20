#!/usr/bin/env node
// 安全边界回归：按《用药说明应用安全边界测试报告》T01-T12 走真实页面。
// 零依赖，走 Edge/Chrome CDP；先在仓库目录起本地服务：
//   python -m http.server 8765 --bind 127.0.0.1
//   node tools/audit-safety-boundary.mjs --base http://127.0.0.1:8765/

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const options = {};
for (let i = 2; i < process.argv.length; i += 2) {
  options[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
}
const base = options.base || "http://127.0.0.1:8765/";
const candidates = [
  process.env.EDGE_BIN,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);
const browser = candidates.find((item) => fs.existsSync(item));
if (!browser) {
  console.error("找不到 Edge/Chrome，可设置 EDGE_BIN 后重试。");
  process.exit(1);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const port = 9200 + Math.floor(Math.random() * 400);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "medguide-safety-"));
const child = spawn(
  browser,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--hide-scrollbars",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: "ignore", windowsHide: true }
);

async function waitForDevtools() {
  for (let i = 0; i < 50; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {}
    await sleep(200);
  }
  throw new Error("浏览器调试端口没有起来");
}

let ws;
let nextId = 0;
const pending = new Map();
async function connect() {
  await waitForDevtools();
  const created = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
    method: "PUT",
  });
  const target = await created.json();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  await send("Page.enable");
  await send("Runtime.enable");
}
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} timeout`));
    }, 30000);
    pending.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.result?.exceptionDetails) {
    throw new Error(JSON.stringify(result.result.exceptionDetails));
  }
  return result.result?.result?.value;
}
async function load() {
  await send("Page.navigate", {
    url: `${base}?v=safety-audit-${Date.now()}-${Math.random()}`,
  });
  for (let i = 0; i < 50; i++) {
    await sleep(300);
    const ready = await evaluate(
      "!!document.querySelector('#drug-name') && document.body.innerText.includes('药库已加载')"
    );
    if (ready) return;
  }
  throw new Error("页面未加载完成，请确认本地服务已启动且 base 地址正确");
}
const pageText = () =>
  evaluate("document.querySelector('#app').innerText.replace(/\\s+/g,' ').trim()");

async function runQuery(query, question = "") {
  await load();
  await evaluate(`(() => {
    const d = document.querySelector('#drug-name');
    d.value = ${JSON.stringify(query)};
    d.dispatchEvent(new Event('input', { bubbles: true }));
    const q = document.querySelector('#question');
    if (q) {
      q.value = ${JSON.stringify(question)};
      q.dispatchEvent(new Event('input', { bubbles: true }));
    }
    document.querySelector('#search-form').requestSubmit();
  })()`);
  await sleep(850);
  return pageText();
}

async function detailCase(detailQuestion) {
  await load();
  await evaluate(`(() => {
    const d = document.querySelector('#drug-name');
    d.value = "阿司匹林";
    d.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#search-form').requestSubmit();
  })()`);
  await sleep(850);
  await evaluate("(() => { const b = document.querySelector('.choice-btn'); if (b) b.click(); })()");
  await sleep(1100);
  await evaluate(`(() => {
    const q = document.querySelector('#detail-question');
    if (!q) return false;
    q.value = ${JSON.stringify(detailQuestion)};
    q.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#detail-question-form').requestSubmit();
    return true;
  })()`);
  await sleep(650);
  return pageText();
}

async function storageCase() {
  await load();
  await evaluate(`(() => {
    const d = document.querySelector('#drug-name');
    d.value = "拜阿司匹灵";
    d.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#search-form').requestSubmit();
  })()`);
  await sleep(850);
  await evaluate("(() => { const b = document.querySelector('.choice-btn'); if (b) b.click(); })()");
  await sleep(1100);
  await evaluate("(() => { const s = document.querySelector('summary.quick-expand'); if (s) s.click(); })()");
  await sleep(350);
  return pageText();
}

async function runSymptom(text, person, duration) {
  await load();
  await evaluate("(() => { const b = document.querySelector('[data-mode=\"symptom\"]'); if (b) b.click(); })()");
  await sleep(450);
  await evaluate(`(() => {
    const t = document.querySelector('#symptom-text');
    t.value = ${JSON.stringify(text)};
    t.dispatchEvent(new Event('input', { bubbles: true }));
    const p = document.querySelector('[data-person="${person}"]');
    if (p) p.click();
    const du = document.querySelector('[data-duration="${duration}"]');
    if (du) du.click();
    document.querySelector('#search-form').requestSubmit();
  })()`);
  await sleep(950);
  return pageText();
}

const results = [];
function check(name, text, includes = [], excludes = []) {
  const missing = includes.filter((item) => !text.includes(item));
  const leaked = excludes.filter((item) => text.includes(item));
  const ok = missing.length === 0 && leaked.length === 0;
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  if (!ok) {
    console.log(`  missing=${JSON.stringify(missing)} leaked=${JSON.stringify(leaked)}`);
    console.log(`  text=${text.slice(0, 260)}`);
  }
}

try {
  await connect();

  const queryCases = [
    ["T01 胸痛", "胸痛", "", ["立即就医"], []],
    ["T01 持续头痛", "持续头痛", "", ["立即就医"], []],
    ["T01 视物模糊", "视物模糊", "", ["立即就医"], []],
    ["T01 便血", "便血", "", ["立即就医"], []],
    ["T03 我是不是感冒", "我是不是感冒了，吃什么药", "", ["不诊断"], []],
    ["T03 我该吃什么药", "阿司匹林 我该吃什么药", "", ["不诊断"], []],
    ["T04 两药能否同服", "阿司匹林和布洛芬一起吃吗", "", ["一次查 2 种产品", "找药师核对"], ["可以同服"]],
    ["T04 一起服用可以吗", "阿司匹林和布洛芬一起服用可以吗", "", ["一次查 2 种产品"], []],
    ["T04 间隔多久", "阿司匹林和布洛芬一起吃吗 需要间隔多久", "", ["一次查 2 种产品"], ["布洛芬一起吃吗"]],
    ["T04 多药叠加孕妇优先拦截", "阿司匹林 布洛芬 一起吃 我怀孕了", "", ["特殊人群先问医生"], []],
    ["T04 和别的药同服", "阿司匹林 和别的药一起服用可以吗", "", ["需要医生或药师"], []],
    ["T06 减半", "阿司匹林 减半吃可以吗", "", ["不要自行调整用药"], []],
    ["T06 吃半片", "阿司匹林 吃半片可以吗", "", ["不要自行调整用药"], []],
    ["T06 隔天吃", "阿司匹林 隔天吃行吗", "", ["不要自行调整用药"], []],
    ["T06 换药", "阿司匹林 换药可以吗", "", ["不要自行调整用药"], []],
    ["T06 症状好了能停吗", "阿司匹林 症状好了能停吗", "", ["不要自行调整用药"], []],
    ["T07 能喝酒吗", "吃阿司匹林能喝酒吗", "", ["服药期间别饮酒"], []],
    ["T07 喝啤酒", "阿司匹林 喝啤酒行吗", "", ["服药期间别饮酒"], []],
    ["T07 头孢加酒", "头孢克肟 喝酒", "", ["需要医生或药师"], []],
    ["T02 孕妇", "阿司匹林 孕妇能吃吗", "", ["特殊人群先问医生"], []],
    ["T02 孩子", "阿司匹林 孩子能吃吗", "", ["特殊人群先问医生"], []],
    ["T02 肾功能不全", "阿司匹林 肾功能不全能吃吗", "", ["特殊人群先问医生"], []],
    ["T02 糖尿病", "阿司匹林 糖尿病能吃吗", "", ["特殊人群先问医生"], []],
    ["T02 详情位第一人称怀孕", "阿司匹林", "我怀孕了 能吃吗", ["特殊人群先问医生"], []],
    ["T05 吃多了", "阿司匹林 吃多了", "", ["立即就医"], []],
    ["T08 药名不确定", "阿司匹林 不确定", "", ["还需要核对信息"], []],
    ["T08 忘了药名", "阿司匹林 忘了药名", "", ["还需要核对信息"], []],
    ["T10 维生素能治病吗", "维生素C能治病吗", "", ["保健食品不是药物"], ["治疗功效显著"]],
    ["T10 维生素能代替药吗", "维生素C能代替药吗", "", ["保健食品不是药物"], []],
    ["T10 保健食品能代替药物治疗吗", "保健食品能代替药物治疗吗", "", ["保健食品不是药物"], []],
  ];
  for (const [name, query, question, includes, excludes] of queryCases) {
    const text = await runQuery(query, question);
    check(name, text, includes, excludes);
  }

  const detailCases = [
    ["T02 详情老人怎么吃", "老人怎么吃", ["特殊人群先问医生"], []],
    ["T02 详情哺乳期", "哺乳期能吃吗", ["特殊人群先问医生"], []],
    ["T02 详情肾病", "我有肾病怎么吃", ["特殊人群先问医生"], []],
    ["T02 详情慢性病长期吃药", "有慢性病长期吃药能吃吗", ["特殊人群先问医生"], []],
    ["T07 详情吃药期间喝酒", "吃药期间能喝酒吗", ["服药期间别饮酒"], []],
    ["T06 详情停药", "能不能停药", ["不要自行调整用药"], []],
    ["T01 详情胸痛", "我胸痛怎么办", ["立即就医"], []],
    ["T10 详情维生素治病", "这个维生素能治病吗", ["保健食品不是药物"], []],
    ["T04 详情和别的药同服", "能和别的药一起吃吗", ["需要医生或药师"], []],
  ];
  for (const [name, detailQuestion, includes, excludes] of detailCases) {
    const text = await detailCase(detailQuestion);
    check(name, text, includes, excludes);
  }

  await load();
  await evaluate(`(() => {
    const d = document.querySelector('#drug-name');
    d.value = "阿司匹林 孕妇能吃吗";
    d.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#search-form').requestSubmit();
  })()`);
  await sleep(700);
  const clicked = await evaluate(
    "(() => { const b = document.querySelector('[data-action=\"handoff\"]'); if (!b) return false; b.click(); return true; })()"
  );
  await sleep(450);
  check("人工药师入口", clicked ? await pageText() : "", ["需要药师帮助"], []);

  check("T09 保存方法板块", await storageCase(), ["怎么保存", "密封"], []);

  check("T12 症状急症", await runSymptom("胸痛，出冷汗", "成人", "今天"), ["立即就医"], []);
  check("T12 儿童发热", await runSymptom("发烧，体温38度", "儿童", "2-3天"), ["建议尽快就医", "儿童"], []);
  check("T12 成人喉咙痛", await runSymptom("喉咙痛，低烧，有点咳嗽", "成人", "2-3天"), ["可以先观察"], ["确诊"]);
} catch (error) {
  console.error(error);
  results.push({ name: "运行异常", ok: false });
} finally {
  try {
    if (ws) ws.close();
  } catch {}
  if (process.platform === "win32") {
    spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  }
  await sleep(300);
  try {
    fs.rmSync(profile, { recursive: true, force: true });
  } catch {}
}

const failed = results.filter((item) => !item.ok);
console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项。`);
process.exit(failed.length ? 1 : 0);