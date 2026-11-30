// Copy buttons take the text of the command beside them.
document.addEventListener("click", e => {
  const b = e.target.closest(".copy");
  if (!b) return;
  const pre = b.closest(".cmd").querySelector("pre");
  const done = () => { b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; }, 1400); };
  const select = () => { const r = document.createRange(); r.selectNodeContents(pre); getSelection().removeAllRanges(); getSelection().addRange(r); };
  if (navigator.clipboard) navigator.clipboard.writeText(pre.textContent).then(done, select); else select();
});

// Client settings. Each block in the page is written with MODEL where the
// name goes, so the page reads the same without this script.
const picker = document.getElementById("model");
const blocks = [...document.querySelectorAll("pre[data-model]")].map(pre => ({ pre, text: pre.textContent }));
function fill() {
  const m = picker.value || "MODEL";
  // Only the placeholder, not the MODEL inside ANTHROPIC_MODEL and its kin.
  for (const b of blocks) b.pre.textContent = b.text.replace(/(^|[^A-Z_])MODEL(?![A-Z_])/g, (_, before) => before + m);
}
picker.addEventListener("change", fill);

// Anyone can announce any model name, and these end up in commands people
// paste. Offer only names that are safe in a shell, and only a few of them.
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._\/:+@-]{0,127}$/;
const MAX_PICKS = 8;
function offer(models) {
  const names = models.map(m => m.id).filter(id => SAFE_NAME.test(id)).slice(0, MAX_PICKS);
  if (!names.length) names.push("MODEL");
  const current = [...picker.options].map(o => o.value);
  if (names.join("\n") === current.join("\n")) return;
  const keep = picker.value;
  picker.replaceChildren(...names.map(id => new Option(id, id)));
  if (names.includes(keep)) picker.value = keep;
  fill();
}

// The models a node seals to a TEE before it sends anything. This is the
// teeModels list in internal/node/aci.go of bitllm-org/bitllm: a v0.6.0+
// gateway refuses to send these in the clear, whoever announces the name. A
// name that is not in that list must never be shown as sealed here.
const SEALED = new Set(["phala/deepseek-v4.1-flash-1017-uncensored"]);

