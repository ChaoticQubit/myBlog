import * as fc from "fast-check";

const text = fc.string({ unit: "grapheme", minLength: 1, maxLength: 12 }).filter(storable);
const anyText = fc.string({ unit: "grapheme", maxLength: 12 }).filter(storable);
const id = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/);

function storable(value: string): boolean {
  return value.isWellFormed() && !value.includes("\u0000");
}

const marks = fc.uniqueArray(fc.constantFrom("bold", "italic", "strike", "code"));
const plain = fc.oneof(
  fc.record({ type: fc.constant("text"), text, marks }, { requiredKeys: ["type", "text"] }),
  fc.record({ type: fc.constant("note"), noteId: id }),
  fc.record({ type: fc.constant("break") }),
);
const href = fc.oneof(
  fc.webUrl({ withQueryParameters: true, withFragments: true }),
  fc.constantFrom("/", "/writing/a#b", "mailto:a@example.com", "http://example.com/x"),
);
const inline = fc.oneof(
  plain,
  fc.record({ type: fc.constant("link"), href, content: fc.array(plain, { maxLength: 3 }) }),
);
export const validInlines = fc.array(inline, { maxLength: 3 });
const inlines = validInlines;

const table = fc.integer({ min: 1, max: 3 }).chain((width) => {
  const row = fc.array(inlines, { minLength: width, maxLength: width });
  return fc.record({
    id,
    type: fc.constant("table"),
    align: fc.array(fc.constantFrom("left", "center", "right", null), {
      minLength: width,
      maxLength: width,
    }),
    header: row,
    rows: fc.array(row, { maxLength: 3 }),
  });
});

function block(depth: number): fc.Arbitrary<Record<string, unknown>> {
  const children: fc.Arbitrary<Record<string, unknown>[]> =
    depth >= 3 ? fc.constant([]) : fc.array(block(depth + 1), { maxLength: 2 });
  return fc.oneof(
    fc.record({
      id,
      type: fc.constant("heading"),
      level: fc.constantFrom(2, 3, 4, 5, 6),
      content: inlines,
    }),
    fc.record({ id, type: fc.constant("paragraph"), content: inlines }),
    fc.record({
      id,
      type: fc.constant("list"),
      style: fc.constantFrom("bullet", "number"),
      items: fc.array(fc.record({ content: inlines, children }), { maxLength: 2 }),
    }),
    fc.record({
      id,
      type: fc.constant("tasks"),
      items: fc.array(fc.record({ checked: fc.boolean(), content: inlines }), { maxLength: 2 }),
    }),
    fc.record(
      { id, type: fc.constant("quote"), children, cite: anyText },
      { requiredKeys: ["id", "type", "children"] },
    ),
    fc.record({
      id,
      type: fc.constant("callout"),
      tone: fc.constantFrom("note", "tip", "warning"),
      children,
    }),
    fc.record(
      {
        id,
        type: fc.constant("code"),
        language: fc.constantFrom(null, "ts", "c++", "objective-c"),
        code: anyText,
        caption: anyText,
      },
      { requiredKeys: ["id", "type", "language", "code"] },
    ),
    fc.record(
      {
        id,
        type: fc.constant("image"),
        assetId: id,
        alt: anyText,
        caption: anyText,
        size: fc.constantFrom("text", "wide"),
      },
      { requiredKeys: ["id", "type", "assetId", "alt", "size"] },
    ),
    table,
    fc.record({
      id,
      type: fc.constant("embed"),
      provider: fc.constantFrom("youtube", "vimeo"),
      videoId: id,
      title: text,
    }),
    fc.record({ id, type: fc.constant("divider") }),
  );
}

function renumber(value: unknown, next: { n: number }): void {
  if (Array.isArray(value)) {
    for (const item of value) renumber(item, next);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const node = value as Record<string, unknown>;
  if (Object.hasOwn(node, "id")) node.id = `b${next.n++}`;
  for (const child of Object.values(node)) renumber(child, next);
}

/** Any document parseDoc accepts, as plain data with unique block ids. */
export const validDoc = fc
  .record({ version: fc.constant(1), blocks: fc.array(block(1), { maxLength: 6 }) })
  .map((doc) => {
    const copy = structuredClone(doc);
    renumber(copy, { n: 0 });
    return copy;
  });
