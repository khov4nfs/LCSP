# Detect AI output marking and rank Discovery ranges

## Summary

- Detect watermarking, content provenance, export metadata flags, and AI disclosures in supported source files. Use the existing `CONTROL` signal and put `TRANSPARENCY_MARKING` in its explanation. Keep earlier control categories ahead of marking when a line matches both.
- Normalize each source range once per matcher call. Rank direct matches by the sum of smoothed inverse rule frequencies, followed by path, line, and range ID. Give use-case-only ranges a score of zero.
- Keep all supporting ranges available to coverage checks and per-range rule relevance. When more than 1,000 qualify, return the highest-ranked 1,000 references. Order supporting use-case IDs consistently across range input permutations. Candidate state and assessment authorization retain their existing logic.
- Require the current scanner signature when Assessment Root reuses Discovery from the API. A signature mismatch follows the normal scan and submission path, and historical artifacts remain available by their record IDs.

## Performance

Three uncached scans per local directory. Inputs were the working directories at the baseline and final implementation checkpoints, which include the added fixtures and tests after the change.

| Directory | Before median (ms) | After median (ms) | Increase | Ranges before | Ranges after |
|---|---:|---:|---:|---:|---:|
| `apps/web` | 2,887 | 3,004 | 4.1% | 1,151 | 1,151 |
| `apps/api` | 4,730 | 4,822 | 1.9% | 3,467 | 3,487 |
| `deepagents` | 6,584 | 6,787 | 3.1% | 3,938 | 3,984 |

All three scanner medians meet the 10% threshold. The matcher benchmark test with 100 rules and 4,000 ranges measured 4,312 ms before caching. With caching, single schema normalization, and ranking, the full Jest case took 1,345 ms and passed its 1,500 ms matcher assertion. The benchmark uses synthetic rule hints and replicated fixture ranges. The planning replica measured 3,288 ms to 108 ms at 100 × 3,934 and 1,455 ms to 75 ms at 50 × 3,467. The Jest case also exercises the actual schema validation and artifact digest.

The matcher runs once per artifact through `saveAuthorizedInTx`. This runs inside the caller's Prisma transaction when a worker submits Discovery, a pre-scope run completes, or accepting an interview fact refreshes the recommendations. Summary and detail reads project the stored artifact.

## Verification

- The media and chat fixtures cover seven labeled marking locations. All seven rank in the top ten for their rule when each repository has 200 synthetic audit and retention distractors. Existing scanner corpus assertions required no updates.
- The scanner and Root regression tests verify both reuse paths. A valid old sandbox artifact is replaced after a scan, and Root scans when an API summary has an old or missing signature.
- Scoped Python suites passed 322 tests. Scoped API suites passed 65 tests. The business-logic documentation gate, its five tests, and the contract literal scan passed.
- The repository typecheck passed with a 3,200 MB Node heap after regenerating stale ignored Next.js route types from the current source.
- Ruff passes on the new Python files and reports no additional diagnostics in edited Python files. The repository-wide Ruff run and scoped Bandit and Vulture checks report existing findings. Graphify was unavailable in the local environment.
