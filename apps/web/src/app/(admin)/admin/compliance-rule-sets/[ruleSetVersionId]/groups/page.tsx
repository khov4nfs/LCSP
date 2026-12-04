import { ComplianceRuleSetGroupsPage } from "@/features/admin/components/organisms/compliance-rule-set-groups-page";

export default async function ComplianceRuleSetGroupsRoute({
  params,
}: {
  params: Promise<{ ruleSetVersionId: string }>;
}) {
  const { ruleSetVersionId } = await params;
  return <ComplianceRuleSetGroupsPage ruleSetVersionId={ruleSetVersionId} />;
}
