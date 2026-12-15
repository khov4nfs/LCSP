export const enLegalRuleCatalog = {
  title: "Build a Preparation Rule Set",
  catalog: "Legal Rule catalog",
  chooseCatalog: "Choose a catalog",
  // Catalog creation now imports the rules from the chosen version.
  emptyCatalog:
    "No Legal Rule catalog is available. Create a catalog to continue.",
  createCatalog: "Create catalog",
  // Prefix of the suggested catalog name; the form appends the next free number ("Catalog 1", "Catalog 2", ...).
  catalogNamePrefix: "Catalog",
  createCatalogDescription:
    "Choose a legal source version. All eligible rules from that version will be added to the new catalog.",
  catalogSourceIneligible:
    "Choose a source version with completed documents and eligible rules. Published versions also need a validated index.",
  catalogSourceTooLarge:
    "This source version has more eligible rules than a catalog can hold. Choose another version.",
  version: "Catalog version",
  sourceId: "Chunked Legal Source version ID",
  sourceIdHelp:
    "Paste the Legal Source Version ID (UUID). You can copy this ID from the Version Summary card in Legal Sources.",
  create: "Create",
  addRule: "Add Legal Rule",
  manualAddRule: "Add rule manually",
  editRule: "Edit Legal Rule",
  ruleId: "Stable Legal Rule ID",
  ruleTitle: "Rule title",
  ruleDescription: "Rule description",
  citations: "Citation locators",
  citationHelp:
    "One document ID and exact locator per line, separated by |. References must resolve inside this catalog's indexed source.",
  save: "Save rule",
  saved: "Rule saved",
  search: "Search rules",
  // File controls filter the catalog by the source documents it cites.
  // Tabs and selection confirmation identify the legal document by its title.
  filterBySourceFile: "Source document",
  // Distinguish actions across the catalog from actions in one document.
  catalogWideActions: "All source documents",
  catalogPreparationHeading: "Rule preparation",
  catalogActivationHeading: "Result activation",
  catalogPrepareAction: "Prepare",
  catalogActivateAction: "Activate",
  catalogSelectedCount: "{count} selected",
  // The mode switch decides whether the list is used to prepare rules or to activate prepared results.
  workflowMode: "Workflow step",
  // One checkbox above the document list selects every document at once.
  selectAllDocuments: "Select all documents",
  allDocumentsSelected: "All documents selected",
  allDocumentsSelectedHint:
    "Every document is selected. To choose individual documents, clear \"Select all documents\" in the list on the left.",
  clearCatalogRules: "Clear whole-catalog rule selection",
  clearCatalogPreparedRules: "Clear whole-catalog result selection",
  prepareCatalogSelection: "Prepare selected rules across documents",
  activateCatalogSelection: "Activate selected results across documents",
  status: "Preparation state",
  allStates: "All",
  filterIneligible: "Ineligible",
  preparedWithAssessmentRules: "Eligible",
  assessmentRuleCount: "Assessment Rules",
  selectForActivation: "Select for activation",
  // Entry point to select prepared results before publishing.
  activateSelectedAssessmentRules: "Activate selected Assessment Rules",
  activationSelectedCount: "Selected prepared results",
  activateConfirmTitle: "Activate selected Assessment Rules?",
  activateConfirmDescription:
    "These selected persisted results will form the next ACTIVE Rule Set and replace the current one, if present.",
  activateConfirmImpact:
    "The new Rule Set contains only Assessment Rules from these selected results. Existing Assessments keep their pinned version; new Assessments use the replacement.",
  currentActiveRuleCount: "Assessment Rules in the current ACTIVE Rule Set",
  noActiveRuleSet: "No ACTIVE Rule Set is currently published",
  activating: "Activating",
  activationSuccess: "Selected rules are now in ACTIVE Rule Set",
  empty: "No rules match these filters.",
  emptyCatalogRulesTitle: "This catalog has no rules yet",
  emptyCatalogRules:
    "Create a catalog from a source version to import its eligible rules.",
  browseSourceDocuments: "Pick rules from source documents",
  sourcePickerTitle: "Select Legal Rules from source documents",
  sourcePickerDescription:
    "Select eligible legal leaves and review their composed Article, Clause, and Point context before importing.",
  documentsInSource: "Document files",
  provisionsInFile: "Provisions / rules in file",
  selectAllInDocument: "Select all",
  selectingAllInDocument: "Selecting",
  selectAllInDocumentFailed: "Could not load this file's provisions. Please try again.",
  provisionsAlreadyInCatalog: "provisions already in the catalog (hidden)",
  allProvisionsAlreadyInCatalog:
    "Every eligible provision in this file is already in the catalog.",
  addingRulesProgress: "Adding",
  deselectAll: "Deselect all",
  selectedProvisionsCount: "Selected provisions",
  addSelectedRulesToCatalog: "Add selected rules to catalog",
  noDocumentsInSource: "No documents found in this legal source.",
  noChunksInDocument: "No provisions indexed for this document.",
  noEligibleEffectiveProvisions:
    "Provisions are indexed, but none currently have a source-backed EFFECTIVE status.",
  sourceEffectNotEligibleNotice:
    "Chunks with UNKNOWN, REPEALED, or FUTURE status remain in Legal Source but cannot be imported. If an authoritative source confirms a status, update its legal-effect metadata and source reference in a DRAFT version.",
  eligibleLeafProvisions: "eligible provisions",
  compositionPreview: "Composed legal context",
  // Reference previews distinguish confirmed excerpts from uncertain targets.
  referenceContext: "Referenced provisions",
  referenceAmbiguous: "Several provisions match this reference.",
  referenceUnresolved: "The referenced provision could not be identified.",
  referenceMissingInstrument: "Please provide the referenced document: {instrument}",
  // Identify the original source as the document containing the reference.
  referenceOrigin: "Document containing the reference",
  referenceOpenSource: "Open source document",
  referenceTruncated: "Excerpt shortened.",
  articleLevel: "Article",
  clauseLevel: "Clause",
  pointLevel: "Point",
  unresolvedContentNotice:
    "Some source text could not be classified and remains available for legal review.",
  selectedDocumentFiles: "documents",
  sourceSelectLabel: "Legal source",
  chooseSource: "Choose legal source",
  importSuccess: "Successfully added rules to catalog.",
  importing: "Adding rules to catalog",
  selectedFromFiles: "Selected rules across files",
  selectFileToViewProvisions:
    "Select a document file from the left list to view its provisions.",
  autoCreateCatalog: "Create catalog for this source",
  selectRule: "Select rule",
  selectAll: "Select all matching eligible rules",
  clear: "Clear selection",
  selected: "Selected rules",
  acrossPages:
    "Selection is retained across pages and filters. Only clearing it or changing catalogs changes its scope.",
  prepare: "Prepare selected rules",
  previous: "Previous page",
  next: "Next page",
  page: "Page",
  total: "Matching rules",
  eligible: "Eligible rules",
  confirm: "Confirm preparation",
  confirmCount: "Number of selected rules",
  confirmScope: "Persisted selection scope",
  // Batch confirmation explains revision history and shared in-flight work.
  confirmDescription:
    "Preparation creates new versions for the selected rules. Prior results stay available in history. If a rule is already being processed with the same inputs, its existing run is reused.",
  cancel: "Cancel",
  error:
    "The request failed. Refresh the catalog and retry; stale selections must be cleared and selected again.",
  versionExists:
    "A catalog with this version name already exists. Choose a different name, or delete the existing catalog first.",
  loading: "Loading",
  noSelection: "Choose at least one eligible rule to continue.",
  batch: "Prepared Rule Set",
  selectedCount: "Selected",
  preparedCount: "Prepared",
  failedCount: "Failed / interrupted",
  skippedCount: "Reused / already in progress",
  complete: "Preparation finished",
  partial: "Preparation in progress",
  retryFailed: "Retry failed or interrupted rules",
  outcomeNotice:
    "Prepared means a result was generated. It does not mean applicable, compliant, approved or assessment-ready.",
  viewResult: "View result",
  regenerate: "Re-analyze this rule",
  regenerateDescription:
    "Run only this rule with fresh runtime instructions. Previous results remain inspectable.",
  samePins: "Keep previous catalog and source snapshot",
  latestPins: "Explicitly use latest catalog/source inputs",
  current: "Current result",
  latestAttempt: "Latest attempt",
  loadOlder: "Load older results",
  revision: "Result revision",
  compare: "Compare with previous result",
  noComparison: "No comparison",
  noResult: "No successful result has been recorded yet.",
  instruction: "Instruction revision / fingerprint",
  sourcePins: "Catalog / source pins",
  runId: "Preparation run ID",
  initiatedBy: "Initiated by",
  timestamp: "Created / completed",
  analysis: "Analysis",
  requirements: "Generated Legal Requirements",
  assessmentRules: "Generated Assessment Rules",
  conditions: "Applicability conditions",
  qualifiers: "Qualifiers",
  exceptions: "Exceptions",
  criteria: "Assessment criteria",
  investigationGoals: "Investigation goals",
  requiredEvidence: "Required evidence",
  unresolvedConditions: "Unresolved conditions",
  nonRepositoryDuty: "Non-repository duty",
  activity: "Run Activity",
  noActivity: "No activity recorded yet.",
  model: "Model",
  tokens: "Tokens",
  stop: "Cancel this rule",
  sourceRead: "Pinned source chunks",
  showInstructions: "Exact instruction content",
  failure: "Failure code",
  close: "Close",
  backToRuleList: "Back to rules",
  chooseRevision: "Choose result revision",
  required: "This field is required.",
  invalidCitation: "Enter documentId|locator on each nonempty line.",
  invalidSource: "Enter a valid Legal Source version UUID.",
  state_NOT_PREPARED: "Not yet prepared",
  state_PREPARED: "Prepared",
  state_NO_ASSESSMENT_RULE: "No Assessment Rule",
  noAssessmentRuleGenerated: "Analysis completed without generating an Assessment Rule.",
  state_FAILED: "Failed",
  state_RUNNING: "In progress",
  state_STALE: "Stale inputs",
  state_INELIGIBLE: "Ineligible",
  reason_SOURCE_UNAVAILABLE:
    "The source version is unavailable or not activated.",
  reason_INDEX_UNAVAILABLE: "Source chunking/index validation is incomplete.",
  reason_CITATION_INVALID:
    "A required citation is missing, invalid or not currently effective.",
  reason_CATALOG_EMPTY: "This catalog has no authored rules.",
  // Shortened menu action label to match Vietnamese compact menu item layout.
  deleteCatalog: "Delete",
  deleteCatalogTitle: "Delete Legal Rule catalog",
  deleteCatalogDescription:
    "Are you sure you want to delete this catalog? All authored rules, selections, and preparation results within this catalog will be permanently deleted. This action cannot be undone.",
  deleteCatalogConfirm: "Delete catalog permanently",
  deleteCatalogSuccess: "Catalog deleted successfully.",
  deleteCatalogConflict:
    "Cannot delete catalog while preparation runs are active or queued.",
  guidance: "Guidance",
  providerLabel: "Provider",
  errorClassLabel: "Error type",
  failureDetailsTitle: "Rule preparation failed",
  failureDetailsHelp: "Detailed failure breakdown for this revision attempt.",
  failureCredentialTitle: "API Authentication / Credential Error",
  failureCredentialDesc:
    "Could not connect or authenticate with the AI model provider. The API key or credentials are missing, invalid, or expired.",
  failureCredentialGuidance:
    "Check provider API key environment configuration on the server or contact system administrator.",
  failureConnectionTitle: "AI Provider Connection Error",
  failureConnectionDesc:
    "The server failed to establish a network connection to the AI provider endpoint within the deadline.",
  failureConnectionGuidance:
    "Check network connectivity or retry analyzing this rule after a brief moment.",
  failureRateLimitTitle: "Rate Limit / Quota Exceeded",
  failureRateLimitDesc:
    "The AI provider account temporarily hit its request rate limit or token quota was exhausted.",
  failureRateLimitGuidance:
    "Please wait a few minutes before retrying, or check provider account quota balance.",
  failureTimeoutTitle: "AI Model Response Timeout",
  failureTimeoutDesc:
    "The AI model did not produce an initial response before the configured deadline.",
  failureTimeoutGuidance:
    "Try regenerating this rule, or adjust model timeout limits in configuration.",
  failureSchemaTitle: "Structured Output Error",
  failureSchemaDesc:
    "The model output did not conform to the expected compliance rule schema or was missing structured content.",
  failureSchemaGuidance:
    "Try regenerating this rule to prompt the model to generate valid schema output.",
  failureBudgetTitle: "Execution Budget Exceeded",
  failureBudgetDesc:
    "The rule preparation process exceeded its allocated model-call or token budget.",
  failureBudgetGuidance:
    "Check agent run budget settings or re-run with fewer iterations.",
  failureSourceTitle: "Legal Source Ineligible",
  failureSourceDesc:
    "The source document is not fully indexed, unavailable, or cited provisions are not effective.",
  failureSourceGuidance:
    "Check legal source indexing status in the Legal Sources module.",
  failureCitationTitle: "Invalid Legal Citation",
  failureCitationDesc:
    "Required citations are missing or do not match indexed source provisions.",
  failureCitationGuidance:
    "Review citations in the rule authoring panel and ensure valid locator references.",
  failureRuleRejectedTitle: "Assessment Rule not accepted",
  failureRuleRejectedDesc: "The generated draft did not meet the requirements for a valid Assessment Rule. No Assessment Rule was accepted from this attempt.",
  failureRuleRejectedGuidance: "Review the legal provision and its source context before re-analyzing.",
  failureRejectedSourceGuidance: "The draft did not correctly bind its legal source references. Review the cited provisions.",
  failureRejectedBindingGuidance: "The draft did not correctly link an assessable legal requirement to its criteria. Review whether the provision has a system-verifiable aspect.",
  failureRejectedApplicabilityGuidance: "The draft did not establish source-supported applicability conditions.",
  failureRejectedStructureGuidance: "The draft did not meet structural or identity requirements. This does not establish that the provision is non-assessable.",
  failureLegalReviewTitle: "Legal review required",
  failureLegalReviewDesc: "The legal scope could not be established sufficiently to prepare an Assessment Rule.",
  failureLegalReviewGuidance: "Review the legal provision and supporting source context before proceeding.",
  failureGenericTitle: "Rule Preparation Encountered An Error",
  failureGenericDesc:
    "Preparation did not complete successfully. The specific cause has not been established.",
  failureGenericGuidance:
    "Click 'Regenerate this rule' to retry or inspect run activity logs below.",
  // Shortened catalog menu action labels to stay single-line beside their icons.
  importAssessmentRules: "Import",
  exportStructure: "Export",
  exportingStructure: "Exporting",
  importDialogTitle: "Import Assessment Rules",
  importDialogDescription:
    "Upload one or more Assessment Rule Import v1 documents authored for this catalog. Check them first; nothing is written until you confirm. Imported results are only prepared — activate them separately.",
  importFiles: "Import documents (.json)",
  importNoFiles: "Choose at least one JSON document.",
  importTooManyFiles: "Choose at most 32 documents at a time.",
  importSelfAttest: "Self-attest that I reviewed these rules (no second reviewer)",
  importSelfAttestHelp:
    "Use this when you are an Admin who has reviewed the content of these files. It replaces the independent reviewer step for rules whose scope was never reviewed by someone else, and it is recorded in the audit log under your name.",
  importSelfAttestReason: "Reason for self-attestation",
  importSelfAttestReasonRequired: "Enter the reason for self-attestation.",
  importSelfAttestReasonTooLong: "The reason can be at most 2000 characters.",
  importFileInvalidJson: "Not valid JSON.",
  importFileInvalidDocument:
    "Does not match the Assessment Rule Import v1 format.",
  importFileWrongCatalog: "Targets a different catalog than the one selected.",
  importFileStaleRevision:
    "The catalog revision changed after this document was authored. Export again and re-author it.",
  importFileReady: "Ready to check",
  importItems: "Items",
  importExcluded: "Excluded",
  importCheck: "Check (dry run)",
  importChecking: "Checking",
  importConfirm: "Import",
  importRunning: "Importing",
  importClose: "Close",
  importCheckPassed: "Check passed. Review the summary, then import.",
  importCheckFailed:
    "The check found problems. Fix the documents and check again.",
  importDone:
    "Import finished. Select the prepared rules and activate them to publish.",
  importWouldRecord: "Would record",
  importRecorded: "Recorded",
  importUnmatched: "Skipped, not found with identical text in this catalog",
  importUnmatchedNotInCatalog: "not added to the catalog",
  importUnmatchedTextChanged: "legal text differs",
  importUnmatchedAmbiguous: "cannot tell rules apart",
  importReplayed: "Unchanged",
  importErrorStale:
    "The catalog or its source changed. Export again and re-author the document.",
  importErrorConflict:
    "A rule in this document is still being prepared. Try again when its run finishes.",
  importErrorInvalid: "The server rejected the document.",
  importIssueOutputInvalid: "Check the document structure and try again.",
  importIssueSourceReferenceInvalid:
    "A cited source does not match the selected Legal Source version.",
  importIssueRequirementLinkInvalid:
    "An Assessment Rule refers to a missing or non-assessable legal requirement.",
  importIssueIdentityInvalid:
    "A rule identifier is duplicated or does not belong to the selected Legal Rule.",
  importIssueApplicabilityInvalid:
    "Review the legal requirement's applicability conditions.",
  importErrorIneligible:
    "A rule in this document is not eligible for preparation.",
  importErrorNotFound: "A rule in this document is not in this catalog.",
  importErrorGeneric: "The import request failed.",
  scopeAuthAction: "Scope Review",
  scopeAuthTitle: "Semantic Scope Authorization",
  scopeAuthDescription:
    "Inspect, approve, or revoke a source-backed semantic scope decision for this Legal Rule.",
  scopeAuthKeyLabel: "Scope Key (64-hex)",
  scopeAuthLoad: "Load Candidate",
  scopeAuthStateLabel: "Review State",
  scopeAuthRevisionLabel: "Revision",
  scopeAuthAuthorLabel: "Submitted By",
  scopeAuthReviewerLabel: "Approved By",
  scopeAuthApproveConfirm:
    "I have independently verified this legal interpretation against the pinned source citations.",
  scopeAuthApproveAction: "Approve Authorization",
  scopeAuthRevokeReasonLabel: "Revocation Reason",
  scopeAuthRevokeConfirm:
    "Confirm revoking this approved authorization for future publications.",
  scopeAuthRevokeAction: "Revoke Authorization",
  scopeAuthError: "Scope authorization action failed.",
  scopeAuthSuccess: "Scope authorization updated.",
  scopeAuthCitationsTitle: "Pinned Legal Source Citations",
  scopeAuthRequirementsTitle: "Legal Requirements & Operative Propositions",
  scopeAuthDecisionsTitle: "Legal Classification",
  scopeAuthRulesTitle: "Assessment Rules & Criteria",
  scopeAuthDigestLabel: "Decision Digest",
  scopeAuthStageLabel: "Classification",
  scopeAuthDeliverableLabel: "Technical Deliverable",
  scopeAuthRationaleLabel: "Rationale",
  scopeAuthActorLabel: "Actor",
  scopeAuthModalityLabel: "Modality",
  scopeAuthActionLabel: "Obligation",
  scopeAuthSubmitCandidateAction: "Submit Draft for Legal Review",
  scopeAuthRegenerateAction: "Regenerate Rule",
  importPipelineTitle: "Import and activation",
  importStep1: "1 · Check JSON, source and legal review",
  importStep2: "2 · Import prepared results",
  importStep3: "3 · Explicit Rule Set activation",
  importStepNotChecked: "Not checked",
  importStepPassed: "Passed",
  importStepFailed: "Failed",
  importStepReady: "Ready",
  importStepBlocked: "Blocked",
  importStepNotImported: "Not imported",
  importStepPrepared: "Prepared",
  importStepNotActive: "Not active",
  importStepActive: "Active",
  importHeroSelectedCatalog: "Selected catalog",
  importHeroJsonReady: "JSON file ready",
  importHeroReadyToImport: "Ready to import",
  importHeroCheckFailed: "Check failed",
  importHeroImportedSummary: "Prepared results ready",
  importHeroConfirmActivation: "Confirm Rule Set activation",
  importHeroActivated: "Rule Set activated",
  importChangeFiles: "Change files",
  importReviewActivation: "Review activation",
  importBackToCatalog: "Back to catalog",
  importConfirmActivation: "Confirm activation",
  importCancelActivation: "Cancel",
  importActivationNotice:
    "The new version becomes ACTIVE only after server confirmation. Prior versions and active assessment pins remain unchanged.",
  importActivatedSummary:
    "The new Rule Set is now ACTIVE for new assessments. Existing assessment pins remain unchanged.",
  importNoActivatableRules:
    "No imported rule returned persisted Assessment Rules eligible for activation.",
  batchCancelRun: "Cancel run",
  batchCancellingRun: "Cancelling",
  batchCancelError:
    "Could not cancel this rule run. Refresh to check its server state.",
  attemptHistoryTitle: "Attempt history",
  attemptLabel: "Attempt",
  currentPreparedRuleLabel: "Current prepared rule",
  existingResultPreserved:
    "Existing prepared result remains preserved until a replacement is reviewed and accepted.",
  regenerationRequestedTitle: "Regeneration requested",
  regenerationRequestedDescription:
    "A new preparation attempt has been queued for this rule without modifying existing accepted results.",
  openBatchRun: "View preparation batch",
  inspectAttempt: "Inspect attempt",
  activateCurrentActiveLabel: "Current active Rule Set",
  importFileDuplicate:
    "Duplicate file selected; remove duplicate entries before continuing.",
  importSelectAllEligible: "Select all eligible",
  importClearSelection: "Clear selection",
  importSelectedForActivation:
    "Selected results for activation: {selected} / {eligible} eligible",
  importExcludedFromActivation: "Excluded / ineligible items",
  importNoSelectionError:
    "Select at least one eligible imported result before reviewing activation.",
  importPartialTitle: "Partial multi-file import completed",
  importPartialNotice:
    "Each document is committed sequentially. {committed} document(s) persisted on the server before this error; remaining files were stopped without rolling back earlier commits.",
  importStaleCheckTitle: "Dry-run check is out of date",
  importStaleCheckDescription:
    "The live catalog revision, files, or self-attestation changed since checking. Re-run Check JSON before importing.",
  importStaleActivationTitle: "Catalog state changed before confirmation",
  importStaleActivationDescription:
    "The live catalog revision or active Rule Set version changed after opening activation review. Close and re-verify before activating.",
  importPinnedCatalogLabel: "Pinned revision",
  importProvenanceBadgeOfficial: "Official Vietnamese Công báo source",
  importProvenanceBadgeWarning: "Non-official / unverified source provenance",
  importNoAgentExecutionNote:
    "JSON import stores prepared rules only; no preparation agent runs and activation always stays an explicit step.",
  workflowStaleActivationNotice:
    "The catalog revision, active Rule Set, or selected rule results changed while confirming activation. Return to the catalog and review selection again.",
  batchCancelConfirmTitle: "Cancel this rule preparation run?",
  batchCancelConfirmDescription:
    "Cancelling requests a clean stop for this rule run while preserving already completed rule outputs.",
  batchCancelConfirmAction: "Confirm cancel run",
  batchCancelDismissAction: "Keep running",
  resultOverviewTab: "Overview & criteria",
  resultLegalReviewTab: "Legal comparison",
  resultHistoricalScopeTab: "Historical scope record",
  resultLegalComparisonTitle: "Prepared Legal Rule Review",
  resultLegalComparisonDescription:
    "Compare pinned Vietnamese legal source citations side-by-side against prepared requirements and technical criteria.",
  resultHistoricalScopeReadonlyNote:
    "Development only is the fixed canonical LCSP business scope (LCSP-424). Routine standalone Scope Review workflows are retired; this read-only inspector shows historical authorization records retained on this rule.",
  resultNoHistoricalScopeRecord:
    "No historical scope authorization record exists for this Legal Rule.",
  resultRegenerationQueuedBadge: "Attempt {attempt} · Queued",
  resultAcceptedResultSubtitle:
    "Current accepted result remains preserved and immutable while the queued regeneration attempt runs.",
  resultUnsupportedDecisionNotice:
    "Standalone rule-level Reject / Request changes endpoints are not active in M19. Regenerate this rule or resolve independent grouping reviews instead.",
  importCandidateEligible: "Eligible",
  importCandidateIneligible: "Not eligible",
  importCandidateZeroRules: "0 assessment rules",
  provisionsCount: "{count} provisions",
  scopeAuthStates: {
    DRAFT: "Draft",
    APPROVED: "Approved",
    REJECTED: "Rejected",
  },
  scopeAuthStages: {
    DEVELOPMENT: "Development",
    NON_DEVELOPMENT: "Non-development",
    LEGAL_REVIEW_REQUIRED: "Legal review required",
  },
  scopeAuthModalities: {
    OBLIGATION: "Obligation",
    PROHIBITION: "Prohibition",
    PERMISSION: "Permission",
    MUST: "Must",
    MUST_NOT: "Must not",
    MAY: "May",
  },
  carryForward: {
    action: "Carry forward rules",
    title: "Carry forward prepared rules",
    description:
      "Bring the rules already prepared for an earlier Legal Source Version onto this catalog. Only rules whose cited provisions did not change are carried; the others are listed so you can prepare them again.",
    baseLabel: "Earlier catalog",
    basePlaceholder: "Choose the catalog to carry from",
    baseRequired: "Choose the earlier catalog.",
    noBase: "There is no other catalog to carry rules from.",
    confirmLabel:
      "I confirm that these unchanged rules still apply to this source",
    confirmHelp:
      "Carried rules need fresh approval for this source. Your confirmation and reason are kept in the audit trail.",
    reasonLabel: "Reason for your confirmation",
    reasonRequired: "Give a reason for your confirmation.",
    check: "Check",
    checking: "Checking",
    run: "Carry forward",
    running: "Carrying forward",
    close: "Close",
    previewNotice: "Preview only. Nothing has been recorded.",
    doneNotice:
      "Carry-forward recorded. Review the rules and publish them from this catalog as usual.",
    failure:
      "The carry-forward could not be completed. Check that this catalog belongs to a draft source and that you confirmed the rules, then try again.",
    resultsHeading: "Result by rule",
    noRules: "The earlier catalog has no prepared rules to carry.",
    newProvisions: "New provisions in this source",
    outcome: {
      CARRIED: "Carried",
      ALREADY_CURRENT: "Already up to date",
      NEEDS_PREPARATION: "Needs preparation",
      NOT_PORTABLE: "Cannot be carried",
      UNMATCHED: "Not matched",
    },
    change: {
      AMENDED: "Changed by a confirmed amendment",
      // The report shows why this citation still needs preparation even when its stored wording matches.
      EFFECT_UNRESOLVED: "Amendment needs review",
      CONTENT_CHANGED: "Wording changed",
      REMOVED: "Provision removed",
    },
    unmatched: {
      NOT_IN_CATALOG: "No rule in this catalog covers the provision",
      SOURCE_TEXT_CHANGED: "The provision's wording changed",
      AMBIGUOUS: "Several rules cite the same provision",
      DEFAULT: "No single matching rule was found",
    },
  },
} as const;
type WidenMessages<T> = T extends string
  ? string
  : { [K in keyof T]: WidenMessages<T[K]> };
export type LegalRuleCatalogMessages = WidenMessages<typeof enLegalRuleCatalog>;
