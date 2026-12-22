// Makes screenshots/terminal.svg, for the README and the web site: commands
// and what they print, as in a terminal.
//
//   npm run screenshots
//
// The output is the program's own, with the made-up tasks of store-js (demo/).
// Those are for one particular day, so the clock is set to the moment the
// file says it was exported, and the time zone to UTC. The picture is drawn as
// text, so it needs nothing installed, and the tests check it is up to date.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const demo = join(root, 'test/vendor/demo-backup.json');
export const file = join(root, 'screenshots/terminal.svg');

const COMMANDS = ['tasks garden', 'done 8991', 'show 4758'];

const COLUMNS = 80;
const CHAR = 9; // the width of a character, at SIZE
const SIZE = 15;
const LINE = 21;
const MARGIN = 22;
const BAR = 38;

async function run() {
  const now = Date.parse(JSON.parse(await readFile(demo, 'utf8')).exportedAt);
  const realNow = Date.now;
  const realZone = process.env.TZ;
  const dir = await mkdtemp(join(tmpdir(), 'todo-alt-screenshots-'));
  const lines = [];
  const io = { out: (text) => lines.push(...text.split('\n').map((text) => ({ text }))), err: (text) => { throw new Error(text); } };
  const todoAlt = async (args, to) => {
    const status = await main(args, { io: to, env: { TODO_ALT_DIR: dir } });
    if (status !== 0) throw new Error(`todo-alt ${args.join(' ')}: exit status ${status}`);
  };
  try {
    process.env.TZ = 'UTC';
    Date.now = () => now;
    await todoAlt(['import', demo], { ...io, out: () => {} });
    for (const command of COMMANDS) {
      if (lines.length) lines.push({ text: '' });
      lines.push({ text: `todo-alt ${command}`, typed: true });
      await todoAlt(command.split(' '), io);
    }
  } finally {
    Date.now = realNow;
    if (realZone === undefined) delete process.env.TZ;
    else process.env.TZ = realZone;
    await rm(dir, { recursive: true, force: true });
  }
  return lines;
}

const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export async function picture() {
  const lines = await run();
  const tooLong = lines.find((l) => l.text.length + (l.typed ? 2 : 0) > COLUMNS);
  if (tooLong) throw new Error(`Longer than ${COLUMNS} characters: ${tooLong.text}`);
  const width = COLUMNS * CHAR + 2 * MARGIN;
  const height = BAR + lines.length * LINE + MARGIN;
  // Each column (what two spaces or more set apart) is placed by itself, as
  // SVG makes several spaces one. textLength keeps the characters in line
  // whichever font the reader has.
  const text = (s, column, y, colour) => [...s.matchAll(/\S+(?: \S+)*/g)].map(({ 0: t, index }) =>
    `<text x="${MARGIN + (column + index) * CHAR}" y="${y}" textLength="${t.length * CHAR}" fill="${colour}">${escape(t)}</text>`);
  const body = lines.flatMap(({ text: s, typed }, i) => {
    const y = BAR + i * LINE + SIZE;
    if (typed) return [...text('$', 0, y, '#7fb0f5'), ...text(s, 2, y, '#ffffff')];
    return text(s, 0, y, '#c9ced8');
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<title>todo-alt in a terminal</title>
<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="9" fill="#16181d" stroke="#454b57"/>
<circle cx="24" cy="19" r="5.5" fill="#454b57"/><circle cx="43" cy="19" r="5.5" fill="#454b57"/><circle cx="62" cy="19" r="5.5" fill="#454b57"/>
<g font-family="ui-monospace, 'Cascadia Mono', Menlo, Consolas, 'DejaVu Sans Mono', monospace" font-size="${SIZE}">
${body.join('\n')}
</g>
</svg>
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mkdir(join(root, 'screenshots'), { recursive: true });
  await writeFile(file, await picture());
  console.log('screenshots/terminal.svg');
}
