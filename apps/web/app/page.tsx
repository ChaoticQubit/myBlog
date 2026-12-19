import { MAX_REFERENCES } from "@myblog/ui/lib/numbering";
import { Notebook } from "@myblog/ui/Notebook";
import { site } from "../../../fixtures/site";
import { loadProjects } from "../lib/data";

export default async function Page() {
  const projects = (await loadProjects()).slice(0, MAX_REFERENCES).map((project) => ({
    slug: project.slug,
    name: project.title,
    blurb: project.summary ?? "",
  }));
  return (
    <Notebook
      name={site.name}
      bio={site.bio}
      links={site.links}
      essays={site.essays}
      projects={projects}
      shelf={site.shelf}
    />
  );
}
