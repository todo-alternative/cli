// Copies the libraries the command-line client uses from their own
// repositories into this one, so it runs with no install or build step.
//
//   node tools/vendor.mjs           refresh the copies
//   node tools/vendor.mjs --check   exit 1 if any copy differs from its source
//
// The repositories are expected next to this one. Set LIBS_DIR if they are
// somewhere else.
import { cp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const libs = resolve(process.env.LIBS_DIR || join(root, '..'));

// [source, relative to the directory holding the repositories; copy, relative to this repository]
export const COPIES = [
  ['store-js/src', 'vendor/store-js'],
  ['sync-s3-js/src', 'vendor/sync-s3-js'],
  // Used only by the tests.
  ['sync-s3-js/tools/fake-s3.mjs', 'test/vendor/fake-s3.mjs'],
  // For the screenshot.
  ['store-js/demo/demo-backup.json', 'test/vendor/demo-backup.json'],
];

// Why a copy might not match what others will get from the source repository:
// changes there to the copied paths that are not committed, or commits not
// pushed. Copying them is allowed (while working on both at once), but the
// copy then holds what only this machine has.
function unshared(repo, paths) {
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd();
  const out = [];
  try {
    const dirty = git('status', '--porcelain', '--', ...paths);
    if (dirty) out.push(`uncommitted changes:\n${dirty.replace(/^/gm, '    ')}`);
  } catch {
    return out; // not a git repository
  }
  try {
    const ahead = Number(git('rev-list', '--count', '@{upstream}..HEAD'));
    if (ahead) out.push(`${ahead} commit${ahead === 1 ? '' : 's'} not pushed`);
  } catch {
    // no upstream branch
  }
  return out;
}

async function files(path) {
  if (!existsSync(path)) return [];
  if ((await stat(path)).isFile()) return [''];
  const out = [];
  for (const entry of await readdir(path, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) out.push(relative(path, join(entry.parentPath, entry.name)));
  }
  return out.sort();
}

// Files that differ between the sources and the copies, as paths in this
// repository. null if none of the source repositories are there.
export async function differences() {
  const diff = [];
  let found = false;
  for (const [from, to] of COPIES) {
    const source = join(libs, from);
    const target = join(root, to);
    if (!existsSync(source)) continue;
    found = true;
    const [a, b] = await Promise.all([files(source), files(target)]);
    for (const f of new Set([...a, ...b])) {
      const same = a.includes(f) && b.includes(f) && (await readFile(join(source, f))).equals(await readFile(join(target, f)));
      if (!same) diff.push(join(to, f));
    }
  }
  return found ? diff : null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const diff = await differences();
  if (diff === null) {
    console.error(`No library repositories found in ${libs}`);
    process.exit(1);
  }
  if (process.argv.includes('--check')) {
    if (diff.length) console.error(`Vendored copies are out of date:\n  ${diff.join('\n  ')}\nRun: npm run vendor`);
    process.exit(diff.length ? 1 : 0);
  }
  const byRepo = Map.groupBy(COPIES, ([from]) => from.split('/')[0]);
  for (const [repo, copies] of byRepo) {
    if (!existsSync(join(libs, repo))) continue;
    const paths = copies.map(([from]) => from.slice(repo.length + 1));
    for (const w of unshared(join(libs, repo), paths)) console.warn(`warning: ${repo} has ${w}`);
  }
  for (const [from, to] of COPIES) {
    if (!existsSync(join(libs, from))) {
      console.warn(`skipped ${to}: ${from} not found`);
      continue;
    }
    await rm(join(root, to), { recursive: true, force: true });
    await cp(join(libs, from), join(root, to), { recursive: true });
  }
  console.log(`Vendored copies updated (${diff.length} file${diff.length === 1 ? '' : 's'} changed)`);
}
