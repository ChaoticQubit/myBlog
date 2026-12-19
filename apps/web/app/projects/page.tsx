import Link from "next/link";
import { loadProjects } from "../../lib/data";

export const metadata = { title: "Projects" };

export default async function ProjectsPage() {
  const projects = await loadProjects();
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">Projects</h1>
      </header>
      {projects.length === 0 ? (
        <p>No public projects yet.</p>
      ) : (
        <ul className="note-list">
          {projects.map((project) => (
            <li key={project.slug} className="note">
              <Link className="note-name" href={`/projects/${project.slug}`}>
                {project.title}
              </Link>
              {project.summary ? <p className="note-blurb">{project.summary}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
