import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Button,
  Cover,
  coverOf,
  coversFor,
  Drawer,
  nextTab,
  Row,
  Segmented,
  Switch,
  TabLinks,
  Tabs,
  Tag,
  type TagState,
  TextArea,
  TextField,
} from "./parts";

const nothing = () => {};
const PERIODS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
] as const;

describe("the cover", () => {
  test("takes a colour and a shape from the title alone, eight of each", () => {
    fc.assert(
      fc.property(fc.string(), (title) => {
        const { tone, shape } = coverOf(title);
        expect(coverOf(title)).toEqual({ tone, shape });
        for (const pick of [tone, shape]) {
          expect(Number.isInteger(pick) && pick >= 0 && pick < 8).toBe(true);
        }
      }),
    );
  });

  test("ignores case and spare space, so a corrected title keeps its cover", () => {
    expect(coverOf("  the DISPOSSESSED ")).toEqual(coverOf("The Dispossessed"));
  });

  test("picks colour and shape apart, so all sixty four pairs occur", () => {
    const pairs = new Set(
      Array.from({ length: 2000 }, (_, index) => {
        const { tone, shape } = coverOf(`title ${index}`);
        return `${tone}-${shape}`;
      }),
    );
    expect(pairs.size).toBe(64);
  });

  test("draws the same colour for the same title, with the title and the maker", () => {
    const html = renderToStaticMarkup(<Cover title="Piranesi" by="Susanna Clarke" />);
    expect(html).toContain(`data-tone="${coverOf("Piranesi").tone}"`);
    expect(html).toContain("Piranesi");
    expect(html).toContain("Susanna Clarke");
  });
});

describe("covers side by side", () => {
  const titles = Array.from({ length: 8000 }, (_, index) => `A title number ${index}`);
  const counts = (keys: readonly string[]) =>
    keys.reduce((all, key) => all.set(key, (all.get(key) ?? 0) + 1), new Map<string, number>());

  test("spreads colours, shapes and pairs evenly over many titles", () => {
    const looks = titles.map(coverOf);
    for (const [picks, share] of [
      [looks.map((look) => `${look.tone}`), 1000],
      [looks.map((look) => `${look.shape}`), 1000],
      [looks.map((look) => `${look.tone}-${look.shape}`), 125],
    ] as const) {
      for (const seen of counts(picks).values()) {
        expect(seen).toBeGreaterThan(share * 0.7);
        expect(seen).toBeLessThan(share * 1.3);
      }
    }
  });

  const shelf = fc.array(
    fc.record({
      title: fc.constantFrom("Stalker", "Piranesi", "Hades", "Dune", "Emma"),
      kind: fc.constantFrom("book", "film", "game"),
    }),
    { maxLength: 40 },
  );

  test("keeps the title's own colour and shape unless the cover before has it", () => {
    fc.assert(
      fc.property(shelf, (items) => {
        const looks = coversFor(items);
        expect(looks).toHaveLength(items.length);
        items.forEach((item, index) => {
          const own = coverOf(item.title);
          const look = looks[index] as { tone: number; shape: number };
          const before = [
            looks[index - 1],
            looks[items.slice(0, index).findLastIndex((other) => other.kind === item.kind)],
          ];
          for (const part of ["tone", "shape"] as const) {
            const taken = before.map((other) => other?.[part]);
            if (!taken.includes(own[part])) expect(look[part]).toBe(own[part]);
            expect(taken).not.toContain(look[part]);
          }
        });
      }),
    );
  });

  test("leaves no two neighbours alike, with all kinds shown or only one", () => {
    fc.assert(
      fc.property(shelf, (items) => {
        const looks = coversFor(items);
        for (const only of [null, "book", "film", "game"]) {
          const shown = looks.filter((_, index) => only === null || items[index]?.kind === only);
          shown.slice(1).forEach((look, index) => {
            expect(look.tone).not.toBe(shown[index]?.tone as number);
            expect(look.shape).not.toBe(shown[index]?.shape as number);
          });
        }
      }),
    );
  });

  test("draws the cover it is given instead of the title's own", () => {
    const own = coverOf("Piranesi");
    const tone = (own.tone + 1) % 8;
    const html = renderToStaticMarkup(
      <Cover title="Piranesi" by="" look={{ tone, shape: own.shape }} />,
    );
    expect(html).toContain(`data-tone="${tone}"`);
    expect(() =>
      renderToStaticMarkup(<Cover title="Piranesi" by="" look={{ tone: 8, shape: 0 }} />),
    ).toThrow("a cover look is outside the eight");
  });
});

