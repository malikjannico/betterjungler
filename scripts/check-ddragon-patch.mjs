import fs from 'node:fs';
import path from 'node:path';

function parseMajorMinor(patch) {
  const parts = String(patch ?? '').trim().split('.');
  if (parts.length < 2) return null;
  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  if (!Number.isInteger(major) || !Number.isInteger(minor)) return null;
  return [major, minor];
}

function isNewerMinor(livePatch, manifestPatch) {
  const a = parseMajorMinor(livePatch);
  const b = parseMajorMinor(manifestPatch);
  if (!a || !b) return false;
  return a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
}

function collectMatches(source, regex) {
  const found = new Set();
  for (const m of source.matchAll(regex)) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0) found.add(val);
  }
  return [...found].sort((a, b) => a - b);
}

function auditKnowledgeFiles(liveItemIds, liveRuneIds) {
  const repoRoot = process.cwd();
  const adcSrc = fs.readFileSync(path.join(repoRoot, 'src/data/adcKnowledgePack.ts'), 'utf8');
  const jgSrc = fs.readFileSync(path.join(repoRoot, 'src/data/jungleKnowledgePack.ts'), 'utf8');

  const itemIds = new Set([
    ...collectMatches(adcSrc, /\bbootItemId:\s*(\d+)/g),
    ...collectMatches(jgSrc, /\bbootItemId:\s*(\d+)/g),
  ]);
  for (const src of [adcSrc, jgSrc]) {
    for (const block of src.matchAll(/\b(?:coreItemIds|situationalItemIds):\s*\[([^\]]+)\]/g)) {
      for (const n of block[1].matchAll(/\b(\d{4})\b/g)) {
        itemIds.add(Number(n[1]));
      }
    }
  }

  const missingItems = [...itemIds].filter((id) => !liveItemIds.has(id)).sort((a, b) => a - b);

  const perkIds = new Set();
  const perkMatch = adcSrc.match(/ADC_VERIFIED_PERK_IDS[\s\S]*?/);
  void perkMatch;
  for (const m of adcSrc.matchAll(/\b(8\d{3}|9\d{3}):\s*'/g)) {
    perkIds.add(Number(m[1]));
  }
  const missingRunes = [...perkIds]
    .filter((id) => id >= 8000 && !liveRuneIds.has(id))
    .sort((a, b) => a - b);

  return {
    checkedItemCount: itemIds.size,
    missingItems,
    checkedRuneCount: perkIds.size,
    missingRunes,
  };
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return res.json();
}

async function main() {
  const args = process.argv.slice(2);
  const reportArg = args.find((a) => a.startsWith('--report='))?.slice('--report='.length);
  const offline = args.includes('--offline');

  const manifestPath = path.resolve(process.cwd(), 'knowledge/latest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  if (
    manifest.schemaVersion !== 1 ||
    typeof manifest.latestPatch !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(manifest.latestPatch) ||
    typeof manifest.issuedAt !== 'string' ||
    Number.isNaN(Date.parse(manifest.issuedAt)) ||
    typeof manifest.packUrl !== 'string' ||
    !manifest.packUrl.startsWith('https://raw.githubusercontent.com/')
  ) {
    throw new Error('knowledge/latest.json failed schema / HTTPS allowlist validation');
  }
  const expectedPackPath = path.resolve(process.cwd(), 'knowledge', `${manifest.latestPatch}.json`);
  if (!fs.existsSync(expectedPackPath)) {
    throw new Error(`Referenced pack file missing on disk: ${expectedPackPath}`);
  }

  if (offline) {
    console.log(
      `Offline check OK: manifest latestPatch=${manifest.latestPatch}, issuedAt=${manifest.issuedAt}, file=${manifest.latestPatch}.json`
    );
    return;
  }

  const versions = await fetchJson('https://ddragon.leagueoflegends.com/api/versions.json');
  const livePatch = String(versions?.[0] ?? '').trim();
  if (!/^\d+\.\d+\.\d+$/.test(livePatch)) {
    throw new Error(`Unexpected live Data Dragon patch string: "${livePatch}"`);
  }

  const [itemJson, runesJson] = await Promise.all([
    fetchJson(`https://ddragon.leagueoflegends.com/cdn/${livePatch}/data/en_US/item.json`),
    fetchJson(`https://ddragon.leagueoflegends.com/cdn/${livePatch}/data/en_US/runesReforged.json`),
  ]);

  const liveItemIds = new Set(
    Object.entries(itemJson?.data ?? {})
      .filter(([, item]) => item?.maps?.['11'] !== false && item?.inStore !== false)
      .map(([id]) => Number(id))
  );
  const liveRuneIds = new Set();
  for (const tree of runesJson ?? []) {
    if (tree?.id) liveRuneIds.add(Number(tree.id));
    for (const slot of tree?.slots ?? []) {
      for (const r of slot?.runes ?? []) {
        if (r?.id) liveRuneIds.add(Number(r.id));
      }
    }
  }

  const audit = auditKnowledgeFiles(liveItemIds, liveRuneIds);
  const stale = isNewerMinor(livePatch, manifest.latestPatch);

  const lines = [
    `# Data Dragon Patch Audit — ${livePatch}`,
    '',
    `- **Live Data Dragon Patch:** \`${livePatch}\``,
    `- **Active Signed Pack Manifest:** \`${manifest.latestPatch}\` (issued \`${manifest.issuedAt}\`)`,
    `- **New Minor/Major Patch Detected:** ${stale ? 'YES' : 'No'}`,
    `- **Audited Build Items:** ${audit.checkedItemCount} · Missing in ${livePatch}: ${audit.missingItems.length > 0 ? audit.missingItems.join(', ') : 'None'}`,
    `- **Audited Runes:** ${audit.checkedRuneCount} · Missing in ${livePatch}: ${audit.missingRunes.length > 0 ? audit.missingRunes.join(', ') : 'None'}`,
  ];
  const report = lines.join('\n') + '\n';
  console.log(report);

  if (reportArg) {
    fs.writeFileSync(path.resolve(process.cwd(), reportArg), report, 'utf8');
  }

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `live_patch=${livePatch}\nmanifest_patch=${manifest.latestPatch}\npatch_stale=${stale}\nmissing_items=${audit.missingItems.join(',')}\nmissing_runes=${audit.missingRunes.join(',')}\n`
    );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
