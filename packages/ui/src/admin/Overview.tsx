"use client";

import { useEffect, useState } from "react";
import { invariant } from "../lib/invariant";
import { type Issue, ReviewButton, type ReviewChange } from "./MakeLive";
import { PageHead, Row, Rows, Sheet, SheetHead, Tag, type TagState } from "./parts";

export type Went = { key: string; title: string; note: string; when: string };
export type Step = Issue;
/**
 * `waiting` holds only the rows drawn and `more` counts the rest. `went` is null where the list is not part of the page, and empty when nothing ever went live.
 */
export type OverviewData = {
  stats: "on" | "off";
  waiting: readonly ReviewChange[];
  more: number;
  went: readonly Went[] | null;
  attention: readonly Issue[];
  starts: readonly Step[];
};

const SCREENS: Readonly<Record<string, string>> = {
  "/writing": "Writing",
  "/unfinished": "Unfinished",
  "/projects": "Projects",
  "/shelf": "Shelf",
  "/resume": "Résumé",
  "/profile": "Profile",
  "/persona": "Persona",
  "/settings": "Settings",
  "/health": "Health",
  "/live#earlier": "Earlier versions",
};

function tagOf({ happened, urgent, detail = "" }: ReviewChange): [TagState, string?] {
  if (happened === "new" || happened === "edited") return [happened];
  if (happened === "removed") return ["edited", "Removed"];
  if (happened === "private") return ["edited", urgent ? "Urgent" : "Private"];
  if (detail.startsWith("Turned off:")) return ["edited", "Turned off"];
  return ["edited", detail.includes("Turned off:") ? "Switched" : "Turned on"];
}

const dayOf = (iso: string, timeZone?: string) => {
  const at = new Date(iso);
  const yearOf = new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone });
  const year = yearOf.format(at) === yearOf.format(new Date()) ? undefined : "numeric";
  const options = { month: "short", day: "numeric", year, timeZone } as const;
  return new Intl.DateTimeFormat("en-US", options).format(at);
};

function Day({ iso }: { iso: string }) {
  const [words, setWords] = useState(() => dayOf(iso, "UTC"));
  useEffect(() => setWords(dayOf(iso)), [iso]);
  return (
    <time className="adm-sm adm-mut" dateTime={iso}>
      {words}
    </time>
  );
}

function Waiting({
  changes,
  more,
  half,
}: {
  changes: readonly ReviewChange[];
  more: number;
  half: boolean;
}) {
  invariant(new Set(changes.map((change) => change.key)).size === changes.length, "listed twice");
  return (
    <Sheet className={half ? "adm-span-7" : undefined}>
      <SheetHead title="Waiting to go live">
        <ReviewButton />
      </SheetHead>
      <Rows>
        {changes.map((change) => {
          const [state, words] = tagOf(change);
          return (
            <Row key={change.key} title={change.title} note={change.area}>
              <Tag state={state}>{words}</Tag>
            </Row>
          );
        })}
        {more > 0 ? (
          <Row>
            <span className="adm-sm adm-mut">
              {more} more {more === 1 ? "change is" : "changes are"} waiting.
            </span>
          </Row>
        ) : null}
      </Rows>
    </Sheet>
  );
}

function WentLive({ went, half }: { went: readonly Went[]; half: boolean }) {
  return (
    <Sheet className={half ? "adm-span-5" : undefined}>
      <SheetHead title="Went live recently" />
      {went.length === 0 ? (
        <Rows>
          <Row>
            <span className="adm-mut">Nothing has gone live yet.</span>
          </Row>
        </Rows>
      ) : (
        <Rows>
          {went.map(({ key, title, note, when }) => (
            <Row key={key} title={title} note={note}>
              <Day iso={when} />
            </Row>
          ))}
        </Rows>
      )}
    </Sheet>
  );
}

function Steps({ title, steps }: { title: string; steps: readonly Step[] }) {
  if (steps.length === 0) return null;
  return (
    <Sheet>
      <SheetHead title={title} />
      <Rows>
        {steps.map(({ title: name, sentence, href }) => (
          <Row
            key={`${name} ${sentence}`}
            title={name}
            note={href === null ? `${sentence} No screen edits this yet.` : sentence}
          >
            {href === null ? null : (
              <a className="adm-btn" href={href}>
                Open {SCREENS[href] ?? name}
              </a>
            )}
          </Row>
        ))}
      </Rows>
    </Sheet>
  );
}

/**
 * The start page. Every section is its own sheet, so one with nothing to say leaves no gap.
 */
export function OverviewScreen({ overview }: { overview: OverviewData | null }) {
  if (overview === null) {
    return (
      <>
        <PageHead title="Overview" />
        <p role="alert">
          Your changes could not be read. Check that the database is running, then reload.
        </p>
      </>
    );
  }
  const { stats, waiting, more, went, attention, starts } = overview;
  const recent = starts.length === 0 ? went : null;
  const half = waiting.length > 0 && recent !== null;
  return (
    <>
      {stats === "off" ? (
        <PageHead title="Overview" note="Visitor stats are off, so there is nothing to chart.">
          <a className="adm-btn" data-kind="primary" href="/settings">
            Turn on stats
          </a>
        </PageHead>
      ) : (
        <PageHead title="Overview" />
      )}
      <Steps title="Start here" steps={starts} />
      {stats === "on" ? (
        <Sheet pad>
          <span className="adm-mut">
            Visitor numbers will show here once the public site counts visits.
          </span>
        </Sheet>
      ) : null}
      {waiting.length > 0 || recent !== null ? (
        <div className="adm-grid">
          {waiting.length > 0 ? <Waiting changes={waiting} more={more} half={half} /> : null}
          {recent === null ? null : <WentLive went={recent} half={half} />}
        </div>
      ) : null}
      <Steps title="Needs your attention" steps={attention} />
    </>
  );
}
