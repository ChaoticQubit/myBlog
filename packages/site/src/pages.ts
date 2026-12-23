import type { Highlights } from "@myblog/blocks/highlight";
import type { Doc, Inline } from "@myblog/blocks/model";
import type { Outline } from "@myblog/blocks/outline";
import type { NavLink } from "./features";
import type {
  ColorMode,
  CompareOutput,
  ContactKind,
  ResumeKind,
  ShelfKind,
  UnfinishedStatus,
  UpdateKind,
} from "./kinds";

export const PAGE_NAMES = [
  "home",
  "articles",
  "article",
  "projects",
  "project",
  "shelf",
  "unfinished",
  "about",
  "resume",
  "contact",
  "search",
  "privacy",
  "notFound",
] as const;

export type PageName = (typeof PAGE_NAMES)[number];

/**
 * A calendar day twice: `iso` for the machine, `label` as the page prints it.
 */
export type Day = { readonly iso: string; readonly label: string };

export type ViewLink = { readonly label: string; readonly href: string };
export type ExternalLink = ViewLink & { readonly external: boolean };
export type FilterLink = ViewLink & { readonly current: boolean };

export type ResolvedImage = {
  readonly alt: string;
  readonly caption?: string;
  /**
   * Every size, narrowest first.
   */
  readonly variants: readonly {
    readonly width: number;
    readonly height: number;
    readonly src: string;
  }[];
};

/**
 * The images a document refers to, by the asset id its image blocks carry.
 */
export type Images = Readonly<Record<string, ResolvedImage>>;

export type Body = {
  readonly doc: Doc;
  readonly outline: Outline;
  readonly images: Images;
  /** The coloured code of the document, for DocView. */
  readonly highlights?: Highlights;
};

export type ResolvedNote = { readonly id: string; readonly number: number } & (
  | { readonly kind: "text"; readonly content: readonly Inline[] }
  | {
      readonly kind: "source";
      readonly content?: readonly Inline[];
      readonly label: string;
      readonly path: string;
      readonly lines?: string;
      readonly shortSha: string;
      readonly pinHref: string;
      readonly commitHref: string;
      readonly excerpt?: string;
    }
  | {
      readonly kind: "compare";
      readonly content?: readonly Inline[];
      readonly title: string;
      readonly explanation: string;
      readonly outputs: readonly [CompareOutput, CompareOutput];
    }
);

export type SessionSource = {
  readonly label: string;
  readonly path: string;
  readonly lines?: { readonly start: number; readonly end: number };
  readonly shortSha: string;
  readonly fullSha: string;
  readonly pinHref: string;
  readonly commitHref: string;
  readonly primary: boolean;
};

export type Session = {
  readonly date?: Day;
  readonly project?: ViewLink;
  /**
   * The primary source first.
   */
  readonly sources: readonly SessionSource[];
  readonly book?: string;
  readonly film?: string;
  readonly game?: string;
  readonly note?: string;
};

export type UpdateEntry = {
  readonly id: string;
  readonly anchor: string;
  readonly kind: UpdateKind;
  readonly label: string;
  readonly date: Day;
  readonly previous: string;
  readonly current: string;
  readonly reason: string;
  readonly links: readonly string[];
  /**
   * Set when the changed passage is still in the body, so it can be marked.
   */
  readonly passage?: { readonly blockId: string; readonly href: string; readonly title: string };
};

export type History = {
  readonly id: string;
  readonly latest: Day;
  readonly entries: readonly UpdateEntry[];
};

export type ArticleSummary = {
  readonly slug: string;
  readonly href: string;
  readonly title: string;
  readonly summary: string;
  readonly date?: Day;
  readonly tags: readonly string[];
};

export type UnfinishedView = {
  readonly slug: string;
  readonly title: string;
  readonly question: string;
  readonly status: UnfinishedStatus;
  readonly statusLabel: string;
  readonly lastTouched: Day;
  readonly body: Body;
  readonly nextExperiment?: string;
  readonly evidence: readonly ViewLink[];
  readonly projectHref?: string;
};

