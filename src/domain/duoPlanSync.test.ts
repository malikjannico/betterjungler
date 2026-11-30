import { describe, expect, it } from 'vitest';
import { DUO_PLAN_PREFIX, decodeDuoPlanCode, encodeDuoPlanCode } from './duoPlanSync';

describe('duoPlanSync', () => {
  it('roundtrips compact BJDUO1 duo share codes cleanly', () => {
    const code = encodeDuoPlanCode({
      v: 1,
      patch: '16.23.1',
      role: 'jungle',
      mapSide: 'blue',
      championName: 'Viego',
      strongSide: 'bot',
      openingPlan: 'Full Clear Top -> Bot (2:55 Scuttle)',
      dragonPriority: 'high',
      primaryWinCondition: 'Stack 5:00 Dragon via Bot priority.',
      keyRules: ['Ping 2:15 danger', 'Crash wave before Dragon'],
    });
    expect(code.startsWith(DUO_PLAN_PREFIX)).toBe(true);

    const decoded = decodeDuoPlanCode(code);
    expect(decoded.role).toBe('jungle');
    expect(decoded.championName).toBe('Viego');
    expect(decoded.strongSide).toBe('bot');
    expect(decoded.dragonPriority).toBe('high');
    expect(decoded.keyRules).toHaveLength(2);
  });

  it('rejects invalid prefixes, tampered bytes, and invalid schema versions', () => {
    expect(() => decodeDuoPlanCode('INVALID:abc')).toThrow(/BJDUO1/);
    expect(() => decodeDuoPlanCode(`${DUO_PLAN_PREFIX}not!valid!chars`)).toThrow(/invalid characters/i);
    const badVer = `${DUO_PLAN_PREFIX}${btoa(JSON.stringify({ v: 99 })).replace(/=+$/g, '')}`;
    expect(() => decodeDuoPlanCode(badVer)).toThrow(/version/i);
  });
});
