import {
  Config,
  Console,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
} from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { homedir } from "node:os";
import about from "../package.json" with { type: "json" };
import {
  ask,
  filesInProject,
  fromFolder,
  isFolder,
  outputOpen,
  runsCalls,
} from "./Guard.ts";
import type { Row } from "./Report.ts";
import {
  details,
  headline,
  plural,
  report,
  strayStop,
  unreadFiles,
} from "./Report.ts";
import { agents, matches, readCalls } from "./ToolCall.ts";
import type { ToolCall } from "./ToolCall.ts";

class NothingToReplay extends Schema.TaggedError<
  NothingToReplay,
  { readonly brand: unique symbol }
>()("NothingToReplay", {
  message: Schema.String,
}) {}
class GuardUnsafe extends Schema.TaggedError<
  GuardUnsafe,
  { readonly brand: unique symbol }
>()("GuardUnsafe", {
  message: Schema.String,
}) {}
class GuardBroken extends Schema.TaggedError<
  GuardBroken,
  { readonly brand: unique symbol }
>()("GuardBroken", {
  message: Schema.String,
}) {}

/** The folders in which the two agents keep their sessions, unless their own variables say otherwise. */
const homes = {
  claude: {
    variable: "CLAUDE_CONFIG_DIR",
    folder: ".claude",
    sessions: "projects",
  },
  codex: { variable: "CODEX_HOME", folder: ".codex", sessions: "sessions" },
} as const;

/** A guard that fails on this many calls in a row from the start is broken or misspelled. */
const ATTEMPTS = 5;

/** The commands that are part of Bash, and so aren't files. */
const BUILTINS = [
  ".",
  "alias",
  "bg",
  "bind",
  "builtin",
  "cd",
  "command",
  "declare",
  "dirs",
  "disown",
  "echo",
  "enable",
  "eval",
  "exec",
  "exit",
  "export",
  "fg",
  "hash",
  "history",
  "jobs",
  "kill",
  "let",
  "local",
  "popd",
  "printf",
  "pushd",
  "pwd",
  "read",
  "set",
  "shopt",
  "source",
  "test",
  "trap",
  "type",
  "ulimit",
  "umask",
  "unalias",
  "unset",
  "wait",
] as const;

/** The names of the programs on this machine. */
const installed = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const folders = (yield* Config.String("PATH").pipe(
    Config.withDefault(""),
  )).split(":");
  const names = yield* Effect.forEach(
    folders,
    (folder) => Effect.orElseSucceed(fs.readDirectory(folder), () => []),
    { concurrency: 8 },
  );
  return new Set<string>([...BUILTINS, ...names.flat()]);
});

const atLeastOne = (value: number) => value >= 1;

/** Session files below a folder that changed since a moment, or the file itself. */
const sessionFiles = Effect.fnUntraced(function* (
  from: string,
  since: DateTime.Utc,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const info = yield* fs.stat(from);
  if (info.type !== "Directory") return [from];
  const names = (yield* fs.readDirectory(from, { recursive: true })).filter(
    (name) => name.endsWith(".jsonl"),
  );
  return yield* Effect.filter(
    names.map((name) => path.join(from, name)),
    (file) =>
      fs.stat(file).pipe(
        Effect.map(
          ({ type, mtime }) =>
            type === "File" &&
            Option.match(mtime, {
              onNone: () => true,
              onSome: (at) => at.getTime() >= DateTime.toEpochMillis(since),
            }),
        ),
        Effect.orElseSucceed(() => false),
      ),
    { concurrency: 16 },
  );
});

/** The calls from projects that hold each of these files. Claude Code starts a project's own hook in no other one. */
const fromProjectsWith = Effect.fnUntraced(function* (
  names: ReadonlyArray<string>,
  calls: ReadonlyArray<ToolCall>,
) {
  const fs = yield* FileSystem.FileSystem;
  const missing = yield* Effect.filter(
    new Set(calls.map(({ project }) => project)),
    (project) =>
      Effect.forEach(
        names,
        (name) =>
          Effect.orElseSucceed(fs.exists(`${project}${name}`), () => false),
        { concurrency: 1 },
      ).pipe(Effect.map((found) => found.includes(false))),
    { concurrency: 16 },
  );
  const without = new Set(missing);
  return calls.filter(({ project }) => !without.has(project));
});

