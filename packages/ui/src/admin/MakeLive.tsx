"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { invariant } from "../lib/invariant";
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
      <span className="adm-sr"> changes waiting</span>
    </>
  );
}

const asWords = (iso: string, timeZone?: string) =>
  new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short", timeZone }).format(
    new Date(iso),
  );

function When({ iso }: { iso: string }) {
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
      {changes.length === 0 && review.blockers.length > 0 ? null : (
        <p className="adm-lead">{changes.length === 0 ? nothing : lead(picked)}</p>
      )}
      {review.everReleased || changes.length === 0 ? null : (
        <p className="adm-lead">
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
        <ul className="adm-changes" aria-label="Changes waiting">
          {changes.map((change) => (
            <li key={change.key} data-urgent={change.urgent || undefined}>
              <label>
                <input
                  type="checkbox"
                  checked={!left.has(change.key)}
                  disabled={sending}
                  onChange={() => onToggle(change.key)}
                />
                <span>
                  <span className="adm-what">
                    {change.title}
                    {change.urgent ? <em className="adm-tag adm-waiting">Urgent</em> : null}
                  </span>
                  <span className="adm-how">
                    {HAPPENED[change.happened]} {change.area}
                  </span>
                  {change.detail ? <span className="adm-how">{change.detail}</span> : null}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <Issues
        lead="These cannot be read, so your public site keeps what it has for them:"
        issues={review.unreadable}
      />
      <div className="adm-doing">
        {changes.length === 0 ? null : (
          <button
            type="button"
            className="adm-btn adm-primary"
            disabled={sending || picked === 0}
            onClick={onShip}
          >
            {sending ? "Making it live" : "Make it live"}
          </button>
        )}
        {onClose ? (
          <button type="button" className="adm-btn adm-quiet" onClick={onClose}>
            {changes.length === 0 ? "Close" : "Not yet"}
          </button>
        ) : null}
        <a className="adm-btn adm-quiet" href="/live#earlier">
          Earlier versions
        </a>
      </div>
    </>
  );
}

export function DoneView({
  shipped,
  previous,
  retrying,
  onRetry,
  onClose,
}: {
  shipped: Shipped;
  previous: string | null;
  retrying: boolean;
  onRetry: () => void;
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
            <span className="adm-sr">{done ? ", done" : ", not done"}</span>
          </li>
        ))}
      </ul>
      <p className="adm-lead">
        {counted(shipped.count, "change")} {one ? "is" : "are"} live now.
      </p>
      <p className="adm-lead">{REBUILT[shipped.rebuild]}</p>
      {shipped.search === "behind" ? (
        <div className="adm-issues">
          <p>Search is still catching up, so it may miss the newest words.</p>
          <button type="button" className="adm-btn" disabled={retrying} onClick={onRetry}>
            {retrying ? "Trying" : "Try search again"}
          </button>
        </div>
      ) : null}
      <div className="adm-doing">
        {onClose ? (
          <button type="button" className="adm-btn adm-primary" onClick={onClose}>
            Done
          </button>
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
      <p className="adm-lead">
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
          <section key={effect}>
            <h2>{heading}</h2>
            <ul className="adm-changes">
              {lines.map((line) => (
                <li key={line.key}>
                  <span>
                    <span className="adm-what">{line.title}</span>
                    <span className="adm-how">{line.area}</span>
                    {line.detail ? <span className="adm-how">{line.detail}</span> : null}
                  </span>
                  {line.mark === null ? null : (
                    <span className="adm-tag adm-waiting">{MARKS[line.mark]}</span>
                  )}
                </li>
              ))}
            </ul>
          </section>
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
            <button
              type="button"
              className="adm-btn adm-primary"
              disabled={!confirmed || sending}
              onClick={onBack}
            >
              {sending ? "Going back" : "Go back to this version"}
            </button>
            <a className="adm-btn adm-quiet" href="/live">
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
    return <p>No versions yet. Each time you make changes live, it is listed here.</p>;
  }
  return (
    <ol className="adm-changes">
      {releases.map((past) => {
        const more = past.changes.length - NAMED_IN_HISTORY;
        const named = past.changes
          .slice(0, NAMED_IN_HISTORY)
          .map((change) => `${change.title} (${PAST_WORDS[change.happened]})`)
          .join(", ");
        return (
          <li key={past.id}>
            <span>
              <span className="adm-what">
                <When iso={past.when} />
              </span>
              <span className="adm-how">{counted(past.changes.length, "change")}</span>
              <span className="adm-how">
                {named}
                {more > 0 ? ` and ${more} more` : ""}
              </span>
            </span>
            {past.state === "live" ? <span className="adm-tag adm-on">Live now</span> : null}
            {past.state === "waiting" ? <span className="adm-tag adm-waiting">Waiting</span> : null}
            {past.state === "refused" ? <span className="adm-tag">Did not go live</span> : null}
            {past.state === "earlier" ? (
              <a className="adm-btn" href={`/live?back=${past.id}`}>
                Go back to this version
              </a>
            ) : null}
          </li>
        );
      })}
    </ol>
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
  return (
    <DoneView
      shipped={{ ...shipped, search: state }}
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
      <button
        type="button"
        className="adm-btn"
        disabled={search.sending}
        onClick={async () => {
          const outcome = await search.send({});
          if (outcome?.kind === "saved") setBehind(outcome.value.search === "behind");
        }}
      >
        {search.sending ? "Trying" : "Try search again"}
      </button>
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
      <>
        <Finished shipped={{ ...shipped, previous: null }} />
        <a className="adm-btn" href="/live">
          Back to your changes
        </a>
      </>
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
        <h1>Go back to an earlier version</h1>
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
        <h1>Make it live</h1>
        <ReviewFlow initial={screen.review} />
        <h2 id="earlier">Earlier versions</h2>
        {screen.releases === null ? (
          <p role="alert">{UNREAD}</p>
        ) : (
          <HistoryView releases={screen.releases} />
        )}
      </>
    );
  }
  return <div className="adm-live-page">{content}</div>;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex="0"]';

function keepInside(event: KeyboardEvent<HTMLDialogElement>): void {
  if (event.key !== "Tab") return;
  const inside = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
  const first = inside[0];
  const last = inside.at(-1);
  if (!first || !last) return;
  const at = inside.indexOf(document.activeElement as HTMLElement);
  event.preventDefault();
  const step = event.shiftKey ? -1 : 1;
  const next = at === -1 ? (event.shiftKey ? last : first) : inside.at((at + step) % inside.length);
  next?.focus();
}

/**
 * The top bar button. It is a plain link to /live; with script it opens the same review in a
 * drawer over the page, and gives focus back to itself when the drawer closes.
 */
export function LiveButton({ count }: { count: number | null }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("Make it live");
  const link = useRef<HTMLAnchorElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!open) return;
    dialog.current?.showModal();
    heading.current?.focus();
  }, [open]);

  const close = () => dialog.current?.close();
  return (
    <>
      <a
        ref={link}
        className="adm-live"
        href="/live"
        onClick={(event: MouseEvent<HTMLAnchorElement>) => {
          if (pathname === "/live" || !leavesPage(event.nativeEvent)) return;
          event.preventDefault();
          setTitle("Make it live");
          setOpen(true);
        }}
      >
        <LiveCount count={count} />
      </a>
      {open ? (
        <dialog
          ref={dialog}
          className="adm-drawer"
          aria-labelledby="adm-drawer-title"
          onKeyDown={keepInside}
          onClose={() => {
            setOpen(false);
            link.current?.focus();
          }}
        >
          <h2 id="adm-drawer-title" ref={heading} tabIndex={-1}>
            {title}
          </h2>
          <ReviewFlow
            onClose={close}
            onShipped={(rebuild) =>
              setTitle(rebuild === "requested" ? "Your site is updated" : "Your changes are live")
            }
          />
        </dialog>
      ) : null}
    </>
  );
}
