import {
  LEGAL_SOURCE_IMPORT_REJECTION_REASONS as Reasons,
  LEGAL_SOURCE_LIMITS,
  type LegalSourceImportRejectionReason,
} from "@lcsp/contracts/legal-source";
import { z } from "zod";

/** The national legal database's public pages and the gateway that serves each document as JSON. */
export const VBPL_PORTAL_HOST = "vbpl.vn";
export const VBPL_GATEWAY_HOST = "vbpl-bientap-gateway.moj.gov.vn";

const PORTAL_DOCUMENT_PATH =
  /^\/van-ban\/chi-tiet\/(?<slug>[^/]+)--(?<id>\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/iu;
const MAX_TITLE = LEGAL_SOURCE_LIMITS.maxTitleLength;
const MAX_EFFECT_STATUS = LEGAL_SOURCE_LIMITS.maxEffectStatusLength;

/** Why a VBPL gateway answer cannot become a library document; the importer turns it into an import rejection. */
export class VbplDocumentError extends Error {
  constructor(readonly reason: LegalSourceImportRejectionReason) {
    super(`VBPL document rejected: ${reason}`);
  }
}

const gatewaySchema = z.object({
  data: z.object({
    title: z.string().trim().min(1),
    docNum: z.string().trim().nullish(),
    docType: z.object({ name: z.string().nullish() }).nullish(),
    agencyName: z.string().trim().nullish(),
    issueDate: z.string().nullish(),
    effFrom: z.string().nullish(),
    effStatus: z.object({ name: z.string().nullish() }).nullish(),
    documentContent: z.object({ content: z.string() }),
  }),
});

/**
 * Business purpose: Recognize an address of a document page on the national legal database and find the gateway
 * address that serves the same document's data, so an approved law can be imported from VBPL instead of a PDF.
 *
 * Business rules:
 * - Only `https://vbpl.vn/van-ban/chi-tiet/<slug>--<id>` counts: exact host (no subdomain, no credentials, default
 *   port) and an id that is numeric (older documents) or a UUID.
 * - The gateway address is built only from that id, never from anything else in the URL.
 *
 * Execution flow:
 * 1. Parse the URL and check scheme, host, credentials and port.
 * 2. Match the path, then build the gateway address from the id.
 *
 * Failure cases:
 * - Returns null for anything that is not such an address; nothing is thrown.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
export function parseVbplPortalUrl(
  rawUrl: string,
): { gatewayId: string; gatewayUrl: string; slug: string } | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== VBPL_PORTAL_HOST ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  )
    return null;
  const match = PORTAL_DOCUMENT_PATH.exec(url.pathname);
  const slug = match?.groups?.slug;
  const gatewayId = match?.groups?.id;
  if (!slug || !gatewayId) return null;
  return {
    gatewayId,
    gatewayUrl: `https://${VBPL_GATEWAY_HOST}/api/qtdc/public/doc/${gatewayId}`,
    slug,
  };
}

/**
 * Business purpose: Turn the gateway's JSON for one law into the single fixed HTML page that is stored in the
 * library, so the library keeps the exact text and facts VBPL showed at the time of import.
 *
 * Business rules:
 * - The page holds the title, a facts list (number, type, issuing agency, issue date, effective date, official
 *   effect status) and the document text; every inserted value is HTML-escaped and the gateway's own HTML
 *   document is reduced to its body so the page has one `<html>` and one `<body>`.
 * - The library title is the VBPL title, with the number appended only when the title does not already contain
 *   it, capped at the library's title limit; the effect status is capped at its limit; the effective date is
 *   the gateway's date-only form, or none when absent or unreadable.
 * - Active content in the gateway's HTML (scripts, frames, plug-ins, event handlers, javascript links) is removed,
 *   because the stored page is later shown to library users; text and formatting stay.
 * - A document without text is an empty response; JSON that does not have the expected shape is an invalid
 *   source response. Nothing is truncated or guessed.
 *
 * Execution flow:
 * 1. Validate the JSON shape and require non-blank text.
 * 2. Derive the facts, the library title, the effect status and the effective date.
 * 3. Assemble the HTML page.
 *
 * Failure cases:
 * - Throws VbplDocumentError with SOURCE_RESPONSE_INVALID or RESPONSE_EMPTY.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
export function buildVbplSnapshot(
  gatewayJson: unknown,
  portalUrl: string,
): {
  html: string;
  title: string;
  effectStatus: string | null;
  effectiveDate: string | null;
} {
  const parsed = gatewaySchema.safeParse(gatewayJson);
  if (!parsed.success)
    throw new VbplDocumentError(Reasons.SOURCE_RESPONSE_INVALID);
  const { data } = parsed.data;
  const text = neutralizeMarkup(bodyOf(data.documentContent.content));
  if (text.trim() === "") throw new VbplDocumentError(Reasons.RESPONSE_EMPTY);

  const number = data.docNum?.trim() || null;
  const effectStatus =
    data.effStatus?.name?.trim().slice(0, MAX_EFFECT_STATUS) || null;
  const effectiveDate = dateOnly(data.effFrom);
  const title = (
    number && !data.title.includes(number)
      ? `${data.title} (${number})`
      : data.title
  ).slice(0, MAX_TITLE);
  const facts: Array<[string, string | null]> = [
    ["Số, ký hiệu", number],
    ["Loại văn bản", data.docType?.name?.trim() || null],
    ["Cơ quan ban hành", data.agencyName || null],
    ["Ngày ban hành", dateOnly(data.issueDate)],
    ["Ngày có hiệu lực", effectiveDate],
    ["Tình trạng hiệu lực", effectStatus],
    ["Nguồn", portalUrl],
  ];
  const factList = facts
    .filter((fact): fact is [string, string] => fact[1] !== null)
    .map(
      ([label, value]) =>
        `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`,
    )
    .join("");
  const html = `<!doctype html>
<html lang="vi">
<head><meta charset="utf-8"><title>${escapeHtml(data.title)}</title></head>
<body>
<h1>${escapeHtml(data.title)}</h1>
<dl>${factList}</dl>
<hr>
${text}
</body>
</html>
`;
  return { html, title, effectStatus, effectiveDate };
}

/**
 * Business purpose: Remove anything in a third party's HTML that could run code when a library user opens the
 * stored page, while keeping the legal text and its formatting.
 *
 * Business rules:
 * - Script blocks (even unterminated ones), frames, objects, embeds and applets are removed; event-handler
 *   attributes (`on...=`) are dropped and `javascript:` addresses are defused. Matching ignores case and spacing.
 * - This is defence in depth: the original is also delivered under a sandbox policy.
 *
 * Execution flow:
 * 1. Remove the active elements, then the handler attributes, then defuse script addresses.
 *
 * Failure cases:
 * - None thrown; markup without active content is returned unchanged.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function neutralizeMarkup(markup: string): string {
  let previous: string;
  let current = markup;

  do {
    previous = current;
    current = current
      .replace(/<script\b[\s\S]*?(?:<\/script\s*>|$)/giu, "")
      .replace(
        /<(iframe|object|applet|frameset|frame)\b[\s\S]*?(?:<\/\1\s*>|$)/giu,
        "",
      )
      .replace(
        /<\/?(?:embed|iframe|object|applet|frameset|frame|base)\b[^>]*>/giu,
        "",
      )
      .replace(/(^|[\s<])on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gimu, "$1")
      .replace(/(?:java|vb)script\s*:/giu, "blocked:");
  } while (current !== previous);

  return current;
}

/**
 * Business purpose: Keep only the text inside a document's `<body>`, so the stored page does not nest a whole
 * second HTML document.
 *
 * Business rules:
 * - A body element's inner markup is used even when its closing tag is missing; content without a body element
 *   is used with any doctype, head and html tags removed.
 *
 * Execution flow:
 * 1. Match the body element and return its inner markup, else strip the document wrapper tags.
 *
 * Failure cases:
 * - None thrown; unmatched content is returned with only wrapper tags removed.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function bodyOf(content: string): string {
  const match = /<body[^>]*>([\s\S]*?)(?:<\/body>|$)/iu.exec(content);
  if (match?.[1] !== undefined) return match[1];
  return content
    .replace(/<!doctype[^>]*>/giu, "")
    .replace(/<head[\s\S]*?<\/head>/giu, "")
    .replace(/<\/?html[^>]*>/giu, "");
}

/**
 * Business purpose: Show the gateway's date-time values as the plain calendar date the library stores.
 *
 * Business rules:
 * - Only a valid `YYYY-MM-DD` prefix counts; anything else is no date.
 *
 * Execution flow:
 * 1. Take the first ten characters, check the shape and that it is a real date.
 *
 * Failure cases:
 * - Returns null for a missing, malformed or impossible date.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function dateOnly(value: string | null | undefined): string | null {
  const day = value?.slice(0, 10) ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) return null;
  return Number.isNaN(Date.parse(`${day}T00:00:00Z`)) ? null : day;
}

/**
 * Business purpose: Make a value safe to place inside stored HTML so source text can never inject markup.
 *
 * Business rules:
 * - The five HTML-significant characters are replaced by entities.
 *
 * Execution flow:
 * 1. Replace each significant character.
 *
 * Failure cases:
 * - None thrown; text without special characters is returned unchanged.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#39;");
}
