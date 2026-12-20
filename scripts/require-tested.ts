import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { Console, Effect } from "effect";

const repository = "https://github.com/MaxFabian25/guard-tools.git";
const ref = "refs/heads/tested";
const git = (...args: Array<string>) =>
  Effect.try({
    try: () => execFileSync("git", args, { encoding: "utf8" }),
    catch: () => "Git could not verify the release. Nothing was published.",
  });

const verify = Effect.gen(function* () {
  const head = (yield* git("rev-parse", "--verify", "HEAD")).trim();
  if ((yield* git("status", "--porcelain", "--untracked-files=all")) !== "") {
    return yield* Effect.fail("Publish from a clean checkout of tested.");
  }
  if (process.argv.includes("--library")) {
    for (const path of new Bun.Glob("dist/**/*").scanSync({ dot: true })) {
      const source = /^dist\/(.+)\.(?:d\.ts|js)$/.exec(path)?.[1];
      if (!source || !existsSync(`src/${source}.ts`)) {
        return yield* Effect.fail(
          `Unexpected build output: ${path}. Publish from a clean checkout of tested.`,
        );
      }
    }
  }
  const tested = yield* git("ls-remote", "--exit-code", repository, ref);
  if (!head || tested !== `${head}\t${ref}\n`) {
    return yield* Effect.fail("HEAD must match the tested branch on GitHub.");
  }
});

verify.pipe(
  Effect.catch((message) => {
    process.exitCode = 1;
    return Console.error(message);
  }),
  Effect.runSync,
);
