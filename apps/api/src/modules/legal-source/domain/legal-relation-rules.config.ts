/**
 * Static rule data for the deterministic legal-relation classifier. The classifier owns the order of
 * evaluation; this file owns the vocabulary, so a new Vietnamese formula is a data change.
 */
/**
 * PDF extraction often leaves a stray space inside a word ("Thay th ế", "bãi b ỏ"). Formula words are matched
 * tolerantly: a single optional space may sit between any two letters, and a space between words is one or more.
 */
/**
 * Business purpose: Turn a Vietnamese formula into a pattern that still matches when PDF extraction split a word.
 *
 * Business rules:
 * - A single optional space may separate any two letters of a word; spaces between words match one or more spaces.
 * - Regular-expression metacharacters in the phrase are matched literally.
 *
 * Execution flow:
 * 1. Split the phrase into words and its letters.
 * 2. Join letters with an optional-space pattern and words with a required-space pattern.
 *
 * Failure cases:
 * - None: any phrase yields a valid pattern fragment.
 *
 * Side effects:
 * - None: pure string construction.
 */
export const loose = (phrase: string): string =>
  phrase
    .split(/\s+/u)
    .map((word) =>
      [...word]
        .map((ch) => ch.replace(/[.*+?^${}()|[\]\\/-]/gu, "\\$&"))
        .join(String.raw`\s?`),
    )
    .join(String.raw`\s+`);

const INSTRUMENT_KINDS =
  "Luật|Bộ luật|Nghị định|Thông tư|Quyết định|Nghị quyết";
const INSTRUMENT_NUMBER = String.raw`\d+/(?:\d{4}/)?[\p{L}][\p{L}\d]*(?:-[\p{L}\d]+)*`;

export const LEGAL_RELATION_RULES = {
  /** Preamble ends at the first structural heading of the document body. */
  preambleEndPattern: /^\s*(?:Chương|Điều|Phần|Mục)\s+/imu,
  /** A document that "quy định chi tiết" others implements the provisions listed in its first article. */
  implementingHeaderPattern: new RegExp(loose("quy định chi tiết"), "iu"),
  scopeArticleLabel: "1",
  /** Amendment verbs; `được` before the verb means the cited text was amended earlier, not by this one. */
  amendmentVerbPattern: new RegExp(
    String.raw`(?<![\p{L}\p{N}])(?<!được\s)(${[
      loose("bãi bỏ"),
      String.raw`${loose("sửa đổi")},\s*${loose("bổ sung")}`,
      loose("sửa đổi"),
      loose("bổ sung"),
      loose("thay thế"),
    ].join("|")})(?![\p{L}\p{N}])`,
    "giu",
  ),
  /** How far before a reference the governing verb may sit. */
  verbMaxDistance: 400,
  /** Wording substitution: "cụm từ" shortly after the verb ("Thay thế, bãi bỏ một số cụm từ"). */
  phrasePattern: new RegExp(
    String.raw`^[^.:;\n]{0,25}${loose("cụm từ")}`,
    "iu",
  ),
  repealVerbPattern: new RegExp(`^${loose("bãi bỏ")}$`, "iu"),
  /** Whole-instrument replacement or expiry, spelled out with the instrument's number. */
  replaceInstrumentPatterns: [
    new RegExp(
      String.raw`(?<![\p{L}])(?:${loose("thay thế")}|${loose("bãi bỏ")})\s+((?:${INSTRUMENT_KINDS})\s+số\s+(${INSTRUMENT_NUMBER}))`,
      "iu",
    ),
    new RegExp(
      String.raw`((?:${INSTRUMENT_KINDS})\s+số\s+(${INSTRUMENT_NUMBER}))[^.;]{0,200}?\s+${loose("hết hiệu lực")}`,
      "iu",
    ),
  ],
  /**
   * A structural unit named before "của <instrument>" ("Chương II của", "Điều 3, 4 của", "Phụ lục I của") means the
   * expiry concerns that unit only, so it is not a whole-instrument replacement.
   */
  provisionPrefixPattern: new RegExp(
    String.raw`(?:${[
      "chương",
      "mục",
      "phần",
      "phụ lục",
      "tiểu mục",
      "điều",
      "khoản",
      "điểm",
    ]
      .map(loose)
      .join("|")})\s+[^.;:]{0,60}?(?<![\p{L}])${loose("của")}\s+$`,
    "iu",
  ),
  /** A sentence ends at a full stop, semicolon or colon followed by a space. */
  sentenceBoundaryPattern: /[.;:]\s+(?=\S)/gu,
  evidenceMaxCharacters: 500,
} as const;
