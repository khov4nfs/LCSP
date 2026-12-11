import {
  LEGAL_SOURCE_CHUNK_STATUSES as EFFECT,
  LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES,
  legalSourceExtractionGapSchema,
  LEGAL_GRAPH_INPUT_MODES as MODES,
  LEGAL_DOCUMENT_NODE_TYPES as N,
  LEGAL_REFERENCE_RESOLUTION_STATES as R,
  LEGAL_DOCUMENT_GRAPH as REVISION,
  type LegalDocumentGraph,
  type LegalDocumentNode,
  type LegalDocumentNodeType,
  type LegalDocumentReference,
  type LegalSourceChunkStatus,
  type LegalSourceDocumentCorpusRole,
} from "@lcsp/contracts/legal-source";
import { createHash } from "node:crypto";
import {
  LEGAL_STRUCTURE_HEADINGS,
  LEGAL_STRUCTURE_REFERENCE,
  structuralWordType,
} from "./document-structure.config.js";

export interface StructuralSourceChunk {
  id: string;
  locator: string;
  content: string;
  contentSha256: string;
  hierarchy: unknown;
  pageStart: number | null;
  pageEnd: number | null;
  legalEffectStatus?: LegalSourceChunkStatus;
  legalStatusSourceRef?: string | null;
}
export interface StructuralSourceDocument {
  documentId: string;
  title: string;
  sourceSha256: string;
  corpusRole?: LegalSourceDocumentCorpusRole;
  snapshotPath: string | null;
  extraction: unknown;
  provenance?: unknown;
  chunks: StructuralSourceChunk[];
}
/**
 * Business purpose: Carry recorded source-extraction gaps into graph and Agent views without converting them into legal conclusions.
 *
 * Business rules:
 * - Only an explicit `extraction.gaps` array is surfaced; absent gap metadata contributes no gap rows.
 * - Each gap must satisfy the shared extraction-gap contract and remains associated with its source document.
 * - Gap records describe extraction limitations, never legal propositions.
 *
 * Execution flow:
 * 1. Read each document's optional extraction-gap value.
 * 2. Reject a present non-array value and validate each entry with the shared schema.
 * 3. Attach document identity and sort the resulting gaps by document, page, and kind.
 *
 * Failure cases:
 * - A malformed gap container throws an error; schema-invalid entries propagate the schema parser's failure.
 *
 * Side effects:
 * - None: the function returns a derived, sorted view of the supplied extraction metadata.
 */
export function extractionGapsOf(
  documents: ReadonlyArray<
    Pick<StructuralSourceDocument, "documentId" | "extraction">
  >,
) {
  return documents
    .flatMap((document) => {
      const extraction = document.extraction as { gaps?: unknown } | null;
      if (!extraction || extraction.gaps === undefined) return [];
      if (!Array.isArray(extraction.gaps))
        throw new Error("Malformed source extraction gaps");
      return extraction.gaps.map((value) => ({
        documentId: document.documentId,
        ...legalSourceExtractionGapSchema.parse(value),
      }));
    })
    .sort(
      (a, b) =>
        a.documentId.localeCompare(b.documentId) ||
        (a.page ?? 0) - (b.page ?? 0) ||
        a.kind.localeCompare(b.kind),
    );
}

interface DraftNode {
  nodeType: LegalDocumentNodeType;
  parent: DraftNode | null;
  ordinal: number;
  label: string;
  title: string;
  path: string;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  charStart: number | null;
  charEnd: number | null;
  rank: number;
}
/**
 * Business purpose: Derive deterministic SHA-256 identities for legal-document graph content and structural nodes.
 *
 * Business rules:
 * - The digest covers the JSON serialization exactly as emitted, so callers must build values in the intended property and array order.
 * - Hashes identify supplied structure and content; they do not certify legal meaning or evidentiary sufficiency.
 *
 * Execution flow:
 * 1. Serialize the supplied value with JSON.stringify.
 * 2. Hash that serialization with SHA-256 and return its hexadecimal digest.
 *
 * Failure cases:
 * - Values that cannot be serialized by JSON.stringify propagate a runtime error rather than receiving an unstable identity.
 *
 * Side effects:
 * - None: hashing is performed in memory without changing the source value.
 */
export function structuralHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
/**
 * Business purpose: Normalize node text before calculating a structure-based content fingerprint.
 *
 * Business rules:
 * - Unicode is normalized to NFC, whitespace runs collapse to one space, and surrounding whitespace is removed.
 * - Normalization is for stable structural identity and does not replace the original text stored in a graph node.
 *
 * Execution flow:
 * 1. Convert the string to NFC.
 * 2. Collapse whitespace runs and trim the result.
 *
 * Failure cases:
 * - No domain rejection is added; invalid runtime inputs propagate ordinary string-method errors.
 *
 * Side effects:
 * - None: this helper returns a new normalized string without mutating source text.
 */
const normalized = (text: string) =>
  text.normalize("NFC").replace(/\s+/gu, " ").trim();
/**
 * Business purpose: Create the normalized lookup key used to resolve structural labels inside a legal-source document.
 *
 * Business rules:
 * - Node type remains part of the key, while the label is lowercased using the fixed en-US locale.
 * - This key is a lookup aid and does not establish a cross-document legal reference by itself.
 *
 * Execution flow:
 * 1. Lowercase the label using the fixed locale.
 * 2. Prefix it with the supplied node type and the graph lookup separator.
 *
 * Failure cases:
 * - Empty type or label values are composed as provided; callers own structural input validation.
 *
 * Side effects:
 * - None: a key string is returned without changing either input.
 */
const key = (type: string, label: string) =>
  `${type}:${label.toLocaleLowerCase("en-US")}`;

/**
 * Business purpose: Create an in-memory node builder that assigns stable paths and sibling ordinals during document parsing.
 *
 * Business rules:
 * - Repeated type/label paths receive occurrence suffixes so distinct repeated headings remain addressable.
 * - Each node's ordinal is local to its parent, and newly created nodes begin with empty content and unknown source ranges.
 *
 * Execution flow:
 * 1. Initialize the ordered node list, repeated-path counter, and per-parent child counter.
 * 2. Return the list with an `add` operation that assigns identity, path, and ordinal while appending each new node.
 *
 * Failure cases:
 * - No domain failure is raised for repeated labels; malformed parent or label inputs propagate ordinary runtime errors.
 *
 * Side effects:
 * - Mutates only the builder's in-memory node list and counters; it does not persist graph data.
 */
function createDrafts() {
  const nodes: DraftNode[] = [];
  const repeats = new Map<string, number>();
  const childCounts = new Map<DraftNode | null, number>();
  /**
   * Business purpose: Add one structural node to the current document parse with a deterministic path and sibling position.
   *
   * Business rules:
   * - The structural path combines parent path, lowercase node type, and lowercase label.
   * - Duplicate base paths get an occurrence suffix, while ordinals advance independently for each parent.
   *
   * Execution flow:
   * 1. Derive the base path and increment its occurrence counter.
   * 2. Build the draft node with the parent's next ordinal and empty content/source spans.
   * 3. Advance the parent's sibling counter, append the node, and return it.
   *
   * Failure cases:
   * - Invalid values that cannot produce a path propagate runtime errors; repeated labels are disambiguated rather than rejected.
   *
   * Side effects:
   * - Updates the enclosing builder's counters and node list only.
   */
  const add = (
    type: LegalDocumentNodeType,
    label: string,
    title: string,
    parent: DraftNode | null,
    rank: number,
  ) => {
    const base = `${parent?.path ?? ""}/${type.toLowerCase()}/${label.toLowerCase()}`;
    const repeat = (repeats.get(base) ?? 0) + 1;
    repeats.set(base, repeat);
    const node: DraftNode = {
      nodeType: type,
      label,
      title,
      parent,
      rank,
      ordinal: childCounts.get(parent) ?? 0,
      path: base + (repeat > 1 ? `/occurrence/${repeat}` : ""),
      content: "",
      pageStart: null,
      pageEnd: null,
      charStart: null,
      charEnd: null,
    };
    childCounts.set(parent, node.ordinal + 1);
    nodes.push(node);
    return node;
  };
  return { nodes, add };
}

// A bare appendix heading is treated as a form catalog only when its next
// nonempty line explicitly identifies the collection in the official text.
const FORM_CATALOG_HEADING = /^phụ\s+lục$/iu;
const FORM_CATALOG_TITLE = /^danh\s+mục\s+(?:hồ\s+sơ\s+và\s+)?biểu\s+mẫu$/iu;
// A title separated by a colon, or an ID on its own line, starts the form body.
// Catalog rows contain the ID and description without the colon.
const FORM_HEADING = /^mẫu\s+(?:số\s+)?([a-z]*\d+[a-z]?)(?:\s*:\s*(.*))?$/iu;
const FORM_CATALOG_PATH = /\/annex\/forms(?:\/|$)/u;

