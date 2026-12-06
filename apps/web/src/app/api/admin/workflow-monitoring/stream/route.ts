// Reuse the authenticated BFF and disconnect-aware SSE proxy.
export { proxyWorkflowMonitoringStream as GET } from "@/lib/server/workflow-monitoring-stream-proxy";
export const dynamic = "force-dynamic";
