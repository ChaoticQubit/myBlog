import Base
import ../model.bend as M

law req_home_1__numbering:
  for +pos: Nat
  {Bool.and(
    Bool.not(Bool.xor(
      M.Ref.shown(M.ref_of(pos)),
      Bool.and(Nat.is_le(1n, pos), Nat.is_le(pos, 3n)))),
    Nat.is_eq(
      M.Ref.num(M.ref_of(pos)),
      Bool.pick(Nat, Bool.and(Nat.is_le(1n, pos), Nat.is_le(pos, 3n)), pos, 0n))) == True{} : Bool}
