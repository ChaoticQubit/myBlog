"use client";

import { AdminFrame, type IconName, type MenuGroup } from "@myblog/ui/admin/AdminFrame";
import {
  Button,
  Cover,
  Drawer,
  Empty,
  PageHead,
  Row,
  Rows,
  Segmented,
  SelectField,
  Sheet,
  SheetHead,
  Switch,
  Tabs,
  Tag,
  type TagState,
  TextArea,
  TextField,
} from "@myblog/ui/admin/parts";
import { notFound, useSearchParams } from "next/navigation";
import { useState } from "react";

const SCREENS = ["parts", "shelf", "settings", "chat", "about"] as const;
type Screen = (typeof SCREENS)[number];

const link = (screen: Screen) => `/gallery?screen=${screen}`;

function menu(screen: Screen): MenuGroup[] {
  const item = (label: string, icon: IconName, to?: Screen, count?: number) => ({
    href: to === screen ? "/gallery" : to ? link(to) : `/gallery?menu=${icon}`,
    label,
    icon,
    count,
  });
  return [
    { items: [item("Overview", "home", "parts")] },
    {
      label: "Content",
      items: [
        item("Writing", "writing", undefined, 1),
        item("Projects", "projects"),
        item("Shelf", "shelf", "shelf", 1),
        item("Ask me chat", "chat", "chat"),
      ],
    },
    {
      label: "Site",
      items: [
        item("About you", "about", "about"),
        item("Design", "design"),
        item("Settings", "settings", "settings"),
      ],
    },
  ];
}

type Work = { title: string; by: string; kind: "Book" | "Film" | "Game" };

const NOW: (Work & { doing: string })[] = [
  { title: "A Memory Called Empire", by: "Arkady Martine", kind: "Book", doing: "Reading now" },
  {
    title: "The Left Hand of Darkness",
    by: "Ursula K. Le Guin",
    kind: "Book",
    doing: "Reading now",
  },
  { title: "Outer Wilds", by: "Mobius Digital", kind: "Game", doing: "Playing now" },
];

const FINISHED: Work[] = [
  { title: "Stalker", by: "Andrei Tarkovsky", kind: "Film" },
  { title: "The Dispossessed", by: "Ursula K. Le Guin", kind: "Book" },
  { title: "Piranesi", by: "Susanna Clarke", kind: "Book" },
  { title: "Paris, Texas", by: "Wim Wenders", kind: "Film" },
  { title: "Hades", by: "Supergiant Games", kind: "Game" },
  { title: "Perfect Days", by: "Wim Wenders", kind: "Film" },
];

const KINDS = [
  { value: "All", label: "All" },
  { value: "Book", label: "Books" },
  { value: "Film", label: "Films" },
  { value: "Game", label: "Games" },
] as const;

const choices = (...values: string[]) => values.map((value) => ({ value, label: value }));

function Shelf() {
  const [kind, setKind] = useState<(typeof KINDS)[number]["value"]>("All");
  const [item, setItem] = useState<Work | null>(null);
  const shown = (work: Work) => kind === "All" || work.kind === kind;
  const close = () => setItem(null);
  return (
    <>
      <PageHead title="Shelf" note="9 books, films and games">
        <Button kind="primary" icon="plus" onClick={() => setItem(FINISHED[0] ?? null)}>
          Add to shelf
        </Button>
      </PageHead>
      <div style={{ marginBottom: 18 }}>
        <Segmented label="Show" options={KINDS} value={kind} onChange={setKind} />
      </div>
      <div className="adm-shelf-now">
        {NOW.filter(shown).map((work, index) => (
          <button
            type="button"
            className="adm-sheet"
            key={work.title}
            onClick={() => setItem(work)}
          >
            <Cover title={work.title} by={work.by} small />
            <span className="adm-row-text">
              <span className="adm-sm adm-mut">{work.doing}</span>
              <h2>{work.title}</h2>
              <p className="adm-mut">{work.by}</p>
              {index === 0 ? <Tag state="new">New, not live</Tag> : <Tag state="live" />}
            </span>
          </button>
        ))}
      </div>
      <h2 className="adm-section" style={{ marginBottom: 16 }}>
        Finished
      </h2>
      <div className="adm-shelf-grid">
        {FINISHED.filter(shown).map((work) => (
          <button type="button" key={work.title} onClick={() => setItem(work)}>
            <Cover title={work.title} by={work.by} />
            <Tag state="live" />
          </button>
        ))}
      </div>
      <Drawer
        open={item !== null}
        title={item?.title ?? "Add to shelf"}
        onClose={close}
        foot={
          <>
            <Button kind="primary" onClick={close}>
              Done
            </Button>
            <Button kind="ghost" onClick={close}>
              Remove
            </Button>
          </>
        }
      >
        {item ? (
          <div key={item.title}>
            <div style={{ width: 130, marginBottom: 18 }}>
              <Cover title={item.title} by={item.by} />
            </div>
            <TextField label="Title" defaultValue={item.title} />
            <TextField label="Author, director or studio" defaultValue={item.by} />
            <SelectField
              label="Kind"
              options={choices("Book", "Film", "Game")}
              defaultValue={item.kind}
            />
            <SelectField
              label="Status"
              options={choices("Now", "Finished")}
              defaultValue="Finished"
            />
          </div>
        ) : null}
      </Drawer>
    </>
  );
}

