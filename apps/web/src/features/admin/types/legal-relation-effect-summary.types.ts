/** How many auto-confirmed relations act on legal effect, wait for a date or are overruled by a manual status. */
export type LegalRelationEffectSummary = {
  acting: number;
  waitingForDate: number;
  blocked: number;
};
