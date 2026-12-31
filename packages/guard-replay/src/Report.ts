/** Turns the answers into the figures and the text that the tool prints. */
import type { Answer, Verdict } from "./Guard.ts";
import { fileMissing, outputOpen, programsIn, verdicts } from "./Guard.ts";
import type { Agent, ToolCall } from "./ToolCall.ts";

export interface Row {
  readonly call: ToolCall;
  /** Those of its own folder and its project that have been deleted since, so that a guard can't look at them. */
  readonly gone: ReadonlyArray<string>;
  /** One answer from each guard, in the order in which the guards were given. */
  readonly answers: ReadonlyArray<Answer>;
}

/** Whether the call waits or doesn't run as the agent wrote it. */
const isHeld = ({ verdict }: Answer) =>
  verdict === "stopped" || verdict === "asked" || verdict === "changed";

/**
 * The programs that a Bash call starts, each one once. Another tool counts under its own name. A name that the machine
 * doesn't know is left out, because a commit message can look like a command and hold anything.
 */
export const programsOf = (
  { tool, input }: ToolCall,
  isInstalled: (program: string) => boolean,
): ReadonlyArray<string> => {
  const command = input["command"];
  if (tool !== "Bash" || typeof command !== "string") return [tool];
  return [...new Set(programsIn(command))].filter(isInstalled);
};

export interface ProgramCount {
  readonly program: string;
  readonly picked: number;
  readonly all: number;
}

/**
 * The programs that stand out in some of the calls: they are in at least twice as large a share of those as of all
 * calls or, when more than half of all calls are picked, only in picked ones. Without that rule `cd` and `echo` would
 * lead every list. Nothing stands out when every call is picked.
 */
export const standOut = (
  rows: ReadonlyArray<Row>,
  isPicked: (row: Row) => boolean,
  isInstalled: (program: string) => boolean,
): ReadonlyArray<ProgramCount> => {
  const counts = new Map<string, { picked: number; all: number }>();
  let picked = 0;
  for (const row of rows) {
    const inIt = isPicked(row);
    if (inIt) picked += 1;
    for (const program of programsOf(row.call, isInstalled)) {
      const count = counts.get(program) ?? { picked: 0, all: 0 };
      counts.set(program, {
        picked: count.picked + (inIt ? 1 : 0),
        all: count.all + 1,
      });
    }
  }
  if (picked === rows.length) return [];
  const everywhere = picked / rows.length;
  return [...counts]
    .map(([program, count]) => ({ program, ...count }))
    .filter(
      (count) =>
        count.picked > 0 &&
        count.picked / count.all >= Math.min(1, 2 * everywhere),
    )
    .toSorted(
      (a, b) =>
        b.picked - a.picked ||
        a.all - b.all ||
        (a.program < b.program ? -1 : 1),
    );
};

const number = (value: number) => value.toLocaleString("en-US");
export const plural = (count: number, one: string) =>
  `${number(count)} ${one}${count === 1 ? "" : "s"}`;

export const unreadFiles = (count: number) =>
  `${plural(count, "session file")} couldn't be read.`;

/**
 * What a stop means that came from an error about a missing file, and not from the guard. Codex doesn't keep the
 * sessions of each project apart, so there is no folder to name.
 */
export const strayStop = (agent: Agent) =>
  `Where this hook is switched on, Claude Code would stop such a call too.${
    agent === "claude"
      ? " If the guard belongs to one project, use --from with that project's sessions. Those of /Users/sam/shop are in ~/.claude/projects/-Users-sam-shop."
      : ""
  }`;

/** Says what was replayed, out of how many calls in all. */
export const headline = (
  calls: ReadonlyArray<ToolCall>,
  of: {
    readonly found: number;
    /** Those left out because a guard isn't in their project. */
    readonly elsewhere: number;
    readonly unread: number;
    readonly days: number;
  },
): ReadonlyArray<string> => {
  const made = calls.reduce((sum, { times }) => sum + times, 0);
  return [
    `${plural(calls.length, "different call")}, made ${made === 1 ? "once" : `${number(made)} times`} in the last ${plural(of.days, "day")}`,
    ...(of.found > calls.length
      ? [
          `These are the newest of ${number(of.found)}. Raise --limit to ask about more.`,
        ]
      : []),
    ...(of.elsewhere > 0
      ? [
          `${plural(of.elsewhere, "more call")} from projects that don't hold the guard ${of.elsewhere === 1 ? "is" : "are"} left out.`,
        ]
      : []),
    ...(of.unread > 0 ? [unreadFiles(of.unread)] : []),
  ];
};

/** Lines up columns: the first to the left and the others to the right. */
const table = (lines: ReadonlyArray<ReadonlyArray<string>>) => {
  const widths = (lines[0] ?? []).map((_, at) =>
    Math.max(...lines.map((line) => line[at]?.length ?? 0)),
  );
  return lines.map((line) =>
    `  ${line.map((cell, at) => (at === 0 ? cell.padEnd(widths[at] ?? 0) : cell.padStart(widths[at] ?? 0))).join("  ")}`.trimEnd(),
  );
};

const programLines = (programs: ReadonlyArray<ProgramCount>) => {
  const shown = programs.slice(0, 10);
  return [
    ...table(
      shown.map(({ program, picked, all }) => [
        program,
        `${number(picked)} of ${number(all)}`,
      ]),
    ),
    ...(programs.length > shown.length
      ? [`  and ${plural(programs.length - shown.length, "other program")}`]
      : []),
  ];
};

