import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentDirPath = dirname(fileURLToPath(import.meta.url));

type FontFaceSpec = {
  fileName: string;
  family: string;
  weight: number;
  style: "normal" | "italic";
};

// Why: Linux containers and Windows workstations frequently lack preinstalled Noto Serif/Sans fonts,
// causing Chromium PDF generation to fall back to mismatched Times New Roman or Arial glyphs.
// How: Bundle SIL OFL 1.1 Noto TTFs inside `apps/api/assets/fonts` and declare inline data-URI
// @font-face rules permitted by our strict `font-src 'self' data:` report CSP.
// Invariant: Zero network requests occur during Chromium rendering and every weight/style resolves deterministically.
const BUNDLED_FONT_FACES: readonly FontFaceSpec[] = [
  {
    fileName: "NotoSerif-Regular.ttf",
    family: "Noto Serif",
    weight: 400,
    style: "normal",
  },
  {
    fileName: "NotoSerif-Italic.ttf",
    family: "Noto Serif",
    weight: 400,
    style: "italic",
  },
  {
    fileName: "NotoSerif-SemiBold.ttf",
    family: "Noto Serif",
    weight: 600,
    style: "normal",
  },
  {
    fileName: "NotoSerif-Bold.ttf",
    family: "Noto Serif",
    weight: 700,
    style: "normal",
  },
  {
    fileName: "NotoSans-Regular.ttf",
    family: "Noto Sans",
    weight: 400,
    style: "normal",
  },
  {
    fileName: "NotoSans-SemiBold.ttf",
    family: "Noto Sans",
    weight: 600,
    style: "normal",
  },
  {
    fileName: "NotoSans-Bold.ttf",
    family: "Noto Sans",
    weight: 700,
    style: "normal",
  },
  {
    fileName: "NotoSansMono-Regular.ttf",
    family: "Noto Sans Mono",
    weight: 400,
    style: "normal",
  },
] as const;

let cachedFontFaceCss: string | undefined;
let cachedHeaderFooterFontCss: string | undefined;
let cachedLogoDataUri: string | undefined;

/**
 * Business purpose: Locate bundled report assets consistently regardless of whether the API runs from TypeScript sources, compiled `dist/`, Jest, or monorepo root scripts.
 *
 * Business rules:
 * - Only resolve files strictly inside the known `apps/api/assets` candidate directories; never traverse arbitrary environment paths.
 *
 * Execution flow:
 * 1. Probe candidate paths relative to the module directory (`src/` and `dist/src/`) and `process.cwd()`.
 * 2. Return the first existing asset file path or throw if the asset is missing.
 *
 * Failure cases:
 * - Throws an explicit error when the expected bundled asset file cannot be located on disk.
 *
 * Side effects:
 * - Synchronous read-only filesystem stat checks via `existsSync`.
 */
