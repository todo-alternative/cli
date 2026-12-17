// The command line: options, the lock, opening the store, syncing around a
// command, and printing.
//
// Exit status: 0 done; 1 failed; 2 the command line was wrong; 3 the
// command was done but sync failed (it is kept here and sent next time).

import { parseArgs } from 'node:util';
import { mkdir, readFile } from 'node:fs/promises';
import { TodoStore } from '../vendor/store-js/index.js';
import { createDeviceSync } from '../vendor/sync-s3-js/index.js';
import { FileBackend } from './file-backend.js';
import { acquireLock } from './lock.js';
import { dataDir } from './paths.js';
import { UsageError } from './input.js';
import { COMMANDS, STORAGE_KEY } from './commands.js';

export const VERSION = '0.1.0';

const OPTIONS = {
  // everywhere
  json: { type: 'boolean' },
  dir: { type: 'string' },
  offline: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
  // tasks
  list: { type: 'string', short: 'l' },
  due: { type: 'string', short: 'd' },
  note: { type: 'string', short: 'n' },
  title: { type: 'string', short: 't' },
  repeat: { type: 'string', short: 'r' },
  remind: { type: 'string' },
  important: { type: 'boolean', short: 'i' },
  'not-important': { type: 'boolean' },
  myday: { type: 'boolean', short: 'm' },
  'not-myday': { type: 'boolean' },
  completed: { type: 'boolean', short: 'c' },
  before: { type: 'string' },
  // lists
  group: { type: 'string', short: 'g' },
  out: { type: 'string', short: 'o' },
  // sync
  name: { type: 'string' },
  endpoint: { type: 'string' },
  region: { type: 'string' },
  bucket: { type: 'string' },
  prefix: { type: 'string' },
  'access-key': { type: 'string' },
  'secret-key': { type: 'string' },
  addressing: { type: 'string' },
};

export function usage() {
  return `todo-alt ${VERSION}: todo-alternative from the command line

Usage: todo-alt <command> [arguments] [options]

Commands:
${Object.values(COMMANDS).map((c) => `  ${c.help}`).join('\n')}
  license [notices]    print the license, or the notices of the code from others in the executables

Tasks, steps and lists are named by id, or by the start of it (as shown);
lists and groups also by name, and the built-in list as "tasks".

Task options (add, edit):
  -l, --list L        the list            -d, --due D        YYYY-MM-DD, today, tomorrow, +N, none
  -i, --important     (--not-important)   -m, --myday        (--not-myday)
  -n, --note N        the note            -t, --title T      (edit)
  -r, --repeat R      daily, weekly, monthly, yearly, weekdays, "every 2 weeks", "weekly on mon,thu", none
      --remind T      YYYY-MM-DDTHH:MM (local), none
Listing: -c, --completed   include completed tasks
List options (list add, move): -g, --group G   the group to put it in, or none
  --before L          (list move, group move) the list or group to go ahead of; otherwise last

Sync setup (or TODO_ALT_S3_ENDPOINT, _BUCKET, _REGION, _PREFIX, _ACCESS_KEY, _SECRET_KEY, _ADDRESSING):
  --endpoint URL --bucket B [--region R] [--prefix P] --access-key K --secret-key S [--addressing path|virtual]
  --name N            this device's name among the others
sync credentials [-]: a new access key for the storage, passed on to the other devices; from
  --access-key K --secret-key S, TODO_ALT_S3_ACCESS_KEY and _SECRET_KEY, or stdin (-: the two, one to a line)

Everywhere:
  --json              print data as JSON
  --dir DIR           where the data is kept (or TODO_ALT_DIR)
  --offline           do not sync before and after the command
  -h, --help, --version

When sync is set up, each command syncs first and, if it changed anything,
again afterwards. Exit status: 0 done, 1 failed, 2 bad command line,
3 done here but sync failed (it is sent next time).`;
}

// io: { out(text), err(text) }. env: the environment (TODO_ALT_DEBUG=1 for
// stack traces). -> exit status.
export async function main(argv, { io = defaultIo, env = process.env } = {}) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (err) {
    io.err(`${err.message}\nRun "todo-alt --help" for usage.`);
    return 2;
  }
  const opts = parsed.values;
  const [name, ...args] = parsed.positionals;
  if (opts.version) {
    io.out(VERSION);
    return 0;
  }
  if (opts.help || !name || name === 'help') {
    io.out(usage());
    return name || opts.help ? 0 : 2;
  }
  // Not among COMMANDS, as it needs no store.
  if (name === 'license') {
    if (args.length > 1 || (args.length && args[0] !== 'notices')) {
      io.err('Usage: todo-alt license [notices]');
      return 2;
    }
    try {
      const file = args.length ? 'THIRD-PARTY-NOTICES.txt' : 'LICENSE.txt';
      const text = (await readFile(new URL(`../${file}`, import.meta.url), 'utf8')).trimEnd();
      io.out(opts.json ? JSON.stringify({ text }, null, 2) : text);
      return 0;
    } catch (err) {
      io.err(err.message);
      return 1;
    }
  }
  const command = COMMANDS[name];
  if (!command) {
    io.err(`Unknown command: ${name}\nRun "todo-alt --help" for usage.`);
    return 2;
  }

  const dir = dataDir(opts.dir, env);
  let release = null;
  let store = null;
  let status = 0;
  const warn = (text) => io.err(text);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    release = await acquireLock(dir);
    store = await TodoStore.open({ backend: await FileBackend.open(dir) });
    let failed = null;
    store.onError((err) => { failed = err; });

    const makeDevice = (storage) => createDeviceSync({ replica: store.replica, storage, extractableKeys: true });
    const storage = await store.replica.getMeta(STORAGE_KEY);
    const ctx = { store, device: storage ? makeDevice(storage) : null, makeDevice, opts, args, dir, env, syncResult: null, syncFailed: null };

    const autoSync = command.sync !== false && !opts.offline && ctx.device;
    const syncFailed = (err) => {
      const cause = err.cause?.code ?? err.cause?.message;
      warn(`Sync failed: ${err.message}${cause ? ` (${cause})` : ''}`);
    };
    const round = async () => {
      try {
        ctx.syncResult = await ctx.device.sync();
        for (const w of ctx.syncResult.warnings ?? []) warn(`Sync: ${w}`);
        return true;
      } catch (err) {
        syncFailed(err);
        return false;
      }
    };

    let synced = true;
    if (autoSync) synced = await round();
    let changed = false;
    store.subscribe(({ origin }) => { if (origin !== 'remote' || name === 'import') changed = true; });
    const result = await command.run(ctx);
    await store.flushed();
    if (failed) throw failed;
    // If the first round failed, a second is unlikely to do better.
    if (autoSync && changed && synced) synced = await round();
    // A command that syncs itself (sync: false) may have done what it was
    // asked and then had a round fail.
    if (ctx.syncFailed) {
      syncFailed(ctx.syncFailed);
      synced = false;
    }
    if (!synced) status = 3;

    if (opts.json) io.out(JSON.stringify(result.data, null, 2));
    else if (result.text) io.out(result.text);
  } catch (err) {
    if (err instanceof UsageError) {
      io.err(err.message);
      status = 2;
    } else {
      io.err(env.TODO_ALT_DEBUG ? err.stack : err.message);
      status = 1;
    }
  } finally {
    if (store) await store.close().catch(() => {});
    if (release) await release();
  }
  return status;
}

const defaultIo = {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
};
