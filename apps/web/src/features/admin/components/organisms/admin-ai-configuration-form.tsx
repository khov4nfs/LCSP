"use client";
import { useState } from "react";
import {
  FormProvider,
  useFieldArray,
  useForm,
  useWatch,
} from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  AI_PROTOCOLS,
  AI_AGENT_ROLES,
  type AiConfigurationWrite,
  type AiConfigurationView,
} from "@lcsp/contracts/shared";
import { ActionButton } from "@/components/molecules/action-button";
import { PlusIcon, Trash2Icon, CableIcon } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { resolveAppMessage } from "@/lib/i18n";
import {
  adminAiConfigurationFormSchema,
  toAdminAiForm,
  normalizeAdminAiRoles,
} from "../../schemas/admin-ai-configuration.schema";
import { useCheckAdminAiConnection } from "@/lib/api/admin-ai-queries";
import {
  NEW_AI_MODEL_OPTIONS,
  AI_SETTINGS_TABS,
  AI_ROLE_LABEL_KEYS,
} from "../../config/admin-ai-configuration.config";
import { AdminAiSelect } from "../molecules/admin-ai-fields";
import { AdminAiConnectionFields } from "../molecules/admin-ai-connection-fields";
import { AdminAiModelFields } from "../molecules/admin-ai-model-fields";
import type { MessageKey } from "@lcsp/i18n";
import { AdminAiSaveBar } from "../molecules/admin-ai-save-bar";
import { AdminAiModelProbe } from "../molecules/admin-ai-model-probe";

