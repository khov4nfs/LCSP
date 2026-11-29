# LCSP-426 baseline route and component inventory

Task 0.4 baseline of the assessment routes, their organisms, molecules, BFF routes and backend state sources, plus the mapping of coverage-matrix rows to repository code.

Method and limits:

- The Figma file was not accessible, so rows were mapped only from `figma.label`, `section`, `classification`, `figma-inventory.tsv` and repository code (JSDoc frame references, `docs/design/lcsp-next-component-registry.md`, route and import tracing).
- Every row is `BASELINED`. No row is `IN_PROGRESS`, `IMPLEMENTED`, `VERIFIED` or `DISPOSITIONED`. `transitions` are intentionally empty (Task 0.3, deferred).
- `components: []` means no existing implementation could be supported from code. Those rows are implementation work in their phase.
- `backend.state` uses exported contract constant names from `packages/contracts/src` (for example `ASSESSMENT_LIFECYCLE_STATES.PREPARING`, `RULE_AUDIT_STATUSES.RUNNING`). `NONE` means no contract constant exists or the row is a pure design-system row.
- `route` for dialogs, popovers and drawers uses the parent Next pattern plus `?overlay=<name>`. State frames of one page share that page's route.

## Route to component map

| route | page file | organism | key molecules | BFF routes | backend state source |
|---|---|---|---|---|---|
| `/assessments` | `apps/web/src/app/(workspace)/assessments/page.tsx` | `TrackingAssessmentsPage` -> `AssessmentList` (`features/tracking/components/organisms`) | `AssessmentRow`, `AssessmentFilterToolbar`, `AssessmentRowActions`, `TrackingEmptyState`, `TrackingPagination`, `TrackingError`, `RenameAssessmentDialog`, `DeleteAssessmentDialog` (workspace) | `GET /api/assessments/tracking/overview`, `GET /api/workspace`, `PATCH` and `DELETE /api/assessments/[id]` | `ASSESSMENT_LIFECYCLE_STATES` bucketed client-side by `resolveAssessmentListPresentation`; `TRACKING_TRUST_STATUSES`. Rename and delete: `NONE` (no contract constant) |
| `/assessments/new` | `apps/web/src/app/(workspace)/assessments/new/page.tsx` | `CreateAssessmentForm` (`features/workspace/components/organisms`) | shadcn `Card`, `Field`, `Input`, `Textarea`, `Alert`; schema `features/workspace/schemas/create-assessment.schema` | `POST /api/assessments` | `ASSESSMENT_LIFECYCLE_STATES.CREATED`; permission `ASSESSMENT_ACTIONS.create`; limits `ASSESSMENT_FIELD_LIMITS` |
| `/assessments/[id]` (setup, lifecycle `PREPARING`) | `apps/web/src/app/(workspace)/assessments/[id]/page.tsx` | `AssessmentChatView` delegates to `RepositorySetupStep` -> `RepositorySetupLayout`, `RepositorySetupList`, `RepositorySetupConversation` (`features/assessment-flow/components/organisms`) | `SetupStepper`, `GitProviderCard`, `GitProviderQuestion`, `SecureConnectionForm`, `RepositoryPicker`, `SourceVersionPicker`, `SetupStatusPanel`, `RepositoryConnectionResult` | `GET /api/assessments/[id]`, `/repository-setup`, `/repository-setup/complete`, `/repository-setup/repositories/[snapshotId]`, `/repository-connection`, `/snapshots`, `/api/provider-credentials/*`, `/api/github/*` | `ASSESSMENT_LIFECYCLE_STATES.PREPARING`, `REPOSITORY_SCAN_JOB_STATUSES`, `ASSESSMENT_REPOSITORY_PROVIDERS`, `REPOSITORY_SET_ERROR_CODES`, `ASSESSMENT_ERROR_CODES` |
| `/assessments/[id]` (workspace, lifecycle after setup) | same page file | `AssessmentChatView` -> `AssessmentWorkspaceLayout`, `AssessmentOutcomeSummary`, `FindingList`, `AssessmentConversation`, `RuleAuditPicker`, `AssessmentDiscoveryOverview` -> `AssessmentDiscoveryInterview` (`features/assessment-runtime/components/organisms`) | `AssessmentInteractionBar`, `AssessmentRuntimeControls`, `SourceVersionSummary`, `EvidenceInspector`, `EvidenceRelationshipViewer`, `LegalRuleOutput` (via `ConversationDecisionTurn`), `ConversationQuestionTurn`, `StructuredAnswerControl`, `AuditProgressPanel`, `SelectableRuleList`, `DiscoveryProgress`, `SuggestedAnswerDecision`, `ContextQuestionCard`, `DiscoveryRepositoryProgress`, `SuggestedRuleList`; right panel `AssessmentContextPanel` mounted by `AssessmentAppShell` | `/api/assessments/[id]`, `/human-requests`, `/human-requests/[requestId]/answers`, `/events`, `/runtime/control`, `/runtime/stop`, `/runtime/continue`, `/rules`, `/rule-audits`, `/rule-audits/[requestId]` (+ `/retry`, `/exports`, `/exports/[exportId]/download`), `/discovery-runs` (+ `/latest`, `/[runId]`, `/[runId]/details`, `/[runId]/context-answers`, `/[runId]/context-answers/[proposalId]/review`), `/reconcile-orphaned`, `/session-export/download` | `ASSESSMENT_LIFECYCLE_STATES`, `AGENT_EXECUTION_STATES`, `ASSESSMENT_RUNTIME_CONTROL_STATES` / `_ACTIONS`, `HUMAN_RESOLUTION_REQUEST_STATUSES`, `RULE_AUDIT_STATUSES`, `RULE_AUDIT_PROGRESS_STATES`, `ASSESSMENT_AUDIT_MODES`, `ASSESSMENT_DISCOVERY_RUN_STATUSES`, `DISCOVERY_INTERVIEW_PROPOSAL_STATUSES`, `RULE_DECISION_APPLICABILITIES`, `RULE_DECISION_COMPLIANCE_OUTCOMES`. The web-only `CUSTOMER_ASSESSMENT_STATES` (`features/assessment-runtime/config/customer-assessment-states.ts`) is derived from these by `customerAssessmentState` |
| `/assessments/[id]/provenance` | `apps/web/src/app/(workspace)/assessments/[id]/provenance/page.tsx` | `AssessmentProvenanceView` | shadcn `Alert`, `Badge`, `Card`, `buttonVariants` (no dedicated molecules) | `GET /api/assessments/[id]/provenance`, `GET /api/assessments/[id]/provenance/download` | `ARTIFACT_LIFECYCLE_STATES` (per artifact); `ASSESSMENT_PROVENANCE_SCHEMA_VERSION` |
| `/assessments/[id]/report` | `apps/web/src/app/(workspace)/assessments/[id]/report/page.tsx` | `AssessmentReportView` | `AssessmentReportActions`, `ReportRepositorySet` | `GET /api/assessments/[id]/artifacts/[artifactId]/report`, `/download`, `/report.pdf`, `GET /api/assessments/[id]/repository-setup` | `ASSESSMENT_REPORT_PUBLICATION_STATES.published`, `ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT`, `ASSESSMENT_REPORT_OUTCOME_BUCKETS` |

