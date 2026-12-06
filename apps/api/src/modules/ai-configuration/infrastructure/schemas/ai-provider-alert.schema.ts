import { z } from "zod";
// Email uses an allowlisted payload and escaped plaintext, never raw provider responses or credentials.
export const providerAlertSchema = z.object({
  connectionId: z.string(),
  connectionName: z.string().max(200),
  generation: z.string(),
  recipient: z.email(),
  configurationVersion: z.number().int(),
  checkedAt: z.iso.datetime(),
  usedPercent: z.number().finite().nonnegative(),
  remaining: z.string().nullable(),
  total: z.string().nullable(),
  expiresAt: z.iso.datetime().nullable(),
});
