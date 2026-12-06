import assert from 'node:assert/strict';
import test from 'node:test';
import {packageExportTargets} from './lib/package-export-targets.mjs';

// Inspect all branches, including invalid fallbacks, rather than selecting only the host runtime.
test('inspects plain and nested conditional exports without enabling a browser fallback', () => {
 assert.deepEqual(packageExportTargets('./src/index.ts'), ['./src/index.ts']);
 assert.deepEqual(packageExportTargets({node:'./src/server.ts'}), ['./src/server.ts']);
 assert.deepEqual(packageExportTargets({node:{import:'./src/a.ts',require:'./src/b.cjs'},default:['./src/c.ts',null]}), ['./src/a.ts','./src/b.cjs','./src/c.ts']);
});
test('retains invalid targets for rejection and allows explicit blocked exports', () => {
 assert.deepEqual(packageExportTargets(null), []);
 assert.deepEqual(packageExportTargets({node:42,default:{}}), [42,{}]);
 assert.deepEqual(packageExportTargets([]), [[]]);
});
