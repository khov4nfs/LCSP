import { describe, expect, it, jest } from "@jest/globals";
import type { StreamableFile } from "@nestjs/common";

import { LegalLibraryController } from "./legal-library.controller.js";

type AsyncFn = (...args: unknown[]) => Promise<unknown>;

function serve(mediaType: string) {
  const documents = {
    readOriginal: jest.fn<AsyncFn>().mockResolvedValue({
      bytes: Buffer.from("<p>x</p>"),
      mediaType,
      fileName: "luat.html",
      sha256: "a".repeat(64),
    }),
  };
  const headers = new Map<string, string>();
  const response = {
    setHeader: (name: string, value: string) => headers.set(name, value),
  };
  const controller = new LegalLibraryController(
    {} as never,
    documents as never,
  );
  return {
    headers,
    run: () =>
      controller.original(
        "11111111-1111-4111-8111-111111111111",
        { correlationId: "corr-1" } as never,
        response as never,
      ) as Promise<StreamableFile>,
  };
}

describe("LegalLibraryController original", () => {
  it("sandboxes an HTML original so nothing in it can run in the application's origin", async () => {
    const { headers, run } = serve("text/html");
    await run();
    expect(headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("leaves other originals without a sandbox header", async () => {
    const { headers, run } = serve("application/pdf");
    await run();
    expect(headers.has("Content-Security-Policy")).toBe(false);
  });
});
