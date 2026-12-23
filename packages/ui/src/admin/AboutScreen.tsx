"use client";

import type { JSONContent } from "@tiptap/core";
import { type ReactNode, useId, useRef, useState, useSyncExternalStore } from "react";
import { invariant } from "../lib/invariant";
import { AboutResume } from "./AboutResume";
import { EssayEditor } from "./editor/EssayEditor";
import { Button, PageHead, SelectField, Sheet, TextArea, TextField } from "./parts";
import { SaveTrouble, type Stoppable } from "./SaveState";
import { useSave } from "./useSave";

export type LinkRow = { key: string; label: string; url: string };
export type ContactKind = "email" | "github" | "linkedin" | "x" | "web" | "other";
export type ContactRow = LinkRow & { id: string | null; kind: ContactKind; public: boolean };
export type EvidenceRow = { key: string; label: string; href: string };
export type EntryKind = "role" | "education" | "project" | "skill";
export type EntryRow = {
  key: string;
  id: string | null;
  kind: EntryKind;
  title: string;
  organization: string;
  start: string;
  end: string;
  description: string;
  evidence: EvidenceRow[];
};
export type ResumeFile = {
  id: number;
  filename: string;
  pages: number | null;
  sizeBytes: number;
  uploadedAt: string;
  active: boolean;
  used: boolean;
  checked: boolean;
};
export type AboutData = {
  who: { name: string; shortBio: string; version: string };
  intro: { longBio: string; version: string };
  links: { rows: LinkRow[]; version: string };
  text: { content: JSONContent | null; version: string };
  contacts: { rows: ContactRow[]; version: string };
  entries: { rows: EntryRow[]; version: string };
  files: ResumeFile[];
  resumeOff: boolean;
};
export type AboutRequest =
  | { part: "who"; name: string; shortBio: string }
  | { part: "intro"; longBio: string }
  | { part: "links"; rows: LinkRow[] }
  | { part: "text"; content: unknown }
  | { part: "contacts"; rows: ContactRow[] }
  | { part: "entries"; rows: EntryRow[] };

type Sent<P extends AboutRequest["part"]> = Extract<AboutRequest, { part: P }>;
type Ids = { ids: Record<string, string> };
type Rows<R> = { rows: R[] };

const MAX_LINKS = 10;
const MAX_CONTACTS = 20;
const MAX_ENTRIES = 100;
const MAX_EVIDENCE = 50;

const CONTACT_WORDS: Readonly<Record<ContactKind, string>> = {
  email: "Email",
  github: "GitHub",
  linkedin: "LinkedIn",
  x: "X",
  web: "Website",
  other: "Other",
};
const ENTRY_WORDS: Readonly<Record<EntryKind, string>> = {
  role: "Job",
  education: "Education",
  project: "Project",
  skill: "Skill",
};
const options = <K extends string>(words: Readonly<Record<K, string>>) =>
  (Object.keys(words) as K[]).map((value) => ({ value, label: words[value] }));

const never = () => () => {};
function useReady(): boolean {
  return useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
}

let made = 0;
const newKey = (): string => {
  made += 1;
  return `n-${made}-${Math.floor(Math.random() * 1e9).toString(36)}`;
};

const keep = <T,>(draft: T): T => draft;

function withIds<R extends { key: string; id: string | null }, D extends Rows<R>>(
  draft: D,
  stored: Ids,
): D {
  return { ...draft, rows: draft.rows.map((row) => ({ ...row, id: stored.ids[row.key] ?? null })) };
}

function Stopped({ saving }: { saving: Stoppable }) {
  if (saving.status !== "conflict" && saving.status !== "failed") return null;
  return (
    <div className="adm-about-stopped">
      <SaveTrouble saving={saving} />
    </div>
  );
}

function Fold({
  title,
  summary,
  open,
  saving,
  children,
}: {
  title: string;
  summary: string;
  open: boolean;
  saving: Stoppable | undefined;
  children: ReactNode;
}) {
  const [asked, setAsked] = useState(false);
  return (
    <Sheet className="adm-about-fold">
      <details open={asked || open} onToggle={(event) => setAsked(event.currentTarget.open)}>
        <summary>
          <h2>{title}</h2>
          <span className="adm-sm adm-mut">{summary}</span>
        </summary>
        <div className="adm-about-body">{children}</div>
      </details>
      {saving ? <Stopped saving={saving} /> : null}
    </Sheet>
  );
}

