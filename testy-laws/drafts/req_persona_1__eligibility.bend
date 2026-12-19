import Base
import ../model.bend as M

law req_persona_1__eligibility:
  for +now: Nat
  for +approved: Nat
  for +aud: Nat
  for +from: Nat
  for +to: Nat
  for +expires: Nat
  for +revoked: Nat
  for +gen: Nat
  for +cur: Nat
  {M.Verdict.ok(M.fact_of(now, approved, aud, from, to, expires, revoked, gen, cur)) == Bool.and(
    Bool.and(Nat.is_le(1n, approved), Nat.is_le(approved, now)),
    Bool.and(
      Nat.is_eq(aud, 1n),
      Bool.and(
        Bool.or(Nat.is_eq(from, 0n), Nat.is_le(from, now)),
        Bool.and(
          Bool.or(Nat.is_eq(to, 0n), Bool.not(Nat.is_le(to, now))),
          Bool.and(
            Bool.or(Nat.is_eq(expires, 0n), Bool.not(Nat.is_le(expires, now))),
            Bool.and(Nat.is_eq(revoked, 0n), Nat.is_eq(gen, cur))))))) : Bool}
