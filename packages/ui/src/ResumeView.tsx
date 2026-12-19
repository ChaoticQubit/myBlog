export type ResumeKind = "role" | "education" | "project" | "skill";
export type ResumeEntry = {
  readonly kind: ResumeKind;
  readonly title: string;
  readonly organization?: string;
  readonly start?: string;
  readonly end?: string;
  readonly description?: string;
  readonly evidence: readonly { readonly label: string; readonly href: string }[];
};

const SECTIONS: readonly { kind: ResumeKind; heading: string }[] = [
  { kind: "role", heading: "Roles" },
  { kind: "education", heading: "Education" },
  { kind: "project", heading: "Selected projects" },
  { kind: "skill", heading: "Skills" },
];

type Props = {
  name: string;
  updated: string;
  entries: readonly ResumeEntry[];
  pdfHref?: string;
};

function span(entry: ResumeEntry): string | undefined {
  if (entry.start === undefined && entry.end === undefined) return undefined;
  return `${entry.start ?? ""} to ${entry.end ?? ""}`.trim();
}

/**
 * The readable, printable résumé. The download link appears only when the build found an
 * active PDF, so a visitor is never sent to a file that is not there.
 */
export function ResumeView({ name, updated, entries, pdfHref }: Props) {
  return (
    <article className="reading resume">
      <header className="reading-head">
        <h1 className="reading-title">{name}</h1>
        <p className="reading-date">
          Updated <time dateTime={updated}>{updated}</time>
        </p>
        {pdfHref ? (
          <p className="resume-download">
            <a href={pdfHref}>Download the PDF</a>
          </p>
        ) : null}
      </header>
      {SECTIONS.map(({ kind, heading }) => {
        const group = entries.filter((entry) => entry.kind === kind);
        if (group.length === 0) return null;
        return (
          <section key={kind} aria-labelledby={`resume-${kind}`} className="resume-section">
            <h2 id={`resume-${kind}`}>{heading}</h2>
            <ul className="resume-list">
              {group.map((entry) => (
                <li key={`${entry.title}-${entry.start ?? ""}`} className="resume-entry">
                  <h3>{entry.title}</h3>
                  {entry.organization ? <p className="resume-org">{entry.organization}</p> : null}
                  {span(entry) ? <p className="resume-span">{span(entry)}</p> : null}
                  {entry.description ? <p>{entry.description}</p> : null}
                  {entry.evidence.length > 0 ? (
                    <ul className="resume-evidence" aria-label="Evidence">
                      {entry.evidence.map((item) => (
                        <li key={item.href}>
                          <a href={item.href}>{item.label}</a>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </article>
  );
}