const FEATURES: [string, string, IconName][] = [
  ["Writing", "Essays, their list page and a spot on the home page", "writing"],
  ["Unfinished notes", "Rough ideas on their own page", "notes"],
  ["Projects", "Picked repositories from GitHub", "projects"],
  ["Shelf", "Books, films and games", "shelf"],
  ["Résumé", "A résumé page and a clean PDF", "cv"],
  ["Ask me chat", "Answers visitors from facts you approve", "chat"],
  ["Search", "Finds essays, projects and notes", "search"],
  ["Contact page", "Your links and email", "mail"],
  ["RSS feed", "Lets people follow your writing", "rss"],
  ["Visitor stats", "Counts visits. No cookies, no names", "stats"],
];

const TABS = [
  { value: "features", label: "Features" },
  { value: "connections", label: "Connections" },
  { value: "site", label: "Site" },
  { value: "data", label: "Data" },
] as const;

function Settings() {
  const [tab, setTab] = useState<(typeof TABS)[number]["value"]>("features");
  const [off, setOff] = useState<readonly string[]>([]);
  return (
    <>
      <PageHead title="Settings" />
      <Tabs label="Settings" tabs={TABS} value={tab} onChange={setTab}>
        {tab === "features" ? (
          <>
            <p className="adm-mut" style={{ margin: "-6px 0 16px", maxWidth: "66ch" }}>
              Switch off what you do not need. Its page, menu link, search results and feed entries
              all go, and your content is kept for later. Visitors see the change after you press
              Make it live.
            </p>
            <Sheet>
              <Rows pairs>
                {FEATURES.map(([title, note, icon]) => (
                  <Row key={title} title={title} note={note} icon={icon} lit={!off.includes(title)}>
                    <Switch
                      label={title}
                      checked={!off.includes(title)}
                      onChange={(on) =>
                        setOff(on ? off.filter((each) => each !== title) : [...off, title])
                      }
                    />
                  </Row>
                ))}
              </Rows>
            </Sheet>
          </>
        ) : tab === "data" ? (
          <Sheet>
            <Rows>
              <Row title="Download everything" note="Essays as Markdown, the rest as JSON">
                <Button>Download</Button>
              </Row>
              <Row title="Back up now" note="One is also made every night">
                <Button>Back up</Button>
              </Row>
              <Row title="Go back to an earlier version" note="Every Make it live is kept">
                <Button>Choose</Button>
              </Row>
            </Rows>
          </Sheet>
        ) : tab === "site" ? (
          <Sheet pad>
            <TextField label="Site address" value="site.example" readOnly />
            <TextField label="Site name" defaultValue="Sample Person" />
            <SelectField label="Language" options={choices("English")} />
          </Sheet>
        ) : (
          <Sheet>
            <Empty>Nothing here yet.</Empty>
          </Sheet>
        )}
      </Tabs>
    </>
  );
}

const FACTS = [
  "Works mostly in TypeScript and Go",
  "Is open to talks about developer tools",
  "Writes one essay every two or three weeks",
  "Lives in a city with good trails",
];

function Chat() {
  const [off, setOff] = useState<readonly string[]>(FACTS.slice(3));
  return (
    <>
      <PageHead
        title="Ask me chat"
        note="It answers only from facts you switch on. It says so when it does not know."
      />
      <div className="adm-grid">
        <Sheet className="adm-span-7">
          <Rows>
            {FACTS.map((fact) => (
              <Row key={fact} title={fact}>
                {off.includes(fact) ? <Tag state="off">Hidden</Tag> : <Tag state="live" />}
                <Switch
                  label={`Use: ${fact}`}
                  checked={!off.includes(fact)}
                  onChange={(on) =>
                    setOff(on ? off.filter((each) => each !== fact) : [...off, fact])
                  }
                />
              </Row>
            ))}
            <Row>
              <TextField
                label="New fact"
                bare
                placeholder="Add a fact, such as “Open to freelance work”"
              />
              <Button>Add</Button>
            </Row>
          </Rows>
        </Sheet>
      </div>
    </>
  );
}

function About() {
  return (
    <>
      <PageHead title="About you" note="Shown on your home, About and Contact pages." />
      <div className="adm-grid">
        <Sheet pad className="adm-span-7">
          <TextField label="Name" defaultValue="Sample Person" />
          <TextField
            label="One line about you"
            defaultValue="I build small tools and write about what they taught me."
          />
          <TextField label="Contact email" defaultValue="hello@site.example" />
        </Sheet>
        <Sheet pad className="adm-span-5">
          <SheetHead title="Résumé" />
          <p className="adm-mut" style={{ margin: "0 0 16px" }}>
            Hidden details such as author name and file paths are removed when you upload.
          </p>
          <Button>Replace PDF</Button>
        </Sheet>
      </div>
    </>
  );
}

