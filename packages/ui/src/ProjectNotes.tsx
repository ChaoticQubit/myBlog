import Link from "next/link";

export type Project = { slug: string; name: string; blurb: string };

type Props = {
  projects: readonly Project[];
  numbers: ReadonlyMap<string, number>;
};

/** Numbered project notes in the margin, in owner order, with a link to the index. */
export function ProjectNotes({ projects, numbers }: Props) {
  if (projects.length === 0) return null;
  return (
    <section className="notes" aria-labelledby="projects-heading">
      <h2 id="projects-heading">Projects</h2>
      <ul className="note-list">
        {projects.map((project) => (
          <li key={project.slug} id={`project-${project.slug}`} className="note">
            <span className="note-number">[{numbers.get(project.slug)}]</span>
            <Link className="note-name" href={`/projects/${project.slug}`}>
              {project.name}
            </Link>
            <p className="note-blurb">{project.blurb}</p>
          </li>
        ))}
      </ul>
      <Link className="more-link" href="/projects">
        Project index
      </Link>
    </section>
  );
}
