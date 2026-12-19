import Base
import ../model.bend as M
import ../drafts/req_persona_1__eligibility.bend as Laws

def all_ok(a: Bool, b: Bool, c: Bool, d: Bool, e: Bool, f: Bool, g: Bool) -> {M.Verdict.ok(M.elig.all(a, b, c, d, e, f, g)) == Bool.and(a, Bool.and(b, Bool.and(c, Bool.and(d, Bool.and(e, Bool.and(f, g)))))) : Bool}:
  match a:
    case True{}:
      match b:
        case True{}:
          match c:
            case True{}:
              match d:
                case True{}:
                  match e:
                    case True{}:
                      match f:
                        case True{}:
                          match g:
                            case True{}:
                              {==}
                            case False{}:
                              {==}
                        case False{}:
                          {==}
                    case False{}:
                      {==}
                case False{}:
                  {==}
            case False{}:
              {==}
        case False{}:
          {==}
    case False{}:
      {==}

def Laws.req_persona_1__eligibility(now, approved, aud, from, to, expires, revoked, gen, cur):
  all_ok(
    Bool.and(Nat.is_le(1n, approved), Nat.is_le(approved, now)),
    Nat.is_eq(aud, 1n),
    Bool.or(Nat.is_eq(from, 0n), Nat.is_le(from, now)),
    Bool.or(Nat.is_eq(to, 0n), Bool.not(Nat.is_le(to, now))),
    Bool.or(Nat.is_eq(expires, 0n), Bool.not(Nat.is_le(expires, now))),
    Nat.is_eq(revoked, 0n),
    Nat.is_eq(gen, cur))
