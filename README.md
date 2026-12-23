# bitllm.org

Source of the BitLLM landing page, https://bitllm.org. Static files served by a Cloudflare Worker,
deployed from `main` by GitHub Actions.

The dashboard that the `bitllm` binary serves on http://127.0.0.1:7778 is **not** here. That is the
setup page and lives in [bitllm-org/bitllm](https://github.com/bitllm-org/bitllm)
(`internal/assets/ui.html`).

| path | what it is |
|---|---|
| `public/index.html`, `public/home.js` | the landing page and its script. The page is for two readers, someone who wants to use models and someone who wants to share one: why, one install line, a short section for each, then the live map, the models online with how many nodes serve each and how fast it answers, and the ranking. Everything else is on the docs page. The page reads without the script; the script adds the live data |
| `public/docs/index.html` | the architecture page: discovery, connectivity, request path, receipts, audits, privacy |
| `public/stakers/`, `public/free/` | claim pages for free API keys: Ethereum stakers, and wallets that held 0.1 ETH at the December 1 snapshot. They talk to api.bitllm.org (`/stakers`, `/wallets`); the free page also reports anonymous funnel steps to `/wallets/event` |
| `public/site.css` | the one stylesheet shared by both pages: white, blue, one column. It no longer follows the dashboard's dark tokens |
| `public/fonts/` | Poppins SemiBold (OFL), latin subset, for headings. Prose and code use the system's own fonts |
| `public/world.svg`, `public/stitch.svg` | the world outline and the one cross stitch the map is drawn with: the stylesheet tiles the stitch and cuts it to the land |
| `public/favicon.svg`, `public/logo-128.png` | the mark: three lanes and one request crossing them to the server that answers, the red dot. The lanes echo the selvedge at the top of the page, and the red keeps its meaning, live. The header shows it beside the name. `logo-128.png` is the same drawing as a full square, because iOS rounds a touch icon's corners itself |
| `public/llms.txt` | setup runbook for AI agents, served at https://bitllm.org/llms.txt. It covers one path only, using models from the network, and stays short: agents follow it from top to bottom |
| `public/llms-share.txt`, `public/llms-reference.txt` | the same for sharing a model server, and the details a first setup does not need: errors, access rules, sealed models, local API |
| `public/install.sh`, `public/install.ps1` | the one-line installers served at https://bitllm.org/install.sh and `/install.ps1` |
| `public/_headers` | headers on files, including HSTS and the Content-Security-Policy on `/` and `/docs/`; a new script or API origin goes here |
| `src/models-text.js` | makes https://bitllm.org/models.txt from the two snapshots: which models answer for free now, which are paid only and which do not answer. The errors of a node and `llms.txt` send people there |
| `src/index.js` | the Worker: a cron that keeps the live snapshots fresh and copies them from KV to R2. Files in `public/` bypass it |
| `public/_redirects` | sends `/network.json`, `/ranking.json` and `/models.txt` to the R2 copies. Like files, it costs no Worker request |
| `wrangler.jsonc` | Worker name, assets directory, KV binding and custom domains |
| `scripts/check.sh` | the check that runs before every deploy |

## Live map

The page reads https://data.bitllm.org/network.json, an R2 object behind Cloudflare's cache, and
`/network.json` redirects there. A GitHub workflow in the node repository writes the `network` key in
the Worker's KV namespace about every four minutes, and the Worker's cron copies it to R2. No reader
costs a Worker request: the free plan has 100,000 a day, and readers used them up on 2026-12-15. The snapshot has counts per model and per ~156 km cell and no peer ids or
addresses. If the object cannot be read the page says live data is unavailable. The page marks a
snapshot stale after 15 minutes.

The page marks a model as sealed to a TEE when its name starts with `tee/`. That is `SealedPrefix`
in `internal/protocol` of the node repository: from v0.7.0 a node adds the prefix on its own gateway
for models whose servers announce them as sealed, sends a request for such a name only to a server
whose TEE it verified, and refuses any announce that carries the prefix. A snapshot written
by a node older than v0.7.0 would pass through whatever name a peer announced, so the publisher has
to be a node on the latest release.

In the snapshot the prefix is a claim. The node that makes the snapshot checks no TEE, and any
v0.7.0 node can say that it serves a model sealed. The check is each client's, before every use, and
a server that fails it is sent nothing. So a false claim can appear on the map but cannot draw a
prompt. The page says "encrypted" for these models and must not say "verified" or "private". With E2EE v2.1
sealing covers message text, tool call arguments and the answer, not tool definitions or tool names
(`internal/aci/e2ee.go`), and the word "encrypted" links to the docs section that says so.

The publisher also asks each model something short about every fifteen minutes and puts the result on
the model as `probe: {at, state, ms}` (`scripts/network-probe.py` in the node repository). The page
uses it to tell whether a model answers now, and shows "not tested" when there is none or it is over an hour old. A
publisher that does not probe can write the key too: the cron keeps the newest probe it has seen for
each model, and never replaces a snapshot with an older one. The page does
not show `free` and `max`: each server states its own, and nothing checks them.

## Leaderboard

The leaderboard takes the same way, from the `ranking` key. `~/bin/bitllm-ranking` on the maintainers'
ring host writes it every 10 minutes:

```json
{ "updated": "2026-12-16T05:50:00Z", "days": 7, "basis": "tokens", "rows": [],
  "periods": { "7": [{ "name": "nimda", "linked": true, "models": ["..."], "nodes": 28,
                       "tokens": 23440000, "jobs": 7384 }] } }
```

The page ranks by `tokens`: prompt and answer tokens added up from the signed receipts, with `jobs`
receipts behind them, over `nodes` nodes that served in the period. A server can fake receipts by
sending requests to itself, so the script leaves some out by rule, for the maintainers' servers too: on
a day with over 10M tokens, a client that made 80% or more of them; a sharer with over 10M tokens in
24 hours that answered none of at least 20 tests, until it answers one; and models that are not open,
such as `claude-...`. A node id or wallet in `~/.local/state/bitllm-ranking/blocked.txt` is left out too.

A sharer is the wallet a node is linked to. Its name is the one its operator gave the node
(`--name`, from v0.8.19), or the wallet's public display name; `linked` says that there is one. A node with
no wallet is a sharer of its own. The ring and the Mac Studio are one
sharer, named `Jiajun` in the script (`OURS`): they are a person's nodes, not the project's. The script
drops chosen names that look like `BitLLM`. Denied servers are left out, and the value holds no node ids or wallet or network addresses. A sharer with no
wallet has `id`, a handle such as `node-7f3a2` made from the node id with a secret key, so that it
is stable but cannot be traced back to the node id, and `alias`, the prefix its model names share
(`lyber/...`), leaving out prefixes that name a model's maker (`PUBLISHERS` in the script).

The value also has `models`, for the model table. A client-only prober node sends each server, one at a
time (`X-Bitllm-Ask-Peer`), one short request per model every 10 minutes. For each model, `rate` is the share of the runs in the
last 24 hours in which any server answered for it (over `tests` runs), `recent` the share over the last
2 hours, `ms` the median time, `tps` the median tokens a second of an hourly 200 token answer, `day`
the share for each of the 24 hours, `up`
whether it answered in the last run, and `by` who serves it: the chosen name, else `alias`, else the `node-` handle. The page folds away a model under 75% over `recent` or 50% over `rate`, and one whose name says it is under 14B, and falls back to the probe in
`network.json` when this is over an hour old.

`periods` has a list for 1, 7 and 30 days.
The page shows the period menu when there are two or more. `rows` is the `days` list again.

## Editing

`main` is protected: open a pull request and let `check` pass. A merge deploys once the repository
secrets below are set; until then, deploy by hand.

```sh
python3 -m http.server -d public 8000     # static preview
npx wrangler@4 dev                        # the Worker, as Cloudflare runs it
```

Open http://127.0.0.1:8000 or the URL Wrangler prints.

Keep `public/llms*.txt` in step with the flags and error messages in
[bitllm-org/bitllm](https://github.com/bitllm-org/bitllm): they are the files agents follow when
setting BitLLM up.

## Cloudflare setup

The site is live as a Worker named `bitllm-landing` in the `Zjj1993` account
(`5119540a40710369f72567699613f12c`), which also holds the `bitllm.org` zone. Two zone routes
send `bitllm.org/*` and `www.bitllm.org/*` to the Worker:

```jsonc
"routes": [
  { "pattern": "bitllm.org/*", "zone_name": "bitllm.org" },
  { "pattern": "www.bitllm.org/*", "zone_name": "bitllm.org" }
]
```

The existing proxied records stay; the routes take precedence at the edge, so no DNS change is
needed. The Worker has a KV binding named `NETWORK` (namespace `7295150c7ffd436b8e5eb845089d89ce`)
and an R2 binding named `DATA` (bucket `bitllm-data`, public at data.bitllm.org).

To deploy by hand:

```sh
npx wrangler@4 login
CLOUDFLARE_ACCOUNT_ID=5119540a40710369f72567699613f12c npx wrangler@4 deploy
```

The GitHub Actions deploy still needs the two repository secrets
(`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`); without them it logs a warning and skips.

## Retiring the old host

bitllm.org used to be a directory served by `python3 -m http.server` on the bootstrap machine,
synced from `site/` in bitllm-org/bitllm. The Worker now answers both hostnames; the old server and
the `data.bitllm.org` hostname can be retired. `boot.bitllm.org` is a separate tunnel; see
[docs/bootstrap.md](https://github.com/bitllm-org/bitllm/blob/main/docs/bootstrap.md) for retiring
it once a public seed answers.

## License

MIT, see [LICENSE](LICENSE).
