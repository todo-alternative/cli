import { test } from 'node:test';
import assert from 'node:assert/strict';
import { differences } from '../tools/vendor.mjs';

test('the vendored libraries match their repositories', async (t) => {
  const diff = await differences();
  if (diff === null) return t.skip('the library repositories are not checked out next to this one');
  assert.deepEqual(diff, [], 'run: npm run vendor');
});
