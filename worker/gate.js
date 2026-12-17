// Bob gate: members-only data for the bob-miniapp Mini Apps.
// The pages on GitHub Pages hold no data. They POST Telegram's signed initData here;
// this Worker checks the signature with the bot token (server side only), checks the
// user is Eli or a current member of the app's Telegram group, then returns the JSON
// from the NAS. Every open is logged to the NAS.
//
// Settings (Cloudflare dashboard > this Worker > Settings):
//   Secret   BOT_TOKEN  the @superclaudeli_bot token
//   Secret   NAS_AUTH   "user:password" for the NAS WebDAV login
//   Binding  NAS        Service binding to the vlogs-nas Worker   (or set NAS_BASE instead)
//   Var      NAS_BASE   optional, e.g. https://nas.example.com    (used only if NAS binding is missing)
//   Var      DATA_DIR   optional, default /OSMOVLOGS/Apps/bob-miniapp
//   Var      ALLOW_ORIGIN optional, comma list; default GitHub Pages + bob-miniapp.pages.dev

const OWNER = 313483437; // Eli
// app -> NAS file + the Telegram group whose members may open it (null = Eli only)
const APPS = {
  g:    { file: "g.json",    group: -1002176457974 }, // Brotherhood hub + Debt Run (group "g")
  ns:   { file: "ns.json",   group: -1006075062796 }, // ns chiggers trip splitter
  dash: { file: "dash.json", group: null },           // Eli's dashboard
  jobs: { file: "jobs.json", group: -1002176457974 }, // Apply helper (Barn's + Theo's job sheets), group "g"
};
const MAX_AGE = 86400;          // initData older than 1 day is refused (limits replay of a leaked login)
const MAX_SKEW = 300;           // and so is initData dated more than 5 minutes in the future
const MEMBER_TTL = 10 * 60e3;   // cache getChatMember answers for 10 minutes
const members = new Map();      // `${group}:${user}` -> {ok, at}
const LOG_GAP = 10 * 60e3;      // log a refused user at most once per 10 minutes (per Worker instance)
const refusedLogged = new Map(); // user id -> last logged time

