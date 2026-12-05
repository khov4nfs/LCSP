import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { CoverageDonut } from "../src/components/molecules/coverage-donut.tsx";

test("separated donut slices use the same subtle corners for large and small categories", () => {
  const html = renderToStaticMarkup(createElement(CoverageDonut, {
    total: 100,
    segments: [
      { key: "large", label: "Large", count: 95, color: "teal" },
      { key: "small", label: "Small", count: 5, color: "blue" },
    ],
    segmentGap: 5,
    size: 216,
    strokeWidth: 24,
    centerValue: 100,
    centerLabel: "Total",
  }));
  const document = new JSDOM(html).window.document;
  const slices = document.querySelectorAll('path[data-corner-radius="2"]');
  assert.equal(slices.length, 2, "Both sizes must use 2px corners instead of mixed round/butt caps");
  for (const slice of slices) {
    assert.equal((slice.getAttribute("d")!.match(/Q/g) ?? []).length, 4);
  }
  assert.doesNotMatch(html, /stroke-linecap="round"|NaN|Infinity/);
});
