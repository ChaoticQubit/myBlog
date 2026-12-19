import Base
import ../model.bend as M
import ../drafts/req_theme_1__dark_fallback.bend as Laws

def pick_light(b: Bool) -> {M.Theme.light(M.theme.pick(b)) == b : Bool}:
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.req_theme_1__dark_fallback(code):
  pick_light(Nat.is_eq(code, 2n))
