// The commands. Each takes the context ({ store, device, opts, args, ... })
// and returns { data, text }: data is printed as JSON with --json, text
// otherwise.
//
// Commands with `sync: false` handle sync themselves; for the rest, the
// caller syncs before running them, and again afterwards if they changed
// anything (see cli.js).

import { hostname } from 'node:os';
import { readFile, writeFile } from 'node:fs/promises';
import { INBOX } from '../vendor/store-js/index.js';
import { createDeviceSync, decodeSetup, normalizeStorage } from '../vendor/sync-s3-js/index.js';
import { UsageError, parseDate, parseTime, parseRepeat, pickById, pickList, pickGroup, pickView, pickTask, pickStep } from './input.js';
import { taskLine, taskDetail } from './format.js';

export const STORAGE_KEY = 'cli.storage';

const listName = (store, id) => (id === INBOX ? 'Tasks' : store.getList(id)?.name ?? id);
const viewName = (store, view) => ({ myday: 'My Day', important: 'Important', planned: 'Planned' })[view] ?? listName(store, view);

function need(args, n, usage) {
  if (args.length < n) throw new UsageError(`Usage: todo-alt ${usage}`);
}

async function readInput(path) {
  if (path === '-') {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString('utf8');
  }
  return readFile(path, 'utf8');
}

// ------------------------------------------------------------ lists

function lists({ store }) {
  const counts = store.counts();
  const row = (l, group = null) => ({ id: l.id, name: l.name, smart: false, open: counts[l.id], group });
  const rows = [
    { id: 'myday', name: 'My Day', smart: true, open: counts.myday },
    { id: 'important', name: 'Important', smart: true, open: counts.important },
    { id: 'planned', name: 'Planned', smart: true, open: counts.planned },
    { id: INBOX, name: 'Tasks', smart: false, open: counts[INBOX] },
    ...store.outline().flatMap(({ list: l, group, lists: inIt }) => (group ? inIt.map((i) => row(i, { id: group.id, name: group.name })) : [row(l)])),
  ];
  const line = (r) => `${(r.smart || r.id === INBOX ? r.id : r.id.slice(0, 8)).padEnd(10)}${r.group ? '  ' : ''}${r.name}  (${r.open})`;
  const lines = rows.slice(0, 4).map(line);
  for (const { list: l, group, lists: inIt } of store.outline()) {
    if (group) lines.push(`${group.id.slice(0, 8).padEnd(10)}${group.name}:`, ...inIt.map((i) => line(row(i, group))));
    else lines.push(line(row(l)));
  }
  return {
    data: rows,
    text: lines.join('\n'),
  };
}

// What --before names, for a list or group in no group: a list in no group,
// or a group.
function pickOutside(store, ref) {
  const all = store.outline().map((o) => o.group ?? o.list);
  const byName = all.filter((i) => i.name.toLowerCase() === String(ref).trim().toLowerCase());
  if (byName.length > 1) throw new UsageError(`More than one list or group is called "${ref}"; use its id`);
  return byName[0]?.id ?? pickById(all, ref, 'list or group outside the groups').id;
}

function list({ store, args, opts }) {
  const [sub, ...rest] = args;
  if (sub === 'add') {
    need(rest, 1, 'list add <name> [--group G]');
    const id = store.createList(rest.join(' '), { groupId: opts.group === undefined ? null : pickGroup(store, opts.group) });
    return { data: { id }, text: `Added list ${id.slice(0, 8)} ${store.getList(id).name}` };
  }
  if (sub === 'rename') {
    need(rest, 2, 'list rename <list> <new name>');
    const id = pickList(store, rest[0]);
    if (id === INBOX) throw new UsageError('The Tasks list cannot be renamed');
    store.renameList(id, rest.slice(1).join(' '));
    return { data: { id }, text: `Renamed to ${store.getList(id).name}` };
  }
  if (sub === 'delete') {
    need(rest, 1, 'list delete <list>');
    const id = pickList(store, rest[0]);
    if (id === INBOX) throw new UsageError('The Tasks list cannot be deleted');
    const name = listName(store, id);
    store.deleteList(id);
    return { data: { id }, text: `Deleted list ${name}` };
  }
  if (sub === 'move') {
    need(rest, 1, 'list move <list> [--group G|none] [--before L]');
    const id = pickList(store, rest[0]);
    if (id === INBOX) throw new UsageError('The Tasks list cannot be moved');
    const groupId = opts.group === undefined ? store.getList(id).groupId : pickGroup(store, opts.group);
    let before = null;
    if (opts.before !== undefined) {
      before = groupId === null ? pickOutside(store, opts.before) : pickList(store, opts.before);
      if (groupId !== null && store.getList(before)?.groupId !== groupId) throw new UsageError(`${listName(store, before)} is not in the group ${store.getGroup(groupId).name}`);
    }
    store.moveList(id, { before, groupId });
    return { data: { id, groupId }, text: `Moved list ${listName(store, id)}${groupId ? ` in ${store.getGroup(groupId).name}` : ''}` };
  }
  throw new UsageError('Usage: todo-alt list add|rename|move|delete ...');
}

