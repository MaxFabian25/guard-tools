# list-bash-commands

Lists every command that Bash could start from a text, without running any of it.

A guard for coding agents has to know what a command line really starts. Searching the text isn't enough: `echo "rm -rf"` deletes nothing, and `x=$(rm -rf a)` does. This package reads the text by Bash's own grammar, and says so when it can't read all of it.

```bash
npm install list-bash-commands
```

```ts
import { listCommands } from "list-bash-commands";

listCommands("git fetch && make > log");
// {
//   _tag: "Complete",
//   commands: [
//     { arguments: ["git", "fetch"], writesFile: false },
//     { arguments: ["make"], writesFile: true }
//   ]
// }
```

The words before a program stay in the list: `A=1 rm -rf x` gives `["A=1", "rm", "-rf", "x"]`, and `if ! rm x; then time make; fi` gives `["if", "!", "rm", "x"]`, `["then", "time", "make"]` and `["fi"]`. Skip assignments and these keywords when you look for the program: `!`, `if`, `then`, `elif`, `else`, `while`, `until`, `do`, `time` and `coproc`. A `-p` right after `time` belongs to it.

An `Incomplete` answer means that part of the text went unread. Its commands are in `commandsFound`, and a guard must refuse the text.

The package needs Node.js 22 or later, or Bun, and brings [Effect](https://effect.website) along for the types of its answer.

## How it works

- **First pass:** `readCommands` follows the grammar of Bash 5.3. Where Bash
  3.2, POSIX mode, a shell option or broken text could give another meaning, it
  records a doubt at that place.
- **Second pass:** only after a doubt, `readAnywhere` reads a command after
  every separator from the doubtful command on, whatever quotes surround it. It
  lists too much on purpose.
- **Depth and work:** the readers are generators on a heap stack, so depth has
  no limit. A text may use 30 steps per character, and at least 4 million.
  Beyond that the answer is `Incomplete`. 100,000 characters take about a second
  at worst.

## What an entry holds

- `[[ ... ]]` is one command, and its operators are arguments. `name=(...)` is
  one argument as typed. `case` patterns are ordinary words. `((...))` is not
  listed.
- A redirection after a group, `fi`, `done` or `esac` marks every command
  directly in it. `<>`, `>&$x` and a missing target count as output to a file.
- The prefix in `{name}>` is dropped, and `>&-a` runs `a`. Bytes in `$'...'`
  that are no valid text become U+FFFD.

## Known limits

- **Strings that Bash evaluates later are not searched,** as with `eval`:
  `let 'a[$(x)]=1'`, `declare 'a[$(x)]=1'`, `read 'a[$(x)]'`,
  `[ -v 'a[$(x)]' ]`, `((x))` on such a value, alias bodies and history
  expansion.
- **Some contrived texts are missed in Bash 3.2 only:** a substitution with
  `\$(`, `\$'`, a quote in `"${...}"` or a vertical tab before `#`, next to an
  uneven `case`; `$'\x24(x)'` in a here-document in `$(...)`; and `<<${ n}o x`.
  After a doubt also `a[1 + 1]=2 x`, and a closing line that ends in a backslash.
- **Some are missed in newer versions too,** for example `x` in
  `>b >c a[1 + 1]=2 x`, in `"${a:-$'$('>&-x)}"`, and in `a=';' b=\rc x` with a real
  carriage return for `\r`.
- **Not raised as a doubt:** aliases in POSIX mode,
  `shopt -u interactive_comments`, and NUL characters, which Bash drops when it
  reads a script from standard input.
- **Stops early, safely:** one doubtful command with about 2,000 `$(...)`, or
  `$[$'` nested 30 deep, or about 1,000 of `{<`
  in a row after a doubt.
- **Lists too much:** an unmatched `)` in a commit message in
  `"$(cat <<'EOF' ...)"`, as in `1) ...`, lists its lines as commands, because
  Bash 3.2 ends the substitution there. After a here-document in `$(...)`, Bash
  5.3 runs `a ; b` as `a b`, and the list holds `a` and `b` apart.

## Tests

The tests also run harmless random texts in real Bash and compare. They use
`/bin/bash`, which is 3.2 on macOS and 5.2 or later on the Linux machines of CI,
and Homebrew's newer one where it exists. Bash 4.0 to 5.1 and interactive shells
were never compared.
