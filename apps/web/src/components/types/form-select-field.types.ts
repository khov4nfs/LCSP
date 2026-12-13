import type { MessageKey } from "@lcsp/i18n";
import type { FieldValues, Path } from "react-hook-form";

export type FormSelectOption =
  | {
      value: string;
      labelKey: MessageKey;
    }
  | {
      value: string;
      /** Text already resolved by the caller, for labels built from data such as a version name or a date. */
      label: string;
    };

export type FormSelectFieldProps<T extends FieldValues> = {
  name: Path<T>;
  id: string;
  labelKey: MessageKey;
  options: readonly FormSelectOption[];
  /** Shown while nothing is chosen yet, so an empty trigger is never a blank box. */
  placeholderKey?: MessageKey;
};
