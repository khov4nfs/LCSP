import { render, click, settle, installFetch } from "./support/dom.ts";
import React from "react";
import { setAppLocale } from "../src/lib/locale.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSaveAdminAiConfiguration } from "../src/lib/api/admin-ai-queries.ts";
import { aiConfigurationViewSchema } from "@lcsp/contracts/shared";
import { toAdminAiForm } from "../src/features/admin/schemas/admin-ai-configuration.schema.ts";
test("submitted key is removed from mutation state after a successful save", async () => {
  const view = aiConfigurationViewSchema.parse(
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
  const secret = "ephemeral-test-key-not-for-query-cache";
  const input = toAdminAiForm(view);
  input.connections[0].apiKey = secret;
  const { restore } = installFetch({
    "PUT /api/admin/ai-configuration": { ...view, version: 2 },
  });
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  function Harness() {
    const save = useSaveAdminAiConfiguration();
    return (
      <button onClick={() => void save.mutateAsync(input)}>Save test</button>
    );
  }
  try {
    const root = render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    );
    click(root.querySelector("button"));
    await settle(15);
    for (const mutation of client.getMutationCache().getAll())
      assert.equal(JSON.stringify(mutation.state).includes(secret), false);
    assert.equal(
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ).includes(secret),
      false,
    );
  } finally {
    restore();
    client.clear();
  }
});


test("Admin page keeps the save confirmation after a new configuration version remounts its form",async()=>{
 setAppLocale("en");
 const {AdminAiConfigurationPage}=await import('../src/features/admin/components/organisms/admin-ai-configuration-page.tsx');
 const view=aiConfigurationViewSchema.parse(JSON.parse(await readFile(new URL('../src/public/assets/mocks/admin-ai-configuration.json',import.meta.url),'utf8')));
 const {restore}=installFetch({'GET /api/admin/ai-configuration':view,'PUT /api/admin/ai-configuration':{...view,version:2}});
 const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
 try{
  const root=render(<QueryClientProvider client={client}><AdminAiConfigurationPage/></QueryClientProvider>);
  await settle();click([...root.querySelectorAll('button')].find(button=>button.textContent==='Save configuration')!);await settle(20);
  assert.match(root.textContent??'',/Configuration saved/);
  // A successful version remount closes the editor; no credential field remains mounted.
  assert.equal(root.querySelector('[name="connections.0.apiKey"]'),null);
 }finally{restore();client.clear();}
});
