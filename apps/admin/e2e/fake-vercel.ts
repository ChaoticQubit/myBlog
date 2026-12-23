import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export const FAKE_TOKEN = "fake-vercel-token-0123456789";

export type FakeVariable = {
  id: string;
  key: string;
  value: string;
  type: string;
  target: string[];
  updatedAt: number;
};
export type FakeRequest = { method: string; path: string; body: unknown };
export type FakeProject = { id: string; name: string; teamId: string | null; linked: boolean };

const PROJECTS: FakeProject[] = [
  { id: "prj_personal", name: "sample-site", teamId: null, linked: true },
  { id: "prj_team", name: "team-site", teamId: "team_sample", linked: true },
  { id: "prj_loose", name: "no-repository", teamId: null, linked: false },
];

/**
 * A stand-in for the parts of Vercel's REST API the admin calls, shaped as the documentation
 * and the published OpenAPI description give them. It keeps what it was sent.
 */
export function fakeVercel() {
  const state = {
    variables: new Map<string, FakeVariable[]>(),
    requests: [] as FakeRequest[],
    deployments: [] as Record<string, unknown>[],
    refuse: new Set<string>(),
    deployStatus: 200,
    silent: false,
    pageSize: 1,
    clock: 1_000_000,
  };

  const writes = () => state.requests.filter((request) => request.method !== "GET");

  function answer(response: ServerResponse, status: number, body: unknown) {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  }

  function upsert(project: string, asked: URL, body: Record<string, unknown>) {
    const all = state.variables.get(project) ?? [];
    state.variables.set(project, all);
    const key = String(body.key);
    const target = body.target as string[];
    const found = all.find((v) => v.key === key && v.target.some((t) => target.includes(t)));
    if (state.refuse.has(key) || (found && asked.searchParams.get("upsert") !== "true")) {
      const message = `refused ${String(body.value)}`;
      const error = { code: "ENV_CONFLICT", key, message, value: body.value };
      return { created: [], failed: [{ error }] };
    }
    state.clock += 1;
    const next = {
      id: found?.id ?? `env_${state.clock}`,
      key,
      value: String(body.value),
      type: String(body.type),
      target,
      updatedAt: state.clock,
    };
    if (found) all.splice(all.indexOf(found), 1, next);
    else all.push(next);
    return { created: { id: next.id, key }, failed: [] };
  }

  function projects(response: ServerResponse, asked: URL, teamId: string | null) {
    const mine = PROJECTS.filter((project) => project.teamId === teamId);
    const from = Number(asked.searchParams.get("from") ?? 0);
    const next = from + state.pageSize < mine.length ? from + state.pageSize : null;
    answer(response, 200, {
      projects: mine.slice(from, from + state.pageSize).map(({ id, name }) => ({ id, name })),
      pagination: { count: state.pageSize, next },
    });
  }

  function deploy(response: ServerResponse) {
    if (state.deployStatus !== 200) {
      const error = { code: "internal_server_error", message: "x" };
      return answer(response, state.deployStatus, { error });
    }
    state.deployments.unshift({ uid: "dpl_new", state: "BUILDING", created: Date.now() });
    answer(response, 200, { id: "dpl_new", readyState: "QUEUED" });
  }

  function handle(
    method: string,
    asked: URL,
    body: Record<string, unknown>,
    response: ServerResponse,
  ) {
    const path = asked.pathname;
    const teamId = asked.searchParams.get("teamId");
    if (path === "/v2/user") return answer(response, 200, { user: { id: "user_sample" } });
    if (path === "/v2/teams") {
      const teams = [{ id: "team_sample", slug: "sample-team", name: "Sample team" }];
      return answer(response, 200, { teams, pagination: { count: 1, next: null } });
    }
    if (path === "/v10/projects") return projects(response, asked, teamId);
    if (path === "/v7/deployments") {
      return answer(response, 200, { deployments: state.deployments.slice(0, 1) });
    }
    if (path === "/v13/deployments" && method === "POST") return deploy(response);
    const [, id, env] = /^\/(?:v9|v10)\/projects\/([^/]+)(\/env)?$/.exec(path) ?? [];
    const project = PROJECTS.find((known) => known.id === id && known.teamId === teamId);
    if (!project) return answer(response, 404, { error: { code: "not_found" } });
    if (!env) {
      const link = { type: "github", repoId: 4242, productionBranch: "prod" };
      const linked = project.linked ? { link } : {};
      return answer(response, 200, { id, name: project.name, ...linked });
    }
    if (method === "POST") return answer(response, 201, upsert(project.id, asked, body));
    const envs = (state.variables.get(project.id) ?? []).map(({ value, ...rest }) =>
      rest.type === "sensitive" ? rest : { ...rest, value: "ciphertext" },
    );
    return answer(response, 200, { envs });
  }

  async function read(request: IncomingMessage): Promise<Record<string, unknown>> {
    let text = "";
    for await (const chunk of request) text += chunk;
    return text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
  }

  const server = createServer(async (request, response) => {
    const asked = new URL(request.url ?? "/", "http://fake");
    const body = await read(request);
    const method = request.method ?? "GET";
    state.requests.push({ method, path: `${asked.pathname}${asked.search}`, body });
    if (request.headers.authorization !== `Bearer ${FAKE_TOKEN}`) {
      return answer(response, 403, { error: { code: "forbidden", invalidToken: true } });
    }
    if (!state.silent) handle(method, asked, body, response);
  });

  return {
    state,
    writes,
    start: (port = 0) =>
      new Promise<string>((done) => {
        server.listen(port, "127.0.0.1", () => {
          const at = server.address();
          done(`http://127.0.0.1:${typeof at === "object" && at ? at.port : port}`);
        });
      }),
    stop: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
