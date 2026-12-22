/**
 * Reads a text in one or two passes.
 *
 * 1. `readCommands` follows the grammar of Bash 5.3. Where another version, a shell option or broken text
 *    could give another meaning, it calls `doubt` with that place and reads on.
 * 2. `readAnywhere` runs only after a doubt. From the first doubtful command on it reads a command after
 *    every character that could separate two, whatever quotes or brackets surround it.
 *
 * The readers are generators. They hand nested constructs to `run`, which keeps them on the heap.
 */
import { Chunk, Option, Predicate } from "effect";
import { ansiExtent, decodeAnsi } from "./ansiQuote.ts";
import { countedEnd, plainEnd } from "./countedEnd.ts";
import { bracesFor, enclosures } from "./enclosures.ts";
import type { Enclosure } from "./enclosures.ts";
import {
  acceptsArithmetic,
  acceptsAssignment,
  acceptsReservedWord,
  afterRedirect,
  afterWord,
  operatorAt,
} from "./grammar.ts";
import type { Expectation, Operator } from "./grammar.ts";
import { hereDocumentBody } from "./hereDocument.ts";
import {
  derive,
  doubt,
  include,
  nested,
  noFindings,
  originalPosition,
  stepCosts,
} from "./reading.ts";
import type {
  Construct,
  Context,
  Findings,
  Piece,
  Reading,
  Session,
  Source,
  Word,
} from "./reading.ts";
import {
  endsInContinuation,
  isBlank,
  lineEnd,
  operatorCharacters,
  skipBlanks,
  skipContinuations,
  startsBackquote,
  startsExpansion,
  startsFunctionSubstitution,
  startsOperator,
  startsProcess,
} from "./scan.ts";
import type { Closer } from "./scan.ts";
import { Sequence } from "./sequence.ts";
import type { CasePhase } from "./sequence.ts";

/** Reads what starts at a dollar sign or backquote. The answer is the position after it. */
function* readExpansion(
  source: Source,
  position: number,
  context: Context,
  found: Findings,
): Reading<number> {
  const { text } = source;
  if (text[position] === "$") {
    const next = skipContinuations(text, position + 1);
    if (next > position + 1) doubt(source, position);
    if (text[next] === "$") {
      // Bash 3.2 reads the `$(` in `"$$(a)"` as a substitution.
      if (context !== "Plain" && startsExpansion(text, next))
        doubt(source, position);
      return next + 1;
    }
    if (!startsExpansion(text, position)) return position + 1;
  }
  const construct = yield* nested(readConstruct(source, position, context));
  include(found, construct.found);
  return construct.end;
}

/** Lists what Bash expands in text whose quotes mean nothing, such as a here-document body. */
function* readLiteral(
  source: Source,
  from: number,
  limit: number,
  found: Findings,
): Reading<void> {
  const { session, text } = source;
  let position = from;
  while (position < limit) {
    const start = position;
    while (position < limit && !"\\$`".includes(text.charAt(position)))
      position += 1;
    session.stepsLeft -= 1 + (position - start) * stepCosts.skippedCharacter;
    if (position >= limit) break;
    position =
      text[position] === "\\"
        ? position + 2
        : yield* readExpansion(source, position, "Embedded", found);
  }
  if (position > limit + 1) doubt(source, limit);
}

const closingsOf = (
  source: Source,
  enclosure: Enclosure,
): Map<number, Option.Option<number>> => {
  const known = source.closings.get(enclosure);
  if (known !== undefined) return known;
  const closings = new Map<number, Option.Option<number>>();
  source.closings.set(enclosure, closings);
  return closings;
};

