/**
 * A test stand-in for Supabase's session pooler: TLS with its own root, and users named
 * <role>.<ref> mapped to <role> in the database <ref>. Run by node, only in the standin profile.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { TLSSocket } from "node:tls";

const HOST = "aws-0-test.pooler.myblog.test";
const DIR = "/work/node_modules/.standin";
const SSL_REQUEST = 80877103;
const GSS_REQUEST = 80877104;
const PROTOCOL_3 = 196608;

mkdirSync(DIR, { recursive: true });
const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: DIR, stdio: "pipe" });
const NEW_KEY = ["-newkey", "rsa:2048", "-nodes", "-days", "30"];
openssl(
  "req",
  "-x509",
  ...NEW_KEY,
  "-keyout",
  "ca.key",
  "-out",
  "ca.crt",
  "-subj",
  "/CN=standin CA",
);
openssl(
  ..."req -x509".split(" "),
  ...NEW_KEY,
  ...["-CA", "ca.crt", "-CAkey", "ca.key", "-keyout", "server.key", "-out", "server.crt"],
  ...["-subj", `/CN=${HOST}`, "-addext", `subjectAltName=DNS:${HOST}`],
  ...["-addext", "basicConstraints=CA:FALSE"],
);
const key = readFileSync(`${DIR}/server.key`);
const cert = readFileSync(`${DIR}/server.crt`);

function startup(packet: Buffer): Buffer | null {
  if (packet.readInt32BE(4) !== PROTOCOL_3) return null;
  const words = packet
    .subarray(8, packet.length - 2)
    .toString()
    .split("\0");
  const held = new Map<string, string>();
  for (let i = 0; i < words.length; i += 2) held.set(words[i] ?? "", words[i + 1] ?? "");
  const [role, ref] = (held.get("user") ?? "").split(".");
  if (!role || !ref) return null;
  held.set("user", role);
  if ((held.get("database") ?? "postgres") === "postgres") held.set("database", ref);
  const body = Buffer.from(`${[...held].map(([k, v]) => `${k}\0${v}\0`).join("")}\0`);
  const head = Buffer.alloc(8);
  head.writeInt32BE(8 + body.length, 0);
  head.writeInt32BE(PROTOCOL_3, 4);
  return Buffer.concat([head, body]);
}

function relay(client: TLSSocket): void {
  let held = Buffer.alloc(0);
  const first = (chunk: Buffer) => {
    held = Buffer.concat([held, chunk]);
    if (held.length < 8 || held.length < held.readInt32BE(0)) return;
    client.off("data", first);
    client.pause();
    const rewritten = startup(held.subarray(0, held.readInt32BE(0)));
    if (!rewritten) return client.destroy();
    const server = connect(5432, "standin", () => {
      server.write(rewritten);
      client.pipe(server).pipe(client);
    });
    server.on("error", () => client.destroy());
  };
  client.on("data", first);
}

function accept(socket: Socket): void {
  socket.on("error", () => socket.destroy());
  socket.once("data", (packet) => {
    const code = packet.length === 8 ? packet.readInt32BE(4) : 0;
    if (code === GSS_REQUEST) {
      socket.write("N");
      return accept(socket);
    }
    if (code !== SSL_REQUEST) return socket.destroy();
    socket.pause();
    socket.write("S");
    const secure = new TLSSocket(socket, { isServer: true, key, cert });
    secure.on("error", () => secure.destroy());
    relay(secure);
  });
}

for (const port of [5432, 6543]) createServer(accept).listen(port, "0.0.0.0");
console.log("standin proxy: ready");
