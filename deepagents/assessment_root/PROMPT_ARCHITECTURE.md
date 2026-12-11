# LCSP Assessment Prompt Architecture

Assessment Root owns legal decisions. The read-only repository researcher returns
candidate observations for Root to verify against the pinned repository.

## Stable authority separation
- The selected pinned Assessment Rule supplies criteria, applicability elements and linked legal requirements. Root opens an exact pinned provision only to settle a material gap.
- Accepted customer answers establish the explicit facts they contain. New questions cover only decisive, answerable business facts that bounded repository investigation and accepted facts cannot settle, including actual deployment when material to the selected predicate.
- Pinned source citations support bounded implementation observations. Original-coordinate document citations support what the document states.
- Skills and Graphify help locate evidence. Root verifies supporting and contrary spans before citing them.
- The server owns rule selection, pin validity, evidence acceptance, completion and risk lifecycle. Historical selections retain their bound rule authority.

## Claim-derived legal-context integrity

For a pinned LEGAL_GRAPH_V3, the Assessment Root legal-context gate reuses
`rule_set_preparation.semantic_closure.semantic_closure` to compare the supplied
claim-role set against the canonical closure of the bound operative anchors.
A genuine but unrelated claim ID, a wrong role, a missing exception or
definition, a duplicated binding or a foreign graph version cannot establish
structural readiness. Claim-derived selected requirements cannot silently omit
their bindings. Historical non-V3 packets retain the existing compatibility
path. This is a deterministic structural regression check, not a new
interpretation engine, a fresh source-node hash validation or proof of current
legal effect. The leased Rule Set read now independently reloads the source nodes from the
exact pinned materialization and source version, recomputes each canonical
normalized fingerprint and node identity, computes the raw UTF-8 content digest,
and revalidates the exact committed UTF-16 source-support slice hashes using
the canonical source-support gate. The API reapplies the pinned target-date
legal-effect projection and requires EFFECTIVE status and recorded status
provenance for relevant bound claims. Unverified effect inputs block readiness.
Root verifies receipt pins and complete selected claim-node membership, requires
verified spans for V3 or node-only historical claims, and passes the selected
receipt to the independent semantic verifier. This is independent of legacy
chunk citations; no extra model call or full-law prompt is needed. Historical
V2 chunk-backed claims may lack a span, but a node-only claim without one cannot
be accepted. For substantive V3 source nodes the server also verifies the
complete raw text against the pinned contiguous retrieval-window hashes,
offsets and unit identities. Missing or changed windows block the claim even
when normalized node identity is unchanged. Heading-only structural nodes
legitimately lack windows and retain an explicit STRUCTURAL_IDENTITY_ONLY
receipt; their committed source-support spans still require exact hashes.
Historical V2 missing windows are explicitly marked, not claimed as full raw
verification. Non-reference effects without a pinned target date block
readiness instead of falling back to recorded effectiveness. Verification
checks the pinned extracted source, not a new extraction from original PDF
bytes or current legislation outside the pinned corpus. The API remains the
owner of the pinned Rule Set.

## Auditor authority and decision policy
- Root evaluates regulated role, scope, risk, applicability and criteria from pinned law and evidence. The question gate in `fact_resolution.py` refuses customer legal judgments and bulk external document requests, without treating external business facts as categorically ineligible.
- Read selected rules in groups of up to four. Share source investigation across rules with the same implementation. Use parallel native `task` calls only for independent material questions that need delegation. Ready rules can be submitted together in one model turn, with the runtime serializing governed writes.
- Each production submission passes deterministic legal-context, evidence, reference and pin validation followed by governed independent model review. Offline evaluations can explicitly opt in. Its input uses the pinned rule context and verified document excerpt coordinates and digests.
- Identifiers returned by governed tools are reference-based and validated by the
  harness on submission, so the Root works from the context it holds. It reloads only on
  `CONTEXT_SNAPSHOT_STALE`, after a compaction dropped an item, or to see a new customer
  answer.
- Silence is settled by indicators and then by the presumption of applicability, recorded
  as an "Assumption:" rationale. It never becomes NOT_APPLICABLE, COMPLIANT or a low risk.
- The customer supplies only business facts the repository cannot show. A rule with an
  OPEN customer request cannot be decided (server rule), so instructions and the gate keep
  questions rare and answerable.
- Compaction preserves submitted decisions and stated assumptions so the same element is
  not decided twice.
