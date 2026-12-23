"use client";

import { type KeyboardEvent, type RefObject, useEffect, useRef } from "react";
import type { Item } from "./menu";

export const MENU_ID = "ed-menu";
export const optionId = (item: Item) => `${MENU_ID}-${item.kind}`;

/**
 * The list of things to add. Opened by typing "/" the cursor stays in the text, which points
 * here; opened by the Add button the list itself takes the keys.
 */
export function SlashMenu({
  items,
  active,
  spot,
  listRef,
  onKey,
  onChoose,
  onLeave,
}: {
  items: readonly Item[];
  active: number;
  spot: { readonly top: number; readonly left: number };
  listRef: RefObject<HTMLDivElement | null>;
  onKey?: (event: KeyboardEvent) => void;
  onChoose: (item: Item) => void;
  onLeave?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const shown = items[active];
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
  });
  useEffect(() => {
    if (shown)
      box.current?.querySelector(`#${optionId(shown)}`)?.scrollIntoView({ block: "nearest" });
  }, [shown]);
  return (
    <div className="ed-menu" style={spot} ref={box}>
      <div
        id={MENU_ID}
        role="listbox"
        aria-label="Things to add"
        tabIndex={onKey ? 0 : -1}
        aria-activedescendant={onKey && shown ? optionId(shown) : undefined}
        ref={listRef}
        onKeyDown={onKey}
        onBlur={onLeave}
      >
        {items.map((item, at) => (
          <div
            key={item.kind}
            id={optionId(item)}
            role="option"
            aria-selected={at === active}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onChoose(item)}
            onKeyDown={(event) => {
              if (event.key === "Enter") onChoose(item);
            }}
          >
            {item.label}
          </div>
        ))}
      </div>
      <p role="status">{items.length === 0 ? "Nothing matches. Press Escape to close." : ""}</p>
    </div>
  );
}
