import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfile } from "@myblog/content/about";
import { closeAll, connect } from "@myblog/db/client";
import { unlabelledControls } from "@myblog/ui/lib/label-check";
import {
  assertPlainPath,
  CONTACT_LOCK_KEY,
  type ContactLink,
  contentRoot,
  fileToken,
  handleProfileSave,
  inspectProfile,
  linksToken,
  MAX_CONTACT_LINKS,
  parseContactForm,
  parseProfileForm,
  profilePath,
  RequestError,
  readContactLinks,
  replaceContactLinks,
  snapshotFile,
  tokenOf,
  writeAtomic,
} from "./profile.ts";

const required = process.env.REQUIRE_DB === "1";
const ownerUrl = process.env.DATABASE_URL_OWNER_ADMIN ?? "";
const FAKE_URL = "postgres://owner_admin:x@127.0.0.1:5432/postgres";
const HOST = "admin.localhost:4100";

async function probe(): Promise<string> {
  if (ownerUrl === "") return "DATABASE_URL_OWNER_ADMIN is not set";
  try {
    await connect("owner_admin").sql`select 1`;
    return "";
  } catch (error) {
    return `database is not reachable: ${(error as Error).message}`;
  }
}

const skipReason = await probe();
if (skipReason !== "" && required) throw new Error(`profile.test.ts: ${skipReason}`);
if (skipReason !== "") console.warn(`profile.test.ts database tests skipped: ${skipReason}`);
const dbTest = skipReason === "" ? test : test.skip;

let dir = "";
let targetFile = "";

function env(url: string = ownerUrl || FAKE_URL) {
  return { ADMIN_CONTENT_ROOT: dir, ADMIN_TARGET_FILE: targetFile, DATABASE_URL_OWNER_ADMIN: url };
}

function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) data.append(name, item);
  }
  return data;
}

function post(data: FormData, headers: Record<string, string> = {}): Request {
  return new Request(`http://${HOST}/profile/save`, {
    method: "POST",
    headers: { host: HOST, origin: `http://${HOST}`, ...headers },
    body: data,
  });
}

const goodFields = (token: string): Record<string, string | string[]> => ({
  displayedTarget: "local",
  token,
  name: "Sample Person",
  shortBio: "Short.",
  longBio: "",
  body: "Body text.\n",
  handleLabel: ["Site", "", ""],
  handleUrl: ["https://example.test/a", "", ""],
  contactKind: ["web", "email", "x"],
  contactLabel: ["Site", "Mail", ""],
  contactUrl: ["https://example.test/", "mailto:person@example.test", ""],
  contactPublic: ["0"],
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "admin-profile-"));
  mkdirSync(join(dir, "content"));
  targetFile = join(dir, ".admin-target");
  writeFileSync(targetFile, "local\n");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

afterAll(async () => {
  await closeAll();
});

describe("contentRoot and the file token", () => {
  test("ADMIN_CONTENT_ROOT wins, otherwise the repository root", () => {
    expect(contentRoot({ ADMIN_CONTENT_ROOT: "/x" }, "/a/b/c")).toBe("/x");
    expect(contentRoot({}, "/a/b/c")).toBe("/a");
  });

  test("the token changes with the content and is fixed while the file is missing", () => {
    const file = profilePath(dir);
    const missing = fileToken(file);
    expect(missing).toMatch(/^0:[0-9a-f]{64}$/);
    writeFileSync(file, "one");
    const first = fileToken(file);
    expect(first).toMatch(/^\d+:[0-9a-f]{64}$/);
    writeFileSync(file, "two");
    expect(fileToken(file)).not.toBe(first);
  });
});

describe("writeAtomic and assertPlainPath", () => {
  test("writes the file and leaves no staging file", () => {
    const file = profilePath(dir);
    writeAtomic(file, "x");
    expect(readFileSync(file, "utf8")).toBe("x");
    expect(readdirSync(join(dir, "content"))).toEqual(["about.md"]);
  });

  test("a symbolic link as the file or the folder trips the assertion", () => {
    writeFileSync(join(dir, "elsewhere.md"), "x");
    symlinkSync(join(dir, "elsewhere.md"), profilePath(dir));
    expect(() => assertPlainPath(dir)).toThrow("symbolic link");
    rmSync(join(dir, "content"), { recursive: true });
    mkdirSync(join(dir, "other"));
    symlinkSync(join(dir, "other"), join(dir, "content"));
    expect(() => assertPlainPath(dir)).toThrow("symbolic link");
  });
});

