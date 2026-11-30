export interface WorkerRateLimiter {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
}

export interface Env {
  RIOT_API_KEY: string;
  ALLOWED_CLIENT?: string;
  PROXY_HMAC_SECRET?: string;
  ALLOW_LEGACY_CLIENT_HEADER?: string;
  RIOT_RATE_LIMITER?: WorkerRateLimiter;
}

export interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export interface ProxyHandlerOptions {
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  rateMap?: Map<string, RateLimitEntry>;
  maxRequestsPerWindow?: number;
  windowMs?: number;
  maxRateMapEntries?: number;
  cacheStorage?: Cache | null;
}

export const ALLOWED_ROUTING_HOSTS = new Set<string>([
  'americas',
  'europe',
  'asia',
  'sea',
  'euw1',
  'eun1',
  'na1',
  'kr',
  'jp1',
  'br1',
  'la1',
  'la2',
  'oc1',
  'tr1',
  'ru',
  'ph2',
  'sg2',
  'th2',
  'tw2',
  'vn2',
  'me1',
]);

export const ALLOWED_PATH_PREFIXES = [
  '/riot/account/v1/accounts/by-riot-id/',
  '/lol/summoner/v4/summoners/by-puuid/',
  '/lol/league/v4/entries/by-summoner/',
  '/lol/league/v4/entries/by-puuid/',
  '/lol/league/v4/challengerleagues/by-queue/RANKED_SOLO_5x5',
  '/lol/champion-mastery/v4/champion-masteries/by-puuid/',
  '/lol/match/v5/matches/by-puuid/',
  '/lol/match/v5/matches/',
  '/lol/status/v4/platform-data',
] as const;

const ALLOWED_QUERY_PARAMS = new Set(['queue', 'start', 'count', 'type']);
const FORWARDED_RATE_HEADERS = [
  'Retry-After',
  'X-App-Rate-Limit',
  'X-App-Rate-Limit-Count',
  'X-Method-Rate-Limit',
  'X-Method-Rate-Limit-Count',
  'X-Rate-Limit-Type',
] as const;

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_REQUESTS = 60;
const DEFAULT_MAX_MAP_ENTRIES = 10_000;
const HMAC_MAX_SKEW_SECS = 300;
const sharedRateMap = new Map<string, RateLimitEntry>();

function jsonError(status: number, message: string, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...(extraHeaders ?? {}),
    },
  });
}

function hasUnsafePathSequence(rawPath: string): boolean {
  const lower = rawPath.toLowerCase();
  if (
    rawPath.includes('..') ||
    rawPath.includes('\\') ||
    lower.includes('%2e') ||
    lower.includes('%252e') ||
    lower.includes('%5c') ||
    lower.includes('%255c')
  ) {
    return true;
  }
  try {
    const decodedOnce = decodeURIComponent(rawPath);
    if (decodedOnce.includes('..') || decodedOnce.includes('\\')) {
      return true;
    }
    const decodedTwice = decodeURIComponent(decodedOnce);
    if (decodedTwice.includes('..') || decodedTwice.includes('\\')) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

function validateQueryParams(searchParams: URLSearchParams): { ok: true; sanitizedSearch: string } | { ok: false; reason: string } {
  const clean = new URLSearchParams();
  for (const [key, value] of searchParams.entries()) {
    if (!ALLOWED_QUERY_PARAMS.has(key)) {
      return { ok: false, reason: `Query parameter "${key}" is not allowlisted` };
    }
    if (key === 'count') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 20) {
        return { ok: false, reason: 'Query parameter "count" must be an integer between 1 and 20' };
      }
      clean.set(key, String(n));
    } else if (key === 'start' || key === 'queue') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0 || n > 100_000) {
        return { ok: false, reason: `Query parameter "${key}" must be a non-negative integer` };
      }
      clean.set(key, String(n));
    } else if (key === 'type') {
      if (!/^[a-z0-9_-]{1,24}$/i.test(value)) {
        return { ok: false, reason: 'Query parameter "type" contains unsupported characters' };
      }
      clean.set(key, value);
    }
  }
  const serialized = clean.toString();
  return { ok: true, sanitizedSearch: serialized ? `?${serialized}` : '' };
}

