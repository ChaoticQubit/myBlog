import Base
import ../model.bend as M

law req_resume_1__one_active:
  for +total: Nat
  for +cur: Nat
  for +pos: Nat
  {M.Live.held(M.live_of(total, cur, pos)) == Bool.or(M.in_range(pos, total), M.in_range(cur, total)) : Bool}
