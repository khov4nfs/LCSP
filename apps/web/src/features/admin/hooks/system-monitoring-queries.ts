"use client";

import { useQuery } from "@tanstack/react-query";
import { systemMonitoringResponseSchema } from "@lcsp/contracts/shared";
import { apiValidated } from "@/lib/api/api-request";

// Poll a cached server-side sample only while the Admin dashboard is visible.
export function useSystemMonitoringQuery() {
  return useQuery({
    queryKey: ["admin", "system-monitoring"],
    queryFn: () => apiValidated("/api/admin/system-monitoring", systemMonitoringResponseSchema, { cache: "no-store" }),
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    retry: false,
  });
}
