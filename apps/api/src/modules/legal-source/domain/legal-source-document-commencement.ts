import { LEGAL_SOURCE_CHUNK_STATUSES } from "@lcsp/contracts/legal-source";

// The original upload fallback is still present on historical document rows.
export const UNSTATED_DOCUMENT_EFFECT_STATUS = "NOT_STATED";
const { EFFECTIVE, FUTURE, UNKNOWN } = LEGAL_SOURCE_CHUNK_STATUSES;

// Match the single spaces produced by line normalization so the heading parser
// cannot backtrack over whitespace runs in extracted document text.
const ARTICLE = /^(?:#{1,6} )?Điều (\d{1,4}[a-z]?) ?[.:] ?(.*)$/iu;
const TITLE =
  /^(?:Hiệu lực(?: thi hành)?(?: và (?:trách nhiệm thi hành|tổ chức thực hiện))?|Điều khoản thi hành)\.?$/iu;
const SECTION_END =
  /^(?:#{1,6}\s+)?(?:Chương|Mục|Phần|Phụ lục|Nơi nhận)(?=$|[\s:.])/iu;
const APPENDIX = /^(?:#{1,6}\s+)?Phụ lục(?=$|[\s:.])/iu;
// Rationale: Count only whole-instrument commencement statements ("Luật này có hiệu lực...")
// so staggered article-specific clauses ("Các điều 11, 28 và 29 của Luật này có hiệu lực...")
// do not invalidate the document's primary effective date.
const INSTRUMENT_COMMENCEMENT =
  /(?:^|[.!?]\s+)(?:\d{1,3}[.)]\s+)?(?:Bộ luật|Luật|Nghị định|Thông tư|Quyết định|Nghị quyết|Pháp lệnh|Chỉ thị|Văn bản) này có hiệu lực(?: thi hành)? (?:(?:kể )?từ |vào )?ngày /giu;
// Codes use “Bộ luật này”; the demonstrative still excludes clauses about a different code.
// Allow an inline ", trừ ..." exception suffix (e.g. "trừ trường hợp quy định tại khoản 2 Điều này.")
// when the sentence still states the primary effective date of the entire instrument.
const DATE_SENTENCE =
  /(?:^|[.!?]\s+)(?:\d{1,3}[.)]\s+)?((?:Bộ luật|Luật|Nghị định|Thông tư|Quyết định|Nghị quyết|Pháp lệnh|Chỉ thị|Văn bản) này có hiệu lực(?: thi hành)? (?:kể )?từ ngày (?:(\d{1,2}) tháng (\d{1,2}) năm (\d{4})|(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})|(ký(?: ban hành)?))(?:,\s*trừ [^.\n]{1,200})?(?:\.(?:\/\.)?(?=\s|$)|$))/iu;
// Match the signed decision's location/date line above its title. Dates in the
// citation preamble, the gazette stamp, and the appendix cannot supply it.
const DECISION_NUMBER = /^Số\s*:\s*\d+(?:\/\d{4})?\/QĐ-[\p{L}\d-]+$/iu;
const DECISION_TITLE = /^QUYẾT ĐỊNH$/iu;
const SIGNING_DATE_LINE =
  /^[\p{L}][\p{L} .’-]{1,79}, ngày (\d{1,2}) tháng (\d{1,2}) năm (\d{4})$/iu;
const MAX_ARTICLE_LENGTH = 16_000;
const VIETNAM_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

type EvidenceChunk = {
  locator: string;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
};

/**
 * Business purpose: Resolve a decision's own signing date when its commencement depends on that date.
 * Business rules:
 * - Require one decision number and one location/date line before the decision title on the first page.
 * - Treat only the masthead as evidence of this decision's date.
 * Execution flow:
 * 1. Locate the decision title in the opening lines and isolate the masthead.
 * 2. Return the single matching date line and its date components when the decision number is present.
 * Failure cases:
 * - A missing title or number, a missing date, and conflicting date lines leave the date unresolved.
 * Side effects:
 * - Pure parsing. No publication lookup or row mutation.
 */
function extractDecisionSigningDate(firstPage: string) {
  const lines = firstPage
    .slice(0, 4_000)
    .split(/\r?\n/u)
    .map((line) => line.normalize("NFC").trim().replace(/\s+/gu, " "))
    .filter(Boolean)
    .slice(0, 30);
  const title = lines.findIndex((line) => DECISION_TITLE.test(line));
  if (title < 0) return undefined;
  const masthead = lines.slice(0, title);
  if (masthead.filter((line) => DECISION_NUMBER.test(line)).length !== 1) {
    return undefined;
  }
  const dates = masthead
    .map((line) => SIGNING_DATE_LINE.exec(line))
    .filter((match) => match !== null);
  if (dates.length !== 1) return undefined;
  const [excerpt, day, month, year] = dates[0];
  return { day, month, year, source: { page: 1, excerpt } };
}

/**
 * Business purpose: Adopt a reviewable statutory start date from the uploaded instrument.
 * Business rules:
 * - Require one main-body commencement article with an unconditional date for the entire instrument.
 * - A signing clause is eligible for decisions only when its own masthead supplies the signing date.
 * - A date about another instrument, staggered dates, and unresolved relative wording do not establish commencement.
 * Execution flow:
 * 1. Find the commencement article in retained pages and assemble wrapped lines.
 * 2. Validate the date and identify its source pages and matching chunk where available.
 * Failure cases:
 * - Missing text, qualifiers, multiple commencement articles or dates, invalid dates, and unsupported wording yield no candidate.
 * Side effects:
 * - Pure parsing. The caller decides whether to persist the candidate.
 */
