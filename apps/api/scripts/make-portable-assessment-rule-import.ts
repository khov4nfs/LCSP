import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import {
  assessmentRuleImportRequestSchema,
  type AssessmentRuleImportSource,
} from "@lcsp/contracts/legal-rule-catalog";
import { normalizedLegalTextSha256 } from "../src/modules/legal-rule-catalog/application/services/portable-import-resolution.js";

// Turn an Assessment Rule Import v1 document into one that any catalog with the same legal text can import.
// Usage (from apps/api): tsx scripts/make-portable-assessment-rule-import.ts <input-package.json> <import-document.json> <output.json>
// Each entry gains the citations it was authored against (locator + normalized text fingerprint), and catalog pins are removed.

const packageSchema = z.object({
  rules: z.array(
    z.object({
      ruleId: z.string(),
      legalRuleId: z.string(),
      title: z.string(),
      citations: z.array(
        z.object({
          documentId: z.string(),
          locator: z.string(),
          content: z.string(),
        }),
      ),
    }),
  ),
});

/**
 * Business purpose: Let one authored import document prepare the same provisions in any catalog whose legal text is unchanged.
 * Business rules:
 * - Every entry keeps its legal content; it only gains the source it was authored against: the cited locators, each with a normalized text fingerprint, and the provision locator taken from the rule title.
 * - Catalog, revision and Legal Source Version pins are dropped, because they would tie the document to the export's catalog.
 * - An entry naming a rule that is not in the export package is an authoring error and stops the conversion.
 * Execution flow:
 * 1. Parse the export package and the import document with the shared contracts.
 * 2. Attach the source to every item and exclusion.
 * 3. Re-validate the result against the import contract and write it.
 * Failure cases:
 * - Unknown rule references or a document that no longer satisfies the contract exit non-zero without writing.
 * Side effects:
 * - Reads two local files and writes one; no network or database access.
 */
function run(): number {
  const [packagePath, documentPath, outputPath] = process.argv.slice(2);
  if (!packagePath || !documentPath || !outputPath) {
    console.error(
      "usage: <input-package.json> <import-document.json> <output.json>",
    );
    return 1;
  }
  const exported = packageSchema.parse(
    JSON.parse(readFileSync(packagePath, "utf8")),
  );
  const document = assessmentRuleImportRequestSchema.parse(
    JSON.parse(readFileSync(documentPath, "utf8")),
  );
  const byReference = new Map(
    exported.rules.flatMap((rule) => [
      [rule.ruleId, rule],
      [rule.legalRuleId, rule],
    ]),
  );
  const missing: string[] = [];
  const sourceOf = (reference: {
    ruleId?: string | undefined;
    legalRuleId?: string | undefined;
  }): AssessmentRuleImportSource | undefined => {
    const key = reference.legalRuleId ?? reference.ruleId ?? "";
    const rule = byReference.get(key);
    if (!rule) {
      missing.push(key);
      return undefined;
    }
    // Source-derived rule titles end with " - <provision locator>".
    // Locators may hold Vietnamese letters (pt-đ), so any non-space run is accepted.
    const provisionLocator = / - (\S+)$/u.exec(rule.title)?.[1];
    return {
      ...(provisionLocator && { provisionLocator }),
      citations: rule.citations.map((citation) => ({
        documentId: citation.documentId,
        locator: citation.locator,
        normalizedContentSha256: normalizedLegalTextSha256(citation.content),
      })),
    };
  };
  const {
    catalogVersionId: _catalog,
    expectedCatalogRevision: _revision,
    legalSourceVersionId: _source,
    ...rest
  } = document;
  const portable = assessmentRuleImportRequestSchema.parse({
    ...rest,
    items: document.items.map((item) => ({ ...item, source: sourceOf(item) })),
    excludedItems: document.excludedItems.map((item) => ({
      ...item,
      source: sourceOf(item),
    })),
  });
  if (missing.length) {
    console.error(
      JSON.stringify({ ok: false, unknownRules: missing.slice(0, 20) }),
    );
    return 1;
  }
  writeFileSync(outputPath, `${JSON.stringify(portable, null, 2)}\n`, "utf8");
  console.log(
    JSON.stringify({
      ok: true,
      items: portable.items.length,
      excludedItems: portable.excludedItems.length,
    }),
  );
  return 0;
}

process.exitCode = run();
