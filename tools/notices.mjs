// Writes THIRD-PARTY-NOTICES.txt: the license notices of the code from others
// in the built executables. The program itself has none; all of it comes with
// the Deno runtime that `deno compile` puts in them. Deno publishes no such
// file, so this makes one from its source, at the version in .deno-version:
//
//   node tools/notices.mjs
//
// Run it after changing .deno-version, and commit the result. tools/build.mjs
// refuses to build with another version of Deno. Needs the network, tar and
// cargo (only to resolve and download the crates; nothing is compiled).
//
// It errs towards including too much: a crate is listed if any of the
// platforms might use it. It stops if it finds no license text for something,
// or a license that is not in ACCEPTED: look at that one before adding it.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGETS } from './targets.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const version = readFileSync(join(root, '.deno-version'), 'utf8').trim();

// Of these, MPL-2.0 alone asks for more than a notice: that people be told
// where to get the source of those files, which the list of crates does.
const ACCEPTED = new Set(['MIT', 'MIT-0', 'Apache-2.0', 'Apache-2.0 WITH LLVM-exception', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD',
  'Zlib', 'Unicode-3.0', 'Unlicense', 'CC0-1.0', 'BSL-1.0', 'bzip2-1.0.6', 'CDLA-Permissive-2.0', 'MPL-2.0', 'MPL-2.0+']);
// Crates that name a file instead of a license, and what is in it.
const LICENSE_OF = { 'libuv-sys-lite': 'MIT' };
// Crates that do not say where their repository is.
const REPOSITORY_OF = { 'zune-core': 'https://github.com/etemesi254/zune-image', 'cranelift-assembler-x64': 'https://github.com/bytecodealliance/wasmtime' };
// Crates that say they are under the MIT license (or a choice of it) but come
// with no usable text of it, nor have one in their repository; and who wrote them.
const MIT_WITHOUT_TEXT = {
  deno_native_certs: 'the Deno authors', deno_tunnel: 'the Deno authors', 'rustls-tokio-stream': 'the Deno authors',
  'derive-io': 'Matt Mastracci', 'lcms2-sys': 'Kornel Lesiński', sacabase: 'Amos Wenger', sptr: 'the sptr authors',
};
// Crates in the public domain, which need no notice.
const PUBLIC_DOMAIN = new Set(['hexf-parse']);

const NAMED = /^(licen[sc]e|copying|copyright|notice|unlicense)/i;
const NOT_TEXT = /\.(py|rs|js|mjs|ts|gn|gni|c|cc|h|html)$/i;
// Directories and files in crates that are not part of what is compiled.
const NOT_SHIPPED = /(^|\/)(tests?|docs?|examples|benches|contrib|LicenseProtection|sqlcipher|LICENSE-BUILDTOOLS)(\/|$)/;

// What V8 is built with, as submodules of rusty_v8, and the license of each.
const V8_PARTS = [
  ['third_party/icu', 'LICENSE'], ['third_party/abseil-cpp', 'LICENSE'], ['third_party/simdutf', 'LICENSE'],
  ['third_party/fp16/src', 'LICENSE'], ['third_party/fast_float/src', 'LICENSE-MIT'], ['third_party/dragonbox/src', 'LICENSE-Apache2-LLVM'],
  ['third_party/highway/src', 'LICENSE'], ['third_party/libc++/src', 'LICENSE.TXT'], ['third_party/libc++abi/src', 'LICENSE.TXT'],
  ['third_party/libunwind/src', 'LICENSE.TXT'], ['third_party/llvm-libc/src', 'LICENSE.TXT'],
];
// Part of Chromium, and under its license, which is not in the submodule.
const CHROMIUM_PARTS = ['third_party/partition_alloc'];

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url).catch((err) => ({ ok: false, status: err.message }));
    if (res.ok) return res;
    if (res.status === 404) return null;
    if (attempt === 5) throw new Error(`${url}: ${res.status}`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}
const textAt = async (url) => (await get(url))?.text() ?? null;
async function fileIn(repo, commit, path) {
  const github = repo.match(/^https:\/\/github\.com\/([^/]+\/[^/]+?)(\.git)?(\/.*)?$/);
  if (github) return textAt(`https://raw.githubusercontent.com/${github[1]}/${commit}/${path}`);
  const text = await textAt(`${repo.replace(/\.git$/, '')}/+/${commit}/${path}?format=TEXT`);
  return text && Buffer.from(text, 'base64').toString('utf8');
}

// text -> what it covers. The same text is printed once.
const texts = new Map();
function add(what, text) {
  const clean = text.replaceAll('\r\n', '\n').replace(/[ \t\f]+$/gm, '').replace(/^\n+|\n+$/g, '');
  if (!clean) throw new Error(`Empty license text for ${what}`);
  const key = clean.replace(/\s+/g, ' ');
  if (!texts.has(key)) texts.set(key, { text: clean, covers: new Set() });
  texts.get(key).covers.add(what);
}

