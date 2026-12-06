const CACHE_NAME = "medguide-pages-v60";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css?v=35",
  "./app.js?v=49",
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
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png"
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

  if (/\/data\/(drugs-index(?:\.json(?:\.gz)?)|supplements\.json)$/.test(url.pathname)) {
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




