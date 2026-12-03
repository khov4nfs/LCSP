// These defaults mirror the existing route's token settings; they are editable model settings, not new run budgets.
export const NEW_AI_MODEL_OPTIONS = {
  contextWindowTokens: 1000000,
  maxOutputTokens: 65536,
  streaming: true,
};
export const AI_PRICE_FIELDS = [
  { name: "input", label: "inputPrice" },
  { name: "output", label: "outputPrice" },
  { name: "cache", label: "cachePrice" },
  { name: "cacheWrite", label: "cacheWritePrice" },
  { name: "reasoning", label: "reasoningPrice" },
] as const;
export const AI_FIELD_LABEL_KEYS = {
  name: "name",
  id: "id",
  baseUrl: "baseUrl",
  apiKey: "apiKey",
  model: "model",
  context: "context",
  output: "output",
} as const;
