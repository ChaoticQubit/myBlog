import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isValidRange, parsePin, pinUrl, type Sha, type SourcePin } from "./pin";

export const GITHUB_API = "https://api.github.com";
export const MAX_FILE_BYTES = 1_000_000;
export const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 2_000_000;
const MAX_COMPARE_BYTES = 16_000_000;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const SEGMENT_PATTERN = /^[A-Za-z0-9._+@-]{1,100}$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export type PinClientOptions = {
  readonly baseUrl?: string;
  readonly token?: string;
  readonly timeoutMs?: number;
};

export type Unavailable = { readonly status: "unavailable"; readonly reason: string };
export type Invalid = { readonly status: "invalid"; readonly reason: string };
export type RefOutcome =
  | { readonly status: "resolved"; readonly sha: Sha; readonly repositoryId: number }
  | Unavailable
  | Invalid;
export type PinOutcome =
  | {
      readonly status: "verified";
      readonly pin: SourcePin;
      readonly commit: Sha;
      readonly repositoryId: number;
      readonly lineCount: number;
      readonly url: string;
      readonly verifiedAt: string;
    }
  | Unavailable
  | Invalid;

type Fetched =
  | { readonly kind: "ok"; readonly body: unknown }
  | { readonly kind: "status"; readonly code: number }
  | { readonly kind: "failed"; readonly outcome: Unavailable | Invalid };

function unavailable(reason: string): Unavailable {
  return { status: "unavailable", reason };
}

function invalid(reason: string): Invalid {
  return { status: "invalid", reason };
}

function baseOf(options: PinClientOptions): string | Invalid {
  const raw = options.baseUrl ?? GITHUB_API;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalid("base URL is not a valid URL");
  }
  const github = url.origin === GITHUB_API;
  const loopback = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if (!(github || loopback) || url.pathname !== "/" || url.username !== "" || url.search !== "") {
    return invalid("only https://api.github.com is allowed");
  }
  return url.origin;
}

function tokenOf(options: PinClientOptions): string {
  return options.token ?? process.env.GITHUB_TOKEN ?? "";
}

async function readBounded(response: Response, limit: number): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function getJson(
  url: string,
  options: PinClientOptions,
  limit: number = MAX_RESPONSE_BYTES,
): Promise<Fetched> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  assert.ok(timeoutMs > 0 && Number.isFinite(timeoutMs), "timeout must be a positive number");
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "myblog-pin-check",
  };
  const token = new URL(url).origin === GITHUB_API ? tokenOf(options) : "";
  if (token !== "") headers.authorization = `Bearer ${token}`;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(url, { headers, redirect: "manual", signal });
    if (response.status !== 200) {
      await response.body?.cancel();
      return { kind: "status", code: response.status };
    }
    const bytes = await readBounded(response, limit);
    if (bytes === null) return { kind: "failed", outcome: invalid("response is too large") };
    try {
      return { kind: "ok", body: JSON.parse(new TextDecoder().decode(bytes)) };
    } catch {
      return { kind: "failed", outcome: unavailable("GitHub sent a malformed response") };
    }
  } catch {
    const reason = signal.aborted ? "GitHub timed out" : "GitHub could not be reached";
    return { kind: "failed", outcome: unavailable(reason) };
  }
}

function unavailableStatus(code: number): Unavailable {
  if (code === 401 || code === 403 || code === 429) {
    return unavailable(`GitHub refused access (${code})`);
  }
  if (code >= 300 && code < 400) return unavailable(`GitHub redirected (${code})`);
  return unavailable(`GitHub answered ${code}`);
}

function repoProblem(owner: string, repo: string): string | null {
  try {
    parsePin({
      id: "x",
      owner,
      repo,
      commit: "0".repeat(40),
      path: "x",
      label: "x",
      primary: false,
    });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "invalid repository";
  }
}

function refProblem(ref: string): string | null {
  if (ref.length === 0 || ref.length > 255) return "ref must be 1 to 255 characters";
  const segments = ref.split("/");
  for (const segment of segments) {
    if (segment === "." || segment === ".." || !SEGMENT_PATTERN.test(segment)) {
      return "ref has an empty, traversing or unsafe segment";
    }
  }
  if (ref.includes("..")) return "ref must not contain two dots in a row";
  if (segments.length > 1 && segments[0] !== "heads" && segments[0] !== "tags") {
    return "a ref with slashes must be heads/<name> or tags/<name>";
  }
  return null;
}

function branchPath(branch: string): string | null {
  if (branch.length === 0 || branch.length > 255) return null;
  const segments = branch.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") return null;
    for (const char of segment) {
      const code = char.charCodeAt(0);
      if (code < 0x20 || code === 0x7f) return null;
    }
  }
  return segments.map(encodeURIComponent).join("/");
}

async function checkRepository(
  base: string,
  owner: string,
  repo: string,
  sha: Sha,
  options: PinClientOptions,
): Promise<{ repositoryId: number } | Unavailable | Invalid> {
  const root = `${base}/repos/${owner}/${repo}`;
  const repository = await getJson(root, options);
  if (repository.kind === "failed") return repository.outcome;
  if (repository.kind === "status") return unavailableStatus(repository.code);
  const info = repository.body as {
    id?: unknown;
    private?: unknown;
    visibility?: unknown;
    default_branch?: unknown;
  } | null;
  if (info === null || typeof info !== "object") {
    return unavailable("GitHub sent a malformed response");
  }
  if (info.private !== false || info.visibility !== "public") {
    return invalid("repository is not public");
  }
  const branch = typeof info.default_branch === "string" ? branchPath(info.default_branch) : null;
  if (
    typeof info.id !== "number" ||
    !Number.isSafeInteger(info.id) ||
    info.id <= 0 ||
    branch === null
  ) {
    return unavailable("GitHub sent a malformed response");
  }
  const compare = await getJson(
    `${root}/compare/${branch}...${sha}?per_page=1`,
    options,
    MAX_COMPARE_BYTES,
  );
  if (compare.kind === "failed") return compare.outcome;
  if (compare.kind === "status") {
    if (compare.code === 404 || compare.code === 422) {
      return invalid("commit not on the default branch");
    }
    return unavailableStatus(compare.code);
  }
  const status = (compare.body as { status?: unknown } | null)?.status;
  if (status !== "behind" && status !== "identical") {
    return invalid("commit not on the default branch");
  }
  return { repositoryId: info.id };
}