/**
 * Business purpose: Convert extracted page text into a reviewable legal-document hierarchy while retaining source spans and body text.
 *
 * Business rules:
 * - Only configured structural headings and the supported numbered/lettered forms create legal hierarchy nodes.
 * - Once an issued form catalog starts, its forms and named parts retain their own boundaries and their numbered fields remain form text.
 * - Unrecognized Markdown headings are kept as UNSTRUCTURED_BLOCK nodes; ordinary prose stays in its current node.
 * - Preserve a wrapped Vietnamese Article title immediately before its first numbered clause. A lowercase continuation is not promoted to a duplicate heading.
 *
 * Execution flow:
 * 1. Create the document root and walk pages and physical lines in source order.
 * 2. Recognize configured headings or contextual clause/paragraph and point labels, preserving generic Markdown headings separately.
 * 3. Update the hierarchy stack, append each raw line to its owner, and track character and available page ranges.
 * 4. Return the ordered draft nodes for deterministic graph identity assignment.
 *
 * Failure cases:
 * - Unrecognized legal structure remains body text or an unstructured block instead of receiving a guessed legal node type.
 * - Malformed document or page inputs propagate ordinary parsing/runtime errors.
 *
 * Side effects:
 * - Mutates only draft nodes held in memory; the extracted source document is not changed or persisted.
 */
function parseText(document: StructuralSourceDocument, pages: string[]) {
  const draft = createDrafts();
  const root = draft.add(
    N.DOCUMENT,
    document.documentId,
    document.title,
    null,
    0,
  );
  const stack = [root];
  let offset = 0;
  const paged =
    (document.extraction as { pageCount?: number | null })?.pageCount != null;
  let vietnameseArticle = false;
  let precedingPhysicalLine: string | null = null;
  let genericHeadingOrdinal = 0;
  let inFormCatalog = false;
  for (const [pageIndex, page] of pages.entries()) {
    const physicalLines = page.split("\n");
    for (const [lineIndex, raw] of physicalLines.entries()) {
      const line = raw.replace(/^\s*#{1,6}\s+/u, "").trim();
      let namedHeading = false;
      let heading: {
        type: LegalDocumentNodeType;
        rank: number;
        label: string;
        title: string;
      } | null = null;
      if (!inFormCatalog && FORM_CATALOG_HEADING.test(line)) {
        const title = physicalLines
          .slice(lineIndex + 1)
          .find((candidate) => candidate.trim())
          ?.trim();
        if (title && FORM_CATALOG_TITLE.test(title)) {
          // Close the body before reading the annex so a form's "Điều 7"
          // cannot inherit the final chapter or compete for a body locator.
          heading = { type: N.ANNEX, rank: 1, label: "forms", title };
          inFormCatalog = true;
        }
      }
      const form = inFormCatalog ? FORM_HEADING.exec(line) : null;
      if (form) {
        heading = {
          type: N.UNSTRUCTURED_BLOCK,
          rank: 2,
          label: form[1],
          title: line,
        };
      }
      for (const spec of LEGAL_STRUCTURE_HEADINGS) {
        if (heading) break;
        if (inFormCatalog && spec.type !== N.PART) continue;
        const match = spec.pattern.exec(line);
        if (match) {
          namedHeading = true;
          heading = {
            type: spec.type,
            rank: inFormCatalog ? 3 : spec.rank,
            label: match[1],
            title: match[2] ?? "",
          };
          if (spec.type === N.ARTICLE) {
            vietnameseArticle = /^điều\b/iu.test(line);
            const continuation = physicalLines[lineIndex + 1]?.trim() ?? "";
            const following = physicalLines[lineIndex + 2]?.trim() ?? "";
            // A lower-case heading continuation directly before the first
            // numbered clause belongs to the title, not to the clause text.
            if (
              vietnameseArticle &&
              /[\p{L}\p{M}]$/u.test(heading.title) &&
              /^\p{Ll}/u.test(continuation) &&
              /^(?:1[.)]|\(1\))\s/u.test(following)
            ) {
              heading.title += ` ${continuation}`;
            }
          }
          break;
        }
      }
      if (
        !heading &&
        !inFormCatalog &&
        stack.some((n) =>
          [N.ARTICLE, N.SECTION, N.ANNEX, N.SCHEDULE].includes(
            n.nodeType as typeof N.ARTICLE,
          ),
        )
      ) {
        const number = /^(?:\((\d+)\)|(\d+)[.)])\s+(\S.*)$/u.exec(line);
        const letter = /^(?:\(([\p{L}])\)|([\p{L}])\))\s+(\S.*)$/u.exec(line);
        if (number)
          heading = {
            type: vietnameseArticle ? N.CLAUSE : N.PARAGRAPH,
            rank: 8,
            label: number[1] ?? number[2],
            title: "",
          };
        else if (letter)
          heading = {
            type: stack.some((n) => n.rank === 8) ? N.POINT : N.SUBSECTION,
            rank: stack.some((n) => n.rank === 8) ? 10 : 7,
            label: letter[1] ?? letter[2],
            title: "",
          };
      }
      // A line-wrapped continuation such as "referred to in\nparagraph 1."
      // must not create a duplicate structural paragraph. Only a lowercase,
      // title-less candidate directly after an unfinished physical line is
      // ambiguous; keep it as body text rather than fabricate a new node.
      if (
        namedHeading &&
        heading &&
        !heading.title &&
        precedingPhysicalLine !== null &&
        /^\p{Ll}/u.test(line) &&
        /[\p{L}\p{N}]$/u.test(precedingPhysicalLine.trim())
      )
        heading = null;
      // Markdown heading marks are generic document syntax, not legal labels.
      // Preserve unrecognized sections as independent, reviewable blocks.
      if (!heading && !inFormCatalog) {
        const markdown = /^\s{0,3}(#{1,6})\s+(\S.*)$/u.exec(raw);
        if (markdown)
          heading = {
            type: N.UNSTRUCTURED_BLOCK,
            rank: 1 + markdown[1].length * 2,
            label: String(++genericHeadingOrdinal),
            title: markdown[2],
          };
      }
      if (heading) {
        while (stack.length > 1 && stack[stack.length - 1].rank >= heading.rank)
          stack.pop();
        const node = draft.add(
          heading.type,
          heading.label,
          heading.title,
          stack[stack.length - 1],
          heading.rank,
        );
        node.charStart = offset;
        stack.push(node);
      }
      const current = stack[stack.length - 1];
      current.content += (current.content ? "\n" : "") + raw;
      for (const node of stack) {
        node.charStart ??= offset;
        node.charEnd = offset + raw.length;
        if (paged) {
          node.pageStart ??= pageIndex + 1;
          node.pageEnd = pageIndex + 1;
        }
      }
      offset += raw.length + 1;
      precedingPhysicalLine = raw;
    }
  }
  return draft.nodes;
}

/**
 * Business purpose: Adapt legacy chunk-based legal-source content into graph nodes without inventing unavailable document offsets.
 *
 * Business rules:
 * - Existing chunk text is retained; hierarchy comes only from recorded chapter metadata and recognized locator segments.
 * - A chunk explicitly marked UNCLASSIFIED stays under an unstructured node even if its locator resembles an Article, Clause, or Point.
 * - Retrieval suffixes are not treated as legal hierarchy, and character spans remain null because legacy chunk offsets are not document offsets.
 * - Points recognized inside a legacy clause get structural nodes while the chunk remains mapped to its original clause owner.
 *
 * Execution flow:
 * 1. Create a document root and sort chunks by locator for stable processing.
 * 2. Build chapter metadata and supported locator hierarchy for classified chunks; route unclassified chunks to an unstructured owner.
 * 3. Split lettered points into child nodes where recognized and aggregate stored page spans upward.
 * 4. Clear unavailable character spans and return both nodes and chunk-owner mappings.
 *
 * Failure cases:
 * - Missing or unrecognized hierarchy remains under a generic unstructured node rather than being inferred from content semantics.
 * - Malformed hierarchy values may fail through ordinary runtime operations; source chunks are not fabricated to repair them.
 *
 * Side effects:
 * - Mutates only the newly created in-memory draft nodes; historical source chunks and metadata remain unchanged.
 */
