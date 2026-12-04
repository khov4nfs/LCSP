import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../infrastructure/prisma/prisma.service.js";
import { AI_CONFIGURATION_ID } from "@lcsp/contracts/shared";
export type AiConfigurationRow = { version: number; data: unknown };
@Injectable()
export class AiConfigurationRepository {
  constructor(private readonly prisma: PrismaService) {}
  /**
   * Business purpose: Load the single system-owned AI configuration.
   * Business rules:
   * - No customer-owned credential record is read by this module.
   * Execution flow: 1. Select the fixed system id. 2. Return its version and encrypted data.
   * Failure cases:
   * - Missing configuration returns null; database failures propagate to the global filter.
   * Side effects:
   * - One read-only database query.
   */
  async read(): Promise<AiConfigurationRow | null> {
    // The fixed key scopes system settings separately from personal Git provider credentials.
    const rows = await this.prisma.$queryRaw<
      AiConfigurationRow[]
    >`SELECT version, data FROM "AiConfiguration" WHERE id=${AI_CONFIGURATION_ID}`;
    return rows[0] ?? null;
  }
  /**
   * Business purpose: Save encrypted AI settings without overwriting another Admin's concurrent edit.
   * Business rules:
   * - Version zero creates the row; later writes require the current version.
   * Execution flow: 1. Serialize encrypted data. 2. Insert or CAS update. 3. Return whether it won.
   * Failure cases:
   * - Stale versions return false and make no changes.
   * Side effects:
   * - One atomic insert/update; increments the configuration version on success.
   */
  async save(version: number, data: unknown): Promise<boolean> {
    // Compare-and-set prevents a stale form from replacing a newly saved API key or role mapping.
    const json = JSON.stringify(data);
    const count =
      version === 0
        ? await this.prisma
            .$executeRaw`INSERT INTO "AiConfiguration" (id,version,data) VALUES (${AI_CONFIGURATION_ID},1,${json}::jsonb) ON CONFLICT (id) DO NOTHING`
        : await this.prisma
            .$executeRaw`UPDATE "AiConfiguration" SET data=${json}::jsonb,version=version+1,"updatedAt"=clock_timestamp() WHERE id=${AI_CONFIGURATION_ID} AND version=${version}`;
    return count === 1;
  }
}
