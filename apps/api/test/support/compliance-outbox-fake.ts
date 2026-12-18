import { jest } from "@jest/globals";
import type { OutboxMessageInput } from "@lcsp/contracts/outbox";

import type { OutboxRepository } from "../../src/platform/outbox/outbox.repository.js";
import { MonitorEmailEnqueuerService } from "../../src/modules/compliance-monitoring/application/services/monitor-email-enqueuer.service.js";

/**
 * In-memory stand-in for `OutboxRepository.enqueue`: rows are keyed by idempotency key and a repeated key is a no-op,
 * exactly like the real upsert on the deterministic message id.
 */
// Use the public Jest mock type so shared fixture declarations are portable under pnpm.
export function fakeComplianceOutbox(): {
  outbox: OutboxRepository;
  rows: Map<string, OutboxMessageInput>;
  enqueue: jest.Mock<(input: OutboxMessageInput) => Promise<string>>;
  notifier: MonitorEmailEnqueuerService;
  keys: () => string[];
} {
  const rows = new Map<string, OutboxMessageInput>();
  const enqueue = jest.fn((input: OutboxMessageInput) => {
    const key = input.idempotencyKey ?? `row-${rows.size}`;
    if (!rows.has(key)) rows.set(key, input);
    return Promise.resolve(key);
  });
  const outbox = { enqueue } as unknown as OutboxRepository;
  return {
    outbox,
    rows,
    enqueue,
    notifier: new MonitorEmailEnqueuerService(outbox),
    keys: () => [...rows.keys()],
  };
}
