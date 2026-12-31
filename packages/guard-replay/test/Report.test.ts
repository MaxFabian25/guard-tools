import { describe, expect, test } from "bun:test";
import { outputOpen } from "../src/Guard.ts";
import type { Verdict } from "../src/Guard.ts";
import type { Row } from "../src/Report.ts";
import { details, programsOf, report, standOut } from "../src/Report.ts";

const row = (command: string, ...verdicts: ReadonlyArray<Verdict>): Row => ({
  call: {
    tool: "Bash",
    input: { command },
    canLoosen: true,
    cwd: "/Users/sam/shop",
    project: "/Users/sam/shop",
    session: "session-1",
    file: "/sessions/a.jsonl",
    at: "2026-12-10T10:00:00Z",
    times: 1,
  },
  gone: [],
  answers: verdicts.map((verdict) => ({
    verdict,
    reason: verdict === "allowed" ? "" : "why",
    problem: verdict === "failed" ? "exit code 1" : "",
  })),
});

const isInstalled = (program: string) =>
  ["cd", "echo", "git", "ls", "psql", "pwd", "rm", "tee"].includes(program);
const settings = { agent: "claude", show: false, isInstalled } as const;

test("a call's programs are the ones it starts, each once and without their folders", () => {
  const programs = (command: string) =>
    programsOf(row(command).call, isInstalled);
  expect(programs("cd api && /bin/rm -rf a; cd b | tee c")).toEqual([
    "cd",
    "rm",
    "tee",
  ]);
  expect(programs('echo "$(git status)"')).toEqual(["echo", "git"]);
  expect(programs("echo 'rm -rf /'")).toEqual(["echo"]);
  for (const command of [
    "for f in a b; do rm $f; done",
    "if rm a; then true; fi",
    "if [ -f a ]; then rm a; fi",
    "if false; then true; elif rm a; then true; fi",
    "if false; then true; else rm b; fi",
    "while ! rm a; do sleep 1; done",
    "until rm a; do sleep 1; done",
    "time -p rm a",
    "! A=1 time rm a",
    "coproc rm a",
  ])
    expect([command, programs(command)]).toEqual([command, ["rm"]]);
  expect(
    programsOf(
      { ...row("").call, tool: "Write", input: { file_path: "/a" } },
      isInstalled,
    ),
  ).toEqual(["Write"]);
});

test("a call's programs include those of a text that was only read in part", () => {
  const { call } = row(`rm a; !(a) ; ${"$(b) ".repeat(20_000)}`);
  expect(programsOf(call, isInstalled)).toEqual(["rm"]);
}, 30_000);

test("a call's programs hold no other part of it", () => {
  const programs = (command: string) =>
    programsOf(row(command).call, isInstalled);
  expect(programs("API_KEY=sk-live-1 ./deploy.sh")).toEqual([]);
  expect(programs("PASS='hunter 3' A[1]+=x psql")).toEqual(["psql"]);
  expect(programs("TOKEN=ghp_1")).toEqual([]);
  expect(
    programs(
      "git commit -m \"$(cat <<'EOF'\n1) Jensen earns 54000\nEOF\n)\"; rm 'never closed",
    ),
  ).toEqual(["git", "rm"]);
});

test("a program stands out when its share of the picked calls is twice its share of all", () => {
  const rows = [
    ...["cd a && rm x", "cd a && rm y"].map((command) =>
      row(command, "stopped"),
    ),
    ...[
      "cd a && ls",
      "cd b && ls",
      "cd c && rm z",
      "git status",
      "git diff",
      "git log",
    ].map((command) => row(command, "allowed")),
  ];
  // Two of eight calls were stopped. Of five calls with cd, two were, which is less than twice as much.
  expect(
    standOut(
      rows,
      ({ answers }) => answers[0]?.verdict === "stopped",
      isInstalled,
    ),
  ).toEqual([{ program: "rm", picked: 2, all: 3 }]);
  expect(standOut(rows, () => true, isInstalled)).toEqual([]);
});

