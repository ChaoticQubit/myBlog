"use client";

import { useEffect, useRef, useState } from "react";
import { invariant } from "../lib/invariant";
import { Button, Drawer, Sheet, Tag, type TagState, TextField } from "./parts";
import { type HostedView, hostedLine, NO_HOSTED, SupabaseDrawer, useHosted } from "./SupabaseSetup";
import { pageSaves, type SaveKind } from "./saveStore";
import { postSave } from "./useSave";
import { VercelDrawer, type VercelView } from "./VercelSetup";

export type Service = "vercel" | "github" | "anthropic";
export type TestResult = "works" | "refused" | "unreachable" | "unexpected";
export type KeyState = {
  readonly saved: boolean;
  readonly test: { readonly result: TestResult; readonly ago: string } | null;
};
export type ConnectionsView = {
  readonly database: "up" | "down";
  readonly problem: string | null;
  readonly keys: Readonly<Record<Service, KeyState>> | null;
  readonly github: { readonly login: string | null; readonly lastSync: string | null };
  readonly supabase: SupabaseView;
  readonly vercel: VercelView;
};
export type SupabaseView = {
  readonly saved: boolean;
  readonly lastBackup: string | null;
  readonly hosted: HostedView;
};

type Card = { name: string; does: string; field: string; mark: string };
type Said = { words: string; bad: boolean };
type Change = "key-save" | "key-test" | "key-remove";
type Opened = Service | "supabase";

const SUPABASE: Card = {
  name: "Supabase",
  does: "Holds all your content",
  field: "Database address",
  mark: "M11.9 1.036c-.015-.986-1.26-1.41-1.874-.637L.764 12.05C-.33 13.427.65 15.455 2.409 15.455h9.579l.113 7.51c.014.985 1.259 1.408 1.873.636l9.262-11.653c1.093-1.375.113-3.403-1.645-3.403h-9.642z",
};

const CARDS: Readonly<Record<Service, Card>> = {
  vercel: {
    name: "Vercel",
    does: "Hosts and rebuilds your site",
    field: "Access token",
    mark: "m12 1.608 12 20.784H0Z",
  },
  github: {
    name: "GitHub",
    does: "Brings in your projects",
    field: "Access token",
    mark: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
  },
  anthropic: {
    name: "Anthropic",
    does: "Powers the Ask me chat",
    field: "API key",
    mark: "M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z",
  },
};

const RESULT: Readonly<Record<TestResult, { row: string; said: (name: string) => string }>> = {
  works: { row: "Works", said: (name) => `${name} works: the key was accepted.` },
  refused: { row: "Refused", said: () => "The key was refused." },
  unreachable: { row: "No answer", said: (name) => `${name} could not be reached.` },
  unexpected: { row: "Unexpected answer", said: (name) => `${name} gave an unexpected answer.` },
};

export function tagFor({ saved, test }: KeyState): { state: TagState; words: string } {
  invariant(saved || test === null, "a key that is not saved has no test result");
  if (!saved) return { state: "off", words: "Not connected" };
  if (!test) return { state: "new", words: "Saved, not tested" };
  if (test.result === "works") return { state: "live", words: "Connected" };
  return { state: "new", words: test.result === "refused" ? "Key refused" : "Not confirmed" };
}

function standing(service: Service, { saved, test }: KeyState): Said {
  const { name } = CARDS[service];
  if (!saved) return { words: "", bad: false };
  if (!test) return { words: "Test it to see that it works.", bad: false };
  if (test.result === "works") {
    const words = service === "github" ? `Tested ${test.ago}: it works.` : "";
    return { words, bad: false };
  }
  const advice = test.result === "refused" ? " Replace it." : " Test it again later.";
  return { words: `${RESULT[test.result].said(name)}${advice}`, bad: true };
}

function outcome(change: Change, service: Service, state: KeyState): Said {
  if (change === "key-remove") return { words: "Removed.", bad: false };
  const result = state.test?.result;
  const words = result ? RESULT[result].said(CARDS[service].name) : "";
  const saved = change === "key-save" ? "Saved. " : "";
  return { words: `${saved}${words}`.trim(), bad: result !== undefined && result !== "works" };
}

function chosenProject({ project }: VercelView): Said {
  const words = project
    ? `Project: ${project}.`
    : "Choose your project to send it the keys your site needs.";
  return { words, bad: false };
}

