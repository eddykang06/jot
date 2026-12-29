const KEY = "qd-key";
const $ = (id) => document.getElementById(id);
const box = $("box"), statusEl = $("status");
const key = localStorage.getItem(KEY);
if (!key) location.replace("/setup");

const api = (path, init = {}) =>
  fetch(path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${key}` } });

const say = (t) => { statusEl.textContent = t; };

// Images are shrunk here so a phone screenshot becomes ~200 KB before upload.
async function shrink(blob, max = 1600) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return c.convertToBlob({ type: "image/jpeg", quality: 0.8 });
}

async function save({ text = "", image = null }) {
  const t0 = performance.now();
  say("Saving…");
  try {
    const body = image ? await shrink(image) : text;
    const res = await api("/api/dumps", {
      method: "POST",
      headers: image ? { "Content-Type": "image/jpeg", "X-Text": encodeURIComponent(text) } : { "Content-Type": "text/plain" },
      body,
    });
    if (!res.ok) throw new Error((await res.json()).error);
    say(`Saved in ${Math.round(performance.now() - t0)} ms`);
    box.value = "";
    load();
  } catch (e) {
    say(`Not saved: ${e.message}`);
  }
}

const imageFrom = (items) => [...items].find((i) => i.type?.startsWith("image/"));

$("form").addEventListener("submit", (e) => { e.preventDefault(); if (box.value.trim()) save({ text: box.value }); });
box.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer: fine)").matches) {
    e.preventDefault();
    if (box.value.trim()) save({ text: box.value });
  }
});
$("shot").onclick = () => $("file").click();
$("file").onchange = (e) => { const f = e.target.files[0]; if (f) save({ text: box.value, image: f }); e.target.value = ""; };
document.addEventListener("paste", (e) => {
  const f = imageFrom(e.clipboardData.files);
  if (f) { e.preventDefault(); save({ text: box.value, image: f }); }
});
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = imageFrom(e.dataTransfer.files);
  if (f) save({ text: box.value, image: f });
});

function render(ul, dumps) {
  ul.replaceChildren();
  ul.parentElement.hidden = !dumps.length;
  for (const d of dumps) {
    const li = document.createElement("li");
    if (d.has_image) {
      const img = document.createElement("img");
      img.alt = "Screenshot";
      api(`/api/dumps/${d.id}/image`).then((r) => r.blob()).then((b) => { img.src = URL.createObjectURL(b); });
      li.append(img);
    }
    if (d.text) { const p = document.createElement("p"); p.textContent = d.text; li.append(p); }
    const row = document.createElement("div"); row.className = "row";
    for (const [label, act] of [["Done", "done"], ["Later", "later"]]) {
      const b = document.createElement("button"); b.textContent = label;
      b.onclick = async () => { await api(`/api/dumps/${d.id}/${act}`, { method: "POST" }); load(); };
      row.append(b);
    }
    const small = document.createElement("small");
    small.textContent = d.status === "someday" ? "Someday" : d.due_at && d.due_at > Date.now() ? `Back ${new Date(d.due_at).toLocaleDateString()}` : "";
    row.append(small);
    li.append(row);
    ul.append(li);
  }
}

async function load() {
  const res = await api("/api/dumps");
  if (res.status === 401) { localStorage.removeItem(KEY); location.replace("/setup"); return; }
  const { tonight, later } = await res.json();
  render($("tonight"), tonight);
  render($("later"), later);
}

const notify = $("notify");
const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone;
const showOn = (time) => { notify.replaceWith(Object.assign(document.createElement("span"), { textContent: `Reminders at ${time}` })); };

notify.onclick = async () => {
  try {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error("Push needs the home-screen app on iPhone (iOS 16.4+).");
    if (await Notification.requestPermission() !== "granted") throw new Error("Notifications are blocked.");
    const reg = await navigator.serviceWorker.ready;
    const res = await api("/api/config");
    if (!res.ok) throw new Error("Could not load reminder settings.");
    const cfg = await res.json();
    const raw = atob(cfg.vapid.replace(/-/g, "+").replace(/_/g, "/"));
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
    const saved = await api("/api/push", { method: "POST", body: JSON.stringify(sub) });
    if (!saved.ok) throw new Error("Could not save the subscription.");
    await api("/api/me", { method: "POST", body: JSON.stringify({ tz: tzName }) });
    showOn(cfg.review_time);
  } catch (e) {
    console.error(e);
    say(`Reminders not on: ${e.message}`);
  }
};

// Show the state that applies now: a device that already subscribed sees its review time.
navigator.serviceWorker?.ready.then(async (reg) => {
  if (!(await reg.pushManager?.getSubscription())) return;
  const res = await api("/api/config");
  if (res.ok) showOn((await res.json()).review_time);
});

// Android share sheet: text shared to the installed app arrives as query parameters.
const shared = new URLSearchParams(location.search);
const sharedText = ["title", "text", "url"].map((k) => shared.get(k)).filter(Boolean).join("\n");
if (sharedText) { history.replaceState(null, "", "/"); save({ text: sharedText }); }

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
// A hotkey relaunch focuses the existing window instead of opening another.
window.launchQueue?.setConsumer(() => box.focus());
if (matchMedia("(pointer: fine)").matches) box.focus();
load();
