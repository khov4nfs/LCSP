import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { isSvgPresentationLiteral } from "./lib/contract-literal-context.mjs";

function classify(source) {
  const file = ts.createSourceFile("fixture.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const result = [];
  function visit(node) {
    if (ts.isStringLiteral(node) && node.text === "none") result.push(isSvgPresentationLiteral(node));
    ts.forEachChild(node, visit);
  }
  visit(file);
  return result;
}
test("SVG fill and aspect ratio keywords are presentation values", () => {
  assert.deepEqual(classify('<svg preserveAspectRatio="none"><path fill="none" /></svg>'), [true, true]);
});
test("business contract strings are never exempted", () => {
  assert.deepEqual(classify('const value = { status: "none", fill: "none" };'), [false, false]);
});
test("custom components and HTML elements do not inherit the SVG exemption", () => {
  assert.deepEqual(classify('<><Card fill="none"/><div fill="none"/><Panel preserveAspectRatio="none"/></>'), [false, false, false]);
});
test("unrelated attributes on SVG elements remain checked", () => {
  assert.deepEqual(classify('<svg status="none"><path status="none"/></svg>'), [false, false]);
});
