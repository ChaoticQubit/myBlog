"use client";

import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from "react";
import { invariant } from "../lib/invariant";
import { Icon, type IconName } from "./AdminFrame";

/**
 * The title of a screen, the line under it, and its one action at the right.
 */
export function PageHead({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="adm-head">
      <div>
        <h1>{title}</h1>
        {note ? <p>{note}</p> : null}
      </div>
      {children}
    </div>
  );
}

export function Sheet({
  pad,
  className,
  children,
}: {
  pad?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const names = ["adm-sheet", pad ? "adm-pad" : "", className ?? ""].filter(Boolean).join(" ");
  return <section className={names}>{children}</section>;
}

export function SheetHead({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="adm-bar">
      <h2>{title}</h2>
      {note ? <span className="adm-sm adm-mut">{note}</span> : null}
      {children}
    </div>
  );
}

/**
 * `boxed` draws the list inside its own border, `pairs` sets the rows two abreast.
 */
export function Rows({
  boxed,
  pairs,
  children,
}: {
  boxed?: boolean;
  pairs?: boolean;
  children: ReactNode;
}) {
  const names = ["adm-rows", boxed ? "adm-boxed" : "", pairs ? "adm-pairs" : ""];
  return <ul className={names.filter(Boolean).join(" ")}>{children}</ul>;
}

/**
 * A row that opens something is one button, so nothing interactive may go inside it.
 */
export function Row({
  title,
  note,
  icon,
  lit,
  onOpen,
  children,
}: {
  title?: ReactNode;
  note?: ReactNode;
  icon?: IconName | ReactElement;
  lit?: boolean;
  onOpen?: () => void;
  children?: ReactNode;
}) {
  const body = (
    <>
      {icon ? (
        <span className="adm-tile" data-lit={lit || undefined}>
          {typeof icon === "string" ? <Icon name={icon} /> : icon}
        </span>
      ) : null}
      {title ? (
        <span className="adm-row-text">
          <strong>{title}</strong>
          {note ? <span className="adm-sm adm-mut">{note}</span> : null}
        </span>
      ) : null}
      {children}
    </>
  );
  return (
    <li className="adm-row">
      {onOpen ? (
        <button type="button" className="adm-row-body" onClick={onOpen}>
          {body}
        </button>
      ) : (
        <div className="adm-row-body">{body}</div>
      )}
    </li>
  );
}

export function Button({
  kind,
  icon,
  count,
  className,
  type = "button",
  children,
  ...rest
}: ComponentProps<"button"> & {
  kind?: "primary" | "ghost";
  icon?: IconName;
  count?: number;
}) {
  invariant(
    count === undefined || (Number.isInteger(count) && count >= 0),
    "a button count is a whole number of things",
  );
  return (
    <button
      {...rest}
      type={type}
      className={className ? `adm-btn ${className}` : "adm-btn"}
      data-kind={kind}
    >
      {icon ? <Icon name={icon} /> : null}
      {children}
      {count ? <b>{count}</b> : null}
    </button>
  );
}

const STATES = {
  live: { tone: "good", words: "Live" },
  new: { tone: "warn", words: "New" },
  edited: { tone: "warn", words: "Edited" },
  "not-live": { tone: "warn", words: "Not live" },
  off: { tone: "quiet", words: "Off" },
} as const;

export type TagState = keyof typeof STATES;

/**
 * `children` replaces the words and keeps the tone, as in "Edited, not live" or "Draft".
 */
export function Tag({ state, children }: { state: TagState; children?: ReactNode }) {
  return (
    <span className="adm-tag" data-tone={STATES[state].tone}>
      {children ?? STATES[state].words}
    </span>
  );
}

export type Choice<V extends string> = { readonly value: V; readonly label: string };

function chosen<V extends string>(options: readonly Choice<V>[], value: V): number {
  const at = options.findIndex((option) => option.value === value);
  invariant(at >= 0, `"${value}" is not one of the options`);
  return at;
}

export function Segmented<V extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly Choice<V>[];
  value: V;
  onChange: (value: V) => void;
}) {
  chosen(options, value);
  return (
    <fieldset className="adm-seg" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

/**
 * The tab a key leads to from the tab at `at`, or null for a key the tabs do not use.
 */
export function nextTab(at: number, key: string, count: number): number | null {
  invariant(Number.isInteger(at) && at >= 0 && at < count, "a tab place is outside the tabs");
  if (key === "ArrowRight") return (at + 1) % count;
  if (key === "ArrowLeft") return (at + count - 1) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

export function Tabs<V extends string>({
  label,
  tabs,
  value,
  onChange,
  children,
}: {
  label: string;
  tabs: readonly Choice<V>[];
  value: V;
  onChange: (value: V) => void;
  children: ReactNode;
}) {
  const id = useId();
  const at = chosen(tabs, value);
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = nextTab(at, event.key, tabs.length);
    const tab = next === null ? undefined : tabs[next];
    if (!tab) return;
    event.preventDefault();
    onChange(tab.value);
    event.currentTarget.parentElement
      ?.querySelectorAll<HTMLElement>('[role="tab"]')
      [next as number]?.focus();
  };
  return (
    <>
      <div className="adm-tabs" role="tablist" aria-label={label}>
        {tabs.map((tab) => (
          <button
            key={tab.value}
            type="button"
            role="tab"
            id={`${id}-${tab.value}`}
            aria-selected={tab.value === value}
            aria-controls={`${id}-panel`}
            tabIndex={tab.value === value ? 0 : -1}
            onClick={() => onChange(tab.value)}
            onKeyDown={move}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${value}`}>
        {children}
      </div>
    </>
  );
}

/**
 * The look of the tabs for screens that have their own addresses. `value` is the page shown.
 */
export function TabLinks<V extends string>({
  label,
  tabs,
  value,
}: {
  label: string;
  tabs: readonly (Choice<V> & { readonly href: string })[];
  value: V;
}) {
  chosen(tabs, value);
  return (
    <nav className="adm-tabs" aria-label={label}>
      {tabs.map((tab) => (
        <a key={tab.value} href={tab.href} aria-current={tab.value === value ? "page" : undefined}>
          {tab.label}
        </a>
      ))}
    </nav>
  );
}

/**
 * `bare` drops the visible label and names the control with it instead.
 */
type Labelled = { label: string; bare?: boolean; hint?: ReactNode; problem?: string };

type Wired = {
  id: string;
  "aria-label": string | undefined;
  "aria-invalid": ComponentProps<"input">["aria-invalid"];
  "aria-describedby": string | undefined;
};

function Field({
  label,
  bare,
  hint,
  problem,
  control,
  children,
}: Labelled & {
  control: ComponentProps<"input">;
  children: (wired: Wired) => ReactNode;
}) {
  const own = useId();
  const id = control.id ?? own;
  const described = [control["aria-describedby"], hint && `${id}-hint`, problem && `${id}-problem`];
  const wired = children({
    id,
    "aria-label": bare ? label : undefined,
    "aria-invalid": problem ? true : control["aria-invalid"],
    "aria-describedby": described.filter(Boolean).join(" ") || undefined,
  });
  return (
    <>
      {bare ? (
        wired
      ) : (
        <label className="adm-field" htmlFor={id}>
          {label}
          {wired}
        </label>
      )}
      {hint ? (
        <p id={`${id}-hint`} className="adm-note">
          {hint}
        </p>
      ) : null}
      {problem ? (
        <p id={`${id}-problem`} className="adm-note" data-problem>
          {problem}
        </p>
      ) : null}
    </>
  );
}

export function TextField({
  label,
  bare,
  hint,
  problem,
  ...input
}: Labelled & ComponentProps<"input">) {
  return (
    <Field label={label} bare={bare} hint={hint} problem={problem} control={input}>
      {(wired) => <input {...input} {...wired} className="adm-input" />}
    </Field>
  );
}

export function SelectField({
  label,
  bare,
  hint,
  problem,
  options,
  ...select
}: Labelled & ComponentProps<"select"> & { options: readonly Choice<string>[] }) {
  return (
    <Field
      label={label}
      bare={bare}
      hint={hint}
      problem={problem}
      control={select as ComponentProps<"input">}
    >
      {(wired) => (
        <select {...select} {...wired} className="adm-input">
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function TextArea({
  label,
  bare,
  hint,
  problem,
  ...area
}: Labelled & ComponentProps<"textarea">) {
  return (
    <Field
      label={label}
      bare={bare}
      hint={hint}
      problem={problem}
      control={area as ComponentProps<"input">}
    >
      {(wired) => <textarea {...area} {...wired} className="adm-input" />}
    </Field>
  );
}

export function Switch({
  label,
  checked,
  onChange,
  disabled,
  describedBy,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  return (
    <button
      type="button"
      className="adm-switch"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

const FOCUSABLE = ["a[href]", "button", "input", "select", "textarea", '[tabindex="0"]']
  .map((kind) => `${kind}:not([disabled], [tabindex="-1"])`)
  .join();

/**
 * Tab moves as the browser moves it, except past either end of the panel, where it comes round to
 * the other end. Without this it would leave for the browser's own bars.
 */
function keepInside(event: KeyboardEvent<HTMLDialogElement>): void {
  const here = document.activeElement;
  if (event.key !== "Tab" || !here) return;
  const inside = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (stop) => stop.getClientRects().length > 0,
  );
  const side = event.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  if (inside.some((stop) => here.compareDocumentPosition(stop) & side)) return;
  const round = event.shiftKey ? inside.at(-1) : inside[0];
  if (!round) return;
  event.preventDefault();
  round.focus();
}

/**
 * A panel from the right. The native modal dialog holds focus inside, closes on Escape and
 * gives focus back to what opened it. `onClose` reports a close the parent did not ask for,
 * and the panel comes back if the parent keeps it open.
 */
export function Drawer({
  open,
  title,
  onClose,
  foot,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const wanted = useRef(open);
  wanted.current = open;
  useEffect(() => {
    const panel = dialog.current;
    if (!panel || panel.open === open) return;
    if (open) panel.showModal();
    else panel.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      className="adm-drawer"
      aria-labelledby={id}
      onKeyDown={keepInside}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={(event) => {
        if (!open || event.currentTarget.open) return;
        onClose();
        setTimeout(() => {
          const panel = dialog.current;
          if (wanted.current && panel && !panel.open) panel.showModal();
        });
      }}
    >
      <div>
        <h1 id={id}>{title}</h1>
        {children}
        {foot ? <footer>{foot}</footer> : null}
      </div>
    </dialog>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="adm-empty">{children}</p>;
}

const SHAPES: readonly ReactNode[] = [
  <g key="rings">
    <circle cx="70" cy="95" r="38" fill="#fff5" />
    <circle cx="70" cy="95" r="22" fill="#0004" />
  </g>,
  <g key="hills">
    <path d="M0 105L35 70 60 92 100 50V150H0z" fill="#fff3" />
    <path d="M0 125L40 98 100 120V150H0z" fill="#0004" />
  </g>,
  <path key="lines" d="M0 60H100M0 75H100M0 90H100M0 105H100" stroke="#fff6" strokeWidth="5" />,
  <g key="orbit">
    <circle cx="50" cy="88" r="30" fill="none" stroke="#fff7" strokeWidth="3" />
    <circle cx="50" cy="88" r="17" fill="none" stroke="#fff7" strokeWidth="3" />
    <circle cx="74" cy="70" r="6" fill="#fffa" />
  </g>,
  <g key="arch">
    <path d="M20 150V70a30 30 0 0160 0v80z" fill="#fff3" />
    <path d="M36 150V78a14 14 0 0128 0v72z" fill="#0005" />
  </g>,
  <g key="slope">
    <path d="M0 150L100 50V150z" fill="#fff3" />
    <circle cx="26" cy="72" r="10" fill="#fff8" />
  </g>,
  <g key="diamond">
    <path d="M50 50L85 85 50 120 15 85z" fill="#fff3" />
    <path d="M50 68L67 85 50 102 33 85z" fill="#0004" />
  </g>,
  <g key="sun">
    <path d="M0 90H100V150H0z" fill="#0004" />
    <circle cx="50" cy="90" r="22" fill="#ffd9a066" />
  </g>,
];

/**
 * A title's colour and drawing, eight of each, picked from separate bits of one hash.
 * Case and spare space do not count.
 */
export function coverOf(title: string): { tone: number; shape: number } {
  let hash = 0x811c9dc5;
  for (const char of title.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase()) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  }
  return { tone: (hash >>> 7) % SHAPES.length, shape: (hash >>> 19) % SHAPES.length };
}

export type CoverLook = { readonly tone: number; readonly shape: number };

const isPick = (pick: number) => Number.isInteger(pick) && pick >= 0 && pick < SHAPES.length;

/**
 * The first pick from `own` onwards that is not taken; at most two ever are.
 */
const clear = (own: number, taken: readonly (number | undefined)[]): number =>
  Array.from(SHAPES, (_, step) => (own + step) % SHAPES.length).find(
    (pick) => !taken.includes(pick),
  ) as number;

/**
 * The covers of one row group, in order. Each is the title's own, stepped on only where the
 * cover before it, or before it among its kind, has the same colour or shape, so showing one
 * kind alone never puts two alike side by side.
 */
export function coversFor(items: readonly { title: string; kind: string }[]): CoverLook[] {
  const ofKind = new Map<string, CoverLook>();
  let last: CoverLook | undefined;
  return items.map(({ title, kind }) => {
    const own = coverOf(title);
    const before = ofKind.get(kind);
    last = {
      tone: clear(own.tone, [last?.tone, before?.tone]),
      shape: clear(own.shape, [last?.shape, before?.shape]),
    };
    ofKind.set(kind, last);
    return last;
  });
}

export function Cover({
  title,
  by,
  small,
  look,
}: {
  title: string;
  by: string;
  small?: boolean;
  look?: CoverLook;
}) {
  const { tone, shape } = look ?? coverOf(title);
  invariant(isPick(tone) && isPick(shape), "a cover look is outside the eight");
  return (
    <span className="adm-cover" data-tone={tone} data-size={small ? "small" : undefined}>
      <svg viewBox="0 0 100 150" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        {SHAPES[shape]}
      </svg>
      <span>{title}</span>
      <small>{by}</small>
    </span>
  );
}
