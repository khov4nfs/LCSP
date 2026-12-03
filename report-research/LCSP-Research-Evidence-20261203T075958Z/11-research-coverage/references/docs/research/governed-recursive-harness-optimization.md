# Governed Recursive Harness Optimization for Legal Compliance Agents

## Scope and decision

Port the Propose–Probe–Compose research method, not the upstream executor or a new runtime. The existing native Deep Agents and LangGraph, production instruction inventory and legal-source/rule-set lifecycle remain authoritative. This change is an offline synthetic research foundation. No customer assessment, production prompt, model route, middleware, sandbox, legal source, approved rule or completion gate is changed.

## Executable foundation

The research package under `deepagents/harness_optimization` uses the existing canonical `evals.run_manifest.stable_hash`. It implements immutable content-addressed overlays, pinned execution configuration, a closed failure vocabulary, two catalog-based editors, four paired synthetic arms, selective composition, re-probe, baseline rollback, bounded executions and candidate-only experience. Catalog entries target existing instruction inventory identities. They are not loaded by production. The synthetic executor models the expected removal of failure categories; it is a control-flow test, **not a measurement of model behavior or legal quality**. Unknown guidance, arbitrary trace text and LIVE mode are not accepted by the research input schema. The experiment report records synthetic receipts; provider tokens, cost and latency are unknown rather than fabricated.

Run from `deepagents`: `uv run pytest tests/test_harness_optimization.py -v`.

## Architecture and integration boundary

Execution Harness stays unchanged. Improvement Harness operates only on public synthetic fixtures in this revision. The release status is unconditionally BLOCKED; no promotion API, production write path or provider adapter is supplied. Research version identity binds the baseline pins and resolved catalog text; runtime pinning across native checkpoint/resume is a subsequent integration requirement. An actual adapter must capture real model identity, prompt/skill/tool contents and immutable snapshots via the existing run-manifest machinery, not trust caller assertions.

Legal Preparation is the first live target, followed by applicability, repository retrieval, Assessment Root and HITL. Real editors must produce structured changes only within reviewed inventory targets; scripts, middleware, policy, source authority, permissions and completion controls are outside the mutation boundary. Model-facing DEV input must use the P12 evaluation boundary; HOLDOUT labels and independent scorer must remain in a separate trusted execution context. Do not pass raw customer traces or repository content to a shared improvement library. Candidate lessons here are local report records, not verified persistent memory.

## Evaluation and release

Reuse LCSP-402 official Vietnamese corpus, XTRAREG-VN, P12 comparative evaluation, P13 repository retrieval, P14 legal reasoning, P19 context retention and LCSP-406 delegation work. Integrate the existing `rule_set_preparation.reviewed_eval_gate` and P12 LIVE admission before any provider dispatch. PR #670 interim archive acknowledgement is not independent legal gold review or proof of a live paired run. Do not bypass these prerequisites.

Required live evidence: exact independent gold approval and externally pinned review revision, authorized provider budget, matched model/input/configuration and receipts, DEV and untouched HOLDOUT, independent legal evaluation, all negative controls, no security regression, reviewed version diff and rollback evidence. Measure semantic fidelity, obligation recall, applicability F1, evidence recall, citation correctness, unsupported claims, false positive/negative violations, unnecessary HITL, actual tokens, latency and provider cost. No synthetic metric may be represented as legal accuracy.

## Implementation status and remaining acceptance

| Work | Status |
| --- | --- |
| H01 mutation boundary | Offline closed catalog; production audit remains |
| H02 manifest/pinning | Exact research Root checkpoint binding; production registry remains |
| H03 trace classification | Native public DEV aggregate diagnostics; customer trace acquisition remains disabled |
| H04 editors | Adaptive catalog selectors and structured scripted model interface; authorized provider execution remains |
| H05 optimization engine | Synthetic and native Root adaptive DEV composition/re-probe |
| H06 XTRAREG-VN | DEV-only frozen artifact scorer; native generation and reviewed legal gold remain blocked |
| H07 promotion gate | Unconditionally blocked; independent release integration remains |
| H08 experience library | Immutable local candidate registry and exact-pin retrieval; verified shared release library remains |
| H09–H12 applicability, root, retrieval, HITL | Native scripted Root probes with scoped resume pin; full P19 and legal-quality evidence remain |
| H13 adaptive recursion | Bounded adaptive native four-arm DEV loop; actual provider cost controls remain |
| H14 rollback/reproducibility | Content-addressed research registry and baseline fallback; production registry remains |
| H15 security regression | Focused input/mutation negative controls; full integration security suite remains |
| H16 report and SRS/SDS | This design/status report; comparative live results and formal alignment remain |