const CHANGES = [
  ["A clean install is a useful constraint", "Edited in Writing"],
  ["A Memory Called Empire", "New in Shelf"],
] as const;

const STATES: TagState[] = ["live", "new", "edited", "not-live", "off"];

const VIEWS = [
  { value: "all", label: "All" },
  { value: "ready", label: "Ready" },
  { value: "drafts", label: "Drafts" },
] as const;

function Parts({ review }: { review: () => void }) {
  const [view, setView] = useState<(typeof VIEWS)[number]["value"]>("all");
  const [on, setOn] = useState(true);
  return (
    <>
      <PageHead title="Parts" note="Every shared part in every state.">
        <Button kind="primary" icon="plus">
          New essay
        </Button>
      </PageHead>
      <Sheet pad>
        <SheetHead title="Buttons" note="Plain, primary, ghost, with a count, disabled" />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          <Button>Replace key</Button>
          <Button kind="primary">Done</Button>
          <Button kind="ghost">Test</Button>
          <Button kind="primary" count={2} onClick={review}>
            Make it live
          </Button>
          <Button icon="eye">Preview</Button>
          <Button kind="ghost" icon="up">
            Earlier
          </Button>
          <Button disabled>Plain</Button>
          <Button kind="primary" disabled>
            Primary
          </Button>
          <Button kind="ghost" icon="down" disabled>
            Later
          </Button>
        </div>
      </Sheet>
      <Sheet pad>
        <SheetHead title="State tags" />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {STATES.map((state) => (
            <Tag key={state} state={state} />
          ))}
          <Tag state="edited">Edited, not live</Tag>
          <Tag state="off">Draft</Tag>
        </div>
      </Sheet>
      <Sheet pad>
        <SheetHead title="Segmented control and switch">
          <Segmented label="Show" options={VIEWS} value={view} onChange={setView} />
        </SheetHead>
        <div style={{ display: "flex", gap: 10 }}>
          <Switch label="Switch" checked={on} onChange={setOn} />
          <Switch label="Switch that is off" checked={!on} onChange={(next) => setOn(!next)} />
          <Switch label="Switch that cannot change, on" checked disabled onChange={setOn} />
          <Switch
            label="Switch that cannot change, off"
            checked={false}
            disabled
            onChange={setOn}
          />
        </div>
      </Sheet>
      <Sheet pad>
        <SheetHead title="Fields" />
        <TextField label="Date" type="date" />
        <TextField label="Tags" placeholder="reading, tools" />
        <SelectField label="Language" options={choices("English")} />
        <TextArea label="Summary" rows={3} />
      </Sheet>
      <Sheet>
        <SheetHead title="Rows">
          <Button onClick={review}>Review</Button>
        </SheetHead>
        <Rows>
          <Row title="A clean install is a useful constraint" note="Writing">
            <Tag state="edited" />
          </Row>
          <Row title="A row that opens" note="The whole row is one button" onOpen={review} />
        </Rows>
      </Sheet>
      <Sheet>
        <Empty>Nothing here yet.</Empty>
      </Sheet>
    </>
  );
}

/**
 * Every shared part in every state, laid out like the mockup's screens with its sample content.
 * It reads no data, and a production build answers it with 404.
 */
export default function Gallery() {
  if (process.env.NODE_ENV === "production") notFound();
  const query = useSearchParams();
  const screen = SCREENS.find((each) => each === query.get("screen")) ?? "parts";
  const [reviewing, setReviewing] = useState(query.has("review"));
  const close = () => setReviewing(false);
  return (
    <AdminFrame
      groups={menu(screen)}
      database="up"
      brand={{ name: "Sample Person", address: "site.example" }}
      actions={
        <>
          <Button icon="eye">Preview</Button>
          <Button kind="primary" count={2} onClick={() => setReviewing(true)}>
            Make it live
          </Button>
        </>
      }
    >
      {screen === "shelf" ? (
        <Shelf />
      ) : screen === "settings" ? (
        <Settings />
      ) : screen === "chat" ? (
        <Chat />
      ) : screen === "about" ? (
        <About />
      ) : (
        <Parts review={() => setReviewing(true)} />
      )}
      <Drawer
        open={reviewing}
        title="Make it live"
        onClose={close}
        foot={
          <>
            <Button kind="primary" onClick={close}>
              Make it live
            </Button>
            <Button>Preview first</Button>
            <Button kind="ghost" onClick={close}>
              Not yet
            </Button>
          </>
        }
      >
        <p className="adm-mut">These 2 changes go to your public site. Drafts stay private.</p>
        <Rows boxed>
          {CHANGES.map(([title, note]) => (
            <Row key={title} title={title} note={note}>
              <Button kind="ghost">Undo</Button>
            </Row>
          ))}
        </Rows>
      </Drawer>
    </AdminFrame>
  );
}
