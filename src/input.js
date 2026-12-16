// Reading what the user typed: dates, times, repeat rules, and which task,
// step or list is meant.

import { INBOX, localDate, addDays, isDate } from '../vendor/store-js/index.js';

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

const NONE = new Set(['none', 'never', '']);

// 'YYYY-MM-DD', 'today', 'tomorrow', 'yesterday', '+N' / '-N' (days from
// today), or 'none' (-> null).
export function parseDate(text, now) {
  const t = String(text).trim().toLowerCase();
  if (NONE.has(t)) return null;
  const today = localDate(now);
  if (t === 'today') return today;
  if (t === 'tomorrow') return addDays(today, 1);
  if (t === 'yesterday') return addDays(today, -1);
  const rel = /^([+-]\d{1,4})d?$/.exec(t);
  if (rel) return addDays(today, Number(rel[1]));
  if (isDate(t)) return t;
  throw new UsageError(`Not a date: "${text}". Use YYYY-MM-DD, today, tomorrow, +N (days), or none.`);
}

// A time for a reminder: an ISO date and time, read as local time if it has
// no zone ('2026-12-06T09:00', '2026-12-06 09:00'), or 'none' (-> null).
// -> milliseconds since the epoch.
export function parseTime(text) {
  const t = String(text).trim();
  if (NONE.has(t.toLowerCase())) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(t);
  if (!m || !isDate(m[1])) throw new UsageError(`Not a time: "${text}". Use YYYY-MM-DDTHH:MM (local time), or none.`);
  const ms = m[5] ? Date.parse(`${m[1]}T${m[2].padStart(2, '0')}:${m[3]}:${m[4] ?? '00'}${m[5]}`) : new Date(`${m[1]}T${m[2].padStart(2, '0')}:${m[3]}:${m[4] ?? '00'}`).getTime();
  if (!Number.isFinite(ms)) throw new UsageError(`Not a time: "${text}"`);
  return ms;
}

const UNITS = { day: 'day', days: 'day', week: 'week', weeks: 'week', month: 'month', months: 'month', year: 'year', years: 'year' };
const SIMPLE = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' };
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// A repeat rule, as store-js takes it, or null for 'none':
//   daily | weekly | monthly | yearly | weekdays
//   every N days|weeks|months|years
//   weekly on mon,wed,fri       every 2 weeks on tue
export function parseRepeat(text) {
  const t = String(text).trim().toLowerCase().replace(/\s+/g, ' ');
  if (NONE.has(t)) return null;
  if (t === 'weekdays') return { every: 'week', interval: 1, weekdays: [1, 2, 3, 4, 5] };
  const m = /^(?:(daily|weekly|monthly|yearly)|every (\d{1,3}) (days?|weeks?|months?|years?))(?: on ([a-z, ]+))?$/.exec(t);
  if (!m) throw new UsageError(`Not a repeat rule: "${text}". Use daily, weekly, monthly, yearly, weekdays, "every N weeks", "weekly on mon,thu", or none.`);
  const every = m[1] ? SIMPLE[m[1]] : UNITS[m[3]];
  const rule = { every, interval: m[2] ? Number(m[2]) : 1 };
  if (m[4]) {
    if (every !== 'week') throw new UsageError('Only weekly rules can name days');
    const days = m[4].split(/[ ,]+/).filter(Boolean).map((d) => WEEKDAYS.indexOf(d.slice(0, 3)));
    if (days.includes(-1)) throw new UsageError(`Not days of the week: "${m[4]}". Use mon, tue, wed, thu, fri, sat, sun.`);
    rule.weekdays = days;
  }
  return rule;
}

// The one item among `items` ({ id }) that `ref` names: its id, or the start
// of it. `what` names the kind of thing, for messages.
export function pickById(items, ref, what) {
  const r = String(ref ?? '').trim().toLowerCase();
  if (!r) throw new UsageError(`Say which ${what}`);
  const exact = items.find((i) => i.id === r);
  if (exact) return exact;
  const found = items.filter((i) => i.id.startsWith(r));
  if (found.length === 1) return found[0];
  if (!found.length) throw new UsageError(`No ${what} with id ${ref}`);
  throw new UsageError(`More than one ${what} has an id starting ${ref}; give more of it`);
}

// The list `ref` names: 'tasks' or 'inbox' for the built-in list, or a list's
// name (ignoring case) or id. -> list id.
export function pickList(store, ref) {
  const r = String(ref ?? '').trim();
  if (['tasks', 'inbox'].includes(r.toLowerCase())) return INBOX;
  const byName = store.lists().filter((l) => l.name.toLowerCase() === r.toLowerCase());
  if (byName.length === 1) return byName[0].id;
  if (byName.length > 1) throw new UsageError(`More than one list is called "${r}"; use its id`);
  return pickById(store.lists(), r, 'list').id;
}

// The group `ref` names, by name (ignoring case) or id, or null for 'none'.
// -> group id or null.
export function pickGroup(store, ref) {
  const r = String(ref ?? '').trim();
  const groups = store.outline().filter((o) => o.group).map((o) => o.group);
  const byName = groups.filter((g) => g.name.toLowerCase() === r.toLowerCase());
  if (byName.length === 1) return byName[0].id;
  if (byName.length > 1) throw new UsageError(`More than one group is called "${r}"; use its id`);
  return r.toLowerCase() === 'none' ? null : pickById(groups, r, 'group').id;
}

export const VIEWS = { myday: 'myday', 'my-day': 'myday', important: 'important', planned: 'planned' };

// A view: myday, important, planned, or a list as pickList() reads it.
export function pickView(store, ref) {
  const v = VIEWS[String(ref).trim().toLowerCase()];
  return v ?? pickList(store, ref);
}

// Every task, open and completed, for finding one by id.
export function allTasks(store) {
  const out = [];
  for (const view of [INBOX, ...store.lists().map((l) => l.id)]) {
    const { open, completed } = store.tasksIn(view);
    out.push(...open, ...completed);
  }
  return out;
}

export const pickTask = (store, ref) => pickById(allTasks(store), ref, 'task');

export function pickStep(store, ref) {
  return pickById(allTasks(store).flatMap((t) => t.steps), ref, 'step');
}
