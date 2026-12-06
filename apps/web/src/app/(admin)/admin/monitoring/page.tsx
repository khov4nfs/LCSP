"use client";

import { AdminPageHeader } from "@/features/admin/components/molecules/admin-page-header";
import { AdminSystemMonitoring } from "@/features/admin/components/organisms/admin-system-monitoring";
import { AdminWorkflowMonitoring } from "@/features/admin/components/organisms/admin-workflow-monitoring";
import { resolveAppMessage } from "@/lib/i18n";

// Mount polling and the live stream only while the admin is on Monitoring.
export default function AdminMonitoringRoutePage() {
  return (
    <div className="space-y-6">
      {/* Match the heading hierarchy used by the other admin screens. */}
      <AdminPageHeader title={resolveAppMessage("pages.admin.systemMonitoring.title")} />
      <AdminWorkflowMonitoring />
      <AdminSystemMonitoring />
    </div>
  );
}
