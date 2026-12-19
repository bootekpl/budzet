// Prosty service worker: zapamiętuje pliki aplikacji, żeby otwierała się też bez internetu.
// Dane finansowe trzyma Firestore (własna pamięć offline), tu cache'ujemy tylko "skorupę" aplikacji.
const CACHE = "budzet-v1";
const SHELL = [
  "./", "./index.html", "./style.css", "./app.js", "./logic.js",
  "./firebase-config.js", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./icon-180.png"
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // tylko własne pliki; Firebase i CDN idą prosto do sieci
  if (url.origin !== location.origin) return;
  // najpierw sieć (świeża wersja po aktualizacji), a gdy jej nie ma, cache
  e.respondWith(
    fetch(req)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match("./index.html")))
  );
});
