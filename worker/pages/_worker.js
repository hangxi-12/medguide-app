/**
 * 用药说明 Agent · 按需语音代理（Cloudflare Pages Functions 版）
 *
 * 与 worker/src/index.js 逻辑一致，额外做了兼容处理：
 *   Pages 的 *.pages.dev 在国内网络可直连（workers.dev 会被 DNS 污染），
 *   当 Cache API 不可用时自动跳过边缘缓存，仅依赖浏览器缓存与实时流式合成。
 */

const DEFAULT_VOICE_ID = "voc_8yud7hz7c9q2";
const MODEL_ID = "breeze-tts-2";
const UPSTREAM_BASE = "https://api.breeze.blue/v1";
const MAX_TEXT_CHARS = 1000;
const CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;

const BASE_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Range",
  "Access-Control-Expose-Headers": "X-TTS-Cache, X-TTS-Voice, X-TTS-Model, Content-Length, Content-Range",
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
        configured: Boolean(env.BREEZE_API_KEY),
        voiceId: env.BREEZE_VOICE_ID || DEFAULT_VOICE_ID,
        model: MODEL_ID,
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

    if (!env.BREEZE_API_KEY) {
      return jsonResponse({ error: "tts_not_configured" }, 503);
    }

    const voiceId = env.BREEZE_VOICE_ID || DEFAULT_VOICE_ID;
    const hash = await sha256Hex(`${voiceId}|${MODEL_ID}|${version}|${text}`);
    const cacheKeyUrl = `https://medguide-tts-cache.internal/${hash}`;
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
          return serveCached(cached, request);
        }
      } catch (error) {
        // 缓存不可用时继续走实时合成，不影响播放。
      }
    }

    const upstreamUrl =
      `${UPSTREAM_BASE}/text-to-speech/${encodeURIComponent(voiceId)}/stream` +
      `?output_format=mp3`;
    let upstream;
    try {
      upstream = await fetch(upstreamUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "xi-api-key": env.BREEZE_API_KEY,
        },
        body: JSON.stringify({
          text,
          model_id: MODEL_ID,
          language_code: "zh",
        }),
      });
    } catch (error) {
      return jsonResponse({ error: "tts_upstream_unreachable" }, 502);
    }

    if (!upstream.ok || !upstream.body) {
      let detail = "";
      try {
        detail = (await upstream.text()).slice(0, 300);
      } catch (error) {
        detail = "";
      }
      return jsonResponse(
        {
          error: "tts_upstream_failed",
          upstreamStatus: upstream.status,
          detail,
        },
        upstream.status === 429 ? 429 : 502
      );
    }

    const chunks = [];
    let totalBytes = 0;

    const transform = new TransformStream({
      transform(chunk, controller) {
        if (chunk && chunk.byteLength) {
          chunks.push(chunk);
          totalBytes += chunk.byteLength;
        }
        controller.enqueue(chunk);
      },
      flush() {
        if (!totalBytes || !cache || !cacheKey) return;
        try {
          const body = concatBytes(chunks, totalBytes);
          const cacheHeaders = {
            "Content-Type": "audio/mpeg",
            "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}, immutable`,
            "X-TTS-Voice": voiceId,
            "X-TTS-Model": MODEL_ID,
          };
          const put = cache.put(cacheKey, new Response(body, { headers: cacheHeaders }));
          if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(put);
        } catch (error) {
          // 缓存失败不影响这次已经播完的语音。
        }
      },
    });

    const responseHeaders = {
      ...BASE_CORS,
      "Content-Type": "audio/mpeg",
      "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}, immutable`,
      "X-TTS-Cache": "MISS",
      "X-TTS-Voice": voiceId,
      "X-TTS-Model": MODEL_ID,
    };

    return new Response(upstream.body.pipeThrough(transform), {
      status: 200,
      headers: responseHeaders,
    });
  },
};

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

async function serveCached(cached, request) {
  const headers = new Headers(cached.headers);
  for (const [key, value] of Object.entries(BASE_CORS)) {
    headers.set(key, value);
  }
  headers.set("X-TTS-Cache", "HIT");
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