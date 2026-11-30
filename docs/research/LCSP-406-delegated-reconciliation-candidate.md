# LCSP-406 — Delegation and evidence reconciliation

## Implementation
Native isolated task is retained. Child report fields are a model-facing contract, not trusted structured evidence or a new persisted schema. Root re-reads source, cites via the existing governed API, reconciles contrary paths and retains unresolved facts. New mixed-turn guard prevents executing sibling tool calls before the child result is available. The benchmark configuration can remove the native task while keeping the Root and existing governed tools. Runtime asset fingerprints and sanitized trace arm identify the comparison.

## Evaluation plan and limitations
Run the existing P14 benchmark with identical admitted Vietnamese-law cases, snapshots, model/settings, budgets, split and trial count. Compare RunConfig(delegation_enabled=True) versus False, including initial, resume and retry paths. Retain both manifests and trace hashes; verify task calls only in enabled arm and actual native tool inventory. Record per-case evidence recall = independently reviewed required evidence claims supported by accepted current spans / reviewed required evidence claims; false-positive rate = independently reviewed unsupported accepted claims / reviewed accepted claims. Compare tool-call counts (including child calls), physical token/cost receipts, errors and negative controls with explicit denominators and N/A for unavailable observations. Do not treat extra relevant evidence as a false positive merely because it is absent from gold. No live run or independent gold approval is implied. The shared Vietnamese review overlay is empty at the base inspected. Technical fixture is non-legal, with no semantic labels.

## Evidence status
- Existing native task, permission, completion and namespace regression suites retained.
- Added isolated-task and no-delegation tests plus registered contract check; not executed here.
- Added three code-only fixture strata and scripted native graph tests: distributed evidence, unsupported child and contradictory child. Tests inspect Root-minted spans and missing-path rejection, not independent model decisions. Execution and metric automation remain outstanding.
- P14 ablation arm plumbing added; physical paired runs, reviewed claim judgments, recall/false-positive/cost report and negative-control verification remain outstanding.
- No independent quality improvement or acceptance claim; official Vietnamese legal sources only.
