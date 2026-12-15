import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  LEGAL_DEPENDENCY_COMPLETENESS as C,
  LEGAL_DEPENDENCY_INCOMPLETE_REASONS as R,
  type LegalDependencyManifest,
  type LegalDependencyProvisionRef,
} from "@lcsp/contracts/assessment-domain";
import {
  LEGAL_CLAIM_ACCOUNTING_ROLES as ROLE,
  legalSemanticGraphSchema,
  type LegalSemanticGraph,
} from "@lcsp/contracts/compliance-rule-set";
import {
  LEGAL_EFFECTIVE_PROVISION_BLOCKING_ISSUES,
  LEGAL_EFFECTIVE_PROVISION_ISSUES as ISSUE,
  LEGAL_REFERENCE_RESOLUTION_STATES,
  LEGAL_RELATION_KINDS,
  LEGAL_RELATION_REVIEW_STATES,
} from "@lcsp/contracts/legal-source";
import { legalTextFingerprints } from "../../../legal-rule-catalog/application/services/portable-import-resolution.js";
import { citedNodeScope } from "../../../legal-source/application/services/cited-node-scope.js";
import { LegalEffectiveProvisionService } from "../../../legal-source/application/services/legal-effective-provision.service.js";
import {
  computeLegalDependencyDigest,
  digestLegalDependency,
  EFFECT_POLICY_REVISION,
} from "../../domain/legal-dependency-manifest.js";
import { semanticClosure } from "../../domain/source-completeness.js";
import {
  readSemanticGraph,
  semanticGraphInclude,
} from "../../infrastructure/persistence/semantic-graph.persistence.js";

// Only the pinned rule-to-requirement link supplies citations. Preparation and current catalog state are irrelevant.
const requirementSelect = {
  applicabilityConditions: true,
  applicabilityLogic: true,
  exceptions: true,
  qualifiers: true,
  claimBindings: { select: { claimId: true, role: true } },
  // Selected-result publication can store authored context without a graph to resolve that dependency transitively.
  outgoingRelations: { take: 1, select: { relationId: true } },
  provenance: {
    select: {
      chunkId: true,
      documentId: true,
      locator: true,
      contentSha256: true,
      legalEffectStatus: true,
      chunk: { select: { content: true, legalEffectStatus: true } },
    },
  },
} satisfies Prisma.LegalRequirementSelect;

type Requirement = Prisma.LegalRequirementGetPayload<{
  select: typeof requirementSelect;
}>;
type ManifestContent = Omit<LegalDependencyManifest, "dependencyDigest">;
type EvaluatedLaw = Awaited<
  ReturnType<LegalEffectiveProvisionService["resolveWithRelations"]>
>;

// Stable fingerprints for raw reference edges use business paths and evidence instead of graph reference ids.
const referenceSelect = {
  text: true,
  fromNode: { select: { documentId: true, structuralPath: true } },
  toNode: { select: { documentId: true, structuralPath: true } },
  fromNodeId: true,
  toNodeId: true,
} satisfies Prisma.LegalDocumentReferenceSelect;
type Reference = Prisma.LegalDocumentReferenceGetPayload<{
  select: typeof referenceSelect;
}>;

// Semantic source node ids are stable across materializations, but only source paths and content enter the manifest.
const semanticNodeSelect = {
  nodeId: true,
  parentNodeId: true,
  documentId: true,
  structuralPath: true,
  contentFingerprint: true,
  legalEffectStatus: true,
} satisfies Prisma.LegalDocumentNodeSelect;
type SemanticNode = Prisma.LegalDocumentNodeGetPayload<{
  select: typeof semanticNodeSelect;
}>;

interface Projection {
  scopes: Awaited<ReturnType<typeof citedNodeScope>>;
  effects: EvaluatedLaw;
  references: Reference[];
  semantic: LegalSemanticGraph | null;
  semanticNodes: Map<string, SemanticNode>;
  invalidSemanticGraph: boolean;
}

