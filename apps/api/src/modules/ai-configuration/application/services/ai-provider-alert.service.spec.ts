import type { AiProviderManagementService } from "./ai-provider-management.service.js";
import { describe, it, expect, jest } from "@jest/globals";
import { AI_PROVIDER_TYPES } from "@lcsp/contracts/shared";
import { AiProviderAlertService } from "./ai-provider-alert.service.js";
import { providerGeneration } from "./ai-provider-monitoring.service.js";
import { newProviderMonitoring } from "../../infrastructure/schemas/ai-provider-monitoring.schema.js";
import type { AiProviderMonitoringRepository } from "../../infrastructure/persistence/ai-provider-monitoring.repository.js";
import type { AiConfigurationService } from "../../ai-configuration.service.js";
import type { MailService } from "../../../../platform/mail/mail.service.js";
function setup() {
  const connection = {
    id: "conn",
    name: "TeamSocLo",
    providerType: AI_PROVIDER_TYPES.teamSoclo,
    baseUrl: "https://gpt.teamsoclo.site",
    apiKey: "unit-test-secret",
    enabled: true,
  };
  const generation = providerGeneration({ connection, correlationId: "corr" });
  const state = {
    ...newProviderMonitoring(),
    alerted: true,
    alertId: "alert",
    settings: {
      enabled: true,
      emailEnabled: true,
      thresholdPercent: 80,
      recipient: "admin@example.test",
    },
  };
  const row = {
    id: "alert",
    aggregateId: "conn",
    attempts: 0,
    nextAttemptAt: new Date(),
    payload: {
      connectionId: "conn",
      connectionName: "<script>unsafe</script>",
      generation,
      recipient: "admin@example.test",
      configurationVersion: 1,
      checkedAt: new Date().toISOString(),
      usedPercent: 80,
      remaining: "20",
      total: "100",
      expiresAt: null,
    },
  };
  const repository = {
    claimAlerts: jest.fn(() => Promise.resolve([row])),
    read: jest.fn(() => Promise.resolve(state)),
    finishAlert: jest.fn(
      (_row: unknown, _sent: boolean, _obsolete?: boolean) => {
        void _row;
        void _sent;
        void _obsolete;
        return Promise.resolve();
      },
    ),
  };
  const configuration = {
    refresh: jest.fn(() => Promise.resolve()),
    view: () => ({ connections: [connection] }),
    providerContext: jest.fn(() =>
      Promise.resolve({ connection, correlationId: "corr" }),
    ),
  };
  const mail = {
    send: jest.fn(() => Promise.resolve({ messageId: "test-only" })),
  };
  const management = {
    account: jest.fn((_id: string, _correlationId: string) => {
      void _id;
      void _correlationId;
      return Promise.resolve({
        checkedAt: "2026-12-06T12:00:00Z",
        expiresAt: null,
        quota: { usedPercent: 37.5, remaining: "625", total: "1000" },
      });
    }),
  };
  const service = new AiProviderAlertService(
    repository as unknown as AiProviderMonitoringRepository,
    configuration as unknown as AiConfigurationService,
    mail as unknown as MailService,
    management as unknown as AiProviderManagementService,
  );
  return {
    service,
    repository,
    configuration,
    mail,
    state,
    row,
    connection,
    management,
  };
}
describe("provider quota email delivery", () => {
  it("sends safe minimal content through the existing mail service outside repository claims", async () => {
    const t = setup();
    await t.service.deliver();
    expect(t.mail.send).toHaveBeenCalledTimes(1);
    const message = t.mail.send.mock.calls[0] as unknown as [
      { html: string; text: string },
    ];
    expect(message[0].html).not.toContain("<script>");
    expect(message[0].html).toContain("&lt;script&gt;");
    expect(message[0].text).not.toContain(t.connection.apiKey);
    expect(message[0].text).not.toContain(t.row.payload.generation);
    expect(t.repository.finishAlert).toHaveBeenCalledWith(t.row, true);
  });
  it("records SMTP failure for durable retry without claiming success", async () => {
    const t = setup();
    t.mail.send.mockImplementation(() =>
      Promise.reject(new Error("private smtp detail")),
    );
    await t.service.deliver();
    expect(t.repository.finishAlert).toHaveBeenCalledWith(t.row, false);
  });
  it.each([
    "disabled",
    "email-disabled",
    "recipient-changed",
    "superseded",
    "rearmed",
  ])("cancels obsolete policy: %s", async (mode) => {
    const t = setup();
    if (mode === "disabled") t.state.settings.enabled = false;
    if (mode === "email-disabled") t.state.settings.emailEnabled = false;
    if (mode === "recipient-changed")
      t.state.settings.recipient = "other@example.test";
    if (mode === "superseded") t.state.alertId = "new-alert";
    if (mode === "rearmed") t.state.alerted = false;
    await t.service.deliver();
    expect(t.mail.send).not.toHaveBeenCalled();
    expect(t.repository.finishAlert).toHaveBeenCalledWith(t.row, false, true);
  });
  it("does not send an old key's alert after rotation", async () => {
    const t = setup();
    t.connection.apiKey = "new-test-key";
    await t.service.deliver();
    expect(t.mail.send).not.toHaveBeenCalled();
    expect(t.repository.finishAlert).toHaveBeenCalledWith(t.row, false, true);
  });
  it("cancels malformed payloads without leaking content to SMTP", async () => {
    const t = setup();
    t.row.payload.recipient = "invalid";
    await t.service.deliver();
    expect(t.mail.send).not.toHaveBeenCalled();
    expect(t.repository.finishAlert).toHaveBeenCalledWith(t.row, false, true);
  });
});

