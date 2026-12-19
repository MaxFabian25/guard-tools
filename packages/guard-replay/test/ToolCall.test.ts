import { BunServices } from "@effect/platform-bun";
import { describe, expect, test } from "bun:test";
import { Effect, FileSystem } from "effect";
import type { Agent } from "../src/ToolCall.ts";
import { matches, readCalls } from "../src/ToolCall.ts";
import { claudeCall, codexCall } from "./support/sessions.ts";

const read = (
  files: ReadonlyArray<ReadonlyArray<string>>,
  options: { agent?: Agent; since?: string; matcher?: string } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = yield* fs.makeTempDirectoryScoped();
    const paths = files.map((_, at) => `${folder}/${at}.jsonl`);
    yield* Effect.forEach(
      files,
      (lines, at) => fs.writeFileString(paths[at] ?? "", lines.join("\n")),
      { concurrency: 1 },
    );
    const { calls, unread } = yield* readCalls({
      agent: options.agent ?? "claude",
      files: [...paths, `${folder}/deleted.jsonl`],
      since: options.since ?? "2026-12-01",
      isWanted: matches(options.matcher ?? "Bash"),
    });
    // A session can be deleted while the others are read.
    expect(unread).toBe(0);
    return calls.map(({ tool, input, canLoosen, cwd, project, at, times }) => ({
      canLoosen,
      fields: Object.keys(input),
      project,
      tool,
      what: input["command"] ?? input["file_path"],
      cwd,
      at,
      times,
    }));
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise);

const shop = "/Users/sam/shop";

describe("the calls in Claude Code's sessions", () => {
  test("come newest first, and the same command from the same folder is one call", async () => {
    const calls = await read([
      [
        claudeCall({ id: "a", at: "2026-12-10T10:00:00Z", command: "ls" }),
        claudeCall({ id: "b", at: "2026-12-12T10:00:00Z", command: "pwd" }),
      ],
      [
        claudeCall({
          id: "c",
          at: "2026-12-11T10:00:00Z",
          command: "ls",
          description: "Other words",
        }),
        claudeCall({
          id: "d",
          at: "2026-12-09T10:00:00Z",
          command: "ls",
          cwd: "/tmp",
        }),
      ],
    ]);
    expect(calls).toMatchObject([
      {
        tool: "Bash",
        what: "pwd",
        cwd: shop,
        project: shop,
        at: "2026-12-12T10:00:00Z",
        times: 1,
      },
      {
        tool: "Bash",
        what: "ls",
        cwd: shop,
        project: shop,
        at: "2026-12-11T10:00:00Z",
        times: 2,
      },
      {
        tool: "Bash",
        what: "ls",
        cwd: "/tmp",
        project: shop,
        at: "2026-12-09T10:00:00Z",
        times: 1,
      },
    ]);
  });

  test("know the folder in which their session began, whatever its first lines hold", async () => {
    const at = "2026-12-10T10:00:00Z";
    const calls = await read([
      [
        JSON.stringify({ type: "summary", summary: "Says no folder" }),
        JSON.stringify({ type: "user", cwd: shop }),
        claudeCall({ id: "a", at, command: "ls", cwd: `${shop}/api` }),
      ],
    ]);
    expect(calls.map(({ cwd, project }) => [cwd, project])).toEqual([
      [`${shop}/api`, shop],
    ]);
  });

  test("of a subagent belong to the project of its session, wherever it started", async () => {
    const at = "2026-12-10T10:00:00Z";
    const lines = (id: string, command: string) =>
      [
        JSON.stringify({ type: "user", cwd: `${shop}/api` }),
        claudeCall({ id, at, command, cwd: `${shop}/api/src` }),
      ].join("\n");
    const projects = await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();
      const files: ReadonlyArray<readonly [string, string]> = [
        ["one/subagents/agent-a.jsonl", lines("a", "ls")],
        // Its session is deleted, so the folder where it started is the best guess.
        ["two/subagents/agent-b.jsonl", lines("b", "pwd")],
        ["one/subagents/workflows/wf_1/agent-c.jsonl", lines("c", "date")],
      ];
      for (const [name, text] of files) {
        yield* fs.makeDirectory(
          `${folder}/${name.slice(0, name.lastIndexOf("/"))}`,
          { recursive: true },
        );
        yield* fs.writeFileString(`${folder}/${name}`, text);
      }
      yield* fs.writeFileString(
        `${folder}/one.jsonl`,
        JSON.stringify({ type: "user", cwd: shop }),
      );
      const { calls, unread } = yield* readCalls({
        agent: "claude",
        files: files.map(([name]) => `${folder}/${name}`),
        since: "2026-12-01",
        isWanted: matches("Bash"),
      });
      expect(unread).toBe(0);
      return calls.map(({ input, project }) => [input["command"], project]);
    }).pipe(
      Effect.scoped,
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(projects).toEqual([
      ["ls", shop],
      ["pwd", `${shop}/api`],
      ["date", shop],
    ]);
  });

  test("are two when the same command came from sessions of two projects", async () => {
    const at = "2026-12-10T10:00:00Z";
    const calls = await read([
      [claudeCall({ id: "a", at, command: "ls" })],
      [
        JSON.stringify({ type: "user", cwd: "/Users/sam" }),
        claudeCall({ id: "b", at, command: "ls" }),
      ],
    ]);
    expect(calls.map(({ cwd, project }) => [cwd, project])).toEqual([
      [shop, shop],
      [shop, "/Users/sam"],
    ]);
  });

  test("hold the Monitor tool's commands as Bash calls, unless the matcher names Monitor", async () => {
    const lines = [
      claudeCall({
        id: "m",
        at: "2026-12-10T10:00:00Z",
        tool: "Monitor",
        input: { command: "tail -f log", timeout_ms: 5 },
      }),
      claudeCall({
        id: "w",
        at: "2026-12-11T10:00:00Z",
        tool: "Monitor",
        input: { url: "wss://example.com" },
      }),
    ];
    const tools = async (matcher: string) =>
      (await read([lines], { matcher })).map(({ tool, what }) => [tool, what]);
    expect(await tools("Bash")).toEqual([["Bash", "tail -f log"]]);
    expect((await read([lines]))[0]?.fields).toEqual(["command"]);
    expect(await tools("^Bash$")).toEqual([["Bash", "tail -f log"]]);
    expect(await tools("Bash|Monitor")).toEqual([
      ["Monitor", undefined],
      ["Monitor", "tail -f log"],
    ]);
    expect(await tools("Write")).toEqual([]);
  });

  test("say whether a guard may loosen them, so that a Monitor command isn't taken for the same Bash call", async () => {
    const at = "2026-12-10T10:00:00Z";
    const lines = [
      claudeCall({ id: "b", at, command: "tail -f log" }),
      claudeCall({
        id: "m",
        at,
        tool: "Monitor",
        input: { command: "tail -f log" },
      }),
    ];
    const loosen = async (matcher: string) =>
      (await read([lines], { matcher })).map(({ canLoosen, times }) => [
        canLoosen,
        times,
      ]);
    expect(await loosen("Bash")).toEqual([
      [true, 1],
      [false, 1],
    ]);
    expect(await loosen("Bash|Monitor")).toEqual([
      [true, 1],
      [true, 1],
    ]);
  });

  test("keep to the folder of their own session", async () => {
    const at = "2026-12-10T10:00:00Z";
    const calls = await read([
      [claudeCall({ id: "a", at, command: "ls", cwd: "/first" })],
      [claudeCall({ id: "b", at, command: "ls", cwd: "/second" })],
    ]);
    expect(calls.map(({ project }) => project)).toEqual(["/first", "/second"]);
  });

  test("count once when a resumed session or a saved request repeats them", async () => {
    const call = { id: "a", at: "2026-12-10T10:00:00Z", command: "ls" };
    const calls = await read([
      [
        claudeCall(call),
        claudeCall({ ...call, id: "z", type: "api-request-blob" }),
      ],
      [claudeCall(call)],
    ]);
    expect(calls.map(({ times }) => times)).toEqual([1]);
  });

  test("leave out older ones, other tools, broken lines and what only looks like a call", async () => {
    const calls = await read([
      [
        claudeCall({ id: "old", at: "2026-11-30T23:59:59Z", command: "old" }),
        claudeCall({
          id: "w",
          at: "2026-12-10T10:00:00Z",
          tool: "Write",
          input: { file_path: "/a" },
        }),
        JSON.stringify({
          type: "user",
          message: { content: 'says "tool_use"' },
        }),
        claudeCall({ id: "a", at: "2026-12-10T10:00:00Z", command: "kept" }),
        claudeCall({
          id: "b",
          at: "2026-12-10T10:00:00Z",
          command: "cut off",
        }).slice(0, -20),
      ],
    ]);
    expect(calls.map(({ what }) => what)).toEqual(["kept"]);
  });

  test("include the tools that the matcher names", async () => {
    const lines = ["Bash", "Write", "NotebookEdit", "Edit"].map((tool, at) =>
      claudeCall({
        id: tool,
        at: `2026-12-1${at}T10:00:00Z`,
        tool,
        input: { file_path: "/a" },
      }),
    );
    const tools = async (matcher: string) =>
      (await read([lines], { matcher })).map(({ tool }) => tool);
    expect(await tools("Write|Edit")).toEqual(["Edit", "Write"]);
    expect(await tools("Write, Edit")).toEqual(["Edit", "Write"]);
    expect(await tools("Edit$")).toEqual(["Edit", "NotebookEdit"]);
    expect(await tools("*")).toEqual(["Edit", "NotebookEdit", "Write", "Bash"]);
  });
});

