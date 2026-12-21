"use client";
import { useState } from "react";
import {
  AI_PROVIDER_TYPES,
  type AiConfigurationView,
} from "@lcsp/contracts/shared";
import { resolveAppMessage } from "@/lib/i18n";
import { AI_SETTINGS_CONTROL_CLASS } from "../../config/admin-ai-configuration.config";
import { AdminAiProviderMonitoring } from "./admin-ai-provider-monitoring";
/**
 * Business purpose: Give Admin a dedicated monitoring workspace separate from editing credentials and model routes.
 * Business rules:
 * - Only saved enabled supported connections are eligible; the only eligible connection is selected automatically.
 * Execution flow:
 * 1. Resolve saved supported connections. 2. Select the connection. 3. Render its independent monitoring form.
 * Failure cases:
 * - No eligible saved connection displays an explanatory empty state without issuing provider requests.
 * Side effects:
 * - Local navigation and delegated monitoring reads; no implicit configuration save.
 */
export function AdminAiMonitoringTab({
  initial,
}: {
  initial: AiConfigurationView;
}) {
  const [selected, setSelected] = useState("");
  // Why: Both TeamSocLo and DeepSeek implement checkAccount balance/quota inspection on the API adapter registry.
  // How: Allow saved enabled connections for either provider type to be selected in the Monitoring workspace.
  // Invariants: Unsupported/custom connections remain excluded so no credentials are dispatched without an adapter.
  const connections = initial.connections.filter(
    (c) =>
      c.enabled &&
      (c.providerType === AI_PROVIDER_TYPES.teamSoclo ||
        c.providerType === AI_PROVIDER_TYPES.deepSeek),
  );
  const id =
    connections.find((c) => c.id === selected)?.id ?? connections[0]?.id;
  return (
    <section className="max-w-3xl space-y-4">
      {connections.length > 1 ? (
        <label className="grid gap-1.5 text-sm">
          <span>
            {resolveAppMessage(
              "pages.admin.aiConfiguration.providerHistoryConnection",
            )}
          </span>
          <select
            className={AI_SETTINGS_CONTROL_CLASS}
            value={id}
            onChange={(e) => setSelected(e.target.value)}
          >
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {id ? (
        <AdminAiProviderMonitoring key={`${id}:${initial.version}`} id={id} />
      ) : (
        <p className="py-6 text-sm text-muted-foreground">
          {resolveAppMessage("pages.admin.aiConfiguration.monitoringSaveFirst")}
        </p>
      )}
    </section>
  );
}
