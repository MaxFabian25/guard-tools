/**
 * Lists the commands that Bash could start from a text, without running any of it.
 */
import { Schema } from "effect";
import { readAnywhere, readCommands } from "./internal/reader.ts";
import {
  makeSession,
  makeSource,
  noFindings,
  run,
} from "./internal/reading.ts";
import type { Draft, Findings } from "./internal/reading.ts";

export const Command = Schema.Struct({
  /** The program and its arguments, after any assignments such as `A=1`. Quoting is undone and nothing is expanded. */
  arguments: Schema.NonEmptyArray(Schema.String),
  /** Whether a redirection sends output of this command to a file. */
  writesFile: Schema.Boolean,
});
export interface Command extends Schema.Schema.Type<typeof Command> {}

/** Two cases with different fields, so that a caller cannot take an unfinished list for the whole one. */
export const CommandList = Schema.TaggedUnion({
  /** Every command, in the order in which they begin in the text. */
  Complete: { commands: Schema.Array(Command) },
  /** Part of the text went unread, so some commands may be missing and the text must be refused. */
  Incomplete: { commandsFound: Schema.Array(Command) },
});
export type CommandList = typeof CommandList.Type;

/** Constructs are remembered, so ordinary texts need a few steps per character. */
const stepsPerCharacter = 30;
const fewestSteps = 4_000_000;

const innerReturn = /\r[^\s;&|()<>]/;

/**
 * Lists every command in `text`, those inside substitutions included. Where Bash could read the text in two
 * ways, the list also holds whatever stands where a command could begin.
 */
export const listCommands = (text: string): CommandList => {
  const session = makeSession(
    Math.max(text.length * stepsPerCharacter, fewestSteps),
  );
  const found = noFindings();
  let isComplete = run(
    readCommands(makeSource(session, text), 0, undefined, found),
    session,
  );
  const returnsFrom = text.search(innerReturn);
  if (returnsFrom !== -1)
    session.doubtfulFrom = Math.min(session.doubtfulFrom, returnsFrom);
  if (isComplete && session.doubtfulFrom < text.length)
    isComplete = run(readAnywhere(session, found), session);

  const commands: Array<Command> = [];
  for (const draft of collectDrafts(found)) {
    const [program, ...rest] = draft.words;
    if (program !== undefined)
      commands.push({
        arguments: [program, ...rest],
        writesFile: draft.writesFile,
      });
  }
  return isComplete
    ? CommandList.cases.Complete.make({ commands })
    : CommandList.cases.Incomplete.make({ commandsFound: commands });
};

/** The drafts in the order in which they begin, each one once. */
const collectDrafts = (found: Findings): ReadonlyArray<Draft> => {
  const drafts = new Map<string, Draft>();
  const seen = new Set<Findings>([found]);
  for (const findings of seen) {
    for (const draft of findings.drafts) {
      const shape = [
        draft.start,
        draft.stop,
        ...draft.words.map((word) => word.length),
      ].join();
      const known = drafts.get(shape);
      if (known === undefined) drafts.set(shape, draft);
      else known.writesFile ||= draft.writesFile;
    }
    for (const inner of findings.nested) seen.add(inner);
  }
  return Array.from(drafts.values()).sort(
    (a, b) => a.start - b.start || b.stop - a.stop,
  );
};