test("a program stands out among many picked calls when every call with it was picked", () => {
  const rows = [
    ...["rm a", "rm b", "ls a"].map((command) => row(command, "stopped")),
    row("ls b", "allowed"),
  ];
  expect(
    standOut(
      rows,
      ({ answers }) => answers[0]?.verdict === "stopped",
      isInstalled,
    ),
  ).toEqual([{ program: "rm", picked: 2, all: 2 }]);
});

describe("the report", () => {
  test("of one guard counts its answers and names programs, never commands", () => {
    const rows = [
      row("rm -rf secret-project", "stopped"),
      row("git push", "asked"),
      ...Array.from({ length: 1198 }, (_, at) => row(`ls ${at}`, "allowed")),
    ];
    expect(report(["guard.sh"], rows, settings)).toEqual([
      "  stopped      1",
      "  asked        1",
      "  allowed  1,198",
      "",
      "Programs that stand out in the calls held back:",
      "  git  1 of 1",
      "  rm   1 of 1",
    ]);
  });

  test("of two guards shows where they differ", () => {
    const rows = [
      row("rm a", "stopped", "allowed"),
      row("rm b", "stopped", "allowed"),
      row("ls", "allowed", "failed"),
      row("pwd", "allowed", "allowed"),
    ];
    expect(report(["old.sh", "new.sh"], rows, settings)).toEqual([
      "guard 1: old.sh",
      "guard 2: new.sh",
      "",
      "           guard 1  guard 2",
      "  stopped        2        0",
      "  allowed        2        3",
      "  failed         0        1",
      "",
      'When a guard fails, Claude Code runs the call, unless the hook has "onFailure": "block".',
      "",
      "Programs that stand out in the calls that guard 1 held back:",
      "  rm  2 of 2",
      "",
      "The guards give different answers about 3 calls:",
      "  stopped / allowed  2",
      "  allowed / failed   1",
    ]);
  });

  test("of two guards that agree says so", () => {
    expect(
      report(["a", "b"], [row("ls", "allowed", "allowed")], settings).at(-1),
    ).toBe("The guards give different answers about 0 calls.");
  });

  test("counts a changed call among those held back, and an approved one on a line of its own", () => {
    const rows = [
      row("rm a", "changed"),
      row("ls", "approved"),
      row("pwd", "ended"),
    ];
    expect(report(["guard.sh"], rows, settings)).toEqual([
      "  stopped   0",
      "  changed   1",
      "  ended     1",
      "  allowed   0",
      "  approved  1",
      "",
      "Programs that stand out in the calls held back:",
      "  rm  1 of 1",
    ]);
  });
});

test("the report says so when a guard held back every call", () => {
  const all = [row("rm a", "stopped"), row("ls", "asked")];
  expect(report(["guard.sh"], all, settings).slice(3)).toEqual([
    "",
    "The guard held back every call. Add --show to see what it says about them.",
  ]);
  expect(
    report(["guard.sh"], all, { ...settings, show: true }).slice(3),
  ).toEqual(["", "The guard held back every call."]);
  const second = [
    row("rm a", "allowed", "stopped"),
    row("ls", "allowed", "stopped"),
  ];
  expect(report(["a", "b"], second, settings)).toContain(
    "Guard 2 held back every call. Add --show to see what it says about them.",
  );
  // --show would print none of these.
  const same = [row("rm a", "stopped", "stopped"), row("ls", "asked", "asked")];
  expect(report(["a", "b"], same, settings)).toContain(
    "Guard 2 held back every call.",
  );
});

