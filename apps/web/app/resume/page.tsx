import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadResume } from "@myblog/content/resume";
import { ResumeView } from "@myblog/ui/ResumeView";
import { notFound } from "next/navigation";

const REPO_ROOT = join(process.cwd(), "..", "..");
const PDF_FILE = join(process.cwd(), "public", "resume.pdf");

export const metadata = { title: "Résumé", description: "Roles, education, projects and skills." };

/**
 * Prerendered from content/resume.yaml. The download link is present only when the build
 * copied an active PDF to public/resume.pdf, so the page and the file always agree.
 */
export default function ResumePage() {
  const resume = loadResume({ root: REPO_ROOT, env: process.env });
  if (resume === undefined) notFound();
  return (
    <ResumeView
      name={resume.name}
      updated={resume.updated}
      entries={resume.entries}
      {...(existsSync(PDF_FILE) ? { pdfHref: "/resume.pdf" } : {})}
    />
  );
}
