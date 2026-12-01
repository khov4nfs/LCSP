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
 * Reusable Google OAuth action button reusing the canonical Google icon asset.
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
      className="h-10 gap-2.5 px-4 text-sm font-medium transition-[background-color,border-color,color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
      data-component="GoogleSignInButton"
    >
      <Image
        src={googleIcon}
        alt=""
        width={18}
        height={18}
        className="size-4.5 shrink-0"
      />
      <span>{label}</span>
    </Button>
  );
}
