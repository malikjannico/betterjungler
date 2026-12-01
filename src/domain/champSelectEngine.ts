import { JUNGLE_CHAMPIONS, getChampionMeta } from '../data/jungleKnowledgePack';
import { isSamePatchMajorMinor } from './patchKnowledgeEngine';
import type {
  ChampSelectRecommendation,
  ChampionTierOverride,
  HighEloMetaSnapshot,
  JungleChampionProfile,
  TeamCompAnalysis,
} from '../types/coaching';
import type { ChampSelectPlayerSlot, LcuChampSelectSession } from '../types/riot';

/**
 * Enforces Riot Champ Select anonymity rules:
 * - Allies in Ranked Solo/Duo mask non-local, non-party summoners.
 * - Enemies are ALWAYS masked as "Enemy 1..5" across ALL queues.
 */
export function sanitizeChampSelectSession(
  session: LcuChampSelectSession
): LcuChampSelectSession {
  const maskAllySlot = (
    slot: ChampSelectPlayerSlot,
    index: number
  ): ChampSelectPlayerSlot => {
    const keepRealName =
      !session.isRankedSoloDuo || slot.isLocalPlayer || slot.isPartyMember;
    return {
      ...slot,
      displayName: keepRealName ? slot.displayName : `Ally ${index + 1}`,
    };
  };

  return {
    ...session,
    myTeam: session.myTeam.map((slot, idx) => maskAllySlot(slot, idx)),
    theirTeam: session.theirTeam.map((slot, idx) => ({
      ...slot,
      displayName: `Enemy ${idx + 1}`,
    })),
  };
}

export function analyzeTeamComposition(championIds: number[]): TeamCompAnalysis {
  const picked = championIds.filter((id) => id > 0).map(getChampionMeta);

  let adScore = 0;
  let apScore = 0;
  let engageScore = 0;
  let ccScore = 0;
  let frontlineScore = 0;
  let earlyPower = 0;
  let latePower = 0;

  for (const champ of picked) {
    if (champ.damageProfile === 'ad') adScore += 2;
    else if (champ.damageProfile === 'ap') apScore += 2;
    else if (champ.damageProfile === 'hybrid') {
      adScore += 1;
      apScore += 1;
    } else {
      frontlineScore += 1;
    }

    engageScore += champ.engageScore;
    ccScore += champ.hardCcScore;
    frontlineScore += champ.frontlineScore;

    if (champ.powerSpike === 'early') earlyPower += 2;
    else if (champ.powerSpike === 'mid') {
      earlyPower += 1;
      latePower += 1;
    } else {
      latePower += 2;
    }
  }

  const count = Math.max(picked.length, 1);
  const avgEngage = Math.round((engageScore / count) * 10) / 10;
  const avgCc = Math.round((ccScore / count) * 10) / 10;
  const avgFrontline = Math.round((frontlineScore / count) * 10) / 10;

  const gaps: string[] = [];
  const strengths: string[] = [];

  if (picked.length >= 2 && apScore === 0) gaps.push('Needs AP threat (full AD risk)');
  if (picked.length >= 2 && adScore === 0) gaps.push('Needs AD threat (full AP risk)');
  if (picked.length >= 2 && frontlineScore < 10) gaps.push('Lacks reliable frontline');
  if (picked.length >= 2 && engageScore < 11) gaps.push('Lacks primary engage');
  if (picked.length >= 2 && ccScore < 10) gaps.push('Low hard crowd control');

  if (apScore >= 2 && adScore >= 2) strengths.push('Balanced AD/AP damage split');
  if (engageScore >= 22) strengths.push('Strong teamfight engage');
  if (ccScore >= 22) strengths.push('High pick & lockdown CC');
  if (frontlineScore >= 20) strengths.push('Durable frontline');
  if (earlyPower > latePower + 1) strengths.push('Early skirmish priority');
  if (latePower > earlyPower + 1) strengths.push('High late-game scaling');

  let archetype: TeamCompAnalysis['archetype'] = 'Skirmish & Split-Push';
  if (frontlineScore >= 22 && engageScore >= 22) {
    archetype = 'Front-to-Back Teamfight';
  } else if (engageScore >= 20 && latePower <= earlyPower + 1) {
    archetype = 'Dive & Pick';
  } else if (earlyPower >= latePower + 2) {
    archetype = 'Early Snowball';
  } else if (latePower >= earlyPower + 2) {
    archetype = 'Scaling Siege / Control';
  }

  return {
    adScore,
    apScore,
    engageScore: avgEngage,
    ccScore: avgCc,
    frontlineScore: avgFrontline,
    earlyPower,
    latePower,
    archetype,
    gaps,
    strengths,
  };
}

