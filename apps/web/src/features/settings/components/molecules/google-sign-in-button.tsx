"use client";

import Image from "next/image";
import googleIcon from "@/public/assets/icons/google.svg";
import { Button } from "@/components/ui/button";

export type GoogleSignInButtonProps = {
  label: string;
  disabled?: boolean;
  onClick: () => void;
};

/**
 * Reusable Google OAuth action button matching Figma 1969:15129 (238x36, rounded-[7px], white surface).
 */
export function GoogleSignInButton({
  label,
  disabled = false,
  onClick,
}: GoogleSignInButtonProps) {
  return (
    <Button
      type="button"
      variant="outline"
      disabled={disabled}
      onClick={onClick}
      className="h-9 min-w-[238px] justify-center gap-2 rounded-[7px] border-border bg-background px-4 text-sm font-medium text-foreground shadow-xs hover:bg-muted/40"
      data-component="GoogleSignInButton"
    >
      <Image
        src={googleIcon}
        alt=""
        width={18}
        height={18}
        className="size-[18px] shrink-0"
      />
      <span>{label}</span>
    </Button>
  );
}
