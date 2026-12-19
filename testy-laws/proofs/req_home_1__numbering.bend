import Base
import ../model.bend as M
import ../drafts/req_home_1__numbering.bend as Laws

def pick_shown(b: Bool, +pos: Nat) -> {M.Ref.shown(M.ref.pick(b, pos)) == b : Bool}:
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.req_home_1__numbering(pos):
  pick_shown(Bool.and(Nat.is_le(1n, pos), Nat.is_le(pos, 3n)), pos)
