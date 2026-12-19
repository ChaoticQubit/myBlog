import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadEssays } from "../packages/content/src/load";
import { loadResume } from "../packages/content/src/resume";
import { loadUnfinished } from "../packages/content/src/unfinished";
import { assertRole, closeAll, connect, type Env } from "../packages/db/src/client";
import { isLocalHost } from "../packages/db/src/tls";
import {
  EMBED_MAX_CHARS,
  EMBED_VERSION,
  EmbedError,
  type EmbedOptions,
  embedAll,
} from "../packages/search/src/embed";
import {
  collectPassages,
  type FactForIndex,
  factPassages,
  PASSAGE_KINDS,
  type Passage,
  type PublicProject,
} from "../packages/search/src/passages";
import { hostOf, readDotenvFile } from "./db";

export type ReindexInput = { commit: string; changed: string[] };
export type Reindex = (input: ReindexInput) => Promise<void>;

/**
 * The default hook of `publish()`: it only checks its input and touches nothing. The command line
 * passes `reindexProd` instead, so a test that calls `publish()` can never reach prod.
 */
export const reindex: Reindex = async (input) => {
  assert.match(input.commit, /^[0-9a-f]{40}$/, "reindex needs a full commit id");
  assert.ok(input.changed.length > 0, "reindex needs at least one changed path");
};

export type Target = "local" | "prod";

export class ReindexError extends Error {}

export type Config = {
  readonly target: Target;
  readonly indexerUrl: string;
  readonly readerUrl: string;
  readonly embedUrl: string;
  readonly embedSecret: string;
  readonly rootCert: string;
};

export type Embed = (texts: readonly string[], options: EmbedOptions) => Promise<number[][]>;

export type RunOptions = {
  readonly root: string;
  readonly commit?: string;
  readonly embed?: Embed;
  readonly fetch?: typeof fetch;
};

export type RunResult = {
  readonly generation: number;
  readonly passages: number;
  readonly reused: number;
  readonly embedded: number;
  readonly withoutVector: number;
  readonly failure?: string;
};

const ADVISORY_KEY = "myblog.search_passages.reindex";

function takeTarget(value: string | undefined): Target {
  if (value !== "local" && value !== "prod") {
    throw new ReindexError("usage: bun run reindex --target local|prod");
  }
  return value;
}

/** Accepts exactly `--target local|prod`; anything else is refused, never guessed. */
export function parseArgs(argv: readonly string[]): { target: Target } {
  if (argv.length === 2 && argv[0] === "--target") return { target: takeTarget(argv[1]) };
  if (argv.length === 1 && argv[0]?.startsWith("--target=")) {
    return { target: takeTarget(argv[0].slice("--target=".length)) };
  }
  throw new ReindexError("usage: bun run reindex --target local|prod");
}

function hostMust(name: string, url: string, local: boolean): void {
  let host: string;
  try {
    host = name.endsWith("EMBED_URL") ? new URL(url).hostname : hostOf(url);
  } catch {
    throw new ReindexError(`${name} is not a valid URL`);
  }
  const isLocal = isLocalHost(host) || host === "functions";
  if (isLocal !== local) {
    throw new ReindexError(
      local ? `${name} must point at a local host` : `${name} must not point at a local host`,
    );
  }
}

/**
 * Picks the connections for one target and refuses a mismatch. Local reads DATABASE_URL_INDEXER,
 * DATABASE_URL_WEB_READER, EMBED_URL and EMBED_SECRET from the environment and demands local
 * hosts. Prod reads PROD_INDEXER_URL, PROD_WEB_READER_URL, PROD_EMBED_URL and PROD_EMBED_SECRET
 * from `.env` only, demands remote hosts and an https embed url. It opens no connection.
 */
