# Configuration and external services

Use the root .env.example as the starting point and the runtime configuration validators as authority. Keep values in a local untracked .env or approved secret store. Do not copy values from the running VPS. Environment overrides take precedence in several scripts; inspect effective targets without logging credentials.

| Area | Configuration identifiers / authority |
| --- | --- |
| PostgreSQL | DATABASE_URL; LANGGRAPH_CHECKPOINT_DATABASE_URL for the separate agent checkpoint store |
| Broker | RABBITMQ_URL; LCSP_ROOT_CAPACITY_RABBITMQ_MANAGEMENT_URL where enabled |
| Internal HTTP | PORT, LCSP_API_BASE_URL, NESTJS_API_BASE_URL, LCSP_AGENT_SERVER_URL |
| Runtime security | WORKER_API_KEY, WORKER_ENVELOPE_ENCRYPTION_KEY |
| Authentication | MFA_SECRET_ENCRYPTION_KEY, OAUTH_GOOGLE_CLIENT_ID, OAUTH_GOOGLE_CLIENT_SECRET, OAUTH_ALLOWED_REDIRECT_ORIGINS |
| Repository credentials | GITHUB_CLI_CREDENTIAL_KEK_ACTIVE_VERSION, GITHUB_CLI_CREDENTIAL_KEK_KEYRING; per-user provider credentials |
| Model configuration | AI_CONFIGURATION_SOURCE, AI_CONFIGURATION_ENCRYPTION_KEY, deepagents/config/model_routes.yaml, admin AI Configuration |
| Billing | BILLING_ADMISSION_MASTER_KEY, MODEL_USAGE_DEBIT, BILLING_SEPAY_* and SEPAY_WEBHOOK_SECRET |
| Email | SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM |
| Audit | AUDIT_EXPORT_DOWNLOAD_SIGNING_SECRET |

The checked-in model route currently declares Anthropic without fallbacks; managed AI configuration may supply other routes. Verify active settings on the candidate instead of copying historical provider chains. Use a scoped demo API key with budget limits; do not distribute a provider credential pool or trigger real payment transfers.

Third-party setup to rehearse: repository access to an authorized demo repository; approved LLM endpoint and model; Google OAuth only if demonstrating that flow; SMTP only with an approved test mailbox; SePay only with an approved demonstration setup. Document the enabled/disabled status, endpoint, required scope and expected failure behavior for each service, without secret values.

This inventory is not an exhaustive validation of all required variables. Confirm the configuration through startup and integration tests. Do not weaken authentication, billing admission or evidence authority to make a demo work.
