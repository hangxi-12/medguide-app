const CACHE_NAME = "medguide-pages-v117";
const CORE = [
  "./",
  "./index.html",
  "./styles.css?v=112",
  "./quick-dose.js?v=112",
  "./app.js?v=112",
  "./assets/xiaohei-hero-cut.webp",
  "./assets/xiaohei-check-child2.webp",
  "./assets/xiaohei-triage-child.webp",
  "./assets/xiaohei-stop-child.webp",
  "./assets/symptoms/fever.webp",
  "./assets/symptoms/cough.webp",
  "./assets/symptoms/throat.webp",
  "./assets/symptoms/diarrhea.webp",
  "./assets/symptoms/headache.webp",
  "./assets/symptoms/allergy.webp",
  "./assets/symptoms/nasal.webp",
  "./assets/symptoms/stomach.webp",
  "./assets/symptoms/dizziness.webp",
  "./assets/symptoms/constipation.webp",
  "./assets/symptoms/dysmenorrhea.webp",
  "./assets/symptoms/toothache.webp",
];

const DRUG_IMAGES = [
  "./assets/drug-images/Z11020225.webp",
  "./assets/drug-images/Z20090694.webp",
  "./assets/drug-images/Z45020265.webp",
  "./assets/drug-images/B20020018.webp",
  "./assets/drug-images/B20020048.webp",
  "./assets/drug-images/B20020057.webp",
  "./assets/drug-images/B20020059.webp",
  "./assets/drug-images/B20020062.webp",
  "./assets/drug-images/B20020089.webp",
  "./assets/drug-images/B20020108.webp",
  "./assets/drug-images/B20020121.webp",
  "./assets/drug-images/B20020176.webp",
  "./assets/drug-images/B20020195.webp",
  "./assets/drug-images/B20020205.webp",
  "./assets/drug-images/B20020210.webp",
  "./assets/drug-images/B20020229.webp",
  "./assets/drug-images/B20020255.webp",
  "./assets/drug-images/B20020277.webp",
  "./assets/drug-images/B20020291.webp",
  "./assets/drug-images/B20020329.webp",
  "./assets/drug-images/B20020339.webp",
  "./assets/drug-images/B20020344.webp",
  "./assets/drug-images/B20020371.webp",
  "./assets/drug-images/B20020416.webp",
  "./assets/drug-images/B20020420.webp",
  "./assets/drug-images/B20020437.webp",
  "./assets/drug-images/B20020440.webp",
  "./assets/drug-images/B20020459.webp",
  "./assets/drug-images/B20020489.webp",
  "./assets/drug-images/B20020498.webp",
  "./assets/drug-images/B20020534.webp",
  "./assets/drug-images/B20020541.webp",
  "./assets/drug-images/B20020555.webp",
  "./assets/drug-images/B20020594.webp",
  "./assets/drug-images/B20020619.webp",
  "./assets/drug-images/B20020672.webp",
  "./assets/drug-images/B20020721.webp",
  "./assets/drug-images/B20020780.webp",
  "./assets/drug-images/B20020842.webp",
  "./assets/drug-images/B20020870.webp",
];

// 首次安装只预缓存前 40 张常用药盒图，其余在浏览时按需缓存，避免首访装得太久
const SHELL = CORE.concat(DRUG_IMAGES);

async function precacheAll(cache, urls) {
  try {
    await cache.addAll(urls);
    return;
  } catch (error) {
    // 单张图失败不再让整个安装失败：改为分批容错写入
  }
  for (let i = 0; i < urls.length; i += 8) {
    await Promise.all(urls.slice(i, i + 8).map((url) => cache.add(url).catch(() => {})));
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => precacheAll(cache, SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);

  // 按需语音走 Worker 的边缘缓存和浏览器 HTTP 缓存；不要由 SW 缓存边生成边播放的大流，
  // 否则用户中途点“停止”会留下半截缓存，第二次播放可能报错。
  if (url.pathname === "/tts") return;

  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          return response;
        })
        .catch(() => caches.match("./index.html"))
    );
    return;
  }

  if (/\/data\/(drugs-index(?:\.json(?:\.gz)?)|supplements\.json|curated-details\.json)$/.test(url.pathname)) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  if (/\/data\/drug-images\.json$/.test(url.pathname)) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          return response;
        })
        .catch(() => caches.match("./data/drug-images.json"))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (!response || response.status !== 200) return response;
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        return response;
      });
    })
  );
});









