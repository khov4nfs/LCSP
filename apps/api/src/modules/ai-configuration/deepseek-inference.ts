import {
  AI_PROVIDER_TYPES,
  AI_THINKING_MODES,
  AI_REASONING_EFFORTS,
  type AiConfigurationWrite,
} from "@lcsp/contracts/shared";
/**
 * Business purpose: Translate the bounded Admin DeepSeek settings into Anthropic request parameters.
 * Business rules:
 * - Omitted/default controls preserve provider defaults; effort is a subset of output tokens, never a separate charge.
 * Execution flow: 1. Read optional controls. 2. Map explicit values to documented vendor spellings.
 * Failure cases:
 * - Connection eligibility and contradictory controls are rejected by the shared configuration contract before this projection.
 * Side effects:
 * - Pure object projection; no key, network, persistence or billing changes.
 */
export function deepSeekInferenceOptions(
  model: AiConfigurationWrite["models"][number],
  providerType?: AiConfigurationWrite["connections"][number]["providerType"],
): Record<string, unknown> {
  const settings = model.inference;
  // Only explicit choices change runtime behavior; old saved models retain the provider's existing defaults.
  if (!settings && providerType !== AI_PROVIDER_TYPES.deepSeek) return {};
  // Materialize DeepSeek's documented enabled default so the SDK can avoid incompatible forced tool calls.
  const thinking = {
    thinking: {
      type:
        settings?.thinking === AI_THINKING_MODES.disabled
          ? "disabled"
          : "enabled",
    },
  };
  const effort =
    !settings || settings.effort === AI_REASONING_EFFORTS.default
      ? {}
      : { output_config: { effort: settings.effort.toLowerCase() } };
  return { ...thinking, ...effort };
}
