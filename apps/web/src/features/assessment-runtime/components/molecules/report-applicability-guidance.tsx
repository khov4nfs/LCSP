import {
  reportApplicabilityNote,
  type AssessmentReportV3Presentation,
} from "@lcsp/contracts/assessment-report";
import { revealHiddenText } from "@lcsp/contracts/shared";
import { resolveAppMessage } from "@/lib/i18n";
import { copy } from "../../utils/conversation-copy";

type ObligationGuidance = Pick<
  AssessmentReportV3Presentation["obligationDetails"][number],
  "applicabilityGuidance" | "conditions" | "qualifiers" | "exceptions"
>;

export function ReportApplicabilityGuidance({
  detail,
}: {
  detail: ObligationGuidance;
}) {
  // The report already lists the obligation and its sources. Show only scope
  // details and any authored note here to avoid exposing agent metadata.
  const note = reportApplicabilityNote(detail.applicabilityGuidance);
  const groups = [
    ["conditions", detail.conditions],
    ["qualifiers", detail.qualifiers],
    ["exceptions", detail.exceptions],
  ] as const;
  const populatedGroups = groups.filter(([, entries]) => entries?.length);
  if (!note && !populatedGroups.length) return null;

  return (
    <div className="space-y-2">
      <h4 className="text-xs text-muted-foreground">
        {copy("labels.applicabilityGuidance")}
      </h4>
      {note ? <p className="text-sm">{revealHiddenText(note)}</p> : null}
      {populatedGroups.map(([key, entries]) => (
        <div key={key} className="text-sm">
          <p className="font-medium">
            {resolveAppMessage(`pages.complianceRuleSets.catalog.${key}`)}
          </p>
          <ul className="list-disc pl-5">
            {[...new Set(entries)].map((entry) => (
              <li key={entry}>{revealHiddenText(entry)}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
