import { Query } from "@nestjs/cqrs";
export class PreviewBillingPaymentQuery extends Query<unknown> {
  constructor(
    public readonly paymentId: string,
    public readonly paymentCode: string,
    public readonly expectedVersion: number,
  ) {
    super();
  }
}
