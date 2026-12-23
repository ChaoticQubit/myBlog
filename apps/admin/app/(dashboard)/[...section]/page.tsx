import { notFound } from "next/navigation";
import { findSection } from "../../../lib/sections.ts";
import { PageFrame } from "../page-frame.tsx";

export default async function NotBuilt({ params }: { params: Promise<{ section: string[] }> }) {
  const [first = "", ...more] = (await params).section;
  const section = more.length === 0 ? findSection(first) : undefined;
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
