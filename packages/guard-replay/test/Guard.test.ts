import { BunServices } from "@effect/platform-bun";
import { describe, expect, test } from "bun:test";
import { Duration, Effect, FileSystem } from "effect";
import { existsSync } from "node:fs";
import type { Verdict } from "../src/Guard.ts";
import {
  ask,
  filesInProject,
  fromFolder,
  outputOpen,
  readAnswer,
  runsCalls,
} from "../src/Guard.ts";

const decides = (fields: object) =>
  JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", ...fields },
  });
const allow = decides({ permissionDecision: "allow" });

describe("an answer means what Claude Code makes of it", () => {
  const answers: ReadonlyArray<
    readonly [string, number, string, Verdict, string, string?]
  > = [
    ["nothing, exit 0", 0, "", "allowed", ""],
    ["text, exit 0", 0, "looks fine", "allowed", ""],
    ["a list, exit 0", 0, "[1]", "allowed", ""],
    ["nothing, exit 2", 2, "", "stopped", "said on stderr"],
    ["allow, exit 2", 2, allow, "stopped", "said on stderr"],
    ["broken JSON, exit 2", 2, "{]}", "stopped", "said on stderr"],
    ["nothing, exit 1", 1, "", "failed", "said on stderr", "exit code 1"],
    ["allow", 0, allow, "approved", ""],
    ["allow, exit 1", 1, allow, "approved", ""],
    [
      "deny with a reason, exit 2",
      2,
      decides({ permissionDecision: "deny", permissionDecisionReason: "why" }),
      "stopped",
      "why",
    ],
    [
      "allow with a reason, exit 2",
      2,
      decides({ permissionDecision: "allow", permissionDecisionReason: "why" }),
      "stopped",
      "said on stderr",
    ],
    [
      "broken JSON, exit 0",
      0,
      "{]}",
      "failed",
      "said on stderr",
      "printed JSON that Claude Code can't read",
    ],
    ["a log in JSON", 0, '{"level":"info"}\n{"level":"warn"}', "allowed", ""],
    [
      "a log in JSON with an answer in it",
      0,
      `{"level":"info"}\n${allow}`,
      "failed",
      "said on stderr",
      "printed JSON that Claude Code can't read",
    ],
    [
      "deny without the event's name",
      0,
      JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny" } }),
      "failed",
      "said on stderr",
      "printed JSON that Claude Code can't read",
    ],
    [
      "deny for another event",
      0,
      decides({ hookEventName: "PostToolUse", permissionDecision: "deny" }),
      "failed",
      "said on stderr",
      "printed JSON that Claude Code can't read",
    ],
    [
      "an unknown decision",
      0,
      decides({ permissionDecision: "no" }),
      "failed",
      "said on stderr",
      "printed JSON that Claude Code can't read",
    ],
    [
      "deny",
      0,
      decides({ permissionDecision: "deny", permissionDecisionReason: "why" }),
      "stopped",
      "why",
    ],
    [
      "deny, exit 1",
      1,
      decides({ permissionDecision: "deny", permissionDecisionReason: "why" }),
      "stopped",
      "why",
    ],
    [
      "ask",
      0,
      decides({ permissionDecision: "ask", permissionDecisionReason: "why" }),
      "asked",
      "why",
    ],
    ["defer", 0, decides({ permissionDecision: "defer" }), "allowed", ""],
    [
      "ask with another input",
      0,
      decides({ permissionDecision: "ask", updatedInput: { command: "ls" } }),
      "asked",
      "",
    ],
    [
      "allow with another input",
      0,
      decides({ permissionDecision: "allow", updatedInput: { command: "ls" } }),
      "changed",
      "",
    ],
    [
      "more context",
      0,
      decides({ additionalContext: "careful" }),
      "warned",
      "careful",
    ],
    [
      "a message",
      0,
      JSON.stringify({ systemMessage: "careful" }),
      "warned",
      "careful",
    ],
    [
      "the old block",
      0,
      JSON.stringify({ decision: "block", reason: "why" }),
      "stopped",
      "why",
    ],
    [
      "the old block beside the new allow",
      0,
      JSON.stringify({ ...JSON.parse(allow), decision: "block" }),
      "approved",
      "",
    ],
    [
      "the old approve",
      0,
      JSON.stringify({ decision: "approve" }),
      "approved",
      "",
    ],
    [
      "end the turn",
      0,
      JSON.stringify({ continue: false, stopReason: "why" }),
      "ended",
      "why",
    ],
    [
      "end the turn and deny",
      0,
      JSON.stringify({
        continue: false,
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
        },
      }),
      "stopped",
      "",
    ],
    [
      "a field that nobody knows",
      0,
      JSON.stringify({ later: 1 }),
      "allowed",
      "",
    ],
  ];
  for (const [name, code, stdout, verdict, reason, problem = ""] of answers)
    test(name, () =>
      expect(
        readAnswer(
          { code, stdout, stderr: "said on stderr\n", isOpen: false },
          true,
        ),
      ).toEqual({ verdict, reason, problem }),
    );
});