function adaptLegacy(document: StructuralSourceDocument) {
  const draft = createDrafts();
  const root = draft.add(
    N.DOCUMENT,
    document.documentId,
    document.title,
    null,
    0,
  );
  const byPath = new Map<string, DraftNode>();
  const ownerByChunk = new Map<string, DraftNode>();
  const sorted = [...document.chunks].sort((a, b) =>
    a.locator.localeCompare(b.locator, "en", { numeric: true }),
  );
  for (const chunk of sorted) {
    const h = (chunk.hierarchy ?? {}) as Record<string, unknown>;
    let parent = root;
    const chapterNumber = h.chapterNumber;
    if (typeof chapterNumber === "string" && chapterNumber) {
      const p = `chapter/${chapterNumber}`;
      if (!byPath.has(p))
        byPath.set(
          p,
          draft.add(
            N.CHAPTER,
            chapterNumber,
            typeof h.chapterTitle === "string" ? h.chapterTitle : "",
            root,
            3,
          ),
        );
      parent = byPath.get(p)!;
    }
    // Retrieval suffixes and explicit UNCLASSIFIED markers never become legal hierarchy levels.
    const parts =
      h.structureClassification === "UNCLASSIFIED"
        ? []
        : chunk.locator.replace(/::part-\d+$/u, "").split("::");
    for (const [index, part] of parts.entries()) {
      const match = /^(art|cl|pt|sec|annex|schedule)-(.+)$/u.exec(part);
      if (!match) continue;
      const types = {
        art: N.ARTICLE,
        cl: N.CLAUSE,
        pt: N.POINT,
        sec: N.SECTION,
        annex: N.ANNEX,
        schedule: N.SCHEDULE,
      } as const;
      const type = types[match[1] as keyof typeof types];
      const p = `${parent.path}/${parts.slice(0, index + 1).join("::")}`;
      if (!byPath.has(p))
        byPath.set(
          p,
          draft.add(
            type,
            match[2],
            type === N.ARTICLE
              ? typeof h.articleTitle === "string"
                ? h.articleTitle
                : ""
              : "",
            parent,
            index + 6,
          ),
        );
      parent = byPath.get(p)!;
    }
    if (parent === root || parent.nodeType === N.CHAPTER) {
      const p = `${parent.path}/unstructured`;
      if (!byPath.has(p))
        byPath.set(p, draft.add(N.UNSTRUCTURED_BLOCK, "body", "", parent, 12));
      parent = byPath.get(p)!;
    }
    ownerByChunk.set(chunk.id, parent);
    parent.content += (parent.content ? "\n" : "") + chunk.content;
    if (chunk.pageStart !== null)
      parent.pageStart = Math.min(
        parent.pageStart ?? chunk.pageStart,
        chunk.pageStart,
      );
    if (chunk.pageEnd !== null)
      parent.pageEnd = Math.max(parent.pageEnd ?? chunk.pageEnd, chunk.pageEnd);
  }
  // Points inside a historical clause get source identities while the chunk retains its clause owner.
  for (const parent of [...draft.nodes]) {
    if (
      ![N.CLAUSE, N.ARTICLE, N.PARAGRAPH].includes(
        parent.nodeType as typeof N.CLAUSE,
      )
    )
      continue;
    let current = parent;
    const content = parent.content;
    parent.content = "";
    let char = 0;
    for (const line of content.split("\n")) {
      const match = /^([\p{L}])\)\s+/u.exec(line);
      if (match) {
        current = draft.add(N.POINT, match[1], "", parent, 10);
        current.charStart = char;
      }
      current.content += (current.content ? "\n" : "") + line;
      char += line.length + 1;
      // Legacy offsets are absent: never label chunk-relative offsets as document character spans.
    }
  }
  for (const node of [...draft.nodes].reverse()) {
    node.charStart = null;
    node.charEnd = null;
    if (node.parent && node.pageStart !== null)
      node.parent.pageStart = Math.min(
        node.parent.pageStart ?? node.pageStart,
        node.pageStart,
      );
    if (node.parent && node.pageEnd !== null)
      node.parent.pageEnd = Math.max(
        node.parent.pageEnd ?? node.pageEnd,
        node.pageEnd,
      );
  }
  return { nodes: draft.nodes, ownerByChunk };
}

/**
 * Business purpose: Extract normalized printed legal-instrument identifiers for matching source documents by citation identity.
 *
 * Business rules:
 * - Only the configured number/year/instrument-code shape is recognized.
 * - Whitespace is removed and the identifier is uppercased with the Vietnamese locale; identifiers do not establish legal effect.
 *
 * Execution flow:
 * 1. Find each identifier-shaped substring in the supplied title or text.
 * 2. Normalize every match and return the identifiers in source order.
 *
 * Failure cases:
 * - Text with no matching instrument identifier returns an empty list rather than a guessed identifier.
 *
 * Side effects:
 * - None: matching and normalization operate only on the supplied string.
 */
export function legalDocumentIdentifiers(value: string): string[] {
  return [
    ...value.matchAll(
      // A PDF gap may split "NĐ -CP" or "NĐ- CP". Require an adjacent
      // dash on one side and a short uppercase code on the spaced branch.
      /(?<![\p{L}\p{N}])\d+\s*\/\s*(?:\d{4}\s*\/\s*)?[\p{L}][\p{L}\d]*(?:[-–][\p{L}\d]+|(?:[\t\p{Zs}]+[-–]|[-–][\t\p{Zs}]+)[A-ZĐ0-9]{2,5}(?![\p{L}\p{N}]))*/gu,
    ),
  ].map((m) => m[0].replace(/\s/gu, "").toLocaleUpperCase("vi"));
}

/**
 * Business purpose: Normalize a supported legal locator into a structural-path suffix for exact graph lookup.
 *
 * Business rules:
 * - Recognized English and Vietnamese shorthand terms map to configured node types; canonical structural paths are also accepted.
 * - Unsupported or malformed locator forms stay unresolved as null; this formatter does not choose among matching nodes.
 *
 * Execution flow:
 * 1. Normalize case and trim surrounding slashes, then split shorthand paths on `::`.
 * 2. Translate recognized shorthand segments to canonical node-type path segments.
 * 3. For non-shorthand input, accept only the supported canonical structural-path grammar.
 *
 * Failure cases:
 * - Any unrecognized shorthand segment or invalid canonical path returns null so callers can reject or preserve unresolved state.
 *
 * Side effects:
 * - None: the helper produces a path suffix in memory without querying or altering the graph.
 */
export function legalLocatorSuffix(locator: string): string | null {
  const aliases: Record<string, string> = {
    art: "article",
    article: "article",
    điều: "article",
    cl: "clause",
    clause: "clause",
    khoản: "clause",
    paragraph: "clause",
    pt: "point",
    point: "point",
    điểm: "point",
    chap: "chapter",
    chapter: "chapter",
    chương: "chapter",
    sec: "section",
    section: "section",
    mục: "section",
    annex: "annex",
    "phụ lục": "annex",
    part: "part",
    phần: "part",
    table: "table",
    bảng: "table",
  };
  const parts = locator
    .toLocaleLowerCase("vi")
    .replace(/^\/+|\/+$/gu, "")
    .split("::");
  if (
    parts.length > 1 ||
    /^(art|cl|pt|chap|sec|annex|part|table|article|điều|clause|khoản|point|điểm|chapter|chương|section|mục)[-\s]/u.test(
      parts[0],
    )
  ) {
    const segments = parts.map((p) =>
      /^(art|cl|pt|chap|sec|annex|part|table|article|điều|clause|khoản|point|điểm|chapter|chương|section|mục)[-\s]([\p{L}\d.-]+)$/u.exec(
        p.trim(),
      ),
    );
    if (segments.some((s) => !s)) return null;
    return segments.map((s) => `/${aliases[s![1]] ?? s![1]}/${s![2]}`).join("");
  }
  return /^(?:(?:document|part|title|chapter|subchapter|section|subsection|article|clause|paragraph|point|item|annex|schedule|table|unstructured_block)\/[\p{L}\d._-]+)(?:\/(?:[a-z_]+)\/[\p{L}\d._-]+)*$/u.test(
    parts[0],
  )
    ? "/" + parts[0]
    : null;
}

/**
 * Business purpose: Build syntactic cross-reference records between legal-document graph nodes for source navigation.
 *
 * Business rules:
 * - References are resolved only from recognized text patterns, document identity, and structural ancestry; no legal relation type or legal meaning is inferred.
 * - One candidate is RESOLVED, multiple candidates are AMBIGUOUS, and no candidates are UNRESOLVED.
 * - Structural headings that identify their own node are excluded from self-reference records.
 *
 * Execution flow:
 * 1. Index nodes by identity and by document-scoped type/label, and collect document instrument identifiers.
 * 2. For each node, determine the relevant instrument scope and inspect configured reference patterns.
 * 3. Resolve candidate nodes within that scope and emit stable, source-offset reference records.
 *
 * Failure cases:
 * - Unrecognized reference wording is omitted; recognized wording with no target is retained as UNRESOLVED.
 * - Malformed node data may propagate ordinary map or string-operation errors rather than yielding fabricated targets.
 *
 * Side effects:
 * - None: the function builds reference records in memory and does not alter graph nodes or source content.
 */
