import assert from "node:assert/strict";

export const EMBED_DIMENSIONS = 384;
export const EMBED_VERSION = "gte-small";
export const EMBED_BATCH = 64;
export const EMBED_MAX_CHARS = 8000;
export const EMBED_TIMEOUT_MS = 120_000;

export class EmbedError extends Error {}

export type EmbedOptions = {
  readonly url: string;
  readonly secret: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
};

function checkOptions(options: EmbedOptions): URL {
  let url: URL;
  try {
    url = new URL(options.url);
  } catch {
    throw new EmbedError("the embed url is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new EmbedError("the embed url must start with http:// or https://");
  }
  if (options.secret === "") throw new EmbedError("the embed secret is empty");
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/embed`;
  return url;
}

function parseBatch(body: unknown, expected: number): number[][] {
  const embeddings = (body as { embeddings?: unknown } | null)?.embeddings;
  if (!Array.isArray(embeddings) || embeddings.length !== expected) {
    throw new EmbedError("the embed function returned the wrong number of vectors");
  }
  for (const vector of embeddings) {
    const good =
      Array.isArray(vector) &&
      vector.length === EMBED_DIMENSIONS &&
      vector.every((value) => typeof value === "number" && Number.isFinite(value));
    if (!good)
      throw new EmbedError(
        `the embed function returned a vector that is not ${EMBED_DIMENSIONS} numbers`,
      );
  }
  return embeddings as number[][];
}

/**
 * Embeds each text through `<url>/embed`, 64 at a time, in order. The secret travels only
 * in the `x-embed-secret` header and no error repeats it, the address or the response body.
 * Any failure throws EmbedError so the caller can index without vectors.
 */
export async function embedAll(
  texts: readonly string[],
  options: EmbedOptions,
): Promise<number[][]> {
  const url = checkOptions(options);
  const send = options.fetch ?? fetch;
  const timeout = options.timeoutMs ?? EMBED_TIMEOUT_MS;
  const out: number[][] = [];
  for (let start = 0; start < texts.length; start += EMBED_BATCH) {
    const input = texts.slice(start, start + EMBED_BATCH);
    for (const text of input) {
      assert.ok(
        text.length >= 1 && text.length <= EMBED_MAX_CHARS,
        "embed input must be 1 to 8000 characters",
      );
    }
    let response: Response;
    try {
      response = await send(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-embed-secret": options.secret },
        body: JSON.stringify({ input }),
        redirect: "manual",
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "Error";
      throw new EmbedError(`the embed request failed (${name})`);
    }
    if (!response.ok) throw new EmbedError(`the embed function answered ${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new EmbedError("the embed function did not answer with JSON");
    }
    out.push(...parseBatch(body, input.length));
  }
  assert.equal(out.length, texts.length, "every text gets exactly one vector");
  return out;
}
