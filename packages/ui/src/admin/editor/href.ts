import { Plugin } from "@tiptap/pm/state";

const SITE = "https://site.invalid";
const ANCHOR = /^#[\p{L}\p{N}-]{1,100}$/u;

function parsed(href: string, base?: string): URL | null {
  try {
    return new URL(href, base);
  } catch {
    return null;
  }
}

/**
 * Whether a document may link there, by the same rule as the server's `isSafeHref`:
 * a web or mail address without credentials, a page of this site or a heading here.
 */
export function linkable(href: string): boolean {
  if (/[\p{Cc}\\]/u.test(href)) return false;
  if (href.startsWith("#")) return ANCHOR.test(href);
  if (href.startsWith("/")) {
    return !href.startsWith("//") && parsed(href, SITE)?.origin === SITE;
  }
  if (!/^(https?:\/\/|mailto:)/i.test(href)) return false;
  const url = parsed(href);
  return url !== null && url.username === "" && url.password === "";
}

/**
 * Takes off any link a document may not hold, however it got in: the link extension turns an
 * address pasted over words into a link without asking the rule above.
 */
export const onlyLinkable = new Plugin({
  appendTransaction: (transactions, _, state) => {
    if (!transactions.some((tr) => tr.docChanged)) return null;
    const { tr } = state;
    state.doc.descendants((node, pos) => {
      for (const mark of node.marks) {
        if (mark.type.name === "link" && !linkable(String(mark.attrs.href))) {
          tr.removeMark(pos, pos + node.nodeSize, mark);
        }
      }
    });
    return tr.docChanged ? tr : null;
  },
});
