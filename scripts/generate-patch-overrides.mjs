#!/usr/bin/env node
/**
 * BetterJungler Offline / CI Patch Override Generator
 *
 * Aggregates high-sample Master+ League-V4 + Match-V5 details + Match-V5 timelines
 * from the official Riot API into role-scoped draft `championOverrides` JSON
 * (`"<championId>:<ROLE>"`) for maintainer review prior to signing with
 * `scripts/sign-patch-pack.mjs`.
 *
 * Note on Riot rate limits: reaching >= 300 games per champion+role typically requires
 * ~3,600+ matches across regions, best run with a Riot Production API key and pacing.
 * `RIOT_API_KEY` is read from env and never hardcoded or shipped in the desktop client.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PLATFORM_TO_REGIONAL = {
  EUW1: 'europe',
  EUN1: 'europe',
  TR1: 'europe',
  RU: 'europe',
  NA1: 'americas',
  BR1: 'americas',
  LA1: 'americas',
  LA2: 'americas',
  KR: 'asia',
  JP1: 'asia',
  OC1: 'sea',
  SG2: 'sea',
  TW2: 'sea',
  VN2: 'sea',
};

const COMPLETED_BOOTS = new Set([
  3006, 3008, 3009, 3010, 3013, 3020, 3047, 3111, 3117, 3158, 3168, 3170, 3171, 3172, 3173, 3174, 3175, 3176,
]);

const EXCLUSIVE_GROUPS_RAW = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'src/data/exclusiveItemGroups.json'), 'utf8')
);
const EXCLUSIVE_ITEM_GROUPS = Object.values(EXCLUSIVE_GROUPS_RAW).map((ids) => new Set(ids));

function conflictsWithAny(candidateId, selectedIds) {
  for (const existingId of selectedIds) {
    if (existingId === candidateId) return true;
    for (const group of EXCLUSIVE_ITEM_GROUPS) {
      if (group.has(candidateId) && group.has(existingId)) return true;
    }
  }
  return false;
}

const EXCLUDED_NON_CORE = new Set([
  1001, 1054, 1055, 1056, 1082, 1083, 1101, 1102, 1103, 2003, 2031, 2033, 2055, 2138, 2139, 2140,
  3340, 3363, 3364,
]);

const SKILL_SLOT_TO_KEY = { 1: 'Q', 2: 'W', 3: 'E', 4: 'R' };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function printHelp() {
  console.log(`Usage: node scripts/generate-patch-overrides.mjs [options]

Options:
  --patch=<x.y.z>            Target League patch (default: latest from Data Dragon)
  --regions=<list>           Comma-separated platforms (default: EUW1,KR,NA1)
  --min-games=<n>            Minimum sample size per champion+role (default: 300)
  --max-players=<n>          Max Master+ players sampled per region (default: 60)
  --matches-per-player=<n>   Matches fetched per player (default: 20)
  --delay-ms=<n>             Minimum delay between Riot API calls in ms (default: 650)
  --out=<path>               Output draft JSON path (default: knowledge/drafts/overrides-<patch>.json)
  --dry-run                  Validate configuration without Riot API calls
  --help                     Show this help text

Environment:
  RIOT_API_KEY               Required outside --dry-run (Production key recommended for full sample runs)
`);
}

function parseArgs(argv) {
  const opts = {
    patch: null,
    regions: ['EUW1', 'KR', 'NA1'],
    minGames: 300,
    maxPlayers: 60,
    matchesPerPlayer: 20,
    delayMs: 650,
    out: null,
    dryRun: false,
    help: false,
  };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg.startsWith('--patch=')) opts.patch = arg.slice('--patch='.length).trim();
    else if (arg.startsWith('--regions=')) {
      opts.regions = arg
        .slice('--regions='.length)
        .split(',')
        .map((r) => r.trim().toUpperCase())
        .filter(Boolean);
    } else if (arg.startsWith('--min-games=')) {
      opts.minGames = Math.max(1, Number.parseInt(arg.slice('--min-games='.length), 10) || 300);
    } else if (arg.startsWith('--max-players=')) {
      opts.maxPlayers = Math.max(1, Number.parseInt(arg.slice('--max-players='.length), 10) || 60);
    } else if (arg.startsWith('--matches-per-player=')) {
      opts.matchesPerPlayer = Math.max(
        1,
        Number.parseInt(arg.slice('--matches-per-player='.length), 10) || 20
      );
    } else if (arg.startsWith('--delay-ms=')) {
      opts.delayMs = Math.max(0, Number.parseInt(arg.slice('--delay-ms='.length), 10) || 650);
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice('--out='.length).trim();
    }
  }
  return opts;
}

function patchMajorMinor(patch) {
  const parts = String(patch ?? '')
    .trim()
    .split('.');
  if (parts.length < 2) return null;
  const maj = Number.parseInt(parts[0], 10);
  const min = Number.parseInt(parts[1], 10);
  if (!Number.isInteger(maj) || !Number.isInteger(min)) return null;
  return `${maj}.${min}`;
}

let lastRequestAt = 0;

async function fetchJson(url, headers = {}, delayMs = 0, maxRetries = 3) {
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (delayMs > 0) {
      const wait = lastRequestAt + delayMs - Date.now();
      if (wait > 0) await sleep(wait);
    }
    lastRequestAt = Date.now();
    const res = await fetch(url, { headers });
    if (res.status === 429 && attempt < maxRetries) {
      const retryAfterSec = Number.parseInt(res.headers.get('retry-after') ?? '3', 10) || 3;
      await sleep(Math.min(30000, retryAfterSec * 1000));
      continue;
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return res.json();
  }
  throw new Error(`Exhausted retries for ${url}`);
}

async function loadDdragonRuneNames(patch) {
  const runeNames = {};
  try {
    const trees = await fetchJson(
      `https://ddragon.leagueoflegends.com/cdn/${encodeURIComponent(patch)}/data/en_US/runesReforged.json`,
      {},
      0
    );
    if (Array.isArray(trees)) {
      for (const tree of trees) {
        if (tree?.id && tree?.name) runeNames[tree.id] = tree.name;
        for (const slot of tree?.slots ?? []) {
          for (const rune of slot?.runes ?? []) {
            if (rune?.id && rune?.name) runeNames[rune.id] = rune.name;
          }
        }
      }
    }
  } catch {
    // Non-fatal fallback
  }
  return runeNames;
}

function deriveSkillMaxOrderFromTimeline(timelineJson, participantId) {
  const frames = timelineJson?.info?.frames ?? [];
  const rankCounts = { Q: 0, W: 0, E: 0 };
  const completedAt = {};
  let seq = 0;

  for (const frame of frames) {
    for (const ev of frame?.events ?? []) {
      if (
        ev?.type === 'SKILL_LEVEL_UP' &&
        ev?.participantId === participantId &&
        ev?.levelUpType === 'NORMAL'
      ) {
        const key = SKILL_SLOT_TO_KEY[ev.skillSlot];
        if (!key || key === 'R') continue;
        seq += 1;
        rankCounts[key] += 1;
        if (rankCounts[key] === 5 && completedAt[key] === undefined) {
          completedAt[key] = seq;
        }
      }
    }
  }

  const ordered = ['Q', 'W', 'E'].sort((a, b) => {
    const ca = completedAt[a] ?? Number.MAX_SAFE_INTEGER;
    const cb = completedAt[b] ?? Number.MAX_SAFE_INTEGER;
    if (ca !== cb) return ca - cb;
    return rankCounts[b] - rankCounts[a];
  });
  return ordered.join('>');
}

function incrementMap(map, key) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function topPicked(map, totalGames, minPickPct = 0.15, minAbsCount = 100) {
  const ranked = [...map.entries()].sort((a, b) => b[1] - a[1]);
  const winner = ranked[0];
  if (!winner) return null;
  const [value, count] = winner;
  if (count / Math.max(1, totalGames) < minPickPct || count < minAbsCount) {
    return null;
  }
  return value;
}

async function resolveTargetPatch(explicitPatch) {
  if (explicitPatch) return explicitPatch;
  const versions = await fetchJson('https://ddragon.leagueoflegends.com/api/versions.json');
  const latest = Array.isArray(versions) ? versions[0] : null;
  if (!latest) throw new Error('Unable to resolve latest Data Dragon patch');
  return latest;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  for (const region of opts.regions) {
    if (!PLATFORM_TO_REGIONAL[region]) {
      throw new Error(`Unsupported Riot platform region: ${region}`);
    }
  }

  const targetPatch = opts.dryRun ? opts.patch ?? '16.23.1' : await resolveTargetPatch(opts.patch);
  const targetMajorMinor = patchMajorMinor(targetPatch);
  if (!targetMajorMinor) {
    throw new Error(`Invalid patch version: ${targetPatch}`);
  }

  const outPath = path.resolve(
    ROOT_DIR,
    opts.out ?? path.join('knowledge', 'drafts', `overrides-${targetPatch}.json`)
  );

  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          targetPatch,
          targetMajorMinor,
          regions: opts.regions,
          minGames: opts.minGames,
          maxPlayers: opts.maxPlayers,
          matchesPerPlayer: opts.matchesPerPlayer,
          delayMs: opts.delayMs,
          minOptionPickPct: 15,
          minOptionAbsCount: 100,
          outPath,
        },
        null,
        2
      )
    );
    return;
  }

  const apiKey = (process.env.RIOT_API_KEY ?? '').trim();
  if (!apiKey) {
    throw new Error('RIOT_API_KEY environment variable is required outside --dry-run');
  }
  const headers = { 'X-Riot-Token': apiKey };
  const runeNamesById = await loadDdragonRuneNames(targetPatch);

  /** @type {Map<string, any>} */
  const buckets = new Map();
  const seenMatches = new Set();

  for (const region of opts.regions) {
    const regional = PLATFORM_TO_REGIONAL[region];
    const host = region.toLowerCase();
    const entries = [];

    for (const tier of ['challengerleagues', 'grandmasterleagues', 'masterleagues']) {
      try {
        const league = await fetchJson(
          `https://${host}.api.riotgames.com/lol/league/v4/${tier}/by-queue/RANKED_SOLO_5x5`,
          headers,
          opts.delayMs
        );
        for (const entry of league?.entries ?? []) {
          if (entry?.puuid) entries.push(entry.puuid);
          if (entries.length >= opts.maxPlayers) break;
        }
      } catch (err) {
        console.warn(`Skipping ${region} ${tier}: ${err.message}`);
      }
      if (entries.length >= opts.maxPlayers) break;
    }

    const matchIds = [];
    for (const puuid of entries) {
      try {
        const ids = await fetchJson(
          `https://${regional}.api.riotgames.com/lol/match/v5/matches/by-puuid/${encodeURIComponent(
            puuid
          )}/ids?queue=420&start=0&count=${opts.matchesPerPlayer}`,
          headers,
          opts.delayMs
        );
        for (const id of ids ?? []) {
          if (!seenMatches.has(id)) {
            seenMatches.add(id);
            matchIds.push(id);
          }
        }
      } catch (err) {
        console.warn(`Match IDs lookup failed on ${region}: ${err.message}`);
      }
    }

    for (const matchId of matchIds) {
      try {
        const detail = await fetchJson(
          `https://${regional}.api.riotgames.com/lol/match/v5/matches/${encodeURIComponent(matchId)}`,
          headers,
          opts.delayMs
        );
        if (patchMajorMinor(detail?.info?.gameVersion) !== targetMajorMinor) continue;
        const timeline = await fetchJson(
          `https://${regional}.api.riotgames.com/lol/match/v5/matches/${encodeURIComponent(
            matchId
          )}/timeline`,
          headers,
          opts.delayMs
        );

        for (const p of detail?.info?.participants ?? []) {
          const role = p?.teamPosition;
          if (role !== 'JUNGLE' && role !== 'BOTTOM') continue;
          const champId = Number(p?.championId ?? 0);
          if (!champId) continue;

          const key = `${champId}:${role}`;
          if (!buckets.has(key)) {
            buckets.set(key, {
              championId: champId,
              championName: p.championName ?? String(champId),
              role,
              games: 0,
              wins: 0,
              itemCounts: new Map(),
              bootCounts: new Map(),
              runeSignatureCounts: new Map(),
              spellPairCounts: new Map(),
              skillMaxCounts: new Map(),
            });
          }
          const b = buckets.get(key);
          b.games += 1;
          if (p.win) b.wins += 1;

          for (let s = 0; s <= 5; s += 1) {
            const itemId = Number(p[`item${s}`] ?? 0);
            if (itemId <= 1000 || EXCLUDED_NON_CORE.has(itemId)) continue;
            if (COMPLETED_BOOTS.has(itemId)) incrementMap(b.bootCounts, itemId);
            else incrementMap(b.itemCounts, itemId);
          }

          const styles = p?.perks?.styles ?? [];
          const statPerks = p?.perks?.statPerks ?? {};
          if (styles.length >= 2) {
            const perkIds = [
              ...(styles[0]?.selections ?? []).map((x) => Number(x.perk ?? 0)),
              ...(styles[1]?.selections ?? []).map((x) => Number(x.perk ?? 0)),
              Number(statPerks.offense ?? 5005),
              Number(statPerks.flex ?? 5008),
              Number(statPerks.defense ?? 5001),
            ];
            if (perkIds.length === 9 && perkIds.every((id) => id > 0)) {
              const runeSig = JSON.stringify({
                primaryStyleId: Number(styles[0]?.style ?? 0),
                subStyleId: Number(styles[1]?.style ?? 0),
                selectedPerkIds: perkIds,
              });
              incrementMap(b.runeSignatureCounts, runeSig);
            }
          }

          const s1 = Number(p.summoner1Id ?? 0);
          const s2 = Number(p.summoner2Id ?? 0);
          if (s1 > 0 && s2 > 0 && s1 !== s2) {
            const pair = [Math.min(s1, s2), Math.max(s1, s2)].join(',');
            incrementMap(b.spellPairCounts, pair);
          }

          const maxOrder = deriveSkillMaxOrderFromTimeline(timeline, p.participantId);
          if (maxOrder) incrementMap(b.skillMaxCounts, maxOrder);
        }
      } catch (err) {
        console.warn(`Match ${matchId} skipped: ${err.message}`);
      }
    }
  }

  /** @type {Record<string, any>} */
  const championOverrides = {};
  for (const b of buckets.values()) {
    if (b.games < opts.minGames) continue;
    const sortedItems = [...b.itemCounts.entries()]
      .filter(([, cnt]) => cnt / b.games >= 0.15 && cnt >= 100)
      .sort((a, c) => c[1] - a[1])
      .map(([id]) => id);
    const coreItemIds = [];
    for (const itemId of sortedItems) {
      if (coreItemIds.length >= 3) break;
      if (!conflictsWithAny(itemId, coreItemIds)) {
        coreItemIds.push(itemId);
      }
    }
    const bootItemId = topPicked(b.bootCounts, b.games, 0.15, 100);
    const bestRuneJson = topPicked(b.runeSignatureCounts, b.games, 0.15, 100);
    const bestSpellStr = topPicked(b.spellPairCounts, b.games, 0.15, 100);
    const bestSkillStr = topPicked(b.skillMaxCounts, b.games, 0.15, 100);

    const override = {
      role: b.role,
      sampleSize: b.games,
      winRatePct: Number(((b.wins / b.games) * 100).toFixed(1)),
    };
    if (coreItemIds.length > 0) override.coreItemIds = coreItemIds;
    if (bootItemId) override.bootItemId = bootItemId;
    if (bestSkillStr) override.skillMaxOrder = bestSkillStr.split('>');
    if (bestSpellStr) override.summonerSpells = bestSpellStr.split(',').map(Number);
    if (bestRuneJson) {
      const parsedRune = JSON.parse(bestRuneJson);
      override.runes = {
        name: `BetterJungler: ${b.championName} (${b.role}) Patch ${targetPatch}`,
        ...parsedRune,
        summaryLabels: parsedRune.selectedPerkIds
          .slice(0, 6)
          .map((id) => runeNamesById[id] ?? `Perk ${id}`),
      };
    }
    championOverrides[`${b.championId}:${b.role}`] = override;
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        patch: targetPatch,
        regions: opts.regions,
        minGames: opts.minGames,
        championOverrides,
      },
      null,
      2
    ),
    'utf8'
  );
  console.log(`Wrote ${Object.keys(championOverrides).length} draft override(s) to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
