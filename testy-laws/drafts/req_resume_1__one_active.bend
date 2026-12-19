import Base
import ../model.bend as M

law req_resume_1__one_active:
  for +total: Nat
  for +cur: Nat
  for +pos: Nat
  {Bool.and(
    Bool.not(Bool.xor(
      M.Live.held(M.live_of(total, cur, pos)),
      Bool.or(
        Bool.and(Nat.is_le(1n, pos), Nat.is_le(pos, total)),
        Bool.and(Nat.is_le(1n, cur), Nat.is_le(cur, total))))),
    Nat.is_eq(
      M.Live.at(M.live_of(total, cur, pos)),
      Bool.pick(Nat, Bool.and(Nat.is_le(1n, pos), Nat.is_le(pos, total)), pos,
        Bool.pick(Nat, Bool.and(Nat.is_le(1n, cur), Nat.is_le(cur, total)), cur, 0n)))) == True{} : Bool}
