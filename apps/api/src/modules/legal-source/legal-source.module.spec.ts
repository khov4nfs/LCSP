import "reflect-metadata";
import { describe, expect, it } from "@jest/globals";

import { LegalRelationController } from "./presentation/http/legal-relation.controller.js";
import { LegalSourceModule } from "./legal-source.module.js";

describe("LegalSourceModule", () => {
  it("registers the legal relation controller and services", () => {
    // Why: A controller that is not in the module answers 404 even though its own unit test passes.
    // How: Read the Nest module metadata instead of constructing the controller by hand.
    // Invariant: The relation controller is routable and its service is provided.
    const controllers = Reflect.getMetadata(
      "controllers",
      LegalSourceModule,
    ) as unknown[];
    const providers = (
      Reflect.getMetadata("providers", LegalSourceModule) as Array<{
        name: string;
      }>
    ).map((provider) => provider.name);
    expect(controllers).toContain(LegalRelationController);
    expect(providers).toEqual(
      expect.arrayContaining([
        "LegalRelationService",
        "LegalRelationEffectsService",
      ]),
    );
  });
});
