// What jot needs to open with no network. An installed app launches at its setup link, whose page then moves to "/".
const SHELL = ["/", "/today", "/setup", "/app.js", "/reminders.js", "/today.js", "/style.css"];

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
self.addEventListener("push", (e) => {
  const m = e.data?.json() ?? { title: "back tonight", body: "" };
  e.waitUntil(self.registration.showNotification(m.title, { body: m.body, icon: "/icon-180.png", data: { url: m.url } }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url;
  if (url) return e.waitUntil(self.clients.matchAll({ type: "window" }).then((cs) => (cs[0] ? cs[0].focus().then((c) => c.navigate(url)) : self.clients.openWindow(url))));
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow("/"))));
});
