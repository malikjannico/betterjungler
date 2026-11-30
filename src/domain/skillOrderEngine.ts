import type { LiveActivePlayer } from '../types/riot';
import {
  resolveChampionSkillMaxOverride,
  type OverrideRoleFilter,
} from './patchKnowledgeEngine';

export type SkillKey = 'Q' | 'W' | 'E' | 'R';
export type BasicSkillKey = 'Q' | 'W' | 'E';

export interface ChampionSkillSpec {
  firstThree: [BasicSkillKey, BasicSkillKey, BasicSkillKey];
  maxOrder: [BasicSkillKey, BasicSkillKey, BasicSkillKey];
}

export interface SkillOrderAdvice {
  championName: string;
  nextSkill: SkillKey | null;
  unspentPoints: number;
  currentLevels: Record<SkillKey, number>;
  maxOrderLabel: string;
  priorityList: SkillKey[];
  promptLabel: string;
}

const DEFAULT_SPEC: ChampionSkillSpec = {
  firstThree: ['Q', 'W', 'E'],
  maxOrder: ['Q', 'E', 'W'],
};

const norm = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Verified Season 2026 skill priorities covering all Jungle & ADC champions in the packs.
 */
const SKILL_SPEC_MAP: Record<string, ChampionSkillSpec> = {
  // ---- Junglers ----
  viego: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'E', 'W'] },
  leesin: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  jarvaniv: { firstThree: ['E', 'Q', 'W'], maxOrder: ['Q', 'E', 'W'] },
  nocturne: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'E', 'W'] },
  amumu: { firstThree: ['W', 'E', 'Q'], maxOrder: ['E', 'Q', 'W'] },
  diana: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'E', 'W'] },
  lillia: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'E', 'W'] },
  vi: { firstThree: ['W', 'E', 'Q'], maxOrder: ['Q', 'E', 'W'] },
  xinzhao: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'W', 'E'] },
  khazix: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  kayn: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'W', 'E'] },
  graves: { firstThree: ['E', 'Q', 'W'], maxOrder: ['Q', 'E', 'W'] },
  kindred: { firstThree: ['W', 'Q', 'E'], maxOrder: ['Q', 'W', 'E'] },
  sejuani: { firstThree: ['E', 'W', 'Q'], maxOrder: ['W', 'E', 'Q'] },
  maokai: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  volibear: { firstThree: ['E', 'W', 'Q'], maxOrder: ['W', 'Q', 'E'] },
  evelynn: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  hecarim: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  elise: { firstThree: ['W', 'Q', 'E'], maxOrder: ['Q', 'W', 'E'] },
  wukong: { firstThree: ['E', 'Q', 'W'], maxOrder: ['Q', 'E', 'W'] },
  skarner: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'E', 'W'] },
  karthus: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  udyr: { firstThree: ['Q', 'R', 'W'] as unknown as [BasicSkillKey, BasicSkillKey, BasicSkillKey], maxOrder: ['Q', 'W', 'E'] },
  shyvana: { firstThree: ['E', 'Q', 'W'], maxOrder: ['E', 'Q', 'W'] },
  briar: { firstThree: ['W', 'Q', 'E'], maxOrder: ['W', 'Q', 'E'] },
  masteryi: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  warwick: { firstThree: ['Q', 'W', 'E'], maxOrder: ['W', 'Q', 'E'] },
  ekko: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'E', 'W'] },
  zac: { firstThree: ['W', 'Q', 'E'], maxOrder: ['E', 'W', 'Q'] },
  nunuwillump: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'E', 'W'] },
  nunu: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'E', 'W'] },
  shaco: { firstThree: ['W', 'Q', 'E'], maxOrder: ['E', 'Q', 'W'] },
  fiddlesticks: { firstThree: ['W', 'E', 'Q'], maxOrder: ['W', 'Q', 'E'] },
  rammus: { firstThree: ['W', 'Q', 'E'], maxOrder: ['Q', 'E', 'W'] },
  belveth: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  reksai: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'E', 'W'] },
  poppy: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  taliyah: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  brand: { firstThree: ['E', 'Q', 'W'], maxOrder: ['W', 'E', 'Q'] },
  zyra: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'E', 'W'] },

  // ---- ADCs ----
  jinx: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  kaisa: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'E', 'W'] },
  caitlyn: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  ezreal: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  jhin: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  ashe: { firstThree: ['W', 'Q', 'E'], maxOrder: ['W', 'Q', 'E'] },
  missfortune: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  lucian: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  vayne: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  draven: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  xayah: { firstThree: ['Q', 'E', 'W'], maxOrder: ['E', 'Q', 'W'] },
  tristana: { firstThree: ['E', 'W', 'Q'], maxOrder: ['E', 'Q', 'W'] },
  sivir: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  varus: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'W', 'E'] },
  aphelios: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  zeri: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  samira: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  kogmaw: { firstThree: ['W', 'Q', 'E'], maxOrder: ['W', 'Q', 'E'] },
  twitch: { firstThree: ['E', 'Q', 'W'], maxOrder: ['E', 'Q', 'W'] },
  smolder: { firstThree: ['Q', 'W', 'E'], maxOrder: ['Q', 'W', 'E'] },
  corki: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
  yunara: { firstThree: ['Q', 'E', 'W'], maxOrder: ['Q', 'E', 'W'] },
};