function groups({ store }) {
  const rows = store.outline().filter((o) => o.group).map(({ group, lists: inIt }) => ({ id: group.id, name: group.name, lists: inIt.map((l) => ({ id: l.id, name: l.name })) }));
  return {
    data: rows,
    text: rows.map((g) => `${g.id.slice(0, 8).padEnd(10)}${g.name}${g.lists.length ? `: ${g.lists.map((l) => l.name).join(', ')}` : ''}`).join('\n') || 'No groups',
  };
}

function group({ store, args, opts }) {
  const [sub, ...rest] = args;
  const pick = (ref) => {
    const id = pickGroup(store, ref);
    if (id === null) throw new UsageError('Say which group');
    return id;
  };
  if (sub === 'add') {
    need(rest, 1, 'group add <name>');
    const id = store.createGroup(rest.join(' '));
    return { data: { id }, text: `Added group ${id.slice(0, 8)} ${store.getGroup(id).name}` };
  }
  if (sub === 'rename') {
    need(rest, 2, 'group rename <group> <new name>');
    const id = pick(rest[0]);
    store.renameGroup(id, rest.slice(1).join(' '));
    return { data: { id }, text: `Renamed to ${store.getGroup(id).name}` };
  }
  if (sub === 'move') {
    need(rest, 1, 'group move <group> [--before L]');
    const id = pick(rest[0]);
    store.moveGroup(id, { before: opts.before === undefined ? null : pickOutside(store, opts.before) });
    return { data: { id }, text: `Moved group ${store.getGroup(id).name}` };
  }
  if (sub === 'delete') {
    need(rest, 1, 'group delete <group>');
    const id = pick(rest[0]);
    const { name } = store.getGroup(id);
    store.deleteGroup(id);
    return { data: { id }, text: `Deleted group ${name}; its lists are kept` };
  }
  throw new UsageError('Usage: todo-alt group add|rename|move|delete ...');
}

// ------------------------------------------------------------ tasks

function tasks({ store, args, opts }) {
  const view = args.length ? pickView(store, args.join(' ')) : INBOX;
  const { open, completed } = store.tasksIn(view);
  const shown = opts.completed ? [...open, ...completed] : open;
  const smart = ['myday', 'important', 'planned'].includes(view);
  const lines = shown.map((t) => taskLine(t, { listName: smart ? listName(store, t.listId) : null }));
  const hidden = opts.completed || !completed.length ? '' : `\n(${completed.length} completed; --completed to show)`;
  return {
    data: shown,
    text: `${viewName(store, view)}: ${open.length} open\n${lines.join('\n')}${hidden}`.trimEnd(),
  };
}

function add({ store, args, opts }) {
  need(args, 1, 'add <title> [--list L] [--due D] [--important] [--myday] [--note N] [--repeat R] [--remind T]');
  const id = store.addTask({
    title: args.join(' '),
    listId: opts.list ? pickList(store, opts.list) : INBOX,
    important: !!opts.important,
    myDay: !!opts.myday,
    dueDate: opts.due !== undefined ? parseDate(opts.due, store.now()) : null,
    reminder: opts.remind !== undefined ? parseTime(opts.remind) : null,
    repeat: opts.repeat !== undefined ? parseRepeat(opts.repeat) : null,
    note: opts.note ?? '',
  });
  if (!id) throw new UsageError('A task needs a title');
  const task = store.getTask(id);
  return { data: task, text: `Added ${taskLine(task)}` };
}

