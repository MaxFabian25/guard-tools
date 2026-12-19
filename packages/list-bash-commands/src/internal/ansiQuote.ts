import { HashMap, Option } from "effect";

const replacementCharacter = "\uFFFD";
const highestCodePoint = 0x10ffff;

const letterEscapes = HashMap.make(
  ["a", "\x07"],
  ["b", "\b"],
  ["e", "\x1b"],
  ["E", "\x1b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["v", "\v"],
  ["\\", "\\"],
  ["'", "'"],
  ['"', '"'],
  ["?", "?"],
);

const octal = /[0-7]{1,3}/y;
const hexByte = /[0-9a-fA-F]{1,2}/y;
const bracedHex = /\{([0-9a-fA-F]*)\}?/y;
const shortUnicode = /[0-9a-fA-F]{1,4}/y;
const longUnicode = /[0-9a-fA-F]{1,8}/y;

const matchAt = (
  pattern: RegExp,
  text: string,
  position: number,
): RegExpExecArray | null => {
  pattern.lastIndex = position;
  return pattern.exec(text);
};

const fromCodePoint = (code: number): string =>
  code > highestCodePoint || (code >= 0xd800 && code <= 0xdfff)
    ? replacementCharacter
    : String.fromCodePoint(code);

/** Where the `$'...'` text that starts at `from` ends, with the position after the closing quote. */
export const ansiExtent = (
  text: string,
  from: number,
): { readonly close: number; readonly end: number } => {
  let position = from;
  while (position < text.length) {
    const character = text[position];
    if (character === "'") return { close: position, end: position + 1 };
    position += character === "\\" ? 2 : 1;
  }
  return { close: text.length, end: text.length };
};

/** Decodes the inside of `$'...'`. Like Bash, it drops everything after an escape that yields NUL. */
export const decodeAnsi = (body: string): string => {
  let decoded = "";
  let bytes: Array<number> = [];
  let position = 0;

  const append = (piece: string) => {
    if (bytes.length > 0) {
      decoded += new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        new Uint8Array(bytes),
      );
      bytes = [];
    }
    decoded += piece;
  };

  while (position < body.length) {
    const backslash = body.indexOf("\\", position);
    if (backslash === -1 || backslash === body.length - 1) {
      append(body.slice(position));
      break;
    }
    if (backslash > position) append(body.slice(position, backslash));

    const letter = body.charAt(backslash + 1);
    const operand = backslash + 2;
    const simple = HashMap.get(letterEscapes, letter);
    if (Option.isSome(simple)) {
      append(simple.value);
      position = operand;
      continue;
    }

    let value: number | undefined;
    let isByte = true;
    position = operand;
    if (letter >= "0" && letter <= "7") {
      const digits = matchAt(octal, body, backslash + 1)?.[0] ?? letter;
      value = parseInt(digits, 8) & 0xff;
      position = backslash + 1 + digits.length;
    } else if (letter === "x") {
      const braced = matchAt(bracedHex, body, operand);
      const digits = braced?.[1] ?? matchAt(hexByte, body, operand)?.[0];
      if (digits !== undefined) {
        value = digits === "" ? 0 : parseInt(digits.slice(-2), 16);
        position = operand + (braced?.[0] ?? digits).length;
      }
    } else if (letter === "u" || letter === "U") {
      const digits = matchAt(
        letter === "u" ? shortUnicode : longUnicode,
        body,
        operand,
      )?.[0];
      if (digits !== undefined) {
        value = parseInt(digits, 16);
        isByte = false;
        position = operand + digits.length;
      }
    } else if (letter === "c" && operand < body.length) {
      const control = body.charCodeAt(operand);
      value = body[operand] === "?" ? 0x7f : control & 0x1f;
      position = operand + (body.startsWith("\\\\", operand) ? 2 : 1);
    }

    if (value === undefined) append(`\\${letter}`);
    else if (value === 0) break;
    else if (isByte && value >= 0x80) bytes.push(value);
    else append(isByte ? String.fromCharCode(value) : fromCodePoint(value));
  }
  append("");
  return decoded;
};
