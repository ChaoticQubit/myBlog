import Base
import ../model.bend as M
import ../drafts/req_resume_1__one_active.bend as Laws

def is_eq_refl(+n: Nat) -> {Nat.is_eq(n, n) == True{} : Bool}:
  match n:
    case 0n:
      {==}
    case 1n+p:
      is_eq_refl(p)

def pick_ok(moves: Bool, +pos: Nat, held: Bool, +cur: Nat) -> {Bool.and(Bool.not(Bool.xor(M.Live.held(M.live.pick(moves, pos, held, cur)), Bool.or(moves, held))), Nat.is_eq(M.Live.at(M.live.pick(moves, pos, held, cur)), Bool.pick(Nat, moves, pos, Bool.pick(Nat, held, cur, 0n)))) == True{} : Bool}:
  match moves:
    case True{}:
      is_eq_refl(pos)
    case False{}:
      match held:
        case True{}:
          is_eq_refl(cur)
        case False{}:
          {==}

def Laws.req_resume_1__one_active(total, cur, pos):
  pick_ok(Bool.and(Nat.is_le(1n, pos), Nat.is_le(pos, total)), pos, Bool.and(Nat.is_le(1n, cur), Nat.is_le(cur, total)), cur)
