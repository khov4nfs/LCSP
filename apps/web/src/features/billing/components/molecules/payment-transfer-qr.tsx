"use client";

import { useState } from "react";
import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";

export function PaymentTransferQr({
  locale,
  qrUrl,
}: {
  locale: Locale;
  qrUrl: string;
}) {
  // The parent keys this preview by order and URL so a failed image cannot hide another order's QR.
  const [imageFailed, setImageFailed] = useState(false);

  if (imageFailed) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {resolveMessage(
          locale,
          "pages.workspace.settingsHub.billing.paymentQrUnavailable",
        )}
      </p>
    );
  }

  return (
    <figure className="flex flex-col items-center gap-2">
      {/* Keep the provider's original image on white for scanning in either theme. */}
      <div className="max-w-full rounded-lg border border-border bg-white p-2">
        {/* eslint-disable-next-line @next/next/no-img-element -- load the order-specific provider URL directly without a shared image cache */}
        <img
          loading="eager"
          referrerPolicy="no-referrer"
          src={qrUrl}
          alt={resolveMessage(
            locale,
            "pages.workspace.settingsHub.billing.paymentQrAlt",
          )}
          width={176}
          height={176}
          className="h-auto max-w-full"
          onError={() => setImageFailed(true)}
        />
      </div>
      <figcaption className="text-center text-xs text-muted-foreground">
        {resolveMessage(
          locale,
          "pages.workspace.settingsHub.billing.paymentQrHint",
        )}
      </figcaption>
    </figure>
  );
}
