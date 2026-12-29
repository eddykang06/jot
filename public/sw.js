self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {}); // present so Chrome treats the app as installable
self.addEventListener("push", (e) => {
  const m = e.data?.json() ?? { title: "Back tonight", body: "" };
  e.waitUntil(self.registration.showNotification(m.title, { body: m.body, icon: "/icon-180.png" }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow("/"))));
});
