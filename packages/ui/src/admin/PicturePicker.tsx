"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type PictureFields, PictureForm } from "./ImagesScreen";
import {
  ACCEPTED,
  AddButton,
  DropCover,
  FILTERS,
  filtered,
  type LibraryPicture,
  NONE_LEFT,
  type PictureFilter,
  PictureGrid,
  UploadList,
  useFileDrop,
  useLibrary,
  useUploads,
} from "./PictureLibrary";
import { Button, Drawer, Empty, Segmented } from "./parts";
import type { Upload } from "./uploadQueue";

export type ChosenPicture = {
  readonly id: string;
  readonly alt: string;
  readonly caption: string | null;
  readonly width: number;
  readonly height: number;
  readonly variants: LibraryPicture["variants"];
};

/** What an editor needs of a picture. `typed` holds words just saved, newer than the picture's. */
export function chosenOf(
  { id, alt, caption, width, height, variants }: LibraryPicture,
  typed?: Pick<PictureFields, "alt" | "caption">,
): ChosenPicture {
  return {
    id,
    alt: (typed?.alt ?? alt).trim(),
    caption: (typed?.caption ?? caption ?? "").trim() || null,
    width,
    height,
    variants,
  };
}

export function PickerList({
  pictures,
  failed,
  uploads,
  filter,
  onFilter,
  onFiles,
  onCancel,
  onDismiss,
  onChoose,
  onRetry,
}: {
  pictures: readonly LibraryPicture[] | null;
  failed: boolean;
  uploads: readonly Upload[];
  filter: PictureFilter;
  onFilter: (filter: PictureFilter) => void;
  onFiles: (files: File[]) => void;
  onCancel: (key: number) => void;
  onDismiss: () => void;
  onChoose: (id: string) => void;
  onRetry: () => void;
}) {
  const shown = filtered(pictures ?? [], filter);
  return (
    <>
      <div className="adm-images-add">
        <AddButton primary onFiles={onFiles} />
        <p className="adm-note">{ACCEPTED} You can also drop files here.</p>
      </div>
      <UploadList
        uploads={uploads}
        pictures={pictures ?? []}
        onCancel={onCancel}
        onDismiss={onDismiss}
        onShow={onChoose}
      />
      <div>
        <Segmented label="Show" options={FILTERS} value={filter} onChange={onFilter} />
      </div>
      {failed ? (
        <div role="alert">
          <p>The pictures could not be read.</p>
          <Button onClick={onRetry}>Try again</Button>
        </div>
      ) : null}
      {pictures === null ? (
        failed ? null : (
          <p className="adm-mut">Reading the pictures.</p>
        )
      ) : pictures.length === 0 ? (
        <Empty>No pictures yet. Press Add images, or drop files here.</Empty>
      ) : filter !== "all" && shown.length === 0 ? (
        <Empty>{NONE_LEFT[filter]}</Empty>
      ) : (
        <PictureGrid pictures={shown} onOpen={onChoose} />
      )}
    </>
  );
}

/**
 * The drawer a screen opens to choose a picture or add one. `onPick` gets the choice; the caller
 * closes the drawer. A picture with no description is shown with that field first.
 * The page that opens it imports `@myblog/ui/styles/admin/images.css`.
 */
export function PicturePicker({
  open,
  onClose,
  onPick,
  listUrl = "/pictures/list",
  uploadUrl = "/pictures/upload",
  saveUrl = "/pictures/save",
}: {
  open: boolean;
  onClose: () => void;
  onPick: (picture: ChosenPicture) => void;
  listUrl?: string;
  uploadUrl?: string;
  saveUrl?: string;
}) {
  const library = useLibrary(null, listUrl);
  const uploads = useUploads(uploadUrl, library.reload);
  const [filter, setFilter] = useState<PictureFilter>("all");
  const [describing, setDescribing] = useState<string | null>(null);
  const closer = useRef<() => void>(() => {});
  const picture = open ? library.pictures?.find((each) => each.id === describing) : undefined;
  const dragging = useFileDrop({ on: open, accept: picture === undefined, onFiles: uploads.add });

  const { reload, patch } = library;
  useEffect(() => {
    if (open) void reload();
    else setDescribing(null);
  }, [open, reload]);

  const back = useCallback(() => setDescribing(null), []);
  const saved = useCallback(
    (id: string, fields: PictureFields & { version: string }) =>
      patch(id, { ...fields, caption: fields.caption || null }),
    [patch],
  );
  const choose = (id: string) => {
    const chosen = library.pictures?.find((each) => each.id === id);
    if (!chosen) return;
    if (chosen.alt.trim() === "") return setDescribing(id);
    onPick(chosenOf(chosen));
  };

  return (
    <Drawer
      open={open}
      title={picture ? "Describe this picture" : "Choose a picture"}
      onClose={() => (picture ? closer.current() : onClose())}
    >
      <p className="adm-hidden" role="status">
        {uploads.said}
      </p>
      {picture ? (
        <PictureForm
          key={picture.id}
          picture={picture}
          saveUrl={saveUrl}
          closer={closer}
          onSaved={saved}
          onRemoved={back}
          onClose={back}
          onUse={(typed) => {
            setDescribing(null);
            onPick(chosenOf(picture, typed));
          }}
        />
      ) : (
        <>
          <PickerList
            pictures={library.pictures}
            failed={library.failed}
            uploads={uploads.uploads}
            filter={filter}
            onFilter={setFilter}
            onFiles={uploads.add}
            onCancel={uploads.cancel}
            onDismiss={uploads.dismiss}
            onChoose={choose}
            onRetry={reload}
          />
          <footer>
            <Button kind="ghost" onClick={onClose}>
              Close
            </Button>
          </footer>
        </>
      )}
      <DropCover shown={dragging} />
    </Drawer>
  );
}
