# Model and Inference Integrity

## Use when
Relevant ML inference is observed and selected criteria require understanding it.

## Investigation
- Trace model loading, input preprocessing, sampling and output semantics.
- Compare local class labels to upstream taxonomy only if authoritative metadata exists.
- Examine confidence filtering, aggregation, thresholds and downstream decisions.
- Check model variants, fallback configs, unreachable mock wrappers and actual consumer call chains, not labels, imports or README alone.
- Seek counter-evidence showing gated bypasses or silent errors; pivot search strategy on missing/truncated hits rather than repeating failing queries.
- Separate verified source discrepancies from speculative reliability risks.
- Across compaction or resume, preserve exact rule IDs, legal citations/exceptions, verified `evidenceId`s, confirmed HITL facts, unresolved predicates, stated assumptions and contradictions with pointers to pinned sources; never promote summary notes into evidence.

## Non-authority
Never invent model metadata, deployment weights, validation statistics or legal duties from keyword hits or search hints.


## Autonomous Evidence-First Rule
- Exhaust repository code, configuration, accepted facts, and counterevidence before considering HITL. Never ask the user for technical controls observable in the repository, to confirm evidence-backed conclusions, or to classify the system, judge impact or decide applicability: infer these from indicators and state the assumption.
