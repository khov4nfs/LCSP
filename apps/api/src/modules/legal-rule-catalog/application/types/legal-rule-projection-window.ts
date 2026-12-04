// Why: List reads need an ordered, bounded rule window while selection and activation still require the complete catalog.
// How: Fetch only these IDs and restore their source order after the Prisma relation read.
// Invariant: The caller retains one RepeatableRead snapshot across all windows.
export type LegalRuleProjectionWindow = Readonly<{
  ruleIds: readonly string[];
}>;