export interface PersonalChampRecord {
  games: number;
  wins: number;
}

export interface RecommendJungleInput {
  allyChampionIds: number[];
  enemyChampionIds: number[];
  bannedChampionIds: number[];
  enemyJunglerId?: number;
  masteryChampionIds?: number[];
  highEloMeta?: HighEloMetaSnapshot | null;
  patchVersion?: string;
  personalStats?: Record<number, PersonalChampRecord>;
  metaTierOverrides?: ChampionTierOverride[];
}

/**
 * Aggregates personal ranked wins and games per champion from cached Match-V5 history.
 */
export function computePersonalChampStats(
  matches: ReadonlyArray<{ championId: number; win: boolean }>
): Record<number, PersonalChampRecord> {
  const map: Record<number, PersonalChampRecord> = {};
  for (const m of matches) {
    if (!m.championId || m.championId <= 0) continue;
    const prev = map[m.championId] ?? { games: 0, wins: 0 };
    map[m.championId] = {
      games: prev.games + 1,
      wins: prev.wins + (m.win ? 1 : 0),
    };
  }
  return map;
}

/** Champions frequently flexed into top/mid/support as well as jungle. */
const FLEX_JUNGLE_IDS: ReadonlySet<number> = new Set([
  24, // Jax
  25, // Morgana
  57, // Maokai
  63, // Brand
  68, // Rumble
  78, // Poppy
  79, // Gragas
  80, // Pantheon
  82, // Mordekaiser
  91, // Talon
  122, // Darius
  143, // Zyra
  238, // Zed
  245, // Ekko
  517, // Sylas
  887, // Gwen
  950, // Naafiri
]);

export function inferEnemyJunglerId(
  slots: ChampSelectPlayerSlot[]
): number | undefined {
  const byPos = slots.find(
    (s) => s.assignedPosition === 'jungle' && s.championId > 0
  );
  if (byPos) return byPos.championId;
  const bySmite = slots.find(
    (s) => (s.spell1Id === 11 || s.spell2Id === 11) && s.championId > 0
  );
  if (bySmite) return bySmite.championId;

  // In Ranked Solo/Duo, Riot hides enemy roles and spells during Champ Select.
  // Prefer a sole dedicated jungler over multi-role flex picks when multiple pool champs appear.
  const junglePoolIds = new Set(JUNGLE_CHAMPIONS.map((c) => c.championId));
  const candidates = slots.filter(
    (s) => s.championId > 0 && junglePoolIds.has(s.championId)
  );
  if (candidates.length === 1) return candidates[0]?.championId;
  const dedicated = candidates.filter((s) => !FLEX_JUNGLE_IDS.has(s.championId));
  return dedicated.length === 1 ? dedicated[0]?.championId : undefined;
}

export interface ScoreChampionContext {
  allyIds: number[];
  enemyIds: number[];
  enemyJunglerId?: number;
  masterySet: Set<number>;
  highEloMeta?: HighEloMetaSnapshot | null;
  patchVersion?: string;
  personalStats?: Record<number, PersonalChampRecord>;
  baselinePersonalWr?: number;
  metaTierOverrides?: ChampionTierOverride[];
}

/**
 * Beta-Binomial shrinkage helper smoothing small-sample win rates toward a prior mean.
 */
export function shrinkWinRate(
  wins: number,
  games: number,
  priorMean = 0.5,
  priorWeight = 12
): number {
  if (games <= 0) return priorMean;
  return (wins + priorWeight * priorMean) / (games + priorWeight);
}

