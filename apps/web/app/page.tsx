import { Notebook } from "@myblog/ui/Notebook";
import { site } from "../../../fixtures/site";

export default function Page() {
  return (
    <Notebook
      name={site.name}
      bio={site.bio}
      links={site.links}
      essays={site.essays}
      projects={site.projects}
      shelf={site.shelf}
    />
  );
}
