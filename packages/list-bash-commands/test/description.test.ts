import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { CommandList, listCommands } from "../src/ListBashCommands.ts";
import type { Command } from "../src/ListBashCommands.ts";
import {
  command,
  commandsIn,
  commandsOf,
  complete,
  lines,
  programsIn,
  writer,
} from "./support/expected.ts";

type Case = readonly [text: string, expected: ReadonlyArray<Command>];

const check = (cases: ReadonlyArray<Case>) => {
  for (const [text, expected] of cases) {
    test(JSON.stringify(text), () => {
      expect(listCommands(text)).toEqual(complete(expected));
    });
  }
};

/** For text that Bash versions read in different ways, where the list may hold more than one version runs. */
const checkAtLeast = (cases: ReadonlyArray<Case>) => {
  for (const [text, expected] of cases) {
    test(`at least, for ${JSON.stringify(text)}`, () => {
      const list = listCommands(text);
      expect(list._tag).toBe("Complete");
      expect(commandsOf(list)).toEqual<unknown>(
        expect.arrayContaining([...expected]),
      );
    });
  }
};

describe("examples in the description", () => {
  check([
    [
      "git fetch && git rebase origin/main",
      [command("git", "fetch"), command("git", "rebase", "origin/main")],
    ],
    [
      "sleep 5 & wait; date",
      [command("sleep", "5"), command("wait"), command("date")],
    ],
    [
      "sort names.txt | uniq -c",
      [command("sort", "names.txt"), command("uniq", "-c")],
    ],
    [
      "make 2>&1 |& tee build.log",
      [command("make"), command("tee", "build.log")],
    ],
    [
      "psql -c 'drop table t; select 1'",
      [command("psql", "-c", "drop table t; select 1")],
    ],
    [`pr"int"f '%s' ""`, [command("printf", "%s", "")]],
    ["$'\\x64d' if=disk.img", [command("dd", "if=disk.img")]],
    ["tar cf - . > ../all.tar", [writer("tar", "cf", "-", ".")]],
    ["ping host >/dev/null 2>&1", [writer("ping", "host")]],
    ["wc -l < notes.txt", [command("wc", "-l")]],
    [
      "kill $(pgrep node) now",
      [command("kill", "$(pgrep node)", "now"), command("pgrep", "node")],
    ],
    [
      'echo "built by `whoami`"',
      [command("echo", "built by `whoami`"), command("whoami")],
    ],
    ["echo 'not $(run)'", [command("echo", "not $(run)")]],
    [
      "cp a ${DIR:-$(mktemp -d)}",
      [command("cp", "a", "${DIR:-$(mktemp -d)}"), command("mktemp", "-d")],
    ],
    [
      "diff <(sort a) <(sort b)",
      [
        command("diff", "<(sort a)", "<(sort b)"),
        command("sort", "a"),
        command("sort", "b"),
      ],
    ],
    ["(cd app && bun test)", [command("cd", "app"), command("bun", "test")]],
    ["{ date; uptime; } > log", [writer("date"), writer("uptime")]],
    [
      "echo $((2 + $(nproc)))",
      [command("echo", "$((2 + $(nproc)))"), command("nproc")],
    ],
    ["bun test # only the fast ones", [command("bun", "test")]],
    ["echo a#b", [command("echo", "a#b")]],
    ["# nothing here", []],
    ["", []],
    [
      lines("cat <<END > page.txt", "made on $(date)", "rm -rf /", "END", "ls"),
      [writer("cat"), command("date"), command("ls")],
    ],
    [
      lines("cat <<'END'", "made on $(date)", "rm -rf /", "END", "ls"),
      [command("cat"), command("ls")],
    ],
  ]);
});

describe("1. where commands end", () => {
  check([
    ["a\nb", [command("a"), command("b")]],
    [
      "a;b&c&&d||e|f|&g",
      ["a", "b", "c", "d", "e", "f", "g"].map((name) => command(name)),
    ],
    [
      "case x in a) b;; c) d;& e) f;;& esac",
      [
        command("case", "x", "in", "a"),
        command("b"),
        command("c"),
        command("d"),
        command("e"),
        command("f"),
        command("esac"),
      ],
    ],
    ["(a (b) c)", [command("a"), command("b"), command("c")]],
    ["{ a; }; b {c} {}", [command("a"), command("b", "{c}", "{}")]],
    ["a '{' \\} \"}\"", [command("a", "{", "}", "}")]],
    ["a \\\n  b", [command("a", "b")]],
    ["a &\\\n& b", [command("a"), command("b")]],
    ["f() { a; }", [command("f"), command("a")]],
    ["; ;; & ( ) { } > x\n", []],
  ]);
});

