const CACHE_NAME = "medguide-pages-v69";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css?v=42",
  "./app.js?v=64",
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
  "./assets/drug-images/H10950295.webp",
  "./assets/drug-images/H10900089.webp",
  "./assets/drug-images/H10970410.webp",
  "./assets/drug-images/H20000690.webp",
  "./assets/drug-images/H20030412.webp",
  "./assets/drug-images/H12021118.webp",
  "./assets/drug-images/J20120006.webp",
  "./assets/drug-images/J20150044.webp",
  "./assets/drug-images/H20040091.webp",
  "./assets/drug-images/Z20040063.webp",
  "./assets/drug-images/H50020728.webp",
  "./assets/drug-images/H20013410.webp",
  "./assets/drug-images/H22026193.webp",
  "./assets/drug-images/H20031314.webp",
  "./assets/drug-images/H19990291.webp",
  "./assets/drug-images/DRUG106.webp",
  "./assets/drug-images/DRUG112.webp",
  "./assets/drug-images/Z10910017.webp",
  "./assets/drug-images/Z20043472.webp",
  "./assets/drug-images/Z44020705.webp",
  "./assets/drug-images/Z45021599.webp",
  "./assets/drug-images/Z50020615.webp",
  "./assets/drug-images/Z51022126.webp",
  "./assets/drug-images/Z53020799.webp",
  "./assets/drug-images/B20021030.webp",
  "./assets/drug-images/Z11020566.webp",
  "./assets/drug-images/Z11020653.webp",
  "./assets/drug-images/Z12020452.webp",
  "./assets/drug-images/Z41021780.webp",
  "./assets/drug-images/Z42021062.webp",
  "./assets/drug-images/Z44023316.webp",
  "./assets/drug-images/Z51020073.webp",
  "./assets/drug-images/Z62021126.webp",
  "./assets/drug-images/H20000245.webp",
  "./assets/drug-images/H44024170.webp",
  "./assets/drug-images/H20074155.webp",
  "./assets/drug-images/H20133067.webp",
  "./assets/drug-images/H20084577.webp",
  "./assets/drug-images/H20083150.webp",
  "./assets/drug-images/Z44020610.webp",
  "./assets/drug-images/Z52020125.webp",
  "./assets/drug-images/Z53021230.webp",
  "./assets/drug-images/H10970079.webp",
  "./assets/drug-images/Z43020027.webp",
  "./assets/drug-images/Z45020922.webp",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./data/drug-images.json",
  "./data/curated-details.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL))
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







