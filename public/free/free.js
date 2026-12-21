// The wallets page: check an address's balance at the snapshot, sign a text
// message with it, show the key. The key stays in this page: it is not stored
// and not put in the URL. The page tells the gateway how far a visitor got
// (open, connect, declined, copied), without the address, so that "nobody
// came" and "everyone got stuck" look different.
(() => {
  if (location.hostname === "www.bitllm.org") return location.replace("https://bitllm.org" + location.pathname + location.hash);
  const $ = (id) => document.getElementById(id);
  const api = document.querySelector("main").dataset.api;
  let claim = null; // the address checked last: { address, message, issued, ... }

  const event = (e) => fetch(api + "/wallets/event?e=" + e, { method: "POST", keepalive: true }).catch(() => {});
  event("open");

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

  const day = (t) => new Date(t).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  const millions = (n) => (n >= 1e6 ? n / 1e6 + " million" : String(n));

  function sign(c) {
    claim = c;
    say("sign-note", "");
    say("paste-note", "");
    $("signature").value = "";
    $("sign-body").hidden = !c;
    if (!c) return;
    $("message").textContent = c.message;
    $("cast").textContent = 'cast wallet sign --interactive "' + c.message + '"';
    $("elsewhere").open = !hasWallet();
    $("step-sign").scrollIntoView({ block: "nearest" });
  }

  async function check(address) {
    sign(null);
    $("key-body").hidden = true;
    if (!/^0x[0-9a-f]{40}$/i.test(address)) {
      throw new Error("That is not an Ethereum address: it starts with 0x and has 40 more characters.");
    }
    say("address-note", "Checking...");
    const r = await call("/wallets?address=" + address);
    if (address !== $("address").value.trim()) return say("address-note", ""); // edited meanwhile
    if (r.snapshot?.time) document.querySelectorAll(".snap-date").forEach((s) => (s.textContent = day(r.snapshot.time)));
    if (!r.eligible) throw new Error("Not eligible: " + r.reason.replace(/^at least/, "it needs at least") + ".");
    say("address-note", r.staker ? "Eligible as a staker: " + millions(r.free_tokens_per_day) + " tokens a day." : "Eligible.");
    sign(r);
  }

  async function send(c, signature, note) {
    say(note, "Checking the signature...");
    const r = await call("/wallets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: c.address, issued: c.issued, signature: signature.trim() }),
    });
    say(note, "");
    $("key").textContent = r.key;
    say("terms", millions(r.free_tokens_per_day) + " tokens a day, " + r.concurrent + " requests at a time." +
      (r.free_until ? " Until " + day(r.free_until) + "." : ""));
    $("claude").textContent = [
      "ANTHROPIC_BASE_URL=" + r.base_url,
      "ANTHROPIC_AUTH_TOKEN=" + r.key,
      "ANTHROPIC_MODEL=" + r.model,
      "ANTHROPIC_DEFAULT_HAIKU_MODEL=" + r.model,
      "claude",
    ].join(" \\\n");
    $("openai").textContent = "Base URL: " + r.base_url + "/v1\nAPI key:  " + r.key + "\nModel:    " + r.model;
    $("sign-body").hidden = true;
    $("key-body").hidden = false;
    $("step-key").scrollIntoView();
  }

  async function connect(provider) {
    say("address-note", "Waiting for your wallet...");
    const [a] = await provider.request({ method: "eth_requestAccounts" });
    if (!a) throw new Error("The wallet gave no address.");
    event("connect");
    $("address").value = a;
    await check(a);
  }

  async function signWith(provider) {
    const c = claim;
    if (!c) return;
    const has = (accounts) => accounts?.some((a) => a.toLowerCase() === c.address.toLowerCase());
    say("sign-note", "Waiting for your wallet...");
    if (!has(await provider.request({ method: "eth_requestAccounts" }))) {
      try {
        await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
      } catch (err) {
        if (err?.code === 4001) throw err;
      }
      if (!has(await provider.request({ method: "eth_requestAccounts" }))) {
        throw new Error("Your wallet is on another address. Switch it to " + c.address + " and try again.");
      }
    }
    const hex = "0x" + Array.from(new TextEncoder().encode(c.message), (b) => b.toString(16).padStart(2, "0")).join("");
    const signature = await provider.request({ method: "personal_sign", params: [hex, c.address] });
    if (claim === c) await send(c, signature, "sign-note");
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
      if (refused) event("sign_rejected");
      say(note, refused ? "You declined in the wallet. Nothing was signed." : err?.message || "Something went wrong. Try again.", true);
    } finally {
      document.querySelectorAll("button.act").forEach((b) => (b.disabled = false));
    }
  };

  $("check").addEventListener("submit", run("address-note", () => check($("address").value.trim())));
  $("paste").addEventListener("submit", run("paste-note", () => {
    if (!$("signature").value.trim()) throw new Error("Paste the signature first.");
    return send(claim, $("signature").value, "paste-note");
  }));

  // Wallets announce themselves (EIP-6963); older ones only set window.ethereum.
  const wallets = new Map();
  const hasWallet = () => wallets.size > 0 || Boolean(window.ethereum);
  const button = (text, fn) => {
    const b = document.createElement("button");
    b.className = "act";
    b.type = "button";
    b.textContent = text;
    b.addEventListener("click", fn);
    return b;
  };
  const draw = () => {
    const list = wallets.size ? [...wallets.values()] : window.ethereum ? [{ name: "wallet", provider: window.ethereum }] : [];
    $("no-wallet").hidden = list.length > 0;
    $("connect").replaceChildren(...list.map((w) => button("Connect " + w.name, run("address-note", () => connect(w.provider)))));
    $("wallets").replaceChildren(...list.map((w) => button("Sign with " + w.name, run("sign-note", () => signWith(w.provider)))));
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
    if (b.parentElement.querySelector("#key, #claude, #openai")) event("copied");
    try {
      await navigator.clipboard.writeText(b.parentElement.querySelector("pre").textContent);
      b.textContent = "Copied";
    } catch {
      b.textContent = "Select and copy";
    }
    setTimeout(() => (b.textContent = "Copy"), 1500);
  });
})();
