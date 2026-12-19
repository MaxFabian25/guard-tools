// @effect-diagnostics unstableApiUsage:off
import { Arbitrary, Effect, Predicate, Schema } from "effect";
import { markers } from "./markers.ts";

export class PropertyFailed extends Schema.TaggedError<
  PropertyFailed,
  { readonly brand: unique symbol }
>()("PropertyFailed", { message: Schema.String }) {}

/** Runs a property and fails with the smallest counterexample when it does not hold. */
export const holds = Effect.fnUntraced(function* <A, E = never, R = never>(
  inputs: Arbitrary.Arbitrary<A>,
  property: (input: A) => boolean | Effect.Effect<boolean, E, R>,
  options: Arbitrary.CheckOptions,
) {
  const result = yield* Arbitrary.checkEffect(inputs, property, options);
  if (!Predicate.isTagged(result, "Passed")) {
    return yield* new PropertyFailed({
      message: Arbitrary.formatCheckFailure(result) ?? "",
    });
  }
  return result.runs;
});

const choice = <const A extends string>(
  options: ReadonlyArray<A>,
): Arbitrary.Arbitrary<A> => Arbitrary.schema(Schema.Literals(options));

const oneOf = <A>(
  first: Arbitrary.Arbitrary<A>,
  ...others: ReadonlyArray<Arbitrary.Arbitrary<A>>
) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: others.length })),
  ).pipe(
    Arbitrary.flatMap((index) =>
      index === 0 ? first : (others[index - 1] ?? first),
    ),
  );

const joined = (
  parts: ReadonlyArray<Arbitrary.Arbitrary<string>>,
  separator = "",
): Arbitrary.Arbitrary<string> =>
  Arbitrary.all(parts).pipe(Arbitrary.map((pieces) => pieces.join(separator)));

const several = (
  item: Arbitrary.Arbitrary<string>,
  separator: string,
  minLength: number,
  maxLength: number,
): Arbitrary.Arbitrary<string> =>
  Arbitrary.array(item, { minLength, maxLength }).pipe(
    Arbitrary.map((pieces) => pieces.join(separator)),
  );

const fragments = [
  "a",
  "b1",
  "x",
  "E",
  " ",
  " ",
  "\t",
  "\r",
  "\n",
  "\n",
  ";",
  ";;",
  "&",
  "&&",
  "|",
  "||",
  "|&",
  "(",
  ")",
  "((",
  "))",
  "{",
  "}",
  "{ ",
  "; }",
  "[",
  "]",
  "[[ ",
  " ]]",
  "=~ ",
  "<",
  ">",
  ">&",
  "&>",
  "<>",
  "2>&1",
  "<<E",
  "<<-'E'",
  "<<<",
  "\nE\n",
  "<(",
  ">(",
  "$(",
  "$((",
  "$[",
  "${",
  "${x:-",
  "${x#",
  "${a[",
  "${ ",
  "${|",
  "`",
  "\\`",
  "'",
  '"',
  "$'",
  '$"',
  "$",
  "$$",
  "\\",
  "\\\n",
  "\\x41",
  "\\u0",
  "\\c",
  "#",
  " #",
  "!",
  "!(",
  "@(",
  "a=",
  "a=(",
  "a[",
  "]=",
  "case ",
  " in ",
  "esac",
  "if ",
  "for ",
  "do ",
  "time ",
  "function ",
  "coproc ",
  "declare ",
  "\0",
  "é",
  "\ud83d",
  "\u00a0",
  "\u2028",
] as const;

/** Any characters at all, mixed with the pieces that mean something to Bash. */
export const anyText: Arbitrary.Arbitrary<string> = Arbitrary.array(
  oneOf(
    choice(fragments),
    choice(fragments),
    choice(fragments),
    Arbitrary.schema(Schema.String),
  ),
  { maxLength: 60 },
).pipe(Arbitrary.map((pieces) => pieces.join("")));

const ordinary = choice([
  "a",
  "B7",
  "-",
  "=",
  "/",
  ".",
  ",",
  ":",
  "%",
  "é",
  "x#y",
  "\\ ",
  "\\'",
  '\\"',
  "\\\\",
  "\\$",
  "\\#",
  "\\;",
  "\\a",
  "\\\n",
]);
const singleQuoted = several(
  choice(["a", " ", '"', "\\", "#", "$x", "`", "\n", ";", "(", "\\\n", "é"]),
  "",
  0,
  4,
).pipe(Arbitrary.map((body) => `'${body}'`));
const doubleQuoted = several(
  choice([
    "a",
    " ",
    "'",
    "#",
    ";",
    ")",
    "$ ",
    "\n",
    '\\"',
    "\\\\",
    "\\$",
    "\\`",
    "\\a",
    "\\'",
    "\\\n",
    "é",
    "$'",
  ]),
  "",
  0,
  4,
).pipe(Arbitrary.map((body) => `"${body}"`));
const ansiQuoted = several(
  choice([
    "a",
    " ",
    '"',
    "$",
    "\\'",
    '\\"',
    "\\\\",
    "\\a",
    "\\b",
    "\\e",
    "\\f",
    "\\n",
    "\\r",
    "\\t",
    "\\v",
    "\\?",
    "\\q",
    "\\101",
    "\\18",
    "\\x41",
    "\\x4g",
    "\\xc3\\xa9",
    "\\0",
    "\\x00",
    "\\xg",
    "\\cZ",
    "\\\n",
  ]),
  "",
  0,
  4,
).pipe(Arbitrary.map((body) => `$'${body}'`));

