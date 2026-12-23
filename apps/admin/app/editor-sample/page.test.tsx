import { afterEach, describe, expect, test } from "bun:test";
import SamplePage from "./page.tsx";

const kept = process.env.ADMIN_EDITOR_SAMPLE;
afterEach(() => {
  if (kept === undefined) delete process.env.ADMIN_EDITOR_SAMPLE;
  else process.env.ADMIN_EDITOR_SAMPLE = kept;
});

const open = () => SamplePage({ searchParams: Promise.resolve({}) });

describe("the editor sample page", () => {
  test.each([undefined, "", "0", "true"])("answers 404 when the switch is %p", async (value) => {
    if (value === undefined) delete process.env.ADMIN_EDITOR_SAMPLE;
    else process.env.ADMIN_EDITOR_SAMPLE = value;
    await expect(open()).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });

  test("answers with the editor when the browser tests switch it on", async () => {
    process.env.ADMIN_EDITOR_SAMPLE = "1";
    expect(await open()).toMatchObject({ props: expect.any(Object) });
  });
});
