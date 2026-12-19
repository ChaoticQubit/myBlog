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
