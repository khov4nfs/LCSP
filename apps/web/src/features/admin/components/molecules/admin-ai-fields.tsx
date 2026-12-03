"use client";
import { useFormContext, type FieldPath } from "react-hook-form";
import type { AiConfigurationWrite } from "@lcsp/contracts/shared";
import { Input } from "@/components/ui/input";
import { resolveAppMessage } from "@/lib/i18n";
import type { MessageKey } from "@lcsp/i18n";
import { AI_FIELD_LABEL_KEYS } from "../../config/admin-ai-configuration.config";
export type AiCopyKey = keyof typeof AI_FIELD_LABEL_KEYS;
// Field wiring belongs to the form molecule, while the container owns persistence and role decisions.
export function AdminAiField({
  name,
  label,
  numeric = false,
  secret = false,
}: {
  name: FieldPath<AiConfigurationWrite>;
  label: AiCopyKey;
  numeric?: boolean;
  secret?: boolean;
}) {
  const form = useFormContext<AiConfigurationWrite>();
  return (
    <label className="grid gap-1 text-sm">
      <span>
        {resolveAppMessage(
          `pages.admin.aiConfiguration.${label}` as MessageKey,
        )}
      </span>
      <Input
        type={secret ? "password" : numeric ? "number" : "text"}
        autoComplete={secret ? "new-password" : undefined}
        {...form.register(
          name,
          numeric
            ? { valueAsNumber: true }
            : secret
              ? { setValueAs: (value: string) => value.trim() || undefined }
              : {},
        )}
      />
    </label>
  );
}
