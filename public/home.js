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
// say "encrypted", and must not say "verified", nor "private": the names of
// tools and their definitions stay readable.
const isSealed = id => id.startsWith("tee/");

// Live map and table. Reads network.json, which the Worker's cron copies to R2.
// The snapshot holds counts per model and per ~156 km cell, no peer ids or
// addresses. Cells close on screen merge into one stitch.
(() => {
  const map = document.getElementById("map");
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
    if (!data) return;
    // The map appears once enough nodes have declared a location to show a network.
    const located = data.cells.reduce((n, c) => n + (c.nodes || 0), 0);
    map.hidden = located < 10;
    dots.replaceChildren(); threads.replaceChildren();
    if (map.hidden) return;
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
    td.colSpan = 4; td.textContent = text;
    tbody.replaceChildren(tr);
  }

  // What the publisher saw when it last asked the model something short. Free
  // slots are not shown: each server states its own, and nothing checks them.
  const PROBE_KEPT = 60 * 60 * 1000;
  const seconds = ms => (ms < 1000 ? "under 1" : (ms / 1000).toFixed(ms < 9950 ? 1 : 0)) + " s";

  // Families of open models, matched at the start of a word in the name. A
  // server picks its own names and nothing proves them, so this only sorts out
  // names that cannot be an open model (claude-...) or say nothing. Add new
  // families here; until then their models are in the folded part.
  const OPEN = /(^|[^a-z])(deepseek|qwen|qwq|glm|kimi|minimax|llama|mistral|mixtral|ministral|magistral|devstral|codestral|gemma|gpt-oss|phi-?\d|nemotron|hermes|step-?\d|hunyuan|hy\d|ernie|olmo|granite|command-[ar]|seed-oss|ling-|ring-|inkling|mimo|exaone|falcon|smollm|yi-|internlm|internvl|starcoder|dolphin|lfm)/i;

  // How often each model answered our prober in the last day, from the
  // leaderboard's snapshot. One good answer says little: some models answer one
  // time in two. Without this, or when it is old, the last answer decides.
  const MIN_TESTS = 6, MIN_RATE = .5;
  // Above the fold only what a reader can count on now: enough tests, at least
  // three in four answered over the last two hours, and at least half over the
  // day. The two hours weigh more, so a model that had a bad morning but
  // answers now is shown, and one that went down an hour ago is not.
  const SHOW_RECENT = .75;
  // Total parameters in billions when the name says them, as in qwen2.5:0.5b,
  // llama-3.2-3b or qwen4-35b-a3b (the a3b is the active part, not the size).
  // Models this small answer fast and always, so they would lead the list, but
  // they are not what anyone comes to the network for: they go to the folded part.
  const SMALL_B = 14;
  // Millions count too, as in SmolLM2-135M: 0.135B.
  const size = id => { const x = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)([bm])(?![a-z0-9])/i.exec(id); return x ? parseFloat(x[1]) / (x[2].toLowerCase() === "m" ? 1000 : 1) : null; };
  let rel = {};
  async function reliability() {
    try {
      const r = await snapshot("ranking"), d = await r.json();
      rel = d.models && Date.now() - new Date(d.updated) < PROBE_KEPT ? d.models : {};
    } catch { rel = {}; }
  }

  // The success rate we can be fairly sure of (Wilson lower bound, 95%), so that
  // 8 of 8 in the first hour does not rank above 97 of 100 over a day.
  function sure(rate, n) {
    const z = 1.96, z2 = z * z;
    return (rate + z2 / (2 * n) - z * Math.sqrt(rate * (1 - rate) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  }

  // Models that answer for free now come first, then those that answer paid
  // requests, then busy ones. Then the more
  // reliable, then more nodes, then the faster, then the name. Times shown as
  // "under 1 s" count as equally fast, so rows do not swap on jitter.
  const TIER = { ok: 0, busy: 1, closed: 2, failed: 3 };
  function order(models) {
    const key = m => {
      const h = Object.hasOwn(rel, m.id) ? rel[m.id] : null;
      const rate = h && h.tests >= MIN_TESTS && Number.isFinite(h.rate) ? h.rate : null;
      const at = m.probe ? new Date(m.probe.at).getTime() : NaN;
      const state = isNaN(at) || Date.now() - at > PROBE_KEPT ? "" : m.probe.state;
      // Two probes look at each model. One of them getting an answer is enough.
      const up = h && h.up && Number.isFinite(h.ms);
      const tier = up ? 0 : !state ? 2 : state === "ok" && !Number.isFinite(m.probe.ms) ? 3 : TIER[state] ?? 3;
      const ms = tier === 0 ? (h && Number.isFinite(h.ms) ? h.ms : m.probe.ms) : 0;
      const by = h && Array.isArray(h.by) ? h.by.filter(n => typeof n === "string") : [];
      // Prefer the server's exact 2 hour share; older snapshots only have
      // hourly buckets, so use the last two of those until the next publish.
      const tail = h && Array.isArray(h.day) ? h.day.slice(-2).filter(Number.isFinite) : [];
      const recent = h && Number.isFinite(h.recent) ? h.recent : tail.length ? tail.reduce((a, b) => a + b, 0) / tail.length : null;
      const b = size(m.id), small = b !== null && b < SMALL_B;
      const fold = tier > 1 || small || !OPEN.test(m.id) || rate === null || rate < MIN_RATE ||
        (recent !== null ? recent < SHOW_RECENT : rate < SHOW_RECENT);
      const free = ways(m, h, tier).free === "ok";
      return { m, h, free, rate, recent, sure: rate === null ? -1 : sure(rate, h.tests), tier, ms, by, small, fold };
    };
    // In the folded part the small models come last, after the large ones that are only flaky.
    return models.map(key).sort((a, b) => a.fold - b.fold || a.small - b.small || b.free - a.free || a.tier - b.tier || b.sure - a.sure ||
      b.m.nodes - a.m.nodes || Math.max(a.ms, 1000) - Math.max(b.ms, 1000) || a.m.id.localeCompare(b.m.id));
  }

  const more = document.getElementById("models-more"), why = document.getElementById("models-why");
  let open = false;
  more.addEventListener("click", () => { open = !open; table(); });

  // One bar per hour of the last day, oldest first: full, part or no answers,
  // and a dot for an hour with no test. It tells "was down once" from "flaky".
  function strip(day) {
    const s = document.createElement("span"), known = day.filter(Number.isFinite);
    s.className = "day"; s.setAttribute("role", "img");
    const n = known.filter(v => v >= .995).length;
    s.title = "Answered every test in " + n + " of the last " + count(known.length, "hour", "hours") + " tested";
    s.setAttribute("aria-label", s.title);
    s.append(...day.map(v => {
      const i = document.createElement("i");
      i.className = !Number.isFinite(v) ? "" : v >= .995 ? "all" : v >= .5 ? "most" : v > 0 ? "few" : "none";
      return i;
    }));
    return s;
  }

  // USD per million tokens, input / output, as "$0.005 / $0.25".
  const usd = n => "$" + String(+n.toPrecision(2));
  const price = p => p && Number.isFinite(p.in) && Number.isFinite(p.out) ? usd(p.in) + " / " + usd(p.out) : "";

  // The state of one way in to a model: answering now and in at least three of
  // four recent tests, answering but flaky, or not answering.
  const STATE = { ok: "Answers now", some: "Some tests fail", down: "Not answering now" };
  function state(st) {
    if (!st) return null;
    const share = Number.isFinite(st.recent) ? st.recent : Number.isFinite(st.rate) ? st.rate : null;
    return st.up ? (share === null || share >= SHOW_RECENT ? "ok" : "some") : share > 0 ? "some" : "down";
  }
  // From the leaderboard's free and paid tests. A snapshot from before they were
  // split has one set for both: it is the pool's when the model has a price.
  // With no leaderboard, the map's own probe tells about the free way only.
  function ways(m, h, tier) {
    if (h && (h.free || h.paid)) return { free: state(h.free), paid: state(h.paid) };
    const one = h ? state(h) : tier === 0 || (m.probe && m.probe.state === "ok") ? "ok" : tier === 1 ? "some" : tier === 3 ? "down" : null;
    return h && h.price ? { free: null, paid: one } : { free: one, paid: null };
  }
  // A dot and a word: filled green when it answers now, half green when it is
  // flaky, a red ring when it is down. A dash when the model has no such way in.
  function way(td, st, text, cls, title) {
    td.className = "way " + cls;
    if (!text || !st) {
      td.classList.add("none");
      td.textContent = "\u2014";
      td.title = cls === "free" ? "Not free on the network" : "Not sold through the pool";
      return;
    }
    const dot = document.createElement("i");
    dot.className = "dot " + st;
    const t = document.createElement(cls === "paid" ? "a" : "span");
    t.textContent = text;
    if (cls === "paid") t.href = "https://api.bitllm.org/";
    td.title = STATE[st] + (title ? ". " + title : cls === "free" ? ". Free from the network, within each server's own limits" : "");
    td.classList.add(st);
    td.append(dot, t);
  }

  function row({ m, h, tier, by }) {
    const tr = document.createElement("tr");
    const name = tr.insertCell(); name.textContent = m.id;
    // Only the exception is marked. What sealing covers is on the docs page.
    if (isSealed(m.id)) {
      const a = document.createElement("a");
      a.className = "sealed"; a.href = "/docs/#privacy"; a.textContent = "encrypted";
      a.title = "Whoever runs the node cannot read your messages, the answers or what tool calls contain. Tool names and definitions, response_format, stop strings and settings stay readable. This holds from your own node: through api.bitllm.org the pool can read them.";
      name.append(" ", a);
    }
    const sub = document.createElement("span");
    sub.className = "sub";
    if (h && Array.isArray(h.day) && h.day.length === 24) sub.append(strip(h.day));
    const servers = h && Array.isArray(h.servers) ? h.servers.filter(x => x && typeof x.name === "string") : [];
    if (by.length && servers.length < 2) {
      const who = document.createElement("span");
      who.className = "by"; who.textContent = "by " + by.join(", ");
      sub.append(who);
    }
    if (sub.firstChild) name.append(sub);
    // Several sharers of one model: one line each, so they compare on the same model.
    for (const x of servers) {
      const line = document.createElement("span");
      line.className = "srv";
      const bits = [x.name.slice(0, 40), Number.isFinite(x.rate) ? Math.round(x.rate * 100) + "% answered" : ""];
      if (Number.isFinite(x.tps)) bits.push(Math.round(x.tps) + " tok/s");
      if (Number.isFinite(x.ms)) bits.push(seconds(x.ms));
      if (price(x.price)) bits.push(price(x.price));
      line.textContent = bits.filter(Boolean).join(" \u00b7 ");
      name.append(line);
    }
    const cell = (text, cls) => { const c = tr.insertCell(); c.className = ("n " + cls).trim(); c.textContent = text; return c; };
    // Two ways in, each with its own state: free from the network, paid through the pool.
    const { free, paid } = ways(m, h, tier);
    const p = h && price(h.price);
    way(tr.insertCell(), free, "Free", "free", null);
    way(tr.insertCell(), p ? paid : null, p, "paid", p && ("USD per million tokens, input / output, at api.bitllm.org" + (servers.length > 1 ? ", the lowest of its sharers" : "")));
    cell(h && Number.isFinite(h.tps) ? String(Math.round(h.tps)) : "", "tps");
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
    tbody.replaceChildren(...rows.filter(r => open || !foldable || !r.fold).map(row));
  }

  function freshness() {
    const d = data, t = d.updated ? new Date(d.updated) : null;
    const known = t && !isNaN(t);
    when.textContent = known ? "Updated " + t.toISOString().slice(11, 16) + " UTC" + (isFresh(d) ? "." : ", which is stale.") : "";
  }

  async function load() {
    try {
      const [r] = await Promise.all([snapshot("network"), reliability()]);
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

// The leaderboard. /ranking.json has one list of sharers per period, with a
// name for those who chose one, a short handle for nodes with no wallet, and
// no node ids or addresses. Until it is published the section stays hidden. The rank is the
// place by tokens served, whatever column the list is sorted by.
(() => {
  const $ = id => document.getElementById(id);
  const section = $("leaderboard"), rows = $("lb-rows"), when = $("lb-time"), period = $("lb-period"), more = $("lb-more");
  const heads = [...section.querySelectorAll("th[data-sort]")];
  const MAX_NAME = 40, MAX_MODELS = 2;
  // Sharers under this many tokens in the period are folded: a few thousand
  // tokens say nothing yet. If nobody reaches it, the top few show.
  const MIN_TOKENS = 10e6, FALLBACK = 5;
  const LABEL = { 1: "24H", 7: "7D", 30: "30D" };
  const compact = n => n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(0) + "K" : String(Math.round(n));
  const num = v => Number.isFinite(v) ? v : 0;
  let data = null, days = null, sort = "tokens", down = true, open = false;

  function row(x) {
    const tr = document.createElement("tr");
    tr.insertCell().textContent = x.rank;
    const who = tr.insertCell(), name = document.createElement("span"), sub = document.createElement("span");
    const models = Array.isArray(x.models) ? x.models.filter(m => typeof m === "string") : [];
    const linked = x.linked === true && typeof x.name === "string" && x.name.trim();
    name.className = linked ? "who" : "who anon";
    // With no name: the prefix of the model names, if there is one. Anyone can
    // choose any name, so a node with no wallet also shows a short handle, which
    // stays the same but does not lead to the node id.
    const text = v => typeof v === "string" ? v.slice(0, MAX_NAME) : "";
    name.textContent = linked ? x.name.trim().slice(0, MAX_NAME) : text(x.alias) || text(x.id) || "Unnamed";
    if (x.id && name.textContent !== x.id) {
      const id = document.createElement("span");
      id.className = "id"; id.textContent = text(x.id);
      name.append(" ", id);
    }
    sub.className = "what"; sub.title = models.join(", ");
    sub.textContent = models.slice(0, MAX_MODELS).join(", ") + (models.length > MAX_MODELS ? " +" + (models.length - MAX_MODELS) + " more" : "");
    who.append(name, sub);
    const tokens = tr.insertCell();
    tokens.className = "n"; tokens.textContent = compact(num(x.tokens));
    return tr;
  }

  function draw() {
    const all = (data.periods && data.periods[days]) || data.rows;
    const list = (Array.isArray(all) ? all : []).filter(x => x && num(x.tokens) > 0)
      .sort((a, b) => b.tokens - a.tokens).map((x, i) => ({ ...x, rank: i + 1 }));
    const val = x => Number.isFinite(x[sort]) ? x[sort] : (down ? -1 : Infinity);
    list.sort((a, b) => (down ? 1 : -1) * (val(b) - val(a)) || a.rank - b.rank);
    for (const h of heads) {
      if (h.dataset.sort === sort) h.setAttribute("aria-sort", down ? "descending" : "ascending"); else h.removeAttribute("aria-sort");
    }
    const big = list.filter(x => num(x.tokens) >= MIN_TOKENS).length;
    const shown = big || Math.min(list.length, FALLBACK);
    more.hidden = list.length <= shown;
    more.setAttribute("aria-expanded", String(open));
    more.textContent = open ? "Show fewer" : "Show " + (list.length - shown) + " more";
    rows.replaceChildren(...(open ? list : list.slice(0, shown)).map(row));
    section.hidden = !list.length && period.hidden;
  }

  for (const h of heads) h.firstElementChild.addEventListener("click", () => {
    down = h.dataset.sort === sort ? !down : true;
    sort = h.dataset.sort;
    draw();
  });
  more.addEventListener("click", () => { open = !open; draw(); });
  period.addEventListener("change", () => { days = period.value; draw(); });

  async function load() {
    try {
      const r = await snapshot("ranking");
      if (!r.ok) throw new Error(r.status);
      data = await r.json();
      const periods = Object.keys(data.periods || {});
      if (!periods.includes(days)) days = String(data.days);
      period.hidden = periods.length < 2;
      period.replaceChildren(...periods.map(d => new Option(LABEL[d] || d + "D", d, false, d === days)));
      const t = data.updated ? new Date(data.updated) : null;
      const age = t && !isNaN(t) ? Math.max(0, Math.round((Date.now() - t) / 60000)) : null;
      when.textContent = (period.hidden ? "Last " + num(data.days) + " days. " : "") +
        (t && !isNaN(t) ? "Updated " + t.toISOString().slice(0, 16).replace("T", " ") + " UTC (" +
          (age < 1 ? "just now" : age + " min ago") + ")." : "");
      draw();
    } catch (e) {
      // Keep what is on the page; an empty section stays hidden.
    }
  }
  // The snapshot lands every 10 minutes; polling every 2 minutes keeps a tab
  // that stays open from showing a snapshot that is up to 20 minutes old.
  load();
  setInterval(() => { if (document.visibilityState === "visible") load(); }, 2 * 60000);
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