/**
 * Business purpose: Extract the document's own masthead/header text above any "Căn cứ" preamble citations.
 * Business rules:
 * - Only lines preceding "Căn cứ" or enacting clauses belong to the document's own header so cited laws are never mistaken for the document's own identity.
 * Execution flow:
 * 1. Split content before the first preamble citation ("Căn cứ") or enacting phrase.
 * 2. Collapse whitespace and trim.
 * Failure cases:
 * - Empty content returns an empty string.
 * Side effects:
 * - None: pure string extraction.
 */
export function extractDocumentHeaderText(content: string): string {
  const head = content.split(
    /(?<![\p{L}\p{N}_])(?:căn\s+cứ|theo\s+đề\s+nghị|chính\s+phủ\s+ban\s+hành|quốc\s+hội\s+ban\s+hành)(?![\p{L}\p{N}_])/iu,
    1,
  )[0];
  return head.replace(/\s+/gu, " ").trim();
}

/**
 * Business purpose: Extract declared instrument name-to-identifier pairs from a document's "Căn cứ ..." preamble.
 * Business rules:
 * - Recognizes Vietnamese "Căn cứ <Instrument Name> số <Identifier>" declarations.
 * - Preserves both the normalized instrument name key and the human-readable "<Name> số <Identifier>" label.
 * Execution flow:
 * 1. Scan the document preamble for "Căn cứ <Name> số <Identifier>" patterns.
 * 2. Return a map keyed by normalized lowercase instrument name.
 * Failure cases:
 * - Unrecognized preamble lines are ignored without throwing.
 * Side effects:
 * - None: pure read-only extraction.
 */
export function extractPreambleInstrumentDeclarations(
  content: string,
): Map<string, { identifier: string; label: string }> {
  const map = new Map<string, { identifier: string; label: string }>();
  const pattern =
    /(?<![\p{L}\p{N}_])Căn\s+cứ\s+((?:Luật|Bộ\s+luật|Nghị\s+định|Thông\s+tư|Quyết\s+định|Nghị\s+quyết)\s+[^;\n]+?)\s+số\s+([0-9]+\/[0-9]{4}\/[A-ZĐ0-9-]+)(?![\p{L}\p{N}_])/giu;
  for (const match of content.matchAll(pattern)) {
    const rawName = match[1].replace(/\s+/gu, " ").trim();
    const id = normalized(match[2].trim());
    const keyName = normalized(rawName).toLocaleLowerCase("vi");
    if (keyName && id && !map.has(keyName)) {
      map.set(keyName, {
        identifier: id,
        label: `${rawName} số ${match[2].trim()}`,
      });
    }
  }
  return map;
}

// Explicit relative references are internal even when the enclosing lead-in names another instrument.
// PDF glyph positioning can insert horizontal gaps inside locator words.
// The token patterns preserve original match indices and never join across lines.
const PDF_GLYPH_GAP = String.raw`[\t\p{Zs}]*`;
const VI_ARTICLE_WORD = Array.from("điều").join(PDF_GLYPH_GAP);
const VI_CLAUSE_WORD = Array.from("khoản").join(PDF_GLYPH_GAP);
const VI_POINT_WORD = Array.from("điểm").join(PDF_GLYPH_GAP);
const VI_THIS_WORD = Array.from("này").join(PDF_GLYPH_GAP);
const VI_OF_WORD = Array.from("của").join(PDF_GLYPH_GAP);
const INSTRUMENT_SCOPE_PREFIX = new RegExp(
  String.raw`^(?:${VI_OF_WORD}\s+|of\s+(?:(?:the|another)\s+)?)`,
  "iu",
);
const LOCAL_PROVISION_REFERENCE_END = new RegExp(
  String.raw`(?:${VI_ARTICLE_WORD}|${VI_CLAUSE_WORD})\s+${VI_THIS_WORD}$`,
  "iu",
);
// A local instrument suffix can include a physical line break or a glyph
// gap inside "này"; it takes priority over inherited external names.
const SELF_INSTRUMENT_SUFFIX = new RegExp(
  String.raw`^\s*(?:${VI_OF_WORD}\s+)?(?:luật|bộ\s+luật|nghị\s+định|thông\s+tư|quyết\s+định|nghị\s+quyết|pháp\s+lệnh|chỉ\s+thị)\s+${VI_THIS_WORD}(?![\p{L}\p{N}_])`,
  "iu",
);
const FORM_ARTICLE_REFERENCE = new RegExp(
  String.raw`^${VI_ARTICLE_WORD}\s+\d+[a-z]?$`,
  "iu",
);

/**
 * Business purpose: Identify the missing target instrument name and number (e.g. "Luật Trí tuệ nhân tạo số 134/2025/QH15") when a cross-reference cannot be resolved in the current version.
 * Business rules:
 * - Inspect the reference's trailing context and ancestor structural lead-ins for an explicit external instrument name.
 * - Cross-check the originating document's "Căn cứ <Name> số <ID>" preamble to enrich the missing label with its official identifier.
 * Execution flow:
 * 1. Find the originating node and its document root node.
 * 2. Extract any named external instrument from the node suffix or ancestor lead-in.
 * 3. Look up the normalized name in the document's preamble declarations and return the full label (or raw name).
 * Failure cases:
 * - Self-references to the current instrument, article or clause and missing nodes return undefined.
 * Side effects:
 * - None: pure in-memory inspection.
 */
export function resolveRequiredInstrumentLabel(input: {
  fromNodeId: string;
  charStart: number;
  text: string;
  nodes: ReadonlyMap<
    string,
    {
      nodeId: string;
      documentId: string;
      nodeType: string;
      parentNodeId: string | null;
      title: string;
      content: string;
    }
  >;
}): string | undefined {
  // A missing local provision does not imply another instrument is missing from the library.
  if (LOCAL_PROVISION_REFERENCE_END.test(input.text)) return undefined;
  const originNode = input.nodes.get(input.fromNodeId);
  if (!originNode) return undefined;

  let docNode = originNode;
  const visited = new Set<string>();
  while (
    docNode.nodeType !== N.DOCUMENT &&
    docNode.parentNodeId &&
    !visited.has(docNode.nodeId)
  ) {
    visited.add(docNode.nodeId);
    const parent = input.nodes.get(docNode.parentNodeId);
    if (!parent) break;
    docNode = parent;
  }
  const declarations =
    docNode.nodeType === N.DOCUMENT
      ? extractPreambleInstrumentDeclarations(docNode.content)
      : new Map<string, { identifier: string; label: string }>();

  /**
   * Business purpose: Extract a named external legal instrument phrase from reference suffix or ancestor lead-in text.
   * Business rules:
   * - Ignores self-references ("Luật này", "Nghị định này") and strips leading prepositions or list introducers.
   * Execution flow:
   * 1. Scan `candidateText` for Vietnamese or English instrument-type patterns.
   * 2. Clean leading prepositions and trailing list-introducer suffixes, returning the first non-self-referential match.
   * Failure cases:
   * - Returns `undefined` when no external instrument phrase is matched.
   * Side effects:
   * - Pure read-only text extraction.
   */
  const extractNamed = (candidateText: string): string | undefined => {
    const pattern =
      /(?:của\s+|of\s+(?:the\s+)?)(?:luật|bộ luật|nghị định|thông tư|quyết định|law|act|decree|regulation)\s+[^.;:\n]+|(?:luật|bộ luật|nghị định|thông tư|quyết định|law|act|decree|regulation)\s+(?!này\b)[^.;:\n]+/giu;
    for (const m of candidateText.matchAll(pattern)) {
      const cleaned = m[0]
        .replace(INSTRUMENT_SCOPE_PREFIX, "")
        .replace(/\s+(?:bao\s+gồm|gồm|như\s+sau|sau\s+đây)\s*:?\s*$/iu, "")
        .replace(/[:\s]+$/u, "")
        .trim();
      if (!cleaned || SELF_INSTRUMENT_SUFFIX.test(cleaned)) {
        continue;
      }
      return cleaned;
    }
    return undefined;
  };

  const afterReference = originNode.content.slice(
    input.charStart + input.text.length,
  );
  // A missing local provision cannot make the source instrument go missing.
  if (SELF_INSTRUMENT_SUFFIX.test(afterReference)) return undefined;
  const suffix = afterReference.split(/[;\n]/u, 1)[0];
  let named = extractNamed(suffix);
  if (!named) {
    let owner: typeof originNode | undefined = originNode;
    const ownerVisited = new Set<string>();
    while (
      owner &&
      owner.nodeType !== N.DOCUMENT &&
      !ownerVisited.has(owner.nodeId)
    ) {
      ownerVisited.add(owner.nodeId);
      const leadIn = owner.content.replace(/\s+/gu, " ").trim();
      const context = owner.title || (leadIn.endsWith(":") ? leadIn : "");
      named = extractNamed(context);
      if (named) break;
      owner = owner.parentNodeId
        ? input.nodes.get(owner.parentNodeId)
        : undefined;
    }
  }
  if (!named) return undefined;

  const keyName = normalized(named).toLocaleLowerCase("vi");
  const declared =
    declarations.get(keyName) ??
    [...declarations.entries()]
      .sort((a, b) => b[0].length - a[0].length)
      .find(
        ([k]) => keyName.startsWith(`${k} `) || keyName.startsWith(`${k},`),
      )?.[1];
  if (declared) return declared.label;

  const ids = legalDocumentIdentifiers(named);
  return ids.length ? named : named;
}

