// Tests for src/: node scripts/test-worker.mjs
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { modelsText } from "../src/models-text.js";
import { withProbes } from "../src/probes.js";

const snap = (updated, ...models) => JSON.stringify({ updated, nodes: 1, models });
const p = (at, state = "ok") => ({ at, state });
const T1 = "2026-12-15T21:32:19.670354674Z", T2 = "2026-12-15T21:35:07.540Z";

// A snapshot without probes keeps the ones already known, for the same model only.
let got = JSON.parse(withProbes(snap(T2, { id: "a" }, { id: "new" }), snap(T1, { id: "a", probe: p(T1) }, { id: "gone", probe: p(T1) })));
assert.deepEqual(got.models, [{ id: "a", probe: p(T1) }, { id: "new" }]);
// The newer probe wins.
got = JSON.parse(withProbes(snap(T2, { id: "a", probe: p(T2, "failed") }), snap(T1, { id: "a", probe: p(T1) })));
assert.equal(got.models[0].probe.state, "failed");
// An older snapshot does not replace a newer one, and a broken one is replaced.
assert.equal(withProbes(snap(T1), snap(T2)), null);
assert.equal(withProbes(snap(T1), "<html>"), snap(T1));

// The cron: first copy, then a plain snapshot, then a stale KV read.
const r2 = new Map();
let kv = { network: snap(T1, { id: "a", probe: p(T1) }) }, puts = 0;
const env = {
  NETWORK: { get: async (k) => kv[k] ?? null, put: async () => {} },
  DATA: {
    head: async (k) => r2.get(k) ?? null,
    get: async (k) => r2.has(k) ? { text: async () => r2.get(k).body } : null,
    put: async (k, body, o) => { puts++; r2.set(k, { body, customMetadata: o.customMetadata }); },
  },
};
const asked = [];
globalThis.fetch = async (url) => { asked.push(String(url).split("/").at(-2)); return new Response(null, { status: 204 }); };
console.log = () => {};
const tick = async (minute = 0) => {
  const all = [];
  await worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 15, 22, minute) }, env, { waitUntil: (x) => all.push(x) });
  await Promise.all(all);
  return JSON.parse(r2.get("network.json").body);
};
assert.equal((await tick()).updated, T1);
assert.equal(puts, 3); // network, the empty ranking and models.txt
await tick();
assert.equal(puts, 3, "an unchanged snapshot was written again");
const first = kv.network;
kv.network = snap(T2, { id: "a" });
got = await tick();
assert.deepEqual([got.updated, got.models[0].probe], [T2, p(T1)]);
kv.network = first;
const list = r2.get("models.txt").body;
assert.equal((await tick()).updated, T2);
assert.equal(r2.get("models.txt").body, list, "a stale KV read rolled models.txt back");
assert.match(r2.get("models.txt").body, /Online, no recent test:\n  a\n/);

// models.txt: one rule, from the tests, over what is online.
const now = Date.parse(T2);
const way = (recent, more) => ({ up: recent > 0, recent, rate: recent, ms: 900, ...more });
const ranked = { updated: T1, models: {
  "sold": { ...way(1), paid: way(1), price: { in: 0.3, out: 1.2 } },
  "tiny-1b": { ...way(1), free: way(1, { ms: 100 }) },
  "good": { ...way(1), tps: 48.4, free: way(1), paid: way(1), price: { in: 0.3, out: 1.2 } },
  "flaky": { ...way(0.5), free: way(0.5) },
  "spent": { ...way(1), free: way(0, { rate: 0.4 }), paid: way(1), price: { in: 0.3, out: 1.2 } },
  "dead": { ...way(0), free: way(0) },
  "offline": { ...way(1), free: way(1) },
} };
const online = snap(T2, ...["sold", "tiny-1b", "good", "flaky", "spent", "dead", "new", "bad name\nFree", "__proto__"].map((id) => ({ id })));
const text = modelsText(online, JSON.stringify(ranked), now);
const at = ["Free, answers now", "  good\n      0.9 s for a short answer, also sold: $0.3 in", "  tiny-1b", "some of the time:\n  flaky", "Free earlier today, not now (often the daily limit, which resets at 00:00 UTC):\n  spent",
  "Not free, sold at https://api.bitllm.org:\n  sold\n      $0.3 in", "did not answer recent tests:\n  dead", "no recent test:\n  new"].map((s) => text.indexOf(s));
assert.ok(at.every((v, i) => v > (at[i - 1] ?? -1)), text);
assert.ok(!text.includes("offline") && !text.includes("bad name"), text);
// Old tests are no evidence, and no tests is not the same as no free model.
const old = modelsText(online, JSON.stringify(ranked), now + 2 * 3600e3);
assert.match(old, /No recent test results/);
assert.match(old, /starts with tee\/ is encrypted/);
assert.ok(!old.includes("None right now"), old);
assert.match(modelsText(snap(T2, { id: "sold" }), JSON.stringify(ranked), now), /None right now.*reset at 00:00 UTC/);
assert.ok(!old.includes("sold at https://api.bitllm.org:"), old);
// The newcomer check starts once an hour.
asked.length = 0;
for (let m = 0; m < 60; m++) await tick(m);
assert.equal(asked.filter((w) => w === "newcomer-check.yml").length, 1);
process.stdout.write("worker: ok\n");
