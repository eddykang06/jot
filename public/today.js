const KEY = "qd-key";
const $ = (id) => document.getElementById(id);
const key = localStorage.getItem(KEY);
if (!key) location.replace("/setup");

const api = (path, init = {}) => fetch(path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${key}` } });
function build(tag, props, kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; }
// Days are plain America/New_York dates, so format them as UTC to avoid a local-zone shift.
const fmt = (day, opts) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", ...opts });

function render(t) {
  $("date").textContent = fmt(t.day, { weekday: "long", month: "long", day: "numeric" });
  $("streak").textContent = t.streak ? `${t.streak} day streak` : "No streak yet";
  $("week").replaceChildren(...t.week.map((d) => build("span", { className: d.done ? "done" : "", title: d.day, textContent: fmt(d.day, { weekday: "narrow" }) }, [])));
  $("routine").replaceChildren(...t.items.map((i) => {
    const box = build("input", { type: "checkbox", checked: i.done }, []);
    box.onchange = () => toggle(i.id, box.checked);
    const text = build("span", {}, [build("b", { textContent: i.label }, [])]);
    if (i.sub || i.link) {
      const sub = build("small", { textContent: i.sub ?? "" }, []);
      if (i.link) sub.append(i.sub ? " · " : "", build("a", { href: i.link, target: "_blank", rel: "noopener", textContent: "full email" }, []));
      text.append(sub);
    }
    return build("li", {}, [build("label", { className: `check${i.done ? " done" : ""}` }, [box, text])]);
  }));
  const hl = $("highlights");
  if (!t.digest) hl.replaceChildren(build("li", { textContent: "Today's highlights have not arrived yet." }, []));
  else if (!t.digest.highlights.length) hl.replaceChildren(build("li", { textContent: "No highlights today." }, []));
  else hl.replaceChildren(...t.digest.highlights.map((h) => build("li", { className: "hl" }, [
    build("small", { textContent: h.section }, []),
    build("a", { href: h.url, target: "_blank", rel: "noopener", textContent: h.title }, []),
    ...(h.why ? [build("p", { textContent: h.why }, [])] : []),
  ])));
}

async function load(init, path = "/api/today") {
  const res = await api(path, init);
  if (res.status === 401) { localStorage.removeItem(KEY); location.replace("/setup"); return; }
  if (!res.ok) { $("status").textContent = "Could not load today."; return; }
  $("status").textContent = "";
  render(await res.json());
}

const toggle = (item, done) => load({ method: "POST", body: JSON.stringify({ item, done }) }, "/api/today/check");

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
load();
