# Database and demonstration data

The source of truth is apps/api/prisma/schema.prisma plus the ordered SQL migration history in apps/api/prisma/migrations. Do not substitute a production dump or use prisma db push in place of the migration history.

For an explicitly isolated local database, after dependency installation:

```bash
pnpm --filter @lcsp/api prisma:generate
pnpm --filter @lcsp/api prisma:migrate:deploy
```

The dev dispatcher also runs these. Verify the database target, empty schema and migration status; rerun migration deployment to verify no pending migrations. Test any populated upgrade on a separate synthetic database.

## Existing seeds (inventory, not a combined execution order)

| Path | Purpose and restriction |
| --- | --- |
| apps/api/scripts/seed-users-with-balances.ts | Customer accounts/wallets; can reset existing customer credentials, never use on real accounts |
| apps/api/scripts/seed-google-admins.ts | Existing member identities; **not suitable as a generic handover seed** |
| apps/api/scripts/seed-customer-assessments.ts | Assessment scenarios; review dependencies and target guards |
| apps/api/scripts/seed-billing-revenue-demo.ts | Billing demo; synthetic only |
| apps/api/scripts/seed-model-reconciliation-demo.ts | Reconciliation demo; synthetic only |
| scripts/seed-legal-dev.mjs | Legal data development seed |
| scripts/dev-seed-model-pricing.mjs | Model pricing development seed |
| scripts/seed-presentation-activity.mjs | Synthetic presentation cohort; requires preview, explicit apply and matching manifest |

See scripts/README-presentation-activity.md for the existing presentation cohort and verifier. These scripts have different assumptions; do not concatenate them indiscriminately or use remote overrides.

## Account handover

| Role | Intended local account | Credential delivery |
| --- | --- | --- |
| Admin | Dedicated synthetic admin, pending isolated seed implementation | Private handover |
| Customer | Dedicated synthetic customer, pending isolated seed implementation | Private handover |

The public repo must not contain active demo passwords or personal account credentials. The final seed must generate or receive unique passwords, use reserved synthetic identities, refuse production and unrelated existing accounts, preserve ledger consistency and demonstrate safe reruns. Verify both roles can sign in and cannot access unauthorized resources.

A complete demo includes legal source/active rules, repository snapshot, assessment/HITL, evidence, risk/report, pricing, wallet and audit/reconciliation. Mark synthetic seeded outcomes as synthetic, not live agent findings. The unified seed and its fresh-database test are pending.