function RowList<R extends { key: string }>({
  rows,
  onRows,
  noun,
  max,
  blank,
  empty,
  children,
}: {
  rows: readonly R[];
  onRows: (rows: R[]) => void;
  noun: string;
  max: number;
  blank: () => R;
  empty: (row: R) => boolean;
  children: (row: R, change: (part: Partial<R>) => void, name: string) => ReactNode;
}) {
  const move = (at: number, by: -1 | 1) => {
    const next = [...rows];
    const [row] = next.splice(at, 1);
    invariant(row !== undefined, "there is no row to move");
    next.splice(at + by, 0, row);
    onRows(next);
  };
  const remove = (row: R, name: string) => {
    if (!empty(row) && !window.confirm(`Remove ${name}? This is saved at once.`)) return;
    onRows(rows.filter((each) => each.key !== row.key));
  };
  const full = rows.length >= max;
  return (
    <>
      {rows.map((row, at) => {
        const name = `${noun} ${at + 1}`;
        const change = (part: Partial<R>) =>
          onRows(rows.map((each) => (each.key === row.key ? { ...each, ...part } : each)));
        return (
          <fieldset className="adm-about-row" key={row.key}>
            <legend className="adm-sm adm-mut">
              {name.charAt(0).toUpperCase() + name.slice(1)}
            </legend>
            {children(row, change, name)}
            <div className="adm-about-actions">
              <Button
                kind="ghost"
                icon="up"
                aria-label={`Move ${name} up`}
                disabled={at === 0}
                onClick={() => move(at, -1)}
              />
              <Button
                kind="ghost"
                icon="down"
                aria-label={`Move ${name} down`}
                disabled={at === rows.length - 1}
                onClick={() => move(at, 1)}
              />
              <Button kind="ghost" aria-label={`Remove ${name}`} onClick={() => remove(row, name)}>
                Remove
              </Button>
            </div>
          </fieldset>
        );
      })}
      <div className="adm-about-actions">
        <Button icon="plus" disabled={full} onClick={() => onRows([...rows, blank()])}>
          Add {noun === "entry" ? "an" : "a"} {noun}
        </Button>
        {full ? <span className="adm-sm adm-mut">At most {max}.</span> : null}
      </div>
    </>
  );
}

function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <label className="adm-about-check" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  );
}

const counted = (count: number, one: string, many: string) =>
  count === 0 ? "Nothing yet" : `${count} ${count === 1 ? one : many}`;

