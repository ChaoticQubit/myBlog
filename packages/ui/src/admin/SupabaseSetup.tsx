"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Drawer } from "./parts";
import { postSave } from "./useSave";

export type HostedVerb = "check" | "setup" | "copy" | "switch" | "back";
export type StepState = "waiting" | "running" | "done" | "failed";
export type HostedView = {
  readonly use: "local" | "hosted";
  readonly setUp: boolean;
  readonly copy: {
    readonly equal: boolean;
    readonly tables: number;
    readonly rows: number;
    readonly ago: string;
  } | null;
  readonly job: {
    readonly verb: HostedVerb;
    readonly state: "running" | "done" | "failed";
    readonly words: string;
    readonly steps: readonly { readonly title: string; readonly state: StepState }[];
  } | null;
  readonly problem: string | null;
};

export const NO_HOSTED: HostedView = {
  use: "local",
  setUp: false,
  copy: null,
  job: null,
  problem: null,
};

const POLL_MS = 1000;
const STEP: Readonly<Record<StepState, string>> = {
  waiting: "Waiting",
  running: "Working",
  done: "Done",
  failed: "Failed",
};

const newId = () => crypto.getRandomValues(new Uint32Array(4)).join("-");

/** What the Supabase card says under its two facts, and whether that is a problem. */
export function hostedLine(saved: boolean, view: HostedView): { words: string; bad: boolean } {
  if (view.problem) return { words: view.problem, bad: true };
  const { job } = view;
  if (job?.state === "running") {
    const step = job.steps.find((each) => each.state === "running");
    return { words: `${step?.title ?? "Working"}...`, bad: false };
  }
  if (job?.state === "failed") return { words: job.words, bad: true };
  if (!saved) return { words: "", bad: false };
  if (job?.verb === "check") return { words: "The project answered.", bad: false };
  if (view.use === "hosted") return { words: "Your content is online.", bad: false };
  if (view.copy?.equal) return { words: "Copied. Switch when you are ready.", bad: false };
  const words = view.setUp
    ? "Set up. Your content is still on this computer."
    : "Saved. Your content is still on this computer.";
  return { words, bad: false };
}

function lead(view: HostedView): string {
  if (view.use === "hosted") return "The dashboard now edits the online database.";
  if (view.setUp) {
    return "Copy makes a backup, writes your content online and compares every table. Switch once they are equal. Nothing on this computer changes.";
  }
  return "Set up creates the tables in your project and gives the site its own read-only sign-in. Your content stays on this computer.";
}

function copied({ copy }: HostedView): string {
  if (!copy) return "";
  const size = `${copy.tables} tables, ${copy.rows} rows`;
  return copy.equal
    ? `Copied ${copy.ago}: ${size}, all equal.`
    : `Copied ${copy.ago}: ${size}, not equal.`;
}

/** Starts the helper's jobs and follows them until they end, open or not. */
export function useHosted(initial: HostedView) {
  const [view, setView] = useState(initial);
  const [refused, setRefused] = useState("");
  const [asking, setAsking] = useState(false);
  const sending = useRef(false);
  const running = view.job?.state === "running";

  const post = async (route: "supabase-run" | "supabase-status", value: object) => {
    const reply = await postSave<unknown, HostedView>(`/settings/save/${route}`)({
      save: newId(),
      version: null,
      value,
    });
    if (reply.kind === "answer" && reply.answer.status === "saved") return reply.answer.value;
    const first =
      reply.kind === "answer" && reply.answer.status === "invalid"
        ? reply.answer.problems[0]
        : undefined;
    setRefused(first?.reason ?? "Something went wrong. Reload and try again.");
    return null;
  };

  const run = async (verb: HostedVerb) => {
    if (sending.current || running) return;
    sending.current = true;
    setAsking(true);
    setRefused("");
    const next = await post("supabase-run", { verb });
    sending.current = false;
    setAsking(false);
    if (next) setView(next);
  };

  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(async () => {
      const next = await post("supabase-status", {});
      if (!next) return setView((held) => ({ ...held }));
      const { job } = next;
      if (job?.state === "done" && (job.verb === "switch" || job.verb === "back")) {
        window.location.reload();
      }
      setView(next);
    }, POLL_MS);
    return () => clearTimeout(timer);
  });

  return { view, setView, refused, busy: asking || running, run };
}

export function SupabaseDrawer({
  open,
  onClose,
  hosted,
}: {
  open: boolean;
  onClose: () => void;
  hosted: ReturnType<typeof useHosted>;
}) {
  const [leaving, setLeaving] = useState(false);
  const { view, refused, busy, run } = hosted;
  const { job } = view;
  const action = (label: string, verb: HostedVerb, primary: boolean) => (
    <Button kind={primary ? "primary" : undefined} aria-disabled={busy} onClick={() => run(verb)}>
      {label}
    </Button>
  );
  const close = () => {
    setLeaving(false);
    onClose();
  };
  const foot =
    view.use === "hosted" ? (
      leaving ? (
        <>
          {action("Yes, go back", "back", true)}
          <Button onClick={() => setLeaving(false)}>Stay online</Button>
        </>
      ) : (
        <>
          <Button kind="primary" onClick={() => setLeaving(true)}>
            Go back to this computer
          </Button>
          <Button onClick={close}>Close</Button>
          {action("Update the online tables", "setup", false)}
        </>
      )
    ) : (
      <>
        {view.setUp ? (
          <>
            {action("Copy content online", "copy", !view.copy?.equal)}
            {view.copy?.equal ? action("Switch to online", "switch", true) : null}
          </>
        ) : (
          action("Set up", "setup", true)
        )}
        <Button onClick={close}>Close</Button>
        {view.setUp ? action("Set up again", "setup", false) : null}
      </>
    );
  return (
    <Drawer open={open} title="Set up Supabase" onClose={close} foot={foot}>
      <p className="adm-mut">
        {leaving
          ? "Changes made online stay online, and this computer's copy is as it was when you switched. If anything is changed online, you cannot switch to it again yet."
          : lead(view)}
      </p>
      {view.copy ? <p className="adm-note">{copied(view)}</p> : null}
      {job && job.steps.length > 0 ? (
        <ol className="adm-jobs" aria-label="Steps">
          {job.steps.map((step) => (
            <li key={step.title} data-state={step.state}>
              <span>{step.title}</span>
              <span className="adm-sm adm-mut">{STEP[step.state]}</span>
            </li>
          ))}
        </ol>
      ) : null}
      <p className="adm-note" role="status" data-problem={job?.state === "failed" || undefined}>
        {job?.state === "failed" ? job.words : job?.state === "running" ? "Working..." : ""}
      </p>
      {refused ? (
        <p className="adm-note" data-problem role="alert">
          {refused}
        </p>
      ) : null}
    </Drawer>
  );
}
