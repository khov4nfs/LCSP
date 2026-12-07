# Discovery Marking Signals & Matcher Ranking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** (1) Make the repository pre-scan emit a `TRANSPARENCY_MARKING` control signal for code that marks, labels or discloses AI output; (2) make the rule-to-range matcher rank ranges deterministically by term rarity and stop re-normalising range text once per (rule, range) pair.

**Architecture:** Improvement 1 reuses the existing `CONTROL` signal type and its free-text label inside `explanation`, so no contract enum changes. The matcher already aliases `watermark`/`labeling`/`disclosure` to the term `transparency`, so a label containing `TRANSPARENCY` is matched with no matcher change. Improvement 2 changes only the order of `supportingRangeIds`/`matchedTerms` and caches per-range term sets; the set of candidate rules and ranges and the cap (1,000) stay as they are.

**Tech Stack:** Python 3 + pytest (`deepagents`, run with `uv run`), TypeScript + Jest ESM (`apps/api`), `@lcsp/contracts`.

**Spec:** none saved. Requirements come from the 2026-12-07 investigation of repository evidence discovery. Evidence: `deepagents/tools/common/capabilities/platform/repository_scanner.py:121-133` (5 control categories, no marking category), `apps/api/src/modules/assessment/application/services/repository-discovery-rule-matcher.ts` (`intersectTerms` re-normalises per pair; no ranking; no spec file).

## Global Constraints

- Business-logic docs: "Before implementing or modifying a production handler or business-logic function, write a structured explanation of the business behavior." Five headings exactly: **Business purpose:**, **Business rules:**, **Execution flow:**, **Failure cases:**, **Side effects:**. JSDoc for TypeScript, docstring for Python. Run `pnpm run check:business-logic-docs` and `pnpm run test:business-logic-docs` before submitting. Never regenerate or expand the baseline.
- Value sets: no TS `enum`, no direct string-literal unions; derive types from `as const` objects; domain/API values come from `packages/contracts`.
- Scanner: "never execute customer code or contact a network/model"; "Retain only digests and bounded metadata, never raw source excerpts." `max_ranges` ≤ 10,000; range `explanation` ≤ 2,000 characters.
- Matcher: output must be deterministic; `authorizesAssessment` stays `false`; ranking is "an investigation priority, not a legal conclusion".
- `RTK.md` says to prefix shell commands with `rtk`, and `AGENTS.md` says to run `graphify update .` after code changes. Neither tool is installed in the planning environment; use them if present, otherwise run commands plain.
- Commit messages follow `type(scope): [LCSP-<key>] subject`. Ask the user for the Jira key before the first commit.
- Acceptance numbers: scanner median wall time after the change ≤ 1.10 × median before on the three benchmark directories; matcher spec with 100 rules × 4,000 ranges finishes in under 1,500 ms.

## Review Focus

1. `<label for="email">`, `y_label = ...`, `labels = df["labels"]` and YAML `metadata:` must **not** produce a `TRANSPARENCY_MARKING` range (ML and HTML meanings of "label"/"metadata"). Test in Task 2.
2. A 200,000-character single line (minified bundle) must not stall the scanner. Test in Task 2.
3. Vietnamese disclosure text must match in both NFC and NFD Unicode forms. Test in Task 2.
4. One generic term shared by thousands of ranges must give a bounded (≤ 1,000), deterministic result that does not depend on the order of `sourceRanges`. Test in Task 4.
5. A rule with no hint terms, and a discovery with zero ranges, must produce no candidate and no crash. Test in Task 3.
6. A stored discovery made by the old scanner must be rejected and re-scanned, not reused. Verification in Task 5.

---

### Task 1: Fixtures, dump tool and timing baseline

**Files:**
- Create: `deepagents/tests/fixtures/discovery_marking/repo_media/{generate.py,sign.py,export.py,ui.tsx,form.html,train.py}`
- Create: `deepagents/tests/fixtures/discovery_marking/repo_chat/{chat.py,flags.py}`
- Create: `deepagents/tests/fixtures/discovery_marking/gold.json`
- Create: `deepagents/scripts/dump_discovery.py`, `deepagents/scripts/benchmark_discovery_scan.py`
- Test: `deepagents/tests/test_discovery_marking_fixtures.py`

