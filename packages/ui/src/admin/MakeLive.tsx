"use client";

import { usePathname, useRouter } from "next/navigation";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { invariant } from "../lib/invariant";
import { useWaiting } from "./liveCount";
import { openPreview } from "./Preview";
import { Button, Drawer, Empty, PageHead, Row, Rows, Sheet, SheetHead, Tag } from "./parts";
import { leavesPage, postSave, type SaveRequest } from "./useSave";

export type Happened = "new" | "edited" | "removed" | "switched" | "private";
export type ReviewChange = {
  key: string;
  title: string;
  area: string;
  happened: Happened;
  detail?: string;
  urgent: boolean;
};
export type Issue = { title: string; sentence: string; href: string | null };
export type Review = {
  token: string;
  everReleased: boolean;
  searchBehind: boolean;
  changes: ReviewChange[];
  unreadable: Issue[];
  blockers: Issue[];
};
export type Rebuild = "not_connected" | "requested" | "failed";
export type Search = "done" | "behind";
export type Shipped = { count: number; rebuild: Rebuild; search: Search };
export type Past = {
  id: string;
  when: string;
  state: "live" | "earlier" | "waiting" | "refused";
  changes: { title: string; happened: "new" | "edited" | "removed" }[];
};
export type Mark = "private" | "withdrawn" | "gone" | "off";
export type BackLine = {
  key: string;
  title: string;
  area: string;
  effect: "returns" | "leaves" | "changes";
  detail?: string;
  mark: Mark | null;
};
export type BackPlan = {
  id: string;
  when: string;
  token: string;
  lines: BackLine[];
  blockers: Issue[];
};

type Sent = Shipped & { previous: string | null };

const HAPPENED: Record<Happened, string> = {
  new: "New in",
  edited: "Edited in",
  removed: "Removed in",
  switched: "Turned on or off in",
  private: "Went private in",
};
const PAST_WORDS = { new: "new", edited: "edited", removed: "removed" } as const;
const MARKS: Record<Mark, string> = {
  private: "You made this private since.",
  withdrawn: "You withdrew this since.",
  gone: "You removed this since.",
  off: "This is off in your settings now.",
};
const EFFECTS: readonly (readonly [BackLine["effect"], string])[] = [
  ["returns", "Comes back to your public site"],
  ["leaves", "Leaves your public site"],
  ["changes", "Changes back"],
];
const REBUILT: Record<Rebuild, string> = {
  not_connected: "Your public site is not connected yet, so it was not rebuilt.",
  requested: "Your public site is being rebuilt. It shows the changes in a few minutes.",
  failed: "The rebuild did not start, so your public site still shows the old pages.",
};
const STALE =
  "Something changed after this list was drawn, so nothing went live. Here is the list as it is now.";
const STALE_BACK =
  "Something changed after this list was drawn, so nothing went back. Here is the list as it is now.";
const NAMED_IN_HISTORY = 6;

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

export function LiveCount({ count }: { count: number | null }) {
  invariant(
    count === null || (Number.isInteger(count) && count >= 0),
    "the number waiting must be a count",
  );
  if (count === 0) return "Make it live";
  if (count === null) {
    return (
      <>
        Make it live <span className="adm-uncounted">not counted</span>
      </>
    );
  }
  return (
    <>
      Make it live <b>{count}</b>
      <span className="adm-hidden"> changes waiting</span>
    </>
  );
}

const asWords = (iso: string, timeZone?: string) =>
  new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short", timeZone }).format(
    new Date(iso),
  );

export function When({ iso }: { iso: string }) {
  const [words, setWords] = useState(() => `${asWords(iso, "UTC")} UTC`);
  useEffect(() => setWords(asWords(iso)), [iso]);
  return <time dateTime={iso}>{words}</time>;
}

