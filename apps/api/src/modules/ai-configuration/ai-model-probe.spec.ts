import { EventEmitter } from "node:events";
import { describe, it, expect, jest } from "@jest/globals";
import { AI_PROTOCOLS, AI_PROVIDER_TYPES } from "@lcsp/contracts/shared";
let responseBody: unknown = { content: [{ type: "text", text: "OK" }] };
let responseStatus = 200;
let stalled = false;
let sent:
  { url: URL; options: Record<string, unknown>; body: string } | undefined;
jest.unstable_mockModule("./ai-endpoint.js", () => ({
  resolvePublicAiEndpoint: () =>
    Promise.resolve({
      url: new URL("https://provider.example"),
      address: "8.8.8.8",
      family: 4,
    }),
}));
jest.unstable_mockModule("node:https", () => ({
  request: (
    url: URL,
    options: Record<string, unknown>,
    callback: (
      res: EventEmitter & { statusCode: number; destroy: () => void },
    ) => void,
  ) => {
    const req = new EventEmitter() as EventEmitter & {
      setTimeout: () => void;
      destroy: () => void;
      end: (body: string) => void;
    };
    req.setTimeout = () => {};
    req.destroy = () => {};
    req.end = (body) => {
      sent = { url, options, body };
      if (stalled) return;
      const res = Object.assign(new EventEmitter(), {
        statusCode: responseStatus,
        destroy: () => {},
      });
      callback(res);
      queueMicrotask(() => {
        res.emit("data", Buffer.from(JSON.stringify(responseBody)));
        res.emit("end");
      });
    };
    return req;
  },
}));
const { probeAiModel } = await import("./ai-model-probe.js");
const input = {
  connection: {
    id: "primary",
    name: "Provider",
    protocol: AI_PROTOCOLS.anthropic,
    baseUrl: "https://provider.example",
    enabled: true,
    apiKey: "secret-not-for-browser",
  },
  model: "exact-model",
  correlationId: "probe-correlation",
};
describe("Saved model inference probe", () => {
  it("POSTs real Anthropic inference for the exact saved model and only reports usable output", async () => {
    responseBody = { content: [{ type: "text", text: "OK" }] };
    responseStatus = 200;
    expect((await probeAiModel(input)).connected).toBe(true);
    expect(sent?.url.pathname).toBe("/v1/messages");
    expect(sent?.options.method).toBe("POST");
    expect(JSON.parse(sent!.body)).toMatchObject({
      model: "exact-model",
      max_tokens: 16,
      stream: false,
    });
    expect(
      (sent?.options.headers as Record<string, string>)["x-correlation-id"],
    ).toBe("probe-correlation");
  });
  // The connection probe must request visible text, rather than consume its tiny budget in default thinking.
  it("disables DeepSeek thinking for the small connectivity probe", async () => {
    responseBody = { content: [{ type: "text", text: "OK" }] };
    responseStatus = 200;
    expect(
      (
        await probeAiModel({
          ...input,
          connection: {
            ...input.connection,
            providerType: AI_PROVIDER_TYPES.deepSeek,
          },
        })
      ).connected,
    ).toBe(true);
    expect(JSON.parse(sent!.body)).toMatchObject({
      thinking: { type: "disabled" },
      max_tokens: 16,
    });
  });
  it("uses native OpenAI and Google inference endpoints", async () => {
    responseBody = { choices: [{ message: { content: "OK" } }] };
    expect(
      (
        await probeAiModel({
          ...input,
          connection: { ...input.connection, protocol: AI_PROTOCOLS.openai },
        })
      ).connected,
    ).toBe(true);
    expect(sent?.url.pathname).toBe("/v1/chat/completions");
    responseBody = { candidates: [{ content: { parts: [{ text: "OK" }] } }] };
    expect(
      (
        await probeAiModel({
          ...input,
          connection: { ...input.connection, protocol: AI_PROTOCOLS.google },
        })
      ).connected,
    ).toBe(true);
    expect(sent?.url.pathname).toBe(
      "/v1beta/models/exact-model:generateContent",
    );
  });
  it("does not accept an empty HTTP 200 or leak provider error bodies", async () => {
    responseBody = { data: [{ id: "exact-model" }] };
    responseStatus = 200;
    expect((await probeAiModel(input)).connected).toBe(false);
    responseBody = { error: { message: "secret-not-for-browser" } };
    responseStatus = 401;
    const result = await probeAiModel(input);
    expect(result.connected).toBe(false);
    expect(result.status).toBe(401);
    expect(JSON.stringify(result)).not.toContain("secret-not-for-browser");
  });
  it("bounds provider response size rather than retaining arbitrary output", async () => {
    responseStatus = 200;
    responseBody = { content: [{ text: "x".repeat(70000) }] };
    expect((await probeAiModel(input)).connected).toBe(false);
  });
  it("finishes a stalled call after its deadline without retry", async () => {
    jest.useFakeTimers();
    stalled = true;
    try {
      const pending = probeAiModel(input);
      await jest.advanceTimersByTimeAsync(20000);
      expect(await pending).toMatchObject({ connected: false, status: null });
    } finally {
      stalled = false;
      jest.useRealTimers();
    }
  });
});
