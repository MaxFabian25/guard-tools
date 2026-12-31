import { BunServices } from "@effect/platform-bun";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Clock, Effect, FileSystem, Record, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { claudeCall, codexCall } from "./support/sessions.ts";

// Each test starts the built tool several times, which takes long on a busy machine.
setDefaultTimeout(60_000);

const built = new URL("../dist/guard-replay.js", import.meta.url).pathname;
const readme = new URL("../README.md", import.meta.url).pathname;

/** Two small guards. The old one searches the text for a word, and the new one for a command. */
const guards = {
  "old.sh":
    "#!/bin/sh\ngrep -q 'rm -rf' && { echo 'rm -rf is not allowed' >&2; exit 2; }\nexit 0\n",
  "new.sh": `#!/bin/sh\ngrep -q '"command":"rm -rf' && echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"deletes a folder"}}'\nexit 0\n`,
  "my guard.sh": "exit 0\n",
};
const commands = [
  "git status",
  "git commit -m 'drop the rm -rf helper'",
  "rm -rf build",
  "bun test",
  "git status",
  "ls",
  "git diff",
];

/**
 * Calls that lack a folder: the one they came from, the one where their session began and the command, the newest call
 * first. The last command of each would leave a file behind if a guard ran it.
 */
const reset = "git reset --hard";
const bait = `${reset} "$(touch ~/ran)"`;
const lacking: Record<
  string,
  ReadonlyArray<readonly [cwd: string, project: string, command: string]>
> = {
  own: [
    ["deleted", "deleted", reset],
    ["shop", "shop", bait],
  ],
  project: [
    ["shop", "deleted", reset],
    ["shop", "shop", bait],
  ],
  all: [
    ["deleted", "deleted", reset],
    ["deleted", "shop", bait],
  ],
  many: [
    ...["a", "b", "c", "d", "e"].map(
      (name) => ["deleted", "deleted", `ls ${name}`] as const,
    ),
    ["shop", "shop", bait],
  ],
};

const readRow = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      call: Schema.Struct({
        tool: Schema.String,
        canLoosen: Schema.Boolean,
        input: Schema.Struct({
          command: Schema.String,
          description: Schema.optionalKey(Schema.String),
        }),
        cwd: Schema.String,
        project: Schema.String,
        session: Schema.String,
        file: Schema.String,
        at: Schema.String,
        times: Schema.Int,
      }),
      gone: Schema.Array(Schema.String),
      answers: Schema.Array(
        Schema.Struct({
          verdict: Schema.String,
          reason: Schema.String,
          problem: Schema.String,
        }),
      ),
    }),
  ),
  { onExcessProperty: "error" },
);

/** Runs the built tool from the folder of the guards, in a home folder with invented sessions. */
const replay = (runtime: "node" | "bun", ...args: ReadonlyArray<string>) =>
  replayWith({}, runtime, ...args);
