import ts from "typescript";

/**
 * Business purpose: Distinguish standard SVG presentation literals from application contract values.
 * Business rules:
 * - Only the exact none literal in fill on SVG primitives or preserveAspectRatio on svg is exempt.
 * - Business properties, HTML attributes and custom components retain canonical-value enforcement.
 * Execution flow: 1. Inspect literal and owning JSX attribute. 2. Verify the SVG tag and attribute pair.
 * Failure cases:
 * - Any unrecognized syntax or attribute context returns false and remains subject to the contract policy.
 * Side effects:
 * - Pure AST inspection; no source changes or policy-baseline mutation.
 */
export function isSvgPresentationLiteral(node) {
  // A CSS/SVG keyword may equal a contract string without representing that business value.
  if (!ts.isStringLiteral(node) || node.text !== "none") return false;
  const attribute = node.parent;
  if (!attribute || !ts.isJsxAttribute(attribute) || attribute.initializer !== node) return false;
  const element = attribute.parent?.parent;
  if (!element || (!ts.isJsxOpeningElement(element) && !ts.isJsxSelfClosingElement(element))) return false;
  if (!ts.isIdentifier(element.tagName)) return false;
  const tag = element.tagName.text;
  const name = attribute.name.text;
  if (name === "preserveAspectRatio") return tag === "svg";
  return name === "fill" && ["svg", "path", "g", "circle", "line", "polyline", "polygon", "rect", "ellipse"].includes(tag);
}
