import { DocView } from "@myblog/blocks/render";
import type { Body, PageData, ViewLink } from "@myblog/site/pages";
import Link from "next/link";
import type { ReactNode } from "react";

type Data<Name extends keyof PageData> = { readonly data: PageData[Name] };

function Page({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="prose">
      <h1 className="reading-title">{title}</h1>
      {children}
    </div>
  );
}

function Document({ body }: { body: Body }) {
  return (
    <DocView
      doc={body.doc}
      outline={body.outline}
      images={body.images}
      highlights={body.highlights}
    />
  );
}

function Links({ links }: { links: readonly ViewLink[] }) {
  if (links.length === 0) return null;
  return (
    <ul>
      {links.map((link) => (
        <li key={`${link.href} ${link.label}`}>
          <Link href={link.href}>{link.label}</Link>
        </li>
      ))}
    </ul>
  );
}

function Paragraphs({ paragraphs }: { paragraphs: readonly string[] }) {
  return paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>);
}

export function Projects({ data }: Data<"projects">) {
  return (
    <Page title="Projects">
      <Links links={data.projects.map(({ title, href }) => ({ label: title, href }))} />
    </Page>
  );
}

export function Project({ data }: Data<"project">) {
  return (
    <Page title={data.title}>
      {data.summary ? <p>{data.summary}</p> : null}
      <Paragraphs paragraphs={data.paragraphs} />
      <Links links={data.links} />
    </Page>
  );
}

export function Shelf({ data }: Data<"shelf">) {
  return (
    <Page title="Shelf">
      {data.groups.map((group) => (
        <section key={group.kind}>
          <h2>{group.heading}</h2>
          <ul>
            {group.entries.map((entry) => (
              <li key={`${entry.title} ${entry.span}`}>
                {entry.title}, {entry.span}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Page>
  );
}

export function Unfinished({ data }: Data<"unfinished">) {
  return (
    <Page title="Unfinished">
      {data.entries.map((entry) => (
        <article key={entry.slug}>
          <h2>{entry.title}</h2>
          <p>{entry.question}</p>
          <Document body={entry.body} />
        </article>
      ))}
    </Page>
  );
}

export function About({ data }: Data<"about">) {
  return (
    <Page title={data.name}>
      <Paragraphs paragraphs={data.paragraphs} />
      <Document body={data.body} />
      <Links links={data.handles} />
    </Page>
  );
}

export function Resume({ data }: Data<"resume">) {
  return (
    <Page title={data.name}>
      {data.sections.map((section) => (
        <section key={section.kind}>
          <h2>{section.heading}</h2>
          <ul>
            {section.entries.map((entry) => (
              <li key={`${entry.title} ${entry.span}`}>{entry.title}</li>
            ))}
          </ul>
        </section>
      ))}
      {data.pdfHref ? (
        <p>
          <a href={data.pdfHref}>Download the PDF</a>
        </p>
      ) : null}
    </Page>
  );
}

export function Contact({ data }: Data<"contact">) {
  return (
    <Page title="Contact">
      <Links links={data.links} />
      <Links links={data.handles} />
    </Page>
  );
}

export function Search({ data }: Data<"search">) {
  return (
    <Page title="Search">
      <Links links={data.browse} />
    </Page>
  );
}

export function Privacy({ data }: Data<"privacy">) {
  return <Page title={data.title}>{data.body ? <Document body={data.body} /> : null}</Page>;
}

export function NotFound({ data }: Data<"notFound">) {
  return (
    <Page title="Page not found">
      <p>
        Nothing lives at this address. Go <Link href="/">home</Link>
        {data.writingHref ? (
          <>
            {" "}
            or browse the <Link href={data.writingHref}>writing</Link>
          </>
        ) : null}
        {data.searchHref ? (
          <>
            , or <Link href={data.searchHref}>search</Link> the site
          </>
        ) : null}
        .
      </p>
    </Page>
  );
}
