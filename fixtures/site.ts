import { assertNotProduction } from "./guard";

assertNotProduction(process.env);

export const site = {
  name: "Arman Singhal",
  bio: "Sample introduction. A short paragraph in Arman's own words will replace this text.",
  links: {
    github: "https://github.com/ChaoticQubit",
    contact: "/contact",
  },
  projects: [
    { slug: "troupekit", name: "troupekit", blurb: "Sample: a Rust framework for agents." },
    { slug: "md2x", name: "MD2X", blurb: "Sample: one Markdown file, five output formats." },
    { slug: "sift", name: "sift", blurb: "Sample: a searchable vault for saved links." },
  ],
  essays: [
    {
      slug: "where-does-an-agent-wake-up",
      title: "Where does an agent wake up?",
      summary: "Sample summary of a short question about agents.",
      date: "2026-12-12",
      tag: "Sample",
      projectSlug: "troupekit",
    },
    {
      slug: "one-markdown-file-five-exits",
      title: "One Markdown file, five exits",
      summary: "Sample summary of a short question about documents.",
      date: "2026-11-28",
      tag: "Sample",
      projectSlug: "md2x",
    },
    {
      slug: "the-second-life-of-a-saved-link",
      title: "The second life of a saved link",
      summary: "Sample summary of a short question about saved links.",
      date: "2026-11-09",
      tag: "Sample",
      projectSlug: "sift",
    },
    {
      slug: "a-clean-install-is-a-useful-constraint",
      title: "A clean install is a useful constraint",
      summary: "Sample summary of a short question about defaults.",
      date: "2026-10-21",
      tag: "Sample",
    },
  ],
  shelf: {
    book: "Sample book",
    film: "Sample film",
    game: "Sample game",
  },
};
