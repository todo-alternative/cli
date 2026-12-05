// A store-js storage backend that keeps everything in one JSON file. See
// vendor/store-js/backends/memory.js for the contract.
//
// The whole file is held in memory and written out again, to a temporary
// file renamed over the old one, after every change. A personal task list is
// a few hundred kilobytes, and a command makes a handful of changes, so this
// is simple and cheap enough, and the file is never left half written.
//
// Only one process uses the file at a time (see lock.js), so unlike the
// IndexedDB backend this one need not merge with writes made by others.
//
// The sync state kept in meta holds this device's private keys as CryptoKey
// objects. They are written as JWK, which needs keys made extractable (the
// `extractableKeys` option of sync-s3-js), and imported again on opening.
// The file is readable by its owner only.

import { readFile, writeFile, rename, mkdir, rm, open } from 'node:fs/promises';
import { join } from 'node:path';
import { mergeRecord } from '../vendor/store-js/index.js';

export const FILE_NAME = 'store.json';
const FORMAT = 'todo-alternative-cli-store';
const VERSION = 1;

export class FileBackend {
  // dir: the data directory, created if it does not exist.
  static async open(dir) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, FILE_NAME);
    let data = null;
    try {
      data = JSON.parse(await readFile(path, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Error(`Cannot read ${path}: ${err.message}`);
    }
    if (data !== null && (data?.format !== FORMAT || !Array.isArray(data.records))) throw new Error(`${path} is not a todo-alternative CLI store`);
    if (data !== null && data.version > VERSION) throw new Error(`${path} was written by a newer version of this program`);
    const backend = new FileBackend(path);
    if (data) {
      for (const r of data.records) backend.records.set(r.id, r);
      for (const [k, v] of Object.entries(data.meta ?? {})) backend.meta.set(k, await revive(v));
      for (const [id, token] of Object.entries(data.outbox ?? {})) backend.outbox.set(id, token);
    }
    return backend;
  }

  constructor(path) {
    this.path = path;
    this.records = new Map();
    this.meta = new Map(); // key -> value as given (CryptoKeys and all)
    this.outbox = new Map();
    this._saving = Promise.resolve();
  }

  async loadRecords() {
    return [...this.records.values()].map((r) => structuredClone(r));
  }

  async putRecords(records, { publish = null } = {}) {
    for (const r of records) {
      this.records.set(r.id, mergeRecord(this.records.get(r.id), structuredClone(r)));
      if (publish) this.outbox.set(r.id, publish);
    }
    await this._save();
  }

  async readOutbox() {
    const entries = [...this.outbox].map(([id, token]) => ({ id, token }));
    return { entries, records: entries.map((e) => this.records.get(e.id)).filter(Boolean).map((r) => structuredClone(r)) };
  }

  async clearOutbox(entries) {
    for (const { id, token } of entries) if (this.outbox.get(id) === token) this.outbox.delete(id);
    await this._save();
  }

  async publishAll(token) {
    for (const id of this.records.keys()) this.outbox.set(id, token);
    await this._save();
  }

  async getMeta(key) {
    return this.meta.get(key);
  }

  async setMeta(key, value) {
    // Checked now, so that a value that cannot be stored fails here rather
    // than in a later write.
    await preserve(value);
    if (value === undefined) this.meta.delete(key);
    else this.meta.set(key, value);
    await this._save();
  }

  close() {}

  // Writes are queued, so that the file always ends with the latest state.
  _save() {
    const run = this._saving.then(() => this._write());
    this._saving = run.catch(() => {});
    return run;
  }

  async _write() {
    const meta = {};
    for (const [k, v] of this.meta) meta[k] = await preserve(v);
    const text = JSON.stringify({
      format: FORMAT,
      version: VERSION,
      records: [...this.records.values()],
      meta,
      outbox: Object.fromEntries(this.outbox),
    });
    const temp = `${this.path}.${process.pid}.tmp`;
    try {
      await writeFile(temp, text, { mode: 0o600 });
      const handle = await open(temp, 'r+');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, this.path);
    } catch (err) {
      await rm(temp, { force: true });
      throw err;
    }
  }
}

const isCryptoKey = (v) => typeof CryptoKey !== 'undefined' && v instanceof CryptoKey;

// A value as JSON can hold it: CryptoKeys become { $cryptoKey: ... }.
async function preserve(value) {
  if (isCryptoKey(value)) {
    if (!value.extractable) throw new Error('Cannot store a key that cannot be exported');
    return { $cryptoKey: { jwk: await crypto.subtle.exportKey('jwk', value), algorithm: value.algorithm, usages: value.usages } };
  }
  if (Array.isArray(value)) return Promise.all(value.map(preserve));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = await preserve(v);
    return out;
  }
  return value;
}

// The reverse of preserve().
async function revive(value) {
  if (Array.isArray(value)) return Promise.all(value.map(revive));
  if (value && typeof value === 'object') {
    const key = value.$cryptoKey;
    if (key && Object.keys(value).length === 1) return crypto.subtle.importKey('jwk', key.jwk, key.algorithm, true, key.usages);
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = await revive(v);
    return out;
  }
  return value;
}
