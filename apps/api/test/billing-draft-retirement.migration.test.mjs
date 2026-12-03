import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
const {Client}=createRequire(import.meta.url)("pg");
const target=new URL(process.env.BILLING_DRAFT_MIGRATION_TEST_URL ?? "");
assert.equal(target.hostname,"127.0.0.1");
assert.equal(target.pathname,"/lcsp_billing_s3_test");
const migration=new URL("../prisma/migrations/20261203200000_billing_retire_tariff_drafts/migration.sql",import.meta.url);
test("retire drafts preserves exact candidate history without publishing or changing a snapshot",async()=>{
 const db=new Client({connectionString:target.toString()}); await db.connect();
 const schema=`draft_${randomUUID().replaceAll("-","")}`;
 try{
  await db.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}";
   CREATE TABLE "CustomerModelTariffDraft" (id text PRIMARY KEY,"inputMicrocreditsPerMillion" bigint,status text,"createdAt" timestamp);
   CREATE TABLE "CustomerModelTariffSnapshot" (id text PRIMARY KEY,"sourceDraftId" text,"inputMicrocreditsPerMillion" bigint);
   CREATE TABLE "AuditEvent" (id text PRIMARY KEY,"eventType" text,"correlationId" text,"resourceId" text,payload jsonb,"createdAt" timestamp);
   INSERT INTO "CustomerModelTariffDraft" VALUES ('candidate',9007199254740993,'DRAFT',now()),('published',3,'PUBLISHED',now());
   INSERT INTO "CustomerModelTariffSnapshot" VALUES ('snapshot','published',3);`);
  if(existsSync(migration))await db.query(readFileSync(migration,"utf8"));
  assert.equal((await db.query(`SELECT to_regclass('"CustomerModelTariffDraft"') AS n`)).rows[0].n,null);
  const archive=(await db.query(`SELECT payload FROM "AuditEvent" WHERE "resourceId"='candidate'`)).rows[0].payload;
  assert.equal(archive.legacyDraft.inputMicrocreditsPerMillion,"9007199254740993");
  assert.equal(archive.legacyDraft.status,"DRAFT");
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM "CustomerModelTariffSnapshot"`)).rows[0].n,1);
  assert.equal((await db.query(`SELECT "inputMicrocreditsPerMillion"::text AS n FROM "CustomerModelTariffSnapshot"`)).rows[0].n,"3");
 }finally{await db.query("ROLLBACK");await db.query(`SET search_path TO public; DROP SCHEMA IF EXISTS "${schema}" CASCADE`);await db.end();}
});
