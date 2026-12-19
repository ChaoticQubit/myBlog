import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { inspect } from "node:util";
import { closeAll, connect, DatabaseUrlError, type Env } from "./client.ts";
import { TlsPolicyError } from "./tls.ts";

const PASSWORD = "Zq9-s3cretPw";
const REMOTE = "aws-0.pooler.supabase.com";

function openssl(args: string[], cwd: string): string {
  const result = Bun.spawnSync(["openssl", ...args], { cwd });
  if (result.exitCode !== 0) throw new Error(`openssl ${args[0]} failed: ${result.stderr}`);
  return result.stdout.toString();
}

/**
 * Generates a CA and a server certificate for this test run only: one day of validity, CA:TRUE on
 * the CA alone and CA:FALSE on the server certificate, which names 127.0.0.1, 127.0.0.2 and db.
 */
function generateCerts() {
  const dir = mkdtempSync(join(tmpdir(), "db-tls-"));
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  openssl(
    [
      "req",
      "-x509",
      ...ec,
      "-keyout",
      "ca.key",
      "-out",
      "ca.pem",
      "-days",
      "1",
      "-subj",
      "/CN=test-ca",
    ].concat([
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-addext",
      "keyUsage=critical,keyCertSign",
    ]),
    dir,
  );
  openssl(
    ["req", ...ec, "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=localhost"],
    dir,
  );
  writeFileSync(
    join(dir, "server.ext"),
    "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost,DNS:db,IP:127.0.0.1,IP:127.0.0.2\n",
  );
  openssl(
    [
      "x509",
      "-req",
      "-in",
      "server.csr",
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
    ].concat(["-out", "server.pem", "-days", "1", "-extfile", "server.ext"]),
    dir,
  );
  return {
    dir,
    ca: join(dir, "ca.pem"),
    cert: join(dir, "server.pem"),
    key: join(dir, "server.key"),
  };
}

const certs = generateCerts();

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

  test("a port query parameter is refused by name", () => {
    expect(() => connect("web_reader", envFor(urlFor("db", 6543, "?port=1")))).toThrow(/"port"/);
  });

  test("port 0 is refused", () => {
    expect(() => connect("web_reader", envFor(urlFor("db", 0)))).toThrow(DatabaseUrlError);
  });
});

