import { bundledLanguages, createCssVariablesTheme, createHighlighter } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { type BlockId, type Doc, walk } from "./model";

export type TokenKind =
  | "constant"
  | "string"
  | "comment"
  | "keyword"
  | "parameter"
  | "function"
  | "string-expression"
  | "punctuation"
  | "link";

export type Token = { readonly text: string; readonly kind?: TokenKind };
export type CodeLines = readonly (readonly Token[])[];

export type Highlights = ReadonlyMap<BlockId, CodeLines>;

export const MAX_HIGHLIGHT_BLOCK_CHARS = 20_000;
export const MAX_HIGHLIGHT_DOC_CHARS = 100_000;
export const MAX_HIGHLIGHT_LINE_CHARS = 2_000;

const THEME = createCssVariablesTheme({
  name: "css-variables",
  variablePrefix: "--tok-",
  variableDefaults: {},
  fontStyle: false,
});
const TOKEN_VARIABLE = /^var\(--tok-token-([a-z-]+)\)$/;
const TOKEN_KINDS: Readonly<Record<TokenKind, true>> = {
  constant: true,
  string: true,
  comment: true,
  keyword: true,
  parameter: true,
  function: true,
  "string-expression": true,
  punctuation: true,
  link: true,
};

let highlighter: ReturnType<typeof createHighlighter> | undefined;

function engine(): ReturnType<typeof createHighlighter> {
  highlighter ??= createHighlighter({
    themes: [THEME],
    langs: [],
    engine: createJavaScriptRegexEngine(),
  });
  return highlighter;
}

function isBundledLanguage(name: string): name is keyof typeof bundledLanguages {
  return Object.hasOwn(bundledLanguages, name);
}

function kindOf(color: string | undefined): TokenKind | undefined {
  const name = color === undefined ? undefined : TOKEN_VARIABLE.exec(color)?.[1];
  return name !== undefined && Object.hasOwn(TOKEN_KINDS, name) ? (name as TokenKind) : undefined;
}

/**
 * The coloured tokens of each code block in a bundled language, for DocView.
 * A block with another language, or past a size bound, is left out and shows
 * as plain text. Server only: this pulls in every grammar.
 */
export async function highlightDoc(doc: Doc): Promise<Highlights> {
  const found = new Map<BlockId, CodeLines>();
  let spent = 0;
  for (const visit of walk(doc.blocks)) {
    if (visit.kind !== "block" || visit.block.type !== "code") continue;
    const { id, language, code } = visit.block;
    if (language === null || !isBundledLanguage(language)) continue;
    if (code.length > MAX_HIGHLIGHT_BLOCK_CHARS) continue;
    if (spent + code.length > MAX_HIGHLIGHT_DOC_CHARS) continue;
    spent += code.length;
    const shiki = await engine();
    await shiki.loadLanguage(language);
    const lines = shiki.codeToTokensBase(code, {
      lang: language,
      theme: THEME,
      tokenizeMaxLineLength: MAX_HIGHLIGHT_LINE_CHARS,
    });
    found.set(
      id,
      lines.map((tokens) =>
        tokens.map((token) => {
          const kind = kindOf(token.color);
          return kind ? { text: token.content, kind } : { text: token.content };
        }),
      ),
    );
  }
  return found;
}
