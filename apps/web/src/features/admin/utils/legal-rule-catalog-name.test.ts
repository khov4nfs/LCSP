import assert from "node:assert/strict";
import test from "node:test";
import { suggestCatalogVersionName } from "./legal-rule-catalog-name";

test("suggestCatalogVersionName starts at catalog 1", () => {
  assert.equal(suggestCatalogVersionName("Danh mục", []), "Danh mục 1");
  assert.equal(suggestCatalogVersionName("Danh mục", ["v1-catalog"]), "Danh mục 1");
});

test("suggestCatalogVersionName continues with the next number", () => {
  assert.equal(suggestCatalogVersionName("Danh mục", ["Danh mục 1"]), "Danh mục 2");
  assert.equal(
    suggestCatalogVersionName("Danh mục", ["Danh mục 1", "Danh mục 2"]),
    "Danh mục 3",
  );
});

test("suggestCatalogVersionName uses the supplied language prefix", () => {
  assert.equal(suggestCatalogVersionName("Catalog", ["Danh mục 1"]), "Catalog 1");
  assert.equal(suggestCatalogVersionName("Catalog", ["Catalog 1"]), "Catalog 2");
});

test("suggestCatalogVersionName reuses a number freed by a deleted catalog", () => {
  assert.equal(
    suggestCatalogVersionName("Danh mục", ["Danh mục 1", "Danh mục 3"]),
    "Danh mục 2",
  );
});