const replayWith = (
  variables: Record<string, string | undefined>,
  runtime: "node" | "bun",
  ...args: ReadonlyArray<string>
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const now = yield* Clock.currentTimeMillis;
    const at = (minutes: number) =>
      new Date(now - minutes * 60_000).toISOString();
    const cwd = `${home}/shop`;
    yield* fs.makeDirectory(cwd);
    yield* fs.makeDirectory(`${home}/.claude/projects/shop/subagents`, {
      recursive: true,
    });
    yield* fs.makeDirectory(`${home}/.codex/sessions/2026`, {
      recursive: true,
    });
    yield* fs.writeFileString(
      `${home}/.claude/projects/shop/subagents/a.jsonl`,
      commands
        .map((command, n) =>
          claudeCall({ id: `t${n}`, at: at(n), command, cwd }),
        )
        .join("\n"),
    );
    yield* fs.writeFileString(
      `${home}/.codex/sessions/2026/a.jsonl`,
      codexCall({
        id: "c",
        at: at(1),
        command: ["/bin/bash", "-lc", "rm -rf build"],
        cwd,
      }),
    );
    yield* fs.makeDirectory(`${home}/guards`);
    for (const [name, text] of Object.entries(guards)) {
      yield* fs.writeFileString(`${home}/guards/${name}`, text);
      yield* fs.chmod(`${home}/guards/${name}`, 0o755);
    }
    // Another home of each agent, with calls from three days ago, a folder that looks like a session and a session
    // that nobody may read.
    for (const folder of ["claude/projects", "codex/sessions", "tools"])
      yield* fs.makeDirectory(`${home}/other/${folder}`, { recursive: true });
    const other = { id: "o", at: at(3 * 24 * 60), cwd };
    yield* fs.writeFileString(
      `${home}/other/claude/projects/a.jsonl`,
      [`echo "$(touch ${home}/ran)"`, "KEY=sk-1 jensen; eval pwd"]
        .map((command, n) => claudeCall({ ...other, id: `o${n}`, command }))
        .join("\n"),
    );
    yield* fs.writeFileString(
      `${home}/other/tools/a.jsonl`,
      ["my-tool", "ls"]
        .map((command) => claudeCall({ ...other, id: command, command }))
        .join("\n"),
    );
    yield* fs.makeDirectory(`${home}/other/claude/projects/dir.jsonl`);
    yield* fs.writeFileString(`${home}/other/claude/projects/b.jsonl`, "");
    yield* fs.chmod(`${home}/other/claude/projects/b.jsonl`, 0);
    yield* fs.writeFileString(
      `${home}/other/codex/sessions/a.jsonl`,
      codexCall({ ...other, command: ["/bin/bash", "-lc", "pwd"] }),
    );
    // Two projects, of which the first one holds a guard of its own.
    yield* fs.makeDirectory(`${home}/one/hooks`, { recursive: true });
    yield* fs.makeDirectory(`${home}/two`);
    yield* fs.writeFileString(
      `${home}/one/hooks/guard.py`,
      'import sys\nsys.exit(2 if "rm -rf" in sys.stdin.read() else 0)\n',
    );
    for (const project of ["one", "two"])
      yield* fs.writeFileString(`${home}/${project}/rules.txt`, "");
    for (const [at, project, command] of [
      [0, "two", "ls"],
      [1, "two", "cat a"],
      [2, "one", "rm -rf build"],
      [3, "one", "ls"],
    ] as const) {
      yield* fs.makeDirectory(`${home}/other/projects`, { recursive: true });
      yield* fs.writeFileString(
        `${home}/other/projects/${at}.jsonl`,
        claudeCall({
          ...other,
          id: `p${at}`,
          at: other.at.replace(/\d\dZ$/, `${99 - at}Z`),
          command,
          cwd: `${home}/${project}`,
        }),
      );
    }
    for (const [name, calls] of Object.entries(lacking)) {
      yield* fs.makeDirectory(`${home}/lacking/${name}`, { recursive: true });
      for (const [n, [cwd, project, command]] of calls.entries())
        yield* fs.writeFileString(
          `${home}/lacking/${name}/${n}.jsonl`,
          [
            JSON.stringify({ cwd: `${home}/${project}` }),
            claudeCall({
              id: `${name}${n}`,
              at: at(n),
              command: command.replace("~", home),
              cwd: `${home}/${cwd}`,
            }),
          ].join("\n"),
        );
    }
    yield* fs.makeDirectory(`${home}/tools`);
    yield* fs.writeFileString(`${home}/tools/my-tool`, "");
    const program = runtime === "bun" ? process.execPath : runtime;
    const handle = yield* ChildProcess.make(program, [built, ...args], {
      cwd: `${home}/guards`,
      env: {
        HOME: home,
        CLAUDE_CONFIG_DIR: undefined,
        CODEX_HOME: undefined,
        CLAUDE_PLUGIN_ROOT: undefined,
        NO_COLOR: "1",
        ...Record.map(variables, (value) => value?.replaceAll("~", home)),
      },
      extendEnv: true,
      stdin: "ignore",
    });
    const read = (stream: typeof handle.stdout) =>
      Stream.mkString(Stream.decodeText(stream));
    const [stdout, stderr, code] = yield* Effect.all(
      [read(handle.stdout), read(handle.stderr), handle.exitCode],
      { concurrency: "unbounded" },
    );
    return {
      code: Number(code),
      stdout: stdout.replaceAll(home, "~"),
      // A busy machine may need long for any guard.
      stderr: stderr
        .replace(/^Still at work on .*\n/, "")
        .replaceAll(home, "~"),
      wasLong: stderr.startsWith("Still at work on 2 calls.\n"),
      ran: yield* fs.exists(`${home}/ran`),
    };
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise);