describe("2. arguments", () => {
  check([
    ["a b\\ c 'd e' \"f g\"", [command("a", "b c", "d e", "f g")]],
    [`a 'b'"c"d\\e$'f'$"g"`, [command("a", "bcdefg")]],
    [`a '' "" $'' $""`, [command("a", "", "", "", "")]],
    [`a "\\$ \\\` \\" \\\\ \\n \\'"`, [command("a", "$ ` \" \\ \\n \\'")]],
    ["a 'b\\'c", [command("a", "b\\c")]],
    ["a \"b\\\nc\" 'd\\\ne'", [command("a", "bc", "d\\\ne")]],
    [`a "$'b'"`, [command("a", "$'b'")]],
    ["a $ b$", [command("a", "$", "b$")]],
  ]);

  const escapes: ReadonlyArray<readonly [code: string, meaning: string]> = [
    ["\\a", "\x07"],
    ["\\b", "\b"],
    ["\\e\\E", "\x1b\x1b"],
    ["\\f\\n\\r\\t\\v", "\f\n\r\t\v"],
    ["\\\\ \\' \\\" \\?", "\\ ' \" ?"],
    ["\\101\\1018\\60", "AA80"],
    ["\\x41\\x4\\x414\\x6D\\x6d", "A\x04A4mm"],
    ["\\u41\\u00e9\\u20ac", "Aé€"],
    ["\\U1F600\\U0001F6001", "😀😀1"],
    ["\\cA\\ca\\c[\\c?", "\x01\x01\x1b\x7f"],
    ["\\c\\\\x", "\x1cx"],
    ["\\xc3\\xa9\\303\\251", "éé"],
    ["\\q\\x\\u\\U\\9", "\\q\\x\\u\\U\\9"],
    ["\\xff \\ud800 \\U110000", "\uFFFD \uFFFD \uFFFD"],
    ["a\\0b", "a"],
    ["a\\x00b", "a"],
    ["a\\u0000b", "a"],
  ];
  for (const [code, meaning] of escapes) {
    test(`$'${code}'`, () => {
      expect(commandsIn(`a $'${code}'`)).toEqual([command("a", meaning)]);
    });
  }
});

describe("3. no expansion", () => {
  check([
    [
      "$EDITOR ${file} *.txt {a,b} ~/x ~ $1 $@ $$ a{1..3} [ab]?",
      [
        command(
          "$EDITOR",
          "${file}",
          "*.txt",
          "{a,b}",
          "~/x",
          "~",
          "$1",
          "$@",
          "$$",
          "a{1..3}",
          "[ab]?",
        ),
      ],
    ],
    ['a ${b:-"c d"} "${e#\'f\'}"', [command("a", '${b:-"c d"}', "${e#'f'}")]],
    ["a ${b:-c d # e} f", [command("a", "${b:-c d # e}", "f")]],
    ["a=1 b+=$c d", [command("a=1", "b+=$c", "d")]],
  ]);
});

