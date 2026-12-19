import { describe, expect, test } from "bun:test";
import { assertPrerendered, type PrerenderManifest } from "./csp-routes.ts";

const emptyDynamic: PrerenderManifest = {
  routes: { "/": {}, "/projects": {} },
  dynamicRoutes: { "/projects/[slug]": { fallback: false } },
};

describe("assertPrerendered", () => {
  test("accepts a dynamic route whose generateStaticParams returned nothing", () => {
    expect(() =>
      assertPrerendered(["/", "/projects", "/projects/[slug]"], ["/", "/projects"], emptyDynamic),
    ).not.toThrow();
  });

  test("accepts a dynamic route with prerendered items", () => {
    const manifest: PrerenderManifest = {
      routes: { "/": {}, "/projects/a": {} },
      dynamicRoutes: { "/projects/[slug]": { fallback: false } },
    };
    expect(() =>
      assertPrerendered(["/", "/projects/[slug]"], ["/", "/projects/a"], manifest),
    ).not.toThrow();
  });

  test("rejects a dynamic route that is rendered at request time", () => {
    const manifest: PrerenderManifest = { routes: { "/": {} }, dynamicRoutes: {} };
    expect(() => assertPrerendered(["/", "/projects/[slug]"], ["/"], manifest)).toThrow(
      /\/projects\/\[slug\] is not prerendered/,
    );
  });

  test("rejects a dynamic route that allows fallback rendering", () => {
    const manifest: PrerenderManifest = {
      routes: { "/": {} },
      dynamicRoutes: { "/projects/[slug]": { fallback: null } },
    };
    expect(() => assertPrerendered(["/", "/projects/[slug]"], ["/"], manifest)).toThrow(
      /not prerendered/,
    );
  });

  test("rejects a static page with no file", () => {
    const manifest: PrerenderManifest = { routes: { "/": {} }, dynamicRoutes: {} };
    expect(() => assertPrerendered(["/", "/projects"], ["/"], manifest)).toThrow(
      /\/projects is not prerendered/,
    );
  });

  test("rejects a route the manifest lists but whose file is missing", () => {
    const manifest: PrerenderManifest = {
      routes: { "/": {}, "/projects/a": {} },
      dynamicRoutes: { "/projects/[slug]": { fallback: false } },
    };
    expect(() => assertPrerendered(["/", "/projects/[slug]"], ["/"], manifest)).toThrow(
      /\/projects\/a is in the prerender manifest but has no file/,
    );
  });

  test("accepts an empty catch-all route", () => {
    const manifest: PrerenderManifest = {
      routes: { "/writing": {} },
      dynamicRoutes: { "/writing/by/[...filter]": { fallback: false } },
    };
    expect(() =>
      assertPrerendered(["/writing", "/writing/by/[...filter]"], ["/writing"], manifest),
    ).not.toThrow();
  });

  test("skips a route handler, which has no page and no data route", () => {
    const manifest: PrerenderManifest = {
      routes: {
        "/": { dataRoute: "/index.rsc" },
        "/sitemap.xml": { dataRoute: null },
        "/feed.xml": { dataRoute: null },
      },
      dynamicRoutes: {},
    };
    expect(() => assertPrerendered(["/"], ["/"], manifest)).not.toThrow();
  });

  test("still rejects a page route whose file is missing beside a route handler", () => {
    const manifest: PrerenderManifest = {
      routes: {
        "/": { dataRoute: "/index.rsc" },
        "/writing": { dataRoute: "/writing.rsc" },
        "/sitemap.xml": { dataRoute: null },
      },
      dynamicRoutes: {},
    };
    expect(() => assertPrerendered(["/"], ["/"], manifest)).toThrow(
      /\/writing is in the prerender manifest but has no file/,
    );
  });
});
