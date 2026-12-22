import assert from "node:assert/strict";
import { assertRole, closeAll, connect, type Env } from "../packages/db/src/client";
import { isLocalHost } from "../packages/db/src/tls";
import { type OwnerDb, readWorking } from "../packages/site/src/working";
import { hostOf } from "./db";
import {
  COLUMNS,
  ImportError,
  type Item,
  type Link,
  type Part,
  type Row,
  type Table,
} from "./import-content-items";
import { readSource } from "./import-content-source";

const USAGE = "usage: bun scripts/import-content.ts --from <folder> --target local [--write]";
const LEDGER = "import_content";
const URL_NAME = "DATABASE_URL_OWNER_ADMIN";

export type Args = { readonly from: string; readonly write: boolean };

export type Summary = {
  readonly created: readonly string[];
  readonly unchanged: readonly string[];
  readonly skipped: readonly string[];
  readonly warnings: readonly string[];
};

export type Options = Args & { readonly env: Env; readonly log: (line: string) => void };

type Tx = Parameters<Parameters<OwnerDb["sql"]["begin"]>[1]>[0];

class DryRun extends Error {}

export function parseArgs(argv: readonly string[]): Args {
  let from: string | undefined;
  let target: string | undefined;
  let write = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--write" && !write) write = true;
    else if (arg === "--from" && from === undefined) from = argv[++i];
    else if (arg === "--target" && target === undefined) target = argv[++i];
    else throw new ImportError(USAGE);
  }
  if (from === undefined || from === "" || target !== "local") throw new ImportError(USAGE);
  return { from, write };
}

export function checkTarget(env: Env): void {
  const url = env[URL_NAME] ?? "";
  if (url === "") throw new ImportError(`${URL_NAME} is not set`);
  let host: string;
  try {
    host = hostOf(url);
  } catch {
    throw new ImportError(`${URL_NAME} is not a valid URL`);
  }
  if (!isLocalHost(host)) throw new ImportError(`${URL_NAME} must point at a local host`);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const entries = Object.entries(value)
    .filter(([, inner]) => inner !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, inner]) => `${JSON.stringify(key)}:${canonical(inner)}`);
  return `{${entries.join(",")}}`;
}

/**
 * The planned or stored rows of one item as one comparable string, without ids.
 */
export function fingerprint(parts: readonly Part[]): string {
  return canonical(
    parts.map(({ table, rows }) => {
      const picked = rows.map((row) =>
        canonical(Object.fromEntries(COLUMNS[table].map((column) => [column, row[column]]))),
      );
      return [table, picked.sort()];
    }),
  );
}

const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(", ");

async function select(tx: Tx, table: Table, match: Row, order: string): Promise<Row[]> {
  const keys = Object.keys(match);
  const where = keys.map((key, i) => `"${key}"::text = $${i + 1}`).join(" and ");
  const rows = await tx.unsafe<{ row: string }[]>(
    `select to_jsonb(t)::text as row from "${table}" t ${where === "" ? "" : `where ${where}`}
     order by "${order}"`,
    keys.map((key) => String(match[key])),
  );
  return rows.map(({ row }) => JSON.parse(row) as Row);
}

export async function insert(tx: Tx, table: Table, rows: readonly Row[]): Promise<void> {
  assert.ok(Object.hasOwn(COLUMNS, table), `the import does not write the table ${table}`);
  if (rows.length === 0) return;
  const extra = ["id", "article_id"].filter((column) => rows[0]?.[column] !== undefined);
  const columns = quoted([...extra, ...COLUMNS[table]]);
  await tx.unsafe(
    `insert into "${table}" (${columns})
     select ${columns} from jsonb_populate_recordset(null::"${table}", $1::text::jsonb)`,
    [JSON.stringify(rows)],
  );
}

async function stored(tx: Tx, item: Item): Promise<Part[] | undefined> {
  const { table, match, order } = item.head;
  const head = await select(tx, table, match, order);
  if (head.length === 0) return undefined;
  const parts: Part[] = [{ table, rows: head }];
  for (const child of item.children) {
    const rows = await select(tx, child.table, { article_id: head[0]?.id }, "key");
    parts.push({ table: child.table, rows });
  }
  return parts;
}

async function create(tx: Tx, item: Item): Promise<readonly Row[]> {
  try {
    await insert(tx, item.head.table, item.head.rows);
    const id = item.head.rows[0]?.id;
    for (const child of item.children) {
      await insert(
        tx,
        child.table,
        child.rows.map((row) => ({ ...row, article_id: id })),
      );
    }
  } catch (error) {
    const { message, constraint_name } = error as Error & { constraint_name?: string };
    const named = constraint_name === undefined ? "" : ` (${constraint_name})`;
    throw new ImportError(`${item.file}: the database refused ${item.name}: ${message}${named}`);
  }
  const kept = (await stored(tx, item)) ?? [];
  const problems = item.verify(kept);
  if (fingerprint(kept) !== fingerprint([item.head, ...item.children])) {
    problems.push("the stored rows are not the rows that were written");
  }
  if (problems.length > 0) {
    throw new ImportError(
      `${item.file}: nothing was written, ${item.name} did not match after writing: ${problems.join("; ")}`,
    );
  }
  return kept[0]?.rows ?? [];
}

