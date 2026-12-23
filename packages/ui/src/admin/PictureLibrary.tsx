"use client";

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { invariant } from "../lib/invariant";
import { changeSettled } from "./liveCount";
import { Button, Row, Rows, Sheet, SheetHead, Tag } from "./parts";
import { createUploadQueue, sendPicture, type Upload, uploadsRunning } from "./uploadQueue";
import { leaveGuard } from "./useSave";

export type LibraryPicture = {
  readonly id: string;
  readonly version: string;
  readonly name: string;
  readonly alt: string;
  readonly caption: string | null;
  readonly width: number;
  readonly height: number;
  readonly variants: readonly { width: number; height: number; src: string }[];
  readonly uses: readonly { kind: string; title: string; place: "body" | "social image" }[];
  readonly live: boolean;
};

export type PictureFilter = "all" | "undescribed" | "unused";

export const FILTERS: readonly { value: PictureFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "undescribed", label: "No description" },
  { value: "unused", label: "Not used" },
];

export const NONE_LEFT: Readonly<Record<Exclude<PictureFilter, "all">, string>> = {
  undescribed: "Every picture has a description.",
  unused: "Every picture is used somewhere.",
};

export const ACCEPTED = "JPEG, PNG, WebP or AVIF, up to 25 MB each.";
const ACCEPT = "image/jpeg,image/png,image/webp,image/avif";
const LEAVING = "Pictures are still being added. Leave this page anyway?";

const undescribed = (picture: LibraryPicture) => picture.alt.trim() === "";

export function filtered(
  pictures: readonly LibraryPicture[],
  filter: PictureFilter,
): readonly LibraryPicture[] {
  if (filter === "undescribed") return pictures.filter(undescribed);
  if (filter === "unused") return pictures.filter((each) => each.uses.length === 0);
  return pictures;
}

export function countLine(pictures: readonly LibraryPicture[]): string {
  const count = pictures.length;
  const bare = pictures.filter(undescribed).length;
  if (count === 0) return "No pictures yet";
  if (count === 1) return `1 picture, ${bare ? "with no description" : "described"}`;
  return `${count} pictures, ${bare ? `${bare} with no description` : "all described"}`;
}

/** The smallest stored size, which is enough for a tile or a preview. */
export function smallest(picture: LibraryPicture) {
  const [first] = picture.variants;
  invariant(first, "a picture has at least one size");
  return first;
}

export function Thumbnail({ picture }: { picture: LibraryPicture }) {
  const { src, width, height } = smallest(picture);
  return (
    <span className="adm-images-frame">
      <img src={src} width={width} height={height} alt="" loading="lazy" />
    </span>
  );
}

export function PictureGrid({
  pictures,
  onOpen,
}: {
  pictures: readonly LibraryPicture[];
  onOpen: (id: string) => void;
}) {
  return (
    <div className="adm-images-grid">
      {pictures.map((each) => (
        <button type="button" key={each.id} data-picture={each.id} onClick={() => onOpen(each.id)}>
          <Thumbnail picture={each} />
          <strong>{each.name}</strong>
          <span className="adm-images-tags">
            {undescribed(each) ? <Tag state="not-live">No description</Tag> : null}
            {each.live ? <Tag state="live">Live</Tag> : null}
            {each.uses.length === 0 ? <Tag state="off">Not used</Tag> : null}
          </span>
        </button>
      ))}
    </div>
  );
}

