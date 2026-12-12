// Explicit families preserve snapshot identities, public keys and usage counters.
const CREDENTIAL_SUFFIX =
  /(?:apikey|apitoken|personalaccesstoken|accesstoken|refreshtoken|sessiontoken|idtoken|clientsecret|webhooksecret|signingsecret|signingkey|encryptionkey|masterkey|credentialkekkeyring|passwordhash|apppassword|totpsecret|recoverycodes|connectionstring|databaseurl|rabbitmqurl)$/i;
const CREDENTIAL_EXACT =
  /^(?:pat|pwd|password|passwd|token|secret|credential|credentials|auth|authorization|cookie|setcookie|privatekey|dsn)$/i;

/**
 * Business purpose: Identify credential fields in public views and source assignments.
 * Business rules:
 * - Match explicit credential families, including environment prefixes, without masking paging tokens or hashes.
 * Execution flow:
 * 1. Normalize separators. 2. Check exact aliases and supported credential suffixes.
 * Failure cases:
 * - Unknown aliases are not classified; arbitrary keys and hashes remain usable.
 * Side effects:
 * - Pure classification with no changes to stored data.
 */
export function isCredentialField(field: string): boolean {
  const normalized = field.replace(/[_-]/g, "");
  return (
    CREDENTIAL_EXACT.test(normalized) || CREDENTIAL_SUFFIX.test(normalized)
  );
}