/** The line after a locator that continues it with the instrument it belongs to. */
const WRAPPED_INSTRUMENT_LINE = new RegExp(
  String.raw`^\n[ \t]*((?:${VI_OF_WORD}|of)\s+(?:the\s+)?(?:luật|bộ luật|nghị định|thông tư|quyết định|law|act|decree|regulation)\s[^\n]*)`,
  "iu",
);
// Match a shared instrument even when the PDF split its leading "của".
const NAMED_INSTRUMENT_SUFFIX = new RegExp(
  String.raw`(?:${VI_OF_WORD}\s+|of\s+(?:the\s+)?)(?:luật|bộ luật|nghị định|thông tư|quyết định|law|act|decree|regulation)\s+[^.;\n]+|\bof\s+(?:the|another)\s+[^.;\n]+`,
  "iu",
);
const POINT_LIST_SEPARATOR =
  /^(?:\s*,\s*(?:(?:và|hoặc)\s+)?|\s+(?:và|hoặc)\s+)$/iu;

/**
 * Business purpose: Resolve internal and cross-document legal references across parsed document nodes.
 * Business rules:
 * - Resolves explicit references to the current article or clause within the originating instrument before considering inherited lead-ins.
 * - Resolves external references via preamble declarations, identifiers, or normalized titles.
 * - Tolerates horizontal PDF glyph gaps inside legal locator words while retaining source spans.
 * - An immediately preceding list of bare points shares its final point's explicit Article and Clause.
 * Execution flow:
 * 1. Index all document nodes by document ID and normalized unit key.
 * 2. Extract candidate citation expressions from each node and resolve target nodes within matched documents.
 * 3. Emit deduplicated `LegalDocumentReference` edges with resolution state.
 * Failure cases:
 * - Unmatched external instruments or missing target units are recorded as unresolved references rather than thrown.
 * Side effects:
 * - Pure in-memory graph construction.
 */