export function resolveConfig(
  target: Target,
  env: Env,
  dotenv: () => Record<string, string> = () => ({}),
): Config {
  const local = target === "local";
  const source: Env = local ? env : dotenv();
  const names = local
    ? (["DATABASE_URL_INDEXER", "DATABASE_URL_WEB_READER", "EMBED_URL", "EMBED_SECRET"] as const)
    : (["PROD_INDEXER_URL", "PROD_WEB_READER_URL", "PROD_EMBED_URL", "PROD_EMBED_SECRET"] as const);
  const [indexerUrl, readerUrl, embedUrl, embedSecret] = names.map((name) => {
    const value = source[name] ?? "";
    if (value === "") throw new ReindexError(`${name} is not set${local ? "" : " in .env"}`);
    return value;
  }) as [string, string, string, string];
  hostMust(names[0], indexerUrl, local);
  hostMust(names[1], readerUrl, local);
  hostMust(names[2], embedUrl, local);
  if (!local && !embedUrl.startsWith("https://")) {
    throw new ReindexError("PROD_EMBED_URL must start with https://");
  }
  return {
    target,
    indexerUrl,
    readerUrl,
    embedUrl,
    embedSecret,
    rootCert: env.PGSSLROOTCERT ?? "",
  };
}

function git(root: string, args: string[]): Buffer {
  const result = Bun.spawnSync(["git", ...args], { cwd: root });
  if (result.exitCode !== 0) {
    throw new ReindexError(`git ${args[0]} failed: ${result.stderr.toString().trim()}`);
  }
  return Buffer.from(result.stdout);
}

/**
 * Fetches the remote's prod branch into a private ref and returns its commit, so a manual run
 * never indexes a stale local copy of prod. A failed fetch is an error, never a fallback.
 */
export function fetchProdCommit(root: string, remote = "origin"): string {
  const url = git(root, ["remote", "get-url", remote]).toString().trim();
  git(root, [
    "fetch",
    "-q",
    "--no-tags",
    "--no-write-fetch-head",
    url,
    "+refs/heads/prod:refs/publish/prod",
  ]);
  return git(root, ["rev-parse", "--verify", "refs/publish/prod^{commit}"]).toString().trim();
}

/** Writes the `content/` tree of one commit under a fresh directory; a commit without one gives an empty directory. */
export function contentOfCommit(root: string, commit: string): string {
  assert.match(commit, /^[0-9a-f]{40,64}$/, "a full commit id is required");
  const dir = mkdtempSync(join(tmpdir(), "reindex-"));
  if (git(root, ["ls-tree", "--name-only", commit, "content"]).length === 0) return dir;
  const tar = git(root, ["archive", "--format=tar", commit, "content"]);
  const result = Bun.spawnSync(["tar", "-x", "-C", dir], { stdin: tar });
  if (result.exitCode !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new ReindexError(`could not unpack content of ${commit.slice(0, 7)}`);
  }
  return dir;
}

function hasEntries(root: string, folder: string): boolean {
  const dir = join(root, "content", folder);
  return existsSync(dir) && readdirSync(dir).some((name) => /\.(md|markdown)$/i.test(name));
}

type PublicSources = Parameters<typeof collectPassages>[0];

/**
 * Reads only public content: published essays, published unfinished notes and the résumé through
 * their loaders. A prod run takes a commit's content and refuses fixtures, so a folder with no
 * files there means no entries rather than sample text.
 */
export function loadPublic(
  root: string,
  target: Target,
  projects: readonly PublicProject[],
): PublicSources {
  const env: Env = target === "prod" ? { VERCEL_ENV: "production" } : process.env;
  const essays =
    target === "prod" && !hasEntries(root, "writing") ? [] : loadEssays({ root, env }).published;
  const unfinished =
    target === "prod" && !hasEntries(root, "unfinished")
      ? []
      : loadUnfinished({ root, env }).published;
  const resume = loadResume({ root, env });
  if (target === "prod")
    assert.notEqual(resume?.origin, "fixtures", "prod must not index fixtures");
  return { essays, unfinished, resume, projects };
}

type Sql = ReturnType<typeof connect>["sql"];

