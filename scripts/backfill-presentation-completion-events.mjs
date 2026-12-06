import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { assessmentEventSchema } from "@lcsp/contracts/assessment";
process.loadEnvFile(".env");
const target = new URL(process.env.DATABASE_URL);
if (target.hostname !== "127.0.0.1" || target.pathname !== "/lcsp_local")
  throw Error("Local only");
const dir = "reports/presentation-activity-local",
  manifest = JSON.parse(readFileSync(`${dir}/manifest.json`, "utf8"));
const { PrismaService } = await import("@lcsp/api/operations");
const p = new PrismaService(),
  events = [],
  outbox = [];
const id = (key) => {
  const h = createHash("sha256")
    .update(`${manifest.source}:completion-event:${key}`)
    .digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
// These events describe the already-published synthetic lifecycle; no consumer may dispatch jobs from this historical journal.
try {
  await p.$transaction(
    async (tx) => {
      for (const x of manifest.completedScenarioArtifacts) {
        const a = await tx.assessment.findUniqueOrThrow({
          where: { id: x.assessmentId },
          include: { runtime: true },
        });
        if (a.lifecycleState !== "COMPLETE") throw Error("Not completed");
        if (
          await tx.assessmentEvent.findUnique({
            where: { eventId: id(a.id + ":0") },
          })
        )
          continue;
        for (const [i, [fromState, toState, minutes]] of [
          ["PAUSED", "ACTIVE", 8],
          ["ACTIVE", "FINALIZING", 40],
          ["FINALIZING", "COMPLETE", 45],
        ].entries()) {
          const eventId = id(a.id + ":" + i),
            outboxMessageId = id("outbox:" + eventId),
            timestamp = new Date(
              new Date(a.createdAt).getTime() + minutes * 60000,
            ),
            payload = { fromState, toState, assessmentRevision: i + 2 };
          const event = {
            eventId,
            assessmentId: a.id,
            threadId: a.runtime.threadId,
            sequence: 7 + i,
            timestamp,
            actorType: "API",
            eventType: "ASSESSMENT_LIFECYCLE_CHANGED",
            payload,
            outboxMessageId,
          };
          const { outboxMessageId: unused, ...wire } = event;
          void unused;
          assessmentEventSchema.parse({
            ...wire,
            timestamp: timestamp.toISOString(),
          });
          events.push(event);
          outbox.push({
            id: outboxMessageId,
            aggregateType: "ASSESSMENT",
            aggregateId: a.id,
            eventType: "ASSESSMENT_LIFECYCLE_CHANGED",
            payload: { source: manifest.source, synthetic: true, eventId },
            status: "PUBLISHED",
            publishedAt: timestamp,
            createdAt: timestamp,
          });
        }
        await tx.assessmentRuntime.update({
          where: { assessmentId: a.id },
          data: { eventSequence: 9 },
        });
      }
      await tx.outboxMessage.createMany({ data: outbox });
      await tx.assessmentEvent.createMany({ data: events });
    },
    { timeout: 60000 },
  );
  manifest.completionLifecycleEvents = events.map((e) => e.eventId);
  writeFileSync(`${dir}/manifest.json`, JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify({ completionLifecycleEvents: events.length }));
} finally {
  await p.$disconnect();
}
