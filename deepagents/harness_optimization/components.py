"""Closed multi-component Harness² catalog for existing runtime instruction surfaces."""
from __future__ import annotations

import json
from dataclasses import dataclass, replace
from enum import StrEnum
from types import MappingProxyType

from evals.run_manifest import digest
from runtime_instruction_bundle import ApprovedEnglishRuntimeBundle, instruction_content_digest


class Component(StrEnum):
    """Independent intervention families, not executable extension capabilities."""

    SKILLS = "skills"
    SUBAGENT = "subagent"
    TOOL_GUIDANCE = "tool_guidance"
    DELEGATION = "delegation"
    MEMORY = "memory"
    PLANNING = "planning"
    PREPARATION_SKILLS = "preparation_skills"
    CLAIM_AUTHOR = "claim_author"
    ROOT_INVARIANT = "root_invariant"
    ROOT_DOMAIN = "root_domain"
    PREPARATION_INVARIANT = "preparation_invariant"
    PREPARATION_DOMAIN = "preparation_domain"


@dataclass(frozen=True)
class Append:
    entry: str
    text: str
    key: str | None = None


CATALOG = MappingProxyType({
    Component.ROOT_INVARIANT: (
        Append("assessment-root.system", "Trace evidence through relevant data flow and configuration before concluding a violation."),
        Append("assessment-root.system", "Reuse accepted facts and ask only for a material business fact the repository cannot show and the customer can plausibly know; decide every other judgment yourself and state the assumption. Before risk finalization, reason from accepted evidence; never ask customers to rate risk or confirm a supported conclusion."),
    ),
    Component.ROOT_DOMAIN: (
        Append("assessment-root.system", "Resolve the obligated actor, triggering conditions and statutory exceptions from the pinned legal source before deciding whether a rule applies. Distinguish unknown material facts from negative evidence; do not invent a violation."),
    ),
    Component.SKILLS: (
        Append("skill.assessment-system-boundaries",
               "For each important path, pair a reachable implementation observation with a contrary-path check. Distinguish unchecked edges from confirmed absence."),
        Append("skill.assessment-data-lifecycle",
               "Trace each relevant data category from ingress through transformations, storage, transfer and deletion. Identify external or configuration-dependent gaps without presuming a violation."),
        Append("skill.assessment-automated-outcomes",
               "Trace the actual decision and review path, including override and failure branches; distinguish an implemented mechanism from its operational use."),
        Append("skill.assessment-model-integrity",
               "Verify the observed inference entrypoint, model configuration and output mapping; report unreachable or test-only paths as limitations."),
        Append("skill.assessment-controls-and-claims",
               "Test safeguards against their actual call sites and contrary configuration; separate product claims from source-grounded evidence."),
        Append("runtime.skill-catalogs",
               " Prefer when a rule depends on reachable cross-component execution.", "assessment-system-boundaries"),
    ),
    Component.SUBAGENT: (
        Append("repository-researcher.system",
               "Before returning, distinguish direct reads from search leads and list one disconfirming path checked or the remaining bounded gap. Root retains all evidence acceptance and legal decisions."),
    ),
    Component.TOOL_GUIDANCE: (
        Append("framework.injected-policy",
               " Verify the exact pinned lines and their caller context; do not treat a path name or truncated read as proof.", "tool.read_file"),
        Append("assessment-tools.descriptions",
               " Narrow by observed symbol or path; read the pinned caller and target before using a search result as a lead.", "search_code_text"),
        Append("assessment-tools.descriptions",
               " Separate inspected scope, contrary paths and uninspected portions; retain truncation and error limitations.", "record_search_coverage"),
    ),
    Component.DELEGATION: (
        Append("framework.injected-policy",
               " For repository-researcher, delegate only a bounded unresolved technical question after initial reconnaissance. Include the selected-rule evidence need and competing hypothesis; avoid redundant child searches. Reconcile returned leads in Root.", "tool.task"),
    ),
    Component.MEMORY: (
        Append("framework.injected-policy",
               " Preserve exact references for accepted facts and evidence, unresolved material predicates, legal exceptions and contradictions. Keep summarized leads distinct from authority; use the preserved IDs directly and fetch only an item the summary lacks.", "summary_prompt"),
        Append("assessment-root.resume",
               "Before asking again, reconcile accepted fact references and current revisions; retain impact/exposure reasoning and contrary evidence; ask only a factual predicate that could change risk. Keep unresolved predicates distinct from remembered investigation hints."),
        Append("assessment-root.continuation",
               "Use previously verified evidence pointers only after checking the current authorized revision; preserve unresolved contradictions."),
        Append("assessment-tools.descriptions",
               " Query only for generic investigation methods, never identifiers, repository text or customer facts; do not treat a recalled method as proof.", "retrieve_shared_heuristics"),
    ),
    Component.PLANNING: (
        Append("framework.injected-policy",
               " Prioritize unresolved material predicates and evidence gaps; revise remaining steps after a bounded search fails. Do not mark unresolved legal facts complete.", "todo_system"),
    ),
    Component.PREPARATION_INVARIANT: (
        Append("preparation.common", "Resolve referenced provisions and applicable exceptions before drafting an obligation."),
        Append("preparation.authoring", "Separate independent duties while retaining source-grounded conditions."),
    ),
    Component.PREPARATION_DOMAIN: (
        Append("preparation.authoring", "Identify the obligated actor and triggering facts; require source entailment and distinguish verification artifacts from obligations."),
        Append("preparation.development-overlay", "Apply canonical development scope and preserve unresolved legal review."),
    ),
    Component.PREPARATION_SKILLS: (
        Append("skill.rule-preparation-material-context",
               "For each operative obligation, check whether a definition, exception or cross-reference changes the subject, trigger or effect. Preserve unresolved legal review."),
        Append("skill.rule-preparation-mixed-claims",
               "Separate independent obligations without losing a shared material modifier or source reference."),
        Append("skill.rule-preparation-actor-stage",
               "Resolve each addressee, action and condition from the operative source before classifying the relevant stage."),
        Append("skill.rule-preparation-scope-quality",
               "Keep source accounting and unresolved material scope explicit; never turn an investigation artifact into a statutory duty."),
    ),
    Component.CLAIM_AUTHOR: (
        Append("claim-author.system",
               "Within the assigned Article only, audit omitted material exceptions and distinguish operative obligations from context; leave unresolved source dependencies explicit rather than creating new duties."),
    ),
})