- When bounded investigation leaves a criterion unsettled, Root records it as `NOT_DETERMINED` with a gap and cited complete `SEARCH_COVERAGE`. The rule outcome is `INSUFFICIENT_EVIDENCE` unless an applicable criterion is `NOT_MET`, which makes it `NON_COMPLIANT`. In an independent evaluation, the judge can reject an abstention when a cited reference settles it or an eligible business answer would settle it.

## Registered modular instruction architecture (LCSP-442)

The existing inventory remains the single selector of 66 instruction identities and
their roles, phases, tool playbooks, schemas, framework overrides and skills.
The ten long-form role/phase instructions now use ordered bilingual modules under
`instructions/modules/{en,vi}/<sourceId>/`. Small single-purpose entries (including
Claim Author, resume/continuation, individual tool playbooks and skills) stay atomic;
structured framework/tool assets retain their existing JSON-key modularity.

- **Canonical source:** edit the relevant module, not the flattened mirror.
- **Assembly:** inventory order, exact concatenation, no model-controlled selection.
  Runtime and compiled manifest loaders verify the mirror before applying existing
  Harness² overlays and computing run-local instruction digests.
- **Compatibility:** previous EN/VI paths remain generated mirrors for direct readers,
  tests and external references. No new source IDs, tool permissions or orchestration.
- **Maintenance:** from `deepagents`, run
  `uv run python -m scripts.sync_instruction_modules` after editing modules;
  use `--check` to validate without writing. The inventory checks ownership,
  missing files, foreign paths, duplicate declarations and orphan modules.
- **Safety:** this mechanical migration deliberately preserves exact resolved text
  before overlays. It is not evidence of reduced tokens or better legal accuracy.
  Future semantic deduplication should use pinned paired evaluations; mandatory
  authority and safety invariants must always be present.

## Semantic deduplication (LCSP-442)

The decision transaction and evidence invariants are the canonical locations for
applicability, criterion outcomes, uncertainty, and the stop/submit policy.
The pinned-authority, applicability, submission and human-resolution modules
now refer to those contracts instead of restating them. The question-control
format remains in the registered tool playbook; stable IDs, one-question-per-turn,
native interrupt, dependencies and resume rules stay in Root. Explicit
applicability assumptions never establish a criterion.

The approved model-facing catalog keeps concise tool contracts (purpose,
preconditions, failure handling and side effects), with the full risk catalogue
procedure maintained in the Root risk module. Only descriptions change; names,
schemas, tool visibility, authorization, validation and receipts remain intact.

Measured source characters, compared with the modularization-only HEAD
`239a5437`:

| Asset | Before | After |
|---|---:|---:|
| Assessment Root EN (before overlays) | 56,620 | 50,276 |
| Assessment Root VI | 54,256 | 50,159 |
| Six edited EN tool descriptions | 6,794 | 3,022 |
| Three edited VI tool descriptions | 2,644 | 1,403 |

These are exact character comparisons, not provider token or latency measurements.
The effective English request also contains overlays, tool schemas, messages and
runtime metadata. Measure input tokens on paired pinned runs before claiming
billing or accuracy gains. Preparation already selects discovery, authoring or
direct-draft guidance and tool sets from trusted runtime state
(`phase_instructions`, `PreparationPhaseMiddleware`). Skills are on demand.
## Phase-aware Root playbook projection

Every Root model turn uses the existing canonical API context read in
`AssessmentCompletionMiddleware.before_model`. The closed phase selector
requires matching assessment identity, explicit authorized scope, complete
coverage row identities and no open human dependencies. It never trusts
checkpoint text, a model classification, a tool-message string or a user
request as phase authority.

| Server state | Optional playbooks |
|---|---|
| ACTIVE, pending/invalidated rule or SELECTED_RULES | None |
| ACTIVE, FULL_RULE_SET, all selected rules RESOLVED with current decision IDs | Full risk |
| FINALIZING, FULL_RULE_SET with complete coverage | Full risk + final report |
| Missing/legacy/malformed/waiting/contradictory context | Full recovery instruction |

Risk preparation is a **prompt routing phase**, not a new persisted legal
lifecycle; only request_finalization can create or refresh the real risk
token. Rule-level statutory classification, the pinned catalogue including
46-row refutation, medium-risk condition/exclusion, evidence/authority,
legal-context gate, HITL and completion invariants stay in every projection.
The full-risk playbook adds finding impact/exposure and the risk submission
wire protocol. Final-report narrative guidance is loaded only when needed.
No executable tool is hidden or newly authorized.

