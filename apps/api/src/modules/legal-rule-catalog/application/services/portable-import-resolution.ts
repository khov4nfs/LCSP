import {
  ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS as UNMATCHED,
  type AssessmentRuleImportRequest,
  type AssessmentRuleImportResult,
  type AssessmentRuleImportSource,
  type PreparationRuleInput,
} from "@lcsp/contracts/legal-rule-catalog";
import type { Prisma } from "@prisma/client";
import {
  canonicalJson,
  sha256Hex,
} from "../../../assessment/domain/domain-ids.js";

type CatalogClient = Pick<Prisma.TransactionClient, "legalDocumentChunk">;
type CatalogEntry = {
  id: string;
  legalRuleId: string;
  title: string;
  input: PreparationRuleInput | null;
};
type Reference = {
  ruleId?: string | undefined;
  legalRuleId?: string | undefined;
  source?: AssessmentRuleImportSource | undefined;
};
type Unmatched = AssessmentRuleImportResult["unmatched"][number];
type SourceRef = { documentId: string; locator: string; contentSha256: string };

// A Công báo page header ("CÔNG BÁO/Số 40/Ngày 22-01-2026") that PDF extraction leaves inside a provision,
// with its page number printed either after or before it.
const PAGE_HEADER = String.raw`CÔNG\s*BÁO\s*/\s*Số\s*[\d+\s]+?/\s*Ngày\s*\d{1,2}\s*-\s*\d{1,2}\s*-\s*\d{4}`;
const HEADER_THEN_PAGE = new RegExp(`${PAGE_HEADER}\\s*\\d{0,4}`, "gu");
const PAGE_THEN_HEADER = new RegExp(`\\d{0,4}\\s*${PAGE_HEADER}`, "gu");

/**
 * Business purpose: Reduce a legal text to its wording so the same provision is recognised whether it was extracted from DOCX, Markdown or a PDF of the official gazette.
 * Business rules:
 * - Only layout is removed: Unicode composition differences, every whitespace character (PDF extraction splits words), runs of three or more dots or ellipses (form fill-in leaders), table pipes and gazette page headers.
 * - Every letter, digit and punctuation mark of the law must still appear in the same order, so changed wording never compares equal.
 * Execution flow:
 * 1. Compose to NFC and drop fill-in leaders and table pipes.
 * 2. Drop the gazette page header in the given reading.
 * 3. Remove all whitespace.
 * Failure cases:
 * - None; text without layout noise is returned with only its whitespace removed.
 * Side effects:
 * - Pure string calculation; nothing is read or written.
 */
function legalWording(content: string, header: RegExp): string {
  return content
    .normalize("NFC")
    .replace(/[.…]{3,}/gu, "")
    .replaceAll("|", "")
    .replace(header, "")
    .replace(/[\s\u200b\ufeff]+/gu, "");
}

/**
 * Business purpose: Fingerprint the wording of an authored citation so another catalog can recognise the same provision.
 * Business rules:
 * - Layout is ignored exactly as in the target comparison; a gazette page header is read with its page number after it.
 * Execution flow:
 * 1. Reduce the text to its wording.
 * 2. Hash it with SHA-256.
 * Failure cases:
 * - None; any text produces a fingerprint.
 * Side effects:
 * - Pure calculation; nothing is read or written.
 */
export function normalizedLegalTextSha256(content: string): string {
  return sha256Hex(legalWording(content, HEADER_THEN_PAGE));
}

/**
 * Business purpose: Fingerprint a target-catalog chunk in every plausible reading of its layout, so an authored citation matches it whichever side the page number was printed on.
 * Business rules:
 * - Both readings remove only layout; the authored fingerprint must equal one of them exactly.
 * Execution flow:
 * 1. Reduce the text once with the page number after the header and once with it before.
 * 2. Return the distinct fingerprints.
 * Failure cases:
 * - None; text without a header yields one fingerprint.
 * Side effects:
 * - Pure calculation; nothing is read or written.
 */
export function legalTextFingerprints(content: string): Set<string> {
  return new Set([
    sha256Hex(legalWording(content, HEADER_THEN_PAGE)),
    sha256Hex(legalWording(content, PAGE_THEN_HEADER)),
  ]);
}

