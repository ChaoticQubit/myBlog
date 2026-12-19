export type Section = { slug: string; label: string; description: string };

export const SECTIONS: readonly Section[] = [
  {
    slug: "writing",
    label: "Writing",
    description:
      "Write, edit and publish essays. Shows on the public Writing page and the home page.",
  },
  {
    slug: "projects",
    label: "Projects",
    description:
      "Choose which of your GitHub repositories appear as projects, and in what order. Shows on the public Projects page, and on the home page when marked Featured.",
  },
  {
    slug: "shelf",
    label: "Shelf",
    description:
      "The books, films and other things you are reading or watching. Shows on the public Shelf page and the home page.",
  },
  {
    slug: "profile",
    label: "Profile",
    description:
      "Your name, bios, handles and contact links. Shows on the public home, About and Contact pages.",
  },
  {
    slug: "resume",
    label: "Résumé",
    description:
      "Upload the PDF résumé and choose which version is public. Shows on the public Résumé page.",
  },
  {
    slug: "unfinished",
    label: "Unfinished",
    description:
      "Experiments and ideas that are not done yet. Shows on the public Unfinished page.",
  },
  {
    slug: "persona",
    label: "Persona",
    description:
      "The voice and approved facts the public chat answers from. Shows in the site chat.",
  },
  {
    slug: "health",
    label: "Health",
    description: "A checklist of what is set up and what is missing. Not shown on the public site.",
  },
];

export function findSection(slug: string): Section | undefined {
  return SECTIONS.find((section) => section.slug === slug);
}
