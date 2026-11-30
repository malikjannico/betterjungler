import type { CoachedRole } from './roles/types';
import type { MapSide } from '../types/riot';

export const DUO_PLAN_PREFIX = 'BJDUO1:';
const MAX_CODE_LENGTH = 2048;

export interface SharedDuoPlanPayload {
  v: 1;
  patch: string;
  role: CoachedRole;
  mapSide: MapSide;
  championName: string;
  strongSide: 'top' | 'bot' | 'even';
  openingPlan: string;
  dragonPriority: 'high' | 'medium' | 'low';
  primaryWinCondition: string;
  keyRules: string[];
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(encoded: string): string {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((encoded.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/** Encodes a validated, compact `BJDUO1:` share code for bot+jungle duo alignment. */
export function encodeDuoPlanCode(payload: SharedDuoPlanPayload): string {
  const clean: SharedDuoPlanPayload = {
    v: 1,
    patch: String(payload.patch || '16.23.1').slice(0, 16),
    role: payload.role === 'bottom' ? 'bottom' : 'jungle',
    mapSide: payload.mapSide === 'red' ? 'red' : 'blue',
    championName: String(payload.championName || 'Champion').slice(0, 32),
    strongSide:
      payload.strongSide === 'top' || payload.strongSide === 'bot' ? payload.strongSide : 'even',
    openingPlan: String(payload.openingPlan || '').slice(0, 160),
    dragonPriority:
      payload.dragonPriority === 'high' || payload.dragonPriority === 'low'
        ? payload.dragonPriority
        : 'medium',
    primaryWinCondition: String(payload.primaryWinCondition || '').slice(0, 240),
    keyRules: (payload.keyRules ?? []).slice(0, 6).map((r) => String(r).slice(0, 120)),
  };
  return `${DUO_PLAN_PREFIX}${toBase64Url(JSON.stringify(clean))}`;
}

/**
 * Strictly validates and decodes a `BJDUO1:` share code. Throws descriptive errors on malformed input.
 */
export function decodeDuoPlanCode(rawCode: string): SharedDuoPlanPayload {
  const trimmed = rawCode.trim();
  if (!trimmed.startsWith(DUO_PLAN_PREFIX)) {
    throw new Error('Duo plan code must start with "BJDUO1:".');
  }
  if (trimmed.length > MAX_CODE_LENGTH) {
    throw new Error('Duo plan code exceeds maximum allowed length.');
  }
  const encoded = trimmed.slice(DUO_PLAN_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new Error('Duo plan code contains invalid characters.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64Url(encoded));
  } catch {
    throw new Error('Duo plan code is corrupted or unreadable.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid duo plan payload structure.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1) {
    throw new Error(`Unsupported duo plan version: ${String(obj.v)}.`);
  }
  if (obj.role !== 'jungle' && obj.role !== 'bottom') {
    throw new Error('Invalid duo plan role.');
  }
  if (obj.mapSide !== 'blue' && obj.mapSide !== 'red') {
    throw new Error('Invalid duo plan map side.');
  }
  if (obj.strongSide !== 'top' && obj.strongSide !== 'bot' && obj.strongSide !== 'even') {
    throw new Error('Invalid strong side in duo plan.');
  }
  if (
    obj.dragonPriority !== 'high' &&
    obj.dragonPriority !== 'medium' &&
    obj.dragonPriority !== 'low'
  ) {
    throw new Error('Invalid Dragon priority in duo plan.');
  }
  if (
    typeof obj.championName !== 'string' ||
    obj.championName.trim().length === 0 ||
    typeof obj.primaryWinCondition !== 'string' ||
    !Array.isArray(obj.keyRules)
  ) {
    throw new Error('Duo plan payload missing required fields.');
  }
  const rules = obj.keyRules
    .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    .slice(0, 6);

  return {
    v: 1,
    patch: typeof obj.patch === 'string' ? obj.patch : '16.23.1',
    role: obj.role,
    mapSide: obj.mapSide,
    championName: obj.championName.trim(),
    strongSide: obj.strongSide,
    openingPlan: typeof obj.openingPlan === 'string' ? obj.openingPlan : '',
    dragonPriority: obj.dragonPriority,
    primaryWinCondition: obj.primaryWinCondition,
    keyRules: rules,
  };
}