function resolveApiAssetPath(subPath: string): string {
  const candidates = [
    resolve(currentDirPath, "../../../../../assets", subPath),
    resolve(currentDirPath, "../../../../../../assets", subPath),
    resolve(process.cwd(), "assets", subPath),
    resolve(process.cwd(), "apps/api/assets", subPath),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Bundled PDF asset not found: ${subPath}`);
}

/**
 * Business purpose: Load and cache inline `@font-face` CSS embedding all bundled Noto Serif, Noto Sans, and Noto Sans Mono TTF binaries for PDF rendering.
 *
 * Business rules:
 * - Embed font binaries strictly as `data:font/ttf;base64,...` URIs so isolated no-network Chromium contexts render exact typography.
 * - Cache compiled CSS in memory so repeated report downloads incur zero repeated disk I/O or base64 encoding.
 *
 * Execution flow:
 * 1. Return cached CSS immediately when already initialized.
 * 2. Resolve and base64-encode each bundled font file in `BUNDLED_FONT_FACES`.
 * 3. Assemble valid CSS `@font-face` rules and cache the result.
 *
 * Failure cases:
 * - Propagates filesystem errors if a required bundled font asset is missing or unreadable.
 *
 * Side effects:
 * - Reads bundled font files from `apps/api/assets/fonts` once per process and populates module cache.
 */
export function loadPdfFontFaceCss(): string {
  if (cachedFontFaceCss !== undefined) return cachedFontFaceCss;
  const rules = BUNDLED_FONT_FACES.map((font) => {
    const filePath = resolveApiAssetPath(`fonts/${font.fileName}`);
    const base64 = readFileSync(filePath).toString("base64");
    return `@font-face{font-family:'${font.family}';font-style:${font.style};font-weight:${font.weight};src:url('data:font/ttf;base64,${base64}') format('truetype');}`;
  });
  cachedFontFaceCss = rules.join("\n");
  return cachedFontFaceCss;
}

/**
 * Business purpose: Load lightweight `@font-face` rules (`Noto Sans` Regular/SemiBold) for Chromium running header and footer templates.
 *
 * Business rules:
 * - Keep header/footer CSS compact because Playwright injects running templates separately from the main HTML document.
 *
 * Execution flow:
 * 1. Return cached header/footer CSS when available.
 * 2. Read and base64-encode `NotoSans-Regular.ttf` and `NotoSans-SemiBold.ttf`.
 * 3. Wrap as `<style>...</style>` string and cache in memory.
 *
 * Failure cases:
 * - Throws if either bundled Noto Sans TTF asset cannot be resolved on disk.
 *
 * Side effects:
 * - Reads bundled Noto Sans TTF files once and populates module cache.
 */
export function loadPdfHeaderFooterFontStyleTag(): string {
  if (cachedHeaderFooterFontCss !== undefined) return cachedHeaderFooterFontCss;
  const headerFonts = BUNDLED_FONT_FACES.filter(
    (font) =>
      font.family === "Noto Sans" &&
      (font.weight === 400 || font.weight === 600),
  );
  const rules = headerFonts.map((font) => {
    const filePath = resolveApiAssetPath(`fonts/${font.fileName}`);
    const base64 = readFileSync(filePath).toString("base64");
    return `@font-face{font-family:'${font.family}';font-style:${font.style};font-weight:${font.weight};src:url('data:font/ttf;base64,${base64}') format('truetype');}`;
  });
  cachedHeaderFooterFontCss = `<style>${rules.join("")}</style>`;
  return cachedHeaderFooterFontCss;
}

/**
 * Business purpose: Load and cache the official LCSP brand PNG logo lockup (`< ✓ > LCSP`) sourced from the approved report template assets as a data URI.
 *
 * Business rules:
 * - Use only the verified `report/lcsp-logo.png` asset bundled under `apps/api/assets`.
 *
 * Execution flow:
 * 1. Return cached PNG data URI when initialized.
 * 2. Resolve and base64-encode `report/lcsp-logo.png`, cache, and return.
 *
 * Failure cases:
 * - Throws when `report/lcsp-logo.png` is missing or unreadable on disk.
 *
 * Side effects:
 * - Reads `apps/api/assets/report/lcsp-logo.png` once per process.
 */
export function loadPdfLogoDataUri(): string {
  if (cachedLogoDataUri !== undefined) return cachedLogoDataUri;
  const logoPath = resolveApiAssetPath("report/lcsp-logo.png");
  cachedLogoDataUri = `data:image/png;base64,${readFileSync(logoPath).toString("base64")}`;
  return cachedLogoDataUri;
}

/**
 * Business purpose: Extract the exact 1-based physical Arabic page number of every named HTML anchor ID in a Chromium-generated PDF buffer.
 *
 * Business rules:
 * - Operates strictly on standard PDF structural objects (`/Catalog`, `/Pages`, `/Kids`, `/Page`, and `/Dests`) using only Node built-ins without external PDF parser dependencies.
 * - Traverses the `/Pages` tree deterministically in document order so nested page sub-trees map cleanly to physical 1-based page indices.
 *
 * Execution flow:
 * 1. Locate the PDF `/Root` Catalog object and recursively collect all leaf `/Page` object numbers in exact page order.
 * 2. Resolve the Catalog `/Dests` dictionary (indirect object reference) mapping each named destination ID to its target page object reference.
 * 3. Translate target page object numbers to 1-based Arabic page numbers and return the lookup map.
 *
 * Failure cases:
 * - Returns an empty map cleanly when PDF bytes lack `/Root`, `/Pages`, or `/Dests` (e.g., stub buffers or single-page inputs).
 *
 * Side effects:
 * - Pure in-memory buffer inspection; no files, network calls, or persisted records.
 */
// Why: Chromium does not support WeasyPrint's CSS `target-counter(attr(href), page)` function, so single-pass HTML
// could not populate Table of Contents Arabic page numbers.
// How: Two-pass rendering reads Chromium's emitted uncompressed `/Dests` dictionary and `/Pages` tree using pure Latin-1 regex traversal.
// Invariant: Zero runtime `devDependencies` imports (such as `pdf-parse`) and deterministic EN/VI page alignment.
export function extractPdfDestinationPageNumbers(
  pdfBuffer: Buffer,
): Record<string, number> {
  const text = pdfBuffer.toString("latin1");
  const getObjectBody = (objectId: string): string => {
    const pattern = new RegExp(
      `(?:^|\\r?\\n)${objectId}\\s+0\\s+obj\\r?\\n([\\s\\S]*?)\\r?\\nendobj`,
    );
    return pattern.exec(text)?.[1] ?? "";
  };

  const rootMatch = /\/Root\s+(\d+)\s+0\s+R/.exec(text);
  if (!rootMatch) return {};
  const catalogBody = getObjectBody(rootMatch[1]);
  const pagesMatch = /\/Pages\s+(\d+)\s+0\s+R/.exec(catalogBody);
  if (!pagesMatch) return {};

  const orderedPageObjectIds: number[] = [];
  const collectLeafPages = (nodeId: string, visited = new Set<string>()) => {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    const body = getObjectBody(nodeId);
    const kidsMatch = /\/Kids\s*\[([^\]]+)\]/.exec(body);
    if (kidsMatch) {
      for (const ref of kidsMatch[1].matchAll(/(\d+)\s+0\s+R/g)) {
        collectLeafPages(ref[1], visited);
      }
      return;
    }
    if (/\/Type\s*\/Page\b/.test(body)) {
      orderedPageObjectIds.push(Number(nodeId));
    }
  };
  collectLeafPages(pagesMatch[1]);

  const pageNumberByObjectId = new Map<number, number>(
    orderedPageObjectIds.map((objectId, index) => [objectId, index + 1]),
  );

  const destsRefMatch = /\/Dests\s+(\d+)\s+0\s+R/.exec(catalogBody);
  const destsBody = destsRefMatch ? getObjectBody(destsRefMatch[1]) : "";
  if (!destsBody) return {};

  const pageNumbers: Record<string, number> = {};
  for (const match of destsBody.matchAll(
    /\/([A-Za-z0-9_-]+)\s*\[\s*(\d+)\s+0\s+R/g,
  )) {
    const anchorId = match[1];
    const pageNumber = pageNumberByObjectId.get(Number(match[2]));
    if (pageNumber !== undefined) {
      pageNumbers[anchorId] = pageNumber;
    }
  }
  return pageNumbers;
}