/**
 * Business purpose: Let an import authored against one catalog prepare the same provisions in another catalog, exactly as a Preparation run would, as long as the legal text is unchanged.
 * Business rules:
 * - An entry whose ruleId or legalRuleId already names a rule of this catalog is used unchanged.
 * - Otherwise an entry carrying its authored source is matched to the single catalog rule cited at the same locators (plus, at most, their ancestor headings) whose chunks have the same wording once layout is ignored; identities and source references are then rewritten to that rule, so every later validation, approval and activation check runs on the target catalog's own data.
 * - A provision repeated word for word in another law follows the target document that the entry's other authored citations were matched to.
 * - An entry that matches no rule, matches only changed text, or still matches several rules is skipped and reported; it is never imported or excluded.
 * - An entry without an authored source that names no rule of this catalog is left as is, so the caller keeps rejecting it as before.
 * Execution flow:
 * 1. Split entries into directly resolvable ones and portable ones.
 * 2. Find candidate rules citing the authored locators and load only their chunk text.
 * 3. Accept a unique candidate whose every citation has identical normalized text, and rewrite the entry.
 * 4. Return the rewritten request, the skipped entries, and which authored rule each target rule replaced.
 * Failure cases:
 * - Persistence errors propagate; matching problems are reported per entry and never abort the import.
 * Side effects:
 * - Reads chunk text of candidate rules only; writes nothing.
 */