/**
 * Business purpose: Fingerprint the legal text used by a dependency while keeping the persisted audit record compact.
 * Business rules:
 * - Layout is ignored using the published carry-forward fingerprint rules; removed text is an empty marker.
 * Execution flow:
 * 1. Fingerprint each effective fragment.
 * 2. Canonicalize the aggregate and hash it.
 * Failure cases:
 * - Removed fragments stay distinct from present fragments containing empty text.
 * Side effects:
 * - Pure; no legal text is persisted.
 */
function effectiveWordingDigest(contents: readonly (string | null)[]): string {
  return digestLegalDependency(
    contents
      .map((content) =>
        content === null
          ? ""
          : digestLegalDependency([...legalTextFingerprints(content)].sort()),
      )
      .sort(),
  );
}

/**
 * Business purpose: Carry forward the definitions, exceptions and semantic context that justify the pinned rule.
 * Business rules:
 * - Selected-result rule sets can have no semantic graph; a published graph with unreadable claimed dependencies is incomplete.
 * Execution flow:
 * 1. Find operative anchors in the requirement bindings.
 * 2. Run the shared semantic closure.
 * 3. Resolve the closure's sources and fingerprint its claims and links.
 * Failure cases:
 * - A broken closure, missing source node, or invalid graph prohibits reuse through the incompleteness reason.
 * Side effects:
 * - Pure; records scope, claim ids and source fingerprints in the manifest under construction.
 */
function addSemanticDependencies(
  manifest: ManifestContent,
  requirements: Requirement[],
  projection: Projection,
  scope: Set<string>,
  wording: ReadonlyMap<string, string | null>,
): void {
  if (projection.invalidSemanticGraph) {
    manifest.incompleteReasons.push(R.SEMANTIC_CLOSURE_UNAVAILABLE);
    return;
  }
  const graph = projection.semantic;
  if (!graph) {
    if (
      requirements.some(({ outgoingRelations }) => outgoingRelations.length > 0)
    ) {
      manifest.incompleteReasons.push(R.SEMANTIC_CLOSURE_UNAVAILABLE);
    }
    return;
  }
  const claims = new Map(graph.claims.map((claim) => [claim.claimId, claim]));
  const closures: Array<ReturnType<typeof semanticClosure>> = [];
  const anchors = new Set(
    requirements.flatMap(({ claimBindings }) =>
      claimBindings
        .filter((binding) => binding.role === ROLE.OPERATIVE_PROPOSITION)
        .map(({ claimId }) => claimId),
    ),
  );
  if (anchors.size === 0)
    manifest.incompleteReasons.push(R.SEMANTIC_CLOSURE_UNAVAILABLE);
  try {
    for (const anchor of anchors) closures.push(semanticClosure(graph, anchor));
  } catch {
    manifest.incompleteReasons.push(R.SEMANTIC_CLOSURE_UNAVAILABLE);
  }
  const content = new Set<string>();
  const included = new Set<string>();
  for (const closure of closures) {
    // Incorporated operative claims are semantic dependencies even though they have their own anchor.
    const roles = [
      ...closure.claims,
      ...closure.referenceDependencies.map((dependency) => ({
        claimId: dependency.toClaimId,
        role: ROLE.CONTEXT,
      })),
    ];
    for (const { claimId, role } of roles) {
      const claim = claims.get(claimId)!;
      const sourceRefs: LegalDependencyProvisionRef[] = [];
      for (const nodeId of claim.sourceNodeIds) {
        const node = projection.semanticNodes.get(nodeId);
        if (!node) {
          manifest.incompleteReasons.push(R.SEMANTIC_CLOSURE_UNAVAILABLE);
          continue;
        }
        const ancestry = new Set<string>();
        let current: SemanticNode | undefined = node;
        while (current && !ancestry.has(current.nodeId)) {
          ancestry.add(current.nodeId);
          scope.add(current.nodeId);
          current = projection.semanticNodes.get(current.parentNodeId ?? "");
        }
        const resolved = wording.get(nodeId);
        sourceRefs.push({
          documentId: node.documentId,
          locator: node.structuralPath,
          contentSha256: node.contentFingerprint,
          legalEffectStatus: node.legalEffectStatus,
          ...(resolved !== undefined
            ? { effectiveContentDigest: effectiveWordingDigest([resolved]) }
            : {}),
        });
      }
      if (role === ROLE.DEFINITION) manifest.definitions.push(...sourceRefs);
      if (role === ROLE.EXCEPTION) {
        manifest.exceptions.push(...sourceRefs);
        manifest.exceptionTextDigests.push(
          digestLegalDependency(claim.statement),
        );
      }
      included.add(claimId);
      // Normative statement and frame capture meaning; claim membership and graph row ids do not enter the digest.
      content.add(
        digestLegalDependency({
          role,
          claimType: claim.claimType,
          statement: claim.statement,
          semanticFrame: claim.semanticFrame ?? null,
          sources: sourceRefs.map(digestLegalDependency).sort(),
        }),
      );
    }
  }
  const claimEdges = graph.relations
    .filter(
      ({ fromClaimId, toClaimId }) =>
        included.has(fromClaimId) && included.has(toClaimId),
    )
    .map(({ kind, fromClaimId, toClaimId }) =>
      digestLegalDependency({
        kind,
        from: claims.get(fromClaimId)?.statement,
        to: claims.get(toClaimId)?.statement,
      }),
    )
    .sort();
  manifest.semanticClaimIds = [...included].sort();
  manifest.semanticClosureDigest = digestLegalDependency({
    claims: [...content].sort(),
    claimEdges,
  });
}

