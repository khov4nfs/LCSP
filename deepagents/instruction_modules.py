"""Deterministic assembly of repository-owned instruction modules.

The inventory is the only selector. Registered outputs are generated mirrors;
neither a model nor customer data may select or include a file.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from runtime_instruction_bundle import RuntimeInstructionBundleError


def packaged_skill_mirror(root: Path, source_id: str) -> Path | None:
    """Business purpose: Resolve the packaged English mirror of a registered skill.

    Business rules:
    - Only canonical skill identities may own a packaged SKILL.md within their own directory.
    Execution flow:
    1. Check the skill identity and resolve the fixed package path within the source root.
    Failure cases:
    - A malformed or escaping skill identity fails closed.
    Side effects:
    - Resolves a path without reading or modifying its contents.
    """
    from instruction_source_inventory import safe_path

    if not source_id.startswith("skill."):
        return None
    name = source_id.removeprefix("skill.")
    if not name or name in {".", ".."} or "/" in name or "\\" in name:
        raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_DECLARATION_INVALID")
    # Bind the package to its own identity even when a symlink stays inside the source root.
    path = safe_path(root, f"skills/{name}/SKILL.md")
    if path != root.resolve() / "skills" / name / "SKILL.md":
        raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_PATH_INVALID")
    return path


def _unique_json_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    """Business purpose: Prevent duplicate keys from silently overriding instruction authority.

    Business rules:
    - Every JSON key has exactly one owner within its object.
    Execution flow:
    1. Convert ordered key/value pairs into a dictionary only when all keys are unique.
    Failure cases:
    - Duplicate keys raise a stable instruction format error.
    Side effects:
    - Pure validation; no file writes or runtime mutations.
    """
    result = dict(pairs)
    if len(result) != len(pairs):
        raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_JSON_DUPLICATE_KEY")
    return result


def compose_instruction_asset(
    root: Path, row: dict[str, Any], locale: str, *, mirror_key: str,
    verify_mirror: bool = True,
) -> str:
    """Business purpose: Resolve a registered instruction from its ordered source modules.

    Business rules:
    - Only inventory-listed paths inside the exact role and locale directory may participate.
    - Existing atomic entries retain their original path; composed entries must match their
      compatibility mirror exactly before a runtime or compiler can consume them.
    - No interpolation, dynamic inclusion, user input, or ordering by filesystem enumeration.
    - JSON catalog fragments must assemble into one nonempty object with unique keys.

    Execution flow:
    1. Resolve the registered mirror path and validate the declared module list.
    2. Read each nonempty UTF-8 module in inventory order and concatenate exact text.
    3. Verify the compatibility mirror when loading; return the assembled instruction.

    Failure cases:
    - Missing, duplicate, foreign, unsafe, empty or stale module/mirror assets fail closed.

    Side effects:
    - Reads local repository assets only; never writes or changes the instruction registry.
    """
    from instruction_source_inventory import safe_path

    if locale not in {"en", "vi"}:
        raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_LOCALE_INVALID")
    mirror = safe_path(root, row.get(mirror_key))
    field = "englishModules" if locale == "en" else "vietnameseModules"
    declared = row.get(field)
    if declared is None:
        return mirror.read_text(encoding="utf-8")
    identity = row.get("sourceId")
    if (
        not isinstance(identity, str) or not identity
        or "/" in identity or "\\" in identity or identity in {".", ".."}
        or not isinstance(declared, list) or not declared
        or any(not isinstance(item, str) for item in declared)
        or len(set(declared)) != len(declared)
    ):
        raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_DECLARATION_INVALID")

    # Resolve symlinks as well as lexical paths: an adjacent role or locale
    # cannot acquire authority by being referenced from another entry.
    owner = (root / "instructions" / "modules" / locale / identity).resolve()
    module_root = (root / "instructions" / "modules").resolve()
    if not owner.is_relative_to(module_root) or owner != module_root / locale / identity:
        raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_PATH_INVALID")
    parts = []
    resolved_paths: set[Path] = set()
    for relative in declared:
        path = safe_path(root, relative)
        if path.parent != owner or path.suffix != ".md" or path == mirror or path in resolved_paths:
            raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_PATH_INVALID")
        resolved_paths.add(path)
        try:
            content = path.read_text(encoding="utf-8")
        except (OSError, UnicodeError) as error:
            raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_MISSING_OR_INVALID") from error
        if not content.strip():
            raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_EMPTY")
        parts.append(content)
    assembled = "".join(parts)
    # Catalog fragments are exact ordered slices of a single JSON object. Parse
    # the complete object before accepting or regenerating any mirror.
    format_key = "englishModuleFormat" if locale == "en" else "vietnameseModuleFormat"
    module_format = row.get(format_key, "TEXT")
    if module_format == "JSON_OBJECT":
        try:
            parsed = json.loads(assembled, object_pairs_hook=_unique_json_object)
        except (ValueError, TypeError) as error:
            raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_JSON_INVALID") from error
        if not isinstance(parsed, dict) or not parsed:
            raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_JSON_INVALID")
    elif module_format != "TEXT":
        raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_FORMAT_INVALID")
    if verify_mirror:
        # Runtime, compiler and packaged skill loader must observe the same approved bytes.
        package = packaged_skill_mirror(root, identity) if locale == "en" else None
        for target in (mirror, package) if package is not None else (mirror,):
            if target.read_text(encoding="utf-8") != assembled:
                raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_MIRROR_DRIFT")
    return assembled