describe("the segmented control", () => {
  test("presses only the chosen option inside a named group", () => {
    const html = renderToStaticMarkup(
      <Segmented label="Period" options={PERIODS} value="30" onChange={nothing} />,
    );
    expect(html).toContain('aria-label="Period"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-pressed="true">30 days/);
  });

  test("trips on a value that is no option", () => {
    expect(() =>
      renderToStaticMarkup(
        <Segmented label="Period" options={PERIODS} value={"9" as "7"} onChange={nothing} />,
      ),
    ).toThrow("not one of the options");
  });
});

describe("the tabs", () => {
  const tabs = [
    { value: "a", label: "Features" },
    { value: "b", label: "Data" },
  ] as const;

  test("select one tab, keep only it in the tab order and name the panel after it", () => {
    const html = renderToStaticMarkup(
      <Tabs label="Settings" tabs={tabs} value="b" onChange={nothing}>
        <p>panel body</p>
      </Tabs>,
    );
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html.match(/tabindex="-1"/g)).toHaveLength(1);
    expect(html).toContain('role="tabpanel"');
    const selected = html.match(/id="([^"]+)"[^>]*aria-selected="true"/)?.[1];
    expect(html).toContain(`aria-labelledby="${selected}"`);
  });

  test("move with arrows, Home and End, wrap, and ignore other keys", () => {
    expect(nextTab(0, "ArrowRight", 3)).toBe(1);
    expect(nextTab(2, "ArrowRight", 3)).toBe(0);
    expect(nextTab(0, "ArrowLeft", 3)).toBe(2);
    expect(nextTab(1, "Home", 3)).toBe(0);
    expect(nextTab(1, "End", 3)).toBe(2);
    expect(nextTab(1, "Tab", 3)).toBeNull();
  });

  test("trip on a place outside the tabs and on a value that is no tab", () => {
    expect(() => nextTab(3, "Home", 3)).toThrow("outside the tabs");
    expect(() =>
      renderToStaticMarkup(
        <Tabs label="Settings" tabs={tabs} value={"z" as "a"} onChange={nothing}>
          <p />
        </Tabs>,
      ),
    ).toThrow("not one of the options");
  });
});

describe("tabs that are links", () => {
  const links = [
    { value: "", label: "Features", href: "/settings" },
    { value: "site", label: "Site", href: "/settings/site" },
  ] as const;

  test("mark the one page they are on and keep real addresses", () => {
    const html = renderToStaticMarkup(<TabLinks label="Settings tabs" tabs={links} value="site" />);
    expect(html).toContain('<nav class="adm-tabs" aria-label="Settings tabs">');
    expect(html).toContain('<a href="/settings">Features</a>');
    expect(html).toContain('<a href="/settings/site" aria-current="page">Site</a>');
  });

  test("trip on a value that is no tab", () => {
    expect(() =>
      renderToStaticMarkup(<TabLinks label="x" tabs={links} value={"z" as "site"} />),
    ).toThrow("not one of the options");
  });
});

describe("a field with help", () => {
  test("keeps the help out of the label and ties it to the control", () => {
    const html = renderToStaticMarkup(
      <TextField id="a" label="Site name" hint="One line." problem="Write a name." />,
    );
    expect(html).toContain('<label class="adm-field" for="a">Site name<input');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="a-hint a-problem"');
    expect(html).toContain('<p id="a-hint" class="adm-note">One line.</p>');
    expect(html).toContain(
      '<p id="a-problem" class="adm-note" data-problem="true">Write a name.</p>',
    );
  });

  test("adds nothing to a field without help or a problem", () => {
    const html = renderToStaticMarkup(<TextArea id="b" label="Opener" />);
    expect(html).not.toContain("aria-invalid");
    expect(html).not.toContain("aria-describedby");
  });
});

describe("rows and switches", () => {
  test("a row takes a drawing of its own where the set has no icon", () => {
    const html = renderToStaticMarkup(<Row title="Comments" icon={<svg data-own="" />} />);
    expect(html).toContain('<span class="adm-tile"><svg data-own=""></svg></span>');
  });

  test("a switch can be described by words beside it", () => {
    const html = renderToStaticMarkup(
      <Switch label="RSS" describedBy="about" checked onChange={nothing} />,
    );
    expect(html).toContain('aria-describedby="about"');
  });
});

describe("the switch", () => {
  test("is a named switch that says whether it is on", () => {
    const on = renderToStaticMarkup(<Switch label="Show margin" checked onChange={nothing} />);
    expect(on).toContain('role="switch"');
    expect(on).toContain('aria-label="Show margin"');
    expect(on).toContain('aria-checked="true"');
    expect(renderToStaticMarkup(<Switch label="x" checked={false} onChange={nothing} />)).toContain(
      'aria-checked="false"',
    );
  });
});

describe("the drawer", () => {
  test("is a dialog named by its title", () => {
    const html = renderToStaticMarkup(
      <Drawer open={false} title="Make it live" onClose={nothing}>
        <p>body</p>
      </Drawer>,
    );
    const heading = html.match(/<h1 id="([^"]+)">Make it live<\/h1>/)?.[1];
    expect(heading).toBeDefined();
    expect(html).toContain(`aria-labelledby="${heading}"`);
  });
});

describe("buttons and tags", () => {
  test("a count is shown, and a negative or broken one trips", () => {
    expect(renderToStaticMarkup(<Button count={3}>Make it live</Button>)).toContain("<b>3</b>");
    expect(renderToStaticMarkup(<Button count={0}>Make it live</Button>)).not.toContain("<b>");
    expect(() => renderToStaticMarkup(<Button count={-1}>x</Button>)).toThrow("count");
    expect(() => renderToStaticMarkup(<Button count={1.5}>x</Button>)).toThrow("count");
  });

  test("a button does not submit a form unless asked", () => {
    expect(renderToStaticMarkup(<Button>x</Button>)).toContain('type="button"');
    expect(renderToStaticMarkup(<Button type="submit">x</Button>)).toContain('type="submit"');
  });

  test("each state has its words and tone, and other words can replace them", () => {
    const states: TagState[] = ["live", "new", "edited", "not-live", "off"];
    const html = states.map((state) => renderToStaticMarkup(<Tag state={state} />));
    expect(html.map((each) => each.replace(/<[^>]+>/g, ""))).toEqual([
      "Live",
      "New",
      "Edited",
      "Not live",
      "Off",
    ]);
    expect(renderToStaticMarkup(<Tag state="off">Draft</Tag>)).toContain("Draft");
  });
});
