# LCSP-437 — Vietnamese risk policy and engineering rubric candidate

Status: engineering rubric explicitly authorized for automatic acceptance by the project owner on 2026-12-05. This authorization is not independent legal certification. Source review dated 2026-12-05.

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

This monotone matrix is an engineering policy proposal, not a law or empirical probability model. The engineering matrix is now the versioned LCSP automatic policy; the product owner's explicit authorization replaces the manual rubric approval step. Runtime must still validate factual inputs. Use maximum known finding severity only for the reviewed finding set; incomplete scope/review withholds aggregate. Do not claim overall system safety. Remediation priority needs a separate policy.

## HITL and Harness² boundary

Root can ask only missing factual questions tied to a pinned condition/criterion via existing native HITL tools. A response is a fact, not an approved legal predicate or severity. Existing completion and semantic verification gates remain authoritative. The Root cannot author risk authority in final report narrative. The owner explicitly authorized automatic acceptance of agent risk reasoning. The immutable report carries the bound basis; server computes engineering severity without manual approval. The binding checks do not certify semantic correctness.

The public synthetic predicate corpus is shared with executable TypeScript regression tests. For Harness² Propose/Probe/Compose, pin this corpus, actual instruction bundle, rubric and source version; compare paired baseline/candidate runs using classification exact match, unsupported LOW rate, evidence closure, unresolved handling and unnecessary HITL. Any false certainty, forged authority or missing negative case blocks promotion. Keep DEV/HOLDOUT separated and do not expose gold labels to live agent. These synthetic tests are not native Root runs or independently reviewed ground truth. The existing Harness² component guidance includes evidence-first risk reasoning and minimal HITL, and the candidate protocol has eight question-necessity scenarios. Actual native comparative probe execution and promotion remain unverified.

## Annex verification

The official Gazette PDF (printed pages 59–71) was checked row by row, including continued rows at page boundaries and the two conformity columns. The runtime navigation inventory contains I.1–3, II.1–7, III.1–2, IV.1–2, V.1, VI.1–31 (46 total). The point-a conformity column contains II.4–7, III.2 and V.1; all other rows are point-b. The full description and Article 2 exclusions must be applied to each system; these navigation labels are not standalone predicates. No claim of independent legal review or completed system-specific semantic verification.

## Required before production

Complete system-specific statutory catalogue application with authenticated effective-source bindings, measure native risk/HITL semantic correctness, verify cross-runtime compatibility and actual JSON/Web/PDF output, and obtain exact-head CI/browser/E2E evidence. The engineering rubric is owner-authorized for auto acceptance, not independent legal certification.
