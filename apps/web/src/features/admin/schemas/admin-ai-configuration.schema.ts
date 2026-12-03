import {
  aiConfigurationWriteSchema,
  type AiConfigurationView,
  type AiConfigurationWrite,
} from "@lcsp/contracts/shared";
// Use the shared validation rules; form-only empty key inputs are mapped to undefined by RHF.
export const adminAiConfigurationFormSchema = aiConfigurationWriteSchema;
/**
 * Business purpose: Populate an editable form from safe server metadata without reflecting secrets.
 * Business rules:
 * - Existing keys remain absent; the server preserves them when the field stays empty.
 * Execution flow: 1. Copy models and roles. 2. Strip key-presence metadata from connections.
 * Failure cases:
 * - None for a validated public view.
 * Side effects:
 * - Pure mapping; no network calls or credential decryption.
 */
export function toAdminAiForm(view: AiConfigurationView): AiConfigurationWrite {
  return {
    version: view.version,
    models: view.models,
    roles: view.roles,
    // An explicit projection prevents secret-presence flags from becoming writable fields.
    connections: view.connections.map(connection => ({id:connection.id,name:connection.name,protocol:connection.protocol,baseUrl:connection.baseUrl,enabled:connection.enabled})),
  };
}

/**
 * Business purpose: Treat an unselected optional agent role as inheritance from the default model.
 * Business rules:
 * - Only non-empty role mappings are submitted; default selection still must pass the shared contract.
 * Execution flow:
 * 1. Copy form values. 2. Remove blank role values before shared validation.
 * Failure cases:
 * - Missing default or invalid non-empty mappings remain validation errors.
 * Side effects:
 * - Pure normalization; no model configuration is saved here.
 */
export function normalizeAdminAiRoles(
  values: import("@lcsp/contracts/shared").AiConfigurationWrite,
) {
  return {
    ...values,
    roles: Object.fromEntries(
      Object.entries(values.roles).filter(([, modelId]) => !!modelId),
    ),
  };
}
