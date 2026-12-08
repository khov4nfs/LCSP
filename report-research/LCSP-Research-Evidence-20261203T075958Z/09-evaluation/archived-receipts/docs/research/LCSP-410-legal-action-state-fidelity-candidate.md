# LCSP-410 — P04 legal action/state relation fidelity

## Scope and existing authority

The current claim schema already represents actor, modality, action, object, trigger, scope, qualifier, exception, temporalApplicability, typed directed relations and exact source support. Direct Draft shares modifiers across candidate obligations. The existing API/worker validators and reference binding own source integrity, not legal interpretation. No schema, migration, production authority or reference resolver was added.

## Candidate changes

- Align registered English prompts, Vietnamese source, legacy references and mixed-claims skill: ordered actions and resulting states, performance timing vs applicability vs legal effective date, split incompatible modifier scopes, pinned referring/target evidence, preserve ambiguity.
- Extend existing P05 XTRAREG scorer: detect surplus/unbound modifier rows and duplicate bindings, validate context spans independently of operative support, compare optional annotated qualifiers, and report grouped action/condition/temporal/reference error counts and paired deltas. Historical missing qualifier annotations remain unknown.
- Six unreviewed review candidates reference exact existing Vietnamese source excerpts, locators, page ranges and corpus hashes. They are review questions, not gold. Structural mutation tests use scripted claim records and cannot establish legal correctness.

## Verification and remaining acceptance

The source fixture and LCSP-402 ingestion receipt were inspected, not a fresh official PDF re-extraction or review. Both independently reviewed P15 and P05 gold remain unavailable in the inspected base (P15 overlay empty, P05 VN labels SEEDED_UNREVIEWED). Exact effective-date/related target closure and legal interpretation still require independent review. No claim of live model improvement.

Run from deepagents:
```sh
uv run pytest tests/test_p04_relation_fidelity.py tests/test_xtrareg_preparation_eval.py tests/test_semantic_closures.py -v
```

AC1 partial: guidance and structural diagnostics, no observed native model before/after. AC2 partial: existing provenance/validator authority retained; modifier support scored independently, but exact reference target and negative-path full chain runs still needed. AC3 pending: report dimensions implemented; no measured paired semantic fidelity or P05 non-regression results. Freeze admitted Vietnamese corpus, full reviewed source closure, model/prompt/skill versions, reviewed gold and split; run paired baseline/candidate preparation under authorized resources, compare failures by category, include costs and negative outcomes. Do not promote scripted fixtures or an unreviewed dataset to acceptance.
