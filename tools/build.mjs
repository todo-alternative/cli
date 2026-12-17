// Single-file executables, for machines without Node, made with
// `deno compile`. The code is the same plain ES modules Node runs; Deno
// embeds them with its runtime, and can build for every platform from one
// machine. See the overview repository's decisions (25) for why Deno.
//
//   node tools/build.mjs                 every target, into dist/
//   node tools/build.mjs linux-x64 ...   only these
//
// Needs `deno` on the PATH (or DENO=/path/to/deno), of the version in
// .deno-version: THIRD-PARTY-NOTICES.txt is for that one (tools/notices.mjs).
// The license and the notices are put both in the executables, for
// `todo-alt license`, and beside them.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGETS } from './targets.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// What the program may do: read and write its data directory (and files
// named for import and export), reach the storage, and read the environment
// (HOME, TODO_ALT_*). --allow-sys for os.hostname(), the default device
// name; --allow-run for process.kill(pid, 0), checking whether the holder of
// a lock is still alive.
const PERMISSIONS = ['--allow-read', '--allow-write', '--allow-net', '--allow-env', '--allow-sys', '--allow-run'];

const wanted = process.argv.slice(2);
for (const name of wanted) if (!TARGETS[name]) throw new Error(`Unknown target ${name}; one of ${Object.keys(TARGETS).join(', ')}`);
const deno = process.env.DENO || 'deno';
const pinned = readFileSync(join(root, '.deno-version'), 'utf8').trim();
const actual = execFileSync(deno, ['--version'], { encoding: 'utf8' }).match(/^deno (\S+)/)?.[1];
const notices = readFileSync(join(root, 'THIRD-PARTY-NOTICES.txt'), 'utf8').match(/Deno runtime, version (\S+)/)?.[1];
if (actual !== pinned) throw new Error(`This is Deno ${actual}; .deno-version has ${pinned}`);
if (notices !== pinned) throw new Error(`THIRD-PARTY-NOTICES.txt is for Deno ${notices}, not ${pinned}: run npm run notices`);
const TEXTS = ['LICENSE.txt', 'THIRD-PARTY-NOTICES.txt'];
mkdirSync(join(root, 'dist'), { recursive: true });

for (const name of wanted.length ? wanted : Object.keys(TARGETS)) {
  const output = join(root, 'dist', `todo-alt-${version}-${name}${name.startsWith('windows') ? '.exe' : ''}`);
  execFileSync(deno, [
    'compile', '--quiet', '--no-check', ...PERMISSIONS,
    ...TEXTS.flatMap((f) => ['--include', join(root, f)]),
    '--target', TARGETS[name],
    '--output', output,
    join(root, 'bin', 'todo-alt.mjs'),
  ], { stdio: 'inherit', cwd: root });
  console.log(output);
}
for (const f of TEXTS) copyFileSync(join(root, f), join(root, 'dist', f));
