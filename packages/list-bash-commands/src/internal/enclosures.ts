import type { Context } from "./reading.ts";

/** How to read the inside of a bracket that is kept as typed. */
export interface Enclosure {
  readonly kind: "Parameter" | "Arithmetic" | "Subscript" | "Pattern";
  /** The bracket that counts again when it stands inside. */
  readonly opener: "(" | "[" | undefined;
  readonly close: "}" | ")" | "]";
  /** `Paired` quotes hide the closing bracket, yet Bash still expands what stands between them. */
  readonly singleQuotes: "Real" | "Paired";
  /** Whether Bash runs `<(...)` here. */
  readonly runsProcesses: boolean;
  readonly context: Context;
}

const braces = { kind: "Parameter", opener: undefined, close: "}" } as const;
const parens = { opener: "(", close: ")" } as const;
const squares = { opener: "[", close: "]" } as const;
const arithmetic = {
  kind: "Arithmetic",
  singleQuotes: "Paired",
  runsProcesses: false,
  context: "Embedded",
} as const;

export const enclosures = {
  braces: {
    ...braces,
    singleQuotes: "Real",
    runsProcesses: true,
    context: "Plain",
  },
  calculatedBraces: {
    ...braces,
    singleQuotes: "Paired",
    runsProcesses: true,
    context: "Plain",
  },
  quotedBraces: {
    ...braces,
    singleQuotes: "Paired",
    runsProcesses: true,
    context: "Embedded",
  },
  quotedDefault: {
    ...braces,
    singleQuotes: "Paired",
    runsProcesses: false,
    context: "Embedded",
  },
  arithmetic: { ...arithmetic, ...parens },
  oldArithmetic: { ...arithmetic, ...squares },
  subscript: {
    kind: "Subscript",
    ...squares,
    singleQuotes: "Paired",
    runsProcesses: true,
    context: "Embedded",
  },
  pattern: {
    kind: "Pattern",
    ...parens,
    singleQuotes: "Real",
    runsProcesses: true,
    context: "Plain",
  },
} as const satisfies Record<string, Enclosure>;

const parameter =
  /[!#]?(?:[A-Za-z_][A-Za-z0-9_]*(?:\[[A-Za-z0-9_@*]+\])?|[0-9]+|[-@*#?$!])/y;
/** `${x:-...}` and its like, the only ones between double quotes whose `<(...)` Bash leaves alone. */
const defaultValue =
  /(?:[A-Za-z_][A-Za-z0-9_]*(?:\[[A-Za-z0-9_@*]+\])?|[0-9]+|[@*?$!]):?[-+=]/y;

/** The enclosure for the `${...}` whose inside starts at `from`. */
export const bracesFor = (
  text: string,
  from: number,
  context: Context,
): Enclosure => {
  if (context !== "Plain") {
    defaultValue.lastIndex = from;
    return defaultValue.test(text)
      ? enclosures.quotedDefault
      : enclosures.quotedBraces;
  }
  parameter.lastIndex = from;
  const operator = from + (parameter.exec(text)?.[0].length ?? 0);
  const isCalculated =
    text[operator] === "[" ||
    (text[operator] === ":" && !"-+=?".includes(text[operator + 1] ?? "-"));
  return isCalculated ? enclosures.calculatedBraces : enclosures.braces;
};
