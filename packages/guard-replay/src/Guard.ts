/** Asks a guard about a call the way Claude Code does, and reads the answer by Claude Code's rules. */
import {
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Match,
  Option,
  Path,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { listCommands } from "list-bash-commands";
import { decode } from "./decode.ts";
import { quoted, sessionOf } from "./ToolCall.ts";
import type { ToolCall } from "./ToolCall.ts";

/** What becomes of the call, from the strictest to the loosest. */
export const verdicts = [
  "stopped",
  "asked",
  "changed",
  "ended",
  "warned",
  "allowed",
  "approved",
  "failed",
] as const;
export type Verdict = (typeof verdicts)[number];

export interface Answer {
  readonly verdict: Verdict;
  /** What the guard itself said. It can repeat parts of the call. */
  readonly reason: string;
  /** What went wrong in the guard, in this tool's words. It is empty when nothing did. */
  readonly problem: string;
}

const answer = (verdict: Verdict, reason = "", problem = ""): Answer => ({
  verdict,
  reason,
  problem,
});

const Output = Schema.Struct({
  continue: Schema.optionalKey(Schema.Boolean),
  stopReason: Schema.optionalKey(Schema.String),
  suppressOutput: Schema.optionalKey(Schema.Boolean),
  systemMessage: Schema.optionalKey(Schema.String),
  // The old fields, which Claude Code still reads.
  decision: Schema.optionalKey(Schema.Literals(["approve", "block"])),
  reason: Schema.optionalKey(Schema.String),
  hookSpecificOutput: Schema.optionalKey(
    Schema.Struct({
      // Claude Code refuses an answer that names another event or none.
      hookEventName: Schema.Literal("PreToolUse"),
      permissionDecision: Schema.optionalKey(
        Schema.Literals(["allow", "deny", "ask", "defer"]),
      ),
      permissionDecisionReason: Schema.optionalKey(Schema.String),
      updatedInput: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.Unknown),
      ),
      additionalContext: Schema.optionalKey(Schema.String),
    }),
  ),
});

export interface Finished {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /** Whether a program that the guard left running still held its output open. */
  readonly isOpen: boolean;
}

export const fileMissing = "a file seems to be missing";
export const outputOpen =
  "it left a program running that holds its output open, so Claude Code refuses the answer";

const readOutput = decode(Schema.fromJsonString(Output));
const isJson = (text: string) =>
  Option.isSome(decode(Schema.fromJsonString(Schema.Json))(text));

/** Whether a text of several lines is a log in JSON, which Claude Code reads as plain text. */
const isLog = (text: string) => {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return (
    lines.length > 1 &&
    lines.every(isJson) &&
    lines.every((line) =>
      Option.match(readOutput(line), {
        onNone: () => true,
        onSome: (output) => Object.keys(output).length === 0,
      }),
    )
  );
};

/**
 * The last thing that Python, Perl and some shells say when their script is missing. They then end with exit code 2. A
 * guard that says more after such an error did look at the call.
 */
const NO_SCRIPT = /no such file.*$/i;

/**
 * Follows https://code.claude.com/docs/en/hooks#exit-code-output. Exit code 2 stops the call. Otherwise valid JSON
 * decides, whatever the exit code. Plain text means nothing with exit code 0, and an error with any other.
 *
 * While the output is still open, Claude Code stops a call whose answer would allow it, put it off, change it or add
 * context. It also stops one whose answer starts like JSON and can't be read. Other answers count as usual.
 */
