import { RULE_SET_PREPARATION_UNRESOLVED_STATES } from "@lcsp/contracts/compliance-rule-set";
import {
  ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS,
  LEGAL_RULE_CATALOG_ERRORS as E,
  LEGAL_RULE_CATALOG_EVENTS as EVENTS,
  LEGAL_RULE_SELECTION_MODES,
  type AssessmentRuleImportResult,
  type PreparationRuleOutput,
} from "@lcsp/contracts/legal-rule-catalog";
import { Injectable } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import {
  AgentExecutionState as A,
  LegalRetrievalIndexStatus,
  LegalSourceLifecycleStatus,
  PreparationExecutionContract,
  PreparationScopeAttestation,
  PreparationScopeReviewState,
  Prisma,
} from "@prisma/client";
import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import {
  canonicalJson,
  sha256Hex,
} from "../../../../assessment/domain/domain-ids.js";
import {
  deriveSelfAttestedDecisions,
  findSelectedExclusionAuthorization,
  requireSelectedScopeAuthorization,
  resolveSelectedExclusionAuthorization,
  selectedScopeKey,
  selfAttestSelectedScope,
} from "../../../../compliance-rule-set/infrastructure/persistence/selected-scope-authority.js";
import { LegalSourceAuthorityService } from "../../../../legal-source/application/services/legal-source-authority.service.js";
import {
  catalogFailure,
  IMPORTED_RULE_RUN_KEY_PREFIX,
  preparationInputFingerprint,
} from "../../services/legal-rule-catalog-shared.js";
import { LegalRuleCatalogService } from "../../services/legal-rule-catalog.service.js";
import {
  isIdenticalCurrentResult,
  normalizeImportItem,
  rejectSelectedOutput,
  validateSelectedOutput,
} from "../../services/selected-output-validation.js";
import { resolvePortableImport } from "../../services/portable-import-resolution.js";
import { ImportAssessmentRulesCommand } from "./import-assessment-rules.command.js";

import type {
  AssessmentRuleImportRequest,
  PreparationRuleInput,
} from "@lcsp/contracts/legal-rule-catalog";

// Why: Preparation already accepts a DRAFT Legal Source Version, so a prepared result imported from a file must reach the same catalogs.
// How: Entry lookup and source hydration share one option object instead of each repeating the draft allowance, and opt out of catalog-wide reference graphs that import never inspects.
// Invariant: Only the import path to prepared revisions widens; activation of a Rule Set keeps its own source-status checks.
const IMPORT_SOURCE_OPTIONS = {
  allowDraftSource: true,
  includeReferenceContext: false,
} as const;

const ALLOWED_IMPORT_SOURCE_STATUSES: readonly LegalSourceLifecycleStatus[] = [
  LegalSourceLifecycleStatus.ACTIVE,
  LegalSourceLifecycleStatus.SUPERSEDED,
  LegalSourceLifecycleStatus.DRAFT,
];

// Why: Dry-run ("Kiểm tra") already validates portable matches, source chunks, output contracts, and scope decisions.
// How: Cache the verified snapshot in a bounded TTL map keyed by an HMAC-signed token bound to (actor, catalogId, requestDigest).
// Invariant: Any tampering, expiration, cache miss, or live catalog/index/approval drift transparently falls back to full validation.
const CHECK_TOKEN_TTL_MS = 15 * 60 * 1000;
const CHECK_TOKEN_MAX_ENTRIES = 200;
const EPHEMERAL_IMPORT_CHECK_SECRET = randomBytes(32);

interface VerifiedSelfAttestEntry {
  ruleId: string;
  scopeKey: string;
  decisions: ReturnType<typeof deriveSelfAttestedDecisions>;
  decisionDigest: string;
  input: PreparationRuleInput;
  output: PreparationRuleOutput;
  alreadyExists: boolean;
}

interface VerifiedImportCheck {
  actor: string;
  catalogId: string;
  catalogRevision: number;
  legalSourceVersionId: string;
  indexId: string | null;
  indexContentHash: string | null;
  requestDigest: string;
  baseRequestDigest: string;
  selfAttestedDuringCheck: boolean;
  expiresAt: number;
  requiredScopeKeys: string[];
  selfAttestEntries: VerifiedSelfAttestEntry[];
  recorded: Array<{
    input: PreparationRuleInput;
    output: PreparationRuleOutput;
  }>;
  hydratedExclusions: PreparationRuleInput[];
  exclusionScopeKeys: Array<string | null>;
  excludedItems: AssessmentRuleImportRequest["excludedItems"];
  unmatched: AssessmentRuleImportResult["unmatched"];
  carriedFrom: Map<string, string>;
}

const verifiedImportChecks = new Map<string, VerifiedImportCheck>();

/**
 * Business purpose: Provide the HMAC signing key for dry-run import check tokens without storing secrets in database state.
 * Business rules:
 * - Prefers configured `APP_SECRET` or `JWT_SECRET`, falling back to a process-scoped random secret in ephemeral test environments.
 * Execution flow:
 * 1. Read `APP_SECRET` or `JWT_SECRET` from environment variables.
 * 2. Return the configured secret or the process-local random buffer.
 * Failure cases:
 * - Never throws; always returns a non-empty signing secret.
 * Side effects:
 * - Read-only environment lookup.
 */
function importCheckSecret(): string | Buffer {
  return (
    process.env.APP_SECRET ||
    process.env.JWT_SECRET ||
    EPHEMERAL_IMPORT_CHECK_SECRET
  );
}

/**
 * Business purpose: Compute an immutable digest of an import payload independent of dryRun mode and checkToken.
 * Business rules:
 * - Dry-run check and confirmed import of the same document produce the exact same digest.
 * Execution flow:
 * 1. Strip `dryRun` and `checkToken` from the request.
 * 2. Hash the canonical JSON representation with SHA-256.
 * Failure cases:
 * - Pure deterministic hash; never throws on schema-validated requests.
 * Side effects:
 * - Pure computation; no persistence or I/O.
 */
function importRequestDigest(request: AssessmentRuleImportRequest): string {
  const { dryRun: _dryRun, checkToken: _checkToken, ...rest } = request;
  return sha256Hex(canonicalJson(rest));
}