function references(nodes: LegalDocumentNode[]): LegalDocumentReference[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const lookup = new Map<string, LegalDocumentNode[]>();
  for (const n of nodes) {
    const k = `${n.documentId}|${key(n.nodeType, n.label)}`;
    lookup.set(k, [...(lookup.get(k) ?? []), n]);
  }
  const result: LegalDocumentReference[] = [];
  const documents = nodes.filter((n) => n.nodeType === N.DOCUMENT);
  const headerTexts = new Map(
    documents.map((n) => [
      n.documentId,
      normalized(extractDocumentHeaderText(n.content)).toLocaleLowerCase("vi"),
    ]),
  );
  const preambleDeclarations = new Map(
    documents.map((n) => [
      n.documentId,
      extractPreambleInstrumentDeclarations(n.content),
    ]),
  );
  const identifiers = new Map(
    documents.map((n) => [
      n.documentId,
      [
        ...new Set([
          ...legalDocumentIdentifiers(n.title),
          ...legalDocumentIdentifiers(extractDocumentHeaderText(n.content)),
        ]),
      ],
    ]),
  );
  /**
   * Business purpose: Select the document identities that may satisfy a syntactic reference found in one node.
   *
   * Business rules:
   * - Explicitly named or numbered instruments constrain the search to matching document titles.
   * - Vietnamese instrument self-references stay in the node's document even with PDF glyph gaps or a wrapped suffix; nested lists may otherwise inherit an instrument from a structural lead-in.
   * - The current document is the fallback only when no explicit instrument context is found.
   *
   * Execution flow:
   * 1. Inspect trailing and leading text around the reference for a named or numbered instrument.
   * 2. Resolve explicit identifiers or a normalized title suffix against the graph's document nodes.
   * 3. If needed, inspect structural ancestors for an instrument identifier; otherwise use the current document.
   *
   * Failure cases:
   * - Explicit but unmatched instrument references yield an empty scope; the caller records them unresolved.
   * - No source text or ancestor context is synthesized when the supplied node lacks it.
   *
   * Side effects:
   * - None: document scope is derived from the supplied node text and graph nodes.
   */
  const documentScope = (
    node: LegalDocumentNode,
    start: number,
    end: number,
  ) => {
    const rest = node.content.slice(end);
    // Match explicit local scope before a physical line break or an
    // inherited heading can divert the citation to another instrument.
    if (SELF_INSTRUMENT_SUFFIX.test(rest)) return [node.documentId];
    let suffix = rest.split(/[;\n]/u, 1)[0];
    // A PDF line wrap can fall between a locator and the instrument it names ("khoản 1 Điều 8⏎của Nghị định số …").
    // The next line continues the suffix only when it opens with "của <instrument keyword>".
    const next = rest.slice(suffix.length).match(WRAPPED_INSTRUMENT_LINE);
    if (next && !suffix.trim())
      suffix = `${suffix} ${next[1].split(/[;\n]/u, 1)[0]}`;
    const prefix = node.content.slice(0, start).split(/[;\n]/u).at(-1) ?? "";
    // A shared trailing instrument applies to a syntactic list of provision locators.
    // `of the <Name>` / `of another <Name>` names some other instrument even when its name does not start with a keyword.
    const named = NAMED_INSTRUMENT_SUFFIX.exec(suffix);
    const direct =
      /^\s+(?:luật|bộ luật|nghị định|thông tư|quyết định|law|act|decree|regulation)\s+[^.;\n]+/iu.exec(
        suffix,
      );
    const expression = named?.[0] ?? direct?.[0];
    if (expression && SELF_INSTRUMENT_SUFFIX.test(expression))
      return [node.documentId];
    const explicit = legalDocumentIdentifiers(expression ?? "");
    if (!explicit.length && !expression)
      explicit.push(...legalDocumentIdentifiers(prefix));
    if (explicit.length)
      return documents
        .filter((d) =>
          identifiers.get(d.documentId)!.some((id) => explicit.includes(id)),
        )
        .map((d) => d.documentId);
    /**
     * Business purpose: Match an external instrument expression against documents in the legal source corpus.
     * Business rules:
     * - Prefers explicit preamble declarations from the origin document, then exact normalized titles, before header-based matches.
     * Execution flow:
     * 1. Normalize the raw expression by stripping prepositions and trailing list introducers.
     * 2. Check origin preamble declarations for a matching identifier.
     * 3. Fall back to exact title and instrument-kind matching across corpus documents.
     * Failure cases:
     * - Empty expressions or unmatched titles return an empty document ID list.
     * Side effects:
     * - Pure read-only lookup.
     */
    const matchNamedDocuments = (
      rawExpression: string,
      originDocumentId: string,
    ) => {
      // Strip leading prepositions and trailing Vietnamese list-introducers ("bao gồm:", "như sau:")
      // so `"của Luật Trí tuệ nhân tạo bao gồm:"` matches `"Luật Trí tuệ nhân tạo (134/2025/QH15)"`.
      const name = normalized(
        rawExpression
          .replace(INSTRUMENT_SCOPE_PREFIX, "")
          .replace(/\s+(?:bao\s+gồm|gồm|như\s+sau|sau\s+đây)\s*:?\s*$/iu, "")
          .replace(/[:\s]+$/u, ""),
      ).toLocaleLowerCase("vi");
      if (!name) return [];
      // 1. Prefer an explicit "Căn cứ <Name> số <ID>" preamble declaration from the origin document,
      // matching either exact name or a prefix when trailing clause words were captured (e.g. "luật trí tuệ nhân tạo, trừ...").
      const originDecls = preambleDeclarations.get(originDocumentId);
      const declared =
        originDecls?.get(name) ??
        (originDecls
          ? [...originDecls.entries()]
              .sort((a, b) => b[0].length - a[0].length)
              .find(
                ([key]) =>
                  name.startsWith(`${key} `) || name.startsWith(`${key},`),
              )?.[1]
          : undefined);
      if (declared) {
        const byDeclaredId = documents
          .filter((d) =>
            identifiers.get(d.documentId)!.includes(declared.identifier),
          )
          .map((d) => d.documentId);
        if (byDeclaredId.length) return byDeclaredId;
      }

      /**
       * Business purpose: Extract the leading legal instrument kind keyword (e.g. Law, Decree, Circular) for compatibility filtering.
       * Business rules:
       * - Matches only at the start of the normalized instrument name.
       * Execution flow:
       * 1. Execute the anchored instrument-kind regex on `value`.
       * 2. Return the matched kind token or `undefined`.
       * Failure cases:
       * - Non-matching strings return `undefined`.
       * Side effects:
       * - Pure read-only helper.
       */
      const kindPrefix = (value: string) =>
        /^(bộ\s+luật|luật|nghị\s+định|thông\s+tư|quyết\s+định|nghị\s+quyết|law|act|decree|regulation)\b/iu.exec(
          value,
        )?.[1];
      const expectedKind = kindPrefix(name);

      // 2. Prefer exact title match (ignoring trailing "(134/2025/QH15)") over suffix/header match.
      const exactMatches = documents
        .filter((d) => {
          const title = normalized(d.title).toLocaleLowerCase("vi");
          const titleWithoutParen = normalized(
            d.title.replace(/\s*\([^)]*\)\s*$/u, ""),
          ).toLocaleLowerCase("vi");
          return (
            title === name ||
            titleWithoutParen === name ||
            (titleWithoutParen.length >= 6 &&
              (name.startsWith(`${titleWithoutParen} `) ||
                name.startsWith(`${titleWithoutParen},`)))
          );
        })
        .map((d) => d.documentId);
      if (exactMatches.length) return exactMatches;

      // 3. Suffix/header match must respect instrument kind so a Decree ("NGHỊ ĐỊNH ... Luật X")
      // is never mistaken for the Law ("Luật X") itself.
      return documents
        .filter((d) => {
          const title = normalized(d.title).toLocaleLowerCase("vi");
          const titleWithoutParen = normalized(
            d.title.replace(/\s*\([^)]*\)\s*$/u, ""),
          ).toLocaleLowerCase("vi");
          const header = headerTexts.get(d.documentId) ?? "";
          const docKind = kindPrefix(title);
          if (expectedKind && docKind && docKind !== expectedKind) {
            return false;
          }
          return (
            title.endsWith(name) ||
            titleWithoutParen.endsWith(name) ||
            header.includes(name)
          );
        })
        .map((d) => d.documentId);
    };
    if (expression) {
      return matchNamedDocuments(expression, node.documentId);
    }
    // Nested lists inherit an explicitly named instrument (numbered or named) from their structural lead-in, not the current document.
    let owner: LegalDocumentNode | undefined = node;
    while (owner && owner.nodeType !== N.DOCUMENT) {
      const leadIn = owner.content.replace(/\s+/gu, " ").trim();
      const headingContext =
        owner.title || (leadIn.endsWith(":") ? leadIn : "");
      const headingIds = legalDocumentIdentifiers(headingContext);
      if (headingIds.length)
        return documents
          .filter((d) =>
            identifiers
              .get(d.documentId)!
              .some((id) => headingIds.includes(id)),
          )
          .map((d) => d.documentId);
      const ancestorPattern =
        /(?:của\s+|of\s+(?:the\s+)?)(?:luật|bộ luật|nghị định|thông tư|quyết định|law|act|decree|regulation)\s+[^.;:\n]+|(?:luật|bộ luật|nghị định|thông tư|quyết định|law|act|decree|regulation)\s+(?!này\b)[^.;:\n]+/giu;
      for (const candidateMatch of headingContext.matchAll(ancestorPattern)) {
        const candidate = candidateMatch[0];
        if (
          SELF_INSTRUMENT_SUFFIX.test(
            candidate.replace(/^of\s+(?:the\s+)?/iu, ""),
          )
        ) {
          continue;
        }
        const matched = matchNamedDocuments(candidate, node.documentId);
        if (matched.length) return matched;
      }
      owner = owner.parentNodeId ? byId.get(owner.parentNodeId) : undefined;
    }
    return [node.documentId];
  };
  /**
   * Business purpose: Record one recognized source-text reference with its exact candidate set and resolution state.
   *
   * Business rules:
   * - Candidate node IDs are deduplicated and sorted so the same reference has a stable representation.
   * - A target node is assigned only when exactly one candidate remains; zero or multiple candidates preserve unresolved or ambiguous state.
   * - A structural heading label at the start of its own node is not recorded as a reference.
   *
   * Execution flow:
   * 1. Normalize the candidate node identity set.
   * 2. Skip a recognized heading's own opening label when it is merely the node title.
   * 3. Emit a stable reference ID, source character range, optional unique target, and resolution state.
   *
   * Failure cases:
   * - Empty candidates produce UNRESOLVED; multiple unique candidates produce AMBIGUOUS rather than choosing one.
   *
   * Side effects:
   * - Appends one reference record to the enclosing in-memory result list when the heading-self-reference rule does not skip it.
   */
  const add = (
    node: LegalDocumentNode,
    index: number,
    text: string,
    candidates: LegalDocumentNode[],
  ) => {
    const ids = [...new Set(candidates.map((n) => n.nodeId))].sort();
    if (
      index === 0 &&
      LEGAL_STRUCTURE_HEADINGS.some(
        (h) =>
          h.type === node.nodeType &&
          h.pattern.exec(node.content.split("\n")[0])?.[1] === node.label,
      )
    )
      return;
    result.push({
      referenceId: structuralHash([node.nodeId, index, text]),
      fromNodeId: node.nodeId,
      toNodeId: ids.length === 1 ? ids[0] : null,
      text,
      charStart: index,
      charEnd: index + text.length,
      resolutionState:
        ids.length === 1 ? R.RESOLVED : ids.length ? R.AMBIGUOUS : R.UNRESOLVED,
      candidateNodeIds: ids,
    });
  };
  // Consume explicit relative locators before bare clause/point matches so PDF wraps
  // preserve both the exact evidence span and its explicit local scope.
  const pattern = new RegExp(
    String.raw`(?<![\p{L}\p{N}_])(?:(?:(?:point|${VI_POINT_WORD})\s+\(?([\p{L}])\)?\s+(?:(?:paragraph|${VI_CLAUSE_WORD})\s+(\d+)\s+)?)?(?:(?:paragraph|${VI_CLAUSE_WORD})\s+(\d+)\s+)?(?:article|${VI_ARTICLE_WORD}|section)\s+(\d+[a-z]?)(?:\((\d+)\))?(?:\(([a-z])\))?|${VI_POINT_WORD}\s+\(?([\p{L}])\)?\s+${VI_CLAUSE_WORD}\s+(?:(\d+)\s+${VI_ARTICLE_WORD}\s+)?${VI_THIS_WORD}|${VI_CLAUSE_WORD}\s+(\d+)\s+${VI_ARTICLE_WORD}\s+${VI_THIS_WORD}|(?:paragraph|${VI_CLAUSE_WORD})\s+(\d+)|(?:point|${VI_POINT_WORD})\s+\(?([\p{L}])\)?)(?![\p{L}\p{N}_])`,
    "giu",
  );
  for (const node of nodes) {
    for (const match of node.content.matchAll(LEGAL_STRUCTURE_REFERENCE)) {
      const groups = match.slice(1).filter((v) => v !== undefined);
      const type = structuralWordType(groups[0]);
      if (!type) continue;
      const scope = documentScope(
        node,
        match.index,
        match.index + match[0].length,
      );
      add(
        node,
        match.index,
        match[0],
        scope.flatMap(
          (id) => lookup.get(`${id}|${key(type, groups[1])}`) ?? [],
        ),
      );
    }
    const matches = [...node.content.matchAll(pattern)];
    const pointListScopes = new Map<number, (typeof matches)[number]>();
    let qualifiedPoint: (typeof matches)[number] | undefined;
    // Walk backward once so adjacent bare points inherit only a fully
    // qualified point from the same list, even when the PDF wraps the list.
    for (let index = matches.length - 1; index >= 0; index -= 1) {
      const match = matches[index];
      if (match[1] && match[4] && (match[2] || match[3] || match[5])) {
        qualifiedPoint = match;
        continue;
      }
      if (
        !qualifiedPoint ||
        !match[11] ||
        !POINT_LIST_SEPARATOR.test(
          node.content.slice(
            match.index + match[0].length,
            matches[index + 1].index,
          ),
        )
      ) {
        qualifiedPoint = undefined;
        continue;
      }
      pointListScopes.set(match.index, qualifiedPoint);
    }
    for (const m of matches) {
      if (FORM_CATALOG_PATH.test(node.structuralPath)) {
        const startOfLine = node.content.lastIndexOf("\n", m.index - 1) + 1;
        const prefix = node.content.slice(startOfLine, m.index);
        // A printed form heading and a recipient instruction label the form's
        // own text. Only explicit citations should enter the legal graph.
        const isFormArticleHeading =
          !prefix.trim() &&
          FORM_ARTICLE_REFERENCE.test(m[0]) &&
          node.content[m.index + m[0].length] === ".";
        if (isFormArticleHeading || /^\s*[-–—]\s*như\s+$/iu.test(prefix))
          continue;
      }
      // The heading labels identify nodes; they are not self-references.
      if (
        m.index === 0 &&
        /^(?:article|điều|section|paragraph|khoản|point|điểm)\b/iu.test(m[0]) &&
        m[0].trim().toLowerCase() ===
          `${node.nodeType.toLowerCase()} ${node.label.toLowerCase()}`
      )
        continue;
      let ancestor: LegalDocumentNode | undefined = node;
      while (
        ancestor &&
        ![N.ARTICLE, N.SECTION].includes(ancestor.nodeType as typeof N.ARTICLE)
      )
        ancestor = ancestor.parentNodeId
          ? byId.get(ancestor.parentNodeId)
          : undefined;
      let candidates: LegalDocumentNode[];
      const location = pointListScopes.get(m.index) ?? m;
      const article = location[4];
      const paragraph =
        location[2] ??
        location[3] ??
        location[5] ??
        location[8] ??
        location[9] ??
        location[10];
      const point = m[1] ?? m[6] ?? m[7] ?? m[11];
      // A shared locator supplies scope only; the emitted evidence span is that of the original point.
      const scope = LOCAL_PROVISION_REFERENCE_END.test(location[0])
        ? [node.documentId]
        : documentScope(
            node,
            location.index,
            location.index + location[0].length,
          );
      if (article)
        candidates = [
          ...scope.flatMap(
            (id) => lookup.get(`${id}|${key(N.ARTICLE, article)}`) ?? [],
          ),
          ...scope.flatMap(
            (id) => lookup.get(`${id}|${key(N.SECTION, article)}`) ?? [],
          ),
        ];
      else candidates = ancestor ? [ancestor] : [];
      if (!article && !paragraph && point) {
        let local: LegalDocumentNode | undefined = node;
        while (
          local &&
          ![N.CLAUSE, N.PARAGRAPH, N.SUBSECTION].includes(
            local.nodeType as typeof N.CLAUSE,
          )
        )
          local = local.parentNodeId ? byId.get(local.parentNodeId) : undefined;
        if (local) candidates = [local];
      }
      if (paragraph) {
        const paths = candidates.map((n) => n.structuralPath + "/");
        candidates = [N.CLAUSE, N.PARAGRAPH]
          .flatMap((type) =>
            scope.flatMap(
              (id) => lookup.get(`${id}|${key(type, paragraph)}`) ?? [],
            ),
          )
          .filter((n) =>
            paths.some((path) => n.structuralPath.startsWith(path)),
          );
      }
      if (point) {
        const paths = candidates.map((n) => n.structuralPath + "/");
        candidates = scope
          .flatMap((id) => lookup.get(`${id}|${key(N.POINT, point)}`) ?? [])
          .filter((n) =>
            paths.some((path) => n.structuralPath.startsWith(path)),
          );
      }
      add(
        node,
        m.index,
        m[0],
        candidates.filter((n) => scope.includes(n.documentId)),
      );
    }
  }
  return result;
}

