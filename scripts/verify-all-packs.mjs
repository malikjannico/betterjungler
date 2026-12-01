import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCanonicalSigningBytes } from './sign-patch-pack.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const patchPackRs = fs.readFileSync(path.join(rootDir, 'src-tauri', 'src', 'patch_pack.rs'), 'utf8');
const keyMatch = patchPackRs.match(/BETTERJUNGLER_PACK_PUBLIC_KEY_B64:\s*&str\s*=\s*"([^"]+)"/);
if (!keyMatch) {
  console.error('Could not locate BETTERJUNGLER_PACK_PUBLIC_KEY_B64 in src-tauri/src/patch_pack.rs');
  process.exit(1);
}

const rawKey = Buffer.from(keyMatch[1], 'base64');
if (rawKey.length !== 32) {
  console.error(`Pinned Ed25519 key must be 32 bytes, got ${rawKey.length}`);
  process.exit(1);
}

// Wrap 32-byte raw Ed25519 public key in SubjectPublicKeyInfo ASN.1 DER prefix
const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
const publicKey = crypto.createPublicKey({
  key: Buffer.concat([spkiPrefix, rawKey]),
  format: 'der',
  type: 'spki',
});

const knowledgeDir = path.join(rootDir, 'knowledge');
const files = fs.readdirSync(knowledgeDir).filter((f) => f.endsWith('.json'));
let verifiedCount = 0;

for (const file of files) {
  const fullPath = path.join(knowledgeDir, file);
  const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  if (file === 'latest.json') {
    if (parsed.schemaVersion !== 1 || !parsed.latestPatch || !parsed.packUrl) {
      console.error(`Invalid latest.json manifest schema in ${file}`);
      process.exit(1);
    }
    const targetPack = path.join(knowledgeDir, `${parsed.latestPatch}.json`);
    if (!fs.existsSync(targetPack)) {
      console.error(`latest.json points to missing pack: ${parsed.latestPatch}.json`);
      process.exit(1);
    }
    continue;
  }

  const msg = buildCanonicalSigningBytes(parsed);
  const sig = Buffer.from(String(parsed.signatureB64 ?? ''), 'base64');
  if (!crypto.verify(null, msg, publicKey, sig)) {
    console.error(`Ed25519 signature verification failed for knowledge/${file}`);
    process.exit(1);
  }
  JSON.parse(parsed.payloadJson);
  verifiedCount += 1;
}

if (verifiedCount === 0) {
  console.error('No signed knowledge packs found in knowledge/');
  process.exit(1);
}

console.log(`[verify-all-packs] Verified Ed25519 signatures for ${verifiedCount} pack files + latest.json.`);
