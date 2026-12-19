/** The bracket that ends the commands of a substitution. */
export type Closer = ")" | "}";

export const operatorCharacters = "\n;&|()<>";

export const isBlank = (character: string | undefined): boolean =>
  character === " " || character === "\t" || character === "\r";

/** Skips backslash-newline pairs, which Bash removes before it looks for operators. */
export const skipContinuations = (text: string, from: number): number => {
  let position = from;
  while (text[position] === "\\" && text[position + 1] === "\n") position += 2;
  return position;
};

export const skipBlanks = (text: string, from: number): number => {
  let position = from;
  while (true) {
    if (isBlank(text[position])) position += 1;
    else if (text[position] === "\\" && text[position + 1] === "\n")
      position += 2;
    else return position;
  }
};

/** Whether the line that stands between the two positions ends in a backslash that is not escaped itself. */
export const endsInContinuation = (
  text: string,
  from: number,
  end: number,
): boolean => {
  let backslashes = 0;
  while (end - backslashes > from && text[end - backslashes - 1] === "\\")
    backslashes += 1;
  return backslashes % 2 === 1;
};

export const lineEnd = (text: string, from: number): number => {
  const newline = text.indexOf("\n", from);
  return newline === -1 ? text.length : newline;
};

/** Whether a backquote stands here, after the backslashes that it needs inside other backquotes. */
export const startsBackquote = (text: string, position: number): boolean => {
  if (text[position] !== "\\" || text[position - 1] === "\\")
    return text[position] === "`";
  let next = position;
  while (text[next] === "\\") next += 1;
  return text[next] === "`";
};

/** Whether `<(` or `>(` starts here. */
export const startsProcess = (text: string, position: number): boolean =>
  (text[position] === "<" || text[position] === ">") &&
  text[skipContinuations(text, position + 1)] === "(";

/** Whether the dollar sign here starts `$(`, `${` or `$[`. */
export const startsExpansion = (text: string, position: number): boolean => {
  const bracket = text[skipContinuations(text, position + 1)];
  return bracket === "(" || bracket === "{" || bracket === "[";
};

export const startsOperator = (text: string, position: number): boolean =>
  operatorCharacters.includes(text.charAt(position)) &&
  !startsProcess(text, position);

/** Whether `${` is followed by commands, as in `${ a; }` and `${| a; }`. */
export const startsFunctionSubstitution = (
  text: string,
  from: number,
): boolean => {
  const first = text[skipContinuations(text, from)];
  return isBlank(first) || first === "\n" || first === "|";
};
