"use client";

import { useQuery } from "@tanstack/react-query";
import { systemMonitoringResponseSchema } from "@lcsp/contracts/shared";
import { apiValidated } from "@/lib/api/api-request";

/**
 * Business purpose: Read the Admin host metrics on a bounded refresh cadence.
 *
 * Business rules:
 * - Only the authenticated endpoint is used; background polling is disabled.
 *
 * Execution flow:
 * 1. Register the query and refresh its validated snapshot every five seconds.
 *
 * Failure cases:
 * - Request or schema failures remain query errors without fabricated zero metrics.
 *
 * Side effects:
 * - Creates a browser query and foreground refresh subscription.
 */
export function useSystemMonitoringQuery() {
  return useQuery({
    queryKey: ["admin", "system-monitoring"],
    /**
     * Business purpose: Fetch one validated infrastructure snapshot.
     *
     * Business rules:
     * - The fixed Admin endpoint uses the existing session-aware request client.
     *
     * Execution flow:
     * 1. Request the endpoint and parse the shared response schema.
     *
     * Failure cases:
     * - Network, authorization and schema errors reject the query.
     *
     * Side effects:
     * - Performs a read-only HTTP request.
     */
    queryFn: () => apiValidated("/api/admin/system-monitoring", systemMonitoringResponseSchema, { cache: "no-store" }),
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    retry: false,
  });
}
