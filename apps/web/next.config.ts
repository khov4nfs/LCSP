import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { NextConfig } from "next";

const webRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(webRoot, "../..");

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  allowedDevOrigins: [
    "flanked-shredding-theatrics.ngrok-free.dev",
    "127.0.0.1",
    "lcsp.fogewise.io.vn",
  ],
  transpilePackages: ["@lcsp/contracts", "@lcsp/i18n"],
  // Next 16 uses Turbopack by default. Pin the filesystem boundary to the
  // monorepo root so workspace packages outside apps/web remain resolvable
  // during Fast Refresh and incremental rebuilds.
  turbopack: {
    root: repoRoot,
  },
  // Why: Serve the notification Service Worker cleanly with no-cache and strict same-origin CSP per Next.js 16 PWA guidance.
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          {
            key: "Content-Type",
            value: "application/javascript; charset=utf-8",
          },
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          {
            key: "Content-Security-Policy",
            value: "default-src 'self'; script-src 'self'",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
