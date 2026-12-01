import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const TOKENS_PATH = resolve('src/styles/tokens.css');
const css = readFileSync(TOKENS_PATH, 'utf8');

function extractVars(selectorPattern) {
  const match = css.match(selectorPattern);
  if (!match) {
    throw new Error(`Could not locate CSS block matching ${selectorPattern}`);
  }
  const vars = {};
  for (const line of match[1].split('\n')) {
    const varMatch = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
    if (varMatch) {
      vars[varMatch[1]] = varMatch[2].trim();
    }
  }
  return vars;
}

const darkVars = extractVars(/:root,\s*\.m3-shell\s*\{([\s\S]*?)\n\}/);
const highContrastVars = {
  ...darkVars,
  ...extractVars(/\[data-theme='high-contrast'\],\s*\[data-theme='high-contrast'\]\s*\.m3-shell\s*\{([\s\S]*?)\n\}/),
};
const lightVars = {
  ...darkVars,
  ...extractVars(/\[data-theme='light'\],\s*\[data-theme='light'\]\s*\.m3-shell\s*\{([\s\S]*?)\n\}/),
};

function resolveValue(vars, value, seen = new Set()) {
  const varRef = value.match(/^var\((--[a-z0-9-]+)\)$/i);
  if (!varRef) return value;
  const key = varRef[1];
  if (seen.has(key)) throw new Error(`Circular token reference: ${key}`);
  seen.add(key);
  return resolveValue(vars, vars[key] ?? '', seen);
}

