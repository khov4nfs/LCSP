import type { AssessmentMessages } from "../../types.ts";

export const enAssessment: AssessmentMessages = {
  // The comparison copy describes scope, verdicts, candidate factors and source digests.
  comparison: {
    title: "Assessment comparison",
    subtitle:
      "Compare rule verdicts and see which results share the same scope.",
    previousLabel: "Previous assessment",
    currentLabel: "Current assessment",
    compliantOf: "{compliant}/{total} compliant",
    commit: "Commit {commit}",
    ruleSet: "Rule set {version}",
    progressHeading: "Compliance across common rules",
    emptyProgress:
      "These reports have no common rules with applicable verdicts.",
    groupHeading: "Changes by rule group",
    ungrouped: "Ungrouped",
    improved: "Improved",
    regressed: "Regressed",
    issueRemains: "Issue remains",
    newRules: "New rules",
    removedRules: "Removed rules",
    notComparable: "Not comparable",
    rulesHeading: "Rule verdicts",
    // Verdict changes describe the recorded results without assigning a direction.
    verdictChanged: "Changed",
    verdictUnchanged: "Unchanged",
    // Group counts and rule details describe the same comparison presented in the summary.
    groupRuleCount: "Rules: {count}",
    ruleDetails: {
      // Navigation and missing cells belong to the inline comparison workspace.
      selectRule: "Select a rule to compare its results.",
      backToRules: "Back to rules",
      emptySection: "No information for this version.",
      // Keep applicability findings distinct from compliance outcomes in the run comparison.
      criteria: "Criterion results",
      applicability: "Applicability findings",
      notScored: "This rule does not apply, so its compliance criteria were not scored.",
      missingInformation: "Missing information",
      observedFacts: "Recorded facts",
      applicabilityFinding: {
        ESTABLISHED: "Established",
        REFUTED: "Refuted",
        NOT_ESTABLISHED: "Not established",
      },
      // An accepted decision can have been replaced since the comparison was loaded.
      liveLoadError: "Unable to load the accepted decision. Refresh the comparison if a newer decision was accepted.",
      close: "Close rule details",
      rule: "Rule",
      rationale: "Decision rationale",
      evidence: "Evidence",
      // Match the legal-basis section shown in the assessment result.
      citations: "Legal basis",
      evidenceLocationUnavailable: "Location unavailable",
      noEvidence: "No evidence recorded for this rule.",
      noCounterpart: "No corresponding rule in this version.",
      // Compact badge for a rule absent from one version.
      noCounterpartBadge: "No rule",
      noDecision: "No accepted decision for this rule.",
      unpublished:
        "Supporting details will be available after the final report is published.",
      loading: "Loading rule details…",
      loadError: "Unable to load this version’s report.",
      unavailable: "The pinned report has no details for this rule.",
    },
    progressBar:
      "{compliant} compliant, {nonCompliant} non-compliant, {other} with insufficient evidence",
    emptyRules: "No rule verdicts to display.",
    before: "Previous verdict",
    after: "Current verdict",
    pageLabel: "Page {page} of {total}",
    previousPage: "Previous page",
    nextPage: "Next page",
    transition: {
      IMPROVED: "Improved",
      REGRESSED: "Regressed",
      UNCHANGED: "Unchanged",
      NEW_RULE: "New rule",
      REMOVED_RULE: "Removed rule",
      NOT_COMPARABLE: "Not comparable",
    },
    detail: {
      ISSUE_REMAINS: "Issue remains",
      EVIDENCE_RESOLVED: "Evidence gap resolved",
      EVIDENCE_GAP: "Evidence gap",
    },
    reason: {
      NOT_RUN_BASE: "No accepted verdict in the previous report",
      NOT_RUN_TARGET: "No accepted verdict in the current report",
      APPLICABILITY_CHANGED: "Applicability changed",
      UNCERTAIN_VERDICT_SHIFT:
        "Shift between non-compliance and insufficient evidence",
      SPLIT_OR_MERGED: "Rules split or merged",
      LINEAGE_UNVERIFIED: "Rule links await administrator review",
    },
    relationship: {
      SPLIT: "Rule split",
      MERGED: "Rule merge",
      REPLACED: "Proposed replacement",
      UNCHANGED: "Same rule",
      MODIFIED: "Rule modified",
      NEW: "New rule",
      REMOVED: "Removed rule",
    },
    applicability: {
      BECAME_APPLICABLE: "Became applicable",
      BECAME_NOT_APPLICABLE: "Became not applicable",
    },
    verdict: {
      COMPLIANT: "Compliant",
      NON_COMPLIANT: "Non-compliant",
      INSUFFICIENT_EVIDENCE: "Insufficient evidence",
      NOT_APPLICABLE: "Not applicable",
      NOT_RUN: "Not run",
    },
    signal: {
      RULE_VERSION_CHANGED: "Rule version changed",
      RULE_CONTENT_CHANGED: "Rule content changed",
      LEGAL_REQUIREMENTS_CHANGED: "Legal requirements changed",
      LEGAL_CITATIONS_CHANGED: "Legal citations changed",
      REPLACED_VIA_LINEAGE: "Verified replacement",
    },
    factor: {
      REPOSITORY: "Repository",
      LEGAL_SOURCE: "Legal sources",
      RULE_SET: "Rule set",
      BUSINESS_FACTS: "Business facts",
      MODEL: "Model",
      INSTRUCTION: "Agent instructions",
    },
    factorState: {
      CHANGED: "Changed",
      UNCHANGED: "Unchanged",
      UNKNOWN: "Unknown",
    },
    attribution: {
      heading: "Possible factors",
      noCause:
        "Differences in these factors may help explain verdict changes. The available data does not establish causation.",
      sole: "{factor} is the only recorded factor that changed.",
    },
    scope: {
      heading: "Comparison scope",
      notEquivalent:
        "The reports use different or unconfirmed scopes. Percentages use only common rules with applicable verdicts.",
      onlyBase: "Only in the previous scope",
      onlyTarget: "Only in the current scope",
      differentRuleSet: "The assessments use different rule sets.",
    },
    statutoryNotice:
      "Compliance percentages do not replace the statutory risk classification.",
    lineage: {
      pending: "Rule links awaiting administrator review: {count}.",
    },
    digest: {
      label: "Report and comparison digests",
      previous: "Previous report",
      current: "Current report",
      lineage: "Rule lineage",
      comparison: "Comparison",
      unpublished: "Not yet published (live decisions)",
    },
    provisionalNotice:
      "Provisional comparison: one or both assessments do not have a published final report yet. Results reflect rule verdicts accepted so far; rules not yet evaluated appear as Not run.",
    refresh: "Refresh",
    sourceLive: "Live rule decisions (no final report yet)",
    sourceReport: "Published final report",
    selector: {
      heading: "Compare versions",
      baseLabel: "Base version",
      targetLabel: "Target version",
      placeholder: "Select an assessment",
      swap: "Swap",
      submit: "Compare selected",
      sameWarning: "Select two different assessments to compare.",
      emptyList: "No assessments available to compare yet.",
      openPicker: "Compare versions",
      pickerSubtitle:
        "Choose any two assessments—even while rules are still running—to compare their rule verdicts side by side.",
    },
    export: "Download JSON",
    compareAction: "Compare",
    loadError: "Could not load the assessment comparison.",
    unavailable:
      "Both assessments need a supported, published final report to compare.",
    loading: "Loading assessment comparison…",
    back: "Back to assessment",
    retry: "Try again",
  },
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
      description:
        "Choose whether to carry over valid rule results from the previous assessment or evaluate every selected rule again.",
      incremental: "Carry over valid results (Incremental)",
      incrementalHint:
        "Unchanged rules keep their accepted results from the previous version; only affected or unrun rules need re-evaluation.",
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
      runTimingHeading: "When to run affected rules",
      runTimingDeferredLabel: "Carry over valid results now, run affected rules later (Default)",
      runTimingDeferredBody:
        "Unchanged rules keep their previous results. Affected rules stay pending until you click to run them.",
      runTimingImmediateLabel: "Run affected rules immediately",
      runTimingImmediateBody:
        "Creates the new version and immediately starts evaluating all affected rules.",
    },
    origin: {
      heading: "Created from an earlier assessment",
      description: "{trigger}. Assessed as of {date}.",
      commitChange: "{repository}: {previous} to {target}",
      openOriginal: "Open the original report",
      deferredTitle: "Pending affected rules",
      deferredBody:
        "Valid results from the previous version have been carried over. Run the affected rules whenever you are ready.",
      runAffected: "Run affected rules",
      runningAffected: "Starting affected rules...",
      runAffectedError: "Could not start the affected rules. Please try again.",
      historyHeading: "Reassessments made from this assessment",
      historyItem: "{trigger}, {date}",
      historyOpen: "Open",
      triggers: {
        MANUAL_RERUN: "Run again with the same code and legal version",
        MANUAL_CODE_REASSESSMENT: "New code, same legal version",
        MANUAL_LEGAL_REASSESSMENT: "Same code, new legal version",
        MANUAL_CODE_AND_LEGAL_REASSESSMENT: "New code and new legal version",
        MONITORED_CODE_REASSESSMENT:
          "Monitoring detected new code, same legal version",
        MONITORED_LEGAL_REASSESSMENT:
          "Monitoring detected a new legal version, same code",
        MONITORED_CODE_AND_LEGAL_REASSESSMENT:
          "Monitoring detected new code and a new legal version",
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
      // Explain the separate recovery actions for stale law and pending review.
      legalProjectionChanged:
        "The legal basis changed. Preview the reassessment again.",
      reviewNotAcknowledged:
        "Acknowledge the rules excluded for legal review before confirming.",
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
