import { assertNotProduction } from "./guard";

assertNotProduction(process.env);

export type FixtureMediaRow = {
  id: number;
  kind: "book" | "film" | "game";
  title: string;
  creator: string | null;
  url: string | null;
  note: string | null;
  startedOn: string | null;
  finishedOn: string | null;
  position: number;
  private: boolean;
};

const base = { creator: null, url: null, note: null, startedOn: null, finishedOn: null } as const;

export const mediaRows: readonly FixtureMediaRow[] = [
  { ...base, id: 1, kind: "book", title: "Sample book", position: 1, private: false },
  { ...base, id: 2, kind: "film", title: "Sample film", position: 1, private: false },
  { ...base, id: 3, kind: "game", title: "Sample game", position: 1, private: false },
  {
    ...base,
    id: 4,
    kind: "book",
    title: "Sample finished book",
    creator: "Sample Author",
    url: "https://example.com/book",
    note: "A note shown as <b>text</b>.",
    startedOn: "2026-01-01",
    finishedOn: "2026-02-01",
    position: 2,
    private: false,
  },
  {
    ...base,
    id: 5,
    kind: "film",
    title: "Sample bad link film",
    url: "javascript:alert(1)",
    position: 3,
    private: false,
  },
  { ...base, id: 6, kind: "game", title: "Sample private game", position: 0, private: true },
];
