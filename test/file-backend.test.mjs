import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TodoStore } from '../vendor/store-js/index.js';
import { FileBackend, FILE_NAME } from '../src/file-backend.js';
import { tempDir } from './helpers.mjs';

test('the store survives being closed and opened again, outbox and all', async (t) => {
  const dir = await tempDir(t);
  const a = await TodoStore.open({ backend: await FileBackend.open(dir) });
  const id = a.addTask({ title: 'Kept', important: true });
  const list = a.createList('Home');
  await a.close();

  const b = await TodoStore.open({ backend: await FileBackend.open(dir) });
  assert.equal(b.replica.deviceId, a.replica.deviceId);
  assert.equal(b.getTask(id).title, 'Kept');
  assert.equal(b.getList(list).name, 'Home');
  const { entries } = await b.replica.outbox();
  assert.deepEqual(new Set(entries.map((e) => e.id)), new Set([id, list]));
  await b.replica.acknowledge(entries);
  await b.close();

  const c = await TodoStore.open({ backend: await FileBackend.open(dir) });
  assert.equal((await c.replica.outbox()).entries.length, 0);
  await c.close();
  if (process.platform !== 'win32') assert.equal((await stat(join(dir, FILE_NAME))).mode & 0o777, 0o600);
});

test('extractable keys are stored as JWK and come back usable; others are refused', async (t) => {
  const dir = await tempDir(t);
  const backend = await FileBackend.open(dir);
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, ['sign', 'verify']);
  await backend.setMeta('state', { name: 'x', keys: { signKey: pair.privateKey, list: [1, 2] } });
  assert.match(await readFile(join(dir, FILE_NAME), 'utf8'), /"\$cryptoKey"/);

  const again = await FileBackend.open(dir);
  const state = await again.getMeta('state');
  assert.deepEqual(state.keys.list, [1, 2]);
  assert.ok(state.keys.signKey instanceof CryptoKey);
  const data = new TextEncoder().encode('hello');
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-384' }, state.keys.signKey, data);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-384' }, pair.publicKey, sig, data));

  const locked = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, false, ['sign']);
  await assert.rejects(again.setMeta('bad', { key: locked.privateKey }), /cannot be exported/);
  assert.equal(await (await FileBackend.open(dir)).getMeta('bad'), undefined);
});

test('a file that is not a store is not overwritten', async (t) => {
  const dir = await tempDir(t);
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(dir, FILE_NAME), '{"something": "else"}');
  await assert.rejects(FileBackend.open(dir), /not a todo-alternative CLI store/);
});
