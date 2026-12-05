import { realpathSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

export function nextDevArguments(platform, args) {
  // Webpack avoids the Turbopack PostCSS subprocess that can leave Windows
  // dev routes returning 500. Explicit bundler flags still belong to Next.
  const hasBundler = args.some((arg) =>
    ["--webpack", "--turbo", "--turbopack"].includes(arg),
  );
  const bundler = platform === "win32" && !hasBundler ? ["--webpack"] : [];
  return ["dev", ...bundler, ...args];
}

// Compare the resolved paths so Node 22 can distinguish execution from an
// import even on releases that predate import.meta.main or through a symlink.
const entry = process.argv[1];
if (
  entry &&
  realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
) {
  // Run Next in the current process so pnpm and the full-stack launcher keep
  // their existing exit codes and signal handling. This entry only serves dev.
  const nextCli = import.meta.resolve("next/dist/bin/next");
  process.argv = [
    process.execPath,
    fileURLToPath(nextCli),
    ...nextDevArguments(process.platform, process.argv.slice(2)),
  ];
  await import(nextCli);
}