export async function resolvePortableImport(
  tx: CatalogClient,
  request: AssessmentRuleImportRequest,
  entries: readonly CatalogEntry[],
): Promise<{
  request: AssessmentRuleImportRequest;
  unmatched: Unmatched[];
  /** Authored legalRuleId and the target legalRuleId it was re-bound onto, in item order. */
  rebound: Array<{ from: string; to: string }>;
}> {
  const byRowId = new Set(entries.map((entry) => entry.id));
  const byLegalRuleId = new Set(entries.map((entry) => entry.legalRuleId));
  /**
   * Business purpose: Tell whether an entry already names a rule of this catalog and therefore needs no re-binding.
   * Business rules:
   * - A row id is checked against catalog row ids, otherwise the legalRuleId against catalog legalRuleIds.
   * Execution flow:
   * 1. Look the entry's own reference up in the catalog.
   * Failure cases:
   * - None; an unknown reference simply is not direct and may still be matched by its source.
   * Side effects:
   * - Reads only the in-memory catalog identity sets; nothing is queried or written.
   */
  const direct = (reference: Reference) =>
    reference.ruleId !== undefined
      ? byRowId.has(reference.ruleId)
      : byLegalRuleId.has(reference.legalRuleId ?? "");
  const portable = [...request.items, ...request.excludedItems].filter(
    (reference) => !direct(reference) && reference.source,
  );
  if (!portable.length) return { request, unmatched: [], rebound: [] };

  const byLocator = new Map<string, CatalogEntry[]>();
  for (const entry of entries) {
    if (!entry.input) continue;
    for (const locator of new Set(entry.input.citations.map((c) => c.locator)))
      byLocator.set(locator, [...(byLocator.get(locator) ?? []), entry]);
  }
  /**
   * Business purpose: Find the catalog rules a portable entry could describe before any text is compared.
   * Business rules:
   * - A candidate cites every authored locator.
   * - It may cite more only when each extra locator is an ancestor of an authored one (a PDF can split an article heading into its own chunk); a sibling clause or point never qualifies, so a clause is never bound to a wider rule.
   * Execution flow:
   * 1. Take the rules citing the first authored locator.
   * 2. Keep those that cite all authored locators and nothing but their ancestors besides.
   * Failure cases:
   * - None; an entry without candidates yields an empty list and is later reported as not in the catalog.
   * Side effects:
   * - Reads the in-memory locator index only; nothing is queried or written.
   */
  const candidatesOf = (reference: Reference) => {
    const authored = new Set(
      (reference.source?.citations ?? []).map((c) => c.locator),
    );
    const [first] = authored;
    return (byLocator.get(first ?? "") ?? []).filter((entry) => {
      const cited = new Set(entry.input!.citations.map((c) => c.locator));
      return (
        [...authored].every((locator) => cited.has(locator)) &&
        [...cited].every(
          (locator) =>
            authored.has(locator) ||
            [...authored].some((own) => own.startsWith(`${locator}::`)),
        )
      );
    });
  };
  const chunkIds = [
    ...new Set(
      portable.flatMap((reference) =>
        candidatesOf(reference).flatMap((entry) =>
          entry.input!.citations.map((citation) => citation.chunkId),
        ),
      ),
    ),
  ];
  const chunks = chunkIds.length
    ? await tx.legalDocumentChunk.findMany({
        where: { id: { in: chunkIds } },
        select: { id: true, content: true },
      })
    : [];
  const textHash = new Map(
    chunks.map((chunk) => [chunk.id, legalTextFingerprints(chunk.content)]),
  );

  const unmatched: Unmatched[] = [];
  type Match = { entry: CatalogEntry; mapping: Map<string, SourceRef> };
  /**
   * Business purpose: List the target-catalog rules a portable entry could describe.
   * Business rules:
   * - Every authored citation must pair with a candidate citation at the same locator and with identical wording after layout normalization.
   * - A rule citing exactly the authored provisions wins over one that also cites ancestor headings.
   * - When several rules qualify, only those titled with the authored provision locator are kept (an article with a single clause cites the same text as that clause).
   * Execution flow:
   * 1. Test each candidate rule's citations against the authored ones.
   * 2. Narrow by provision locator when more than one qualifies.
   * Failure cases:
   * - None; an empty list means no match.
   * Side effects:
   * - Pure over the loaded chunk fingerprints.
   */
  const matchesOf = (reference: Reference): Match[] => {
    const authored = reference.source?.citations ?? [];
    const matches = candidatesOf(reference).flatMap((entry) => {
      const remaining = [...entry.input!.citations];
      const mapping = new Map<string, SourceRef>();
      for (const citation of authored) {
        const index = remaining.findIndex(
          (target) =>
            target.locator === citation.locator &&
            textHash
              .get(target.chunkId)
              ?.has(citation.normalizedContentSha256) === true,
        );
        if (index === -1) return [];
        const [target] = remaining.splice(index, 1);
        mapping.set(canonicalJson([citation.documentId, citation.locator]), {
          documentId: target.documentId,
          locator: target.locator,
          contentSha256: target.contentSha256,
        });
      }
      return [{ entry, mapping }];
    });
    // A rule citing exactly the authored provisions is preferred over one that also cites a heading.
    const exact = matches.filter(
      ({ entry }) => entry.input!.citations.length === authored.length,
    );
    const preferred = exact.length ? exact : matches;
    const provision = reference.source?.provisionLocator;
    return preferred.length > 1 && provision
      ? preferred.filter(({ entry }) => entry.title.endsWith(` - ${provision}`))
      : preferred;
  };
  const found = new Map<Reference, Match[]>(
    portable.map((reference) => [reference, matchesOf(reference)]),
  );
  // Different laws can repeat a provision word for word. The other entries authored against the same
  // document show which target document it became, so a repeated provision follows its own document.
  const votes = new Map<string, Map<string, number>>();
  for (const matches of found.values()) {
    if (matches.length !== 1) continue;
    for (const [key, target] of matches[0].mapping) {
      const authoredDocument = JSON.parse(key)[0] as string;
      const tally = votes.get(authoredDocument) ?? new Map<string, number>();
      tally.set(target.documentId, (tally.get(target.documentId) ?? 0) + 1);
      votes.set(authoredDocument, tally);
    }
  }
  /**
   * Business purpose: Name the target document an authored document became, judged by the entries of this request that matched without doubt.
   * Business rules:
   * - The target document with strictly the most unambiguous matches wins; a tie or no evidence gives no answer.
   * Execution flow:
   * 1. Rank the target documents voted for this authored document.
   * 2. Return the leader when it is strictly ahead.
   * Failure cases:
   * - No votes or a tie returns undefined, so an ambiguous entry stays unmatched rather than guessed.
   * Side effects:
   * - Reads the in-memory vote tally only; nothing is queried or written.
   */
  const documentOf = (authoredDocument: string) => {
    const ranked = [
      ...(votes.get(authoredDocument) ?? new Map()).entries(),
    ].sort((left, right) => right[1] - left[1]);
    return ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1])
      ? (ranked[0][0] as string)
      : undefined;
  };
  /**
   * Business purpose: Decide which single target-catalog rule, if any, a portable entry describes.
   * Business rules:
   * - A unique match is used as is; several matches are narrowed to those whose every citation lands in the target document the entry's own authored document was matched to elsewhere in this request.
   * Execution flow:
   * 1. Return the unique match.
   * 2. Otherwise narrow by document and return a unique survivor, or the reason there is none.
   * Failure cases:
   * - No candidate: NOT_IN_CATALOG; candidates with other text: SOURCE_TEXT_CHANGED; several remaining matches: AMBIGUOUS.
   * Side effects:
   * - Reads the precomputed matches and vote tally only; nothing is queried or written.
   */
  const match = (
    reference: Reference,
  ): Match | { reason: Unmatched["reason"] } => {
    const matches = found.get(reference) ?? [];
    if (matches.length === 1) return matches[0];
    const byDocument = matches.filter(({ mapping }) =>
      [...mapping].every(
        ([key, target]) =>
          documentOf(JSON.parse(key)[0] as string) === target.documentId,
      ),
    );
    if (byDocument.length === 1) return byDocument[0];
    return {
      reason: matches.length
        ? UNMATCHED.AMBIGUOUS
        : candidatesOf(reference).length
          ? UNMATCHED.SOURCE_TEXT_CHANGED
          : UNMATCHED.NOT_IN_CATALOG,
    };
  };

  const items: AssessmentRuleImportRequest["items"] = [];
  const rebound: Array<{ from: string; to: string }> = [];
  for (const item of request.items) {
    if (direct(item) || !item.source) {
      items.push(item);
      continue;
    }
    const resolved = match(item);
    if ("reason" in resolved) {
      unmatched.push({
        legalRuleId: item.legalRuleId ?? item.ruleId ?? "",
        excluded: false,
        reason: resolved.reason,
      });
      continue;
    }
    rebound.push({
      from: item.legalRuleId ?? item.ruleId ?? "",
      to: resolved.entry.legalRuleId,
    });
    const oldPrefix = `${item.legalRuleId ?? item.ruleId}:`;
    const rebind = rebinder(
      oldPrefix,
      `${resolved.entry.legalRuleId}:`,
      resolved.mapping,
    );
    items.push({
      legalRuleId: resolved.entry.legalRuleId,
      ...(item.analysis !== undefined && { analysis: item.analysis }),
      legalRequirements: rebind(item.legalRequirements),
      contextRelations: rebind(item.contextRelations),
      assessmentRules: rebind(item.assessmentRules),
    });
  }
  const excludedItems: AssessmentRuleImportRequest["excludedItems"] = [];
  for (const excluded of request.excludedItems) {
    if (direct(excluded) || !excluded.source) {
      excludedItems.push(excluded);
      continue;
    }
    const resolved = match(excluded);
    if ("reason" in resolved) {
      unmatched.push({
        legalRuleId: excluded.legalRuleId ?? excluded.ruleId ?? "",
        excluded: true,
        reason: resolved.reason,
      });
      continue;
    }
    excludedItems.push({
      legalRuleId: resolved.entry.legalRuleId,
      reasonCode: excluded.reasonCode,
      reason: excluded.reason,
    });
  }
  return {
    request: { ...request, items, excludedItems },
    unmatched,
    rebound,
  };
}

