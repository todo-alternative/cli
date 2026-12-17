// Runs a todo-alt executable as a separate process through set-up, joining
// and syncing between two devices, against the stand-in S3 server. For
// checking a built binary, whose runtime is not the one the tests run on:
// a difference in its Web Crypto or file handling shows up here.
//
//   node tools/smoke.mjs dist/todo-alt-0.1.0-linux-x64
//   node tools/smoke.mjs node bin/todo-alt.mjs
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signRequest } from '../vendor/sync-s3-js/index.js';
import { startFakeS3 } from '../test/vendor/fake-s3.mjs';

const [program, ...prefix] = process.argv.slice(2);
if (!program) throw new Error('Usage: node tools/smoke.mjs <executable> [arguments...]');

const credentials = { accessKeyId: 'smoke', secretAccessKey: 'smoke-secret' };
const s3 = await startFakeS3({ credentials, sign: signRequest });
const base = mkdtempSync(join(tmpdir(), 'todo-alt-smoke-'));
// Asynchronously: the S3 server runs in this process, and must keep serving.
const run = promisify(execFile);
const maxBuffer = 1 << 24; // the notices are over 1 MB
const todo = async (dir, ...args) => (await run(program, [...prefix, '--dir', join(base, dir), ...args], { encoding: 'utf8', maxBuffer })).stdout;
const check = (ok, what) => {
  if (!ok) throw new Error(`Smoke test failed: ${what}`);
  console.log(`ok  ${what}`);
};

try {
  console.log((await todo('a', '--version')).trim());
  check((await todo('a', 'license')).includes('Bozeman Pass, Inc.'), 'has its license');
  check((await todo('a', 'license', 'notices')).includes('the Deno authors'), 'has the third-party notices');
  await todo('a', 'add', 'First', '--due', 'tomorrow', '--repeat', 'weekly');
  await todo('a', 'sync', 'setup', '--endpoint', s3.url, '--bucket', 'smoke', '--access-key', credentials.accessKeyId, '--secret-key', credentials.secretAccessKey, '--name', 'A');
  check(JSON.parse(await todo('a', 'status', '--json')).sync.setUp, 'set up sync');
  const { setupCode } = JSON.parse(await todo('a', 'sync', 'code', '--json'));
  await todo('b', 'sync', 'join', setupCode, '--name', 'B');
  check(JSON.parse(await todo('b', 'tasks', '--json')).some((t) => t.title === 'First'), 'joined, and received the task');
  await todo('b', 'add', 'Second');
  check(JSON.parse(await todo('a', 'tasks', '--json')).some((t) => t.title === 'Second'), 'a change came back');
  check(JSON.parse(await todo('a', 'sync', 'devices', '--json')).length === 2, 'both devices listed');
} finally {
  await s3.close();
  rmSync(base, { recursive: true, force: true });
}
