import {
  aiConfigurationWriteSchema,
  AI_AGENT_ROLES,
  AI_THINKING_MODES,
  AI_REASONING_EFFORTS,
  type AiConfigurationView,
  type AiConfigurationWrite,
} from "@lcsp/contracts/shared";
// Use the shared validation rules; form-only empty key inputs are mapped to undefined by RHF.
export const adminAiConfigurationFormSchema = aiConfigurationWriteSchema;
/**
 * Business purpose: Populate an editable form from safe server metadata without reflecting secrets.
 * Business rules:
 * - Existing key values remain undefined; optional role controls start with explicit blank inheritance so mounting them cannot create false dirty state.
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
    // Controlled selects register every optional role. Seed the same blank inheritance values so mounting fields is not a user edit.
    roles: Object.fromEntries(
      AI_AGENT_ROLES.map((role) => [role, view.roles[role] ?? ""]),
    ),
    // Preserve nonsecret management identity so editing cannot silently downgrade an adapter; key-presence flags remain read-only.
    connections: view.connections.map((connection) => ({
      id: connection.id,
      name: connection.name,
      protocol: connection.protocol,
      providerType: connection.providerType,
      baseUrl: connection.baseUrl,
      enabled: connection.enabled,
      // Registering an untouched password input adds this undefined field; include it in the baseline without ever copying a stored secret.
      apiKey: undefined,
    })),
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

/**
 * Business purpose: Apply a discovered model's exact metadata without increasing an Admin-selected output budget.
 * Business rules:
 * - Missing provider metadata preserves existing values; selection does not infer prices or change model identity keys.
 * Execution flow: 1. Copy the current draft. 2. Apply explicit model metadata. 3. Clamp the existing output limit to the advertised maximum.
 * Failure cases:
 * - Invalid provider metadata must be rejected by the shared discovery contract before this projection.
 * Side effects:
 * - Pure model-draft projection; no configuration save or inference.
 */
export function applyDiscoveredAiModel(
  current: AiConfigurationWrite["models"][number],
  selected: import("@lcsp/contracts/shared").AiProviderModelList["models"][number],
): AiConfigurationWrite["models"][number] {
  // Discovery identifies capacity, not a request to spend the provider's full output allowance.
  return {
    ...current,
    model: selected.id,
    name: current.name || selected.name || "",
    contextWindowTokens:
      selected.contextWindowTokens ?? current.contextWindowTokens,
    maxOutputTokens: selected.maxOutputTokens
      ? Math.min(current.maxOutputTokens, selected.maxOutputTokens)
      : current.maxOutputTokens,
  };
}

/**
 * Business purpose: Keep DeepSeek thinking and effort choices consistent while editing a model.
 * Business rules:
 * - Disabling thinking clears effort; enabling it retains an explicit previous effort or the provider default.
 * Execution flow: 1. Read the selected mode. 2. Return a consistent inference draft.
 * Failure cases:
 * - Invalid thinking modes or incompatible connection settings cause shared-schema validation errors and cannot be saved.
 * Side effects:
 * - Pure projection; no persistence or model call.
 */
export function changeAiThinkingMode(
  settings: AiConfigurationWrite["models"][number]["inference"],
  thinking: NonNullable<
    AiConfigurationWrite["models"][number]["inference"]
  >["thinking"],
) {
  // A disabled reasoning mode must never retain a hidden, charge-affecting effort selection.
  return {
    thinking,
    // Switching between provider defaults and enabled thinking retains the role overrides.
    ...(thinking !== AI_THINKING_MODES.disabled && settings?.roleEfforts
      ? { roleEfforts: settings.roleEfforts }
      : {}),
    effort:
      thinking === AI_THINKING_MODES.disabled
        ? AI_REASONING_EFFORTS.default
        : (settings?.effort ?? AI_REASONING_EFFORTS.default),
  };
}
