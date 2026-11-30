/**
 * One source leaf the Admin ticked in the source picker.
 * Only identity and display scope are kept; the API recomposes text and citations on import.
 */
export interface SelectedProvisionItem {
  sourceVersionId: string;
  legalRuleId: string;
  locator: string;
  documentId: string;
  documentTitle: string;
}
