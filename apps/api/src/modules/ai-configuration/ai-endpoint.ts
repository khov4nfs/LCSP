import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Business purpose: Restrict provider endpoints to publicly routable HTTPS services.
 * Business rules:
 * - Credentials, custom ports, redirects and private/loopback/link-local addresses are not valid provider destinations.
 * Execution flow: 1. Parse HTTPS URL. 2. Resolve all addresses. 3. Reject any non-public answer.
 * Failure cases:
 * - Invalid or unresolvable endpoints fail closed without returning DNS details.
 * Side effects:
 * - Performs DNS resolution only; sends no API key or inference request.
 */
export async function resolvePublicAiEndpoint(
  raw: string,
): Promise<{ url: URL; address: string; family: number }> {
  // Resolve every answer before a credential can be sent; connection tests pin the selected address.
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.port && url.port !== "443")
  )
    throw new Error("Invalid public AI endpoint");
  const answers = await lookup(url.hostname, { all: true });
  if (
    !answers.length ||
    answers.some(({ address }) => !isPublicAiAddress(address))
  )
    throw new Error("Invalid public AI endpoint");
  // Prefer a validated IPv4 address on dual-stack hosts to avoid EHOSTUNREACH on
  // environments without outbound IPv6 routing, while still rejecting if any DNS answer is non-public.
  const preferred = answers.find((entry) => entry.family === 4) ?? answers[0];
  return { url, ...preferred };
}
/**
 * Business purpose: Classify a DNS result before using it for a provider connection.
 * Business rules:
 * - Reserved IPv4 ranges and non-global-unicast IPv6 are not outbound provider destinations.
 * Execution flow: 1. Determine family. 2. Apply public-address exclusions.
 * Failure cases:
 * - Unknown or malformed address returns false.
 * Side effects:
 * - Pure address classification.
 */
export function isPublicAiAddress(address: string): boolean {
  // Numeric checks cover private networks and cloud metadata endpoints without hostname heuristics.
  if (isIP(address) === 6)
    return /^[23][0-9a-f]{3}:/i.test(address) && !/^2001:db8:/i.test(address);
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split(".").map(Number);
  return (
    a > 0 &&
    a < 224 &&
    a !== 10 &&
    a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113)
  );
}