describe("4. commands inside commands", () => {
  check([
    ["$(a) b", [command("$(a)", "b"), command("a")]],
    [
      'a "$(b "$(c "d e")")"',
      [
        command("a", '$(b "$(c "d e")")'),
        command("b", '$(c "d e")'),
        command("c", "d e"),
      ],
    ],
    [
      "a `b \\`c d\\``",
      [command("a", "`b \\`c d\\``"), command("b", "`c d`"), command("c", "d")],
    ],
    [
      'a `b \\" ; c`',
      [command("a", '`b \\" ; c`'), command("b", '"'), command("c")],
    ],
    ['a "`b \\"c d\\"`"', [command("a", '`b \\"c d\\"`'), command("b", "c d")]],
    [
      "a ${ b; }c ${| d; } ${\te\n}",
      [
        command("a", "${ b; }c", "${| d; }", "${\te\n}"),
        command("b"),
        command("d"),
        command("e"),
      ],
    ],
    ['a "${ b; }"', [command("a", "${ b; }"), command("b")]],
    [
      "a >(b) c<(d)e",
      [command("a", ">(b)", "c<(d)e"), command("b"), command("d")],
    ],
    ["a \"<(b) >(c)\" '<(d)'", [command("a", "<(b) >(c)", "<(d)")]],
    [
      'a ${b:-<(c)} "${d:-<(e)}"',
      [command("a", "${b:-<(c)}", "${d:-<(e)}"), command("c")],
    ],
    [
      'a "${b#<(c)}" "${b/d/<(e)}"',
      [command("a", "${b#<(c)}", "${b/d/<(e)}"), command("c"), command("e")],
    ],
    [
      'a "${b:?c <(d)}" "${##<(e)}"',
      [command("a", "${b:?c <(d)}", "${##<(e)}"), command("d"), command("e")],
    ],
    [
      'a "${b^<(c)}" "${b,,<(d)}" "${b%<(e)}"',
      [
        command("a", "${b^<(c)}", "${b,,<(d)}", "${b%<(e)}"),
        command("c"),
        command("d"),
        command("e"),
      ],
    ],
    ['a "$( (b) )" c', [command("a", "$( (b) )", "c"), command("b")]],
    [
      'a > $(b) < `c` 2> "${d:-$(e)}" <<< $(f)',
      [writer("a"), command("b"), command("c"), command("e"), command("f")],
    ],
    ["> $(a) b", [writer("b"), command("a")]],
    [
      "a=$(b) c=(d $(e)) f",
      [command("a=$(b)", "c=(d $(e))", "f"), command("b"), command("e")],
    ],
    [
      "a '$(b)' '`c`' $'$(d)' \\$(e)",
      [command("a", "$(b)", "`c`", "$(d)", "$"), command("e")],
    ],
    ['a "\\$(b)" "\\`c\\`"', [command("a", "$(b)", "`c`")]],
    ["a $\\\n(b)", [command("a", "$\\\n(b)"), command("b")]],
  ]);

  describe("single quotes inside double-quoted ${...}, which Bash runs", () => {
    checkAtLeast([
      [
        'a "${b:-`c \\" ; d`}"',
        [command("a", '${b:-`c \\" ; d`}'), command("c", '"'), command("d")],
      ],
      ["a \"${b:-'$(c)'}\"", [command("a", "${b:-'$(c)'}"), command("c")]],
      [
        "a \"${b#'$(c)'}\" \"${b/d/'$(e)'}\"",
        [
          command("a", "${b#'$(c)'}", "${b/d/'$(e)'}"),
          command("c"),
          command("e"),
        ],
      ],
      [
        "a ${b['$(c)']} ${d:'$(e)'} ${f:-'$(g)'}",
        [
          command("a", "${b['$(c)']}", "${d:'$(e)'}", "${f:-'$(g)'}"),
          command("c"),
          command("e"),
        ],
      ],
    ]);
    checkAtLeast([
      [
        "a \"${b:-$'$(c'd e)}\"",
        [command("a", "${b:-$'$(c'd e)}"), command("cd", "e")],
      ],
      [
        "a \"${b:-$'\\x24(c d)'}\"",
        [command("a", "${b:-$'\\x24(c d)'}"), command("c", "d")],
      ],
      [
        "a \"${b:-$'\\x24\\x28c d\\x29'}\"",
        [command("a", "${b:-$'\\x24\\x28c d\\x29'}"), command("c", "d")],
      ],
      [
        "a \"${b:-$'\\x60c\\x60'}\"",
        [command("a", "${b:-$'\\x60c\\x60'}"), command("c")],
      ],
      [
        "a \"${b:-$'\\x24\\x28'c d)}\"",
        [command("a", "${b:-$'\\x24\\x28'c d)}"), command("c", "d")],
      ],
      [
        "a \"${b:-$'\\\\'\\$(c d)}\"",
        [command("a", "${b:-$'\\\\'\\$(c d)}"), command("c", "d")],
      ],
    ]);
  });

  describe("brackets that do not close the substitution", () => {
    check([
      [
        "a $(b ')' \")\" \\) `c`) e",
        [
          command("a", "$(b ')' \")\" \\) `c`)", "e"),
          command("b", ")", ")", ")", "`c`"),
          command("c"),
        ],
      ],
      ["a $(b # )\n) c", [command("a", "$(b # )\n)", "c"), command("b")]],
      [
        "a $(b case c in d) e",
        [
          command("a", "$(b case c in d)", "e"),
          command("b", "case", "c", "in", "d"),
        ],
      ],
    ]);
    checkAtLeast([
      [
        "a $(b ${c:-)}) d",
        [command("a", "$(b ${c:-)})", "d"), command("b", "${c:-)}")],
      ],
      [
        "a $(case b in c) d;; (e) f;; esac; g) h",
        [
          command("a", "$(case b in c) d;; (e) f;; esac; g)", "h"),
          command("case", "b", "in", "c"),
          command("d"),
          command("e"),
          command("f"),
          command("esac"),
          command("g"),
        ],
      ],
      [
        "a $(for b do case c in d) e;; esac; done) f",
        [
          command("a", "$(for b do case c in d) e;; esac; done)", "f"),
          command("for", "b", "do", "case", "c", "in", "d"),
          command("e"),
          command("esac"),
          command("done"),
        ],
      ],
      [
        "a ${ b } c; { d; }; }e",
        [
          command("a", "${ b } c; { d; }; }e"),
          command("b"),
          command("c"),
          command("d"),
        ],
      ],
    ]);

    const beforeCase = [
      "",
      "!",
      "if",
      "then",
      "elif",
      "else",
      "while",
      "until",
      "do",
      "time",
      "time -p",
      "time --",
      "coproc",
      "coproc x",
      "{",
      "function f",
      "f()",
      "for x do",
      "select x do",
      "for x in y\ndo",
      "for ((;;)) do",
      "if [[ x ]] then",
      "if case x in esac then",
      "if case x in y) z;; esac then",
      "x=1;",
      "x |",
      "x &",
      "x # y\n",
    ];
    for (const before of beforeCase) {
      const substitution = `$(${before} case b in b) c;; esac; d)`;
      test(`${JSON.stringify(before)} before a case in quotes`, () => {
        const commands = commandsIn(`a "${substitution}" e; f`);
        expect(commands[0]).toEqual(command("a", substitution, "e"));
        expect(commands).toEqual<unknown>(
          expect.arrayContaining([command("c"), command("d"), command("f")]),
        );
      });
    }
    test("no case after a redirection or an assignment", () => {
      expect(commandsIn('a "$(<b case c in d)" e')[0]).toEqual(
        command("a", "$(<b case c in d)", "e"),
      );
      expect(commandsIn('a "$(x=b case c in d)" e')[0]).toEqual(
        command("a", "$(x=b case c in d)", "e"),
      );
    });
  });
});

