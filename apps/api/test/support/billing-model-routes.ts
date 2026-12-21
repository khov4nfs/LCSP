import { fileURLToPath } from "node:url";

// Nest and the Python subprocess resolve relative paths from different directories.
// Pin only these billing suites to the model priced by their fixtures.
process.env.LCSP_MODEL_ROUTES_FILE = fileURLToPath(
  new URL("../fixtures/billing-model-routes.yaml", import.meta.url),
);
