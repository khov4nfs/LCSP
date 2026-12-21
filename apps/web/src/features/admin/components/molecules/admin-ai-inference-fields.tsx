"use client";
import { useEffect } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import {
  AI_AGENT_ROLES,
  AI_PROTOCOLS,
  AI_PROVIDER_TYPES,
  AI_THINKING_MODES,
  AI_REASONING_EFFORTS,
  type AiConfigurationWrite,
} from "@lcsp/contracts/shared";
import { resolveAppMessage } from "@/lib/i18n";
import { changeAiThinkingMode } from "../../schemas/admin-ai-configuration.schema";
import {
  AI_ROLE_LABEL_KEYS,
  AI_SETTINGS_CONTROL_CLASS,
} from "../../config/admin-ai-configuration.config";
/**
 * Business purpose: Let Admin configure the documented DeepSeek reasoning controls without changing other providers.
 * Business rules:
 * - Controls only apply to DeepSeek Anthropic; disabled thinking clears effort, and untouched models keep provider defaults.
 * Execution flow: 1. Observe model and connection. 2. Render eligible controls. 3. Store explicit validated choices in RHF.
 * Failure cases:
 * - Moving to an incompatible connection removes the vendor settings instead of sending them to a different SDK.
 * Side effects:
 * - Local form edits only; no provider inference, save or key access.
 */
export function AdminAiInferenceFields({ index }: { index: number }) {
  const { control, setValue } = useFormContext<AiConfigurationWrite>();
  const model = useWatch({ control, name: `models.${index}` });
  const connections = useWatch({ control, name: "connections" });
  const connection = connections.find((c) => c.id === model.connectionId);
  const eligible =
    connection?.providerType === AI_PROVIDER_TYPES.deepSeek &&
    connection.protocol === AI_PROTOCOLS.anthropic;
  const settings = model.inference;
  useEffect(() => {
    // A provider switch cannot retain hidden vendor parameters on the next save.
    if (!eligible && settings)
      setValue(`models.${index}.inference`, undefined, {
        shouldDirty: true,
        shouldValidate: true,
      });
  }, [eligible, index, setValue, settings]);
  if (!eligible) return null;
  // The same provider choices apply to the model and each role sharing that model.
  const effortOptions = (
    <>
      <option value={AI_REASONING_EFFORTS.low}>
        {resolveAppMessage("pages.admin.aiConfiguration.effortLow")}
      </option>
      <option value={AI_REASONING_EFFORTS.high}>
        {resolveAppMessage("pages.admin.aiConfiguration.effortHigh")}
      </option>
      <option value={AI_REASONING_EFFORTS.max}>
        {resolveAppMessage("pages.admin.aiConfiguration.effortMax")}
      </option>
    </>
  );
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="grid gap-1.5 text-sm font-medium">
        <span>
          {resolveAppMessage("pages.admin.aiConfiguration.thinkingMode")}
        </span>
        <select
          className={AI_SETTINGS_CONTROL_CLASS}
          value={settings?.thinking ?? AI_THINKING_MODES.default}
          onChange={(event) => {
            const thinking = event.target.value as NonNullable<
              typeof settings
            >["thinking"];
            setValue(
              `models.${index}.inference`,
              changeAiThinkingMode(settings, thinking),
              { shouldDirty: true, shouldValidate: true },
            );
          }}
        >
          <option value={AI_THINKING_MODES.default}>
            {resolveAppMessage("pages.admin.aiConfiguration.thinkingDefault")}
          </option>
          <option value={AI_THINKING_MODES.enabled}>
            {resolveAppMessage("pages.admin.aiConfiguration.thinkingEnabled")}
          </option>
          <option value={AI_THINKING_MODES.disabled}>
            {resolveAppMessage("pages.admin.aiConfiguration.thinkingDisabled")}
          </option>
        </select>
      </label>
      <label className="grid gap-1.5 text-sm font-medium">
        <span>
          {resolveAppMessage("pages.admin.aiConfiguration.reasoningEffort")}
        </span>
        <select
          className={AI_SETTINGS_CONTROL_CLASS}
          value={settings?.effort ?? AI_REASONING_EFFORTS.default}
          disabled={settings?.thinking === AI_THINKING_MODES.disabled}
          onChange={(event) =>
            setValue(
              `models.${index}.inference`,
              {
                // Changing the shared effort must leave explicit role choices intact.
                ...settings,
                thinking: settings?.thinking ?? AI_THINKING_MODES.default,
                effort: event.target.value as NonNullable<
                  typeof settings
                >["effort"],
              },
              { shouldDirty: true, shouldValidate: true },
            )
          }
        >
          <option value={AI_REASONING_EFFORTS.default}>
            {resolveAppMessage("pages.admin.aiConfiguration.thinkingDefault")}
          </option>
          {effortOptions}
        </select>
      </label>
      {settings?.thinking !== AI_THINKING_MODES.disabled && (
        <details className="sm:col-span-2">
          <summary className="cursor-pointer text-sm font-medium">
            {resolveAppMessage("pages.admin.aiConfiguration.roleEfforts")}
          </summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            {AI_AGENT_ROLES.map((role) => (
              <label key={role} className="grid gap-1.5 text-sm font-medium">
                <span>{resolveAppMessage(AI_ROLE_LABEL_KEYS[role])}</span>
                <select
                  className={AI_SETTINGS_CONTROL_CLASS}
                  value={
                    settings?.roleEfforts?.[role] ??
                    AI_REASONING_EFFORTS.default
                  }
                  onChange={(event) => {
                    // Inheritance removes the override so subsequent model edits take effect.
                    const roleEfforts = { ...settings?.roleEfforts };
                    const effort = event.target.value as NonNullable<
                      typeof settings
                    >["effort"];
                    if (effort === AI_REASONING_EFFORTS.default)
                      delete roleEfforts[role];
                    else roleEfforts[role] = effort;
                    setValue(
                      `models.${index}.inference`,
                      {
                        thinking:
                          settings?.thinking ?? AI_THINKING_MODES.default,
                        effort:
                          settings?.effort ?? AI_REASONING_EFFORTS.default,
                        roleEfforts,
                      },
                      { shouldDirty: true, shouldValidate: true },
                    );
                  }}
                >
                  <option value={AI_REASONING_EFFORTS.default}>
                    {resolveAppMessage(
                      "pages.admin.aiConfiguration.inheritEffort",
                    )}
                  </option>
                  {effortOptions}
                </select>
              </label>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