/**
 * Resolve a branch, tag or full or short SHA to a full 40 character commit SHA
 * through the GitHub commit endpoint, then require the repository to be public
 * and the commit to lie on its default branch. A ref with slashes must be
 * written heads/<name> or tags/<name>. A blob hash is never accepted. Never throws.
 */
export async function resolveRef(
  owner: string,
  repo: string,
  ref: string,
  options: PinClientOptions = {},
): Promise<RefOutcome> {
  const repoIssue = repoProblem(owner, repo);
  if (repoIssue !== null) return invalid(repoIssue);
  const refIssue = refProblem(ref);
  if (refIssue !== null) return invalid(refIssue);
  const base = baseOf(options);
  if (typeof base !== "string") return base;
  const selector = ref.split("/").map(encodeURIComponent).join("/");
  const fetched = await getJson(`${base}/repos/${owner}/${repo}/commits/${selector}`, options);
  if (fetched.kind === "failed") return fetched.outcome;
  if (fetched.kind === "status") {
    if (fetched.code === 422) return invalid("ref is not a commit");
    return unavailableStatus(fetched.code);
  }
  const sha = (fetched.body as { sha?: unknown } | null)?.sha;
  if (typeof sha !== "string" || !SHA_PATTERN.test(sha)) {
    return invalid("GitHub did not return a full commit SHA");
  }
  const checked = await checkRepository(base, owner, repo, sha as Sha, options);
  if ("status" in checked) return checked;
  return { status: "resolved", sha: sha as Sha, repositoryId: checked.repositoryId };
}

function countLines(text: string): number {
  if (text === "") return 0;
  let lines = 1;
  for (const char of text) if (char === "\n") lines += 1;
  return text.endsWith("\n") ? lines - 1 : lines;
}

function gitBlobSha(bytes: Uint8Array): string {
  const hash = createHash("sha1");
  hash.update(`blob ${bytes.length}\0`);
  hash.update(bytes);
  return hash.digest("hex");
}

function decodeFile(body: unknown): { text: string } | Unavailable | Invalid {
  if (Array.isArray(body)) return invalid("path is a directory");
  const file = body as {
    type?: unknown;
    sha?: unknown;
    size?: unknown;
    encoding?: unknown;
    content?: unknown;
  };
  if (file === null || typeof file !== "object") return unavailable("malformed response");
  if (file.type !== "file") return invalid("path is not a file");
  if (typeof file.size !== "number") return unavailable("GitHub sent a malformed response");
  if (file.size > MAX_FILE_BYTES) return invalid(`file is larger than ${MAX_FILE_BYTES} bytes`);
  if (file.encoding !== "base64" || typeof file.content !== "string") {
    return unavailable("GitHub sent a malformed response");
  }
  const bytes = Buffer.from(file.content.replace(/\s/g, ""), "base64");
  if (bytes.length !== file.size) return unavailable("GitHub sent a malformed response");
  if (typeof file.sha !== "string") return unavailable("GitHub sent a malformed response");
  if (gitBlobSha(bytes) !== file.sha) return invalid("path is not a regular file");
  if (bytes.includes(0)) return invalid("file is binary");
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return invalid("file is not UTF-8 text");
  }
}

/**
 * Verify a pin at its own commit: the commit exists and is a commit, the path
 * is a text file of bounded size at that commit, and the line range lies
 * inside the real lines. The repository must be public and the commit on its
 * default branch. No branch is ever used to read the file. Never throws.
 */
export async function verifyPin(
  input: SourcePin,
  options: PinClientOptions = {},
): Promise<PinOutcome> {
  let pin: SourcePin;
  try {
    pin = parsePin(input);
  } catch (error) {
    return invalid(error instanceof Error ? error.message : "invalid pin");
  }
  const base = baseOf(options);
  if (typeof base !== "string") return base;

  const commit = await resolveRef(pin.owner, pin.repo, pin.commit, options);
  if (commit.status !== "resolved") return commit;
  if (commit.sha !== pin.commit) return invalid("GitHub resolved the commit to a different SHA");

  const path = pin.path.split("/").map(encodeURIComponent).join("/");
  const url = `${base}/repos/${pin.owner}/${pin.repo}/contents/${path}?ref=${pin.commit}`;
  const fetched = await getJson(url, options);
  if (fetched.kind === "failed") return fetched.outcome;
  if (fetched.kind === "status") {
    if (fetched.code === 404) return invalid("path does not exist at the pinned commit");
    return unavailableStatus(fetched.code);
  }
  const file = decodeFile(fetched.body);
  if ("status" in file) return file;

  const lineCount = countLines(file.text);
  if (pin.lines !== undefined) {
    const { start, end } = pin.lines;
    if (!isValidRange(start, end, lineCount)) {
      return invalid(`lines ${start}-${end} are outside the ${lineCount} lines of the file`);
    }
  }
  return {
    status: "verified",
    pin,
    commit: pin.commit,
    repositoryId: commit.repositoryId,
    lineCount,
    url: pinUrl(pin),
    verifiedAt: new Date().toISOString(),
  };
}
