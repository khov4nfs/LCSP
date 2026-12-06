import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

// New email templates must reach the running dev build without requiring a restart.
test('Nest watches email HTML and inline logo assets during development', () => {
  const config = JSON.parse(readFileSync(new URL('../apps/api/nest-cli.json', import.meta.url), 'utf8'));
  assert.equal(config.compilerOptions.watchAssets, true);
  assert.ok(config.compilerOptions.assets.includes('platform/mail/templates/**/*.html'));
  assert.ok(config.compilerOptions.assets.includes('platform/mail/templates/**/*.png'));
});
