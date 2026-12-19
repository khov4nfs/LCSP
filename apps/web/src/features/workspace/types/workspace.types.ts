import type { AssessmentLifecycle } from "@lcsp/contracts/assessment";
import type { AuthUserRole } from "@lcsp/contracts/auth";
import type { MessageKey } from "@lcsp/i18n";

import { API_OUTCOME_KINDS } from "../../../lib/api/outcome-kinds.ts";

export type WorkspaceContext = {
  user: {
    id: string;
    display_name: string;
    role: AuthUserRole;
  };
};

export type AssessmentSummary = {
  id: string;
  name: string;
  lifecycle: AssessmentLifecycle | null;
  runtime: import("@lcsp/contracts/evidence").AssessmentRuntime | null;
  created_at: string;
  /**
   * Reassessment lineage projected by the API list. Each reassessment is stored as its own
   * Assessment row; these fields let the UI nest it as a version of its root. Absent = standalone.
   */
  root_assessment_id?: string;
  parent_assessment_id?: string | null;
  version_number?: number;
};

/** One assessment with all of its loaded versions (ascending), as shown in the sidebar. */
export type AssessmentVersionGroup = {
  rootId: string;
  /** Display title: the root's name, or the earliest loaded version's name without the marker. */
  title: string;
  versions: AssessmentSummary[];
  /** Newest version; the group's primary link opens it. */
  latest: AssessmentSummary;
};

type WorkspaceRedirectOutcome = {
  kind: typeof API_OUTCOME_KINDS.redirect;
  location: string;
};

type WorkspaceLoadedOutcome = {
  kind: typeof API_OUTCOME_KINDS.loaded;
  workspace: WorkspaceContext;
};

export type WorkspaceErrorOutcome = {
  kind: typeof API_OUTCOME_KINDS.error;
  titleKey: MessageKey;
  detailKey: MessageKey;
};

export type WorkspaceOutcome =
  WorkspaceLoadedOutcome | WorkspaceRedirectOutcome | WorkspaceErrorOutcome;

export type AssessmentsOutcome =
  | {
      kind: typeof API_OUTCOME_KINDS.loaded;
      assessments: AssessmentSummary[];
    }
  | WorkspaceErrorOutcome;
