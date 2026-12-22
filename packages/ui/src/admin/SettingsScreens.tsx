"use client";

import {
  type FormEvent,
  type ReactElement,
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { invariant } from "../lib/invariant";
import type { IconName } from "./AdminFrame";
import {
  Button,
  Row,
  Rows,
  Segmented,
  SelectField,
  Sheet,
  Switch,
  Tag,
  TextArea,
  TextField,
} from "./parts";
import { useSave } from "./useSave";

export type StoredPart<T> =
  | { kind: "ok"; version: string | null; data: T; hidden: boolean }
  | { kind: "broken"; version: string; problems: readonly string[]; defaults: T };
export type FeatureRow = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly needs: readonly string[];
  readonly needsAny: readonly string[];
  readonly empty: boolean;
};
export type Switches = Readonly<Record<string, boolean>>;
export type Identity = {
  readonly name: string;
  readonly origin: string;
  readonly language: string;
  readonly chatOpener: string;
};
export type Design = {
  readonly templateId: string;
  readonly accent: string;
  readonly colorMode: "dark" | "light";
};
export type Accent = { readonly name: string; readonly dark: string; readonly light: string };
export type TemplateChoice = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly accents: readonly Accent[];
};

const LANGUAGES: readonly (readonly [string, string])[] = [
  ["en", "English"],
  ["es", "Spanish"],
  ["fr", "French"],
  ["de", "German"],
  ["pt-BR", "Portuguese (Brazil)"],
  ["hi", "Hindi"],
  ["ja", "Japanese"],
  ["zh-CN", "Chinese (simplified)"],
];

const drawn = (path: string) => (
  <svg className="adm-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d={path} />
  </svg>
);

const ICONS: Readonly<Record<string, IconName | ReactElement>> = {
  writing: "writing",
  unfinished: "notes",
  projects: "projects",
  shelf: "shelf",
  resume: "cv",
  chat: "chat",
  search: "search",
  contact: "mail",
  rss: "rss",
  stats: "stats",
  contact_form: drawn("M4 4h16v16H4zM8 9h8M8 13h8M8 17h4"),
  comments: drawn("M3 4h13v9H9l-4 3v-3H3zM16 9h5v9h-2v3l-4-3h-4v-2"),
  newsletter: drawn("M21 3L3 10l7 3 3 7zM10 13l5-5"),
};

const EMPTY_NOTE = "Nothing to show yet, so its page will be empty.";

export const languageChoice = (tag: string): string =>
  LANGUAGES.some(([known]) => known === tag) ? tag : "other";

/** What is worth saying under one switch: a missing need first, then an empty page. */
export function featureNote(
  row: FeatureRow,
  rows: readonly FeatureRow[],
  values: Switches,
): string | null {
  const titled = (id: string) => {
    const found = rows.find((each) => each.id === id);
    invariant(found, "a feature needs one that is not listed");
    return found.title;
  };
  const all = row.needs.map((id) => ({ id, title: titled(id) }));
  const any = row.needsAny.map((id) => ({ id, title: titled(id) }));
  const off = all.filter(({ id }) => !values[id]);
  const noneOn = any.length > 0 && !any.some(({ id }) => values[id]);
  if (off.length > 0 || noneOn) {
    const missing = off.length > 0 ? off : any;
    const names = missing.map(({ title }) => title).join(off.length > 0 ? " and " : " or ");
    const are = missing.length > 1 ? "which are off" : "which is off";
    const lost = values[row.id] ? " Visitors will not get it." : "";
    return `Needs ${names}, ${are}.${lost}`;
  }
  if (values[row.id] && row.empty) return EMPTY_NOTE;
  return null;
}

