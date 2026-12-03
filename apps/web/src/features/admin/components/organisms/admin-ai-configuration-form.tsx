"use client";
import { useState } from "react";
import { FormProvider, useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  AI_PROTOCOLS,
  AI_AGENT_ROLES,
  type AiConfigurationWrite,
  type AiConfigurationView,
} from "@lcsp/contracts/shared";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import {
  adminAiConfigurationFormSchema,
  toAdminAiForm,
  normalizeAdminAiRoles,
} from "../../schemas/admin-ai-configuration.schema";
import { useCheckAdminAiConnection } from "@/lib/api/admin-ai-queries";
import { NEW_AI_MODEL_OPTIONS } from "../../config/admin-ai-configuration.config";
import { AdminAiField } from "../molecules/admin-ai-fields";
import type { MessageKey } from "@lcsp/i18n";
/**
 * Business purpose: Let Admin edit provider connections, models and role mappings in one versioned form.
 * Business rules:
 * - Saved keys are never populated into fields; failed saves do not discard edits.
 * Execution flow: 1. Render safe defaults. 2. Edit field arrays and roles. 3. Validate and save. 4. Clear secret inputs after success.
 * Failure cases:
 * - Validation or server failure stays visible; stale data requires explicit reload.
 * Side effects:
 * - Calls the supplied mutation and clears local secret fields after a successful save.
 */
