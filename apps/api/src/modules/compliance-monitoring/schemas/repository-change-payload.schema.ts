import { z } from "zod";

/**
 * Payload of a REPOSITORY_VERSION_CHANGED event: for every changed repository the commit the baseline assessed and the
 * commit the branch head moved to.
 */
export const repositoryChangePayloadSchema = z.object({
  repositories: z.record(
    z.string(),
    z.object({ baseCommit: z.string(), targetCommit: z.string() }),
  ),
});
export type RepositoryChangePayload = z.infer<
  typeof repositoryChangePayloadSchema
>;
