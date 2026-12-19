import { loadProfile } from "@myblog/content/about";
import { TargetForm } from "@myblog/ui/TargetForm";
import {
  CONTACT_KINDS,
  type ContactLink,
  contentRoot,
  fileToken,
  profilePath,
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

async function loadContacts(): Promise<{ links: ContactLink[]; error?: string }> {
  try {
    return { links: await readContactLinks(connectResolved(resolveTarget())) };
  } catch (error) {
    return { links: [], error: error instanceof Error ? error.message : "unknown error" };
  }
}

export default async function ProfilePage() {
  const displayed = currentTarget();
  let loaded: ReturnType<typeof loadProfile> | undefined;
  let fileError = "";
  const root = contentRoot();
  try {
    loaded = loadProfile({ root, env: {} });
  } catch (error) {
    fileError = error instanceof Error ? error.message : "unknown error";
  }
  const token = fileToken(profilePath(root));
  const contacts = displayed === "invalid" ? { links: [] } : await loadContacts();
  const handles = padded(loaded?.handles ?? [], HANDLE_ROWS, { label: "", url: "" });
  const links = padded(contacts.links, CONTACT_ROWS, {
    kind: "web",
    label: "",
    url: "",
    public: false,
  } satisfies ContactLink);
  return (
    <PageFrame>
      <section>
        <h1>Profile</h1>
        {fileError === "" ? null : <p role="alert">{fileError}</p>}
        {"error" in contacts && contacts.error ? <p role="alert">{contacts.error}</p> : null}
        <TargetForm action="/profile/save" displayedTarget={displayed}>
          <input type="hidden" name="token" value={token} />
          <p>
            <label>
              Name <input name="name" defaultValue={loaded?.name ?? ""} maxLength={100} required />
            </label>
          </p>
          <p>
            <label>
              Short bio{" "}
              <textarea name="shortBio" defaultValue={loaded?.shortBio ?? ""} maxLength={300} />
            </label>
          </p>
          <p>
            <label>
              Long bio{" "}
              <textarea name="longBio" defaultValue={loaded?.longBio ?? ""} maxLength={4000} />
            </label>
          </p>
          <p>
            <label>
              Body <textarea name="body" defaultValue={loaded?.body ?? ""} rows={8} />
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
          <fieldset>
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
          <button type="submit">Save</button>
        </TargetForm>
      </section>
    </PageFrame>
  );
}
