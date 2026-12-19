import assert from "node:assert/strict";
import type { Handle, Profile } from "@myblog/content/about";
import type { ContactLink } from "../lib/contact-links";

const ALLOWED_HREF = /^(https:\/\/|mailto:)[^\s]+$/;
const PARAGRAPH_BREAK = /\r?\n\s*\r?\n/;

export function hasAbout(profile: Profile): boolean {
  return profile.name !== undefined;
}

export function hasContact(profile: Profile, links: readonly ContactLink[]): boolean {
  return profile.handles.length > 0 || links.length > 0;
}

function Anchor({ label, url }: Handle) {
  assert(ALLOWED_HREF.test(url), "link must be an https or mailto URL");
  const external = url.startsWith("https://");
  return (
    <a href={url} {...(external ? { rel: "noopener noreferrer" } : {})}>
      {label}
    </a>
  );
}

function LinkList({ items }: { items: readonly Handle[] }) {
  return (
    <ul>
      {items.map((item) => (
        <li key={`${item.label}\n${item.url}`}>
          <Anchor label={item.label} url={item.url} />
        </li>
      ))}
    </ul>
  );
}

/**
 * The about page. Each part renders only when the owner supplied it: the
 * short bio, the long bio paragraphs, the Markdown body and the handles.
 */
export function AboutView({ profile, html }: { profile: Profile; html: string }) {
  const paragraphs = (profile.longBio ?? "").split(PARAGRAPH_BREAK).filter((p) => p.trim() !== "");
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">{profile.name}</h1>
        {profile.shortBio ? <p className="reading-summary">{profile.shortBio}</p> : null}
      </header>
      <div className="reading-layout reading-solo">
        <div className="reading-body prose">
          {paragraphs.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
          {html === "" ? null : <div dangerouslySetInnerHTML={{ __html: html }} />}
          {profile.handles.length > 0 ? (
            <>
              <h2>Elsewhere</h2>
              <LinkList items={profile.handles} />
            </>
          ) : null}
        </div>
      </div>
    </article>
  );
}

/**
 * The contact page. The database links and the profile handles each get a
 * list only when they hold something.
 */
export function ContactView({
  handles,
  links,
}: {
  handles: readonly Handle[];
  links: readonly ContactLink[];
}) {
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">Contact</h1>
      </header>
      <div className="reading-layout reading-solo">
        <div className="reading-body prose">
          {links.length > 0 ? <LinkList items={links} /> : null}
          {handles.length > 0 ? (
            <>
              {links.length > 0 ? <h2>Elsewhere</h2> : null}
              <LinkList items={handles} />
            </>
          ) : null}
        </div>
      </div>
    </article>
  );
}