/**
 * Business purpose: Capture scope-changing incoming law and the reference graph that binds a cited provision to it.
 * Business rules:
 * - A rejected relation remains visible. An unreviewed amendment to a cited provision or instrument blocks reuse even when no safe textual operation could be extracted.
 * Execution flow:
 * 1. Select relations by node/ancestor or document target.
 * 2. Record portable reference evidence.
 * 3. Associate wording provenance and scoped resolver issues.
 * Failure cases:
 * - A blocking issue sets the manifest to unresolved without guessing at effective wording.
 * Side effects:
 * - Updates only the manifest being assembled in memory.
 */
function addRelationDependencies(
  manifest: ManifestContent,
  projection: Projection,
  scope: ReadonlySet<string>,
  documents: ReadonlySet<string>,
): void {
  const byId = new Map(
    projection.effects.relations.map((relation) => [relation.id, relation]),
  );
  const affecting = projection.effects.relations.filter((relation) =>
    relation.toNodeId
      ? scope.has(relation.toNodeId)
      : relation.toDocumentId !== null && documents.has(relation.toDocumentId),
  );
  const issues = new Map(
    projection.effects.resolution.issues
      .filter(({ targetNodeId }) => scope.has(targetNodeId))
      .map(({ relationId, issue }) => [
        byId.get(relationId)?.matchKey ?? relationId,
        issue,
      ]),
  );
  for (const relation of affecting) {
    if (
      !relation.toNodeId &&
      relation.kind === LEGAL_RELATION_KINDS.AMENDS &&
      relation.reviewState === LEGAL_RELATION_REVIEW_STATES.SUGGESTED
    )
      issues.set(relation.matchKey, ISSUE.NOT_CONFIRMED);
    manifest.incomingRelations.push({
      matchKey: relation.matchKey,
      kind: relation.kind,
      reviewState: relation.reviewState,
      fromDocumentId: relation.fromDocumentId,
      evidenceSha256: digestLegalDependency(relation.evidenceText),
    });
  }
  for (const reference of projection.references) {
    if (!reference.toNode || !reference.toNodeId) continue;
    const incoming =
      scope.has(reference.toNodeId) &&
      reference.fromNode.documentId !== reference.toNode.documentId;
    if (!incoming && !scope.has(reference.fromNodeId)) continue;
    manifest.incomingRelations.push({
      matchKey: digestLegalDependency({
        from: reference.fromNode,
        to: reference.toNode,
        text: reference.text,
      }),
      kind: LEGAL_RELATION_KINDS.CITES,
      reviewState: LEGAL_REFERENCE_RESOLUTION_STATES.RESOLVED,
      fromDocumentId: reference.fromNode.documentId,
      evidenceSha256: digestLegalDependency(reference.text),
    });
  }
  const applied = projection.effects.resolution.provisions
    .filter(({ nodeId }) => scope.has(nodeId))
    .flatMap(({ provenance }) =>
      provenance.map(
        ({ relationId }) => byId.get(relationId)?.matchKey ?? relationId,
      ),
    );
  manifest.effectDependencies = [...new Set([...applied, ...issues.keys()])]
    .sort()
    .map((relationId) => ({
      relationId,
      issue: issues.get(relationId) ?? null,
    }));
  manifest.incomingRelations.sort((a, b) =>
    a.matchKey.localeCompare(b.matchKey),
  );
  manifest.incomingRelationsDigest = digestLegalDependency(
    [...new Set(manifest.incomingRelations.map(digestLegalDependency))].sort(),
  );
  if (
    [...issues.values()].some((issue) =>
      LEGAL_EFFECTIVE_PROVISION_BLOCKING_ISSUES.has(issue),
    )
  )
    manifest.completeness = C.UNRESOLVED;
}

