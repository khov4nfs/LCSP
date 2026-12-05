// Quoted numbered items start a new paragraph so the legal text introduced
// by an amendment is visually separate from its lead-in.
const ITEM_MARKER = /^(?:[“"]?\d+(?:\.\d+)*[.)]|\p{L}[.)]|[-•–])(?:\s|$)/u;
// Article, chapter and section headings in mixed case; upper-case headings are caught by the heading test below.
const STRUCTURAL_HEADING =
  /^(?:Điều\s+\d+[\p{L}]?\s*[.:]|(?:Chương|Mục|Phần)\s+(?:\d+|[IVXLC]+)\s*(?:[.:–-].*)?$)/iu;
const SENTENCE_END = /[.;:?!]$/u;
// A heading needs a few letters so a lone acronym such as "AI" inside a table cell is not mistaken for one.
const MIN_HEADING_LETTERS = 6;

/**
 * Business purpose: Make legal source text readable on screen by joining the hard line breaks a PDF inserts at every wrapped line, while keeping the paragraphs the law itself separates.
 *
 * Business rules:
 * - Display only: every letter, digit and punctuation mark of the source stays in the same order; only line breaks become spaces. The stored chunk and its hash are never changed.
 * - A new paragraph starts at a numbered item (including inside an opening quote), a lettered or bulleted item, a structural heading, an upper-case heading boundary, or when a finished sentence is followed by a capital letter.
 * - Consecutive upper-case heading lines stay together as one heading, and table cells split over several lines are joined into one line of text.
 *
 * Execution flow:
 * 1. Trim each source line and drop empty ones.
 * 2. Decide for each line whether it opens a new paragraph or continues the previous one.
 * 3. Join continued lines with a single space and return the paragraphs separated by line breaks.
 *
 * Failure cases:
 * - Empty or whitespace-only text returns an empty string; text that matches no rule is returned as one paragraph, never altered or dropped.
 *
 * Side effects:
 * - None: pure string projection for presentation.
 */
export function reflowSourceText(text: string): string {
  const paragraphs: string[] = [];
  let previousLine = "";
  let previousIsHeading = false;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line) continue;
    const letters = (line.match(/\p{L}/gu) ?? []).length;
    const isHeading =
      letters >= MIN_HEADING_LETTERS && line === line.toLocaleUpperCase("vi");
    const first = line.charAt(0);
    const startsUpperCase =
      first !== first.toLocaleLowerCase("vi") &&
      first === first.toLocaleUpperCase("vi");
    const opensParagraph =
      paragraphs.length === 0 ||
      ITEM_MARKER.test(line) ||
      STRUCTURAL_HEADING.test(line) ||
      isHeading !== previousIsHeading ||
      (SENTENCE_END.test(previousLine) && startsUpperCase);
    if (opensParagraph) paragraphs.push(line);
    else paragraphs[paragraphs.length - 1] += ` ${line}`;
    previousLine = line;
    previousIsHeading = isHeading;
  }
  return paragraphs.join("\n");
}

// Only join complete Vietnamese syllables observed split in extracted legal PDFs,
// including "b ỏ" and "m ạng" in the cybersecurity law's amendment excerpt.
// Leave line breaks, tab-separated fields, and other word boundaries intact.
const PDF_SPLIT_SYLLABLES = [
  "bỏ",
  "cảm",
  "chuyển",
  "của",
  "dân",
  "dữ",
  "dựa",
  "dụng",
  "đại",
  "đạt",
  "điểm",
  "điều",
  "định",
  "động",
  "được",
  "giới",
  "hạn",
  "khoản",
  "lập",
  "liệu",
  "lý",
  "mạng",
  "này",
  "nhạy",
  "nhân",
  "người",
  "riêng",
  "tiết",
  "triển",
  "tuệ",
  "về",
  "xử",
];
// A PDF can also detach a syllable's consonant onset ("th ếcụm", "b ằng", "m ạng") for words outside the list above.
// A lowercase Vietnamese word never consists of consonants alone, so a consonant-only onset followed by a
// tone-marked vowel token is one syllable. A lone point label ("điểm b ở khoản 2") is excluded.
const ORPHAN_ONSET_GAP =
  /(?<![\p{L}\p{M}\p{N}_])(?<!(?:điểm|point)\p{Zs}+)(ngh|ng|nh|ch|gh|kh|ph|th|tr|gi|qu|[bcdđghklmnpqrstvx])[	\p{Zs}]+(?=[aăâeêioôơuưy\p{M}]*[ếềểễệằắẳẵặầấẩẫậảạẻẹẽỏọổốồỗộởờớỡợủụứừửữựỉịỷỵ])(?=\p{L})/giu;
