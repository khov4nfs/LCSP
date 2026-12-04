// A Vietnamese heading may end in a letter such as Ư. Match its actual separator
// instead of the ASCII-oriented word boundary used by JavaScript.
const INSTRUMENT_HEADING =
  /^(?:LUẬT|NGHỊ ĐỊNH|THÔNG TƯ|QUYẾT ĐỊNH|NGHỊ QUYẾT|PHÁP LỆNH|CHỈ THỊ)(?=$|[\s.:–—-])/iu;
const LAW_NUMBER_LINE = /^Luật\s+số\s*:/iu;
const LEGACY_MASTHEAD =
  /^Luật\s+số\s*:.*\bCỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM/iu;
const TITLE_END = /^(?:Căn cứ\s+|Chương\s+|Điều\s+|Phần\s+|Mục\s+)/iu;

/**
 * Business purpose: Show the official instrument heading when ingestion stored a file name or a law's masthead as its title.
 *
 * Business rules:
 * - Preserve multiword titles except for the legacy law-number and national-heading combination.
 * - Read only the first extracted page. A law-number line identifies the instrument but cannot start the title.
 *
 * Execution flow:
 * 1. Check whether the stored title is eligible for correction and whether page-one text exists.
 * 2. Find the first instrument heading in the opening lines after skipping law-number metadata.
 * 3. Join its title lines up to the preamble or first structural heading.
 *
 * Failure cases:
 * - Missing pages or an unrecognized heading leave the stored title unchanged.
 *
 * Side effects:
 * - None. The caller decides whether to persist the title or use it in a read-only view.
 */
export function extractDocumentHeaderTitle(
  currentTitle: string,
  pages: unknown,
): string {
  const title = currentTitle.trim().normalize("NFC");
  if (/\s/u.test(title) && !LEGACY_MASTHEAD.test(title)) return currentTitle;
  if (!Array.isArray(pages) || typeof pages[0] !== "string") {
    return currentTitle;
  }

  const lines = pages[0]
    .normalize("NFC")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 30);
  const typeIndex = lines.findIndex(
    (line) => INSTRUMENT_HEADING.test(line) && !LAW_NUMBER_LINE.test(line),
  );
  if (typeIndex < 0) return currentTitle;

  const parts = [lines[typeIndex]];
  for (const line of lines.slice(typeIndex + 1, typeIndex + 5)) {
    if (TITLE_END.test(line)) break;
    parts.push(line);
  }
  return parts.join(" ");
}
