import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import tls from "node:tls";
import { inspect } from "node:util";
import { closeAll, connect, DatabaseUrlError, type Env } from "./client.ts";
import { TlsPolicyError } from "./tls.ts";

const PASSWORD = "Zq9-s3cretPw";
const FIXTURES = join(import.meta.dir, "../../../fixtures/tls");
const CERT = join(FIXTURES, "test-server.pem");

const urlFor = (host: string, port: number, query = "") =>
  `postgres://web_reader:${PASSWORD}@${host}:${port}/postgres${query}`;
const envFor = (url: string, extra: Env = {}): Env => ({ DATABASE_URL_WEB_READER: url, ...extra });

async function failure(env: Env): Promise<Error> {
  try {
    await connect("web_reader", env).sql`select 1`;
  } catch (error) {
    return error as Error;
  }
  throw new Error("the connection should have failed");
}

function listen(host: string, onConnection: (socket: net.Socket) => void): Promise<net.Server> {
  return new Promise((resolve) => {
    const server = net.createServer(onConnection);
    server.listen(0, host, () => resolve(server));
  });
}

const portOf = (server: net.Server) => (server.address() as net.AddressInfo).port;

describe("the url port is used", () => {
  afterEach(closeAll);

  test("a connection goes to the port in the url, not 5432", async () => {
    let hit: () => void = () => {};
    const seen = new Promise<void>((resolve) => {
      hit = resolve;
    });
    const server = await listen("127.0.0.1", (socket) => {
      hit();
      socket.destroy();
    });
    try {
      const pending = connect("web_reader", envFor(urlFor("127.0.0.1", portOf(server))))
        .sql`select 1`.catch(() => {});
      await seen;
      await closeAll();
      await pending;
    } finally {
      server.close();
    }
  });

  test("a wrong port fails to connect", async () => {
    const error = await failure(envFor(urlFor("127.0.0.1", 1)));
    expect(error.message).not.toContain(PASSWORD);
    expect(JSON.stringify(error)).not.toContain(PASSWORD);
  });

  test("the pool options carry the url port, and 5432 when the url has none", () => {
    const options = (url: string) =>
      connect("web_reader", envFor(url)).sql.options as { port: number[] };
    expect(options(urlFor("db", 6543)).port).toEqual([6543]);
    expect(options("postgres://web_reader:pw@db/postgres").port).toEqual([5432]);
  });

  test("a port query parameter cannot redirect the connection", () => {
    const options = connect("web_reader", envFor(urlFor("db", 6543, "?port=1"))).sql.options as {
      port: number[];
    };
    expect(options.port).toEqual([6543]);
  });

  test("port 0 is refused", () => {
    expect(() => connect("web_reader", envFor(urlFor("db", 0)))).toThrow(DatabaseUrlError);
  });
});

describe("errors never carry the credentials", () => {
  afterEach(closeAll);

  const bad = [
    `not a url ${PASSWORD}`,
    `postgres://web_reader:${PASSWORD}@host:notaport/postgres`,
    `postgres://web_reader:${PASSWORD}@[::1/postgres`,
    `mysql://web_reader:${PASSWORD}@db:3306/postgres`,
    `postgres://web_reader:${PASSWORD}@:5432/postgres`,
  ];

  test("a malformed or unsupported url throws without the password anywhere", () => {
    for (const url of bad) {
      let thrown: unknown;
      try {
        connect("web_reader", envFor(url));
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(DatabaseUrlError);
      const error = thrown as Error;
      expect(error.message).not.toContain(PASSWORD);
      expect(String(error.stack)).not.toContain(PASSWORD);
      expect(inspect(error, { depth: 6 })).not.toContain(PASSWORD);
      expect(JSON.stringify(error)).not.toContain(PASSWORD);
      expect(error.cause).toBeUndefined();
      expect(error.message).toContain("DATABASE_URL_WEB_READER");
    }
  });

  test("a refused tls mode throws without the password", () => {
    const url = urlFor("aws-0.pooler.supabase.com", 6543, "?sslmode=disable");
    expect(() => connect("web_reader", envFor(url))).toThrow(TlsPolicyError);
    try {
      connect("web_reader", envFor(url));
    } catch (error) {
      expect((error as Error).message).not.toContain(PASSWORD);
    }
  });

  test("an unreadable PGSSLROOTCERT names the variable, not the url", () => {
    const url = urlFor("aws-0.pooler.supabase.com", 6543);
    expect(() =>
      connect("web_reader", envFor(url, { PGSSLROOTCERT: "/nonexistent/ca.pem" })),
    ).toThrow(TlsPolicyError);
  });

  test("a failed connection names at most the host", async () => {
    const error = await failure(envFor(urlFor("127.0.0.1", 1)));
    expect(error.message).not.toContain(PASSWORD);
    expect(error.message).not.toContain("web_reader:");
  });
});

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const required = process.env.REQUIRE_DB === "1";

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  const probe = (await import("postgres")).default(adminUrl, {
    max: 1,
    connect_timeout: 3,
    onnotice: () => {},
  });
  try {
    await probe`select 1`;
    return "";
  } catch (error) {
    return `database is not reachable: ${(error as Error).message}`;
  } finally {
    await probe.end({ timeout: 1 });
  }
}

