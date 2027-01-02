// What jot needs to open with no network. An installed app launches at its setup link, whose page then moves to "/".
const SHELL = ["/", "/setup", "/app.js", "/style.css"];

self.addEventListener("install", (e) => e.waitUntil(caches.open("shell").then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
// Network first, so a deploy shows on the next open. Copies are keyed by path, so "/?text=" and "/setup?t=" find theirs.
self.addEventListener("fetch", (e) => {
  const { pathname, origin } = new URL(e.request.url);
  if (e.request.method !== "GET" || origin !== location.origin || !SHELL.includes(pathname)) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open("shell").then((c) => c.put(pathname, copy))); }
    return res;
  }).catch(() => caches.match(pathname)));
});