No production enablement is permitted until all twelve acceptance criteria are verified. Keep this change in one PR; follow-up work belongs on the same branch while the PR remains open.


## Native Assessment Root follow-up

The research-only `evals.harness_root_probe` adapter now binds H0/H1/H2/H3 to the **actual** Root instruction loader through its existing context-local snapshot. H1 adds evidence retrieval and known-fact guidance; H2 adds source-grounded applicability guidance; H3 combines them for a separate probe. The baseline is never overwritten. Only `assessment-root.system` changes, and the exact bundle digest is computed from loaded text rather than legacy hash metadata. The scope spans the whole scripted benchmark including native checkpoint and HITL resume; it is restored on success or failure. Production runner, legal authority, tool permissions and completion gate are unchanged.

From `deepagents`:

```sh
uv run pytest tests/test_harness_root_probe.py -v
uv run python -m evals.harness_root_probe --output-dir /tmp/lcsp-root-harness-probe --repeats 1
```

The second command uses four fixed official-source DEV cases with synthetic repositories, the existing P12 benchmark runner and its SCRIPTED model. Each arm executes the native graph with an independent thread/client/checkpointer. It verifies common source/model/configuration/tool/skill pins, matched stage inventories and exact Root prompt fingerprint, and records actual diagnostic verdict/evidence/HITL/authority counts, graph execution and elapsed latency. The existing P12 scripted model is gold-informed, so these comparisons cannot establish semantic improvement, legal acceptance or independent gold isolation for future model-backed editors. No provider calls are requested, no HOLDOUT cases run, and H0 remains selected even if diagnostic counts improve. This is a fixed candidate ablation, not yet a model-backed contrastive optimizer. Full P19 integration, production checkpoint version persistence, controlled LIVE admission, verified improvement memory, and promotion remain open.

### Research checkpoint boundary

The native runner now stamps a content digest only when a trusted local research scope is active. All checkpoint resumes and review-recovery ancestors must match the scoped digest exactly; a research checkpoint cannot resume in another arm or ordinary production execution, and a legacy checkpoint cannot enter a research arm. The runner rejects research scopes without an explicitly injected model, offline governance tuple and checkpointer. The existing server ownership, lease, tenant, repository and rule-set guards remain authoritative. This is research checkpoint pinning, **not** a production harness registry or automatic rollout. Per-stage diagnostic counters and trace identity checks do not convert scripted mismatch categories into independently verified legal root causes.


## Adaptive DEV optimization and local registry

Use `python -m evals.harness_root_probe --output-dir /tmp/lcsp-root-adaptive --adaptive` for the bounded four-arm adaptive diagnostic. The invariant editor consumes only aggregate evidence/HITL mismatch counts and the domain editor consumes verdict mismatch counts. These are hypotheses, not established failure causes. Authority or execution failures suppress suggestions. Composition requires a strictly improving paired candidate with no regression in any scored stage, no failed negative control, and no increased scripted invocation count. H3 is always re-probed. Even a better scripted diagnostic keeps production H0. The optional structured model-editor interface accepts only the local fake chat model, not a provider client or arbitrary model; LIVE editors remain disabled.

The local research registry writes immutable content-addressed version and lesson records using the existing runtime manifest persistence helper. Only catalog IDs, digests, scope and candidate status are persisted. This permits exact metadata lookup and baseline fallback; no production active-pointer, verified lesson promotion, or customer trace persistence is implemented.

## Legal Preparation DEV artifact adapter

`python -m evals.harness_preparation_probe --artifact-dir <trusted-local-directory>` reads H0/H1/H2/H3 subdirectories, each containing `output.json` (FULL_PREPARATION) and `manifest.json`. Required manifest fields are arm, split=DEV, unique runId, outputSha256, sourceSha256, goldSha256, modelId, modelConfig, skillSha256, evaluationConfigSha256, promptSha256 and manifestSha256 over the other fields. The adapter uses the official-source admission and existing XTRAREG scorer on the 14 DEV obligations; HOLDOUT labels are confined to the trusted scorer's contamination check and no HOLDOUT scoring is performed. Only aggregate diagnostics leave the scorer. Artifacts are frozen externally supplied outputs; declared metadata is not authenticated provider execution. No model output or benchmark gain is manufactured. The adapter is not a native Preparation execution driver.

