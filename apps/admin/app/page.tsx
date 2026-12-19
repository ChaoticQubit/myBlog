import Link from "next/link";
import { SECTIONS } from "../lib/sections.ts";
import { PageFrame } from "./page-frame.tsx";

export default function AdminIndex() {
  return (
    <PageFrame>
      <section>
        <h1>Admin</h1>
        <ul className="admin-sections">
          {SECTIONS.map((section) => (
            <li key={section.slug}>
              <Link href={`/${section.slug}`}>{section.label}</Link>
            </li>
          ))}
        </ul>
      </section>
    </PageFrame>
  );
}
