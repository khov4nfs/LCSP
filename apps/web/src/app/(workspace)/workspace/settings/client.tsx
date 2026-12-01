"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { SettingsModal } from "@/features/settings/components/organisms/settings-modal";
import { SETTINGS_SECTION_IDS, type SettingsSectionId } from "@/features/settings/types/settings.types";
import { normalizeSettingsSection } from "@/features/settings/utils/settings-page.utils";

export function WorkspaceSettingsClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedSection = searchParams.get("section");
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(() =>
    normalizeSettingsSection(requestedSection ?? SETTINGS_SECTION_IDS.general),
  );
  const [open, setOpen] = useState(true);

  useEffect(() => {
    if (requestedSection) {
      setActiveSection(normalizeSettingsSection(requestedSection));
      setOpen(true);
    }
  }, [requestedSection]);

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) {
      // When the user closes the modal, navigate back to the underlying overview/workspace
      router.push("/workspace");
    }
  }

  function handleSectionChange(nextSection: SettingsSectionId) {
    setActiveSection(nextSection);
    router.replace(`/workspace/settings?section=${nextSection}`);
  }

  return (
    <SettingsModal
      open={open}
      activeSection={activeSection}
      onOpenChange={handleOpenChange}
      onSectionChange={handleSectionChange}
    />
  );
}