test("the report says which calls a guard may never have looked at", () => {
  const lost = row("ls", "stopped", "stopped");
  const [first, second] = lost.answers;
  if (first === undefined || second === undefined) throw new Error("no answer");
  const problem = "a file seems to be missing";
  const rows = [
    { ...lost, answers: [first, { ...second, problem }] },
    { ...lost, answers: [first, { ...second, problem }] },
    row("rm a", "stopped", "failed"),
    row("pwd", "allowed", "allowed"),
  ];
  const about = (agent: "claude" | "codex") =>
    report(["a", "b"], rows, { ...settings, agent }).filter((line) =>
      line.includes("missing file"),
    );
  expect(about("claude")).toEqual([
    "Guard 2 stopped 2 calls with an error about a missing file, so it may not have looked at them. Where this hook is switched on, Claude Code would stop such a call too. If the guard belongs to one project, use --from with that project's sessions. Those of /Users/sam/shop are in ~/.claude/projects/-Users-sam-shop.",
  ]);
  expect(about("codex")).toEqual([
    "Guard 2 stopped 2 calls with an error about a missing file, so it may not have looked at them. Where this hook is switched on, Claude Code would stop such a call too.",
  ]);
});

test("the report says which calls a guard loses by a program that it leaves running", () => {
  const refused = {
    ...row("ls", "stopped"),
    answers: [{ verdict: "stopped", reason: "", problem: outputOpen }],
  } as const;
  const rows = [refused, row("rm a", "stopped"), row("pwd", "allowed")];
  const told = report(["guard.sh"], rows, settings);
  expect(told).toContain(
    "Claude Code stops 1 call that the guard meant to let through, because the guard left a program running that holds its output open. Send that program's output to /dev/null.",
  );
  expect(told.join("\n")).not.toContain("missing file");
});

test("the report says how many calls lack a folder that is gone", () => {
  const here = row("ls", "allowed");
  const gone = { ...row("rm a", "allowed"), gone: ["/Users/sam/shop"] };
  expect(report(["guard.sh"], [here, gone], settings).slice(2)).toEqual([
    "",
    "1 call or its session started in a folder that is gone now, so a guard may have let it through unchecked or stopped it for no reason.",
  ]);
  expect(report(["guard.sh"], [here, gone, gone], settings)).toContain(
    "2 calls or their sessions started in folders that are gone now, so a guard may have let them through unchecked or stopped them for no reason.",
  );
});

describe("the details", () => {
  test("of one guard hold each call that it didn't let through, or failed on", () => {
    const rows = [
      row("rm a \\\n  b", "stopped"),
      row("ls", "allowed"),
      row("pwd", "failed"),
    ];
    expect(details(["guard.sh"], rows)).toEqual([
      "",
      "stopped: why",
      "  in /Users/sam/shop",
      "    rm a \\",
      "      b",
      "",
      "failed: exit code 1: why",
      "  in /Users/sam/shop",
      "    pwd",
    ]);
  });

  test("of two guards hold only the calls on which they differ", () => {
    const rows = [
      row("rm a", "stopped", "allowed"),
      row("rm b", "stopped", "stopped"),
    ];
    expect(details(["old.sh", "new.sh"], rows)).toEqual([
      "",
      "guard 1: stopped: why",
      "guard 2: allowed",
      "  in /Users/sam/shop",
      "    rm a",
    ]);
  });

  test("name the project of a call that was made somewhere else", () => {
    const { call, ...rest } = row("rm a", "stopped");
    const lines = details(
      ["guard.sh"],
      [{ ...rest, call: { ...call, project: "/Users/sam", times: 2 } }],
    );
    expect(lines[2]).toBe(
      "  in /Users/sam/shop, from a session that began in /Users/sam, 2 times",
    );
  });

  test("say which folder of a call is gone", () => {
    const { call, ...rest } = row("rm a", "stopped");
    const about = (...gone: ReadonlyArray<string>) =>
      details(
        ["guard.sh"],
        [{ ...rest, gone, call: { ...call, project: "/Users/sam/old" } }],
      )[2];
    expect(about("/Users/sam/shop")).toBe(
      "  in /Users/sam/shop (gone now), from a session that began in /Users/sam/old",
    );
    expect(about("/Users/sam/old")).toBe(
      "  in /Users/sam/shop, from a session that began in /Users/sam/old (gone now)",
    );
  });
});
