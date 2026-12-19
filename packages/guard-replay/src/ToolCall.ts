/** The tool calls that agents made, read from the session files that Claude Code and Codex keep. */
import {
  Array as Arr,
  Effect,
  FileSystem,
  HashSet,
  Option,
  Order,
  Schema,
  Stream,
} from "effect";
import { decode } from "./decode.ts";

/** One call as an agent made it, with everything a guard gets to see of it. */
export interface ToolCall {
  readonly tool: string;
  readonly input: typeof Input.Type;
  /**
   * Whether the guard may wave the call through or change it. Claude Code ignores both for a command of the Monitor tool
   * that a matcher for Bash caught.
   */
  readonly canLoosen: boolean;
  /** The folder the agent was in. */
  readonly cwd: string;
  /** The folder in which the session began. */
  readonly project: string;
  readonly session: string;
  readonly file: string;
  /** When it was last made. */
  readonly at: string;
  /** How often the same call was made from the same folder in the same project. */
  readonly times: number;
}

const Input = Schema.Record(Schema.String, Schema.Json);

const ClaudeLine = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("assistant"),
    timestamp: Schema.String,
    cwd: Schema.String,
    sessionId: Schema.String,
    message: Schema.Struct({ content: Schema.Array(Schema.Unknown) }),
  }),
);
const ToolUse = Schema.Struct({
  type: Schema.Literal("tool_use"),
  id: Schema.String,
  name: Schema.String,
  input: Input,
});
const CodexLine = Schema.fromJsonString(
  Schema.Struct({
    timestamp: Schema.String,
    payload: Schema.Struct({
      item: Schema.Struct({
        type: Schema.Literal("CommandExecution"),
        id: Schema.String,
        command: Schema.Array(Schema.String),
        cwd: Schema.String,
      }),
    }),
  }),
);

interface Found extends Omit<
  ToolCall,
  "canLoosen" | "file" | "project" | "times"
> {
  /** The same in every copy of a session, so that a resumed or forked one counts once. */
  readonly id: string;
}

/** The first line that names a folder says where the session began. */
const ClaudeStart = Schema.fromJsonString(
  Schema.Struct({ cwd: Schema.String }),
);
const CodexStart = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("session_meta"),
    payload: Schema.Struct({ cwd: Schema.String }),
  }),
);
const startOf = {
  claude: (line: string) =>
    Option.map(decode(ClaudeStart)(line), ({ cwd }) => cwd),
  codex: (line: string) =>
    Option.map(decode(CodexStart)(line), ({ payload }) => payload.cwd),
} as const;

/**
 * The file of the session that a subagent works for, or the file itself. A subagent has a file of its own and starts
 * where its session is at that moment, but its project is the session's. The subagents of a workflow lie deeper, in a
 * folder for each run.
 */
export const sessionOf = (file: string) =>
  file.replace(/\/subagents\/(?:workflows\/[^/]+\/)?[^/]+$/, ".jsonl");

/** The folder in which the session in this file began, if the file is there and names one. */
const startIn = Effect.fnUntraced(function* (agent: Agent, file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.stream(file).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map(startOf[agent]),
    Stream.filter(Option.isSome),
    Stream.runHead,
    Effect.map(Option.flatten),
    Effect.orElseSucceed(() => Option.none<string>()),
    Effect.map(Option.getOrUndefined),
  );
});

