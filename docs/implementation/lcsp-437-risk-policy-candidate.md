# LCSP-437 — Vietnamese risk policy and engineering rubric candidate

Status: CANDIDATE / independent approval pending, not a production policy. Source review dated 2026-12-05.

## Statutory authority checked

- [Law 134/2025/QH15, Art. 9(1)-(2), Art. 10](https://datafiles.chinhphu.vn/cpp/files/vbpq/2025/12/134-luat-qh.pdf), PDF page 5: three categories; provider classification, notification, and unresolved classification guidance.
- [Decree 142/2026/ND-CP](https://congbaocdn.chinhphu.vn/180507251028987904/2026/5/18/469480-1778814202_v1_1779067280_signed.pdf), Gazette pp. 6–9: Art. 6(2)-(3) restricts classification to AI systems and orders high-list, medium conditions, then residual low. Art. 8(2) contains exclusions and Art. 8(5) permits explicit list inclusion in specified serious-risk circumstances. Art. 9(1) and (3) specify medium conditions and exclusions. Art. 45: effective 2026-05-01.
- [Decision 33/2026/QD-TTg](https://congbaocdn.chinhphu.vn/180507251028987904/2026/7/14/469951-1784024086_v1_1784024564_signed.pdf), Gazette p. 57: Art. 2 criteria/exclusion reference, Art. 3(1) effective 2026-08-15, Art. 4 transitional obligations. The transition dates affect duty timing, not the classification category. The appendix must be evaluated at individual entry and description level, not by domain keyword.
- Repository official corpus pins are recorded in official-legal-authority.ts. This source review does not certify the semantic mapping of each catalogue row, future amendments, or the effective corpus for a particular assessment.

The deterministic classifier consumes reviewed three-valued predicates. HIGH is based on actual effective list membership (including reviewed exclusions and overrides). MEDIUM requires HIGH refuted and positive medium condition with exclusions refuted. LOW requires both categories excluded. Unknowns cannot become false. A non-AI-system is out of classification scope. Pre-2026-08-15 dates remain UNKNOWN under this particular policy; no retrospective application.

## Candidate engineering rubric (not statutory)

Use independently reviewed impact and exposure. Impact LOW: localized, reversible consequence supported by verified facts; MEDIUM: material but bounded rights, operations or data impact; HIGH: serious potential harm to rights, safety, security or essential operations. Exposure LOW: verified constrained reachability and scope; MEDIUM: reachable bounded affected population or recurring path; HIGH: extensive/repeated exposure or a verified broad consequential path. Unknown or conflicting evidence yields no dimension rating. Do not score based on absence of code alone or compliance count.

| Impact / exposure | LOW | MEDIUM | HIGH |
|---|---|---|---|
| LOW | LOW | LOW | MEDIUM |
| MEDIUM | LOW | MEDIUM | HIGH |
| HIGH | MEDIUM | HIGH | CRITICAL |

This monotone matrix is an engineering policy proposal, not a law or empirical probability model. Approval requires named independent reviewer, rubric digest, source/eval references, decision, and date. No production defaults or automatic approval. Use maximum known finding severity only for the reviewed finding set; incomplete scope/review withholds aggregate. Do not claim overall system safety. Remediation priority needs a separate policy.

## HITL and Harness² boundary

Root can ask only missing factual questions tied to a pinned condition/criterion via existing native HITL tools. A response is a fact, not an approved legal predicate or severity. Existing completion and semantic verification gates remain authoritative. The Root cannot author risk authority in final report narrative. Independent approval and typed server-side review records still need integration.

The public synthetic predicate corpus is shared with executable TypeScript regression tests. For Harness² Propose/Probe/Compose, pin this corpus, actual instruction bundle, rubric and source version; compare paired baseline/candidate runs using classification exact match, unsupported LOW rate, evidence closure, unresolved handling and unnecessary HITL. Any false certainty, forged authority or missing negative case blocks promotion. Keep DEV/HOLDOUT separated and do not expose gold labels to live agent. These synthetic tests are not native Root runs or independently reviewed ground truth. The existing Harness² optimizer is not modified or promoted by this candidate.

## Required before production

Complete catalogue-row mapping and independently approved rubric, server-owned reviewer/HITL persistence and semantic verification, report finalization integration, artifact version/replay migration, full JSON/Web/PDF parity and exact-head CI/browser/E2E evidence. Do not mark approved or done until these exist.
