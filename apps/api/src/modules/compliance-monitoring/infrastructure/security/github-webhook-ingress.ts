import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import { CREDENTIAL_PROVIDERS } from "@lcsp/contracts/github-integration";
import type { CredentialStorageContext } from "../../../github-integration/application/ports/security/credential-store.port.js";
import {
  COMPLIANCE_MONITORING_ERROR_CODES,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
  GITHUB_WEBHOOK_DELIVERY_OUTCOMES,
  type GithubWebhookDeliveryOutcome,
} from "@lcsp/contracts/compliance-monitoring";

import {
  toPrismaComplianceMonitorRepositoryState,
  toPrismaGithubWebhookDeliveryOutcome,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  EnvelopeEncryptionService,
  type EncryptedSecretEnvelope,
} from "../../../github-integration/infrastructure/security/envelope-encryption.service.js";
import { monitoringProblem } from "../../application/shared/monitor-problems.js";
import { lockMonitor } from "../../application/shared/monitor-transitions.js";
import {
  COMPLIANCE_MONITORING_OPTIONS,
  type ComplianceMonitoringOptions,
} from "../../config/compliance-monitoring.config.js";
import { WebhookRateLimiter } from "./webhook-rate-limiter.js";

const deliveryIdSchema = z.uuid();
const hintPayloadSchema = z.object({
  repository: z.object({ full_name: z.string().min(1) }),
  action: z.string().optional(),
  ref: z.string().optional(),
  ref_type: z.string().optional(),
  pull_request: z
    .object({ merged: z.boolean(), base: z.object({ ref: z.string() }) })
    .optional(),
});

/**
 * Business purpose: Resolve the branch that an authenticated GitHub event asks the poller to check.
 * Business rules:
 * - Branch events match exact refs. Repository-wide events can wake all tracked branches for that repository.
 * Execution flow:
 * 1. Recognise the subscribed event and action.
 * 2. Return a branch, undefined for all branches, or null for an ignored event.
 * Failure cases:
 * - Unsupported events and incomplete refs are ignored.
 * Side effects:
 * - Pure. Commit and other execution inputs never leave the payload parser.
 */
function branchToWake(
  event: string,
  body: z.infer<typeof hintPayloadSchema>,
): string | undefined | null {
  switch (event) {
    case "push":
      return body.ref?.startsWith("refs/heads/")
        ? body.ref.slice("refs/heads/".length) || null
        : null;
    case "pull_request":
      return body.action === "closed" && body.pull_request?.merged
        ? body.pull_request.base.ref || null
        : null;
    case "delete":
      return body.ref_type === "branch" ? body.ref || null : null;
    case "repository":
      return body.action === "deleted" || body.action === "privatized"
        ? undefined
        : null;
    case "release":
      return body.action === "published" ? undefined : null;
    default:
      return null;
  }
}

/**
 * Business purpose: Bind the signing secret to the monitor that owns it.
 * Business rules:
 * - Monitor and owner are included in authenticated encryption metadata.
 * Execution flow:
 * 1. Derive the dedicated webhook credential identity.
 * Failure cases:
 * - An envelope copied from another monitor cannot authenticate.
 * Side effects:
 * - Builds metadata in memory.
 */
function webhookContext(
  monitorId: string,
  ownerId: string,
): CredentialStorageContext {
  return {
    provider: CREDENTIAL_PROVIDERS.github,
    providerCredentialId: `compliance-webhook:${monitorId}`,
    ownerUserId: ownerId,
    credentialVersion: 1,
    envelopeVersion: 1,
  };
}

interface GithubWebhookInput {
  monitorId: string;
  signature?: string;
  event: string;
  deliveryId: string;
  sourceIp: string;
  correlationId: string;
  rawBody: Buffer;
  now: Date;
}