async function readLedger(tx: Tx): Promise<Set<string>> {
  const rows = await tx<{ value: string }[]>`
    select value::text as value from settings where key = ${LEDGER}`;
  const value = rows[0] === undefined ? [] : (JSON.parse(rows[0].value) as unknown);
  if (!Array.isArray(value) || value.some((key) => typeof key !== "string")) {
    throw new ImportError(`the settings row ${LEDGER} is not a list of imported items`);
  }
  return new Set(value as string[]);
}

async function writeLedger(tx: Tx, keys: ReadonlySet<string>): Promise<void> {
  await tx`
    insert into settings (key, value, public)
    values (${LEDGER}, ${JSON.stringify([...keys].sort())}::text::jsonb, false)
    on conflict (key) do update set value = excluded.value, public = false`;
}

async function linkProjects(
  tx: Tx,
  links: readonly Link[],
  ledger: Set<string>,
  out: { created: string[]; unchanged: string[]; warnings: string[] },
): Promise<void> {
  for (const { project, article, file } of links) {
    const key = `link:${project}/${article}`;
    const name = `link ${project} to ${article}`;
    const [found] = await tx<{ id: string }[]>`
      select id::text as id from projects where slug = ${project}`;
    if (found === undefined) {
      out.warnings.push(
        `${file}: project "${project}" is not in the database, so the link is not stored; run the import again once it is`,
      );
      continue;
    }
    if (ledger.has(key)) {
      out.unchanged.push(name);
      continue;
    }
    const added = await tx`
      insert into project_articles (project_id, article_slug, article_id)
      select ${found.id}::bigint, a.slug, a.id from articles a
      where a.slug = ${article}
        and not exists (select from project_articles pa where pa.project_id = ${found.id}::bigint
          and (pa.article_slug = a.slug or pa.article_id = a.id))`;
    ledger.add(key);
    (added.count > 0 ? out.created : out.unchanged).push(name);
  }
  await tx`
    update project_articles pa set article_id = a.id from articles a
    where pa.article_id is null and pa.article_slug = a.slug
      and not exists (select from project_articles other
        where other.project_id = pa.project_id and other.article_id = a.id)`;
}

async function adminProblems(tx: Tx, written: ReadonlyMap<string, string>): Promise<string[]> {
  const inside = { sql: { begin: (_mode: string, work: (sql: Tx) => unknown) => work(tx) } };
  const { problems } = await readWorking(inside as unknown as OwnerDb);
  return problems.flatMap(({ id, path, reason }) => {
    const name = written.get(id);
    return name === undefined
      ? []
      : [`${name}: the admin will refuse to publish ${path}: ${reason}`];
  });
}

/**
 * Copies a content folder into the working tables in one transaction. It only ever adds: a row that
 * is there is never changed, and an item imported before and since removed is not brought back.
 * Without `write` the same work runs and is rolled back.
 */
export async function runImport(options: Options): Promise<Summary> {
  checkTarget(options.env);
  const source = readSource(options.from);
  const out = {
    created: [] as string[],
    unchanged: [] as string[],
    skipped: [] as string[],
    warnings: [...source.warnings],
  };
  const connection = connect("owner_admin", options.env);
  try {
    await assertRole(connection);
    await connection.sql.begin("isolation level serializable", async (tx) => {
      await tx`set local timezone = 'UTC'`;
      await tx`select pg_advisory_xact_lock(hashtext(${LEDGER}))`;
      const ledger = await readLedger(tx);
      const before = canonical([...ledger].sort());
      const written = new Map<string, string>();
      const links: Link[] = [];
      for (const item of source.items) {
        const present = await stored(tx, item);
        const same =
          present !== undefined &&
          fingerprint(present) === fingerprint([item.head, ...item.children]);
        if (present === undefined && ledger.has(item.key)) {
          out.skipped.push(`${item.name}: imported before, since removed or renamed`);
          continue;
        }
        if (present !== undefined && !same) {
          out.skipped.push(`${item.name}: the database differs from ${item.file}; left as it is`);
          continue;
        }
        if (present === undefined) {
          for (const row of await create(tx, item)) {
            written.set(String(row.id ?? row.slug), item.name);
          }
          if (item.head.table === "profile") written.set("profile", item.name);
          out.created.push(item.name);
        } else out.unchanged.push(item.name);
        ledger.add(item.key);
        const slug = item.head.table === "articles" ? item.head.match.slug : undefined;
        links.push(...source.links.filter((link) => link.article === slug));
      }
      await linkProjects(tx, links, ledger, out);
      if (canonical([...ledger].sort()) !== before) await writeLedger(tx, ledger);
      out.warnings.push(...(await adminProblems(tx, written)));
      if (!options.write) throw new DryRun();
    });
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
  } finally {
    await connection.close();
  }
  report(options, out);
  return out;
}

function report({ write, log }: Options, summary: Summary): void {
  for (const name of summary.created) log(`${write ? "created" : "would create"} ${name}`);
  for (const line of summary.skipped) log(`skipped ${line}`);
  for (const line of summary.warnings) log(`warning: ${line}`);
  log(
    `${write ? "done" : "dry run, nothing was written"}: ${summary.created.length} ${write ? "created" : "to create"}, ${summary.unchanged.length} unchanged, ${summary.skipped.length} skipped, ${summary.warnings.length} warnings`,
  );
}

if (import.meta.main) {
  try {
    const args = parseArgs(process.argv.slice(2));
    await runImport({ ...args, env: process.env, log: (line) => console.log(line) });
    await closeAll();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
