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
