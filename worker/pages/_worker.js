/**
 * 用药说明 Agent · 按需语音代理（Cloudflare Pages Functions 版）
 *
 * 免费方案：微软 Edge 在线朗读（Edge TTS）协议直连，默认晓伊活泼女声
 * （zh-CN-XiaoyiNeural）。不依赖 BreezeBlue，不消耗任何积分。
 *
 * 说明：
 *   - 协议移植自开源 node-edge-tts 1.2.12（Sec-MS-GEC v2 令牌 + WebSocket 流式合成）。
 *   - Pages 的 *.pages.dev 在国内网络可直连；当 Cache API 不可用时自动跳过边缘缓存，
 *     仅依赖浏览器缓存与实时流式合成。
 *   - 这是微软 Edge 浏览器“朗读”功能的在线接口，非官方开放 API，可能限流或变更；
 *     前端在失败时会自动回退到浏览器自带中文语音朗读。
 */

const EDGE_TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_CHROMIUM_FULL_VERSION = "143.0.3650.75";
const EDGE_SEC_MS_GEC_VERSION = `2-${EDGE_CHROMIUM_FULL_VERSION}`;
// Workers 的 fetch 不支持 wss:// 协议头，需写成 https:// 并带 Upgrade: websocket。
const EDGE_WS_ENDPOINT =
  "https://api.msedgeservices.com/tts/cognitiveservices/websocket/v1";
const EDGE_ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";

const DEFAULT_VOICE = "zh-CN-XiaoyiNeural";
const DEFAULT_RATE = "+0%";
const DEFAULT_PITCH = "+0Hz";
const DEFAULT_VOLUME = "+0%";
const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const ENGINE_TAG = "edge-xiaoyi-v1";
const MAX_TEXT_CHARS = 1000;
const CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;
const IDLE_TIMEOUT_MS = 15000;

