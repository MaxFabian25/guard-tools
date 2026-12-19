import { Chunk } from "effect";
import type { Option } from "effect";
import type { Enclosure } from "./enclosures.ts";

/** A command under construction. Positions count from the start of the original text. */
export interface Draft {
  readonly start: number;
  stop: number;
  readonly words: Array<string>;
  writesFile: boolean;
}

/** A here-document that has been announced but whose body has not been reached yet. */
export interface HereDocument {
  readonly delimiter: string;
  readonly carriageReturns: string;
  readonly expands: boolean;
  readonly stripsTabs: boolean;
}

/** What one construct contributes: its commands, nested constructs and unread here-documents. */
export interface Findings {
  readonly drafts: Array<Draft>;
  readonly nested: Array<Findings>;
  hereDocuments: Chunk.Chunk<HereDocument>;
}

export const noFindings = (): Findings => ({
  drafts: [],
  nested: [],
  hereDocuments: Chunk.empty(),
});

export const include = (into: Findings, found: Findings): void => {
  if (found.drafts.length > 0 || found.nested.length > 0)
    into.nested.push(found);
  into.hereDocuments = Chunk.appendAll(into.hereDocuments, found.hereDocuments);
};

export interface Word {
  readonly end: number;
  readonly value: string;
  /** The word itself when nothing in it was quoted or expanded. */
  readonly bare: Option.Option<string>;
  readonly isQuoted: boolean;
  readonly assigns: boolean;
}

export interface Construct {
  readonly end: number;
  readonly found: Findings;
}

/**
 * Where a construct stands. `Quoted` is directly between double quotes. `Embedded` has the same rules
 * except for `\"` in backquotes: here-document bodies, arithmetic and quoted `${...}`.
 */
export type Context = "Plain" | "Quoted" | "Embedded";

/** The state that the original text shares with the texts derived from it. */
export interface Session {
  /** Where a Bash version, a shell option or a broken line could first give the text another meaning. */
  doubtfulFrom: number;
  stepsLeft: number;
  /** The original text first, then each derived text once it is met. */
  readonly sources: Array<Source>;
}

/** The text itself, or a text derived from it, such as the inside of backquotes after unescaping. */
export interface Source {
  readonly text: string;
  /** The place in the original text of each character of a derived text. */
  readonly positions: ReadonlyArray<number> | undefined;
  readonly session: Session;
  readonly hasHereDocument: boolean;
  readonly hasCase: boolean;
  /** Words already read in doubtful text, by the position where they start. */
  readonly words: Map<number, Word>;
  /** Constructs already read, by the position where they start. */
  readonly constructs: Readonly<Record<Context, Map<number, Construct>>>;
  /** Closing brackets already found, by the position after the opening one. None stands for unclosed. */
  readonly closings: Map<Enclosure, Map<number, Option.Option<number>>>;
  /** Where Bash 3.2 ends a substitution, by the position after its bracket. None stands for unclosed. */
  readonly countedEnds: Readonly<
    Record<"Plain" | "Quoted", Map<number, Option.Option<number>>>
  >;
  /** Where `plainEnd` found each round bracket closed, by the position after it. None stands for unclosed. */
  readonly plainEnds: Readonly<
    Record<"Brackets" | "Quotes", Map<number, Option.Option<number>>>
  >;
  /** The closing brackets of `${ a; }`, which are no words. */
  readonly functionEnds: Set<number>;
  /** No `[[` before this position begins a complete test. */
  noTestBefore: number;
  /** Where the search for the end of a here-document failed, by its delimiter. Later ones fail as well. */
  readonly openHereDocuments: Map<string, number>;
}

export const makeSession = (stepsLeft: number): Session => ({
  doubtfulFrom: Number.POSITIVE_INFINITY,
  stepsLeft,
  sources: [],
});

/** A piece of a derived text, with the place in its parent where the piece begins. */
export interface Piece {
  readonly text: string;
  readonly from: number;
}

const hereDocumentOperator = /(?<!<)<<(?!<)/;

export const makeSource = (
  session: Session,
  text: string,
  positions?: ReadonlyArray<number>,
): Source => {
  const source: Source = {
    text,
    positions,
    session,
    hasHereDocument: hereDocumentOperator.test(text),
    hasCase: text.includes("case"),
    words: new Map(),
    constructs: { Plain: new Map(), Quoted: new Map(), Embedded: new Map() },
    closings: new Map(),
    countedEnds: { Plain: new Map(), Quoted: new Map() },
    plainEnds: { Brackets: new Map(), Quotes: new Map() },
    functionEnds: new Set(),
    noTestBefore: 0,
    openHereDocuments: new Map(),
  };
  session.sources.push(source);
  return source;
};

export const originalPosition = (source: Source, position: number): number =>
  source.positions?.[position] ?? position;

/** Records that some Bash could read the text from `position` on in another way. */
export const doubt = (source: Source, position: number): void => {
  const { session } = source;
  session.doubtfulFrom = Math.min(
    session.doubtfulFrom,
    originalPosition(source, position),
  );
};

/** Steps stand for time, so work that takes longer than one character costs more of them. */
export const stepCosts = {
  construct: 10,
  command: 20,
  redirection: 5,
  derivedText: 40,
  copiedCharacter: 1 / 8,
  skippedCharacter: 1 / 8,
  searchedCharacter: 1 / 64,
};

export const derive = (
  parent: Source,
  pieces: ReadonlyArray<Piece>,
  end: number,
): Source => {
  const positions: Array<number> = [];
  for (const piece of pieces) {
    for (let index = 0; index < piece.text.length; index++) {
      positions.push(originalPosition(parent, piece.from + index));
    }
  }
  positions.push(originalPosition(parent, end));
  parent.session.stepsLeft -=
    stepCosts.derivedText + positions.length * stepCosts.copiedCharacter;
  return makeSource(
    parent.session,
    pieces.map((piece) => piece.text).join(""),
    positions,
  );
};

/**
 * A reader that may hand a nested construct to `run` instead of calling it, so that nesting uses the heap
 * and not the call stack.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- `run` answers each nested reading with its own result, which the type of a generator cannot say
export interface Reading<A> extends Generator<Reading<unknown>, A, any> {}

export function* nested<A>(reading: Reading<A>): Reading<A> {
  // oxlint-disable-next-line typescript/no-unsafe-return -- `run` answers with the result of `reading`, which is an `A`
  return yield reading;
}

/** Drives a reading, and tells whether it reached its end before the steps of its session were used up. */
export const run = (reading: Reading<unknown>, session: Session): boolean => {
  const waiting: Array<Reading<unknown>> = [];
  let current: Reading<unknown> | undefined = reading;
  let result: unknown = undefined;
  while (current !== undefined) {
    if (session.stepsLeft < 0) return false;
    const step: IteratorResult<Reading<unknown>, unknown> = current.next(
      result,
    );
    if (step.done === true) {
      current = waiting.pop();
      result = step.value;
    } else {
      waiting.push(current);
      current = step.value;
      result = undefined;
    }
  }
  return true;
};
