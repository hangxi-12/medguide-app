const CACHE_NAME = "medguide-pages-v72";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css?v=44",
  "./app.js?v=67",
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
  "./assets/drug-images/B20020018.webp",
  "./assets/drug-images/B20020062.webp",
  "./assets/drug-images/B20020416.webp",
  "./assets/drug-images/B20020882.webp",
  "./assets/drug-images/B20021030.webp",
  "./assets/drug-images/DRUG106.webp",
  "./assets/drug-images/DRUG112.webp",
  "./assets/drug-images/H10900089.webp",
  "./assets/drug-images/H10930198.webp",
  "./assets/drug-images/H10940247.webp",
  "./assets/drug-images/H10950295.webp",
  "./assets/drug-images/H10970079.webp",
  "./assets/drug-images/H10970410.webp",
  "./assets/drug-images/H11022251.webp",
  "./assets/drug-images/H11022335.webp",
  "./assets/drug-images/H12021118.webp",
  "./assets/drug-images/H19980139.webp",
  "./assets/drug-images/H19990291.webp",
  "./assets/drug-images/H19990372.webp",
  "./assets/drug-images/H20000232.webp",
  "./assets/drug-images/H20000245.webp",
  "./assets/drug-images/H20000609.webp",
  "./assets/drug-images/H20000690.webp",
  "./assets/drug-images/H20010284.webp",
  "./assets/drug-images/H20010769.webp",
  "./assets/drug-images/H20013410.webp",
  "./assets/drug-images/H20020391.webp",
  "./assets/drug-images/H20030412.webp",
  "./assets/drug-images/H20030491.webp",
  "./assets/drug-images/H20030537.webp",
  "./assets/drug-images/H20031314.webp",
  "./assets/drug-images/H20040091.webp",
  "./assets/drug-images/H20040299.webp",
  "./assets/drug-images/H20040317.webp",
  "./assets/drug-images/H20040715.webp",
  "./assets/drug-images/H20041030.webp",
  "./assets/drug-images/H20041507.webp",
  "./assets/drug-images/H20041688.webp",
  "./assets/drug-images/H20041902.webp",
  "./assets/drug-images/H20050667.webp",
  "./assets/drug-images/H20052237.webp",
  "./assets/drug-images/H20063466.webp",
  "./assets/drug-images/H20074155.webp",
  "./assets/drug-images/H20083150.webp",
  "./assets/drug-images/H20084577.webp",
  "./assets/drug-images/H20113273.webp",
  "./assets/drug-images/H20113348.webp",
  "./assets/drug-images/H20130110.webp",
  "./assets/drug-images/H20133067.webp",
  "./assets/drug-images/H20148003.webp",
  "./assets/drug-images/H22026193.webp",
  "./assets/drug-images/H31020867.webp",
  "./assets/drug-images/H32022694.webp",
  "./assets/drug-images/H41020799.webp",
  "./assets/drug-images/H44024170.webp",
  "./assets/drug-images/H45020938.webp",
  "./assets/drug-images/H50020728.webp",
  "./assets/drug-images/J20120006.webp",
  "./assets/drug-images/J20150044.webp",
  "./assets/drug-images/S20030087.webp",
  "./assets/drug-images/Z10900020.webp",
  "./assets/drug-images/Z10910017.webp",
  "./assets/drug-images/Z10910036.webp",
  "./assets/drug-images/Z10920045.webp",
  "./assets/drug-images/Z10950026.webp",
  "./assets/drug-images/Z10950080.webp",
  "./assets/drug-images/Z10950111.webp",
  "./assets/drug-images/Z10960082.webp",
  "./assets/drug-images/Z10970036.webp",
  "./assets/drug-images/Z10970053.webp",
  "./assets/drug-images/Z10983013.webp",
  "./assets/drug-images/Z11020062.webp",
  "./assets/drug-images/Z11020091.webp",
  "./assets/drug-images/Z11020163.webp",
  "./assets/drug-images/Z11020194.webp",
  "./assets/drug-images/Z11020250.webp",
  "./assets/drug-images/Z11020566.webp",
  "./assets/drug-images/Z11020653.webp",
  "./assets/drug-images/Z11020860.webp",
  "./assets/drug-images/Z12020223.webp",
  "./assets/drug-images/Z12020452.webp",
  "./assets/drug-images/Z12020616.webp",
  "./assets/drug-images/Z13020110.webp",
  "./assets/drug-images/Z14021041.webp",
  "./assets/drug-images/Z19980015.webp",
  "./assets/drug-images/Z19990025.webp",
  "./assets/drug-images/Z19991033.webp",
  "./assets/drug-images/Z20000004.webp",
  "./assets/drug-images/Z20010138.webp",
  "./assets/drug-images/Z20025001.webp",
  "./assets/drug-images/Z20025044.webp",
  "./assets/drug-images/Z20025125.webp",
  "./assets/drug-images/Z20025238.webp",
  "./assets/drug-images/Z20025275.webp",
  "./assets/drug-images/Z20025337.webp",
  "./assets/drug-images/Z20025865.webp",
  "./assets/drug-images/Z20026656.webp",
  "./assets/drug-images/Z20026714.webp",
  "./assets/drug-images/Z20027416.webp",
  "./assets/drug-images/Z20027657.webp",
  "./assets/drug-images/Z20027674.webp",
  "./assets/drug-images/Z20030017.webp",
  "./assets/drug-images/Z20030052.webp",
  "./assets/drug-images/Z20030063.webp",
  "./assets/drug-images/Z20030077.webp",
  "./assets/drug-images/Z20030127.webp",
  "./assets/drug-images/Z20040063.webp",
  "./assets/drug-images/Z20043376.webp",
  "./assets/drug-images/Z20043472.webp",
  "./assets/drug-images/Z20050048.webp",
  "./assets/drug-images/Z20050201.webp",
  "./assets/drug-images/Z20050304.webp",
  "./assets/drug-images/Z20050571.webp",
  "./assets/drug-images/Z20050699.webp",
  "./assets/drug-images/Z20055157.webp",
  "./assets/drug-images/Z20060317.webp",
  "./assets/drug-images/Z20063077.webp",
  "./assets/drug-images/Z20063318.webp",
  "./assets/drug-images/Z20070009.webp",
  "./assets/drug-images/Z20073256.webp",
  "./assets/drug-images/Z20080249.webp",
  "./assets/drug-images/Z20080347.webp",
  "./assets/drug-images/Z20080548.webp",
  "./assets/drug-images/Z20090073.webp",
  "./assets/drug-images/Z20090096.webp",
  "./assets/drug-images/Z20090570.webp",
  "./assets/drug-images/Z20090694.webp",
  "./assets/drug-images/Z20100040.webp",
  "./assets/drug-images/Z20100053.webp",
  "./assets/drug-images/Z20103059.webp",
  "./assets/drug-images/Z20140013.webp",
  "./assets/drug-images/Z31020068.webp",
  "./assets/drug-images/Z32020184.webp",
  "./assets/drug-images/Z34020733.webp",
  "./assets/drug-images/Z41021780.webp",
  "./assets/drug-images/Z41021972.webp",
  "./assets/drug-images/Z42021062.webp",
  "./assets/drug-images/Z43020027.webp",
  "./assets/drug-images/Z44020043.webp",
  "./assets/drug-images/Z44020114.webp",
  "./assets/drug-images/Z44020610.webp",
  "./assets/drug-images/Z44020705.webp",
  "./assets/drug-images/Z44020998.webp",
  "./assets/drug-images/Z44021843.webp",
  "./assets/drug-images/Z44022450.webp",
  "./assets/drug-images/Z44023316.webp",
  "./assets/drug-images/Z45020316.webp",
  "./assets/drug-images/Z45020922.webp",
  "./assets/drug-images/Z45021599.webp",
  "./assets/drug-images/Z46020054.webp",
  "./assets/drug-images/Z50020160.webp",
  "./assets/drug-images/Z50020615.webp",
  "./assets/drug-images/Z51020073.webp",
  "./assets/drug-images/Z51022126.webp",
  "./assets/drug-images/Z52020125.webp",
  "./assets/drug-images/Z52020383.webp",
  "./assets/drug-images/Z53020129.webp",
  "./assets/drug-images/Z53020799.webp",
  "./assets/drug-images/Z53021230.webp",
  "./assets/drug-images/Z61020914.webp",
  "./assets/drug-images/Z62021126.webp",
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







