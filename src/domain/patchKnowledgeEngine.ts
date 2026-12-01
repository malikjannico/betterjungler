import {
  getLiveRuneIds,
  isItemAvailableInLivePatch,
  validateRunePage,
} from '../data/jungleKnowledgePack';
import { hasExclusiveConflict } from './itemExclusivity';
import type {
  ChampionPackOverride,
  KnowledgePackPayload,
  RunePageSpec,
} from '../types/coaching';

let activePackPayload: KnowledgePackPayload | null = null;

/** Hydrates active signed patch-pack payload overrides (`championOverrides`, `itemRemap`, `removedItemIds`). */
export function setActiveKnowledgePackPayload(payload: KnowledgePackPayload | null): void {
  activePackPayload = payload;
}

export function getActiveKnowledgePackPayload(): KnowledgePackPayload | null {
  return activePackPayload;
}

/**
 * Parses `"16.23.1"` or `"16.23"` into `[major, minor]`. Returns `null` if malformed.
 */
export function parseMajorMinor(patch: string | null | undefined): [number, number] | null {
  if (!patch) return null;
  const parts = patch.trim().split('.');
  if (parts.length < 2) return null;
  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  if (!Number.isInteger(major) || !Number.isInteger(minor) || major <= 0 || minor < 0) {
    return null;
  }
  return [major, minor];
}

/**
 * Returns `true` when Data Dragon's major.minor patch is strictly newer than the active
 * signed patch pack's major.minor version (hotfix bumps like 16.23.2 do not mark stale).
 */
export function isPackStale(
  ddragonPatch: string | null | undefined,
  packPatch: string | null | undefined
): boolean {
  const dd = parseMajorMinor(ddragonPatch);
  const pk = parseMajorMinor(packPatch);
  if (!dd || !pk) return false;
  if (dd[0] !== pk[0]) return dd[0] > pk[0];
  return dd[1] > pk[1];
}

export function isSamePatchMajorMinor(
  patchA: string | null | undefined,
  patchB: string | null | undefined
): boolean {
  const a = parseMajorMinor(patchA);
  const b = parseMajorMinor(patchB);
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1];
}

export interface MergedBuildResult {
  coreItemIds: number[];
  situationalItemIds: number[];
  bootItemId: number;
  filteredItemIds: number[];
  notes?: string;
}

/**
 * Merges a champion's TypeScript default build with an optional signed patch-pack override,
 * applies item remaps/removals, deduplicates, and filters against live Data Dragon availability.
 */
