import { notFound } from "next/navigation";
import { loadProjects, type PublicProject } from "../../../lib/data";

export const dynamicParams = false;

type Params = { slug: string };

async function find(slug: string): Promise<PublicProject | undefined> {
  return (await loadProjects()).find((project) => project.slug === slug);
}

export async function generateStaticParams(): Promise<Params[]> {
  return (await loadProjects()).map((project) => ({ slug: project.slug }));
}

export async function generateMetadata({ params }: { params: Promise<Params> }) {
  const project = await find((await params).slug);
  return project ? { title: project.title, description: project.summary ?? undefined } : {};
}

export default async function ProjectPage({ params }: { params: Promise<Params> }) {
  const project = await find((await params).slug);
  if (!project) notFound();
  const paragraphs = (project.description ?? "").split(/\n{2,}/).filter((text) => text.trim());
  const links = [
    ...(project.repositoryUrl ? [{ label: "Repository", url: project.repositoryUrl }] : []),
    ...(project.demoUrl ? [{ label: "Demo", url: project.demoUrl }] : []),
    ...project.links,
  ];
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">{project.title}</h1>
        {project.summary ? <p className="reading-summary">{project.summary}</p> : null}
        <p>{[project.status, project.language, ...project.topics].filter(Boolean).join(" · ")}</p>
      </header>
      {paragraphs.map((text) => (
        <p key={text}>{text}</p>
      ))}
      {links.length > 0 ? (
        <ul>
          {links.map((link) => (
            <li key={`${link.label}${link.url}`}>
              <a href={link.url} rel="noopener noreferrer">
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}
