import { BunServices } from "@effect/platform-bun";
import { Context, Effect, FileSystem, Layer, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class BashError extends Schema.TaggedError<
  BashError,
  { readonly brand: unique symbol }
>()("BashError", {
  shell: Schema.String,
  cause: Schema.Defect(),
}) {}

export interface Output {
  readonly stdout: string;
  readonly stderr: string;
}

/** Seconds of processor time, and processes of this user, after which Bash stops by itself. */
const limits = "ulimit -t 5 -u 1500\n";

/** A locale with UTF-8 that each system always has. Without one, Bash leaves `$'\u00e9'` as it is. */
const locale = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";

/**
 * Runs real Bash in restricted mode, which cannot write files, with no program on its PATH and an empty
 * folder to work in. Only built-in commands can run.
 */
export class Bash extends Context.Service<
  Bash,
  {
    /** The Bash that macOS ships, then a newer one if this machine has it. */
    readonly shells: ReadonlyArray<string>;
    run(shell: string, script: string): Effect.Effect<Output, BashError>;
  }
>()("list-bash-commands/test/support/Bash") {
  static readonly layer = Layer.effect(
    Bash,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const emptyFolder = yield* fs.makeTempDirectoryScoped({
        prefix: "list-bash-commands-",
      });
      const shells = yield* Effect.filter(
        ["/bin/bash", "/opt/homebrew/bin/bash"],
        (shell) => fs.exists(shell),
      );

      const run = Effect.fn("Bash.run")(
        function* (shell: string, script: string) {
          const handle = yield* spawner.spawn(
            ChildProcess.make(
              shell,
              ["--norc", "--noprofile", "-r", "-c", limits + script],
              {
                cwd: emptyFolder,
                env: { PATH: "/nonexistent", LC_ALL: locale },
                extendEnv: false,
                stdin: "ignore",
              },
            ),
          );
          const read = (stream: typeof handle.stdout) =>
            stream.pipe(Stream.decodeText(), Stream.mkString);
          const [stdout, stderr] = yield* Effect.all(
            [read(handle.stdout), read(handle.stderr)],
            {
              concurrency: "unbounded",
            },
          );
          yield* handle.exitCode;
          return { stdout, stderr };
        },
        Effect.scoped,
        Effect.timeout("20 seconds"),
        (effect, shell) =>
          Effect.mapError(effect, (cause) => new BashError({ shell, cause })),
      );

      return Bash.of({ shells, run });
    }),
  ).pipe(Layer.provide(BunServices.layer));
}