/**
 * Scores an individual jungle champion against draft context, team needs, enemy jungle
 * matchup, ally synergy, High-Elo Meta Pack stats, and Bayesian-shrunk personal win rate.
 */
export function scoreChampion(
  jungler: JungleChampionProfile,
  ctx: ScoreChampionContext
): ChampSelectRecommendation {
  const allyTeamWithoutPlayer = ctx.allyIds.filter((id) => id > 0);
  const allyAnalysis = analyzeTeamComposition(allyTeamWithoutPlayer);
  const enemyAnalysis = analyzeTeamComposition(ctx.enemyIds);

  const needsAp = allyAnalysis.apScore === 0 && allyTeamWithoutPlayer.length >= 1;
  const needsAd = allyAnalysis.adScore === 0 && allyTeamWithoutPlayer.length >= 1;
  const needsFrontline = allyAnalysis.gaps.some((g) => g.includes('frontline'));
  const needsEngage = allyAnalysis.gaps.some((g) => g.includes('engage'));
  const needsCc = allyAnalysis.gaps.some((g) => g.includes('crowd control'));

  const reasons: string[] = [];
  const warnings: string[] = [];

  // 1. Meta Tier baseline (0..35) with optional signed Patch Pack override + High-Elo blend (-5..+5)
  const metaOverride = ctx.metaTierOverrides?.find(
    (ov) => ov.championId === jungler.championId
  );
  const effectiveMetaScore = metaOverride ? metaOverride.metaScore : jungler.metaScore;
  let metaPoints = Math.max(0, Math.min(35, Math.round(((effectiveMetaScore - 75) / 25) * 35)));
  if (metaOverride) {
    reasons.push(`Signed Patch Pack ${metaOverride.metaTier}-tier override (${metaOverride.metaScore.toFixed(1)})`);
  }
  const patchMatches =
    !ctx.patchVersion ||
    !ctx.highEloMeta ||
    isSamePatchMajorMinor(ctx.highEloMeta.patch, ctx.patchVersion);
  const highEloStat = patchMatches
    ? ctx.highEloMeta?.champions.find(
        (c) => c.championId === jungler.championId && c.games >= 5
      )
    : undefined;
  if (highEloStat) {
    const shrunkHighEloPct = shrinkWinRate(highEloStat.wins, highEloStat.games, 0.5, 10) * 100;
    const delta = Math.max(-5, Math.min(5, Math.round((shrunkHighEloPct - 50) / 3)));
    metaPoints = Math.max(0, Math.min(40, metaPoints + delta));
    reasons.push(
      `High-Elo Sample: ${highEloStat.winRate.toFixed(0)}% WR (${highEloStat.games} games)`
    );
  }

  // 2. Team Need Fit (0..32)
  let teamNeedPoints = 10;
  if (needsAp && jungler.damageProfile === 'ap') {
    teamNeedPoints += 12;
    reasons.push('Balances full-AD draft with strong AP damage');
  } else if (needsAd && jungler.damageProfile === 'ad') {
    teamNeedPoints += 12;
    reasons.push('Balances AP-heavy allies with reliable AD damage');
  } else if (
    allyAnalysis.apScore >= 4 &&
    jungler.damageProfile === 'ap' &&
    allyAnalysis.adScore === 0
  ) {
    teamNeedPoints -= 6;
    warnings.push('Adds more AP to an already AP-heavy comp');
  } else if (
    allyAnalysis.adScore >= 4 &&
    jungler.damageProfile === 'ad' &&
    allyAnalysis.apScore === 0
  ) {
    teamNeedPoints -= 6;
    warnings.push('Adds more AD to an already full-AD comp (Armor stacking vulnerability)');
  }

  if (needsFrontline && jungler.frontlineScore >= 7) {
    teamNeedPoints += 7;
    reasons.push('Supplies badly needed frontline durability');
  }
  if (needsEngage && jungler.engageScore >= 8) {
    teamNeedPoints += 6;
    reasons.push('Provides primary teamfight engage');
  }
  if (needsCc && jungler.hardCcScore >= 7) {
    teamNeedPoints += 5;
    reasons.push('Covers missing hard CC for ganks & picks');
  }
  const enemyCount = ctx.enemyIds.filter((id) => id > 0).length;
  if (
    enemyAnalysis.frontlineScore >= 7 &&
    (jungler.championId === 876 || jungler.championId === 203 || jungler.championId === 141)
  ) {
    teamNeedPoints += 5;
    reasons.push('Shreds tanky enemy frontlines effectively');
  }
  if (enemyCount >= 2) {
    if (enemyAnalysis.adScore >= 4 && enemyAnalysis.apScore === 0 && jungler.frontlineScore >= 7) {
      teamNeedPoints += 4;
      reasons.push('Durable armor-scaling frontline vs AD-heavy enemies');
    } else if (
      enemyAnalysis.frontlineScore < 4 &&
      (jungler.championClass === 'assassin' || jungler.engageScore >= 8)
    ) {
      teamNeedPoints += 4;
      reasons.push('Punishes squishy low-frontline enemy comp');
    }
  }

  // 3. Enemy Jungle Matchup & Blind-Pick Safety (0..18)
  let matchupPoints = 9;
  if (ctx.enemyJunglerId && ctx.enemyJunglerId > 0) {
    const enemyName = getChampionMeta(ctx.enemyJunglerId).name;
    if (jungler.strongIntoIds.includes(ctx.enemyJunglerId)) {
      matchupPoints = 18;
      reasons.push(`Favorable jungle matchup vs ${enemyName}`);
    } else if (jungler.weakIntoIds.includes(ctx.enemyJunglerId)) {
      matchupPoints = 2;
      warnings.push(`Unfavorable 1v1 jungle matchup vs ${enemyName}`);
    }
  } else {
    // Blind-pick evaluation when enemy jungler is hidden or unpicked
    if (jungler.weakIntoIds.length <= 2 && (jungler.frontlineScore >= 5 || jungler.clearSpeed === 'fast')) {
      matchupPoints = 12;
      reasons.push('High blind-pick safety (few hard jungle counters)');
    } else if (jungler.weakIntoIds.length >= 4 && jungler.powerSpike === 'late' && jungler.frontlineScore <= 3) {
      matchupPoints = 7;
      warnings.push('Volatile blind pick if enemy drafts an early invader');
    }
  }

  // 4. Ally Synergy (0..10)
  let synergyPoints = 3;
  const matchedSynergies = allyTeamWithoutPlayer.filter((id) =>
    jungler.synergizesWithIds.includes(id)
  );
  if (matchedSynergies.length > 0) {
    synergyPoints = Math.min(10, 4 + matchedSynergies.length * 3);
    const allyNames = matchedSynergies.slice(0, 2).map((id) => getChampionMeta(id).name);
    const extraCount = matchedSynergies.length - allyNames.length;
    reasons.push(
      `Strong combo synergy with ${allyNames.join(', ')}${extraCount > 0 ? ` +${extraCount}` : ''}`
    );
  }

  // 5. Personal Mastery & Empirical-Bayes Shrunk Win Rate (-6..+16)
  let masteryPoints = ctx.masterySet.has(jungler.championId) ? 8 : 0;
  if (masteryPoints > 0) {
    reasons.push('Matches one of your highest-mastery junglers');
  }
  const personalRecord = ctx.personalStats?.[jungler.championId];
  if (personalRecord && personalRecord.games >= 3) {
    const rawWrPct = (personalRecord.wins / personalRecord.games) * 100;
    const priorMean = ctx.baselinePersonalWr ?? 0.5;
    const shrunkWrPct = shrinkWinRate(personalRecord.wins, personalRecord.games, priorMean, 12) * 100;
    const baselinePct = priorMean * 100;
    const wrDelta = Math.max(-6, Math.min(8, Math.round((shrunkWrPct - baselinePct) / 3)));
    masteryPoints += wrDelta;
    if (rawWrPct >= 55) {
      reasons.push(
        `Your ${Math.round(rawWrPct)}% WR (${personalRecord.games}G · ${Math.round(shrunkWrPct)}% shrunk)`
      );
    } else if (rawWrPct < 42) {
      warnings.push(`Low personal WR: ${Math.round(rawWrPct)}% (${personalRecord.games}G)`);
    }
  }

  if (reasons.length === 0) {
    reasons.push(`${jungler.metaTier}-tier meta reliability & consistent clear`);
  }

  const totalScore = Math.max(
    0,
    Math.min(100, metaPoints + teamNeedPoints + matchupPoints + synergyPoints + masteryPoints)
  );

  return {
    champion: jungler,
    totalScore,
    breakdown: {
      meta: metaPoints,
      teamNeed: teamNeedPoints,
      matchup: matchupPoints,
      synergy: synergyPoints,
      mastery: masteryPoints,
    },
    reasons,
    warnings,
  };
}

