/**
 * Advisory dependency names that, when newly added to a manifest, suggest the
 * product gained an AI, cryptography or similar compliance-relevant capability.
 * The list only ever adds advisory signals to a code impact; it never narrows
 * the impacted rule set.
 */
export const NEW_CAPABILITY_SIGNAL_PACKAGES: readonly string[] = [
  "openai",
  "@anthropic-ai/sdk",
  "@google/generative-ai",
  "@google/genai",
  "langchain",
  "llamaindex",
  "ollama",
  "cohere-ai",
  "@mistralai/mistralai",
  "bcrypt",
  "bcryptjs",
  "argon2",
  "crypto-js",
  "node-forge",
  "tweetnacl",
  "libsodium-wrappers",
];

/** Scoped or family prefixes; any package starting with one is a signal. */
export const NEW_CAPABILITY_SIGNAL_PREFIXES: readonly string[] = [
  "@langchain/",
  "@anthropic-ai/",
  "@azure/openai",
  "@google-cloud/vertexai",
  "@aws-sdk/client-bedrock",
];

/** Manifest sections whose added keys count as new dependencies. */
export const MANIFEST_DEPENDENCY_SECTIONS: readonly string[] = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

/** Emitted when a changed manifest cannot be parsed into dependency names. */
export const NEW_CAPABILITY_UNPARSED_MANIFEST_SIGNAL =
  "UNPARSED_DEPENDENCY_MANIFEST";
