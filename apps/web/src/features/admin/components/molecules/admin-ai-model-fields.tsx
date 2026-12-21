"use client";
import { AdminAiInferenceFields } from "./admin-ai-inference-fields";
import { AdminAiProviderModels } from "./admin-ai-provider-models";
import type { AiConfigurationWrite } from "@lcsp/contracts/shared";
import { resolveAppMessage } from "@/lib/i18n";
import { AdminAiField, AdminAiSelect, AdminAiToggle } from "./admin-ai-fields";
import { AdminAiIdentifierDialog } from "./admin-ai-identifier-dialog";

export function AdminAiModelFields({
  index,
  connections,
}: {
  index: number;
  connections: AiConfigurationWrite["connections"];
}) {
  // Editable model limits retain their current values; the redesign adds no runtime caps or inferred defaults.
  return (
    <div className="space-y-4">
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <AdminAiField name={`models.${index}.name`} label="name" />
        <AdminAiSelect
          name={`models.${index}.connectionId`}
          label="pages.admin.aiConfiguration.connection"
        >
          <option value="">
            {resolveAppMessage("pages.admin.aiConfiguration.choose")}
          </option>
          {connections.map((c) => (
            <option value={c.id} key={c.id}>
              {c.name || c.id}
            </option>
          ))}
        </AdminAiSelect>
        {/* Choose a provider model first; its exact id remains visible and manually editable below. */}
        <div className="space-y-3 sm:col-span-2">
          <AdminAiProviderModels index={index} />
          <AdminAiField name={`models.${index}.model`} label="model" />
        </div>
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
        {/* An empty override restores the worker's existing role-specific policy. */}
        <AdminAiField
          name={`models.${index}.compactionTriggerTokens`}
          label="compactionTriggerTokens"
          numeric
        />
      </div>
      <AdminAiInferenceFields index={index} />
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-2">
        <div className="flex flex-wrap gap-x-6">
          <AdminAiToggle
            name={`models.${index}.enabled`}
            label="pages.admin.aiConfiguration.enabled"
          />
          <AdminAiToggle
            name={`models.${index}.streaming`}
            label="pages.admin.aiConfiguration.streaming"
          />
        </div>
        <AdminAiIdentifierDialog name={`models.${index}.id`} />
      </div>
    </div>
  );
}
