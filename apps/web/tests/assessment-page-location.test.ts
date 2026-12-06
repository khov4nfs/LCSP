import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ASSESSMENT_PAGE_VIEWS } from "../src/features/assessment-runtime/config/assessment-page-views.ts";
import { ASSESSMENT_WORKSPACE_TABS } from "../src/features/assessment-runtime/components/organisms/assessment-workspace-layout.tsx";
import {
  assessmentLocationQuery,
  parseAssessmentLocation,
} from "../src/features/assessment-runtime/utils/assessment-page-location.ts";

const q = (value: string) => new URLSearchParams(value);

describe("assessment page location (URL keeps the customer's place)", () => {
  it("defaults to the Overview workspace, and to Information requests for a request deep link", () => {
    const plain = parseAssessmentLocation(q(""), false);
    assert.equal(plain.tab, ASSESSMENT_WORKSPACE_TABS.overview);
    assert.equal(plain.view, ASSESSMENT_PAGE_VIEWS.WORKSPACE);
    assert.equal(plain.explicit, false);
    assert.equal(
      parseAssessmentLocation(q("requestId=r1"), true).tab,
      ASSESSMENT_WORKSPACE_TABS.requests,
    );
  });

  it("restores a named tab or standalone page and marks it explicit", () => {
    assert.equal(
      parseAssessmentLocation(q("tab=progress"), false).tab,
      ASSESSMENT_WORKSPACE_TABS.progress,
    );
    assert.equal(
      parseAssessmentLocation(q("tab=report"), false).tab,
      ASSESSMENT_WORKSPACE_TABS.report,
    );
    assert.equal(
      assessmentLocationQuery(q("tab=overview&view=select"), {
        tab: ASSESSMENT_WORKSPACE_TABS.select,
      }),
      "tab=select",
    );
    const tab = parseAssessmentLocation(q("tab=findings"), false);
    assert.equal(tab.tab, ASSESSMENT_WORKSPACE_TABS.findings);
    assert.equal(tab.explicit, true);
    const page = parseAssessmentLocation(q("tab=findings&view=select"), false);
    assert.equal(page.view, ASSESSMENT_PAGE_VIEWS.SELECT);
    assert.equal(page.tab, ASSESSMENT_WORKSPACE_TABS.findings);
    assert.equal(
      parseAssessmentLocation(q("view=progress"), false).view,
      ASSESSMENT_PAGE_VIEWS.PROGRESS,
    );
  });

  it("ignores unknown values instead of blanking the page", () => {
    const location = parseAssessmentLocation(q("tab=nope&view=bogus"), false);
    assert.equal(location.tab, ASSESSMENT_WORKSPACE_TABS.overview);
    assert.equal(location.view, ASSESSMENT_PAGE_VIEWS.WORKSPACE);
    assert.equal(location.explicit, false);
  });

  it("writes a tab (leaving the standalone page) and a page (keeping the tab), preserving other parameters", () => {
    assert.equal(
      assessmentLocationQuery(q("requestId=r1&view=select"), {
        tab: ASSESSMENT_WORKSPACE_TABS.findings,
      }),
      "requestId=r1&tab=findings",
    );
    assert.equal(
      assessmentLocationQuery(q("tab=findings"), {
        view: ASSESSMENT_PAGE_VIEWS.PROGRESS,
      }),
      "tab=findings&view=progress",
    );
    assert.equal(
      assessmentLocationQuery(q("tab=findings&view=progress"), {
        view: ASSESSMENT_PAGE_VIEWS.WORKSPACE,
      }),
      "tab=findings",
    );
  });
});