describe("5. arithmetic", () => {
  check([
    [
      "a $((1 + 2)) $(( (3) << 4 ))",
      [command("a", "$((1 + 2))", "$(( (3) << 4 ))")],
    ],
    ["((a = $(b))) && c", [command("b"), command("c")]],
    [
      "for ((i = 0; i < $(a); i++)); do b; done",
      [command("for"), command("a"), command("do", "b"), command("done")],
    ],
    ["a $[1 + $(b)]", [command("a", "$[1 + $(b)]"), command("b")]],
    ["a $((16#ff + $#)) b", [command("a", "$((16#ff + $#))", "b")]],
    [
      "i=$(( ${#a[@]} - 1 ))\n((i >= 0)) && b",
      [command("i=$(( ${#a[@]} - 1 ))"), command("b")],
    ],
    [
      'a $(( ${b[c + 1]} * $(d "$e" | f) ))',
      [
        command("a", '$(( ${b[c + 1]} * $(d "$e" | f) ))'),
        command("d", "$e"),
        command("f"),
      ],
    ],
    [
      "a $((b); (c))",
      [command("a", "$((b); (c))"), command("b"), command("c")],
    ],
    ["a $((b) )", [command("a", "$((b) )"), command("b")]],
    ["((a); b)", [command("a"), command("b")]],
    ["a $((b", [command("a", "$((b"), command("b")]],
    ["a ((b))", [command("a"), command("b")]],
  ]);
  checkAtLeast([
    ["a $(( '$(b)' ))", [command("a", "$(( '$(b)' ))"), command("b")]],
    ["a $(( b -c d `: #(` ))", [command("b", "-c", "d", "`: #(`")]],
    [
      "a $(( b $(case c in (c) ;; esac) ))",
      [command("b", "$(case c in (c) ;; esac)")],
    ],
    [
      "a $(( b c $(case d in d) ;; esac) ))",
      [command("b", "c", "$(case d in d) ;; esac)")],
    ],
    ["a $((`(`b))", [command("b")]],
    ["a $((b # $(c)))", [command("a", "$((b # $(c)))"), command("c")]],
    [lines("a $(( ${b:-))}", "c # ))"), [command("c")]],
    ["a $(( b[<(c)] ))", [command("a", "$(( b[<(c)] ))"), command("c")]],
    ["a $(( b[\\$(c)] ))", [command("c")]],
    ["a $[ b", [command("a", "$[", "b")]],
    [lines("((a)\\", ")"), [command("a")]],
  ]);
});

