import { spawnSync } from "node:child_process";
import { Console, Effect } from "effect";

const changes = (base: string) => {
  if (!/^[a-f0-9]{40}$/.test(base)) return [];
  const diff = spawnSync(
    "git",
    [
      "diff",
      "--name-status",
      "-z",
      "--no-renames",
      "--no-ext-diff",
      base,
      "HEAD",
      "--",
    ],
    { encoding: "utf8" },
  );
  if (diff.status !== 0) return [];
  const fields = diff.stdout.split("\0");
  if (fields.pop() !== "" || fields.length % 2 !== 0) return [];
  const paths: Array<string> = [];
  for (let i = 0; i < fields.length; i += 2) {
    if (fields[i] !== "M" && fields[i] !== "A") return [];
    paths.push(fields[i + 1] ?? "");
  }
  return paths;
};

const suites = [
  {
    matches:
      /^packages\/guard-replay\/(?:src\/\w+\.ts|test\/[\w./-]+\.(?:ts|sh)|README\.md)$/,
    path: "./packages/guard-replay/test/",
  },
  {
    matches:
      /^packages\/list-bash-commands\/(?:test\/[\w./-]+\.ts|README\.md)$/,
    path: "./packages/list-bash-commands/test/",
  },
];

const paths = changes(process.env["BASE_SHA"] ?? "");
const selected =
  paths.length > 0
    ? suites.find(({ matches }) => paths.every((path) => matches.test(path)))
    : undefined;
const args = [...process.argv.slice(2), ...(selected ? [selected.path] : [])];
Effect.runSync(Console.log("Running tests:", selected?.path ?? "all"));
process.exitCode =
  spawnSync("bun", ["run", "test", ...args], {
    stdio: "inherit",
  }).status ?? 1;