/** An argument as a shell reads it whole. */
export const quoted = (argument: string) =>
  `'${argument.replaceAll("'", `'\\''`)}'`;

const inClaudeLine = (line: string): ReadonlyArray<Found> => {
  // Most lines are long and hold no call, so a search comes before the parser.
  if (!line.includes('"tool_use"')) return [];
  return Option.match(decode(ClaudeLine)(line), {
    onNone: () => [],
    onSome: ({ timestamp, cwd, sessionId, message }) =>
      Arr.getSomes(message.content.map((part) => decode(ToolUse)(part))).map(
        ({ id, name, input }) => ({
          id,
          tool: name,
          input,
          cwd,
          session: sessionId,
          at: timestamp,
        }),
      ),
  });
};

const inCodexLine = (line: string): ReadonlyArray<Found> => {
  if (!line.includes('"CommandExecution"')) return [];
  return Option.match(decode(CodexLine)(line), {
    onNone: () => [],
    onSome: ({ timestamp, payload: { item } }) => {
      const [shell = "", flag, script] = item.command;
      const command =
        item.command.length === 3 &&
        /(?:^|\/)(?:ba|z)?sh$/.test(shell) &&
        (flag === "-lc" || flag === "-c") &&
        script !== undefined
          ? script
          : item.command.map(quoted).join(" ");
      return [
        {
          id: item.id,
          tool: "Bash",
          input: { command },
          cwd: item.cwd,
          session: "codex",
          at: timestamp,
        },
      ];
    },
  });
};

export const agents = ["claude", "codex"] as const;
export type Agent = (typeof agents)[number];

const readers = { claude: inClaudeLine, codex: inCodexLine } as const;

/** Reads a matcher as Claude Code does: a list of names or, with any other character in it, a regular expression. */
export const matches = (matcher: string): ((tool: string) => boolean) => {
  if (matcher === "" || matcher === "*") return () => true;
  if (!/^[\w\s,|-]+$/.test(matcher)) {
    const pattern = new RegExp(matcher);
    return (tool) => pattern.test(tool);
  }
  const names = new Set(matcher.split(/[|,]/).map((name) => name.trim()));
  return (tool) => names.has(tool);
};

/**
 * The call as a guard with this matcher gets it, if it gets it at all. A matcher for Bash also covers the commands of the
 * Monitor tool, which then look like Bash calls.
 */
const asSeen = (
  call: Found,
  isWanted: (tool: string) => boolean,
): (Found & Pick<ToolCall, "canLoosen">) | undefined => {
  if (isWanted(call.tool)) return { ...call, canLoosen: true };
  const command = call.input["command"];
  return call.tool === "Monitor" &&
    typeof command === "string" &&
    isWanted("Bash")
    ? { ...call, tool: "Bash", input: { command }, canLoosen: false }
    : undefined;
};

/** Every different call in these files since a moment, the newest first, and how many files couldn't be read. */
export const readCalls = Effect.fn("readCalls")(function* (options: {
  readonly agent: Agent;
  readonly files: ReadonlyArray<string>;
  readonly since: string;
  readonly isWanted: (tool: string) => boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const read = readers[options.agent];
  let seen = HashSet.empty<string>();
  const calls = new Map<string, ToolCall>();
  let unread = 0;
  for (const file of options.files) {
    const project =
      (yield* startIn(options.agent, sessionOf(file))) ??
      (yield* startIn(options.agent, file));
    yield* fs.stream(file, { chunkSize: 1024 * 1024 }).pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEachArray((lines) =>
        Effect.sync(() => {
          for (const found of lines.flatMap(read)) {
            const wanted = asSeen(found, options.isWanted);
            if (wanted === undefined || wanted.at < options.since) continue;
            const { id, ...rest } = wanted;
            if (HashSet.has(seen, id)) continue;
            seen = HashSet.add(seen, id);
            const call = { ...rest, project: project ?? rest.cwd, file };
            const key = JSON.stringify([
              call.tool,
              call.canLoosen,
              call.cwd,
              call.project,
              asAsked(call),
            ]);
            const before = calls.get(key);
            calls.set(key, {
              ...(before !== undefined && before.at > call.at ? before : call),
              times: (before?.times ?? 0) + 1,
            });
          }
        }),
      ),
      // A session that was deleted while the others were read, or that belongs to someone else.
      Effect.catchReason("PlatformError", "NotFound", () => Effect.void),
      Effect.catchTag("PlatformError", () =>
        Effect.sync(() => {
          unread += 1;
        }),
      ),
    );
  }
  return { calls: Arr.sort(calls.values(), newestFirst), unread };
});

const newestFirst = Order.flip(
  Order.mapInput(Order.String, (call: ToolCall) => call.at),
);

/** The same command is the same call, whatever the agent wrote in its description. */
const asAsked = ({ tool, input }: Pick<ToolCall, "tool" | "input">) =>
  tool === "Bash" ? input["command"] : input;