export function AboutScreen({
  data,
  saveUrl,
  resumeUrl,
  fileUrl,
  target,
}: {
  data: AboutData;
  saveUrl: string;
  resumeUrl: string;
  fileUrl: string;
  target: string;
}) {
  const ready = useReady();
  const id = useId();
  const who = useSave<Sent<"who">>({
    url: saveUrl,
    value: { part: "who", name: data.who.name, shortBio: data.who.shortBio },
    version: data.who.version,
    adopt: keep,
  });
  const intro = useSave<Sent<"intro">>({
    url: saveUrl,
    value: { part: "intro", longBio: data.intro.longBio },
    version: data.intro.version,
    adopt: keep,
  });
  const links = useSave<Sent<"links">>({
    url: saveUrl,
    value: { part: "links", rows: data.links.rows },
    version: data.links.version,
    adopt: keep,
  });
  const words = useSave<Sent<"text">>({
    url: saveUrl,
    value: { part: "text", content: data.text.content },
    version: data.text.version,
    adopt: keep,
  });
  const contacts = useSave<Sent<"contacts">, Ids>({
    url: saveUrl,
    value: { part: "contacts", rows: data.contacts.rows },
    version: data.contacts.version,
    adopt: withIds,
  });
  const entries = useSave<Sent<"entries">, Ids>({
    url: saveUrl,
    value: { part: "entries", rows: data.entries.rows },
    version: data.entries.version,
    adopt: withIds,
  });

  const isMail = (row: ContactRow) => row.kind === "email" && row.url.startsWith("mailto:");
  const [emailKey, setEmailKey] = useState(() => data.contacts.rows.find(isMail)?.key);
  const all = contacts.value.rows;
  const at = all.findIndex((row) => row.key === emailKey);
  const email = all[at];
  const others = all.filter((row) => row.key !== emailKey);
  const spare = useRef<ContactRow | undefined>(undefined);
  const [byEmail, setByEmail] = useState(false);
  const setContacts = (rows: ContactRow[], fromEmail = false) => {
    setByEmail(fromEmail);
    contacts.edit({ part: "contacts", rows });
  };

  function typeEmail(value: string): void {
    const address = value.trim();
    const url = `mailto:${address}`;
    if (address === "") {
      spare.current = email ?? spare.current;
      setContacts(others, true);
    } else if (email) {
      setContacts(
        all.map((row) => (row === email ? { ...row, url } : row)),
        true,
      );
    } else {
      const row: ContactRow = spare.current
        ? { ...spare.current, url }
        : { key: newKey(), id: null, kind: "email", label: "Email", url, public: true };
      setEmailKey(row.key);
      setContacts([...all, row], true);
    }
  }

  function setOthers(rows: ContactRow[]): void {
    const next = [...rows];
    if (email) next.splice(Math.min(at, next.length), 0, email);
    setContacts(next);
  }

  const problem = (saving: { problems: ReadonlyMap<string, string> }, path: string) =>
    saving.problems.get(path);
  const open = (saving: { problems: ReadonlyMap<string, string> }) => saving.problems.size > 0;

  return (
    <>
      <PageHead title="About you" note="Shown on your home, About and Contact pages." />
      <fieldset className="adm-about" disabled={!ready}>
        <div className="adm-grid">
          <Sheet pad className="adm-span-7 adm-about-card">
            <TextField
              label="Name"
              placeholder="Your name"
              value={who.value.name}
              problem={problem(who, "name")}
              onChange={(event) => who.edit({ ...who.value, name: event.target.value })}
            />
            <TextField
              label="One line about you"
              placeholder="What you do, in one sentence"
              value={who.value.shortBio}
              problem={problem(who, "shortBio")}
              onChange={(event) => who.edit({ ...who.value, shortBio: event.target.value })}
            />
            <TextField
              label="Contact email"
              placeholder="you@site.example"
              type="email"
              value={email ? email.url.slice("mailto:".length) : ""}
              problem={email ? problem(contacts, `${email.key}.url`) : undefined}
              onChange={(event) => typeEmail(event.target.value)}
            />
            <Stopped saving={who} />
            {byEmail ? <Stopped saving={contacts} /> : null}
          </Sheet>
          <Sheet pad className="adm-span-5 adm-about-card">
            <AboutResume
              files={data.files}
              off={data.resumeOff}
              url={resumeUrl}
              fileUrl={fileUrl}
              target={target}
            />
          </Sheet>
        </div>

        <Fold
          title="Longer introduction"
          summary={intro.value.longBio.trim() ? "Written" : "Nothing yet"}
          open={open(intro)}
          saving={intro}
        >
          <TextArea
            label="A few paragraphs about you"
            placeholder="Write a few paragraphs about yourself"
            hint="Shown on the About page. Leave a blank line between paragraphs."
            rows={6}
            value={intro.value.longBio}
            problem={problem(intro, "longBio")}
            onChange={(event) => intro.edit({ part: "intro", longBio: event.target.value })}
          />
        </Fold>

        <Fold
          title="Links"
          summary={counted(links.value.rows.length, "link", "links")}
          open={open(links)}
          saving={links}
        >
          <p className="adm-note">
            Your accounts elsewhere, such as GitHub and LinkedIn. Links must start with https://.
          </p>
          <RowList
            rows={links.value.rows}
            onRows={(rows) => links.edit({ part: "links", rows })}
            noun="link"
            max={MAX_LINKS}
            blank={() => ({ key: newKey(), label: "", url: "" })}
            empty={(row) => !row.label && !row.url}
          >
            {(row, change) => (
              <div className="adm-about-pair">
                <TextField
                  label="Words to show"
                  placeholder="Words the reader sees"
                  value={row.label}
                  problem={problem(links, `${row.key}.label`)}
                  onChange={(event) => change({ label: event.target.value })}
                />
                <TextField
                  label="Link"
                  placeholder="https://"
                  inputMode="url"
                  value={row.url}
                  problem={problem(links, `${row.key}.url`)}
                  onChange={(event) => change({ url: event.target.value })}
                />
              </div>
            )}
          </RowList>
        </Fold>

        <Fold
          title="Other ways to contact you"
          summary={counted(others.length, "other way", "other ways")}
          open={others.some(
            (row) =>
              contacts.problems.has(`${row.key}.url`) || contacts.problems.has(`${row.key}.label`),
          )}
          saving={byEmail ? undefined : contacts}
        >
          <p className="adm-note">
            Shown on the Contact page. A link must start with https:// or mailto:.
          </p>
          {email ? (
            <Check
              label="Show your contact email on the site"
              checked={email.public}
              onChange={(shown) =>
                setContacts(all.map((row) => (row === email ? { ...row, public: shown } : row)))
              }
            />
          ) : null}
          <RowList
            rows={others}
            onRows={setOthers}
            noun="contact"
            max={MAX_CONTACTS - (email ? 1 : 0)}
            blank={() => ({
              key: newKey(),
              id: null,
              kind: "web" as const,
              label: "",
              url: "",
              public: true,
            })}
            empty={(row) => !row.label && !row.url}
          >
            {(row, change) => (
              <>
                <div className="adm-about-pair">
                  <SelectField
                    label="Kind"
                    options={options(CONTACT_WORDS)}
                    value={row.kind}
                    onChange={(event) => change({ kind: event.target.value as ContactKind })}
                  />
                  <TextField
                    label="Words to show"
                    placeholder="Words the reader sees"
                    value={row.label}
                    problem={problem(contacts, `${row.key}.label`)}
                    onChange={(event) => change({ label: event.target.value })}
                  />
                </div>
                <TextField
                  label="Address"
                  placeholder="https:// or mailto:"
                  value={row.url}
                  problem={problem(contacts, `${row.key}.url`)}
                  onChange={(event) => change({ url: event.target.value })}
                />
                <Check
                  label="Show on the site"
                  checked={row.public}
                  onChange={(shown) => change({ public: shown })}
                />
              </>
            )}
          </RowList>
        </Fold>

        <Fold
          title="About page text"
          summary="Shown under your introduction"
          open={open(words)}
          saving={words}
        >
          {data.text.content ? (
            <EssayEditor
              titled={false}
              label="About page text"
              title=""
              content={data.text.content}
              onChange={(essay) => words.edit({ part: "text", content: essay.content })}
            />
          ) : (
            <p role="alert">
              The text stored for your About page could not be opened, so it is left as it is.
            </p>
          )}
          {problem(words, "text") ? (
            <p className="adm-note" data-problem id={`${id}-text`}>
              {problem(words, "text")}
            </p>
          ) : null}
        </Fold>

        <Fold
          title="Résumé entries"
          summary={counted(entries.value.rows.length, "entry", "entries")}
          open={open(entries)}
          saving={entries}
        >
          <p className="adm-note">
            Jobs, studies, projects and skills, shown on the Résumé page in this order.
          </p>
          <RowList
            rows={entries.value.rows}
            onRows={(rows) => entries.edit({ part: "entries", rows })}
            noun="entry"
            max={MAX_ENTRIES}
            blank={(): EntryRow => ({
              key: newKey(),
              id: null,
              kind: "role",
              title: "",
              organization: "",
              start: "",
              end: "",
              description: "",
              evidence: [],
            })}
            empty={(row) =>
              !row.title &&
              !row.organization &&
              !row.start &&
              !row.end &&
              !row.description &&
              row.evidence.length === 0
            }
          >
            {(row, change) => (
              <>
                <div className="adm-about-pair">
                  <SelectField
                    label="Kind"
                    options={options(ENTRY_WORDS)}
                    value={row.kind}
                    onChange={(event) => change({ kind: event.target.value as EntryKind })}
                  />
                  <TextField
                    label="Title"
                    placeholder="What you did or studied"
                    value={row.title}
                    problem={problem(entries, `${row.key}.title`)}
                    onChange={(event) => change({ title: event.target.value })}
                  />
                </div>
                <TextField
                  label="Where"
                  placeholder="Company or school"
                  value={row.organization}
                  problem={problem(entries, `${row.key}.organization`)}
                  onChange={(event) => change({ organization: event.target.value })}
                />
                <div className="adm-about-pair">
                  <TextField
                    label="From"
                    placeholder="2024-06"
                    value={row.start}
                    problem={problem(entries, `${row.key}.start`)}
                    onChange={(event) => change({ start: event.target.value })}
                  />
                  <TextField
                    label="To"
                    placeholder="present"
                    value={row.end}
                    problem={problem(entries, `${row.key}.end`)}
                    onChange={(event) => change({ end: event.target.value })}
                  />
                </div>
                <TextArea
                  label="Description"
                  placeholder="What you did there"
                  rows={3}
                  value={row.description}
                  problem={problem(entries, `${row.key}.description`)}
                  onChange={(event) => change({ description: event.target.value })}
                />
                <p className="adm-note">
                  Proof links start with https://, or with / for a page of your site.
                </p>
                <RowList
                  rows={row.evidence}
                  onRows={(evidence) => change({ evidence })}
                  noun="proof link"
                  max={MAX_EVIDENCE}
                  blank={() => ({ key: newKey(), label: "", href: "" })}
                  empty={(proof) => !proof.label && !proof.href}
                >
                  {(proof, changeProof) => (
                    <div className="adm-about-pair">
                      <TextField
                        label="Words to show"
                        placeholder="Words the reader sees"
                        value={proof.label}
                        problem={problem(entries, `${row.key}.evidence.${proof.key}.label`)}
                        onChange={(event) => changeProof({ label: event.target.value })}
                      />
                      <TextField
                        label="Link"
                        placeholder="https://"
                        value={proof.href}
                        problem={problem(entries, `${row.key}.evidence.${proof.key}.href`)}
                        onChange={(event) => changeProof({ href: event.target.value })}
                      />
                    </div>
                  )}
                </RowList>
              </>
            )}
          </RowList>
        </Fold>
      </fieldset>
    </>
  );
}