function show({ store, args }) {
  need(args, 1, 'show <task>');
  const task = pickTask(store, args[0]);
  return { data: task, text: taskDetail(task, listName(store, task.listId)) };
}

function edit({ store, args, opts }) {
  need(args, 1, 'edit <task> [--title T] [--note N] [--list L] [--due D|none] [--repeat R|none] [--remind T|none] [--important|--not-important] [--myday|--not-myday]');
  const { id } = pickTask(store, args[0]);
  const patch = {};
  if (opts.title !== undefined) patch.title = opts.title;
  if (opts.note !== undefined) patch.note = opts.note;
  if (opts.list !== undefined) patch.listId = pickList(store, opts.list);
  if (opts.due !== undefined) patch.dueDate = parseDate(opts.due, store.now());
  const reminder = opts.remind !== undefined ? parseTime(opts.remind) : undefined;
  const repeat = opts.repeat !== undefined ? parseRepeat(opts.repeat) : undefined;
  if (opts.important && opts['not-important']) throw new UsageError('Both --important and --not-important?');
  if (opts.myday && opts['not-myday']) throw new UsageError('Both --myday and --not-myday?');
  const before = JSON.stringify(store.getTask(id));
  if (Object.keys(patch).length) store.updateTask(id, patch);
  if (repeat !== undefined) store.setRepeat(id, repeat);
  if (reminder !== undefined) store.setReminder(id, reminder);
  if (opts.important || opts['not-important']) store.setImportant(id, !!opts.important);
  if (opts.myday || opts['not-myday']) store.setMyDay(id, !!opts.myday);
  const task = store.getTask(id);
  const same = JSON.stringify(task) === before;
  return { data: task, text: `${same ? 'Unchanged' : 'Updated'} ${taskLine(task)}` };
}

function complete(completed) {
  return ({ store, args }) => {
    need(args, 1, `${completed ? 'done' : 'reopen'} <task>...`);
    const picked = args.map((ref) => pickTask(store, ref));
    for (const t of picked) store.setCompleted(t.id, completed);
    const now = picked.map((t) => store.getTask(t.id));
    const lines = now.map((t) => taskLine(t));
    // Completing a repeating task brings in its next occurrence.
    if (completed && picked.some((t) => t.repeat && !t.completed)) lines.push('(the next occurrence was added)');
    return { data: now, text: lines.join('\n') };
  };
}

function remove({ store, args }) {
  need(args, 1, 'delete <task>...');
  const picked = args.map((ref) => pickTask(store, ref));
  for (const t of picked) store.deleteTask(t.id);
  return { data: picked.map((t) => ({ id: t.id })), text: picked.map((t) => `Deleted ${t.id.slice(0, 8)} ${t.title}`).join('\n') };
}

function move({ store, args, opts }) {
  need(args, 1, 'move <task> [--before <task>]  (to the end without --before)');
  const task = pickTask(store, args[0]);
  const before = opts.before ? pickTask(store, opts.before).id : null;
  store.moveTask(task.id, { before });
  return { data: store.getTask(task.id), text: `Moved ${task.title}` };
}

function step({ store, args }) {
  const [sub, ...rest] = args;
  if (sub === 'add') {
    need(rest, 2, 'step add <task> <title>');
    const task = pickTask(store, rest[0]);
    const id = store.addStep(task.id, rest.slice(1).join(' '));
    if (!id) throw new UsageError('A step needs a title');
    return { data: { id, taskId: task.id }, text: `Added step ${id.slice(0, 8)} to ${task.title}` };
  }
  if (sub === 'done' || sub === 'reopen') {
    need(rest, 1, `step ${sub} <step>`);
    const s = pickStep(store, rest[0]);
    store.updateStep(s.id, { completed: sub === 'done' });
    return { data: { id: s.id }, text: `${s.title}: ${sub === 'done' ? 'done' : 'open'}` };
  }
  if (sub === 'rename') {
    need(rest, 2, 'step rename <step> <title>');
    const s = pickStep(store, rest[0]);
    store.updateStep(s.id, { title: rest.slice(1).join(' ') });
    return { data: { id: s.id }, text: 'Renamed' };
  }
  if (sub === 'delete') {
    need(rest, 1, 'step delete <step>');
    const s = pickStep(store, rest[0]);
    store.deleteStep(s.id);
    return { data: { id: s.id }, text: `Deleted step ${s.title}` };
  }
  throw new UsageError('Usage: todo-alt step add|done|reopen|rename|delete ...');
}