export function extractDocumentCommencement(
  pages: readonly string[],
  chunks: readonly EvidenceChunk[],
) {
  let article: string | undefined;
  let inside = false;
  let text = "";
  const locations: { offset: number; page: number }[] = [];
  pagesLoop: for (const [index, page] of pages.entries()) {
    // Keep page offsets alongside normalized text so wrapped dates retain both source pages.
    for (const raw of page.split(/\r?\n/u)) {
      const line = raw.normalize("NFC").trim().replace(/\s+/gu, " ");
      if (!line) continue;
      // Appendices can contain template articles with their own independent dates.
      if (APPENDIX.test(line)) break pagesLoop;
      const heading = ARTICLE.exec(line);
      if (heading || SECTION_END.test(line)) {
        inside = Boolean(heading && TITLE.test(heading[2]));
        if (inside && heading) {
          if (article) return undefined;
          article = heading[1];
        }
        continue;
      }
      if (!inside) continue;
      if (text.length + line.length + 1 > MAX_ARTICLE_LENGTH) return undefined;
      locations.push({ offset: text.length, page: index + 1 });
      text += line + " ";
    }
  }
  text = text.trimEnd();
  if (!article) return undefined;
  const match = DATE_SENTENCE.exec(text);
  if (!match || [...text.matchAll(INSTRUMENT_COMMENCEMENT)].length !== 1) {
    return undefined;
  }

  const [
    ,
    excerpt,
    wordsDay,
    wordsMonth,
    wordsYear,
    slashDay,
    slashMonth,
    slashYear,
    relativeToSigning,
  ] = match;
  const signingDate =
    relativeToSigning && /^Quyết định này /iu.test(excerpt)
      ? extractDecisionSigningDate(pages[0])
      : undefined;
  const day = wordsDay ?? slashDay ?? signingDate?.day;
  const month = wordsMonth ?? slashMonth ?? signingDate?.month;
  const year = wordsYear ?? slashYear ?? signingDate?.year;
  if (!day || !month || !year) return undefined;
  const date = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  // A round trip through UTC rejects rolled-over dates such as 31 February.
  const timestamp = new Date(`${date}T00:00:00.000Z`);
  if (
    !Number.isFinite(timestamp.getTime()) ||
    !timestamp.toISOString().startsWith(date)
  )
    return undefined;

  const start = match.index + match[0].lastIndexOf(excerpt);
  let pageStart: number | null = null;
  let pageEnd: number | null = null;
  // Offsets are ordered. Stop once a line falls outside the cited sentence.
  for (const { offset, page } of locations) {
    if (offset >= start + excerpt.length) break;
    if (offset <= start) pageStart = page;
    pageEnd = page;
  }
  // When the worker splits the sentence across chunks, the retained page range
  // still points to the complete clause. Only cite a chunk that contains it.
  const chunk = chunks.find(
    (candidate) =>
      candidate.pageStart !== null &&
      pageStart !== null &&
      candidate.pageEnd !== null &&
      pageEnd !== null &&
      candidate.pageStart <= pageStart &&
      candidate.pageEnd >= pageEnd &&
      candidate.content
        .normalize("NFC")
        .replace(/\s+/gu, " ")
        .includes(excerpt),
  );
  return {
    date,
    article,
    pageStart,
    pageEnd,
    locator: chunk?.locator ?? null,
    excerpt,
    // The date needs both the clause and the first-page signing evidence.
    ...(signingDate ? { signingDateSource: signingDate.source } : {}),
  };
}

/**
 * Business purpose: Default a document's display status from its start date in Vietnam.
 * Business rules:
 * - Explicit statuses take precedence. An unreviewed document with a start date is FUTURE before that day and EFFECTIVE from that day.
 * Execution flow:
 * 1. Check that the stored status is eligible for projection and that a start date is present.
 * 2. Compare the start day with the Vietnamese calendar date at the time of the read.
 * Failure cases:
 * - With no start date, retain the stored status.
 * Side effects:
 * - Pure read projection. No chunk effect or version authority changes.
 */
export function projectDocumentEffectStatus(
  storedStatus: string,
  effectiveDate: Date | null,
  reviewed: boolean,
  now: Date,
): string {
  if (
    reviewed ||
    !effectiveDate ||
    (storedStatus !== UNSTATED_DOCUMENT_EFFECT_STATUS &&
      storedStatus !== UNKNOWN)
  )
    return storedStatus;
  return dateBasedDocumentEffectStatus(effectiveDate, now);
}

/**
 * Business purpose: Apply the configured commencement rule to a known legal-source date.
 * Business rules:
 * - An instrument defaults to FUTURE before its start day in Vietnam and EFFECTIVE from that day.
 * Execution flow:
 * 1. Derive the Vietnamese calendar day at the supplied instant.
 * 2. Compare that day with the document's date-only commencement.
 * Failure cases:
 * - Invalid Date inputs fail through ISO date conversion rather than yielding a status.
 * Side effects:
 * - Pure calendar comparison. Callers choose whether to persist or display the result.
 */
export function dateBasedDocumentEffectStatus(effectiveDate: Date, now: Date) {
  // The database stores the calendar date at UTC midnight; the evaluation
  // date follows Vietnam midnight, including for newly written chunks.
  const vietnamDay = new Date(now.getTime() + VIETNAM_UTC_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
  return effectiveDate.toISOString().slice(0, 10) > vietnamDay
    ? FUTURE
    : EFFECTIVE;
}
