// The live snapshots come from R2 behind Cloudflare's cache at
// data.bitllm.org, so readers cost no Worker requests. The zone tells browsers
// to keep them for four hours, so "no-cache" makes the browser ask each time.
const snapshot = key => fetch(`https://data.bitllm.org/${key}.json`, { cache: "no-cache" });

// Copy buttons take the text of the command beside them.
document.addEventListener("click", e => {
  const b = e.target.closest(".copy");
  if (!b) return;
  const pre = b.closest(".cmd").querySelector("pre");
  const done = () => { b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; }, 1400); };
  const select = () => { const r = document.createRange(); r.selectNodeContents(pre); getSelection().removeAllRanges(); getSelection().addRange(r); };
  if (navigator.clipboard) navigator.clipboard.writeText(pre.textContent).then(done, select); else select();
});

// A model whose name starts with tee/ is sealed to a TEE: a v0.7.0+ gateway
// sends a request for it only to a server whose TEE it verified, and never in
// the clear. The prefix is SealedPrefix in internal/protocol of
// bitllm-org/bitllm. A node adds it on its own gateway and refuses any
// announce that carries it, so no ordinary model can be announced under such
// a name. The snapshot behind /network.json comes from a node on the latest
// release. In the snapshot the prefix is still only what a server says about
// itself: the node that makes the snapshot checks no TEE. Each client checks
// before every use, and sends nothing to a server that fails. So the page may
// say "sealed", and must not say "verified".
const isSealed = id => id.startsWith("tee/");

