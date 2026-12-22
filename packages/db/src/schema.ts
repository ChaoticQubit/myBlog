import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  pgView,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

const bytea = customType<{ data: Uint8Array }>({
  dataType() {
    return "bytea";
  },
});

const id = () => bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity();
const stamp = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => stamp("created_at").notNull().defaultNow();
const updatedAt = () => stamp("updated_at").notNull().defaultNow();
const uuidId = () => uuid("id").primaryKey().defaultRandom();
const day = (name: string) => date(name, { mode: "string" });
const document = () => jsonb("body").notNull();
const emptyList = (name: string) => jsonb(name).notNull().default(sql`'[]'`);
const words = (name: string) => text(name).array().notNull().default(sql`'{}'`);

export const contactLinks = pgTable("contact_links", {
  id: id(),
  kind: text("kind").notNull(),
  label: text("label").notNull(),
  url: text("url").notNull(),
  position: integer("position").notNull().default(0),
  public: boolean("public").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const syncBatches = pgTable("sync_batches", {
  id: id(),
  status: text("status").notNull().default("running"),
  startedAt: stamp("started_at").notNull().defaultNow(),
  finishedAt: stamp("finished_at"),
  repositoryCount: integer("repository_count").notNull().default(0),
  error: text("error"),
});

export const repositories = pgTable(
  "repositories",
  {
    id: id(),
    githubId: bigint("github_id", { mode: "number" })
      .notNull()
      .unique("repositories_github_id_key"),
    owner: text("owner").notNull(),
    ownerId: bigint("owner_id", { mode: "number" }),
    name: text("name").notNull(),
    fullName: text("full_name").notNull(),
    htmlUrl: text("html_url").notNull(),
    description: text("description"),
    language: text("language"),
    isFork: boolean("is_fork").notNull().default(false),
    isArchived: boolean("is_archived").notNull().default(false),
    topics: text("topics").array().notNull().default(sql`'{}'`),
    observedVisibility: text("observed_visibility").notNull().default("unknown"),
    lastVerifiedAt: stamp("last_verified_at"),
    fetchedAt: stamp("fetched_at").notNull().defaultNow(),
    syncBatchId: bigint("sync_batch_id", { mode: "number" }).references(() => syncBatches.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("repositories_sync_batch_idx").on(t.syncBatchId),
    index("repositories_owner_id_idx").on(t.ownerId),
  ],
);

export const projects = pgTable(
  "projects",
  {
    id: id(),
    slug: text("slug").notNull().unique("projects_slug_key"),
    repositoryId: bigint("repository_id", { mode: "number" })
      .unique("projects_repository_id_key")
      .references(() => repositories.id, { onDelete: "restrict" }),
    titleOverride: text("title_override"),
    summaryOverride: text("summary_override"),
    description: text("description"),
    publicStatus: text("public_status").notNull().default("active"),
    position: integer("position").notNull().default(0),
    hidden: boolean("hidden").notNull().default(true),
    featured: boolean("featured").notNull().default(false),
    withdrawnAt: stamp("withdrawn_at"),
    demoUrl: text("demo_url"),
    links: jsonb("links").notNull().default(sql`'[]'`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("projects_position_idx").on(t.position)],
);

export const blobs = pgTable("blobs", {
  hash: text("hash").primaryKey(),
  mime: text("mime").notNull(),
  bytes: bytea("bytes").notNull(),
  createdAt: createdAt(),
});

export const mediaAssets = pgTable("media_assets", {
  id: uuidId(),
  name: text("name").notNull(),
  alt: text("alt").notNull().default(""),
  caption: text("caption"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const mediaVariants = pgTable(
  "media_variants",
  {
    assetId: uuid("asset_id")
      .notNull()
      .references(() => mediaAssets.id, { onDelete: "cascade" }),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    blobHash: text("blob_hash")
      .notNull()
      .references(() => blobs.hash),
  },
  (t) => [
    primaryKey({ columns: [t.assetId, t.width] }),
    index("media_variants_blob_idx").on(t.blobHash),
  ],
);

export const articles = pgTable(
  "articles",
  {
    id: uuidId(),
    slug: text("slug").notNull().unique("articles_slug_key"),
    previousSlugs: words("previous_slugs"),
    title: text("title").notNull().default(""),
    summary: text("summary").notNull().default(""),
    tags: words("tags"),
    state: text("state").notNull().default("draft"),
    publishedOn: day("published_on"),
    updatedOn: day("updated_on"),
    body: document(),
    seoTitle: text("seo_title"),
    seoDescription: text("seo_description"),
    socialAssetId: uuid("social_asset_id").references(() => mediaAssets.id, {
      onDelete: "set null",
    }),
    noindex: boolean("noindex").notNull().default(false),
    sessionBook: text("session_book"),
    sessionFilm: text("session_film"),
    sessionGame: text("session_game"),
    sessionNote: text("session_note"),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("articles_social_asset_idx").on(t.socialAssetId)],
);

const articleId = () =>
  uuid("article_id")
    .notNull()
    .references(() => articles.id, { onDelete: "cascade" });

export const articleSources = pgTable(
  "article_sources",
  {
    articleId: articleId(),
    key: text("key").notNull(),
    owner: text("owner").notNull(),
    repo: text("repo").notNull(),
    commit: text("commit").notNull(),
    path: text("path").notNull(),
    lineStart: integer("line_start"),
    lineEnd: integer("line_end"),
    label: text("label").notNull(),
    isPrimary: boolean("is_primary").notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.articleId, t.key] }),
    uniqueIndex("article_sources_one_primary_idx").on(t.articleId).where(sql`${t.isPrimary}`),
  ],
);

export const articleNotes = pgTable(
  "article_notes",
  {
    articleId: articleId(),
    key: text("key").notNull(),
    kind: text("kind").notNull(),
    text: jsonb("text"),
    sourceKey: text("source_key"),
    payload: jsonb("payload").notNull().default(sql`'{}'`),
  },
  (t) => [
    primaryKey({ columns: [t.articleId, t.key] }),
    foreignKey({
      name: "article_notes_source_fkey",
      columns: [t.articleId, t.sourceKey],
      foreignColumns: [articleSources.articleId, articleSources.key],
    }),
    index("article_notes_source_idx").on(t.articleId, t.sourceKey),
  ],
);

export const articleUpdates = pgTable(
  "article_updates",
  {
    articleId: articleId(),
    key: text("key").notNull(),
    onDate: day("on_date").notNull(),
    blockId: text("block_id"),
    kind: text("kind").notNull(),
    previous: text("previous").notNull(),
    current: text("current").notNull(),
    reason: text("reason").notNull(),
    links: emptyList("links"),
  },
  (t) => [primaryKey({ columns: [t.articleId, t.key] })],
);

export const articleRevisions = pgTable(
  "article_revisions",
  {
    id: id(),
    articleId: articleId(),
    savedAt: stamp("saved_at").notNull().defaultNow(),
    snapshot: jsonb("snapshot").notNull(),
  },
  (t) => [index("article_revisions_article_idx").on(t.articleId, t.savedAt.desc())],
);

export const notesUnfinished = pgTable("notes_unfinished", {
  id: uuidId(),
  slug: text("slug").notNull().unique("notes_unfinished_slug_key"),
  title: text("title").notNull().default(""),
  question: text("question").notNull().default(""),
  status: text("status").notNull(),
  lastTouched: day("last_touched").notNull(),
  nextExperiment: text("next_experiment"),
  evidence: emptyList("evidence"),
  projectSlug: text("project_slug"),
  published: boolean("published").notNull().default(false),
  body: document(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const profile = pgTable("profile", {
  id: smallint("id").primaryKey().default(1),
  name: text("name").notNull(),
  shortBio: text("short_bio"),
  longBio: text("long_bio"),
  handles: emptyList("handles"),
  body: document().default(sql`'{"version": 1, "blocks": []}'`),
  updatedAt: updatedAt(),
});

export const resumeEntries = pgTable("resume_entries", {
  id: uuidId(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  organization: text("organization"),
  startDate: text("start_date"),
  endDate: text("end_date"),
  description: text("description"),
  evidence: emptyList("evidence"),
  position: integer("position").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const pages = pgTable("pages", {
  slug: text("slug").primaryKey(),
  title: text("title").notNull(),
  body: document(),
  updatedAt: updatedAt(),
});

export const projectArticles = pgTable(
  "project_articles",
  {
    projectId: bigint("project_id", { mode: "number" })
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    articleSlug: text("article_slug").notNull(),
    position: integer("position").notNull().default(0),
    articleId: uuid("article_id").references(() => articles.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.articleSlug] }),
    uniqueIndex("project_articles_article_idx")
      .on(t.articleId, t.projectId)
      .where(sql`${t.articleId} is not null`),
  ],
);

export const mediaEntries = pgTable(
  "media_entries",
  {
    id: id(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    creator: text("creator"),
    url: text("url"),
    note: text("note"),
    startedOn: date("started_on", { mode: "string" }),
    finishedOn: date("finished_on", { mode: "string" }),
    position: integer("position").notNull().default(0),
    private: boolean("private").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("media_entries_kind_idx").on(t.kind, t.finishedOn.desc().nullsFirst())],
);

export const resumePdfs = pgTable(
  "resume_pdfs",
  {
    id: id(),
    filename: text("filename").notNull(),
    content: bytea("content").notNull(),
    sha256: text("sha256").generatedAlwaysAs(sql`encode(sha256(content), 'hex')`),
    sizeBytes: integer("size_bytes").generatedAlwaysAs(sql`octet_length(content)`),
    uploadedAt: stamp("uploaded_at").notNull().defaultNow(),
    approvedAt: stamp("approved_at"),
    active: boolean("active").notNull().default(false),
    activatedAt: stamp("activated_at"),
    pages: integer("pages"),
    sanitized: boolean("sanitized").notNull().default(false),
  },
  (t) => [uniqueIndex("resume_pdfs_one_active_idx").on(sql`(true)`).where(sql`${t.active}`)],
);

export const personaVersions = pgTable(
  "persona_versions",
  {
    id: id(),
    voice: text("voice").notNull(),
    styleExamples: jsonb("style_examples").notNull().default(sql`'[]'`),
    boundaries: text("boundaries").notNull().default(""),
    published: boolean("published").notNull().default(false),
    publishedAt: stamp("published_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("persona_versions_one_published_idx").on(sql`(true)`).where(sql`${t.published}`),
  ],
);

export const personaFacts = pgTable("persona_facts", {
  id: id(),
  label: text("label").notNull(),
  body: text("body").notNull(),
  audience: text("audience").notNull().default("private"),
  source: text("source"),
  effectiveFrom: stamp("effective_from"),
  effectiveTo: stamp("effective_to"),
  approvedAt: stamp("approved_at"),
  expiresAt: stamp("expires_at"),
  revokedAt: stamp("revoked_at"),
  generation: integer("generation").notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const searchPassages = pgTable(
  "search_passages",
  {
    id: id(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    revision: text("revision").notNull().default(""),
    anchor: text("anchor").notNull().default(""),
    url: text("url").notNull(),
    title: text("title").notNull(),
    text: text("text").notNull(),
    tsv: tsvector("tsv").generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(title, '')), 'A') || setweight(to_tsvector('english', coalesce(text, '')), 'B')`,
    ),
    embedding: vector("embedding", { dimensions: 384 }),
    embeddingVersion: text("embedding_version"),
    audience: text("audience").notNull().default("private"),
    generation: integer("generation").notNull().default(1),
    valid: boolean("valid").notNull().default(true),
    indexedAt: stamp("indexed_at").notNull().defaultNow(),
    publishedOn: date("published_on", { mode: "string" }),
  },
  (t) => [
    uniqueIndex("search_passages_source_idx").on(t.sourceType, t.sourceId, t.revision, t.anchor),
    index("search_passages_tsv_idx").using("gin", t.tsv),
    index("search_passages_title_trgm_idx").using("gin", t.title.op("gin_trgm_ops")),
    index("search_passages_text_trgm_idx").using("gin", t.text.op("gin_trgm_ops")),
    index("search_passages_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
  ],
);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  public: boolean("public").notNull().default(false),
  updatedAt: updatedAt(),
});

export const chatBudget = pgTable(
  "chat_budget",
  {
    scope: text("scope").notNull(),
    windowStart: stamp("window_start").notNull(),
    requests: integer("requests").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.windowStart] }),
    index("chat_budget_window_idx").on(t.windowStart),
  ],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: id(),
    occurredAt: stamp("occurred_at").notNull().defaultNow(),
    actor: text("actor").notNull().default("owner"),
    action: text("action").notNull(),
    subjectType: text("subject_type"),
    subjectId: text("subject_id"),
    detail: jsonb("detail").notNull().default(sql`'{}'`),
  },
  (t) => [index("audit_events_occurred_idx").on(t.occurredAt.desc())],
);

export const snapshots = pgTable(
  "snapshots",
  {
    hash: text("hash").primaryKey(),
    kind: text("kind").notNull(),
    itemId: text("item_id").notNull(),
    data: jsonb("data").notNull(),
    blobs: words("blobs"),
    createdAt: createdAt(),
  },
  (t) => [unique("snapshots_hash_item_key").on(t.hash, t.kind, t.itemId)],
);

export const releases = pgTable("releases", {
  id: id(),
  state: text("state").notNull().default("scheduled"),
  runAt: stamp("run_at").notNull().defaultNow(),
  appliedAt: stamp("applied_at"),
  appliedOrder: bigint("applied_order", { mode: "number" }).unique("releases_applied_order_key"),
  createdAt: createdAt(),
  failure: text("failure"),
});

export const liveItems = pgTable(
  "live_items",
  {
    kind: text("kind").notNull(),
    itemId: text("item_id").notNull(),
    hash: text("hash").notNull(),
    releaseId: bigint("release_id", { mode: "number" })
      .notNull()
      .references(() => releases.id),
  },
  (t) => [
    primaryKey({ columns: [t.kind, t.itemId] }),
    foreignKey({
      name: "live_items_snapshot_fkey",
      columns: [t.hash, t.kind, t.itemId],
      foreignColumns: [snapshots.hash, snapshots.kind, snapshots.itemId],
    }),
  ],
);

export const releaseItems = pgTable(
  "release_items",
  {
    releaseId: bigint("release_id", { mode: "number" })
      .notNull()
      .references(() => releases.id),
    kind: text("kind").notNull(),
    itemId: text("item_id").notNull(),
    beforeHash: text("before_hash"),
    afterHash: text("after_hash"),
  },
  (t) => [
    primaryKey({ columns: [t.releaseId, t.kind, t.itemId] }),
    foreignKey({
      name: "release_items_before_fkey",
      columns: [t.beforeHash, t.kind, t.itemId],
      foreignColumns: [snapshots.hash, snapshots.kind, snapshots.itemId],
    }),
    foreignKey({
      name: "release_items_after_fkey",
      columns: [t.afterHash, t.kind, t.itemId],
      foreignColumns: [snapshots.hash, snapshots.kind, snapshots.itemId],
    }),
  ],
);

export const snapshotPassages = pgTable(
  "snapshot_passages",
  {
    id: id(),
    hash: text("hash").notNull(),
    kind: text("kind").notNull(),
    itemId: text("item_id").notNull(),
    anchor: text("anchor").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    url: text("url").notNull(),
    title: text("title").notNull(),
    text: text("text").notNull(),
    tsv: tsvector("tsv").generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(title, '')), 'A') || setweight(to_tsvector('english', coalesce(text, '')), 'B')`,
    ),
    embedding: vector("embedding", { dimensions: 384 }),
    embeddingVersion: text("embedding_version"),
    publishedOn: date("published_on", { mode: "string" }),
    effectiveFrom: stamp("effective_from"),
    effectiveTo: stamp("effective_to"),
  },
  (t) => [
    unique("snapshot_passages_anchor_key").on(t.hash, t.anchor),
    foreignKey({
      name: "snapshot_passages_snapshot_fkey",
      columns: [t.hash, t.kind, t.itemId],
      foreignColumns: [snapshots.hash, snapshots.kind, snapshots.itemId],
    }),
  ],
);

export const tables = {
  contactLinks,
  syncBatches,
  repositories,
  projects,
  projectArticles,
  mediaEntries,
  resumePdfs,
  personaVersions,
  personaFacts,
  searchPassages,
  settings,
  chatBudget,
  auditEvents,
  articles,
  articleSources,
  articleNotes,
  articleUpdates,
  articleRevisions,
  notesUnfinished,
  profile,
  resumeEntries,
  pages,
  blobs,
  mediaAssets,
  mediaVariants,
  snapshots,
  releases,
  liveItems,
  releaseItems,
  snapshotPassages,
};

const bigintNumber = (name: string) => bigint(name, { mode: "number" });

export const publicContactLinks = pgView("public_contact_links", {
  id: bigintNumber("id").notNull(),
  kind: text("kind").notNull(),
  label: text("label").notNull(),
  url: text("url").notNull(),
  position: integer("position").notNull(),
}).existing();

export const publicProjects = pgView("public_projects", {
  id: bigintNumber("id").notNull(),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  summary: text("summary"),
  description: text("description"),
  publicStatus: text("public_status").notNull(),
  position: integer("position").notNull(),
  demoUrl: text("demo_url"),
  links: jsonb("links").notNull(),
  repositoryUrl: text("repository_url"),
  language: text("language"),
  topics: text("topics").array(),
  featured: boolean("featured").notNull(),
}).existing();

export const publicProjectArticles = pgView("public_project_articles", {
  projectId: bigintNumber("project_id").notNull(),
  articleSlug: text("article_slug").notNull(),
  position: integer("position").notNull(),
}).existing();

export const publicMedia = pgView("public_media", {
  id: bigintNumber("id").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  creator: text("creator"),
  url: text("url"),
  note: text("note"),
  startedOn: date("started_on", { mode: "string" }),
  finishedOn: date("finished_on", { mode: "string" }),
  position: integer("position").notNull(),
}).existing();

export const activeResumePdf = pgView("active_resume_pdf", {
  id: bigintNumber("id").notNull(),
  filename: text("filename").notNull(),
  content: bytea("content").notNull(),
  sha256: text("sha256").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  uploadedAt: stamp("uploaded_at").notNull(),
  activatedAt: stamp("activated_at"),
}).existing();

export const publicPersonaVersion = pgView("public_persona_version", {
  id: bigintNumber("id").notNull(),
  voice: text("voice").notNull(),
  styleExamples: jsonb("style_examples").notNull(),
  boundaries: text("boundaries").notNull(),
  publishedAt: stamp("published_at"),
}).existing();

export const publicPersonaFacts = pgView("public_persona_facts", {
  id: bigintNumber("id").notNull(),
  label: text("label").notNull(),
  body: text("body").notNull(),
  source: text("source"),
  effectiveFrom: stamp("effective_from"),
  effectiveTo: stamp("effective_to"),
  generation: integer("generation").notNull(),
}).existing();

export const publicSearchPassages = pgView("public_search_passages", {
  id: bigintNumber("id").notNull(),
  sourceType: text("source_type").notNull(),
  sourceId: text("source_id").notNull(),
  revision: text("revision").notNull(),
  anchor: text("anchor").notNull(),
  url: text("url").notNull(),
  title: text("title").notNull(),
  text: text("text").notNull(),
  generation: integer("generation").notNull(),
}).existing();

export const publicSettings = pgView("public_settings", {
  key: text("key").notNull(),
  value: jsonb("value").notNull(),
}).existing();

export const publicItems = pgView("public_items", {
  kind: text("kind").notNull(),
  itemId: text("item_id").notNull(),
  hash: text("hash").notNull(),
  data: jsonb("data").notNull(),
}).existing();

export const publicBlobs = pgView("public_blobs", {
  hash: text("hash").notNull(),
  mime: text("mime").notNull(),
  bytes: bytea("bytes").notNull(),
}).existing();

export const publicRelease = pgView("public_release", {
  id: bigint("id", { mode: "number" }).notNull(),
}).existing();

export const views = {
  publicContactLinks,
  publicProjects,
  publicProjectArticles,
  publicMedia,
  activeResumePdf,
  publicPersonaVersion,
  publicPersonaFacts,
  publicSearchPassages,
  publicSettings,
  publicItems,
  publicBlobs,
  publicRelease,
};