/** The design after another template is chosen, and what the owner should know about it. */
export function withTemplate(
  design: Design,
  from: TemplateChoice | undefined,
  to: TemplateChoice,
): { design: Design; note: string | null } {
  const next = { ...design, templateId: to.id };
  const [first] = to.accents;
  if (!first) {
    return { design: next, note: `${to.title} has its own colours, so the accent is not used.` };
  }
  const wanted = design.accent.toLowerCase();
  if (to.accents.some((each) => each.dark === wanted)) {
    return { design: { ...next, accent: wanted }, note: null };
  }
  const had = from?.accents.find((each) => each.dark === wanted)?.name ?? "that colour";
  return {
    design: { ...next, accent: first.dark },
    note: `${to.title} has no ${had}, so it uses ${first.name}.`,
  };
}

const never = () => () => {};

/** False on the server and before the script runs, so nothing typed there can be lost. */
const useReady = () =>
  useSyncExternalStore(
    never,
    () => true,
    () => false,
  );

const keep = <T,>(draft: T): T => draft;

type Saving = {
  readonly status: string;
  readonly problems: ReadonlyMap<string, string>;
  readonly message: string;
  readonly save: () => void;
  readonly overwrite: () => void;
  readonly reload: () => void;
};

const SAVE_SLOT = "adm-save-slot";

/**
 * Where a settings screen says whether its changes are saved. A page hands it to the frame's
 * actions.
 */
export function SaveSlot() {
  return <div id={SAVE_SLOT} className="adm-save" />;
}

export function saveSlot(found: HTMLElement | null): HTMLElement {
  invariant(found, "the page offers no place for the save state");
  return found;
}

function SaveState({ saving }: { saving: Saving }) {
  const { status, message, problems, save, overwrite, reload } = saving;
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(saveSlot(document.getElementById(SAVE_SLOT))), []);
  const described = useId();
  const stopped = status === "conflict" || status === "failed";
  const fieldsAreWrong = [...problems.keys()].some((path) => path !== "");
  const action = (words: string, run: () => void) => (
    <Button aria-describedby={described} onClick={run}>
      {words}
    </Button>
  );
  return (
    <>
      {slot
        ? createPortal(
            <p
              id={described}
              role="status"
              data-status={status}
              className={stopped ? "adm-hidden" : "adm-sm adm-mut"}
            >
              {message}
            </p>,
            slot,
          )
        : null}
      {stopped ? (
        <Sheet pad className="adm-notice">
          <p aria-hidden="true">{message}</p>
          {status === "conflict" ? (
            <div className="adm-notice-actions">
              {action("Reload that version", reload)}
              {action("Overwrite with mine", overwrite)}
            </div>
          ) : null}
          {status === "failed" && !fieldsAreWrong ? (
            <div className="adm-notice-actions">
              {action("Try again", save)}
              {action("Discard mine and reload", reload)}
            </div>
          ) : null}
        </Sheet>
      ) : null}
    </>
  );
}

function Hidden<T>({ saving }: { saving: Saving & { value: T; edit: (value: T) => void } }) {
  const [asked, setAsked] = useState(false);
  if (asked && saving.status === "saved") return null;
  return (
    <Sheet pad className="adm-notice">
      <p>These are stored as private, so they cannot go live.</p>
      <Button
        onClick={() => {
          setAsked(true);
          saving.edit(saving.value);
          saving.save();
        }}
      >
        Save them as public
      </Button>
    </Sheet>
  );
}

