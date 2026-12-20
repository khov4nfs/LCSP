import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import { AI_PROVIDER_ERROR_CODES } from "@lcsp/contracts/shared";
const resolveEndpoint =
  jest.fn<() => Promise<{ url: URL; address: string; family: number }>>();
const outbound =
  jest.fn<
    (
      url: URL,
      options: RequestOptions,
      callback: (response: IncomingMessage) => void,
    ) => ClientRequest
  >();
jest.unstable_mockModule("../../ai-endpoint.js", () => ({
  resolvePublicAiEndpoint: resolveEndpoint,
}));
jest.unstable_mockModule("node:https", () => ({ request: outbound }));
const { AiProviderHttpClient } = await import("./ai-provider-http.client.js");
const input = {
  url: "https://provider.example/check",
  correlationId: "provider-management-test",
  body: { key: "private-fixture-key", page: 1 },
};
function fixture(
  status = 200,
  body: Buffer = Buffer.from('{"found":true}'),
  headers: Record<string, string> = { "content-type": "application/json" },
) {
  resolveEndpoint.mockReset().mockResolvedValue({
    url: new URL(input.url),
    address: "8.8.8.8",
    family: 4,
  });
  const req = Object.assign(new EventEmitter(), {
    destroy: jest.fn(),
    end: jest.fn(),
  });
  const response = Object.assign(new EventEmitter(), {
    statusCode: status,
    headers,
    destroy: jest.fn(),
  });
  outbound.mockReset().mockImplementation((_url, _options, callback) => {
    req.end.mockImplementation(() => {
      callback(response as unknown as IncomingMessage);
      queueMicrotask(() => {
        response.emit("data", body);
        response.emit("end");
      });
    });
    return req as unknown as ClientRequest;
  });
  return { client: new AiProviderHttpClient(), req, response };
}
afterEach(() => {
  jest.useRealTimers();
});
describe("bounded provider HTTP transport", () => {
  it("pins DNS, forwards correlation and returns JSON without mutating credentials", async () => {
    const { client, req } = fixture();
    expect(await client.requestJson(input)).toEqual({ found: true });
    expect(outbound).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "x-correlation-id": input.correlationId,
        }),
        lookup: expect.any(Function),
      }),
      expect.any(Function),
    );
    expect(req.end).toHaveBeenCalledWith(JSON.stringify(input.body));
  });
  it.each([301, 302, 401, 403, 429, 500])(
    "classifies HTTP %s without following redirects or exposing provider bodies",
    async (status) => {
      const { client } = fixture(status, Buffer.from(input.body.key), {
        "content-type": "application/json",
        "retry-after": "30",
        location: "https://evil.example",
      });
      const code =
        status === 401 || status === 403
          ? AI_PROVIDER_ERROR_CODES.authenticationFailed
          : status === 429
            ? AI_PROVIDER_ERROR_CODES.rateLimited
            : AI_PROVIDER_ERROR_CODES.unavailable;
      await expect(client.requestJson(input)).rejects.toMatchObject({
        code,
        message: code,
        retryAfterSeconds: status === 429 ? 30 : null,
      });
      expect(outbound).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    Buffer.from("<html>private-fixture-key</html>"),
    Buffer.alloc(524289),
  ])(
    "rejects malformed or oversized JSON without returning it",
    async (body) => {
      const { client } = fixture(200, body);
      await expect(client.requestJson(input)).rejects.toMatchObject({
        code: AI_PROVIDER_ERROR_CODES.invalidResponse,
      });
    },
  );
  it("rejects HTML content even if its body is valid JSON", async () => {
    const { client } = fixture(200, Buffer.from("{}"), {
      "content-type": "text/html",
    });
    await expect(client.requestJson(input)).rejects.toMatchObject({
      code: AI_PROVIDER_ERROR_CODES.invalidResponse,
    });
  });
  it("does not dispatch after the overall DNS deadline has expired", async () => {
    jest.useFakeTimers();
    const { client } = fixture();
    let resolveDns!: (value: {
      url: URL;
      address: string;
      family: number;
    }) => void;
    resolveEndpoint.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDns = resolve;
        }),
    );
    const rejected = expect(client.requestJson(input)).rejects.toMatchObject({
      code: AI_PROVIDER_ERROR_CODES.timeout,
    });
    await jest.advanceTimersByTimeAsync(10001);
    await rejected;
    resolveDns({ url: new URL(input.url), address: "8.8.8.8", family: 4 });
    await Promise.resolve();
    expect(outbound).not.toHaveBeenCalled();
  });
  it("times out and destroys an open request that never completes", async () => {
    jest.useFakeTimers();
    const { client, req } = fixture();
    outbound.mockImplementation(() => req as unknown as ClientRequest);
    const rejected = expect(client.requestJson(input)).rejects.toMatchObject({
      code: AI_PROVIDER_ERROR_CODES.timeout,
    });
    await jest.advanceTimersByTimeAsync(10001);
    await rejected;
    expect(req.destroy).toHaveBeenCalled();
  });
  it("does not propagate DNS exception text or send credentials to a rejected endpoint", async () => {
    const { client } = fixture();
    resolveEndpoint.mockRejectedValue(new Error(input.body.key));
    await expect(client.requestJson(input)).rejects.toMatchObject({
      message: AI_PROVIDER_ERROR_CODES.invalidConnection,
    });
    expect(outbound).not.toHaveBeenCalled();
  });
  it("handles synchronous TLSSocket connect errors (e.g. IPv6 EHOSTUNREACH) without crashing the process", async () => {
    const { client, req } = fixture();
    const rawSocket = new EventEmitter();
    outbound.mockReset().mockImplementation((_url, options) => {
      // Simulate Node 24 calling custom lookup synchronously during https.request()
      // and immediately emitting EHOSTUNREACH on the socket before request() returns.
      const lookupFn = options.lookup as unknown as (
        host: string,
        opts: unknown,
        cb: (err: Error | null, addrs: unknown) => void,
      ) => void;
      lookupFn("provider.example", { all: true }, () => {
        req.emit("socket", rawSocket);
        rawSocket.emit("error", Object.assign(new Error("connect EHOSTUNREACH"), { code: "EHOSTUNREACH" }));
      });
      return req as unknown as ClientRequest;
    });
    await expect(client.requestJson(input)).rejects.toMatchObject({
      code: AI_PROVIDER_ERROR_CODES.unavailable,
    });
  });
});