const PDF_SPLIT_SYLLABLE = new RegExp(
  String.raw`(?<![\p{L}\p{M}\p{N}_])(?:${PDF_SPLIT_SYLLABLES.map((syllable) =>
    Array.from(syllable).join(String.raw`\p{Zs}*`),
  ).join("|")})(?![\p{L}\p{M}\p{N}_])`,
  "giu",
);

/**
 * Business purpose: Present legal citations without the spurious gaps inserted between PDF glyphs.
 * Business rules:
 * - Join supported syllables only at word boundaries using horizontal spaces.
 * - Preserve spelling, case, punctuation, legitimate word boundaries, line breaks and table tabs.
 * Execution flow:
 * 1. Match a supported syllable whose glyphs may be separated by spaces.
 * 2. Remove internal spaces from the matched source substring.
 * Failure cases:
 * - Words outside the supported PDF syllable list retain their original spacing.
 * Side effects:
 * - Only the displayed text changes. The API payload and original citation remain intact.
 */
export function formatLegalCitationText(text: string): string {
  return text
    .replace(PDF_SPLIT_SYLLABLE, (syllable) => syllable.replace(/\p{Zs}/gu, ""))
    .replace(ORPHAN_ONSET_GAP, "$1");
}

/**
 * Business purpose: Present an unresolved legal citation as a standalone target label.
 * Business rules:
 * - Capitalize the leading provision keyword and article designator.
 * - Keep the point letter and the clause wording inside a compound reference.
 * Execution flow:
 * 1. Repair PDF glyph spacing before recognizing provision keywords.
 * 2. Apply capitalization to the leading keyword and any article in that citation prefix.
 * Failure cases:
 * - Unrecognized prefixes, including instrument names, keep their original casing.
 * Side effects:
 * - Display only. Stored citations and evidence sentences keep their casing.
 */
export function formatLegalCitationLabel(text: string): string {
  // Limit casing changes to the citation prefix so an instrument name or title is preserved.
  return formatLegalCitationText(text)
    .trim()
    .replace(/^(điểm|khoản|chương|mục|phần|phụ lục)(?=\s)/iu, (keyword) =>
      keyword.charAt(0).toLocaleUpperCase("vi") + keyword.slice(1),
    )
    .replace(
      /^((?:điểm\s+\p{L}{1,2}\)?\s+)?(?:khoản\s+\d+\p{L}?\s+)?)điều(?=\s+(?:\d|này(?![\p{L}\p{M}])))/iu,
      "$1Điều",
    );
}

/**
 * Business purpose: Keep excerpts readable across PDF lines and page boundaries in legal relation previews.
 * Business rules:
 * - Repair glyph spacing on the original lines and preserve separate legal items in the excerpt.
 * Execution flow:
 * 1. Repair supported split syllables before joining lines.
 * 2. Reflow wrapped prose and drop empty PDF lines while keeping legal paragraph breaks.
 * Failure cases:
 * - An excerpt with no visible text renders as empty text.
 * Side effects:
 * - Only the displayed excerpt changes. Saved evidence and citation offsets remain intact.
 */
export function reflowLegalCitationExcerpt(text: string): string {
  return reflowSourceText(formatLegalCitationText(text));
}
