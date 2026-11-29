import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildInfraServices,
  findExcludedPort,
  parseExcludedPortRanges,
  parseLocalEndpoint,
} from "./ensure-dev-infra.mjs";

test("detects ports inside Windows excluded ranges", () => {
  const ranges = parseExcludedPortRanges(
    "Start Port    End Port\r\n----------    --------\r\n     50000       50059     *\r\n     55420       55519\r\n",
  );
  assert.deepEqual(ranges, [
    [50000, 50059],
    [55420, 55519],
  ]);
  assert.equal(findExcludedPort([15450, 55450], ranges), 55450);
  assert.equal(findExcludedPort([15450, 15451], ranges), undefined);
});

test("remote hosts are never managed", () => {
  assert.equal(
    parseLocalEndpoint("postgresql://u:p@db.example.com:5432/x", 5432),
    null,
  );
  assert.equal(parseLocalEndpoint(undefined, 5432), null);
  assert.deepEqual(buildInfraServices({ DATABASE_URL: "postgresql://u:p@10.0.0.5/x" }), []);
});

test("local DATABASE_URL and RABBITMQ_URL map to dev containers without leaking secrets into args", () => {
  const services = buildInfraServices({
    DATABASE_URL: "postgresql://postgres:s3cret@127.0.0.1:55450/lcsp_dev?schema=public",
    RABBITMQ_URL: "amqp://fogewise:r%40bbit@127.0.0.1:56720",
  });
  assert.deepEqual(
    services.map((service) => [service.container, service.port]),
    [
      ["lcsp-dev-pg", 55450],
      ["lcsp-dev-rabbitmq", 56720],
    ],
  );
  assert.ok(services[0].createArgs.includes("127.0.0.1:55450:5432"));
  assert.ok(services[0].createArgs.includes("POSTGRES_DB=lcsp_dev"));
  assert.equal(services[0].createEnv.POSTGRES_PASSWORD, "s3cret");
  assert.equal(services[1].createEnv.RABBITMQ_DEFAULT_PASS, "r@bbit");
  for (const service of services) {
    assert.ok(!service.createArgs.some((arg) => /s3cret|r@bbit/u.test(arg)));
  }
});
