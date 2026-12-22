import assert from "node:assert/strict";
import { DocView } from "@myblog/blocks/render";
import type { Body, ViewLink } from "@myblog/site/pages";
import Link from "next/link";

const PRINTABLE = /^(https:|mailto:|\/|#)/i;

export function Anchor({ link, className }: { link: ViewLink; className?: string }) {
  const { href, label } = link;
  assert.match(href, PRINTABLE, `${href} is not a link this site prints`);
  if (href.startsWith("/")) {
    return (
      <Link className={className} href={href}>
        {label}
      </Link>
    );
  }
  return (
    <a
      className={className}
      href={href}
      rel={href.startsWith("https:") ? "noopener noreferrer" : undefined}
    >
      {label}
    </a>
  );
}

export function LinkList({ links }: { links: readonly ViewLink[] }) {
  if (links.length === 0) return null;
  return (
    <ul>
      {links.map((link) => (
        <li key={`${link.href} ${link.label}`}>
          <Anchor link={link} />
        </li>
      ))}
    </ul>
  );
}

export function Document({ body }: { body: Body }) {
  return (
    <DocView
      doc={body.doc}
      outline={body.outline}
      images={body.images}
      highlights={body.highlights}
    />
  );
}

/**
 * Where the comment thread of an article or a project goes. It renders nothing yet.
 */
export function Comments(_: { readonly open: boolean }): null {
  return null;
}

/**
 * Where the contact form goes on the contact page. It renders nothing yet.
 */
export function ContactForm(_: { readonly open: boolean }): null {
  return null;
}
