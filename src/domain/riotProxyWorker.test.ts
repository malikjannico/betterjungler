import { describe, expect, it, vi } from 'vitest';
import {
  GlobalRiotQuotaLimiter,
  handleRiotProxyRequest,
  issueInstallToken,
  signProxyRequest,
  type Env,
  type RateLimitEntry,
} from '../../proxy/src/index';

const TEST_ENV: Env = {
  RIOT_API_KEY: 'RGAPI-secret-server-key',
  ALLOWED_CLIENT: 'betterjungler',
  ALLOW_UNAUTHENTICATED_DEV: 'true',
};

function makeRequest(
  path: string,
  init: { method?: string; headers?: Record<string, string>; skipIp?: boolean } = {}
): Request {
  const headers = new Headers(init.headers ?? {});
  if (!('X-App-Client' in (init.headers ?? {}))) {
    headers.set('X-App-Client', 'betterjungler');
  }
  if (!init.skipIp && !headers.has('CF-Connecting-IP')) {
    headers.set('CF-Connecting-IP', '198.51.100.1');
  }
  return new Request(`https://proxy.example.workers.dev${path}`, {
    method: init.method ?? 'GET',
    headers,
  });
}

describe('Cloudflare Worker Riot API Proxy', () => {
  it('enforces X-App-Client header, GET-only method, and fail-closed CF-Connecting-IP', async () => {
    const rateMap = new Map<string, RateLimitEntry>();
    const fetchSpy = vi.fn();

    const noHeaderReq = new Request('https://proxy.example.workers.dev/euw1/lol/status/v4/platform-data', {
      headers: { 'CF-Connecting-IP': '198.51.100.1' },
    });
    const missingHeaderRes = await handleRiotProxyRequest(noHeaderReq, TEST_ENV, {
      fetchFn: fetchSpy,
      rateMap,
    });
    expect(missingHeaderRes.status).toBe(403);

    const missingIpRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        skipIp: true,
        headers: { 'X-Forwarded-For': '9.9.9.9' },
      }),
      TEST_ENV,
      { fetchFn: fetchSpy, rateMap }
    );
    expect(missingIpRes.status).toBe(403);

    const wrongHeaderRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { 'X-App-Client': 'other-app' },
      }),
      TEST_ENV,
      { fetchFn: fetchSpy, rateMap }
    );
    expect(wrongHeaderRes.status).toBe(403);

    const postRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', { method: 'POST' }),
      TEST_ENV,
      { fetchFn: fetchSpy, rateMap }
    );
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('Allow')).toBe('GET');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('verifies HMAC v2 signatures including query params and blocks replay nonces', async () => {
    const secret = 'test-hmac-secret-value';
    const envWithHmac: Env = { ...TEST_ENV, PROXY_HMAC_SECRET: secret };
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const pathWithQuery = '/europe/lol/match/v5/matches/by-puuid/abc-123/ids?count=5';
    const nonce = 'nonce-abc-123456';
    const validSig = await signProxyRequest(secret, nowSec, 'GET', pathWithQuery, nonce);
    const fetchSpy = vi.fn().mockImplementation(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
    );
    const nonceMap = new Map<string, number>();

    const okRes = await handleRiotProxyRequest(
      makeRequest(pathWithQuery, {
        headers: {
          'X-App-Timestamp': String(nowSec),
          'X-App-Nonce': nonce,
          'X-App-Signature': validSig,
        },
      }),
      envWithHmac,
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map(), nonceMap }
    );
    expect(okRes.status).toBe(200);

    // Same nonce/signature replayed is rejected
    const replayRes = await handleRiotProxyRequest(
      makeRequest(pathWithQuery, {
        headers: {
          'X-App-Timestamp': String(nowSec),
          'X-App-Nonce': nonce,
          'X-App-Signature': validSig,
        },
      }),
      envWithHmac,
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map(), nonceMap }
    );
    expect(replayRes.status).toBe(403);

    // Tampered query string invalidates HMAC
    const tamperedQueryRes = await handleRiotProxyRequest(
      makeRequest('/europe/lol/match/v5/matches/by-puuid/abc-123/ids?count=10', {
        headers: {
          'X-App-Timestamp': String(nowSec),
          'X-App-Nonce': 'nonce-fresh-99999',
          'X-App-Signature': validSig,
        },
      }),
      envWithHmac,
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map(), nonceMap }
    );
    expect(tamperedQueryRes.status).toBe(403);

    const expiredRes = await handleRiotProxyRequest(
      makeRequest(pathWithQuery, {
        headers: {
          'X-App-Timestamp': String(nowSec - 600),
          'X-App-Nonce': 'nonce-expired-111',
          'X-App-Signature': await signProxyRequest(
            secret,
            nowSec - 600,
            'GET',
            pathWithQuery,
            'nonce-expired-111'
          ),
        },
      }),
      envWithHmac,
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map(), nonceMap }
    );
    expect(expiredRes.status).toBe(403);
  });

  it('validates revocable per-install Bearer tokens and enforces expiry/revocation', async () => {
    const tokenSecret = 'install-signing-secret-v1';
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const validToken = await issueInstallToken(tokenSecret, 'desktop_install_01', nowSec - 60, nowSec + 3600);
    const expiredToken = await issueInstallToken(tokenSecret, 'desktop_install_02', nowSec - 7200, nowSec - 10);
    const fetchSpy = vi.fn().mockImplementation(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
    );

    const envWithTokens: Env = {
      ...TEST_ENV,
      PROXY_TOKEN_SECRET: tokenSecret,
      REVOKED_TOKENS: 'desktop_install_revoked',
    };

    const okRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { Authorization: `Bearer ${validToken}` },
      }),
      envWithTokens,
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map() }
    );
    expect(okRes.status).toBe(200);

    const expiredRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { Authorization: `Bearer ${expiredToken}` },
      }),
      envWithTokens,
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map() }
    );
    expect(expiredRes.status).toBe(403);

    const revokedToken = await issueInstallToken(tokenSecret, 'desktop_install_revoked', nowSec - 10, nowSec + 3600);
    const revokedRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { Authorization: `Bearer ${revokedToken}` },
      }),
      envWithTokens,
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map() }
    );
    expect(revokedRes.status).toBe(403);
  });

  it('rejects non-positive expiry, TTL > 90d, bad audience, and persists DO nonces across evictions', async () => {
    const tokenSecret = 'install-signing-secret-v3';
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const fetchSpy = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 })
    );

    const zeroExpToken = await issueInstallToken(tokenSecret, 'desktop_zero_exp', nowSec - 10, 0);
    const tooLongToken = await issueInstallToken(
      tokenSecret,
      'desktop_long_ttl',
      nowSec,
      nowSec + 91 * 86_400
    );
    const audGoodToken = await issueInstallToken(
      tokenSecret,
      'desktop_aud_ok',
      nowSec - 10,
      nowSec + 3600,
      'betterjungler-prod'
    );
    const audBadToken = await issueInstallToken(
      tokenSecret,
      'desktop_aud_bad',
      nowSec - 10,
      nowSec + 3600,
      'other-audience'
    );
    const envAud: Env = {
      ...TEST_ENV,
      PROXY_TOKEN_SECRET: tokenSecret,
      PROXY_TOKEN_AUDIENCE: 'betterjungler-prod',
    };

    for (const badTok of [zeroExpToken, tooLongToken, audBadToken]) {
      const r = await handleRiotProxyRequest(
        makeRequest('/euw1/lol/status/v4/platform-data', {
          headers: { Authorization: `Bearer ${badTok}` },
        }),
        envAud,
        { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map() }
      );
      expect(r.status).toBe(403);
    }

    const goodAudRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { Authorization: `Bearer ${audGoodToken}` },
      }),
      envAud,
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map() }
    );
    expect(goodAudRes.status).toBe(200);

    // Tightened route regex rejects invalid trailing segments
    const badExtraSegment = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/summoner/v4/summoners/by-puuid/abc-123/extra-seg'),
      TEST_ENV,
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map() }
    );
    expect(badExtraSegment.status).toBe(403);

    // Durable Object persists seenNonces across instance eviction
    const backingStore = new Map<string, unknown>();
    const storageMock = {
      get: async <T = unknown>(key: string) => backingStore.get(key) as T | undefined,
      put: async (key: string, value: unknown) => {
        backingStore.set(key, value);
      },
    };
    const doEnv: Env = {
      RIOT_API_KEY: 'unused',
      RIOT_QUOTA_PER_SEC: '10',
      RIOT_QUOTA_PER_2MIN: '100',
    };
    const do1 = new GlobalRiotQuotaLimiter({ storage: storageMock }, doEnv);
    const firstDoResp = await do1.fetch(
      new Request('https://global-quota.internal/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nowMs, nonceKey: 'ts:persist-nonce-1', nonceOnly: true }),
      })
    );
    expect(firstDoResp.status).toBe(200);

    const do2 = new GlobalRiotQuotaLimiter({ storage: storageMock }, doEnv);
    const replayDoResp = await do2.fetch(
      new Request('https://global-quota.internal/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nowMs: nowMs + 1000, nonceKey: 'ts:persist-nonce-1', nonceOnly: true }),
      })
    );
    expect(replayDoResp.status).toBe(403);
  });

  it('coordinates edge-wide quota via GlobalRiotQuotaLimiter Durable Object', async () => {
    const quotaObj = new GlobalRiotQuotaLimiter(
      {},
      {
        RIOT_API_KEY: 'unused',
        RIOT_QUOTA_PER_SEC: '2',
        RIOT_QUOTA_PER_2MIN: '10',
      }
    );
    const quotaNames: string[] = [];
    const envWithDo: Env = {
      ...TEST_ENV,
      GLOBAL_RIOT_QUOTA: {
        idFromName: (name) => {
          quotaNames.push(name);
          return name;
        },
        get: () => ({
          fetch: (input, init) => quotaObj.fetch(new Request(input, init)),
        }),
      },
    };
    const fetchSpy = vi.fn().mockImplementation(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
    );
    const nowMs = 1_700_000_000_000;

    const r1 = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { 'CF-Connecting-IP': '10.0.0.1' },
      }),
      envWithDo,
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map() }
    );
    const r2 = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { 'CF-Connecting-IP': '10.0.0.2' },
      }),
      envWithDo,
      { fetchFn: fetchSpy, nowFn: () => nowMs + 100, rateMap: new Map() }
    );
    const r3 = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { 'CF-Connecting-IP': '10.0.0.3' },
      }),
      envWithDo,
      { fetchFn: fetchSpy, nowFn: () => nowMs + 200, rateMap: new Map() }
    );

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.headers.get('Retry-After')).toBe('1');
    expect(quotaNames[0]).toBe('riot-quota:euw1');
  });

  it('rejects disallowed hosts, disallowed path prefixes, traversal attempts, and unallowlisted query params', async () => {
    const rateMap = new Map<string, RateLimitEntry>();
    const fetchSpy = vi.fn();

    const badPaths = [
      '/',
      '/euw1',
      '/euw1/',
      '/evil/lol/status/v4/platform-data',
      '/euw1/lol/clash/v1/tournaments',
      '/euw1/lol/match/v5/../status/v4/platform-data',
      '/euw1/lol/status/%2e%2e/platform-data',
      '/euw1/lol/status/%252e%252e/platform-data',
      '/euw1/lol/status/v4%5cplatform-data',
      '/euw1/lol/status/v4/platform-data/extra',
      '/euw1/lol/league/v4/challengerleagues/by-queue/RANKED_FLEX_SR',
      '/europe/lol/match/v5/matches/by-puuid/abc-123/ids?count=100',
      '/europe/lol/match/v5/matches/by-puuid/abc-123/ids?evil=1',
    ];

    for (const p of badPaths) {
      const res = await handleRiotProxyRequest(makeRequest(p), TEST_ENV, {
        fetchFn: fetchSpy,
        rateMap,
      });
      expect(res.status, `Expected 403 for ${p}`).toBe(403);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('allows Ranked Solo Challenger and Champion Mastery endpoints via proxy', async () => {
    const rateMap = new Map<string, RateLimitEntry>();
    const fetchSpy = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 })
    );

    const challengerRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/league/v4/challengerleagues/by-queue/RANKED_SOLO_5x5'),
      TEST_ENV,
      { fetchFn: fetchSpy, rateMap }
    );
    expect(challengerRes.status).toBe(200);

    const masteryRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/champion-mastery/v4/champion-masteries/by-puuid/abc-123/top?count=8'),
      TEST_ENV,
      { fetchFn: fetchSpy, rateMap }
    );
    expect(masteryRes.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('forwards all Riot rate-limit headers and never leaks the API key', async () => {
    const rateMap = new Map<string, RateLimitEntry>();
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'EUW1' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': '7',
          'X-App-Rate-Limit': '20:1,100:120',
          'X-App-Rate-Limit-Count': '1:1,1:120',
          'X-Method-Rate-Limit': '500:10',
          'X-Method-Rate-Limit-Count': '2:10',
          'X-Rate-Limit-Type': 'application',
        },
      })
    );

    const res = await handleRiotProxyRequest(
      makeRequest('/europe/lol/match/v5/matches/by-puuid/abc-123/ids?queue=420&start=0&count=5'),
      TEST_ENV,
      { fetchFn: fetchSpy, rateMap }
    );

    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [targetUrl, init] = fetchSpy.mock.calls[0]!;
    expect(targetUrl).toBe(
      'https://europe.api.riotgames.com/lol/match/v5/matches/by-puuid/abc-123/ids?queue=420&start=0&count=5'
    );
    const sentHeaders = init.headers as Record<string, string>;
    expect(sentHeaders['X-Riot-Token']).toBe('RGAPI-secret-server-key');
    const bodyText = await res.text();
    expect(bodyText).not.toContain('RGAPI-secret-server-key');
    expect(res.headers.get('Retry-After')).toBe('7');
    expect(res.headers.get('X-App-Rate-Limit')).toBe('20:1,100:120');
    expect(res.headers.get('X-App-Rate-Limit-Count')).toBe('1:1,1:120');
    expect(res.headers.get('X-Method-Rate-Limit')).toBe('500:10');
    expect(res.headers.get('X-Method-Rate-Limit-Count')).toBe('2:10');
    expect(res.headers.get('X-Rate-Limit-Type')).toBe('application');
  });

  it('uses native RIOT_RATE_LIMITER binding and ignores spoofable X-Forwarded-For', async () => {
    const seenKeys: string[] = [];
    const envWithLimiter: Env = {
      ...TEST_ENV,
      RIOT_RATE_LIMITER: {
        limit: async ({ key }) => {
          seenKeys.push(key);
          return { success: seenKeys.length <= 1 };
        },
      },
    };
    const fetchSpy = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const first = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        skipIp: true,
        headers: { 'X-App-Client': 'betterjungler', 'X-Forwarded-For': '9.9.9.9' },
      }),
      envWithLimiter,
      { fetchFn: fetchSpy, allowMissingClientIp: true }
    );
    expect(first.status).toBe(200);
    expect(seenKeys[0]).toBe('unknown');

    const second = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { 'X-App-Client': 'betterjungler', 'CF-Connecting-IP': '1.2.3.4' },
      }),
      envWithLimiter,
      { fetchFn: fetchSpy }
    );
    expect(second.status).toBe(429);
    expect(seenKeys[1]).toBe('1.2.3.4');
  });

  it('enforces bounded per-IP sliding-window rate limiting and evicts stale/overflow entries', async () => {
    const rateMap = new Map<string, RateLimitEntry>();
    let now = 1_000_000;
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 })
    );

    for (let i = 0; i < 2; i += 1) {
      const okRes = await handleRiotProxyRequest(
        makeRequest('/euw1/lol/status/v4/platform-data', {
          headers: { 'X-App-Client': 'betterjungler', 'CF-Connecting-IP': '1.2.3.4' },
        }),
        TEST_ENV,
        {
          fetchFn: fetchSpy,
          nowFn: () => now,
          rateMap,
          maxRequestsPerWindow: 2,
          windowMs: 10_000,
          maxRateMapEntries: 2,
        }
      );
      expect(okRes.status).toBe(200);
    }

    const limitedRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { 'X-App-Client': 'betterjungler', 'CF-Connecting-IP': '1.2.3.4' },
      }),
      TEST_ENV,
      {
        fetchFn: fetchSpy,
        nowFn: () => now,
        rateMap,
        maxRequestsPerWindow: 2,
        windowMs: 10_000,
        maxRateMapEntries: 2,
      }
    );
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.headers.get('Retry-After')).toBe('10');

    await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { 'X-App-Client': 'betterjungler', 'CF-Connecting-IP': '5.6.7.8' },
      }),
      TEST_ENV,
      {
        fetchFn: fetchSpy,
        nowFn: () => now,
        rateMap,
        maxRequestsPerWindow: 2,
        windowMs: 10_000,
        maxRateMapEntries: 2,
      }
    );
    expect(rateMap.size).toBe(2);

    now += 10_001;
    await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { 'X-App-Client': 'betterjungler', 'CF-Connecting-IP': '9.9.9.9' },
      }),
      TEST_ENV,
      {
        fetchFn: fetchSpy,
        nowFn: () => now,
        rateMap,
        maxRequestsPerWindow: 2,
        windowMs: 10_000,
        maxRateMapEntries: 2,
      }
    );
    expect(rateMap.size).toBeLessThanOrEqual(2);
  });

  it('fails closed without auth secrets, rejects future iatSec, defaults 30d expiry, strips cached rate headers, and validates nosniff', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ match: 'EUW1_1' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-App-Rate-Limit': '20:1,100:120',
          'X-App-Rate-Limit-Count': '1:1,1:120',
        },
      })
    );

    // 1. Fails closed when neither PROXY_TOKEN_SECRET nor PROXY_HMAC_SECRET is configured
    const unconfiguredRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data'),
      { RIOT_API_KEY: 'RGAPI-secret-server-key' },
      { fetchFn: fetchSpy, rateMap: new Map() }
    );
    expect(unconfiguredRes.status).toBe(500);
    expect(unconfiguredRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    // 2. issueInstallToken defaults to 30-day TTL and future iatSec > now + 60 is rejected
    const tokenSecret = 'install-signing-secret-v2';
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const defaultToken = await issueInstallToken(tokenSecret, 'desktop_default_30d', nowSec);
    const parts = defaultToken.split('.');
    expect(Number(parts[3]) - Number(parts[2])).toBe(30 * 86_400);

    const futureToken = await issueInstallToken(tokenSecret, 'desktop_future', nowSec + 120, nowSec + 3600);
    const futureRes = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { Authorization: `Bearer ${futureToken}` },
      }),
      { ...TEST_ENV, PROXY_TOKEN_SECRET: tokenSecret },
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map() }
    );
    expect(futureRes.status).toBe(403);
    expect(await futureRes.text()).not.toContain('expired');

    // 3. Immutable match-v5 caching strips forwarded rate-limit headers before edgeCache.put and supports ctx.waitUntil
    const store = new Map<string, Response>();
    const waitUntilPromises: Promise<unknown>[] = [];
    const fakeCache = {
      match: async (req: RequestInfo | URL) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
        return store.get(key)?.clone();
      },
      put: async (req: RequestInfo | URL, resp: Response) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
        store.set(key, resp.clone());
      },
    } as unknown as Cache;

    const missRes = await handleRiotProxyRequest(
      makeRequest('/europe/lol/match/v5/matches/EUW1_123456'),
      TEST_ENV,
      {
        fetchFn: fetchSpy,
        nowFn: () => nowMs,
        rateMap: new Map(),
        cacheStorage: fakeCache,
        ctx: {
          waitUntil: (p) => {
            waitUntilPromises.push(p);
          },
        },
      }
    );
    expect(missRes.status).toBe(200);
    expect(missRes.headers.get('X-Proxy-Cache')).toBe('MISS');
    expect(missRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(missRes.headers.get('X-App-Rate-Limit')).toBe('20:1,100:120');
    await Promise.all(waitUntilPromises);

    const hitRes = await handleRiotProxyRequest(
      makeRequest('/europe/lol/match/v5/matches/EUW1_123456'),
      TEST_ENV,
      {
        fetchFn: fetchSpy,
        nowFn: () => nowMs,
        rateMap: new Map(),
        cacheStorage: fakeCache,
      }
    );
    expect(hitRes.status).toBe(200);
    expect(hitRes.headers.get('X-Proxy-Cache')).toBe('HIT');
    expect(hitRes.headers.get('X-App-Rate-Limit')).toBeNull();
    expect(hitRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('supports dotted token audiences, blocks encoded slash/null paths, sanitizes 401/403, and enforces daily DO quota', async () => {
    const tokenSecret = 'super-secret-token-key';
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const dottedAudToken = await issueInstallToken(
      tokenSecret,
      'desktop_99',
      nowSec - 10,
      nowSec + 3600,
      'proxy.betterjungler.dev'
    );
    const fetchSpy = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ status: { message: 'Forbidden RGAPI-leak' } }), { status: 403 })
    );

    // Dotted audience verifies and upstream 403 is sanitized
    const sanitizedRes = await handleRiotProxyRequest(
      makeRequest('/europe/riot/account/v1/accounts/by-riot-id/%E9%BE%8D%E7%A5%9E%E3%82%B8%E3%83%A3%E3%83%B3%E3%82%B0%E3%83%A9%E3%83%BC/EUW1', {
        headers: { Authorization: `Bearer ${dottedAudToken}` },
      }),
      {
        ...TEST_ENV,
        PROXY_TOKEN_SECRET: tokenSecret,
        PROXY_TOKEN_AUDIENCE: 'proxy.betterjungler.dev',
      },
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map() }
    );
    expect(sanitizedRes.status).toBe(502);
    const sanitizedBody = await sanitizedRes.text();
    expect(sanitizedBody).not.toContain('RGAPI');

    // Encoded slash and null byte are blocked
    const slashRes = await handleRiotProxyRequest(
      makeRequest('/europe/riot/account/v1/accounts/by-riot-id/foo%2Fbar/EUW1', {
        headers: { Authorization: `Bearer ${dottedAudToken}` },
      }),
      {
        ...TEST_ENV,
        PROXY_TOKEN_SECRET: tokenSecret,
        PROXY_TOKEN_AUDIENCE: 'proxy.betterjungler.dev',
      },
      { fetchFn: fetchSpy, nowFn: () => nowMs, rateMap: new Map() }
    );
    expect(slashRes.status).toBe(403);

    // Per-install daily DO budget rejects excessive traffic
    const doState = { storage: undefined };
    const limiter = new GlobalRiotQuotaLimiter(doState, {
      ...TEST_ENV,
      MAX_INSTALL_REQUESTS_PER_DAY: '2',
    });
    const doEnv: Env = {
      ...TEST_ENV,
      PROXY_TOKEN_SECRET: tokenSecret,
      PROXY_TOKEN_AUDIENCE: 'proxy.betterjungler.dev',
      GLOBAL_RIOT_QUOTA: {
        idFromName: () => 'global',
        get: () => ({ fetch: (input, init) => limiter.fetch(new Request(input, init)) }),
      },
    };
    const okFetch = vi.fn().mockImplementation(async () => new Response('{}', { status: 200 }));
    for (let i = 0; i < 2; i += 1) {
      const r = await handleRiotProxyRequest(
        makeRequest('/euw1/lol/status/v4/platform-data', {
          headers: { Authorization: `Bearer ${dottedAudToken}` },
        }),
        doEnv,
        { fetchFn: okFetch, nowFn: () => nowMs + i * 1100, rateMap: new Map() }
      );
      expect(r.status).toBe(200);
    }
    const capped = await handleRiotProxyRequest(
      makeRequest('/euw1/lol/status/v4/platform-data', {
        headers: { Authorization: `Bearer ${dottedAudToken}` },
      }),
      doEnv,
      { fetchFn: okFetch, nowFn: () => nowMs + 3000, rateMap: new Map() }
    );
    expect(capped.status).toBe(429);
  });
});
