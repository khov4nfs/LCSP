"use client";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiRequestError } from "@/lib/api/api-request";
import { useLegalLibraryVersionsQuery } from "@/lib/api/legal-library-version-queries";
import {
  useLegalRuleCatalogs,
  useLegalRuleCommand,
} from "@/lib/api/legal-rule-catalog-queries";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  LEGAL_RULE_CATALOG_ERRORS,
  legalRuleCatalogSchema,
  legalRuleSavedSchema,
  type LegalRuleListItem,
} from "@lcsp/contracts/legal-rule-catalog";
import { useEffect, useMemo } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import {
  legalRuleCatalogFormSchema,
  legalRuleFormSchema,
  parseCatalogCitations,
} from "../../schemas/legal-rule-catalog-form.schema";
import type {
  CatalogFormValues,
  RuleFormValues,
} from "../../types/legal-rule-catalog.types";
import { legalLibraryCatalogSourceOptions } from "../../utils/legal-library-version-overview";
import { suggestCatalogVersionName } from "../../utils/legal-rule-catalog-name";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { LegalRuleCatalogField } from "./legal-rule-catalog-field";

/**
 * Business purpose: Create an explicit catalog as the first step of the integrated Preparation workflow.
 * Business rules:
 * - Admin names a catalog and pins the source version. The API populates the rules from that version.
 * - The name is pre-filled with the next free sequential name ("Danh mục 1", "Danh mục 2", ...) until the Admin types their own.
 * Execution flow:
 * 1. Validate the form
 * 2. Submit the chosen source and catalog name together.
 * 3. Select the catalog after the API confirms initialization.
 * Failure cases:
 * - Validation and API failures remain visible and keep form input.
 * Side effects:
 * - Creates a populated catalog through one API mutation. Does not start preparation.
 */
