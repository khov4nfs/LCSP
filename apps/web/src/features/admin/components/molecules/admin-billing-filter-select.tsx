"use client";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

interface AdminBillingFilterSelectOption<TValue extends string> {
  readonly value: TValue;
  readonly label: string;
}

interface AdminBillingFilterSelectProps<TValue extends string> {
  readonly id: string;
  readonly ariaLabel: string;
  readonly value: TValue;
  readonly options: readonly AdminBillingFilterSelectOption<TValue>[];
  readonly onValueChange: (value: TValue) => void;
  readonly className?: string;
}

/**
 * Why: the admin billing filters (period, reconciliation status, gateway) used raw
 * native `<select>` elements, bypassing the shared shadcn design system.
 * How: wraps the shadcn `Select` (Base UI) once so the three filters share identical
 * markup. `items` is passed to the Root so `SelectValue` renders the localized label
 * (not the raw contract value such as `MTD`) in the closed trigger.
 * Invariants: option values stay the contract constants from `@lcsp/contracts/billing`;
 * `onValueChange` only fires with a value that exists in `options`, and a `null`
 * emitted by Base UI (clear) is ignored so filter state is never set to an invalid value.
 */
export function AdminBillingFilterSelect<TValue extends string>({
  id,
  ariaLabel,
  value,
  options,
  onValueChange,
  className,
}: AdminBillingFilterSelectProps<TValue>) {
  return (
    <Select
      items={options.map((option) => ({
        value: option.value,
        label: option.label,
      }))}
      value={value}
      onValueChange={(next) => {
        if (next !== null) {
          onValueChange(next as TValue);
        }
      }}
    >
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        className={cn(
          "data-[size=default]:h-12 bg-background pr-3 pl-4 font-medium text-foreground",
          className,
        )}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        <SelectGroup>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
