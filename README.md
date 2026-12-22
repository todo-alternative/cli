# cli

`todo-alt`: [todo-alternative](../overview) from the command line. It is a
client like the apps: it keeps its own copy of your tasks and syncs with
your other devices through your S3 bucket, encrypted. It is for debugging,
for scripts and CI (backups, bulk changes), and for AI agents that manage
tasks for you.

![todo-alt in a terminal: listing a list's tasks, completing one, and showing another's details](screenshots/terminal.svg)

Plain JavaScript (ES modules) on [`store-js`](../store-js) and
[`sync-s3-js`](../sync-s3-js), no dependencies, no build step. It runs on
Node 20 or later, and is also built into single-file executables for
machines without Node. Why, and the trade-offs: the overview repository's
[decision 25](../overview/docs/decisions.md).

## Running it

```sh
node bin/todo-alt.mjs --help      # from a checkout; nothing to install
npm link                          # or: put todo-alt on the PATH
```

Or a binary from a release (`todo-alt-<version>-<platform>`).

```sh
todo-alt add Buy milk --due tomorrow --important
todo-alt list add Work
todo-alt group add Office && todo-alt list move work --group office
todo-alt add Weekly report --list work --repeat "weekly on mon" --myday
todo-alt tasks myday              # or: important, planned, a list's name; default Tasks
todo-alt done 1f3a                # tasks are named by the start of their id
todo-alt step add 1f3a "Gather the numbers"
todo-alt edit 1f3a --due none --note "From the dashboard"
todo-alt show 1f3a
todo-alt search report --completed
todo-alt export --out backup.json
todo-alt --json tasks planned     # every command can print JSON
```

`todo-alt --help` lists every command and option.

## Sync

The first device sets sync up; every other gets a setup code from one that
syncs (the web app's or a phone's, or `todo-alt sync code`):

```sh
# first device: prints a recovery kit, to keep off this machine
todo-alt sync setup --endpoint https://s3.example.com --bucket my-bucket \
  --access-key … --secret-key … --name "Laptop CLI"

# joining: the code as an argument, from stdin (-), or in TODO_ALT_SETUP_CODE
todo-alt sync join - --name "CI backup" < code.txt

todo-alt sync                     # one round now
todo-alt sync devices
todo-alt sync leave
todo-alt status
```

The storage settings can come from `TODO_ALT_S3_ENDPOINT`, `_BUCKET`,
`_REGION`, `_PREFIX`, `_ACCESS_KEY`, `_SECRET_KEY` and `_ADDRESSING` instead,
which keeps the secret key out of shell history.

After a device has been removed, make a new access key at the storage
provider and give it to one device; it passes it on to the others through
the storage:

```sh
# the key and secret one to a line on stdin, or --access-key/--secret-key,
# or TODO_ALT_S3_ACCESS_KEY/TODO_ALT_S3_SECRET_KEY
todo-alt sync credentials - < new-key.txt
```

Delete the old key at the provider once every device has synced; a device
that has not yet taken up the new one is shut out when the old one goes.
Until it is deleted, `sync credentials` and `status` say it still works.
`status` shows the access key in use, which after a change is not the one
sync was set up with; setup codes carry the one in use.

Once sync is set up, every command syncs first, and again afterwards if it
changed anything. `--offline` skips that. If sync fails, the command is still
done here, a message goes to stderr, and the exit status is 3; the change is
sent next time.

Not here yet: removing a device or recovering with the recovery kit (use the
web app), and a backup that reads the vault with the recovery kit and keeps
nothing between runs.

## For scripts and agents

- `--json` prints the command's data: tasks as `store-js` gives them, with
  full ids. Messages and warnings go to stderr. `lists` gives the lists, each
  with its `group` ({ id, name } or null); `groups` gives the groups, empty
  ones included.
- Exit status: 0 done, 1 failed, 2 bad command line (or no such task), 3
  done here but sync failed.
