"""Deterministic assembly of repository-owned instruction modules.

The inventory is the only selector. Existing paths remain generated mirrors for
legacy readers; neither a model nor customer data may select or include a file.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from runtime_instruction_bundle import RuntimeInstructionBundleError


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
    if verify_mirror and mirror.read_text(encoding="utf-8") != assembled:
        raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_MIRROR_DRIFT")
    return assembled