describe.concurrent("the built tool", () => {
  for (const runtime of ["node", "bun"] as const) {
    test(`compares two guards under ${runtime}, as the README shows`, async () => {
      const { code, stdout, stderr } = await replay(
        runtime,
        "./old.sh",
        "./new.sh",
        "--show",
      );
      expect([code, stderr]).toEqual([0, ""]);
      expect(await Bun.file(readme).text()).toContain(
        `$ npx guard-replay ./old.sh ./new.sh --show\n${stdout.replaceAll("~/shop", "/Users/sam/shop")}\`\`\``,
      );
    });
  }

  test("refuses a guard that would run the calls, before it gets one", async () => {
    const from = ["--from", "../other/claude/projects"];
    const { code, stdout, stderr, ran } = await replay(
      "node",
      "bash",
      "./old.sh",
      ...from,
    );
    expect([code, stdout, stderr, ran]).toEqual([
      2,
      "",
      "This guard runs the commands that it reads, so the replay stopped before your recorded calls: bash\nIf these words are one guard, put all of them in one pair of quotes.\n",
      false,
    ]);
    const second = await replay("node", "./old.sh", "sh -c bash", ...from);
    expect([second.code, second.ran]).toEqual([2, false]);
    expect(second.stderr).toContain("before your recorded calls: sh -c bash\n");
    const alone = await replay("node", "env bash", ...from);
    expect(alone.stderr).toBe(
      "This guard runs the commands that it reads, so the replay stopped before your recorded calls: env bash\n",
    );
  });

  test("says which calls lack a folder that is gone", async () => {
    const guard =
      'cd "$CLAUDE_PROJECT_DIR" 2>/dev/null || exit 0; grep -q "git reset" && exit 2; exit 0';
    for (const [name, cwd] of [
      ["own", "~/deleted"],
      ["project", "~/shop"],
    ] as const) {
      const from = ["--from", `../lacking/${name}`];
      const { stdout } = await replay("node", guard, ...from);
      expect(stdout).toContain(
        "\n  stopped  1\n  allowed  1\n\n1 call or its session started in a folder that is gone now, so a guard may have let it through unchecked",
      );
      const json = await replay("node", guard, ...from, "--json");
      expect(
        json.stdout
          .trim()
          .split("\n")
          .map((line) => readRow(line))
          .map(({ call, gone }) => [call.cwd, gone]),
      ).toEqual([
        [cwd, ["~/deleted"]],
        ["~/shop", []],
      ]);
    }
  });

  test("refuses a guard that runs the calls only where a folder is still there", async () => {
    for (const name of ["own", "project", "all"]) {
      const { code, stderr, ran } = await replay(
        "node",
        'cd "$CLAUDE_PROJECT_DIR" 2>/dev/null || exit 0; bash',
        "--from",
        `../lacking/${name}`,
      );
      expect([name, code, ran]).toEqual([name, 2, false]);
      expect(stderr).toStartWith("This guard runs the commands that it reads");
    }
  });

  test("refuses a guard that names a file in the folder you're in", async () => {
    const { code, stdout, stderr } = await replay("node", "bash old.sh");
    expect([code, stdout, stderr]).toEqual([
      2,
      "",
      "old.sh is in the folder you're in, but a guard starts in the folder of each call.\nIf the guard means this file, write it in full: ~/guards/old.sh\nIf it means something else, start guard-replay in another folder.\n",
    ]);
    const spaced = await replay("node", "sh 'my guard.sh'");
    expect(spaced.stderr).toContain(
      'write it in full: "~/guards/my guard.sh"\n',
    );
  });

  test("asks a project's own guard about that project's calls only", async () => {
    const guard = 'python3 "$CLAUDE_PROJECT_DIR"/hooks/guard.py';
    const from = ["--from", "../other/projects"];
    const { stdout, stderr } = await replay("node", guard, ...from);
    expect([stdout, stderr]).toEqual([
      "2 different calls, made 2 times in the last 30 days\n2 more calls from projects that don't hold the guard are left out.\n\n  stopped  1\n  allowed  1\n\nPrograms that stand out in the calls held back:\n  rm  1 of 1\n",
      "",
    ]);
    const none = await replay("node", guard);
    expect([none.code, none.stderr]).toEqual([
      2,
      "None of the recorded calls comes from a project that holds hooks/guard.py.\n",
    ]);
    const unmatched = await replay("node", guard, "--matcher", "Write");
    expect(unmatched.stderr).toStartWith("No call that matches Write is in ");
    const limited = await replay("node", guard, ...from, "--limit", "1");
    expect(limited.stdout).toStartWith(
      "1 different call, made once in the last 30 days\nThese are the newest of 2. Raise --limit to ask about more.\n2 more calls from projects that don't hold the guard are left out.\n",
    );
  });

  test("leaves out a project that lacks any file that any guard names", async () => {
    const guard = 'python3 "$CLAUDE_PROJECT_DIR"/hooks/guard.py';
    const from = ["--from", "../other/projects"];
    for (const guards of [
      ["true", guard],
      [`${guard} "$CLAUDE_PROJECT_DIR"/rules.txt`],
    ]) {
      const { stdout } = await replay("node", ...guards, ...from);
      expect(stdout).toStartWith(
        "2 different calls, made 2 times in the last 30 days\n2 more calls from projects that don't hold the guard are left out.\n",
      );
    }
  });

  test("asks where a plugin is before it replays that plugin's guard", async () => {
    const guard = 'sh "${CLAUDE_PLUGIN_ROOT}/old.sh"';
    const { code, stdout, stderr } = await replay("node", guard);
    expect([code, stdout]).toEqual([2, ""]);
    expect(stderr).toContain(
      "Set CLAUDE_PLUGIN_ROOT to the plugin's own folder",
    );
    const second = await replay("node", "./old.sh", guard);
    expect([second.code, second.stderr]).toEqual([2, stderr]);
    const known = await replayWith(
      { CLAUDE_PLUGIN_ROOT: "~/guards" },
      "node",
      guard,
    );
    expect(known.stdout).toContain("\n  stopped  2\n  allowed  4\n");
  });

  test("stops early when Python can't find the guard, which looks like a stop", async () => {
    const { code, stdout, stderr } = await replay(
      "node",
      "python3 /nowhere/guard.py",
    );
    expect([code, stdout]).toEqual([2, ""]);
    expect(stderr).toStartWith(
      "This guard failed on each of the first 5 calls, so the replay stopped: python3 /nowhere/guard.py\na file seems to be missing\nWhere this hook is switched on, Claude Code would stop such a call too. If the guard belongs to one project, use --from with that project's sessions. Those of /Users/sam/shop are in ~/.claude/projects/-Users-sam-shop.\n",
    );
    // This one also fails in another way, so a project's missing file doesn't explain it.
    const mixed = await replay(
      "node",
      "grep -q git && exec python3 /nowhere/guard.py; exit 1",
    );
    expect([mixed.code, mixed.stdout]).toEqual([2, ""]);
    expect(mixed.stderr).not.toContain("belongs to one project");
  });

  test("reports on a guard whose every answer is spoiled by a program that it leaves running", async () => {
    const allow = `echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'; sleep 15 & exit 0`;
    const { code, stdout } = await replay("node", allow, "true", "--jobs", "8");
    expect(code).toBe(0);
    expect(stdout).toContain("\n  stopped        6        0\n");
    expect(stdout).toContain(
      "\nClaude Code stops 6 calls because guard 1 left a program running that holds its output open. Send that program's output to /dev/null.\n",
    );
  });

  test("says that it is at work when a guard is slow", async () => {
    const { code, wasLong } = await replay(
      "node",
      // Slow for only one of the three invented commands.
      'grep -q \'"command":"true;\' && sleep 11; exit 0',
      "--from",
      "../other/claude/projects",
    );
    expect([code, wasLong]).toEqual([0, true]);
  });

  test("names only programs that the machine knows", async () => {
    const { stdout } = await replay(
      "node",
      "grep -q eval && exit 2; exit 0",
      "--from",
      "../other/claude/projects",
    );
    expect(stdout).toEndWith(
      "\n  stopped  1\n  allowed  1\n\nPrograms that stand out in the calls held back:\n  eval  1 of 1\n",
    );
  });

  test("looks for programs in every folder of PATH, and needs neither it nor HOME", async () => {
    const guard = "/usr/bin/grep -q my-tool && exit 2; exit 0";
    const from = ["--from", "../other/tools"];
    const { stdout } = await replayWith(
      { PATH: `/nowhere:~/tools:${process.env["PATH"]}` },
      "node",
      guard,
      ...from,
    );
    expect(stdout).toEndWith("held back:\n  my-tool  1 of 1\n");
    const bare = await replayWith(
      { PATH: undefined, HOME: undefined },
      "bun",
      guard,
      ...from,
    );
    expect([bare.code, bare.stderr]).toEqual([0, ""]);
  });

  test("goes back as many days as it is told", async () => {
    const from = ["--from", "../other/claude/projects"];
    const none = await replay("node", "true", ...from, "--days", "2");
    expect([none.code, none.stderr]).toEqual([
      2,
      "No call that matches Bash is in ~/other/claude/projects from the last 2 days. 1 session file couldn't be read.\n",
    ]);
    const { stdout } = await replay("node", "true", ...from, "--days", "4");
    expect(stdout).toBe(
      "2 different calls, made 2 times in the last 4 days\n1 session file couldn't be read.\n\n  stopped  0\n  allowed  2\n",
    );
  });

  test("finds the sessions where the agents' own variables say", async () => {
    const claude = await replayWith(
      { CLAUDE_CONFIG_DIR: "../other/claude" },
      "node",
      "true",
    );
    expect(claude.stdout).toStartWith("2 different calls,");
    const codex = await replayWith(
      { CODEX_HOME: "../other/codex" },
      "node",
      "true",
      "--agent",
      "codex",
      "--json",
    );
    expect(readRow(codex.stdout).call.input.command).toBe("pwd");
  });

  test("waits for an answer as long as it is told", async () => {
    const { code, stderr } = await replay(
      "node",
      "sleep 20",
      "--from",
      "../other/claude/projects",
      "--timeout",
      "1",
    );
    expect(code).toBe(2);
    expect(stderr).toStartWith(
      "This guard failed on each of the first 2 calls, so the replay stopped: sleep 20\nno answer within 1s\n",
    );
  });

  test("goes on when a guard fails on some of the first calls", async () => {
    const { stdout } = await replay(
      "node",
      "grep -q 'git status' && exit 1; exit 0",
    );
    expect(stdout).toContain("  allowed  5\n  failed   1\n");
  });

  test("judges a guard by calls whose folders are still there", async () => {
    const from = ["--from", "../lacking/many"];
    // Without its own exit code, a failed cd gives 1 in some shells and 2 in others, and 2 stops a call.
    const sound = 'cd "$CLAUDE_PROJECT_DIR" || exit 1';
    const { code, stdout } = await replay("node", sound, ...from);
    expect(code).toBe(0);
    expect(stdout).toContain("  allowed  1\n  failed   5\n");
    const broken = await replay("node", "no-such-guard", ...from);
    expect([broken.code, broken.stdout]).toEqual([2, ""]);
    expect(broken.stderr).toStartWith(
      "This guard failed on the first call, so the replay stopped: no-such-guard\nexit code 127\n",
    );
    const none = await replay(
      "node",
      sound,
      "--from",
      "../lacking/all/0.jsonl",
    );
    expect(none.stdout).toContain("  allowed  0\n  failed   1\n");
  });

  test("shows what a broken guard wrote only with --show", async () => {
    const guard = "cat >&2; exit 1";
    const { stderr } = await replay("node", guard);
    expect(stderr).toBe(
      `This guard failed on each of the first 5 calls, so the replay stopped: ${guard}\nexit code 1\nAdd --show to see what it wrote, which can hold parts of your commands.\n`,
    );
    const two = await replay("node", "true", "no-such-guard");
    expect(two.stderr).toContain(
      "\nIf these words are one guard, put all of them in one pair of quotes.\n",
    );
    expect((await replay("node", guard, "--show")).stderr).toContain(
      '"command":"git status"',
    );
  });

  test("takes no number of days that a date can't hold", async () => {
    const { code, stdout } = await replay("node", "true", "--days", "36501");
    expect(code).toBe(1);
    expect(stdout).not.toContain("allowed");
  });

  test("takes no number below 1", async () => {
    for (const option of ["--days", "--limit", "--timeout", "--jobs"]) {
      const { code, stdout } = await replay("node", "true", option, "0");
      expect([option, code]).toEqual([option, 1]);
      expect(stdout).not.toContain("allowed");
    }
  });

  test("reads Codex's sessions", async () => {
    const { stdout } = await replay("node", "./old.sh", "--agent", "codex");
    expect(stdout).toBe(
      "1 different call, made once in the last 30 days\n\n  stopped  1\n  allowed  0\n",
    );
  });

  test("asks about the newest calls first and says what it left out", async () => {
    const { stdout } = await replay("node", "./old.sh", "--limit", "2");
    expect(stdout).toStartWith(
      "2 different calls, made 3 times in the last 30 days\nThese are the newest of 6. Raise --limit to ask about more.\n",
    );
  });

  test("prints every answer as JSON", async () => {
    const { stdout, stderr } = await replay("node", "./old.sh", "--json");
    expect(stderr).toBe(
      "6 different calls, made 7 times in the last 30 days\n",
    );
    const rows = stdout
      .trim()
      .split("\n")
      .map((line) => readRow(line));
    expect(
      rows.map(({ call, answers }) => [
        call.input.command,
        call.times,
        answers[0]?.verdict,
      ]),
    ).toEqual([
      ["git status", 2, "allowed"],
      [commands[1], 1, "stopped"],
      ["rm -rf build", 1, "stopped"],
      ["bun test", 1, "allowed"],
      ["ls", 1, "allowed"],
      ["git diff", 1, "allowed"],
    ]);
    expect(rows[0]?.call).toMatchObject({
      tool: "Bash",
      cwd: "~/shop",
      project: "~/shop",
      session: "session-1",
      file: "~/.claude/projects/shop/subagents/a.jsonl",
    });
  });

  test("stops early when the guard is misspelled", async () => {
    const { code, stdout, stderr } = await replay("node", "no-such-guard");
    expect([code, stdout]).toEqual([2, ""]);
    expect(stderr).toStartWith(
      "This guard failed on each of the first 5 calls, so the replay stopped: no-such-guard\nexit code 127\n",
    );
  });

  test("says so when there is nothing to replay", async () => {
    const none = await replay("node", "true", "--matcher", "Write");
    expect([none.code, none.stderr]).toEqual([
      2,
      "No call that matches Write is in ~/.claude/projects from the last 30 days.\n",
    ]);
    const missing = await replay("node", "true", "--from", "/nowhere");
    expect(missing.code).not.toBe(0);
  });
});
