"""Write an offline discovery artifact for a pinned fixture or local checkout."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

from tools.common.capabilities.platform.repository_scanner import (
    scan_repository_discovery,
)


def _main() -> None:
    """Business purpose:
    Export the production scanner's Discovery artifact for local verification.

    Business rules:
    - Discover only the supplied directory and bind the artifact to the supplied repository and commit.
    - Preserve the scanner's metadata-only output for consumers of the worker contract.

    Execution flow:
    1. Validate the source directory and commit argument.
    2. Scan the directory and serialize the resulting artifact as UTF-8 JSON.

    Failure cases:
    - Invalid arguments, scan errors, and output write errors terminate with a nonzero exit code.

    Side effects:
    - Reads local source through the scanner and writes the artifact to the caller's output path.
    """
    # Pass the caller's pins through the production scanner so the dump exercises the real contract.
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo_dir", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--repository-id", required=True)
    parser.add_argument("--commit-sha", required=True)
    args = parser.parse_args()
    if not args.repo_dir.is_dir() or not re.fullmatch(r"[0-9a-fA-F]{40}", args.commit_sha):
        parser.error("repo_dir must exist and commit-sha must contain 40 hex digits")
    discovery = scan_repository_discovery(
        args.repo_dir, repository_id=args.repository_id, commit_sha=args.commit_sha
    )
    args.output.write_text(json.dumps(discovery, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    _main()
