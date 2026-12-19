const ALLOWED = new Set(["embed"]);

Deno.serve(async (req: Request) => {
  const name = new URL(req.url).pathname.split("/")[1] ?? "";
  if (!ALLOWED.has(name)) {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  try {
    const worker = await EdgeRuntime.userWorkers.create({
      servicePath: `/home/deno/functions/${name}`,
      memoryLimitMb: 512,
      workerTimeoutMs: 60_000,
      noModuleCache: false,
      importMapPath: null,
      envVars: [["EMBED_SECRET", Deno.env.get("EMBED_SECRET") ?? ""]],
      forceCreate: false,
      netAccessDisabled: false,
      cpuTimeSoftLimitMs: 20_000,
      cpuTimeHardLimitMs: 40_000,
    });
    return await worker.fetch(req);
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
});