function search({ store, args, opts }) {
  need(args, 1, 'search <text>');
  const { open, completed } = store.search(args.join(' '));
  const shown = opts.completed ? [...open, ...completed] : open;
  return {
    data: shown,
    text: [...shown.map((t) => taskLine(t, { listName: listName(store, t.listId) })), ...(opts.completed || !completed.length ? [] : [`(${completed.length} completed; --completed to show)`])].join('\n') || 'Nothing found',
  };
}

function suggest({ store }) {
  const groups = store.suggestions();
  const text = groups.map((g) => `${g.group}\n${g.tasks.map((t) => `  ${taskLine(t)}`).join('\n')}`).join('\n');
  return { data: groups, text: text || 'No suggestions' };
}

// ------------------------------------------------------------ backup

async function exportCmd({ store, opts }) {
  const data = store.exportData();
  if (opts.out) {
    await writeFile(opts.out, JSON.stringify(data, null, 2), { mode: 0o600 });
    return { data: { out: opts.out, records: data.records.length }, text: `Exported ${data.records.length} records to ${opts.out}` };
  }
  // The export itself, whether or not --json was given.
  return { data, text: JSON.stringify(data, null, 2) };
}

async function importCmd({ store, args }) {
  need(args, 1, 'import <file | ->');
  let data;
  try {
    data = JSON.parse(await readInput(args[0]));
  } catch (err) {
    throw new UsageError(`Cannot read ${args[0]}: ${err.message}`);
  }
  const changed = store.importData(data);
  return { data: { changed }, text: `Imported: ${changed} record${changed === 1 ? '' : 's'} changed` };
}

// ------------------------------------------------------------ status

async function status({ store, device, dir, syncResult }) {
  const counts = store.counts();
  let sync = { setUp: false };
  if (device) {
    sync = await device.status();
    if (sync.setUp) sync.storage = await storageInUse(device);
    if (syncResult) sync.lastRound = syncResult;
  }
  const data = {
    dir,
    deviceId: store.replica.deviceId,
    lists: store.lists().length + 1,
    openTasks: Object.entries(counts).filter(([k]) => k === INBOX || store.getList(k)).reduce((n, [, v]) => n + v, 0),
    sync,
  };
  const s = data.sync;
  const lines = [
    `Data:       ${dir}`,
    `Device id:  ${data.deviceId}`,
    `Lists:      ${data.lists}, open tasks: ${data.openTasks}`,
    `Sync:       ${!s.setUp ? 'not set up' : s.removed ? 'this device has been removed' : `set up as "${s.name}", epoch ${s.epoch}`}`,
  ];
  if (s.storage) lines.push(`Storage:    ${s.storage.endpoint}/${s.storage.bucket}${s.storage.prefix ? `/${s.storage.prefix}` : ''}, access key ${s.storage.accessKeyId}`);
  if (s.oldCredentialsWork) lines.push(`            ${OLD_KEY_WORKS}`);
  return { data, text: lines.join('\n') };
}

// ------------------------------------------------------------ sync

function storageFrom(opts, env = process.env) {
  return normalizeStorage({
    endpoint: opts.endpoint ?? env.TODO_ALT_S3_ENDPOINT,
    region: opts.region ?? env.TODO_ALT_S3_REGION,
    bucket: opts.bucket ?? env.TODO_ALT_S3_BUCKET,
    prefix: opts.prefix ?? env.TODO_ALT_S3_PREFIX,
    accessKeyId: opts['access-key'] ?? env.TODO_ALT_S3_ACCESS_KEY,
    secretAccessKey: opts['secret-key'] ?? env.TODO_ALT_S3_SECRET_KEY,
    addressing: opts.addressing ?? env.TODO_ALT_S3_ADDRESSING,
  });
}

const defaultName = () => `CLI on ${hostname()}`;

const OLD_KEY_WORKS = 'the old storage access key still works: delete it at the storage provider';

