# LCSP — Academic delivery (Fall 2026)

Tracking: LCSP-451. This directory is the entry point for the handover, not a declaration that a release has passed. Keep the same PR for implementation and verification. Do not create a final tag or deploy until the evidence in [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) is complete.

## Handover map

| School requirement | Source / artifact |
| --- | --- |
| Database table creation | [Prisma schema](../apps/api/prisma/schema.prisma), [ordered migrations](../apps/api/prisma/migrations) |
| Database demo data | [DATABASE_AND_DEMO.md](DATABASE_AND_DEMO.md) |
| All software modules and installation | [INSTALLATION.md](INSTALLATION.md), apps/api, apps/web, deepagents, deepagents-langgraph, packages |
| Libraries, frameworks and tools | [DEPENDENCIES_AND_AI.md](DEPENDENCIES_AND_AI.md), pnpm-lock.yaml, deepagents/uv.lock |
| Internal configuration and third-party APIs | [CONFIGURATION.md](CONFIGURATION.md), .env.example |
| Demo roles and credentials | [DATABASE_AND_DEMO.md](DATABASE_AND_DEMO.md); distribute credentials separately |
| Demo input, outputs and AI datasets | [DEPENDENCIES_AND_AI.md](DEPENDENCIES_AND_AI.md) |
| Installation and execution video | Pending actual clean-install recording |
| Same version as defense and retention | [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) |

The Fall 2026 instructions also require three review minutes, group meeting minutes if applicable, 15 supervisor meeting records, all component reports and final report, presentation slides and a response to council 1.1 recommendations for council 1.2. The thesis title must exactly match the assigned title. Submit these to the school portal in the designated categories; do not publish personal or confidential academic records in this public repository. Retain the exact defense package for at least three months after final defense; if an accepted defense version differs from the submission, deliver the updated version within one week.

No institutional exemption, license choice, video, live run or release approval is asserted here.