// Live map and table. Reads network.json, which the Worker's cron copies to R2.
// The snapshot holds counts per model and per ~156 km cell, no peer ids or
// addresses. Cells close on screen merge into one stitch.
(() => {
  const svg = document.getElementById("map-svg"), dots = document.getElementById("map-dots");
  const threads = document.getElementById("map-threads");
  const note = document.getElementById("map-note"), when = document.getElementById("map-time");
  const tbody = document.getElementById("map-models");
  const NS = "http://www.w3.org/2000/svg";
  let data = null, picked = null, seen = 0;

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
    if (!d.nodes) return isFresh(d) ? "No node is sharing a model right now." : "The last snapshot had no node sharing a model.";
    const text = count(d.nodes, "node is", "nodes are") + " sharing " + count(d.models.length, "model", "models") + ".";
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
      // On a phone two places can be closer than the word is wide.
      t.textContent = u < 1.4 ? k.nodes : count(k.nodes, "node", "nodes");
      dots.append(g, t);
    }
    // Nodes with no declared location are online too. They get a stitch each,
    // in the empty ocean at the lower left, under a label that says why they
    // are there. The row is as wide as the water allows, and shows twelve at most.
    const n = data.unlocated || 0;
    if (n) {
      const text = count(n, "node has", "nodes have") + " not declared a location, so " + (n === 1 ? "it is" : "they are") +
        " shown here and not placed on the map.";
      const h = 4.5 / u, step = 15 / u, x0 = 14, shown = Math.min(n, 12);
      const perRow = Math.max(1, Math.min(shown, Math.floor((84 - x0) / step)));
      const rowsN = Math.ceil(shown / perRow);
      // The label sits near the bottom edge, and the rows stack upwards from it.
      const labelY = 142, y0 = labelY - 11 / u - h - (rowsN - 1) * step;
      let d = "";
      for (let i = 0; i < shown; i++) {
        const x = x0 + h + (i % perRow) * step, y = y0 + Math.floor(i / perRow) * step;
        d += `M${x - h} ${y - h} ${x + h} ${y + h}M${x + h} ${y - h} ${x - h} ${y + h}`;
      }
      const g = el("g", { class: "s", tabindex: 0, role: "button", "aria-label": text });
      g.append(
        el("rect", { class: "hit", x: x0 - 6 / u, y: y0 - h - 6 / u, width: perRow * step + 6 / u, height: rowsN * step + 6 / u }),
        el("path", { class: "x", d }),
      );
      pickable(g, "unlocated", text);
      const t = el("text", { x: x0, y: labelY, "font-size": fs, "stroke-width": 4 / u, "dominant-baseline": "central" });
      t.textContent = n + " with no location";
      dots.append(g, t);
    }
    if (picked && !dots.querySelector(".on")) { picked = null; note.textContent = summary(); }
  }

  const emptyText = () => data.updated ? "No model is online right now." : "No recent snapshot.";
  function message(text) {
    const tr = document.createElement("tr"), td = tr.insertCell();
    td.colSpan = 3; td.textContent = text;
    tbody.replaceChildren(tr);
  }

  // What the publisher saw when it last asked the model something short. Free
  // slots are not shown: each server states its own, and nothing checks them.
  const PROBE_KEPT = 60 * 60 * 1000;
  function answers(p) {
    const at = p ? new Date(p.at).getTime() : NaN;
    if (isNaN(at) || Date.now() - at > PROBE_KEPT) return ["not tested", "dim"];
    if (p.state === "ok" && Number.isFinite(p.ms)) return [(p.ms < 1000 ? "under 1" : (p.ms / 1000).toFixed(p.ms < 9950 ? 1 : 0)) + " s", ""];
    if (p.state === "busy") return ["busy", "dim"];
    return ["no answer", "dim"];
  }

  // Families of open models, matched at the start of a word in the name. A
  // server picks its own names and nothing proves them, so this only sorts out
  // names that cannot be an open model (claude-...) or say nothing. Add new
  // families here; until then their models are in the folded part.
  const OPEN = /(^|[^a-z])(deepseek|qwen|qwq|glm|kimi|minimax|llama|mistral|mixtral|ministral|magistral|devstral|codestral|gemma|gpt-oss|phi-?\d|nemotron|hermes|step-?\d|hunyuan|hy\d|ernie|olmo|granite|command-[ar]|seed-oss|ling-|ring-|inkling|mimo|exaone|falcon|smollm|yi-|internlm|internvl|starcoder|dolphin|lfm)/i;

  // Models a reader can use now come first: answered, busy, not tested, no
  // answer. Then more nodes, then the faster answer, then the name. Everything
  // shown as "under 1 s" counts as equally fast, so rows do not swap on jitter.
  const TIER = { ok: 0, busy: 1, failed: 3 };
  function order(models) {
    const key = m => {
      const at = m.probe ? new Date(m.probe.at).getTime() : NaN;
      const state = isNaN(at) || Date.now() - at > PROBE_KEPT ? "" : m.probe.state;
      const tier = !state ? 2 : state === "ok" && !Number.isFinite(m.probe.ms) ? 3 : TIER[state] ?? 3;
      return { m, tier, ms: tier === 0 ? Math.max(m.probe.ms, 1000) : 0, fold: tier > 1 || !OPEN.test(m.id) };
    };
    return models.map(key).sort((a, b) => a.fold - b.fold || a.tier - b.tier || b.m.nodes - a.m.nodes || a.ms - b.ms || a.m.id.localeCompare(b.m.id));
  }

  const more = document.getElementById("models-more"), why = document.getElementById("models-why");
  let open = false;
  more.addEventListener("click", () => { open = !open; table(); });

  function row(m) {
    const tr = document.createElement("tr");
    const name = tr.insertCell(); name.textContent = m.id;
    // Only the exception is marked. What sealing covers is on the docs page.
    if (isSealed(m.id)) {
      const a = document.createElement("a");
      a.className = "sealed"; a.href = "/docs/#privacy"; a.textContent = "sealed";
      name.append(" ", a);
    }
    const nodes = tr.insertCell(); nodes.className = "n"; nodes.textContent = m.nodes;
    const [text, dim] = answers(m.probe), time = tr.insertCell();
    time.className = ("n " + dim).trim(); time.textContent = text;
    return tr;
  }

  function table() {
    const rows = order(data.models), folded = rows.filter(r => r.fold).length;
    // With nothing above the fold, an empty table would hide the only models there are.
    const foldable = folded > 0 && folded < rows.length;
    more.hidden = !foldable; why.hidden = !foldable || !open;
    more.setAttribute("aria-expanded", String(open));
    more.textContent = open ? "Show fewer" : "Show " + folded + " more";
    if (!rows.length) { message(emptyText()); return; }
    tbody.replaceChildren(...rows.filter(r => open || !foldable || !r.fold).map(r => row(r.m)));
  }

  function freshness() {
    const d = data, t = d.updated ? new Date(d.updated) : null;
    const known = t && !isNaN(t);
    when.textContent = known ? "Updated " + t.toISOString().slice(11, 16) + " UTC" + (isFresh(d) ? "." : ", which is stale.") : "";
  }

  async function load() {
    try {
      const r = await snapshot("network");
      if (!r.ok) throw new Error(r.status);
      const d = await r.json();
      if (!Array.isArray(d.cells) || !Array.isArray(d.models)) throw new Error("bad data");
      data = d; seen = Date.now();
      freshness();
      if (!picked) note.textContent = summary();
      draw(); table();
    } catch (e) {
      if (!data) {
        note.textContent = "Live data is not available right now. Every node still answers GET /network locally.";
        when.textContent = "";
        message("Live data is not available right now.");
      } else {
        // Keep the map, but the snapshot keeps ageing while reads fail.
        freshness();
        if (!picked) note.textContent = summary();
      }
    }
  }
  // A new snapshot lands about every four minutes, and every read is a
  // Worker request, which the free plan caps per day: read no more often
  // than that, and not at all while the tab is hidden.
  load();
  setInterval(() => { if (document.visibilityState === "visible") load(); }, 4 * 60000);
  addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && data && Date.now() - seen > 4 * 60000) load(); });
  let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(draw, 150); });
})();

