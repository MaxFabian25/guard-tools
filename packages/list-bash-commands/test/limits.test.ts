import { describe, expect, test } from "bun:test";
import { Duration, Effect, Schema } from "effect";
import { CommandList, listCommands } from "../src/ListBashCommands.ts";
import type { Command } from "../src/ListBashCommands.ts";
import { commandsOf, programsIn } from "./support/expected.ts";
import { anyText, holds } from "./support/generators.ts";
import { largeTexts } from "./support/shapes.ts";

const wholeListOf = (list: CommandList): ReadonlyArray<Command> => {
  expect(list._tag).toBe("Complete");
  return commandsOf(list);
};

describe("any string", () => {
  test(
    "gives an answer that fits the schema, and the same one each time",
    () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const isCommandList = Schema.is(CommandList);
          const runs = yield* holds(
            anyText,
            (text) => {
              const first = listCommands(text);
              return (
                isCommandList(first) &&
                Bun.deepEquals(first, listCommands(text))
              );
            },
            { runs: 5_000, size: 30, seed: "any text" },
          );
          expect(runs).toBe(5_000);
        }),
      ),
    60_000,
  );

  test("gives an answer at every place where a text can break off", () => {
    const text =
      "a \"${b:-'$(c)'}\" $((1 + `d`)) <(e) <<E; [[ f =~ (g #) ]]\n$(h)\nE\ncase i in j) k=(l) ;; esac # m\r\n";
    for (let end = 0; end <= text.length; end++) {
      expect(listCommands(text.slice(0, end))._tag).toBe("Complete");
      expect(listCommands(text.slice(end))._tag).toBe("Complete");
    }
  });
});

/** The slowest of these texts takes about a second, and more where the processor is slow or crowded. */
const limit = Duration.seconds(3);

/**
 * The fastest of at most three tries, in processor time of this thread. Other programs on the machine can make
 * a try slower, and the time spent waiting for them does not count.
 */
const listInTime = (text: string) =>
  Effect.sync(() => {
    const before = process.threadCpuUsage();
    const list = listCommands(text);
    const { system, user } = process.threadCpuUsage(before);
    return [Duration.millis((user + system) / 1000), list] as const;
  }).pipe(
    Effect.repeat({
      times: 2,
      until: ([duration]) => Duration.isLessThan(duration, limit),
    }),
    Effect.map(([duration, list]) => {
      expect(Duration.toMillis(duration)).toBeLessThan(
        Duration.toMillis(limit),
      );
      return list;
    }),
  );

describe("100,000 characters take about a second at worst", () => {
  for (const [name, text] of Object.entries(largeTexts)) {
    test(
      name,
      () =>
        Effect.runPromise(
          Effect.gen(function* () {
            expect((yield* listInTime(text))._tag).toBe("Complete");
            yield* listInTime(`!(a) ; ${text}`);
          }),
        ),
      60_000,
    );
  }

  test(
    "a script stays complete when its first line can be read in two ways",
    () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const commands = wholeListOf(
            yield* listInTime(`!(a) ; ${largeTexts["a long script"]}`),
          );
          expect(
            commands.filter((listed) => listed.arguments[0] === "pwd").length,
          ).toBeGreaterThan(1_000);
        }),
      ),
    60_000,
  );

  test("a script ten times as long stays complete as well, whatever time it takes", () => {
    expect(
      listCommands(`!(a) ; ${largeTexts["a long script"]?.repeat(10)}`)._tag,
    ).toBe("Complete");
  }, 60_000);

  test(
    "a text that would take longer is marked as not fully read",
    () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const list = yield* listInTime(`!(a) ; ${"$(b) ".repeat(20_000)}`);
          expect(list._tag).toBe("Incomplete");
          expect(commandsOf(list).length).toBeGreaterThan(20_000);
        }),
      ),
    60_000,
  );
});

describe("commands inside commands are found at every depth", () => {
  const nest = (depth: number, opener: string, closer: string) =>
    `${opener.repeat(depth)}find me${closer.repeat(depth)}; after`;

  const programs: ReadonlyArray<readonly [opener: string, closer: string]> = [
    ["a $(", ")"],
    ['a "$(', ')"'],
    ["a <(", ")"],
    ["a ${b:-$(", ")}"],
    ['a "${b:-$(', ')}"'],
    ["a $((1 + $(", ")))"],
    ["a $((", ") )"],
    ["a ${ ", "; }"],
    ["a > $(", ")"],
  ];
  for (const [opener, closer] of programs) {
    test(`20,000 levels of ${opener}...${closer}`, () => {
      const commands = wholeListOf(listCommands(nest(20_000, opener, closer)));
      expect(commands).toHaveLength(20_002);
      expect(
        commands
          .slice(0, 20_000)
          .every((listed) => listed.arguments[0] === "a"),
      ).toBe(true);
      expect(commands.at(-2)?.arguments).toEqual(["find", "me"]);
      expect(commands.at(-1)?.arguments).toEqual(["after"]);
    });
  }

  const others: ReadonlyArray<readonly [opener: string, closer: string]> = [
    ["( ", ")"],
    ["{ ", "; }"],
    ["a=($(", "))"],
    ["a[$(", ")]=1"],
    ["a @($(", "))"],
    ["!(", ")"],
    ["a $[$(", ")]"],
    ["[[ $(", ") ]]"],
    ["case $(", ") in esac"],
    ["a \"${b:-$'c'$(", ')}"'],
    ["a \"${b:-$'\\x24'$(", ')}"'],
    ["if ", "; then b; fi"],
    ["a $(b=(;\n", ")"],
    ["((a $(", ") ); b)"],
  ];
  for (const [opener, closer] of others) {
    test(`2,000 levels of ${opener}...${closer}`, () => {
      const commands = wholeListOf(listCommands(nest(2_000, opener, closer)));
      expect(
        commands.some((listed) =>
          listed.arguments.join(" ").endsWith("find me"),
        ),
      ).toBe(true);
      expect(commands.some((listed) => listed.arguments[0] === "after")).toBe(
        true,
      );
    });
  }

  for (const operator of ["<<", "<<-"]) {
    test(`1,000 levels of here-documents with ${operator}`, () => {
      const levels = Array.from({ length: 1_000 }, (_, level) => level);
      const openers = levels
        .map((level) => `$(a ${operator}E${level}\n\t`)
        .join("");
      const closers = levels
        .map((level) => `\nE${level}\n)`)
        .reverse()
        .join("");
      const commands = wholeListOf(
        listCommands(`${openers}$(find me)${closers}; after`),
      );
      expect(
        commands.some((listed) => listed.arguments.join(" ") === "find me"),
      ).toBe(true);
      expect(
        commands.filter((listed) => listed.arguments[0] === "a"),
      ).toHaveLength(1_000);
    });
  }

  test("backquotes, whose escapes double at each level", () => {
    let text = "find me";
    for (let level = 0; level < 12; level++)
      text = `a \`${text.replace(/[\\`]/g, "\\$&")}\``;
    expect(programsIn(text)).toEqual([
      ...Array.from({ length: 12 }, () => "a"),
      "find",
    ]);
  });
});
