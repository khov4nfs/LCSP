# Presentation activity operators

These scripts generate **synthetic scenarios**, not actual provider calls, bank transfers or legal assessments. They preserve provenance in manifests, use reserved `.example` account emails, and do not dispatch assessment jobs or email. Generated reports, manifests, credentials and database exports must stay outside commits.

Run from the repository root with a configured `.env`. Build the API first so `@lcsp/api/operations` is available. Preview with `node scripts/seed-presentation-activity.mjs`; only `--apply` inserts the base cohort. A preview never overwrites an existing manifest. Duplicate cohort identities abort rather than updating existing users or financial records.

Set `LCSP_PRESENTATION_REPORT_DIR=reports/presentation-activity-local` for local base seeding and verification. The base operator accepts only the explicitly named production test endpoint or loopback `lcsp_local`; the completion and expansion operators are restricted to local data. Do not run an operator unless the configured database and its manifest describe the intended cohort.

After base seeding, the separate operators cover repository interviews (`enrich-presentation-assessments.mjs`), report artifacts (`complete-presentation-assessments.mjs`), funding expansion (`extend-presentation-billing.mjs`), exceptional orders (`seed-presentation-exceptions.mjs`) and completion events (`backfill-presentation-completion-events.mjs`). The exceptions and event-backfill scripts write when explicitly executed; they are not previews. They require the matching existing manifest and are not scheduled tasks.

`verify-presentation-billing.mjs` reads a repeatable, read-only snapshot to compare wallet balances, both ledger units, funded orders, admissions, settlements and attributed telemetry. It writes verification output to the report directory; it never repairs financial discrepancies.

Fast verification:

```sh
node --test scripts/seed-presentation-activity.test.mjs scripts/enrich-presentation-assessments.test.mjs scripts/extend-presentation-billing.test.mjs
```