export function LegalRuleCatalogCreateForm({
  sourceId,
  sourceVersionName,
  onCreated,
}: {
  sourceId: string;
  sourceVersionName?: string;
  onCreated: (id: string) => void;
}) {
  const versionsQuery = useLegalLibraryVersionsQuery();
  const availableSources = useMemo(() => {
    if (sourceVersionName !== undefined) {
      return [
        {
          versionId: sourceId,
          displayName: sourceVersionName,
          versionName: sourceVersionName,
        },
      ];
    }
    return versionsQuery.data
      ? legalLibraryCatalogSourceOptions(versionsQuery.data)
      : [];
  }, [versionsQuery.data, sourceId, sourceVersionName]);

  const form = useForm<CatalogFormValues>({
    resolver: zodResolver(legalRuleCatalogFormSchema),
    defaultValues: { version: "", legalSourceVersionId: sourceId },
  });

  useEffect(() => {
    if (availableSources.length > 0) {
      const current = form.getValues("legalSourceVersionId");
      const match =
        availableSources.find((s) => s.versionId === current) ??
        availableSources.find((s) => s.versionId === sourceId) ??
        availableSources[0];

      if (match && current !== match.versionId) {
        form.setValue("legalSourceVersionId", match.versionId, {
          shouldValidate: true,
        });
      }
    }
  }, [availableSources, sourceId, form]);

  // Pre-fill the next free sequential name once the existing names are known; never overwrite a name the Admin typed.
  const existingCatalogs = useLegalRuleCatalogs();
  const suggestedName = existingCatalogs.isSuccess
    ? suggestCatalogVersionName(
        t("catalogNamePrefix"),
        existingCatalogs.data.map((catalog) => catalog.version),
      )
    : null;
  const versionTyped = Boolean(form.formState.dirtyFields.version);
  useEffect(() => {
    if (suggestedName && !versionTyped) {
      form.setValue("version", suggestedName, { shouldValidate: true });
    }
  }, [suggestedName, versionTyped, form]);

  const selectedLegalSourceVersionId = useWatch({
    control: form.control,
    name: "legalSourceVersionId",
  });
  const save = useLegalRuleCommand("", legalRuleCatalogSchema);
  // Valid source selection and distinct errors let the Admin correct the source or name without losing form input.
  const selectedSource = availableSources.find(
    (source) => source.versionId === selectedLegalSourceVersionId,
  );
  const problemCode =
    save.error instanceof ApiRequestError ? save.error.problemCode : null;
  const saveErrorKey =
    problemCode === LEGAL_RULE_CATALOG_ERRORS.VERSION_EXISTS
      ? "versionExists"
      : problemCode === LEGAL_RULE_CATALOG_ERRORS.INELIGIBLE
        ? "catalogSourceIneligible"
        : problemCode === LEGAL_RULE_CATALOG_ERRORS.TOO_LARGE
          ? "catalogSourceTooLarge"
          : "error";
  return (
    <FormProvider {...form}>
      <form
        className="grid gap-4 pt-1"
        onSubmit={form.handleSubmit(async (input) => {
          const result = await save
            .mutateAsync(
              sourceVersionName !== undefined
                ? { ...input, legalSourceVersionId: sourceId }
                : input,
            )
            .catch(() => null);
          if (result) onCreated(result.id);
        })}
      >
        <div className="space-y-2">
          <Label>{t("sourceSelectLabel")}</Label>
          <Select
            value={selectedLegalSourceVersionId}
            disabled={sourceVersionName !== undefined}
            onValueChange={(val) => {
              if (!val) return;
              form.setValue("legalSourceVersionId", val, {
                shouldValidate: true,
              });
            }}
          >
            <SelectTrigger aria-label={t("sourceSelectLabel")}>
              <SelectValue placeholder={t("chooseSource")}>
                {selectedSource?.displayName ?? t("chooseSource")}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {availableSources.map((s) => (
                <SelectItem key={s.versionId} value={s.versionId}>
                  {s.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {/* The suggested sequential name can be edited before creating the catalog. */}
        <LegalRuleCatalogField name="version" label="version" />
        {save.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{t(saveErrorKey)}</AlertDescription>
          </Alert>
        ) : null}
        <Button disabled={save.isPending || !selectedSource} type="submit">
          {save.isPending ? t("loading") : t("create")}
          {save.isPending ? (
            <Spinner data-icon="inline-end" aria-hidden="true" />
          ) : null}
        </Button>
      </form>
    </FormProvider>
  );
}

/**
 * Business purpose: Add or update the selected catalog's explicitly authored canonical rule.
 * Business rules:
 * - Rule identity is stable during edits; source validation and optimistic catalog revision checks belong to the API.
 * Execution flow:
 * 1. Validate fields and locator pairs
 * 2. Submit the current revision
 * 3. Close on acknowledgement.
 * Failure cases:
 * - Invalid/stale references and API failures retain the editor with a visible error.
 * Side effects:
 * - One explicit rule save and catalog-cache refresh; no preparation is triggered.
 */
export function LegalRuleCatalogRuleForm({
  catalogId,
  revision,
  rule,
  onSaved,
}: {
  catalogId: string;
  revision: number;
  rule: LegalRuleListItem | null;
  onSaved: () => void;
}) {
  const form = useForm<RuleFormValues>({
    resolver: zodResolver(legalRuleFormSchema),
    defaultValues: {
      legalRuleId: rule?.legalRuleId ?? "",
      title: rule?.title ?? "",
      description: rule?.description ?? "",
      citations:
        rule?.citationLocatorRefs
          .map((ref) => `${ref.documentId}|${ref.locator}`)
          .join("\n") ?? "",
    },
  });
  const save = useLegalRuleCommand(`/${catalogId}/rules`, legalRuleSavedSchema);
  return (
    <FormProvider {...form}>
      <form
        className="grid gap-4"
        onSubmit={form.handleSubmit(async ({ citations, ...input }) => {
          const result = await save
            .mutateAsync({
              ...input,
              citationLocatorRefs: parseCatalogCitations(citations),
              expectedRevision: revision,
            })
            .catch(() => null);
          if (result) onSaved();
        })}
      >
        <LegalRuleCatalogField
          name="legalRuleId"
          label="ruleId"
          readOnly={!!rule}
        />
        <LegalRuleCatalogField name="title" label="ruleTitle" />
        <LegalRuleCatalogField
          name="description"
          label="ruleDescription"
          multiline
        />
        <LegalRuleCatalogField name="citations" label="citations" multiline />
        <p className="text-sm text-muted-foreground">{t("citationHelp")}</p>
        {save.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{t("error")}</AlertDescription>
          </Alert>
        ) : null}
        <Button disabled={save.isPending} type="submit">
          {save.isPending ? t("loading") : t("save")}
          {save.isPending ? (
            <Spinner data-icon="inline-end" aria-hidden="true" />
          ) : null}
        </Button>
      </form>
    </FormProvider>
  );
}
