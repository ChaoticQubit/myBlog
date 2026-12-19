const LOGIN = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
const MAX_LOGIN = 39;

/**
 * True for a GitHub login: 1 to 39 letters, digits or single hyphens, with no hyphen
 * at either end. Anything that is not a string is refused.
 */
export function isGithubLogin(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_LOGIN && LOGIN.test(value);
}

/**
 * The login the sync form starts with, read from GITHUB_LOGIN on the server.
 * An unset, blank or malformed value gives an empty string, never an error.
 */
export function defaultGithubLogin(env: Record<string, string | undefined>): string {
  const value = env.GITHUB_LOGIN?.trim();
  return isGithubLogin(value) ? value : "";
}