export function AdminAiConfigurationForm({
  initial,
  onSave,
  pending,
}: {
  initial: AiConfigurationView;
  onSave: (data: AiConfigurationWrite) => Promise<AiConfigurationView>;
  pending: boolean;
}) {
  const check = useCheckAdminAiConnection();
  const form = useForm<AiConfigurationWrite>({
    // Empty optional role controls mean “inherit default”, not an invalid blank model id.
    resolver: (values, context, options) =>
      zodResolver(adminAiConfigurationFormSchema)(
        normalizeAdminAiRoles(values),
        context,
        options,
      ),
    defaultValues: toAdminAiForm(initial),
  });
  const connections = useFieldArray({
    control: form.control,
    name: "connections",
    keyName: "fieldKey",
  });
  const models = useFieldArray({
    control: form.control,
    name: "models",
    keyName: "fieldKey",
  });
  const selectedConnections = useWatch({control:form.control,name:"connections"});
  const selectedModels = useWatch({control:form.control,name:"models"});
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  /**
   * Business purpose: Save settings without keeping the submitted key in the resulting form.
   * Business rules:
   * - Only a successful server response changes the form version.
   * Execution flow: 1. Clear notices. 2. Submit validated settings. 3. Reset to safe public response.
   * Failure cases:
   * - Failed saves retain edits and show a translated error.
   * Side effects:
   * - Persists configuration via parent mutation; clears key input values after success.
   */
  async function submit(data: AiConfigurationWrite) {
    setSaved(false);
    setFailed(false);
    try {
      const view = await onSave(data);
      form.reset(toAdminAiForm(view));
      setSaved(true);
    } catch {
      setFailed(true);
    }
  }
  const t = (key: string) =>
    resolveAppMessage(`pages.admin.aiConfiguration.${key}` as MessageKey);
  return (
    <FormProvider {...form}>
      <form
        onSubmit={form.handleSubmit(submit)}
        className="space-y-6"
        data-testid="ai-configuration-form"
      >
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">{t("connections")}</h2>
          {connections.fields.map((field, index) => (
            <fieldset
              key={field.fieldKey}
              className="grid gap-3 rounded-lg border p-4 sm:grid-cols-2"
            >
              <AdminAiField name={`connections.${index}.id`} label="id" />
              <AdminAiField name={`connections.${index}.name`} label="name" />
              <label>
                {t("protocol")}
                <select
                  className="block h-10 w-full rounded-md border bg-background px-2"
                  {...form.register(`connections.${index}.protocol`)}
                >
                  {Object.values(AI_PROTOCOLS).map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </label>
              <AdminAiField
                name={`connections.${index}.baseUrl`}
                label="baseUrl"
              />
              <AdminAiField
                name={`connections.${index}.apiKey`}
                label="apiKey"
                secret
              />
              <label>
                <input
                  type="checkbox"
                  {...form.register(`connections.${index}.enabled`)}
                />{" "}
                {t("enabled")}
              </label>
              {initial.connections.find((c) => c.id === field.id)?.hasApiKey ? (
                <span className="text-sm text-muted-foreground">
                  {t("keyPresent")}
                </span>
              ) : null}
              {initial.connections.some((c) => c.id === field.id) ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={check.isPending}
                  onClick={() => check.mutate(field.id)}
                >
                  {t("check")}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                onClick={() => connections.remove(index)}
              >
                {t("remove")}
              </Button>
            </fieldset>
          ))}
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              connections.append({
                id: crypto.randomUUID(),
                name: "",
                protocol: AI_PROTOCOLS.anthropic,
                baseUrl: "",
                enabled: true,
              })
            }
          >
            {t("addConnection")}
          </Button>
        </section>
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">{t("models")}</h2>
          {models.fields.map((field, index) => (
            <fieldset
              key={field.fieldKey}
              className="grid gap-3 rounded-lg border p-4 sm:grid-cols-2"
            >
              <AdminAiField name={`models.${index}.id`} label="id" />
              <AdminAiField name={`models.${index}.name`} label="name" />
              <AdminAiField name={`models.${index}.model`} label="model" />
              <label>
                {t("connection")}
                <select
                  className="block h-10 w-full rounded-md border bg-background px-2"
                  {...form.register(`models.${index}.connectionId`)}
                >
                  <option value="">{t("choose")}</option>
                  {selectedConnections.map((c) => (
                    <option value={c.id} key={c.id}>
                      {c.name || c.id}
                    </option>
                  ))}
                </select>
              </label>
              <AdminAiField
                name={`models.${index}.contextWindowTokens`}
                label="context"
                numeric
              />
              <AdminAiField
                name={`models.${index}.maxOutputTokens`}
                label="output"
                numeric
              />
              <label>
                <input
                  type="checkbox"
                  {...form.register(`models.${index}.enabled`)}
                />{" "}
                {t("enabled")}
              </label>
              <label>
                <input
                  type="checkbox"
                  {...form.register(`models.${index}.streaming`)}
                />{" "}
                {t("streaming")}
              </label>
              <Button
                type="button"
                variant="outline"
                onClick={() => models.remove(index)}
              >
                {t("remove")}
              </Button>
            </fieldset>
          ))}
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              models.append({
                id: crypto.randomUUID(),
                name: "",
                connectionId: "",
                model: "",
                enabled: true,
                ...NEW_AI_MODEL_OPTIONS,
              })
            }
          >
            {t("addModel")}
          </Button>
        </section>
        <section className="grid gap-3 sm:grid-cols-2">
          <h2 className="text-lg font-semibold sm:col-span-2">{t("roles")}</h2>
          <p className="text-sm text-muted-foreground sm:col-span-2">
            {t("roleHint")}
          </p>
          {AI_AGENT_ROLES.map((role) => (
            <label key={role}>
              {role === "default" ? t("defaultRole") : role}
              <select
                className="block h-10 w-full rounded-md border bg-background px-2"
                {...form.register(`roles.${role}`, {
                  setValueAs: (v: string) => v || undefined,
                })}
              >
                <option value="">{t("choose")}</option>
                {selectedModels
                  .filter(
                    (m) =>
                      m.enabled &&
                      selectedConnections.some(
                        (c) => c.id === m.connectionId && c.enabled,
                      ),
                  )
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || m.model}
                    </option>
                  ))}
              </select>
            </label>
          ))}
        </section>
        {Object.keys(form.formState.errors).length ? (
          <p role="alert">{t("validation")}</p>
        ) : null}
        {failed ? <p role="alert">{t("error")}</p> : null}
        {saved ? <p role="status">{t("saved")}</p> : null}
        {check.isSuccess ? (
          <p role="status">
            {t(check.data.connected ? "checkOk" : "checkFailed")}
          </p>
        ) : check.isError ? (
          <p role="alert">{t("checkFailed")}</p>
        ) : null}
        <Button disabled={pending} type="submit">
          {t("save")}
        </Button>
      </form>
    </FormProvider>
  );
}