const INNATE_R_KEYS = new Set(['elise', 'nidalee', 'jayce', 'karma']);
const INNATE_R_IDS = new Set([60, 76, 126, 43]);

export function resolveChampionSkillSpec(
  championName: string,
  championId?: number,
  role?: OverrideRoleFilter
): ChampionSkillSpec {
  const key = norm(championName);
  const spec = SKILL_SPEC_MAP[key] ?? DEFAULT_SPEC;
  const cleanFirstThree = spec.firstThree.map((k) => (k === 'Q' || k === 'W' || k === 'E' ? k : 'E')) as [
    BasicSkillKey,
    BasicSkillKey,
    BasicSkillKey,
  ];
  const signedMaxOrder = resolveChampionSkillMaxOverride(championId, role);
  return {
    firstThree: cleanFirstThree,
    maxOrder: signedMaxOrder ?? spec.maxOrder,
  };
}

function canLevelUltimate(champLevel: number, rLevel: number, hasInnateR: boolean): boolean {
  if (hasInnateR) {
    if (rLevel >= 4) return false;
    if (champLevel >= 16) return rLevel < 4;
    if (champLevel >= 11) return rLevel < 3;
    if (champLevel >= 6) return rLevel < 2;
    return false;
  }
  if (rLevel >= 3) return false;
  if (champLevel >= 16) return rLevel < 3;
  if (champLevel >= 11) return rLevel < 2;
  if (champLevel >= 6) return rLevel < 1;
  return false;
}

function canLevelBasic(champLevel: number, abilityLevel: number, maxRank = 5): boolean {
  if (abilityLevel >= maxRank) return false;
  const rankCap = Math.min(maxRank, Math.max(1, Math.ceil(champLevel / 2)));
  return abilityLevel < rankCap;
}

/**
 * Determines which ability to skill next from Live Client `activePlayer.level`
 * and `activePlayer.abilities.{Q,W,E,R}.abilityLevel`.
 */