describe("parsing the form", () => {
  test("blank handle rows are skipped and bios become optional", () => {
    const parsed = parseProfileForm(
      form({
        name: " A ",
        shortBio: " ",
        handleLabel: ["L", ""],
        handleUrl: ["https://e.test", ""],
      }),
    );
    expect(parsed).toEqual({
      name: "A",
      handles: [{ label: "L", url: "https://e.test" }],
      body: "",
    });
  });

  test("contact rows keep their order and public flag", () => {
    const links = parseContactForm(
      form({
        contactKind: ["email", "web", "x"],
        contactLabel: ["Mail", "", "X"],
        contactUrl: ["mailto:a@e.test", "", "https://x.test/a"],
        contactPublic: ["2"],
      }),
    );
    expect(links).toEqual([
      { kind: "email", label: "Mail", url: "mailto:a@e.test", public: false },
      { kind: "x", label: "X", url: "https://x.test/a", public: true },
    ]);
  });

  test("the table's limits are enforced before any write", () => {
    const row = (kind: string, label: string, url: string) =>
      form({ contactKind: kind, contactLabel: label, contactUrl: url });
    expect(() => parseContactForm(row("nope", "L", "https://e.test"))).toThrow("kind");
    expect(() => parseContactForm(row("web", "L", "http://e.test"))).toThrow("https:");
    expect(() => parseContactForm(row("web", "L", "javascript:alert(1)"))).toThrow("https:");
    expect(() => parseContactForm(row("web", "L", "https://e.test/a b"))).toThrow("https:");
    expect(() => parseContactForm(row("web", "L", `https://e.test/${"a".repeat(500)}`))).toThrow(
      "500",
    );
    expect(() => parseContactForm(row("web", "a".repeat(101), "https://e.test"))).toThrow("label");
    expect(() => parseContactForm(row("web", "", "https://e.test"))).toThrow("label");
    const many = Array.from({ length: MAX_CONTACT_LINKS + 1 }, () => "x");
    expect(() =>
      parseContactForm(
        form({
          contactKind: many.map(() => "web"),
          contactLabel: many,
          contactUrl: many.map(() => "https://e.test"),
        }),
      ),
    ).toThrow("at most");
  });
});

describe("handleProfileSave refusals", () => {
  test("a foreign origin gets 403 and nothing is written", async () => {
    const response = await handleProfileSave(
      post(form(goodFields(fileToken(profilePath(dir)))), { origin: "http://evil.test" }),
      env(),
    );
    expect(response.status).toBe(403);
    expect(existsSync(profilePath(dir))).toBe(false);
  });

  test("a foreign host gets 403", async () => {
    const response = await handleProfileSave(
      post(form(goodFields("x")), { host: "evil.test", origin: "http://evil.test" }),
      env(),
    );
    expect(response.status).toBe(403);
  });

  test("a stale displayed target gets 409", async () => {
    const response = await handleProfileSave(
      post(form({ ...goodFields(fileToken(profilePath(dir))), displayedTarget: "prod" })),
      env(),
    );
    expect(response.status).toBe(409);
    expect(existsSync(profilePath(dir))).toBe(false);
  });

  test("a missing or unknown displayed target gets 400", async () => {
    const fields = { ...goodFields("x"), displayedTarget: "elsewhere" };
    expect((await handleProfileSave(post(form(fields)), env())).status).toBe(400);
  });

  test("a changed file gets 409 and keeps the owner's edit", async () => {
    const file = profilePath(dir);
    writeFileSync(file, '---\nname: "Old"\n---\n');
    const token = fileToken(file);
    writeFileSync(file, '---\nname: "Edited elsewhere"\n---\n');
    const response = await handleProfileSave(post(form(goodFields(token))), env());
    expect(response.status).toBe(409);
    expect(readFileSync(file, "utf8")).toContain("Edited elsewhere");
  });

  test("an invalid profile gets 400 and the file stays as it was", async () => {
    const file = profilePath(dir);
    writeFileSync(file, '---\nname: "Old"\n---\n');
    const fields = { ...goodFields(fileToken(file)), handleUrl: ["http://example.test", "", ""] };
    const response = await handleProfileSave(post(form(fields)), env());
    expect(response.status).toBe(400);
    expect(readFileSync(file, "utf8")).toBe('---\nname: "Old"\n---\n');
  });

  test("an invalid contact link gets 400 and the file stays as it was", async () => {
    const file = profilePath(dir);
    const fields = { ...goodFields(fileToken(file)), contactUrl: ["http://e.test", "", ""] };
    expect((await handleProfileSave(post(form(fields)), env())).status).toBe(400);
    expect(existsSync(file)).toBe(false);
  });
});