/**
 * Business purpose: Assemble the evidence for one assessment rule's legal equivalence eligibility.
 * Business rules:
 * - Citations start with published provenance and use only evaluation-time legal effects. A missing law source or ambiguous mapping is incomplete.
 * Execution flow:
 * 1. Capture rule and applicability content.
 * 2. Fingerprint the cited wording and semantic dependencies.
 * 3. Record issues and compute the portable digest.
 * Failure cases:
 * - Known unresolved effects require review. Missing inputs prevent reusable completeness.
 * Side effects:
 * - Pure assembly of an immutable audit snapshot; no data is written.
 */
function buildManifest(input: {
  assessmentRuleId: string;
  contentDigest: string;
  evaluatedAt: Date;
  requirements: Requirement[];
  projection: Projection | null;
}): LegalDependencyManifest {
  const {
    assessmentRuleId,
    contentDigest,
    evaluatedAt,
    requirements,
    projection,
  } = input;
  const empty = digestLegalDependency([]);
  const manifest: ManifestContent = {
    assessmentRuleId,
    primaryProvisions: [],
    definitions: [],
    exceptions: [],
    exceptionTextDigests: [],
    applicabilityConditions: [],
    semanticClaimIds: [],
    effectDependencies: [],
    incomingRelations: [],
    effectiveDate: evaluatedAt.toISOString().slice(0, 10),
    effectPolicyRevision: EFFECT_POLICY_REVISION,
    semanticClosureDigest: empty,
    effectiveContentDigest: empty,
    incomingRelationsDigest: empty,
    ruleContentDigest: contentDigest,
    completeness: C.COMPLETE,
    incompleteReasons: [],
  };
  if (!projection) manifest.incompleteReasons.push(R.NO_DOCUMENT_GRAPH);
  if (!contentDigest) manifest.incompleteReasons.push(R.RULE_CONTENT_MISSING);
  const scope = new Set<string>();
  const documents = new Set<string>();
  const wording = new Map(
    projection?.effects.resolution.provisions.map(
      ({ nodeId, effectiveContent }) => [nodeId, effectiveContent],
    ),
  );
  const projectedStatus = new Map(
    projection?.effects.effectPlan.writes.map(({ chunkId, status }) => [
      chunkId,
      status,
    ]),
  );
  for (const requirement of requirements) {
    // Text conditions form an unordered set, while authored applicability logic retains its expression structure.
    const conditions = requirement.applicabilityConditions;
    if (Array.isArray(conditions))
      manifest.applicabilityConditions.push(
        ...conditions.map(digestLegalDependency),
      );
    if (requirement.applicabilityLogic !== null)
      manifest.applicabilityConditions.push(
        digestLegalDependency(requirement.applicabilityLogic),
      );
    for (const values of [requirement.exceptions, requirement.qualifiers]) {
      if (Array.isArray(values))
        manifest.exceptionTextDigests.push(
          ...values.map(digestLegalDependency),
        );
    }
    if (requirement.provenance.length === 0)
      manifest.incompleteReasons.push(R.PROVENANCE_MISSING);
    for (const provision of requirement.provenance) {
      const {
        chunkId,
        documentId,
        locator,
        contentSha256,
        legalEffectStatus,
        chunk,
      } = provision;
      const nodes = projection?.scopes.get(chunkId);
      if (projection && !nodes)
        manifest.incompleteReasons.push(R.PROVISION_MAPPING_MISSING);
      for (const nodeId of nodes?.scopeNodeIds ?? []) scope.add(nodeId);
      documents.add(documentId);
      const changed = [...(nodes?.nodeIds ?? [])].flatMap((id) => {
        const content = wording.get(id);
        return content === undefined ? [] : [content];
      });
      // An effective parent can alter the cited child even when the child's own graph node was not rewritten.
      const changedAncestors = [...(nodes?.scopeNodeIds ?? [])].flatMap(
        (id) => {
          const content = wording.get(id);
          return nodes?.nodeIds.has(id) || content === undefined
            ? []
            : [content];
        },
      );
      manifest.primaryProvisions.push({
        documentId,
        locator,
        contentSha256,
        legalEffectStatus:
          projectedStatus.get(chunkId) ??
          chunk.legalEffectStatus ??
          legalEffectStatus,
        effectiveContentDigest: effectiveWordingDigest([
          ...(changed.length ? changed : [chunk.content]),
          ...changedAncestors,
        ]),
      });
    }
  }
  if (manifest.primaryProvisions.length === 0)
    manifest.incompleteReasons.push(R.PROVENANCE_MISSING);
  // Pin the resolved content of each locator, including removals, without conflating the same text at different locators.
  manifest.effectiveContentDigest = digestLegalDependency(
    [
      ...new Set(
        manifest.primaryProvisions.map((provision) =>
          digestLegalDependency([
            provision.documentId,
            provision.locator,
            provision.effectiveContentDigest,
          ]),
        ),
      ),
    ].sort(),
  );
  if (projection) {
    addSemanticDependencies(manifest, requirements, projection, scope, wording);
    for (const ref of [...manifest.definitions, ...manifest.exceptions])
      documents.add(ref.documentId);
    addRelationDependencies(manifest, projection, scope, documents);
  }
  manifest.incompleteReasons = [...new Set(manifest.incompleteReasons)].sort();
  if (
    manifest.completeness !== C.UNRESOLVED &&
    manifest.incompleteReasons.length > 0
  )
    manifest.completeness = C.INCOMPLETE;
  return {
    ...manifest,
    dependencyDigest: computeLegalDependencyDigest(manifest),
  };
}

