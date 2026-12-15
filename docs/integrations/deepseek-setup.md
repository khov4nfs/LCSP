# DeepSeek setup

Status: implementation prepared locally; live verification pending an API key. Existing connections and assignments have not been changed. No production data or prices were seeded.

## Admin setup after receiving a key

1. Open **AI configuration → Connections → Add connection**.
2. Set Name to `DeepSeek`, Management provider to `DeepSeek`, Protocol to `Anthropic`, Base URL to `https://api.deepseek.com/anthropic`; enter the key in the password field.
3. Open **Models → Add model**, choose this connection and click **Load models**. Select the exact ID returned by discovery. Enter a display name if the provider omits one. Discovery fills advertised context capacity and can lower, but never increase, the draft output limit.
4. Start with a modest output limit suitable for the task, e.g. 4,096 tokens for the initial smoke test. Choose **Thinking: Disabled** for response formatting and other tasks requiring forced structured output. Reasoning tasks may use **Enabled** and **Low/High/Maximum** effort.
5. Choose assignments explicitly, save the complete configuration, then use **Test model call**. The test sends one short request with thinking disabled, may incur provider charges and does not debit a customer wallet. It checks connectivity, not a full assessment or the configured reasoning mode.
6. Add a deliberate customer tariff in **Model pricing** for each selected route before enabling paid assessments. This integration does not guess prices from model names or copy another provider's rates.

The worker continues using `AI_CONFIGURATION_SOURCE=SERVER`. No DeepSeek-specific environment key is needed; the existing server encryption key and worker authentication must remain correctly configured. No database migration is introduced.

## Implemented scope

- Explicit `DEEPSEEK` provider adapter, using authenticated GET `https://api.deepseek.com/models` for discovery.
- Official Anthropic-compatible inference endpoint, reusing the existing per-connection SDK transport and encrypted key storage.
- Bounded optional thinking and effort settings; incompatible provider/protocol combinations and disabled-thinking plus explicit effort are rejected by shared validation.
- DeepSeek's documented default thinking is sent explicitly as enabled so the SDK can recognize it and avoid forced-tool combinations unsupported by the provider. Other providers retain existing defaults.
- Existing Anthropic usage normalization covers uncached input, cached input, cache writes, output and separately reported reasoning. Reasoning is part of output, not added again to the total. Absence of separate reasoning metadata does not prove no reasoning occurred.
- Offline native-SDK tool round trip preserves assistant thinking blocks and tool IDs; no prompt/thinking content is added to application logs by this integration.

Model discovery is supported. DeepSeek balance polling, provider request history and quota email monitoring are **not implemented** by this adapter; TeamSocLo monitoring capabilities do not transfer automatically.

## Verification boundary

Local tests use synthetic fixtures and an in-memory HTTP transport, not a provider key. They verify request construction and normalization, not provider availability, account quota, model quality or real billing settlement.

After a key is available:

- Load the live model list and verify capacities against the actual account.
- Run the small connection probe, then a tool round trip and structured-output task.
- Run one small assessment with one rule; compare provider response model ID and usage with invocation records.
- Confirm the configured tariff, wallet debit and replay behavior once, without duplicate deductions.
- Check streaming and reasoning metadata with a real response before claiming full production readiness.

## Official sources

- [Anthropic compatibility and tool constraints](https://api-docs.deepseek.com/guides/anthropic_api/)
- [Model discovery](https://api-docs.deepseek.com/api/list-models/)
- [Thinking and effort](https://api-docs.deepseek.com/guides/thinking_mode/)
- [Pricing](https://api-docs.deepseek.com/quick_start/pricing/)

These provider capabilities can change; the live model list is the authority for exact IDs and advertised limits.
