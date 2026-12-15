// A request that matches a file in public/ never reaches this code: the assets
// layer answers it, so the headers on those files live in public/_headers. This
// code answers /network.json, a snapshot of one node's GET /network that a
// scheduled job in the node repo writes to KV, /ranking.json, which is read
// from KV the same way, and anything no file matches.
const REPO = "bitllm-org/bitllm";
const WORKFLOW = "network-map.yml";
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
const EMPTY = JSON.stringify({
  updated: null,
  nodes: 0,
  unlocated: 0,
  cell_km: 156,
  models: [],
  cells: [],
  versions: {},
});

// The ranking: sharers by credits earned. Whoever writes the `ranking` key
// publishes { updated, rows: [{ name, credits, jobs }] }, with a name only for
// an account that linked a wallet, and no node ids or addresses. Until
// something writes it, this is what the page gets, and it hides the section.
const NO_RANKING = JSON.stringify({ updated: null, rows: [] });

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
};

async function snapshot(env, key, empty) {
  let body;
  try {
    body = (await env.NETWORK.get(key)) ?? empty;
  } catch (err) {
    console.error(`${key}.json: KV read failed:`, err);
    // The page treats any status but 2xx as "live data unavailable" and keeps
    // what it already has.
    return new Response(
      JSON.stringify({ error: `The ${key} snapshot is not available right now.` }),
      {
        status: 503,
        headers: { ...JSON_HEADERS, "cache-control": "no-store", "retry-after": "60" },
      },
    );
  }
  // Not put in the Cache API: a response from there gets the zone's browser
  // cache time, hours, whatever it says here. KV has its own edge cache.
  return new Response(body, {
    headers: { ...JSON_HEADERS, "cache-control": "public, max-age=60" },
  });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/network.json") return snapshot(env, "network", EMPTY);
    if (pathname === "/ranking.json") return snapshot(env, "ranking", NO_RANKING);
    return env.ASSETS.fetch(request);
  },

  // The map is published by the `network-map` workflow in the node repo. A
  // young repository's GitHub cron can sit idle for a long time, so this cron
  // is the dependable trigger: it asks for a run whenever the KV snapshot has
  // gone stale. A duplicate run is harmless, the workflow serialises itself.
  async scheduled(controller, env, ctx) {
    const outcome = await dispatchIfStale(env);
    console.log("map cron:", outcome);
    // The page reads the snapshots from R2 at https://data.bitllm.org, where
    // Cloudflare's cache answers them: no Worker request per reader, so a
    // traffic spike cannot use up the Worker's daily requests and blank the
    // map. Copy each KV key there when it changed.
    if (env.DATA) ctx.waitUntil(Promise.all([mirror(env, "network"), mirror(env, "ranking", NO_RANKING)]));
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

  const res = await fetch(
    `https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,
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
  if (!res.ok) {
    const text = await res.text();
    console.error("map dispatch failed", res.status, text);
    return `failed ${res.status} ${text.slice(0, 80)}`;
  }
  return `dispatched ${age}s`;
}

// mirror copies a KV snapshot to R2 as <key>.json when KV holds a newer one.
// The KV value's hash is kept on the object, so an unchanged snapshot costs
// one KV read and one R2 head a minute, and no write. `empty` stands in for a
// key nothing has written: without an object in R2 every reader would fall back
// to the Worker and use up its daily requests.
async function mirror(env, key, empty) {
  try {
    const raw = (await env.NETWORK.get(key)) ?? empty;
    if (!raw) return;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
    const sum = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const have = await env.DATA.head(`${key}.json`);
    if (have?.customMetadata?.sha256 === sum) return;
    await env.DATA.put(`${key}.json`, raw, {
      httpMetadata: { contentType: "application/json", cacheControl: "public, max-age=60" },
      customMetadata: { sha256: sum },
    });
  } catch (err) {
    console.error(`${key}.json: R2 mirror failed:`, err);
  }
}