@Injectable()
export class LegalDependencyManifestService {
  constructor(private readonly effective: LegalEffectiveProvisionService) {}

  /**
   * Business purpose: Take a portable snapshot of what the pinned Legal Source Version means for the selected rules on the evaluation date.
   * Business rules:
   * - The published rule set authorizes legal source and provenance; affected relation reviews come from the same source, never a newer legal version.
   * Execution flow:
   * 1. Load the rule set, exact rule requirements, and latest source materialization.
   * 2. Resolve the legal wording, graph ancestry and references.
   * 3. Assemble per-rule manifests.
   * Failure cases:
   * - A missing document graph leaves the manifest incomplete and prevents reuse.
   * - A database error reaches the caller so guarded reassessments reject an unverifiable projection.
   * Side effects:
   * - Read-only; callers in a transaction can hold a shared source-row lock against concurrent legal reviews.
   */
  async build(
    db: Prisma.TransactionClient,
    input: {
      ruleSetVersionId: string;
      evaluatedAt: Date;
      ruleIds?: string[];
      lockLegalProjection?: boolean;
    },
  ): Promise<Map<string, LegalDependencyManifest>> {
    const { legalSourceVersionId } =
      await db.complianceRuleSetVersion.findUniqueOrThrow({
        where: { id: input.ruleSetVersionId },
        select: { legalSourceVersionId: true },
      });
    // Review writes take an exclusive lock on this version. Hold a shared lock until guarded callers commit.
    if (input.lockLegalProjection)
      await db.$queryRaw(Prisma.sql`
      SELECT 1 FROM "LegalSourceVersion" WHERE id = ${legalSourceVersionId} FOR SHARE
    `);
    const [rules, materialization, semanticRow] = await Promise.all([
      db.assessmentRule.findMany({
        where: {
          ruleSetVersionId: input.ruleSetVersionId,
          ...(input.ruleIds ? { assessmentRuleId: { in: input.ruleIds } } : {}),
        },
        select: {
          assessmentRuleId: true,
          contentDigest: true,
          legalRequirementLinks: {
            select: { legalRequirement: { select: requirementSelect } },
          },
        },
      }),
      db.legalDocumentMaterialization.findFirst({
        where: { legalSourceVersionId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true },
      }),
      db.legalSemanticGraph.findUnique({
        where: { ruleSetVersionId: input.ruleSetVersionId },
        include: semanticGraphInclude,
      }),
    ]);
    let projection: Projection | null = null;
    if (materialization && rules.length > 0) {
      const materializationId = materialization.id;
      const chunkIds = [
        ...new Set(
          rules.flatMap(({ legalRequirementLinks }) =>
            legalRequirementLinks.flatMap(({ legalRequirement }) =>
              legalRequirement.provenance.map(({ chunkId }) => chunkId),
            ),
          ),
        ),
      ];
      const semantic = semanticRow
        ? legalSemanticGraphSchema.safeParse(readSemanticGraph(semanticRow))
        : null;
      const [effects, scopes, semanticNodes] = await Promise.all([
        this.effective.resolveWithRelations(db, {
          legalSourceVersionId,
          materializationId,
          evaluatedAt: input.evaluatedAt,
        }),
        citedNodeScope(db, materializationId, chunkIds),
        semantic?.success
          ? db.legalDocumentNode.findMany({
              where: { materializationId },
              select: semanticNodeSelect,
            })
          : Promise.resolve<SemanticNode[]>([]),
      ]);
      const scopedNodes = [
        ...new Set(
          [...scopes.values()]
            .flatMap(({ scopeNodeIds }) => [...scopeNodeIds])
            .concat(semanticNodes.map(({ nodeId }) => nodeId)),
        ),
      ];
      const references = await db.legalDocumentReference.findMany({
        where: {
          materializationId,
          resolutionState: LEGAL_REFERENCE_RESOLUTION_STATES.RESOLVED,
          OR: [
            { toNodeId: { in: scopedNodes } },
            { fromNodeId: { in: scopedNodes } },
          ],
        },
        select: referenceSelect,
      });
      projection = {
        effects,
        scopes,
        references,
        semantic: semantic?.data ?? null,
        semanticNodes: new Map(
          semanticNodes.map((node) => [node.nodeId, node] as const),
        ),
        invalidSemanticGraph: semantic?.success === false,
      };
    }
    return new Map(
      rules.map(
        ({ assessmentRuleId, contentDigest, legalRequirementLinks }) => [
          assessmentRuleId,
          buildManifest({
            assessmentRuleId,
            contentDigest,
            evaluatedAt: input.evaluatedAt,
            projection,
            requirements: legalRequirementLinks.map(
              ({ legalRequirement }) => legalRequirement,
            ),
          }),
        ],
      ),
    );
  }
}
