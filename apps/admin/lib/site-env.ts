/** Where the admin finds a value before it sends it. */
export type From =
  | { readonly kind: "fixed"; readonly value: string }
  | { readonly kind: "dotenv"; readonly name: string }
  | { readonly kind: "saved"; readonly service: "anthropic" }
  | { readonly kind: "certificate" }
  | { readonly kind: "certificate-path" };

export type SiteVariable = {
  readonly name: string;
  readonly secret: boolean;
  readonly required: boolean;
  readonly from: From;
  readonly reason: string;
};

export const CERTIFICATE_PATH = ".site/db-ca.crt";

const dotenv = (name: string): From => ({ kind: "dotenv", name });

/** What "Send keys to Vercel" sends: everything the hosted build and its functions need. */
export const SENT: readonly SiteVariable[] = [
  {
    name: "MYBLOG_SITE",
    secret: false,
    required: true,
    from: { kind: "fixed", value: "live" },
    reason: "the build stops without it; live reads the released content",
  },
  {
    name: "DATABASE_URL_WEB_READER",
    secret: true,
    required: true,
    from: dotenv("PROD_WEB_READER_URL"),
    reason: "the build reads the release and search and chat query it, read only",
  },
  {
    name: "EMBED_URL",
    secret: false,
    required: false,
    from: dotenv("PROD_EMBED_URL"),
    reason: "search and chat ask it to embed a question",
  },
  {
    name: "EMBED_SECRET",
    secret: true,
    required: false,
    from: dotenv("PROD_EMBED_SECRET"),
    reason: "the embed function refuses a caller without it",
  },
  {
    name: "ANTHROPIC_API_KEY",
    secret: true,
    required: false,
    from: { kind: "saved", service: "anthropic" },
    reason: "the chat function calls the model; without it chat says it is unavailable",
  },
  {
    name: "PERSONA_MODEL",
    secret: false,
    required: false,
    from: dotenv("PERSONA_MODEL"),
    reason: "the chat model, when not the built-in one",
  },
  {
    name: "AI_DISABLED",
    secret: false,
    required: false,
    from: dotenv("AI_DISABLED"),
    reason: "the switch that turns chat off without a release",
  },
  {
    name: "CHAT_VISITOR_SALT",
    secret: true,
    required: false,
    from: dotenv("CHAT_VISITOR_SALT"),
    reason: "salts the visitor hash the chat limit counts by",
  },
  {
    name: "DB_CA_PEM",
    secret: false,
    required: false,
    from: { kind: "certificate" },
    reason: "the database's own certificate, which the build writes into the functions",
  },
  {
    name: "PGSSLROOTCERT",
    secret: false,
    required: false,
    from: { kind: "certificate-path" },
    reason: "where that certificate is, so the database connection is checked against it",
  },
];

/** Set by Vercel, by Next or by the build itself. */
export const PROVIDED_BY_HOST: Readonly<Record<string, string>> = {
  VERCEL: "Vercel system variable",
  VERCEL_ENV: "Vercel system variable",
  NODE_ENV: "set by next",
  NEXT_ADAPTER_PATH: "set by the Vercel builder",
  MYBLOG_WITHDRAWN: "written into the bundle by next.config.ts",
  MYBLOG_OFF: "written into the bundle by next.config.ts",
};

/** Read somewhere in the site's code, and never sent. */
export const NEVER_SENT: Readonly<Record<string, string>> = {
  DATABASE_URL_OWNER_ADMIN: "the owner's write access stays on this computer",
  DATABASE_URL_INDEXER: "search indexing runs from this computer",
  DATABASE_URL_LOCAL: "local fixture builds only",
  WEB_READER_PASSWORD: "local fixture builds only",
  INDEXER_PASSWORD: "local fixture builds only",
  OWNER_ADMIN_PASSWORD: "local fixture builds only",
  GITHUB_TOKEN: "public source pins are checked without a token",
  MYBLOG_CONTENT: "must stay unset so the build never publishes samples",
  MYBLOG_TEMPLATE: "the released settings choose the template",
  MYBLOG_E2E_FAKE_CHAT: "local browser tests only, refused on Vercel",
};