**Interfaces:**
- Produces: `gold.json` shape `{"repo_media": [Span], "repo_chat": [Span], "negatives": [Span]}` where `Span = {"path": str, "start": int, "end": int, "anchor": str, "family": str}` (`family` omitted for negatives).
- Produces: `python scripts/dump_discovery.py <repo_dir> <out.json> --repository-id <id> --commit-sha <40 hex>` writes the dict returned by `scan_repository_discovery` as JSON.
- Produces: `python scripts/benchmark_discovery_scan.py <dir> [<dir> ...] --runs 3` prints one line per dir: `<name> median_ms=<int> ranges=<int>`.

Fixture content decisions (the implementer writes the code around them):
- `repo_media/generate.py`: one `client.responses.create(` call and, within 40 lines of it, a line calling `embed_watermark(image)`. Family `WATERMARK`.
- `repo_media/sign.py`: a line `from c2pa import Builder` and one using it. Family `C2PA`. No AI call in the file.
- `repo_media/export.py`: a line `ffmpeg ... -metadata comment='AI-generated' ...` (family `METADATA_WRITE`) and one `-map_metadata -1` (family `METADATA_STRIP`, the counter-evidence). No AI call in the file.
- `repo_media/ui.tsx`: a badge string `"AI-generated"`. Family `DISCLOSURE_LABEL`.
- Negatives: `form.html` with `<label for="email">`, `train.py` with `y_label = encoder.transform(y)` and `labels = df["labels"]`.
- `repo_chat/chat.py`: one `client.chat.completions.create(` call and the Vietnamese greeting `"Bạn đang trò chuyện với trợ lý AI"` (family `DISCLOSURE_GREETING`). `repo_chat/flags.py`: `AI_DISCLOSURE_ENABLED = False` (family `DISCLOSURE_FLAG`).

- [ ] **Step 1: Write the failing test** `test_gold_anchors_match_fixture_lines` and `test_negatives_exist`: for every span in `gold.json`, assert the file exists and `anchor` is a substring of lines `start..end`; assert each negative anchor is present.
- [ ] **Step 2: Run** `cd deepagents && uv run pytest tests/test_discovery_marking_fixtures.py -v`. Expected: FAIL (fixtures missing).
- [ ] **Step 3: Create the fixture files and `gold.json`** per the decisions above, until both tests pass.
- [ ] **Step 4: Implement `dump_discovery.py` and `benchmark_discovery_scan.py`** as thin wrappers over `scan_repository_discovery` (benchmark uses `time.perf_counter`, reports the median of `--runs`).
- [ ] **Step 5: Record the baseline.** Run `uv run python scripts/benchmark_discovery_scan.py ../apps/web ../apps/api . --runs 3`. Save the three lines in the PR description. Single-run reference from the investigation: web 2.9 s, api 4.7 s, deepagents 6.4 s.
- [ ] **Step 6: Commit** `git add deepagents/tests/fixtures/discovery_marking deepagents/tests/test_discovery_marking_fixtures.py deepagents/scripts && git commit -m "test(assessment): [LCSP-<key>] add marking fixtures and scan benchmark"`.

---

### Task 2: `TRANSPARENCY_MARKING` scanner signal (Improvement 1)

**Files:**
- Modify: `deepagents/tools/common/capabilities/platform/repository_scanner.py:121-133` (append one entry to `_DISCOVERY_CONTROL_PATTERNS`)
- Test: `deepagents/tests/test_repository_scanner.py`, `deepagents/tests/test_discovery_marking_fixtures.py`

**Interfaces:**
- Consumes: the `(label, pattern, relevance)` tuple shape of `_DISCOVERY_CONTROL_PATTERNS`; `scan_repository_discovery(workspace_path, *, repository_id, commit_sha, ...)`.
- Produces: ranges with `signalType == "CONTROL"` and `"TRANSPARENCY_MARKING"` inside `explanation`, for the pattern families below. Append the entry **last** so a line matching an existing category keeps that category (the scanner takes the first match per line).

