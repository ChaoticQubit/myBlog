"use client";

import { type ReactNode, useRef, useState } from "react";
import { CheckField, Field } from "./Field";
import { invariant } from "./lib/invariant";

export type HandleRow = { label: string; url: string };
export type ContactRow = { kind: string; label: string; url: string; public: boolean };

type Keyed<T> = T & { key: number };

function useRows<T>(initial: readonly T[], blank: T, max: number) {
  invariant(initial.length <= max, "more rows than the limit");
  const next = useRef(initial.length + 1);
  const [rows, setRows] = useState<Keyed<T>[]>(() => [
    ...initial.map((row, key) => ({ ...row, key })),
    ...(initial.length < max ? [{ ...blank, key: initial.length }] : []),
  ]);
  return {
    rows,
    full: rows.length >= max,
    add: () =>
      setRows((current) =>
        current.length >= max ? current : [...current, { ...blank, key: next.current++ }],
      ),
    remove: (key: number) => setRows((current) => current.filter((row) => row.key !== key)),
  };
}

function RowActions({ children }: { children: ReactNode }) {
  return <div className="row-actions">{children}</div>;
}

type HandleProps = { initial: readonly HandleRow[]; max: number };

/**
 * The profile handles: links to your accounts elsewhere, shown on the About and Contact pages.
 * Each row names its own two fields, so nothing depends on column position. Add appends a blank
 * row up to the limit, Remove drops one, and a row left blank is ignored by the save.
 */
export function HandleRows({ initial, max }: HandleProps) {
  const { rows, full, add, remove } = useRows(initial, { label: "", url: "" }, max);
  return (
    <div className="row-list">
      {rows.map((row, index) => (
        <fieldset className="row-group" key={row.key}>
          <legend>Handle {index + 1}</legend>
          <div className="row-fields">
            <Field
              label="Text shown on the site"
              hint="The words visitors click, for example GitHub."
            >
              {(control) => (
                <input
                  {...control}
                  name="handleLabel"
                  defaultValue={row.label}
                  maxLength={100}
                  placeholder="GitHub"
                />
              )}
            </Field>
            <Field label="Link" hint="Must start with https://.">
              {(control) => (
                <input
                  {...control}
                  name="handleUrl"
                  type="url"
                  defaultValue={row.url}
                  maxLength={500}
                  placeholder="https://github.com/your-name"
                />
              )}
            </Field>
          </div>
          <RowActions>
            <button type="button" onClick={() => remove(row.key)}>
              Remove handle {index + 1}
            </button>
          </RowActions>
        </fieldset>
      ))}
      <RowActions>
        <button type="button" onClick={add} disabled={full}>
          Add a handle
        </button>
        {full ? <span className="field-hint">At most {max} handles.</span> : null}
      </RowActions>
    </div>
  );
}

type ContactProps = { initial: readonly ContactRow[]; kinds: readonly string[]; max: number };

/**
 * The contact links stored in the database. A link shows on the public Contact page only when
 * Public is ticked. Public is submitted as the row's current position, which is recomputed on
 * every render, so removing a row can never switch another link public.
 */
export function ContactRows({ initial, kinds, max }: ContactProps) {
  const blank: ContactRow = { kind: "web", label: "", url: "", public: false };
  const { rows, full, add, remove } = useRows(initial, blank, max);
  return (
    <div className="row-list">
      {rows.map((row, index) => (
        <fieldset className="row-group" key={row.key}>
          <legend>Contact link {index + 1}</legend>
          <div className="row-fields">
            <Field label="Type" hint="What kind of link this is.">
              {(control) => (
                <select {...control} name="contactKind" defaultValue={row.kind}>
                  {kinds.map((kind) => (
                    <option key={kind} value={kind}>
                      {kind}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field
              label="Text shown on the site"
              hint="The words visitors click, for example GitHub."
            >
              {(control) => (
                <input
                  {...control}
                  name="contactLabel"
                  defaultValue={row.label}
                  maxLength={100}
                  placeholder="GitHub"
                />
              )}
            </Field>
            <Field label="Link" hint="Start with https:// or mailto: for an email address.">
              {(control) => (
                <input
                  {...control}
                  name="contactUrl"
                  defaultValue={row.url}
                  maxLength={500}
                  placeholder="https://github.com/your-name"
                />
              )}
            </Field>
          </div>
          <CheckField
            label="Show on the public Contact page"
            hint="Leave unticked to keep the link private."
          >
            {(control) => (
              <input
                {...control}
                type="checkbox"
                name="contactPublic"
                value={index}
                defaultChecked={row.public}
              />
            )}
          </CheckField>
          <RowActions>
            <button type="button" onClick={() => remove(row.key)}>
              Remove contact link {index + 1}
            </button>
          </RowActions>
        </fieldset>
      ))}
      <RowActions>
        <button type="button" onClick={add} disabled={full}>
          Add a contact link
        </button>
        {full ? <span className="field-hint">At most {max} contact links.</span> : null}
      </RowActions>
    </div>
  );
}