/** Reads from `from`, just inside the bracket, to the position of the bracket that closes it. */
function* readEnclosed(
  source: Source,
  from: number,
  enclosure: Enclosure,
  found: Findings,
): Reading<Option.Option<number>> {
  const { session, text } = source;
  const isEvaluated =
    enclosure.kind === "Arithmetic" || enclosure.kind === "Subscript";
  const closings = closingsOf(source, enclosure);
  const open: Array<number> = [from];
  const decoded: Array<DecodedQuote> = [];
  let hasPairedQuotes = false;
  let position = from;
  // Where one unclosed bracket was found, the brackets around it are unclosed too.
  while (position < text.length && !isUnclosed(closings, position)) {
    session.stepsLeft -= 1;
    const character = text.charAt(position);
    if (character === enclosure.close) {
      closings.set(open.pop() ?? from, Option.some(position));
      if (open.length === 0) {
        if (hasPairedQuotes)
          yield* readBetweenPairedQuotes(
            source,
            from,
            position,
            decoded,
            found,
          );
        return Option.some(position);
      }
      position += 1;
    } else if (character === enclosure.opener) {
      position += 1;
      open.push(position);
    } else if (character === "\\") {
      // Bash 3.2 runs the `$(a)` in `((b[\$(a)]))`.
      if (isEvaluated) doubt(source, position);
      position += 2;
    } else if (
      character === "#" &&
      enclosure.kind === "Arithmetic" &&
      !/[\w$]/.test(text[position - 1] ?? "")
    ) {
      // Bash 3.2 skips a comment in arithmetic when it looks for the end.
      doubt(source, position);
      position += 1;
    } else if (character === "'") {
      const close = text.indexOf("'", position + 1);
      const end = close === -1 ? text.length : close + 1;
      if (enclosure.singleQuotes === "Paired") {
        hasPairedQuotes = true;
        // In POSIX mode this quote is an ordinary character, and what follows it may close the bracket.
        if (close === -1 || /["`\\{}()[\]]/.test(text.slice(position, end)))
          doubt(source, position);
      }
      position = end;
    } else if (character === '"') {
      const { end, value } = yield* readDoubleQuotes(
        source,
        position + 1,
        found,
      );
      const hasEscapes = value.length < end - position - 2;
      if (isEvaluated && hasEscapes) doubt(source, position);
      position = end;
    } else if (
      character === "$" &&
      text[skipContinuations(text, position + 1)] === "'"
    ) {
      const body = skipContinuations(text, position + 1) + 1;
      const { close, end } = ansiExtent(text, body);
      if (enclosure.singleQuotes === "Paired") {
        if (text.slice(body, close).includes("\\'")) doubt(source, position);
        hasPairedQuotes = true;
        const value = decodeAnsi(text.slice(body, close));
        if (/[$`\\]/.test(value))
          decoded.push({ from: position, end, text: value });
      }
      position = end;
    } else if (character === "$" || character === "`") {
      const end = yield* readExpansion(
        source,
        position,
        enclosure.context,
        found,
      );
      if (hidesBrackets(text, position, end, enclosure))
        doubt(source, position);
      position = end;
    } else if (startsProcess(text, position) && enclosure.runsProcesses) {
      const construct = yield* nested(
        readConstruct(source, position, enclosure.context),
      );
      include(found, construct.found);
      if (hidesBrackets(text, position, construct.end, enclosure))
        doubt(source, position);
      position = construct.end;
    } else if (
      startsProcess(text, position) &&
      enclosure.kind === "Arithmetic"
    ) {
      // `1<(2)` compares numbers, but some versions run the `<(a)` in `((b[<(a)]))`.
      doubt(source, position);
      position += 1;
    } else {
      position += 1;
    }
  }
  for (const start of open) closings.set(start, Option.none());
  return Option.none();
}

/** Whether `case` stands in the text here. Only few texts hold it at all, so few are searched. */
const holdsCase = (source: Source, from: number, end: number): boolean => {
  if (!source.hasCase) return false;
  source.session.stepsLeft -= (end - from) * stepCosts.searchedCharacter;
  return /\bcase\b/.test(source.text.slice(from, end));
};

const isUnclosed = (
  closings: Map<number, Option.Option<number>>,
  position: number,
): boolean => {
  const known = closings.get(position);
  return known !== undefined && Option.isNone(known);
};

const longestPlainExpansion = 100;
const plainSubscript = /^[!#]?\w+\[[^()[\]{}'"`\\]*\]/;

/**
 * Whether Bash may count a bracket or quote inside the expansion here in the enclosure around it. That
 * happens to `${...}` in other brackets, and in Bash 3.2 to `$[...]` and `<(...)` in `${...}`.
 */
const hidesBrackets = (
  text: string,
  position: number,
  end: number,
  enclosure: Enclosure,
): boolean => {
  const bracket =
    text[position] === "$"
      ? text[skipContinuations(text, position + 1)]
      : text[position];
  if (!(enclosure.kind === "Parameter" ? "[<>" : "{").includes(bracket ?? " "))
    return false;
  const inside = text.slice(
    position + 2,
    Math.min(end - 1, position + longestPlainExpansion),
  );
  return (
    end - position > longestPlainExpansion ||
    /[()[\]{}'"`\\]/.test(inside.replace(plainSubscript, ""))
  );
};

interface DecodedQuote extends Piece {
  readonly end: number;
}

/** A command can begin only after one of these, or at the start of a text. */
const separators = "\n;&|()`{}";

/**
 * Bash finds the end of `"${x:-'...'}"` with its quotes paired and then expands it with the quotes as
 * plain characters. This is that second look. Bash also decodes any `$'...'` first, so one that gives a
 * character such as `$` is in doubt, and what it gives is read together with the rest of its command.
 */
function* readBetweenPairedQuotes(
  source: Source,
  from: number,
  end: number,
  decoded: ReadonlyArray<DecodedQuote>,
  found: Findings,
): Reading<void> {
  yield* readLiteral(source, from, end, found);
  let position = from;
  for (const quote of decoded) {
    if (quote.from < position) continue;
    doubt(source, quote.from);
    position = quote.end;
    while (position < end && !separators.includes(source.text.charAt(position)))
      position += 1;
    derive(
      source,
      [
        quote,
        { text: source.text.slice(quote.end, position), from: quote.end },
      ],
      position,
    );
  }
}

/** Reads a bracket that only counts when it closes. `found` gains nothing when it does not. */
function* readBracket(
  source: Source,
  from: number,
  enclosure: Enclosure,
  found: Findings,
): Reading<Option.Option<number>> {
  const inner = noFindings();
  const close = yield* readEnclosed(source, from, enclosure, inner);
  if (Option.isSome(close)) include(found, inner);
  return Option.map(close, (position) => position + 1);
}

/**
 * Reads `((...))` from inside its second bracket. Like Bash, it takes the text for arithmetic only when the
 * two closing brackets touch. Bash then counts the brackets once more in a simpler way, and runs the inside as
 * commands if they do not match. So where a simple count disagrees, or the inside is in doubt, all of it is.
 * Bash 5.3 counts in its own spelling of the inside, where a `case` pattern `(a)` has lost its first bracket.
 */
function* readArithmetic(
  source: Source,
  from: number,
): Reading<Option.Option<Construct>> {
  const { text } = source;
  const touchesBracket = (close: number) => text[close + 1] === ")";
  const known = closingsOf(source, enclosures.arithmetic).get(from);
  const found = noFindings();
  const close =
    known !== undefined && !Option.exists(known, touchesBracket)
      ? Option.none()
      : yield* readEnclosed(source, from, enclosures.arithmetic, found);
  return Option.map(Option.filter(close, touchesBracket), (position) => {
    const { doubtfulFrom } = source.session;
    const isCertain =
      Option.contains(plainEnd(source, from, "Brackets"), position + 1) &&
      Option.contains(plainEnd(source, from, "Quotes"), position + 1) &&
      !holdsCase(source, from, position) &&
      !(
        doubtfulFrom >= originalPosition(source, from) &&
        doubtfulFrom <= originalPosition(source, position)
      );
    if (!isCertain) doubt(source, from);
    return { end: position + 2, found };
  });
}

function* readConstruct(
  source: Source,
  from: number,
  context: Context,
): Reading<Construct> {
  const constructs = source.constructs[context];
  const known = constructs.get(from);
  if (known !== undefined) return known;
  source.session.stepsLeft -= stepCosts.construct;
  const construct = yield* readNewConstruct(source, from, context);
  constructs.set(from, construct);
  return construct;
}

function* readNewConstruct(
  source: Source,
  from: number,
  context: Context,
): Reading<Construct> {
  const { text } = source;
  if (text[from] === "`") return yield* readBackquotes(source, from, context);
  const bracket = skipContinuations(text, from + 1);
  const inside = bracket + 1;
  if (text[bracket] === "{") return yield* readBraces(source, inside, context);
  if (text[bracket] === "[") {
    const found = noFindings();
    const end = yield* readBracket(
      source,
      inside,
      enclosures.oldArithmetic,
      found,
    );
    if (Option.isNone(end)) doubt(source, from);
    return { end: Option.getOrElse(end, () => inside), found };
  }
  const second = skipContinuations(text, inside);
  if (text[from] === "$" && text[second] === "(") {
    const arithmetic = yield* readArithmetic(source, second + 1);
    if (Option.isSome(arithmetic)) return arithmetic.value;
  }
  const substitution = yield* readCommands(source, inside, ")");
  compareEnds(
    source,
    substitution.end,
    countedEnd(source, inside, context !== "Plain"),
  );
  return substitution;
}

/** Records a doubt when older versions of Bash end a construct elsewhere. Where they find no end, they stop. */
const compareEnds = (
  source: Source,
  end: number,
  olderEnd: Option.Option<number>,
): void => {
  if (Option.isSome(olderEnd) && olderEnd.value !== end)
    doubt(source, Math.min(end, olderEnd.value) - 1);
};

function* readBraces(
  source: Source,
  from: number,
  context: Context,
): Reading<Construct> {
  const { text } = source;
  const first = skipContinuations(text, from);
  if (startsFunctionSubstitution(text, from)) {
    const substitution = yield* readCommands(
      source,
      text[first] === "|" ? first + 1 : first,
      "}",
    );
    const olderBraces =
      context === "Plain" ? enclosures.braces : enclosures.quotedBraces;
    compareEnds(
      source,
      substitution.end,
      yield* readBracket(source, from, olderBraces, noFindings()),
    );
    return substitution;
  }
  const found = noFindings();
  const close = yield* readEnclosed(
    source,
    from,
    bracesFor(text, first, context),
    found,
  );
  if (Option.isNone(close)) doubt(source, from);
  return {
    end: Option.match(close, {
      onNone: () => text.length,
      onSome: (position) => position + 1,
    }),
    found,
  };
}

function* readBackquotes(
  source: Source,
  from: number,
  context: Context,
): Reading<Construct> {
  const { session, text } = source;
  const pieces: Array<Piece> = [];
  let pieceStart = from + 1;
  let position = from + 1;
  while (position < text.length && text[position] !== "`") {
    session.stepsLeft -= 1;
    if (text[position] !== "\\") {
      position += 1;
      continue;
    }
    const escaped = text[position + 1];
    const isContinuation = escaped === "\n";
    // In POSIX mode Bash undoes `\"` here as well.
    if (escaped === '"' && context === "Embedded") doubt(source, position);
    if (
      isContinuation ||
      escaped === "$" ||
      escaped === "`" ||
      escaped === "\\" ||
      (escaped === '"' && context === "Quoted")
    ) {
      pieces.push({ text: text.slice(pieceStart, position), from: pieceStart });
      pieceStart = position + (isContinuation ? 2 : 1);
    }
    position += 2;
  }
  const close = Math.min(position, text.length);
  pieces.push({ text: text.slice(pieceStart, close), from: pieceStart });
  const { found } = yield* readCommands(
    derive(source, pieces, close),
    0,
    undefined,
  );
  return { end: Math.min(close + 1, text.length), found };
}

function* readDoubleQuotes(
  source: Source,
  from: number,
  found: Findings,
): Reading<{ readonly end: number; readonly value: string }> {
  const { session, text } = source;
  let value = "";
  let pending = from;
  let position = from;
  while (position < text.length) {
    session.stepsLeft -= 1;
    const character = text[position];
    if (character === '"')
      return {
        end: position + 1,
        value: value + text.slice(pending, position),
      };
    if (character === "\\") {
      const escaped = text[position + 1];
      if (
        escaped === "$" ||
        escaped === "`" ||
        escaped === '"' ||
        escaped === "\\"
      ) {
        value += text.slice(pending, position);
        pending = position + 1;
        position += 2;
      } else if (escaped === "\n") {
        value += text.slice(pending, position);
        position += 2;
        pending = position;
      } else {
        position += 1;
      }
    } else if (character === "$" || character === "`") {
      position = yield* readExpansion(source, position, "Quoted", found);
    } else {
      position += 1;
    }
  }
  return { end: text.length, value: value + text.slice(pending) };
}

/**
 * What a word may contain beyond the ordinary, given where it stands. `LaterAssignment` follows a
 * redirection, another assignment or a word such as `time`. `Anywhere` is for doubtful text.
 */
type Role =
  | "Argument"
  | "Assignment"
  | "LaterAssignment"
  | "Declaration"
  | "ArrayElement"
  | "TestOperand"
  | "TestPattern"
  | "Anywhere";

const name = /[A-Za-z_][A-Za-z0-9_]*/y;
/** A name that Bash 3.2 accepts, or one that a line break splits. */
const unusualName = /(?:[A-Za-z0-9_\u0080-\uffff]|\\\n)+(?:\[|\+?=)/y;
const separatorInside = /[#;&|<>\n]/;
const quoteOrBracketInside = /['\\()]/;

/** Reads `name=`, `name[...]=` and `name=(...)`, whose brackets do not separate commands. */
function* readAssignmentStart(
  source: Source,
  from: number,
  role: Role,
  found: Findings,
): Reading<{
  readonly end: number;
  readonly assigns: boolean;
  readonly isPlain: boolean;
}> {
  const { text } = source;
  const nothing = { end: from, assigns: false, isPlain: true };
  if (role === "ArrayElement") {
    if (text[from] !== "[") return nothing;
    const end = yield* readBracket(
      source,
      from + 1,
      enclosures.subscript,
      found,
    );
    if (Option.exists(end, (end) => /[()]/.test(text.slice(from, end))))
      doubt(source, from);
    return Option.match(end, {
      onNone: () => nothing,
      onSome: (end) => ({ end, assigns: false, isPlain: false }),
    });
  }
  const mayAssign = role === "Assignment" || role === "LaterAssignment";
  if (!mayAssign && role !== "Declaration") return nothing;
  name.lastIndex = from;
  unusualName.lastIndex = from;
  let end = from + (name.exec(text)?.[0].length ?? 0);
  if (!"[+=".includes(text[end] ?? " ") && unusualName.test(text))
    doubt(source, from);
  if (end === from) return nothing;
  let isPlain = true;
  if (mayAssign && text[end] === "[") {
    const afterSubscript = yield* readBracket(
      source,
      end + 1,
      enclosures.subscript,
      found,
    );
    if (Option.isNone(afterSubscript)) return nothing;
    // Bash 3.2 knows `a[...]=` only at the start of a command, and not after `! time if`.
    const subscript = text.slice(end, afterSubscript.value);
    const isDoubtful =
      separatorInside.test(subscript) ||
      (role === "LaterAssignment" && quoteOrBracketInside.test(subscript));
    if (isDoubtful) doubt(source, from);
    end = afterSubscript.value;
    isPlain = false;
  }
  if (text.startsWith("+=", end)) end += 2;
  else if (text[end] === "=") end += 1;
  else return { end, assigns: false, isPlain };
  if (text[end] !== "(") {
    if (text[skipContinuations(text, end)] === "(") doubt(source, from);
    return { end, assigns: true, isPlain };
  }
  const inner = noFindings();
  const afterArray = yield* readArray(source, end + 1, inner);
  if (Option.isNone(afterArray)) return { end, assigns: true, isPlain };
  include(found, inner);
  return { end: afterArray.value, assigns: true, isPlain: false };
}

/** After an operator inside `name=(`, Bash drops all that is open and starts afresh on the next line. */
function* readArray(
  source: Source,
  from: number,
  found: Findings,
): Reading<Option.Option<number>> {
  const { session, text } = source;
  let position = from;
  while (position < text.length) {
    session.stepsLeft -= 1;
    position = skipBlanks(text, position);
    if (text[position] === ")") return Option.some(position + 1);
    if (text[position] === "\n") position += 1;
    else if (text[position] === "#") position = lineEnd(text, position);
    else if (position < text.length) {
      if (startsOperator(text, position)) break;
      position = (yield* readWord(source, position, "ArrayElement", found)).end;
    }
  }
  doubt(source, position);
  return Option.none();
}

const patternPrefixes = "?*+@!";

/** Whether the bracket here belongs to the word, as in `@(a|b)` and after `=~`. */
const startsPattern = (
  source: Source,
  from: number,
  position: number,
  role: Role,
  before: string | undefined,
) => {
  if (role === "TestPattern") return true;
  if (
    role === "Anywhere" ||
    before === undefined ||
    !patternPrefixes.includes(before)
  )
    return false;
  const startsCommand = role === "Assignment" || role === "LaterAssignment";
  const isFunction =
    startsCommand && source.text[skipBlanks(source.text, position + 1)] === ")";
  if (
    !isFunction &&
    (!startsCommand || before !== "!" || position !== from + 1)
  )
    return true;
  // With `extglob` this is a pattern. Without it `!(a)` is a negated group, and `a+()` defines a function.
  doubt(source, position);
  return false;
};

function* readWord(
  source: Source,
  from: number,
  role: Role,
  found: Findings,
): Reading<Word> {
  const { session, text } = source;
  const start = yield* readAssignmentStart(source, from, role, found);
  let value = "";
  let pending = from;
  let position = start.end;
  let isQuoted = false;
  let isPlain = start.isPlain;
  let before = position > from ? text[position - 1] : undefined;

  const takePending = () => {
    value += text.slice(pending, position);
  };

  while (position < text.length) {
    session.stepsLeft -= 1;
    const character = text.charAt(position);
    if (
      isBlank(character) &&
      !(role === "Anywhere" && isInnerReturn(text, position))
    )
      break;
    if (
      role === "Anywhere" &&
      position > from &&
      startsBackquote(text, position)
    )
      break;
    if (
      role === "Anywhere" &&
      position > from &&
      (character === "'" || character === '"')
    ) {
      takePending();
      const rest = yield* nested(readWordAnywhere(source, position, found));
      value += rest.value;
      position = rest.end;
      pending = position;
      isQuoted = true;
      break;
    }
    if (character === "\\") {
      takePending();
      if (position + 1 === text.length) {
        // Bash 3.2 runs `a` for `a\` at the very end, and later versions keep the backslash.
        if (position > from) doubt(source, position);
        pending =
          role === "Anywhere" && position > from ? position + 1 : position;
        position += 1;
        break;
      }
      if (text[position + 1] === "\n") {
        position += 2;
        pending = position;
        continue;
      }
      pending = position + 1;
      position += 2;
      isQuoted = true;
      before = undefined;
    } else if (character === "'") {
      takePending();
      const close = text.indexOf("'", position + 1);
      value += text.slice(position + 1, close === -1 ? text.length : close);
      position = close === -1 ? text.length : close + 1;
      pending = position;
      isQuoted = true;
      before = undefined;
    } else if (character === '"') {
      takePending();
      const quotes = yield* readDoubleQuotes(source, position + 1, found);
      value += quotes.value;
      position = quotes.end;
      pending = position;
      isQuoted = true;
      before = undefined;
    } else if (
      character === "$" &&
      text[skipContinuations(text, position + 1)] === "'"
    ) {
      takePending();
      const body = skipContinuations(text, position + 1) + 1;
      const { close, end } = ansiExtent(text, body);
      value += decodeAnsi(text.slice(body, close));
      position = end;
      pending = position;
      isQuoted = true;
      before = undefined;
    } else if (
      character === "$" &&
      text[skipContinuations(text, position + 1)] === '"'
    ) {
      takePending();
      position = skipContinuations(text, position + 1);
      pending = position;
    } else if (character === "$" || character === "`") {
      const end = yield* readExpansion(source, position, "Plain", found);
      isPlain &&= end === position + 1;
      before = end === position + 1 ? character : undefined;
      position = end;
    } else if (startsProcess(text, position)) {
      const construct = yield* nested(readConstruct(source, position, "Plain"));
      include(found, construct.found);
      position = construct.end;
      isPlain = false;
      before = undefined;
    } else if (
      character === "(" &&
      startsPattern(source, from, position, role, before)
    ) {
      const end = yield* readBracket(
        source,
        position + 1,
        enclosures.pattern,
        found,
      );
      if (Option.isNone(end)) break;
      position = end.value;
      isPlain = false;
      before = undefined;
    } else if (
      operatorCharacters.includes(character) &&
      !(character === "|" && role === "TestPattern")
    ) {
      break;
    } else {
      position += 1;
      before = character;
    }
  }
  takePending();
  return {
    end: position,
    value,
    bare: isQuoted || !isPlain ? Option.none() : Option.some(value),
    isQuoted,
    assigns: start.assigns,
  };
}

/** Reads a word of doubtful text. Many starts lead to the same quote, so each tail is read only once. */
function* readWordAnywhere(
  source: Source,
  from: number,
  found: Findings,
): Reading<Word> {
  const known = source.words.get(from);
  if (known !== undefined) return known;
  const word: Word = yield* readWord(source, from, "Anywhere", found);
  source.words.set(from, word);
  return word;
}

/** Whether a word goes on after the carriage return here, as it does for Bash on Unix. */
const isInnerReturn = (text: string, position: number): boolean =>
  text[position] === "\r" &&
  !" \t\r\n;&|()<>".includes(text[position + 1] ?? "\n");

/**
 * Reads `[[ ... ]]`, where `<`, `>`, `&&` and brackets are part of the expression. Gives none when the text
 * cannot be a complete test, so that it is read as ordinary commands.
 */
function* readTest(
  source: Source,
  from: number,
  words: Array<string>,
  found: Findings,
): Reading<Option.Option<number>> {
  const { session, text } = source;
  let position = from;
  let mayBreakLine = true;
  let expectsPattern = false;
  while (position < text.length && from >= source.noTestBefore) {
    session.stepsLeft -= 1;
    position = skipBlanks(text, position);
    if (position >= text.length) break;
    const character = text.charAt(position);
    if (character === "#") {
      position = lineEnd(text, position);
      continue;
    }
    if (character === "\n") {
      if (!mayBreakLine) break;
      position += 1;
      continue;
    }
    if (
      startsOperator(text, position) &&
      !(expectsPattern && character === "(")
    ) {
      const isConnective =
        text.startsWith("&&", position) || text.startsWith("||", position);
      const isComparison =
        (character === "<" || character === ">") &&
        !"<>&|(".includes(text[position + 1] ?? "<");
      if (
        !isConnective &&
        !isComparison &&
        character !== "(" &&
        character !== ")"
      )
        break;
      words.push(isConnective ? text.slice(position, position + 2) : character);
      position += isConnective ? 2 : 1;
      mayBreakLine = isConnective || character === "(";
      expectsPattern = false;
      continue;
    }
    const word: Word = yield* readWord(
      source,
      position,
      expectsPattern ? "TestPattern" : "TestOperand",
      found,
    );
    words.push(word.value);
    position = word.end;
    if (Option.contains(word.bare, "]]")) return Option.some(position);
    expectsPattern = Option.contains(word.bare, "=~");
    mayBreakLine = false;
  }
  source.noTestBefore = Math.max(source.noTestBefore, position);
  doubt(source, from);
  return Option.none();
}

const arithmeticTest = /^-(?:eq|ne|lt|le|gt|ge|v)$/;

/** Whether `[[` evaluates an operand such as `'a[$(b)]'` once more, which runs what it contains. */
const evaluatesSubscript = (words: ReadonlyArray<string>): boolean =>
  words.some(
    (word) => word.length <= longestName && arithmeticTest.test(word),
  ) && words.some((word) => word.includes("["));

const descriptorPrefix = /^(?:[0-9]+|\{[A-Za-z_][A-Za-z0-9_]*(?:\[.+\])?\})$/;
const highestDescriptor = 2 ** 31 - 1;
const descriptorTarget = /^(?:[0-9]+-?|-)$/;

const isDescriptorPrefix = (word: Word, text: string): boolean =>
  (text[word.end] === "<" || text[word.end] === ">") &&
  Option.exists(
    word.bare,
    (bare) =>
      descriptorPrefix.test(bare) &&
      (bare.startsWith("{") || Number(bare) <= highestDescriptor),
  );

/**
 * Reads commands up to the closing bracket of the substitution they stand in, or to the end of the text.
 */
export function* readCommands(
  source: Source,
  from: number,
  closer: Closer | undefined,
  found: Findings = noFindings(),
): Reading<Construct> {
  const { session, text } = source;
  const sequence = new Sequence(source, found);
  let position = from;
  let isClosed = false;

  while (!isClosed) {
    session.stepsLeft -= 1;
    position = skipBlanks(text, position);
    if (position >= text.length) break;
    if (text[position] === "#") {
      position = lineEnd(text, position);
      continue;
    }
    if (!startsOperator(text, position)) {
      const isFunctionEnd =
        closer === "}" &&
        text[position] === "}" &&
        !sequence.isInGroup &&
        acceptsReservedWord(sequence.expectation);
      if (isFunctionEnd) {
        source.functionEnds.add(position);
        sequence.endDraft(position);
        position += 1;
        isClosed = true;
      } else {
        position = yield* readCommandWord(sequence, position);
      }
      continue;
    }

    const { end, operator } = Option.getOrThrow(operatorAt(text, position));
    // oxlint-disable-next-line anti-slop/no-manual-tag-comparison -- some cases `yield*`, so as Match handlers each would be a generator of its own
    switch (operator._tag) {
      case "Separator": {
        sequence.separate(position);
        position =
          text[position] === "\n"
            ? yield* readHereDocuments(source, end, closer, found)
            : end;
        break;
      }
      case "ClauseEnd": {
        if (sequence.casePhase === "Body") sequence.casePhase = "ClauseStart";
        sequence.separate(position);
        position = end;
        break;
      }
      case "OpenParen": {
        position = yield* readOpenParen(sequence, position, end);
        break;
      }
      case "CloseParen": {
        if (
          sequence.casePhase === "ClauseStart" ||
          sequence.casePhase === "Pattern"
        ) {
          sequence.casePhase = "Body";
          sequence.separate(position);
        } else if (sequence.isInParens) {
          sequence.closeGroup(position, "Paren");
        } else {
          sequence.separate(position);
          isClosed = closer === ")";
        }
        position = end;
        break;
      }
      case "Redirect":
      case "Duplicate":
      case "HereDocument": {
        position = yield* readRedirect(
          sequence,
          position,
          operator,
          end,
          "Argument",
        );
        sequence.expectation = afterRedirect(sequence.expectation);
        break;
      }
    }
  }

  sequence.finish(position);
  if (Chunk.isNonEmpty(found.hereDocuments)) {
    // After `$(a <<E)` Bash 5.3 takes the next lines for the body, and Bash 3.2 runs them.
    if (isClosed) doubt(source, position);
    else found.hereDocuments = Chunk.empty();
  }
  return { end: Math.min(position, text.length), found };
}

type Redirection = Extract<
  Operator,
  { readonly _tag: "Redirect" | "Duplicate" | "HereDocument" }
>;

const isRedirection = Predicate.or(
  Predicate.or(Predicate.isTagged("Redirect"), Predicate.isTagged("Duplicate")),
  Predicate.isTagged("HereDocument"),
);

const doubtfulDelimiter = /[$`()<>\\\r\n]/;

/** Reads an operator such as `>` with its target. The answer is the position after both. */
function* readRedirect(
  sequence: Sequence,
  start: number,
  operator: Redirection,
  end: number,
  role: Role,
): Reading<number> {
  const { found, source } = sequence;
  const { session, text } = source;
  session.stepsLeft -= stepCosts.redirection;
  sequence.draft(start);
  const from = skipBlanks(text, end);
  // `>&-` closes a descriptor and takes no target, so `>&-a` runs `a`.
  if (Predicate.isTagged(operator, "Duplicate") && text[from] === "-")
    return from + 1;
  const hasTarget =
    from < text.length && !startsOperator(text, from) && text[from] !== "#";
  if (!hasTarget) {
    if (!Predicate.isTagged(operator, "HereDocument") && operator.writes)
      sequence.writeToFile(start);
    return from;
  }
  if (!Predicate.isTagged(operator, "HereDocument")) {
    const target = yield* readWord(source, from, role, found);
    const isDescriptor =
      Predicate.isTagged(operator, "Duplicate") &&
      descriptorTarget.test(target.value);
    if (operator.writes && !isDescriptor) sequence.writeToFile(start);
    return target.end;
  }
  const target: Word = yield* readWord(source, from, role, noFindings());
  let afterReturns = target.end;
  while (text[afterReturns] === "\r") afterReturns += 1;
  if (doubtfulDelimiter.test(target.value)) doubt(source, from);
  found.hereDocuments = Chunk.append(found.hereDocuments, {
    delimiter: target.value,
    carriageReturns: text.slice(target.end, afterReturns),
    expands: !target.isQuoted,
    stripsTabs: operator.stripsTabs,
  });
  return target.end;
}

/** Reads the bodies that begin with the line at `from`. The answer is where commands go on. */
function* readHereDocuments(
  source: Source,
  from: number,
  closer: Closer | undefined,
  found: Findings,
): Reading<number> {
  const { hereDocuments } = found;
  found.hereDocuments = Chunk.empty();
  let position = from;
  for (const hereDocument of hereDocuments) {
    const { end, lines, next } = hereDocumentBody(
      source,
      hereDocument,
      position,
      closer,
    );
    if (hereDocument.expands) {
      const body = lines.some((line) => /[$`]/.test(line.text))
        ? derive(source, lines, end)
        : undefined;
      if (body === undefined) yield* readLiteral(source, position, end, found);
      else yield* readLiteral(body, 0, body.text.length, found);
    }
    position = next;
  }
  return position;
}

function* readOpenParen(
  sequence: Sequence,
  position: number,
  end: number,
): Reading<number> {
  const { source } = sequence;
  if (
    sequence.casePhase === "ClauseStart" ||
    sequence.casePhase === "Pattern"
  ) {
    sequence.casePhase = "Pattern";
    sequence.separate(position);
    return end;
  }
  const second = skipContinuations(source.text, end);
  if (source.text[second] === "(" && acceptsArithmetic(sequence.expectation)) {
    const arithmetic = yield* readArithmetic(source, second + 1);
    if (Option.isSome(arithmetic)) {
      sequence.separate(position);
      include(sequence.found, arithmetic.value.found);
      return arithmetic.value.end;
    }
    // Bash has then taken all lines up to the closing bracket, and here-documents start after them.
    if (source.hasHereDocument) doubt(source, second);
  }
  // Bash 3.2 takes `a=b=(c)` for an assignment.
  if (source.text[position - 1] === "=") doubt(source, position);
  sequence.openGroup(position, "Paren");
  return end;
}

/** Settings that change how Bash reads the text after them. */
const readingOption =
  /^(?:(?:--)?posix|expand_aliases|histexpand|compat[0-9]+|(?:POSIXLY_CORRECT|BASH_COMPAT)(?:=.*)?)$/s;

/** Words of nested substitutions can be as long as the text, so only short ones are searched. */
const longestName = 100;

const setsReadingOption = (
  words: ReadonlyArray<string>,
  word: string,
): boolean =>
  word.length <= longestName &&
  (readingOption.test(word) ||
    (words[0] === "set" && /^-[a-zA-Z]*H/.test(word)));

function* readCommandWord(
  sequence: Sequence,
  position: number,
): Reading<number> {
  const { casePhase, expectation, found, source } = sequence;
  const role = roleOf(expectation);
  const isWaiting = Chunk.isNonEmpty(found.hereDocuments);
  const word = yield* readWord(source, position, role, found);
  if (isDescriptorPrefix(word, source.text)) {
    sequence.draft(position);
    return word.end;
  }

  const bare = Option.getOrUndefined(word.bare);
  const isReserved = acceptsReservedWord(expectation);
  const keyword = isReserved ? bare : undefined;

  if (casePhase !== undefined && casePhase !== "Body") {
    readCaseWord(sequence, casePhase, bare);
  } else if (keyword === "{") {
    sequence.openGroup(position, "Brace");
  } else if (keyword === "}") {
    if (sequence.isInBraces) sequence.closeGroup(position, "Brace");
    else sequence.separate(position);
  } else {
    sequence.addKeyword(keyword);
    if (keyword === "coproc") doubt(source, position);
    if (keyword === "case") {
      sequence.openCase();
      sequence.expectation = "Argument";
    } else {
      if (keyword === "esac" && casePhase !== undefined) sequence.closeCase();
      sequence.expectation = afterWord(expectation)(word.bare, word.assigns);
    }
  }

  if (bare === "{" || bare === "}") {
    sequence.endDraft(position);
    return word.end;
  }
  const { words } = sequence.draft(position);
  words.push(word.value);
  if (setsReadingOption(words, word.value)) doubt(source, position);
  // Bash may take `[[` for an argument after `coproc` or the options of `time`.
  if (keyword === "[[" && expectation !== "Command") doubt(source, position);
  const end =
    keyword === "[["
      ? yield* readTestWords(sequence, word.end, words)
      : word.end;
  // Bash starts the body of a here-document that waits at a new line inside `a=(...)` or `[[ ... ]]`.
  const mayHoldBody = isWaiting && (word.assigns || keyword === "[[");
  if (mayHoldBody && source.text.slice(position, end).includes("\n"))
    doubt(source, position);
  return end;
}

const roleOf = (expectation: Expectation): Role => {
  if (expectation === "Command") return "Assignment";
  if (acceptsAssignment(expectation)) return "LaterAssignment";
  return expectation === "Declaration" ? "Declaration" : "Argument";
};

function* readTestWords(
  sequence: Sequence,
  from: number,
  words: Array<string>,
): Reading<number> {
  const { found, source } = sequence;
  const testWords: Array<string> = [];
  const testFound = noFindings();
  const end = yield* readTest(source, from, testWords, testFound);
  if (Option.isNone(end)) return from;
  for (const testWord of testWords) words.push(testWord);
  include(found, testFound);
  if (evaluatesSubscript(testWords)) doubt(source, from);
  sequence.expectation = "Command";
  return end.value;
}

function readCaseWord(
  sequence: Sequence,
  phase: Exclude<CasePhase, "Body">,
  bare: string | undefined,
): void {
  if (phase === "Subject") {
    sequence.casePhase = "In";
  } else if (phase === "In" && bare === "in") {
    sequence.casePhase = "ClauseStart";
  } else if (phase === "In" || (phase === "ClauseStart" && bare === "esac")) {
    if (bare === "esac") sequence.addKeyword(bare);
    sequence.closeCase();
    sequence.expectation = phase === "In" ? "Argument" : "Command";
  } else {
    sequence.casePhase = "Pattern";
  }
}

/**
 * Whether a command could begin after the separator here, whatever surrounds it. Before the doubt, a bracket
 * that touches a sign does not count: it may stand in the quotes of the command that has to be read again.
 */
const separatesCommands = (
  text: string,
  position: number,
  isPastDoubt: boolean,
): boolean => {
  const character = text.charAt(position);
  if (!separators.includes(character)) return false;
  if (character === "{" || character === "}")
    return isPastDoubt
      ? /[\s|<>]/.test(text[skipContinuations(text, position + 1)] ?? "")
      : /[\s|]/.test(text[position + 1] ?? "");
  if (character !== "\n" || !endsInContinuation(text, 0, position)) return true;
  // After a backslash, a line break only ends a comment.
  return text
    .slice(text.lastIndexOf("\n", position - 1) + 1, position)
    .includes("#");
};

/**
 * Reads a command after every separator, whatever quotes and brackets seem to surround it. Bash starts no
 * command anywhere else, so this finds the commands of every other meaning that the text may have.
 */
export function* readAnywhere(
  session: Session,
  found: Findings,
): Reading<void> {
  for (const source of session.sources) {
    let start = 0;
    for (let index = 0; index < source.text.length; index++) {
      const next = index + 1;
      const isPastDoubt = originalPosition(source, next) > session.doubtfulFrom;
      if (
        !separatesCommands(source.text, index, isPastDoubt) ||
        source.functionEnds.has(index)
      )
        continue;
      // The command in which the doubt begins is read again as well.
      if (isPastDoubt) yield* nested(readAnywhereFrom(source, start, found));
      start = next;
    }
    yield* nested(readAnywhereFrom(source, start, found));
  }
}

/** Whether the text here follows the `&` of `>&` or `<&`. After an escaped sign, that `&` ends a command. */
const followsDuplicate = (text: string, position: number): boolean =>
  /(?:^|[^\\])[<>]&$/.test(text.slice(Math.max(position - 3, 0), position));

function* readAnywhereFrom(
  source: Source,
  from: number,
  found: Findings,
): Reading<void> {
  const { session, text } = source;
  const sequence = new Sequence(source, found);
  session.stepsLeft -= stepCosts.command;
  let position = from;
  let wordEnd = -1;
  let mayCloseBackquotes = true;
  while (true) {
    session.stepsLeft -= 1;
    if (isBlank(text[position]) && !isInnerReturn(text, position)) {
      position += 1;
      continue;
    }
    if (text[position] === "\\" && text[position + 1] === "\n") {
      position += 2;
      continue;
    }
    if (
      position >= text.length ||
      text[position] === "#" ||
      source.functionEnds.has(position)
    )
      break;
    if (startsOperator(text, position)) {
      const { end, operator } = Option.getOrThrow(operatorAt(text, position));
      if (!isRedirection(operator)) break;
      position = yield* readRedirect(
        sequence,
        position,
        operator,
        end,
        "Anywhere",
      );
      continue;
    }
    if (mayCloseBackquotes && startsBackquote(text, position)) {
      // This backquote may end the command or begin an expansion in it. The later ones come in pairs.
      sequence.branchDraft(position);
      mayCloseBackquotes = false;
    }
    const word: Word = yield* readWordAnywhere(source, position, found);
    if (Option.contains(word.bare, "{") || Option.contains(word.bare, "}"))
      break;
    const { words } = sequence.draft(position);
    // No program has a carriage return in its name, but such a word may be the rest of `a=(b)`.
    const isRest =
      words.length === 0 &&
      word.value.length <= longestName &&
      /^[^=]*\r/.test(word.value);
    // The `1` of `>&1 a` is no program, but `a` may be one.
    const isTarget =
      wordEnd < 0 &&
      followsDuplicate(text, from) &&
      descriptorTarget.test(word.value);
    if (position === wordEnd) words.push((words.pop() ?? "") + word.value);
    else if (!isRest && !isTarget && !isDescriptorPrefix(word, text))
      words.push(word.value);
    position = word.end;
    wordEnd = position;
  }
  sequence.endDraft(position);
}
