"""Value-only detectors used by the native model PII middleware."""
import json
import re

from langchain.agents.middleware.pii import PIIMatch, detect_email

from middleware.redaction import GENERIC_ASSIGNMENT_PATTERN

# Match complete JSON escape tokens, including escaped backslashes, so detection
# can read the decoded text while returning offsets into the original envelope.
_JSON_ESCAPE = re.compile(r'\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4})')
_JSON_STRING = re.compile(r'"(?:[^"\\]|\\.)*"')


def detect_emails_preserving_json(text: str) -> list[PIIMatch]:
    """Business purpose: Redact email addresses without corrupting source evidence envelopes.

    Business rules:
    - Use the native email detector on plain text and logical JSON characters.
    - A redaction targeting an encoded character must replace the entire JSON escape.
    Execution flow:
    1. Identify valid JSON with escapes and map decoded character positions to serialized offsets.
    2. Detect addresses on the decoded view and return spans against the original text.
    Failure cases:
    - Non-JSON text uses the native detector without JSON interpretation.
    Side effects:
    - Pure span detection, with no change to evidence or checkpoint metadata.
    """
    if "\\" not in text or not text.lstrip().startswith(("{", "[", '"')):
        return detect_email(text)
    try:
        json.loads(text)
    except ValueError:
        return detect_email(text)

    # A serialized newline before a decorator looks like an email local part.
    # Decode complete escapes for detection and map matches back without splitting an escape.
    parts: list[str] = []
    offsets: list[int] = []
    cursor = 0
    for escape in _JSON_ESCAPE.finditer(text):
        parts.extend((text[cursor : escape.start()], json.loads(f'"{escape.group()}"')))
        offsets.extend(range(cursor, escape.start() + 1))
        cursor = escape.end()
    parts.append(text[cursor:])
    offsets.extend(range(cursor, len(text) + 1))

    matches = detect_email("".join(parts))
    for match in matches:
        match["start"], match["end"] = offsets[match["start"]], offsets[match["end"]]
        match["value"] = text[match["start"] : match["end"]]
    return matches


# Require a country prefix in unlabelled prose; local numbers need an explicit phone field.
_INTERNATIONAL_PHONE = re.compile(r"(?<![\w])\+[1-9](?:[ ()-]*[0-9]){7,14}(?![ ()-]*[0-9])")
_LABELED_PHONE = re.compile(
    r"""(?:\b|\\[nrt])(?:phone(?:_number)?|mobile|tel(?:ephone)?|sdt|so_dien_thoai)\b(?:\\*["'])?\s*[:=]\s*\\*["'](?P<value>\+?[0-9][0-9 ()-]{6,24}[0-9])\\*["']""",
    re.IGNORECASE,
)
# Explicit credential families preserve snapshot tokens, integrity hashes and public keys.
_CREDENTIAL_SUFFIX = re.compile(r"(?:apikey|apitoken|personalaccesstoken|accesstoken|refreshtoken|sessiontoken|idtoken|clientsecret|webhooksecret|signingsecret|signingkey|encryptionkey|masterkey|credentialkekkeyring|passwordhash|apppassword|totpsecret|recoverycodes|connectionstring|databaseurl|rabbitmqurl)$", re.IGNORECASE)
_CREDENTIAL_EXACT = re.compile(r"^(?:pat|pwd|password|passwd|token|secret|credential|credentials|auth|authorization|cookie|setcookie|privatekey|dsn)$", re.IGNORECASE)
_CREDENTIAL_LITERAL = re.compile(
    r"""(?:\b|\\[nrt])(?P<field>[A-Za-z_][A-Za-z0-9_-]*)(?:\\*["'])?\s*[:=]\s*(?P<slashes>\\*)(?P<quote>["'])(?P<value>[^"\\'\r\n]*?)(?P=slashes)(?P=quote)"""
)

# Unquoted environment values require a full literal token, excluding dynamic function expressions.
_CREDENTIAL_UNQUOTED = re.compile(
    r"""(?:\b|\\[nrt])(?P<field>[A-Za-z_][A-Za-z0-9_-]*)\s*[:=]\s*(?P<value>[A-Za-z0-9._~+/=-]{12,})(?=$|[\s,;}\\])"""
)

