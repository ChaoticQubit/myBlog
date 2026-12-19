import Base
import ../model.bend as M
import ../drafts/req_resume_1__one_active.bend as Laws

def keep_held(held: Bool, +cur: Nat) -> {M.Live.held(M.live.keep(held, cur)) == held : Bool}:
  match held:
    case True{}:
      {==}
    case False{}:
      {==}

def pick_held(moves: Bool, +pos: Nat, held: Bool, +cur: Nat) -> {M.Live.held(M.live.pick(moves, pos, held, cur)) == Bool.or(moves, held) : Bool}:
  match moves:
    case True{}:
      {==}
    case False{}:
      keep_held(held, cur)

def Laws.req_resume_1__one_active(total, cur, pos):
  pick_held(M.in_range(pos, total), pos, M.in_range(cur, total), cur)