export const readAnswer = (
  { code, stdout, stderr, isOpen }: Finished,
  canLoosen: boolean,
): Answer => {
  const text = stdout.trim();
  const looksLikeJson =
    text.startsWith("{") && text.endsWith("}") && !isLog(text);
  const output = looksLikeJson ? readOutput(text) : Option.none();
  const said = Option.getOrUndefined(output);
  const nested = said?.hookSpecificOutput;
  const decision = nested?.permissionDecision;
  const why = nested?.permissionDecisionReason ?? said?.reason;
  const isStopped =
    decision === "deny" ||
    (decision === undefined && said?.decision === "block");

  if (code === 2)
    return answer(
      "stopped",
      (isStopped ? why : undefined) ?? stderr.trim(),
      text === "" && NO_SCRIPT.test(stderr.trim()) ? fileMissing : "",
    );
  if (said === undefined) {
    if (isOpen && text.startsWith("{"))
      return answer("stopped", stderr.trim(), outputOpen);
    if (looksLikeJson)
      return answer(
        "failed",
        stderr.trim(),
        "printed JSON that Claude Code can't read",
      );
    return code === 0
      ? answer("allowed")
      : answer("failed", stderr.trim(), `exit code ${code}`);
  }
  if (isStopped) return answer("stopped", why);
  if (
    isOpen &&
    (decision === "allow" ||
      decision === "defer" ||
      said.decision === "approve" ||
      nested?.updatedInput !== undefined ||
      nested?.additionalContext !== undefined)
  )
    return answer("stopped", why, outputOpen);
  if (said.continue === false) return answer("ended", said.stopReason);
  if (decision === "ask") return answer("asked", why);
  // Only a session without a terminal can put a call off. Any other goes on as if the guard had said nothing.
  if (decision === "defer") return answer("allowed", why);
  if (canLoosen && nested?.updatedInput !== undefined)
    return answer("changed", why);
  const note = said.systemMessage ?? nested?.additionalContext;
  if (canLoosen && (decision === "allow" || said.decision === "approve"))
    return answer("approved", why ?? note);
  return note === undefined ? answer("allowed", why) : answer("warned", note);
};

const ASSIGNMENT = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/;
/** The words of Bash that can stand before a program in the same command. */
const KEYWORD = /^(?:!|if|then|elif|else|while|until|do|time|coproc)$/;
const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The commands that a Bash text starts, without the keywords and assignments before each program. */
const commandsIn = (
  text: string,
): ReadonlyArray<readonly [string, ...ReadonlyArray<string>]> => {
  const commands = Match.valueTags(listCommands(text), {
    Complete: (list) => list.commands,
    Incomplete: (list) => list.commandsFound,
  });
  return commands.flatMap(({ arguments: words }) => {
    const start = words.findIndex(
      (word, at) =>
        !KEYWORD.test(word) &&
        !ASSIGNMENT.test(word) &&
        !(word === "-p" && words[at - 1] === "time"),
    );
    const [program, ...rest] = start === -1 ? [] : words.slice(start);
    return program === undefined ? [] : [[program, ...rest] as const];
  });
};

/** The names of the programs that a Bash text starts, without their folders. */
export const programsIn = (text: string): ReadonlyArray<string> =>
  commandsIn(text).map(([program]) => fileName(program));

export class PathUnclear extends Schema.TaggedError<
  PathUnclear,
  { readonly brand: unique symbol }
>()("PathUnclear", {
  word: Schema.String,
  file: Schema.String,
}) {}

const IN_PROJECT =
  /^\$(?:CLAUDE_PROJECT_DIR|\{CLAUDE_PROJECT_DIR\})(\/[^$*?[]+)$/;

/** The files that a guard names in the project of each call. */
export const filesInProject = (guard: string): ReadonlyArray<string> =>
  commandsIn(guard)
    .flat()
    .flatMap((word) => IN_PROJECT.exec(word)?.slice(1) ?? []);

/**
 * The guard as it can start in any folder. A guard that is nothing but a relative path to a file means the file in this
 * folder. Any other stays as it is, and is refused when it names something in this folder, because the guard wouldn't
 * find it.
 */
export const fromFolder = Effect.fn("fromFolder")(function* (
  guard: string,
  folder: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const typeOf = (name: string) =>
    fs.stat(path.resolve(folder, name)).pipe(
      Effect.map(({ type }) => type),
      Effect.option,
    );
  if (
    guard.includes("/") &&
    !path.isAbsolute(guard) &&
    Option.contains(yield* typeOf(guard), "File")
  )
    return quoted(path.resolve(folder, guard));
  for (const [program, ...rest] of commandsIn(guard)) {
    const names = [
      // The shell looks for a program without a slash in other folders.
      ...(program.includes("/") ? [program] : []),
      ...rest.flatMap((word) => [word, word.slice(word.indexOf("=") + 1)]),
    ];
    for (const name of names) {
      if (name === "" || path.isAbsolute(name)) continue;
      const type = Option.getOrUndefined(yield* typeOf(name));
      if (
        type === "File" ||
        (type !== undefined && (name.includes("/") || program === "cd"))
      )
        return yield* new PathUnclear({
          word: name,
          file: path.resolve(folder, name),
        });
    }
    // The rest of the guard starts in the folder that it goes to.
    if (program === "cd") break;
  }
  return guard;
});

/** Whether a folder is still there. */
export const isFolder = Effect.fn("isFolder")(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.stat(name).pipe(
    Effect.map(({ type }) => type === "Directory"),
    Effect.orElseSucceed(() => false),
  );
});

