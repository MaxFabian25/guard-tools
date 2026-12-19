import { Option } from "effect";
import { ansiExtent } from "./ansiQuote.ts";
import { stepCosts } from "./reading.ts";
import type { Source } from "./reading.ts";
import { lineEnd } from "./scan.ts";

const doubleQuote = -1;

/**
 * Where Bash 3.2, which macOS ships, ends the substitution whose inside starts at `from`. It counts round
 * brackets outside quotes, and knows neither `case` patterns nor here-documents. Nor does it know comments
 * when the substitution stands between double quotes.
 */
export const countedEnd = (
  source: Source,
  from: number,
  isQuoted: boolean,
): Option.Option<number> => {
  const { session, text } = source;
  /** The round brackets that are open, as the positions after them, and the double quotes among them. */
  const open: Array<number> = [from];
  let quotes = isQuoted ? 1 : 0;
  let position = from;
  while (position < text.length) {
    session.stepsLeft -= 1;
    const innermost = open[open.length - 1] ?? from;
    const known =
      source.countedEnds[quotes > 0 ? "Quoted" : "Plain"].get(position);
    if (known !== undefined && innermost === position) {
      if (Option.isNone(known)) break;
      open.pop();
      if (open.length === 0) return known;
      position = known.value;
      continue;
    }
    const character = text[position];
    const isInQuotes = innermost === doubleQuote;
    if (character === "\\") {
      position += 2;
    } else if (character === '"') {
      if (isInQuotes) open.pop();
      else open.push(doubleQuote);
      quotes += isInQuotes ? -1 : 1;
      position += 1;
    } else if (character === "`") {
      position = skipBackquotes(text, position + 1);
    } else if (
      character === "(" &&
      (!isInQuotes || text[position - 1] === "$")
    ) {
      position += 1;
      open.push(position);
    } else if (isInQuotes) {
      position += 1;
    } else if (character === ")") {
      position += 1;
      open.pop();
      source.countedEnds[quotes > 0 ? "Quoted" : "Plain"].set(
        innermost,
        Option.some(position),
      );
      if (open.length === 0) return Option.some(position);
    } else if (character === "'") {
      position =
        text[position - 1] === "$"
          ? ansiExtent(text, position + 1).end
          : skipSingleQuotes(text, position + 1);
    } else if (
      character === "#" &&
      quotes === 0 &&
      /\s/.test(text[position - 1] ?? "")
    ) {
      position = lineEnd(text, position);
    } else {
      position += 1;
    }
  }
  quotes = isQuoted ? 1 : 0;
  for (const start of open) {
    if (start === doubleQuote) quotes += 1;
    else
      source.countedEnds[quotes > 0 ? "Quoted" : "Plain"].set(
        start,
        Option.none(),
      );
  }
  return Option.none();
};

/**
 * Where the round bracket whose inside starts at `from` closes for a reader that counts brackets and knows
 * nothing else, or that knows quotes as well.
 */
export const plainEnd = (
  source: Source,
  from: number,
  knows: "Brackets" | "Quotes",
): Option.Option<number> => {
  const { session, text } = source;
  const ends = source.plainEnds[knows];
  const open: Array<number> = [from];
  let position = from;
  while (position < text.length) {
    session.stepsLeft -= stepCosts.skippedCharacter;
    const innermost = open[open.length - 1] ?? from;
    const known = innermost === position ? ends.get(position) : undefined;
    const character = text[position];
    if (known !== undefined) {
      if (Option.isNone(known)) break;
      open.pop();
      position = known.value;
    } else if (character === ")") {
      position += 1;
      open.pop();
      ends.set(innermost, Option.some(position));
    } else if (character === "(") {
      position += 1;
      open.push(position);
    } else if (knows === "Quotes" && character === "'") {
      position = skipSingleQuotes(text, position + 1);
    } else if (knows === "Quotes" && character === '"') {
      position = skipDoubleQuotes(text, position + 1);
    } else {
      position += knows === "Quotes" && character === "\\" ? 2 : 1;
    }
    if (open.length === 0) return Option.some(position);
  }
  for (const start of open) ends.set(start, Option.none());
  return Option.none();
};

const skipDoubleQuotes = (text: string, from: number): number => {
  let position = from;
  while (position < text.length && text[position] !== '"')
    position += text[position] === "\\" ? 2 : 1;
  return position + 1;
};

const skipSingleQuotes = (text: string, from: number): number => {
  const close = text.indexOf("'", from);
  return close === -1 ? text.length : close + 1;
};

const skipBackquotes = (text: string, from: number): number => {
  let position = from;
  while (position < text.length && text[position] !== "`")
    position += text[position] === "\\" ? 2 : 1;
  return position + 1;
};