export function FeaturesForm({
  rows,
  values,
  version,
  hidden,
}: {
  rows: readonly FeatureRow[];
  values: Switches;
  version: string | null;
  hidden: boolean;
}) {
  const ready = useReady();
  const saving = useSave<Switches>({
    url: "/settings/save/features",
    value: values,
    version,
    adopt: keep,
  });
  return (
    <>
      <SaveState saving={saving} />
      {hidden ? <Hidden saving={saving} /> : null}
      <Sheet className="adm-features">
        <Rows pairs>
          {rows.map((row) => {
            const on = saving.value[row.id] === true;
            const note = featureNote(row, rows, saving.value);
            const empty = note === EMPTY_NOTE;
            const problem = saving.problems.get(`features.${row.id}`);
            const id = `feature-${row.id}`;
            return (
              <Row
                key={row.id}
                icon={ICONS[row.id]}
                lit={on}
                title={
                  <>
                    {row.title}
                    {empty ? (
                      <span aria-hidden="true">
                        {" "}
                        <Tag state="off">Empty page</Tag>
                      </span>
                    ) : null}
                  </>
                }
                note={
                  <>
                    <span id={`${id}-about`}>{row.description}</span>
                    {note ? (
                      <span id={`${id}-note`} className={empty ? "adm-hidden" : "adm-need"}>
                        {note}
                      </span>
                    ) : null}
                    {problem ? <span className="adm-need">{problem}</span> : null}
                  </>
                }
              >
                <span className="adm-state">{on ? "On" : "Off"}</span>
                <Switch
                  label={row.title}
                  describedBy={`${id}-about${note ? ` ${id}-note` : ""}`}
                  checked={on}
                  disabled={!ready}
                  onChange={(next) => {
                    saving.edit({ ...saving.value, [row.id]: next });
                    saving.save();
                  }}
                />
              </Row>
            );
          })}
        </Rows>
      </Sheet>
    </>
  );
}

export function SiteForm({
  values,
  version,
  hidden,
}: {
  values: Identity;
  version: string | null;
  hidden: boolean;
}) {
  const ready = useReady();
  const saving = useSave<Identity>({
    url: "/settings/save/identity",
    value: values,
    version,
    adopt: keep,
  });
  const [typed, setTyped] = useState(languageChoice(values.language) === "other");
  const { value, problems } = saving;
  const change = (part: Partial<Identity>) => saving.edit({ ...value, ...part });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    saving.save();
  };
  return (
    <>
      <SaveState saving={saving} />
      {hidden ? <Hidden saving={saving} /> : null}
      <form onSubmit={submit} noValidate>
        <Sheet pad className="adm-form">
          <TextField
            id="site-origin"
            aria-invalid={false}
            label="Site address"
            hint="Where visitors find the site, such as https://example.com."
            problem={problems.get("origin")}
            type="url"
            disabled={!ready}
            value={value.origin}
            onChange={(event) => change({ origin: event.target.value })}
          />
          <TextField
            id="site-name"
            aria-invalid={false}
            label="Site name"
            problem={problems.get("name")}
            disabled={!ready}
            value={value.name}
            onChange={(event) => change({ name: event.target.value })}
          />
          <SelectField
            id="site-language"
            aria-invalid={false}
            label="Language"
            problem={typed ? undefined : problems.get("language")}
            options={[
              ...LANGUAGES.map(([tag, name]) => ({ value: tag, label: name })),
              { value: "other", label: "Another language" },
            ]}
            disabled={!ready}
            value={typed ? "other" : value.language}
            onChange={(event) => {
              const chosen = event.target.value;
              setTyped(chosen === "other");
              if (chosen !== "other") change({ language: chosen });
            }}
          />
          {typed ? (
            <TextField
              id="site-language-tag"
              aria-invalid={false}
              label="Language tag"
              hint="For example nl, sv or en-GB."
              problem={problems.get("language")}
              disabled={!ready}
              value={value.language}
              onChange={(event) => change({ language: event.target.value })}
            />
          ) : null}
          <TextArea
            id="site-opener"
            aria-invalid={false}
            label="First line of the chat"
            hint="What the chat says before a visitor types."
            problem={problems.get("chatOpener")}
            rows={3}
            disabled={!ready}
            value={value.chatOpener}
            onChange={(event) => change({ chatOpener: event.target.value })}
          />
        </Sheet>
      </form>
    </>
  );
}

const LOOKS = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
] as const;

