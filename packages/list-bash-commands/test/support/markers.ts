import { Effect } from "effect";
import { Bash } from "./Bash.ts";
import { commandsIn } from "./expected.ts";

/** Functions that only print their arguments, so real Bash can run a text that calls nothing else. */
export const markers = ["m1", "m2", "m3", "m4"] as const;

const prelude =
  markers
    .map((name) => `${name}() { printf '%s\\035' '<${name}' "$@" '>' >&9; }`)
    .join("\n") + `\nexec 9>&2\nreadonly -f ${markers.join(" ")}\n`;

/** The marker commands that Bash ran, each as the marker and its arguments. */
export const startedBy = Effect.fnUntraced(function* (
  shell: string,
  text: string,
) {
  const bash = yield* Bash;
  const { stderr } = yield* bash.run(shell, prelude + text);
  return Array.from(
    // oxlint-disable-next-line no-control-regex -- the marker functions end every word with this character
    stderr.matchAll(/<(m[0-9])\x1d((?:(?!<m[0-9]\x1d)[^\x1d]*\x1d)*?)>\x1d/g),
    ([, name = "", rest = ""]) => [name, ...rest.split("\x1d").slice(0, -1)],
  );
});

const isExpanded = (word: string) => /[$`~]|[<>]\(|\{.*,.*\}/s.test(word);

/** Whether Bash could turn the listed words into the words it ran. Expansions may give any words or none. */
const couldBecome = (
  listed: ReadonlyArray<string>,
  ran: ReadonlyArray<string>,
): boolean => {
  const [word, ...others] = listed;
  if (word === undefined) return ran.length === 0;
  if (!isExpanded(word))
    return word === ran[0] && couldBecome(others, ran.slice(1));
  return Array.from({ length: ran.length + 1 }, (_, used) => used).some(
    (used) => couldBecome(others, ran.slice(used)),
  );
};

const keyword =
  /^(?:if|then|elif|else|while|until|do|!|time|-p|--|coproc|fi|done|esac)$/;
const assignment = /^[A-Za-z_]\w*(?:\[.*\])?\+?=/s;

/** Whether the next word after these is the program. Anything else would hide it behind another program. */
const isBeforeProgram = (words: ReadonlyArray<string>): boolean => {
  const [word, ...others] = words;
  if (word === undefined) return true;
  if (keyword.test(word) || assignment.test(word))
    return isBeforeProgram(others);
  if (word === "for" || word === "select")
    return others[1] === "do" && isBeforeProgram(others.slice(2));
  return (
    word === "[[" &&
    others.includes("]]") &&
    isBeforeProgram(others.slice(others.indexOf("]]") + 1))
  );
};

const isListed = (text: string, ran: ReadonlyArray<string>): boolean =>
  commandsIn(text).some(({ arguments: words }) =>
    words.some(
      (_, index) =>
        isBeforeProgram(words.slice(0, index)) &&
        couldBecome(words.slice(index), ran),
    ),
  );

/** After a here-document in `$(...)`, Bash 5.3 runs `a ; b` as `a b`, so both parts may be listed instead. */
const isListedInParts = (text: string, ran: ReadonlyArray<string>): boolean =>
  ran.some(
    (_, index) =>
      index > 0 &&
      isListed(text, ran.slice(0, index)) &&
      isListed(text, ran.slice(index)),
  );

/** The commands among those that Bash ran which the list for `text` lacks. */
export const overlookedIn = (
  text: string,
  ran: ReadonlyArray<ReadonlyArray<string>>,
): ReadonlyArray<ReadonlyArray<string>> =>
  ran.filter(
    (command) => !isListed(text, command) && !isListedInParts(text, command),
  );
