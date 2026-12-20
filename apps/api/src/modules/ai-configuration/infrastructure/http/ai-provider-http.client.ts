import { Injectable } from "@nestjs/common";
import { request } from "node:https";
import { AI_PROVIDER_ERROR_CODES } from "@lcsp/contracts/shared";
import { resolvePublicAiEndpoint } from "../../ai-endpoint.js";
import { AiProviderAdapterError } from "../../application/ports/ai-provider-adapter.error.js";

@Injectable()
export class AiProviderHttpClient {
  /**
   * Business purpose: Read provider management JSON without inference, redirects or credential leakage.
   * Business rules:
   * - Only public HTTPS destinations are eligible; pin validated DNS and cap time and bytes. Do not retry automatically.
   * Execution flow: 1. Start the overall deadline. 2. Resolve a public address. 3. Make a pinned HTTPS request. 4. Validate HTTP/JSON and return data.
   * Failure cases:
   * - Timeout, authentication, rate limits and malformed responses produce bounded classifications without upstream bodies or exception chains.
   * Side effects:
   * - One outbound management request with credentials in memory; no logging, persistence, model invocation or wallet changes.
   */
  requestJson(input: {
    url: string;
    correlationId: string;
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
  }): Promise<unknown> {
    // The deadline includes DNS and response streaming; a late DNS completion cannot dispatch after timeout.
    return new Promise((resolve, reject) => {
      let finished = false;
      let stop: (() => void) | undefined;
      const fail = (error: AiProviderAdapterError) => {
        if (finished) return;
        finished = true;
        clearTimeout(deadline);
        stop?.();
        reject(error);
      };
      const deadline = setTimeout(
        () => fail(new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.timeout)),
        10_000,
      );
      void resolvePublicAiEndpoint(input.url)
        .then((target) => {
          if (finished) return;
          const req = request(
            target.url,
            {
              method: input.body === undefined ? "GET" : "POST",
              headers: {
                accept: "application/json",
                "content-type": "application/json",
                "x-correlation-id": input.correlationId,
                ...input.headers,
              },
              // Defer the pinned DNS lookup callback to the next tick so req.on("error")
              // and req.on("socket") are guaranteed to be attached before Node initiates
              // TLSSocket.connect(); prevents synchronous EHOSTUNREACH crashes on Node 24.
              lookup: (_host, _options, callback) =>
                process.nextTick(() =>
                  callback(null, [
                    { address: target.address, family: target.family },
                  ]),
                ),
            },
            (res) => {
              stop = () => {
                res.destroy();
                req.destroy();
              };
              const status = res.statusCode ?? 0;
              if (status < 200 || status >= 300) {
                const retry = Number(res.headers["retry-after"]);
                const code =
                  status === 401 || status === 403
                    ? AI_PROVIDER_ERROR_CODES.authenticationFailed
                    : status === 429
                      ? AI_PROVIDER_ERROR_CODES.rateLimited
                      : AI_PROVIDER_ERROR_CODES.unavailable;
                fail(
                  new AiProviderAdapterError(
                    code,
                    status === 429 && Number.isSafeInteger(retry) && retry > 0
                      ? Math.min(retry, 3600)
                      : null,
                  ),
                );
                return;
              }
              if (
                !res.headers["content-type"]
                  ?.toLowerCase()
                  .includes("application/json")
              ) {
                fail(
                  new AiProviderAdapterError(
                    AI_PROVIDER_ERROR_CODES.invalidResponse,
                  ),
                );
                return;
              }
              const chunks: Buffer[] = [];
              let size = 0;
              res.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > 524288)
                  fail(
                    new AiProviderAdapterError(
                      AI_PROVIDER_ERROR_CODES.invalidResponse,
                    ),
                  );
                else if (!finished) chunks.push(chunk);
              });
              res.on("error", () =>
                fail(
                  new AiProviderAdapterError(
                    AI_PROVIDER_ERROR_CODES.unavailable,
                  ),
                ),
              );
              res.on("aborted", () =>
                fail(
                  new AiProviderAdapterError(
                    AI_PROVIDER_ERROR_CODES.unavailable,
                  ),
                ),
              );
              res.on("end", () => {
                if (finished) return;
                try {
                  const result: unknown = JSON.parse(
                    Buffer.concat(chunks).toString("utf8"),
                  );
                  finished = true;
                  clearTimeout(deadline);
                  resolve(result);
                } catch {
                  fail(
                    new AiProviderAdapterError(
                      AI_PROVIDER_ERROR_CODES.invalidResponse,
                    ),
                  );
                }
              });
            },
          );
          stop = () => req.destroy();
          // Attach an explicit socket-level error listener so raw TLSSocket connect
          // failures (e.g. IPv6 EHOSTUNREACH) are classified as unavailable instead of
          // emitting an unhandled 'error' event that terminates the NestJS process.
          req.on("socket", (socket) => {
            socket.on("error", () =>
              fail(
                new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.unavailable),
              ),
            );
          });
          req.on("error", () =>
            fail(
              new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.unavailable),
            ),
          );
          req.end(
            input.body === undefined ? undefined : JSON.stringify(input.body),
          );
        })
        .catch(() =>
          fail(
            new AiProviderAdapterError(
              AI_PROVIDER_ERROR_CODES.invalidConnection,
            ),
          ),
        );
    });
  }
}
