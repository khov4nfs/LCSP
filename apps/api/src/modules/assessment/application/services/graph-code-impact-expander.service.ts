import { Injectable } from "@nestjs/common";
import { GRAPH_IMPACT_STATUSES } from "@lcsp/contracts/assessment-domain";

import type {
  CodeImpactExpander,
  GraphImpactResult,
} from "../../domain/code-impact.js";
import { CodeImpactGraphService } from "./code-impact-graph.service.js";

/**
 * Stage B expander: narrows behavioural changes with the cached Graphify impact analysis of the exact stored change
 * set, and asks the agent runtime for it (once) when it is not known yet.
 */
@Injectable()
export class GraphCodeImpactExpander implements CodeImpactExpander {
  constructor(private readonly graphs: CodeImpactGraphService) {}

  /**
   * Business purpose: Give the reassessment plan, per changed repository, the graph impact of the code change when the
   * agent runtime has already computed it, and otherwise start that computation so a later preview (the customer's or
   * the monitor's) can reuse more decisions.
   *
   * Business rules:
   * - Only complete change sets are analysed; an incomplete one gets no graph (its rules are UNKNOWN anyway).
   * - Results are owner-scoped and keyed by repository, commits and change-set digest; asking again never enqueues a
   *   second worker command.
   * - A RESOLVED or UNRESOLVED analysis is returned with its stored digest; a requested but unfinished one is returned
   *   as PENDING without files or digest, which the verdicts treat like no graph (conservative Stage A policy).
   *
   * Execution flow:
   * 1. For each repository (in order), skip incomplete change sets.
   * 2. Look the analysis up, creating and enqueueing it when absent.
   * 3. Map PENDING to an empty PENDING result and return everything else as stored.
   *
   * Failure cases:
   * - Database or outbox failures propagate and fail the preview (nothing half-written: the cache row and its command
   *   share one transaction).
   *
   * Side effects:
   * - May insert one CodeImpactAnalysis row and one outbox command per repository; no provider or network call.
   */
  async expand(
    input: Parameters<CodeImpactExpander["expand"]>[0],
  ): Promise<Map<string, GraphImpactResult | null>> {
    const graphs = new Map<string, GraphImpactResult | null>();
    for (const repository of input.repositories) {
      if (!repository.changeSet.complete) {
        graphs.set(repository.repositoryKey, null);
        continue;
      }
      const lookup = await this.graphs.requestOrGet({
        ownerId: input.ownerId,
        assessmentId: input.assessmentId,
        changeSet: repository.changeSet,
        sourcePathPrefix: repository.sourcePathPrefix,
        connectionId: repository.connectionId,
        repositoryFullName: repository.repositoryFullName,
        correlationId: input.correlationId,
      });
      graphs.set(
        repository.repositoryKey,
        lookup.graph ?? {
          status: GRAPH_IMPACT_STATUSES.PENDING,
          affectedFiles: [],
          unresolvedFiles: [],
          digest: null,
        },
      );
    }
    return graphs;
  }
}