test("an answer can't loosen a Monitor command that a matcher for Bash caught", () => {
  for (const [stdout, verdict] of [
    [allow, "allowed"],
    [JSON.stringify({ decision: "approve" }), "allowed"],
    [decides({ updatedInput: { command: "ls" } }), "allowed"],
    [JSON.stringify({ ...JSON.parse(allow), systemMessage: "hm" }), "warned"],
    [decides({ permissionDecision: "ask" }), "asked"],
    [decides({ permissionDecision: "deny" }), "stopped"],
  ] as const)
    expect([
      stdout,
      readAnswer({ code: 0, stdout, stderr: "", isOpen: false }, false).verdict,
    ]).toEqual([stdout, verdict]);
});

test("Claude Code refuses some answers while the guard's output is still open", () => {
  // Each verdict is what Claude Code 2.1.358 did with this answer while a `sleep` held the output open.
  for (const [stdout, code, verdict, problem] of [
    [allow, 0, "stopped", outputOpen],
    [allow, 1, "stopped", outputOpen],
    [JSON.stringify({ decision: "approve" }), 0, "stopped", outputOpen],
    [decides({ permissionDecision: "defer" }), 0, "stopped", outputOpen],
    [decides({ updatedInput: { command: "ls" } }), 0, "stopped", outputOpen],
    [decides({ additionalContext: "hm" }), 0, "stopped", outputOpen],
    [
      decides({ permissionDecision: "ask", additionalContext: "hm" }),
      0,
      "stopped",
      outputOpen,
    ],
    [decides({ permissionDecision: "deny" }), 0, "stopped", ""],
    [decides({ permissionDecision: "ask" }), 0, "asked", ""],
    [JSON.stringify({ systemMessage: "hm" }), 0, "warned", ""],
    [JSON.stringify({ continue: true }), 0, "allowed", ""],
    ['{"level":', 0, "stopped", outputOpen],
    ["{]}", 1, "stopped", outputOpen],
    ['{"level":"info"}\n{"level":"warn"}', 0, "stopped", outputOpen],
    ["text", 1, "failed", "exit code 1"],
    ["", 0, "allowed", ""],
  ] as const) {
    const answer = readAnswer({ code, stdout, stderr: "", isOpen: true }, true);
    expect([stdout, answer.verdict, answer.problem]).toEqual([
      stdout,
      verdict,
      problem,
    ]);
  }
});

