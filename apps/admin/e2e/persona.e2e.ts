import { rmSync, writeFileSync } from "node:fs";
import { connect } from "@myblog/db/client";
import { expect, test } from "@playwright/test";
import { TARGET_FILE } from "../playwright.config.ts";

const PREFIX = "e2e-persona";
const ORIGIN = { Origin: "http://admin.localhost:4100" };

async function clean() {
  const owner = connect("owner_admin");
  await owner.sql`delete from search_passages where source_type = 'fact' and url = '/e2e-persona'`;
  await owner.sql`delete from persona_facts where label like ${`${PREFIX}%`}`;
  await owner.sql`delete from persona_versions where voice like ${`${PREFIX}%`}`;
  await owner.sql`update settings set value = 'false' where key = 'ai_enabled'`;
  await owner.close();
}

test.beforeEach(async () => {
  writeFileSync(TARGET_FILE, "local\n");
  await clean();
});

test.afterAll(async () => {
  rmSync(TARGET_FILE, { force: true });
  await clean();
});

test.describe("the persona screen", () => {
  test("renders inside the frame with every form built from the displayed target", async ({
    page,
  }) => {
    const res = await page.goto("/persona");
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Persona", level: 1 })).toBeVisible();
    for (const cls of ["persona-ai", "persona-voice", "persona-add"]) {
      await expect(page.locator(`form.${cls} input[name="displayedTarget"]`)).toHaveValue("local");
    }
  });

  test("a fact is private until approved, answers in the preview, and revoke withdraws it at once", async ({
    page,
  }) => {
    const label = `${PREFIX} <b>garden</b>`;
    await page.goto("/persona");
    const add = page.locator("form.persona-add");
    await add.getByLabel("Public-safe label").fill(label);
    await add
      .getByLabel("Fact", { exact: true })
      .fill("Sample note: the garden has twelve sample tomatoes.");
    await add.getByRole("button", { name: "Add fact" }).click();
    await expect(page.getByRole("status")).toContainText("Saved to the local database");

    const item = page.locator("li[data-fact]").filter({ hasText: PREFIX });
    await expect(item.getByRole("heading", { level: 2 })).toHaveText(label);
    await expect(item.locator("b")).toHaveCount(0);
    await expect(item.locator("[data-status]")).toHaveAttribute("data-status", "private");

    await page.goto("/persona?ask=tomatoes");
    await expect(page.locator(".persona-answer")).toHaveAttribute("data-kind", "abstain");

    const owner = connect("owner_admin");
    const rows = await owner.sql<
      { id: string }[]
    >`select id::text as id from persona_facts where label like ${`${PREFIX}%`}`;
    const id = rows[0]?.id as string;
    await owner.sql`insert into search_passages (source_type, source_id, url, title, text, audience)
      values ('fact', ${id}, '/e2e-persona', 'Sample', 'Sample passage', 'chat')`;

    await page.goto("/persona");
    const approve = page.locator("li[data-fact] form.persona-approve").first();
    await approve.getByLabel("Allow in public AI answers").check();
    await approve.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByRole("status")).toContainText("Saved to the local database");
    await expect(page.locator("li[data-fact] [data-status]").first()).toHaveAttribute(
      "data-status",
      "approved",
    );

    await page.goto("/persona?ask=tomatoes");
    const answer = page.locator(".persona-answer");
    await expect(answer).toHaveAttribute("data-kind", "answer");
    await expect(answer).toContainText("twelve sample tomatoes");
    await expect(answer).toContainText(PREFIX);

    await page
      .locator("li[data-fact] form.persona-revoke")
      .first()
      .getByRole("button", { name: "Revoke" })
      .click();
    await expect(page.getByRole("status")).toContainText("Saved to the local database");
    await expect(page.locator("li[data-fact] [data-status]").first()).toHaveAttribute(
      "data-status",
      "revoked",
    );
    const left =
      await owner.sql`select 1 from search_passages where source_type = 'fact' and source_id = ${id}`;
    expect(left.count).toBe(0);
    await owner.close();

    await page.goto("/persona?ask=tomatoes");
    await expect(page.locator(".persona-answer")).toHaveAttribute("data-kind", "abstain");
  });

  test("saves the voice as a draft, publishes it and switches the AI on", async ({ page }) => {
    await page.goto("/persona");
    const voice = page.locator("form.persona-voice");
    await voice.getByLabel("Voice", { exact: true }).fill(`${PREFIX} voice`);
    await voice.getByLabel("Voice examples, one per line").fill("Sample one\nSample two");
    await voice.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("status")).toContainText("Saved to the local database");
    await page
      .locator("form.persona-publish")
      .getByRole("button", { name: "Publish draft" })
      .click();
    await expect(page.getByRole("status")).toContainText("Saved to the local database");
    await expect(page.getByText("Published 20")).toBeVisible();

    await page.getByLabel("AI answers on").check();
    await page.getByRole("button", { name: "Save AI setting" }).click();
    await expect(page.getByRole("status")).toContainText("Saved to the local database");
    await expect(page.getByLabel("AI answers on")).toBeChecked();
  });

  test("/persona/save refuses a stale or missing target, a foreign Origin, an unknown intent and approval without the box", async ({
    request,
  }) => {
    const fields = { intent: "fact", label: `${PREFIX} refused`, body: "Sample body" };
    const stale = await request.post("/persona/save", {
      headers: ORIGIN,
      form: { ...fields, displayedTarget: "prod" },
    });
    expect(stale.status()).toBe(409);
    const missing = await request.post("/persona/save", { headers: ORIGIN, form: fields });
    expect(missing.status()).toBe(400);
    const foreign = await request.post("/persona/save", {
      headers: { Origin: "http://evil.example" },
      form: { ...fields, displayedTarget: "local" },
    });
    expect(foreign.status()).toBe(403);
    const unknown = await request.post("/persona/save", {
      headers: ORIGIN,
      form: { intent: "drop", displayedTarget: "local" },
    });
    expect(unknown.status()).toBe(400);
    const noBox = await request.post("/persona/save", {
      headers: ORIGIN,
      form: {
        intent: "approve",
        id: "1",
        version: "2026-12-19 10:11:12+00",
        displayedTarget: "local",
      },
    });
    expect(noBox.status()).toBe(400);
  });
});
