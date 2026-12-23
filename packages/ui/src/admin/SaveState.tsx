"use client";

import { type ReactNode, useEffect, useId, useSyncExternalStore } from "react";
import { useKnownWaiting } from "./liveCount";
import { Button } from "./parts";
import { isTrouble, pageSaves, saveWords } from "./saveStore";
import type { Status } from "./useSave";

function useSaves() {
  return useSyncExternalStore(pageSaves.subscribe, pageSaves.get, pageSaves.none);
}

/**
 * The top bar's words for whether the owner's edits are saved. It stays silent for a screen
 * reader while a drawer is open, because the drawer says it then.
 */
export function SaveBar() {
  const { kind, said, drawers } = useSaves();
  const waiting = useKnownWaiting();
  if (kind === null) return null;
  return (
    <div className="adm-save">
      <p
        className="adm-sm adm-mut adm-save-words"
        data-state={kind}
        data-trouble={isTrouble(kind) || undefined}
      >
        {saveWords(kind, waiting)}
      </p>
      <p className="adm-hidden" role="status">
        {drawers === 0 ? said : ""}
      </p>
    </div>
  );
}

export type Stoppable = {
  readonly status: Status;
  readonly message: string;
  readonly problems: ReadonlyMap<string, string>;
  readonly save: () => void;
  readonly overwrite: () => void;
  readonly reload: () => void;
};

const stopped = ({ status }: Stoppable) => status === "conflict" || status === "failed";

/** Why a save has stopped and what the owner can do about it. Nothing while it has not. */
export function SaveTrouble({ saving, children }: { saving: Stoppable; children?: ReactNode }) {
  const described = useId();
  const { status, message, problems, save, overwrite, reload } = saving;
  if (!stopped(saving)) return children;
  const fieldsAreWrong = [...problems.keys()].some((path) => path !== "");
  const action = (words: string, run: () => void) => (
    <Button aria-describedby={described} onClick={run}>
      {words}
    </Button>
  );
  return (
    <>
      <p id={described}>{message}</p>
      {status === "conflict" ? (
        <div className="adm-notice-actions">
          {action("Reload that version", reload)}
          {action("Overwrite with mine", overwrite)}
        </div>
      ) : null}
      {status === "failed" && !fieldsAreWrong ? (
        <div className="adm-notice-actions">
          {action("Try again", save)}
          {action("Discard mine and reload", reload)}
        </div>
      ) : null}
    </>
  );
}

/**
 * What a drawer says beside the thing being edited, and where a screen reader hears the outcome
 * while the drawer covers the top bar. `note` is what is stored now, shown when nothing is wrong.
 */
export function DrawerSave({
  saving,
  open,
  note,
  explained = false,
}: {
  saving: Stoppable;
  open: boolean;
  note?: string;
  explained?: boolean;
}) {
  const { kind, said } = useSaves();
  useEffect(() => (open ? pageSaves.hold() : undefined), [open]);
  const elsewhere = !explained && kind && isTrouble(kind) ? saveWords(kind, null) : note;
  return (
    <div className="adm-save-here" data-status={saving.status}>
      <SaveTrouble saving={saving}>{elsewhere ? <p>{elsewhere}</p> : null}</SaveTrouble>
      <p className="adm-hidden" role="status">
        {open ? said : ""}
      </p>
    </div>
  );
}
