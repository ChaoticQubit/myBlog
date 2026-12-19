import Base
import ../model.bend as M
import ../drafts/req_home_1__numbering.bend as Laws

def is_eq_refl(+n: Nat) -> {Nat.is_eq(n, n) == True{} : Bool}:
  match n:
    case 0n:
      {==}
    case 1n+p:
      is_eq_refl(p)

def pick_ok(b: Bool, +pos: Nat) -> {Bool.and(Bool.not(Bool.xor(M.Ref.shown(M.ref.pick(b, pos)), b)), Nat.is_eq(M.Ref.num(M.ref.pick(b, pos)), Bool.pick(Nat, b, pos, 0n))) == True{} : Bool}:
  match b:
    case True{}:
      is_eq_refl(pos)
    case False{}:
      {==}

def Laws.req_home_1__numbering(pos):
  pick_ok(Bool.and(Nat.is_le(1n, pos), Nat.is_le(pos, 3n)), pos)
