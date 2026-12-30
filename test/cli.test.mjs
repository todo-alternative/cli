import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { signRequest, decodeSetup } from '../vendor/sync-s3-js/index.js';
import { startFakeS3 } from './vendor/fake-s3.mjs';
import { acquireLock } from '../src/lock.js';
import { tempDir, run, runEnv } from './helpers.mjs';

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

test('groups of lists', async (t) => {
  const dir = await tempDir(t);
  const ok = async (...argv) => {
    const r = await run(dir, ...argv);
    assert.equal(r.status, 0, `${argv.join(' ')}: ${r.err}`);
    return r;
  };
  const shape = async () => (await ok('lists', '--json')).json().slice(4).map((l) => (l.group ? `${l.group.name}/${l.name}` : l.name));
  await ok('list', 'add', 'Reading');
  await ok('group', 'add', 'My', 'House');
  await ok('list', 'add', 'Garden', '--group', 'my house');
  await ok('list', 'add', 'Repairs', '-g', 'My House');
  assert.deepEqual(await shape(), ['Reading', 'My House/Garden', 'My House/Repairs']);
  assert.match((await ok('lists')).out, /Reading {2}\(0\)\n\w{8} {2}My House:\n\w{8} {4}Garden {2}\(0\)/);
  await ok('list', 'move', 'reading', '--group', 'my house', '--before', 'repairs');
  assert.deepEqual(await shape(), ['My House/Garden', 'My House/Reading', 'My House/Repairs']);
  await ok('list', 'move', 'garden');
  assert.deepEqual(await shape(), ['My House/Reading', 'My House/Repairs', 'My House/Garden']);
  await ok('list', 'move', 'reading', '--group', 'none', '--before', 'my house');
  assert.deepEqual(await shape(), ['Reading', 'My House/Repairs', 'My House/Garden']);
  await ok('group', 'move', 'my house', '--before', 'reading');
  await ok('group', 'rename', 'my house', 'Home');
  assert.deepEqual((await ok('groups', '--json')).json().map((g) => [g.name, g.lists.map((l) => l.name)]), [['Home', ['Repairs', 'Garden']]]);
  for (const argv of [['group', 'delete', 'none'], ['list', 'move', 'tasks'], ['list', 'move', 'garden', '--before', 'reading'], ['list', 'add', 'x', '--group', 'nope'], ['group']]) {
    assert.equal((await run(dir, ...argv)).status, 2, argv.join(' '));
  }
  await ok('group', 'delete', 'home');
  assert.deepEqual(await shape(), ['Repairs', 'Garden', 'Reading']);
  assert.equal((await ok('groups')).out, 'No groups');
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

test('new storage credentials are passed on to the other devices', async (t) => {
  const old = { accessKeyId: 'old-key', secretAccessKey: 'old-secret' };
  const fresh = { accessKeyId: 'new-key', secretAccessKey: 'new-secret' };
  const s3 = await startFakeS3({ credentials: old, sign: signRequest });
  t.after(() => s3.close());
  const laptop = await tempDir(t);
  const ci = await tempDir(t);
  const setUp = await run(laptop, 'sync', 'setup', '--endpoint', s3.url, '--bucket', 'todo', '--prefix', 'me', '--access-key', old.accessKeyId, '--secret-key', old.secretAccessKey, '--name', 'Laptop');
  assert.equal(setUp.status, 0, setUp.err);
  const { setupCode } = (await run(laptop, 'sync', 'code', '--json')).json();
  assert.equal((await run(ci, 'sync', 'join', setupCode, '--name', 'CI')).status, 0);

  // Bad command lines, and a key the storage does not know, change nothing.
  assert.equal((await run(laptop, 'sync', 'credentials')).status, 2);
  assert.equal((await run(laptop, 'sync', 'credentials', 'extra', '--access-key', 'a', '--secret-key', 'b')).status, 2);
  const refused = await run(laptop, 'sync', 'credentials', '--access-key', fresh.accessKeyId, '--secret-key', fresh.secretAccessKey);
  assert.equal(refused.status, 1);
  assert.match(refused.err, /refused/);
  assert.equal((await run(laptop, 'status', '--json')).json().sync.storage.accessKeyId, old.accessKeyId);

  // The user makes a new key at the provider and gives it to the laptop.
  s3.accepted.push(fresh);
  const changed = await runEnv(laptop, { TODO_ALT_S3_ACCESS_KEY: fresh.accessKeyId, TODO_ALT_S3_SECRET_KEY: fresh.secretAccessKey }, 'sync', 'credentials');
  assert.equal(changed.status, 0, changed.err);
  assert.match(changed.out, /new-key/);
  assert.match(changed.out, /old storage access key still works/);
  assert.doesNotMatch(changed.out, /new-secret/);
  const status = (await run(laptop, 'status', '--json')).json();
  assert.equal(status.sync.storage.accessKeyId, fresh.accessKeyId);
  assert.equal(status.sync.storage.secretAccessKey, undefined, 'no secret in status');
  assert.equal(status.sync.oldCredentialsWork, true);
  assert.match((await run(laptop, 'status')).out, /access key new-key[\s\S]*old storage access key still works/);
  const progress = (await run(laptop, 'sync', 'devices')).out;
  assert.match(progress, /Laptop  \(this one\)  Synced with the new storage key/);
  assert.match(progress, /CI .*Waiting for confirmation/);
  assert.match(progress, /stolen device.*fresh setup code/s);
  const devices = (await run(laptop, 'sync', 'devices', '--json')).json();
  assert.equal(devices.find(d => d.name === 'CI').rotation, 'pending');
  assert.equal(devices.find(d => d.name === 'Laptop').rotation, 'storage');
  // A setup code now carries the new key.
  const code = (await run(laptop, 'sync', 'code', '--json')).json().setupCode;
  assert.equal(decodeSetup(code).storage.accessKeyId, fresh.accessKeyId);

  // The other device takes it up when it syncs...
  await run(laptop, 'add', 'After the change');
  assert.equal((await run(ci, 'sync')).status, 0);
  assert.equal((await run(ci, 'status', '--json')).json().sync.storage.accessKeyId, fresh.accessKeyId);

  assert.match((await run(laptop, 'sync', 'devices')).out, /CI .*Synced with the new storage key/);
  // ...and keeps syncing once the old key is deleted.
  s3.accepted.splice(s3.accepted.findIndex((c) => c.accessKeyId === old.accessKeyId), 1);
  const added = await run(ci, 'add', 'From CI');
  assert.equal(added.status, 0, added.err);
  const titles = (await run(laptop, 'tasks', '--json')).json().map((x) => x.title).sort();
  assert.deepEqual(titles, ['After the change', 'From CI']);
  assert.equal((await run(laptop, 'status', '--json')).json().sync.oldCredentialsWork, false, 'the old key is seen refused');
  assert.equal((await run(ci, 'sync')).status, 0);
  assert.doesNotMatch((await run(laptop, 'sync', 'devices')).out, /stolen device/);
});

test('sync credentials reads the new key from stdin', async (t) => {
  const old = { accessKeyId: 'old-key', secretAccessKey: 'old-secret' };
  const fresh = { accessKeyId: 'new-key', secretAccessKey: 'new-secret' };
  const s3 = await startFakeS3({ credentials: [old, fresh], sign: signRequest });
  t.after(() => s3.close());
  const dir = await tempDir(t);
  await run(dir, 'sync', 'setup', '--endpoint', s3.url, '--bucket', 'todo', '--access-key', old.accessKeyId, '--secret-key', old.secretAccessKey);
  const cli = fileURLToPath(new URL('../bin/todo-alt.mjs', import.meta.url));
  const child = (input, ...args) => new Promise((resolve) => {
    const p = execFile(process.execPath, [cli, '--dir', dir, 'sync', 'credentials', ...args], { env: {} }, (err, stdout, stderr) => resolve({ status: err?.code ?? 0, out: stdout, err: stderr }));
    p.stdin.end(input);
  });
  const wrong = await child(`${fresh.accessKeyId}\n`, '-');
  assert.equal(wrong.status, 2, 'only one of the two');
  const both = await child(`${fresh.accessKeyId}\n${fresh.secretAccessKey}\n`, '-');
  assert.equal(both.status, 0, both.err);
  assert.equal((await run(dir, 'status', '--json')).json().sync.storage.accessKeyId, fresh.accessKeyId);
  const secretOnly = await child(`${old.secretAccessKey}\n`, '-', '--access-key', old.accessKeyId);
  assert.equal(secretOnly.status, 0, secretOnly.err);
  assert.equal((await run(dir, 'status', '--json')).json().sync.storage.accessKeyId, old.accessKeyId);
});

test('license prints the license and the notices, without opening a store', async () => {
  const { main } = await import('../src/cli.js');
  const run = async (...argv) => {
    const out = [];
    const status = await main(argv, { io: { out: (t) => out.push(t), err: () => {} }, env: { TODO_ALT_DIR: '/nonexistent/todo-alt' } });
    return { status, out: out.join('\n') };
  };
  const license = await run('license');
  assert.equal(license.status, 0);
  assert.match(license.out, /Bozeman Pass, Inc\./);
  assert.match((await run('license', 'notices')).out, /Third-party notices/);
  assert.match(JSON.parse((await run('license', '--json')).out).text, /Bozeman Pass/);
  assert.equal((await run('license', 'other')).status, 2);
});
