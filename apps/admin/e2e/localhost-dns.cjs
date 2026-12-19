const dns = require("node:dns");
const util = require("node:util");

const system = dns.lookup;
const systemPromise = dns.promises.lookup;
const mapped = (host) =>
  typeof host === "string" && host.endsWith(".localhost") ? "127.0.0.1" : host;

/**
 * Browsers resolve every *.localhost name to loopback; Node does not. Preloaded into the
 * Playwright processes so request fixtures reach admin.localhost the way the browser does.
 */
function lookup(host, ...rest) {
  return system(mapped(host), ...rest);
}
lookup[util.promisify.custom] = (host, options) => systemPromise(mapped(host), options);

dns.lookup = lookup;
dns.promises.lookup = (host, options) => systemPromise(mapped(host), options);
