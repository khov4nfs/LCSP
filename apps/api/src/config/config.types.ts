import type { CodeReuseMode } from "@lcsp/contracts/assessment-domain";
import type { ModelUsageDebitMode } from "@lcsp/contracts/billing";

export interface DatabaseConfig {
  url: string;
}

export interface OAuthConfig {
  googleClientId: string;
  googleClientSecret: string;
  allowedRedirectOrigins: string[];
}

export interface GithubCliConfig {
  executablePath: string;
  metadataTimeoutMs: number;
  discoveryTimeoutMs: number;
  archiveTimeoutMs: number;
  maxJsonOutputBytes: number;
  maxDiscoveryOutputBytes: number;
  maxStderrBytes: number;
  maxArchiveBytes: number;
  maxConcurrentMetadataProcesses: number;
  maxConcurrentArchiveProcesses: number;
}

export interface GitlabCliConfig {
  executablePath: string;
  timeoutMs: number;
  maxJsonOutputBytes: number;
}

export interface BitbucketCliConfig {
  executablePath: string;
  timeoutMs: number;
  maxJsonOutputBytes: number;
}

export interface GithubCredentialPersistenceConfig {
  activeKekVersion: string;
  encodedKekKeyring: string;
}

export interface RabbitMqConfig {
  url: string;
  exchange: string;
}

export interface OutboxConfig {
  pollIntervalMs: number;
  batchSize: number;
  maxAttempts: number;
  brokerConnectTimeoutMs: number;
  brokerPublishTimeoutMs: number;
}

export interface SePayConfig {
  webhookSecret: string;
  timestampSkewSeconds: number;
}

export interface WorkerConfig {
  apiKey: string;
}

export interface EmailConfig {
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  smtpFrom: string;
}

export interface OrchestrationConfig {
  debug: boolean;
}

export interface BillingReconciliationSweeperConfig {
  enabled: boolean;
  intervalMs: number;
}

/** One scheduled discovery job: whether the API enqueues it, and how often. */
interface LegalDiscoveryJobConfig {
  enabled: boolean;
  intervalMs: number;
}

/**
 * Continuous compliance monitoring. `enabled` gates only the background runners (polling, legal checks);
 * the subscription API stays available regardless.
 */
export interface ComplianceMonitoringConfig {
  /** Per-instance webhook requests allowed per minute and monitor/source pair. */
  webhookRateLimit?: number;
  /** The polling fallback interval for published legal changes. */
  legalSweepIntervalMs?: number;
  enabled: boolean;
  /** Per-repository branch-head poll interval. */
  pollIntervalMs: number;
  /** Quiet window before a burst of changes becomes one ready event. */
  settleMs: number;
  /** Repositories claimed per poll tick. */
  batchSize: number;
  /** Consecutive failures that open the monitor's circuit breaker (resume is a customer action). */
  failureThreshold: number;
}

/** Automated legal discovery schedule. Off by default; each job has its own switch and interval. */
export interface LegalDiscoveryConfig {
  enabled: boolean;
  /** Whether an administrator may start the VBPL backfill; independent of the scheduled jobs. */
  vbplBackfillEnabled: boolean;
  jobs: {
    congBaoDiscover: LegalDiscoveryJobConfig;
    congBaoCheckLibrary: LegalDiscoveryJobConfig;
    vbplDiscover: LegalDiscoveryJobConfig;
    vbplCheckLibrary: LegalDiscoveryJobConfig;
  };
}

export interface BillingConfig {
  sePayBankName: string;
  sePayBankAccountNumber: string;
  sePayAccountHolder: string;
  sePayQrUrlTemplate: string;
  admissionMasterKey: string;
  reconciliationSweeper: BillingReconciliationSweeperConfig;
}

/**
 * WP8 model-usage microcredit debit rollout gate configuration.
 * Rationale: Isolated from customer-payment BillingConfig so SePay config invariants stay intact
 * while defaulting to OFF and permitting explicit ON only on the authorized environment/database pairs.
 */
export interface ModelUsageDebitConfig {
  mode: ModelUsageDebitMode;
}

/**
 * Reassessment code-impact rollout (D8).
 * Rationale: OFF never analyses code changes, SHADOW records per-rule code verdicts without counting code reuse,
 * ENFORCED lets the verdicts gate reuse. The content cap bounds provider reads per plan; files beyond it stay UNKNOWN.
 */
export interface ReassessmentConfig {
  codeReuseMode: CodeReuseMode;
  codeImpactMaxContentFiles: number;
}

/**
 * MFA security encryption key configuration.
 * Rationale: Injected into Auth security utilities via ConfigService to eliminate unvalidated process.env reads.
 */
export interface MfaConfig {
  secretEncryptionKey: string;
}

/**
 * Platform file and snapshot storage configuration.
 * Rationale: Centralizes artifact paths and temporary snapshot directories for GitHub integration and document storage.
 */
export interface StorageConfig {
  artifactStoragePath: string;
  snapshotArchiveCacheDir: string;
}

export const NODE_ENVS = {
  development: "development",
  production: "production",
  test: "test",
} as const;

export type NodeEnv = (typeof NODE_ENVS)[keyof typeof NODE_ENVS];

export interface CorsConfig {
  allowedOrigins: string[];
}

export interface AppConfig {
  nodeEnv: NodeEnv;
  port: number;
  agentServerUrl: string;
  database: DatabaseConfig;
  oauth: OAuthConfig;
  cors: CorsConfig;
  githubCli: GithubCliConfig;
  gitlabCli: GitlabCliConfig;
  bitbucketCli: BitbucketCliConfig;
  providerAvailability: {
    bitbucketRestEnabled: boolean;
    azureDevOpsRestEnabled: boolean;
    externalIdentitySchemaReady: boolean;
  };
  githubCredentialPersistence: GithubCredentialPersistenceConfig;
  rabbitmq: RabbitMqConfig;
  outbox: OutboxConfig;
  sepay: SePayConfig;
  worker: WorkerConfig;
  email: EmailConfig;
  orchestration: OrchestrationConfig;
  billing: BillingConfig;
  legalDiscovery: LegalDiscoveryConfig;
  complianceMonitoring: ComplianceMonitoringConfig;
  modelUsageDebit: ModelUsageDebitConfig;
  reassessment: ReassessmentConfig;
  mfa: MfaConfig;
  storage: StorageConfig;
}
