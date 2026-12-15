import { request } from "node:https";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  AI_PROTOCOLS,
  AI_PROVIDER_TYPES,
  type AiConfigurationWrite,
  type AiModelProbeResult,
} from "@lcsp/contracts/shared";
import { resolvePublicAiEndpoint } from "./ai-endpoint.js";
export type ModelProbeInput = {
  connection: AiConfigurationWrite["connections"][number] & { apiKey: string };
  model: string;
  correlationId: string;
};
const textPart = z.object({ text: z.string().optional() });
const responseSchema = z.object({
  content: z.array(textPart).optional(),
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable().optional() }),
      }),
    )
    .optional(),
  candidates: z
    .array(z.object({ content: z.object({ parts: z.array(textPart) }) }))
    .optional(),
});
/**
 * Business purpose: Prove that the exact saved model can generate a short response with its saved provider key.
 * Business rules: Admin diagnostics use one non-streaming request, a 16-token output limit, public HTTPS with pinned DNS and no redirects/retries; provider bodies and credentials never leave this boundary.
 * Execution flow: 1. Resolve the approved endpoint. 2. Build the native protocol request. 3. POST once. 4. Accept only a successful response containing generated text.
 * Failure cases: HTTP errors, timeout, malformed/empty output or a response above 64 KiB return a failed probe without raw provider details.
 * Side effects: One provider inference can incur provider charges; no customer wallet or pricing mutations.
 */
export async function probeAiModel(
  input: ModelProbeInput,
): Promise<AiModelProbeResult> {
  const started = performance.now();
  try {
    const { connection, model, correlationId } = input;
    const target = await resolvePublicAiEndpoint(connection.baseUrl);
    const path = target.url.pathname.replace(/\/$/, "");
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-correlation-id": correlationId,
    };
    const prompt = "Reply only OK.";
    let payload: unknown;
    if (connection.protocol === AI_PROTOCOLS.google) {
      target.url.pathname =
        (path.endsWith("/v1beta") ? path : path + "/v1beta") +
        "/models/" +
        encodeURIComponent(model.replace(/^models\//, "")) +
        ":generateContent";
      headers["x-goog-api-key"] = connection.apiKey;
      payload = {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: 16 },
      };
    } else {
      target.url.pathname =
        (path.endsWith("/v1") ? path : path + "/v1") +
        (connection.protocol === AI_PROTOCOLS.anthropic
          ? "/messages"
          : "/chat/completions");
      if (connection.protocol === AI_PROTOCOLS.anthropic) {
        headers["x-api-key"] = connection.apiKey;
        headers["anthropic-version"] = "2023-06-01";
      } else headers.authorization = `Bearer ${connection.apiKey}`;
      payload = {
        model,
        messages: [{ role: "user", content: prompt }],
        // DeepSeek enables thinking by default; this small connectivity-only probe disables it so 16 tokens can produce visible text.
        ...(connection.providerType === AI_PROVIDER_TYPES.deepSeek
          ? { thinking: { type: "disabled" } }
          : {}),
        max_tokens: 16,
        stream: false,
      };
    }
    return await new Promise<AiModelProbeResult>((resolve) => {
      let finished = false;
      const finish = (connected: boolean, status: number | null) => {
        if (finished) return;
        finished = true;
        clearTimeout(deadline);
        resolve({
          connected,
          status,
          latencyMs: Math.max(0, Math.round(performance.now() - started)),
        });
      };
      // Bound wall time and bytes as well as output tokens; never follow redirects with the saved key.
      const req = request(
        target.url,
        {
          method: "POST",
          headers,
          lookup: (_hostname, _options, callback) =>
            callback(null, [
              { address: target.address, family: target.family },
            ]),
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            finish(false, status);
            res.destroy();
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > 65536) {
              finish(false, status);
              res.destroy();
              return;
            }
            chunks.push(chunk);
          });
          res.on("error", () => finish(false, status));
          res.on("aborted", () => finish(false, status));
          res.on("end", () => {
            try {
              const parsed = responseSchema.safeParse(
                JSON.parse(Buffer.concat(chunks).toString("utf8")),
              );
              if (!parsed.success) {
                finish(false, status);
                return;
              }
              const data = parsed.data;
              const parts =
                connection.protocol === AI_PROTOCOLS.anthropic
                  ? data.content?.map((p) => p.text)
                  : connection.protocol === AI_PROTOCOLS.google
                    ? data.candidates?.flatMap((c) =>
                        c.content.parts.map((p) => p.text),
                      )
                    : data.choices?.map((c) => c.message.content);
              finish(parts?.some((text) => !!text?.trim()) ?? false, status);
            } catch {
              finish(false, status);
            }
          });
        },
      );
      req.on("error", () => finish(false, null));
      const deadline = setTimeout(() => {
        finish(false, null);
        req.destroy();
      }, 20000);
      req.end(JSON.stringify(payload));
    });
  } catch {
    return {
      connected: false,
      status: null,
      latencyMs: Math.max(0, Math.round(performance.now() - started)),
    };
  }
}
