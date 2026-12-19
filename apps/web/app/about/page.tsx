import { join } from "node:path";
import { loadProfile } from "@myblog/content/about";
import { renderEssay } from "@myblog/content/render";
import { notFound } from "next/navigation";
import { AboutView, hasAbout } from "../profile-views";

const REPO_ROOT = join(process.cwd(), "..", "..");

export function generateMetadata() {
  const profile = loadProfile({ root: REPO_ROOT, env: process.env });
  return {
    title: "About",
    ...(profile.shortBio ? { description: profile.shortBio } : {}),
  };
}

export default async function AboutPage() {
  const profile = loadProfile({ root: REPO_ROOT, env: process.env });
  if (!hasAbout(profile)) notFound();
  const { html } = profile.body.trim() === "" ? { html: "" } : await renderEssay(profile.body);
  return <AboutView profile={profile} html={html} />;
}
