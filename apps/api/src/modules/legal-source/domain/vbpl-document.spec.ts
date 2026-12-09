import { readFileSync } from "node:fs";

import { describe, expect, it } from "@jest/globals";
import { LEGAL_SOURCE_IMPORT_REJECTION_REASONS as Reasons } from "@lcsp/contracts/legal-source";

import {
  VbplDocumentError,
  buildVbplSnapshot,
  parseVbplPortalUrl,
} from "./vbpl-document.js";

const gatewayJson: unknown = JSON.parse(
  readFileSync(
    new URL("../../../../test/fixtures/vbpl-document.json", import.meta.url),
    "utf8",
  ),
);
const UUID = "5469b4b0-e98a-4b3c-9f3d-0a1b2c3d4e5f";
const PORTAL = `https://vbpl.vn/van-ban/chi-tiet/thong-tu-quy-dinh-ve-quan-trac--${UUID}`;

function reasonOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof VbplDocumentError) return error.reason;
    throw error;
  }
  return "ACCEPTED";
}

describe("parseVbplPortalUrl", () => {
  it("reads a numeric id and builds the gateway address", () => {
    expect(
      parseVbplPortalUrl(
        "https://vbpl.vn/van-ban/chi-tiet/thong-tu-so-16-2013-tt-bkhcn-ban-hanh--59419",
      ),
    ).toEqual({
      gatewayId: "59419",
      gatewayUrl:
        "https://vbpl-bientap-gateway.moj.gov.vn/api/qtdc/public/doc/59419",
      slug: "thong-tu-so-16-2013-tt-bkhcn-ban-hanh",
    });
  });

  it("reads a UUID id", () => {
    expect(parseVbplPortalUrl(PORTAL)?.gatewayId).toBe(UUID);
  });

  it.each([
    ["another host", `https://example.org/van-ban/chi-tiet/x--${UUID}`],
    [
      "a lookalike host",
      `https://vbpl.vn.evil.example/van-ban/chi-tiet/x--${UUID}`,
    ],
    ["a subdomain", `https://www.vbpl.vn/van-ban/chi-tiet/x--${UUID}`],
    ["plain http", `http://vbpl.vn/van-ban/chi-tiet/x--${UUID}`],
    ["credentials", `https://user:pw@vbpl.vn/van-ban/chi-tiet/x--${UUID}`],
    ["a non-default port", `https://vbpl.vn:8443/van-ban/chi-tiet/x--${UUID}`],
    ["a path without an id", "https://vbpl.vn/van-ban/chi-tiet/just-a-slug"],
    ["a non-document path", "https://vbpl.vn/gioi-thieu"],
    [
      "an id that is neither numeric nor a UUID",
      "https://vbpl.vn/van-ban/chi-tiet/x--abc",
    ],
    ["not a URL", "not a url"],
  ])("rejects %s", (_label, url) => {
    expect(parseVbplPortalUrl(url)).toBeNull();
  });
});

