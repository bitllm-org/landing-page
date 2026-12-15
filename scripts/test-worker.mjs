// Tests for src/: node scripts/test-worker.mjs
import assert from "node:assert/strict";
import worker from "../src/index.js";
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
assert.equal(puts, 2); // network and the empty ranking
await tick();
assert.equal(puts, 2, "an unchanged snapshot was written again");
const first = kv.network;
kv.network = snap(T2, { id: "a" });
got = await tick();
assert.deepEqual([got.updated, got.models[0].probe], [T2, p(T1)]);
kv.network = first;
assert.equal((await tick()).updated, T2);
// The newcomer check starts once an hour.
asked.length = 0;
for (let m = 0; m < 60; m++) await tick(m);
assert.equal(asked.filter((w) => w === "newcomer-check.yml").length, 1);
process.stdout.write("worker: ok\n");