// The ranking. /ranking.json is a list of sharers by credits earned, with a
// display name only for those who linked a wallet, and no node ids or
// addresses. Until a node publishes it the list is empty and the section
// stays hidden.
(() => {
  const section = document.getElementById("ranking"), rows = document.getElementById("rank-rows");
  const when = document.getElementById("rank-time");
  const MAX_ROWS = 10, MAX_NAME = 60;
  const compact = n => n >= 1e9 ? (n / 1e9).toFixed(2) + " B" : n >= 1e6 ? (n / 1e6).toFixed(1) + " M" : Math.round(n).toLocaleString("en-US");
  async function load() {
    try {
      const r = await snapshot("ranking");
      if (!r.ok) throw new Error(r.status);
      const d = await r.json();
      // Verified rows rank by score (weighted hours a server answered our test
      // requests); older rows only had credits.
      const key = x => Number.isFinite(x.score) ? x.score : x.credits;
      const list = (Array.isArray(d.rows) ? d.rows : []).filter(x => x && Number.isFinite(key(x)) && key(x) > 0)
        .sort((a, b) => key(b) - key(a)).slice(0, MAX_ROWS);
      if (!list.length) { section.hidden = true; return; }
      rows.replaceChildren(...list.map((x, i) => {
        const tr = document.createElement("tr");
        tr.insertCell().textContent = i + 1;
        const who = tr.insertCell(), name = typeof x.name === "string" ? x.name.trim().slice(0, MAX_NAME) : "";
        const many = Number.isFinite(x.nodes) && x.nodes > 1 ? " (" + x.nodes + " nodes)" : "";
        who.textContent = (name || "Unnamed node") + many;
        if (Array.isArray(x.models)) who.title = x.models.join(", ");
        if (!name) who.className = "anon";
        const h = tr.insertCell(); h.className = "n";
        h.textContent = Number.isFinite(x.score) ? x.score.toFixed(1) : "";
        const c = tr.insertCell(); c.className = "n"; c.textContent = Number.isFinite(x.credits) && x.credits > 0 ? compact(x.credits) : "";
        return tr;
      }));
      const t = d.updated ? new Date(d.updated) : null;
      when.textContent = t && !isNaN(t) ? "Updated " + t.toISOString().slice(0, 16).replace("T", " ") + " UTC." : "";
      section.hidden = false;
    } catch (e) {
      // Keep what is on the page; an empty section stays hidden.
    }
  }
  load(); setInterval(load, 10 * 60000);
})();

// The latest release, from GitHub. On any failure the version stays hidden
// and the links still work, so nothing hard-coded goes stale.
(() => {
  const KEY = "bitllm-releases", TTL = 60 * 60 * 1000;
  function render(releases) {
    const latest = releases.find(r => !r.prerelease && !r.draft && r.tag_name);
    if (!latest) return;
    for (const e of document.querySelectorAll("[data-version]")) e.textContent = latest.tag_name;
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

// A link to #use or #share opens the folded manual steps.
(() => {
  const open = () => {
    const t = location.hash && document.getElementById(location.hash.slice(1));
    const d = t && t.closest("details");
    if (d) { d.open = true; t.scrollIntoView(); }
  };
  addEventListener("hashchange", open);
  open();
})();
