import { ProjectCurator } from "@myblog/ui/ProjectCurator";
import { defaultGithubLogin } from "../../lib/github-login.ts";
import { readNotice } from "../../lib/notice.ts";
import { listProjects } from "../../lib/projects.ts";
import { connectResolved, resolveTarget } from "../../lib/target.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

/**
 * Lists every project and its curation form for the displayed target.
 * A database failure shows a plain message in place of the list.
 */
export default async function ProjectsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[]; detail?: string | string[] }>;
}) {
  const text = readNotice(await searchParams);
  let resolved: ReturnType<typeof resolveTarget>;
  try {
    resolved = resolveTarget();
  } catch {
    return <PageFrame>{null}</PageFrame>;
  }
  try {
    const projects = await listProjects(connectResolved(resolved));
    return (
      <PageFrame>
        <ProjectCurator
          projects={projects}
          displayedTarget={resolved.target}
          syncAction="/projects/sync"
          curateAction="/projects/curate"
          notice={text}
          defaultLogin={defaultGithubLogin(process.env)}
        />
      </PageFrame>
    );
  } catch (error) {
    return (
      <PageFrame>
        <section>
          <h1>Projects</h1>
          <p role="alert">
            The database is not reachable:{" "}
            {error instanceof Error ? error.message : "unknown error"}
          </p>
        </section>
      </PageFrame>
    );
  }
}
