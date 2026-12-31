# guard-tools

Two packages, described in [README.md](README.md).

- `bun run check` builds, typechecks, lints, checks the docs and runs every test. Build first when you run one test, because the packages use each other's built files and `packages/guard-replay/test/cli.test.ts` runs the built tool.
- Read `node_modules/effect/AGENTS.md` before you edit Effect code.
- `packages/guard-replay/README.md` shows real output, and `cli.test.ts` compares it. After a change to the report, copy the new output there.
- Guards answer by [Claude Code's hook rules](https://code.claude.com/docs/en/hooks#exit-code-output). Read that page again before you change `Guard.ts`.
- Never commit a real session or a command from one. The tests use invented ones.
- When the packages inside `guard-replay.js` change, update `THIRD_PARTY_LICENSES.md`.
- To release, merge the new versions in `packages/*/package.json` and wait until `tested` holds that commit. Then run `gh workflow run release.yml --ref tested -f package=NAME` for each package that changed; `guard-replay` contains `list-bash-commands`, so release both when that one changes. A version is public only after the maintainer approves it under **Staged Packages** on npm. npm accepts an upload only while that package's settings there name `release.yml` of this repository as a trusted publisher. Leave `npm publish` off in that setting, because the approval depends on it.

## Goal

The goals and design principles are those that the project shares with the maintainer's other tools. Where you have the command `agent ops goals`, read what it prints before you choose between two ways or propose new work.