describe("6. redirections", () => {
  check([
    ["a>b", [writer("a")]],
    ["a >> b", [writer("a")]],
    ["a >| b", [writer("a")]],
    ["a &> b", [writer("a")]],
    ["a &>> b", [writer("a")]],
    ["a >& b", [writer("a")]],
    ["a 2> b", [writer("a")]],
    ["a <> b", [writer("a")]],
    ["a > /dev/null b", [writer("a", "b")]],
    ["a >& $b", [writer("a")]],
    ["a >", [writer("a")]],
    ['a >&2 b 2>&1 3>&- 4>&5- >&"6"', [command("a", "b")]],
    ["a >&-b; <&-c 2>& - d", [command("a", "b"), command("c", "d")]],
    ["a 2147483647>&2 2147483648>&2 007>&2", [command("a", "2147483648")]],
    ["a < b 0<&3 <&- <<< c d", [command("a", "d")]],
    ["a 2 > b", [writer("a", "2")]],
    ["a b2>&1 \\2>&1 '2'>&1", [command("a", "b2", "2", "2")]],
    ["a {b}>&1 {c}< d {e} > f", [writer("a", "{e}")]],
    ["a 2&> b", [writer("a", "2")]],
    ["a > b; c", [writer("a"), command("c")]],
    ["a | b > c", [command("a"), writer("b")]],
    [
      "(a; $(b)) > c; d",
      [writer("a"), writer("$(b)"), command("b"), command("d")],
    ],
    ["{ (a) ; b; } 2>&1 > c", [writer("a"), writer("b")]],
    [
      "x; if a; then b; fi > c; y",
      [
        command("x"),
        writer("if", "a"),
        writer("then", "b"),
        writer("fi"),
        command("y"),
      ],
    ],
    ...["while", "until"].map((loop): Case => [
      `${loop} a; do b; done > c`,
      [writer(loop, "a"), writer("do", "b"), writer("done")],
    ]),
    ...["for", "select"].map((loop): Case => [
      `${loop} a in b; do c; done > d`,
      [writer(loop, "a", "in", "b"), writer("do", "c"), writer("done")],
    ]),
    ["a >\\\n> b >\\\n&2", [writer("a")]],
    [
      "case a in b) c;; esac > d",
      [writer("case", "a", "in", "b"), writer("c"), writer("esac")],
    ],
    ["a fi > b; c", [writer("a", "fi"), command("c")]],
  ]);
});

describe("7. here-documents", () => {
  check([
    [
      lines("a <<E; b", "$(c) `d` ${e:-$(f)} $((1 + $(g)))", "E", "h"),
      ["a", "b", "c", "d", "f", "g", "h"].map((name) => command(name)),
    ],
    [
      lines("a <<E", "'$(b)' \"$(c)\" \\$(d) <(e) # $(f)", "E"),
      [command("a"), command("b"), command("c"), command("f")],
    ],
    ...["'E'", '"E"', "\\E", "E''", "$'E'"].map((delimiter): Case => [
      lines(`a <<${delimiter}`, "$(b)", "E", "c"),
      [command("a"), command("c")],
    ]),
    [lines("a <<E", "E b", " E", "EE", "E", "c"), [command("a"), command("c")]],
    [lines("a <<E", "\tE", "it's", "E", "b"), [command("a"), command("b")]],
    [lines("a <<-E", "  E", "it's", "E", "b"), [command("a"), command("b")]],
    [lines("a <<'E'", "E ", "it's", "E", "b"), [command("a"), command("b")]],
    [lines("a <<E", "b\\\\", "E", "c"), [command("a"), command("c")]],
    [lines("a <\\", "<E", "it's", "E", "b"), [command("a"), command("b")]],
    [lines("a <<-E", "\tb", "\t\tE", "c"), [command("a"), command("c")]],
    [lines("a <<-E", "\\", "\tE", "b"), [command("a"), command("b")]],
    [
      lines("a <<-EF", "E\\", "\tF", "b", "EF", "c"),
      [command("a"), command("c")],
    ],
    [
      lines("a <<E <<-'F' b", "$(c)", "E", "$(d)", "\tF", "e"),
      [command("a", "b"), command("c"), command("e")],
    ],
    [lines("a <<E", "b\\", "E", "E", "c"), [command("a"), command("c")]],
    [lines("a <<E", "E\\", "", "c"), [command("a"), command("c")]],
    [lines("a <<'E'", "b\\", "E", "c"), [command("a"), command("c")]],
    [
      lines('a <<E "b', 'c"', "d", "E", "e"),
      [command("a", "b\nc"), command("e")],
    ],
    [
      lines("a $(b <<E", "c; $(d) (e)", "E", ") f; g"),
      [
        command("a", "$(b <<E\nc; $(d) (e)\nE\n)", "f"),
        command("b"),
        command("d"),
        command("g"),
      ],
    ],
    [
      lines(
        "a -m \"$(cat <<'E'",
        "It's \"b\"; c (d), isn't it?",
        "E",
        ')" && e',
      ),
      [
        command("a", "-m", "$(cat <<'E'\nIt's \"b\"; c (d), isn't it?\nE\n)"),
        command("cat"),
        command("e"),
      ],
    ],
    [
      lines("a <<-E", '\t"$(b', '\tc)"', "\tE", "d"),
      [command("a"), command("b"), command("c"), command("d")],
    ],
    [lines("a 5<<E", "E"), [command("a")]],
  ]);
  checkAtLeast([
    [lines("a <<$(b)", "c", "$(b)", "d"), [command("a"), command("d")]],
    [
      lines("a $(b <<E", "c )", "E", ") d"),
      [command("a", "$(b <<E\nc )\nE\n)", "d"), command("b")],
    ],
    [
      lines("a $(b <<E", "c", "E) d"),
      [command("a", "$(b <<E\nc\nE)", "d"), command("b")],
    ],
  ]);
});

