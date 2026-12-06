import {describe,it,expect} from "@jest/globals";
import {reconciliationSettlementUsageSchema,reconciliationSettlementConfirmSchema} from "../src/billing/index.ts";
const usage={inputTokens:100,outputTokens:20,providerResponseId:"provider-record-1",auditRationale:"Verified from provider request logs"};
describe("Admin recovered usage evidence contracts",()=>{
 it("requires explicit primary buckets and proof while leaving unknown optional buckets absent",()=>{
  expect(reconciliationSettlementUsageSchema.parse(usage)).toEqual(usage);
  expect(reconciliationSettlementUsageSchema.safeParse({...usage,outputTokens:undefined}).success).toBe(false);
  expect(reconciliationSettlementUsageSchema.safeParse({...usage,providerResponseId:""}).success).toBe(false);
 });
 it.each([{inputTokens:-1},{outputTokens:1.5},{totalTokens:1},{cacheWriteTokens:5,cacheWrite5mTokens:6}])("rejects contradictory counts %s",change=>{
  expect(reconciliationSettlementUsageSchema.safeParse({...usage,...change}).success).toBe(false);
 });
 it.each([{walletId:"other"},{debitMode:"ON"},{rates:{input:1}},{adminReconciliation:{role:"ADMIN"}}])("rejects client-supplied authority %s",change=>{
  expect(reconciliationSettlementUsageSchema.safeParse({...usage,...change}).success).toBe(false);
 });
 it("requires an exact server preview identity for confirmation",()=>{
  expect(reconciliationSettlementConfirmSchema.safeParse(usage).success).toBe(false);
  expect(reconciliationSettlementConfirmSchema.parse({...usage,previewToken:"a".repeat(64)}).previewToken).toBe("a".repeat(64));
 });
});
