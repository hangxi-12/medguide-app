#!/usr/bin/env node
// 发版抽样截图：首页 + 布洛芬详情。零依赖，走 Edge/Chrome 的 CDP。
// 用法：node tools/screenshot.mjs --base https://.../ --out D:\...\截图 --version v1.31.4

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const options = {};
for (let i = 2; i < process.argv.length; i += 2) {
  options[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
}
const base = options.base || "https://hangxi-12.github.io/medguide-app/";
const outDir = options.out || path.join(process.cwd(), "release-screenshots");
const version = options.version || "dev";
const query = options.query || "布洛芬";
fs.mkdirSync(outDir, { recursive: true });

const candidates = [
  process.env.EDGE_BIN,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);
const browser = candidates.find((item) => fs.existsSync(item));
if (!browser) {
  console.error("找不到 Edge/Chrome");
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const port = 9400 + Math.floor(Math.random() * 400);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "medguide-shot-"));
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
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error("浏览器调试端口没有起来");
}

let ws;
try {
  await waitForDevtools();
  const created = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
    method: "PUT",
  });
  const target = await created.json();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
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
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const messageId = ++id;
      const timer = setTimeout(() => {
        pending.delete(messageId);
        reject(new Error(`${method} 超时`));
      }, 30000);
      pending.set(messageId, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      ws.send(JSON.stringify({ id: messageId, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    return result.result?.result?.value;
  };
  const shot = async (file) => {
    const result = await send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    fs.writeFileSync(file, Buffer.from(result.result.data, "base64"));
    return file;
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  const url = `${base}${base.includes("?") ? "&" : "?"}v=shot-${Date.now()}`;
  await send("Page.navigate", { url });
  let ready = false;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    ready = await evaluate(
      "document.body.innerText.includes('药库已加载') && !!document.querySelector('#drug-name')"
    );
    if (ready) break;
  }
  const waitImages = () =>
    evaluate(`(async () => {
      const images = Array.from(document.images || []);
      await Promise.all(images.map((img) => img.complete ? Promise.resolve() : new Promise((resolve) => {
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
        setTimeout(resolve, 3000);
      })));
      return images.length;
    })()`);
  await waitImages();
  const home = await shot(path.join(outDir, `${version}-home.png`));

  await evaluate(`(() => {
    const input = document.querySelector('#drug-name');
    if (!input) return false;
    input.value = ${JSON.stringify(query)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const form = document.querySelector('#search-form');
    if (form && form.requestSubmit) form.requestSubmit();
    return true;
  })()`);
  await sleep(2500);
  await evaluate(
    "(() => { const b = document.querySelector('.choice-btn'); if (b) { b.click(); return true; } return false; })()"
  );
  await sleep(3000);
  await waitImages();
  const detail = await shot(path.join(outDir, `${version}-detail.png`));
  await evaluate(
    "(() => { const s = document.querySelector('.quick-expand'); if (s) { s.click(); return true; } return false; })()"
  );
  await sleep(1200);
  await waitImages();
  const detailOpen = await shot(path.join(outDir, `${version}-detail-open.png`));
  console.log(
    JSON.stringify({ ok: true, ready, home, detail, detailOpen, url }, null, 2)
  );
} catch (error) {
  console.error("截图失败：" + (error?.message || error));
  process.exitCode = 1;
} finally {
  try {
    if (ws) ws.close();
  } catch {}
  if (process.platform === "win32") {
    spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } else {
    child.kill("SIGKILL");
  }
  await sleep(500);
  try {
    fs.rmSync(profile, { recursive: true, force: true });
  } catch {}
}
