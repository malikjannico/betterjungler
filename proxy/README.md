# BetterJungler Zero-Trust Riot API Proxy (Cloudflare Worker)

This Cloudflare Worker acts as a locked-down HTTPS relay for **BetterJungler** when distributing builds backed by a **Riot Production API Key** instead of requiring end-users to paste a personal 24-hour development key.

## Security Boundaries

1. **Per-Install Revocable Bearer Tokens (`PROXY_TOKEN_SECRET` + `REVOKED_TOKENS`)**: When `PROXY_TOKEN_SECRET` is set, desktop installs authenticate with `Authorization: Bearer bj1.<installId>.<iat>.<exp>.<sig>` issued via `issueInstallToken(...)`, and compromised installs can be blocked immediately via `REVOKED_TOKENS`.
2. **Replay-Safe HMAC v2 (`PROXY_HMAC_SECRET`)**: Verifies `X-App-Timestamp`, `X-App-Nonce` (>=8 chars, checked against 300s replay windows), and `X-App-Signature` over `${ts}:${nonce}:${method}:${pathname}${sanitizedQuery}`.
3. **Fail-Closed Edge Identity (`CF-Connecting-IP`)**: Rejects requests missing Cloudflare's edge-populated `CF-Connecting-IP` header with `403` and ignores spoofable `X-Forwarded-For` headers.
4. **Global Riot Quota Durable Object (`GlobalRiotQuotaLimiter`)**: Enforces edge-wide 1-second (`RIOT_QUOTA_PER_SEC`) and 2-minute (`RIOT_QUOTA_PER_2MIN`) sliding quotas across all Cloudflare POPs (returning `429` + `Retry-After`) before calling `api.riotgames.com`, plus global nonce replay rejection.
5. **Immutable Match-V5 Edge Caching**: Caches HTTP `200` immutable `/lol/match/v5/matches/{matchId}` and `/timeline` responses in Cloudflare's edge cache before consuming upstream Riot quota.
6. **Strict Method, Host & Path Allowlists**: Accepts `GET` only, official Riot regional/platform routing hosts (`euw1`, `na1`, `europe`, `americas`, etc.), and the exact Riot endpoints/query params used by BetterJungler.

## Deployment

```powershell
cd proxy
npm install
npx wrangler secret put RIOT_API_KEY
npx wrangler secret put PROXY_TOKEN_SECRET
# Optional HMAC key for script/automation callers:
# npx wrangler secret put PROXY_HMAC_SECRET
npx wrangler deploy
```

Then paste the deployed origin-only `https://<worker>.workers.dev` URL (no path suffix) — and optionally your per-install Bearer token — into **BetterJungler → Settings → Account & Riot API**.
