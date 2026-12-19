export type Section = { slug: string; label: string };

export const SECTIONS: readonly Section[] = [
  { slug: "writing", label: "Writing" },
  { slug: "projects", label: "Projects" },
  { slug: "shelf", label: "Shelf" },
  { slug: "profile", label: "Profile" },
  { slug: "resume", label: "Résumé" },
  { slug: "unfinished", label: "Unfinished" },
  { slug: "persona", label: "Persona" },
  { slug: "health", label: "Health" },
];

export function findSection(slug: string): Section | undefined {
  return SECTIONS.find((section) => section.slug === slug);
}
