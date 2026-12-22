import "@myblog/ui/styles/admin/projects.css";
import { PageFrame } from "../page-frame.tsx";
import { ProjectsContent } from "./content.tsx";

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  return <PageFrame>{await ProjectsContent()}</PageFrame>;
}
