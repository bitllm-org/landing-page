// The stakers page: check an address, sign a message with a wallet linked to it
// (or offline with the address itself), show the key.
// The key stays in this page: it is not stored and not put in the URL.
(() => {
  // The gateway answers this page on bitllm.org only.
  if (location.hostname === "www.bitllm.org") return location.replace("https://bitllm.org" + location.pathname + location.hash);
  const $ = (id) => document.getElementById(id);
  const api = document.querySelector("main").dataset.api;
  let claim = null; // the address checked last: { address, message, issued, signer }
  let linked = null; // the same for a linked wallet, with tx

  const say = (id, text, bad) => {
    $(id).textContent = text;
    $(id).classList.toggle("bad", Boolean(bad));
  };

  async function call(path, options) {
    let res;
    try {
      res = await fetch(api + path, options);
    } catch {
      throw new Error("Could not reach api.bitllm.org. Try again in a minute.");
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const text = body.error?.message || "The gateway answered " + res.status + ".";
      throw new Error(text[0].toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? "" : "."));
    }
    return body;
  }

  async function check(address) {
    claim = linked = null;
    $("step-sign").hidden = $("step-key").hidden = $("linked").hidden = true;
    for (const note of ["sign-note", "link-note", "wallet-note"]) say(note, "");
    $("signature").value = $("tx").value = "";
    if (!/^0x[0-9a-f]{40}$/i.test(address)) {
      say("address-note", "That is not an Ethereum address: it starts with 0x and has 40 more characters.", true);
      return false;
    }
    say("address-note", "Checking...");
    const r = await call("/stakers?address=" + address);
    if (address !== $("address").value.trim()) return false; // edited meanwhile
    if (!r.eligible) {
      say("address-note", "Not eligible: " + r.reason + ".", true);
      return false;
    }
    claim = r;
    say("address-note", "Eligible: " + r.validators + (r.validators === 1 ? " active validator." : " active validators."));
    $("before").textContent = new Date(r.before).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
    $("cast").textContent = 'cast wallet sign --ledger "' + r.message + '"';
    $("step-sign").hidden = false;
    return true;
  }

  async function link(tx) {
    const c = claim;
    linked = null;
    $("linked").hidden = true;
    say("wallet-note", "");
    if (!c) return;
    if (!/0x[0-9a-f]{64}/i.test(tx)) throw new Error("That is not a transaction: paste its hash or an Etherscan link to it.");
    say("link-note", "Looking it up...");
    const r = await call("/stakers?address=" + c.address + "&tx=" + encodeURIComponent(tx));
    if (claim !== c) return;
    linked = { ...r, tx };
    say("link-note", "Linked. Sign with " + r.signer + ":");
    $("linked-message").textContent = r.message;
    $("linked").hidden = false;
  }

  async function send(c, signature, note) {
    if (!c) return;
    say(note, "Checking the signature...");
    const r = await call("/stakers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: c.address, tx: c.tx, issued: c.issued, signature: signature.trim() }),
    });
    say(note, "");
    $("key").textContent = r.key;
    $("claude").textContent = [
      "ANTHROPIC_BASE_URL=" + r.base_url,
      "ANTHROPIC_AUTH_TOKEN=" + r.key,
      "ANTHROPIC_MODEL=" + r.model,
      "ANTHROPIC_DEFAULT_HAIKU_MODEL=" + r.model,
      "claude",
    ].join(" \\\n");
    $("openai").textContent = "Base URL: " + r.base_url + "/v1\nAPI key:  " + r.key + "\nModel:    " + r.model;
    $("step-sign").hidden = true;
    $("step-key").hidden = false;
    $("step-key").scrollIntoView();
  }

  async function signWith(provider) {
    const c = linked;
    if (!c) return;
    say("wallet-note", "Waiting for your wallet...");
    const accounts = await provider.request({ method: "eth_requestAccounts" });
    if (!accounts.some((a) => a.toLowerCase() === c.signer.toLowerCase())) {
      throw new Error("Your wallet is connected with another address. Switch it to " + c.signer + " and try again.");
    }
    const hex = "0x" + Array.from(new TextEncoder().encode(c.message), (b) => b.toString(16).padStart(2, "0")).join("");
    const signature = await provider.request({ method: "personal_sign", params: [hex, c.signer] });
    if (linked === c) await send(c, signature, "wallet-note");
  }

  // One action at a time, and every failure ends up in the note next to it.
  const run = (note, fn) => async (e) => {
    e?.preventDefault();
    const buttons = [...document.querySelectorAll("button.act")];
    if (buttons.some((b) => b.disabled)) return;
    buttons.forEach((b) => (b.disabled = true));
    try {
      await fn();
    } catch (err) {
      const refused = err?.code === 4001;
      say(note, refused ? "You declined in the wallet. Nothing was signed." : err?.message || "Something went wrong. Try again.", true);
    } finally {
      document.querySelectorAll("button.act").forEach((b) => (b.disabled = false));
    }
  };

  $("check").addEventListener("submit", run("address-note", () => check($("address").value.trim())));
  $("link").addEventListener("submit", run("link-note", () => link($("tx").value.trim())));
  $("paste").addEventListener("submit", run("sign-note", () => {
    if (!$("signature").value.trim()) throw new Error("Paste the signature first.");
    return send(claim, $("signature").value, "sign-note");
  }));

  // Wallets announce themselves (EIP-6963); older ones only set window.ethereum.
  const wallets = new Map();
  const draw = () => {
    const list = wallets.size ? [...wallets.values()] : window.ethereum ? [{ name: "browser wallet", provider: window.ethereum }] : [];
    if (!list.length) {
      const p = document.createElement("p");
      p.className = "small";
      p.textContent = "No wallet found in this browser. Open this page in your wallet's browser.";
      $("wallets").replaceChildren(p);
      return;
    }
    $("wallets").replaceChildren(...list.map((w) => {
      const b = document.createElement("button");
      b.className = "act";
      b.type = "button";
      b.textContent = "Sign with " + w.name;
      b.addEventListener("click", run("wallet-note", () => signWith(w.provider)));
      return b;
    }));
  };
  window.addEventListener("eip6963:announceProvider", (e) => {
    const d = e.detail;
    if (!d?.info?.uuid || !d.provider) return;
    wallets.set(d.info.uuid, { name: String(d.info.name).slice(0, 40), provider: d.provider });
    draw();
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  draw();

  document.addEventListener("click", async (e) => {
    const b = e.target.closest(".copy");
    if (!b) return;
    try {
      await navigator.clipboard.writeText(b.parentElement.querySelector("pre").textContent);
      b.textContent = "Copied";
    } catch {
      b.textContent = "Select and copy";
    }
    setTimeout(() => (b.textContent = "Copy"), 1500);
  });
})();