/**
 * Business purpose: Compute a digest of the import payload excluding self-attestation metadata so adding self-attestation after an independently approved dry-run can still reuse the verified check.
 * Business rules:
 * - Only valid when the prior dry-run already proved every rule had existing scope authorization (`selfAttestEntries.length === 0 && !selfAttestedDuringCheck`).
 * - Withdrawing self-attestation (`true -> false`) never matches via this digest.
 * Execution flow:
 * 1. Strip `dryRun`, `checkToken`, and `selfAttestation` from the request.
 * 2. Hash the canonical JSON representation with SHA-256.
 * Failure cases:
 * - Pure deterministic hash; never throws on schema-validated requests.
 * Side effects:
 * - Pure computation; no persistence or I/O.
 */
function importBaseRequestDigest(request: AssessmentRuleImportRequest): string {
  const {
    dryRun: _dryRun,
    checkToken: _checkToken,
    selfAttestation: _selfAttestation,
    ...rest
  } = request;
  return sha256Hex(canonicalJson(rest));
}

/**
 * Business purpose: Sign a verified dry-run check receipt token bound to actor, catalog, payload digest, and expiry.
 * Business rules:
 * - Produces `<checkId>.<hmacHex>` using SHA-256 HMAC over canonical JSON metadata so clients cannot forge or alter check receipts.
 * Execution flow:
 * 1. Compute HMAC-SHA256 hex digest over the canonical check metadata payload.
 * 2. Concatenate the check identifier and signature with a dot separator.
 * Failure cases:
 * - Pure cryptographic signing; never throws on valid string/number inputs.
 * Side effects:
 * - Pure computation; no persistence or I/O.
 */
function signCheckTokenPayload(payload: {
  checkId: string;
  actor: string;
  catalogId: string;
  requestDigest: string;
  expiresAt: number;
}): string {
  const sig = createHmac("sha256", importCheckSecret())
    .update(canonicalJson(payload))
    .digest("hex");
  return `${payload.checkId}.${sig}`;
}

/**
 * Business purpose: Store a verified dry-run import snapshot in a bounded TTL cache and return its signed check token.
 * Business rules:
 * - Evicts expired entries and oldest entries once capacity reaches `CHECK_TOKEN_MAX_ENTRIES` to prevent unbounded memory growth.
 * Execution flow:
 * 1. Evict expired entries and enforce maximum cache size.
 * 2. Store the verified snapshot under a fresh UUID and return its HMAC-signed token.
 * Failure cases:
 * - Pure in-memory cache insertion; never fails callers.
 * Side effects:
 * - Updates the process-local `verifiedImportChecks` map.
 */
function cacheVerifiedImportCheck(entry: VerifiedImportCheck): string {
  const now = Date.now();
  for (const [key, value] of verifiedImportChecks) {
    if (value.expiresAt <= now) verifiedImportChecks.delete(key);
  }
  while (verifiedImportChecks.size >= CHECK_TOKEN_MAX_ENTRIES) {
    const oldest = verifiedImportChecks.keys().next().value;
    if (oldest === undefined) break;
    verifiedImportChecks.delete(oldest);
  }
  const checkId = randomUUID();
  verifiedImportChecks.set(checkId, entry);
  return signCheckTokenPayload({
    checkId,
    actor: entry.actor,
    catalogId: entry.catalogId,
    requestDigest: entry.requestDigest,
    expiresAt: entry.expiresAt,
  });
}

/**
 * Business purpose: Validate an incoming check token against actor, catalog, request digest, expiry, and constant-time HMAC signature.
 * Business rules:
 * - Any missing, expired, mismatched, or tampered token returns `null` so confirmed import falls back to full validation rather than trusting unverified input.
 * Execution flow:
 * 1. Parse `<checkId>.<sigHex>` and look up the cached snapshot.
 * 2. Verify expiration, actor, catalogId, requestDigest, and timing-safe HMAC equality.
 * Failure cases:
 * - Invalid format, expired entry, mismatched binding, or bad signature returns `null`.
 * Side effects:
 * - Deletes an expired entry when encountered; otherwise read-only.
 */
function resolveVerifiedImportCheck(
  token: string | undefined,
  actor: string,
  catalogId: string,
  requestDigest: string,
  baseRequestDigest: string,
): VerifiedImportCheck | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const checkId = token.slice(0, dot);
  const sigHex = token.slice(dot + 1);
  const entry = verifiedImportChecks.get(checkId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    verifiedImportChecks.delete(checkId);
    return null;
  }
  const matchesExactRequest = entry.requestDigest === requestDigest;
  // Why: If dry-run already verified every rule had existing scope approvals without self-attestation,
  // checking "selfAttest" afterward cannot invalidate those existing approvals.
  // How: Allow matching baseRequestDigest only when dryRun did not use or queue self-attestation.
  const matchesAddedSelfAttest =
    !entry.selfAttestedDuringCheck &&
    entry.selfAttestEntries.length === 0 &&
    entry.baseRequestDigest === baseRequestDigest;
  if (
    entry.actor !== actor ||
    entry.catalogId !== catalogId ||
    (!matchesExactRequest && !matchesAddedSelfAttest)
  ) {
    return null;
  }
  const expected = signCheckTokenPayload({
    checkId,
    actor: entry.actor,
    catalogId: entry.catalogId,
    requestDigest: entry.requestDigest,
    expiresAt: entry.expiresAt,
  }).slice(checkId.length + 1);
  if (sigHex.length !== expected.length) return null;
  const actualBuf = Buffer.from(sigHex, "hex");
  const expectedBuf = Buffer.from(expected, "hex");
  if (
    actualBuf.length !== expectedBuf.length ||
    !timingSafeEqual(actualBuf, expectedBuf)
  ) {
    return null;
  }
  return entry;
}

