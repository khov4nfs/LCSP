"""Measure median offline scanner wall time for one or more local directories."""

from __future__ import annotations

import argparse
import statistics
import time
from pathlib import Path

from tools.common.capabilities.platform.repository_scanner import (
    scan_repository_discovery,
)


def _main() -> None:
    """Business purpose:
    Measure the wall-time cost of scanning local repository checkouts.

    Business rules:
    - Use the production scanner on each directory with fixed diagnostic pins and no cache reuse.
    - Report the median across the requested runs and the number of ranges in the last scan.

    Execution flow:
    1. Validate all directory arguments and the run count.
    2. Time complete scans and print a median for each directory.

    Failure cases:
    - Invalid arguments or a failed scan terminate the command with a nonzero exit code.

    Side effects:
    - Reads bounded local source through the scanner and prints diagnostics to stdout.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directories", nargs="+", type=Path)
    parser.add_argument("--runs", type=int, default=3)
    args = parser.parse_args()
    if args.runs < 1 or any(not directory.is_dir() for directory in args.directories):
        parser.error("each directory must exist and --runs must be positive")
    for directory in args.directories:
        samples = []
        range_count = 0
        # Reuse the same diagnostic pins and time complete, uncached scans; no repository code runs.
        for _ in range(args.runs):
            started = time.perf_counter()
            discovery = scan_repository_discovery(
                directory, repository_id="benchmark", commit_sha="0" * 40
            )
            samples.append((time.perf_counter() - started) * 1_000)
            range_count = len(discovery["sourceRanges"])
        print(f"{directory.resolve().name} median_ms={statistics.median(samples):.0f} ranges={range_count}", flush=True)


if __name__ == "__main__":
    _main()
