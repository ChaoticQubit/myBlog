import { join } from "node:path";
import { loadProfile } from "@myblog/content/about";
import { notFound } from "next/navigation";
import { readContactLinks } from "../../lib/contact-links";
import { ContactView, hasContact } from "../profile-views";

const REPO_ROOT = join(process.cwd(), "..", "..");

export const metadata = { title: "Contact" };

export default async function ContactPage() {
  const profile = loadProfile({ root: REPO_ROOT, env: process.env });
  const links = await readContactLinks(process.env);
  if (!hasContact(profile, links)) notFound();
  return <ContactView handles={profile.handles} links={links} />;
}