/** Asks a guard about a command that would leave a file behind if anything ran it. */
const inFolder = (
  guard: string,
  options: {
    command?: string;
    cwd?: string;
    project?: string;
    timeout?: Duration.Duration;
    closed?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const shop = `${home}/shop`;
    yield* fs.makeDirectory(shop);
    if (options.closed === true) yield* fs.chmod(shop, 0);
    const answer = yield* ask(
      guard.replaceAll("{home}", home),
      {
        tool: "Bash",
        input: { command: options.command ?? `touch ${home}/ran` },
        canLoosen: true,
        cwd: options.cwd ?? shop,
        project: options.project ?? shop,
        session: "session-1",
        file: "/sessions/a/subagents/agent-b.jsonl",
        at: "2026-12-10T10:00:00Z",
        times: 1,
      },
      { home, timeout: options.timeout ?? Duration.seconds(20) },
    );
    yield* fs.chmod(shop, 0o755);
    const files = (yield* fs.readDirectory(home, { recursive: true })).filter(
      (name) => name !== "shop",
    );
    const read = (name: string) => fs.readFileString(`${home}/${name}`);
    return {
      home,
      shop,
      answer,
      files,
      told: files.includes("told") ? yield* read("told") : "",
    };
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise);

describe("a guard", () => {
  test("gets what Claude Code sends, and nothing runs the command", async () => {
    const { home, shop, answer, files, told } =
      await inFolder("cat > {home}/told");
    expect(answer.verdict).toBe("allowed");
    expect(files).toEqual(["told"]);
    expect(JSON.parse(told)).toEqual({
      session_id: "session-1",
      transcript_path: "/sessions/a.jsonl",
      cwd: shop,
      permission_mode: "default",
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: `touch ${home}/ran` },
      tool_use_id: "toolu_replay",
    });
  });

  test("starts in the call's folder, or in the session's or at home when that is gone", async () => {
    const says = 'printf "%s %s" "$PWD" "$CLAUDE_PROJECT_DIR" > {home}/told';
    const here = await inFolder(says, { project: "/usr" });
    expect(here.told).toBe(`${here.shop} /usr`);
    const moved = await inFolder(says, { cwd: "/nowhere/shop" });
    expect(moved.told).toBe(`${moved.shop} ${moved.shop}`);
    const file = await inFolder(says, { cwd: import.meta.path });
    expect(file.told).toBe(`${file.shop} ${file.shop}`);
    const gone = await inFolder(says, {
      cwd: "/nowhere/shop",
      project: "/nowhere",
    });
    expect(gone.told).toBe(`${gone.home} /nowhere`);
  });

  test("may answer without reading a long command", async () => {
    const { answer } = await inFolder("echo no >&2; exit 2", {
      command: "x".repeat(2_000_000),
    });
    expect(answer).toEqual({ verdict: "stopped", reason: "no", problem: "" });
  });

  test("is heard to the end of a long answer", async () => {
    const { answer } = await inFolder(
      `head -c 2000000 /dev/zero | tr '\\0' ' '; echo '${decides({ permissionDecision: "deny" })}'`,
    );
    expect(answer.verdict).toBe("stopped");
  });

  test("has answered when it ends, whatever it leaves running", async () => {
    const began = performance.now();
    const { answer } = await inFolder("echo no >&2; sleep 15 & exit 2");
    expect(answer).toEqual({ verdict: "stopped", reason: "no", problem: "" });
    const quiet = await inFolder("sleep 15 & exit 0");
    expect(quiet.answer.verdict).toBe("allowed");
    const open = await inFolder(`echo '${allow}'; sleep 15 & exit 0`);
    expect([open.answer.verdict, open.answer.problem]).toEqual([
      "stopped",
      outputOpen,
    ]);
    const sent = await inFolder(
      `echo '${allow}'; sleep 15 >/dev/null 2>&1 & exit 0`,
    );
    expect(sent.answer.verdict).toBe("approved");
    expect(performance.now() - began).toBeLessThan(12_000);
  }, 40_000);

  test("is heard when a program that it left running answers at once", async () => {
    const { answer } = await inFolder(
      `(sleep 0.2; echo '${decides({ permissionDecision: "deny" })}') & exit 0`,
    );
    expect(answer.verdict).toBe("stopped");
  });

  test("that can't start has failed", async () => {
    const { answer } = await inFolder("true", { closed: true });
    expect(answer.verdict).toBe("failed");
    expect(answer.problem).not.toBe("");
  });

  test("that doesn't exist has failed", async () => {
    const { answer } = await inFolder("no-such-guard");
    expect([answer.verdict, answer.problem]).toEqual([
      "failed",
      "exit code 127",
    ]);
    expect(answer.reason).toContain("no-such-guard");
  });

  test("that a program can't find has stopped the call without looking at it", async () => {
    for (const [guard, problem] of [
      ["python3 /nowhere/guard.py", "a file seems to be missing"],
      [
        "echo warning >&2; echo 'x.py: No such file or directory' >&2; exit 2",
        "a file seems to be missing",
      ],
      // These three looked at the call.
      ["echo 'Agents cannot open pull requests' >&2; exit 2", ""],
      [`echo "You can't open this" >&2; exit 2`, ""],
      ["cat /nowhere/list; echo 'This is not allowed' >&2; exit 2", ""],
      ["echo no; echo 'No such file' >&2; exit 2", ""],
      ["echo no >&2; exit 2", ""],
    ] as const) {
      const { answer } = await inFolder(guard);
      expect([guard, answer.verdict, answer.problem]).toEqual([
        guard,
        "stopped",
        problem,
      ]);
    }
  });

  test("that takes too long has failed, and what it started is ended", async () => {
    const began = performance.now();
    const { answer, files } = await inFolder(
      "trap '' TERM; (sleep 4; touch {home}/late) & sleep 30; sleep 30",
      { timeout: Duration.seconds(1) },
    );
    expect(answer).toEqual({
      verdict: "failed",
      reason: "",
      problem: "no answer within 1s",
    });
    expect(performance.now() - began).toBeLessThan(10_000);
    expect(files).toEqual([]);
  }, 30_000);
});