/**
 * Business purpose: Build the version-pinned legal-document structure used for deterministic source retrieval and navigation.
 *
 * Business rules:
 * - Documents are processed in stable identifier order; extracted page text is preferred when it is a nonempty array of strings, otherwise the legacy chunk adapter is used.
 * - Node identity depends on source version, document, structural path, and normalized node content, not retrieval-window boundaries.
 * - Legal effect is copied only from recorded chunk or provenance metadata; absent or mixed status remains UNKNOWN.
 * - Cross-references are syntactic navigation records and do not express substantive legal relationships.
 *
 * Execution flow:
 * 1. Record extraction mode and derive draft nodes from each document's available source representation.
 * 2. Assign stable node IDs, persisted source ranges, and chunk-to-node mappings using source positions or structural locators.
 * 3. Propagate only recorded legal-effect metadata and retain extraction gaps and reference-only document identities.
 * 4. Build syntactic references and bounded retrieval units, then calculate source and graph digests.
 *
 * Failure cases:
 * - Malformed extraction-gap metadata or invalid values required by hashing propagate errors; unavailable extracted pages use the legacy adapter rather than fabricated text.
 * - When extracted source offsets are unavailable, chunk mapping uses a matching structural locator or the first deterministic fallback node; that navigation association is not a legal finding.
 *
 * Side effects:
 * - None: this provider-free builder returns an in-memory graph and does not modify source documents or persistence.
 */
export function buildLegalDocumentGraph(
  legalSourceVersionId: string,
  documents: StructuralSourceDocument[],
): LegalDocumentGraph {
  const nodes: LegalDocumentNode[] = [];
  const chunkMappings: LegalDocumentGraph["chunkMappings"] = [];
  const inputModes = new Set<LegalDocumentGraph["inputModes"][number]>();
  for (const document of [...documents].sort((a, b) =>
    a.documentId.localeCompare(b.documentId, "en"),
  )) {
    const pages = (document.extraction as { pages?: unknown })?.pages;
    const raw =
      Array.isArray(pages) &&
      pages.length > 0 &&
      pages.every((p) => typeof p === "string");
    const legacy = raw ? null : adaptLegacy(document);
    const drafts = raw ? parseText(document, pages) : legacy!.nodes;
    inputModes.add(raw ? MODES.EXTRACTED_TEXT : MODES.LEGACY_CHUNK_ADAPTER);
    const ids = new Map(
      drafts.map((n) => [
        n,
        structuralHash([
          legalSourceVersionId,
          document.documentId,
          n.path,
          structuralHash(normalized(n.content)),
        ]),
      ]),
    );
    for (const n of drafts)
      nodes.push({
        nodeId: ids.get(n)!,
        legalSourceVersionId,
        documentId: document.documentId,
        nodeType: n.nodeType,
        parentNodeId: n.parent ? ids.get(n.parent)! : null,
        ordinal: n.ordinal,
        label: n.label,
        title: n.title,
        structuralPath: n.path,
        sourcePath: document.snapshotPath ?? document.documentId,
        content: n.content,
        contentFingerprint: structuralHash(normalized(n.content)),
        legalEffectStatus: EFFECT.UNKNOWN,
        legalStatusSourceRefs: [],
        pageStart: n.pageStart,
        pageEnd: n.pageEnd,
        charStart: n.charStart,
        charEnd: n.charEnd,
      });
    const byLocator = new Map<string, DraftNode[]>();
    for (const n of drafts) {
      let ancestor: DraftNode | null = n;
      const parts: string[] = [];
      while (ancestor) {
        if (ancestor.nodeType === N.ARTICLE)
          parts.unshift(`art-${ancestor.label.toLowerCase()}`);
        if (ancestor.nodeType === N.POINT)
          parts.unshift(`pt-${ancestor.label.toLowerCase()}`);
        if (
          [N.CLAUSE, N.PARAGRAPH].includes(ancestor.nodeType as typeof N.CLAUSE)
        )
          parts.unshift(`cl-${ancestor.label.toLowerCase()}`);
        ancestor = ancestor.parent;
      }
      const locator = parts.join("::");
      if (locator)
        byLocator.set(locator, [...(byLocator.get(locator) ?? []), n]);
    }
    // In extracted-text mode, chunks are located by their real source range.
    // A retrieval locator such as art-N is not a canonical node type:
    // section-based corpora can legitimately use that locator vocabulary.
    const extractedText = raw ? pages.join("\n") : null;
    let sourceSearchOffset = 0;
    for (const chunk of document.chunks) {
      const foundAt =
        extractedText?.indexOf(chunk.content, sourceSearchOffset) ?? -1;
      const foundEnd = foundAt < 0 ? -1 : foundAt + chunk.content.length;
      if (foundAt >= 0) sourceSearchOffset = foundEnd;
      const positional =
        foundAt < 0
          ? []
          : drafts
              .filter(
                (n) =>
                  n.charStart !== null &&
                  n.charEnd !== null &&
                  n.charStart <= foundAt &&
                  n.charEnd >= foundEnd,
              )
              .sort(
                (a, b) =>
                  a.charEnd! - a.charStart! - (b.charEnd! - b.charStart!) ||
                  b.rank - a.rank,
              );
      const base = chunk.locator.replace(/::part-\d+$/u, "");
      const candidates = byLocator.get(base) ?? [];
      const owner =
        legacy?.ownerByChunk.get(chunk.id) ??
        positional[0] ??
        candidates[0] ??
        drafts[0];
      chunkMappings.push({
        chunkId: chunk.id,
        legalDocumentNodeId: ids.get(owner)!,
      });
    }
    // Propagate only recorded status metadata through structure; mixed/absent status stays UNKNOWN.
    const direct = new Map<string, StructuralSourceChunk[]>();
    const chunkById = new Map(document.chunks.map((c) => [c.id, c]));
    for (const mapping of chunkMappings) {
      const chunk = chunkById.get(mapping.chunkId);
      if (!chunk) continue;
      direct.set(mapping.legalDocumentNodeId, [
        ...(direct.get(mapping.legalDocumentNodeId) ?? []),
        chunk,
      ]);
    }
    const documentNodes = nodes.filter(
      (n) => n.documentId === document.documentId,
    );
    const descendants = new Map(
      documentNodes.map((n) => [n.nodeId, [...(direct.get(n.nodeId) ?? [])]]),
    );
    for (const node of [...documentNodes].reverse())
      if (node.parentNodeId)
        descendants
          .get(node.parentNodeId)!
          .push(...descendants.get(node.nodeId)!);
    const documentEffect = (
      document.provenance as {
        legalEffectMetadata?: {
          status?: LegalSourceChunkStatus;
          sourceRef?: string;
        };
      }
    )?.legalEffectMetadata;
    const fallback =
      documentEffect &&
      Object.values(EFFECT).includes(documentEffect.status!) &&
      documentEffect.sourceRef?.trim()
        ? [
            {
              legalEffectStatus: documentEffect.status,
              legalStatusSourceRef: documentEffect.sourceRef,
            },
          ]
        : [];
    const ancestors = new Map<
      string,
      Pick<
        StructuralSourceChunk,
        "legalEffectStatus" | "legalStatusSourceRef"
      >[]
    >();
    for (const node of documentNodes) {
      const inherited = node.parentNodeId
        ? (ancestors.get(node.parentNodeId) ?? fallback)
        : fallback;
      const metadata =
        direct.get(node.nodeId) ??
        (descendants.get(node.nodeId)!.length
          ? descendants.get(node.nodeId)!
          : inherited);
      ancestors.set(node.nodeId, direct.get(node.nodeId) ?? inherited);
      const statuses = new Set(
        metadata.map((c) => c.legalEffectStatus ?? EFFECT.UNKNOWN),
      );
      node.legalEffectStatus =
        statuses.size === 1 ? [...statuses][0] : EFFECT.UNKNOWN;
      node.legalStatusSourceRefs = [
        ...new Set(
          metadata.flatMap((c) =>
            c.legalStatusSourceRef?.trim() ? [c.legalStatusSourceRef] : [],
          ),
        ),
      ].sort();
      if (metadata.some((c) => !c.legalStatusSourceRef?.trim()))
        node.legalStatusSourceRefs = [];
    }
  }
  const extractionGaps = extractionGapsOf(documents);
  const referenceOnlyDocumentIds = documents
    .filter(
      (d) => d.corpusRole === LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES.REFERENCE_ONLY,
    )
    .map((d) => d.documentId)
    .sort();
  const sourceDigest = structuralHash([
    ...(referenceOnlyDocumentIds.length ? [referenceOnlyDocumentIds] : []),
    extractionGaps,
    documents
      .map(
        (d) =>
          [
            d.documentId,
            d.sourceSha256,
            d.provenance ?? null,
            d.chunks
              .map((c) => [
                c.id,
                c.locator,
                c.contentSha256,
                c.legalEffectStatus ?? EFFECT.UNKNOWN,
                c.legalStatusSourceRef ?? null,
              ])
              .sort((a, b) => String(a[0]).localeCompare(String(b[0]), "en")),
          ] as const,
      )
      .sort((a, b) => a[0].localeCompare(b[0], "en")),
  ]);
  const retrievalUnits = buildLegalRetrievalUnits(nodes);
  const graph = {
    materializationId: structuralHash([
      legalSourceVersionId,
      REVISION.parserRevision,
      REVISION.materializationRevision,
      sourceDigest,
    ]),
    legalSourceVersionId,
    parserRevision: REVISION.parserRevision,
    materializationRevision: REVISION.materializationRevision,
    sourceDigest,
    inputModes: [...inputModes].sort(),
    extractionGaps,
    ...(referenceOnlyDocumentIds.length ? { referenceOnlyDocumentIds } : {}),
    nodes,
    references: references(nodes),
    chunkMappings,
    retrievalUnits,
  };
  return { ...graph, graphDigest: structuralHash(graph) };
}