test("Codex's commands are Bash calls, without the shell that starts them", async () => {
  const at = "2026-12-10T10:00:00Z";
  const calls = await read(
    [
      [
        JSON.stringify({
          timestamp: at,
          type: "session_meta",
          payload: { cwd: shop },
        }),
        codexCall({
          id: "a",
          at,
          command: ["/bin/bash", "-lc", "git status"],
          cwd: `${shop}/api`,
        }),
        codexCall({ id: "b", at, command: ["/bin/zsh", "-c", "ls"] }),
        codexCall({ id: "c", at, command: ["echo", "it's"] }),
        codexCall({ id: "d", at, command: ["git", "-c", "a=b"] }),
      ],
    ],
    { agent: "codex" },
  );
  expect(calls.map(({ tool, what }) => [tool, what])).toEqual([
    ["Bash", "git status"],
    ["Bash", "ls"],
    ["Bash", `'echo' 'it'\\''s'`],
    ["Bash", "'git' '-c' 'a=b'"],
  ]);
  expect(calls.map(({ cwd }) => cwd)).toEqual([
    `${shop}/api`,
    shop,
    shop,
    shop,
  ]);
  expect(calls.map(({ project }) => project)).toEqual([shop, shop, shop, shop]);
});

test("a call belongs to its own folder when its session doesn't say where it began", async () => {
  const at = "2026-12-10T10:00:00Z";
  const command = ["/bin/bash", "-lc", "ls"];
  const calls = await read([[codexCall({ id: "a", at, command })]], {
    agent: "codex",
  });
  expect(calls.map(({ project }) => project)).toEqual([shop]);
});
