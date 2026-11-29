import { isItemAvailableInLivePatch } from '../data/jungleKnowledgePack';
import type { ChampionPackOverride, KnowledgePackPayload } from '../types/coaching';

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

  const coreItemIds = dedupeValid(rawCore);
  const coreSet = new Set(coreItemIds);
  const situationalItemIds = dedupeValid(rawSit).filter((id) => !coreSet.has(id));
  const resolvedBoot = resolveId(rawBoot) ?? (available(3047) ? 3047 : base.bootItemId);

  return {
    coreItemIds,
    situationalItemIds,
    bootItemId: resolvedBoot,
    filteredItemIds,
    notes: override?.notes,
  };
}

/**
 * Convenience resolver used by build engines and Champ Select: applies active signed patch-pack
 * overrides (if loaded) plus Data Dragon live Summoner's Rift availability filtering.
 */
export function resolveChampionBuildForProfile(
  championId: number,
  base: {
    coreItemIds: number[];
    situationalItemIds: number[];
    bootItemId: number;
  }
): MergedBuildResult {
  const pack = activePackPayload;
  const override = pack?.championOverrides?.[String(championId)];
  return mergeChampionBuildOverride(base, override, {
    itemRemap: pack?.itemRemap,
    removedItemIds: pack?.removedItemIds,
    isItemAvailable: isItemAvailableInLivePatch,
  });
}
