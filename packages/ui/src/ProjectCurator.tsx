import type { AdminState } from "./AdminFrame";
import { TargetForm } from "./TargetForm";

export type CuratedProject = {
  id: number;
  slug: string;
  position: number;
  hidden: boolean;
  featured: boolean;
  titleOverride: string | null;
  summaryOverride: string | null;
  repoName: string | null;
  repoDescription: string | null;
  repoUrl: string | null;
  visibility: string | null;
  lastVerifiedAt: string | null;
};

type Props = {
  projects: readonly CuratedProject[];
  displayedTarget: AdminState;
  syncAction: string;
  curateAction: string;
  notice?: string;
  defaultLogin?: string;
};

/**
 * The projects screen: a sync form and one curation form per project.
 * Every string comes from GitHub or the owner and is rendered as text only. Each control is
 * labelled, a new repository stays hidden until the owner clears Hidden, and a repository
 * no longer seen as public is flagged because the site withholds it.
 */
export function ProjectCurator({
  projects,
  displayedTarget,
  syncAction,
  curateAction,
  notice,
  defaultLogin,
}: Props) {
  return (
    <section className="project-curator">
      <h1>Projects</h1>
      {notice ? <p role="status">{notice}</p> : null}
      <TargetForm action={syncAction} displayedTarget={displayedTarget} className="project-sync">
        <label>
          GitHub login
          <input
            type="text"
            name="login"
            required
            maxLength={39}
            autoComplete="off"
            defaultValue={defaultLogin ?? ""}
          />
        </label>
        <button type="submit">Sync public repositories</button>
      </TargetForm>
      {projects.length === 0 ? <p>No projects yet. Sync to list your repositories.</p> : null}
      <ol className="project-list">
        {projects.map((project) => (
          <li key={project.id} data-project={project.slug}>
            <h2>{project.titleOverride ?? project.repoName ?? project.slug}</h2>
            <p>
              {project.repoUrl ? <a href={project.repoUrl}>{project.repoUrl}</a> : "No repository"}
              {project.visibility && project.visibility !== "public" ? (
                <strong> Not seen as public: withheld from the site</strong>
              ) : null}
            </p>
            {project.repoDescription ? <p>{project.repoDescription}</p> : null}
            <TargetForm
              action={curateAction}
              displayedTarget={displayedTarget}
              className="project-curate"
            >
              <input type="hidden" name="id" value={project.id} />
              <label>
                Site slug
                <input
                  type="text"
                  name="slug"
                  defaultValue={project.slug}
                  required
                  maxLength={80}
                />
              </label>
              <label>
                Position
                <input
                  type="number"
                  name="position"
                  defaultValue={project.position}
                  min={0}
                  max={9999}
                  required
                />
              </label>
              <label>
                <input type="checkbox" name="hidden" defaultChecked={project.hidden} />
                Hidden
              </label>
              <label>
                <input type="checkbox" name="featured" defaultChecked={project.featured} />
                Featured on home
              </label>
              <label>
                Title override
                <input
                  type="text"
                  name="titleOverride"
                  defaultValue={project.titleOverride ?? ""}
                  maxLength={120}
                />
              </label>
              <label>
                Description override
                <textarea
                  name="summaryOverride"
                  defaultValue={project.summaryOverride ?? ""}
                  maxLength={500}
                  rows={3}
                />
              </label>
              <button type="submit">Save</button>
            </TargetForm>
          </li>
        ))}
      </ol>
    </section>
  );
}
