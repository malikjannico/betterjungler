// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function extractCommandNames(source: string, pattern: RegExp): string[] {
  const match = source.match(pattern);
  if (!match?.[1]) {
    throw new Error(`Unable to match command block for pattern ${pattern}`);
  }
  return Array.from(match[1].matchAll(/["']?([a-z0-9_]+)["']?(?:\s*,|\s*$)/gm))
    .map((m) => m[1])
    .filter((name): name is string => typeof name === 'string' && name.includes('_'));
}

function toAllowPermission(cmd: string): string {
  return `allow-${cmd.replaceAll('_', '-')}`;
}

describe('Tauri v2 command & capability ACL sync', () => {
  it('keeps lib.rs generate_handler, build.rs commands, and capabilities/*.json aligned', () => {
    const tauriDir = path.resolve(process.cwd(), 'src-tauri');
    const libRs = fs.readFileSync(path.join(tauriDir, 'src', 'lib.rs'), 'utf8');
    const buildRs = fs.readFileSync(path.join(tauriDir, 'build.rs'), 'utf8');
    const defaultCap = JSON.parse(
      fs.readFileSync(path.join(tauriDir, 'capabilities', 'default.json'), 'utf8')
    ) as { permissions: string[] };
    const hudCap = JSON.parse(
      fs.readFileSync(path.join(tauriDir, 'capabilities', 'hud.json'), 'utf8')
    ) as { permissions: string[] };

    const handlerCmds = extractCommandNames(
      libRs,
      /tauri::generate_handler!\[([\s\S]*?)\]/
    );
    const buildCmds = extractCommandNames(
      buildRs,
      /\.commands\(&\[([\s\S]*?)\]\)/
    );

    expect(new Set(buildCmds)).toEqual(new Set(handlerCmds));

    const defaultPerms = new Set(defaultCap.permissions);
    for (const cmd of handlerCmds) {
      expect(
        defaultPerms.has(toAllowPermission(cmd)),
        `Missing "${toAllowPermission(cmd)}" in src-tauri/capabilities/default.json`
      ).toBe(true);
    }

    const hudPerms = new Set(hudCap.permissions);
    expect(hudPerms.has('allow-set-hud-locked')).toBe(true);
    expect(hudPerms.has('allow-save-hud-widgets')).toBe(true);
    expect(hudPerms.has('allow-reset-hud-widgets')).toBe(true);
  });
});
