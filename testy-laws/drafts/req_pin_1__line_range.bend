import Base
import ../model.bend as M

law req_pin_1__line_range:
  for +start: Nat
  for +end_line: Nat
  for +line_count: Nat
  {M.Range.valid(M.line_range(start, end_line, line_count)) == Bool.and(Nat.is_le(1n, start), Bool.and(Nat.is_le(start, end_line), Nat.is_le(end_line, line_count))) : Bool}
