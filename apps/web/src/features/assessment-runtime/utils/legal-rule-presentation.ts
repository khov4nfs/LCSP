import { RULE_DECISION_COMPLIANCE_OUTCOMES } from "@lcsp/contracts/assessment";
import type {
  AssessmentDetail,
  AssessmentProvenanceArtifact,
  RuleAuditCatalog,
} from "@lcsp/contracts/assessment-domain";
import {
  legalDocumentDisplayName,
  type ActiveLegalLibrary,
} from "@lcsp/contracts/legal-source";
import type { DecisionTurn } from "../types/conversation.types";
import type {
  LegalRuleCitationItem,
  LegalRuleEvidenceItem,
  LegalRulePresentationModel,
} from "../types/legal-rule-output.types";
import { copy } from "./conversation-copy";

const VN_VOWEL_CHAR =
  /[aàáảãạăằắẳẵặâầấẩẫậeèéẻẽẹêềếểễệiìíỉĩịoòóỏõọôồốổỗộơờớởỡợuùúủũụưừứửữựyỳýỷỹỵ]/iu;

/**
 * Business purpose:
 * Rejoin single-letter PDF-kerned Vietnamese tokens into readable syllables for display without mutating immutable provenance text.
 *
 * Business rules:
 * - Only operates on runs of 3+ single Unicode letters separated by single spaces.
 * - Splits syllables at vowel-to-consonant-vowel boundaries rather than blindly concatenating multiple words.
 *
 * Execution flow:
 * 1. Split run on single spaces and verify every token is a single character.
 * 2. Group characters into syllables containing at most one vowel nucleus.
 * 3. Join syllables with single spaces.
 *
 * Failure cases:
 * - Runs shorter than 3 tokens or containing multi-character tokens are returned unchanged.
 *
 * Side effects:
 * - Pure string helper; no state mutation or I/O.
 */
function joinLetterSpacedRun(run: string): string {
  const letters = run.split(" ");
  if (letters.length < 3 || letters.some((l) => l.length !== 1)) return run;
  // Build syllables: start a new syllable when we already saw a vowel and encounter a consonant
  // followed by a vowel (or when a consonant starts after a vowel-ending syllable).
  const syllables: string[] = [];
  let current = "";
  let seenVowel = false;
  for (let i = 0; i < letters.length; i++) {
    const ch = letters[i]!;
    const isVowel = VN_VOWEL_CHAR.test(ch);
    if (!isVowel && seenVowel) {
      const next = letters[i + 1];
      if (next && VN_VOWEL_CHAR.test(next)) {
        syllables.push(current);
        current = ch;
        seenVowel = false;
        continue;
      }
    }
    current += ch;
    if (isVowel) seenVowel = true;
  }
  if (current) syllables.push(current);
  return syllables.join(" ");
}

/**
 * Business purpose: Normalize PDF extraction artifacts (gazette running headers, excess blank lines, and safe letter-spaced runs) for customer-readable display without altering immutable original text or hashes.
 * Business rules:
 * - Strips Công báo running page headers (e.g. `CÔNG BÁO/Số 971 + 972/Ngày 24-7-2025 25`) and collapses 3+ newlines.
 * - Normalizes runs of 3+ single-letter spaced tokens into syllables without touching numbers, punctuation, or normal words.
 * - Never alters statutory numbers, actors, modalities, or legal meaning.
 * Execution flow:
 * 1. Remove gazette running headers.
 * 2. Safely normalize letter-spaced runs of >= 3 single Unicode letters.
 * 3. Collapse excessive blank lines and trim.
 * Failure cases:
 * - Empty input returns empty string.
 * Side effects:
 * - None: pure display helper.
 */
