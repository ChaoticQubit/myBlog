"use client";

import { useRef, useState } from "react";
import { invariant } from "../lib/invariant";
import { Button, Empty, PageHead, Segmented, Sheet, Tag, type TagState } from "./parts";
import { type ShelfItem, TAGS } from "./ShelfScreen";

export type WritingStats = {
  readonly daily?: readonly number[];
  readonly views?: number;
  readonly finished?: number;
};

export type WritingRow = {
  readonly id: string;
  readonly href: string;
  readonly title: string;
  readonly date: string | null;
  readonly tags: readonly string[];
  readonly ready: boolean;
  readonly state: ShelfItem["state"];
  readonly stats?: WritingStats;
};

export type WritingFilter = "all" | "ready" | "drafts";
export type PressState = { readonly working: boolean; readonly refused: string | null };
export type NewEssay = () => Promise<string | null>;

const FILTERS = [
  { value: "all", label: "All" },
  { value: "ready", label: "Ready" },
  { value: "drafts", label: "Drafts" },
] as const;

const NOTHING: Readonly<Record<WritingFilter, string>> = {
  all: "Nothing written yet. Press New essay to start the first one.",
  ready: "No essay is marked ready yet.",
  drafts: "No drafts. Every essay is marked ready.",
};

const NO_ANSWER = "No answer came back. Reload to see whether the essay was made.";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

export function shownIn(rows: readonly WritingRow[], filter: WritingFilter): WritingRow[] {
  return rows.filter((row) => filter === "all" || (filter === "drafts") !== row.ready);
}

export function emptyWords(written: number, filter: WritingFilter): string {
  return NOTHING[written === 0 ? "all" : filter];
}

const many = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function countsLine(rows: readonly WritingRow[]): string {
  return `${many(shownIn(rows, "ready").length, "essay")} and ${many(shownIn(rows, "drafts").length, "draft")}`;
}

/**
 * A draft that visitors cannot see is only a draft. Any other state is said beside it,
 * so the word Draft never hides what the live site is showing.
 */
export function statusTags({ ready, state }: WritingRow): { tone: TagState; words: string }[] {
  if (ready) return [TAGS[state]];
  const draft = { tone: "off", words: "Draft" } as const;
  return state === "new" || state === "hidden" ? [draft] : [draft, TAGS[state]];
}

const isCount = (value: number) => Number.isInteger(value) && value >= 0;

function numbersOf({ stats = {} }: WritingRow) {
  const { daily, views, finished } = stats;
  invariant(daily === undefined || daily.every(isCount), "daily views are whole numbers");
  invariant(views === undefined || isCount(views), "views is a whole number");
  invariant(
    finished === undefined || (finished >= 0 && finished <= 100),
    "finished is a percentage",
  );
  return {
    daily: daily && daily.length > 1 ? daily : undefined,
    views,
    finished: views === 0 ? undefined : finished,
  };
}

export function columnsFor(rows: readonly WritingRow[]) {
  const numbers = rows.map(numbersOf);
  return {
    daily: numbers.some((each) => each.daily !== undefined),
    views: numbers.some((each) => each.views !== undefined),
    finished: numbers.some((each) => each.finished !== undefined),
  };
}

/**
 * One press at a time. `create` answers null when the essay exists and the page is about to
 * leave, so the button stays busy, or a sentence that says why it was refused.
 */
export function newEssayPress(create: NewEssay, show: (state: PressState) => void) {
  let busy = false;
  return async () => {
    if (busy) return;
    busy = true;
    show({ working: true, refused: null });
    let refused: string | null;
    try {
      refused = await create();
    } catch {
      refused = NO_ANSWER;
    }
    if (refused === null) return;
    busy = false;
    show({ working: false, refused });
  };
}

function dateWords(date: string | null): string {
  if (!date) return "No date yet";
  const at = new Date(`${date}T00:00:00Z`);
  const real = DAY.test(date) && !Number.isNaN(at.getTime());
  return real ? DATE.format(at) : date;
}

