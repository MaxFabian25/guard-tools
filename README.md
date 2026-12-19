# guard-tools

Two tools for people who write or choose guards for coding agents. A guard looks at each command that an agent such as Claude Code or Codex wants to run, and can stop it.

- [`guard-replay`](packages/guard-replay/README.md) shows what a guard would have stopped in your past sessions, before you switch it on. It also compares two guards, or two versions of one.
- [`list-bash-commands`](packages/list-bash-commands/README.md) lists every command that Bash could start from a text, without running any of it. It is a library to build a guard on.

Both are written in [Effect](https://effect.website) and run on Node.js and Bun.

## Licence

[MIT](LICENSE)