const newId = () => crypto.getRandomValues(new Uint32Array(4)).join("-");

function Mark({ path }: { path: string }) {
  return (
    <span className="adm-tile adm-brand">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={path} />
      </svg>
    </span>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="adm-fact">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Head({
  name,
  does,
  mark,
  tag,
}: {
  name: string;
  does: string;
  mark: string;
  tag: { state: TagState; words: string };
}) {
  return (
    <header>
      <Mark path={mark} />
      <div>
        <h2>{name}</h2>
        <p className="adm-sm adm-mut">{does}</p>
      </div>
      <Tag state={tag.state}>{tag.words}</Tag>
    </header>
  );
}

export function ConnectionsPanel({ view }: { view: ConnectionsView }) {
  const [keys, setKeys] = useState(view.keys);
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState<Opened | null>(null);
  const [database, setDatabase] = useState(view.supabase);
  const [setupOpen, setSetupOpen] = useState<boolean | null>(null);
  const hosted = useHosted(view.supabase.hosted);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<{ path: string; words: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const [turn, setTurn] = useState(0);
  const [busy, setBusy] = useState<Opened | null>(null);
  const [said, setSaid] = useState<Partial<Record<Opened, Said>>>({});
  const [site, setSite] = useState(view.vercel);
  const [siteOpen, setSiteOpen] = useState(false);
  const [siteTurn, setSiteTurn] = useState(0);
  const sending = useRef(false);
  const shown = useRef<Opened | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const keep = useRef<HTMLButtonElement>(null);

  useEffect(() => setReady(true), []);
  useEffect(() => {
    pageSaves.report("connections", "saved");
    return () => pageSaves.forget("connections");
  }, []);
  useEffect(() => {
    if (open) (asking ? keep : field).current?.focus();
  }, [open, asking]);

  const show = (service: Opened | null) => {
    if (problem && shown.current) pageSaves.forget(`key-${shown.current}`);
    shown.current = service;
    if (service) setTurn((last) => last + 1);
    setOpen(service);
    setDraft("");
    setProblem(null);
    setAsking(false);
  };

  const send = async (change: Change, service: Service) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(service);
    setProblem(null);
    setSaid((all) => ({ ...all, [service]: undefined }));
    const told = (kind: SaveKind) => {
      if (change !== "key-test") pageSaves.report(`key-${service}`, kind, { quiet: true });
    };
    told("saving");
    const value = change === "key-save" ? { service, key: draft } : { service };
    const reply = await postSave<unknown, KeyState>(`/settings/save/${change}`)({
      save: newId(),
      version: null,
      value,
    });
    sending.current = false;
    setBusy(null);
    if (reply.kind === "answer" && reply.answer.status === "saved") {
      told("saved");
      pageSaves.forget(`key-${service}`);
      const state = reply.answer.value;
      setKeys((all) => all && { ...all, [service]: state });
      if (service === "vercel" && change !== "key-test") setSite({ project: null, build: null });
      setSaid((all) => ({ ...all, [service]: outcome(change, service, state) }));
      if (shown.current === service) show(null);
      return;
    }
    const first =
      reply.kind === "answer" && reply.answer.status === "invalid"
        ? reply.answer.problems[0]
        : undefined;
    const words =
      first?.reason ??
      (reply.kind === "lost" ? reply.message : "Something went wrong. Reload and try again.");
    if (first?.path === "key") told("field");
    else told(reply.kind === "lost" && reply.retry ? "lost" : "refused");
    if (change !== "key-test" && shown.current === service) {
      setProblem({ path: first?.path ?? "", words });
    } else {
      setSaid((all) => ({ ...all, [service]: { words, bad: true } }));
    }
  };

  const sendDatabase = async (change: "supabase-save" | "supabase-remove") => {
    if (sending.current) return;
    sending.current = true;
    setBusy("supabase");
    setSaid((all) => ({ ...all, supabase: undefined }));
    setProblem(null);
    pageSaves.report("key-supabase", "saving", { quiet: true });
    const value = change === "supabase-save" ? { address: draft } : {};
    const reply = await postSave<unknown, null>(`/settings/save/${change}`)({
      save: newId(),
      version: null,
      value,
    });
    sending.current = false;
    setBusy(null);
    if (reply.kind === "answer" && reply.answer.status === "saved") {
      pageSaves.report("key-supabase", "saved", { quiet: true });
      pageSaves.forget("key-supabase");
      const saved = change === "supabase-save";
      setDatabase((held) => ({ ...held, saved }));
      hosted.setView(NO_HOSTED);
      setSaid((all) => ({
        ...all,
        supabase: { words: saved ? "Saved." : "Removed.", bad: false },
      }));
      if (shown.current === "supabase") show(null);
      return;
    }
    const first =
      reply.kind === "answer" && reply.answer.status === "invalid"
        ? reply.answer.problems[0]
        : undefined;
    const words =
      first?.reason ??
      (reply.kind === "lost" ? reply.message : "Something went wrong. Reload and try again.");
    pageSaves.report("key-supabase", first?.path === "address" ? "field" : "refused", {
      quiet: true,
    });
    setProblem({ path: first?.path === "address" ? "key" : "", words });
  };

  const known = (words: string) => (view.database === "up" ? words : "Not known");
  const editing =
    !open || !keys
      ? null
      : open === "supabase"
        ? { service: open, ...SUPABASE, saved: database.saved, noun: "address" }
        : { service: open, ...CARDS[open], saved: keys[open].saved, noun: "key" };
  const save = () =>
    open === "supabase" ? sendDatabase("supabase-save") : open && send("key-save", open);
  const remove = () =>
    open === "supabase" ? sendDatabase("supabase-remove") : open && send("key-remove", open);
  const online = hosted.view.use === "hosted";
  const databaseTag: { state: TagState; words: string } = !database.saved
    ? { state: "off", words: "Not connected" }
    : !online
      ? { state: "new", words: "Not in use" }
      : view.database === "up"
        ? { state: "live", words: "Connected" }
        : { state: "new", words: "Not answering" };
  const stored =
    hosted.view.job?.state === "running"
      ? hostedLine(database.saved, hosted.view)
      : (said.supabase ?? hostedLine(database.saved, hosted.view));

  return (
    <>
      <p className="adm-lead">
        Keys are stored on this computer, never in the code or the database. After you save one,
        this page can only replace it, not show it.
      </p>
      {view.problem ? (
        <Sheet pad className="adm-notice">
          <p>{view.problem}</p>
        </Sheet>
      ) : null}
      <div className="adm-conn">
        <Sheet>
          <Head {...SUPABASE} tag={databaseTag} />
          <dl>
            <Fact label={SUPABASE.field} value={database.saved ? "Saved" : "Not added"} />
            <Fact label="Last backup" value={database.lastBackup ?? "Never"} />
          </dl>
          <p className="adm-conn-line" role="status" data-problem={stored.bad || undefined}>
            {busy === "supabase" ? "Saving..." : stored.words}
          </p>
          {hosted.refused && setupOpen !== true ? (
            <p className="adm-conn-line" data-problem role="alert">
              {hosted.refused}
            </p>
          ) : null}
          {keys ? (
            <div className="adm-conn-actions">
              <Button
                aria-label={`${database.saved ? "Replace" : "Add"} key for Supabase`}
                disabled={!ready}
                onClick={() => show("supabase")}
              >
                {database.saved ? "Replace key" : "Add key"}
              </Button>
              {database.saved ? (
                <>
                  <Button
                    aria-label="Set up Supabase"
                    disabled={!ready}
                    onClick={() => {
                      setSaid((all) => ({ ...all, supabase: undefined }));
                      setSetupOpen(true);
                    }}
                  >
                    Set up
                  </Button>
                  <Button
                    kind="ghost"
                    aria-label="Test Supabase"
                    aria-disabled={hosted.busy}
                    disabled={!ready}
                    onClick={() => {
                      setSaid((all) => ({ ...all, supabase: undefined }));
                      hosted.run("check");
                    }}
                  >
                    Test
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}
        </Sheet>
        {(Object.keys(CARDS) as Service[]).map((service) => {
          const { name, does, field: label, mark } = CARDS[service];
          const state = keys?.[service];
          const stood = state ? standing(service, state) : undefined;
          const hosted = service === "vercel" && state?.saved && stood?.words === "";
          const line = said[service] ?? (hosted ? chosenProject(site) : stood);
          const saved = state ? (state.saved ? "Saved" : "Not added") : "Not known";
          const tested = state?.test
            ? `${RESULT[state.test.result].row}, ${state.test.ago}`
            : state
              ? state.saved
                ? "Not yet"
                : "Never"
              : "Not known";
          return (
            <Sheet key={service}>
              <Head
                name={name}
                does={does}
                mark={mark}
                tag={state ? tagFor(state) : { state: "off", words: "Not known" }}
              />
              <dl>
                {service === "vercel" ? (
                  <>
                    <Fact label={label} value={saved} />
                    <Fact
                      label="Last build"
                      value={site.build ?? (state?.saved ? "Not known" : "Never")}
                    />
                  </>
                ) : service === "github" ? (
                  <>
                    <Fact label="Username" value={view.github.login ?? known("Not set")} />
                    <Fact label="Last sync" value={view.github.lastSync ?? known("Never")} />
                  </>
                ) : (
                  <>
                    <Fact label={label} value={saved} />
                    <Fact label="Last test" value={tested} />
                  </>
                )}
              </dl>
              <p className="adm-conn-line" role="status" data-problem={line?.bad || undefined}>
                {busy === service ? "Checking..." : line?.words}
              </p>
              {state ? (
                <div className="adm-conn-actions">
                  <Button
                    aria-label={`${state.saved ? "Replace" : "Add"} key for ${name}`}
                    disabled={!ready}
                    onClick={() => show(service)}
                  >
                    {state.saved ? "Replace key" : "Add key"}
                  </Button>
                  {service === "vercel" && state.saved ? (
                    <Button
                      aria-label="Set up site for Vercel"
                      disabled={!ready}
                      onClick={() => {
                        setSiteTurn((last) => last + 1);
                        setSiteOpen(true);
                      }}
                    >
                      Set up site
                    </Button>
                  ) : null}
                  {state.saved ? (
                    <Button
                      kind="ghost"
                      aria-label={`Test ${name}`}
                      aria-disabled={busy !== null}
                      disabled={!ready}
                      onClick={() => send("key-test", service)}
                    >
                      Test
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </Sheet>
          );
        })}
      </div>
      {setupOpen === null ? null : (
        <SupabaseDrawer open={setupOpen} onClose={() => setSetupOpen(false)} hosted={hosted} />
      )}
      {siteTurn > 0 ? (
        <VercelDrawer
          key={`site-${siteTurn}`}
          open={siteOpen}
          onClose={() => setSiteOpen(false)}
          onView={setSite}
        />
      ) : null}
      <Drawer
        key={turn}
        open={editing !== null}
        title={editing ? `${editing.name} ${editing.noun}` : ""}
        onClose={() => show(null)}
        foot={
          editing ? (
            asking ? (
              <>
                <Button kind="primary" aria-disabled={busy !== null} onClick={remove}>
                  Remove {editing.noun}
                </Button>
                <Button ref={keep} onClick={() => setAsking(false)}>
                  Keep it
                </Button>
              </>
            ) : (
              <>
                <Button kind="primary" aria-disabled={busy !== null} onClick={save}>
                  {busy === editing.service ? "Saving..." : "Save"}
                </Button>
                <Button onClick={() => show(null)}>Close</Button>
                {editing.saved ? (
                  <Button kind="ghost" onClick={() => setAsking(true)}>
                    Remove {editing.noun}
                  </Button>
                ) : null}
              </>
            )
          ) : null
        }
      >
        {editing ? (
          <>
            <p className="adm-mut">
              {asking
                ? `Remove the ${editing.name} ${editing.noun} from this computer? To connect again you will have to paste it.`
                : editing.service === "supabase"
                  ? "In Supabase, open Connect, copy the Session pooler address and put your database password in it. It is saved on this computer and never shown again."
                  : "Paste it once. It is saved on this computer and never shown again."}
            </p>
            {asking ? null : (
              <TextField
                ref={field}
                label={editing.service === "supabase" ? editing.field : "Key"}
                type="password"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                data-1p-ignore
                data-lpignore="true"
                data-bwignore="true"
                data-form-type="other"
                value={draft}
                problem={problem?.path === "key" ? problem.words : undefined}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") save();
                }}
              />
            )}
            {problem && (problem.path !== "key" || asking) ? (
              <p className="adm-note" data-problem role="alert">
                {problem.words}
              </p>
            ) : null}
          </>
        ) : null}
      </Drawer>
    </>
  );
}
