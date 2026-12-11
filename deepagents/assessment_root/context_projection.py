"""Lossless request-local projection of repeated Root observations."""
from __future__ import annotations

import json
from collections import Counter
from collections.abc import Sequence
from hashlib import sha256

from langchain_core.messages import BaseMessage, ToolMessage

_DISCOVERY_KEYS = ("repositoryDiscovery", "repositoryDiscoveries")


def project_root_messages(messages: Sequence[BaseMessage]) -> list[BaseMessage]:
    """Business purpose: Reduce repeated immutable observations in Root inference.

    Business rules:
    - Only successful discovery, exact skill catalogs and hash-verified non-normative skills qualify;
      pins, coverage, facts, decisions, and tool-call identities remain intact.
    - A pointer must refer to a full earlier observation in this effective request.
    Execution flow:
    1. Walk the post-summarization messages in order and index full observations.
    2. Replace exact duplicates only when the replacement reduces request bytes.
    Failure cases:
    - Malformed, legacy pointer-only, changed, or ambiguous results remain full.
    Side effects:
    - Returns request-local copies; never mutates checkpoint state or artifacts.
    """
    projected: list[BaseMessage] = []
    seen: dict[tuple[str, str], str] = {}
    # A reused provider tool-call ID is ambiguous and cannot anchor a pointer.
    call_ids = Counter(m.tool_call_id for m in messages if isinstance(m, ToolMessage))
    for message in messages:
        projected.append(message)
        # Native compaction determines visibility; never consult a raw-history cutoff.
        if (
            not isinstance(message, ToolMessage)
            or message.name not in {"get_assessment_context", "list_assessment_skills", "load_assessment_skill"}
            or message.status != "success"
            or not isinstance(message.content, str)
            or not message.tool_call_id
            or call_ids[message.tool_call_id] != 1
        ):
            continue
        try:
            body = json.loads(message.content)
            if not isinstance(body, dict) or body.get("ok") is not True:
                continue
            if message.name == "get_assessment_context":
                fields = {key: body[key] for key in _DISCOVERY_KEYS if body.get(key) is not None}
                # Do not reuse across case revisions/scopes or chain historical pointers.
                if (
                    not fields
                    or any(isinstance(value, dict) and value.get("unchanged") is True for value in fields.values())
                    or not isinstance(body.get("pins"), dict)
                    or not body["pins"]
                    or body.get("caseRevision") is None
                    or not body.get("decisionScopeId")
                ):
                    continue
                identity = {"pins": body["pins"], "caseRevision": body["caseRevision"],
                            "decisionScopeId": body["decisionScopeId"], "discovery": fields}
            elif message.name == "list_assessment_skills":
                # Catalog metadata is non-normative; compare every entry and the
                # locale, and keep the original visible rather than chaining pointers.
                skills = body.get("skills")
                if (
                    body.get("locale") not in {"en", "vi"}
                    or not isinstance(skills, list)
                    or not skills
                    or any(
                        not isinstance(skill, dict)
                        or not isinstance(skill.get("name"), str)
                        or not isinstance(skill.get("when_relevant"), str)
                        for skill in skills
                    )
                ):
                    continue
                fields = {"skills": skills}
                identity = body
            else:
                instructions = body.get("instructions")
                # A receipt alone is not proof that the skill bytes remain visible.
                if (
                    not isinstance(instructions, str)
                    or body.get("authority") != "NON_NORMATIVE_INVESTIGATION_GUIDANCE"
                    or not body.get("name")
                    or not body.get("locale")
                    or sha256(instructions.encode("utf-8")).hexdigest() != body.get("contentSha256")
                ):
                    continue
                fields = {"instructions": instructions}
                identity = body
            key = (message.name, json.dumps(identity, sort_keys=True, ensure_ascii=False, allow_nan=False))
            anchor = seen.get(key)
            if anchor is None:
                seen[key] = message.tool_call_id
                continue
            for field in fields:
                body[field] = {"unchanged": True, "shownInToolCallId": anchor}
            replacement = json.dumps(body, ensure_ascii=False)
            # Preserve small observations where a pointer costs more than the original.
            if len(replacement.encode("utf-8")) < len(message.content.encode("utf-8")):
                projected[-1] = message.model_copy(update={"content": replacement})
        except (ValueError, TypeError, UnicodeError, RecursionError):
            # Unrecognized or non-serializable observations are not compression candidates.
            continue
    return projected
