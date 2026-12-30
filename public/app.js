import { turnOnReminders } from "/reminders.js";

const KEY = "qd-key";
const $ = (id) => document.getElementById(id);
const box = $("box"), statusEl = $("status");
const key = localStorage.getItem(KEY);
if (!key) location.replace("/setup");

const api = (path, init = {}) =>
  fetch(path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${key}` } });

// A fresh span restarts the fade-in each time the status changes.
const say = (t) => { statusEl.replaceChildren(Object.assign(document.createElement("span"), { textContent: t })); };

// Images are shrunk here so a phone screenshot becomes ~200 KB before upload.
async function shrink(blob, max = 1600) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return c.convertToBlob({ type: "image/jpeg", quality: 0.8 });
}

// The box's draft keeps one key until it is edited or saved. Sent as Idempotency-Key, it makes a second Enter,
// or a retry after a lost answer, save the same jot once.
let draft = crypto.randomUUID();
box.addEventListener("input", () => { draft = crypto.randomUUID(); });

// Each jot is kept on this device, under its key, before it is sent, so a failed or offline save cannot lose it.
const QUEUE = "unsent";

async function save({ text = "", image = null, key = crypto.randomUUID() }) {
  say("saving…");
  try {
    const body = image ? await shrink(image) : text;
    const headers = { "Idempotency-Key": key, ...(image ? { "Content-Type": "image/jpeg", "X-Text": encodeURIComponent(text) } : { "Content-Type": "text/plain" }) };
    await (await caches.open(QUEUE)).put(`/unsent/${key}`, new Response(body, { headers }));
    box.value = "";
    draft = crypto.randomUUID();
  } catch (e) {
    return say(`not saved: ${e.message.toLowerCase()}`);
  }
  flush();
}

// Sends what waits, then shows the list. One sender at a time, across tabs too, so a waiting jot is sent once.
const flush = () => (navigator.locks?.request(QUEUE, send) ?? send()).catch(console.error).then(load);

async function send() {
  const q = await caches.open(QUEUE);
  let note = "";
  for (const req of await q.keys()) {
    const r = await q.match(req), headers = Object.fromEntries(r.headers), body = await r.blob();
    const res = await api("/api/dumps", { method: "POST", headers, body }).catch(() => null);
    // jot is out of reach, so this jot and the rest wait for the next try.
    if (!res) return offline();
    await q.delete(req);
    if (res.ok) { note ||= "saved"; continue; }
    // jot answered and refused it, so its words go back in the box to fix or send again.
    box.value = [box.value, "x-text" in headers ? decodeURIComponent(headers["x-text"]) : await body.text()].filter(Boolean).join("\n");
    note = `not saved: ${String((await res.json().catch(() => ({}))).error ?? res.status).toLowerCase()}`;
  }
  if (note) say(note);
}

async function offline() {
  const n = (await (await caches.open(QUEUE)).keys()).length;
  say(n ? `offline. ${n === 1 ? "1 jot" : `${n} jots`} will send when you're back.` : "offline.");
}

const imageFrom = (items) => [...items].find((i) => i.type?.startsWith("image/"));

$("form").addEventListener("submit", (e) => { e.preventDefault(); if (box.value.trim()) save({ text: box.value, key: draft }); });
box.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer: fine)").matches) {
    e.preventDefault();
    if (box.value.trim()) save({ text: box.value, key: draft });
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

// Ids already on screen, so only a newly arrived jot slides in.
let seen = null;

function render(ul, dumps) {
  ul.replaceChildren();
  ul.parentElement.hidden = !dumps.length;
  for (const d of dumps) {
    const li = document.createElement("li");
    if (seen && !seen.has(d.id)) li.className = "new";
    if (d.has_image) {
      const img = document.createElement("img");
      img.alt = "screenshot";
      api(`/api/dumps/${d.id}/image`).then((r) => r.blob()).then((b) => { img.src = URL.createObjectURL(b); });
      li.append(img);
    }
    if (d.text) { const p = document.createElement("p"); p.textContent = d.text; li.append(p); }
    const row = document.createElement("div"); row.className = "row";
    for (const [label, act] of [["done", "done"], ["later", "later"]]) {
      const b = document.createElement("button"); b.textContent = label;
      b.onclick = async () => {
        if (li.classList.contains("fold")) return;
        li.style.setProperty("--h", `${li.offsetHeight}px`);
        li.classList.add("fold");
        // Under reduced motion there is no animation, so this resolves at once.
        await Promise.all([api(`/api/dumps/${d.id}/${act}`, { method: "POST", body: JSON.stringify({ rung: d.rung }) }), ...li.getAnimations().map((a) => a.finished)]);
        load();
      };
      row.append(b);
    }
    const small = document.createElement("small");
    small.textContent = d.status === "someday" ? "someday" : d.due_at && d.due_at > Date.now() ? `back ${new Date(d.due_at).toLocaleDateString()}` : "";
    row.append(small);
    li.append(row);
    ul.append(li);
  }
}

async function load() {
  const res = await api("/api/dumps").catch(() => null);
  if (!res) return offline();
  if (res.status === 401) { localStorage.removeItem(KEY); location.replace("/setup"); return; }
  const { tonight, later } = await res.json();
  render($("tonight"), tonight);
  render($("later"), later);
  seen = new Set([...tonight, ...later].map((d) => d.id));
}

const notify = $("notify");
const showOn = (time) => { notify.replaceWith(Object.assign(document.createElement("span"), { textContent: `reminders at ${time}` })); };

notify.onclick = async () => {
  try {
    showOn(await turnOnReminders(api));
  } catch (e) {
    console.error(e);
    say(`reminders not on: ${e.message}`);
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
addEventListener("online", () => { say(""); flush(); });
// iOS may freeze the app through a reconnect, so coming back to it also sends what waits.
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && flush());
flush();