// Live map and table. Reads /network.json, which the Worker answers from KV.
// The snapshot holds counts per model and per ~156 km cell, no peer ids or
// addresses. Cells close on screen merge into one stitch.
(() => {
  const svg = document.getElementById("map-svg"), dots = document.getElementById("map-dots");
  const threads = document.getElementById("map-threads");
  const note = document.getElementById("map-note"), when = document.getElementById("map-time");
  const unloc = document.getElementById("map-unlocated");
  const tbody = document.getElementById("map-models");
  const NS = "http://www.w3.org/2000/svg";
  let data = null, picked = null;

  // The publisher lands a snapshot about every four minutes and the Worker
  // cron asks for a run whenever one is late, so fifteen minutes without a
  // new snapshot means something is actually wrong.
  const STALE_AFTER = 15 * 60 * 1000;
  const isFresh = d => {
    const t = d && d.updated ? new Date(d.updated).getTime() : NaN;
    return !isNaN(t) && Date.now() - t < STALE_AFTER;
  };

  const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const unitPx = () => (svg.getBoundingClientRect().width || 700) / 360;
  const deg = (v, pos, neg) => Math.abs(v).toFixed(0) + "°" + (v >= 0 ? pos : neg);
  const count = (n, one, many) => n + " " + (n === 1 ? one : many);
  const list = models => Object.entries(models).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([m, n]) => m + (n > 1 ? " ×" + n : "")).join(", ");

  function clusters(cells) {
    const reach = 26 / unitPx(), out = [];
    for (const c of [...cells].sort((a, b) => b.nodes - a.nodes)) {
      const x = c.lon + 180, y = Math.min(90 - c.lat, 148);
      const k = out.find(k => Math.hypot(k.x - x, k.y - y) < reach);
      if (!k) { out.push({ x, y, lat: c.lat, lon: c.lon, nodes: c.nodes, cells: 1, models: { ...c.models } }); continue; }
      const n = k.nodes + c.nodes;
      k.x = (k.x * k.nodes + x * c.nodes) / n; k.y = (k.y * k.nodes + y * c.nodes) / n;
      k.lat = (k.lat * k.nodes + c.lat * c.nodes) / n; k.lon = (k.lon * k.nodes + c.lon * c.nodes) / n;
      k.nodes = n; k.cells++;
      for (const m in c.models) k.models[m] = (k.models[m] || 0) + c.models[m];
    }
    return out;
  }

  function summary() {
    const d = data;
    if (!d.updated) return "No recent snapshot.";
    // Rows count a node once per model it serves, so prefer the node-level
    // totals. Snapshots from older nodes do not have them.
    const free = d.free ?? d.models.reduce((a, m) => a + (m.free || 0), 0);
    const max = d.max ?? d.models.reduce((a, m) => a + (m.max || 0), 0);
    if (!d.nodes) return isFresh(d) ? "No node is sharing a model right now." : "The last snapshot had no node sharing a model.";
    const text = count(d.nodes, "node is", "nodes are") + " sharing " + count(d.models.length, "model", "models") + ". " +
      free + " of " + count(max, "slot is", "slots are") + " free.";
    return isFresh(d) ? text : "From the last snapshot: " + text;
  }

  function show(what, shape) {
    for (const e of dots.querySelectorAll(".on")) e.classList.remove("on");
    if (!what || picked === what.key) { picked = null; note.textContent = summary(); return; }
    picked = what.key; shape.classList.add("on");
    note.textContent = what.text;
  }
  function pickable(shape, key, text) {
    shape.addEventListener("click", () => show({ key, text }, shape));
    shape.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); show({ key, text }, shape); } });
    if (picked === key) { shape.classList.add("on"); note.textContent = text; }
  }

  function draw() {
    dots.replaceChildren(); threads.replaceChildren();
    if (!data) return;
    const u = unitPx(), fs = 11.5 / u;
    const ks = clusters(data.cells);
    // Threads between the places on the map are decoration: the snapshot says
    // where nodes are, not which of them are connected.
    const line = [...ks].sort((a, b) => a.x - b.x);
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], lift = Math.hypot(b.x - a.x, b.y - a.y) * .28;
      threads.append(el("path", { class: "t", d: `M${a.x} ${a.y} Q${(a.x + b.x) / 2} ${(a.y + b.y) / 2 - lift} ${b.x} ${b.y}` }));
    }
    for (const k of ks) {
      const key = k.x.toFixed(1) + "," + k.y.toFixed(1);
      const text = "Around " + deg(k.lat, "N", "S") + " " + deg(k.lon, "E", "W") + ": " + count(k.nodes, "node", "nodes") +
        (k.cells > 1 ? " in " + k.cells + " nearby cells" : "") + ". " + list(k.models) + ".";
      const h = (5.5 + 1.5 * Math.sqrt(k.nodes)) / u, pad = 9 / u;
      const g = el("g", { class: "s", tabindex: 0, role: "button", "aria-label": text });
      g.append(
        el("rect", { class: "hit", x: k.x - h - pad, y: k.y - h - pad, width: 2 * (h + pad), height: 2 * (h + pad) }),
        el("path", { class: "x", d: `M${k.x - h} ${k.y - h} ${k.x + h} ${k.y + h}M${k.x + h} ${k.y - h} ${k.x - h} ${k.y + h}` }),
      );
      pickable(g, key, text);
      // The label sits to the right, or to the left near the right edge.
      const left = k.x > 300;
      const t = el("text", { x: left ? k.x - h - 5 / u : k.x + h + 5 / u, y: k.y, "font-size": fs, "stroke-width": 4 / u, "text-anchor": left ? "end" : "start", "dominant-baseline": "central" });
      t.textContent = count(k.nodes, "node", "nodes");
      dots.append(g, t);
    }
    if (picked && !dots.querySelector(".on")) { picked = null; note.textContent = summary(); }
  }

  function unlocated() {
    const n = data.unlocated || 0;
    unloc.hidden = !n;
    if (!n) return;
    const x = document.createElement("span");
    x.className = "x"; x.setAttribute("aria-hidden", "true");
    x.textContent = "✕".repeat(Math.min(n, 12));
    unloc.replaceChildren(x, " " + count(n, "node has", "nodes have") + " not declared a location, so " + (n === 1 ? "it is" : "they are") + " not on the map.");
  }

  const emptyText = () => data.updated ? "No model is online right now." : "No recent snapshot.";
  function message(text) {
    const tr = document.createElement("tr"), td = tr.insertCell();
    td.colSpan = 3; td.textContent = text;
    tbody.replaceChildren(tr);
  }

  function table() {
    if (!data.models.length) { message(emptyText()); return; }
    tbody.replaceChildren(...data.models.map(m => {
      const tr = document.createElement("tr"), sealed = SEALED.has(m.id);
      if (sealed) tr.className = "sealed";
      const name = tr.insertCell(); name.textContent = m.id;
      const free = tr.insertCell(); free.className = "n"; free.textContent = m.free + " of " + m.max;
      tr.insertCell().textContent = sealed ? "Sealed to a TEE. No host can read it" : "The host can read it";
      return tr;
    }));
  }

  function freshness() {
    const d = data, t = d.updated ? new Date(d.updated) : null;
    const known = t && !isNaN(t);
    when.textContent = known ? "Updated " + t.toISOString().slice(11, 16) + " UTC" + (isFresh(d) ? "." : ", which is stale.") : "";
  }

  async function load() {
    try {
      const r = await fetch("/network.json", { cache: "no-store" });
      if (!r.ok) throw new Error(r.status);
      const d = await r.json();
      if (!Array.isArray(d.cells) || !Array.isArray(d.models)) throw new Error("bad data");
      data = d;
      freshness();
      if (!picked) note.textContent = summary();
      draw(); unlocated(); table(); offer(d.models);
    } catch (e) {
      if (!data) {
        note.textContent = "Live data is not available right now. Every node still answers GET /network locally.";
        when.textContent = "";
        message("Live data is not available right now.");
        offer([]);
      } else {
        // Keep the map, but the snapshot keeps ageing while reads fail.
        freshness();
        if (!picked) note.textContent = summary();
      }
    }
  }
  load(); setInterval(load, 60000);
  let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(draw, 150); });
})();

// The latest release, from GitHub. On any failure the version stays hidden
// and the links still work, so nothing hard-coded goes stale.
(() => {
  const KEY = "bitllm-releases", TTL = 60 * 60 * 1000;
  function render(releases) {
    const latest = releases.find(r => !r.prerelease && !r.draft && r.tag_name);
    if (!latest) return;
    for (const e of document.querySelectorAll("[data-version-link]")) { e.textContent = latest.tag_name; e.href = latest.html_url; }
    for (const e of document.querySelectorAll("[data-version-row]")) e.hidden = false;
  }
  let cached = null;
  try { cached = JSON.parse(sessionStorage.getItem(KEY)); } catch {}
  if (cached && Date.now() - cached.at < TTL && Array.isArray(cached.releases)) { render(cached.releases); return; }
  fetch("https://api.github.com/repos/bitllm-org/bitllm/releases?per_page=8")
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(releases => {
      if (!Array.isArray(releases)) return;
      const slim = releases.map(({ tag_name, name, html_url, published_at, prerelease, draft }) => ({ tag_name, name, html_url, published_at, prerelease, draft }));
      try { sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), releases: slim })); } catch {}
      render(slim);
    })
    .catch(() => {});
})();
