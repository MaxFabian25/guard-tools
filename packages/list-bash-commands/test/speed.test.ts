import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { listInTime } from "./support/listInTime.ts";
import { largeTexts } from "./support/shapes.ts";

describe("100,000 characters take about a second at worst", () => {
  for (const [name, text] of Object.entries(largeTexts)) {
    test(
      name,
      () =>
        Effect.runPromise(
          Effect.gen(function* () {
            expect((yield* listInTime(text))._tag).toBe("Complete");
          }),
        ),
      60_000,
    );
  }
});
