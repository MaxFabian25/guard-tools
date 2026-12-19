import { doubt, stepCosts } from "./reading.ts";
import type { HereDocument, Piece, Source } from "./reading.ts";
import { endsInContinuation, lineEnd } from "./scan.ts";
import type { Closer } from "./scan.ts";

export interface Body {
  readonly end: number;
  /** Where commands go on. */
  readonly next: number;
  /** The lines without the tabs that `<<-` strips, if the body is closed and has such tabs. */
  readonly lines: ReadonlyArray<Piece>;
}

/** Finds the body that starts at `from`. `closer` is the bracket of the substitution it stands in. */
export const hereDocumentBody = (
  source: Source,
  hereDocument: HereDocument,
  from: number,
  closer: Closer | undefined,
): Body => {
  const { session, text } = source;
  const { delimiter, expands, stripsTabs } = hereDocument;
  const kind = [
    stripsTabs,
    expands,
    closer,
    hereDocument.carriageReturns.length,
    delimiter,
  ].join();
  const openFrom = source.openHereDocuments.get(kind) ?? text.length;
  const lines: Array<Piece> = [];
  let hasTabs = false;
  let position = from;
  while (position < openFrom) {
    const start = stripsTabs ? skipTabs(text, position) : position;
    let line = "";
    let partStart = start;
    let end = lineEnd(text, start);
    while (
      expands &&
      end < text.length &&
      endsInContinuation(text, partStart, end)
    ) {
      line += text.slice(partStart, end - 1);
      partStart = stripsTabs && line === "" ? skipTabs(text, end + 1) : end + 1;
      end = lineEnd(text, partStart);
    }
    line += text.slice(partStart, end);
    session.stepsLeft -= 1 + (end - position) * stepCosts.searchedCharacter;

    if (line.startsWith(delimiter)) {
      const rest = line.slice(delimiter.length);
      if (
        rest !== hereDocument.carriageReturns &&
        (closer !== undefined || onlyCarriageReturns.test(rest))
      ) {
        doubt(source, position);
      }
      const stripped = hasTabs ? lines : [];
      if (onlyCarriageReturns.test(rest)) {
        return {
          end: position,
          next: Math.min(end + 1, text.length),
          lines: stripped,
        };
      }
      if (
        closer !== undefined &&
        rest.includes(closer) &&
        partStart === start
      ) {
        return {
          end: position,
          next: start + delimiter.length,
          lines: stripped,
        };
      }
    }
    if (stripsTabs)
      lines.push({ text: text.slice(start, end + 1), from: start });
    hasTabs ||= start > position;
    position = end + 1;
  }
  source.openHereDocuments.set(kind, Math.min(from, openFrom));
  return { end: text.length, next: text.length, lines: [] };
};

const onlyCarriageReturns = /^\r*$/;

const skipTabs = (text: string, from: number): number => {
  let position = from;
  while (text[position] === "\t") position += 1;
  return position;
};
