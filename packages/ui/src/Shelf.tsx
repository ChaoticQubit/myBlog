import type { ReactNode } from "react";

export type ShelfData = { book?: string; film?: string; game?: string };

type Slot = { key: keyof ShelfData; label: string; icon: ReactNode };

const SLOTS: readonly Slot[] = [
  {
    key: "book",
    label: "Reading",
    icon: (
      <path d="M4 5.5C6.5 4.5 9.5 4.5 12 6c2.5-1.5 5.5-1.5 8-.5v13c-2.5-1-5.5-1-8 .5-2.5-1.5-5.5-1.5-8-.5zM12 6v13.5" />
    ),
  },
  {
    key: "film",
    label: "Watching",
    icon: <path d="M4 5h16v14H4zM8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4" />,
  },
  {
    key: "game",
    label: "Playing",
    icon: (
      <path d="M7 8h10a4 4 0 0 1 4 4v1.5a2.5 2.5 0 0 1-4.4 1.6L15 13H9l-1.6 2.1A2.5 2.5 0 0 1 3 13.5V12a4 4 0 0 1 4-4zM8 10.5v3M6.5 12h3M16 11.5h.01M18 13h.01" />
    ),
  },
];

/** The "At the moment" shelf. A slot with no title is not rendered. */
export function Shelf({ shelf }: { shelf: ShelfData }) {
  const filled = SLOTS.filter((slot) => Boolean(shelf[slot.key]));
  if (filled.length === 0) return null;
  return (
    <section className="shelf" aria-labelledby="shelf-heading">
      <h2 id="shelf-heading">At the moment</h2>
      <ul className="shelf-list">
        {filled.map((slot) => (
          <li key={slot.key} className="shelf-item">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              focusable="false"
            >
              {slot.icon}
            </svg>
            <span className="shelf-label">{slot.label}</span>
            <em className="shelf-title">{shelf[slot.key]}</em>
          </li>
        ))}
      </ul>
    </section>
  );
}
