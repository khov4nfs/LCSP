"use client";
import { useEffect, useRef, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import {
  AI_PROVIDER_TYPES,
  type AiConfigurationWrite,
  type AiProviderModelList,
} from "@lcsp/contracts/shared";
import { DownloadIcon } from "lucide-react";
import { ActionButton } from "@/components/molecules/action-button";
import { resolveAppMessage } from "@/lib/i18n";
import { useDiscoverAdminAiModels } from "@/lib/api/admin-ai-queries";
import { applyDiscoveredAiModel } from "../../schemas/admin-ai-configuration.schema";
import { AI_SETTINGS_CONTROL_CLASS } from "../../config/admin-ai-configuration.config";

/**
 * Business purpose: Let Admin choose an exact vendor model without fabricating capacity or price metadata.
 * Business rules:
 * - Discovery uses the selected connection draft; editing that draft invalidates in-flight and displayed results.
 * Execution flow:
 * 1. Observe the draft. 2. Load its supported model ids. 3. Explicitly apply the selected id.
 * Failure cases:
 * - Missing connections and unsupported providers explain disabled discovery; failures or empty compatible results retain manual entry and existing limits.
 * Side effects:
 * - One provider metadata read and an explicit local form update; no configuration save.
 */
export function AdminAiProviderModels({ index }: { index: number }) {
  const { control, setValue, watch } = useFormContext<AiConfigurationWrite>();
  const connections = useWatch({ control, name: "connections" });
  const connectionId = useWatch({
    control,
    name: `models.${index}.connectionId`,
  });
  const connection = connections.find((c) => c.id === connectionId);
  const mutation = useDiscoverAdminAiModels();
  const generation = useRef(0);
  const [models, setModels] = useState<AiProviderModelList["models"]>([]);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const supported = [
    AI_PROVIDER_TYPES.teamSoclo,
    AI_PROVIDER_TYPES.deepSeek,
  ].some((type) => type === connection?.providerType);
  useEffect(() => {
    const subscription = watch((_values, { name }) => {
      if (
        !name ||
        name.startsWith("connections.") ||
        name === `models.${index}.connectionId`
      ) {
        generation.current++;
        setModels([]);
        setFailed(false);
        setLoaded(false);
      }
    });
    return () => subscription.unsubscribe();
  }, [watch, index]);
  /**
   * Business purpose: Discover the current connection's supported model ids.
   * Business rules:
   * - Only results from the same draft generation may be displayed.
   * Execution flow:
   * 1. Capture draft generation, request metadata and apply the still-current response.
   * Failure cases:
   * - Rejected metadata displays a translated failure; stale responses are discarded.
   * Side effects:
   * - One metadata request; secret-bearing mutation variables are cleared afterwards.
   */
  async function load() {
    // Discovery support is explicit metadata; a connection name or endpoint must not guess adapter capability.
    if (!connection || !supported || !connection.providerType) return;
    const current = generation.current;
    setFailed(false);
    setLoaded(false);
    try {
      const result = await mutation.mutateAsync({
        id: connection.id,
        providerType: connection.providerType,
        baseUrl: connection.baseUrl,
        apiKey: connection.apiKey || undefined,
      });
      if (current === generation.current) {
        setLoaded(true);
        setModels(
          result.models.filter((m) =>
            m.protocols.includes(connection.protocol),
          ),
        );
      }
    } catch {
      if (current === generation.current) setFailed(true);
    } finally {
      mutation.reset();
    }
  }
  // Keep the action visible in Add model; explain unavailable discovery instead of hiding the next step.
  return (
    <div className="space-y-2">
      <ActionButton
        type="button"
        variant="outline"
        icon={DownloadIcon}
        busy={mutation.isPending}
        disabled={!supported || mutation.isPending}
        onClick={() => void load()}
      >
        {resolveAppMessage("pages.admin.aiConfiguration.loadModels")}
      </ActionButton>
      {!connection || !supported || (loaded && !models.length) ? (
        <p className="text-xs text-muted-foreground" role="status">
          {resolveAppMessage(
            !connection
              ? "pages.admin.aiConfiguration.discoveryChooseConnection"
              : !supported
                ? "pages.admin.aiConfiguration.discoveryManualEntry"
                : "pages.admin.aiConfiguration.discoveryEmpty",
          )}
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="text-sm text-destructive">
          {resolveAppMessage("pages.admin.aiConfiguration.providerFailed")}
        </p>
      ) : null}
      {models.length ? (
        <label className="grid gap-1.5 text-sm">
          <span>
            {resolveAppMessage(
              "pages.admin.aiConfiguration.providerSelectModel",
            )}
          </span>
          <select
            className={AI_SETTINGS_CONTROL_CLASS}
            defaultValue=""
            onChange={(event) => {
              // Apply only metadata explicitly returned for this exact model; do not increase an existing output budget.
              const selected = models.find(
                (model) => model.id === event.target.value,
              );
              if (!selected) return;
              setValue(
                `models.${index}`,
                applyDiscoveredAiModel(watch(`models.${index}`), selected),
                { shouldDirty: true, shouldValidate: true },
              );
            }}
          >
            <option value="" disabled>
              {resolveAppMessage("pages.admin.aiConfiguration.choose")}
            </option>
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.id}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );
}
