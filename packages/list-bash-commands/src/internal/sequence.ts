import { Data } from "effect";
import { isCompoundEnd, isCompoundStart } from "./grammar.ts";
import type { Expectation } from "./grammar.ts";
import { originalPosition } from "./reading.ts";
import type { Draft, Findings, Source } from "./reading.ts";

/** `parens` counts the round brackets that are open, the group itself included. */
type Group = Data.TaggedEnum<{
  Paren: { readonly firstDraft: number; readonly parens: number };
  Brace: { readonly firstDraft: number; readonly parens: number };
  Case: { readonly phase: CasePhase; readonly parens: number };
}>;

const Group = Data.taggedEnum<Group>();

export type CasePhase = "Subject" | "In" | "ClauseStart" | "Pattern" | "Body";

/** The commands of one nesting level and the syntax that is still open in it. */
export class Sequence {
  readonly source: Source;
  readonly found: Findings;
  expectation: Expectation = "Command";
  private readonly groups: Array<Group> = [];
  /** The first command of each `if`, loop or `case` that is still open. */
  private readonly compounds: Array<number> = [];
  private current: Draft | undefined = undefined;
  /** The first command that a redirection at this point applies to. */
  private writesFrom = 0;
  private readonly writtenRanges: Array<{
    readonly from: number;
    readonly to: number;
  }> = [];

  constructor(source: Source, found: Findings) {
    this.source = source;
    this.found = found;
  }

  private get innermost(): Group | undefined {
    return this.groups[this.groups.length - 1];
  }

  private get parens(): number {
    return this.innermost?.parens ?? 0;
  }

  get isInGroup(): boolean {
    return this.groups.length > 0;
  }

  get isInParens(): boolean {
    return this.parens > 0;
  }

  get isInBraces(): boolean {
    return this.innermost?._tag === "Brace";
  }

  /** How far the innermost group has come if it is a `case`. */
  get casePhase(): CasePhase | undefined {
    return this.innermost?._tag === "Case" ? this.innermost.phase : undefined;
  }

  set casePhase(phase: CasePhase) {
    this.groups[this.groups.length - 1] = Group.Case({
      phase,
      parens: this.parens,
    });
  }

  openCase(): void {
    this.groups.push(Group.Case({ phase: "Subject", parens: this.parens }));
  }

  closeCase(): void {
    this.groups.pop();
  }

  draft(position: number): Draft {
    this.current ??= {
      start: originalPosition(this.source, position),
      stop: 0,
      words: [],
      writesFile: false,
    };
    return this.current;
  }

  /** Follows a keyword, so that a redirection after `fi`, `done` or `esac` covers the commands before it. */
  addKeyword(keyword: string | undefined): void {
    if (isCompoundStart(keyword)) this.compounds.push(this.found.drafts.length);
    else if (isCompoundEnd(keyword))
      this.writesFrom = this.compounds.pop() ?? this.writesFrom;
  }

  endDraft(position: number): void {
    if (this.current !== undefined && this.current.words.length > 0) {
      this.current.stop = originalPosition(this.source, position);
      this.found.drafts.push(this.current);
    }
    this.current = undefined;
  }

  /** Lists the command as if it ended here, and goes on with it. */
  branchDraft(position: number): void {
    const { current } = this;
    this.endDraft(position);
    if (current !== undefined)
      this.current = { ...current, words: Array.from(current.words) };
  }

  separate(position: number): void {
    this.endDraft(position);
    this.writesFrom = this.found.drafts.length;
    const phase = this.casePhase;
    this.expectation =
      phase === undefined || phase === "Body" ? "Command" : "Argument";
  }

  openGroup(position: number, tag: "Paren" | "Brace"): void {
    this.separate(position);
    const parens = this.parens + (tag === "Paren" ? 1 : 0);
    this.groups.push(
      Group[tag]({ firstDraft: this.found.drafts.length, parens }),
    );
    this.expectation = "Command";
  }

  closeGroup(position: number, tag: "Paren" | "Brace"): void {
    this.separate(position);
    let group = this.groups.pop();
    while (group !== undefined && group._tag !== tag) group = this.groups.pop();
    if (group !== undefined) this.writesFrom = group.firstDraft;
    this.expectation = "Command";
  }

  writeToFile(position: number): void {
    this.draft(position).writesFile = true;
    const to = this.found.drafts.length;
    if (this.writesFrom < to)
      this.writtenRanges.push({ from: this.writesFrom, to });
  }

  finish(position: number): void {
    this.endDraft(position);
    const { drafts } = this.found;
    const changes = new Map<number, number>();
    for (const { from, to } of this.writtenRanges) {
      changes.set(from, (changes.get(from) ?? 0) + 1);
      changes.set(to, (changes.get(to) ?? 0) - 1);
    }
    let covering = 0;
    if (changes.size === 0) return;
    for (const [index, draft] of drafts.entries()) {
      covering += changes.get(index) ?? 0;
      if (covering > 0) draft.writesFile = true;
    }
  }
}
