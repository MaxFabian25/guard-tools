import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { listCommands } from "../src/ListBashCommands.ts";
import { commandsOf } from "./support/expected.ts";
import { inDoubt, testInDoubt } from "./support/inDoubt.ts";
import { listInTime } from "./support/listInTime.ts";
import { largeTexts } from "./support/shapes.ts";

testInDoubt(0);

describe("a long text in doubt", () => {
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