The final ApprovedInstructionMiddleware projects two explicitly delimited
optional blocks from the already resolved, run-pinned bundle. Missing or
ambiguous markers preserve full text. The receipt hashes the actual projected
Root entry and system message, plus the full Root digest, phase and selected
playbooks. The complete bundle digest remains unchanged by projection.
Governed summarization uses the registered compact extraction contract and the
native P19 preservation hooks. The resumed Root receives its approved phase
projection, retaining every mandatory legal invariant. A new run starts in
RECOVERY; the existing before-model context read reselects the phase after
resume or a changed case revision. No extra phase polling, model call or
checkpoint schema is introduced.

This is model-context lazy inclusion, not filesystem lazy loading: trusted
assets remain eagerly validated in the immutable bundle. Provider token
savings and semantic correctness require actual paired runs; structural tests
cover routing, invalidation, invariant retention, historical fallback and
receipt fidelity.

## Skill routing
Call list_assessment_skills only after source reconnaissance. Use
load_assessment_skill for an allowlisted method when an observed capability and
selected criterion both justify it. The checked-in content has a SHA-256.
Five generic skills address system boundaries, automated outcomes, model
inference, data lifecycle, and technical control/claim verification.

Do not add one prompt or skill per new repository or discovered bug. Add
generalizable skills only after cross-repository regression evidence.

## Model-facing tool details
The tool_contracts module appends purpose, authority limits, and failure
conditions to existing tool descriptions without changing schemas or backend
permissions. Legal facts and code facts cannot substitute for each other.

## Evaluation protocol
Static tests prove wiring and guards only, not semantic correctness. Evaluate
multiple pinned repositories using positive and negative controls: no ML,
adversarial README, missing external governance, false legal scope, automated
decisions, model mapping and retrieval gaps. Compare applicability correctness,
criterion coverage, evidence line precision, over-questioning, false positives
and token cost before promotion. Never release based solely on prompt length
or a green structural test. No production deployment is included.

### Instruction revision verification

The baseline is the working bundle on `develop` at `5499d1e5a560d1bdc13fcae20684a1e121d4ecc8`, including prior local changes. Measures use `production_runtime_bundle(fresh=True)` after canonical composition, including its overlays.

| Registered instruction | Characters before → after | UTF-8 bytes before → after |
|---|---:|---:|
| `assessment-root.system` | 66,874 → 56,490 | 66,910 → 56,526 |
| `assessment-root.semantic-verifier` | 3,393 → 2,528 | 3,393 → 2,528 |
| `framework.injected-policy` | 20,732 → 15,268 | 20,755 → 15,281 |
| `claim-author.system` | 722 → 808 | 722 → 808 |

Baseline digest `2dc84caa01d18e9ce9df57c4b8ad42bfb08aed7b207a34a70bbe6404b4b16c68`. Benchmarked candidate digest `7587f7db18b4cadedcc536448317371161d80d963937d6eb7f0656855d7c4dd9`. After incorporating the compaction guidance from `develop` at `addbc80f4`, the resolved Root prompt contains 56,570 characters and 56,606 UTF-8 bytes. The rebased bundle digest is `63d7d38fdd5c3e2fbf7dff30e51b054456d14b9b64aa1d6e4fca556b65ae9f43`.

