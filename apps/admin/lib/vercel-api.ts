type Env = Readonly<Record<string, string | undefined>>;

const API = "https://api.vercel.com";
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);
const TIMEOUT_MS = 10_000;
const MAX_ANSWER = 4 * 1024 * 1024;
const PAGE = 50;
const MAX_PAGES = 10;
const MAX_TEAMS = 20;
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const CODE = /^[A-Za-z0-9_]{1,60}$/;

export type Failure = "refused" | "unreachable" | "limited" | "unexpected";
export type Answer<T> =
  { readonly ok: true; readonly body: T } | { readonly ok: false; readonly failure: Failure };

export type Project = {
  readonly id: string;
  readonly teamId: string | null;
  readonly name: string;
  readonly team: string | null;
};
export type Repository = { readonly repoId: number; readonly branch: string };
export type Variable = {
  readonly id: string;
  readonly key: string;
  readonly type: string;
  readonly target: readonly string[];
  readonly updatedAt: number;
};
export type Deployment = {
  readonly state: string;
  readonly created: number;
  readonly buildingAt: number | null;
  readonly ready: number | null;
};
type Where = { readonly id: string; readonly teamId: string | null };

/**
 * Vercel's address. The test stack may put its own in its place, only while
 * ADMIN_DEPLOY_ALLOW_LOOPBACK=1 and only for plain http on a loopback host.
 */
export function vercelBase(env: Env): string {
  const raw = env.ADMIN_VERCEL_API_BASE;
  if (!raw || env.ADMIN_DEPLOY_ALLOW_LOOPBACK !== "1") return API;
  const parsed = URL.parse(raw);
  return parsed?.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname) ? parsed.origin : API;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isObject) : [];
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const isId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

async function capped(response: Response): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function failureOf(status: number): Failure {
  if (status === 401 || status === 403) return "refused";
  return status === 429 ? "limited" : "unexpected";
}

/**
 * The calls the admin makes, each with a timeout, a size cap and no followed redirect.
 * Nothing Vercel says in words is passed on, because its errors can repeat a value.
 */
export function vercelApi(token: string, env: Env, timeoutMs = TIMEOUT_MS, deadline?: AbortSignal) {
  async function ask(
    path: string,
    query: Record<string, string | null>,
    body?: unknown,
  ): Promise<Answer<Record<string, unknown>>> {
    const url = new URL(path, vercelBase(env));
    for (const [name, value] of Object.entries(query)) {
      if (value !== null) url.searchParams.set(name, value);
    }
    try {
      const response = await fetch(url, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(deadline ? [deadline] : [])]),
      });
      if (!response.ok) {
        response.body?.cancel().catch(() => {});
        return { ok: false, failure: failureOf(response.status) };
      }
      const answer = await capped(response);
      const parsed: unknown = answer === null ? null : JSON.parse(answer);
      return isObject(parsed) ? { ok: true, body: parsed } : { ok: false, failure: "unexpected" };
    } catch (error) {
      const garbled = error instanceof SyntaxError;
      return { ok: false, failure: garbled ? "unexpected" : "unreachable" };
    }
  }

  async function projectsOf(teamId: string | null, team: string | null) {
    const found: Project[] = [];
    let from: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const asked = await ask("/v10/projects", { teamId, limit: String(PAGE), from });
      if (!asked.ok) return asked;
      for (const { id, name } of list(asked.body.projects)) {
        if (isId(id)) found.push({ id, teamId, name: text(name).slice(0, 100), team });
      }
      const next = isObject(asked.body.pagination) ? asked.body.pagination.next : null;
      if (next === null || next === undefined) break;
      from = String(next);
    }
    return { ok: true as const, body: found };
  }

  const at = ({ id }: Where) => `projects/${encodeURIComponent(id)}`;

  return {
    async projects(): Promise<Answer<Project[]>> {
      const teams = await ask("/v2/teams", { limit: String(MAX_TEAMS) });
      if (!teams.ok) return teams;
      const scopes: [string | null, string | null][] = [[null, null]];
      for (const { id, name, slug } of list(teams.body.teams).slice(0, MAX_TEAMS)) {
        if (isId(id)) scopes.push([id, (text(name) || text(slug)).slice(0, 100)]);
      }
      const found: Project[] = [];
      let failed: Answer<Project[]> | null = null;
      for (const [teamId, team] of scopes) {
        const answer = await projectsOf(teamId, team);
        if (answer.ok) found.push(...answer.body);
        else failed = answer;
      }
      return found.length === 0 && failed ? failed : { ok: true, body: found };
    },

    async repository(project: Where): Promise<Answer<Repository | null>> {
      const asked = await ask(`/v9/${at(project)}`, { teamId: project.teamId });
      if (!asked.ok) return asked;
      const link = isObject(asked.body.link) ? asked.body.link : {};
      const repoId = count(link.repoId);
      const branch = text(link.productionBranch);
      const usable = text(link.type).startsWith("github") && repoId !== null && branch !== "";
      return { ok: true, body: usable ? { repoId, branch } : null };
    },

    async variables(project: Where): Promise<Answer<Variable[]>> {
      const asked = await ask(`/v10/${at(project)}/env`, { teamId: project.teamId });
      if (!asked.ok) return asked;
      if (!Array.isArray(asked.body.envs)) return { ok: false, failure: "unexpected" };
      const found = list(asked.body.envs)
        .filter((entry) => !entry.gitBranch)
        .map((entry) => ({
          id: text(entry.id),
          key: text(entry.key),
          type: text(entry.type),
          target: [entry.target].flat().filter((one): one is string => typeof one === "string"),
          updatedAt: count(entry.updatedAt) ?? 0,
        }));
      return { ok: true, body: found };
    },

    /** Creates or replaces one production variable; a refusal comes back as Vercel's code. */
    async setVariable(
      project: Where,
      variable: { key: string; value: string; type: "sensitive" | "encrypted" },
    ): Promise<Answer<{ code: string | null }>> {
      const query = { teamId: project.teamId, upsert: "true" };
      const body = { ...variable, target: ["production"] };
      const asked = await ask(`/v10/${at(project)}/env`, query, body);
      if (!asked.ok) return asked;
      const [first] = list(asked.body.failed);
      if (!first) return { ok: true, body: { code: null } };
      const code = text(isObject(first.error) ? first.error.code : "");
      return { ok: true, body: { code: CODE.test(code) ? code : "unknown" } };
    },

    async lastDeployment(project: Where): Promise<Answer<Deployment | null>> {
      const query = {
        projectId: project.id,
        teamId: project.teamId,
        target: "production",
        limit: "1",
      };
      const asked = await ask("/v7/deployments", query);
      if (!asked.ok) return asked;
      const [last] = list(asked.body.deployments);
      if (!last) return { ok: true, body: null };
      return {
        ok: true,
        body: {
          state: text(last.state) || text(last.readyState),
          created: count(last.created) ?? count(last.createdAt) ?? 0,
          buildingAt: count(last.buildingAt),
          ready: count(last.ready),
        },
      };
    },

    /** A new production deployment of the branch's newest commit, with today's variables. */
    async deploy(project: Where & { name: string }, repository: Repository) {
      return ask(
        "/v13/deployments",
        { teamId: project.teamId, forceNew: "1" },
        {
          name: project.name,
          project: project.id,
          target: "production",
          gitSource: { type: "github", repoId: repository.repoId, ref: repository.branch },
        },
      );
    },
  };
}
