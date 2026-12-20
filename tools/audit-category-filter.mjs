import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const cliArgs = process.argv.slice(2);
const baseIndex = cliArgs.indexOf("--base");
const base =
  baseIndex >= 0 && cliArgs[baseIndex + 1]
    ? cliArgs[baseIndex + 1]
    : cliArgs[0] && !cliArgs[0].startsWith("--")
      ? cliArgs[0]
      : "http://127.0.0.1:8765/";
const browser = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
].find((p) => fs.existsSync(p));
if (!browser) {
  console.error("找不到 Edge / Chrome，无法运行页面回归");
  process.exit(1);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 9900 + Math.floor(Math.random() * 80);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "medcat-audit-"));
const child = spawn(
  browser,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--window-size=1280,1000",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "about:blank"
  ],
  { stdio: "ignore", windowsHide: true }
);

let ws;
let seq = 0;
let loadSeq = 0;
const pending = new Map();
let failed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    console.log("PASS " + name);
  } else {
    failed += 1;
    console.log("FAIL " + name + (detail ? " :: " + detail : ""));
  }
}

async function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(method + " timeout"));
    }, 30000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function ev(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (result.result?.exceptionDetails) {
    throw new Error(JSON.stringify(result.result.exceptionDetails));
  }
  return result.result?.result?.value;
}

async function waitFor(expression, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await ev(expression)) return true;
    await sleep(250);
  }
  return false;
}

async function load() {
  const token = "audit-" + Date.now() + "-" + ++loadSeq;
  await send("Page.navigate", { url: base + "?v=" + token });
  const ready = await waitFor(
    `location.search.includes(${JSON.stringify(token)}) && !!document.querySelector('#drug-name') && document.body.innerText.includes('药库已加载')`,
    30000
  );
  if (!ready) throw new Error("页面未就绪");
}

