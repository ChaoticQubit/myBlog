import http from "node:http";
import { generateKey, KEY_ENV } from "./lib/access-key.ts";
import { ADMIN_HOST, ADMIN_PORT } from "./lib/guard.ts";
import { createNonce, hasDuplicateHost, securityHeaders } from "./lib/request-guard.ts";

type Listener = (req: http.IncomingMessage, res: http.ServerResponse) => void;

const createServer = http.createServer.bind(http) as (...args: unknown[]) => http.Server;

/**
 * Loaded before Next through bunfig.toml. Node and Bun keep only the first of two Host
 * headers, which the proxy cannot see, so the check runs on the raw headers here.
 * It also makes the access key once per start; child processes inherit it through the env.
 */
function guard(listener: Listener): Listener {
  return (req, res) => {
    if (!hasDuplicateHost(req.rawHeaders)) return listener(req, res);
    res.writeHead(400, {
      "Content-Type": "text/plain",
      Connection: "close",
      ...securityHeaders(createNonce(), false),
    });
    res.end("Bad Request");
  };
}

http.createServer = ((...args: unknown[]) => {
  const index = args.findIndex((arg) => typeof arg === "function");
  if (index >= 0) args[index] = guard(args[index] as Listener);
  return createServer(...args);
}) as typeof http.createServer;

if (!process.env[KEY_ENV]) {
  const key = generateKey();
  process.env[KEY_ENV] = key;
  if (process.argv.some((arg) => arg === "start" || arg === "dev")) {
    console.log(`admin: open http://${ADMIN_HOST}:${ADMIN_PORT}/?key=${key}`);
  }
}
