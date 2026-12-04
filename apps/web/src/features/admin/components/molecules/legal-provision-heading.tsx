import { useLegalSourceChunkPageQuery } from "@/lib/api/legal-source-queries";
import { formatLocator } from "../../utils/legal-rule-formatter";

export function LegalProvisionHeading({ versionId, documentRowId, locator, title, digest }: {
  versionId: string;
  documentRowId: string;
  locator?: string;
  title: string;
  digest?: string;
}) {
  const query = useLegalSourceChunkPageQuery({
    versionId,
    documentRowId: locator ? documentRowId : "",
    locator,
    page: 1,
    pageSize: 1,
  });
  // Only the matching source supplies a legal article heading. The rule title names the obligation.
  const chunk = query.isSuccess ? query.data.items.find((item) =>
    item.locator === locator && (!digest || item.contentSha256 === digest)
  ) : undefined;
  const articleTitle = chunk?.hierarchy.articleTitle;
  const parts = locator?.split("::") ?? [];
  return (
    <div className="space-y-1 wrap-break-word">
      {parts.map((part, index) => (
        <p key={part} className={index ? "pl-3 text-sm font-medium" : "text-sm font-semibold text-primary"}>
          {formatLocator(part)}
          {part.startsWith("art-") && typeof articleTitle === "string" && articleTitle.trim() ? ` — ${articleTitle}` : null}
        </p>
      ))}
      <p className={parts.length > 1 ? "pl-3 font-medium" : "font-medium"}>{title}</p>
    </div>
  );
}
