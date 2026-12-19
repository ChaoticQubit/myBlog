import Base
import ./model.bend as M

def usage() -> String:
  "usage:\n  oracle line_range START END_LINE LINE_COUNT\n  oracle theme_of CODE\n  oracle ref_of POS\n  oracle live_of TOTAL CURRENT POS\n  oracle fact_of NOW APPROVED AUD FROM TO EXPIRES REVOKED GEN CUR"

def fail(msg: String) -> IO(Unit):
  IO.die(Unit, 2, "oracle: " ++ msg)

def bad_number() -> IO(Unit):
  fail("arguments must be decimal natural numbers up to 4294967295")

def arg.bound(ok: Bool, n: Nat) -> Maybe<&2, Nat>:
  match ok:
    case True{}:
      Some{n}
    case False{}:
      None{}

def arg.check(m: Maybe<&2, Nat>) -> Maybe<&2, Nat>:
  match m:
    case None{}:
      None{}
    case Some{+n}:
      arg.bound(Nat.is_le(n, 4294967295n), n)

def args.cons(m: Maybe<&2, Nat>, rest: Maybe<&2, List<&2, Nat>>) -> Maybe<&2, List<&2, Nat>>:
  match m:
    case None{}:
      None{}
    case Some{n}:
      match rest:
        case None{}:
          None{}
        case Some{xs}:
          Some{n <> xs}

def args.parse(xs: List<String>) -> Maybe<&2, List<&2, Nat>>:
  match xs:
    case Nil{}:
      Some{Nil{}}
    case Con{h, t}:
      args.cons(arg.check(Nat.read(h)), args.parse(t))

def show.range(r: M.Range) -> String:
  match r:
    case M.Valid{}:
      "VALID"
    case M.Invalid{}:
      "INVALID"

def run.range(m: Maybe<&2, List<&2, Nat>>) -> IO(Unit):
  match m:
    case None{}:
      bad_number()
    case Some{xs}:
      match xs:
        case Con{s, Con{e, Con{c, Nil{}}}}:
          IO.print(show.range(M.line_range(s, e, c)))
        case other:
          fail("line_range takes 3 arguments: START END_LINE LINE_COUNT")

def show.theme(t: M.Theme) -> String:
  match t:
    case M.Dark{}:
      "DARK"
    case M.Light{}:
      "LIGHT"

def run.theme(m: Maybe<&2, List<&2, Nat>>) -> IO(Unit):
  match m:
    case None{}:
      bad_number()
    case Some{xs}:
      match xs:
        case Con{c, Nil{}}:
          IO.print(show.theme(M.theme_of(c)))
        case other:
          fail("theme_of takes 1 argument: CODE")

def show.ref(r: M.Ref) -> String:
  match r:
    case M.Numbered{+n}:
      "REF " ++ Nat.show(n)
    case M.Unnumbered{}:
      "NONE"

def run.ref(m: Maybe<&2, List<&2, Nat>>) -> IO(Unit):
  match m:
    case None{}:
      bad_number()
    case Some{xs}:
      match xs:
        case Con{p, Nil{}}:
          IO.print(show.ref(M.ref_of(p)))
        case other:
          fail("ref_of takes 1 argument: POS")

def show.live(l: M.Live) -> String:
  match l:
    case M.Active{+n}:
      "ACTIVE " ++ Nat.show(n)
    case M.Idle{}:
      "NONE"

def run.live(m: Maybe<&2, List<&2, Nat>>) -> IO(Unit):
  match m:
    case None{}:
      bad_number()
    case Some{xs}:
      match xs:
        case Con{t, Con{c, Con{p, Nil{}}}}:
          IO.print(show.live(M.live_of(t, c, p)))
        case other:
          fail("live_of takes 3 arguments: TOTAL CURRENT POS")

def show.verdict(v: M.Verdict) -> String:
  match v:
    case M.Usable{}:
      "USABLE"
    case M.Refused{}:
      "REFUSED"

def run.fact(m: Maybe<&2, List<&2, Nat>>) -> IO(Unit):
  match m:
    case None{}:
      bad_number()
    case Some{xs}:
      match xs:
        case Con{n, Con{a, Con{u, Con{f, Con{t, Con{x, Con{r, Con{g, Con{c, Nil{}}}}}}}}}}:
          IO.print(show.verdict(M.fact_of(n, a, u, f, t, x, r, g, c)))
        case other:
          fail("fact_of takes 9 arguments: NOW APPROVED AUD FROM TO EXPIRES REVOKED GEN CUR")

def run.unknown(is_fact: Bool, cmd: String, rest: List<String>) -> IO(Unit):
  match is_fact:
    case True{}:
      run.fact(args.parse(rest))
    case False{}:
      fail("unknown function '" ++ cmd ++ "'\n" ++ usage())

def run.live_or(is_live: Bool, +cmd: String, rest: List<String>) -> IO(Unit):
  match is_live:
    case True{}:
      run.live(args.parse(rest))
    case False{}:
      run.unknown(String.eq(cmd, "fact_of"), cmd, rest)

def run.last(is_ref: Bool, +cmd: String, rest: List<String>) -> IO(Unit):
  match is_ref:
    case True{}:
      run.ref(args.parse(rest))
    case False{}:
      run.live_or(String.eq(cmd, "live_of"), cmd, rest)

def run.other(is_theme: Bool, +cmd: String, rest: List<String>) -> IO(Unit):
  match is_theme:
    case True{}:
      run.theme(args.parse(rest))
    case False{}:
      run.last(String.eq(cmd, "ref_of"), cmd, rest)

def run.cmd(is_range: Bool, +cmd: String, rest: List<String>) -> IO(Unit):
  match is_range:
    case True{}:
      run.range(args.parse(rest))
    case False{}:
      run.other(String.eq(cmd, "theme_of"), cmd, rest)

def run(xs: List<String>) -> IO(Unit):
  match xs:
    case Nil{}:
      fail(usage())
    case Con{prog, rest}:
      match rest:
        case Nil{}:
          fail(usage())
        case Con{+cmd, args}:
          run.cmd(String.eq(cmd, "line_range"), cmd, args)

def main() -> IO(Unit):
  do IO<Unit>:
    xs : List<String> <- IO.args()
    run(xs)
