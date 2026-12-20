import { Suspense } from "react";
import { AssessmentComparisonView } from "@/features/assessment-comparison/components/organisms/assessment-comparison-view";

// Preserve the ordering from the URL. The BFF checks the authenticated owner of both report pins.
export default async function CompareAssessmentsPage({
  params,
}: {
  params: Promise<{ id: string; targetId: string }>;
}) {
  const { id, targetId } = await params;
  // The selected rule is a client-side search parameter inside the same assessment pair.
  return (
    <Suspense>
      <AssessmentComparisonView baseId={id} targetId={targetId} />
    </Suspense>
  );
}
