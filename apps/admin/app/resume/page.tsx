import { join } from "node:path";
import { loadResume } from "@myblog/content/resume";
import { TargetForm } from "@myblog/ui/TargetForm";
import { compareResume } from "../../lib/resume-check.ts";
import { activeSummary, listVersions } from "../../lib/resume-store.ts";
import { connectResolved, currentTarget, resolveTarget } from "../../lib/target.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

const NOTICES: Record<string, string> = {
  uploaded: "Uploaded. The new version is stored but not active.",
  activated: "Activated. It goes public on the next deploy.",
  deleted: "Deleted. The version and its file are gone.",
  active: "The active version cannot be deleted. Activate another version first.",
  rejected: "Rejected. Nothing was stored.",
  missing: "That version no longer exists.",
  unreadable: "That version has no passing upload check, so it was not activated.",
};

const REPO_ROOT = join(process.cwd(), "..", "..");

export default async function ResumePage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; detail?: string }>;
}) {
  const target = currentTarget();
  if (target === "invalid") return <PageFrame>{null}</PageFrame>;
  const { status, detail } = await searchParams;
  const sql = connectResolved(resolveTarget()).sql;
  const versions = await listVersions(sql);
  const active = await activeSummary(sql);
  let resumeError: string | undefined;
  let declared: { sha256: string; pages: number } | undefined;
  try {
    const resume = loadResume({ root: REPO_ROOT, env: process.env });
    declared = resume?.pdf;
  } catch (error) {
    resumeError = (error as Error).message;
  }
  const mismatches = resumeError === undefined ? compareResume(declared, active) : [];
  const notice = status !== undefined ? NOTICES[status] : undefined;
  return (
    <PageFrame>
      <section>
        <h1>Résumé</h1>
        {notice ? (
          <p role="status" data-testid="resume-notice">
            {notice}
            {status === "rejected" && detail ? ` ${detail}.` : ""}
          </p>
        ) : null}
        {resumeError !== undefined ? (
          <div role="alert" data-testid="resume-yaml-error">
            <p>content/resume.yaml could not be read, so the pairing check did not run:</p>
            <pre>{resumeError}</pre>
          </div>
        ) : null}
        {mismatches.length > 0 ? (
          <div role="alert" data-testid="resume-mismatch">
            <p>content/resume.yaml and the active PDF do not match:</p>
            <ul>
              {mismatches.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {active ? (
              <>
                <p>To pair them, put this block in content/resume.yaml:</p>
                <pre data-testid="resume-pair-block">{`pdf:\n  sha256: ${active.sha256}\n  pages: ${active.pages}`}</pre>
              </>
            ) : null}
          </div>
        ) : null}
        <h2>Upload a version</h2>
        <TargetForm action="/resume/save" displayedTarget={target} encType="multipart/form-data">
          <input type="hidden" name="intent" value="upload" />
          <label>
            PDF file
            <input type="file" name="file" accept="application/pdf" required />
          </label>
          <button type="submit">Upload</button>
        </TargetForm>
        <h2>Versions</h2>
        {versions.length === 0 ? (
          <p>No version uploaded. The site shows no download link.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Version</th>
                <th>File</th>
                <th>Pages</th>
                <th>Upload check</th>
                <th>Size</th>
                <th>Digest</th>
                <th>State</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((version) => (
                <tr key={version.id} data-active={version.active}>
                  <td>{version.id}</td>
                  <td>{version.filename}</td>
                  <td>{version.pages ?? "not inspected"}</td>
                  <td>
                    {version.sanitized && version.pages !== null ? (
                      "Passed. Metadata removed."
                    ) : (
                      <strong data-testid="resume-unchecked">
                        Not checked. Delete it and upload it again.
                      </strong>
                    )}
                  </td>
                  <td>{version.sizeBytes}</td>
                  <td>
                    <code>{version.sha256}</code>
                  </td>
                  <td>
                    {version.active ? "Active" : version.activatedAt ? "Earlier" : "Not activated"}
                  </td>
                  <td>
                    <a href={`/resume/${version.id}`} target="_blank" rel="noopener">
                      Preview
                    </a>
                    {version.active ? null : (
                      <>
                        <TargetForm action="/resume/save" displayedTarget={target}>
                          <input type="hidden" name="intent" value="activate" />
                          <input type="hidden" name="id" value={version.id} />
                          <button type="submit">
                            {version.activatedAt ? "Roll back to this" : "Activate"}
                          </button>
                        </TargetForm>
                        <TargetForm action="/resume/save" displayedTarget={target}>
                          <input type="hidden" name="intent" value="delete" />
                          <input type="hidden" name="id" value={version.id} />
                          <button type="submit">Delete</button>
                        </TargetForm>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </PageFrame>
  );
}
