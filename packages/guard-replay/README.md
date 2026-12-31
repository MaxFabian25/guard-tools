# guard-replay

See what a coding-agent guard would have stopped in your past sessions, before you switch it on.

A guard is a hook that looks at each command an agent wants to run and can stop it. A guard that is too strict interrupts you for nothing, and a handful of test commands won't show that. `guard-replay` takes the commands that Claude Code or Codex sent on your machine, hands each one to the guard as text, and counts the answers. It doesn't run the commands.

## Example

You have a guard, `old.sh`, that stops every command with `rm -rf` somewhere in its text. The new one, `new.sh`, asks only when a command starts with it. Replay both over your last 30 days:

```console
$ npx guard-replay ./old.sh ./new.sh --show
6 different calls, made 7 times in the last 30 days

guard 1: ./old.sh
guard 2: ./new.sh

           guard 1  guard 2
  stopped        2        0
  asked          0        1
  allowed        4        5

Programs that stand out in the calls that guard 1 held back:
  rm  1 of 1

Programs that stand out in the calls that guard 2 held back:
  rm  1 of 1

The guards give different answers about 2 calls:
  stopped / allowed  1
  stopped / asked    1

guard 1: stopped: rm -rf is not allowed
guard 2: allowed
  in /Users/sam/shop
    git commit -m 'drop the rm -rf helper'

guard 1: stopped: rm -rf is not allowed
guard 2: asked: deletes a folder
  in /Users/sam/shop
    rm -rf build
```

The old guard also stopped a commit, because its message mentions `rm -rf`.

## Use it

You need [Node.js](https://nodejs.org) 22 or later, or [Bun](https://bun.sh).

Give the guard's command as it stands in your hook settings, and put all of it in one pair of quotes:

```bash
npx guard-replay 'npx -y cc-safety-net hook --claude-code'
```

Guards start in the folder of each call, as in Claude Code. A guard that is only a path, such as `./old.sh`, still means the file in the folder you're in. Inside a longer command, write the path in full, as in `'python3 /Users/sam/guards/guard.py'`. `guard-replay` refuses a command that names a file from the folder you're in, but it doesn't look inside the text after `bash -c`.

A guard that belongs to a project is in that project's settings and names its file with `$CLAUDE_PROJECT_DIR`. It's asked only about calls from projects that hold the file, and the report says how many others were left out. Sessions that began in a project or a Git worktree that you have since deleted are among those. For a guard that belongs to a plugin, set `CLAUDE_PLUGIN_ROOT` to the plugin's folder first, which is usually `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>`.

To replay one project only, give `--from` the folder where Claude Code keeps that project's sessions. Its name is the project's path with `-` for every character that isn't a letter or a digit, so the sessions of `/Users/sam/shop` are in `~/.claude/projects/-Users-sam-shop`. When that name would be longer than 200 characters, Claude Code cuts it there and adds a hash.

The report holds counts and the names of programs installed on your machine or, with another `--matcher`, of the agent's tools. With `--show` or `--json` it also holds the commands themselves, and those can contain private text.

| Option      | Meaning                                                                                                                   | Default                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `--show`    | Also print the calls that the guard held back or failed on. With several guards, print those that they judged differently | off                    |
| `--agent`   | Whose sessions to read: `claude` or `codex`                                                                               | `claude`               |
| `--matcher` | Which tools the guard covers, as in your hook settings, such as `'Bash\|Write\|Edit'`                                     | `Bash`                 |
| `--days`    | How many days to go back                                                                                                  | 30                     |
| `--limit`   | How many different calls to ask about at most, the newest first                                                           | 1000                   |
| `--from`    | A session file, or a folder that holds them                                                                               | the agent's own folder |
| `--timeout` | Seconds to wait for each answer                                                                                           | 60                     |
| `--jobs`    | How many calls to ask about at once                                                                                       | 4                      |
| `--json`    | Print every call and its answers as one line of JSON, and the number of calls on stderr                                   | off                    |

## What the answers mean

`guard-replay` reads an answer by [Claude Code's rules](https://code.claude.com/docs/en/hooks#exit-code-output).

| Answer     | What Claude Code does with the call                                                                                                                         |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stopped`  | Doesn't run it                                                                                                                                              |
| `asked`    | Waits for you                                                                                                                                               |
| `changed`  | Goes on with the input that the guard put in its place                                                                                                      |
| `ended`    | Goes on with it, and then ends the turn                                                                                                                     |
| `warned`   | Goes on with it and passes on the guard's message                                                                                                           |
| `allowed`  | Goes on as if there were no guard                                                                                                                           |
| `approved` | Runs it without asking you, where it might have asked                                                                                                       |
| `failed`   | Goes on as if there were no guard, unless the hook has `"onFailure": "block"`. The guard crashed, took too long or printed JSON that Claude Code can't read |

The first three count as held back. The same command through the same tool from the same folder in the same project is one call, however often it was sent.

A guard can leave a program running that still holds its output open. Claude Code then doesn't run a call that the guard approved, changed, put off or gave context for, nor one whose answer is broken JSON. `guard-replay` counts such a call as `stopped`. Send the program's output to `/dev/null` to avoid this.

A program stands out when it is in at least twice as large a share of the calls held back as of all calls. When more than half of all calls were held back, it stands out when every call with it was. When all of them were, no program stands out.

## Limits

- **Today's files:** a guard that looks at your files or at Git sees them as they are now. When a call's folder is gone, the guard starts in the folder where the session began or else in your home folder. When either of the first two is gone, the guard may let the call through unchecked or stop it for no reason. The report says how many such calls there were, and `--json` lists the deleted folders of each call under `gone`.
- **The guard runs for real.** If it keeps a log or asks a server, the replayed calls end up there too. A guard that runs what it reads would run your recorded commands, so each guard first gets three invented ones that would leave a temporary file behind. If the file appears, the replay stops. This can't find every such guard, so don't replay one that you wouldn't switch on.
- **Time:** Claude Code waits 600 seconds for a guard unless your settings say otherwise. `guard-replay` waits 60 unless you give `--timeout`.
- **What the guard is told:** the permission mode is always `default`. Some fields are missing, such as `prompt_id`, `effort`, `model` and those about subagents.
- **Kept sessions only:** Claude Code deletes sessions after 30 days unless you change [`cleanupPeriodDays`](https://code.claude.com/docs/en/settings-reference#cleanupperioddays).
- **Programs that a guard leaves running:** when the guard ends with an exit code other than 0 or 2, `guard-replay` usually ends those programs too, so it can miss that they held the output open.
- **Command hooks only.** `if`, `args` and `onFailure` from your settings aren't applied.
- **Codex:** only its shell commands are read, and the guard gets them in Claude Code's form. Archived and compressed sessions are left out, and so are old ones that don't list their commands as items.
- **Sent isn't done:** the sessions also hold commands that you or another guard refused.
- `guard-replay` hasn't been tested on Windows.

## Other ways to test a guard

`destructive_command_guard` can [check a file of commands](https://github.com/Dicklesworthstone/destructive_command_guard) against its own rules with `dcg simulate`.

## Licence

[MIT](LICENSE). The built file contains code from other packages, whose licences are in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