export function mergeChampionBuildOverride(
  base: {
    coreItemIds: number[];
    situationalItemIds: number[];
    bootItemId: number;
  },
  override?: ChampionPackOverride | null,
  options?: {
    itemRemap?: Record<string, number>;
    removedItemIds?: number[];
    isItemAvailable?: (itemId: number) => boolean;
    role?: OverrideRoleFilter;
  }
): MergedBuildResult {
  const removed = new Set(options?.removedItemIds ?? []);
  const remap = options?.itemRemap ?? {};
  const available = options?.isItemAvailable ?? isItemAvailableInLivePatch;
  const filteredItemIds: number[] = [];

  const resolveId = (rawId: number): number | null => {
    const mapped = remap[String(rawId)] ?? rawId;
    if (mapped <= 0 || removed.has(mapped) || !available(mapped)) {
      filteredItemIds.push(rawId);
      return null;
    }
    return mapped;
  };

  const dedupeValid = (ids: number[]): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (const raw of ids) {
      const id = resolveId(raw);
      if (id !== null && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  };

  const rawCore = override?.coreItemIds?.length ? override.coreItemIds : base.coreItemIds;
  const rawSit = override?.situationalItemIds?.length
    ? override.situationalItemIds
    : base.situationalItemIds;
  const rawBoot = override?.bootItemId ?? base.bootItemId;

  const fallbackBoot = options?.role === 'BOTTOM' ? 3006 : 3047;
  const resolvedBoot =
    resolveId(rawBoot) ?? (available(fallbackBoot) ? fallbackBoot : base.bootItemId);

  const coreItemIds: number[] = [];
  for (const raw of rawCore) {
    const id = resolveId(raw);
    if (id === null) continue;
    if (
      hasExclusiveConflict(id, coreItemIds, { allowComponentUpgrade: false }) ||
      hasExclusiveConflict(id, [resolvedBoot], { allowComponentUpgrade: false })
    ) {
      filteredItemIds.push(raw);
      continue;
    }
    coreItemIds.push(id);
  }
  const coreSet = new Set(coreItemIds);
  const coreAndBootSet = [resolvedBoot, ...coreItemIds];
  const situationalItemIds = dedupeValid(rawSit).filter((id) => {
    if (coreSet.has(id)) return false;
    if (hasExclusiveConflict(id, coreAndBootSet, { allowComponentUpgrade: false })) {
      filteredItemIds.push(id);
      return false;
    }
    return true;
  });

  return {
    coreItemIds,
    situationalItemIds,
    bootItemId: resolvedBoot,
    filteredItemIds,
    notes: override?.notes,
  };
}

export type OverrideRoleFilter = 'JUNGLE' | 'BOTTOM';

function lookupChampionOverride(
  championId: number,
  role?: OverrideRoleFilter
): ChampionPackOverride | undefined {
  const overrides = activePackPayload?.championOverrides;
  if (!overrides) return undefined;
  if (role) {
    const roleScoped = overrides[`${championId}:${role}`];
    if (roleScoped && (!roleScoped.role || roleScoped.role === role)) {
      return roleScoped;
    }
  }
  const byId = overrides[String(championId)];
  if (!byId) return undefined;
  if (role && byId.role && byId.role !== role) {
    return undefined;
  }
  return byId;
}

/**
 * Convenience resolver used by build engines and Champ Select: applies active signed patch-pack
 * overrides (if loaded & matching role) plus Data Dragon live Summoner's Rift availability filtering.
 */
export function resolveChampionBuildForProfile(
  championId: number,
  base: {
    coreItemIds: number[];
    situationalItemIds: number[];
    bootItemId: number;
  },
  role?: OverrideRoleFilter
): MergedBuildResult {
  const pack = activePackPayload;
  const override = lookupChampionOverride(championId, role);
  return mergeChampionBuildOverride(base, override, {
    itemRemap: pack?.itemRemap,
    removedItemIds: pack?.removedItemIds,
    isItemAvailable: isItemAvailableInLivePatch,
    role,
  });
}

/**
 * Returns active signed Patch Pack rune overrides for `championId` when role matches and every perk ID
 * passes live Data Dragon `runesReforged.json` validation; otherwise falls back to `baseRunes`.
 */
export function resolveChampionRunesForProfile(
  championId: number,
  baseRunes: RunePageSpec,
  role?: OverrideRoleFilter
): RunePageSpec {
  const overrideRunes = lookupChampionOverride(championId, role)?.runes;
  if (!overrideRunes) return baseRunes;
  const issues = validateRunePage(overrideRunes, getLiveRuneIds());
  return issues.length === 0 ? overrideRunes : baseRunes;
}

/**
 * Returns active signed Patch Pack summoner spells for `championId` when role matches, IDs are
 * distinct positive integers (requiring Smite 11 for JUNGLE); otherwise falls back to `baseSpells`.
 */
export function resolveChampionSpellsForProfile(
  championId: number,
  baseSpells: [number, number],
  role?: OverrideRoleFilter
): [number, number] {
  const overrideSpells = lookupChampionOverride(championId, role)?.summonerSpells;
  if (
    Array.isArray(overrideSpells) &&
    overrideSpells.length === 2 &&
    Number.isInteger(overrideSpells[0]) &&
    Number.isInteger(overrideSpells[1]) &&
    overrideSpells[0] > 0 &&
    overrideSpells[1] > 0 &&
    overrideSpells[0] !== overrideSpells[1] &&
    (role !== 'JUNGLE' || overrideSpells[0] === 11 || overrideSpells[1] === 11)
  ) {
    return [overrideSpells[0], overrideSpells[1]];
  }
  return baseSpells;
}

/**
 * Returns active signed Patch Pack `[first, second, third]` skill max priority when valid and matching role.
 */
export function resolveChampionSkillMaxOverride(
  championId?: number,
  role?: OverrideRoleFilter
): ['Q' | 'W' | 'E', 'Q' | 'W' | 'E', 'Q' | 'W' | 'E'] | null {
  if (!championId || championId <= 0) return null;
  const rawOrder = lookupChampionOverride(championId, role)?.skillMaxOrder;
  if (!Array.isArray(rawOrder) || rawOrder.length !== 3) return null;
  const normalized = rawOrder.map((k) => String(k).trim().toUpperCase());
  const validKeys = new Set(['Q', 'W', 'E']);
  if (normalized.some((k) => !validKeys.has(k)) || new Set(normalized).size !== 3) {
    return null;
  }
  return normalized as ['Q' | 'W' | 'E', 'Q' | 'W' | 'E', 'Q' | 'W' | 'E'];
}