// Why: Import writes a full preparation revision and must remain atomic across all selected rules.
// How: This handler validates before writing and locks artifacts in stable order inside one transaction.
// Invariant: Dry runs are read-only, and imported results never publish an active Rule Set.
@Injectable()
@CommandHandler(ImportAssessmentRulesCommand)
export class ImportAssessmentRulesHandler implements ICommandHandler<ImportAssessmentRulesCommand> {
  private readonly unresolvedPreparationStates = new Set<string>(
    RULE_SET_PREPARATION_UNRESOLVED_STATES,
  );
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogs: LegalRuleCatalogService,
    private readonly authority: LegalSourceAuthorityService = new LegalSourceAuthorityService(),
  ) {}
  /**
   * Business purpose: Let an Admin load externally authored Assessment Rules for catalog Legal Rules as prepared results, without running the Preparation agent.
   *
   * Business rules:
   * - Only Admin callers reach this path; any catalog, revision or Legal Source Version pin the document names must match this catalog, while omitted pins defer to the catalog in the URL. A rule is named by its catalog row id or its stable legalRuleId.
   * - A document authored for another catalog may still prepare this catalog's rules: an entry carrying its original citations is matched to the rule cited at the same locators with identical normalized text and rewritten onto it; entries without such a match are skipped and reported as unmatched, never imported.
   * - An Admin may explicitly self-attest the whole document: each item lacking an approval gets a SELF_ATTESTED approval derived from its authored requirements and cited source, audited with the stated reason. An existing, revoked or independently reviewed history is never overridden, and an excluded rule without an approved authority is recorded only in the import receipt (no reviewed requirement is invented).
   * - A catalog whose Legal Source Version is still DRAFT accepts the import, exactly as Preparation does; ACTIVE and SUPERSEDED sources are accepted as before, and only the explicit activation step requires a published source.
   * - Every item must target an eligible catalog Legal Rule and pass the same selected-output validation as agent output: identities carry the rule prefix, and every citation exactly matches the pinned source (document, locator, content hash).
   * - An imported result is only a prepared revision; it becomes ACTIVE solely through the explicit activation step, and declared exclusions receive a source-pinned audit receipt.
   * - Exact semantic approval is required for every import item, including dry runs. Unresolved or contradictory exclusions reject.
   * - A rule with a queued or running Preparation run cannot be replaced; a result with the same legal material is acknowledged as a replay without a new revision, whichever path produced it.
   * - A declared exclusion is stored as the same reviewed, zero-Assessment-Rule result a Preparation run stores, so the catalog shows the rule in the same state after an import or a run.
   * - When the carry-forward service supplies origins, a new revision records the earlier result it was carried from; the public request can never claim an origin.
   *
   * Execution flow:
   * 1. Lock the catalog at the expected revision and verify the pinned source.
   * 2. Re-bind portable entries authored for another catalog, then resolve each item and excluded item to catalog entries and hydrate the exact source content.
   * 3. Normalize every item into the selected-output contract and validate all of them before writing anything.
   * 4. In a dry run, report per rule the revision an import would record (or a replay) from reads alone and stop.
   * 5. Otherwise, for each item, lock its PreparationRule, skip an identical current result, otherwise record the next revision under one import selection and batch with a SUCCEEDED run.
   * 6. Audit each recorded revision and return per-rule acknowledgements with the validated exclusions.
   *
   * Failure cases:
   * - Mismatched catalog or source returns request-invalid or stale; unknown or ineligible rules are rejected; invalid output returns RESULT_INVALID with a safe field path; active runs return CONFLICT.
   * - A portable entry whose provision is missing, changed or ambiguous in this catalog is skipped and listed in the result instead of failing the document.
   * - Any failure rolls back the whole import, leaving previous results and the ACTIVE Rule Set unchanged.
   *
   * Side effects:
   * - A dry run writes nothing. Otherwise creates one selection, one batch and per-rule (item or exclusion) SUCCEEDED run/result revisions plus audit events in one transaction; enqueues no outbox work and starts no model run.
   */
  async execute(
    command: ImportAssessmentRulesCommand,
  ): Promise<AssessmentRuleImportResult> {
    const { catalogId, request, actor, correlationId: cid } = command;
    // A supplied pin must still match; an omitted one defers to the catalog named in the URL.
    if (
      request.catalogVersionId !== undefined &&
      request.catalogVersionId !== catalogId
    )
      catalogFailure(E.INVALID, cid, 422);
    const selfAttestation = request.selfAttestation;
    const requestDigest = importRequestDigest(request);
    const baseRequestDigest = importBaseRequestDigest(request);
    const verifiedCheck = !request.dryRun
      ? resolveVerifiedImportCheck(
          request.checkToken,
          actor,
          catalogId,
          requestDigest,
          baseRequestDigest,
        )
      : null;
    return this.prisma.$transaction(
      async (tx) => {
        await this.catalogs.lock(
          tx,
          catalogId,
          request.expectedCatalogRevision,
          cid,
        );
        if (verifiedCheck) {
          const fastResult = await this.tryFastPathImport(tx, {
            catalogId,
            request,
            actor,
            cid,
            verifiedCheck,
          });
          if (fastResult) return fastResult;
        }
        const { catalog, items } = await this.catalogs.entries(
          tx,
          catalogId,
          cid,
          IMPORT_SOURCE_OPTIONS,
        );
        if (
          request.legalSourceVersionId !== undefined &&
          catalog.legalSourceVersionId !== request.legalSourceVersionId
        )
          catalogFailure(E.STALE, cid);
        // Entries authored for another catalog are moved onto this catalog's matching rules first,
        // so everything below validates, approves and records them exactly like native entries.
        const portable = await resolvePortableImport(tx, request, items);
        const importDocument = portable.request;
        // A carried-forward result remembers the result it copies, keyed by the rule it landed on in this catalog.
        const carriedFrom = new Map<string, string>();
        for (const { from, to } of portable.rebound) {
          const origin = command.carriedForwardFrom.get(from);
          if (origin) carriedFrom.set(to, origin);
        }
        const entries = new Map(items.map((entry) => [entry.id, entry]));
        const entriesByLegalRuleId = new Map(
          items.map((entry) => [entry.legalRuleId, entry]),
        );
        /**
         * Business purpose: Find the catalog rule a document item or exclusion refers to, whichever identity the author used.
         * Business rules:
         * - A rule is named by its catalog row id or by its stable legalRuleId, and only rules of this catalog can match.
         * Execution flow:
         * 1. Use the row id when given.
         * 2. Otherwise look the legalRuleId up in this catalog.
         * Failure cases:
         * - An unknown reference returns nothing; the caller rejects it as not found or invalid.
         * Side effects:
         * - Pure lookup; nothing is read or written.
         */
        const resolveEntry = (reference: {
          ruleId?: string | undefined;
          legalRuleId?: string | undefined;
        }) =>
          reference.ruleId !== undefined
            ? entries.get(reference.ruleId)
            : entriesByLegalRuleId.get(reference.legalRuleId ?? "");
        const excludedEntries = importDocument.excludedItems.map(resolveEntry);
        if (excludedEntries.some((entry) => !entry))
          catalogFailure(E.INVALID, cid, 422);
        // An acknowledged unresolved proposition cannot be silently excluded to make a document pass.
        // This rejects known ambiguity only; it is not positive semantic scope authorization.
        const reviewRequiredIndex = importDocument.excludedItems.findIndex(
          (item) =>
            item.reasonCode ===
            ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.NEEDS_REVIEW,
        );
        if (reviewRequiredIndex !== -1)
          rejectSelectedOutput(
            cid,
            `excludedItems.${reviewRequiredIndex}.reasonCode`,
            E.SCOPE_REVIEW_REQUIRED,
          );
        // An exclusion cannot contradict an imported item or another decision.
        // Rules are compared by their resolved catalog row, so naming one rule by id and by legalRuleId still collides.
        const importedEntries = importDocument.items.map(resolveEntry);
        const importedIds = new Set(
          importedEntries.flatMap((entry) => (entry ? [entry.id] : [])),
        );
        const excludedIds = new Set(
          excludedEntries.flatMap((entry) => (entry ? [entry.id] : [])),
        );
        if (
          importedIds.size !==
            importedEntries.filter((entry) => entry).length ||
          excludedIds.size !== importDocument.excludedItems.length ||
          excludedEntries.some((entry) => entry && importedIds.has(entry.id))
        )
          catalogFailure(E.INVALID, cid, 422);
        // Bind every exclusion to the same eligible, content-verified source
        // snapshot as an included rule. The client reason is not legal approval.
        const excludedInputs = excludedEntries.map((entry) => {
          const input = entry?.input;
          if (!input) catalogFailure(E.INELIGIBLE, cid);
          return input;
        });
        const hydratedExclusions = excludedInputs.length
          ? await this.catalogs.hydrate(
              tx,
              excludedInputs,
              cid,
              IMPORT_SOURCE_OPTIONS,
            )
          : [];
        // Every excluded rule needs positive semantic approval (e.g. NON_DEVELOPMENT)
        // in SelectedRuleScopeAuthorization before dry-run or persistence, unless the
        // Admin explicitly self-attests the document; a self-attested exclusion has no reviewed
        // requirement to store, so it is only recorded in the import receipt.
        const exclusionScopeKeys: Array<string | null> = [];
        // The reviewed exclusion output is what a Preparation run would store for a non-assessable rule.
        const exclusionOutputs: Array<PreparationRuleOutput | null> = [];
        for (const [
          index,
          excluded,
        ] of importDocument.excludedItems.entries()) {
          const approved = selfAttestation
            ? await findSelectedExclusionAuthorization(
                tx,
                hydratedExclusions[index],
                excluded.reasonCode,
                cid,
                this.authority,
              )
            : await resolveSelectedExclusionAuthorization(
                tx,
                hydratedExclusions[index],
                excluded.reasonCode,
                cid,
                this.authority,
              );
          if (approved)
            validateSelectedOutput(
              hydratedExclusions[index],
              approved.output,
              cid,
            );
          exclusionScopeKeys.push(approved?.scopeKey ?? null);
          exclusionOutputs.push(approved?.output ?? null);
        }
        const selected = importDocument.items.map((item, index) => {
          const entry = importedEntries[index];
          if (!entry) catalogFailure(E.NOT_FOUND, cid, 404);
          if (!entry.input) catalogFailure(E.INELIGIBLE, cid);
          return { item, input: entry.input };
        });
        const hydrated = selected.length
          ? await this.catalogs.hydrate(
              tx,
              selected.map((entry) => entry.input),
              cid,
              IMPORT_SOURCE_OPTIONS,
            )
          : [];
        // Validate every item before the first write so a bad item cannot leave a partial import.
        const prepared = selected.map(({ item }, index) => {
          const output = normalizeImportItem(item, index, cid);
          validateSelectedOutput(hydrated[index], output, cid);
          return { input: hydrated[index], output };
        });

        // Validate semantic approval before the first write in both dry run and import.
        // Why: JSON Import is model-free, so unreviewed imported rules must never be treated as legally verified.
        const selfAttestedScopes: Array<{
          ruleId: string;
          scopeKey: string;
          decisionDigest: string;
        }> = [];
        const requiredScopeKeys: string[] = [];
        const selfAttestEntries: VerifiedSelfAttestEntry[] = [];
        for (const { input, output } of prepared) {
          // An explicit Admin confirmation may supply the missing approval for this exact content.
          const attested = selfAttestation
            ? await selfAttestSelectedScope(
                tx,
                input,
                output,
                { actor, persist: !request.dryRun },
                cid,
                this.authority,
              )
            : { attested: false as const };
          if (attested.attested) {
            selfAttestedScopes.push({
              ruleId: input.ruleId,
              scopeKey: attested.scopeKey,
              decisionDigest: attested.decisionDigest,
            });
            if (request.dryRun) {
              selfAttestEntries.push({
                ruleId: input.ruleId,
                scopeKey: attested.scopeKey,
                decisions: deriveSelfAttestedDecisions(input, output),
                decisionDigest: attested.decisionDigest,
                input,
                output,
                alreadyExists: false,
              });
            }
            // Both dry-run (decisions just validated) and persisted self-attestation (just validated & created)
            // already verified scope and source in this transaction, so skip a duplicate authorization lookup.
            continue;
          }
          const scopeKey = await requireSelectedScopeAuthorization(
            tx,
            input,
            output,
            cid,
            this.authority,
            { requireReviewedAuthorization: true },
          );
          requiredScopeKeys.push(scopeKey);
        }
        // Every created self-attestation leaves its own audit trail with the Admin's stated reason.
        if (selfAttestation && !request.dryRun)
          for (const scope of selfAttestedScopes)
            await this.catalogs.record(
              tx,
              EVENTS.SCOPE_AUTHORIZATION_SELF_ATTESTED,
              scope.scopeKey,
              actor,
              cid,
              {
                scopeAuthorizationId: scope.scopeKey,
                ruleId: scope.ruleId,
                decisionDigest: scope.decisionDigest,
                reason: selfAttestation.reason,
              },
            );
        // Items and approved exclusions are recorded identically, so a rule's catalog state
        // depends on its stored result and not on whether a Preparation run or an import made it.
        const recorded = [
          ...prepared,
          ...hydratedExclusions.flatMap((input, index) => {
            const output = exclusionOutputs[index];
            return output ? [{ input, output }] : [];
          }),
        ];
        if (request.dryRun) {
          // Preview only: report what an import would record, using reads alone.
          // Batch lookup existing artifacts & latest results to avoid N+1 per-rule roundtrips on large files.
          const dryRunRuleIds = [
            ...new Set(recorded.map(({ input }) => input.ruleId)),
          ];
          const dryRunArtifactsByRuleId = new Map<string, { id: string }>();
          const dryRunLatestByArtifactId = new Map<
            string,
            Awaited<ReturnType<typeof tx.preparationRuleResult.findFirst>> & {
              preparationRun: { executionState: A };
            }
          >();
          const canBatchDryRunReads =
            dryRunRuleIds.length > 0 &&
            typeof tx.preparationRule?.findMany === "function" &&
            typeof tx.preparationRuleResult?.findMany === "function";
          if (canBatchDryRunReads) {
            const artifacts = await tx.preparationRule.findMany({
              where: { legalRuleId: { in: dryRunRuleIds } },
              select: { id: true, legalRuleId: true },
            });
            for (const artifact of artifacts) {
              dryRunArtifactsByRuleId.set(artifact.legalRuleId, {
                id: artifact.id,
              });
            }
            const artifactIds = artifacts.map((a) => a.id);
            if (artifactIds.length > 0) {
              const latestRows = await tx.preparationRuleResult.findMany({
                where: { preparationRuleId: { in: artifactIds } },
                orderBy: [{ preparationRuleId: "asc" }, { revision: "desc" }],
                distinct: ["preparationRuleId"],
                include: { preparationRun: true },
              });
              for (const row of latestRows) {
                dryRunLatestByArtifactId.set(row.preparationRuleId, row);
              }
            }
          }
          const preview: AssessmentRuleImportResult["imported"] = [];
          for (const { input, output } of recorded) {
            const artifact = canBatchDryRunReads
              ? (dryRunArtifactsByRuleId.get(input.ruleId) ?? null)
              : await tx.preparationRule.findUnique({
                  where: { legalRuleId: input.ruleId },
                });
            const last = artifact
              ? canBatchDryRunReads
                ? (dryRunLatestByArtifactId.get(artifact.id) ?? null)
                : await tx.preparationRuleResult.findFirst({
                    where: { preparationRuleId: artifact.id },
                    orderBy: { revision: "desc" },
                    include: { preparationRun: true },
                  })
              : null;
            if (
              last &&
              this.unresolvedPreparationStates.has(
                last.preparationRun.executionState,
              )
            )
              catalogFailure(E.CONFLICT, cid);
            const replayed =
              last !== null &&
              isIdenticalCurrentResult(
                last,
                preparationInputFingerprint(input),
                input,
                output,
              );
            const requirementById = new Map(
              output.legalRequirements.map((req) => [
                req.legalRequirementId,
                req,
              ]),
            );
            const sourceContent = input.citations
              .map((citation) => citation.content?.trim() ?? "")
              .filter(Boolean)
              .join("\n\n");
            const sourceHierarchy = buildSourceHierarchy(input.citations);
            const assessmentRules = output.assessmentRules.map((rule) => ({
              assessmentRuleId: rule.assessmentRuleId,
              concept: rule.concept,
              ...(rule.mainGroup ? { mainGroup: rule.mainGroup } : {}),
              qualifiers: [
                ...new Set(
                  rule.legalRequirementIds.flatMap(
                    (id) => requirementById.get(id)?.qualifiers ?? [],
                  ),
                ),
              ],
              investigationGoals: rule.investigationGoals ?? [],
            }));
            preview.push({
              ruleId: input.ruleId,
              title: input.title,
              resultId: null,
              revision:
                last && replayed ? last.revision : (last?.revision ?? 0) + 1,
              assessmentRuleCount: output.assessmentRules.length,
              replayed,
              ...(sourceContent ? { sourceContent } : {}),
              ...(sourceHierarchy ? { sourceHierarchy } : {}),
              assessmentRules,
            });
          }
          const primaryInput = hydrated[0] ?? hydratedExclusions[0] ?? null;
          const checkToken = cacheVerifiedImportCheck({
            actor,
            catalogId,
            catalogRevision: catalog.revision,
            legalSourceVersionId: catalog.legalSourceVersionId,
            indexId: primaryInput?.indexId ?? null,
            indexContentHash: primaryInput?.indexContentHash ?? null,
            requestDigest,
            baseRequestDigest,
            selfAttestedDuringCheck: Boolean(selfAttestation),
            expiresAt: Date.now() + CHECK_TOKEN_TTL_MS,
            requiredScopeKeys: [
              ...requiredScopeKeys,
              ...exclusionScopeKeys.filter((k): k is string => k !== null),
            ],
            selfAttestEntries,
            recorded,
            hydratedExclusions,
            exclusionScopeKeys,
            excludedItems: importDocument.excludedItems,
            unmatched: portable.unmatched,
            carriedFrom,
          });
          return {
            catalogVersionId: catalog.id,
            catalogRevision: catalog.revision,
            legalSourceVersionId: catalog.legalSourceVersionId,
            dryRun: true,
            checkToken,
            imported: preview,
            excludedItems: importDocument.excludedItems,
            unmatched: portable.unmatched,
          };
        }

        return this.persistImport(tx, {
          catalog,
          request,
          actor,
          cid,
          recorded,
          hydratedExclusions,
          exclusionScopeKeys,
          excludedItems: importDocument.excludedItems,
          unmatched: portable.unmatched,
          carriedFrom,
        });
      },
      // Why: Interactive imports should not monopolize a connection for a full minute.
      // How: The shared 100-item contract bounds work; a 20-second transaction ceiling releases the pool on slow imports.
      // Invariant: Timeout rolls back every import revision and audit write together.
      { timeout: 20000 },
    );
  }

  /**
   * Business purpose: Reuse a prior server-signed dry-run check during confirmed import when live catalog, index, and scope approvals remain unchanged.
   *
   * Business rules:
   * - Never bypasses authorization or live state invariants: still verifies catalog revision, source admission, retrieval index hash, and scope authorization states inside the transaction.
   * - Any drift, revoked approval, or missing Prisma lookup method returns `null` so the caller transparently falls back to full validation.
   *
   * Execution flow:
   * 1. Re-read catalog revision and source pin; return `null` on mismatch.
   * 2. Verify live source admission and retrieval index hash when inputs cite source material.
   * 3. Verify pre-existing scope approvals and persist any newly self-attested approvals in one batch read.
   * 4. Delegate result persistence to `persistImport`.
   *
   * Failure cases:
   * - Active preparation run conflicts reject with `CONFLICT`; any unexpected state drift returns `null` for full validation fallback.
   *
   * Side effects:
   * - Persists self-attested scope approvals (when requested) and imported rule revisions/audit events in the caller's transaction.
   */
  private async tryFastPathImport(
    tx: Prisma.TransactionClient,
    params: {
      catalogId: string;
      request: AssessmentRuleImportRequest;
      actor: string;
      cid: string;
      verifiedCheck: VerifiedImportCheck;
    },
  ): Promise<AssessmentRuleImportResult | null> {
    const { catalogId, request, actor, cid, verifiedCheck } = params;
    if (typeof tx.legalRuleCatalogVersion?.findUnique !== "function") {
      return null;
    }
    const catalog = await tx.legalRuleCatalogVersion.findUnique({
      where: { id: catalogId, deletedAt: null },
      select: { id: true, revision: true, legalSourceVersionId: true },
    });
    if (
      !catalog ||
      catalog.revision !== verifiedCheck.catalogRevision ||
      catalog.legalSourceVersionId !== verifiedCheck.legalSourceVersionId ||
      (request.legalSourceVersionId !== undefined &&
        catalog.legalSourceVersionId !== request.legalSourceVersionId)
    ) {
      return null;
    }
    if (verifiedCheck.indexId !== null) {
      if (typeof tx.legalRetrievalIndex?.findUnique !== "function") {
        return null;
      }
      await this.authority.requireVersion(
        tx,
        catalog.legalSourceVersionId,
        cid,
      );
      const index = await tx.legalRetrievalIndex.findUnique({
        where: { id: verifiedCheck.indexId },
        include: { legalSourceVersion: { select: { status: true } } },
      });
      if (
        !index ||
        index.legalSourceVersionId !== catalog.legalSourceVersionId ||
        index.contentHash !== verifiedCheck.indexContentHash ||
        index.status !== LegalRetrievalIndexStatus.VALID ||
        !index.validatedAt ||
        !index.validationManifestRef ||
        !ALLOWED_IMPORT_SOURCE_STATUSES.includes(
          index.legalSourceVersion.status,
        )
      ) {
        return null;
      }
    }
    if (
      verifiedCheck.requiredScopeKeys.length > 0 ||
      verifiedCheck.selfAttestEntries.length > 0
    ) {
      if (typeof tx.selectedRuleScopeAuthorization?.findMany !== "function") {
        return null;
      }
      if (verifiedCheck.requiredScopeKeys.length > 0) {
        const uniqueKeys = [...new Set(verifiedCheck.requiredScopeKeys)];
        const rows = await tx.selectedRuleScopeAuthorization.findMany({
          where: { scopeKey: { in: uniqueKeys } },
          select: {
            scopeKey: true,
            state: true,
            approvedBy: true,
            approvedAt: true,
          },
        });
        const byKey = new Map(rows.map((r) => [r.scopeKey, r]));
        const allApproved = uniqueKeys.every((key) => {
          const row = byKey.get(key);
          return (
            row &&
            row.state === PreparationScopeReviewState.APPROVED &&
            row.approvedBy &&
            row.approvedAt
          );
        });
        if (!allApproved) return null;
      }
      if (verifiedCheck.selfAttestEntries.length > 0) {
        if (!request.selfAttestation) return null;
        const ruleIds = [
          ...new Set(verifiedCheck.selfAttestEntries.map((e) => e.ruleId)),
        ];
        const historyRows = await tx.selectedRuleScopeAuthorization.findMany({
          where: {
            legalSourceVersionId: catalog.legalSourceVersionId,
            catalogId: catalog.id,
            ruleId: { in: ruleIds },
          },
          select: {
            scopeKey: true,
            ruleId: true,
            state: true,
            attestation: true,
          },
        });
        const existingScopeKeys = new Set(historyRows.map((r) => r.scopeKey));
        const hasProtectedHistory = historyRows.some(
          (row) =>
            row.attestation !== PreparationScopeAttestation.SELF_ATTESTED ||
            row.state !== PreparationScopeReviewState.APPROVED,
        );
        if (hasProtectedHistory) return null;
        // Skip entries whose identical SELF_ATTESTED + APPROVED row already exists rather than discarding the fast path.
        const entriesToCreate = verifiedCheck.selfAttestEntries.filter(
          (entry) =>
            !existingScopeKeys.has(entry.scopeKey) &&
            !existingScopeKeys.has(
              selectedScopeKey(entry.input, entry.output, 1),
            ),
        );
        if (entriesToCreate.length > 0) {
          const now = new Date();
          const createRows = entriesToCreate.map((entry) => ({
            scopeKey: entry.scopeKey,
            legalSourceVersionId: catalog.legalSourceVersionId,
            catalogId: catalog.id,
            ruleId: entry.ruleId,
            state: PreparationScopeReviewState.APPROVED,
            attestation: PreparationScopeAttestation.SELF_ATTESTED,
            output: entry.output,
            decisions: entry.decisions,
            decisionDigest: entry.decisionDigest,
            submittedBy: actor,
            approvedBy: actor,
            approvedAt: now,
          }));
          if (
            typeof tx.selectedRuleScopeAuthorization?.createMany === "function"
          ) {
            await tx.selectedRuleScopeAuthorization.createMany({
              data: createRows,
              skipDuplicates: true,
            });
          } else {
            for (const row of createRows) {
              await tx.selectedRuleScopeAuthorization.create({ data: row });
            }
          }
          for (const entry of entriesToCreate) {
            await this.catalogs.record(
              tx,
              EVENTS.SCOPE_AUTHORIZATION_SELF_ATTESTED,
              entry.scopeKey,
              actor,
              cid,
              {
                scopeAuthorizationId: entry.scopeKey,
                ruleId: entry.ruleId,
                decisionDigest: entry.decisionDigest,
                reason: request.selfAttestation.reason,
              },
            );
          }
        }
      }
    }
    return this.persistImport(tx, {
      catalog,
      request,
      actor,
      cid,
      recorded: verifiedCheck.recorded,
      hydratedExclusions: verifiedCheck.hydratedExclusions,
      exclusionScopeKeys: verifiedCheck.exclusionScopeKeys,
      excludedItems: verifiedCheck.excludedItems,
      unmatched: verifiedCheck.unmatched,
      carriedFrom: verifiedCheck.carriedFrom,
    });
  }

  /**
   * Business purpose: Atomically persist validated non-dry-run imported results, selection/batch metadata, and exclusion audit receipts.
   *
   * Business rules:
   * - Locks all PreparationRule rows in deterministic ascending ID order to prevent deadlocks.
   * - Rejects with CONFLICT when any target rule has an unresolved active preparation run.
   * - Skips creating new revisions when the latest SUCCEEDED result already matches identical input and legal material.
   *
   * Execution flow:
   * 1. Upsert PreparationRule rows and lock them via `SELECT ... FOR UPDATE`.
   * 2. Load latest results, skip replays, and create selection/batch/run/result/audit rows for changed items.
   * 3. Record exclusion audit receipt when exclusions exist.
   *
   * Failure cases:
   * - Unresolved active runs reject with CONFLICT and roll back all writes in the enclosing transaction.
   *
   * Side effects:
   * - Writes PreparationRule, PreparationRuleSelection, PreparationRuleBatch, RuleSetPreparationRun, PreparationRuleResult, and AuditEvent rows.
   */
  private async persistImport(
    tx: Prisma.TransactionClient,
    params: {
      catalog: { id: string; revision: number; legalSourceVersionId: string };
      request: AssessmentRuleImportRequest;
      actor: string;
      cid: string;
      recorded: Array<{
        input: PreparationRuleInput;
        output: PreparationRuleOutput;
      }>;
      hydratedExclusions: PreparationRuleInput[];
      exclusionScopeKeys: Array<string | null>;
      excludedItems: AssessmentRuleImportRequest["excludedItems"];
      unmatched: AssessmentRuleImportResult["unmatched"];
      carriedFrom: Map<string, string>;
    },
  ): Promise<AssessmentRuleImportResult> {
    const {
      catalog,
      request,
      actor,
      cid,
      recorded,
      hydratedExclusions,
      exclusionScopeKeys,
      excludedItems,
      unmatched,
      carriedFrom,
    } = params;
    const selfAttestation = request.selfAttestation;

    // Why: Prevent deadlocks during bulk import by sorting and locking all PreparationRule rows upfront in canonical ID order.
    // How: Upsert preparation rule artifacts, sort their IDs alphabetically, and lock via a single ordered SELECT ... FOR UPDATE.
    // Invariant: Row lock ordering is strictly deterministic regardless of the order of items in the import payload.
    const importArtifactMap = new Map<string, { id: string }>();
    if (
      recorded.length > 0 &&
      typeof tx.preparationRule?.createMany === "function" &&
      typeof tx.preparationRule?.findMany === "function"
    ) {
      const ruleIds = [...new Set(recorded.map(({ input }) => input.ruleId))];
      await tx.preparationRule.createMany({
        data: ruleIds.map((legalRuleId) => ({ legalRuleId })),
        skipDuplicates: true,
      });
      const artifacts = await tx.preparationRule.findMany({
        where: { legalRuleId: { in: ruleIds } },
        select: { id: true, legalRuleId: true },
      });
      for (const artifact of artifacts) {
        importArtifactMap.set(artifact.legalRuleId, { id: artifact.id });
      }
    } else {
      for (const { input } of recorded) {
        const artifact = await tx.preparationRule.upsert({
          where: { legalRuleId: input.ruleId },
          create: { legalRuleId: input.ruleId },
          update: {},
        });
        importArtifactMap.set(input.ruleId, artifact);
      }
    }
    const sortedImportArtifactIds = [
      ...new Set([...importArtifactMap.values()].map((a) => a.id)),
    ].sort();
    if (sortedImportArtifactIds.length > 0) {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "PreparationRule" WHERE "id" IN (${Prisma.join(sortedImportArtifactIds)}) ORDER BY "id" FOR UPDATE`,
      );
    }

    const latestByArtifactId = new Map<
      string,
      Awaited<ReturnType<typeof tx.preparationRuleResult.findFirst>> & {
        preparationRun: { executionState: A };
      }
    >();
    if (
      sortedImportArtifactIds.length > 0 &&
      typeof tx.preparationRuleResult?.findMany === "function"
    ) {
      const latestRows = await tx.preparationRuleResult.findMany({
        where: { preparationRuleId: { in: sortedImportArtifactIds } },
        orderBy: [{ preparationRuleId: "asc" }, { revision: "desc" }],
        distinct: ["preparationRuleId"],
        include: { preparationRun: true },
      });
      for (const row of latestRows) {
        latestByArtifactId.set(row.preparationRuleId, row);
      }
    }

    const imported: AssessmentRuleImportResult["imported"] = [];
    let batchId: string | null = null;
    for (const { input, output } of recorded) {
      const artifact = importArtifactMap.get(input.ruleId)!;
      const last = latestByArtifactId.has(artifact.id)
        ? latestByArtifactId.get(artifact.id)!
        : typeof tx.preparationRuleResult?.findMany === "function"
          ? null
          : await tx.preparationRuleResult.findFirst({
              where: { preparationRuleId: artifact.id },
              orderBy: { revision: "desc" },
              include: { preparationRun: true },
            });
      const fingerprint = preparationInputFingerprint(input);
      if (
        last &&
        this.unresolvedPreparationStates.has(last.preparationRun.executionState)
      )
        catalogFailure(E.CONFLICT, cid);
      if (last && isIdenticalCurrentResult(last, fingerprint, input, output)) {
        imported.push({
          ruleId: input.ruleId,
          title: input.title,
          resultId: last.id,
          revision: last.revision,
          assessmentRuleCount: output.assessmentRules.length,
          replayed: true,
        });
        continue;
      }
      if (!batchId) {
        const pending = recorded.map((entry) => entry.input);
        const selection = await tx.preparationRuleSelection.create({
          data: {
            catalogVersionId: catalog.id,
            catalogRevision: catalog.revision,
            createdBy: actor,
            scope: {
              catalogVersionId: catalog.id,
              expectedRevision: catalog.revision,
              mode: LEGAL_RULE_SELECTION_MODES.EXPLICIT,
              filters: { search: "" },
              ruleIds: pending.map((entry) => entry.ruleId),
            },
            inputs: pending,
            fingerprint: sha256Hex(
              canonicalJson(pending.map(preparationInputFingerprint)),
            ),
          },
        });
        const batch = await tx.preparationRuleBatch.create({
          data: {
            selectionId: selection.id,
            requestedBy: actor,
            idempotencyKey: `import:${randomUUID()}`,
            requestHash: sha256Hex(canonicalJson(request)),
          },
        });
        batchId = batch.id;
      }
      const revision = (last?.revision ?? 0) + 1;
      const now = new Date();
      const run = await tx.ruleSetPreparationRun.create({
        data: {
          idempotencyKey: `${IMPORTED_RULE_RUN_KEY_PREFIX}${artifact.id}:${revision}`, // Pins the run's model-free origin.
          executionContract: PreparationExecutionContract.SELECTED_RULE_V1,
          legalSourceVersionId: input.legalSourceVersionId,
          requestedBy: actor,
          correlationId: randomUUID(),
          executionState: A.SUCCEEDED,
          startedAt: now,
          completedAt: now,
        },
      });
      const result = await tx.preparationRuleResult.create({
        data: {
          preparationRuleId: artifact.id,
          batchId,
          preparationRunId: run.id,
          revision,
          inputSnapshot: input,
          inputFingerprint: fingerprint,
          output,
          carriedForwardFromId: carriedFrom.get(input.legalRuleId) ?? null,
        },
      });
      await this.catalogs.record(
        tx,
        EVENTS.RESULT_IMPORTED,
        result.id,
        actor,
        cid,
        {
          preparationRunId: run.id,
          inputFingerprint: fingerprint,
          outputDigest: sha256Hex(canonicalJson(output)),
          revision,
          ...(carriedFrom.has(input.legalRuleId) && {
            carriedForwardFromId: carriedFrom.get(input.legalRuleId),
          }),
        },
      );
      imported.push({
        ruleId: input.ruleId,
        title: input.title,
        resultId: result.id,
        revision,
        assessmentRuleCount: output.assessmentRules.length,
        replayed: false,
      });
    }
    if (batchId)
      await tx.preparationRuleBatch.update({
        where: { id: batchId },
        data: {
          items: imported
            .filter((entry) => !entry.replayed)
            .map((entry) => ({
              ruleId: entry.ruleId,
              resultId: entry.resultId,
              skipped: false,
            })),
        },
      });
    // Keep an idempotent receipt even for exclusion-only or replay-only
    // imports. Never dispatch a model; exclusion results are the reviewed,
    // zero-assessment-rule output, exactly as a Preparation run stores it.
    if (hydratedExclusions.length) {
      const exclusions = excludedItems.map((item, index) => {
        const input = hydratedExclusions[index];
        return {
          ...item,
          // The resolved catalog row id, whichever reference the document used.
          ruleId: input.ruleId,
          scopeAuthorizationKey: exclusionScopeKeys[index],
          // Only a self-attested exclusion lacks an approved authority; the marker keeps ordinary receipts unchanged.
          ...(exclusionScopeKeys[index] === null && { selfAttested: true }),
          legalRuleId: input.legalRuleId,
          inputFingerprint: preparationInputFingerprint(input),
          indexId: input.indexId,
          indexContentDigest: input.indexContentHash,
          citations: input.citations.map(
            ({ chunkId, documentId, locator, contentSha256 }) => ({
              chunkId,
              documentId,
              locator,
              contentSha256,
            }),
          ),
        };
      });
      const receipt = {
        catalogVersionId: catalog.id,
        catalogRevision: catalog.revision,
        legalSourceVersionId: catalog.legalSourceVersionId,
        exclusions,
        // The Admin's own confirmation and reason are part of the receipt, so they are part of its digest.
        ...(selfAttestation &&
          exclusionScopeKeys.includes(null) && {
            selfAttested: true,
            selfAttestationReason: selfAttestation.reason,
          }),
        imported: imported.map(({ ruleId, resultId, revision }) => ({
          ruleId,
          resultId,
          revision,
        })),
      };
      const receiptDigest = sha256Hex(canonicalJson(receipt));
      await this.catalogs.record(
        tx,
        EVENTS.IMPORT_EXCLUSIONS_RECORDED,
        catalog.id,
        actor,
        cid,
        { ...receipt, receiptDigest },
        `${EVENTS.IMPORT_EXCLUSIONS_RECORDED}:${actor}:${receiptDigest}`,
      );
    }
    return {
      catalogVersionId: catalog.id,
      catalogRevision: catalog.revision,
      legalSourceVersionId: catalog.legalSourceVersionId,
      dryRun: false,
      imported,
      excludedItems,
      unmatched,
    };
  }
}

/**
 * Business purpose: Extract hierarchical Điều / Khoản / Điểm text from hydrated citation metadata for dry-run preview.
 *
 * Business rules:
 * - Preserves article, clause, and point levels without inventing missing hierarchy fields.
 * - Falls back to citation content at the deepest matching level when heading metadata is absent.
 *
 * Execution flow:
 * 1. Inspect the primary hydrated citation's hierarchy metadata and locator.
 * 2. Resolve article, clause, and point strings and return non-empty levels.
 *
 * Failure cases:
 * - Missing citations or empty text yields undefined without throwing.
 *
 * Side effects:
 * - Pure projection without database or I/O side effects.
 */
function buildSourceHierarchy(
  citations: ReadonlyArray<{
    locator: string;
    content?: string;
    hierarchy?: unknown;
  }>,
): { article?: string; clause?: string; point?: string } | undefined {
  const first = citations[0];
  if (!first) return undefined;
  const hierarchy = (first.hierarchy ?? {}) as Record<string, unknown>;
  const content = first.content?.trim() ?? "";
  const articleHeading =
    typeof hierarchy.articleHeading === "string"
      ? hierarchy.articleHeading.trim()
      : "";
  const articleLeadIn =
    typeof hierarchy.articleLeadIn === "string"
      ? hierarchy.articleLeadIn.trim()
      : "";
  const clauseHeading =
    typeof hierarchy.clauseHeading === "string"
      ? hierarchy.clauseHeading.trim()
      : "";
  const clauseLeadIn =
    typeof hierarchy.clauseLeadIn === "string"
      ? hierarchy.clauseLeadIn.trim()
      : "";
  const hasPoint =
    typeof hierarchy.pointLabel === "string" || first.locator.includes("::pt-");
  const hasClause =
    !hasPoint &&
    (typeof hierarchy.clauseNumber === "string" ||
      Boolean(clauseHeading) ||
      first.locator.includes("::cl-"));

  const article =
    articleLeadIn && articleHeading && !articleHeading.includes(articleLeadIn)
      ? `${articleHeading} ${articleLeadIn}`
      : articleHeading || articleLeadIn;
  const clause = hasClause ? content : (clauseHeading || clauseLeadIn).trim();
  const point = hasPoint ? content : "";
  const resolvedArticle =
    !hasClause && !hasPoint && content ? content : article;

  if (!resolvedArticle && !clause && !point) return undefined;
  return {
    ...(resolvedArticle ? { article: resolvedArticle } : {}),
    ...(clause ? { clause } : {}),
    ...(point ? { point } : {}),
  };
}
