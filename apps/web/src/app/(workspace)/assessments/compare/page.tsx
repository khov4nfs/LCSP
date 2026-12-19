import { ComparisonPickerView } from "@/features/assessment-comparison/components/organisms/comparison-picker-view";

// Standalone comparison picker so users can select any two assessments, even before reports are finalized.
export default async function ComparePickerPage({
  searchParams,
}: {
  searchParams?: Promise<{ baseId?: string; targetId?: string }>;
}) {
  const resolved = searchParams ? await searchParams : undefined;
  return (
    <ComparisonPickerView
      initialBaseId={resolved?.baseId ?? ""}
      initialTargetId={resolved?.targetId ?? ""}
    />
  );
}
