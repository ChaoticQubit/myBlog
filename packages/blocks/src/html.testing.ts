export type HtmlToken =
  | {
      readonly kind: "open";
      readonly tag: string;
      readonly attrs: Readonly<Record<string, string>>;
    }
  | { readonly kind: "close"; readonly tag: string }
  | { readonly kind: "text"; readonly text: string };

const VOID = new Set(["br", "hr", "img", "input", "link"]);
const PIECE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s=/>]+(?:="[^"]*")?)*)\s*\/?>|[^<]+|</g;
const ATTRIBUTE = /([^\s=/>]+)(?:="([^"]*)")?/g;
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };

export function decode(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot);/g, (_, name: string) => {
    if (name.startsWith("#x")) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return String.fromCodePoint(Number(name.slice(1)));
    return NAMED[name] as string;
  });
}

/** Reads the well formed markup the two renderers write. Void elements get no close token. */
export function tokens(html: string): HtmlToken[] {
  const out: HtmlToken[] = [];
  for (const match of html.matchAll(PIECE)) {
    const [whole, slash, name, rest] = match;
    if (name === undefined) {
      out.push({ kind: "text", text: decode(whole) });
      continue;
    }
    const tag = name.toLowerCase();
    if (slash) {
      out.push({ kind: "close", tag });
      continue;
    }
    const attrs = Object.fromEntries(
      [...(rest ?? "").matchAll(ATTRIBUTE)].map((attribute) => [
        (attribute[1] as string).toLowerCase(),
        decode(attribute[2] ?? ""),
      ]),
    );
    out.push({ kind: "open", tag, attrs });
    if (VOID.has(tag)) continue;
    if (whole.endsWith("/>")) out.push({ kind: "close", tag });
  }
  return out;
}

export function ids(html: string): string[] {
  return tokens(html).flatMap((token) =>
    token.kind === "open" && token.attrs.id !== undefined ? [token.attrs.id] : [],
  );
}

export function isVoid(tag: string): boolean {
  return VOID.has(tag);
}