async function readProjects(sql: Sql): Promise<PublicProject[]> {
  const rows = await sql<PublicProject[]>`
    select slug, title, summary, description, language, topics
    from public_projects order by slug`;
  return [...rows];
}

async function readFacts(sql: Sql): Promise<FactForIndex[]> {
  const rows = await sql<
    { id: string | number; label: string; body: string; generation: number }[]
  >`
    select id, label, body, generation from public_persona_facts order by id`;
  return rows.map((r) => ({
    id: Number(r.id),
    label: r.label,
    body: r.body,
    generation: r.generation,
  }));
}

const vectorText = (vector: readonly number[]): string => `[${vector.join(",")}]`;
const keyOf = (p: { sourceType: string; sourceId: string; revision: string; anchor: string }) =>
  [p.sourceType, p.sourceId, p.revision, p.anchor].join("\0");
const embedInput = (p: Passage): string => `${p.title}\n\n${p.text}`.slice(0, EMBED_MAX_CHARS);

/**
 * Builds the public passages, embeds those whose text is new, and replaces the whole index in one
 * transaction as the `indexer` role: lock, check nobody swapped meanwhile, delete the old
 * generation, insert the new one. Vectors are reused for unchanged passages. If the embed function
 * fails the swap still happens without vectors, so a withdrawal is never held back. Embedding runs
 * before the transaction because the role closes a transaction that idles for 30 seconds.
 */
