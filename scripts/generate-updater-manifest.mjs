import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function buildUpdaterManifest({
  version,
  tagName,
  installerFileName,
  signatureText,
  notes,
  repo = 'malikjannico/betterjungler',
  pubDate = new Date().toISOString(),
}) {
  const cleanVersion = String(version ?? '').trim().replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(cleanVersion)) {
    throw new Error(`Invalid semantic version: ${version}`);
  }
  const cleanTag = String(tagName ?? `v${cleanVersion}`).trim();
  const cleanInstaller = path.basename(String(installerFileName ?? '').trim());
  if (!cleanInstaller || !cleanInstaller.endsWith('.exe')) {
    throw new Error(`Invalid installer file name: ${installerFileName}`);
  }
  const cleanSig = String(signatureText ?? '').trim();
  if (!cleanSig) {
    throw new Error('Updater signature cannot be empty.');
  }

  return {
    version: cleanVersion,
    notes: String(notes ?? '').trim() || `BetterJungler v${cleanVersion}`,
    pub_date: pubDate,
    platforms: {
      'windows-x86_64': {
        signature: cleanSig,
        url: `https://github.com/${repo}/releases/download/${cleanTag}/${cleanInstaller}`,
      },
    },
  };
}

function parseArg(flag) {
  const prefix = `${flag}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function main() {
  const version = parseArg('--version');
  const tagName = parseArg('--tag');
  const installerPath = parseArg('--installer');
  const sigPath = parseArg('--sig-file');
  const notesPath = parseArg('--notes-file');
  const outPath = parseArg('--out') ?? 'latest.json';

  if (!version || !installerPath || !sigPath) {
    console.error(
      'Usage: node scripts/generate-updater-manifest.mjs --version=X.Y.Z --installer=<path> --sig-file=<path> [--tag=vX.Y.Z] [--notes-file=<path>] [--out=latest.json]'
    );
    process.exit(1);
  }

  const signatureText = fs.readFileSync(sigPath, 'utf8');
  const notes = notesPath && fs.existsSync(notesPath) ? fs.readFileSync(notesPath, 'utf8') : '';
  const manifest = buildUpdaterManifest({
    version,
    tagName,
    installerFileName: installerPath,
    signatureText,
    notes,
  });

  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`Wrote Tauri v2 updater manifest to ${outPath}`);
}

const isEntrypoint =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main();
}
