import { Injectable } from "@nestjs/common";

import type {
  CodeImpactExpander,
  GraphImpactResult,
} from "../../domain/code-impact.js";

/**
 * Stage A expander: no dependency graph exists yet, so behavioural changes cannot be scoped to rules (D3 Stage A
 * column). Stage B replaces this binding with a Graphify-backed expander.
 */
@Injectable()
export class NullCodeImpactExpander implements CodeImpactExpander {
  /**
   * Business purpose: Declare that no dependency graph is available for any changed repository, so every behavioural
   * change impacts every rule instead of being narrowed by guesswork.
   * Business rules:
   * - Every requested repository maps to null (no graph); null can only widen impact, never narrow it.
   * Execution flow:
   * 1. Map each repository key to null.
   * Failure cases:
   * - None: every repository simply has no graph.
   * Side effects:
   * - None: no provider, database or graph access.
   */
  expand(
    input: Parameters<CodeImpactExpander["expand"]>[0],
  ): Promise<Map<string, GraphImpactResult | null>> {
    return Promise.resolve(
      new Map(
        input.repositories.map((repository) => [
          repository.repositoryKey,
          null,
        ]),
      ),
    );
  }
}
