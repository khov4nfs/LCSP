import { RULE_DECISION_COMPLIANCE_OUTCOMES } from "@lcsp/contracts/assessment";
import type {
  AssessmentDetail,
  AssessmentProvenanceArtifact,
  RuleAuditCatalog,
} from "@lcsp/contracts/assessment-domain";
import { ASSESSMENT_EVIDENCE_TYPES, repositoryDocumentEvidencePayloadSchema, formatRepositoryDocumentSafeLocator } from "@lcsp/contracts/assessment-domain";
import {
  legalDocumentDisplayName,
  type ActiveLegalLibrary,
} from "@lcsp/contracts/legal-source";
import type { DecisionTurn } from "../types/conversation.types";
import type {
  LegalRuleCitationItem,
  LegalRuleEvidenceItem,
  LegalRuleHumanExchange,
  LegalRulePresentationModel,
} from "../types/legal-rule-output.types";
import { copy } from "./conversation-copy";
import {
  formatFindingNarrative,
  stripApplicabilityAssumptionPrefix,
  stripSerializedFindingReferences,
} from "./finding-narrative";
import { selectedAnswerLabel } from "./structured-answer-mode";

/**
 * Business purpose: Normalize known safe PDF extraction artifacts (gazette running headers and excess blank lines) for customer-readable display without altering immutable original text, hashes, or ambiguous token spacing.
 * Business rules:
 * - Strips only known Công báo running page headers (e.g. `CÔNG BÁO/Số 971 + 972/Ngày 24-7-2025 25`) and collapses 3+ newlines.
 * - Preserves separated enumerations/abbreviations (`A B C`) and ambiguous letter-spaced text verbatim without heuristic word-joining.
 * - Never alters statutory numbers, actors, modalities, or legal meaning.
 * Execution flow:
 * 1. Normalize CRLF line endings and remove gazette running headers.
 * 2. Collapse excessive blank lines and trim.
 * Failure cases:
 * - Empty input returns empty string.
 * Side effects:
 * - None: pure display helper.
 */
export function normalizeLegalExcerptForDisplay(rawText: string): string {
  return (
    rawText
      .replace(/\r\n/g, "\n")
      // Strip PDF form-feed page breaks + Công báo running headers and surrounding blank lines cleanly
      .replace(
        /(?:[ \t]*\n)*\f?[ \t]*(?:\d+[ \t]+)?CÔNG BÁO\/Số\s+\d+\s*\+\s*\d+\/Ngày\s+\d{1,2}-\d{1,2}-\d{4}(?:\s+\d+)?[ \t]*(?:\n[ \t]*)*/gu,
        "\n",
      )
      .replace(/\f/g, "\n")
      .replace(/\n(?:[ \t]*\n){2,}/g, "\n\n")
      .trim()
  );
}

const CANONICAL_LOCATOR_PATTERNS = {
  part: /^part-(\d+|[ivxlcdm]+)$/iu,
  art: /^art-(\d+[a-z]?)$/iu,
  cl: /^cl-(\d+[a-z]?)$/iu,
  pt: /^pt-([a-zđ]|\d+)$/iu,
} as const;

/**
 * Business purpose: Validate canonical locators (`art-20::cl-6::pt-a`) against statutory grammar and format them into human-readable Vietnamese legal addresses (`Điều 20, Khoản 6, Điểm a`).
 * Business rules:
 * - Preserves canonical Vietnamese statutory address terms (`Phần`, `Điều`, `Khoản`, `Điểm`) across both EN and VI locales per product convention while localizing fallback labels via `@lcsp/i18n`.
 * - Validates each segment's suffix against canonical grammar (`art-\d+[a-z]?`, `cl-\d+[a-z]?`, `pt-[a-zđ]|\d+`, `part-\d+|[ivxlcdm]+`) so malformed recognized-prefix payloads (e.g. `art-<UUID>`, `cl-sha256:...`) fail closed to `decision.missingProvisionLabel`.
 * Execution flow:
 * 1. Split on `::` and match each segment against `CANONICAL_LOCATOR_PATTERNS`.
 * 2. Format valid segments via i18n; fail closed on any unrecognized or malformed segment.
 * Failure cases:
 * - Empty, unknown, or malformed locator returns `copy("decision.missingProvisionLabel")`.
 * Side effects:
 * - None: pure string formatter.
 */
