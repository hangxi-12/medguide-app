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
const MIN_PHOTOS = 10;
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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "medcat-img-"));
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

async function waitFor(expression, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await ev(expression)) return true;
    await sleep(250);
  }
  return false;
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

  const token = "audit-img-" + Date.now();
  await send("Page.navigate", { url: base + "?v=" + token });
  const ready = await waitFor(
    `location.search.includes(${JSON.stringify(token)}) && !!document.querySelector('[data-action="category"]') && document.body.innerText.includes('药库已加载')`,
    30000
  );
  if (!ready) throw new Error("页面未就绪");
  const categories = await ev(
    `Array.from(document.querySelectorAll('[data-action="category"]')).map((b) => ({ id: b.getAttribute('data-category'), name: (b.querySelector('strong') || {}).innerText || '' }))`
  );
  check("首页分类卡显示实拍图数量", await ev(`Array.from(document.querySelectorAll('.category-card')).every((c) => /实拍 \\d+ 张/.test(c.innerText))`));

  for (const category of categories) {
    await waitFor(`!!document.querySelector('[data-action="category"][data-category="${category.id}"]')`, 10000);
    await ev(`document.querySelector('[data-action="category"][data-category="${category.id}"]').click()`);
    const hydrated = await waitFor(
      `document.querySelectorAll('.category-list .choice-card-rich').length === 20 && document.querySelectorAll('.category-list .choice-facts.is-loading').length === 0`,
      25000
    );
    const info = await ev(`(async () => {
      const cards = Array.from(document.querySelectorAll('.category-list .choice-card-rich'));
      const imgs = cards.map((c) => c.querySelector('.choice-photo img')).filter(Boolean);
      const firstTen = imgs.slice(0, 10);
      const statuses = await Promise.all(firstTen.map((im) => fetch(im.src, { cache: 'force-cache' }).then((r) => r.ok).catch(() => false)));
      return {
        title: (document.querySelector('.category-head h2') || {}).innerText || '',
        cards: cards.length,
        photoCards: cards.filter((c) => c.querySelector('.choice-photo:not(.illustration)')).length,
        facts: cards.filter((c) => c.querySelector('.choice-facts:not(.is-loading)')).length,
        badge: (document.querySelector('.category-photo-badge') || {}).innerText || '',
        firstTenOk: statuses.filter(Boolean).length
      };
    })()`);
    const pass =
      hydrated &&
      info.cards === 20 &&
      info.photoCards >= MIN_PHOTOS &&
      info.facts === 20 &&
      info.firstTenOk >= Math.min(MIN_PHOTOS, info.photoCards) &&
      /实拍图 \d+ 张/.test(info.badge);
    check(
      `${category.name} 首屏实拍图 ${info.photoCards}/20 · 摘要 ${info.facts}/20 · 前10图可用 ${info.firstTenOk}`,
      pass,
      JSON.stringify(info)
    );
    await ev(`document.querySelector('.result-nav .back-btn').click()`);
    await waitFor(`!!document.querySelector('.category-grid')`, 10000);
  }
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
console.log(failed === 0 ? "\n全部类别实拍图覆盖达标（每类首屏至少 10 张实拍图）" : `\n类别实拍图覆盖检查失败 ${failed} 项`);
process.exit(failed === 0 ? 0 : 1);