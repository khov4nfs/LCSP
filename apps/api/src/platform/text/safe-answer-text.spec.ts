import { describe, expect, it } from "@jest/globals";
import { normalizeAnswerText, revealHiddenText } from "./safe-answer-text.js";
import { reportInline } from "../../modules/assessment/infrastructure/report/assessment-report-pdf-html-common.js";

describe("human answer text", () => {
  // These are display and preservation fixtures, using ordinary text only.
  it("preserves Vietnamese, punctuation, line breaks and encoded data", () => {
    expect(normalizeAnswerText("Tiếng Việt\r\n(a < b) SGVsbG8=")).toBe(
      "Tiếng Việt\n(a < b) SGVsbG8=",
    );
  });
  it("reveals invisible controls and preserves legitimate script joiners", () => {
    expect(revealHiddenText("A\u202eB\u200bC\0\u200d")).toBe(
      "A[U+202E]B[U+200B]C[U+0000]\u200d",
    );
  });
  it("escapes markup and makes report direction controls visible", () => {
    expect(reportInline("<span>Việt\u202e</span>")).toBe(
      "&lt;span&gt;Việt[U+202E]&lt;/span&gt;",
    );
  });
});