- Nothing asks questions. Commands run at the same time on one data
  directory wait for each other (up to 30 seconds).
- `TODO_ALT_DEBUG=1` prints stack traces.

## Where the data is

One file, `store.json`, readable by its owner only, in:

| | |
| --- | --- |
| `--dir DIR` or `TODO_ALT_DIR` | if given |
| Linux | `$XDG_DATA_HOME/todo-alt`, or `~/.local/share/todo-alt` |
| macOS | `~/Library/Application Support/todo-alt` |
| Windows | `%LOCALAPPDATA%\todo-alt` |

Each directory is a device of its own. With sync set up, the file holds the
storage credentials, the current secret and this device's private keys, so
whoever can read it can read and change your tasks. If it is exposed,
remove the device as you would a lost phone.

## The code

| File | |
| --- | --- |
| `bin/todo-alt.mjs` | The entry point. |
| `src/cli.js` | Options, the lock, opening the store, syncing around a command, printing. |
| `src/commands.js` | The commands. |
| `src/input.js` | Reading dates, times, repeat rules, and which task, step or list is meant. |
| `src/format.js` | Text output. |
| `src/file-backend.js` | The store-js backend: one JSON file, written atomically; private keys as JWK. |
| `src/lock.js` | One command at a time per data directory. |
| `src/paths.js` | Where the data directory is. |
| `vendor/` | Copies of `store-js/src` and `sync-s3-js/src`. Never edit them: change the library, then `npm run vendor`. A test fails if they have drifted. |
| `tools/build.mjs` | The single-file executables, with `deno compile`. |
| `tools/notices.mjs` | Writes `THIRD-PARTY-NOTICES.txt`, for the Deno version in `.deno-version`. |
| `tools/make-screenshots.mjs` | Makes the picture above. |
| `tools/smoke.mjs` | Runs an executable through set-up, joining and syncing two devices. |

## Tests

```sh
npm test                                   # Node's built-in runner; nothing to install
node tools/smoke.mjs node bin/todo-alt.mjs # the program as a separate process
```

The tests sync between devices through the stand-in S3 server from
`sync-s3-js` (copied to `test/vendor/`), which checks request signatures.

## Screenshot

`screenshots/terminal.svg` is the picture above, also for the web site. It
shows what the commands really print, with the demo tasks of
[store-js](../store-js/demo/README.md), of which `npm run vendor` keeps a copy
in `test/vendor/`. A test fails when the output or the demo tasks have changed
since; then make it again and commit it:

```sh
npm run screenshots
```

## Building the binaries

```sh
node tools/build.mjs                # every platform, into dist/ (needs deno, of the version in .deno-version)
node tools/build.mjs linux-x64      # or some of them
node tools/smoke.mjs dist/todo-alt-0.1.0-linux-x64
```

CI builds every platform and runs the Linux one through the smoke test. A
tag `v*` publishes them as a GitHub release. The macOS binaries are not
signed, so macOS will refuse to open them until they are (or until the user
clears the quarantine flag).

The executables contain the Deno runtime, whose many parts ask for their
notices to go with it. Deno publishes no file of them, so
`THIRD-PARTY-NOTICES.txt` is made here from its source. To move to another
version of Deno, change `.deno-version`, run `npm run notices` (needs the
network and cargo; a few minutes), and commit both. It stops at a license it
does not know or a missing text, to be looked into. The license and the
notices are inside each executable (`todo-alt license`, `todo-alt license
notices`) and are published beside them.

## License

Copyright (c) 2026 Bozeman Pass, Inc. The source is available to read, review
and test, and to host for yourself or within your own organization, but it is
not open source: it may not be offered to others as a service, redistributed,
or used to make another product. Using the `todo-alt` we publish is allowed for
any purpose, in scripts, CI and by AI agents included. The terms are in
[LICENSE.txt](LICENSE.txt), the same one as the [web app](../web-app)'s: change
them together. The reasons are in decisions 33 and 34 in
[the overview](../overview/docs/decisions.md).
