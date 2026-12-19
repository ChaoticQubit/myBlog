import { notFound } from "next/navigation";
import { findSection } from "../../lib/sections.ts";
import { PageFrame } from "../page-frame.tsx";

export default async function NotBuilt({ params }: { params: Promise<{ section: string }> }) {
  const section = findSection((await params).section);
  if (!section) notFound();
  return (
    <PageFrame>
      <section>
        <h1>{section.label}</h1>
        <p>Not built yet</p>
      </section>
    </PageFrame>
  );
}
