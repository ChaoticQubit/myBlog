import Base
import ../model.bend as M
import ../drafts/req_pin_1__line_range.bend as Laws

def pick_valid(b: Bool) -> {M.Range.valid(M.range.pick(b)) == b : Bool}:
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.req_pin_1__line_range(start, end_line, line_count):
  pick_valid(Bool.and(Nat.is_le(1n, start), Bool.and(Nat.is_le(start, end_line), Nat.is_le(end_line, line_count))))