export function normalizeLegalExcerptForDisplay(rawText: string): string {
  return rawText
    .replace(/\r\n/g, "\n")
    .replace(
      /\n?CÔNG BÁO\/Số\s+\d+\s*\+\s*\d+\/Ngày\s+\d{1,2}-\d{1,2}-\d{4}(?:\s+\d+)?\n?/gu,
      "\n",
    )
    .replace(
      /(?<![\p{L}\p{N}])(\p{L}(?: \p{L}){2,})(?![\p{L}\p{N}])/gu,
      (match) => joinLetterSpacedRun(match),
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Business purpose: Format canonical locators (`art-20::cl-6::pt-a`) into localized human-readable legal addresses (`Điều 20, Khoản 6, Điểm a` / `Article 20, Clause 6, Point a`).
 * Business rules:
 * - Uses `@lcsp/i18n` keys so both Vietnamese and English locales render in the user's language.
 * - Preserves raw locator unchanged if segments do not match `art-` / `cl-` / `pt-`.
 * Execution flow:
 * 1. Split on `::` and map `art-N`, `cl-N`, `pt-X` segments via i18n.
 * 2. Join with `, `.
 * Failure cases:
 * - Unrecognized locator returns input unchanged.
 * Side effects:
 * - None: pure string formatter.
 */
export function formatHumanReadableLocator(locator: string): string {
  const parts = locator.split("::");
  const formatted: string[] = [];
  for (const part of parts) {
    if (part.startsWith("art-"))
      formatted.push(copy("decision.locatorArticle", { value: part.slice(4) }));
    else if (part.startsWith("cl-"))
      formatted.push(copy("decision.locatorClause", { value: part.slice(3) }));
    else if (part.startsWith("pt-"))
      formatted.push(copy("decision.locatorPoint", { value: part.slice(3) }));
    else if (part.startsWith("part-")) continue;
    else return locator;
  }
  return formatted.length > 0 ? formatted.join(", ") : locator;
}

/**
 * Business purpose:
 * Extract human-readable document number from legal document identifier or text.
 *
 * Business rules:
 * - Recognizes law (luat-so-...) and decree (nghi-dinh-so-...) slug conventions.
 * - Parses standard statutory numbering formats (e.g., 147/2024/NĐ-CP, 86/2015/QH13, 05/2023/TT-BTTTT).
 * - Returns null when the format is unrecognized without fabricating legal identifiers.
 *
 * Execution flow:
 * 1. Match against standard statutory number format with slashes.
 * 2. If no slash match, check slug format conventions (luat-so, nghi-dinh-so, thong-tu-so).
 * 3. Format official number string when pattern matches, or return null.
 *
 * Failure cases:
 * - Non-matching or malformed input returns null.
 *
 * Side effects:
 * - Pure formatting function with no external state access.
 */
export function extractLegalDocumentNumber(
  documentIdOrTitle: string,
): string | null {
  if (!documentIdOrTitle) return null;

  // Match slash-separated statutory numbers: e.g. 147/2024/NĐ-CP, 86/2015/QH13, 05/2023/TT-BTTTT
  const slashMatch = documentIdOrTitle.match(
    /\b(\d+)\/(\d+)\/([A-ZĐa-zđ0-9-]+)\b/u,
  );
  if (slashMatch) {
    const org = slashMatch[3].toUpperCase().replace("ND-CP", "NĐ-CP");
    return `${slashMatch[1]}/${slashMatch[2]}/${org}`;
  }

  // Match law slug: luat-so-86-2015-qh13
  const law = documentIdOrTitle.match(/^luat-so-(\d+)-(\d+)-qh(\d+)\b/u);
  if (law) {
    return `${law[1]}/${law[2]}/QH${law[3]}`;
  }

  // Match decree slug: nghi-dinh-so-147-2024-nd-cp
  const decree = documentIdOrTitle.match(/^nghi-dinh-so-(\d+)-(\d+)-nd-cp\b/u);
  if (decree) {
    return `${decree[1]}/${decree[2]}/NĐ-CP`;
  }

  // Match circular slug: thong-tu-so-05-2023-tt-btttt
  const circular = documentIdOrTitle.match(
    /^thong-tu-so-(\d+)-(\d+)-([a-z0-9-]+)\b/u,
  );
  if (circular) {
    return `${circular[1]}/${circular[2]}/${circular[3].toUpperCase()}`;
  }

  return null;
}

/**
 * Business purpose:
 * Transform raw decision record, rule catalog, legal library, and provenance into an Enterprise LegalTech presentation model.
 *
 * Business rules:
 * - Only applicable legal rules may produce active presentation outputs.
 * - Distinguishes verbatim legal source metadata from AI reasoning and evaluation findings.
 * - Links evidence directly to corresponding criteria and obligations with bidirectional navigation anchors.
 * - Never invents fake evidence or fabricates legal citations.
 *
 * Execution flow:
 * 1. Extract rule identity, catalog requirements, and linked legal documents.
 * 2. Resolve verbatim locator, document title, and effect status from pinned legal library.
 * 3. Structure applicability basis findings and explain why the rule applies to the repository.
 * 4. Aggregate criteria decisions and compliance rationales for the evaluated obligations.
 * 5. Map accepted evidence items with file paths, line ranges, and supported criteria roles.
 * 6. Generate the 5-step structured synthesis trace from law to code to conclusion.
 *
 * Failure cases:
 * - Missing catalog or provenance gracefully degrades to available decision record fields without throwing.
 *
 * Side effects:
 * - Pure mapping function; no persistence or query mutations.
 */
export function buildLegalRulePresentationModel(params: {
  turn: DecisionTurn;
  catalog?: RuleAuditCatalog | null;
  library?: ActiveLegalLibrary | null;
  provenance?: AssessmentProvenanceArtifact | null;
  detail?: AssessmentDetail | null;
}): LegalRulePresentationModel {
  const { turn, catalog, library, provenance } = params;
  const { decision } = turn.record;
  const outcome = decision.compliance ?? "UNDETERMINED";
  const isUnfavourable =
    decision.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT;

  const ruleId =
    turn.assessmentRuleId ??
    turn.record?.assessmentRuleId ??
    turn.record?.decision?.assessmentRuleId ??
    "";

  const catalogRule = catalog?.rules?.find(
    (item) => item.assessmentRuleId === ruleId,
  );
  const primaryRequirement = catalogRule?.legalRequirements?.[0] ?? null;
  const primarySource = primaryRequirement?.sources?.[0] ?? null;
  const documentId = primarySource?.documentId ?? "";
  const locator =
    primarySource?.locator ?? copy("decision.ruleFallback", { id: ruleId });

  // Only bind active-library documentRowId/links when the library's version matches the assessment's
  // pinned legalSourceVersion; otherwise historical assessments must not link to active v2 documents.
  const pinnedLegalVersionId =
    provenance?.pins?.ruleSet?.legalSourceVersion ?? null;
  const libraryVersionId =
    (
      library as
        | { legalSourceVersionId?: string | null; versionId?: string | null }
        | null
        | undefined
    )?.legalSourceVersionId ??
    (library as { versionId?: string | null } | null | undefined)?.versionId ??
    null;
  const libraryMatchesPinnedVersion =
    Boolean(pinnedLegalVersionId) &&
    Boolean(libraryVersionId) &&
    pinnedLegalVersionId === libraryVersionId;

  const matchedDoc = libraryMatchesPinnedVersion
    ? library?.documents?.find((doc) => doc.documentId === documentId)
    : undefined;
  const documentTitle = documentId
    ? legalDocumentDisplayName(documentId, matchedDoc?.title)
    : (matchedDoc?.title ?? copy("decision.ruleFallback", { id: ruleId }));
  const documentNumber =
    (documentId ? extractLegalDocumentNumber(documentId) : null) ??
    (matchedDoc?.title ? extractLegalDocumentNumber(matchedDoc.title) : null);

  const concept =
    catalogRule?.concept ??
    turn.concept ??
    copy("decision.ruleFallback", { id: ruleId });

  // Applicability information
  const basisFindings = (decision.applicabilityBasis ?? []).map((basis) => ({
    kind: basis.kind,
    finding: basis.finding,
    rationale: basis.rationale,
    referencesCount: basis.references.length,
  }));

  const applicabilityConditions: string[] = [];
  if (primaryRequirement) {
    applicabilityConditions.push(primaryRequirement.title);
  }

  const targetActivity =
    basisFindings.length > 0
      ? basisFindings.map((b) => b.rationale).join("; ")
      : (catalogRule?.summary ?? copy("decision.applicabilityExplanation"));

  // Obligation information
  const criteria = decision.criteria.map((criterion) => ({
    criterionId: criterion.criterionId,
    outcome: criterion.outcome,
    rationale: criterion.rationale,
    referencesCount: criterion.references.length,
  }));

  // Evidence mapping
  const evidenceList: LegalRuleEvidenceItem[] = [];
  const criterionToEvidenceMap = new Map<string, string>();
  for (const crit of decision.criteria) {
    for (const ref of crit.references) {
      if (ref.type === "ASSESSMENT_EVIDENCE") {
        criterionToEvidenceMap.set(ref.evidenceId, crit.criterionId);
      }
    }
  }

  const acceptedEvidenceMap = new Map(
    (provenance?.acceptedEvidence ?? []).map((item) => [item.evidenceId, item]),
  );

  for (const ref of decision.references) {
    if (ref.type === "ASSESSMENT_EVIDENCE") {
      const accepted = acceptedEvidenceMap.get(ref.evidenceId);
      const supportedCriterionId =
        criterionToEvidenceMap.get(ref.evidenceId) ?? null;
      if (accepted) {
        const payload = accepted.payload as {
          path?: string;
          startLine?: number;
          endLine?: number;
          excerpt?: string;
          scopes?: Array<{ kind: string; path: string }>;
          queries?: Array<{ tool: string; query: string; resultCount: number }>;
        };
        evidenceList.push({
          evidenceId: accepted.evidenceId,
          type: accepted.type,
          repositoryKey: accepted.repositoryKey ?? null,
          path: payload.path ?? null,
          startLine: payload.startLine ?? null,
          endLine: payload.endLine ?? null,
          excerpt: payload.excerpt ?? null,
          role: supportedCriterionId
            ? copy("decision.evidenceRoleSupported", {
                criterion: supportedCriterionId,
              })
            : copy("decision.evidenceRoleGeneral"),
          supportedCriterionId,
          queries: payload.queries ?? null,
          scopes: payload.scopes ? payload.scopes.map((s) => s.path) : null,
        });
      } else {
        evidenceList.push({
          evidenceId: ref.evidenceId,
          type: "ASSESSMENT_EVIDENCE",
          repositoryKey: null,
          path: null,
          startLine: null,
          endLine: null,
          excerpt: null,
          role: supportedCriterionId
            ? copy("decision.evidenceRoleSupported", {
                criterion: supportedCriterionId,
              })
            : copy("decision.evidenceRoleGeneral"),
          supportedCriterionId,
          queries: null,
          scopes: null,
        });
      }
    }
  }

  const hasEvidenceGap =
    evidenceList.length === 0 ||
    evidenceList.every(
      (e) => e.path === null && (e.queries?.length ?? 0) === 0,
    );

  // 5-step Structured Synthesis
  const step1Obligation =
    primaryRequirement?.title ??
    catalogRule?.summary ??
    copy("decision.legalObligationTitle");
  const step2Scope = targetActivity;
  const step3Evidence =
    evidenceList.length > 0
      ? evidenceList
          .map((e) =>
            e.path
              ? `${e.path}${e.startLine ? `:${e.startLine}-${e.endLine}` : ""}`
              : e.evidenceId,
          )
          .join(", ")
      : copy("decision.evidenceGapNotice");
  const step4Fulfillment = decision.rationale;
  const step5Conclusion = `${copy(`decision.outcomes.${outcome}`)} — ${decision.rationale}`;

  const citations: LegalRuleCitationItem[] = [];
  const seenCitationKeys = new Set<string>();
  for (const req of catalogRule?.legalRequirements ?? []) {
    for (const src of req.sources ?? []) {
      const key = `${src.documentId}::${src.locator}`;
      if (seenCitationKeys.has(key)) continue;
      seenCitationKeys.add(key);
      const docMatch = libraryMatchesPinnedVersion
        ? library?.documents?.find((doc) => doc.documentId === src.documentId)
        : undefined;
      const docTitle =
        src.documentTitle ??
        (src.documentId
          ? legalDocumentDisplayName(src.documentId, docMatch?.title)
          : (docMatch?.title ?? src.documentId));
      const docNumber =
        src.documentNumber ??
        (src.documentId ? extractLegalDocumentNumber(src.documentId) : null) ??
        (docMatch?.title ? extractLegalDocumentNumber(docMatch.title) : null);
      citations.push({
        documentId: src.documentId,
        documentTitle: docTitle,
        documentNumber: docNumber,
        documentRowId: src.documentRowId ?? docMatch?.id ?? null,
        legalSourceVersionId: src.legalSourceVersionId ?? pinnedLegalVersionId,
        locator: src.locator,
        sourceUrl: src.sourceUrl ?? docMatch?.sourceUrl ?? null,
        effectiveStatus:
          src.effectiveStatus ?? docMatch?.sourceEffectStatus ?? null,
        effectiveDate: src.effectiveDate ?? docMatch?.effectiveDate ?? null,
        hasOriginal: src.hasOriginal ?? docMatch?.hasOriginal ?? false,
        rawContent: src.rawContent ?? null,
        contentSha256: src.contentSha256 ?? null,
        provenanceVerified: src.provenanceVerified ?? false,
        legalRequirementTitle: req.title ?? null,
      });
    }
  }

  return {
    decisionId: turn.decisionId,
    identity: {
      concept,
      assessmentRuleId: turn.assessmentRuleId,
      documentTitle,
      documentNumber,
      documentRowId: matchedDoc?.id ?? null,
      locator,
      sourceUrl: matchedDoc?.sourceUrl ?? null,
      effectiveStatus: matchedDoc?.sourceEffectStatus ?? null,
      effectiveDate: matchedDoc?.effectiveDate ?? null,
      hasOriginal: matchedDoc?.hasOriginal ?? false,
      sourceVersion: catalog?.ruleSetVersionId ?? null,
    },
    citations,
    applicability: {
      isApplicable: true,
      targetActivity,
      conditions: applicabilityConditions,
      basisFindings,
      nonEquivalenceNote: copy("decision.applicabilityNote"),
    },
    obligation: {
      legalRequirementId: primaryRequirement?.legalRequirementId ?? null,
      title: primaryRequirement?.title ?? concept,
      summary: catalogRule?.summary ?? decision.rationale,
      criteria,
    },
    compliance: {
      outcome,
      rationale: decision.rationale,
      isUnfavourable,
    },
    evidenceList,
    hasEvidenceGap,
    synthesis: {
      step1Obligation,
      step2Scope,
      step3Evidence,
      step4Fulfillment,
      step5Conclusion,
    },
  };
}
