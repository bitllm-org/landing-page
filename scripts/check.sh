#!/bin/sh
# Checks the files Cloudflare publishes. Run from the repository root.
set -eu
cd "$(dirname "$0")/.."

FILES="public/404.html public/index.html public/home.js public/docs/index.html public/stakers/index.html public/stakers/stakers.js public/free/index.html public/free/free.js public/llms.txt public/llms-share.txt public/llms-reference.txt public/install.sh public/install.ps1"
for f in $FILES; do
  [ -s "$f" ] || { echo "check: $f is missing or empty" >&2; exit 1; }
done
sh -n public/install.sh
node --check src/index.js
node --check src/models-text.js
node --check public/home.js
node --check public/stakers/stakers.js
node --check public/free/free.js
node scripts/test-worker.mjs

if grep -n 'bitllm-network' $FILES; then
  echo "check: public links must use bitllm-org, not bitllm-network" >&2
  exit 1
fi

python3 - <<'PY'
import pathlib, re, sys

base = pathlib.Path("public")
pages = [base / "index.html", base / "docs" / "index.html", base / "stakers" / "index.html", base / "free" / "index.html", base / "404.html"]
missing = []
for page in pages:
    html = page.read_text(encoding="utf-8")
    for ref in re.findall(r'(?:href|src)="([^"]+)"', html):
        if ref.startswith(("#", "http://", "https://", "mailto:", "data:")):
            continue
        path = ref.split("?")[0].split("#")[0].lstrip("/")
        if not path:
            continue
        if not (base / path).exists():
            missing.append(f"{page}: {ref}")
    ids = re.findall(r'\sid="([^"]+)"', html)
    for dup in sorted({i for i in ids if ids.count(i) > 1}):
        missing.append(f"{page}: duplicate id {dup}")
    # public/_headers allows no inline code, so a browser would refuse these.
    for pattern, what in ((r"<script(?![^>]*\ssrc=)", "inline script"), (r"<style\b", "style element"),
                          (r'\sstyle="', "style attribute"), (r'\son[a-z]+="', "inline event handler")):
        if re.search(pattern, html):
            missing.append(f"{page}: {what}, which the Content-Security-Policy blocks")
css = (base / "site.css").read_text(encoding="utf-8")
for ref in re.findall(r'url\("?([^")]+)"?\)', css):
    if not (base / ref.lstrip("/")).exists():
        missing.append(f"public/site.css: {ref}")
if missing:
    print("check: broken references, duplicate ids or inline code:", file=sys.stderr)
    for ref in missing:
        print("  " + ref, file=sys.stderr)
    sys.exit(1)
PY

if grep -n '—' public/index.html public/home.js public/docs/index.html public/stakers/* public/free/* public/llms*.txt; then
  echo "check: user-facing copy has no em dashes (see AGENTS.md in bitllm-org/bitllm)" >&2
  exit 1
fi

[ "$(grep -c '^  Content-Security-Policy: ' public/_headers)" = 4 ] || {
  echo "check: public/_headers must set a Content-Security-Policy on /, /docs/, /stakers/ and /free/" >&2
  exit 1
}

grep -q '"directory": "./public"' wrangler.jsonc || {
  echo "check: wrangler.jsonc must publish ./public" >&2
  exit 1
}

echo "check: ok"
