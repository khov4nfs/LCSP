import { LegalDocumentReaderPage } from "@/features/legal-library/components/organisms/legal-document-reader-page";

export default async function LegalDocumentPage({
  params,
  searchParams,
}: {
  params: Promise<{ lawId: string }>;
  searchParams?: Promise<{ locator?: string; assessmentId?: string }>;
}) {
  const { lawId } = await params;
  const resolvedSearch = searchParams ? await searchParams : {};
  return (
    <LegalDocumentReaderPage
      key={`${lawId}::${resolvedSearch.locator ?? ""}::${resolvedSearch.assessmentId ?? ""}`}
      documentRowId={lawId}
      initialLocator={resolvedSearch.locator}
      assessmentId={resolvedSearch.assessmentId}
    />
  );
}
