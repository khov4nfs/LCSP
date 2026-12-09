export const enLegalDiscovery = {
  metadataTitle: "Legal discovery",
  metadataDescription:
    "Review new laws found in the official sources and library documents whose legal effect changed.",
  title: "Legal discovery",
  description:
    "New laws found in the Official Gazette, waiting for your decision. Nothing is added to the library until you approve it, and approving never activates a version.",
  tabs: { candidates: "New laws", alerts: "Needs update" },
  filters: { statusLabel: "Show" },
  statuses: {
    PENDING_REVIEW: "Awaiting review",
    FILTERED_OUT: "Filtered out",
    APPROVED: "Importing",
    IMPORTED: "Added to draft",
    IMPORT_FAILED: "Import failed",
    DISMISSED: "Dismissed",
  },
  alertReasons: {
    EFFECT_STATUS_CHANGED: "Legal effect changed",
    CONTENT_CHANGED: "Text changed",
  },
  sources: {
    CONG_BAO: "Official Gazette",
    VBPL: "National legal database",
  },
  jobKinds: {
    DISCOVER: "Finding new laws",
    CHECK_LIBRARY: "Checking library documents",
    BACKFILL: "Loading existing laws from the national legal database",
  },
  matchedReasons: {
    technology: "Technology",
    artificial_intelligence: "Artificial intelligence",
    data_protection: "Data protection",
    cybersecurity: "Cybersecurity",
    electronic_transactions: "Electronic transactions",
    "issuing-body": "Issued by a body of interest",
    other: "Other topic",
  },
  failureCodes: {
    HOST_IS_ADDRESS: "The source address must be a public website name.",
    INVALID_URL: "The source address is not valid.",
    SCHEME_NOT_HTTPS: "The source address must use HTTPS.",
    CREDENTIALS_IN_URL: "The source address must not contain a login.",
    PORT_NOT_ALLOWED: "The source address uses a port that is not allowed.",
    HOST_NOT_RESOLVABLE: "The source website could not be found.",
    ADDRESS_NOT_PUBLIC: "The source website is not publicly reachable.",
    TOO_MANY_REDIRECTS: "The source address redirected too many times.",
    REDIRECT_REJECTED: "The source address redirected somewhere that is not allowed.",
    RESPONSE_NOT_OK: "The source website could not provide the document.",
    CONTENT_TYPE_NOT_ALLOWED: "The source returned an unsupported file type.",
    RESPONSE_TOO_LARGE: "The source document is too large.",
    RESPONSE_EMPTY: "The source returned an empty document.",
    TIMED_OUT: "The source website took too long to answer.",
    CONNECTION_FAILED: "The source website could not be reached.",
    SOURCE_UNAVAILABLE: "The source website is not available right now.",
    RSS_PARSE_FAILED: "The source feed could not be read.",
    HOST_NOT_ALLOWED: "The source address is not on the approved list.",
    SCHEME_NOT_ALLOWED: "The source address must use HTTPS.",
    REDIRECT_NOT_ALLOWED: "The source redirected the request.",
    VBPL_RESPONSE_INVALID: "The national legal database answered in an unexpected way.",
    VBPL_EFFECT_STATUS_MISSING: "The national legal database did not state the legal effect.",
    IMPORT_FAILED: "The document could not be added to the draft.",
    API_REJECTED: "The system refused the data the search sent, so the run was stopped.",
    API_UNAVAILABLE: "The system could not be reached to save the results; the next run will try again.",
    RSS_SHAPE_CHANGED: "The source feed changed its layout and could not be understood.",
    other: "The last run did not finish.",
  },
  candidates: {
    emptyTitle: "No new laws to review",
    emptyDescription:
      "When a relevant law is published, it appears here for your decision.",
    loadFailed: "The new laws could not be loaded.",
    numberLabel: "Number",
    typeLabel: "Type",
    foundLabel: "Found",
    relevanceLabel: "Relevance",
    matchedLabel: "Matched topics",
    sourcesLabel: "Found in",
    openSource: "Open the source",
    addedToDraft: "Added to the library draft.",
    failureLabel: "Why it failed",
    importInProgress: "The import is running. You can decide again if it does not finish.",
    importStalled: "The import did not finish. You can try it again or dismiss it.",
  },
  effectStates: {
    IN_FORCE: "In force",
    PARTLY_EXPIRED: "Partly expired",
    NOT_YET_IN_FORCE: "Not yet in force",
    SUSPENDED: "Suspended",
    EXPIRED: "Expired",
    NO_LONGER_APPLICABLE: "No longer applicable",
  },
  outcomes: {
    imported: "The law was added to the library draft.",
    importFailed: "The law could not be added to the draft. The reason is shown below; you can retry it.",
  },
  alerts: {
    emptyTitle: "No library documents need an update",
    emptyDescription:
      "You are told here when a document in the library changes legal effect or text at its source.",
    loadFailed: "The alerts could not be loaded.",
    libraryDocumentFallback: "A library document",
    effectFrom: "In the library",
    effectTo: "At the source now",
    contentChangedDetail:
      "The text at the source differs from the last time it was checked.",
    foundLabel: "Noticed",
    nothingChangesNote: "Nothing in the library has been changed.",
  },
  actions: {
    approve: "Add to library draft",
    retry: "Retry import",
    dismiss: "Dismiss",
    promote: "Send to review",
    acknowledge: "Acknowledge",
    tryAgain: "Try again",
    cancel: "Cancel",
    confirmApprove: "Add to draft",
  },
  approveDialog: {
    title: "Add this law to the library draft?",
    description:
      "The law is downloaded from its official source and added to the draft. You decide separately when to activate the library.",
    targetLabel: "Where it goes",
    targetOpenDraft: "The open draft",
    targetNewDraft:
      "No draft is open, so a new draft is created from the active library.",
    targetUnknown:
      "The draft is chosen when you confirm: the open draft, or a new one if none is open.",
  },
  sourceStatus: {
    title: "Source health",
    lastSuccess: "Last successful run",
    lastFailure: "Last problem",
    neverRun: "Not run yet",
    noFailure: "No problems",
  },
  errors: {
    actionFailed:
      "The action could not be completed. Reload the list and try again.",
  },
} as const;

type WidenMessages<T> = T extends string
  ? string
  : { [K in keyof T]: WidenMessages<T[K]> };
export type LegalDiscoveryMessages = WidenMessages<typeof enLegalDiscovery>;
