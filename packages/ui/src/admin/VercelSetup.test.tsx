import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { type KeyItem, KeyList, PLAIN } from "./VercelSetup";

const item = (name: string, status: KeyItem["status"]): KeyItem => ({
  name,
  secret: false,
  status,
  reason: null,
});

describe("what will be sent", () => {
  test("is named in plain words with the technical name beside it", () => {
    const html = renderToStaticMarkup(<KeyList items={[item("ANTHROPIC_API_KEY", "send")]} />);
    expect(html).toContain("<b>Chat key</b><code>ANTHROPIC_API_KEY</code>");
    expect(html).not.toContain("<details");
  });

  test("folds away the lines that have nothing to send", () => {
    const items = [item("MYBLOG_SITE", "send"), item("PERSONA_MODEL", "absent")];
    const [shown, folded] = renderToStaticMarkup(<KeyList items={items} />).split("<details");
    expect(shown).toContain(PLAIN.MYBLOG_SITE);
    expect(shown).not.toContain("PERSONA_MODEL");
    expect(folded).toContain("<summary>1 with nothing to send</summary>");
    expect(folded).toContain("PERSONA_MODEL");
  });
});
