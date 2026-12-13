import type { AssessmentMessages } from "../../types.ts";

export const enAssessment: AssessmentMessages = {
  activity: {
    factAccepted: "Fact accepted",
    ruleInvestigationStarted: "Rule investigation started",
    rootStarted: "Assessment started",
    taskStarted: "Repository research started",
    taskFinished: "Repository research finished",
    modelStepCompleted: "Assessment reasoning completed",
    repositoryInspected: "Repository evidence inspected",
  },
  tracking: {
    reportReadyTitle: "Final Report available for {name}",
    reportReadyDescription: "Canonical compliance report is ready for download.",
    reassessmentRequiredTitle: "New commit detected for {name}",
    reassessmentRequiredDescription: "Repository has newer commit ({commit}) than assessed snapshot. Reassessment required.",
    outcomeCompletedTitle: "Assessment completed for {name}",
    outcomeCompletedDescription: "Evaluation completed across canonical rules.",
  },
  reassessment: {
    action: { open: "Reassess" },
    page: {
      title: "Reassess",
      subtitle:
        "Create a new assessment from “{name}”. The original assessment and its report stay unchanged.",
      back: "Back to report",
      loading: "Loading reassessment options",
      loadFailed: "The reassessment options could not be loaded.",
      retry: "Try again",
      notEligibleTitle: "This assessment cannot be reassessed yet",
      notEligibleBody:
        "You can reassess an assessment once it has finished. Return when its report is ready.",
    },
    base: {
      heading: "Original assessment",
      ruleSet: "Legal basis: version {version}",
      repository: "{repository}",
      commit: "Commit {commit}",
    },
    repositories: {
      heading: "Source code",
      description:
        "Choose which version of each repository to assess. The commit is fixed when you preview, so it will not move while you review.",
      sourceFolder: "Source folder: {path}",
      keep: "Keep the previous commit",
      keepHint: "Assess exactly the code that was assessed before.",
      branch: "Latest commit of a branch",
      branchHint: "Use the newest commit of the branch at the time of preview.",
      commit: "A specific commit",
      commitHint: "Enter the full commit id.",
      ref: "A tag or reference",
      refHint: "Use the commit a tag or reference points to.",
      branchLabel: "Branch name",
      commitLabel: "Commit id",
      refLabel: "Tag or reference",
      branchPlaceholder: "develop",
      commitPlaceholder: "40-character commit id",
      refPlaceholder: "v2.1.0",
    },
    legal: {
      heading: "Legal basis",
      description:
        "Choose which version of the legal rules to assess against. Results always say which version was used.",
      same: "Keep the previous legal version",
      sameHint: "Assess against version {version}, as before.",
      latest: "Latest approved version",
      latestHint: "Assess against version {version}, which is current today.",
      latestNone: "No current legal version is available right now.",
      specific: "An earlier legal version",
      specificHint:
        "Assess against a version that is no longer current. The report will state that it is not today's legal position.",
      specificLabel: "Legal version",
      specificPlaceholder: "Choose a version",
      specificNone: "No earlier legal version is available.",
      supersededOn: "Version {version}, replaced on {date}",
    },
    scope: {
      heading: "Assessment scope",
      description:
        "Choose which rules to assess. Rules that do not exist in the chosen legal version are listed before you confirm.",
      previous: "Rules assessed before",
      previousHint: "{count} rules from the previous assessment.",
      full: "All rules",
      fullHint: "Every rule of the chosen legal version.",
      custom: "Choose rules again",
      customHint: "Pick the rules to assess from the previous catalog.",
      searchLabel: "Search rules",
      searchPlaceholder: "Search by rule name",
      selectedCount: "{selected} of {total} rules selected",
      selectVisible: "Select shown rules",
      clearAll: "Clear selection",
      noMatch: "No rules match your search.",
      listLabel: "Rules to assess",
    },
    context: {
      heading: "Business context",
      description:
        "Your business answers decide which rules apply to you. Answers are always confirmed in the new assessment.",
      collect: "Collect again",
      collectHint: "Answer the business questions again from scratch.",
      confirm: "Review earlier answers",
      confirmHint:
        "Earlier answers are offered as suggestions. Nothing is accepted until you confirm it in the new assessment.",
    },
    execution: {
      heading: "Type of run",
      full: "Full assessment",
      fullHint:
        "Every selected rule is assessed again. Earlier decisions are not reused across versions.",
    },
    actions: {
      preview: "Preview reassessment",
      previewing: "Preparing preview",
      edit: "Change selection",
      confirm: "Start reassessment",
      confirming: "Starting reassessment",
      openAssessment: "Open the new assessment",
    },
    review: {
      heading: "Review before you start",
      description:
        "This is exactly what will be assessed. Starting creates a new assessment and uses your balance.",
      repositoriesHeading: "Source code",
      changed: "Changed",
      unchanged: "Unchanged",
      previousCommit: "Before",
      newCommit: "After",
      legalHeading: "Legal basis",
      ruleSet: "Legal version {version}",
      evaluationDate: "Assessed as of {date}",
      historicalTitle: "Earlier legal version",
      historicalBody:
        "This reassessment uses a legal version that is no longer current. Its report describes compliance under that version and does not represent today's legal position.",
      scopeHeading: "Rules",
      ruleCount: "{count} rules will be assessed",
      versionChanged: "{count} of them changed wording in this legal version.",
      fullRun: "Every rule is assessed again; earlier decisions are not reused.",
      unmappedHeading: "Rules that need your attention",
      unmappedBody:
        "These rules do not exist in the chosen legal version, so they will not be assessed. Confirm that you understand before starting.",
      unmappedItem: "{rule} (earlier version {version})",
      acknowledgeAll: "I understand these rules will not be assessed",
      contextHeading: "Earlier business answers",
      contextBody:
        "{count} earlier answers will be offered as suggestions in the new assessment. You still confirm each one there.",
      expires: "This preview is valid until {time}.",
    },
    origin: {
      heading: "Created from an earlier assessment",
      description: "{trigger}. Assessed as of {date}.",
      commitChange: "{repository}: {previous} to {target}",
      openOriginal: "Open the original report",
      historyHeading: "Reassessments made from this assessment",
      historyItem: "{trigger}, {date}",
      historyOpen: "Open",
      triggers: {
        MANUAL_RERUN: "Run again with the same code and legal version",
        MANUAL_CODE_REASSESSMENT: "New code, same legal version",
        MANUAL_LEGAL_REASSESSMENT: "Same code, new legal version",
        MANUAL_CODE_AND_LEGAL_REASSESSMENT: "New code and new legal version",
      },
    },
    result: {
      failedTitle: "The new assessment was created but could not start",
      failedBody:
        "Open the new assessment to see its state. If you need to try again, start a new reassessment.",
    },
    errors: {
      revisionRequired: "Enter a branch name, commit or tag.",
      commitInvalid: "Enter the full commit id (40 characters or more).",
      ruleSetRequired: "Choose a legal version.",
      rulesRequired: "Select at least one rule.",
      baseNotEligible:
        "This assessment cannot be reassessed until it has finished.",
      accessLost:
        "Access to the repository is no longer available. Reconnect it and try again.",
      revisionNotResolvable:
        "That version of the code could not be found. Check the name and try again.",
      ruleSetNotAdmitted:
        "That legal version cannot be used for an assessment. Choose another one.",
      planExpired: "This preview has expired. Preview again to continue.",
      planNotFound: "This preview could not be found. Preview again to continue.",
      planChanged: "This preview changed. Preview again to continue.",
      unmappedNotAcknowledged:
        "Confirm that you understand which rules will not be assessed.",
      conflict:
        "This request was already used for a different reassessment. Preview again to continue.",
      paymentRequired:
        "Your balance is too low to start an assessment. Add credit and try again.",
      invalidRequest: "The selection is not valid. Review it and try again.",
      generic: "Something went wrong. Try again in a moment.",
    },
  },
};