// The storage settings this device uses now, without the secret key.
//
// They are not always those kept under STORAGE_KEY, which are the ones sync
// was set up or joined with: DeviceSync keeps credentials taken up since
// (from "sync credentials" here, or passed on by another device) in its own
// state, and uses them in place of those. STORAGE_KEY must stay as it is:
// DeviceSync drops what it took up, and forgets that the old key is still to
// be deleted, if the credentials it was made with change. (_storage() is what
// setupCode() and recoveryKit() use; DeviceSync has no public equivalent.)
async function storageInUse(device) {
  const { secretAccessKey: _, ...storage } = await device._storage();
  return storage;
}

function roundText(r) {
  return `Synced: ${r.pulled ?? 0} pulled, ${r.pushed ?? 0} pushed${r.compacted ? ', compacted' : ''}${r.warnings?.length ? `\n${r.warnings.join('\n')}` : ''}`;
}

async function sync(ctx) {
  const { store, args, opts } = ctx;
  const [sub = 'now', ...rest] = args;
  const deviceFor = (storage) => ctx.makeDevice(storage);

  if (sub === 'setup' || sub === 'join') {
    if (ctx.device && (await ctx.device.status()).setUp) throw new UsageError('Sync is already set up here. Run "todo-alt sync leave" first.');
    let storage;
    let setup = null;
    if (sub === 'join') {
      const code = rest[0] ?? process.env.TODO_ALT_SETUP_CODE;
      if (!code) throw new UsageError('Usage: todo-alt sync join <setup code | ->  (or set TODO_ALT_SETUP_CODE)');
      try {
        ({ storage, setup } = decodeSetup(code === '-' ? await readInput('-') : code));
      } catch (err) {
        throw new UsageError(err.message);
      }
    } else {
      try {
        storage = storageFrom(opts);
      } catch (err) {
        throw new UsageError(`${err.message}. Give --endpoint, --bucket, --access-key and --secret-key, or the TODO_ALT_S3_* variables.`);
      }
    }
    const device = deviceFor(storage);
    const name = opts.name ?? defaultName();
    await store.replica.setMeta(STORAGE_KEY, storage);
    let recovery = null;
    try {
      if (setup) await device.join(setup, { name });
      else recovery = await device.setUp({ name });
    } catch (err) {
      if (!(await device.status()).setUp) await store.replica.setMeta(STORAGE_KEY, undefined);
      throw err;
    }
    ctx.device = device;
    const round = await device.sync();
    if (recovery) {
      const kit = await device.recoveryKit(recovery);
      return {
        data: { deviceId: store.replica.deviceId, name, recoveryKit: kit, round },
        text: [
          `Sync set up, as "${name}". ${roundText(round)}`,
          '',
          'RECOVERY KIT. Keep this somewhere safe, off this machine. It is the only way to',
          'remove a lost device or to get back in if every device is lost, and whoever has',
          'it can read and change everything. It is not stored here and will not be shown again.',
          '',
          kit,
        ].join('\n'),
      };
    }
    return { data: { deviceId: store.replica.deviceId, name, round }, text: `Joined, as "${name}". ${roundText(round)}` };
  }

  const device = ctx.device;
  if (!device) throw new UsageError('Sync is not set up here. Use "todo-alt sync setup" (first device) or "todo-alt sync join <code>".');

  if (sub === 'now') {
    const round = await device.sync();
    return { data: round, text: roundText(round) };
  }
  if (sub === 'code') {
    const code = await device.setupCode();
    return {
      data: { setupCode: code },
      text: `Setup code for one other device. Whoever has it can read and change your tasks, so pass it on privately.\n\n${code}`,
    };
  }
  if (sub === 'devices') {
    const devices = await device.devices();
    const labels = {
      storage: 'Synced with the new storage key',
      vault: 'New vault key confirmed · Storage key switch unconfirmed',
      pending: 'Waiting for confirmation',
    };
    const lines = devices.map((d) => {
      const fields = [d.id.slice(0, 8), d.name || '(no name)'];
      if (d.self) fields.push('(this one)');
      if (!d.listed) fields.push('(joined, not yet confirmed)');
      if (d.rotation) fields.push(labels[d.rotation]);
      return fields.join('  ');
    });
    if ((await device.status()).oldCredentialsWork) {
      lines.push('', 'The old storage access key still works. A stolen device can still reach the bucket.',
        'You can revoke the old key now at your storage provider. Unconfirmed devices may need a fresh setup code.');
    }
    return { data: devices, text: lines.join('\n') };
  }
  if (sub === 'credentials') {
    if (rest.length > 1 || (rest.length && rest[0] !== '-')) throw new UsageError(CREDENTIALS_USAGE);
    let accessKeyId = opts['access-key'];
    let secretAccessKey = opts['secret-key'];
    if (rest[0] === '-') {
      // Whichever of the two was not given as an option, in order, separated
      // by white space (one to a line, say).
      const words = (await readInput('-')).split(/\s+/).filter(Boolean);
      const missing = [accessKeyId, secretAccessKey].filter((v) => v === undefined).length;
      if (words.length !== missing) throw new UsageError(`Expected ${missing === 2 ? 'the access key and the secret key' : missing ? 'the secret key' : 'nothing'} on stdin`);
      accessKeyId ??= words.shift();
      secretAccessKey ??= words.shift();
    }
    accessKeyId ??= ctx.env.TODO_ALT_S3_ACCESS_KEY;
    secretAccessKey ??= ctx.env.TODO_ALT_S3_SECRET_KEY;
    if (!accessKeyId?.trim() || !secretAccessKey?.trim()) throw new UsageError(CREDENTIALS_USAGE);
    try {
      await device.changeCredentials({ accessKeyId, secretAccessKey });
    } catch (err) {
      if (err?.status === 401 || err?.status === 403) throw new Error(`The storage refused the new access key (${err.code ?? err.status}). Nothing was changed.`);
      throw err;
    }
    // Now in use here, and waiting in the storage for the other devices.
    let round = null;
    try {
      round = await device.sync();
    } catch (err) {
      ctx.syncFailed = err;
    }
    const { oldCredentialsWork } = await device.status();
    const lines = [`Storage access key changed to ${accessKeyId.trim()}. The other devices take it up when they next sync.`];
    if (round) lines.push(roundText(round));
    if (oldCredentialsWork) lines.push(`Once they all have, ${OLD_KEY_WORKS}.`);
    return { data: { accessKeyId: accessKeyId.trim(), oldCredentialsWork, round }, text: lines.join('\n') };
  }
  if (sub === 'leave') {
    await device.leave();
    await store.replica.setMeta(STORAGE_KEY, undefined);
    ctx.device = null;
    return { data: { left: true }, text: 'Sync stopped on this device. The tasks here are kept. It stays listed among the devices until one of them is removed.' };
  }
  throw new UsageError('Usage: todo-alt sync [now|setup|join|code|devices|credentials|leave]');
}

