# Contributing to LCSP

[Local setup](README.md#getting-started) · [Repository conventions](AGENTS.md) · [Contributors](CONTRIBUTORS.md) · [Security policy](SECURITY.md)

A useful change is one a reviewer can reproduce. For a finding that looks wrong, show which evidence should change the decision. For a workflow bug, describe the starting state, the action and the state you expected to see.

> [!IMPORTANT]
> Report vulnerabilities through the [private reporting channel](SECURITY.md#reporting-a-vulnerability). Use synthetic data in public examples. Keep customer repositories, prompts, access tokens and production traces out of issues and pull requests.

## Start a change

1. Fork the repository or use a branch if you have write access. Start from the latest `develop`.
2. Follow the [development setup](README.md#getting-started). Check your database and queue targets before starting the stack.
3. Read the conventions for the area you are changing. Keep unrelated formatting, generated artifacts and migrations out of the diff.
4. For a bug, add a focused test that fails before the fix. Keep the test and run it again after the change.

## Choose the right checks

Run commands from the repository root. Replace example test paths with the file you changed.

| Area | Focused verification |
| --- | --- |
| [Web](apps/web/AGENTS.md) | `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test path/to/example.test.ts` and exercise the affected flow in a browser in both languages |
| [API](apps/api/AGENTS.md) | `pnpm --filter @lcsp/api exec jest --config ./jest.config.ts path/to/example.spec.ts` |
| [Agents](deepagents/AGENTS.md) | `(cd deepagents && uv run pytest tests/test_example.py -v)` |
| [Shared contracts](packages/contracts/AGENTS.md) | `pnpm run check:contracts` and tests for the affected consumers |
| Documentation | Preview the rendered Markdown, check links and verify commands against the workspace scripts |

For business logic, follow the [documentation standard](docs/developer/business-logic-documentation-standard.md) and run both checks.

```bash
pnpm run check:business-logic-docs
pnpm run test:business-logic-docs
```

### Changes to agent behavior

Edit the English and Vietnamese sources in [instruction modules](deepagents/instructions/modules). Regenerate the compatibility files and check them from the same directory.

```bash
cd deepagents
uv run python -m scripts.sync_instruction_modules
uv run python -m scripts.sync_instruction_modules --check
```

Test the affected workflow with a known result and a missing fact. For example, a configurable retention period should prompt a question when the operator knows the deployed value. Keep the operator’s words separate from the model’s interpretation. Document which tests used fixtures and which used live services.

## Open a pull request

- Target `develop` and fill in the [pull request template](.github/pull_request_template.md). If a Jira issue exists, include its actual `LCSP-123` style key in the title for automatic linking.
- Explain the user impact, how the change works and how reviewers can verify it. List commands run, results and any checks you skipped.
- Include redacted screenshots for UI changes. For schema or deployment changes, explain compatibility, data impact and rollback.
- Review the [CI results](https://github.com/khov4nfs/LCSP/actions) and resolve failures relevant to the change.

See [licensing](LICENSE.md) for the project terms. Thank you for helping reviewers understand what the evidence supports.
