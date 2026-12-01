import { hydrateDdragonCatalog } from '../data/jungleKnowledgePack';
import {
  getDdragonCatalogFromDb,
  isTauriEnvironment,
  saveDdragonCatalogToDb,
} from './tauriBridge';
import type {
  DdragonChampionLite,
  DdragonHydratedCatalog,
  DdragonItemLite,
} from '../types/coaching';

const FALLBACK_PATCH = '16.23.1';
const CATALOG_STORAGE_KEY = 'betterjungler_ddragon_catalog';

let cachedPatch = FALLBACK_PATCH;
let memoryCatalog: DdragonHydratedCatalog | null = null;

export async function fetchLatestPatchVersion(): Promise<string> {
  try {
    const res = await fetch('https://ddragon.leagueoflegends.com/api/versions.json', {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return cachedPatch;
    const versions = (await res.json()) as string[];
    if (Array.isArray(versions) && versions[0]) {
      cachedPatch = versions[0];
    }
    return cachedPatch;
  } catch {
    return cachedPatch;
  }
}

export function getProfileIconUrl(profileIconId?: number, patch = cachedPatch): string | null {
  if (!profileIconId || profileIconId <= 0) return null;
  return `https://ddragon.leagueoflegends.com/cdn/${patch}/img/profileicon/${profileIconId}.png`;
}

export function getChampionIconUrl(championKey: string, patch = cachedPatch): string {
  return `https://ddragon.leagueoflegends.com/cdn/${patch}/img/champion/${championKey}.png`;
}

export function getItemIconUrl(itemId: number, patch = cachedPatch): string {
  return `https://ddragon.leagueoflegends.com/cdn/${patch}/img/item/${itemId}.png`;
}

export function getOfficialMapUrl(patch = cachedPatch): string {
  return `https://ddragon.leagueoflegends.com/cdn/${patch}/img/map/map11.png`;
}

export function loadCachedDdragonCatalog(): DdragonHydratedCatalog | null {
  if (memoryCatalog) {
    return memoryCatalog;
  }
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem(CATALOG_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as DdragonHydratedCatalog;
    if (parsed && parsed.patch && parsed.championsById && parsed.itemsById) {
      cachedPatch = parsed.patch;
      memoryCatalog = parsed;
      hydrateDdragonCatalog(parsed);
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

interface RawDdragonChampionJson {
  data: Record<
    string,
    {
      key: string;
      id: string;
      name: string;
      tags?: string[];
    }
  >;
}

interface RawDdragonItemJson {
  data: Record<
    string,
    {
      name: string;
      gold?: { total?: number };
      from?: string[];
      tags?: string[];
      stats?: Record<string, number>;
      inStore?: boolean;
      maps?: Record<string, boolean>;
    }
  >;
}

interface RawDdragonRuneTreeJson {
  id: number;
  name: string;
  slots?: Array<{
    runes?: Array<{
      id: number;
      name: string;
    }>;
  }>;
}

export async function hydrateDdragonCatalogFromDb(): Promise<DdragonHydratedCatalog | null> {
  if (memoryCatalog) return memoryCatalog;
  if (isTauriEnvironment()) {
    try {
      const dbCatalog = await getDdragonCatalogFromDb();
      if (dbCatalog && dbCatalog.patch && dbCatalog.championsById && dbCatalog.itemsById) {
        cachedPatch = dbCatalog.patch;
        memoryCatalog = dbCatalog;
        hydrateDdragonCatalog(dbCatalog);
        return dbCatalog;
      }
    } catch {
      // Fall back to localStorage below
    }
  }
  return loadCachedDdragonCatalog();
}

export async function syncFullDdragonCatalog(
  preferredPatch?: string
): Promise<DdragonHydratedCatalog> {
  const existing = await hydrateDdragonCatalogFromDb();
  try {
    const patch = preferredPatch ?? (await fetchLatestPatchVersion());
    if (
      existing &&
      existing.patch === patch &&
      Object.keys(existing.championsById).length > 0 &&
      Object.keys(existing.itemsById).length > 0
    ) {
      return existing;
    }
    const signal = AbortSignal.timeout(10_000);
    const [champRes, itemRes, runesRes] = await Promise.all([
      fetch(`https://ddragon.leagueoflegends.com/cdn/${patch}/data/en_US/champion.json`, { signal }),
      fetch(`https://ddragon.leagueoflegends.com/cdn/${patch}/data/en_US/item.json`, { signal }),
      fetch(`https://ddragon.leagueoflegends.com/cdn/${patch}/data/en_US/runesReforged.json`, {
        signal,
      }).catch(() => null),
    ]);

    if (!champRes.ok || !itemRes.ok) {
      throw new Error('DDragon JSON fetch failed');
    }

    const champJson = (await champRes.json()) as RawDdragonChampionJson;
    const itemJson = (await itemRes.json()) as RawDdragonItemJson;

    const championsById: Record<number, DdragonChampionLite> = {};
    for (const champ of Object.values(champJson.data ?? {})) {
      const id = Number(champ.key);
      if (Number.isFinite(id) && id > 0) {
        championsById[id] = {
          id,
          key: champ.id,
          name: champ.name,
          tags: champ.tags ?? [],
        };
      }
    }

    const itemsById: Record<number, DdragonItemLite> = {};
    for (const [idStr, item] of Object.entries(itemJson.data ?? {})) {
      const id = Number(idStr);
      if (Number.isFinite(id) && id > 0) {
        const availableOnRift = item.maps?.['11'] !== false && item.inStore !== false;
        const fromIds = Array.isArray(item.from)
          ? item.from.map(Number).filter((fid) => Number.isFinite(fid) && fid > 0)
          : undefined;
        itemsById[id] = {
          id,
          name: item.name,
          cost: item.gold?.total ?? 0,
          from: fromIds && fromIds.length > 0 ? fromIds : undefined,
          tags: Array.isArray(item.tags) && item.tags.length > 0 ? item.tags : undefined,
          stats: item.stats && Object.keys(item.stats).length > 0 ? item.stats : undefined,
          availableOnRift,
        };
      }
    }

    const runeNamesById: Record<number, string> = {};
    const runeIds: number[] = [];
    if (runesRes && runesRes.ok) {
      try {
        const trees = (await runesRes.json()) as RawDdragonRuneTreeJson[];
        if (Array.isArray(trees)) {
          for (const tree of trees) {
            if (Number.isFinite(tree.id) && tree.id > 0) {
              runeIds.push(tree.id);
              runeNamesById[tree.id] = tree.name;
            }
            for (const slot of tree.slots ?? []) {
              for (const rune of slot.runes ?? []) {
                if (Number.isFinite(rune.id) && rune.id > 0) {
                  runeIds.push(rune.id);
                  runeNamesById[rune.id] = rune.name;
                }
              }
            }
          }
        }
      } catch {
        // Non-fatal: continue with empty live rune set
      }
    }

    const catalog: DdragonHydratedCatalog = {
      patch,
      championsById,
      itemsById,
      ...(runeIds.length > 0 ? { runeIds, runeNamesById } : {}),
    };
    cachedPatch = patch;
    memoryCatalog = catalog;
    hydrateDdragonCatalog(catalog);
    if (isTauriEnvironment()) {
      await saveDdragonCatalogToDb(patch, catalog).catch(() => {});
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CATALOG_STORAGE_KEY, JSON.stringify(catalog));
    }
    return catalog;
  } catch {
    if (existing) return existing;
    return {
      patch: cachedPatch,
      championsById: {},
      itemsById: {},
    };
  }
}