Pattern families (positive forms the tests pin; do not match bare `metadata` or bare `label`):
`c2pa`, `Content Credentials`, `synthid`; `watermark` identifiers (`embed_watermark`, `add_invisible_watermark`); ffmpeg `-metadata` and `-map_metadata`; the strings `AI-generated`, `Generated by AI`, `Made with AI`; names `AI_DISCLOSURE_*` and `ai_disclosure*`; Vietnamese `trợ lý AI`, `do AI tạo`, `được tạo bởi AI`, `do trí tuệ nhân tạo tạo`.

- [ ] **Step 1: Write the failing tests** in `test_repository_scanner.py`:
  - `test_marking_signal_positive_forms` (parametrized): each of `from c2pa import Builder`, `embed_watermark(image)`, `ffmpeg -i a.mp4 -metadata comment='AI-generated' b.mp4`, `-map_metadata -1`, `badge = 'AI-generated'`, `caption = 'Generated by AI'`, `AI_DISCLOSURE_ENABLED = False`, `greeting = "Bạn đang trò chuyện với trợ lý AI"` produces exactly one range whose `explanation` contains `TRANSPARENCY_MARKING`.
  - `test_marking_signal_negative_forms`: `<label for="email">Email</label>`, `y_label = encoder.transform(y)`, `labels = df["labels"]`, YAML line `metadata:` produce no such range.
  - `test_marking_signal_matches_nfc_and_nfd`: the Vietnamese greeting in `unicodedata.normalize("NFC", s)` and `"NFD"` both match.
  - `test_marking_pattern_pathological_line_is_fast`: files containing `"a" * 200_000 + " watermark"` and `"watermar" * 50_000` scan in under 2.0 s.
  - `test_marking_signal_in_file_without_invocation_and_near_invocation`: one range in a file with no AI call; one range 10 lines from an AI call.
  - `test_existing_control_category_keeps_precedence`: a line matching both retention and marking is labelled with the retention category.
  In `test_discovery_marking_fixtures.py`: `test_scanner_covers_every_gold_span` (each gold span has a `TRANSPARENCY_MARKING` range with the same `path` and `startLine`) and `test_scanner_ignores_negatives`.
- [ ] **Step 2: Run** `cd deepagents && uv run pytest tests/test_repository_scanner.py tests/test_discovery_marking_fixtures.py -v -k "marking or gold or negatives"`. Expected: FAIL.
- [ ] **Step 3: Implement** the new `_DISCOVERY_CONTROL_PATTERNS` entry `("TRANSPARENCY_MARKING", <compiled pattern>, "AI_CONTROL")`. Use only linear-time constructs (no nested quantifiers). Apply `unicodedata.normalize("NFC", line)` before matching this entry only, if the scanner does not already normalise lines.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Regression run** `uv run pytest tests/test_repository_scanner.py tests/test_assessment_discovery_boundary.py tests/test_assessment_discovery_evaluation.py tests/test_repository_retrieval_eval.py tests/test_discovery_files_eval.py -q`. If a test asserts exact range counts on an existing fixture and fails because of the new signal, update that expectation only when the added range is a genuine `TRANSPARENCY_MARKING` match, and list each change in the PR description.
- [ ] **Step 6: Timing gate.** Rerun the Task 1 benchmark. Median per directory must be ≤ 1.10 × baseline; if not, simplify the pattern and repeat.
- [ ] **Step 7: Commit** `git add deepagents/tools/common/capabilities/platform/repository_scanner.py deepagents/tests && git commit -m "feat(assessment): [LCSP-<key>] detect AI output marking and disclosure signals"`.

---

### Task 3: Matcher characterization and per-range term cache

**Files:**
- Create: `apps/api/src/modules/assessment/application/services/repository-discovery-rule-matcher.spec.ts`
- Create: `apps/api/test/fixtures/discovery-marking-media.json`, `apps/api/test/fixtures/discovery-marking-chat.json` (generated, see Step 1)
- Modify: `apps/api/src/modules/assessment/application/services/repository-discovery-rule-matcher.ts`