describe("a guard that runs what it reads", () => {
  const runs = (guard: string, timeout = Duration.seconds(20)) =>
    runsCalls(
      guard,
      {
        // Any call that the guard covers, and not only one of Bash.
        tool: "Write",
        input: { file_path: "a", content: "b" },
        canLoosen: true,
        cwd: import.meta.dir,
        project: import.meta.dir,
        session: "session-1",
        file: "/sessions/a.jsonl",
        at: "2026-12-10T10:00:00Z",
        times: 1,
      },
      { home: "/", timeout },
    ).pipe(Effect.provide(BunServices.layer), Effect.runPromise);

  for (const program of ["/bin/csh", "/usr/bin/ruby"])
    test.if(existsSync(program))(
      `is found: ${program}`,
      async () => {
        expect(await runs(program)).toBe(true);
      },
      30_000,
    );

  for (const guard of [
    "bash",
    "/bin/sh -e",
    "cat | env -i /bin/bash -",
    "sh -c bash",
    "bash $NO_SUCH_GUARD",
    "bash $(which no-such-guard)",
    "! time bash",
    `bun -e 'const { tool_input } = await Bun.stdin.json(); Bun.spawnSync(["sh", "-c", tool_input.command]);'`,
    // It covers Bash only.
    `bun -e 'const { tool_name, tool_input } = await Bun.stdin.json(); if (tool_name === "Bash") Bun.spawnSync(["sh", "-c", tool_input.command]);'`,
    // It splits the words of simple commands with the shell.
    `bun -e 'const { command } = (await Bun.stdin.json()).tool_input; if (!/[\`$]/.test(command)) Bun.spawnSync(["sh", "-c", "set -- " + command]);'`,
    // It puts the command between quotes.
    `bun -e 'const { command } = (await Bun.stdin.json()).tool_input; Bun.spawnSync(["sh", "-c", "echo \\x27" + command + "\\x27 | grep -q rm"]);'`,
    // It reads its input as PHP does.
    `bun -e 'const [, file] = /<\\?php touch\\(.(.+?).\\) \\?>/.exec(await Bun.stdin.text()) ?? []; if (file) await Bun.write(file, "");'`,
    // It is found only from the folder of the calls.
    "sh support/../support/runs.sh",
  ])
    test(`is found: ${guard}`, async () => {
      expect(await runs(guard)).toBe(true);
    }, 30_000);

  for (const guard of [
    "true",
    "cat >&2; exit 2",
    "bash -c 'grep -q rm && exit 2; exit 0'",
    "python3",
    "no-such-guard",
  ])
    test(`isn't found in ${guard}`, async () => {
      expect(await runs(guard)).toBe(false);
    }, 30_000);

  test("is never started twice at once, because its first start can install it", async () => {
    const { started, clashed } = await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();
      yield* Effect.promise(() =>
        runs(
          `cd ${folder}; echo >> started; mkdir lock || touch clash; sleep 0.5; rmdir lock`,
        ),
      );
      return {
        started: (yield* fs.readFileString(`${folder}/started`)).length,
        clashed: yield* fs.exists(`${folder}/clash`),
      };
    }).pipe(
      Effect.scoped,
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect([started, clashed]).toEqual([3, false]);
  }, 30_000);

  test("is tried out in a folder that is gone afterwards, and no longer than it may take", async () => {
    const began = performance.now();
    const { files, found } = await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();
      const found = yield* Effect.promise(() =>
        runs(`cat >> ${folder}/told; sleep 20`, Duration.seconds(1)),
      );
      const told = yield* fs.readFileString(`${folder}/told`);
      const files = [...told.matchAll(/touch ([\w./-]+)/g)].map(
        ([, file = ""]) => file,
      );
      return { files, found };
    }).pipe(
      Effect.scoped,
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(found).toBe(false);
    expect(files.length).toBeGreaterThan(2);
    for (const file of files)
      expect(existsSync(file.replace(/\/ran$/, ""))).toBe(false);
    expect(performance.now() - began).toBeLessThan(15_000);
  }, 30_000);
});

