// modelsText is https://bitllm.org/models.txt: which models answer now, for a
// person or an agent with no browser. It has one rule for every model, from the
// tests the maintainers' prober makes (`ranking`), over the models that are
// online (`network`). Names come from strangers, so only plain ones are shown.
const KEPT = 60 * 60 * 1000; // older tests say nothing about now
const STEADY = 0.75; // the share of the last two hours' tests that makes a model dependable, as on the page
const SMALL_B = 14; // under this many billion parameters by its name: listed after the others
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+=-]{0,127}$/;

const share = (way) => (Number.isFinite(way?.recent) ? way.recent : Number.isFinite(way?.rate) ? way.rate : way?.up ? 1 : 0);
const steady = (way) => Boolean(way?.up) && share(way) >= STEADY;

function small(id) {
  const x = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)([bm])(?![a-z0-9])/i.exec(id);
  return Boolean(x) && parseFloat(x[1]) / (x[2].toLowerCase() === "m" ? 1000 : 1) < SMALL_B;
}

export function modelsText(network, ranking, now = Date.now()) {
  const net = JSON.parse(network), rank = JSON.parse(ranking);
  const tests = now - Date.parse(rank.updated) < KEPT && rank.models ? rank.models : {};
  const tested = Object.keys(tests).length > 0;
  const groups = { free: [], some: [], earlier: [], paid: [], down: [], unknown: [] };
  for (const { id } of net.models ?? []) {
    if (typeof id !== "string" || !NAME.test(id)) continue;
    const h = Object.hasOwn(tests, id) ? tests[id] : null;
    const free = h && (h.free || h.paid ? h.free : h.price ? null : h);
    const paid = h && (h.paid ?? (h.price && !h.free ? h : null));
    const group = !h ? "unknown" : steady(free) ? "free" : free && (free.up || share(free) > 0) ? "some" : free?.rate > 0 ? "earlier" : paid && (paid.up || share(paid) > 0) ? "paid" : "down";
    groups[group].push({ id, h, free, small: small(id) });
  }
  const line = ({ id, h, free }, group) => {
    const facts = [];
    if (group === "free" || group === "some") {
      if (Number.isFinite(free.ms)) facts.push(`${(free.ms / 1000).toFixed(1)} s for a short answer`);
      // With both ways in, the speed can be that of the paid server.
      if (Number.isFinite(h.tps) && !h.paid) facts.push(`${Math.round(h.tps)} tok/s`);
      if (group === "some") facts.push(`answered ${Math.round(share(free) * 100)}% of recent tests`);
    }
    const p = h?.price;
    if (p && Number.isFinite(p.in) && Number.isFinite(p.out)) facts.push(`${group === "paid" ? "" : "also sold: "}$${p.in} in / $${p.out} out per million tokens`);
    return `  ${id}${facts.length ? `\n      ${facts.join(", ")}` : ""}`;
  };
  const section = (group, title, none) => {
    const rows = groups[group].sort((a, b) => a.small - b.small || (a.free?.ms ?? Infinity) - (b.free?.ms ?? Infinity) || (a.id < b.id ? -1 : 1));
    if (!rows.length) return none ? `${title}\n  ${none}\n` : "";
    return `${title}\n${rows.map((r) => line(r, group)).join("\n")}\n`;
  };
  return [
    "# BitLLM: which models answer now\n",
    `Tests by a node of the maintainers that pays nothing and is no member. A brand-new node can get less.\nOnline list: ${stamp(net.updated)}. Tests: ${stamp(rank.updated)}, every 10 minutes.\n` +
      "Your node may see it differently: check with `bitllm models --test NAME`.\nNames are chosen by the hosts. Nothing here proves which model is behind a name.\n" +
      "A name that starts with tee/ is encrypted: asked through your own node, its host cannot read your messages. The host of any other model can read them, and may pass them on.\n",
    section("free", "Free, answers now (each server has its own daily limit):",
      !tested ? "No recent test results. Run `bitllm models --test`, which asks every model from your machine." :
      "None right now, but look at the next groups. Daily free limits reset at 00:00 UTC. Other ways: https://bitllm.org/free/ and https://api.bitllm.org"),
    section("some", "Free, answers some of the time:"),
    section("earlier", "Free earlier today, not now (often the daily limit, which resets at 00:00 UTC):"),
    section("paid", "Not free, sold at https://api.bitllm.org:"),
    section("down", "Online, but did not answer recent tests:"),
    section("unknown", "Online, no recent test:"),
  ].filter(Boolean).join("\n");
}

function stamp(t) {
  const d = new Date(t ?? NaN);
  return Number.isNaN(d.getTime()) ? "unknown" : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
