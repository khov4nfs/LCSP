import type { CommonMessages } from "../../types.ts";

export const enCommon = {
  appDescription: "Legal Compliance Support Platform",
  ui: {
    breadcrumbAria: "Breadcrumb",
    more: "More",
    close: "Close",
    loading: "Loading",
    numberedVersion: "Version {version}",
    notAvailable: "Not available",
    none: "None",
  },
  actions: {
    signIn: "Sign in",
    verifyEmail: "Verify email",
    acceptInvite: "Accept invite",
    contactOwner: "Contact organization owner",
    waitAndRetry: "Wait and retry",
    reauthenticate: "Confirm access",
    verifyMfa: "Verify two-factor code",
    retryRecovery: "Request a new recovery link",
    none: "No action required"
  },
  states: {
    empty: {
      title: "Nothing here yet",
      description: "Records will appear here once they are available."
    },
    filtered: {
      title: "No matching records",
      description: "Try a different search or clear the active filters.",
      action: "Clear filters"
    },
    error: {
      title: "Could not load results",
      description: "Try loading again.",
      action: "Retry"
    },
    stale: {
      description: "Showing the last successful result. Refresh to check for updates.",
      action: "Refresh"
    }
  }
} as const satisfies CommonMessages;
