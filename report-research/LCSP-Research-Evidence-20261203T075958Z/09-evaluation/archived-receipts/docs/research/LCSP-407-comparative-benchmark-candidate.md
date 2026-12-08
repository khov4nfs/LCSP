# LCSP-407 P12 — Controlled comparative benchmark candidate

Reuse checked-in P15 Vietnamese cohort and exact case fingerprints, P17 B1 fixed RAG, B2 fixed locate/analyze/verify over the same retrieval bundle, B4 existing native Root, B5 existing official HITL waiting/resume fixture separately. No production runtime change. B2 is a conservative fixed retrieval + two inference passes, not a reproduction of the software-repair paper.

Run from deepagents:
```sh
uv run pytest tests/test_comparative_p12.py tests/test_rag_baseline_b1.py -v
uv run python -m evals.cli comparative-p12 --output-dir evals/reports/p12-scripted-001 --trials 3 --k 1 3 5
```

Pilot: up to 29 INITIAL cases * 3 arms * 3 trials = 261 intended no-HITL logical trials; B5 separately has 1 case, 3 trials, 2 stages (6 stage observations). Actual eligible inventory is determined by the frozen case filter. Do not claim 270 paired trials; the original 30th pilot case requires HITL. Fixtures are documentary and proposed labels, not independent reviewed legal gold.

The report binds P14 manifests and trace digests, rejects pin or inventory mismatch, retains all paired outcomes, reports seeded-label diagnostic confusion/F1, FP/FN, evidence matches, pass^k with eligible counts, latency, failure, and separates DEV/HOLDOUT and task category. No physical token/cost claims. P14 strict pass includes lifecycle differences; no-HITL baseline verdict/evidence matches should be interpreted separately. Scripted B4 uses its own behavioral state machine; it is not the same model as scripted B1/B2.

## Remaining acceptance gates

- Run actual scoped regression and CI; connector-only edit has not executed pytest.
- Independent Vietnamese-law reviewed gold remains empty at the inspected base.
- Implement a common governed provider admission, resource ceilings, token/cost receipt and model settings boundary across B1/B2/B4, validate actual physical parity and prevent gold leakage at the model-input boundary. LIVE is intentionally rejected by P12 and B2 until this exists.
- Complexity strata beyond current documentary task category need a frozen reviewed taxonomy; do not invent results or hide negative controls.
- Execute paired independent live trials only when authorized, report reviewed F1/evidence and costs, and draw conclusions (including negative results). No quality or acceptance claim from this candidate.
