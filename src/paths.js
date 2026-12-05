// Where the data lives.
//
//   --dir, or TODO_ALT_DIR, if given
//   Linux and others: $XDG_DATA_HOME/todo-alt, or ~/.local/share/todo-alt
//   macOS: ~/Library/Application Support/todo-alt
//   Windows: %LOCALAPPDATA%\todo-alt
//
// Each directory is a device of its own: its own tasks, and if sync is set
// up, its own place among the user's devices.

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const NAME = 'todo-alt';

export function dataDir(given, env = process.env, platform = process.platform) {
  if (given) return resolve(given);
  if (env.TODO_ALT_DIR) return resolve(env.TODO_ALT_DIR);
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), NAME);
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', NAME);
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), NAME);
}
