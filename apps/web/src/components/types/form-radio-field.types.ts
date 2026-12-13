import type { MessageKey } from "@lcsp/i18n";
import type { ReactNode } from "react";
import type { FieldValues, Path } from "react-hook-form";

export type FormRadioOption = {
  value: string;
  labelKey: MessageKey;
  /** Static helper text. Use `description` instead when the hint needs interpolated values. */
  descriptionKey?: MessageKey;
  /** Helper text already resolved by the caller, for hints that carry values such as a count. */
  description?: string;
  disabled?: boolean;
  /** Extra controls revealed under the option only while it is selected. */
  content?: ReactNode;
};

export type FormRadioFieldProps<T extends FieldValues> = {
  name: Path<T>;
  id: string;
  /** Question the group answers; it labels the whole radio group for assistive technology. */
  legendKey: MessageKey;
  /** Secondary text beside the question, such as the name of the item the choice applies to. */
  legendSuffix?: string;
  descriptionKey?: MessageKey;
  options: readonly FormRadioOption[];
  /** Runs after the value changed, so a screen can reset dependent fields. */
  onValueChange?: (value: string) => void;
};
