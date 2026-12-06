"use client";

import { AdminPageHeader } from "@/features/admin/components/molecules/admin-page-header";
import { AdminSystemMonitoring } from "@/features/admin/components/organisms/admin-system-monitoring";
import { AdminWorkflowMonitoring } from "@/features/admin/components/organisms/admin-workflow-monitoring";
import { AdminHostPerformance } from "@/features/admin/components/organisms/admin-host-performance";
import {
  AdminAgentObservations,
  AdminObservationLog,
} from "@/features/admin/components/organisms/admin-agent-observations";
import { useWorkflowMonitoringStream } from "@/features/admin/hooks/workflow-monitoring-stream";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { resolveAppMessage } from "@/lib/i18n";

// Reuse one Admin stream across the operations tabs, including the bounded log projection.
export default function AdminMonitoringRoutePage() {
  const stream = useWorkflowMonitoringStream();
  const tabs = [
    "workflow",
    "performance",
    "containerProcesses",
    "agentActivity",
    "liveLogs",
  ] as const;
  return (
    <div className="space-y-6">
      {/* Match the heading hierarchy used by the other admin screens. */}
      <AdminPageHeader
        title={resolveAppMessage("pages.admin.systemMonitoring.title")}
      />
      <Tabs defaultValue="workflow">
        <TabsList>
          {tabs.map((tab) => (
            <TabsTrigger key={tab} value={tab}>
              {resolveAppMessage(`pages.admin.observability.${tab}`)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="workflow">
          <AdminWorkflowMonitoring stream={stream} />
        </TabsContent>
        <TabsContent value="performance">
          <AdminHostPerformance />
        </TabsContent>
        <TabsContent value="containerProcesses">
          <AdminSystemMonitoring />
        </TabsContent>
        <TabsContent value="agentActivity">
          <AdminAgentObservations
            snapshot={stream.snapshot}
            connected={stream.connected}
          />
        </TabsContent>
        <TabsContent value="liveLogs">
          <AdminObservationLog
            snapshot={stream.snapshot}
            connected={stream.connected}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
