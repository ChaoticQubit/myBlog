import { TargetForm } from "@myblog/ui/TargetForm";
import {
  CONTACT_KINDS,
  type ContactLink,
  contentRoot,
  inspectProfile,
  linksToken,
  readContactLinks,
} from "../../lib/profile.ts";
import { connectResolved, currentTarget, resolveTarget } from "../../lib/target.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

const HANDLE_ROWS = 10;
const CONTACT_ROWS = 8;

function padded<T>(rows: readonly T[], size: number, blank: T): (T & { slot: string })[] {
  return [...rows, ...Array.from({ length: Math.max(0, size - rows.length) }, () => blank)].map(
    (row, index) => ({ ...row, slot: `slot-${index}` }),
  );
}

type Contacts = { links: ContactLink[]; token: string } | { error: string };

async function loadContacts(): Promise<Contacts> {
  try {
    const links = await readContactLinks(connectResolved(resolveTarget()));
    return { links, token: linksToken(links) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "unknown error" };
  }
}

export default async function ProfilePage() {
  const displayed = currentTarget();
  const state = inspectProfile(contentRoot());
  if (state.state === "unreadable") {
    return (
      <PageFrame>
        <section>
          <h1>Profile</h1>
          <p role="alert">
            content/about.md cannot be loaded, so it is not editable here. Fix it by hand first:{" "}
            {state.error}
          </p>
        </section>
      </PageFrame>
    );
  }
  const loaded = state.profile;
  const contacts: Contacts =
    displayed === "invalid" ? { error: "the admin target is invalid" } : await loadContacts();
  const handles = padded(loaded.handles, HANDLE_ROWS, { label: "", url: "" });
  const links =
    "links" in contacts
      ? padded(contacts.links, CONTACT_ROWS, {
          kind: "web",
          label: "",
          url: "",
          public: false,
        } satisfies ContactLink)
      : [];
  return (
    <PageFrame>
      <section>
        <h1>Profile</h1>
        {"error" in contacts ? (
          <p role="alert">
            Contact links could not be read, so they are not editable: {contacts.error}
          </p>
        ) : null}
        <TargetForm action="/profile/save" displayedTarget={displayed}>
          <input type="hidden" name="token" value={state.token} />
          <p>
            <label>
              Name <input name="name" defaultValue={loaded.name ?? ""} maxLength={100} required />
            </label>
          </p>
          <p>
            <label>
              Short bio{" "}
              <textarea name="shortBio" defaultValue={loaded.shortBio ?? ""} maxLength={300} />
            </label>
          </p>
          <p>
            <label>
              Long bio{" "}
              <textarea name="longBio" defaultValue={loaded.longBio ?? ""} maxLength={4000} />
            </label>
          </p>
          <p>
            <label>
              Body <textarea name="body" defaultValue={loaded.body ?? ""} rows={8} />
            </label>
          </p>
          <fieldset>
            <legend>Handles</legend>
            {handles.map((handle, index) => (
              <p key={handle.slot}>
                <input
                  name="handleLabel"
                  defaultValue={handle.label}
                  maxLength={100}
                  aria-label={`Handle ${index + 1} label`}
                />
                <input
                  name="handleUrl"
                  defaultValue={handle.url}
                  maxLength={500}
                  aria-label={`Handle ${index + 1} url`}
                />
              </p>
            ))}
          </fieldset>
          {"links" in contacts ? (
            <fieldset>
              <input type="hidden" name="linksToken" value={contacts.token} />
              <legend>Contact links</legend>
              {links.map((link, index) => (
                <p key={link.slot}>
                  <select
                    name="contactKind"
                    defaultValue={link.kind}
                    aria-label={`Contact ${index + 1} kind`}
                  >
                    {CONTACT_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {kind}
                      </option>
                    ))}
                  </select>
                  <input
                    name="contactLabel"
                    defaultValue={link.label}
                    maxLength={100}
                    aria-label={`Contact ${index + 1} label`}
                  />
                  <input
                    name="contactUrl"
                    defaultValue={link.url}
                    maxLength={500}
                    aria-label={`Contact ${index + 1} url`}
                  />
                  <label>
                    <input
                      type="checkbox"
                      name="contactPublic"
                      value={index}
                      defaultChecked={link.public}
                    />{" "}
                    Public
                  </label>
                </p>
              ))}
            </fieldset>
          ) : null}
          <button type="submit">Save</button>
        </TargetForm>
      </section>
    </PageFrame>
  );
}