describe("8. comments", () => {
  check([
    ["#", []],
    ["a # b; c\nd", [command("a"), command("d")]],
    ["a;#b\n(c)#d\ne", [command("a"), command("c"), command("e")]],
    ["a # it's \\\nb", [command("a"), command("b")]],
    ["a '#b' \\#c \"\"#d $#", [command("a", "#b", "#c", "#d", "$#")]],
    ["a b\\\n#c", [command("a", "b#c")]],
    ["a # $(b) `c` <<E\nd", [command("a"), command("d")]],
  ]);
});

describe("9. keywords", () => {
  check([
    [
      "if ! a; then b; else c; fi",
      [
        command("if", "!", "a"),
        command("then", "b"),
        command("else", "c"),
        command("fi"),
      ],
    ],
    [
      "for a in b c; do d; done",
      [
        command("for", "a", "in", "b", "c"),
        command("do", "d"),
        command("done"),
      ],
    ],
    ["time -p a", [command("time", "-p", "a")]],
  ]);

  describe("[[ ... ]] holds an expression, not commands or files", () => {
    check([
      [
        "[[ -f a && (b > c || d < e) ]] && f",
        [
          command(
            "[[",
            "-f",
            "a",
            "&&",
            "(",
            "b",
            ">",
            "c",
            "||",
            "d",
            "<",
            "e",
            ")",
            "]]",
          ),
          command("f"),
        ],
      ],
      [
        "[[ $a =~ ^(rm|dd #x)$ ]]; b",
        [command("[[", "$a", "=~", "^(rm|dd #x)$", "]]"), command("b")],
      ],
      [
        "[[ a == $(b) ]] > c",
        [writer("[[", "a", "==", "$(b)", "]]"), command("b")],
      ],
      ["[[ a && b; c > d", [command("[[", "a"), command("b"), writer("c")]],
    ]);
    checkAtLeast(
      ["-eq", "-ne", "-lt", "-le", "-gt", "-ge"].map((operator): Case => [
        `[[ 'a[$(b)]' ${operator} 1 ]]`,
        [command("[[", "a[$(b)]", operator, "1", "]]"), command("b")],
      ]),
    );
  });

  describe("name=(...) holds words, not commands", () => {
    check([
      ["a=(b 'c d' # e\n) f", [command("a=(b 'c d' # e\n)", "f")]],
      [
        "declare -a a=(b) c+=(d)",
        [command("declare", "-a", "a=(b)", "c+=(d)")],
      ],
      ...["typeset", "local", "export", "readonly", "alias", "eval", "let"].map(
        (builtin): Case => [
          `${builtin} a=(b c)`,
          [command(builtin, "a=(b c)")],
        ],
      ),
      ["a[1 + 2]=3 b[$c]+=4 d", [command("a[1 + 2]=3", "b[$c]+=4", "d")]],
      ["a=([b c]=d) e", [command("a=([b c]=d)", "e")]],
      ["a=(b; c)", [command("a="), command("b"), command("c")]],
    ]);
    checkAtLeast([
      ["a['$(b)']=1", [command("a['$(b)']=1"), command("b")]],
      ["a=(b)\r# c", [command("a=(b)"), command("c")]],
      ["a[1 # 2]=3; b", [command("a[1 # 2]=3"), command("b")]],
      ["a b=(c)", [command("a", "b="), command("c")]],
    ]);
  });
});

