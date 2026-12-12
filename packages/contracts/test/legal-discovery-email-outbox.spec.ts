import {
  LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES,
  legalDiscoveryEmailOutboxPayloadSchema,
} from "../src/legal-discovery/index.ts";
import { isCanonicalOutboxEventName } from "../src/outbox/index.ts";

describe("legal discovery email outbox contract", () => {
  const valid = {
    recipientUserId: "u1",
    source: "CONG_BAO",
    candidateIds: ["c1"],
    correlationId: "x",
  };

  it("names the event canonically", () => {
    expect(LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES.newCandidatesEmail).toBe(
      "event.legal-discovery.new-candidates-email.v1",
    );
    expect(
      isCanonicalOutboxEventName(
        LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES.newCandidatesEmail,
      ),
    ).toBe(true);
  });

  it("accepts a well-formed payload", () => {
    expect(legalDiscoveryEmailOutboxPayloadSchema.safeParse(valid).success).toBe(
      true,
    );
  });

  it.each([
    ["empty candidateIds", { ...valid, candidateIds: [] }],
    ["unknown source", { ...valid, source: "OTHER" }],
    ["missing recipientUserId", { ...valid, recipientUserId: undefined }],
  ])("rejects %s", (_name, payload) => {
    expect(
      legalDiscoveryEmailOutboxPayloadSchema.safeParse(payload).success,
    ).toBe(false);
  });
});
