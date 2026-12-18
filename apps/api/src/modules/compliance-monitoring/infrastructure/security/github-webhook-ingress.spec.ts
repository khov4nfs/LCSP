import { describe, expect, it, jest } from "@jest/globals";
import { createHmac } from "node:crypto";
import { GITHUB_WEBHOOK_DELIVERY_OUTCOMES } from "@lcsp/contracts/compliance-monitoring";

import { GithubWebhookIngress } from "./github-webhook-ingress.js";

const SECRET = "in-memory-test-secret";
const NOW = new Date("2026-12-18T10:00:00Z");
const MONITOR = {
  id: "monitor",
  ownerId: "owner",
  webhookSecretCiphertext: "{}",
};
const RAW = Buffer.from(
  '{ "repository": {"full_name":"org/repo"}, "ref":"refs/heads/main", "after":"ignored" }',
);
const signature =
  "sha256=" + createHmac("sha256", SECRET).update(RAW).digest("hex");

function fixture() {
  const record = jest
    .fn<(input: unknown) => Promise<{ count: number }>>()
    .mockResolvedValue({ count: 1 });
  const wake = jest
    .fn<(input: unknown) => Promise<{ count: number }>>()
    .mockResolvedValue({ count: 1 });
  const tx = {
    $queryRaw: () => Promise.resolve([{ id: MONITOR.id }]),
    complianceMonitor: { findUnique: () => Promise.resolve(MONITOR) },
    githubWebhookDelivery: { createMany: record, update: jest.fn() },
    complianceMonitorRepository: { updateMany: wake },
  };
  const prisma = {
    complianceMonitor: tx.complianceMonitor,
    $transaction: <T>(op: (client: typeof tx) => Promise<T>) => op(tx),
  };
  const limiter = { admit: jest.fn(() => true) };
  const ingress = new GithubWebhookIngress(
    prisma as never,
    { decryptSecret: () => Promise.resolve(SECRET) } as never,
    limiter as never,
    { enabled: true } as never,
  );
  const input = {
    monitorId: MONITOR.id,
    deliveryId: "3320e891-2b20-4ea2-8f97-ece7df1d09a6",
    event: "push",
    sourceIp: "127.0.0.1",
    correlationId: "correlation",
    rawBody: RAW,
    signature,
    now: NOW,
  };
  return { ingress, input, record, wake, limiter };
}

describe("GitHub monitoring webhook", () => {
  it("rejects an invalid signature before any write", async () => {
    const h = fixture();
    await expect(
      h.ingress.receive({ ...h.input, signature: undefined }),
    ).rejects.toMatchObject({ status: 401 });
    expect(h.record).not.toHaveBeenCalled();
    expect(h.wake).not.toHaveBeenCalled();
  });

  it("authenticates the original bytes and wakes only the tracked branch of that monitor", async () => {
    const h = fixture();
    await expect(h.ingress.receive(h.input)).resolves.toBe(
      GITHUB_WEBHOOK_DELIVERY_OUTCOMES.ACCEPTED,
    );
    expect(h.wake).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          monitorId: MONITOR.id,
          monitor: expect.objectContaining({ ownerId: MONITOR.ownerId }),
          branch: "main",
        }),
        data: { nextCheckAt: NOW },
      }),
    );
  });

  it("acknowledges a duplicate without waking the repository again", async () => {
    const h = fixture();
    h.record
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    await h.ingress.receive(h.input);
    await expect(h.ingress.receive(h.input)).resolves.toBe(
      GITHUB_WEBHOOK_DELIVERY_OUTCOMES.DUPLICATE,
    );
    expect(h.wake).toHaveBeenCalledTimes(1);
  });

  it("rate limits before recording deliveries", async () => {
    const h = fixture();
    h.limiter.admit.mockReturnValue(false);
    await expect(h.ingress.receive(h.input)).rejects.toMatchObject({
      status: 429,
    });
    expect(h.record).not.toHaveBeenCalled();
  });
});
