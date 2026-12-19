import { assertNotProduction } from "./guard";

assertNotProduction(process.env);

export type FixtureProjectRow = {
  slug: string;
  repositoryName: string | null;
  observedVisibility: "public" | "private" | "unknown";
  hidden: boolean;
  withdrawn: boolean;
  titleOverride: string | null;
  summary: string | null;
  description: string | null;
  publicStatus: "active" | "maintained" | "paused" | "archived";
  position: number;
  featured: boolean;
  demoUrl: string | null;
  links: unknown;
};

const base = {
  observedVisibility: "public",
  hidden: false,
  withdrawn: false,
  featured: false,
  titleOverride: null,
  description: null,
  publicStatus: "active",
  demoUrl: null,
  links: [],
} as const;

export const projectRows: readonly FixtureProjectRow[] = [
  {
    ...base,
    slug: "sift",
    repositoryName: "sift",
    summary: "Sample: a searchable vault for saved links.",
    position: 3,
  },
  {
    ...base,
    slug: "troupekit",
    repositoryName: "troupekit",
    summary: "Sample: a Rust framework for agents.",
    description: "Sample description.\n\nA second paragraph with <b>markup</b> shown as text.",
    position: 1,
    demoUrl: "https://example.com/troupekit",
    links: [
      { label: "Sample docs", url: "https://example.com/docs" },
      { label: "Sample script", url: "javascript:alert(1)" },
    ],
  },
  {
    ...base,
    slug: "md2x",
    repositoryName: "md2x-renamed",
    titleOverride: "MD2X",
    summary: "Sample: one Markdown file, five output formats.",
    position: 2,
  },
  {
    ...base,
    slug: "fourth-sample",
    repositoryName: "fourth-sample",
    summary: "Sample: a fourth public project, shown first on the home page.",
    position: 4,
    featured: true,
  },
  {
    ...base,
    slug: "hidden-sample",
    repositoryName: "hidden-sample",
    summary: "Sample: hidden by the owner.",
    hidden: true,
    position: 0,
  },
  {
    ...base,
    slug: "unknown-sample",
    repositoryName: "unknown-sample",
    summary: "Sample: visibility not yet verified.",
    observedVisibility: "unknown",
    position: 0,
  },
  {
    ...base,
    slug: "withdrawn-sample",
    repositoryName: "withdrawn-sample",
    summary: "Sample: withdrawn.",
    withdrawn: true,
    position: 0,
  },
];