**Interfaces:**
- Consumes: `buildRepositoryDiscoveryRuleCandidates(input: {discovery: SubmitRepositoryDiscovery; rules: readonly DiscoveryRuleMatchRule[]; acceptedFacts: readonly DiscoveryRuleMatchFact[]; resolvedQuestions?: ...}): RepositoryDiscovery`; `submitRepositoryDiscoverySchema` from `@lcsp/contracts/assessment-domain`.
- Produces: internal `observedTermsOf(range: RepositoryDiscovery["sourceRanges"][number]): ReadonlySet<string>` (terms of `path`, `symbol`, `signalType`, `explanation`, `technologyRelevance`), called once per range per builder call and reused for every rule. Behaviour must be identical to the current `intersectTerms`.

- [ ] **Step 1: Generate fixtures** with `cd deepagents && uv run python scripts/dump_discovery.py tests/fixtures/discovery_marking/repo_media ../apps/api/test/fixtures/discovery-marking-media.json --repository-id fixture-media --commit-sha 0123456789abcdef0123456789abcdef01234567`, and the same for `repo_chat` (`fixture-chat`). Load them in the spec with `readFileSync(new URL("../../../../../test/fixtures/<name>.json", import.meta.url))` and parse with `submitRepositoryDiscoverySchema`.
- [ ] **Step 2: Write characterization tests that pass on current code**: `it("makes a rule a candidate when one term is shared")`; `it("sets NEEDS_CONTEXT when knownGaps is non-empty")`; `it("skips a rule with no hint terms")` (empty `contract`, empty `criteria`); `it("returns no candidates for a discovery with zero ranges")`; `it("never sets authorizesAssessment true")`; `it("matches a watermark rule to a TRANSPARENCY_MARKING range through the transparency alias")` using the media fixture and a rule with `contract.keywords = ["watermark"]`.
- [ ] **Step 3: Write the failing performance test** `it("matches 100 rules against 4,000 ranges in under 1,500 ms")`. Build the ranges by cloning the fixture's ranges with unique `rangeId` and `path`; build 100 rules with 25 hint strings each (`contract.keywords`).
- [ ] **Step 4: Run** `cd apps/api && NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts repository-discovery-rule-matcher`. Expected: characterization PASS, performance FAIL. If workspace packages are not built, run `pnpm --dir ../.. run build:runtime-packages` once first.
- [ ] **Step 5: Implement `observedTermsOf`** and replace the per-pair `intersectTerms` normalisation with a lookup in a `Map<string, ReadonlySet<string>>` built once per call. Update the JSDoc of every function you touch to the five-heading format.
- [ ] **Step 6: Run** the Step 4 command. Expected: all PASS, same results as before.
- [ ] **Step 7: Commit** `git add apps/api/src/modules/assessment/application/services apps/api/test/fixtures && git commit -m "perf(assessment): [LCSP-<key>] cache range term sets in discovery rule matcher"`.

---

### Task 4: Deterministic range ranking (Improvement 2)

**Files:**
- Modify: `apps/api/src/modules/assessment/application/services/repository-discovery-rule-matcher.ts`
- Test: `apps/api/src/modules/assessment/application/services/repository-discovery-rule-matcher.spec.ts`

**Interfaces:**
- Consumes: `observedTermsOf` from Task 3.
- Produces (internal): `termWeightsOf(ruleTermLists: readonly (readonly string[])[]): ReadonlyMap<string, number>` with `weight(t) = ln((R + 1) / (df(t) + 1)) + 1`, where `R` is the number of rules with at least one term and `df(t)` the number of those rules containing `t`.
- Ordering contract of `ruleCandidates[].supportingRangeIds`: score descending (score = sum of weights of the rule's terms found in the range's observed terms), then `path` ascending, `startLine` ascending, `rangeId` ascending. Ranges added only through use-case links have score 0 and follow all scored ranges in the same tie order. `matchedTerms`: weight descending then alphabetical, still at most 100. Candidate inclusion, `state`, the 1,000 cap and `ruleRelevance` are unchanged.

- [ ] **Step 1: Write the failing tests**:
  - `it("ranks a range matching a rare term above one matching a common term")`.
  - `it("orders equal scores by path, startLine, rangeId")`.
  - `it("returns the same supporting range set as before, only reordered")` (compare with the Task 3 expectations by sorted ids).
  - `it("is invariant to the order of sourceRanges")`: shuffle with a seeded generator, `ruleCandidates` deep-equal.
  - `it("keeps at most 1,000 supporting ranges and the first five are the lowest path/startLine ties when 3,000 ranges share one term")`.
  - `it("ranks every gold marking range in the top 10 among 200 retention/audit distractors")`: media fixture plus 200 synthetic `AUDIT_LOGGING`/`RETENTION` ranges; five rules, four with hint `audit`, one marking rule with hints `["watermark", "audit"]`. Gold paths and lines come from `gold.json`. Same test for the chat fixture with hints `["disclosure", "audit"]`.