function Spark({ daily }: { daily: readonly number[] }) {
  const top = Math.max(...daily, 1);
  const points = daily.map(
    (value, at) =>
      `${((at / (daily.length - 1)) * 88 + 2).toFixed(1)},${(25 - (value / top) * 22).toFixed(1)}`,
  );
  return (
    <svg className="adm-writing-spark" width="92" height="28" aria-hidden="true">
      <polyline points={points.join(" ")} />
    </svg>
  );
}

function Cover({ href }: { href: string }) {
  return (
    <span aria-hidden="true">
      <a className="adm-writing-cover" href={href} tabIndex={-1}>
        <span />
      </a>
    </span>
  );
}

function EssayRow({ row, columns }: { row: WritingRow; columns: ReturnType<typeof columnsFor> }) {
  const { daily, views, finished } = numbersOf(row);
  const under = [dateWords(row.date), row.tags.join(", ")].filter(Boolean).join(" · ");
  return (
    <tr>
      <td>
        <a className="adm-writing-open" href={row.href}>
          {row.title.trim() || "Untitled"}
        </a>
        <span className="adm-sm adm-mut">{under}</span>
      </td>
      <td>
        <span className="adm-writing-tags">
          {statusTags(row).map(({ tone, words }) => (
            <Tag key={words} state={tone}>
              {words}
            </Tag>
          ))}
        </span>
        <Cover href={row.href} />
      </td>
      {columns.daily ? (
        <td className="adm-writing-number adm-writing-daily">
          {daily ? <Spark daily={daily} /> : null}
          <Cover href={row.href} />
        </td>
      ) : null}
      {columns.views ? (
        <td className="adm-writing-number adm-writing-views">
          {views?.toLocaleString("en-US")}
          <Cover href={row.href} />
        </td>
      ) : null}
      {columns.finished ? (
        <td className="adm-writing-number">
          {finished === undefined ? null : (
            <span className="adm-writing-read">
              <svg width="74" height="6" aria-hidden="true">
                <rect width="100%" height="6" rx="3" />
                <rect width={`${finished}%`} height="6" rx="3" />
              </svg>
              {Math.round(finished)}%
            </span>
          )}
          <Cover href={row.href} />
        </td>
      ) : null}
    </tr>
  );
}

function EssayTable({ rows }: { rows: readonly WritingRow[] }) {
  const columns = columnsFor(rows);
  return (
    <table className="adm-writing">
      <thead>
        <tr>
          <th scope="col">Essay</th>
          <th scope="col">Status</th>
          {columns.daily ? (
            <th scope="col" className="adm-writing-number adm-writing-daily">
              Last 30 days
            </th>
          ) : null}
          {columns.views ? (
            <th scope="col" className="adm-writing-number adm-writing-views">
              Views
            </th>
          ) : null}
          {columns.finished ? (
            <th scope="col" className="adm-writing-number">
              Finished reading
            </th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <EssayRow key={row.id} row={row} columns={columns} />
        ))}
      </tbody>
    </table>
  );
}

export function WritingScreen({
  articles,
  onNew,
}: {
  articles: readonly WritingRow[];
  onNew: NewEssay;
}) {
  const [filter, setFilter] = useState<WritingFilter>("all");
  const [press, setPress] = useState<PressState>({ working: false, refused: null });
  const create = useRef(onNew);
  create.current = onNew;
  const [start] = useState(() => newEssayPress(() => create.current(), setPress));
  const shown = shownIn(articles, filter);
  return (
    <>
      <PageHead title="Writing" note={countsLine(articles)}>
        <Button
          kind="primary"
          icon="plus"
          className="adm-writing-new"
          aria-disabled={press.working}
          onClick={start}
        >
          {press.working ? "Creating..." : "New essay"}
        </Button>
      </PageHead>
      {press.refused === null ? null : (
        <p className="adm-writing-refused" role="alert">
          {press.refused}
        </p>
      )}
      {articles.length === 0 ? null : (
        <div className="adm-writing-filter">
          <Segmented label="Show" options={FILTERS} value={filter} onChange={setFilter} />
        </div>
      )}
      <Sheet className="adm-writing-sheet">
        {shown.length === 0 ? (
          <Empty>{emptyWords(articles.length, filter)}</Empty>
        ) : (
          <EssayTable rows={shown} />
        )}
      </Sheet>
    </>
  );
}
