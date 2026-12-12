"""Local deterministic privacy rules; no external model or service is used."""
import re
import base64
import binascii
from langchain.agents.middleware.pii import PIIMatch

# Qualified aliases preserve generic source names, network addresses and legal dates.
PERSONAL_FIELD = re.compile(r"^(?:fullName|firstName|lastName|customerName|patientName|employeeName|homeAddress|streetAddress|mailingAddress|customerAddress|residentialAddress|dateOfBirth|birthDate|dob|identityNumber|nationalId|cccd|cmnd|passportNumber|bankAccountNumber|iban|creditCardNumber|paymentCardNumber|hoTen|diaChiNha|ngaySinh|soCCCD|soCMND|soHoChieu|soTaiKhoanNganHang)$", re.I)
_LITERAL = re.compile(r"""(?:\b|\\[nrt])(?P<field>[A-Za-z_][A-Za-z0-9_-]*)(?:\\*["'])?\s*[:=]\s*(?P<slashes>\\*)(?P<quote>["'])(?P<value>(?:\\+u[0-9A-Fa-f]{4}|[^"\\'\r\n])*?)(?P=slashes)(?P=quote)""")
_NUMERIC = re.compile(r"""(?:\b|\\[nrt])(?:cccd|cmnd|identity[_-]?number|national[_-]?id|bank[_-]?account[_-]?number|so[_-]?cccd|so[_-]?cmnd|so[_-]?tai[_-]?khoan[_-]?ngan[_-]?hang)(?:\\*["'])?\s*[:=]\s*(?P<value>[0-9]{6,34})(?=$|[\s,;}\\])""", re.I)
_LABELLED = re.compile(r"(?:CCCD|CMND|hộ\s+chiếu|passport|tài\s+khoản\s+ngân\s+hàng|bank\s+account)\s*[:=]\s*(?P<value>[A-Z0-9]{6,34})\b", re.I)
_CREDENTIAL_FORMS = (
    re.compile(r"\b(?P<value>Basic\s+[A-Za-z0-9+/]{8,}={0,2})", re.I),
    re.compile(r"\b(?P<value>github_pat_[A-Za-z0-9_]{20,})\b", re.I),
    re.compile(r"""[?&](?:x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|sig|signature|access_token|refresh_token)=(?P<value>[^&\s#"'\\]+)""", re.I),
)


def detect_additional_private_values(text: str) -> list[PIIMatch]:
    """Business purpose: Hide named personal values and additional credentials before model disclosure.
    Business rules:
    - Match explicit aliases and labelled values; preserve generic source metadata.
    Execution flow: 1. Collect known literal and credential spans. 2. Return disjoint native PII matches.
    Failure cases:
    - Unlabelled prose, dynamic expressions and complex escaping remain unsupported.
    Side effects:
    - Pure local detection; neither changes originals nor contacts services.
    """
    spans = [m.span("value") for m in _LITERAL.finditer(text)
             if PERSONAL_FIELD.fullmatch(re.sub(r"[_-]", "", m.group("field")))]
    for pattern in (_LABELLED, *_CREDENTIAL_FORMS):
        for match in pattern.finditer(text):
            value = match.group("value")
            # Basic prose is not a credential unless Base64 decodes to user:password.
            if value.lower().startswith("basic ") and not _is_basic_credential(value):
                continue
            spans.append(match.span("value"))
    found = []
    for start, end in sorted(set(spans), key=lambda span: (span[0], -span[1])):
        # An enclosing named field already protects embedded credentials; never emit overlapping spans.
        if found and start < found[-1]["end"]:
            continue
        found.append({"type": "personal_data", "value": text[start:end], "start": start, "end": end})
    return found


def detect_numeric_personal_values(text: str) -> list[PIIMatch]:
    """Business purpose: Prevent numeric personal identifiers from reaching model inference.
    Business rules:
    - Block explicitly named unquoted identifiers because native text replacement breaks JSON numbers.
    Execution flow: 1. Match qualified numeric assignments. 2. Return spans to the native blocking policy.
    Failure cases:
    - The native caller raises PIIDetectionError for detected identity/account numbers before provider dispatch; unsupported field aliases remain undetected.
    Side effects:
    - Pure detection; the caller's block strategy stops disclosure without altering stored evidence.
    """
    return [{"type": "numeric_personal_data", "value": m.group("value"), "start": m.start("value"), "end": m.end("value")}
            for m in _NUMERIC.finditer(text)]


def _is_basic_credential(value: str) -> bool:
    """Business purpose: Avoid masking ordinary descriptions of Basic authentication.
    Business rules:
    - Require canonical Base64 with the credential colon; decoded data stays local.
    Execution flow: 1. Decode the candidate. 2. Check its separator and canonical representation.
    Failure cases:
    - Malformed Base64 and unrelated prose return false.
    Side effects:
    - Pure validation; no logging, authentication or network action.
    """
    encoded = value.split(None, 1)[1]
    try:
        decoded = base64.b64decode(encoded + "=" * (-len(encoded) % 4), validate=True)
    except (binascii.Error, ValueError):
        return False
    return b":" in decoded and base64.b64encode(decoded).decode().rstrip("=") == encoded.rstrip("=")
