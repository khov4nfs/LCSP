// A numbered, lettered or bulleted item opens its own paragraph ("1." "1.2." "a)" "đ)" "A." "-").
const ITEM_MARKER = /^(?:\d+(?:\.\d+)*[.)]|\p{L}[.)]|[-•–])(?:\s|$)/u;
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
 * - A new paragraph starts at a numbered, lettered or bulleted item, at an article, chapter or section heading, when an upper-case heading meets ordinary text (either way), and when a finished sentence is followed by a capital letter.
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
