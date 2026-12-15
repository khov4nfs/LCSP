"use client";
import { AI_PROTOCOLS, AI_PROVIDER_TYPES } from "@lcsp/contracts/shared";
import { resolveAppMessage } from "@/lib/i18n";
import { AdminAiField, AdminAiSelect, AdminAiToggle } from "./admin-ai-fields";
import { AdminAiIdentifierDialog } from "./admin-ai-identifier-dialog";

export function AdminAiConnectionFields({
  index,
  hasApiKey,
}: {
  index: number;
  hasApiKey: boolean;
}) {
  // Connection names/endpoints lead; technical identity stays editable on demand, never regenerated on a tab switch.
  return (
    <div className="space-y-4">
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <AdminAiField name={`connections.${index}.name`} label="name" />
        <AdminAiSelect
          name={`connections.${index}.protocol`}
          label="pages.admin.aiConfiguration.protocol"
        >
          {Object.values(AI_PROTOCOLS).map((protocol) => (
            <option key={protocol}>{protocol}</option>
          ))}
        </AdminAiSelect>
        {/* Management capabilities are selected explicitly; the inference protocol remains independent. */}
        <AdminAiSelect
          name={`connections.${index}.providerType`}
          label="pages.admin.aiConfiguration.providerType"
        >
          <option value={AI_PROVIDER_TYPES.custom}>
            {resolveAppMessage("pages.admin.aiConfiguration.providerCustom")}
          </option>
          <option value={AI_PROVIDER_TYPES.teamSoclo}>TeamSocLo</option>
          {/* Explicit management identity enables official DeepSeek discovery without guessing from the display name. */}
          <option value={AI_PROVIDER_TYPES.deepSeek}>
            {resolveAppMessage("pages.admin.aiConfiguration.providerDeepSeek")}
          </option>
        </AdminAiSelect>
        <div className="sm:col-span-2">
          <AdminAiField name={`connections.${index}.baseUrl`} label="baseUrl" />
        </div>
        <div className="space-y-2 sm:col-span-2">
          <AdminAiField
            name={`connections.${index}.apiKey`}
            label="apiKey"
            secret
          />
          {hasApiKey ? (
            <p className="text-xs text-muted-foreground">
              {resolveAppMessage("pages.admin.aiConfiguration.keyPresent")}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-2">
        <AdminAiToggle
          name={`connections.${index}.enabled`}
          label="pages.admin.aiConfiguration.enabled"
        />
        <AdminAiIdentifierDialog name={`connections.${index}.id`} />
      </div>
    </div>
  );
}
