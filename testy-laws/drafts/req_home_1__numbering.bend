import Base
import ../model.bend as M

law req_home_1__numbering:
  for +pos: Nat
  {M.Ref.shown(M.ref_of(pos)) == Bool.and(Nat.is_le(1n, pos), Nat.is_le(pos, 3n)) : Bool}