# The existing pattern handles plain source. JSON excerpts escape their quotes, so
# preserve those separators while detecting the same credential value fields.
_ESCAPED_CREDENTIAL_ASSIGNMENT = re.compile(
    r"""(?:\b|\\[nrt])(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|key|token|secret|password|credential|auth)\b(?:\\*["'])?\s*[:=]\s*(?:\\*["'])?(?P<value>[A-Za-z0-9._~+/=-]{12,})""",
    re.IGNORECASE,
)


def detect_phone_numbers(text: str) -> list[PIIMatch]:
    """Business purpose: Hide supported telephone values before a model consumes source.
    Business rules:
    - Unlabelled international numbers and quoted phone-field values are eligible.
    - Preserve field names and line breaks; only values with eight to fifteen digits qualify.
    Execution flow:
    1. Collect international spans and labelled value spans.
    2. Validate digit counts and combine overlapping matches before native redaction.
    Failure cases:
    - Ambiguous unlabelled local numbers remain unchanged to avoid corrupting source constants.
    Side effects:
    - Pure span detection; neither reads files nor changes repository contents.
    """
    spans = [(m.start(), m.end()) for m in _INTERNATIONAL_PHONE.finditer(text)]
    spans.extend(m.span("value") for m in _LABELED_PHONE.finditer(text))
    found: list[PIIMatch] = []
    for start, end in sorted(set(spans)):
        value = text[start:end]
        if not 8 <= sum(character.isdigit() for character in value) <= 15:
            continue
        # Both patterns can see the same number. The native strategy needs disjoint spans.
        if found and start < found[-1]["end"]:
            continue
        found.append({"type": "phone_number", "value": value, "start": start, "end": end})
    return found


def detect_credential_values(text: str) -> list[PIIMatch]:
    """Business purpose: Hide known credential assignments without deleting surrounding code.
    Business rules:
    - Match explicit credential families in plain source, environment assignments and JSON excerpts.
    - Redact only the captured value and preserve its surrounding field and separators.
    Execution flow:
    1. Locate JSON string boundaries when the input is a serialized envelope.
    2. Find credential assignments and return native PII spans for their value group.
    Failure cases:
    - Dynamic expressions, unknown aliases and complex escaped literal contents remain outside the detector.
    Side effects:
    - Pure detection with no changes to evidence, source files or credential storage.
    """
    # A source excerpt ending in `token:` must not turn the closing JSON quote
    # into the opening quote of a credential that spans the next field separator.
    json_strings = None
    if text.lstrip().startswith(("{", "[", '"')):
        try:
            json.loads(text)
        except ValueError:
            pass
        else:
            json_strings = [match.span() for match in _JSON_STRING.finditer(text)]

    # Both representations may detect one assignment; emit each value span once.
    matches = {
        match.span("value"): match.group("value")
        for pattern in (GENERIC_ASSIGNMENT_PATTERN, _ESCAPED_CREDENTIAL_ASSIGNMENT)
        for match in pattern.finditer(text)
    }
    # Match complete aliases and only their literal values; separators stay parseable.
    for match in (match for pattern in (_CREDENTIAL_LITERAL, _CREDENTIAL_UNQUOTED) for match in pattern.finditer(text)):
        field = re.sub(r"[_-]", "", match.group("field"))
        if _CREDENTIAL_EXACT.fullmatch(field) or _CREDENTIAL_SUFFIX.search(field):
            if json_strings is not None and "quote" in match.groupdict() and not any(
                start < match.start("value") <= match.end("value") < end for start, end in json_strings
            ):
                continue
            matches[match.span("value")] = match.group("value")
    # A legacy pattern can match the prefix of a quoted cookie. Keep the enclosing span only.
    ordered = sorted(matches.items(), key=lambda item: (item[0][0], -item[0][1]))
    matches = {}
    for span, value in ordered:
        if not any(start <= span[0] and span[1] <= end for start, end in matches):
            matches[span] = value
    return [
        {"type": "credential_assignment", "value": value, "start": start, "end": end}
        for (start, end), value in sorted(matches.items())
    ]
