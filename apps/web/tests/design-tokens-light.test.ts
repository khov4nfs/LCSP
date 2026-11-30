import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const globalsPath = new URL("../src/app/globals.css", import.meta.url);

/** Figma "Visual foundation · LCSP Light" (node 1665-1516) values. */
const FIGMA_LIGHT_TOKENS = {
  "--background": "#f3f7f9",
  "--foreground": "#172b3a",
  "--card-foreground": "#172b3a",
  "--popover-foreground": "#172b3a",
  "--secondary-foreground": "#172b3a",
  "--accent-foreground": "#172b3a",
  "--muted-foreground": "#506579",
  "--border": "#dce5ea",
  "--status-success": "#166534",
  "--status-warning": "#925400",
  "--status-danger": "#b42318",
  "--status-info": "#2158b5",
} as const;

/** Dark values that this task must leave untouched. */
const DARK_UNCHANGED_TOKENS = {
  "--background": "#09141c",
  "--foreground": "#f1f6f9",
  "--muted-foreground": "#9fb3c4",
  "--border": "#233c4c",
} as const;

const STATUS_NAMES = ["success", "warning", "danger", "info"] as const;
const MIN_TEXT_CONTRAST = 4.5;

function extractBlock(css: string, selector: RegExp): string {
  const match = selector.exec(css);
  assert.ok(match, `selector ${String(selector)} not found in globals.css`);
  const open = css.indexOf("{", match.index);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unterminated block for ${String(selector)}`);
}

function readToken(block: string, name: string): string {
  // Template literal: backslashes must be doubled so RegExp receives \s; anchor so "--card" never matches "--card-foreground".
  const match = new RegExp(`(?:^|[\\s;{])${name}\\s*:\\s*([^;]+);`).exec(block);
  assert.ok(match, `token ${name} not found`);
  return match[1].trim().toLowerCase();
}

function channel(hex: string, offset: number): number {
  const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  assert.match(hex, /^#[0-9a-f]{6}$/, `expected a solid hex colour, got ${hex}`);
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

async function loadBlocks() {
  const css = await readFile(globalsPath, "utf8");
  return {
    root: extractBlock(css, /^:root\s*\{/m),
    dark: extractBlock(css, /^\.dark\s*\{/m),
  };
}

test("Light :root tokens match the Figma visual foundation", async () => {
  const { root } = await loadBlocks();
  for (const [name, expected] of Object.entries(FIGMA_LIGHT_TOKENS)) {
    assert.equal(readToken(root, name), expected, `${name} should be ${expected}`);
  }
});

test("Dark tokens are unchanged by the Light foundation alignment", async () => {
  const { dark } = await loadBlocks();
  for (const [name, expected] of Object.entries(DARK_UNCHANGED_TOKENS)) {
    assert.equal(readToken(dark, name), expected, `.dark ${name} must stay ${expected}`);
  }
});

test("Light text tokens meet WCAG AA contrast on their surfaces", async () => {
  const { root } = await loadBlocks();
  const background = readToken(root, "--background");
  const card = readToken(root, "--card");
  const pairs: Array<[string, string, string]> = [
    ["--foreground on --background", readToken(root, "--foreground"), background],
    ["--muted-foreground on --background", readToken(root, "--muted-foreground"), background],
    ["--muted-foreground on --card", readToken(root, "--muted-foreground"), card],
    ...STATUS_NAMES.map((name): [string, string, string] => [
      `--status-${name} on --status-${name}-bg`,
      readToken(root, `--status-${name}`),
      readToken(root, `--status-${name}-bg`),
    ]),
  ];
  for (const [label, fg, bg] of pairs) {
    const ratio = contrast(fg, bg);
    assert.ok(
      ratio >= MIN_TEXT_CONTRAST,
      `${label} contrast ${ratio.toFixed(2)}:1 is below ${MIN_TEXT_CONTRAST}:1 (${fg} on ${bg})`,
    );
  }
});
