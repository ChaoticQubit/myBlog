import type { PageData, ResumeSection } from "@myblog/site/pages";
import { Anchor, ContactForm, Document, LinkList } from "./parts";

export function About({ data }: { data: PageData["about"] }) {
  const { name, shortBio, paragraphs, body, handles } = data;
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">{name}</h1>
        {shortBio ? <p className="reading-summary">{shortBio}</p> : null}
      </header>
      <div className="reading-layout reading-solo">
        <div className="reading-body prose">
          {paragraphs.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
          {body.doc.blocks.length > 0 ? (
            <div>
              <Document body={body} />
            </div>
          ) : null}
          {handles.length > 0 ? (
            <>
              <h2>Elsewhere</h2>
              <LinkList links={handles} />
            </>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function Section({ section }: { section: ResumeSection }) {
  const id = `resume-${section.kind}`;
  return (
    <section aria-labelledby={id} className="resume-section">
      <h2 id={id}>{section.heading}</h2>
      <ul className="resume-list">
        {section.entries.map(({ title, organization, span, description, evidence }) => (
          <li key={`${title} ${organization} ${span}`} className="resume-entry">
            <h3>{title}</h3>
            {organization ? <p className="resume-org">{organization}</p> : null}
            {span ? <p className="resume-span">{span}</p> : null}
            {description ? <p>{description}</p> : null}
            {evidence.length > 0 ? (
              <ul className="resume-evidence" aria-label="Evidence">
                {evidence.map((link) => (
                  <li key={link.href}>
                    <Anchor link={link} />
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Resume({ data }: { data: PageData["resume"] }) {
  const { name, updated, sections, pdfHref } = data;
  return (
    <article className="reading resume">
      <header className="reading-head">
        <h1 className="reading-title">{name}</h1>
        {updated ? (
          <p className="reading-date">
            Updated <time dateTime={updated.iso}>{updated.label}</time>
          </p>
        ) : null}
        {pdfHref ? (
          <p className="resume-download">
            <a href={pdfHref}>Download the PDF</a>
          </p>
        ) : null}
      </header>
      {sections.length === 0 ? <p>Nothing is listed here yet.</p> : null}
      {sections.map((section) => (
        <Section key={section.kind} section={section} />
      ))}
    </article>
  );
}

export function Contact({ data }: { data: PageData["contact"] }) {
  const { links, handles, form } = data;
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">Contact</h1>
      </header>
      <div className="reading-layout reading-solo">
        <div className="reading-body prose">
          {links.length === 0 && handles.length === 0 ? (
            <p>No contact details are shared here yet.</p>
          ) : null}
          <LinkList links={links} />
          {handles.length > 0 ? (
            <>
              {links.length > 0 ? <h2>Elsewhere</h2> : null}
              <LinkList links={handles} />
            </>
          ) : null}
          <ContactForm open={form} />
        </div>
      </div>
    </article>
  );
}
