"""Structured editor interface; this revision permits only a provider-free model rehearsal."""
from __future__ import annotations

import json

from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import Field

from harness_optimization.adaptive import RootGuidance, select_root_guidance
from harness_optimization.contracts import ResearchModel


class EditorProposal(ResearchModel):
    """Closed output contract: no instruction strings, scripts or policy changes."""

    guidance: tuple[RootGuidance, ...] = Field(max_length=3)


def propose_with_scripted_model(
    counts: dict[str, int], *, domain: bool, model: FakeListChatModel,
    prior_guidance: tuple[RootGuidance, ...] = (),
) -> tuple[RootGuidance, ...]:
    """Business purpose: Rehearse a structured model-backed proposal without exposing gold or traces.

    Business rules:
    - One provider-free model call at most; only the relevant editor's observed catalog IDs may be selected. Production and arbitrary provider models are not accepted.

    Execution flow:
    1. Derive the eligible IDs from validated aggregate DEV counts.
    2. Request a bounded JSON decision.
    3. Validate the output and reject unsupported changes.

    Failure cases:
    - Invalid model type, response size, JSON, duplicate or outside-scope IDs reject.

    Side effects:
    - One local scripted invocation, no external dispatch or persistence.
    """
    if type(model) is not FakeListChatModel:
        raise ValueError("HARNESS_EDITOR_PROVIDER_NOT_AUTHORIZED")
    eligible = select_root_guidance(counts, domain=domain)
    if not eligible:
        return ()
    response = model.invoke([
        SystemMessage(content=(
            "Select only eligible catalog IDs for this research editor. "
            "Return JSON with exactly one key, guidance, containing a list of IDs. "
            "Do not propose free-text instructions, tools, policy changes or legal conclusions."
        )),
        HumanMessage(content=json.dumps({
            "editor": "DOMAIN" if domain else "INVARIANT",
            "diagnostics": counts,
            "eligible": [item.value for item in eligible],
            "prior_candidate_hints": [item.value for item in eligible if item in prior_guidance],
        }, sort_keys=True)),
    ])
    if not isinstance(response.content, str) or len(response.content) > 512:
        raise ValueError("HARNESS_EDITOR_INVALID_RESPONSE")
    proposal = EditorProposal.model_validate_json(response.content)
    if (len(set(proposal.guidance)) != len(proposal.guidance)
            or not set(proposal.guidance) <= set(eligible)):
        raise ValueError("HARNESS_EDITOR_GUIDANCE_NOT_ELIGIBLE")
    # Canonical ordering avoids spurious version drift caused only by response order.
    return tuple(item for item in eligible if item in proposal.guidance)