function evictRateMapIfNeeded(
  rateMap: Map<string, RateLimitEntry>,
  now: number,
  maxEntries: number
): void {
  if (rateMap.size < maxEntries) return;
  for (const [key, entry] of rateMap) {
    if (entry.resetAt <= now) {
      rateMap.delete(key);
    }
  }
  while (rateMap.size >= maxEntries) {
    const oldestKey = rateMap.keys().next().value;
    if (oldestKey === undefined) break;
    rateMap.delete(oldestKey);
  }
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (normA.length === 0 || normA.length !== normB.length) return false;
  let diff = 0;
  for (let i = 0; i < normA.length; i += 1) {
    diff |= normA.charCodeAt(i) ^ normB.charCodeAt(i);
  }
  return diff === 0;
}

export async function signProxyRequest(
  secret: string,
  timestampSec: number,
  method: string,
  pathname: string
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign(
    'HMAC',
    key,
    enc.encode(`${timestampSec}:${method.toUpperCase()}:${pathname}`)
  );
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function authorizeRequest(
  request: Request,
  env: Env,
  pathname: string,
  nowMs: number
): Promise<Response | null> {
  const secret = env.PROXY_HMAC_SECRET?.trim();
  if (secret) {
    const tsRaw = request.headers.get('X-App-Timestamp')?.trim() ?? '';
    const sigRaw = request.headers.get('X-App-Signature')?.trim() ?? '';
    const tsSec = Number(tsRaw);
    const nowSec = Math.floor(nowMs / 1000);
    if (
      Number.isFinite(tsSec) &&
      Number.isInteger(tsSec) &&
      Math.abs(nowSec - tsSec) <= HMAC_MAX_SKEW_SECS &&
      sigRaw.length === 64
    ) {
      const expected = await signProxyRequest(secret, tsSec, request.method, pathname);
      if (timingSafeHexEqual(sigRaw, expected)) {
        return null;
      }
    }
    if (env.ALLOW_LEGACY_CLIENT_HEADER !== 'true') {
      return jsonError(403, 'Forbidden: invalid or expired X-App-Signature');
    }
  }

  const expectedClient = env.ALLOWED_CLIENT ?? 'betterjungler';
  if (request.headers.get('X-App-Client') !== expectedClient) {
    return jsonError(403, 'Forbidden: invalid or missing X-App-Client header');
  }
  return null;
}

function isImmutableMatchV5Path(riotPath: string): boolean {
  if (!riotPath.startsWith('/lol/match/v5/matches/') || riotPath.startsWith('/lol/match/v5/matches/by-puuid/')) {
    return false;
  }
  return /^\/lol\/match\/v5\/matches\/[A-Z0-9_-]{4,48}(?:\/timeline)?$/i.test(riotPath);
}

function getDefaultWorkerCache(override?: Cache | null): Cache | null {
  if (override !== undefined) return override;
  try {
    const c = (globalThis as { caches?: { default?: Cache } }).caches?.default;
    return c ?? null;
  } catch {
    return null;
  }
}

export async function handleRiotProxyRequest(
  request: Request,
  env: Env,
  options: ProxyHandlerOptions = {}
): Promise<Response> {
  if (request.method !== 'GET') {
    return jsonError(405, 'Method Not Allowed', { Allow: 'GET' });
  }

  const reqUrl = new URL(request.url);
  const now = (options.nowFn ?? Date.now)();
  const authErr = await authorizeRequest(request, env, reqUrl.pathname, now);
  if (authErr) {
    return authErr;
  }

  if (hasUnsafePathSequence(request.url) || hasUnsafePathSequence(reqUrl.pathname)) {
    return jsonError(403, 'Forbidden: unsafe path sequence');
  }

  const trimmedPath = reqUrl.pathname.replace(/^\/+/, '');
  const slashIdx = trimmedPath.indexOf('/');
  if (slashIdx <= 0) {
    return jsonError(403, 'Forbidden: missing routing host or Riot API path');
  }

  const routingHost = trimmedPath.slice(0, slashIdx).toLowerCase();
  const riotPath = trimmedPath.slice(slashIdx);
  if (!routingHost || !riotPath || riotPath === '/') {
    return jsonError(403, 'Forbidden: empty routing host or Riot API path');
  }

  if (!ALLOWED_ROUTING_HOSTS.has(routingHost)) {
    return jsonError(403, 'Forbidden: unsupported Riot routing host');
  }

  const pathAllowed = ALLOWED_PATH_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? riotPath.startsWith(prefix) : riotPath === prefix
  );
  if (!pathAllowed) {
    return jsonError(403, 'Forbidden: Riot API path is not allowlisted');
  }

  const queryCheck = validateQueryParams(reqUrl.searchParams);
  if (!queryCheck.ok) {
    return jsonError(403, `Forbidden: ${queryCheck.reason}`);
  }

  // Trust ONLY Cloudflare's edge-populated CF-Connecting-IP header (never spoofable X-Forwarded-For)
  const clientIp = request.headers.get('CF-Connecting-IP')?.trim() || 'unknown';

  if (env.RIOT_RATE_LIMITER) {
    const verdict = await env.RIOT_RATE_LIMITER.limit({ key: clientIp });
    if (!verdict.success) {
      return jsonError(429, 'Too Many Requests', { 'Retry-After': '60' });
    }
  } else {
    const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    const maxRequests = options.maxRequestsPerWindow ?? DEFAULT_MAX_REQUESTS;
    const maxMapEntries = options.maxRateMapEntries ?? DEFAULT_MAX_MAP_ENTRIES;
    const rateMap = options.rateMap ?? sharedRateMap;

    const existing = rateMap.get(clientIp);
    if (!existing || existing.resetAt <= now) {
      if (!existing) {
        evictRateMapIfNeeded(rateMap, now, maxMapEntries);
      }
      rateMap.set(clientIp, { count: 1, resetAt: now + windowMs });
    } else {
      existing.count += 1;
      if (existing.count > maxRequests) {
        const retryAfterSecs = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
        return jsonError(429, 'Too Many Requests', {
          'Retry-After': String(retryAfterSecs),
        });
      }
    }
  }

  if (!env.RIOT_API_KEY?.trim()) {
    return jsonError(500, 'Proxy misconfigured: missing RIOT_API_KEY secret');
  }

  const upstreamUrl = `https://${routingHost}.api.riotgames.com${riotPath}${queryCheck.sanitizedSearch}`;
  const cacheableImmutable = isImmutableMatchV5Path(riotPath);
  const edgeCache = cacheableImmutable ? getDefaultWorkerCache(options.cacheStorage) : null;
  const cacheKey = edgeCache ? new Request(upstreamUrl, { method: 'GET' }) : null;

  if (edgeCache && cacheKey) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      const hitHeaders = new Headers(cached.headers);
      hitHeaders.set('X-Proxy-Cache', 'HIT');
      return new Response(cached.body, { status: cached.status, headers: hitHeaders });
    }
  }

  const fetchFn = options.fetchFn ?? fetch;
  const upstreamResp = await fetchFn(upstreamUrl, {
    method: 'GET',
    headers: {
      'X-Riot-Token': env.RIOT_API_KEY.trim(),
      Accept: 'application/json',
    },
  });

  const headers = new Headers();
  headers.set('Content-Type', upstreamResp.headers.get('Content-Type') ?? 'application/json');
  headers.set('Cache-Control', cacheableImmutable && upstreamResp.status === 200 ? 'public, max-age=86400, immutable' : 'no-store');
  for (const name of FORWARDED_RATE_HEADERS) {
    const val = upstreamResp.headers.get(name);
    if (val) headers.set(name, val);
  }

  if (edgeCache && cacheKey && upstreamResp.status === 200) {
    const [respBody, cacheBody] = upstreamResp.body
      ? upstreamResp.body.tee()
      : [null, null];
    const cacheResp = new Response(cacheBody, { status: 200, headers });
    await edgeCache.put(cacheKey, cacheResp);
    headers.set('X-Proxy-Cache', 'MISS');
    return new Response(respBody, { status: 200, headers });
  }

  return new Response(upstreamResp.body, {
    status: upstreamResp.status,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleRiotProxyRequest(request, env);
  },
};