const BASE_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Range",
  "Access-Control-Expose-Headers":
    "X-TTS-Cache, X-TTS-Voice, X-TTS-Engine, Content-Length, Content-Range",
  "Access-Control-Max-Age": "86400",
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: BASE_CORS });
    }

    if (url.pathname === "/health") {
      return jsonResponse({
        ok: true,
        configured: true,
        engine: "edge-tts",
        voice: DEFAULT_VOICE,
        rate: DEFAULT_RATE,
        pitch: DEFAULT_PITCH,
        runtime: "pages",
      });
    }

    if (url.pathname !== "/tts") {
      return jsonResponse({ error: "not_found" }, 404);
    }
    if (request.method !== "GET") {
      return jsonResponse({ error: "method_not_allowed" }, 405);
    }

    const text = String(url.searchParams.get("text") || "").trim();
    const version = String(url.searchParams.get("v") || "").trim();
    if (!text) {
      return jsonResponse({ error: "missing_text" }, 400);
    }
    if (Array.from(text).length > MAX_TEXT_CHARS) {
      return jsonResponse({ error: "text_too_long", max: MAX_TEXT_CHARS }, 413);
    }

    if (!isAllowedCaller(request)) {
      return jsonResponse({ error: "forbidden_origin" }, 403);
    }

    const voice = pickVoice(url.searchParams.get("voice"));
    const rate = pickProsody(url.searchParams.get("rate"), DEFAULT_RATE);
    const pitch = pickProsody(url.searchParams.get("pitch"), DEFAULT_PITCH);
    const hash = await sha256Hex(
      `${ENGINE_TAG}|${voice}|${rate}|${pitch}|${OUTPUT_FORMAT}|${version}|${text}`
    );
    const cacheKeyUrl = `https://medguide-tts-edge-cache.internal/${hash}`;
    let cache = null;
    let cacheKey = null;
    try {
      cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
      if (cache) cacheKey = new Request(cacheKeyUrl, { method: "GET" });
    } catch (error) {
      cache = null;
    }

    if (cache && cacheKey) {
      try {
        const cached = await cache.match(cacheKey);
        if (cached) {
          return serveCached(cached, request, voice);
        }
      } catch (error) {
        // 缓存不可用时继续走实时合成，不影响播放。
      }
    }

    let ws;
    try {
      ws = await openEdgeWebSocket();
    } catch (error) {
      return jsonResponse(
        { error: "tts_socket_failed", detail: String((error && error.message) || error).slice(0, 200) },
        502
      );
    }

    const chunks = [];
    let totalBytes = 0;
    const stream = new ReadableStream({
      start(controller) {
        let finished = false;
        let idleTimer = null;

        const clearIdleTimer = () => {
          if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
          }
        };

        const armIdleTimer = () => {
          clearIdleTimer();
          idleTimer = setTimeout(() => {
            finish(new Error("edge_tts_timeout"));
          }, IDLE_TIMEOUT_MS);
        };

        const finish = (error) => {
          if (finished) return;
          finished = true;
          clearIdleTimer();
          try {
            ws.close();
          } catch (closeError) {
            // 忽略关闭异常。
          }
          if (error) {
            try {
              controller.error(error);
            } catch (controllerError) {}
            return;
          }
          try {
            controller.close();
          } catch (closeError) {}
          if (totalBytes && cache && cacheKey) {
            try {
              const body = concatBytes(chunks, totalBytes);
              const put = cache.put(
                cacheKey,
                new Response(body, {
                  headers: {
                    "Content-Type": "audio/mpeg",
                    "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}, immutable`,
                    "X-TTS-Voice": voice,
                    "X-TTS-Engine": ENGINE_TAG,
                  },
                })
              );
              if (ctx && typeof ctx.waitUntil === "function") {
                ctx.waitUntil(put.catch(() => {}));
              }
            } catch (cacheError) {
              // 缓存失败不影响这次已经播完的语音。
            }
          }
        };

        let messageQueue = Promise.resolve();
        let loggedTypes = 0;

        function enqueueAudioPayload(payload) {
          if (finished || !payload || !payload.length) return;
          totalBytes += payload.byteLength;
          chunks.push(payload);
          try {
            controller.enqueue(payload);
          } catch (enqueueError) {
            finish(enqueueError);
          }
        }

        function handleTextMessage(textMessage) {
          if (finished) return;
          if (textMessage.includes("Path:turn.end")) {
            finish(totalBytes > 0 ? null : new Error("edge_tts_no_audio"));
            return;
          }
          if (/Path:turn\.error/i.test(textMessage)) {
            finish(new Error("edge_tts_turn_error"));
          }
        }

        async function processMessage(data) {
          if (finished) return;
          armIdleTimer();
          if (typeof data === "string") {
            handleTextMessage(data);
            return;
          }
          let buffer = null;
          if (data instanceof ArrayBuffer) {
            buffer = data;
          } else if (ArrayBuffer.isView(data)) {
            buffer = data.buffer.slice(
              data.byteOffset,
              data.byteOffset + data.byteLength
            );
          } else if (data && typeof data.arrayBuffer === "function") {
            // 某些运行时会把二进制帧包成 Blob，需要异步转成 ArrayBuffer。
            try {
              buffer = await data.arrayBuffer();
            } catch (blobError) {
              finish(blobError);
              return;
            }
          }
          if (!buffer) {
            if (loggedTypes < 3) {
              loggedTypes += 1;
              console.log(
                "edge_tts_unexpected_message",
                Object.prototype.toString.call(data)
              );
            }
            return;
          }
          const bytes = new Uint8Array(buffer);
          if (bytes.length < 4) return;
          const headerLength = (bytes[0] << 8) | bytes[1];
          const payloadStart = 2 + headerLength;
          if (payloadStart >= bytes.length) return;
          enqueueAudioPayload(bytes.slice(payloadStart));
        }

        ws.addEventListener("message", (event) => {
          const data = event.data;
          messageQueue = messageQueue
            .then(() => processMessage(data))
            .catch((error) => finish(error));
        });

        ws.addEventListener("close", (event) => {
          if (finished) return;
          if (totalBytes > 0) {
            finish(null);
          } else {
            finish(new Error(`edge_tts_closed_${event && event.code ? event.code : 0}`));
          }
        });

        ws.addEventListener("error", () => {
          finish(new Error("edge_tts_socket_error"));
        });

        armIdleTimer();
        try {
          sendSynthesisRequest(ws, text, voice, rate, pitch);
        } catch (error) {
          finish(error);
        }
      },
      cancel() {
        try {
          ws.close();
        } catch (error) {
          // 忽略取消异常。
        }
      },
    });

    const responseHeaders = {
      ...BASE_CORS,
      "Content-Type": "audio/mpeg",
      "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}, immutable`,
      "X-TTS-Cache": "MISS",
      "X-TTS-Voice": voice,
      "X-TTS-Engine": ENGINE_TAG,
    };

    return new Response(stream, {
      status: 200,
      headers: responseHeaders,
    });
  },
};