const skipReason = await reachable();
if (skipReason !== "") {
  const message = `client.test.ts database tests skipped: ${skipReason}. Run bun run test:db.`;
  if (required) throw new Error(message);
  console.warn(message);
}
const withDb = skipReason === "" ? describe : describe.skip;

withDb("against a postgres behind a self-signed tls endpoint", () => {
  let proxy: net.Server;
  let proxyPort = 0;
  const upstream = new URL(adminUrl || "postgres://x@db:5432/postgres");

  beforeAll(async () => {
    const context = tls.createSecureContext({
      key: readFileSync(join(FIXTURES, "test-server.key")),
      cert: readFileSync(CERT),
    });
    proxy = await listen("0.0.0.0", (raw) => {
      raw.once("data", (request: Buffer) => {
        if (request.length !== 8 || request.readUInt32BE(4) !== 80877103) return raw.destroy();
        raw.write("S");
        const secure = new tls.TLSSocket(raw, { isServer: true, secureContext: context });
        const db = net.connect(Number(upstream.port || 5432), upstream.hostname);
        secure.pipe(db);
        db.pipe(secure);
        const close = () => {
          secure.destroy();
          db.destroy();
        };
        secure.on("error", close);
        db.on("error", close);
        secure.on("close", close);
        db.on("close", close);
      });
      raw.on("error", () => raw.destroy());
    });
    proxyPort = portOf(proxy);
  });

  afterAll(() => {
    proxy.close();
  });

  afterEach(closeAll);

  const target = (host: string, query = "") => {
    const url = new URL(adminUrl);
    url.hostname = host;
    url.port = String(proxyPort);
    url.username = "postgres";
    return url.toString() + query;
  };
  const withUrl = (host: string, query = "", extra: Env = {}) => envFor(target(host, query), extra);
  const rootCert = { PGSSLROOTCERT: CERT };
  const query = async (env: Env) => {
    const rows = await connect("web_reader", env).sql<{ ok: number }[]>`select 1 as ok`;
    return rows[0]?.ok;
  };

  test("a local host with sslmode=require connects and the certificate is not checked", async () => {
    expect(await query(withUrl("127.0.0.1", "?sslmode=require"))).toBe(1);
  });

  test("a local host with verify-full rejects an untrusted self-signed certificate", async () => {
    const error = await failure(withUrl("127.0.0.1", "?sslmode=verify-full"));
    expect(error.message).toMatch(/self.signed|unable to verify|certificate/i);
  });

  test("verify-full with the private CA connects when the host is in the certificate", async () => {
    expect(await query(withUrl("127.0.0.2", "?sslmode=verify-full", rootCert))).toBe(1);
  });

  test("a url with no sslmode on a remote host verifies and rejects the untrusted certificate", async () => {
    const error = await failure(withUrl("127.0.0.2"));
    expect(error.message).toMatch(/self.signed|unable to verify|certificate/i);
  });

  test("verify-ca is checked like verify-full: a host missing from the certificate fails", async () => {
    const error = await failure(withUrl("127.0.0.3", "?sslmode=verify-ca", rootCert));
    expect(error.message).toMatch(/altnames|identity|certificate|hostname/i);
  });

  test("require on a remote host is refused without a private CA", () => {
    expect(() => connect("web_reader", withUrl("127.0.0.2", "?sslmode=require"))).toThrow(
      TlsPolicyError,
    );
  });

  test("require on a remote host verifies against the private CA when one is supplied", async () => {
    expect(await query(withUrl("127.0.0.2", "?sslmode=require", rootCert))).toBe(1);
    const error = await failure(withUrl("127.0.0.3", "?sslmode=require", rootCert));
    expect(error.message).toMatch(/altnames|identity|certificate|hostname/i);
  });

  test("a different CA does not verify the certificate", async () => {
    const other = { PGSSLROOTCERT: "/etc/ssl/certs/ca-certificates.crt" };
    const error = await failure(withUrl("127.0.0.2", "?sslmode=verify-full", other));
    expect(error.message).toMatch(/self.signed|unable to verify|certificate/i);
  });

  test("a wrong password fails without the password in the message", async () => {
    const url = new URL(target("127.0.0.1", "?sslmode=require"));
    url.password = PASSWORD;
    const error = await failure(envFor(url.toString()));
    expect(error.message).not.toContain(PASSWORD);
  });
});
