import type { Doc, Inline } from "@myblog/blocks/model";
import type { Features } from "./features";

export const ITEM_KINDS = [
  "article",
  "unfinished",
  "project",
  "shelf",
  "resume",
  "resume_pdf",
  "profile",
  "contact",
  "fact",
  "voice",
  "asset",
  "page",
  "site",
] as const;

export type ItemKind = (typeof ITEM_KINDS)[number];

export const UNFINISHED_STATUSES = [
  "exploring",
  "paused",
  "stopped",
  "resumed",
  "completed",
] as const;
export const PROJECT_STATUSES = ["active", "maintained", "paused", "archived"] as const;
export const SHELF_KINDS = ["book", "film", "game"] as const;
export const RESUME_KINDS = ["role", "education", "project", "skill"] as const;
export const CONTACT_KINDS = ["email", "github", "linkedin", "x", "web", "other"] as const;
export const UPDATE_KINDS = ["correction", "judgement"] as const;
export const COLOR_MODES = ["dark", "light"] as const;

export type UnfinishedStatus = (typeof UNFINISHED_STATUSES)[number];
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type ShelfKind = (typeof SHELF_KINDS)[number];
export type ResumeKind = (typeof RESUME_KINDS)[number];
export type ContactKind = (typeof CONTACT_KINDS)[number];
export type UpdateKind = (typeof UPDATE_KINDS)[number];
export type ColorMode = (typeof COLOR_MODES)[number];

export type LabelledUrl = { readonly label: string; readonly url: string };

export type ArticleSource = {
  readonly key: string;
  readonly owner: string;
  readonly repo: string;
  readonly commit: string;
  readonly path: string;
  readonly lines?: { readonly start: number; readonly end: number };
  readonly label: string;
  readonly primary: boolean;
};

export type CompareOutput = {
  readonly label: string;
  readonly caption: string;
  readonly text: string;
};

export type ArticleNote = { readonly key: string } & (
  | { readonly kind: "text"; readonly content: readonly Inline[] }
  | {
      readonly kind: "source";
      readonly sourceKey: string;
      readonly content?: readonly Inline[];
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

export type ArticleUpdate = {
  readonly key: string;
  readonly date: string;
  readonly blockId?: string;
  readonly kind: UpdateKind;
  readonly previous: string;
  readonly current: string;
  readonly reason: string;
  readonly links: readonly string[];
};

export type ArticleData =
  | {
      readonly state: "published";
      readonly slug: string;
      readonly previousSlugs: readonly string[];
      readonly title: string;
      readonly summary: string;
      readonly tags: readonly string[];
      readonly publishedOn: string;
      readonly updatedOn?: string;
      readonly body: Doc;
      readonly notes: readonly ArticleNote[];
      readonly sources: readonly ArticleSource[];
      readonly updates: readonly ArticleUpdate[];
      readonly session: {
        readonly book?: string;
        readonly film?: string;
        readonly game?: string;
        readonly note?: string;
      };
      readonly share: {
        readonly title?: string;
        readonly description?: string;
        readonly imageId?: string;
        readonly noindex: boolean;
      };
      readonly projects: readonly string[];
    }
  | {
      readonly state: "withdrawn";
      readonly slug: string;
      readonly previousSlugs: readonly string[];
    };

/**
 * What a release publishes for each kind. Every field here is one a visitor may see.
 */
export type ItemData = {
  readonly article: ArticleData;
  readonly unfinished: {
    readonly slug: string;
    readonly title: string;
    readonly question: string;
    readonly status: UnfinishedStatus;
    readonly lastTouched: string;
    readonly nextExperiment?: string;
    readonly evidence: readonly string[];
    readonly project?: string;
    readonly body: Doc;
  };
  readonly project: {
    readonly slug: string;
    readonly title: string;
    readonly summary?: string;
    readonly description?: string;
    readonly status: ProjectStatus;
    readonly order: number;
    readonly featured: boolean;
    readonly demoUrl?: string;
    readonly repositoryUrl?: string;
    readonly language?: string;
    readonly topics: readonly string[];
    readonly links: readonly LabelledUrl[];
  };
  readonly shelf: {
    readonly kind: ShelfKind;
    readonly title: string;
    readonly creator?: string;
    readonly url?: string;
    readonly note?: string;
    readonly startedOn?: string;
    readonly finishedOn?: string;
    readonly order: number;
  };
  readonly resume: {
    readonly kind: ResumeKind;
    readonly title: string;
    readonly organization?: string;
    readonly start?: string;
    readonly end?: string;
    readonly description?: string;
    readonly evidence: readonly { readonly label: string; readonly href: string }[];
    readonly order: number;
    readonly updatedOn: string;
  };
  readonly resume_pdf: { readonly blob: string };
  readonly profile: {
    readonly name: string;
    readonly shortBio?: string;
    readonly longBio?: string;
    readonly handles: readonly LabelledUrl[];
    readonly body: Doc;
  };
  readonly contact: {
    readonly kind: ContactKind;
    readonly label: string;
    readonly url: string;
    readonly order: number;
  };
  readonly fact: {
    readonly label: string;
    readonly body: string;
    readonly source?: string;
    readonly effectiveFrom?: string;
    /**
     * The instant the fact stops being used, whether it ends or expires.
     */
    readonly effectiveTo?: string;
  };
  readonly voice: {
    readonly voice: string;
    readonly styleExamples: readonly string[];
    readonly boundaries: string;
  };
  readonly asset: {
    readonly alt: string;
    readonly caption?: string;
    readonly variants: readonly {
      readonly width: number;
      readonly height: number;
      readonly blob: string;
    }[];
  };
  readonly page: { readonly slug: string; readonly title: string; readonly body: Doc };
  readonly site: {
    readonly name: string;
    readonly origin: string;
    readonly language: string;
    readonly features: Features;
    readonly templateId: string;
    readonly accent: string;
    readonly colorMode: ColorMode;
    readonly chatOpener: string;
  };
};

export type Snapshot<K extends ItemKind = ItemKind> = {
  readonly [Kind in K]: { readonly kind: Kind; readonly id: string; readonly data: ItemData[Kind] };
}[K];