describe("10. carriage returns", () => {
  check([
    ["a b\r\nc\r\n", [command("a", "b"), command("c")]],
    ["a\rb \r;c", [command("a", "b"), command("c")]],
    ["a 'b\r' \"c\r\"", [command("a", "b\r", "c\r")]],
    [
      "if a; then\r\n  b\r\nfi\r\n",
      [command("if", "a"), command("then"), command("b"), command("fi")],
    ],
    ["{\r\na\r\n}\r\n", [command("a")]],
    ["a <<E\r\n$(b)\r\nE\r\nc\r\n", [command("a"), command("b"), command("c")]],
    ["a <<'E'\r\n$(b)\r\nE\r\nc\r\n", [command("a"), command("c")]],
    ["a \r\n# b\r\nc", [command("a"), command("c")]],
    ["$(a\r\nb\r\n)", [command("$(a\r\nb\r\n)"), command("a"), command("b")]],
  ]);
  checkAtLeast([
    [
      "a=\rb c; d",
      [command("a=", "b", "c"), command("a=\rb", "c"), command("d")],
    ],
  ]);
});

describe("11. left out on purpose", () => {
  check([
    [
      "eval 'a; b'; bash -c 'c $(d)'; xargs e",
      [
        command("eval", "a; b"),
        command("bash", "-c", "c $(d)"),
        command("xargs", "e"),
      ],
    ],
  ]);
});

describe("unfinished text runs to the end", () => {
  check([
    ["a 'b; c", [command("a", "b; c")]],
    ['a "b; c', [command("a", "b; c")]],
    ["a $'b\\'; c", [command("a", "b'; c")]],
    ['a "b $(c d', [command("a", "b $(c d"), command("c", "d")]],
    ["a `b; c", [command("a", "`b; c"), command("b"), command("c")]],
    ["a ${ b; c", [command("a", "${ b; c"), command("b"), command("c")]],
    ["a <(b; c", [command("a", "<(b; c"), command("b"), command("c")]],
    ["(a; b", [command("a"), command("b")]],
    [lines("a <<E", "$(b)", "c"), [command("a"), command("b")]],
    ["a \\", [command("a", "\\")]],
  ]);
  checkAtLeast([
    ["a b\\", [command("a", "b\\"), command("a", "b")]],
    ["a ${b; c", [command("a", "${b; c"), command("c")]],
    ["a ${b:-$(c d", [command("a", "${b:-$(c d"), command("c", "d")]],
  ]);
});

describe("broken text lists more, not less", () => {
  check([
    [
      "a ) b } c )) d",
      [command("a"), command("b"), command("c"), command("d")],
    ],
    ["a ;; b |& && c", [command("a"), command("b"), command("c")]],
    ["a $$(b)", [command("a", "$$"), command("b")]],
  ]);
});

