// Text for people. (With --json, commands print their data instead.)

const short = (id) => id.slice(0, 8);

function repeatText(r) {
  if (!r) return '';
  const names = { day: 'day', week: 'week', month: 'month', year: 'year' };
  const base = r.interval === 1 ? `every ${names[r.every]}` : `every ${r.interval} ${names[r.every]}s`;
  const days = r.weekdays?.length ? ` on ${r.weekdays.map((d) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][d]).join(',')}` : '';
  return base + days;
}

export function timeText(ms) {
  const d = new Date(ms);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

// One line: id, done box, title, then what else is set.
export function taskLine(t, { listName } = {}) {
  const extra = [];
  if (t.important) extra.push('important');
  if (t.myDay) extra.push('my day');
  if (t.dueDate) extra.push(`due ${t.dueDate}`);
  if (t.repeat) extra.push(repeatText(t.repeat));
  if (t.reminder !== null) extra.push(`remind ${timeText(t.reminder)}`);
  if (t.steps.length) extra.push(`${t.steps.filter((s) => s.completed).length}/${t.steps.length} steps`);
  if (t.note) extra.push('note');
  if (listName) extra.push(`in ${listName}`);
  return `${short(t.id)}  [${t.completed ? 'x' : ' '}] ${t.title}${extra.length ? `  (${extra.join(', ')})` : ''}`;
}

export function taskDetail(t, listName) {
  const lines = [
    `${t.title}`,
    `  id         ${t.id}`,
    `  list       ${listName}`,
    `  status     ${t.completed ? `completed ${timeText(t.completedAt)}` : 'open'}`,
  ];
  if (t.important) lines.push('  important  yes');
  if (t.myDay) lines.push('  my day     yes');
  if (t.dueDate) lines.push(`  due        ${t.dueDate}`);
  if (t.repeat) lines.push(`  repeats    ${repeatText(t.repeat)}`);
  if (t.reminder !== null) lines.push(`  reminder   ${timeText(t.reminder)}`);
  lines.push(`  created    ${timeText(t.createdAt)}`);
  if (t.steps.length) {
    lines.push('  steps');
    for (const s of t.steps) lines.push(`    ${short(s.id)}  [${s.completed ? 'x' : ' '}] ${s.title}`);
  }
  if (t.note) {
    lines.push('  note');
    for (const l of t.note.split('\n')) lines.push(`    ${l}`);
  }
  return lines.join('\n');
}
