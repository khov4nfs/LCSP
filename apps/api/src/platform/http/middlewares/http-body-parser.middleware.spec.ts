import express from "express";
import request from "supertest";
import { httpBodyParser } from "./http-body-parser.middleware.js";
import { ASSESSMENT_REPORT_V3_LIMITS } from "@lcsp/contracts/assessment-report";

interface TestApiResponse {
  ok: boolean;
  length?: number;
  isBuffer?: boolean;
  frontierRevision?: number;
  sourceRevision?: string;
  batchCount?: number;
}

interface SourceReviewsBody {
  frontierRevision?: number;
  sourceRevision?: string;
  batch?: unknown[];
}

describe("httpBodyParser (route-specific JSON and raw body limits)", () => {
  let app: express.Express;

  beforeEach(() => {
    app = express();
    app.use(httpBodyParser());

    app.post(
      "/internal/compliance-rule-set/source-reviews",
      (req: express.Request, res: express.Response) => {
        const body =
          typeof req.body === "object" && req.body !== null
            ? (req.body as SourceReviewsBody)
            : undefined;
        const length =
          typeof req.body === "object" && req.body !== null
            ? JSON.stringify(req.body).length
            : 0;
        res.json({
          ok: true,
          length,
          frontierRevision:
            typeof body?.frontierRevision === "number"
              ? body.frontierRevision
              : undefined,
          sourceRevision:
            typeof body?.sourceRevision === "string"
              ? body.sourceRevision
              : undefined,
          batchCount: Array.isArray(body?.batch)
            ? body.batch.length
            : undefined,
        });
      },
    );

    app.post(
      "/internal/compliance-rule-set/failures",
      (req: express.Request, res: express.Response) => {
        const length =
          typeof req.body === "object" && req.body !== null
            ? JSON.stringify(req.body).length
            : 0;
        res.json({ ok: true, length });
      },
    );

    app.post(
      "/billing/sepay/webhook",
      (req: express.Request, res: express.Response) => {
        const rawBody = Buffer.isBuffer(req.body) ? req.body : undefined;
        const isBuffer = rawBody !== undefined;
        const length = rawBody ? Buffer.byteLength(rawBody) : 0;
        res.json({ ok: true, isBuffer, length });
      },
    );
  });

  it("accepts valid JSON payload > 1 MiB on /internal/compliance-rule-set/source-reviews", async () => {
    const largeData = "x".repeat(1.5 * 1024 * 1024); // 1.5 MB
    const res = await request(app)
      .post("/internal/compliance-rule-set/source-reviews")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: largeData }));

    expect(res.status).toBe(200);
    const body = res.body as TestApiResponse;
    expect(body.ok).toBe(true);
  });

  it("admits report bodies above 1 MB and enforces the report UTF-8 ingress boundary", async () => {
    const route = "/internal/assessment-runtime/test/final-report";
    app.post(route, (_req, res) => res.json({ ok: true }));
    const limit = ASSESSMENT_REPORT_V3_LIMITS.INGRESS_JSON_BODY_LIMIT_BYTES;
    const prefix = '{"summary":"';
    const suffix = '"}';
    const atLimit =
      prefix + "x".repeat(limit - prefix.length - suffix.length) + suffix;
    expect(
      (
        await request(app)
          .post(route)
          .set("Content-Type", "application/json")
          .send(atLimit)
      ).status,
    ).toBe(200);
    const overLimit = prefix + "ệ" + atLimit.slice(prefix.length);
    expect(
      (
        await request(app)
          .post(route)
          .set("Content-Type", "application/json")
          .send(overLimit)
      ).status,
    ).toBe(413);
  });

  it("rejects payload > 1 MiB on unconfigured internal endpoints with 413", async () => {
    const largeData = "x".repeat(1.5 * 1024 * 1024); // 1.5 MB
    const res = await request(app)
      .post("/internal/compliance-rule-set/failures")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: largeData }));

    expect(res.status).toBe(413);
  });

  it("admits separate large results for multiple repositories on the Discovery completion callback", async () => {
    const base =
      "/internal/assessment-discovery/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/runs";
    const firstRun = `${base}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`;
    const secondRun = `${base}/cccccccc-cccc-4ccc-8ccc-cccccccccccc`;
    app.post(`${base}/:runId/:action`, (_req, res) => res.json({ ok: true }));
    const prefix = '{"discovery":"';
    const suffix = '"}';
    const payload = (bytes: number) =>
      prefix + "x".repeat(bytes - prefix.length - suffix.length) + suffix;
    const post = (route: string, bytes: number) =>
      request(app).post(route).type("json").send(payload(bytes));

    expect((await post(firstRun + "/complete", 7_932_589)).status).toBe(200);
    expect((await post(secondRun + "/complete", 18 * 1024 * 1024)).status).toBe(
      200,
    );
    expect(
      (await post(secondRun + "/complete", 50 * 1024 * 1024 + 1)).status,
    ).toBe(413);
    expect((await post(firstRun + "/fail", 7_932_589)).status).toBe(413);
  }, 15_000);

  it("admits the observed Root Discovery artifact and keeps the expansion route bounded", async () => {
    const route =
      "/internal/assessment-runtime/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/discovery";
    app.post([route, route + "/expansions"], (_req, res) =>
      res.json({ ok: true }),
    );
    const prefix = '{"sourceRanges":["';
    const suffix = '"]}';
    const observedBytes = 7_691_837;
    const body =
      prefix +
      "x".repeat(observedBytes - prefix.length - suffix.length) +
      suffix;

    expect(
      (await request(app).post(route).type("json").send(body)).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .post(route + "/expansions")
          .type("json")
          .send(body)
      ).status,
    ).toBe(413);
  });

  it("accepts small payload <= 1 MiB on unconfigured internal endpoints", async () => {
    const smallData = "x".repeat(10 * 1024); // 10 KB
    const res = await request(app)
      .post("/internal/compliance-rule-set/failures")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: smallData }));

    expect(res.status).toBe(200);
    const body = res.body as TestApiResponse;
    expect(body.ok).toBe(true);
  });

  it("enforces raw body and 256kb limit on /billing/sepay/webhook", async () => {
    const okPayload = "y".repeat(100 * 1024); // 100 KB
    const resOk = await request(app)
      .post("/billing/sepay/webhook")
      .set("Content-Type", "application/json")
      .send(okPayload);

    expect(resOk.status).toBe(200);
    const bodyOk = resOk.body as TestApiResponse;
    expect(bodyOk.isBuffer).toBe(true);
    expect(bodyOk.length).toBe(Buffer.byteLength(okPayload));

    const tooBigPayload = "y".repeat(300 * 1024); // 300 KB > 256 KB
    const resTooBig = await request(app)
      .post("/billing/sepay/webhook")
      .set("Content-Type", "application/json")
      .send(tooBigPayload);

    expect(resTooBig.status).toBe(413);
  });

  it("rejects payload > 50 MiB on /internal/compliance-rule-set/source-reviews with 413", async () => {
    const exceeds50Mb = "x".repeat(50 * 1024 * 1024 + 1024);
    const res = await request(app)
      .post("/internal/compliance-rule-set/source-reviews")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: exceeds50Mb }));

    expect(res.status).toBe(413);
  }, 15000);

  it("preserves full parsed payload including CAS revisions without truncation on large payloads", async () => {
    const largeBatch = Array.from({ length: 500 }, (_, i) => ({
      sourceNodeId: `node-${i}`,
      content: `Article obligation text for candidate ${i}`.repeat(20),
    }));
    const res = await request(app)
      .post("/internal/compliance-rule-set/source-reviews")
      .set("Content-Type", "application/json")
      .send(
        JSON.stringify({
          frontierRevision: 17,
          sourceRevision: "6".repeat(64),
          batch: largeBatch,
        }),
      );

    expect(res.status).toBe(200);
    const body = res.body as TestApiResponse;
    expect(body.ok).toBe(true);
    expect(body.frontierRevision).toBe(17);
    expect(body.sourceRevision).toBe("6".repeat(64));
    expect(body.batchCount).toBe(500);
  });

  it("admits graph impact results above 1 MB only on the code impact result route", async () => {
    const route =
      "/internal/code-impact-analyses/11111111-1111-4111-8111-111111111111/result";
    app.post(route, (_req, res) => res.json({ ok: true }));
    const payload = JSON.stringify({ data: "x".repeat(2 * 1024 * 1024) });
    const accepted = await request(app)
      .post(route)
      .set("Content-Type", "application/json")
      .send(payload);
    expect(accepted.status).toBe(200);
    const rejected = await request(app)
      .post("/internal/compliance-rule-set/failures")
      .set("Content-Type", "application/json")
      .send(payload);
    expect(rejected.status).toBe(413);
  });
});
