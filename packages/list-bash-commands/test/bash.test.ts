import { afterAll, describe, expect, test } from "bun:test";
import { Effect, ManagedRuntime } from "effect";
import { Bash } from "./support/Bash.ts";
import { commandsIn } from "./support/expected.ts";
import { harmlessText, holds, quotedWords } from "./support/generators.ts";
import { overlookedIn, startedBy } from "./support/markers.ts";
import { trickyTexts } from "./support/trickyTexts.ts";

const runtime = ManagedRuntime.make(Bash.layer);
afterAll(() => runtime.dispose());

const { shells } = await runtime.runPromise(Bash);

/** The words after a first fixed one, because `printf` prints an empty word when it gets none. */
const printed = Effect.fnUntraced(function* (shell: string, words: string) {
  const bash = yield* Bash;
  const { stdout } = yield* bash.run(shell, `printf '%s\\0' first ${words}`);
  return stdout.split("\0").slice(1, -1);
});

/** The Bash 3.2 that macOS ships reads fewer escapes. */
const newerShells = await runtime.runPromise(
  Effect.filter(shells, (shell) =>
    Effect.map(
      printed(shell, '"$BASH_VERSION"'),
      ([version = ""]) => !version.startsWith("3."),
    ),
  ),
);

const listedWords = (words: string) =>
  commandsIn(`printf '%s\\0' first ${words}`)[0]?.arguments.slice(3);

describe("quoting gives the arguments that Bash gives", () => {
  for (const shell of shells) {
    test(
      `in random words, on ${shell}`,
      () =>
        runtime.runPromise(
          holds(
            quotedWords,
            Effect.fnUntraced(function* (words) {
              return Bun.deepEquals(
                yield* printed(shell, words),
                listedWords(words),
              );
            }),
            { runs: 500, seed: "quoting", concurrency: 4 },
          ),
        ),
      120_000,
    );
  }

  for (const shell of shells) {
    test.skipIf(!newerShells.includes(shell))(
      `in escapes that only newer versions know, on ${shell}`,
      () =>
        runtime.runPromise(
          Effect.gen(function* () {
            const words = String.raw`$'\u41\u00e9\U1F600' $'\c?\c\\a\c[' $'\x{41}z\x{00042}' $'a\u0000b'c $'\c' $'\u' a\ `;
            expect(listedWords(words)).toEqual(yield* printed(shell, words));
          }),
        ),
      60_000,
    );
  }
});

describe("every command that Bash starts is in the list", () => {
  const rounds = [
    { depth: 2, runs: 400 },
    { depth: 3, runs: 150 },
  ];
  for (const shell of shells) {
    for (const { depth, runs } of rounds) {
      test(
        `in random texts ${depth} levels deep, on ${shell}`,
        () =>
          runtime.runPromise(
            Effect.gen(function* () {
              let started = 0;
              yield* holds(
                harmlessText(depth),
                Effect.fnUntraced(function* (text) {
                  const ran = yield* startedBy(shell, text);
                  started += ran.length;
                  return overlookedIn(text, ran).length === 0;
                }),
                { runs, seed: "started", concurrency: 4 },
              );
              expect(started).toBeGreaterThan(runs);
            }),
          ),
        120_000,
      );
    }

    test(
      `in texts that hide commands, on ${shell}`,
      () =>
        runtime.runPromise(
          Effect.gen(function* () {
            const results = yield* Effect.forEach(
              trickyTexts,
              ([text]) =>
                Effect.map(startedBy(shell, text), (ran) => ({
                  text,
                  overlooked: overlookedIn(text, ran),
                })),
              {
                concurrency: 4,
              },
            );
            expect(
              results.filter(({ overlooked }) => overlooked.length > 0),
            ).toEqual([]);
          }),
        ),
      120_000,
    );
  }
});
