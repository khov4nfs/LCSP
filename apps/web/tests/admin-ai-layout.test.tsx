import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { aiConfigurationViewSchema } from "@lcsp/contracts/shared";
import { AdminAiConfigurationForm } from "../src/features/admin/components/organisms/admin-ai-configuration-form.tsx";
import { setAppLocale } from "../src/lib/locale.ts";
import { ActionButton } from "../src/components/molecules/action-button.tsx";
import { SaveIcon } from "lucide-react";

test("action controls expose actual pending state and confirmed completion",()=>{
  const pending=renderToString(<ActionButton icon={SaveIcon} busy busyLabel="Saving">Save</ActionButton>);
  assert.match(pending,/aria-busy="true"/);
  assert.match(pending,/disabled/);
  assert.match(pending,/Saving/);
  assert.match(pending,/lucide-loader-circle/);
  const done=renderToString(<ActionButton icon={SaveIcon} complete>Save</ActionButton>);
  assert.match(done,/lucide-check/);
  assert.doesNotMatch(done,/aria-busy/);
});

// The safe fixture contains presence metadata only; the redesigned form must never populate a stored key.
test("AI settings separates connection, model and role editing without exposing saved secrets", async (t) => {
  setAppLocale("en");
  const initial = aiConfigurationViewSchema.parse(
    JSON.parse(
      await readFile(
        new URL(
          "../src/public/assets/mocks/admin-ai-configuration.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  t.after(() => client.clear());
  const html = renderToString(
    <QueryClientProvider client={client}>
      <AdminAiConfigurationForm
        initial={initial}
        onSave={async () => initial}
        pending={false}
      />
    </QueryClientProvider>,
  );
  assert.equal(
    (html.match(/role="tab"/g) ?? []).length,
    3,
    "Distinct tasks should not stack into one long settings page",
  );
  assert.equal((html.match(/aria-selected="true"/g) ?? []).length, 1);
  assert.ok(html.includes('data-testid="ai-save-bar"'));
  assert.ok(
    html.indexOf('data-testid="ai-save-bar"') < html.indexOf('role="tablist"'),
    "Save must be discoverable above the editable tasks, not only after a long model form",
  );
  // Every editable connection must offer a nearby save action, without scrolling back to the page header.
  const firstConnection = html.match(/<fieldset[\s\S]*?<\/fieldset>/)?.[0] ?? "";
  assert.match(firstConnection, /Save configuration/);
  assert.ok(html.includes('type="password"'));
  assert.ok(!html.includes('value="replacement-test-secret"'));
});