/**
 * Business purpose: Split substantive legal-document graph content into bounded retrieval windows that preserve exact source offsets and content hashes.
 *
 * Business rules:
 * - A requested window must be a safe integer of at least two characters and no larger than the configured maximum.
 * - Window boundaries must not divide a UTF-16 surrogate pair, and each unit remains linked to its source node.
 * - Formal document preambles and nodes containing only an exact configured structural heading are omitted from retrieval units, but remain in the canonical graph.
 *
 * Execution flow:
 * 1. Validate the requested window size against the configured retrieval limit.
 * 2. Skip only retrieval-only structural content, then walk remaining node content in bounded windows.
 * 3. Adjust surrogate-pair boundaries and emit deterministic unit identities, ordinals, source ranges, and SHA-256 hashes.
 *
 * Failure cases:
 * - An unsafe, too-small, or over-limit window size raises `Invalid retrieval window size`.
 * - Empty or structural-only node content yields no retrieval units; malformed node values propagate runtime errors.
 *
 * Side effects:
 * - None: the function derives retrieval-unit records in memory without modifying the source nodes.
 */
export function buildLegalRetrievalUnits(
  nodes: LegalDocumentNode[],
  windowCharacters: number = REVISION.retrievalWindowCharacters,
) {
  if (
    !Number.isSafeInteger(windowCharacters) ||
    windowCharacters < 2 ||
    windowCharacters > REVISION.retrievalWindowCharacters
  )
    throw new Error("Invalid retrieval window size");
  const retrievalUnits: LegalDocumentGraph["retrievalUnits"] = [];
  const nodesWithChildren = new Set(
    nodes.flatMap((node) => (node.parentNodeId ? [node.parentNodeId] : [])),
  );
  for (const node of nodes) {
    if (isRetrievalOnlyStructure(node, nodesWithChildren.has(node.nodeId)))
      continue;
    let start = 0,
      ordinal = 0;
    while (start < node.content.length) {
      let end = Math.min(start + windowCharacters, node.content.length);
      if (
        end < node.content.length &&
        /[\uD800-\uDBFF]/u.test(node.content[end - 1]) &&
        /[\uDC00-\uDFFF]/u.test(node.content[end])
      )
        end -= 1;
      const content = node.content.slice(start, end);
      const contentSha256 = createHash("sha256").update(content).digest("hex");
      retrievalUnits.push({
        unitId: structuralHash([node.nodeId, ordinal, contentSha256]),
        legalDocumentNodeId: node.nodeId,
        ordinal,
        contentStart: start,
        contentEnd: start + content.length,
        content,
        contentSha256,
      });
      start = end;
      ordinal += 1;
    }
  }
  return retrievalUnits;
}

/**
 * Business purpose: Keep unclassified document-root text and heading-only graph nodes out of ordinary retrieval while preserving source and review coverage.
 *
 * Business rules:
 * - A document root is excluded only when it has recognized structural children; other nodes are excluded only when their full text exactly matches a configured heading and recorded title.
 * - A heading with additional body text remains retrievable; this check does not classify legal effect or provision validity.
 *
 * Execution flow:
 * 1. Check whether a document root owns text outside recognized structural children.
 * 2. Match other node text against its configured structural heading pattern, label, and title.
 * 3. Return true only when the full node body is that heading, optionally with its recorded title on the next line.
 *
 * Failure cases:
 * - Unsupported node types, unrecognized headings, and title mismatches remain retrievable; malformed node text propagates ordinary string errors.
 *
 * Side effects:
 * - None: the predicate reads node metadata and content without changing the canonical graph.
 */
export function isRetrievalOnlyStructure(
  node: Pick<LegalDocumentNode, "content" | "nodeType" | "label" | "title">,
  hasChildren: boolean,
): boolean {
  const lines = node.content
    .split(/\r?\n/u)
    .map((line) => line.replace(/^\s*#{1,6}\s+/u, "").trim())
    .filter(Boolean);
  if (node.nodeType === N.DOCUMENT && hasChildren && lines.length > 0)
    return true;
  if (lines.length === 0) return false;
  const spec = LEGAL_STRUCTURE_HEADINGS.find(
    (candidate) => candidate.type === node.nodeType,
  );
  if (!spec) return false;
  const match = spec.pattern.exec(lines[0]);
  if (
    !match ||
    normalized(match[1] ?? "").toLocaleLowerCase("en-US") !==
      normalized(node.label).toLocaleLowerCase("en-US")
  )
    return false;
  if (lines.length === 1)
    return normalized(match[2] ?? "") === normalized(node.title);
  return (
    lines.length === 2 &&
    !match[2]?.trim() &&
    normalized(lines[1]) === normalized(node.title)
  );
}
