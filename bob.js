/* Loads a Mini App's data from Bob's gate (Cloudflare Worker in front of Eli's NAS).
   The gate checks Telegram's signed initData and group membership server side, and logs the open.
   Pages on GitHub hold no data: outsiders get a "private" screen. */
window.BOB_GATE = window.BOB_GATE || "https://bob-gate.elijahsng66.workers.dev";
window.bobData = function (app, via, quiet) {
  const tg = window.Telegram && Telegram.WebApp, init = (tg && tg.initData) || "";
  const q = via && via !== app ? "?via=" + encodeURIComponent(via) : "";
  return fetch(BOB_GATE + "/data/" + app + q, { method: "POST", headers: { "Content-Type": "text/plain" }, body: init })
    .then(r => r.json().then(j => {
      if (r.ok) return j;
      if (r.status === 401 || r.status === 403) { bobPrivate(j && j.why); return new Promise(() => {}); } // stop here
      throw new Error("gate " + r.status);
    }))
    .catch(e => { if (quiet) throw e; bobPrivate("Couldn't check who you are. Open it from Telegram, or try again in a bit."); return new Promise(() => {}); });
};
window.bobOpens = function (days) {
  const tg = window.Telegram && Telegram.WebApp, init = (tg && tg.initData) || "";
  return fetch(BOB_GATE + "/opens?days=" + (days || 7), { method: "POST", headers: { "Content-Type": "text/plain" }, body: init })
    .then(r => r.ok ? r.json() : Promise.reject(new Error("gate " + r.status)));
};
window.bobPrivate = function (why) {
  const d = document.createElement("div");
  d.setAttribute("style", "position:fixed;inset:0;z-index:99999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:32px;text-align:center;background:#0b0b10;color:#f4f4f7;font:15px/1.45 system-ui,-apple-system,Helvetica,Arial,sans-serif");
  d.innerHTML = '<div style="font-size:44px">🔒</div><div style="font-size:20px;font-weight:600">This one\'s private</div><div style="color:#9a9aae;max-width:300px"></div>';
  d.lastChild.textContent = why || "Only members of the group can open this.";
  document.body.appendChild(d);
};