const CREDENTIALS_USAGE = 'Usage: todo-alt sync credentials [-]  with the new access key and secret key from --access-key and --secret-key, TODO_ALT_S3_ACCESS_KEY and TODO_ALT_S3_SECRET_KEY, or stdin (-)';

// name -> { run, sync, help }
export const COMMANDS = {
  lists: { run: lists, help: 'lists                       the lists and smart views, with open counts' },
  list: { run: list, help: 'list add|rename|move|delete ...  manage lists' },
  groups: { run: groups, help: 'groups                      the groups of lists' },
  group: { run: group, help: 'group add|rename|move|delete ... manage groups; deleting one keeps its lists' },
  tasks: { run: tasks, help: 'tasks [view]                tasks in a list or view (myday, important, planned); default Tasks' },
  add: { run: add, help: 'add <title> [options]       add a task' },
  show: { run: show, help: 'show <task>                 everything about a task' },
  edit: { run: edit, help: 'edit <task> [options]       change a task' },
  done: { run: complete(true), help: 'done <task>...              complete tasks' },
  reopen: { run: complete(false), help: 'reopen <task>...            mark tasks not done' },
  delete: { run: remove, help: 'delete <task>...            delete tasks' },
  move: { run: move, help: 'move <task> [--before T]    reorder within its list' },
  step: { run: step, help: 'step add|done|reopen|rename|delete ...' },
  search: { run: search, help: 'search <text>               tasks whose title, note or steps contain it' },
  suggest: { run: suggest, help: 'suggest                     suggestions for My Day' },
  export: { run: exportCmd, help: 'export [--out FILE]         a backup of everything (to stdout by default)' },
  import: { run: importCmd, help: 'import <file | ->           merge a backup in' },
  status: { run: status, help: 'status                      where the data is, and the state of sync' },
  sync: { run: sync, sync: false, help: 'sync [now|setup|join|code|devices|credentials|leave]' },
};