/**
 * Business purpose: Move one authored result onto the matched target rule without changing any legal content.
 * Business rules:
 * - Only identities that start with the authored rule prefix and source references to the authored citations are rewritten; every other value is copied unchanged.
 * Execution flow:
 * 1. Walk the value; rewrite matching identity prefixes and mapped source references.
 * Failure cases:
 * - A reference to a citation outside the mapping is left untouched, so selected-output validation still rejects it.
 * Side effects:
 * - Pure; returns a new value.
 */
function rebinder(
  oldPrefix: string,
  newPrefix: string,
  mapping: Map<string, SourceRef>,
) {
  /**
   * Business purpose: Rewrite one value of an authored result for the matched target rule.
   * Business rules:
   * - Strings change only when they start with the authored rule prefix; objects that are mapped source references take the target document, locator and hash; everything else is copied.
   * Execution flow:
   * 1. Rewrite a prefixed string, or recurse into arrays and objects, replacing a mapped source reference.
   * Failure cases:
   * - None; unmapped values are returned unchanged for later validation.
   * Side effects:
   * - Pure; builds new arrays and objects.
   */
  const walk = (value: unknown): unknown => {
    if (typeof value === "string")
      return value.startsWith(oldPrefix)
        ? newPrefix + value.slice(oldPrefix.length)
        : value;
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const target =
        typeof record.documentId === "string" &&
        typeof record.locator === "string" &&
        typeof record.contentSha256 === "string"
          ? mapping.get(canonicalJson([record.documentId, record.locator]))
          : undefined;
      const copy = Object.fromEntries(
        Object.entries(record).map(([key, child]) => [key, walk(child)]),
      );
      return target ? { ...copy, ...target } : copy;
    }
    return value;
  };
  return <T>(value: T): T => walk(value) as T;
}
