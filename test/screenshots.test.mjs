import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { file, picture } from '../tools/make-screenshots.mjs';

test('the picture in the README shows what the commands print', async () => {
  assert.equal(await readFile(file, 'utf8'), await picture(), 'run: npm run screenshots');
});
