import { describe, test } from "bun:test";
import { Effect } from "effect";
import { listInTime } from "./listInTime.ts";
import { largeTexts } from "./shapes.ts";

/** Has a pattern or a group in front, so that the whole text is read a second time. */
export const inDoubt = (text: string) => `!(a) ; ${text}`;

/**
 * Reads every third of the large texts. Bun runs test files side by side, but not the tests of one file, so
 * three files share these texts.
 */
export const testInDoubt = (part: 0 | 1 | 2) =>
  describe("100,000 characters in doubt take about a second at worst", () => {
    for (const [index, [name, text]] of Object.entries(largeTexts).entries()) {
      if (index % 3 === part)
        test(name, () => Effect.runPromise(listInTime(inDoubt(text))), 60_000);
    }
  });
