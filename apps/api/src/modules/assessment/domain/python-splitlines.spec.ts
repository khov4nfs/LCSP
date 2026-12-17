import { pythonSplitlines } from "./python-splitlines.js";

describe("pythonSplitlines (mirrors Python str.splitlines)", () => {
  it.each([
    ["CRLF is one separator", "a\r\nb", ["a", "b"]],
    ["lone CR separates", "a\rb", ["a", "b"]],
    ["lone LF separates", "a\nb", ["a", "b"]],
    ["vertical tab separates", "a\u000bb", ["a", "b"]],
    ["form feed separates", "a\u000cb", ["a", "b"]],
    ["file separator 0x1c separates", "a\u001cb", ["a", "b"]],
    ["group separator 0x1d separates", "a\u001db", ["a", "b"]],
    ["record separator 0x1e separates", "a\u001eb", ["a", "b"]],
    ["next line 0x85 separates", "a\u0085b", ["a", "b"]],
    ["line separator U+2028 separates", "a\u2028b", ["a", "b"]],
    ["paragraph separator U+2029 separates", "a\u2029b", ["a", "b"]],
    ["trailing newline adds no empty line", "a\nb\n", ["a", "b"]],
    ["trailing CRLF adds no empty line", "a\r\n", ["a"]],
    ["empty string has no lines", "", []],
    ["a single newline is one empty line", "\n", [""]],
    ["blank line in the middle is kept", "a\n\nb", ["a", "", "b"]],
    ["LF then CR are two separators", "a\n\rb", ["a", "", "b"]],
    ["two trailing newlines keep one empty line", "a\n\n", ["a", ""]],
    ["no separator is one line", "abc", ["abc"]],
    ["ordinary space and tab do not split", "a b\tc", ["a b\tc"]],
  ])("%s", (_name, input, expected) => {
    expect(pythonSplitlines(input)).toEqual(expected);
  });
});
