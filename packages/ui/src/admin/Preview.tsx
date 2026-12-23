"use client";

import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  PREVIEW_CLOSE_MESSAGE,
  PREVIEW_OPEN_EVENT,
  PREVIEW_VERSIONS,
  type PreviewVersion,
  previewAddress,
  sitePathIn,
} from "../lib/preview";
import { THEME_KEY } from "../lib/theme";
import { onSettled } from "./liveCount";
import { Button, Segmented } from "./parts";

const OPTIONS = PREVIEW_VERSIONS.map(({ id, label }) => ({ value: id, label }));

/** Lets the site open as it does for a new visitor, whatever its own dark switch was set to. */
function forgetTheme(): void {
  try {
    localStorage.removeItem(THEME_KEY);
  } catch {}
}

/**
 * The switch between the two versions and the frame that shows one. The frame keeps its page when
 * the version changes, and reads it again after a change was saved on this screen.
 */
export function PreviewPane({ onClose }: { onClose?: () => void }) {
  const [shown, setShown] = useState<{ version: PreviewVersion; path: string }>({
    version: "changes",
    path: "/",
  });
  const [ready, setReady] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    forgetTheme();
    setReady(true);
    return onSettled(() => {
      forgetTheme();
      frame.current?.contentWindow?.location.reload();
    });
  }, []);

  useEffect(() => {
    if (!onClose) return;
    const hear = (event: MessageEvent) => {
      const ours = event.source === frame.current?.contentWindow;
      if (ours && event.origin === location.origin && event.data === PREVIEW_CLOSE_MESSAGE) {
        onClose();
      }
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, [onClose]);

  const flip = (version: PreviewVersion) => {
    const address = frame.current?.contentWindow?.location.pathname ?? "";
    setShown({ version, path: sitePathIn(address) });
  };
  const src = previewAddress(shown.version, shown.path);
  return (
    <>
      <div className="adm-preview-head">
        <Segmented label="Version" options={OPTIONS} value={shown.version} onChange={flip} />
        {onClose ? <Button onClick={onClose}>Close</Button> : null}
      </div>
      <iframe
        key={src}
        ref={frame}
        className="adm-preview-frame"
        title="Site preview"
        src={ready ? src : undefined}
        sandbox="allow-scripts allow-same-origin allow-downloads"
      />
    </>
  );
}

/** Opens the preview over the page; focus returns to the element that asked. */
export const openPreview = (event: MouseEvent<HTMLElement>): void => {
  event.currentTarget.dispatchEvent(new CustomEvent(PREVIEW_OPEN_EVENT, { bubbles: true }));
};

/** The top bar's Preview button and the dialog it opens, one per page. */
export function PreviewButton() {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const asker = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const show = (event: Event) => {
      asker.current = event.target as HTMLElement;
      setOpen(true);
    };
    document.addEventListener(PREVIEW_OPEN_EVENT, show);
    return () => document.removeEventListener(PREVIEW_OPEN_EVENT, show);
  }, []);

  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  const close = useCallback(() => {
    dialog.current?.close();
    setOpen(false);
    asker.current?.focus();
  }, []);

  return (
    <>
      <Button icon="eye" onClick={openPreview}>
        Preview
      </Button>
      {open ? (
        <dialog
          ref={dialog}
          className="adm-preview"
          aria-label="Site preview"
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
        >
          <PreviewPane onClose={close} />
        </dialog>
      ) : null}
    </>
  );
}