describe("a profile the editor could not read is never overwritten", () => {
  const cases: [string, string][] = [
    [
      "a handle with an http url",
      '---\nname: "Old"\nlong_bio: "Keep me"\nhandles:\n  - label: "A"\n    url: "http://a.test"\n---\n\nBody to keep.\n',
    ],
    ["no front matter", "Body without front matter that must stay.\n"],
    [
      "a name over 100 characters",
      `---\nname: "${"a".repeat(101)}"\nlong_bio: "Keep me"\n---\n\nBody.\n`,
    ],
  ];

  for (const [name, text] of cases) {
    test(`${name}: inspect says unreadable and the save answers 409 with the file untouched`, async () => {
      const file = profilePath(dir);
      writeFileSync(file, text);
      expect(inspectProfile(dir).state).toBe("unreadable");
      const response = await handleProfileSave(
        post(
          form({
            ...goodFields(fileToken(file)),
            contactKind: [],
            contactLabel: [],
            contactUrl: [],
          }),
        ),
        env(),
      );
      expect(response.status).toBe(409);
      expect(readFileSync(file, "utf8")).toBe(text);
    });
  }

  test("a missing file is readable and carries the missing token", () => {
    const state = inspectProfile(dir);
    expect(state.state).toBe("ok");
    if (state.state === "ok") expect(state.token).toBe(fileToken(profilePath(dir)));
  });
});

describe("the profile and its token come from one snapshot", () => {
  const first = '---\nname: "First"\nkeep_me: yes\n---\n\nFirst body.\n';
  const second = '---\nname: "Second"\n---\n\nSecond body.\n';

  test("a file replaced after the read cannot change the profile or its token", () => {
    const file = profilePath(dir);
    writeFileSync(file, first);
    let taken: ReturnType<typeof snapshotFile>;
    const state = inspectProfile(dir, (path) => {
      taken = snapshotFile(path);
      writeFileSync(path, second);
      return taken;
    });
    expect(state.state).toBe("ok");
    if (state.state !== "ok") return;
    expect(state.profile.name).toBe("First");
    expect(state.source).toBe(first);
    expect(state.token).toBe(tokenOf(taken));
    expect(state.token).not.toBe(fileToken(file));
  });

  test("a save serializes from the snapshot it checked the token against", async () => {
    const file = profilePath(dir);
    writeFileSync(file, first);
    const response = await handleProfileSave(
      post(
        form({
          ...goodFields(fileToken(file)),
          contactKind: [],
          contactLabel: [],
          contactUrl: [],
          contactPublic: [],
        }),
      ),
      env(),
    );
    expect(response.status).toBe(303);
    expect(readFileSync(file, "utf8")).toContain("keep_me: yes");
  });

  test("a directory in place of the file is unreadable, never a token", () => {
    mkdirSync(profilePath(dir));
    expect(inspectProfile(dir).state).toBe("unreadable");
    expect(() => fileToken(profilePath(dir))).toThrow();
  });
});

describe("contact links the page did not read are never replaced", () => {
  test("contact rows without a links token answer 409 and write nothing", async () => {
    const file = profilePath(dir);
    const response = await handleProfileSave(post(form(goodFields(fileToken(file)))), env());
    expect(response.status).toBe(409);
    expect(existsSync(file)).toBe(false);
  });

  test("a request with no contact fields and no links token saves the file only", async () => {
    const file = profilePath(dir);
    const fields: Record<string, string | string[]> = { ...goodFields(fileToken(file)) };
    for (const key of ["contactKind", "contactLabel", "contactUrl", "contactPublic"])
      delete fields[key];
    const response = await handleProfileSave(post(form(fields)), env());
    expect(response.status).toBe(303);
    expect(readFileSync(file, "utf8")).toContain("Sample Person");
  });

  test("the links token follows the rows in order", () => {
    const a: ContactLink = { kind: "web", label: "A", url: "https://a.test", public: true };
    const b: ContactLink = { kind: "web", label: "B", url: "https://b.test", public: false };
    expect(linksToken([a, b])).toBe(linksToken([a, b]));
    expect(linksToken([a, b])).not.toBe(linksToken([b, a]));
    expect(linksToken([a])).not.toBe(linksToken([{ ...a, public: false }]));
    expect(linksToken([])).not.toBe(linksToken([a]));
  });
});

