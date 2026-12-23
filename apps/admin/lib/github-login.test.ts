import { describe, expect, test } from "bun:test";
import { defaultGithubLogin, isGithubLogin } from "./github-login.ts";

describe("isGithubLogin", () => {
  test("accepts 1 to 39 alphanumerics with single inner hyphens", () => {
    for (const ok of ["a", "A1", "octo-cat", "a-b-c", "x".repeat(39), "0"])
      expect(isGithubLogin(ok)).toBe(true);
  });

  test("refuses empty, long, edge or doubled hyphens and other characters", () => {
    for (const bad of [
      "",
      "x".repeat(40),
      "-a",
      "a-",
      "a--b",
      "a b",
      "a_b",
      "a.b",
      "é",
      "<b>",
      "a/b",
      " a",
    ])
      expect(isGithubLogin(bad)).toBe(false);
    for (const notString of [undefined, null, 1, {}]) expect(isGithubLogin(notString)).toBe(false);
  });
});

describe("defaultGithubLogin", () => {
  test("returns the configured login", () => {
    expect(defaultGithubLogin({ GITHUB_LOGIN: "octo-cat" })).toBe("octo-cat");
  });

  test("returns an empty string when unset, blank or invalid", () => {
    expect(defaultGithubLogin({})).toBe("");
    expect(defaultGithubLogin({ GITHUB_LOGIN: "" })).toBe("");
    expect(defaultGithubLogin({ GITHUB_LOGIN: "  " })).toBe("");
    expect(defaultGithubLogin({ GITHUB_LOGIN: "-bad-" })).toBe("");
    expect(defaultGithubLogin({ GITHUB_LOGIN: '"><script>' })).toBe("");
  });
});
