// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildUpdaterManifest } from '../../scripts/generate-updater-manifest.mjs';

describe('Tauri v2 updater manifest generator', () => {
  it('builds a valid windows-x86_64 latest.json payload', () => {
    const manifest = buildUpdaterManifest({
      version: '3.2.0',
      tagName: 'v3.2.0',
      installerFileName: 'src-tauri/target/release/bundle/nsis/BetterJungler_3.2.0_x64-setup.exe',
      signatureText: 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQ==',
      notes: 'Release notes for 3.2.0',
      pubDate: '2026-12-01T12:00:00Z',
    });

    expect(manifest.version).toBe('3.2.0');
    expect(manifest.notes).toBe('Release notes for 3.2.0');
    expect(manifest.pub_date).toBe('2026-12-01T12:00:00Z');
    expect(manifest.platforms['windows-x86_64']).toEqual({
      signature: 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQ==',
      url: 'https://github.com/malikjannico/betterjungler/releases/download/v3.2.0/BetterJungler_3.2.0_x64-setup.exe',
    });
  });

  it('rejects empty signature or invalid installer', () => {
    expect(() =>
      buildUpdaterManifest({
        version: '3.2.0',
        installerFileName: 'BetterJungler_3.2.0_x64-setup.exe',
        signatureText: '   ',
        notes: '',
      })
    ).toThrow(/signature/i);
    expect(() =>
      buildUpdaterManifest({
        version: 'bad',
        installerFileName: 'BetterJungler_3.2.0_x64-setup.exe',
        signatureText: 'abc',
        notes: '',
      })
    ).toThrow(/version/i);
  });
});
