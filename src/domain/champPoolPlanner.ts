import { ADC_CHAMPIONS } from '../data/adcKnowledgePack';
import { JUNGLE_CHAMPIONS } from '../data/jungleKnowledgePack';
import type { ChampPoolSlot, ChampionPoolPlan } from '../types/coaching';
import type { MatchV5Detail } from '../types/riot';
import { isAdcMatch } from './adc/adcKpis';
import { shrinkWinRate } from './champSelectEngine';
import { isJungleMatch } from './postGameReviewEngine';
import type { CoachedRole } from './roles/types';

export interface PoolChampStatInput {
  championId: number;
  games: number;
  wins: number;
  winRate: number;
}

interface PoolCandidate {
  championId: number;
  championName: string;
  tier: string;
  damageProfile: string;
  hasEngageOrCc: boolean;
  games: number;
  wins: number;
  winRatePct: number;
  shrunkScore: number;
  metaScore: number;
}

function summarizeMatchesByChamp(matches: ReadonlyArray<MatchV5Detail>): Map<number, { games: number; wins: number; name: string }> {
  const map = new Map<number, { games: number; wins: number; name: string }>();
  for (const m of matches) {
    const prev = map.get(m.championId) ?? { games: 0, wins: 0, name: m.championName };
    map.set(m.championId, {
      games: prev.games + 1,
      wins: prev.wins + (m.win ? 1 : 0),
      name: prev.name || m.championName,
    });
  }
  return map;
}

/**
 * Recommends a focused 3-champion climbing pool (`Blind Pick`, `Primary Carry`, `Counter / Flex`)
 * isolated strictly to the active coached role (`jungle` or `bottom`).
 */
export function buildChampionPoolPlan(
  matches: ReadonlyArray<MatchV5Detail>,
  role: CoachedRole,
  personalStats?: Record<number, PoolChampStatInput>
): ChampionPoolPlan {
  const roleMatches = matches.filter((m) =>
    role === 'bottom' ? isAdcMatch(m) : isJungleMatch(m)
  );
  const byChamp = summarizeMatchesByChamp(roleMatches);

  const roster =
    role === 'bottom'
      ? ADC_CHAMPIONS.map((c) => ({
          championId: c.championId,
          championName: c.name,
          tier: c.metaTier,
          damageProfile: c.damageProfile,
          hasEngageOrCc: c.archetype === 'utility' || c.level2Strength >= 8,
          metaScore: c.metaScore,
        }))
      : JUNGLE_CHAMPIONS.map((c) => ({
          championId: c.championId,
          championName: c.name,
          tier: c.metaTier,
          damageProfile: c.damageProfile,
          hasEngageOrCc: c.engageScore >= 7 || c.hardCcScore >= 7,
          metaScore: c.metaScore,
        }));

  const candidates: PoolCandidate[] = roster.map((c) => {
    const fromMatches = byChamp.get(c.championId);
    const fromStat = personalStats?.[c.championId];
    const games = fromMatches?.games ?? fromStat?.games ?? 0;
    const wins = fromMatches?.wins ?? fromStat?.wins ?? 0;
    const shrunk = shrinkWinRate(wins, games, 0.5, 10);
    const rawWr = games > 0 ? Math.round((wins / games) * 100) : Math.round(shrunk * 100);
    return {
      championId: c.championId,
      championName: c.championName,
      tier: c.tier,
      damageProfile: c.damageProfile,
      hasEngageOrCc: c.hasEngageOrCc,
      games,
      wins,
      winRatePct: rawWr,
      shrunkScore: shrunk * 100 + Math.min(8, games * 0.75) + (c.metaScore - 80) * 0.25,
      metaScore: c.metaScore,
    };
  });

  // Sort primarily by comfort + Bayesian-shrunk win rate + meta durability
  const sortedByShrunk = [...candidates].sort((a, b) => b.shrunkScore - a.shrunkScore);
  const primary = sortedByShrunk[0]!;

  // Blind pick prefers solid meta + games played, different from primary when another reliable option exists
  const blindCandidates = [...candidates]
    .filter((c) => c.championId !== primary.championId)
    .sort((a, b) => {
      const aScore = a.metaScore * 0.65 + Math.min(25, a.games * 4) + (a.tier === 'S' ? 8 : a.tier === 'A' ? 4 : 0);
      const bScore = b.metaScore * 0.65 + Math.min(25, b.games * 4) + (b.tier === 'S' ? 8 : b.tier === 'A' ? 4 : 0);
      return bScore - aScore;
    });
  const blind = blindCandidates[0] ?? primary;

  // Counter / Flex covers complementary damage profile (AP vs AD) or utility/engage
  const neededDmg = primary.damageProfile === 'ad' ? 'ap' : 'ad';
  const counterCandidates = [...candidates]
    .filter((c) => c.championId !== primary.championId && c.championId !== blind.championId)
    .sort((a, b) => {
      const aFit =
        (a.damageProfile === neededDmg || a.damageProfile === 'hybrid' ? 14 : 0) +
        (a.hasEngageOrCc ? 6 : 0) +
        a.shrunkScore * 0.7;
      const bFit =
        (b.damageProfile === neededDmg || b.damageProfile === 'hybrid' ? 14 : 0) +
        (b.hasEngageOrCc ? 6 : 0) +
        b.shrunkScore * 0.7;
      return bFit - aFit;
    });
  const flex = counterCandidates[0] ?? blind;

  const toSlot = (
    slot: ChampPoolSlot['slot'],
    cand: PoolCandidate,
    rationale: string
  ): ChampPoolSlot => ({
    slot,
    championId: cand.championId,
    championName: cand.championName,
    tier: cand.tier,
    damageProfile: cand.damageProfile,
    games: cand.games,
    winRatePct: cand.games > 0 ? cand.winRatePct : null,
    rationale,
  });

  const slots: ChampPoolSlot[] = [
    toSlot(
      'Primary Carry',
      primary,
      primary.games >= 3
        ? `Best shrunk impact (${primary.winRatePct}% across ${primary.games} ${role === 'bottom' ? 'ADC' : 'Jungle'} games).`
        : `High-ceiling ${primary.tier}-tier meta carry for consistent solo queue tempo.`
    ),
    toSlot(
      'Blind Pick',
      blind,
      `Safe early draft anchor (${blind.tier}-tier, ${blind.damageProfile.toUpperCase()} profile) with stable matchups.`
    ),
    toSlot(
      'Counter / Flex',
      flex,
      `Covers ${flex.damageProfile.toUpperCase()} damage & draft flex when ${primary.championName} is banned or countered.`
    ),
  ];

  const summary =
    roleMatches.length >= 6
      ? `Built from ${roleMatches.length} recent ${role === 'bottom' ? 'Bot/ADC' : 'Jungle'} games + patch tier reliability.`
      : `Seeded with patch ${role === 'bottom' ? 'Bot/ADC' : 'Jungle'} anchors; plays calibrate automatically after 6+ role games.`;

  return {
    role,
    totalRoleMatches: roleMatches.length,
    slots,
    summary,
  };
}