async function openEdgeWebSocket() {
  const gec = await generateSecMsGecV2();
  const wsUrl =
    `${EDGE_WS_ENDPOINT}?Ocp-Apim-Subscription-Key=${EDGE_TRUSTED_CLIENT_TOKEN}` +
    `&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}`;
  const major = EDGE_CHROMIUM_FULL_VERSION.split(".")[0];
  let response;
  try {
    response = await fetch(wsUrl, {
      headers: {
        Upgrade: "websocket",
        Origin: EDGE_ORIGIN,
        Pragma: "no-cache",
        "Cache-Control": "no-cache",
        "User-Agent":
          `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
          `(KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36 Edg/${major}.0.0.0`,
        "Accept-Language": "en-US,en;q=0.9",
      },
    });
  } catch (error) {
    throw new Error(`edge_fetch_failed: ${String((error && error.message) || error).slice(0, 160)}`);
  }
  const ws = response && response.webSocket;
  if (!ws) {
    throw new Error(`edge_no_websocket_status_${response ? response.status : 0}`);
  }
  ws.accept();
  return ws;
}

function sendSynthesisRequest(ws, text, voice, rate, pitch) {
  ws.send(
    "Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n" +
      JSON.stringify({
        context: {
          synthesis: {
            audio: {
              metadataoptions: {
                sentenceBoundaryEnabled: "false",
                wordBoundaryEnabled: "false",
              },
              outputFormat: OUTPUT_FORMAT,
            },
          },
        },
      })
  );
  const requestId = randomHex(32);
  const ssml =
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="zh-CN">` +
    `<voice name="${voice}"><prosody rate="${rate}" pitch="${pitch}" volume="${DEFAULT_VOLUME}">` +
    escapeXml(text) +
    `</prosody></voice></speak>`;
  ws.send(
    `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n` +
      ssml
  );
}

function pickVoice(value) {
  const candidate = String(value || "").trim();
  const allowed = [
    "zh-CN-XiaoyiNeural",
    "zh-CN-XiaoxiaoNeural",
    "zh-CN-YunxiNeural",
    "zh-CN-YunyangNeural",
  ];
  return allowed.includes(candidate) ? candidate : DEFAULT_VOICE;
}

function pickProsody(value, fallback) {
  const candidate = String(value || "").trim();
  if (/^[+-]\d{1,3}%$/.test(candidate) || /^[+-]\d{1,3}Hz$/.test(candidate)) {
    return candidate;
  }
  return fallback;
}

function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, (ch) => {
    switch (ch) {
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "&":
        return "&amp;";
      case '"':
        return "&quot;";
      case "'":
        return "&apos;";
      default:
        return ch;
    }
  });
}

function randomHex(length) {
  const bytes = new Uint8Array(Math.ceil(length / 2));
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, length);
}

const EDGE_PREFIX = new TextEncoder().encode(
  "Copyright (C) Microsoft Corporation. All rights reserved."
);
const CS64_COEFFICIENTS = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];

const imul = Math.imul;
const rol16 = (x) => ((x << 16) | (x >>> 16)) >>> 0;

function readU32LE(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function u32ToHexLE(value) {
  const v = value >>> 0;
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

function cs64Digest(data, shaDigest) {
  const keyA = (readU32LE(shaDigest, 0) | 1) >>> 0;
  const keyB = (readU32LE(shaDigest, 4) | 1) >>> 0;
  const factors = [imul(keyA, 0x82893933) >>> 0, imul(keyB, 0x82893933) >>> 0];
  const terms = CS64_COEFFICIENTS.map(
    ([coefficient], index) => imul(coefficient, factors[index % 2]) >>> 0
  );
  const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset);
  const paddedLength = Math.ceil((data.length + 1) / 8) * 8;
  const padded = new Uint8Array(paddedLength);
  padded.set(data, 1);
  for (let index = 0; index < paddedLength / 4; index++) {
    const word = readU32LE(padded, index * 4);
    let term = imul(word, index % 2 === 0 ? keyA : keyB);
    let offset = imul(
      rol16(word),
      index % 2 === 0 ? 0xef0569fb : 0xc31713db
    );
    if (index === 0) {
      term = (term + imul(0xf2f90b1a, factors[0])) >>> 0;
      offset = (offset + 0x0b1a0000) >>> 0;
    }
    terms.push(term >>> 0);
    offsets.push(offset >>> 0);
  }
  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index];
    const y = terms[index + 1];
    let t = rol16((offsets[index] + x) >>> 0);
    let q = imul(t, 0x76f50f34);
    swapAcc += (imul(rol16(q), 0xc3efea97) + q) >>> 0;
    t = rol16((offsets[index + 1] + y) >>> 0);
    q = imul(t, 0x1881ce3c);
    swapLast = (imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;
    state = (imul(state, keyA) + x) >>> 0;
    for (const k of [0xcf98b111, 0x87085b9f, 0x12ceb96d, 0x257e1d83]) {
      state = imul(rol16(state), k) >>> 0;
    }
    acc += state;
    t = (imul(state, keyB) + y) >>> 0;
    t = imul(rol16(t), 0xa27416f5) >>> 0;
    t = imul(rol16(t), 0xd38396ff) >>> 0;
    state = imul(rol16(imul(rol16(t), 0x7c932b89)), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  return (
    u32ToHexLE((swapLast ^ state) >>> 0) + u32ToHexLE((swapAcc ^ acc) >>> 0)
  );
}

async function generateSecMsGecV2(unixSeconds = Date.now() / 1000) {
  const epochSeconds = BigInt(Math.floor(unixSeconds)) + 11644473600n;
  const roundedSeconds = epochSeconds - (epochSeconds % 300n);
  const ticks = roundedSeconds * 10000000n;
  const data = new TextEncoder().encode(`${ticks}${EDGE_TRUSTED_CLIENT_TOKEN}`);
  const combined = new Uint8Array(EDGE_PREFIX.length + data.length);
  combined.set(EDGE_PREFIX, 0);
  combined.set(data, EDGE_PREFIX.length);
  const sha = new Uint8Array(await crypto.subtle.digest("SHA-256", combined));
  const cs64 = cs64Digest(data, sha);
  const shaHex = Array.from(sha)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return `${cs64}-${shaHex}`;
}

function isAllowedCaller(request) {
  const origin = request.headers.get("Origin") || "";
  const referer = request.headers.get("Referer") || "";
  // 命令行/脚本直连（没有 Origin、Referer）放行，方便自测。
  if (!origin && !referer) return true;
  const allowed = [
    /^https:\/\/hangxi-12\.github\.io$/,
    /^https:\/\/hangxi-12\.github\.io\//,
    /^https:\/\/fastly\.jsdelivr\.net$/,
    /^https:\/\/cdn\.jsdelivr\.net$/,
    /^http:\/\/localhost(:\d+)?$/,
    /^http:\/\/127\.0\.0\.1(:\d+)?$/,
    /^http:\/\/localhost(:\d+)?\//,
    /^http:\/\/127\.0\.0\.1(:\d+)?\//,
  ];
  return allowed.some((pattern) => pattern.test(origin) || pattern.test(referer));
}

async function serveCached(cached, request, voice) {
  const headers = new Headers(cached.headers);
  for (const [key, value] of Object.entries(BASE_CORS)) {
    headers.set(key, value);
  }
  headers.set("X-TTS-Cache", "HIT");
  headers.set("X-TTS-Engine", ENGINE_TAG);
  headers.set("X-TTS-Voice", voice);
  headers.set("Accept-Ranges", "bytes");

  const range = request.headers.get("Range");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
    if (match) {
      const full = await cached.arrayBuffer();
      const size = full.byteLength;
      let start = match[1] === "" ? NaN : Number(match[1]);
      let end = match[2] === "" ? NaN : Number(match[2]);
      if (Number.isNaN(start) && Number.isNaN(end)) {
        start = 0;
      } else if (Number.isNaN(start)) {
        start = Math.max(0, size - end);
        end = size - 1;
      } else if (Number.isNaN(end)) {
        end = size - 1;
      }
      start = Math.max(0, start);
      end = Math.min(size - 1, end);
      if (start > end || start >= size) {
        headers.set("Content-Range", `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      const slice = full.slice(start, end + 1);
      headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
      headers.set("Content-Length", String(slice.byteLength));
      return new Response(slice, { status: 206, headers });
    }
  }

  return new Response(cached.body, { status: 200, headers });
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...BASE_CORS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function concatBytes(chunks, total) {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}