/**
 * Asks one guard about one call. The guard starts in the call's folder, then in the one where the session began, and
 * last in the home folder, whichever is still there.
 */
export const ask = Effect.fn("ask")(function* (
  guard: string,
  call: ToolCall,
  options: { readonly home: string; readonly timeout: Duration.Duration },
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // Claude Code goes through the same folders when the call's own is gone.
  const [folder = options.home] = yield* Effect.filter(
    [call.cwd, call.project],
    (name) => isFolder(name),
    { concurrency: 1 },
  );
  const event = JSON.stringify({
    session_id: call.session,
    transcript_path: sessionOf(call.file),
    cwd: call.cwd,
    permission_mode: "default",
    hook_event_name: "PreToolUse",
    tool_name: call.tool,
    tool_input: call.input,
    tool_use_id: "toolu_replay",
  });
  const run = Effect.gen(function* () {
    const handle = yield* spawner.spawn(
      ChildProcess.make(guard, {
        shell: "/bin/sh",
        cwd: folder,
        env: { CLAUDE_PROJECT_DIR: call.project },
        extendEnv: true,
        stdin: Stream.encodeText(Stream.make(event)),
        forceKillAfter: "1 second",
      }),
    );
    const collect = Effect.fnUntraced(function* (stream: typeof handle.stdout) {
      const parts: Array<string> = [];
      const reading = yield* stream.pipe(
        Stream.decodeText(),
        Stream.runForEach((part) =>
          Effect.sync(() => {
            parts.push(part);
          }),
        ),
        Effect.forkScoped,
      );
      return { reading, text: () => parts.join("") };
    });
    const stdout = yield* collect(handle.stdout);
    const stderr = yield* collect(handle.stderr);
    const code = yield* handle.exitCode;
    // A program that the guard left running can keep the output open. Claude Code then waits for about half a second.
    // This wait is longer, because a busy machine may need more time for the rest of a long answer.
    const rest = yield* Fiber.joinAll([stdout.reading, stderr.reading]).pipe(
      Effect.timeoutOption("1 second"),
    );
    return readAnswer(
      {
        code,
        stdout: stdout.text(),
        stderr: stderr.text(),
        isOpen: Option.isNone(rest),
      },
      call.canLoosen,
    );
  });
  return yield* run.pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: options.timeout,
      orElse: () =>
        Effect.succeed(
          answer(
            "failed",
            "",
            `no answer within ${Duration.format(options.timeout)}`,
          ),
        ),
    }),
    Effect.catchTag("PlatformError", (error) =>
      Effect.succeed(answer("failed", "", error.message)),
    ),
  );
});

/**
 * Whether a guard runs what it reads. A shell without a script does, and so does `npx` without its package. The guard
 * gets three invented commands that leave a file behind when a shell, Ruby or PHP runs any part of them. The C shell
 * gives up at the first `$(`, so it needs the second one. The third one runs in a guard that puts a command into a
 * shell text of its own, with quotes around it or without.
 *
 * The guard gets them one after another, because this can be its first start on the machine. Several copies of `npx`
 * from npm 10 that install the same package at once can leave it broken.
 */
export const runsCalls = Effect.fn("runsCalls")(function* (
  guard: string,
  like: ToolCall,
  options: { readonly home: string; readonly timeout: Duration.Duration },
) {
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "guard-replay-" });
  const file = `${folder}/ran`;
  // Without quotes, because the third command stands between some.
  const touch = `touch ${file.replace(/[^\w./-]/gu, "\\$&")}`;
  yield* Effect.forEach(
    [
      `true $(${touch}) # #{\`${touch}\`} <?php touch('${file}') ?>`,
      `true \`${touch}\``,
      `true; ${touch}; '; ${touch}; '`,
    ],
    (command) =>
      ask(guard, { ...like, tool: "Bash", input: { command } }, options),
    { concurrency: 1, discard: true },
  );
  return yield* fs.exists(file);
}, Effect.scoped);
