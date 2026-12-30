/** Subscribes this device to jot's pushes and returns its evening review time. Call it from a tap: iOS asks only then. */
export async function turnOnReminders(api) {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error("push needs the home-screen app on iPhone (iOS 16.4+).");
  if (await Notification.requestPermission() !== "granted") throw new Error("notifications are blocked.");
  await navigator.serviceWorker.register("/sw.js");
  const reg = await navigator.serviceWorker.ready;
  const res = await api("/api/config");
  if (!res.ok) throw new Error("could not load reminder settings.");
  const cfg = await res.json();
  const raw = atob(cfg.vapid.replace(/-/g, "+").replace(/_/g, "/"));
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
  const saved = await api("/api/push", { method: "POST", body: JSON.stringify(sub) });
  if (!saved.ok) throw new Error("could not save the subscription.");
  await api("/api/me", { method: "POST", body: JSON.stringify({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone }) });
  return cfg.review_time;
}
