// The stakers page: check an address, find the wallet an old transaction links
// to it, sign a message with that wallet (or the address itself), show the key.
// The key stays in this page: it is not stored and not put in the URL.
(() => {
  // The gateway answers this page on bitllm.org only.
  if (location.hostname === "www.bitllm.org") return location.replace("https://bitllm.org" + location.pathname + location.hash);
  const $ = (id) => document.getElementById(id);
  const api = document.querySelector("main").dataset.api;
  let checked = null; // the address checked last: { address, message, issued, signer }
  let claim = null; // what gets signed: checked itself, or the same for a linked wallet, with tx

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

  // Step 3 for c, or nothing to sign yet.
  function sign(c) {
    claim = c;
    say("sign-note", "");
    say("paste-note", "");
    $("signature").value = "";
    $("sign-body").hidden = !c;
    if (!c) return;
    say("signer", "Sign with " + c.signer + (c.tx ? "" : ", your withdrawal address. It can stay offline: paste the signature here."));
    $("message").textContent = c.message;
    $("cast").textContent = 'cast wallet sign --ledger "' + c.message + '"';
    $("elsewhere").open = !c.tx || !hasWallet();
    $("step-sign").scrollIntoView({ block: "nearest" });
  }

  async function check(address) {
    checked = null;
    sign(null);
    $("tx-body").hidden = $("step-key").hidden = true;
    $("step-tx").hidden = $("step-sign").hidden = false;
    say("link-note", "");
    $("tx").value = "";
    if (!/^0x[0-9a-f]{40}$/i.test(address)) {
      throw new Error("That is not an Ethereum address: it starts with 0x and has 40 more characters.");
    }
    say("address-note", "Checking...");
    const r = await call("/stakers?address=" + address);
    if (address !== $("address").value.trim()) return say("address-note", ""); // edited meanwhile
    if (!r.eligible) throw new Error("Not eligible: " + r.reason + ".");
    checked = r;
    say("address-note", "Eligible: " + r.validators + (r.validators === 1 ? " active validator." : " active validators."));
    $("before").textContent = new Date(r.before).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
    $("etherscan").href = "https://etherscan.io/address/" + r.address;
    $("tx-body").hidden = $("find").hidden = false;
    if (r.deposit) { // the gateway knows who paid the validator's deposit
      $("tx").value = r.deposit;
      return link(r.deposit, "Found your validator's deposit. Not your wallet? Paste another transaction.");
    }
    $("step-tx").scrollIntoView({ block: "nearest" });
  }

  async function link(tx, found) {
    const c = checked;
    sign(null);
    if (!c) return;
    if (!/0x[0-9a-f]{64}/i.test(tx)) throw new Error("That is not a transaction: paste its hash or an Etherscan link to it.");
    say("link-note", "Looking it up...");
    const r = await call("/stakers?address=" + c.address + "&tx=" + encodeURIComponent(tx));
    if (checked !== c) return;
    say("link-note", found || "Linked.");
    $("find").hidden = true;
    sign({ ...r, tx });
  }

  async function send(c, signature, note) {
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
    $("step-tx").hidden = $("step-sign").hidden = true;
    $("step-key").hidden = false;
    $("step-key").scrollIntoView();
  }

  async function signWith(provider) {
    const c = claim;
    if (!c) return;
    const has = (accounts) => accounts?.some((a) => a.toLowerCase() === c.signer.toLowerCase());
    say("sign-note", "Waiting for your wallet...");
    if (!has(await provider.request({ method: "eth_requestAccounts" }))) {
      // Connected before with another account: ask the wallet to show its list again.
      try {
        await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
      } catch (err) {
        if (err?.code === 4001) throw err;
      }
      if (!has(await provider.request({ method: "eth_requestAccounts" }))) {
        throw new Error("Your wallet is connected with another address. Switch it to " + c.signer + " and try again.");
      }
    }
    const hex = "0x" + Array.from(new TextEncoder().encode(c.message), (b) => b.toString(16).padStart(2, "0")).join("");
    const signature = await provider.request({ method: "personal_sign", params: [hex, c.signer] });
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
      say(note, refused ? "You declined in the wallet. Nothing was signed." : err?.message || "Something went wrong. Try again.", true);
    } finally {
      document.querySelectorAll("button.act").forEach((b) => (b.disabled = false));
    }
  };

  $("check").addEventListener("submit", run("address-note", () => check($("address").value.trim())));
  $("link").addEventListener("submit", run("link-note", () => link($("tx").value.trim())));
  $("no-tx").addEventListener("click", () => {
    say("link-note", "");
    sign(checked);
  });
  $("paste").addEventListener("submit", run("paste-note", () => {
    if (!$("signature").value.trim()) throw new Error("Paste the signature first.");
    return send(claim, $("signature").value, "paste-note");
  }));

  // Wallets announce themselves (EIP-6963); older ones only set window.ethereum.
  const wallets = new Map();
  const hasWallet = () => wallets.size > 0 || Boolean(window.ethereum);
  const draw = () => {
    const list = wallets.size ? [...wallets.values()] : window.ethereum ? [{ name: "browser wallet", provider: window.ethereum }] : [];
    $("no-wallet").hidden = list.length > 0;
    $("wallets").replaceChildren(...list.map((w) => {
      const b = document.createElement("button");
      b.className = "act";
      b.type = "button";
      b.textContent = "Sign with " + w.name;
      b.addEventListener("click", run("sign-note", () => signWith(w.provider)));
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
