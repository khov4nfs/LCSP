// Explicit personal-data aliases avoid erasing generic code names, network addresses or legal dates.
const PERSONAL_FIELD =
  /^(?:fullName|firstName|lastName|customerName|patientName|employeeName|homeAddress|streetAddress|mailingAddress|customerAddress|residentialAddress|dateOfBirth|birthDate|dob|identityNumber|nationalId|cccd|cmnd|passportNumber|bankAccountNumber|iban|creditCardNumber|paymentCardNumber|hoTen|diaChiNha|ngaySinh|soCCCD|soCMND|soHoChieu|soTaiKhoanNganHang)$/i;
const PERSONAL_LITERAL =
  /(?:\b|\\[nrt])([A-Za-z_][A-Za-z0-9_-]*)(?:\\*["'])?\s*[:=]\s*(\\*)(["'])((?:\\+u[0-9A-Fa-f]{4}|[^"\\'\r\n])*?)\2\3/g;
const NUMERIC_PERSONAL =
  /(?:\b|\\[nrt])((?:cccd|cmnd|identity[_-]?number|national[_-]?id|bank[_-]?account[_-]?number|so[_-]?cccd|so[_-]?cmnd|so[_-]?tai[_-]?khoan[_-]?ngan[_-]?hang))(?:\\*["'])?\s*[:=]\s*([0-9]{6,34})(?=$|[\s,;}\\])/gi;
// Labels qualify ambiguous numbers. These are shape rules, not document authenticity checks.
const LABELLED_IDENTIFIER =
  /((?:CCCD|CMND|hộ\s+chiếu|passport|tài\s+khoản\s+ngân\s+hàng|bank\s+account)\s*[:=]\s*)([A-Z0-9]{6,34})\b/gi;
const BASIC_AUTH = /\bBasic\s+[A-Za-z0-9+/]{8,}={0,2}/gi;
const FINE_GRAINED_PAT = /\bgithub_pat_[A-Za-z0-9_]{20,}\b/gi;
// Preserve URL routing and non-sensitive parameters; remove reusable signing credentials.
const SIGNED_QUERY =
  /([?&](?:x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|sig|signature|access_token|refresh_token)=)[^&\s#"'\\]+/gi;

/**
 * Business purpose: Classify explicitly named personal values before disclosure.
 * Business rules: Generic name/address fields and unrelated dates remain usable for source analysis.
 * Execution flow: 1. Normalize separators. 2. Match the bounded alias inventory.
 * Failure cases: Unknown aliases and unlabelled natural-language PII remain undetected.
 * Side effects: Pure classification without storage or network access.
 */
export function isPersonalDataField(field: string): boolean {
  return PERSONAL_FIELD.test(field.replace(/[_-]/g, ""));
}

/**
 * Business purpose: Remove additional labelled PII and recognizable credential forms locally.
 * Business rules: Preserve source separators and URL structure; numeric field replacements remain valid JSON.
 * Execution flow: 1. Redact named literals and numbers. 2. Redact labelled identifiers and known credentials.
 * Failure cases: Complex escaped literals, arbitrary prose and unsupported encodings remain outside coverage.
 * Side effects: Pure text projection; originals and integrity hashes are untouched.
 */
export function redactAdditionalPrivacyText(text: string): string {
  return text
    .replace(
      PERSONAL_LITERAL,
      (match, field: string, slash: string, quote: string, value: string) => {
        if (!isPersonalDataField(field)) return match;
        const suffix = slash.length + quote.length;
        return (
          match.slice(0, -suffix - value.length) +
          "[REDACTED_PERSONAL_DATA]" +
          match.slice(-suffix)
        );
      },
    )
    .replace(NUMERIC_PERSONAL, (match, _field: string, value: string) => {
      // Quoted JSON keys need a quoted replacement; source text inside JSON already has its own quotes.
      const delimiter = match.match(/(\\*)(["'])\s*[:=]/);
      const quote = delimiter ? delimiter[1] + delimiter[2] : "";
      return (
        match.slice(0, -value.length) +
        quote +
        "[REDACTED_PERSONAL_DATA]" +
        quote
      );
    })
    .replace(LABELLED_IDENTIFIER, "$1[REDACTED_PERSONAL_DATA]")
    .replace(BASIC_AUTH, (value) =>
      isBasicCredential(value) ? "[REDACTED]" : value,
    )
    .replace(FINE_GRAINED_PAT, "[REDACTED]")
    .replace(SIGNED_QUERY, "$1[REDACTED]");
}

/**
 * Business purpose: Distinguish Basic credentials from ordinary authentication documentation.
 * Business rules: Require canonical Base64 containing the username/password separator; never log decoded bytes.
 * Execution flow: 1. Decode the candidate locally. 2. Check canonical encoding and the colon separator.
 * Failure cases: Invalid or unrelated text remains unchanged.
 * Side effects: Pure local validation; no authentication or network request occurs.
 */
function isBasicCredential(value: string): boolean {
  const encoded = value.replace(/^Basic\s+/i, "");
  const bytes = Buffer.from(encoded, "base64");
  return (
    bytes.includes(58) &&
    bytes.toString("base64").replace(/=+$/, "") === encoded.replace(/=+$/, "")
  );
}