describe("text with two readings lists the commands of both", () => {
  const holdsBoth = (
    name: string,
    text: string,
    programs: ReadonlyArray<string>,
  ) =>
    test(name, () => {
      expect(programsIn(text)).toEqual<unknown>(
        expect.arrayContaining([...programs]),
      );
      expect(listCommands(text)._tag).toBe("Complete");
    });

  holdsBoth(
    "a here-document left open by $(...)",
    lines("a $(b <<E)", "c $(d)", "E", "e"),
    ["a", "b", "c", "d", "E", "e"],
  );
  holdsBoth(
    "a here-document in brackets that are not arithmetic",
    lines("((a <<E", "b", "); c)", "d", "E", "e"),
    ["a", "b", "c", "e"],
  );
  holdsBoth(
    "a here-document whose body starts inside name=(...)",
    lines("a <<E; b=(c", "E", "d); e", "f"),
    ["a", "e", "f"],
  );
  holdsBoth(
    "a here-document whose body starts inside [[ ... ]]",
    lines("a <<E; [[ b &&", "E", "c ]]; d", "e"),
    ["a", "d", "e"],
  );
  holdsBoth(
    "name=( broken by an operator, after which Bash starts afresh",
    lines("{ a \"$(b=(; '", "c #'", "d"),
    ["a", "b=", "c", "d"],
  );
  holdsBoth(
    "a comment that starts right after a carriage return",
    "a \r# b; c",
    ["a", "c"],
  );
  holdsBoth(
    "a delimiter line that ends in a carriage return",
    lines("a <<E", "E\r", "don't", "E", "b", "c'"),
    ["a", "b", "c"],
  );
  holdsBoth("!(...), a pattern or a group", "!(a #b) ; c\n)", ["!", "a", "c"]);
  holdsBoth("$$ before a bracket", 'a "$$(b \'"\')" ; c #"', ["a", "b", "c"]);
  holdsBoth(
    "${...} with a bracket in a subscript",
    lines("a[${b:-]", "c", ": d[}]=1"),
    ["a[${b:-]\nc\n: d[}]=1", "c"],
  );
  holdsBoth("a quote in ${...} that POSIX mode ignores", 'a "${b:-it\'s}"; c', [
    "a",
    "c",
  ]);
  holdsBoth(
    "the same in a here-document",
    lines("a <<E", "${b:-c's}", "$(d)", "E", "e"),
    ["a", "d", "e"],
  );
  holdsBoth(
    "an escaped quote in backquotes there",
    lines("a <<E", '`b "c\\" ; d ; e \\"f"`', "E"),
    ["a", "b", "d"],
  );
  holdsBoth(
    "a quote that POSIX mode ignores",
    'set -o posix\na "${b:-\'}" ; c #\'}"',
    ["set", "a", "c"],
  );
  holdsBoth("[[ after time -p -p", "time -p -p [[ a || b ]]", ["time", "b"]);
  holdsBoth("curly brackets in quotes", "!(a) ; b '{ c; }'", ["a", "b", "c"]);
  holdsBoth("backquotes in quotes", "!(a) ; b '`c`' \"\\`d\\`\"", [
    "a",
    "b",
    "c",
    "d",
  ]);

  holdsBoth("an escaped sign before &1", "!(a) ; b '\\>&1'", ["a", "b", "1"]);
  holdsBoth("&1 without a sign before it", "!(a) ; b 'c &1'", ["a", "b", "1"]);
  holdsBoth("&1x, which is no descriptor", "!(a) ; b '>&1x'", ["a", "b", "1x"]);
  holdsBoth(
    "a redirection after a descriptor",
    "echo \"${x:-$'$('>&1>f a b)}\"",
    ["echo", "a"],
  );
  holdsBoth(
    "a descriptor before the program",
    "echo \"${x:-$'$('2>&1 a b)}\"",
    ["echo", "a"],
  );
  holdsBoth(
    "a sign that touches a bracket",
    'set -o posix\necho "${x:-\'}"; {>f a; } # \'}"',
    ["set", "echo", "a"],
  );
  holdsBoth("the same with <", "echo posix '{<f a; }'", ["echo", "a"]);
  holdsBoth("a bracket before a continued line", "echo posix '{\\\n a; }'", [
    "echo",
    "a",
  ]);
  test.each([
    ["echo posix 2>&1 | b", ["echo", "b"]],
    ["echo posix >&2; b", ["echo", "b"]],
    ["echo posix >&2 3", ["echo", "3"]],
    ["echo posix '>& 1 b'", ["echo", "b"]],
    [">&1 echo posix", ["echo", "echo"]],
    ["echo posix 3<&0- <&- && b", ["echo", "b"]],
    ["echo posix 2>&1&b", ["echo", "b"]],
    ["echo posix; bash -c 'a 2>&1'", ["echo", "bash"]],
  ])("but no descriptor of a redirection, as in %s", (text, programs) => {
    expect(programsIn(text)).toEqual(programs);
  });

  test("but nothing more before the place where they part", () => {
    expect(
      programsIn("a 'b; c'; d $(case e in f) g;; esac) h; i 'j; k'").slice(
        0,
        3,
      ),
    ).toEqual(["a", "d", "case"]);
  });
});

describe("what the caller gets", () => {
  test("fits the schema that describes it", () => {
    const listed = listCommands("a > b; c $(d)");
    expect(
      Schema.decodeSync(CommandList, { onExcessProperty: "error" })(listed),
    ).toEqual(listed);
  });
});
