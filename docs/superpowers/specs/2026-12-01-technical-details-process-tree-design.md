# Technical Details as a Process Tree (rule → task → step) — Design

Follow-up to `2026-12-01-runtime-technical-details-design.md` (sub-project A). Branch: `feat/LCSP-428-assessment-flow`.

## Problem

"Chi tiết kỹ thuật" under each work turn is a flat list: one line per event (time · action · tool category · duration ·
result count · tokens). The customer cannot see the order of the work: which rule the system was investigating, which
delegated task ran inside it, and what each repository step actually looked at. Sub-project A deliberately omitted the
file path or search keyword of a step, so "Search text · 4 results" says nothing about *what* was searched.

Why a tree cannot be built from today's events:

- `RULE_INVESTIGATION_STARTED` (written by `start-rule-investigation.handler.ts`) carries no rule identity.
- Tool and model activity events carry no `taskId` and no rule; only `TASK_STARTED` / `TASK_FINISHED` carry `taskId`
  (the `task()` tool call id; a task has no title).
- The runner holds each tool's arguments in memory (`SearchTrace.on_tool_start`) but never publishes them.

## Goals

- Show the process as nested, collapsible groups: **rule → task → step**, each group with a status, duration, step
  count and token total.
- Show a bounded `target` per repository step: the file path or the search text, truncated and secret-scrubbed.
- Keep legacy events (no `target`, no rule id) rendering as before, inside a generic group.

## Non-goals

- Exact attribution of tool steps under parallel tasks (see "Attribution rule"; approach B — stamping every event with
  rule/task — is deferred until parallelism is observed to mislead).
- Task titles (the runtime does not record one).
- Showing tool arguments other than path/search text, tool names, or file contents.
- Changing the conversation turn projection, the run-status timeline, or the rule result card.

## Design

### 1. Contract (`packages/contracts/src/assessment/agentic-runtime.ts`)

- `assessmentActivityDetailSchema` gains optional `target: z.string().trim().min(1).max(ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_TARGET_LENGTH)`
  with `MAX_TARGET_LENGTH = 160` in `ASSESSMENT_ACTIVITY_DETAIL_LIMITS`. Single line (no `\n`, `\r`).
- `assessmentActivityPayloadSchema` gains optional `assessmentRuleId: z.string().trim().min(1).max(200)` (same shape as every other rule id in the contract;
  set only by the rule-investigation domain event). Both fields are optional so persisted events stay valid.
- The payload stays a strict object: see Rollout notes.

### 2. Runner (`deepagents/assessment_root/tools.py`)

- `SearchTrace.on_tool_start` already keeps `args`. A pure helper `_activity_target(tool, args)` derives the target:
  `read_file`, `ls` → `file_path` / `path`; `glob` → `pattern`; `grep`, `search_code_text` → `pattern` / `query`;
  `search_code_graph`, `trace_call_path`, `get_repository_architecture` → no target.
- It collapses whitespace to one line and truncates to 160 characters with a trailing ellipsis. It returns `None` for
  anything that is not a non-empty string.
- The runner omits a target when its credential redactor would change the full value, before truncation or generic
  stream redaction. `_publish_result` adds `data["target"]` when present. The API independently validates it.

### 3. API (`publish-agent-stream-event`)

- `activity-detail.ts`: `buildActivityDetail` reads `data.target`, and keeps it only for tool categories that may carry
  one (LIST_FILES, FIND_FILES, SEARCH_TEXT, READ_FILE), never for a model call.
- `safeActivityTarget` normalizes whitespace, **drops only `target`** on a credential match, redaction marker or control
  character, and truncates accepted values to the contract maximum. The publish handler applies the check before the
  generic stream sanitizer so rejected targets reach neither the stream journal nor the canonical ledger.
- `start-rule-investigation.handler.ts` adds `assessmentRuleId: request.assessmentRuleId` to the activity payload.
- Storage consequence: `target` is persisted in the append-only event ledger and appears in exports. This was accepted
  explicitly; the scrub reduces but cannot eliminate sensitive keywords.

### 4. Web — projection (`apps/web/src/features/assessment-runtime`)

