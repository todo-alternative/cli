// Single-file executables, for machines without Node, made with
// `deno compile`. The code is the same plain ES modules Node runs; Deno
// embeds them with its runtime, and can build for every platform from one
// machine. See the overview repository's decisions (25) for why Deno.
//
//   node tools/build.mjs                 every target, into dist/
//   node tools/build.mjs linux-x64 ...   only these
//
// Needs `deno` on the PATH (or DENO=/path/to/deno).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

export const TARGETS = {
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'macos-x64': 'x86_64-apple-darwin',
  'macos-arm64': 'aarch64-apple-darwin',
  'windows-x64': 'x86_64-pc-windows-msvc',
};

// What the program may do: read and write its data directory (and files
// named for import and export), reach the storage, and read the environment
// (HOME, TODO_ALT_*). --allow-sys for os.hostname(), the default device
// name; --allow-run for process.kill(pid, 0), checking whether the holder of
// a lock is still alive.
const PERMISSIONS = ['--allow-read', '--allow-write', '--allow-net', '--allow-env', '--allow-sys', '--allow-run'];

const wanted = process.argv.slice(2);
for (const name of wanted) if (!TARGETS[name]) throw new Error(`Unknown target ${name}; one of ${Object.keys(TARGETS).join(', ')}`);
const deno = process.env.DENO || 'deno';
mkdirSync(join(root, 'dist'), { recursive: true });

for (const name of wanted.length ? wanted : Object.keys(TARGETS)) {
  const output = join(root, 'dist', `todo-alt-${version}-${name}${name.startsWith('windows') ? '.exe' : ''}`);
  execFileSync(deno, [
    'compile', '--quiet', '--no-check', ...PERMISSIONS,
    '--target', TARGETS[name],
    '--output', output,
    join(root, 'bin', 'todo-alt.mjs'),
  ], { stdio: 'inherit', cwd: root });
  console.log(output);
}
