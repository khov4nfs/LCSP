import { ReassessmentWorkspace } from "@/features/assessment-reassessment/components/organisms/reassessment-workspace";
import { REASSESSMENT_PREFILL } from "@/features/assessment-reassessment/config/reassessment.config";

export default async function ReassessAssessmentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ revision?: string }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  return (
    <ReassessmentWorkspace
      assessmentId={id}
      prefillLatestCode={query.revision === REASSESSMENT_PREFILL.latest}
    />
  );
}