export function computeSkillOrderAdvice(
  championName: string,
  level: number,
  abilities?: LiveActivePlayer['abilities'],
  championId?: number,
  role?: OverrideRoleFilter
): SkillOrderAdvice {
  const safeLevel = Math.max(1, Math.min(18, Math.floor(level || 1)));
  const key = norm(championName);
  const isUdyr = key === 'udyr' || championId === 77;
  const isAphelios = key === 'aphelios' || championId === 523;
  const hasInnateR = INNATE_R_KEYS.has(key) || (championId !== undefined && INNATE_R_IDS.has(championId));

  const maxBasicCap = isUdyr || isAphelios ? 6 : 5;
  const maxRCap = isUdyr ? 6 : hasInnateR ? 4 : 3;

  const currentLevels: Record<SkillKey, number> = {
    Q: Math.max(0, Math.min(maxBasicCap, Math.floor(abilities?.Q?.abilityLevel ?? 0))),
    W: Math.max(0, Math.min(maxBasicCap, Math.floor(abilities?.W?.abilityLevel ?? 0))),
    E: Math.max(0, Math.min(maxBasicCap, Math.floor(abilities?.E?.abilityLevel ?? 0))),
    R: Math.max(0, Math.min(maxRCap, Math.floor(abilities?.R?.abilityLevel ?? 0))),
  };

  // Innate-R champs (Elise/Nidalee/Jayce/Karma) start with R=1 at Lv1 without spending a point.
  // Aphelios levels Q/W/E stats up to rank 6 each with zero points spent on R.
  const rSpent = isAphelios ? 0 : hasInnateR ? Math.max(0, currentLevels.R - 1) : currentLevels.R;
  const spentPoints = currentLevels.Q + currentLevels.W + currentLevels.E + rSpent;
  const unspentPoints = Math.max(0, safeLevel - spentPoints);
  const effectiveTargetLevel = Math.min(18, Math.max(safeLevel, spentPoints + 1));

  const spec = resolveChampionSkillSpec(championName, championId, role);

  if (isUdyr) {
    const udyrPriority: SkillKey[] = ['R', 'W', 'E', 'Q'];
    const udyrFirstThree: SkillKey[] = ['R', 'Q', 'W'];
    let nextSkill: SkillKey | null = null;
    if (spentPoints < 18) {
      if (spentPoints < 3) {
        for (const stance of udyrFirstThree) {
          if (currentLevels[stance] === 0 && currentLevels[stance] < 6) {
            nextSkill = stance;
            break;
          }
        }
      }
      if (!nextSkill) {
        for (const stance of udyrPriority) {
          if (canLevelBasic(effectiveTargetLevel, currentLevels[stance], 6)) {
            nextSkill = stance;
            break;
          }
        }
      }
      if (!nextSkill) {
        for (const stance of udyrPriority) {
          if (currentLevels[stance] < 6) {
            nextSkill = stance;
            break;
          }
        }
      }
    }
    const promptLabel = !nextSkill
      ? 'MAXED'
      : unspentPoints > 0
        ? `LEVEL ${nextSkill} NOW`
        : `NEXT: ${nextSkill}`;
    return {
      championName,
      nextSkill,
      unspentPoints,
      currentLevels,
      maxOrderLabel: 'R > W > E > Q',
      priorityList: udyrPriority,
      promptLabel,
    };
  }

  if (isAphelios) {
    const statOrder: BasicSkillKey[] = ['Q', 'W', 'E'];
    let nextSkill: SkillKey | null = null;
    if (spentPoints < 18) {
      for (const stat of statOrder) {
        if (currentLevels[stat] < 6) {
          nextSkill = stat;
          break;
        }
      }
    }
    const promptLabel = !nextSkill
      ? 'MAXED'
      : unspentPoints > 0
        ? `LEVEL ${nextSkill} NOW`
        : `NEXT: ${nextSkill}`;
    return {
      championName,
      nextSkill,
      unspentPoints,
      currentLevels,
      maxOrderLabel: 'Q (AD) > W (AS) > E (Lethality)',
      priorityList: ['Q', 'W', 'E'],
      promptLabel,
    };
  }

  const priorityList: SkillKey[] = ['R', ...spec.maxOrder];
  const maxOrderLabel = `R > ${spec.maxOrder.join(' > ')}`;

  let nextSkill: SkillKey | null = null;

  if (spentPoints < 18) {
    if (canLevelUltimate(effectiveTargetLevel, currentLevels.R, hasInnateR)) {
      nextSkill = 'R';
    } else if (spentPoints < 3) {
      // Ranks 1..3: unlock all three basic abilities in verified clear/lane order first
      for (const basic of spec.firstThree) {
        if (currentLevels[basic] === 0 && canLevelBasic(effectiveTargetLevel, currentLevels[basic])) {
          nextSkill = basic;
          break;
        }
      }
    }

    if (!nextSkill) {
      for (const basic of spec.maxOrder) {
        if (canLevelBasic(effectiveTargetLevel, currentLevels[basic])) {
          nextSkill = basic;
          break;
        }
      }
    }
  }

  const promptLabel = !nextSkill
    ? 'MAXED'
    : unspentPoints > 0
      ? `LEVEL ${nextSkill} NOW`
      : `NEXT: ${nextSkill}`;

  return {
    championName,
    nextSkill,
    unspentPoints,
    currentLevels,
    maxOrderLabel,
    priorityList,
    promptLabel,
  };
}
