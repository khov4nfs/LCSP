"use client";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  FormProvider,
  useFieldArray,
  useForm,
  useWatch,
  type FieldErrors,
} from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  AI_PROTOCOLS,
  AI_AGENT_ROLES,
  type AiConfigurationWrite,
  type AiConfigurationView,
} from "@lcsp/contracts/shared";
import { ActionButton } from "@/components/molecules/action-button";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { resolveAppMessage } from "@/lib/i18n";
import {
  adminAiConfigurationFormSchema,
  toAdminAiForm,
  normalizeAdminAiRoles,
} from "../../schemas/admin-ai-configuration.schema";
import { AdminAiConnectionCheck } from "../molecules/admin-ai-connection-check";
import {
  NEW_AI_MODEL_OPTIONS,
  AI_SETTINGS_TABS,
  AI_SETTINGS_FORM_ID,
  AI_ROLE_LABEL_KEYS,
} from "../../config/admin-ai-configuration.config";
import Link from "next/link";
import { useAdminModelPricingOverviewQuery } from "@/lib/api/admin-pricing-queries";
import { PRICING_ASSIGNMENT_STATUSES } from "@lcsp/contracts/billing";
import { AdminPricingPage } from "./admin-pricing-page";
import { AdminAiSelect } from "../molecules/admin-ai-fields";
import { AdminAiConnectionFields } from "../molecules/admin-ai-connection-fields";
import { AdminAiModelFields } from "../molecules/admin-ai-model-fields";
import type { MessageKey } from "@lcsp/i18n";
import {
  AdminAiSaveBar,
  AdminAiSaveButton,
} from "../molecules/admin-ai-save-bar";
import { AdminAiRecordList } from "../molecules/admin-ai-record-list";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
} from "@/components/ui/dialog";
import { AdminAiMonitoringTab } from "./admin-ai-monitoring-tab";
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
  const selectedRoles = useWatch({ control: form.control, name: "roles" });
  const pricingOverview = useAdminModelPricingOverviewQuery({
    status: PRICING_ASSIGNMENT_STATUSES.active,
  });
  // Why: Surface active tariff coverage directly inside the Roles tab so admins see missing tariffs before saving.
  const activeTariffModels = new Set(
    (pricingOverview.data?.coverage ?? [])
      .filter((item) => item.rates !== null)
      .map((item) => item.resolvedModel),
  );
  // URL state survives reload and does not remount/reset the unsaved configuration form.
  const searchParams = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const activeTab = Object.values(AI_SETTINGS_TABS).find((tab) => tab === requestedTab) ?? AI_SETTINGS_TABS.connections;
  /**
   * Business purpose: Preserve Admin's selected configuration task across reloads and shared links.
   * Business rules:
   * - Only known tabs are accepted; navigation never submits or discards form edits.
   * Execution flow:
   * 1. Validate the tab. 2. Preserve existing URL parameters. 3. Replace the URL using Next-compatible history synchronization.
   * Failure cases:
   * - Invalid tab selections are ignored; invalid URL values render Connections by default.
   * Side effects:
   * - Updates browser navigation state without a server navigation or configuration mutation.
   */
  function setActiveTab(value: string) {
    if (!Object.values(AI_SETTINGS_TABS).some((tab) => tab === value)) return;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", value);
    window.history.replaceState(null, "", url);
  }
  const [selectedConnection, setSelectedConnection] = useState<number | null>(
    null,
  );
  const [selectedModel, setSelectedModel] = useState<number | null>(null);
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
  /**
   * Business purpose: Reveal the first invalid configuration item when its editor is closed.
   * Business rules: Validation covers the whole versioned form, including off-page records.
   * Execution flow: 1. Find a connection error. 2. Otherwise find a model error. 3. Select its tab and editor.
   * Failure cases: Role-only errors select the assignment tab; invalid values remain untouched.
   * Side effects: Changes local navigation only; never persists an invalid configuration.
   */
  function revealErrors(errors: FieldErrors<AiConfigurationWrite>) {
    // Only one portal can own focus, including validation across hidden tabs.
    setSelectedConnection(null);
    setSelectedModel(null);
    const connection = Object.keys(errors.connections ?? {}).find((key) =>
      /^\d+$/.test(key),
    );
    const model = Object.keys(errors.models ?? {}).find((key) =>
      /^\d+$/.test(key),
    );
    if (connection !== undefined) {
      setActiveTab(AI_SETTINGS_TABS.connections);
      setSelectedConnection(Number(connection));
    } else if (model !== undefined) {
      setActiveTab(AI_SETTINGS_TABS.models);
      setSelectedModel(Number(model));
    } else if (errors.roles) setActiveTab(AI_SETTINGS_TABS.roles);
  }
  return (
    <FormProvider {...form}>
      <form
        id={AI_SETTINGS_FORM_ID}
        onSubmit={form.handleSubmit(submit, revealErrors)}
        className="min-w-0 space-y-5"
        data-testid="ai-configuration-form"
      >
        {activeTab !== AI_SETTINGS_TABS.monitoring ? (
          <AdminAiSaveBar pending={pending} saved={saved} failed={failed} />
        ) : null}
        {/* Mounted panels share one form: navigation never drops a typed key or edits in another task. */}
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList
            className="grid grid-cols-2 overflow-visible sm:flex sm:overflow-x-auto"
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
              value={AI_SETTINGS_TABS.pricing}
              data-testid="ai-tab-pricing"
            >
              {/* Why: Keep all AI Configuration tab labels localized via @lcsp/i18n instead of hardcoded English. */}
              {t("pricingTab")}
            </TabsTrigger>
            <TabsTrigger
              className="min-h-11 justify-center whitespace-normal px-2 sm:px-4 sm:whitespace-nowrap"
              value={AI_SETTINGS_TABS.roles}
              data-testid="ai-tab-roles"
            >
              {t("rolesTab")}
            </TabsTrigger>
            <TabsTrigger
              value={AI_SETTINGS_TABS.monitoring}
              data-testid="ai-tab-monitoring"
              className="min-h-11 justify-center whitespace-normal px-2 sm:px-4 sm:whitespace-nowrap"
            >
              {t("monitoringTitle")}
            </TabsTrigger>
          </TabsList>
          <TabsContent value={AI_SETTINGS_TABS.monitoring}>
            <AdminAiMonitoringTab initial={initial} />
          </TabsContent>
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
                  onClick={() => {
                    setSelectedConnection(connections.fields.length);
                    connections.append({
                      id: crypto.randomUUID(),
                      name: "",
                      protocol: AI_PROTOCOLS.anthropic,
                      baseUrl: "",
                      enabled: true,
                    });
                  }}
                >
                  {t("addConnection")}
                </ActionButton>
              </header>
              <AdminAiRecordList
                records={selectedConnections.map((connection, index) => ({
                  key: String(index),
                  name: connection.name || t("settingsUi.newConnection"),
                  detail: connection.baseUrl,
                  enabled: connection.enabled,
                }))}
                onEdit={(key) => setSelectedConnection(Number(key))}
              />
              {connections.fields.map((field, index) =>
                selectedConnection === index ? (
                  <Dialog
                    key={field.fieldKey}
                    open
                    onOpenChange={(open) => {
                      if (!open) setSelectedConnection(null);
                    }}
                  >
                    <DialogContent
                      className="max-h-[90dvh] sm:max-w-2xl"
                      closeLabel={t("collection.close")}
                    >
                      <DialogHeader>
                        <DialogTitle>
                          {selectedConnections[index]?.name ||
                            t("settingsUi.newConnection")}
                        </DialogTitle>
                      </DialogHeader>
                      <DialogBody className="min-h-0 overflow-y-auto">
                        <fieldset className="min-w-0 space-y-4">
                          <AdminAiConnectionFields
                            index={index}
                            hasApiKey={
                              !!initial.connections.find(
                                (c) => c.id === field.id,
                              )?.hasApiKey
                            }
                          />
                          <AdminAiConnectionCheck index={index} />
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                            <AdminAiSaveButton
                              pending={pending}
                              saved={saved}
                              formId={AI_SETTINGS_FORM_ID}
                            />
                            <ActionButton
                              icon={Trash2Icon}
                              className="min-h-11 rounded-md text-destructive sm:min-h-9"
                              type="button"
                              variant="ghost"
                              aria-label={`${t("remove")}: ${selectedConnections[index]?.name || t("settingsUi.newConnection")}`}
                              onClick={() => {
                                connections.remove(index);
                                setSelectedConnection(null);
                              }}
                            >
                              {t("remove")}
                            </ActionButton>
                          </div>
                        </fieldset>
                      </DialogBody>
                    </DialogContent>
                  </Dialog>
                ) : null,
              )}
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
                  onClick={() => {
                    setSelectedModel(models.fields.length);
                    models.append({
                      id: crypto.randomUUID(),
                      name: "",
                      connectionId: "",
                      model: "",
                      enabled: true,
                      ...NEW_AI_MODEL_OPTIONS,
                    });
                  }}
                >
                  {t("addModel")}
                </ActionButton>
              </header>
              <AdminAiRecordList
                records={selectedModels.map((model, index) => ({
                  key: String(index),
                  name: model.name || model.model || t("settingsUi.newModel"),
                  detail: `${selectedConnections.find((connection) => connection.id === model.connectionId)?.name || ""} · ${model.model}`,
                  enabled: model.enabled,
                }))}
                onEdit={(key) => setSelectedModel(Number(key))}
              />
              {models.fields.map((field, index) =>
                selectedModel === index ? (
                  <Dialog
                    key={field.fieldKey}
                    open
                    onOpenChange={(open) => {
                      if (!open) setSelectedModel(null);
                    }}
                  >
                    <DialogContent
                      className="max-h-[90dvh] sm:max-w-2xl"
                      closeLabel={t("collection.close")}
                    >
                      <DialogHeader>
                        <DialogTitle>
                          {selectedModels[index]?.name ||
                            t("settingsUi.newModel")}
                        </DialogTitle>
                      </DialogHeader>
                      <DialogBody className="min-h-0 overflow-y-auto">
                        <fieldset className="min-w-0 space-y-4">
                          <AdminAiModelFields
                            index={index}
                            connections={selectedConnections}
                          />
                          <div className="flex flex-wrap items-start justify-between gap-3 border-t border-border pt-3">
                            {/* Test persisted identities only; local edits must be saved before any credentialed provider call. */}
                            <AdminAiSaveButton
                              pending={pending}
                              saved={saved}
                              formId={AI_SETTINGS_FORM_ID}
                            />
                            <AdminAiModelProbe
                              id={field.id}
                              disabled={
                                pending ||
                                !initial.models.some(
                                  (m) =>
                                    m.id === field.id &&
                                    m.enabled &&
                                    initial.connections.some(
                                      (c) =>
                                        c.id === m.connectionId && c.enabled,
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
                              onClick={() => {
                                models.remove(index);
                                setSelectedModel(null);
                              }}
                            >
                              {t("remove")}
                            </ActionButton>
                          </div>
                        </fieldset>
                      </DialogBody>
                    </DialogContent>
                  </Dialog>
                ) : null,
              )}
            </section>
          </TabsContent>
          <TabsContent value={AI_SETTINGS_TABS.pricing}>
            <AdminPricingPage />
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
                    {(() => {
                      const resolvedId =
                        selectedRoles?.[role] ||
                        (role !== "default" ? selectedRoles?.default : "");
                      const modelEntry = selectedModels.find(
                        (m) => m.id === resolvedId,
                      );
                      if (!modelEntry || !pricingOverview.data) return null;
                      const hasTariff = activeTariffModels.has(modelEntry.model);
                      return (
                        <div className="mt-1.5 flex items-center gap-2 text-xs">
                          <span
                            className={
                              hasTariff
                                ? "rounded-sm bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-400"
                                : "rounded-sm bg-amber-500/10 px-1.5 py-0.5 font-medium text-amber-700 dark:text-amber-400"
                            }
                          >
                            {/* Why: Resolve tariff coverage status labels from @lcsp/i18n so Vietnamese and English stay consistent. */}
                            {t(hasTariff ? "tariffActive" : "missingTariff")}
                          </span>
                          {!hasTariff ? (
                            <Link
                              href="/admin/ai-configuration?tab=PRICING"
                              className="text-primary underline-offset-2 hover:underline"
                            >
                              {t("configureInPricing")}
                            </Link>
                          ) : null}
                        </div>
                      );
                    })()}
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
