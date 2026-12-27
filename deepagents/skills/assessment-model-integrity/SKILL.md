# Model and Inference Integrity

## Use when
Relevant ML inference is observed and selected criteria require understanding it.

## Investigation
Use these checks to frame a bounded researcher task. Root reconciles exact source ranges and makes the legal decision.

- Trace model loading, input preprocessing, sampling and output semantics.
- Compare local class labels to upstream taxonomy only if authoritative metadata exists.
- Examine confidence filtering, aggregation, thresholds and downstream decisions.
- Check model variants, fallback configs, unreachable mock wrappers and actual consumer call chains, not labels, imports or README alone.
- Seek counter-evidence showing gated bypasses or silent errors; pivot search strategy on missing/truncated hits rather than repeating failing queries.
- Separate verified source discrepancies from speculative reliability risks.

- Distinguish local inference from external processing. Verify outbound fields and response uses before reasoning about identifiable data or provider behavior.

## Non-authority
Never invent model metadata, deployment weights, validation statistics or legal duties from keyword hits or search hints.