Related non-assessment routes claimed by matrix rows (outside the R6 `assessments` filter):

| route | page file | organism | key molecules | BFF routes | backend state source |
|---|---|---|---|---|---|
| `/workspace` (shell, Quick actions) | `apps/web/src/app/(workspace)/workspace/page.tsx`, layout `(workspace)/layout.tsx` | `AppShell` -> `AssessmentAppShell`, `AppSidebar` | `SidebarNavItem`, `AccountPopover`, `QuickActionsDialog`, `QuickActionRow`, `RecentFilterPopover`, `RecentAssessmentItem` | `/api/workspace`, `/api/workspace/runtime-events` | `NONE` |
| `/workspace/compliance` | `apps/web/src/app/(workspace)/workspace/compliance/page.tsx` | `InformationRequestsDashboard` -> `TrackingCompliancePage` | `RequestCard`, `InformationRequestList`, `RequestDetail`, `ResponseForm`, `StructuredAnswerControl` | `/api/assessments/tracking/obligations*`, `/api/assessments/[id]/human-requests*` | `HUMAN_RESOLUTION_REQUEST_STATUSES` |
| `/workspace/reports` | `apps/web/src/app/(workspace)/workspace/reports/page.tsx` | `TrackingReportsPage` | `DocumentCollection`, `DocumentGalleryCard`, `GalleryListToggle`, `AssessmentReportActions` | `/api/assessments/tracking/reports` | `ASSESSMENT_REPORT_PUBLICATION_STATES.published` |
| `/laws/[lawId]` | `apps/web/src/app/(workspace)/laws/[lawId]/page.tsx` | `LegalDocumentReaderPage` | `ProvisionSearch` | `/api/legal-library/*` | `NONE` |

