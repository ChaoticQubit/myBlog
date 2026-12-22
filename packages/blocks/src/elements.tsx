import { Fragment, type ReactNode } from "react";
import type { CodeLines } from "./highlight";
import type { Block } from "./model";

export type DocImage = {
  readonly alt: string;
  readonly caption?: string;
  readonly variants: readonly {
    readonly width: number;
    readonly height: number;
    readonly src: string;
  }[];
};

type Extras = {
  heading: { readonly anchor: string; readonly children: ReactNode };
  paragraph: { readonly children: ReactNode };
  list: {
    readonly items: readonly { readonly content: ReactNode; readonly children: ReactNode }[];
  };
  tasks: { readonly items: readonly { readonly checked: boolean; readonly content: ReactNode }[] };
  quote: { readonly children: ReactNode };
  callout: { readonly children: ReactNode };
  code: { readonly lines: CodeLines | undefined };
  image: { readonly image: DocImage | undefined; readonly eager: boolean };
  table: {
    readonly header: readonly ReactNode[];
    readonly rows: readonly (readonly ReactNode[])[];
  };
  embed: { readonly src: string };
  divider: object;
};

export type BlockProps<T extends Block["type"]> = {
  readonly block: Extract<Block, { type: T }>;
} & Extras[T];

export type BlockComponents = {
  readonly [T in Block["type"]]: (props: BlockProps<T>) => ReactNode;
};

/** Renders a run that never reorders, keyed by position. */
export function each<T>(
  items: readonly T[],
  node: (item: T, index: number) => ReactNode,
): ReactNode[] {
  return items.map((item, index) => {
    const position = index + 1;
    return <Fragment key={position}>{node(item, index)}</Fragment>;
  });
}

const TEXT_SIZES = "(min-width: 46rem) 43rem, 100vw";
const WIDE_SIZES = "100vw";
const CALLOUT_NAMES = { note: "Note", tip: "Tip", warning: "Warning" } as const;

function Heading({ block, anchor, children }: BlockProps<"heading">) {
  const Tag = `h${block.level}` as const;
  return <Tag id={anchor}>{children}</Tag>;
}

function List({ block, items }: BlockProps<"list">) {
  const Tag = block.style === "number" ? "ol" : "ul";
  return (
    <Tag>
      {each(items, (item) => (
        <li>
          {item.content}
          {item.children}
        </li>
      ))}
    </Tag>
  );
}

function Tasks({ items }: BlockProps<"tasks">) {
  return (
    <ul className="contains-task-list">
      {each(items, (item) => (
        <li className="task-list-item">
          <label>
            <input type="checkbox" checked={item.checked} disabled /> {item.content}
          </label>
        </li>
      ))}
    </ul>
  );
}

function Quote({ block, children }: BlockProps<"quote">) {
  if (!block.cite) return <blockquote>{children}</blockquote>;
  return (
    <figure className="quote">
      <blockquote>{children}</blockquote>
      <figcaption>
        <cite>{block.cite}</cite>
      </figcaption>
    </figure>
  );
}

function Callout({ block, children }: BlockProps<"callout">) {
  return (
    <div
      className={`callout callout-${block.tone}`}
      role="note"
      aria-label={CALLOUT_NAMES[block.tone]}
    >
      {children}
    </div>
  );
}

function Code({ block, lines }: BlockProps<"code">) {
  const pre = (
    <pre className={lines ? "shiki" : undefined} tabIndex={0}>
      <code className={block.language ? `language-${block.language}` : undefined}>
        {lines
          ? each(lines, (line, index) => (
              <>
                {index > 0 ? "\n" : null}
                <span className="line">
                  {each(line, (token) => (
                    <span className={token.kind ? `tok-${token.kind}` : undefined}>
                      {token.text}
                    </span>
                  ))}
                </span>
              </>
            ))
          : block.code}
      </code>
    </pre>
  );
  if (!block.caption) return pre;
  return (
    <figure className="code-block">
      {pre}
      <figcaption>{block.caption}</figcaption>
    </figure>
  );
}

function Picture({ block, image, eager }: BlockProps<"image">) {
  const widest = image?.variants.at(-1);
  const alt = block.alt || (image?.alt ?? "");
  const caption = block.caption ?? image?.caption;
  return (
    <figure className={`image image-${block.size}`}>
      {image && widest ? (
        <img
          src={widest.src}
          srcSet={image.variants.map((variant) => `${variant.src} ${variant.width}w`).join(", ")}
          sizes={block.size === "wide" ? WIDE_SIZES : TEXT_SIZES}
          width={widest.width}
          height={widest.height}
          alt={alt}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
        />
      ) : (
        <span className="image-missing">{alt}</span>
      )}
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}

function Table({ block, header, rows }: BlockProps<"table">) {
  const align = (column: number) => block.align[column] ?? undefined;
  return (
    <div className="table-scroll" role="group" aria-label="Table" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {each(header, (cell, column) => (
              <th scope="col" align={align(column)}>
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        {rows.length > 0 ? (
          <tbody>
            {each(rows, (row) => (
              <tr>
                {each(row, (cell, column) => (
                  <td align={align(column)}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        ) : null}
      </table>
    </div>
  );
}

function Embed({ block, src }: BlockProps<"embed">) {
  return (
    <div className={`embed embed-${block.provider}`}>
      <iframe
        src={src}
        title={block.title}
        width={560}
        height={315}
        loading="lazy"
        sandbox="allow-scripts allow-same-origin allow-presentation"
        allow="encrypted-media; fullscreen; picture-in-picture"
        referrerPolicy="strict-origin-when-cross-origin"
      />
    </div>
  );
}

export const DEFAULT_COMPONENTS: BlockComponents = {
  heading: Heading,
  paragraph: ({ children }) => <p>{children}</p>,
  list: List,
  tasks: Tasks,
  quote: Quote,
  callout: Callout,
  code: Code,
  image: Picture,
  table: Table,
  embed: Embed,
  divider: () => <hr />,
};