ROOT_COMPONENTS = (Component.SKILLS, Component.SUBAGENT, Component.TOOL_GUIDANCE,
                   Component.DELEGATION, Component.MEMORY, Component.PLANNING)
UNIFIED_ROOT_COMPONENTS = (Component.ROOT_INVARIANT, Component.ROOT_DOMAIN, *ROOT_COMPONENTS)
PREPARATION_COMPONENTS = (Component.PREPARATION_SKILLS, Component.CLAIM_AUTHOR)
UNIFIED_PREPARATION_COMPONENTS = (Component.PREPARATION_INVARIANT, Component.PREPARATION_DOMAIN, *PREPARATION_COMPONENTS)

# These are intentionally not mutable by an editor. The planning and delegation
# experiments touch only named descriptive JSON fields, never executable policy.
PROTECTED = ("legal_source_authority", "approved_rule_sets", "guardrails", "sandbox",
             "rbac_bola", "completion_gate", "model_routes", "budget_policy",
             "tool_schemas", "tool_implementations", "subagent_permissions",
             "memory_store_namespace", "review_signatures", "scripts", "plugins",
             "middleware", "gold_holdout")


def build_component_bundle(
    baseline: ApprovedEnglishRuntimeBundle, expected_digest: str,
    components: tuple[Component, ...], *, preparation: bool = False,
) -> ApprovedEnglishRuntimeBundle:
    """Business purpose: Materialize a bounded multi-component research instruction overlay.

    Business rules:
    - Only closed catalog IDs in the selected workflow are allowed; no caller-authored text.
    - JSON edits preserve every existing key and append only to the exact catalog field.
    - No tool, permission, source authority, policy implementation or filesystem mutation.

    Execution flow:
    1. Verify the baseline content digest and canonical component inventory.
    2. Resolve existing registered entries and append their checked-in guidance.
    3. Return a new immutable scoped bundle with exact content hashes.

    Failure cases:
    - Drift, duplicate or foreign components, missing entries or malformed JSON fields reject.

    Side effects:
    - Creates an in-memory bundle only; no production loading or provider dispatch.
    """
    allowed = UNIFIED_PREPARATION_COMPONENTS if preparation else UNIFIED_ROOT_COMPONENTS
    if instruction_content_digest(baseline) != expected_digest:
        raise ValueError("HARNESS_COMPONENT_BASELINE_DRIFT")
    if (len(set(components)) != len(components)
            or any(not isinstance(item, Component) or item not in allowed for item in components)):
        raise ValueError("HARNESS_COMPONENT_OUTSIDE_SCOPE")
    entries = dict(baseline.entries)
    for component in allowed:
        if component not in components:
            continue
        for edit in CATALOG[component]:
            old = entries[edit.entry]
            if edit.key is None:
                text = old.english_runtime + "\n\n" + edit.text
            else:
                data = json.loads(old.english_runtime)
                if not isinstance(data, dict) or not isinstance(data.get(edit.key), str):
                    raise ValueError("HARNESS_COMPONENT_JSON_FIELD_MISSING")
                data[edit.key] += "\n" + edit.text
                text = json.dumps(data, sort_keys=True, ensure_ascii=False)
            entries[edit.entry] = replace(old, english_runtime=text, english_runtime_sha256=digest(text))
    return replace(baseline, entries=MappingProxyType(entries))


def component_diff(
    baseline: ApprovedEnglishRuntimeBundle, candidate: ApprovedEnglishRuntimeBundle,
) -> dict[str, dict[str, str]]:
    """Business purpose: Describe exact changed runtime assets without exporting their contents.

    Business rules:
    - The candidate must preserve the complete registered inventory of instruction identities.

    Execution flow:
    1. Compare inventory keys and hash resolved text for each entry.
    2. Return only changed entries with baseline and candidate digests.

    Failure cases:
    - Added or removed instruction identities reject the comparison.

    Side effects:
    - Returns bounded provenance metadata without writing any source or instruction files.
    """
    if baseline.entries.keys() != candidate.entries.keys():
        raise ValueError("HARNESS_COMPONENT_INVENTORY_DRIFT")
    return {
        key: {"baseline": digest(baseline.instruction(key)), "candidate": digest(candidate.instruction(key))}
        for key in sorted(baseline.entries)
        if baseline.instruction(key) != candidate.instruction(key)
    }
