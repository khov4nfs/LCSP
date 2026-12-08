// Provider identity selects management APIs; protocol still selects the model SDK. Legacy connections remain custom.
export const AI_PROVIDER_TYPES = {
  custom: "CUSTOM",
  teamSoclo: "TEAMSOCLO",
  awsBedrock: "AWS_BEDROCK",
} as const;
export type AiProviderType =
  (typeof AI_PROVIDER_TYPES)[keyof typeof AI_PROVIDER_TYPES];
