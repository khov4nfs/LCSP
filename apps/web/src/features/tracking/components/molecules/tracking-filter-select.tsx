"use client";

import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TRACKING_FILTER_ALL_VALUE } from "../../config/tracking-ui.config";
import type { TrackingFilterSelectProps } from "../../types/tracking-ui.types";

/**
 * Why: Base UI Select falls back to displaying raw values (`ALL`) in the closed trigger when
 * `items` is omitted from Root.
 * How: passes `[allOption, ...options]` to `<Select items={...}>` and wraps items in
 * `<SelectGroup>` so the trigger text always matches the localized label in the dropdown list.
 */
export function TrackingFilterSelect({
  id,
  label,
  placeholder,
  value,
  options,
  onValueChange,
  className,
}: TrackingFilterSelectProps) {
  const selectItems = [
    { value: TRACKING_FILTER_ALL_VALUE, label: placeholder },
    ...options,
  ];

  return (
    <div className="flex items-center">
      <Label htmlFor={id} className="sr-only">
        {label}
      </Label>
      <Select
        items={selectItems}
        value={value || TRACKING_FILTER_ALL_VALUE}
        onValueChange={(selectedValue) => {
          onValueChange(
            !selectedValue || selectedValue === TRACKING_FILTER_ALL_VALUE
              ? ""
              : selectedValue,
          );
        }}
      >
        <SelectTrigger id={id} className={className}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        {/* Why: Expand dropdown width to fit option labels without clipping and anchor cleanly below the trigger. */}
        <SelectContent
          alignItemWithTrigger={false}
          className="w-auto max-w-80 min-w-(--anchor-width)"
        >
          <SelectGroup>
            <SelectItem value={TRACKING_FILTER_ALL_VALUE}>
              {placeholder}
            </SelectItem>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}