const command = Command.make(
  "guard-replay",
  {
    guards: Argument.String("guard").pipe(
      Argument.withDescription(
        "The guard's command in quotes, as it stands in your hook settings. Give several to compare them",
      ),
      Argument.atLeast(1),
    ),
    agent: Flag.Literals("agent", agents).pipe(
      Flag.withDescription("Whose sessions to read. The default is claude"),
      Flag.withDefault("claude"),
    ),
    from: Flag.Path("from", { mustExist: true }).pipe(
      Flag.withDescription(
        "A session file, or a folder that holds them. Claude Code keeps those of /Users/sam/shop in ~/.claude/projects/-Users-sam-shop",
      ),
      Flag.optional,
    ),
    days: Flag.Int("days").pipe(
      Flag.withDescription("How many days to go back. The default is 30"),
      Flag.filter(
        (days) => days >= 1 && days <= 36_500,
        () => "give a number from 1 to 36500",
      ),
      Flag.withDefault(30),
    ),
    limit: Flag.Int("limit").pipe(
      Flag.withDescription(
        "How many different calls to ask about at most, the newest first. The default is 1000",
      ),
      Flag.filter(atLeastOne, () => "give a number from 1"),
      Flag.withDefault(1000),
    ),
    matcher: Flag.String("matcher").pipe(
      Flag.withDescription(
        "Which tools the guard covers, as in your hook settings. The default is Bash",
      ),
      Flag.mapTryCatch(
        (text) => ({ text, isWanted: matches(text) }),
        () => "the matcher is no valid regular expression",
      ),
      Flag.withDefault({ text: "Bash", isWanted: matches("Bash") }),
    ),
    timeout: Flag.Int("timeout").pipe(
      Flag.withDescription(
        "Seconds to wait for each answer. The default is 60",
      ),
      Flag.filter(atLeastOne, () => "give a number from 1"),
      Flag.withDefault(60),
    ),
    jobs: Flag.Int("jobs").pipe(
      Flag.withDescription(
        "How many calls to ask about at once. The default is 4",
      ),
      Flag.filter(atLeastOne, () => "give a number from 1"),
      Flag.withDefault(4),
    ),
    show: Flag.Boolean("show").pipe(
      Flag.withDescription(
        "Also print the calls that the guard held back or failed on. With several guards, print those that they judged differently",
      ),
      Flag.withDefault(false),
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription(
        "Print every call and its answers as one line of JSON, and the number of calls on stderr",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({
    guards,
    agent,
    from,
    days,
    limit,
    matcher: { text: matcher, isWanted },
    timeout,
    jobs,
    show,
    json,
  }) {
    const path = yield* Path.Path;
    const home = yield* Effect.sync(() => homedir());
    const commands = yield* Effect.forEach(
      guards,
      (guard) =>
        fromFolder(guard, path.resolve(".")).pipe(
          Effect.catchTag(
            "PathUnclear",
            ({ word, file }) =>
              new GuardUnsafe({
                message: `${word} is in the folder you're in, but a guard starts in the folder of each call.\nIf the guard means this file, write it in full: ${/[^\w./-]/.test(file) ? `"${file}"` : file}\nIf it means something else, start guard-replay in another folder.`,
              }),
          ),
        ),
      { concurrency: 1 },
    );
    const plugin = yield* Config.option(Config.String("CLAUDE_PLUGIN_ROOT"));
    if (
      Option.isNone(plugin) &&
      guards.some((guard) => guard.includes("CLAUDE_PLUGIN_ROOT"))
    )
      return yield* new GuardUnsafe({
        message:
          "This guard is part of a plugin, and Claude Code tells it where that is. Set CLAUDE_PLUGIN_ROOT to the plugin's own folder and try again. Claude Code keeps most plugins in ~/.claude/plugins/cache/<marketplace>/<plugin>/<version>.",
      });
    const { variable, folder, sessions } = homes[agent];
    const base = yield* Config.String(variable).pipe(
      Config.withDefault(path.join(home, folder)),
    );
    const start = Option.getOrElse(from, () => path.join(base, sessions));
    const since = DateTime.subtract(yield* DateTime.now, { days });

    const files = yield* sessionFiles(start, since).pipe(
      Effect.catchTag(
        "PlatformError",
        () =>
          new NothingToReplay({
            message: `There are no sessions in ${start}.`,
          }),
      ),
    );
    const { calls: recorded, unread } = yield* readCalls({
      agent,
      files,
      since: DateTime.formatIso(since),
      isWanted,
    });
    const projectFiles = guards.flatMap(filesInProject);
    const calls = yield* fromProjectsWith(projectFiles, recorded);
    const [newest] = calls;
    if (newest === undefined)
      return yield* new NothingToReplay({
        message:
          recorded.length > 0
            ? `None of the recorded calls comes from a project that holds ${projectFiles.map((name) => name.slice(1)).join(" and ")}.`
            : `No call that matches ${matcher} is in ${start} from the last ${days} days.${unread > 0 ? ` ${unreadFiles(unread)}` : ""}`,
      });
    const chosen = calls.slice(0, limit);
    const folders = new Set(
      yield* Effect.filter(
        new Set(chosen.flatMap(({ cwd, project }) => [cwd, project])),
        (name) => isFolder(name),
        { concurrency: 16 },
      ),
    );
    const goneFrom = ({ cwd, project }: ToolCall) =>
      [...new Set([cwd, project])].filter((name) => !folders.has(name));
    // Where a folder is gone, a sound guard can fail, and one that runs what it reads can give up before it does. So each
    // guard is tried out where both folders are there.
    const tried = chosen
      .filter((call) => goneFrom(call).length === 0)
      .slice(0, ATTEMPTS);
    const [still = home] = folders;
    const like = tried[0] ?? { ...newest, cwd: still, project: still };
    const options = { home, timeout: Duration.seconds(timeout) };
    const hint =
      guards.length === 1
        ? []
        : [
            "If these words are one guard, put all of them in one pair of quotes.",
          ];

    yield* Effect.forkScoped(
      Effect.delay(
        Console.error(`Still at work on ${plural(chosen.length, "call")}.`),
        "10 seconds",
      ),
    );
    for (const [at, guard] of commands.entries())
      if (yield* runsCalls(guard, like, options))
        return yield* new GuardUnsafe({
          message: [
            `This guard runs the commands that it reads, so the replay stopped before your recorded calls: ${guards[at]}`,
            ...hint,
          ].join("\n"),
        });

    const about = (call: (typeof chosen)[number]) =>
      Effect.map(
        Effect.forEach(commands, (guard) => ask(guard, call, options), {
          concurrency: 1,
        }),
        (answers): Row => ({
          call,
          gone: goneFrom(call),
          answers,
        }),
      );
    const first = yield* Effect.forEach(tried, about, { concurrency: jobs });
    for (const [at, guard] of guards.entries()) {
      const failures = first
        .map(({ answers }) => answers[at])
        .filter(
          (answer) =>
            answer !== undefined &&
            answer.problem !== "" &&
            // Such a guard has read the call and answered, so the report can say what it does.
            answer.problem !== outputOpen,
        );
      if (first.length > 0 && failures.length === first.length)
        return yield* new GuardBroken({
          message: [
            `This guard failed on ${first.length === 1 ? "the first call" : `each of the first ${first.length} calls`}, so the replay stopped: ${guard}`,
            [failures[0]?.problem, ...(show ? [failures[0]?.reason] : [])]
              .filter((part) => part !== undefined && part !== "")
              .join(": "),
            ...(failures.every((answer) => answer?.verdict === "stopped")
              ? [strayStop(agent)]
              : []),
            ...hint,
            ...(show
              ? []
              : [
                  "Add --show to see what it wrote, which can hold parts of your commands.",
                ]),
          ].join("\n"),
        });
    }
    const others = yield* Effect.forEach(
      chosen.filter((call) => !tried.includes(call)),
      about,
      { concurrency: jobs },
    );
    const rowOf = new Map([...first, ...others].map((row) => [row.call, row]));
    const rows = chosen.flatMap((call) => rowOf.get(call) ?? []);

    const replayed = headline(chosen, {
      found: calls.length,
      elsewhere: recorded.length - calls.length,
      unread,
      days,
    });
    if (json) {
      yield* Console.error(replayed.join("\n"));
      return yield* Effect.forEach(
        rows,
        (row) => Console.log(JSON.stringify(row)),
        { concurrency: 1, discard: true },
      );
    }
    const names = yield* installed;
    yield* Console.log(
      [
        ...replayed,
        "",
        ...report(guards, rows, {
          agent,
          show,
          isInstalled: (name) => names.has(name),
        }),
        ...(show ? details(guards, rows) : []),
      ].join("\n"),
    );
  }, Effect.scoped),
).pipe(
  Command.withDescription(
    "Shows what a guard would have stopped in your past agent sessions. It hands each recorded call to the guard as text and doesn't run it.",
  ),
  Command.withExamples([
    {
      command: "guard-replay 'npx -y cc-safety-net hook --claude-code'",
      description: "Try one guard on the last 30 days",
    },
    {
      command: "guard-replay ./guard-old.sh ./guard-new.sh --show",
      description: "See which answers a change to your guard changes",
    },
  ]),
);

export const program = Command.run(command, { version: about.version }).pipe(
  Effect.catchTags({
    NothingToReplay: ({ message }) =>
      Effect.andThen(
        Console.error(message),
        Effect.sync(() => {
          process.exitCode = 2;
        }),
      ),
    GuardUnsafe: ({ message }) =>
      Effect.andThen(
        Console.error(message),
        Effect.sync(() => {
          process.exitCode = 2;
        }),
      ),
    GuardBroken: ({ message }) =>
      Effect.andThen(
        Console.error(message),
        Effect.sync(() => {
          process.exitCode = 2;
        }),
      ),
  }),
);
