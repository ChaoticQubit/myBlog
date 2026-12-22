"use client";

import { type FormEvent, type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { invariant } from "../lib/invariant";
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

const ICONS: Readonly<Record<string, string>> = {
  writing: "M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3",
  unfinished: "M6 3h9l4 4v14H6zM14 3v5h5M9 13h6M9 17h4",
  projects: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9",
  shelf: "M5 4h4v16H5zM10 4h4v16h-4zM16 5l3-1 3 15-3 1z",
  resume: "M6 3h12v18H6zM9 8h6M9 12h6M9 16h3",
  chat: "M4 5h16v11H10l-5 4v-4H4z",
  search: "M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l4 4",
  contact: "M4 6h16v12H4zM4 7l8 6 8-6",
  contact_form: "M4 4h16v16H4zM8 9h8M8 13h8M8 17h4",
  rss: "M5 19h.01M5 12a7 7 0 017 7M5 5a14 14 0 0114 14",
  stats: "M5 20V11M12 20V4M19 20v-6",
  comments: "M3 4h13v9H9l-4 3v-3H3zM16 9h5v9h-2v3l-4-3h-4v-2",
  newsletter: "M21 3L3 10l7 3 3 7zM10 13l5-5",
};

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
  if (values[row.id] && row.empty) return "Nothing to show yet, so its page will be empty.";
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

function SaveState({ saving }: { saving: Saving }) {
  const { status, message, problems, save, overwrite, reload } = saving;
  const fieldsAreWrong = [...problems.keys()].some((path) => path !== "");
  return (
    <div className="adm-save" data-status={status}>
      <p role="status">{message}</p>
      {status === "conflict" ? (
        <p className="adm-save-actions">
          <button type="button" onClick={reload}>
            Reload that version
          </button>
          <button type="button" onClick={overwrite}>
            Overwrite with mine
          </button>
        </p>
      ) : null}
      {status === "failed" && !fieldsAreWrong ? (
        <p className="adm-save-actions">
          <button type="button" onClick={save}>
            Try again
          </button>
          <button type="button" onClick={reload}>
            Discard mine and reload
          </button>
        </p>
      ) : null}
    </div>
  );
}

function Hidden<T>({ saving }: { saving: Saving & { value: T; edit: (value: T) => void } }) {
  const [asked, setAsked] = useState(false);
  if (asked && saving.status === "saved") return null;
  return (
    <div className="adm-notice">
      <p>These are stored as private, so they cannot go live.</p>
      <button
        type="button"
        onClick={() => {
          setAsked(true);
          saving.edit(saving.value);
          saving.save();
        }}
      >
        Save them as public
      </button>
    </div>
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
      <div className="adm-sheet">
        <ul className="adm-switches">
          {rows.map((row) => {
            const on = saving.value[row.id] === true;
            const note = featureNote(row, rows, saving.value);
            const problem = saving.problems.get(`features.${row.id}`);
            const id = `feature-${row.id}`;
            return (
              <li key={row.id}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-labelledby={`${id}-title`}
                  aria-describedby={`${id}-about${note ? ` ${id}-note` : ""}`}
                  disabled={!ready}
                  onClick={() => {
                    saving.edit({ ...saving.value, [row.id]: !on });
                    saving.save();
                  }}
                >
                  <span className="adm-tile">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d={ICONS[row.id]} />
                    </svg>
                  </span>
                  <span className="adm-switch-words">
                    <span id={`${id}-title`} className="adm-switch-title">
                      {row.title}
                    </span>
                    <span id={`${id}-about`}>{row.description}</span>
                    {note ? (
                      <span id={`${id}-note`} className="adm-switch-note">
                        {note}
                      </span>
                    ) : null}
                    {problem ? <span className="adm-problem">{problem}</span> : null}
                  </span>
                  <span className="adm-switch-state" aria-hidden="true">
                    {on ? "On" : "Off"}
                  </span>
                  <span className="adm-track" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}

function Field({
  id,
  label,
  hint,
  problem,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  problem: string | undefined;
  children: (props: {
    id: string;
    "aria-invalid": boolean;
    "aria-describedby": string | undefined;
  }) => ReactNode;
}) {
  const described = [hint ? `${id}-hint` : "", problem ? `${id}-problem` : ""].join(" ").trim();
  return (
    <div className="adm-field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        "aria-invalid": problem !== undefined,
        "aria-describedby": described || undefined,
      })}
      {hint ? (
        <p id={`${id}-hint`} className="adm-hint">
          {hint}
        </p>
      ) : null}
      {problem ? (
        <p id={`${id}-problem`} className="adm-problem">
          {problem}
        </p>
      ) : null}
    </div>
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
      <form className="adm-panel adm-form" onSubmit={submit} noValidate>
        <Field
          id="site-origin"
          label="Site address"
          hint="Where visitors find the site, such as https://example.com."
          problem={problems.get("origin")}
        >
          {(props) => (
            <input
              {...props}
              type="url"
              disabled={!ready}
              value={value.origin}
              onChange={(event) => change({ origin: event.target.value })}
            />
          )}
        </Field>
        <Field id="site-name" label="Site name" problem={problems.get("name")}>
          {(props) => (
            <input
              {...props}
              disabled={!ready}
              value={value.name}
              onChange={(event) => change({ name: event.target.value })}
            />
          )}
        </Field>
        <Field
          id="site-language"
          label="Language"
          problem={typed ? undefined : problems.get("language")}
        >
          {(props) => (
            <select
              {...props}
              disabled={!ready}
              value={typed ? "other" : value.language}
              onChange={(event) => {
                const chosen = event.target.value;
                setTyped(chosen === "other");
                if (chosen !== "other") change({ language: chosen });
              }}
            >
              {LANGUAGES.map(([tag, name]) => (
                <option key={tag} value={tag}>
                  {name}
                </option>
              ))}
              <option value="other">Another language</option>
            </select>
          )}
        </Field>
        {typed ? (
          <Field
            id="site-language-tag"
            label="Language tag"
            hint="For example nl, sv or en-GB."
            problem={problems.get("language")}
          >
            {(props) => (
              <input
                {...props}
                disabled={!ready}
                value={value.language}
                onChange={(event) => change({ language: event.target.value })}
              />
            )}
          </Field>
        ) : null}
        <Field
          id="site-opener"
          label="First line of the chat"
          hint="What the chat says before a visitor types."
          problem={problems.get("chatOpener")}
        >
          {(props) => (
            <textarea
              {...props}
              rows={3}
              disabled={!ready}
              value={value.chatOpener}
              onChange={(event) => change({ chatOpener: event.target.value })}
            />
          )}
        </Field>
      </form>
    </>
  );
}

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
  const chosen = template?.accents.find((each) => each.dark === value.accent.toLowerCase());
  const choose = (design: Design) => {
    saving.edit(design);
    saving.save();
  };
  return (
    <>
      <SaveState saving={saving} />
      {hidden ? <Hidden saving={saving} /> : null}
      <div className="adm-design">
        <div className="adm-panel">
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
              <p className="adm-problem">{problems.get("templateId")}</p>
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
                  style={{
                    background: `linear-gradient(90deg, ${accent.dark} 50%, ${accent.light} 50%)`,
                  }}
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
            {chosen ? (
              <p className="adm-hint">{chosen.name}. Left half in dark, right half in light.</p>
            ) : null}
            <p className="adm-hint" aria-live="polite">
              {note}
            </p>
            {problems.has("accent") ? (
              <p className="adm-problem">{problems.get("accent")}</p>
            ) : null}
          </fieldset>
          <fieldset disabled={!ready}>
            <legend>First look</legend>
            <div className="adm-modes">
              {(["dark", "light"] as const).map((mode) => (
                <label key={mode}>
                  <input
                    type="radio"
                    name="mode"
                    checked={value.colorMode === mode}
                    onChange={() => choose({ ...value, colorMode: mode })}
                  />
                  {mode === "dark" ? "Dark" : "Light"}
                </label>
              ))}
            </div>
            <p className="adm-hint">Visitors can still switch.</p>
          </fieldset>
        </div>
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
      <div className="adm-notice" data-broken>
        <p>
          <strong>{what} cannot be read.</strong>
        </p>
        <ul>
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
        <p>Nothing changes until you choose. The defaults replace what is stored for this part.</p>
        <button
          type="button"
          disabled={!ready}
          onClick={() => {
            setAsked(true);
            saving.edit(defaults);
            saving.save();
          }}
        >
          Put back the defaults
        </button>
      </div>
      {asked ? <SaveState saving={saving} /> : null}
    </>
  );
}
