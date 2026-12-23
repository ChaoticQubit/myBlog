"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Drawer, SelectField } from "./parts";
import { postSave } from "./useSave";

export type VercelView = { readonly project: string | null; readonly build: string | null };
export type VercelProjects = {
  readonly projects: readonly {
    readonly id: string;
    readonly teamId: string | null;
    readonly name: string;
    readonly team: string | null;
  }[];
  readonly chosen: string | null;
};
export type KeyItem = {
  readonly name: string;
  readonly secret: boolean;
  readonly status: "send" | "same" | "sent" | "failed" | "absent" | "blocked";
  readonly reason: string | null;
};

type Said = { words: string; bad: boolean };
type Reply<V> = { ok: true; value: V } | { ok: false; words: string };
type Project = VercelProjects["projects"][number];

const STATUS: Readonly<Record<KeyItem["status"], string>> = {
  send: "Will be sent",
  same: "Already in Vercel",
  sent: "Sent",
  failed: "Did not go",
  absent: "Nothing to send",
  blocked: "Will not be sent",
};

/** What each variable is, in plain words; the technical name stays beside it. */
export const PLAIN: Readonly<Record<string, string>> = {
  MYBLOG_SITE: "Build the live site",
  DATABASE_URL_WEB_READER: "Database address, read only",
  EMBED_URL: "Search helper address",
  EMBED_SECRET: "Search helper password",
  ANTHROPIC_API_KEY: "Chat key",
  PERSONA_MODEL: "Chat model",
  AI_DISABLED: "Chat off switch",
  CHAT_VISITOR_SALT: "Visitor privacy salt",
  DB_CA_PEM: "Database certificate",
  PGSSLROOTCERT: "Certificate location",
};

function Row({ item }: { item: KeyItem }) {
  return (
    <li data-status={item.status}>
      <b>{PLAIN[item.name] ?? item.name}</b>
      <code>{item.name}</code>
      <span>
        {STATUS[item.status]}
        {item.secret ? ", secret" : ""}
      </span>
      {item.reason ? <small>{item.reason}</small> : null}
    </li>
  );
}

