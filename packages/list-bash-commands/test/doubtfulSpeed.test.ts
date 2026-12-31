import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { listCommands } from "../src/ListBashCommands.ts";
import { commandsOf } from "./support/expected.ts";
import { listInTime } from "./support/listInTime.ts";
import { largeTexts } from "./support/shapes.ts";

/** Has a pattern or a group in front, so that the whole text is read a second time. */
const inDoubt = (text: string) => `!(a) ; ${text}`;

describe("100,000 characters in doubt take about a second at worst", () => {
  for (const [name, text] of Object.entries(largeTexts)) {
    test(name, () => Effect.runPromise(listInTime(inDoubt(text))), 60_000);
  }

  test(
    "a script stays complete when its first line can be read in two ways",
    () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const list = yield* listInTime(
            inDoubt(largeTexts["a long script"] ?? ""),
          );
          expect(list._tag).toBe("Complete");
          expect(
            commandsOf(list).filter(
              ({ arguments: [program] }) => program === "pwd",
            ).length,
          ).toBeGreaterThan(1_000);
        }),
      ),
    60_000,
  );

  test("a script ten times as long stays complete as well, whatever time it takes", () => {
    expect(
      listCommands(inDoubt(largeTexts["a long script"]?.repeat(10) ?? ""))._tag,
    ).toBe("Complete");
  }, 60_000);

  test(
    "a text that would take longer is marked as not fully read",
    () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const list = yield* listInTime(inDoubt("$(b) ".repeat(20_000)));
          expect(list._tag).toBe("Incomplete");
          expect(commandsOf(list).length).toBeGreaterThan(20_000);
        }),
      ),
    60_000,
  );
});