const countOf = (rows: ReadonlyArray<Row>, guard: number, verdict: Verdict) =>
  rows.filter(({ answers }) => answers[guard]?.verdict === verdict).length;

const differ = ({ answers }: Row) =>
  new Set(answers.map(({ verdict }) => verdict)).size > 1;

/** The whole report. It holds names of installed programs, and no other part of any call. */
export const report = (
  guards: ReadonlyArray<string>,
  rows: ReadonlyArray<Row>,
  {
    agent,
    show,
    isInstalled,
  }: {
    readonly agent: Agent;
    /** Whether the calls that were held back follow the report. */
    readonly show: boolean;
    readonly isInstalled: (program: string) => boolean;
  },
): ReadonlyArray<string> => {
  const names =
    guards.length === 1 ? [""] : guards.map((_, at) => `guard ${at + 1}`);
  const counts = verdicts
    .map((verdict) => ({
      verdict,
      each: guards.map((_, at) => countOf(rows, at, verdict)),
    }))
    .filter(
      ({ verdict, each }) =>
        verdict === "stopped" ||
        verdict === "allowed" ||
        each.some((count) => count > 0),
    );
  const lines = [
    ...(guards.length === 1
      ? []
      : [...guards.map((guard, at) => `guard ${at + 1}: ${guard}`), ""]),
    ...table([
      ...(guards.length === 1 ? [] : [["", ...names]]),
      ...counts.map(({ verdict, each }) => [verdict, ...each.map(number)]),
    ]),
  ];
  if (counts.some(({ verdict }) => verdict === "failed"))
    lines.push(
      "",
      'When a guard fails, Claude Code runs the call, unless the hook has "onFailure": "block".',
    );
  const lacking = rows.filter(({ gone }) => gone.length > 0).length;
  if (lacking > 0)
    lines.push(
      "",
      lacking === 1
        ? "1 call or its session started in a folder that is gone now, so a guard may have let it through unchecked or stopped it for no reason."
        : `${number(lacking)} calls or their sessions started in folders that are gone now, so a guard may have let them through unchecked or stopped them for no reason.`,
    );

  // With several guards, --show prints only the calls that they judged differently.
  const canShow = !show && (guards.length === 1 || rows.some(differ));
  for (const [at] of guards.entries()) {
    const isPicked = ({ answers }: Row) =>
      answers[at] !== undefined && isHeld(answers[at]);
    if (rows.length > 1 && rows.every(isPicked))
      lines.push(
        "",
        `${guards.length === 1 ? "The guard" : `Guard ${at + 1}`} held back every call.${canShow ? " Add --show to see what it says about them." : ""}`,
      );
    const countWith = (problem: string) =>
      rows.filter(({ answers }) => answers[at]?.problem === problem).length;
    const lost = countWith(fileMissing);
    if (lost > 0)
      lines.push(
        "",
        `${guards.length === 1 ? "The guard" : `Guard ${at + 1}`} stopped ${plural(lost, "call")} with an error about a missing file, so it may not have looked at ${lost === 1 ? "it" : "them"}. ${strayStop(agent)}`,
      );
    const refused = countWith(outputOpen);
    if (refused > 0)
      lines.push(
        "",
        `Claude Code stops ${plural(refused, "call")} that ${guards.length === 1 ? "the guard" : `guard ${at + 1}`} meant to let through, because the guard left a program running that holds its output open. Send that program's output to /dev/null.`,
      );
    const programs = standOut(rows, isPicked, isInstalled);
    if (programs.length > 0)
      lines.push(
        "",
        `Programs that stand out in the calls${guards.length === 1 ? "" : ` that guard ${at + 1}`} held back:`,
        ...programLines(programs),
      );
  }

  if (guards.length > 1) {
    const apart = Map.groupBy(rows.filter(differ), ({ answers }) =>
      answers.map(({ verdict }) => verdict).join(" / "),
    );
    lines.push(
      "",
      `The guards give different answers about ${plural(rows.filter(differ).length, "call")}${apart.size === 0 ? "." : ":"}`,
    );
    lines.push(
      ...table(
        [...apart]
          .toSorted(([, a], [, b]) => b.length - a.length)
          .map(([answers, some]) => [answers, number(some.length)]),
      ),
    );
  }
  return lines;
};

const wordsOf = ({ verdict, reason, problem }: Answer) =>
  [verdict, problem, reason.replace(/\s+/g, " ").slice(0, 300)]
    .filter((part) => part !== "")
    .join(": ");

/** The calls that were held back or, with several guards, judged differently. They hold the commands themselves. */
export const details = (
  guards: ReadonlyArray<string>,
  rows: ReadonlyArray<Row>,
): ReadonlyArray<string> =>
  rows
    .filter((row) =>
      guards.length === 1
        ? row.answers.some(
            (answer) => isHeld(answer) || answer.verdict === "failed",
          )
        : differ(row),
    )
    .flatMap(({ call, gone, answers }) => {
      const named = (folder: string) =>
        gone.includes(folder) ? `${folder} (gone now)` : folder;
      return [
        "",
        ...answers.map(
          (answer, at) =>
            `${guards.length === 1 ? "" : `guard ${at + 1}: `}${wordsOf(answer)}`,
        ),
        `  in ${named(call.cwd)}${call.project === call.cwd ? "" : `, from a session that began in ${named(call.project)}`}${call.times === 1 ? "" : `, ${number(call.times)} times`}`,
        ...(typeof call.input["command"] === "string"
          ? call.input["command"]
          : JSON.stringify(call.input)
        )
          .split("\n")
          .map((line) => `    ${line}`),
      ];
    });