/** The lines that matter, with those that have nothing to send folded away under them. */
export function KeyList({ items }: { items: readonly KeyItem[] }) {
  const folded = items.filter((item) => item.status === "absent");
  return (
    <>
      <ul className="adm-keys" aria-label="What will be sent">
        {items
          .filter((item) => item.status !== "absent")
          .map((item) => (
            <Row key={item.name} item={item} />
          ))}
      </ul>
      {folded.length > 0 ? (
        <details className="adm-folded">
          <summary>{folded.length} with nothing to send</summary>
          <ul className="adm-keys" aria-label="Nothing to send">
            {folded.map((item) => (
              <Row key={item.name} item={item} />
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

const newId = () => crypto.getRandomValues(new Uint32Array(4)).join("-");

async function ask<V>(route: string, value: unknown): Promise<Reply<V>> {
  const reply = await postSave<unknown, V>(`/settings/save/${route}`)({
    save: newId(),
    version: null,
    value,
  });
  if (reply.kind === "lost") return { ok: false, words: reply.message };
  if (reply.answer.status === "saved") return { ok: true, value: reply.answer.value };
  const reason = reply.answer.status === "invalid" ? reply.answer.problems[0]?.reason : undefined;
  return { ok: false, words: reason ?? "Something went wrong. Reload and try again." };
}

function after(items: readonly KeyItem[]): Said {
  const sent = items.filter((item) => item.status === "sent").length;
  const failed = items.filter((item) => item.status === "failed").length;
  if (failed > 0) return { words: `Sent ${sent}. ${failed} did not go: send again.`, bad: true };
  if (sent === 0) return { words: "Nothing had changed.", bad: false };
  return { words: `Sent ${sent}. Rebuild so your site uses them.`, bad: false };
}

const label = ({ name, team }: Project) => (team ? `${name} (${team})` : name);

/** The panel that picks the Vercel project, shows what will be sent to it and sends it. */
export function VercelDrawer({
  open,
  onClose,
  onView,
}: {
  open: boolean;
  onClose: () => void;
  onView: (view: VercelView) => void;
}) {
  const [projects, setProjects] = useState<readonly Project[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [picked, setPicked] = useState("");
  const [items, setItems] = useState<readonly KeyItem[] | null>(null);
  const [busy, setBusy] = useState("");
  const [said, setSaid] = useState<Said | null>(null);
  const working = useRef(false);

  const run = useCallback(async (doing: string, work: () => Promise<Said | null>) => {
    if (working.current) return;
    working.current = true;
    setBusy(doing);
    setSaid(null);
    const told = await work();
    working.current = false;
    setBusy("");
    setSaid(told);
  }, []);

  const plan = useCallback(async (): Promise<Said | null> => {
    const reply = await ask<{ items: KeyItem[] }>("vercel-plan", {});
    if (!reply.ok) return { words: reply.words, bad: true };
    setItems(reply.value.items);
    return null;
  }, []);

  useEffect(() => {
    if (!open) return;
    run("Reading your projects...", async () => {
      const reply = await ask<VercelProjects>("vercel-projects", {});
      if (!reply.ok) return { words: reply.words, bad: true };
      const { projects: found, chosen: kept } = reply.value;
      setProjects(found);
      setChosen(kept);
      setPicked(kept ?? "");
      if (kept) return plan();
      return found.length === 0 ? { words: "This token sees no project.", bad: true } : null;
    });
  }, [open, run, plan]);

  const use = () =>
    run("Saving the project...", async () => {
      const project = projects?.find((one) => one.id === picked);
      if (!project) return null;
      const value = { projectId: project.id, teamId: project.teamId };
      const reply = await ask<VercelView>("vercel-choose", value);
      if (!reply.ok) return { words: reply.words, bad: true };
      setChosen(project.id);
      setItems(null);
      onView(reply.value);
      return plan();
    });

  const send = () =>
    run("Sending...", async () => {
      const names = (items ?? []).filter((item) => item.status === "send").map((i) => i.name);
      if (names.length === 0) return { words: "There is nothing new to send.", bad: false };
      const reply = await ask<{ items: KeyItem[] }>("vercel-send", { names });
      if (!reply.ok) return { words: reply.words, bad: true };
      setItems(reply.value.items);
      return after(reply.value.items);
    });

  const rebuild = () =>
    run("Asking Vercel to rebuild...", async () => {
      const reply = await ask<{ rebuild: string }>("vercel-rebuild", {});
      if (!reply.ok) return { words: reply.words, bad: true };
      return reply.value.rebuild === "requested"
        ? { words: "Your site is being rebuilt.", bad: false }
        : { words: "Vercel did not start the rebuild. Try again.", bad: true };
    });

  const sendable = items?.some((item) => item.status === "send") ?? false;
  const current = chosen !== null && picked === chosen;

  return (
    <Drawer
      open={open}
      title="Vercel project and keys"
      onClose={onClose}
      foot={
        <>
          <Button kind="primary" aria-disabled={busy !== "" || !sendable} onClick={send}>
            Send keys to Vercel
          </Button>
          {chosen ? (
            <Button aria-disabled={busy !== ""} onClick={rebuild}>
              Rebuild now
            </Button>
          ) : null}
          <Button kind="ghost" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {projects && projects.length > 0 ? (
        <SelectField
          label="Project"
          value={picked}
          options={[
            { value: "", label: "Choose a project" },
            ...projects.map((project) => ({ value: project.id, label: label(project) })),
          ]}
          onChange={(event) => setPicked(event.target.value)}
        />
      ) : null}
      {picked !== "" && !current ? (
        <p>
          <Button aria-disabled={busy !== ""} onClick={use}>
            Use this project
          </Button>
        </p>
      ) : null}
      {items && current ? (
        <>
          <p className="adm-mut">
            These go to production only. Values are never shown, and secrets cannot be read back in
            Vercel.
          </p>
          <KeyList items={items} />
        </>
      ) : null}
      <p className="adm-conn-line" role="status" data-problem={said?.bad || undefined}>
        {busy || said?.words}
      </p>
    </Drawer>
  );
}