describe("the certificate check does not depend on the runtime default", () => {
  afterEach(closeAll);

  const sslOf = (env: Env) => (connect("web_reader", env).sql.options as { ssl: unknown }).ssl;

  test("every remote connection pins an object, with the CA bytes when a file is named", () => {
    const plain = sslOf(envFor(urlFor(REMOTE, 6543)));
    expect(plain).toEqual({ rejectUnauthorized: true, servername: REMOTE });
    const withCa = sslOf(
      envFor(urlFor(REMOTE, 6543, "?sslmode=require"), { PGSSLROOTCERT: certs.ca }),
    );
    expect(withCa).toMatchObject({ rejectUnauthorized: true, servername: REMOTE });
    expect(String((withCa as { ca: Buffer }).ca)).toBe(readFileSync(certs.ca, "utf8"));
  });

  test("an ip host is pinned without a servername", () => {
    expect(sslOf(envFor(urlFor("192.0.2.7", 5432)))).toEqual({ rejectUnauthorized: true });
  });

  test("NODE_TLS_REJECT_UNAUTHORIZED=0 does not make a self-signed endpoint acceptable", async () => {
    const context = tls.createSecureContext({
      key: readFileSync(certs.key),
      cert: readFileSync(certs.cert),
    });
    let startups = 0;
    const server = await listen("0.0.0.0", (raw) => {
      raw.once("data", () => {
        raw.write("S");
        const secure = new tls.TLSSocket(raw, { isServer: true, secureContext: context });
        secure.on("data", () => {
          startups++;
          secure.destroy();
        });
        secure.on("error", () => secure.destroy());
      });
      raw.on("error", () => raw.destroy());
    });
    const probe = join(certs.dir, "probe.ts");
    writeFileSync(
      probe,
      `import { connect } from ${JSON.stringify(join(import.meta.dir, "client.ts"))};
try {
  await connect("web_reader", { DATABASE_URL_WEB_READER: process.argv[2] }).sql\`select 1\`;
  console.log("CONNECTED");
} catch (error) {
  console.log("FAILED " + String((error as { code?: string }).code));
}
process.exit(0);
`,
    );
    try {
      const child = Bun.spawn([process.execPath, probe, urlFor("127.0.0.2", portOf(server))], {
        env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: "0" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const out = await new Response(child.stdout).text();
      await child.exited;
      expect(out).toContain("FAILED");
      expect(out).not.toContain("CONNECTED");
      expect(out).toMatch(/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/);
      expect(startups).toBe(0);
    } finally {
      server.close();
    }
  });
});

describe("generated test certificates", () => {
  test("the CA is the only certificate with CA:TRUE, and both last one day", () => {
    const ca = openssl(["x509", "-in", certs.ca, "-noout", "-text"], certs.dir);
    const leaf = openssl(["x509", "-in", certs.cert, "-noout", "-text"], certs.dir);
    expect(ca).toContain("CA:TRUE");
    expect(leaf).toContain("CA:FALSE");
    expect(leaf).not.toContain("CA:TRUE");
    for (const file of [certs.ca, certs.cert]) {
      const text = openssl(["x509", "-in", file, "-noout", "-startdate", "-enddate"], certs.dir);
      const [start, end] = text.match(/=(.*)/g)?.map((v) => Date.parse(v.slice(1))) ?? [];
      expect((end as number) - (start as number)).toBeLessThanOrEqual(86_400_000 + 1000);
    }
  });
});

describe("PGSSLROOTCERT has one rule", () => {
  afterEach(closeAll);

  const remote = envFor(urlFor(REMOTE, 6543));

  test("unset, empty and system use the system roots", () => {
    for (const value of [undefined, "", "system"]) {
      expect(() => connect("web_reader", { ...remote, PGSSLROOTCERT: value })).not.toThrow();
    }
  });

  test("a directory, a symlink to one and a FIFO are refused without blocking", () => {
    const dir = mkdtempSync(join(tmpdir(), "db-root-"));
    mkdirSync(join(dir, "folder"));
    symlinkSync(join(dir, "folder"), join(dir, "link"));
    const fifo = join(dir, "fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    for (const path of [join(dir, "folder"), join(dir, "link"), fifo, join(dir, "missing")]) {
      expect(() => connect("web_reader", { ...remote, PGSSLROOTCERT: path })).toThrow(
        TlsPolicyError,
      );
    }
  });

  test("the pool cache follows the trust input, not only the url", () => {
    const other = join(certs.dir, "other-ca.pem");
    writeFileSync(other, `${readFileSync(certs.ca, "utf8")}\n`);
    const a = connect("web_reader", { ...remote, PGSSLROOTCERT: certs.ca });
    expect(connect("web_reader", { ...remote, PGSSLROOTCERT: certs.ca })).toBe(a);
    expect(connect("web_reader", { ...remote, PGSSLROOTCERT: other })).not.toBe(a);
    expect(connect("web_reader", remote)).not.toBe(a);
    expect(connect("web_reader", { ...remote, PGSSLROOTCERT: "system" })).toBe(
      connect("web_reader", remote),
    );
  });

  test("a trust or routing parameter in the url is refused by name, never by value", () => {
    for (const name of ["sslrootcert", "sslcert", "sslkey", "host", "user", "password", "port"]) {
      const url = urlFor(REMOTE, 6543, `?${name}=${PASSWORD}`);
      let thrown: Error | undefined;
      try {
        connect("web_reader", envFor(url));
      } catch (error) {
        thrown = error as Error;
      }
      expect(thrown).toBeInstanceOf(DatabaseUrlError);
      expect(thrown?.message).toContain(`"${name}"`);
      expect(thrown?.message).not.toContain(PASSWORD);
    }
  });
});

describe("a local sslmode=disable is plain text", () => {
  afterEach(closeAll);

  test("the first bytes on the wire are a startup message, not an SSL request", async () => {
    let first: Buffer | undefined;
    let got: () => void = () => {};
    const seen = new Promise<void>((resolve) => {
      got = resolve;
    });
    const server = await listen("127.0.0.1", (socket) => {
      socket.once("data", (data) => {
        first = Buffer.from(data);
        got();
        socket.destroy();
      });
    });
    try {
      const pending = connect(
        "web_reader",
        envFor(urlFor("127.0.0.1", portOf(server), "?sslmode=disable")),
      ).sql`select 1`.catch(() => {});
      await seen;
      await closeAll();
      await pending;
      expect(first?.readUInt32BE(4)).toBe(196608);
    } finally {
      server.close();
    }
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

  test("a url that holds an unencoded password is refused as not valid", () => {
    const urls = [
      `postgres://web_reader:${PASSWORD}@x/y?z#w:v%u@host:5432/postgres`,
      `postgres://UsrX:7004/${PASSWORD}@host:5432/db`,
      `postgres://:${PASSWORD}@host:5432/db`,
    ];
    for (const url of urls) {
      let thrown: Error | undefined;
      try {
        connect("web_reader", envFor(url));
      } catch (error) {
        thrown = error as Error;
      }
      expect(thrown).toBeInstanceOf(DatabaseUrlError);
      expect(thrown?.message).toContain("not a valid URL; percent-encode the password");
      expect(thrown?.message).not.toContain(PASSWORD);
    }
  });

  test("an unknown sslmode carrying a password is never echoed", () => {
    const url = urlFor(REMOTE, 6543, `?sslmode=require;password=${PASSWORD}`);
    let thrown: Error | undefined;
    try {
      connect("web_reader", envFor(url));
    } catch (error) {
      thrown = error as Error;
    }
    expect(thrown).toBeInstanceOf(TlsPolicyError);
    expect(inspect(thrown, { depth: 6 })).not.toContain(PASSWORD);
  });

  test("a failed url option names the host and a code, never the userinfo", () => {
    const url = urlFor(REMOTE, 6543, "?target_session_attrs=any");
    let thrown: Error | undefined;
    try {
      connect("web_reader", envFor(url));
    } catch (error) {
      thrown = error as Error;
    }
    expect(thrown).toBeInstanceOf(DatabaseUrlError);
    expect(thrown?.message).toContain(REMOTE);
    expect(thrown?.message).toMatch(/\(\w[\w ]*\)$/);
    expect(inspect(thrown, { depth: 6 })).not.toContain(PASSWORD);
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
      key: readFileSync(certs.key),
      cert: readFileSync(certs.cert),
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
  const rootCert = { PGSSLROOTCERT: certs.ca };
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

describe("shared pools", () => {
  afterEach(closeAll);

  test("one caller closing does not end the pool another still holds", async () => {
    const env = envFor(urlFor("127.0.0.1", 1));
    const first = connect("web_reader", env);
    const second = connect("web_reader", env);
    expect(second).toBe(first);
    await first.close();
    expect(connect("web_reader", env)).toBe(second);
    await second.close();
  });

  test("the last close ends the pool and a later connect opens a new one", async () => {
    const env = envFor(urlFor("127.0.0.1", 1));
    const first = connect("web_reader", env);
    await first.close();
    const next = connect("web_reader", env);
    expect(next).not.toBe(first);
    await next.close();
  });

  test("closing more often than opening trips the assertion", async () => {
    const env = envFor(urlFor("127.0.0.1", 1));
    const first = connect("web_reader", env);
    await first.close();
    await expect(first.close()).rejects.toThrow("closed more often");
  });
});
