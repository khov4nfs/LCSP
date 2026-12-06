import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  TRACKING_FRESHNESS_STATUSES,
  TRACKING_TRUST_STATUSES,
} from "@lcsp/contracts/assessment-domain";

import { DocumentGalleryCard } from "../src/components/molecules/document-gallery-card";
import {
  DOCUMENT_VIEW_MODES,
  GalleryListToggle,
} from "../src/components/molecules/gallery-list-toggle";
import { DocumentCollection } from "../src/components/organisms/document-collection";
import { TrackingReportsPage } from "../src/features/tracking/components/organisms/tracking-reports-page";
import {
  TrackingFreshnessBadge,
  TrackingTrustBadge,
} from "../src/features/tracking/components/molecules/tracking-status-badge";
import { trackingKeys } from "../src/lib/api/tracking-queries";
import { setAppLocale } from "../src/lib/locale";

describe("Reports & shared DocumentCollection components (Frames 23, 27, 87)", () => {
  beforeEach(() => {
    setAppLocale("en");
  });

  afterEach(() => {
    setAppLocale("en");
  });

  it("renders GalleryListToggle with aria-pressed and EN/VI labels", () => {
    const htmlEn = renderToStaticMarkup(
      <GalleryListToggle
        mode={DOCUMENT_VIEW_MODES.gallery}
        onModeChange={() => {}}
      />,
    );
    assert.match(htmlEn, /Gallery/);
    assert.match(htmlEn, /List/);
    assert.match(htmlEn, /aria-pressed="true"/);

    setAppLocale("vi");
    const htmlVi = renderToStaticMarkup(
      <GalleryListToggle
        mode={DOCUMENT_VIEW_MODES.list}
        onModeChange={() => {}}
      />,
    );
    assert.match(htmlVi, /Thẻ/);
    assert.match(htmlVi, /Danh sách/);
  });

  it("renders DocumentGalleryCard with status, title, source, date, and action link", () => {
    const html = renderToStaticMarkup(
      <DocumentGalleryCard
        title="Social network final report"
        status="Current"
        source="acme/notice-service"
        date="Nov 27, 2026"
        actionLabel="Open report"
        actionHref="/assessments/assess-1/report"
      />,
    );

    assert.match(html, /Social network final report/);
    assert.match(html, /Current/);
    assert.match(html, /acme\/notice-service/);
    assert.match(html, /Nov 27, 2026/);
    assert.match(html, /Open report/);
    assert.match(html, /\/assessments\/assess-1\/report/);
  });

  it("renders DocumentCollection gallery, list, empty, and error states", () => {
    const galleryHtml = renderToStaticMarkup(
      <DocumentCollection
        mode={DOCUMENT_VIEW_MODES.gallery}
        onModeChange={() => {}}
        search=""
        onSearchChange={() => {}}
        searchPlaceholder="Search reports…"
        galleryView={<div>GalleryGrid</div>}
        listView={<div>ListTable</div>}
      />,
    );
    assert.match(galleryHtml, /GalleryGrid/);
    assert.doesNotMatch(galleryHtml, /ListTable/);

    const listHtml = renderToStaticMarkup(
      <DocumentCollection
        mode={DOCUMENT_VIEW_MODES.list}
        onModeChange={() => {}}
        galleryView={<div>GalleryGrid</div>}
        listView={<div>ListTable</div>}
      />,
    );
    assert.match(listHtml, /ListTable/);
    assert.doesNotMatch(listHtml, /GalleryGrid/);

    const emptyHtml = renderToStaticMarkup(
      <DocumentCollection
        mode={DOCUMENT_VIEW_MODES.gallery}
        onModeChange={() => {}}
        isEmpty
        emptySlot={<div>No reports</div>}
        galleryView={<div>GalleryGrid</div>}
        listView={<div>ListTable</div>}
      />,
    );
    assert.match(emptyHtml, /No reports/);

    const errorHtml = renderToStaticMarkup(
      <DocumentCollection
        mode={DOCUMENT_VIEW_MODES.gallery}
        onModeChange={() => {}}
        isError
        errorSlot={<div>Failed to load</div>}
        galleryView={<div>GalleryGrid</div>}
        listView={<div>ListTable</div>}
      />,
    );
    assert.match(errorHtml, /Failed to load/);
  });

  it("wraps long Vietnamese tracking badges inside gallery cards and links report opens to ?tab=report", () => {
    setAppLocale("vi");
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    client.setQueryData(
      trackingKeys.reports({
        limit: 50,
        offset: 0,
        freshness: undefined,
      }),
      {
        items: [
          {
            artifactId: "art-smoke-1",
            assessmentId: "assess-smoke-1",
            assessmentName: "Đánh giá smoke test",
            repositoryOwner: "acme",
            repositoryName: "demo-repo",
            freshnessStatus: TRACKING_FRESHNESS_STATUSES.UNKNOWN,
            trustStatus: TRACKING_TRUST_STATUSES.IN_PROGRESS,
            createdAt: "2026-12-06T00:00:00Z",
          },
        ],
        pagination: {
          total: 1,
          limit: 50,
          offset: 0,
          hasMore: false,
        },
      },
    );

    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <TrackingReportsPage />
      </QueryClientProvider>,
    );

    // Header row and status/badge containers allow wrapping so multi-word badges never overflow cards.
    assert.match(html, /flex-wrap items-start justify-between gap-2/);
    assert.match(html, /whitespace-normal/);
    assert.match(html, /Chưa xác minh mã nguồn/);
    assert.match(html, /Đang thực hiện/);

    // Both "Mở báo cáo" and "Xem báo cáo" point directly to /assessments/<id>?tab=report.
    assert.match(
      html,
      /<a\b[^>]*href="\/assessments\/assess-smoke-1\?tab=report"[^>]*>Mở báo cáo<\/a>/,
    );
    assert.match(
      html,
      /<a\b(?=[^>]*data-report-action="view")(?=[^>]*href="\/assessments\/assess-smoke-1\?tab=report")[^>]*>[\s\S]*Xem báo cáo<\/a>/,
    );
    assert.doesNotMatch(
      html,
      /href="\/assessments\/assess-smoke-1\/report/,
    );

    // Standalone TrackingFreshnessBadge / TrackingTrustBadge keep wrapping classes.
    const badgeHtml = renderToStaticMarkup(
      <DocumentGalleryCard
        title="Test card"
        status={
          <TrackingFreshnessBadge status={TRACKING_FRESHNESS_STATUSES.UNKNOWN} />
        }
        badges={<TrackingTrustBadge status={TRACKING_TRUST_STATUSES.IN_PROGRESS} />}
        source="acme/demo-repo"
        date="2026-12-06"
        actionLabel="Xem báo cáo"
        actionHref="/assessments/assess-smoke-1?tab=report"
      />,
    );
    assert.match(badgeHtml, /whitespace-normal/);
  });
});
