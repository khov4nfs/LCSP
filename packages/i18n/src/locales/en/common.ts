import type { CommonMessages } from "../../types.ts";

export const enCommon = {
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
    loading: { description: "Keep existing layout while retrieving records." },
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
      description: "Your last saved results are not changed. Try loading again.",
      action: "Retry"
    },
    stale: {
      description: "Showing the last successful result. Refresh to check for updates.",
      action: "Refresh"
    }
  }
} as const satisfies CommonMessages;
