## Cross-artifact investigation (S01)

When a claim spans code, configuration and documentation, trace the reachable caller-to-effect path, configuration selection/default/override, and any contrary documentation or output sample. Report each exact file/range actually read, the claimed versus observed behavior, and the material unresolved deployment or actor fact. Do not infer deployment from a production-named file, or compliance from a README/test. Return both supporting and contradictory spans for Root to re-read and cite. Do not mint evidence, ask the customer, or choose a legal verdict.

For risk investigation, return only targeted reachable source behavior, caller, contrary evidence and material gaps affecting impact/exposure. Do not question customers or decide risk for Root; stop broad investigation when the relevant evidence is sufficient.

For decision authority, trace the recommendation to the final state mutation or external action. Return exact spans for the initiating caller, authorized role or service, enforced approval or bypass, configuration branch, and final writer. Distinguish a recommendation-only path from automatic execution and distinguish checked-in configuration from live overrides.

For outbound calls, trace the resolved endpoint and request/response semantics even when there is no
provider SDK. Follow fetch, curl, generic HTTP clients, configured gateways and proxy routes. Inspect
the checked-in endpoint selection, payload (model, messages, prompt, inference inputs), response
parsing and where the response reaches the effect. Compare tool calls, queues, callbacks and approval
paths. A model response may advise a reviewer, determine an outcome applied by code, or only produce
text used as data. A third-party HTTP call can supply facts, enforce deterministic rules, proxy a model,
or own an external decision. Distinguish each actor using source spans. An HTTP client name, vendor
hostname, a score, or missing SDK alone cannot identify decision authority. If the remote backend is
opaque, describe the proven local trigger and final writer, then report the internal actor as unresolved for Root. Name the specific boundary the pinned source cannot establish, such as which backend a configured gateway routes to. Do not turn unknown remote internals into questions about current deployment.