export function computePersonalBaselineWinRate(
  personalStats?: Record<number, PersonalChampRecord>
): number {
  if (!personalStats) return 0.5;
  let totalGames = 0;
  let totalWins = 0;
  for (const rec of Object.values(personalStats)) {
    totalGames += rec.games;
    totalWins += rec.wins;
  }
  return totalGames >= 10 ? totalWins / totalGames : 0.5;
}

export function recommendJunglePicks(
  input: RecommendJungleInput
): ChampSelectRecommendation[] {
  const unavailable = new Set<number>([
    ...input.allyChampionIds.filter((id) => id > 0),
    ...input.enemyChampionIds.filter((id) => id > 0),
    ...input.bannedChampionIds.filter((id) => id > 0),
  ]);

  const ctx: ScoreChampionContext = {
    allyIds: input.allyChampionIds,
    enemyIds: input.enemyChampionIds,
    enemyJunglerId: input.enemyJunglerId,
    masterySet: new Set(input.masteryChampionIds ?? []),
    highEloMeta: input.highEloMeta,
    patchVersion: input.patchVersion,
    personalStats: input.personalStats,
    baselinePersonalWr: computePersonalBaselineWinRate(input.personalStats),
    metaTierOverrides: input.metaTierOverrides,
  };

  const recommendations: ChampSelectRecommendation[] = [];
  for (const jungler of JUNGLE_CHAMPIONS) {
    if (unavailable.has(jungler.championId)) continue;
    recommendations.push(scoreChampion(jungler, ctx));
  }

  return recommendations.sort((a, b) => b.totalScore - a.totalScore).slice(0, 5);
}

