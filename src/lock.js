// One command at a time per data directory.
//
// Each command reads the store, works, and writes it back, so two at once
// (an agent running several, say) would lose one's changes. The lock is a
// file created exclusively, holding the owner's process id. A lock left by a
// process that has died is taken over. (Two processes taking over the same
// dead lock at the same instant could both go ahead; that needs a crash and
// then a near-simultaneous start, and is accepted.)

import { open, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

const LOCK_NAME = 'lock';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// -> release(). Waits up to `wait` ms for another command to finish.
export async function acquireLock(dir, { wait = 30_000 } = {}) {
  const path = join(dir, LOCK_NAME);
  const until = Date.now() + wait;
  for (let delay = 20; ; delay = Math.min(delay * 2, 500)) {
    try {
      const handle = await open(path, 'wx', 0o600);
      await handle.writeFile(String(process.pid));
      await handle.close();
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        await rm(path, { force: true });
      };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    const pid = Number(await readFile(path, 'utf8').catch(() => ''));
    // An empty file is a lock still being written; give it a moment.
    if (Number.isInteger(pid) && pid > 0 && !alive(pid)) {
      await rm(path, { force: true });
      continue;
    }
    if (Date.now() >= until) throw new Error(`Another command is using ${dir} (process ${pid || 'unknown'}). If none is, delete ${path}.`);
    await sleep(delay);
  }
}
