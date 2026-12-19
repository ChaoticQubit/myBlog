import { describe, expect, test } from "bun:test";
import { httpsOnly, loadProjects, toProject } from "./data";

const FIXTURES = { MYBLOG_CONTENT: "fixtures" };

describe("loadProjects with fixtures", () => {
  test("lists only public, visible projects in the curated order", async () => {
    const slugs = (await loadProjects(FIXTURES)).map((p) => p.slug);
    expect(slugs).toEqual(["troupekit", "md2x", "sift", "fourth-sample"]);
  });

  test("carries the featured flag, set on one fixture project", async () => {
    const featured = (await loadProjects(FIXTURES)).filter((p) => p.featured).map((p) => p.slug);
    expect(featured).toEqual(["fourth-sample"]);
  });

  test("a hidden, withdrawn or unverified project never appears", async () => {
    const slugs = (await loadProjects(FIXTURES)).map((p) => p.slug);
    for (const gone of ["hidden-sample", "unknown-sample", "withdrawn-sample"])
      expect(slugs).not.toContain(gone);
  });

  test("a renamed repository keeps its site slug", async () => {
    const md2x = (await loadProjects(FIXTURES)).find((p) => p.slug === "md2x");
    expect(md2x?.repositoryUrl).toBe("https://github.com/example/md2x-renamed");
    expect(md2x?.title).toBe("MD2X");
  });

  test("drops links that are not https", async () => {
    const troupekit = (await loadProjects(FIXTURES)).find((p) => p.slug === "troupekit");
    expect(troupekit?.links).toEqual([{ label: "Sample docs", url: "https://example.com/docs" }]);
  });

  test("falls back to fixtures with no database URL outside production", async () => {
    expect((await loadProjects({})).length).toBe(4);
  });
});

describe("loadProjects guards", () => {
  test("a production build without a database URL fails", async () => {
    await expect(loadProjects({ VERCEL_ENV: "production" })).rejects.toThrow(
      "DATABASE_URL_WEB_READER",
    );
  });

  test("a production build refuses the fixtures switch", async () => {
    await expect(loadProjects({ ...FIXTURES, VERCEL_ENV: "production" })).rejects.toThrow(
      "production",
    );
  });

  test("rejects an unknown content source", async () => {
    await expect(loadProjects({ MYBLOG_CONTENT: "other" })).rejects.toThrow("MYBLOG_CONTENT");
  });
});

describe("toProject", () => {
  const row = {
    slug: "ok",
    title: "Ok",
    summary: null,
    description: null,
    public_status: "active",
    position: 1,
    featured: false,
    demo_url: "http://example.com",
    links: "not an array",
    repository_url: "javascript:alert(1)",
    language: null,
    topics: null,
  };

  test("keeps https URLs only and tolerates malformed links", () => {
    const project = toProject(row);
    expect(project.demoUrl).toBeNull();
    expect(project.repositoryUrl).toBeNull();
    expect(project.links).toEqual([]);
    expect(project.topics).toEqual([]);
  });

  test("asserts a bad slug or status", () => {
    expect(() => toProject({ ...row, slug: "Bad Slug" })).toThrow("bad project slug");
    expect(() => toProject({ ...row, public_status: "secret" })).toThrow("bad project status");
  });
});

describe("httpsOnly", () => {
  test("accepts https and refuses everything else", () => {
    expect(httpsOnly("https://example.com/a")).toBe("https://example.com/a");
    for (const bad of ["http://x.com", "javascript:alert(1)", "//x.com", "https://a b", "", 5])
      expect(httpsOnly(bad)).toBeNull();
  });
});