test("the files that a guard names in each project are known", () => {
  for (const [guard, files] of [
    [
      'python3 "$CLAUDE_PROJECT_DIR"/.claude/hooks/guard.py',
      ["/.claude/hooks/guard.py"],
    ],
    [
      'if true; then node "${CLAUDE_PROJECT_DIR}/my hooks/g.js"; fi',
      ["/my hooks/g.js"],
    ],
    ['cd "$CLAUDE_PROJECT_DIR" && ./guard.sh', []],
    ['"$CLAUDE_PROJECT_DIR"/hooks/*.sh', []],
    ["$CLAUDE_PROJECT_DIRS/guard.sh", []],
    ["guard --config=$CLAUDE_PROJECT_DIR/guard.json", []],
    ["/bin/guard.sh", []],
  ] as const)
    expect([guard, filesInProject(guard)]).toEqual([guard, files]);
});

describe("the folder you are in", () => {
  const inFull = (guard: string, folder = import.meta.dir) =>
    fromFolder(guard, folder).pipe(
      Effect.catchTag("PathUnclear", ({ word, file }) =>
        Effect.succeed({ word, file }),
      ),
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );

  test("holds a guard that is only a path", async () => {
    const here = `'${import.meta.path}'`;
    expect(await inFull("./Guard.test.ts")).toBe(here);
    expect(await inFull("../test/Guard.test.ts")).toBe(here);
    const named = await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const folder = `${home}/sam's værktøj`;
      yield* fs.makeDirectory(folder);
      yield* fs.writeFileString(`${folder}/guard.sh`, "exit 2");
      yield* fs.chmod(`${folder}/guard.sh`, 0o755);
      const guard = yield* fromFolder("../sam's værktøj/guard.sh", folder);
      return yield* ask(
        guard,
        {
          tool: "Bash",
          input: { command: "ls" },
          canLoosen: true,
          cwd: home,
          project: home,
          session: "session-1",
          file: "/sessions/a.jsonl",
          at: "2026-12-10T10:00:00Z",
          times: 1,
        },
        { home, timeout: Duration.seconds(20) },
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(named.verdict).toBe("stopped");
  });

  test("is refused inside a longer guard, which wouldn't find its file", async () => {
    for (const [guard, word] of [
      ["python3 Guard.test.ts", "Guard.test.ts"],
      ['python3 "./Guard.test.ts"', "./Guard.test.ts"],
      ["./Guard.test.ts --strict", "./Guard.test.ts"],
      ["./support", "./support"],
      ["cat | ../test/Guard.test.ts", "../test/Guard.test.ts"],
      ["dcg --rules=Guard.test.ts", "Guard.test.ts"],
      ["RULES=./support /bin/guard --in ./support", "./support"],
      ["if true; then sh Guard.test.ts; fi", "Guard.test.ts"],
      ["cd support && ./guard.sh", "support"],
    ] as const)
      expect([guard, await inFull(guard)]).toEqual([
        guard,
        { word, file: `${import.meta.dir}/${word.replace(/^.*\//, "")}` },
      ]);
  });

  test("leaves every other guard as it is", async () => {
    for (const guard of [
      "npx -y cc-safety-net hook --claude-code",
      "./nothing-here.sh",
      "Guard.test.ts",
      "my-guard support",
      "grep -qE '(support/sessions.ts|./Guard.test.ts)' && exit 2; exit 0",
      `python3 ${import.meta.path}`,
      '"$CLAUDE_PROJECT_DIR"/Guard.test.ts',
      'cd "$CLAUDE_PROJECT_DIR" && python3 Guard.test.ts',
      // As in the settings, where the shell splits a path at its spaces.
      import.meta.path,
    ])
      expect(await inFull(guard)).toBe(guard);
  });
});