export async function runReindex(config: Config, options: RunOptions): Promise<RunResult> {
  assert.ok(config.target === "local" || config.target === "prod", "unknown reindex target");
  const embed = options.embed ?? embedAll;
  const reader = connect("web_reader", {
    DATABASE_URL_WEB_READER: config.readerUrl,
    PGSSLROOTCERT: config.rootCert,
  });
  const indexer = connect("indexer", {
    DATABASE_URL_INDEXER: config.indexerUrl,
    PGSSLROOTCERT: config.rootCert,
  });
  let unpacked: string | undefined;
  try {
    await assertRole(reader);
    await assertRole(indexer);
    const projects = await readProjects(reader.sql);
    if (options.commit) unpacked = contentOfCommit(options.root, options.commit);
    const root = unpacked ?? resolve(options.root);
    const passages = await collectPassages(loadPublic(root, config.target, projects));
    const facts = factPassages(await readFacts(reader.sql));

    const before = await indexer.sql<{ generation: number }[]>`
      select coalesce(max(generation), 0)::int as generation from search_passages
      where source_type in ${indexer.sql(PASSAGE_KINDS)}`;
    const observed = before[0]?.generation ?? 0;
    const old = await indexer.sql<
      {
        source_type: string;
        source_id: string;
        revision: string;
        anchor: string;
        title: string;
        text: string;
        vector: string;
      }[]
    >`select source_type, source_id, revision, anchor, title, text, embedding::text as vector
      from search_passages
      where embedding is not null and embedding_version = ${EMBED_VERSION}
        and source_type in ${indexer.sql(PASSAGE_KINDS)}`;
    const known = new Map(
      old.map((row) => [
        keyOf({
          sourceType: row.source_type,
          sourceId: row.source_id,
          revision: row.revision,
          anchor: row.anchor,
        }),
        row,
      ]),
    );

    const vectors = new Map<string, string>();
    const fresh: Passage[] = [];
    for (const passage of passages) {
      const hit = known.get(keyOf(passage));
      if (hit && hit.title === passage.title && hit.text === passage.text) {
        vectors.set(keyOf(passage), hit.vector);
      } else {
        fresh.push(passage);
      }
    }
    let failure: string | undefined;
    if (fresh.length > 0) {
      try {
        const made = await embed(fresh.map(embedInput), {
          url: config.embedUrl,
          secret: config.embedSecret,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        });
        assert.equal(made.length, fresh.length, "one vector per fresh passage");
        for (const [index, passage] of fresh.entries()) {
          vectors.set(keyOf(passage), vectorText(made[index] as number[]));
        }
      } catch (error) {
        if (!(error instanceof EmbedError)) throw error;
        failure = error.message;
      }
    }

    const generation = observed + 1;
    await indexer.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${ADVISORY_KEY}))`;
      const now = await tx<{ generation: number }[]>`
        select coalesce(max(generation), 0)::int as generation from search_passages
        where source_type in ${tx(PASSAGE_KINDS)}`;
      if ((now[0]?.generation ?? 0) !== observed) {
        throw new ReindexError("the index changed during this run; run reindex again");
      }
      await tx`delete from search_passages where source_type in ${tx(PASSAGE_KINDS)}`;
      await tx`delete from search_passages where source_type = 'fact'`;
      for (const f of facts) {
        await tx`
          insert into search_passages
            (source_type, source_id, revision, anchor, url, title, text, audience, generation, valid)
          values
            ('fact', ${f.sourceId}, '', '', ${f.url}, ${f.title}, ${f.text}, 'chat',
             ${f.generation}, true)`;
      }
      for (const p of passages) {
        const vector = vectors.get(keyOf(p)) ?? null;
        await tx`
          insert into search_passages
            (source_type, source_id, revision, anchor, url, title, text, embedding,
             embedding_version, audience, generation, valid, published_on)
          values
            (${p.sourceType}, ${p.sourceId}, ${p.revision}, ${p.anchor}, ${p.url}, ${p.title},
             ${p.text}, ${vector}::extensions.vector, ${vector === null ? null : EMBED_VERSION},
             'public', ${generation}, true, ${p.publishedOn}::date)`;
      }
    });
    const reused = passages.length - fresh.length;
    const embedded = failure === undefined ? fresh.length : 0;
    const result: RunResult = {
      generation,
      passages: passages.length,
      reused,
      embedded,
      withoutVector: passages.length - reused - embedded,
      ...(failure === undefined ? {} : { failure }),
    };
    assert.equal(result.reused + result.embedded + result.withoutVector, result.passages);
    return result;
  } finally {
    if (unpacked) rmSync(unpacked, { recursive: true, force: true });
    await reader.close();
    await indexer.close();
  }
}

export type ProdDeps = {
  readonly root: string;
  readonly env?: Env;
  readonly dotenv: () => Record<string, string>;
  readonly run: typeof runReindex;
};

/**
 * Builds the hook publish calls after a push. It indexes the content of the pushed commit on prod
 * with the credentials from `.env`. An index swapped without vectors fails the hook, so the owner
 * sees that search is keyword-only until the next reindex.
 */
export function makeProdReindex(deps: ProdDeps): Reindex {
  return async (input) => {
    assert.match(input.commit, /^[0-9a-f]{40}$/, "reindex needs a full commit id");
    assert.ok(input.changed.length > 0, "reindex needs at least one changed path");
    const config = resolveConfig("prod", deps.env ?? {}, deps.dotenv);
    const result = await deps.run(config, { root: deps.root, commit: input.commit });
    if (result.failure !== undefined) {
      throw new ReindexError(
        `the index was swapped without vectors (${result.failure}); run bun run reindex --target prod`,
      );
    }
  };
}

export const reindexProd: Reindex = (input) =>
  makeProdReindex({
    root: process.cwd(),
    env: process.env,
    dotenv: () => readDotenvFile(process.cwd()),
    run: runReindex,
  })(input);

if (import.meta.main) {
  try {
    const { target } = parseArgs(process.argv.slice(2));
    const root = process.cwd();
    const config = resolveConfig(target, process.env, () => readDotenvFile(root));
    const commit = target === "prod" ? fetchProdCommit(root) : undefined;
    const result = await runReindex(config, { root, ...(commit ? { commit } : {}) });
    console.log(
      `indexed ${result.passages} passages as generation ${result.generation} (${result.reused} reused, ${result.embedded} embedded, ${result.withoutVector} without vectors)`,
    );
    await closeAll();
    if (result.failure !== undefined) {
      console.error(`semantic search is off until the next reindex: ${result.failure}`);
      process.exit(1);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