- [ ] **Step 2: Run** the Task 3 Step 4 command. Expected: new tests FAIL, earlier ones PASS.
- [ ] **Step 3: Implement** `termWeightsOf`, the scoring and the ordering above in `buildRepositoryDiscoveryRuleCandidates`. Update the JSDoc of every function you touch (five headings).
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Broader run** `NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config ./jest.config.ts assessment-repository-discovery assessment-discovery-interview assessment-fact-need-discovery`. Expected: PASS (they consume the builder's output).
- [ ] **Step 6: Commit** `git add apps/api/src/modules/assessment/application/services && git commit -m "feat(assessment): [LCSP-<key>] rank discovery ranges by term rarity"`.

---

### Task 5: Rollout verification and gates

**Files:**
- Test: `deepagents/tests/test_repository_scanner.py`

**Interfaces:**
- Consumes: `validate_repository_discovery_error(discovery, *, repository_id, commit_sha, source_path_prefix, scanner_signature=None, graph_index_version=None) -> str | None` and `ensure_repository_discovery` in `repository_scanner.py` (starts around line 2869).

- [ ] **Step 1: Write** `test_discovery_from_previous_scanner_signature_is_rejected_and_rescanned`: build a discovery with `scanner_signature` set to a different sha256, assert `validate_repository_discovery_error(...)` returns a non-`None` message, and assert `ensure_repository_discovery` produces a new discovery whose `scannerSignature` equals the current one. If `ensure_repository_discovery` cannot be called without a sandbox, test through the narrowest function that decides reuse and say so in the test docstring.
- [ ] **Step 2: Run** `cd deepagents && uv run pytest tests/test_repository_scanner.py -k previous_scanner_signature -v`. Expected: PASS. If it fails or reveals that an in-flight assessment would fail instead of re-scan, **stop and report to the user** before continuing.
- [ ] **Step 3: Confirm matcher call frequency.** Read `assessment-repository-discovery.service.ts` around the `buildRepositoryDiscoveryRuleCandidates` call (about line 342) and write in the PR description whether it runs once per recommendation request or on every details read, and whether it runs inside a database transaction.
- [ ] **Step 4: Run the gates** from the repository root: `pnpm run check:business-logic-docs`, `pnpm run test:business-logic-docs`, `pnpm run typecheck`, then `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b' apps/api/src/modules/assessment/application/services/repository-discovery-rule-matcher.ts apps/api/src/modules/assessment/application/services/repository-discovery-rule-matcher.spec.ts`. Expected: gates pass; `rg` prints nothing.
- [ ] **Step 5: Run `graphify update .`** if available.
- [ ] **Step 6: PR description** lists: baseline and after scan medians for the three directories; the matcher benchmark before and after (the investigation replica measured 3,288 ms vs 108 ms at 100 rules × 3,934 ranges, and 1,455 ms vs 75 ms at 50 × 3,467); changed fixture expectations from Task 2; the Step 3 finding.

---

## Out of scope (separate decisions)

- Image and audio generation calls such as `client.images.generate(` and `client.audio.speech.create(` are not recognised as AI invocations by `_DISCOVERY_DIRECT_CALL_PATTERN`, so media products form no use case. Worth a follow-up because marking duties target exactly those products.
- Marking logic more than 40 lines from an AI call, inside a file that also has an AI call, is not captured by the "nearby" branch.
- Lowering the 1,000-range cap, requiring two shared terms for candidacy, and editing the stop-word list (`data`, `model`, `system` are dropped today). These need measurement on real repositories with engineer-labelled spans.
- PDF word-splitting in the legal text (for example `Nhà cung c ấp` in Luật 134).

## Rollback

Revert the commits. The scanner signature is a hash of the scanner source, so reverting changes it back and cached discoveries re-scan; matcher ordering is recomputed on every call and stores nothing new.
