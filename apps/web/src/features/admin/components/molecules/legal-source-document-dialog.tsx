"use client";

import type { LegalSourceDocumentDialogProps } from "../../types/legal-source-lifecycle.types";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { resolveAppMessage as t } from "@/lib/i18n";
import { useState } from "react";
import { LegalSourceImportForm } from "./legal-source-import-form";
import { LegalSourceUploadForm } from "./legal-source-upload-form";

export function LegalSourceDocumentDialog({
  versionId,
  importFromUrl = false,
  onSuccess,
}: LegalSourceDocumentDialogProps) {
  const [open, setOpen] = useState(false);
  const label = t(
    importFromUrl
      ? "pages.legalSources.importTab"
      : "pages.legalSources.uploadTab",
  );
  function submitted() {
    setOpen(false);
    onSuccess();
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button size="sm" variant={importFromUrl ? "outline" : "default"} />
        }
      >
        {label}
      </DialogTrigger>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        closeLabel={t("pages.legalSources.cancel")}
      >
        {/* Omit purposeHelp description and versionId line because metadata is extracted from the file header and version context is already shown on the parent page. */}
        <DialogHeader className="flex-col">
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {importFromUrl ? (
            <LegalSourceImportForm
              versionId={versionId}
              onSuccess={submitted}
            />
          ) : (
            <LegalSourceUploadForm
              versionId={versionId}
              onSuccess={submitted}
            />
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