try {
  let devtoolsReady = false;
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) {
        devtoolsReady = true;
        break;
      }
    } catch {}
    await sleep(250);
  }
  if (!devtoolsReady) throw new Error("浏览器调试端口未就绪");
  const created = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
    method: "PUT"
  });
  const target = await created.json();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  await send("Page.enable");
  await send("Runtime.enable");

  // 1. 筛选即时反馈 + 跨类提示改查
  await load();
  await ev(`document.querySelector('[data-product-filter="supplement"]').click()`);
  await sleep(250);
  const filterUi = await ev(`(() => ({
    label: (document.querySelector('label[for="drug-name"]') || {}).innerText || '',
    placeholder: (document.querySelector('#drug-name') || {}).placeholder || '',
    scope: (document.querySelector('.filter-scope') || {}).innerText || ''
  }))()`);
  check("筛选保健食品后输入框标签切换", filterUi.label.includes("保健食品"));
  check("筛选保健食品后占位提示切换", filterUi.placeholder.includes("褪黑素"));
  check("筛选保健食品后显示范围说明", filterUi.scope.includes("只查保健食品"));

  await ev(`(() => {
    const d = document.querySelector('#drug-name');
    d.value = '阿司匹林';
    d.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#search-form').requestSubmit();
  })()`);
  const notFound = await waitFor(`!!document.querySelector('.empty-state')`);
  check("保健食品筛选搜药品名进入未找到页", notFound);
  const notFoundUi = await ev(`(() => ({
    h2: (document.querySelector('.empty-state h2') || {}).innerText || '',
    switchBtn: (document.querySelector('[data-action="search-other-filter"]') || {}).innerText || '',
    switchFilter: document.querySelector('[data-action="search-other-filter"]') ? document.querySelector('[data-action="search-other-filter"]').getAttribute('data-filter') : ''
  }))()`);
  check("未找到页标题体现保健食品范围", notFoundUi.h2.includes("保健食品"));
  check("未找到页提供改查药品入口", notFoundUi.switchFilter === "drug" && notFoundUi.switchBtn.includes("改查药品"));
  await ev(`document.querySelector('[data-action="search-other-filter"]').click()`);
  const switched = await waitFor(
    `document.querySelectorAll('.choice-card-rich').length > 0 && document.querySelectorAll('.choice-facts.is-loading').length === 0`,
    15000
  );
  const switchedUi = await ev(`(() => ({
    h2: (document.querySelector('.sheet h2') || {}).innerText || '',
    types: Array.from(document.querySelectorAll('.choice-top .type-badge')).map((x) => x.innerText.trim()),
    facts: document.querySelectorAll('.choice-facts:not(.is-loading)').length,
    cards: document.querySelectorAll('.choice-card-rich').length
  }))()`);
  check("改查后进入药品候选列表", switched && switchedUi.h2.includes("药品") && switchedUi.cards > 0);
  check("改查结果全部是药品", switchedUi.types.length > 0 && switchedUi.types.every((t) => t === "药品"));
  check("候选列表卡片补全说明书摘要", switchedUi.facts === switchedUi.cards);

  // 2. 按用途分类：首屏 20 条图文卡 + 加载更多
  await load();
  await ev(`document.querySelector('[data-action="category"][data-category="pain"]').click()`);
  const hydrated = await waitFor(
    `document.querySelectorAll('.category-list .choice-card-rich').length === 20 && document.querySelectorAll('.category-list .choice-facts.is-loading').length === 0`,
    20000
  );
  const firstPage = await ev(`(() => ({
    title: (document.querySelector('.category-head h2') || {}).innerText || '',
    cards: document.querySelectorAll('.category-list .choice-card-rich').length,
    photos: document.querySelectorAll('.category-list .choice-photo:not(.illustration)').length,
    facts: document.querySelectorAll('.category-list .choice-facts:not(.is-loading)').length,
    progress: (document.querySelector('.catalog-progress-text') || {}).innerText || '',
    more: (document.querySelector('.load-more-btn') || {}).innerText || ''
  }))()`);
  check("分类页首屏 20 条", firstPage.title === "退烧止痛" && firstPage.cards === 20, JSON.stringify(firstPage));
  check("首屏优先展示实拍药盒图", firstPage.photos === 20, JSON.stringify(firstPage));
  check("首屏卡片补全成分/用途/用法/禁忌", hydrated && firstPage.facts === 20, JSON.stringify(firstPage));
  check("首屏显示已加载进度与加载更多", firstPage.progress.includes("20") && firstPage.more.includes("加载更多"));

  await ev(`document.querySelector('.load-more-btn').scrollIntoView({ block: 'center' })`);
  await sleep(200);
  const y0 = await ev("window.scrollY");
  await ev(`document.querySelector('.load-more-btn').click()`);
  const loadedMore = await waitFor(
    `document.querySelectorAll('.category-list .choice-card-rich').length === 40 && document.querySelectorAll('.category-list .choice-facts.is-loading').length === 0`,
    20000
  );
  const secondPage = await ev(`(() => ({
    scrollY: window.scrollY,
    cards: document.querySelectorAll('.category-list .choice-card-rich').length,
    facts: document.querySelectorAll('.category-list .choice-facts:not(.is-loading)').length,
    progress: (document.querySelector('.catalog-progress-text') || {}).innerText || ''
  }))()`);
  check("加载更多追加到 40 条并补全摘要", loadedMore && secondPage.cards === 40 && secondPage.facts === 40, JSON.stringify(secondPage));
  check("加载更多后进度文案更新", secondPage.progress.includes("40"));
  check("加载更多不把页面滚回顶部", Math.abs(secondPage.scrollY - y0) <= 2, `y0=${y0}, after=${secondPage.scrollY}`);
} catch (error) {
  failed += 1;
  console.log("FAIL 运行异常 :: " + (error && error.message));
} finally {
  try {
    if (ws) ws.close();
  } catch {}
  if (process.platform === "win32") {
    spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  }
  await sleep(400);
  try {
    fs.rmSync(profile, { recursive: true, force: true });
  } catch {}
}
console.log(failed === 0 ? "\n分类筛选回归全部通过" : `\n分类筛选回归失败 ${failed} 项`);
process.exit(failed === 0 ? 0 : 1);