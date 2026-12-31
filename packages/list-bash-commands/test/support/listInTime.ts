import { expect } from "bun:test";
import { Duration, Effect } from "effect";
import { listCommands } from "../../src/ListBashCommands.ts";

/** The slowest of these texts takes about a second, and more where the processor is slow or crowded. */
const limit = Duration.seconds(3);

/**
 * The fastest of at most three tries, in processor time of this thread. Other programs on the machine can make
 * a try slower, and the time spent waiting for them does not count.
 */
export const listInTime = (text: string) =>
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