- `target` travels inside `TechnicalEvent.detail` (already copied by `technicalOf`). `TechnicalEvent` gains optional
  `assessmentRuleId` and `ruleConcept`; `technicalOf` copies the id, and a post-pass at the end of `projectConversation`
  fills `ruleConcept` from the `concepts` map (`detail.case.coverage`) it already builds, so no component needs the case.
- New pure util `utils/technical-timeline.ts` — `buildTechnicalTimeline(events, { running })` returns an ordered tree:
  - **Rule group**: opened by a `RULE_INVESTIGATION_STARTED` event, closed by the next one or end of turn. Title =
    `ruleConcept`; a missing rule id or concept gives the generic "Rule investigation" title.
  - **General group**: events before the first rule start in the turn. It is named "General steps", not
    "Preparation", because a work turn resumed after a human question also starts without a rule start event.
  - **Task group** (inside a rule group): opened by `TASK_STARTED`, closed by the `TASK_FINISHED` with the same
    `taskId`; numbered "Task N" in order of appearance within the rule.
  - **Step**: every other event.
  - Group fields: `status` (`ACTIVE` when its group is open and the turn is running, else `DONE`), `durationMs`
    (first → last event timestamp), `stepCount`, `usage` (tokens counted once per invocation id).
- **Attribution rule:** a step is placed inside a task group only while exactly one task is open for that rule; with
  zero or two-plus open tasks it stays at rule level. A wrong attribution is worse than a flatter tree.
- A turn with no rule start renders as before: one flat preparation group, no extra nesting.

### 5. Web — rendering

- `ConversationTechnicalDetails` maps the tree: rule groups are nested `<details>`; `open` for the ACTIVE group, closed
  otherwise. Group summary: title · status text · duration · "N steps" · tokens. Status is conveyed by text, not colour.
- New molecules under `components/molecules/`: `technical-process-group.tsx` (rule or task disclosure) and an extension
  of `conversation-technical-event-row.tsx` that renders `target` on its own line in `font-mono`, `break-all`, with the
  full text in a shared Tooltip accessible by hover and keyboard focus. Shortened identifiers use the same primitive.
  FAILED and TRUNCATED outcome markers are unchanged.
- No raw label key, event type or tool name is ever printed (unchanged from A).

### 6. i18n (`packages/i18n`, vi + en)

New keys under `work`: `technicalGeneralSteps`, `technicalRuleGroup` (`{name}`), `technicalRuleGroupGeneric`,
`technicalTaskGroup` (`{index}`), `technicalGroupSteps` (`{count}`), `technicalGroupActive`, `technicalGroupDone`,
`technicalTargetLabel`. Update `types.ts` accordingly.

## Error handling

- Invalid, secret-like, oversized or multi-line `target`: dropped alone; the activity is still recorded.
- Unknown or missing rule id/concept: generic group title, never the id.
- Task start without finish (crash/interrupt): the group stays ACTIVE only while the turn runs; otherwise DONE with
  duration to the last event.
- Duplicate or out-of-order events: grouped by `sequence`, which the projection already sorts.

## Testing

- Contracts: `target` bounds, newline rejection, strict payload still rejects unknown keys, legacy payload valid.
- API (`activity-detail.spec.ts`): `target` kept for READ_FILE/SEARCH_TEXT, dropped for a model call, dropped for each
  secret pattern, truncated at 160, never dropping the rest of the detail; `start-rule-investigation` spec asserts
  `assessmentRuleId`.
- Python (`tools` tests): `_activity_target` per tool, whitespace collapse, truncation, non-string → `None`;
  `_publish_result` includes `target` only when present.
- Web util: single rule, two rules, preparation group, one task, two overlapping tasks (steps stay at rule level),
  unfinished task, running vs finished, legacy events without rule id.
- Web component: nested disclosure open/closed state, a visible target with a keyboard-focusable Tooltip trigger,
  text status, and no raw keys.
- i18n parity test for vi/en.
- Gates: `pnpm run check:business-logic-docs`, canonical-terminology, scoped web/api/contracts/python tests.

## Rollout notes

No migration. The activity payload is a strict object, so once the new API records `target` or `assessmentRuleId`, a
reader built before this change rejects those events and the timeline page fails to load. Deploy contracts and web
before or with the API, and do not roll the API back without keeping the new schema in readers. The agent container
must restart to publish `target`; events recorded earlier simply have none and render as today.