export function DesignForm({
  choices,
  values,
  version,
  hidden,
}: {
  choices: readonly TemplateChoice[];
  values: Design;
  version: string | null;
  hidden: boolean;
}) {
  const ready = useReady();
  const inUse = choices.find((each) => each.id === values.templateId);
  invariant(inUse, "the template in use is not offered");
  const stored = values.accent.toLowerCase();
  const known = inUse.accents.find((each) => each.dark === stored);
  const [first] = inUse.accents;
  const shown = known || !first ? values : { ...values, accent: first.dark };
  const saving = useSave<Design>({
    url: "/settings/save/design",
    value: shown,
    version,
    adopt: keep,
  });
  const [note, setNote] = useState(
    shown === values
      ? null
      : `The stored colour is not one of this template's, so visitors get ${first?.name}.`,
  );
  const { value, problems } = saving;
  const template = choices.find((each) => each.id === value.templateId);
  const choose = (design: Design) => {
    saving.edit(design);
    saving.save();
  };
  return (
    <>
      <SaveState saving={saving} />
      {hidden ? <Hidden saving={saving} /> : null}
      <div className="adm-design">
        <Sheet pad className="adm-controls">
          <fieldset disabled={!ready}>
            <legend>Template</legend>
            <div className="adm-choices">
              {choices.map((each) => (
                <label key={each.id} className="adm-template">
                  <input
                    type="radio"
                    name="template"
                    checked={value.templateId === each.id}
                    onChange={() => {
                      const next = withTemplate(value, template, each);
                      setNote(next.note);
                      choose(next.design);
                    }}
                  />
                  <span className="adm-sketch" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span>
                    <strong>{each.title}</strong>
                    <small>{each.description}</small>
                  </span>
                </label>
              ))}
            </div>
            {problems.has("templateId") ? (
              <p className="adm-note" data-problem>
                {problems.get("templateId")}
              </p>
            ) : null}
          </fieldset>
          <fieldset disabled={!ready}>
            <legend>Accent colour</legend>
            <div className="adm-swatches">
              {template?.accents.map((accent) => (
                <label
                  key={accent.dark}
                  className="adm-swatch"
                  title={accent.name}
                  style={{ background: accent.light }}
                >
                  <input
                    type="radio"
                    name="accent"
                    aria-label={accent.name}
                    checked={value.accent.toLowerCase() === accent.dark}
                    onChange={() => {
                      setNote(null);
                      choose({ ...value, accent: accent.dark });
                    }}
                  />
                </label>
              ))}
            </div>
            <p className="adm-note" aria-live="polite">
              {note}
            </p>
            {problems.has("accent") ? (
              <p className="adm-note" data-problem>
                {problems.get("accent")}
              </p>
            ) : null}
          </fieldset>
          <fieldset disabled={!ready}>
            <legend>First look</legend>
            <div className="adm-look">
              <Segmented
                label="First look"
                options={LOOKS}
                value={value.colorMode}
                onChange={(colorMode) => choose({ ...value, colorMode })}
              />
            </div>
            <p className="adm-note">Visitors can still switch.</p>
          </fieldset>
        </Sheet>
      </div>
    </>
  );
}

export function BrokenSettings({
  part,
  what,
  version,
  problems,
  defaults,
}: {
  part: string;
  what: string;
  version: string;
  problems: readonly string[];
  defaults: unknown;
}) {
  const ready = useReady();
  const saving = useSave<unknown>({
    url: `/settings/save/${part}`,
    value: defaults,
    version,
    adopt: keep,
  });
  const [asked, setAsked] = useState(false);
  const done = asked && saving.status === "saved";

  useEffect(() => {
    if (done) window.location.reload();
  }, [done]);

  return (
    <>
      <Sheet pad className="adm-notice">
        <p>
          <strong>{what} cannot be read.</strong>
        </p>
        <ul>
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
        <p>Nothing changes until you choose. The defaults replace what is stored for this part.</p>
        <Button
          disabled={!ready}
          onClick={() => {
            setAsked(true);
            saving.edit(defaults);
            saving.save();
          }}
        >
          Put back the defaults
        </Button>
      </Sheet>
      {asked ? <SaveState saving={saving} /> : null}
    </>
  );
}