@Injectable()
export class GithubWebhookIngress {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EnvelopeEncryptionService,
    private readonly limiter: WebhookRateLimiter,
    @Inject(COMPLIANCE_MONITORING_OPTIONS)
    private readonly options: ComplianceMonitoringOptions,
  ) {}

  /**
   * Business purpose: Enable or rotate signed GitHub webhook delivery for the customer's monitor.
   * Business rules:
   * - Only the authenticated owner may configure the secret. Plaintext is returned once per rotation.
   * Execution flow:
   * 1. Look up the monitor in the owner's scope and generate a fresh secret.
   * 2. Encrypt the secret using the provider envelope and persist only ciphertext.
   * Failure cases:
   * - Missing or foreign monitor returns 404. Encryption errors leave the previous secret in service.
   * Side effects:
   * - Replaces the encrypted secret, invalidating signatures made with the old secret.
   */
  async rotateSecret(input: {
    monitorId: string;
    ownerId: string;
    correlationId: string;
  }): Promise<{ secret: string }> {
    const where = { id: input.monitorId, ownerId: input.ownerId };
    const monitor = await this.prisma.complianceMonitor.findUnique({
      where: { id_ownerId: where },
      select: { id: true },
    });
    if (!monitor)
      throw monitoringProblem(
        COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND,
        input.correlationId,
      );

    const secret = randomBytes(32).toString("hex");
    const envelope = await this.encryption.encryptSecret(
      secret,
      webhookContext(input.monitorId, input.ownerId),
    );
    const updated = await this.prisma.complianceMonitor.updateMany({
      where,
      data: { webhookSecretCiphertext: JSON.stringify(envelope) },
    });
    if (updated.count !== 1)
      throw monitoringProblem(
        COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND,
        input.correlationId,
      );
    return { secret };
  }

  /**
   * Business purpose: Let GitHub request an earlier branch observation without authorising any reassessment.
   * Business rules:
   * - The per-monitor secret authenticates the original body bytes. A recognised delivery is applied at most once.
   * - The signed event can wake only an active repository of its own monitor. Repository pins come from polling.
   * Execution flow:
   * 1. Rate limit and verify the HMAC before decoding the payload.
   * 2. Resolve the repository and optional branch, then recheck the secret under the monitor lock.
   * 3. Record the delivery and move matching repository checks forward in the same transaction.
   * Failure cases:
   * - Invalid signatures return 401, rate excess returns 429, and invalid payloads return 422.
   * - Duplicate deliveries return the duplicate outcome. Database errors roll back both the receipt and wake.
   * Side effects:
   * - Records an authenticated delivery and may move nextCheckAt. No assessment, outbox row or plan is created.
   */
  async receive(
    input: GithubWebhookInput,
  ): Promise<GithubWebhookDeliveryOutcome> {
    const ignored = GITHUB_WEBHOOK_DELIVERY_OUTCOMES.IGNORED;
    if (!this.options.enabled) return ignored;
    if (
      !this.limiter.admit(input.monitorId, input.sourceIp, input.now.getTime())
    ) {
      throw monitoringProblem(
        COMPLIANCE_MONITORING_ERROR_CODES.RATE_LIMITED,
        input.correlationId,
      );
    }
    const invalidSignature = monitoringProblem(
      COMPLIANCE_MONITORING_ERROR_CODES.WEBHOOK_SIGNATURE_INVALID,
      input.correlationId,
    );
    const signature = input.signature?.match(/^sha256=([0-9a-f]{64})$/i)?.[1];
    if (!signature) throw invalidSignature;

    const monitor = await this.prisma.complianceMonitor.findUnique({
      where: { id: input.monitorId },
      select: { id: true, ownerId: true, webhookSecretCiphertext: true },
    });
    if (!monitor?.webhookSecretCiphertext) throw invalidSignature;
    const envelope = JSON.parse(
      monitor.webhookSecretCiphertext,
    ) as EncryptedSecretEnvelope;
    const secret = await this.encryption.decryptSecret(
      envelope,
      webhookContext(monitor.id, monitor.ownerId),
    );
    const expected = createHmac("sha256", secret)
      .update(input.rawBody)
      .digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex")))
      throw invalidSignature;

    const deliveryId = deliveryIdSchema.safeParse(input.deliveryId);
    const invalidBody = monitoringProblem(
      COMPLIANCE_MONITORING_ERROR_CODES.REQUEST_INVALID,
      input.correlationId,
    );
    if (!deliveryId.success) throw invalidBody;
    let raw: unknown;
    try {
      raw = JSON.parse(input.rawBody.toString("utf8"));
    } catch {
      throw invalidBody;
    }
    const body = hintPayloadSchema.safeParse(raw);
    if (!body.success) return ignored;
    const branch = branchToWake(input.event, body.data);
    if (branch === null) return ignored;

    return this.prisma.$transaction(async (tx) => {
      const { ownerId, id: monitorId } = monitor;
      if (!(await lockMonitor(tx, { monitorId, ownerId })))
        throw invalidSignature;
      const current = await tx.complianceMonitor.findUnique({
        where: { id_ownerId: { id: monitorId, ownerId } },
        select: { webhookSecretCiphertext: true },
      });
      // A credential rotation between verification and the transaction invalidates this delivery.
      if (current?.webhookSecretCiphertext !== monitor.webhookSecretCiphertext)
        throw invalidSignature;

      const id = deliveryId.data.toLowerCase();
      const recorded = await tx.githubWebhookDelivery.createMany({
        data: [
          {
            deliveryId: id,
            event: input.event,
            receivedAt: input.now,
            outcome: toPrismaGithubWebhookDeliveryOutcome(ignored),
          },
        ],
        skipDuplicates: true,
      });
      if (recorded.count === 0)
        return GITHUB_WEBHOOK_DELIVERY_OUTCOMES.DUPLICATE;

      const woken = await tx.complianceMonitorRepository.updateMany({
        where: {
          monitorId,
          monitor: {
            ownerId,
            enabled: true,
            monitorGitChanges: true,
            pausedReason: null,
          },
          repositoryFullName: {
            equals: body.data.repository.full_name,
            mode: "insensitive",
          },
          branch,
          state: toPrismaComplianceMonitorRepositoryState(
            COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
          ),
          nextCheckAt: { gt: input.now },
        },
        data: { nextCheckAt: input.now },
      });
      if (woken.count === 0) return ignored;
      const accepted = GITHUB_WEBHOOK_DELIVERY_OUTCOMES.ACCEPTED;
      await tx.githubWebhookDelivery.update({
        where: { deliveryId: id },
        data: { outcome: toPrismaGithubWebhookDeliveryOutcome(accepted) },
      });
      return accepted;
    });
  }
}