The independent review and authorized paired evaluation requirements remain blocking. Production version selection, full native Preparation execution, independently approved persistent memory, actual provider-backed editors, P19 live acceptance and formal SRS/SDS sign-off are still open.


Pass `--registry-dir` to retain candidate records across research runs. Matching requires exact baseline instruction content, component and comparison pins; registry corruption fails closed. Prior guidance is a bounded hint for a subsequent structured editor, intersected with currently eligible methods. All candidates must be re-probed. No lesson is automatically verified or installed in production. Identical instruction content shares its checkpoint digest even when the nominal arm label differs; distinct content cannot resume against the previous digest.


## Multi-component Harness² ablation (LCSP-429)

A Root-only prompt overlay is not a complete harness intervention. The independent component catalog now addresses actual runtime instruction consumers:

| Component | Mutable research surface | Protected boundary |
| --- | --- | --- |
| Skills | Existing assessment skill body and relevance hint | Skill IDs, source authority, tool permissions |
| Subagent | repository-researcher.system | Read-only tools, isolated mode, permissions, Root authority |
| Tool guidance | Exact approved description keys for source search and coverage | Tool schemas, callbacks and implementations |
| Delegation | framework.injected-policy:tool.task | No additional delegate, inherited authority or execution policy |
| Memory | Resume/continuation instructions and shared heuristic retrieval guidance | Store namespace, review signatures, fact/evidence authority |
| Planning | framework.injected-policy:todo_system | Completion gate and checkpoint authority |
| Preparation skills | Existing material-context and mixed-claims skills | Legal sources and approved rule-set |
| Preparation subagent | claim-author.system | Article assignment, write and commit boundaries |

Run from deepagents:

```sh
uv run pytest tests/test_harness_components.py -v
uv run python -m evals.harness_component_probe --output-dir /tmp/lcsp-component-probe --repeats 1
```

The eight-arm native Root diagnostic runs H0, six independent component ablations, and a separately re-probed composition. It binds exact changed entry hashes, effective approved tool description hashes, common fixture/model/config pins, canonical P12 scorer receipts, and selected protected implementation file hashes. Candidate selection requires observed component use and non-regressing paired results; tool invocation is only a coverage proxy, not proof that guidance caused a change. No semantic gain is claimed and production remains H0. The fixed scripted cases may not exercise all components; report zero use instead of claiming improvement. Preparation component overlays reach its existing skill loader and claim-author instruction identity, but native Preparation generation and paired legal review remain unimplemented here.

Scripts, plugins, middleware, guardrails, model routing, permissions and schemas are code-review-only or immutable; no automatic executable extension or capability grant is supported. Shared memory contents and namespaces are not edited. The catalog does not allow arbitrary model-generated text or new tools/subagents/skills. A provider-backed editor and independent release authority remain necessary before production promotion.

The catalog covers all five existing Assessment skill bodies and all four Preparation skill bodies (no new skill IDs). Research benchmark manifests bind the exact scoped bundle SHA-256 and final approved description hashes for the intervention tools. Ordinary P12 manifests remain unchanged. A native Root model-request receipt regression verifies actual selected skill inventory and tool description fingerprints, beyond loader-only inspection.

The component probe now persists version records and composition lessons in the same closed local research registry. The comparison pin includes a distinct component-probe family and the protected-code fingerprints, so component records cannot be confused with the earlier Root-only probe. An optional `--registry-dir` permits exact-pin candidate history lookup, but never skips independent arm execution or grants promotion.


### Explicit native component rehearsal

The eight-arm component probe now selects a dedicated, identical provider-free scripted profile for each arm. The profile exercises native planning, an actual pinned file read, all five registered Assessment skills, bounded generic memory retrieval and the native isolated researcher task (including a child file read). A fresh empty in-memory Store is constructed per trial; independent native tests seed a signed synthetic heuristic and verify that private namespaces are not read. The original benchmark decision/resume sequence follows the added rehearsal actions. The profile is admitted only within an offline research scope; caller-provided model factories and LIVE mode are rejected. Its implementation digest is pinned in each research manifest.

Native read_file guidance is added to the component tool intervention alongside graph search and coverage guidance. The trace allowlist now recognizes the real skill tool argument name. Regressions exercise native skill use receipts, child model requests and tool isolation, memory namespace boundaries, and the canonical Preparation claim-author factory. Preparation execution remains a factory/loader test, not an end-to-end live generation experiment.

