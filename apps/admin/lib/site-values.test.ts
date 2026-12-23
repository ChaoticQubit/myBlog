import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPublicHost, readSources, type Sources, siteValues } from "./site-values.ts";

const PEM = "-----BEGIN CERTIFICATE-----\nc2FtcGxl\n-----END CERTIFICATE-----\n";
const READER = "postgres://web_reader.ref:reader-password-1@pooler.example.com:6543/postgres";
const sources = (dotenv: Record<string, string> = {}, more: Partial<Sources> = {}): Sources => ({
  dotenv: { PROD_WEB_READER_URL: READER, ...dotenv },
  saved: {},
  certificate: null,
  ...more,
});
const one = (name: string, from: Sources) => {
  const found = siteValues(from).find((value) => value.name === name);
  if (!found) throw new Error(`${name} is not listed`);
  return found;
};
const address = (url: string, more: Partial<Sources> = {}) =>
  one("DATABASE_URL_WEB_READER", sources({ PROD_WEB_READER_URL: url }, more));

describe("the database address", () => {
  test("a web_reader address on a public host with a checked certificate is sent", () => {
    for (const url of [
      READER,
      "postgresql://web_reader:p@db.example.com/postgres?sslmode=verify-full",
      "postgres://web_reader:p@8.8.8.8:5432/postgres?sslmode=verify-ca",
    ]) {
      expect(address(url).state).toBe("ready");
    }
    expect(address(`${READER}?sslmode=require`, { certificate: PEM }).state).toBe("ready");
  });

  test("web_reader is accepted alone or with a pooler's project ref, on either pooler port", () => {
    for (const user of ["web_reader", "web_reader.abcdefghij0123456789"]) {
      for (const port of [5432, 6543]) {
        const url = `postgres://${user}:p@aws-0-sample.pooler.supabase.com:${port}/postgres`;
        expect({ url, state: address(url).state }).toEqual({ url, state: "ready" });
      }
    }
  });

  test("no other user name is ever sent, however it is written", () => {
    for (const user of [
      "owner_admin",
      "owner_admin.abc",
      "indexer",
      "indexer.abc",
      "postgres",
      "postgres.abc",
      "web_readerx",
      "web_reader_admin.abc",
      "web_reader.",
      "web_reader.ABC",
      "web_reader.abc.def",
      "web_reader.abc-def",
      "web%5Freader",
      "web_reader%2Eabc",
      "web_reader%00",
      "%77eb_reader",
      "owner_admin%2Eweb_reader",
      "",
    ]) {
      const url = READER.replace("web_reader.ref", user);
      expect({ user, state: address(url).state }).toEqual({ user, state: "refused" });
    }
  });

  test("an address that is local or private is never sent", () => {
    const hosts = [
      "localhost",
      "LOCALHOST",
      "localhost.",
      "app.localhost",
      "127.0.0.1",
      "127.1",
      "2130706433",
      "0x7f000001",
      "0.0.0.0",
      "10.1.2.3",
      "172.16.0.9",
      "172.31.255.1",
      "192.168.1.2",
      "169.254.169.254",
      "100.64.0.1",
      "db",
      "db.local",
      "box.internal",
      "nas.lan",
      "a.home.arpa",
      "[::1]",
      "[::]",
      "[fd00::1]",
      "[fe80::1]",
      "[::ffff:127.0.0.1]",
      "%6cocalhost",
      "one.example.com,localhost",
    ];
    for (const host of hosts) {
      const url = `postgres://web_reader:p@${host}:5432/postgres`;
      expect({ host, state: address(url).state }).toEqual({ host, state: "refused" });
    }
    expect(isPublicHost("[2600:1f18::1]")).toBe(true);
    expect(isPublicHost("aws-0-eu.pooler.example.com")).toBe(true);
  });

  test("an address without a checked certificate is never sent", () => {
    for (const query of ["?sslmode=disable", "?sslmode=prefer", "?sslmode=require", "?sslmode=x"]) {
      expect(address(`${READER}${query}`).state).toBe("refused");
    }
  });

  test("a parameter that could change the host, user or trust is never sent", () => {
    for (const query of ["?host=localhost", "?user=postgres", "?sslrootcert=/x", "?port=1"]) {
      expect(address(`${READER}${query}`).state).toBe("refused");
    }
    expect(address("not a url").state).toBe("refused");
    expect(address("https://web_reader:p@db.example.com/").state).toBe("refused");
  });
});