/** Words in every form of quoting, with nothing in them that Bash expands. */
export const quotedWords: Arbitrary.Arbitrary<string> = several(
  several(
    oneOf(ordinary, singleQuoted, doubleQuoted, ansiQuoted, choice(['$"a b"'])),
    "",
    1,
    4,
  ),
  " ",
  1,
  4,
);

const operators = choice([
  "; ",
  "\n",
  " && ",
  " || ",
  " | ",
  " |& ",
  " & ",
  " # it's (\n",
  ' # $(m1) "\n',
  "\\\n; ",
]);
const doubleQuotedText = choice([
  "a",
  " ",
  "'",
  "#",
  ")",
  "}",
  '\\"',
  "\\$",
  "$'",
  "<(",
  "$$",
  ";",
]);

/**
 * Texts that Bash mostly accepts. They only call the marker functions, so a run shows which commands Bash
 * starts from them.
 */
export const harmlessText = (depth: number): Arbitrary.Arbitrary<string> => {
  if (depth === 0)
    return joined([
      choice(markers),
      choice(["", " a", " 'b c'", ' "d"', " e#f", " >&2"]),
    ]);
  const inner = harmlessText(depth - 1);
  const inQuotes = oneOf<string>(
    doubleQuotedText,
    joined([choice(["$("]), inner, choice([")", "\n)", " # )\n)"])]),
    joined([
      choice(["${x:-", "${x-'", "${x:+", "${x#"]),
      choice(["a", "'b'", "$(m1)", "'$(m2)'", '"c"']),
      choice(["}"]),
    ]),
    joined([
      choice(["$(( 1 + "]),
      choice(["2", "(3)", "$(m3)", "'$(m1)'"]),
      choice([" ))"]),
    ]),
  );
  const expansion = oneOf<string>(
    joined([
      choice(["$(", "$( ", "<("]),
      inner,
      choice([")", "\n)", " # )\n)"]),
    ]),
    joined([choice(["$(("]), inner, choice(["); "]), inner, choice([")"])]),
    joined([choice(["${ ", "${| "]), inner, choice(["; }", "\n}"])]),
    joined([
      choice(["${x:-", "${x/a/", "${x#"]),
      choice(["a", "'}'", '"}"', "$(m1)", "$'\\''"]),
      choice(["}"]),
    ]),
    joined([choice(['"']), several(inQuotes, "", 0, 3), choice(['"'])]),
    inner.pipe(
      Arbitrary.map((text) => `\`${text.replace(/[\\`$]/g, "\\$&")}\``),
    ),
  );
  const word = oneOf<string>(
    choice(["a", "'b)'", "\\;", "$'c\\'d'", "x#y", "1"]),
    expansion,
    joined([choice(["a", "''"]), expansion]),
  );
  const simple = joined([
    choice(["", "", "a=1 ", "a=(b #c\n) ", "a[1 + 1]=2 "]),
    choice(markers),
    choice([" ", " \\\n", " >&2 ", " </dev/null ", "\t"]),
    several(word, " ", 0, 3),
  ]);
  const statement = oneOf<string>(
    simple,
    simple,
    joined([choice(["("]), inner, choice([")", ") >&2"])]),
    joined([choice(["{ "]), inner, choice(["; }", "\n}", " # }\n}"])]),
    joined([
      choice(["case x in (x) ", "case x in y) ;; x|z) ", "case x in # )\nx) "]),
      inner,
      choice([" ;; esac", "\nesac"]),
    ]),
    joined([
      choice(["if "]),
      inner,
      choice(["; then "]),
      inner,
      choice(["; fi"]),
    ]),
    joined([
      choice(["for i in a; do ", "for ((i = 0; i < 1; i++)); do "]),
      inner,
      choice(["; done", "\ndone"]),
    ]),
    joined([
      choice([
        "[[ x =~ ^(x|y #z)$ ]] && ",
        "[[ a < b && b > a ]]; ",
        "! ",
        "time -p ",
      ]),
      inner,
    ]),
    joined([
      simple,
      choice([" <<E"]),
      choice(["\n", "; m1\n", " # <<F\n"]),
      several(inQuotes, "", 0, 2).pipe(
        Arbitrary.map((body) => body.replaceAll("\n", " ")),
      ),
      choice(["\nE\nm2", "\nE \nE\nm2"]),
    ]),
    joined([
      simple,
      choice([" <<'E'\nm1 $(m2) it's\nE\nm3", ' <<-"E"\n\tm1 `\n\tE\nm3']),
    ]),
  );
  return joined([statement, operators, statement]);
};
