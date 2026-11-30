import { readFileSync } from 'node:fs';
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

const checks = [
  ['--md-sys-color-on-surface', '--md-sys-color-surface', 4.5],
  ['--md-sys-color-on-surface-variant', '--md-sys-color-surface-container-high', 4.5],
  ['--md-sys-color-outline', '--md-sys-color-surface-container-high', 4.5],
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

if (failures > 0) {
  process.exit(1);
}
console.log(
  `[check-contrast] Verified ${checks.length * themes.length} WCAG 2.2 AA contrast pairs across dark, high-contrast, and light themes.`
);
