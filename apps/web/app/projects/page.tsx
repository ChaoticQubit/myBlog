import { projects } from "@myblog/site/pages/views";
import { pageMetadata, show } from "../../lib/view";

export const generateMetadata = () => pageMetadata("/projects");

export default function ProjectsPage() {
  return show("projects", "/projects", projects);
}
