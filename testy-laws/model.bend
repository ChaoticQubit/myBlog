import Base

type Range is Data:
  Valid{}
  Invalid{}

def range.pick(within: Bool) -> Range:
  match within:
    case True{}:
      Valid{}
    case False{}:
      Invalid{}

def line_range(+start: Nat, +end_line: Nat, +line_count: Nat) -> Range:
  range.pick(Bool.and(Nat.is_le(1n, start), Bool.and(Nat.is_le(start, end_line), Nat.is_le(end_line, line_count))))

def Range.valid(r: Range) -> Bool:
  match r:
    case Valid{}:
      True{}
    case Invalid{}:
      False{}

type Theme is Data:
  Dark{}
  Light{}

def theme.pick(is_light: Bool) -> Theme:
  match is_light:
    case True{}:
      Light{}
    case False{}:
      Dark{}

def theme_of(+code: Nat) -> Theme:
  theme.pick(Nat.is_eq(code, 2n))

def Theme.light(t: Theme) -> Bool:
  match t:
    case Light{}:
      True{}
    case Dark{}:
      False{}

type Ref is Data:
  Numbered{n: Nat}
  Unnumbered{}

def ref.pick(within: Bool, +pos: Nat) -> Ref:
  match within:
    case True{}:
      Numbered{pos}
    case False{}:
      Unnumbered{}

def ref_of(+pos: Nat) -> Ref:
  ref.pick(Bool.and(Nat.is_le(1n, pos), Nat.is_le(pos, 3n)), pos)

def Ref.shown(r: Ref) -> Bool:
  match r:
    case Numbered{n}:
      True{}
    case Unnumbered{}:
      False{}

def Ref.num(r: Ref) -> Nat:
  match r:
    case Numbered{+n}:
      n
    case Unnumbered{}:
      0n

type Live is Data:
  Active{n: Nat}
  Idle{}

def in_range(+n: Nat, +total: Nat) -> Bool:
  Bool.and(Nat.is_le(1n, n), Nat.is_le(n, total))

def live.keep(held: Bool, +cur: Nat) -> Live:
  match held:
    case True{}:
      Active{cur}
    case False{}:
      Idle{}

def live.pick(moves: Bool, +pos: Nat, held: Bool, +cur: Nat) -> Live:
  match moves:
    case True{}:
      Active{pos}
    case False{}:
      live.keep(held, cur)

def live_of(+total: Nat, +cur: Nat, +pos: Nat) -> Live:
  live.pick(in_range(pos, total), pos, in_range(cur, total), cur)

def Live.held(l: Live) -> Bool:
  match l:
    case Active{n}:
      True{}
    case Idle{}:
      False{}

def Live.at(l: Live) -> Nat:
  match l:
    case Active{+n}:
      n
    case Idle{}:
      0n

type Verdict is Data:
  Usable{}
  Refused{}

def Verdict.ok(v: Verdict) -> Bool:
  match v:
    case Usable{}:
      True{}
    case Refused{}:
      False{}

def gate(ok: Bool, v: Verdict) -> Verdict:
  match ok:
    case True{}:
      v
    case False{}:
      Refused{}

def elig.all(a: Bool, b: Bool, c: Bool, d: Bool, e: Bool, f: Bool, g: Bool) -> Verdict:
  gate(a, gate(b, gate(c, gate(d, gate(e, gate(f, gate(g, Usable{})))))))

def fact_of(+now: Nat, +approved: Nat, +aud: Nat, +from: Nat, +to: Nat, +expires: Nat, +revoked: Nat, +gen: Nat, +cur: Nat) -> Verdict:
  elig.all(
    Bool.and(Nat.is_le(1n, approved), Nat.is_le(approved, now)),
    Nat.is_eq(aud, 1n),
    Bool.or(Nat.is_eq(from, 0n), Nat.is_le(from, now)),
    Bool.or(Nat.is_eq(to, 0n), Bool.not(Nat.is_le(to, now))),
    Bool.or(Nat.is_eq(expires, 0n), Bool.not(Nat.is_le(expires, now))),
    Nat.is_eq(revoked, 0n),
    Nat.is_eq(gen, cur))