function parseHex(hex) {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) {
    throw new Error(`Unsupported color format: ${hex}`);
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function linearize(channel) {
  const srgb = channel / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]) {
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(fgHex, bgHex) {
  const l1 = luminance(parseHex(fgHex));
  const l2 = luminance(parseHex(bgHex));
  const [bright, dark] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (bright + 0.05) / (dark + 0.05);
}

function compositeOver(fgRgb, bgRgb, alpha) {
  return [
    Math.round(fgRgb[0] * alpha + bgRgb[0] * (1 - alpha)),
    Math.round(fgRgb[1] * alpha + bgRgb[1] * (1 - alpha)),
    Math.round(fgRgb[2] * alpha + bgRgb[2] * (1 - alpha)),
  ];
}

function rgbToHex([r, g, b]) {
  return `#${[r, g, b].map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('')}`;
}

const checks = [
  ['--md-sys-color-on-surface', '--md-sys-color-surface', 4.5],
  ['--md-sys-color-on-surface-variant', '--md-sys-color-surface-container-high', 4.5],
  ['--md-sys-color-outline', '--md-sys-color-surface-container-high', 4.5],
  ['--md-sys-color-outline-variant', '--md-sys-color-surface', 3.0],
  ['--md-sys-color-primary', '--md-sys-color-surface-container', 4.5],
  ['--md-sys-color-on-primary', '--md-sys-color-primary', 4.5],
  ['--md-sys-color-on-primary-container', '--md-sys-color-primary-container', 4.5],
  ['--md-sys-color-on-secondary-container', '--md-sys-color-secondary-container', 4.5],
  ['--md-sys-color-on-tertiary-container', '--md-sys-color-tertiary-container', 4.5],
  ['--md-sys-color-on-error-container', '--md-sys-color-error-container', 4.5],
  ['--bj-ally', '--md-sys-color-surface-container', 4.5],
  ['--bj-enemy', '--md-sys-color-surface-container', 4.5],
  ['--bj-positive', '--md-sys-color-surface-container', 4.5],
  ['--bj-warning', '--md-sys-color-surface-container', 4.5],
  ['--bj-danger', '--md-sys-color-surface-container', 4.5],
  ['--hud-text-1', '--hud-plate-opaque', 7.0],
  ['--hud-text-2', '--hud-plate-opaque', 4.5],
];

const themes = [
  ['dark', darkVars],
  ['high-contrast', highContrastVars],
  ['light', lightVars],
];

let failures = 0;
for (const [themeName, vars] of themes) {
  for (const [fgToken, bgToken, minRatio] of checks) {
    const fg = resolveValue(vars, vars[fgToken]);
    const bg = resolveValue(vars, vars[bgToken]);
    const ratio = contrastRatio(fg, bg);
    if (ratio < minRatio) {
      failures += 1;
      console.error(
        `[contrast-fail] theme=${themeName} ${fgToken} (${fg}) on ${bgToken} (${bg}) = ${ratio.toFixed(2)}:1 < ${minRatio}:1`
      );
    }
  }
}

// Verify translucent HUD text/status legibility when composited over bright Summoner's Rift terrain swatches
const RIFT_TERRAINS = [
  ['bright-grass', '#749c54'],
  ['river-water', '#5388a6'],
  ['mid-lane-stone', '#b9aa86'],
];
const HUD_ALPHAS = [0.86, 0.70];
const HUD_TOKENS_OVER_TERRAIN = [
  ['--hud-text-1', 7.0],
  ['--hud-text-2', 4.5],
  ['--bj-positive', 4.5],
  ['--bj-warning', 4.5],
  ['--bj-danger', 4.5],
  ['--bj-ally', 4.5],
  ['--bj-enemy', 4.5],
];
for (const alpha of HUD_ALPHAS) {
  for (const [terrainName, terrainHex] of RIFT_TERRAINS) {
    const plateHex = resolveValue(darkVars, darkVars['--hud-plate-opaque']);
    const compositedHex = rgbToHex(compositeOver(parseHex(plateHex), parseHex(terrainHex), alpha));
    for (const [fgToken, minRatio] of HUD_TOKENS_OVER_TERRAIN) {
      const fgHex = resolveValue(darkVars, darkVars[fgToken]);
      const ratio = contrastRatio(fgHex, compositedHex);
      if (ratio < minRatio) {
        failures += 1;
        console.error(
          `[hud-terrain-fail] alpha=${alpha} terrain=${terrainName} ${fgToken} (${fgHex}) on composited HUD (${compositedHex}) = ${ratio.toFixed(2)}:1 < ${minRatio}:1`
        );
      }
    }
  }
}

// Verify colorblind palettes meet 4.5:1 semantic contrast on dark and light surfaces
const cbDeutProtDark = {
  ...darkVars,
  ...extractVars(/:root\[data-colorblind='deuteranopia'\][\s\S]*?\{([\s\S]*?)\n\}/),
};
const cbDeutProtLight = {
  ...lightVars,
  ...extractVars(/:root\[data-theme='light'\]\[data-colorblind='deuteranopia'\][\s\S]*?\{([\s\S]*?)\n\}/),
};
const cbTritDark = {
  ...darkVars,
  ...extractVars(/:root\[data-colorblind='tritanopia'\],\s*:root\[data-colorblind='tritanopia'\] \.m3-shell \{([\s\S]*?)\n\}/),
};
const cbTritLight = {
  ...lightVars,
  ...extractVars(/:root\[data-theme='light'\]\[data-colorblind='tritanopia'\][\s\S]*?\{([\s\S]*?)\n\}/),
};
const cbPairs = [
  ['deut-prot-dark', cbDeutProtDark],
  ['deut-prot-light', cbDeutProtLight],
  ['tritanopia-dark', cbTritDark],
  ['tritanopia-light', cbTritLight],
];
const semanticTokens = ['--bj-ally', '--bj-enemy', '--bj-positive', '--bj-warning', '--bj-danger'];
for (const [cbName, vars] of cbPairs) {
  const bgHex = resolveValue(vars, vars['--md-sys-color-surface-container']);
  for (const token of semanticTokens) {
    const fgHex = resolveValue(vars, vars[token]);
    const ratio = contrastRatio(fgHex, bgHex);
    if (ratio < 4.5) {
      failures += 1;
      console.error(
        `[cb-contrast-fail] palette=${cbName} ${token} (${fgHex}) on surface-container (${bgHex}) = ${ratio.toFixed(2)}:1 < 4.5:1`
      );
    }
  }
}

// Guard against raw hardcoded hex/rgba/un-tokenized Tailwind color utilities in HUD components
const hudFiles = [
  resolve('src/HudApp.tsx'),
  ...readdirSync(resolve('src/components/hud'))
    .filter((f) => f.endsWith('.tsx'))
    .map((f) => resolve('src/components/hud', f)),
];
const FORBIDDEN_HUD_COLOR_RE =
  /#[0-9a-f]{3,8}|rgba?\(|text-(?:white|black|slate-\d+|gray-\d+|amber-\d+|emerald-\d+|teal-\d+|cyan-\d+|sky-\d+|purple-\d+|violet-\d+|fuchsia-\d+)|bg-(?:black|white\/|amber-\d+|emerald-\d+|teal-\d+)/i;
for (const filePath of hudFiles) {
  const src = readFileSync(filePath, 'utf8');
  const lines = src.split('\n');
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
    if (FORBIDDEN_HUD_COLOR_RE.test(line)) {
      failures += 1;
      console.error(`[hud-token-fail] Raw color found at ${filePath}:${idx + 1}: ${trimmed}`);
    }
  });
}

if (failures > 0) {
  process.exit(1);
}
console.log(
  `[check-contrast] Verified ${checks.length * themes.length} theme pairs, ${RIFT_TERRAINS.length * HUD_TOKENS_OVER_TERRAIN.length} translucent HUD terrain pairs, and token-only HUD components.`
);