export type ResumeSection = {
  readonly kind: ResumeKind;
  readonly heading: string;
  readonly entries: readonly {
    readonly title: string;
    readonly organization?: string;
    readonly span?: string;
    readonly description?: string;
    readonly evidence: readonly ViewLink[];
  }[];
};

export type ShelfGroup = {
  readonly kind: ShelfKind;
  readonly heading: string;
  readonly entries: readonly {
    readonly title: string;
    readonly creator?: string;
    readonly href?: string;
    readonly note?: string;
    readonly span: string;
  }[];
};

export type PageData = {
  readonly home: {
    readonly name: string;
    readonly bio?: string;
    readonly links: {
      readonly github?: string;
      readonly linkedin?: string;
      readonly contact?: string;
      readonly resume?: string;
    };
    /**
     * The recent articles, each with the margin number of its project when that is shown.
     */
    readonly articles: readonly (ArticleSummary & {
      readonly reference?: ViewLink & { readonly number: number };
    })[];
    readonly projects: readonly {
      readonly slug: string;
      readonly href: string;
      readonly name: string;
      readonly blurb?: string;
      readonly number: number;
    }[];
    readonly now: { readonly [K in ShelfKind]?: string };
  };
  readonly articles: {
    readonly title: string;
    readonly topics: readonly FilterLink[];
    readonly years: readonly FilterLink[];
    readonly groups: readonly {
      readonly label: string;
      readonly articles: readonly ArticleSummary[];
    }[];
  };
  readonly article: ArticleSummary & {
    readonly updated?: Day;
    readonly body: Body;
    readonly notes: readonly ResolvedNote[];
    readonly session?: Session;
    readonly history?: History;
    readonly share: {
      readonly title: string;
      readonly description: string;
      readonly image?: ResolvedImage;
      readonly noindex: boolean;
    };
    readonly comments: boolean;
  };
  readonly projects: {
    readonly projects: readonly {
      readonly slug: string;
      readonly href: string;
      readonly title: string;
      readonly summary?: string;
    }[];
  };
  readonly project: {
    readonly slug: string;
    readonly title: string;
    readonly summary?: string;
    /**
     * Status, language and topics, in the order they are printed.
     */
    readonly facts: readonly string[];
    readonly paragraphs: readonly string[];
    readonly links: readonly ViewLink[];
    readonly comments: boolean;
  };
  readonly shelf: { readonly groups: readonly ShelfGroup[] };
  readonly unfinished: { readonly entries: readonly UnfinishedView[] };
  readonly about: {
    readonly name: string;
    readonly shortBio?: string;
    readonly paragraphs: readonly string[];
    readonly body: Body;
    readonly handles: readonly ExternalLink[];
  };
  readonly resume: {
    readonly name: string;
    readonly updated?: Day;
    readonly sections: readonly ResumeSection[];
    readonly pdfHref?: string;
  };
  readonly contact: {
    readonly links: readonly (ExternalLink & { readonly kind: ContactKind })[];
    readonly handles: readonly ExternalLink[];
    readonly form: boolean;
  };
  readonly search: { readonly browse: readonly ViewLink[] };
  readonly privacy: { readonly title: string; readonly body?: Body };
  readonly notFound: { readonly writingHref?: string; readonly searchHref?: string };
};

/** The chat launcher's first line, and which pages its panel may point at. */
export type ChatWidget = {
  readonly opener: string;
  readonly contact: boolean;
  readonly search: boolean;
  readonly writing: boolean;
};

export type SiteFrame = {
  readonly name: string;
  readonly language: string;
  readonly accent: string;
  readonly colorMode: ColorMode;
  readonly nav: readonly NavLink[];
  readonly feedHref?: string;
  readonly widgets: {
    readonly search: boolean;
    readonly chat?: ChatWidget;
    readonly newsletter: boolean;
    readonly stats: boolean;
  };
};