const work = mkdtempSync(join(tmpdir(), 'todo-alt-notices-'));
const crates = new Map();
const missing = [];
try {
  // Deno itself.
  const source = `https://github.com/denoland/deno/archive/refs/tags/v${version}.tar.gz`;
  const archive = await get(source);
  if (!archive) throw new Error(`No Deno ${version}: ${source}`);
  writeFileSync(join(work, 'deno.tar.gz'), Buffer.from(await archive.arrayBuffer()));
  execFileSync('tar', ['xzf', 'deno.tar.gz'], { cwd: work });
  const deno = join(work, `deno-${version}`);
  const mit = readFileSync(join(deno, 'LICENSE.md'), 'utf8');
  add(`Deno ${version}`, mit);

  // Code from others within Deno's own files (much of it Node's), which has
  // its notices in comments.
  const OWN = /^copyright (\d{4}(-\d{4})? )?the deno authors\. (all rights reserved\. )?mit license\.?$/i;
  for (const dir of ['ext', 'runtime', 'libs', 'cli/rt']) {
    for (const entry of readdirSync(join(deno, dir), { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      if (!entry.isFile() || !/\.(js|mjs|cjs|ts|rs|c|h)$/.test(entry.name) || /\/(tests?|testdata|benches)\//.test(path)) continue;
      const comments = readFileSync(path, 'utf8').match(/\/\*[\s\S]*?\*\/|(^[ \t]*\/\/.*\n?)+/gm) ?? [];
      for (const comment of comments) {
        if (!/copyright/i.test(comment)) continue;
        const lines = comment.split('\n').map((l) => l.replace(/^\s*(\/\*+!?|\*+\/|\*(?!\/)|\/\/[/!]?) ?/, '').replace(/\s*\*+\/\s*$/, '').trimEnd())
          .filter((l) => !OWN.test(l.trim()));
        if (/copyright/i.test(lines.join('\n'))) add(`Parts of Deno ${version}`, lines.join('\n'));
      }
    }
  }

  // The Rust standard library, which is linked into every Rust program.
  const rust = readFileSync(join(deno, 'rust-toolchain.toml'), 'utf8').match(/channel = "([^"]+)"/)[1];
  for (const file of ['LICENSE-MIT', 'LICENSE-APACHE']) {
    const text = await fileIn('https://github.com/rust-lang/rust', rust, file);
    if (text) add(`Rust standard library ${rust}`, text);
    else missing.push(`Rust ${rust} ${file}`);
  }

  // The crates in the runtime (denort), for every platform built for. Not
  // those only used while compiling it: build scripts and procedural macros.
  for (const target of Object.values(TARGETS)) {
    const meta = JSON.parse(execFileSync('cargo', ['metadata', '--locked', '--format-version', '1', '--filter-platform', target, '--manifest-path', join(deno, 'cli/rt/Cargo.toml')],
      { cwd: root, maxBuffer: 1 << 28, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
    const packages = new Map(meta.packages.map((p) => [p.id, p]));
    const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
    const todo = [meta.packages.find((p) => p.name === 'denort').id];
    const seen = new Set();
    while (todo.length) {
      const id = todo.pop();
      const p = packages.get(id);
      if (seen.has(id) || p.targets.some((t) => t.kind.includes('proc-macro'))) continue;
      seen.add(id);
      if (p.source) crates.set(`${p.name} ${p.version}`, p); // the others are Deno's own
      for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) todo.push(d.pkg);
    }
  }

  for (const [what, p] of crates) {
    const license = p.license ?? LICENSE_OF[p.name];
    const names = license?.replace(/[()]/g, '').split(/ AND | OR |\s*\/\s*/) ?? [];
    if (!names.length || !names.every((n) => ACCEPTED.has(n))) missing.push(`${what}: its license is ${license ?? `in ${p.license_file}`}`);
    const dir = dirname(p.manifest_path);
    const found = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name).slice(dir.length + 1))
      .filter((f) => NAMED.test(basename(f)) && !NOT_TEXT.test(f) && !NOT_SHIPPED.test(f));
    for (const f of found) add(what, readFileSync(join(dir, f), 'utf8'));
    if (found.some((f) => !f.includes('/'))) continue;

    // The crate came without its license: look in its repository.
    let any = false;
    let vcs = {};
    try { vcs = JSON.parse(readFileSync(join(dir, '.cargo_vcs_info.json'), 'utf8')); } catch { /* none */ }
    const places = [...new Set([vcs.path_in_vcs ? `${vcs.path_in_vcs}/` : '', ''])];
    const repository = (REPOSITORY_OF[p.name] ?? p.repository)?.replace(/^http:/, 'https:');
    // The commit it was published from may not be there; then the latest.
    const where = [...new Set([vcs.git?.sha1, 'HEAD'])].filter(Boolean).flatMap((c) => places.map((place) => [c, place]));
    for (const [commit, place] of repository ? where : []) {
      for (const f of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'LICENSE-MIT.md', 'LICENSE-MIT.txt', 'LICENSE-APACHE', 'LICENSE_MIT', 'COPYING']) {
        const text = await fileIn(repository, commit, place + f);
        if (text && text.length > 200) { add(what, text); any = true; }
      }
      if (any) break;
    }
    if (!any && MIT_WITHOUT_TEXT[p.name] && names.includes('MIT')) {
      add(what, mit.replace(/^Copyright .*$/m, `Copyright (c) ${MIT_WITHOUT_TEXT[p.name]}`));
      any = true;
    }
    if (!any && !PUBLIC_DOMAIN.has(p.name)) missing.push(`${what}: no license text (${license}; ${p.repository}; by ${p.authors.join(', ')})`);
  }

  // V8 and what is built into it.
  const v8 = [...crates.values()].find((p) => p.name === 'v8');
  const tree = async (repo, commit) => (await (await get(`https://api.github.com/repos/${repo}/git/trees/${commit}?recursive=1`)).json()).tree;
  const modules = await textAt(`https://raw.githubusercontent.com/denoland/rusty_v8/v${v8.version}/.gitmodules`);
  const urls = new Map([...modules.matchAll(/path = (\S+)\s+url = (\S+)/g)].map((m) => [m[1], m[2]]));
  const commits = new Map((await tree('denoland/rusty_v8', `v${v8.version}`)).filter((e) => e.type === 'commit').map((e) => [e.path, e.sha]));
  for (const { path } of (await tree('denoland/v8', commits.get('v8'))).filter((e) => e.type === 'blob')) {
    if (!NAMED.test(basename(path)) || NOT_TEXT.test(path) || NOT_SHIPPED.test(path) || /^(tools|testing)\//.test(path) || /googletest|valgrind/.test(path)) continue;
    const part = path.startsWith('third_party/') ? `${path.split('/')[1]}, in V8` : 'V8';
    add(`${part} (v8 ${v8.version})`, await fileIn(urls.get('v8'), commits.get('v8'), path));
  }
  for (const [path, file] of V8_PARTS) {
    const text = commits.has(path) && await fileIn(urls.get(path), commits.get(path), file);
    const name = path.split('/')[1];
    if (text) add(`${name}, in V8 (v8 ${v8.version})`, text);
    else missing.push(`V8's ${path}/${file}`);
  }
  const chromium = await fileIn('https://github.com/chromium/chromium', 'HEAD', 'LICENSE');
  for (const path of CHROMIUM_PARTS) {
    if (chromium) add(`${path.split('/')[1]}, in V8 (v8 ${v8.version})`, chromium);
    else missing.push(`V8's ${path}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (missing.length) {
  console.error(`Not written. To be looked into:\n  ${missing.join('\n  ')}`);
  process.exit(1);
}

const line = '='.repeat(78);
const byName = (a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1);
const mpl = [...crates].filter(([, p]) => /MPL/.test(p.license));
const out = [`Third-party notices for todo-alt

The todo-alt executables contain the Deno runtime, version ${version}
(https://github.com/denoland/deno), which is built with code from the projects
below, under their licenses. todo-alt's own code is under the license in
LICENSE.txt, and is not covered by these. Not every executable contains all of
them. The list is made by tools/notices.mjs.`];
if (mpl.length) {
  out.push(`The source code of these, which are used unmodified and are under the Mozilla
Public License 2.0, can be had at the addresses given:

${mpl.map(([what, p]) => `  ${what}: https://crates.io/crates/${p.name}/${p.version}\n    ${p.repository}`).sort(byName).join('\n')}`);
}
const entries = [...texts.values()].map((t) => ({ text: t.text, covers: [...t.covers].sort(byName) }));
entries.sort((a, b) => byName(a.covers[0], b.covers[0]));
// Deno's own license first.
entries.sort((a, b) => b.covers.includes(`Deno ${version}`) - a.covers.includes(`Deno ${version}`));
for (const { text, covers } of entries) out.push(`${line}\n${covers.join('\n')}\n${line}\n\n${text}`);
writeFileSync(join(root, 'THIRD-PARTY-NOTICES.txt'), `${out.join('\n\n')}\n`);
console.log(`THIRD-PARTY-NOTICES.txt: Deno ${version}, ${crates.size} crates, ${texts.size} texts`);