function Issues({
  lead,
  issues,
  refusal = false,
}: {
  lead: string;
  issues: readonly Issue[];
  refusal?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal && issues.length > 0) box.current?.scrollIntoView({ block: "nearest" });
  }, [refusal, issues]);
  if (issues.length === 0) return null;
  return (
    <div ref={box} className="adm-issues" role={refusal ? "alert" : undefined}>
      <p>{lead}</p>
      <ul>
        {issues.map((issue) => (
          <li key={`${issue.title} ${issue.sentence}`}>
            {issue.href === null ? (
              <strong>{issue.title}</strong>
            ) : (
              <a href={issue.href}>{issue.title}</a>
            )}
            <span>
              {issue.sentence}
              {issue.href === null ? " No screen edits this yet." : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function lead(picked: number): string {
  if (picked === 0) return "Nothing is picked. Pick at least one change.";
  const goes = picked === 1 ? "This change goes" : `These ${picked} changes go`;
  return `${goes} to your public site. Drafts stay private.`;
}

export function ReviewView({
  review,
  left,
  refused,
  notice,
  sending,
  onToggle,
  onShip,
  onClose,
}: {
  review: Review;
  left: ReadonlySet<string>;
  refused: readonly Issue[];
  notice?: string;
  sending: boolean;
  onToggle: (key: string) => void;
  onShip: () => void;
  onClose?: () => void;
}) {
  const { changes } = review;
  invariant(new Set(changes.map((change) => change.key)).size === changes.length, "listed twice");
  const picked = changes.filter((change) => !left.has(change.key)).length;
  const nothing = review.everReleased
    ? "Nothing is waiting. Your public site matches what you have here."
    : "Nothing is on your public site yet, and nothing is ready to go there.";
  return (
    <>
      <p className="adm-notice" role="status">
        {notice}
      </p>
      {changes.length > 0 ? <p className="adm-mut">{lead(picked)}</p> : null}
      {changes.length === 0 && review.blockers.length === 0 ? <Empty>{nothing}</Empty> : null}
      {review.everReleased || changes.length === 0 ? null : (
        <p className="adm-mut">
          This is the first time, so what you pick here becomes your public site.
        </p>
      )}
      {refused.length > 0 ? (
        <Issues
          refusal
          lead="Nothing went live. Fix these first, or leave them out:"
          issues={refused}
        />
      ) : (
        <Issues
          lead="These stop your changes from going live. Fix them, or leave the item out:"
          issues={review.blockers}
        />
      )}
      {changes.length === 0 ? null : (
        <Rows boxed>
          {changes.map((change) => {
            const id = `adm-pick-${change.key}`;
            return (
              <Row
                key={change.key}
                title={
                  <>
                    <label htmlFor={id}>{change.title}</label>
                    {change.urgent ? (
                      <>
                        {" "}
                        <Tag state="edited">Urgent</Tag>
                      </>
                    ) : null}
                  </>
                }
                note={
                  <>
                    {HAPPENED[change.happened]} {change.area}
                    {change.detail ? (
                      <>
                        <br />
                        {change.detail}
                      </>
                    ) : null}
                  </>
                }
              >
                <input
                  type="checkbox"
                  className="adm-pick"
                  id={id}
                  checked={!left.has(change.key)}
                  disabled={sending}
                  onChange={() => onToggle(change.key)}
                />
              </Row>
            );
          })}
        </Rows>
      )}
      <Issues
        lead="These cannot be read, so your public site keeps what it has for them:"
        issues={review.unreadable}
      />
      <div className="adm-doing">
        {changes.length === 0 ? null : (
          <Button kind="primary" disabled={sending || picked === 0} onClick={onShip}>
            {sending ? "Making it live" : "Make it live"}
          </Button>
        )}
        {changes.length === 0 ? null : <Button onClick={openPreview}>Preview first</Button>}
        {onClose ? (
          <Button kind="ghost" onClick={onClose}>
            {changes.length === 0 ? "Close" : "Not yet"}
          </Button>
        ) : null}
        {onClose ? (
          <a className="adm-btn" data-kind="ghost" href="/live#earlier">
            Earlier versions
          </a>
        ) : null}
      </div>
    </>
  );
}

export function DoneView({
  shipped,
  previous,
  retrying,
  onRetry,
  rebuilding,
  onRebuild,
  onClose,
}: {
  shipped: Shipped;
  previous: string | null;
  retrying: boolean;
  onRetry: () => void;
  rebuilding?: boolean;
  onRebuild?: () => void;
  onClose?: () => void;
}) {
  const one = shipped.count === 1;
  const steps = [
    ["Checking links and pages", true],
    ["Backing up the live version", true],
    ["Moving your changes to live", true],
    ["Rebuilding the site", shipped.rebuild === "requested"],
  ] as const;
  return (
    <div className="adm-stack" role="status">
      <ul className="adm-steps">
        {steps.map(([step, done]) => (
          <li key={step} data-done={done || undefined}>
            {step}
            <span className="adm-hidden">{done ? ", done" : ", not done"}</span>
          </li>
        ))}
      </ul>
      <p className="adm-mut">
        {counted(shipped.count, "change")} {one ? "is" : "are"} live now.
      </p>
      <p className="adm-mut">{REBUILT[shipped.rebuild]}</p>
      {shipped.rebuild === "failed" && onRebuild ? (
        <p>
          <Button aria-disabled={rebuilding} onClick={onRebuild}>
            {rebuilding ? "Trying" : "Try the rebuild again"}
          </Button>
        </p>
      ) : null}
      {shipped.search === "behind" ? (
        <div className="adm-issues">
          <p>Search is still catching up, so it may miss the newest words.</p>
          <Button disabled={retrying} onClick={onRetry}>
            {retrying ? "Trying" : "Try search again"}
          </Button>
        </div>
      ) : null}
      <div className="adm-doing">
        {onClose ? (
          <Button kind="primary" onClick={onClose}>
            Done
          </Button>
        ) : null}
        {previous === null ? null : (
          <a className="adm-btn" href={`/live?back=${previous}`}>
            Put the old version back
          </a>
        )}
      </div>
    </div>
  );
}

export function BackView({
  plan,
  confirmed,
  notice,
  sending,
  onConfirm,
  onBack,
}: {
  plan: BackPlan;
  confirmed: boolean;
  notice?: string;
  sending: boolean;
  onConfirm: (yes: boolean) => void;
  onBack: () => void;
}) {
  const again = plan.lines.filter((line) => line.effect === "returns" && line.mark !== null).length;
  const open = plan.blockers.length === 0 && plan.lines.length > 0;
  return (
    <>
      <p className="adm-notice" role="status">
        {notice}
      </p>
      <p className="adm-mut">
        Your public site goes back to how it was on <When iso={plan.when} />. What you have here is
        not changed.
      </p>
      {plan.lines.length === 0 ? <p>Your public site is already like that version.</p> : null}
      {again === 0 ? null : (
        <p className="adm-warning">
          {counted(again, "thing")} you took down or made private will be public again.
        </p>
      )}
      <Issues lead="This version cannot be put back:" issues={plan.blockers} />
      {EFFECTS.map(([effect, heading]) => {
        const lines = plan.lines.filter((line) => line.effect === effect);
        if (lines.length === 0) return null;
        return (
          <Sheet key={effect}>
            <SheetHead title={heading} />
            <Rows>
              {lines.map((line) => (
                <Row
                  key={line.key}
                  title={line.title}
                  note={
                    <>
                      {line.area}
                      {line.detail ? (
                        <>
                          <br />
                          {line.detail}
                        </>
                      ) : null}
                    </>
                  }
                >
                  {line.mark === null ? null : <Tag state="edited">{MARKS[line.mark]}</Tag>}
                </Row>
              ))}
            </Rows>
          </Sheet>
        );
      })}
      {open ? (
        <>
          <label className="adm-confirm">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={sending}
              onChange={(event) => onConfirm(event.target.checked)}
            />
            <span>Yes, change my public site back to this version.</span>
          </label>
          <div className="adm-doing">
            <Button kind="primary" disabled={!confirmed || sending} onClick={onBack}>
              {sending ? "Going back" : "Go back to this version"}
            </Button>
            <a className="adm-btn" data-kind="ghost" href="/live">
              Not now
            </a>
          </div>
        </>
      ) : (
        <p>
          <a className="adm-btn" href="/live">
            Back to your changes
          </a>
        </p>
      )}
    </>
  );
}

export function HistoryView({ releases }: { releases: readonly Past[] }) {
  if (releases.length === 0) {
    return <Empty>No versions yet. Each time you make changes live, it is listed here.</Empty>;
  }
  return (
    <Rows>
      {releases.map((past) => {
        const more = past.changes.length - NAMED_IN_HISTORY;
        const named = past.changes
          .slice(0, NAMED_IN_HISTORY)
          .map((change) => `${change.title} (${PAST_WORDS[change.happened]})`)
          .join(", ");
        return (
          <Row
            key={past.id}
            title={<When iso={past.when} />}
            note={
              <>
                {counted(past.changes.length, "change")}
                <br />
                {named}
                {more > 0 ? ` and ${more} more` : ""}
              </>
            }
          >
            {past.state === "live" ? <Tag state="live">Live now</Tag> : null}
            {past.state === "waiting" ? <Tag state="not-live">Waiting</Tag> : null}
            {past.state === "refused" ? <Tag state="off">Did not go live</Tag> : null}
            {past.state === "earlier" ? (
              <a className="adm-btn" href={`/live?back=${past.id}`}>
                Go back to this version
              </a>
            ) : null}
          </Row>
        );
      })}
    </Rows>
  );
}

type Outcome<V> =
  | { kind: "saved"; value: V }
  | { kind: "stale" }
  | { kind: "refused"; issues: Issue[] }
  | { kind: "failed"; message: string };

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/**
 * Sends one request at a time. A press that repeats an unanswered request reuses its id, so
 * the server answers it once.
 */
function useSender<V>(url: string) {
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const unanswered = useRef<SaveRequest<unknown> | null>(null);
  const send = useCallback(
    async (value: unknown): Promise<Outcome<V> | null> => {
      if (busy.current) return null;
      busy.current = true;
      setSending(true);
      const earlier = unanswered.current;
      const request =
        earlier && JSON.stringify(earlier.value) === JSON.stringify(value)
          ? earlier
          : { save: newId(), version: null, value };
      unanswered.current = request;
      const reply = await postSave<unknown, V>(url)(request);
      busy.current = false;
      setSending(false);
      if (reply.kind === "lost") {
        const message = reply.retry
          ? "Could not reach the dashboard. Check that it is running, then press again. Nothing goes live twice."
          : "The answer could not be read. Reload the page to see what is live.";
        return { kind: "failed", message };
      }
      unanswered.current = null;
      const { answer } = reply;
      if (answer.status === "saved") return { kind: "saved", value: answer.value };
      if (answer.status === "conflict") return { kind: "stale" };
      if (answer.status === "invalid") {
        const issues = answer.problems.map((problem) => {
          const { title, href } = problem as typeof problem & Partial<Issue>;
          return { title: title ?? "Not sent", sentence: problem.reason, href: href ?? null };
        });
        return { kind: "refused", issues };
      }
      const reference = answer.status === "unexpected" ? ` Reference: ${answer.id}` : "";
      const message = `Something went wrong. Check the earlier versions to see what is live.${reference}`;
      return { kind: "failed", message };
    },
    [url],
  );
  return { send, sending };
}

function Finished({ shipped, onClose }: { shipped: Sent; onClose?: () => void }) {
  const search = useSender<{ search: Search }>("/live/search");
  const [state, setState] = useState(shipped.search);
  const rebuilder = useSender<{ rebuild: Rebuild }>("/live/rebuild");
  const [rebuild, setRebuild] = useState(shipped.rebuild);
  return (
    <DoneView
      shipped={{ ...shipped, search: state, rebuild }}
      rebuilding={rebuilder.sending}
      onRebuild={async () => {
        const outcome = await rebuilder.send({});
        if (outcome?.kind === "saved") setRebuild(outcome.value.rebuild);
      }}
      previous={shipped.previous}
      retrying={search.sending}
      onClose={onClose}
      onRetry={async () => {
        const outcome = await search.send({});
        if (outcome?.kind === "saved") setState(outcome.value.search);
      }}
    />
  );
}

async function fetchReview(): Promise<Review | null> {
  try {
    const response = await fetch("/live/review", { cache: "no-store" });
    const body = (await response.json()) as { status: string; review?: Review };
    return body.status === "ok" && body.review ? body.review : null;
  } catch {
    return null;
  }
}

const UNREAD = "Your changes could not be read. Check that the database is running, then reload.";

function CatchUp() {
  const search = useSender<{ search: Search }>("/live/search");
  const [behind, setBehind] = useState(true);
  if (!behind) return <p role="status">Search has caught up.</p>;
  return (
    <p role="status">
      Search is still catching up with what is live.{" "}
      <Button
        disabled={search.sending}
        onClick={async () => {
          const outcome = await search.send({});
          if (outcome?.kind === "saved") setBehind(outcome.value.search === "behind");
        }}
      >
        {search.sending ? "Trying" : "Try search again"}
      </Button>
    </p>
  );
}

function ReviewFlow({
  initial,
  onClose,
  onShipped,
}: {
  initial?: Review | null;
  onClose?: () => void;
  onShipped?: (rebuild: Rebuild) => void;
}) {
  const router = useRouter();
  const release = useSender<Sent>("/live/release");
  const [review, setReview] = useState<Review | null | undefined>(initial);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [refused, setRefused] = useState<Issue[]>([]);
  const [notice, setNotice] = useState<string>();
  const [shipped, setShipped] = useState<Sent | null>(null);
  const done = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (initial === undefined) fetchReview().then(setReview);
  }, [initial]);
  useEffect(() => {
    if (shipped) done.current?.focus();
  }, [shipped]);

  if (shipped) {
    return (
      <div ref={done} className="adm-stack" tabIndex={-1}>
        <Finished shipped={shipped} onClose={onClose} />
      </div>
    );
  }
  if (review === undefined) return <p role="status">Reading your changes.</p>;
  if (review === null) return <p role="alert">{UNREAD}</p>;

  const toggle = (key: string) => {
    const next = new Set(left);
    if (!next.delete(key)) next.add(key);
    setLeft(next);
    setRefused([]);
  };
  const ship = async () => {
    setNotice(undefined);
    const keys = review.changes.map((change) => change.key).filter((key) => !left.has(key));
    const outcome = await release.send({ token: review.token, keys });
    if (outcome === null) return;
    if (outcome.kind === "saved") {
      setShipped(outcome.value);
      onShipped?.(outcome.value.rebuild);
      router.refresh();
    } else if (outcome.kind === "stale") {
      setReview(await fetchReview());
      setRefused([]);
      setNotice(STALE);
      router.refresh();
    } else if (outcome.kind === "refused") setRefused(outcome.issues);
    else setNotice(outcome.message);
  };

  return (
    <>
      {review.searchBehind ? <CatchUp /> : null}
      <ReviewView
        review={review}
        left={left}
        refused={refused}
        notice={notice}
        sending={release.sending}
        onToggle={toggle}
        onShip={ship}
        onClose={onClose}
      />
    </>
  );
}

function BackFlow({ plan }: { plan: BackPlan }) {
  const router = useRouter();
  const back = useSender<Sent>("/live/back");
  const [confirmed, setConfirmed] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [shipped, setShipped] = useState<Sent | null>(null);
  const [seen, setSeen] = useState(plan.token);
  if (seen !== plan.token) {
    setSeen(plan.token);
    setConfirmed(false);
  }
  if (shipped) {
    return (
      <div className="adm-stack">
        <Finished shipped={{ ...shipped, previous: null }} />
        <a className="adm-btn" href="/live">
          Back to your changes
        </a>
      </div>
    );
  }
  return (
    <BackView
      plan={plan}
      confirmed={confirmed}
      notice={notice}
      sending={back.sending}
      onConfirm={setConfirmed}
      onBack={async () => {
        setNotice(undefined);
        const outcome = await back.send({ id: plan.id, token: plan.token, confirmed });
        if (outcome === null) return;
        if (outcome.kind === "saved") setShipped(outcome.value);
        else if (outcome.kind === "stale") setNotice(STALE_BACK);
        else if (outcome.kind === "refused") setNotice(outcome.issues[0]?.sentence);
        else setNotice(outcome.message);
        router.refresh();
      }}
    />
  );
}

type Screen =
  | { view: "review"; review: Review | null; releases: Past[] | null }
  | { view: "back"; plan: BackPlan | null };

/**
 * The whole of /live: the same review as the drawer, or one earlier version to go back to.
 */
export function LiveScreen(screen: Screen) {
  let content: ReactNode;
  if (screen.view === "back") {
    content = (
      <>
        <PageHead title="Go back to an earlier version" />
        {screen.plan === null ? (
          <p role="alert">
            That version cannot be read or gone back to. <a href="/live">Back to your changes</a>
          </p>
        ) : (
          <BackFlow plan={screen.plan} />
        )}
      </>
    );
  } else {
    content = (
      <>
        <PageHead title="Make it live" />
        <ReviewFlow initial={screen.review} />
        <div id="earlier">
          <Sheet>
            <SheetHead title="Earlier versions" />
            {screen.releases === null ? (
              <p role="alert">{UNREAD}</p>
            ) : (
              <HistoryView releases={screen.releases} />
            )}
          </Sheet>
        </div>
      </>
    );
  }
  return <div className="adm-live-page">{content}</div>;
}

const ASK_REVIEW = "adm-ask-review";

/**
 * A page's own way to the top bar's drawer, so the drawer stays when the list that asked for
 * it is redrawn without its button.
 */
export function ReviewButton() {
  return (
    <a
      className="adm-btn"
      href="/live"
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        if (!leavesPage(event.nativeEvent)) return;
        event.preventDefault();
        event.currentTarget.dispatchEvent(new CustomEvent(ASK_REVIEW, { bubbles: true }));
      }}
    >
      Review
    </a>
  );
}

/**
 * The top bar button. It is a plain link to /live; with script it opens the same review in a
 * drawer over the page, and gives focus back to whichever button opened it.
 */
export function LiveButton({ count }: { count: number | null }) {
  const waiting = useWaiting(count);
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("Make it live");
  const link = useRef<HTMLAnchorElement>(null);
  const wasOpen = useRef(false);
  const asker = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const back = asker.current?.isConnected ? asker.current : link.current;
    if (wasOpen.current && !open) back?.focus();
    wasOpen.current = open;
  }, [open]);

  useEffect(() => {
    const show = (event: Event) => {
      asker.current = event.target as HTMLElement;
      setTitle("Make it live");
      setOpen(true);
    };
    document.addEventListener(ASK_REVIEW, show);
    return () => document.removeEventListener(ASK_REVIEW, show);
  }, []);

  const close = () => setOpen(false);
  return (
    <>
      <a
        ref={link}
        className="adm-btn"
        data-kind="primary"
        href="/live"
        onClick={(event: MouseEvent<HTMLAnchorElement>) => {
          if (pathname === "/live" || !leavesPage(event.nativeEvent)) return;
          event.preventDefault();
          asker.current = null;
          setTitle("Make it live");
          setOpen(true);
        }}
      >
        <LiveCount count={waiting} />
      </a>
      <Drawer open={open} title={title} onClose={close}>
        {open ? (
          <ReviewFlow
            onClose={close}
            onShipped={(rebuild) =>
              setTitle(rebuild === "requested" ? "Your site is updated" : "Your changes are live")
            }
          />
        ) : null}
      </Drawer>
    </>
  );
}
