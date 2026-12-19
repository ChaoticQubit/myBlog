const SKIPPED_TYPES = new Set(["hidden", "submit", "button", "reset", "image"]);
const PLACEHOLDER_TYPES = new Set(["", "text", "url", "search", "email", "tel", "password"]);
const CONTROL = /<(input|select|textarea)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const LABEL = /<label((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/label>/g;
const ATTRIBUTE = /([a-zA-Z][\w:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;

function attributes(source: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of source.matchAll(ATTRIBUTE)) {
    found.set((match[1] ?? "").toLowerCase(), match[2] ?? match[3] ?? "");
  }
  return found;
}

function visibleText(markup: string): string {
  return markup
    .replace(/<input[^>]*>/g, "")
    .replace(/<[^>]*>/g, "")
    .trim();
}

/**
 * Lists the controls in rendered HTML that a first-time owner could not understand: a control
 * with no id, no label tied to it by for and id, an empty label, a text field with no
 * placeholder, or an aria-describedby pointing at an id that is not there. Hidden inputs and
 * buttons are skipped. One helper serves the render tests and the browser tests.
 */
export function unlabelledControls(html: string): string[] {
  const labelled = new Set<string>();
  for (const match of html.matchAll(LABEL)) {
    const target = attributes(match[1] ?? "").get("for");
    if (target !== undefined && target !== "" && visibleText(match[2] ?? "") !== "") {
      labelled.add(target);
    }
  }
  const ids = new Set<string>();
  for (const match of html.matchAll(/\sid="([^"]*)"/g)) ids.add(match[1] ?? "");
  const problems: string[] = [];
  for (const match of html.matchAll(CONTROL)) {
    const tag = match[1] ?? "";
    const attrs = attributes(match[2] ?? "");
    const type = (attrs.get("type") ?? "").toLowerCase();
    if (tag === "input" && SKIPPED_TYPES.has(type)) continue;
    const name = `${tag}[name=${attrs.get("name") ?? ""}]`;
    const id = attrs.get("id") ?? "";
    if (id === "") problems.push(`${name}: no id`);
    else if (!labelled.has(id)) problems.push(`${name}: no visible label tied by for and id`);
    const wantsPlaceholder = tag === "textarea" || (tag === "input" && PLACEHOLDER_TYPES.has(type));
    if (wantsPlaceholder && (attrs.get("placeholder") ?? "") === "") {
      problems.push(`${name}: no placeholder`);
    }
    for (const target of (attrs.get("aria-describedby") ?? "").split(/\s+/)) {
      if (target !== "" && !ids.has(target)) problems.push(`${name}: hint ${target} is missing`);
    }
  }
  return problems;
}