/**
 * Business purpose: Let Admin edit provider connections, models and role mappings in one versioned form.
 * Business rules: Stored keys never populate inputs; switching tasks preserves unsaved values and does not save automatically.
 * Execution flow: 1. Load safe defaults. 2. Edit task panels. 3. Validate the complete configuration. 4. Save once and reset secret fields.
 * Failure cases: Validation/server failures retain edits; stale versions require explicit reload and never overwrite newer settings.
 * Side effects: Saves configuration and runs explicit model diagnostics; probes may incur provider charges but never change tariffs or customer wallets.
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
    // Blank optional roles still inherit the required default through the same canonical validation path.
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
  const selectedConnections = useWatch({
    control: form.control,
    name: "connections",
  });
  const selectedModels = useWatch({ control: form.control, name: "models" });
  const [activeTab, setActiveTab] = useState<string>(
    AI_SETTINGS_TABS.connections,
  );
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  const t = (key: string) =>
    resolveAppMessage(`pages.admin.aiConfiguration.${key}` as MessageKey);
  /**
   * Business purpose: Save settings without retaining the submitted key in the acknowledged form.
   * Business rules: Only the server acknowledgement changes version; failed saves preserve edits across every tab.
   * Execution flow: 1. Clear notices. 2. Submit validated settings. 3. Reset from the safe response. 4. Announce completion.
   * Failure cases: Rejections leave values intact and show the translated failure.
   * Side effects: Persists through the existing parent mutation and clears local secret inputs after success.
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
  return (
    <FormProvider {...form}>
      <form
        onSubmit={form.handleSubmit(submit)}
        className="min-w-0 space-y-5"
        data-testid="ai-configuration-form"
      >
        <AdminAiSaveBar pending={pending} saved={saved} failed={failed} />
        {/* Mounted panels share one form: navigation never drops a typed key or edits in another task. */}
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList
            className="grid grid-cols-3 overflow-visible sm:flex sm:overflow-x-auto"
            aria-label={t("title")}
          >
            <TabsTrigger
              className="min-h-11 justify-center whitespace-normal px-2 sm:px-4 sm:whitespace-nowrap"
              value={AI_SETTINGS_TABS.connections}
              data-testid="ai-tab-connections"
            >
              {t("connectionsTab")}
              <span className="ml-2 text-xs tabular-nums text-muted-foreground">
                {connections.fields.length}
              </span>
            </TabsTrigger>
            <TabsTrigger
              className="min-h-11 justify-center whitespace-normal px-2 sm:px-4 sm:whitespace-nowrap"
              value={AI_SETTINGS_TABS.models}
              data-testid="ai-tab-models"
            >
              {t("models")}
              <span className="ml-2 text-xs tabular-nums text-muted-foreground">
                {models.fields.length}
              </span>
            </TabsTrigger>
            <TabsTrigger
              className="min-h-11 justify-center whitespace-normal px-2 sm:px-4 sm:whitespace-nowrap"
              value={AI_SETTINGS_TABS.roles}
              data-testid="ai-tab-roles"
            >
              {t("rolesTab")}
            </TabsTrigger>
          </TabsList>
          <TabsContent value={AI_SETTINGS_TABS.connections}>
            <section className="space-y-4">
              <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="max-w-2xl text-sm text-muted-foreground">
                  {t("settingsUi.connectionsHint")}
                </p>
                <ActionButton
                  icon={PlusIcon}
                  className="min-h-11 shrink-0 rounded-md sm:min-h-9"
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
                </ActionButton>
              </header>
              {connections.fields.map((field, index) => (
                <fieldset
                  key={field.fieldKey}
                  className="min-w-0 space-y-4 rounded-lg border border-border bg-card px-4 pb-4 sm:px-5 sm:pb-5"
                >
                  <legend className="max-w-full break-words px-2 text-base font-semibold text-foreground">
                    {selectedConnections[index]?.name ||
                      t("settingsUi.newConnection")}
                  </legend>
                  <AdminAiConnectionFields
                    index={index}
                    hasApiKey={
                      !!initial.connections.find((c) => c.id === field.id)
                        ?.hasApiKey
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    {resolveAppMessage("pages.admin.actions.savedCheckHint")}
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                    {initial.connections.some((c) => c.id === field.id) ? (
                      <ActionButton
                        icon={CableIcon}
                        busy={check.isPending && check.variables === field.id}
                        complete={
                          check.isSuccess &&
                          check.variables === field.id &&
                          check.data.connected
                        }
                        busyLabel={resolveAppMessage(
                          "pages.admin.actions.checking",
                        )}
                        className="min-h-11 max-w-full whitespace-normal rounded-md sm:min-h-9"
                        type="button"
                        variant="outline"
                        disabled={check.isPending}
                        onClick={() => check.mutate(field.id)}
                      >
                        {t("check")}
                      </ActionButton>
                    ) : (
                      <span />
                    )}
                    <ActionButton
                      icon={Trash2Icon}
                      className="min-h-11 rounded-md text-destructive sm:min-h-9"
                      type="button"
                      variant="ghost"
                      aria-label={`${t("remove")}: ${selectedConnections[index]?.name || t("settingsUi.newConnection")}`}
                      onClick={() => connections.remove(index)}
                    >
                      {t("remove")}
                    </ActionButton>
                  </div>
                  {check.variables === field.id && check.isSuccess ? (
                    <p role="status" className="text-sm text-foreground">
                      {t(check.data.connected ? "checkOk" : "checkFailed")}
                    </p>
                  ) : check.variables === field.id && check.isError ? (
                    <p role="alert" className="text-sm text-destructive">
                      {t("checkFailed")}
                    </p>
                  ) : null}
                </fieldset>
              ))}
            </section>
          </TabsContent>
          <TabsContent value={AI_SETTINGS_TABS.models}>
            <section className="space-y-4">
              <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="max-w-2xl text-sm text-muted-foreground">
                  {t("settingsUi.modelsHint")}
                </p>
                <ActionButton
                  icon={PlusIcon}
                  className="min-h-11 shrink-0 rounded-md sm:min-h-9"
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
                </ActionButton>
              </header>
              {models.fields.map((field, index) => (
                <fieldset
                  key={field.fieldKey}
                  className="min-w-0 space-y-4 rounded-lg border border-border bg-card px-4 pb-4 sm:px-5 sm:pb-5"
                >
                  <legend className="max-w-full break-words px-2 text-base font-semibold text-foreground">
                    {selectedModels[index]?.name || t("settingsUi.newModel")}
                  </legend>
                  <AdminAiModelFields
                    index={index}
                    connections={selectedConnections}
                  />
                  <div className="flex flex-wrap items-start justify-between gap-3 border-t border-border pt-3">
                    {/* Test persisted identities only; local edits must be saved before any credentialed provider call. */}
                    <AdminAiModelProbe
                      id={field.id}
                      disabled={
                        pending ||
                        !initial.models.some(
                          (m) =>
                            m.id === field.id &&
                            m.enabled &&
                            initial.connections.some(
                              (c) => c.id === m.connectionId && c.enabled,
                            ),
                        )
                      }
                    />
                    <ActionButton
                      icon={Trash2Icon}
                      className="min-h-11 rounded-md text-destructive sm:min-h-9"
                      type="button"
                      variant="ghost"
                      aria-label={`${t("remove")}: ${selectedModels[index]?.name || t("settingsUi.newModel")}`}
                      onClick={() => models.remove(index)}
                    >
                      {t("remove")}
                    </ActionButton>
                  </div>
                </fieldset>
              ))}
            </section>
          </TabsContent>
          <TabsContent value={AI_SETTINGS_TABS.roles}>
            <section className="space-y-5">
              <p className="max-w-2xl text-sm text-muted-foreground">
                {t("roleHint")}
              </p>
              <div className="grid gap-x-6 gap-y-5 rounded-lg border border-border bg-card p-4 sm:grid-cols-2 sm:p-5">
                {AI_AGENT_ROLES.map((role) => (
                  <div
                    key={role}
                    className={
                      role === "default"
                        ? "border-b border-border pb-5 sm:col-span-2"
                        : "min-w-0"
                    }
                  >
                    <AdminAiSelect
                      name={`roles.${role}`}
                      label={AI_ROLE_LABEL_KEYS[role]}
                    >
                      <option value="">
                        {t(
                          role === "default"
                            ? "choose"
                            : "settingsUi.inheritDefault",
                        )}
                      </option>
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
                    </AdminAiSelect>
                    {role !== "default" ? (
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        {role}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          </TabsContent>
        </Tabs>
      </form>
    </FormProvider>
  );
}
