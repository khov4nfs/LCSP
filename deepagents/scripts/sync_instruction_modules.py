"""Regenerate compatibility mirrors from the canonical ordered prompt modules.

Run from deepagents: uv run python -m scripts.sync_instruction_modules --check
Omit --check to regenerate mirrors after a reviewed module edit.
"""
from __future__ import annotations

import argparse
import json

from instruction_modules import compose_instruction_asset, packaged_skill_mirror
from instruction_source_inventory import INVENTORY, ROOT, safe_path
from runtime_instruction_bundle import RuntimeInstructionBundleError


def main() -> None:
    """Business purpose: Maintain byte-equivalent mirrors for existing instruction consumers.

    Business rules:
    - Only inventory-declared bilingual composed assets may be regenerated.
    - Validate all module paths and text before writing any compatibility mirror.
    Execution flow:
    1. Read the registered module declarations and assemble all declared mirrors.
    2. In check mode verify existing mirror equality, otherwise write the assembled text.
    Failure cases:
    - Missing, invalid or inconsistent declarations fail before writes.
    Side effects:
    - Check mode is read-only; regeneration changes only registered compatibility mirrors.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    rows = json.loads(INVENTORY.read_text(encoding="utf-8"))["entries"]
    pending = {}
    for row in rows:
        if "englishModules" not in row and "vietnameseModules" not in row:
            continue
        if not row.get("englishModules") or not row.get("vietnameseModules"):
            raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_BILINGUAL_PAIR_REQUIRED")
        for locale, mirror_key in (("en", "englishCandidatePath"), ("vi", "vietnameseSourcePath")):
            mirror = safe_path(ROOT, row[mirror_key])
            # The module assembler is the same implementation used by the runtime.
            if mirror in pending:
                raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_DUPLICATE_MIRROR")
            pending[mirror] = compose_instruction_asset(
                ROOT, row, locale, mirror_key=mirror_key, verify_mirror=args.check,
            )
            # The package view is generated from the same canonical English skill modules.
            package = packaged_skill_mirror(ROOT, row["sourceId"]) if locale == "en" else None
            if package is not None and package != mirror:
                if package in pending:
                    raise RuntimeInstructionBundleError("INSTRUCTION_MODULE_DUPLICATE_MIRROR")
                pending[package] = pending[mirror]
    if not args.check:
        for path, content in pending.items():
            # Why: Mirrors are verified byte-for-byte with `\n` across POSIX/Windows checkouts and skill equality tests.
            # How: Force LF (`newline="\n"`) when writing compatibility mirrors so Windows never introduces spurious CRLF diffs.
            path.write_text(content, encoding="utf-8", newline="\n")
    print(f"Validated {len(pending)} registered compatibility mirrors.")


if __name__ == "__main__":
    main()