## Mapping summary

- Rows: 171, all `BASELINED`.
- Rows with at least one component: 131. Rows with no component (unmapped): 40.
- Rows with at least one verified existing test file: 124 (listed test files exist and import or render the mapped component or BFF route).
- Rows with components but no existing test: R020 (Create form), R085 (legal document reader), R108 (P01 Create), R140 (Partial JSON export).
- The five assessment routes are each claimed by at least one row `route` (R6 satisfied).

## Unmapped frames

Rows with `components: []`. They keep `expectedBehavior` derived from the label and become implementation work in their phase. Rows marked "(no route)" are reference containers or DS gaps with neither route nor components.

| row | node | label | note |
|---|---|---|---|
| R001 | 1662-658 | 08 Final SaaS UI - Light (primary authority) | authority container, no route (children carry the behavior) |
| R002 | 1428-2 | 01 Assessment - Post Migration | authority container, no route |
| R003 | 1450-2 | 02 Assessment Interaction States - Post Migration | authority container, no route |
| R004 | 10-2 | 03 LCSP Wireframes (IA/flow only) | `REFERENCE_ONLY`, no route |
| R005 | 1451-2 | Flow map | reference, no route |
| R012 | 1728-9744 | Assessment activity | activity overlay not implemented; runtime work turns exist inline only |
| R013 | 1737-12930 | Main search | Findings tab has no search field |
| R014 | 1737-12949 | Main outcome filter | Findings tab has no outcome filter |
| R015 | 1737-13073 | Provenance search | provenance view has no search |
| R016 | 1737-13092 | Provenance filter | provenance view has no filter |
| R039 | 1744-12448 | Source preview overlay | no overlay implemented |
| R040 | 1744-12458 | Setup request overlay | no overlay implemented |
| R041 | 1729-10203 | Setup overlay | no overlay implemented |
| R042 | 1729-10210 | Scan failed overlay | no overlay implemented (failure shows inline in setup) |
| R043 | 1662-8503 | 88 Concept (reference only) | `REFERENCE_ONLY`, no route |
| R052 | 1728-11475 | All requests overlay | no overlay implemented |
| R053-R057 | 1733-10598 .. 10626 | Retention policy, Identity verification, Access permissions, Data export scope, Consent flow | content-specific question samples; likely dynamic-content variants of R008, confirm in Task 0.3 |
| R063 | 1728-9804 | Progress overlay | no overlay; progress is inline in `RuleAuditPicker` |
| R069 | 1737-14051 | Result filter 1 | no result filter implemented |
| R070 | 1737-14070 | Result filter 2 | no result filter implemented |
| R074-R076 | 1952-60641 .. 60752 | Paused preview 1-3 | `StreamingOutputMessage` has no paused rendering |
| R078, R079 | 1748-49493, 1748-49505 | Evidence overlay 1, 2 | no evidence overlay; evidence renders inline |
| R080-R084 | 1733-10417 .. 10445 | Account verification, Privacy notice, Access control, Removal requests, Consent findings | content-specific finding samples; likely dynamic variants of R010/R077, confirm in Task 0.3 |
| R088 | 1728-9816 | Audit trail export | no audit trail export in the customer report flow |
| R090 | 1728-9933 | CSV export | no CSV export implemented |
| R092 | 1728-11481 | All reports overlay | no overlay implemented |
| R160 | 1681-1312 | State: Sparse | `PANEL_STATES` has no sparse state |
| R162 | 1681-1322 | State: Filtered | `PANEL_STATES` has no filtered state |
| R171 | 1681-1305 | Tone: Muted | `STATUS_BADGE_TONES` has no muted tone |

## Production wiring notes

These components exist and are cited by Figma frame JSDoc but are not rendered by any production page (only by tests or `app/preview-compliance`). Rows that map to them are baselined against the component, not against a live route:

- `StreamingOutputMessage` / `ActivityTimeline` (R060, R071-R073): used only in `selected-rule-audit-streaming.test.tsx`.
- `SelectableRuleList` and `RuleSelectionToolbar` (R058, R150): since P6.A both are mounted by `RuleAuditPicker`; this line is kept only as the baseline record (before P6.A they were test-only).
- `AssessmentContextPanel` is mounted by `AssessmentAppShell` (production) and `app/preview-compliance`.

Other observations:

- The Assessments list page is owned by the `tracking` feature (`TrackingAssessmentsPage`), not `workspace` or `assessment-flow`.
- Repository setup does not have its own route: it renders inside `/assessments/[id]` while the lifecycle state is `PREPARING` (`AssessmentChatView` returns `RepositorySetupStep`).
- Workspace tabs (Overview, Findings, Information requests, Source and evidence) are local state in `AssessmentChatView` (`ASSESSMENT_WORKSPACE_TABS`), not URL segments, so all four tab frames share route `/assessments/[id]`.

## Contract constants not found

No exported constant exists in `packages/contracts/src` for the items below. Matrix rows use `NONE` or the nearest real constant, and later phases should add contracts where backend state is needed:

- Assessment PBAC actions other than create: `ASSESSMENT_ACTIONS` only defines `create` (`assessment:create`). Rename, delete, read, pause and resume permissions have no constant (rows R093-R107 use permission `NONE`).
- Assessment rename and delete outcomes (success, failure) have no dedicated state or error code beyond `ASSESSMENT_ERROR_CODES` (`notFound`, `conflict`).
- Invalid repository URL (R024): only the client-side `REPOSITORY_SETUP_ISSUES.repositoryUrlInvalid` and `REPOSITORY_URL_MAX_LENGTH`; no contract error code.
- Setup "resume saved setup" and "waiting for rules" are derived in `RepositorySetupStep` (`waitingForRules`, `isStatusView`); nearest constants are `REPOSITORY_SCAN_JOB_STATUSES.waitingForContext` and `ASSESSMENT_LIFECYCLE_STATES.PREPARING`.
- Personal access token authentication (R116): `REPOSITORY_AUTHENTICATION_MODES` has only app and CLI credential modes.
- Customer-facing assessment states (`CUSTOMER_ASSESSMENT_STATES`: `UNAVAILABLE`, `SELECTING_RULES`, `WORKING`, `WAITING`) are web-only config derived by `customerAssessmentState`, not contract constants.
- Overlay, search and filter UI states (R012-R016, R039-R042, R052, R063, R069-R070, R078-R079, R092) have no backend state.
- `HUMAN_RESOLUTION_REQUEST_STATUSES` is used for information requests; web code still compares lowercase `"open"` / `"OPEN"` raw strings in `AssessmentChatView` (candidate cleanup, not a Task 0.4 change).

## Baseline visual defects

Captured by `tests/e2e/lcsp-426/capture.spec.ts` (`CAPTURE_KIND=before`, row R019 `/assessments`, widths 1440/1280/768/390; viewport height grows for capture only so inner scroll containers show fully). Evidence: `docs/implementation/lcsp-426/evidence/R019/before-<width>.png` plus `before-<width>.clip.json`.

- Local capture runs need `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` (installed `chromium-1243/chrome-win64/chrome.exe`) or `pnpm exec playwright install`, because Playwright wants chromium 1255 while 1243 is installed.
- The document-level overflow check (`scrollWidth - innerWidth <= 0`) is weak evidence: it passed at all four widths even though the table is clipped inside shell containers. The `.clip.json` files (elements with overflow-x hidden/clip/auto/scroll whose `scrollWidth > clientWidth`) are the stronger signal; they are recorded but not asserted yet.
- R019 @768: the Updated, Coverage and Status columns are visible; the "Next action" column and row action menus (columns after Status) are cut off ("View...", "Answ...") inside the table card, reachable only by in-card horizontal scroll.
- R019 @390: the table is clipped even earlier: the "Updated" column is cut mid-value ("Nov 18, 2") and Coverage, Status and Next action are not visible. Inner clip: `div.relative.w-full.overflow-x-auto`, scrollWidth 858 vs clientWidth 358 at 390 (736 at 768).
- R019 @1440 and @1280: no inner clipping recorded.
- Sidebar "Recents" shows "Unable to load recent assessments" in the capture because the fixture API on :3102 does not serve the workspace assessment list; this is a capture-data gap, not an app defect. Only `/api/assessments/tracking/overview` is mocked for R019.