describe("credentials of others", () => {
  const vercel = "vercel-token-0123456789";
  const github = "github-token-0123456789";

  test("the Vercel token and the GitHub token are never sent, under any name", () => {
    for (const secret of [vercel, github]) {
      const from = sources(
        { PROD_EMBED_SECRET: `x${secret}y`, PERSONA_MODEL: secret, GH_TOKEN: github },
        { saved: { vercel, github, anthropic: secret } },
      );
      for (const name of ["EMBED_SECRET", "PERSONA_MODEL", "ANTHROPIC_API_KEY"]) {
        expect({ name, state: one(name, from).state }).toEqual({ name, state: "refused" });
      }
    }
  });

  test("another role's password or the superuser's is never sent", () => {
    for (const [name, value, password] of [
      ["DB_PASSWORD", "super-password-77", "super-password-77"],
      ["PROD_OWNER_ADMIN_PASSWORD", "owner-password-77", "owner-password-77"],
      ["PROD_INDEXER_PASSWORD", "indexer-password-77", "indexer-password-77"],
      ["PROD_DATABASE_URL", "postgres://postgres:p%40ss-word@h.example.com/x", "p@ss-word"],
      ["PROD_INDEXER_URL", "postgres://indexer:idx-secret-9@h.example.com/x", "idx-secret-9"],
    ] as const) {
      const url = READER.replace("reader-password-1", encodeURIComponent(password));
      expect(address(url, { dotenv: { PROD_WEB_READER_URL: url, [name]: value } }).state).toBe(
        "refused",
      );
    }
  });

  test("a refused value's reason never repeats it", () => {
    const from = sources({ PROD_EMBED_SECRET: vercel }, { saved: { vercel } });
    expect(JSON.stringify(one("EMBED_SECRET", from))).not.toContain(vercel);
  });
});

describe("the other values", () => {
  test("a missing value is named and nothing local stands in for it", () => {
    const from = sources({ PROD_WEB_READER_URL: "" });
    expect(one("DATABASE_URL_WEB_READER", from)).toEqual({
      name: "DATABASE_URL_WEB_READER",
      secret: true,
      state: "absent",
      reason: "Add PROD_WEB_READER_URL to the .env file.",
    });
    expect(one("MYBLOG_SITE", from)).toMatchObject({ state: "ready", value: "live" });
    expect(one("ANTHROPIC_API_KEY", from).state).toBe("absent");
    expect(one("PGSSLROOTCERT", from).state).toBe("absent");
  });

  test("the certificate travels with the path the build writes it to", () => {
    const from = sources({}, { certificate: PEM });
    expect(one("DB_CA_PEM", from)).toMatchObject({ state: "ready", value: PEM });
    expect(one("PGSSLROOTCERT", from)).toMatchObject({ value: ".site/db-ca.crt" });
    const key = `${PEM}-----BEGIN PRIVATE KEY-----\nAA==\n-----END PRIVATE KEY-----\n`;
    expect(one("DB_CA_PEM", sources({}, { certificate: key })).state).toBe("refused");
    expect(one("PGSSLROOTCERT", sources({}, { certificate: key })).state).toBe("absent");
  });

  test("the embed address must be public https", () => {
    for (const url of ["http://embed.example.com", "https://localhost:9000", "https://a:b@x.com"]) {
      expect(one("EMBED_URL", sources({ PROD_EMBED_URL: url })).state).toBe("refused");
    }
    const good = sources({ PROD_EMBED_URL: "https://ref.example.com/functions/v1/embed" });
    expect(one("EMBED_URL", good).state).toBe("ready");
  });
});

describe("reading them from this computer", () => {
  let root = "";
  afterEach(() => rm(root, { recursive: true, force: true }));

  test("the .env file and the certificate it names are read", async () => {
    root = await mkdtemp(join(tmpdir(), "site-values-"));
    await mkdir(join(root, "secrets"));
    await writeFile(join(root, "secrets/db-ca.crt"), PEM);
    await writeFile(join(root, ".env"), "DB_CA_FILE=./secrets/db-ca.crt\nPERSONA_MODEL=m\n");
    const found = await readSources(root, { anthropic: "a" }, {});
    expect(found).toMatchObject({ certificate: PEM, saved: { anthropic: "a" } });
    expect(found.dotenv.PERSONA_MODEL).toBe("m");
  });

  test("no .env file and no certificate is an empty answer", async () => {
    root = await mkdtemp(join(tmpdir(), "site-values-"));
    expect(await readSources(root, {}, {})).toEqual({ dotenv: {}, saved: {}, certificate: null });
  });
});
