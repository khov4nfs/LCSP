import { ReassessmentWorkspace } from "@/features/assessment-reassessment/components/organisms/reassessment-workspace";

export default async function ReassessAssessmentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ReassessmentWorkspace assessmentId={id} />;
}
