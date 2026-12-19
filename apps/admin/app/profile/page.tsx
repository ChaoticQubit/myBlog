import { AdminNotice, PageIntro } from "@myblog/ui/PageIntro";
import { ProfileForm } from "@myblog/ui/ProfileForm";
import { readNotice } from "../../lib/notice.ts";
import {
  CONTACT_KINDS,
  type ContactLink,
  contentRoot,
  inspectProfile,
  linksToken,
  MAX_CONTACT_LINKS,
  readContactLinks,
} from "../../lib/profile.ts";
import { connectResolved, currentTarget, resolveTarget } from "../../lib/target.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

const MAX_HANDLES = 10;
const INTRO =
  "Your name, bios, handles and contact links. They show on the public home, About and Contact pages.";

type Contacts = { links: ContactLink[]; token: string } | { error: string };

async function loadContacts(): Promise<Contacts> {
  try {
    const links = await readContactLinks(connectResolved(resolveTarget()));
    return { links, token: linksToken(links) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "unknown error" };
  }
}

export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[]; detail?: string | string[] }>;
}) {
  const notice = readNotice(await searchParams);
  const displayed = currentTarget();
  const state = inspectProfile(contentRoot());
  if (state.state === "unreadable") {
    return (
      <PageFrame>
        <section>
          <h1>Profile</h1>
          <PageIntro>{INTRO}</PageIntro>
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
  return (
    <PageFrame>
      <section>
        <h1>Profile</h1>
        <PageIntro>{INTRO}</PageIntro>
        {notice ? <AdminNotice testId="notice">{notice}</AdminNotice> : null}
        {"error" in contacts ? (
          <p role="alert">
            Contact links could not be read, so they are not editable: {contacts.error}
          </p>
        ) : null}
        <ProfileForm
          displayedTarget={displayed}
          token={state.token}
          values={{
            name: loaded.name ?? "",
            shortBio: loaded.shortBio ?? "",
            longBio: loaded.longBio ?? "",
            body: loaded.body ?? "",
            handles: loaded.handles,
          }}
          {...("links" in contacts
            ? { contacts: { rows: contacts.links, token: contacts.token, kinds: CONTACT_KINDS } }
            : {})}
          limits={{ handles: MAX_HANDLES, contacts: MAX_CONTACT_LINKS }}
        />
      </section>
    </PageFrame>
  );
}
