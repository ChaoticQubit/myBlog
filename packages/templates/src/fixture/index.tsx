import "./style.css";
import { DocView } from "@myblog/blocks/render";
import type { Body } from "@myblog/site/pages";
import { CurrentLink } from "@myblog/ui/CurrentLink";
import type { ReactNode } from "react";
import { templateInfo } from "../registry";
import type { Template } from "../template";
import { Widget } from "./widget.tsx";

function Page({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <>
      <h1>{title}</h1>
      {children}
    </>
  );
}

function Document({ body }: { body: Body }) {
  return <DocView doc={body.doc} outline={body.outline} images={body.images} />;
}

function Items({ items }: { items: readonly string[] }) {
  return (
    <ul>
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

export const template: Template = {
  ...templateInfo("fixture"),
  Frame: ({ site, children }) => (
    <div className="fixture-template-marker">
      <a href="#main">Skip to content</a>
      <nav aria-label="Site">
        <a href="/">{site.name}</a>
        {site.nav.map((entry) => (
          <CurrentLink key={entry.href} href={entry.href}>
            {entry.label}
          </CurrentLink>
        ))}
      </nav>
      <main id="main">{children}</main>
      <Widget />
    </div>
  ),
  pages: {
    home: (data) => (
      <Page title={data.name}>
        <p>{data.bio}</p>
        <Items items={data.articles.map((article) => article.title)} />
        <Items items={data.projects.map((project) => project.name)} />
      </Page>
    ),
    articles: (data) => (
      <Page title={data.title}>
        <Items items={data.groups.flatMap((group) => group.articles.map((entry) => entry.title))} />
      </Page>
    ),
    article: (data) => (
      <Page title={data.title}>
        <DocView
          doc={data.body.doc}
          outline={data.body.outline}
          images={data.body.images}
          notes={data.notes}
          updates={data.history?.entries}
          eagerFirstImage
        />
      </Page>
    ),
    projects: (data) => (
      <Page title="Projects">
        <Items items={data.projects.map((project) => project.title)} />
      </Page>
    ),
    project: (data) => (
      <Page title={data.title}>
        <Items items={data.paragraphs} />
      </Page>
    ),
    shelf: (data) => (
      <Page title="Shelf">
        <Items items={data.groups.flatMap((group) => group.entries.map((entry) => entry.title))} />
      </Page>
    ),
    unfinished: (data) => (
      <Page title="Unfinished">
        {data.entries.map((entry) => (
          <article key={entry.slug}>
            <h2>{entry.title}</h2>
            <Document body={entry.body} />
          </article>
        ))}
      </Page>
    ),
    about: (data) => (
      <Page title={data.name}>
        <Items items={data.paragraphs} />
        <Document body={data.body} />
      </Page>
    ),
    resume: (data) => (
      <Page title={data.name}>
        <Items items={data.sections.map((section) => section.heading)} />
      </Page>
    ),
    contact: (data) => (
      <Page title="Contact">
        <Items items={data.links.map((link) => link.label)} />
      </Page>
    ),
    search: (data) => (
      <Page title="Search">
        <Items items={data.browse.map((link) => link.label)} />
      </Page>
    ),
    privacy: (data) => (
      <Page title={data.title}>{data.body ? <Document body={data.body} /> : null}</Page>
    ),
    notFound: () => <Page title="Not found" />,
  },
};
