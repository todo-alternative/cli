import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.js';

// A fresh data directory, removed when the test ends.
export async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'todo-alt-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// Runs the command line against `dir`. -> { status, out, err, json() }
export const run = (dir, ...argv) => runEnv(dir, {}, ...argv);

// The same, with these environment variables.
export async function runEnv(dir, env, ...argv) {
  const out = [];
  const err = [];
  const status = await main([...argv, '--dir', dir], {
    io: { out: (s) => out.push(s), err: (s) => err.push(s) },
    env,
  });
  const text = out.join('\n');
  return { status, out: text, err: err.join('\n'), json: () => JSON.parse(text) };
}
