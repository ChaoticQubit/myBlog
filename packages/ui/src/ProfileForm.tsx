import { Field } from "./Field";
import { type ContactRow, ContactRows, type HandleRow, HandleRows } from "./ProfileRows";
import type { AdminState } from "./TargetForm";
import { TargetForm } from "./TargetForm";

export type ProfileValues = {
  name: string;
  shortBio: string;
  longBio: string;
  body: string;
  handles: readonly HandleRow[];
};

type Props = {
  displayedTarget: AdminState;
  token: string;
  values: ProfileValues;
  contacts?: { rows: readonly ContactRow[]; token: string; kinds: readonly string[] };
  limits: { handles: number; contacts: number };
};

/**
 * The profile form. Every field has a visible label, an example and a one-line hint saying what
 * it is and where it shows. The contact links appear only when the database could be read.
 */
export function ProfileForm({ displayedTarget, token, values, contacts, limits }: Props) {
  return (
    <TargetForm action="/profile/save" displayedTarget={displayedTarget} className="profile-form">
      <input type="hidden" name="token" value={token} />
      <Field label="Name" hint="Shown as the title of the home page and the About page.">
        {(control) => (
          <input
            {...control}
            name="name"
            defaultValue={values.name}
            maxLength={100}
            required
            placeholder="Your full name"
          />
        )}
      </Field>
      <Field
        label="Short bio"
        hint="One or two sentences, at most 300 characters. Shown under your name on the home page and the About page."
      >
        {(control) => (
          <textarea
            {...control}
            name="shortBio"
            defaultValue={values.shortBio}
            maxLength={300}
            rows={3}
            placeholder="I build small tools and write about how they work."
          />
        )}
      </Field>
      <Field
        label="Long bio"
        hint="A few paragraphs, at most 4000 characters. Separate paragraphs with a blank line. Shown as paragraphs on the About page."
      >
        {(control) => (
          <textarea
            {...control}
            name="longBio"
            defaultValue={values.longBio}
            maxLength={4000}
            rows={6}
            placeholder="Write a paragraph about your background, then a blank line, then another."
          />
        )}
      </Field>
      <Field
        label="Page body"
        hint="Optional extra text for the About page, written in Markdown (## for a heading, - for a list)."
      >
        {(control) => (
          <textarea
            {...control}
            name="body"
            defaultValue={values.body}
            rows={8}
            placeholder="## What I am working on"
          />
        )}
      </Field>
      <fieldset>
        <legend>Handles</legend>
        <p className="field-hint">
          Links to your accounts on other sites. They are listed under Elsewhere on the About page
          and on the Contact page. A handle left empty is ignored.
        </p>
        <HandleRows initial={values.handles} max={limits.handles} />
      </fieldset>
      {contacts ? (
        <fieldset>
          <input type="hidden" name="linksToken" value={contacts.token} />
          <legend>Contact links</legend>
          <p className="field-hint">
            Ways to reach you. Only the links you tick to show publicly appear on the Contact page;
            a link left empty is ignored.
          </p>
          <ContactRows initial={contacts.rows} kinds={contacts.kinds} max={limits.contacts} />
        </fieldset>
      ) : null}
      <button type="submit">Save profile</button>
    </TargetForm>
  );
}
