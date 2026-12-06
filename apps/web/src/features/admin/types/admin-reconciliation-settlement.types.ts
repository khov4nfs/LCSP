import type {BillingReconciliationCaseDetailResponse,ReconciliationSettlementUsage,ReconciliationSettlementPreview} from "@lcsp/contracts/billing";
export type ReconciliationUsageFieldsProps={detail:BillingReconciliationCaseDetailResponse};
export type ReconciliationSettlementFormProps=ReconciliationUsageFieldsProps & {onDone:()=>void};
export type ReconciliationSettlementReviewState={usage:ReconciliationSettlementUsage;quote:ReconciliationSettlementPreview};
export type ReconciliationSettlementReviewProps={preview:ReconciliationSettlementPreview;usage:ReconciliationSettlementUsage;pending:boolean;onBack:()=>void;onConfirm:()=>void};
