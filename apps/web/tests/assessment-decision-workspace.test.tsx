import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import {
  EvidenceCard,
  EvidenceInspector,
} from "../src/features/assessment-runtime/components/molecules/evidence-inspector";
import { SourceVersionSummary } from "../src/features/assessment-runtime/components/molecules/source-version-summary";
import { AssessmentOutcomeSummary } from "../src/features/assessment-runtime/components/organisms/assessment-outcome-summary";
import {
  ASSESSMENT_WORKSPACE_TABS,
  AssessmentWorkspaceLayout,
} from "../src/features/assessment-runtime/components/organisms/assessment-workspace-layout";
import { FindingList } from "../src/features/assessment-runtime/components/organisms/finding-list";
import { AssessmentWorkspaceReportPanel } from "../src/features/assessment-runtime/components/organisms/assessment-workspace-report-panel";
import { CUSTOMER_ASSESSMENT_STATES } from "../src/features/assessment-runtime/config/customer-assessment-states";
import { copy } from "../src/features/assessment-runtime/utils/conversation-copy";
import { setAppLocale } from "../src/lib/locale";

describe("Assessment decision workspace components (Frames 20-22, 40-41, 82-84, 106)", () => {
  beforeEach(() => {
    setAppLocale("en");
  });

  afterEach(() => {
    setAppLocale("en");
  });

  it("renders AssessmentWorkspaceLayout with 4 tabs, request count, header slots, and EN/VI support", () => {
    const htmlEn = renderToStaticMarkup(
      <AssessmentWorkspaceLayout
        title="acme/notice-service"
        subtitle="acme/notice-service · selected source version"
        actions={<button type="button">Select rules</button>}
        banner={<div data-slot="scope-banner-slot">Scope</div>}
        activeTab={ASSESSMENT_WORKSPACE_TABS.overview}
        onTabChange={() => {}}
        openRequestsCount={2}
      >
        <div>Body</div>
      </AssessmentWorkspaceLayout>,
    );

    assert.match(htmlEn, /acme\/notice-service/);
    assert.match(htmlEn, /Overview/);
    assert.match(htmlEn, /Findings/);
    assert.match(htmlEn, /Information requests \(2\)/);
    assert.match(htmlEn, /Source &amp; evidence/);
    assert.match(htmlEn, /role="tab"[^>]*>Report<\/button>/);
    assert.match(htmlEn, /aria-selected="true"/);
    // Title, subtitle and the supplied actions fill the header; the scope banner sits above the tabs.
    assert.match(htmlEn, /<h1[^>]*>acme\/notice-service<\/h1>/);
    assert.match(htmlEn, /selected source version/);
    assert.match(htmlEn, /<button type="button">Select rules<\/button>/);
    assert.ok(
      htmlEn.indexOf("scope-banner-slot") < htmlEn.indexOf('role="tablist"'),
      "banner renders before the tab bar",
    );
    // The layout no longer owns a status badge or an "Audit selected rules" button.
    assert.doesNotMatch(htmlEn, /Audit selected rules/);
    assert.doesNotMatch(htmlEn, /data-slot="status-badge"/);

    setAppLocale("vi");
    const htmlVi = renderToStaticMarkup(
      <AssessmentWorkspaceLayout
        title="acme/notice-service"
        activeTab={ASSESSMENT_WORKSPACE_TABS.findings}
        onTabChange={() => {}}
        openRequestsCount={0}
      >
        <div>Body</div>
      </AssessmentWorkspaceLayout>,
    );

    assert.match(htmlVi, /Tổng quan/);
    assert.match(htmlVi, /Kết quả đánh giá/);
    assert.match(htmlVi, /Yêu cầu thông tin/);
    assert.match(htmlVi, /Mã nguồn &amp; bằng chứng/);
    assert.match(htmlVi, /role="tab"[^>]*>Báo cáo<\/button>/);
    // Without a subtitle, actions or banner the header renders only the title and the tabs.
    assert.doesNotMatch(htmlVi, /scope-banner-slot/);
  });

  it("orders tabs by the assessment workflow", () => {
    const html = renderToStaticMarkup(
      <AssessmentWorkspaceLayout
        title="acme/notice-service"
        activeTab={ASSESSMENT_WORKSPACE_TABS.progress}
        onTabChange={() => {}}
        openRequestsCount={0}
        showProgress
        showSelection
      >
        <div data-testid="active-run">Run progress</div>
      </AssessmentWorkspaceLayout>,
    );
    assert.match(html, /role="tab" aria-selected="true"[^>]*>View progress<\/button>/);
    assert.match(html, /role="tab" aria-selected="false"[^>]*>Select rules<\/button>/);
    assert.match(html, /role="tabpanel"><div data-testid="active-run">/);
    assert.deepEqual(
      Array.from(html.matchAll(/role="tab"[^>]*>([^<]+)<\/button>/g), (match) => match[1]),
      ["Overview", "Select rules", "View progress", "Information requests", "Findings", "Source &amp; evidence", "Report"],
    );
  });

  it("renders AssessmentOutcomeSummary with donut counts, attention card, and scope", () => {
    const html = renderToStaticMarkup(
      <AssessmentOutcomeSummary
        assessmentId="assess-1"
        counts={{
          compliant: 4,
          nonCompliant: 2,
          needsInfo: 1,
          notRequested: 1,
        }}
        openRequestQuestion="Where is account information stored?"
        repositoryName="acme/notice-service"
        commitSha="abc1234567890def"
        legalSourceVersion="2024.Q4-VN"
        onReviewFindings={() => {}}
        onAnswerRequest={() => {}}
        onViewSourceEvidence={() => {}}
        onAuditSelectedRules={() => {}}
      />,
    );

    assert.match(html, /Assessment results/);
    assert.match(html, /6 \/ 8/);
    assert.match(html, /6 of 8 rules have an assessment result/);
    assert.match(html, /4 compliant · 2 non-compliant/);
    assert.match(html, /Attention required/);
    assert.match(html, /Where is account information stored\?/);
    assert.match(html, /acme\/notice-service/);
    assert.match(html, /abc123456789/);
    assert.match(html, /2024\.Q4-VN/);
  });

  it("renders EvidenceCard, EvidenceInspector, SourceVersionSummary, and empty FindingList", () => {
    const missingHtml = renderToStaticMarkup(
      <EvidenceInspector evidenceList={[]} hasEvidenceGap />,
    );
    assert.match(missingHtml, /Missing evidence/);

    const populatedCard = renderToStaticMarkup(
      <EvidenceCard evidenceCount={3} hasEvidenceGap={false} />,
    );
    assert.match(populatedCard, /3 items/);

    const sourceHtml = renderToStaticMarkup(
      <SourceVersionSummary
        assessmentId="assess-1"
        repositoryName="acme/notice-service"
        commitSha="1234567890abcdef"
        legalSourceVersion="2024.Q4-VN"
        showArtifactLinks
      />,
    );
    assert.match(sourceHtml, /\/assessments\/assess-1\/provenance/);
    assert.match(sourceHtml, /\/assessments\/assess-1\/report/);
    assert.match(sourceHtml, /href="\/laws"/);

    const shortVersionHtml = renderToStaticMarkup(
      <SourceVersionSummary
        assessmentId="assess-1"
        legalSourceVersion="legal-library.v5"
      />,
    );
    assert.match(shortVersionHtml, /: v5<\/a>/);

    // FindingList reads the cached rule catalog, so it needs a query client even when there is nothing to list.
    const emptyFindings = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <FindingList turns={[]} />
      </QueryClientProvider>,
    );
    assert.match(emptyFindings, /No rule evaluations yet/);
  });

  it("renders AssessmentWorkspaceReportPanel empty, interim, and active final-report states", () => {
    const pendingHtml = renderToStaticMarkup(
      <AssessmentWorkspaceReportPanel
        assessmentId="assess-1"
        artifacts={[]}
        hasResults={false}
        state={CUSTOMER_ASSESSMENT_STATES.WORKING}
      />,
    );
    assert.match(pendingHtml, /Final report not generated yet/);

    const interimHtml = renderToStaticMarkup(
      <AssessmentWorkspaceReportPanel
        assessmentId="assess-1"
        artifacts={[]}
        hasResults
        state={CUSTOMER_ASSESSMENT_STATES.WORKING}
      />,
    );
    assert.match(interimHtml, /Interim report available/);
    assert.match(interimHtml, /\/assessments\/assess-1\/report/);

    const completeHtml = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <AssessmentWorkspaceReportPanel
          assessmentId="assess-1"
          artifacts={[
            {
              artifactId: "art-1",
              kind: "FINAL_REPORT",
              lifecycleState: "ACTIVE",
              ruleSetVersionId: "rules-1",
              repositorySnapshotId: "snap-1",
              repositoryCommit: "a".repeat(40),
              caseRevision: 1,
              contentSha256: "a".repeat(64),
              sizeBytes: 1024,
              createdAt: "2026-12-05T00:00:00Z",
            },
          ]}
          hasResults
          state={CUSTOMER_ASSESSMENT_STATES.COMPLETE}
        />
      </QueryClientProvider>,
    );
    assert.match(completeHtml, /Assessment complete/);
    assert.match(completeHtml, /Loading the report/);
  });

  it("resolves every report label and section key in both EN and VI without falling back to raw key paths", async () => {
    const { readFile } = await import("node:fs/promises");
    const files = [
      "../src/features/assessment-runtime/components/organisms/assessment-report-view.tsx",
      "../src/features/assessment-runtime/components/molecules/report-repository-set.tsx",
    ];
    const keys = new Set<string>();
    for (const rel of files) {
      const source = await readFile(new URL(rel, import.meta.url), "utf8");
      for (const match of source.matchAll(/\bcopy\(\s*"([^"]+)"/g)) {
        keys.add(match[1]);
      }
      for (const match of source.matchAll(/\blabels\(\s*"([^"]+)"/g)) {
        keys.add(`labels.${match[1]}`);
      }
    }
    const unresolved: string[] = [];
    for (const locale of ["en", "vi"] as const) {
      for (const key of keys) {
        const resolved = copy(key, {}, locale);
        if (resolved.startsWith("pages.")) {
          unresolved.push(`${locale}:${key}->${resolved}`);
        }
      }
    }
    assert.deepEqual(unresolved, []);
  });
});
