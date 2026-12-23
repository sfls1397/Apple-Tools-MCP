# Shared test tool

`scripts/try-apple-tools` starts the real MCP server from any checkout, on a throwaway home with made up people, and calls its real tools over stdio the way a client does. It shows each call, its answer and what changed on disk. It is a developer tool and is not in the npm package.

```
scripts/try-apple-tools --list
scripts/try-apple-tools <checkout> --scenario mail-search-and-read
scripts/try-apple-tools <checkout> --scenario all --compare
scripts/try-apple-tools <checkout> --scenario /path/to/my-scenario.json
```

Run it from your own trusted checkout and give it the PR's checkout. The PR's checkout needs `npm ci --ignore-scripts` once, and the search model once: the tool has no network, so it stops and prints the command that fetches the model. `--compare` runs the same scenario on a clean copy of `origin/main` (`--base` changes that; run `git fetch` first) and prints only the differences. `--scratch DIR` and `--keep` place and keep the throwaway home.

Inside an agent's own command sandbox it refuses to start (exit 3), because macOS does not allow one sandbox inside another.

| Exit | Meaning |
|---|---|
| 0 | Every step did what the scenario expects, and live state is untouched |
| 1 | A step did not, a value to save was not in the answer, or the server did not start |
| 2 | Wrong arguments or an invalid scenario; no step of that scenario ran |
| 3 | Refused: the fence did not hold, a path fell in the real home, or the checkout is not ready; no step of that scenario ran. With `all`, earlier scenarios may have |
| 4 | A live file that the run could have changed did change |
| 130 | Stopped with Ctrl-C |

The last line, `Decisive outcome: ran: ... -> result: ...`, is the reviewer's outcome line. Paste it as it is.

## What it can never do

1. `HOME`, `TMPDIR` and the environment are new and empty of your settings. Mail, Messages, Calendar and Contacts are small databases it writes there from `scripts/try-apple-tools-parts/sample.json`.
2. The server and everything it starts run in macOS's `sandbox-exec`. The kernel denies every write outside the throwaway folder, every network and socket connection (so the live write bridge too), Apple events, priority changes, preference changes, every system service except the user name lookup (so no clipboard, Keychain, Calendar or Contacts service), reading another process's environment, reading anything in the real home or under `/Volumes` except the throwaway folder, the checkout, its packages and node, and starting `osascript`, `open`, `sendmail`, `shortcuts`, `launchctl`, `ssh` and the like.
3. `osascript`, `open` and other ways out are also replaced by a program that refuses and records the call, so a write tool fails the way it does when Mail is not allowed.
4. Before each scenario it proves the fence by trying to open the live stores from inside. If one opens, it stops with exit 3. The tool itself reads only the size and date of those stores, never what is in them.

`blocked-actions` tries each of these and `writes-never-land` calls the real write tools with `confirm`.

What this does not show: a real send, calendar edit or contact edit, the indexer daemon, the HTTP transport, or Mail's and Apple's own behavior. The databases hold only the columns the server reads today, so a change that reads a new column needs that column added to the tool. A time made during the run is compared by how far it lies from the start of its step, in steps of five minutes. A refused call is compared in full, while a plain run shortens it. Process numbers and folder names count as equal in `--compare`, and the search index shows only as changed or not. What the server changes while it starts or stops, outside a step, is not shown. The refusal list is written inside the fence, so a hostile change could edit it; the denials do not depend on it. A hostile change can also leave a detached process running after the run; it stays inside the fence, with ten minutes of CPU and 256 MB per file at most. The tool's own process is not fenced. Its own git calls turn off the clean, smudge and process filters that a config names, but a folder someone else made, with its own `.git/config`, is still not safe to point it at. If the throwaway folder cannot be removed, the last line names it.

## Scenario file

The shape, the exit codes and the last line follow the Toolbox's `docs/SHARED-TEST-TOOL.md`, and the fence is copied from its `lib/try_toolbox.py` at commit `330afddb`. Copied, because this public repository cannot load code from a private one. A fix to one fence belongs in the other.

```json
{
  "about": "One line on what a user would notice",
  "seed": {"contacts": [{"first": "Nora", "last": "Fielding", "emails": ["nora@example.com"]}]},
  "steps": [
    {"run": ["mail_search", "query=kayak trip", "limit:=3"], "save": {"mail": "File: (.*emlx)"}, "expect": {"exit": 0, "says": ["packing list"], "never_says": ["prize"]}},
    {"run": ["mail_read", "file_path={mail}"], "expect": {"exit": 0}}
  ]
}
```

Different from the Toolbox:

- `run` starts with a tool name, `tools/list` or `sh`. `name=text` passes text and `name:=3` passes JSON.
- A tool call's exit is 0 for an answer, 1 for an answer marked as an error, 2 for a protocol error, `timeout`, `server ended`, or `not called` when an earlier step did not save a value it needs.
- `save` takes a pattern with one group, because the tools answer in text. `{real_home}`, `{checkout}` and `{home}` are always set.
- `seed` has `mail`, `messages`, `events`, `contacts` and `files`. A kind that is left out uses the sample data. Days are `days_ago` or `in_days` with `at`, so "tomorrow" always works.
- `env` takes only `APPLE_TOOLS_` and `INDEX_` settings. There is no `as_thread`.
- The user name lookup is the only system service allowed, and `ps` has no stand in, because the server needs neither.
- Each process may use only its own `/tmp/apple-tools-cal-<pid>-` file, where the server copies the calendar, never the live indexer's.
