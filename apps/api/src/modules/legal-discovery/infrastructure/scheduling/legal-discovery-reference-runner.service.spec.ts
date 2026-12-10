import { describe, expect, it, jest } from "@jest/globals";

import { LegalDiscoveryReferenceRunner } from "./legal-discovery-reference-runner.service.js";

const build = (enabled: boolean, surface: () => Promise<unknown>) => {
  const references = { surfaceReferencedCandidates: jest.fn(surface) };
  const config = { get: jest.fn(() => ({ enabled })) };
  return {
    runner: new LegalDiscoveryReferenceRunner(
      references as never,
      config as never,
    ),
    references,
  };
};

describe("LegalDiscoveryReferenceRunner", () => {
  it("runs one reference scan per tick", async () => {
    const { runner, references } = build(true, async () => ({}));

    await runner.tick();

    expect(references.surfaceReferencedCandidates).toHaveBeenCalledTimes(1);
  });

  it("never lets a failing scan escape, so the next interval can retry", async () => {
    const { runner } = build(true, async () => {
      throw new Error("db down");
    });

    await expect(runner.tick()).resolves.toBeUndefined();
  });

  it("starts no timer when discovery is disabled", () => {
    const { runner, references } = build(false, async () => ({}));

    runner.onModuleInit();
    runner.onModuleDestroy();

    expect(references.surfaceReferencedCandidates).not.toHaveBeenCalled();
  });
});
