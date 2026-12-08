import assert from "node:assert/strict";
import test from "node:test";

import { formatAssessmentDisplayName } from "../src/lib/format-assessment-name";

test("formatAssessmentDisplayName strips GitHub repository URL to owner/repo", () => {
  assert.equal(
    formatAssessmentDisplayName("https://github.com/khov4nfs/LCSP"),
    "khov4nfs/LCSP",
  );
  assert.equal(
    formatAssessmentDisplayName("  https://github.com/khov4nfs/LCSP.git  "),
    "khov4nfs/LCSP",
  );
});

test("formatAssessmentDisplayName strips GitLab and Bitbucket URLs to full name", () => {
  assert.equal(
    formatAssessmentDisplayName("https://gitlab.com/acme/platform/core"),
    "acme/platform/core",
  );
  assert.equal(
    formatAssessmentDisplayName("https://bitbucket.org/acme/service"),
    "acme/service",
  );
});

test("formatAssessmentDisplayName preserves non-URL assessment names", () => {
  assert.equal(
    formatAssessmentDisplayName("khov4nfs/LCSP"),
    "khov4nfs/LCSP",
  );
  assert.equal(
    formatAssessmentDisplayName("Payment Gateway Audit"),
    "Payment Gateway Audit",
  );
  assert.equal(formatAssessmentDisplayName("   "), "");
});