| Public reference | LCSP adaptation and registered instruction | Verification |
|---|---|---|
| [OpenAI Harness Engineering](https://openai.com/index/harness-engineering/) | Keep the entry point focused and load specific evidence as needed in `assessment-root.system`. | Runtime bundle tests check grouping, pinned Rule-first retrieval and eligible product questions. |
| [Anthropic multi-agent research](https://www.anthropic.com/research/multi-agent-research-system) | Send one bounded factual brief per independent research area and check the cited spans at Root via `assessment-root.system` and `repository-researcher.system`. | Native task tests exercise quotas and conflicting or unsupported candidate reports with scripted models. |
| [Anthropic context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) | Keep exact references through the existing compaction and resume paths. Use `framework.injected-policy` to skip planning overhead on straightforward rules. | P19 regressions preserve current pins, references and authority across compaction and restart. |
| [Anthropic effective agents](https://www.anthropic.com/research/building-effective-agents) | Use the direct decision path when evidence settles it. Governed evaluations can use `assessment-root.semantic-verifier` with cited evidence and verified document coordinates. | Tool tests capture the judge payload, with negative cases for stale snapshot, changed locator, original hash, excerpt hash and extractor. |

The [third-party prompt catalog revision](https://github.com/jujumilk3/leaked-system-prompts/tree/2bffdfe275e5dc4725b23e20c330e036ef438802) is an unofficial collection. A follow-up source review read two full samples at that exact revision; their provenance is not independent vendor attestation. The transferable patterns and their LCSP implementation boundaries are:

| Exact sample | Observed pattern | LCSP application and limitation |
|---|---|---|
| [Codex CLI, 2026-09-02](https://github.com/jujumilk3/leaked-system-prompts/blob/2bffdfe275e5dc4725b23e20c330e036ef438802/openai-codex-cli_20260902.md), blob `07ebf1594cd58544c3a0955b7f65e875a07943f4` | Skills discovered by catalog and read on demand; proportional verification, concurrent independent reads, continuation after compaction | Inventory-owned modules, bounded skill routing, native task grouping and preserved references. No write or execution authority on customer repositories. |
| [Claude Code, 2026-09-02](https://github.com/jujumilk3/leaked-system-prompts/blob/2bffdfe275e5dc4725b23e20c330e036ef438802/anthropic-claude-code_20260902.md), blob `628972087d1b658df0faed1cea11710e36cb2ecf` | Read-only exploration delegates, selective orchestration, indexed memory, runtime hooks for recurring enforcement | Root independently rechecks candidate spans; trusted runtime phase selection and deterministic legal-context gate enforce the LCSP authority contract. Memory is never legal evidence. |

These samples motivate architecture only. Runtime wording and changes rely on the LCSP contracts and the first-party references above. Static checks, character counts and scripted tests do not establish improved legal accuracy or token cost.

The historical P18 scripted corpus expects a customer interrupt for the deployed export region in `P18-HOLDOUT-03`. The restored bounded external-fact policy permits that question only when the selected predicate depends on the answer and prior investigation cannot resolve it. The scripted resume regression expects `NOT_APPLICABLE` for the original answer and `WAITING_FOR_HUMAN` for the counterfactual unresolved backup-transfer case. The historical corpus and scoring retain their original expectations; this is not a live-model result.

### Real-model latency diagnostic

One isolated native Root run used `anthropic-primary` (`claude-sonnet-4-6`), the benchmarked bundle above and a Git archive of LCSP at `5499d1e5a560d1bdc13fcae20684a1e121d4ecc8`. The two rules were `VN-PDPL-91-ART11-CL1` and `VN-ETHICS-05-ART3-CL1-PTB`. The benchmark API adapter accepted two decisions and a final JSON report at **261.503 seconds** from Root start. Callback counts were **39 tool calls**, **29 successful model invocations** and **zero customer questions**. The trial used literal source retrieval without a bound Graphify index or child `task` calls. The paid trial was run before the rebase.

The metered benchmark attempt paused at admission with zero provider calls. The separate standalone diagnostic used the existing local evaluation route with an in-memory API adapter. These timings cover Root execution through report JSON, with the repository already available. Production admission, hydration, persistence, PDF export, legal accuracy and whole-catalog latency remain unmeasured.


## Assessment response language

The production Root runner supplies Vietnamese as the fixed response language for
new invocations and continuations. Incoming claims and case refreshes may carry
legacy language metadata during rollout. The runner uses the approved
response-language instruction for generation, and persists original narratives,
questions and reports. The UI can still translate interface labels.

The approved instruction bundle continues to control runtime prompts, tool
instructions, and skill content. Localized prompt files remain available for
governed fixtures and evaluation. The response language leaves tool names,
legal citations, JSON keys and other exact identifiers intact.

The localized-contents regression suite checks presence and matching legal invariants
in both language packs, build-time prompt selection, skill and graph tool binding,
and stable canonical domain enum identifiers. Provider-free tests are not evidence
of semantic equivalence in a live multi-repository assessment.


## Governed adaptive harness research

The evaluation-only Harness² adapter reuses the native Root graph and instruction loader, with exact context-local bundle identity in research checkpoints. Candidate guidance is additive and restricted to the Root catalog; ordinary execution retains the baseline and existing authority, tool permissions and completion rules. Adaptive DEV diagnostics may select a research proposal for re-probing, never a production version. See [research design and acceptance status](../../docs/research/governed-recursive-harness-optimization.md). Actual legal improvement requires independent review, authorized paired evaluation and untouched holdout; a scripted result does not establish it.

### Native working-context projection

DeepAgents owns compaction and message visibility; the approved Root model boundary
projects only the current effective request. Exact repeated discovery overviews
(with matching case revision, scope and pins) and hash-verified skill results may
reference a full earlier ToolMessage in that request. The tool call and all current
coverage and snapshot metadata remain intact. No checkpoint messages, authority
records or evidence are changed. Missing, ambiguous or compacted anchors cannot
justify projection. Historical pointer-only results are not anchors. Native summary
and offload history remain available to the existing governed recovery flow.
Provider token and legal-decision effects require paired live evaluation.

The existing model-facing manifest and HARNESS_MODEL_REQUEST event record UTF-8
byte counts for system instructions, the JSON tool catalog and text tool
observations before/after request projection, including projected message count.
These measurements deliberately exclude non-text blocks and provider serialization
overhead. They are not provider tokens, cumulative usage or admission limits.
The native graph regression observes both the actual model prompt and checkpoint;
the async guard regression binds the byte measurements to the hashed receipt.

Native compaction policy is now passed to the public SummarizationMiddleware
constructor, using the existing role resolver. This replaces the separate
post-construction private-field mutation path without changing the role policy
or the conservative Anthropic Root counter. The governed summary runnable and
P19 scope/ledger hooks remain: the pinned LangChain custom callable summarizer
path bypasses its native overflow retry for summary generation, so replacing
those governance hooks requires dedicated parity tests before migration.

The request projection also reuses an identical approved skill catalog when it
is still visible. The canonical bilingual context-economy module explains the
`shownInToolCallId` reference protocol, including recovery when historical
references no longer have a visible full observation. This avoids a redundant
skill load or catalog listing without granting skill content evidence authority.

The Root graph and its governed summarization share one native CompositeBackend
with artifacts_root `/.lcsp/agent`. DeepAgents 0.7.44 derives its large tool
result, media and conversation-history paths from that root; the previous raw
filesystem backend used root-level artifact paths that the production read-only
repository backend rejects. The default backend remains the same authorized
repository view. Native command execution remains unavailable because
DeepAgents checks the composite default backend, and governed original-document
reads still use the unchanged RootRun backend. The production-backend regression
checks oversized result eviction, exact scratch artifact bytes, bounded native
read_file recovery, source-write rejection and absence of an execute tool.

Assessment Root and repository researcher compaction use the registered
`framework.injected-policy:assessment_summary_system` field instead of replaying
their full investigator system instructions. The existing native summary template,
P19 pre-trim scope and ledger preservation, native overflow recovery and governed
model stack remain intact. Summary receipts and HARNESS_SUMMARY_REQUEST expose
system and formatted-history byte counts, not provider token usage. Frozen
historical evaluation bundles without the field retain their exact approved role
instructions. No new instruction identity or independent summary model is added.

The compact summary system explicitly retains developer/provider/deployer/operator/user
role distinctions, applicability assumptions and unresolved identities without
making new judgments. Sync/async compaction regressions assert this approved
extraction contract, retain original fact/evidence history and offload paths,
and independently check the resumed Root's full legal judgment invariants.
These scripted tests validate the handoff, not live-model semantic quality.

Authoritative Root JSON results carry a small SHA-256 receipt in the native
ToolMessage artifact before filesystem eviction. Native filesystem and overflow
replacement messages preserve that receipt. The existing governed summary hook
recovers exact bytes only for deterministic scope/ledger classification, while
the native summary model retains its bounded original request. Missing or
changed receipt-bound bytes fail closed before inference. Historical eviction
previews without receipts remain unresolved recovery requirements, never accepted
records. No duplicate payload is stored in the artifact or sent to the model.
Original-coordinate REPOSITORY_DOCUMENT evidence retains its locator, both
hashes, extractor and repository identity in the same P19 ledger as other
accepted evidence, including invalidation and canonical page recovery.

The checkpoint authorization boundary uses the same runtime-owned artifact root
and receipt verification before resuming graph execution, including records
whose scope fields were absent from the native preview. Recovered JSON is used
for deterministic scope validation only; the checkpoint and effective model
history remain unchanged. Root filesystem permissions reserve native
large_tool_results, conversation_history and blobs subtrees against model
writes/deletion; native backend writes and bounded artifact reads remain
available. Ordinary investigation scratch stays writable.
