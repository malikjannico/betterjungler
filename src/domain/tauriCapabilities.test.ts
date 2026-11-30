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

    const forbiddenWildcards = [
      'core:default',
      'core:event:default',
      'core:event:allow-emit',
      'core:event:allow-emit-to',
      'global-shortcut:default',
    ];
    for (const perm of forbiddenWildcards) {
      expect(defaultPerms.has(perm), `default.json must not grant ${perm}`).toBe(false);
    }

    const hudPerms = new Set(hudCap.permissions);
    for (const perm of forbiddenWildcards) {
      expect(hudPerms.has(perm), `hud.json must not grant ${perm}`).toBe(false);
    }
    expect(hudPerms.has('core:event:allow-listen')).toBe(true);
    expect(hudPerms.has('allow-set-hud-locked')).toBe(true);
    expect(hudPerms.has('allow-save-hud-widgets')).toBe(true);
    expect(hudPerms.has('allow-reset-hud-widgets')).toBe(true);
    expect(hudPerms.has('allow-get-climb-goals')).toBe(true);
    expect(hudPerms.has('allow-list-focus-checkins')).toBe(true);
  });

  it('grants every Tauri IPC command invoked by HudApp.tsx in hud.json', () => {
    const hudAppSrc = fs.readFileSync(path.resolve(process.cwd(), 'src', 'HudApp.tsx'), 'utf8');
    const bridgeSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'services', 'tauriBridge.ts'),
      'utf8'
    );
    const hudCap = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'src-tauri', 'capabilities', 'hud.json'), 'utf8')
    ) as { permissions: string[] };
    const hudPerms = new Set(hudCap.permissions);

    const bridgeImportMatch = hudAppSrc.match(
      /import\s*\{([\s\S]*?)\}\s*from\s*['"]\.\/services\/tauriBridge['"]/
    );
    expect(bridgeImportMatch?.[1]).toBeTruthy();

    const importedFns = bridgeImportMatch![1]!
      .split(',')
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && !s.startsWith('type ') && !s.startsWith('DEFAULT_'));

    for (const fnName of importedFns) {
      const fnRegex = new RegExp(
        `export\\s+(?:async\\s+)?function\\s+${fnName}\\b[\\s\\S]*?^\\}`,
        'm'
      );
      const fnBody = bridgeSrc.match(fnRegex)?.[0] ?? '';
      const invokedCmds = Array.from(
        fnBody.matchAll(/invoke(?:<[^>]*>)?\(\s*['"]([a-z0-9_]+)['"]/g)
      ).map((m) => m[1]!);

      for (const cmd of invokedCmds) {
        expect(
          hudPerms.has(toAllowPermission(cmd)),
          `HudApp.tsx calls ${fnName}() -> invoke('${cmd}'), but hud.json is missing "${toAllowPermission(cmd)}"`
        ).toBe(true);
      }
    }
  });
});
