"""Content-addressed research registry; deliberately no active production pointer."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

from pydantic import Field

from evals.run_manifest import save_runtime_manifest, stable_hash
from harness_optimization.contracts import Digest, ResearchModel

GuidanceId = Literal["root_evidence", "root_hitl", "root_applicability",
                     "preparation_atomic", "preparation_actor", "preparation_exception",
                     "preparation_entailment", "preparation_scope",
                     "root_component_skills", "root_component_subagent",
                     "root_component_tool_guidance", "root_component_delegation",
                     "root_component_memory", "root_component_planning",
                     "root_component_root_invariant", "root_component_root_domain",
                     "preparation_component_invariant", "preparation_component_domain",
                     "preparation_component_skills", "preparation_component_claim_author"]


class ResearchVersion(ResearchModel):
    """Only catalog IDs, bundle digests and comparison pins are persisted."""

    component: Literal["ASSESSMENT_ROOT", "RULE_SET_PREPARATION"]
    base_bundle: Digest
    resolved_bundle: Digest
    guidance: tuple[GuidanceId, ...] = Field(max_length=8)
    common_pins: Digest
    parent: Digest | None = None
    status: Literal["RESEARCH_ONLY"] = "RESEARCH_ONLY"


class DiagnosticLesson(ResearchModel):
    """Candidate lesson references evidence without customer content or raw traces."""

    version: Digest
    guidance: GuidanceId
    evidence: Digest
    common_pins: Digest
    status: Literal["CANDIDATE"] = "CANDIDATE"
    scope: Literal["PUBLIC_DEV_DIAGNOSTIC"] = "PUBLIC_DEV_DIAGNOSTIC"


class ResearchRegistry:
    """Local immutable evidence library; not exposed to agent tools or production."""

    def __init__(self, directory: Path) -> None:
        self.directory = directory

    def put_version(self, version: ResearchVersion) -> str:
        """Business purpose: Persist one reproducible research version.

        Business rules:
        - Parents must be present and match component, baseline and pins.

        Execution flow:
        1. Verify catalog scope and parent.
        2. Persist canonical immutable record.

        Failure cases:
        - Conflicting parent, duplicate guidance or wrong component rejects.

        Side effects:
        - Writes one exclusive metadata file; never activates instructions.
        """
        # Revalidate at the persistence boundary even for callers using model_copy(update=...).
        version = ResearchVersion.model_validate(version.model_dump(mode="json"))
        if version.parent is None and (version.guidance or version.base_bundle != version.resolved_bundle):
            raise ValueError("HARNESS_REGISTRY_BASELINE_REQUIRED")
        prefix = "root_" if version.component == "ASSESSMENT_ROOT" else "preparation_"
        if len(set(version.guidance)) != len(version.guidance) or any(
            not item.startswith(prefix) for item in version.guidance
        ):
            raise ValueError("HARNESS_REGISTRY_GUIDANCE_SCOPE")
        if version.parent is not None:
            parent = self.get_version(version.parent)
            if (parent.component, parent.base_bundle, parent.common_pins) != (
                version.component, version.base_bundle, version.common_pins
            ):
                raise ValueError("HARNESS_REGISTRY_PARENT_MISMATCH")
        payload = version.model_dump(mode="json")
        identity = stable_hash(payload)
        save_runtime_manifest(self.directory / "versions" / (identity + ".json"),
                              {**payload, "manifestSha256": identity})
        return identity

    def get_version(self, identity: str) -> ResearchVersion:
        """Business purpose: Resolve an exact research version for replay or baseline fallback.

        Business rules:
        - Identity must be a lowercase SHA-256 and match immutable bytes.

        Execution flow:
        1. Validate identifier.
        2. Load and hash record.
        3. Validate schema.

        Failure cases:
        - Missing, tampered or malformed records reject before replay.

        Side effects:
        - Reads only metadata under the registry directory.
        """
        if len(identity) != 64 or any(char not in "0123456789abcdef" for char in identity):
            raise ValueError("HARNESS_REGISTRY_INVALID_ID")
        path = self.directory / "versions" / (identity + ".json")
        data = json.loads(path.read_text(encoding="utf-8"))
        if data.pop("manifestSha256", None) != identity or stable_hash(data) != identity:
            raise ValueError("HARNESS_REGISTRY_TAMPER")
        return ResearchVersion.model_validate(data)

    def put_lesson(self, lesson: DiagnosticLesson) -> str:
        """Business purpose: Retain a candidate experience tied to its research version.

        Business rules:
        - No free text; guidance and common pins must match the stored version.

        Execution flow:
        1. Resolve referenced version.
        2. Check scope.
        3. Persist immutable record.

        Failure cases:
        - Foreign version or conflicting guidance/pins rejects.

        Side effects:
        - Writes metadata only; no verified memory or production publication.
        """
        lesson = DiagnosticLesson.model_validate(lesson.model_dump(mode="json"))
        version = self.get_version(lesson.version)
        if lesson.guidance not in version.guidance or lesson.common_pins != version.common_pins:
            raise ValueError("HARNESS_REGISTRY_LESSON_MISMATCH")
        payload = lesson.model_dump(mode="json")
        identity = stable_hash(payload)
        save_runtime_manifest(self.directory / "lessons" / (identity + ".json"),
                              {**payload, "manifestSha256": identity})
        return identity


    def get_lesson(self, identity: str) -> DiagnosticLesson:
        """Business purpose: Resolve an immutable candidate experience for future research.

        Business rules:
        - Validate both the lesson content hash and its referenced research version.
        - Candidate experience is not independent legal review or production authority.

        Execution flow:
        1. Validate the digest-shaped key and load the exact local record.
        2. Verify the canonical hash and validate the closed lesson schema.
        3. Verify that guidance and comparison pins belong to its research version.

        Failure cases:
        - Missing, tampered or incompatible records fail closed before reuse.

        Side effects:
        - Reads bounded candidate metadata without modifying the registry.
        """
        if len(identity) != 64 or any(char not in "0123456789abcdef" for char in identity):
            raise ValueError("HARNESS_REGISTRY_INVALID_ID")
        path = self.directory / "lessons" / (identity + ".json")
        data = json.loads(path.read_text(encoding="utf-8"))
        if data.pop("manifestSha256", None) != identity or stable_hash(data) != identity:
            raise ValueError("HARNESS_REGISTRY_TAMPER")
        lesson = DiagnosticLesson.model_validate(data)
        version = self.get_version(lesson.version)
        if lesson.guidance not in version.guidance or lesson.common_pins != version.common_pins:
            raise ValueError("HARNESS_REGISTRY_LESSON_MISMATCH")
        return lesson

    def matching_lessons(self, baseline: ResearchVersion) -> tuple[DiagnosticLesson, ...]:
        """Business purpose: Retrieve bounded past experience for the same research environment.

        Business rules:
        - Only exact component, original instruction bundle and common pin matches are eligible.
        - Every lesson must remain candidate-only and must pass content and version verification.
        - Read at most 1000 records and return at most 32 distinct guidance/evidence pairs.

        Execution flow:
        1. Check the lesson directory and bound the number of records inspected.
        2. Verify each lesson and match its research version against the supplied baseline.
        3. Return deterministic, deduplicated metadata without source text or labels.

        Failure cases:
        - Invalid or excessively large registry input fails closed instead of silently ignoring evidence.

        Side effects:
        - Reads local records only; nothing is activated, promoted or written.
        """
        directory = self.directory / "lessons"
        if not directory.exists():
            return ()
        from itertools import islice

        paths = sorted(islice(directory.glob("*.json"), 1001))
        if len(paths) > 1000:
            raise ValueError("HARNESS_REGISTRY_SCAN_LIMIT")
        result: dict[tuple[str, str], DiagnosticLesson] = {}
        for path in paths:
            lesson = self.get_lesson(path.stem)
            version = self.get_version(lesson.version)
            if (version.component, version.base_bundle, lesson.common_pins) == (
                baseline.component, baseline.base_bundle, baseline.common_pins,
            ):
                result.setdefault((lesson.guidance, lesson.evidence), lesson)
        return tuple(result.values())[:32]
