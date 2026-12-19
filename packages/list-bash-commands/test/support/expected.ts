import { CommandList, listCommands } from "../../src/ListBashCommands.ts";
import type { Command } from "../../src/ListBashCommands.ts";

export const command = (
  program: string,
  ...rest: ReadonlyArray<string>
): Command => ({
  arguments: [program, ...rest],
  writesFile: false,
});

export const writer = (
  program: string,
  ...rest: ReadonlyArray<string>
): Command => ({
  arguments: [program, ...rest],
  writesFile: true,
});

export const complete = (commands: ReadonlyArray<Command>): CommandList =>
  CommandList.cases.Complete.make({ commands });

export const commandsOf = (list: CommandList): ReadonlyArray<Command> =>
  CommandList.match(list, {
    Complete: ({ commands }) => commands,
    Incomplete: ({ commandsFound }) => commandsFound,
  });

export const commandsIn = (text: string): ReadonlyArray<Command> =>
  commandsOf(listCommands(text));

export const programsIn = (text: string): ReadonlyArray<string> =>
  commandsIn(text).map((listed) => listed.arguments[0]);

export const lines = (...parts: ReadonlyArray<string>): string =>
  parts.join("\n");
