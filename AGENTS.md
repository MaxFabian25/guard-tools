# guard-tools

Two packages, described in [README.md](README.md).

- `bun run check` builds, typechecks, lints, checks the docs and runs every test. Build first when you run one test, because the packages use each other's built files and `packages/guard-replay/test/cli.test.ts` runs the built tool.
- Read `node_modules/effect/AGENTS.md` before you edit Effect code.
- `packages/guard-replay/README.md` shows real output, and `cli.test.ts` compares it. After a change to the report, copy the new output there.
- Guards answer by [Claude Code's hook rules](https://code.claude.com/docs/en/hooks#exit-code-output). Read that page again before you change `Guard.ts`.
- Never commit a real session or a command from one. The tests use invented ones.
- When the packages inside `guard-replay.js` change, update `THIRD_PARTY_LICENSES.md`.