export interface PersonalBanSuggestion {
  championId: number;
  championName: string;
  games: number;
  losses: number;
  winRatePct: number;
  reason: string;
}

/**
 * Computes personal ban suggestions strictly from local cached match history
 * (>= 3 games faced with sub-50% winrate). Never inspects lobby enemies.
 */
export function computePersonalBanSuggestions(
  matches: ReadonlyArray<import('../types/riot').MatchV5Detail>,
  role: 'jungle' | 'bottom' = 'jungle'
): PersonalBanSuggestion[] {
  const byOpp = new Map<number, { championName: string; games: number; wins: number }>();
  for (const m of matches) {
    const oppId =
      role === 'bottom'
        ? (m.laneOpponentChampionId || m.enemyJunglerChampionId)
        : m.enemyJunglerChampionId;
    const oppName =
      role === 'bottom'
        ? (m.laneOpponentName || m.enemyJunglerName)
        : m.enemyJunglerName;
    if (!oppId || oppId <= 0) continue;
    const entry = byOpp.get(oppId) ?? {
      championName: oppName || `Champion #${oppId}`,
      games: 0,
      wins: 0,
    };
    entry.games += 1;
    if (m.win) entry.wins += 1;
    byOpp.set(oppId, entry);
  }

  const suggestions: PersonalBanSuggestion[] = [];
  for (const [championId, st] of byOpp.entries()) {
    if (st.games < 3) continue;
    const winRatePct = Math.round((st.wins / st.games) * 100);
    if (winRatePct >= 50) continue;
    const losses = st.games - st.wins;
    suggestions.push({
      championId,
      championName: st.championName,
      games: st.games,
      losses,
      winRatePct,
      reason: `${winRatePct}% WR across ${st.games} recent ${role} matches (${losses}L)`,
    });
  }
  return suggestions
    .sort((a, b) => a.winRatePct - b.winRatePct || b.games - a.games)
    .slice(0, 3);
}
