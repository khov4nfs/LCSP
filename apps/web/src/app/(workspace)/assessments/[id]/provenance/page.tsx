import { redirect } from "next/navigation";

/**
 * Figma 22 shows the provenance as the Source & evidence tab of the assessment (rule navigator beside the selected rule's
 * source material), so the old standalone route keeps working for existing links by landing on that tab.
 */
export default async function AssessmentProvenancePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/assessments/${encodeURIComponent(id)}?tab=source`);
}
