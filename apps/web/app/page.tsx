import { join } from "node:path";
import { loadProfile } from "@myblog/content/about";
import { loadEssays } from "@myblog/content/load";
import { MAX_REFERENCES } from "@myblog/ui/lib/numbering";
import { snapshotShelf } from "@myblog/ui/lib/shelf";
import { Notebook } from "@myblog/ui/Notebook";
import { readContactLinks } from "../lib/contact-links";
import { loadProjects } from "../lib/data";
import { buildHome, essaysForHome } from "../lib/home";
import { loadShelf } from "../lib/shelf";
import { hasContact } from "./profile-views";

const REPO_ROOT = join(process.cwd(), "..", "..");

export default async function Page() {
  const options = { root: REPO_ROOT, env: process.env };
  const profile = loadProfile(options);
  const intro = buildHome(profile, hasContact(profile, await readContactLinks(process.env)));
  const projects = (await loadProjects()).slice(0, MAX_REFERENCES).map((project) => ({
    slug: project.slug,
    name: project.title,
    blurb: project.summary ?? "",
  }));
  return (
    <Notebook
      name={intro.name}
      bio={intro.bio}
      links={intro.links}
      essays={essaysForHome(loadEssays(options))}
      projects={projects}
      shelf={snapshotShelf(await loadShelf())}
    />
  );
}
