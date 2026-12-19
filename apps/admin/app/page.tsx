import { PageIntro } from "@myblog/ui/PageIntro";
import Link from "next/link";
import { SECTIONS } from "../lib/sections.ts";
import { PageFrame } from "./page-frame.tsx";

export default function AdminIndex() {
  return (
    <PageFrame>
      <section>
        <h1>Admin</h1>
        <PageIntro>
          This is the owner dashboard for armansinghal.com. Pick a section to change what the public
          site shows; each card says which public page it feeds.
        </PageIntro>
        <ul className="admin-sections">
          {SECTIONS.map((section) => (
            <li key={section.slug}>
              <Link href={`/${section.slug}`}>{section.label}</Link>
              <p>{section.description}</p>
            </li>
          ))}
        </ul>
      </section>
    </PageFrame>
  );
}
