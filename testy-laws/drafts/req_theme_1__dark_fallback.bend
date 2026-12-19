import Base
import ../model.bend as M

law req_theme_1__dark_fallback:
  for +code: Nat
  {M.Theme.light(M.theme_of(code)) == Nat.is_eq(code, 2n) : Bool}
