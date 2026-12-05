"""Execution-owned feature defaults; specialized operations override these at the call boundary."""

# These identities mirror the billing operation contract, not a guess based on a selected model or provider.
ROLE_FEATURES = {
    "root": "AGENT_MODEL",
    "assessment-root": "ASSESSMENT",
    "repository-researcher": "SOURCE_READER",
    "rule-set-preparation": "RULE_SET_PREPARATION",
    "claim-author": "RULE_SET_PREPARATION",
    "response-transform": "RESPONSE_TRANSFORM",
}


def feature_for_role(role: str) -> str:
    """Business purpose: Classify the known workflow owned by an execution role before model dispatch.
    Business rules:
    - Only declared workflow roles receive a specific feature; custom roles remain general agent calls.
    Execution flow: 1. Match the execution-owned role. 2. Return its default feature.
    Failure cases:
    - Unregistered role identities remain general agent calls; the resolver never asserts a specific workflow for them.
    Side effects:
    - Pure classification; no persistence or provider calls.
    """
    return ROLE_FEATURES.get(role, "AGENT_MODEL")
