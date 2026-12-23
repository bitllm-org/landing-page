// A request that matches a file in public/ or a line in public/_redirects never
// reaches this code: the assets layer answers it, so the headers on those files
// live in public/_headers. What is left here is the cron, which keeps the live
// snapshots in R2 fresh, and the 404 for anything no file matches.
import { modelsText } from "./models-text.js";
import { withProbes } from "./probes.js";

const REPO = "bitllm-org/bitllm";
const WORKFLOW = "network-map.yml";
// Once an hour, at this minute: joins from outside with a new identity, and
// opens an issue when newcomers cannot use the network.
const CHECK = "newcomer-check.yml";
const CHECK_MINUTE = 17;
// A published run takes about a minute. At one cron tick a minute and this
// threshold, a new snapshot lands about every four minutes, which is one KV
// write per cycle and about 360 a day, staying under the 50% alert threshold
// (500) of the 1,000-write free tier.
const STALE_MS = 3 * 60 * 1000;
// A workflow dispatch takes up to a minute to publish, so without this the
// next two ticks would queue runs for a snapshot that is already on its way.
// The cache is per data centre, so it is a hint; a duplicate would only cost
// one extra KV write, and the workflow serialises itself anyway.
const LOCK = "https://bitllm.org/__dispatch-lock";
// The ranking: sharers by tokens served. Whoever writes the `ranking` key
// publishes { updated, rows: [{ name, tokens, jobs }] }, with a name only for
// a sharer that chose one, and no node ids or addresses. Until
// something writes it, this is what the page gets, and it hides the section.
const NO_RANKING = JSON.stringify({ updated: null, rows: [] });

export default {
  async fetch(request, env, ctx) {
    return env.ASSETS.fetch(request);
  },

  // The map is published by the `network-map` workflow in the node repo. A
  // young repository's GitHub cron can sit idle for a long time, so this cron
  // is the dependable trigger: it asks for a run whenever the KV snapshot has
  // gone stale. A duplicate run is harmless, the workflow serialises itself.
  async scheduled(controller, env, ctx) {
    const outcome = await dispatchIfStale(env);
    console.log("map cron:", outcome);
    if (new Date(controller.scheduledTime).getUTCMinutes() === CHECK_MINUTE) {
      ctx.waitUntil(dispatch(env, CHECK));
    }
    // The page reads the snapshots from R2 at https://data.bitllm.org, where
    // Cloudflare's cache answers them: no Worker request per reader, so a
    // traffic spike cannot use up the Worker's daily requests and blank the
    // map. Copy each KV key there when it changed.
    if (env.DATA) ctx.waitUntil(mirrorAll(env));
    // The snapshot itself shows whether the loop works. Only write the probe
    // key when dispatch fails, avoiding 96 extra KV writes/day on healthy ticks.
    if (outcome.startsWith("failed ")) {
      ctx.waitUntil(
        env.NETWORK.put("cron", JSON.stringify({ at: new Date().toISOString(), outcome })),
      );
    }
  },
};

async function takeLock() {
  try {
    const cache = caches.default;
    if (await cache.match(LOCK)) return false;
    await cache.put(LOCK, new Response("1", { headers: { "cache-control": "max-age=150" } }));
    return true;
  } catch {
    return true;
  }
}

// Returns what it did, for the log and the probe the cron writes to KV.
async function dispatchIfStale(env) {
  let updated = 0;
  try {
    const raw = await env.NETWORK.get("network");
    if (raw) updated = Date.parse(JSON.parse(raw).updated) || 0;
  } catch {
    updated = 0;
  }
  const age = Math.round((Date.now() - updated) / 1000);
  if (Date.now() - updated < STALE_MS) return `fresh ${age}s`;
  if (!(await takeLock())) return `waiting on a run, ${age}s`;

  const failed = await dispatch(env, WORKFLOW);
  if (failed) return failed;
  return `dispatched ${age}s`;
}

// dispatch starts a workflow in the node repo. It returns "" or what went wrong.
async function dispatch(env, workflow) {
  const res = await fetch(
    `https://api.github.com/repos/${REPO}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "bitllm-landing",
      },
      body: JSON.stringify({ ref: "main" }),
    },
  );
  if (res.ok) return "";
  const text = await res.text();
  console.error(`${workflow} dispatch failed`, res.status, text);
  return `failed ${res.status} ${text.slice(0, 80)}`;
}

// mirrorAll copies both snapshots, and makes models.txt from the two.
async function mirrorAll(env) {
  const [network, ranking] = await Promise.all([mirror(env, "network"), mirror(env, "ranking", NO_RANKING)]);
  if (!network || !ranking) return;
  try {
    await putIfNew(env, "models.txt", "text/plain; charset=utf-8", modelsText(network, ranking));
  } catch (err) {
    console.error("models.txt failed:", err);
  }
}

// putIfNew writes an R2 object unless it already holds the same. sum is the
// hash of what it was made from. It returns false when change() finds the source
// older than what R2 holds.
async function putIfNew(env, name, contentType, source, change) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  const sum = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const have = await env.DATA.head(name);
  if (have?.customMetadata?.sha256 === sum) return true;
  const body = have && change ? await change() : source;
  if (!body) return false;
  await env.DATA.put(name, body, {
    httpMetadata: { contentType, cacheControl: "public, max-age=60" },
    customMetadata: { sha256: sum },
  });
  return true;
}

// mirror copies a KV snapshot to R2 as <key>.json when KV holds a newer one.
// The KV value's hash is kept on the object, so an unchanged snapshot costs
// one KV read and one R2 head a minute, and no write. `empty` stands in for a
// key nothing has written, so that the page gets an empty list and not a 404.
// It returns the snapshot, or nothing when it is not the newest one.
async function mirror(env, key, empty) {
  try {
    const raw = (await env.NETWORK.get(key)) ?? empty;
    if (!raw) return;
    const name = `${key}.json`;
    const merged = async () => withProbes(raw, await (await env.DATA.get(name))?.text());
    if (await putIfNew(env, name, "application/json", raw, key === "network" ? merged : undefined)) return raw;
  } catch (err) {
    console.error(`${key}.json: R2 mirror failed:`, err);
  }
}
