import {test} from "node:test";
import assert from "node:assert/strict";
import {AI_AGENT_ROLES,AI_REASONING_EFFORTS,AI_THINKING_MODES,AI_PROVIDER_TYPES,aiConfigurationViewSchema} from "@lcsp/contracts/shared";
import {changeAiThinkingMode,toAdminAiForm,normalizeAdminAiRoles} from "./admin-ai-configuration.schema";
import fixture from "@/public/assets/mocks/ai-provider-management.json";
test("editing a saved connection preserves its management provider identity without copying key presence",()=>{
 const view=aiConfigurationViewSchema.parse(fixture.configuration);
 const form=toAdminAiForm(view);
 assert.equal(form.connections[0]?.providerType,AI_PROVIDER_TYPES.teamSoclo);
 assert.equal(Reflect.has(form.connections[0]!,"hasApiKey"),false);
 assert.equal(form.connections[0]?.apiKey,undefined);
});

test("optional controls have stable defaults without adding blank role mappings to the write payload",()=>{
 const view=aiConfigurationViewSchema.parse(fixture.configuration);
 const form=toAdminAiForm(view);
 for(const role of AI_AGENT_ROLES)assert.equal(form.roles[role],view.roles[role]??"");
 assert.deepEqual(normalizeAdminAiRoles(form).roles,view.roles);
 assert.equal(JSON.stringify(form).includes('"apiKey"'),false);
});

// Editing the shared model must preserve role overrides unless thinking is turned off.
test("thinking mode preserves role effort across defaults and clears it when disabled", () => {
  const settings = {
    thinking: AI_THINKING_MODES.enabled,
    effort: AI_REASONING_EFFORTS.high,
    roleEfforts: { "repository-researcher": AI_REASONING_EFFORTS.low },
  };
  assert.deepEqual(changeAiThinkingMode(settings, AI_THINKING_MODES.default), {
    ...settings,
    thinking: AI_THINKING_MODES.default,
  });
  assert.deepEqual(changeAiThinkingMode(settings, AI_THINKING_MODES.disabled), {
    thinking: AI_THINKING_MODES.disabled,
    effort: AI_REASONING_EFFORTS.default,
  });
});