describe("Admin live quota alerts", () => {
  it("sends live provider quota using the real alert format without changing the scheduled alert state", async () => {
    const t = setup();
    await expect(t.service.testEmail("conn", "corr")).resolves.toEqual({
      sent: true,
    });
    const message = t.mail.send.mock.calls[0] as unknown as [
      { to: string; subject: string; text: string },
    ];
    expect(message[0].to).toBe("minhpnq1807@gmail.com");
    expect(message[0].subject).toBe("LCSP provider quota alert");
    expect(message[0].text).toContain("37.5%");
    expect(message[0].text).toContain("625");
    expect(message[0].text).not.toContain("Simulated");
    expect(t.management.account).toHaveBeenCalledWith("conn", "corr");
    expect(t.configuration.providerContext).not.toHaveBeenCalled();
    expect(t.repository.claimAlerts).not.toHaveBeenCalled();
    expect(t.repository.finishAlert).not.toHaveBeenCalled();
  });
  it("rejects missing or disabled connections before sending", async () => {
    const t = setup();
    t.connection.enabled = false;
    await expect(t.service.testEmail("conn", "corr")).rejects.toThrow();
    expect(t.mail.send).not.toHaveBeenCalled();
  });
  it("reports SMTP failure without claiming sent", async () => {
    const t = setup();
    t.mail.send.mockImplementation(() =>
      Promise.reject(new Error("SMTP secret detail")),
    );
    await expect(t.service.testEmail("conn", "corr")).rejects.toMatchObject({
      response: { ok: false, problem: { status: 503 } },
    });
  });
});

it("does not send when current provider quota cannot be fetched", async () => {
  const t = setup();
  t.management.account.mockImplementation(() =>
    Promise.reject(new Error("provider unavailable")),
  );
  await expect(t.service.testEmail("conn", "corr")).rejects.toThrow();
  expect(t.mail.send).not.toHaveBeenCalled();
  expect(t.repository.finishAlert).not.toHaveBeenCalled();
});

// Operational alerts must carry the approved inline brand asset in either delivery path.
describe("branded quota email", () => {
  it("renders readable quota metrics with an inline LCSP logo", async () => {
    const { service, mail } = setup();
    await service.deliver();
    const message = (
      mail.send.mock.calls as unknown as Array<
        [import("../../../../platform/mail/mail.service.js").MailMessage]
      >
    )[0][0];
    expect(message.html).toContain('src="cid:lcsp-logo-lockup"');
    expect(message.html).toContain("Quota used");
    expect(message.html).toContain("80%");
    expect(message.html).not.toContain("<pre>");
    expect(message.attachments?.[0]).toMatchObject({
      cid: "lcsp-logo-lockup",
      contentType: "image/png",
    });
  });
});
