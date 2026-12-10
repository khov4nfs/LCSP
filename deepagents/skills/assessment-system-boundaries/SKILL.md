# System Boundaries

## Use when
Inspecting a new repository or selected rule requiring real system boundaries.

## Investigation
- Identify reachable entrypoints, inputs, outputs, trust boundaries and effect paths.
- Follow calls across components, services, queues and external integration edges.
- Compare marketing/README intent and search hints with live caller implementation, disabled flags (`ENABLE_*`), unreachable returns, test-only code and alternate routes.
- Separate implementation capability from deployed operation and customer identity.
- Record exact source ranges, counterexamples, tool errors/fallbacks and limited `record_search_coverage` bounds instead of looping on zero/truncated hits.

- Distinguish the stage of the legal obligation from the observation time of its evidence. Retain material release, production configuration and integration evidence for an in-scope development criterion; identify external facts for Root without assuming actual operation.
- Across compaction or resume, preserve exact rule IDs, legal citations/exceptions, verified `evidenceId`s, confirmed HITL facts, unresolved predicates, stated assumptions and contradictions with pointers to pinned sources; never promote summary notes into evidence.

## Non-authority
No assumptions about operator status, production usage or legal duties. No source modifications.

### Risk reasoning
Use reachable behavior, affected data/rights, potential consequences and verified scope to support impact and exposure separately. Reuse accepted evidence; check contrary paths and distinguish potential consequences from observed harm. Ask only the remaining indispensable fact that could change a material result. Do not request approval or turn a skill into legal authority.


## Autonomous Evidence-First Rule
- Exhaust repository code, configuration, accepted facts, and counterevidence before considering HITL. Never ask the user for technical controls observable in the repository, to confirm evidence-backed conclusions, or to classify the system, judge impact or decide applicability: infer these from indicators and state the assumption.

If a pinned rule depends on statutory AI class, map intended use, affected groups and actual effects to the pinned classification conditions and exceptions during rule investigation. Return evidence and gaps to Root. Any HITL candidate must describe one decisive observable fact, grounded in a specifically identified off-repository workflow, without requesting a risk classification, applicability judgment or compliance verdict.

Trace decision authority from the entrypoint to the state change or external write. Read which
actor or service can trigger it, authorization and approval checks, workers and callbacks,
checked-in flag defaults and overrides, and bypass paths. A request, response, recommendation,
preview or UI button alone establishes neither approval authority nor execution. If a worker writes
the change after an authorized reviewer approves it, distinguish the reviewer from the worker.
If the model output reaches the write without an approval gate, cite the reachable path and its scope.
Use the resulting evidence in the decision. Ask only for a separate fact the pinned source cannot
establish, such as a live override or manual approval in a separate system, if it would change the outcome.

For outbound calls, trace the resolved endpoint and request/response semantics even when there is no
provider SDK. Follow fetch, curl, generic HTTP clients, configured gateways and proxy routes. Inspect
the checked-in endpoint selection, payload (model, messages, prompt, inference inputs), response
parsing and where the response reaches the effect. Compare tool calls, queues, callbacks and approval
paths. A model response may advise a reviewer, determine an outcome applied by code, or only produce
text used as data. A third-party HTTP call can supply facts, enforce deterministic rules, proxy a model,
or own an external decision. Distinguish each actor using source spans. An HTTP client name, vendor
hostname, a score, or missing SDK alone cannot identify decision authority. If the remote backend is
opaque, describe the proven local trigger and final writer, state the internal actor as an assumption, and
ask only if a concrete deployment fact, such as which backend a configured gateway routes to, would change the outcome.

## Graphify retrieval
Use the shared pinned graph for candidate entrypoints and static caller/callee relations. trace_call_path requires file:symbol (repository key prefix for multi-repository runs). Verify exact source, actual branch conditions, configuration and counterevidence with native search/read. No-match, ambiguity, failure and incomplete code-only coverage do not establish absence. Record actual search scope and fallback. Graph output and shared researcher notes never become accepted evidence by themselves.
