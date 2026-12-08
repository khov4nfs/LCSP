import { redirect } from "next/navigation";
import { COMPLIANCE_RULE_SETS_ROUTE } from "@/features/admin/config/rule-set-diff";

export default async function ComplianceRuleSetGroupsRoute({
  params,
}: {
  params: Promise<{ ruleSetVersionId: string }>;
}) {
  const { ruleSetVersionId } = await params;
  // Saved group URLs use the same version page and its existing Admin access checks.
  redirect(
    `${COMPLIANCE_RULE_SETS_ROUTE}/${encodeURIComponent(ruleSetVersionId)}`,
  );
}
