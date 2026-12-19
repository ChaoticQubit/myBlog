import type { AdminState } from "./AdminFrame";
import { CheckField, Field } from "./Field";
import { AdminNotice, PageIntro } from "./PageIntro";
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
      <PageIntro>
        Your GitHub repositories, as projects. Choose which ones the public Projects page lists,
        their order, and which appear first on the home page.
      </PageIntro>
      {notice ? <AdminNotice>{notice}</AdminNotice> : null}
      <TargetForm action={syncAction} displayedTarget={displayedTarget} className="project-sync">
        <Field
          label="GitHub login"
          hint="Your GitHub user name. Sync copies your public repositories here; new ones start hidden."
        >
          {(control) => (
            <input
              {...control}
              type="text"
              name="login"
              required
              maxLength={39}
              autoComplete="off"
              defaultValue={defaultLogin ?? ""}
              placeholder="your-github-name"
            />
          )}
        </Field>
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
              <Field
                label="Site slug"
                hint="The project's web address: /projects/ followed by this. Lowercase letters, numbers and dashes."
              >
                {(control) => (
                  <input
                    {...control}
                    type="text"
                    name="slug"
                    defaultValue={project.slug}
                    required
                    maxLength={80}
                    placeholder="my-project"
                  />
                )}
              </Field>
              <Field
                label="Position"
                hint="A whole number from 0 to 9999. Lower numbers are listed first."
              >
                {(control) => (
                  <input
                    {...control}
                    type="number"
                    name="position"
                    defaultValue={project.position}
                    min={0}
                    max={9999}
                    required
                  />
                )}
              </Field>
              <CheckField label="Hidden" hint="Tick to keep this project off the public site.">
                {(control) => (
                  <input
                    {...control}
                    type="checkbox"
                    name="hidden"
                    defaultChecked={project.hidden}
                  />
                )}
              </CheckField>
              <CheckField
                label="Featured on home"
                hint="Lists this project before the others on the home page."
              >
                {(control) => (
                  <input
                    {...control}
                    type="checkbox"
                    name="featured"
                    defaultChecked={project.featured}
                  />
                )}
              </CheckField>
              <Field
                label="Title override"
                hint="Optional. Replaces the repository name as the project's title."
              >
                {(control) => (
                  <input
                    {...control}
                    type="text"
                    name="titleOverride"
                    defaultValue={project.titleOverride ?? ""}
                    maxLength={120}
                    placeholder="A friendlier name"
                  />
                )}
              </Field>
              <Field
                label="Description override"
                hint="Optional, at most 500 characters. Replaces the GitHub description."
              >
                {(control) => (
                  <textarea
                    {...control}
                    name="summaryOverride"
                    defaultValue={project.summaryOverride ?? ""}
                    maxLength={500}
                    rows={3}
                    placeholder="One or two sentences about what this project is."
                  />
                )}
              </Field>
              <button type="submit">Save</button>
            </TargetForm>
          </li>
        ))}
      </ol>
    </section>
  );
}
