const KEY = "qd-key";
const $ = (id) => document.getElementById(id);
const key = localStorage.getItem(KEY);
if (!key) location.replace("/setup");

const api = (path, init = {}) => fetch(path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${key}` } });
function build(tag, props, kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; }
// Days are plain America/New_York dates, so format them as UTC to avoid a local-zone shift.
const fmt = (day, opts) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", ...opts });

function render(t) {
  $("date").textContent = fmt(t.day, { weekday: "long", month: "long", day: "numeric" }).toLowerCase();
  $("streak").hidden = !t.streak;
  $("streak").textContent = `${t.streak} day streak`;
  $("week").replaceChildren(...t.week.map((d) => build("span", { className: d.done ? "done" : "", title: d.day, textContent: fmt(d.day, { weekday: "narrow" }).toLowerCase() }, [])));
  // Rows are reused by id so a tick animates instead of being replaced mid-transition.
  const rows = new Map([...$("routine").children].map((li) => [li.dataset.id, li]));
  $("routine").replaceChildren(...t.items.map((i) => {
    const old = rows.get(i.id);
    if (old) {
      old.firstChild.className = `check${i.done ? " done" : ""}`;
      old.querySelector("input").checked = i.done;
      return old;
    }
    const box = build("input", { type: "checkbox", checked: i.done }, []);
    box.onchange = () => toggle(i.id, box.checked);
    const text = build("span", {}, [build("b", { textContent: i.label }, [])]);
    if (i.sub) text.append(build("small", { textContent: i.sub }, []));
    const li = build("li", {}, [build("label", { className: `check${i.done ? " done" : ""}` }, [box, text])]);
    li.dataset.id = i.id;
    return li;
  }));
  const hl = $("highlights");
  if (!t.digest) hl.replaceChildren(build("li", { textContent: "today's highlights are not built yet." }, []));
  else if (!t.digest.highlights.length) hl.replaceChildren(build("li", { textContent: "no highlights today." }, []));
  else {
    const sections = Map.groupBy(t.digest.highlights, (h) => h.section);
    hl.replaceChildren(...[...sections].map(([name, links]) => build("li", { className: "hl" }, [
      build("small", { textContent: name }, []),
      ...links.map((h) => build("a", { href: h.url, target: "_blank", rel: "noopener", textContent: h.title }, [])),
    ])));
  }
}

/** Shows the server's answer, and says whether there was one: offline or refused gives false. */
async function load(init, path = "/api/today") {
  const res = await api(path, init).catch(() => null);
  if (res?.status === 401) { localStorage.removeItem(KEY); location.replace("/setup"); return true; }
  if (!res?.ok) return false;
  $("status").textContent = "";
  const t = await res.json();
  for (const i of t.items) kept.set(i.id, i.done);
  // An answer that arrives while taps wait to send is already out of date and would undo them on screen.
  if (!queued.size) render(t);
  return true;
}

// One tick request at a time, each sent after the last one's answer, so the screen ends on the server's latest state.
const queued = new Map();
// Each item's state in the server's latest answer, which a tick that fails to save goes back to.
const kept = new Map();
let sending = false;
async function toggle(item, done) {
  queued.set(item, done);
  if (sending) return;
  sending = true;
  try {
    while (queued.size) {
      const [id, d] = queued.entries().next().value;
      queued.delete(id);
      if (await load({ method: "POST", body: JSON.stringify({ item: id, done: d }) }, "/api/today/check") || queued.has(id)) continue;
      $("routine").querySelector(`[data-id="${id}"] input`).checked = kept.get(id);
      $("status").textContent = "not saved. try again.";
    }
  } finally {
    sending = false;
  }
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
load().then((ok) => ok || ($("status").textContent = "could not load today."));