export function AddButton({
  primary,
  onFiles,
}: {
  primary?: boolean;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  return (
    <>
      <Button
        kind={primary ? "primary" : undefined}
        icon="plus"
        onClick={() => input.current?.click()}
      >
        Add images
      </Button>
      <label htmlFor={id} hidden>
        Choose images to add
      </label>
      <input
        id={id}
        ref={input}
        type="file"
        multiple
        hidden
        accept={ACCEPT}
        onChange={(event) => {
          const chosen = [...(event.target.files ?? [])];
          event.target.value = "";
          if (chosen.length > 0) onFiles(chosen);
        }}
      />
    </>
  );
}

function progressWords({ state, share, words }: Upload): string {
  if (state === "waiting") return "Waiting.";
  if (state === "sending") return `Sending, ${Math.round(share * 100)}%`;
  if (state === "working") return "Sent. The dashboard is making its sizes.";
  return words;
}

export function UploadList({
  uploads,
  pictures,
  onCancel,
  onDismiss,
  onShow,
}: {
  uploads: readonly Upload[];
  pictures: readonly LibraryPicture[];
  onCancel: (key: number) => void;
  onDismiss: () => void;
  onShow: (id: string) => void;
}) {
  if (uploads.length === 0) return null;
  const running = uploadsRunning(uploads);
  return (
    <Sheet className="adm-images-uploads">
      <SheetHead title={running ? "Adding pictures" : "Added pictures"}>
        {running ? null : (
          <Button kind="ghost" onClick={onDismiss}>
            Clear list
          </Button>
        )}
      </SheetHead>
      <Rows>
        {uploads.map((each) => {
          const there = pictures.find((picture) => picture.id === each.id);
          return (
            <Row
              key={each.key}
              icon={there ? <Thumbnail picture={there} /> : "images"}
              title={each.name}
              note={
                each.state === "refused" || each.state === "lost" ? (
                  <span className="adm-images-problem">{progressWords(each)}</span>
                ) : (
                  progressWords(each)
                )
              }
            >
              {each.state === "sending" || each.state === "working" ? (
                <progress
                  aria-label={`Sending ${each.name}`}
                  max={100}
                  value={each.state === "working" ? undefined : Math.round(each.share * 100)}
                />
              ) : null}
              {each.state === "sending" || each.state === "waiting" ? (
                <Button
                  kind="ghost"
                  aria-label={`Cancel ${each.name}`}
                  onClick={() => onCancel(each.key)}
                >
                  Cancel
                </Button>
              ) : null}
              {there && each.state === "there" ? (
                <Button kind="ghost" onClick={() => onShow(there.id)}>
                  Show it
                </Button>
              ) : null}
            </Row>
          );
        })}
      </Rows>
    </Sheet>
  );
}

/**
 * The library as last read from `listUrl`. `pictures` is null until a first read, and a read that
 * fails keeps what was there.
 */
export function useLibrary(initial: readonly LibraryPicture[] | null, listUrl: string) {
  const [pictures, setPictures] = useState(initial);
  const [failed, setFailed] = useState(false);
  const newest = useRef(0);
  const reload = useCallback(async () => {
    newest.current += 1;
    const mine = newest.current;
    const answer = await fetch(listUrl, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
    if (mine !== newest.current) return;
    setFailed(!Array.isArray(answer?.pictures));
    if (Array.isArray(answer?.pictures)) setPictures(answer.pictures);
  }, [listUrl]);
  const patch = useCallback(
    (id: string, fields: Partial<LibraryPicture>) => {
      setPictures(
        (before) => before?.map((each) => (each.id === id ? { ...each, ...fields } : each)) ?? null,
      );
      void reload();
    },
    [reload],
  );
  const drop = useCallback((id: string) => {
    newest.current += 1;
    setPictures((before) => before?.filter((each) => each.id !== id) ?? null);
  }, []);
  return { pictures, failed, reload, patch, drop };
}

/** The one queue of a screen. It warns before the page is left with files still to send. */
export function useUploads(uploadUrl: string, onStored: () => void) {
  const stored = useRef(onStored);
  stored.current = onStored;
  const [queue] = useState(() =>
    createUploadQueue(sendPicture(uploadUrl), () => {
      changeSettled();
      stored.current();
    }),
  );
  const state = useSyncExternalStore(queue.subscribe, queue.get, queue.get);
  useEffect(() => {
    const { beforeUnload, click } = leaveGuard(
      () => uploadsRunning(queue.get().uploads),
      () => window.confirm(LEAVING),
    );
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
      queue.stop();
    };
  }, [queue]);
  return { ...state, add: queue.add, cancel: queue.cancel, dismiss: queue.dismiss };
}

const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") === true;

/**
 * Takes files dropped anywhere on the page while `on`. When `accept` is false a drop is swallowed,
 * so the browser never leaves the page to open the file. Answers whether files are over the page.
 */
export function useFileDrop({
  on,
  accept,
  onFiles,
}: {
  on: boolean;
  accept: boolean;
  onFiles: (files: File[]) => void;
}): boolean {
  const [depth, setDepth] = useState(0);
  const latest = useRef({ accept, onFiles });
  latest.current = { accept, onFiles };
  useEffect(() => {
    if (!on) return;
    const over = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer)
        event.dataTransfer.dropEffect = latest.current.accept ? "copy" : "none";
    };
    const enter = (event: DragEvent) => {
      if (carriesFiles(event)) setDepth((before) => before + 1);
    };
    const leave = (event: DragEvent) => {
      if (carriesFiles(event)) setDepth((before) => Math.max(0, before - 1));
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      setDepth(0);
      const files = [...(event.dataTransfer?.files ?? [])];
      if (latest.current.accept && files.length > 0) latest.current.onFiles(files);
    };
    const events = { dragenter: enter, dragover: over, dragleave: leave, drop };
    for (const [name, run] of Object.entries(events)) {
      window.addEventListener(name, run as EventListener);
    }
    return () => {
      for (const [name, run] of Object.entries(events)) {
        window.removeEventListener(name, run as EventListener);
      }
      setDepth(0);
    };
  }, [on]);
  return accept && depth > 0;
}

export function DropCover({ shown }: { shown: boolean }) {
  return shown ? (
    <div className="adm-images-drop" aria-hidden="true">
      <p>
        <strong>Drop to add</strong>
        <span>{ACCEPTED}</span>
      </p>
    </div>
  ) : null;
}