export function formatHumanReadableLocator(locator: string): string {
  const parts = locator.trim().split("::");
  const formatted: string[] = [];
  for (const part of parts) {
    const partMatch = part.match(CANONICAL_LOCATOR_PATTERNS.part);
    if (partMatch) {
      formatted.push(copy("decision.locatorPart", { value: partMatch[1] }));
      continue;
    }
    const artMatch = part.match(CANONICAL_LOCATOR_PATTERNS.art);
    if (artMatch) {
      formatted.push(copy("decision.locatorArticle", { value: artMatch[1] }));
      continue;
    }
    const clMatch = part.match(CANONICAL_LOCATOR_PATTERNS.cl);
    if (clMatch) {
      formatted.push(copy("decision.locatorClause", { value: clMatch[1] }));
      continue;
    }
    const ptMatch = part.match(CANONICAL_LOCATOR_PATTERNS.pt);
    if (ptMatch) {
      formatted.push(copy("decision.locatorPoint", { value: ptMatch[1] }));
      continue;
    }
    // Fail closed: never expose raw technical suffixes (UUIDs, hashes, or unknown segments).
    return copy("decision.missingProvisionLabel");
  }
  return formatted.length > 0
    ? formatted.join(", ")
    : copy("decision.missingProvisionLabel");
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
 * Business purpose: Tell the customer what an evidence item contributes, in the words of the criterion it supports rather than an internal identifier.
 *
 * Business rules:
 * - A supported criterion is described by its own rationale text; the criterion identifier is never shown.
 * - An item with no supported criterion, or whose criterion has no readable rationale, is described as supporting the overall assessment.
 *
 * Execution flow:
 * 1. Trim the supported criterion's rationale.
 * 2. Return the localized "supports criterion" sentence with that text, or the generic role when there is none.
 *
 * Failure cases:
 * - A missing criterion or blank rationale falls back to the generic role text; nothing throws.
 *
 * Side effects:
 * - Pure: it reads the active locale for copy and returns a string; nothing is stored or sent.
 */
export function evidenceRoleText(
  criterion: { rationale: string } | undefined,
): string {
  const rationale = criterion?.rationale.trim() ?? "";
  return rationale
    ? copy("decision.evidenceRoleSupported", { criterion: rationale })
    : copy("decision.evidenceRoleGeneral");
}

/**
 * Business purpose: Reconnect a customer-answer evidence record with the question that produced it, so the customer can follow why they were asked and what they replied.
 *
 * Business rules:
 * - The question, the reason, what was checked and the effect come from the recorded request; nothing is rewritten or invented.
 * - A discovery-interview answer carries its own question, because it was not raised as a request.
 * - A choice answer is shown by the label the customer picked, not the stored option value.
 *
 * Execution flow:
 * 1. Find the recorded request named by the evidence.
 * 2. Take the question from that request, or from the evidence itself.
 * 3. Resolve the reply to its choice labels when it was a choice question.
 *
 * Failure cases:
 * - Evidence without a recorded question returns undefined, so it is shown as before.
 *
 * Side effects:
 * - Pure and read-only; nothing is stored or sent.
 */
export function humanExchangeOf(
  payload: Record<string, unknown>,
  requests: AssessmentProvenanceArtifact["humanResolutions"],
): LegalRuleHumanExchange | undefined {
  const request = requests.find((item) => item.requestId === payload.requestId);
  const question = request?.question ?? payload.question;
  if (typeof question !== "string") return undefined;
  const reply = payload.answer ?? payload.rawAnswer;
  const raw = typeof reply === "string" ? reply : null;
  return {
    question,
    neededFact: request?.unresolvedFact ?? null,
    checked: request?.resolutionAttempts ?? [],
    impact: request?.decisionImpact ?? [],
    answer: selectedAnswerLabel(request, raw) ?? raw,
  };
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
  // Rationale ("Why"): Customer UI must never expose raw internal rule IDs or raw technical locators.
  // Mechanism ("How"): Format verified locators into localized human-readable provisions and fall back
  // to safe localized labels when metadata is absent.
  const locator = primarySource?.locator
    ? formatHumanReadableLocator(primarySource.locator)
    : copy("decision.missingProvisionLabel");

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

  const isPrimaryRejected = primarySource?.provenanceVerified === false;
  const matchedDoc =
    !isPrimaryRejected && libraryMatchesPinnedVersion
      ? library?.documents?.find((doc) => doc.documentId === documentId)
      : undefined;
  // Rationale ("Why"): Prefer the verified pinned source's documentTitle/documentNumber over generic fallback labels.
  const verifiedPrimaryTitle = !isPrimaryRejected
    ? primarySource?.documentTitle
    : null;
  const documentTitle =
    verifiedPrimaryTitle ??
    matchedDoc?.title ??
    (documentId
      ? legalDocumentDisplayName(documentId, matchedDoc?.title)
      : null) ??
    copy("decision.missingLegalDocumentLabel");
  const documentNumber =
    (!isPrimaryRejected ? primarySource?.documentNumber : null) ??
    (documentId ? extractLegalDocumentNumber(documentId) : null) ??
    (matchedDoc?.title ? extractLegalDocumentNumber(matchedDoc.title) : null);

  const concept =
    catalogRule?.concept ?? turn.concept ?? copy("decision.missingRuleTitle");

  // Applicability information: strip internal "Assumption:" markers before customer presentation.
  const basisFindings = (decision.applicabilityBasis ?? []).map((basis) => ({
    kind: basis.kind,
    finding: basis.finding,
    rationale: stripApplicabilityAssumptionPrefix(basis.rationale),
    referencesCount: basis.references.length,
  }));

  const applicabilityConditions: string[] = [];
  if (primaryRequirement) {
    applicabilityConditions.push(primaryRequirement.title);
  }

  const targetActivity =
    basisFindings.length > 0
      ? stripApplicabilityAssumptionPrefix(
          basisFindings.map((b) => b.rationale).join("; "),
        )
      : (catalogRule?.summary ?? copy("decision.applicabilityExplanation"));

  // Evidence mapping (resolved before formatting narratives so E1/E2 labels match evidence cards).
  const evidenceList: LegalRuleEvidenceItem[] = [];
  const criterionToEvidenceMap = new Map<string, string>();
  const criterionById = new Map(
    decision.criteria.map((criterion) => [criterion.criterionId, criterion]),
  );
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
          scopes?: Array<string | { kind?: string; path?: string } | null>;
          queries?: LegalRuleEvidenceItem["queries"];
        };
        const document = accepted.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT
          ? repositoryDocumentEvidencePayloadSchema.safeParse(accepted.payload) : null;
        evidenceList.push({
          evidenceId: accepted.evidenceId,
          assessmentId: accepted.assessmentId,
          type: accepted.type,
          ...(accepted.type === ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER
            ? {
                exchange: humanExchangeOf(
                  accepted.payload,
                  provenance?.humanResolutions ?? [],
                ),
              }
            : {}),
          repositoryKey: accepted.repositoryKey ?? null,
          repositoryCommit: accepted.repositoryCommit,
          ...(document?.success ? { documentProvenance: document.data } : {}),
          path: payload.path ?? null,
          startLine: payload.startLine ?? null,
          endLine: payload.endLine ?? null,
          excerpt: payload.excerpt ?? null,
          role: evidenceRoleText(
            supportedCriterionId
              ? criterionById.get(supportedCriterionId)
              : undefined,
          ),
          supportedCriterionId,
          queries: payload.queries ?? null,
          // Tolerate legacy/malformed shapes; summarizeSearchEvidence drops non-text entries,
          // so a missing path is carried through as-is (hence the cast) rather than invented.
          scopes: Array.isArray(payload.scopes)
            ? (payload.scopes.map((s) =>
                typeof s === "string" ? s : s?.path,
              ) as string[])
            : null,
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
          role: evidenceRoleText(
            supportedCriterionId
              ? criterionById.get(supportedCriterionId)
              : undefined,
          ),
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

  const narrativeContext = { evidenceList, provenance };

  // Rationale: Format evidence roles after evidenceList is indexed so E1/E2 references inside criterion rationales resolve consistently.
  for (const item of evidenceList) {
    item.role = formatFindingNarrative(item.role, narrativeContext);
  }

  // Obligation information: resolve raw UUIDs and internal jargon into customer-readable prose.
  const criteria = decision.criteria.map((criterion) => ({
    criterionId: criterion.criterionId,
    outcome: criterion.outcome,
    rationale: formatFindingNarrative(criterion.rationale, narrativeContext),
    referencesCount: criterion.references.length,
    // Keep the recorded gap so an undetermined criterion shows what was missing and what was checked.
    ...(criterion.gap
      ? {
          gap: {
            ...criterion.gap,
            missingInformation: formatFindingNarrative(
              criterion.gap.missingInformation,
              narrativeContext,
            ),
            attempts: criterion.gap.attempts.map((attempt) =>
              formatFindingNarrative(attempt, narrativeContext),
            ),
          },
        }
      : {}),
  }));

  // Strip duplicated tool metadata from prose while evidenceList keeps the authoritative links.
  const formattedDecisionRationale = formatFindingNarrative(
    stripSerializedFindingReferences(decision.rationale),
    narrativeContext,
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
            e.documentProvenance ? formatRepositoryDocumentSafeLocator(e.documentProvenance) : e.path
              ? `${e.path}${e.startLine ? `:${e.startLine}-${e.endLine}` : ""}`
              : e.evidenceId,
          )
          .join(", ")
      : copy("decision.evidenceGapNotice");
  const step4Fulfillment = formattedDecisionRationale;
  const step5Conclusion = `${copy(`decision.outcomes.${outcome}`)} — ${formattedDecisionRationale}`;

  const citations: LegalRuleCitationItem[] = [];
  const seenCitationKeys = new Set<string>();
  for (const req of catalogRule?.legalRequirements ?? []) {
    for (const src of req.sources ?? []) {
      const key = `${src.documentId}::${src.locator}`;
      if (seenCitationKeys.has(key)) continue;
      seenCitationKeys.add(key);
      const isRejectedProjection = src.provenanceVerified === false;
      const docMatch =
        !isRejectedProjection && libraryMatchesPinnedVersion
          ? library?.documents?.find((doc) => doc.documentId === src.documentId)
          : undefined;
      // Rationale ("Why"): Never fall back to raw internal documentId in customer UI when title is missing or rejected.
      const docTitle = isRejectedProjection
        ? (src.documentTitle ?? copy("decision.missingLegalDocumentLabel"))
        : (src.documentTitle ??
          docMatch?.title ??
          (src.documentId
            ? legalDocumentDisplayName(src.documentId, docMatch?.title)
            : copy("decision.missingLegalDocumentLabel")));
      const docNumber =
        src.documentNumber ??
        (src.documentId ? extractLegalDocumentNumber(src.documentId) : null) ??
        (docMatch?.title ? extractLegalDocumentNumber(docMatch.title) : null);
      citations.push({
        documentId: src.documentId,
        documentTitle: docTitle,
        documentNumber: docNumber,
        documentRowId: isRejectedProjection
          ? null
          : (src.documentRowId ?? docMatch?.id ?? null),
        legalSourceVersionId: src.legalSourceVersionId ?? pinnedLegalVersionId,
        locator: src.locator,
        sourceUrl: isRejectedProjection
          ? null
          : (src.sourceUrl ?? docMatch?.sourceUrl ?? null),
        effectiveStatus: isRejectedProjection
          ? null
          : (src.effectiveStatus ?? docMatch?.sourceEffectStatus ?? null),
        effectiveDate: isRejectedProjection
          ? null
          : (src.effectiveDate ?? docMatch?.effectiveDate ?? null),
        hasOriginal: isRejectedProjection
          ? false
          : (src.hasOriginal ?? docMatch?.hasOriginal ?? false),
        rawContent: isRejectedProjection ? null : (src.rawContent ?? null),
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
      rationale: formattedDecisionRationale,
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
