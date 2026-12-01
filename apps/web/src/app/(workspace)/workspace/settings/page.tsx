import { Suspense } from "react";

import { WorkspaceSettingsClient } from "./client";

export default function WorkspaceSettingsPage() {
  return (
    <Suspense fallback={null}>
      <WorkspaceSettingsClient />
    </Suspense>
  );
}
