import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { signRequest } from '../vendor/sync-s3-js/index.js';
import { startFakeS3 } from './vendor/fake-s3.mjs';
import { acquireLock } from '../src/lock.js';
import { tempDir, run } from './helpers.mjs';

test('lists, tasks and steps', async (t) => {
  const dir = await tempDir(t);
  assert.equal((await run(dir, 'list', 'add', 'Home')).status, 0);
  const added = await run(dir, 'add', 'Paint', 'the', 'fence', '--list', 'home', '--due', '2026-12-24', '-i', '--json');
  assert.equal(added.status, 0, added.err);
  const task = added.json();
  assert.equal(task.title, 'Paint the fence');
  assert.equal(task.dueDate, '2026-12-24');
  assert.equal(task.important, true);

  const short = task.id.slice(0, 6);
  assert.equal((await run(dir, 'step', 'add', short, 'Buy paint')).status, 0);
  const edited = (await run(dir, 'edit', short, '--title', 'Paint the gate', '--due', 'none', '--not-important', '--json')).json();
  assert.deepEqual([edited.title, edited.dueDate, edited.important, edited.steps.length], ['Paint the gate', null, false, 1]);

  const listed = await run(dir, 'tasks', 'Home');
  assert.match(listed.out, /Paint the gate/);
  assert.match((await run(dir, 'search', 'paint')).out, /Paint the gate/);

  assert.equal((await run(dir, 'done', short)).status, 0);
  assert.deepEqual((await run(dir, 'tasks', 'home', '--json')).json(), []);
  assert.equal((await run(dir, 'tasks', 'home', '--completed', '--json')).json().length, 1);
  assert.equal((await run(dir, 'delete', short)).status, 0);
  assert.equal((await run(dir, 'show', short)).status, 2);

  const lists = (await run(dir, 'lists', '--json')).json();
  assert.deepEqual(lists.map((l) => l.name), ['My Day', 'Important', 'Planned', 'Tasks', 'Home']);
});

test('a repeating task brings in the next when completed', async (t) => {
  const dir = await tempDir(t);
  const task = (await run(dir, 'add', 'Bins', '--repeat', 'weekly', '--due', '2026-12-07', '--json')).json();
  await run(dir, 'done', task.id);
  const open = (await run(dir, 'tasks', '--json')).json();
  assert.equal(open.length, 1);
  assert.equal(open[0].dueDate, '2026-12-14');
});

test('export and import round trip', async (t) => {
  const a = await tempDir(t);
  const b = await tempDir(t);
  await run(a, 'add', 'Carried over');
  const file = join(a, 'backup.json');
  assert.equal((await run(a, 'export', '--out', file)).status, 0);
  assert.equal((await run(b, 'import', file)).status, 0);
  assert.deepEqual((await run(b, 'tasks', '--json')).json().map((x) => x.title), ['Carried over']);
});

test('bad command lines exit 2 with a message', async (t) => {
  const dir = await tempDir(t);
  for (const argv of [['frobnicate'], ['add'], ['add', 'x', '--due', 'someday'], ['tasks', 'nolist'], ['add', 'x', '--bogus'], ['sync']]) {
    const r = await run(dir, ...argv);
    assert.equal(r.status, 2, argv.join(' '));
    assert.ok(r.err.length, argv.join(' '));
  }
  assert.equal((await run(dir, '--help')).status, 0);
});

test('a command waits for another to finish', async (t) => {
  const dir = await tempDir(t);
  const release = await acquireLock(dir);
  let finished = false;
  const pending = run(dir, 'add', 'Waited').then((r) => { finished = true; return r; });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(finished, false);
  await release();
  assert.equal((await pending).status, 0);

  // A lock left by a process that no longer exists is taken over.
  await writeFile(join(dir, 'lock'), '999999999');
  assert.equal((await run(dir, 'tasks')).status, 0);
});

test('two devices sync through S3, and a CI-style joiner can export', async (t) => {
  const credentials = { accessKeyId: 'cli-test', secretAccessKey: 'cli-secret' };
  const s3 = await startFakeS3({ credentials, sign: signRequest });
  t.after(() => s3.close());
  const laptop = await tempDir(t);
  const ci = await tempDir(t);

  await run(laptop, 'add', 'Before sync');
  const setup = await run(laptop, 'sync', 'setup', '--endpoint', s3.url, '--bucket', 'todo', '--prefix', 'me', '--access-key', credentials.accessKeyId, '--secret-key', credentials.secretAccessKey, '--name', 'Laptop', '--json');
  assert.equal(setup.status, 0, setup.err);
  assert.match(setup.json().recoveryKit, /^todo-alternative-recovery-2\./);
  assert.equal((await run(laptop, 'sync', 'setup', '--endpoint', s3.url, '--bucket', 'todo', '--access-key', 'a', '--secret-key', 'b')).status, 2, 'already set up');

  const { setupCode } = (await run(laptop, 'sync', 'code', '--json')).json();
  const joined = await run(ci, 'sync', 'join', setupCode, '--name', 'CI', '--json');
  assert.equal(joined.status, 0, joined.err);
  assert.deepEqual((await run(ci, 'tasks', '--json')).json().map((x) => x.title), ['Before sync']);

  // Changes go both ways, each command syncing before and after.
  await run(ci, 'add', 'From CI');
  await run(laptop, 'add', 'From laptop');
  const titles = (await run(ci, 'tasks', '--json')).json().map((x) => x.title).sort();
  assert.deepEqual(titles, ['Before sync', 'From CI', 'From laptop']);

  const devices = (await run(laptop, 'sync', 'devices', '--json')).json();
  assert.deepEqual(devices.map((d) => d.name).sort(), ['CI', 'Laptop']);
  const status = (await run(ci, 'status', '--json')).json();
  assert.equal(status.sync.setUp, true);
  assert.equal(status.sync.name, 'CI');

  const backup = (await run(ci, 'export', '--json')).json();
  assert.equal(backup.records.filter((r) => r.type === 'task').length, 3);

  // With the storage gone, commands still work here, and say sync failed.
  await s3.close();
  const offline = await run(laptop, 'add', 'Offline');
  assert.equal(offline.status, 3);
  assert.match(offline.err, /Sync failed/);
  assert.equal((await run(laptop, 'tasks', '--offline')).status, 0);

  assert.equal((await run(ci, 'sync', 'leave')).status, 0);
  assert.equal((await run(ci, 'status', '--json')).json().sync.setUp, false);
});
