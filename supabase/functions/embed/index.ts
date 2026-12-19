const MAX_ITEMS = 64;
const MAX_CHARS = 8000;
const MAX_BODY_CHARS = MAX_ITEMS * (MAX_CHARS + 8) + 1024;

const session = new Supabase.ai.Session("gte-small");

function reply(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}

function validInput(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= MAX_ITEMS &&
    value.every((s) => typeof s === "string" && s.length >= 1 && s.length <= MAX_CHARS)
  );
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return reply(405, { error: "method not allowed" });
  }
  const secret = Deno.env.get("EMBED_SECRET") ?? "";
  const given = req.headers.get("x-embed-secret") ?? "";
  if (secret.length === 0 || !safeEqual(given, secret)) {
    return reply(401, { error: "unauthorized" });
  }
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_CHARS * 4) {
    return reply(413, { error: "body too large" });
  }
  const text = await req.text();
  if (text.length > MAX_BODY_CHARS * 6) {
    return reply(413, { error: "body too large" });
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return reply(400, { error: "invalid json" });
  }
  const input = (body as { input?: unknown } | null)?.input;
  if (!validInput(input)) {
    return reply(400, { error: "invalid input" });
  }
  try {
    const embeddings: number[][] = [];
    for (const s of input) {
      const out = await session.run(s, { mean_pool: true, normalize: true });
      embeddings.push(Array.from(out as ArrayLike<number>));
    }
    return reply(200, { embeddings });
  } catch {
    return reply(500, { error: "embedding failed" });
  }
});