This is a forced behavioral coverage rehearsal, not proof that an LLM would autonomously choose the new skills or delegate more efficiently. Invocation counts and paired scripted verdicts must not be presented as independent legal gains. Scripts, plugins, budgets, runtime permissions and protected policy code remain outside the automatic mutation catalog.


## Unified research and pre-LIVE readiness

Run `python -m evals.harness_component_probe --output-dir /tmp/lcsp-unified --unified` to compare one baseline, eight individual interventions (Root invariant/domain prompt plus six surrounding component families), and a fresh selective composition. The same scripted profile and all source/model pins are retained. Preparation now has a unified four-family catalog and an offline native authoring regression using the existing test-only admission and TypeScript gate; its pre-frozen claim inventory and scripted actions do not establish independent legal quality or a full discovery-to-submission benchmark.

The memory component also overlays the actual framework summary prompt without disabling P19 preservation or changing retention thresholds. Algorithm-level compaction and generic retrieval tuning, fully governed native Preparation discovery/claim-author execution, and provider-backed adaptive proposals remain separate unfinished items.

`python -m evals.harness_live_preflight --config <frozen-run-config.json> [--registry-dir <dir> --candidate-id <digest>] [--reviewed-package <path> --trusted-package-sha256 <independent-pin>]` is a provider-free readiness diagnostic. It checks replayable candidate content, official-source admission, shared DEV/HOLDOUT repository and commit identities, checked-in Preparation gold status, explicit resource ceilings, and the existing reviewed-case package validation. It never grants execution or activation. The current P12 comparative LIVE policy, P19 LIVE prohibition, authenticated P15 review, independent holdout, real usage reconciliation and actual editor admission remain blocking. The P12 provenance summary now excludes the actual `UNREVIEWED_SEEDED_FIXTURE` sentinel; a named reviewer string is not an authenticated approval. Do not use a candidate-generated digest as independent authorization or interpret the planned budget ceiling as measured spend.


## Owner-reviewed unified production validation (2026-12-01)

The project owner explicitly confirmed review of the current corpus and requested one production validation scope rather than separate development and production execution environments. The checked-in `harness_owner_review.json` records this attestation against the exact existing Git blobs, with no invented second reviewer or independent legal approval. The new production validation inventory includes all 36 Assessment Root cases, all six P19 cases, and all 30 XTRAREG-VN obligations. Historical split metadata remains only for reproducing the previously defined research experiments; it does not filter the new production validation inventory or full Preparation scoring.

```sh
cd deepagents
uv run python -m evals.harness_production_validation
uv run python -m evals.harness_production_validation --preparation-output /path/to/frozen-full-output.json
uv run pytest tests/test_harness_production_validation.py -v
```

Owner review is not a claim of independently verified semantic quality. Direct production testing requires deployment through the existing main/develop workflow, a dedicated authorized test assessment/source, normal provider and server-side paid admission, and no changes to customer data. This PR does not yet dispatch production requests or activate a candidate. Existing P12/P19 research-specific LIVE policies are not bypassed. No actual LIVE cost or production result is claimed.


## Owner-reviewed canonical production release — 2026-12-01

The user explicitly attested review of the Harness² changes and requested testing using the normal production runtime. LCSP-429 records that attestation as OWNER_REVIEWED for the 63 registered instruction entries. All 12 checked-in Root and Preparation intervention families are composed by the canonical instruction loader; no environment-specific DEV/production switch or candidate selection flag is required for ordinary agent execution. The existing registered source files remain the comparison reference, and the scoped research runner still uses isolated paired trials. This changes the selected runtime guidance by explicit owner direction, not by automated promotion or a claimed improvement in benchmark results.

The release composition does not change legal scope, legal source authority, tool schemas or permissions, provider policy, or signed shared-memory promotion. The dataset DEV/HOLDOUT partition is an evaluation control rather than a deployment environment; it remains intact for independent evaluation. The complete owner-reviewed production diagnostic inventory uses ALL cases without selecting historical splits. Owner attestation does not fabricate expert review receipts or authorize unlimited paid comparative experiments. The normal deployment path must pass CI and deploy in data-preserving mode; no production deployment or successful test is inferred from a commit.

Rollback is a code-reviewed revert of the release record/composition, followed by the normal data-preserving deployment. No automatic production writes to the registry or promotion of later experiment candidates are enabled.