export default {
  async fetch(req, env, ctx) {
    const allowed = (env.ALLOW_ORIGIN || "https://eli-sn.github.io,https://bob-miniapp.pages.dev").split(",").map(s => s.trim());
    const o = req.headers.get("Origin") || "", origin = allowed.includes(o) ? o : allowed[0];
    const cors = { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST, OPTIONS",
                   "Access-Control-Allow-Headers": "Content-Type", "Vary": "Origin" };
    const json = (body, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") return json({ ok: true, service: "bob-gate" });
    if (req.method !== "POST") return json({ error: "method" }, 405);

    const m = url.pathname.match(/^\/(data|opens)(?:\/([a-z]+))?$/);
    if (!m) return json({ error: "not_found" }, 404);
    const kind = m[1], app = m[2] || "dash", via = (url.searchParams.get("via") || app).slice(0, 20);
    const cfg = APPS[app];
    if (kind === "data" && !cfg) return json({ error: "not_found" }, 404);

    const user = await verifyInitData(await req.text(), env.BOT_TOKEN);
    const log = (allowed, why) => {
      if (!allowed) { // refused opens can be repeated by anyone with a Telegram login: don't let them flood the NAS log
        const last = refusedLogged.get(user.id) || 0;
        if (Date.now() - last < LOG_GAP) return;
        refusedLogged.set(user.id, Date.now());
        if (refusedLogged.size > 5000) refusedLogged.clear();
      }
      ctx.waitUntil(logOpen(env, { app: via, user, allowed, why }).catch(() => {}));
    };
    // No valid Telegram login: refuse without touching the NAS (anyone on the internet can send these).
    if (!user) return json({ error: "private", why: "Open this from Telegram." }, 401);

    if (kind === "opens") {
      if (user.id !== OWNER) return json({ error: "private" }, 403);
      const days = Math.min(31, Math.max(1, +url.searchParams.get("days") || 7));
      return json({ opens: await readOpens(env, days) });
    }

    let ok = user.id === OWNER, why = ok ? "owner" : "not_member";
    if (!ok && cfg.group) { ok = await isMember(env.BOT_TOKEN, cfg.group, user.id); if (ok) why = "member"; }
    log(ok, why);
    if (!ok) return json({ error: "private", why: "Only members of this group can open this." }, 403);

    const r = await nas(env, cfg.file);
    if (r.status === 404) return json({});
    if (!r.ok) return json({ error: "nas", status: r.status }, 502);
    return new Response(r.body, { headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
  },
};

// --- Telegram WebApp initData check (core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)
async function verifyInitData(raw, botToken) {
  if (!raw || !botToken) return null;
  let p; try { p = new URLSearchParams(raw); } catch { return null; }
  const hash = p.get("hash"); if (!hash) return null;
  p.delete("hash");
  const dcs = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const enc = new TextEncoder();
  const k1 = await crypto.subtle.importKey("raw", enc.encode("WebAppData"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const secret = await crypto.subtle.sign("HMAC", k1, enc.encode(botToken));
  const k2 = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = hex(await crypto.subtle.sign("HMAC", k2, enc.encode(dcs)));
  if (!safeEq(sig, hash.toLowerCase())) return null;
  const age = Date.now() / 1000 - Number(p.get("auth_date") || 0);
  if (!(age < MAX_AGE && age > -MAX_SKEW)) return null;
  try { const u = JSON.parse(p.get("user") || "null"); return u && u.id ? u : null; } catch { return null; }
}
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
function safeEq(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

async function isMember(token, group, userId) {
  const key = `${group}:${userId}`, c = members.get(key);
  if (c && Date.now() - c.at < MEMBER_TTL) return c.ok;
  let ok = false;
  try {
    const r = await (await fetch(`https://api.telegram.org/bot${token}/getChatMember?chat_id=${group}&user_id=${userId}`)).json();
    const s = r.ok && r.result.status;
    ok = s === "creator" || s === "administrator" || s === "member" || (s === "restricted" && r.result.is_member === true);
  } catch { return false; } // don't cache errors
  members.set(key, { ok, at: Date.now() });
  return ok;
}

// --- NAS (WebDAV) via the vlogs-nas Worker binding or a direct URL
function nas(env, path, init = {}) {
  const dir = (env.DATA_DIR || "/OSMOVLOGS/Apps/bob-miniapp").replace(/\/$/, "");
  const headers = new Headers(init.headers || {});
  if (env.NAS_AUTH) headers.set("Authorization", "Basic " + btoa(env.NAS_AUTH));
  const href = (env.NAS ? "https://nas" : (env.NAS_BASE || "").replace(/\/$/, "")) + dir + "/" + path;
  const req = new Request(href, { ...init, headers });
  return env.NAS ? env.NAS.fetch(req) : fetch(req);
}

const sgtDay = t => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);

async function logOpen(env, { app, user, allowed, why }) {
  const t = Date.now();
  const line = JSON.stringify({
    t: new Date(t + 8 * 3600e3).toISOString().slice(0, 19).replace("T", " ") + " SGT",
    app, allowed, why, id: user ? user.id : null,
    name: user ? [user.first_name, user.last_name].filter(Boolean).join(" ") : null,
    username: user && user.username || null,
  });
  const file = `opens/${sgtDay(t)}.jsonl`;
  const prev = await nas(env, file);
  const body = (prev.ok ? await prev.text() : "") + line + "\n";
  await nas(env, file, { method: "PUT", body, headers: { "Content-Type": "application/x-ndjson" } });
}

async function readOpens(env, days) {
  const out = [];
  for (let i = 0; i < days; i++) {
    const r = await nas(env, `opens/${sgtDay(Date.now() - i * 86400e3)}.jsonl`);
    if (!r.ok) continue;
    for (const l of (await r.text()).split("\n")) if (l.trim()) { try { out.push(JSON.parse(l)); } catch {} }
  }
  return out.sort((a, b) => (a.t < b.t ? 1 : -1));
}
