import { platform, computer, STEPS, SHORTCUTS, BACK_TAP, HOTKEY, GLYPHS } from "/guide.js";
import { turnOnReminders } from "/reminders.js";

const KEY = "qd-key";
const $ = (id) => document.getElementById(id);
const t = new URLSearchParams(location.search).get("t");
const standalone = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
const api = (path, init = {}) => fetch(path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${localStorage.getItem(KEY)}` } });
const say = (text) => { $("status").textContent = text; };
const show = (...ids) => { for (const s of document.querySelectorAll("main > section")) s.hidden = !ids.includes(s.id); };
const p = platform(navigator.userAgent, navigator.maxTouchPoints);
// Loaded only where a code is drawn, so a phone's setup page skips it.
const qrSrc = async (url) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent((await import("/uqr.js")).renderSVG(url, { border: 2 }))}`;
const none = (text) => { $("why").textContent = text; show("none"); };
const expired = () => none("this setup link was used or has expired. on a device where jot works, open setup and tap show code for a new one.");

async function register() {
  const res = await fetch("/api/setup", {
    method: "POST",
    body: JSON.stringify({ token: t, name: navigator.userAgent.slice(0, 40), tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  });
  // Chrome's tab and installed app share storage, so the other one may have used the link a moment earlier.
  if (!res.ok) return localStorage.getItem(KEY) ? ready() : expired();
  localStorage.setItem(KEY, (await res.json()).key);
  history.replaceState(null, "", "/setup");
  ready();
}

// After sign-in, one screen at a time: reminders, then Back Tap on an iPhone, then jot.
const next = () => (p.startsWith("ios") ? backTap(true) : location.replace("/"));

// iOS shows the permission prompt only from a tap.
async function ready() {
  if (!("PushManager" in window) || Notification.permission === "denied") return next();
  if (Notification.permission === "granted") { await turnOnReminders(api).catch(console.error); return next(); }
  show("ready");
}
$("remind").onclick = async () => {
  try { await turnOnReminders(api); next(); } catch (e) { say(`reminders not on: ${e.message}`); }
};
$("skip").onclick = next;

const item = (s) => {
  const li = document.createElement("li");
  const glyph = s.glyph ? `<svg viewBox="0 0 24 24" aria-hidden="true">${GLYPHS[s.glyph]}</svg>` : "";
  li.innerHTML = `<span>${s.verb} <span class="chip">${glyph}${s.label}</span>${s.note ? `<small>${s.note}</small>` : ""}</span>`;
  return li;
};

// Shortcuts imports from a link only on icloud.com, so each signed file downloads in Safari and opens in Shortcuts from there.
// A Home Screen app has no downloads list, so its links open in Safari. Connect hands the shortcuts this device's key.
function backTap(onboarding) {
  const [jotThis, jotThought] = SHORTCUTS.map((s) => `${standalone ? "x-safari-" : ""}${location.origin}${s.file}`);
  $("get-this").href = jotThis;
  $("get-thought").href = jotThought;
  const config = JSON.stringify({ jot_url: location.origin, jot_key: localStorage.getItem(KEY) });
  $("connect").href = `shortcuts://run-shortcut?name=${encodeURIComponent(SHORTCUTS[0].name)}&input=text&text=${encodeURIComponent(config)}`;
  if (!$("backtap-steps").dataset.filled) $("backtap-steps").append(...BACK_TAP.map(item));
  $("backtap-steps").dataset.filled = "1";
  $("done").hidden = !onboarding;
  show(...(onboarding ? ["backtap"] : ["home", "backtap"]));
}
$("done").onclick = () => location.replace("/");

function home() {
  const keys = HOTKEY[computer(navigator.userAgent, navigator.maxTouchPoints)];
  if (keys) $("hotkey-steps").replaceChildren(...keys.map(item));
  show("home", ...(keys ? ["hotkey"] : []));
}

const TITLE = { "mac-safari": "add jot to your dock", desktop: "set up jot" };
const THEN = {
  "ios-safari": "then open jot from your home screen. it signs itself in.",
  "ios-safari-old": "then open jot from your home screen. it signs itself in.",
  "ios-browser": "then open jot from your home screen. it signs itself in.",
  android: "then open jot from your home screen.",
  "mac-safari": "jot then opens in its own window and signs itself in.",
};

async function guide() {
  const res = await fetch(`/api/setup?t=${encodeURIComponent(t)}`);
  if (!res.ok) return expired();
  $("title").textContent = TITLE[p] ?? "add jot to your home screen";
  $("then").textContent = THEN[p] ?? "";
  $("steps").replaceChildren(...STEPS[p].map(item));
  if (!p.startsWith("ios") && p !== "android") {
    $("phone").querySelector("img").src = await qrSrc((await res.json()).url);
    $("phone").hidden = false;
  }
  let prompt = null;
  // With nothing to install, using jot in the browser is the one way forward.
  const lead = () => {
    const only = !prompt && !STEPS[p].length;
    $("here").className = only ? "primary" : "link";
    $("here").textContent = only ? "open jot" : "use jot in this browser instead";
  };
  addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    prompt = e;
    $("title").textContent = "install jot";
    $("install").hidden = false;
    $("steps").hidden = true;
    lead();
  });
  $("install").onclick = () => prompt?.prompt();
  // Chrome and Edge give the installed app this browser's storage, so signing in here signs it in too.
  addEventListener("appinstalled", () => localStorage.getItem(KEY) || register());
  lead();
  show("guide");
}
$("here").onclick = () => (localStorage.getItem(KEY) ? location.replace("/") : register());

$("add").onclick = async () => {
  const res = await api("/api/setup-link", { method: "POST" }).catch(() => null);
  const url = res?.ok && (await res.json()).url;
  const src = url && (await qrSrc(url).catch(() => null));
  if (!src) return say("could not make a code. try again.");
  $("code").querySelector("img").src = src;
  $("link").href = url;
  $("link").onclick = (e) => { if (navigator.share) { e.preventDefault(); navigator.share({ title: "jot setup", url }); } };
  $("code").hidden = false;
  $("add").textContent = "new code";
};

navigator.serviceWorker?.register("/sw.js");
const key = localStorage.getItem(KEY);
const start = t && standalone && !key ? register()
  : t ? guide()
  : key ? Promise.resolve((document.querySelector("nav").hidden = false), p.startsWith("ios") ? backTap(false) : home())
  : Promise.resolve(none(`jot isn't set up on this device. on a device where it is, open setup, tap show code and scan it with this one.${standalone ? " then remove this icon." : ""}`));
start.catch(() => say("can't reach jot. check the connection and reload."));