describe("buildVbplSnapshot", () => {
  it("wraps the recorded document into one HTML snapshot carrying its facts and text", () => {
    const snapshot = buildVbplSnapshot(gatewayJson, PORTAL);
    expect(snapshot.html).toContain("<!doctype html>");
    expect(snapshot.html).toContain(
      "Thông tư Quy định về quan trắc và cảnh báo phóng xạ môi trường",
    );
    expect(snapshot.html).toContain("70/2026/TT-BKHCN");
    expect(snapshot.html).toContain("Bộ Khoa học và Công nghệ");
    expect(snapshot.html).toContain("Còn hiệu lực");
    expect(snapshot.effectStatus).toBe("Còn hiệu lực");
    expect(snapshot.effectiveDate).toBe("2027-01-01");
    expect(snapshot.title).toContain("70/2026/TT-BKHCN");
  });

  it("does not nest a second html document inside the snapshot", () => {
    const html = buildVbplSnapshot(gatewayJson, PORTAL).html;
    expect(html.match(/<html/giu)).toHaveLength(1);
    expect(html.match(/<body/giu)).toHaveLength(1);
  });

  it("escapes markup in the title and facts", () => {
    const hostile = structuredClone(gatewayJson) as {
      data: { title: string };
    };
    hostile.data.title = '<script>alert("x")</script> Thông tư';
    const html = buildVbplSnapshot(hostile, PORTAL).html;
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
  });

  it("caps the title at 240 characters and the effect status at 80", () => {
    const long = structuredClone(gatewayJson) as {
      data: { title: string; effStatus: { name: string } };
    };
    long.data.title = "T".repeat(400);
    long.data.effStatus.name = "S".repeat(200);
    const snapshot = buildVbplSnapshot(long, PORTAL);
    expect(snapshot.title.length).toBeLessThanOrEqual(240);
    expect(snapshot.effectStatus?.length).toBeLessThanOrEqual(80);
  });

  it("returns no effective date when the source gives none or an unreadable one", () => {
    const none = structuredClone(gatewayJson) as { data: { effFrom: unknown } };
    none.data.effFrom = null;
    expect(buildVbplSnapshot(none, PORTAL).effectiveDate).toBeNull();
    none.data.effFrom = "not a date";
    expect(buildVbplSnapshot(none, PORTAL).effectiveDate).toBeNull();
  });

  it("rejects a document with empty content as an empty response", () => {
    const empty = structuredClone(gatewayJson) as {
      data: { documentContent: { content: string } };
    };
    empty.data.documentContent.content = "   ";
    expect(reasonOf(() => buildVbplSnapshot(empty, PORTAL))).toBe(
      Reasons.RESPONSE_EMPTY,
    );
  });

  it.each([
    ["JSON without data", {}],
    ["a null body", null],
    [
      "a title that is not text",
      { data: { title: 5, documentContent: { content: "x" } } },
    ],
    ["a document without content", { data: { title: "Luật" } }],
  ])("rejects %s as an invalid source response", (_label, body) => {
    expect(reasonOf(() => buildVbplSnapshot(body, PORTAL))).toBe(
      Reasons.SOURCE_RESPONSE_INVALID,
    );
  });
});

describe("buildVbplSnapshot stored markup", () => {
  const hostileText = [
    "<p>Điều 1. Nội dung</p>",
    '<script>alert("x")</script>',
    '<img src="x" onerror="alert(1)">',
    '<a href="javascript:alert(2)" onclick="alert(3)">liên kết</a>',
    '<iframe src="https://evil.example/"></iframe>',
    '<object data="x"></object><embed src="y">',
    '<p style="text-align: justify">Giữ định dạng</p>',
  ].join("\n");

  const snapshotOf = (content: string) => {
    const body = structuredClone(gatewayJson) as {
      data: { documentContent: { content: string } };
    };
    body.data.documentContent.content = `<html><body>${content}</body></html>`;
    return buildVbplSnapshot(body, PORTAL).html;
  };

  it("removes scripts, frames, plug-ins, event handlers and javascript links but keeps the text and formatting", () => {
    const html = snapshotOf(hostileText);
    expect(html).not.toMatch(/<script/iu);
    expect(html).not.toMatch(/<iframe/iu);
    expect(html).not.toMatch(/<object/iu);
    expect(html).not.toMatch(/<embed/iu);
    expect(html).not.toMatch(/\son[a-z]+\s*=/iu);
    expect(html).not.toMatch(/javascript:/iu);
    expect(html).toContain("Điều 1. Nội dung");
    expect(html).toContain("liên kết");
    expect(html).toContain('style="text-align: justify"');
  });

  it("is not fooled by upper case, odd spacing or an unterminated script", () => {
    const html = snapshotOf(
      '<SCRIPT >alert(1)</SCRIPT ><p ONCLICK = "x()">a</p><script>never closed',
    );
    expect(html).not.toMatch(/<script/iu);
    expect(html).not.toMatch(/onclick/iu);
    expect(html).toContain(">a</p>");
  });
});