describe("contact links against the real database", () => {
  let saved: ContactLink[] = [];

  beforeAll(async () => {
    if (skipReason !== "") return;
    saved = await readContactLinks(connect("owner_admin"));
  });

  afterAll(async () => {
    if (skipReason !== "") return;
    await replaceContactLinks(connect("owner_admin"), saved);
  });

  dbTest("links are written in order with the public flag", async () => {
    const owner = connect("owner_admin");
    const links: ContactLink[] = [
      { kind: "email", label: "Mail", url: "mailto:person@example.test", public: true },
      { kind: "web", label: "Site", url: "https://example.test/", public: false },
    ];
    await replaceContactLinks(owner, links);
    expect(await readContactLinks(owner)).toEqual(links);
    await replaceContactLinks(owner, [links[1] as ContactLink]);
    expect(await readContactLinks(owner)).toEqual([links[1] as ContactLink]);
  });

  dbTest("a failing row rolls the whole replacement back", async () => {
    const owner = connect("owner_admin");
    const keep: ContactLink = {
      kind: "web",
      label: "Keep",
      url: "https://example.test/",
      public: true,
    };
    await replaceContactLinks(owner, [keep]);
    const bad = {
      kind: "web",
      label: "Bad",
      url: "http://example.test/",
      public: true,
    } as ContactLink;
    await expect(replaceContactLinks(owner, [keep, bad])).rejects.toThrow();
    expect(await readContactLinks(owner)).toEqual([keep]);
  });

  dbTest("only owner_admin may write and the count is bounded", async () => {
    const web = { ...connect("owner_admin"), role: "web_reader" } as ReturnType<typeof connect>;
    await expect(replaceContactLinks(web, [])).rejects.toThrow("owner_admin");
    const link: ContactLink = { kind: "web", label: "L", url: "https://e.test", public: false };
    await expect(
      replaceContactLinks(
        connect("owner_admin"),
        Array.from({ length: MAX_CONTACT_LINKS + 1 }, () => link),
      ),
    ).rejects.toThrow("too many");
  });

  dbTest("a save writes the file and the links, and the file loads back", async () => {
    const file = profilePath(dir);
    const owner = connect("owner_admin");
    const seen = linksToken(await readContactLinks(owner));
    const withToken = (): Record<string, string | string[]> => ({
      ...goodFields(fileToken(file)),
      linksToken: seen,
    });
    const response = await handleProfileSave(post(form(withToken())), env());
    expect(response.status).toBe(303);
    const loaded = loadProfile({ root: dir, env: {} });
    expect(loaded.name).toBe("Sample Person");
    expect(loaded.handles).toEqual([{ label: "Site", url: "https://example.test/a" }]);
    expect(await readContactLinks(connect("owner_admin"))).toEqual([
      { kind: "web", label: "Site", url: "https://example.test/", public: true },
      { kind: "email", label: "Mail", url: "mailto:person@example.test", public: false },
    ]);
    const fresh = linksToken(await readContactLinks(owner));
    const again = await handleProfileSave(
      post(form({ ...goodFields(fileToken(file)), linksToken: fresh })),
      env(),
    );
    expect(again.status).toBe(303);
    expect(readdirSync(join(dir, "content"))).toEqual(["about.md"]);
  });

  dbTest("a links token that no longer matches gives 409 and keeps links and file", async () => {
    const owner = connect("owner_admin");
    const keep: ContactLink = {
      kind: "web",
      label: "Keep",
      url: "https://keep.test",
      public: true,
    };
    await replaceContactLinks(owner, [keep]);
    const file = profilePath(dir);
    const stale = linksToken([]);
    const response = await handleProfileSave(
      post(form({ ...goodFields(fileToken(file)), linksToken: stale })),
      env(),
    );
    expect(response.status).toBe(409);
    expect(existsSync(file)).toBe(false);
    expect(await readContactLinks(owner)).toEqual([keep]);
    await expect(replaceContactLinks(owner, [], stale)).rejects.toBeInstanceOf(RequestError);
    expect(await readContactLinks(owner)).toEqual([keep]);
  });

  dbTest("two saves that both read an empty table cannot both succeed", async () => {
    const owner = connect("owner_admin");
    const mine = (label: string): ContactLink[] => [
      { kind: "web", label, url: "https://example.test/", public: true },
    ];
    for (let round = 0; round < 8; round += 1) {
      await replaceContactLinks(owner, []);
      const empty = linksToken([]);
      const results = await Promise.allSettled([
        replaceContactLinks(owner, mine("A"), empty),
        replaceContactLinks(owner, mine("B"), empty),
      ]);
      const failed = results.filter((r) => r.status === "rejected");
      expect(failed.length).toBe(1);
      expect((failed[0] as PromiseRejectedResult).reason).toBeInstanceOf(RequestError);
      expect((await readContactLinks(owner)).length).toBe(1);
    }
  });

  async function saveWhile(
    change: (file: string) => void,
    fields: Record<string, string | string[]>,
  ): Promise<Response> {
    const owner = connect("owner_admin");
    let pending: Promise<Response> | undefined;
    await owner.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${CONTACT_LOCK_KEY})`;
      pending = handleProfileSave(post(form(fields)), env());
      await Bun.sleep(300);
      change(profilePath(dir));
    });
    return pending as Promise<Response>;
  }

  dbTest("a file that moved during the save answers 409 and can finish on resubmit", async () => {
    const owner = connect("owner_admin");
    await replaceContactLinks(owner, []);
    const file = profilePath(dir);
    writeFileSync(file, '---\nname: "Before"\n---\n');
    const typed = 'Typed "name" <b>&';
    const response = await saveWhile((path) => writeFileSync(path, '---\nname: "Moved"\n---\n'), {
      ...goodFields(fileToken(file)),
      name: typed,
      linksToken: linksToken([]),
    });
    expect(response.status).toBe(409);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("contact links were saved");
    expect(html).toContain("profile text was not");
    expect(html).toContain("Typed &quot;name&quot; &lt;b&gt;&amp;");
    expect(html).not.toContain("<b>");
    expect(unlabelledControls(html)).toEqual([]);
    const saved = await readContactLinks(owner);
    expect(saved.length).toBe(2);
    expect(html).toContain(`name="linksToken" value="${linksToken(saved)}"`);
    expect(html).toContain(`name="token" value="${fileToken(file)}"`);
    expect(readFileSync(file, "utf8")).toContain("Moved");
    const again = await handleProfileSave(
      post(form({ ...goodFields(fileToken(file)), name: typed, linksToken: linksToken(saved) }), {
        referer: `http://${HOST}/profile/save`,
      }),
      env(),
    );
    expect(again.status).toBe(303);
    expect(again.headers.get("location")).toStartWith("/profile?status=saved-file-local");
    expect(loadProfile({ root: dir, env: {} }).name).toBe(typed);
  });

  dbTest("a file write that fails answers 500, keeps the text and can finish", async () => {
    const owner = connect("owner_admin");
    await replaceContactLinks(owner, []);
    const file = profilePath(dir);
    const original = '---\nname: "Before"\n---\n';
    writeFileSync(file, original);
    const at = new Date(Math.trunc(Date.now() / 1000 - 3600) * 1000);
    utimesSync(file, at, at);
    const submitted = fileToken(file);
    const response = await saveWhile(
      (path) => {
        rmSync(path);
        mkdirSync(path);
      },
      { ...goodFields(submitted), name: "Kept text", linksToken: linksToken([]) },
    );
    expect(response.status).toBe(500);
    const html = await response.text();
    expect(html).toContain("contact links were saved");
    expect(html).toContain('value="Kept text"');
    const saved = await readContactLinks(owner);
    expect(html).toContain(`name="linksToken" value="${linksToken(saved)}"`);
    expect(html).toContain(`name="token" value="${submitted}"`);
    rmSync(file, { recursive: true });
    writeFileSync(file, original);
    utimesSync(file, at, at);
    expect(fileToken(file)).toBe(submitted);
    const again = await handleProfileSave(
      post(form({ ...goodFields(submitted), name: "Kept text", linksToken: linksToken(saved) })),
      env(),
    );
    expect(again.status).toBe(303);
    expect(loadProfile({ root: dir, env: {} }).name).toBe("Kept text");
  });
});
