import { Logger, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { CqrsModule } from "@nestjs/cqrs";

import { AuditModule } from "../../platform/audit/audit.module.js";
import { RbacModule } from "../../platform/rbac/rbac.module.js";
import { ReadEvidenceSourceHandler } from "./application/queries/read-evidence-source/read-evidence-source.handler.js";
import { AssessmentSourceController } from "./presentation/http/assessment-source.controller.js";
import { WorkerApiKeyGuard } from "../../platform/rbac/guards/worker-api-key.guard.js";
import { PinSnapshotHandler } from "./application/commands/pin-snapshot/pin-snapshot.handler.js";
import { StreamSnapshotArchiveHandler } from "./application/queries/stream-snapshot-archive/stream-snapshot-archive.handler.js";
import { ListRepositoryConnectionsHandler } from "./application/queries/list-repository-connections/list-repository-connections.handler.js";
import { REPOSITORY_CONNECTION_REPOSITORY } from "./application/ports/persistence/repository-connection.repository.js";
import { REPOSITORY_SNAPSHOT_REPOSITORY } from "./application/ports/persistence/repository-snapshot.repository.js";
import { PROVIDER_CREDENTIAL_REPOSITORY } from "./application/ports/persistence/provider-credential.repository.js";
import { CREDENTIAL_STORE } from "./application/ports/security/credential-store.port.js";
import { ACTIVE_PROVIDER_CREDENTIAL_RESOLVER } from "./application/ports/security/active-provider-credential.resolver.js";
import { CREDENTIAL_AUTHORIZATION_RESOLVER } from "./application/ports/security/credential-authorization-resolver.port.js";
import { KEY_ENCRYPTION_KEY_PROVIDER } from "./application/ports/security/key-encryption-key-provider.port.js";
import type { AppConfig } from "../../config/config.types.js";
import { SnapshotArchiveCache } from "./infrastructure/github/snapshot-archive-cache.js";
import { PrismaRepositoryConnectionRepository } from "./infrastructure/persistence/prisma-github-integration.repository.js";
import { PrismaRepositorySnapshotRepository } from "./infrastructure/persistence/prisma-repository-snapshot.repository.js";
import { PrismaProviderCredentialRepository } from "./infrastructure/persistence/prisma-credential.repositories.js";
import { PrismaDatabaseCredentialStore } from "./infrastructure/persistence/prisma-database-credential.store.js";
import { PrismaCredentialAuthorizationResolver } from "./infrastructure/persistence/prisma-credential-authorization.resolver.js";
import { PrismaActiveProviderCredentialResolver } from "./infrastructure/persistence/prisma-active-provider-credential.resolver.js";
import { PrismaCredentialPersistenceUnitOfWork } from "./infrastructure/persistence/prisma-credential-persistence.unit-of-work.js";
import { EnvelopeEncryptionService } from "./infrastructure/security/envelope-encryption.service.js";
import { ProductionConfiguredKeyEncryptionKeyProvider } from "./infrastructure/security/production-configured-key-encryption-key.provider.js";
import { providerOrUnavailable } from "./infrastructure/repository-provider-availability.js";
import { InternalSnapshotController } from "./presentation/http/internal-snapshot.controller.js";
import { GitHubIntegrationController } from "./presentation/http/github-integration.controller.js";
import { GitHubCredentialRequestGuard } from "./presentation/http/github-credential-request.guard.js";
import { DiscoverGitHubRepositoriesHandler } from "./application/commands/discover-github-repositories/discover-github-repositories.handler.js";
import { ConnectGitHubCliRepositoryHandler } from "./application/commands/connect-github-cli-repository/connect-github-cli-repository.handler.js";
import { ConfigureProviderCredentialHandler } from "./application/commands/configure-provider-credential/configure-provider-credential.handler.js";
import { DisconnectProviderCredentialHandler } from "./application/commands/disconnect-provider-credential/disconnect-provider-credential.handler.js";
import { ConnectAssessmentRepositoryHandler } from "./application/commands/connect-assessment-repository/connect-assessment-repository.handler.js";
import {
  GITHUB_REPOSITORY_PROVIDER,
  REPOSITORY_PROVIDER_REGISTRY,
  type GitHubRepositoryProviderPort,
} from "./application/ports/github-repository-provider.port.js";
import {
  GitHubCliProviderError,
  GitHubCliRepositoryProvider,
} from "./infrastructure/github/github-cli-repository.provider.js";
import { GITHUB_CREDENTIAL_ERROR_CODES } from "@lcsp/contracts/github-integration";
import { CONFIG_WORKSPACE_ROOT } from "../../config/config.js";
import {
  GITHUB_ARCHIVE_TRANSPORT,
  REPOSITORY_ARCHIVE_TRANSPORT_REGISTRY,
  type GitHubArchiveTransportPort,
} from "./application/ports/github-archive-transport.port.js";
import { GitHubSecureArchiveHttpTransport } from "./infrastructure/github/github-secure-archive-http.transport.js";
import {
  assertGitHubCliRuntime,
  resolveGitHubCliExecutablePath,
} from "./infrastructure/github/github-cli-runtime.validator.js";
import {
  GitLabCliProviderError,
  GitLabCliRepositoryProvider,
} from "./infrastructure/gitlab/gitlab-cli-repository.provider.js";
import { ConfiguredRepositoryProviderRegistry } from "./infrastructure/repository-provider.registry.js";
import { GitLabSecureArchiveHttpTransport } from "./infrastructure/gitlab/gitlab-secure-archive-http.transport.js";
import {
  assertGitLabCliRuntime,
  resolveGitLabCliExecutablePath,
} from "./infrastructure/gitlab/gitlab-cli-runtime.validator.js";
import { BitbucketSecureArchiveHttpTransport } from "./infrastructure/bitbucket/bitbucket-secure-archive-http.transport.js";
import { BitbucketRestRepositoryProvider } from "./infrastructure/bitbucket/bitbucket-rest-repository.provider.js";
import { AzureDevOpsSecureArchiveHttpTransport } from "./infrastructure/azure-devops/azure-devops-secure-archive-http.transport.js";
import { AzureDevOpsRestRepositoryProvider } from "./infrastructure/azure-devops/azure-devops-rest-repository.provider.js";
import { CREDENTIAL_PROVIDERS } from "@lcsp/contracts/github-integration";
import { PrismaModule } from "../../infrastructure/prisma/prisma.module.js";
import { PrismaService } from "../../infrastructure/prisma/prisma.service.js";
import { isExternalIdentitySchemaCompatible } from "./infrastructure/external-identity-schema.readiness.js";
import { RuntimeHydrationTicketLifecycle } from "./application/services/runtime-hydration-ticket-lifecycle.service.js";
import { RepositoryRevisionResolver } from "./application/services/repository-revision-resolver.service.js";
import { RepositoryChangeDetectorService } from "./application/services/repository-change-detector.service.js";
import { CommitArchiveStreamService } from "./application/services/commit-archive-stream.service.js";
import { REPOSITORY_CHANGE_SET_REPOSITORY } from "./application/ports/persistence/repository-change-set.repository.js";
import { PrismaRepositoryChangeSetRepository } from "./infrastructure/persistence/prisma-repository-change-set.repository.js";
import { FinalizeRuntimeHydrationTicketHandler } from "./application/commands/finalize-runtime-hydration-ticket/finalize-runtime-hydration-ticket.handler.js";
import { ReconcileRuntimeHydrationTicketHandler } from "./application/commands/reconcile-runtime-hydration-ticket/reconcile-runtime-hydration-ticket.handler.js";

/**
 * Wires active GitHub/GitLab repository adapters, fail-closed provider readiness, immutable snapshot streaming, and mechanical sandbox hydration across HTTP, CQRS, and Prisma adapters.
 */
@Module({
  imports: [CqrsModule, RbacModule, PrismaModule, AuditModule],
  controllers: [
    GitHubIntegrationController,
    InternalSnapshotController,
    AssessmentSourceController,
  ],
  providers: [
    PinSnapshotHandler,
    RepositoryRevisionResolver,
    RepositoryChangeDetectorService,
    CommitArchiveStreamService,
    StreamSnapshotArchiveHandler,
    RuntimeHydrationTicketLifecycle,
    FinalizeRuntimeHydrationTicketHandler,
    ReconcileRuntimeHydrationTicketHandler,
    ListRepositoryConnectionsHandler,
    ReadEvidenceSourceHandler,
    DiscoverGitHubRepositoriesHandler,
    ConnectGitHubCliRepositoryHandler,
    ConfigureProviderCredentialHandler,
    DisconnectProviderCredentialHandler,
    ConnectAssessmentRepositoryHandler,
    {
      provide: REPOSITORY_PROVIDER_REGISTRY,
      inject: [GITHUB_REPOSITORY_PROVIDER, ConfigService, PrismaService],
      useFactory: async (
        githubProvider: GitHubRepositoryProviderPort,
        configService: ConfigService<AppConfig, true>,
        prisma: PrismaService,
      ) => {
        const cwd = CONFIG_WORKSPACE_ROOT;
        const githubCli = configService.get("githubCli", { infer: true });
        const gitlab = configService.get("gitlabCli", { infer: true });
        const gitlabProvider = providerOrUnavailable(
          () => {
            const executablePath = resolveGitLabCliExecutablePath(
              gitlab.executablePath,
              { cwd },
            );
            assertGitLabCliRuntime(executablePath, { cwd });
            return new GitLabCliRepositoryProvider({
              ...gitlab,
              executablePath,
              workspaceRoot: cwd,
            });
          },
          () =>
            new GitLabCliProviderError(
              GITHUB_CREDENTIAL_ERROR_CODES.providerClientUnavailable,
            ),
        );

        const bitbucketProvider = new BitbucketRestRepositoryProvider({
          timeoutMs: githubCli.metadataTimeoutMs,
          maxArchiveBytes: githubCli.maxArchiveBytes,
        });
        const azureDevOpsProvider = new AzureDevOpsRestRepositoryProvider({
          timeoutMs: githubCli.metadataTimeoutMs,
          maxArchiveBytes: githubCli.maxArchiveBytes,
        });
        const providerAvailability = configService.get("providerAvailability", {
          infer: true,
        });
        const disabledProviders = new Set<
          | typeof CREDENTIAL_PROVIDERS.bitbucket
          | typeof CREDENTIAL_PROVIDERS.azureDevOps
        >();
        const activationRequested =
          providerAvailability.bitbucketRestEnabled ||
          providerAvailability.azureDevOpsRestEnabled;
        const schemaAssertion =
          providerAvailability.externalIdentitySchemaReady;
        const databaseSchemaReady =
          activationRequested &&
          schemaAssertion &&
          (await isExternalIdentitySchemaCompatible(prisma));
        if (activationRequested && schemaAssertion && !databaseSchemaReady) {
          new Logger("GitHubIntegrationModule").warn(
            "Bitbucket and Azure DevOps remain unavailable because the active database does not match the external credential identity schema",
          );
        }
        if (
          !providerAvailability.bitbucketRestEnabled ||
          !databaseSchemaReady
        ) {
          disabledProviders.add(CREDENTIAL_PROVIDERS.bitbucket);
        }
        if (
          !providerAvailability.azureDevOpsRestEnabled ||
          !databaseSchemaReady
        ) {
          disabledProviders.add(CREDENTIAL_PROVIDERS.azureDevOps);
        }

        // Register the native adapters while deployment flags and the active database schema enforce operation readiness.
        return new ConfiguredRepositoryProviderRegistry(
          new Map([
            [CREDENTIAL_PROVIDERS.github, githubProvider],
            [CREDENTIAL_PROVIDERS.gitlab, gitlabProvider],
            [CREDENTIAL_PROVIDERS.bitbucket, bitbucketProvider],
            [CREDENTIAL_PROVIDERS.azureDevOps, azureDevOpsProvider],
          ]),
          disabledProviders,
        );
      },
    },
    SnapshotArchiveCache,
    WorkerApiKeyGuard,
    PrismaRepositoryConnectionRepository,
    PrismaRepositorySnapshotRepository,
    PrismaProviderCredentialRepository,
    EnvelopeEncryptionService,
    PrismaDatabaseCredentialStore,
    PrismaCredentialAuthorizationResolver,
    PrismaCredentialPersistenceUnitOfWork,
    GitHubCredentialRequestGuard,
    {
      provide: GITHUB_ARCHIVE_TRANSPORT,
      inject: [ConfigService],
      useFactory: (
        configService: ConfigService<AppConfig, true>,
      ): GitHubArchiveTransportPort => {
        const cli = configService.get("githubCli", { infer: true });
        return new GitHubSecureArchiveHttpTransport({
          timeoutMs: cli.archiveTimeoutMs,
          maxArchiveBytes: cli.maxArchiveBytes,
        });
      },
    },
    {
      provide: GITHUB_REPOSITORY_PROVIDER,
      inject: [ConfigService],
      useFactory: (
        configService: ConfigService<AppConfig, true>,
      ): GitHubRepositoryProviderPort => {
        const cli = configService.get("githubCli", { infer: true });
        return providerOrUnavailable(
          () => {
            const executablePath = resolveGitHubCliExecutablePath(
              cli.executablePath,
              { cwd: CONFIG_WORKSPACE_ROOT },
            );
            assertGitHubCliRuntime(executablePath, {
              cwd: CONFIG_WORKSPACE_ROOT,
            });
            return new GitHubCliRepositoryProvider({
              ...cli,
              executablePath,
              workspaceRoot: CONFIG_WORKSPACE_ROOT,
            });
          },
          () =>
            new GitHubCliProviderError(
              GITHUB_CREDENTIAL_ERROR_CODES.providerClientUnavailable,
            ),
        );
      },
    },
    {
      provide: REPOSITORY_ARCHIVE_TRANSPORT_REGISTRY,
      inject: [GITHUB_ARCHIVE_TRANSPORT, ConfigService],
      useFactory: (
        githubTransport: GitHubArchiveTransportPort,
        configService: ConfigService<AppConfig, true>,
      ) => {
        const cli = configService.get("githubCli", { infer: true });
        const gitlab = new GitLabSecureArchiveHttpTransport({
          timeoutMs: cli.archiveTimeoutMs,
          maxArchiveBytes: cli.maxArchiveBytes,
        });
        const bitbucket = new BitbucketSecureArchiveHttpTransport({
          timeoutMs: cli.archiveTimeoutMs,
          maxArchiveBytes: cli.maxArchiveBytes,
        });
        const azureDevOps = new AzureDevOpsSecureArchiveHttpTransport({
          timeoutMs: cli.archiveTimeoutMs,
          maxArchiveBytes: cli.maxArchiveBytes,
        });
        return {
          get(provider: string): GitHubArchiveTransportPort {
            if (provider === CREDENTIAL_PROVIDERS.github)
              return githubTransport;
            if (provider === CREDENTIAL_PROVIDERS.gitlab) return gitlab;
            if (provider === CREDENTIAL_PROVIDERS.bitbucket) return bitbucket;
            if (provider === CREDENTIAL_PROVIDERS.azureDevOps)
              return azureDevOps;
            throw new Error(
              `repository_archive_transport_unavailable:${provider}`,
            );
          },
        };
      },
    },
    {
      provide: REPOSITORY_CONNECTION_REPOSITORY,
      useExisting: PrismaRepositoryConnectionRepository,
    },
    {
      provide: REPOSITORY_SNAPSHOT_REPOSITORY,
      useExisting: PrismaRepositorySnapshotRepository,
    },
    PrismaRepositoryChangeSetRepository,
    {
      provide: REPOSITORY_CHANGE_SET_REPOSITORY,
      useExisting: PrismaRepositoryChangeSetRepository,
    },
    {
      provide: PROVIDER_CREDENTIAL_REPOSITORY,
      useExisting: PrismaProviderCredentialRepository,
    },
    {
      provide: KEY_ENCRYPTION_KEY_PROVIDER,
      inject: [ConfigService],
      useFactory: (configService: ConfigService<AppConfig, true>) => {
        const kek = configService.get("githubCredentialPersistence", {
          infer: true,
        });
        return new ProductionConfiguredKeyEncryptionKeyProvider(
          kek.activeKekVersion,
          kek.encodedKekKeyring,
        );
      },
    },
    { provide: CREDENTIAL_STORE, useExisting: PrismaDatabaseCredentialStore },
    {
      provide: ACTIVE_PROVIDER_CREDENTIAL_RESOLVER,
      useClass: PrismaActiveProviderCredentialResolver,
    },
    {
      provide: CREDENTIAL_AUTHORIZATION_RESOLVER,
      useExisting: PrismaCredentialAuthorizationResolver,
    },
  ],
  exports: [
    // Share the configured key provider with signed monitoring webhook credentials.
    EnvelopeEncryptionService,
    RepositoryRevisionResolver,
    RepositoryChangeDetectorService,
    CommitArchiveStreamService,
    REPOSITORY_CONNECTION_REPOSITORY,
  ],
})
export class GitHubIntegrationModule {}
