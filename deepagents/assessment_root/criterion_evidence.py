"""Bounded candidate projection for pinned criterion reads."""

import json
import re
from typing import Any


def criterion_evidence_packet(
    rule: dict[str, Any], rows: list[dict[str, Any]], *, max_bytes: int = 1650,
) -> dict[str, Any]:
    """Business purpose: Bring relevant accepted evidence to Root beside the pinned rule.

    Business rules:
    - The caller supplies fresh evidence within the current assessment and repository pins.
    - Storage and transport need distinct source leads. Lexical matches are navigation hints. They do not assert criterion entailment or reuse an earlier verdict.
    - Each receipt is included once, even if several criteria may use it.
    - Allocate space to matching complete receipts across criteria before adding supporting evidence.
    Execution flow:
    1. Project source coordinates, concise image observations, and search scope and query previews.
    2. Rank by criterion cues and reserve a matching receipt per criterion within the shared byte budget.
    3. Fill the remaining space with supporting evidence and attach exact accepted IDs.
    Failure cases:
    - Unmatched records stay available through the ordinary context tools.
    Side effects:
    - Read-only projection without model calls or domain writes.
    """
    candidates = []
    for row in rows:
        if row.get("state") != "ACCEPTED" or not row.get("evidenceId"):
            continue
        payload = row["payload"]
        kind = row["type"]
        if kind == "REPOSITORY_SOURCE":
            item = {key: payload[key] for key in ("path", "startLine", "endLine") if key in payload}
        elif kind == "OCI_ARTIFACT":
            item = {"imageDigest": payload["imageDigest"], "platform": payload["platform"], "targets": [
                {key: target[key] for key in (
                    "target", "packageCount", "packagesDeclaringLicense", "packagesWithDirectNotice",
                    "noticeFileCount",
                ) if key in target} | {"samples": [
                    {key: sample.get(key) for key in ("name", "version", "license")}
                    | {"directNoticeCount": len(sample.get("directNotices", {}))}
                    for sample in target.get("sampledPackages", [])[:2]
                ]}
                for target in payload["observations"]
            ]}
        elif kind == "SEARCH_COVERAGE":
            scopes = payload.get("scopes", [])
            queries = payload.get("queries", [])
            if not scopes or payload.get("knownGaps") != [] or any(query.get("truncated") for query in queries):
                continue
            # A directory path alone may hide the searched concept. Mark the preview
            # bounds so Root only claims coverage for the investigation it can verify.
            item = {
                "scopes": [scope["path"] for scope in scopes[:8]],
                "scopeCount": len(scopes),
                "queryPreview": [query["query"][:120] for query in queries[:3] if query.get("query")],
                "queryCount": len(queries),
            }
        elif kind == "HUMAN_ANSWER":
            item = {"answer": str(payload.get("answer") or "")[:300]}
        else:
            continue
        projected = {"type": kind, **item}
        terms = set(re.findall(r"[^\W\d_]{3,}", json.dumps(item, ensure_ascii=False).casefold()))
        if kind == "OCI_ARTIFACT":
            # Camel-case receipt fields are not natural-language criterion labels.
            if any("packagesDeclaringLicense" in target for target in item["targets"]):
                terms.update(("license", "licenses", "notice", "attribution", "packages"))
        candidates.append((row["evidenceId"], projected, terms))

    packet: dict[str, Any] = {"criteria": {}, "evidence": {}}
    rankings = {}
    for criterion in rule.get("criteria", []):
        criterion_id = criterion.get("criterionId")
        if not criterion_id:
            continue
        focus = f"{criterion_id} {criterion.get('investigationFocus') or ''}".casefold()
        cues = set(re.findall(r"[^\W\d_]{3,}", focus))
        # Shared "encryption" tokens rank storage helpers against a transit
        # criterion. Prefer the boundary's own vocabulary for source discovery.
        if "in-transit" in focus or "in transit" in focus or "kênh truyền" in focus:
            cues.discard("encryption")
            cues.update(("https", "tls", "ssl", "nginx", "ingress", "mtls", "transport"))
        elif "at-rest" in focus or "at rest" in focus or "kho lưu trữ" in focus:
            cues.update(("encrypter", "encrypt", "kms", "cipher", "storage"))
        if "giấy phép" in focus or "bản quyền" in focus:
            cues.add("license")
        if "ghi nhận" in focus or "thông báo" in focus:
            cues.add("notice")
        ranked = sorted(
            ((len(cues & terms), eid, item) for eid, item, terms in candidates if cues & terms),
            key=lambda match: (match[2]["type"] != "OCI_ARTIFACT", -match[0], match[1]),
        )
        packet["criteria"][criterion_id] = []
        rankings[criterion_id] = ranked

    # Reserve receipts across all criteria before optional evidence can exhaust the packet.
    for receipts_only in (True, False):
        for criterion_id, ranked in rankings.items():
            linked = packet["criteria"][criterion_id]
            if receipts_only:
                ranked = [match for match in ranked if match[2]["type"] == "SEARCH_COVERAGE"]
            for _, eid, item in ranked:
                if eid in linked:
                    continue
                new = eid not in packet["evidence"]
                packet["evidence"][eid] = item
                linked.append(eid)
                if len(json.dumps(packet, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > max_bytes:
                    linked.pop()
                    if new:
                        del packet["evidence"][eid]
                elif receipts_only or len(linked) == 4:
                    break
    return packet if packet["evidence"] else {}
