export interface WorkerRateLimiter {
  limit(opts: { key: string }): Promise<{ success: boolean }>;
}

export interface DurableObjectStubLike {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

export interface DurableObjectStorageLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

export interface DurableObjectStateLike {
  id?: unknown;
  storage?: DurableObjectStorageLike;
  blockConcurrencyWhile?<T>(callback: () => Promise<T>): Promise<T>;
}

export interface ExecutionContextLike {
  waitUntil?(promise: Promise<unknown>): void;
}

export interface Env {
  RIOT_API_KEY: string;
  ALLOWED_CLIENT?: string;
  PROXY_HMAC_SECRET?: string;
  PROXY_TOKEN_SECRET?: string;
  PROXY_TOKEN_AUDIENCE?: string;
  REVOKED_TOKENS?: string;
  ALLOW_UNKNOWN_CLIENT_IP?: string;
  ALLOW_UNAUTHENTICATED_DEV?: string;
  RIOT_QUOTA_PER_SEC?: string;
  RIOT_QUOTA_PER_2MIN?: string;
  MAX_INSTALL_REQUESTS_PER_DAY?: string;
  RIOT_RATE_LIMITER?: WorkerRateLimiter;
  GLOBAL_RIOT_QUOTA?: DurableObjectNamespaceLike;
}

export interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export interface ProxyHandlerOptions {
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  rateMap?: Map<string, RateLimitEntry>;
  nonceMap?: Map<string, number>;
  maxRequestsPerWindow?: number;
  windowMs?: number;
  maxRateMapEntries?: number;
  cacheStorage?: Cache | null;
  allowMissingClientIp?: boolean;
  ctx?: ExecutionContextLike;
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

export const ALLOWED_ROUTE_PATTERNS: readonly RegExp[] = [
  /^\/riot\/account\/v1\/accounts\/by-riot-id\/[^/?#]{1,144}\/[^/?#]{1,48}$/,
  /^\/lol\/summoner\/v4\/summoners\/by-puuid\/[A-Za-z0-9_-]{4,128}$/,
  /^\/lol\/league\/v4\/entries\/by-summoner\/[A-Za-z0-9_-]{4,128}$/,
  /^\/lol\/league\/v4\/entries\/by-puuid\/[A-Za-z0-9_-]{4,128}$/,
  /^\/lol\/league\/v4\/challengerleagues\/by-queue\/RANKED_SOLO_5x5$/,
  /^\/lol\/champion-mastery\/v4\/champion-masteries\/by-puuid\/[A-Za-z0-9_-]{4,128}\/top$/,
  /^\/lol\/match\/v5\/matches\/by-puuid\/[A-Za-z0-9_-]{4,128}\/ids$/,
  /^\/lol\/match\/v5\/matches\/[A-Z0-9_-]{4,48}(?:\/timeline)?$/i,
  /^\/lol\/status\/v4\/platform-data$/,
];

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
const DEFAULT_RIOT_QUOTA_PER_SEC = 18;
const DEFAULT_RIOT_QUOTA_PER_2MIN = 90;
const DEFAULT_MAX_INSTALL_REQUESTS_PER_DAY = 500;
const TOKEN_PREFIX = 'bj1';
const DEFAULT_INSTALL_TOKEN_TTL_SECS = 30 * 86_400;
const MAX_INSTALL_TOKEN_TTL_SECS = 90 * 86_400;

const sharedRateMap = new Map<string, RateLimitEntry>();
const sharedNonceMap = new Map<string, number>();

function jsonError(status: number, message: string, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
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
    lower.includes('%255c') ||
    lower.includes('%2f') ||
    lower.includes('%252f') ||
    lower.includes('%00') ||
    lower.includes('%2500') ||
    lower.includes('%3f') ||
    lower.includes('%23')
  ) {
    return true;
  }
  try {
    const decodedOnce = decodeURIComponent(rawPath);
    if (decodedOnce.includes('..') || decodedOnce.includes('\\') || decodedOnce.includes('\0')) {
      return true;
    }
    const decodedTwice = decodeURIComponent(decodedOnce);
    if (decodedTwice.includes('..') || decodedTwice.includes('\\') || decodedTwice.includes('\0')) {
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

function recordAndCheckNonce(
  nonceMap: Map<string, number>,
  nonceKey: string,
  nowMs: number,
  ttlMs: number
): boolean {
  for (const [k, exp] of nonceMap) {
    if (exp <= nowMs) {
      nonceMap.delete(k);
    }
  }
  const existingExp = nonceMap.get(nonceKey);
  if (existingExp !== undefined && existingExp > nowMs) {
    return false;
  }
  if (nonceMap.size >= DEFAULT_MAX_MAP_ENTRIES) {
    let earliestKey: string | undefined;
    let earliestExp = Infinity;
    for (const [k, exp] of nonceMap) {
      if (exp < earliestExp) {
        earliestExp = exp;
        earliestKey = k;
      }
    }
    if (earliestKey !== undefined) nonceMap.delete(earliestKey);
  }
  nonceMap.set(nonceKey, nowMs + ttlMs);
  return true;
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

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Compute HMAC-SHA256 request signature for Worker authentication.
 * Signs timestamp, replay nonce, uppercase HTTP method, and canonical path+query.
 */
export async function signProxyRequest(
  secret: string,
  timestampSec: number,
  method: string,
  pathWithQuery: string,
  nonce = ''
): Promise<string> {
  const payload = nonce
    ? `${timestampSec}:${nonce}:${method.toUpperCase()}:${pathWithQuery}`
    : `${timestampSec}:${method.toUpperCase()}:${pathWithQuery}`;
  return hmacSha256Hex(secret, payload);
}

/**
 * Issue a revocable per-install Bearer token backed by `PROXY_TOKEN_SECRET`.
 * Format: `bj1.<installId>.<issuedAtSec>.<expiresAtSec>.<hmacHex>`.
 * Defaults to a 30-day lifetime when `expiresAtSec` is omitted.
 */
export async function issueInstallToken(
  secret: string,
  installId: string,
  issuedAtSec: number,
  expiresAtSec?: number,
  audience?: string
): Promise<string> {
  const cleanId = installId.trim();
  if (!/^[a-z0-9_-]{4,64}$/i.test(cleanId)) {
    throw new Error('installId must be 4-64 alphanumeric, hyphen, or underscore characters');
  }
  const resolvedExp = expiresAtSec ?? issuedAtSec + DEFAULT_INSTALL_TOKEN_TTL_SECS;
  const cleanAud = audience?.trim();
  if (cleanAud) {
    if (!/^[a-z0-9_.:-]{1,64}$/i.test(cleanAud)) {
      throw new Error('audience must be 1-64 URL-safe characters');
    }
    const sig = await hmacSha256Hex(
      secret,
      `${TOKEN_PREFIX}:${cleanId}:${issuedAtSec}:${resolvedExp}:${cleanAud}`
    );
    return `${TOKEN_PREFIX}.${cleanId}.${issuedAtSec}.${resolvedExp}.${cleanAud}.${sig}`;
  }
  const sig = await hmacSha256Hex(
    secret,
    `${TOKEN_PREFIX}:${cleanId}:${issuedAtSec}:${resolvedExp}`
  );
  return `${TOKEN_PREFIX}.${cleanId}.${issuedAtSec}.${resolvedExp}.${sig}`;
}

function parseRevokedSet(raw?: string): Set<string> {
  const set = new Set<string>();
  if (!raw) return set;
  for (const part of raw.split(/[\s,]+/)) {
    const trimmed = part.trim();
    if (trimmed) set.add(trimmed);
  }
  return set;
}

async function verifyInstallBearerToken(
  token: string,
  secret: string,
  revokedSet: Set<string>,
  nowSec: number,
  expectedAudience?: string
): Promise<{ ok: true; installId: string } | { ok: false }> {
  const parts = token.trim().split('.');
  if (parts.length < 5 || parts[0] !== TOKEN_PREFIX) {
    return { ok: false };
  }
  const installId = parts[1];
  const iatRaw = parts[2];
  const expRaw = parts[3];
  const sigHex = parts[parts.length - 1];
  const tokenAud = parts.length > 5 ? parts.slice(4, -1).join('.') : undefined;

  if (!installId || !/^[a-z0-9_-]{4,64}$/i.test(installId)) {
    return { ok: false };
  }
  if (revokedSet.has(installId) || revokedSet.has(token.trim())) {
    return { ok: false };
  }
  const requiredAud = expectedAudience?.trim();
  if (requiredAud && tokenAud !== requiredAud) {
    return { ok: false };
  }
  if (tokenAud !== undefined && !/^[a-z0-9_.:-]{1,64}$/i.test(tokenAud)) {
    return { ok: false };
  }
  const iatSec = Number(iatRaw);
  const expSec = Number(expRaw);
  if (
    !Number.isInteger(iatSec) ||
    iatSec < 0 ||
    iatSec > nowSec + 60 ||
    !Number.isInteger(expSec) ||
    expSec <= 0 ||
    expSec <= iatSec ||
    expSec - iatSec > MAX_INSTALL_TOKEN_TTL_SECS ||
    nowSec > expSec
  ) {
    return { ok: false };
  }
  if (!sigHex || sigHex.length !== 64) {
    return { ok: false };
  }
  const canonicalPayload =
    tokenAud !== undefined
      ? `${TOKEN_PREFIX}:${installId}:${iatSec}:${expSec}:${tokenAud}`
      : `${TOKEN_PREFIX}:${installId}:${iatSec}:${expSec}`;
  const expectedSig = await hmacSha256Hex(secret, canonicalPayload);
  if (!timingSafeHexEqual(sigHex, expectedSig)) {
    return { ok: false };
  }
  return { ok: true, installId };
}

interface AuthResult {
  error: Response | null;
  principalId: string | null;
  nonceKey: string | null;
}

async function authorizeRequest(
  request: Request,
  env: Env,
  pathWithQuery: string,
  nowMs: number,
  nonceMap: Map<string, number>
): Promise<AuthResult> {
  const nowSec = Math.floor(nowMs / 1000);
  const tokenSecret = env.PROXY_TOKEN_SECRET?.trim();
  const hmacSecret = env.PROXY_HMAC_SECRET?.trim();

  if (!tokenSecret && !hmacSecret && env.ALLOW_UNAUTHENTICATED_DEV !== 'true') {
    return {
      error: jsonError(500, 'Proxy misconfigured: authentication secret is required'),
      principalId: null,
      nonceKey: null,
    };
  }

  const authHeader = request.headers.get('Authorization')?.trim() ?? '';
  const hasBearer = authHeader.toLowerCase().startsWith('bearer ');

  if (tokenSecret && hasBearer) {
    const token = authHeader.slice(7).trim();
    const revoked = parseRevokedSet(env.REVOKED_TOKENS);
    const verdict = await verifyInstallBearerToken(
      token,
      tokenSecret,
      revoked,
      nowSec,
      env.PROXY_TOKEN_AUDIENCE
    );
    if (verdict.ok) {
      return { error: null, principalId: `install:${verdict.installId}`, nonceKey: null };
    }
    return {
      error: jsonError(403, 'Forbidden: unauthorized'),
      principalId: null,
      nonceKey: null,
    };
  }

  if (hmacSecret) {
    const tsRaw = request.headers.get('X-App-Timestamp')?.trim() ?? '';
    const sigRaw = request.headers.get('X-App-Signature')?.trim() ?? '';
    const nonce = request.headers.get('X-App-Nonce')?.trim() ?? '';
    const tsSec = Number(tsRaw);
    if (
      nonce.length >= 8 &&
      nonce.length <= 128 &&
      Number.isFinite(tsSec) &&
      Number.isInteger(tsSec) &&
      Math.abs(nowSec - tsSec) <= HMAC_MAX_SKEW_SECS &&
      sigRaw.length === 64
    ) {
      const expected = await signProxyRequest(
        hmacSecret,
        tsSec,
        request.method,
        pathWithQuery,
        nonce
      );
      if (timingSafeHexEqual(sigRaw, expected)) {
        const nonceKey = `${tsSec}:${nonce}`;
        if (!recordAndCheckNonce(nonceMap, nonceKey, nowMs, HMAC_MAX_SKEW_SECS * 1000)) {
          return {
            error: jsonError(403, 'Forbidden: unauthorized'),
            principalId: null,
            nonceKey: null,
          };
        }
        return { error: null, principalId: null, nonceKey };
      }
    }
    return {
      error: jsonError(403, 'Forbidden: unauthorized'),
      principalId: null,
      nonceKey: null,
    };
  }

  if (tokenSecret) {
    return {
      error: jsonError(403, 'Forbidden: unauthorized'),
      principalId: null,
      nonceKey: null,
    };
  }

  const expectedClient = env.ALLOWED_CLIENT ?? 'betterjungler';
  if (request.headers.get('X-App-Client') !== expectedClient) {
    return {
      error: jsonError(403, 'Forbidden: unauthorized'),
      principalId: null,
      nonceKey: null,
    };
  }
  return { error: null, principalId: null, nonceKey: null };
}

/**
 * Global Durable Object coordinating per-region Riot API quota across all POPs
 * plus global replay protection for HMAC request nonces.
 */
export class GlobalRiotQuotaLimiter {
  private readonly secTimestamps: number[] = [];
  private readonly twoMinTimestamps: number[] = [];
  private readonly seenNonces = new Map<string, number>();
  private readonly dailyCounts = new Map<string, { dayKey: string; count: number }>();
  private lastNoncePruneMs = 0;
  private hydrated = false;
  private hydratePromise: Promise<void> | null = null;

  constructor(private readonly state: DurableObjectStateLike, private readonly env: Env) {
    if (this.state.blockConcurrencyWhile) {
      void this.state.blockConcurrencyWhile(() => this.hydrateIfNeeded());
    }
  }

  private async hydrateIfNeeded(): Promise<void> {
    if (this.hydrated) return;
    if (!this.hydratePromise) {
      this.hydratePromise = (async () => {
        const storage = this.state.storage;
        if (storage) {
          const saved = await storage.get<{
            sec?: number[];
            twoMin?: number[];
            nonces?: Array<[string, number]>;
            dailyCounts?: Array<[string, { dayKey: string; count: number }]>;
          }>('quota_state');
          if (saved?.sec?.length) {
            this.secTimestamps.push(...saved.sec);
          }
          if (saved?.twoMin?.length) {
            this.twoMinTimestamps.push(...saved.twoMin);
          }
          if (saved?.nonces?.length) {
            for (const [k, exp] of saved.nonces) {
              if (typeof k === 'string' && typeof exp === 'number' && Number.isFinite(exp)) {
                this.seenNonces.set(k, exp);
              }
            }
          }
          if (saved?.dailyCounts?.length) {
            for (const [k, entry] of saved.dailyCounts) {
              if (typeof k === 'string' && entry && typeof entry.dayKey === 'string' && typeof entry.count === 'number') {
                this.dailyCounts.set(k, entry);
              }
            }
          }
        }
        this.hydrated = true;
      })();
    }
    await this.hydratePromise;
  }

  private pruneStaleState(nowMs: number, todayKey: string): void {
    if (nowMs - this.lastNoncePruneMs >= 60_000 || this.seenNonces.size >= DEFAULT_MAX_MAP_ENTRIES) {
      this.lastNoncePruneMs = nowMs;
      for (const [k, exp] of this.seenNonces) {
        if (exp <= nowMs) {
          this.seenNonces.delete(k);
        }
      }
    }
    for (const [k, entry] of this.dailyCounts) {
      if (entry.dayKey !== todayKey) {
        this.dailyCounts.delete(k);
      }
    }
  }

  private async persistState(nowMs: number, todayKey: string): Promise<void> {
    if (!this.state.storage) return;
    this.pruneStaleState(nowMs, todayKey);
    await this.state.storage.put('quota_state', {
      sec: this.secTimestamps,
      twoMin: this.twoMinTimestamps,
      nonces: Array.from(this.seenNonces.entries()),
      dailyCounts: Array.from(this.dailyCounts.entries()),
    });
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return jsonError(405, 'Method Not Allowed');
    }
    await this.hydrateIfNeeded();

    const body = (await request.json().catch(() => ({}))) as {
      nowMs?: number;
      nonceKey?: string | null;
      nonceOnly?: boolean;
      principalKey?: string | null;
      perSecLimit?: number;
      perTwoMinLimit?: number;
      dailyLimit?: number;
    };
    const nowMs = typeof body.nowMs === 'number' && Number.isFinite(body.nowMs) ? body.nowMs : Date.now();
    const todayKey = new Date(nowMs).toISOString().slice(0, 10);

    const perSecLimit = Math.max(
      1,
      body.perSecLimit ?? (Number(this.env.RIOT_QUOTA_PER_SEC) || DEFAULT_RIOT_QUOTA_PER_SEC)
    );
    const perTwoMinLimit = Math.max(
      1,
      body.perTwoMinLimit ?? (Number(this.env.RIOT_QUOTA_PER_2MIN) || DEFAULT_RIOT_QUOTA_PER_2MIN)
    );
    const dailyLimit = Math.max(
      1,
      body.dailyLimit ?? (Number(this.env.MAX_INSTALL_REQUESTS_PER_DAY) || DEFAULT_MAX_INSTALL_REQUESTS_PER_DAY)
    );

    if (body.nonceKey) {
      if (!recordAndCheckNonce(this.seenNonces, body.nonceKey, nowMs, HMAC_MAX_SKEW_SECS * 1000)) {
        return jsonError(403, 'Forbidden: unauthorized');
      }
    }

    if (body.nonceOnly) {
      if (body.nonceKey) {
        await this.persistState(nowMs, todayKey);
      }
      return new Response(JSON.stringify({ allowed: true }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    if (body.principalKey) {
      const existingDaily = this.dailyCounts.get(body.principalKey);
      const curCount = existingDaily && existingDaily.dayKey === todayKey ? existingDaily.count : 0;
      if (curCount >= dailyLimit) {
        return jsonError(429, 'Per-install daily Riot proxy budget reached', {
          'Retry-After': '3600',
        });
      }
    }

    const secCutoff = nowMs - 1_000;
    while (this.secTimestamps.length > 0 && this.secTimestamps[0]! <= secCutoff) {
      this.secTimestamps.shift();
    }
    const twoMinCutoff = nowMs - 120_000;
    while (this.twoMinTimestamps.length > 0 && this.twoMinTimestamps[0]! <= twoMinCutoff) {
      this.twoMinTimestamps.shift();
    }

    if (this.secTimestamps.length >= perSecLimit) {
      return jsonError(429, 'Global Riot 1s quota reached', { 'Retry-After': '1' });
    }
    if (this.twoMinTimestamps.length >= perTwoMinLimit) {
      const oldest = this.twoMinTimestamps[0] ?? nowMs;
      const retryAfter = Math.max(1, Math.ceil((oldest + 120_000 - nowMs) / 1000));
      return jsonError(429, 'Global Riot 2m quota reached', {
        'Retry-After': String(retryAfter),
      });
    }

    if (body.principalKey) {
      const existingDaily = this.dailyCounts.get(body.principalKey);
      const nextCount =
        existingDaily && existingDaily.dayKey === todayKey ? existingDaily.count + 1 : 1;
      if (this.dailyCounts.size >= DEFAULT_MAX_MAP_ENTRIES) {
        this.pruneStaleState(nowMs, todayKey);
      }
      this.dailyCounts.set(body.principalKey, { dayKey: todayKey, count: nextCount });
    }

    this.secTimestamps.push(nowMs);
    this.twoMinTimestamps.push(nowMs);
    await this.persistState(nowMs, todayKey);
    return new Response(JSON.stringify({ allowed: true }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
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

  const pathAllowed = ALLOWED_ROUTE_PATTERNS.some((pattern) => pattern.test(riotPath));
  if (!pathAllowed) {
    return jsonError(403, 'Forbidden: Riot API path is not allowlisted');
  }

  const queryCheck = validateQueryParams(reqUrl.searchParams);
  if (queryCheck.ok === false) {
    return jsonError(403, `Forbidden: ${'reason' in queryCheck ? queryCheck.reason : 'invalid query'}`);
  }

  const now = (options.nowFn ?? Date.now)();
  const canonicalPathWithQuery = `${reqUrl.pathname}${queryCheck.sanitizedSearch}`;
  const nonceMap = options.nonceMap ?? sharedNonceMap;
  const auth = await authorizeRequest(request, env, canonicalPathWithQuery, now, nonceMap);
  if (auth.error) {
    return auth.error;
  }

  // Trust ONLY Cloudflare's edge-populated CF-Connecting-IP header (never spoofable X-Forwarded-For)
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  if (!cfIp && !options.allowMissingClientIp && env.ALLOW_UNKNOWN_CLIENT_IP !== 'true') {
    return jsonError(403, 'Forbidden: missing Cloudflare CF-Connecting-IP header');
  }
  const rateLimitKey = auth.principalId ?? (cfIp || 'unknown');

  if (env.RIOT_RATE_LIMITER) {
    const verdict = await env.RIOT_RATE_LIMITER.limit({ key: rateLimitKey });
    if (!verdict.success) {
      return jsonError(429, 'Too Many Requests', { 'Retry-After': '60' });
    }
  } else {
    const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    const maxRequests = options.maxRequestsPerWindow ?? DEFAULT_MAX_REQUESTS;
    const maxMapEntries = options.maxRateMapEntries ?? DEFAULT_MAX_MAP_ENTRIES;
    const rateMap = options.rateMap ?? sharedRateMap;

    const existing = rateMap.get(rateLimitKey);
    if (!existing || existing.resetAt <= now) {
      if (!existing) {
        evictRateMapIfNeeded(rateMap, now, maxMapEntries);
      }
      rateMap.set(rateLimitKey, { count: 1, resetAt: now + windowMs });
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
  const quotaStub = env.GLOBAL_RIOT_QUOTA
    ? env.GLOBAL_RIOT_QUOTA.get(env.GLOBAL_RIOT_QUOTA.idFromName(`riot-quota:${routingHost}`))
    : null;

  if (edgeCache && cacheKey) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      if (quotaStub && auth.nonceKey) {
        const nonceResp = await quotaStub.fetch('https://global-quota.internal/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nowMs: now,
            nonceKey: auth.nonceKey,
            nonceOnly: true,
          }),
        });
        if (!nonceResp.ok) {
          return nonceResp;
        }
      }
      const hitHeaders = new Headers(cached.headers);
      hitHeaders.set('X-Proxy-Cache', 'HIT');
      hitHeaders.set('X-Content-Type-Options', 'nosniff');
      return new Response(cached.body, { status: cached.status, headers: hitHeaders });
    }
  }

  if (quotaStub) {
    const quotaResp = await quotaStub.fetch('https://global-quota.internal/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nowMs: now,
        nonceKey: auth.nonceKey,
        principalKey: rateLimitKey,
      }),
    });
    if (!quotaResp.ok) {
      return quotaResp;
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
  headers.set(
    'Cache-Control',
    cacheableImmutable && upstreamResp.status === 200 ? 'public, max-age=86400, immutable' : 'no-store'
  );
  headers.set('X-Content-Type-Options', 'nosniff');
  for (const name of FORWARDED_RATE_HEADERS) {
    const val = upstreamResp.headers.get(name);
    if (val) headers.set(name, val);
  }

  if (edgeCache && cacheKey && upstreamResp.status === 200) {
    const cacheHeaders = new Headers();
    cacheHeaders.set('Content-Type', headers.get('Content-Type') ?? 'application/json');
    cacheHeaders.set('Cache-Control', 'public, max-age=86400, immutable');
    cacheHeaders.set('X-Content-Type-Options', 'nosniff');
    const [respBody, cacheBody] = upstreamResp.body
      ? upstreamResp.body.tee()
      : [null, null];
    const cacheResp = new Response(cacheBody, { status: 200, headers: cacheHeaders });
    const putPromise = edgeCache.put(cacheKey, cacheResp);
    if (options.ctx?.waitUntil) {
      options.ctx.waitUntil(putPromise);
    } else {
      await putPromise;
    }
    headers.set('X-Proxy-Cache', 'MISS');
    return new Response(respBody, { status: 200, headers });
  }

  if (upstreamResp.status === 401 || upstreamResp.status === 403) {
    return jsonError(502, 'Upstream Riot API authorization error');
  }

  return new Response(upstreamResp.body, {
    status: upstreamResp.status,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContextLike): Promise<Response> {
    return handleRiotProxyRequest(request, env, { ctx });
  },
};
