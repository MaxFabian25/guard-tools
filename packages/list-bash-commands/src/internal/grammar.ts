import { Data, HashMap, HashSet, Match, Option } from "effect";
import { skipContinuations } from "./scan.ts";

export type Operator = Data.TaggedEnum<{
  Separator: {};
  ClauseEnd: {};
  OpenParen: {};
  CloseParen: {};
  Redirect: { readonly writes: boolean };
  Duplicate: { readonly writes: boolean };
  HereDocument: { readonly stripsTabs: boolean };
}>;

export const Operator = Data.taggedEnum<Operator>();

const operators = HashMap.make(
  ["\n", Operator.Separator()],
  [";", Operator.Separator()],
  ["&", Operator.Separator()],
  ["&&", Operator.Separator()],
  ["|", Operator.Separator()],
  ["||", Operator.Separator()],
  ["|&", Operator.Separator()],
  [";;", Operator.ClauseEnd()],
  [";&", Operator.ClauseEnd()],
  [";;&", Operator.ClauseEnd()],
  ["(", Operator.OpenParen()],
  [")", Operator.CloseParen()],
  ["<", Operator.Redirect({ writes: false })],
  ["<<<", Operator.Redirect({ writes: false })],
  ["<>", Operator.Redirect({ writes: true })],
  [">", Operator.Redirect({ writes: true })],
  [">>", Operator.Redirect({ writes: true })],
  [">|", Operator.Redirect({ writes: true })],
  ["&>", Operator.Redirect({ writes: true })],
  ["&>>", Operator.Redirect({ writes: true })],
  ["<&", Operator.Duplicate({ writes: false })],
  [">&", Operator.Duplicate({ writes: true })],
  ["<<", Operator.HereDocument({ stripsTabs: false })],
  ["<<-", Operator.HereDocument({ stripsTabs: true })],
);

const longestOperator = 3;

/** The longest operator that starts at `from`, with the position after it. */
export const operatorAt = (
  text: string,
  from: number,
): Option.Option<{ readonly operator: Operator; readonly end: number }> => {
  let best = Option.none<{
    readonly operator: Operator;
    readonly end: number;
  }>();
  let symbols = "";
  let position = from;
  while (symbols.length < longestOperator && position < text.length) {
    symbols += text[position];
    const end = position + 1;
    const operator = HashMap.get(operators, symbols);
    if (Option.isNone(operator)) break;
    best = Option.some({ operator: operator.value, end });
    position = skipContinuations(text, end);
  }
  return best;
};

/**
 * What Bash would accept as the next word. The answer decides whether `case`, `{` and `}` are syntax or
 * arguments, and so which bracket ends a substitution.
 */
export type Expectation =
  | "Command"
  | "TimeOption"
  | "LoopName"
  | "LoopStart"
  | "FunctionName"
  | "CoprocessName"
  | "CoprocessBody"
  | "Assignment"
  | "Declaration"
  | "Argument";

const reservedWords = HashMap.make<
  ReadonlyArray<readonly [string, Expectation]>
>(
  ["if", "Command"],
  ["then", "Command"],
  ["elif", "Command"],
  ["else", "Command"],
  ["fi", "Command"],
  ["while", "Command"],
  ["until", "Command"],
  ["do", "Command"],
  ["done", "Command"],
  ["esac", "Command"],
  ["!", "Command"],
  ["time", "TimeOption"],
  ["for", "LoopName"],
  ["select", "LoopName"],
  ["function", "FunctionName"],
  ["coproc", "CoprocessName"],
);

const compoundStarts = HashSet.make(
  "if",
  "while",
  "until",
  "for",
  "select",
  "case",
);
const compoundEnds = HashSet.make("fi", "done", "esac");

export const isCompoundStart = (keyword: string | undefined): boolean =>
  keyword !== undefined && HashSet.has(compoundStarts, keyword);

export const isCompoundEnd = (keyword: string | undefined): boolean =>
  keyword !== undefined && HashSet.has(compoundEnds, keyword);

/** Builtins whose arguments may be `name=(...)`. */
const declarationBuiltins = HashSet.make(
  "declare",
  "typeset",
  "local",
  "export",
  "readonly",
  "alias",
  "eval",
  "let",
);

export const acceptsReservedWord = (expectation: Expectation): boolean =>
  expectation === "Command" ||
  expectation === "TimeOption" ||
  expectation === "CoprocessName" ||
  expectation === "CoprocessBody";

export const acceptsArithmetic = (expectation: Expectation): boolean =>
  acceptsReservedWord(expectation) || expectation === "LoopName";

export const acceptsAssignment = (expectation: Expectation): boolean =>
  acceptsReservedWord(expectation) || expectation === "Assignment";

export const afterRedirect = (expectation: Expectation): Expectation =>
  acceptsReservedWord(expectation)
    ? "Assignment"
    : expectation === "Declaration"
      ? expectation
      : "Argument";

/** `bare` is the word when nothing in it was quoted or expanded. */
type WordRule = (bare: Option.Option<string>, assigns: boolean) => Expectation;

const afterCommandWord: WordRule = (bare, assigns) => {
  if (assigns) return "Assignment";
  return Option.exists(bare, (word) => HashSet.has(declarationBuiltins, word))
    ? "Declaration"
    : "Argument";
};

const afterReservedOr =
  (otherwise: WordRule): WordRule =>
  (bare, assigns) =>
    Option.getOrElse(
      Option.flatMap(bare, (word) => HashMap.get(reservedWords, word)),
      () => otherwise(bare, assigns),
    );

const afterFirstWord = afterReservedOr(afterCommandWord);
const afterCoprocessName = afterReservedOr(() => "CoprocessBody");

/** Gives the rule for what may follow a word that stands where `expectation` holds. */
export const afterWord = Match.type<Expectation>().pipe(
  Match.withReturnType<WordRule>(),
  Match.whenOr("Command", "CoprocessBody", () => afterFirstWord),
  Match.whenOr("Argument", "Declaration", (expectation) => () => expectation),
  Match.when("Assignment", () => afterCommandWord),
  Match.when(
    "TimeOption",
    () => (bare, assigns) =>
      Option.exists(bare, (word) => word === "-p" || word === "--")
        ? "TimeOption"
        : afterFirstWord(bare, assigns),
  ),
  Match.when("CoprocessName", () => afterCoprocessName),
  Match.when("LoopName", () => () => "LoopStart"),
  Match.when(
    "LoopStart",
    () => (bare) => (Option.contains(bare, "do") ? "Command" : "Argument"),
  ),
  Match.when("FunctionName", () => () => "Command"),
  Match.exhaustive,
);
