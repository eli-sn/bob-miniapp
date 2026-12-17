# bob-gate (Cloudflare Worker)

Serves the Mini Apps' data from Eli's NAS to Telegram users who are allowed to see it, and logs every open.

- `POST /data/g` (Brotherhood hub + Debt Run): Eli or current members of group G.
- `POST /data/ns` (ns chiggers tab): Eli or current members of ns chiggers.
- `POST /data/dash` (dashboard): Eli only.
- `POST /data/jobs` (Apply helper, Barn's and Theo's job sheets): Eli or current members of group G.
- `POST /opens?days=7`: Eli only, the open log.

Body is Telegram's `initData` string. The Worker checks its HMAC with the bot token, so nobody can fake it from a browser.
Data files and the open log live on the NAS in `/OSMOVLOGS/Apps/bob-miniapp/` (`g.json`, `ns.json`, `dash.json`, `jobs.json`, `opens/YYYY-MM-DD.jsonl`, `history/`).

## Set up (Cloudflare dashboard)
1. Workers & Pages > Create > Worker, name it `bob-gate`, Deploy, then Edit code: paste `gate.js`, Deploy.
2. Settings > Variables and Secrets: add Secret `BOT_TOKEN` (bot token) and Secret `NAS_AUTH` (`user:password` of the NAS login).
3. Settings > Bindings > Add > Service binding: variable name `NAS`, service `vlogs-nas`.
4. Check: https://bob-gate.elijahsng66.workers.dev/ should say `{"ok":true,"service":"bob-gate"}`.

Or with wrangler from this folder: `npx wrangler deploy`, then `npx wrangler secret put BOT_TOKEN` and `npx wrangler secret put NAS_AUTH`.
